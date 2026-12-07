import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createSession, LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import type { HarnessBodySymbiosisClient } from './body-symbiosis.js';
import { openDurableFullStorage } from './durable-sqlite.js';
import { decision, isPermissionMode, permissionModeStrictness } from './harness-extensions.js';
import { openSession } from './harness-session.js';
import {
  DEFAULT_NEW_SESSION_TITLE,
  loadSessionCatalog,
  LOCALIZED_DEFAULT_SESSION_TITLES,
  parseBodyNewIntentPayload,
  type PendingMilestone,
  projectMilestone,
  readSubmission,
  removeIgnoreNotFound,
  resolveNamespace,
  sessionActivityType,
  type SessionCatalog,
  sessionDatabase,
  type SessionReader,
  type SessionRecord,
  type SessionRuntimeMeta,
  sessionsFile,
  workspaceLabelOf,
} from './harness-session-model.js';
import { formatSessionMarkdown, readAllHistoryEntries } from './harness-transcript-projection.js';
import { parseHomeHandoff } from './home-handoff.js';
import { listGrantedIntegrations } from './integration-tools.js';
import { readPendingDecision, type PendingDecision } from './pending-decision.js';
import type { PreWriteSnapshotRecord } from './secure-workspace-env.js';
import { isSensitivePath } from './security-policy.js';
import { sessionFilePath } from './session-files.js';
import { progressText, textPreview } from './text-preview.js';
import { isInsideWorkspace, sessionWorkspace, validateWorkspaceDir, workspaceFile } from './workspace-files.js';

export type PermissionMode = 'strict' | 'workspace-edit' | 'plan-readonly';
export type SessionStatus = 'idle' | 'running' | 'waiting' | 'error';

export type TranscriptToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: 'running' | 'waiting' | 'done' | 'error';
  output?: string;
  fileRef?: string;
  toolFailure?: 'invalid-arguments' | 'blocked' | 'interrupted' | 'other';
};

export type TranscriptEntry = {
  id?: string;
  role: string;
  text: string;
  thinking?: string;
  hasRedactedThinking?: boolean;
  toolCalls?: TranscriptToolCall[];
  toolCallId?: string;
  toolName?: string;
  fileRef?: string;
  toolFailure?: 'invalid-arguments' | 'blocked' | 'interrupted' | 'other';
  fromHome?: boolean;
  timestamp?: number;
};

export type RemoteHistoryEntry = {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  toolName?: string;
  toolFailure?: 'invalid-arguments' | 'blocked' | 'interrupted' | 'other';
  truncated?: boolean;
  timestamp?: number;
};

export class HarnessSubmissionError extends Error {
  constructor(readonly code: 'HARNESS_REQUEST_CONFLICT' | 'HARNESS_SESSION_BUSY' | 'HARNESS_MODEL_CHANGED', message: string) {
    super(message);
  }
}

export interface OpenHarnessOptions {
  readonly dataRoot?: string;
  readonly symbiosis?: HarnessBodySymbiosisClient;
  readonly requireSymbiosis?: boolean;
  readonly defaultAgentBinding?: string;
  readonly defaultAgentHandle?: string;
  readonly defaultAgentDisplayName?: string;
  readonly allowSourceLocalDev?: boolean;
  readonly allowInsecureTestFallback?: boolean;
}

export async function openHarness(
  services: NimiElectronAppBusinessServices,
  signal: AbortSignal,
  viewChanged?: () => void,
  options?: OpenHarnessOptions,
) {
  const namespace = await resolveNamespace(services.storage, signal);
  const folder = options?.dataRoot ? join(options.dataRoot, namespace) : join(homedir(), '.nimi-harness', namespace);
  const forbiddenWorkspaceRoots = options?.dataRoot ? [folder, options.dataRoot] : [folder];
  let symbiosisClient = options?.symbiosis;
  let defaultAgentBinding = options?.defaultAgentBinding;
  let defaultAgentHandle = options?.defaultAgentHandle;
  let defaultAgentDisplayName = options?.defaultAgentDisplayName;
  let pendingRouteSubmit: Promise<void> = Promise.resolve();

  const createSubmissionError = (
    code: 'HARNESS_REQUEST_CONFLICT' | 'HARNESS_SESSION_BUSY' | 'HARNESS_MODEL_CHANGED',
    message: string,
  ) => new HarnessSubmissionError(code, message);

  const resolveDefaultPartner = async (): Promise<{ agentHandle: string; agentBinding?: string; displayName?: string } | undefined> => {
    if (defaultAgentHandle) {
      return {
        agentHandle: defaultAgentHandle,
        ...(defaultAgentBinding ? { agentBinding: defaultAgentBinding } : {}),
        ...(defaultAgentDisplayName ? { displayName: defaultAgentDisplayName } : {}),
      };
    }
    type PartnerRef = { agentHandle?: string; agentBinding?: string; displayName?: string };
    const candidateListers = [
      (services as { agents?: { listReferences?: () => Promise<readonly PartnerRef[]> } }).agents?.listReferences,
      (services as { agentWork?: { listReferences?: () => Promise<readonly PartnerRef[]> } }).agentWork?.listReferences,
    ];
    for (const listRefs of candidateListers) {
      if (typeof listRefs !== 'function') continue;
      try {
        const refs = await listRefs();
        const first = Array.isArray(refs)
          ? refs.find((ref) => typeof ref?.agentHandle === 'string' && ref.agentHandle.trim().length > 0)
          : undefined;
        if (first?.agentHandle) {
          const resolvedHandle = first.agentHandle.trim();
          defaultAgentHandle = resolvedHandle;
          if (typeof first.agentBinding === 'string' && first.agentBinding.trim()) {
            defaultAgentBinding = first.agentBinding.trim();
          }
          if (typeof first.displayName === 'string' && first.displayName.trim()) {
            defaultAgentDisplayName = first.displayName.trim();
          }
          return {
            agentHandle: resolvedHandle,
            ...(defaultAgentBinding ? { agentBinding: defaultAgentBinding } : {}),
            ...(defaultAgentDisplayName ? { displayName: defaultAgentDisplayName } : {}),
          };
        }
      } catch {
        // Try next available reference list surface.
      }
    }
    return undefined;
  };

  let catalog: SessionCatalog = await loadSessionCatalog(services.storage, signal);
  const progressChanges = new EventTarget();
  const opening = new Map<string, ReturnType<typeof openSession>>();
  const opened = new Map<string, ReturnType<typeof openSession>>();
  const sessionMeta = new Map<string, SessionRuntimeMeta>();
  const lastActivity = new Map<string, { marker: string; revision: number; wasRunning: boolean }>();
  let mutations = Promise.resolve();
  const mutate = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutations.then(() => { signal.throwIfAborted(); return operation(); });
    mutations = result.then(() => undefined, () => undefined);
    return result;
  };
  const save = async (next: SessionCatalog) => {
    signal.throwIfAborted();
    await services.storage.writeJson(sessionsFile, next);
    signal.throwIfAborted();
    catalog = next;
    viewChanged?.();
  };
  const recordOf = (id: string) => {
    signal.throwIfAborted();
    const item = catalog.sessions.find((record) => record.id === id);
    if (!item) throw new Error('Unknown Harness session.');
    return item;
  };
  const workspaceOf = (id: string) => {
    const item = recordOf(id);
    return item.workspaceDir ?? sessionWorkspace(folder, id);
  };

  const purgeLocalSessionArtifacts = async (target: SessionRecord): Promise<void> => {
    const active = opened.get(target.id);
    opened.delete(target.id);
    sessionMeta.delete(target.id);
    lastActivity.delete(target.id);
    if (active) {
      const resolved = await active.catch(() => undefined);
      await resolved?.close().catch(() => {});
    }
    const db = sessionDatabase(folder, target.id);
    // Fail-closed: ignore ENOENT only; rethrow EBUSY/EPERM BEFORE removing catalog entry
    // so the outbox consumer does NOT ACK an incomplete purge and retries cleanly.
    await Promise.all([
      removeIgnoreNotFound(db, false),
      removeIgnoreNotFound(db + '-wal', false),
      removeIgnoreNotFound(db + '-shm', false),
      removeIgnoreNotFound(join(folder, 'snapshots', target.id), true),
    ]);
    // Never delete a user's bound local project folder; only remove sandboxed directories.
    if (!target.workspaceDir) {
      await removeIgnoreNotFound(sessionWorkspace(folder, target.id), true);
    }
  };

  const buildCatalogWithout = (removedIds: ReadonlySet<string>): SessionCatalog => {
    let remaining = catalog.sessions.filter((item) => !removedIds.has(item.id));
    if (remaining.length === 0) {
      remaining = [{ id: randomUUID(), title: DEFAULT_NEW_SESSION_TITLE, updatedAt: Date.now() }];
    }
    const nextSelected = removedIds.has(catalog.selected) ? remaining[0]!.id : catalog.selected;
    return { selected: nextSelected, sessions: remaining };
  };

  const acknowledgeMilestone = (sessionRef: string, ref: string) => mutate(async () => {
    const session = catalog.sessions.find((item) => item.workSessionRef === sessionRef);
    if (!session?.pendingMilestones?.some((item) => item.ref === ref)) return;
    await save({
      ...catalog,
      sessions: catalog.sessions.map((s) => s !== session ? s : {
        ...s,
        pendingMilestones: s.pendingMilestones?.filter((item) => item.ref !== ref),
      }),
    });
  });

  function syncSessionActivity(id: string, meta: SessionRuntimeMeta, latestTaskId?: number, lastStepAt?: number) {
    const prevMeta = sessionMeta.get(id);
    sessionMeta.set(id, meta);
    if (prevMeta?.status !== meta.status || prevMeta?.hasPendingDecision !== meta.hasPendingDecision) {
      viewChanged?.();
    }
    if (!services.activity?.put || signal.aborted) return;
    const prev = lastActivity.get(id);
    const catalogItem = catalog.sessions.find((item) => item.id === id);
    const title = (catalogItem?.title ?? 'Nimi Harness').replace(/\s+/gu, ' ').trim();
    const key = `session:${id}`;
    const objectRef = catalogItem?.workSessionRef ? `work-session:${catalogItem.workSessionRef}` : key;
    if (meta.status === 'waiting') {
      const marker = `waiting:${latestTaskId ?? meta.activeTool ?? 'tool'}`;
      if (prev?.marker === marker) return;
      const revision = Math.max(Date.now(), (prev?.revision ?? 0) + 1);
      lastActivity.set(id, { marker, revision, wasRunning: true });
      void services.activity.put({
        key,
        revision,
        kind: 'activity',
        attention: true,
        title: `Approval needed: ${title}`,
        summary: meta.activeTool ? `Waiting for approval to run ${meta.activeTool}` : 'Waiting for tool approval',
        type: sessionActivityType,
        objectRef,
        occurredAt: new Date(),
      }).catch(() => {});
      return;
    }
    if (meta.status === 'running' || (!prev && catalogItem?.workSessionRef)) {
      const marker = 'open:' + objectRef;
      if (prev?.marker === marker || !catalogItem?.workSessionRef) return;
      const revision = Math.max(Date.now(), (prev?.revision ?? 0) + 1);
      lastActivity.set(id, { marker, revision, wasRunning: meta.status === 'running' });
      void services.activity.put({
        key,
        revision,
        kind: 'activity',
        attention: false,
        title,
        summary: title,
        type: sessionActivityType,
        objectRef,
        occurredAt: new Date(),
      }).catch(() => {
        if (lastActivity.get(id)?.revision === revision) lastActivity.delete(id);
      });
      return;
    }
    if (prev?.wasRunning) {
      const marker = `${meta.status}:${lastStepAt ?? latestTaskId ?? Date.now()}`;
      if (prev.marker === marker) return;
      const revision = Math.max(Date.now(), (prev.revision ?? 0) + 1);
      lastActivity.set(id, { marker, revision, wasRunning: false });
      void services.activity.put({
        key,
        revision,
        kind: 'activity',
        attention: false,
        title,
        summary: meta.status === 'error' ? 'Task ended with an error' : 'Reply ready',
        type: sessionActivityType,
        objectRef,
        occurredAt: new Date(lastStepAt ?? Date.now()),
      }).catch(() => {});
    }
  }

  const session = (id: string) => {
    recordOf(id);
    let pending = opened.get(id) ?? opening.get(id);
    if (!pending) {
      // Serialize a first writer with cold receipt reads of an existing file.
      pending = mutate(() => {
        const item = recordOf(id);
        const active = openSession({
          folder,
          forbiddenWorkspaceRoots,
          sessionId: id,
          workSessionRef: item.workSessionRef,
          agentBinding: item.agentBinding ?? defaultAgentBinding,
          agentHandle: item.agentHandle ?? defaultAgentHandle,
          agentDisplayName: defaultAgentDisplayName,
          symbiosis: symbiosisClient,
          requireSymbiosis: options?.requireSymbiosis,
          allowSourceLocalDev: options?.allowSourceLocalDev,
          allowInsecureTestFallback: options?.allowInsecureTestFallback,
          services,
          signal,
          configRef: item.configRef,
          workspaceDir: item.workspaceDir,
          permissionMode: item.permissionMode ?? 'strict',
          reasoningEffort: item.reasoningEffort,
          createSubmissionError,
          onStatus: (meta, latestTaskId, lastStepAt) => {
            const prevStatus = sessionMeta.get(id)?.status;
            syncSessionActivity(id, meta, latestTaskId, lastStepAt);
            const currentRecord = catalog.sessions.find((s) => s.id === id);
            // NEVER report an unbound local placeholder (e.g. initial 'main') to Runtime!
            const ref = currentRecord?.workSessionRef;
            if (ref && symbiosisClient) {
              const mappedStatus = meta.status === 'waiting'
                ? 'waiting_approval'
                : meta.status === 'running'
                  ? 'running'
                  : meta.status === 'error'
                    ? 'error'
                    : 'idle';
              const turnJustCompleted = prevStatus === 'running' && meta.status === 'idle';
              void (async () => {
                let pendingAttention:
                  | {
                    attentionId: string;
                    attentionKind: string;
                    summaryJson: string;
                    expiresAt: string;
                  }
                  | undefined;
                if (meta.status === 'waiting') {
                  const pendingDec = await pendingDecision(id, latestTaskId).catch(() => ({ state: 'none' as const }));
                  if (pendingDec.state === 'review') {
                    pendingAttention = {
                      attentionId: `${ref}:task:${pendingDec.taskId}`,
                      attentionKind: 'tool_approval',
                      summaryJson: JSON.stringify({
                        summary: pendingDec.summary || `Approval needed: ${pendingDec.tool}`,
                        tool: pendingDec.tool,
                        ...(pendingDec.diffPreview?.path ? { targetPath: pendingDec.diffPreview.path } : {}),
                        revision: pendingDec.revision,
                      }),
                      expiresAt: new Date(pendingDec.expiresAt).toISOString(),
                    };
                  }
                }
                let milestone: PendingMilestone | undefined;
                if (turnJustCompleted) {
                  const activeSess = await opened.get(id);
                  const paths = [...(activeSess?.getLatestMilestoneSummary().deliverablePaths ?? [])];
                  milestone = await mutate(async () => {
                    const current = recordOf(id);
                    const event: PendingMilestone = {
                      ref: randomUUID(),
                      kind: current.initialMilestoneQueued ? 'progress' : 'initial_goal',
                      paths,
                    };
                    await save({
                      ...catalog,
                      sessions: catalog.sessions.map((s) => s.id === id ? {
                        ...s,
                        initialMilestoneQueued: true,
                        pendingMilestones: [...(s.pendingMilestones ?? []), event],
                      } : s),
                    });
                    return event;
                  });
                }
                if (!symbiosisClient?.isReadyForProjections()) return;
                await symbiosisClient?.reportProjection({
                  workSessionRef: ref,
                  status: mappedStatus,
                  title: currentRecord?.title ?? item.title,
                  workspaceRoot: currentRecord?.workspaceDir,
                  permissionMode: currentRecord?.permissionMode ?? 'strict',
                  ...(milestone ? projectMilestone(milestone, currentRecord?.title ?? item.title) : {}),
                  ...(pendingAttention ? { pendingAttention } : {}),
                  ...(prevStatus === 'waiting' && meta.status !== 'waiting' ? { clearPendingAttention: true } : {}),
                });
                if (milestone) await acknowledgeMilestone(ref, milestone.ref);
              })().catch(() => {});
            }
          },
          onProgress: () => {
            progressChanges.dispatchEvent(new Event(id));
            if (catalog.selected === id) viewChanged?.();
          },
        });
        opened.set(id, active);
        return active.catch((error) => { opened.delete(id); throw error; });
      });
      opening.set(id, pending);
      void pending.finally(() => { if (opening.get(id) === pending) opening.delete(id); }).catch(() => {});
    }
    return pending;
  };

  async function readSession<T>(id: string, empty: T, read: (reader: SessionReader) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (!catalog.sessions.some((item) => item.id === id)) throw new Error('Unknown Harness session.');
    const active = opened.get(id);
    if (active) return read((await active).reader);
    return mutate(async () => {
      const file = sessionDatabase(folder, id);
      try { await stat(file); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty;
        throw error;
      }
      // A cold read has no tool registry, model binding or task scheduler.
      const reader = createSession((await openDurableFullStorage(file)).storage);
      try { return await read(reader); } finally { await reader.close(context); }
    });
  }

  const inputStatus = (id: string, requestId: string) => readSession(id, 'not-found' as const, (reader) => reader.commit(async (tx) => {
    const input = await readSubmission(tx, ROOT_CONVERSATION_ID, requestId);
    return input?.type === 'input' ? input.status : 'not-found' as const;
  }, context));

  const waitKey = decision.key('decision');
  const pendingDecision = async (id: string, taskId?: number): Promise<PendingDecision> => {
    const active = opened.get(id);
    if (active) {
      const liveFetch = (await active).pendingFetchDecision(taskId);
      if (liveFetch) return liveFetch;
    }
    return readSession<PendingDecision>(id, { state: 'none' }, async (reader) => {
      if (!(await reader.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))?.tools?.length) return { state: 'none' };
      return reader.commit(
        (tx) => readPendingDecision(tx, id, waitKey.signal, {
          permissionMode: recordOf(id).permissionMode,
          workspaceRoot: workspaceOf(id),
          ...(taskId !== undefined ? { taskId } : {}),
        }),
        context,
      );
    });
  };

  async function addSession(configRef?: string, creationKey?: string, workspaceDir?: string) {
    const resolvedWorkspace = workspaceDir ? await validateWorkspaceDir(workspaceDir, forbiddenWorkspaceRoots) : undefined;
    let resolvedConfigRef: string | undefined;
    if (!options?.requireSymbiosis) {
      const config = await services.aiConfig.get(configRef ? { configRef } : { includeRecords: true });
      if (!config.record) throw new Error('Choose an available configuration before creating a session.');
      resolvedConfigRef = config.record.configRef;
    }
    const item: SessionRecord = {
      id: randomUUID(),
      title: DEFAULT_NEW_SESSION_TITLE,
      ...(resolvedConfigRef ? { configRef: resolvedConfigRef } : {}),
      ...(creationKey ? { creationKey } : {}),
      ...(resolvedWorkspace ? { workspaceDir: resolvedWorkspace } : {}),
      updatedAt: Date.now(),
    };
    await save({ selected: creationKey ? catalog.selected : item.id, sessions: [...catalog.sessions, item] });
    return { id: item.id, title: item.title };
  }

  return {
    list(offset: number) {
      signal.throwIfAborted();
      const sessions = catalog.sessions.slice(offset, offset + 32).map(({ id, title }) => ({ id, title }));
      const next = offset + sessions.length;
      return { sessions, nextOffset: next < catalog.sessions.length ? next : null };
    },
    listDetailed(offset: number) {
      signal.throwIfAborted();
      const sessions = catalog.sessions.slice(offset, offset + 32).map((item) => {
        const meta = sessionMeta.get(item.id);
        const workspaceLabel = workspaceLabelOf(item.workspaceDir);
        return {
          id: item.id,
          title: item.title,
          status: meta?.status ?? 'idle' as SessionStatus,
          hasPendingDecision: meta?.hasPendingDecision ?? false,
          ...(workspaceLabel ? { workspaceLabel } : {}),
          ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
        };
      });
      const next = offset + sessions.length;
      return { sessions, nextOffset: next < catalog.sessions.length ? next : null };
    },
    async getHistory(id: string, cursor = 0, limit = 30) {
      const skip = Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
      const pageLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(50, limit)) : 30;
      return readSession(id, { sessionId: id, entries: [] as RemoteHistoryEntry[], nextCursor: null as number | null }, async (reader) => {
        const all = await readAllHistoryEntries(reader);
        const end = Math.max(0, all.length - skip);
        const start = Math.max(0, end - pageLimit);
        const entries = all.slice(start, end);
        const nextCursor = start > 0 ? skip + entries.length : null;
        return { sessionId: id, entries, nextCursor };
      });
    },
    async readProgress(id: string, after: string, observation: AbortSignal) {
      // Subscribe before reading so a commit racing the read cannot be lost.
      // A fresh connection always receives a full public snapshot.
      const deadline = Date.now() + 6000;
      for (;;) {
        observation.throwIfAborted();
        signal.throwIfAborted();
        let changed!: () => void;
        const wake = new Promise<void>((resolveWake) => { changed = resolveWake; });
        progressChanges.addEventListener(id, changed, { once: true });
        observation.addEventListener('abort', changed, { once: true });
        signal.addEventListener('abort', changed, { once: true });
        const timeout = setTimeout(changed, Math.max(0, deadline - Date.now()));
        try {
          const empty = { stage: 'idle', turn: 0, text: '', truncated: false };
          const snapshot = await readSession(id, empty, async (reader) => {
            const live = await reader.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context);
            const active = opened.get(id);
            const pendingFetch = active ? (await active).pendingFetchDecision() : undefined;
            const hasPendingFetch = pendingFetch?.state === 'review';
            if (live?.run) {
              const waitingSlot = live.tools?.find((slot) => slot.status === 'sleeping');
              const runningSlot = live.tools?.find((slot) => slot.status === 'running' || slot.status === 'pending');
              const stage = (waitingSlot || hasPendingFetch) ? 'waiting' : live.tools?.length ? 'tools' : 'generating';
              const activeTool = waitingSlot?.name ?? (hasPendingFetch ? 'web_fetch' : runningSlot?.name);
              const text = live.generation?.message?.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('') ?? '';
              return {
                stage,
                turn: live.run.turns,
                ...progressText(text),
                ...(activeTool ? { activeTool } : {}),
                ...(stage === 'waiting' ? { hasPendingDecision: true } : {}),
              };
            }
            if (hasPendingFetch) {
              return {
                ...empty,
                stage: 'waiting',
                activeTool: 'web_fetch',
                hasPendingDecision: true,
              };
            }
            return reader.commit(async (tx) => {
              if (live?.runFailure) return { ...empty, stage: 'unanswered' };
              const [entry] = (await tx.scanEntries({ conversationId: ROOT_CONVERSATION_ID, order: 'descending' }, 1)).items;
              if (!entry) return empty;
              const answer = entry.model?.find((message) => message.role === 'assistant');
              if (!answer || answer.role !== 'assistant') return empty;
              const text = answer.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('');
              return { ...empty, stage: 'done', ...progressText(text) };
            }, context);
          });
          const json = JSON.stringify(snapshot);
          if (!after || Date.now() >= deadline || createHash('sha256').update(json).digest('hex') !== after) return json;
          await wake;
        } finally {
          clearTimeout(timeout);
          observation.removeEventListener('abort', changed);
          signal.removeEventListener('abort', changed);
          progressChanges.removeEventListener(id, changed);
        }
      }
    },
    importMaterial: async (id: string, name: string, data: Uint8Array) => (await session(id)).importMaterial(name, data),
    listFiles: async (id: string, folderName: string, offset: number) => (await session(id)).listWorkspace(folderName, offset),
    previewFile: async (id: string, ref: string, page?: number) => (await session(id)).previewFile(ref, page),
    revealFile: async (id: string, ref: string) => (await workspaceFile(workspaceOf(id), ref, signal)).path,
    revealWorkspace: async (id: string) => {
      const dir = workspaceOf(id);
      const item = recordOf(id);
      if (!item.workspaceDir) await mkdir(dir, { recursive: true, mode: 0o700 });
      const info = await lstat(dir);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error('Workspace path must be a real non-symlink directory.');
      }
      return dir;
    },
    incomingFile(id: string) {
      signal.throwIfAborted();
      if (!catalog.sessions.some((item) => item.id === id)) throw new Error('Unknown Harness session.');
      const fileId = randomUUID();
      return { fileId, relativePath: sessionFilePath(id, 'in', fileId) };
    },
    async outgoingFile(id: string, fileId: string) {
      signal.throwIfAborted();
      if (!catalog.sessions.some((item) => item.id === id)) throw new Error('Unknown Harness session.');
      const record = await services.storage.assets.stat(sessionFilePath(id, 'out', fileId));
      return {
        relativePath: record.relativePath,
        source: { mediaType: record.mediaType ?? 'application/octet-stream', sizeBytes: record.sizeBytes, sha256: record.sha256 },
      };
    },
    async outgoingWorkspaceFile(id: string, ref: string) {
      signal.throwIfAborted();
      return (await session(id)).publishFile(ref);
    },
    inputStatus,
    readAnswer(id: string, requestId: string) {
      type Answer = { status: 'not-found' | 'queued' | 'placed' | 'unanswered' } | { status: 'done'; text: string; truncated: boolean };
      return readSession<Answer>(id, { status: 'not-found' }, (reader) => reader.commit(async (tx) => {
        const input = await readSubmission(tx, ROOT_CONVERSATION_ID, requestId);
        if (input?.type !== 'input') return { status: 'not-found' };
        if (input.status !== 'done') return { status: input.status };
        const entry = await tx.entry(input.answer);
        if (!entry) throw new Error('The answer entry is unavailable.');
        const text = (entry.model ?? []).flatMap((message) => message.role === 'assistant'
          ? message.content.filter((part) => part.type === 'text').map((part) => part.text).join('')
          : []).join('\n');
        return { status: 'done', ...textPreview(text) };
      }, context));
    },
    pendingDecision,
    async resolveDecision(id: string, taskId: number, revision: string, allow: boolean, feedback?: string) {
      const pending = await pendingDecision(id, taskId);
      if (pending.state !== 'review' || pending.taskId !== taskId || pending.revision !== revision) return 'stale' as const;
      return (await session(id)).resolveDecision(taskId, revision, allow, feedback);
    },
    async stopInput(id: string, requestId: string) {
      // Inspect cold receipts without starting a scheduler or creating a database.
      const status = await inputStatus(id, requestId);
      if (status === 'not-found') return 'not-found' as const;
      if (status === 'done' || status === 'unanswered') return 'settled' as const;
      return (await session(id)).stopInput(requestId);
    },
    async snapshot() {
      const selected = catalog.selected;
      const selectedRecord = catalog.sessions.find((item) => item.id === selected);
      if (
        options?.requireSymbiosis
        && symbiosisClient
        && !defaultAgentHandle
        && !selectedRecord?.workSessionRef
        && !selectedRecord?.agentHandle
        && !selectedRecord?.agentBinding
      ) {
        const discovered = await resolveDefaultPartner();
        if (discovered) {
          const active = opened.get(selected);
          if (active) {
            await (await active).attachSymbiosis(
              symbiosisClient,
              discovered.agentBinding,
              discovered.agentHandle,
              discovered.displayName,
            );
          }
        }
      }
      const activeSnapshot = await (await session(selected)).snapshot();
      const selectedStatus: SessionStatus = activeSnapshot.decisions.length > 0
        ? 'waiting'
        : activeSnapshot.running
          ? 'running'
          : activeSnapshot.failure
            ? 'error'
            : 'idle';
      sessionMeta.set(selected, {
        status: selectedStatus,
        hasPendingDecision: activeSnapshot.decisions.length > 0,
        activeTool: activeSnapshot.activeTools.find((slot) => slot.status === 'sleeping' || slot.status === 'running')?.name,
      });
      return {
        ...activeSnapshot,
        sessionId: selected,
        workspaceDir: selectedRecord?.workspaceDir,
        workspaceLabel: workspaceLabelOf(selectedRecord?.workspaceDir),
        sessions: catalog.sessions.map((item) => {
          const meta = sessionMeta.get(item.id);
          return {
            id: item.id,
            title: item.title,
            status: meta?.status ?? 'idle' as SessionStatus,
            hasPendingDecision: meta?.hasPendingDecision ?? false,
            pinned: Boolean(item.pinned),
            ...(item.workSessionRef ? { workSessionRef: item.workSessionRef } : {}),
            ...(item.agentBinding ? { agentBinding: item.agentBinding } : {}),
            ...(item.workspaceDir ? { workspaceDir: item.workspaceDir, workspaceLabel: workspaceLabelOf(item.workspaceDir) } : {}),
            ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
            ...(item.configRef ? { configRef: item.configRef } : {}),
            ...(item.permissionMode ? { permissionMode: item.permissionMode } : {}),
          };
        }),
      };
    },
    async select(id: string) {
      if (!catalog.sessions.some((item) => item.id === id)) throw new Error('Unknown Harness session.');
      await mutate(() => save({ ...catalog, selected: id }));
    },
    rename: (id: string, title: string) => mutate(async () => {
      if (!catalog.sessions.some((item) => item.id === id)) throw new Error('Unknown Harness session.');
      await save({
        ...catalog,
        sessions: catalog.sessions.map((item) => item.id === id ? { ...item, title, updatedAt: Date.now() } : item),
      });
    }),
    pinSession: (id: string, pinned: boolean) => mutate(async () => {
      if (!catalog.sessions.some((item) => item.id === id)) throw new Error('Unknown Harness session.');
      await save({
        ...catalog,
        sessions: catalog.sessions.map((item) => item.id === id ? { ...item, pinned } : item),
      });
    }),
    setWorkspace: (id: string, dir: string | null) => mutate(async () => {
      const existing = recordOf(id);
      const nextCustom = dir === null ? undefined : await validateWorkspaceDir(dir, forbiddenWorkspaceRoots);
      const nextWorkspace = nextCustom ?? sessionWorkspace(folder, id);
      if (!nextCustom) await mkdir(nextWorkspace, { recursive: true, mode: 0o700 });
      const active = opened.get(id);
      if (active) {
        await (await active).setWorkspace(nextWorkspace, Boolean(nextCustom));
      }
      await save({
        ...catalog,
        sessions: catalog.sessions.map((item) => {
          if (item.id !== id) return item;
          const updated: SessionRecord = { ...existing, updatedAt: Date.now() };
          if (nextCustom) updated.workspaceDir = nextCustom;
          else delete updated.workspaceDir;
          return updated;
        }),
      });
    }),
    setPermissionMode: (id: string, mode: PermissionMode) => mutate(async () => {
      if (!isPermissionMode(mode)) throw new Error('Invalid permission mode.');
      const existing = recordOf(id);
      if (existing.workSessionRef) {
        if (!symbiosisClient?.isRunning()) throw new Error('Reconnect before changing session permissions.');
        await symbiosisClient.getAgentSessionClient().updateSession({
          workSessionRef: existing.workSessionRef,
          permissionMode: mode,
        } as never);
      }
      const active = opened.get(id);
      if (active) (await active).setPermissionMode(mode);
      await save({
        ...catalog,
        sessions: catalog.sessions.map((item) => item.id === id ? { ...item, permissionMode: mode } : item),
      });
    }),
    setReasoningEffort: (id: string, effort: string | null) => mutate(async () => {
      recordOf(id);
      const normalized = effort && effort !== 'default' ? effort : undefined;
      const active = opened.get(id);
      if (active) (await active).setReasoningEffort(normalized);
      await save({
        ...catalog,
        sessions: catalog.sessions.map((item) => {
          if (item.id !== id) return item;
          const updated = { ...item };
          if (normalized) updated.reasoningEffort = normalized;
          else delete updated.reasoningEffort;
          return updated;
        }),
      });
    }),
    deleteSession: (id: string) => mutate(async () => {
      const target = recordOf(id);
      if (target.workSessionRef) {
        if (!symbiosisClient?.isRunning()) throw new Error('Deletion is pending. Reconnect to Runtime and retry.');
        const result = await symbiosisClient.getAgentSessionClient().deleteSession({
          workSessionRef: target.workSessionRef,
          confirmed: true,
        });
        if (!result.deleted || result.workSessionRef !== target.workSessionRef) {
          throw new Error('Runtime has not confirmed deletion. Retry after reconnecting.');
        }
      }
      await purgeLocalSessionArtifacts(target);
      await save(buildCatalogWithout(new Set([id])));
    }),
    async exportMarkdown(id: string) {
      const record = recordOf(id);
      const workspace = workspaceOf(id);
      const entries = await readSession(id, [] as RemoteHistoryEntry[], (reader) => readAllHistoryEntries(reader));
      return formatSessionMarkdown({
        id: record.id,
        title: record.title,
        workspace,
        entries,
      });
    },
    listIntegrations: () => listGrantedIntegrations(services.integration, signal),
    async setInstructions(id: string, text: string) { return (await session(id)).setInstructions(text); },
    async withdraw(id: string, input: number) { return (await session(id)).withdraw(input); },
    create: (configRef?: string, workspaceDir?: string) => mutate(() => addSession(configRef, undefined, workspaceDir)),
    importHome: (source: unknown) => mutate(async () => {
      if (options?.requireSymbiosis) {
        throw new Error('Legacy Home JSON import is retired in Brain-Body Symbiosis mode; continue conversations directly through Runtime.');
      }
      const copy = parseHomeHandoff(source);
      const digest = createHash('sha256').update('home-chat-v1\0').update(JSON.stringify(copy)).digest('hex');
      const existing = catalog.sessions.find((item) => item.creationKey === digest);
      if (existing) {
        await save({ ...catalog, selected: existing.id });
        return;
      }
      // Stage the new conversation privately. Only publish it in History once both
      // the passive transcript and the ordinary account-scoped composer draft exist.
      // An interrupted import can finish staging in the same unpublished database.
      const id = [digest.slice(0, 8), digest.slice(8, 12), '8' + digest.slice(13, 16),
        'a' + digest.slice(17, 20), digest.slice(20, 32)].join('-');
      const config = await services.aiConfig.get({ includeRecords: true });
      const configRef = config.record?.configRef;
      const staged = await openSession({
        folder,
        sessionId: id,
        services,
        signal,
        configRef,
        permissionMode: 'strict',
        createSubmissionError,
        onProgress: () => {},
      });
      try {
        await staged.importHistory(copy.messages);
      } finally { await staged.close(); }
      signal.throwIfAborted();
      if (copy.draft) await services.storage.writeJson('desktop-draft-' + id + '.json', {
        text: copy.draft, files: [], requestId: randomUUID(),
      });
      await save({
        selected: id,
        sessions: [...catalog.sessions, { id, title: copy.title, ...(configRef ? { configRef } : {}), creationKey: digest, updatedAt: Date.now() }],
      });
    }),
    createRemote: (consumerRef: string, requestId: string, configRef?: string) => mutate(async () => {
      const creationKey = createHash('sha256').update(JSON.stringify([consumerRef, requestId])).digest('hex');
      const existing = catalog.sessions.find((item) => item.creationKey === creationKey);
      return existing ? { id: existing.id, title: existing.title } : addSession(configRef, creationKey);
    }),
    async submit(id: string, text: string, requestId: string, queue = false) {
      const currentRecord = recordOf(id);
      if (options?.requireSymbiosis) {
        if (!symbiosisClient || !symbiosisClient.isRunning()) {
          throw new Error('Harness PC body symbiosis lease is offline. Reconnect to Nimi Runtime before submitting.');
        }
        // Hold a route-submit barrier until catalog.sessions persists workSessionRef so
        // an outbox NEW_INTENT arriving concurrently binds to this exact session (no duplicate!).
        let releaseBarrier!: () => void;
        const prevBarrier = pendingRouteSubmit;
        const myBarrier = new Promise<void>((r) => { releaseBarrier = r; });
        pendingRouteSubmit = prevBarrier.then(() => myBarrier);
        await prevBarrier;
        let routed: Awaited<ReturnType<ReturnType<HarnessBodySymbiosisClient['getAgentSessionClient']>['routeAndSubmitInput']>>;
        let resolvedRef = '';
        try {
          const persisted = recordOf(id);
          // A previously routed session has a durable selector; a new one needs this connection's handle.
          const sessionSelector = (persisted.workSessionRef && persisted.agentBinding) || persisted.agentHandle;
          const resolvedPartner = sessionSelector
            ? {
              agentHandle: sessionSelector,
              agentBinding: persisted.agentBinding ?? defaultAgentBinding,
              displayName: defaultAgentDisplayName,
            }
            : await resolveDefaultPartner();
          if (!resolvedPartner?.agentHandle) {
            throw new Error('No authorized Nimi Partner is available yet. Open Nimi Home to create or authorize a Partner before submitting.');
          }
          const boundRef = persisted.initialRequestId === requestId ? '' : persisted.workSessionRef || '';
          routed = await symbiosisClient.getAgentSessionClient().routeAndSubmitInput({
            agentHandle: resolvedPartner.agentHandle,
            requestId,
            text,
            explicitWorkSessionRef: boundRef,
            entrySurface: boundRef ? 'harness' : persisted.permissionMode === 'workspace-edit' ? 'new_session' : 'harness_new_session',
            workspaceRoot: boundRef ? '' : currentRecord.workspaceDir ?? workspaceOf(id),
            workspaceWritable: !boundRef && (currentRecord.permissionMode ?? 'strict') !== 'plan-readonly',
            attachmentPaths: [],
            cardSourceSessionRef: '',
            cardSourceMaxSeq: '0',
            handoffBriefText: '',
            replyToMessageRef: '',
            delegationObjectId: '',
            selectedCandidateRef: '',
            trustTierHint: 'trusted',
          });
          resolvedRef = routed.resolvedWorkSessionRef?.trim() ?? '';
          if (!resolvedRef) {
            throw new Error('Runtime did not allocate a canonical work_session_ref for this session.');
          }
          const conflicting = catalog.sessions.find((entry) => entry.id !== id && entry.workSessionRef === resolvedRef);
          if (conflicting) {
            throw new Error(`Runtime routed new session to an already bound work_session_ref (${resolvedRef}).`);
          }
          const resolvedBinding = routed.workSessionRecord?.agentBinding?.trim() || resolvedPartner.agentBinding || defaultAgentBinding;
          const resolvedHandle = resolvedPartner.agentHandle;
          await mutate(async () => {
            const item = catalog.sessions.find((entry) => entry.id === id);
            if (!item) return;
            const nextTitle = LOCALIZED_DEFAULT_SESSION_TITLES.has(item.title)
              ? [...text.trim()].slice(0, 44).join('')
              : item.title;
            await save({
              ...catalog,
              sessions: catalog.sessions.map((entry) => entry.id === id ? {
                ...entry,
                title: nextTitle,
                workSessionRef: resolvedRef,
                ...(!boundRef ? { initialRequestId: requestId } : {}),
                ...(resolvedBinding ? { agentBinding: resolvedBinding } : {}),
                ...(resolvedHandle ? { agentHandle: resolvedHandle } : {}),
                updatedAt: Date.now(),
              } : entry),
            });
          });
          const active = opened.get(id);
          if (active) {
            await (await active).bindRuntimeSession(resolvedRef, resolvedBinding, resolvedHandle, resolvedPartner.displayName);
          }
          // Runtime enqueues NEW_INTENT via outbox for this session; submit locally using outboxId
          // if present (idempotent with handleBodyNewIntent's OutboxReceiptsDoc) so UI updates immediately.
          const outboxId = routed.outboxId?.trim();
          if (!outboxId) throw new Error('Runtime did not confirm delivery to this execution App.');
          await (await session(id)).submit(text.trim(), outboxId, queue, outboxId, requestId);
        } finally {
          releaseBarrier();
        }
        return;
      }
      await (await session(id)).submit(text, requestId, queue);
      await mutate(async () => {
        const item = catalog.sessions.find((entry) => entry.id === id);
        if (!item) return;
        const nextTitle = item.title === 'New session' ? [...text.trim()].slice(0, 44).join('') : item.title;
        await save({
          ...catalog,
          sessions: catalog.sessions.map((entry) => entry.id === id ? { ...entry, title: nextTitle, updatedAt: Date.now() } : entry),
        });
      });
    },
    async reviewModel(id: string, confirmation?: string, configRef?: string) {
      return (await session(id)).reviewModel(confirmation, configRef);
    },
    async decide(id: string, taskId: number, allow: boolean, feedback?: string, allowForSession = false, revision?: string) {
      return (await session(id)).decide(taskId, allow, feedback, allowForSession, revision);
    },
    async listSnapshots(id: string): Promise<readonly PreWriteSnapshotRecord[]> {
      return (await session(id)).listSnapshots();
    },
    async restoreSnapshot(id: string, snapshotId: string): Promise<{ restored: boolean; relativePath: string }> {
      return (await session(id)).restoreSnapshot(snapshotId);
    },
    async stop(id: string) { return (await session(id)).stop(); },
    async resume(id: string) { return (await session(id)).resume(); },
    async attachSymbiosis(nextSymbiosis: HarnessBodySymbiosisClient, agentBinding?: string, agentHandle?: string, agentDisplayName?: string) {
      symbiosisClient = nextSymbiosis;
      if (agentBinding?.trim()) defaultAgentBinding = agentBinding.trim();
      if (agentHandle?.trim()) defaultAgentHandle = agentHandle.trim();
      if (agentDisplayName?.trim()) defaultAgentDisplayName = agentDisplayName.trim();
      // Rebind every already-opened session so a renderer snapshot racing ahead of
      // symbiosis startup never strands an opened session offline.
      await Promise.allSettled([...opened.values()].map(async (pending) => {
        const resolved = await pending;
        await resolved.attachSymbiosis(nextSymbiosis, defaultAgentBinding, defaultAgentHandle, defaultAgentDisplayName);
      }));
      viewChanged?.();
    },
    async selectByWorkSessionRef(workSessionRef: string) {
      const trimmed = workSessionRef.trim();
      if (!trimmed) return false;
      const found = catalog.sessions.find((item) => item.workSessionRef === trimmed || item.id === trimmed);
      if (!found) return false;
      await mutate(() => save({ ...catalog, selected: found.id }));
      return true;
    },
    async handleBodyPurgeSession(workSessionRef: string) {
      await pendingRouteSubmit;
      const trimmed = workSessionRef.trim();
      const target = catalog.sessions.find((item) => item.workSessionRef === trimmed || item.id === trimmed);
      if (!target) return;
      await mutate(async () => {
        const current = catalog.sessions.find((item) => item.id === target.id);
        if (!current) return;
        await purgeLocalSessionArtifacts(current);
        await save(buildCatalogWithout(new Set([current.id])));
      });
    },
    async handleBodyPurgeAgent(agentBinding: string) {
      await pendingRouteSubmit;
      const trimmed = agentBinding.trim();
      if (defaultAgentBinding === trimmed) {
        defaultAgentBinding = undefined;
        defaultAgentHandle = undefined;
        defaultAgentDisplayName = undefined;
      }
      await mutate(async () => {
        const matches = catalog.sessions.filter((item) => item.agentBinding === trimmed);
        if (matches.length === 0) return;
        const purgedIds = new Set<string>();
        for (const item of matches) {
          // Fail-closed: if physical deletion fails, persist already-purged subset and rethrow
          // so outbox does NOT ACK the PURGE_AGENT tombstone until every session is erased.
          try {
            await purgeLocalSessionArtifacts(item);
            purgedIds.add(item.id);
          } catch (error) {
            if (purgedIds.size > 0) {
              await save(buildCatalogWithout(purgedIds)).catch(() => {});
            }
            throw error;
          }
        }
        await save(buildCatalogWithout(purgedIds));
      });
    },
    async revokeAllGrants() {
      await Promise.allSettled([...opened.values()].map(async (pending) => {
        const resolved = await pending.catch(() => undefined);
        resolved?.revokeGrants();
      }));
    },
    async handleBodyInvalidateMemory(workSessionRef: string) {
      const trimmed = workSessionRef.trim();
      const target = catalog.sessions.find((item) => item.workSessionRef === trimmed || item.id === trimmed);
      if (!target) return;
      const active = opened.get(target.id);
      if (active) {
        const resolved = await active;
        resolved.revokeGrants();
        // Do NOT swallow errors: outbox ACK MUST only fire after active run stop succeeds.
        await resolved.stop();
      }
    },
    async handleBodyNewIntent(env: { outboxId: string; workSessionRef: string; agentBinding: string; payloadJson: string }) {
      // Wait for any in-flight standalone routeAndSubmitInput to persist its workSessionRef
      // before checking catalog.sessions, eliminating dual local session creation races.
      await pendingRouteSubmit;
      const parsed = parseBodyNewIntentPayload(env.payloadJson);
      const targetRef = env.workSessionRef.trim();
      const incomingPerm: PermissionMode | undefined = isPermissionMode(parsed.permissionMode) ? parsed.permissionMode : undefined;
      let sessionId = catalog.sessions.find((item) => item.workSessionRef === targetRef || item.id === targetRef)?.id;
      if (!sessionId) {
        let validatedWorkspace: string | undefined;
        if (parsed.workspaceRoot) {
          validatedWorkspace = await validateWorkspaceDir(parsed.workspaceRoot, forbiddenWorkspaceRoots).catch(() => undefined);
        }
        const newId = randomUUID();
        const title = parsed.title?.trim() || (parsed.text ? [...parsed.text.trim()].slice(0, 44).join('') : 'New task');
        const perm: PermissionMode = incomingPerm ?? 'strict';
        await mutate(async () => {
          const existing = catalog.sessions.find((item) => item.workSessionRef === targetRef);
          if (existing) {
            sessionId = existing.id;
            return;
          }
          const nextRec: SessionRecord = {
            id: newId,
            title,
            workSessionRef: targetRef || newId,
            ...(env.agentBinding ? { agentBinding: env.agentBinding } : {}),
            ...(validatedWorkspace ? { workspaceDir: validatedWorkspace } : {}),
            permissionMode: perm,
            updatedAt: Date.now(),
          };
          await save({ selected: newId, sessions: [...catalog.sessions, nextRec] });
          sessionId = newId;
        });
      } else {
        // Enforce permission downgrade on existing sessions (never silently escalate privileges).
        await mutate(async () => {
          const existing = catalog.sessions.find((item) => item.id === sessionId);
          if (!existing) return;
          const currentPerm = existing.permissionMode ?? 'strict';
          const downgradedPerm = incomingPerm && permissionModeStrictness(incomingPerm) > permissionModeStrictness(currentPerm)
            ? incomingPerm
            : currentPerm;
          const needsUpdate = downgradedPerm !== currentPerm
            || (!existing.agentBinding && Boolean(env.agentBinding));
          if (!needsUpdate) return;
          if (downgradedPerm !== currentPerm) {
            const active = opened.get(existing.id);
            if (active) (await active).setPermissionMode(downgradedPerm);
          }
          await save({
            ...catalog,
            sessions: catalog.sessions.map((item) => item.id === existing.id ? {
              ...item,
              permissionMode: downgradedPerm,
              ...(!item.agentBinding && env.agentBinding ? { agentBinding: env.agentBinding } : {}),
              updatedAt: Date.now(),
            } : item),
          });
        });
      }
      if (sessionId) {
        const openedSess = await session(sessionId);
        if (parsed.handoffHistory?.length) await openedSess.importHistory(parsed.handoffHistory);
        if (parsed.bodyInputText !== undefined) {
          if (!parsed.bodyInputText) throw new Error('Runtime delivered an empty input.');
          await openedSess.submit(parsed.bodyInputText, env.outboxId, true, env.outboxId);
          return;
        }
        const promptParts: string[] = [];
        if (parsed.handoffHistory?.length) promptParts.push('Previous Nimi Home dialogue in chronological order:\n' + JSON.stringify(parsed.handoffHistory));
        if (parsed.handoffBriefText?.trim()) {
          promptParts.push(`[Handoff Context]\n${parsed.handoffBriefText.trim()}`);
        }
        if (parsed.attachmentPaths && parsed.attachmentPaths.length > 0) {
          const activeWs = workspaceOf(sessionId);
          const safeAttachments: string[] = [];
          for (const rawAtt of parsed.attachmentPaths) {
            const inside = await isInsideWorkspace(activeWs, rawAtt).catch(() => false);
            if (inside) {
              const rel = relative(resolve(activeWs), resolve(activeWs, rawAtt)).split(sep).join('/');
              if (rel && !isSensitivePath(rel, activeWs)) {
                safeAttachments.push(`- ${rel}`);
              }
            } else {
              safeAttachments.push(`- ${basename(rawAtt) || 'attachment'} (outside active workspace; import into workspace to inspect)`);
            }
          }
          if (safeAttachments.length > 0) {
            promptParts.push(`[Attached Workspace Files]\n${safeAttachments.join('\n')}`);
          }
        }
        if (parsed.text?.trim()) {
          promptParts.push(parsed.text.trim());
        }
        const finalText = promptParts.join('\n\n').trim();
        if (finalText) {
          await openedSess.submit(finalText, env.outboxId, true, env.outboxId);
        }
      }
    },
    acknowledgeMilestone,
    listBodyProjectionsForReconcile() {
      // ONLY report sessions that hold an authoritative Runtime workSessionRef.
      // Never report unbound local placeholders (such as initial 'main') that cause 404 on startup!
      return catalog.sessions
        .filter((item) => Boolean(item.workSessionRef))
        .flatMap((item) => {
          const meta = sessionMeta.get(item.id);
          if (meta) syncSessionActivity(item.id, meta);
          const base = {
            workSessionRef: item.workSessionRef!,
            // Empty preserves Runtime's last observed status while this session is unopened.
            status: meta?.status === 'waiting' ? 'waiting_approval' : (meta?.status ?? ''),
            title: item.title,
            ...(item.workspaceDir ? { workspaceRoot: item.workspaceDir } : {}),
            permissionMode: item.permissionMode ?? 'strict',
          };
          return item.pendingMilestones?.length ? item.pendingMilestones.map((m) => ({ ...base, ...projectMilestone(m, item.title) })) : [base];
        });
    },
    async close() {
      await mutations;
      const results = await Promise.allSettled([...opened.values()].map(async (pending) => (await pending).close()));
      opened.clear();
      const failed = results.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    },
  };
}

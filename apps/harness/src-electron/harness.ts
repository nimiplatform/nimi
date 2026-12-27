import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createSession, LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import { isTerminalInstruction, type BodyProjectionInput, type HarnessBodySymbiosisClient } from './body-symbiosis.js';
import { answerPreview, pendingInstructions, type InstructionChange } from './body-instructions.js';
import { openDurableFullStorage, OutboxReceiptsDoc, type WorkAttachment } from './durable-sqlite.js';
import { releaseSource } from './shared/transfer.js';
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
  attachmentId?: string;
  attachmentSource?: string;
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
  workAttachments?: WorkAttachment[];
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
  readonly allowSourceLocalDev?: boolean;
  readonly allowInsecureTestFallback?: boolean;
}

export async function resumeUploadCleanup(
  assets: NimiElectronAppBusinessServices['storage']['assets'], signal: AbortSignal,
) {
  let cursor = '';
  do {
    signal.throwIfAborted();
    const page = await assets.list({prefix: 'sessions/', cursor});
    for (const item of page.assets) {
      if (!/^sessions\/(main|[a-f0-9-]{36})\/sending\/[0-9a-f-]{36}$/.test(item.relativePath)) continue;
      const remaining = Date.parse(item.updatedAt) + 125_000 - Date.now();
      if (!Number.isFinite(remaining)) continue;
      signal.throwIfAborted();
      await releaseSource(assets, item.relativePath, remaining > 0, remaining);
    }
    cursor = page.nextCursor;
  } while (cursor);
}

export async function purgeSessionStorage(
  services: Pick<NimiElectronAppBusinessServices, 'storage'>, id: string,
) {
  if (id !== 'main' && !/^[0-9a-f-]{36}$/.test(id)) throw Error('Invalid session.');
  const { storage } = services;
  const root = 'sessions/' + id + '/';
  let cursor = '';
  do {
    const page = await storage.assets.list({prefix: root, cursor});
    for (const item of page.assets) {
      if (!item.relativePath.startsWith(root)) throw Error('Unexpected session asset.');
      await storage.assets.remove(item.relativePath);
    }
    cursor = page.nextCursor;
  } while (cursor);
  await storage.removeJson('desktop-draft-' + id + '.json');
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
  let pendingRouteSubmit: Promise<void> = Promise.resolve();

  const createSubmissionError = (
    code: 'HARNESS_REQUEST_CONFLICT' | 'HARNESS_SESSION_BUSY' | 'HARNESS_MODEL_CHANGED',
    message: string,
  ) => new HarnessSubmissionError(code, message);

  let catalog: SessionCatalog = await loadSessionCatalog(services.storage, signal);
  // An interrupted observer's in-memory cleanup timer does not survive a restart.
  // Only temporary uploads have these names. Never collect returned files by age.
  void resumeUploadCleanup(services.storage.assets, signal).catch(() => {
    // Explicit session deletion still removes the whole owned prefix.
  });
  // The Body routes with the Runtime binding. App references expose a separate
  // App-scoped binding, and their handles rotate when the connection changes.
  type PartnerReferences = Awaited<ReturnType<typeof services.agents.listReferences>>;
  const appBindings = new Map<string, string>();
  const partnerFor = (item: SessionRecord, refs: PartnerReferences) => {
    if (item.agentBinding) {
      const appBinding = appBindings.get(item.agentBinding) ?? item.agentBinding;
      return refs.find(ref => ref.agentBinding === appBinding);
    }
    if (item.agentHandle) return refs.find(ref => ref.agentHandle === item.agentHandle);
    if (!item.workSessionRef) return refs[0];
  };
  const discoverPartners = async () => {
    let refs: PartnerReferences;
    try {
      refs = await services.agents.listReferences();
    } catch {
      signal.throwIfAborted();
      return { refs: [], failed: true };
    }

    // On a cold open or Home handoff, one visible session per current handle
    // identifies its Runtime binding. Never infer ownership from list order.
    const missing = new Set(catalog.sessions.flatMap(item =>
      item.agentBinding && !appBindings.has(item.agentBinding) && !partnerFor(item, refs) ? [item.agentBinding] : []));
    const known = new Set(appBindings.values());
    let failed = false;
    for (const ref of refs) {
      if (!missing.size) break;
      if (known.has(ref.agentBinding)) continue;
      try {
        const { items } = await services.agentSession.listSessions({
          agentHandle: ref.agentHandle, includeArchived: true, pageSize: 1, pageToken: '',
          searchQuery: '', sessionKinds: [], statusFilter: '',
        }, { signal });
        const binding = items[0]?.agentBinding;
        if (binding) {
          appBindings.set(binding, ref.agentBinding);
          missing.delete(binding);
        }
      } catch {
        signal.throwIfAborted();
        failed = true;
      }
    }
    return { refs, failed };
  };
  let partnerReferences: ReturnType<typeof discoverPartners> | undefined;
  const partners = (refresh = false) => {
    if (refresh || !partnerReferences) partnerReferences = discoverPartners();
    return partnerReferences;
  };
  const anonymousGroups = new Map<string, string>();
  const filterKey = (binding: string) => {
    let group = anonymousGroups.get(binding);
    if (!group) {
      group = randomUUID();
      anonymousGroups.set(binding, group);
    }
    return group;
  };
  const progressChanges = new EventTarget();
  const opening = new Map<string, ReturnType<typeof openSession>>();
  const opened = new Map<string, ReturnType<typeof openSession>>();
  const sessionMeta = new Map<string, SessionRuntimeMeta>();
  const lastActivity = new Map<string, { marker: string; revision: number; status: SessionStatus; summary: string }>();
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
  // The session provider's general grants never substitute for a named brief recipient.
  // Older imported records predate the local restriction flag. Only expose one if
  // Runtime still returns the original, readable session without a named receiver.
  const providerCanAccess = async (item: SessionRecord) => {
    if (item.contentRestricted) return false;
    if (!item.workSessionRef || item.initialRequestId) return true;
    try {
      const { workSessionRecord } = await services.agentSession.getSession({
        workSessionRef: item.workSessionRef, includeRecentEvents: false, maxEvents: 0,
      }, { signal });
      return workSessionRecord?.workSessionRef === item.workSessionRef
        && Boolean(workSessionRecord.title.trim()) && !workSessionRecord.handoffReceiver;
    } catch {
      signal.throwIfAborted();
      return false;
    }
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
    await purgeSessionStorage(services, target.id);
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

  const buildCatalogWithout = (
    removedIds: ReadonlySet<string>, purge?: { workSessionRef?: string; agentBinding?: string },
  ): SessionCatalog => {
    let remaining = catalog.sessions.filter((item) => !removedIds.has(item.id));
    if (remaining.length === 0) {
      remaining = [{ id: randomUUID(), title: DEFAULT_NEW_SESSION_TITLE, updatedAt: Date.now() }];
    }
    const nextSelected = removedIds.has(catalog.selected) ? remaining[0]!.id : catalog.selected;
    const rejectedWorkspaceIntents = catalog.rejectedWorkspaceIntents.filter(item =>
      item.workSessionRef !== purge?.workSessionRef && item.agentBinding !== purge?.agentBinding);
    return { selected: nextSelected, sessions: remaining, rejectedWorkspaceIntents };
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
    const ref = catalog.sessions.find((item) => item.id === id)?.workSessionRef;
    if (!ref && meta.status !== 'waiting') return;
    const key = `session:${id}`;
    const objectRef = ref ? `work-session:${ref}` : key;
    // All same-account Activity readers see these fields, including retained revisions.
    const summary = meta.status === 'waiting' ? 'Approval needed'
      : meta.needsResume ? 'Task paused'
      : meta.status === 'running' ? 'Task in progress'
      : meta.status === 'error' ? 'Task failed'
      : meta.stopped ? 'Task stopped'
      : meta.answered ? 'Reply ready'
      : prev?.status === 'idle' ? prev.summary : 'Task idle';
    const marker = `${objectRef}:${summary}:${meta.status === 'waiting' ? latestTaskId ?? '' : ''}`;
    if (prev?.marker === marker) return;
    const revision = Math.max(Date.now(), (prev?.revision ?? 0) + 1);
    lastActivity.set(id, { marker, revision, status: meta.status, summary });
    void services.activity.put({
      key,
      revision,
      kind: 'activity',
      attention: meta.status === 'waiting',
      title: 'Nimi Harness',
      summary,
      type: sessionActivityType,
      objectRef,
      occurredAt: new Date(meta.status === 'idle' && !meta.stopped ? lastStepAt ?? Date.now() : Date.now()),
    }).catch(() => {
      if (lastActivity.get(id)?.revision === revision) lastActivity.delete(id);
    });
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
          agentBinding: item.agentBinding,
          agentHandle: item.agentHandle,
          symbiosis: symbiosisClient,
          allowSourceLocalDev: options?.allowSourceLocalDev,
          allowInsecureTestFallback: options?.allowInsecureTestFallback,
          services,
          signal,
          workspaceDir: item.workspaceDir,
          permissionMode: item.permissionMode ?? 'strict',
          createSubmissionError,
          onInstruction: (change) => {
            void reportInstruction(id, change).catch(() => {
              // The committed submission remains available to the next lease reconciliation.
            });
          },
          onStatus: (meta, latestTaskId, lastStepAt) => {
            const prevStatus = sessionMeta.get(id)?.status;
            syncSessionActivity(id, meta, latestTaskId, lastStepAt);
            const currentRecord = catalog.sessions.find((s) => s.id === id);
            // NEVER report an unbound local placeholder (e.g. initial 'main') to Runtime!
            const ref = currentRecord?.workSessionRef;
            if (ref && symbiosisClient) {
              const mappedStatus = meta.status === 'waiting' ? 'waiting_approval'
                : meta.needsResume ? 'paused' : meta.stopped ? 'stopped' : meta.status;
              void (async () => {
                const pendingAttention = meta.status === 'waiting'
                  ? await approvalAttention(id, ref, latestTaskId)
                  : undefined;
                let milestone: PendingMilestone | undefined;
                if (meta.answered) {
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
                // A queued run can already be waiting for a different decision while
                // the previous answer's milestone is being made durable.
                const superseded = sessionMeta.get(id)?.status !== meta.status;
                if (superseded && !milestone) return;
                await symbiosisClient?.reportProjection({
                  workSessionRef: ref,
                  status: superseded ? '' : mappedStatus,
                  title: currentRecord?.title ?? item.title,
                  workspaceRoot: currentRecord?.workspaceDir,
                  ...(milestone ? projectMilestone(milestone, currentRecord?.title ?? item.title) : {}),
                  ...(!superseded && pendingAttention ? { pendingAttention } : {}),
                  ...(!superseded && (prevStatus === 'waiting' || pendingAttention || meta.answered || meta.stopped || meta.status === 'error')
                    ? { clearPendingAttention: true } : {}),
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

  async function readSession<T>(id: string, empty: T,
    read: (reader: SessionReader, session?: Awaited<ReturnType<typeof openSession>>) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    if (!catalog.sessions.some((item) => item.id === id)) throw new Error('Unknown Harness session.');
    const active = opened.get(id) ?? opening.get(id);
    if (active) {
      const session = await active;
      return read(session.reader, session);
    }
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

  async function acknowledgeInstruction(ref: string, outboxId: string) {
    const item = catalog.sessions.find(session => session.workSessionRef === ref);
    if (!item) return;
    await readSession(item.id, undefined, reader => reader.commit(async tx => {
      const receipts = await tx.doc(OutboxReceiptsDoc, ROOT_CONVERSATION_ID);
      const receipt = receipts.byRequestId[outboxId];
      if (receipt) receipt.terminalReported = true;
    }, context));
  }

  async function reportInstruction(id: string, { answer, ...update }: InstructionChange) {
    const item = recordOf(id);
    const client = symbiosisClient;
    if (!item.workSessionRef || !client?.isReadyForProjections()) return;
    const resultText = answer !== undefined && !item.contentRestricted
      ? await readSession(id, undefined, reader => reader.commit(tx => answerPreview(tx, answer), context))
      : undefined;
    await client.reportProjection({
      workSessionRef: item.workSessionRef, status: '', ...update, ...(resultText ? { resultText } : {}),
    });
    if (isTerminalInstruction(update.instructionStatus)) await acknowledgeInstruction(item.workSessionRef, update.outboxId);
  }

  const inputStatus = (id: string, requestId: string) => readSession(id, 'not-found' as const, (reader) => reader.commit(async (tx) => {
    const input = await readSubmission(tx, ROOT_CONVERSATION_ID, requestId);
    return input?.type === 'input' ? input.status : 'not-found' as const;
  }, context));

  const waitKey = decision.key('decision');
  const pendingDecision = async (id: string, taskId?: number, allowLargeLocal = false): Promise<PendingDecision> => {
    const active = opened.get(id);
    if (active) {
      const liveFetch = (await active).pendingFetchDecision(taskId);
      if (liveFetch) return liveFetch;
    }
    return readSession<PendingDecision>(id, { state: 'none' }, async (reader) => {
      if (!(await reader.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context))?.tools?.length) return { state: 'none' };
      return reader.commit(
        (tx) => readPendingDecision(tx, id, waitKey.signal, {
          allowLargeLocal,
          permissionMode: recordOf(id).permissionMode,
          workspaceRoot: workspaceOf(id),
          ...(taskId !== undefined ? { taskId } : {}),
        }),
        context,
      );
    });
  };

  async function approvalAttention(id: string, ref: string, taskId?: number) {
    const card = await pendingDecision(id, taskId, true);
    if (card.state !== 'review') return;
    return {
      attentionId: `${ref}:task:${card.taskId}`,
      attentionKind: 'tool_approval',
      summaryJson: JSON.stringify(card.remoteApprovalAllowed ? {
        summary: card.summary || `Approval needed: ${card.tool}`,
        tool: card.tool,
        ...(card.diffPreview?.path ? { targetPath: card.diffPreview.path } : {}),
        revision: card.revision,
      } : { summary: 'Review this action on your computer.' }),
      expiresAt: new Date(card.expiresAt).toISOString(),
    };
  }

  async function addSession(creationKey?: string, workspaceDir?: string, agentBinding?: string) {
    if (agentBinding !== undefined && !(await partners(true)).refs.some(ref => ref.agentBinding === agentBinding))
      throw Error('This partner is no longer available. Choose a partner again.');
    const resolvedWorkspace = workspaceDir ? await validateWorkspaceDir(workspaceDir, forbiddenWorkspaceRoots) : undefined;
    const item: SessionRecord = {
      id: randomUUID(),
      title: DEFAULT_NEW_SESSION_TITLE,
      ...(agentBinding ? {agentBinding} : {}),
      ...(creationKey ? { creationKey } : {}),
      ...(resolvedWorkspace ? { workspaceDir: resolvedWorkspace } : {}),
      updatedAt: Date.now(),
    };
    await save({ ...catalog, selected: creationKey ? catalog.selected : item.id, sessions: [...catalog.sessions, item] });
    return { id: item.id, title: item.title };
  }

  return {
    list(offset: number) {
      signal.throwIfAborted();
      const sessions = catalog.sessions.slice(offset, offset + 32).map(({ id, title }) => ({ id, title }));
      const next = offset + sessions.length;
      return { sessions, nextOffset: next < catalog.sessions.length ? next : null };
    },
    async assertProviderAccess(id: string) {
      if (!await providerCanAccess(recordOf(id))) throw Error('Session unavailable.');
    },
    async listDetailed(offset: number) {
      signal.throwIfAborted();
      const page = catalog.sessions.slice(offset, offset + 32);
      const visible = await Promise.all(page.map(providerCanAccess));
      const sessions = page.filter((_, i) => visible[i]).map((item) => {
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
      const next = offset + page.length;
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
    importMaterial: async (id: string, name: string, data: Uint8Array, transferOnly = false) => (await session(id)).importMaterial(name, data, transferOnly),
    releaseMaterial: async (id: string, attachmentId: string) => (await session(id)).releaseMaterial(attachmentId),
    listFiles: async (id: string, folderName: string, offset: number) => (await session(id)).listWorkspace(folderName, offset),
    previewFile: async (id: string, ref: string, page?: number) => (await session(id)).previewFile(ref, page),
    readWorkAttachment: async (id: string, artifactId: string) => (await session(id)).readWorkAttachment(artifactId),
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
    assertProviderFileWrite(id: string) {
      const item = recordOf(id);
      if (item.contentRestricted || item.permissionMode === 'plan-readonly') throw Error('Transfer unavailable.');
    },
    releaseProviderCopy: (path: string, uncertain: boolean) => releaseSource(services.storage.assets, path, uncertain),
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
    pendingDecision: (id: string, taskId?: number) => pendingDecision(id, taskId),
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
    async snapshot(options?: { refreshPartners?: boolean }) {
      const { refs, failed } = await partners(options?.refreshPartners);
      const selected = catalog.selected;
      const activeSnapshot = await (await session(selected)).snapshot();
      const selectedRecord = recordOf(selected);
      const partner = partnerFor(selectedRecord, refs);
      const selectedStatus: SessionStatus = activeSnapshot.decisions.length > 0
        ? 'waiting'
        : activeSnapshot.running
          ? 'running'
          : activeSnapshot.failure
            ? 'error'
            : 'idle';
      sessionMeta.set(selected, {
        status: selectedStatus,
        needsResume: activeSnapshot.needsResume,
        stopped: activeSnapshot.stopped,
        hasPendingDecision: activeSnapshot.decisions.length > 0,
        activeTool: activeSnapshot.activeTools.find((slot) => slot.status === 'sleeping' || slot.status === 'running')?.name,
      });
      return {
        ...activeSnapshot,
        sessionId: selected,
        hasPartner: selectedRecord.workSessionRef ? activeSnapshot.hasPartner : Boolean(partner),
        partnerDiscoveryFailed: failed,
        availablePartners: refs.map(({agentBinding,displayName}) => ({agentBinding,displayName})),
        partnerName: partner?.displayName,
        workspaceDir: selectedRecord.workspaceDir,
        workspaceLabel: workspaceLabelOf(selectedRecord.workspaceDir),
        sessions: catalog.sessions.map((item) => {
          const meta = sessionMeta.get(item.id);
          const reference = partnerFor(item, refs);
          return {
            id: item.id,
            title: item.title,
            status: meta?.status ?? 'idle' as SessionStatus,
            hasPendingDecision: meta?.hasPendingDecision ?? false,
            pinned: Boolean(item.pinned),
            ...(item.workSessionRef ? { workSessionRef: item.workSessionRef } : {}),
            ...(item.agentBinding ? { agentBinding: reference?.agentBinding ?? filterKey(item.agentBinding) } : {}),
            partnerName: reference?.displayName,
            ...(item.workspaceDir ? { workspaceDir: item.workspaceDir, workspaceLabel: workspaceLabelOf(item.workspaceDir) } : {}),
            ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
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
        });
      }
      const active = opened.get(id);
      if (active) (await active).setPermissionMode(mode);
      await save({
        ...catalog,
        sessions: catalog.sessions.map((item) => item.id === id ? { ...item, permissionMode: mode } : item),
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
      await save(buildCatalogWithout(new Set([id]), { workSessionRef: target.workSessionRef }));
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
    create: (workspaceDir?: string, agentBinding?: string) => mutate(() => addSession(undefined, workspaceDir, agentBinding)),
    createRemote: (consumerRef: string, requestId: string) => mutate(async () => {
      const creationKey = createHash('sha256').update(JSON.stringify([consumerRef, requestId])).digest('hex');
      const existing = catalog.sessions.find((item) => item.creationKey === creationKey);
      return existing ? { id: existing.id, title: existing.title } : addSession(creationKey);
    }),
    async submit(id: string, text: string, requestId: string, queue = false) {
      const currentRecord = recordOf(id);
      if (!symbiosisClient?.isRunning()) {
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
        const directory = persisted.workSessionRef ? undefined : await partners();
        const partner = directory && partnerFor(persisted, directory.refs);
        if (!partner && directory?.failed) throw new Error('Could not load Nimi partners. Try again in Nimi Center.');
        const selector = persisted.workSessionRef ? persisted.agentBinding ?? persisted.agentHandle : partner?.agentHandle;
        if (!selector) {
          throw new Error('No authorized Nimi Partner is available yet. Open Nimi Home to create or authorize a Partner before submitting.');
        }
        const boundRef = persisted.initialRequestId === requestId ? '' : persisted.workSessionRef || '';
        routed = await symbiosisClient.getAgentSessionClient().routeAndSubmitInput({
          agentHandle: selector,
          requestId,
          text,
          explicitWorkSessionRef: boundRef,
          entrySurface: boundRef ? 'pc_work' : persisted.permissionMode === 'workspace-edit' ? 'new_session' : 'pc_work_new_session',
          workspaceRoot: boundRef ? '' : currentRecord.workspaceDir ?? workspaceOf(id),
          workspaceWritable: !boundRef && (currentRecord.permissionMode ?? 'strict') !== 'plan-readonly',
          attachmentPaths: [],
          workArtifactIds: [],
          cardSourceTurnRefs: [],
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
        const resolvedBinding = routed.workSessionRecord?.agentBinding?.trim() || persisted.agentBinding || partner?.agentBinding;
        const resolvedHandle = partner?.agentHandle ?? persisted.agentHandle;
        if (resolvedBinding && partner) appBindings.set(resolvedBinding, partner.agentBinding);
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
          await (await active).bindRuntimeSession(resolvedRef, resolvedBinding, resolvedHandle);
        }
        // Runtime enqueues NEW_INTENT via outbox for this session; submit locally using outboxId
        // if present (idempotent with handleBodyNewIntent's OutboxReceiptsDoc) so UI updates immediately.
        const outboxId = routed.outboxId?.trim();
        if (!outboxId) throw new Error('Runtime did not confirm delivery to this execution App.');
        await (await session(id)).submit(text.trim(), outboxId, queue, outboxId, requestId);
      } finally {
        releaseBarrier();
      }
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
    async attachSymbiosis(nextSymbiosis: HarnessBodySymbiosisClient) {
      symbiosisClient = nextSymbiosis;
      // Rebind every already-opened session so a renderer snapshot racing ahead of
      // symbiosis startup never strands an opened session offline.
      await Promise.allSettled([...opened.values()].map(async (pending) => {
        const resolved = await pending;
        await resolved.attachSymbiosis(nextSymbiosis);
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
      await mutate(async () => {
        const current = catalog.sessions.find((item) => item.workSessionRef === trimmed || item.id === trimmed);
        if (!current && !catalog.rejectedWorkspaceIntents.some(item => item.workSessionRef === trimmed)) return;
        if (current) await purgeLocalSessionArtifacts(current);
        await save(buildCatalogWithout(new Set(current ? [current.id] : []), { workSessionRef: trimmed }));
      });
    },
    async handleBodyPurgeAgent(agentBinding: string) {
      await pendingRouteSubmit;
      const trimmed = agentBinding.trim();
      partnerReferences = undefined;
      appBindings.delete(trimmed);
      anonymousGroups.delete(trimmed);
      await mutate(async () => {
        const matches = catalog.sessions.filter((item) => item.agentBinding === trimmed);
        if (!matches.length && !catalog.rejectedWorkspaceIntents.some(item => item.agentBinding === trimmed)) return;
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
        await save(buildCatalogWithout(purgedIds, { agentBinding: trimmed }));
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
      if (!targetRef || !env.outboxId) throw new Error('Missing Runtime instruction identity.');
      const incomingPerm: PermissionMode | undefined = parsed.permissionMode === 'readonly' || parsed.permissionMode === 'companion'
        ? 'plan-readonly'
        : isPermissionMode(parsed.permissionMode) ? parsed.permissionMode : undefined;
      const remotePermission = parsed.remoteTurn
        ? incomingPerm === 'plan-readonly' ? 'plan-readonly' : 'strict'
        : undefined;
      const bound = catalog.sessions.find(item => item.workSessionRef === targetRef || item.id === targetRef);
      const rejected = catalog.rejectedWorkspaceIntents.some(item => item.outboxId === env.outboxId);
      const rejectWorkspace = async () => {
        // A rejection has no local submission. Persist its identity before
        // reporting so a lost ACK cannot run it later if the folder reappears.
        if (!rejected) {
          const receipt = { outboxId: env.outboxId, workSessionRef: targetRef, agentBinding: env.agentBinding };
          await mutate(() => save({ ...catalog, rejectedWorkspaceIntents: [...catalog.rejectedWorkspaceIntents, receipt] }));
        }
        if (!symbiosisClient) throw new Error('Reconnect to report the unavailable workspace.');
        await symbiosisClient.reportProjection({
          workSessionRef: targetRef, outboxId: env.outboxId, instructionStatus: 'failed', status: bound ? '' : 'error',
        });
      };
      if (rejected) return rejectWorkspace();
      // Existing tasks keep the folder selected in Harness. A remote continuation
      // cannot supply a replacement for a failed first binding.
      const workspace = bound ? bound.workspaceDir : parsed.workspaceRoot;
      if (!bound && !workspace && catalog.rejectedWorkspaceIntents.some(item => item.workSessionRef === targetRef)) {
        return rejectWorkspace();
      }
      let validatedWorkspace: string | undefined;
      if (workspace) {
        try {
          validatedWorkspace = await validateWorkspaceDir(workspace, forbiddenWorkspaceRoots);
        } catch {
          // A redelivery of an already-admitted input keeps its original disposition.
          if (bound && await inputStatus(bound.id, env.outboxId) !== 'not-found') return;
          return rejectWorkspace();
        }
      }
      let sessionId = bound?.id;
      if (!sessionId) {
        const newId = randomUUID();
        const title = parsed.title?.trim() || (parsed.text ? [...parsed.text.trim()].slice(0, 44).join('') : 'New task');
        const perm: PermissionMode = remotePermission ?? incomingPerm ?? 'strict';
        await mutate(async () => {
          const existing = catalog.sessions.find((item) => item.workSessionRef === targetRef);
          if (existing) {
            sessionId = existing.id;
            return;
          }
          // A new Home handoff may introduce a partner created after our last lookup.
          partnerReferences = undefined;
          const nextRec: SessionRecord = {
            id: newId,
            title,
            workSessionRef: targetRef,
            ...(parsed.handoffBriefText?.trim() ? { contentRestricted: true } : {}),
            ...(env.agentBinding ? { agentBinding: env.agentBinding } : {}),
            ...(validatedWorkspace ? { workspaceDir: validatedWorkspace } : {}),
            permissionMode: perm,
            updatedAt: Date.now(),
          };
          await save({ ...catalog, selected: newId, sessions: [...catalog.sessions, nextRec] });
          sessionId = newId;
        });
      } else {
        // Enforce permission downgrade on existing sessions (never silently escalate privileges).
        await mutate(async () => {
          const existing = catalog.sessions.find((item) => item.id === sessionId);
          if (!existing) return;
          const currentPerm = existing.permissionMode ?? 'strict';
          const downgradedPerm = !parsed.remoteTurn && incomingPerm && permissionModeStrictness(incomingPerm) > permissionModeStrictness(currentPerm)
            ? incomingPerm
            : currentPerm;
          const incomingBinding = !existing.agentBinding && env.agentBinding;
          const restrictContent = !existing.contentRestricted && Boolean(parsed.handoffBriefText?.trim());
          if (downgradedPerm === currentPerm && !incomingBinding && !restrictContent) return;
          const active = await opened.get(existing.id);
          if (downgradedPerm !== currentPerm) active?.setPermissionMode(downgradedPerm);
          if (incomingBinding) {
            partnerReferences = undefined;
            await active?.bindRuntimeSession(targetRef, incomingBinding);
          }
          await save({
            ...catalog,
            sessions: catalog.sessions.map((item) => item.id === existing.id ? {
              ...item,
              permissionMode: downgradedPerm,
              ...(restrictContent ? { contentRestricted: true } : {}),
              ...(incomingBinding ? { agentBinding: incomingBinding } : {}),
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
          return openedSess.submit(parsed.bodyInputText, env.outboxId, true, env.outboxId, undefined, {
            ...(remotePermission ? { remotePermission } : {}),
            ...(parsed.workAttachments ? {
              workAttachments: parsed.workAttachments,
              displayText: [parsed.handoffBriefText, parsed.text].filter(Boolean).join('\n\n'),
            } : {}),
          });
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
        if (!finalText) throw new Error('Runtime delivered an empty input.');
        return openedSess.submit(finalText, env.outboxId, true, env.outboxId);
      }
    },
    acknowledgeMilestone,
    acknowledgeInstruction,
    async listBodyProjectionsForReconcile() {
      // ONLY report sessions that hold an authoritative Runtime workSessionRef.
      // Never report unbound local placeholders (such as initial 'main') that cause 404 on startup!
      const projections: BodyProjectionInput[] = [];
      for (const item of catalog.sessions) {
        if (!item.workSessionRef) continue;
        const meta = sessionMeta.get(item.id);
        if (meta) syncSessionActivity(item.id, meta);
        const pending = await readSession(item.id, undefined, (reader, session) => reader.commit(tx => {
          const status = !session?.isScheduling() ? 'paused'
            : session.pendingFetchDecision() ? 'waiting_approval' : 'running';
          return pendingInstructions(tx, Boolean(item.contentRestricted), status);
        }, context));
        const pendingAttention = pending?.status === 'waiting_approval'
          ? await approvalAttention(item.id, item.workSessionRef, pending?.waitingTaskId)
          : undefined;
        const base = {
          workSessionRef: item.workSessionRef,
          status: pending?.status ?? '',
          ...(pendingAttention ? { pendingAttention } : {}),
          ...(pending && (pending.status !== 'waiting_approval' || pendingAttention) ? { clearPendingAttention: true } : {}),
          title: item.title,
          ...(item.workspaceDir ? { workspaceRoot: item.workspaceDir } : {}),
        };
        if (item.pendingMilestones?.length) {
          projections.push(...item.pendingMilestones.map((m) => ({ ...base, ...projectMilestone(m, item.title) })));
        } else projections.push(base);
        for (const update of pending?.instructions ?? []) projections.push({ workSessionRef: item.workSessionRef, status: '', ...update });
      }
      return projections;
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

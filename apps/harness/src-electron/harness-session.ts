import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  AgentDoc,
  configure,
  createRegistry,
  defineExtension,
  Harness,
  InboxDoc,
  LiveDoc,
  ROOT_CONVERSATION_ID,
  type SubmissionId,
  type TaskId,
} from '@earendil-works/pi-durable';
import {
  CodingTools,
  createEditTool,
  createPowerShellTool,
  createReadTool,
  createWriteTool,
} from '@earendil-works/pi-durable/tools';
import type { NimiElectronAppBusinessServices } from '@nimiplatform/kit/shell/electron/main';
import { logicalAgentModelId, type HarnessBodySymbiosisClient } from './body-symbiosis.js';
import { hashOutboxPayload, openDurableFullStorage, OutboxReceiptsDoc, type OutboxReceiptRecord } from './durable-sqlite.js';
import { observeInstructions, type InstructionChange } from './body-instructions.js';
import type { PermissionMode, SessionStatus } from './harness.js';
import {
  type ActiveContext,
  type ApprovedInitialLocalPrivateFetch,
  type AuthorizedSideEffectGrant,
  canonicalJsonStringify,
  compactionSettings,
  createApprovalsExtension,
  createCompactionExtension,
  decision,
  type InputResolver,
  requestBudget,
  SessionModel,
} from './harness-extensions.js';
import {
  defaultInstructions,
  isModelConflict,
  readSubmission,
  sessionDatabase,
  type SessionRuntimeMeta,
  workspaceLabelOf,
} from './harness-session-model.js';
import { issuedIntegrationCall, projectSessionTranscriptEntries } from './harness-transcript-projection.js';
import { HomeHistory, type HomeMessage } from './home-handoff.js';
import { integrationTools, lookupIntegrationOperation } from './integration-tools.js';
import { nimiBodySymbiosisProvider } from './nimi-provider.js';
import {
  buildLocalPrivateFetchPendingDecision,
  canAllowToolForSession,
  DEFAULT_APPROVAL_TTL_MS,
  type PendingDecision,
  readPendingDecision,
  sanitizeDecisionArgsForDisplay,
  sessionAllowlistKeyForTool,
} from './pending-decision.js';
import { inspectWebFetchUrl, type LocalPrivateFetchAuthorizationRequest, searchTools } from './search-tools.js';
import { SecureWorkspaceExecutionEnv, type PreWriteSnapshotRecord, type RecentAiEditRecord } from './secure-workspace-env.js';
import { isControlPlanePath } from './security-policy.js';
import { localAttachments, publishWorkspaceFile, sessionFileTools, type TaskFileSelection } from './session-files.js';
import { transcriptionTools } from './transcribe.js';
import {
  copyMaterial,
  listWorkspace,
  previewWorkspaceFile,
  sessionWorkspace,
  validateWorkspaceDir,
} from './workspace-files.js';

export type OpenSessionOptions = {
  folder: string;
  forbiddenWorkspaceRoots?: readonly string[];
  sessionId: string;
  workSessionRef?: string;
  services: NimiElectronAppBusinessServices;
  signal: AbortSignal;
  workspaceDir?: string;
  agentBinding?: string;
  agentHandle?: string;
  symbiosis?: HarnessBodySymbiosisClient;
  allowSourceLocalDev?: boolean;
  allowInsecureTestFallback?: boolean;
  permissionMode: PermissionMode;
  createSubmissionError: (
    code: 'HARNESS_REQUEST_CONFLICT' | 'HARNESS_SESSION_BUSY' | 'HARNESS_MODEL_CHANGED',
    message: string,
  ) => Error;
  onStatus?: (meta: SessionRuntimeMeta, latestTaskId?: number, lastStepAt?: number) => void;
  onInstruction?: (change: InstructionChange) => void;
  onProgress: () => void;
};

export async function openSession(opts: OpenSessionOptions) {
  const { folder, sessionId, services, signal, onProgress, onStatus, createSubmissionError } = opts;
  let effectiveWorkSessionRef = opts.workSessionRef?.trim() || undefined;
  let effectiveAgentBinding = opts.agentBinding?.trim() || undefined;
  // Once bound, use the selector issued with this work session. App handles are connection-scoped.
  let effectiveAgentHandle = (effectiveWorkSessionRef && effectiveAgentBinding) || opts.agentHandle?.trim() || effectiveAgentBinding;
  let activeSymbiosis: HarnessBodySymbiosisClient | undefined = opts.symbiosis;
  let currentWorkspace = opts.workspaceDir ?? sessionWorkspace(folder, sessionId);
  let explicitDevWorkspace = Boolean(opts.workspaceDir);
  let currentPermissionMode: PermissionMode = opts.permissionMode;
  let instructionState: ReturnType<typeof observeInstructions>;
  const effectivePermission = () => instructionState.permission(currentPermissionMode);
  let effectiveContextBudgetTokens: number | undefined;
  const sessionAllowlist = new Set<string>();
  const activeTool = new AsyncLocalStorage<string>();
  const authorizedGrants = new Map<string, AuthorizedSideEffectGrant>();
  const approvedInitialLocalPrivateFetch = new Map<string, ApprovedInitialLocalPrivateFetch>();
  function requireWriteMode() {
    signal.throwIfAborted();
    if (effectivePermission() === 'plan-readonly') throw Error('Plan Only blocks writes and network requests.');
  }
  function currentGrant(callId = activeTool.getStore()) {
    requireWriteMode();
    const grant = callId && authorizedGrants.get(callId);
    if (!grant || !activeSymbiosis?.isReadyForProjections() || grant.leaseEpoch !== activeSymbiosis.getLeaseEpoch()) {
      throw Error('The tool authorization is no longer valid. Review this action again.');
    }
    return grant;
  }
  type PendingFetchAuthorization = {
    id: number;
    callId: string;
    revision: string;
    request: LocalPrivateFetchAuthorizationRequest;
    displayArgs: Record<string, unknown>;
    rawArgumentsJson: string;
    expiresAt: number;
    settle: (approved: boolean, feedback?: string) => void;
    abort: (reason: unknown) => void;
  };
  const pendingFetchAuthorizations = new Map<number, PendingFetchAuthorization>();
  let nextLiveDecisionId = 1_000_000_000;
  let triggerReportStatus: () => void = () => {};

  const authorizeLocalOrPrivateFetch = async (
    request: LocalPrivateFetchAuthorizationRequest,
    authSignal: AbortSignal,
  ): Promise<boolean> => {
    authSignal.throwIfAborted();
    const activeCallId = activeTool.getStore();
    if (activeCallId && !request.isRedirect) {
      const initial = approvedInitialLocalPrivateFetch.get(activeCallId);
      if (
        initial
        && initial.url === request.url
        && initial.hostname === request.hostname
        && initial.category === request.category
        && (!initial.resolvedAddress || initial.resolvedAddress === request.resolvedAddress)
      ) {
        approvedInitialLocalPrivateFetch.delete(activeCallId);
        return true;
      }
    }

    const decisionId = ++nextLiveDecisionId;
    const callId = activeCallId ?? `web_fetch:${decisionId}`;
    const displayArgs: Record<string, unknown> = {
      url: request.url,
      hostname: request.hostname,
      ...(request.resolvedAddress ? { resolvedAddress: request.resolvedAddress } : {}),
      locality: request.category,
      isRedirect: request.isRedirect,
    };
    const rawArgumentsJson = JSON.stringify(displayArgs);
    const revision = createHash('sha256')
      .update(JSON.stringify([sessionId, decisionId, callId, 'web_fetch:local-private', rawArgumentsJson]))
      .digest('hex');

    return new Promise<boolean>((resolvePromise, rejectPromise) => {
      let done = false;
      const cleanup = () => {
        pendingFetchAuthorizations.delete(decisionId);
        authSignal.removeEventListener('abort', onAbort);
        onProgress();
        triggerReportStatus();
      };
      const settle = (approved: boolean, feedback?: string) => {
        if (done) return;
        done = true;
        cleanup();
        if (!approved && feedback) {
          rejectPromise(new Error('The user declined this local or private network fetch and requested changes:\n' + feedback));
          return;
        }
        resolvePromise(approved);
      };
      const abort = (reason: unknown) => {
        if (done) return;
        done = true;
        cleanup();
        rejectPromise(reason instanceof Error ? reason : new Error('Local/private fetch authorization aborted.'));
      };
      const onAbort = () => {
        abort(authSignal.reason ?? new Error('Local/private fetch authorization aborted.'));
      };
      pendingFetchAuthorizations.set(decisionId, {
        id: decisionId,
        callId,
        revision,
        request,
        displayArgs,
        rawArgumentsJson,
        expiresAt: Date.now() + DEFAULT_APPROVAL_TTL_MS,
        settle,
        abort,
      });
      authSignal.addEventListener('abort', onAbort, { once: true });
      onProgress();
      triggerReportStatus();
    });
  };
  // A queued input has no transcript entry yet. Resolve IDs from placed entries so equal
  // text, withdrawals and compaction retain the original Runtime delivery identity.
  async function readInputResolver(view: ActiveContext): Promise<InputResolver> {
    const ids = new Map<string, (string | undefined)[]>();
    view.entries.forEach((entry, i) => {
      const id = entry.kind === 'nimi.body-input' && typeof entry.data === 'string' ? entry.data : undefined;
      for (const msg of view.contributions[i] ?? []) {
        if (msg.role !== 'user') continue;
        const key = JSON.stringify([msg.timestamp, msg.content]);
        const group = ids.get(key) ?? [];
        group.push(id);
        ids.set(key, group);
      }
    });
    return (msg) => ids.get(JSON.stringify([msg.timestamp, msg.content]))?.shift();
  }

  if (opts.workspaceDir) {
    currentWorkspace = await validateWorkspaceDir(opts.workspaceDir, opts.forbiddenWorkspaceRoots);
  } else {
    await mkdir(currentWorkspace, { recursive: true, mode: 0o700 });
  }
  signal.throwIfAborted();

  const buildSecureEnv = (workspaceRoot: string, isExplicitDev: boolean) => new SecureWorkspaceExecutionEnv({
    sessionId,
    workspaceRoot,
    explicitDevWorkspace: isExplicitDev,
    dataRoot: folder,
    allowSourceLocalDev: opts.allowSourceLocalDev,
    allowInsecureTestFallback: opts.allowInsecureTestFallback,
    authorizeSideEffect: async ({ actionKind, relativePath }) => {
      const grant = currentGrant();
      if (actionKind === grant.actionKind
        && (actionKind === 'shell_exec' || grant.targetPath === relativePath)) {
        authorizedGrants.delete(grant.callId);
        return;
      }
      throw new Error(`Side effect denied fail-closed: missing Runtime tool authorization grant for ${actionKind} (${relativePath}).`);
    },

  });

  let secureEnv = buildSecureEnv(currentWorkspace, explicitDevWorkspace);
  const picks = localAttachments((ref, limit) => secureEnv.readWorkspaceFileSecure(ref, limit));

  async function readWorkAttachment(selection: string | TaskFileSelection, readSignal = signal) {
    const client = activeSymbiosis;
    if (!client || !effectiveWorkSessionRef) throw Error('Reconnect to read task files.');
    const matching = await harness.commit(async tx => {
      const receipts = await tx.doc(OutboxReceiptsDoc, ROOT_CONVERSATION_ID);
      const ids: string[] = [];
      for (const receipt of Object.values(receipts.byRequestId)) {
        const candidates = receipt.workAttachments?.filter(file => typeof selection === 'string' ? file.artifactId === selection
          : file.displayName === selection.displayName && (selection.artifactId === undefined || file.artifactId === selection.artifactId));
        if (!candidates?.length) continue;
        // Only placed inputs have a transcript entry. Stopping the entire queue can
        // settle an unplaced follow-up without an explicit withdrawal.
        const input = await tx.submissionByRequest(ROOT_CONVERSATION_ID, receipt.requestId);
        if (input?.type === 'input' && input.entry !== undefined) ids.push(...candidates.map(file => file.artifactId));
      }
      return ids;
    }, context);
    if (!matching.length) throw Error('Select a file attached to this task.');
    if (matching.length > 1) throw Error('Multiple task attachments share this name. Include the exact artifactId.');
    const file = await client.readWorkAttachment(effectiveWorkSessionRef, matching[0]!, readSignal);
    if (activeSymbiosis !== client) throw Error('The task connection changed.');
    return file;
  }

  const models = createModels();
  const registry = createRegistry();
  registry.install(process.platform === 'win32' ? defineExtension({
    name: 'coding-tools',
    tools: [createReadTool(), createWriteTool(), createEditTool(), createPowerShellTool({ programs: ['powershell'] })],
  }) : CodingTools);
  registry.install(searchTools(() => currentWorkspace, signal, {
    directoryHost: () => secureEnv.workspaceBrowsingHost(),
    readWorkspaceFile: (rel, maxBytes) => secureEnv.readWorkspaceFileSecure(rel, maxBytes),
    authorizeLocalOrPrivateFetch,
    beforeFetch: () => currentGrant(),
  }));
  registry.install(sessionFileTools(
    services.storage.assets,
    sessionId,
    signal,
    (ref, bytes) => secureEnv.createImportedFile(ref, bytes, currentGrant),
    (ref, limit) => secureEnv.readWorkspaceFileSecure(ref, limit),
    currentGrant,
    readWorkAttachment,
  ));
  registry.install(transcriptionTools(services.ai, () => currentWorkspace, sessionId, signal));
  let issuedCall: (id: string) => ReturnType<typeof issuedIntegrationCall>;
  registry.install(integrationTools(services.integration, signal, (callId, args) => {
    const grant = currentGrant(callId);
    if (grant.actionKind !== 'integration_write' || grant.argsHash !== hashOutboxPayload(canonicalJsonStringify(args))) {
      throw new Error('Integration write requires a matching active tool authorization.');
    }
    authorizedGrants.delete(callId);
  }, { id: sessionId, assets: services.storage.assets, picks, issuedCall: id => issuedCall(id) }));
  registry.install(createApprovalsExtension({
    getPermissionMode: effectivePermission,
    getWorkspace: () => currentWorkspace,
    isExplicitDevWorkspace: () => explicitDevWorkspace,
    sessionAllowlist,
    integration: services.integration,
    getSymbiosis: () => activeSymbiosis,
    getWorkSessionRef: () => effectiveWorkSessionRef ?? sessionId,
    authorizedGrants,
    approvedInitialLocalPrivateFetch,
    activeTool,
    signal,
  }));
  registry.install(createCompactionExtension({
    readInputResolver,
    readContext: async (id, ctx) => {
      const conversation = await harness.conversation(id, ctx);
      if (!conversation) throw new Error('Compaction conversation no longer exists.');
      return conversation.context(ctx);
    },
    getWorkSessionRef: () => effectiveWorkSessionRef ?? sessionId,
    getAgentBinding: () => effectiveAgentBinding ?? '',
    getAgentHandle: () => effectiveAgentHandle ?? '',
    getSymbiosis: () => activeSymbiosis,
    onBudgetUpdated: (budget) => { effectiveContextBudgetTokens = budget; },
  }));
  registry.install(requestBudget);
  // A writable durable instance schedules every pending conversation in its
  // database. Separate databases let Resume and Stop affect the named session.
  const database = sessionDatabase(folder, sessionId);
  // v2.1 durability invariant: ALWAYS open pi-durable SQLite with verified WAL + synchronous=FULL (2).
  const durableDb = await openDurableFullStorage(database);
  const harness = await Harness.open(durableDb.storage, {
    models,
    registry,
    env: () => secureEnv,
    settings: { compaction: compactionSettings() },
  }, context);
  try {
    signal.throwIfAborted();
    const conversation = await harness.root(context, {
      agent: {
        cwd: currentWorkspace,
        instructions: defaultInstructions,
      },
    });
    const watch = await conversation.watch(context);
    issuedCall = id => issuedIntegrationCall(watch.value.entries, id);
    watch.start(async () => { if (!signal.aborted) onProgress(); });
    const storedAgent = await harness.snapshot(AgentDoc, conversation.id, context);
    let instructions = storedAgent?.instructions ?? defaultInstructions;
    const initialLive = await harness.snapshot(LiveDoc, conversation.id, context);
    let needsResume = Boolean(initialLive?.run);
    let signalResumed: (() => void) | undefined;
    const resume = needsResume ? new Promise<void>(resolve => { signalResumed = resolve; }) : undefined;
    function clearResumeRequirement() {
      needsResume = false;
      signalResumed?.();
      signalResumed = undefined;
    }
    instructionState = observeInstructions(
      (await harness.snapshot(OutboxReceiptsDoc, conversation.id, context)) ?? { byRequestId: {} },
      initialLive ?? {}, change => opts.onInstruction?.(change),
    );
    if (storedAgent && storedAgent.cwd !== currentWorkspace && !needsResume) {
      await harness.commit(async (tx) => {
        await configure(tx, conversation.id, { cwd: currentWorkspace });
      }, context);
    }

    let bound: { modelId: string; confirmation: string; contextWindowTokens?: number } | null = null;
    const applySymbiosisProvider = async (nextSymbiosis: HarnessBodySymbiosisClient) => {
      if (activeSymbiosis !== nextSymbiosis) authorizedGrants.clear();
      activeSymbiosis = nextSymbiosis;
      const resolvedBinding = effectiveAgentBinding ?? effectiveAgentHandle;
      if (!resolvedBinding) {
        bound = null;
        return;
      }
      const resolvedHandle = effectiveAgentHandle ?? resolvedBinding;
      const logicalId = logicalAgentModelId(resolvedBinding);
      const budgetTokens = nextSymbiosis.getEffectiveContextBudgetTokens();
      const symbiosisProvider = nimiBodySymbiosisProvider({
        symbiosis: nextSymbiosis,
        agentHandle: resolvedHandle,
        agentBinding: resolvedBinding,
        workSessionRef: effectiveWorkSessionRef ?? sessionId,
        label: logicalId,
        workspaceName: () => workspaceLabelOf(currentWorkspace) ?? 'workspace',
        workspaceInstructions: () => instructions === defaultInstructions ? '' : instructions,
        permissionMode: effectivePermission,
        contextWindow: budgetTokens,
        onBudgetUpdated: (budget) => { effectiveContextBudgetTokens = budget; },
        readInputResolver: async () => readInputResolver(await conversation.context(context)),
      });
      const confirmation = createHash('sha256').update(JSON.stringify(['body-symbiosis', logicalId])).digest('hex');
      const currentAgent = await harness.snapshot(AgentDoc, conversation.id, context);
      const currentSaved = await harness.snapshot(SessionModel, conversation.id, context);
      if (!currentAgent?.model || currentAgent.model.modelId !== logicalId || currentSaved?.confirmation !== confirmation) {
        await harness.commit(async (tx) => {
          await configure(tx, conversation.id, {
            model: { provider: 'nimi', modelId: logicalId },
            compaction: compactionSettings(budgetTokens),
          });
          Object.assign(await tx.doc(SessionModel, conversation.id), {
            confirmation,
          });
        }, context);
      }
      models.setProvider(symbiosisProvider);
      bound = { modelId: logicalId, confirmation, contextWindowTokens: budgetTokens };
    };

    if (activeSymbiosis) await applySymbiosisProvider(activeSymbiosis);

    const reportStatus = async (answered = false) => {
      if (signal.aborted || !onStatus) return;
      try {
        const live = await harness.snapshot(LiveDoc, conversation.id, context);
        const waitingSlot = live?.tools?.find((slot) => slot.status === 'sleeping');
        const pendingFetch = pendingFetchAuthorizations.values().next().value;
        const runningSlot = live?.tools?.find((slot) => slot.status === 'running' || slot.status === 'pending');
        const hasError = Boolean(live?.runFailure && live.runFailure.reason !== 'aborted');
        const hasPendingDecision = Boolean(waitingSlot || pendingFetch);
        const status: SessionStatus = hasPendingDecision
          ? 'waiting'
          : live?.run
            ? 'running'
            : hasError
              ? 'error'
              : 'idle';
        const lastMessage = watch.value.entries.flatMap((entry) => entry.model ?? []).reverse().find((message) => message.role === 'assistant');
        onStatus(
          { status, answered, needsResume: Boolean(live?.run) && needsResume,
            stopped: !live?.run && live?.runFailure?.reason === 'aborted', hasPendingDecision,
            activeTool: waitingSlot?.name ?? (pendingFetch ? 'web_fetch' : runningSlot?.name) },
          waitingSlot?.taskId ?? pendingFetch?.id ?? live?.run?.taskId ?? live?.runFailure?.taskId,
          lastMessage?.timestamp,
        );
      } catch {
        // Ignore transient status reads during close.
      }
    };
    triggerReportStatus = () => {
      instructionState.updateWaiting(pendingFetchAuthorizations.size > 0);
      void reportStatus();
    };

    harness.observeCommits({
      advance: (publication) => {
        if (publication.changes.length) {
          instructionState.advance(publication, pendingFetchAuthorizations.size > 0);
          onProgress();
          void reportStatus(publication.changes.some(change =>
            change.type === 'submission' && change.value.type === 'input' && change.value.status === 'done'));
        }
      },
      end: onProgress,
    });

    return {
      reader: harness,
      isScheduling: () => !needsResume,
      readWorkAttachment,
      attachSymbiosis: applySymbiosisProvider,
      async bindRuntimeSession(workSessionRef: string, agentBinding?: string, agentHandle?: string) {
        effectiveWorkSessionRef = workSessionRef;
        effectiveAgentBinding = agentBinding;
        effectiveAgentHandle = agentBinding ?? agentHandle;
        if (activeSymbiosis) {
          await applySymbiosisProvider(activeSymbiosis);
        }
      },
      setPermissionMode(mode: PermissionMode) {
        if (currentPermissionMode !== mode) authorizedGrants.clear();
        currentPermissionMode = mode;
        if (mode !== 'workspace-edit') {
          sessionAllowlist.clear();
        }
      },

      async setWorkspace(nextWorkspace: string, isExplicitDev = true) {
        signal.throwIfAborted();
        await harness.commit(async (tx) => {
          signal.throwIfAborted();
          if ((await tx.doc(LiveDoc, conversation.id)).run) {
            throw new Error('Stop the active task before changing the workspace folder.');
          }
          await configure(tx, conversation.id, { cwd: nextWorkspace });
        }, context);
        if (resolve(currentWorkspace) !== resolve(nextWorkspace) || explicitDevWorkspace !== isExplicitDev) {
          sessionAllowlist.clear();
          picks.clear();
        }
        currentWorkspace = nextWorkspace;
        explicitDevWorkspace = isExplicitDev;
        secureEnv = buildSecureEnv(currentWorkspace, explicitDevWorkspace);
      },
      listWorkspace: (folderName: string, offset: number) => listWorkspace(currentWorkspace, folderName, offset, signal, secureEnv.workspaceBrowsingHost()),
      previewFile: (ref: string, page?: number) => previewWorkspaceFile(currentWorkspace, ref, signal, page, secureEnv.workspaceBrowsingHost()),
      publishFile: (ref: string) => publishWorkspaceFile(services.storage.assets, sessionId, ref, signal, (path, limit) => secureEnv.readWorkspaceFileSecure(path, limit), requireWriteMode, 'sending'),
      async importMaterial(name: string, data: Uint8Array, transferOnly = false) {
        if (transferOnly) {
          signal.throwIfAborted();
          if (!name.trim() || /[\\/\x00-\x1f]/u.test(name)) throw Error('Invalid attachment name.');
          return picks.select({ name, ref: crypto.randomUUID() }, data, true);
        }
        const owner = secureEnv;
        const item = await copyMaterial(currentWorkspace, name, data, signal, (ref, bytes) => owner.createImportedFile(ref, bytes));
        if (owner !== secureEnv) throw Error('Workspace changed. Attach the file again.');
        return picks.select(item, data);
      },
      releaseMaterial(attachmentId: string) {
        if (typeof attachmentId !== 'string' || !attachmentId.startsWith('picked-')) return false;
        return picks.release(attachmentId);
      },
      listSnapshots(): readonly PreWriteSnapshotRecord[] {
        return secureEnv.getSnapshots();
      },
      async restoreSnapshot(snapshotId: string): Promise<{ restored: boolean; relativePath: string }> {
        signal.throwIfAborted();
        const res = await secureEnv.restorePreWriteSnapshot(snapshotId);
        onProgress();
        return res;
      },
      async importHistory(messages: HomeMessage[]) {
        if (!messages.length || watch.value.entries.some((entry) => HomeHistory.is(entry))) return;
        await harness.commit(async (tx) => {
          signal.throwIfAborted();
          await tx.appendEntry(HomeHistory, conversation.id, {
            data: { messages },
          });
        }, context);
      },
      revokeGrants() {
        authorizedGrants.clear();
      },
      pendingFetchDecision(taskId?: number): PendingDecision | undefined {
        const pending = taskId !== undefined
          ? pendingFetchAuthorizations.get(taskId)
          : pendingFetchAuthorizations.values().next().value;
        if (!pending) return undefined;
        return buildLocalPrivateFetchPendingDecision({
          taskId: pending.id,
          callId: pending.callId,
          revision: pending.revision,
          request: pending.request,
          rawArgumentsJson: pending.rawArgumentsJson,
          expiresAt: pending.expiresAt,
        });
      },
      close: () => {
        activeSymbiosis = undefined;
        for (const pending of [...pendingFetchAuthorizations.values()]) {
          pending.abort(new Error('Harness session closed.'));
        }
        approvedInitialLocalPrivateFetch.clear();
        picks.clear();
        sessionAllowlist.clear();
        authorizedGrants.clear();
        return harness.close(context);
      },
      async resolveDecision(taskId: number, revision: string, allow: boolean, feedback?: string) {
        signal.throwIfAborted();
        const trimmedFeedback = !allow && typeof feedback === 'string' && feedback.trim() ? feedback.trim().slice(0, 4000) : undefined;
        const liveFetch = pendingFetchAuthorizations.get(taskId);
        if (liveFetch) {
          if (liveFetch.revision !== revision || Date.now() > liveFetch.expiresAt) {
            if (Date.now() > liveFetch.expiresAt) liveFetch.settle(false);
            return 'stale' as const;
          }
          // Outbound local/private network fetches are PC-only and cannot be approved remotely.
          if (allow) return 'stale' as const;
          liveFetch.settle(false, trimmedFeedback);
          return 'recorded' as const;
        }
        const result = await harness.commit(async (tx) => {
          const pending = await readPendingDecision(tx, sessionId, decision.key('decision').signal, {
            permissionMode: currentPermissionMode,
            recentAiEditedPaths: secureEnv.getRecentAiEditedFiles().map((f) => f.relativePath),
            workspaceRoot: currentWorkspace,
            taskId,
          });
          if (pending.state !== 'review' || pending.taskId !== taskId || pending.revision !== revision) return 'closed';
          if (Date.now() > pending.expiresAt) return 'expired';
          if (allow && !pending.remoteApprovalAllowed) return 'open-on-pc-required';
          signal.throwIfAborted();
          return tx.signal(taskId as TaskId, decision, 'decision', trimmedFeedback ? { allow, feedback: trimmedFeedback } : { allow });
        }, context);
        if (result !== 'delivered') return 'stale' as const;
        signal.throwIfAborted();
        clearResumeRequirement();
        harness.resume();
        return 'recorded' as const;
      },
      async setInstructions(text: string) {
        const next = text || defaultInstructions;
        await harness.commit(async (tx) => {
          signal.throwIfAborted();
          if ((await tx.doc(LiveDoc, conversation.id)).run) throw new Error('Finish or stop the current task before changing its instructions.');
          await configure(tx, conversation.id, { instructions: next });
        }, context);
        instructions = next;
      },
      async snapshot() {
        signal.throwIfAborted();
        const live = await harness.snapshot(LiveDoc, conversation.id, context);
        const receipts = await harness.snapshot(OutboxReceiptsDoc, conversation.id, context);
        const waitingFetchCallIds = new Set([...pendingFetchAuthorizations.values()].map((item) => item.callId));
        const {
          entries,
          activeCalls,
          failureReasonCode,
          workspaceRevision,
        } = projectSessionTranscriptEntries({
          rawEntries: watch.value.entries,
          receipts,
          live,
          waitingFetchCallIds,
          currentWorkspace,
        });

        const recentAiEditedFiles: readonly RecentAiEditRecord[] = secureEnv.getRecentAiEditedFiles();
        const recentAiEditedPaths = recentAiEditedFiles.map((item) => item.relativePath);
        const decisions = (await Promise.all((live?.tools ?? []).map(async (slot) => {
          if (slot.status !== 'sleeping' || !slot.taskId) return;
          const call = activeCalls.get(slot.callId);
          const task = await harness.getTask(slot.taskId, context);
          if (!call || task?.state.status !== 'sleeping') return;
          let integrationMeta: { effect: 'read' | 'write'; targetDisplayName: string; operationDisplayName: string } | undefined;
          if (call.name === 'invoke_nimi_integration' || call.name === 'read_nimi_integration') {
            const args = call.arguments as Record<string, unknown>;
            const found = await lookupIntegrationOperation(services.integration, args.targetRef, args.operation, signal);
            if (found) {
              integrationMeta = {
                effect: found.effect,
                targetDisplayName: found.displayName,
                operationDisplayName: found.operationDisplayName,
              };
            }
          }
          const argsObj = (call.arguments ?? {}) as Record<string, unknown>;
          const isFreeShell = call.name === 'bash' || call.name === 'powershell';
          const targetPath = typeof argsObj.path === 'string' ? argsObj.path : undefined;
          const isControlPlane = Boolean(targetPath && (call.name === 'write' || call.name === 'edit') && isControlPlanePath(targetPath, currentWorkspace));
          const argumentsJson = JSON.stringify(call.arguments ?? {});
          const revision = createHash('sha256').update(JSON.stringify([sessionId, slot.taskId, call.id, call.name, argumentsJson])).digest('hex');
          let displayArgsObj = argsObj;
          const attachments = call.name === 'invoke_nimi_integration' && Array.isArray(argsObj.attachmentIds)
            ? argsObj.attachmentIds.map(id => picks.label(String(id)) ?? String(id)) : [];
          if (call.name === 'web_fetch' && typeof argsObj.url === 'string') {
            const fetchPreview = inspectWebFetchUrl(argsObj.url);
            if (fetchPreview && (fetchPreview.classification === 'loopback' || fetchPreview.classification === 'private-lan')) {
              displayArgsObj = {
                ...argsObj,
                url: fetchPreview.url,
                hostname: fetchPreview.hostname,
                ...(fetchPreview.resolvedAddress ? { resolvedAddress: fetchPreview.resolvedAddress } : {}),
                locality: fetchPreview.classification,
                isRedirect: false,
              };
            }
          }
          return {
            id: Number(slot.taskId),
            name: call.name,
            args: sanitizeDecisionArgsForDisplay(displayArgsObj),
            ...(attachments.length ? { attachments: sanitizeDecisionArgsForDisplay({attachments}).attachments as string[] } : {}),
            revision,
            allowSessionPermitted: canAllowToolForSession(effectivePermission(), call.name, isControlPlane, isFreeShell),
            isControlPlane,
            isFreeShell,
            ...(isFreeShell && recentAiEditedPaths.length ? { recentAiEditedWarning: recentAiEditedPaths } : {}),
            ...(integrationMeta ? integrationMeta : {}),
          };
        }))).filter((item) => item !== undefined);
        for (const pendingFetch of pendingFetchAuthorizations.values()) {
          decisions.push({
            id: pendingFetch.id,
            name: 'web_fetch',
            args: sanitizeDecisionArgsForDisplay(pendingFetch.displayArgs),
            revision: pendingFetch.revision,
            allowSessionPermitted: false,
            isControlPlane: false,
            isFreeShell: false,
          });
        }

        const partial = live?.generation?.message?.content.flatMap((item) => item.type === 'text' ? [item.text] : []).join('');
        const partialThinking = live?.generation?.message?.content.flatMap((item) => item.type === 'thinking' && item.thinking ? [item.thinking] : []).join('') || undefined;
        const activeTools = (live?.tools ?? []).map((slot) => {
          const call = activeCalls.get(slot.callId);
          return {
            callId: slot.callId,
            name: slot.name,
            status: slot.status,
            ...(slot.output ? { output: slot.output } : {}),
            ...(call ? { args: call.arguments as Record<string, unknown> } : {}),
          };
        });
        const inbox = await harness.snapshot(InboxDoc, conversation.id, context);
        const queued = (inbox?.items ?? []).flatMap(item => {
          if (item.mode !== 'followUp' || typeof item.content !== 'string') return [];
          const id = item.entry?.kind === 'nimi.body-input' ? item.entry.data : undefined;
          const receipt = typeof id === 'string' ? receipts?.byRequestId[id] : undefined;
          return [{ id: item.id, text: receipt?.displayText ?? item.content }];
        });
        const lastMessage = watch.value.entries.flatMap((entry) => entry.model ?? []).reverse().find((message) => message.role === 'assistant');
        const conflict = isModelConflict(live?.runFailure);
        const usage = lastMessage?.role === 'assistant' && !lastMessage.diagnostics?.some((item) => item.type === 'nimi.usage-unreported')
          ? { inputTokens: lastMessage.usage.input, outputTokens: lastMessage.usage.output }
          : undefined;
        signal.throwIfAborted();
        return {
          entries,
          decisions,
          partial,
          partialThinking,
          activeTools,
          workspace: currentWorkspace,
          workspaceRevision,
          snapshots: secureEnv.getSnapshots(),
          recentAiEditedFiles,
          queued,
          instructions: instructions === defaultInstructions ? '' : instructions,
          needsResume: Boolean(live?.run) && needsResume,
          stopped: !live?.run && live?.runFailure?.reason === 'aborted',
          hasPartner: Boolean(bound),
          permissionMode: currentPermissionMode,
          sessionAllowlist: [...sessionAllowlist],
          lastModelStepAt: lastMessage?.timestamp,
          contextWindowTokens: effectiveContextBudgetTokens ?? bound?.contextWindowTokens,
          usage,
          running: Boolean(live?.run),
          failureReasonCode,
          failure: conflict
            ? 'ai-config-revision-conflict'
            : live?.runFailure && live.runFailure.reason !== 'aborted'
              ? live.runFailure.detail ?? live.runFailure.reason
              : undefined,
        };
      },
      async stopInput(requestId: string) {
        const observe = () => harness.commit(async (tx) => {
          const input = await readSubmission(tx, conversation.id, requestId);
          if (input?.type !== 'input') return { status: 'not-found' } as const;
          const live = await tx.doc(LiveDoc, conversation.id);
          return {
            status: input.status,
            submission: input.id,
            task: live.run?.inputs.includes(input.id) ? live.run.taskId : undefined,
          };
        }, context);
        signal.throwIfAborted();
        let target = await observe();
        if (target.status === 'queued') {
          signal.throwIfAborted();
          const result = await harness.abortSubmission(target.submission, context, conversation.id);
          if (result === 'aborted') return 'requested' as const;
          target = await observe(); // Placement may have won the withdrawal race.
        }
        if (target.status === 'not-found') return 'not-found' as const;
        if (target.status === 'done' || target.status === 'unanswered') return 'settled' as const;
        if (target.task === undefined) return 'check-again' as const;
        signal.throwIfAborted();
        // A generation may finish or hand off between these calls. Its durable task
        // ID can never select the newer run, even when the session is reused.
        if (await harness.abortTask(target.task, context) === 'terminal') return 'check-again' as const;
        signal.throwIfAborted();
        clearResumeRequirement();
        harness.resume(); // On a reopened session, schedule only after the abort mark is durable.
        return 'requested' as const;
      },
      async submit(text: string, requestId: string, queue: boolean, outboxId?: string, localRequestId?: string,
        turn: Pick<OutboxReceiptRecord, 'localPermission' | 'remotePermission' | 'workAttachments' | 'displayText'> = {}) {
        signal.throwIfAborted();
        // Preserve the durable input identity across upgrades. The local mode
        // is recorded and compared independently of the content digest.
        const { localPermission, ...payload } = turn;
        const payloadHash = hashOutboxPayload(payload.remotePermission || payload.workAttachments ? JSON.stringify([text, payload]) : text);
        return harness.commit(async (tx) => {
          signal.throwIfAborted();
          // v2.1 idempotency invariant: inspect durable OutboxReceiptsDoc first so
          // re-delivered outbox_ids after withdraw return their receipt instead of
          // HARNESS_REQUEST_CONFLICT or re-running the withdrawn prompt.
          const receipts = await tx.doc(OutboxReceiptsDoc, conversation.id);
          const existingReceipt = receipts.byRequestId[requestId];
          if (existingReceipt) {
            if (existingReceipt.payloadHash !== payloadHash
              || (existingReceipt.localPermission && existingReceipt.localPermission !== localPermission)) {
              throw createSubmissionError('HARNESS_REQUEST_CONFLICT', 'This request ID already identifies another input.');
            }
            if (localPermission && !existingReceipt.localPermission) existingReceipt.localPermission = localPermission;
            if (localRequestId) existingReceipt.localRequestId = localRequestId;
            if (outboxId && !existingReceipt.outboxId) {
              existingReceipt.outboxId = outboxId;
              existingReceipt.updatedAt = Date.now();
            }
            return;
          }
          const prior = await tx.submissionByRequest(conversation.id, requestId);
          if (prior) {
            const savedEntry = prior.type === 'input' && prior.entry !== undefined
              ? (await tx.entry(prior.entry))?.model?.[0]
              : undefined;
            const pendingItem = prior.type === 'input' && prior.status === 'queued'
              ? (await tx.doc(InboxDoc, conversation.id)).items.find((item) => item.id === prior.id)
              : undefined;
            const accepted = savedEntry?.role === 'user'
              ? savedEntry.content
              : pendingItem && pendingItem.mode !== 'write' ? pendingItem.content : undefined;
            if (accepted === undefined && prior.type === 'input' && prior.status === 'unanswered') {
              // Reconcile a crash between abortSubmission and OutboxReceiptsDoc update cleanly.
              receipts.byRequestId[requestId] = {
                requestId,
                ...(outboxId ? { outboxId } : {}),
                ...(localRequestId ? { localRequestId } : {}),
                payloadHash,
                submissionId: typeof prior.id === 'number' ? prior.id : null,
                withdrawState: 'withdrawn',
                createdAt: Date.now(),
                updatedAt: Date.now(),
              };
              return;
            }
            if (accepted !== text) {
              throw createSubmissionError('HARNESS_REQUEST_CONFLICT', 'This request ID already identifies another or unavailable input.');
            }
            return;
          }
          const live = await tx.doc(LiveDoc, conversation.id);
          // admit() starts the scheduler even for a follow-up. Leave this delivery
          // unacknowledged until the PC explicitly resumes or stops the interrupted run.
          if (live.run && needsResume && resume && queue && !localRequestId) return { resume };
          if (live.run && (!queue || needsResume)) {
            throw createSubmissionError('HARNESS_SESSION_BUSY', 'Resume or stop the current task before starting another.');
          }
          const selection = await tx.doc(SessionModel, conversation.id);
          if (!bound || selection.confirmation !== bound.confirmation || (await tx.doc(AgentDoc, conversation.id)).model?.modelId !== bound.modelId) {
            throw createSubmissionError('HARNESS_MODEL_CHANGED', 'The session no longer has its confirmed partner. Reconnect to Nimi and try again.');
          }
          signal.throwIfAborted();
          // pi-durable ordering invariant: admit(tx, ...) runs BEFORE persisting our companion receipt doc.
          const submissionId = await conversation.admit(tx, {
            type: 'input',
            content: text,
            requestId,
            whenBusy: queue ? 'followUp' : 'reject',
            ...(outboxId ? { entry: { kind: 'nimi.body-input', data: outboxId } } : {}),
          });
          const now = Date.now();
          receipts.byRequestId[requestId] = {
            requestId,
            ...turn,
            ...(outboxId ? { outboxId } : {}),
            ...(localRequestId ? { localRequestId } : {}),
            payloadHash,
            submissionId,
            withdrawState: 'active',
            createdAt: now,
            updatedAt: now,
          };
        }, context);
      },
      // Gate 5: Unified local + remote atomic mandatory revision CAS inside a single commit tx.
      async decide(id: number, allow: boolean, feedback?: string, allowForSession = false, expectedRevision?: string) {
        signal.throwIfAborted();
        if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
          throw new Error('Decision revision is required to prevent stale approvals.');
        }
        const liveFetch = pendingFetchAuthorizations.get(id);
        if (liveFetch) {
          if (liveFetch.revision !== expectedRevision) {
            throw new Error('This operation changed before your decision was applied. Review the updated proposal.');
          }
          if (Date.now() > liveFetch.expiresAt) {
            liveFetch.settle(false);
            throw new Error('This approval request expired before a decision was recorded.');
          }
          const liveFeedback = !allow && typeof feedback === 'string' && feedback.trim() ? feedback.trim().slice(0, 4000) : undefined;
          liveFetch.settle(allow, liveFeedback);
          return 'delivered' as const;
        }
        const trimmedFeedback = !allow && typeof feedback === 'string' && feedback.trim() ? feedback.trim().slice(0, 4000) : undefined;
        let allowedToolForSession: string | undefined;
        const result = await harness.commit(async (tx) => {
          const pending = await readPendingDecision(tx, sessionId, decision.key('decision').signal, {
            permissionMode: currentPermissionMode,
            recentAiEditedPaths: secureEnv.getRecentAiEditedFiles().map((f) => f.relativePath),
            allowLargeLocal: true,
            workspaceRoot: currentWorkspace,
            taskId: id,
          });
          if (pending.state !== 'review' || pending.taskId !== id) {
            return 'stale' as const;
          }
          if (pending.revision !== expectedRevision) {
            return 'revision-mismatch' as const;
          }
          if (Date.now() > pending.expiresAt) {
            return 'expired' as const;
          }
          if (allow && allowForSession && pending.allowSessionPermitted) {
            allowedToolForSession = sessionAllowlistKeyForTool(pending.tool, pending.isControlPlane);
          }
          signal.throwIfAborted();
          return tx.signal(id as TaskId, decision, 'decision', trimmedFeedback ? { allow, feedback: trimmedFeedback } : { allow });
        }, context);
        if (result === 'revision-mismatch') throw new Error('This operation changed before your decision was applied. Review the updated proposal.');
        if (result === 'expired') throw new Error('This approval request expired before a decision was recorded.');
        if (result !== 'delivered') throw new Error('This operation is no longer waiting for a decision.');
        // Only mutate sessionAllowlist AFTER atomic CAS + signal delivery succeeded!
        if (allowedToolForSession) {
          sessionAllowlist.add(allowedToolForSession);
        }
        clearResumeRequirement();
        harness.resume();
        return result;
      },
      resume() {
        signal.throwIfAborted();
        if (needsResume) instructionState.resumed();
        clearResumeRequirement();
        harness.resume();
        triggerReportStatus();
        onProgress();
      },
      async withdraw(input: number) {
        signal.throwIfAborted();
        const result = await harness.abortSubmission(input as SubmissionId, context, conversation.id);
        if (result === 'already_placed') throw new Error('This follow-up has already started. Use Stop to end the task.');
        if (result !== 'aborted' && result !== 'settled') throw new Error('This follow-up is unavailable.');
        await harness.commit(async (tx) => {
          const receipts = await tx.doc(OutboxReceiptsDoc, conversation.id);
          for (const rec of Object.values(receipts.byRequestId)) {
            if (rec.submissionId === input) {
              rec.withdrawState = 'withdrawn';
              rec.updatedAt = Date.now();
            }
          }
        }, context);
      },
      async stop() {
        signal.throwIfAborted();
        authorizedGrants.clear();
        for (const pending of [...pendingFetchAuthorizations.values()]) {
          pending.abort(new Error('Task stopped by user.'));
        }
        if (!needsResume) return conversation.abort(context);
        const live = await harness.snapshot(LiveDoc, conversation.id, context);
        if (!live?.run) return;
        await harness.abortTask(live.run.taskId, context);
        signal.throwIfAborted();
        await conversation.abort(context);
        // Withdraw the admitted queue before releasing any deferred Runtime
        // instructions. A later delivery is independent of this local stop.
        clearResumeRequirement();
      },
    };
  } catch (error) {
    await harness.close(context);
    throw error;
  }
}

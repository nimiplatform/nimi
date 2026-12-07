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
import { hashOutboxPayload, openDurableFullStorage, OutboxReceiptsDoc } from './durable-sqlite.js';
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
  readSessionModel,
  readSubmission,
  selectionContextWindowTokens,
  sessionDatabase,
  type SessionRuntimeMeta,
  workspaceLabelOf,
} from './harness-session-model.js';
import { projectSessionTranscriptEntries } from './harness-transcript-projection.js';
import { HomeHistory, type parseHomeHandoff } from './home-handoff.js';
import { integrationTools, lookupIntegrationOperation } from './integration-tools.js';
import { nimiBodySymbiosisProvider, type ReasoningChoice } from './nimi-provider.js';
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
import { publishWorkspaceFile, sessionFileTools } from './session-files.js';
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
  configRef?: string;
  workspaceDir?: string;
  agentBinding?: string;
  agentHandle?: string;
  agentDisplayName?: string;
  symbiosis?: HarnessBodySymbiosisClient;
  requireSymbiosis?: boolean;
  allowSourceLocalDev?: boolean;
  allowInsecureTestFallback?: boolean;
  permissionMode: PermissionMode;
  reasoningEffort?: string;
  createSubmissionError: (
    code: 'HARNESS_REQUEST_CONFLICT' | 'HARNESS_SESSION_BUSY' | 'HARNESS_MODEL_CHANGED',
    message: string,
  ) => Error;
  onStatus?: (meta: SessionRuntimeMeta, latestTaskId?: number, lastStepAt?: number) => void;
  onProgress: () => void;
};

export async function openSession(opts: OpenSessionOptions) {
  const { folder, sessionId, services, signal, configRef, onProgress, onStatus, createSubmissionError } = opts;
  let effectiveWorkSessionRef = opts.workSessionRef?.trim() || undefined;
  let effectiveAgentBinding = opts.agentBinding?.trim() || undefined;
  // Once bound, use the selector issued with this work session. App handles are connection-scoped.
  let effectiveAgentHandle = (effectiveWorkSessionRef && effectiveAgentBinding) || opts.agentHandle?.trim() || effectiveAgentBinding;
  let effectiveAgentDisplayName = opts.agentDisplayName?.trim() || undefined;
  let activeSymbiosis: HarnessBodySymbiosisClient | undefined = opts.symbiosis;
  let currentWorkspace = opts.workspaceDir ?? sessionWorkspace(folder, sessionId);
  let explicitDevWorkspace = Boolean(opts.workspaceDir);
  let currentPermissionMode: PermissionMode = opts.permissionMode;
  let currentReasoningEffort: string | undefined = opts.reasoningEffort;
  let selectedRef: string | undefined = configRef;
  let effectiveContextBudgetTokens: number | undefined;
  const sessionAllowlist = new Set<string>();
  const activeTool = new AsyncLocalStorage<string>();
  const authorizedGrants = new Map<string, AuthorizedSideEffectGrant>();
  const approvedInitialLocalPrivateFetch = new Map<string, ApprovedInitialLocalPrivateFetch>();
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
  const legacyEntries = new Map<number, string>();
  async function readInputResolver(view: ActiveContext): Promise<InputResolver> {
    const unknownLegacy = new Set(view.entries.filter((entry) => entry.kind === 'pi.user' && !legacyEntries.has(entry.id)).map((entry) => entry.id));
    if (unknownLegacy.size) {
      const placed = await harness.commit(async (tx) => {
        const result: [number, string][] = [];
        const receipts = await tx.doc(OutboxReceiptsDoc, ROOT_CONVERSATION_ID);
        for (const rec of Object.values(receipts.byRequestId)) {
          if (!rec.outboxId || rec.withdrawState === 'withdrawn') continue;
          const submission = await tx.submissionByRequest(ROOT_CONVERSATION_ID, rec.requestId);
          if (submission?.type === 'input' && submission.entry !== undefined && unknownLegacy.has(submission.entry)) {
            result.push([submission.entry, rec.outboxId]);
          }
        }
        return result;
      }, context);
      for (const [entry, id] of placed) legacyEntries.set(entry, id);
    }
    const ids = new Map<string, (string | undefined)[]>();
    view.entries.forEach((entry, i) => {
      const id = entry.kind === 'nimi.body-input' && typeof entry.data === 'string' ? entry.data : legacyEntries.get(entry.id);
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
    ...(opts.symbiosis || opts.requireSymbiosis ? {
      authorizeSideEffect: async ({ actionKind, relativePath }) => {
        if (!activeSymbiosis || !activeSymbiosis.isReadyForProjections()) {
          if (opts.requireSymbiosis || activeSymbiosis) {
            throw new Error('Side effect denied fail-closed: Harness PC body symbiosis lease is offline.');
          }
          return;
        }
        // Verify that beforeTool already synchronously authorized this exact side effect
        // on the CURRENT active leaseEpoch with Runtime's once-only AuthorizeBodySideEffect.
        const currentEpoch = activeSymbiosis.getLeaseEpoch();
        const callId = activeTool.getStore();
        const grant = callId ? authorizedGrants.get(callId) : undefined;
        if (grant && grant.leaseEpoch === currentEpoch && actionKind === grant.actionKind
          && (actionKind === 'shell_exec' || grant.targetPath === relativePath)) {
          authorizedGrants.delete(grant.callId);
          return;
        }
        throw new Error(`Side effect denied fail-closed: missing Runtime tool authorization grant for ${actionKind} (${relativePath}).`);
      },
    } : {}),
  });

  let secureEnv = buildSecureEnv(currentWorkspace, explicitDevWorkspace);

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
  }));
  registry.install(sessionFileTools(
    services.storage.assets,
    sessionId,
    signal,
    (ref, bytes) => secureEnv.createImportedFile(ref, bytes),
    (ref, limit) => secureEnv.readWorkspaceFileSecure(ref, limit),
  ));
  registry.install(transcriptionTools(services.ai, () => currentWorkspace, sessionId, signal, () => selectedRef));
  registry.install(integrationTools(services.integration, signal, (callId, args) => {
    if (!opts.requireSymbiosis && !activeSymbiosis) return;
    const grant = authorizedGrants.get(callId);
    if (!activeSymbiosis?.isReadyForProjections() || !grant || grant.leaseEpoch !== activeSymbiosis.getLeaseEpoch()
      || grant.actionKind !== 'integration_write' || grant.argsHash !== hashOutboxPayload(canonicalJsonStringify(args))) {
      throw new Error('Integration write requires a matching active tool authorization.');
    }
    authorizedGrants.delete(callId);
  }));
  registry.install(createApprovalsExtension({
    getPermissionMode: () => currentPermissionMode,
    getWorkspace: () => currentWorkspace,
    isExplicitDevWorkspace: () => explicitDevWorkspace,
    sessionAllowlist,
    integration: services.integration,
    getSymbiosis: () => activeSymbiosis,
    requireSymbiosis: opts.requireSymbiosis,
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
    requireSymbiosis: opts.requireSymbiosis,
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
    const saved = await harness.snapshot(SessionModel, ROOT_CONVERSATION_ID, context);
    let reviewedConflict = saved?.reviewedConflict;
    selectedRef = saved?.configRef ?? configRef;
    const conversation = await harness.root(context, {
      agent: {
        cwd: currentWorkspace,
        instructions: defaultInstructions,
      },
    });
    const watch = await conversation.watch(context);
    watch.start(async () => {});
    const storedAgent = await harness.snapshot(AgentDoc, conversation.id, context);
    let instructions = storedAgent?.instructions ?? defaultInstructions;
    let needsResume = Boolean((await harness.snapshot(LiveDoc, conversation.id, context))?.run);
    if (storedAgent && storedAgent.cwd !== currentWorkspace && !needsResume) {
      await harness.commit(async (tx) => {
        await configure(tx, conversation.id, { cwd: currentWorkspace });
      }, context);
    }

    let bound: Awaited<ReturnType<typeof readSessionModel>> | null = null;
    const hasAuthorizedPartner = () => Boolean(
      (effectiveWorkSessionRef && effectiveAgentBinding)
      || effectiveAgentHandle
      || effectiveAgentBinding,
    );
    const applySymbiosisProvider = async (nextSymbiosis: HarnessBodySymbiosisClient) => {
      activeSymbiosis = nextSymbiosis;
      if (!hasAuthorizedPartner()) {
        bound = null;
        return;
      }
      const resolvedBinding = effectiveAgentBinding ?? effectiveAgentHandle!;
      const resolvedHandle = effectiveAgentHandle ?? resolvedBinding;
      const resolvedLabel = effectiveAgentDisplayName ?? resolvedBinding;
      const logicalId = logicalAgentModelId(resolvedBinding);
      const budgetTokens = nextSymbiosis.getEffectiveContextBudgetTokens();
      const symbiosisProvider = nimiBodySymbiosisProvider({
        symbiosis: nextSymbiosis,
        agentHandle: resolvedHandle,
        agentBinding: resolvedBinding,
        workSessionRef: effectiveWorkSessionRef ?? sessionId,
        label: resolvedLabel,
        workspaceName: () => workspaceLabelOf(currentWorkspace) ?? 'workspace',
        permissionMode: () => currentPermissionMode,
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
            configRef: selectedRef ?? 'main',
            confirmation,
          });
        }, context);
      }
      models.setProvider(symbiosisProvider);
      bound = {
        label: resolvedLabel,
        selection: {
          capabilityContract: 'text.generate',
          state: 'ready',
          resource: null,
          reasons: [],
          ...(budgetTokens === undefined ? {} : {
            capabilityProfile: {
              contextWindowTokens: budgetTokens,
              wireDialect: '',
              inputRoles: [],
              silentIgnoreFields: [],
            },
          }),
        },
        modelId: logicalId,
        provider: symbiosisProvider,
        confirmation,
        configRef: selectedRef ?? 'main',
        revision: 'symbiosis',
        localLoadoutRef: undefined,
        localLoadoutRevision: undefined,
        reasoningChoices: [],
      };
    };

    if (activeSymbiosis) {
      // Fork 3 canonical cutover: inference routes exclusively through StreamLocalAgentBodyStep
      // using stable logical model ID local-agent:<agentBinding>.
      await applySymbiosisProvider(activeSymbiosis);
    } else if (!opts.requireSymbiosis) {
      const current = await readSessionModel(services, signal, selectedRef, () => currentReasoningEffort, opts.agentBinding);
      const capture = watch.value.entries.flatMap((entry) => entry.model ?? []).flatMap((message) => (
        message.role === 'assistant' ? message.diagnostics?.filter((item) => item.type === 'nimi.config-captured') ?? [] : []
      )).at(-1)?.details;
      const samePreviousSelection = saved?.confirmation
        ? saved.confirmation === current?.confirmation
        : !capture || (capture.configRef === current?.configRef && capture.revision === current?.revision
          && capture.localLoadoutRef === current?.localLoadoutRef && capture.localLoadoutRevision === current?.localLoadoutRevision);
      bound = current && samePreviousSelection && (!storedAgent?.model || storedAgent.model.modelId === current.modelId) ? current : null;
      if (bound) {
        const initial = bound;
        if (!saved?.confirmation || !storedAgent?.model) {
          await harness.commit(async (tx) => {
            await configure(tx, conversation.id, {
              model: { provider: 'nimi', modelId: initial.modelId },
              compaction: compactionSettings(selectionContextWindowTokens(initial.selection)),
            });
            Object.assign(await tx.doc(SessionModel, conversation.id), { configRef: initial.configRef, confirmation: initial.confirmation });
          }, context);
        }
        selectedRef = initial.configRef;
        models.setProvider(initial.provider);
      }
    }

    const reportStatus = async () => {
      if (signal.aborted || !onStatus) return;
      try {
        const live = await harness.snapshot(LiveDoc, conversation.id, context);
        const waitingSlot = live?.tools?.find((slot) => slot.status === 'sleeping');
        const pendingFetch = pendingFetchAuthorizations.values().next().value;
        const runningSlot = live?.tools?.find((slot) => slot.status === 'running' || slot.status === 'pending');
        const conflict = isModelConflict(live?.runFailure);
        const reviewNeeded = conflict && live?.runFailure?.taskId !== reviewedConflict;
        const hasError = Boolean(reviewNeeded || (live?.runFailure && live.runFailure.reason !== 'aborted'));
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
          { status, hasPendingDecision, activeTool: waitingSlot?.name ?? (pendingFetch ? 'web_fetch' : runningSlot?.name) },
          waitingSlot?.taskId ?? pendingFetch?.id ?? live?.run?.taskId ?? live?.runFailure?.taskId,
          lastMessage?.timestamp,
        );
      } catch {
        // Ignore transient status reads during close.
      }
    };
    triggerReportStatus = () => { void reportStatus(); };

    harness.observeCommits({
      advance: (publication) => {
        if (publication.changes.length) {
          onProgress();
          void reportStatus();
        }
      },
      end: onProgress,
    });

    return {
      reader: harness,
      async attachSymbiosis(nextSymbiosis: HarnessBodySymbiosisClient, agentBinding?: string, agentHandle?: string, agentDisplayName?: string) {
        if (!effectiveWorkSessionRef) {
          if (agentBinding?.trim()) effectiveAgentBinding = agentBinding.trim();
          if (agentHandle?.trim()) effectiveAgentHandle = agentHandle.trim();
          if (agentDisplayName?.trim()) effectiveAgentDisplayName = agentDisplayName.trim();
        }
        await applySymbiosisProvider(nextSymbiosis);
      },
      async bindRuntimeSession(workSessionRef: string, agentBinding?: string, agentHandle?: string, agentDisplayName?: string) {
        effectiveWorkSessionRef = workSessionRef;
        if (agentBinding?.trim()) effectiveAgentBinding = agentBinding.trim();
        if (agentBinding?.trim() || agentHandle?.trim()) {
          effectiveAgentHandle = agentBinding?.trim() || agentHandle?.trim() || effectiveAgentHandle;
        }
        if (agentDisplayName?.trim()) effectiveAgentDisplayName = agentDisplayName.trim();
        if (activeSymbiosis) {
          await applySymbiosisProvider(activeSymbiosis);
        }
      },
      setPermissionMode(mode: PermissionMode) {
        currentPermissionMode = mode;
        if (mode !== 'workspace-edit') {
          sessionAllowlist.clear();
        }
      },
      setReasoningEffort(effort: string | undefined) {
        currentReasoningEffort = effort;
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
        }
        currentWorkspace = nextWorkspace;
        explicitDevWorkspace = isExplicitDev;
        secureEnv = buildSecureEnv(currentWorkspace, explicitDevWorkspace);
      },
      listWorkspace: (folderName: string, offset: number) => listWorkspace(currentWorkspace, folderName, offset, signal, secureEnv.workspaceBrowsingHost()),
      previewFile: (ref: string, page?: number) => previewWorkspaceFile(currentWorkspace, ref, signal, page, secureEnv.workspaceBrowsingHost()),
      publishFile: (ref: string) => publishWorkspaceFile(services.storage.assets, sessionId, ref, signal, (path, limit) => secureEnv.readWorkspaceFileSecure(path, limit)),
      importMaterial: (name: string, data: Uint8Array) => copyMaterial(currentWorkspace, name, data, signal, (ref, bytes) => secureEnv.createImportedFile(ref, bytes)),
      listSnapshots(): readonly PreWriteSnapshotRecord[] {
        return secureEnv.getSnapshots();
      },
      async restoreSnapshot(snapshotId: string): Promise<{ restored: boolean; relativePath: string }> {
        signal.throwIfAborted();
        const res = await secureEnv.restorePreWriteSnapshot(snapshotId);
        onProgress();
        return res;
      },
      async importHistory(messages: ReturnType<typeof parseHomeHandoff>['messages']) {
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
      getLatestMilestoneSummary() {
        const deliverablePaths = secureEnv.getRecentAiEditedFiles().slice(0, 12).map((f) => f.relativePath);
        return { deliverablePaths };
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
        for (const pending of [...pendingFetchAuthorizations.values()]) {
          pending.abort(new Error('Harness session closed.'));
        }
        approvedInitialLocalPrivateFetch.clear();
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
        needsResume = false;
        harness.resume();
        return 'recorded' as const;
      },
      async reviewModel(confirmation?: string, requestedRef?: string) {
        if (opts.requireSymbiosis) {
          throw new Error('Model routing is managed by Nimi Home and Runtime in Brain-Body Symbiosis mode; switch the active Partner model in Nimi Home.');
        }
        const next = await readSessionModel(services, signal, requestedRef ?? selectedRef, () => currentReasoningEffort);
        if (!next) throw new Error('Choose a configuration with an available text model.');
        const preview = { label: next.label, confirmation: next.confirmation, configRef: next.configRef };
        if (confirmation === undefined) return preview;
        if (next.confirmation !== confirmation) throw new Error('The model settings changed again. Review the latest selection.');
        const acknowledged = await harness.commit(async (tx) => {
          signal.throwIfAborted();
          const live = await tx.doc(LiveDoc, conversation.id);
          if (live.run) throw new Error('Stop the active task before switching models.');
          await configure(tx, conversation.id, {
            model: { provider: 'nimi', modelId: next.modelId },
            compaction: compactionSettings(selectionContextWindowTokens(next.selection)),
          });
          const selection = await tx.doc(SessionModel, conversation.id);
          Object.assign(selection, { configRef: next.configRef, confirmation: next.confirmation });
          if (live.runFailure && isModelConflict(live.runFailure)) selection.reviewedConflict = live.runFailure.taskId;
          return selection.reviewedConflict;
        }, context);
        reviewedConflict = acknowledged;
        models.setProvider(next.provider);
        bound = next;
        selectedRef = next.configRef;
        return preview;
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
        const waitingFetchCallIds = new Set([...pendingFetchAuthorizations.values()].map((item) => item.callId));
        const {
          entries,
          activeCalls,
          failureReasonCode,
          workspaceRevision,
        } = projectSessionTranscriptEntries({
          rawEntries: watch.value.entries,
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
            revision,
            allowSessionPermitted: canAllowToolForSession(currentPermissionMode, call.name, isControlPlane, isFreeShell),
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
        const queued = (inbox?.items ?? []).flatMap((item) => item.mode === 'followUp' && typeof item.content === 'string' ? [{ id: item.id, text: item.content }] : []);
        const lastMessage = watch.value.entries.flatMap((entry) => entry.model ?? []).reverse().find((message) => message.role === 'assistant');
        const conflict = isModelConflict(live?.runFailure);
        const reviewNeeded = conflict && live?.runFailure?.taskId !== reviewedConflict;
        const usage = lastMessage?.role === 'assistant' && !lastMessage.diagnostics?.some((item) => item.type === 'nimi.usage-unreported')
          ? { inputTokens: lastMessage.usage.input, outputTokens: lastMessage.usage.output }
          : undefined;
        const reasoningChoices: ReasoningChoice[] = bound?.reasoningChoices ?? [];
        const effectiveEffort = currentReasoningEffort && reasoningChoices.some((choice) => choice.value === currentReasoningEffort)
          ? currentReasoningEffort
          : 'default';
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
          configRef: selectedRef,
          model: reviewNeeded ? undefined : bound?.label,
          reasoningChoices,
          reasoningEffort: effectiveEffort,
          permissionMode: currentPermissionMode,
          sessionAllowlist: [...sessionAllowlist],
          lastModelStepAt: lastMessage?.timestamp,
          contextWindowTokens: effectiveContextBudgetTokens ?? selectionContextWindowTokens(bound?.selection),
          usage,
          running: Boolean(live?.run),
          failureReasonCode,
          failure: conflict
            ? (reviewNeeded ? 'ai-config-revision-conflict' : undefined)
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
        needsResume = false;
        harness.resume(); // On a reopened session, schedule only after the abort mark is durable.
        return 'requested' as const;
      },
      async submit(text: string, requestId: string, queue: boolean, outboxId?: string, localRequestId?: string) {
        signal.throwIfAborted();
        const payloadHash = hashOutboxPayload(text);
        await harness.commit(async (tx) => {
          signal.throwIfAborted();
          // v2.1 idempotency invariant: inspect durable OutboxReceiptsDoc first so
          // re-delivered outbox_ids after withdraw return their receipt instead of
          // HARNESS_REQUEST_CONFLICT or re-running the withdrawn prompt.
          const receipts = await tx.doc(OutboxReceiptsDoc, conversation.id);
          const existingReceipt = receipts.byRequestId[requestId];
          if (existingReceipt) {
            if (existingReceipt.payloadHash !== payloadHash) {
              throw createSubmissionError('HARNESS_REQUEST_CONFLICT', 'This request ID already identifies another input.');
            }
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
          if (live.run && (!queue || needsResume)) {
            throw createSubmissionError('HARNESS_SESSION_BUSY', 'Resume or stop the current task before starting another.');
          }
          const selection = await tx.doc(SessionModel, conversation.id);
          const reviewNeeded = isModelConflict(live.runFailure) && live.runFailure?.taskId !== selection.reviewedConflict;
          if (!bound || reviewNeeded || selection.confirmation !== bound.confirmation || (await tx.doc(AgentDoc, conversation.id)).model?.modelId !== bound.modelId) {
            throw createSubmissionError('HARNESS_MODEL_CHANGED', 'The configured model changed. This session needs an explicit model switch.');
          }
          signal.throwIfAborted();
          // pi-durable ordering invariant: submit(tx, ...) runs BEFORE persisting our companion receipt doc.
          const submissionId = await conversation.submit(tx, {
            type: 'input',
            content: text,
            requestId,
            whenBusy: queue ? 'followUp' : 'reject',
            ...(outboxId ? { entry: { kind: 'nimi.body-input', data: outboxId } } : {}),
          });
          const now = Date.now();
          receipts.byRequestId[requestId] = {
            requestId,
            ...(outboxId ? { outboxId } : {}),
            ...(localRequestId ? { localRequestId } : {}),
            payloadHash,
            submissionId: typeof submissionId === 'number' ? submissionId : null,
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
        needsResume = false;
        harness.resume();
        return result;
      },
      resume() {
        signal.throwIfAborted();
        needsResume = false;
        harness.resume();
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
        for (const pending of [...pendingFetchAuthorizations.values()]) {
          pending.abort(new Error('Task stopped by user.'));
        }
        if (!needsResume) return conversation.abort(context);
        const live = await harness.snapshot(LiveDoc, conversation.id, context);
        if (!live?.run) return;
        await harness.abortTask(live.run.taskId, context);
        signal.throwIfAborted();
        needsResume = false;
        await conversation.abort(context);
      },
    };
  } catch (error) {
    await harness.close(context);
    throw error;
  }
}

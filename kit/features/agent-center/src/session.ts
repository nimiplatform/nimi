import { createAgentReferenceVoiceController, type AgentReferenceVoiceController } from './reference-voice.js';
import { createRendererFlowId, logRendererEvent } from '@nimiplatform/kit/telemetry';
import {
  asNimiError,
  type NimiSharedLocalAgentAIConfigOptionsQuery,
  type NimiSharedLocalAgentAIConfigOptionsResult,
  type NimiSharedLocalAgentAIConfigSnapshot,
  type NimiAIConfigSnapshot,
  type NimiSharedLocalAgentAIConfigOverwriteResult,
  type NimiSharedLocalAgentCapabilityParticipation,
  type NimiLocalAppAgentAutonomyProjection,
  type NimiLocalAppAgentConfigureClient,
  type NimiLocalAppAgentConversationContextProjection,
  type NimiLocalAppAgentHandle,
  type NimiLocalAppClient,
  type NimiLocalAppAgentPresentationIntent,
  type NimiLocalAppAgentPresentationProfile,
  type NimiLocalAppAgentPresentationProjection,
} from '@nimiplatform/kit/core/sdk-contract';
import type {
  ModelConfigEffectiveSelectionProjection,
} from '@nimiplatform/kit/features/model-config/headless';
import { buildAgentCenterState, replaceAgentCenterMemoryProjection, replaceAgentCenterSharedAIConfig } from './state.js';
import { appearanceFileIssue } from './appearance-file-issue.js';
import { workCover } from './work-cover.js';
import type {
  AgentCenterActionAvailability,
  AgentCenterActionAvailabilityProjection,
  AgentCenterActionUnavailableReason,
  AgentCenterAppManagerSnapshot,
  AgentCenterConversationContextMutation,
  AgentCenterAppearanceAdapter,
  AgentCenterAppearanceProjection,
  AgentCenterHostAppearanceSelection,
  AgentCenterHostMechanics,
  AgentCenterResourcePackPlacementAdapter,
  AgentCenterResourcePackPlacementAvailability,
  AgentCenterResourcePackPlacementResult,
  AgentCenterResourcePackSelectionProjection,
  AgentCenterResourcePackTargetController,
  AgentCenterResourcePackTargetSnapshot,
  AgentCenterVoiceCatalogOption,
  AgentCenterVoiceCatalogProjection,
  AgentCenterVoiceCatalogSourceProjection,
  AgentCenterAutonomyMutation,
  AgentCenterAutonomyProjection,
  AgentCenterAIConfigMutation,
  AgentCenterMemoryMutationResult,
  AgentCenterMemoryProjection,
  AgentCenterNextStepAction,
  AgentCenterPresentationCommitInput,
  AgentCenterPresentationIntent,
  AgentCenterSharedAIConfigProjection,
  AgentCenterProductAction,
  AgentCenterSession,
  AgentCenterSnapshot,
  AgentCenterReadProgress,
  AgentCenterState,
  AgentCenterStateInput,
} from './types.js';

const ACTIONS: readonly AgentCenterProductAction[] = [
  'getSharedAIConfig',
  'overwriteSharedAIConfig',
  'readAutonomy',
  'updateAutonomy',
  'updateConversationContext',
  'inspectMemory',
  'correctMemory',
  'forgetMemory',
  'switchMemory',
  'deleteAllMemory',
  'replaceAppearance',
  'restorePreviousAppearance',
];

const MEMORY_ITEM_WINDOW_LIMIT = 200;

const AVAILABLE: AgentCenterActionAvailability = Object.freeze({
  state: 'available', reason: null, nextStep: null,
});

const RESOURCE_PACK_PLACEMENT_UNAVAILABLE: AgentCenterResourcePackPlacementAvailability = Object.freeze({
  state: 'unavailable',
  reasonCode: 'operation-unavailable',
  actionHint: 'retry_resource_pack_placement',
});

function nextStep(reason: AgentCenterActionUnavailableReason): AgentCenterNextStepAction {
  switch (reason) {
    case 'selection-required':
    case 'unsupported':
    case 'operation-unavailable':
    case 'owner-rejected': return 'openRuntimeSettings';
    case 'runtime-offline':
    case 'unknown': return 'retry';
  }
}

function unavailable(reason: AgentCenterActionUnavailableReason): AgentCenterActionAvailability {
  return Object.freeze({ state: 'unavailable', reason, nextStep: nextStep(reason) });
}

function allUnavailable(reason: AgentCenterActionUnavailableReason): AgentCenterActionAvailabilityProjection {
  return Object.freeze(Object.fromEntries(ACTIONS.map((action) => [action, unavailable(reason)]))) as AgentCenterActionAvailabilityProjection;
}

function projectOwnerActionAvailability(
  manager: AgentCenterAppManagerSnapshot,
): AgentCenterActionAvailabilityProjection {
  return Object.freeze(Object.fromEntries(ACTIONS.map((action) => {
    if (action === 'updateConversationContext') {
      const context = manager.conversationContext;
      return [action, context?.canUpdate ? AVAILABLE : unavailable(context ? 'owner-rejected' : 'selection-required')];
    }
    const owner = manager.actionAvailability[action];
    if (owner.state === 'available') return [action, AVAILABLE];
    const reason: AgentCenterActionUnavailableReason = owner.reason === 'operation-unavailable'
      ? 'operation-unavailable'
      : owner.reason === 'owner-unavailable'
        ? 'owner-rejected'
        : 'selection-required';
    return [action, unavailable(reason)];
  }))) as AgentCenterActionAvailabilityProjection;
}

function applyMemorySelectionAvailability(
  availability: AgentCenterActionAvailabilityProjection,
  memory: AgentCenterMemoryProjection,
): AgentCenterActionAvailabilityProjection {
  const hasCurrentMemory = memory.items.some((item) => item.lifecycle === 'current');
  const hasAnyMemory = memory.currentCount + memory.supersededCount + memory.forgottenCount > 0;
  const demoteAvailable = (
    current: AgentCenterActionAvailability,
    selected: boolean,
  ): AgentCenterActionAvailability => selected || current.state === 'unavailable'
    ? current
    : unavailable('selection-required');
  return Object.freeze({
    ...availability,
    correctMemory: demoteAvailable(availability.correctMemory, hasCurrentMemory),
    forgetMemory: demoteAvailable(availability.forgetMemory, hasCurrentMemory),
    deleteAllMemory: demoteAvailable(availability.deleteAllMemory, hasAnyMemory),
  });
}

type SharedAIConfigRead = {
  readonly sharedAIConfig: AgentCenterSharedAIConfigProjection | null;
  readonly effectiveSelections: readonly ModelConfigEffectiveSelectionProjection[];
  readonly participation: readonly NimiSharedLocalAgentCapabilityParticipation[];
};

type SessionReadResult = {
  readonly state: AgentCenterStateInput;
  readonly reads: AgentCenterReadProgress;
  readonly availability: AgentCenterActionAvailabilityProjection;
  readonly errors: readonly string[];
};

const PENDING_READS: AgentCenterReadProgress = Object.freeze({
  manager: 'pending', sharedAIConfig: 'pending', autonomy: 'pending', presentation: 'pending', memory: 'pending',
});
const FAILED_READS: AgentCenterReadProgress = Object.freeze({
  manager: 'failed', sharedAIConfig: 'failed', autonomy: 'failed', presentation: 'failed', memory: 'failed',
});
function readProgress(result: PromiseSettledResult<unknown>): 'loaded' | 'failed' {
  return result.status === 'fulfilled' ? 'loaded' : 'failed';
}

type MutationRunResult<T> = {
  readonly result: T;
  readonly adopt: boolean;
};

type MutationDomain = 'shared-ai-config' | 'autonomy' | 'memory' | 'appearance' | 'conversation-context';

function mutationDomain(action: AgentCenterProductAction): MutationDomain {
  switch (action) {
    case 'getSharedAIConfig':
    case 'overwriteSharedAIConfig':
      return 'shared-ai-config';
    case 'readAutonomy':
    case 'updateAutonomy':
      return 'autonomy';
    case 'updateConversationContext': return 'conversation-context';
    case 'inspectMemory':
    case 'correctMemory':
    case 'forgetMemory':
    case 'switchMemory':
    case 'deleteAllMemory':
      return 'memory';
    case 'replaceAppearance':
    case 'restorePreviousAppearance':
      return 'appearance';
  }
}

type ResourcePackMutationResolution = Readonly<
  | { outcome: 'committed'; projection: NimiLocalAppAgentPresentationProjection }
  | { outcome: 'conflict'; projection: NimiLocalAppAgentPresentationProjection; error: Error }
  | { outcome: 'pending'; error: Error }
>;

interface SessionTransport {
  readonly referenceVoice: AgentReferenceVoiceController | null;
  useReferenceVoice?: () => Promise<AgentCenterAppearanceProjection>;
  readonly appearanceAdapter: AgentCenterAppearanceAdapter | null;
  readonly resourcePackTargetController: AgentCenterResourcePackTargetController | null;
  readonly resourcePackPlacement: AgentCenterResourcePackPlacementAdapter | null;
  read(onOverview?: (read: SessionReadResult) => void): Promise<SessionReadResult>;
  readManager(): Promise<AgentCenterAppManagerSnapshot>;
  readSharedAIConfig(): Promise<SharedAIConfigRead>;
  overwriteSharedAIConfig(input: AgentCenterAIConfigMutation): Promise<NimiSharedLocalAgentAIConfigOverwriteResult>;
  listSharedAIConfigOptions(input: NimiSharedLocalAgentAIConfigOptionsQuery): Promise<NimiSharedLocalAgentAIConfigOptionsResult>;
  updateAutonomy(input: AgentCenterAutonomyMutation, current: AgentCenterState['autonomy']): Promise<AgentCenterAutonomyProjection>;
  updateConversationContext(input: AgentCenterConversationContextMutation): Promise<NimiLocalAppAgentConversationContextProjection>;
  correctMemory(input: { readonly memoryId: string; readonly correctedContent: string }): Promise<AgentCenterMemoryMutationResult>;
  forgetMemory(input: { readonly memoryIds: readonly string[]; readonly confirmed: true }): Promise<AgentCenterMemoryMutationResult>;
  setMemoryEnabled(enabled: boolean): Promise<AgentCenterMemoryMutationResult>;
  deleteAllMemory(input: { readonly confirmed: true }): Promise<AgentCenterMemoryMutationResult>;
  loadMoreMemory(pageToken: string): Promise<AgentCenterMemoryProjection>;
  replaceAppearance(input: AgentCenterPresentationCommitInput): Promise<AgentCenterStateInput | AgentCenterState | AgentCenterAppearanceProjection>;
  restorePreviousAppearance(): Promise<AgentCenterStateInput | AgentCenterState | AgentCenterAppearanceProjection>;
  selectResourcePack?: () => Promise<AgentCenterAppearanceProjection>;
  cancelResourcePackPreview(): boolean;
  commitResourcePack(): Promise<ResourcePackMutationResolution>;
  adoptResourcePackCommit(projection: NimiLocalAppAgentPresentationProjection): Promise<AgentCenterAppearanceProjection>;
  adoptResourcePackReconciliation(projection: NimiLocalAppAgentPresentationProjection): Promise<AgentCenterAppearanceProjection>;
  commitResourcePackClear(): Promise<ResourcePackMutationResolution>;
  adoptResourcePackClear(projection: NimiLocalAppAgentPresentationProjection): Promise<AgentCenterAppearanceProjection>;
  retryResourcePack(): Promise<AgentCenterAppearanceProjection>;
  disposeResourcePack(): void;
}

function isBuiltState(value: AgentCenterState | AgentCenterStateInput): value is AgentCenterState {
  return Array.isArray((value as AgentCenterState).sections)
    && Array.isArray((value as AgentCenterState).capabilities);
}

function stateWithAvailability(
  value: AgentCenterState | AgentCenterStateInput,
  availability: AgentCenterActionAvailabilityProjection,
): AgentCenterState {
  const state = isBuiltState(value) ? value : buildAgentCenterState(value);
  const modelAvailable = availability.overwriteSharedAIConfig.state === 'available';
  const autonomyAvailable = availability.updateAutonomy.state === 'available';
  return {
    ...state,
    agentAIConfigMutationDisabledReason: modelAvailable
      ? state.agentAIConfigMutationDisabledReason
      : 'action-unavailable',
    autonomy: {
      ...state.autonomy,
      controlsDisabled: !autonomyAvailable || state.autonomy.revision === null,
      disabledReason: !autonomyAvailable
        ? availability.updateAutonomy.reason
        : state.autonomy.disabledReason,
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message.trim()
    : 'Agent Center projection is unavailable.';
}

function resourcePackCommitOutcomeIsAmbiguous(error: unknown): boolean {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : null;
  const reasonCode = typeof record?.reasonCode === 'string' ? record.reasonCode.trim() : '';
  if (!reasonCode) return true;
  return new Set([
    'RUNTIME_UNAVAILABLE',
    'RUNTIME_BRIDGE_DAEMON_UNAVAILABLE',
    'SDK_HOST_UNAVAILABLE',
    'runtime-service-unavailable',
    'runtime-service-error-unclassified',
    'runtime-service-repair-required',
    'standard-shell-host-error-envelope-missing',
  ]).has(reasonCode);
}

function decimalRevisionIsNewer(candidate: string, baseline: string): boolean {
  const normalizedCandidate = candidate.replace(/^0+/u, '') || '0';
  const normalizedBaseline = baseline.replace(/^0+/u, '') || '0';
  return normalizedCandidate.length !== normalizedBaseline.length
    ? normalizedCandidate.length > normalizedBaseline.length
    : normalizedCandidate > normalizedBaseline;
}

function resourcePackPlacementUnavailableError(
  availability: Extract<AgentCenterResourcePackPlacementAvailability, { state: 'unavailable' }>,
): Error & { readonly reasonCode: string; readonly actionHint: string } {
  const message = availability.reasonCode === 'selection-required'
    ? 'Open the current conversation to change its Resource Pack.'
    : 'Resource Pack placement is unavailable for this Agent Center session.';
  return Object.assign(new Error(message), {
    reasonCode: availability.reasonCode,
    actionHint: availability.actionHint,
  });
}

function resourcePackPlacementResultError(
  result: Exclude<AgentCenterResourcePackPlacementResult, { status: 'ready' }>,
): Error & { readonly reasonCode: string; readonly actionHint: string } {
  const messages: Readonly<Record<typeof result.reasonCode, string>> = {
    'target-app-unavailable': 'Open the conversation app, then try opening the Resource Pack again.',
    'operation-unavailable': 'Resource Pack placement is unavailable. Retry from the current Agent Center.',
    'launch-failed': 'The conversation app could not be opened or focused. Retry the placement.',
    'destination-not-ready': 'The conversation app is still getting ready. Wait a moment, then retry.',
    'destination-session-failed': 'The conversation app could not establish its protected session. Reopen the conversation app, then retry.',
    'agent-resolution-failed': 'The conversation app could not resolve the current Agent. Return to this conversation, then retry.',
  };
  return Object.assign(new Error(messages[result.reasonCode]), {
    reasonCode: result.reasonCode,
    actionHint: result.actionHint,
  });
}

function isCanonicalAIConfigAbsence(error: unknown): boolean {
  return asNimiError(error).reasonCode === 'AI_CONFIG_NOT_FOUND';
}

function unavailableReasonFromError(error: unknown): AgentCenterActionUnavailableReason {
  switch (asNimiError(error).reasonCode) {
    case 'LOCAL_APP_OPERATION_UNAVAILABLE':
    case 'local-app-operation-unavailable':
      return 'operation-unavailable';
    case 'LOCAL_APP_OPERATION_UNSUPPORTED':
    case 'local-app-operation-unsupported':
    case 'AI_ROUTE_UNSUPPORTED':
    case 'AI_MODALITY_NOT_SUPPORTED':
      return 'unsupported';
    case 'LOCAL_APP_ACCESS_DENIED':
    case 'local-app-access-denied':
    case 'LOCAL_APP_OWNER_UNAVAILABLE':
    case 'local-app-owner-unavailable':
    case 'LOCAL_APP_SESSION_REVOKED':
    case 'LOCAL_APP_ACCOUNT_CHANGED':
      return 'owner-rejected';
    case 'AI_LOCAL_SELECTION_NOT_FOUND':
    case 'AI_LOCAL_CONFIGURATION_NOT_CONFIGURED':
    case 'AGENT_AI_CONFIG_TARGET_REQUIRED':
      return 'selection-required';
    case 'RUNTIME_UNAVAILABLE':
    case 'RUNTIME_BRIDGE_DAEMON_UNAVAILABLE':
    case 'SDK_HOST_UNAVAILABLE':
    case 'runtime-service-unavailable':
    case 'renderer-standard-shell-host-unavailable':
      return 'runtime-offline';
    default:
      return 'unknown';
  }
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-006c
// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-007
class ManagerSession {
  readonly appearance: AgentCenterSession['appearance'];
  #snapshot: AgentCenterSnapshot;
  #listeners = new Set<() => void>();
  #lifecycleEpoch = 0;
  #refreshToken = 0;
  #pendingRefreshes = 0;
  #mutationTokens: Record<MutationDomain, number> = {
    'shared-ai-config': 0,
    'conversation-context': 0,
    autonomy: 0,
    memory: 0,
    appearance: 0,
  };
  #activeMutationDomains = new Set<MutationDomain>();
  #stateVersion = 0;
  #memoryPageToken = 0;
  #invalidated = false;
  #resourcePackTargetUnsubscribe: (() => void) | null = null;
  #referenceVoiceUnsubscribe: (() => void) | null = null;

  constructor(
    private readonly transport: SessionTransport,
  ) {
    this.#snapshot = {
      phase: 'loading',
      reads: PENDING_READS,
      state: stateWithAvailability({}, allUnavailable('unknown')),
      availability: allUnavailable('unknown'),
      error: null,
    };
    this.#resourcePackTargetUnsubscribe = transport.resourcePackTargetController?.subscribe(() => {
      if (this.#invalidated) return;
      this.#replaceResourcePackTarget(transport.resourcePackTargetController!.getSnapshot());
    }) ?? null;
    this.#referenceVoiceUnsubscribe = transport.referenceVoice?.subscribe(() => {
      if (this.#invalidated) return;
      this.#set({ ...this.#snapshot, state: { ...this.#snapshot.state, appearance: { ...this.#snapshot.state.appearance, referenceVoice: transport.referenceVoice!.getSnapshot() } } });
    }) ?? null;
    const commitAppearance = async (task: () => Promise<AgentCenterAppearanceProjection>) => {
      this.#requireAvailable('replaceAppearance');
      const mutation = await this.#runMutation('replaceAppearance', task);
      if (mutation.adopt) this.#replaceAppearance(mutation.result);
    };
    const appearance = transport.appearanceAdapter;
    this.appearance = Object.freeze({
      ...(appearance?.readWorkSummary ? { readWorkSummary: async () => {
        this.#assertActive();
        const result = await appearance.readWorkSummary!();
        this.#assertActive();
        const current = this.#snapshot.state.appearance;
        return result && result.assetRef === current.avatarAssetRef
          && result.motionRef === (current.motionAssetRef || undefined) ? result : null;
      } } : {}),
      ...(transport.referenceVoice && transport.useReferenceVoice ? { useReferenceVoice: () => commitAppearance(transport.useReferenceVoice!), cancelReferenceVoice: () => transport.referenceVoice!.cancel() } : {}),
      ...(appearance?.replaceAvatar ? { replaceAvatar: (kind: 'live2d' | 'glb' | 'vrm' | 'vrma' | 'vrm-work') => commitAppearance(() => appearance.replaceAvatar!(kind)) } : {}),
      ...(appearance?.importBackground ? { importBackground: () => commitAppearance(() => appearance.importBackground!()) } : {}),
      ...(appearance?.setDefaultVoice ? {
        setDefaultVoice: async (reference: string) => {
          const normalized = validateDefaultVoiceReferenceCommit(reference, this.#snapshot.state.appearance.voiceCatalog);
          return commitAppearance(() => appearance.setDefaultVoice!(normalized));
        },
      } : {}),
      ...(appearance?.setAvatarAutoplay ? { setAvatarAutoplay: (enabled: boolean) => commitAppearance(() => appearance.setAvatarAutoplay!(enabled)) } : {}),
      ...(transport.resourcePackTargetController && transport.selectResourcePack ? {
        selectResourcePack: async () => {
          this.#requireAvailable('replaceAppearance');
          const mutation = await this.#runMutation(
            'replaceAppearance',
            () => transport.selectResourcePack!(),
            false,
            false,
          );
          if (mutation.adopt) this.#replaceAppearance(mutation.result);
        },
        cancelResourcePackPreview: () => {
          this.#assertActive();
          if (!transport.cancelResourcePackPreview()) return;
          this.#mutationTokens.appearance += 1;
          this.#stateVersion += 1;
          this.#replaceResourcePackTarget(transport.resourcePackTargetController!.getSnapshot());
        },
        applyResourcePack: async () => {
          this.#requireAvailable('replaceAppearance');
          const mutation = await this.#runMutation(
            'replaceAppearance',
            () => transport.commitResourcePack(),
            false,
          );
          if (!mutation.adopt) return;
          if (mutation.result.outcome === 'pending') {
            this.#degradeResourcePackMutation('apply', mutation.result.error);
            return;
          }
          this.#replaceAppearance(await (mutation.result.outcome === 'committed'
            ? transport.adoptResourcePackCommit(mutation.result.projection)
            : transport.adoptResourcePackReconciliation(mutation.result.projection)));
          if (mutation.result.outcome === 'conflict') throw mutation.result.error;
        },
        retryResourcePack: async () => {
          this.#requireAvailable('replaceAppearance');
          const mutation = await this.#runMutation(
            'replaceAppearance',
            () => transport.retryResourcePack(),
            false,
          );
          if (mutation.adopt) this.#replaceAppearance(mutation.result);
        },
      } : {}),
      ...(transport.resourcePackPlacement ? {
        openResourcePackInConversation: async () => {
          this.#requireAvailable('replaceAppearance');
          const availability = transport.resourcePackPlacement!.availability;
          if (availability.state !== 'available') {
            throw resourcePackPlacementUnavailableError(availability);
          }
          const result = await transport.resourcePackPlacement!.open();
          if (result.status !== 'ready') throw resourcePackPlacementResultError(result);
        },
      } : {}),
      clearResourcePack: async () => {
        this.#requireAvailable('replaceAppearance');
        const mutation = await this.#runMutation(
          'replaceAppearance',
          () => transport.commitResourcePackClear(),
          false,
        );
        if (!mutation.adopt) return;
        if (mutation.result.outcome === 'pending') {
          this.#degradeResourcePackMutation('clear', mutation.result.error);
          return;
        }
        this.#replaceAppearance(await (mutation.result.outcome === 'committed'
          ? transport.adoptResourcePackClear(mutation.result.projection)
          : transport.adoptResourcePackReconciliation(mutation.result.projection)));
        if (mutation.result.outcome === 'conflict') throw mutation.result.error;
      },
    });
  }

  getSnapshot = (): AgentCenterSnapshot => this.#snapshot;

  invalidate = (): void => {
    if (this.#invalidated) return;
    this.#invalidated = true;
    this.#lifecycleEpoch += 1;
    this.#refreshToken += 1;
    this.#memoryPageToken += 1;
    this.#resourcePackTargetUnsubscribe?.();
    this.#resourcePackTargetUnsubscribe = null;
    this.transport.disposeResourcePack();
    this.#referenceVoiceUnsubscribe?.();
    this.#referenceVoiceUnsubscribe = null;
    this.transport.referenceVoice?.dispose();
    const availability = allUnavailable('owner-rejected');
    this.#set({
      phase: 'degraded',
      reads: FAILED_READS,
      state: stateWithAvailability(this.#snapshot.state, availability),
      availability,
      error: 'Agent Center session was invalidated after its account, session, or Agent handle changed.',
    });
  };

  dispose = (): void => {
    this.invalidate();
    this.#listeners.clear();
  };

  subscribe = (listener: () => void): (() => void) => {
    if (this.#invalidated) {
      listener();
      return () => undefined;
    }
    this.#listeners.add(listener);
    if (this.#listeners.size === 1 && (this.#snapshot.phase !== 'loading' || this.#pendingRefreshes === 0)) {
      void this.refresh();
    }
    return () => {
      this.#listeners.delete(listener);
    };
  };

  async refresh(): Promise<void> {
    this.#assertActive();
    this.#pendingRefreshes += 1;
    const lifecycleEpoch = this.#lifecycleEpoch;
    const refreshToken = ++this.#refreshToken;
    this.#memoryPageToken += 1;
    const stateVersion = this.#stateVersion;
    const firstRead = this.#snapshot.phase === 'loading';
    try {
      const read = await this.transport.read(firstRead ? (overview) => {
        if (!this.#isCurrentRefresh(lifecycleEpoch, refreshToken, stateVersion)) return;
        // Early facts are read-only. Keep the original initial mutation gate
        // until the full read settles; a pending model owner is not absence.
        const availability = allUnavailable('unknown');
        const state = stateWithAvailability(overview.state, availability);
        this.#set({ phase: 'loading', reads: overview.reads, availability, error: null,
          state: { ...state, runtimeStatus: 'loading', statusTone: 'loading', baseTextConfigurationDetail: null } });
      } : undefined);
      if (!this.#isCurrentRefresh(lifecycleEpoch, refreshToken, stateVersion)) return;
      this.#set({
        phase: read.errors.length > 0 ? 'degraded' : 'ready',
        reads: read.reads,
        state: stateWithAvailability(read.state, read.availability),
        availability: read.availability,
        error: read.errors[0] ?? null,
      });
    } catch (error) {
      if (!this.#isCurrentRefresh(lifecycleEpoch, refreshToken, stateVersion)) return;
      const availability = allUnavailable(unavailableReasonFromError(error));
      this.#set({
        phase: 'degraded',
        reads: FAILED_READS,
        state: stateWithAvailability(this.#snapshot.state, availability),
        availability,
        error: errorMessage(error),
      });
    } finally {
      this.#pendingRefreshes -= 1;
    }
  }

  async overwriteSharedAIConfig(input: AgentCenterAIConfigMutation): Promise<NimiSharedLocalAgentAIConfigOverwriteResult> {
    this.#requireAvailable('overwriteSharedAIConfig');
    const previousSpeech = JSON.stringify(this.#snapshot.state.sharedAIConfig?.aiConfig.capabilities.find(item => item.capabilityContract === 'audio.synthesize'));
    const mutation = await this.#runMutation(
      'overwriteSharedAIConfig',
      () => this.transport.overwriteSharedAIConfig(input),
    );
    const result = mutation.result;
    const sharedAIConfig = result.config
      ? projectAppSharedAIConfig(result.config, result.revision)
      : null;
    if (mutation.adopt) {
      this.#set({
        ...this.#snapshot,
        phase: 'ready',
        state: stateWithAvailability(
          replaceAgentCenterSharedAIConfig(
            this.#snapshot.state,
            sharedAIConfig,
            [],
            result.participation,
          ),
          this.#snapshot.availability,
        ),
        error: null,
      });
      if (previousSpeech !== JSON.stringify(result.config?.capabilities.find(item => item.capabilityContract === 'audio.synthesize'))) {
        // Old model voices are not choices for a newly committed speech route.
        this.#set({ ...this.#snapshot, state: { ...this.#snapshot.state,
          appearance: { ...this.#snapshot.state.appearance, voiceCatalog: undefined },
        } });
        void this.#refreshVoiceCatalog(result.revision);
      }
      if (result.config) void this.#refreshSharedAIConfigEffectiveSelections(result.revision);
    }
    return result;
  }

  async #refreshVoiceCatalog(expectedRevision: string): Promise<void> {
    const lifetime = this.#lifecycleEpoch;
    try {
      const refreshed = await this.transport.appearanceAdapter?.load();
      if (!refreshed || !this.#isLifecycleCurrent(lifetime)
        || this.#snapshot.state.sharedAIConfig?.revision !== expectedRevision) return;
      this.#set({ ...this.#snapshot, state: { ...this.#snapshot.state,
        appearance: { ...this.#snapshot.state.appearance, voiceCatalog: refreshed.voiceCatalog },
      } });
    } catch {
      // An optional catalog read cannot undo the committed model setting.
    }
  }

  async #refreshSharedAIConfigEffectiveSelections(expectedRevision: string): Promise<void> {
    if (this.#invalidated) return;
    const lifecycleEpoch = this.#lifecycleEpoch;
    try {
      const refreshed = await this.transport.readSharedAIConfig();
      if (!this.#isLifecycleCurrent(lifecycleEpoch)) return;
      const currentRevision = this.#snapshot.state.sharedAIConfig?.revision ?? '0';
      const refreshedRevision = refreshed.sharedAIConfig?.revision ?? '0';
      if (currentRevision !== expectedRevision || refreshedRevision !== expectedRevision) return;
      this.#set({
        ...this.#snapshot,
        state: stateWithAvailability(
          replaceAgentCenterSharedAIConfig(
            this.#snapshot.state,
            refreshed.sharedAIConfig,
            refreshed.effectiveSelections,
            refreshed.participation,
          ),
          this.#snapshot.availability,
        ),
      });
    } catch {
      // The mutation acknowledgement remains authoritative. A later read
      // failure leaves effective facts unknown until the next successful read.
    }
  }

  async listSharedAIConfigOptions(input: NimiSharedLocalAgentAIConfigOptionsQuery): Promise<NimiSharedLocalAgentAIConfigOptionsResult> {
    this.#requireAvailable('overwriteSharedAIConfig');
    return this.transport.listSharedAIConfigOptions(input);
  }

  async updateConversationContext(input: AgentCenterConversationContextMutation): Promise<void> {
    this.#requireAvailable('updateConversationContext');
    const mutation = await this.#runMutation('updateConversationContext', () => this.transport.updateConversationContext(input));
    if (!mutation.adopt) return;
    this.#set({ ...this.#snapshot, phase: 'ready', error: null, state: { ...this.#snapshot.state, conversationContext: mutation.result } });
  }

  async updateAutonomy(input: AgentCenterAutonomyMutation): Promise<void> {
    this.#requireAvailable('updateAutonomy');
    const current = this.#snapshot.state.autonomy;
    if (input.expectedRevision !== current.revision) {
      throw Object.assign(new Error('Agent autonomy revision conflict.'), { reasonCode: 'AGENT_AUTONOMY_REVISION_CONFLICT' });
    }
    const mutation = await this.#runMutation('updateAutonomy', () => this.transport.updateAutonomy(input, current));
    const autonomy = mutation.result;
    if (!mutation.adopt) return;
    const availability = this.#snapshot.availability.updateAutonomy;
    this.#set({
      ...this.#snapshot,
      phase: 'ready',
      state: {
        ...this.#snapshot.state,
        autonomyRevision: autonomy.revision,
        autonomy: {
          revision: autonomy.revision,
          enabled: autonomy.enabled,
          mode: autonomy.mode,
          minPlanningInterval: autonomy.minPlanningInterval,
          suspendUntil: autonomy.suspendUntil,
          usedTokensInWindow: autonomy.usedTokensInWindow,
          dailyTokenBudget: autonomy.dailyTokenBudget,
          maxBackgroundOutputTokens: autonomy.maxBackgroundOutputTokens,
          freeContactEnabled: autonomy.freeContactEnabled,
          quietHours: autonomy.quietHours,
          maxFreeContactsPerDay: autonomy.maxFreeContactsPerDay,
          windowStartedAt: autonomy.windowStartedAt,
          suspendedUntil: autonomy.suspendedUntil,
          budgetExhausted: autonomy.budgetExhausted,
          controlsDisabled: availability.state === 'unavailable' || autonomy.revision === null,
          disabledReason: availability.state === 'unavailable'
            ? availability.reason
            : autonomy.revision === null ? 'runtime autonomy revision unavailable' : null,
        },
      },
      error: null,
    });
    const lifetime = this.#lifecycleEpoch;
    const refreshToken = ++this.#refreshToken;
    const stateVersion = this.#stateVersion;
    try {
      const manager = await this.transport.readManager();
      if (!this.#isCurrentRefresh(lifetime, refreshToken, stateVersion)) return;
      const projection = buildAgentCenterState({ manager });
      this.#set({ ...this.#snapshot, state: { ...this.#snapshot.state,
        life: projection.life, sourceContext: projection.sourceContext,
        cognition: { ...this.#snapshot.state.cognition,
          lifecycleStatus: projection.cognition.lifecycleStatus,
          executionState: projection.cognition.executionState,
          statusText: projection.cognition.statusText,
          currentEmotion: projection.cognition.currentEmotion,
        },
      } });
    } catch {
      // The settings acknowledgement remains true; do not replace it with an
      // unrelated configuration read failure or present a stale life snapshot.
      if (this.#isCurrentRefresh(lifetime, refreshToken, stateVersion)) {
        this.#set({ ...this.#snapshot, state: { ...this.#snapshot.state, life: null } });
      }
    }
  }

  async correctMemory(input: { readonly memoryId: string; readonly correctedContent: string }): Promise<AgentCenterMemoryMutationResult> {
    this.#requireAvailable('correctMemory');
    const mutation = await this.#runMutation('correctMemory', () => this.transport.correctMemory(input));
    if (mutation.adopt) {
      this.#replaceMemory(mutation.result.projection);
      await this.#refreshAfterCommittedMutation();
    }
    return mutation.result;
  }

  async forgetMemory(input: { readonly memoryIds: readonly string[]; readonly confirmed: true }): Promise<AgentCenterMemoryMutationResult> {
    this.#requireAvailable('forgetMemory');
    const mutation = await this.#runMutation('forgetMemory', () => this.transport.forgetMemory(input));
    if (mutation.adopt) {
      this.#replaceMemory(mutation.result.projection);
      await this.#refreshAfterCommittedMutation();
    }
    return mutation.result;
  }

  async setMemoryEnabled(enabled: boolean): Promise<AgentCenterMemoryMutationResult> {
    this.#requireAvailable('switchMemory');
    const mutation = await this.#runMutation('switchMemory', () => this.transport.setMemoryEnabled(enabled));
    if (mutation.adopt) {
      this.#replaceMemory(mutation.result.projection);
      await this.#refreshAfterCommittedMutation();
    }
    return mutation.result;
  }

  async deleteAllMemory(input: { readonly confirmed: true }): Promise<AgentCenterMemoryMutationResult> {
    this.#requireAvailable('deleteAllMemory');
    const mutation = await this.#runMutation('deleteAllMemory', () => this.transport.deleteAllMemory(input));
    if (mutation.adopt) {
      this.#replaceMemory(mutation.result.projection);
      await this.#refreshAfterCommittedMutation();
    }
    return mutation.result;
  }

  async loadMoreMemory(): Promise<AgentCenterMemoryProjection> {
    this.#requireAvailable('inspectMemory');
    const current = this.#snapshot.state.cognition.memory;
    if (!current?.nextPageToken) {
      if (!current) throw new Error('Agent Center Memory projection is unavailable.');
      return current;
    }
    const lifecycleEpoch = this.#lifecycleEpoch;
    const pageToken = ++this.#memoryPageToken;
    try {
      const page = await this.transport.loadMoreMemory(current.nextPageToken);
      if (!this.#isLifecycleCurrent(lifecycleEpoch) || this.#memoryPageToken !== pageToken) {
        return this.#snapshot.state.cognition.memory ?? page;
      }
      const byID = new Map(current.items.map((item) => [item.memoryId, item]));
      for (const item of page.items) byID.set(item.memoryId, item);
      const merged = Object.freeze({
        ...page,
        items: Object.freeze([...byID.values()].slice(-MEMORY_ITEM_WINDOW_LIMIT)),
      });
      this.#stateVersion += 1;
      this.#replaceMemory(merged);
      return merged;
    } catch (error) {
      if (this.#isLifecycleCurrent(lifecycleEpoch) && this.#memoryPageToken === pageToken) {
        this.#degradeAction('inspectMemory', error);
      }
      throw error;
    }
  }

  async replaceAppearance(input: AgentCenterPresentationCommitInput): Promise<void> {
    this.#requireAvailable('replaceAppearance');
    const mutation = await this.#runMutation('replaceAppearance', () => this.transport.replaceAppearance(input));
    const result = mutation.result;
    if (!mutation.adopt) return;
    if ('status' in result && !('runtimeStatus' in result) && !('agentAIConfig' in result)) {
      this.#replaceAppearance(result as AgentCenterAppearanceProjection);
    } else {
      this.#replaceState(result as AgentCenterState | AgentCenterStateInput);
    }
  }

  async restorePreviousAppearance(): Promise<void> {
    this.#requireAvailable('restorePreviousAppearance');
    const mutation = await this.#runMutation('restorePreviousAppearance', () => this.transport.restorePreviousAppearance());
    const result = mutation.result;
    if (!mutation.adopt) return;
    if ('status' in result && !('runtimeStatus' in result) && !('agentAIConfig' in result)) {
      this.#replaceAppearance(result as AgentCenterAppearanceProjection);
    } else {
      this.#replaceState(result as AgentCenterState | AgentCenterStateInput);
    }
  }

  #requireAvailable(action: AgentCenterProductAction): void {
    this.#assertActive();
    const availability = this.#snapshot.availability[action];
    if (availability.state === 'unavailable') {
      throw new Error(`Agent Center action unavailable: ${availability.reason}`);
    }
  }

  #replaceState(value: AgentCenterState | AgentCenterStateInput): void {
    if (this.#invalidated) return;
    this.#set({
      ...this.#snapshot,
      phase: 'ready',
      state: stateWithAvailability(value, this.#snapshot.availability),
      error: null,
    });
  }

  #replaceAppearance(projection: AgentCenterAppearanceProjection): void {
    if (this.#invalidated) return;
    const currentRevision = this.#snapshot.state.appearance.presentationRevision;
    if (currentRevision && projection.presentationRevision
      && decimalRevisionIsNewer(currentRevision, projection.presentationRevision)) return;
    const availability = Object.freeze({
      ...this.#snapshot.availability,
      restorePreviousAppearance: projection.previousSelection
        ? AVAILABLE
        : unavailable('selection-required'),
    });
    this.#set({
      ...this.#snapshot,
      phase: 'ready',
      availability,
      state: stateWithAvailability({
        ...this.#snapshot.state,
        presentationRevision: projection.presentationRevision ?? this.#snapshot.state.presentationRevision,
        appearance: projection,
      }, availability),
      error: null,
    });
  }

  #replaceResourcePackTarget(target: AgentCenterResourcePackTargetSnapshot): void {
    if (this.#invalidated) return;
    this.#set({
      ...this.#snapshot,
      state: {
        ...this.#snapshot.state,
        appearance: {
          ...this.#snapshot.state.appearance,
          resourcePackTarget: projectResourcePackTargetSnapshot(target),
        },
      },
    });
  }

  #replaceMemory(projection: AgentCenterMemoryProjection): void {
    if (this.#invalidated) return;
    const availability = applyMemorySelectionAvailability(this.#snapshot.availability, projection);
    this.#set({
      ...this.#snapshot,
      phase: 'ready',
      availability,
      state: stateWithAvailability(replaceAgentCenterMemoryProjection(this.#snapshot.state, projection), availability),
      error: null,
    });
  }

  #set(snapshot: AgentCenterSnapshot): void {
    this.#snapshot = this.transport.referenceVoice
      ? { ...snapshot, state: { ...snapshot.state, appearance: { ...snapshot.state.appearance, referenceVoice: this.transport.referenceVoice.getSnapshot() } } }
      : snapshot;
    for (const listener of this.#listeners) listener();
  }

  async #refreshAfterCommittedMutation(): Promise<void> {
    if (this.#invalidated) return;
    try {
      await this.refresh();
    } catch {
      // The owner mutation acknowledgement remains authoritative. A later
      // read failure cannot relabel the committed result as a mutation error.
    }
  }

  #assertActive(): void {
    if (this.#invalidated) {
      throw new Error('Agent Center session is invalidated; create a session for the current Agent handle.');
    }
  }

  #isLifecycleCurrent(lifecycleEpoch: number): boolean {
    return !this.#invalidated && this.#lifecycleEpoch === lifecycleEpoch;
  }

  #isCurrentRefresh(lifecycleEpoch: number, refreshToken: number, stateVersion: number): boolean {
    return this.#isLifecycleCurrent(lifecycleEpoch)
      && this.#refreshToken === refreshToken
      && this.#stateVersion === stateVersion;
  }

  async #runMutation<T>(
    action: AgentCenterProductAction,
    task: () => Promise<T>,
    degradeOnError = true,
    claimDomain = true,
  ): Promise<MutationRunResult<T>> {
    this.#assertActive();
    const lifecycleEpoch = this.#lifecycleEpoch;
    const domain = mutationDomain(action);
    if (this.#activeMutationDomains.has(domain)) {
      throw new Error(`Agent Center ${domain} mutation is already in progress.`);
    }
    if (claimDomain) this.#activeMutationDomains.add(domain);
    const mutationToken = ++this.#mutationTokens[domain];
    try {
      const result = await task();
      const adopt = this.#isLifecycleCurrent(lifecycleEpoch) && this.#mutationTokens[domain] === mutationToken;
      if (adopt) {
        this.#stateVersion += 1;
        this.#memoryPageToken += 1;
      }
      return {
        result,
        adopt,
      };
    } catch (error) {
      const selectionRejected = action === 'replaceAppearance'
        && error !== null && typeof error === 'object' && 'reasonCode' in error
        && (error.reasonCode === 'selection-canceled' || appearanceFileIssue(error.reasonCode) !== undefined);
      if (degradeOnError && !selectionRejected && this.#isLifecycleCurrent(lifecycleEpoch) && this.#mutationTokens[domain] === mutationToken) {
        this.#degradeAction(action, error);
      }
      throw error;
    } finally {
      if (claimDomain) this.#activeMutationDomains.delete(domain);
    }
  }

  #degradeAction(action: AgentCenterProductAction, error: unknown): void {
    const availability = Object.freeze({
      ...this.#snapshot.availability,
      [action]: unavailable(unavailableReasonFromError(error)),
    });
    this.#set({
      phase: 'degraded',
      reads: this.#snapshot.reads,
      state: stateWithAvailability(this.#snapshot.state, availability),
      availability,
      error: errorMessage(error),
    });
  }

  #degradeResourcePackMutation(kind: 'apply' | 'clear', error: unknown): void {
    const availability = Object.freeze({
      ...this.#snapshot.availability,
      replaceAppearance: unavailable(unavailableReasonFromError(error)),
    });
    this.#set({
      phase: 'degraded',
      reads: this.#snapshot.reads,
      state: stateWithAvailability({
        ...this.#snapshot.state,
        appearance: {
          ...this.#snapshot.state.appearance,
          resourcePackMutationPending: kind,
        },
      }, availability),
      availability,
      error: errorMessage(error),
    });
  }

}

export interface CreateAppAgentCenterSessionInput {
  readonly handle: NimiLocalAppAgentHandle;
  readonly client: NimiLocalAppAgentConfigureClient;
  /** The same canonical covered App client; only the reference-voice journey uses its AI operations. */
  readonly referenceVoiceClient?: Pick<NimiLocalAppClient, 'agents' | 'aiConfig' | 'agentConfigure'> & { readonly ai: Pick<NimiLocalAppClient['ai'], 'scenarioJobs'> };
  /** Direct Kit hosts may retain the SDK's default record. */
  readonly referenceVoiceSlotId?: string;
  readonly conversationAnchorId?: string;
  readonly hostMechanics?: AgentCenterHostMechanics | null;
  readonly resourcePackTargetController?: AgentCenterResourcePackTargetController | null;
  readonly resourcePackPlacement?: AgentCenterResourcePackPlacementAdapter | null;
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-agid-010a
// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-006c
// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-008
export function createAppAgentCenterSession(
  input: CreateAppAgentCenterSessionInput,
): AgentCenterSession {
  const handle = input.handle;
  if (input.referenceVoiceClient && input.referenceVoiceClient.agentConfigure !== input.client) throw new Error('Reference voice must use the same canonical App client.');
  const referenceVoice = input.referenceVoiceClient
    ? createAgentReferenceVoiceController(input.referenceVoiceClient, handle, input.referenceVoiceSlotId)
    : null;
  let manager: ManagerSession | null = null;
  let presentation: NimiLocalAppAgentPresentationProjection | null = null;
  const resourcePackTargetController = input.resourcePackTargetController ?? null;
  let resourcePackDisposed = false;
  let resourcePackSyncEpoch = 0;
  let resourcePackReviewEpoch = 0;
  let resourcePackSelectionPending = false;
  let resourcePackMutationInFlight: 'apply' | 'clear' | null = null;
  let resourcePackContext: Readonly<{
    revision: string;
    selectedResourceRef: string | null;
  }> | null = null;
  let resourcePackReview: Readonly<{
    expectedRevision: string;
    fileName: string;
    content: Uint8Array;
    sha256: string;
  }> | null = null;
  const unavailableVoiceSource = (
    message: string,
    reason: AgentCenterActionUnavailableReason = 'operation-unavailable',
  ): AgentCenterVoiceCatalogSourceProjection => ({
    state: 'unavailable', reason, message, truncated: false,
  });
  const initialVoiceSources = Object.freeze({
    preset: unavailableVoiceSource('Runtime preset voice catalog has not been loaded.'),
    custom: unavailableVoiceSource('Runtime custom VoiceAsset catalog has not been loaded.'),
  });
  const initialVoiceCatalog: AgentCenterVoiceCatalogProjection = {
    state: 'unavailable', sourceLabel: null, options: [], truncated: false,
    message: 'Runtime voice catalog has not been loaded.', sources: initialVoiceSources,
  };

  type VoiceCatalogRead = Readonly<{
    label: string;
    source: AgentCenterVoiceCatalogSourceProjection;
    options: readonly AgentCenterVoiceCatalogOption[];
  }>;

  const readPresetVoiceCatalog = async (): Promise<VoiceCatalogRead> => {
    try {
      const result = await input.client.sharedAIConfig.listOptions({ kind: 'preset-voices' });
      if (result.kind !== 'preset-voices') throw new Error('Shared LocalAgent preset voice options mismatch.');
      return {
        label: 'Shared LocalAgent preset voices',
        source: { state: 'ready', reason: null, message: null, truncated: result.truncated },
        options: result.options.map((voice) => ({
          reference: `preset_voice_id:${voice.voiceId}`,
          kind: 'preset_voice_id' as const,
          name: voice.name,
          supportedLangs: [...voice.supportedLangs],
        })),
      };
    } catch (error) {
      return {
        label: 'Shared LocalAgent preset voices', options: [],
        source: unavailableVoiceSource(errorMessage(error), unavailableReasonFromError(error)),
      };
    }
  };

  const readCustomVoiceCatalog = async (pending?: Promise<NimiSharedLocalAgentAIConfigOptionsResult>): Promise<VoiceCatalogRead> => {
    try {
      const result = await (pending ?? input.client.sharedAIConfig.listOptions({ kind: 'voice-assets' }));
      if (result.kind !== 'voice-assets') throw new Error('Shared LocalAgent VoiceAsset options mismatch.');
      const options = result.options.map((asset) => ({
        reference: `voice_asset_id:${asset.voiceAssetId}` as const,
        kind: 'voice_asset_id' as const,
        name: asset.voiceAssetId,
        supportedLangs: [] as readonly string[],
      }));
      return {
        label: 'LocalApp custom VoiceAssets', options,
        source: { state: 'ready', reason: null, message: null, truncated: result.truncated },
      };
    } catch (error) {
      return {
        label: 'LocalApp custom VoiceAssets', options: [],
        source: unavailableVoiceSource(errorMessage(error), unavailableReasonFromError(error)),
      };
    }
  };

  const readVoiceCatalog = async (customPending?: Promise<NimiSharedLocalAgentAIConfigOptionsResult>): Promise<AgentCenterVoiceCatalogProjection> => {
    const [preset, custom] = await Promise.all([readPresetVoiceCatalog(), readCustomVoiceCatalog(customPending)]);
    const sources = Object.freeze({ preset: preset.source, custom: custom.source });
    const seen = new Set<string>();
    const options = [...preset.options, ...custom.options].filter((option) => {
      if (seen.has(option.reference)) return false;
      seen.add(option.reference);
      return true;
    });
    const ready = [preset, custom].filter((entry) => entry.source.state === 'ready');
    const failures = [preset, custom]
      .filter((entry) => entry.source.state === 'unavailable')
      .map((entry) => entry.source.message);
    if (ready.length === 0) {
      return {
        state: 'unavailable', sourceLabel: null, options: [], truncated: false,
        message: failures.join('; ') || 'Runtime voice catalog is unavailable.', sources,
      };
    }
    return {
      state: 'ready', sourceLabel: ready.map((entry) => entry.label).join(' + '),
      options, truncated: ready.some((entry) => entry.source.truncated),
      message: failures.length > 0 ? failures.join('; ') : null, sources,
    };
  };

  const targetSnapshot = (): AgentCenterResourcePackTargetSnapshot | null => (
    resourcePackTargetController
      ? projectResourcePackTargetSnapshot(resourcePackTargetController.getSnapshot())
      : null
  );

  const contextMatches = (
    revision: string,
    selectedResourceRef: string | null,
  ): boolean => !resourcePackDisposed
    && resourcePackContext?.revision === revision
    && resourcePackContext.selectedResourceRef === selectedResourceRef;

  const renderSelectedResourcePack = async (
    projection: NimiLocalAppAgentPresentationProjection,
    syncEpoch: number,
  ): Promise<void> => {
    const selection = projection.resourcePackSelection;
    if (!resourcePackTargetController || !selection) return;
    try {
      const asset = await input.client.presentation.readAsset({
        agentHandle: handle,
        assetRef: selection.assetRef,
      });
      if (resourcePackDisposed
        || resourcePackSyncEpoch !== syncEpoch
        || !contextMatches(projection.presentationRevision, selection.assetRef)) return;
      if (asset.role !== 'resource-pack'
        || asset.assetRef !== selection.assetRef
        || asset.mediaType !== 'application/vnd.nimi.resource-pack+zip') {
        throw new Error('Runtime returned a mismatched Resource Pack asset.');
      }
      await resourcePackTargetController.renderSelected({
        agentHandle: handle,
        selectionRevision: projection.presentationRevision,
        selectedResourceRef: selection.assetRef,
        archiveBytes: Uint8Array.from(asset.content),
      });
    } catch (error) {
      if (resourcePackSyncEpoch === syncEpoch
        && contextMatches(projection.presentationRevision, selection.assetRef)) {
        resourcePackTargetController.selectedRenderFailed(errorMessage(error));
      }
    }
  };

  const synchronizeResourcePackTarget = async (
    projection: NimiLocalAppAgentPresentationProjection,
  ): Promise<void> => {
    if (!resourcePackTargetController || resourcePackDisposed) return;
    if (resourcePackMutationInFlight) return;
    const selectedResourceRef = projection.resourcePackSelection?.assetRef ?? null;
    if (contextMatches(projection.presentationRevision, selectedResourceRef)) return;
    resourcePackReviewEpoch += 1;
    resourcePackSelectionPending = false;
    resourcePackReview = null;
    resourcePackContext = Object.freeze({
      revision: projection.presentationRevision,
      selectedResourceRef,
    });
    const syncEpoch = ++resourcePackSyncEpoch;
    resourcePackTargetController.resetAgent({
      agentHandle: handle,
      selectionRevision: projection.presentationRevision,
      selectedResourceRef,
    });
    if (selectedResourceRef) await renderSelectedResourcePack(projection, syncEpoch);
  };

  const adoptObservedPresentation = async (
    candidate: NimiLocalAppAgentPresentationProjection,
  ): Promise<NimiLocalAppAgentPresentationProjection> => {
    let latest = presentation && decimalRevisionIsNewer(
      presentation.presentationRevision,
      candidate.presentationRevision,
    ) ? presentation : candidate;
    for (;;) {
      presentation = latest;
      await synchronizeResourcePackTarget(latest);
      if (!presentation || !decimalRevisionIsNewer(
        presentation.presentationRevision,
        latest.presentationRevision,
      )) return latest;
      latest = presentation;
    }
  };

  const projectCurrentAppearance = async (
    projection: NimiLocalAppAgentPresentationProjection,
    catalog = manager?.getSnapshot().state.appearance.voiceCatalog ?? initialVoiceCatalog,
  ): Promise<AgentCenterAppearanceProjection> => ({
    ...projectAppAppearance(
      projection, catalog, Boolean(input.hostMechanics?.selectAvatar), Boolean(input.hostMechanics?.selectBackground),
      targetSnapshot(),
      input.resourcePackPlacement?.availability ?? RESOURCE_PACK_PLACEMENT_UNAVAILABLE,
    ),
    ...(referenceVoice ? { referenceVoice: referenceVoice.getSnapshot() } : {}),
  });

  const restoreResourcePackAfterKnownFailure = async (
    expectedRevision: string,
    restorePreview: () => void,
  ): Promise<void> => {
    resourcePackMutationInFlight = null;
    resourcePackReview = null;
    if (presentation && presentation.presentationRevision !== expectedRevision) {
      resourcePackContext = null;
      await synchronizeResourcePackTarget(presentation);
      return;
    }
    restorePreview();
  };

  const reconcileKnownResourcePackFailure = async (
    expectedRevision: string,
    commitError: unknown,
    restorePreview: () => void,
  ): Promise<ResourcePackMutationResolution> => {
    try {
      const projection = await input.client.presentation.snapshot({ agentHandle: handle });
      return {
        outcome: 'conflict',
        projection,
        error: commitError instanceof Error ? commitError : new Error(errorMessage(commitError)),
      };
    } catch {
      await restoreResourcePackAfterKnownFailure(expectedRevision, restorePreview);
      throw commitError;
    }
  };

  const readSharedAIConfig = async (pending?: Promise<NimiSharedLocalAgentAIConfigSnapshot>): Promise<SharedAIConfigRead> => {
    try {
      const snapshot = await (pending ?? input.client.sharedAIConfig.get());
      return {
        sharedAIConfig: snapshot.config ? projectAppSharedAIConfig(snapshot.config, snapshot.revision) : null,
        effectiveSelections: projectAIConfigEffectiveSelections(snapshot),
        participation: Object.freeze([...(snapshot.participation ?? [])]),
      };
    } catch (error) {
      if (isCanonicalAIConfigAbsence(error)) return { sharedAIConfig: null, effectiveSelections: [], participation: [] };
      throw error;
    }
  };

  const read = async (onOverview?: (read: SessionReadResult) => void): Promise<SessionReadResult> => {
    const traceId = createRendererFlowId('agent-center-read');
    const readPart = async <T>(part: string, operation: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      let outcome = 'failed';
      try {
        const result = await operation();
        outcome = 'success';
        return result;
      } finally {
        // Existing bounded telemetry, with no Agent identity, payload, or error content.
        logRendererEvent({ area: 'agent-center', message: 'phase:read-part:settled', traceId,
          costMs: performance.now() - started, details: { part, outcome } });
      }
    };
    // These owner reads belong only to this refresh. Voice observation can use
    // the same replies; explicit mutations and subsequent refreshes cannot.
    const sharedPending = Promise.resolve().then(() => input.client.sharedAIConfig.get());
    const presentationPending = Promise.resolve().then(() => input.client.presentation.snapshot({ agentHandle: handle }));
    const voiceAssetsPending = Promise.resolve().then(() => input.client.sharedAIConfig.listOptions({ kind: 'voice-assets' }));
    const autonomyObserved = readPart('autonomy', () => input.client.autonomy.snapshot({ agentHandle: handle }));
    const presentationObserved = readPart('presentation', () => presentationPending);
    const memoryObserved = readPart('memory', () => input.client.memory.inspect({ agentHandle: handle, limit: 100 }));
    const managerObserved = readPart('manager', () => input.client.manager.snapshot({
      agentHandle: handle,
      ...(input.conversationAnchorId ? { conversationAnchorId: input.conversationAnchorId } : {}),
    }));
    const overviewPending = onOverview
      ? Promise.allSettled([autonomyObserved, presentationObserved, memoryObserved, managerObserved]).then(async ([autonomy, appearance, memory, owner]) => {
        const current = appearance.status === 'fulfilled' ? await adoptObservedPresentation(appearance.value) : null;
        onOverview({
          state: {
            ...(autonomy.status === 'fulfilled' ? { autonomy: projectAppAutonomy(autonomy.value) } : {}),
            ...(owner.status === 'fulfilled' ? { manager: owner.value } : {}),
            ...(memory.status === 'fulfilled' ? { cognitionMemory: memory.value } : {}),
            ...(current ? { appearance: projectAppAppearance(current, undefined,
              Boolean(input.hostMechanics?.selectAvatar), Boolean(input.hostMechanics?.selectBackground),
              targetSnapshot(), input.resourcePackPlacement?.availability ?? RESOURCE_PACK_PLACEMENT_UNAVAILABLE) } : {}),
          },
          reads: Object.freeze({ sharedAIConfig: 'pending', autonomy: readProgress(autonomy),
            presentation: readProgress(appearance), memory: readProgress(memory), manager: readProgress(owner) }),
          availability: allUnavailable('unknown'), errors: [],
        });
      })
      : Promise.resolve();
    const [sharedRead, autonomyRead, presentationRead, voiceRead, memoryRead, managerRead, , overviewRead] = await Promise.allSettled([
      readPart('shared-ai-config', () => readSharedAIConfig(sharedPending)),
      autonomyObserved,
      presentationObserved,
      readPart('voice-catalog', () => readVoiceCatalog(voiceAssetsPending)),
      memoryObserved,
      managerObserved,
      readPart('reference-voice', async () => { await referenceVoice?.refresh({ presentation: presentationPending, shared: sharedPending, voiceAssets: voiceAssetsPending }); }),
      overviewPending,
    ]);
    if (overviewRead.status === 'rejected') throw overviewRead.reason;
    const errors: string[] = [];
    const collectError = (label: string, result: PromiseSettledResult<unknown>): void => {
      if (result.status === 'rejected') errors.push(`${label}: ${errorMessage(result.reason)}`);
    };
    collectError('Shared AIConfig', sharedRead);
    collectError('Autonomy', autonomyRead);
    collectError('Presentation', presentationRead);
    collectError('Memory', memoryRead);
    collectError('Manager', managerRead);

    let appearance: AgentCenterAppearanceProjection | undefined;
    if (presentationRead.status === 'fulfilled') {
      // Another read may have observed a newer revision since the overview.
      // Reconcile again; the existing target context check avoids duplicate work.
      const current = await adoptObservedPresentation(presentationRead.value);
      appearance = await readPart('appearance-projection', () => projectCurrentAppearance(current, voiceRead.status === 'fulfilled' ? voiceRead.value : undefined));
    }

    const failedAvailability = (result: PromiseSettledResult<unknown>): AgentCenterActionAvailability => (
      result.status === 'rejected'
        ? unavailable(unavailableReasonFromError(result.reason))
        : unavailable('unknown')
    );
    let availability = managerRead.status === 'fulfilled'
      ? projectOwnerActionAvailability(managerRead.value)
      : allUnavailable(unavailableReasonFromError(managerRead.reason));
    if (sharedRead.status === 'rejected') {
      const failure = failedAvailability(sharedRead);
      availability = Object.freeze({
        ...availability,
        getSharedAIConfig: failure,
        overwriteSharedAIConfig: failure,
      });
    }
    if (autonomyRead.status === 'rejected') {
      const failure = failedAvailability(autonomyRead);
      availability = Object.freeze({
        ...availability,
        readAutonomy: failure,
        updateAutonomy: failure,
      });
    }
    if (presentationRead.status === 'rejected') {
      const failure = failedAvailability(presentationRead);
      availability = Object.freeze({
        ...availability,
        replaceAppearance: failure,
        restorePreviousAppearance: failure,
      });
    } else if (!presentationRead.value.previousProfile) {
      availability = Object.freeze({
        ...availability,
        restorePreviousAppearance: unavailable('selection-required'),
      });
    }
    if (memoryRead.status === 'rejected') {
      const failure = failedAvailability(memoryRead);
      availability = Object.freeze({
        ...availability,
        inspectMemory: failure,
        correctMemory: failure,
        forgetMemory: failure,
        switchMemory: failure,
        deleteAllMemory: failure,
      });
    } else {
      availability = applyMemorySelectionAvailability(availability, memoryRead.value);
    }

    return {
      reads: Object.freeze({ sharedAIConfig: readProgress(sharedRead), autonomy: readProgress(autonomyRead),
        presentation: readProgress(presentationRead), memory: readProgress(memoryRead), manager: readProgress(managerRead) }),
      state: {
        runtimeError: errors.length ? errors.join('\n') : null,
        ...(sharedRead.status === 'fulfilled' ? {
          sharedAIConfig: sharedRead.value.sharedAIConfig,
          effectiveSelections: sharedRead.value.effectiveSelections,
          participation: sharedRead.value.participation,
        } : {}),
        ...(autonomyRead.status === 'fulfilled' ? { autonomy: projectAppAutonomy(autonomyRead.value) } : {}),
        ...(managerRead.status === 'fulfilled' ? { manager: managerRead.value } : {}),
        ...(appearance ? { appearance } : {}),
        ...(memoryRead.status === 'fulfilled' ? { cognitionMemory: memoryRead.value } : {}),
      },
      availability,
      errors: Object.freeze(errors),
    };
  };

  const currentPresentation = async (): Promise<NimiLocalAppAgentPresentationProjection> => {
    if (presentation) return presentation;
    return adoptObservedPresentation(await input.client.presentation.snapshot({ agentHandle: handle }));
  };

  const commitPresentation = async (
    mutation: AgentCenterPresentationCommitInput,
  ): Promise<AgentCenterAppearanceProjection> => {
    const committed = await input.client.presentation.commit({
      agentHandle: handle,
      expectedPresentationRevision: mutation.expectedRevision,
      intent: appPresentationPatch(mutation.intent),
      importedAssets: mutation.importedAssets,
    });
    return projectCurrentAppearance(await adoptObservedPresentation(committed));
  };

  let cachedAvatarSummary: {
    assetRef: string;
    contentFormat: string;
    fileName: string;
    image: Blob | null;
  } | null = null;
  let cachedMotionSummary: {
    motionRef: string;
    motionName: string;
  } | null = null;

  const appearanceAdapter: AgentCenterAppearanceAdapter = {
    async readWorkSummary() {
      const work = manager?.getSnapshot().state.appearance;
      if (!work?.avatarAssetRef || !work.contentFormat || work.contentFormat === 'live2d') {
        cachedAvatarSummary = null;
        cachedMotionSummary = null;
        return null;
      }
      const read = (assetRef: string) => input.client.presentation.readAsset({ agentHandle: handle, assetRef });
      const avatarHit = cachedAvatarSummary
        && cachedAvatarSummary.assetRef === work.avatarAssetRef
        && cachedAvatarSummary.contentFormat === work.contentFormat
        ? cachedAvatarSummary
        : null;
      const motionHit = work.motionAssetRef && cachedMotionSummary?.motionRef === work.motionAssetRef
        ? cachedMotionSummary
        : null;
      const [asset, motion] = await Promise.all([
        avatarHit ? Promise.resolve(null) : read(work.avatarAssetRef),
        work.motionAssetRef && !motionHit ? read(work.motionAssetRef) : Promise.resolve(null),
      ]);
      let summary = avatarHit;
      if (!summary) {
        if (!asset || asset.role !== 'avatar' || asset.assetRef !== work.avatarAssetRef || asset.contentFormat !== work.contentFormat) return null;
        summary = {
          assetRef: asset.assetRef,
          contentFormat: asset.contentFormat,
          fileName: asset.fileName,
          image: workCover(asset.content, asset.contentFormat, asset.mediaType),
        };
        cachedAvatarSummary = summary;
      }
      let motionSummary = motionHit;
      if (work.motionAssetRef) {
        if (!motionSummary) {
          if (!motion || motion.role !== 'motion' || motion.assetRef !== work.motionAssetRef) return null;
          motionSummary = { motionRef: motion.assetRef, motionName: motion.fileName };
          cachedMotionSummary = motionSummary;
        }
      } else {
        cachedMotionSummary = null;
      }
      return {
        assetRef: summary.assetRef,
        fileName: summary.fileName,
        ...(motionSummary && { motionRef: motionSummary.motionRef, motionName: motionSummary.motionName }),
        image: summary.image,
      };
    },
    async load() {
      const [current, nextVoiceCatalog] = await Promise.all([
        currentPresentation(),
        readVoiceCatalog(),
      ]);
      return projectCurrentAppearance(await adoptObservedPresentation(current), nextVoiceCatalog);
    },
    ...(input.hostMechanics?.selectAvatar ? {
      async replaceAvatar(kind: 'live2d' | 'glb' | 'vrm' | 'vrma' | 'vrm-work') {
        const expectedRevision = currentPresentationRevision(manager);
        const selection = await input.hostMechanics!.selectAvatar!(kind);
        assertHostAppearanceSelection(selection, kind === 'vrm-work' ? ['avatar', 'motion'] : [kind === 'vrma' ? 'motion' : 'avatar']);
        if (selection.intent.contentFormat !== (kind === 'vrma' || kind === 'vrm-work' ? 'vrm' : kind)) {
          throw new Error('The selected material does not match the requested format.');
        }
        return commitPresentation({
          expectedRevision,
          intent: selection.intent,
          importedAssets: selection.importedAssets,
        });
      },
    } : {}),
    ...(input.hostMechanics?.selectBackground ? {
      async importBackground() {
        const expectedRevision = currentPresentationRevision(manager);
        const selection = await input.hostMechanics!.selectBackground!();
        assertHostAppearanceSelection(selection, ['background']);
        return commitPresentation({
          expectedRevision,
          intent: selection.intent,
          importedAssets: selection.importedAssets,
        });
      },
    } : {}),
    async setAvatarAutoplay(enabled) {
      const current = manager?.getSnapshot().state.appearance;
      const expectedRevision = current?.presentationRevision;
      if (expectedRevision === null || expectedRevision === undefined) {
        throw new Error('Agent Center Runtime presentation revision is unavailable.');
      }
      return commitPresentation({
        expectedRevision,
        intent: { avatarAutoplay: enabled },
        importedAssets: [],
      });
    },
    async setDefaultVoice(reference) {
      const current = manager?.getSnapshot().state.appearance;
      const expectedRevision = current?.presentationRevision;
      if (expectedRevision === null || expectedRevision === undefined) {
        throw new Error('Agent Center Runtime presentation revision is unavailable.');
      }
      const normalized = validateDefaultVoiceReferenceCommit(reference, current?.voiceCatalog);
      return commitPresentation({
        expectedRevision,
        intent: { defaultVoiceReference: normalized },
        importedAssets: [],
      });
    },
  };

  const selectResourcePack = resourcePackTargetController && input.hostMechanics?.selectResourcePack
    ? async (): Promise<AgentCenterAppearanceProjection> => {
      const reviewEpoch = ++resourcePackReviewEpoch;
      resourcePackSelectionPending = true;
      try {
        const expectedRevision = currentPresentationRevision(manager);
        const selected = await input.hostMechanics!.selectResourcePack!().catch((error) => {
          if (resourcePackReviewEpoch === reviewEpoch) {
            resourcePackReview = null;
            resourcePackTargetController.cancelPreview();
          }
          throw error;
        });
        if (!selected) return projectCurrentAppearance(await currentPresentation());
        if (resourcePackDisposed
          || resourcePackReviewEpoch !== reviewEpoch
          || currentPresentationRevision(manager) !== expectedRevision) {
          throw new Error('Resource Pack selection is stale for the current Agent presentation revision.');
        }
        if (selected.role !== 'resource-pack'
          || selected.mediaType !== 'application/vnd.nimi.resource-pack+zip'
          || !selected.fileName.trim()
          || selected.content.byteLength === 0
          || !/^[a-f0-9]{64}$/u.test(selected.sha256)) {
          resourcePackReview = null;
          resourcePackTargetController.cancelPreview();
          throw new Error('Agent Center Host returned invalid Resource Pack material.');
        }
        const content = Uint8Array.from(selected.content);
        resourcePackReview = null;
        await resourcePackTargetController.beginPreview({
          agentHandle: handle,
          expectedRevision,
          fileName: selected.fileName,
          archiveBytes: Uint8Array.from(content),
        });
        if (resourcePackDisposed
          || resourcePackReviewEpoch !== reviewEpoch
          || currentPresentationRevision(manager) !== expectedRevision
          || resourcePackTargetController.getSnapshot().phase !== 'preview') {
          if (resourcePackReviewEpoch === reviewEpoch) resourcePackTargetController.cancelPreview();
          throw new Error('Resource Pack preview is stale for the current Agent presentation revision.');
        }
        resourcePackReview = Object.freeze({
          expectedRevision,
          fileName: selected.fileName,
          content,
          sha256: selected.sha256,
        });
        return projectCurrentAppearance(await currentPresentation());
      } finally {
        if (resourcePackReviewEpoch === reviewEpoch) resourcePackSelectionPending = false;
      }
    }
    : undefined;

  const resolveAmbiguousResourcePackApplyProjection = async (
    projection: NimiLocalAppAgentPresentationProjection,
    review: NonNullable<typeof resourcePackReview>,
    commitError: unknown,
  ): Promise<ResourcePackMutationResolution> => {
    const selection = projection.resourcePackSelection;
    if (selection && projection.presentationRevision !== review.expectedRevision) {
      try {
        const selected = await input.client.presentation.readAsset({
          agentHandle: handle,
          assetRef: selection.assetRef,
        });
        if (selected.role === 'resource-pack'
          && selected.assetRef === selection.assetRef
          && selected.mediaType === 'application/vnd.nimi.resource-pack+zip'
          && selected.sha256 === review.sha256) {
          return { outcome: 'committed', projection };
        }
      } catch (readError) {
        resourcePackReview = null;
        resourcePackContext = null;
        resourcePackSyncEpoch += 1;
        const pendingError = new Error(
          `Resource Pack Apply outcome is pending reconciliation after commit error: ${errorMessage(commitError)}; selected resource reread failed: ${errorMessage(readError)}`,
        );
        resourcePackTargetController?.mutationOutcomeUnknown('apply', pendingError.message);
        return { outcome: 'pending', error: pendingError };
      }
    }
    return {
      outcome: 'conflict',
      projection,
      error: new Error(`Resource Pack Apply did not select the exact reviewed bytes after commit error: ${errorMessage(commitError)}.`),
    };
  };

  const reconcileResourcePackApply = async (
    review: NonNullable<typeof resourcePackReview>,
    commitError: unknown,
  ): Promise<ResourcePackMutationResolution> => {
    try {
      const projection = await input.client.presentation.snapshot({ agentHandle: handle });
      return resolveAmbiguousResourcePackApplyProjection(projection, review, commitError);
    } catch (readError) {
      resourcePackContext = null;
      resourcePackSyncEpoch += 1;
      const pendingError = new Error(
        `Resource Pack Apply outcome is pending reconciliation: ${errorMessage(commitError)}; reread failed: ${errorMessage(readError)}`,
      );
      resourcePackReview = null;
      resourcePackTargetController?.mutationOutcomeUnknown('apply', pendingError.message);
      return {
        outcome: 'pending',
        error: pendingError,
      };
    }
  };

  const commitResourcePack = async (): Promise<ResourcePackMutationResolution> => {
    if (!resourcePackTargetController || resourcePackDisposed) {
      throw new Error('Resource Pack target renderer is unavailable.');
    }
    const review = resourcePackReview;
    resourcePackReviewEpoch += 1;
    const prepared = resourcePackTargetController.prepareApply();
    if (!review
      || prepared.agentHandle !== handle
      || prepared.expectedRevision !== review.expectedRevision
      || currentPresentationRevision(manager) !== review.expectedRevision) {
      resourcePackReview = null;
      resourcePackTargetController.applyFailed('Resource Pack review is stale for the current Agent presentation revision.');
      throw new Error('Resource Pack review is stale for the current Agent presentation revision.');
    }
    resourcePackMutationInFlight = 'apply';
    let committed: NimiLocalAppAgentPresentationProjection;
    try {
      committed = await input.client.presentation.commit({
        agentHandle: handle,
        expectedPresentationRevision: review.expectedRevision,
        intent: { selectImportedResourcePack: true },
        importedAssets: [{
          role: 'resource-pack',
          fileName: review.fileName,
          mediaType: 'application/vnd.nimi.resource-pack+zip',
          content: Uint8Array.from(review.content),
          sha256: review.sha256,
        }],
      });
    } catch (error) {
      if (!resourcePackCommitOutcomeIsAmbiguous(error)) {
        return reconcileKnownResourcePackFailure(review.expectedRevision, error, () => {
          resourcePackTargetController.applyFailed(errorMessage(error));
        });
      }
      const resolution = await reconcileResourcePackApply(review, error);
      if (resolution.outcome === 'pending') resourcePackMutationInFlight = null;
      return resolution;
    }
    if (!committed.resourcePackSelection) {
      return {
        outcome: 'conflict',
        projection: committed,
        error: new Error('Resource Pack Apply returned without a canonical selected resource.'),
      };
    }
    return { outcome: 'committed', projection: committed };
  };

  const adoptResourcePackCommit = async (
    committed: NimiLocalAppAgentPresentationProjection,
  ): Promise<AgentCenterAppearanceProjection> => {
    if (presentation && decimalRevisionIsNewer(
      presentation.presentationRevision,
      committed.presentationRevision,
    )) {
      const latest = presentation;
      resourcePackReview = null;
      resourcePackContext = null;
      resourcePackMutationInFlight = null;
      await synchronizeResourcePackTarget(latest);
      return projectCurrentAppearance(latest);
    }
    presentation = committed;
    const selection = committed.resourcePackSelection;
    if (!resourcePackTargetController || resourcePackDisposed || !selection) {
      resourcePackMutationInFlight = null;
      throw new Error('Committed Resource Pack target projection is unavailable.');
    }
    resourcePackReview = null;
    resourcePackContext = Object.freeze({
      revision: committed.presentationRevision,
      selectedResourceRef: selection.assetRef,
    });
    const syncEpoch = ++resourcePackSyncEpoch;
    try {
      resourcePackTargetController.applyCommitted({
        agentHandle: handle,
        selectionRevision: committed.presentationRevision,
        selectedResourceRef: selection.assetRef,
      });
      await renderSelectedResourcePack(committed, syncEpoch);
    } finally {
      resourcePackMutationInFlight = null;
    }
    return projectCurrentAppearance(await adoptObservedPresentation(committed));
  };

  const adoptResourcePackReconciliation = async (
    reconciled: NimiLocalAppAgentPresentationProjection,
  ): Promise<AgentCenterAppearanceProjection> => {
    resourcePackReview = null;
    resourcePackContext = null;
    resourcePackMutationInFlight = null;
    return projectCurrentAppearance(await adoptObservedPresentation(reconciled));
  };

  const resolveResourcePackClearProjection = (
    projection: NimiLocalAppAgentPresentationProjection,
    commitError?: unknown,
  ): ResourcePackMutationResolution => {
    if (!projection.resourcePackSelection) return { outcome: 'committed', projection };
    const suffix = commitError ? ` after commit error: ${errorMessage(commitError)}` : '';
    return {
      outcome: 'conflict',
      projection,
      error: new Error(`Resource Pack Clear did not change the canonical selection${suffix}.`),
    };
  };

  const commitResourcePackClear = async (): Promise<ResourcePackMutationResolution> => {
    resourcePackReviewEpoch += 1;
    const current = await currentPresentation();
    resourcePackMutationInFlight = 'clear';
    try {
      const committed = await input.client.presentation.commit({
        agentHandle: handle,
        expectedPresentationRevision: current.presentationRevision,
        intent: { clearResourcePackSelection: true },
        importedAssets: [],
      });
      return resolveResourcePackClearProjection(committed);
    } catch (commitError) {
      if (!resourcePackCommitOutcomeIsAmbiguous(commitError)) {
        return reconcileKnownResourcePackFailure(current.presentationRevision, commitError, () => {
          resourcePackTargetController?.cancelPreview();
        });
      }
      try {
        const projection = await input.client.presentation.snapshot({ agentHandle: handle });
        return resolveResourcePackClearProjection(projection, commitError);
      } catch (readError) {
        resourcePackMutationInFlight = null;
        resourcePackContext = null;
        resourcePackSyncEpoch += 1;
        const pendingError = new Error(
          `Resource Pack Clear outcome is pending reconciliation: ${errorMessage(commitError)}; reread failed: ${errorMessage(readError)}`,
        );
        resourcePackTargetController?.mutationOutcomeUnknown('clear', pendingError.message);
        return {
          outcome: 'pending',
          error: pendingError,
        };
      }
    }
  };

  const adoptResourcePackClear = async (
    committed: NimiLocalAppAgentPresentationProjection,
  ): Promise<AgentCenterAppearanceProjection> => {
    if (presentation && decimalRevisionIsNewer(
      presentation.presentationRevision,
      committed.presentationRevision,
    )) {
      const latest = presentation;
      resourcePackReview = null;
      resourcePackContext = null;
      resourcePackMutationInFlight = null;
      await synchronizeResourcePackTarget(latest);
      return projectCurrentAppearance(latest);
    }
    resourcePackReview = null;
    resourcePackMutationInFlight = null;
    return projectCurrentAppearance(await adoptObservedPresentation(committed));
  };

  const retryResourcePack = async (): Promise<AgentCenterAppearanceProjection> => {
    if (!resourcePackTargetController || resourcePackDisposed) {
      throw new Error('Resource Pack target renderer is unavailable.');
    }
    const current = await currentPresentation();
    if (!current.resourcePackSelection
      || !contextMatches(current.presentationRevision, current.resourcePackSelection.assetRef)) {
      throw new Error('A current selected Resource Pack is required before Retry.');
    }
    await renderSelectedResourcePack(current, ++resourcePackSyncEpoch);
    return projectCurrentAppearance(current);
  };

  const transport: SessionTransport = {
    referenceVoice,
    ...(referenceVoice ? { useReferenceVoice: async () => projectCurrentAppearance(await adoptObservedPresentation(await referenceVoice.start())) } : {}),
    appearanceAdapter,
    resourcePackTargetController,
    resourcePackPlacement: input.resourcePackPlacement ?? null,
    read,
    readManager: () => input.client.manager.snapshot({
      agentHandle: handle,
      ...(input.conversationAnchorId ? { conversationAnchorId: input.conversationAnchorId } : {}),
    }),
    readSharedAIConfig,
    async overwriteSharedAIConfig(mutation) {
      return input.client.sharedAIConfig.overwrite({
        expectedRevision: mutation.expectedRevision,
        capabilities: mutation.capabilities,
      });
    },
    async listSharedAIConfigOptions(query) {
      return input.client.sharedAIConfig.listOptions(query);
    },
    async updateConversationContext(mutation) { return input.client.conversationContext.update({ agentHandle: handle, ...mutation }); },
    async updateAutonomy(mutation, current) {
      const autonomy = await input.client.autonomy.update({
        agentHandle: handle,
        expectedAutonomyRevision: mutation.expectedRevision,
        intent: {
          ...(mutation.enabled === undefined ? {} : { enabled: mutation.enabled }),
          config: {
            // Runtime replaces the entire config. Carry the unedited SDK values at full precision.
            ...(current.minPlanningInterval ? { minPlanningInterval: current.minPlanningInterval } : {}),
            ...(current.suspendUntil ? { suspendUntil: current.suspendUntil } : {}),
            mode: mutation.mode,
            dailyTokenBudget: mutation.dailyTokenBudget,
            maxBackgroundOutputTokens: mutation.maxBackgroundOutputTokens,
            freeContactEnabled: mutation.freeContactEnabled,
            quietHours: mutation.quietHours,
            maxFreeContactsPerDay: mutation.maxFreeContactsPerDay,
          },
        },
      });
      return projectAppAutonomy(autonomy);
    },
    async correctMemory(mutation) { return input.client.memory.correct({ agentHandle: handle, ...mutation }); },
    async forgetMemory(mutation) { return input.client.memory.forget({ agentHandle: handle, ...mutation }); },
    async setMemoryEnabled(enabled) { return input.client.memory.setEnabled({ agentHandle: handle, enabled }); },
    async deleteAllMemory(mutation) { return input.client.memory.deleteAll({ agentHandle: handle, ...mutation }); },
    async loadMoreMemory(pageToken) {
      return input.client.memory.inspect({ agentHandle: handle, limit: 100, pageToken });
    },
    replaceAppearance: commitPresentation,
    async restorePreviousAppearance() {
      const current = await currentPresentation();
      if (!current.previousProfile) {
        throw new Error('Agent Center previous presentation is unavailable.');
      }
      const committed = await input.client.presentation.commit({
        agentHandle: handle,
        expectedPresentationRevision: current.presentationRevision,
        intent: appPresentationIntent(current.previousProfile),
        importedAssets: [],
      });
      return projectCurrentAppearance(await adoptObservedPresentation(committed));
    },
    ...(selectResourcePack ? { selectResourcePack } : {}),
    cancelResourcePackPreview() {
      if (resourcePackMutationInFlight
        || (!resourcePackSelectionPending
          && resourcePackTargetController?.getSnapshot().phase !== 'preview')) return false;
      resourcePackReviewEpoch += 1;
      resourcePackSelectionPending = false;
      resourcePackReview = null;
      resourcePackTargetController?.cancelPreview();
      return true;
    },
    commitResourcePack,
    adoptResourcePackCommit,
    adoptResourcePackReconciliation,
    commitResourcePackClear,
    adoptResourcePackClear,
    retryResourcePack,
    disposeResourcePack() {
      if (resourcePackDisposed) return;
      resourcePackDisposed = true;
      resourcePackSelectionPending = false;
      resourcePackReview = null;
      resourcePackContext = null;
      resourcePackMutationInFlight = null;
      resourcePackSyncEpoch += 1;
      resourcePackReviewEpoch += 1;
      resourcePackTargetController?.dispose();
    },
  };
  manager = new ManagerSession(transport);
  return manager as unknown as AgentCenterSession;
}

function projectAppSharedAIConfig(
  aiConfig: AgentCenterSharedAIConfigProjection['aiConfig'],
  revision: string,
): AgentCenterSharedAIConfigProjection {
  const intents = aiConfig.capabilities.map((intent) => {
    const route = intent.route.oneofKind;
    if (route !== 'local' && route !== 'cloud') {
      throw new Error(`Shared LocalAgent AIConfig capability ${intent.capabilityContract} has no Local or Cloud intent.`);
    }
    return Object.freeze({
      capability: intent.capabilityContract,
      route,
      requiredFeatures: Object.freeze([...intent.requiredFeatures]),
    });
  });
  return Object.freeze({
    aiConfig,
    revision,
    intents: Object.freeze(intents),
  });
}

function projectAIConfigEffectiveSelections(
  snapshot: NimiAIConfigSnapshot,
): readonly ModelConfigEffectiveSelectionProjection[] {
  return Object.freeze([...snapshot.effectiveSelections]);
}

function projectAppAutonomy(
  projection: NimiLocalAppAgentAutonomyProjection,
): AgentCenterAutonomyProjection {
  return Object.freeze({
    revision: projection.autonomyRevision,
    mode: projection.config?.mode ?? null,
    minPlanningInterval: projection.config?.minPlanningInterval,
    suspendUntil: projection.config?.suspendUntil,
    enabled: projection.enabled,
    budgetExhausted: projection.budgetExhausted,
    usedTokensInWindow: projection.usedTokensInWindow,
    dailyTokenBudget: projection.config?.dailyTokenBudget ?? null,
    maxBackgroundOutputTokens: projection.config?.maxBackgroundOutputTokens ?? null,
    freeContactEnabled: projection.config?.freeContactEnabled ?? null,
    quietHours: projection.config?.quietHours ?? null,
    maxFreeContactsPerDay: projection.config?.maxFreeContactsPerDay ?? null,
    windowStartedAt: appTimestampToIso(projection.windowStartedAt),
    suspendedUntil: appTimestampToIso(projection.suspendedUntil),
  });
}

function currentPresentationRevision(manager: ManagerSession | null): string {
  const revision = manager?.getSnapshot().state.appearance.presentationRevision;
  if (!revision) throw new Error('Agent Center Runtime presentation revision is unavailable.');
  return revision;
}

function assertHostAppearanceSelection(
  value: AgentCenterHostAppearanceSelection,
  expectedRoles: readonly ('avatar' | 'motion' | 'background')[],
): void {
  if (!value || typeof value !== 'object'
    || Object.keys(value).sort().join('|') !== 'importedAssets|intent'
    || !value.intent || typeof value.intent !== 'object'
    || !Array.isArray(value.importedAssets)
    || value.importedAssets.length !== expectedRoles.length
    || value.importedAssets.some((asset, i) => asset.role !== expectedRoles[i])) {
    throw new Error(`Agent Center Host ${expectedRoles.join(", ")} selection is invalid.`);
  }
}

function projectAppAppearance(
  projection: NimiLocalAppAgentPresentationProjection,
  voiceCatalog?: AgentCenterVoiceCatalogProjection,
  canSelectAvatar = false,
  canSelectBackground = false,
  resourcePackTarget: AgentCenterResourcePackTargetSnapshot | null = null,
  resourcePackPlacementAvailability: AgentCenterResourcePackPlacementAvailability = RESOURCE_PACK_PLACEMENT_UNAVAILABLE,
): AgentCenterAppearanceProjection {
  const profile = projection.profile;
  return Object.freeze({
    status: profile?.avatarAssetRef ? 'ready' : 'not_configured',
    presentationRevision: projection.presentationRevision,
    contentFormat: profile?.contentFormat ?? null,
    avatarAssetRef: profile?.avatarAssetRef || null,
    motionAssetRef: profile?.motionAssetRef || null,
    workRevision: profile?.workRevision,
    expressionProfileRef: profile?.expressionProfileRef || null,
    idlePreset: profile?.idlePreset || null,
    interactionPolicyRef: profile?.interactionPolicyRef || null,
    backgroundRef: profile?.backgroundAssetRef || null,
    resourcePackSelection: projectResourcePackSelection(projection.resourcePackSelection),
    resourcePackTarget,
    resourcePackMutationPending: null,
    resourcePackPlacementAvailability,
    defaultVoiceReference: profile?.defaultVoiceReference || projection.defaultVoiceReference || null,
    ...(profile?.presetVoiceTarget ? { presetVoiceTarget: profile.presetVoiceTarget } : {}),
    ...(voiceCatalog ? { voiceCatalog } : {}),
    avatarAutoplay: profile?.avatarAutoplay ?? projection.avatarAutoplay,
    previousSelection: projection.previousProfile
      ? projectAppPresentationIntent(projection.previousProfile)
      : null,
    avatarImportDisabled: !canSelectAvatar,
    backgroundImportDisabled: !canSelectBackground,
    disabledReasonCode: profile?.avatarAssetRef ? null : 'avatar-not-configured',
    disabledReason: profile?.avatarAssetRef ? null : 'appearance asset not configured',
  });
}

function projectResourcePackSelection(
  selection: NimiLocalAppAgentPresentationProjection['resourcePackSelection'],
): AgentCenterResourcePackSelectionProjection | null {
  if (!selection) return null;
  return Object.freeze({
    assetRef: selection.assetRef,
    targetId: selection.targetId,
    targetVersion: selection.targetVersion,
  });
}

function projectResourcePackTargetSnapshot(
  snapshot: AgentCenterResourcePackTargetSnapshot,
): AgentCenterResourcePackTargetSnapshot {
  return Object.freeze({
    phase: snapshot.phase,
    reviewFileName: snapshot.reviewFileName,
    pendingTruth: snapshot.pendingTruth,
    effectiveResourceRef: snapshot.effectiveResourceRef,
    mismatchReason: snapshot.mismatchReason,
    error: snapshot.error,
  });
}

function projectAppPresentationIntent(
  profile: NimiLocalAppAgentPresentationProfile,
): AgentCenterPresentationIntent {
  return Object.freeze({
    contentFormat: profile.contentFormat,
    avatarAssetReference: profile.avatarAssetRef,
    motionAssetReference: profile.motionAssetRef,
  });
}

function appPresentationPatch(
  patch: AgentCenterPresentationIntent,
): NimiLocalAppAgentPresentationIntent {
  return Object.freeze({
    ...(patch.contentFormat === undefined || patch.contentFormat === null ? {} : { contentFormat: patch.contentFormat }),
    ...(patch.avatarAssetReference === undefined ? {} : {
      avatarAssetRef: nullablePresentationText(patch.avatarAssetReference),
    }),
    ...(patch.motionAssetReference === undefined ? {} : {
      motionAssetRef: nullablePresentationText(patch.motionAssetReference),
    }),
    ...(patch.defaultVoiceReference === undefined ? {} : {
      defaultVoiceReference: nullablePresentationText(patch.defaultVoiceReference),
    }),
    ...(patch.expectedPresetConfigRevision === undefined ? {} : {
      expectedPresetConfigRevision: patch.expectedPresetConfigRevision,
    }),
    ...(patch.avatarAutoplay === undefined ? {} : { avatarAutoplay: patch.avatarAutoplay }),
    ...(patch.backgroundAssetReference === undefined ? {} : {
      backgroundAssetRef: nullablePresentationText(patch.backgroundAssetReference),
    }),
  });
}

function validateDefaultVoiceReferenceCommit(
  raw: string,
  catalog: AgentCenterVoiceCatalogProjection | null | undefined,
): string {
  if (typeof raw !== 'string') {
    throw new Error('Default voice reference must be a string.');
  }
  const reference = raw.trim();
  if (!reference) return '';
  if (reference !== raw || /[\u0000-\u001f\u007f]/u.test(reference) || new TextEncoder().encode(reference).byteLength > 256) {
    throw new Error('Default voice reference must be a canonical single-line identifier.');
  }
  if (reference.startsWith('preset_voice_id:')) {
    const presetId = reference.slice('preset_voice_id:'.length);
    if (!presetId || presetId.trim() !== presetId) {
      throw new Error('Preset voice reference requires a non-empty preset voice ID.');
    }
    return reference;
  }
  if (reference.startsWith('voice_asset_id:')) {
    const assetId = reference.slice('voice_asset_id:'.length);
    if (!assetId || assetId.trim() !== assetId) {
      throw new Error('VoiceAsset reference requires a non-empty voice asset ID.');
    }
    // Strictly preserve voice_asset_id ownership validation: when the owner's
    // complete VoiceAsset catalog is loaded, fail closed if the referenced
    // asset is not owned by this account; Runtime also enforces ownership on commit.
    if (
      catalog?.sources.custom.state === 'ready'
      && !catalog.sources.custom.truncated
      && !catalog.options.some((option) => option.kind === 'voice_asset_id' && option.reference === reference)
    ) {
      throw new Error('VoiceAsset reference is not in the owned voice catalog.');
    }
    return reference;
  }
  throw new Error('Default voice reference must use preset_voice_id: or voice_asset_id: prefix.');
}

function nullablePresentationText(value: string | null): string {
  return value === null ? '' : value;
}

function appPresentationIntent(
  profile: NimiLocalAppAgentPresentationProfile,
): NimiLocalAppAgentPresentationIntent {
  return Object.freeze({
    ...(profile.contentFormat ? { contentFormat: profile.contentFormat } : {}),
    avatarAssetRef: profile.avatarAssetRef,
    expressionProfileRef: profile.expressionProfileRef,
    idlePreset: profile.idlePreset,
    interactionPolicyRef: profile.interactionPolicyRef,
    motionAssetRef: profile.motionAssetRef,
  });
}

function appTimestampToIso(
  value: NimiLocalAppAgentAutonomyProjection['windowStartedAt'],
): string | null {
  if (!value) return null;
  const millis = (BigInt(value.seconds) * 1_000n) + BigInt(Math.floor(value.nanos / 1_000_000));
  const numeric = Number(millis);
  if (!Number.isSafeInteger(numeric)) return null;
  const date = new Date(numeric);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

import {
  NIMI_PRESENTATION_ASSET_MAX_BYTES,
  FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS,
  NIMI_APP_ACTIVITY_LAUNCH_FAILURE_GRACE_MS,
  exactNimiLocalAppBytes,
  isNimiLocalAppByteView,
  projectNimiLocalAppArtifactReadResult,
  projectNimiLocalAppConversationEvent,
  projectNimiLocalAppConversationMessageReadResult,
  projectNimiLocalAppConversationSnapshot,
  projectNimiLocalAppScenarioExecuteResult,
  projectNimiLocalAppScenarioJobEnvelope,
  projectNimiLocalAppScenarioJobEvent,
  projectNimiLocalAppScenarioJobGetResult,
  projectNimiLocalAppScenarioJobSubmitResult,
  projectNimiLocalAppTextTurnEvent,
  projectNimiLocalAppVoiceAssetsListResult,
  validateAppAIConfigSelection,
  validateNimiExecutionDiagnostic,
  validateNimiLocalAppArtifactUploadResult,
  validateNimiLocalAppArtifactUploadShellInput,
  validateNimiLocalAppScenarioSpec,
  validateNimiLocalAppSpeechAlignment,
  validateNimiLocalAppTextDecideShellSpec,
  validateNimiLocalAppTextInput,
  validateRoutePolicyConstraint,
  type NimiLocalAppArtifactUploadShellInput,
  type NimiExecutionDiagnostic,
  type NimiLocalAppTextDecideShellSpec,
} from '@nimiplatform/kit/core/sdk-contract';
import { isIntegrationOwnerReasonMetadata } from './integration-owner-errors.js';
import { isRuntimeFailureReason } from './errors.js';
import { loadNimiElectronProtectedLocalPackage } from './protected-local-binding-loader.js';
import {
  createProtectedLocalNapiTunnelTransport,
  type NimiLocalAppTunnelTransport,
  type NimiProtectedLocalNapiTunnelBinding,
} from './local-app-tunnel-proxy.js';
import {
  requestElectronAppActivitySourceLaunch,
  type NimiElectronAppActivitySourceLaunchResult,
} from './app-activity-source-launch.js';

const WINDOWS_X64_BINDING_PACKAGE = '@nimiplatform/kit-protected-local-win32-x64';
const MACOS_ARM64_BINDING_PACKAGE = '@nimiplatform/kit-protected-local-darwin-arm64';
const MAX_PERSONA_REQUEST_BYTES = 2 * 1024 * 1024;

const LOCAL_APP_BINDING_METHODS = [
  'localAppVisualSessionOpen',
  'localAppVisualSessionAppend',
  'localAppVisualSessionInterrupt',
  'localAppVisualSessionClose',
  'localAppVisualSessionWaitForEnd',
  'localAppVideoSessionOpen',
  'localAppVideoSessionSubmit',
  'localAppVideoSessionRead',
  'localAppVideoSessionClose',
  'localAppSessionStatus',
  'localAppSessionRenew',
  'localAppSessionRebind',
  'localAppAIConfigGet',
  'localAppAIConfigOverwrite',
  'localAppAIConfigLocalOptions',
  'localAppAiConfigSeedFromAccountDefault',
  'localAppAiConfigDeleteSlot',
  'localAppTextTurnSubscribe',
  'localAppTextTurnStreamNext',
  'localAppTextTurnStreamClose',
  'localAppScenarioExecute',
  'localAppScenarioExecuteCancel',
  'localAppScenarioExecuteRelease',
  'localAppScenarioJobSubmit',
  'localAppScenarioJobGet',
  'localAppScenarioJobSubscribe',
  'localAppScenarioJobStreamNext',
  'localAppScenarioJobStreamClose',
  'localAppScenarioJobCancel',
  'localAppArtifactRead',
  'localAppArtifactUpload',
  'localAppArtifactStreamOpen',
  'localAppVoiceAssetsList',
  'localAppVoiceAssetsDelete',
  'localAppRealmWorldCoreList',
  'localAppRealmWorldCoreCreate',
  'localAppRealmWorldCreationEligibilityGet',
  'localAppRealmWorldCoreGet',
  'localAppRealmWorldCoreReplace',
  'localAppRealmWorldCharacterList',
  'localAppRealmWorldCharacterGet',
  'localAppRealmWorldCharacterCreate',
  'localAppRealmWorldCharacterReplace',
  'localAppRealmWorldEntityList',
  'localAppRealmWorldEntityGet',
  'localAppRealmWorldEntityCreate',
  'localAppRealmWorldRelationshipList',
  'localAppRealmWorldRelationshipGet',
  'localAppRealmPersonaCharacterListOwned',
  'localAppRealmPersonaCharacterGetOwned',
  'localAppRealmPersonaCharacterCreate',
  'localAppRealmPersonaCharacterReplace',
  'localAppRealmPersonaCharacterDelete',
  'localAppRealmChatList',
  'localAppRealmRealtimeOpen',
  'localAppRealmRealtimeSubscribe',
  'localAppRealmRealtimeAck',
  'localAppRealmRealtimeSubscriptionClose',
  'localAppRealmRealtimeChannelClose',
  'localAppAgentIntroductionGet',
  'localAppCharacterSourceList',
  'localAppCharacterSourceConnect',
  'localAppPersonaMediaStore',
  'localAppPersonaMediaInspect',
  'localAppPersonaMediaAccess',
  'localAppPersonaReadiness',
  'localAppAgentReferenceList',
  'localAppStorageReadJson',
  'localAppStorageWriteJson',
  'localAppStorageRemoveJson',
  'localAppAssetStat',
  'localAppAssetList',
  'localAppAssetWriteOpen',
  'localAppAssetWriteChunk',
  'localAppAssetWriteCommit',
  'localAppAssetWriteAbort',
  'localAppAssetReadOpen',
  'localAppAssetReadNext',
  'localAppAssetReadClose',
  'localAppAssetRemove',
  'localAppAssetMove',
  'localAppAssetReveal',
  'localAppAssetAdopt',
  'localAppAgentWorkReferenceList',
  'localAppAgentWorkStart',
  'localAppAgentWorkGet',
  'localAppAgentWorkStatus',
  'localAppAgentWorkToolCallsList',
  'localAppAgentWorkToolResultSubmit',
  'localAppAgentWorkCancel',
  'localAppAgentWorkSubscribe',
  'localAppIntegrationListCatalog',
  'localAppIntegrationListConnections',
  'localAppIntegrationInvoke',
  'localAppIntegrationGetCall',
  'localAppIntegrationListCalls',
  'localAppIntegrationCancelCall',
  'localAppIntegrationRegisterProvider',
  'localAppIntegrationUnregisterProvider',
  'localAppIntegrationPollProvider',
  'localAppIntegrationCompleteProvider',
  'localAppIntegrationGetManagement',
  'localAppIntegrationPutConnection',
  'localAppIntegrationRemoveConnection',
  'localAppIntegrationSetPermission',
  'localAppIntegrationStartConnectionSetup',
  'localAppIntegrationGetConnectionSetup',
  'localAppIntegrationSubmitConnectionSetup',
  'localAppIntegrationCancelConnectionSetup',
  'localAppConversationOpen',
  'localAppConversationSendTurn',
  'localAppConversationAttachmentUpload',
  'localAppConversationArtifactRead',
  'localAppConversationVoiceTranscribe',
  'localAppConversationVoiceTranscribeCancel',
  'localAppConversationVoiceRender',
  'localAppConversationInterruptTurn',
  'localAppConversationSubscribe',
  'localAppConversationStreamNext',
  'localAppConversationStreamClose',
  'localAppConversationSnapshot',
  'localAppConversationMessageRead',
  'localAppDisplayRequest',
  'localAppDisplayReceive',
  'localAppEmbodimentSnapshot',
  'localAppEmbodimentSubscribe',
  'localAppActivityPut',
  'localAppActivityList',
  'localAppActivitySubscribe',
  'localAppActivityMarkRead',
  'localAppActivityOpen',
  'localAppActivityOpenRequestsSubscribe',
  'localAppActivityOpenRequestComplete',
  'localAppAiRealtimeOpen',
  'localAppAiRealtimeAppendInput',
  'localAppAiRealtimeSubmitOwnerControl',
  'localAppAiRealtimeSubscribe',
  'localAppAiRealtimeInterruptOutput',
  'localAppAiRealtimeClose',
  'localAppAgentRealtimeOpen',
  'localAppAgentRealtimeAppendInput',
  'localAppAgentRealtimeSubscribe',
  'localAppAgentRealtimeStatus',
  'localAppAgentRealtimeInterruptOutput',
  'localAppAgentRealtimeClose',
  'localAppRealtimeStreamNext',
  'localAppRealtimeStreamClose',
  'localAppSharedAgentAIConfigGet',
  'localAppSharedAgentAIConfigOverwrite',
  'localAppSharedAgentAIConfigLocalOptions',
  'localAppAgentManagerSnapshot',
  'localAppAgentLifeSpaceSnapshot',
  'localAppAgentLifeSpaceUpdate',
  'localAppAgentAutonomySnapshot',
  'localAppAgentUpdateAutonomy',
  'localAppConversationFollowUpCancel',
  'localAppAgentUpdateConversationContext',
  'localAppAgentPresentationSnapshot',
  'localAppAgentPresentationReadAsset',
  'localAppAgentCommitPresentation',
  'localAppAgentMemoryInspect',
  'localAppAgentMemoryCorrect',
  'localAppAgentMemoryForget',
  'localAppAgentMemorySwitch',
  'localAppAgentMemoryDelete',
  'localAppAgentSessionUnary',
  'localAppAgentSessionStreamOpen',
  'localAppAgentSessionStreamNext',
  'localAppAgentSessionStreamClose',
] as const;

const ADMITTED_REASON_CODES: ReadonlySet<string> = new Set([
  'protected-carrier-required',
  'runtime-service-unavailable',
  'runtime-service-untrusted',
  'runtime-service-error-unclassified',
  'runtime-service-repair-required',
  'runtime-unauthenticated',
  'process-replaced',
  'account-changed',
  'runtime-restarted',
  'revoked',
  'session-invalid',
  'presence-expired',
  'project-changed',
  'presence-expired',
  'runtime-access-denied',
  'ai-model-not-found',
  'ai-model-not-ready',
  'ai-provider-unavailable',
  'ai-route-unsupported',
  'ai-route-fallback-denied',
  'ai-input-invalid',
  'ai-modality-not-supported',
  'ai-input-limit-exceeded',
  'ai-media-idempotency-conflict',
  'ai-music-recovery-capacity-exceeded',
  'ai-output-invalid',
  'ai-stream-broken',
  'ai-text-behavior-unsupported',
  'ai-text-behavior-ambiguous',
  'ai-text-output-incomplete',
  'ai-tool-call-invalid',
  'ai-reasoning-continuity-invalid',
  'ai-execution-interrupted',
  'ai-content-filter-blocked',
  'ai-local-model-unavailable',
  'ai-local-model-profile-missing',
  'ai-local-service-unavailable',
  'ai-local-driver-unavailable',
  'ai-local-asset-incompatible',
  'ai-local-asset-slot-missing',
  'ai-local-selection-not-found',
  'ai-local-capability-mismatch',
  'ai-local-configuration-not-configured',
  'ai-provider-auth-failed',
  'ai-provider-endpoint-forbidden',
  'ai-provider-internal',
  'ai-provider-rate-limited',
  'ai-audio-input-too-large',
  'ai-job-capacity-exceeded',
  'ai-provider-timeout',
  'ai-realtime-session-not-found',
  'ai-realtime-session-closed',
  'ai-media-spec-invalid',
  'ai-media-option-unsupported',
  'ai-media-storage-not-configured',
  'ai-media-storage-auth-failed',
  'ai-media-storage-unavailable',
  'ai-media-storage-option-unsupported',
  'ai-media-storage-cleanup-unconfirmed',
  'ai-media-job-not-found',
  'ai-media-job-not-cancellable',
  'ai-face-reference-missing',
  'ai-face-reference-ambiguous',
  'ai-face-target-missing',
  'ai-face-target-ambiguous',
  'ai-video-decode-failed',
  'ai-video-encode-failed',
  'ai-video-session-overloaded',
  'ai-video-session-generation-invalid',
  'ai-media-codec-unavailable',
  'ai-local-execution-load-failed',
  'ai-local-execution-inference-failed',
  'ai-local-execution-canceled',
  'ai-local-execution-process-crashed',
  'ai-local-execution-content-mismatch',
  'ai-loadout-model-asset-content-mismatch',
  'ai-local-execution-out-of-memory',
  'ai-voice-input-invalid',
  'ai-voice-workflow-unsupported',
  'ai-voice-asset-not-found',
  'ai-voice-asset-expired',
  'ai-voice-asset-scope-forbidden',
  'ai-voice-target-model-mismatch',
  'ai-voice-job-not-found',
  'ai-voice-job-not-cancellable',
  'local-app-operation-unavailable',
  'local-app-snapshot-unavailable',
  'local-app-access-denied',
  'local-app-operation-unsupported',
  'local-app-owner-unavailable',
  'capability-unavailable',
  'invalid-input',
  'session-invalid',
  'access-denied',
  'owner-authority-missing',
  'content-conflict',
  'realm-unavailable',
  'rate-limited',
  'upstream-failed',
  'contract-invalid',
  'request-too-large',
  'response-too-large',
  'ai-config-invalid',
  'ai-config-revision-conflict',
  'capability-catalog-mismatch',
  'ai-config-not-found',
  'ai-connector-not-found',
  'ai-connector-disabled',
  'ai-connector-credential-missing',
  'ai-remote-model-catalog-stale',
  'ai-config-persistence-unavailable',
  'agent-autonomy-revision-conflict',
  'agent-presentation-revision-conflict',
  'agent-conversation-context-revision-conflict',
  'agent-life-space-revision-conflict',
  'agent-busy',
  'agent-turn-not-active',
  'agent-session-not-found',
  'agent-session-conflict',
  'agent-session-ledger-invalid',
  'agent-session-memory-invalidated',
  'agent-body-lease-conflict',
  'agent-presentation-asset-type-invalid',
  'agent-presentation-asset-too-large',
  'agent-presentation-asset-structure-invalid',
  'agent-presentation-asset-dependency-missing',
  'agent-presentation-asset-integrity-mismatch',
  'agent-presentation-backend-incompatible',
  'agent-presentation-asset-not-validated',
  'invalid-payload',
  'not-found',
  'resource-exhausted',
  'invalid-path',
  'already-exists',
  'object-too-large',
  'invalid-range',
  'invalid-cursor',
  'integrity-failure',
  'artifact-unavailable',
  'artifact-read-failed',
  'artifact-content-invalid',
  'external-executor-not-found',
  'external-executor-disabled',
  'external-executor-invalid',
  'external-executor-credential-missing',
  'external-executor-limit-exceeded',
  'artifact-mime-mismatch',
  'canceled',
  'timeout',
  'host-internal-error',
] as const);

const ADMITTED_REASON_METADATA_KEYS: ReadonlySet<string> = new Set([
  'diagnostic_stage',
  'local_development_reason_code',
  'capability',
  'grpc_status_code',
  'integration_reason',
  'action_hint',
  'rule_id', 'failure_stage', 'content_part',
]);

const FORBIDDEN_PROJECTION_KEYS: ReadonlySet<string> = new Set([
  'endpoint',
  'authorization',
  'token',
  'localAppPrincipalId',
  'localAppRecordId',
  'trustClass',
  'provenanceRevision',
  'launchLease',
  'bootstrap',
  'processId',
  'sessionId',
  'sessionProof',
  'accountId',
  'grantId',
  'runtimeBootEpoch',
  'registeredAppSubject',
  'registrationHandle',
  'sourceGeneration',
  'declarationGeneration',
  'accountGeneration',
  'snapshotId',
  'credential',
  'peerProof',
  'classification',
  'domainId',
  'operationId',
] as const);

// Media bytes are exact Uint8Array leaves; everything else is JSON.
export type NimiElectronLocalAppJson =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | readonly NimiElectronLocalAppJson[]
  | { readonly [key: string]: NimiElectronLocalAppJson };

export type NimiElectronLocalAppRecord = {
  readonly [key: string]: NimiElectronLocalAppJson;
};

type NimiElectronLocalAppArtifactUploadBindingInput = {
  readonly bytes?: Buffer;
  readonly mimeType: string;
  readonly source?: NimiLocalAppArtifactUploadShellInput['source'];
  readonly audioPreparation?: NimiLocalAppArtifactUploadShellInput['audioPreparation'];
};

type NimiElectronLocalAppConversationAttachmentUploadBindingInput = {
  readonly agentHandle: string;
  readonly conversationAnchorId: string;
  readonly mimeType: string;
  readonly displayName?: string;
  readonly bytes: Buffer;
};

type NimiElectronLocalAppConversationVoiceTranscriptionBindingInput = {
  readonly agentHandle: string;
  readonly conversationAnchorId: string;
  readonly requestId: string;
  readonly mimeType: string;
  readonly audioBytes: Buffer;
};

type NimiElectronLocalAppConversationVoiceTranscriptionCancelBindingInput = {
  readonly requestId: string;
};

type NimiElectronLocalAppScenarioExecuteBindingInput = {
  readonly spec: NimiElectronLocalAppJson;
  /** Host-generated native call identity; never supplied by a renderer. */
  readonly requestId: string;
  readonly timeoutMs?: number;
  readonly selection?: NimiElectronLocalAppRecord;
  readonly routePolicy?: string;
};

type NimiElectronLocalAppScenarioExecuteCallBindingInput = {
  readonly requestId: string;
};

/** Per-call Host control. Cancellation never serializes the signal itself. */
export type NimiElectronLocalAppCallOptions = {
  readonly signal?: AbortSignal;
};

type NativeLocalAppOutcome =
  | { readonly status: 'ok'; readonly value: unknown }
  | {
      readonly status: 'error';
      readonly reasonCode: string;
      readonly runtimeReasonCode?: string;
      readonly retryable: boolean;
      readonly reasonMetadata?: unknown;
      readonly diagnostic?: unknown;
    };

type NativeLocalAppBytesOutcome = NativeLocalAppOutcome & {
  readonly value?: Buffer | Uint8Array | null;
  readonly completed?: boolean;
};

export type NimiElectronLocalAppAssetReadNext =
  | { readonly completed: true }
  | { readonly completed: false; readonly bodyChunk: Uint8Array };

export type NimiElectronProtectedLocalBinding = {
  readonly localAppSessionStatus: () => Promise<NativeLocalAppOutcome>;
  readonly localAppSessionRenew: () => Promise<NativeLocalAppOutcome>;
  readonly localAppObserveSessionEnd: () => { wait(): Promise<NativeLocalAppOutcome>; close(): void };
  /** Main-process lifecycle only; invalidation precedes installing any new scope. */
  readonly localAppSessionRebind: () => Promise<NativeLocalAppOutcome>;
  readonly localAppAIConfigGet: (query?: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAIConfigOverwrite: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAIConfigLocalOptions: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiConfigSeedFromAccountDefault: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiConfigDeleteSlot: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppTextTurnSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppTextTurnStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppTextTurnStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioExecute: (input: NimiElectronLocalAppScenarioExecuteBindingInput) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioExecuteCancel: (input: NimiElectronLocalAppScenarioExecuteCallBindingInput) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioExecuteRelease: (input: NimiElectronLocalAppScenarioExecuteCallBindingInput) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioJobSubmit: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioJobGet: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioJobSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioJobStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioJobStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppScenarioJobCancel: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppArtifactRead: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppArtifactStreamOpen: (mimeType: string) => Promise<NativeLocalAppOutcome>;
  readonly localAppArtifactUpload: (input: NimiElectronLocalAppArtifactUploadBindingInput) => Promise<NativeLocalAppOutcome>;
  readonly localAppVoiceAssetsList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVoiceAssetsDelete: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCoreList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCoreCreate: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCreationEligibilityGet: () => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCoreGet: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCoreReplace: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCharacterList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCharacterGet: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCharacterCreate: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldCharacterReplace: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldEntityList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldEntityGet: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldEntityCreate: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldRelationshipList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmWorldRelationshipGet: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmPersonaCharacterListOwned: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmPersonaCharacterGetOwned: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmPersonaCharacterCreate: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmPersonaCharacterReplace: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmPersonaCharacterDelete: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmChatList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppCharacterSourceList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppCharacterSourceConnect: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppPersonaMediaStore: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppPersonaMediaInspect: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppPersonaMediaAccess: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppPersonaReadiness: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentIntroductionGet: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentReferenceList: () => Promise<NativeLocalAppOutcome>;
  readonly localAppStorageReadJson: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppStorageWriteJson: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppStorageRemoveJson: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetStat: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetWriteOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetWriteChunk: (input: { readonly streamId: string; readonly bodyChunk: Buffer }) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetWriteCommit: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetWriteAbort: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetReadOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetReadNext: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppBytesOutcome>;
  readonly localAppAssetReadClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetRemove: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetMove: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetReveal: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAssetAdopt: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkReferenceList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkStart: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkGet: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkStatus: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkToolCallsList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkToolResultSubmit: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkCancel: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentWorkSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationListCatalog: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationListConnections: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationInvoke: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationGetCall: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationListCalls: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationCancelCall: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationRegisterProvider: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationUnregisterProvider: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationPollProvider: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationCompleteProvider: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationGetManagement: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationPutConnection: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationRemoveConnection: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationSetPermission: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationStartConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationGetConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationSubmitConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppIntegrationCancelConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationSendTurn: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationAttachmentUpload: (input: NimiElectronLocalAppConversationAttachmentUploadBindingInput) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationArtifactRead: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationVoiceTranscribe: (input: NimiElectronLocalAppConversationVoiceTranscriptionBindingInput) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationVoiceTranscribeCancel: (input: NimiElectronLocalAppConversationVoiceTranscriptionCancelBindingInput) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationVoiceRender: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationInterruptTurn: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationMessageRead: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppDisplayRequest: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppDisplayReceive: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppEmbodimentSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppEmbodimentSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppActivityPut: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppActivityList: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppActivitySubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppActivityMarkRead: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppActivityOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppActivityOpenRequestsSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppActivityOpenRequestComplete: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmRealtimeOpen: () => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmRealtimeSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmRealtimeAck: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmRealtimeSubscriptionClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealmRealtimeChannelClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiRealtimeOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVisualSessionOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVisualSessionAppend: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVisualSessionInterrupt: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVisualSessionWaitForEnd: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVisualSessionClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVideoSessionOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVideoSessionSubmit: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVideoSessionRead: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppVideoSessionClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiRealtimeAppendInput: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiRealtimeSubmitOwnerControl: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiRealtimeSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiRealtimeInterruptOutput: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAiRealtimeClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentRealtimeOpen: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentRealtimeAppendInput: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentRealtimeSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentRealtimeStatus: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentRealtimeInterruptOutput: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentRealtimeClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealtimeStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppRealtimeStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppSharedAgentAIConfigGet: () => Promise<NativeLocalAppOutcome>;
  readonly localAppSharedAgentAIConfigOverwrite: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppSharedAgentAIConfigLocalOptions: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentManagerSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentLifeSpaceSnapshot: () => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentLifeSpaceUpdate: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentAutonomySnapshot: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentUpdateAutonomy: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppConversationFollowUpCancel: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentUpdateConversationContext: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentPresentationSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentPresentationReadAsset: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentCommitPresentation: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentMemoryInspect: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentMemoryCorrect: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentMemoryForget: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentMemorySwitch: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentMemoryDelete: (input: NimiElectronLocalAppRecord) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentSessionUnary: (input: {
    readonly methodId: string;
    readonly requestBytes: Buffer;
    readonly timeoutMs?: number;
  }) => Promise<NativeLocalAppBytesOutcome>;
  readonly localAppAgentSessionStreamOpen: (input: {
    readonly methodId: string;
    readonly requestBytes: Buffer;
    readonly timeoutMs?: number;
  }) => Promise<NativeLocalAppOutcome>;
  readonly localAppAgentSessionStreamNext: (input: {
    readonly streamId: string;
  }) => Promise<NativeLocalAppBytesOutcome>;
  readonly localAppAgentSessionStreamClose: (input: {
    readonly streamId: string;
  }) => Promise<NativeLocalAppOutcome>;
};

export type NimiElectronLocalAppHost = {
  readonly sessionStatus: () => Promise<NimiElectronLocalAppRecord>;
  readonly renewTechnicalSession: () => Promise<NimiElectronLocalAppRecord>;
  readonly aiConfigGet: (query?: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiConfigOverwrite: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiConfigLocalOptions: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiConfigSeedFromAccountDefault: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiConfigDeleteSlot: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly textTurnSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly textTurnStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly textTurnStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly scenarioExecute: (
    input: NimiElectronLocalAppRecord,
    options?: NimiElectronLocalAppCallOptions,
  ) => Promise<NimiElectronLocalAppRecord>;
  readonly scenarioJobSubmit: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly scenarioJobGet: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly scenarioJobSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly scenarioJobStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly scenarioJobStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly scenarioJobCancel: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly artifactRead: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly artifactUploadStream: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly artifactUpload: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly voiceAssetsList: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly voiceAssetsDelete: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldCoreList: (input: NimiElectronLocalAppRecord) => Promise<readonly NimiElectronLocalAppRecord[]>;
  readonly realmWorldCoreCreate: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldCreationEligibilityGet: () => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldCoreGet: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldCoreReplace: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldCharacterList: (input: NimiElectronLocalAppRecord) => Promise<readonly NimiElectronLocalAppRecord[]>;
  readonly realmWorldCharacterGet: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldCharacterCreate: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldCharacterReplace: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldEntityList: (input: NimiElectronLocalAppRecord) => Promise<readonly NimiElectronLocalAppRecord[]>;
  readonly realmWorldEntityGet: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldEntityCreate: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmWorldRelationshipList: (input: NimiElectronLocalAppRecord) => Promise<readonly NimiElectronLocalAppRecord[]>;
  readonly realmWorldRelationshipGet: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmPersonaCharacterListOwned: (input: NimiElectronLocalAppRecord) => Promise<readonly NimiElectronLocalAppRecord[]>;
  readonly realmPersonaCharacterGetOwned: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmPersonaCharacterCreate: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmPersonaCharacterReplace: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmPersonaCharacterDelete: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmChatList: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly characterSourceList: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly characterSourceConnect: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly personaMediaStore: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly personaMediaInspect: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly personaMediaAccess: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly personaReadiness: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentIntroductionGet: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentReferenceList: () => Promise<readonly NimiElectronLocalAppRecord[]>;
  readonly storageReadJson: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly storageWriteJson: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly storageRemoveJson: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetStat: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetList: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetWriteOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetWriteChunk: (input: Readonly<Record<string, unknown>>) => Promise<NimiElectronLocalAppRecord>;
  readonly assetWriteCommit: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetWriteAbort: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetReadOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetReadNext: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppAssetReadNext>;
  readonly assetReadClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetRemove: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetMove: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetReveal: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly assetAdopt: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkReferenceList: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkStart: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkGet: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkStatus: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkToolCallsList: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkToolResultSubmit: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkCancel: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentWorkSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationListCatalog: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationListConnections: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationInvoke: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationGetCall: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationListCalls: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationCancelCall: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationRegisterProvider: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationUnregisterProvider: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationPollProvider: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationCompleteProvider: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationGetManagement: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationPutConnection: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationRemoveConnection: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationSetPermission: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationStartConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationGetConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationSubmitConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly integrationCancelConnectionSetup: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationSendTurn: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationAttachmentUpload: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationArtifactRead: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationVoiceTranscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationVoiceRender: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationInterruptTurn: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationMessageRead: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly displayRequest: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly displayReceive: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly embodimentSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly embodimentSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityPut: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityList: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activitySubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityMarkRead: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityOpenDeliveriesSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityOpenDeliveryComplete: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly activityStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmRealtimeOpen: () => Promise<NimiElectronLocalAppRecord>;
  readonly realmRealtimeSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmRealtimeAck: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmRealtimeSubscriptionClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realmRealtimeChannelClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiRealtimeOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly visualSessionOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly visualSessionAppend: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly visualSessionInterrupt: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly visualSessionWaitForEnd: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly visualSessionClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly videoSessionOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly videoSessionSubmit: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly videoSessionRead: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly videoSessionClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiRealtimeAppendInput: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiRealtimeSubmitOwnerControl: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiRealtimeSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentRealtimeOpen: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentRealtimeAppendInput: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentRealtimeSubscribe: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentRealtimeStatus: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentRealtimeInterruptOutput: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentRealtimeClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiRealtimeInterruptOutput: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly aiRealtimeClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realtimeStreamNext: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly realtimeStreamClose: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly sharedAgentAIConfigGet: () => Promise<NimiElectronLocalAppRecord>;
  readonly sharedAgentAIConfigOverwrite: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly sharedAgentAIConfigLocalOptions: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentManagerSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentLifeSpaceSnapshot: () => Promise<NimiElectronLocalAppRecord>;
  readonly agentLifeSpaceUpdate: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentAutonomySnapshot: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentUpdateAutonomy: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly conversationFollowUpCancel: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentUpdateConversationContext: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentPresentationSnapshot: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentPresentationReadAsset: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentCommitPresentation: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentMemoryInspect: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentMemoryCorrect: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentMemoryForget: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentMemorySwitch: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentMemoryDelete: (input: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>;
  readonly agentSessionUnary: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => Promise<Uint8Array>;
  readonly agentSessionStreamOpen: (input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }) => Promise<{ readonly streamId: string }>;
  readonly agentSessionStreamNext: (input: {
    readonly streamId: string;
  }) => Promise<{ readonly completed: true } | { readonly completed: false; readonly chunk: Uint8Array }>;
  readonly agentSessionStreamClose: (input: {
    readonly streamId: string;
  }) => Promise<{ readonly closed: boolean }>;
};

const hostTunnelTransports = new WeakMap<NimiElectronLocalAppHost, () => NimiLocalAppTunnelTransport>();

export function createNimiElectronLocalAppHostTunnelTransport(
  host: NimiElectronLocalAppHost,
): NimiLocalAppTunnelTransport | undefined {
  return hostTunnelTransports.get(host)?.();
}

export type NimiElectronLocalAppMaintenanceFailure = {
  readonly reasonCode: string;
  readonly retryable: boolean;
};

const LOCAL_APP_SESSION_ROTATION_INTERVAL_MS = 5 * 60 * 1_000;
const sessionReadyObservers = new WeakMap<NimiElectronLocalAppHost, Set<() => void>>();

function notifySessionReady(host: NimiElectronLocalAppHost): void {
  for (const notify of sessionReadyObservers.get(host) ?? []) notify();
}

const LOCAL_APP_SESSION_REBIND_TIMEOUT_MS = 2_000;
const LOCAL_APP_SESSION_INVALID_REASONS: ReadonlySet<string> = new Set([
  // Native gates these scopes until Kit explicitly rebinds after invalidation.
  'runtime-service-unavailable',
  'runtime-service-untrusted',
  'runtime-service-error-unclassified',
  'runtime-unauthenticated',
  'process-replaced',
  'account-changed',
  'runtime-restarted',
  'revoked',
  'project-changed',
  'local-app-snapshot-unavailable',
]);
// Only this technical readiness probe can complete across rebind. A business
// read belongs to its originating scope just like a mutation: its old promise
// must never receive data from another account or execution scope.
const LOCAL_APP_BINDING_RETRY_SAFE_METHODS: ReadonlySet<string> = new Set(['localAppSessionStatus']);
// These only release Host-owned native receivers/cancellation handles. They
// never open a session or send a protected business request to the Runtime.
const LOCAL_APP_NATIVE_CLEANUP_METHODS: ReadonlySet<string> = new Set([
  'localAppScenarioExecuteCancel', 'localAppScenarioExecuteRelease',
  'localAppAssetWriteAbort', 'localAppAssetReadClose',
  'localAppTextTurnStreamClose', 'localAppScenarioJobStreamClose',
  'localAppConversationVoiceTranscribeCancel', 'localAppConversationStreamClose',
  'localAppRealtimeStreamClose', 'localAppAgentSessionStreamClose',
]);

export class NimiElectronLocalAppHostError extends Error {
  readonly reasonCode: string;
  readonly retryable: boolean;
  readonly reasonMetadata: Readonly<Record<string, string>>;
  readonly diagnostic?: NimiExecutionDiagnostic;

  constructor(
    reasonCode: string,
    retryable: boolean,
    reasonMetadata: Readonly<Record<string, string>> = {},
    diagnostic?: NimiExecutionDiagnostic,
    readonly runtimeReasonCode?: string,
  ) {
    super(reasonCode);
    this.name = 'NimiElectronLocalAppHostError';
    this.reasonCode = reasonCode;
    this.retryable = retryable;
    this.reasonMetadata = Object.freeze({ ...reasonMetadata });
    this.diagnostic = diagnostic;
  }
}

function nativeAppHostError(outcome: Extract<NativeLocalAppOutcome, { status: 'error' }>): NimiElectronLocalAppHostError {
  const { reasonCode, runtimeReasonCode, retryable } = outcome;
  if (!ADMITTED_REASON_CODES.has(reasonCode) || typeof retryable !== 'boolean'
    || (runtimeReasonCode !== undefined && !isRuntimeFailureReason(runtimeReasonCode))) {
    throw untrustedRuntimeError();
  }
  return new NimiElectronLocalAppHostError(
    reasonCode,
    retryable,
    validateReasonMetadata(outcome.reasonMetadata, reasonCode),
    validateExecutionDiagnostic(outcome.diagnostic),
    runtimeReasonCode,
  );
}

function withBoundedSessionRebind(
  binding: NimiElectronProtectedLocalBinding,
  onSessionChange: (cause: NimiElectronLocalAppMaintenanceFailure) => void,
  onSessionReady: () => void,
  lifetime: AbortSignal | undefined,
): NimiElectronProtectedLocalBinding {
  let rebindInFlight: Promise<NativeLocalAppOutcome> | undefined;
  let generation = 0;
  let invalidated = false;
  let observation: ReturnType<NimiElectronProtectedLocalBinding['localAppObserveSessionEnd']> | undefined;
  const stopObserving = () => {
    const old = observation;
    observation = undefined;
    old?.close();
  };
  lifetime?.addEventListener('abort', stopObserving, { once: true });
  const retire = (cause: NimiElectronLocalAppMaintenanceFailure) => {
    if (invalidated) return;
    invalidated = true;
    generation++;
    stopObserving();
    onSessionChange(cause);
  };
  const observe = () => {
    if (!lifetime || lifetime.aborted || observation || invalidated) return;
    const current = binding.localAppObserveSessionEnd();
    observation = current;
    const ended = (cause: NimiElectronLocalAppMaintenanceFailure) => {
      if (observation === current) retire(cause);
    };
    // The passive wait is outside the native work that a rebind must drain.
    // It never opens another scope or resubmits the old App's business work.
    void current.wait().then(outcome => ended(outcome.status === 'error' && typeof outcome.reasonCode === 'string'
      ? { reasonCode: outcome.reasonCode, retryable: outcome.retryable === true }
      : { reasonCode: 'revoked', retryable: false }),
    () => ended({ reasonCode: 'runtime-service-untrusted', retryable: false }));
  };
  const nativeInFlight = new Set<Promise<NativeLocalAppOutcome>>();
  const invokeNative = async (operation: () => Promise<NativeLocalAppOutcome>) => {
    const pending = Promise.resolve(operation());
    nativeInFlight.add(pending);
    try { return await pending; }
    finally { nativeInFlight.delete(pending); }
  };
  const stale = (): NativeLocalAppOutcome => ({ status: 'error', reasonCode: 'runtime-unauthenticated', retryable: false });
  const renew = (cause = { reasonCode: 'runtime-unauthenticated', retryable: false }): Promise<NativeLocalAppOutcome> => {
    if (!rebindInFlight) {
      let resolve!: (outcome: NativeLocalAppOutcome) => void;
      let reject!: (error: unknown) => void;
      const pending = new Promise<NativeLocalAppOutcome>((accept, fail) => { resolve = accept; reject = fail; });
      rebindInFlight = pending.then((outcome) => {
        if (isReadySessionOutcome(outcome)) { invalidated = false; observe(); }
        return outcome;
      }).finally(() => { rebindInFlight = undefined; });
      // Dispose old App state synchronously, before installing another scope.
      // Install the gate first: cleanup may itself close protected resources.
      try {
        retire(cause);
        void boundedSessionRebind(binding, [...nativeInFlight]).then(resolve, reject);
      }
      catch (error) { reject(error); }
    }
    return rebindInFlight;
  };
  return new Proxy(binding, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (
        typeof property !== 'string'
        || typeof value !== 'function'
        || property === 'localAppSessionRebind'
        || LOCAL_APP_NATIVE_CLEANUP_METHODS.has(property)
        || !LOCAL_APP_BINDING_METHODS.includes(property as typeof LOCAL_APP_BINDING_METHODS[number])
      ) {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async (...args: unknown[]): Promise<NativeLocalAppOutcome> => {
        const expected = generation;
        if (rebindInFlight || invalidated) {
          if (property !== 'localAppSessionStatus') return stale();
          const ready = await (rebindInFlight ?? renew());
          if (expected !== generation) return stale();
          if (!isReadySessionOutcome(ready)) return ready.status === 'error' ? ready : untrustedNativeOutcome();
        }
        const first = await invokeNative(() => Reflect.apply(value, target, args) as Promise<NativeLocalAppOutcome>);
        // A late response from the old scope cannot start a second rebind or
        // become a successful response in the newly loaded renderer.
        if (expected !== generation) return stale();
        if (!isSessionInvalidOutcome(first)) {
          if ((property === 'localAppSessionStatus' || property === 'localAppSessionRenew') && isReadySessionOutcome(first)) observe();
          return first;
        }
        console.warn('[nimi-shell] local App session invalidated', {
          method: property, reasonCode: first.reasonCode, retryable: first.retryable,
        });
        // Old App-owned work must stop even when the subsequent rebind fails.
        const rebound = await renew({ reasonCode: first.reasonCode, retryable: first.retryable });
        if (isReadySessionOutcome(rebound)) onSessionReady();
        if (!LOCAL_APP_BINDING_RETRY_SAFE_METHODS.has(property)) return first;
        if (!isReadySessionOutcome(rebound)) {
          return rebound.status === 'error' ? rebound : untrustedNativeOutcome();
        }
        const reboundGeneration = generation;
        const retried = await invokeNative(() => Reflect.apply(value, target, args) as Promise<NativeLocalAppOutcome>);
        return reboundGeneration === generation ? retried : stale();
      };
    },
  });
}

async function boundedSessionRebind(
  binding: NimiElectronProtectedLocalBinding,
  nativeInFlight: readonly Promise<NativeLocalAppOutcome>[],
): Promise<NativeLocalAppOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const unavailable = (): NativeLocalAppOutcome => ({ status: 'error', reasonCode: 'runtime-service-unavailable', retryable: true });
  try {
    return await Promise.race([
      (async () => {
        // Native async work may not have polled or read the session cache yet.
        // Its real promise must settle before that cache may point at B.
        await Promise.allSettled(nativeInFlight);
        if (expired) return unavailable();
        return binding.localAppSessionRebind().catch(() => untrustedNativeOutcome());
      })(),
      new Promise<NativeLocalAppOutcome>((resolve) => {
        timer = setTimeout(() => { expired = true; resolve(unavailable()); }, LOCAL_APP_SESSION_REBIND_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isSessionInvalidOutcome(outcome: NativeLocalAppOutcome): outcome is Extract<NativeLocalAppOutcome, { status: 'error' }> {
  return outcome?.status === 'error' && LOCAL_APP_SESSION_INVALID_REASONS.has(outcome.reasonCode);
}

function isReadySessionOutcome(outcome: NativeLocalAppOutcome): boolean {
  if (outcome?.status !== 'ok' || !isPlainRecord(outcome.value)) return false;
  if (!hasExactKeys(outcome.value, ['state', 'reasonCode', 'retryable', 'currentUser', 'features'])
    || !isPlainRecord(outcome.value.features)
    || !hasExactKeys(outcome.value.features, ['modelSettings', 'localAgents', 'agentManagement'])
    || Object.values(outcome.value.features).some((field) => typeof field !== 'boolean')
    || outcome.value.state !== 'ready'
    || outcome.value.reasonCode !== 'action-executed'
    || outcome.value.retryable !== false
    || !isPlainRecord(outcome.value.currentUser)
    || !hasExactKeys(outcome.value.currentUser, ['state', 'value', 'reasonCode', 'retryable'])) return false;
  const currentUser = outcome.value.currentUser;
  if (currentUser.state === 'unavailable') {
    return currentUser.value === null
      && currentUser.reasonCode === 'current-user-display-unavailable'
      && currentUser.retryable === true;
  }
  return currentUser.state === 'ready'
    && isPlainRecord(currentUser.value)
    && hasExactKeys(currentUser.value, ['handle', 'displayName', 'avatarUrl'])
    && currentUser.reasonCode === 'action-executed'
    && currentUser.retryable === false;
}

function untrustedNativeOutcome(): NativeLocalAppOutcome {
  return { status: 'error', reasonCode: 'runtime-service-untrusted', retryable: false };
}

export type NimiElectronAppActivityLaunch = (openRequestId: string) => Promise<NimiElectronAppActivitySourceLaunchResult>;

const defaultAppActivityLaunch: NimiElectronAppActivityLaunch = (openRequestId) => (
  requestElectronAppActivitySourceLaunch({ openRequestId })
);

// Only a confirmed, pending display request can start another App. A launch
// receipt says nothing about display readiness, which remains Runtime-owned.
// When the cold launch fails, inspect live request state before cancelling:
// if the receiver already polled and claimed the request, return the claimed
// state so the caller continues observing; only cancel if still pending.
export async function launchConfirmedDisplay(
  request: NimiElectronLocalAppRecord,
  send: (record: NimiElectronLocalAppRecord) => Promise<NimiElectronLocalAppRecord>,
  launch: NimiElectronAppActivityLaunch | undefined,
): Promise<NimiElectronLocalAppRecord> {
  const result = await send(request);
  if (result.needsLaunch === true) {
    const id = result.requestId;
    if (request.action !== 'confirm' || result.state !== 'pending' || id !== request.requestId
      || typeof id !== 'string' || !/^dpr_[A-Za-z0-9_-]{32}$/u.test(id)) throw untrustedRuntimeError();
    let outcome: NimiElectronAppActivitySourceLaunchResult | undefined;
    try {
      outcome = await launch?.(id);
    } catch {
      outcome = undefined;
    }
    if (outcome?.status === 'unavailable' && outcome.reason === 'source-unavailable') {
      // Atomically withdraw only if still pending; if the receiver already polled
      // and claimed the handoff, continue observing instead of cancelling it.
      const resolved = await send({ ...request, action: 'cancel-pending' });
      if (resolved.requestId !== id || typeof resolved.state !== 'string') throw untrustedRuntimeError();
      if (['prepare', 'active', 'visible', 'visible-awaiting-release'].includes(resolved.state)) {
        return { ...resolved, needsLaunch: false };
      }
      if (resolved.state !== 'cancelled') throw untrustedRuntimeError();
      throw new NimiElectronLocalAppHostError('local-app-owner-unavailable', false);
    }
    if (outcome?.status !== 'requested') {
      if (typeof request.agentHandle === 'string' && request.agentHandle) {
        const resolved = await send({
          agentHandle: request.agentHandle,
          action: 'cancel-pending',
          requestId: id,
          receiverRef: '',
          conversationAnchorId: '',
        }).catch(() => undefined);
        if (
          resolved
          && resolved.requestId === id
          && typeof resolved.state === 'string'
          && ['prepare', 'active', 'visible', 'visible-awaiting-release'].includes(resolved.state)
        ) {
          return { ...resolved, needsLaunch: false };
        }
      }
      throw new NimiElectronLocalAppHostError('runtime-service-unavailable', false);
    }
  }
  return result;
}

// Converts an ISO-8601 instant from the renderer carrier into the native
// Timestamp input pair.
function nativeTimestamp(value: unknown): { readonly seconds: string; readonly nanos: number } {
  const millis = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(millis)) throw new NimiElectronLocalAppHostError('invalid-payload', false);
  const seconds = Math.floor(millis / 1000);
  return { seconds: String(seconds), nanos: (millis - seconds * 1000) * 1_000_000 };
}

// Native optional fields are omitted rather than carried as null.
function presentNativeFields(
  fields: Readonly<Record<string, NimiElectronLocalAppJson | undefined>>,
): NimiElectronLocalAppRecord {
  const present: Record<string, NimiElectronLocalAppJson> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) present[name] = value;
  }
  return present;
}

class ElectronLocalAppHost implements NimiElectronLocalAppHost {
  private readonly binding: NimiElectronProtectedLocalBinding;
  private readonly onSessionReady: () => void;
  private readonly textTurnStreams = new Map<string, { sequence: bigint }>();
  // Outstanding synchronous Scenario calls by Host-generated native identity.
  private readonly scenarioExecutions = new Map<string, (error: NimiElectronLocalAppHostError) => void>();

  constructor(
    binding: NimiElectronProtectedLocalBinding,
    onSessionChange: (cause: NimiElectronLocalAppMaintenanceFailure) => void = () => undefined,
    onSessionReady: () => void = () => undefined,
    private readonly activityLaunch: NimiElectronAppActivityLaunch = defaultAppActivityLaunch,
    lifetime?: AbortSignal,
  ) {
    this.onSessionReady = () => { notifySessionReady(this); onSessionReady(); };
    this.binding = withBoundedSessionRebind(binding, (cause) => {
      // Session invalidation cancels every outstanding call with the typed
      // invalidation reason before App-owned work is torn down.
      for (const cancel of [...this.scenarioExecutions.values()]) {
        cancel(new NimiElectronLocalAppHostError(cause.reasonCode, cause.retryable));
      }
      onSessionChange(cause);
    }, this.onSessionReady, lifetime);
  }

  async sessionStatus(): Promise<NimiElectronLocalAppRecord> {
    const status = await invokeRecord(() => this.binding.localAppSessionStatus());
    if (status.state === 'ready') this.onSessionReady();
    return status;
  }

  async renewTechnicalSession(): Promise<NimiElectronLocalAppRecord> {
    // @nimi-authority: rule.nimi.runtime.protected-session.r016
    // Runtime only renews a live session after revalidating the same context.
    // A successful renewal preserves resources and App-owned work.
    const status = await invokeRecord(() => this.binding.localAppSessionRenew());
    if (status.state === 'ready') this.onSessionReady();
    return status;
  }

  aiConfigGet(query?: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokePortableAppAIConfig(() => this.binding.localAppAIConfigGet(query));
  }

  aiConfigOverwrite(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokePortableAppAIConfig(() => this.binding.localAppAIConfigOverwrite(input));
  }

  aiConfigLocalOptions(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokePortableAppAIConfig(() => this.binding.localAppAIConfigLocalOptions(input));
  }

  aiConfigSeedFromAccountDefault(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokePortableAppAIConfig(() => this.binding.localAppAiConfigSeedFromAccountDefault(input));
  }

  aiConfigDeleteSlot(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokePortableAppAIConfig(() => this.binding.localAppAiConfigDeleteSlot(input));
  }

  async textTurnSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    let turn: NimiElectronLocalAppRecord;
    try {
      turn = validateNimiLocalAppTextInput(input) as unknown as NimiElectronLocalAppRecord;
    } catch {
      throw new NimiElectronLocalAppHostError('invalid-payload', false);
    }
    const opened = await invokeExactTextRecord(() => this.binding.localAppTextTurnSubscribe(turn), ['streamId']);
    this.textTurnStreams.set(String(opened.streamId), { sequence: 0n });
    return opened;
  }

  async textTurnStreamNext(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const streamId = String(input.streamId);
    const state = this.textTurnStreams.get(streamId);
    if (!state) throw untrustedRuntimeError();
    const next = await invokeScenarioStreamNext(
      () => this.binding.localAppTextTurnStreamNext(input),
      validateTextTurnEvent,
    );
    if (next.completed === true) {
      this.textTurnStreams.delete(streamId);
      return next;
    }
    const event = next.event;
    if (!isPlainRecord(event) || typeof event.sequence !== 'string') throw untrustedRuntimeError();
    const sequence = BigInt(event.sequence);
    if (sequence !== state.sequence + 1n) throw untrustedRuntimeError();
    state.sequence = sequence;
    // @nimi-authority: rule.nimi.runtime.ai-provider.local-app-text-behaviors
    // The native carrier enforces the total on the original protobuf. Parsed
    // tool arguments cannot reproduce its byte size from their JSON spelling.
    return next;
  }

  async textTurnStreamClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    this.textTurnStreams.delete(String(input.streamId));
    return invokeConversationStreamClose(() => this.binding.localAppTextTurnStreamClose(input));
  }

  // @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
  scenarioExecute(
    input: NimiElectronLocalAppRecord,
    options: NimiElectronLocalAppCallOptions = {},
  ): Promise<NimiElectronLocalAppRecord> {
    let parsed: ReturnType<typeof scenarioExecuteInput>;
    try {
      parsed = scenarioExecuteInput(input);
    } catch (error) {
      return Promise.reject(error);
    }
    const { spec, timeoutMs, selection, routePolicy, decide } = parsed;
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(scenarioExecuteCanceledError());
    const requestId = createScenarioExecuteRequestId();
    return new Promise<NimiElectronLocalAppRecord>((resolve, reject) => {
      let settled = false;
      let cancellation: Promise<unknown> | undefined;
      const settle = (complete: () => void) => {
        if (settled) return;
        settled = true;
        complete();
      };
      // An abort or session invalidation settles the caller at once and drops
      // the pending native Runtime call; its late result is never projected.
      const cancel = (error: NimiElectronLocalAppHostError) => {
        if (settled) return;
        cancellation ??= this.binding.localAppScenarioExecuteCancel({ requestId }).catch(() => undefined);
        settle(() => reject(error));
      };
      const onAbort = () => cancel(scenarioExecuteCanceledError());
      this.scenarioExecutions.set(requestId, cancel);
      signal?.addEventListener('abort', onAbort, { once: true });
      const native = (async () => this.binding.localAppScenarioExecute({
        spec,
        requestId,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(selection !== undefined ? { selection } : {}),
        ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
      }))();
      // The native registration is released exactly once after its call settles.
      void native.then(() => undefined, () => undefined).then(async () => {
        signal?.removeEventListener('abort', onAbort);
        this.scenarioExecutions.delete(requestId);
        await cancellation;
        await this.binding.localAppScenarioExecuteRelease({ requestId }).catch(() => undefined);
      });
      invokeScenarioExecute(() => native, decide).then(
        (value) => settle(() => resolve(value)),
        (error: unknown) => settle(() => reject(error)),
      );
    });
  }

  scenarioJobSubmit(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeScenarioJobSubmit(() => this.binding.localAppScenarioJobSubmit(input));
  }

  scenarioJobGet(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeScenarioJobGet(() => this.binding.localAppScenarioJobGet(input));
  }

  scenarioJobSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppScenarioJobSubscribe(input), ['streamId']);
  }

  scenarioJobStreamNext(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeScenarioStreamNext(() => this.binding.localAppScenarioJobStreamNext(input), validateScenarioJobEvent);
  }

  scenarioJobStreamClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationStreamClose(() => this.binding.localAppScenarioJobStreamClose(input));
  }

  scenarioJobCancel(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeScenarioJobEnvelope(() => this.binding.localAppScenarioJobCancel(input));
  }

  artifactRead(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeArtifactRead(() => this.binding.localAppArtifactRead(input));
  }

  artifactUploadStream(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    if (input.action === 'open' && typeof input.mimeType === 'string') {
      const mimeType = input.mimeType;
      return invokeExactTextRecord(() => this.binding.localAppArtifactStreamOpen(mimeType), ['streamId']);
    }
    const streamId = input.streamId;
    if (typeof streamId !== 'string') throw untrustedRuntimeError();
    switch (input.action) {
      case 'chunk': return this.assetWriteChunk(input);
      case 'commit': return invokeRecord(() => this.binding.localAppAssetWriteCommit({ streamId }));
      case 'abort': return this.assetWriteAbort({ streamId });
      default: throw untrustedRuntimeError();
    }
  }

  artifactUpload(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    let prepared: NimiLocalAppArtifactUploadShellInput;
    try { prepared = validateNimiLocalAppArtifactUploadShellInput(input); }
    catch { throw untrustedRuntimeError(); }
    return invokeArtifactUpload(
      () => this.binding.localAppArtifactUpload({ mimeType: prepared.mimeType,
        ...(prepared.bytes ? { bytes: nativeByteBuffer(prepared.bytes) } : {}),
        ...(prepared.source ? { source: prepared.source } : {}),
        ...(prepared.audioPreparation ? { audioPreparation: prepared.audioPreparation } : {}) }),
      prepared,
    );
  }

  async voiceAssetsDelete(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const value = await invoke(() => this.binding.localAppVoiceAssetsDelete(input));
    if (!isPlainRecord(value) || !hasExactKeys(value, ['deleted']) || value.deleted !== true) throw untrustedRuntimeError();
    return Object.freeze({ deleted: true });
  }

  voiceAssetsList(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeVoiceAssetsList(() => this.binding.localAppVoiceAssetsList(input));
  }

  realmWorldCoreList(input: NimiElectronLocalAppRecord): Promise<readonly NimiElectronLocalAppRecord[]> {
    return invokeWorldCoreList(() => this.binding.localAppRealmWorldCoreList(input));
  }

  realmWorldCoreCreate(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCore(() => this.binding.localAppRealmWorldCoreCreate({ body: input }));
  }

  realmWorldCreationEligibilityGet(): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppRealmWorldCreationEligibilityGet());
  }

  realmWorldCoreGet(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldCoreGet(input));
  }

  realmWorldCoreReplace(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldCoreReplace(input));
  }

  realmWorldCharacterList(input: NimiElectronLocalAppRecord): Promise<readonly NimiElectronLocalAppRecord[]> {
    return invokeWorldCreatorList(() => this.binding.localAppRealmWorldCharacterList(input));
  }

  realmWorldCharacterGet(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldCharacterGet(input));
  }

  realmWorldCharacterCreate(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldCharacterCreate(input));
  }

  realmWorldCharacterReplace(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldCharacterReplace(input));
  }

  realmWorldEntityList(input: NimiElectronLocalAppRecord): Promise<readonly NimiElectronLocalAppRecord[]> {
    return invokeWorldCreatorList(() => this.binding.localAppRealmWorldEntityList(input));
  }

  realmWorldEntityGet(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldEntityGet(input));
  }

  realmWorldEntityCreate(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldEntityCreate(input));
  }

  realmWorldRelationshipList(input: NimiElectronLocalAppRecord): Promise<readonly NimiElectronLocalAppRecord[]> {
    return invokeWorldCreatorList(() => this.binding.localAppRealmWorldRelationshipList(input));
  }

  realmWorldRelationshipGet(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeWorldCreatorRecord(() => this.binding.localAppRealmWorldRelationshipGet(input));
  }

  realmPersonaCharacterListOwned(input: NimiElectronLocalAppRecord): Promise<readonly NimiElectronLocalAppRecord[]> {
    validatePersonaCharacterListInput(input);
    return invokePersonaCharacterList(() => this.binding.localAppRealmPersonaCharacterListOwned(input));
  }

  realmPersonaCharacterGetOwned(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    if (!hasExactKeys(input, ['personaCharacterId'])) throw untrustedRuntimeError();
    exactText(input.personaCharacterId);
    return invokePersonaCharacter(() => this.binding.localAppRealmPersonaCharacterGetOwned(input));
  }

  realmPersonaCharacterCreate(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    validatePersonaCharacterWriteInput(input, false);
    return invokePersonaCharacter(() => this.binding.localAppRealmPersonaCharacterCreate({ body: input }));
  }

  realmPersonaCharacterReplace(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const personaCharacterId = exactText(input.personaCharacterId);
    const body = input.body;
    if (!isPlainRecord(body)) throw untrustedRuntimeError();
    validatePersonaCharacterWriteInput({ personaCharacterId, ...body }, true);
    return invokePersonaCharacter(() => this.binding.localAppRealmPersonaCharacterReplace({ personaCharacterId, body }));
  }

  realmPersonaCharacterDelete(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    if (!hasExactKeys(input, ['personaCharacterId'])) throw untrustedRuntimeError();
    const personaCharacterId = exactText(input.personaCharacterId);
    return invokePersonaCharacterDelete(
      () => this.binding.localAppRealmPersonaCharacterDelete({ personaCharacterId }),
      personaCharacterId,
    );
  }

  characterSourceList(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppCharacterSourceList(input)); }

  characterSourceConnect(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppCharacterSourceConnect(input)); }
  personaMediaStore(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppPersonaMediaStore(input)); }
  personaMediaInspect(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppPersonaMediaInspect(input)); }
  personaMediaAccess(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppPersonaMediaAccess(input)); }
  personaReadiness(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppPersonaReadiness(input)); }

  agentIntroductionGet(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    if (!hasExactKeys(input, ['agentHandle'])) throw untrustedRuntimeError();
    exactText(input.agentHandle);
    return invokeRecord(() => this.binding.localAppAgentIntroductionGet(input));
  }

  agentReferenceList(): Promise<readonly NimiElectronLocalAppRecord[]> {
    return invokeAgentReferenceList(() => this.binding.localAppAgentReferenceList());
  }

  storageReadJson(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeStorageDocument(() => this.binding.localAppStorageReadJson(input));
  }

  storageWriteJson(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeStorageDocument(() => this.binding.localAppStorageWriteJson(input));
  }

  storageRemoveJson(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeStorageRemove(() => this.binding.localAppStorageRemoveJson(input));
  }

  assetStat(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeAssetRecord(() => this.binding.localAppAssetStat(input));
  }

  assetList(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeAssetList(() => this.binding.localAppAssetList(input));
  }

  assetWriteOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppAssetWriteOpen(input), ['streamId']);
  }

  assetWriteChunk(input: Readonly<Record<string, unknown>>): Promise<NimiElectronLocalAppRecord> {
    if (typeof input.streamId !== 'string' || !(input.bodyChunk instanceof Uint8Array)
      || input.bodyChunk.byteLength === 0 || input.bodyChunk.byteLength > 1024 * 1024) throw untrustedRuntimeError();
    const bodyChunk = input.bodyChunk;
    return invokeExactBooleanRecord(
      () => this.binding.localAppAssetWriteChunk({ streamId: input.streamId as string, bodyChunk: Buffer.from(bodyChunk) }),
      'accepted',
    );
  }

  assetWriteCommit(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeAssetRecord(() => this.binding.localAppAssetWriteCommit(input));
  }

  assetWriteAbort(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactBooleanRecord(() => this.binding.localAppAssetWriteAbort(input), 'closed');
  }

  assetReadOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeAssetReadOpen(() => this.binding.localAppAssetReadOpen(input));
  }

  assetReadNext(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppAssetReadNext> {
    return invokeAssetReadNext(() => this.binding.localAppAssetReadNext(input));
  }

  assetReadClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactBooleanRecord(() => this.binding.localAppAssetReadClose(input), 'closed');
  }

  assetRemove(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactBooleanRecord(() => this.binding.localAppAssetRemove(input), 'removed');
  }

  assetMove(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeAssetRecord(() => this.binding.localAppAssetMove(input));
  }

  assetReveal(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactBooleanRecord(() => this.binding.localAppAssetReveal(input), 'revealed');
  }

  assetAdopt(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeAssetRecord(() => this.binding.localAppAssetAdopt(input));
  }

  agentWorkReferenceList(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkReferenceList(input)); }
  agentWorkStart(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkStart(input)); }
  agentWorkGet(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkGet(input)); }
  agentWorkStatus(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkStatus(input)); }
  agentWorkToolCallsList(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkToolCallsList(input)); }
  agentWorkToolResultSubmit(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkToolResultSubmit(input)); }
  agentWorkCancel(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkCancel(input)); }
  agentWorkSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentWorkSubscribe(input)); }
  integrationListCatalog(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationListCatalog(input)); }
  integrationListConnections(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationListConnections(input)); }
  integrationInvoke(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationInvoke(input)); }
  integrationGetCall(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationGetCall(input)); }
  integrationListCalls(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationListCalls(input)); }
  integrationCancelCall(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationCancelCall(input)); }
  integrationRegisterProvider(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationRegisterProvider(input)); }
  integrationUnregisterProvider(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationUnregisterProvider(input)); }
  integrationPollProvider(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationPollProvider(input)); }
  integrationCompleteProvider(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationCompleteProvider(input)); }
  integrationGetManagement(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationGetManagement(input)); }
  integrationPutConnection(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationPutConnection(input)); }
  integrationRemoveConnection(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationRemoveConnection(input)); }
  integrationSetPermission(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationSetPermission(input)); }
  integrationStartConnectionSetup(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationStartConnectionSetup(input)); }
  integrationGetConnectionSetup(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationGetConnectionSetup(input)); }
  integrationSubmitConnectionSetup(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationSubmitConnectionSetup(input)); }
  integrationCancelConnectionSetup(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppIntegrationCancelConnectionSetup(input)); }
  conversationOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationOpen(() => this.binding.localAppConversationOpen(input));
  }

  conversationSendTurn(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppConversationSendTurn(input), ['turnId']);
  }

  conversationAttachmentUpload(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const bytes = validateInputByteView(input.bytes, 4 * 1024 * 1024);
    const displayName = input.displayName === undefined
      ? undefined
      : boundedExactText(input.displayName, 255, false);
    return invokeConversationAttachmentUpload(() => this.binding.localAppConversationAttachmentUpload({
      agentHandle: boundedExactText(input.agentHandle, 256, false),
      conversationAnchorId: boundedExactText(input.conversationAnchorId, 256, false),
      mimeType: boundedImageMime(input.mimeType),
      ...(displayName ? { displayName } : {}),
      bytes: nativeByteBuffer(bytes),
    }));
  }

  conversationArtifactRead(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationArtifactRead(() => this.binding.localAppConversationArtifactRead(input));
  }

  conversationVoiceTranscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    if (input.action === 'cancel') {
      return invokeExactBooleanRecord(() => this.binding.localAppConversationVoiceTranscribeCancel({
        requestId: boundedExactText(input.requestId, 256, false),
      }), 'canceled');
    }
    const audioBytes = validateInputByteView(input.audioBytes, 6 * 1024 * 1024);
    const mimeType = boundedMime(input.mimeType);
    if (!mimeType.startsWith('audio/')) throw untrustedRuntimeError();
    return invokeExactTextRecord(() => this.binding.localAppConversationVoiceTranscribe({
      agentHandle: boundedExactText(input.agentHandle, 256, false),
      conversationAnchorId: boundedExactText(input.conversationAnchorId, 256, false),
      requestId: boundedExactText(input.requestId, 256, false),
      mimeType,
      audioBytes: nativeByteBuffer(audioBytes),
    }), ['text']);
  }

  conversationVoiceRender(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppConversationVoiceRender(input));
  }

  conversationInterruptTurn(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppConversationInterruptTurn(input), ['turnId']);
  }

  conversationSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppConversationSubscribe(input), ['streamId']);
  }

  conversationStreamNext(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationStreamNext(() => this.binding.localAppConversationStreamNext(input));
  }

  conversationStreamClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationStreamClose(() => this.binding.localAppConversationStreamClose(input));
  }

  conversationSnapshot(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationSnapshot(() => this.binding.localAppConversationSnapshot(input));
  }

  async conversationMessageRead(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const value = await invoke(() => this.binding.localAppConversationMessageRead(input));
    try {
      const result = projectNimiLocalAppConversationMessageReadResult(value);
      if (result.conversationAnchorId !== input.conversationAnchorId || result.message.messageId !== input.messageId) throw untrustedRuntimeError();
      return result as unknown as NimiElectronLocalAppRecord;
    } catch {
      throw untrustedRuntimeError();
    }
  }

  async displayRequest(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return launchConfirmedDisplay(
      input, record => invokeRecord(() => this.binding.localAppDisplayRequest(record)), this.activityLaunch,
    );
  }

  async displayReceive(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const result = await invokeRecord(() => this.binding.localAppDisplayReceive(input));
    return Object.freeze({ ...result, data: decodeNativeBytes(result.data, 1024 * 1024) });
  }

  embodimentSnapshot(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppEmbodimentSnapshot(input));
  }

  embodimentSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppEmbodimentSubscribe(input), ['streamId']);
  }

  activityPut(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const occurredAt = nativeTimestamp(input.occurredAt);
    return invokeRecord(() => this.binding.localAppActivityPut(presentNativeFields({
      key: input.key, revision: input.revision, kind: input.kind, todoState: input.todoState,
      attention: input.attention, title: input.title, summary: input.summary, objectRef: input.objectRef,
      activityType: input.type, dataJson: input.dataJson,
      occurredAtSeconds: occurredAt.seconds, occurredAtNanos: occurredAt.nanos, agentHandle: input.agentHandle,
    })));
  }

  activityList(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const filter = (input.filter ?? {}) as Readonly<Record<string, NimiElectronLocalAppJson | undefined>>;
    const after = typeof filter.occurredAfter === 'string' ? nativeTimestamp(filter.occurredAfter) : undefined;
    const before = typeof filter.occurredBefore === 'string' ? nativeTimestamp(filter.occurredBefore) : undefined;
    return invokeRecord(() => this.binding.localAppActivityList(presentNativeFields({
      sourceRef: filter.sourceRef, kind: filter.kind,
      todoStates: Array.isArray(filter.todoStates) ? filter.todoStates : [],
      agentRef: filter.agentRef,
      occurredAfterSeconds: after?.seconds, occurredAfterNanos: after?.nanos,
      occurredBeforeSeconds: before?.seconds, occurredBeforeNanos: before?.nanos,
      pageSize: input.pageSize, pageToken: input.pageToken,
    })));
  }

  activitySubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppActivitySubscribe(presentNativeFields({ afterChangeSeq: input.afterChangeSeq })), ['streamId']);
  }

  activityMarkRead(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppActivityMarkRead(input));
  }

  // @nimi-authority: rule.nimi.platform.core-protocol.p-actv-005
  // The Host consumes the Runtime-issued open request id for the Desktop
  // launch; renderer code receives only the typed result.
  async activityOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    const opened = await invokeExactTextRecord(() => this.binding.localAppActivityOpen(presentNativeFields({ activityId: input.activityId })), ['streamId']);
    const streamId = String(opened.streamId);
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await invokeConversationStreamClose(() => this.binding.localAppRealtimeStreamClose({ streamId })).catch(() => undefined);
    };
    let launchFailure: NimiElectronLocalAppRecord | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let graceElapsed: Promise<{ kind: 'grace' }> | undefined;
    let launching: Promise<{ kind: 'launch'; value: NimiElectronAppActivitySourceLaunchResult }> | undefined;
    const readNext = () => invokeActivityStreamNext(
      () => this.binding.localAppRealtimeStreamNext({ streamId }),
      'open',
    ).then(value => ({ kind: 'stream' as const, value }));
    let pending = readNext();
    try {
      while (true) {
        // A cold source can confirm before Desktop's launch promise settles.
        // Its Runtime result (including the deadline) remains authoritative.
        const outcome = await Promise.race([pending, ...(launching ? [launching] : []), ...(graceElapsed ? [graceElapsed] : [])]);
        if (outcome.kind === 'grace') return launchFailure!;
        if (outcome.kind === 'launch') {
          launching = undefined;
          if (outcome.value.status !== 'requested') {
            launchFailure = { outcome: outcome.value.status, reason: outcome.value.reason };
            graceElapsed = new Promise(resolve => {
              graceTimer = setTimeout(() => resolve({ kind: 'grace' }), NIMI_APP_ACTIVITY_LAUNCH_FAILURE_GRACE_MS);
            });
          }
          continue;
        }
        const next = outcome.value;
        if (next.completed === true) {
          closed = true;
          return launchFailure ?? { outcome: 'failed', reason: 'source-not-ready' };
        }
        const event = next.event as Record<string, NimiElectronLocalAppJson> | undefined;
        if (event && typeof event.openRequestId === 'string') {
          launching = this.activityLaunch(event.openRequestId)
            .catch(() => ({ status: 'failed' as const, reason: 'launch-failed' as const }))
            .then(value => ({ kind: 'launch' as const, value }));
          pending = readNext();
          continue;
        }
        const result = event?.result as Record<string, NimiElectronLocalAppJson> | undefined;
        if (result && typeof result.outcome === 'string' && typeof result.reason === 'string') {
          return { outcome: result.outcome, reason: result.reason };
        }
        throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
      }
    } finally {
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      pending.catch(() => undefined);
      await close();
    }
  }

  activityOpenDeliveriesSubscribe(): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppActivityOpenRequestsSubscribe({}), ['streamId']);
  }

  activityOpenDeliveryComplete(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppActivityOpenRequestComplete(input));
  }

  activityStreamNext(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeActivityStreamNext(() => this.binding.localAppRealtimeStreamNext(input), 'renderer');
  }

  activityStreamClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationStreamClose(() => this.binding.localAppRealtimeStreamClose(input));
  }

  realmChatList(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppRealmChatList(input));
  }

  realmRealtimeOpen(): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppRealmRealtimeOpen());
  }

  realmRealtimeSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppRealmRealtimeSubscribe(input), ['streamId']);
  }

  realmRealtimeAck(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppRealmRealtimeAck(input));
  }

  realmRealtimeSubscriptionClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppRealmRealtimeSubscriptionClose(input));
  }

  realmRealtimeChannelClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppRealmRealtimeChannelClose(input));
  }

  aiRealtimeOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAiRealtimeOpen(presentNativeFields(input)));
  }
  visualSessionOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVisualSessionOpen(input)); }
  visualSessionAppend(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVisualSessionAppend(input)); }
  visualSessionInterrupt(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVisualSessionInterrupt(input)); }
  visualSessionWaitForEnd(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVisualSessionWaitForEnd(input)); }
  visualSessionClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVisualSessionClose(input)); }
  videoSessionOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVideoSessionOpen(input)); }
  videoSessionSubmit(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVideoSessionSubmit(input)); }
  videoSessionRead(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVideoSessionRead(input)); }
  videoSessionClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppVideoSessionClose(input)); }

  aiRealtimeAppendInput(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAiRealtimeAppendInput(input));
  }

  aiRealtimeSubmitOwnerControl(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAiRealtimeSubmitOwnerControl(input));
  }

  aiRealtimeSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppAiRealtimeSubscribe(input), ['streamId']);
  }

  aiRealtimeInterruptOutput(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAiRealtimeInterruptOutput(input));
  }

  aiRealtimeClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAiRealtimeClose(input));
  }

  agentRealtimeOpen(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentRealtimeOpen(input));
  }

  agentRealtimeAppendInput(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentRealtimeAppendInput(input));
  }

  agentRealtimeSubscribe(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeExactTextRecord(() => this.binding.localAppAgentRealtimeSubscribe(input), ['streamId']);
  }

  agentRealtimeStatus(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentRealtimeStatus(input));
  }

  agentRealtimeInterruptOutput(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentRealtimeInterruptOutput(input));
  }

  agentRealtimeClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentRealtimeClose(input));
  }

  realtimeStreamNext(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRealtimeStreamNext(() => this.binding.localAppRealtimeStreamNext(input));
  }

  realtimeStreamClose(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeConversationStreamClose(() => this.binding.localAppRealtimeStreamClose(input));
  }

  sharedAgentAIConfigGet(): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppSharedAgentAIConfigGet());
  }

  sharedAgentAIConfigOverwrite(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppSharedAgentAIConfigOverwrite(input));
  }

  sharedAgentAIConfigLocalOptions(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppSharedAgentAIConfigLocalOptions(input));
  }

  agentManagerSnapshot(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentManagerSnapshot(input));
  }
  agentLifeSpaceSnapshot(): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentLifeSpaceSnapshot());
  }
  agentLifeSpaceUpdate(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentLifeSpaceUpdate(input));
  }

  agentAutonomySnapshot(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentAutonomySnapshot(input));
  }

  agentUpdateAutonomy(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentUpdateAutonomy(input));
  }

  conversationFollowUpCancel(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {return invokeRecord(() => this.binding.localAppConversationFollowUpCancel(input));}

  agentUpdateConversationContext(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentUpdateConversationContext(input));
  }

  agentPresentationSnapshot(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentPresentationSnapshot(input));
  }

  agentPresentationReadAsset(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokePresentationAssetRead(() => this.binding.localAppAgentPresentationReadAsset(input));
  }

  agentCommitPresentation(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> {
    return invokeRecord(() => this.binding.localAppAgentCommitPresentation(input));
  }

  agentMemoryInspect(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentMemoryInspect(input)); }
  agentMemoryCorrect(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentMemoryCorrect(input)); }
  agentMemoryForget(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentMemoryForget(input)); }
  agentMemorySwitch(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentMemorySwitch(input)); }
  agentMemoryDelete(input: NimiElectronLocalAppRecord): Promise<NimiElectronLocalAppRecord> { return invokeRecord(() => this.binding.localAppAgentMemoryDelete(input)); }

  async agentSessionUnary(input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): Promise<Uint8Array> {
    const methodId = exactText(input.methodId);
    if (!methodId.startsWith('/nimi.runtime.v1.AgentSessionService/') || !validAgentSessionTimeout(input.timeoutMs) || !isNimiLocalAppByteView(input.requestBytes)) {
      throw untrustedRuntimeError();
    }
    const requestBytes = Buffer.from(input.requestBytes.buffer, input.requestBytes.byteOffset, input.requestBytes.byteLength);
    const outcome = await nativeAgentSessionCall(() => this.binding.localAppAgentSessionUnary({
      methodId,
      requestBytes,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    }));
    if (outcome?.status === 'error') {
      throw nativeAppHostError(outcome);
    }
    if (outcome?.status !== 'ok' || !isNimiLocalAppByteView(outcome.value)) {
      throw untrustedRuntimeError();
    }
    return exactNimiLocalAppBytes(outcome.value);
  }

  async agentSessionStreamOpen(input: {
    readonly methodId: string;
    readonly requestBytes: Uint8Array;
    readonly timeoutMs?: number;
  }): Promise<{ readonly streamId: string }> {
    const methodId = exactText(input.methodId);
    if (!methodId.startsWith('/nimi.runtime.v1.AgentSessionService/') || !validAgentSessionTimeout(input.timeoutMs) || !isNimiLocalAppByteView(input.requestBytes)) {
      throw untrustedRuntimeError();
    }
    const requestBytes = Buffer.from(input.requestBytes.buffer, input.requestBytes.byteOffset, input.requestBytes.byteLength);
    const result = await invokeRecord(() => this.binding.localAppAgentSessionStreamOpen({
      methodId,
      requestBytes,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    }));
    return Object.freeze({ streamId: exactText(result.streamId) });
  }

  async agentSessionStreamNext(input: {
    readonly streamId: string;
  }): Promise<{ readonly completed: true } | { readonly completed: false; readonly chunk: Uint8Array }> {
    const streamId = exactText(input.streamId);
    const outcome = await nativeAgentSessionCall(() => this.binding.localAppAgentSessionStreamNext({ streamId }));
    if (outcome?.status === 'error') {
      throw nativeAppHostError(outcome);
    }
    if (outcome?.status !== 'ok') throw untrustedRuntimeError();
    if (outcome.completed === true) return Object.freeze({ completed: true });
    if (outcome.completed !== false || !isNimiLocalAppByteView(outcome.value)) throw untrustedRuntimeError();
    return Object.freeze({ completed: false, chunk: exactNimiLocalAppBytes(outcome.value) });
  }

  async agentSessionStreamClose(input: {
    readonly streamId: string;
  }): Promise<{ readonly closed: boolean }> {
    const streamId = exactText(input.streamId);
    const result = await invokeRecord(() => this.binding.localAppAgentSessionStreamClose({ streamId }));
    if (typeof result.closed !== 'boolean') throw untrustedRuntimeError();
    return Object.freeze({ closed: result.closed });
  }

  createTunnelTransport(): NimiLocalAppTunnelTransport {
    return createProtectedLocalNapiTunnelTransport(
      this.binding as unknown as NimiProtectedLocalNapiTunnelBinding,
    );
  }

}

export function createNimiElectronLocalAppHost(
  onSessionChange: (cause: NimiElectronLocalAppMaintenanceFailure) => void = () => undefined,
  onSessionReady: () => void = () => undefined,
  lifetime?: AbortSignal,
): NimiElectronLocalAppHost {
  let host: ElectronLocalAppHost | undefined;
  const resolve = (): ElectronLocalAppHost => {
    host ??= new ElectronLocalAppHost(
      loadPlatformBinding(),
      onSessionChange,
      () => { notifySessionReady(proxy); onSessionReady(); },
      undefined,
      lifetime,
    );
    return host;
  };
  const proto = ElectronLocalAppHost.prototype as unknown as Record<string, unknown>;
  const isHostMethod = (prop: string | symbol): prop is string =>
    typeof prop === 'string' && prop !== 'constructor' && prop !== 'createTunnelTransport' && Object.hasOwn(proto, prop) && typeof proto[prop] === 'function';
  const proxy: NimiElectronLocalAppHost = new Proxy({} as NimiElectronLocalAppHost, {
    get(target, prop, receiver) {
      if (!isHostMethod(prop)) {
        return Reflect.get(target, prop, receiver);
      }
      return (...args: unknown[]) => {
        const instance = resolve() as unknown as Record<string, (...params: unknown[]) => unknown>;
        return instance[prop]!(...args);
      };
    },
    has(_target, prop) {
      return isHostMethod(prop);
    },
  });
  hostTunnelTransports.set(proxy, () => resolve().createTunnelTransport());
  return proxy;
}

/**
 * Starts the request-empty native session bootstrap from Electron main.
 * The renderer still receives only the sanitized status projection, while a
 * cold renderer build cannot consume the Runtime's exact process-bind window.
 */
export async function primeNimiElectronLocalAppHost(
  host: NimiElectronLocalAppHost,
): Promise<void> {
  await host.sessionStatus();
}

/** @internal Keeps Runtime-owned technical session rotation outside renderer state. */
export function startNimiElectronLocalAppHostMaintenance(
  host: NimiElectronLocalAppHost,
  intervalMs = LOCAL_APP_SESSION_ROTATION_INTERVAL_MS,
  onFailure: (failure: NimiElectronLocalAppMaintenanceFailure) => void = () => undefined,
): { readonly ready: Promise<void>; readonly close: () => void } {
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('Electron local-app session rotation interval is invalid');
  }
  let closed = false;
  let failed = false;
  let rotating = false;
  let readyRevision = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const close = () => {
    closed = true;
    stopTimer();
    observers.delete(recover);
    if (observers.size === 0) sessionReadyObservers.delete(host);
  };
  const fail = (error: unknown) => {
    if (failed) return;
    failed = true;
    stopTimer();
    const failure = error instanceof NimiElectronLocalAppHostError
      ? { reasonCode: error.reasonCode, retryable: error.retryable }
      : { reasonCode: 'runtime-service-untrusted', retryable: false };
    console.warn('[nimi-shell] local App session maintenance paused', failure);
    try {
      onFailure(Object.freeze(failure));
    } catch {
      // Reporting failure cannot make the rejected session live again.
    }
  };
  const rotate = async () => {
    if (closed || rotating) return;
    rotating = true;
    let observedReadyRevision = readyRevision;
    try {
      // Runtime renews only the existing live scope. A refusal passes through
      // the same synchronous business invalidation gate as any other call.
      await host.sessionStatus();
      observedReadyRevision = readyRevision;
      await host.renewTechnicalSession();
    } catch (error) {
      // The failed old-scope renewal may already have fenced and explicitly
      // rebound. Its original error must not retire the newly ready services.
      if (readyRevision === observedReadyRevision) fail(error);
    } finally {
      rotating = false;
    }
  };
  // @nimi-authority: rule.nimi.runtime.protected-session.r016
  // A failed renewal pauses maintenance. Only a later successful Host session
  // operation resumes it; no background retry or old App work is replayed.
  const recover = () => {
    readyRevision++;
    if (closed || timer !== undefined) return;
    failed = false;
    timer = setInterval(() => void rotate(), intervalMs);
    timer.unref?.();
  };
  const observers = sessionReadyObservers.get(host) ?? new Set<() => void>();
  observers.add(recover);
  sessionReadyObservers.set(host, observers);
  const ready = primeNimiElectronLocalAppHost(host).then(() => {
    recover();
  }, (error: unknown) => {
    fail(error);
    throw error;
  });
  return { ready, close };
}

/** @internal Focused contract-test seam; not re-exported from the public main entrypoint. */
export function createNimiElectronLocalAppHostForBinding(
  binding: NimiElectronProtectedLocalBinding,
  onSessionChange: (cause: NimiElectronLocalAppMaintenanceFailure) => void = () => undefined,
  activityLaunch: NimiElectronAppActivityLaunch = defaultAppActivityLaunch,
  lifetime?: AbortSignal,
): NimiElectronLocalAppHost {
  return new ElectronLocalAppHost(validateBinding(binding), onSessionChange, () => undefined, activityLaunch, lifetime);
}

/** @internal Platform-package resolver used by release and fail-closed tests. */
export function resolveNimiElectronProtectedLocalBindingPackage(platform: string, architecture: string): string {
  if (platform === 'win32' && architecture === 'x64') return WINDOWS_X64_BINDING_PACKAGE;
  if (platform === 'darwin' && architecture === 'arm64') return MACOS_ARM64_BINDING_PACKAGE;
  throw new NimiElectronLocalAppHostError('protected-carrier-required', false);
}

function loadPlatformBinding(): NimiElectronProtectedLocalBinding {
  const packageName = resolveNimiElectronProtectedLocalBindingPackage(process.platform, process.arch);
  try {
    return validateBinding(loadNimiElectronProtectedLocalPackage(packageName));
  } catch (error) {
    if (error instanceof NimiElectronLocalAppHostError) throw error;
    throw new NimiElectronLocalAppHostError('protected-carrier-required', false);
  }
}

function validateBinding(value: unknown): NimiElectronProtectedLocalBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw untrustedRuntimeError();
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.localAppObserveSessionEnd !== 'function' || LOCAL_APP_BINDING_METHODS.some((method) => typeof candidate[method] !== 'function')) {
    throw untrustedRuntimeError();
  }
  return candidate as NimiElectronProtectedLocalBinding;
}

function validAgentSessionTimeout(value: number | undefined) {
  return value === undefined || (Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff);
}

async function nativeAgentSessionCall<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); } catch { throw untrustedRuntimeError(); }
}

async function invoke(call: () => Promise<NativeLocalAppOutcome>): Promise<unknown> {
  let outcome: NativeLocalAppOutcome;
  try {
    outcome = await call();
  } catch {
    throw untrustedRuntimeError();
  }
  if (outcome?.status === 'error') {
    throw nativeAppHostError(outcome);
  }
  if (outcome?.status !== 'ok' || !Object.hasOwn(outcome, 'value')) throw untrustedRuntimeError();
  return outcome.value;
}

async function invokeRecord(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  return validateProjection(await invoke(call));
}

async function invokePortableAppAIConfig(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invokeRecord(call);
  rejectPortableAppAIConfigProjection(value);
  return value;
}

function rejectPortableAppAIConfigProjection(value: unknown): void {
  if (Array.isArray(value)) {
    for (const entry of value) rejectPortableAppAIConfigProjection(entry);
    return;
  }
  if (!isPlainRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    const normalized = key.replace(/[^a-z0-9]/giu, '').toLowerCase();
    if (FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS.has(normalized)) {
      throw untrustedRuntimeError();
    }
    rejectPortableAppAIConfigProjection(entry);
  }
}

function projectUntrusted<T>(project: () => T): NimiElectronLocalAppRecord {
  try {
    return project() as unknown as NimiElectronLocalAppRecord;
  } catch {
    throw untrustedRuntimeError();
  }
}

function decodeNativeScenarioJob(value: unknown): unknown {
  if (!isPlainRecord(value) || !Array.isArray(value.artifacts) || value.artifacts.length > 16) return value;
  const artifacts = value.artifacts.map((entry) => {
    if (!isPlainRecord(entry)) throw untrustedRuntimeError();
    return { ...entry, bytes: decodeNativeBytes(entry.bytes, 32 * 1024 * 1024) };
  });
  return { ...value, artifacts };
}

function decodeNativeJobEnvelope(value: unknown): unknown {
  if (!isPlainRecord(value) || !Object.hasOwn(value, 'job')) return value;
  return { ...value, job: decodeNativeScenarioJob(value.job) };
}

// @nimi-authority: rule.nimi.runtime.ai-provider.text-decision
// @nimi-authority: rule.nimi.runtime.ai-provider.local-app-text-behaviors
async function invokeScenarioExecute(
  call: () => Promise<NativeLocalAppOutcome>,
  decide?: NimiLocalAppTextDecideShellSpec,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  return projectUntrusted(() => projectNimiLocalAppScenarioExecuteResult(value, decide ? { decide } : undefined));
}

let scenarioExecuteRequestSequence = 0;

// Caller and IPC paths both pass an SDK-validated spec here. Tool calls
// in the transcript do not count as declarations for the current turn.
export function scenarioExecuteTimeoutLimit(spec: NimiElectronLocalAppJson): number {
  return isPlainRecord(spec) && spec.type === 'text-generate'
    && Array.isArray(spec.tools) && spec.tools.length > 0 ? 300_000 : 120_000;
}

function scenarioExecuteInput(input: NimiElectronLocalAppRecord): {
  readonly spec: NimiElectronLocalAppJson;
  readonly timeoutMs?: number;
  readonly selection?: NimiElectronLocalAppRecord;
  readonly routePolicy?: string;
  readonly decide?: NimiLocalAppTextDecideShellSpec;
} {
  if (!isPlainRecord(input) || !Object.hasOwn(input, 'spec') || input.spec === undefined
    || Object.keys(input).some((key) => key !== 'spec' && key !== 'timeoutMs' && key !== 'selection' && key !== 'routePolicy')) {
    throw new NimiElectronLocalAppHostError('invalid-payload', false);
  }
  let spec = input.spec;
  if (isPlainRecord(spec) && spec.type === 'text-generate') {
    try {
      spec = validateNimiLocalAppScenarioSpec(spec, true) as unknown as NimiElectronLocalAppJson;
    } catch {
      throw new NimiElectronLocalAppHostError('invalid-payload', false);
    }
  }
  const timeoutMs = input.timeoutMs;
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs)
    || timeoutMs < 1 || timeoutMs > scenarioExecuteTimeoutLimit(spec))) {
    throw new NimiElectronLocalAppHostError('invalid-payload', false);
  }
  let selection: NimiElectronLocalAppRecord | undefined;
  if (input.selection !== undefined) {
    try {
      selection = validateAppAIConfigSelection(input.selection) as unknown as NimiElectronLocalAppRecord;
    } catch {
      throw new NimiElectronLocalAppHostError('invalid-payload', false);
    }
  }
  let routePolicy: string | undefined;
  if (input.routePolicy !== undefined) {
    try {
      routePolicy = validateRoutePolicyConstraint(input.routePolicy);
    } catch {
      throw new NimiElectronLocalAppHostError('invalid-payload', false);
    }
  }
  let decide: NimiLocalAppTextDecideShellSpec | undefined;
  if (isPlainRecord(input.spec) && input.spec.type === 'text-decide') {
    try {
      decide = validateNimiLocalAppTextDecideShellSpec(input.spec);
    } catch {
      throw new NimiElectronLocalAppHostError('invalid-payload', false);
    }
  }
  return {
    // The validated carrier form omits absent optional fields for the native parser.
    spec: (decide ?? spec) as NimiElectronLocalAppJson,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(selection !== undefined ? { selection } : {}),
    ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
    ...(decide ? { decide } : {}),
  };
}

// The native call identity is Host-generated; renderer correlations never reach it.
function createScenarioExecuteRequestId(): string {
  scenarioExecuteRequestSequence += 1;
  return `local-app-scenario-execute-${Date.now().toString(36)}-${scenarioExecuteRequestSequence}`;
}

function scenarioExecuteCanceledError(): NimiElectronLocalAppHostError {
  return new NimiElectronLocalAppHostError('canceled', false);
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
async function invokeScenarioJobSubmit(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  return projectUntrusted(() => projectNimiLocalAppScenarioJobSubmitResult(decodeNativeJobEnvelope(value)));
}

async function invokeScenarioJobGet(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  return projectUntrusted(() => projectNimiLocalAppScenarioJobGetResult(decodeNativeScenarioJobGet(value)));
}

function decodeNativeScenarioJobGet(value: unknown): unknown {
  if (!isPlainRecord(value) || !hasExactKeys(value, [
    'job',
    ...(Object.hasOwn(value, 'voiceCreate') ? ['voiceCreate'] : []),
    ...(Object.hasOwn(value, 'visionLocate') ? ['visionLocate'] : []),
    ...(Object.hasOwn(value, 'documentLayout') ? ['documentLayout'] : []),
    ...(Object.hasOwn(value, 'documentOcr') ? ['documentOcr'] : []),
    ...(Object.hasOwn(value, 'observationIssue') ? ['observationIssue'] : []),
  ])) {
    throw untrustedRuntimeError();
  }
  const resultCount = ['voiceCreate', 'visionLocate', 'documentLayout', 'documentOcr']
    .filter((key) => Object.hasOwn(value, key))
    .length;
  if (resultCount > 1) throw untrustedRuntimeError();
  const job = decodeNativeScenarioJob(value.job);
  let asset: unknown = null;
  let voiceReference: unknown = null;
  if (value.voiceCreate !== undefined) {
    if (!isPlainRecord(value.voiceCreate) || !hasExactKeys(value.voiceCreate, ['asset', 'voiceReference'])) {
      throw untrustedRuntimeError();
    }
    asset = value.voiceCreate.asset;
    voiceReference = value.voiceCreate.voiceReference;
  }
  const { voiceCreate: _voiceCreate, ...rest } = value;
  return { ...rest, job, asset, voiceReference };
}

async function invokeScenarioJobEnvelope(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  return projectUntrusted(() => projectNimiLocalAppScenarioJobEnvelope(decodeNativeJobEnvelope(value)));
}

async function invokeArtifactRead(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value)) throw untrustedRuntimeError();
  const bytes = decodeNativeBytes(value.bytes, 32 * 1024 * 1024);
  return projectUntrusted(() => projectNimiLocalAppArtifactReadResult({ ...value, bytes }));
}

async function invokeArtifactUpload(
  call: () => Promise<NativeLocalAppOutcome>,
  input: NimiLocalAppArtifactUploadShellInput,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  try { return validateNimiLocalAppArtifactUploadResult(value, input) as NimiElectronLocalAppRecord; }
  catch { throw untrustedRuntimeError(); }
}

async function invokeConversationAttachmentUpload(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, ['artifactId', 'expiresAt'])) {
    throw untrustedRuntimeError();
  }
  const expiresAt = boundedExactText(value.expiresAt, 64, false);
  if (!Number.isFinite(Date.parse(expiresAt))) throw untrustedRuntimeError();
  return Object.freeze({
    artifactId: boundedExactText(value.artifactId, 256, false),
    expiresAt,
  });
}

async function invokeConversationArtifactRead(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, ['artifactId', 'bytes', 'mimeType', 'byteLength'])) {
    throw untrustedRuntimeError();
  }
  const bytes = decodeNativeBytes(value.bytes, 32 * 1024 * 1024);
  const byteLength = boundedInteger(value.byteLength, 1, 32 * 1024 * 1024);
  if (bytes.byteLength !== byteLength) throw untrustedRuntimeError();
  return Object.freeze({
    artifactId: boundedExactText(value.artifactId, 256, false),
    bytes,
    mimeType: boundedMime(value.mimeType),
    byteLength,
  });
}

async function invokeVoiceAssetsList(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  return projectUntrusted(() => projectNimiLocalAppVoiceAssetsListResult(value));
}

async function invokeScenarioStreamNext(
  call: () => Promise<NativeLocalAppOutcome>,
  validateEvent: (value: unknown) => NimiElectronLocalAppRecord,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || typeof value.completed !== 'boolean') throw untrustedRuntimeError();
  if (value.completed) {
    if (!hasExactKeys(value, ['completed'])) throw untrustedRuntimeError();
    return Object.freeze({ completed: true });
  }
  if (!hasExactKeys(value, ['completed', 'event'])) throw untrustedRuntimeError();
  return Object.freeze({ completed: false, event: validateEvent(value.event) });
}

function validateScenarioJobEvent(value: unknown): NimiElectronLocalAppRecord {
  return projectUntrusted(() => projectNimiLocalAppScenarioJobEvent(decodeNativeJobEnvelope(value)));
}

function validateTextTurnEvent(value: unknown): NimiElectronLocalAppRecord {
  return projectUntrusted(() => projectNimiLocalAppTextTurnEvent(value));
}

function validateInputByteView(value: unknown, maximum: number): Uint8Array {
  if (!isNimiLocalAppByteView(value) || value.byteLength === 0 || value.byteLength > maximum) {
    throw new NimiElectronLocalAppHostError('invalid-payload', false);
  }
  return value;
}

// A Buffer over exactly the view's own byte range, without copying.
function nativeByteBuffer(view: Uint8Array): Buffer {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
}

// Native media bytes arrive as canonical standard base64. Buffer decoding
// skips characters outside the alphabet, so only an input equal to the
// canonical encoding of its decoded bytes is accepted; this stays linear for
// a 32 MiB payload. The result owns an exact buffer, so IPC never carries
// neighbouring pooled memory.
function decodeNativeBytes(value: unknown, maximum: number): Uint8Array {
  if (typeof value !== 'string' || value.length % 4 !== 0 || value.length > 4 * Math.ceil(maximum / 3)) {
    throw untrustedRuntimeError();
  }
  const decoded = Buffer.from(value, 'base64');
  if (decoded.byteLength > maximum || decoded.toString('base64') !== value) throw untrustedRuntimeError();
  return exactNimiLocalAppBytes(new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength));
}

async function invokePresentationAssetRead(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  const record = validateProjection(value);
  const role = record.role;
  if (role !== 'resource-pack' && role !== 'avatar' && role !== 'motion' && role !== 'background') throw untrustedRuntimeError();
  const content = decodeNativeBytes(record.content, NIMI_PRESENTATION_ASSET_MAX_BYTES[role]);
  if (content.byteLength === 0) throw untrustedRuntimeError();
  return Object.freeze({ ...record, content });
}

function boundedInteger(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw untrustedRuntimeError();
  }
  return value;
}

function boundedExactText(value: unknown, maximumBytes: number, allowEmpty: boolean): string {
  if (typeof value !== 'string' || (!allowEmpty && !value) || value.trim() !== value
    || Buffer.byteLength(value, 'utf8') > maximumBytes || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw untrustedRuntimeError();
  }
  return value;
}

function boundedMime(value: unknown): string {
  const mime = boundedExactText(value, 128, false);
  if (!mime.includes('/')) throw untrustedRuntimeError();
  return mime;
}

function boundedImageMime(value: unknown): string {
  const mime = boundedMime(value);
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) {
    throw untrustedRuntimeError();
  }
  return mime;
}

async function invokeWorldCoreList(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<readonly NimiElectronLocalAppRecord[]> {
  const value = await invoke(call);
  if (!Array.isArray(value)) throw untrustedRuntimeError();
  return Object.freeze(value.map(worldCreatorRecord));
}

async function invokeAgentReferenceList(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<readonly NimiElectronLocalAppRecord[]> {
  const value = await invoke(call);
  if (!Array.isArray(value)) throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
  return Object.freeze(value.map((entry) => {
    if (!isPlainRecord(entry) || !hasExactKeys(entry, ['agentHandle', 'agentBinding', 'activityAgentRef', 'displayName', 'avatarUrl'])) {
      throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
    }
    validateProjectionValue(entry);
    if (typeof entry.activityAgentRef !== 'string' || !/^agr_[A-Za-z0-9_-]{1,60}$/u.test(entry.activityAgentRef)) throw untrustedRuntimeError();
    if (typeof entry.agentBinding !== 'string' || !/^agent_binding_[A-Za-z0-9_-]{43}$/u.test(entry.agentBinding)
      || typeof entry.agentHandle !== 'string'
      || !/^agent_ref_[A-Za-z0-9_-]{43}$/u.test(entry.agentHandle)
      || typeof entry.displayName !== 'string'
      || !entry.displayName
      || entry.displayName.trim() !== entry.displayName
      || Buffer.byteLength(entry.displayName, 'utf8') > 256
      || (entry.avatarUrl !== null && !safeAgentAvatarUrl(entry.avatarUrl))) {
      throw new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
    }
    return Object.freeze({
      agentHandle: entry.agentHandle,
      agentBinding: entry.agentBinding,
      activityAgentRef: entry.activityAgentRef,
      displayName: entry.displayName,
      avatarUrl: entry.avatarUrl as string | null,
    }) as NimiElectronLocalAppRecord;
  }));
}

async function invokeWorldCore(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  return worldCreatorRecord(await invoke(call));
}

async function invokePersonaCharacterList(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<readonly NimiElectronLocalAppRecord[]> {
  const value = await invoke(call);
  if (!Array.isArray(value) || value.length > 500) throw untrustedRuntimeError();
  return Object.freeze(value.map(validatePersonaCharacter));
}

async function invokePersonaCharacter(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  return validatePersonaCharacter(await invoke(call));
}

async function invokePersonaCharacterDelete(
  call: () => Promise<NativeLocalAppOutcome>,
  expectedPersonaCharacterId: string,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value)
    || !hasExactKeys(value, ['personaCharacterId', 'deleted'])
    || value.personaCharacterId !== expectedPersonaCharacterId
    || value.deleted !== true) {
    throw untrustedRuntimeError();
  }
  return Object.freeze({ personaCharacterId: expectedPersonaCharacterId, deleted: true });
}

function validatePersonaCharacter(value: unknown): NimiElectronLocalAppRecord {
  if (!isPlainRecord(value)) throw untrustedRuntimeError();
  validateJsonValue(value);
  return Object.freeze({ ...value }) as NimiElectronLocalAppRecord;
}

function validatePersonaCharacterWriteInput(value: unknown, replace: boolean): void {
  if (!isPlainRecord(value)) throw untrustedRuntimeError();
  const keys = replace
    ? ['personaCharacterId', 'baseContentHash', 'baseContentRevision', 'worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile']
    : ['worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile'];
  if (replace && (!Number.isSafeInteger(value.baseContentRevision) || Number(value.baseContentRevision) < 0)) {
    throw untrustedRuntimeError();
  }
  if (!hasExactKeys(value, keys)) throw untrustedRuntimeError();
  exactText(value.worldId);
  if (!isPersonaWritableVisibility(value.visibility) || !isPlainRecord(value.origin) ||
    !isPlainRecord(value.lorebookDeclaration) || !isPlainRecord(value.profile)) {
    throw untrustedRuntimeError();
  }
  if (Object.hasOwn(value.profile, 'profileHash') || Object.hasOwn(value.profile, 'profileCoverage')) {
    throw untrustedRuntimeError();
  }
  if (replace && (typeof value.baseContentHash !== 'string' || !/^[a-f0-9]{64}$/u.test(value.baseContentHash))) {
    throw untrustedRuntimeError();
  }
  if (replace) exactText(value.personaCharacterId);
  validateJsonValue(value);
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_PERSONA_REQUEST_BYTES) {
    throw new NimiElectronLocalAppHostError('request-too-large', false);
  }
}

function validatePersonaCharacterListInput(value: NimiElectronLocalAppRecord): void {
  if (Object.keys(value).some((key) => !['worldId', 'visibility', 'afterId', 'take'].includes(key))) {
    throw untrustedRuntimeError();
  }
  if (value.worldId !== undefined) exactText(value.worldId);
  if (value.afterId !== undefined) exactText(value.afterId);
  if (value.visibility !== undefined && !isPersonaWritableVisibility(value.visibility)) throw untrustedRuntimeError();
  if (value.take !== undefined && (typeof value.take !== 'number' || !Number.isSafeInteger(value.take) || value.take < 1 || value.take > 500)) {
    throw untrustedRuntimeError();
  }
}

function isPersonaWritableVisibility(value: unknown): value is 'private' | 'unlisted' | 'public' {
  return value === 'private' || value === 'unlisted' || value === 'public';
}

async function invokeStorageDocument(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(['sizeBytes', 'value'])) {
    throw untrustedRuntimeError();
  }
  const sizeBytes = Number(value.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > 256 * 1024) {
    throw untrustedRuntimeError();
  }
  validateJsonValue(value.value);
  return Object.freeze({ value: value.value as NimiElectronLocalAppJson, sizeBytes });
}

async function invokeStorageRemove(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || JSON.stringify(Object.keys(value)) !== JSON.stringify(['removed']) || typeof value.removed !== 'boolean') {
    throw untrustedRuntimeError();
  }
  return Object.freeze({ removed: value.removed });
}

async function invokeAssetRecord(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  return validateAssetRecord(await invoke(call));
}

async function invokeAssetList(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, ['assets', 'nextCursor'])
    || !Array.isArray(value.assets) || value.assets.length > 500
    || typeof value.nextCursor !== 'string' || value.nextCursor.length > 4096) throw untrustedRuntimeError();
  const assets = Object.freeze(value.assets.map(validateAssetRecord));
  for (let index = 1; index < assets.length; index += 1) {
    if (String(assets[index - 1]!.relativePath) >= String(assets[index]!.relativePath)) throw untrustedRuntimeError();
  }
  return Object.freeze({ assets, nextCursor: value.nextCursor }) as NimiElectronLocalAppRecord;
}

async function invokeAssetReadOpen(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, ['streamId', 'asset', 'range']) || !isPlainRecord(value.range)) {
    throw untrustedRuntimeError();
  }
  const asset = validateAssetRecord(value.asset);
  if (!hasExactKeys(value.range, ['offset', 'length', 'totalSize'])) throw untrustedRuntimeError();
  const offset = boundedInteger(value.range.offset, 0, Number.MAX_SAFE_INTEGER);
  const length = boundedInteger(value.range.length, 0, Number.MAX_SAFE_INTEGER);
  const totalSize = boundedInteger(value.range.totalSize, 0, Number.MAX_SAFE_INTEGER);
  if (totalSize !== asset.sizeBytes || offset > totalSize || length > totalSize - offset) throw untrustedRuntimeError();
  return Object.freeze({ streamId: exactText(value.streamId), asset, range: Object.freeze({ offset, length, totalSize }) }) as NimiElectronLocalAppRecord;
}

async function invokeAssetReadNext(call: () => Promise<NativeLocalAppBytesOutcome>): Promise<NimiElectronLocalAppAssetReadNext> {
  let outcome: NativeLocalAppBytesOutcome;
  try { outcome = await call(); } catch { throw untrustedRuntimeError(); }
  if (outcome.status === 'error') {
    throw nativeAppHostError(outcome);
  }
  if (outcome.status !== 'ok' || typeof outcome.completed !== 'boolean') throw untrustedRuntimeError();
  if (outcome.completed) {
    if (outcome.value !== null && outcome.value !== undefined) throw untrustedRuntimeError();
    return Object.freeze({ completed: true });
  }
  if (!(outcome.value instanceof Uint8Array) || outcome.value.byteLength === 0 || outcome.value.byteLength > 1024 * 1024) {
    throw untrustedRuntimeError();
  }
  return Object.freeze({ completed: false, bodyChunk: new Uint8Array(outcome.value) });
}

async function invokeExactBooleanRecord(
  call: () => Promise<NativeLocalAppOutcome>,
  key: string,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, [key]) || typeof value[key] !== 'boolean') throw untrustedRuntimeError();
  return Object.freeze({ [key]: value[key] }) as NimiElectronLocalAppRecord;
}

function validateAssetRecord(value: unknown): NimiElectronLocalAppRecord {
  if (!isPlainRecord(value) || !hasExactKeys(value, [
    'relativePath', 'mediaType', 'sizeBytes', 'sha256', 'createdAt', 'updatedAt',
  ])) throw untrustedRuntimeError();
  const relativePath = boundedExactText(value.relativePath, 240, false);
  if (relativePath.startsWith('/') || relativePath.endsWith('/') || relativePath.includes('\\')
    || relativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..')) throw untrustedRuntimeError();
  const mediaType = value.mediaType === null ? null : boundedMime(value.mediaType);
  const sizeBytes = boundedInteger(value.sizeBytes, 0, Number.MAX_SAFE_INTEGER);
  if (typeof value.sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(value.sha256)) throw untrustedRuntimeError();
  const createdAt = boundedExactText(value.createdAt, 64, false);
  const updatedAt = boundedExactText(value.updatedAt, 64, false);
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))) throw untrustedRuntimeError();
  return Object.freeze({ relativePath, mediaType, sizeBytes, sha256: value.sha256, createdAt, updatedAt });
}

async function invokeConversationOpen(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, ['conversationAnchorId', 'activeTurnId'])) {
    throw untrustedRuntimeError();
  }
  const conversationAnchorId = exactText(value.conversationAnchorId);
  const activeTurnId = optionalExactText(value.activeTurnId);
  return Object.freeze({ conversationAnchorId, activeTurnId });
}

async function invokeExactTextRecord(
  call: () => Promise<NativeLocalAppOutcome>,
  keys: readonly string[],
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, keys)) throw untrustedRuntimeError();
  return Object.freeze(Object.fromEntries(keys.map((key) => [key, exactText(value[key])]))) as NimiElectronLocalAppRecord;
}

async function invokeConversationStreamNext(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || typeof value.completed !== 'boolean') throw untrustedRuntimeError();
  if (value.completed) {
    if (!hasExactKeys(value, ['completed'])) throw untrustedRuntimeError();
    return Object.freeze({ completed: true });
  }
  if (!hasExactKeys(value, ['completed', 'event']) || !isPlainRecord(value.event)) throw untrustedRuntimeError();
  const event = projectUntrusted(() => projectNimiLocalAppConversationEvent(value.event));
  return Object.freeze({ completed: false, event });
}

// @nimi-authority: rule.nimi.sdks.realm-consumer.r048
async function invokeRealtimeStreamNext(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || typeof value.completed !== 'boolean') throw untrustedRuntimeError();
  if (value.completed) {
    if (!hasExactKeys(value, ['completed'])) throw untrustedRuntimeError();
    return Object.freeze({ completed: true });
  }
  if (!hasExactKeys(value, ['completed', 'event']) || !isPlainRecord(value.event)) {
    throw untrustedRuntimeError();
  }
  const isRuntimeEnvelope = hasExactKeys(value.event, ['control', 'event']);
  const isRealmEnvelope = hasExactKeys(value.event, [
    'realtimeSessionId', 'channelId', 'subscriptionId', 'generation', 'sequence',
    'correlationId', 'occurredAt', 'event',
  ]);
  if (!isRuntimeEnvelope && !isRealmEnvelope && !isAgentWorkEvent(value.event) && !isEmbodimentEvent(value.event)) {
    throw untrustedRuntimeError();
  }
  return Object.freeze({ completed: false, event: validateProjection(value.event) });
}

// Native embodiment subscriptions share the pull stream but carry a bounded
// signal directly, without the control envelope used for realtime sessions.
function isEmbodimentEvent(event: Record<string, unknown>): boolean {
  if (!hasExactKeys(event, ['sequence', 'observedAt', 'provenance', 'kind', 'payload'])
    || event.provenance !== 'runtime_agent_owner'
    || !isPlainRecord(event.observedAt) || !hasExactKeys(event.observedAt, ['seconds', 'nanos'])
    || !isPlainRecord(event.payload)) return false;
  switch (event.kind) {
    case 'activity': return hasExactKeys(event.payload, ['name', 'category', 'intensity', 'source', 'turnRef']);
    case 'emotion': return hasExactKeys(event.payload, ['name', 'source']);
    case 'posture': return hasExactKeys(event.payload, ['actionFamily', 'interruptMode']);
    case 'voice-timing': return hasExactKeys(event.payload, ['phase', 'durationMillis', 'deadlineOffsetMillis', 'turnRef', 'correlationRef']);
    default: return false;
  }
}

// @nimi-authority: rule.nimi.runtime.agent-participation.app-work
function isAgentWorkEvent(event: Record<string, unknown>): boolean {
  const payload = event.type === 'snapshot' ? 'execution'
    : event.type === 'text-delta' ? 'delta'
      : event.type === 'tool-call' ? 'call'
        : null;
  return payload !== null && hasExactKeys(event, ['executionId', 'sequence', 'type', payload]);
}

// Native and formal hosts use the same renderer event shapes. Host-private
// launch instructions and results belong exclusively to the open stream.
export function activityStreamEventKind(event: unknown): 'changes' | 'deliveries' | undefined {
  if (!isPlainRecord(event)) return undefined;
  if (hasExactKeys(event, ['changeSeq', 'kind', 'activityId', 'record'])
    || hasExactKeys(event, ['changeSeq', 'kind', 'activityId'])) return 'changes';
  if (hasExactKeys(event, ['deliveryId', 'activityId', 'objectRef', 'type'])) return 'deliveries';
  if (hasExactKeys(event, ['deliveryId', 'partnerConversation'])
    && isPlainRecord(event.partnerConversation)
    && hasExactKeys(event.partnerConversation, ['conversationAnchorId', 'messageId', 'text', 'showResourcePack'])) return 'deliveries';
  return undefined;
}

async function invokeActivityStreamNext(
  call: () => Promise<NativeLocalAppOutcome>,
  stream: 'open' | 'renderer',
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || typeof value.completed !== 'boolean') throw untrustedRuntimeError();
  if (value.completed) {
    if (!hasExactKeys(value, ['completed'])) throw untrustedRuntimeError();
    return Object.freeze({ completed: true });
  }
  if (!hasExactKeys(value, ['completed', 'event']) || !isPlainRecord(value.event)) throw untrustedRuntimeError();
  const event = value.event;
  const allowed = stream === 'open'
    ? hasExactKeys(event, ['openRequestId']) || hasExactKeys(event, ['result'])
    : activityStreamEventKind(event) !== undefined;
  if (!allowed) throw untrustedRuntimeError();
  return Object.freeze({ completed: false, event: validateProjection(event) });
}

async function invokeConversationStreamClose(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  if (!isPlainRecord(value) || !hasExactKeys(value, ['closed']) || typeof value.closed !== 'boolean') {
    throw untrustedRuntimeError();
  }
  return Object.freeze({ closed: value.closed });
}

async function invokeConversationSnapshot(
  call: () => Promise<NativeLocalAppOutcome>,
): Promise<NimiElectronLocalAppRecord> {
  const value = await invoke(call);
  return projectUntrusted(() => projectNimiLocalAppConversationSnapshot(value, { requireTurnReferences: false }));
}


function validateExecutionDiagnostic(value: unknown): NimiExecutionDiagnostic | undefined {
  if (value === undefined) return undefined;
  return validateNimiExecutionDiagnostic(value, () => {
    throw untrustedRuntimeError();
  });
}

function validateReasonMetadata(value: unknown, reasonCode: string): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (!isPlainRecord(value) || Object.keys(value).length > ADMITTED_REASON_METADATA_KEYS.size) {
    throw untrustedRuntimeError();
  }
  const metadata: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (reasonCode === 'ai-content-filter-blocked' && !['rule_id', 'failure_stage', 'content_part'].includes(key)) throw untrustedRuntimeError();
    if (key === 'rule_id' || key === 'failure_stage' || key === 'content_part') {
      const allowed = key === 'rule_id' ? ['pem-private-key', 'github-classic-pat']
        : key === 'failure_stage' ? ['input', 'output']
          : ['system', 'message', 'message_part', 'history', 'tool_name', 'tool_arguments', 'tool_result', 'tool_definition', 'tool_schema', 'text_options', 'response_schema', 'text', 'text_item'];
      if (reasonCode !== 'ai-content-filter-blocked' || typeof entry !== 'string' || !allowed.includes(entry)) throw untrustedRuntimeError();
      metadata[key] = entry; continue;
    }
    if (key === 'action_hint') {
      const configHint = reasonCode === 'ai-config-invalid'
        && (entry === 'configure_azure_model_deployment' || entry === 'configure_bedrock_model_invocation');
      const uncertainTurn = (
        reasonCode === 'ai-stream-broken'
        || reasonCode === 'ai-provider-timeout'
        || reasonCode === 'ai-provider-unavailable'
      ) && entry === 'confirm_outcome_and_charges_before_new_request';
      const providerQuota = reasonCode === 'ai-provider-rate-limited'
        && entry === 'replenish_provider_balance_or_adjust_quota';
      const outputBudget = reasonCode === 'ai-text-output-incomplete'
        && entry === 'review_text_output_budget';
      if (!configHint && !uncertainTurn && !providerQuota && !outputBudget) {
        throw untrustedRuntimeError();
      }
      metadata[key] = entry;
      continue;
    }
    if (key === 'integration_reason') {
      if (isIntegrationOwnerReasonMetadata(reasonCode, entry)) metadata[key] = entry;
      continue;
    }
    if (!ADMITTED_REASON_METADATA_KEYS.has(key)
      || typeof entry !== 'string'
      || entry.length === 0
      || entry.length > 2048
      || entry.trim() !== entry
      || /[\u0000-\u001f\u007f]/u.test(entry)) {
      throw untrustedRuntimeError();
    }
    metadata[key] = entry;
  }
  return Object.freeze(metadata);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

function safeAgentAvatarUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:'
      && parsed.username === ''
      && parsed.password === ''
      && parsed.search === ''
      && parsed.hash === ''
      && (parsed.port === '' || parsed.port === '443')
      && parsed.hostname !== 'localhost'
      && !parsed.hostname.endsWith('.localhost')
      && !parsed.hostname.endsWith('.local')
      && !parsed.hostname.endsWith('.internal')
      && !/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(parsed.hostname)
      && !parsed.hostname.includes(':');
  } catch {
    return false;
  }
}

function exactText(value: unknown): string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 512) throw untrustedRuntimeError();
  return value;
}

function optionalExactText(value: unknown): string | null {
  if (value === null) return null;
  return exactText(value);
}

function validateJsonValue(value: unknown, depth = 0, budget = { nodes: 0 }): asserts value is NimiElectronLocalAppJson {
  budget.nodes += 1;
  if (depth > 32 || budget.nodes > 100_000) throw untrustedRuntimeError();
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateJsonValue(entry, depth + 1, budget);
    return;
  }
  if (!isPlainRecord(value)) throw untrustedRuntimeError();
  for (const entry of Object.values(value)) validateJsonValue(entry, depth + 1, budget);
}

function validateProjection(value: unknown): NimiElectronLocalAppRecord {
  if (!isPlainRecord(value)) throw untrustedRuntimeError();
  validateProjectionValue(value);
  return Object.freeze({ ...value }) as NimiElectronLocalAppRecord;
}

function validateProjectionValue(value: unknown): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateProjectionValue(entry);
    return;
  }
  if (!isPlainRecord(value)) throw untrustedRuntimeError();
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'speechAlignment') {
      try { validateNimiLocalAppSpeechAlignment(entry); } catch { throw untrustedRuntimeError(); }
      continue;
    }
    if (FORBIDDEN_PROJECTION_KEYS.has(key)) throw untrustedRuntimeError();
    validateProjectionValue(entry);
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function untrustedRuntimeError(): NimiElectronLocalAppHostError {
  return new NimiElectronLocalAppHostError('runtime-service-untrusted', false);
}

async function invokeWorldCreatorRecord(call: () => Promise<NativeLocalAppOutcome>): Promise<NimiElectronLocalAppRecord> {
  return worldCreatorRecord(await invoke(call));
}
async function invokeWorldCreatorList(call: () => Promise<NativeLocalAppOutcome>): Promise<readonly NimiElectronLocalAppRecord[]> {
  const value = await invoke(call);
  if (!Array.isArray(value) || value.length > 500) throw untrustedRuntimeError();
  return Object.freeze(value.map(worldCreatorRecord));
}
function worldCreatorRecord(value: unknown): NimiElectronLocalAppRecord {
  if (!isPlainRecord(value) || typeof value.id !== 'string' || !value.id) throw untrustedRuntimeError();
  validateJsonValue(value);
  const { core, profile, ...frame } = value;
  const frameKeys = ['id', 'schemaVersion', 'contentRevision', 'contentHash', 'origin', 'createdAt', 'updatedAt',
    'creatorId', 'worldId', 'visibility', 'lorebookDeclaration', 'worldEntityRef', 'validity', 'materializationReadiness', 'sourceHash',
    'kind', 'sourceEntityId', 'targetEntityId', 'type'];
  if (Object.keys(frame).some(key => !frameKeys.includes(key))) throw untrustedRuntimeError();
  validateProjectionValue(frame);
  const source = profile ?? core;
  if (isPlainRecord(source) && isPlainRecord(source.assets) && source.assets.externalRefs !== undefined) {
    validateProjectionValue(source.assets.externalRefs);
  }
  return Object.freeze({ ...value }) as NimiElectronLocalAppRecord;
}

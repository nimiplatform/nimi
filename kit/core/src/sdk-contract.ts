export { parseRealmMediaDelivery } from '@nimiplatform/sdk/realm';
export { NIMI_PRESENTATION_ASSET_MAX_BYTES, isNimiLocalAppAgentAvatarUrl } from '@nimiplatform/sdk/app';
export type {
  HabitatSpecV1,
  NimiLocalAppLifeSpaceShell,
  NimiLifeSpaceEventMutation,
  NimiLifeSpaceMutationAck,
  NimiLifeSpaceSettingsUpdate,
  NimiLifeSpaceSnapshot,
  NimiLifeSpaceUpdateIntent,
} from '@nimiplatform/sdk/app';
// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-030
/**
 * `@nimiplatform/kit/core/sdk-contract`
 *
 * SDK to Kit boundary contract.
 *
 * Purpose
 * -------
 * Every Kit-to-SDK consumption boundary references this file, never
 * `@nimiplatform/sdk*` directly from Kit feature code. If the upstream SDK
 * changes a shape Kit depends on, the breakage surfaces at this contract file
 * instead of being scattered through feature modules.
 *
 * This file is not platform authority. SDK public surface admission remains in
 * `.nimi/spec/sdks/client-core.authority.yaml`; Runtime, Realm, and AI execution
 * authority remains in their owning specs and services. This file is the Kit
 * package-local SDK coupling surface.
 *
 * Active SDK surfaces consumed by Kit
 * -----------------------------------
 *
 *   @nimiplatform/sdk          — root facade
 *     - createNimiClient / NimiClient explicit composition
 *   @nimiplatform/sdk/runtime — Runtime type family, Scenario Job status and
 *       result projections, reason-code helpers, and Runtime Agent projections
 *   @nimiplatform/sdk/realm — realm typed surface
 *     - RealmModel, RealmHumanChatModule, and auth/realm helper values
 *     - resolveNimiRealmMediaUrl (chat/src/realm/attachments.ts)
 *   @nimiplatform/sdk/types — typed error envelope
 *     - NimiError and error helpers
 *   @nimiplatform/sdk/ai — canonical capability configuration, route-neutral
 *       effective selection facts, and Nimi-native text-generation developer experience
 *   @nimiplatform/sdk/features/conversation — conversation primitives
 *     - history windows, text accumulation, and stream snapshots
 *   @nimiplatform/sdk/features/generation — neutral Scenario identity and
 *       media request payload types; image/video/speech generation executes
 *       through the owner-driven Scenario job runner
 *   @nimiplatform/sdk/app — protected App and Desktop Open data surfaces
 *     - the single nominal NimiLocalAppAgentHandle projected by Runtime
 *     - bounded Local App Agent configure client types used by Agent Center
 *     - closed Desktop Open intent parser, renderer request parser, envelope
 *       composition, and result parser
 *
 * Re-export strategy
 * ------------------
 *  - Type-only re-exports keep this file React-free + runtime-safe
 *    (kit/core hard boundary preserved).
 *  - vNext removes the SDK platform singleton. Kit feature code must receive
 *    Runtime/Realm/App surfaces explicitly.
 *  - Runtime classes, enums, error helpers, and active AI helper functions are
 *    value exports because Kit feature code invokes them directly.
 *  - Kit chat uses `@nimiplatform/sdk/ai` and
 *    `@nimiplatform/sdk/features/conversation` for non-authoritative text
 *    generate/stream helpers and text-turn stream assembly; Kit maps the
 *    resulting events into reusable conversation headless events.
 *  - Kit generation keeps request/result contracts and owner-scoped voice
 *    references; image/video/speech media capabilities submit owner-driven
 *    Scenario jobs through the SDK typed runners.
 *
 * Dynamic-import rule
 * -------------------
 *  Kit chat may lazy-load this contract file to defer platform-client wiring
 *  until the runtime adapter is invoked. New dynamic SDK imports inside Kit
 *  must target this file or be admitted explicitly before implementation.
 *
 * Review rule
 * -----------
 *  New Kit SDK consumption must add or reuse exports here, keep feature modules
 *  free of direct `@nimiplatform/sdk*` imports, and update the relevant Kit
 *  boundary tests.
 */

// --- Root facade ------------------------------------------------------------
export {
  createNimiClient,
  createNimiLocalAppRuntimeScenarioJobClient,
} from '@nimiplatform/sdk';
export type {
  NimiClientConfig,
  NimiLocalAppClient,
  NimiLocalAppScenarioJobSpec,
  NimiLocalAppExecutionInterruption,
  NimiLocalAppVisionLocateResult,
  NimiLocalAppVisionLocation,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
  NimiLocalAppTextTurnSpecInput,
  NimiLocalAppTextOutputItem,
} from '@nimiplatform/sdk';
export {
  validateNimiAppTextConfigCapture,
  validateNimiLocalAppTextInput,
  validateNimiLocalAppTextSpecInput,
  validateNimiLocalAppTextOutputItems,
  validateNimiLocalAppReasoningContinuityCarrier,
} from '@nimiplatform/sdk/app';
export {
  createNimiLocalAppAIConsumptionClient,
  createNimiLocalAppAIConfigClient,
  createNimiAppRuntimeStorageClient,
  createNimiLocalAppAssetsClient,
} from '@nimiplatform/sdk/app';
export type { NimiLocalAppAIConsumptionClient, NimiLocalAppAssetBody } from '@nimiplatform/sdk/app';
export {
  createNimiCloudAIConfigCapabilityIntent,
  createNimiExternalAIConfigCapabilityIntent,
  createNimiLocalAIConfigCapabilityIntent,
  runtimeAIConfigStructToJson,
  parseNimiVerificationState,
  parseNimiCloudModelTargetSource,
  parseNimiMediaInputRole,
  parseNimiMediaKind,
  parseNimiMediaCarrierMode,
  parseNimiImageControlType,
  projectPlainCloudModelTarget,
  toRuntimeCloudModelTarget,
  projectPlainCapabilityProfile,
  validateMediaInputItem,
  toRuntimeMediaInputItem,
  fromRuntimeMediaInputItem,
} from '@nimiplatform/sdk/ai';
export type {
  NimiCapabilityAIConfig,
  NimiCapabilityAIConfigIntent,
  NimiAIConfigEffectiveSelection,
  NimiTextReplayCompatibility,
  NimiAIConfigLocalLoadoutOption,
  NimiAIConfigCloudConnectorOption,
  NimiAIConfigCloudTargetOption,
  NimiAIConfigExternalAdapterKind,
  NimiAIConfigExternalExecutorOption,
  NimiAIConfigExternalLocality,
  NimiAIConfigExternalResource,
  NimiAIConfigExternalTargetOption,
  NimiAIConfigOptionsQuery,
  NimiAIConfigOptionsResult,
  NimiAIConfigOverwriteInput,
  NimiAIConfigOverwriteResult,
  NimiAIConfigQuery,
  NimiAIConfigRecord,
  NimiAIConfigSeedSlotSpec,
  NimiAIConfigSeedInput,
  NimiAIConfigSeedResult,
  NimiAIConfigDeleteSlotInput,
  NimiAIConfigDeleteSlotResult,
  NimiAppAIConfigSelection,
  NimiRoutePolicyConstraint,
  NimiAIConfigSnapshot,
  NimiSharedLocalAgentCapabilityParticipation,
  NimiSharedLocalAgentAIConfigSnapshot,
  NimiSharedLocalAgentAIConfigOverwriteResult,
  NimiSharedLocalAgentAIConfigOptionsQuery,
  NimiSharedLocalAgentAIConfigOptionsResult,
  NimiSharedLocalAgentPresetVoiceOption,
  NimiCloudAIConfigCapabilityInput,
  NimiExternalAIConfigCapabilityInput,
  NimiPortableAppAIConfig,
  NimiPortableAppAIConfigIntent,
  NimiVerificationState,
  NimiCloudModelTargetSource,
  NimiConnectorModelListMode,
  NimiCloudModelTarget,
  NimiCloudModelTargetInput,
  NimiPortableCloudModelTarget,
  NimiPortableCloudModelTargetInput,
  NimiMediaInputRole,
  NimiMediaKind,
  NimiMediaCarrierMode,
  NimiImageControlType,
  NimiWorldImageProjection,
  NimiCapabilityFieldMode,
  NimiVoiceReferenceKind,
  NimiMusicScoreFormat,
  NimiMusicProfileScoreConditioning,
  NimiMusicProfileTranscriptionPart,
  NimiMusicProfileTranscriptionFormat,
  NimiMediaInputRef,
  NimiMediaAudioFrameRange,
  NimiMediaInputAttributes,
  NimiMediaInputItem,
  NimiMediaRoleCapability,
  NimiTextCapabilityProfile,
  NimiImageCapabilityProfile,
  NimiVideoCapabilityProfile,
  NimiEmbedCapabilityProfile,
  NimiSpeechCapabilityProfile,
  NimiRealtimeCapabilityProfile,
  NimiMusicCapabilityProfile,
  NimiCapabilityProfileDetail,
  NimiCapabilityProfile,
} from '@nimiplatform/sdk/ai';

// --- Runtime type family ----------------------------------------------------
// `Runtime` and `ScenarioJobStatus` are runtime values, not type-only.
export {
  NIMI_RUNTIME_REASON_CODES,
  Runtime,
  getNimiRuntimeScenarioJobTerminalStatusFromError,
  getNimiRuntimeReasonCodeMessage,
  toNimiRuntimeVoiceReference,
  runNimiRuntimeScenarioJob,
  observeNimiRuntimeScenarioJob,
} from '@nimiplatform/sdk/runtime';
export {
  NIMI_RUNTIME_AGENT_RESOLVED_STATUS_CUE_MOODS,
  withNimiRuntimeIdempotencyMetadata,
} from '@nimiplatform/sdk/runtime';
export {
  NIMI_CHATGPT_PLAN_USAGE_URL,
  NIMI_LOCAL_OUTCOME_UNCERTAIN_ACTION_HINT,
  NIMI_OUTCOME_UNCERTAIN_ACTION_HINT,
  isLocalOutcomeUnknownError,
  isOutcomeUncertainError,
  nimiProviderUsesChatGPTPlan,
} from '@nimiplatform/sdk/runtime';
export {
  ExecutionMode,
  ImageControlType,
  MediaInputRole,
  MediaKind,
  MusicScoreFormat, MusicScoreConditioning, MusicGenerationTermination, MusicScoreOrigin,
  MusicTranscriptionFormat, MusicTranscriptionPart, MusicTranscriptionCompleteness,
  VoiceConversionLengthRelation, VoiceConvertSourceKind,
  AudioInstrumentPartKind, CanonicalChannelMode,
  FinishReason,
  LocalAppSessionState,
  ScenarioJobEventType,
  ScenarioJobStatus,
  ScenarioType,
  getRuntimeWireCodec,
} from '@nimiplatform/sdk/runtime/generated';
export type {
  NimiRuntimeAgentAutonomySnapshot,
  NimiRuntimeAgentResolvedStatusCueMood,
  NimiRuntimeScenarioArtifact,
  NimiScenarioJobClient,
  NimiRuntimeScenarioJob,
  NimiRuntimeScenarioJobClient,
  NimiProtectedLocalScenarioJobClient,
  NimiRuntimeScenarioJobResult,
  NimiRuntimeScenarioJobObservation,
  NimiRuntimeSpeechVoiceReference,
} from '@nimiplatform/sdk/runtime';

// --- Realm type family ------------------------------------------------------
export type {
  RealmHumanChatModule,
  NimiRealmAuthTokens,
  NimiRealmOAuthLoginInput,
  NimiRealmOAuthLoginResult,
} from '@nimiplatform/sdk/realm';
export type { RealmPublicGeneratedClient } from '@nimiplatform/sdk/realm';
export type { RealmModel } from '@nimiplatform/sdk/realm/generated';
export {
  NIMI_REALM_OAUTH_LOGIN_STATE,
  NIMI_REALM_OAUTH_PROVIDER,
  normalizeNimiRealmAuthTokens,
  normalizeNimiRealmOAuthLoginResult,
  readNimiRealmOAuthLoginTokens,
  resolveNimiRealmMediaUrl,
  toNimiRealmAuthUserRecord,
} from '@nimiplatform/sdk/realm';

// --- Typed error envelope ---------------------------------------------------
export type { NimiError, NimiExecutionDiagnostic, NimiRejectionLayer } from '@nimiplatform/sdk/types';
export {
  asNimiError,
  createNimiError,
  isNimiError,
  extractNimiErrorFields,
  parseNimiRejectionLayer,
  readNimiExecutionDiagnostic,
  validateNimiExecutionDiagnostic,
  ReasonCode,
} from '@nimiplatform/sdk/types';
export { AiVideoPixelFormat } from '@nimiplatform/sdk/runtime/wire-types';
export { AppActivityOpenLaunchSourceClass } from '@nimiplatform/sdk/runtime/wire-types';

// --- Nimi AI developer-experience primitives --------------------------------
export {
  FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS,
  coerceNimiAITextGenerationParams,
  collectNimiTextStream,
  createNimiRuntimeAIModel,
  createNimiRuntimeEmbeddingClient,
  validateAIConfigSlotId,
  validateAppAIConfigSelection,
  validateRoutePolicyConstraint,
} from '@nimiplatform/sdk/ai';
export type {
  NimiAITextGenerationParameterSet,
  NimiAiModel,
  NimiGenerateTextRequest,
  NimiGenerateTextResult,
  NimiRuntimeAIScenarioClient,
  NimiRuntimeEmbeddingScenarioClient,
  NimiRuntimeAIModelOptions,
  NimiRuntimeAIReasoningOptions,
} from '@nimiplatform/sdk/ai';
export {
  extractNimiRuntimeSpeechTranscriptionOutput,
  extractNimiRuntimeSpeechSynthesisOutput,
  buildNimiRuntimeScenarioJobIdentity,
  runNimiRuntimeImageGeneration,
  runNimiRuntimeSpeechSynthesis,
  runNimiRuntimeSpeechTranscription,
  runNimiRuntimeVideoGeneration,
} from '@nimiplatform/sdk/features/generation';
export type {
  NimiRuntimeVideoGenerationOptions,
} from '@nimiplatform/sdk/features/generation';
export type {
  NimiFinishReason,
  NimiJsonObject,
  NimiJsonValue,
  NimiMessage,
  NimiMessagePart,
  NimiMessageRole,
  NimiModelRef,
  NimiRunEvent,
  NimiTextOutputItem,
  NimiTextTurnItem,
  NimiUsage,
} from '@nimiplatform/sdk/contracts';
export {
  dataPart,
  textPart,
} from '@nimiplatform/sdk/contracts';
export type {
  BeginLoginResponse,
  CompleteLoginResponse,
  GetAccountSessionStatusResponse,
  InvokeRealmUnaryResponse,
  LogoutResponse,
  SwitchAccountResponse,
} from '@nimiplatform/sdk/runtime/generated';
export type {
  LocalAppAssetRecord,
  OpenLocalAppSessionResponse,
  ReadLocalAppAssetResponse,
  WriteLocalAppAssetRequest,
  WriteLocalAppAssetResponse,
  ListVoiceAssetsRequest,
  ListVoiceAssetsResponse,
  RuntimeTypedCallOptions,
  ScenarioJob,
  SubmitScenarioJobRequest,
} from '@nimiplatform/sdk/runtime/generated';
export {
  AccountReasonCode,
  AccountSessionState,
  ReasonCode as RuntimeReasonCode,
  RoutePolicy,
  RoutePolicyConstraint,
  VoiceAssetStatus,
  VoiceCreationSource,
  VoiceReferenceKind,
} from '@nimiplatform/sdk/runtime/generated';
export {
  NIMI_CONVERSATION_SESSION_COMPLETION_RESERVE,
  NIMI_CONVERSATION_SESSION_HISTORY_BUDGET,
  buildNimiConversationHistoryWindow,
  buildNimiConversationHistoryWindowResult,
  buildNimiConversationHistoryMessages,
  estimateNimiConversationMessageChars,
  estimateNimiConversationTokenEstimateFromChars,
  estimateNimiConversationTokens,
  measureNimiConversationHistoryWindow,
} from '@nimiplatform/sdk/features/conversation';
export type {
  NimiConversationHistoryBudget,
  NimiConversationHistoryMessageInput,
  NimiConversationHistoryTokenCounter,
  NimiConversationHistoryWindowMeasurement,
  NimiConversationHistoryWindowResult,
  NimiConversationMessage,
  NimiConversationTextAccumulatorSnapshot,
} from '@nimiplatform/sdk/features/conversation';

// --- Protected App Agent + Desktop Open data surfaces ----------------------
export {
  createNimiAgentRealtimeRuntimeClient,
  validateNimiLocalAppSpeechAlignment,
  createNimiAiRealtimeRuntimeClient,
  createNimiVisualSessionRuntimeShell,
  type NimiVisualSessionShell,
  createNimiLocalAppAIConsumptionRuntimeClient,
  createNimiLocalAppAgentConfigureRuntimeShell,
  createNimiLocalAppAgentReferencesClient,
  createNimiLocalAppAgentReferencesRuntimeClient,
  createNimiLocalAppAgentIntroductionRuntimeClient,
  createNimiLocalAppConversationRuntimeClient,
  createNimiLocalAppEmbodimentRuntimeClient,
  createNimiLocalAppActivityRuntimeShell,
  runNimiLocalAppActivityOpen,
  NIMI_APP_ACTIVITY_LAUNCH_FAILURE_GRACE_MS,
  createNimiAppActivityView,
  createNimiLocalAppVoiceAssetsRuntimeClient,
  createNimiRealmChatRuntimeClient,
  createNimiRealmRealtimeRuntimeClient,
  NIMI_DESKTOP_OPEN_RESULT_REASON_CODES,
  NIMI_DESKTOP_OPEN_SCHEMA_VERSION,
  NIMI_DESKTOP_OPEN_SOURCE_HOSTS,
  NimiDesktopOpenIntentParseError,
  composeNimiDesktopOpenIntentEnvelope,
  createNimiDesktopOpenRequestId,
  isNimiDesktopOpenResultReasonCode,
  isNimiDesktopOpenSourceHost,
  parseNimiDesktopOpenIntent,
  parseNimiDesktopOpenIntentEnvelope,
  parseNimiDesktopOpenRendererRequest,
  parseNimiDesktopOpenResult,
  safeParseNimiDesktopOpenIntentEnvelope,
} from '@nimiplatform/sdk/app';
export { createNimiLocalAppAIConfigRuntimeClient } from '@nimiplatform/sdk/ai';
export type {
  ComposeNimiDesktopOpenIntentEnvelopeInput,
  NimiDesktopOpenAcceptedResult,
  NimiDesktopOpenAppsIntent,
  NimiDesktopOpenAppsSection,
  NimiDesktopOpenExploreIntent,
  NimiDesktopOpenExploreProductIntent,
  NimiDesktopOpenExploreSection,
  NimiDesktopOpenIntent,
  NimiDesktopOpenIntentEnvelope,
  NimiDesktopOpenIntentKind,
  NimiDesktopOpenIntentParseResult,
  NimiDesktopOpenParseReasonCode,
  NimiDesktopOpenRejectedResult,
  NimiDesktopOpenRejectedActionHint,
  NimiDesktopOpenRendererRequest,
  NimiDesktopOpenResult,
  NimiDesktopOpenResultReasonCode,
  NimiDesktopOpenRuntimeConfigAction,
  NimiDesktopOpenRuntimeConfigIntent,
  NimiDesktopOpenRuntimeConfigPage,
  NimiDesktopOpenSettingsIntent,
  NimiDesktopOpenIntegrationsIntent,
  NimiDesktopOpenPartnerConversationIntent,
  NimiDesktopOpenSettingsSection,
  NimiDesktopOpenSourceHost,
  NimiAgentRealtimeClient,
  NimiAgentRealtimeEvent,
  NimiAgentRealtimeInput,
  NimiLocalAppAgentAutonomyProjection,
  NimiLocalAppAgentAutonomyMode,
  NimiLocalAppAgentConfigureClient,
  NimiLocalAppAgentConversationContextProjection,
  NimiLocalAppConversationContextUpdateInput,
  NimiDisplaySelection,
  NimiLocalAppEmbodimentClient,
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentReference,
  NimiLocalAppAgentPresentationFormat,
  NimiLocalAppAgentPresentationIntent,
  NimiLocalAppAgentPresentationProfile,
  NimiLocalAppAgentPresentationProjection,
  NimiLocalAppConversationClient,
  NimiLocalAppConversationEvent,
  NimiLocalAppConversationInputPart,
  NimiLocalAppConversationMessage,
  NimiLocalAppConversationSnapshot,
  NimiRealtimeAudioFormat,
  NimiRealtimeControlStatus,
  NimiRealtimeEventEnvelope,
  NimiRealtimeOperationResult,
  NimiRealtimeSubscription,
} from '@nimiplatform/sdk/app';

export { validateNimiLocalAppSpeechTranscript } from '@nimiplatform/sdk/app';
export { parseNimiDocumentLayout, parseNimiDocumentOcr, type NimiDocumentLayout, type NimiDocumentOcr } from '@nimiplatform/sdk/app';
export { validateNimiLocalAppHandLandmarks, type NimiLocalAppHandLandmarks, validateNimiLocalAppSpeakerEmbedding, validateNimiLocalAppSpeakerEmbedSpec } from '@nimiplatform/sdk/app';
export type { NimiLocalAppSpeakerEmbedding } from '@nimiplatform/sdk/app';
export type { NimiLocalAppSpeechTranscript } from '@nimiplatform/sdk/app';
export { validateNimiLocalAppAudioSeparation } from '@nimiplatform/sdk/app';
export { validateNimiLocalAppArtifactUploadShellInput, validateNimiLocalAppArtifactUploadResult } from '@nimiplatform/sdk/app';
export { isNimiLocalAppByteView, copyNimiLocalAppBytes, exactNimiLocalAppBytes } from '@nimiplatform/sdk/app';
export type { NimiLocalAppArtifactUploadShellInput, NimiLocalAppArtifactUploadResult, NimiLocalAppCanonicalAudioPreparation, NimiLocalAppAudioInfo } from '@nimiplatform/sdk/app';
export type { NimiLocalAppAudioSeparation, NimiLocalAppAudioInstrumentPart, NimiLocalAppAudioInstrumentPartKind } from '@nimiplatform/sdk/app';
export { SpeechTranscriptStatus } from '@nimiplatform/sdk/runtime';

export type {
  NimiLocalAppImageGenerateSpec,
  NimiLocalAppScenarioArtifact,
  NimiLocalAppScenarioExecuteResult,
  NimiLocalAppScenarioExecuteShellSpec,
  NimiLocalAppScenarioExecuteSpec,
  NimiLocalAppScenarioJob,
  NimiLocalAppScenarioJobEvent,
  NimiLocalAppScenarioJobGetResult,
  NimiLocalAppScenarioJobSubmitOptions,
  NimiLocalAppScenarioJobSubmitResult,
  NimiLocalAppScenarioTimestamp,
  NimiLocalAppStandardShell,
  NimiLocalAppVoiceAsset,
} from '@nimiplatform/sdk/app';
export { validateNimiLocalAppTextAnnotationResult } from '@nimiplatform/sdk/app';
export type { NimiLocalAppTextAnnotationResult, NimiLocalAppTextAnnotationDocument, NimiLocalAppTextAnnotationToken } from '@nimiplatform/sdk/app';

export { validateNimiLocalAppMusicGenerateSpec, validateNimiLocalAppMusicGeneration, type NimiLocalAppMusicGenerateSpec, type NimiLocalAppMusicGeneration } from '@nimiplatform/sdk/app';

export { projectReasoningInputCapabilities, projectStructuredOutputCapabilities } from '@nimiplatform/sdk/ai';
export { validateNimiLocalAppMusicTranscribeSpec, validateNimiLocalAppMusicTranscription, type NimiLocalAppMusicTranscribeSpec, type NimiLocalAppMusicTranscription } from '@nimiplatform/sdk/app';
export { validateNimiLocalAppVoiceConvertSpec, validateNimiLocalAppVoiceConversion, type NimiLocalAppVoiceConvertSpec, type NimiLocalAppVoiceConversion, type NimiLocalAppVoiceConvertTargetVoice, type NimiLocalAppVoiceConvertSource, type NimiVoiceConvertSourceKind, type NimiVoiceConvertTargetKind, type NimiVoiceConversionLengthRelation } from '@nimiplatform/sdk/app';
export {
  nimiLocalAppTextDecideSpecFromShell,
  validateNimiLocalAppTextDecideOutput,
  validateNimiLocalAppTextDecideShellSpec,
  type NimiLocalAppScenarioExecuteOptions,
  type NimiLocalAppTextDecideOutput,
  type NimiLocalAppTextDecideResult,
  type NimiLocalAppTextDecideShellSpec,
  type NimiLocalAppTextDecideSpec,
} from '@nimiplatform/sdk/app';

export { createNimiLocalAppAgentWorkClient, createNimiLocalAppAgentWorkRuntimeClient, validateNimiLocalAppAgentWorkStart, validateNimiLocalAppAgentWorkScope, validateNimiLocalAppAgentWorkToolResult, validateNimiLocalAppAgentWorkSubscribe } from '@nimiplatform/sdk';
export type { NimiLocalAppAgentWorkClient, NimiLocalAppAgentWorkShell, NimiLocalAppAgentWorkStartInput, NimiLocalAppAgentWorkScope, NimiLocalAppAgentWorkSubscribeInput, NimiLocalAppAgentWorkToolResultInput } from '@nimiplatform/sdk';

export { createNimiLocalAppIntegrationClient, createNimiLocalAppIntegrationRuntimeClient, createNimiLocalAppIntegrationRuntimeShell, validateNimiLocalAppIntegrationInput } from '@nimiplatform/sdk';
export type { NimiLocalAppIntegrationClient, NimiLocalAppIntegrationShell, NimiLocalAppIntegrationMethod, NimiIntegrationConnectionConfig, NimiIntegrationConnectionSetup, NimiIntegrationStartConnectionSetupInput, NimiIntegrationGetConnectionSetupInput, NimiIntegrationSubmitConnectionSetupInput, NimiIntegrationCancelConnectionSetupInput } from '@nimiplatform/sdk';

export { createNimiLocalAppWorldCoreClient, createNimiLocalAppActivityClient } from '@nimiplatform/sdk';

export type { NimiAppActivityRecord, NimiLocalAppActivityClient, NimiAppActivityView, NimiAppActivityViewSnapshot } from '@nimiplatform/sdk/app';

export type { NimiLocalAppAgentIntroduction, NimiLocalAppAgentIntroductionTopic, NimiLocalAppAgentIntroductionClient } from '@nimiplatform/sdk/app';

export type { NimiLocalAppAgentAutonomyConfig, NimiLocalAppConversationFollowUpCancelInput, NimiLocalAppAgentLife, NimiLocalAppAgentLifeFrame, } from '@nimiplatform/sdk/app';

export type { NimiLocalAppConversationState, NimiLocalAppConversationAction, NimiLocalAppConversationLiveAction, NimiLocalAppConversationLiveTool, NimiLocalAppConversationTurn, NimiLocalAppConversationVoice } from '@nimiplatform/sdk/app';
export type {
  NimiLocalAppConversationQuoteInput,
  NimiLocalAppConversationQuote,
  NimiLocalAppConversationMessageReadInput,
  NimiLocalAppConversationMessageReadResult,
  NimiLocalAppConversationMessageReadWindow,
} from '@nimiplatform/sdk/app';
export { validateNimiLocalAppConversationQuoteInput, projectNimiLocalAppConversationMessageReadResult } from '@nimiplatform/sdk/app';

// Realm remains the owner of rendition identity, policy and delivery URLs.
export type MediaDeliveryDto = import('@nimiplatform/sdk/realm').RealmModel<'MediaDeliveryDto'>;
export type MediaImageSetDto = import('@nimiplatform/sdk/realm').RealmModel<'MediaImageSetDto'>;
export type MediaImageFamilyDto = import('@nimiplatform/sdk/realm').RealmModel<'MediaImageFamilyDto'>;
export type MediaImageSourceDto = import('@nimiplatform/sdk/realm').RealmModel<'MediaImageSourceDto'>;
export type MediaVideoDto = import('@nimiplatform/sdk/realm').RealmModel<'MediaVideoDto'>;
export type MediaDeliveryStateDto = import('@nimiplatform/sdk/realm').RealmModel<'MediaDeliveryStateDto'>;

// Shared remote-session orchestration consumes the same public SDK contracts.
export { prepareRuntimeClientLogin, completeRuntimeClientLogin, restoreRuntimeClientSession, readRuntimeClientSource, isRuntimeClientRedirectUri, matchesRuntimeClientCallback } from '@nimiplatform/sdk/realm/runtime-client';
export type { RuntimeClientIdentity, RuntimeClientLoginOptions, RuntimeClientLoginTransaction, RuntimeClientSession } from '@nimiplatform/sdk/realm/runtime-client';
// Defer loading the heavy Runtime protobuf + WebRTC carrier until post-login connection starts.
export async function connectRemoteRuntime(
  ...args: Parameters<typeof import('@nimiplatform/sdk/runtime/remote').connectRemoteRuntime>
): ReturnType<typeof import('@nimiplatform/sdk/runtime/remote').connectRemoteRuntime> {
  const { connectRemoteRuntime: connect } = await import('@nimiplatform/sdk/runtime/remote');
  return connect(...args);
}
export type { RemoteRuntimeAppConnection, RemoteRuntimeConnectOptions } from '@nimiplatform/sdk/runtime/remote';

export type { NimiLocalAppAssetsClient } from '@nimiplatform/sdk/app';
export type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export { createNimiAppPersonaMediaRuntimeClient, validatePersonaMedia, validatePersonaMediaTarget, validatePersonaReadiness, createNimiAppCharacterDiscoveryRuntimeClient, validateNimiAppCharacterQuery, validateNimiAppCharacterConnect } from '@nimiplatform/sdk/app';
export type { NimiAppCharacterDiscoveryShell, NimiAppPersonaMediaShell } from '@nimiplatform/sdk/app';

export { validateAIConfigRecord } from '@nimiplatform/sdk/ai';
export {
  createNimiLocalAppAgentSessionClient,
  type NimiLocalAppAgentSessionClient,
  type NimiLocalAppAgentSessionShell,
  type NimiLocalAppAgentSessionStreamNext,
} from '@nimiplatform/sdk/app';

export {
  NIMI_HOST_LOCALES,
  NimiHostLocaleParseError,
  isNimiHostLocale,
  parseNimiHostLocale,
  parseNimiHostLocaleResult,
  readNimiHostLocale,
  resolveNimiStartupLocale,
} from '@nimiplatform/sdk/app';
export type {
  NimiHostLocale,
  NimiHostLocaleResult,
  NimiHostLocaleSource,
  ResolveNimiStartupLocaleInput,
} from '@nimiplatform/sdk/app';

export { parseNimiAppRerankSpec, parseNimiAppRerankOutput, type NimiAppRerankSpec, type NimiAppRerankOutput } from '@nimiplatform/sdk/app';
export {
  validateNimiLocalAppScenarioSpec,
  projectNimiLocalAppScenarioExecuteResult,
  projectNimiLocalAppScenarioJobSubmitResult,
  projectNimiLocalAppScenarioJobGetResult,
  projectNimiLocalAppScenarioJobEnvelope,
  projectNimiLocalAppScenarioJob,
  projectNimiLocalAppScenarioArtifacts,
  projectNimiLocalAppArtifactReadResult,
  projectNimiLocalAppVoiceAsset,
  projectNimiLocalAppVoiceAssetsListResult,
  projectNimiLocalAppScenarioJobEvent,
  projectNimiLocalAppTextTurnEvent,
  validateNimiLocalAppAIConfigCapabilities,
  validateNimiLocalAppAIConfigOptionsQuery,
  validateNimiLocalAppAIConfigSeedInput,
  validateNimiLocalAppAIConfigDeleteSlotInput,
  projectNimiLocalAppAIConfigSnapshot,
  projectNimiLocalAppAIConfigOverwrite,
  projectNimiLocalAppAIConfigOptions,
  projectNimiLocalAppAIConfigSeed,
  projectNimiLocalAppAIConfigDeleteSlot,
  projectNimiLocalAppSharedAgentAIConfigSnapshot,
  projectNimiLocalAppSharedAgentAIConfigOverwrite,
  projectNimiLocalAppSharedAgentAIConfigOptions,
  validateNimiLocalAppConversationInputParts,
  projectNimiLocalAppConversationEvent,
  projectNimiLocalAppConversationSnapshot,
  validateNimiAppActivityPutInput,
  validateNimiAppActivityListInput,
  validateNimiAppActivityShellPutInput,
  validateNimiAppActivityShellListInput,
} from '@nimiplatform/sdk/app';
export type {
  NimiLocalAppAIConfigIntentInput,
  NimiLocalAppVoiceAssetsListInput,
  NimiLocalAppVoiceAssetsListResult,
  NimiLocalAppVideoFaceSwapSummary,
  NimiLocalAppFaceTrackSummary,
} from '@nimiplatform/sdk/app';

export {
  modelConfigCapabilityFallbackLabel,
  modelConfigCapabilityPosture,
  modelConfigReasoningSelection,
  type ModelConfigReasoningLevel,
  modelConfigHasExactCloudTarget,
  modelConfigHasExactExternalTarget,
  modelConfigJsonHasExactCloudTarget,
  modelConfigMissingRequiredFeatures,
  type ModelConfigCapabilityPosture,
} from '@nimiplatform/sdk/ai';

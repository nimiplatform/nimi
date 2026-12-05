import { createNimiError } from '../../types';
export type { NimiLocalAppTextMessage, NimiLocalAppTextPart, NimiLocalAppTextImageMime, NimiLocalAppTextMediaMime, NimiLocalAppTextTurnItem, NimiLocalAppTextOutputItem, NimiLocalAppFunctionTool, NimiLocalAppToolCall } from './local-app-text.js';
export {
  validateLocalAppTextInput as validateNimiLocalAppTextInput,
  projectLocalAppTextItems as validateNimiLocalAppTextOutputItems,
  projectLocalAppContinuity as validateNimiLocalAppReasoningContinuityCarrier,
} from './local-app-text.js';
export {
  createNimiLocalAppAIConsumptionClient,
  validateNimiLocalAppSpeakerEmbedSpec,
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
  type NimiLocalAppAIConsumptionClient,
  type NimiLocalAppVoiceAssetsListInput,
  type NimiLocalAppVoiceAssetsListResult,
} from './local-app-runtime-platform-ai.js';
export {
  validateNimiLocalAppTextCandidateInput,
  projectNimiLocalAppTextCandidateResult,
} from './local-app-text-candidate.js';
export {
  createNimiLocalAppAIConfigClient,
  validateCapabilityIntents as validateNimiLocalAppAIConfigCapabilities,
  validateOptionsQuery as validateNimiLocalAppAIConfigOptionsQuery,
  projectAppAIConfigSnapshot as projectNimiLocalAppAIConfigSnapshot,
  projectAppAIConfigOverwrite as projectNimiLocalAppAIConfigOverwrite,
  projectAppAIConfigOptions as projectNimiLocalAppAIConfigOptions,
  type NimiLocalAppAIConfigIntentInput,
} from './local-app-runtime-platform-ai-config.js';
export {
  projectSharedAIConfigSnapshot as projectNimiLocalAppSharedAgentAIConfigSnapshot,
  projectSharedAIConfigOverwrite as projectNimiLocalAppSharedAgentAIConfigOverwrite,
  projectSharedAIConfigOptions as projectNimiLocalAppSharedAgentAIConfigOptions,
} from './local-app-runtime-platform-configure.js';
export {
  validateNimiLocalAppConversationInputParts,
  projectNimiLocalAppConversationEvent,
  projectNimiLocalAppConversationSnapshot,
} from './local-app-runtime-platform-conversation.js';
export { createNimiAppRuntimeStorageClient } from './local-app-runtime-platform-protected-operations.js';
export { createNimiLocalAppAssetsClient } from './local-app-runtime-platform-assets.js';
import {
  validateNimiAppInventoryEntry,
  validateNimiAppStatus,
} from './inventory-types.js';
import type { NimiAppScopeRef } from './app-scope.js';
import type {
  NimiAppInventoryEntry,
  NimiAppStatus,
  NimiAppTransport,
} from './inventory-types.js';

export {
  NIMI_HOST_LOCALES,
  NimiHostLocaleParseError,
  isNimiHostLocale,
  parseNimiHostLocale,
  parseNimiHostLocaleResult,
  readNimiHostLocale,
  resolveNimiStartupLocale,
} from './host-locale.js';
export type {
  NimiHostLocale,
  NimiHostLocaleResult,
  NimiHostLocaleSource,
  ResolveNimiStartupLocaleInput,
} from './host-locale.js';
export {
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
} from './desktop-open.js';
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
} from './desktop-open.js';
export {
  createRuntimeAccountMediatedDesktopProductRealmTransport,
  createRuntimeAccountMediatedDesktopSourceReadinessRealmTransport,
  createRuntimeAccountMediatedRealmTransport,
  NIMI_DESKTOP_PRODUCT_REALM_OPERATION_IDS,
  NIMI_DESKTOP_SOURCE_READINESS_REALM_OPERATION_IDS,
  type NimiDesktopProductRealmOperationID,
  type NimiDesktopSourceReadinessRealmOperationID,
  type RuntimeAccountMediatedRealmRuntime,
} from './runtime-account-realm.js';
export { createNimiLocalAppAgentReferencesClient } from './local-app-runtime-platform-agent-references.js';
export {
  createNimiLocalAppClient,
  validateNimiLocalAppConversationQuoteInput,
  projectNimiLocalAppConversationMessageReadResult,
  createNimiLocalAppAIConsumptionRuntimeClient,
  createNimiLocalAppRuntimeScenarioJobClient,
  createNimiLocalAppVoiceAssetsRuntimeClient,
  createNimiLocalAppConversationRuntimeClient,
  createNimiLocalAppAgentReferencesRuntimeClient,
  createNimiLocalAppEmbodimentClient,
  createNimiLocalAppEmbodimentRuntimeClient,
  createNimiLocalAppAgentConfigureRuntimeShell,
  createNimiAiRealtimeRuntimeClient,
  createNimiAgentRealtimeRuntimeClient,
  createNimiRealmChatRuntimeClient,
  createNimiRealmRealtimeRuntimeClient,
  projectNimiLocalAppPersonaCharacter,
  projectNimiLocalAppPersonaCharacterDeleteResult,
  projectNimiLocalAppPersonaCharacterList,
  toNimiLocalAppPersonaCharacterProfileInput,
  validateNimiLocalAppPersonaCharacterWriteInput,
} from './local-app-runtime-platform.js';
export {
  isNimiLocalAppAgentSelectorMismatchError,
} from './local-app-agent-selector-error.js';
export {
  createNimiLocalAppActivityClient,
  createNimiLocalAppActivityRuntimeShell,
  projectNimiAppActivityRecord,
  validateNimiAppActivityPutInput,
  validateNimiAppActivityListInput,
  validateNimiAppActivityShellPutInput,
  validateNimiAppActivityShellListInput,
  runNimiLocalAppActivityOpen,
  runtimeActivityChangeJson,
  runtimeActivityRecordJson,
  runtimeOpenResultJson,
  NIMI_APP_ACTIVITY_LAUNCH_FAILURE_GRACE_MS,
  NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE,
  type NimiAppActivityAgent,
  type NimiAppActivityChange,
  type NimiAppActivityFilter,
  type NimiAppActivityKind,
  type NimiAppActivityListInput,
  type NimiAppActivityOpenHandler,
  type NimiAppActivityOpenReason,
  type NimiAppActivityOpenRegistration,
  type NimiAppActivityOpenRequest,
  type NimiAppActivityOpenResult,
  type NimiAppActivityPage,
  type NimiAppActivityPutInput,
  type NimiAppActivityPutResult,
  type NimiAppActivityRecord,
  type NimiAppActivitySource,
  type NimiAppActivitySubscription,
  type NimiAppActivityTodoState,
  type NimiAppActivityUserView,
  type NimiLocalAppActivityClient,
  type NimiLocalAppActivityHostLaunch,
  type NimiLocalAppActivityRuntime,
  type NimiLocalAppActivityShell,
} from './local-app-runtime-platform-activity.js';
export {
  createNimiAppActivityView,
  matchesNimiAppActivityFilter,
  NimiAppActivityMergeState,
  type NimiAppActivityView,
  type NimiAppActivityViewOptions,
  type NimiAppActivityViewSnapshot,
  type NimiAppActivityViewStatus,
} from './local-app-runtime-platform-activity-view.js';
export {
  createNimiLocalAppAgentConfigureClient,
} from './local-app-runtime-platform-configure.js';
export type {
  NimiAppAuthMode,
  NimiAppAuthProjection,
  NimiAppAuthUnavailable,
  NimiAppLocalSessionProjection,
  NimiCurrentUserDisplay,
  NimiLocalAppClient,
  NimiLocalAppClientInput,
  NimiLocalAppAgentReferencesRuntime,
  NimiLocalAppEmbodimentActivity,
  NimiLocalAppEmbodimentClient,
  NimiLocalAppEmbodimentRuntime,
  NimiLocalAppEmbodimentEmotion,
  NimiLocalAppEmbodimentEvent,
  NimiLocalAppEmbodimentPosture,
  NimiLocalAppEmbodimentScopeInput,
  NimiLocalAppEmbodimentShell,
  NimiLocalAppEmbodimentShellSubscription,
  NimiLocalAppEmbodimentSnapshot,
  NimiLocalAppEmbodimentSubscribeInput,
  NimiLocalAppEmbodimentSubscription,
  NimiLocalAppEmbodimentVoiceTiming,
  NimiAgentRealtimeRuntime,
  NimiRealmChatRuntime,
  NimiRealmRealtimeRuntime,
  NimiLocalAppAIConfigClient,
  NimiLocalAppAIConfigShell,
  NimiLocalAppStandardShell,
  NimiAgentRealtimeClient,
  NimiAgentRealtimeEvent,
  NimiAgentRealtimeInput,
  NimiAgentRealtimeShell,
  NimiAiRealtimeClient,
  NimiAiRealtimeEvent,
  NimiAiRealtimeInput,
  NimiAiRealtimeShell,
  NimiRealtimeAudioFormat,
  NimiRealtimeControlStatus,
  NimiRealtimeEventEnvelope,
  NimiRealtimeOperationResult,
  NimiRealtimeSubscription,
  NimiRealtimeUsage,
  NimiRealtimeInteractionMode,
  NimiRealtimeSessionUsage,
  NimiRealtimeSessionClosure,
  NimiRealtimeCloseResult,
  NimiAiRealtimeOpenInput,
  NimiRealmRealtimeClient,
  NimiRealmRealtimeChatEvent,
  NimiRealmRealtimeDataEvent,
  NimiRealmRealtimeEvent,
  NimiRealmRealtimeMessage,
  NimiRealmRealtimeMessagePayload,
  NimiRealmRealtimeShell,
  NimiRealmRealtimeSubscription,
  NimiRealmRealtimeTarget,
  NimiRealmChatAttachment,
  NimiRealmChatClient,
  NimiRealmChatListInput,
  NimiRealmChatListItem,
  NimiRealmChatListPage,
  NimiRealmChatShell,
  NimiRealmChatUserSnapshot,
  NimiRealmChatUserSummary,
  NimiLocalAppAgentAutonomyConfig,
  NimiLocalAppAgentAutonomyIntent,
  NimiLocalAppAgentAutonomyMode,
  NimiLocalAppAgentAutonomyProjection,
  NimiLocalAppAgentConfigureClient,
  NimiLocalAppAgentConfigureRuntime,
  NimiLocalAppAgentConfigureShell,
  NimiLocalAppAgentMemoryItem,
  NimiLocalAppAgentMemoryProjection,
  NimiLocalAppAgentMemoryMutationResult,
  NimiLocalAppAgentExecutionState,
  NimiLocalAppAgentLifecycleStatus,
  NimiLocalAppAgentManagerContextProjection,
  NimiLocalAppAgentManagerContextState,
  NimiLocalAppAgentManagerConversationSummaryStatus,
  NimiLocalAppAgentManagerCoverageProjection,
  NimiLocalAppAgentManagerCoverageSection,
  NimiLocalAppAgentManagerCoverageState,
  NimiLocalAppAgentManagerLaneId,
  NimiLocalAppAgentManagerLaneProjection,
  NimiLocalAppAgentManagerLaneState,
  NimiLocalAppAgentManagerReasonCode,
  NimiLocalAppAgentManagerSnapshot,
  NimiLocalAppAgentConversationContextProjection,
  NimiLocalAppConversationContextUpdateInput,
  NimiLocalAppAgentManagerSnapshotInput,
  NimiLocalAppAgentManagerSourceCognitionStatus,
  NimiLocalAppAgentManagerSourceProjection,
  NimiLocalAppAgentManagerSourceState,
  NimiLocalAppAgentManagerTruncationProjection,
  NimiLocalAppAgentManagerTruncationReason,
  NimiLocalAppAgentPresentationAssetMaterial,
  NimiLocalAppAgentPresentationAsset,
  NimiLocalAppAgentPresentationAppearanceIntent,
  NimiLocalAppAgentPresentationBackendKind,
  NimiLocalAppAgentPresentationIntent,
  NimiLocalAppAgentPresentationProfile,
  NimiLocalAppAgentPresentationProjection,
  NimiLocalAppAgentResourcePackApplyIntent,
  NimiLocalAppAgentResourcePackClearIntent,
  NimiLocalAppAgentResourcePackSelection,
  NimiLocalAppAgentScopedInput,
  NimiLocalAppAutonomySnapshotInput,
  NimiLocalAppAutonomyUpdateInput,
  NimiLocalAppDuration,
  NimiLocalAppPresentationCommitInput,
  NimiLocalAppPresentationAssetReadInput,
  NimiLocalAppPresentationSnapshotInput,
  NimiLocalAppRevision,
  NimiLocalAppTimestamp,
  NimiLocalAppConversationAction,
  NimiLocalAppConversationQuoteInput,
  NimiLocalAppConversationQuote,
  NimiLocalAppConversationMessageReadInput,
  NimiLocalAppConversationMessageReadResult,
  NimiLocalAppConversationMessageReadWindow,
  NimiLocalAppConversationClient,
  NimiLocalAppConversationEvent,
  NimiLocalAppConversationMessage,
  NimiLocalAppConversationMessagePart,
  NimiLocalAppConversationInputPart,
  NimiLocalAppConversationArtifactReadInput,
  NimiLocalAppConversationArtifactReadResult,
  NimiLocalAppConversationAttachmentUploadInput,
  NimiLocalAppConversationAttachmentUploadResult,
  NimiLocalAppConversationVoiceTranscriptionInput,
  NimiLocalAppConversationVoiceTranscriptionResult,
  NimiLocalAppConversationVoiceRenderInput,
  NimiLocalAppConversationVoiceRenderResult,
  NimiLocalAppConversationOpenInput,
  NimiLocalAppConversationOpenResult,
  NimiLocalAppConversationInterruptResult,
  NimiLocalAppConversationLiveAction,
  NimiLocalAppConversationLiveTool,
  NimiLocalAppConversationRuntime,
  NimiLocalAppConversationScopeInput,
  NimiLocalAppConversationSendInput,
  NimiLocalAppConversationSendResult,
  NimiLocalAppConversationShellSubscription,
  NimiLocalAppConversationSnapshot,
  NimiLocalAppConversationSubscription,
  NimiLocalAppConversationTurn,
  NimiLocalAppConversationVoice,
  NimiLocalAppAgentHandle,
  NimiLocalAppAgentReference,
  NimiLocalAppAgentReferencesClient,
  NimiLocalAppWorldCoreListInput,
  NimiLocalAppPersonaCharacter,
  NimiLocalAppPersonaCharacterAssetIntent,
  NimiLocalAppPersonaCharacterClient,
  NimiLocalAppPersonaCharacterCreateInput,
  NimiLocalAppPersonaCharacterDeleteResult,
  NimiLocalAppPersonaCharacterDiagnostic,
  NimiLocalAppPersonaCharacterExternalRef,
  NimiLocalAppPersonaCharacterExtension,
  NimiLocalAppPersonaCharacterFailureReason,
  NimiLocalAppPersonaCharacterListOwnedInput,
  NimiLocalAppPersonaCharacterListOwnedPage,
  NimiLocalAppPersonaCharacterLorebookDeclaration,
  NimiLocalAppPersonaCharacterOrigin,
  NimiLocalAppPersonaCharacterProfile,
  NimiLocalAppPersonaCharacterProfileCoverage,
  NimiLocalAppPersonaCharacterProfileCoverageRef,
  NimiLocalAppPersonaCharacterProfileCoverageSection,
  NimiLocalAppPersonaCharacterProfileInput,
  NimiLocalAppPersonaCharacterReplaceInput,
  NimiLocalAppPersonaCharacterResourceRef,
  NimiLocalAppPersonaCharacterShell,
  NimiLocalAppPersonaCharacterVisibility,
  NimiLocalAppPersonaCharacterWritableVisibility,
  NimiLocalAppTextCandidateInput,
  NimiLocalAppTextCandidateMessage,
  NimiLocalAppTextCandidateResult,
  NimiLocalAppTextTurnInput,
  NimiLocalAppArtifactUploadMime,
  NimiLocalAppArtifactUploadInput,
  NimiLocalAppArtifactUploadSource,
  NimiLocalAppArtifactUploadShellInput,
  NimiLocalAppCanonicalAudioPreparation,
  NimiLocalAppAudioInfo,
  NimiLocalAppVideoFaceSwapSummary,
  NimiVideoSessionClient, NimiVideoSessionFormat, NimiVideoSessionOpened, NimiVideoSessionResult, NimiVideoSessionScope,
  NimiLocalAppArtifactUploadResult,
  NimiLocalAppImageGenerateSpec,
  NimiLocalAppScenarioArtifact,
  NimiLocalAppScenarioExecuteOptions,
  NimiLocalAppScenarioExecuteResult,
  NimiLocalAppScenarioExecuteShellSpec,
  NimiLocalAppScenarioExecuteSpec,
  NimiLocalAppTextDecideResult,
  NimiLocalAppScenarioJob,
  NimiLocalAppScenarioJobEvent,
  NimiLocalAppScenarioJobSpec,
  NimiLocalAppScenarioJobSubmitOptions,
  NimiLocalAppScenarioJobSubmitResult,
  NimiLocalAppScenarioJobGetResult,
  NimiLocalAppExecutionInterruption,
  NimiLocalAppVisionLocateResult,
  NimiLocalAppVisionLocation,
  NimiLocalAppScenarioTimestamp,
  NimiLocalAppSubscription,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppVideoContent,
  NimiLocalAppVideoContentRole,
  NimiLocalAppVoiceAsset,
  NimiAppRuntimeStorageDocument,
  NimiAppRuntimeStorageRemoveResult,
  NimiLocalAppAssetBody,
  NimiLocalAppAssetReadResult,
  NimiLocalAppAssetRecord,
  NimiLocalAppAssetsClient,
} from './local-app-runtime-platform.js';
export {
  NIMI_APP_AI_PROFILE_FACTORY_ROWS,
  loadNimiAppAIProfileFactoryRows,
} from './ai-profile-factory.generated.js';
export type { NimiAppAIProfileFactoryRow } from './ai-profile-factory.generated.js';
export * from './inventory-types.js';
export type { NimiAppScopeKind, NimiAppScopeRef } from './app-scope.js';

// @nimi-authority: rule.nimi.sdks.feature-clients.r020
export class NimiAppClient {
  constructor(private readonly transport: NimiAppTransport) {
    if (!transport || typeof transport.list !== 'function' || typeof transport.get !== 'function' || typeof transport.status !== 'function') {
      appError('SDK_APP_TRANSPORT_INVALID', 'NimiAppClient requires explicit read-projection transport', 'provide_app_transport');
    }
  }

  async list(): Promise<readonly NimiAppInventoryEntry[]> {
    try {
      const entries = await this.transport.list();
      if (!Array.isArray(entries)) {
        appError('SDK_APP_RESPONSE_INVALID', 'Nimi app list response must be an array', 'fix_app_transport_response');
      }
      for (const entry of entries) {
        validateNimiAppInventoryEntry(entry);
      }
      return entries;
    } catch (error) {
      throw wrapTransportError(error, 'list Nimi apps');
    }
  }

  async get(appId: string): Promise<NimiAppInventoryEntry> {
    const normalizedAppId = requireText(appId, 'appId is required', 'SDK_APP_ID_REQUIRED', 'set_app_id');
    try {
      const entry = await this.transport.get(normalizedAppId);
      validateNimiAppInventoryEntry(entry);
      if (entry.appId !== normalizedAppId) {
        appError('SDK_APP_RESPONSE_INVALID', 'Nimi app inventory entry appId does not match request', 'fix_app_transport_response');
      }
      return entry;
    } catch (error) {
      throw wrapTransportError(error, 'get Nimi app');
    }
  }

  async status(appId: string): Promise<NimiAppStatus> {
    const normalizedAppId = requireText(appId, 'appId is required', 'SDK_APP_ID_REQUIRED', 'set_app_id');
    try {
      const status = await this.transport.status(normalizedAppId);
      validateNimiAppStatus(status, normalizedAppId);
      return status;
    } catch (error) {
      throw wrapTransportError(error, 'get Nimi app status');
    }
  }
}

export function createNimiAppClient(transport: NimiAppTransport): NimiAppClient {
  return new NimiAppClient(transport);
}

export function createAppScopeRef(input: {
  readonly appId: unknown;
  readonly surfaceId?: unknown;
}): NimiAppScopeRef {
  return {
    kind: 'app',
    ownerId: requireText(input.appId, 'scope appId is required', 'SDK_APP_ID_REQUIRED', 'set_app_id'),
    ...(normalizeText(input.surfaceId) ? { surfaceId: normalizeText(input.surfaceId) } : {}),
  };
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function requireText(value: unknown, message: string, code: string, actionHint: string): string {
  const normalized = normalizeText(value);
  if (!normalized) {
    appError(code, message, actionHint);
  }
  return normalized;
}

function wrapTransportError(error: unknown, action: string): never {
  if (isNimiSdkError(error)) {
    throw error;
  }
  appError('SDK_APP_TRANSPORT_FAILED', `failed to ${action}`, 'check_app_transport', error);
}

function isNimiSdkError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && typeof (error as { reasonCode?: unknown }).reasonCode === 'string');
}

function appError(code: string, message: string, actionHint: string, cause?: unknown): never {
  throw createNimiError({
    message,
    code,
    reasonCode: code,
    actionHint,
    source: 'sdk',
    details: cause === undefined ? undefined : { cause: String(cause instanceof Error ? cause.message : cause) },
  });
}

export type { NimiLocalAppWorldCharacterListInput, NimiLocalAppWorldEntityListInput, NimiLocalAppWorldRelationshipListInput } from './local-app-runtime-platform-world-creator.js';
export { validateNimiLocalAppSpeechTranscript } from './local-app-transcription.js';
export type { NimiLocalAppSpeechTranscript } from './local-app-transcription.js';
export type { NimiLocalAppSpeechDiarization } from './local-app-transcription.js';
export { validateNimiLocalAppSpeechDiarization } from './local-app-transcription.js';
export { parseNimiDocumentLayout, parseNimiDocumentOcr, type NimiDocumentLayout, type NimiDocumentOcr } from './local-app-document-pages.js';
export { validateNimiLocalAppHandLandmarks, type NimiLocalAppHandLandmarks } from './local-app-hand-landmarks.js';
export { validateNimiLocalAppSpeakerEmbedding } from './local-app-speaker-embedding.js';
export type { NimiLocalAppSpeakerEmbedding } from './local-app-speaker-embedding.js';
export { validateNimiLocalAppAudioSeparation } from './local-app-audio-separation.js';
export { validateNimiLocalAppArtifactUploadShellInput, validateNimiLocalAppArtifactUploadResult } from './local-app-runtime-platform-ai.js';
export { isNimiLocalAppByteView, copyNimiLocalAppBytes, exactNimiLocalAppBytes } from './local-app-bytes.js';
export {
  nimiLocalAppTextDecideSpecFromShell,
  validateNimiLocalAppTextDecideOutput,
  validateNimiLocalAppTextDecideShellSpec,
} from './local-app-text-decision.js';
export type {
  NimiJsonValue,
  NimiLocalAppTextDecideOutput,
  NimiLocalAppTextDecideShellSpec,
  NimiLocalAppTextDecideSpec,
  NimiLocalAppTextDecisionAnswer,
  NimiLocalAppTextDecisionCandidate,
  NimiLocalAppTextDecisionContent,
  NimiLocalAppTextDecisionJson,
  NimiLocalAppTextDecisionProbability,
  NimiLocalAppTextDecisionQuestion,
  NimiLocalAppTextDecisionShellCandidate,
  NimiLocalAppTextDecisionShellContent,
  NimiLocalAppTextDecisionShellQuestion,
} from './local-app-text-decision.js';
export type { NimiLocalAppAudioSeparation, NimiLocalAppAudioInstrumentPart, NimiLocalAppAudioInstrumentPartKind } from './local-app-audio-separation.js';

export { validateNimiLocalAppTextAnnotationResult } from './local-app-text-annotation.js';
export type { NimiLocalAppTextAnnotationResult, NimiLocalAppTextAnnotationDocument, NimiLocalAppTextAnnotationToken } from './local-app-text-annotation.js';

export { validateNimiLocalAppMusicGenerateSpec, validateNimiLocalAppMusicGeneration } from './local-app-music.js';
export type { NimiLocalAppMusicGenerateSpec, NimiLocalAppMusicGeneration } from './local-app-music.js';
export { validateNimiLocalAppMusicTranscribeSpec, validateNimiLocalAppMusicTranscription } from './local-app-music-transcription.js';
export type { NimiLocalAppMusicTranscribeSpec, NimiLocalAppMusicTranscription, NimiMusicTranscriptionFormat, NimiMusicTranscriptionPart } from './local-app-music-transcription.js';
export { validateNimiLocalAppVoiceConvertSpec, validateNimiLocalAppVoiceConversion } from './local-app-voice-convert.js';
export type { NimiLocalAppVoiceConvertSpec, NimiLocalAppVoiceConversion, NimiLocalAppVoiceConvertTargetVoice, NimiLocalAppVoiceConvertSource, NimiVoiceConvertSourceKind, NimiVoiceConvertTargetKind, NimiVoiceConversionLengthRelation } from './local-app-voice-convert.js';

export { projectMusicInputCapabilities, type NimiMusicInputCapabilities, type NimiMusicGenerationInputProfile, type NimiMusicTranscriptionInputProfile, type NimiVoiceConvertInputProfile } from '../ai/music-input.js';


export * from './local-app-runtime-platform-agent-work.js';
export * from './local-app-runtime-platform-direct-agent-work.js';

export * from './local-app-runtime-platform-integration.js';

export { createNimiLocalAppWorldCoreClient } from './local-app-runtime-platform.js';

export { createNimiLocalAppAgentIntroductionClient, createNimiLocalAppAgentIntroductionRuntimeClient } from './local-app-agent-introduction.js';
export type { NimiLocalAppAgentIntroduction, NimiLocalAppAgentIntroductionTopic, NimiLocalAppAgentIntroductionInput, NimiLocalAppAgentIntroductionClient, NimiLocalAppAgentIntroductionShell } from './local-app-agent-introduction.js';
export { projectLocalAppSpeechAlignment as validateNimiLocalAppSpeechAlignment } from './local-app-runtime-platform-validation.js';

export type { NimiLocalAppConversationState, NimiLocalAppConversationFollowUpCancelInput, NimiLocalAppScheduledTime } from './local-app-runtime-platform-proactive.js';
export type { NimiLocalAppAgentLifePhase, NimiLocalAppAgentLifeFrame, NimiLocalAppAgentLifeActivity, NimiLocalAppAgentLife } from './local-app-runtime-platform-life.js';
export type { NimiAppRuntimeClient } from './portable-client.js';
export { validateHabitatSpecV1 } from './local-app-runtime-platform-utopia.js';
export type {
  HabitatDaypart,
  HabitatThemeTag,
  HabitatPlaceArchetype,
  HabitatSocialMode,
  HabitatSceneryKind,
  HabitatParameterCondition,
  HabitatParameterOption,
  HabitatParameterSpec,
  HabitatPersonalQuarterSpec,
  HabitatPlaceSpec,
  HabitatActivitySpec,
  HabitatEventPresetSpec,
  HabitatSpecV1,
  NimiUtopiaTime,
  NimiUtopiaActiveEvent,
  NimiUtopiaFrame,
  NimiUtopiaResident,
  NimiUtopiaPlaceOccupancy,
  NimiUtopiaSharedState,
  NimiUtopiaSharedActivity,
  NimiUtopiaRelocationSummary,
  NimiUtopiaSnapshot,
  NimiUtopiaEventMutation,
  NimiUtopiaUpdateIntent,
  NimiUtopiaSettingsUpdate,
  NimiUtopiaMutationAck,
  NimiLocalAppUtopiaShell,
  NimiLocalAppUtopiaClient,
} from './local-app-runtime-platform-utopia.js';

export { createNimiAppCharacterDiscoveryClient, createNimiAppCharacterDiscoveryRuntimeClient, parseNimiAppCharacterSourceRef, validateNimiAppCharacterQuery, validateNimiAppCharacterConnect } from './local-app-character-discovery.js';
export type { NimiAppCharacterSourceRef, NimiAppCharacterSource, NimiAppCharacterQuery, NimiAppCharacterConnectInput, NimiAppCharacterDiscoveryClient, NimiAppCharacterDiscoveryShell } from './local-app-character-discovery.js';

export { projectCapture as validateNimiAppTextConfigCapture } from './local-app-runtime-platform-ai.js';
export {
  createNimiLocalAppAgentSessionClient,
  type NimiLocalAppAgentSessionClient,
  type NimiLocalAppAgentSessionShell,
  type NimiLocalAppAgentSessionStreamNext,
} from './local-app-agent-session.js';

export { parseNimiAppRerankSpec, parseNimiAppRerankOutput, type NimiAppRerankSpec, type NimiAppRerankOutput } from './local-app-rerank.js';

import { parseNimiAppRerankOutput, type NimiAppRerankSpec, type NimiAppRerankOutput } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiAppTextConfigCapture, validateAIConfigRecord, type NimiAIConfigQuery} from '@nimiplatform/kit/core/sdk-contract';
import type { NimiLocalAppConversationFollowUpCancelInput, } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppConversationQuoteInput, projectNimiLocalAppConversationMessageReadResult, type NimiLocalAppConversationQuoteInput } from '@nimiplatform/kit/core/sdk-contract';
import { createNimiContentRefusalObserver, createNimiScenarioJobRefusalObserver, getNimiContentRefusalPresentationEpoch, observeNimiSubmittedJob, rememberNimiScenarioJobSubmission, reportNimiContentRefusal } from './content-refusal.js';
import { RuntimeReasonCode } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppSpeechAlignment } from '@nimiplatform/kit/core/sdk-contract';
import type { NimiLocalAppAgentWorkShell, NimiLocalAppIntegrationShell, NimiLocalAppUtopiaShell } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppMusicTranscribeSpec, validateNimiLocalAppMusicTranscription, type NimiLocalAppMusicTranscribeSpec, type NimiLocalAppMusicTranscription } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppVoiceConvertSpec, validateNimiLocalAppVoiceConversion, type NimiLocalAppVoiceConvertSpec, type NimiLocalAppVoiceConversion } from '@nimiplatform/kit/core/sdk-contract';
import { projectMusicInputCapabilities, projectSpeechInputCapabilities, projectReasoningInputCapabilities, projectStructuredOutputCapabilities } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppMusicGenerateSpec, validateNimiLocalAppMusicGeneration, type NimiLocalAppMusicGenerateSpec, type NimiLocalAppMusicGeneration } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppTextAnnotationResult, type NimiLocalAppTextAnnotationResult } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppSpeechTranscript, type NimiLocalAppSpeechTranscript } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppAudioSeparation, type NimiLocalAppAudioSeparation } from '@nimiplatform/kit/core/sdk-contract';
import { parseNimiDocumentLayout, parseNimiDocumentOcr, type NimiDocumentLayout, type NimiDocumentOcr } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppHandLandmarks, type NimiLocalAppHandLandmarks, validateNimiLocalAppSpeakerEmbedding, validateNimiLocalAppSpeakerEmbedSpec, type NimiLocalAppSpeakerEmbedding, type NimiLocalAppScenarioJobSpec as SdkScenarioJobSpec } from '@nimiplatform/kit/core/sdk-contract';
import { copyNimiLocalAppBytes, exactNimiLocalAppBytes, isNimiLocalAppByteView } from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppArtifactUploadShellInput, validateNimiLocalAppArtifactUploadResult,
  type NimiLocalAppArtifactUploadShellInput, type NimiLocalAppArtifactUploadResult as SdkArtifactUploadResult } from '@nimiplatform/kit/core/sdk-contract';
import {
  NIMI_STANDARD_SHELL_COMMANDS,
  isNimiStandardShellErrorEnvelope,
} from '@nimiplatform/kit/shell/capabilities';
import type {
  NimiCapabilityAIConfig,
  NimiCapabilityAIConfigIntent,
  NimiAIConfigOptionsQuery,
  NimiAIConfigOptionsResult,
  NimiAIConfigOverwriteInput,
  NimiAIConfigOverwriteResult,
  NimiAIConfigSnapshot,
  NimiSharedLocalAgentAIConfigSnapshot,
  NimiSharedLocalAgentAIConfigOverwriteResult,
  NimiSharedLocalAgentAIConfigOptionsQuery,
  NimiSharedLocalAgentAIConfigOptionsResult,
  NimiLocalAppAgentHandle,
  NimiPortableAppAIConfig,
  NimiLocalAppExecutionInterruption,
  NimiLocalAppVisionLocateResult,
  NimiLocalAppVisionLocation,
  NimiLocalAppTextTurnInput as SdkLocalAppTextTurnInput,
  NimiLocalAppTextTurnEvent as SdkLocalAppTextTurnEvent,
  NimiLocalAppTextOutputItem,
  NimiHostLocale,
} from '@nimiplatform/kit/core/sdk-contract';
import { validateNimiLocalAppTextInput, validateNimiLocalAppTextOutputItems, validateNimiLocalAppReasoningContinuityCarrier } from '@nimiplatform/kit/core/sdk-contract';
import {
  validateNimiLocalAppTextDecideOutput,
  validateNimiLocalAppTextDecideShellSpec,
  type NimiLocalAppTextDecideOutput,
  type NimiLocalAppTextDecideShellSpec,
} from '@nimiplatform/kit/core/sdk-contract';
import { BridgeError, invoke, invokeChecked } from './invoke.js';
import { listenShell } from './shell-api.js';
import { assertRecord, parseRequiredString } from './types.js';
import type { JsonObject, JsonValue } from './types.js';
import { getShellHostLocale } from './ui.js';

const AIC_COMMANDS = {
  textTurnStream: NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'],
  scenarioExecute: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
  scenarioJobSubmit: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
  scenarioJobGet: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobGet'],
  scenarioJobSubscribe: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubscribe'],
  scenarioJobCancel: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobCancel'],
  artifactRead: NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactRead'],
  artifactUpload: NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactUpload'],
  voiceAssetsList: NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsList'],
  voiceAssetsDelete: NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsDelete'],
} as const;

const MAX_IDENTIFIER_LENGTH = 512;
const MAX_TEXT_CANDIDATE_MESSAGES = 8;
const MAX_TEXT_CANDIDATE_MESSAGE_BYTES = 32 * 1024;
const MAX_TEXT_CANDIDATE_PROMPT_BYTES = 64 * 1024;
const MAX_TEXT_CANDIDATE_RESULT_BYTES = 256 * 1024;
const MAX_TEXT_CANDIDATE_TOKENS = 4096;
const MAX_STORAGE_PATH_BYTES = 240;
const MAX_ASSET_PATH_BYTES = 1024;
const MAX_ASSET_PATH_COMPONENTS = 32;
const MAX_ASSET_COMPONENT_BYTES = 255;
const MAX_STORAGE_DOCUMENT_BYTES = 256 * 1024;
const MAX_WORLD_CORE_REQUEST_BYTES = 2 * 1024 * 1024;

const FORBIDDEN_PROJECTION_KEYS = new Set([
  'endpoint', 'authorization', 'token', 'localappprincipalid', 'localapprecordid',
  'trustclass', 'provenancerevision', 'launchlease', 'bootstrap', 'processid',
  'sessionid', 'sessionproof', 'accountid', 'grantid', 'runtimebootepoch',
]);
const FORBIDDEN_AI_CONFIG_INPUT_KEYS = new Set([
  ...FORBIDDEN_PROJECTION_KEYS,
  'owner', 'appid',
]);
const FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS = new Set([
  ...FORBIDDEN_PROJECTION_KEYS,
  'binding', 'bindingid', 'connectorgrant', 'connectorgrantid', 'custody',
]);

const LOCAL_APP_STATUS_STATES = new Set([
  'authorizing', 'ready', 'denied', 'runtime-unavailable', 'revoked', 'project-changed',
]);

type NimiLocalAppAIConfigIntentInput = {
  readonly capabilityContract: unknown;
  readonly requiredFeatures: unknown;
  readonly defaults?: unknown;
  readonly route: unknown;
};
export type NimiLocalAppCurrentUserDisplay = {
  readonly handle: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
};

export type NimiLocalAppAgentReference = {
  readonly agentBinding: string;
  readonly activityAgentRef: string;
  readonly agentHandle: NimiLocalAppAgentHandle;
  readonly displayName: string;
  readonly avatarUrl: string | null;
};

export type NimiLocalAppCurrentUserStatus = {
  readonly state: 'ready' | 'unavailable';
  readonly value: NimiLocalAppCurrentUserDisplay | null;
  readonly reasonCode: string;
  readonly retryable: boolean;
};

export type NimiLocalAppSessionStatus = {
  readonly state: 'authorizing' | 'ready' | 'denied' | 'runtime-unavailable' | 'revoked' | 'project-changed';
  readonly reasonCode: string;
  readonly retryable: boolean;
  readonly currentUser: NimiLocalAppCurrentUserStatus;
};

export type NimiLocalAppTextCandidateMessage = {
  readonly role: 'system' | 'user';
  readonly text: string;
};

export type NimiLocalAppTextCandidateInput = {
  readonly messages: readonly NimiLocalAppTextCandidateMessage[];
  readonly temperature?: number;
  readonly topP?: number;
  readonly maxTokens?: number;
};

export type NimiLocalAppTextTurnInput = SdkLocalAppTextTurnInput;

export type NimiLocalAppTextCandidateResult = {
  readonly text: string;
  readonly finishReason: 'stop' | 'length' | 'content-filter';
  readonly traceId: string;
};

export type NimiLocalAppScenarioExecuteSpec =
  | ({ readonly type: 'text-generate' } & NimiLocalAppTextTurnInput)
  | NimiAppRerankSpec
  | ({
      readonly type: 'text-embed';
      readonly dimensions?: number;
      readonly purpose?: 'retrieval-document' | 'retrieval-query';
    } & (
      | { readonly inputs: readonly string[]; readonly imageArtifactIds?: never }
      | { readonly inputs?: never; readonly imageArtifactIds: readonly string[] }
    ))
  | NimiLocalAppImageGenerateSpec
  // Carrier form: JSON content is the SDK's canonical JSON.stringify text.
  | NimiLocalAppTextDecideShellSpec;

/** Per-call control; the Host, not the renderer, owns the native call identity. */
export type NimiLocalAppScenarioExecuteOptions = {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
};

export type NimiLocalAppImageGenerateSpec = {
  readonly controlImage?: {
    readonly imageArtifactId: string;
    readonly type: number;
    readonly strength?: number;
  };
  readonly type: 'image-generate';
  readonly prompt: string;
  readonly negativePrompt: string;
  readonly n?: number;
  readonly size: string;
  readonly aspectRatio: string;
  readonly quality: string;
  readonly style: string;
  readonly seed?: number;
  readonly referenceImages: readonly string[];
  readonly referenceImageArtifactIds?: readonly string[];
  readonly referenceImageArtifactId: string;
  readonly mask: string;
  readonly maskArtifactId?: string;
  readonly strength?: number;
  readonly responseFormat: '' | 'b64_json' | 'url';
  readonly complexity?: '' | 'low' | 'medium' | 'high';
  readonly outputFormat?: '' | 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
  readonly markup?: string;
  readonly markupArtifactId?: string;
  readonly frameCount?: number;
  readonly frameDurationMs?: number;
};

export type NimiLocalAppVideoContent =
  | { readonly type: 'text'; readonly role: NimiLocalAppVideoContentRole; readonly text: string }
  | { readonly type: 'image-url' | 'video-url' | 'audio-url'; readonly role: NimiLocalAppVideoContentRole; readonly url: string }
  | { readonly type: 'artifact-ref'; readonly role: NimiLocalAppVideoContentRole; readonly artifactId: string };
export type NimiLocalAppVideoContentRole =
  | 'prompt' | 'first-frame' | 'last-frame' | 'reference-image' | 'reference-video' | 'reference-audio';

export type NimiLocalAppScenarioJobSpec =
  | NimiLocalAppImageGenerateSpec
  | { readonly type: 'image-face-swap'; readonly referenceImageArtifactId: string; readonly targetImageArtifactId: string }
  | { readonly type: 'image-upscale' | 'video-upscale'; readonly sourceArtifactId: string; readonly scale: 2 | 4; readonly seed?: number }
  | { readonly type: 'video-face-swap'; readonly referenceImageArtifactId: string; readonly targetVideoArtifactId: string; readonly noFacePolicy: 'fail' | 'preserve-frame' }
  | Extract<SdkScenarioJobSpec, { type: 'document-layout' | 'document-ocr' }>
  | Extract<SdkScenarioJobSpec, { type: 'vision-hand-landmarks' | 'image-normal-map' }>
  | { readonly type: 'vision-locate'; readonly imageArtifactId: string; readonly query: string; readonly geometry: 'box' | 'point' }
  | {
      readonly type: 'video-generate'; readonly prompt: string; readonly negativePrompt: string;
      readonly mode: 't2v' | 'i2v-first-frame' | 'i2v-first-last' | 'i2v-reference';
      readonly content: readonly NimiLocalAppVideoContent[];
      readonly options: {
        readonly resolution: string; readonly ratio: string; readonly durationSec?: number;
        readonly frames?: number; readonly fps?: number; readonly seed?: number;
        readonly cameraFixed?: boolean; readonly watermark?: boolean; readonly generateAudio?: boolean;
        readonly draft?: boolean; readonly returnLastFrame?: boolean;
      };
    }
  | {
      readonly type: 'speech-synthesize'; readonly text: string; readonly language: string;
      readonly audioFormat: string; readonly sampleRateHz?: number; readonly speed?: number;
      readonly pitch?: number; readonly volume?: number; readonly emotion: string;
      readonly voiceRef: { readonly type: 'preset' | 'voice-asset'; readonly id: string } | null;
      readonly timingMode: 'none' | 'word' | 'char';
      readonly identityAudio?: { readonly artifactId: string };
      readonly performanceAudio?: { readonly artifactId: string; readonly text: string };
      readonly voiceRenderHints: {
        readonly stability: number; readonly similarityBoost: number; readonly style: number;
        readonly useSpeakerBoost: boolean; readonly speed: number;
      } | null;
    }
  | Extract<SdkScenarioJobSpec, { type: 'speech-transcribe' | 'local-speech-transcribe' }>
  | {
      readonly type: 'text-annotate'; readonly language: string; readonly texts: readonly string[];
    }
  | {
      readonly type: 'audio-separate'; readonly mimeType: string;
      readonly audioSource?: { readonly type: 'bytes'; readonly bytes: Uint8Array }
        | { readonly type: 'uri'; readonly uri: string };
      readonly sourceAudio?: { readonly artifactId: string; readonly range?: { readonly startFrame: number; readonly endFrame: number } };
      readonly includeInstrumentParts?: boolean;
    }
  | {
      readonly type: 'voice-create'; readonly creationSource: 'reference-audio';
      readonly referenceAudio: { readonly type: 'bytes'; readonly bytes: Uint8Array }
        | { readonly type: 'uri'; readonly uri: string };
      readonly referenceAudioMime: string; readonly languageHints: readonly string[];
      readonly preferredName: string; readonly text: string;
    }
  | {
      readonly type: 'voice-create'; readonly creationSource: 'text-description';
      readonly instructionText: string; readonly previewText: string;
      readonly language: string; readonly preferredName: string;
    }
  | NimiLocalAppMusicGenerateSpec
  | Extract<SdkScenarioJobSpec, { readonly type: 'audio-speaker-embed' }>
  | NimiLocalAppMusicTranscribeSpec
  | NimiLocalAppVoiceConvertSpec
  | { readonly type: 'sound-effect-generate'; readonly prompt: string; readonly durationSeconds?: number; readonly loop?: boolean; readonly promptInfluence?: number }
  | { readonly type: 'world-generate'; readonly prompt?: string; readonly displayName: string; readonly image?: { readonly artifactId: string; readonly projection: 'ordinary' | 'equirectangular-360' } };

export type NimiLocalAppScenarioJobSubmitOptions = {
  readonly timeoutMs?: number;
  readonly clientSubmissionId?: string;
  readonly configRef?: string;
};

export type NimiLocalAppScenarioTimestamp = { readonly seconds: string; readonly nanos: number };
export type NimiLocalAppScenarioArtifact = {
  readonly artifactId: string; readonly mimeType: string; readonly bytes: Uint8Array;
  readonly sizeBytes: number; readonly sha256: string; readonly durationMs: number;
  readonly width: number; readonly height: number; readonly sampleRateHz: number; readonly channels: number;
};
export type NimiLocalAppScenarioJob = {
  readonly submissionOutcome?: 'not-dispatched' | 'unknown' | 'accepted' | 'rejected';
  readonly stopOutcome?: 'not-dispatched' | 'confirmed' | 'unconfirmed';
  readonly recoveryExpiresAt?: NimiLocalAppScenarioTimestamp;
  readonly videoFaceSwapSummary?: { readonly totalFrames: number; readonly transformedFrames: number; readonly preservedFrames: number; readonly durationUs: number; readonly frameRate: 24 | 25 | 30; readonly audioPreserved: boolean };
  readonly jobId: string;
  readonly scenarioType: 'image-generate' | 'image-upscale' | 'video-upscale' | 'image-face-swap' | 'video-face-swap' | 'document-layout' | 'document-ocr' | 'vision-hand-landmarks' | 'image-normal-map' | 'vision-locate' | 'video-generate' | 'speech-synthesize' | 'speech-transcribe' | 'text-annotate' | 'audio-speaker-embed' | 'audio-separate' | 'voice-create' | 'music-generate' | 'music-transcribe' | 'audio-voice-convert' | 'sound-effect-generate' | 'world-generate';
  readonly status: 'submitted' | 'queued' | 'running' | 'completed' | 'failed' | 'canceled' | 'timeout';
  readonly progressPercent: number; readonly progressCurrentStep: number; readonly progressTotalSteps: number;
  readonly reasonCode: string; readonly reasonDetail: string;
  readonly artifacts: readonly NimiLocalAppScenarioArtifact[]; readonly traceId: string;
  readonly createdAt: NimiLocalAppScenarioTimestamp | null; readonly updatedAt: NimiLocalAppScenarioTimestamp | null;
  readonly transcriptionText: string;
  readonly transcription?: NimiLocalAppSpeechTranscript;
  readonly textAnnotation?: NimiLocalAppTextAnnotationResult;
  readonly audioSeparation?: NimiLocalAppAudioSeparation;
  readonly handLandmarks?: NimiLocalAppHandLandmarks;
  readonly speakerEmbedding?: NimiLocalAppSpeakerEmbedding;
  readonly musicGeneration?: NimiLocalAppMusicGeneration;
  readonly musicTranscription?: NimiLocalAppMusicTranscription;
  readonly voiceConversion?: NimiLocalAppVoiceConversion;
  readonly interruption?: NimiLocalAppExecutionInterruption;
};
export type NimiLocalAppVoiceAsset = {
  readonly voiceAssetId: string; readonly creationSource: 'reference-audio' | 'text-description';
  readonly status: 'active' | 'expired' | 'deleted' | 'failed';
  readonly createdAt: NimiLocalAppScenarioTimestamp | null; readonly updatedAt: NimiLocalAppScenarioTimestamp | null;
  readonly expiresAt: NimiLocalAppScenarioTimestamp | null;
};
type TokenUsage = { readonly promptTokens: number; readonly completionTokens: number; readonly totalTokens: number };
export type NimiLocalAppScenarioExecuteResult =
  | { readonly output: { readonly type: 'text-generate'; readonly items: readonly NimiLocalAppTextOutputItem[]; readonly finishReason: 'stop' | 'length' | 'tool-calls' | 'content-filter'; readonly usage?: TokenUsage }; readonly traceId: string }
  | { readonly output: NimiAppRerankOutput; readonly traceId: string }
  | { readonly output: { readonly type: 'text-embed'; readonly vectors: readonly (readonly number[])[]; readonly spaceId: string; readonly usage?: TokenUsage }; readonly traceId: string }
  | { readonly output: { readonly type: 'image-generate'; readonly artifacts: readonly NimiLocalAppScenarioArtifact[] }; readonly traceId: string }
  | { readonly output: NimiLocalAppTextDecideOutput; readonly traceId: string };
export type NimiLocalAppScenarioJobSubmitResult = {
  readonly job: NimiLocalAppScenarioJob;
};
export type NimiLocalAppScenarioJobGetResult = {
  readonly observationIssue?: { readonly reasonCode: string; readonly observedAt: NimiLocalAppScenarioTimestamp };
  readonly job: NimiLocalAppScenarioJob;
  readonly documentLayout?: NimiDocumentLayout;
  readonly documentOcr?: NimiDocumentOcr;
  readonly visionLocate?: NimiLocalAppVisionLocateResult;
  readonly asset: NimiLocalAppVoiceAsset | null;
  readonly voiceReference: { readonly kind: 'voice_asset_id'; readonly voiceAssetId: string } | null;
};
export type NimiLocalAppArtifactUploadResult = SdkArtifactUploadResult;
export type NimiLocalAppTextTurnEvent = SdkLocalAppTextTurnEvent;
export type NimiLocalAppScenarioJobEvent = {
  readonly eventType: 'submitted' | 'queued' | 'running' | 'completed' | 'failed' | 'canceled' | 'timeout';
  readonly sequence: string; readonly traceId: string; readonly timestamp: NimiLocalAppScenarioTimestamp | null;
  readonly job: NimiLocalAppScenarioJob;
};

export type NimiLocalAppStream<T> = {
  readonly events: AsyncIterable<T>;
  readonly cancel: () => Promise<void>;
};

export type NimiLocalAppStorageDocument = {
  readonly value: JsonValue;
  readonly sizeBytes: number;
};

export type NimiLocalAppStorageRemoveResult = {
  readonly removed: boolean;
};

export type NimiLocalAppAssetRecord = {
  readonly relativePath: string;
  readonly mediaType?: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type NimiLocalAppAssetBody = Uint8Array | Blob | AsyncIterable<Uint8Array>;
export type NimiLocalAppAssetReadResult = {
  readonly asset: NimiLocalAppAssetRecord;
  readonly range: { readonly offset: number; readonly length: number; readonly totalSize: number };
  readonly body: AsyncIterable<Uint8Array>;
};

export type NimiLocalAppAssetShell = {
  readonly stat: (relativePath: string) => Promise<NimiLocalAppAssetRecord>;
  readonly list: (input: { readonly prefix: string; readonly cursor?: string; readonly pageSize?: number }) => Promise<{ readonly assets: readonly NimiLocalAppAssetRecord[]; readonly nextCursor: string }>;
  readonly write: (input: { readonly relativePath: string; readonly body: NimiLocalAppAssetBody; readonly mediaType?: string; readonly overwrite?: boolean; readonly expectedSha256?: string }) => Promise<NimiLocalAppAssetRecord>;
  readonly read: (input: { readonly relativePath: string; readonly offset?: number; readonly length?: number }) => Promise<NimiLocalAppAssetReadResult>;
  readonly remove: (relativePath: string) => Promise<NimiLocalAppStorageRemoveResult>;
  readonly move: (input: { readonly from: string; readonly to: string; readonly overwrite?: boolean }) => Promise<NimiLocalAppAssetRecord>;
  readonly reveal: (relativePath: string) => Promise<{ readonly revealed: true }>;
  readonly adoptArtifact: (input: { readonly artifactId: string; readonly relativePath: string; readonly overwrite?: boolean }) => Promise<NimiLocalAppAssetRecord>;
};

export type NimiLocalAppAssetMediaHandle = {
  readonly url: string;
  readonly revoke: () => Promise<void>;
};

export type NimiLocalAppWorldCharacterListInput = {
  readonly visibility?: 'private' | 'unlisted' | 'public' | 'system';
  readonly afterId?: string;
  readonly take?: number;
};

export type NimiLocalAppWorldEntityListInput = {
  readonly kind?: string;
  readonly afterId?: string;
  readonly take?: number;
};

export type NimiLocalAppWorldRelationshipListInput = {
  readonly entityId?: string;
  readonly sourceEntityId?: string;
  readonly targetEntityId?: string;
  readonly type?: string;
  readonly afterId?: string;
  readonly take?: number;
};

export type NimiLocalAppWorldCoreListInput = {
  readonly take?: number;
  readonly visibility?: 'private' | 'unlisted' | 'public' | 'system';
};

export type NimiLocalAppPersonaCharacterListOwnedInput = {
  readonly worldId?: string;
  readonly visibility?: 'private' | 'unlisted' | 'public';
  readonly afterId?: string;
  readonly take?: number;
};

type ConversationSendContent =
  | { readonly parts: readonly ({ readonly kind: 'text'; readonly text: string } | { readonly kind: 'artifact-ref'; readonly artifactId: string })[]; readonly quote?: NimiLocalAppConversationQuoteInput; readonly retryOfTurnId?: never }
  | { readonly retryOfTurnId: string; readonly parts?: never; readonly quote?: never };
type ConversationSendInput = NimiLocalAppConversationScopeInput & { readonly requestId: string } & ConversationSendContent;

export type NimiLocalAppConversationScopeInput = {
  readonly agentHandle: string;
  readonly conversationAnchorId: string;
};

export type NimiLocalAppConversationSubscription = {
  readonly events: AsyncIterable<unknown>;
  readonly cancel: () => Promise<void>;
};

export type NimiLocalAppRealtimeSubscription = NimiLocalAppConversationSubscription;

export type NimiLocalAppActivityShellSurface = {
  readonly put: (input: JsonObject) => Promise<JsonObject>;
  readonly list: (input: JsonObject) => Promise<JsonObject>;
  readonly subscribe: (input: { readonly afterChangeSeq: string }) => Promise<NimiLocalAppConversationSubscription>;
  readonly markRead: (input: { readonly activityId: string; readonly displayedRevision: number }) => Promise<JsonObject>;
  readonly open: (input: { readonly activityId: string }) => Promise<JsonObject>;
  readonly openRequests: {
    readonly subscribe: () => Promise<NimiLocalAppConversationSubscription>;
    readonly complete: (input: {
      readonly deliveryId: string;
      readonly completion: 'opened' | 'object-unavailable';
    }) => Promise<JsonObject>;
  };
};

export type NimiLocalAppEmbodimentShellSurface = {
  readonly snapshot: (input: NimiLocalAppConversationScopeInput) => Promise<JsonObject>;
  readonly subscribe: (input: NimiLocalAppConversationScopeInput & {
    readonly afterSequence: string;
  }) => Promise<NimiLocalAppConversationSubscription>;
};

export type NimiLocalAppAgentConfigureShellSurface = {
  readonly conversationContext: { readonly update: (input: { readonly agentHandle: string; readonly conversationAnchorId: string; readonly expectedContextRevision: string; readonly firstTurnSequence: string; readonly omitSupplementalContext: boolean }) => Promise<JsonObject> };
  readonly manager: {
    readonly snapshot: (input: {
      readonly agentHandle: string;
      readonly conversationAnchorId?: string;
    }) => Promise<JsonObject>;
  };
  readonly sharedAIConfig: {
    readonly get: (query?: NimiAIConfigQuery) => Promise<NimiAIConfigSnapshot>;
    readonly overwrite: (input: NimiAIConfigOverwriteInput) => Promise<NimiAIConfigOverwriteResult>;
    readonly listOptions: (query: NimiSharedLocalAgentAIConfigOptionsQuery) => Promise<NimiSharedLocalAgentAIConfigOptionsResult>;
  };
  readonly autonomy: {
    readonly snapshot: (input: { readonly agentHandle: string }) => Promise<JsonObject>;
    readonly update: (input: {
      readonly agentHandle: string;
      readonly expectedAutonomyRevision: string;
      readonly intent: unknown;
    }) => Promise<JsonObject>;
  };
  readonly presentation: {
    readonly snapshot: (input: { readonly agentHandle: string }) => Promise<JsonObject>;
    readonly readAsset: (input: { readonly agentHandle: string; readonly assetRef: string }) => Promise<JsonObject>;
    readonly commit: (input: {
      readonly agentHandle: string;
      readonly expectedPresentationRevision: string;
      readonly intent: unknown;
      readonly importedAssets: readonly NimiLocalAppPresentationMaterialInput[];
    }) => Promise<JsonObject>;
  };
  readonly memory: {
    readonly inspect: (input: {
      readonly agentHandle: string;
      readonly limit?: number;
      readonly pageToken?: string;
    }) => Promise<JsonObject>;
    readonly correct: (input: { readonly agentHandle: string; readonly memoryId: string; readonly correctedContent: string }) => Promise<JsonObject>;
    readonly forget: (input: { readonly agentHandle: string; readonly memoryIds: readonly string[]; readonly confirmed: true }) => Promise<JsonObject>;
    readonly setEnabled: (input: { readonly agentHandle: string; readonly enabled: boolean }) => Promise<JsonObject>;
    readonly deleteAll: (input: { readonly agentHandle: string; readonly confirmed: true }) => Promise<JsonObject>;
  };
};

export type NimiLocalAppPresentationMaterialInput = Readonly<{
  fileName: string;
  content: Uint8Array;
  sha256: string;
}> & (
  | Readonly<{ role: 'avatar' | 'background'; mediaType: string }>
  | Readonly<{ role: 'resource-pack'; mediaType: 'application/vnd.nimi.resource-pack+zip' }>
);

const LOCAL_APP_PRESENTATION_COMMIT_MAX_BYTES = 32 * 1024 * 1024;

export type NimiLocalAppStandardShellSurface = {
  readonly session: {
    readonly status: () => Promise<NimiLocalAppSessionStatus>;
  };
  readonly host: {
    readonly getLocale: () => Promise<NimiHostLocale | null>;
  };
  readonly ai: {
    readonly text: {
      readonly generateCandidate: (
        input: NimiLocalAppTextCandidateInput,
      ) => Promise<NimiLocalAppTextCandidateResult>;
      readonly streamTurn: (
        input: NimiLocalAppTextTurnInput,
      ) => Promise<NimiLocalAppStream<NimiLocalAppTextTurnEvent>>;
    };
    readonly scenario: {
      readonly execute: (
        spec: NimiLocalAppScenarioExecuteSpec,
        options?: NimiLocalAppScenarioExecuteOptions,
      ) => Promise<NimiLocalAppScenarioExecuteResult>;
    };
    readonly scenarioJobs: {
      readonly submit: (
        spec: NimiLocalAppScenarioJobSpec,
        options?: NimiLocalAppScenarioJobSubmitOptions,
      ) => Promise<NimiLocalAppScenarioJobSubmitResult>;
      readonly get: (jobId: string, clientSubmissionId?: string) => Promise<NimiLocalAppScenarioJobGetResult>;
      readonly subscribe: (jobId: string) => Promise<NimiLocalAppStream<NimiLocalAppScenarioJobEvent>>;
      readonly cancel: (jobId: string, reason?: string) => Promise<{ readonly job: NimiLocalAppScenarioJob }>;
    };
    readonly artifacts: {
      readonly read: (artifactId: string) => Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number }>;
      readonly upload: (input: NimiLocalAppArtifactUploadShellInput) => Promise<NimiLocalAppArtifactUploadResult>;
    };
    readonly voiceAssets: {
      readonly delete: (voiceAssetId: string) => Promise<{ readonly deleted: true }>;
      readonly list: (input?: { readonly pageSize?: number; readonly pageToken?: string }) => Promise<{ readonly assets: readonly NimiLocalAppVoiceAsset[]; readonly nextPageToken: string }>;
    };
    readonly realtime: {
      readonly open: (input: JsonObject) => Promise<JsonObject>;
      readonly appendInput: (input: JsonObject) => Promise<JsonObject>;
      readonly submitOwnerControl: (input: JsonObject) => Promise<JsonObject>;
      readonly subscribe: (input: JsonObject) => Promise<NimiLocalAppRealtimeSubscription>;
      readonly interruptOutput: (input: JsonObject) => Promise<JsonObject>;
      readonly close: (input: JsonObject) => Promise<JsonObject>;
    };
    readonly videoSessions: {
      readonly open: (input: JsonObject) => Promise<JsonObject>;
      readonly submitFrame: (input: JsonObject) => Promise<JsonObject>;
      readonly read: (input: JsonObject) => Promise<JsonObject>;
      readonly close: (input: JsonObject) => Promise<JsonObject>;
    };
  };
  readonly aiConfig: {
    readonly get: () => Promise<NimiAIConfigSnapshot>;
    readonly overwrite: (input: NimiAIConfigOverwriteInput) => Promise<NimiAIConfigOverwriteResult>;
    readonly listOptions: (query: NimiAIConfigOptionsQuery) => Promise<NimiAIConfigOptionsResult>;
  };
  readonly storage: {
    readonly readJson: (relativePath: string) => Promise<NimiLocalAppStorageDocument>;
    readonly writeJson: (relativePath: string, value: JsonValue) => Promise<NimiLocalAppStorageDocument>;
    readonly removeJson: (relativePath: string) => Promise<NimiLocalAppStorageRemoveResult>;
    readonly assets: NimiLocalAppAssetShell;
  };
  readonly realm: {
    readonly chat: {
      readonly list: (input?: { readonly cursor?: string; readonly limit?: number }) => Promise<JsonObject>;
    };
    readonly worldCore: {
      readonly getCreationEligibility: () => Promise<JsonObject>;
      readonly list: (input?: NimiLocalAppWorldCoreListInput) => Promise<readonly JsonObject[]>;
      readonly create: (input: unknown) => Promise<JsonObject>;
      readonly get: (worldId: string) => Promise<JsonObject>;
      readonly replace: (worldId: string, input: unknown) => Promise<JsonObject>;
      readonly listCharacters: (worldId: string, input?: NimiLocalAppWorldCharacterListInput) => Promise<readonly JsonObject[]>;
      readonly getCharacter: (characterId: string) => Promise<JsonObject>;
      readonly createCharacter: (worldId: string, input: unknown) => Promise<JsonObject>;
      readonly replaceCharacter: (characterId: string, input: unknown) => Promise<JsonObject>;
      readonly listEntities: (worldId: string, input?: NimiLocalAppWorldEntityListInput) => Promise<readonly JsonObject[]>;
      readonly getEntity: (entityId: string) => Promise<JsonObject>;
      readonly createEntity: (worldId: string, input: unknown) => Promise<JsonObject>;
      readonly listRelationships: (worldId: string, input?: NimiLocalAppWorldRelationshipListInput) => Promise<readonly JsonObject[]>;
      readonly getRelationship: (relationshipId: string) => Promise<JsonObject>;
    };
    readonly personaCharacter: {
      readonly listOwned: (input?: NimiLocalAppPersonaCharacterListOwnedInput) => Promise<readonly JsonObject[]>;
      readonly getOwned: (personaCharacterId: string) => Promise<JsonObject>;
      readonly create: (input: JsonObject) => Promise<JsonObject>;
      readonly replace: (input: JsonObject) => Promise<JsonObject>;
      readonly delete: (personaCharacterId: string) => Promise<JsonObject>;
    };
    readonly realtime: {
      readonly open: () => Promise<JsonObject>;
      readonly subscribe: (input: JsonObject) => Promise<NimiLocalAppRealtimeSubscription>;
      readonly ack: (input: JsonObject) => Promise<JsonObject>;
      readonly closeSubscription: (input: JsonObject) => Promise<JsonObject>;
      readonly closeChannel: (input: JsonObject) => Promise<JsonObject>;
    };
  };
  readonly agents: import('@nimiplatform/kit/core/sdk-contract').NimiAppCharacterDiscoveryShell & {
    readonly getIntroduction: (input: { readonly agentHandle: string }) => Promise<JsonObject>;
    readonly listReferences: () => Promise<readonly NimiLocalAppAgentReference[]>;
  };
  readonly agentWork: NimiLocalAppAgentWorkShell;
  readonly integration: NimiLocalAppIntegrationShell;
  readonly agentConfigure: NimiLocalAppAgentConfigureShellSurface;
  readonly utopia: NimiLocalAppUtopiaShell;
  readonly conversation: {
    readonly readMessage: (input: NimiLocalAppConversationScopeInput & { readonly messageId: string }) => Promise<JsonObject>;
    readonly cancelFollowUp:(input:NimiLocalAppConversationFollowUpCancelInput)=>Promise<JsonObject>;
    readonly open: (input: {
      readonly agentHandle: string;
    }) => Promise<JsonObject>;
    readonly send: (input: ConversationSendInput) => Promise<JsonObject>;
    readonly uploadAttachment: (input: NimiLocalAppConversationScopeInput & {
      readonly mimeType: string;
      readonly displayName?: string;
      readonly bytes: Uint8Array;
    }) => Promise<JsonObject>;
    readonly readArtifact: (input: NimiLocalAppConversationScopeInput & {
      readonly artifactId: string;
    }) => Promise<NimiLocalAppConversationArtifactReadResult>;
    readonly transcribeVoice: (input: NimiLocalAppConversationScopeInput & {
      readonly requestId: string;
      readonly mimeType: string;
      readonly audioBytes: Uint8Array;
    }, options?: { readonly signal?: AbortSignal }) => Promise<JsonObject>;
    readonly renderVoice: (input: NimiLocalAppConversationScopeInput & {
      readonly messageId: string;
      readonly requestId: string;
    }) => Promise<JsonObject>;
    readonly interruptTurn: (input: NimiLocalAppConversationScopeInput & { readonly expectedTurnId?: string }) => Promise<JsonObject>;
    readonly subscribe: (input: NimiLocalAppConversationScopeInput) => Promise<NimiLocalAppConversationSubscription>;
    readonly snapshot: (input: NimiLocalAppConversationScopeInput) => Promise<JsonObject>;
  };
  readonly embodiment: NimiLocalAppEmbodimentShellSurface;
  readonly activity: NimiLocalAppActivityShellSurface;
  readonly agentRealtime: {
    readonly open: (input: JsonObject) => Promise<JsonObject>;
    readonly appendInput: (input: JsonObject) => Promise<JsonObject>;
    readonly subscribe: (input: JsonObject) => Promise<NimiLocalAppRealtimeSubscription>;
    readonly status: (input: JsonObject) => Promise<JsonObject>;
    readonly interruptOutput: (input: JsonObject) => Promise<JsonObject>;
    readonly close: (input: JsonObject) => Promise<JsonObject>;
  };
};

export function createNimiLocalAppStandardShellSurface(): NimiLocalAppStandardShellSurface {
  return {
    session: { status: getNimiLocalAppSessionStatus },
    host: { getLocale: getShellHostLocale },
    utopia: {
      snapshot: () => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUtopiaSnapshot'], {}),
      update: input => invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUtopiaUpdate'], input),
    },
    ai: {
      text: {
        generateCandidate: generateNimiLocalAppTextCandidate,
        streamTurn: streamNimiLocalAppTextTurn,
      },
      scenario: {
        execute: executeNimiLocalAppScenario,
      },
      scenarioJobs: {
        submit: submitNimiLocalAppScenarioJob,
        get: getNimiLocalAppScenarioJob,
        subscribe: subscribeNimiLocalAppScenarioJob,
        cancel: cancelNimiLocalAppScenarioJob,
      },
      artifacts: {
        read: readNimiLocalAppScenarioArtifact,
        upload: uploadNimiLocalAppScenarioArtifact,
      },
      voiceAssets: {
        delete: deleteNimiLocalAppVoiceAsset,
        list: listNimiLocalAppVoiceAssets,
      },
      realtime: {
        open: openNimiLocalAppAiRealtime,
        appendInput: appendNimiLocalAppAiRealtimeInput,
        submitOwnerControl: submitNimiLocalAppAiRealtimeOwnerControl,
        subscribe: subscribeNimiLocalAppAiRealtime,
        interruptOutput: interruptNimiLocalAppAiRealtimeOutput,
        close: closeNimiLocalAppAiRealtime,
      },
      videoSessions: {
        open: (input) => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionOpen'], input),
        submitFrame: (input) => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionSubmit'], input),
        read: (input) => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionRead'], input),
        close: (input) => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.videoSessionClose'], input),
      },
    },
    aiConfig: {
      get: getNimiLocalAppAIConfig,
      overwrite: overwriteNimiLocalAppAIConfig,
      listOptions: listNimiLocalAppAIConfigOptions,
    },
    storage: {
      readJson: readNimiLocalAppStorageJson,
      writeJson: writeNimiLocalAppStorageJson,
      removeJson: removeNimiLocalAppStorageJson,
      assets: createNimiLocalAppAssetShell(),
    },
    realm: {
      chat: {
        list: listNimiLocalAppRealmChats,
      },
      worldCore: {
        getCreationEligibility: getNimiLocalAppWorldCreationEligibility,
        list: listNimiLocalAppWorldCores,
        create: createNimiLocalAppWorldCore,
        get: getNimiLocalAppWorldCore,
        replace: replaceNimiLocalAppWorldCore,
        listCharacters: listNimiLocalAppWorldCharacters,
        getCharacter: getNimiLocalAppWorldCharacter,
        createCharacter: createNimiLocalAppWorldCharacter,
        replaceCharacter: replaceNimiLocalAppWorldCharacter,
        listEntities: listNimiLocalAppWorldEntities,
        getEntity: getNimiLocalAppWorldEntity,
        createEntity: createNimiLocalAppWorldEntity,
        listRelationships: listNimiLocalAppWorldRelationships,
        getRelationship: getNimiLocalAppWorldRelationship,
      },
      personaCharacter: {
        listOwned: listNimiLocalAppOwnedPersonaCharacters,
        getOwned: getNimiLocalAppOwnedPersonaCharacter,
        create: createNimiLocalAppPersonaCharacter,
        replace: replaceNimiLocalAppPersonaCharacter,
        delete: deleteNimiLocalAppPersonaCharacter,
      },
      realtime: {
        open: openNimiLocalAppRealmRealtime,
        subscribe: subscribeNimiLocalAppRealmRealtime,
        ack: ackNimiLocalAppRealmRealtime,
        closeSubscription: closeNimiLocalAppRealmRealtimeSubscription,
        closeChannel: closeNimiLocalAppRealmRealtimeChannel,
      },
    },
    agents: {
      listCharacters: input => { const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.characterSourceList']; return invokeChecked(command, input, value => parseOpaquePersonaProjection(value, command)); },
      connectCharacter: input => { const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.characterSourceConnect']; return invokeChecked(command, input, value => parseOpaquePersonaProjection(value, command)); },
      getIntroduction: (input) => {
        const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentIntroductionGet'];
        return invokeChecked(command, input, (value) => parseOpaquePersonaProjection(value, command));
      },
      listReferences: listNimiLocalAppAgentReferences,
    },
    agentConfigure: {
      conversationContext: { update: updateNimiLocalAppAgentConversationContext },
      manager: {
        snapshot: getNimiLocalAppAgentManagerSnapshot,
      },
      sharedAIConfig: {
        get: getNimiLocalAppSharedAgentAIConfig,
        overwrite: overwriteNimiLocalAppSharedAgentAIConfig,
        listOptions: listNimiLocalAppSharedAgentAIConfigOptions,
      },
      autonomy: {
        snapshot: getNimiLocalAppAgentAutonomySnapshot,
        update: updateNimiLocalAppAgentAutonomy,
      },
      presentation: {
        snapshot: getNimiLocalAppAgentPresentationSnapshot,
        readAsset: readNimiLocalAppAgentPresentationAsset,
        commit: commitNimiLocalAppAgentPresentation,
      },
      memory: {
        inspect: inspectNimiLocalAppAgentMemory,
        correct: correctNimiLocalAppAgentMemory,
        forget: forgetNimiLocalAppAgentMemory,
        setEnabled: setNimiLocalAppAgentMemoryEnabled,
        deleteAll: deleteAllNimiLocalAppAgentMemory,
      },
    },
    agentWork: {
      listReferences: async () => { const value = await invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkReferenceList'], {}); return value.references; },
      start: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkStart'], input as unknown as JsonObject),
      get: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkGet'], input as unknown as JsonObject),
      status: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkStatus'], input as unknown as JsonObject),
      listToolCalls: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkToolCallsList'], input as unknown as JsonObject),
      submitToolResult: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkToolResultSubmit'], input as unknown as JsonObject),
      cancel: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkCancel'], input as unknown as JsonObject),
      subscribe: input => invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkSubscribe'], { payload: input as unknown as JsonObject }, value => { const record = assertRecord(value, 'Agent work subscription'); return new LocalAppPullSubscription(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkSubscribe'], requiredText(record.subscriptionId, 'subscriptionId', 'Agent work', MAX_IDENTIFIER_LENGTH), 'Agent work'); }),
    },
    integration: {
      listCatalog: () => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListCatalog'], {}),
      listConnections: () => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListConnections'], {}),
      invoke: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationInvoke'], input as unknown as JsonObject),
      getCall: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetCall'], input as unknown as JsonObject),
      listCalls: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationListCalls'], input as unknown as JsonObject),
      cancelCall: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCancelCall'], input as unknown as JsonObject),
      registerProvider: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationRegisterProvider'], input as unknown as JsonObject),
      unregisterProvider: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationUnregisterProvider'], input as unknown as JsonObject),
      pollProvider: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPollProvider'], input as unknown as JsonObject),
      completeProvider: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCompleteProvider'], input as unknown as JsonObject),
      getManagement: () => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetManagement'], {}),
      putConnection: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPutConnection'], input as unknown as JsonObject),
      removeConnection: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationRemoveConnection'], input as unknown as JsonObject),
      setPermission: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationSetPermission'], input as unknown as JsonObject),
      startConnectionSetup: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationStartConnectionSetup'], input as unknown as JsonObject),
      getConnectionSetup: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationGetConnectionSetup'], input as unknown as JsonObject),
      submitConnectionSetup: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationSubmitConnectionSetup'], input as unknown as JsonObject),
      cancelConnectionSetup: input => invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationCancelConnectionSetup'], input as unknown as JsonObject),
    },
    conversation: {
      cancelFollowUp: cancelNimiLocalAppConversationFollowUp,
      open: openNimiLocalAppConversation,
      send: sendNimiLocalAppConversationTurn,
      uploadAttachment: uploadNimiLocalAppConversationAttachment,
      readArtifact: readNimiLocalAppConversationArtifact,
      transcribeVoice: transcribeNimiLocalAppConversationVoice,
      renderVoice: renderNimiLocalAppConversationVoice,
      interruptTurn: interruptNimiLocalAppConversationTurn,
      subscribe: subscribeNimiLocalAppConversation,
      snapshot: getNimiLocalAppConversationSnapshot,
      readMessage: readNimiLocalAppConversationMessage,
    },
    embodiment: {
      snapshot: getNimiLocalAppEmbodimentSnapshot,
      subscribe: subscribeNimiLocalAppEmbodiment,
    },
    activity: {
      put: putNimiLocalAppActivity,
      list: listNimiLocalAppActivities,
      subscribe: subscribeNimiLocalAppActivityChanges,
      markRead: markNimiLocalAppActivityRead,
      open: openNimiLocalAppActivity,
      openRequests: {
        subscribe: subscribeNimiLocalAppActivityOpenRequests,
        complete: completeNimiLocalAppActivityOpenRequest,
      },
    },
    agentRealtime: {
      open: openNimiLocalAppAgentRealtime,
      appendInput: appendNimiLocalAppAgentRealtimeInput,
      subscribe: subscribeNimiLocalAppAgentRealtime,
      status: getNimiLocalAppAgentRealtimeStatus,
      interruptOutput: interruptNimiLocalAppAgentRealtimeOutput,
      close: closeNimiLocalAppAgentRealtime,
    },
  };
}

export function getNimiLocalAppAIConfig(query?: NimiAIConfigQuery): Promise<NimiAIConfigSnapshot> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigGet'];
  return invokeChecked(command, query ?? {}, (value) => parseAppAIConfigSnapshot(value, command));
}

export function overwriteNimiLocalAppAIConfig(
  input: NimiAIConfigOverwriteInput,
): Promise<NimiAIConfigOverwriteResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigOverwrite'];
  const payload = {
    ...(input.record ? {record:input.record} : {}),
    expectedRevision: requiredText(input.expectedRevision, 'expectedRevision', command, MAX_IDENTIFIER_LENGTH),
    capabilities: canonicalAIConfigCapabilities(input.capabilities, command),
  };
  return invokeChecked(command, payload, (value) => parseAppAIConfigOverwrite(value, command));
}

export function listNimiLocalAppAIConfigOptions(
  query: NimiAIConfigOptionsQuery,
): Promise<NimiAIConfigOptionsResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigLocalOptions'];
  const payload = query.kind === 'preset-voices'
    ? { kind: query.kind, capabilityContract: '', search: '' }
    : {
        kind: query.kind,
        capabilityContract: requiredText(query.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH),
        ...(query.kind === 'cloud-targets'
          ? { connectorRef: requiredText(query.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH) }
          : {}),
        ...(query.kind === 'external-targets'
          ? { executorRef: requiredText(query.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH) }
          : {}),
        search: query.search ?? '',
      };
  return invokeChecked(command, payload, (value) => parseAppAIConfigOptions(value, command));
}

export function getNimiLocalAppSessionStatus(): Promise<NimiLocalAppSessionStatus> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sessionStatus'];
  return invokeChecked(command, {}, (value) => parseSessionStatus(value, command));
}

export function generateNimiLocalAppTextCandidate(
  input: NimiLocalAppTextCandidateInput,
): Promise<NimiLocalAppTextCandidateResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.textGenerateCandidate'];
  const payload = canonicalTextCandidateInput(input, command);
  return invokeChecked(
    command,
    { payload },
    (value) => parseTextCandidate(value, command),
  );
}

function canonicalTextCandidateInput(
  input: NimiLocalAppTextCandidateInput,
  command: string,
): JsonObject {
  return canonicalTextInputBase(
    input,
    command,
    ['messages', 'temperature', 'topP', 'maxTokens'],
  );
}

function canonicalTextTurnInput(
  input: NimiLocalAppTextTurnInput,
  command: string,
): JsonObject {
  // @nimi-authority: rule.nimi.sdks.feature-clients.local-app-text-behaviors
  try {
    return validateNimiLocalAppTextInput(input) as unknown as JsonObject;
  } catch {
    throw invalidInput(command, 'text input is invalid');
  }
}

function canonicalTextInputBase(
  input: NimiLocalAppTextCandidateInput,
  command: string,
  allowedKeys: readonly string[],
): JsonObject {
  assertAllowedInputKeys(
    input,
    allowedKeys,
    ['messages'],
    command,
  );
  if (!Array.isArray(input.messages)
    || input.messages.length === 0
    || input.messages.length > MAX_TEXT_CANDIDATE_MESSAGES) {
    throw invalidInput(command, 'messages is invalid');
  }
  let promptBytes = 0;
  let sawSystem = false;
  let sawUser = false;
  const messages = input.messages.map((message, index) => {
    assertExactInput(message, ['role', 'text'], command);
    if (message.role === 'system') {
      if (sawSystem || sawUser) throw invalidInput(command, 'system message order is invalid');
      sawSystem = true;
    } else if (message.role === 'user') {
      sawUser = true;
    } else {
      throw invalidInput(command, `messages[${index}].role is invalid`);
    }
    const text = requiredUtf8Text(
      message.text,
      `messages[${index}].text`,
      command,
      MAX_TEXT_CANDIDATE_MESSAGE_BYTES,
    );
    promptBytes += new TextEncoder().encode(message.role).byteLength
      + new TextEncoder().encode(text).byteLength;
    if (promptBytes > MAX_TEXT_CANDIDATE_PROMPT_BYTES) {
      throw invalidInput(command, 'messages exceed the prompt bound');
    }
    return { role: message.role, text };
  });
  if (!sawUser) throw invalidInput(command, 'at least one user message is required');
  const output: JsonObject = { messages: messages as unknown as JsonValue };
  if (input.temperature !== undefined) output.temperature = boundedFiniteNumber(input.temperature, 'temperature', command, 0, 2);
  if (input.topP !== undefined) output.topP = boundedFiniteNumber(input.topP, 'topP', command, 0, 1);
  if (input.maxTokens !== undefined) output.maxTokens = boundedSafeInteger(input.maxTokens, 'maxTokens', command, 0, MAX_TEXT_CANDIDATE_TOKENS);
  return output;
}

export async function streamNimiLocalAppTextTurn(
  input: NimiLocalAppTextTurnInput,
): Promise<NimiLocalAppStream<NimiLocalAppTextTurnEvent>> {
  const command = AIC_COMMANDS.textTurnStream;
  let deltaBytes = 0;
  return openNimiLocalAppAIStream(
    command,
    canonicalTextTurnInput(input, command),
    (value) => {
      const event = parseTextTurnEvent(value, command);
      if ((event.type === 'delta' || event.type === 'reasoning-summary') && typeof event.text === 'string') {
        deltaBytes += new TextEncoder().encode(event.text).byteLength;
      }
      if (event.type === 'tool-call') deltaBytes += new TextEncoder().encode(JSON.stringify(event.toolCall)).byteLength;
      if (event.type === 'reasoning-continuity') deltaBytes += event.carrier.payload.length;
      if (deltaBytes > MAX_TEXT_CANDIDATE_RESULT_BYTES) throw new Error(`${command}: text-turn output is too large`);
      return event as NimiLocalAppTextTurnEvent;
    },
  );
}

// @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
export function executeNimiLocalAppScenario(
  spec: NimiLocalAppScenarioExecuteSpec,
  options?: NimiLocalAppScenarioExecuteOptions,
): Promise<NimiLocalAppScenarioExecuteResult> {
  const command = AIC_COMMANDS.scenarioExecute;
  const call = scenarioExecuteOptions(options, command);
  const canonical = canonicalScenarioSpec(spec, command);
  const signal = call.signal;
  if (signal?.aborted) return Promise.reject(scenarioExecuteAbortError());
  // A renderer correlation only names this call for cancel on the same
  // command; the Host keeps it per sender and chooses the native identity.
  const callId = signal ? createScenarioExecuteCallId() : undefined;
  const operation = invokeChecked(command, { payload: {
    spec: canonical,
    ...(callId ? { callId } : {}),
    ...(call.timeoutMs !== undefined ? { timeoutMs: call.timeoutMs } : {}),
  } }, (value) => parseScenarioExecute(value, command, canonical));
  if (!signal || !callId) return operation;
  return abortableScenarioExecute(command, callId, signal, operation);
}

const MAX_SCENARIO_EXECUTE_TIMEOUT_MS = 120_000;
let scenarioExecuteCallSequence = 0;

function scenarioExecuteOptions(
  options: NimiLocalAppScenarioExecuteOptions | undefined,
  command: string,
): NimiLocalAppScenarioExecuteOptions {
  if (options === undefined) return {};
  assertAllowedInputKeys(options, ['signal', 'timeoutMs'], [], command);
  const signal = options.signal;
  if (signal !== undefined && (!signal || typeof signal !== 'object' || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    throw invalidInput(command, 'signal must be an AbortSignal');
  }
  return {
    ...(signal !== undefined ? { signal } : {}),
    ...(options.timeoutMs !== undefined
      ? { timeoutMs: boundedSafeInteger(options.timeoutMs, 'timeoutMs', command, 1, MAX_SCENARIO_EXECUTE_TIMEOUT_MS) }
      : {}),
  };
}

function createScenarioExecuteCallId(): string {
  scenarioExecuteCallSequence += 1;
  const random = new Uint32Array(2);
  const crypto = (globalThis as { readonly crypto?: { getRandomValues?: (array: Uint32Array) => Uint32Array } }).crypto;
  if (typeof crypto?.getRandomValues === 'function') {
    crypto.getRandomValues(random);
  } else {
    random[0] = Math.floor(Math.random() * 0x1_0000_0000);
    random[1] = Math.floor(Math.random() * 0x1_0000_0000);
  }
  return `scenario-execute-${Date.now().toString(36)}-${scenarioExecuteCallSequence}-${random[0]!.toString(36)}${random[1]!.toString(36)}`;
}

function scenarioExecuteAbortError(): Error {
  const error = new Error('Local-app scenario execution was canceled.');
  error.name = 'AbortError';
  return error;
}

function abortableScenarioExecute(
  command: string,
  callId: string,
  signal: AbortSignal,
  operation: Promise<NimiLocalAppScenarioExecuteResult>,
): Promise<NimiLocalAppScenarioExecuteResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => {
      // Settle without waiting for Runtime; the Host drops the native call.
      void invoke(command, { payload: { action: 'cancel', callId } }).catch(() => undefined);
      finish(() => reject(scenarioExecuteAbortError()));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
export function submitNimiLocalAppScenarioJob(
  spec: NimiLocalAppScenarioJobSpec,
  options: NimiLocalAppScenarioJobSubmitOptions = {},
): Promise<NimiLocalAppScenarioJobSubmitResult> {
  const command = AIC_COMMANDS.scenarioJobSubmit;
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const startedAtMs = Date.now();
  const timeoutMs = options.timeoutMs ?? 0;
  const clientSubmissionId = options.clientSubmissionId;
  if (clientSubmissionId !== undefined && (typeof clientSubmissionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientSubmissionId))) {
    throw invalidInput(command, 'clientSubmissionId requires a bounded Job action id');
  }
  const configRef = options.configRef;
  if (configRef !== undefined && (typeof configRef !== 'string' || !/^(main|[0-9a-f]{32})$/.test(configRef))) {
    throw invalidInput(command, 'configRef requires main or a 32-hex record ref');
  }
  return invokeChecked(command, { payload: {
    spec: canonicalScenarioSpec(spec, command),
    timeoutMs: boundedSafeInteger(timeoutMs, 'timeoutMs', command, 0, 2_147_483_647),
    ...(clientSubmissionId !== undefined ? { clientSubmissionId } : {}),
    ...(configRef !== undefined ? { configRef } : {}),
  } },
    (value) => parseScenarioJobSubmit(value, command)).then(result => {
      rememberNimiScenarioJobSubmission(result.job, refusalEpoch, startedAtMs);
      return result;
    });
}

export function getNimiLocalAppScenarioJob(jobId: string, clientSubmissionId?: string): Promise<NimiLocalAppScenarioJobGetResult> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const command = AIC_COMMANDS.scenarioJobGet;
  if (clientSubmissionId !== undefined && (jobId !== '' || typeof clientSubmissionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientSubmissionId))) {
    throw invalidInput(command, 'exactly one bounded Job selector is required');
  }
  return invokeChecked(command, { payload: clientSubmissionId === undefined ? { jobId: requiredText(jobId, 'jobId', command, 128) } : { clientSubmissionId } },
    (value) => parseScenarioJobGet(value, command)).then(result => {
      if (result.job) observeNimiSubmittedJob(result.job, refusalEpoch);
      return result;
    });
}

export async function subscribeNimiLocalAppScenarioJob(
  jobId: string,
): Promise<NimiLocalAppStream<NimiLocalAppScenarioJobEvent>> {
  const command = AIC_COMMANDS.scenarioJobSubscribe;
  return openNimiLocalAppAIStream(
    command,
    { jobId: requiredText(jobId, 'jobId', command, 128) },
    (value) => parseScenarioJobEvent(value, command) as NimiLocalAppScenarioJobEvent,
    jobId,
  );
}

export function cancelNimiLocalAppScenarioJob(
  jobId: string,
  reason = '',
): Promise<{ readonly job: NimiLocalAppScenarioJob }> {
  const command = AIC_COMMANDS.scenarioJobCancel;
  if (typeof reason !== 'string' || reason.trim() !== reason || reason.length > 512 || reason.includes('\0')) {
    throw invalidInput(command, 'reason is invalid');
  }
  return invokeChecked(command, { payload: {
    jobId: requiredText(jobId, 'jobId', command, 128), reason,
  } }, (value) => parseScenarioJobEnvelope(value, command));
}

export function readNimiLocalAppScenarioArtifact(artifactId: string): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number }> {
  const command = AIC_COMMANDS.artifactRead;
  return invokeChecked(command, { payload: {
    artifactId: requiredText(artifactId, 'artifactId', command, 128),
  } }, (value) => parseArtifactRead(value, command));
}

export function uploadNimiLocalAppScenarioArtifact(input: NimiLocalAppArtifactUploadShellInput): Promise<NimiLocalAppArtifactUploadResult> {
  const command = AIC_COMMANDS.artifactUpload;
  const prepared = validateNimiLocalAppArtifactUploadShellInput(input);
  return invokeChecked(command, { payload: prepared }, (value) => validateNimiLocalAppArtifactUploadResult(value, prepared));
}

export function deleteNimiLocalAppVoiceAsset(voiceAssetId: string): Promise<{ readonly deleted: true }> {
  const command = AIC_COMMANDS.voiceAssetsDelete;
  const id = requiredUtf8Text(voiceAssetId, 'voiceAssetId', command, 128);
  return invokeChecked(command, { payload: { voiceAssetId: id } }, (value) => {
    const record = assertRecord(value, command);
    if (Object.keys(record).length !== 1 || record.deleted !== true) throw new Error(command + ': deletion was not confirmed');
    return { deleted: true as const };
  });
}

export function listNimiLocalAppVoiceAssets(
  input: { readonly pageSize?: number; readonly pageToken?: string } = {},
): Promise<{ readonly assets: readonly NimiLocalAppVoiceAsset[]; readonly nextPageToken: string }> {
  const command = AIC_COMMANDS.voiceAssetsList;
  assertAllowedInputKeys(input, ['pageSize', 'pageToken'], [], command);
  const pageSize = input.pageSize === undefined ? 0 : nonNegativeInteger(input.pageSize, command, 'pageSize');
  const pageToken = input.pageToken ?? '';
  if (pageSize > 200 || !/^[0-9]{0,10}$/u.test(pageToken)) throw invalidInput(command, 'page is invalid');
  return invokeChecked(command, { payload: { pageSize, pageToken } },
    (value) => parseVoiceAssetsList(value, command));
}

function canonicalScenarioSpec(spec: unknown, command: string): JsonObject {
  const record = assertRecord(spec, `${command}: scenario spec must be an object`);
  if (record.type === 'audio-speaker-embed') {
    if (command !== AIC_COMMANDS.scenarioJobSubmit) throw invalidInput(command, 'Speaker representation is an asynchronous Scenario');
    try { validateNimiLocalAppSpeakerEmbedSpec(record); }
    catch { throw invalidInput(command, 'Speaker representation input is invalid'); }
  }
  if (record.type === 'text-decide') {
    if (command !== AIC_COMMANDS.scenarioExecute) throw invalidInput(command, 'text-decide is a synchronous Scenario');
    // App JSON is carried as its canonical text, so its keys are product
    // content rather than projection fields.
    try { return validateNimiLocalAppTextDecideShellSpec(record) as unknown as JsonObject; }
    catch { throw invalidInput(command, 'text decision input is invalid'); }
  }
  if (record.type === 'music-transcribe') {
    try { validateNimiLocalAppMusicTranscribeSpec(record); }
    catch { throw invalidInput(command, 'Music transcription input is invalid'); }
  }
  if (record.type === 'audio-voice-convert') {
    try { validateNimiLocalAppVoiceConvertSpec(record); }
    catch { throw invalidInput(command, 'Voice conversion input is invalid'); }
  }
  if (record.type === 'music-generate') {
    try { validateNimiLocalAppMusicGenerateSpec(record); }
    catch { throw invalidInput(command, 'Music generation input is invalid'); }
  }
  if (record.type === 'text-generate' && command === AIC_COMMANDS.scenarioExecute) {
    const { type, ...input } = record;
    return { type, ...canonicalTextTurnInput(input as unknown as NimiLocalAppTextTurnInput, command) };
  }
  const audio = record.type === 'local-speech-transcribe' || record.type === 'speech-transcribe' || record.type === 'audio-separate' || record.type === 'audio-speaker-embed'
    ? record.audioSource
    : record.type === 'voice-create' ? record.referenceAudio : undefined;
  const audioRecord = audio && typeof audio === 'object' && !Array.isArray(audio) ? audio as JsonObject : undefined;
  let inlineBytes: Uint8Array | undefined;
  if (audioRecord?.type === 'bytes') {
    const limit = (record.type === 'voice-create' ? 20 : 32) * 1024 * 1024;
    const bytes: unknown = audioRecord.bytes;
    if (!isNimiLocalAppByteView(bytes) || bytes.byteLength === 0 || bytes.byteLength > limit) {
      throw invalidInput(command, 'inline audio bytes are invalid');
    }
    inlineBytes = bytes;
  }
  validateProjectionValue(record as JsonValue, command);
  // The declared audio bytes have their own bound; measure only the remaining
  // JSON structure against the spec budget.
  const encoded = JSON.stringify(record, (_key, value: unknown) =>
    inlineBytes && value === inlineBytes ? `[inline-bytes:${inlineBytes.byteLength}]` : value);
  if (new TextEncoder().encode(encoded).byteLength > 40 * 1024 * 1024) {
    throw invalidInput(command, 'scenario spec exceeds the input bound');
  }
  return { ...record } as JsonObject;
}

export function listNimiLocalAppWorldCores(
  input: NimiLocalAppWorldCoreListInput = {},
): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreList'];
  assertAllowedInputKeys(input, ['take', 'visibility'], [], command);
  const payload: JsonObject = {};
  if (input.take !== undefined) payload.take = nonNegativeInteger(input.take, command, 'take');
  if (input.visibility !== undefined) payload.visibility = worldVisibility(input.visibility, command);
  return invokeChecked(command, { payload }, (value) => {
    if (!Array.isArray(value)) throw new Error(`${command}: result must be an array`);
    return Object.freeze(value.map((entry) => parseWorldCreatorProjection(entry, command)));
  });
}

export function createNimiLocalAppWorldCore(input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreCreate'];
  const record = assertRecord(input, `${command}: input must be an object`);
  assertAllowedInputKeys(
    record,
    ['core', 'id', 'lorebookDeclaration', 'origin', 'visibility'],
    ['core', 'lorebookDeclaration', 'origin'],
    command,
  );
  const core = assertRecord(record.core, `${command}: core must be an object`);
  const lorebookDeclaration = assertRecord(
    record.lorebookDeclaration,
    `${command}: lorebookDeclaration must be an object`,
  );
  const origin = assertRecord(record.origin, `${command}: origin must be an object`);
  assertAllowedInputKeys(
    origin,
    ['kind', 'parentCharacterId', 'parentWorldId', 'sourceContentHash', 'sourceId', 'sourceVersion'],
    ['kind'],
    command,
  );
  if (!['manual', 'forge', 'worldCharacterDerivation', 'import', 'system'].includes(String(origin.kind))) {
    throw invalidInput(command, 'origin.kind is invalid');
  }
  for (const key of ['parentCharacterId', 'parentWorldId', 'sourceContentHash', 'sourceId', 'sourceVersion']) {
    if (origin[key] !== undefined) requiredText(origin[key], `origin.${key}`, command, MAX_IDENTIFIER_LENGTH);
  }
  if (record.id !== undefined) requiredText(record.id, 'id', command, MAX_IDENTIFIER_LENGTH);
  if (record.visibility !== undefined) worldVisibility(record.visibility, command);
  validateStorageJsonValue(core, command);
  validateStorageJsonValue(lorebookDeclaration, command);
  const encoded = JSON.stringify(record);
  if (new TextEncoder().encode(encoded).byteLength > MAX_WORLD_CORE_REQUEST_BYTES) {
    throw invalidInput(command, 'world core exceeds the request bound');
  }
  return invokeChecked(
    command,
    { payload: record },
    (value) => parseWorldCreatorProjection(value, command),
  );
}

export function listNimiLocalAppOwnedPersonaCharacters(
  input: NimiLocalAppPersonaCharacterListOwnedInput = {},
): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterListOwned'];
  assertAllowedInputKeys(input, ['worldId', 'visibility', 'afterId', 'take'], [], command);
  const payload: JsonObject = {};
  if (input.worldId !== undefined) payload.worldId = requiredText(input.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH);
  if (input.visibility !== undefined) payload.visibility = personaWritableVisibility(input.visibility, command);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, (value) => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(`${command}: result must be a bounded array`);
    return Object.freeze(value.map((entry) => parseOpaquePersonaProjection(entry, command)));
  });
}

export function getNimiLocalAppOwnedPersonaCharacter(personaCharacterId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterGetOwned'];
  return invokeChecked(
    command,
    { payload: { personaCharacterId: requiredText(personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH) } },
    (value) => parseOpaquePersonaProjection(value, command),
  );
}

export function createNimiLocalAppPersonaCharacter(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterCreate'];
  const payload = personaCharacterWriteInput(input, false, command);
  return invokeChecked(command, { payload }, (value) => parseOpaquePersonaProjection(value, command));
}

export function replaceNimiLocalAppPersonaCharacter(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterReplace'];
  const payload = personaCharacterWriteInput(input, true, command);
  return invokeChecked(command, { payload }, (value) => parseOpaquePersonaProjection(value, command));
}

export function deleteNimiLocalAppPersonaCharacter(personaCharacterId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterDelete'];
  const id = requiredText(personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH);
  return invokeChecked(command, { payload: { personaCharacterId: id } }, (value) => {
    const result = assertRecord(value, `${command}: result must be an object`);
    assertAllowedInputKeys(result, ['personaCharacterId', 'deleted'], ['personaCharacterId', 'deleted'], command);
    if (result.personaCharacterId !== id || result.deleted !== true) {
      throw new Error(`${command}: result is invalid`);
    }
    return Object.freeze({ personaCharacterId: id, deleted: true });
  });
}

export function listNimiLocalAppRealmChats(
  input: { readonly cursor?: string; readonly limit?: number } = {},
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmChatList'];
  assertAllowedInputKeys(input, ['cursor', 'limit'], [], command);
  const payload: JsonObject = {};
  if (input.cursor !== undefined) payload.cursor = requiredText(input.cursor, 'cursor', command, MAX_IDENTIFIER_LENGTH);
  if (input.limit !== undefined) payload.limit = boundedSafeInteger(input.limit, 'limit', command, 1, 50);
  return invokeChecked(command, { payload }, (value) => Object.freeze(parseSafeProjection(value, command)));
}

function personaCharacterWriteInput(input: JsonObject, replace: boolean, command: string): JsonObject {
  const record = assertRecord(input, `${command}: input must be an object`);
  const keys = replace
    ? ['personaCharacterId', 'baseContentHash', 'worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile']
    : ['worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile'];
  assertAllowedInputKeys(record, keys, keys, command);
  requiredText(record.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH);
  personaWritableVisibility(record.visibility, command);
  if (!record.origin || typeof record.origin !== 'object' || Array.isArray(record.origin)
    || !record.lorebookDeclaration || typeof record.lorebookDeclaration !== 'object' || Array.isArray(record.lorebookDeclaration)
    || !record.profile || typeof record.profile !== 'object' || Array.isArray(record.profile)) {
    throw invalidInput(command, 'origin, lorebookDeclaration, and profile must be objects');
  }
  if (replace) {
    requiredText(record.personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH);
    if (typeof record.baseContentHash !== 'string' || !/^[a-f0-9]{64}$/u.test(record.baseContentHash)) {
      throw invalidInput(command, 'baseContentHash is invalid');
    }
  }
  validateStorageJsonValue(record, command);
  if (new TextEncoder().encode(JSON.stringify(record)).byteLength > MAX_WORLD_CORE_REQUEST_BYTES) {
    throw new BridgeError('PersonaCharacter request is too large', command, {
      code: 'request-too-large', reasonCode: 'request-too-large', actionHint: 'reduce_persona_character_request', source: 'renderer',
    });
  }
  return { ...record } as JsonObject;
}

function parseOpaquePersonaProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command}: PersonaCharacter result must be an object`);
  validateStorageJsonValue(record, command);
  return Object.freeze(record);
}

export function listNimiLocalAppAgentReferences(): Promise<readonly NimiLocalAppAgentReference[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentReferenceList'];
  return invokeChecked(command, {}, (value) => {
    if (!Array.isArray(value)) throw new Error(`${command}: result must be an array`);
    const seen = new Set<string>();
    return Object.freeze(value.map((entry) => {
      const record = assertRecord(entry, `${command}: reference must be an object`);
      assertProjectionKeys(record, ['agentHandle', 'agentBinding', 'activityAgentRef', 'displayName', 'avatarUrl'], command, 'Agent reference');
      const activityAgentRef = requiredText(record.activityAgentRef, 'activityAgentRef', command, 64);
      if (!/^agr_[A-Za-z0-9_-]{1,60}$/u.test(activityAgentRef)) throw new Error(`${command}: activityAgentRef is invalid`);
      const agentBinding = requiredText(record.agentBinding, 'agentBinding', command, MAX_IDENTIFIER_LENGTH);
      if (!/^agent_binding_[A-Za-z0-9_-]{43}$/u.test(agentBinding)) throw new Error(`${command}: agentBinding is invalid`);
      const agentHandle = requiredText(record.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH);
      const displayName = requiredText(record.displayName, 'displayName', command, 256);
      if (!/^agent_ref_[A-Za-z0-9_-]{43}$/u.test(agentHandle) || seen.has(agentHandle)) {
        throw new Error(`${command}: agentHandle is invalid`);
      }
      seen.add(agentHandle);
      const avatarUrl = record.avatarUrl;
      if (avatarUrl !== null && !safeAgentAvatarUrl(avatarUrl)) {
        throw new Error(`${command}: avatarUrl is invalid`);
      }
      return Object.freeze({
        agentHandle: agentHandle as NimiLocalAppAgentHandle,
        agentBinding,
        activityAgentRef,
        displayName,
        avatarUrl: avatarUrl as string | null,
      });
    }));
  });
}

export function getNimiLocalAppSharedAgentAIConfig(): Promise<NimiAIConfigSnapshot> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigGet'];
  return invokeChecked(command, {}, (value) => parseSharedAgentAIConfigSnapshot(value, command));
}

export function overwriteNimiLocalAppSharedAgentAIConfig(
  input: NimiAIConfigOverwriteInput,
): Promise<NimiAIConfigOverwriteResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigOverwrite'];
  const payload = canonicalAIConfigCapabilities(input.capabilities, command);
  return invokeChecked(
    command,
    { payload: { expectedRevision: input.expectedRevision, capabilities: payload } },
    (value) => parseSharedAgentAIConfigOverwrite(value, command),
  );
}

export function listNimiLocalAppSharedAgentAIConfigOptions(
  query: NimiSharedLocalAgentAIConfigOptionsQuery,
): Promise<NimiSharedLocalAgentAIConfigOptionsResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigLocalOptions'];
  const voiceOptionsQuery = query.kind === 'preset-voices' || query.kind === 'voice-assets';
  return invokeChecked(command, {
    kind: query.kind,
    capabilityContract: voiceOptionsQuery
      ? ''
      : requiredText(query.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH),
    ...(query.kind === 'cloud-targets'
      ? { connectorRef: requiredText(query.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH) }
      : {}),
    ...(query.kind === 'external-targets'
      ? { executorRef: requiredText(query.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH) }
      : {}),
    search: voiceOptionsQuery ? '' : query.search ?? '',
  }, (value) => parseSharedAgentAIConfigOptions(value, command));
}

export function getNimiLocalAppAgentManagerSnapshot(input: {
  readonly agentHandle: string;
  readonly conversationAnchorId?: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentManagerSnapshot'];
  assertAllowedInputKeys(input, ['agentHandle', 'conversationAnchorId'], ['agentHandle'], command);
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    ...(input.conversationAnchorId === undefined
      ? {}
      : { conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH) }),
  });
}

export function getNimiLocalAppAgentAutonomySnapshot(
  input: { readonly agentHandle: string },
): Promise<JsonObject> {
  return invokeAgentConfigureHandle('local-app.agentAutonomySnapshot', input);
}
export function cancelNimiLocalAppConversationFollowUp(input:NimiLocalAppConversationFollowUpCancelInput):Promise<JsonObject>{
 const command=NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationFollowUpCancel'];
 assertExactInput(input,['agentHandle','conversationAnchorId','taskId','expectedRevision'],command);
 return invokeLocalAppRecord(command,{agentHandle:requiredText(input.agentHandle,'agentHandle',command,MAX_IDENTIFIER_LENGTH),conversationAnchorId:requiredText(input.conversationAnchorId,'conversationAnchorId',command,MAX_IDENTIFIER_LENGTH),taskId:requiredText(input.taskId,'taskId',command,MAX_IDENTIFIER_LENGTH),expectedRevision:decimalRevision(input.expectedRevision,'expectedRevision',command,false)});
}

export function updateNimiLocalAppAgentConversationContext(input: { readonly agentHandle: string; readonly conversationAnchorId: string; readonly expectedContextRevision: string; readonly firstTurnSequence: string; readonly omitSupplementalContext: boolean }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateConversationContext'];
  assertExactInput(input, ['agentHandle','conversationAnchorId','expectedContextRevision','firstTurnSequence','omitSupplementalContext'], command);
  if (typeof input.omitSupplementalContext !== 'boolean') throw invalidInput(command, 'omitSupplementalContext must be boolean');
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    expectedContextRevision: decimalRevision(input.expectedContextRevision, 'expectedContextRevision', command, false),
    firstTurnSequence: decimalRevision(input.firstTurnSequence, 'firstTurnSequence', command, true),
    omitSupplementalContext: input.omitSupplementalContext,
  });
}

export function updateNimiLocalAppAgentAutonomy(input: {
  readonly agentHandle: string;
  readonly expectedAutonomyRevision: string;
  readonly intent: unknown;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateAutonomy'];
  assertExactInput(input, ['agentHandle', 'expectedAutonomyRevision', 'intent'], command);
  validateProjectionValue(input.intent as JsonValue, command);
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    expectedAutonomyRevision: decimalRevision(
      input.expectedAutonomyRevision,
      'expectedAutonomyRevision',
      command,
      false,
    ),
    intent: input.intent as JsonValue,
  });
}

function agentPresentationIntentPayload(
  value: unknown,
  command: string,
  allowEmptyForImportedAsset = false,
): JsonObject {
  const intent = assertRecord(value, `${command}: intent must be an object`);
  if (Object.prototype.hasOwnProperty.call(intent, 'selectImportedResourcePack')) {
    assertExactInput(intent, ['selectImportedResourcePack'], command);
    if (intent.selectImportedResourcePack !== true) {
      throw invalidInput(command, 'intent.selectImportedResourcePack must be true');
    }
    return { selectImportedResourcePack: true };
  }
  if (Object.prototype.hasOwnProperty.call(intent, 'clearResourcePackSelection')) {
    assertExactInput(intent, ['clearResourcePackSelection'], command);
    if (intent.clearResourcePackSelection !== true) {
      throw invalidInput(command, 'intent.clearResourcePackSelection must be true');
    }
    return { clearResourcePackSelection: true };
  }
  const allowed = [
    'backendKind', 'avatarAssetRef', 'expressionProfileRef', 'idlePreset',
    'interactionPolicyRef', 'defaultVoiceReference', 'avatarAutoplay', 'backgroundAssetRef',
  ];
  assertAllowedInputKeys(intent, allowed, [], command);
  if (Object.keys(intent).length === 0 && !allowEmptyForImportedAsset) {
    throw invalidInput(command, 'intent requires a patch field');
  }
  if (intent.backendKind !== undefined
    && !['vrm', 'live2d', 'sprite2d', 'canvas2d', 'video'].includes(String(intent.backendKind))) {
    throw invalidInput(command, 'intent.backendKind is invalid');
  }
  if (intent.avatarAutoplay !== undefined && typeof intent.avatarAutoplay !== 'boolean') {
    throw invalidInput(command, 'intent.avatarAutoplay is invalid');
  }
  const projected: JsonObject = {};
  if (intent.backendKind !== undefined) projected.backendKind = intent.backendKind as string;
  for (const key of [
    'avatarAssetRef', 'expressionProfileRef', 'idlePreset', 'interactionPolicyRef',
    'defaultVoiceReference', 'backgroundAssetRef',
  ]) {
    if (intent[key] !== undefined) {
      if (typeof intent[key] !== 'string' || intent[key].trim() !== intent[key]
        || new TextEncoder().encode(intent[key]).byteLength > MAX_IDENTIFIER_LENGTH) {
        throw invalidInput(command, `intent.${key} is invalid`);
      }
      projected[key] = intent[key] as string;
    }
  }
  if (intent.avatarAutoplay !== undefined) projected.avatarAutoplay = intent.avatarAutoplay;
  return projected;
}

export function getNimiLocalAppAgentPresentationSnapshot(
  input: { readonly agentHandle: string },
): Promise<JsonObject> {
  return invokeAgentConfigureHandle('local-app.agentPresentationSnapshot', input);
}

export function readNimiLocalAppAgentPresentationAsset(input: {
  readonly agentHandle: string;
  readonly assetRef: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentPresentationReadAsset'];
  return invokeLocalAppRecord(command, identifiers(input, ['agentHandle', 'assetRef'], command));
}

export async function commitNimiLocalAppAgentPresentation(input: {
  readonly agentHandle: string;
  readonly expectedPresentationRevision: string;
  readonly intent: unknown;
  readonly importedAssets: readonly NimiLocalAppPresentationMaterialInput[];
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentCommitPresentation'];
  assertExactInput(
    input,
    ['agentHandle', 'expectedPresentationRevision', 'intent', 'importedAssets'],
    command,
  );
  if (!Array.isArray(input.importedAssets) || input.importedAssets.length > 2) {
    throw invalidInput(command, 'importedAssets is invalid');
  }
  const seenRoles = new Set<string>();
  let totalImportedBytes = 0;
  const importedAssets = input.importedAssets.map((asset, index) => {
    assertExactInput(asset, ['role', 'fileName', 'mediaType', 'content', 'sha256'], command);
    if (asset.role !== 'avatar' && asset.role !== 'background' && asset.role !== 'resource-pack') {
      throw invalidInput(command, `importedAssets[${index}].role is invalid`);
    }
    if (seenRoles.has(asset.role)) throw invalidInput(command, `importedAssets[${index}].role is duplicated`);
    seenRoles.add(asset.role);
    const contentLimit = asset.role === 'resource-pack' ? 2 * 1024 * 1024 : 64 * 1024 * 1024;
    if (!(asset.content instanceof Uint8Array)
      || asset.content.byteLength === 0
      || asset.content.byteLength > contentLimit) {
      throw invalidInput(command, `importedAssets[${index}].content is invalid`);
    }
    totalImportedBytes += asset.content.byteLength;
    if (totalImportedBytes > LOCAL_APP_PRESENTATION_COMMIT_MAX_BYTES) {
      throw invalidInput(command, 'importedAssets exceed the protected carrier byte limit');
    }
    if (asset.role === 'resource-pack'
      && (asset.mediaType !== 'application/vnd.nimi.resource-pack+zip'
        || !asset.fileName.toLowerCase().endsWith('.nimipack'))) {
      throw invalidInput(command, `importedAssets[${index}] is not a Resource Pack archive`);
    }
    return {
      role: asset.role,
      fileName: requiredText(asset.fileName, `importedAssets[${index}].fileName`, command, 512),
      mediaType: requiredText(asset.mediaType, `importedAssets[${index}].mediaType`, command, 512),
      content: Uint8Array.from(asset.content),
      sha256: requiredText(asset.sha256, `importedAssets[${index}].sha256`, command, 512),
    };
  });
  const intent = agentPresentationIntentPayload(input.intent, command, importedAssets.length > 0);
  if (intent.selectImportedResourcePack === true
    && (importedAssets.length !== 1 || importedAssets[0]?.role !== 'resource-pack')) {
    throw invalidInput(command, 'Resource Pack Apply requires exactly one Resource Pack archive');
  }
  if (intent.clearResourcePackSelection === true && importedAssets.length !== 0) {
    throw invalidInput(command, 'Resource Pack Clear cannot import assets');
  }
  if (intent.selectImportedResourcePack !== true
    && intent.clearResourcePackSelection !== true
    && importedAssets.some((asset) => asset.role === 'resource-pack')) {
    throw invalidInput(command, 'Resource Pack material requires Resource Pack Apply intent');
  }
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    expectedPresentationRevision: decimalRevision(
      input.expectedPresentationRevision,
      'expectedPresentationRevision',
      command,
      true,
    ),
    intent,
    importedAssets: importedAssets as unknown as JsonValue,
  });
}

export function inspectNimiLocalAppAgentMemory(input: {
  readonly agentHandle: string;
  readonly limit?: number;
  readonly pageToken?: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryInspect'];
  assertAllowedInputKeys(input, ['agentHandle', 'limit', 'pageToken'], ['agentHandle'], command);
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw invalidInput(command, 'limit is invalid');
  }
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    limit,
    pageToken: memoryPageToken(input.pageToken ?? '', command),
  });
}

export function correctNimiLocalAppAgentMemory(input: { readonly agentHandle: string; readonly memoryId: string; readonly correctedContent: string }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryCorrect'];
  assertExactInput(input, ['agentHandle', 'memoryId', 'correctedContent'], command);
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    memoryId: requiredText(input.memoryId, 'memoryId', command, MAX_IDENTIFIER_LENGTH),
    correctedContent: requiredText(input.correctedContent, 'correctedContent', command, 16 * 1024),
  });
}

export function forgetNimiLocalAppAgentMemory(input: { readonly agentHandle: string; readonly memoryIds: readonly string[]; readonly confirmed: true }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryForget'];
  assertExactInput(input, ['agentHandle', 'memoryIds', 'confirmed'], command);
  if (input.confirmed !== true || !Array.isArray(input.memoryIds) || input.memoryIds.length === 0 || input.memoryIds.length > 100) throw invalidInput(command, 'confirmed exact Memory targets are required');
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    memoryIds: input.memoryIds.map((id, index) => requiredText(id, `memoryIds[${index}]`, command, MAX_IDENTIFIER_LENGTH)),
    confirmed: true,
  });
}

export function setNimiLocalAppAgentMemoryEnabled(input: { readonly agentHandle: string; readonly enabled: boolean }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemorySwitch'];
  assertExactInput(input, ['agentHandle', 'enabled'], command);
  if (typeof input.enabled !== 'boolean') throw invalidInput(command, 'enabled is invalid');
  return invokeLocalAppRecord(command, { agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH), enabled: input.enabled });
}

export function deleteAllNimiLocalAppAgentMemory(input: { readonly agentHandle: string; readonly confirmed: true }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryDelete'];
  assertExactInput(input, ['agentHandle', 'confirmed'], command);
  if (input.confirmed !== true) throw invalidInput(command, 'confirmation is required');
  return invokeLocalAppRecord(command, { agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH), confirmed: true });
}

function invokeAgentConfigureHandle(
  operation: 'local-app.agentAutonomySnapshot' | 'local-app.agentPresentationSnapshot',
  input: { readonly agentHandle: string },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS[operation];
  return invokeLocalAppRecord(command, identifiers(input, ['agentHandle'], command));
}

function memoryPageToken(value: unknown, command: string): string {
  if (typeof value !== 'string' || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > 1024
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw invalidInput(command, 'pageToken is invalid');
  }
  return value;
}

export function openNimiLocalAppConversation(input: {
  readonly agentHandle: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationOpen'];
  return invokeLocalAppRecord(
    command,
    identifiers(input, ['agentHandle'], command),
  );
}

export function sendNimiLocalAppConversationTurn(input: ConversationSendInput): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSendTurn'];
  const regenerate = input?.retryOfTurnId !== undefined;
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'requestId', regenerate ? 'retryOfTurnId' : 'parts', ...(!regenerate && input.quote !== undefined ? ['quote' as const] : [])], command);
  const scope = {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    requestId: requiredText(input.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH),
  };
  return invokeLocalAppRecord(command, regenerate
    ? { ...scope, retryOfTurnId: requiredText(input.retryOfTurnId, 'retryOfTurnId', command, MAX_IDENTIFIER_LENGTH) }
    : { ...scope, parts: parseConversationInputParts(input.parts, command), ...(input.quote !== undefined ? { quote: { ...validateNimiLocalAppConversationQuoteInput(input.quote) } } : {}) });
}

// @nimi-authority: rule.nimi.runtime.conversation-message-interaction.message-read
export function readNimiLocalAppConversationMessage(input: NimiLocalAppConversationScopeInput & { readonly messageId: string }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationMessageRead'];
  const scope = identifiers(input, ['agentHandle', 'conversationAnchorId', 'messageId'], command);
  return invokeChecked(command, { payload: scope }, value => {
    const result = projectNimiLocalAppConversationMessageReadResult(value);
    if (result.conversationAnchorId !== scope.conversationAnchorId || result.message.messageId !== scope.messageId) throw new Error(`${command}: message read identity is invalid`);
    return result as unknown as JsonObject;
  });
}

export function uploadNimiLocalAppConversationAttachment(
  input: NimiLocalAppConversationScopeInput & {
    readonly mimeType: string;
    readonly displayName?: string;
    readonly bytes: Uint8Array;
  },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationAttachmentUpload'];
  assertExactInput(
    input,
    input.displayName === undefined
      ? ['agentHandle', 'conversationAnchorId', 'mimeType', 'bytes']
      : ['agentHandle', 'conversationAnchorId', 'mimeType', 'displayName', 'bytes'],
    command,
  );
  if (!isNimiLocalAppByteView(input.bytes) || input.bytes.byteLength === 0 || input.bytes.byteLength > 4 * 1024 * 1024
    || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(input.mimeType)) {
    throw new Error(`${command}: attachment upload is invalid`);
  }
  const displayName = input.displayName === undefined
    ? undefined
    : requiredUtf8Text(input.displayName, 'displayName', command, 255);
  return invokeChecked(command, { payload: {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    mimeType: input.mimeType,
    ...(displayName ? { displayName } : {}),
    bytes: copyNimiLocalAppBytes(input.bytes),
  } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid attachment upload`);
    assertProjectionKeys(record, ['artifactId', 'expiresAt'], command, 'conversation attachment upload');
    const expiresAt = parseRequiredString(record.expiresAt, 'expiresAt', command);
    if (!Number.isFinite(Date.parse(expiresAt))) throw new Error(`${command}: expiresAt is invalid`);
    return Object.freeze({
      artifactId: requiredText(record.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
      expiresAt,
    });
  });
}

export type NimiLocalAppConversationArtifactReadResult = Readonly<{
  artifactId: string;
  bytes: Uint8Array;
  mimeType: string;
  byteLength: number;
}>;

export function readNimiLocalAppConversationArtifact(
  input: NimiLocalAppConversationScopeInput & { readonly artifactId: string },
): Promise<NimiLocalAppConversationArtifactReadResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationArtifactRead'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'artifactId'], command);
  return invokeChecked(command, { payload: identifiers(input, ['agentHandle', 'conversationAnchorId', 'artifactId'], command) }, (value) => {
    const record = assertRecord(value, `${command} returned invalid artifact read`);
    assertProjectionKeys(record, ['artifactId', 'bytes', 'mimeType', 'byteLength'], command, 'conversation artifact read');
    const bytes: unknown = record.bytes;
    if (!isNimiLocalAppByteView(bytes) || bytes.byteLength === 0 || bytes.byteLength > 32 * 1024 * 1024
      || typeof record.byteLength !== 'number' || !Number.isSafeInteger(record.byteLength)
      || record.byteLength !== bytes.byteLength) {
      throw new Error(`${command}: artifact read body is invalid`);
    }
    return Object.freeze({
      artifactId: requiredText(record.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
      bytes: exactNimiLocalAppBytes(bytes),
      mimeType: requiredText(record.mimeType, 'mimeType', command, 128),
      byteLength: record.byteLength,
    });
  });
}

export function transcribeNimiLocalAppConversationVoice(
  input: NimiLocalAppConversationScopeInput & {
    readonly requestId: string;
    readonly mimeType: string;
    readonly audioBytes: Uint8Array;
  },
  options?: { readonly signal?: AbortSignal },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationVoiceTranscribe'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'requestId', 'mimeType', 'audioBytes'], command);
  if (!isNimiLocalAppByteView(input.audioBytes) || input.audioBytes.byteLength === 0 || input.audioBytes.byteLength > 6 * 1024 * 1024
    || !input.mimeType.startsWith('audio/') || input.mimeType.trim() !== input.mimeType
    || /[\u0000-\u001f\u007f]/u.test(input.mimeType)) {
    throw new Error(`${command}: voice input is invalid`);
  }
  const operation = invokeChecked(command, { payload: {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    requestId: requiredText(input.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH),
    mimeType: input.mimeType,
    audioBytes: copyNimiLocalAppBytes(input.audioBytes),
  } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid transcription`);
    assertProjectionKeys(record, ['text'], command, 'conversation voice transcription');
    return Object.freeze({ text: projectionUtf8Content(record.text, 'text', command, 64 * 1024) });
  });
  const signal = options?.signal;
  if (!signal) return operation;
  return abortableConversationVoiceTranscription(command, input.requestId, signal, operation);
}

export function renderNimiLocalAppConversationVoice(
  input: NimiLocalAppConversationScopeInput & {
    readonly messageId: string;
    readonly requestId: string;
  },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationVoiceRender'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'messageId', 'requestId'], command);
  return invokeChecked(command, { payload: identifiers(
    input,
    ['agentHandle', 'conversationAnchorId', 'messageId', 'requestId'],
    command,
  ) }, (value) => {
    const record = assertRecord(value, `${command} returned invalid voice render`);
    assertProjectionKeys(record, ['voice'], command, 'conversation voice render');
    return Object.freeze({ voice: parseConversationVoice(record.voice, command) });
  });
}

function abortableConversationVoiceTranscription(
  command: string,
  requestId: string,
  signal: AbortSignal,
  operation: Promise<JsonObject>,
): Promise<JsonObject> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => {
      void invoke(command, { payload: { action: 'cancel', requestId } }).catch(() => undefined);
      const error = new Error('Local-app conversation voice transcription was canceled.');
      error.name = 'AbortError';
      finish(() => reject(error));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

export function interruptNimiLocalAppConversationTurn(
  input: NimiLocalAppConversationScopeInput & { readonly expectedTurnId?: string },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationInterruptTurn'];
  assertAllowedInputKeys(input, ['agentHandle', 'conversationAnchorId', 'expectedTurnId'], ['agentHandle', 'conversationAnchorId'], command);
  return invokeLocalAppRecord(
    command,
    { ...identifiers({ agentHandle: input.agentHandle, conversationAnchorId: input.conversationAnchorId }, ['agentHandle', 'conversationAnchorId'], command),
      ...(input.expectedTurnId !== undefined ? { expectedTurnId: requiredText(input.expectedTurnId, 'expectedTurnId', command, MAX_IDENTIFIER_LENGTH) } : {}),
    },
  );
}

export async function subscribeNimiLocalAppConversation(
  input: NimiLocalAppConversationScopeInput,
): Promise<NimiLocalAppConversationSubscription> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSubscribe'];
  const scope = identifiers(input, ['agentHandle', 'conversationAnchorId'], command);
  const opened = await invokeChecked(command, { payload: scope }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['subscriptionId', 'eventName'], command, 'conversation subscription');
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      eventName: requiredText(record.eventName, 'eventName', command, MAX_IDENTIFIER_LENGTH),
    };
  });
  const subscription = new LocalAppConversationEventSubscription(command, opened.subscriptionId, refusalEpoch);
  try {
    subscription.attach(await listenShell(opened.eventName, ({ payload }) => subscription.accept(payload)));
  } catch (error) {
    await subscription.cancel().catch(() => undefined);
    throw error;
  }
  return subscription;
}

export function getNimiLocalAppConversationSnapshot(
  input: NimiLocalAppConversationScopeInput,
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSnapshot'];
  return invokeChecked(
    command,
    { payload: identifiers(input, ['agentHandle', 'conversationAnchorId'], command) },
    (value) => parseConversationSnapshot(value, command),
  );
}

export function getNimiLocalAppEmbodimentSnapshot(
  input: NimiLocalAppConversationScopeInput,
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSnapshot'];
  return invokeChecked(
    command,
    { payload: identifiers(input, ['agentHandle', 'conversationAnchorId'], command) },
    (value) => parseSafeProjection(value, command),
  );
}

export function subscribeNimiLocalAppEmbodiment(
  input: NimiLocalAppConversationScopeInput & { readonly afterSequence: string },
): Promise<NimiLocalAppConversationSubscription> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'afterSequence'], command);
  return invokeChecked(command, { payload: {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    afterSequence: decimalUint64(input.afterSequence, 'afterSequence', command, true),
  } }, (value) => {
    const record = assertRecord(value, `${command}: subscription open is invalid`);
    assertProjectionKeys(record, ['subscriptionId'], command, 'embodiment subscription');
    return new LocalAppEmbodimentPullSubscription(
      command,
      requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
    );
  });
}

const ACTIVITY_PUT_KEYS = [
  'key', 'revision', 'kind', 'todoState', 'attention', 'title', 'summary', 'objectRef', 'type', 'dataJson',
  'occurredAt', 'agentHandle',
] as const;
const ACTIVITY_FILTER_KEYS = ['sourceRef', 'kind', 'todoStates', 'agentRef', 'occurredAfter', 'occurredBefore'] as const;
const MAX_ACTIVITY_DATA_JSON_BYTES = 32 * 1024;
const MAX_ACTIVITY_TEXT_BYTES = 4096;

function activityNullableText(value: unknown, field: string, command: string, maxBytes: number): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || new TextEncoder().encode(value).byteLength > maxBytes) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

function activityRevision(value: unknown, field: string, command: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-044
export function putNimiLocalAppActivity(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityPut'];
  assertExactInput(input, [...ACTIVITY_PUT_KEYS], command);
  if (input.kind !== 'activity' && input.kind !== 'todo') throw invalidInput(command, 'kind is invalid');
  if (typeof input.attention !== 'boolean') throw invalidInput(command, 'attention is invalid');
  const payload: JsonObject = {
    key: requiredText(input.key, 'key', command, MAX_IDENTIFIER_LENGTH),
    revision: activityRevision(input.revision, 'revision', command),
    kind: input.kind,
    todoState: activityNullableText(input.todoState, 'todoState', command, 16),
    attention: input.attention,
    title: requiredUtf8Text(input.title, 'title', command, MAX_ACTIVITY_TEXT_BYTES),
    summary: activityNullableText(input.summary, 'summary', command, MAX_ACTIVITY_TEXT_BYTES),
    objectRef: activityNullableText(input.objectRef, 'objectRef', command, MAX_IDENTIFIER_LENGTH),
    type: requiredText(input.type, 'type', command, 128),
    dataJson: activityNullableText(input.dataJson, 'dataJson', command, MAX_ACTIVITY_DATA_JSON_BYTES),
    occurredAt: requiredText(input.occurredAt, 'occurredAt', command, 64),
    agentHandle: activityNullableText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
  };
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

export function listNimiLocalAppActivities(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityList'];
  assertExactInput(input, ['filter', 'pageSize', 'pageToken'], command);
  const filter = assertRecord(input.filter, `${command}: filter is invalid`);
  assertExactInput(filter, [...ACTIVITY_FILTER_KEYS], command);
  if (!Array.isArray(filter.todoStates) || filter.todoStates.length > 3
    || filter.todoStates.some((state) => typeof state !== 'string')) {
    throw invalidInput(command, 'todoStates is invalid');
  }
  if (typeof input.pageSize !== 'number' || !Number.isSafeInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 100) {
    throw invalidInput(command, 'pageSize is invalid');
  }
  const payload: JsonObject = {
    filter: {
      sourceRef: activityNullableText(filter.sourceRef, 'sourceRef', command, 64),
      kind: activityNullableText(filter.kind, 'kind', command, 16),
      todoStates: [...filter.todoStates] as string[],
      agentRef: activityNullableText(filter.agentRef, 'agentRef', command, 64),
      occurredAfter: activityNullableText(filter.occurredAfter, 'occurredAfter', command, 64),
      occurredBefore: activityNullableText(filter.occurredBefore, 'occurredBefore', command, 64),
    },
    pageSize: input.pageSize,
    pageToken: activityNullableText(input.pageToken, 'pageToken', command, 512),
  };
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

export function subscribeNimiLocalAppActivityChanges(
  input: { readonly afterChangeSeq: string },
): Promise<NimiLocalAppConversationSubscription> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activitySubscribe'];
  assertExactInput(input, ['afterChangeSeq'], command);
  return invokeChecked(command, { payload: {
    afterChangeSeq: decimalUint64(input.afterChangeSeq, 'afterChangeSeq', command, true),
  } }, (value) => {
    const record = assertRecord(value, `${command}: subscription open is invalid`);
    assertProjectionKeys(record, ['subscriptionId'], command, 'activity subscription');
    return new LocalAppPullSubscription(
      command,
      requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      'activity',
    );
  });
}

export function markNimiLocalAppActivityRead(
  input: { readonly activityId: string; readonly displayedRevision: number },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityMarkRead'];
  assertExactInput(input, ['activityId', 'displayedRevision'], command);
  return invokeChecked(command, { payload: {
    activityId: requiredText(input.activityId, 'activityId', command, MAX_IDENTIFIER_LENGTH),
    displayedRevision: activityRevision(input.displayedRevision, 'displayedRevision', command),
  } }, (value) => parseSafeProjection(value, command));
}

export function openNimiLocalAppActivity(input: { readonly activityId: string }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpen'];
  return invokeChecked(
    command,
    { payload: identifiers(input, ['activityId'], command) },
    (value) => {
      const record = parseSafeProjection(value, command);
      assertProjectionKeys(record, ['outcome', 'reason'], command, 'activity open result');
      return record;
    },
  );
}

export function subscribeNimiLocalAppActivityOpenRequests(): Promise<NimiLocalAppConversationSubscription> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpenRequestsSubscribe'];
  return invokeChecked(command, { payload: {} }, (value) => {
    const record = assertRecord(value, `${command}: subscription open is invalid`);
    assertProjectionKeys(record, ['subscriptionId'], command, 'activity open-request subscription');
    return new LocalAppPullSubscription(
      command,
      requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      'activity open-request',
    );
  });
}

export function completeNimiLocalAppActivityOpenRequest(input: {
  readonly deliveryId: string;
  readonly completion: 'opened' | 'object-unavailable';
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpenRequestComplete'];
  assertExactInput(input, ['deliveryId', 'completion'], command);
  if (input.completion !== 'opened' && input.completion !== 'object-unavailable') {
    throw invalidInput(command, 'completion is invalid');
  }
  return invokeChecked(command, { payload: {
    deliveryId: requiredText(input.deliveryId, 'deliveryId', command, MAX_IDENTIFIER_LENGTH),
    completion: input.completion,
  } }, (value) => {
    const record = parseSafeProjection(value, command);
    assertProjectionKeys(record, ['accepted'], command, 'activity open-request completion');
    return record;
  });
}

export function openNimiLocalAppAiRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeOpen'], input);
}

export function openNimiLocalAppRealmRealtime(): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeOpen'], {});
}

export function subscribeNimiLocalAppRealmRealtime(input: JsonObject): Promise<NimiLocalAppRealtimeSubscription> {
  return subscribeNimiLocalAppRealtime(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscribe'], input);
}

export function ackNimiLocalAppRealmRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeAck'], input);
}

export function closeNimiLocalAppRealmRealtimeSubscription(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscriptionClose'], input);
}

export function closeNimiLocalAppRealmRealtimeChannel(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeChannelClose'], input);
}

export function appendNimiLocalAppAiRealtimeInput(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeAppendInput'], input);
}

export function submitNimiLocalAppAiRealtimeOwnerControl(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubmitOwnerControl'], input);
}

export function interruptNimiLocalAppAiRealtimeOutput(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeInterruptOutput'], input);
}

export function closeNimiLocalAppAiRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeClose'], input);
}

export function openNimiLocalAppAgentRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeOpen'], input);
}

export function appendNimiLocalAppAgentRealtimeInput(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeAppendInput'], input);
}

export function getNimiLocalAppAgentRealtimeStatus(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeStatus'], input);
}

export function interruptNimiLocalAppAgentRealtimeOutput(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeInterruptOutput'], input);
}

export function closeNimiLocalAppAgentRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeRealtimeRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeClose'], input);
}

export function subscribeNimiLocalAppAiRealtime(input: JsonObject): Promise<NimiLocalAppRealtimeSubscription> {
  return subscribeNimiLocalAppRealtime(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubscribe'], input);
}

export function subscribeNimiLocalAppAgentRealtime(input: JsonObject): Promise<NimiLocalAppRealtimeSubscription> {
  return subscribeNimiLocalAppRealtime(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeSubscribe'], input);
}

async function subscribeNimiLocalAppRealtime(
  command: string,
  input: JsonObject,
): Promise<NimiLocalAppRealtimeSubscription> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const opened = await invokeChecked(command, { payload: input }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['subscriptionId', 'eventName'], command, 'Realtime subscription');
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      eventName: requiredText(record.eventName, 'eventName', command, MAX_IDENTIFIER_LENGTH),
    };
  });
  const subscription = new LocalAppRealtimeEventSubscription(command, opened.subscriptionId, refusalEpoch);
  try {
    subscription.attach(await listenShell(opened.eventName, ({ payload }) => subscription.accept(payload)));
  } catch (error) {
    await subscription.cancel().catch(() => undefined);
    throw error;
  }
  return subscription;
}

function invokeRealtimeRecord(command: string, payload: JsonObject): Promise<JsonObject> {
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

export function readNimiLocalAppStorageJson(relativePath: string): Promise<NimiLocalAppStorageDocument> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'];
  const normalizedPath = canonicalStoragePath(relativePath, command);
  return invokeChecked(
    command,
    { payload: { relativePath: normalizedPath } },
    (value) => parseStorageDocument(value, command),
  );
}

export function writeNimiLocalAppStorageJson(
  relativePath: string,
  value: JsonValue,
): Promise<NimiLocalAppStorageDocument> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'];
  const normalizedPath = canonicalStoragePath(relativePath, command);
  validateStorageJsonValue(value, command);
  const encoded = JSON.stringify(value);
  if (new TextEncoder().encode(encoded).byteLength > MAX_STORAGE_DOCUMENT_BYTES) {
    throw new Error(`${command}: value exceeds the JSON document bound`);
  }
  return invokeChecked(
    command,
    { payload: { relativePath: normalizedPath, value } },
    (result) => parseStorageDocument(result, command),
  );
}

export function removeNimiLocalAppStorageJson(relativePath: string): Promise<NimiLocalAppStorageRemoveResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.removeJson'];
  const normalizedPath = canonicalStoragePath(relativePath, command);
  return invokeChecked(command, { payload: { relativePath: normalizedPath } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['removed'], command, 'storage remove result');
    if (typeof record.removed !== 'boolean') throw new Error(`${command}: removed is invalid`);
    return { removed: record.removed };
  });
}

export function createNimiLocalAppAssetShell(): NimiLocalAppAssetShell {
  return Object.freeze({
    stat: statNimiLocalAppAsset,
    list: listNimiLocalAppAssets,
    write: writeNimiLocalAppAsset,
    read: readNimiLocalAppAsset,
    remove: removeNimiLocalAppAsset,
    move: moveNimiLocalAppAsset,
    reveal: revealNimiLocalAppAsset,
    adoptArtifact: adoptNimiLocalAppArtifact,
  });
}

export function statNimiLocalAppAsset(relativePath: string): Promise<NimiLocalAppAssetRecord> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetStat'];
  return invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } },
    (value) => parseAssetRecord(value, command));
}

export function listNimiLocalAppAssets(input: {
  readonly prefix: string; readonly cursor?: string; readonly pageSize?: number;
}): Promise<{ readonly assets: readonly NimiLocalAppAssetRecord[]; readonly nextCursor: string }> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetList'];
  if (!input || typeof input !== 'object') throw new Error(`${command}: input is invalid`);
  const prefix = input.prefix === '' ? '' : canonicalAssetPrefix(input.prefix, command);
  const cursor = input.cursor ?? '';
  const pageSize = input.pageSize ?? 0;
  if (typeof cursor !== 'string' || cursor.length > 4096 || !Number.isSafeInteger(pageSize) || pageSize < 0 || pageSize > 500) {
    throw new Error(`${command}: page is invalid`);
  }
  return invokeChecked(command, { payload: { prefix, cursor, pageSize } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['assets', 'nextCursor'], command, 'asset list');
    if (!Array.isArray(record.assets) || record.assets.length > 500 || typeof record.nextCursor !== 'string') {
      throw new Error(`${command}: asset list is invalid`);
    }
    return Object.freeze({ assets: Object.freeze(record.assets.map((asset) => parseAssetRecord(asset, command))), nextCursor: record.nextCursor });
  });
}

export async function writeNimiLocalAppAsset(input: {
  readonly relativePath: string; readonly body: NimiLocalAppAssetBody; readonly mediaType?: string; readonly overwrite?: boolean; readonly expectedSha256?: string;
}): Promise<NimiLocalAppAssetRecord> {
  const openCommand = NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteOpen'];
  const relativePath = canonicalAssetPath(input.relativePath, openCommand);
  const mediaType = input.mediaType === undefined ? '' : canonicalMediaType(input.mediaType, openCommand);
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') throw new Error(`${openCommand}: overwrite is invalid`);
  const opened = await invokeChecked(openCommand, { payload: { relativePath, mediaType, overwrite: input.overwrite ?? false, ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }) } },
    (value) => parseStreamId(value, openCommand));
  let committed = false;
  try {
    for await (const chunk of assetBodyChunks(input.body, openCommand)) {
      await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteChunk'],
        { payload: { streamId: opened.streamId, bodyChunk: chunk } },
        (value) => parseBooleanResult(value, 'accepted', openCommand));
    }
    const asset = await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteCommit'],
      { payload: { streamId: opened.streamId } }, (value) => parseAssetRecord(value, openCommand));
    committed = true;
    return asset;
  } finally {
    if (!committed) {
      await invoke(NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteAbort'], { payload: { streamId: opened.streamId } }).catch(() => undefined);
    }
  }
}

export async function readNimiLocalAppAsset(input: {
  readonly relativePath: string; readonly offset?: number; readonly length?: number;
}): Promise<NimiLocalAppAssetReadResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadOpen'];
  const payload: Record<string, unknown> = { relativePath: canonicalAssetPath(input.relativePath, command) };
  if (input.offset !== undefined) payload.offset = boundedAssetRange(input.offset, false, command);
  if (input.length !== undefined) payload.length = boundedAssetRange(input.length, true, command);
  const opened = await invokeChecked(command, { payload }, (value) => parseAssetReadOpen(value, command));
  let consumed = false;
  let closing: Promise<unknown> | undefined;
  const close = () => closing ??= invoke(NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadClose'], { payload: { streamId: opened.streamId } }).catch(() => undefined);
  const body = Object.freeze({
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      if (consumed) throw new Error(`${command}: asset body is already consumed`);
      consumed = true;
      const reader = (async function* () {
        try {
          while (true) {
            const next = await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetReadNext'],
              { payload: { streamId: opened.streamId } }, (value) => parseAssetReadNext(value, command));
            if (next.completed) return;
            yield next.bodyChunk;
          }
        } finally { await close(); }
      })();
      // Generator finally does not run before the first next(), and return()
      // queues behind a pending next(). Close the native resource first.
      return {
        next: () => reader.next(),
        return: async () => { await close(); return reader.return(undefined); },
        throw: async error => { await close(); return reader.throw(error); },
      };
    },
  });
  return Object.freeze({ asset: opened.asset, range: opened.range, body });
}

export function removeNimiLocalAppAsset(relativePath: string): Promise<NimiLocalAppStorageRemoveResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetRemove'];
  return invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } },
    (value) => parseBooleanResult(value, 'removed', command) as NimiLocalAppStorageRemoveResult);
}

export function moveNimiLocalAppAsset(input: { readonly from: string; readonly to: string; readonly overwrite?: boolean }): Promise<NimiLocalAppAssetRecord> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetMove'];
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') throw new Error(`${command}: overwrite is invalid`);
  return invokeChecked(command, { payload: { fromRelativePath: canonicalAssetPath(input.from, command),
    toRelativePath: canonicalAssetPath(input.to, command), overwrite: input.overwrite ?? false } },
  (value) => parseAssetRecord(value, command));
}

export function revealNimiLocalAppAsset(relativePath: string): Promise<{ readonly revealed: true }> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetReveal'];
  return invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } }, (value) => {
    const result = parseBooleanResult(value, 'revealed', command);
    if (result.revealed !== true) throw new Error(`${command}: reveal did not complete`);
    return Object.freeze({ revealed: true as const });
  });
}

export function adoptNimiLocalAppArtifact(input: { readonly artifactId: string; readonly relativePath: string; readonly overwrite?: boolean }): Promise<NimiLocalAppAssetRecord> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetAdopt'];
  if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') throw new Error(`${command}: overwrite is invalid`);
  return invokeChecked(command, { payload: { artifactId: requiredText(input.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
    relativePath: canonicalAssetPath(input.relativePath, command), overwrite: input.overwrite ?? false } },
  (value) => parseAssetRecord(value, command));
}

export async function openNimiLocalAppAssetMediaUrl(relativePath: string): Promise<NimiLocalAppAssetMediaHandle> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['storage.assetMediaOpen'];
  const opened = await invokeChecked(command, { payload: { relativePath: canonicalAssetPath(relativePath, command) } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid handle`);
    assertProjectionKeys(record, ['url', 'handle'], command, 'asset media handle');
    const handle = requiredText(record.handle, 'handle', command, 64);
    const url = requiredText(record.url, 'url', command, 256);
    if (url !== `nimi-app-asset://media/${handle}` || !/^[A-Za-z0-9_-]{43}$/u.test(handle)) {
      throw new Error(`${command}: opaque handle is invalid`);
    }
    return { url, handle };
  });
  let active = true;
  return Object.freeze({
    url: opened.url,
    async revoke() {
      if (!active) return;
      active = false;
      await invokeChecked(NIMI_STANDARD_SHELL_COMMANDS['storage.assetMediaRevoke'],
        { payload: { handle: opened.handle } }, (value) => parseBooleanResult(value, 'revoked', command));
    },
  });
}

function parseConversationEvent(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command} emitted invalid conversation event`);
  if (typeof record.type !== 'string'
    || typeof record.sequence !== 'string'
    || !/^[1-9][0-9]*$/u.test(record.sequence)) {
    throw new Error(`${command}: conversation event envelope is invalid`);
  }
  const common = ['type', 'conversationAnchorId', 'sequence', 'turnId'];
  parseRequiredString(record.conversationAnchorId, 'conversationAnchorId', command);
  if(record.type==='state-changed'){assertProjectionKeys(record,['type','conversationAnchorId','sequence','state'],command,'conversation state event');parseConversationState(record.state,command);return Object.freeze({...record}) as JsonObject;}
  parseRequiredString(record.turnId, 'turnId', command);
  switch (record.type) {
    case 'turn-accepted':
      assertProjectionKeys(record,[...common,'requestId','origin'],command,'turn accepted event');
      if(!['user','app','follow_up','life','contact'].includes(String(record.origin)))throw new Error(`${command}: origin is invalid`);
      if(record.requestId!==null)parseRequiredString(record.requestId,'requestId',command);
      break;
    case 'turn-started':
      assertProjectionKeys(record, common, command, 'turn started event');
      break;
    case 'text-delta':
      assertProjectionKeys(record, [...common, 'delta'], command, 'text delta event');
      if (typeof record.delta !== 'string' || !record.delta || new TextEncoder().encode(record.delta).byteLength > 16 * 1024 || record.delta.includes('\0')) {
        throw new Error(`${command}: text delta is invalid`);
      }
      break;
    case 'reasoning-status':
      assertProjectionKeys(record, [...common, 'state'], command, 'reasoning status event');
      if (!['started', 'active', 'completed'].includes(String(record.state))) throw new Error(`${command}: reasoning status is invalid`);
      break;
    case 'live-action': {
      assertProjectionKeys(record, [...common, 'action'], command, 'live action event');
      const action = parseConversationLiveChild(record.action, command, 'actionId');
      if (action.turnId !== record.turnId) throw new Error(`${command}: live action linkage is invalid`);
      break;
    }
    case 'live-tool': {
      assertProjectionKeys(record, [...common, 'tool'], command, 'live tool event');
      const tool = parseConversationLiveChild(record.tool, command, 'toolId');
      if (tool.turnId !== record.turnId) throw new Error(`${command}: live tool linkage is invalid`);
      break;
    }
    case 'message-committed':
      assertProjectionKeys(record, [...common, 'message'], command, 'message committed event');
      parseConversationMessage(record.message, command);
      break;
    case 'action-planned':
    case 'action-started':
    case 'action-completed':
    case 'action-failed': {
      assertProjectionKeys(record, [...common, 'action'], command, `${record.type} event`);
      const action = parseConversationAction(record.action, command);
      if (action.turnId !== record.turnId || action.status !== record.type.slice('action-'.length)) {
        throw new Error(`${command}: action event linkage is invalid`);
      }
      break;
    }
    case 'artifact-ready':
      assertProjectionKeys(
        record,
        [...common, 'actionId', 'capabilityContract', 'projectionMessageId', 'artifactId'],
        command,
        'artifact ready event',
      );
      if (record.capabilityContract !== 'image.generate') throw new Error(`${command}: artifact capability is invalid`);
      parseRequiredString(record.actionId, 'actionId', command);
      parseRequiredString(record.projectionMessageId, 'projectionMessageId', command);
      parseRequiredString(record.artifactId, 'artifactId', command);
      break;
    case 'voice-ready':
    case 'voice-failed': {
      assertProjectionKeys(record, [...common, 'voice'], command, `${record.type} event`);
      const voice = parseConversationVoice(record.voice, command);
      if (voice.turnId !== record.turnId || voice.state !== record.type.slice('voice-'.length)) {
        throw new Error(`${command}: voice event linkage is invalid`);
      }
      break;
    }
    case 'turn-completed':
      assertProjectionKeys(record, [...common, 'terminalReason', 'reasonCode', 'message'], command, 'turn completed event');
      if (typeof record.terminalReason !== 'string'
        || !['', 'stop', 'length', 'tool_call', 'content_filter', 'error', 'unspecified'].includes(record.terminalReason)) {
        throw new Error(`${command}: terminalReason is invalid`);
      }
      break;
    case 'turn-failed':
      assertProjectionKeys(record, [...common, 'reasonCode', 'message'], command, 'turn failed event');
      if (typeof record.reasonCode !== 'string'
        || !/^[A-Z0-9_-]{1,128}$/u.test(record.reasonCode)
        || (record.message !== null && typeof record.message !== 'string')) {
        throw new Error(`${command}: turn failure is invalid`);
      }
      if (typeof record.message === 'string') parseRequiredString(record.message, 'message', command);
      break;
    case 'turn-interrupted':
      assertProjectionKeys(record, [...common, 'reason'], command, 'turn interrupted event');
      if (typeof record.reason !== 'string'
        || !['user_cancel', 'room_closed', 'superseded_turn', 'budget_exhausted', 'timeout', 'gateway_revoked', 'policy_refusal', 'foreground_user_input', 'free_contact_disabled'].includes(record.reason)) {
        throw new Error(`${command}: interrupt reason is invalid`);
      }
      break;
    default:
      throw new Error(`${command}: conversation event type is invalid`);
  }
  return Object.freeze({ ...record }) as JsonObject;
}

function parseConversationLiveChild(
  value: unknown,
  command: string,
  idField: 'actionId' | 'toolId',
): JsonObject {
  const child = assertRecord(value, `${command} emitted invalid live child`);
  assertProjectionKeys(child, ['turnId', idField, 'name', 'lifecycle', 'progress', 'result', 'reasonCode'], command, 'live child');
  parseRequiredString(child.turnId, 'turnId', command);
  parseRequiredString(child[idField], idField, command);
  const name = parseRequiredString(child.name, 'name', command);
  if (new TextEncoder().encode(name).byteLength > 256
    || !['started', 'updated', 'completed', 'failed'].includes(String(child.lifecycle))
    || (child.progress !== null && (typeof child.progress !== 'string' || !child.progress || child.progress.length > 16 * 1024 || child.progress.includes('\0')))
    || (child.result !== null && (typeof child.result !== 'string' || !child.result || child.result.length > 16 * 1024 || child.result.includes('\0')))
    || (child.reasonCode !== null && (typeof child.reasonCode !== 'string' || !/^[A-Z0-9_-]{1,128}$/u.test(child.reasonCode)))) {
    throw new Error(`${command}: live child is invalid`);
  }
  const valid = child.lifecycle === 'started'
    ? child.progress === null && child.result === null && child.reasonCode === null
    : child.lifecycle === 'updated'
      ? ((child.progress === null) !== (child.result === null)) && child.reasonCode === null
      : child.lifecycle === 'completed'
        ? child.progress === null && child.reasonCode === null
        : child.result === null && child.reasonCode !== null;
  if (!valid) throw new Error(`${command}: live child terminal is invalid`);
  return child;
}

function parseConversationSnapshot(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command} returned invalid conversation snapshot`);
  assertProjectionKeys(
    record,
    ['conversationAnchorId', 'throughSequence', 'turns', 'messages', 'actions', 'voices', 'truncatedBefore', 'state'],
    command,
    'conversation snapshot',
  );
  const conversationAnchorId = parseRequiredString(record.conversationAnchorId, 'conversationAnchorId', command);
  if (typeof record.throughSequence !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(record.throughSequence)
    || !Array.isArray(record.turns) || record.turns.length > 202
    || !Array.isArray(record.messages) || record.messages.length > 203
    || !Array.isArray(record.actions) || record.actions.length > 201
    || !Array.isArray(record.voices) || record.voices.length > 201
    || typeof record.truncatedBefore !== 'boolean') {
    throw new Error(`${command}: conversation snapshot is invalid`);
  }
  let textBytes = 0;
  const turns = record.turns.map((value) => parseConversationTurn(value, command));
  const messages = record.messages.map((value) => parseConversationMessage(value, command, (text) => {
    textBytes += new TextEncoder().encode(text).byteLength;
    if (textBytes > 1212416) throw new Error(`${command}: conversation snapshot is too large`);
  }));
  const actions = record.actions.map((value) => parseConversationAction(value, command));
  const voices = record.voices.map((value) => parseConversationVoice(value, command));
  const turnIds = new Set(turns.map((turn) => turn.turnId));
  if (turnIds.size !== turns.length
    || messages.some((message) => !turnIds.has(message.turnId))
    || actions.some((action) => !turnIds.has(action.turnId))
    || voices.some((voice) => !turnIds.has(voice.turnId))) {
    throw new Error(`${command}: conversation snapshot references are invalid`);
  }
  return Object.freeze({
    conversationAnchorId,
    throughSequence: record.throughSequence,
    state: parseConversationState(record.state,command),
    turns: Object.freeze(turns),
    messages: Object.freeze(messages),
    actions: Object.freeze(actions),
    voices: Object.freeze(voices),
    truncatedBefore: record.truncatedBefore,
  }) as JsonObject;
}

function parseConversationMessage(
  value: unknown,
  command: string,
  observeText: (text: string) => void = () => {},
): JsonObject {
  const message = assertRecord(value, `${command} returned invalid conversation message`);
  assertProjectionKeys(message, ['messageId', 'turnId', 'role', 'parts', 'partial', 'quote'], command, 'conversation message');
  if (typeof message.partial !== 'boolean' || (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'app')
    || !Array.isArray(message.parts) || message.parts.length < 1 || message.parts.length > 2) {
    throw new Error(`${command}: conversation message is invalid`);
  }
  let textCount = 0;
  let artifactCount = 0;
  const parts = message.parts.map((value) => {
    const part = assertRecord(value, `${command} returned invalid conversation message part`);
    if (part.kind === 'text') {
      assertProjectionKeys(part, ['kind', 'text'], command, 'conversation text part');
      if (typeof part.text !== 'string' || !part.text || part.text.includes('\0')
        || (!message.partial && !part.text.trim()) || new TextEncoder().encode(part.text).byteLength > 65536) {
        throw new Error(`${command}: conversation text part is invalid`);
      }
      const text = part.text;
      textCount += 1;
      observeText(text);
      return Object.freeze({ kind: 'text', text });
    }
    if (part.kind === 'artifact-ref') {
      assertProjectionKeys(
        part,
        ['kind', 'artifactId', 'mediaKind', 'mimeType', 'displayName'],
        command,
        'conversation artifact part',
      );
      if (part.mediaKind !== 'image'
        || typeof part.mimeType !== 'string'
        || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(part.mimeType)
        || (part.displayName !== null && typeof part.displayName !== 'string')) {
        throw new Error(`${command}: conversation artifact part is invalid`);
      }
      artifactCount += 1;
      return Object.freeze({
        kind: 'artifact-ref',
        artifactId: parseRequiredString(part.artifactId, 'artifactId', command),
        mediaKind: 'image',
        mimeType: part.mimeType,
        displayName: part.displayName,
      });
    }
    throw new Error(`${command}: conversation message part kind is invalid`);
  });
  if ((message.partial === true && (message.role !== 'assistant' || textCount !== 1 || artifactCount !== 0)) || textCount > 1 || artifactCount > 1
    || (message.role === 'assistant' && textCount === 1 && artifactCount === 1)) {
    throw new Error(`${command}: conversation message cardinality is invalid`);
  }
  const quote = message.quote === null ? null : parseConversationQuote(message.quote, command);
  if (quote) { observeText(quote.text as string); observeText(quote.sourceMessageId as string); observeText(quote.format as string); }
  return Object.freeze({
    messageId: parseRequiredString(message.messageId, 'messageId', command),
    turnId: parseRequiredString(message.turnId, 'turnId', command),
    role: message.role,
    partial: message.partial,
    parts: Object.freeze(parts),
    quote,
  }) as JsonObject;
}

function parseConversationQuote(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command}: conversation quote is invalid`);
  assertProjectionKeys(record, ['sourceMessageId', 'sourceRole', 'sourcePartial', 'format', 'startByte', 'endByte', 'text'], command, 'conversation quote');
  const range = validateNimiLocalAppConversationQuoteInput({ sourceMessageId: record.sourceMessageId, format: record.format, startByte: record.startByte, endByte: record.endByte });
  if (!['user', 'assistant', 'app'].includes(String(record.sourceRole)) || typeof record.sourcePartial !== 'boolean'
    || typeof record.text !== 'string' || !record.text || record.text.includes('\0') || Array.from(record.text).length > 4096
    || new TextEncoder().encode(record.text).byteLength !== range.endByte - range.startByte) {
    throw new Error(`${command}: conversation quote is invalid`);
  }
  return Object.freeze({ ...range, sourceRole: record.sourceRole as string, sourcePartial: record.sourcePartial, text: record.text });
}

function parseConversationTurn(value: unknown, command: string): JsonObject {
  const turn = assertRecord(value, `${command} returned invalid conversation turn`);
  assertProjectionKeys(turn, ['turnId', 'status', 'phase', 'terminalReason', 'reasonCode', 'message', 'requestId', 'retryOfTurnId', 'inputTurnId', 'canRegenerate', 'origin'], command, 'conversation turn');
  if (typeof turn.canRegenerate !== 'boolean' || !['user','app','follow_up','life','contact'].includes(String(turn.origin)) || !['active', 'completed', 'failed', 'interrupted'].includes(String(turn.status))
    || (turn.phase !== null && turn.phase !== 'accepted' && turn.phase !== 'started')
    || (turn.terminalReason !== null && typeof turn.terminalReason !== 'string')
    || (turn.reasonCode !== null && typeof turn.reasonCode !== 'string')
    || (turn.message !== null && typeof turn.message !== 'string')) {
    throw new Error(`${command}: conversation turn is invalid`);
  }
  return Object.freeze({
    ...turn,
    turnId: parseRequiredString(turn.turnId, 'turnId', command),
  }) as JsonObject;
}

function parseConversationAction(value: unknown, command: string): JsonObject {
  const action = assertRecord(value, `${command} returned invalid conversation action`);
  assertProjectionKeys(
    action,
    ['actionId', 'turnId', 'capabilityContract', 'status', 'projectionMessageId', 'artifactId', 'reasonCode', 'message'],
    command,
    'conversation action',
  );
  if (action.capabilityContract !== 'image.generate'
    || !['planned', 'started', 'completed', 'failed'].includes(String(action.status))
    || (action.projectionMessageId !== null && typeof action.projectionMessageId !== 'string')
    || (action.artifactId !== null && typeof action.artifactId !== 'string')
    || (action.reasonCode !== null && typeof action.reasonCode !== 'string')
    || (action.message !== null && typeof action.message !== 'string')) {
    throw new Error(`${command}: conversation action is invalid`);
  }
  return Object.freeze({
    ...action,
    actionId: parseRequiredString(action.actionId, 'actionId', command),
    turnId: parseRequiredString(action.turnId, 'turnId', command),
  }) as JsonObject;
}

function parseConversationVoice(value: unknown, command: string): JsonObject {
  const voice = assertRecord(value, `${command} returned invalid conversation voice`);
  assertProjectionKeys(voice, ['voiceId', 'turnId', 'messageId', 'state', 'artifactId', 'reasonCode', 'message'], command, 'conversation voice');
  if ((voice.state !== 'ready' && voice.state !== 'failed')
    || (voice.artifactId !== null && typeof voice.artifactId !== 'string')
    || (voice.reasonCode !== null && typeof voice.reasonCode !== 'string')
    || (voice.message !== null && typeof voice.message !== 'string')) {
    throw new Error(`${command}: conversation voice is invalid`);
  }
  return Object.freeze({
    ...voice,
    voiceId: parseRequiredString(voice.voiceId, 'voiceId', command),
    turnId: parseRequiredString(voice.turnId, 'turnId', command),
    messageId: parseRequiredString(voice.messageId, 'messageId', command),
  }) as JsonObject;
}

function validateOptionalTokenUsage(output: Readonly<Record<string, unknown>>, command: string): void {
  if (output.usage === undefined) return;
  const usage = assertRecord(output.usage, `${command}: token usage is invalid`);
  assertProjectionKeys(usage, ['promptTokens', 'completionTokens', 'totalTokens'], command, 'token usage');
  const prompt = nonNegativeInteger(usage.promptTokens, command, 'promptTokens');
  const completion = nonNegativeInteger(usage.completionTokens, command, 'completionTokens');
  const total = nonNegativeInteger(usage.totalTokens, command, 'totalTokens');
  if (total !== prompt + completion) throw new Error(`${command}: token usage total is invalid`);
}

function parseScenarioExecute(value: unknown, command: string, spec: JsonObject): NimiLocalAppScenarioExecuteResult {
  const record = assertRecord(value, `${command}: execute result is invalid`);
  assertProjectionKeys(record, ['output', 'traceId'], command, 'scenario execute');
  requiredText(record.traceId, 'traceId', command, 512);
  const output = assertRecord(record.output, `${command}: execute output is invalid`);
  if ((output.type === 'text-decide') !== (spec.type === 'text-decide')) {
    throw new Error(`${command}: execute output type does not match the submitted spec`);
  }
  if (output.type === 'text-decide') {
    // @nimi-authority: rule.nimi.runtime.ai-provider.text-decision
    const decision = validateNimiLocalAppTextDecideOutput(output, spec as unknown as NimiLocalAppTextDecideShellSpec);
    return Object.freeze({ output: decision, traceId: record.traceId as string });
  }
  if (output.type === 'text-generate') {
    assertProjectionKeys(output, ['type', 'items', 'finishReason', ...(output.usage === undefined ? [] : ['usage'])], command, 'text output');
    validateOptionalTokenUsage(output, command);
    validateNimiLocalAppTextOutputItems(output.items);
    if (!['stop', 'length', 'tool-calls', 'content-filter'].includes(String(output.finishReason))) throw new Error(`${command}: finishReason is invalid`);
  } else if (output.type === 'text-rerank') {
    return Object.freeze({ output: parseNimiAppRerankOutput(output), traceId: record.traceId as string });
  } else if (output.type === 'text-embed') {
    // @nimi-authority: rule.nimi.runtime.ai-provider.embedding-space-identity
    assertProjectionKeys(output, ['type', 'vectors', 'spaceId', ...(output.usage !== undefined ? ['usage'] : [])], command, 'embed output');
    validateOptionalTokenUsage(output, command);
    if (!optionalProjectionText(output.spaceId, 128, command)) {
      throw new Error(`${command}: embedding spaceId is invalid`);
    }
    if (!Array.isArray(output.vectors) || output.vectors.length === 0 || output.vectors.length > 16
      || output.vectors.some((vector) => !Array.isArray(vector) || vector.length === 0 || vector.length > 8192
        || vector.some((entry) => typeof entry !== 'number' || !Number.isFinite(entry)))) {
      throw new Error(`${command}: embed output is invalid`);
    }
  } else if (output.type === 'image-generate') {
    assertProjectionKeys(output, ['type', 'artifacts'], command, 'image output');
    parseScenarioArtifacts(output.artifacts, command);
  } else throw new Error(`${command}: execute output type is invalid`);
  return Object.freeze({ ...record }) as unknown as NimiLocalAppScenarioExecuteResult;
}

function parseScenarioJobSubmit(value: unknown, command: string): NimiLocalAppScenarioJobSubmitResult {
  const record = assertRecord(value, `${command}: submit result is invalid`);
  assertProjectionKeys(record, ['job'], command, 'scenario Job submit');
  return Object.freeze({ job: parseScenarioJob(record.job, command) });
}

function parseScenarioJobGet(value: unknown, command: string): NimiLocalAppScenarioJobGetResult {
  const record = assertRecord(value, `${command}: Job result is invalid`);
  assertProjectionKeys(record, ['job', 'asset', 'voiceReference', ...(Object.hasOwn(record, 'visionLocate') ? ['visionLocate'] : []), ...(Object.hasOwn(record, 'documentLayout') ? ['documentLayout'] : []), ...(Object.hasOwn(record, 'documentOcr') ? ['documentOcr'] : []), ...(Object.hasOwn(record, 'observationIssue') ? ['observationIssue'] : [])], command, 'scenario Job result');
  const job = parseScenarioJob(record.job, command);
  const observationIssue = record.observationIssue === undefined ? undefined : parseJobObservationIssue(record.observationIssue, command);
  const documentLayout = record.documentLayout === undefined ? undefined : parseNimiDocumentLayout(record.documentLayout);
  const documentOcr = record.documentOcr === undefined ? undefined : parseNimiDocumentOcr(record.documentOcr);
  if ((job.status === 'completed' && job.scenarioType === 'document-layout') !== Boolean(documentLayout) ||
      (job.status === 'completed' && job.scenarioType === 'document-ocr') !== Boolean(documentOcr) ||
      ((documentLayout || documentOcr) && (job.artifacts as readonly unknown[]).length)) throw new Error(command + ': document terminal result is invalid');
  const visionLocate = record.visionLocate === undefined ? undefined : parseVisionLocateResult(record.visionLocate, command);
  if ((job.scenarioType === 'vision-locate' && job.status === 'completed') !== Boolean(visionLocate) || (visionLocate && job.artifacts.length !== 0)) throw new Error(`${command}: Locate terminal result is invalid`);
  const asset = record.asset === null ? null : parseVoiceAsset(record.asset, command);
  const voiceReference = record.voiceReference === null ? null : parseVoiceAssetReference(record.voiceReference, command);
  if ((asset === null) !== (voiceReference === null)
    || (asset && (asset.status !== 'active' || voiceReference?.voiceAssetId !== asset.voiceAssetId))
    || ((job.scenarioType === 'voice-create' && job.status === 'completed') !== (asset !== null))) {
    throw new Error(`${command}: scenario Job voice result is invalid`);
  }
  return Object.freeze({
    job,
    ...(observationIssue ? { observationIssue } : {}),
    asset,
    voiceReference,
    ...(documentLayout ? { documentLayout } : {}),
    ...(documentOcr ? { documentOcr } : {}),
    ...(visionLocate ? { visionLocate } : {}),
  }) as NimiLocalAppScenarioJobGetResult;
}

function parseScenarioJobEnvelope(value: unknown, command: string): { readonly job: NimiLocalAppScenarioJob } {
  const record = assertRecord(value, `${command}: Job result is invalid`);
  assertProjectionKeys(record, ['job'], command, 'scenario Job envelope');
  return Object.freeze({ job: parseScenarioJob(record.job, command) });
}

function parseScenarioJob(value: unknown, command: string): NimiLocalAppScenarioJob {
  const record = assertRecord(value, `${command}: Job is invalid`);
  assertProjectionKeys(record, [
    ...(Object.hasOwn(record, 'submissionOutcome') ? ['submissionOutcome'] : []),
    ...(Object.hasOwn(record, 'stopOutcome') ? ['stopOutcome'] : []),
    ...(Object.hasOwn(record, 'recoveryExpiresAt') ? ['recoveryExpiresAt'] : []),
    'jobId', 'scenarioType', 'status', 'progressPercent', 'progressCurrentStep',
    'progressTotalSteps', 'reasonCode', 'reasonDetail', 'artifacts', 'traceId',
    'createdAt', 'updatedAt', 'transcriptionText',
    ...(Object.hasOwn(record, 'transcription') ? ['transcription'] : []),
    ...(Object.hasOwn(record, 'textAnnotation') ? ['textAnnotation'] : []),
    ...(Object.hasOwn(record, 'audioSeparation') ? ['audioSeparation'] : []),
    ...(Object.hasOwn(record, 'handLandmarks') ? ['handLandmarks'] : []),
    ...(Object.hasOwn(record, 'speakerEmbedding') ? ['speakerEmbedding'] : []),
    ...(Object.hasOwn(record, 'musicGeneration') ? ['musicGeneration'] : []),
    ...(Object.hasOwn(record, 'musicTranscription') ? ['musicTranscription'] : []),
    ...(Object.hasOwn(record, 'voiceConversion') ? ['voiceConversion'] : []),
    ...(Object.hasOwn(record, 'interruption') ? ['interruption'] : []),
    ...(Object.hasOwn(record, 'videoFaceSwapSummary') ? ['videoFaceSwapSummary'] : []),
  ], command, 'scenario Job');
  if (!['image-generate', 'image-upscale', 'video-upscale', 'image-face-swap', 'video-face-swap', 'document-layout', 'document-ocr', 'vision-hand-landmarks', 'image-normal-map', 'vision-locate', 'video-generate', 'speech-synthesize', 'speech-transcribe', 'text-annotate', 'audio-speaker-embed', 'audio-separate', 'voice-create', 'music-generate', 'music-transcribe', 'audio-voice-convert', 'sound-effect-generate', 'world-generate'].includes(String(record.scenarioType))
    || !['submitted', 'queued', 'running', 'completed', 'failed', 'canceled', 'timeout'].includes(String(record.status))) {
    throw new Error(`${command}: Job enum is invalid`);
  }
  const progressCurrentStep = boundedProjectionInteger(record.progressCurrentStep, 0, Number.MAX_SAFE_INTEGER, command);
  const progressTotalSteps = boundedProjectionInteger(record.progressTotalSteps, 0, Number.MAX_SAFE_INTEGER, command);
  if (progressCurrentStep > progressTotalSteps) throw new Error(`${command}: Job progress is invalid`);
  if ((record.videoFaceSwapSummary !== undefined) !== (record.scenarioType === 'video-face-swap' && record.status === 'completed')) throw new Error(`${command}: video summary state is invalid`);
  const videoFaceSwapSummary = record.videoFaceSwapSummary === undefined ? undefined : parseVideoFaceSwapSummary(record.videoFaceSwapSummary, command);
  const interruption = record.interruption;
  if ((interruption !== undefined) !== (record.reasonCode === 'ai-execution-interrupted') || (interruption !== undefined && record.status !== 'failed')) throw new Error(`${command}: Job interruption does not match failure`);
  if (interruption !== undefined) {
    const cause = assertRecord(interruption, `${command}: Job interruption is invalid`);
    assertProjectionKeys(cause, ['cause', 'resubmitDisposition'], command, 'Job interruption');
    if (cause.cause !== 'runtime-restart' || (cause.resubmitDisposition !== 'caller-may-resubmit' && cause.resubmitDisposition !== 'outcome-uncertain')) throw new Error(`${command}: Job interruption is invalid`);
  }
  const transcription = record.transcription === undefined ? undefined : validateNimiLocalAppSpeechTranscript(record.transcription);
  if (transcription && (record.scenarioType !== 'speech-transcribe' || record.status !== 'completed' || transcription.text !== record.transcriptionText)) throw new Error(`${command}: speech transcription state is invalid`);
  const artifacts = parseScenarioArtifacts(record.artifacts, command);
  if ((record.speakerEmbedding !== undefined) !== (record.scenarioType === 'audio-speaker-embed' && record.status === 'completed')) throw new Error(`${command}: speaker representation state is invalid`);
  if (record.scenarioType === 'audio-speaker-embed' && artifacts.length !== 0) throw new Error(`${command}: speaker representation has no artifact result`);
  if ((record.handLandmarks !== undefined) !== (record.scenarioType === 'vision-hand-landmarks' && record.status === 'completed')) throw new Error(`${command}: unexpected hand observations`);
  const handLandmarks = record.handLandmarks === undefined ? undefined : validateNimiLocalAppHandLandmarks(record.handLandmarks);
  if (handLandmarks && artifacts.length) throw new Error(`${command}: hand landmarks have no raster artifact`);
  const speakerEmbedding = record.speakerEmbedding === undefined ? undefined : validateNimiLocalAppSpeakerEmbedding(record.speakerEmbedding);
  if ((record.audioSeparation !== undefined) !== (record.scenarioType === 'audio-separate' && record.status === 'completed')) throw new Error(`${command}: audio separation state is invalid`);
  if ((record.textAnnotation !== undefined) !== (record.scenarioType === 'text-annotate' && record.status === 'completed')) throw new Error(`${command}: annotation state is invalid`);
  const textAnnotation = record.textAnnotation === undefined ? undefined : validateNimiLocalAppTextAnnotationResult(record.textAnnotation);
  const audioSeparation = record.audioSeparation === undefined ? undefined : validateNimiLocalAppAudioSeparation(record.audioSeparation, artifacts);
  if ((record.musicGeneration !== undefined) !== (record.scenarioType === 'music-generate' && record.status === 'completed')) throw new Error(`${command}: music generation state is invalid`);
  if ((record.musicTranscription !== undefined) !== (record.scenarioType === 'music-transcribe' && record.status === 'completed')) throw new Error(command + ': music transcription state is invalid');
  const musicTranscription = record.musicTranscription === undefined ? undefined : validateNimiLocalAppMusicTranscription(record.musicTranscription, artifacts);
  if ((record.voiceConversion !== undefined) !== (record.scenarioType === 'audio-voice-convert' && record.status === 'completed')) throw new Error(command + ': voice conversion state is invalid');
  const voiceConversion = record.voiceConversion === undefined ? undefined : validateNimiLocalAppVoiceConversion(record.voiceConversion, artifacts);
  const musicGeneration = record.musicGeneration === undefined ? undefined : validateNimiLocalAppMusicGeneration(record.musicGeneration, artifacts);
  const recoveryExpiresAt = record.recoveryExpiresAt === undefined ? undefined : parseScenarioTimestamp(record.recoveryExpiresAt, command);
  if (record.recoveryExpiresAt !== undefined && (!recoveryExpiresAt || !['music-generate', 'music-transcribe', 'audio-voice-convert', 'voice-create'].includes(String(record.scenarioType)) || !['completed', 'failed', 'canceled', 'timeout'].includes(String(record.status)))) throw new Error(`${command}: music recovery expiry is invalid`);
  const facts = parseJobFacts(record, command);
  return Object.freeze({
    ...facts,
    ...(recoveryExpiresAt ? { recoveryExpiresAt } : {}),
    ...(textAnnotation ? { textAnnotation } : {}),
    ...(audioSeparation ? { audioSeparation } : {}),
    ...(handLandmarks ? { handLandmarks } : {}),
    ...(speakerEmbedding ? { speakerEmbedding } : {}),
    ...(musicGeneration ? { musicGeneration } : {}),
    ...(musicTranscription ? { musicTranscription } : {}),
    ...(voiceConversion ? { voiceConversion } : {}),
    ...(transcription ? { transcription } : {}),
    ...(videoFaceSwapSummary ? { videoFaceSwapSummary } : {}),
    ...(interruption !== undefined ? { interruption: { ...(interruption as NimiLocalAppExecutionInterruption) } } : {}),
    jobId: requiredText(record.jobId, 'jobId', command, 128),
    scenarioType: record.scenarioType,
    status: record.status,
    progressPercent: boundedProjectionInteger(record.progressPercent, 0, 100, command),
    progressCurrentStep,
    progressTotalSteps,
    reasonCode: optionalProjectionText(record.reasonCode, 128, command),
    reasonDetail: optionalProjectionText(record.reasonDetail, 1024, command),
    artifacts,
    traceId: optionalProjectionText(record.traceId, 512, command),
    createdAt: parseScenarioTimestamp(record.createdAt, command),
    updatedAt: parseScenarioTimestamp(record.updatedAt, command),
    transcriptionText: optionalProjectionContent(record.transcriptionText, 1 << 20, command),
  }) as unknown as NimiLocalAppScenarioJob;
}

function parseVideoFaceSwapSummary(value: unknown, command: string): NonNullable<NimiLocalAppScenarioJob['videoFaceSwapSummary']> {
  const record = assertRecord(value, `${command}: video summary is invalid`);
  assertProjectionKeys(record, ['totalFrames', 'transformedFrames', 'preservedFrames', 'durationUs', 'frameRate', 'audioPreserved'], command, 'video summary');
  const totalFrames = boundedProjectionInteger(record.totalFrames, 1, 9000, command);
  const transformedFrames = boundedProjectionInteger(record.transformedFrames, 0, totalFrames, command);
  const preservedFrames = boundedProjectionInteger(record.preservedFrames, 0, totalFrames, command);
  const frameRate = boundedProjectionInteger(record.frameRate, 24, 30, command);
  if (transformedFrames + preservedFrames !== totalFrames || ![24, 25, 30].includes(frameRate) || typeof record.audioPreserved !== 'boolean') throw new Error(`${command}: video summary counts are invalid`);
  return Object.freeze({ totalFrames, transformedFrames, preservedFrames, frameRate: frameRate as 24 | 25 | 30, durationUs: boundedProjectionInteger(record.durationUs, 1, 300000000, command), audioPreserved: record.audioPreserved });
}

function parseVisionLocateResult(value: unknown, command: string): NimiLocalAppVisionLocateResult {
  const result = assertRecord(value, `${command}: Locate result is invalid`);
  assertProjectionKeys(result, ['imageArtifactId', 'width', 'height', 'locations'], command, 'Locate result');
  if (!Array.isArray(result.locations)) throw new Error(`${command}: Locate locations are invalid`);
  const locations = result.locations.map(entry => {
    const location = assertRecord(entry, `${command}: Locate location is invalid`);
    const axes = location.type === 'box' ? ['x1', 'y1', 'x2', 'y2'] : location.type === 'point' ? ['x', 'y'] : [];
    if (axes.length === 0) throw new Error(`${command}: Locate geometry is invalid`);
    assertProjectionKeys(location, ['type', ...axes, ...(Object.hasOwn(location, 'label') ? ['label'] : [])], command, 'Locate location');
    for (const axis of axes) if (typeof location[axis] !== 'number' || !Number.isFinite(location[axis]) || (location[axis] as number) < 0 || (location[axis] as number) > 1) throw new Error(`${command}: Locate coordinate is invalid`);
    if (location.type === 'box' && !((location.x1 as number) < (location.x2 as number) && (location.y1 as number) < (location.y2 as number))) throw new Error(`${command}: Locate box is invalid`);
    if (Object.hasOwn(location, 'label') && typeof location.label !== 'string') throw new Error(`${command}: Locate label is invalid`);
    return Object.freeze({ ...location }) as NimiLocalAppVisionLocation;
  });
  return Object.freeze({ imageArtifactId: requiredText(result.imageArtifactId, 'imageArtifactId', command, 128), width: boundedProjectionInteger(result.width, 1, 4294967295, command), height: boundedProjectionInteger(result.height, 1, 4294967295, command), locations: Object.freeze(locations) });
}

function parseScenarioArtifacts(value: unknown, command: string): readonly NimiLocalAppScenarioArtifact[] {
  if (!Array.isArray(value) || value.length > 16) throw new Error(`${command}: artifacts are invalid`);
  return Object.freeze(value.map((entry) => {
    const record = assertRecord(entry, `${command}: artifact is invalid`);
    const hasSeed = Object.hasOwn(record, 'seed');
    const hasAlignment = Object.hasOwn(record, 'speechAlignment');
    assertProjectionKeys(record, [
      'artifactId', 'mimeType', 'bytes', 'sizeBytes', 'sha256', 'durationMs',
      'width', 'height', 'sampleRateHz', 'channels', ...(Object.hasOwn(record, 'frameCount') ? ['frameCount'] : []), ...(hasSeed ? ['seed'] : []), ...(hasAlignment ? ['speechAlignment'] : []),
    ], command, 'scenario artifact');
    const bytes = parseProjectionBytes(record.bytes, command);
    const sizeBytes = boundedProjectionInteger(record.sizeBytes, 0, Number.MAX_SAFE_INTEGER, command);
    if (bytes.byteLength > 0 && sizeBytes !== bytes.byteLength) throw new Error(`${command}: artifact size is invalid`);
    const mimeType = requiredText(record.mimeType, 'mimeType', command, 128);
    if (!mimeType.includes('/')) throw new Error(`${command}: artifact mimeType is invalid`);
    const seed = hasSeed
      ? boundedProjectionInteger(record.seed, 0, 2_147_483_647, command)
      : undefined;
    if (hasSeed && !mimeType.startsWith('image/')) throw new Error(`${command}: artifact seed is invalid`);
    if (hasAlignment && !mimeType.startsWith('audio/')) throw new Error(`${command}: speech alignment requires audio`);
    const speechAlignment = hasAlignment ? validateNimiLocalAppSpeechAlignment(record.speechAlignment) : undefined;
    const frameCount = record.frameCount === undefined ? undefined : boundedProjectionInteger(record.frameCount, 1, Number.MAX_SAFE_INTEGER, command);
    if (frameCount !== undefined && (!mimeType.startsWith('audio/') || !(Number(record.sampleRateHz) > 0) || !(Number(record.channels) > 0))) throw new Error(`${command}: audio frame format is invalid`);
    return Object.freeze({
      artifactId: requiredText(record.artifactId, 'artifactId', command, 128), mimeType, bytes,
      sizeBytes, sha256: optionalProjectionText(record.sha256, 128, command),
      durationMs: boundedProjectionInteger(record.durationMs, 0, Number.MAX_SAFE_INTEGER, command),
      width: boundedProjectionInteger(record.width, 0, Number.MAX_SAFE_INTEGER, command),
      height: boundedProjectionInteger(record.height, 0, Number.MAX_SAFE_INTEGER, command),
      sampleRateHz: boundedProjectionInteger(record.sampleRateHz, 0, Number.MAX_SAFE_INTEGER, command),
      channels: boundedProjectionInteger(record.channels, 0, Number.MAX_SAFE_INTEGER, command),
      ...(frameCount !== undefined ? { frameCount } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(speechAlignment ? { speechAlignment } : {}),
    }) as NimiLocalAppScenarioArtifact;
  }));
}

function parseArtifactRead(value: unknown, command: string): { readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number } {
  const record = assertRecord(value, `${command}: artifact read is invalid`);
  assertProjectionKeys(record, ['bytes', 'mimeType', 'sizeBytes'], command, 'artifact read');
  const bytes = parseProjectionBytes(record.bytes, command);
  const sizeBytes = boundedProjectionInteger(record.sizeBytes, 0, 32 * 1024 * 1024, command);
  const mimeType = requiredText(record.mimeType, 'mimeType', command, 128);
  if (bytes.byteLength !== sizeBytes || !mimeType.includes('/')) throw new Error(`${command}: artifact read is invalid`);
  return Object.freeze({ bytes, mimeType, sizeBytes });
}

function parseVoiceAsset(value: unknown, command: string): NimiLocalAppVoiceAsset {
  const record = assertRecord(value, `${command}: voice asset is invalid`);
  assertProjectionKeys(record, ['voiceAssetId', 'creationSource', 'status', 'createdAt', 'updatedAt', 'expiresAt'], command, 'voice asset');
  if (!['reference-audio', 'text-description'].includes(String(record.creationSource))
    || !['active', 'expired', 'deleted', 'failed'].includes(String(record.status))) throw new Error(`${command}: voice asset enum is invalid`);
  return Object.freeze({
    voiceAssetId: requiredText(record.voiceAssetId, 'voiceAssetId', command, 128),
    creationSource: record.creationSource, status: record.status,
    createdAt: parseScenarioTimestamp(record.createdAt, command),
    updatedAt: parseScenarioTimestamp(record.updatedAt, command),
    expiresAt: parseScenarioTimestamp(record.expiresAt, command),
  }) as unknown as NimiLocalAppVoiceAsset;
}

function parseVoiceAssetReference(
  value: unknown,
  command: string,
): { readonly kind: 'voice_asset_id'; readonly voiceAssetId: string } {
  const record = assertRecord(value, `${command}: voice asset reference is invalid`);
  assertProjectionKeys(record, ['kind', 'voiceAssetId'], command, 'voice asset reference');
  if (record.kind !== 'voice_asset_id') throw new Error(`${command}: voice asset reference kind is invalid`);
  return Object.freeze({
    kind: 'voice_asset_id',
    voiceAssetId: requiredText(record.voiceAssetId, 'voiceAssetId', command, 128),
  });
}

function parseVoiceAssetsList(value: unknown, command: string): { readonly assets: readonly NimiLocalAppVoiceAsset[]; readonly nextPageToken: string } {
  const record = assertRecord(value, `${command}: voice asset list is invalid`);
  assertProjectionKeys(record, ['assets', 'nextPageToken'], command, 'voice asset list');
  if (!Array.isArray(record.assets) || record.assets.length > 200
    || typeof record.nextPageToken !== 'string' || !/^[0-9]{0,10}$/u.test(record.nextPageToken)) {
    throw new Error(`${command}: voice asset list is invalid`);
  }
  return Object.freeze({
    assets: Object.freeze(record.assets.map((asset) => parseVoiceAsset(asset, command))),
    nextPageToken: record.nextPageToken,
  });
}

function parseScenarioJobEvent(value: unknown, command: string): NimiLocalAppScenarioJobEvent {
  const record = assertRecord(value, `${command}: Job event is invalid`);
  assertProjectionKeys(record, ['eventType', 'sequence', 'traceId', 'timestamp', 'job'], command, 'scenario Job event');
  if (!['submitted', 'queued', 'running', 'completed', 'failed', 'canceled', 'timeout'].includes(String(record.eventType))
    || typeof record.sequence !== 'string' || !/^[1-9][0-9]*$/u.test(record.sequence)) {
    throw new Error(`${command}: Job event envelope is invalid`);
  }
  return Object.freeze({
    eventType: record.eventType, sequence: record.sequence,
    traceId: optionalProjectionText(record.traceId, 512, command),
    timestamp: parseScenarioTimestamp(record.timestamp, command),
    job: parseScenarioJob(record.job, command),
  }) as unknown as NimiLocalAppScenarioJobEvent;
}

function parseTextTurnEvent(value: unknown, command: string): NimiLocalAppTextTurnEvent {
  const record = assertRecord(value, `${command}: text-turn event is invalid`);
  if (typeof record.sequence !== 'string' || !/^[1-9][0-9]*$/u.test(record.sequence)) {
    throw new Error(`${command}: text-turn sequence is invalid`);
  }
  const traceId = requiredText(record.traceId, 'traceId', command, 512);
  if (record.type === 'reasoning-summary') {
    assertProjectionKeys(record, ['type', 'sequence', 'traceId', 'itemIndex', 'text', 'itemCompleted'], command, 'reasoning summary');
    if (typeof record.itemCompleted !== 'boolean' || typeof record.text !== 'string' || record.text === '' && !record.itemCompleted) throw new Error(`${command}: reasoning summary seal is invalid`);
    return Object.freeze({ type:'reasoning-summary',sequence:record.sequence,traceId,
      itemIndex:boundedSafeInteger(record.itemIndex,'itemIndex',command,0,4_294_967_295),
      text:record.text === '' ? '' : projectionUtf8Content(record.text,'text',command,64*1024,true),itemCompleted:record.itemCompleted });
  }
  if (record.type === 'delta') {
    assertProjectionKeys(record, ['type', 'sequence', 'traceId', 'text', 'itemIndex'], command, 'text delta');
    return Object.freeze({ type: 'delta', sequence: record.sequence, traceId,
      itemIndex: boundedSafeInteger(record.itemIndex, 'itemIndex', command, 0, 4_294_967_295),
      text: projectionUtf8Content(record.text, 'text', command, 64 * 1024, true) });
  }
  if (record.type === 'tool-call') {
    assertProjectionKeys(record, ['type', 'sequence', 'traceId', 'itemIndex', 'toolCall'], command, 'text tool call');
    const item = validateNimiLocalAppTextOutputItems([{ type: 'tool-call', toolCall: record.toolCall }])[0];
    if (item?.type !== 'tool-call') throw new Error(`${command}: tool call is invalid`);
    return Object.freeze({ type: 'tool-call', sequence: record.sequence, traceId,
      itemIndex: boundedSafeInteger(record.itemIndex, 'itemIndex', command, 0, 4_294_967_295), toolCall: item.toolCall });
  }
  if (record.type === 'reasoning-continuity') {
    assertProjectionKeys(record, ['type', 'sequence', 'traceId', 'itemIndex', 'carrier'], command, 'text continuity');
    return Object.freeze({ type: 'reasoning-continuity', sequence: record.sequence, traceId,
      itemIndex: boundedSafeInteger(record.itemIndex, 'itemIndex', command, 0, 4_294_967_295),
      carrier: validateNimiLocalAppReasoningContinuityCarrier(record.carrier) });
  }
  if (record.type === 'completed') {
    const fields = ['type', 'sequence', 'traceId', 'finishReason'];
    if (record.usage !== undefined) fields.push('usage');
    if (record.configuration !== undefined) fields.push('configuration');
    assertProjectionKeys(record, fields, command, 'text completion');
    validateOptionalTokenUsage(record, command);
    if (!['stop', 'length', 'tool-calls', 'content-filter'].includes(String(record.finishReason))) throw new Error(`${command}: finishReason is invalid`);
    if (record.configuration !== undefined) validateNimiAppTextConfigCapture(record.configuration);
    return Object.freeze({ ...record }) as unknown as NimiLocalAppTextTurnEvent;
  }
  if (record.type === 'failed') {
    assertProjectionKeys(record, ['type', 'sequence', 'traceId', 'reasonCode', 'actionHint', ...(Object.hasOwn(record, 'interruption') ? ['interruption'] : [])], command, 'text failure');
    requiredText(record.reasonCode, 'reasonCode', command, 128);
    optionalProjectionText(record.actionHint, 512, command);
    if (record.reasonCode === 'ai-execution-interrupted') {
      if (record.interruption == null) throw new Error(`${command}: text interruption is invalid`);
      const interruption = assertRecord(record.interruption, `${command}: text interruption is invalid`);
      assertProjectionKeys(interruption, ['cause', 'resubmitDisposition'], command, 'text interruption');
      if (interruption.cause !== 'runtime-restart' || (interruption.resubmitDisposition !== 'caller-may-resubmit' && interruption.resubmitDisposition !== 'outcome-uncertain')) {
        throw new Error(`${command}: text interruption is invalid`);
      }
    } else if (record.interruption != null) {
      const interruption = assertRecord(record.interruption, `${command}: text interruption is invalid`);
      assertProjectionKeys(interruption, ['cause', 'resubmitDisposition'], command, 'text interruption');
      if (interruption.cause !== 'unspecified' || interruption.resubmitDisposition !== 'outcome-uncertain') {
        throw new Error(`${command}: text interruption is invalid`);
      }
    }
    return Object.freeze({ ...record }) as unknown as NimiLocalAppTextTurnEvent;
  }
  throw new Error(`${command}: text-turn event type is invalid`);
}

function parseScenarioTimestamp(value: unknown, command: string): NimiLocalAppScenarioTimestamp | null {
  if (value === null) return null;
  const record = assertRecord(value, `${command}: timestamp is invalid`);
  assertProjectionKeys(record, ['seconds', 'nanos'], command, 'timestamp');
  if (typeof record.seconds !== 'string' || !/^-?(?:0|[1-9][0-9]*)$/u.test(record.seconds)) throw new Error(`${command}: timestamp is invalid`);
  return Object.freeze({ seconds: record.seconds, nanos: boundedProjectionInteger(record.nanos, 0, 999_999_999, command) });
}

function parseProjectionBytes(value: unknown, command: string): Uint8Array {
  if (!isNimiLocalAppByteView(value) || value.byteLength > 32 * 1024 * 1024) throw new Error(`${command}: bytes are invalid`);
  return exactNimiLocalAppBytes(value);
}

function boundedProjectionInteger(value: unknown, minimum: number, maximum: number, command: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`${command}: integer projection is invalid`);
  return value;
}

function optionalProjectionText(value: unknown, maximum: number, command: string): string {
  if (typeof value !== 'string' || value.trim() !== value || new TextEncoder().encode(value).byteLength > maximum
    || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${command}: text projection is invalid`);
  return value;
}

function optionalProjectionContent(value: unknown, maximum: number, command: string): string {
  if (typeof value !== 'string' || new TextEncoder().encode(value).byteLength > maximum || value.includes('\0')) {
    throw new Error(`${command}: content projection is invalid`);
  }
  return value;
}

async function openNimiLocalAppAIStream<T>(
  command: string,
  payload: JsonObject,
  parser: (value: unknown) => T,
  jobId?: string,
): Promise<NimiLocalAppStream<T>> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const openedAtMs = Date.now();
  const opened = await invokeChecked(command, { payload }, (value) => {
    const record = assertRecord(value, `${command}: stream open is invalid`);
    assertProjectionKeys(record, ['subscriptionId', 'eventName'], command, 'AI stream');
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      eventName: requiredText(record.eventName, 'eventName', command, MAX_IDENTIFIER_LENGTH),
    };
  });
  const subscription = new LocalAppAIEventSubscription(command, opened.subscriptionId, parser, refusalEpoch,
    jobId ? createNimiScenarioJobRefusalObserver(jobId, refusalEpoch, openedAtMs) : undefined);
  try {
    subscription.attach(await listenShell(opened.eventName, ({ payload: event }) => subscription.accept(event)));
  } catch (error) {
    await subscription.cancel().catch(() => undefined);
    throw error;
  }
  return Object.freeze({
    events: subscription.events,
    cancel: () => subscription.cancel(),
  });
}

class LocalAppAIEventSubscription<T> implements NimiLocalAppStream<T> {
  private readonly observeRefusal: (value: unknown) => void;
  readonly events: AsyncIterable<T> = this;
  private readonly queued: T[] = [];
  private readonly waiting: Array<{ resolve: (result: IteratorResult<T>) => void; reject: (error: unknown) => void }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(private readonly command: string, private readonly subscriptionId: string,
    private readonly parser: (value: unknown) => T, private readonly refusalEpoch: number,
    observeRefusal?: (value: unknown) => void) {
    this.observeRefusal = observeRefusal ?? createNimiContentRefusalObserver(subscriptionId, false, refusalEpoch);
  }

  attach(unlisten: () => void): void { if (this.done) unlisten(); else this.unlisten = unlisten; }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => this.next(), return: async () => { await this.cancel(); return { done: true, value: undefined }; } };
  }
  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) return this.cancelPromise = Promise.resolve();
    this.finish();
    this.cancelPromise = invokeChecked(this.command, { payload: { action: 'cancel', subscriptionId: this.subscriptionId } }, (value) => {
      const record = assertRecord(value, `${this.command}: cancel result is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, 'AI stream cancel');
      if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') throw new Error(`${this.command}: cancel result is invalid`);
    });
    return this.cancelPromise;
  }
  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command}: stream event is invalid`);
      if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription binding is invalid`);
      if (record.eventType === 'completed') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType'], this.command, 'AI stream completion');
        this.remoteCompleted = true; this.finish(); return;
      }
      if (record.eventType === 'error') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType', 'error'], this.command, 'AI stream error');
        const failure = parseConversationStreamError(record.error, this.command);
        reportNimiContentRefusal({ presentationEpoch: this.refusalEpoch, correlation: this.subscriptionId, reasonCode: failure.reasonCode, metadata: failure.details?.reasonMetadata });
        this.fail(failure); return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: stream event type is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'eventType', 'event'], this.command, 'AI stream event');
      let event: T;
      try {
        event = this.parser(record.event);
        this.observeRefusal(event);
      } catch (error) {
        throw new BridgeError(
          error instanceof Error && !(error instanceof BridgeError)
            ? error.message : 'Local-app AI stream result is invalid',
          this.command,
          {
            code: 'invalid-payload',
            reasonCode: 'renderer-standard-shell-result-invalid',
            actionHint: 'inspect_standard_shell_host_result',
            source: 'renderer',
          },
        );
      }
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: event });
      else if (this.queued.length < 32) this.queued.push(event);
      else throw new Error(`${this.command}: stream buffer is exhausted`);
    } catch (error) { this.fail(error); void this.cancel().catch(() => undefined); }
  }
  private next(): Promise<IteratorResult<T>> {
    if (this.queued.length > 0) return Promise.resolve({ done: false, value: this.queued.shift()! });
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }
  private finish(): void { if (this.done) return; this.done = true; this.unlisten?.(); this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined }); }
  private fail(error: unknown): void { if (this.done) return; this.terminalError = error; this.done = true;
    this.unlisten?.(); this.unlisten = undefined; for (const waiter of this.waiting.splice(0)) waiter.reject(error); }
}

class LocalAppConversationEventSubscription implements NimiLocalAppConversationSubscription {
  private readonly observeRefusal: (value: unknown) => void;
  readonly events: AsyncIterable<unknown> = this;
  private readonly queued: unknown[] = [];
  private readonly waiting: Array<{
    resolve: (result: IteratorResult<unknown>) => void;
    reject: (error: unknown) => void;
  }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
    private readonly refusalEpoch: number,
  ) { this.observeRefusal = createNimiContentRefusalObserver(subscriptionId, true, refusalEpoch); }

  attach(unlisten: () => void): void {
    if (this.done) unlisten();
    else this.unlisten = unlisten;
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) {
      this.cancelPromise = Promise.resolve();
      return this.cancelPromise;
    }
    this.finish();
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command} returned invalid cancel payload`);
        assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, 'conversation cancel');
        if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
          throw new Error(`${this.command}: conversation cancel projection is invalid`);
        }
      },
    );
    return this.cancelPromise;
  }

  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command} emitted invalid payload`);
      if (record.subscriptionId !== this.subscriptionId) {
        throw new Error(`${this.command}: subscription binding is invalid`);
      }
      if (record.eventType === 'completed') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType'], this.command, 'conversation completion');
        this.remoteCompleted = true;
        this.finish();
        return;
      }
      if (record.eventType === 'error') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType', 'error'], this.command, 'conversation error');
        const failure = parseConversationStreamError(record.error, this.command);
        reportNimiContentRefusal({ presentationEpoch: this.refusalEpoch, correlation: this.subscriptionId, reasonCode: failure.reasonCode, metadata: failure.details?.reasonMetadata });
        this.fail(failure);
        return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: conversation event type is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'eventType', 'event'], this.command, 'conversation event');
      const event = parseConversationEvent(record.event, this.command);
      this.observeRefusal(event);
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: event });
      else if (this.queued.length < 32) this.queued.push(event);
      else {
        const error = new BridgeError('Local-app conversation event buffer is exhausted', this.command, {
          code: 'resource-exhausted',
          reasonCode: 'renderer-local-app-conversation-buffer-exhausted',
          actionHint: 'consume_or_cancel_conversation_subscription',
          source: 'renderer',
		  details: { retryable: true, diagnosticStage: 'renderer_local_app_conversation_buffer_overflow' },
        });
        this.fail(error);
        void this.cancel().catch(() => undefined);
      }
    } catch (error) {
      this.fail(error instanceof BridgeError ? error : new BridgeError(
        error instanceof Error ? error.message : 'Local-app conversation event is invalid',
        this.command,
        {
          code: 'invalid-payload',
          reasonCode: 'renderer-standard-shell-result-invalid',
          actionHint: 'inspect_standard_shell_host_result',
          source: 'renderer',
        },
      ));
    }
  }

  private next(): Promise<IteratorResult<unknown>> {
    if (this.queued.length > 0) {
      return Promise.resolve({ done: false, value: this.queued.shift() });
    }
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  private fail(error: unknown): void {
    if (this.done) return;
    this.terminalError = error;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }
}

class LocalAppRealtimeEventSubscription implements NimiLocalAppRealtimeSubscription {
  readonly events: AsyncIterable<unknown> = this;
  private readonly queued: unknown[] = [];
  private readonly waiting: Array<{ resolve: (result: IteratorResult<unknown>) => void; reject: (error: unknown) => void }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(private readonly command: string, private readonly subscriptionId: string, private readonly refusalEpoch: number) {}

  attach(unlisten: () => void): void { if (this.done) unlisten(); else this.unlisten = unlisten; }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return { next: () => this.next(), return: async () => { await this.cancel(); return { done: true, value: undefined }; } };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) return (this.cancelPromise = Promise.resolve());
    this.finish();
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command} returned invalid cancel payload`);
        assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, 'Realtime cancel');
        if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
          throw new Error(`${this.command}: Realtime cancel projection is invalid`);
        }
      },
    );
    return this.cancelPromise;
  }

  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command} emitted invalid payload`);
      if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription binding is invalid`);
      if (record.eventType === 'completed') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType'], this.command, 'Realtime completion');
        this.remoteCompleted = true;
        this.finish();
        return;
      }
      if (record.eventType === 'error') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType', 'error'], this.command, 'Realtime error');
        const failure = parseConversationStreamError(record.error, this.command);
        reportNimiContentRefusal({ presentationEpoch: this.refusalEpoch, correlation: this.subscriptionId, reasonCode: failure.reasonCode, metadata: failure.details?.reasonMetadata });
        this.fail(failure);
        return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: Realtime event type is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'eventType', 'event'], this.command, 'Realtime event');
      const event = parseSafeProjection(record.event, this.command);
      // @nimi-authority: rule.nimi.sdks.realm-consumer.r048
      const eventKeys = this.command === NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscribe']
        ? ['realtimeSessionId', 'channelId', 'subscriptionId', 'generation', 'sequence', 'correlationId', 'occurredAt', 'event']
        : ['control', 'event'];
      assertProjectionKeys(event, eventKeys, this.command, 'Realtime event payload');
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: event });
      else if (this.queued.length < 32) this.queued.push(event);
      else throw new BridgeError('Local-app Realtime event buffer is exhausted', this.command, {
        code: 'resource-exhausted', reasonCode: 'renderer-local-app-realtime-buffer-exhausted',
        actionHint: 'consume_or_cancel_realtime_subscription', source: 'renderer',
        details: { retryable: true, diagnosticStage: 'renderer_local_app_realtime_buffer_overflow' },
      });
    } catch (error) {
      this.fail(error);
      void this.cancel().catch(() => undefined);
    }
  }

  private next(): Promise<IteratorResult<unknown>> {
    if (this.queued.length > 0) return Promise.resolve({ done: false, value: this.queued.shift() });
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }
  private finish(): void { if (this.done) return; this.done = true; this.unlisten?.(); this.unlisten = undefined; for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined }); }
  private fail(error: unknown): void { if (this.done) return; this.terminalError = error; this.done = true; this.unlisten?.(); this.unlisten = undefined; for (const waiter of this.waiting.splice(0)) waiter.reject(error); }
}

class LocalAppPullSubscription implements NimiLocalAppConversationSubscription {
  readonly events: AsyncIterable<unknown> = this;
  private done = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
    private readonly label: string,
  ) {}

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    this.done = true;
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: cancel result is invalid`);
        assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, `${this.label} cancel`);
        if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
          throw new Error(`${this.command}: cancel result is invalid`);
        }
      },
    );
    return this.cancelPromise;
  }

  private async next(): Promise<IteratorResult<unknown>> {
    if (this.done) return { done: true, value: undefined };
    const result = await invokeChecked(
      this.command,
      { payload: { action: 'next', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: next result is invalid`);
        if (record.completed === true) {
          assertProjectionKeys(record, ['subscriptionId', 'completed'], this.command, `${this.label} completion`);
          if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription binding is invalid`);
          return { completed: true as const };
        }
        assertProjectionKeys(record, ['subscriptionId', 'completed', 'event'], this.command, `${this.label} event`);
        if (record.subscriptionId !== this.subscriptionId || record.completed !== false) {
          throw new Error(`${this.command}: subscription binding is invalid`);
        }
        return { completed: false as const, event: parseSafeProjection(record.event, this.command) };
      },
    );
    if (result.completed) {
      this.done = true;
      return { done: true, value: undefined };
    }
    return { done: false, value: result.event };
  }
}

class LocalAppEmbodimentPullSubscription implements NimiLocalAppConversationSubscription {
  readonly events: AsyncIterable<unknown> = this;
  private done = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(private readonly command: string, private readonly subscriptionId: string) {}

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    this.done = true;
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: cancel result is invalid`);
        assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, 'embodiment cancel');
        if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
          throw new Error(`${this.command}: cancel result is invalid`);
        }
      },
    );
    return this.cancelPromise;
  }

  private async next(): Promise<IteratorResult<unknown>> {
    if (this.done) return { done: true, value: undefined };
    const result = await invokeChecked(
      this.command,
      { payload: { action: 'next', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: next result is invalid`);
        if (record.completed === true) {
          assertProjectionKeys(record, ['subscriptionId', 'completed'], this.command, 'embodiment completion');
          if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription binding is invalid`);
          return { completed: true as const };
        }
        assertProjectionKeys(record, ['subscriptionId', 'completed', 'event'], this.command, 'embodiment event');
        if (record.subscriptionId !== this.subscriptionId || record.completed !== false) {
          throw new Error(`${this.command}: subscription binding is invalid`);
        }
        return { completed: false as const, event: parseSafeProjection(record.event, this.command) };
      },
    );
    if (result.completed) {
      this.done = true;
      return { done: true, value: undefined };
    }
    return { done: false, value: result.event };
  }
}

function parseConversationStreamError(value: unknown, command: string): BridgeError {
  const envelope = assertRecord(value, `${command} emitted invalid error`);
  if (!isNimiStandardShellErrorEnvelope(envelope)) {
    throw new Error(`${command}: conversation error envelope is invalid`);
  }
  return new BridgeError(envelope.reasonCode, command, envelope);
}

function invokeLocalAppRecord(command: string, payload: JsonObject): Promise<JsonObject> {
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

function parseSessionStatus(value: unknown, command: string): NimiLocalAppSessionStatus {
  const record = parseSafeProjection(value, command);
  assertProjectionKeys(record, ['state', 'reasonCode', 'retryable', 'currentUser'], command, 'session status');
  const state = parseRequiredString(record.state, 'state', command);
  const reasonCode = parseRequiredString(record.reasonCode, 'reasonCode', command);
  if (!LOCAL_APP_STATUS_STATES.has(state) || typeof record.retryable !== 'boolean') {
    throw new Error(`${command}: session status projection is invalid`);
  }
  return {
    state: state as NimiLocalAppSessionStatus['state'],
    reasonCode,
    retryable: record.retryable,
    currentUser: parseCurrentUserStatus(record.currentUser, command),
  };
}

function parseCurrentUserStatus(value: unknown, command: string): NimiLocalAppCurrentUserStatus {
  const status = assertRecord(value, `${command}: Current User status is invalid`);
  assertProjectionKeys(status, ['state', 'value', 'reasonCode', 'retryable'], command, 'Current User status');
  const state = parseRequiredString(status.state, 'currentUser.state', command);
  const reasonCode = parseRequiredString(status.reasonCode, 'currentUser.reasonCode', command);
  if (typeof status.retryable !== 'boolean') throw new Error(`${command}: Current User retryable is invalid`);
  if (state === 'unavailable' && status.value === null && reasonCode === 'current-user-display-unavailable') {
    return { state, value: null, reasonCode, retryable: status.retryable };
  }
  if (state !== 'ready' || reasonCode !== 'action-executed' || status.retryable) {
    throw new Error(`${command}: Current User status posture is invalid`);
  }
  const display = assertRecord(status.value, `${command}: Current User display is invalid`);
  assertProjectionKeys(display, ['handle', 'displayName', 'avatarUrl'], command, 'Current User display');
  const handle = boundedCurrentUserText(display.handle, 'handle', 160, command);
  const displayName = boundedCurrentUserText(display.displayName, 'displayName', 256, command);
  if (display.avatarUrl !== null && !safeCurrentUserAvatarUrl(display.avatarUrl)) {
    throw new Error(`${command}: Current User avatarUrl is invalid`);
  }
  return {
    state,
    value: { handle, displayName, avatarUrl: display.avatarUrl as string | null },
    reasonCode,
    retryable: false,
  };
}

function boundedCurrentUserText(value: unknown, field: string, maximum: number, command: string): string {
  if (typeof value !== 'string' || !value || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > maximum || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${command}: Current User ${field} is invalid`);
  }
  return value;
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

function safeCurrentUserAvatarUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    if (parsed.protocol === 'https:') return !parsed.port || parsed.port === '443';
    return parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.port === '3002';
  } catch {
    return false;
  }
}

function parseTextCandidate(value: unknown, command: string): NimiLocalAppTextCandidateResult {
  const record = parseSafeProjection(value, command);
  assertProjectionKeys(record, ['text', 'finishReason', 'traceId'], command, 'text candidate');
  const text = projectionUtf8Content(record.text, 'text', command, MAX_TEXT_CANDIDATE_RESULT_BYTES);
  const finishReason = requiredText(record.finishReason, 'finishReason', command, MAX_IDENTIFIER_LENGTH);
  if (finishReason !== 'stop' && finishReason !== 'length' && finishReason !== 'content-filter') {
    throw new Error(`${command}: finishReason is invalid`);
  }
  return Object.freeze({
    text,
    finishReason,
    traceId: requiredText(record.traceId, 'traceId', command, MAX_IDENTIFIER_LENGTH),
  });
}

function parseStorageDocument(value: unknown, command: string): NimiLocalAppStorageDocument {
  const record = assertRecord(value, `${command} returned invalid payload`);
  assertProjectionKeys(record, ['value', 'sizeBytes'], command, 'storage document');
  const sizeBytes = nonNegativeInteger(record.sizeBytes, command, 'sizeBytes');
  if (sizeBytes > MAX_STORAGE_DOCUMENT_BYTES) throw new Error(`${command}: sizeBytes exceeds the document bound`);
  validateStorageJsonValue(record.value, command);
  return { value: record.value as JsonValue, sizeBytes };
}

function parseAssetRecord(value: unknown, command: string): NimiLocalAppAssetRecord {
  const record = assertRecord(value, `${command} returned invalid asset metadata`);
  assertProjectionKeys(record, ['relativePath', 'mediaType', 'sizeBytes', 'sha256', 'createdAt', 'updatedAt'], command, 'asset metadata');
  const relativePath = canonicalAssetPath(requiredText(record.relativePath, 'relativePath', command, MAX_ASSET_PATH_BYTES), command);
  const mediaType = record.mediaType === null ? undefined : canonicalMediaType(record.mediaType, command);
  const sizeBytes = nonNegativeInteger(record.sizeBytes, command, 'sizeBytes');
  if (sizeBytes > Number.MAX_SAFE_INTEGER || typeof record.sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(record.sha256)) {
    throw new Error(`${command}: asset integrity metadata is invalid`);
  }
  const createdAt = requiredText(record.createdAt, 'createdAt', command, 64);
  const updatedAt = requiredText(record.updatedAt, 'updatedAt', command, 64);
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))) {
    throw new Error(`${command}: asset timestamps are invalid`);
  }
  return Object.freeze({ relativePath, ...(mediaType === undefined ? {} : { mediaType }), sizeBytes,
    sha256: record.sha256, createdAt, updatedAt });
}

function parseStreamId(value: unknown, command: string): { readonly streamId: string } {
  const record = assertRecord(value, `${command} returned invalid stream`);
  assertProjectionKeys(record, ['streamId'], command, 'asset stream');
  return Object.freeze({ streamId: requiredText(record.streamId, 'streamId', command, 128) });
}

function parseBooleanResult(value: unknown, key: string, command: string): Readonly<Record<string, boolean>> {
  const record = assertRecord(value, `${command} returned invalid result`);
  assertProjectionKeys(record, [key], command, 'asset mutation');
  if (typeof record[key] !== 'boolean') throw new Error(`${command}: ${key} is invalid`);
  return Object.freeze({ [key]: record[key] });
}

function parseAssetReadOpen(value: unknown, command: string): {
  readonly streamId: string; readonly asset: NimiLocalAppAssetRecord;
  readonly range: { readonly offset: number; readonly length: number; readonly totalSize: number };
} {
  const record = assertRecord(value, `${command} returned invalid read metadata`);
  assertProjectionKeys(record, ['streamId', 'asset', 'range'], command, 'asset read');
  const asset = parseAssetRecord(record.asset, command);
  const range = assertRecord(record.range, `${command} returned invalid range`);
  assertProjectionKeys(range, ['offset', 'length', 'totalSize'], command, 'asset range');
  const offset = nonNegativeInteger(range.offset, command, 'offset');
  const length = nonNegativeInteger(range.length, command, 'length');
  const totalSize = nonNegativeInteger(range.totalSize, command, 'totalSize');
  if (totalSize !== asset.sizeBytes || offset > totalSize || length > totalSize - offset) throw new Error(`${command}: range is invalid`);
  return Object.freeze({ streamId: requiredText(record.streamId, 'streamId', command, 128), asset,
    range: Object.freeze({ offset, length, totalSize }) });
}

function parseAssetReadNext(value: unknown, command: string):
  | { readonly completed: true }
  | { readonly completed: false; readonly bodyChunk: Uint8Array } {
  const record = assertRecord(value, `${command} returned invalid read chunk`);
  if (record.completed === true) {
    assertProjectionKeys(record, ['completed'], command, 'asset read completion');
    return Object.freeze({ completed: true });
  }
  assertProjectionKeys(record, ['completed', 'bodyChunk'], command, 'asset read chunk');
  if (record.completed !== false || !(record.bodyChunk instanceof Uint8Array)
    || record.bodyChunk.byteLength === 0 || record.bodyChunk.byteLength > 1024 * 1024) {
    throw new Error(`${command}: asset read chunk is invalid`);
  }
  return Object.freeze({ completed: false, bodyChunk: new Uint8Array(record.bodyChunk) });
}

async function* assetBodyChunks(body: NimiLocalAppAssetBody, command: string): AsyncGenerator<Uint8Array> {
  if (body instanceof Uint8Array) {
    yield* splitAssetChunk(body, command);
    return;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    const reader = body.stream().getReader();
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) return;
        yield* splitAssetChunk(next.value, command);
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (!body || typeof body !== 'object' || typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] !== 'function') {
    throw new Error(`${command}: body is invalid`);
  }
  for await (const chunk of body as AsyncIterable<Uint8Array>) yield* splitAssetChunk(chunk, command);
}

function* splitAssetChunk(chunk: Uint8Array, command: string): Generator<Uint8Array> {
  if (!(chunk instanceof Uint8Array)) throw new Error(`${command}: body chunk is invalid`);
  for (let offset = 0; offset < chunk.byteLength; offset += 1024 * 1024) {
    yield new Uint8Array(chunk.slice(offset, offset + 1024 * 1024));
  }
}

function boundedAssetRange(value: unknown, positive: boolean, command: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (positive ? 1 : 0)) {
    throw new Error(`${command}: range is invalid`);
  }
  return value;
}

function canonicalMediaType(value: unknown, command: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255 || value.trim() !== value
    || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/u.test(value)) {
    throw new Error(`${command}: mediaType is invalid`);
  }
  return value.toLowerCase();
}

function canonicalAssetPrefix(value: string, command: string): string {
  const suffix = value.endsWith('/') ? '/' : '';
  return `${canonicalAssetPath(value.slice(0, value.length - suffix.length), command)}${suffix}`;
}

function canonicalAssetPath(value: string, command: string): string {
  const components = value.split('/');
  if (!value || value.trim() !== value || !isWellFormedUnicode(value) || value.normalize('NFC') !== value
    || new TextEncoder().encode(value).byteLength > MAX_ASSET_PATH_BYTES
    || value.startsWith('/') || value.endsWith('/') || /[\\\0<>:"|?*]/u.test(value)
    || components.length > MAX_ASSET_PATH_COMPONENTS) throw new Error(`${command}: relativePath is invalid`);
  for (const segment of components) {
    const base = segment.split('.', 1)[0]?.toUpperCase() ?? '';
    if (!segment || segment === '.' || segment === '..'
      || new TextEncoder().encode(segment).byteLength > MAX_ASSET_COMPONENT_BYTES
      || segment.endsWith('.') || segment.endsWith(' ') || /[\u0000-\u001f\u007f]/u.test(segment)
      || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(base)
    ) throw new Error(`${command}: relativePath is invalid`);
  }
  return value;
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    if (unit > 0xdbff || index + 1 >= value.length) return false;
    const next = value.charCodeAt(index + 1);
    if (next < 0xdc00 || next > 0xdfff) return false;
    index += 1;
  }
  return true;
}

function canonicalStoragePath(value: string, command: string): string {
  if (
    !value
    || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > MAX_STORAGE_PATH_BYTES
    || !value.endsWith('.json')
    || value.startsWith('/')
    || /[\\:\0]/u.test(value)
  ) {
    throw new Error(`${command}: relativePath is invalid`);
  }
  for (const segment of value.split('/')) {
    const base = segment.split('.', 1)[0]?.toUpperCase() ?? '';
    if (
      !segment
      || segment === '.'
      || segment === '..'
      || segment.length > 128
      || segment.endsWith('.')
      || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(base)
      || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(segment)
    ) {
      throw new Error(`${command}: relativePath is invalid`);
    }
  }
  return value;
}

function validateStorageJsonValue(value: unknown, command: string, depth = 0, nodes = { value: 0 }): void {
  nodes.value += 1;
  if (depth > 32 || nodes.value > 100_000) throw new Error(`${command}: value exceeds structural bounds`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateStorageJsonValue(entry, command, depth + 1, nodes);
    return;
  }
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${command}: value is not JSON-compatible`);
  }
  for (const entry of Object.values(value as Record<string, unknown>)) {
    validateStorageJsonValue(entry, command, depth + 1, nodes);
  }
}

function parseSafeProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command} returned invalid payload`);
  validateProjectionValue(record, command);
  return record;
}

function parseAppAIConfigSnapshot(value: unknown, command: string): NimiAIConfigSnapshot {
  const snapshot = parseSafeProjection(value, command);
  rejectPortableAppAIConfigFields(snapshot, command);
  assertProjectionKeys(snapshot, ['config', 'revision', 'effectiveSelections', ...['record','records'].filter(k=>Object.hasOwn(snapshot,k))], command, 'App AIConfig snapshot');
  const revision = parseRevision(snapshot.revision, command);
  const config = snapshot.config === null ? null : parseAppAIConfig(snapshot.config, command);
  if (!Array.isArray(snapshot.effectiveSelections) || snapshot.effectiveSelections.length > 128) {
    throw new Error(`${command}: effective selections are invalid`);
  }
  snapshot.effectiveSelections.forEach((selection) => parseEffectiveSelection(selection, command));
  return Object.freeze({ config, revision, effectiveSelections: Object.freeze([...snapshot.effectiveSelections]),
    ...(snapshot.record===undefined ? {} : {record:validateAIConfigRecord(snapshot.record)}),
    ...(snapshot.records===undefined ? {} : {records:Array.isArray(snapshot.records)?snapshot.records.map(validateAIConfigRecord):(()=>{throw new Error('Invalid config records')})()}) }) as NimiAIConfigSnapshot;
}

function parseAppAIConfigOverwrite(value: unknown, command: string): NimiAIConfigOverwriteResult {
  const result = parseSafeProjection(value, command);
  rejectPortableAppAIConfigFields(result, command);
  const revision = parseRevision(result.revision, command);
  const config = result.config === null ? null : parseAppAIConfig(result.config, command);
  if (result.outcome === 'committed' && config) {
    assertProjectionKeys(result, ['outcome', 'config', 'revision', ...(result.record===undefined?[]:['record'])], command, 'App AIConfig committed overwrite');
    return Object.freeze({ outcome: 'committed', config, revision, ...(result.record===undefined?{}:{record:validateAIConfigRecord(result.record)}) });
  }
  if (result.outcome === 'conflict' && result.reasonCode === 'AI_CONFIG_REVISION_CONFLICT') {
    assertProjectionKeys(result, ['outcome', 'config', 'revision', 'reasonCode', ...(result.record===undefined?[]:['record'])], command, 'App AIConfig conflict overwrite');
    return Object.freeze({ outcome: 'conflict', config, revision, reasonCode: result.reasonCode, ...(result.record===undefined?{}:{record:validateAIConfigRecord(result.record)}) });
  }
  throw new Error(`${command}: overwrite outcome is invalid`);
}

function parseAppAIConfigOptions(value: unknown, command: string): NimiAIConfigOptionsResult {
  const result = parseSafeProjection(value, command);
  rejectPortableAppAIConfigFields(result, command);
  assertProjectionKeys(result, ['kind', 'options', 'truncated'], command, 'App AIConfig options');
  if (!['local-loadouts', 'cloud-connectors', 'cloud-targets', 'external-executors', 'external-targets', 'preset-voices'].includes(String(result.kind)) || !Array.isArray(result.options)
    || result.options.length > 100 || typeof result.truncated !== 'boolean') {
    throw new Error(`${command}: options result is invalid`);
  }
  if (result.kind === 'preset-voices') return parsePresetVoiceOptionsResult(result, command);
  if (result.kind === 'local-loadouts') result.options.forEach((option) => parseLocalResource(option, command));
  else if (result.kind === 'cloud-connectors') result.options.forEach((option) => parseCloudConnectorResource(option, command));
  else if (result.kind === 'cloud-targets') result.options.forEach((option) => parseCloudTargetResource(option, command));
  else if (result.kind === 'external-executors') result.options.forEach((option) => parseExternalExecutorResource(option, command));
  else result.options.forEach((option) => parseExternalTargetResource(option, command));
  return Object.freeze({ kind: result.kind, options: Object.freeze([...result.options]), truncated: result.truncated }) as NimiAIConfigOptionsResult;
}

function parseSharedAgentAIConfigOptions(
  value: unknown,
  command: string,
): NimiSharedLocalAgentAIConfigOptionsResult {
  const result = parseSafeProjection(value, command);
  if (result.kind !== 'preset-voices' && result.kind !== 'voice-assets') {
    return parseAppAIConfigOptions(value, command);
  }
  if (result.kind === 'voice-assets') {
    assertProjectionKeys(result, ['kind', 'options', 'truncated'], command, 'shared LocalAgent VoiceAsset options');
    if (!Array.isArray(result.options) || result.options.length > 100 || typeof result.truncated !== 'boolean') {
      throw new Error(`${command}: VoiceAsset options result is invalid`);
    }
    const options = result.options.map((entry, index) => {
      const option = assertRecord(entry, `${command}: VoiceAsset option ${index} is invalid`);
      assertProjectionKeys(option, ['voiceAssetId'], command, `VoiceAsset option ${index}`);
      return Object.freeze({
        voiceAssetId: requiredVoiceOptionText(option.voiceAssetId, `options[${index}].voiceAssetId`, command, 128),
      });
    });
    return Object.freeze({
      kind: 'voice-assets',
      options: Object.freeze(options),
      truncated: result.truncated,
    });
  }
  return parsePresetVoiceOptionsResult(result, command);
}

function parsePresetVoiceOptionsResult(
  result: JsonObject,
  command: string,
): Extract<NimiAIConfigOptionsResult, { readonly kind: 'preset-voices' }> {
  assertProjectionKeys(result, ['kind', 'options', 'truncated'], command, 'preset voice options');
  if (!Array.isArray(result.options) || result.options.length > 100 || typeof result.truncated !== 'boolean') {
    throw new Error(`${command}: preset voice options result is invalid`);
  }
  const options = result.options.map((entry, index) => {
    const option = assertRecord(entry, `${command}: preset voice option ${index} is invalid`);
    assertProjectionKeys(option, ['voiceId', 'name', 'supportedLangs'], command, `preset voice option ${index}`);
    const voiceId = requiredVoiceOptionText(option.voiceId, `options[${index}].voiceId`, command, 128);
    const name = requiredVoiceOptionText(option.name, `options[${index}].name`, command, 256);
    if (!Array.isArray(option.supportedLangs) || option.supportedLangs.length > 32) {
      throw new Error(`${command}: preset voice option ${index} languages are invalid`);
    }
    const supportedLangs = option.supportedLangs.map((lang, languageIndex) => (
      requiredVoiceOptionText(lang, `options[${index}].supportedLangs[${languageIndex}]`, command, 64)
    ));
    return Object.freeze({ voiceId, name, supportedLangs: Object.freeze(supportedLangs) });
  });
  return Object.freeze({
    kind: 'preset-voices',
    options: Object.freeze(options),
    truncated: result.truncated,
  });
}

function requiredVoiceOptionText(value: unknown, field: string, command: string, maxScalars: number): string {
  const text = requiredText(value, field, command, Number.MAX_SAFE_INTEGER);
  if (Array.from(text).length > maxScalars || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new Error(`${command}: ${field} exceeds the safe scalar bound`);
  }
  return text;
}

function parseEffectiveSelection(value: unknown, command: string): void {
  const selection = assertRecord(value, `${command}: effective selection is invalid`);
  assertProjectionKeys(selection, ['capabilityContract', 'state', 'resource', 'reasons', ...(Object.hasOwn(selection, 'localLoadoutRevision') ? ['localLoadoutRevision'] : []), ...(Object.hasOwn(selection, 'textReplay') ? ['textReplay'] : []), ...(Object.hasOwn(selection, 'structuredOutput') ? ['structuredOutput'] : []), ...(Object.hasOwn(selection, 'reasoningInput') ? ['reasoningInput'] : []), ...(Object.hasOwn(selection, 'contextWindowTokens') ? ['contextWindowTokens'] : []), ...(Object.hasOwn(selection, 'requestCapacityFloorTokens') ? ['requestCapacityFloorTokens'] : [])], command, 'effective selection');
  for (const [key, route] of [['contextWindowTokens', 'local'], ['requestCapacityFloorTokens', 'cloud']] as const) {
    if (!Object.hasOwn(selection, key)) continue;
    const capacity = selection[key];
    if (selection.capabilityContract !== 'text.generate' || selection.state !== 'ready'
      || assertRecord(selection.resource, `${command}: missing text resource`).oneofKind !== route
      || typeof capacity !== 'number' || !Number.isSafeInteger(capacity) || capacity < 1) {
      throw new Error(`${command}: text context capacity is invalid`);
    }
  }
  if (Object.hasOwn(selection, 'structuredOutput')) {
    if (selection.capabilityContract !== 'text.generate' || selection.state !== 'ready') throw new Error(`${command}: structured output selection is invalid`);
    projectStructuredOutputCapabilities(selection.structuredOutput, (detail) => { throw new Error(`${command}: ${detail}`); });
  }
  if (Object.hasOwn(selection, 'reasoningInput')) {
    if (selection.capabilityContract !== 'text.generate' || selection.state !== 'ready') throw new Error(`${command}: reasoning input selection is invalid`);
    projectReasoningInputCapabilities(selection.reasoningInput, (detail) => { throw new Error(`${command}: ${detail}`); });
  }
  if (Object.hasOwn(selection, 'textReplay')) {
    const replay = assertRecord(selection.textReplay, `${command}: text replay compatibility is invalid`);
    assertProjectionKeys(replay, ['acceptedCarriers'], command, 'text replay compatibility');
    if (selection.capabilityContract !== 'text.generate' || selection.state !== 'ready' || !Array.isArray(replay.acceptedCarriers) || replay.acceptedCarriers.length > 16) throw new Error(`${command}: text replay selection is invalid`);
    const identities = new Set<string>();
    for (const entry of replay.acceptedCarriers) {
      const format = assertRecord(entry, `${command}: text replay format is invalid`);
      assertProjectionKeys(format, ['kind', 'version', 'executionModes'], command, 'text replay format');
      requiredText(format.kind, 'kind', command, 128);
      const identity = JSON.stringify([format.kind, format.version]);
      if (!Number.isSafeInteger(format.version) || Number(format.version) < 1 || Number(format.version) > 0xffff_ffff || identities.has(identity)
        || !Array.isArray(format.executionModes) || !format.executionModes.length || format.executionModes.length > 2 || new Set(format.executionModes).size !== format.executionModes.length
        || !format.executionModes.every((mode) => mode === 'sync' || mode === 'stream')) throw new Error(`${command}: text replay format is invalid`);
      identities.add(identity);
    }
  }
  requiredText(selection.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH);
  if (!['ready', 'missing', 'blocked', 'unavailable'].includes(String(selection.state))
    || !Array.isArray(selection.reasons)) {
    throw new Error(`${command}: effective selection is invalid`);
  }
  if (selection.resource !== null) {
    const resource = assertRecord(selection.resource, `${command}: effective resource is invalid`);
    if (resource.oneofKind === 'local') {
      assertProjectionKeys(resource, ['oneofKind', 'local'], command, 'effective Local resource');
      parseLocalResource(resource.local, command);
    } else if (resource.oneofKind === 'cloud') {
      assertProjectionKeys(resource, ['oneofKind', 'cloud'], command, 'effective Cloud resource');
      const cloud = assertRecord(resource.cloud, `${command}: effective Cloud resource is invalid`);
      assertProjectionKeys(cloud, ['connector', 'target'], command, 'effective Cloud resource');
      parseCloudConnectorResource(cloud.connector, command);
      parseCloudTargetResource(cloud.target, command);
    } else if (resource.oneofKind === 'external') {
      assertProjectionKeys(resource, ['oneofKind', 'external'], command, 'effective External resource');
      const external = assertRecord(resource.external, `${command}: effective External resource is invalid`);
      assertProjectionKeys(external, ['executor', 'target'], command, 'effective External resource');
      parseExternalExecutorResource(external.executor, command);
      parseExternalTargetResource(external.target, command);
    } else throw new Error(`${command}: effective resource kind is invalid`);
  }
}

function parseCloudConnectorResource(value: unknown, command: string): void {
  const resource = assertRecord(value, `${command}: Cloud Connector resource is invalid`);
  assertProjectionKeys(resource, ['connectorRef', 'label', 'provider', 'state', 'reasons'], command, 'Cloud Connector resource');
  requiredText(resource.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.label, 'label', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.provider, 'provider', command, MAX_IDENTIFIER_LENGTH);
  if (!Array.isArray(resource.reasons) || !['ready', 'blocked'].includes(String(resource.state))) {
    throw new Error(`${command}: Cloud Connector resource is invalid`);
  }
}

function parseCloudTargetResource(value: unknown, command: string): void {
  const resource = assertRecord(value, `${command}: Cloud target resource is invalid`);
  assertProjectionKeys(resource, [
    'connectorRef', 'label', 'capabilityContract', 'implementation', 'providerModelTarget',
    'supportedFeatures', 'state', 'reasons',
    ...(Object.hasOwn(resource, 'textBehaviors') ? ['textBehaviors'] : []),
    ...(Object.hasOwn(resource, 'referenceAudioInput') ? ['referenceAudioInput'] : []),
    ...(Object.hasOwn(resource, 'musicInput') ? ['musicInput'] : []),
    ...(Object.hasOwn(resource, 'speechInput') ? ['speechInput'] : []),
  ], command, 'Cloud target resource');
  parseSpeechInput(resource, command);
  if (Object.hasOwn(resource, 'musicInput')) {
    if (!['music.generate', 'music.transcribe', 'audio.voice.convert'].includes(String(resource.capabilityContract))) throw new Error(`${command}: invalid music input capability contract`);
    projectMusicInputCapabilities(resource.musicInput);
  }
  if (Object.hasOwn(resource, 'referenceAudioInput')) parseReferenceAudioInput(resource.referenceAudioInput, command);
  requiredText(resource.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.label, 'label', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH);
  const implementation = assertRecord(resource.implementation, `${command}: Cloud target implementation is invalid`);
  assertProjectionKeys(implementation, ['implementationId', 'driverId', 'driverDialect'], command, 'Cloud target implementation');
  for (const key of ['implementationId', 'driverId', 'driverDialect'] as const) {
    requiredText(implementation[key], key, command, MAX_IDENTIFIER_LENGTH);
  }
  // The native carrier already projects this resource's Struct into plain JSON.
  assertRecord(
    resource.providerModelTarget,
    `${command}: Cloud provider-model target is invalid`,
  );
  if (Object.hasOwn(resource, 'textBehaviors')
    && (!Array.isArray(resource.textBehaviors) || !resource.textBehaviors.every(validTextBehaviorProjection))) {
    throw new Error(`${command}: Cloud target resource text behaviors are invalid`);
  }
  if (!Array.isArray(resource.supportedFeatures) || !Array.isArray(resource.reasons)
    || !['ready', 'blocked'].includes(String(resource.state))) {
    throw new Error(`${command}: Cloud target resource is invalid`);
  }
}

function parseExternalExecutorResource(value: unknown, command: string): void {
  const resource = assertRecord(value, `${command}: External executor resource is invalid`);
  assertProjectionKeys(
    resource,
    ['executorRef', 'displayName', 'adapterKind', 'locality', 'state', 'reasons'],
    command,
    'External executor resource',
  );
  requiredText(resource.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.displayName, 'displayName', command, MAX_IDENTIFIER_LENGTH);
  if (!['comfyui_server', 'comfy_api_v2', 'ollama'].includes(String(resource.adapterKind))
    || !['same_host', 'lan', 'cloud'].includes(String(resource.locality))
    || !Array.isArray(resource.reasons)
    || !resource.reasons.every((reason) => typeof reason === 'string' && reason.length > 0 && reason.trim() === reason)
    || !['ready', 'blocked'].includes(String(resource.state))) {
    throw new Error(`${command}: External executor resource is invalid`);
  }
}

function parseExternalTargetResource(value: unknown, command: string): void {
  const resource = assertRecord(value, `${command}: External target resource is invalid`);
  assertProjectionKeys(resource, [
    'executorRef', 'targetRef', 'displayName', 'capabilityContract', 'adapterKind', 'locality',
    'supportedFeatures', 'state', 'reasons',
    ...(Object.hasOwn(resource, 'contentSha256') ? ['contentSha256'] : []),
    ...(Object.hasOwn(resource, 'modelName') ? ['modelName'] : []),
    ...(Object.hasOwn(resource, 'contextLength') ? ['contextLength'] : []),
    ...(Object.hasOwn(resource, 'embeddingDimensions') ? ['embeddingDimensions'] : []),
    ...(Object.hasOwn(resource, 'textBehaviors') ? ['textBehaviors'] : []),
  ], command, 'External target resource');
  requiredText(resource.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.targetRef, 'targetRef', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.displayName, 'displayName', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH);
  if (Object.hasOwn(resource, 'contentSha256')) {
    requiredText(resource.contentSha256, 'contentSha256', command, MAX_IDENTIFIER_LENGTH);
  }
  if (Object.hasOwn(resource, 'modelName')) {
    requiredText(resource.modelName, 'modelName', command, MAX_IDENTIFIER_LENGTH);
  }
  if (Object.hasOwn(resource, 'contextLength')
    && (typeof resource.contextLength !== 'number' || !Number.isSafeInteger(resource.contextLength) || resource.contextLength <= 0)) {
    throw new Error(`${command}: External target resource contextLength is invalid`);
  }
  if (Object.hasOwn(resource, 'embeddingDimensions')
    && (typeof resource.embeddingDimensions !== 'number' || !Number.isSafeInteger(resource.embeddingDimensions) || resource.embeddingDimensions <= 0)) {
    throw new Error(`${command}: External target resource embeddingDimensions is invalid`);
  }
  if (Object.hasOwn(resource, 'textBehaviors')
    && (resource.capabilityContract !== 'text.generate'
      || !Array.isArray(resource.textBehaviors)
      || !resource.textBehaviors.every(validTextBehaviorProjection))) {
    throw new Error(`${command}: External target resource text behaviors are invalid`);
  }
  if (!['comfyui_server', 'comfy_api_v2', 'ollama'].includes(String(resource.adapterKind))
    || !['same_host', 'lan', 'cloud'].includes(String(resource.locality))
    || !Array.isArray(resource.supportedFeatures)
    || !resource.supportedFeatures.every((feature) => typeof feature === 'string' && feature.length > 0 && feature.trim() === feature)
    || !Array.isArray(resource.reasons)
    || !resource.reasons.every((reason) => typeof reason === 'string' && reason.length > 0 && reason.trim() === reason)
    || !['ready', 'blocked'].includes(String(resource.state))) {
    throw new Error(`${command}: External target resource is invalid`);
  }
}

function parseLocalResource(value: unknown, command: string): void {
  const resource = assertRecord(value, `${command}: Local resource is invalid`);
  assertProjectionKeys(resource, [
    'loadoutRef', 'label', 'capabilityContract', 'implementation',
    'implementationSupportedFeatures', 'configuredFeatures', 'textBehaviors', 'state', 'reasons',
    ...(Object.hasOwn(resource, 'referenceAudioInput') ? ['referenceAudioInput'] : []),
    ...(Object.hasOwn(resource, 'musicInput') ? ['musicInput'] : []),
    ...(Object.hasOwn(resource, 'speechInput') ? ['speechInput'] : []),
  ], command, 'Local resource');
  parseSpeechInput(resource, command);
  if (Object.hasOwn(resource, 'musicInput')) {
    if (!['music.generate', 'music.transcribe', 'audio.voice.convert'].includes(String(resource.capabilityContract))) throw new Error(`${command}: invalid music input capability contract`);
    projectMusicInputCapabilities(resource.musicInput);
  }
  if (Object.hasOwn(resource, 'referenceAudioInput')) parseReferenceAudioInput(resource.referenceAudioInput, command);
  requiredText(resource.loadoutRef, 'loadoutRef', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.label, 'label', command, MAX_IDENTIFIER_LENGTH);
  requiredText(resource.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH);
  const implementation = assertRecord(resource.implementation, `${command}: Local implementation is invalid`);
  assertProjectionKeys(implementation, ['implementationId', 'driverId', 'driverDialect'], command, 'Local implementation');
  for (const key of ['implementationId', 'driverId', 'driverDialect'] as const) {
    requiredText(implementation[key], key, command, MAX_IDENTIFIER_LENGTH);
  }
  if (!Array.isArray(resource.implementationSupportedFeatures)
    || !resource.implementationSupportedFeatures.every((value) => typeof value === 'string')
    || !Array.isArray(resource.configuredFeatures)
    || !resource.configuredFeatures.every((value) => typeof value === 'string')) {
    throw new Error(`${command}: Local resource features are invalid`);
  }
  if (!Array.isArray(resource.textBehaviors) || !resource.textBehaviors.every(validTextBehaviorProjection)) {
    throw new Error(`${command}: Local resource text behaviors are invalid`);
  }
  if (!Array.isArray(resource.reasons)) {
    throw new Error(`${command}: Local resource reasons are invalid`);
  }
  if (resource.state !== 'ready' && resource.state !== 'blocked') {
    throw new Error(`${command}: Local resource state is invalid`);
  }
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r109
function parseSpeechInput(resource: Record<string, unknown>, command: string): void {
  if (!Object.hasOwn(resource, 'speechInput')) return;
  if (resource.capabilityContract !== 'audio.synthesize') {
    throw new Error(`${command}: invalid speech input capability contract`);
  }
  projectSpeechInputCapabilities(resource.speechInput);
}

function validTextBehaviorProjection(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const projection = value as Record<string, unknown>;
  const keys = Object.keys(projection).sort();
  const required = ['configurationState', 'implementationSupported', 'kind', 'reasons'];
  const allowed = new Set([...required, 'configuredToolUse', 'implementationToolUse']);
  const kind = String(projection.kind);
  if (!required.every((key) => keys.includes(key)) || !keys.every((key) => allowed.has(key))
    || !['tool-use', 'reasoning', 'structured-output'].includes(kind)
    || typeof projection.implementationSupported !== 'boolean'
    || !['unavailable', 'configured', 'ambiguous'].includes(String(projection.configurationState))
    || !Array.isArray(projection.reasons)
    || !projection.reasons.every((reason) => typeof reason === 'string' && reason.length > 0)) {
    return false;
  }
  if (kind !== 'tool-use') {
    return projection.implementationToolUse == null && projection.configuredToolUse == null;
  }
  return (projection.implementationToolUse == null || validToolUseCapabilityProjection(projection.implementationToolUse))
    && (projection.configuredToolUse == null || validToolUseCapabilityProjection(projection.configuredToolUse));
}

function validToolUseCapabilityProjection(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const projection = value as Record<string, unknown>;
  const expected = [
    'supportedToolSpecKinds', 'supportedToolChoiceModes', 'supportsSingleCall', 'supportsMultipleCalls',
    'supportsParallelCalls', 'supportsSync', 'supportsStream', 'supportsToolOnlyResponse',
    'supportsToolResultRoundTrip', 'supportsMixedTextAndToolCalls',
  ].sort();
  const keys = Object.keys(projection).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index])
    && Array.isArray(projection.supportedToolSpecKinds)
    && projection.supportedToolSpecKinds.every((kind) => kind === 'function' || kind === 'provider')
    && Array.isArray(projection.supportedToolChoiceModes)
    && projection.supportedToolChoiceModes.every((mode) => ['auto', 'none', 'required', 'tool'].includes(String(mode)))
    && expected.slice(2).every((key) => typeof projection[key] === 'boolean');
}

function parseRevision(value: unknown, command: string): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw new Error(`${command}: revision is invalid`);
  }
  return value;
}

function parseAppAIConfig(value: unknown, command: string): NimiPortableAppAIConfig {
  const config = parseSafeProjection(value, command);
  rejectPortableAppAIConfigFields(config, command);
  assertProjectionKeys(config, ['owner', 'capabilities'], command, 'App AIConfig');
  const owner = assertRecord(config.owner, `${command}: App AIConfig owner is invalid`);
  assertProjectionKeys(owner, ['owner'], command, 'App AIConfig owner');
  const ownerVariant = assertRecord(owner.owner, `${command}: App AIConfig owner variant is invalid`);
  assertProjectionKeys(ownerVariant, ['oneofKind', 'app'], command, 'App AIConfig owner variant');
  if (ownerVariant.oneofKind !== 'app') throw new Error(`${command}: App AIConfig owner variant is invalid`);
  const app = assertRecord(ownerVariant.app, `${command}: App AIConfig App owner is invalid`);
  assertProjectionKeys(app, ['appId'], command, 'App AIConfig App owner');
  requiredText(app.appId, 'appId', command, MAX_IDENTIFIER_LENGTH);
  if (!Array.isArray(config.capabilities)) throw new Error(`${command}: App AIConfig capabilities are invalid`);
  return config as unknown as NimiPortableAppAIConfig;
}

function parseSharedAgentAIConfig(value: unknown, command: string): NimiCapabilityAIConfig {
  const config = parseSafeProjection(value, command);
  assertProjectionKeys(config, ['owner', 'capabilities'], command, 'shared LocalAgent AIConfig');
  const owner = assertRecord(config.owner, `${command}: shared LocalAgent AIConfig owner is invalid`);
  assertProjectionKeys(owner, ['owner'], command, 'shared LocalAgent AIConfig owner');
  const ownerVariant = assertRecord(
    owner.owner,
    `${command}: shared LocalAgent AIConfig owner variant is invalid`,
  );
  assertProjectionKeys(
    ownerVariant,
    ['oneofKind', 'runtimeLocalAgentSubsystem'],
    command,
    'shared LocalAgent AIConfig owner variant',
  );
  if (ownerVariant.oneofKind !== 'runtimeLocalAgentSubsystem') {
    throw new Error(`${command}: shared LocalAgent AIConfig owner variant is invalid`);
  }
  const marker = assertRecord(
    ownerVariant.runtimeLocalAgentSubsystem,
    `${command}: shared LocalAgent AIConfig owner marker is invalid`,
  );
  assertProjectionKeys(marker, [], command, 'shared LocalAgent AIConfig owner marker');
  if (!Array.isArray(config.capabilities)) {
    throw new Error(`${command}: shared LocalAgent AIConfig capabilities are invalid`);
  }
  return config as unknown as NimiCapabilityAIConfig;
}

function parseSharedAgentAIConfigSnapshot(value: unknown, command: string): NimiSharedLocalAgentAIConfigSnapshot {
  const snapshot = parseSafeProjection(value, command);
  assertProjectionKeys(snapshot, ['config', 'revision', 'effectiveSelections', 'participation'], command, 'shared AIConfig snapshot');
  const revision = parseRevision(snapshot.revision, command);
  const config = snapshot.config === null ? null : parseSharedAgentAIConfig(snapshot.config, command);
  if (!Array.isArray(snapshot.effectiveSelections) || snapshot.effectiveSelections.length > 128) {
    throw new Error(`${command}: effective selections are invalid`);
  }
  snapshot.effectiveSelections.forEach((selection) => parseEffectiveSelection(selection, command));
  const participation = parseLocalAgentParticipation(snapshot.participation, command);
  return Object.freeze({ config, revision, effectiveSelections: Object.freeze([...snapshot.effectiveSelections]), participation }) as NimiSharedLocalAgentAIConfigSnapshot;
}

// @nimi-authority: definition.nimi.platform.app-ecosystem.agent-configuration-operation-family
function parseSharedAgentAIConfigOverwrite(value: unknown, command: string): NimiSharedLocalAgentAIConfigOverwriteResult {
  const result = parseSafeProjection(value, command);
  const revision = parseRevision(result.revision, command);
  const config = result.config === null ? null : parseSharedAgentAIConfig(result.config, command);
  const participation = parseLocalAgentParticipation(result.participation, command);
  if (result.outcome === 'committed' && config) {
    assertProjectionKeys(result, ['outcome', 'config', 'revision', 'participation'], command, 'shared AIConfig committed overwrite');
    return Object.freeze({ outcome: 'committed', config, revision, participation });
  }
  if (result.outcome === 'conflict' && result.reasonCode === 'AGENT_AI_CONFIG_REVISION_CONFLICT') {
    assertProjectionKeys(result, ['outcome', 'config', 'revision', 'participation', 'reasonCode'], command, 'shared AIConfig conflict overwrite');
    return Object.freeze({ outcome: 'conflict', config, revision, reasonCode: result.reasonCode, participation });
  }
  throw new Error(`${command}: overwrite outcome is invalid`);
}

function parseLocalAgentParticipation(value: unknown, command: string) {
  const expected = [
    ['conversation.primary', 'text.generate'],
    ['memory.embedding', 'text.embed'],
    ['conversation.input.voice', 'audio.transcribe'],
    ['conversation.output.voice', 'audio.synthesize'],
    ['conversation.realtime', 'realtime.interact'],
    ['conversation.action.image', 'image.generate'],
  ] as const;
  if (!Array.isArray(value) || value.length !== expected.length) {
    throw new Error(`${command}: LocalAgent participation is invalid`);
  }
  return Object.freeze(value.map((entry, index) => {
    const row = assertRecord(entry, `${command}: participation row is invalid`);
    assertProjectionKeys(row, ['role', 'capabilityContract'], command, `participation row ${index}`);
    const expectedRow = expected[index];
    if (!expectedRow || row.role !== expectedRow[0] || row.capabilityContract !== expectedRow[1]) {
      throw new Error(`${command}: participation row ${index} is invalid`);
    }
    return Object.freeze({ role: expectedRow[0], capabilityContract: expectedRow[1] });
  }));
}

function canonicalAIConfigCapabilities(
  capabilities: readonly NimiLocalAppAIConfigIntentInput[],
  command: string,
): JsonObject[] {
  if (!Array.isArray(capabilities)) throw invalidInput(command, 'capabilities must be an array');
  try {
    return capabilities.map((intent, index) => {
      rejectAIConfigAuthorityFields(intent, command);
      assertAllowedInputKeys(
        intent,
        ['capabilityContract', 'requiredFeatures', 'defaults', 'route'],
        ['capabilityContract', 'requiredFeatures', 'route'],
        command,
      );
      if (!Array.isArray(intent.requiredFeatures)
        || intent.requiredFeatures.some((feature: unknown) => typeof feature !== 'string'
          || !feature.trim()
          || feature.trim() !== feature)) {
        throw invalidInput(command, `capabilities[${index}].requiredFeatures is invalid`);
      }
      const route = assertRecord(intent.route, `${command}: capabilities[${index}].route is invalid`);
      const output: JsonObject = {
        capabilityContract: requiredText(
          intent.capabilityContract,
          `capabilities[${index}].capabilityContract`,
          command,
          MAX_IDENTIFIER_LENGTH,
        ),
        requiredFeatures: [...intent.requiredFeatures],
        route: canonicalAIConfigRoute(route, index, command),
      };
      if (intent.defaults !== undefined) {
        output.defaults = canonicalAIConfigJsonValue(intent.defaults, command);
      }
      return output;
    });
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    throw invalidInput(command, 'capabilities are invalid');
  }
}

function canonicalAIConfigRoute(route: JsonObject, index: number, command: string): JsonObject {
  if (route.oneofKind === 'local') {
    assertProjectionKeys(route, ['oneofKind', 'local'], command, `capabilities[${index}].route`);
    const local = assertRecord(route.local, `${command}: capabilities[${index}].route.local is invalid`);
    assertProjectionKeys(local, [], command, `capabilities[${index}].route.local`);
    return {
      oneofKind: 'local',
      local: {},
    };
  }
  if (route.oneofKind === 'external') {
    assertProjectionKeys(route, ['oneofKind', 'external'], command, `capabilities[${index}].route`);
    const external = assertRecord(route.external, `${command}: capabilities[${index}].route.external is invalid`);
    assertProjectionKeys(external, ['executorRef', 'targetRef'], command, `capabilities[${index}].route.external`);
    return {
      oneofKind: 'external',
      external: {
        executorRef: requiredText(external.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH),
        targetRef: requiredText(external.targetRef, 'targetRef', command, MAX_IDENTIFIER_LENGTH),
      },
    };
  }
  if (route.oneofKind !== 'cloud') {
    throw invalidInput(command, `capabilities[${index}].route is invalid`);
  }
  assertProjectionKeys(route, ['oneofKind', 'cloud'], command, `capabilities[${index}].route`);
  const cloud = assertRecord(route.cloud, `${command}: capabilities[${index}].route.cloud is invalid`);
  assertAllowedInputKeys(
    cloud,
    ['connectorRef', 'implementation', 'providerModelTarget'],
    ['connectorRef', 'implementation'],
    command,
  );
  const implementation = assertRecord(
    cloud.implementation,
    `${command}: capabilities[${index}].route.cloud.implementation is invalid`,
  );
  assertProjectionKeys(
    implementation,
    ['implementationId', 'driverId', 'driverDialect'],
    command,
    `capabilities[${index}].route.cloud.implementation`,
  );
  const canonicalCloud: JsonObject = {
    connectorRef: requiredText(cloud.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH),
    implementation: {
      implementationId: requiredText(implementation.implementationId, 'implementationId', command, MAX_IDENTIFIER_LENGTH),
      driverId: requiredText(implementation.driverId, 'driverId', command, MAX_IDENTIFIER_LENGTH),
      driverDialect: requiredText(implementation.driverDialect, 'driverDialect', command, MAX_IDENTIFIER_LENGTH),
    },
  };
  if (cloud.providerModelTarget !== undefined) {
    canonicalCloud.providerModelTarget = canonicalAIConfigJsonValue(cloud.providerModelTarget, command);
  }
  return { oneofKind: 'cloud', cloud: canonicalCloud };
}

function canonicalAIConfigJsonValue(value: unknown, command: string): JsonValue {
  const canonical = cloneAIConfigJsonValue(value, command);
  rejectAIConfigAuthorityFields(canonical, command);
  return canonical;
}

function cloneAIConfigJsonValue(
  value: unknown,
  command: string,
  depth = 0,
  nodes = { value: 0 },
): JsonValue {
  nodes.value += 1;
  if (depth > 32 || nodes.value > 100_000) throw invalidInput(command, 'AIConfig value exceeds structural bounds');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    return value.map((entry) => cloneAIConfigJsonValue(entry, command, depth + 1, nodes));
  }
  if (!value || typeof value !== 'object') throw invalidInput(command, 'AIConfig value is not JSON-compatible');
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== 'string')) throw invalidInput(command, 'AIConfig value has symbol fields');
  const output: JsonObject = {};
  for (const key of keys as string[]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw invalidInput(command, 'AIConfig value has non-data fields');
    }
    output[key] = cloneAIConfigJsonValue(descriptor.value, command, depth + 1, nodes);
  }
  return output;
}

function rejectAIConfigAuthorityFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectAIConfigAuthorityFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AI_CONFIG_INPUT_KEYS.has(normalizeFieldName(key))) {
      throw invalidInput(command, `AIConfig authority field ${key} is forbidden`);
    }
    rejectAIConfigAuthorityFields(entry, command);
  }
}

function rejectPortableAppAIConfigFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectPortableAppAIConfigFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: portable App AIConfig field ${key} is forbidden`);
    }
    rejectPortableAppAIConfigFields(entry, command);
  }
}

function validateProjectionValue(value: JsonValue, command: string): void {
  if (value === undefined) throw new Error(`${command}: result cannot contain undefined`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateProjectionValue(entry, command);
    return;
  }
  if (!value || typeof value !== 'object') throw new Error(`${command}: result is not JSON-compatible`);
  // Exact byte views are opaque leaves checked at their field; other binary
  // views are never carrier data.
  if (ArrayBuffer.isView(value)) {
    if (isNimiLocalAppByteView(value)) return;
    throw new Error(`${command}: result is not JSON-compatible`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'speechAlignment') {
      validateNimiLocalAppSpeechAlignment(entry);
      continue;
    }
    if (FORBIDDEN_PROJECTION_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: protected field ${key} is forbidden`);
    }
    validateProjectionValue(entry, command);
  }
}

function assertProjectionKeys(
  record: JsonObject,
  keys: readonly string[],
  command: string,
  label: string,
): void {
  if (JSON.stringify(Object.keys(record).sort()) !== JSON.stringify([...keys].sort())) {
    throw new Error(`${command}: ${label} fields are invalid`);
  }
}

function nonNegativeInteger(value: unknown, command: string, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${command}: ${field} is invalid`);
  }
  return value;
}

function boundedFiniteNumber(
  value: unknown,
  field: string,
  command: string,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

function boundedSafeInteger(
  value: unknown,
  field: string,
  command: string,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

function normalizeFieldName(value: string): string {
  return value.replace(/[^a-z0-9]/giu, '').toLowerCase();
}

function identifiers<T extends object>(
  input: T,
  keys: readonly (keyof T & string)[],
  command: string,
  exactKeys: readonly (keyof T & string)[] = keys,
): JsonObject {
  assertExactInput(input, exactKeys, command);
  return Object.fromEntries(keys.map((key) => [
    key,
    requiredText(input[key], key, command, MAX_IDENTIFIER_LENGTH),
  ]));
}

function decimalRevision(
  value: unknown,
  field: string,
  command: string,
  allowZero: boolean,
): string {
  if (typeof value !== 'string'
    || !/^(?:0|[1-9][0-9]*)$/u.test(value)
    || (!allowZero && value === '0')) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

function decimalUint64(
  value: unknown,
  field: string,
  command: string,
  allowZero: boolean,
): string {
  const normalized = decimalRevision(value, field, command, allowZero);
  if (BigInt(normalized) > 18_446_744_073_709_551_615n) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

function assertExactInput<T extends object>(input: T, keys: readonly (keyof T & string)[], command: string): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidInput(command, 'input must be an object');
  if (JSON.stringify(Object.keys(input).sort()) !== JSON.stringify([...keys].sort())) {
    throw invalidInput(command, `input fields must be exactly ${keys.join(', ')}`);
  }
}

function assertAllowedInputKeys(
  input: object,
  allowedKeys: readonly string[],
  requiredKeys: readonly string[],
  command: string,
): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidInput(command, 'input must be an object');
  const keys = Object.keys(input);
  if (keys.some((key) => !allowedKeys.includes(key))
    || requiredKeys.some((key) => !Object.hasOwn(input, key))) {
    throw invalidInput(command, `input fields must be limited to ${allowedKeys.join(', ')}`);
  }
}

function worldVisibility(value: unknown, command: string): 'private' | 'unlisted' | 'public' | 'system' {
  if (value !== 'private' && value !== 'unlisted' && value !== 'public' && value !== 'system') {
    throw invalidInput(command, 'visibility is invalid');
  }
  return value;
}

function personaWritableVisibility(value: unknown, command: string): 'private' | 'unlisted' | 'public' {
  if (value !== 'private' && value !== 'unlisted' && value !== 'public') {
    throw invalidInput(command, 'visibility is invalid');
  }
  return value;
}

function requiredText(value: unknown, field: string, command: string, maxLength: number): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || normalized.length > maxLength) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

function requiredUtf8Text(value: unknown, field: string, command: string, maxBytes: number): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || new TextEncoder().encode(normalized).byteLength > maxBytes) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

function requiredUtf8Content(value: unknown, field: string, command: string, maxBytes: number): string {
  if (typeof value !== 'string'
    || !value.trim()
    || new TextEncoder().encode(value).byteLength > maxBytes) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

function projectionUtf8Content(value: unknown, field: string, command: string, maxBytes: number, allowWhitespace = false): string {
  if (typeof value !== 'string' || (allowWhitespace ? value.length === 0 : !value.trim())
    || value.includes('\0') || new TextEncoder().encode(value).byteLength > maxBytes) {
    throw new Error(`${command}: ${field} output is invalid`);
  }
  return value;
}

function parseConversationInputParts(value: unknown, command: string): readonly JsonValue[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) {
    throw invalidInput(command, 'conversation parts are invalid');
  }
  let textSeen = false;
  let artifactSeen = false;
  return Object.freeze(value.map((part, index): JsonValue => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) {
      throw invalidInput(command, `conversation part ${index} is invalid`);
    }
    const record = part as Record<string, unknown>;
    if (record.kind === 'text') {
      assertExactInput(record, ['kind', 'text'], command);
      if (textSeen || artifactSeen || index !== 0) {
        throw invalidInput(command, `conversation text part ${index} is invalid`);
      }
      textSeen = true;
      return Object.freeze({
        kind: 'text',
        text: requiredUtf8Content(record.text, 'text', command, 64 * 1024),
      });
    }
    if (record.kind === 'artifact-ref') {
      assertExactInput(record, ['kind', 'artifactId'], command);
      if (artifactSeen) throw invalidInput(command, `conversation artifact part ${index} is invalid`);
      artifactSeen = true;
      return Object.freeze({
        kind: 'artifact-ref',
        artifactId: requiredText(record.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
      });
    }
    throw invalidInput(command, `conversation part ${index} kind is invalid`);
  }));
}

function invalidInput(command: string, reason: string): BridgeError {
  return new BridgeError(`Local-app operation input is invalid: ${reason}`, command, {
    code: 'invalid-payload',
    reasonCode: 'renderer-local-app-payload-invalid',
    actionHint: 'send_only_declared_local_app_operation_fields',
    source: 'renderer',
  });
}

// @nimi-authority: rule.nimi.platform.core-protocol.world-creator-app-operations
export function getNimiLocalAppWorldCore(worldId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreGet'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

export function replaceNimiLocalAppWorldCore(worldId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreReplace'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-core', true, command);
  payload.body = body;
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

export function listNimiLocalAppWorldCharacters(worldId: string, input: NimiLocalAppWorldCharacterListInput = {}): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterList'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  assertAllowedInputKeys(input, ['visibility', 'afterId', 'take'], [], command);
  if (input.visibility !== undefined) payload.visibility = worldVisibility(input.visibility, command);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, value => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(command + ': result must be a bounded array');
    return Object.freeze(value.map(entry => parseWorldCreatorProjection(entry, command)));
  });
}

export function getNimiLocalAppWorldCharacter(characterId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterGet'];
  const payload: JsonObject = { characterId: requiredText(characterId, 'characterId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

export function createNimiLocalAppWorldCharacter(worldId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterCreate'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-character', false, command);
  payload.body = body;
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

export function replaceNimiLocalAppWorldCharacter(characterId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterReplace'];
  const payload: JsonObject = { characterId: requiredText(characterId, 'characterId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-character', true, command);
  payload.body = body;
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

export function listNimiLocalAppWorldEntities(worldId: string, input: NimiLocalAppWorldEntityListInput = {}): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityList'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  assertAllowedInputKeys(input, ['kind', 'afterId', 'take'], [], command);
  if (input.kind !== undefined) payload.kind = requiredText(input.kind, 'kind', command, MAX_IDENTIFIER_LENGTH);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, value => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(command + ': result must be a bounded array');
    return Object.freeze(value.map(entry => parseWorldCreatorProjection(entry, command)));
  });
}

export function getNimiLocalAppWorldEntity(entityId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityGet'];
  const payload: JsonObject = { entityId: requiredText(entityId, 'entityId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

export function createNimiLocalAppWorldEntity(worldId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityCreate'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-entity', false, command);
  payload.body = body;
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

export function listNimiLocalAppWorldRelationships(worldId: string, input: NimiLocalAppWorldRelationshipListInput = {}): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldRelationshipList'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  assertAllowedInputKeys(input, ['entityId', 'sourceEntityId', 'targetEntityId', 'type', 'afterId', 'take'], [], command);
  if (input.entityId !== undefined) payload.entityId = requiredText(input.entityId, 'entityId', command, MAX_IDENTIFIER_LENGTH);
  if (input.sourceEntityId !== undefined) payload.sourceEntityId = requiredText(input.sourceEntityId, 'sourceEntityId', command, MAX_IDENTIFIER_LENGTH);
  if (input.targetEntityId !== undefined) payload.targetEntityId = requiredText(input.targetEntityId, 'targetEntityId', command, MAX_IDENTIFIER_LENGTH);
  if (input.type !== undefined) payload.type = requiredText(input.type, 'type', command, MAX_IDENTIFIER_LENGTH);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, value => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(command + ': result must be a bounded array');
    return Object.freeze(value.map(entry => parseWorldCreatorProjection(entry, command)));
  });
}

export function getNimiLocalAppWorldRelationship(relationshipId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldRelationshipGet'];
  const payload: JsonObject = { relationshipId: requiredText(relationshipId, 'relationshipId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, value => {
    return parseWorldCreatorProjection(value, command);
  });
}

function parseWorldCreatorProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, command + ': expected a Realm source record');
  validateStorageJsonValue(record, command);
  const { core, profile, ...frame } = record;
  const frameKeys = ['id', 'schemaVersion', 'contentRevision', 'contentHash', 'origin', 'createdAt', 'updatedAt',
    'creatorId', 'worldId', 'visibility', 'lorebookDeclaration', 'worldEntityRef', 'validity', 'materializationReadiness', 'sourceHash',
    'kind', 'sourceEntityId', 'targetEntityId', 'type'];
  if (Object.keys(frame).some(key => !frameKeys.includes(key))) throw new Error(command + ': invalid Realm source frame');
  validateProjectionValue(frame, command);
  const source = profile ?? core;
  if (source !== undefined) {
    const assets = assertRecord(source, command + ': source must be an object').assets;
    if (assets !== undefined) {
      const refs = assertRecord(assets, command + ': assets must be an object').externalRefs;
      if (refs !== undefined) validateProjectionValue(refs, command);
    }
  }
  return Object.freeze(record);
}

function validateWorldCreatorBody(body: JsonObject, family: string, replace: boolean, command: string): void {
  const required = family === 'world-core' ? ['core', 'origin', 'lorebookDeclaration'] : family === 'world-character' ? ['profile', 'origin', 'lorebookDeclaration', 'worldEntityRef'] : ['core', 'origin', 'kind'];
  const allowed = [...required, 'id', ...(family === 'world-entity' ? [] : ['visibility']), ...(replace ? ['baseContentHash'] : [])];
  assertAllowedInputKeys(body, allowed, [...required, ...(replace ? ['baseContentHash'] : [])], command);
  if (replace) requiredText(body.baseContentHash, 'baseContentHash', command, MAX_IDENTIFIER_LENGTH);
  validateStorageJsonValue(body, command);
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_WORLD_CORE_REQUEST_BYTES) throw invalidInput(command, 'request is too large');
}

export function getNimiLocalAppWorldCreationEligibility(): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCreationEligibilityGet'];
  return invokeChecked(command, {}, value => {
    const record = assertRecord(value, command + ': eligibility must be an object');
    assertProjectionKeys(record, ['canCreateWorld'], command, 'world creation eligibility');
    if (typeof record.canCreateWorld !== 'boolean') throw new Error(command + ': canCreateWorld must be boolean');
    return Object.freeze({canCreateWorld: record.canCreateWorld});
  });
}

function parseReferenceAudioInput(value: unknown, command: string): void {
 const row = assertRecord(value, `${command}: reference audio input is invalid`);
 assertProjectionKeys(row, ['supportsBytes', 'supportsUri', 'textMode', 'mimeTypes'], command, 'reference audio input');
 if (typeof row.supportsBytes !== 'boolean' || typeof row.supportsUri !== 'boolean' || (!row.supportsBytes && !row.supportsUri) || !['unsupported', 'optional', 'required'].includes(String(row.textMode)) || !Array.isArray(row.mimeTypes) || row.mimeTypes.length > 16 || row.mimeTypes.some(m => typeof m !== 'string' || !m || m.length > 64 || m.trim() !== m)) {
 throw new Error(`${command}: reference audio input is invalid`);
 }
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
function parseJobFacts(record: Record<string, unknown>, command: string): Pick<NimiLocalAppScenarioJob, 'submissionOutcome' | 'stopOutcome'> {
  const submission = record.submissionOutcome as NimiLocalAppScenarioJob['submissionOutcome'];
  const stop = record.stopOutcome as NimiLocalAppScenarioJob['stopOutcome'];
  if (!([undefined, 'not-dispatched', 'unknown', 'accepted', 'rejected'] as const).includes(submission)
    || !([undefined, 'not-dispatched', 'confirmed', 'unconfirmed'] as const).includes(stop)) throw new Error(`${command}: Job outcome facts are invalid`);
  if (record.status !== 'canceled' && stop !== undefined) throw new Error(`${command}: Job outcome facts are invalid`);
  if (submission !== undefined) {
    const valid = record.status === 'submitted' || record.status === 'queued' ? submission === 'not-dispatched'
      : record.status === 'running' ? submission === 'unknown' || submission === 'accepted'
      : record.status === 'completed' ? submission === 'accepted'
      : record.status === 'timeout' ? submission !== 'rejected'
      : record.status === 'canceled' ? submission === 'not-dispatched' ? stop === 'not-dispatched'
        : submission === 'unknown' ? stop === 'unconfirmed' : stop === 'confirmed' || stop === 'unconfirmed'
      : record.status === 'failed';
    if (!valid) throw new Error(`${command}: Job outcome facts are invalid`);
    if (record.reasonCode === 'ai-provider-task-canceled' && (record.status !== 'canceled' || submission !== 'accepted' || stop !== 'confirmed')) throw new Error(`${command}: Job outcome facts are invalid`);
    if (record.reasonCode === 'ai-provider-task-expired' && (record.status !== 'timeout' || submission !== 'accepted')) throw new Error(`${command}: Job outcome facts are invalid`);
  }
  return { ...(submission !== undefined ? { submissionOutcome: submission } : {}), ...(stop !== undefined ? { stopOutcome: stop } : {}) };
}

function parseJobObservationIssue(value: unknown, command: string): NonNullable<NimiLocalAppScenarioJobGetResult['observationIssue']> {
  const record = assertRecord(value, `${command}: Job observation issue is invalid`);
  assertProjectionKeys(record, ['reasonCode', 'observedAt'], command, 'Job observation issue');
  const reasonCode = optionalProjectionText(record.reasonCode, 128, command);
  if (!reasonCode) throw new Error(`${command}: Job observation reason is invalid`);
  const key = reasonCode.replace(/[^a-z0-9]+/giu, '_').replace(/^_|_$/gu, '').toUpperCase();
  const code = RuntimeReasonCode[key as keyof typeof RuntimeReasonCode];
  const observedAt = parseScenarioTimestamp(record.observedAt, command);
  if (typeof code !== 'number' || code === RuntimeReasonCode.REASON_CODE_UNSPECIFIED || !observedAt) throw new Error(`${command}: Job observation issue is invalid`);
  return Object.freeze({ reasonCode, observedAt });
}

function parseConversationState(value:unknown,command:string):JsonObject {
 const row=assertRecord(value,`${command}: invalid conversation state`);
 assertProjectionKeys(row,['freeContactEnabled','maxFollowUpTurns','pendingFollowUp','textTurnId'],command,'conversation state');
 if(typeof row.freeContactEnabled!=='boolean'||typeof row.maxFollowUpTurns!=='number'||!Number.isSafeInteger(row.maxFollowUpTurns)||row.maxFollowUpTurns<1)throw new Error(`${command}: invalid follow-up policy`);
 if(row.textTurnId!==null)parseRequiredString(row.textTurnId,'textTurnId',command);
 if(row.pendingFollowUp!==null){const task=assertRecord(row.pendingFollowUp,`${command}: invalid pending follow-up`);assertProjectionKeys(task,['taskId','revision','scheduledFor','sourceTurnId'],command,'pending follow-up');parseRequiredString(task.taskId,'taskId',command);parseRequiredString(task.sourceTurnId,'sourceTurnId',command);decimalRevision(task.revision,'revision',command,false);validateProjectionValue(task.scheduledFor as JsonValue,command);}
 return Object.freeze({...row}) as JsonObject;
}

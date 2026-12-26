import { fromRuntimeLayout, parseNimiDocumentLayout, parseNimiDocumentOcr, toRuntimeLayout, toRuntimeOcr, type NimiDocumentLayout, type NimiDocumentOcr } from './local-app-document-pages.js';
import { validateNimiLocalAppHandLandmarks, type NimiLocalAppHandLandmarks } from './local-app-hand-landmarks.js';
import { parseNimiAppRerankSpec, parseNimiAppRerankOutput, type NimiAppRerankSpec, type NimiAppRerankOutput } from './local-app-rerank.js';
import { validateNimiLocalAppVoiceConvertSpec, validateNimiLocalAppVoiceConversion, runtimeVoiceConvertSpec, localVoiceConvertSpec, localVoiceConversion, runtimeVoiceConversion, type NimiLocalAppVoiceConvertSpec, type NimiLocalAppVoiceConversion } from './local-app-voice-convert.js';
import { validateNimiLocalAppMusicTranscribeSpec, validateNimiLocalAppMusicTranscription, runtimeMusicTranscribeSpec, localMusicTranscribeSpec, localMusicTranscription, runtimeMusicTranscription, type NimiLocalAppMusicTranscribeSpec, type NimiLocalAppMusicTranscription } from './local-app-music-transcription.js';
import { validateNimiLocalAppMusicGenerateSpec, validateNimiLocalAppMusicGeneration, runtimeMusicGenerateSpec, localMusicGenerateSpec, localMusicGeneration, runtimeMusicGeneration, type NimiLocalAppMusicGenerateSpec, type NimiLocalAppMusicGeneration } from './local-app-music.js';
import { validateNimiLocalAppTextAnnotationResult, type NimiLocalAppTextAnnotationResult } from './local-app-text-annotation.js';
import { localTranscriptionFromRuntime, validateNimiLocalAppSpeechTranscript, type NimiLocalAppSpeechTranscript } from './local-app-transcription.js';
import { validateNimiLocalAppSpeakerEmbedding, type NimiLocalAppSpeakerEmbedding } from './local-app-speaker-embedding.js';
import { validateNimiLocalAppAudioSeparation, localAudioSeparation, runtimeAudioSeparation, type NimiLocalAppAudioSeparation } from './local-app-audio-separation.js';
import {
  prepareNimiLocalAppTextDecideSpec, validateNimiLocalAppTextDecideOutput, runtimeTextDecideSpec, localTextDecideOutputFromRuntime,
  type NimiLocalAppTextDecideSpec, type NimiLocalAppTextDecideShellSpec, type NimiLocalAppTextDecideOutput,
} from './local-app-text-decision.js';
import { ReasonCode, createNimiError, validateNimiExecutionDiagnostic, type NimiExecutionDiagnostic } from '../../types/index.js';
import { withTextStreamCleanupFailure } from '../text-stream-cleanup.js';
import { isLocalOutcomeUnknownError, isOutcomeUncertainError, projectImmediateExecutionFailure } from '../../runtime/immediate-execution-outcome.js';
import { projectRuntimeExecutionDiagnostic, toRuntimeExecutionDiagnostic } from '../../runtime/execution-diagnostic.js';
import {
  mergeSlotSelection,
  NIMI_AI_CONFIG_SLOT_ID_PATTERN,
  toRuntimeAppAIConfigSelection,
  toRuntimeRoutePolicyConstraint,
  validateAppAIConfigSelection,
  validateRoutePolicyConstraint,
  type NimiAppAIConfigSelection,
  type NimiRoutePolicyConstraint,
} from '../ai/capability-configuration.js';
import {
  fromRuntimeMediaInputItem,
  toRuntimeMediaInputItem,
  validateMediaInputItem,
  isNimiImageBackground,
  type NimiImageBackground,
  type NimiMediaInputItem,
} from '../ai/capability-profile.js';
import { NormalMapConvention, TextEmbedPurpose, type LocalAppTextTurnSpec } from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import type { NimiLocalAppAssetBody } from './local-app-runtime-platform-assets.js';
import type { UploadLocalAppArtifactStreamRequest, UploadLocalAppArtifactStreamResponse } from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import { transformOperations } from './visual-session.js';
import { RoutePolicyConstraint } from '../../core-generated/runtime-protobuf/runtime/v1/common.js';
import type { NimiUsage } from '../contracts/index.js';
import { copyNimiLocalAppBytes, exactNimiLocalAppBytes, isNimiLocalAppByteView } from './local-app-bytes.js';
import {
  CanonicalChannelMode,
  ChatContentPartType,
  ExecutionMode,
  FaceSwapNoFacePolicy,
  FinishReason,
  ImageControlType,
  MediaInputRole,
  MediaKind,
  MusicScoreFormat,
  ResponseFormatKind,
  ToolChoiceMode,
  ReasonCode as RuntimeReasonCode,
  RoutePolicy,
  ScenarioJobEventType,
  ScenarioJobStatus,
  ScenarioJobSubmissionOutcome,
  ScenarioJobStopOutcome,
  ScenarioType,
  SpeechTimingMode,
  SpeechTranscriptStatus,
  SpeechDiarizationStatus,
  VideoMode,
  VoiceAssetStatus,
  VoiceCreationSource,
  VoiceReferenceKind,
  VisionLocateGeometry,
  WorldImageProjection,
  type CancelLocalAppScenarioJobRequest,
  type ChatContentPart,
  type CancelLocalAppScenarioJobResponse,
  type ExecuteLocalAppScenarioRequest,
  type ExecuteLocalAppScenarioResponse,
  type GetLocalAppScenarioJobRequest,
  type GetLocalAppScenarioJobResponse,
  type GetScenarioArtifactsResponse,
  type DeleteLocalAppVoiceAssetRequest,
  type DeleteLocalAppVoiceAssetResponse,
  type ListLocalAppVoiceAssetsRequest,
  type ListLocalAppVoiceAssetsResponse,
  type LocalAppVoiceAsset,
  type LocalAppScenarioJob,
  type LocalAppScenarioJobEvent,
  type MediaInputItem,
  type ReadLocalAppArtifactRequest,
  type ReadLocalAppArtifactResponse,
  type RuntimeTypedCallOptions,
  type ScenarioArtifact,
  type ScenarioJob,
  type ScenarioJobEvent,
  type ScenarioOutput,
  type ScenarioSpec,
  type SubmitScenarioJobRequest,
  type StreamLocalAppTextTurnEvent,
  type StreamLocalAppTextTurnRequest,
  type SubmitLocalAppScenarioJobRequest,
  type SubmitLocalAppScenarioJobResponse,
  type SubscribeLocalAppScenarioJobEventsRequest,
  type UploadLocalAppArtifactRequest,
  type UploadLocalAppArtifactResponse,
  type VoiceReference,
} from '../../core-generated/runtime-typed-client.js';
import type { Timestamp } from '../../core-generated/runtime-protobuf/google/protobuf/timestamp.js';
import { toRuntimeMessages, toRuntimeTools, toRuntimeStruct, toNimiToolCall, toNimiTextOutputItems } from '../ai/runtime-model-text-projection.js';
import { toRuntimeReasoningConfig } from '../ai/reasoning.js';
import {
  localAppCallTimeoutMs, validateLocalAppTextInput, validateLocalAppTextSpecInput, projectLocalAppToolCall, projectLocalAppTextItems, projectLocalAppContinuity,
  modelTextOutputToLocalApp, localAppTextOutputToModel,
  type NimiLocalAppTextOutputItem, type NimiLocalAppToolCall, type NimiLocalAppReasoningContinuityCarrier,
  type NimiLocalAppTextPart, type NimiLocalAppTextTurnSpecInput,
} from './local-app-text.js';
import { validateNimiLocalAppTextDecideShellSpec } from './local-app-text-decision.js';
import type {
  NimiProtectedLocalGetScenarioJobResponse,
  NimiProtectedLocalScenarioJobClient,
  NimiProtectedLocalVoiceAsset,
} from '../../runtime/scenario-jobs.js';
import {
  asRecord,
  assertExactKeys,
  assertExactProjectionKeys,
  assertNoAuthorityMaterial,
  assertSafeProjection,
  projectLocalAppSpeechAlignment,
  localAppError,
  localAppProjectionError,
  projectionText,
  requireText,
} from './local-app-runtime-platform-validation.js';
import {
  projectVisionLocateResult, localVisionLocateFromRuntime, runtimeVisionLocateFromLocal, localLocateGeometry,
  projectLocalExecutionInterruption, projectLocalTextTurnInterruption,
  localInterruptionFromRuntime, localTextTurnInterruptionFromRuntime, runtimeInterruptionFromLocal,
  type NimiLocalAppExecutionInterruption, type NimiLocalAppVisionLocateResult,
} from './local-app-runtime-platform-vision.js';
export type { NimiLocalAppExecutionInterruption, NimiLocalAppVisionLocateResult, NimiLocalAppVisionLocation } from './local-app-runtime-platform-vision.js';
import type {
  NimiLocalAppTextTurnInput,
} from './local-app-runtime-platform.js';

export type NimiLocalAppImageGenerateSpec = {
  readonly type: 'image-generate';
  readonly prompt: string;
  readonly negativePrompt: string;
  readonly n?: number;
  readonly size: string;
  readonly aspectRatio: string;
  readonly quality: string;
  readonly style: string;
  readonly seed?: number;
  readonly inputs?: readonly NimiMediaInputItem[];
  readonly strength?: number;
  readonly complexity?: '' | 'low' | 'medium' | 'high';
  readonly background?: '' | NimiImageBackground;
  readonly outputFormat?: '' | 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
  readonly frameCount?: number;
  readonly frameDurationMs?: number;
};

export type NimiLocalAppScenarioExecuteSpec =
  | (NimiLocalAppTextTurnSpecInput & { readonly type: 'text-generate' })
  | NimiAppRerankSpec
  | ({
      readonly type: 'text-embed';
      readonly dimensions?: number;
      readonly purpose?: 'retrieval-document' | 'retrieval-query';
    } & (
      | { readonly inputs: readonly string[]; readonly imageArtifactIds?: never }
      | { readonly inputs?: never; readonly imageArtifactIds: readonly string[] }
    ))
  | NimiLocalAppTextDecideSpec;

/**
 * Carrier form passed to a host shell. It differs from the public spec only for
 * text-decide, whose JSON content travels as the SDK's JSON.stringify text.
 */
export type NimiLocalAppScenarioExecuteShellSpec =
  | Exclude<NimiLocalAppScenarioExecuteSpec, NimiLocalAppTextDecideSpec>
  | NimiLocalAppTextDecideShellSpec;

/** Per-call control for every synchronous Scenario execute variant. */
export type NimiLocalAppScenarioExecuteOptions = {
  readonly signal?: AbortSignal;
  /** Integer deadline in ms. 1–120000, or up to 300000 for text-generate with function tools. */
  readonly timeoutMs?: number;
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
};

export type NimiLocalAppScenarioJobSpec =
  | { readonly type: 'video-portrait-animate'; readonly inputs: readonly NimiMediaInputItem[]; readonly text?: string; readonly resolution?: string; readonly timeline?: readonly {readonly startMs: number; readonly endMs: number; readonly instruction: string}[] }
  | { readonly type: 'video-transform'; readonly transformKind: keyof typeof transformOperations; readonly inputs: readonly NimiMediaInputItem[]; readonly instruction?: string; readonly text?: string; readonly voiceRef?: { readonly type: 'preset'; readonly id: string } }
  | NimiLocalAppImageGenerateSpec
  | { readonly type: 'image-face-swap'; readonly referenceImageArtifactId: string; readonly targetImageArtifactId: string }
  | { readonly type: 'image-upscale' | 'video-upscale'; readonly inputs: readonly NimiMediaInputItem[]; readonly scale: 2 | 4; readonly seed?: number; readonly targetResolution?: never }
  | { readonly type: 'video-upscale'; readonly inputs: readonly NimiMediaInputItem[]; readonly targetResolution: string; readonly scale?: never; readonly seed?: never }
  | { readonly type: 'video-face-swap'; readonly referenceImageArtifactId: string; readonly targetVideoArtifactId: string; readonly noFacePolicy: 'fail' | 'preserve-frame' }
  | { readonly type: 'document-layout'; readonly imageArtifactId: string }
  | { readonly type: 'document-ocr'; readonly imageArtifactId: string; readonly languages: readonly string[] }
  | { readonly type: 'vision-hand-landmarks'; readonly imageArtifactId: string }
  | { readonly type: 'vision-head-reconstruct'; readonly inputs: readonly NimiMediaInputItem[] }
  | { readonly type: 'vision-face-track'; readonly inputs: readonly NimiMediaInputItem[] }
  | { readonly type: 'image-normal-map'; readonly imageArtifactId: string; readonly convention?: 'opengl' | 'directx'; readonly strength?: number }
  | { readonly type: 'vision-locate'; readonly imageArtifactId: string; readonly query: string; readonly geometry: 'box' | 'point' }
  | { readonly type: 'sound-effect-generate'; readonly prompt: string; readonly durationSeconds?: number; readonly loop?: boolean; readonly promptInfluence?: number; readonly timingCues?: readonly {readonly startSeconds: number; readonly endSeconds: number; readonly prompt: string}[] }
  | { readonly type: 'world-generate'; readonly prompt?: string; readonly displayName: string; readonly image?: { readonly artifactId: string; readonly projection: 'ordinary' | 'equirectangular-360' } }
  | {
      readonly type: 'video-generate';
      readonly prompt: string;
      readonly negativePrompt: string;
      readonly mode: 't2v' | 'i2v-first-frame' | 'i2v-first-last' | 'i2v-reference';
      readonly inputs: readonly NimiMediaInputItem[];
      readonly options: {
        readonly resolution: string;
        readonly ratio: string;
        readonly durationSeconds?: number;
        readonly frames?: number;
        readonly fps?: number;
        readonly seed?: number;
        readonly cameraFixed?: boolean;
        readonly watermark?: boolean;
        readonly generateAudio?: boolean;
        readonly draft?: boolean;
        readonly returnLastFrame?: boolean;
      };
    }
  | {
      readonly type: 'speech-synthesize';
      readonly inputs?: readonly NimiMediaInputItem[];
      readonly text: string;
      readonly language: string;
      readonly audioFormat: string;
      readonly sampleRateHz?: number;
      readonly speed?: number;
      readonly pitch?: number;
      readonly volume?: number;
      readonly emotion: string;
      readonly voiceRef: { readonly type: 'preset' | 'voice-asset'; readonly id: string } | null;
      readonly timingMode: 'none' | 'word' | 'char';
      readonly voiceRenderHints: {
        readonly stability: number;
        readonly similarityBoost: number;
        readonly style: number;
        readonly useSpeakerBoost: boolean;
        readonly speed: number;
      } | null;
    }
  | {
      readonly type: 'speech-transcribe';
      readonly mimeType: string;
      readonly language: string;
      readonly timestamps?: boolean;
      readonly diarization?: boolean;
      readonly speakerCount?: number;
      readonly prompt: string;
      readonly responseFormat: string;
      readonly inputs: readonly NimiMediaInputItem[];
    }
  | {
      readonly type: 'text-annotate'; readonly language: string; readonly texts: readonly string[];
    }
  | {
      readonly type: 'audio-speaker-embed';
      readonly mimeType: string;
      readonly inputs: readonly NimiMediaInputItem[];
    }
  | {
      readonly type: 'audio-separate';
      readonly mimeType: string;
      readonly inputs: readonly NimiMediaInputItem[];
      readonly includeInstrumentParts?: boolean;
    }
  | {
      readonly type: 'voice-create';
      readonly creationSource: 'reference-audio';
      readonly inputs: readonly NimiMediaInputItem[];
      readonly languageHints: readonly string[];
      readonly preferredName: string;
      readonly text: string;
    }
  | {
      readonly type: 'voice-create';
      readonly creationSource: 'text-description';
      readonly instructionText: string;
      readonly previewText: string;
      readonly language: string;
      readonly preferredName: string;
    }
  | NimiLocalAppMusicGenerateSpec
  | NimiLocalAppMusicTranscribeSpec
  | NimiLocalAppVoiceConvertSpec;

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
export type NimiLocalAppScenarioJobSubmitOptions = {
  readonly clientSubmissionId?: string;
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
};

export type NimiLocalAppScenarioTimestamp = {
  readonly seconds: string;
  readonly nanos: number;
};

export type NimiLocalAppScenarioArtifact = {
  readonly artifactRole?: 'primary' | 'preview';
  readonly artifactId: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly seed?: number;
  readonly frameCount?: number;
  readonly speechAlignment?: {
    readonly unit: 'word' | 'char';
    readonly tokens: readonly { readonly token: string; readonly startMs: number; readonly endMs: number }[];
  };
};

export type NimiLocalAppFaceTrackSummary = {
  readonly frameCount: number;
  readonly trackedCount: number;
  readonly durationMs: number;
};

export type NimiLocalAppVideoFaceSwapSummary = {
  readonly totalFrames: number;
  readonly transformedFrames: number;
  readonly preservedFrames: number;
  readonly durationUs: number;
  readonly frameRate: 24 | 25 | 30;
  readonly audioPreserved: boolean;
};

export type NimiLocalAppScenarioJob = {
  readonly submissionOutcome?: 'not-dispatched' | 'unknown' | 'accepted' | 'rejected';
  readonly stopOutcome?: 'not-dispatched' | 'confirmed' | 'unconfirmed';
  readonly musicGeneration?: NimiLocalAppMusicGeneration;
  readonly musicTranscription?: NimiLocalAppMusicTranscription;
  readonly voiceConversion?: NimiLocalAppVoiceConversion;
	readonly recoveryExpiresAt?: NimiLocalAppScenarioTimestamp;
  readonly videoFaceSwapSummary?: NimiLocalAppVideoFaceSwapSummary;
  readonly faceTrackSummary?: NimiLocalAppFaceTrackSummary;
  readonly jobId: string;
  readonly scenarioType: 'image-generate' | 'image-upscale' | 'video-upscale' | 'image-face-swap' | 'video-face-swap' | 'document-layout' | 'document-ocr' | 'vision-hand-landmarks' | 'vision-head-reconstruct' | 'vision-face-track' | 'image-normal-map' | 'vision-locate' | 'video-generate' | 'video-portrait-animate' | 'video-transform' | 'speech-synthesize' | 'speech-transcribe' | 'text-annotate' | 'audio-speaker-embed' | 'audio-separate' | 'voice-create' | 'music-generate' | 'music-transcribe' | 'audio-voice-convert' | 'sound-effect-generate' | 'world-generate';
  readonly status: 'submitted' | 'queued' | 'running' | 'completed' | 'failed' | 'canceled' | 'timeout';
  readonly progressPercent: number;
  readonly progressCurrentStep: number;
  readonly progressTotalSteps: number;
  readonly reasonCode: string;
  readonly reasonDetail: string;
  readonly artifacts: readonly NimiLocalAppScenarioArtifact[];
  readonly traceId: string;
  readonly createdAt: NimiLocalAppScenarioTimestamp | null;
  readonly updatedAt: NimiLocalAppScenarioTimestamp | null;
  readonly transcription?: NimiLocalAppSpeechTranscript;
  readonly textAnnotation?: NimiLocalAppTextAnnotationResult;
  readonly audioSeparation?: NimiLocalAppAudioSeparation;
  readonly handLandmarks?: NimiLocalAppHandLandmarks;
  readonly speakerEmbedding?: NimiLocalAppSpeakerEmbedding;
  readonly interruption?: NimiLocalAppExecutionInterruption;
  readonly diagnostic?: NimiExecutionDiagnostic;
};

export type NimiLocalAppVoiceAsset = {
  readonly voiceAssetId: string;
  readonly creationSource: 'reference-audio' | 'text-description';
  readonly status: 'active' | 'expired' | 'deleted' | 'failed';
  readonly createdAt: NimiLocalAppScenarioTimestamp | null;
  readonly updatedAt: NimiLocalAppScenarioTimestamp | null;
  readonly expiresAt: NimiLocalAppScenarioTimestamp | null;
};

export type NimiLocalAppTextDecideResult = {
  readonly output: NimiLocalAppTextDecideOutput;
  readonly traceId: string;
};

export type NimiLocalAppScenarioExecuteResult =
  | { readonly output: { readonly type: 'text-generate'; readonly items: readonly NimiLocalAppTextOutputItem[]; readonly finishReason: 'stop' | 'length' | 'tool-calls' | 'content-filter'; readonly usage?: NimiUsage }; readonly traceId: string }
  | { readonly output: NimiAppRerankOutput; readonly traceId: string }
  | { readonly output: { readonly type: 'text-embed'; readonly vectors: readonly (readonly number[])[]; readonly spaceId: string; readonly usage?: NimiUsage }; readonly traceId: string }
  | NimiLocalAppTextDecideResult;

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

export type NimiLocalAppArtifactStreamInput = {
  readonly body: NimiLocalAppAssetBody | ReadableStream<Uint8Array>;
  readonly mimeType: Exclude<NimiLocalAppArtifactUploadMime, 'text/vnd.abc'>;
  readonly signal?: AbortSignal;
};

const artifactUploadMimes = [
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'audio/wav', 'audio/mpeg', 'audio/flac', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/webm', 'audio/midi',
  'video/mp4', 'video/webm', 'video/quicktime', 'application/pdf', 'text/vnd.abc',
] as const;
export type NimiLocalAppArtifactUploadMime = typeof artifactUploadMimes[number];
export type NimiLocalAppAudioInfo = {
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly frameCount: number;
  readonly durationMs: number;
};
export type NimiLocalAppCanonicalAudioPreparation = {
  readonly profile: 'canonical-pcm-v1';
  readonly targetSampleRateHz?: number;
  readonly channelMode?: 'PRESERVE' | 'MONO_TO_STEREO' | 'STEREO_TO_MONO';
};
export type NimiLocalAppArtifactUploadSource =
  | { readonly kind: 'app-asset'; readonly relativePath: string }
  | { readonly kind: 'artifact'; readonly artifactId: string };
export type NimiLocalAppArtifactUploadInput = {
  readonly mimeType: NimiLocalAppArtifactUploadMime;
} & (
  | { readonly mimeType: 'text/vnd.abc'; readonly bytes: Uint8Array; readonly source?: never; readonly audioPreparation?: never }
  | { readonly source: Extract<NimiLocalAppArtifactUploadSource, { kind: 'app-asset' }>; readonly bytes?: never; readonly audioPreparation?: NimiLocalAppCanonicalAudioPreparation }
  | { readonly source: Extract<NimiLocalAppArtifactUploadSource, { kind: 'artifact' }>; readonly bytes?: never; readonly audioPreparation: NimiLocalAppCanonicalAudioPreparation }
);
export type NimiLocalAppArtifactUploadShellInput = NimiLocalAppArtifactUploadInput;
export type NimiLocalAppArtifactUploadResult = {
  readonly artifactId: string;
  readonly sizeBytes: number;
  readonly mimeType: NimiLocalAppArtifactUploadMime;
  readonly audioInfo?: NimiLocalAppAudioInfo;
  readonly expiresAt?: NimiLocalAppScenarioTimestamp;
};

export type NimiLocalAppTextTurnEvent =
  | { readonly type: 'reasoning-summary'; readonly sequence: string; readonly traceId: string; readonly itemIndex: number; readonly text: string; readonly itemCompleted: boolean }
  | { readonly type: 'reasoning-continuity'; readonly sequence: string; readonly traceId: string; readonly itemIndex: number; readonly carrier: NimiLocalAppReasoningContinuityCarrier }
  | { readonly type: 'delta'; readonly sequence: string; readonly traceId: string; readonly text: string; readonly itemIndex: number }
  | { readonly type: 'tool-call'; readonly sequence: string; readonly traceId: string; readonly itemIndex: number; readonly toolCall: NimiLocalAppToolCall }
  | { readonly type: 'completed'; readonly configuration?: { readonly slotId: string; readonly revision: string; readonly localLoadoutRef?: string; readonly localLoadoutRevision?: string }; readonly sequence: string; readonly traceId: string; readonly finishReason: 'stop' | 'length' | 'tool-calls' | 'content-filter'; readonly usage?: NimiUsage }
  | { readonly type: 'failed'; readonly sequence: string; readonly traceId: string; readonly reasonCode: string; readonly actionHint: string; readonly interruption?: NimiLocalAppExecutionInterruption; readonly diagnostic?: NimiExecutionDiagnostic };

export type NimiLocalAppScenarioJobEvent = {
  readonly eventType: 'submitted' | 'queued' | 'running' | 'completed' | 'failed' | 'canceled' | 'timeout';
  readonly sequence: string;
  readonly traceId: string;
  readonly timestamp: NimiLocalAppScenarioTimestamp | null;
  readonly job: NimiLocalAppScenarioJob;
};

export type NimiLocalAppSubscription<T> = AsyncIterable<T> & {
  readonly cancel: () => Promise<void>;
};

export type NimiLocalAppShellStream<T> = {
  readonly events: AsyncIterable<T>;
  readonly cancel: () => Promise<void>;
};

export type NimiLocalAppAIConsumptionShell = {
  readonly text: {
    readonly streamTurn: (input: NimiLocalAppTextTurnInput) => Promise<NimiLocalAppShellStream<unknown>>;
  };
  readonly scenario: {
    readonly execute: (
      spec: NimiLocalAppScenarioExecuteShellSpec,
      options?: NimiLocalAppScenarioExecuteOptions,
    ) => Promise<unknown>;
  };
  readonly scenarioJobs: {
    readonly submit: (
      spec: NimiLocalAppScenarioJobSpec,
      options?: NimiLocalAppScenarioJobSubmitOptions,
    ) => Promise<unknown>;
    readonly get: (jobId: string, clientSubmissionId?: string) => Promise<unknown>;
    readonly subscribe: (jobId: string) => Promise<NimiLocalAppShellStream<unknown>>;
    readonly cancel: (jobId: string, reason?: string) => Promise<unknown>;
  };
  readonly artifacts: {
    readonly read: (artifactId: string) => Promise<unknown>;
    readonly upload: (input: NimiLocalAppArtifactUploadShellInput) => Promise<unknown>;
    readonly uploadStream: (mimeType: NimiLocalAppArtifactStreamInput['mimeType'], chunks: AsyncIterable<Uint8Array>, signal?: AbortSignal) => Promise<unknown>;
  };
  readonly voiceAssets: NimiLocalAppVoiceAssetsShell;
};

export type NimiLocalAppVoiceAssetsListInput = {
  readonly pageSize?: number;
  readonly pageToken?: string;
};

export type NimiLocalAppVoiceAssetsListResult = {
  readonly assets: readonly NimiLocalAppVoiceAsset[];
  readonly nextPageToken: string;
};

export type NimiLocalAppVoiceAssetsShell = {
  readonly delete: (voiceAssetId: string) => Promise<unknown>;
  readonly list: (input?: NimiLocalAppVoiceAssetsListInput) => Promise<unknown>;
};

export type NimiLocalAppVoiceAssetsClient = {
  readonly delete: (voiceAssetId: string) => Promise<{ readonly deleted: true }>;
  readonly list: (input?: NimiLocalAppVoiceAssetsListInput) => Promise<NimiLocalAppVoiceAssetsListResult>;
};

export type NimiLocalAppVoiceAssetsRuntime = {
  readonly deleteLocalAppVoiceAsset: (request: DeleteLocalAppVoiceAssetRequest, options?: RuntimeTypedCallOptions) => Promise<DeleteLocalAppVoiceAssetResponse>;
  readonly listLocalAppVoiceAssets: (
    request: ListLocalAppVoiceAssetsRequest,
    options?: RuntimeTypedCallOptions,
  ) => Promise<ListLocalAppVoiceAssetsResponse>;
};

export type NimiLocalAppAIConsumptionClient = {
  readonly text: {
    readonly streamTurn: (input: NimiLocalAppTextTurnInput) => Promise<NimiLocalAppSubscription<NimiLocalAppTextTurnEvent>>;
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
    readonly get: (jobId: string) => Promise<NimiLocalAppScenarioJobGetResult>;
    readonly lookupSubmission: (clientSubmissionId: string) => Promise<NimiLocalAppScenarioJobGetResult>;
    readonly subscribe: (jobId: string) => Promise<NimiLocalAppSubscription<NimiLocalAppScenarioJobEvent>>;
    readonly cancel: (jobId: string, reason?: string) => Promise<{ readonly job: NimiLocalAppScenarioJob }>;
  };
  readonly artifacts: {
    readonly read: (artifactId: string) => Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number }>;
    readonly upload: (input: NimiLocalAppArtifactUploadInput) => Promise<NimiLocalAppArtifactUploadResult>;
    readonly uploadStream: (input: NimiLocalAppArtifactStreamInput) => Promise<NimiLocalAppArtifactUploadResult>;
  };
  readonly voiceAssets: NimiLocalAppVoiceAssetsClient;
};

export type NimiLocalAppAIConsumptionRuntime = {
  readonly streamLocalAppTextTurn: (
    request: StreamLocalAppTextTurnRequest,
    options?: RuntimeTypedCallOptions,
  ) => AsyncIterable<StreamLocalAppTextTurnEvent>;
  readonly executeLocalAppScenario: (
    request: ExecuteLocalAppScenarioRequest,
    options?: RuntimeTypedCallOptions,
  ) => Promise<ExecuteLocalAppScenarioResponse>;
  readonly submitLocalAppScenarioJob: (
    request: SubmitLocalAppScenarioJobRequest,
    options?: RuntimeTypedCallOptions,
  ) => Promise<SubmitLocalAppScenarioJobResponse>;
  readonly getLocalAppScenarioJob: (
    request: GetLocalAppScenarioJobRequest,
    options?: RuntimeTypedCallOptions,
  ) => Promise<GetLocalAppScenarioJobResponse>;
  readonly subscribeLocalAppScenarioJobEvents: (
    request: SubscribeLocalAppScenarioJobEventsRequest,
    options?: RuntimeTypedCallOptions,
  ) => AsyncIterable<LocalAppScenarioJobEvent>;
  readonly cancelLocalAppScenarioJob: (
    request: CancelLocalAppScenarioJobRequest,
    options?: RuntimeTypedCallOptions,
  ) => Promise<CancelLocalAppScenarioJobResponse>;
  readonly readLocalAppArtifact: (
    request: ReadLocalAppArtifactRequest,
    options?: RuntimeTypedCallOptions,
  ) => Promise<ReadLocalAppArtifactResponse>;
  readonly uploadLocalAppArtifactStream: (request: AsyncIterable<UploadLocalAppArtifactStreamRequest>, options?: RuntimeTypedCallOptions) => Promise<UploadLocalAppArtifactStreamResponse>;
  readonly uploadLocalAppArtifact: (
    request: UploadLocalAppArtifactRequest,
    options?: RuntimeTypedCallOptions,
  ) => Promise<UploadLocalAppArtifactResponse>;
  readonly listLocalAppVoiceAssets: NimiLocalAppVoiceAssetsRuntime['listLocalAppVoiceAssets'];
  readonly deleteLocalAppVoiceAsset: NimiLocalAppVoiceAssetsRuntime['deleteLocalAppVoiceAsset'];
};

const MAX_ARTIFACT_BYTES = 32 * 1024 * 1024;
const MAX_IDENTIFIER_BYTES = 128;

// @nimi-authority: rule.nimi.sdks.feature-clients.r102
export function createNimiLocalAppAIConsumptionClient(
  shell: NimiLocalAppAIConsumptionShell,
): NimiLocalAppAIConsumptionClient {
  const voiceAssets = createNimiLocalAppVoiceAssetsClient(shell.voiceAssets);
  const client: NimiLocalAppAIConsumptionClient = {
    text: Object.freeze({
      streamTurn: async (input) => {
        const request = validateLocalAppTextInput(input);
        const stream = await openTextTurn(shell.text, request);
        let canceled = false;
        let closing: Promise<void> | undefined;
        const cancel = () => { canceled = true; return closing ??= stream.cancel(); };
        return Object.freeze({
          async *[Symbol.asyncIterator]() {
            let sequence = 0n;
            let terminal = false;
            let hasPrimary = false;
            let lastIndex = -1;
            let lastKind = '';
            let summaryOpen = false;
            let failed = false;
            let primaryFailure: unknown;
            const toolIds = new Set<string>();
            try {
              for await (const event of stream) {
                if (canceled) break;
                if (terminal || BigInt(event.sequence) !== ++sequence) localAppProjectionError('text-turn event sequence');
                if ('itemIndex' in event) {
                  if (event.itemIndex === lastIndex) {
                    if (!(event.type === 'delta' && lastKind === 'delta') && !(event.type === 'reasoning-summary' && lastKind === 'reasoning-summary' && summaryOpen)) localAppProjectionError('text-turn item sequence');
                  } else {
                    if (event.itemIndex !== lastIndex + 1 || summaryOpen) localAppProjectionError('text-turn item sequence');
                    lastIndex = event.itemIndex;
                    lastKind = event.type;
                  }
                }
                if (event.type === 'reasoning-summary') {
                  if (request.reasoning?.presentation !== 'summary') localAppProjectionError('unrequested reasoning summary');
                  summaryOpen = !event.itemCompleted;
                }
                if (event.type === 'delta') hasPrimary = true;
                if (event.type === 'tool-call') {
                  hasPrimary = true;
                  if (toolIds.has(event.toolCall.id)) localAppProjectionError('duplicate text tool call');
                  toolIds.add(event.toolCall.id);
                }
                if (event.type === 'completed' && (!hasPrimary || summaryOpen)) localAppProjectionError('missing primary text output or incomplete summary');
                terminal = event.type === 'completed' || event.type === 'failed';
                yield event;
              }
              if (!terminal && !canceled) {
                // Even a complete-looking tool call cannot prove the turn finished.
                throw projectImmediateExecutionFailure(createNimiError({
                  message: 'Local-app text stream ended without a terminal event.',
                  reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID', source: 'sdk',
                  interruption: { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' },
                }), {
                  methodId: '/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn', submitted: true,
                  observedRoute: request.routePolicy === 'local-only' ? 'local' : undefined,
                });
              }
            } catch (error) {
              failed = true;
              primaryFailure = terminal || canceled ? error : projectCallTimeout(error, request, 'StreamLocalAppTextTurn');
              throw primaryFailure;
            } finally {
              try { await cancel(); }
              catch (cleanupError) {
                if (failed) throw withTextStreamCleanupFailure(primaryFailure, cleanupError);
                throw cleanupError;
              }
            }
          },
          cancel,
        });
      },
    }),
    // @nimi-authority: rule.nimi.sdks.feature-clients.scenario-execute-call-control
    scenario: Object.freeze({
      execute: async (spec, options) => {
        const prepared = prepareScenarioExecuteSpec(spec);
        const call = validateScenarioExecuteOptions(options, prepared.shellSpec);
        if (call.signal?.aborted) throw scenarioExecuteCanceledError(call.signal.reason);
        return runScenarioExecuteCall(
          call,
          (shellOptions) => shell.scenario.execute(prepared.shellSpec, shellOptions),
          (value) => {
            const projected = projectScenarioExecute(value, prepared.decide, prepared.shellSpec.type === 'text-rerank' ? (prepared.shellSpec.documents ?? prepared.shellSpec.imageArtifactIds).length : undefined);
            if (projected.output.type !== prepared.shellSpec.type) localAppProjectionError('scenario execute output type');
            if (prepared.shellSpec.type === 'text-generate' && projected.output.type === 'text-generate'
              && prepared.shellSpec.reasoning?.presentation !== 'summary' && projected.output.items.some((item) => item.type === 'reasoning-summary')) localAppProjectionError('unrequested reasoning summary');
            if (prepared.shellSpec.type === 'text-embed') {
              const output = projected.output;
              if (output.type !== 'text-embed') localAppProjectionError('text embed output type');
              const dimensions = prepared.shellSpec.dimensions ?? output.vectors[0]?.length;
              if (output.vectors.length !== (prepared.shellSpec.inputs ?? prepared.shellSpec.imageArtifactIds).length ||
                output.vectors.some((row) => row.length !== dimensions)) {
                localAppProjectionError('text embed output contract');
              }
            }
            return projected;
          },
        );
      },
    }),
    scenarioJobs: Object.freeze({
      submit: async (spec, options = {}) => projectScenarioJobSubmit(
        await shell.scenarioJobs.submit(
          validateScenarioSpec(spec, false),
          validateScenarioJobSubmitOptions(options),
        ),
      ),
      get: async (jobId) => projectScenarioJobGet(
        await shell.scenarioJobs.get(boundedIdentifier(jobId, 'jobId')),
      ),
      lookupSubmission: async (clientSubmissionId) => projectScenarioJobGet(
        await shell.scenarioJobs.get('', validateClientSubmissionId(clientSubmissionId)),
      ),
      subscribe: async (jobId) => projectSubscription(
        await shell.scenarioJobs.subscribe(boundedIdentifier(jobId, 'jobId')),
        projectScenarioJobEvent,
      ),
      cancel: async (jobId, reason = '') => {
        if (typeof reason !== 'string' || reason.trim() !== reason || utf8Length(reason) > 512 || hasControl(reason)) {
          invalidAIInput('cancel reason is invalid');
        }
        return projectScenarioJobEnvelope(
          await shell.scenarioJobs.cancel(boundedIdentifier(jobId, 'jobId'), reason),
        );
      },
    }),
    artifacts: Object.freeze({
      read: async (artifactId) => projectArtifactRead(
        await shell.artifacts.read(boundedIdentifier(artifactId, 'artifactId')),
      ),
      uploadStream: async ({ mimeType, body, signal }) => {
        if (!isArtifactUploadMime(mimeType) || String(mimeType) === 'text/vnd.abc') invalidAIInput('Unsupported stream MIME type');
        signal?.throwIfAborted();
        try {
          return projectArtifactUpload(
            await shell.artifacts.uploadStream(mimeType, artifactChunks(body, signal), signal), undefined, mimeType,
          );
        } finally {
          signal?.throwIfAborted();
        }
      },
      upload: async (input) => {
        const prepared = prepareArtifactUploadInput(input);
        return projectArtifactUpload(
          await shell.artifacts.upload(prepared),
          prepared.bytes?.length,
          prepared.mimeType,
          prepared.audioPreparation,
        );
      },
    }),
    voiceAssets,
  };
  return Object.freeze(client);
}

// Host composition uses this adapter to project the exact Local App Runtime
// operation family through the same public client as every standard shell.
// It does not admit Runtime-private Scenario fields or caller-selected routes.
export function createNimiLocalAppAIConsumptionRuntimeClient(
  runtime: NimiLocalAppAIConsumptionRuntime,
): NimiLocalAppAIConsumptionClient {
  const voiceAssets = createNimiLocalAppVoiceAssetsRuntimeClient(runtime);
  return createNimiLocalAppAIConsumptionClient({
    text: {
      async streamTurn(input) {
        const controller = new AbortController();
        const source = runtime.streamLocalAppTextTurn(runtimeTextTurnRequest(input), {
          signal: controller.signal,
          ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs + RUNTIME_DEADLINE_GRACE_MS } : {}),
        });
        return {
          events: (async function* () {
            for await (const event of source) yield projectRuntimeTextTurnEvent(event);
          })(),
          cancel: async () => controller.abort(),
        };
      },
    },
    scenario: {
      async execute(spec, options) {
        // The deadline travels in the request so Runtime owns it; the transport
        // only bounds the call a little beyond it, so Runtime records an elapsed
        // deadline as a timeout and an abort, which cancels at once, as a cancel.
        const request = runtimeExecuteRequest(spec, options);
        const response = options && (options.signal || options.timeoutMs !== undefined)
          ? await runtime.executeLocalAppScenario(request, {
              ...(options.signal ? { signal: options.signal } : {}),
              ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs + RUNTIME_DEADLINE_GRACE_MS } : {}),
            })
          : await runtime.executeLocalAppScenario(request);
        return projectRuntimeScenarioExecuteResponse(response);
      },
    },
    scenarioJobs: {
      async submit(spec, options = {}) {
        const selection = toRuntimeAppAIConfigSelection(options.selection);
        const routePolicy = toRuntimeRoutePolicyConstraint(options.routePolicy);
        const response = await runtime.submitLocalAppScenarioJob({
          spec: runtimeLocalJobSpec(spec),
          clientSubmissionId: options.clientSubmissionId ?? '',
          ...(selection ? { selection } : {}),
          routePolicy,
        });
        return { job: projectRuntimeLocalJob(requiredRuntimeValue(response.job, 'scenario Job')) };
      },
      async get(jobId, clientSubmissionId = '') {
        const response = await runtime.getLocalAppScenarioJob({ jobId, clientSubmissionId });
        const result = response.result ?? { oneofKind: undefined };
        const voiceCreate = result.oneofKind === 'voiceCreate' ? result.voiceCreate : undefined;
        return {
          ...(result.oneofKind === 'documentLayout' ? { documentLayout: fromRuntimeLayout(result.documentLayout) } : {}),
          ...(result.oneofKind === 'documentOcr' ? { documentOcr: parseNimiDocumentOcr(result.documentOcr) } : {}),
          ...(result.oneofKind === 'visionLocate' ? { visionLocate: localVisionLocateFromRuntime(result.visionLocate) } : {}),
          ...(response.observationIssue ? { observationIssue: { reasonCode: runtimeReasonToken(response.observationIssue.reasonCode), observedAt: plainRuntimeTimestamp(response.observationIssue.observedAt) } } : {}),
          job: projectRuntimeLocalJob(requiredRuntimeValue(response.job, 'scenario Job')),
          asset: voiceCreate?.asset ? projectRuntimeLocalAppVoiceAsset(voiceCreate.asset) : null,
          voiceReference: voiceCreate?.voiceReference
            ? projectRuntimeVoiceReference(voiceCreate.voiceReference)
            : null,
        };
      },
      async subscribe(jobId) {
        const controller = new AbortController();
        const source = runtime.subscribeLocalAppScenarioJobEvents({ jobId }, {
          signal: controller.signal,
        });
        return {
          events: (async function* () {
            for await (const event of source) yield projectRuntimeLocalJobEvent(event);
          })(),
          cancel: async () => controller.abort(),
        };
      },
      async cancel(jobId, reason = '') {
        const response = await runtime.cancelLocalAppScenarioJob({ jobId, reason });
        return { job: projectRuntimeLocalJob(requiredRuntimeValue(response.job, 'scenario Job')) };
      },
    },
    artifacts: {
      async read(artifactId) {
        const response = await runtime.readLocalAppArtifact({ artifactId });
        return {
          bytes: response.bytes,
          mimeType: response.mimeType,
          sizeBytes: runtimeSafeInteger(response.sizeBytes, 'artifact size'),
        };
      },
      async uploadStream(mimeType, chunks, signal) {
        async function* frames(): AsyncGenerator<UploadLocalAppArtifactStreamRequest> {
          yield { payload: { oneofKind: 'metadata', metadata: { mimeType } } };
          let sequence = 0;
          for await (const bytes of chunks) {
            yield { payload: { oneofKind: 'chunk', chunk: { sequence: String(sequence++), bytes } } };
          }
        }
        const response = await runtime.uploadLocalAppArtifactStream(frames(), { signal });
        return { artifactId: response.artifactId, sizeBytes: runtimeSafeInteger(response.sizeBytes, 'artifact size'), mimeType: response.mimeType };
      },
      async upload(input) {
        const response = await runtime.uploadLocalAppArtifact({
          bytes: input.bytes ?? new Uint8Array(),
          mimeType: input.mimeType,
          appAssetRelativePath: input.source?.kind === 'app-asset' ? input.source.relativePath : '',
          sourceArtifactId: input.source?.kind === 'artifact' ? input.source.artifactId : '',
          audioPreparation: input.audioPreparation ? {
            targetSampleRateHz: input.audioPreparation.targetSampleRateHz ?? 0,
            channelMode: input.audioPreparation.channelMode === 'PRESERVE' ? CanonicalChannelMode.PRESERVE
              : input.audioPreparation.channelMode === 'MONO_TO_STEREO' ? CanonicalChannelMode.MONO_TO_STEREO
              : input.audioPreparation.channelMode === 'STEREO_TO_MONO' ? CanonicalChannelMode.STEREO_TO_MONO
              : CanonicalChannelMode.UNSPECIFIED,
          } : undefined,
        });
        return {
          artifactId: response.artifactId,
          sizeBytes: runtimeSafeInteger(response.sizeBytes, 'artifact size'),
          mimeType: response.mimeType,
          ...(response.expiresAt ? { expiresAt: plainRuntimeTimestamp(response.expiresAt) } : {}),
          ...(response.audioInfo ? { audioInfo: {
            sampleRateHz: response.audioInfo.sampleRateHz,
            channels: response.audioInfo.channels,
            frameCount: runtimeSafeInteger(response.audioInfo.frameCount, 'audio frames'),
            durationMs: runtimeSafeInteger(response.audioInfo.durationMs, 'audio duration'),
          } } : {}),
        };
      },
    },
    voiceAssets: {
      list: (input) => voiceAssets.list(input),
      delete: (voiceAssetId) => voiceAssets.delete(voiceAssetId),
    },
  });
}

export function createNimiLocalAppVoiceAssetsClient(
  shell: NimiLocalAppVoiceAssetsShell,
): NimiLocalAppVoiceAssetsClient {
  return createNimiLocalAppVoiceAssetsProjector((input) => shell.list(input), (voiceAssetId) => shell.delete(voiceAssetId));
}

export function createNimiLocalAppVoiceAssetsRuntimeClient(
  runtime: NimiLocalAppVoiceAssetsRuntime,
): NimiLocalAppVoiceAssetsClient {
  return createNimiLocalAppVoiceAssetsProjector(async (input) => {
    const response = await runtime.listLocalAppVoiceAssets({
      pageSize: input.pageSize ?? 0,
      pageToken: input.pageToken ?? '',
    });
    return {
      assets: response.assets.map(projectRuntimeLocalAppVoiceAsset),
      nextPageToken: response.nextPageToken,
    };
  }, (voiceAssetId) => runtime.deleteLocalAppVoiceAsset({ voiceAssetId }));
}

function createNimiLocalAppVoiceAssetsProjector(
  list: (input: Readonly<{ pageSize: number; pageToken: string }>) => Promise<unknown>,
  remove: (voiceAssetId: string) => Promise<unknown>,
): NimiLocalAppVoiceAssetsClient {
  return Object.freeze({
    async delete(voiceAssetId: string) {
      const result = asRecord(await remove(boundedIdentifier(voiceAssetId, 'voiceAssetId')));
      if (!result || Object.keys(result).length !== 1 || result.deleted !== true) localAppProjectionError('voice asset deletion was not confirmed');
      return Object.freeze({ deleted: true as const });
    },
    async list(input: NimiLocalAppVoiceAssetsListInput = {}) {
      const page = validateVoiceAssetsListInput(input);
      return projectVoiceAssetsList(await list(page));
    },
  });
}

function validateVoiceAssetsListInput(
  input: NimiLocalAppVoiceAssetsListInput,
): Readonly<{ pageSize: number; pageToken: string }> {
  assertExactKeys(input, ['pageSize', 'pageToken'], 'voice asset list input');
  assertNoAuthorityMaterial(input);
  const pageSize = input.pageSize ?? 0;
  const pageToken = input.pageToken ?? '';
  if (!Number.isSafeInteger(pageSize) || pageSize < 0 || pageSize > 200
    || typeof pageToken !== 'string' || !/^[0-9]{0,10}$/u.test(pageToken)) {
    invalidAIInput('voice asset page is invalid');
  }
  return Object.freeze({ pageSize, pageToken });
}

export function createNimiLocalAppRuntimeScenarioJobClient(
  ai: Pick<NimiLocalAppAIConsumptionClient, 'scenarioJobs' | 'artifacts'>,
  options?: {
    readonly slotId?: string;
    readonly selection?: NimiAppAIConfigSelection;
    readonly routePolicy?: NimiRoutePolicyConstraint;
  },
): NimiProtectedLocalScenarioJobClient {
  const boundSelection = mergeSlotSelection(options?.slotId, options?.selection);
  const boundRoutePolicy = options?.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;
  const client: NimiProtectedLocalScenarioJobClient = {
    terminalVoiceAssetProjection: 'protected-local',
    async submitScenarioJob(request) {
      if (request.head?.timeoutMs !== undefined && request.head.timeoutMs !== 0) {
        invalidAIInput('Scenario Job business timeout is no longer supported');
      }
      const spec = localJobSpecFromRuntimeRequest(request);
      const headSelection = request.head?.selection
        ? validateAppAIConfigSelection({
            ...(request.head.selection.slotId ? { slotId: request.head.selection.slotId } : {}),
            ...(request.head.selection.expectedRevision ? { expectedRevision: request.head.selection.expectedRevision } : {}),
            ...(request.head.selection.expectedLocalLoadoutRef ? { expectedLocalLoadoutRef: request.head.selection.expectedLocalLoadoutRef } : {}),
            ...(request.head.selection.expectedLocalLoadoutRevision ? { expectedLocalLoadoutRevision: request.head.selection.expectedLocalLoadoutRevision } : {}),
          })
        : undefined;
      const effectiveSelection = headSelection ?? boundSelection;
      const headRoutePolicy: NimiRoutePolicyConstraint | undefined = request.head?.routePolicy === RoutePolicyConstraint.LOCAL_ONLY
        ? 'local-only'
        : undefined;
      const effectiveRoutePolicy = headRoutePolicy ?? boundRoutePolicy;
      const submitOptions: NimiLocalAppScenarioJobSubmitOptions = {
        ...(request.idempotencyKey ? { clientSubmissionId: validateClientSubmissionId(request.idempotencyKey) } : {}),
        ...(effectiveSelection ? { selection: effectiveSelection } : {}),
        ...(effectiveRoutePolicy && effectiveRoutePolicy !== 'unspecified' ? { routePolicy: effectiveRoutePolicy } : {}),
      };
      const result = await ai.scenarioJobs.submit(spec, submitOptions);
      return {
        job: runtimeJobFromLocal(result.job),
      };
    },
    async getScenarioJob(request) {
      assertExactKeys(request, ['jobId'], 'local-app Scenario Job get request');
      const result = await ai.scenarioJobs.get(request.jobId);
      const resultOneof: NimiProtectedLocalGetScenarioJobResponse['result'] =
        result.documentLayout
          ? { oneofKind: 'documentLayout', documentLayout: toRuntimeLayout(result.documentLayout) }
          : result.documentOcr
            ? { oneofKind: 'documentOcr', documentOcr: toRuntimeOcr(result.documentOcr) }
            : result.visionLocate
              ? { oneofKind: 'visionLocate', visionLocate: runtimeVisionLocateFromLocal(result.visionLocate) }
              : result.asset && result.voiceReference
                ? {
                    oneofKind: 'voiceCreate',
                    voiceCreate: {
                      asset: runtimeVoiceAssetFromLocal(result.asset),
                      voiceReference: {
                        kind: VoiceReferenceKind.VOICE_ASSET,
                        reference: {
                          oneofKind: 'voiceAssetId',
                          voiceAssetId: result.voiceReference.voiceAssetId,
                        },
                      },
                    },
                  }
                : { oneofKind: undefined };
      return {
        ...(result.observationIssue ? { observationIssue: { reasonCode: runtimeReasonCode(result.observationIssue.reasonCode), observedAt: runtimeTimestamp(result.observationIssue.observedAt) } } : {}),
        job: runtimeJobFromLocal(result.job),
        result: resultOneof,
      };
    },
    async cancelScenarioJob(request) {
      assertExactKeys(request, ['jobId', 'reason'], 'local-app Scenario Job cancel request');
      const result = await ai.scenarioJobs.cancel(request.jobId, request.reason);
      return { job: runtimeJobFromLocal(result.job) };
    },
    subscribeScenarioJobEvents(request, options) {
      assertExactKeys(request, ['jobId'], 'local-app Scenario Job subscribe request');
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<ScenarioJobEvent> {
          const subscription = await ai.scenarioJobs.subscribe(request.jobId);
          let closing: Promise<void> | undefined;
          const close = () => closing ??= subscription.cancel();
          const abort = () => { void close().catch(() => undefined); };
          options?.signal?.addEventListener('abort', abort, { once: true });
          if (options?.signal?.aborted) abort();
          try {
            for await (const event of subscription) {
              if (options?.signal?.aborted) break;
              yield runtimeJobEventFromLocal(event);
            }
          } finally {
            options?.signal?.removeEventListener('abort', abort);
            await close();
          }
        },
      };
    },
    async getScenarioArtifacts(request) {
      assertExactKeys(request, ['jobId'], 'local-app Scenario artifact request');
      const { job } = await ai.scenarioJobs.get(request.jobId);
      const artifacts = job.artifacts.map((artifact) => runtimeArtifactFromLocal(artifact));
      return runtimeArtifactResponse(job, artifacts);
    },
  };
  return Object.freeze(client);
}

function validateScenarioSpec<T extends NimiLocalAppScenarioExecuteSpec | NimiLocalAppScenarioJobSpec>(
  spec: T,
  execute: boolean,
): T {
  const record = asRecord(spec);
  if (!record || typeof record.type !== 'string') invalidAIInput('scenario spec is invalid');
  if (record.type === 'text-generate') {
    if (!execute) invalidAIInput('text-generate is a single synchronous model step');
    const { type: _type, ...input } = record;
    return Object.freeze({ type: 'text-generate', ...validateLocalAppTextSpecInput(input) }) as T;
  }
  if (record.type === 'text-decide') {
    // App JSON state is product content: its keys are never read as authority
    // fields. The closed envelope and exact bounds are checked instead.
    if (!execute) invalidAIInput('text-decide is a synchronous Scenario, not an async Job');
    prepareNimiLocalAppTextDecideSpec(record);
    return spec;
  }
  assertNoAuthorityMaterial(record);
  switch (record.type) {
    // @nimi-authority: rule.nimi.runtime.ai-provider.media-upscale-contract
    case 'video-portrait-animate':
    case 'video-transform': {
      if (execute) invalidAIInput('Video production requires a Job');
      const portrait = record.type === 'video-portrait-animate';
      assertExactKeys(record, portrait ? ['type','inputs','text','resolution','timeline'] : ['type','inputs','text','transformKind','instruction','voiceRef'], 'video production');
      validateLocalMediaInputs(record.inputs, 'video production inputs', undefined, true);
      if (!portrait && (typeof record.transformKind !== 'string' || !Object.hasOwn(transformOperations,record.transformKind))) invalidAIInput('Unsupported video transform operation');
      if (record.text !== undefined) optionalBoundedText(record.text, 'text', 32768);
      if (record.instruction !== undefined) optionalBoundedText(record.instruction, 'instruction', 32768);
      if (record.resolution !== undefined) boundedIdentifier(record.resolution, 'resolution');
      if (record.timeline !== undefined) {
        if (!Array.isArray(record.timeline)) invalidAIInput('Invalid portrait timeline');
        for (const cue of record.timeline) {
          assertExactKeys(cue, ['startMs','endMs','instruction'], 'action cue');
          if (typeof cue.startMs !== 'number' || typeof cue.endMs !== 'number' || !Number.isInteger(cue.startMs) || !Number.isInteger(cue.endMs) || cue.startMs < 0 || cue.endMs <= cue.startMs || cue.endMs > 4294967295) invalidAIInput('Invalid action cue interval');
          boundedContent(cue.instruction, 'action', 8192);
        }
      }
      if (record.voiceRef !== undefined) {
        const voice = asRecord(record.voiceRef);
        if (!voice || voice.type !== 'preset') invalidAIInput('Expected a preset voice');
        boundedIdentifier(voice.id, 'voice ID');
      }
      break;
    }
    case 'vision-head-reconstruct':
    case 'vision-face-track': {
      if (execute) invalidAIInput('Face analysis requires an async Job');
      assertExactKeys(record, ['type', 'inputs'], 'face analysis spec');
      if (!Array.isArray(record.inputs) || record.inputs.length !== 1) invalidAIInput('Select a single source');
      assertExactKeys(record.inputs[0], ['role', 'mediaKind', 'ref'], 'face analysis source');
      const inputs = validateLocalMediaInputs(record.inputs, 'face analysis source', undefined, true);
      const [source] = inputs;
      const kind = record.type === 'vision-face-track' ? 'video' : 'image';
      if (source?.role !== 'source' || source.mediaKind !== kind || !source.ref.artifactId) {
        invalidAIInput(`Select an uploaded ${kind} as the source`);
      }
      return Object.freeze({ type: record.type, inputs }) as unknown as T;
    }
    case 'image-upscale':
    case 'video-upscale': {
      if (execute) invalidAIInput('super-resolution requires an async Job');
      const cloud = record.type === 'video-upscale' && record.targetResolution !== undefined;
      assertExactKeys(record, cloud ? ['type', 'inputs', 'targetResolution'] : ['type', 'inputs', 'scale', 'seed'], 'super-resolution spec');
      validateLocalMediaInputs(record.inputs, 'super-resolution source', undefined, cloud);
      const inputs = record.inputs as readonly NimiMediaInputItem[];
      const input = inputs[0];
      if (inputs.length !== 1 || input?.role !== 'source' || input.mediaKind !== (record.type === 'video-upscale' ? 'video' : 'image')) {
        invalidAIInput('Select one source of the required media type');
      }
      if (cloud) {
        boundedIdentifier(record.targetResolution, 'targetResolution');
      } else {
        if (record.scale !== 2 && record.scale !== 4) invalidAIInput('super-resolution scale must be 2 or 4');
        optionalBoundedInteger(record.seed, 'super-resolution seed', 0, 2147483647);
      }
      break;
    }
    // @nimi-authority: rule.nimi.runtime.ai-provider.face-swap-video-job
    case 'video-face-swap':
      if (execute) invalidAIInput('video-face-swap requires an async Job');
      assertExactKeys(record, ['type', 'referenceImageArtifactId', 'targetVideoArtifactId', 'noFacePolicy'], 'video face replacement spec');
      boundedIdentifier(record.referenceImageArtifactId, 'referenceImageArtifactId');
      boundedIdentifier(record.targetVideoArtifactId, 'targetVideoArtifactId');
      if (record.noFacePolicy !== 'fail' && record.noFacePolicy !== 'preserve-frame') invalidAIInput('video face replacement requires an explicit no-face policy');
      break;
    // @nimi-authority: rule.nimi.runtime.ai-provider.face-swap-image-job
    case 'image-face-swap':
      if (execute) invalidAIInput('image-face-swap requires an async Job');
      assertExactKeys(record, ['type', 'referenceImageArtifactId', 'targetImageArtifactId'], 'image face replacement spec');
      boundedIdentifier(record.referenceImageArtifactId, 'referenceImageArtifactId');
      boundedIdentifier(record.targetImageArtifactId, 'targetImageArtifactId');
      break;
    case 'document-layout':
    case 'document-ocr':
      if (execute) invalidAIInput('Document analysis requires an async Job');
      assertExactKeys(record, spec.type === 'document-ocr' ? ['type','imageArtifactId','languages'] : ['type','imageArtifactId'], 'document page spec');
      boundedIdentifier(record.imageArtifactId, 'document imageArtifactId');
      if (spec.type === 'document-ocr' && (!Array.isArray(record.languages) || !record.languages.length || record.languages.length > 8 ||
          record.languages.some(l => typeof l !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(l)) || new Set(record.languages).size !== record.languages.length)) invalidAIInput('Document OCR languages');
      break;
    case 'vision-hand-landmarks':
    case 'image-normal-map':
      if (execute) invalidAIInput('image analysis requires an async Job');
      assertExactKeys(record, record.type === 'image-normal-map' ? ['type', 'imageArtifactId', 'convention', 'strength'] : ['type', 'imageArtifactId'], 'image analysis spec');
      boundedIdentifier(record.imageArtifactId, 'imageArtifactId');
      if (record.type === 'image-normal-map') {
        if (record.convention !== undefined && record.convention !== 'opengl' && record.convention !== 'directx') invalidAIInput('normal map convention');
        optionalBoundedNumber(record.strength, 'normal map strength', 0.1, 2);
      }
      break;
    case 'vision-locate':
      if (execute) invalidAIInput('vision-locate requires an async Job');
      assertExactKeys(record, ['type', 'imageArtifactId', 'query', 'geometry'], 'Locate spec');
      boundedIdentifier(record.imageArtifactId, 'Locate imageArtifactId');
      boundedContent(record.query, 'Locate query', 8 * 1024);
      if (record.geometry !== 'box' && record.geometry !== 'point') invalidAIInput('Locate geometry');
      break;
    case 'text-rerank':
      if (!execute) invalidAIInput('text-rerank requires synchronous execution');
      return parseNimiAppRerankSpec(record) as T;
    case 'text-embed':
      if (!execute) invalidAIInput('text-embed is not an async Job spec');
      assertExactKeys(record, ['type', 'inputs', 'imageArtifactIds', 'dimensions', 'purpose'], 'text embed spec');
      if (record.purpose !== undefined && record.purpose !== 'retrieval-document' && record.purpose !== 'retrieval-query') invalidAIInput('text embed purpose');
      optionalBoundedInteger(record.dimensions, 'text embed dimensions', 1, 0xffff_ffff);
      const images = record.imageArtifactIds !== undefined;
      const values = images ? record.imageArtifactIds : record.inputs;
      if ((images && record.inputs !== undefined) || !Array.isArray(values) || values.length === 0 || values.length > 16) invalidAIInput('invalid embedding batch');
      let totalBytes = 0;
      for (const value of values) {
        if (images) boundedIdentifier(value, 'embedding image artifact');
        else {
          const text = boundedContent(value, 'text embed input', 32 * 1024);
          totalBytes += utf8Length(text);
          if (totalBytes > 64 * 1024) invalidAIInput('text embed inputs exceed the prompt bound');
        }
      }
      return Object.freeze({
        type: 'text-embed',
        ...(images ? { imageArtifactIds: Object.freeze([...values]) } : { inputs: Object.freeze([...values]) }),
        ...(record.dimensions !== undefined ? { dimensions: record.dimensions } : {}),
        ...(record.purpose !== undefined ? { purpose: record.purpose } : {}),
      }) as T;
    case 'image-generate': {
      if (execute) invalidAIInput('image-generate requires an async Job');
      assertExactKeys(record, ['type', 'prompt', 'negativePrompt', 'n', 'size', 'aspectRatio', 'quality', 'style', 'seed', 'inputs', 'strength', 'complexity', 'background', 'outputFormat', 'frameCount', 'frameDurationMs'], 'image spec');
      boundedContent(record.prompt, 'image prompt', 32 * 1024);
      optionalBoundedText(record.negativePrompt, 'image negativePrompt', 32 * 1024);
      optionalBoundedInteger(record.n, 'image n', 0, 16);
      boundedToken(record.size, 'image size', 128);
      boundedToken(record.aspectRatio, 'image aspectRatio', 128);
      boundedToken(record.quality, 'image quality', 128);
      boundedToken(record.style, 'image style', 128);
      optionalBoundedInteger(record.seed, 'image seed', -1, 2_147_483_647);
      const inputs = record.inputs !== undefined
        ? validateLocalMediaInputs(record.inputs, 'image inputs', 'image', false)
        : undefined;
      if (record.strength !== undefined && (typeof record.strength !== 'number' || !Number.isFinite(record.strength))) invalidAIInput('image strength is invalid');
      if (record.complexity !== undefined && (typeof record.complexity !== 'string' || !['', 'low', 'medium', 'high'].includes(record.complexity))) invalidAIInput('image complexity is invalid');
      if (record.background !== undefined && record.background !== '' && !isNimiImageBackground(record.background)) invalidAIInput('image background is invalid');
      if (record.outputFormat !== undefined && (typeof record.outputFormat !== 'string' || !['', 'png', 'jpeg', 'webp', 'gif', 'svg'].includes(record.outputFormat))) invalidAIInput('image outputFormat is invalid');
      optionalBoundedInteger(record.frameCount, 'image frameCount', 2, 16);
      optionalBoundedInteger(record.frameDurationMs, 'image frameDurationMs', 20, 2000);
      if ((record.frameCount !== undefined || record.frameDurationMs !== undefined) && record.outputFormat !== 'gif') invalidAIInput('image animation controls require GIF output');
      return (inputs !== undefined ? Object.freeze({ ...record, inputs }) : spec) as T;
    }
    case 'video-generate':
      if (execute) invalidAIInput('video-generate is not a synchronous spec');
      return validateVideoSpec(record) as unknown as T;
    case 'speech-synthesize':
      if (execute) invalidAIInput('speech-synthesize is not a synchronous spec');
      return validateSpeechSynthesizeSpec(record) as unknown as T;
    case 'speech-transcribe':
      if (execute) invalidAIInput('speech-transcribe is not a synchronous spec');
      return validateSpeechTranscribeSpec(record) as unknown as T;
    case 'text-annotate':
      if (execute) invalidAIInput('text-annotate is not a synchronous spec');
      assertExactKeys(record, ['type', 'language', 'texts'], 'text annotation spec');
      if (typeof record.language !== 'string' || !/^[a-z-]{2,16}$/.test(record.language)
        || !Array.isArray(record.texts) || record.texts.length < 1 || record.texts.length > 64
        || record.texts.some((text) => typeof text !== 'string' || /[\uD800-\uDFFF]/u.test(text))
        || record.texts.reduce((sum, text) => sum + new TextEncoder().encode(text as string).byteLength, 0) > 524288) invalidAIInput('text annotation requires bounded Unicode documents');
      break;
    case 'audio-speaker-embed': {
      if (execute) invalidAIInput('audio-speaker-embed is not a synchronous spec');
      assertExactKeys(record, ['type', 'mimeType', 'inputs'], 'speaker representation spec');
      boundedToken(record.mimeType, 'speaker mimeType', 128);
      const inputs = validateLocalMediaInputs(record.inputs, 'speaker inputs', 'audio', true);
      return Object.freeze({ ...record, inputs }) as unknown as T;
    }
    case 'audio-separate': {
      if (execute) invalidAIInput('audio-separate is not a synchronous spec');
      assertExactKeys(record, ['type', 'mimeType', 'inputs', 'includeInstrumentParts'], 'audio separation spec');
      boundedToken(record.mimeType, 'audio separation mimeType', 128);
      const inputs = validateLocalMediaInputs(record.inputs, 'audio separation inputs', 'audio', true);
      if (record.includeInstrumentParts !== undefined && typeof record.includeInstrumentParts !== 'boolean') invalidAIInput('audio separation includeInstrumentParts');
      return Object.freeze({ ...record, inputs }) as unknown as T;
    }
    case 'voice-create':
      if (execute) invalidAIInput('voice-create is not a synchronous spec');
      return validateVoiceCreateSpec(record) as unknown as T;
    case 'music-transcribe':
      if (execute) invalidAIInput('music-transcribe is not a synchronous spec');
      validateNimiLocalAppMusicTranscribeSpec(record);
      break;
    case 'audio-voice-convert':
      if (execute) invalidAIInput('audio-voice-convert is not a synchronous spec');
      validateNimiLocalAppVoiceConvertSpec(record);
      break;
    case 'music-generate':
      if (execute) invalidAIInput('music-generate is not a synchronous spec');
      validateNimiLocalAppMusicGenerateSpec(record);
      break;
    case 'sound-effect-generate':
      if (execute) invalidAIInput('Sound effect generation requires a Job');
      assertExactKeys(record, ['type', 'prompt', 'durationSeconds', 'loop', 'promptInfluence', 'timingCues'], 'sound effect spec');
      if (record.timingCues !== undefined) {
        if (!Array.isArray(record.timingCues)) invalidAIInput('Invalid sound events');
        for (const cue of record.timingCues) {
          assertExactKeys(cue, ['startSeconds','endSeconds','prompt'], 'sound event');
          if (typeof cue.startSeconds !== 'number' || typeof cue.endSeconds !== 'number' || !Number.isFinite(cue.startSeconds) || !Number.isFinite(cue.endSeconds) || cue.startSeconds < 0 || cue.endSeconds <= cue.startSeconds) invalidAIInput('Invalid sound event interval');
          boundedContent(cue.prompt, 'sound event prompt', 16384);
        }
      }
      if (Array.isArray(record.timingCues) && record.timingCues.length) optionalBoundedText(record.prompt, 'sound effect prompt', 16384);
      else boundedContent(record.prompt, 'sound effect prompt', 16384);
      if (record.durationSeconds !== undefined && !(typeof record.durationSeconds === 'number' && record.durationSeconds > 0 && record.durationSeconds <= 600)) invalidAIInput('Invalid sound effect duration');
      if (record.promptInfluence !== undefined && !(typeof record.promptInfluence === 'number' && record.promptInfluence >= 0 && record.promptInfluence <= 1)) invalidAIInput('Invalid sound effect prompt influence');
      if (record.loop !== undefined && typeof record.loop !== 'boolean') invalidAIInput('Invalid sound effect loop intent');
      break;
    case 'world-generate':
      if (execute) invalidAIInput('world-generate is not a synchronous spec');
      assertExactKeys(record, ['type', 'prompt', 'displayName', 'image'], 'world spec');
      if (record.prompt !== undefined) optionalBoundedText(record.prompt, 'world prompt', 32 * 1024);
      if (record.image !== undefined) {
        const image = asRecord(record.image);
        if (!image) invalidAIInput('world image is invalid');
        assertExactKeys(image, ['artifactId', 'projection'], 'world image');
        boundedIdentifier(image.artifactId, 'world image artifactId');
        if (image.projection !== 'ordinary' && image.projection !== 'equirectangular-360') invalidAIInput('world projection is required');
      } else boundedContent(record.prompt, 'world prompt', 32 * 1024);
      optionalBoundedText(record.displayName, 'world displayName', 256);
      break;
    default:
      invalidAIInput('scenario type is invalid');
  }
  return spec;
}

function validateScenarioJobSubmitOptions(
  options: NimiLocalAppScenarioJobSubmitOptions,
): NimiLocalAppScenarioJobSubmitOptions {
  assertExactKeys(options, ['clientSubmissionId', 'selection', 'routePolicy'], 'Scenario Job submit options');
  const selection = options.selection !== undefined ? validateAppAIConfigSelection(options.selection) : undefined;
  const routePolicy = options.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;
  return Object.freeze({
    ...(options.clientSubmissionId !== undefined ? { clientSubmissionId: validateClientSubmissionId(options.clientSubmissionId) } : {}),
    ...(selection !== undefined ? { selection } : {}),
    ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
  });
}

// How long past the caller deadline the transport waits for Runtime's own
// deadline reply before it gives up on an unresponsive service.
const RUNTIME_DEADLINE_GRACE_MS = 2_000;

// One clock covers opening and all reads. Only the current read waits on it:
// a long series of deltas must not accumulate pending races against one promise.
async function openTextTurn(
  text: NimiLocalAppAIConsumptionShell['text'],
  input: NimiLocalAppTextTurnInput,
): Promise<NimiLocalAppSubscription<NimiLocalAppTextTurnEvent>> {
  const { timeoutMs } = input;
  const open = () => text.streamTurn(input).then(stream => projectSubscription(stream, projectTextTurnEvent));
  if (timeoutMs === undefined) return open().catch(error => { throw projectCallTimeout(error, input, 'StreamLocalAppTextTurn'); });

  let expired: Error | undefined;
  let interrupt: (error: Error) => void;
  const wait = <T>(operation: Promise<T>) => new Promise<T>((resolve, reject) => {
    interrupt = reject;
    operation.then(resolve, reject);
  });
  let closing: Promise<void> | undefined;
  const close = () => {
    clearTimeout(timer);
    return closing ??= opening.then(stream => stream.cancel());
  };
  const timer = setTimeout(() => {
    expired = callDeadlineError(timeoutMs, input.routePolicy, 'StreamLocalAppTextTurn');
    interrupt(expired);
    // The Host may still be opening. Retire that exact subscription when it
    // arrives without making the caller wait for an unresponsive transport.
    void close().catch(() => {});
  }, timeoutMs);
  let opening: ReturnType<typeof open>;
  try {
    opening = open();
    const stream = await wait(opening);
    return {
      async *[Symbol.asyncIterator]() {
        const reader = stream[Symbol.asyncIterator]();
        try {
          while (true) {
            if (expired) throw expired;
            const { value, done } = await wait(reader.next());
            if (done) return;
            if (value.type === 'completed' || value.type === 'failed') clearTimeout(timer);
            yield value;
          }
        } finally {
          if (!expired) await reader.return?.();
        }
      },
      cancel: () => expired ? Promise.resolve() : close(),
    };
  } catch (error) {
    clearTimeout(timer);
    throw expired ?? projectCallTimeout(error, input, 'StreamLocalAppTextTurn');
  }
}

type ScenarioExecuteCall = {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly selection?: NimiAppAIConfigSelection;
  readonly routePolicy?: NimiRoutePolicyConstraint;
};

function validateScenarioExecuteOptions(options: unknown, spec: NimiLocalAppScenarioExecuteShellSpec): ScenarioExecuteCall {
  if (options === undefined) return {};
  assertExactKeys(options, ['signal', 'timeoutMs', 'selection', 'routePolicy'], 'scenario execute options');
  const signal = options.signal;
  if (signal !== undefined && !isAbortSignal(signal)) invalidAIInput('scenario execute signal must be an AbortSignal');
  const timeoutMs = localAppCallTimeoutMs(options.timeoutMs, spec.type === 'text-generate' ? spec.tools : undefined);
  const selection = options.selection !== undefined ? validateAppAIConfigSelection(options.selection) : undefined;
  const routePolicy = options.routePolicy !== undefined ? validateRoutePolicyConstraint(options.routePolicy) : undefined;
  return Object.freeze({
    ...(signal !== undefined ? { signal } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(selection !== undefined ? { selection } : {}),
    ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
  });
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<AbortSignal>;
  return typeof candidate.aborted === 'boolean'
    && typeof candidate.addEventListener === 'function'
    && typeof candidate.removeEventListener === 'function';
}

function prepareScenarioExecuteSpec(spec: NimiLocalAppScenarioExecuteSpec): {
  readonly shellSpec: NimiLocalAppScenarioExecuteShellSpec;
  readonly decide?: NimiLocalAppTextDecideShellSpec;
} {
  if (asRecord(spec)?.type === 'text-decide') {
    const decide = prepareNimiLocalAppTextDecideSpec(spec);
    return { shellSpec: decide, decide };
  }
  return { shellSpec: validateScenarioSpec(spec as Exclude<NimiLocalAppScenarioExecuteSpec, NimiLocalAppTextDecideSpec>, true) };
}

// Settles the caller exactly once: an abort or an elapsed caller deadline
// rejects immediately without waiting for the carrier, and a late carrier
// result is never projected. An abort cancels the carrier call; the deadline
// travels with the call, so Runtime ends it there and records a timeout
// rather than the cancel an abort would be.
function runScenarioExecuteCall<T>(
  call: ScenarioExecuteCall,
  invoke: (options: NimiLocalAppScenarioExecuteOptions | undefined) => Promise<unknown>,
  project: (value: unknown) => T,
): Promise<T> {
  if (!call.signal && call.timeoutMs === undefined) {
    const passThrough = call.selection !== undefined || call.routePolicy !== undefined
      ? Object.freeze({
          ...(call.selection !== undefined ? { selection: call.selection } : {}),
          ...(call.routePolicy !== undefined ? { routePolicy: call.routePolicy } : {}),
        })
      : undefined;
    return invoke(passThrough).then(project, error => { throw projectCallTimeout(error, call, 'ExecuteLocalAppScenario'); });
  }
  const controller = new AbortController();
  const callerSignal = call.signal;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (complete: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onAbort);
      complete();
    };
    const stop = (error: Error) => {
      settle(() => reject(error));
      if (!controller.signal.aborted) controller.abort(error);
    };
    const onAbort = () => stop(projectImmediateExecutionFailure(
      callerSignal?.reason ?? scenarioExecuteCanceledError(),
      {
        methodId: '/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario',
        submitted: true,
        observedRoute: call.routePolicy === 'local-only' ? 'local' : undefined,
        canceled: true,
        cancelReason: callerSignal?.reason,
        defaultSource: 'sdk',
      },
    ));
    callerSignal?.addEventListener('abort', onAbort, { once: true });
    if (call.timeoutMs !== undefined) {
      const timeoutMs = call.timeoutMs;
      timer = setTimeout(() => settle(() => reject(callDeadlineError(timeoutMs, call.routePolicy, 'ExecuteLocalAppScenario'))), timeoutMs);
    }
    let pending: Promise<unknown>;
    try {
      pending = invoke({
        signal: controller.signal,
        ...(call.timeoutMs !== undefined ? { timeoutMs: call.timeoutMs } : {}),
        ...(call.selection !== undefined ? { selection: call.selection } : {}),
        ...(call.routePolicy !== undefined ? { routePolicy: call.routePolicy } : {}),
      });
    } catch (error) {
      settle(() => reject(error));
      return;
    }
    pending.then((value) => {
      if (settled || callerSignal?.aborted) return;
      let projected: T;
      try {
        projected = project(value);
      } catch (error) {
        settle(() => reject(error));
        return;
      }
      settle(() => resolve(projected));
    }, (error: unknown) => {
      settle(() => reject(projectCallTimeout(error, call, 'ExecuteLocalAppScenario')));
    });
  });
}

type ImmediateAppMethod = 'ExecuteLocalAppScenario' | 'StreamLocalAppTextTurn';

function projectCallTimeout(error: unknown, call: Pick<ScenarioExecuteCall, 'timeoutMs' | 'routePolicy'>, method: ImmediateAppMethod) {
  const reason = (error as { reasonCode?: unknown } | undefined)?.reasonCode;
  const deadline = reason === 'timeout' || reason === ReasonCode.OPERATION_TIMEOUT;
  if (!deadline && reason !== 'ai-provider-timeout' && reason !== ReasonCode.AI_PROVIDER_TIMEOUT &&
      reason !== 'SDK_RUNTIME_REQUEST_TIMEOUT') return error;
  const outcome = projectImmediateExecutionFailure(error, {
    methodId: '/nimi.runtime.v1.RuntimeAiService/' + method, submitted: true,
    observedRoute: call.routePolicy === 'local-only' ? 'local' : undefined,
  });
  // Keep evidence of non-dispatch and the owner's typed resubmission decision.
  if (!deadline || call.timeoutMs === undefined || (!isOutcomeUncertainError(outcome) && !isLocalOutcomeUnknownError(outcome))) return outcome;
  return createNimiError({
    ...outcome, message: outcome.message, code: ReasonCode.OPERATION_TIMEOUT, reasonCode: ReasonCode.OPERATION_TIMEOUT,
    details: { ...outcome.details, timeoutMs: call.timeoutMs }, cause: error,
  });
}

function scenarioExecuteCanceledError(reason?: unknown): Error {
  const detail = reason instanceof Error && reason.message.trim()
    ? reason.message.trim()
    : (typeof reason === 'string' && reason.trim() ? reason.trim() : '');
  return createNimiError({
    message: detail || 'Local-app scenario execution was canceled by its caller.',
    code: ReasonCode.OPERATION_ABORTED,
    reasonCode: ReasonCode.OPERATION_ABORTED,
    actionHint: 'retry_if_still_needed',
    retryable: false,
    source: 'sdk',
    ...(reason !== undefined ? { cause: reason, details: { canceled: true, ...(detail ? { cancelReason: detail } : {}) } } : {}),
  });
}

function callDeadlineError(timeoutMs: number, routePolicy: NimiRoutePolicyConstraint | undefined, method: ImmediateAppMethod) {
  return projectImmediateExecutionFailure(createNimiError({
    message: `Local-app execution exceeded its ${timeoutMs} ms caller deadline.`,
    reasonCode: ReasonCode.OPERATION_TIMEOUT,
    source: 'sdk',
    details: { timeoutMs },
  }), {
    methodId: '/nimi.runtime.v1.RuntimeAiService/' + method, submitted: true,
    observedRoute: routePolicy === 'local-only' ? 'local' : undefined,
  });
}

function validateClientSubmissionId(value: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) invalidAIInput('clientSubmissionId is invalid');
  return value;
}

function validateLocalMediaInputs(
  value: unknown,
  field: string,
  defaultMediaKind: 'image' | 'audio' | undefined,
  requireNonEmpty: boolean,
): readonly NimiMediaInputItem[] {
  if (!Array.isArray(value) || value.length > 64 || (requireNonEmpty && value.length === 0)) {
    invalidAIInput(`${field} is invalid`);
  }
  const normalized: NimiMediaInputItem[] = [];
  for (let index = 0; index < value.length; index++) {
    normalized.push(validateMediaInputItem(value[index], {
      defaultMediaKind,
      fail: (detail) => invalidAIInput(`${field}[${index}]: ${detail}`),
    }));
  }
  return Object.freeze(normalized);
}

function validateVideoSpec(record: Record<string, unknown>): Record<string, unknown> {
  assertExactKeys(record, ['type', 'prompt', 'negativePrompt', 'mode', 'inputs', 'options'], 'video spec');
  optionalBoundedText(record.prompt, 'video prompt', 32 * 1024);
  optionalBoundedText(record.negativePrompt, 'video negativePrompt', 32 * 1024);
  if (!['t2v', 'i2v-first-frame', 'i2v-first-last', 'i2v-reference'].includes(String(record.mode))) {
    invalidAIInput('video spec is invalid');
  }
  const inputs = validateLocalMediaInputs(record.inputs, 'video inputs', undefined, false);
  if (!String(record.prompt).trim() && inputs.length === 0) invalidAIInput('video prompt or inputs is required');
  const options = asRecord(record.options);
  assertExactKeys(options, ['resolution', 'ratio', 'durationSeconds', 'frames', 'fps', 'seed', 'cameraFixed', 'watermark', 'generateAudio', 'draft', 'returnLastFrame'], 'video options');
  boundedToken(options.resolution, 'video resolution', 64);
  boundedToken(options.ratio, 'video ratio', 64);
  optionalBoundedInteger(options.durationSeconds, 'video durationSeconds', -1, 600);
  optionalBoundedInteger(options.frames, 'video frames', 0, 100_000);
  optionalBoundedInteger(options.fps, 'video fps', 0, 120);
  optionalBoundedInteger(options.seed, 'video seed', -1, 4_294_967_295);
  for (const field of ['cameraFixed', 'watermark', 'generateAudio', 'draft', 'returnLastFrame']) {
    if (options[field] !== undefined && typeof options[field] !== 'boolean') invalidAIInput(`video ${field} is invalid`);
  }
  return Object.freeze({ ...record, inputs });
}

function validateSpeechSynthesizeSpec(record: Record<string, unknown>): Record<string, unknown> {
  assertExactKeys(record, ['type', 'text', 'language', 'audioFormat', 'sampleRateHz', 'speed', 'pitch', 'volume', 'emotion', 'voiceRef', 'timingMode', 'voiceRenderHints', 'inputs'], 'speech synthesize spec');
  const inputs = record.inputs !== undefined
    ? validateLocalMediaInputs(record.inputs, 'speech inputs', 'audio', false)
    : undefined;
  boundedContent(record.text, 'speech text', 32 * 1024);
  boundedToken(record.language, 'speech language', 64);
  boundedToken(record.audioFormat, 'speech audioFormat', 64);
  optionalBoundedInteger(record.sampleRateHz, 'speech sampleRateHz', 0, 192_000);
  optionalBoundedNumber(record.speed, 'speech speed', 0, 4);
  optionalBoundedNumber(record.pitch, 'speech pitch', -24, 24);
  optionalBoundedNumber(record.volume, 'speech volume', 0, 4);
  boundedToken(record.emotion, 'speech emotion', 128);
  if (!['none', 'word', 'char'].includes(String(record.timingMode))) invalidAIInput('speech timingMode is invalid');
  if (record.voiceRef !== null) {
    const voiceRef = asRecord(record.voiceRef);
    assertExactKeys(voiceRef, ['type', 'id'], 'speech voiceRef');
    if (!voiceRef || !['preset', 'voice-asset'].includes(String(voiceRef.type))) invalidAIInput('speech voiceRef is invalid');
    boundedIdentifier(voiceRef.id, 'speech voiceRef id');
  }
  if (record.voiceRenderHints !== null) {
    const hints = asRecord(record.voiceRenderHints);
    assertExactKeys(hints, ['stability', 'similarityBoost', 'style', 'useSpeakerBoost', 'speed'], 'speech voiceRenderHints');
    for (const field of ['stability', 'similarityBoost', 'style', 'speed']) boundedNumber(hints[field], `speech ${field}`, 0, 10);
    if (typeof hints.useSpeakerBoost !== 'boolean') invalidAIInput('speech useSpeakerBoost is invalid');
  }
  return inputs !== undefined ? Object.freeze({ ...record, inputs }) : record;
}

function validateSpeechTranscribeSpec(record: Record<string, unknown>): Record<string, unknown> {
  assertExactKeys(record, ['type', 'mimeType', 'language', 'timestamps', 'diarization', 'speakerCount', 'prompt', 'responseFormat', 'inputs'], 'speech transcribe spec');
  boundedToken(record.mimeType, 'transcription mimeType', 128);
  boundedToken(record.language, 'transcription language', 64);
  optionalBoundedInteger(record.speakerCount, 'transcription speakerCount', 0, 32);
  optionalBoundedText(record.prompt, 'transcription prompt', 4 * 1024);
  boundedToken(record.responseFormat, 'transcription responseFormat', 64);
  if ((record.timestamps !== undefined && typeof record.timestamps !== 'boolean')
    || (record.diarization !== undefined && typeof record.diarization !== 'boolean')) invalidAIInput('transcription flags are invalid');
  const inputs = validateLocalMediaInputs(record.inputs, 'transcription inputs', 'audio', true);
  return Object.freeze({ ...record, inputs });
}

function validateVoiceCreateSpec(record: Record<string, unknown>): Record<string, unknown> {
  if (record.creationSource === 'reference-audio') {
    assertExactKeys(record, ['type', 'creationSource', 'inputs', 'languageHints', 'preferredName', 'text'], 'voice create reference-audio spec');
    const inputs = validateLocalMediaInputs(record.inputs, 'voice reference inputs', 'audio', true);
    if (inputs.length > 4) invalidAIInput('voice reference inputs exceed maximum count');
    if (!Array.isArray(record.languageHints) || record.languageHints.length > 8) invalidAIInput('voice languageHints are invalid');
    record.languageHints.forEach((hint, index) => {
      if (!boundedToken(hint, `voice languageHint ${index}`, 64)) invalidAIInput(`voice languageHint ${index} is empty`);
    });
    boundedToken(record.preferredName, 'voice preferredName', 256);
    optionalBoundedText(record.text, 'voice text', 32 * 1024);
    return Object.freeze({ ...record, inputs });
  }
  if (record.creationSource === 'text-description') {
    assertExactKeys(record, ['type', 'creationSource', 'instructionText', 'previewText', 'language', 'preferredName'], 'voice create text-description spec');
    boundedContent(record.instructionText, 'voice instructionText', 8 * 1024);
    optionalBoundedText(record.previewText, 'voice previewText', 8 * 1024);
    boundedToken(record.language, 'voice language', 64);
    boundedToken(record.preferredName, 'voice preferredName', 256);
    return record;
  }
  invalidAIInput('voice creationSource is invalid');
}

function projectSubscription<T>(
  subscription: NimiLocalAppShellStream<unknown>,
  projector: (value: unknown) => T,
): NimiLocalAppSubscription<T> {
  const record = asRecord(subscription);
  assertExactProjectionKeys(record, ['events', 'cancel'], 'AI subscription');
  if (!isAsyncIterable(record.events) || typeof record.cancel !== 'function') {
    localAppProjectionError('AI subscription');
  }
  const projected: NimiLocalAppSubscription<T> = {
    async *[Symbol.asyncIterator]() {
      for await (const event of record.events as AsyncIterable<unknown>) yield projector(event);
    },
    cancel: async () => { await (record.cancel as () => Promise<void>)(); },
  };
  return Object.freeze(projected);
}

export function projectCapture(value: unknown) {
  const r = asRecord(value);
  if (!r || typeof r.slotId !== 'string' || !NIMI_AI_CONFIG_SLOT_ID_PATTERN.test(r.slotId)
    || typeof r.revision !== 'string' || !/^[1-9][0-9]*$/u.test(r.revision)
    || (r.localLoadoutRef === undefined) !== (r.localLoadoutRevision === undefined)
    || (r.localLoadoutRef !== undefined && (typeof r.localLoadoutRef !== 'string' || typeof r.localLoadoutRevision !== 'string'))) {
    return localAppProjectionError('invalid configuration capture');
  }
  assertExactProjectionKeys(r, ['slotId', 'revision', ...(r.localLoadoutRef === undefined ? [] : ['localLoadoutRef', 'localLoadoutRevision'])], 'configuration capture');
  return { slotId: r.slotId, revision: r.revision, ...(typeof r.localLoadoutRef === 'string' ? { localLoadoutRef: r.localLoadoutRef, localLoadoutRevision: r.localLoadoutRevision as string } : {}) };
}

function projectLocalExecutionDiagnostic(value: unknown): NimiExecutionDiagnostic {
  return validateNimiExecutionDiagnostic(value, localAppProjectionError);
}

function projectTextTurnEvent(value: unknown): NimiLocalAppTextTurnEvent {
  const record = asRecord(value);
  if (!record || !/^[1-9][0-9]*$/u.test(String(record.sequence))) localAppProjectionError('text-turn event');
  const base = { sequence: String(record.sequence), traceId: boundedProjectionText(record.traceId, 'text-turn traceId', 512) };
  if (record.type === 'delta') {
    assertExactProjectionKeys(record, ['type', 'sequence', 'traceId', 'text', 'itemIndex'], 'text-turn delta');
    return Object.freeze({ ...base, type: 'delta', text: boundedProjectionContent(record.text, 'text-turn text', 64 * 1024), itemIndex: projectionInteger(record.itemIndex, 'text item index', 0, 4_294_967_295) });
  }
  if (record.type === 'tool-call') {
    assertExactProjectionKeys(record, ['type', 'sequence', 'traceId', 'itemIndex', 'toolCall'], 'text tool call');
    return Object.freeze({ ...base, type: 'tool-call', itemIndex: projectionInteger(record.itemIndex, 'tool item index', 0, 4_294_967_295), toolCall: projectLocalAppToolCall(record.toolCall) });
  }
  if (record.type === 'reasoning-summary') {
    assertExactProjectionKeys(record, ['type', 'sequence', 'traceId', 'itemIndex', 'text', 'itemCompleted'], 'text reasoning summary');
    if (typeof record.itemCompleted !== 'boolean' || (record.text === '' && !record.itemCompleted)) localAppProjectionError('summary seal');
    if (typeof record.text !== 'string') localAppProjectionError('reasoning summary');
    return Object.freeze({ ...base, type: 'reasoning-summary', itemIndex: projectionInteger(record.itemIndex, 'summary item index', 0, 4_294_967_295), text: optionalProjectionContent(record.text, 'reasoning summary', 64 * 1024), itemCompleted: record.itemCompleted });
  }
  if (record.type === 'reasoning-continuity') {
    assertExactProjectionKeys(record, ['type', 'sequence', 'traceId', 'itemIndex', 'carrier'], 'text continuity');
    return Object.freeze({ ...base, type: 'reasoning-continuity', itemIndex: projectionInteger(record.itemIndex, 'continuity item index', 0, 4_294_967_295), carrier: projectLocalAppContinuity(record.carrier) });
  }
  if (record.type === 'completed') {
    assertExactProjectionKeys(record, ['type', 'sequence', 'traceId', 'finishReason', ...(record.configuration ? ['configuration'] : []), ...(record.usage !== undefined ? ['usage'] : [])], 'text-turn completed');
    if (!['stop', 'length', 'tool-calls', 'content-filter'].includes(String(record.finishReason))) localAppProjectionError('text-turn finishReason');
    return Object.freeze({ ...base, type: 'completed', finishReason: record.finishReason, ...(record.configuration ? {configuration:projectCapture(record.configuration)} : {}), ...(record.usage === undefined ? {} : { usage: projectTokenUsage(record.usage) }) }) as NimiLocalAppTextTurnEvent;
  }
  if (record.type === 'failed') {
    assertExactProjectionKeys(record, ['type', 'sequence', 'traceId', 'reasonCode', 'actionHint', ...(Object.hasOwn(record, 'interruption') ? ['interruption'] : []), ...(Object.hasOwn(record, 'diagnostic') ? ['diagnostic'] : [])], 'text-turn failed');
    const interruption = projectLocalTextTurnInterruption(record.interruption ?? undefined, record.reasonCode);
    const diagnostic = record.diagnostic === undefined ? undefined : projectLocalExecutionDiagnostic(record.diagnostic);
    return Object.freeze({ ...base, type: 'failed', reasonCode: boundedProjectionText(record.reasonCode, 'text-turn reasonCode', 128), actionHint: optionalProjectionText(record.actionHint, 'text-turn actionHint', 512), ...(interruption ? { interruption } : {}), ...(diagnostic ? { diagnostic } : {}) });
  }
  return localAppProjectionError('text-turn event type');
}

function projectScenarioExecute(
  value: unknown,
  decide?: NimiLocalAppTextDecideShellSpec,
  rerankCount?: number,
): NimiLocalAppScenarioExecuteResult {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['output', 'traceId'], 'scenario execute');
  const output = asRecord(record.output);
  if (!output) localAppProjectionError('scenario execute output');
  const traceId = boundedProjectionText(record.traceId, 'scenario execute traceId', 512);
  if (rerankCount !== undefined) {
    if (output.type !== 'text-rerank') localAppProjectionError('scenario execute output type');
    return Object.freeze({ output: parseNimiAppRerankOutput(output, rerankCount), traceId });
  }
  if (output.type === 'text-rerank') {
    return Object.freeze({ output: parseNimiAppRerankOutput(output), traceId });
  }
  if ((output.type === 'text-decide') !== Boolean(decide)) localAppProjectionError('scenario execute output type');
  if (decide) {
    return Object.freeze({ output: validateNimiLocalAppTextDecideOutput(output, decide), traceId });
  }
  if (output.type === 'text-generate') {
    assertExactProjectionKeys(output, ['type', 'items', 'finishReason', ...(output.usage !== undefined ? ['usage'] : [])], 'text generate output');
    const items = projectLocalAppTextItems(output.items);
    if (!['stop', 'length', 'tool-calls', 'content-filter'].includes(String(output.finishReason))
      || (output.finishReason === 'tool-calls' && !items.some((item) => item.type === 'tool-call'))) localAppProjectionError('text finish reason');
    return Object.freeze({ output: Object.freeze({ type: 'text-generate', items, finishReason: output.finishReason, ...(output.usage === undefined ? {} : { usage: projectTokenUsage(output.usage) }) }), traceId }) as NimiLocalAppScenarioExecuteResult;
  }
  assertSafeProjection(record);
  if (output.type === 'text-embed') {
    assertExactProjectionKeys(output, ['type', 'vectors', 'spaceId', ...(output.usage !== undefined ? ['usage'] : [])], 'text embed output');
    const spaceId = boundedProjectionText(output.spaceId, 'embedding spaceId', 128);
    if (!Array.isArray(output.vectors) || output.vectors.length === 0 || output.vectors.length > 16) localAppProjectionError('text embed vectors');
    const vectors = output.vectors.map((vector) => {
      if (!Array.isArray(vector) || vector.length === 0 || vector.length > 8192
        || vector.some((entry) => typeof entry !== 'number' || !Number.isFinite(entry))) localAppProjectionError('text embed vector');
      return Object.freeze([...vector] as number[]);
    });
    const usage = output.usage === undefined ? undefined : projectTokenUsage(output.usage);
    return Object.freeze({ output: Object.freeze({ type: 'text-embed', vectors: Object.freeze(vectors), spaceId, ...(usage ? { usage } : {}) }), traceId });
  }
  return localAppProjectionError('scenario execute output type');
}

function projectScenarioJobSubmit(value: unknown): NimiLocalAppScenarioJobSubmitResult {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['job'], 'scenario Job submit');
  return Object.freeze({ job: projectScenarioJob(record.job) });
}

function projectScenarioJobGet(value: unknown): NimiLocalAppScenarioJobGetResult {
  const record = asRecord(value);
  const hasVoiceCreate = Boolean(record && Object.hasOwn(record, 'voiceCreate'));
  const hasFlatVoice = Boolean(record && (Object.hasOwn(record, 'asset') || Object.hasOwn(record, 'voiceReference')));
  if (hasVoiceCreate && hasFlatVoice) localAppProjectionError('scenario Job voice result shape');
  assertExactProjectionKeys(record, [
    'job',
    ...(hasVoiceCreate ? ['voiceCreate'] : hasFlatVoice ? ['asset', 'voiceReference'] : []),
    ...(record && Object.hasOwn(record, 'visionLocate') ? ['visionLocate'] : []),
    ...(record && Object.hasOwn(record, 'documentLayout') ? ['documentLayout'] : []),
    ...(record && Object.hasOwn(record, 'documentOcr') ? ['documentOcr'] : []),
    ...(record && Object.hasOwn(record, 'observationIssue') ? ['observationIssue'] : []),
  ], 'scenario Job result');
  const observationIssue = record.observationIssue === undefined ? undefined : projectJobObservationIssue(record.observationIssue);
  const job = projectScenarioJob(record.job);
  const documentLayout = record.documentLayout === undefined ? undefined : parseNimiDocumentLayout(record.documentLayout);
  const documentOcr = record.documentOcr === undefined ? undefined : parseNimiDocumentOcr(record.documentOcr);
  if ((job.status === 'completed' && job.scenarioType === 'document-layout') !== Boolean(documentLayout) ||
      (job.status === 'completed' && job.scenarioType === 'document-ocr') !== Boolean(documentOcr) ||
      ((documentLayout || documentOcr) && job.artifacts.length)) localAppProjectionError('document terminal result');
  const visionLocate = record.visionLocate === undefined ? undefined : projectVisionLocateResult(record.visionLocate);
  if ((job.scenarioType === 'vision-locate' && job.status === 'completed') !== (visionLocate !== undefined) || (visionLocate && job.artifacts.length !== 0)) localAppProjectionError('Locate terminal result');
  let asset: NimiLocalAppVoiceAsset | null = null;
  let voiceReference: { readonly kind: 'voice_asset_id'; readonly voiceAssetId: string } | null = null;
  if (hasVoiceCreate) {
    const voiceCreate = asRecord(record.voiceCreate);
    assertExactProjectionKeys(voiceCreate, ['asset', 'voiceReference'], 'scenario Job voiceCreate result');
    asset = projectVoiceAsset(voiceCreate.asset);
    voiceReference = projectVoiceAssetReference(voiceCreate.voiceReference);
  } else if (hasFlatVoice) {
    asset = record.asset === null ? null : projectVoiceAsset(record.asset);
    voiceReference = record.voiceReference === null ? null : projectVoiceAssetReference(record.voiceReference);
  }
  const presentResultCount = [asset !== null, Boolean(visionLocate), Boolean(documentLayout), Boolean(documentOcr)]
    .filter(Boolean)
    .length;
  if (presentResultCount > 1) localAppProjectionError('scenario Job result variant');
  if ((asset === null) !== (voiceReference === null)
    || (asset && (asset.status !== 'active' || voiceReference?.voiceAssetId !== asset.voiceAssetId))
    || ((job.scenarioType === 'voice-create' && job.status === 'completed') !== (asset !== null))) {
    localAppProjectionError('scenario Job voice result');
  }
  return Object.freeze({
    job,
    asset,
    voiceReference,
    ...(observationIssue ? { observationIssue } : {}),
    ...(documentLayout ? { documentLayout } : {}),
    ...(documentOcr ? { documentOcr } : {}),
    ...(visionLocate ? { visionLocate } : {}),
  });
}

function projectScenarioJobEnvelope(value: unknown): { readonly job: NimiLocalAppScenarioJob } {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['job'], 'scenario Job envelope');
  return Object.freeze({ job: projectScenarioJob(record.job) });
}

function projectScenarioJob(value: unknown): NimiLocalAppScenarioJob {
  const record = asRecord(value);
  assertExactProjectionKeys(record, [...(record && Object.hasOwn(record, 'submissionOutcome') ? ['submissionOutcome'] : []), ...(record && Object.hasOwn(record, 'stopOutcome') ? ['stopOutcome'] : []), ...(record && Object.hasOwn(record, 'recoveryExpiresAt') ? ['recoveryExpiresAt'] : []), 'jobId', 'scenarioType', 'status', 'progressPercent', 'progressCurrentStep', 'progressTotalSteps', 'reasonCode', 'reasonDetail', 'artifacts', 'traceId', 'createdAt', 'updatedAt', ...(record && Object.hasOwn(record, 'textAnnotation') ? ['textAnnotation'] : []), ...(record && Object.hasOwn(record, 'audioSeparation') ? ['audioSeparation'] : []), ...(record && Object.hasOwn(record, 'handLandmarks') ? ['handLandmarks'] : []), ...(record && Object.hasOwn(record, 'speakerEmbedding') ? ['speakerEmbedding'] : []), ...(record && Object.hasOwn(record, 'musicGeneration') ? ['musicGeneration'] : []), ...(record && Object.hasOwn(record, 'musicTranscription') ? ['musicTranscription'] : []), ...(record && Object.hasOwn(record, 'voiceConversion') ? ['voiceConversion'] : []), ...(record && Object.hasOwn(record, 'transcription') ? ['transcription'] : []), ...(record && Object.hasOwn(record, 'interruption') ? ['interruption'] : []), ...(record && Object.hasOwn(record, 'diagnostic') ? ['diagnostic'] : []), ...(record && Object.hasOwn(record, 'faceTrackSummary') ? ['faceTrackSummary'] : []), ...(record && Object.hasOwn(record, 'videoFaceSwapSummary') ? ['videoFaceSwapSummary'] : [])], 'scenario Job');
  const speechAlignments = new Map<object, NonNullable<NimiLocalAppScenarioArtifact['speechAlignment']>>();
  assertSafeProjection(record, new Set(), false, { speechAlignments });
  if (!LOCAL_SCENARIO_TYPES.includes(record.scenarioType as never) || !LOCAL_JOB_STATUSES.includes(record.status as never)) localAppProjectionError('scenario Job enum');
  const current = projectionInteger(record.progressCurrentStep, 'scenario Job current step', 0, Number.MAX_SAFE_INTEGER);
  const total = projectionInteger(record.progressTotalSteps, 'scenario Job total steps', 0, Number.MAX_SAFE_INTEGER);
  if (current > total) localAppProjectionError('scenario Job progress');
  const interruption = projectLocalExecutionInterruption(record.interruption, record.reasonCode, record.status);
  const diagnostic = record.diagnostic === undefined ? undefined : projectLocalExecutionDiagnostic(record.diagnostic);
  const hasVideoSummary = record.videoFaceSwapSummary !== undefined;
  if (hasVideoSummary !== (record.scenarioType === 'video-face-swap' && record.status === 'completed')) localAppProjectionError('video face replacement summary state');
  const videoFaceSwapSummary = hasVideoSummary ? projectVideoFaceSwapSummary(record.videoFaceSwapSummary) : undefined;
  const transcription = record.transcription === undefined ? undefined : validateNimiLocalAppSpeechTranscript(record.transcription);
  if (transcription && (record.scenarioType !== 'speech-transcribe' || record.status !== 'completed')) localAppProjectionError('speech transcription state');
  const artifacts = projectArtifacts(record.artifacts, speechAlignments);
  const tracking = record.scenarioType === 'vision-face-track';
  if ((record.faceTrackSummary !== undefined) !== (tracking && record.status === 'completed')) {
    localAppProjectionError('face tracking summary state');
  }
  const faceTrackSummary = record.faceTrackSummary === undefined ? undefined : projectFaceTrackSummary(record.faceTrackSummary);
  if (tracking || record.scenarioType === 'vision-head-reconstruct') {
    if (record.status === 'completed') {
      const [artifact] = artifacts;
      const mime = tracking ? 'application/json' : 'model/gltf-binary';
      if (artifacts.length !== 1 || artifact?.artifactRole !== 'primary' || artifact.mimeType !== mime
        || artifact.sizeBytes < 1 || !/^[0-9a-f]{64}$/u.test(artifact.sha256)) {
        localAppProjectionError('face analysis artifact');
      }
    } else if (artifacts.length !== 0) {
      localAppProjectionError('face analysis artifacts before completion');
    }
  }
  if (record.scenarioType === 'image-normal-map') {
    if (record.status === 'completed') {
      const [png] = artifacts;
      if (artifacts.length !== 1 || png?.mimeType !== 'image/png' || !png.width || !png.height || !png.sizeBytes) {
        localAppProjectionError('normal map artifact');
      }
    } else if (artifacts.length !== 0) {
      localAppProjectionError('normal map artifacts');
    }
  }
  if ((record.audioSeparation !== undefined) !== (record.scenarioType === 'audio-separate' && record.status === 'completed')) localAppProjectionError('audio separation state');
  if ((record.textAnnotation !== undefined) !== (record.scenarioType === 'text-annotate' && record.status === 'completed')) localAppProjectionError('text annotation state');
  const textAnnotation = record.textAnnotation === undefined ? undefined : validateNimiLocalAppTextAnnotationResult(record.textAnnotation);
  if ((record.speakerEmbedding !== undefined) !== (record.scenarioType === 'audio-speaker-embed' && record.status === 'completed')) localAppProjectionError('speaker representation state');
  if ((record.handLandmarks !== undefined) !== (record.scenarioType === 'vision-hand-landmarks' && record.status === 'completed')) localAppProjectionError('hand landmarks Job state');
  const handLandmarks = record.handLandmarks === undefined ? undefined : validateNimiLocalAppHandLandmarks(record.handLandmarks);
  if (record.scenarioType === 'vision-hand-landmarks' && artifacts.length) localAppProjectionError('hand landmarks artifacts');
  const speakerEmbedding = record.speakerEmbedding === undefined ? undefined : validateNimiLocalAppSpeakerEmbedding(record.speakerEmbedding);
  if (record.scenarioType === 'audio-speaker-embed' && artifacts.length) localAppProjectionError('speaker representation artifacts');
  const audioSeparation = record.audioSeparation === undefined ? undefined : validateNimiLocalAppAudioSeparation(record.audioSeparation, artifacts);
  if ((record.musicGeneration !== undefined) !== (record.scenarioType === 'music-generate' && record.status === 'completed')) localAppProjectionError('music generation state');
  if ((record.musicTranscription !== undefined) !== (record.scenarioType === 'music-transcribe' && record.status === 'completed')) localAppProjectionError('music transcription state');
  const musicTranscription = record.musicTranscription === undefined ? undefined : validateNimiLocalAppMusicTranscription(record.musicTranscription, artifacts);
  if ((record.voiceConversion !== undefined) !== (record.scenarioType === 'audio-voice-convert' && record.status === 'completed')) localAppProjectionError('voice conversion state');
  const voiceConversion = record.voiceConversion === undefined ? undefined : validateNimiLocalAppVoiceConversion(record.voiceConversion, artifacts);
  const musicGeneration = record.musicGeneration === undefined ? undefined : validateNimiLocalAppMusicGeneration(record.musicGeneration, artifacts);
  const recoveryExpiresAt = record.recoveryExpiresAt === undefined ? undefined : projectTimestamp(record.recoveryExpiresAt, 'music recovery expiry');
  if (record.recoveryExpiresAt !== undefined && (!recoveryExpiresAt || !['music-generate', 'music-transcribe', 'audio-voice-convert', 'voice-create'].includes(String(record.scenarioType)) || !['completed', 'failed', 'canceled', 'timeout'].includes(String(record.status)))) localAppProjectionError('music recovery expiry state');
  return Object.freeze({
    ...projectJobFacts(record),
    ...(recoveryExpiresAt ? { recoveryExpiresAt } : {}),
    ...(musicGeneration ? { musicGeneration } : {}),
    ...(musicTranscription ? { musicTranscription } : {}),
    ...(voiceConversion ? { voiceConversion } : {}),
    ...(textAnnotation ? { textAnnotation } : {}),
    ...(audioSeparation ? { audioSeparation } : {}),
    ...(handLandmarks ? { handLandmarks } : {}),
    ...(speakerEmbedding ? { speakerEmbedding } : {}),
    ...(videoFaceSwapSummary ? { videoFaceSwapSummary } : {}),
    ...(faceTrackSummary ? { faceTrackSummary } : {}),
    ...(transcription ? { transcription } : {}),
    ...(interruption ? { interruption } : {}),
    ...(diagnostic ? { diagnostic } : {}),
    jobId: boundedProjectionText(record.jobId, 'scenario Job id', MAX_IDENTIFIER_BYTES),
    scenarioType: record.scenarioType,
    status: record.status,
    progressPercent: projectionInteger(record.progressPercent, 'scenario Job percent', 0, 100),
    progressCurrentStep: current,
    progressTotalSteps: total,
    reasonCode: optionalProjectionText(record.reasonCode, 'scenario Job reasonCode', 128),
    reasonDetail: optionalProjectionText(record.reasonDetail, 'scenario Job reasonDetail', 1024),
    artifacts,
    traceId: optionalProjectionText(record.traceId, 'scenario Job traceId', 512),
    createdAt: projectTimestamp(record.createdAt, 'scenario Job createdAt'),
    updatedAt: projectTimestamp(record.updatedAt, 'scenario Job updatedAt'),
  }) as NimiLocalAppScenarioJob;
}

const SUBMISSION_OUTCOMES = [undefined, 'not-dispatched', 'unknown', 'accepted', 'rejected'] as const;
const STOP_OUTCOMES = [undefined, 'not-dispatched', 'confirmed', 'unconfirmed'] as const;

function localJobFactsFromRuntime(job: LocalAppScenarioJob): Pick<NimiLocalAppScenarioJob, 'submissionOutcome' | 'stopOutcome'> {
  const submission = job.submissionOutcome ?? 0;
  const stop = job.stopOutcome ?? 0;
  if (!Number.isInteger(submission) || submission < 0 || submission >= SUBMISSION_OUTCOMES.length
    || !Number.isInteger(stop) || stop < 0 || stop >= STOP_OUTCOMES.length) localAppProjectionError('Job outcome enum');
  return { ...(submission ? { submissionOutcome: SUBMISSION_OUTCOMES[submission] } : {}), ...(stop ? { stopOutcome: STOP_OUTCOMES[stop] } : {}) };
}

function projectJobFacts(record: Record<string, unknown>): Pick<NimiLocalAppScenarioJob, 'submissionOutcome' | 'stopOutcome'> {
  const submission = record.submissionOutcome as NimiLocalAppScenarioJob['submissionOutcome'];
  const stop = record.stopOutcome as NimiLocalAppScenarioJob['stopOutcome'];
  if (!SUBMISSION_OUTCOMES.includes(submission) || !STOP_OUTCOMES.includes(stop)) localAppProjectionError('Job outcome enum');
  if (record.status !== 'canceled' && stop !== undefined) localAppProjectionError('uncanceled Job stop facts');
  if (submission !== undefined) {
    const valid = record.status === 'submitted' || record.status === 'queued' ? submission === 'not-dispatched'
      : record.status === 'running' ? submission === 'unknown' || submission === 'accepted'
      : record.status === 'completed' ? submission === 'accepted'
      : record.status === 'timeout' ? submission !== 'rejected'
      : record.status === 'canceled' ? submission === 'not-dispatched' ? stop === 'not-dispatched'
        : submission === 'unknown' ? stop === 'unconfirmed' : stop === 'confirmed' || stop === 'unconfirmed'
      : record.status === 'failed';
    if (!valid) localAppProjectionError('Job outcome combination');
    if (record.reasonCode === 'ai-provider-task-canceled' && (record.status !== 'canceled' || submission !== 'accepted' || stop !== 'confirmed')) localAppProjectionError('provider cancellation facts');
    if (record.reasonCode === 'ai-provider-task-expired' && (record.status !== 'timeout' || submission !== 'accepted')) localAppProjectionError('provider expiration facts');
  }
  return { ...(submission !== undefined ? { submissionOutcome: submission } : {}), ...(stop !== undefined ? { stopOutcome: stop } : {}) };
}

function projectJobObservationIssue(value: unknown): NonNullable<NimiLocalAppScenarioJobGetResult['observationIssue']> {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['reasonCode', 'observedAt'], 'Job observation issue');
  const reasonCode = boundedProjectionText(record.reasonCode, 'observation reason', 128);
  if (runtimeReasonCode(reasonCode) === RuntimeReasonCode.REASON_CODE_UNSPECIFIED) localAppProjectionError('observation reason');
  const observedAt = projectTimestamp(record.observedAt, 'observation timestamp');
  if (!observedAt) localAppProjectionError('observation timestamp');
  return Object.freeze({ reasonCode, observedAt });
}

function projectFaceTrackSummary(value: unknown): NimiLocalAppFaceTrackSummary {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['frameCount', 'trackedCount', 'durationMs'], 'face tracking summary');
  const frameCount = projectionInteger(record.frameCount, 'video frames', 1, 0xffff_ffff);
  const trackedCount = projectionInteger(record.trackedCount, 'tracked frames', 1, frameCount);
  const durationMs = projectionInteger(record.durationMs, 'video duration', 1, Number.MAX_SAFE_INTEGER);
  return Object.freeze({ frameCount, trackedCount, durationMs });
}

function projectVideoFaceSwapSummary(value: unknown): NimiLocalAppVideoFaceSwapSummary {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['totalFrames', 'transformedFrames', 'preservedFrames', 'durationUs', 'frameRate', 'audioPreserved'], 'video face replacement summary');
  const totalFrames = projectionInteger(record.totalFrames, 'video total frames', 1, 9000);
  const transformedFrames = projectionInteger(record.transformedFrames, 'video transformed frames', 0, totalFrames);
  const preservedFrames = projectionInteger(record.preservedFrames, 'video preserved frames', 0, totalFrames);
  const frameRate = projectionInteger(record.frameRate, 'video frame rate', 24, 30);
  if (transformedFrames + preservedFrames !== totalFrames || ![24, 25, 30].includes(frameRate) || typeof record.audioPreserved !== 'boolean') localAppProjectionError('video face replacement counts or format');
  return Object.freeze({ totalFrames, transformedFrames, preservedFrames, durationUs: projectionInteger(record.durationUs, 'video duration', 1, 300000000), frameRate: frameRate as 24 | 25 | 30, audioPreserved: record.audioPreserved });
}

function projectArtifacts(
  value: unknown,
  validatedAlignments?: ReadonlyMap<object, NonNullable<NimiLocalAppScenarioArtifact['speechAlignment']>>,
): readonly NimiLocalAppScenarioArtifact[] {
  if (!Array.isArray(value) || value.length > 16) localAppProjectionError('scenario artifacts');
  return Object.freeze(value.map((entry) => {
    const record = asRecord(entry);
    const hasSeed = Boolean(record && Object.hasOwn(record, 'seed'));
    const hasAlignment = Boolean(record && Object.hasOwn(record, 'speechAlignment'));
    assertExactProjectionKeys(record, [
      'artifactId', 'mimeType', 'bytes', 'sizeBytes', 'sha256', 'durationMs',
      'width', 'height', 'sampleRateHz', 'channels', ...(record && Object.hasOwn(record, 'frameCount') ? ['frameCount'] : []), ...(hasSeed ? ['seed'] : []), ...(record && Object.hasOwn(record, 'artifactRole') ? ['artifactRole'] : []), ...(hasAlignment ? ['speechAlignment'] : []),
    ], 'scenario artifact');
    const bytes = validateProjectionBytes(record.bytes, 'scenario artifact bytes');
    const sizeBytes = projectionInteger(record.sizeBytes, 'scenario artifact sizeBytes', 0, Number.MAX_SAFE_INTEGER);
    if (bytes.byteLength > 0 && bytes.byteLength !== sizeBytes) localAppProjectionError('scenario artifact byte size');
    const mimeType = mimeProjection(record.mimeType);
    const artifactRole = record.artifactRole;
    if (artifactRole !== undefined && artifactRole !== 'primary' && artifactRole !== 'preview') {
      localAppProjectionError('scenario artifact role');
    }
    const seed = hasSeed
      ? projectionInteger(record.seed, 'scenario artifact seed', 0, 2_147_483_647)
      : undefined;
    if (hasSeed && !mimeType.startsWith('image/')) localAppProjectionError('scenario artifact seed mime');
    if (hasAlignment && !mimeType.startsWith('audio/')) localAppProjectionError('speech alignment requires audio');
    const speechAlignment = hasAlignment
      ? ((record.speechAlignment && typeof record.speechAlignment === 'object' ? validatedAlignments?.get(record.speechAlignment) : undefined)
        ?? projectLocalAppSpeechAlignment(record.speechAlignment))
      : undefined;
    const frameCount = record.frameCount === undefined ? undefined : projectionInteger(record.frameCount, 'audio frame count', 1, Number.MAX_SAFE_INTEGER);
    if (frameCount !== undefined && (!mimeType.startsWith('audio/') || !(Number(record.sampleRateHz) > 0) || !(Number(record.channels) > 0))) localAppProjectionError('audio frame count requires an audio format');
    return Object.freeze({
      artifactId: boundedProjectionText(record.artifactId, 'scenario artifact id', MAX_IDENTIFIER_BYTES),
      mimeType,
      ...(artifactRole ? { artifactRole } : {}),
      bytes,
      sizeBytes,
      sha256: optionalProjectionText(record.sha256, 'scenario artifact sha256', 128),
      durationMs: projectionInteger(record.durationMs, 'scenario artifact durationMs', 0, Number.MAX_SAFE_INTEGER),
      width: projectionInteger(record.width, 'scenario artifact width', 0, Number.MAX_SAFE_INTEGER),
      height: projectionInteger(record.height, 'scenario artifact height', 0, Number.MAX_SAFE_INTEGER),
      sampleRateHz: projectionInteger(record.sampleRateHz, 'scenario artifact sampleRateHz', 0, Number.MAX_SAFE_INTEGER),
      channels: projectionInteger(record.channels, 'scenario artifact channels', 0, Number.MAX_SAFE_INTEGER),
      ...(frameCount !== undefined ? { frameCount } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(speechAlignment ? { speechAlignment } : {}),
    });
  }));
}

async function* artifactChunks(body: NimiLocalAppArtifactStreamInput['body'], signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  signal?.throwIfAborted();
  if (isNimiLocalAppByteView(body)) {
    yield* splitArtifactChunk(body, signal);
    return;
  }
  const stream = typeof Blob !== 'undefined' && body instanceof Blob ? body.stream() : body;
  if (typeof ReadableStream !== 'undefined' && stream instanceof ReadableStream) {
    const reader = stream.getReader();
    const onAbort = () => { void reader.cancel().catch(() => undefined); };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        signal?.throwIfAborted();
        if (done) return;
        yield* splitArtifactChunk(value, signal);
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  if (!body || !(Symbol.asyncIterator in Object(body))) invalidAIInput('Artifact stream requires a byte source');
  const iterator = (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  let finished = false;
  try {
    while (true) {
      signal?.throwIfAborted();
      const next = signal ? await readArtifactChunk(iterator, signal) : await iterator.next();
      signal?.throwIfAborted();
      if (next.done) {
        finished = true;
        return;
      }
      yield* splitArtifactChunk(next.value, signal);
    }
  } finally {
    if (!finished) {
      const release = Promise.resolve().then(() => iterator.return?.());
      // An async generator can queue return() behind its outstanding read.
      if (signal?.aborted) void release.catch(() => undefined);
      else await release;
    }
  }
}

function readArtifactChunk(iterator: AsyncIterator<Uint8Array>, signal: AbortSignal): Promise<IteratorResult<Uint8Array>> {
  let onAbort: () => void;
  return new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    iterator.next().then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', onAbort));
}

function* splitArtifactChunk(bytes: Uint8Array, signal?: AbortSignal): Generator<Uint8Array> {
  if (!isNimiLocalAppByteView(bytes)) invalidAIInput('Artifact stream chunks must contain bytes');
  const limit = 1024 * 1024;
  for (let offset = 0; offset < bytes.length; offset += limit) {
    signal?.throwIfAborted();
    yield bytes.subarray(offset, offset + limit);
  }
  signal?.throwIfAborted();
}

function projectArtifactUpload(
  value: unknown,
  expectedSize: number | undefined,
  expectedMimeType: NimiLocalAppArtifactUploadMime,
  preparation?: NimiLocalAppCanonicalAudioPreparation,
): NimiLocalAppArtifactUploadResult {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['artifactId', 'sizeBytes', 'mimeType', ...(preparation ? ['audioInfo', 'expiresAt'] : expectedMimeType === 'text/vnd.abc' ? ['expiresAt'] : [])], 'artifact upload result');
  assertNoAuthorityMaterial(record);
  const artifactId = projectionText(record.artifactId, 'artifact upload artifactId');
  const maxBytes = preparation ? 512 * 1024 * 1024
    : expectedSize === undefined && expectedMimeType.startsWith('video/') ? 256 * 1024 * 1024
    : expectedSize === undefined && expectedMimeType.startsWith('audio/') ? 64 * 1024 * 1024
    : MAX_ARTIFACT_BYTES;
  if (utf8Length(artifactId) > MAX_IDENTIFIER_BYTES
    || typeof record.sizeBytes !== 'number' || !Number.isSafeInteger(record.sizeBytes)
    || record.sizeBytes < 1 || record.sizeBytes > maxBytes
    || record.mimeType !== (preparation ? 'audio/wav' : expectedMimeType)
    || !isArtifactUploadMime(record.mimeType)) {
    localAppProjectionError('artifact upload result');
  }
  if (!preparation) {
    if ((expectedSize !== undefined && record.sizeBytes !== expectedSize) || record.audioInfo !== undefined) localAppProjectionError('artifact upload result');
    if (expectedMimeType === 'text/vnd.abc') {
      const expiresAt = projectTimestamp(record.expiresAt, 'score expiry');
      if (!expiresAt || Number(record.sizeBytes) > 1048576) localAppProjectionError('score expiry or size');
      return Object.freeze({ artifactId, sizeBytes: record.sizeBytes as number, mimeType: record.mimeType, expiresAt });
    }
    return Object.freeze({ artifactId, sizeBytes: record.sizeBytes as number, mimeType: record.mimeType });
  }
  const audio = asRecord(record.audioInfo);
  const expiresAt = projectTimestamp(record.expiresAt, 'canonical audio expiry');
  if (!expiresAt) localAppProjectionError('canonical audio expiry');
  assertExactProjectionKeys(audio, ['sampleRateHz', 'channels', 'frameCount', 'durationMs'], 'canonical audio facts');
  const sampleRateHz = projectionInteger(audio.sampleRateHz, 'sampleRateHz', 8000, 96000);
  const channels = projectionInteger(audio.channels, 'channels', 1, 2);
  const frameCount = projectionInteger(audio.frameCount, 'frameCount', 1, sampleRateHz * 600);
  const durationMs = projectionInteger(audio.durationMs, 'durationMs', 0, 600000);
  if (durationMs !== Math.floor(frameCount * 1000 / sampleRateHz)
    || Number(record.sizeBytes) < frameCount * channels * 4 + 44
    || (preparation.targetSampleRateHz !== undefined && preparation.targetSampleRateHz !== sampleRateHz)
    || (preparation.channelMode === 'MONO_TO_STEREO' && channels !== 2)
    || (preparation.channelMode === 'STEREO_TO_MONO' && channels !== 1)) {
    localAppProjectionError('canonical audio facts');
  }
  return Object.freeze({ artifactId, sizeBytes: record.sizeBytes as number, mimeType: record.mimeType,
    expiresAt,
    audioInfo: Object.freeze({ sampleRateHz, channels, frameCount, durationMs }) });
}

// @nimi-authority: rule.nimi.runtime.ai-provider.canonical-audio-upload
function prepareArtifactUploadInput(input: NimiLocalAppArtifactUploadInput): NimiLocalAppArtifactUploadShellInput {
  assertExactKeys(input, ['bytes', 'source', 'mimeType', 'audioPreparation'], 'artifact upload input');
  assertNoAuthorityMaterial(input);
  if (!isArtifactUploadMime(input.mimeType) || (input.bytes !== undefined) === (input.source !== undefined)) {
    invalidAIInput('artifact upload requires exactly one source');
  }
  let source: NimiLocalAppArtifactUploadSource | undefined;
  if (input.source !== undefined) {
    if (!input.source || typeof input.source !== 'object') invalidAIInput('artifact source is invalid');
    if (input.source.kind === 'app-asset') {
      assertExactKeys(input.source, ['kind', 'relativePath'], 'artifact source');
      const relativePath = input.source.relativePath;
      if (typeof relativePath !== 'string' || !relativePath || utf8Length(relativePath) > 4096 || relativePath.includes('\0')) invalidAIInput('artifact source path is invalid');
      source = { kind: 'app-asset', relativePath };
    } else if (input.source.kind === 'artifact') {
      assertExactKeys(input.source, ['kind', 'artifactId'], 'artifact source');
      source = { kind: 'artifact', artifactId: boundedIdentifier(input.source.artifactId, 'artifactId') };
    } else invalidAIInput('artifact source kind is invalid');
  } else {
    if (input.mimeType !== 'text/vnd.abc') invalidAIInput('Use uploadStream for media bytes');
    if (!isNimiLocalAppByteView(input.bytes) || !input.bytes.byteLength || input.bytes.byteLength > 1048576 || input.audioPreparation !== undefined) {
      invalidAIInput('ABC requires inline bytes up to 1 MiB');
    }
    return { mimeType: 'text/vnd.abc', bytes: copyNimiLocalAppBytes(input.bytes) };
  }
  if (input.mimeType === 'text/vnd.abc') invalidAIInput('ABC requires inline bytes');
  let audioPreparation: NimiLocalAppCanonicalAudioPreparation | undefined;
  if (input.audioPreparation !== undefined) {
    const candidate = input.audioPreparation;
    if (!candidate || typeof candidate !== 'object') invalidAIInput('audio preparation is invalid');
    assertExactKeys(candidate, ['profile', 'targetSampleRateHz', 'channelMode'], 'audio preparation');
    if (candidate.profile !== 'canonical-pcm-v1' || !['audio/wav', 'audio/mpeg', 'audio/flac'].includes(input.mimeType)
      || (candidate.targetSampleRateHz !== undefined && (!Number.isInteger(candidate.targetSampleRateHz) || candidate.targetSampleRateHz < 8000 || candidate.targetSampleRateHz > 96000 || input.mimeType !== 'audio/wav'))
      || (candidate.channelMode !== undefined && !['PRESERVE', 'MONO_TO_STEREO', 'STEREO_TO_MONO'].includes(candidate.channelMode))) {
      invalidAIInput('audio preparation is unsupported');
    }
    audioPreparation = { profile: 'canonical-pcm-v1',
      ...(candidate.targetSampleRateHz !== undefined ? { targetSampleRateHz: candidate.targetSampleRateHz } : {}),
      ...(candidate.channelMode !== undefined ? { channelMode: candidate.channelMode } : {}) };
  }
  if (source.kind === 'artifact') {
    if (!audioPreparation || input.mimeType !== 'audio/wav') invalidAIInput('artifact source requires canonical WAV preparation');
    return { mimeType: input.mimeType, source, audioPreparation };
  }
  return { mimeType: input.mimeType, source, ...(audioPreparation ? { audioPreparation } : {}) };
}

// Shared protected-carrier validation; this projects no ownership or readiness.
export function validateNimiLocalAppArtifactUploadShellInput(value: unknown): NimiLocalAppArtifactUploadShellInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidAIInput('artifact upload input is invalid');
  const record = value as Record<string, unknown>;
  if (record.bytes !== undefined && !isNimiLocalAppByteView(record.bytes)) invalidAIInput('artifact upload bytes are invalid');
  return prepareArtifactUploadInput(record as NimiLocalAppArtifactUploadInput);
}

export function validateNimiLocalAppArtifactUploadResult(value: unknown, input: NimiLocalAppArtifactUploadShellInput): NimiLocalAppArtifactUploadResult {
  return projectArtifactUpload(value, input.bytes?.byteLength, input.mimeType, input.audioPreparation);
}

function isArtifactUploadMime(value: unknown): value is NimiLocalAppArtifactUploadMime {
  return artifactUploadMimes.some(mime => mime === value);
}

function projectArtifactRead(value: unknown): { readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number } {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['bytes', 'mimeType', 'sizeBytes'], 'artifact read');
  const bytes = validateProjectionBytes(record.bytes, 'artifact read bytes');
  const sizeBytes = projectionInteger(record.sizeBytes, 'artifact read sizeBytes', 0, MAX_ARTIFACT_BYTES);
  if (bytes.byteLength !== sizeBytes) localAppProjectionError('artifact read byte size');
  return Object.freeze({ bytes, mimeType: mimeProjection(record.mimeType), sizeBytes });
}

function projectScenarioJobEvent(value: unknown): NimiLocalAppScenarioJobEvent {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['eventType', 'sequence', 'traceId', 'timestamp', 'job'], 'scenario Job event');
  if (!LOCAL_JOB_STATUSES.includes(record.eventType as never) || !/^[1-9][0-9]*$/u.test(String(record.sequence))) localAppProjectionError('scenario Job event');
  return Object.freeze({
    eventType: record.eventType,
    sequence: String(record.sequence),
    traceId: optionalProjectionText(record.traceId, 'scenario Job event traceId', 512),
    timestamp: projectTimestamp(record.timestamp, 'scenario Job event timestamp'),
    job: projectScenarioJob(record.job),
  }) as NimiLocalAppScenarioJobEvent;
}

function projectVoiceAsset(value: unknown): NimiLocalAppVoiceAsset {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['voiceAssetId', 'creationSource', 'status', 'createdAt', 'updatedAt', 'expiresAt'], 'voice asset');
  if (!['reference-audio', 'text-description'].includes(String(record.creationSource))
    || !['active', 'expired', 'deleted', 'failed'].includes(String(record.status))) localAppProjectionError('voice asset enum');
  return Object.freeze({
    voiceAssetId: boundedProjectionText(record.voiceAssetId, 'voice asset id', MAX_IDENTIFIER_BYTES),
    creationSource: record.creationSource,
    status: record.status,
    createdAt: projectTimestamp(record.createdAt, 'voice asset createdAt'),
    updatedAt: projectTimestamp(record.updatedAt, 'voice asset updatedAt'),
    expiresAt: projectTimestamp(record.expiresAt, 'voice asset expiresAt'),
  }) as NimiLocalAppVoiceAsset;
}

function projectVoiceAssetReference(value: unknown): { readonly kind: 'voice_asset_id'; readonly voiceAssetId: string } {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['kind', 'voiceAssetId'], 'voice asset reference');
  if (record.kind !== 'voice_asset_id') localAppProjectionError('voice asset reference kind');
  return Object.freeze({
    kind: 'voice_asset_id',
    voiceAssetId: boundedProjectionText(record.voiceAssetId, 'voice asset reference id', MAX_IDENTIFIER_BYTES),
  });
}

function projectVoiceAssetsList(value: unknown): { readonly assets: readonly NimiLocalAppVoiceAsset[]; readonly nextPageToken: string } {
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['assets', 'nextPageToken'], 'voice asset list');
  if (!Array.isArray(record.assets) || record.assets.length > 200
    || typeof record.nextPageToken !== 'string' || !/^[0-9]{0,10}$/u.test(record.nextPageToken)) localAppProjectionError('voice asset list');
  return Object.freeze({ assets: Object.freeze(record.assets.map(projectVoiceAsset)), nextPageToken: record.nextPageToken });
}

function projectRuntimeLocalAppVoiceAsset(asset: LocalAppVoiceAsset): NimiLocalAppVoiceAsset {
  return {
    voiceAssetId: asset.voiceAssetId,
    creationSource: localVoiceCreationSource(asset.creationSource),
    status: localVoiceAssetStatus(asset.status),
    createdAt: plainRuntimeTimestamp(asset.createdAt),
    updatedAt: plainRuntimeTimestamp(asset.updatedAt),
    expiresAt: plainRuntimeTimestamp(asset.expiresAt),
  };
}

function runtimeLocalTextPart(part: NimiLocalAppTextPart): ChatContentPart {
  if (part.type === 'text') return { type: ChatContentPartType.TEXT, content: { oneofKind: 'text', text: part.text } };
  if (part.type === 'image-url') return { type: ChatContentPartType.IMAGE_URL, content: { oneofKind: 'imageUrl', imageUrl: { url: part.url, detail: '' } } };
  return {
    type: ChatContentPartType.ARTIFACT_REF,
    content: { oneofKind: 'artifactRef', artifactRef: { artifactId: part.artifactId, mimeType: part.mediaType, displayName: part.displayName ?? '' } },
  };
}

function runtimeTextTurnSpec(input: NimiLocalAppTextTurnSpecInput): LocalAppTextTurnSpec {
  const messages = input.messages.map((message) => {
    if (message.parts?.length) return { role: message.role, text: '', turnItems: [], parts: message.parts.map(runtimeLocalTextPart) };
    const [projected] = toRuntimeMessages([{
      role: message.role,
      content: message.turnItems?.length || message.role === 'assistant' ? [] : [{ type: 'text' as const, text: message.text }],
      turnItems: message.turnItems?.length ? message.turnItems.map((item) => item.type === 'output'
        ? { ...item, output: localAppTextOutputToModel(item.output) } : item) : message.role === 'assistant'
        ? [{ type: 'output' as const, output: { type: 'text' as const, text: message.text } }] : undefined,
    }]);
    return { role: message.role, text: projected!.content, turnItems: projected!.turnItems, parts: [] };
  });
  const choice = input.toolChoice;
  const format = input.responseFormat;
  return {
    messages,
    tools: toRuntimeTools(input.tools),
    ...(input.reasoning === undefined ? {} : { reasoning: toRuntimeReasoningConfig(input.reasoning, (detail) => localAppError(detail, 'SDK_LOCAL_APP_INPUT_INVALID', 'provide_admitted_local_app_text_input')) }),
    toolChoice: choice === 'none' ? ToolChoiceMode.NONE : choice === 'auto' ? ToolChoiceMode.AUTO
      : choice === 'required' ? ToolChoiceMode.REQUIRED : choice ? ToolChoiceMode.TOOL : ToolChoiceMode.UNSPECIFIED,
    toolChoiceName: typeof choice === 'object' ? choice.name : '',
    responseFormat: format ? {
      kind: format.type === 'json-schema' ? ResponseFormatKind.JSON_SCHEMA : format.type === 'json-object' ? ResponseFormatKind.JSON_OBJECT : ResponseFormatKind.TEXT,
      jsonSchema: format.schema ? toRuntimeStruct(format.schema) : undefined,
      schemaName: format.name ?? '', schemaDescription: format.description ?? '', strict: format.strict ?? false,
    } : undefined,
    ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
    ...(input.topP === undefined ? {} : { topP: input.topP }),
    ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
    ...(input.topK === undefined ? {} : { topK: input.topK }),
    ...(input.presencePenalty === undefined ? {} : { presencePenalty: input.presencePenalty }),
    ...(input.frequencyPenalty === undefined ? {} : { frequencyPenalty: input.frequencyPenalty }),
    stop: input.stop === undefined ? [] : [...input.stop],
    ...(input.seed === undefined ? {} : { seed: String(input.seed) }),
  };
}

function runtimeTextTurnRequest(input: NimiLocalAppTextTurnInput): StreamLocalAppTextTurnRequest {
  const selection = toRuntimeAppAIConfigSelection(input.selection);
  const routePolicy = toRuntimeRoutePolicyConstraint(input.routePolicy);
  return {
    spec: runtimeTextTurnSpec(input),
    timeoutMs: input.timeoutMs ?? 0,
    ...(selection ? { selection } : {}),
    routePolicy,
  };
}

function runtimeTokenUsage(usage: { readonly inputTokens: string; readonly outputTokens: string }): NimiUsage {
  return {
    promptTokens: Number(usage.inputTokens), completionTokens: Number(usage.outputTokens),
    totalTokens: Number(usage.inputTokens) + Number(usage.outputTokens),
  };
}

function projectTokenUsage(value: unknown): NimiUsage {
  const usage = asRecord(value);
  assertExactProjectionKeys(usage, ['promptTokens', 'completionTokens', 'totalTokens'], 'token usage');
  const promptTokens = projectionInteger(usage.promptTokens, 'prompt tokens', 0, Number.MAX_SAFE_INTEGER);
  const completionTokens = projectionInteger(usage.completionTokens, 'completion tokens', 0, Number.MAX_SAFE_INTEGER);
  const totalTokens = projectionInteger(usage.totalTokens, 'total tokens', 0, Number.MAX_SAFE_INTEGER);
  if (totalTokens !== promptTokens + completionTokens) localAppProjectionError('total tokens');
  return Object.freeze({ promptTokens, completionTokens, totalTokens });
}

function runtimeExecuteRequest(
  spec: NimiLocalAppScenarioExecuteShellSpec,
  options?: NimiLocalAppScenarioExecuteOptions,
): ExecuteLocalAppScenarioRequest {
  const timeoutMs = options?.timeoutMs ?? 0;
  const selection = toRuntimeAppAIConfigSelection(options?.selection);
  const routePolicy = toRuntimeRoutePolicyConstraint(options?.routePolicy);
  const envelope = {
    timeoutMs,
    ...(selection ? { selection } : {}),
    routePolicy,
  };
  if (spec.type === 'text-generate') {
    return { spec: { oneofKind: 'textGenerate', textGenerate: runtimeTextTurnSpec(spec) }, ...envelope };
  }
  if (spec.type === 'text-rerank') {
    const textRerank = {
      query: spec.query,
      documents: [...(spec.documents ?? [])],
      imageArtifactIds: [...(spec.imageArtifactIds ?? [])],
    };
    return { spec: { oneofKind: 'textRerank', textRerank }, ...envelope };
  }
  if (spec.type === 'text-embed') {
    const textEmbed = {
      inputs: [...(spec.inputs ?? [])],
      imageArtifactIds: [...(spec.imageArtifactIds ?? [])],
      purpose: spec.purpose === 'retrieval-document' ? TextEmbedPurpose.RETRIEVAL_DOCUMENT
        : spec.purpose === 'retrieval-query' ? TextEmbedPurpose.RETRIEVAL_QUERY : TextEmbedPurpose.UNSPECIFIED,
      ...(spec.dimensions !== undefined ? { dimensions: spec.dimensions } : {}),
    };
    return { spec: { oneofKind: 'textEmbed', textEmbed }, ...envelope };
  }
  if (spec.type === 'text-decide') {
    return { spec: { oneofKind: 'textDecide', textDecide: runtimeTextDecideSpec(spec) }, ...envelope };
  }
  return invalidAIInput('unsupported synchronous Scenario spec');
}

function runtimeLocalJobSpec(
  spec: NimiLocalAppScenarioJobSpec,
): SubmitLocalAppScenarioJobRequest['spec'] {
  switch (spec.type) {
    case 'video-face-swap':
      return { oneofKind: 'videoFaceSwap', videoFaceSwap: { referenceImageArtifactId: spec.referenceImageArtifactId, targetVideoArtifactId: spec.targetVideoArtifactId, noFacePolicy: spec.noFacePolicy === 'fail' ? FaceSwapNoFacePolicy.FAIL : FaceSwapNoFacePolicy.PRESERVE_FRAME } };
    case 'image-face-swap':
      return { oneofKind: 'imageFaceSwap', imageFaceSwap: { referenceImageArtifactId: spec.referenceImageArtifactId, targetImageArtifactId: spec.targetImageArtifactId } };
    case 'video-portrait-animate':
      return {oneofKind:'videoPortraitAnimate', videoPortraitAnimate:{inputs:spec.inputs.map(item=>toRuntimeMediaInputItem(item,{fail:invalidAIInput})),text:spec.text??'',resolution:spec.resolution??'',timeline:[...(spec.timeline??[])]}};
    case 'video-transform':
      return {oneofKind:'videoTransform',videoTransform:{transformKind:transformOperations[spec.transformKind],inputs:spec.inputs.map(item=>toRuntimeMediaInputItem(item,{fail:invalidAIInput})),instruction:spec.instruction??'',text:spec.text??'',voiceRef:spec.voiceRef?runtimeVoiceReference(spec.voiceRef):undefined}};
    case 'image-upscale':
      return { oneofKind: 'imageUpscale', imageUpscale: { inputs: spec.inputs.map(item => toRuntimeMediaInputItem(item, { fail: invalidAIInput })), scale: spec.scale, targetResolution: '', seed: spec.seed === undefined ? undefined : String(spec.seed) } };
    case 'video-upscale':
      return { oneofKind: 'videoUpscale', videoUpscale: { inputs: spec.inputs.map(item => toRuntimeMediaInputItem(item, { fail: invalidAIInput })), scale: spec.scale ?? 0, targetResolution: spec.targetResolution ?? '', seed: spec.seed === undefined ? undefined : String(spec.seed) } };
    case 'document-layout':
      return { oneofKind: 'documentLayout', documentLayout: { imageArtifactId: spec.imageArtifactId } };
    case 'document-ocr':
      return { oneofKind: 'documentOcr', documentOcr: { imageArtifactId: spec.imageArtifactId, languages: [...spec.languages] } };
    case 'vision-hand-landmarks':
      return { oneofKind: 'visionHandLandmarks', visionHandLandmarks: { imageArtifactId: spec.imageArtifactId } };
    case 'vision-head-reconstruct':
      return { oneofKind: 'visionHeadReconstruct', visionHeadReconstruct: {
        inputs: spec.inputs.map(item => toRuntimeMediaInputItem(item, { fail: invalidAIInput })),
      } };
    case 'vision-face-track':
      return { oneofKind: 'visionFaceTrack', visionFaceTrack: {
        inputs: spec.inputs.map(item => toRuntimeMediaInputItem(item, { fail: invalidAIInput })),
      } };
    case 'image-normal-map':
      return { oneofKind: 'imageNormalMap', imageNormalMap: { imageArtifactId: spec.imageArtifactId, convention: spec.convention === undefined ? NormalMapConvention.UNSPECIFIED : spec.convention === 'opengl' ? NormalMapConvention.OPENGL : NormalMapConvention.DIRECTX, strength: spec.strength } };
    case 'vision-locate':
      return { oneofKind: 'visionLocate', visionLocate: { imageArtifactId: spec.imageArtifactId, query: spec.query, geometry: spec.geometry === 'box' ? VisionLocateGeometry.BOX : VisionLocateGeometry.POINT } };
    case 'image-generate':
      return { oneofKind: 'imageGenerate', imageGenerate: runtimeImageSpec(spec) };
    case 'video-generate':
      return {
        oneofKind: 'videoGenerate',
        videoGenerate: {
          prompt: spec.prompt,
          negativePrompt: spec.negativePrompt,
          mode: runtimeVideoMode(spec.mode),
          inputs: spec.inputs.map((entry) => toRuntimeMediaInputItem(entry, { fail: invalidAIInput })),
          options: {
            resolution: spec.options.resolution,
            ratio: spec.options.ratio,
            ...(spec.options.durationSeconds === undefined ? {} : { durationSeconds: spec.options.durationSeconds }),
            ...(spec.options.frames === undefined ? {} : { frames: spec.options.frames }),
            ...(spec.options.fps === undefined ? {} : { fps: spec.options.fps }),
            ...(spec.options.seed === undefined ? {} : { seed: String(spec.options.seed) }),
            ...(spec.options.cameraFixed === undefined ? {} : { cameraFixed: spec.options.cameraFixed }),
            ...(spec.options.watermark === undefined ? {} : { watermark: spec.options.watermark }),
            ...(spec.options.generateAudio === undefined ? {} : { generateAudio: spec.options.generateAudio }),
            ...(spec.options.draft === undefined ? {} : { draft: spec.options.draft }),
            serviceTier: '',
            executionExpiresAfterSeconds: 0,
            ...(spec.options.returnLastFrame === undefined ? {} : { returnLastFrame: spec.options.returnLastFrame }),
          },
        },
      };
    case 'speech-synthesize':
      return {
        oneofKind: 'speechSynthesize',
        speechSynthesize: {
          text: spec.text,
          language: spec.language,
          audioFormat: spec.audioFormat,
          ...(spec.sampleRateHz === undefined ? {} : { sampleRateHz: spec.sampleRateHz }),
          ...(spec.speed === undefined ? {} : { speed: spec.speed }),
          ...(spec.pitch === undefined ? {} : { pitch: spec.pitch }),
          ...(spec.volume === undefined ? {} : { volume: spec.volume }),
          emotion: spec.emotion,
          ...(spec.voiceRef === null ? {} : { voiceRef: runtimeVoiceReference(spec.voiceRef) }),
          timingMode: runtimeSpeechTimingMode(spec.timingMode),
          ...(spec.voiceRenderHints === null ? {} : { voiceRenderHints: { ...spec.voiceRenderHints } }),
          inputs: (spec.inputs ?? []).map((entry) => toRuntimeMediaInputItem(entry, { defaultMediaKind: 'audio', fail: invalidAIInput })),
        },
      };
    case 'text-annotate':
      return { oneofKind: 'textAnnotate', textAnnotate: { language: spec.language, texts: [...spec.texts] } };
    case 'audio-speaker-embed':
      return {
        oneofKind: 'audioSpeakerEmbed',
        audioSpeakerEmbed: {
          mimeType: spec.mimeType,
          inputs: spec.inputs.map((entry) => toRuntimeMediaInputItem(entry, { defaultMediaKind: 'audio', fail: invalidAIInput })),
        },
      };
    case 'audio-separate':
      return {
        oneofKind: 'audioSeparate',
        audioSeparate: {
          mimeType: spec.mimeType,
          includeInstrumentParts: spec.includeInstrumentParts ?? false,
          inputs: spec.inputs.map((entry) => toRuntimeMediaInputItem(entry, { defaultMediaKind: 'audio', fail: invalidAIInput })),
        },
      };
    case 'speech-transcribe':
      return {
        oneofKind: 'speechTranscribe',
        speechTranscribe: {
          mimeType: spec.mimeType,
          language: spec.language,
          ...(spec.timestamps === undefined ? {} : { timestamps: spec.timestamps }),
          ...(spec.diarization === undefined ? {} : { diarization: spec.diarization }),
          ...(spec.speakerCount === undefined ? {} : { speakerCount: spec.speakerCount }),
          prompt: spec.prompt,
          responseFormat: spec.responseFormat,
          inputs: spec.inputs.map((entry) => toRuntimeMediaInputItem(entry, { defaultMediaKind: 'audio', fail: invalidAIInput })),
        },
      };
    case 'voice-create':
      if (spec.creationSource === 'reference-audio') {
        return {
          oneofKind: 'voiceCreate',
          voiceCreate: {
            source: {
              oneofKind: 'referenceAudio',
              referenceAudio: {
                languageHints: [...spec.languageHints],
                preferredName: spec.preferredName,
                text: spec.text,
              },
            },
            inputs: spec.inputs.map((entry) => toRuntimeMediaInputItem(entry, { defaultMediaKind: 'audio', fail: invalidAIInput })),
          },
        };
      }
      return {
        oneofKind: 'voiceCreate',
        voiceCreate: {
          source: {
            oneofKind: 'textDescription',
            textDescription: {
              instructionText: spec.instructionText,
              previewText: spec.previewText,
              language: spec.language,
              preferredName: spec.preferredName,
            },
          },
          inputs: [],
        },
      };
    case 'music-transcribe':
      return { oneofKind: 'musicTranscribe', musicTranscribe: runtimeMusicTranscribeSpec(spec) };
    case 'audio-voice-convert':
      return { oneofKind: 'audioVoiceConvert', audioVoiceConvert: runtimeVoiceConvertSpec(spec) };
    case 'music-generate':
      return {
        oneofKind: 'musicGenerate',
        musicGenerate: runtimeMusicGenerateSpec(spec),
      };
    case 'sound-effect-generate':
      return { oneofKind: 'soundEffectGenerate', soundEffectGenerate: {
        prompt: spec.prompt, durationSeconds: spec.durationSeconds, loop: spec.loop ?? false, promptInfluence: spec.promptInfluence,
        timingCues: [...(spec.timingCues ?? [])],
      } };
    case 'world-generate': {
      const inputs: MediaInputItem[] = spec.image
        ? [{
            role: MediaInputRole.SOURCE,
            mediaKind: MediaKind.IMAGE,
            ref: { source: { oneofKind: 'artifactId', artifactId: spec.image.artifactId }, displayName: '' },
            attributes: {
              controlType: ImageControlType.UNSPECIFIED,
              transcriptText: '',
              worldProjection: spec.image.projection === 'ordinary' ? WorldImageProjection.ORDINARY : WorldImageProjection.EQUIRECTANGULAR_360,
              scoreFormat: MusicScoreFormat.UNSPECIFIED,
            },
          }]
        : [];
      return {
        oneofKind: 'worldGenerate',
        worldGenerate: {
          displayName: spec.displayName,
          textPrompt: spec.prompt ?? '',
          tags: [],
          seed: '0',
          inputs,
        },
      };
    }
  }
}

function runtimeImageSpec(spec: NimiLocalAppImageGenerateSpec) {
  return {
    prompt: spec.prompt,
    negativePrompt: spec.negativePrompt,
    ...(spec.n === undefined ? {} : { n: spec.n }),
    size: spec.size,
    aspectRatio: spec.aspectRatio,
    quality: spec.quality,
    style: spec.style,
    ...(spec.seed === undefined ? {} : { seed: String(spec.seed) }),
    ...(spec.strength === undefined ? {} : { strength: spec.strength }),
    complexity: spec.complexity ?? '',
    background: spec.background ?? '',
    outputFormat: spec.outputFormat ?? '',
    ...(spec.frameCount === undefined ? {} : { frameCount: spec.frameCount }),
    ...(spec.frameDurationMs === undefined ? {} : { frameDurationMs: spec.frameDurationMs }),
    inputs: (spec.inputs ?? []).map((entry) => toRuntimeMediaInputItem(entry, { defaultMediaKind: 'image', fail: invalidAIInput })),
  };
}

function runtimeVideoMode(value: Extract<NimiLocalAppScenarioJobSpec, { type: 'video-generate' }>['mode']): VideoMode {
  return ({
    't2v': VideoMode.T2V,
    'i2v-first-frame': VideoMode.I2V_FIRST_FRAME,
    'i2v-first-last': VideoMode.I2V_FIRST_LAST,
    'i2v-reference': VideoMode.I2V_REFERENCE,
  })[value];
}

function runtimeSpeechTimingMode(value: 'none' | 'word' | 'char'): SpeechTimingMode {
  return ({ none: SpeechTimingMode.NONE, word: SpeechTimingMode.WORD, char: SpeechTimingMode.CHAR })[value];
}

function runtimeVoiceReference(
  value: { readonly type: 'preset' | 'voice-asset'; readonly id: string },
): VoiceReference {
  return value.type === 'preset'
    ? {
        kind: VoiceReferenceKind.PRESET,
        reference: { oneofKind: 'presetVoiceId', presetVoiceId: value.id },
      }
    : {
        kind: VoiceReferenceKind.VOICE_ASSET,
        reference: { oneofKind: 'voiceAssetId', voiceAssetId: value.id },
      };
}

function projectRuntimeTextTurnEvent(event: StreamLocalAppTextTurnEvent): unknown {
  const base = { sequence: event.sequence, traceId: event.traceId };
  switch (event.payload.oneofKind) {
    case 'reasoningSummary':
      return { ...base, type: 'reasoning-summary', ...event.payload.reasoningSummary };
    case 'reasoningContinuity': {
      const carrier = event.payload.reasoningContinuity.carrier;
      if (!carrier) return localAppProjectionError('Runtime continuity carrier');
      return { ...base, type: 'reasoning-continuity', itemIndex: event.payload.reasoningContinuity.itemIndex,
        carrier: { ...carrier, payload: Array.from(carrier.payload) } };
    }
    case 'toolCall':
      if (!event.payload.toolCall.toolCall) return localAppProjectionError('Runtime tool call');
      return { ...base, type: 'tool-call', itemIndex: event.payload.toolCall.itemIndex, toolCall: toNimiToolCall(event.payload.toolCall.toolCall) };
    case 'delta':
      return { ...base, type: 'delta', text: event.payload.delta.text, itemIndex: event.payload.delta.itemIndex };
    case 'completed': {
      const { configuration, finishReason, usage } = event.payload.completed;
      return {
        ...base,
        type: 'completed',
        finishReason: runtimeFinishReason(finishReason),
        // Protobuf messages have a generated prototype. Pass their own fields
        // through the same plain-record capture validator as the native carrier.
        ...(configuration && {
          configuration: {
            slotId: configuration.slotId,
            revision: configuration.revision,
            ...(configuration.localLoadoutRef !== undefined && { localLoadoutRef: configuration.localLoadoutRef }),
            ...(configuration.localLoadoutRevision !== undefined && { localLoadoutRevision: configuration.localLoadoutRevision }),
          },
        }),
        ...(usage ? { usage: runtimeTokenUsage(usage) } : {}),
      };
    }
    case 'failed': {
      const diagnostic = projectRuntimeExecutionDiagnostic(event.payload.failed.diagnostic);
      return {
        ...base,
        type: 'failed',
        reasonCode: runtimeReasonToken(event.payload.failed.reasonCode),
        actionHint: event.payload.failed.actionHint,
        ...(event.payload.failed.interruption ? { interruption: localTextTurnInterruptionFromRuntime(event.payload.failed.interruption) } : {}),
        ...(diagnostic ? { diagnostic } : {}),
      };
    }
    default:
      return localAppProjectionError('text-turn Runtime event');
  }
}

function projectRuntimeScenarioExecuteResponse(response: ExecuteLocalAppScenarioResponse): unknown {
  switch (response.output.oneofKind) {
    case 'textGenerate':
      return { output: { type: 'text-generate', items: toNimiTextOutputItems(response.output.textGenerate.items).map(modelTextOutputToLocalApp), finishReason: runtimeFinishReason(response.output.textGenerate.finishReason), ...(response.output.textGenerate.usage ? { usage: runtimeTokenUsage(response.output.textGenerate.usage) } : {}) }, traceId: response.traceId };
    case 'textRerank':
      return { output: { type: 'text-rerank', results: response.output.textRerank.results }, traceId: response.traceId };
    case 'textEmbed':
      return {
        output: {
          type: 'text-embed',
          vectors: response.output.textEmbed.vectors.map((vector) => [...vector.values]),
          spaceId: response.output.textEmbed.spaceId,
          ...(response.output.textEmbed.usage ? { usage: runtimeTokenUsage(response.output.textEmbed.usage) } : {}),
        },
        traceId: response.traceId,
      };
    case 'textDecide':
      return { output: localTextDecideOutputFromRuntime(response.output.textDecide), traceId: response.traceId };
    default:
      return localAppProjectionError('scenario Runtime output');
  }
}

function projectRuntimeLocalJob(job: LocalAppScenarioJob): unknown {
  const interruption = localInterruptionFromRuntime(job.interruption);
  const diagnostic = projectRuntimeExecutionDiagnostic(job.diagnostic);
  return {
    ...localJobFactsFromRuntime(job),
    ...(job.videoFaceSwapSummary ? { videoFaceSwapSummary: { ...job.videoFaceSwapSummary, durationUs: runtimeSafeInteger(job.videoFaceSwapSummary.durationUs, 'video duration') } } : {}),
    ...(job.faceTrackSummary ? { faceTrackSummary: { ...job.faceTrackSummary, durationMs: runtimeSafeInteger(job.faceTrackSummary.durationMs, 'video duration') } } : {}),
    ...(interruption ? { interruption } : {}),
    ...(diagnostic ? { diagnostic } : {}),
    jobId: job.jobId,
    scenarioType: runtimeScenarioTypeName(job.scenarioType),
    status: runtimeJobStatusName(job.status),
    progressPercent: job.progressPercent,
    progressCurrentStep: job.progressCurrentStep,
    progressTotalSteps: job.progressTotalSteps,
    reasonCode: runtimeReasonToken(job.reasonCode),
    reasonDetail: job.reasonDetail,
    artifacts: job.artifacts.map(projectRuntimeLocalArtifact),
    traceId: job.traceId,
    createdAt: plainRuntimeTimestamp(job.createdAt),
    updatedAt: plainRuntimeTimestamp(job.updatedAt),
    ...(job.recoveryExpiresAt ? { recoveryExpiresAt: plainRuntimeTimestamp(job.recoveryExpiresAt) } : {}),
    ...(job.textAnnotation ? { textAnnotation: copyTextAnnotationResult(job.textAnnotation) } : {}),
    ...(job.handLandmarks ? { handLandmarks: {
      imageArtifactId: job.handLandmarks.imageArtifactId, width: job.handLandmarks.width, height: job.handLandmarks.height,
      hands: job.handLandmarks.hands.map(hand => ({ joints: hand.joints.map(({ x, y }) => ({ x, y })) })),
    } } : {}),
    ...(job.speakerEmbedding ? { speakerEmbedding: validateNimiLocalAppSpeakerEmbedding({ vector: job.speakerEmbedding.vector?.values, spaceId: job.speakerEmbedding.spaceId }) } : {}),
    ...(job.audioSeparation ? { audioSeparation: localAudioSeparation(job.audioSeparation) } : {}),
    ...(job.musicGeneration ? { musicGeneration: localMusicGeneration(job.musicGeneration) } : {}),
    ...(job.musicTranscription ? { musicTranscription: localMusicTranscription(job.musicTranscription) } : {}),
    ...(job.voiceConversion ? { voiceConversion: localVoiceConversion(job.voiceConversion) } : {}),
    ...(job.transcription ? { transcription: localTranscriptionFromRuntime(job.transcription) } : {}),
  };
}

function projectRuntimeLocalArtifact(
  artifact: LocalAppScenarioJob['artifacts'][number],
): unknown {
  return {
    artifactId: artifact.artifactId,
    mimeType: artifact.mimeType,
    ...(artifact.artifactRole ? { artifactRole: artifact.artifactRole === 1 ? 'primary' : artifact.artifactRole === 2 ? 'preview' : 'invalid' } : {}),
    bytes: artifact.bytes,
    sizeBytes: runtimeSafeInteger(artifact.sizeBytes, 'scenario artifact size'),
    sha256: artifact.sha256,
    durationMs: runtimeSafeInteger(artifact.durationMs, 'scenario artifact duration'),
    width: artifact.width,
    height: artifact.height,
    sampleRateHz: artifact.sampleRateHz,
    channels: artifact.channels,
    ...(BigInt(artifact.frameCount ?? '0') > 0n ? { frameCount: runtimeSafeInteger(artifact.frameCount, 'audio frames') } : {}),
    ...(artifact.seed !== undefined ? { seed: artifact.seed } : {}),
    ...(artifact.speechAlignment ? { speechAlignment: {
      unit: artifact.speechAlignment.unit === 1 ? 'word' : artifact.speechAlignment.unit === 2 ? 'char' : 'invalid',
      tokens: artifact.speechAlignment.tokens.map(token => ({ token: token.token, startMs: runtimeSafeInteger(token.startMs, 'alignment start'), endMs: runtimeSafeInteger(token.endMs, 'alignment end') })),
    } } : {}),
  };
}

function projectRuntimeLocalJobEvent(event: LocalAppScenarioJobEvent): unknown {
  return {
    eventType: runtimeJobEventTypeName(event.eventType),
    sequence: event.sequence,
    traceId: event.traceId,
    timestamp: plainRuntimeTimestamp(event.timestamp),
    job: projectRuntimeLocalJob(requiredRuntimeValue(event.job, 'scenario Job event')),
  };
}

function projectRuntimeVoiceReference(reference: VoiceReference): unknown {
  if (reference.kind !== VoiceReferenceKind.VOICE_ASSET
    || reference.reference.oneofKind !== 'voiceAssetId') {
    return localAppProjectionError('voice asset Runtime reference');
  }
  return { kind: 'voice_asset_id', voiceAssetId: reference.reference.voiceAssetId };
}

function runtimeScenarioTypeName(value: ScenarioType): NimiLocalAppScenarioJob['scenarioType'] {
  const types: Partial<Record<ScenarioType, NimiLocalAppScenarioJob['scenarioType']>> = {
    [ScenarioType.VIDEO_FACE_SWAP]: 'video-face-swap',
    [ScenarioType.IMAGE_FACE_SWAP]: 'image-face-swap',
    [ScenarioType.IMAGE_UPSCALE]: 'image-upscale',
    [ScenarioType.VIDEO_UPSCALE]: 'video-upscale',
    [ScenarioType.DOCUMENT_LAYOUT]: 'document-layout',
    [ScenarioType.DOCUMENT_OCR]: 'document-ocr',
    [ScenarioType.VISION_HAND_LANDMARKS]: 'vision-hand-landmarks',
    [ScenarioType.VISION_HEAD_RECONSTRUCT]: 'vision-head-reconstruct',
    [ScenarioType.VISION_FACE_TRACK]: 'vision-face-track',
    [ScenarioType.IMAGE_NORMAL_MAP]: 'image-normal-map',
    [ScenarioType.VISION_LOCATE]: 'vision-locate',
    [ScenarioType.IMAGE_GENERATE]: 'image-generate',
    [ScenarioType.VIDEO_GENERATE]: 'video-generate',
    [ScenarioType.VIDEO_PORTRAIT_ANIMATE]: 'video-portrait-animate',
    [ScenarioType.VIDEO_TRANSFORM]: 'video-transform',
    [ScenarioType.SPEECH_SYNTHESIZE]: 'speech-synthesize',
    [ScenarioType.SPEECH_TRANSCRIBE]: 'speech-transcribe',
    [ScenarioType.TEXT_ANNOTATE]: 'text-annotate',
    [ScenarioType.AUDIO_SPEAKER_EMBED]: 'audio-speaker-embed',
    [ScenarioType.AUDIO_SEPARATE]: 'audio-separate',
    [ScenarioType.VOICE_CREATE]: 'voice-create',
    [ScenarioType.MUSIC_GENERATE]: 'music-generate',
    [ScenarioType.MUSIC_TRANSCRIBE]: 'music-transcribe',
    [ScenarioType.AUDIO_VOICE_CONVERT]: 'audio-voice-convert',
    [ScenarioType.SOUND_EFFECT_GENERATE]: 'sound-effect-generate',
    [ScenarioType.WORLD_GENERATE]: 'world-generate',
  };
  return types[value] ?? localAppProjectionError('scenario Runtime type');
}

function runtimeJobStatusName(value: ScenarioJobStatus): NimiLocalAppScenarioJob['status'] {
  const statuses: Partial<Record<ScenarioJobStatus, NimiLocalAppScenarioJob['status']>> = {
    [ScenarioJobStatus.SUBMITTED]: 'submitted',
    [ScenarioJobStatus.QUEUED]: 'queued',
    [ScenarioJobStatus.RUNNING]: 'running',
    [ScenarioJobStatus.COMPLETED]: 'completed',
    [ScenarioJobStatus.FAILED]: 'failed',
    [ScenarioJobStatus.CANCELED]: 'canceled',
    [ScenarioJobStatus.TIMEOUT]: 'timeout',
  };
  return statuses[value] ?? localAppProjectionError('scenario Runtime status');
}

function runtimeJobEventTypeName(value: ScenarioJobEventType): NimiLocalAppScenarioJobEvent['eventType'] {
  const types: Partial<Record<ScenarioJobEventType, NimiLocalAppScenarioJobEvent['eventType']>> = {
    [ScenarioJobEventType.SCENARIO_JOB_EVENT_SUBMITTED]: 'submitted',
    [ScenarioJobEventType.SCENARIO_JOB_EVENT_QUEUED]: 'queued',
    [ScenarioJobEventType.SCENARIO_JOB_EVENT_RUNNING]: 'running',
    [ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED]: 'completed',
    [ScenarioJobEventType.SCENARIO_JOB_EVENT_FAILED]: 'failed',
    [ScenarioJobEventType.SCENARIO_JOB_EVENT_CANCELED]: 'canceled',
    [ScenarioJobEventType.SCENARIO_JOB_EVENT_TIMEOUT]: 'timeout',
  };
  return types[value] ?? localAppProjectionError('scenario Runtime event type');
}

function runtimeFinishReason(value: FinishReason): 'stop' | 'length' | 'tool-calls' | 'content-filter' {
  if (value === FinishReason.TOOL_CALL) return 'tool-calls';
  if (value === FinishReason.STOP) return 'stop';
  if (value === FinishReason.LENGTH) return 'length';
  if (value === FinishReason.CONTENT_FILTER) return 'content-filter';
  return localAppProjectionError('text-turn Runtime finish reason');
}

function runtimeReasonToken(value: RuntimeReasonCode): string {
  if (value === RuntimeReasonCode.REASON_CODE_UNSPECIFIED) return '';
  const name = RuntimeReasonCode[value];
  return typeof name === 'string'
    ? name.toLowerCase().replaceAll('_', '-')
    : localAppProjectionError('Runtime reason code');
}

function runtimeSafeInteger(value: unknown, label: string): number {
  const parsed = typeof value === 'string' && /^(0|[1-9][0-9]*)$/u.test(value)
    ? Number(value)
    : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0
    ? parsed
    : localAppProjectionError(label);
}

function requiredRuntimeValue<T>(value: T | undefined, label: string): T {
  return value ?? localAppProjectionError(label);
}

function plainRuntimeTimestamp(
  value: { readonly seconds: string; readonly nanos: number } | undefined,
): NimiLocalAppScenarioTimestamp | null {
  return value ? { seconds: value.seconds, nanos: value.nanos } : null;
}

function localVoiceAssetStatus(status: VoiceAssetStatus): NimiLocalAppVoiceAsset['status'] {
  if (status === VoiceAssetStatus.ACTIVE) return 'active';
  if (status === VoiceAssetStatus.EXPIRED) return 'expired';
  if (status === VoiceAssetStatus.DELETED) return 'deleted';
  if (status === VoiceAssetStatus.FAILED) return 'failed';
  return localAppProjectionError('voice asset status');
}

function localVoiceCreationSource(source: VoiceCreationSource): NimiLocalAppVoiceAsset['creationSource'] {
  if (source === VoiceCreationSource.REFERENCE_AUDIO) return 'reference-audio';
  if (source === VoiceCreationSource.TEXT_DESCRIPTION) return 'text-description';
  return localAppProjectionError('voice asset creationSource');
}

const LOCAL_SCENARIO_TYPES = ['image-generate', 'image-upscale', 'video-upscale', 'image-face-swap', 'video-face-swap', 'document-layout', 'document-ocr', 'vision-hand-landmarks', 'vision-head-reconstruct', 'vision-face-track', 'image-normal-map', 'vision-locate', 'video-generate', 'video-portrait-animate', 'video-transform', 'speech-synthesize', 'speech-transcribe', 'text-annotate', 'audio-speaker-embed', 'audio-separate', 'voice-create', 'music-generate', 'music-transcribe', 'audio-voice-convert', 'sound-effect-generate', 'world-generate'] as const;
const LOCAL_JOB_STATUSES = ['submitted', 'queued', 'running', 'completed', 'failed', 'canceled', 'timeout'] as const;

export function validateNimiLocalAppSpeakerEmbedSpec(value: unknown): Extract<NimiLocalAppScenarioJobSpec, { type: 'audio-speaker-embed' }> {
  if (asRecord(value)?.type !== 'audio-speaker-embed') adapterInputError('speaker representation spec is required');
  return validateScenarioSpec(value as Extract<NimiLocalAppScenarioJobSpec, { type: 'audio-speaker-embed' }>, false);
}

function localJobSpecFromRuntimeRequest(request: SubmitScenarioJobRequest): NimiLocalAppScenarioJobSpec {
  assertExactKeys(request, ['head', 'scenarioType', 'executionMode', 'spec', 'requestId', 'idempotencyKey', 'labels', 'extensions'], 'Runtime Scenario Job adapter request');
  if (request.executionMode !== ExecutionMode.ASYNC_JOB || request.extensions.length > 0) adapterInputError('unsupported execution mode or extensions');
  const spec = request.spec?.spec;
  if (!spec || spec.oneofKind === undefined) adapterInputError('missing Scenario spec');
  switch (spec.oneofKind) {
    case 'audioSpeakerEmbed': {
      requireScenarioType(request, ScenarioType.AUDIO_SPEAKER_EMBED);
      assertExactKeys(spec.audioSpeakerEmbed, ['mimeType', 'inputs'], 'Runtime speaker representation spec');
      return validateNimiLocalAppSpeakerEmbedSpec({
        type: 'audio-speaker-embed',
        mimeType: spec.audioSpeakerEmbed.mimeType,
        inputs: spec.audioSpeakerEmbed.inputs.map((entry) => fromRuntimeMediaInputItem(entry, adapterInputError)),
      });
    }
    case 'videoFaceSwap':
      requireScenarioType(request, ScenarioType.VIDEO_FACE_SWAP);
      return validateScenarioSpec({ type: 'video-face-swap', referenceImageArtifactId: spec.videoFaceSwap.referenceImageArtifactId, targetVideoArtifactId: spec.videoFaceSwap.targetVideoArtifactId, noFacePolicy: spec.videoFaceSwap.noFacePolicy === FaceSwapNoFacePolicy.FAIL ? 'fail' : spec.videoFaceSwap.noFacePolicy === FaceSwapNoFacePolicy.PRESERVE_FRAME ? 'preserve-frame' : adapterInputError('video no-face policy is required') }, false);
    case 'imageFaceSwap':
      requireScenarioType(request, ScenarioType.IMAGE_FACE_SWAP);
      return validateScenarioSpec({ type: 'image-face-swap', referenceImageArtifactId: spec.imageFaceSwap.referenceImageArtifactId, targetImageArtifactId: spec.imageFaceSwap.targetImageArtifactId }, false);
    case 'visionHeadReconstruct':
    case 'visionFaceTrack': {
      const tracking = spec.oneofKind === 'visionFaceTrack';
      requireScenarioType(request, tracking ? ScenarioType.VISION_FACE_TRACK : ScenarioType.VISION_HEAD_RECONSTRUCT);
      const { inputs } = tracking ? spec.visionFaceTrack : spec.visionHeadReconstruct;
      if (inputs.some(item => item.attributes !== undefined)) adapterInputError('Face analysis source has no attributes');
      return validateScenarioSpec({
        type: tracking ? 'vision-face-track' : 'vision-head-reconstruct',
        inputs: inputs.map(item => fromRuntimeMediaInputItem(item, adapterInputError)),
      }, false);
    }
    case 'imageUpscale':
    case 'videoUpscale': {
      const video = spec.oneofKind === 'videoUpscale';
      requireScenarioType(request, video ? ScenarioType.VIDEO_UPSCALE : ScenarioType.IMAGE_UPSCALE);
      const value = spec.oneofKind === 'videoUpscale' ? spec.videoUpscale : spec.imageUpscale;
      const inputs = value.inputs.map(item => fromRuntimeMediaInputItem(item, adapterInputError));
      if (value.targetResolution) {
        if (!video || value.scale || value.seed !== undefined) return adapterInputError('invalid super-resolution size selector');
        return validateScenarioSpec({ type: 'video-upscale', inputs, targetResolution: value.targetResolution }, false);
      }
      if (value.scale !== 2 && value.scale !== 4) return adapterInputError('super-resolution scale must be 2 or 4');
      return validateScenarioSpec({ type: video ? 'video-upscale' : 'image-upscale', inputs, scale: value.scale, ...(value.seed === undefined ? {} : { seed: Number(value.seed) }) }, false);
    }
    case 'documentLayout':
      requireScenarioType(request, ScenarioType.DOCUMENT_LAYOUT);
      return validateScenarioSpec({ type: 'document-layout', ...spec.documentLayout }, false);
    case 'documentOcr':
      requireScenarioType(request, ScenarioType.DOCUMENT_OCR);
      return validateScenarioSpec({ type: 'document-ocr', ...spec.documentOcr }, false);
    case 'visionHandLandmarks':
      requireScenarioType(request, ScenarioType.VISION_HAND_LANDMARKS);
      return validateScenarioSpec({ type: 'vision-hand-landmarks', imageArtifactId: spec.visionHandLandmarks.imageArtifactId }, false);
    case 'imageNormalMap': {
      requireScenarioType(request, ScenarioType.IMAGE_NORMAL_MAP);
      const input = spec.imageNormalMap;
      if (input.convention !== NormalMapConvention.UNSPECIFIED && input.convention !== NormalMapConvention.OPENGL && input.convention !== NormalMapConvention.DIRECTX) invalidAIInput('normal map convention');
      return validateScenarioSpec({ type: 'image-normal-map', imageArtifactId: input.imageArtifactId,
        ...(input.convention === NormalMapConvention.UNSPECIFIED ? {} : { convention: input.convention === NormalMapConvention.OPENGL ? 'opengl' : 'directx' }),
        ...(input.strength === undefined ? {} : { strength: input.strength }) }, false);
    }
    case 'visionLocate':
      requireScenarioType(request, ScenarioType.VISION_LOCATE);
      return validateScenarioSpec({ type: 'vision-locate', imageArtifactId: spec.visionLocate.imageArtifactId, query: spec.visionLocate.query, geometry: localLocateGeometry(spec.visionLocate.geometry) }, false);
    case 'imageGenerate':
      requireScenarioType(request, ScenarioType.IMAGE_GENERATE);
      return validateScenarioSpec({
        type: 'image-generate',
        prompt: spec.imageGenerate.prompt,
        negativePrompt: spec.imageGenerate.negativePrompt,
        ...(spec.imageGenerate.n !== undefined ? { n: spec.imageGenerate.n } : {}),
        size: spec.imageGenerate.size,
        aspectRatio: spec.imageGenerate.aspectRatio,
        quality: spec.imageGenerate.quality,
        style: spec.imageGenerate.style,
        ...(spec.imageGenerate.seed !== undefined
          ? { seed: safeOptionalSignedInt64(spec.imageGenerate.seed, 'image seed') }
          : {}),
        ...(spec.imageGenerate.inputs.length > 0
          ? { inputs: spec.imageGenerate.inputs.map((entry) => fromRuntimeMediaInputItem(entry, adapterInputError)) }
          : {}),
        ...(spec.imageGenerate.strength === undefined ? {} : { strength: spec.imageGenerate.strength }),
        ...(spec.imageGenerate.complexity === '' || spec.imageGenerate.complexity === undefined ? {} : { complexity: spec.imageGenerate.complexity as NimiLocalAppImageGenerateSpec['complexity'] }),
        ...(spec.imageGenerate.background === '' || spec.imageGenerate.background === undefined ? {} : { background: spec.imageGenerate.background as NimiLocalAppImageGenerateSpec['background'] }),
        ...(spec.imageGenerate.outputFormat === '' || spec.imageGenerate.outputFormat === undefined ? {} : { outputFormat: spec.imageGenerate.outputFormat as NimiLocalAppImageGenerateSpec['outputFormat'] }),
        ...(spec.imageGenerate.frameCount === undefined ? {} : { frameCount: spec.imageGenerate.frameCount }),
        ...(spec.imageGenerate.frameDurationMs === undefined ? {} : { frameDurationMs: spec.imageGenerate.frameDurationMs }),
      }, false);
    case 'videoPortraitAnimate': {
      requireScenarioType(request, ScenarioType.VIDEO_PORTRAIT_ANIMATE);
      const p=spec.videoPortraitAnimate;
      return validateScenarioSpec({type:'video-portrait-animate',inputs:p.inputs.map(item=>fromRuntimeMediaInputItem(item,adapterInputError)), ...(p.resolution?{resolution:p.resolution}:{}),text:p.text,timeline:p.timeline},false);
    }
    case 'videoTransform': {
      requireScenarioType(request, ScenarioType.VIDEO_TRANSFORM);
      const t=spec.videoTransform;
      const transformKind=(Object.keys(transformOperations) as (keyof typeof transformOperations)[]).find(key=>transformOperations[key]===t.transformKind);
      if (!transformKind) return adapterInputError('Missing video transform operation');
      if (t.voiceRef && t.voiceRef.reference.oneofKind!=='presetVoiceId') return adapterInputError('Expected a preset voice');
      return validateScenarioSpec({type:'video-transform',transformKind,inputs:t.inputs.map(item=>fromRuntimeMediaInputItem(item,adapterInputError)),instruction:t.instruction,text:t.text,
        ...(t.voiceRef?.reference.oneofKind==='presetVoiceId'?{voiceRef:{type:'preset' as const,id:t.voiceRef.reference.presetVoiceId}}:{})},false);
    }
    case 'videoGenerate':
      requireScenarioType(request, ScenarioType.VIDEO_GENERATE);
      if (!spec.videoGenerate.options || spec.videoGenerate.options.serviceTier || spec.videoGenerate.options.executionExpiresAfterSeconds) adapterInputError('video private scheduling fields are unavailable to Local Apps');
      return validateScenarioSpec(runtimeVideoSpec(spec.videoGenerate), false);
    case 'speechSynthesize':
      requireScenarioType(request, ScenarioType.SPEECH_SYNTHESIZE);
      return validateScenarioSpec(runtimeSpeechSynthesizeSpec(spec.speechSynthesize), false);
    case 'speechTranscribe':
      requireScenarioType(request, ScenarioType.SPEECH_TRANSCRIBE);
      return validateScenarioSpec(runtimeSpeechTranscribeSpec(spec.speechTranscribe), false);
    case 'textAnnotate':
      requireScenarioType(request, ScenarioType.TEXT_ANNOTATE);
      return validateScenarioSpec({ type: 'text-annotate', language: spec.textAnnotate.language, texts: [...spec.textAnnotate.texts] }, false);
    case 'audioSeparate': {
      requireScenarioType(request, ScenarioType.AUDIO_SEPARATE);
      return validateScenarioSpec({
        type: 'audio-separate',
        mimeType: spec.audioSeparate.mimeType,
        inputs: spec.audioSeparate.inputs.map((entry) => fromRuntimeMediaInputItem(entry, adapterInputError)),
        ...(spec.audioSeparate.includeInstrumentParts ? { includeInstrumentParts: true } : {}),
      }, false);
    }
    case 'voiceCreate': {
      requireScenarioType(request, ScenarioType.VOICE_CREATE);
      const voiceCreateRecord = asRecord(spec.voiceCreate);
      if (!voiceCreateRecord || Object.keys(voiceCreateRecord).some((key) => key !== 'source' && key !== 'inputs')) {
        return adapterInputError('voice create spec contains unsupported fields');
      }
      const source = spec.voiceCreate.source;
      if (!source || source.oneofKind === undefined) return adapterInputError('voice create source is missing');
      if (source.oneofKind === 'referenceAudio') {
        const inputs = (spec.voiceCreate.inputs ?? []).map((entry) => fromRuntimeMediaInputItem(entry, adapterInputError));
        return validateScenarioSpec({
          type: 'voice-create',
          creationSource: 'reference-audio',
          inputs,
          languageHints: source.referenceAudio.languageHints,
          preferredName: source.referenceAudio.preferredName,
          text: source.referenceAudio.text,
        }, false);
      }
      if (source.oneofKind === 'textDescription') {
        return validateScenarioSpec({
          type: 'voice-create', creationSource: 'text-description',
          instructionText: source.textDescription.instructionText,
          previewText: source.textDescription.previewText,
          language: source.textDescription.language,
          preferredName: source.textDescription.preferredName,
        }, false);
      }
      return adapterInputError('voice create source is invalid');
    }
    case 'musicTranscribe':
      requireScenarioType(request, ScenarioType.MUSIC_TRANSCRIBE);
      return localMusicTranscribeSpec(spec.musicTranscribe);
    case 'audioVoiceConvert':
      requireScenarioType(request, ScenarioType.AUDIO_VOICE_CONVERT);
      return localVoiceConvertSpec(spec.audioVoiceConvert);
    case 'musicGenerate':
      requireScenarioType(request, ScenarioType.MUSIC_GENERATE);
      return localMusicGenerateSpec(spec.musicGenerate);
    case 'soundEffectGenerate':
      requireScenarioType(request, ScenarioType.SOUND_EFFECT_GENERATE);
      return validateScenarioSpec({ type: 'sound-effect-generate', ...spec.soundEffectGenerate }, false);
    case 'worldGenerate':
      requireScenarioType(request, ScenarioType.WORLD_GENERATE);
      if (spec.worldGenerate.tags.length > 0 || spec.worldGenerate.seed !== '0') return adapterInputError('Local App worlds do not accept tags or seed');
      {
        let image: { readonly artifactId: string; readonly projection: 'ordinary' | 'equirectangular-360' } | undefined;
        if (spec.worldGenerate.inputs.length > 0) {
          if (spec.worldGenerate.inputs.length !== 1) {
            return adapterInputError('Local App worlds accept at most one owned source image');
          }
          const item = spec.worldGenerate.inputs[0]!;
          if (item.role !== MediaInputRole.SOURCE || item.ref?.source.oneofKind !== 'artifactId') {
            return adapterInputError('Local App worlds require an owned source image');
          }
          const projection = item.attributes?.worldProjection;
          if (projection !== WorldImageProjection.ORDINARY && projection !== WorldImageProjection.EQUIRECTANGULAR_360) {
            return adapterInputError('World projection is required');
          }
          image = {
            artifactId: item.ref.source.artifactId,
            projection: projection === WorldImageProjection.ORDINARY ? 'ordinary' : 'equirectangular-360',
          };
        }
        return validateScenarioSpec({ type: 'world-generate', prompt: spec.worldGenerate.textPrompt, displayName: spec.worldGenerate.displayName, ...(image ? { image } : {}) }, false);
      }
    default:
      return adapterInputError(`Scenario type ${spec.oneofKind} is unavailable to Local Apps`);
  }
}

function runtimeVideoSpec(spec: Extract<ScenarioSpec['spec'], { oneofKind: 'videoGenerate' }>['videoGenerate']): NimiLocalAppScenarioJobSpec {
  const options = spec.options!;
  return {
    type: 'video-generate',
    prompt: spec.prompt,
    negativePrompt: spec.negativePrompt,
    mode: videoModeName(spec.mode),
    inputs: spec.inputs.map((entry) => fromRuntimeMediaInputItem(entry, adapterInputError)),
    options: {
      resolution: options.resolution, ratio: options.ratio,
      ...(options.durationSeconds !== undefined ? { durationSeconds: options.durationSeconds } : {}),
      ...(options.frames !== undefined ? { frames: options.frames } : {}),
      ...(options.fps !== undefined ? { fps: options.fps } : {}),
      ...(options.seed !== undefined ? { seed: safeOptionalVideoSeed(options.seed) } : {}),
      ...(options.cameraFixed !== undefined ? { cameraFixed: options.cameraFixed } : {}),
      ...(options.watermark !== undefined ? { watermark: options.watermark } : {}),
      ...(options.generateAudio !== undefined ? { generateAudio: options.generateAudio } : {}),
      ...(options.draft !== undefined ? { draft: options.draft } : {}),
      ...(options.returnLastFrame !== undefined ? { returnLastFrame: options.returnLastFrame } : {}),
    },
  };
}

function runtimeSpeechSynthesizeSpec(spec: Extract<ScenarioSpec['spec'], { oneofKind: 'speechSynthesize' }>['speechSynthesize']): NimiLocalAppScenarioJobSpec {
  let voiceRef: Extract<NimiLocalAppScenarioJobSpec, { type: 'speech-synthesize' }>['voiceRef'] = null;
  if (spec.voiceRef) {
    if (spec.voiceRef.kind === VoiceReferenceKind.PRESET && spec.voiceRef.reference.oneofKind === 'presetVoiceId') voiceRef = { type: 'preset', id: spec.voiceRef.reference.presetVoiceId };
    else if (spec.voiceRef.kind === VoiceReferenceKind.VOICE_ASSET && spec.voiceRef.reference.oneofKind === 'voiceAssetId') voiceRef = { type: 'voice-asset', id: spec.voiceRef.reference.voiceAssetId };
    else adapterInputError('provider voice references are unavailable to Local Apps');
  }
  return {
    type: 'speech-synthesize', text: spec.text, language: spec.language,
    audioFormat: spec.audioFormat,
    ...(spec.sampleRateHz !== undefined ? { sampleRateHz: spec.sampleRateHz } : {}),
    ...(spec.speed !== undefined ? { speed: spec.speed } : {}),
    ...(spec.pitch !== undefined ? { pitch: spec.pitch } : {}),
    ...(spec.volume !== undefined ? { volume: spec.volume } : {}),
    emotion: spec.emotion, voiceRef, timingMode: speechTimingName(spec.timingMode),
    voiceRenderHints: spec.voiceRenderHints ? { ...spec.voiceRenderHints } : null,
    ...(spec.inputs.length > 0 ? { inputs: spec.inputs.map((entry) => fromRuntimeMediaInputItem(entry, adapterInputError)) } : {}),
  };
}

function runtimeSpeechTranscribeSpec(spec: Extract<ScenarioSpec['spec'], { oneofKind: 'speechTranscribe' }>['speechTranscribe']): NimiLocalAppScenarioJobSpec {
  const inputs = spec.inputs.map((entry) => fromRuntimeMediaInputItem(entry, adapterInputError));
  if (inputs.length === 0) {
    adapterInputError('Local App transcription requires MediaInputItem audio inputs');
  }
  return {
    type: 'speech-transcribe',
    mimeType: spec.mimeType,
    language: spec.language,
    ...(spec.timestamps !== undefined ? { timestamps: spec.timestamps } : {}),
    ...(spec.diarization !== undefined ? { diarization: spec.diarization } : {}),
    ...(spec.speakerCount !== undefined ? { speakerCount: spec.speakerCount } : {}),
    prompt: spec.prompt,
    responseFormat: spec.responseFormat,
    inputs,
  };
}

function runtimeJobFromLocal(job: NimiLocalAppScenarioJob): ScenarioJob {
  return {
    ...(job.videoFaceSwapSummary ? { videoFaceSwapSummary: { ...job.videoFaceSwapSummary, durationUs: String(job.videoFaceSwapSummary.durationUs) } } : {}),
    ...(job.faceTrackSummary ? { faceTrackSummary: { ...job.faceTrackSummary, durationMs: String(job.faceTrackSummary.durationMs) } } : {}),
    ...(job.interruption ? { interruption: runtimeInterruptionFromLocal(job.interruption) } : {}),
    ...(job.diagnostic ? { diagnostic: toRuntimeExecutionDiagnostic(job.diagnostic) } : {}),
    jobId: job.jobId, head: undefined, scenarioType: runtimeScenarioType(job.scenarioType), executionMode: ExecutionMode.ASYNC_JOB,
    routeDecision: RoutePolicy.UNSPECIFIED, modelResolved: '', status: runtimeJobStatus(job.status), providerJobId: '',
    submissionOutcome: SUBMISSION_OUTCOMES.indexOf(job.submissionOutcome) as ScenarioJobSubmissionOutcome,
    stopOutcome: STOP_OUTCOMES.indexOf(job.stopOutcome) as ScenarioJobStopOutcome,
    reasonCode: runtimeReasonCode(job.reasonCode), reasonDetail: job.reasonDetail, retryCount: 0,
    createdAt: runtimeTimestamp(job.createdAt), updatedAt: runtimeTimestamp(job.updatedAt), nextPollAt: undefined,
    recoveryExpiresAt: runtimeTimestamp(job.recoveryExpiresAt ?? null),
    artifacts: job.artifacts.map((artifact) => runtimeArtifactFromLocal(artifact)), usage: undefined, traceId: job.traceId,
    ignoredExtensions: [], progressPercent: job.progressPercent,
    progressCurrentStep: job.progressCurrentStep, progressTotalSteps: job.progressTotalSteps,
    transcription: runtimeTranscriptionFromLocal(job.transcription),
    audioSeparation: runtimeAudioSeparation(job.audioSeparation),
    handLandmarks: job.handLandmarks ? { ...job.handLandmarks, hands: job.handLandmarks.hands.map(hand => ({ joints: hand.joints.map(point => ({ ...point })) })) } : undefined,
    speakerEmbedding: job.speakerEmbedding ? { vector: { values: [...job.speakerEmbedding.vector] }, spaceId: job.speakerEmbedding.spaceId } : undefined,
    musicGeneration: runtimeMusicGeneration(job.musicGeneration),
    musicTranscription: runtimeMusicTranscription(job.musicTranscription),
    voiceConversion: runtimeVoiceConversion(job.voiceConversion),
    textAnnotation: copyTextAnnotationResult(job.textAnnotation),
  };
}

function runtimeVoiceAssetFromLocal(asset: NimiLocalAppVoiceAsset): NimiProtectedLocalVoiceAsset {
  return {
    voiceAssetId: asset.voiceAssetId,
    status: runtimeVoiceAssetStatus(asset.status),
    createdAt: runtimeTimestamp(asset.createdAt),
    updatedAt: runtimeTimestamp(asset.updatedAt),
    expiresAt: runtimeTimestamp(asset.expiresAt),
    creationSource: runtimeVoiceCreationSource(asset.creationSource),
  };
}

function runtimeArtifactFromLocal(artifact: NimiLocalAppScenarioArtifact, bytes: Uint8Array = artifact.bytes, mimeType = artifact.mimeType, sizeBytes = artifact.sizeBytes): ScenarioArtifact {
  return { artifactId: artifact.artifactId, artifactRole: artifact.artifactRole === 'primary' ? 1 : artifact.artifactRole === 'preview' ? 2 : 0, mimeType, bytes, uri: '', sha256: artifact.sha256, sizeBytes: String(sizeBytes), durationMs: String(artifact.durationMs), fps: 0, width: artifact.width, height: artifact.height, sampleRateHz: artifact.sampleRateHz, channels: artifact.channels, frameCount: String(artifact.frameCount ?? 0), speechAlignment: artifact.speechAlignment ? {
    unit: artifact.speechAlignment.unit === 'word' ? 1 : 2,
    tokens: artifact.speechAlignment.tokens.map(token => ({ token: token.token, startMs: String(token.startMs), endMs: String(token.endMs) })),
  } : undefined, metadata: undefined, seed: artifact.seed };
}

function runtimeJobEventFromLocal(event: NimiLocalAppScenarioJobEvent): ScenarioJobEvent {
  return { eventType: runtimeJobEventType(event.eventType), sequence: event.sequence, traceId: event.traceId, timestamp: runtimeTimestamp(event.timestamp), job: runtimeJobFromLocal(event.job) };
}

function runtimeArtifactResponse(job: NimiLocalAppScenarioJob, artifacts: ScenarioArtifact[]): GetScenarioArtifactsResponse {
  const output = runtimeOutput(job.scenarioType, job.status, artifacts, job.videoFaceSwapSummary, job.transcription, job.audioSeparation, job.textAnnotation, job.musicGeneration, job.musicTranscription, job.voiceConversion, job.speakerEmbedding);
  return { jobId: job.jobId, artifacts, traceId: job.traceId, output };
}

function runtimeOutput(type: NimiLocalAppScenarioJob['scenarioType'], status: NimiLocalAppScenarioJob['status'], artifacts: ScenarioArtifact[], videoFaceSwapSummary?: NimiLocalAppVideoFaceSwapSummary, transcription?: NimiLocalAppSpeechTranscript, audioSeparation?: NimiLocalAppAudioSeparation, textAnnotation?: NimiLocalAppTextAnnotationResult, musicGeneration?: NimiLocalAppMusicGeneration, musicTranscription?: NimiLocalAppMusicTranscription, voiceConversion?: NimiLocalAppVoiceConversion, speakerEmbedding?: NimiLocalAppSpeakerEmbedding): ScenarioOutput | undefined {
  switch (type) {
    case 'video-face-swap': return videoFaceSwapSummary ? { output: { oneofKind: 'videoFaceSwap', videoFaceSwap: { artifacts, summary: { ...videoFaceSwapSummary, durationUs: String(videoFaceSwapSummary.durationUs) } } } } : undefined;
    case 'image-face-swap': return { output: { oneofKind: 'imageFaceSwap', imageFaceSwap: { artifacts } } };
    case 'image-upscale': return { output: { oneofKind: 'imageUpscale', imageUpscale: { artifacts } } };
    case 'video-upscale': return { output: { oneofKind: 'videoUpscale', videoUpscale: { artifacts } } };
    case 'image-generate': return { output: { oneofKind: 'imageGenerate', imageGenerate: { artifacts } } };
    case 'video-portrait-animate': return {output:{oneofKind:'videoPortraitAnimate',videoPortraitAnimate:{artifacts}}};
    case 'video-transform': return {output:{oneofKind:'videoTransform',videoTransform:{artifacts}}};
    case 'video-generate': return { output: { oneofKind: 'videoGenerate', videoGenerate: { artifacts } } };
    case 'speech-synthesize': return { output: { oneofKind: 'speechSynthesize', speechSynthesize: { artifacts } } };
    case 'sound-effect-generate': return { output: { oneofKind: 'soundEffectGenerate', soundEffectGenerate: { artifacts } } };
    case 'speech-transcribe': {
      if (status !== 'completed') {
        if (transcription) localAppProjectionError('speech transcription state');
        return undefined;
      }
      if (!transcription) localAppProjectionError('speech transcription result');
      const text = transcription.text;
      if ((!text.trim() && transcription.status !== 'no-speech') || utf8Length(text) > (1 << 20)) localAppProjectionError('speech transcription text');
      return { output: { oneofKind: 'speechTranscribe', speechTranscribe: { text, artifacts, transcription: runtimeTranscriptionFromLocal(transcription) } } };
    }
    case 'text-annotate': {
      const copied = copyTextAnnotationResult(textAnnotation);
      return copied ? { output: { oneofKind: 'textAnnotation', textAnnotation: copied } } : undefined;
    }
    case 'audio-speaker-embed': return speakerEmbedding ? { output: { oneofKind: 'audioSpeakerEmbed', audioSpeakerEmbed: { vector: { values: [...speakerEmbedding.vector] }, spaceId: speakerEmbedding.spaceId } } } : undefined;
    case 'audio-separate': return { output: { oneofKind: 'audioSeparate', audioSeparate: { artifacts, separation: runtimeAudioSeparation(audioSeparation) } } };
    case 'music-transcribe': return { output: { oneofKind: 'musicTranscribe', musicTranscribe: { artifacts, transcription: runtimeMusicTranscription(musicTranscription) } } };
    case 'audio-voice-convert': return { output: { oneofKind: 'audioVoiceConvert', audioVoiceConvert: { artifacts, conversion: runtimeVoiceConversion(voiceConversion) } } };
    case 'music-generate': return { output: { oneofKind: 'musicGenerate', musicGenerate: { artifacts, generation: runtimeMusicGeneration(musicGeneration) } } };
    case 'world-generate': return { output: { oneofKind: 'worldGenerate', worldGenerate: { worldId: '', displayName: '', worldMarbleUrl: '', caption: '', thumbnailUrl: '', panoUrl: '', colliderMeshUrl: '', spzUrls: {}, artifacts: [...artifacts] } } };
    default: return undefined;
  }
}

function runtimeScenarioType(type: NimiLocalAppScenarioJob['scenarioType']): ScenarioType {
  if (type === 'image-upscale') return ScenarioType.IMAGE_UPSCALE;
  if (type === 'video-upscale') return ScenarioType.VIDEO_UPSCALE;
  if (type === 'vision-head-reconstruct') return ScenarioType.VISION_HEAD_RECONSTRUCT;
  if (type === 'vision-face-track') return ScenarioType.VISION_FACE_TRACK;
  return ({ 'image-generate': ScenarioType.IMAGE_GENERATE, 'image-face-swap': ScenarioType.IMAGE_FACE_SWAP, 'video-face-swap': ScenarioType.VIDEO_FACE_SWAP, 'document-layout': ScenarioType.DOCUMENT_LAYOUT,
    'document-ocr': ScenarioType.DOCUMENT_OCR,
    'vision-hand-landmarks': ScenarioType.VISION_HAND_LANDMARKS, 'image-normal-map': ScenarioType.IMAGE_NORMAL_MAP, 'vision-locate': ScenarioType.VISION_LOCATE, 'video-generate': ScenarioType.VIDEO_GENERATE, 'video-transform': ScenarioType.VIDEO_TRANSFORM, 'video-portrait-animate': ScenarioType.VIDEO_PORTRAIT_ANIMATE, 'speech-synthesize': ScenarioType.SPEECH_SYNTHESIZE, 'speech-transcribe': ScenarioType.SPEECH_TRANSCRIBE, 'text-annotate': ScenarioType.TEXT_ANNOTATE, 'audio-speaker-embed': ScenarioType.AUDIO_SPEAKER_EMBED, 'audio-separate': ScenarioType.AUDIO_SEPARATE, 'voice-create': ScenarioType.VOICE_CREATE, 'music-generate': ScenarioType.MUSIC_GENERATE, 'music-transcribe': ScenarioType.MUSIC_TRANSCRIBE, 'audio-voice-convert': ScenarioType.AUDIO_VOICE_CONVERT, 'sound-effect-generate': ScenarioType.SOUND_EFFECT_GENERATE, 'world-generate': ScenarioType.WORLD_GENERATE })[type];
}

function runtimeJobStatus(status: NimiLocalAppScenarioJob['status']): ScenarioJobStatus {
  return ({ submitted: ScenarioJobStatus.SUBMITTED, queued: ScenarioJobStatus.QUEUED, running: ScenarioJobStatus.RUNNING, completed: ScenarioJobStatus.COMPLETED, failed: ScenarioJobStatus.FAILED, canceled: ScenarioJobStatus.CANCELED, timeout: ScenarioJobStatus.TIMEOUT })[status];
}

function runtimeVoiceAssetStatus(status: NimiLocalAppVoiceAsset['status']): VoiceAssetStatus {
  return ({
    active: VoiceAssetStatus.ACTIVE,
    expired: VoiceAssetStatus.EXPIRED,
    deleted: VoiceAssetStatus.DELETED,
    failed: VoiceAssetStatus.FAILED,
  })[status];
}

function runtimeVoiceCreationSource(source: NimiLocalAppVoiceAsset['creationSource']): VoiceCreationSource {
  return source === 'reference-audio'
    ? VoiceCreationSource.REFERENCE_AUDIO
    : VoiceCreationSource.TEXT_DESCRIPTION;
}

function runtimeJobEventType(type: NimiLocalAppScenarioJobEvent['eventType']): ScenarioJobEventType {
  return ({ submitted: ScenarioJobEventType.SCENARIO_JOB_EVENT_SUBMITTED, queued: ScenarioJobEventType.SCENARIO_JOB_EVENT_QUEUED, running: ScenarioJobEventType.SCENARIO_JOB_EVENT_RUNNING, completed: ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED, failed: ScenarioJobEventType.SCENARIO_JOB_EVENT_FAILED, canceled: ScenarioJobEventType.SCENARIO_JOB_EVENT_CANCELED, timeout: ScenarioJobEventType.SCENARIO_JOB_EVENT_TIMEOUT })[type];
}

function runtimeReasonCode(value: string): RuntimeReasonCode {
  if (!value) return RuntimeReasonCode.REASON_CODE_UNSPECIFIED;
  const key = value.replace(/[^a-z0-9]+/giu, '_').replace(/^_|_$/gu, '').toUpperCase();
  const code = RuntimeReasonCode[key as keyof typeof RuntimeReasonCode];
  return typeof code === 'number' ? code : RuntimeReasonCode.REASON_CODE_UNSPECIFIED;
}

function runtimeTimestamp(value: NimiLocalAppScenarioTimestamp | null): Timestamp | undefined {
  return value ? { seconds: value.seconds, nanos: value.nanos } : undefined;
}

function projectTimestamp(value: unknown, field: string): NimiLocalAppScenarioTimestamp | null {
  if (value === null) return null;
  const record = asRecord(value);
  assertExactProjectionKeys(record, ['seconds', 'nanos'], field);
  if (!record || typeof record.seconds !== 'string' || !/^-?(?:0|[1-9][0-9]*)$/u.test(record.seconds)) localAppProjectionError(field);
  return Object.freeze({ seconds: record.seconds, nanos: projectionInteger(record.nanos, field, 0, 999_999_999) });
}

function requireScenarioType(request: SubmitScenarioJobRequest, expected: ScenarioType): void {
  if (request.scenarioType !== expected) adapterInputError('Scenario type does not match spec');
}

function videoModeName(value: VideoMode): Extract<NimiLocalAppScenarioJobSpec, { type: 'video-generate' }>['mode'] {
  if (value === VideoMode.T2V) return 't2v';
  if (value === VideoMode.I2V_FIRST_FRAME) return 'i2v-first-frame';
  if (value === VideoMode.I2V_FIRST_LAST) return 'i2v-first-last';
  if (value === VideoMode.I2V_REFERENCE) return 'i2v-reference';
  return adapterInputError('video mode is invalid');
}

function speechTimingName(value: SpeechTimingMode): Extract<NimiLocalAppScenarioJobSpec, { type: 'speech-synthesize' }>['timingMode'] {
  if (value === SpeechTimingMode.NONE || value === SpeechTimingMode.UNSPECIFIED) return 'none';
  if (value === SpeechTimingMode.WORD) return 'word';
  if (value === SpeechTimingMode.CHAR) return 'char';
  return adapterInputError('speech timing mode is invalid');
}

function safeOptionalInt64(value: string | undefined, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) adapterInputError(`${field} is invalid`);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) adapterInputError(`${field} exceeds the Local App integer bound`);
  return number;
}

function safeOptionalSignedInt64(value: string | undefined, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^(?:0|-?[1-9][0-9]*)$/u.test(value)) adapterInputError(`${field} is invalid`);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) adapterInputError(`${field} exceeds the Local App integer carrier bound`);
  return number;
}

function safeOptionalVideoSeed(value: string): number {
  return value === '-1' ? -1 : safeOptionalInt64(value, 'video seed') as number;
}

function boundedIdentifier(value: unknown, field: string): string {
  const text = requireText(value, field);
  if (utf8Length(text) > MAX_IDENTIFIER_BYTES || hasControl(text)) invalidAIInput(`${field} is invalid`);
  return text;
}

function boundedContent(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value || utf8Length(value) > maximum || value.includes('\0')) invalidAIInput(`${field} is invalid`);
  return value;
}

function optionalBoundedText(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim() !== value || utf8Length(value) > maximum || value.includes('\0')) invalidAIInput(`${field} is invalid`);
  return value;
}

function boundedToken(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim() !== value || utf8Length(value) > maximum || hasControl(value)) invalidAIInput(`${field} is invalid`);
  return value;
}

function boundedInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalidAIInput(`${field} is invalid`);
  return value;
}

function boundedNumber(value: unknown, field: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) invalidAIInput(`${field} is invalid`);
  return value;
}

function optionalBoundedInteger(value: unknown, field: string, minimum: number, maximum: number): number | undefined {
  return value === undefined ? undefined : boundedInteger(value, field, minimum, maximum);
}

function optionalBoundedNumber(value: unknown, field: string, minimum: number, maximum: number): number | undefined {
  return value === undefined ? undefined : boundedNumber(value, field, minimum, maximum);
}

function validateProjectionBytes(value: unknown, field: string): Uint8Array {
  if (!isNimiLocalAppByteView(value) || value.byteLength > MAX_ARTIFACT_BYTES) localAppProjectionError(field);
  return exactNimiLocalAppBytes(value);
}

function projectionInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) localAppProjectionError(field);
  return value;
}

function boundedProjectionText(value: unknown, field: string, maximum: number): string {
  const text = projectionText(value, field);
  if (utf8Length(text) > maximum || hasControl(text)) localAppProjectionError(field);
  return text;
}

function optionalProjectionText(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim() !== value || utf8Length(value) > maximum || hasControl(value)) localAppProjectionError(`${field} text`);
  return value;
}

function boundedProjectionContent(value: unknown, field: string, maximum: number): string {
  const text = optionalProjectionContent(value, field, maximum);
  if (!text) localAppProjectionError(`${field} content`);
  return text;
}

function optionalProjectionContent(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || utf8Length(value) > maximum || value.includes('\0')) localAppProjectionError(`${field} content`);
  return value;
}

function mimeProjection(value: unknown): string {
  const mime = boundedProjectionText(value, 'artifact mimeType', 128);
  if (!mime.includes('/')) localAppProjectionError('artifact mimeType');
  return mime;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return Boolean(value && typeof value === 'object' && typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function');
}

function hasControl(value: string): boolean {
  return /[\u0000-\u001f\u007f]/u.test(value);
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function invalidAIInput(reason: string): never {
  return localAppError(`Local-app AI input is invalid: ${reason}.`, 'SDK_LOCAL_APP_INPUT_INVALID', 'provide_exact_local_app_ai_input');
}

function adapterInputError(reason: string): never {
  return localAppError(`Runtime Scenario Job cannot use the Local App carrier: ${reason}.`, 'SDK_LOCAL_APP_INPUT_INVALID', 'use_admitted_local_app_scenario_fields');
}

function runtimeTranscriptionFromLocal(value: NimiLocalAppSpeechTranscript | undefined): LocalAppScenarioJob['transcription'] {
  return value ? { status: value.status === 'transcribed' ? SpeechTranscriptStatus.TRANSCRIBED : SpeechTranscriptStatus.NO_SPEECH, text: value.text, language: value.language, words: value.words.map((word) => ({ ...word })),
    ...(value.diarization?{diarization:{status:value.diarization.status==='diarized'?SpeechDiarizationStatus.DIARIZED:SpeechDiarizationStatus.NO_SPEAKERS,durationSeconds:value.diarization.durationSeconds,intervals:value.diarization.intervals.map((interval)=>({...interval}))}}:{}) } : undefined;
}

function copyTextAnnotationResult(value?: NimiLocalAppTextAnnotationResult) {
  return value ? { documents: value.documents.map((doc) => ({ text: doc.text, language: doc.language,
    tokens: doc.tokens.map((token) => ({ ...token })), sentences: doc.sentences.map((sentence) => ({ ...sentence })) })) } : undefined;
}

export function validateNimiLocalAppScenarioSpec(
  value: unknown,
  execute: boolean,
): NimiLocalAppScenarioExecuteShellSpec | NimiLocalAppScenarioJobSpec {
  const record = asRecord(value);
  if (record?.type === 'text-decide') {
    if (!execute) invalidAIInput('text-decide is a synchronous Scenario, not an async Job');
    return validateNimiLocalAppTextDecideShellSpec(record);
  }
  return validateScenarioSpec(value as Exclude<NimiLocalAppScenarioExecuteSpec, NimiLocalAppTextDecideSpec> | NimiLocalAppScenarioJobSpec, execute);
}

export function projectNimiLocalAppScenarioExecuteResult(
  value: unknown,
  options?: { readonly decide?: NimiLocalAppTextDecideShellSpec; readonly rerankCount?: number },
): NimiLocalAppScenarioExecuteResult {
  return projectScenarioExecute(value, options?.decide, options?.rerankCount);
}

export function projectNimiLocalAppScenarioJobSubmitResult(value: unknown): NimiLocalAppScenarioJobSubmitResult {
  return projectScenarioJobSubmit(value);
}

export function projectNimiLocalAppScenarioJobGetResult(value: unknown): NimiLocalAppScenarioJobGetResult {
  return projectScenarioJobGet(value);
}

export function projectNimiLocalAppScenarioJobEnvelope(value: unknown): { readonly job: NimiLocalAppScenarioJob } {
  return projectScenarioJobEnvelope(value);
}

export function projectNimiLocalAppScenarioJob(value: unknown): NimiLocalAppScenarioJob {
  return projectScenarioJob(value);
}

export function projectNimiLocalAppScenarioArtifacts(value: unknown): readonly NimiLocalAppScenarioArtifact[] {
  return projectArtifacts(value);
}

export function projectNimiLocalAppArtifactReadResult(value: unknown): { readonly bytes: Uint8Array; readonly mimeType: string; readonly sizeBytes: number } {
  return projectArtifactRead(value);
}

export function projectNimiLocalAppVoiceAsset(value: unknown): NimiLocalAppVoiceAsset {
  return projectVoiceAsset(value);
}

export function projectNimiLocalAppVoiceAssetsListResult(value: unknown): NimiLocalAppVoiceAssetsListResult {
  return projectVoiceAssetsList(value);
}

export function projectNimiLocalAppScenarioJobEvent(value: unknown): NimiLocalAppScenarioJobEvent {
  return projectScenarioJobEvent(value);
}

export function projectNimiLocalAppTextTurnEvent(value: unknown): NimiLocalAppTextTurnEvent {
  return projectTextTurnEvent(value);
}

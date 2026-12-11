import type { BrowserDataUrlAttachment } from '@nimiplatform/kit/features/chat/headless';
import type { StudioParameterValue } from './parameters.js';
import type { StudioRunConfigSnapshot, StudioRunHistoryRecord } from './history.js';
import type { NimiLocalAppAudioInstrumentPartKind, NimiLocalAppVisionLocateResult, NimiLocalAppMusicGeneration, NimiLocalAppMusicTranscription, NimiLocalAppSpeechTranscript, NimiLocalAppTextAnnotationResult, NimiLocalAppVideoFaceSwapSummary, NimiLocalAppVoiceConversion } from '@nimiplatform/sdk/app';
import type { NimiRuntimeScenarioJob, NimiRuntimeScenarioArtifact } from '@nimiplatform/sdk/runtime';
import type { NimiExecutionDiagnostic } from '@nimiplatform/sdk/types';

export type StudioRuntimeCapabilityDescriptor = {
  readonly id: string;
  readonly label: string;
  readonly missingSurface?: string;
};

export type StudioTrace = {
  readonly traceId?: string;
};

export type StudioEmbeddingRetrieval = {
  readonly query: string;
  readonly matches: readonly { readonly inputIndex: number; readonly excerpt: string; readonly score: number }[];
};

export type StudioManagedArtifact = {
  readonly artifactRole?: 'primary' | 'preview';
  readonly relativePath: string;
  readonly mediaType?: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly displayName?: string;
  readonly previewSource: 'managed-asset';
  readonly speechAlignment?: NimiRuntimeScenarioArtifact['speechAlignment'];
};

export type StudioMusicGeneration = Pick<NimiLocalAppMusicGeneration, 'termination' | 'actualSeed' | 'audioInfo'> & {
  readonly mixRelativePath: string;
  readonly generatedScore?: {
    readonly relativePath: string;
    readonly format: 'abc' | 'midi';
    readonly origin: 'generated-plan' | 'transcribed-estimate';
    readonly truncated: boolean;
  };
};

export type StudioMusicTranscription = Pick<NimiLocalAppMusicTranscription, 'sourceInfo' | 'inputRange' | 'completeness' | 'origin'> & {
  readonly sourceAudio: StudioManagedArtifact;
  readonly scores: readonly { readonly relativePath: string; readonly format: 'abc' | 'midi'; readonly part: string }[];
  readonly timelineRelativePath?: string;
};

export type StudioVoiceConversion = Pick<NimiLocalAppVoiceConversion, 'sourceInfo' | 'inputRange' | 'vocalInfo' | 'lengthRelation' | 'durationDeltaMs'> & {
  readonly sourceVocal: StudioManagedArtifact;
  readonly targetVoice?: StudioManagedArtifact;
  readonly vocal: StudioManagedArtifact;
};

export type StudioAudioSeparationInstrumentPart = {
  readonly kind: NimiLocalAppAudioInstrumentPartKind;
  readonly artifact: StudioManagedArtifact;
};

export type StudioAudioSeparationRequest =
  | { readonly kind: 'full-source' }
  | { readonly kind: 'range'; readonly startSeconds: number; readonly endSeconds?: number };

export type StudioAudioSeparation = {
  readonly request?: StudioAudioSeparationRequest;
  readonly sourceAudio: StudioManagedArtifact;
  readonly vocals: StudioManagedArtifact;
  readonly background: StudioManagedArtifact;
  readonly instrumentParts?: readonly StudioAudioSeparationInstrumentPart[];
};

// Input facts recorded per role. The bytes themselves are never retained, so a
// rerun requires choosing the media again.
export type StudioFaceSwapInputRole = 'reference-image' | 'target-image' | 'target-video';

export type StudioFaceSwapInput = {
  readonly role: StudioFaceSwapInputRole;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
};

export type StudioFaceSwap = {
  readonly inputs: readonly StudioFaceSwapInput[];
  readonly noFacePolicy?: 'fail' | 'preserve-frame';
  readonly video?: NimiLocalAppVideoFaceSwapSummary;
};

export type StudioJsonValue = null | boolean | number | string | readonly StudioJsonValue[] | { readonly [key: string]: StudioJsonValue };

// One ordered text model step, or the tool results the App returned for it.
export type StudioTextExchangeItem =
  | { readonly type: 'reasoning-summary'; readonly text: string }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'reasoning-continuity'; readonly carrierKind: string; readonly version: number; readonly payloadBytes: number }
  | { readonly type: 'tool-call'; readonly toolCallId: string; readonly toolName: string; readonly arguments: StudioJsonValue }
  | { readonly type: 'tool-result'; readonly toolCallId: string; readonly toolName: string; readonly result: StudioJsonValue; readonly isError: boolean };

export type StudioTextExchangeStep = {
  readonly origin: 'model' | 'app';
  readonly finishReason?: string;
  readonly traceId?: string;
  readonly items: readonly StudioTextExchangeItem[];
};

// One answer per submitted question, in submitted order. A choice keeps the
// selected candidate and the probability of every submitted candidate in
// submitted order; a yes/no question keeps only the probability that its true
// criterion holds.
export type StudioTextDecisionProbability = {
  readonly candidateId: string;
  readonly probability: number;
};

export type StudioTextDecisionAnswer =
  | { readonly questionId:string; readonly kind:'score'; readonly score:number; readonly levels:readonly string[]; readonly probabilities:readonly number[] }
  | { readonly questionId: string; readonly kind: 'choice'; readonly selectedCandidateId: string; readonly probabilities: readonly StudioTextDecisionProbability[] }
  | { readonly questionId: string; readonly kind: 'boolean'; readonly trueProbability: number };

export type StudioSessionSummary = {
  readonly audioUsage?: { readonly audioSeconds: number; readonly final: boolean };
  readonly closure?: { readonly localResourcesReleased: boolean; readonly providerSessionClosed: boolean };
  readonly capabilityContract: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly ending: 'closed' | 'terminated';
  readonly terminalReason: string;
  readonly observed: Readonly<Record<string, number>>;
};

export type StudioTypedOutput =
  | { readonly kind: 'speaker-embedding'; readonly jobId: string; readonly spaceId: string; readonly vector: readonly number[] }
  | { readonly kind: 'vision-locate'; readonly jobId: string; readonly result: NimiLocalAppVisionLocateResult; readonly sourceImage?: StudioManagedArtifact; readonly imagePreviewUrl?: string }
  | { readonly kind: 'text'; readonly text: string; readonly finishReason: string; readonly inputTokens?: number; readonly outputTokens?: number; readonly totalTokens?: number; readonly streamed: boolean; readonly sourceImage?: StudioManagedArtifact }
  // spaceId is absent only on records saved before the result retained it.
  | { readonly kind: 'embedding'; readonly vectorCount: number; readonly dimensions: number; readonly spaceId?: string; readonly sample: number[]; readonly totalTokens?: number; readonly retrieval?: StudioEmbeddingRetrieval }
  | { readonly kind: 'artifacts'; readonly sourceImage?: StudioManagedArtifact; readonly musicGeneration?: StudioMusicGeneration; readonly musicTranscription?: StudioMusicTranscription; readonly voiceConversion?: StudioVoiceConversion; readonly audioSeparation?: StudioAudioSeparation; readonly faceSwap?: StudioFaceSwap; readonly jobId: string; readonly jobState: string; readonly artifactCount: number; readonly artifacts: StudioManagedArtifact[]; readonly firstArtifact?: StudioManagedArtifact }
  // The complete annotation lives in the saved document; it is attached only
  // after the current run or a verified read of that document.
  | { readonly kind: 'text-annotation'; readonly jobId: string; readonly jobState: string; readonly language: string; readonly documentCount: number; readonly tokenCount: number; readonly sentenceCount: number; readonly document: StudioManagedArtifact; readonly annotation?: NimiLocalAppTextAnnotationResult }
  | { readonly kind: 'text-exchange'; readonly scenario: 'tool-call' | 'structured-output' | 'json-object'; readonly steps: readonly StudioTextExchangeStep[]; readonly text: string; readonly structured?: StudioJsonValue }
  | { readonly kind: 'text-decision'; readonly answers: readonly StudioTextDecisionAnswer[] }
  | ({ readonly kind: 'session' } & StudioSessionSummary)
  | { readonly kind: 'transcript'; readonly text: string; readonly jobId: string; readonly jobState: string; readonly artifactCount: number; readonly transcription?: NimiLocalAppSpeechTranscript }
  | { readonly kind: 'voice-asset'; readonly preview?: StudioManagedArtifact; readonly expiresAt?: string; readonly inputTokens?: number; readonly outputTokens?: number; readonly jobId: string; readonly jobState: string; readonly voiceAssetId: string; readonly creationSource: 'reference-audio' | 'text-description'; readonly assetStatus: string; readonly voiceReference: { readonly kind: 'voice_asset_id'; readonly voiceAssetId: string } }
  | { readonly kind: 'voice-catalog'; readonly voiceCount: number; readonly sample: Array<{ readonly voiceId: string; readonly creationSource: string; readonly status: string }> };

export type StudioTypedSuccess = {
  readonly recordedHistory?: StudioRunHistoryRecord;
  readonly ok: true;
  readonly capabilityId: string;
  readonly capabilityLabel: string;
  readonly message: string;
  readonly output: StudioTypedOutput;
  readonly trace?: StudioTrace;
};

export type StudioNonSuccessReason =
  | 'runtime-unavailable'
  | 'input-invalid'
  | 'sdk-method-unavailable'
  | 'principal-unauthorized'
  | 'operation-aborted'
  | 'runtime-canceled'
  | 'runtime-timeout'
  | 'stream-interrupted'
  | 'runtime-call-failed';

export type StudioNonSuccessDiagnostics = {
  readonly reasonCode: string;
  readonly actionHint?: string;
  readonly traceId?: string;
  readonly retryable?: boolean;
  readonly source?: string;
  readonly diagnostic?: NimiExecutionDiagnostic;
};

export type StudioNonSuccess = {
  readonly recordedHistory?: StudioRunHistoryRecord;
  readonly ok: false;
  readonly capabilityId: string;
  readonly reason: StudioNonSuccessReason;
  readonly message: string;
  readonly actionHint: string;
  readonly missingSurface?: string;
  readonly diagnostics?: StudioNonSuccessDiagnostics;
  // Owner-confirmed FAILED, CANCELED or TIMEOUT on this exact Job.
  readonly terminalJobFailure?: true;
  readonly recoveryCleanupUnconfirmed?: true;
  // Present only when the owner had already issued the Job before it ended.
  readonly jobId?: string;
};

export type StudioCapabilityRunResult = StudioTypedSuccess | StudioNonSuccess;

export type StudioRuntimeInspection = {
  readonly status: 'connected' | 'unavailable';
  readonly mode: string;
  readonly detail: string;
};

export type StudioCapabilityRunInput = {
  readonly recordedRunConfig?: StudioRunConfigSnapshot;
  readonly recordedCreatedAt?: string;
  readonly recordedPrompt?: string;
  readonly capabilityId: string;
  readonly prompt: string;
  readonly scenarioId?: string;
  /** Explicit user cancellation; observationSignal only detaches the view. */
  readonly signal?: AbortSignal;
  readonly observationSignal?: AbortSignal;
  readonly onObservation?: (response: import("@nimiplatform/sdk/runtime").NimiRuntimeScenarioJobObservation) => void;
  readonly onPartial?: (accumulatedText: string) => void;
  readonly onJobUpdate?: (job: NimiRuntimeScenarioJob) => void;
  readonly attachments?: BrowserDataUrlAttachment[];
  readonly directive?: string;
  readonly parameters?: StudioParameterValue;
};

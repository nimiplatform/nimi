import { rejectJobBusinessTimeout } from './runtime-identity.js';
import type { NimiRuntimeScenarioJobObservation } from '@nimiplatform/kit/core/sdk-contract';
import {
  ExecutionMode,
  RoutePolicyConstraint,
  MusicScoreFormat, MusicScoreConditioning, MusicGenerationTermination, MusicScoreOrigin,
  toRuntimeMediaInputItem,
  validateNimiLocalAppMusicGenerateSpec, validateNimiLocalAppMusicGeneration,
  type NimiLocalAppMusicGenerateSpec, type NimiLocalAppMusicGeneration,
  ReasonCode,
  ScenarioJobStatus,
  ScenarioType,
  asNimiError,
  buildNimiRuntimeScenarioJobIdentity,
  createNimiError,
  runNimiRuntimeScenarioJob,
  observeNimiRuntimeScenarioJob,
  type NimiError,
  type NimiRuntimeScenarioJobResult,
  type NimiProtectedLocalScenarioJobClient,
  type RuntimeTypedCallOptions,
  type ScenarioJob,
  type SubmitScenarioJobRequest,
} from '@nimiplatform/kit/core/sdk-contract';
import {
  runtimeScenarioJobNonSuccessReasonFromError,
  type RuntimeScenarioJobNonSuccessReason,
} from './runtime-diagnostics.js';

export type RuntimeMusicGenerateArtifact = {
  readonly artifactId: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly durationMs: number;
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly frameCount?: number;
};

export type RuntimeMusicGenerateResult =
  | {
      readonly ok: true;
      readonly capabilityId: 'music.generate';
      readonly message: string;
      readonly output: {
        readonly kind: 'music-artifacts';
        readonly jobId: string;
        readonly jobStatus: string;
        readonly artifactCount: number;
        readonly generation: NimiLocalAppMusicGeneration;
        readonly firstArtifact: RuntimeMusicGenerateArtifact;
        readonly artifacts: readonly RuntimeMusicGenerateArtifact[];
      };
      readonly trace?: { readonly traceId?: string; readonly modelResolved?: string };
    }
  | { readonly ok: false; readonly capabilityId: 'music.generate'; readonly reason: RuntimeScenarioJobNonSuccessReason | 'input-invalid'; readonly message: string; readonly error: NimiError };

export type RuntimeMusicGenerateInput = Omit<NimiLocalAppMusicGenerateSpec, 'type'> & {
  readonly runtime: { readonly ai: NimiProtectedLocalScenarioJobClient };
  readonly appId: string;
  readonly subjectUserId?: string;
  readonly scenarioId: string;
  readonly surfaceId: string;

  readonly callOptions?: RuntimeTypedCallOptions;
  readonly observationSignal?: AbortSignal;
  readonly getIntervalMs?: number;
  readonly onObservation?: (response: NimiRuntimeScenarioJobObservation) => void;
  readonly signal?: AbortSignal;
  readonly abortReason?: string;
  readonly onJobUpdate?: (job: ScenarioJob) => void;
};

// Executes the sole App-facing Music path. The required client is the SDK App
// protected Local App Scenario Job adapter, never an unprotected Runtime client.
export async function runRuntimeMusicGenerate(input: RuntimeMusicGenerateInput): Promise<RuntimeMusicGenerateResult> {
  try {
    rejectJobBusinessTimeout(input);
    const spec = validateNimiLocalAppMusicGenerateSpec({
      type: 'music-generate', prompt: input.prompt, lyrics: input.lyrics,
      ...(input.durationSeconds !== undefined ? { durationSeconds: input.durationSeconds } : {}),
      ...(input.instrumental !== undefined ? { instrumental: input.instrumental } : {}),
      ...(input.seed !== undefined ? { seed: input.seed } : {}),
      ...(input.score !== undefined ? { score: input.score } : {}),
      ...(input.scoreConditioning !== undefined ? { scoreConditioning: input.scoreConditioning } : {}),
      ...(input.returnGeneratedScore !== undefined ? { returnGeneratedScore: input.returnGeneratedScore } : {}),
      ...(input.audioReference !== undefined ? { audioReference: input.audioReference } : {}),
      ...(input.videoReference !== undefined ? { videoReference: input.videoReference } : {}),
    });
    const identity = buildNimiRuntimeScenarioJobIdentity({ appId: input.appId, capabilityId: 'music.generate', scenarioId: input.scenarioId });
    const inputs = [
      ...(spec.score
        ? [toRuntimeMediaInputItem({
            role: 'score',
            mediaKind: 'score',
            ref: { artifactId: spec.score.artifactId },
            attributes: { scoreFormat: spec.score.format },
          })]
        : []),
      ...(spec.audioReference
        ? [toRuntimeMediaInputItem({
            role: 'reference',
            mediaKind: 'audio',
            ref: { artifactId: spec.audioReference.artifactId },
            ...(spec.audioReference.range
              ? {
                  attributes: {
                    audioRange: {
                      startFrame: String(spec.audioReference.range.startFrame),
                      endFrame: String(spec.audioReference.range.endFrame),
                    },
                  },
                }
              : {}),
          })]
        : []),
      ...(spec.videoReference
        ? [toRuntimeMediaInputItem({
            role: 'reference',
            mediaKind: 'video',
            ref: { artifactId: spec.videoReference.artifactId },
          })]
        : []),
    ];
    const request: SubmitScenarioJobRequest = {
      head: { appId: requireMusicText(input.appId, 'appId'), subjectUserId: normalizeText(input.subjectUserId), timeoutMs: 0, routePolicy: RoutePolicyConstraint.UNSPECIFIED },
      scenarioType: ScenarioType.MUSIC_GENERATE,
      executionMode: ExecutionMode.ASYNC_JOB,
      spec: { spec: { oneofKind: 'musicGenerate', musicGenerate: {
        prompt: spec.prompt, lyrics: spec.lyrics, negativePrompt: '', style: '', title: '', durationSeconds: spec.durationSeconds ?? 0,
        instrumental: spec.instrumental ?? false, seed: spec.seed, returnGeneratedScore: spec.returnGeneratedScore ?? false,
        scoreConditioning: spec.scoreConditioning === 'melody-only' ? MusicScoreConditioning.MELODY_ONLY : spec.scoreConditioning === 'melody-and-harmony' ? MusicScoreConditioning.MELODY_AND_HARMONY : MusicScoreConditioning.UNSPECIFIED,
        inputs,
      } } },
      requestId: identity.requestId,
      idempotencyKey: identity.idempotencyKey,
      labels: { scenarioId: input.scenarioId, surfaceId: input.surfaceId },
      extensions: [],
    };
    const result = await runNimiRuntimeScenarioJob({ ai: input.runtime.ai, request, callOptions: input.callOptions, signal: input.signal, observationSignal: input.observationSignal, abortReason: input.abortReason, getIntervalMs: input.getIntervalMs, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate });
    return projectRuntimeMusicGeneration(result);
  } catch (cause) {
    return musicGenerationFailure(cause);
  }
}

/** Observe and retrieve an existing music Job. No submit or automatic replay occurs. */
export async function observeRuntimeMusicGeneration(
  input: Pick<RuntimeMusicGenerateInput, 'runtime' | 'callOptions' | 'signal' | 'abortReason' | 'onJobUpdate' | 'getIntervalMs' | 'onObservation'> & { readonly jobId: string; readonly cancelSignal?: AbortSignal },
): Promise<RuntimeMusicGenerateResult> {
  try {
    const result = await observeNimiRuntimeScenarioJob({ cancelSignal: input.cancelSignal, ai: input.runtime.ai, jobId: input.jobId,
      scenarioType: ScenarioType.MUSIC_GENERATE, callOptions: input.callOptions, signal: input.signal,
      abortReason: input.abortReason, getIntervalMs: input.getIntervalMs, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate });
    return projectRuntimeMusicGeneration(result);
  } catch (cause) { return musicGenerationFailure(cause); }
}

function projectRuntimeMusicGeneration(result: NimiRuntimeScenarioJobResult): RuntimeMusicGenerateResult {
    const value = result.job.musicGeneration;
    if (!value) throw new Error('Runtime music.generate returned no typed generation result');
    const artifacts = result.artifacts.map((artifact) => ({ artifactId: artifact.artifactId, mimeType: artifact.mimeType,
      sha256: artifact.sha256, sizeBytes: Number(artifact.sizeBytes), durationMs: Number(artifact.durationMs), sampleRateHz: artifact.sampleRateHz,
      channels: artifact.channels, ...(Number(artifact.frameCount) > 0 ? { frameCount: Number(artifact.frameCount) } : {}) }));
    const generation = validateNimiLocalAppMusicGeneration({
      mixArtifactId: value.mixArtifactId,
      termination: ({ [MusicGenerationTermination.UNKNOWN]: 'unknown', [MusicGenerationTermination.MODEL_END]: 'model-end', [MusicGenerationTermination.BUDGET_LIMIT]: 'budget-limit' } as Record<number, string>)[value.termination],
      ...(value.actualSeed !== undefined ? { actualSeed: value.actualSeed } : {}),
      audioInfo: value.audioInfo ? { ...value.audioInfo, frameCount: Number(value.audioInfo.frameCount), durationMs: Number(value.audioInfo.durationMs) } : undefined,
      ...(value.generatedScore ? { generatedScore: { artifactId: value.generatedScore.artifactId, truncated: value.generatedScore.truncated,
        format: value.generatedScore.format === MusicScoreFormat.ABC ? 'abc' : undefined,
        origin: value.generatedScore.origin === MusicScoreOrigin.GENERATED_PLAN ? 'generated-plan' : undefined } } : {}),
    }, artifacts);
    const projected = artifacts.find((artifact) => artifact.artifactId === generation.mixArtifactId)!;
    return {
      ok: true,
      capabilityId: 'music.generate',
      message: `Runtime music.generate completed with ${artifacts.length} artifacts.`,
      output: { kind: 'music-artifacts', jobId: result.job.jobId, jobStatus: musicJobStatusName(result.job.status), artifactCount: artifacts.length, generation, firstArtifact: projected, artifacts },
      trace: { ...(result.traceId ? { traceId: result.traceId } : {}), ...(result.job.modelResolved ? { modelResolved: result.job.modelResolved } : {}) },
    };
}

function musicGenerationFailure(cause: unknown): RuntimeMusicGenerateResult {
    const error = asNimiError(cause, { reasonCode: ReasonCode.RUNTIME_CALL_FAILED, actionHint: 'inspect_runtime_music_execution', source: 'runtime' });
    const reasonCode = normalizeText(error.reasonCode) || normalizeText(error.code);
    return { ok: false, capabilityId: 'music.generate', reason: reasonCode === ReasonCode.SDK_AI_INPUT_INVALID || reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID' || reasonCode.startsWith('SDK_GENERATION_') ? 'input-invalid' : runtimeScenarioJobNonSuccessReasonFromError(error), message: error.message, error };
}

function requireMusicText(value: unknown, field: string): string {
  const text = normalizeText(value);
  if (!text || new TextEncoder().encode(text).byteLength > 32 * 1024) {
    throw createNimiError({
      message: `music ${field} is invalid`,
      code: ReasonCode.SDK_AI_INPUT_INVALID,
      reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
      actionHint: `provide_music_${field}`,
      source: 'sdk',
    });
  }
  return text;
}

function musicJobStatusName(status: ScenarioJobStatus): string {
  return ScenarioJobStatus[status] || String(status);
}

function normalizeText(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }

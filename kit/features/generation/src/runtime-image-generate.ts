import type { NimiRuntimeScenarioJobObservation } from '@nimiplatform/kit/core/sdk-contract';
import {
  observeNimiRuntimeScenarioJob, ScenarioType,
  ReasonCode,
  RoutePolicy,
  ScenarioJobStatus,
  asNimiError,
  buildNimiRuntimeScenarioJobIdentity,
  runNimiRuntimeImageGeneration,
  type NimiError,
  type NimiRuntimeScenarioArtifact,
  type NimiScenarioJobClient,
  type RuntimeTypedCallOptions,
  type ScenarioJob,
} from '@nimiplatform/kit/core/sdk-contract';
import {
  runtimeScenarioJobNonSuccessReasonFromError,
  type RuntimeScenarioJobNonSuccessReason,
} from './runtime-diagnostics.js';

export type RuntimeImageGenerateNonSuccessReason =
  | RuntimeScenarioJobNonSuccessReason
  | 'input-invalid';

export type RuntimeImageGenerateArtifactPreviewSource =
  | 'hosted-uri'
  | 'inline-bytes'
  | 'metadata-only';

export type RuntimeImageGenerateArtifactSummary = {
  readonly artifactId?: string;
  readonly sha256?: string;
  readonly mimeType: string;
  readonly uri?: string;
  readonly previewUrl?: string;
  readonly previewSource: RuntimeImageGenerateArtifactPreviewSource;
  readonly sizeBytes?: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly seed?: number;
};

export type RuntimeImageGenerateTrace = {
  readonly traceId?: string;
  readonly modelResolved?: string;
  readonly routeDecision?: string;
};

export type RuntimeImageGenerateOutput = {
  readonly kind: 'image-artifacts';
  readonly jobId: string;
  readonly jobStatus: string;
  readonly artifactCount: number;
  readonly firstArtifact?: RuntimeImageGenerateArtifactSummary;
  readonly artifacts: readonly RuntimeImageGenerateArtifactSummary[];
};

export type RuntimeImageGenerateSuccess = {
  readonly ok: true;
  readonly capabilityId: 'image.generate';
  readonly message: string;
  readonly output: RuntimeImageGenerateOutput;
  readonly trace?: RuntimeImageGenerateTrace;
};

export type RuntimeImageGenerateNonSuccess = {
  readonly ok: false;
  readonly capabilityId: 'image.generate';
  readonly reason: RuntimeImageGenerateNonSuccessReason;
  readonly message: string;
  readonly error: NimiError;
};

export type RuntimeImageGenerateResult = RuntimeImageGenerateSuccess | RuntimeImageGenerateNonSuccess;

export type RuntimeImageGenerateRuntime = {
  readonly ai: NimiScenarioJobClient;
};

export type RuntimeImageGenerateInput = {
  readonly runtime: RuntimeImageGenerateRuntime;
  readonly appId: string;
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly count?: number;
  readonly size?: string;
  readonly aspectRatio?: string;
  readonly quality?: string;
  readonly style?: string;
  readonly seed?: string | number | bigint;
  readonly referenceImages?: readonly string[];
  readonly referenceImageArtifactIds?: readonly string[];
  readonly referenceImageArtifactId?: string;
  readonly mask?: string;
  readonly maskArtifactId?: string;
  readonly complexity?: '' | 'low' | 'medium' | 'high';
  readonly outputFormat?: '' | 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
  readonly markup?: string;
  readonly markupArtifactId?: string;
  readonly frameCount?: number;
  readonly frameDurationMs?: number;
  readonly controlImage?: Parameters<typeof runNimiRuntimeImageGeneration>[0]['controlImage'];
  readonly responseFormat?: string;
  readonly scenarioId: string;
  readonly subjectUserId?: string;
  readonly surfaceId: string;
  readonly metadata?: Readonly<Record<string, string | undefined>>;
  readonly callOptions?: RuntimeTypedCallOptions;
  readonly onJobUpdate?: (job: ScenarioJob) => void;
  readonly observationSignal?: AbortSignal;
  readonly getIntervalMs?: number;
  readonly onObservation?: (response: NimiRuntimeScenarioJobObservation) => void;
  readonly signal?: AbortSignal;
  readonly abortReason?: string;
};

/**
 * Executes owner-driven image.generate through the Runtime Scenario job API.
 * The request carries App/capability input only; AIConfig route, local
 * configuration, model selection, and execution target remain Runtime-owned.
 */
export async function runRuntimeImageGenerate(
  input: RuntimeImageGenerateInput,
): Promise<RuntimeImageGenerateResult> {
  try {
    const identity = buildNimiRuntimeScenarioJobIdentity({
      appId: input.appId,
      capabilityId: 'image.generate',
      scenarioId: input.scenarioId,
    });
    const result = await runNimiRuntimeImageGeneration({
      runtime: { ai: input.runtime.ai },
      head: {
        appId: input.appId,
        ...(input.subjectUserId ? { subjectUserId: input.subjectUserId } : {}),
      },
      prompt: input.prompt,
      ...(input.negativePrompt !== undefined ? { negativePrompt: input.negativePrompt } : {}),
      ...(input.count !== undefined ? { count: input.count } : {}),
      ...(input.size !== undefined ? { size: input.size } : {}),
      ...(input.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
      ...(input.quality !== undefined ? { quality: input.quality } : {}),
      ...(input.style !== undefined ? { style: input.style } : {}),
      ...(input.seed !== undefined ? { seed: input.seed } : {}),
      ...(input.referenceImages !== undefined ? { referenceImages: input.referenceImages } : {}),
      ...(input.referenceImageArtifactIds !== undefined ? { referenceImageArtifactIds: input.referenceImageArtifactIds } : {}),
      ...(input.referenceImageArtifactId !== undefined ? { referenceImageArtifactId: input.referenceImageArtifactId } : {}),
      ...(input.mask !== undefined ? { mask: input.mask } : {}),
      ...(input.maskArtifactId !== undefined ? { maskArtifactId: input.maskArtifactId } : {}),
      ...(input.complexity !== undefined ? { complexity: input.complexity } : {}),
      ...(input.outputFormat !== undefined ? { outputFormat: input.outputFormat } : {}),
      ...(input.markup !== undefined ? { markup: input.markup } : {}),
      ...(input.markupArtifactId !== undefined ? { markupArtifactId: input.markupArtifactId } : {}),
      ...(input.frameCount !== undefined ? { frameCount: input.frameCount } : {}),
      ...(input.frameDurationMs !== undefined ? { frameDurationMs: input.frameDurationMs } : {}),
      ...(input.controlImage !== undefined ? { controlImage: input.controlImage } : {}),
      ...(input.responseFormat !== undefined ? { responseFormat: input.responseFormat } : {}),
      requestId: identity.requestId,
      idempotencyKey: identity.idempotencyKey,
      labels: imageScenarioLabels(input),
      ...(input.callOptions !== undefined ? { callOptions: input.callOptions } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      observationSignal: input.observationSignal,
      ...(input.abortReason !== undefined ? { abortReason: input.abortReason } : {}),
      getIntervalMs: input.getIntervalMs,
      onObservation: input.onObservation,
      ...(input.onJobUpdate !== undefined ? { onJobUpdate: input.onJobUpdate } : {}),
    });
    return projectImageGenerate(result);
  } catch (cause) {
    const error = asNimiError(cause, {
      reasonCode: ReasonCode.RUNTIME_CALL_FAILED,
      actionHint: 'inspect_runtime_image_execution',
      source: 'runtime',
    });
    return {
      ok: false,
      capabilityId: 'image.generate',
      reason: imageNonSuccessReasonFromError(error),
      message: error.message,
      error,
    };
  }
}

function imageScenarioLabels(input: RuntimeImageGenerateInput): Record<string, string> {
  return Object.fromEntries(Object.entries({
    scenarioId: input.scenarioId,
    surfaceId: input.surfaceId,
    ...(input.metadata ?? {}),
  }).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim().length > 0));
}

function toImageArtifactSummary(
  artifact: NimiRuntimeScenarioArtifact,
): RuntimeImageGenerateArtifactSummary {
  const mimeType = normalizeText(artifact.mimeType) || 'image/png';
  const uri = normalizeText(artifact.uri);
  const artifactId = normalizeText(artifact.artifactId);
  const sizeBytes = imageArtifactSize(artifact);
  const seed = imageArtifactSeed(artifact);
  const base = {
    ...(artifactId ? { artifactId } : {}),
    ...(artifact.sha256 ? { sha256: artifact.sha256 } : {}),
    mimeType,
    ...(uri ? { uri } : {}),
    ...(sizeBytes > 0 ? { sizeBytes } : {}),
    ...(artifact.width > 0 ? { width: artifact.width } : {}),
    ...(artifact.height > 0 ? { height: artifact.height } : {}),
    ...(Number(artifact.durationMs) > 0 ? { durationMs: Number(artifact.durationMs) } : {}),
    ...(seed !== undefined ? { seed } : {}),
  };
  if (uri) {
    return { ...base, previewUrl: uri, previewSource: 'hosted-uri' };
  }
  if (artifact.bytes.length > 0) {
    return {
      ...base,
      previewUrl: `data:${mimeType};base64,${bytesToBase64(artifact.bytes)}`,
      previewSource: 'inline-bytes',
    };
  }
  // Kit never reads artifact bytes out-of-band; an artifactId-only projection
  // stays metadata-only until a runtime-artifact-read path is admitted.
  return { ...base, previewSource: 'metadata-only' };
}

function imageArtifactSeed(artifact: NimiRuntimeScenarioArtifact): number | undefined {
  const value = artifact.seed;
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value)
    || value < 0
    || value > 2_147_483_647) {
    throw new Error('Runtime image artifact returned an invalid concrete seed.');
  }
  return value;
}

function imageArtifactSize(artifact: NimiRuntimeScenarioArtifact): number {
  const declared = Number(normalizeText(artifact.sizeBytes));
  if (Number.isFinite(declared) && declared > 0) {
    return declared;
  }
  return artifact.bytes.length;
}

function imageGenerateTrace(
  job: ScenarioJob,
  traceId: string | undefined,
): RuntimeImageGenerateTrace | undefined {
  const resolvedTraceId = normalizeText(traceId) || normalizeText(job.traceId);
  const modelResolved = normalizeText(job.modelResolved);
  const routeDecision = RoutePolicy[job.routeDecision] || '';
  if (!resolvedTraceId && !modelResolved && !routeDecision) {
    return undefined;
  }
  return {
    ...(resolvedTraceId ? { traceId: resolvedTraceId } : {}),
    ...(modelResolved ? { modelResolved } : {}),
    ...(routeDecision ? { routeDecision } : {}),
  };
}

function imageJobStatusName(status: ScenarioJobStatus): string {
  return ScenarioJobStatus[status] || String(status);
}

function imageNonSuccessReasonFromError(error: NimiError): RuntimeImageGenerateNonSuccessReason {
  const reasonCode = normalizeText(error.reasonCode) || normalizeText(error.code);
  if (reasonCode === ReasonCode.SDK_AI_INPUT_INVALID || reasonCode.startsWith('SDK_GENERATION_')) {
    return 'input-invalid';
  }
  return runtimeScenarioJobNonSuccessReasonFromError(error);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Observes an existing Job. signal detaches; cancelSignal is explicit Cancel. */
export async function observeRuntimeImageGenerate(input: Pick<RuntimeImageGenerateInput,
  'runtime' | 'callOptions' | 'signal' | 'abortReason' | 'getIntervalMs' | 'onObservation' | 'onJobUpdate'> & { readonly jobId: string; readonly cancelSignal?: AbortSignal }): Promise<RuntimeImageGenerateResult> {
  try {
    const result = await observeNimiRuntimeScenarioJob({ ...input, ai: input.runtime.ai, scenarioType: ScenarioType.IMAGE_GENERATE });
    return projectImageGenerate(result);
  } catch (cause) {
    const error = asNimiError(cause, {
      reasonCode: ReasonCode.RUNTIME_CALL_FAILED,
      actionHint: 'inspect_runtime_image_execution',
      source: 'runtime',
    });
    return {
      ok: false,
      capabilityId: 'image.generate',
      reason: imageNonSuccessReasonFromError(error),
      message: error.message,
      error,
    };
  }
}

function projectImageGenerate(result: Awaited<ReturnType<typeof runNimiRuntimeImageGeneration>>): RuntimeImageGenerateSuccess {
  const artifacts = result.artifacts.map(toImageArtifactSummary);
  const trace = imageGenerateTrace(result.job, result.traceId);
  return {
    ok: true,
    capabilityId: 'image.generate',
    message: artifacts.length === 1
      ? 'Runtime image.generate completed with 1 artifact.'
      : `Runtime image.generate completed with ${artifacts.length} artifacts.`,
    output: {
      kind: 'image-artifacts',
      jobId: result.job.jobId,
      jobStatus: imageJobStatusName(result.job.status),
      artifactCount: artifacts.length,
      ...(artifacts[0] ? { firstArtifact: artifacts[0] } : {}),
      artifacts,
    },
    ...(trace ? { trace } : {}),
  };
}

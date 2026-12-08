import { rejectJobBusinessTimeout } from './runtime-identity.js';
import type { NimiRuntimeScenarioJobObservation } from '@nimiplatform/kit/core/sdk-contract';
import {
  ExecutionMode, RoutePolicyConstraint, ScenarioType, AudioInstrumentPartKind,
  validateNimiLocalAppAudioSeparation, buildNimiRuntimeScenarioJobIdentity, runNimiRuntimeScenarioJob, observeNimiRuntimeScenarioJob,
  asNimiError, createNimiError, ReasonCode,
  validateMediaInputItem, toRuntimeMediaInputItem,
  type NimiMediaInputItem,
  type NimiLocalAppAudioSeparation, type NimiProtectedLocalScenarioJobClient,
  type NimiRuntimeScenarioJobResult, type ScenarioJob, type NimiError,
} from '@nimiplatform/kit/core/sdk-contract';
import { runtimeScenarioJobNonSuccessReasonFromError, type RuntimeScenarioJobNonSuccessReason } from './runtime-diagnostics.js';

export type NimiLocalAppAudioSeparateSpec = {
  readonly type: 'audio-separate';
  readonly mimeType: string;
  readonly inputs: readonly NimiMediaInputItem[];
  readonly includeInstrumentParts?: boolean;
};

export type RuntimeAudioSeparationInput = Omit<NimiLocalAppAudioSeparateSpec, 'type'> & {
  readonly runtime: { readonly ai: NimiProtectedLocalScenarioJobClient };
  readonly appId: string; readonly scenarioId: string; readonly surfaceId: string;
  readonly observationSignal?: AbortSignal;
  readonly getIntervalMs?: number;
  readonly onObservation?: (response: NimiRuntimeScenarioJobObservation) => void;
  readonly signal?: AbortSignal; readonly abortReason?: string;
  readonly onJobUpdate?: (job: ScenarioJob) => void;
};
export type RuntimeAudioSeparationResult =
  | { readonly ok: true; readonly capabilityId: 'audio.separate'; readonly message: string;
      readonly output: { readonly kind: 'audio-separation'; readonly jobId: string; readonly jobStatus: string;
        readonly separation: NimiLocalAppAudioSeparation; readonly artifactCount: number;
        readonly artifacts: readonly { artifactId: string; mimeType: string; sizeBytes: number; sha256: string; durationMs: number; sampleRateHz: number; channels: number; frameCount?: number }[] };
      readonly trace?: { readonly traceId?: string } }
  | { readonly ok: false; readonly capabilityId: 'audio.separate'; readonly reason: RuntimeScenarioJobNonSuccessReason | 'input-invalid'; readonly message: string; readonly error: NimiError };

function inputError(): never {
  throw createNimiError({ message: 'Invalid audio separation input', reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID', actionHint: 'fix_input', source: 'sdk' });
}
const utf8Length = (value: string): number => new TextEncoder().encode(value).byteLength;
const hasControl = (value: string): boolean => /[\u0000-\u001f\u007f]/u.test(value);
const boundedToken = (value: unknown, maximum: number): boolean => typeof value === 'string' && value.trim() === value && utf8Length(value) <= maximum && !hasControl(value);
const onlyAllowedKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key));

function validateAudioSeparateSpec(value: unknown): NimiLocalAppAudioSeparateSpec {
  const record = value as Record<string, unknown> | undefined;
  if (!record || typeof record !== 'object' || Array.isArray(record)
    || !onlyAllowedKeys(record, ['type', 'mimeType', 'inputs', 'includeInstrumentParts'])
    || record.type !== 'audio-separate'
    || !boundedToken(record.mimeType, 128)
    || !Array.isArray(record.inputs)
    || record.inputs.length !== 1) {
    inputError();
  }
  const inputs = record.inputs.map((entry) => validateMediaInputItem(entry, { defaultMediaKind: 'audio', fail: inputError }));
  if (inputs[0]?.role !== 'source') inputError();
  if (record.includeInstrumentParts !== undefined && typeof record.includeInstrumentParts !== 'boolean') inputError();
  return {
    type: 'audio-separate',
    mimeType: record.mimeType as string,
    inputs,
    ...(record.includeInstrumentParts !== undefined ? { includeInstrumentParts: record.includeInstrumentParts } : {}),
  };
}

// @nimi-authority: rule.nimi.runtime.ai-provider.audio-separation
export async function runRuntimeAudioSeparation(input: RuntimeAudioSeparationInput): Promise<RuntimeAudioSeparationResult> {
  try {
    rejectJobBusinessTimeout(input);
    const spec = validateAudioSeparateSpec({
      type: 'audio-separate',
      mimeType: input.mimeType,
      inputs: input.inputs,
      ...(input.includeInstrumentParts !== undefined ? { includeInstrumentParts: input.includeInstrumentParts } : {}),
    });
    const identity = buildNimiRuntimeScenarioJobIdentity({ appId: input.appId, capabilityId: 'audio.separate', scenarioId: input.scenarioId });
    const result = await runNimiRuntimeScenarioJob({ ai: input.runtime.ai, request: {
      head: { appId: input.appId, subjectUserId: '', timeoutMs: 0, routePolicy: RoutePolicyConstraint.UNSPECIFIED }, scenarioType: ScenarioType.AUDIO_SEPARATE, executionMode: ExecutionMode.ASYNC_JOB,
      spec: { spec: { oneofKind: 'audioSeparate', audioSeparate: {
        mimeType: spec.mimeType,
        inputs: spec.inputs.map((entry) => toRuntimeMediaInputItem(entry, { defaultMediaKind: 'audio', fail: inputError })),
        includeInstrumentParts: spec.includeInstrumentParts ?? false,
      } } }, requestId: identity.requestId, idempotencyKey: identity.idempotencyKey, labels: { scenarioId: input.scenarioId, surfaceId: input.surfaceId }, extensions: [],
    }, signal: input.signal, observationSignal: input.observationSignal, abortReason: input.abortReason, getIntervalMs: input.getIntervalMs, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate });
    return project(result);
  } catch (error) { return failure(error); }
}

export async function observeRuntimeAudioSeparation(input: Pick<RuntimeAudioSeparationInput, 'runtime' | 'signal' | 'abortReason' | 'onJobUpdate' | 'getIntervalMs' | 'onObservation'> & { readonly jobId: string; readonly cancelSignal?: AbortSignal }): Promise<RuntimeAudioSeparationResult> {
  try { return project(await observeNimiRuntimeScenarioJob({ cancelSignal: input.cancelSignal, ai: input.runtime.ai, jobId: input.jobId, scenarioType: ScenarioType.AUDIO_SEPARATE, signal: input.signal, abortReason: input.abortReason, getIntervalMs: input.getIntervalMs, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate })); }
  catch (error) { return failure(error); }
}

function project(result: NimiRuntimeScenarioJobResult): RuntimeAudioSeparationResult {
  const value = result.job.audioSeparation;
  if (!value) throw new Error('Runtime audio.separate returned no typed separation');
  const artifacts = result.artifacts.map((artifact) => ({ artifactId: artifact.artifactId, mimeType: artifact.mimeType,
    sha256: artifact.sha256, sizeBytes: Number(artifact.sizeBytes), durationMs: Number(artifact.durationMs), sampleRateHz: artifact.sampleRateHz,
    channels: artifact.channels, ...(Number(artifact.frameCount) > 0 ? { frameCount: Number(artifact.frameCount) } : {}) }));
  const instrumentParts = (value.instrumentParts ?? []).map((part) => ({
    kind: ({ [AudioInstrumentPartKind.DRUMS]: 'DRUMS', [AudioInstrumentPartKind.BASS]: 'BASS', [AudioInstrumentPartKind.OTHER]: 'OTHER' } as Record<number, string>)[part.part],
    artifactId: part.artifactId }));
  const separation = validateNimiLocalAppAudioSeparation({
    vocalsArtifactId: value.vocalsArtifactId, backgroundArtifactId: value.backgroundArtifactId,
    ...(instrumentParts.length ? { instrumentParts } : {}) }, artifacts);
  return { ok: true, capabilityId: 'audio.separate', message: 'Audio separation returned committed vocals and background with instrument parts when produced.',
    output: { kind: 'audio-separation', jobId: result.job.jobId, jobStatus: 'completed', separation, artifactCount: artifacts.length, artifacts },
    trace: result.traceId ? { traceId: result.traceId } : undefined };
}
function failure(cause: unknown): RuntimeAudioSeparationResult {
  const error = asNimiError(cause, { reasonCode: ReasonCode.RUNTIME_CALL_FAILED, actionHint: 'inspect_runtime_audio_separation', source: 'runtime' });
  return { ok: false, capabilityId: 'audio.separate', reason: error.reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID' ? 'input-invalid' : runtimeScenarioJobNonSuccessReasonFromError(error), message: error.message, error };
}

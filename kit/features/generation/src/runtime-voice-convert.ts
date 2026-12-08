import { rejectJobBusinessTimeout } from './runtime-identity.js';
import type { NimiRuntimeScenarioJobObservation } from '@nimiplatform/kit/core/sdk-contract';
import {
  ExecutionMode, RoutePolicyConstraint, ScenarioType, VoiceConversionLengthRelation,
  toRuntimeMediaInputItem,
  validateNimiLocalAppVoiceConvertSpec, validateNimiLocalAppVoiceConversion, buildNimiRuntimeScenarioJobIdentity, runNimiRuntimeScenarioJob, observeNimiRuntimeScenarioJob,
  asNimiError, ReasonCode, type NimiLocalAppVoiceConvertSpec, type NimiLocalAppVoiceConversion, type NimiProtectedLocalScenarioJobClient,
  type NimiRuntimeScenarioJobResult, type ScenarioJob, type NimiError,
} from '@nimiplatform/kit/core/sdk-contract';
import { runtimeScenarioJobNonSuccessReasonFromError, type RuntimeScenarioJobNonSuccessReason } from './runtime-diagnostics.js';

export type RuntimeVoiceConvertInput = Omit<NimiLocalAppVoiceConvertSpec, 'type'> & {
  readonly runtime: { readonly ai: NimiProtectedLocalScenarioJobClient };
  readonly appId: string; readonly scenarioId: string; readonly surfaceId: string;
  readonly observationSignal?: AbortSignal;
  readonly getIntervalMs?: number;
  readonly onObservation?: (response: NimiRuntimeScenarioJobObservation) => void;
  readonly signal?: AbortSignal; readonly abortReason?: string;
  readonly onJobUpdate?: (job: ScenarioJob) => void;
};
export type RuntimeVoiceConvertResult =
  | { readonly ok: true; readonly capabilityId: 'audio.voice.convert'; readonly message: string;
      readonly output: { readonly kind: 'voice-conversion-artifacts'; readonly jobId: string; readonly jobStatus: string;
        readonly conversion: NimiLocalAppVoiceConversion; readonly artifactCount: number;
        readonly artifacts: readonly { artifactId: string; mimeType: string; sizeBytes: number; sha256: string; durationMs: number; sampleRateHz: number; channels: number; frameCount?: number }[] };
      readonly trace?: { readonly traceId?: string } }
  | { readonly ok: false; readonly capabilityId: 'audio.voice.convert'; readonly reason: RuntimeScenarioJobNonSuccessReason | 'input-invalid'; readonly message: string; readonly error: NimiError };

const sourceKind = { singing: 1 } as const;

// @nimi-authority: rule.nimi.runtime.ai-provider.voice-conversion
export async function runRuntimeVoiceConvert(input: RuntimeVoiceConvertInput): Promise<RuntimeVoiceConvertResult> {
  try {
    rejectJobBusinessTimeout(input);
    const spec = validateNimiLocalAppVoiceConvertSpec({ type: 'audio-voice-convert', sourceVocal: input.sourceVocal, sourceKind: input.sourceKind, targetVoice: input.targetVoice,
      ...(input.semitoneShift !== undefined ? { semitoneShift: input.semitoneShift } : {}) });
    const identity = buildNimiRuntimeScenarioJobIdentity({ appId: input.appId, capabilityId: 'audio.voice.convert', scenarioId: input.scenarioId });
    const makeAudioInput = (role: 'source' | 'reference', source: { readonly artifactId: string; readonly range?: { readonly startFrame: number; readonly endFrame: number } }) =>
      toRuntimeMediaInputItem({
        role,
        mediaKind: 'audio',
        ref: { artifactId: source.artifactId },
        ...(source.range
          ? {
              attributes: {
                audioRange: { startFrame: String(source.range.startFrame), endFrame: String(source.range.endFrame) },
              },
            }
          : {}),
      });
    const inputs = [
      makeAudioInput('source', spec.sourceVocal),
      ...(spec.targetVoice.kind === 'reference-audio'
        ? [makeAudioInput('reference', spec.targetVoice)]
        : []),
    ];
    const targetVoice = spec.targetVoice.kind === 'preset'
      ? { target: { oneofKind: 'presetVoiceId' as const, presetVoiceId: spec.targetVoice.presetVoiceId } }
      : spec.targetVoice.kind === 'voice-asset'
        ? { target: { oneofKind: 'voiceAssetId' as const, voiceAssetId: spec.targetVoice.voiceAssetId } }
        : undefined;
    const result = await runNimiRuntimeScenarioJob({ ai: input.runtime.ai, request: {
      head: { appId: input.appId, subjectUserId: '', timeoutMs: 0, routePolicy: RoutePolicyConstraint.UNSPECIFIED }, scenarioType: ScenarioType.AUDIO_VOICE_CONVERT, executionMode: ExecutionMode.ASYNC_JOB,
      spec: { spec: { oneofKind: 'audioVoiceConvert', audioVoiceConvert: {
        sourceKind: sourceKind[spec.sourceKind],
        targetVoice,
        semitoneShift: spec.semitoneShift,
        inputs,
      } } }, requestId: identity.requestId, idempotencyKey: identity.idempotencyKey, labels: { scenarioId: input.scenarioId, surfaceId: input.surfaceId }, extensions: [],
    }, signal: input.signal, observationSignal: input.observationSignal, abortReason: input.abortReason, getIntervalMs: input.getIntervalMs, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate });
    return project(result);
  } catch (error) { return failure(error); }
}

export async function observeRuntimeVoiceConversion(input: Pick<RuntimeVoiceConvertInput, 'runtime' | 'signal' | 'abortReason' | 'onJobUpdate' | 'getIntervalMs' | 'onObservation'> & { readonly jobId: string; readonly cancelSignal?: AbortSignal }): Promise<RuntimeVoiceConvertResult> {
  try { return project(await observeNimiRuntimeScenarioJob({ cancelSignal: input.cancelSignal, ai: input.runtime.ai, jobId: input.jobId, scenarioType: ScenarioType.AUDIO_VOICE_CONVERT, signal: input.signal, abortReason: input.abortReason, getIntervalMs: input.getIntervalMs, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate })); }
  catch (error) { return failure(error); }
}

function project(result: NimiRuntimeScenarioJobResult): RuntimeVoiceConvertResult {
  const value = result.job.voiceConversion;
  if (!value) throw new Error('Runtime audio.voice.convert returned no typed conversion');
  const artifacts = result.artifacts.map((artifact) => ({ artifactId: artifact.artifactId, mimeType: artifact.mimeType,
    sha256: artifact.sha256, sizeBytes: Number(artifact.sizeBytes), durationMs: Number(artifact.durationMs), sampleRateHz: artifact.sampleRateHz,
    channels: artifact.channels, ...(Number(artifact.frameCount) > 0 ? { frameCount: Number(artifact.frameCount) } : {}) }));
  const conversion = validateNimiLocalAppVoiceConversion({
    vocalArtifactId: value.vocalArtifactId, sourceArtifactId: value.sourceArtifactId,
    sourceInfo: value.sourceInfo ? { ...value.sourceInfo, frameCount: Number(value.sourceInfo.frameCount), durationMs: Number(value.sourceInfo.durationMs) } : undefined,
    inputRange: value.inputRange ? { startFrame: Number(value.inputRange.startFrame), endFrame: Number(value.inputRange.endFrame) } : undefined,
    vocalInfo: value.vocalInfo ? { ...value.vocalInfo, frameCount: Number(value.vocalInfo.frameCount), durationMs: Number(value.vocalInfo.durationMs) } : undefined,
    lengthRelation: ({ [VoiceConversionLengthRelation.EXACT]: 'EXACT', [VoiceConversionLengthRelation.MODEL_FRAME_ROUNDING]: 'MODEL_FRAME_ROUNDING' } as Record<number, string>)[value.lengthRelation],
    durationDeltaMs: Number(value.durationDeltaMs),
  }, artifacts);
  return { ok: true, capabilityId: 'audio.voice.convert', message: 'Voice conversion returned a converted vocal with a reported length relation and duration delta.',
    output: { kind: 'voice-conversion-artifacts', jobId: result.job.jobId, jobStatus: 'completed', conversion, artifactCount: artifacts.length, artifacts },
    trace: result.traceId ? { traceId: result.traceId } : undefined };
}
function failure(cause: unknown): RuntimeVoiceConvertResult {
  const error = asNimiError(cause, { reasonCode: ReasonCode.RUNTIME_CALL_FAILED, actionHint: 'inspect_runtime_voice_conversion', source: 'runtime' });
  return { ok: false, capabilityId: 'audio.voice.convert', reason: error.reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID' ? 'input-invalid' : runtimeScenarioJobNonSuccessReasonFromError(error), message: error.message, error };
}

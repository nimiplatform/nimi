import type { NimiLocalAppAudioInfo } from '@nimiplatform/sdk/app';
import type { NimiRuntimeScenarioJob } from '@nimiplatform/sdk/runtime';
import { beginStudioJobRecovery, StudioRecoveryWriteUnconfirmed, cleanupRejectedStudioRecoveryEntry, createRecordedStudioScenarioJobSession, isDefiniteUninvokedRunnerRejection, recoverStudioJobId, readStudioJobRecovery, restoreSavedStudioJobResult, saveStudioJobRecoveryResult, studioJobRecoverySignal } from '../../ai-studio-core/job-recovery.js';
import { createStudioScenarioJobClient, projectStudioArtifactRunnerResult, type StudioCapabilityRuntimeContext } from '../../ai-studio-core/runtime.js';
import type { StudioManagedArtifact } from '../../ai-studio-core/runtime-types.js';
import type { StudioAudioSeparateParameters } from './parameters.js';

// @nimi-authority: rule.nimi.runtime.ai-provider.audio-separation
export async function runAudioSeparate(context: StudioCapabilityRuntimeContext) {
  const parameters = context.input.parameters as StudioAudioSeparateParameters | undefined;
  const client = context.host.client; const signal = context.input.signal;
  if (parameters?.recoverySubmissionId) {
    const entry = (await readStudioJobRecovery(client.storage.assets, 'audio.separate')).find(item => item.clientSubmissionId === parameters.recoverySubmissionId);
    if (!entry?.sourceAudio) throw new Error(context.host.translate('Music.recoveryMissing'));
    const saved = await restoreSavedStudioJobResult(entry, context.capability.label, 'audio.separate', client.storage.assets, studioJobRecoverySignal(context.input));
    if (saved) return saved;
    const recoveredJobId = await recoverStudioJobId(client, entry, 'audio.separate');
    const result = await context.host.runners.audioSeparationObserve({ runtime: { ai: createStudioScenarioJobClient(context) },
      jobId: recoveredJobId, signal: context.input.observationSignal, cancelSignal: signal, onObservation: context.input.onObservation, abortReason: context.host.abortReason, onJobUpdate: context.input.onJobUpdate });
    const projected = await projectStudioArtifactRunnerResult({ ...context, separationSourceAudio: entry.sourceAudio,
      separationRequest: entry.separationRequest }, result);
    return saveStudioJobRecoveryResult(client.storage.assets, entry.clientSubmissionId, projected, 'audio.separate');
  }
  const invalid = () => context.host.nonSuccess(context.capability, 'input-invalid', context.host.translate('AudioSeparate.configureInputs'));
  if (!parameters?.sourceRelativePath || !parameters.sourceMimeType) return invalid();
  const snapshot = await client.aiConfig.get();
  const selection = snapshot.effectiveSelections.find(item => item.capabilityContract === 'audio.separate');
  if (selection?.state !== 'ready') return invalid();
  const original = await client.storage.assets.stat(parameters.sourceRelativePath);
  if (original.sizeBytes < 1 || original.mediaType !== parameters.sourceMimeType) return invalid();
  signal?.throwIfAborted();
  // Runtime owns decoding and the frame basis. These unary preparations cannot
  // be interrupted by the App; cancellation abandons submission when they settle.
  const prepared = await client.ai.artifacts.upload({ source: { kind: 'app-asset', relativePath: original.relativePath },
    mimeType: parameters.sourceMimeType, audioPreparation: { profile: 'canonical-pcm-v1' } });
  signal?.throwIfAborted();
  let sourceInfo = prepared.audioInfo;
  if (!sourceInfo || prepared.mimeType !== 'audio/wav') return invalid();
  // The native separation implementation accepts only its declared 44100 Hz
  // stereo domain; anything else is converted through an explicit derived
  // preparation, never a hidden resample.
  let separationInput = prepared;
  if (sourceInfo.sampleRateHz !== 44100 || sourceInfo.channels !== 2) {
    const channelMode = sourceInfo.channels === 1 ? 'MONO_TO_STEREO' as const
      : sourceInfo.channels === 2 ? 'PRESERVE' as const : 'STEREO_TO_MONO' as const;
    separationInput = await client.ai.artifacts.upload({ source: { kind: 'artifact', artifactId: prepared.artifactId },
      mimeType: 'audio/wav', audioPreparation: { profile: 'canonical-pcm-v1', targetSampleRateHz: 44100, channelMode } });
    signal?.throwIfAborted();
    sourceInfo = separationInput.audioInfo;
    if (!sourceInfo || sourceInfo.sampleRateHz !== 44100 || sourceInfo.channels !== 2 || sourceInfo.frameCount < 1) return invalid();
  }
  const sourceRangeResult = resolveRange(parameters.startSeconds, parameters.endSeconds, sourceInfo);
  if (sourceRangeResult === 'invalid') return invalid();
  const sourceRange = sourceRangeResult;
  const separationRequest = sourceRange
    ? { kind: 'range' as const, startSeconds: sourceRange.startFrame / sourceInfo.sampleRateHz,
      endSeconds: sourceRange.endFrame / sourceInfo.sampleRateHz }
    : { kind: 'full-source' as const };
  const adopted = await client.storage.assets.adoptArtifact({ artifactId: separationInput.artifactId,
    relativePath: `studio/music/audio-separate-inputs/${crypto.randomUUID()}/source.wav`, overwrite: false });
  const sourceAudio: StudioManagedArtifact = { relativePath: adopted.relativePath, mediaType: adopted.mediaType,
    sizeBytes: adopted.sizeBytes, sha256: adopted.sha256, displayName: parameters.sourceName, previewSource: 'managed-asset' };
  let clientSubmissionId: string;
  try {
    signal?.throwIfAborted();
    if (adopted.sizeBytes !== separationInput.sizeBytes || adopted.mediaType !== separationInput.mimeType) throw new Error('Canonical source adoption changed metadata');
    clientSubmissionId = await beginStudioJobRecovery(client.storage.assets, 'audio.separate', sourceAudio, undefined,
      separationRequest, context.input.recordedRunConfig, context.input.prompt);
  } catch (cause) {
    if (!(cause instanceof StudioRecoveryWriteUnconfirmed)) await client.storage.assets.remove(adopted.relativePath);
    throw cause;
  }
  const session = createRecordedStudioScenarioJobSession(context, clientSubmissionId, 'audio.separate');
  const result = await context.host.runners.audioSeparate({ runtime: { ai: session.client }, appId: context.host.appId,
      mimeType: separationInput.mimeType,
      inputs: [{
        role: 'source',
        mediaKind: 'audio',
        ref: {
          artifactId: separationInput.artifactId,
          ...(parameters.sourceName ? { displayName: parameters.sourceName } : {}),
        },
        ...(sourceRange ? {
          attributes: {
            audioRange: {
              startFrame: String(sourceRange.startFrame),
              endFrame: String(sourceRange.endFrame),
            },
          },
        } : {}),
      }],
      ...(parameters.includeInstrumentParts ? { includeInstrumentParts: true } : {}),
      scenarioId: context.scenarioId, surfaceId: context.host.surfaceId,
      signal, observationSignal: context.input.observationSignal, onObservation: context.input.onObservation, abortReason: context.host.abortReason,
      onJobUpdate: context.input.onJobUpdate });
  if (result.ok === false && !session.wasSubmitInvoked() && isDefiniteUninvokedRunnerRejection(result.error)) {
    await cleanupRejectedStudioRecoveryEntry(client.storage.assets, 'audio.separate', clientSubmissionId);
  }
  const projected = await projectStudioArtifactRunnerResult({ ...context, separationSourceAudio: sourceAudio, separationRequest }, result);
  return saveStudioJobRecoveryResult(client.storage.assets, clientSubmissionId, projected, 'audio.separate');
}

function resolveRange(startSeconds: number | undefined, endSeconds: number | undefined, info: NimiLocalAppAudioInfo) {
  if (startSeconds === undefined && endSeconds === undefined) return undefined;
  const startFrame = Math.round((startSeconds ?? 0) * info.sampleRateHz);
  const endFrame = endSeconds === undefined ? info.frameCount : Math.round(endSeconds * info.sampleRateHz);
  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame < 0 || startFrame >= endFrame || endFrame > info.frameCount) return 'invalid';
  return { startFrame, endFrame };
}

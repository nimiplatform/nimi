import { ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import { adoptStudioJobArtifact, managedStudioAssetPath, recoverStudioJobAction, submitStudioLocalJob, type StudioCapabilityRuntimeContext } from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult } from '../../ai-studio-core/runtime-types.js';
import { observeLabScenarioJob } from './lab-scenario-job.js';
import {parseSoundEffectEvents,type SoundEffectEvents} from './sound-effect-timeline.js';

export async function runSoundEffect(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const { host, capability, input } = context;
  const scenarioType = ScenarioType.SOUND_EFFECT_GENERATE;
  const recovery = await recoverStudioJobAction(context, scenarioType);
  if (recovery?.saved) return recovery.saved;
  let jobId = recovery?.jobId;
  if (!jobId) {
    const parameters=input.parameters as SoundEffectEvents|undefined;
    const durationSeconds=parameters?.duration;
    const cues=parseSoundEffectEvents(parameters?.timing??'',durationSeconds??10);
    if (cues.some(c=>c===null) || (!context.prompt && !cues.length) || (context.prompt && cues.length)) return host.nonSuccess(capability,'input-invalid',host.translate('CapabilityTests.soundEffect.eventHint'));
    const {job}=await submitStudioLocalJob(context,{type:'sound-effect-generate',prompt:context.prompt,...(durationSeconds!==undefined?{durationSeconds}:{}),...(cues.length?{timingCues:cues.filter(c=>c!==null)}:{})},{scenarioType});
    jobId = job.jobId;
  }
  const outcome = await observeLabScenarioJob({
    ai: host.client.ai, scenarioType, jobId, capability, nonSuccess: host.nonSuccess, cancelReason: host.abortReason,
    signal: input.observationSignal, cancelSignal: input.signal, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate,
  });
  if (outcome.kind === 'non-success') return outcome.result;
  const [source] = outcome.job.artifacts;
  if (outcome.job.artifacts.length !== 1 || !source?.mimeType.startsWith('audio/')) {
    return { ...host.nonSuccess(capability, 'runtime-call-failed', host.translate('CapabilityTests.soundEffect.missing')), jobId };
  }
  const { asset } = await adoptStudioJobArtifact(context, source, await managedStudioAssetPath(capability.id, jobId, 0));
  const artifact = { relativePath: asset.relativePath, sizeBytes: asset.sizeBytes, sha256: asset.sha256, mediaType: asset.mediaType,
    displayName: capability.label, previewSource: 'managed-asset' as const };
  return {
    ok: true, capabilityId: capability.id, capabilityLabel: capability.label, message: host.translate('CapabilityTests.soundEffect.completed'),
    output: { kind: 'artifacts', jobId, jobState: outcome.job.status, artifactCount: 1, artifacts: [artifact], firstArtifact: artifact },
    ...(outcome.job.traceId ? { trace: { traceId: outcome.job.traceId } } : {}),
  };
}

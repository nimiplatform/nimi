import { ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import { studioJobRecoverySignal } from '../../ai-studio-core/job-recovery.js';
import { defineStudioParameters, LOCAL_ONLY_STUDIO_PARAMETER } from '../../ai-studio-core/parameters.js';
import {
  adoptStudioJobArtifact,
  managedStudioAssetPath,
  recoverStudioJobAction,
  studioRuntimeErrorMessage,
  submitStudioLocalJob,
  type StudioCapabilityRuntimeContext,
} from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult, StudioManagedArtifact } from '../../ai-studio-core/runtime-types.js';
import { labJobNonSuccess, observeLabScenarioJob } from './lab-scenario-job.js';

export type LabFaceAnalysisParameters = { source?: File };

export const labFaceAnalysisParameters = defineStudioParameters<LabFaceAnalysisParameters>({
  initial: () => ({}),
  routeMatrix: { source: LOCAL_ONLY_STUDIO_PARAMETER },
  hasAlternativeInput: ({ source }) => Boolean(source),
  summarize: ({ source }) => source
    ? { source: source.name, mediaType: source.type, sizeBytes: source.size }
    : {},
});

export function isLabFaceSource(file: File, tracking: boolean): file is File & { type: 'video/mp4' | 'image/png' | 'image/jpeg' } {
  return file.size > 0 && file.size <= (tracking ? 256 : 32) * 1024 * 1024
    && (tracking ? file.type === 'video/mp4' : file.type === 'image/png' || file.type === 'image/jpeg');
}

export async function runLabFaceAnalysis(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const { capability, host, input } = context;
  const tracking = capability.id === 'vision.face_track';
  const scenarioType = tracking ? ScenarioType.VISION_FACE_TRACK : ScenarioType.VISION_HEAD_RECONSTRUCT;
  const recovery = await recoverStudioJobAction(context, scenarioType);
  if (recovery?.saved) return recovery.saved;
  let jobId = recovery?.jobId;
  if (!jobId) {
    const source = (input.parameters as LabFaceAnalysisParameters | undefined)?.source;
    if (!source || !isLabFaceSource(source, tracking)) {
      return host.nonSuccess(capability, 'input-invalid', host.translate(
        tracking ? 'CapabilityTests.faceTrack.choose' : 'CapabilityTests.headReconstruct.choose',
      ));
    }
    const signal = studioJobRecoverySignal(input);
    signal.throwIfAborted();
    const { artifactId } = await host.client.ai.artifacts.uploadStream({ body: source, mimeType: source.type, signal });
    const { job } = await submitStudioLocalJob(context, {
      type: tracking ? 'vision-face-track' : 'vision-head-reconstruct',
      inputs: [{ role: 'source', mediaKind: tracking ? 'video' : 'image', ref: { artifactId, displayName: source.name } }],
    }, { scenarioType });
    jobId = job.jobId;
  }
  const outcome = await observeLabScenarioJob({
    ai: host.client.ai, jobId, scenarioType, capability,
    nonSuccess: host.nonSuccess, cancelReason: host.abortReason,
    signal: input.observationSignal, cancelSignal: input.signal,
    onObservation: input.onObservation, onJobUpdate: input.onJobUpdate,
  });
  if (outcome.kind === 'non-success') return outcome.result;

  // The SDK projects one primary artifact and the tracking summary at completion.
  const { job } = outcome;
  const [primary] = job.artifacts;
  let artifact: StudioManagedArtifact;
  try {
    const { asset } = await adoptStudioJobArtifact(context, primary, await managedStudioAssetPath(capability.id, jobId, 0));
    artifact = {
      relativePath: asset.relativePath, mediaType: asset.mediaType,
      sizeBytes: asset.sizeBytes, sha256: asset.sha256, artifactRole: primary.artifactRole,
      displayName: asset.relativePath.split('/').at(-1), previewSource: 'managed-asset',
    };
  } catch (error) {
    return labJobNonSuccess({ capability, nonSuccess: host.nonSuccess, jobId },
      'runtime-call-failed', studioRuntimeErrorMessage(error), job).result;
  }
  return {
    ok: true, capabilityId: capability.id, capabilityLabel: capability.label,
    message: job.faceTrackSummary
      ? host.translate('CapabilityTests.faceTrack.completed', {
          trackedCount: job.faceTrackSummary.trackedCount, frameCount: job.faceTrackSummary.frameCount,
          durationSeconds: job.faceTrackSummary.durationMs / 1000,
        })
      : host.translate('CapabilityTests.headReconstruct.completed'),
    output: { kind: 'artifacts', jobId, jobState: job.status, artifactCount: 1, artifacts: [artifact], firstArtifact: artifact },
    ...(job.traceId ? { trace: { traceId: job.traceId } } : {}),
  };
}

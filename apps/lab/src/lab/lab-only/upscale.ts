import { ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import { CLOUD_ONLY_STUDIO_PARAMETER, LOCAL_AND_CLOUD_STUDIO_PARAMETER, LOCAL_ONLY_STUDIO_PARAMETER, defineStudioParameters } from '../../ai-studio-core/parameters.js';
import { adoptStudioJobArtifact, managedStudioAssetPath, recoverStudioJobAction, submitStudioLocalJob, studioRuntimeErrorMessage, type StudioCapabilityRuntimeContext } from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult, StudioManagedArtifact } from '../../ai-studio-core/runtime-types.js';
import type { NimiLocalAppScenarioJobSpec } from '@nimiplatform/sdk/app';
import { labJobNonSuccess, observeLabScenarioJob } from './lab-scenario-job.js';

export type LabUpscaleParameters = {
  source?: File;
  scale: 2 | 4;
  targetResolution?: string;
  sourceUrl?: string;
  seed?: number;
};

export const labUpscaleParameters = defineStudioParameters<LabUpscaleParameters>({
  initial: () => ({ scale: 2 }),
  routeMatrix: { source: LOCAL_AND_CLOUD_STUDIO_PARAMETER, scale: LOCAL_ONLY_STUDIO_PARAMETER, seed: LOCAL_ONLY_STUDIO_PARAMETER, targetResolution: CLOUD_ONLY_STUDIO_PARAMETER,sourceUrl:CLOUD_ONLY_STUDIO_PARAMETER },
  summarize: ({ source, scale, seed, targetResolution }) => ({
    ...(source ? { source: `${source.name} · ${source.type} · ${source.size} B` } : {}),
    ...(scale ? {scale:String(scale)} : {}), ...(targetResolution ? {targetResolution} : {}),
    ...(seed === undefined ? {} : { seed: String(seed) }),
  }),
  hasAlternativeInput: (parameters) => Boolean(parameters.source || parameters.sourceUrl),
});

export function isLabUpscaleSource(file: File, video: boolean, cloud: boolean): boolean {
  return file.size > 0 && file.size <= (cloud ? 256 : 32) * 1024 * 1024
    && (video ? file.type === 'video/mp4' : file.type === 'image/png' || file.type === 'image/jpeg');
}

export async function runLabUpscale(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const video = context.capability.id === 'video.upscale';
  const scenarioType = video ? ScenarioType.VIDEO_UPSCALE : ScenarioType.IMAGE_UPSCALE;
  const recovery = await recoverStudioJobAction(context, scenarioType);
  if (recovery?.saved) return recovery.saved;
  let jobId = recovery?.jobId;
  if (!jobId) {
    const parameters = context.input.parameters as LabUpscaleParameters | undefined;
    const source = parameters?.source;
    const cloud = video && context.input.recordedRunConfig?.target.source === 'cloud';
    const remote = cloud ? parameters?.sourceUrl?.trim() : '';
    if (!parameters || Boolean(remote)===Boolean(source) || (source && !isLabUpscaleSource(source, video, cloud)) || (!cloud && parameters.scale !== 2 && parameters.scale !== 4)
      || (parameters.seed !== undefined && (!Number.isInteger(parameters.seed) || parameters.seed < 0 || parameters.seed > 2147483647))) {
      return context.host.nonSuccess(context.capability, 'input-invalid', context.host.translate('CapabilityTests.upscale.invalidInput'));
    }
    if (cloud && !parameters.targetResolution) {
      return context.host.nonSuccess(context.capability, 'input-invalid', context.host.translate('CapabilityTests.upscale.chooseResolution'));
    }
    let uploaded: { readonly artifactId: string } | null = null;
    if (source) {
      try {
        uploaded = await context.host.client.ai.artifacts.uploadStream({
          body: source,
          mimeType: source.type as 'image/png' | 'image/jpeg' | 'video/mp4',
          signal: context.input.signal,
        });
      } catch (error) {
        if (context.input.signal?.aborted) {
          return context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
        }
        throw error;
      }
    }
    if (context.input.signal?.aborted) {
      return context.host.nonSuccess(context.capability, 'operation-aborted', context.host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
    }
    const inputs: Extract<NimiLocalAppScenarioJobSpec, { type: 'video-upscale' }>['inputs'] = [{
      role: 'source',
      mediaKind: video ? 'video' : 'image',
      ref: remote ? { httpsUrl: remote } : { artifactId: uploaded!.artifactId },
    }];
    const { job } = await submitStudioLocalJob(context, cloud ? { type: 'video-upscale', inputs, targetResolution: parameters.targetResolution! } : {
      type: video ? 'video-upscale' : 'image-upscale', inputs,
      scale: parameters.scale, ...(parameters.seed === undefined ? {} : { seed: parameters.seed }),
    }, { scenarioType });
    jobId = job.jobId;
  }
  const outcome = await observeLabScenarioJob({
    ai: context.host.client.ai, scenarioType, jobId, capability: context.capability,
    nonSuccess: context.host.nonSuccess, cancelReason: context.host.abortReason,
    signal: context.input.observationSignal, cancelSignal: context.input.signal, onObservation: context.input.onObservation, onJobUpdate: context.input.onJobUpdate,
  });
  if (outcome.kind === 'non-success') return outcome.result;
  const job = outcome.job;
  const expectedMime = video ? 'video/mp4' : 'image/png';
  const source = job.artifacts[0];
  const ref = { capability: context.capability, nonSuccess: context.host.nonSuccess, jobId };
  if (job.artifacts.length !== 1 || !source || source.mimeType !== expectedMime) {
    return labJobNonSuccess(ref, 'runtime-call-failed', context.host.translate('CapabilityTests.upscale.invalidOutput'), job).result;
  }
  let artifact: StudioManagedArtifact;
  try {
    const { asset } = await adoptStudioJobArtifact(context, source, await managedStudioAssetPath(context.capability.id, jobId, 0));
    artifact = { relativePath: asset.relativePath, mediaType: expectedMime, sizeBytes: asset.sizeBytes, sha256: asset.sha256, displayName: context.capability.label, previewSource: 'managed-asset' };
  } catch (error) {
    return labJobNonSuccess(ref, 'runtime-call-failed', studioRuntimeErrorMessage(error), job).result;
  }
  return {
    ok: true, capabilityId: context.capability.id, capabilityLabel: context.capability.label,
    message: context.host.translate('CapabilityTests.upscale.completed'),
    output: { kind: 'artifacts', jobId, jobState: job.status, artifactCount: 1, artifacts: [artifact], firstArtifact: artifact },
    ...(job.traceId ? { trace: { traceId: job.traceId } } : {}),
  };
}

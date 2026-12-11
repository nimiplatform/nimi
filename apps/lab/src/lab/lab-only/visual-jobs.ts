import type { NimiLocalAppArtifactUploadMime, NimiLocalAppScenarioJobSpec } from '@nimiplatform/sdk/app';
import { ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import { CLOUD_ONLY_STUDIO_PARAMETER, defineStudioParameters } from '../../ai-studio-core/parameters.js';
import {
  adoptStudioJobArtifact,
  managedStudioAssetPath,
  recoverStudioJobAction,
  submitStudioLocalJob,
  type StudioCapabilityRuntimeContext,
} from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult } from '../../ai-studio-core/runtime-types.js';
import type { LabMediaFile } from './face-swap.js';
import { observeLabScenarioJob } from './lab-scenario-job.js';

type Transform = Extract<NimiLocalAppScenarioJobSpec, { type: 'video-transform' }>;
export type LabVisualParameters = {
  source?: LabMediaFile;
  audio?: LabMediaFile;
  reference?: LabMediaFile;
  operation: Transform['operation'];
  cue?: string;
  cueStart?: number;
  cueEnd?: number;
};
export const labVisualParameters = defineStudioParameters<LabVisualParameters>({
  initial: () => ({ operation: 'style_transfer' }),
  routeMatrix: {
    source: CLOUD_ONLY_STUDIO_PARAMETER,
    audio: CLOUD_ONLY_STUDIO_PARAMETER,
    reference: CLOUD_ONLY_STUDIO_PARAMETER,
    operation: CLOUD_ONLY_STUDIO_PARAMETER,
    cue: CLOUD_ONLY_STUDIO_PARAMETER,
    cueStart: CLOUD_ONLY_STUDIO_PARAMETER,
    cueEnd: CLOUD_ONLY_STUDIO_PARAMETER,
  },
  summarize: ({ source, audio, reference, operation, cue }) => ({
    operation,
    ...(source ? { source: source.name } : {}),
    ...(audio ? { audio: audio.name } : {}),
    ...(reference ? { reference: reference.name } : {}),
    ...(cue ? { cue } : {}),
  }),
  hasAlternativeInput: (value) => Boolean(value.source),
});
export async function runLabVisualJob(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const { host, capability, input } = context,
    portrait = capability.id === 'video.portrait.animate';
  const scenarioType = portrait ? ScenarioType.VIDEO_PORTRAIT_ANIMATE : ScenarioType.VIDEO_TRANSFORM;
  const recovery = await recoverStudioJobAction(context, scenarioType);
  if (recovery?.saved) return recovery.saved;
  let jobId = recovery?.jobId;
  if (!jobId) {
    const params = input.parameters as LabVisualParameters | undefined;
    if (
      !params?.source ||
      (portrait && !context.prompt && !params.audio) ||
      (!portrait && params.operation === 'lip_sync' && !params.audio)
    )
      return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.visualJob.inputs'));
    const capture = async (file: LabMediaFile, role: 'source' | 'performance' | 'reference' | 'identity') => {
      const mediaKind = file.mimeType.startsWith('image/')
        ? ('image' as const)
        : file.mimeType.startsWith('audio/')
          ? ('audio' as const)
          : ('video' as const);
      const { artifactId } = await host.client.ai.artifacts.upload({
        bytes: file.bytes,
        mimeType: file.mimeType as NimiLocalAppArtifactUploadMime,
      });
      input.signal?.throwIfAborted();
      return { role, mediaKind, ref: { artifactId } };
    };
    const inputs = [await capture(params.source, 'source')];
    if (params.audio) inputs.push(await capture(params.audio, 'performance'));
    if (params.reference)
      inputs.push(await capture(params.reference, params.operation === 'lip_sync' ? 'identity' : 'reference'));
    const spec: NimiLocalAppScenarioJobSpec = portrait
      ? {
          type: 'video-portrait-animate',
          inputs,
          text: context.prompt,
          resolution: '720p',
          ...(params.cue
            ? {
                timeline: [
                  {
                    startMs: (params.cueStart ?? 0) * 1000,
                    endMs: (params.cueEnd ?? 1) * 1000,
                    instruction: params.cue,
                  },
                ],
              }
            : {}),
        }
      : { type: 'video-transform', inputs, operation: params.operation, instruction: context.prompt };
    const result = await submitStudioLocalJob(context, spec, { scenarioType });
    jobId = result.job.jobId;
  }
  const result = await observeLabScenarioJob({
    ai: host.client.ai,
    scenarioType,
    jobId,
    capability,
    nonSuccess: host.nonSuccess,
    cancelReason: host.abortReason,
    signal: input.observationSignal,
    cancelSignal: input.signal,
    onObservation: input.onObservation,
    onJobUpdate: input.onJobUpdate,
  });
  if (result.kind === 'non-success') return result.result;
  const source = result.job.artifacts[0];
  if (result.job.artifacts.length !== 1 || source?.mimeType !== 'video/mp4')
    return {
      ...host.nonSuccess(capability, 'runtime-call-failed', host.translate('CapabilityTests.visualJob.missing')),
      jobId,
    };
  const { asset } = await adoptStudioJobArtifact(
    context,
    source,
    await managedStudioAssetPath(capability.id, jobId, 0),
  );
  const artifact = {
    relativePath: asset.relativePath,
    mediaType: asset.mediaType,
    sizeBytes: asset.sizeBytes,
    sha256: asset.sha256,
    displayName: capability.label,
    previewSource: 'managed-asset' as const,
  };
  return {
    ok: true,
    capabilityId: capability.id,
    capabilityLabel: capability.label,
    message: host.translate('CapabilityTests.visualJob.completed'),
    output: {
      kind: 'artifacts',
      jobId,
      jobState: result.job.status,
      artifactCount: 1,
      artifacts: [artifact],
      firstArtifact: artifact,
    },
  };
}

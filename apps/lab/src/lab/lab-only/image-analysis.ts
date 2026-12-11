import { ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import { studioJobRecoverySignal } from '../../ai-studio-core/job-recovery.js';
import { verifyStudioManagedAsset } from '../../ai-studio-core/managed-result-references.js';
import { LOCAL_ONLY_STUDIO_PARAMETER, defineStudioParameters } from '../../ai-studio-core/parameters.js';
import {
  adoptStudioJobArtifact,
  managedStudioAssetPath,
  recoverStudioJobAction,
  submitStudioLocalJob,
  studioRuntimeErrorMessage,
  type StudioCapabilityRuntimeContext,
} from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult, StudioManagedArtifact } from '../../ai-studio-core/runtime-types.js';
import { studioDocumentSha256 } from '../../ai-studio-core/text-annotation-document.js';
import type { LabMediaFile } from './face-swap.js';
import { labJobNonSuccess, observeLabScenarioJob } from './lab-scenario-job.js';

export const LAB_IMAGE_ANALYSIS_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const LAB_IMAGE_ANALYSIS_MAX_BYTES = 32 * 1024 * 1024;
export type LabImageAnalysisMimeType = (typeof LAB_IMAGE_ANALYSIS_MIME_TYPES)[number];

const MAX_IMAGE_ANALYSIS_PIXELS = 16 * 1024 * 1024;
const MAX_HAND_OBSERVATIONS = 2016;
const HAND_JOINT_COUNT = 21;

export type LabHandLandmarksParameters = {
  image?: LabMediaFile;
};

export type LabNormalMapConvention = 'opengl' | 'directx';

export type LabNormalMapParameters = {
  image?: LabMediaFile;
  convention?: LabNormalMapConvention;
  strength?: number;
};

export function isLabImageAnalysisSource(file: LabMediaFile): boolean {
  return (LAB_IMAGE_ANALYSIS_MIME_TYPES as readonly string[]).includes(file.mimeType)
    && file.bytes instanceof Uint8Array
    && file.bytes.byteLength > 0
    && file.bytes.byteLength === file.sizeBytes
    && file.sizeBytes <= LAB_IMAGE_ANALYSIS_MAX_BYTES;
}

export function isValidLabNormalMapConvention(convention: unknown): convention is LabNormalMapConvention | undefined {
  return convention === undefined || convention === 'opengl' || convention === 'directx';
}

export function isValidLabNormalMapStrength(strength: unknown): strength is number | undefined {
  return strength === undefined || (typeof strength === 'number' && Number.isFinite(strength) && strength >= 0.1 && strength <= 2);
}

function summarizeImage(image?: LabMediaFile): Readonly<Record<string, unknown>> {
  return image ? { image: `${image.name} · ${image.mimeType} · ${image.sizeBytes} B` } : {};
}

export const labHandLandmarksParameters = defineStudioParameters<LabHandLandmarksParameters>({
  initial: () => ({}),
  routeMatrix: { image: LOCAL_ONLY_STUDIO_PARAMETER },
  hasAlternativeInput: ({ image }) => Boolean(image && isLabImageAnalysisSource(image)),
  summarize: ({ image }) => summarizeImage(image),
});

export const labNormalMapParameters = defineStudioParameters<LabNormalMapParameters>({
  initial: () => ({}),
  routeMatrix: {
    image: LOCAL_ONLY_STUDIO_PARAMETER,
    convention: LOCAL_ONLY_STUDIO_PARAMETER,
    strength: LOCAL_ONLY_STUDIO_PARAMETER,
  },
  hasAlternativeInput: ({ image }) => Boolean(image && isLabImageAnalysisSource(image)),
  requiredInputIssue: ({ convention, strength }) => {
    if (!isValidLabNormalMapConvention(convention)) return 'CapabilityTests.normalMap.invalidInput';
    if (!isValidLabNormalMapStrength(strength)) return 'CapabilityTests.normalMap.invalidStrength';
    return undefined;
  },
  summarize: ({ image, convention, strength }) => ({
    ...summarizeImage(image),
    ...(convention ? { convention } : {}),
    ...(strength !== undefined ? { strength: String(strength) } : {}),
  }),
});

export async function runLabHandLandmarks(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const { capability, host, input } = context;
  const scenarioType = ScenarioType.VISION_HAND_LANDMARKS;
  const signal = studioJobRecoverySignal(input);
  const recovery = await recoverStudioJobAction(context, scenarioType);
  if (recovery?.saved) return recovery.saved;
  let jobId = recovery?.jobId;
  if (!jobId) {
    const { image } = (input.parameters ?? {}) as LabHandLandmarksParameters;
    if (!image || !isLabImageAnalysisSource(image)) {
      return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.imageAnalysis.invalidImage'));
    }
    if (input.signal?.aborted) {
      return host.nonSuccess(capability, 'operation-aborted', host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
    }
    signal.throwIfAborted();
    const { artifactId: imageArtifactId } = await host.client.ai.artifacts.uploadStream({
      signal,
      body: image.bytes,
      mimeType: image.mimeType as LabImageAnalysisMimeType,
    });
    if (input.signal?.aborted) {
      return host.nonSuccess(capability, 'operation-aborted', host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
    }
    signal.throwIfAborted();
    const { job } = await submitStudioLocalJob(context, {
      type: 'vision-hand-landmarks',
      imageArtifactId,
    }, { scenarioType });
    jobId = job.jobId;
  }
  const outcome = await observeLabScenarioJob({
    ai: host.client.ai,
    jobId,
    scenarioType,
    capability,
    nonSuccess: host.nonSuccess,
    cancelReason: host.abortReason,
    signal: input.observationSignal,
    cancelSignal: input.signal,
    onObservation: input.onObservation,
    onJobUpdate: input.onJobUpdate,
  });
  if (outcome.kind === 'non-success') return outcome.result;
  const landmarks = outcome.job.handLandmarks;
  const ref = { capability, nonSuccess: host.nonSuccess, jobId };
  if (
    !landmarks
    || typeof landmarks.imageArtifactId !== 'string'
    || !landmarks.imageArtifactId.trim()
    || !Number.isSafeInteger(landmarks.width) || landmarks.width < 1
    || !Number.isSafeInteger(landmarks.height) || landmarks.height < 1
    || landmarks.width * landmarks.height > MAX_IMAGE_ANALYSIS_PIXELS
    || !Array.isArray(landmarks.hands)
    || landmarks.hands.length > MAX_HAND_OBSERVATIONS
    || landmarks.hands.some((hand: { readonly joints?: readonly { readonly x: unknown; readonly y: unknown }[] } | null | undefined) => (
      !hand
      || !Array.isArray(hand.joints)
      || hand.joints.length !== HAND_JOINT_COUNT
      || hand.joints.some((joint) => (
        !joint
        || typeof joint.x !== 'number'
        || typeof joint.y !== 'number'
        || !Number.isFinite(joint.x)
        || !Number.isFinite(joint.y)
      ))
    ))
  ) {
    return labJobNonSuccess(ref, 'runtime-call-failed', host.translate('CapabilityTests.handLandmarks.resultInvalid'), outcome.job).result;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(landmarks, null, 2));
  const relativePath = (await managedStudioAssetPath(capability.id, jobId, 0)).replace(/\.asset$/u, '.json');
  const artifact: StudioManagedArtifact = {
    relativePath,
    mediaType: 'application/json',
    sizeBytes: bytes.byteLength,
    sha256: await studioDocumentSha256(bytes),
    displayName: `${capability.label}.json`,
    previewSource: 'managed-asset',
  };
  const assets = host.client.storage.assets;
  const existing = await assets.list({ prefix: relativePath, pageSize: 1 });
  signal.throwIfAborted();
  if (!existing.assets.some((entry) => entry.relativePath === relativePath)) {
    await assets.write({ relativePath, body: bytes, mediaType: artifact.mediaType, overwrite: false });
  }
  await verifyStudioManagedAsset(assets, artifact, signal);
  const message = landmarks.hands.length > 0
    ? host.translate('CapabilityTests.handLandmarks.completed', {
        count: landmarks.hands.length,
        width: landmarks.width,
        height: landmarks.height,
      })
    : host.translate('CapabilityTests.handLandmarks.noHands', {
        width: landmarks.width,
        height: landmarks.height,
      });
  return {
    ok: true,
    capabilityId: capability.id,
    capabilityLabel: capability.label,
    message,
    output: {
      kind: 'artifacts',
      jobId,
      jobState: outcome.job.status,
      artifactCount: 1,
      artifacts: [artifact],
      firstArtifact: artifact,
    },
    ...(outcome.job.traceId ? { trace: { traceId: outcome.job.traceId } } : {}),
  };
}

export async function runLabNormalMap(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const { capability, host, input } = context;
  const scenarioType = ScenarioType.IMAGE_NORMAL_MAP;
  const signal = studioJobRecoverySignal(input);
  const recovery = await recoverStudioJobAction(context, scenarioType);
  if (recovery?.saved) return recovery.saved;
  let jobId = recovery?.jobId;
  if (!jobId) {
    const parameters = (input.parameters ?? {}) as LabNormalMapParameters;
    const { image, convention, strength } = parameters;
    if (!image || !isLabImageAnalysisSource(image)) {
      return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.imageAnalysis.invalidImage'));
    }
    if (!isValidLabNormalMapConvention(convention)) {
      return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.normalMap.invalidInput'));
    }
    if (!isValidLabNormalMapStrength(strength)) {
      return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.normalMap.invalidStrength'));
    }
    if (input.signal?.aborted) {
      return host.nonSuccess(capability, 'operation-aborted', host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
    }
    signal.throwIfAborted();
    const { artifactId: imageArtifactId } = await host.client.ai.artifacts.uploadStream({
      signal,
      body: image.bytes,
      mimeType: image.mimeType as LabImageAnalysisMimeType,
    });
    if (input.signal?.aborted) {
      return host.nonSuccess(capability, 'operation-aborted', host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
    }
    signal.throwIfAborted();
    const { job } = await submitStudioLocalJob(context, {
      type: 'image-normal-map',
      imageArtifactId,
      ...(convention ? { convention } : {}),
      ...(strength !== undefined ? { strength } : {}),
    }, { scenarioType });
    jobId = job.jobId;
  }
  const outcome = await observeLabScenarioJob({
    ai: host.client.ai,
    jobId,
    scenarioType,
    capability,
    nonSuccess: host.nonSuccess,
    cancelReason: host.abortReason,
    signal: input.observationSignal,
    cancelSignal: input.signal,
    onObservation: input.onObservation,
    onJobUpdate: input.onJobUpdate,
  });
  if (outcome.kind === 'non-success') return outcome.result;
  const job = outcome.job;
  const source = job.artifacts[0];
  const ref = { capability, nonSuccess: host.nonSuccess, jobId };
  if (
    job.artifacts.length !== 1
    || !source
    || source.mimeType !== 'image/png'
    || !Number.isSafeInteger(source.width) || source.width < 1
    || !Number.isSafeInteger(source.height) || source.height < 1
  ) {
    return labJobNonSuccess(ref, 'runtime-call-failed', host.translate('CapabilityTests.normalMap.invalidOutput'), job).result;
  }
  let artifact: StudioManagedArtifact;
  try {
    const { asset } = await adoptStudioJobArtifact(context, source, await managedStudioAssetPath(capability.id, jobId, 0));
    artifact = {
      relativePath: asset.relativePath,
      mediaType: 'image/png',
      sizeBytes: asset.sizeBytes,
      sha256: asset.sha256,
      displayName: capability.label,
      previewSource: 'managed-asset',
    };
  } catch (error) {
    return labJobNonSuccess(ref, 'runtime-call-failed', studioRuntimeErrorMessage(error), job).result;
  }
  return {
    ok: true,
    capabilityId: capability.id,
    capabilityLabel: capability.label,
    message: host.translate('CapabilityTests.normalMap.completed', {
      width: source.width,
      height: source.height,
    }),
    output: {
      kind: 'artifacts',
      jobId,
      jobState: job.status,
      artifactCount: 1,
      artifacts: [artifact],
      firstArtifact: artifact,
    },
    ...(job.traceId ? { trace: { traceId: job.traceId } } : {}),
  };
}

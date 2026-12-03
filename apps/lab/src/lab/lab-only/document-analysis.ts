import { ScenarioType } from '@nimiplatform/sdk/runtime/generated';
import { studioJobRecoverySignal } from '../../ai-studio-core/job-recovery.js';
import { verifyStudioManagedAsset } from '../../ai-studio-core/managed-result-references.js';
import { LOCAL_ONLY_STUDIO_PARAMETER, defineStudioParameters } from '../../ai-studio-core/parameters.js';
import { managedStudioAssetPath, recoverStudioJobAction, submitStudioLocalJob, type StudioCapabilityRuntimeContext } from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult } from '../../ai-studio-core/runtime-types.js';
import { studioDocumentSha256 } from '../../ai-studio-core/text-annotation-document.js';
import type { LabMediaFile } from './face-swap.js';
import { observeLabScenarioJob } from './lab-scenario-job.js';

export type DocumentPageInput = { page?: LabMediaFile; languages?: string };

export function documentPageParameters(ocr: boolean) {
  return defineStudioParameters<DocumentPageInput>({
    initial: () => ocr ? { languages: 'eng' } : {},
    routeMatrix: { page: LOCAL_ONLY_STUDIO_PARAMETER, ...(ocr ? { languages: LOCAL_ONLY_STUDIO_PARAMETER } : {}) },
    hasAlternativeInput: ({ page }) => Boolean(page),
    summarize: ({ page, languages }) => ({
      ...(page ? { page: page.name } : {}),
      ...(languages ? { languages } : {}),
    }),
  });
}

export async function runDocumentAnalysis(context: StudioCapabilityRuntimeContext): Promise<StudioCapabilityRunResult> {
  const { capability, host, input } = context;
  const ocr = capability.id === 'document.ocr';
  const scenarioType = ocr ? ScenarioType.DOCUMENT_OCR : ScenarioType.DOCUMENT_LAYOUT;
  const signal = studioJobRecoverySignal(input);
  const recovery = await recoverStudioJobAction(context, scenarioType);
  if (recovery?.saved) return recovery.saved;
  let jobId = recovery?.jobId;
  if (!jobId) {
    const { page, languages } = (input.parameters ?? {}) as DocumentPageInput;
    if (!page || (page.mimeType !== 'image/png' && page.mimeType !== 'image/jpeg')) {
      return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.documentPage.choose'));
    }
    signal.throwIfAborted();
    const { artifactId: imageArtifactId } = await host.client.ai.artifacts.upload({ bytes: page.bytes, mimeType: page.mimeType });
    const spec = ocr
      ? { type: 'document-ocr' as const, imageArtifactId, languages: (languages ?? '').trim().split(/[\s,]+/u) }
      : { type: 'document-layout' as const, imageArtifactId };
    const { job } = await submitStudioLocalJob(context, spec, { scenarioType });
    jobId = job.jobId;
  }
  const outcome = await observeLabScenarioJob({
    ai: host.client.ai, jobId, scenarioType, capability, nonSuccess: host.nonSuccess, cancelReason: host.abortReason,
    signal: input.observationSignal, cancelSignal: input.signal, onObservation: input.onObservation, onJobUpdate: input.onJobUpdate,
  });
  if (outcome.kind === 'non-success') return outcome.result;
  const page = ocr ? outcome.response.documentOcr : outcome.response.documentLayout;
  if (!page) return { ...host.nonSuccess(capability, 'runtime-call-failed', host.translate('CapabilityTests.documentPage.missing')), jobId };
  const bytes = new TextEncoder().encode(JSON.stringify(page, null, 2));
  const relativePath = (await managedStudioAssetPath(capability.id, jobId, 0)).replace(/\.asset$/u, '.json');
  const artifact = {
    relativePath, mediaType: 'application/json', sizeBytes: bytes.byteLength, sha256: await studioDocumentSha256(bytes),
    displayName: capability.label + '.json', previewSource: 'managed-asset' as const,
  };
  // A completed Job has one immutable result. Reopening it verifies the same saved file.
  const assets = host.client.storage.assets;
  const existing = await assets.list({ prefix: relativePath, pageSize: 1 });
  signal.throwIfAborted();
  if (!existing.assets.length) await assets.write({ relativePath, body: bytes, mediaType: artifact.mediaType, overwrite: false });
  await verifyStudioManagedAsset(assets, artifact, signal);
  const message = 'words' in page
    ? host.translate('CapabilityTests.documentPage.words', { count: page.words.length })
    : host.translate('CapabilityTests.documentPage.regions', { count: page.regions.length });
  return {
    ok: true, capabilityId: capability.id, capabilityLabel: capability.label, message,
    output: { kind: 'artifacts', jobId, jobState: outcome.job.status, artifactCount: 1, artifacts: [artifact], firstArtifact: artifact },
    ...(outcome.job.traceId ? { trace: { traceId: outcome.job.traceId } } : {}),
  };
}

import { ScenarioType } from '@nimiplatform/sdk/runtime/wire-types';
import { studioJobRecoverySignal } from '../../ai-studio-core/job-recovery.js';
import { verifyStudioManagedAsset } from '../../ai-studio-core/managed-result-references.js';
import { LOCAL_ONLY_STUDIO_PARAMETER, defineStudioParameters } from '../../ai-studio-core/parameters.js';
import { managedStudioAssetPath, recoverStudioJobAction, submitStudioLocalJob, type StudioCapabilityRuntimeContext } from '../../ai-studio-core/runtime.js';
import type { StudioCapabilityRunResult } from '../../ai-studio-core/runtime-types.js';
import { studioDocumentSha256 } from '../../ai-studio-core/text-annotation-document.js';
import type { LabMediaFile } from './face-swap.js';
import { observeLabScenarioJob } from './lab-scenario-job.js';

export type DocumentPageInput = { page?: LabMediaFile; languages?: string };

const DOCUMENT_PAGE_MAX_BYTES = 32 * 1024 * 1024;
const DOCUMENT_OCR_LANGUAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/u;

export function isDocumentPageImage(file: LabMediaFile): boolean {
  return (file.mimeType === 'image/png' || file.mimeType === 'image/jpeg')
    && file.bytes instanceof Uint8Array
    && file.bytes.byteLength > 0
    && file.bytes.byteLength === file.sizeBytes
    && file.sizeBytes <= DOCUMENT_PAGE_MAX_BYTES;
}

export function parseDocumentOcrLanguages(raw?: string):
  | { readonly ok: true; readonly languages: readonly string[] }
  | { readonly ok: false; readonly messageKey: 'CapabilityTests.documentPage.languagesRequired' | 'CapabilityTests.documentPage.languagesInvalid' } {
  const languages = (raw ?? '').trim().split(/[\s,]+/u).filter(Boolean);
  if (languages.length === 0) {
    return { ok: false, messageKey: 'CapabilityTests.documentPage.languagesRequired' };
  }
  if (
    languages.length > 8
    || languages.some((code) => !DOCUMENT_OCR_LANGUAGE_PATTERN.test(code))
    || new Set(languages).size !== languages.length
  ) {
    return { ok: false, messageKey: 'CapabilityTests.documentPage.languagesInvalid' };
  }
  return { ok: true, languages };
}

export function documentPageParameters(ocr: boolean) {
  return defineStudioParameters<DocumentPageInput>({
    initial: () => ocr ? { languages: 'eng' } : {},
    routeMatrix: { page: LOCAL_ONLY_STUDIO_PARAMETER, ...(ocr ? { languages: LOCAL_ONLY_STUDIO_PARAMETER } : {}) },
    hasAlternativeInput: ({ page }) => Boolean(page && isDocumentPageImage(page)),
    ...(ocr
      ? {
          requiredInputIssue: ({ languages }) => {
            const parsed = parseDocumentOcrLanguages(languages);
            return parsed.ok ? undefined : parsed.messageKey;
          },
        }
      : {}),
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
    if (!page || !isDocumentPageImage(page)) {
      return host.nonSuccess(capability, 'input-invalid', host.translate('CapabilityTests.documentPage.choose'));
    }
    let parsedLanguages: readonly string[] | undefined;
    if (ocr) {
      const parsed = parseDocumentOcrLanguages(languages);
      if (!parsed.ok) {
        return host.nonSuccess(capability, 'input-invalid', host.translate(parsed.messageKey));
      }
      parsedLanguages = parsed.languages;
    }
    if (input.signal?.aborted) {
      return host.nonSuccess(capability, 'operation-aborted', host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
    }
    signal.throwIfAborted();
    const { artifactId: imageArtifactId } = await host.client.ai.artifacts.uploadStream({
      signal,
      body: page.bytes,
      mimeType: page.mimeType as 'image/png' | 'image/jpeg',
    });
    if (input.signal?.aborted) {
      return host.nonSuccess(capability, 'operation-aborted', host.translate('CapabilityTests.common.stoppedBeforeSubmit'));
    }
    signal.throwIfAborted();
    const spec = ocr
      ? { type: 'document-ocr' as const, imageArtifactId, languages: [...parsedLanguages!] }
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

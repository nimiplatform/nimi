import { useEffect, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogContent, DialogTitle, IconButton, nimiToast, Tooltip } from '@nimiplatform/kit/ui';
import { Copy as CopyIcon, Download as DownloadIcon, Maximize2, X } from 'lucide-react';
import { useAIStudioHost, type AIStudioHostPort, type StudioTextExportResult } from './host-context.js';
import type { NimiExecutionDiagnostic, NimiRejectionLayer } from '@nimiplatform/sdk/types';
import type { StudioCapabilityRunResult, StudioEmbeddingRetrieval } from './runtime-types.js';
import { studioNonSuccessReasonTitle, type StudioTranslate } from './non-success-presentation.js';
import {
  STUDIO_ARTIFACT_IMAGE_LOADING,
  hasStudioArtifactMedia,
  studioArtifactRenderBranch,
  type StudioArtifactPreviewSource,
} from './section-ai-testing-artifact-preview.js';

export function formatTypedOutput(
  result: StudioCapabilityRunResult & { ok: true },
  translate: StudioTranslate,
): string {
  const output = result.output;
  if (output.kind === 'speaker-embedding') return JSON.stringify({ jobId: output.jobId, spaceId: output.spaceId, vector: output.vector }, null, 2);
  if (output.kind === 'vision-locate') return JSON.stringify({ jobId: output.jobId, ...output.result }, null, 2);
  if (output.kind === 'text') {
    return output.text || translate('StudioShell.emptyBody');
  }
  if (output.kind === 'embedding') {
    return JSON.stringify({
      vectors: output.vectorCount,
      dimensions: output.dimensions,
      // Equal dimensions do not make two vectors comparable; the space does.
      spaceId: output.spaceId ?? null,
      sample: output.sample,
      totalTokens: output.totalTokens,
      ...(output.retrieval ? { retrieval: output.retrieval } : {}),
    }, null, 2);
  }
  if (output.kind === 'text-annotation') {
    return JSON.stringify({
      jobId: output.jobId,
      jobState: output.jobState,
      language: output.language,
      documentCount: output.documentCount,
      tokenCount: output.tokenCount,
      sentenceCount: output.sentenceCount,
      document: output.document,
    }, null, 2);
  }
  if (output.kind === 'text-exchange') {
    return JSON.stringify({
      scenario: output.scenario,
      steps: output.steps,
      ...(output.structured !== undefined ? { structured: output.structured } : {}),
      text: output.text,
    }, null, 2);
  }
  if (output.kind === 'text-decision') {
    return JSON.stringify({ answers: output.answers }, null, 2);
  }
  if (output.kind === 'session') {
    return JSON.stringify({
      capabilityContract: output.capabilityContract,
      startedAt: output.startedAt,
      endedAt: output.endedAt,
      ending: output.ending,
      terminalReason: output.terminalReason,
      observed: output.observed,
    }, null, 2);
  }
  if (output.kind === 'artifacts') {
    return JSON.stringify({
      jobId: output.jobId,
      jobState: output.jobState,
      artifactCount: output.artifactCount,
      ...(output.musicGeneration ? { musicGeneration: output.musicGeneration } : {}),
      ...(output.musicTranscription ? { musicTranscription: output.musicTranscription } : {}),
      ...(output.voiceConversion ? { voiceConversion: output.voiceConversion } : {}),
      ...(output.audioSeparation ? { audioSeparation: output.audioSeparation } : {}),
      ...(output.faceSwap ? { faceSwap: output.faceSwap } : {}),
      artifacts: output.artifacts,
      firstArtifact: output.firstArtifact,
    }, null, 2);
  }
  if (output.kind === 'transcript') {
    return output.transcription
      ? JSON.stringify({ jobId: output.jobId, jobState: output.jobState, transcription: output.transcription }, null, 2)
      : output.text || translate('StudioShell.emptyTranscript');
  }
  if (output.kind === 'voice-asset') {
    return JSON.stringify({
      jobId: output.jobId,
      jobState: output.jobState,
      voiceAssetId: output.voiceAssetId,
      creationSource: output.creationSource,
      assetStatus: output.assetStatus,
      voiceReference: output.voiceReference,
      ...(output.preview ? { preview: output.preview } : {}),
      ...(output.expiresAt ? { expiresAt: output.expiresAt } : {}),
      ...(output.inputTokens !== undefined ? { inputTokens: output.inputTokens } : {}),
      ...(output.outputTokens !== undefined ? { outputTokens: output.outputTokens } : {}),
    }, null, 2);
  }
  return JSON.stringify({
    voiceCount: output.voiceCount,
    sample: output.sample,
  }, null, 2);
}

// A Job the owner already issued stays locatable after a non-success, but
// Runtime retains it only for its own retention period.
export function KnownJobNotice({ jobId, recoveryCleanupUnconfirmed }: {
  readonly jobId?: string;
  readonly recoveryCleanupUnconfirmed?: true;
}) {
  const { translate: t } = useAIStudioHost();
  if (!jobId) return null;
  return <>
    <p className="studio-result__hint">{t('StudioResults.job.known', { jobId })}</p>
    {recoveryCleanupUnconfirmed ? <p className="studio-result__hint" role="status">{t('StudioResults.job.recoveryCleanupUnconfirmed')}</p> : null}
  </>;
}

const DIAGNOSTIC_LAYER_LABEL_KEY: Readonly<Record<NimiRejectionLayer, string>> = Object.freeze({
  config_or_routing: 'Studio.result.diagnostic.layerConfigOrRouting',
  custody_or_input: 'Studio.result.diagnostic.layerCustodyOrInput',
  dialect_surface: 'Studio.result.diagnostic.layerDialectSurface',
  upstream_or_engine: 'Studio.result.diagnostic.layerUpstreamOrEngine',
  wire_decode: 'Studio.result.diagnostic.layerWireDecode',
  transport: 'Studio.result.diagnostic.layerTransport',
});

export function ExecutionDiagnosticSummary({ diagnostic }: {
  readonly diagnostic?: NimiExecutionDiagnostic;
}) {
  const { translate: t } = useAIStudioHost();
  if (!diagnostic) return null;
  const layerLabelKey = DIAGNOSTIC_LAYER_LABEL_KEY[diagnostic.layer];
  const layerText = layerLabelKey ? t(layerLabelKey) : diagnostic.layer;
  return (
    <dl className="studio-diag__grid" data-testid="studio-execution-diagnostic" aria-label={t('Studio.result.diagnostic.title')}>
      <div>
        <dt>{t('Studio.result.diagnostic.layer')}</dt>
        <dd>{layerText}</dd>
      </div>
      {diagnostic.dialect ? (
        <div>
          <dt>{t('Studio.result.diagnostic.dialect')}</dt>
          <dd><code>{diagnostic.dialect}</code></dd>
        </div>
      ) : null}
      {diagnostic.field ? (
        <div>
          <dt>{t('Studio.result.diagnostic.field')}</dt>
          <dd><code>{diagnostic.field}</code></dd>
        </div>
      ) : null}
      {diagnostic.upstreamStatus !== undefined ? (
        <div>
          <dt>{t('Studio.result.diagnostic.upstreamStatus')}</dt>
          <dd><code>{String(diagnostic.upstreamStatus)}</code></dd>
        </div>
      ) : null}
      {diagnostic.upstreamCode ? (
        <div>
          <dt>{t('Studio.result.diagnostic.upstreamCode')}</dt>
          <dd><code>{diagnostic.upstreamCode}</code></dd>
        </div>
      ) : null}
      {diagnostic.upstreamMessage ? (
        <div>
          <dt>{t('Studio.result.diagnostic.upstreamMessage')}</dt>
          <dd>{diagnostic.upstreamMessage}</dd>
        </div>
      ) : null}
      {diagnostic.retryable !== undefined ? (
        <div>
          <dt>{t('Studio.result.diagnostic.retryable')}</dt>
          <dd>{t(diagnostic.retryable ? 'Studio.result.diagnostic.retryableYes' : 'Studio.result.diagnostic.retryableNo')}</dd>
        </div>
      ) : null}
    </dl>
  );
}

export function EmbeddingResultBody({ spaceId, retrieval }: { readonly spaceId?: string; readonly retrieval?: StudioEmbeddingRetrieval }) {
  const { translate: t } = useAIStudioHost();
  return (
    <div className="studio-result__rich">
      <p className="studio-result__plain">{t('StudioShell.embeddingSuccess')}</p>
      <p className="studio-result__hint">
        {spaceId ? t('StudioResults.embedding.space', { spaceId }) : t('StudioResults.embedding.spaceNotRecorded')}
      </p>
      {retrieval ? <section aria-label={t('Studio.embeddingRetrieval.title')}>
        <h3>{t('Studio.embeddingRetrieval.title')}</h3>
        <p>{retrieval.query}</p>
        <ol>{retrieval.matches.map((match, index) => <li key={match.inputIndex}>
          <strong>{t('Studio.embeddingRetrieval.match', { rank: index + 1, input: match.inputIndex + 1, score: match.score.toFixed(4) })}</strong>
          <p>{match.excerpt}</p>
        </li>)}</ol>
        <p className="studio-result__hint">{t('Studio.embeddingRetrieval.hint')}</p>
      </section> : null}
    </div>
  );
}

export function formatNonSuccessOutput(
  result: StudioCapabilityRunResult & { ok: false },
  translate: StudioTranslate,
): string {
  return [
    studioNonSuccessReasonTitle(result.reason, translate),
    '',
    `Capability: ${result.capabilityId}`,
    `Reason: ${result.reason}`,
    result.jobId ? `Job: ${result.jobId}` : '',
    result.missingSurface ? `Missing surface: ${result.missingSurface}` : '',
    '',
    'Message:',
    result.message,
    '',
    'Action:',
    result.actionHint,
    result.diagnostics ? 'Technical diagnostics:' : '',
    result.diagnostics?.reasonCode ? `Reason code: ${result.diagnostics.reasonCode}` : '',
    result.diagnostics?.actionHint ? `Owner action: ${result.diagnostics.actionHint}` : '',
    result.diagnostics?.traceId ? `Trace: ${result.diagnostics.traceId}` : '',
    result.diagnostics?.retryable !== undefined ? `Retryable: ${String(result.diagnostics.retryable)}` : '',
    result.diagnostics?.source ? `Source: ${result.diagnostics.source}` : '',
    result.diagnostics?.diagnostic ? `Layer: ${result.diagnostics.diagnostic.layer}` : '',
    result.diagnostics?.diagnostic?.dialect ? `Dialect: ${result.diagnostics.diagnostic.dialect}` : '',
    result.diagnostics?.diagnostic?.field ? `Field: ${result.diagnostics.diagnostic.field}` : '',
    result.diagnostics?.diagnostic?.upstreamStatus !== undefined ? `Upstream status: ${result.diagnostics.diagnostic.upstreamStatus}` : '',
    result.diagnostics?.diagnostic?.upstreamCode ? `Upstream code: ${result.diagnostics.diagnostic.upstreamCode}` : '',
    result.diagnostics?.diagnostic?.upstreamMessage ? `Upstream message: ${result.diagnostics.diagnostic.upstreamMessage}` : '',
  ].filter(Boolean).join('\n');
}

// Plain-text projection used for Copy / Download. Text and transcript export the
// raw body; structured successes export their typed JSON summary; unavailable
// results export the fail-closed Runtime diagnostic without converting it into a
// success state.
export function resultPlainText(result: StudioCapabilityRunResult, translate: StudioTranslate): string {
  if (!result.ok) return formatNonSuccessOutput(result, translate);
  if (result.output.kind === 'text') return result.output.text;
  if (result.output.kind === 'transcript') return result.output.text;
  return formatTypedOutput(result, translate);
}

export function RuntimeDiagnosticsActions({
  text,
  filenameBase,
}: {
  text: string;
  filenameBase: string;
}) {
  const rendererHost = useAIStudioHost();
  const { translate: t } = useAIStudioHost();
  const canExport = text.trim().length > 0;
  function handleCopyDiagnostics() {
    if (!canExport) return;
    void rendererHost.app.commands.copyText(text)
      .then((result) => {
        if (result.ok) {
          nimiToast.success(t('Common.copied'));
        } else {
          nimiToast.danger(t('Common.copyFailed'));
        }
      })
      .catch(() => {
        nimiToast.danger(t('Common.copyFailed'));
      });
  }
  function handleDownloadDiagnostics() {
    if (!canExport) return;
    const stamp = new Date(rendererHost.clock.now()).toISOString().replace(/[:.]/g, '-');
    void downloadTextFile(rendererHost, `${filenameBase}-runtime-details-${stamp}.txt`, text);
  }
  return (
    <div className="studio-diag__actions">
      <Tooltip content={t('StudioShell.copyRuntimeDetails')} placement="top">
        <IconButton type="button" className="studio-result__action" onClick={handleCopyDiagnostics} disabled={!canExport} aria-label={t('StudioShell.copyRuntimeDetails')} icon={<CopyIcon size={15} aria-hidden="true" />} />
      </Tooltip>
      <Tooltip content={t('StudioShell.downloadRuntimeDetails')} placement="top">
        <IconButton type="button" className="studio-result__action" onClick={handleDownloadDiagnostics} disabled={!canExport} aria-label={t('StudioShell.downloadRuntimeDetails')} icon={<DownloadIcon size={15} aria-hidden="true" />} />
      </Tooltip>
    </div>
  );
}

export type { StudioArtifactPreviewSource } from './section-ai-testing-artifact-preview.js';

export function hasPreviewableArtifact(artifact?: StudioArtifactPreviewSource): boolean {
  return hasStudioArtifactMedia(artifact);
}

// Rich media preview for managed Runtime assets. The only URL exposed to the
// renderer is Kit's short-lived opaque handle; cleanup revokes it.
export function ArtifactMediaPreview({
  artifact,
  fallbackLabel,
  mediaLabel,
}: {
  artifact?: StudioArtifactPreviewSource;
  fallbackLabel: string;
  mediaLabel?: string;
}) {
  const relativePath = artifact?.relativePath;
  const mimeType = artifact?.mediaType ?? '';
  const branch = studioArtifactRenderBranch(artifact);
  const { translate: t, app: { commands: { openAssetMediaUrl } } } = useAIStudioHost();
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setImagePreviewOpen(false);
    setUrl(null);
    setPreviewFailed(false);
    if (!relativePath || !hasPreviewableArtifact(artifact)) return undefined;
    const controller = new AbortController();
    let active = true;
    let revoke: (() => Promise<void>) | null = null;
    void openAssetMediaUrl(relativePath, controller.signal)
      .then((handle) => {
        revoke = handle.revoke;
        if (active) setUrl(handle.url);
        else void handle.revoke();
      })
      .catch(() => {
        if (active) setPreviewFailed(true);
      });
    return () => {
      active = false;
      controller.abort();
      setUrl(null);
      if (revoke) void revoke();
    };
  }, [artifact, mimeType, relativePath, openAssetMediaUrl, attempt]);
  useEffect(() => {
    setImagePreviewUrl(null);
    if (!imagePreviewOpen || !relativePath) return undefined;
    const controller = new AbortController();
    let active = true;
    let revoke: (() => Promise<void>) | undefined;
    void openAssetMediaUrl(relativePath, controller.signal)
      .then((handle) => {
        revoke = handle.revoke;
        if (active) setImagePreviewUrl(handle.url);
        else void handle.revoke();
      })
      .catch(() => {
        if (!active) return;
        setImagePreviewOpen(false);
        nimiToast.danger(t('StudioShell.imagePreviewFailed'));
      });
    return () => {
      active = false; controller.abort();
      if (revoke) void revoke();
    };
  }, [imagePreviewOpen, relativePath, t, openAssetMediaUrl]);
  if (previewFailed) return <div role="alert">
    <p>{t('StudioShell.mediaPreviewFailed')}</p>
    <Button size="sm" tone="secondary" onClick={() => setAttempt(value => value + 1)}>{t('Common.retry')}</Button>
  </div>;
  if (!hasPreviewableArtifact(artifact) || !url) return null;
  const label = mediaLabel || artifact?.displayName || relativePath || fallbackLabel;
  const isImage = branch === 'image';
  let media: ReactNode = null;
  if (isImage) {
    media = (
      <div className="ai-result__media-frame">
        <img src={url} alt={label} loading={STUDIO_ARTIFACT_IMAGE_LOADING} />
        <Tooltip content={t('StudioShell.expandImage')} placement="top">
          <IconButton
            type="button"
            className="ai-result__media-expand nimi-material-glass-thin backdrop-blur-[var(--nimi-backdrop-blur-thin)]"
            data-nimi-material="glass-thin"
            data-nimi-tone="overlay"
            aria-label={t('StudioShell.expandGeneratedImage')}
            onClick={() => setImagePreviewOpen(true)}
            icon={<Maximize2 size={16} aria-hidden="true" />}
          />
        </Tooltip>
      </div>
    );
  } else if (branch === 'audio') {
    media = <audio controls src={url} aria-label={label} />;
  } else if (branch === 'video') {
    media = <video controls src={url} />;
  }
  if (!media) return null;
  return (
    <>
      <figure className="ai-result__media" data-mime={mimeType}>
        {mediaLabel ? <figcaption className="studio-result__plain">{mediaLabel}</figcaption> : null}
        {media}
      </figure>
      {branch === 'audio' && artifact?.speechAlignment ? <SpeechAlignmentResultView alignment={artifact.speechAlignment} /> : null}
      {isImage ? (
        <Dialog open={imagePreviewOpen} onOpenChange={(open) => { if (!open) setImagePreviewOpen(false); }}>
          <DialogContent
            onClose={() => setImagePreviewOpen(false)}
            overlayClassName="ai-result-preview-modal__overlay"
            className="ai-result-preview-modal"
          >
            <DialogTitle className="ai-result-preview-modal__title">{t('StudioShell.imagePreview')}</DialogTitle>
            <IconButton
              type="button"
              className="ai-result-preview-modal__close"
              aria-label={t('StudioShell.closeImagePreview')}
              onClick={() => setImagePreviewOpen(false)}
              icon={<X size={20} aria-hidden="true" />}
            />
            {imagePreviewUrl
              ? <img src={imagePreviewUrl} alt={label} className="ai-result-preview-modal__image" />
              : <p role="status">{t('Common.loading')}</p>}
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

export function SpeechAlignmentResultView({ alignment }: { readonly alignment: NonNullable<StudioArtifactPreviewSource['speechAlignment']> }) {
  const host = useAIStudioHost(), t = host.translate;
  const tokens = alignment.tokens, visible = tokens.slice(0, 400);
  return <section className="studio-result__rich" aria-label={t('StudioResults.alignment.title')}>
    <Button size="sm" tone="secondary" onClick={() => void downloadTextFile(host, 'speech-alignment.json', JSON.stringify(alignment, null, 2))}>{t('StudioResults.alignment.exportComplete')}</Button>
    <details className="studio-annotation" open>
      <summary>{t(alignment.unit === 1 ? 'StudioResults.alignment.wordTimes' : 'StudioResults.alignment.charTimes', { count: tokens.length })}</summary>
      <p className="studio-result__hint">{t('StudioResults.alignment.timeHint')}</p>
      <table className="studio-annotation__tokens"><thead><tr><th>#</th><th>{t('StudioResults.transcript.word')}</th><th>{t('StudioResults.transcript.start')}</th><th>{t('StudioResults.transcript.end')}</th></tr></thead>
        <tbody>{visible.map((token, index) => <tr key={`${index}:${token.startMs}`}><td>{index + 1}</td><td>{token.token}</td><td>{(Number(token.startMs) / 1000).toFixed(3)}</td><td>{(Number(token.endMs) / 1000).toFixed(3)}</td></tr>)}</tbody>
      </table>
      {visible.length < tokens.length ? <p className="studio-result__hint">{t('StudioResults.transcript.truncatedView', { shown: visible.length, total: tokens.length })}</p> : null}
    </details>
  </section>;
}

const MAX_JSON_ARTIFACT_PREVIEW_BYTES = 64 * 1024;

function JsonArtifactPreview({
  artifact,
  summaryMessage,
}: {
  artifact: StudioArtifactPreviewSource;
  summaryMessage?: string;
}) {
  const { translate: t, sdk: { assets } } = useAIStudioHost();
  const relativePath = artifact.relativePath ?? '';
  const sha256 = artifact.sha256;
  const sizeBytes = artifact.sizeBytes;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<
    | { readonly status: 'loading' }
    | { readonly status: 'ready'; readonly text: string; readonly truncated: boolean }
    | { readonly status: 'error' }
  >({ status: 'loading' });

  useEffect(() => {
    if (!relativePath) {
      setState({ status: 'error' });
      return undefined;
    }
    let active = true;
    setState({ status: 'loading' });
    void (async () => {
      const read = await assets.read({ relativePath });
      const iterator = read.body[Symbol.asyncIterator]();
      try {
        if (
          (sha256 !== undefined && read.asset.sha256 !== sha256)
          || (sizeBytes !== undefined && read.asset.sizeBytes !== sizeBytes)
        ) {
          throw new Error('Saved JSON artifact no longer matches its record');
        }
        const decoder = new TextDecoder('utf-8', { fatal: false });
        let collected = 0;
        let truncated = false;
        let text = '';
        for (;;) {
          if (!active) break;
          const next = await iterator.next();
          if (next.done || !active) break;
          const remaining = MAX_JSON_ARTIFACT_PREVIEW_BYTES - collected;
          if (remaining <= 0) {
            truncated = true;
            break;
          }
          const slice = next.value.byteLength > remaining ? next.value.subarray(0, remaining) : next.value;
          text += decoder.decode(slice, { stream: true });
          collected += slice.byteLength;
          if (next.value.byteLength > remaining) {
            truncated = true;
            break;
          }
        }
        text += decoder.decode();
        if (read.asset.sizeBytes > collected) truncated = true;
        if (active) setState({ status: 'ready', text, truncated });
      } finally {
        await iterator.return?.().catch(() => undefined);
      }
    })().catch(() => {
      if (active) setState({ status: 'error' });
    });
    return () => { active = false; };
  }, [assets, relativePath, sha256, sizeBytes, attempt]);

  return (
    <div className="studio-result__rich">
      {summaryMessage ? <p className="studio-result__plain">{summaryMessage}</p> : null}
      {state.status === 'loading' ? <p role="status">{t('Common.loading')}</p> : null}
      {state.status === 'error' ? (
        <div role="alert">
          <p>{t('StudioShell.mediaPreviewFailed')}</p>
          <Button size="sm" tone="secondary" onClick={() => setAttempt((value) => value + 1)}>{t('Common.retry')}</Button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        <>
          <pre className="studio-diag__json">{state.text}</pre>
          {state.truncated ? <p className="studio-result__hint">{t('StudioShell.mediaMetadataDownloadHint')}</p> : null}
        </>
      ) : null}
    </div>
  );
}

export function layeredImageLabel(artifacts: readonly StudioArtifactPreviewSource[], index: number, t: StudioTranslate): string | undefined {
  const artifact = artifacts[index];
  if (artifact?.artifactRole === 'primary' && artifact.mediaType === 'image/svg+xml') return t('StudioShell.editableSvg');
  if (artifact?.artifactRole === 'preview' && artifact.mediaType === 'image/png') return t('StudioShell.pngPreview');
  return undefined;
}

export function ArtifactMediaResult({
  capabilityId,
  artifact,
  fallbackLabel,
  mediaLabel,
  summaryMessage,
}: {
  capabilityId?: string;
  artifact?: StudioArtifactPreviewSource;
  fallbackLabel: string;
  mediaLabel?: string;
  summaryMessage?: string;
}) {
  const { translate: t, app, locale } = useAIStudioHost();
  if ((capabilityId === 'vision.face_track' || capabilityId === 'vision.head_reconstruct')
    && artifact?.previewSource === 'managed-asset' && artifact.relativePath) {
    const action = app.projection.assetExportAction() === 'reveal' ? 'StudioShell.revealGeneration' : 'StudioShell.downloadGeneration';
    return (
      <div className="studio-result__rich">
        <p className="studio-result__plain">{summaryMessage}</p>
        <strong>{t('StudioShell.generatedFile', {
          name: artifact.relativePath.split('/').at(-1),
          sizeBytes: artifact.sizeBytes?.toLocaleString(locale),
        })}</strong>
        <p className="studio-result__hint">{t('StudioShell.fileActionHint', { action: t(action) })}</p>
      </div>
    );
  }
  const branch = studioArtifactRenderBranch(artifact);
  if (branch === 'image' || branch === 'audio' || branch === 'video') {
    return <ArtifactMediaPreview artifact={artifact} fallbackLabel={fallbackLabel} mediaLabel={mediaLabel} />;
  }
  if (
    artifact?.previewSource === 'managed-asset'
    && artifact.relativePath?.trim()
    && artifact.mediaType?.trim().toLowerCase() === 'application/json'
  ) {
    return <JsonArtifactPreview artifact={artifact} summaryMessage={summaryMessage} />;
  }
  return (
    <div className="studio-result__media-unavailable">
      <p className="studio-result__plain">
        {branch === 'unsupported'
          ? t('StudioShell.mediaPreviewUnsupported')
          : t('StudioShell.mediaPreviewMetadataOnly')}
      </p>
      <p className="studio-result__hint">{t('StudioShell.mediaMetadataDownloadHint')}</p>
    </div>
  );
}

function splitSubjectLine(text: string): { subject: string; body: string } | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const [firstLine = '', ...rest] = lines;
  const match = firstLine.match(/^Subject:\s*(.+)$/i);
  if (!match) return null;
  return {
    subject: match[1].trim(),
    body: rest.join('\n').replace(/^\n+/, '').trimEnd(),
  };
}

export function TextStudioOutputBody({ text, finishReason }: { text: string; finishReason?: string }) {
  const { translate: t } = useAIStudioHost();
  if (!text.trim() && finishReason?.toLowerCase() === 'length') return <p className="studio-result__hint">{t('StudioShell.outputLimitReached')}</p>;
  const emptyBody = t('StudioShell.emptyBody');
  const value = text || emptyBody;
  const subject = splitSubjectLine(value);
  if (!subject) {
    return <div className="studio-result__text">{value}</div>;
  }
  return (
    <div className="studio-result__text studio-result__text--formatted">
      <h2 className="studio-result__subject">{subject.subject}</h2>
      <div className="studio-result__divider" aria-hidden="true" />
      <div className="studio-result__text-body">{subject.body || emptyBody}</div>
    </div>
  );
}

export async function downloadTextFile(
  host: Pick<AIStudioHostPort, 'app' | 'translate'>,
  filename: string,
  body: string,
): Promise<StudioTextExportResult> {
  let result: StudioTextExportResult;
  try {
    result = await host.app.commands.exportText({ filename, body });
  } catch (error) {
    result = { ok: false, error };
  }
  if (!result.ok) {
    nimiToast.danger(host.translate('Common.exportFailed'));
  } else if (result.value.destination === 'browser-download') {
    nimiToast.success(host.translate('Common.downloadRequested'));
  } else if (!result.value.revealed) {
    nimiToast.warning(host.translate('Common.exportSavedRevealFailed', { path: result.value.artifactPath }), { durationMs: 12000 });
  } else {
    nimiToast.success(host.translate('Common.exportSaved', { path: result.value.artifactPath }));
  }
  return result;
}

export async function exportStudioAsset(host: Pick<AIStudioHostPort, 'app' | 'translate'>, relativePath: string): Promise<boolean> {
  const downloading = host.app.projection.assetExportAction() === 'download';
  try {
    await host.app.commands.exportAsset(relativePath);
    nimiToast.success(host.translate(downloading ? 'Common.downloadRequested' : 'Common.assetRevealed'));
    return true;
  } catch {
    nimiToast.danger(host.translate(downloading ? 'Common.exportFailed' : 'Common.assetRevealFailed', { path: relativePath }));
    return false;
  }
}

export function SpeakerEmbeddingResultBody({ spaceId, vector }: { readonly spaceId: string; readonly vector: readonly number[] }) {
  const { translate: t } = useAIStudioHost();
  return <div className="studio-result__rich">
    <p>{t('StudioResults.speakerEmbedding.dimensions', { count: vector.length })}</p>
    <p className="studio-result__hint">{t('StudioResults.embedding.space', { spaceId })}</p>
    <p className="studio-result__hint">{t('StudioResults.speakerEmbedding.boundary')}</p>
  </div>;
}

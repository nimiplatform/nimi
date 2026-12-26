import { VoiceAssetActions } from './section-ai-testing-voice-asset-actions.js';
import { MusicGenerationNotice } from './section-ai-testing-music-result.js';
import { MusicTranscriptionNotice } from './section-ai-testing-transcription-result.js';
import { VoiceConversionNotice } from './section-ai-testing-voice-conversion-result.js';
import { AudioSeparationNotice } from './section-ai-testing-audio-separation-result.js';
import { TextAnnotationResultView } from './section-ai-testing-annotation-result.js';
import { SpeechTranscriptResultView } from './section-ai-testing-transcript-result.js';
import { TextExchangeResultView } from './section-ai-testing-exchange-result.js';
import { TextDecisionResultView } from './section-ai-testing-decision-result.js';
import { FaceSwapNotice, SessionSummaryView } from './section-ai-testing-session-result.js';
import { useEffect, useRef, type ReactNode } from 'react';
import { IconButton, nimiToast, StatusBadge, Tooltip } from '@nimiplatform/kit/ui';
import { AlertTriangle, Copy as CopyIcon, Download as DownloadIcon, FileText, FolderOpen, MessageSquare, RefreshCw, SlidersHorizontal, SquarePen } from 'lucide-react';
import { useAIStudioHost } from './host-context.js';
import { VisionLocateResultView } from './section-ai-testing-vision-result.js';
import type { StudioCapabilityRegistration } from './module-registration.js';
import { getStudioRunHistoryExportText, formatStudioRunTimestamp, getStudioRunConfigParamRows, getStudioRunPromptControlFacts, getStudioRunResultTags, getStudioRunStatusTone, type StudioRunConfigParamRow, type StudioRunHistoryRecord, type StudioRunHistoryResultSnapshot, type StudioRunPromptControlFact } from './history.js';
import { studioNonSuccessReasonTitle, studioNonSuccessReasonUserAction, studioNonSuccessReasonUserMessage, studioTerminalStatusKey } from './non-success-presentation.js';
import { ArtifactMediaPreview, ArtifactMediaResult, RuntimeDiagnosticsActions, StudioResult, TextStudioOutputBody, downloadTextFile, statusForCapability } from './section-ai-testing-surface.js';
import { layeredImageLabel, EmbeddingResultBody, ExecutionDiagnosticSummary, SpeakerEmbeddingResultBody, KnownJobNotice, exportStudioAsset } from './section-ai-testing-output.js';
import { studioConfiguredTargetLabel, type TextStudioActiveRun } from './section-ai-testing-run.js';

function TextStudioPromptControlFacts({ facts }: { facts: readonly StudioRunPromptControlFact[] }) {
  if (facts.length === 0) return null;
  return (
    <dl className="studio-prompt-settings__facts">
      {facts.map((fact) => (
        <div key={`${fact.label}:${fact.value}`}>
          <dt>{fact.label}</dt>
          <dd>{fact.code ? <code>{fact.value}</code> : fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TextStudioPromptSettings({ activeRun }: { activeRun: TextStudioActiveRun }) {
  const { translate: t } = useAIStudioHost();
  const runConfig = activeRun.record?.runConfig;
  const facts = runConfig ? getStudioRunPromptControlFacts(runConfig, t) : [];
  const context = (runConfig?.promptControls.context ?? activeRun.context).trim();
  if (facts.length === 0 && !context) return null;
  return (
    <div className="studio-prompt-settings">
      <TextStudioPromptControlFacts facts={facts} />
      {context ? (
        <div className="studio-prompt-settings__context">
          <strong>{t('StudioShell.contextLabel')}</strong>
          <p>{context}</p>
        </div>
      ) : null}
    </div>
  );
}

function groupParamRows(rows: readonly StudioRunConfigParamRow[]): Array<{ group: string; rows: StudioRunConfigParamRow[] }> {
  const groups: Array<{ group: string; rows: StudioRunConfigParamRow[] }> = [];
  for (const row of rows) {
    const current = groups.find((entry) => entry.group === row.group);
    if (current) {
      current.rows.push(row);
    } else {
      groups.push({ group: row.group, rows: [row] });
    }
  }
  return groups;
}

function TextStudioRequestSettings({ record }: { record: StudioRunHistoryRecord }) {
  const { translate: t } = useAIStudioHost();
  const runConfig = record.runConfig;
  const target = runConfig?.target;
  const paramGroups = runConfig ? groupParamRows(getStudioRunConfigParamRows(runConfig, undefined, t)) : [];
  const defaults = runConfig && target?.configuredDefaults
    ? getStudioRunConfigParamRows(runConfig, target.configuredDefaults, t) : [];
  const snapshot = record.result;
  const jobId = snapshot && 'jobId' in snapshot ? snapshot.jobId : undefined;
  const traceId = runConfig?.traceId ?? (snapshot?.ok ? snapshot.traceId : snapshot?.diagnostics?.traceId);

  return (
    <section className="studio-history-settings" aria-label={t('StudioShell.requestSettings')}>
      <div className="studio-history-settings__head">
        <SlidersHorizontal size={14} aria-hidden="true" />
        <strong>{t('StudioShell.requestSettings')}</strong>
      </div>
      <dl className="studio-history-settings__params">
        <div>
          <dt>{t('StudioShell.intentLabel')}</dt>
          <dd>
            {target ? studioConfiguredTargetLabel(target, t) : t('History.compareUnknown')}
            {target && !target.targetLabel ? ` · ${t('StudioShell.modelNotRecorded')}` : null}
            {target?.targetRef && target.targetRef !== target.targetLabel ? <><br /><code>{target.targetRef}</code></> : null}
          </dd>
        </div>
        {jobId ? <div><dt>{t('Studio.result.jobLabel')}</dt><dd><code>{jobId}</code></dd></div> : null}
        {traceId ? <div><dt>{t('Studio.result.traceLabel')}</dt><dd><code>{traceId}</code></dd></div> : null}
      </dl>
      <p className="studio-result__hint">{t('StudioShell.recordedConfigScope')}</p>
      {paramGroups.length === 0 ? <p className="studio-result__hint">
        {target?.paramsSummary.join(' / ') || t(runConfig ? 'History.compareNoParameters' : 'StudioShell.parametersNotRecorded')}
      </p> : null}
      {defaults.length ? (
        <div className="studio-history-settings__group">
          <strong className="studio-history-settings__group-title">{t('StudioShell.configuredDefaults')}</strong>
          <dl className="studio-history-settings__params">
            {defaults.map((row) => <div key={row.key}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
          </dl>
        </div>
      ) : null}
      {paramGroups.map((group) => (
        <div key={group.group} className="studio-history-settings__group">
          <strong className="studio-history-settings__group-title">{group.group}</strong>
          <dl className="studio-history-settings__params">
            {group.rows.map((row) => (
              <div key={row.key}>
                <dt>{row.label}</dt>
                <dd>{row.code ? <code>{row.value}</code> : row.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}

function historyNonSuccessDiagnosticsText(snapshot: Extract<StudioRunHistoryResultSnapshot, { ok: false }>): string {
  return [
    `Reason: ${snapshot.reason}`,
    snapshot.jobId ? `Job: ${snapshot.jobId}` : '',
    snapshot.missingSurface ? `Missing surface: ${snapshot.missingSurface}` : '',
    '',
    'Message:',
    snapshot.message,
    '',
    'Action:',
    snapshot.actionHint,
    snapshot.diagnostics ? 'Technical diagnostics:' : '',
    snapshot.diagnostics?.reasonCode ? `Reason code: ${snapshot.diagnostics.reasonCode}` : '',
    snapshot.diagnostics?.actionHint ? `Owner action: ${snapshot.diagnostics.actionHint}` : '',
    snapshot.diagnostics?.traceId ? `Trace: ${snapshot.diagnostics.traceId}` : '',
    snapshot.diagnostics?.retryable !== undefined ? `Retryable: ${String(snapshot.diagnostics.retryable)}` : '',
    snapshot.diagnostics?.source ? `Source: ${snapshot.diagnostics.source}` : '',
    snapshot.diagnostics?.diagnostic ? `Layer: ${snapshot.diagnostics.diagnostic.layer}` : '',
    snapshot.diagnostics?.diagnostic?.dialect ? `Dialect: ${snapshot.diagnostics.diagnostic.dialect}` : '',
    snapshot.diagnostics?.diagnostic?.field ? `Field: ${snapshot.diagnostics.diagnostic.field}` : '',
    snapshot.diagnostics?.diagnostic?.upstreamStatus !== undefined ? `Upstream status: ${snapshot.diagnostics.diagnostic.upstreamStatus}` : '',
    snapshot.diagnostics?.diagnostic?.upstreamCode ? `Upstream code: ${snapshot.diagnostics.diagnostic.upstreamCode}` : '',
    snapshot.diagnostics?.diagnostic?.upstreamMessage ? `Upstream message: ${snapshot.diagnostics.diagnostic.upstreamMessage}` : '',
  ].filter(Boolean).join('\n');
}

function historyResultToneClass(record: StudioRunHistoryRecord): string {
  const tone = getStudioRunStatusTone(record.status);
  return tone === 'danger' ? 'warning' : tone;
}

function TextStudioHistoryRecordResult({
  registration,
  record,
  canRegenerate,
  canRestoreInputs,
  onRegenerate,
  onUseAsDraft,
}: {
  registration: StudioCapabilityRegistration;
  record: StudioRunHistoryRecord;
  canRegenerate: boolean;
  canRestoreInputs: boolean;
  onRegenerate: () => void;
  onUseAsDraft: (record: StudioRunHistoryRecord) => void;
}) {
  const rendererHost = useAIStudioHost();
  const { translate: t } = useAIStudioHost();
  const snapshot = record.result;
  const HistoryActions = registration.historyActions;
  const blocked = snapshot && !snapshot.ok ? snapshot : null;
  const statusLabel = snapshot || record.status === 'ready'
    ? t(studioTerminalStatusKey(blocked?.reason, record.capabilityId))
    : rendererHost.app.projection.runStatusLabel(record.status);
  const tags = blocked
    ? [studioNonSuccessReasonTitle(blocked.reason, t, record.capabilityId)]
    : snapshot?.ok && snapshot.kind === 'text'
      ? [t('Studio.result.runtimeChip'), t('Studio.result.metricCharacters', { count: snapshot.body.length })]
      : getStudioRunResultTags(record);
  const intentLabel = studioConfiguredTargetLabel(record.runConfig?.target, t);
  const toneClass = historyResultToneClass(record);
  const exportText = getStudioRunHistoryExportText(record);
  const managedArtifact = snapshot?.ok && snapshot.kind === 'artifacts'
    ? snapshot.artifacts?.[0] ?? snapshot.firstArtifact
    : snapshot?.ok && snapshot.kind === 'text-annotation' ? snapshot.document : undefined;
  // Session state and selected media are not retained by history. A truncated
  // prompt or omitted extra annotation documents would replay different input.
  const sessionOnly = snapshot?.ok && snapshot.kind === 'session';
  const faceSwapNeedsMedia = snapshot?.ok && snapshot.kind === 'artifacts' && Boolean(snapshot.faceSwap);
  const speakerNeedsMedia = snapshot?.ok && snapshot.kind === 'speaker-embedding';
  const additionalDocumentsNotRetained = snapshot?.ok && snapshot.kind === 'text-annotation'
    && Number(record.runConfig?.target.params.additionalDocuments ?? 0) > 0;
  const canUseAsDraft = !sessionOnly && !faceSwapNeedsMedia && !speakerNeedsMedia && !record.inputTruncated;
  const canReplay = canUseAsDraft && !additionalDocumentsNotRetained;
  const revealsManagedAsset = Boolean(managedArtifact?.relativePath) && rendererHost.app.projection.assetExportAction() === 'reveal';
  const canExport = !blocked && (Boolean(managedArtifact?.relativePath) || Boolean(exportText.trim()));
  function handleCopy() {
    if (!exportText.trim()) return;
    void rendererHost.app.commands.copyText(exportText)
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
  function handleDownload() {
    if (managedArtifact?.relativePath) {
      void exportStudioAsset(rendererHost, managedArtifact.relativePath);
      return;
    }
    const stamp = record.createdAt.replace(/[:.]/g, '-');
    if (!exportText.trim()) return;
    void downloadTextFile(rendererHost, `${record.capabilityId}-${stamp}.txt`, exportText);
  }
  let body: ReactNode;
  if (!snapshot) {
    body = (
      <>
        <p>{record.message}</p>
        <p className="studio-result__hint">
          {t('StudioShell.legacyRecordHint')}
        </p>
      </>
    );
  } else if (!snapshot.ok) {
    const diagnosticsText = historyNonSuccessDiagnosticsText(snapshot);
    body = (
      <div className="studio-result__blocked">
        <div className="studio-result__blocked-line">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{studioNonSuccessReasonTitle(snapshot.reason, t, record.capabilityId)}</span>
        </div>
        <p>{studioNonSuccessReasonUserMessage(snapshot.reason, t, record.capabilityId, snapshot.diagnostics, snapshot.message)}</p>
        <p className="studio-result__hint">{studioNonSuccessReasonUserAction(snapshot.reason, t, record.capabilityId, snapshot.diagnostics)}</p>
        <ExecutionDiagnosticSummary diagnostic={snapshot.diagnostics?.diagnostic} />
        <KnownJobNotice jobId={snapshot.jobId} />
        <details className="studio-diag">
          <summary>{t('StudioShell.runtimeDetails')}</summary>
          <RuntimeDiagnosticsActions text={diagnosticsText} filenameBase={record.capabilityId} />
          <pre className="studio-diag__json">{diagnosticsText}</pre>
        </details>
      </div>
    );
  } else {
    body = <TextStudioHistorySnapshotBody snapshot={snapshot} capabilityId={record.capabilityId} recordId={record.id} recordMessage={record.message}
      submittedParameters={record.capabilityId === 'audio.separate' ? record.runConfig?.target.params : undefined} />;
  }
  return (
    <div className="studio-history-result" role="status">
      <div className="studio-history-result__head">
        <div className="studio-history-result__line">
          <StatusBadge tone={getStudioRunStatusTone(record.status)} shape="dot">
            {statusLabel}
          </StatusBadge>
          <span className="studio-history-result__title-stack">
            <time dateTime={record.createdAt}>{t('StudioShell.runLabel')} / {formatStudioRunTimestamp(record.createdAt, new Date(rendererHost.clock.now()))}</time>
          </span>
        </div>
        <div className="studio-result__actions studio-history-result__actions">
          {!blocked ? (
            <>
              <Tooltip content={t('Common.copy')} placement="top">
                <IconButton type="button" className="studio-result__action" onClick={handleCopy} disabled={blocked !== null || !exportText.trim()} aria-label={t('StudioShell.copyGeneration')} icon={<CopyIcon size={16} aria-hidden="true" />} />
              </Tooltip>
              <Tooltip content={t(revealsManagedAsset ? 'StudioShell.revealAsset' : 'StudioShell.download')} placement="top">
                <IconButton type="button" className="studio-result__action" onClick={handleDownload} disabled={!canExport} aria-label={t(revealsManagedAsset ? 'StudioShell.revealGeneration' : 'StudioShell.downloadGeneration')} icon={revealsManagedAsset ? <FolderOpen size={16} aria-hidden="true" /> : <DownloadIcon size={16} aria-hidden="true" />} />
              </Tooltip>
            </>
          ) : null}
          {canUseAsDraft ? (
            <Tooltip content={t('StudioShell.useAsDraft')} placement="top">
              <IconButton type="button" className="studio-result__action" onClick={() => onUseAsDraft(record)} disabled={!canRestoreInputs} aria-label={t('StudioShell.useAsDraft')} icon={<SquarePen size={16} aria-hidden="true" />} />
            </Tooltip>
          ) : null}
          {canReplay ? (
            <Tooltip content={t('StudioShell.regenerate')} placement="top">
              <IconButton type="button" className="studio-result__action" onClick={onRegenerate} disabled={!canRegenerate} aria-label={t('StudioShell.regenerate')} icon={<RefreshCw size={16} aria-hidden="true" />} />
            </Tooltip>
          ) : null}
        </div>
      </div>
      <div className="studio-history-result__meta">
        <div className="studio-history-result__tags">
          {tags.map((tag, index) => <span key={tag} className={index === 0 ? `studio-history-result__tag--${toneClass}` : undefined}>{tag}</span>)}
        </div>
        <div className="studio-history-result__intent">
          <span>{t('StudioShell.intentLabel')}</span>
          <div className="studio-intent-pill__box studio-intent-pill__box--static">
            <Tooltip content={intentLabel} placement="top" className="min-w-0">
              <strong>{intentLabel}</strong>
            </Tooltip>
          </div>
        </div>
      </div>
      {HistoryActions ? <HistoryActions key={record.id} record={record} /> : null}
      {body}
      {additionalDocumentsNotRetained ? <p className="studio-result__hint">{t('StudioShell.historyAdditionalDocumentsNotRetained')}</p> : null}
    </div>
  );
}

function TextStudioHistorySnapshotBody({ snapshot, capabilityId, recordId, recordMessage, submittedParameters }: {
  capabilityId: string;
  snapshot: Extract<StudioRunHistoryResultSnapshot, { ok: true }>; recordId: string;
  recordMessage?: string;
  submittedParameters?: Readonly<Record<string, unknown>>;
}) {
  const { translate: t } = useAIStudioHost();
  if (snapshot.kind === 'vision-locate') return snapshot.result
    ? <VisionLocateResultView output={{kind:'vision-locate', jobId:snapshot.jobId, result:snapshot.result, sourceImage:snapshot.sourceImage}} />
    : <><p>{snapshot.summary}</p><p className="studio-result__hint">{t('VisionLocate.historySummaryOnly')}</p><pre>{JSON.stringify({ jobId: snapshot.jobId }, null, 2)}</pre></>;
  if (snapshot.kind === 'text') {
    return <div className="studio-result__rich">
      {snapshot.sourceImage ? <ArtifactMediaPreview artifact={snapshot.sourceImage} fallbackLabel={snapshot.sourceImage.displayName || snapshot.sourceImage.relativePath} /> : null}
      <TextStudioOutputBody text={snapshot.body} finishReason={snapshot.finishReason} />
    </div>;
  }
  if (snapshot.kind === 'transcript') {
    return <SpeechTranscriptResultView text={snapshot.body} transcription={snapshot.transcription} />;
  }
  if (snapshot.kind === 'speaker-embedding') return <SpeakerEmbeddingResultBody spaceId={snapshot.spaceId} vector={snapshot.vector} />;
  if (snapshot.kind === 'embedding') {
    return <EmbeddingResultBody spaceId={snapshot.spaceId} retrieval={snapshot.retrieval} />;
  }
  if (snapshot.kind === 'text-annotation') {
    return <TextAnnotationResultView output={{
      kind: 'text-annotation', jobId: snapshot.jobId, jobState: snapshot.jobState, language: snapshot.language,
      documentCount: snapshot.documentCount, tokenCount: snapshot.tokenCount, sentenceCount: snapshot.sentenceCount, document: snapshot.document,
    }} />;
  }
  if (snapshot.kind === 'text-exchange') {
    return <TextExchangeResultView output={{
      kind: 'text-exchange', scenario: snapshot.scenario, steps: snapshot.steps, text: snapshot.text,
      ...(snapshot.structured !== undefined ? { structured: snapshot.structured } : {}),
    }} />;
  }
  if (snapshot.kind === 'text-decision') {
    return snapshot.answers
      ? <TextDecisionResultView output={{ kind: 'text-decision', answers: snapshot.answers }} traceId={snapshot.traceId} />
      : <><p>{snapshot.summary}</p><p className="studio-result__hint">{t('StudioResults.decision.summaryOnly')}</p></>;
  }
  if (snapshot.kind === 'session') {
    return <SessionSummaryView output={{
      kind: 'session', capabilityContract: snapshot.capabilityContract, startedAt: snapshot.startedAt, endedAt: snapshot.endedAt,
      ending: snapshot.ending, terminalReason: snapshot.terminalReason, observed: snapshot.observed,
    }} />;
  }
  if (snapshot.kind === 'artifacts') {
    const artifacts = snapshot.artifacts ?? (snapshot.firstArtifact ? [snapshot.firstArtifact] : []);
    return (
      <div className="studio-result__rich">
        <MusicGenerationNotice value={snapshot.musicGeneration} />
        <MusicTranscriptionNotice value={snapshot.musicTranscription} recordId={recordId} />
        <VoiceConversionNotice value={snapshot.voiceConversion} />
        <AudioSeparationNotice value={snapshot.audioSeparation} submittedParameters={submittedParameters} />
        <FaceSwapNotice value={snapshot.faceSwap} />
        {artifacts.filter((artifact) => !snapshot.musicTranscription && !snapshot.voiceConversion && !snapshot.audioSeparation && artifact.relativePath !== snapshot.musicGeneration?.generatedScore?.relativePath).map((artifact, index) => (
          <ArtifactMediaResult
            key={artifact.relativePath}
            capabilityId={capabilityId}
            artifact={artifact}
            mediaLabel={layeredImageLabel(artifacts, index, t)}
            fallbackLabel={`${snapshot.jobId}:${index + 1}`}
            summaryMessage={index === 0 ? recordMessage : undefined}
          />
        ))}
      </div>
    );
  }
  if (snapshot.kind === 'voice-asset') {
    return (
      <div className="studio-result__rich">
        <p className="studio-result__plain">{t('StudioShell.voiceAssetSuccess')}</p>
        {snapshot.preview ? <ArtifactMediaResult artifact={snapshot.preview} fallbackLabel={snapshot.jobId} /> : null}
        {snapshot.expiresAt ? <p>{t('StudioShell.voiceExpiry', { date: new Date(snapshot.expiresAt).toLocaleString() })}</p> : null}
        <VoiceAssetActions key={snapshot.voiceAssetId} voiceAssetId={snapshot.voiceAssetId} />
      </div>
    );
  }
  return (
    <ul className="studio-voice-list">
      {snapshot.sample.map((voice) => (
        <li key={voice.voiceId}>
          <strong>{voice.voiceId}</strong>
          <span>{voice.creationSource} / {voice.status}</span>
        </li>
      ))}
      {snapshot.sample.length === 0 ? <li><span>{t('StudioShell.noVoices')}</span></li> : null}
    </ul>
  );
}

function TextStudioRunError({ message }: { message: string }) {
  const { translate: t } = useAIStudioHost();
  return (
    <div className="studio-result__blocked" role="alert">
      <div className="studio-result__blocked-line">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>{t('StudioShell.generationFailed')}</span>
      </div>
      <p>{t('StudioShell.runStoppedEarly')}</p>
      <p className="studio-result__hint">{t('StudioShell.noResultProduced')}</p>
      <details className="studio-diag">
        <summary>{t('StudioShell.runtimeDetails')}</summary>
        <RuntimeDiagnosticsActions text={message} filenameBase="runtime-call" />
        <pre className="studio-diag__json">{message}</pre>
      </details>
    </div>
  );
}

export function TextStudioResultState({
  registration,
  activeRun,
  admission,
  intentLabel,
  running,
  canRegenerate,
  canRestoreInputs,
  regenerateHint,
  cancelRequested,
  streamingText,
  verboseConsole,
  composer,
  onCopy,
  onDownload,
  onRegenerate,
  onCancel,
  onUseAsDraft,
  onOpenIntentConfig,
}: {
  registration: StudioCapabilityRegistration;
  activeRun: TextStudioActiveRun;
  admission: ReturnType<typeof statusForCapability>;
  intentLabel: string;
  running: boolean;
  canRegenerate: boolean;
  canRestoreInputs: boolean;
  regenerateHint?: string;
  cancelRequested: boolean;
  streamingText: string | null;
  verboseConsole: boolean;
  composer: ReactNode;
  onCopy: () => void;
  onDownload: () => void;
  onRegenerate: () => void;
  onCancel?: () => void;
  onUseAsDraft: (record: StudioRunHistoryRecord) => void;
  onOpenIntentConfig?: () => void;
}) {
  const { translate: t } = useAIStudioHost();
  const capability = registration.descriptor;
  const parameterOwnedInput = Boolean(registration.parameters.recordedInput);
  const hasRecordedInput = Boolean(activeRun.prompt) && (parameterOwnedInput || registration.profile.inputKind !== 'none');
  const resultScroll = useRef<HTMLDivElement>(null);
  const draftDisclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (resultScroll.current) resultScroll.current.scrollTop = 0;
  }, [activeRun.id]);
  useEffect(() => {
    if (!running) return;
    if (draftDisclosure.current?.open) {
      draftDisclosure.current.open = false;
      resultScroll.current?.focus({ preventScroll: true });
    }
  }, [running]);
  return (
    <section className="studio-thread" aria-label={t('StudioShell.resultAriaLabel', { capability: t(capability.labelKey) })}>
      <div ref={resultScroll} className="studio-thread__scroll" tabIndex={-1}>
        <article className="studio-turn studio-turn--assistant">
          <div className="studio-turn__label">
            <FileText size={14} aria-hidden="true" />
            <span>{t(capability.id === 'music.transcribe' ? 'Transcription.result' : capability.id === 'audio.voice.convert' ? 'VoiceConvert.result' : capability.id === 'audio.separate' ? 'AudioSeparate.result' : 'StudioShell.generationLabel')}</span>
          </div>
          {activeRun.error ? (
            <TextStudioRunError message={activeRun.error} />
          ) : activeRun.result || running ? (
            <>
              <StudioResult
                result={activeRun.result}
                running={running}
                canRegenerate={canRegenerate}
                cancelRequested={cancelRequested}
                registration={registration}
                admission={admission}
                createdAt={activeRun.createdAt}
                intentLabel={intentLabel}
                streamingText={streamingText}
                jobId={activeRun.jobId}
                jobStatus={activeRun.jobStatus}
                jobProgress={activeRun.jobProgress}
                verboseConsole={verboseConsole}
                onCopy={onCopy}
                onDownload={onDownload}
                onRegenerate={onRegenerate}
                onCancel={onCancel}
                onOpenIntentConfig={onOpenIntentConfig}
              />
            </>
          ) : activeRun.record ? (
            <TextStudioHistoryRecordResult registration={registration} record={activeRun.record} canRegenerate={canRegenerate} canRestoreInputs={canRestoreInputs} onRegenerate={onRegenerate} onUseAsDraft={onUseAsDraft} />
          ) : null}
          {regenerateHint ? <p className="studio-result__hint" role="status">{regenerateHint}</p> : null}
        </article>
        {activeRun.record ? (
          <div className="studio-turn"><TextStudioRequestSettings record={activeRun.record} /></div>
        ) : null}
        {hasRecordedInput ? (
          <details key={activeRun.id} className="studio-review-disclosure">
            <summary>
              <MessageSquare size={15} aria-hidden="true" />
              <span>{t('StudioShell.recordedInput')}</span>
            </summary>
            <div className="studio-review-disclosure__body">
              {parameterOwnedInput ? <pre className="studio-diag__json">{activeRun.prompt}</pre> : (
                <>
                  <p className="studio-review-disclosure__prompt">{activeRun.prompt}</p>
                  <TextStudioPromptSettings activeRun={activeRun} />
                </>
              )}
              {activeRun.record?.inputTruncated ? <p className="studio-result__hint">{t('StudioShell.historyInputTruncated')}</p> : null}
            </div>
          </details>
        ) : null}
        <details ref={draftDisclosure} className="studio-review-disclosure">
          <summary>
            <SquarePen size={15} aria-hidden="true" />
            <span>{t('StudioShell.editNextRun')}</span>
          </summary>
          <div className="studio-review-disclosure__body">{composer}</div>
        </details>
      </div>
    </section>
  );
}

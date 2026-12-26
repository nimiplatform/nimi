import { Button, ConfirmDialog, IconButton, InlineAlert, LoadingSkeleton, NimiTabs, StatusBadge, Tooltip } from '@nimiplatform/kit/ui';
import { isNimiRuntimeLocalEnvironmentDependencyJobActiveState, isNimiRuntimeLocalEnvironmentDependencyReadyState } from '@nimiplatform/sdk/runtime';
import { AppPackageJobPhase, AppPackageSourceClass } from '@nimiplatform/sdk/runtime/wire-types';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DesktopRecessedWell, DesktopStageContent, DesktopUnifiedStageLayout } from '../../components/desktop-unified-stage-shell.js';
import { useHomeDestination } from '../../app-shell/providers/app-store.js';

import { useDesktopRendererCommands } from '../../renderer/binding-context.js';
import { formatBytes } from '../../components/download-format.js';
import { AppArtworkIcon } from '../apps/apps-card-visuals.js';
import { appIconUrlsForEntries } from '../apps/apps-entry-groups.js';
import { appPackageFailureReason, hasPackageTransferProgress } from '../apps/apps-card-fields.js';
import { useAppsDownloads } from '../apps/apps-downloads-context.js';
import { packageJobKey } from '../apps/apps-downloads-observer.js';
import { appDownloadPhase } from '../apps/apps-downloads-view.js';
import { useAppsOverview } from '../apps/use-apps-overview.js';
import { useGlobalDownloads } from './global-downloads-context.js';
import { appJobLane, DownloadTaskRow, downloadModelName, environmentLane, environmentStage, groupTransferAttempts, interruptionReasonKey, setupTaskStatusTone, transferLane, transferStage, type DownloadStage, type DownloadsLane } from './global-downloads-presentation.js';
import { displayRuntimeConfigCapabilityLabel } from './runtime-config-capability-labels.js';
import { componentPresentation } from './runtime-environment-presentation.js';
import { useRuntimeConfigLocalEnvironmentClient } from './runtime-config-local-environment-sdk-service.js';
import { useRuntimeSetupTaskStore, useRuntimeSetupTasks } from './runtime-setup-task-store.js';
import { createDownloadHistoryStore, useDownloadHistory, type DownloadHistoryRecord } from './download-history-store.js';
import { appHistoryRecord, environmentHistoryRecord, projectDownloadLane, transferHistoryRecord } from './download-history-projection.js';
import { ModelTransferRecoveryActions } from './model-transfer-recovery-actions.js';
import { useCapabilityInventory } from './runtime-capability-inventory.js';
import { useRuntimeModelLibrary } from './use-runtime-model-library.js';
import { DownloadSetupModels } from './download-setup-models.js';
import { toDesktopUserFacingError } from '../../ui/feedback/user-facing-error.js';

const AppDownloadsDetail = lazy(async () => ({ default: (await import('../apps/apps-package-management.js')).AppPackageDownloads }));

function appJobStage(phase: string): DownloadStage {
  switch (phase) {
    case 'queued': return 'queued';
    case 'downloading': return 'downloading';
    case 'paused': return 'paused';
    case 'verifying': return 'verifying';
    case 'completed': return 'done';
    case 'cleanupPending': return 'cleanupPending';
    case 'failed': return 'interrupted';
    case 'canceled': return 'cancelled';
    default: return 'installing';
  }
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.global-downloads
export function GlobalDownloadsView() {
  const { t } = useTranslation();
  const downloads = useGlobalDownloads();
  const apps = useAppsDownloads();
  const local = useRuntimeConfigLocalEnvironmentClient();
  const appInventory = useAppsOverview();
  const appIconUrls = appIconUrlsForEntries(appInventory.data?.status === 'loaded' ? appInventory.data.entries : []);
  const appEntries = new Map(
    appInventory.data?.status === 'loaded'
      ? appInventory.data.entries.map((entry) => [entry.identity.appId, entry])
      : [],
  );
  const commands = useDesktopRendererCommands();

  const store = useRuntimeSetupTaskStore();
  const snapshot = useRuntimeSetupTasks(store);
  const historyScope = downloads?.rootActivationId ?? '';
  const historyStore = useMemo(() => createDownloadHistoryStore(historyScope), [historyScope]);
  const history = useDownloadHistory(historyStore);
  const [pendingClear, setPendingClear] = useState<{ scope: string; count: number; records: readonly DownloadHistoryRecord[] } | null>(null);
  const destination = useHomeDestination();
  const [appDetails, setAppDetails] = useState(false);
  const modelDownloadsVisible = destination.id === 'downloads' && !appDetails;
  const inventory = useCapabilityInventory({ enabled: modelDownloadsVisible, includePreparation: false });
  const modelLibrary = useRuntimeModelLibrary(modelDownloadsVisible);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Cancelling a transfer with received bytes discards them; confirm that first.
  const [pendingCancel, setPendingCancel] = useState<{ readonly name: string; readonly bytes: number; readonly cancel: () => Promise<unknown> } | null>(null);
  const requestCancel = (name: string, bytes: number, cancel: () => Promise<unknown>) => {
    if (bytes > 0) setPendingCancel({ name, bytes, cancel });
    else void action(cancel);
  };
  const [lane, setLane] = useState<DownloadsLane>('active');
  const handledSelection = useRef(0);
  const [focusedTransferId, setFocusedTransferId] = useState('');
  const refreshDownloads = downloads?.refresh;
  useEffect(() => { void refreshDownloads?.(); }, [refreshDownloads]);
  useEffect(() => {
    const selection = downloads?.selectedTransfer;
    if (!selection || downloads.loading || handledSelection.current === selection.revision) return;
    handledSelection.current = selection.revision;
    const target = downloads.transfers.find((item) => item.installSessionId === selection.id);
    if (!target) { setError(t('runtimeConfig.downloads.relatedTransferUnavailable')); return; }
    setError('');
    setLane(transferLane(target.state));
    setAppDetails(false);
    setFocusedTransferId(target.installSessionId);
  }, [downloads?.selectedTransfer, downloads?.transfers, downloads?.loading, t]);
  useEffect(() => {
    if (!focusedTransferId || appDetails) return;
    const row = document.getElementById(`download-model:${focusedTransferId}`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'center' });
  }, [focusedTransferId, lane, appDetails, downloads?.selectedTransfer]);
  useEffect(() => {
    if (apps?.view !== 'downloads') return;
    if (apps.selectedJobId) setAppDetails(true);
    apps.showLibrary();
  }, [apps?.view, apps?.selectedJobId, apps?.showLibrary]);
  const action = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await downloads?.refresh();
    } catch (caught) {
      setError(toDesktopUserFacingError(caught, t('BridgeErrors.generic'), t, { allowLocalizedErrorMessage: true }).message);
    } finally {
      setBusy(false);
    }
  };
  const lanes: DownloadsLane[] = ['active', 'attention', 'history'];
  const projections = Object.fromEntries(lanes.map(value => [value, projectDownloadLane({
    lane: value, tasks: snapshot.tasks, transfers: downloads?.transfers ?? [],
    environments: downloads?.environments ?? [], appJobs: apps?.jobs ?? [], removed: history.entries,
  })])) as Record<DownloadsLane, ReturnType<typeof projectDownloadLane>>;
  const { setupGroups, transferGroups, environments, appGroups } = projections[lane];
  const counts = Object.fromEntries(lanes.map(value => [value, projections[value].count]));
  const removeHistory = (records: readonly DownloadHistoryRecord[]) => {
    setError('');
    try {
      // Revalidate the displayed revisions so a resumed task is never cleared.
      const current = new Map(projections.history.records.map(record => [record.key, record.revision]));
      historyStore.remove(records.filter(record => current.get(record.key) === record.revision));
      return true;
    } catch {
      setError(t('runtimeConfig.downloads.historySaveFailed'));
      return false;
    }
  };
  const removeLabel = t('runtimeConfig.downloads.removeRecord');
  const removeButton = (records: readonly DownloadHistoryRecord[]) => lane === 'history' ? (
    <Tooltip content={removeLabel} placement="top">
      <IconButton
        size="sm"
        tone="ghost"
        icon={<Trash2 size={14} aria-hidden="true" />}
        aria-label={removeLabel}
        disabled={busy || !historyScope}
        onClick={() => removeHistory(records)}
      />
    </Tooltip>
  ) : null;
  const transferRow = (item: NonNullable<typeof downloads>['transfers'][number], attempts = 1, embedded = false, records = [transferHistoryRecord(item)]) => {
    const stage = transferStage(item);
    const catalog = modelLibrary.data?.catalog ?? [];
    const title = downloadModelName(item.modelAssetId, catalog)
      ?? downloadModelName(item.sourceLabel, catalog)
      ?? (item.sourceLabel || item.modelAssetId || item.installSessionId);
    return (
      <DownloadTaskRow
        key={item.installSessionId}
        testId={`download-model:${item.installSessionId}`}
        title={title}
        kind="model"
        lane={transferLane(item.state)}
        stage={stage}
        bytes={item.bytesReceived + item.bytesReused}
        total={item.bytesTotal}
        speedBytesPerSec={item.speedBytesPerSec}
        etaSeconds={item.etaSeconds}
        at={item.updatedAt}
        attempts={attempts}
        embedded={embedded}
        headerAction={!embedded ? removeButton(records) : null}
        reason={stage === 'interrupted' ? t(interruptionReasonKey(`${item.message ?? ''} ${item.reasonCode ?? ''}`)) : undefined}
        technical={[item.sourceLabel, item.modelAssetId, item.message, item.reasonCode, item.relatedInstallSessionId ? `related=${item.relatedInstallSessionId}` : ''].filter(Boolean).join(' · ')}
      >
        {item.state === 'completed' && item.disposition ? <p className="text-xs text-[var(--nimi-text-secondary)]">
          {t(item.disposition === 'reused' ? 'runtimeConfig.localModelCenter.reusedExisting' : 'runtimeConfig.localModelCenter.createdNew')}
        </p> : null}
        {item.bytesReused > 0 ? <p className="text-xs text-[var(--nimi-text-secondary)]">
          {t('runtimeConfig.localModelCenter.reusedBytes', { size: formatBytes(item.bytesReused) })}
        </p> : null}
        <div className="flex flex-wrap gap-2">
          {item.availableActions.includes('pause') ? (
            <Button
              size="sm"
              tone="secondary"
              disabled={busy}
              onClick={() => {
                void action(() => local.pauseTransfer(item.installSessionId, { caller: 'core' }));
              }}
            >
              {t('Apps.downloads.pause')}
            </Button>
          ) : null}
          {item.availableActions.includes('resume') ? (
            <Button
              size="sm"
              tone={item.state === 'paused' ? 'primary' : 'secondary'}
              disabled={busy}
              onClick={() => {
                void action(() => local.resumeTransfer(item.installSessionId, { caller: 'core' }));
              }}
            >
              {t('Apps.downloads.resume')}
            </Button>
          ) : null}
          {item.availableActions.includes('cancel') ? (
            <Button
              size="sm"
              tone="ghost"
              disabled={busy}
              onClick={() => {
                const cancel = () => local.cancelTransfer(item.installSessionId, { caller: 'core' });
                if (item.cleanupPending) void action(cancel);
                else requestCancel(item.sourceLabel || item.modelAssetId || item.installSessionId, item.bytesReceived, cancel);
              }}
            >
              {item.cleanupPending ? t('runtimeConfig.downloads.retryCleanup') : t('Common.cancel')}
            </Button>
          ) : null}
          <ModelTransferRecoveryActions event={item} disabled={busy} />
        </div>
      </DownloadTaskRow>
    );
  };
  const transferGroup = (group: ReturnType<typeof groupTransferAttempts>[number]) => (
    group.attempts.length > 1 ? (
      <DesktopRecessedWell key={`group:${group.latest.installSessionId}`} padding="none" className="px-4">
        {transferRow(group.latest, group.attempts.length, true, group.attempts.map(transferHistoryRecord))}
        <details className="border-t border-[var(--nimi-border-subtle)] py-2.5 pl-12 text-xs text-[var(--nimi-text-secondary)]">
          <summary className="cursor-pointer">{t('runtimeConfig.downloads.showAttempts', { count: group.attempts.length - 1 })}</summary>
          <ul className="mt-1 space-y-1">
            {group.attempts.slice(1).map((attempt) => (
              <li key={attempt.installSessionId} className="flex flex-wrap justify-between gap-2 tabular-nums">
                <span>{new Date(attempt.updatedAt).toLocaleString()}</span>
                <span>{t(`runtimeConfig.downloads.stage.${transferStage(attempt)}`)} · {attempt.bytesReceived > 0 ? `${Math.round((attempt.bytesReceived / Math.max(1, attempt.bytesTotal ?? attempt.bytesReceived)) * 100)}%` : '0%'}</span>
              </li>
            ))}
          </ul>
        </details>
      </DesktopRecessedWell>
    ) : (
      transferRow(group.latest)
    )
  );
  const environmentRow = (item: (typeof environments)[number], embedded = false) => {
    const stage = environmentStage(item);
    const component = componentPresentation(
      { dependencyFamily: item.dependencyFamily, dependencyId: item.dependencyId, state: item.state },
      t,
    );
    return (
      <DownloadTaskRow
        key={item.jobId}
        testId={`download-environment:${item.jobId}`}
        title={component.name}
        kind="environment"
        lane={environmentLane(item)}
        stage={stage}
        bytes={item.bytesReceived}
        total={item.bytesTotal}
        at={item.updatedAt}
        embedded={embedded}
        headerAction={!embedded ? removeButton([environmentHistoryRecord(item)]) : null}
        reason={stage === 'interrupted' ? t(interruptionReasonKey(`${item.failureDetail ?? ''} ${item.reasonCode ?? ''}`)) : undefined}
        technical={[item.dependencyFamily, item.dependencyId, item.failureDetail, item.reasonCode].filter(Boolean).join(' · ')}
      >
        <div className="flex gap-2">
          {isNimiRuntimeLocalEnvironmentDependencyJobActiveState(item.state) ? (
            <Button
              size="sm"
              tone="ghost"
              disabled={busy}
              onClick={() => {
                requestCancel(item.dependencyFamily, item.bytesReceived, () =>
                  local.cancelEnvironmentDependencyJob({ jobId: item.jobId }, { caller: 'core' }),
                );
              }}
            >
              {t('Common.cancel')}
            </Button>
          ) : null}
          {item.retryable && !isNimiRuntimeLocalEnvironmentDependencyReadyState(item.state) ? (
            <Button
              size="sm"
              tone="secondary"
              disabled={busy}
              onClick={() => {
                void action(() =>
                  local.retryEnvironmentDependencyJob(
                    { jobId: item.jobId, confirmed: true },
                    { caller: 'core' },
                  ),
                );
              }}
            >
              {t('Common.retry')}
            </Button>
          ) : null}
        </div>
      </DownloadTaskRow>
    );
  };
  const renderSetupGroup = ({ id, tasks, taskTransfers, taskEnvironments, updatedAt, records }: (typeof setupGroups)[number]) => (
    <DesktopRecessedWell as="section" key={id} padding="md">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[length:var(--nimi-type-caption-size)] font-medium uppercase tracking-wide text-[var(--nimi-text-muted)]">
            {t('runtimeConfig.downloads.setupGroup')}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="font-semibold text-[var(--nimi-text-primary)]">
              {tasks[0]?.draft?.profileTitle ??
                displayRuntimeConfigCapabilityLabel(tasks[0]!.capabilityContract, t)}
            </h2>
            {[...new Set(tasks.map((task) => task.status))].map((status) => (
              <StatusBadge key={status} tone={setupTaskStatusTone(status)}>
                {t(`runtimeConfig.setupTask.status.${status}`)}
              </StatusBadge>
            ))}
          </div>
          <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
            {t(lane === 'history' ? 'runtimeConfig.downloads.setupUpdatedAt' : 'runtimeConfig.downloads.setupCreatedAt', { at: new Date(lane === 'history' ? updatedAt : tasks[0]!.createdAt).toLocaleString() })}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <Button
          size="sm"
          tone="secondary"
          className="shrink-0"
          onClick={() => {
            commands.runtimeConfigNavigation.openSetupTask(tasks[0]!.taskId);

          }}
        >
          {t('runtimeConfig.downloads.openSetup')}
        </Button>
        {removeButton(records)}
        </div>
      </div>
      {tasks.map((task) => <DownloadSetupModels
        key={task.taskId}
        task={task}
        showCapability={tasks.length > 1}
        loadouts={inventory.data?.aggregate.loadouts ?? []}
        assets={modelLibrary.data?.assets ?? []}
        catalog={modelLibrary.data?.catalog ?? []}
        loading={inventory.isPending || modelLibrary.isPending}
        unavailable={inventory.isError || modelLibrary.isError}
      />)}
      {taskTransfers.length + taskEnvironments.length > 0 ? (
        <div className="mt-2 border-t border-[var(--nimi-border-subtle)]">
          {taskTransfers.map((item) => transferRow(item, 1, true))}
          {taskEnvironments.map((item) => environmentRow(item, true))}
        </div>
      ) : null}
    </DesktopRecessedWell>
  );
  const setupsWithoutDownloads = setupGroups.filter((group) => !group.taskTransfers.length && !group.taskEnvironments.length);
  const loading = downloads?.loading || apps?.status === 'loading';
  const empty = !loading &&
    !downloads?.errors.length &&
    !apps?.error &&
    projections[lane].count === 0;
  const pageHeader = (
    <div className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="desktop-module-title truncate">
            {t('runtimeConfig.downloads.title')}
          </h1>
          {loading ? <p role="status" className="mt-0.5 text-xs text-[var(--nimi-text-muted)]">{t('Common.loading')}</p> : null}
        </div>
        <Button
          tone="ghost"
          size="sm"
          leadingIcon={<RefreshCw size={14} />}
          onClick={() => {
            void downloads?.refresh();
            void inventory.refetch();
            void modelLibrary.refetch();
          }}
        >
          {t('Common.refresh')}
        </Button>
      </header>
      {!appDetails ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-[var(--nimi-border-subtle)]">
          <NimiTabs
            ariaLabel={t('runtimeConfig.downloads.title')}
            className="border-b-0"
            value={lane}
            onValueChange={(value) => setLane(value as DownloadsLane)}
            items={lanes.map((value) => ({
              value,
              label:
                t(`runtimeConfig.product.downloadLane.${value}`) +
                (counts[value] ? ' (' + counts[value] + ')' : ''),
            }))}
          />
          {lane === 'history' ? (
            <Button
              size="sm"
              tone="ghost"
              leadingIcon={<Trash2 size={14} />}
              disabled={busy || loading || !historyScope || counts.history === 0 || !!downloads?.errors.length || !!apps?.error || history.readFailed}
              onClick={() => { setError(''); setPendingClear({ scope: historyScope, count: counts.history!, records: projections.history.records }); }}
            >
              {t('runtimeConfig.downloads.clearHistory')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  return (
    <DesktopUnifiedStageLayout data-testid="panel:downloads">
      <ConfirmDialog
        open={pendingClear !== null}
        title={t('runtimeConfig.downloads.clearHistoryTitle', { count: pendingClear?.count ?? 0 })}
        message={t('runtimeConfig.downloads.clearHistoryMessage') + (error ? `\n${error}` : '')}
        confirmLabel={t('runtimeConfig.downloads.clearHistory')}
        cancelLabel={t('Common.cancel')}
        onClose={() => setPendingClear(null)}
        onConfirm={() => {
          if (!pendingClear) return;
          if (pendingClear.scope !== historyScope) {
            setError(t('runtimeConfig.downloads.historySaveFailed'));
            setPendingClear(null);
          } else if (removeHistory(pendingClear.records)) setPendingClear(null);
        }}
      />
      <ConfirmDialog
        open={pendingCancel !== null}
        title={t('runtimeConfig.downloads.cancelTitle')}
        message={pendingCancel ? t('runtimeConfig.downloads.cancelMessage', { name: pendingCancel.name, size: formatBytes(pendingCancel.bytes) }) : ''}
        confirmLabel={t('runtimeConfig.downloads.confirmCancel')}
        cancelLabel={t('runtimeConfig.downloads.keepTask')}
        confirmTone="danger"
        loading={busy}
        onClose={() => setPendingCancel(null)}
        onConfirm={() => {
          const pending = pendingCancel;
          if (!pending) return;
          void action(pending.cancel).finally(() => setPendingCancel(null));
        }}
      />
      <DesktopStageContent
        key={appDetails ? 'app-details' : lane}
        header={pageHeader}
        disableScroll={appDetails}
        fillHeight={empty && !appDetails}
        contentClassName="space-y-3"
      >
        {history.readFailed ? <InlineAlert tone="warning">{t('runtimeConfig.downloads.historyReadFailed')}</InlineAlert> : null}
        {appDetails ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <Button tone="ghost" size="sm" className="-ml-2 self-start" onClick={() => setAppDetails(false)}>
              {t('runtimeConfig.downloads.back')}
            </Button>
            <Suspense fallback={<LoadingSkeleton className="h-32" />}>
              <AppDownloadsDetail />
            </Suspense>
          </div>
        ) : empty ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
            <DesktopRecessedWell padding="lg" className="flex flex-col items-center justify-center gap-3 py-8 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]">
                <Download size={18} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
                  {t(`runtimeConfig.product.downloadEmpty.${lane}`)}
                </h2>
                {lane !== 'history' ? <p className="mx-auto max-w-sm text-xs leading-relaxed text-[var(--nimi-text-muted)]">
                  {t('runtimeConfig.product.downloadEmptyHelp')}
                </p> : null}
              </div>
              {lane === 'active' && counts.attention ? (
                <Button size="sm" tone="secondary" onClick={() => setLane('attention')}>
                  {t('runtimeConfig.product.viewInterrupted', { count: counts.attention })}
                </Button>
              ) : null}
            </DesktopRecessedWell>
          </div>
        ) : (
          <>
            {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
            {downloads?.errors.length || apps?.error ? (
              <InlineAlert tone="warning">
                {t('runtimeConfig.downloads.readFailed')}
                <details>
                  <summary>{t('runtimeConfig.profiles.technicalDetails')}</summary>
                  {[...(downloads?.errors ?? []), apps?.error].filter(Boolean).join(' · ')}
                </details>
              </InlineAlert>
            ) : null}
            {setupGroups.filter(group => group.taskTransfers.length || group.taskEnvironments.length).map(renderSetupGroup)}
            {transferGroups.map(transferGroup)}
            {environments.map(item => environmentRow(item))}
            {appGroups.map(({ job, attempts, jobs }) => {
              const entry = appEntries.get(job.appId);
              const stage = appJobStage(appDownloadPhase(job));
              const lane = appJobLane(job.phase);
              const showBytes = lane !== 'active' || hasPackageTransferProgress(job);
              const failure = appPackageFailureReason(job);
              const displayName = job.displayName || entry?.identity.displayName || job.appId;
              return (
                <DownloadTaskRow
                  key={packageJobKey(job)}
                  testId={`download-app:${packageJobKey(job)}`}
                  title={displayName}
                  kind="app"
                  lane={lane}
                  stage={stage}
                  bytes={showBytes ? Number(job.bytesCompleted) : 0}
                  total={showBytes ? Number(job.bytesTotal) : undefined}
                  attempts={attempts}
                  headerAction={removeButton(jobs.map(appHistoryRecord))}
                  at={job.updatedAt ? new Date(Number(job.updatedAt.seconds) * 1000).toISOString() : undefined}
                  reason={stage === 'cleanupPending' ? t('Apps.downloads.cleanupPending', { app: displayName })
                    : stage === 'interrupted' ? t(interruptionReasonKey(failure ?? '')) : undefined}
                  technical={failure ?? undefined}
                  leading={<AppArtworkIcon appId={job.appId} displayName={displayName} iconUrl={appIconUrls.get(job.appId)} size="md" className="mt-0.5" />}
                >
                  <div className="flex flex-wrap gap-2">
                    {job.sourceClass === AppPackageSourceClass.VERIFIED &&
                    [AppPackageJobPhase.QUEUED, AppPackageJobPhase.DOWNLOADING].includes(job.phase) ? (
                      <Button
                        size="sm"
                        tone="secondary"
                        disabled={busy}
                        onClick={() => {
                          void action(async () => {
                            const results = await apps!.observer.control('pause', [job]);
                            if (results[0]?.error) throw Error(results[0].error);
                          });
                        }}
                      >
                        {t('Apps.downloads.pause')}
                      </Button>
                    ) : null}
                    {job.phase === AppPackageJobPhase.PAUSED ? (
                      <Button
                        size="sm"
                        tone="primary"
                        disabled={busy}
                        onClick={() => {
                          void action(async () => {
                            const results = await apps!.observer.control('resume', [job]);
                            if (results[0]?.error) throw Error(results[0].error);
                          });
                        }}
                      >
                        {t('Apps.downloads.resume')}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      tone="ghost"
                      onClick={() => {
                        apps?.selectJob(packageJobKey(job));
                        setAppDetails(true);
                      }}
                    >
                      {t('runtimeConfig.downloads.appDetails')}
                    </Button>
                  </div>
                </DownloadTaskRow>
              );
            })}
            {setupsWithoutDownloads.length ? (
              <details className="border-t border-[var(--nimi-border-subtle)] pt-4">
                <summary className="cursor-pointer text-sm font-medium text-[var(--nimi-text-secondary)]">
                  {t('runtimeConfig.downloads.preparationTasks', { count: setupsWithoutDownloads.length })}
                </summary>
                <div className="mt-3 space-y-3">{setupsWithoutDownloads.map(renderSetupGroup)}</div>
              </details>
            ) : null}
            {loading ? <LoadingSkeleton lines={4} label={t('Common.loading')} /> : null}
          </>
        )}
      </DesktopStageContent>
    </DesktopUnifiedStageLayout>
  );
}

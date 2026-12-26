import { SupportAppHostCacheCard } from '../support/support-storage-tools.js';
import { useProductUpdate } from '../home/product-update-context.js';
import { useCallback, useEffect, useState } from 'react';
import { Button as KitButton, ConfirmDialog, InlineAlert } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  DesktopRendererCheckSyncProjection,
  DesktopRendererStorageDirs,
} from '../../renderer/settings-port.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import {
  Button,
  Card,
  FormFeedback,
  InfoRow,
  PageShell,
  Section,
} from './settings-layout-components.js';
import { TrashIcon } from './settings-assets.js';
import type { InlineFeedbackState } from '../../ui/feedback/inline-feedback';
import { toDesktopErrorFeedback } from '../../ui/feedback/user-facing-error.js';
import { isExecutableCheckSyncNextAction } from '../../../shared/check-sync-next-action.js';
import { useCheckSyncPolling } from './check-sync-polling.js';

type StorageSnapshot = {
  localStorageBytes: number;
  estimatedUsageBytes: number;
  estimatedQuotaBytes: number;
};

type CheckSyncResource = NonNullable<DesktopRendererCheckSyncProjection['run']>['owners'][number]['resources'][number];

function checkSyncNote(resource: CheckSyncResource) {
  if (resource.nextAction) return null;
  if (resource.status === 'failed' && resource.reason === 'ENVIRONMENT_JOB_SUPERSEDED') return 'checkSyncSupersededJob';
  if (resource.status === 'unknown') {
    switch (resource.reason) {
      case 'OWNER_MATERIAL_UNRECOGNIZED':
      case 'PYTHON_PROFILE_MANIFEST_MISSING':
        return 'checkSyncUnregisteredFiles';
      case 'PYTHON_PACKAGE_CACHE_PRESERVED_UNCLAIMED':
        return 'checkSyncRetainedCache';
    }
  }
  if (resource.status === 'incompatible' && ['ENGINE_RELEASE_NOT_ADMITTED', 'PYTHON_PROFILE_INPUTS_NOT_CURRENT'].includes(resource.reason)) {
    return 'checkSyncRetainedVersion';
  }
  if (resource.status === 'unavailable') {
    switch (resource.reason) {
      case 'ENVIRONMENT_SELECTION_SUPERSEDED':
        return 'checkSyncSupersededSelection';
      case 'ENVIRONMENT_JOB_NOT_PORTABLE':
        return 'checkSyncFinishedJob';
      case 'PYTHON_PROFILE_ACTIVATION_VERIFICATION_REQUIRED':
        return 'checkSyncVerifyOnUse';
      case 'MEDIA_CODEC_PRIVATE_PREPARATION_REQUIRED':
        return 'checkSyncSharedInstallMaterial';
      case 'UV_TOOL_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED':
      case 'PYTHON_RUNTIME_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED':
      case 'PYTHON_PROFILE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED':
      case 'MEDIA_CODEC_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED':
      case 'MANAGED_IMAGE_PACKAGE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED':
      case 'ACCELERATOR_DEPENDENCY_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED':
        return 'checkSyncVerifiedMaterial';
    }
  }
  return null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) return `${bytes.toFixed(0)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function estimateQueryCacheBytes(queryClient: QueryClient): { bytes: number; incomplete: boolean } {
  const queries = queryClient.getQueryCache().findAll();
  let total = 0;
  let incomplete = false;
  for (const query of queries) {
    try {
      const text = JSON.stringify(query.state.data);
      if (typeof text === 'string') total += text.length * 2;
      else if (query.state.data !== undefined) incomplete = true;
    } catch {
      incomplete = true;
    }
  }
  return { bytes: total, incomplete };
}

export function DataManagementPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const bindings = useDesktopRendererBindings();
  const update = useProductUpdate();
  const [feedback, setFeedback] = useState<InlineFeedbackState | null>(null);
  const [resolvedDataRoot, setResolvedDataRoot] = useState('');
  const [checkSync, setCheckSync] = useState<DesktopRendererCheckSyncProjection | null>(null);
  const [dataRootBusy, setDataRootBusy] = useState(false);
  const [pendingDataRoot, setPendingDataRoot] = useState<string | null>(null);
  const [storage, setStorage] = useState<StorageSnapshot | null>(null);
  const [queryCacheEstimate, setQueryCacheEstimate] = useState<ReturnType<typeof estimateQueryCacheBytes> | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [dirsError, setDirsError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const refreshStorageSnapshot = useCallback(async () => {
    setStorage(null);
    setStorageError(null);
    try {
      const usage = await bindings.app.commands.settings.estimateStorageUsage();
      setStorage(usage);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : 'DESKTOP_STORAGE_ESTIMATE_UNAVAILABLE');
    }
  }, [bindings.app.commands.settings]);

  useEffect(() => {
    void refreshStorageSnapshot();
  }, [refreshStorageSnapshot]);

  const applyStorageDirs = useCallback((dirs: DesktopRendererStorageDirs) => {
    setResolvedDataRoot(dirs.dataRoot);
  }, []);

  const refreshDirs = useCallback(async () => {
    setDirsError(null);
    setResolvedDataRoot('');
    try { applyStorageDirs(await bindings.app.commands.settings.loadStorageDirs()); }
    catch (error) { setDirsError(error instanceof Error ? error.message : String(error)); }
  }, [applyStorageDirs, bindings.app.commands.settings]);
  useEffect(() => { void refreshDirs(); }, [refreshDirs]);

  const refreshCheckSync = useCallback(async () => {
    try {
      const projection = await bindings.app.commands.settings.loadCheckSync();
      setCheckSync(projection); setSyncError(null); return projection;
    } catch (error) { setSyncError(error instanceof Error ? error.message : String(error)); throw error; }
  }, [bindings.app.commands.settings]);

  useEffect(() => {
    void refreshCheckSync().catch(() => undefined);
  }, [refreshCheckSync]);

  useCheckSyncPolling(checkSync?.run?.state === 'running', refreshCheckSync);

  // Choosing a directory only proposes it; the switch stops apps and restarts
  // Nimi, so it runs after the user confirms those consequences.
  const handlePickDataRoot = useCallback(async () => {
    setFeedback(null);
    try {
      const targetRoot = await bindings.app.commands.settings.pickDataRootDirectory();
      if (targetRoot) setPendingDataRoot(targetRoot);
    } catch (error) {
      setFeedback({
        kind: 'error',
        message: t('DataManagement.dataRootReplaceFailed'),
        technicalDetail: error instanceof Error ? error.message : String(error || ''),
      });
    }
  }, [bindings.app.commands.settings, t]);

  const handleReplaceDataRoot = useCallback(async (targetRoot: string) => {
    setPendingDataRoot(null);
    setDataRootBusy(true);
    setFeedback(null);
    try {
      const projection = await bindings.app.commands.settings.replaceDataRoot(targetRoot);
      let refreshError: string | null = null;
      try {
        const storageDirs = await bindings.app.commands.settings.loadStorageDirs();
        applyStorageDirs(storageDirs);
        await refreshCheckSync();
      } catch (error) { refreshError = error instanceof Error ? error.message : String(error); }
      if (projection.auditDiagnostic) {
        setFeedback({ kind: 'warning', message: t('DataManagement.dataRootReplacedAuditUnrecorded'), technicalDetail: projection.auditDiagnostic.reasonCode });
      } else if (projection.error?.startsWith('DATA_ROOT_HANDOFF_INCOMPLETE_AFTER_HOST_STOP:')) {
        setFeedback({ kind: 'warning', message: t('DataManagement.dataRootHandoffIncomplete'), technicalDetail: projection.error });
      } else if (projection.error || refreshError) {
        setFeedback({ kind: projection.activation?.activated ? 'warning' : 'error', message: t(projection.activation?.activated ? 'DataManagement.dataRootReplaced' : 'DataManagement.dataRootReplaceFailed'), technicalDetail: projection.error ?? refreshError ?? undefined });
      } else if (projection.activation?.activated) {
        setFeedback({ kind: 'success', message: t('DataManagement.dataRootReplaced') });
      } else {
        setFeedback({ kind: 'success', message: t('DataManagement.dataRootUnchanged') });
      }
    } catch (error) {
      setFeedback({
        kind: 'error',
        message: t(error instanceof Error && error.message.startsWith('DATA_ROOT_HANDOFF_INCOMPLETE_AFTER_HOST_STOP:')
          ? 'DataManagement.dataRootHandoffIncomplete' : 'DataManagement.dataRootReplaceFailed'),
        technicalDetail: error instanceof Error ? error.message : String(error || ''),
      });
    } finally {
      setDataRootBusy(false);
    }
  }, [applyStorageDirs, bindings.app.commands.settings, refreshCheckSync, t]);

  const handleCheckSync = useCallback(async () => {
    setDataRootBusy(true);
    setFeedback(null);
    try {
      setCheckSync(await bindings.app.commands.settings.startCheckSync());
    } catch (error) {
      setFeedback(toDesktopErrorFeedback(error, t('DataManagement.checkSyncFailed'), t));
    } finally {
      setDataRootBusy(false);
    }
  }, [bindings.app.commands.settings, t]);

  const handleClearCache = () => {
    queryClient.clear();
    setQueryCacheEstimate(null);
    setFeedback({ kind: 'success', message: t('DataManagement.cacheCleared') });
  };

  return (
    <PageShell title={t('DataManagement.pageTitle')} description={t('DataManagement.pageDescription')}>
      {feedback ? (
        <FormFeedback feedback={feedback} onDismiss={() => setFeedback(null)} className="mb-6" />
      ) : null}
      {/* Storage Usage */}
      <Section title={t('DataManagement.storageUsageTitle')}>
        <Card>
          {!storage ? <div role={storageError ? 'alert' : 'status'} className="space-y-2 text-sm">
            <p>{t(storageError ? 'DataManagement.storageReadFailed' : 'Common.loading')}</p>
            {storageError ? <Button variant="secondary" onClick={() => { void refreshStorageSnapshot(); }}>{t('Common.retry')}</Button> : null}
          </div> : <div className="divide-y divide-[var(--nimi-border-subtle)]">
            <InfoRow label={t('DataManagement.storageMediaFiles')} value={formatBytes(storage.estimatedUsageBytes)} />
            <InfoRow label={t('DataManagement.storageCache')} value={formatBytes(storage.localStorageBytes)} />
          </div>}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--nimi-border-subtle)] pt-3">
            <span className="text-sm text-[var(--nimi-text-secondary)]">{t('DataManagement.storageChats')}</span>
            <KitButton tone="secondary" data-testid="data-management-estimate-query-cache" onClick={() => {
              setQueryCacheEstimate(estimateQueryCacheBytes(queryClient));
            }}>{t('DataManagement.estimateQueryCache')}</KitButton>
          </div>
          {queryCacheEstimate ? (
            <p role="status" className="mt-2 text-sm" data-testid="data-management-query-cache-result">
              {t('DataManagement.queryCacheApproximate', { size: formatBytes(queryCacheEstimate.bytes) })}
              {queryCacheEstimate.incomplete ? ` ${t('DataManagement.queryCacheEstimateIncomplete')}` : null}
            </p>
          ) : null}
          <p className="mt-3 text-xs text-[var(--nimi-text-muted)]">{t('DataManagement.separateStorageScopes')}</p>
        </Card>
      </Section>

      <Section title={t('DataManagement.dataDirTitle')}>
        {dirsError ? (
          <div className="flex flex-col items-start gap-2">
            <InlineAlert tone="danger">{t('DataManagement.dataRootReadFailed')}</InlineAlert>
            <Button variant="secondary" size="sm" onClick={() => { void refreshDirs(); }}>{t('Common.retry')}</Button>
          </div>
        ) : null}
        {syncError ? (
          <div className="flex flex-col items-start gap-2">
            <InlineAlert tone="danger">{t('DataManagement.checkSyncReadFailed')}</InlineAlert>
            <Button variant="secondary" size="sm" onClick={() => { void refreshCheckSync().catch(() => undefined); }}>{t('Common.retry')}</Button>
          </div>
        ) : null}
        <Card>
          <div className="space-y-4">
            <div className="space-y-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
              <p>{t('DataManagement.dataRootLabel')}: <span className="break-all text-[var(--nimi-text-secondary)]">{resolvedDataRoot || '-'}</span></p>
            </div>
            <p className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-status-warning)]">
              {t('DataManagement.dataDirHelp')}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={dataRootBusy}
                onClick={() => { void handlePickDataRoot(); }}
              >
                {t('DataManagement.replaceDataRootButton')}
              </Button>
              <Button
                variant="secondary"
                disabled={dataRootBusy || !resolvedDataRoot}
                onClick={() => { void handleCheckSync(); }}
              >
                {t('DataManagement.checkSyncButton')}
              </Button>
            </div>
            <p className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
              {t('DataManagement.checkSyncHelp')}
            </p>
            {dataRootBusy ? (
              <p role="status" className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">
                {t('DataManagement.replaceDataRootProgress')}
              </p>
            ) : null}
            <ConfirmDialog
              open={pendingDataRoot !== null}
              title={t('DataManagement.replaceDataRootConfirmTitle')}
              message={t('DataManagement.replaceDataRootConfirmBody', { target: pendingDataRoot ?? '', current: resolvedDataRoot || '-' })}
              confirmLabel={t('DataManagement.replaceDataRootConfirm')}
              cancelLabel={t('DataManagement.replaceDataRootCancel')}
              confirmTone="danger"
              onConfirm={() => { if (pendingDataRoot) void handleReplaceDataRoot(pendingDataRoot); }}
              onClose={() => setPendingDataRoot(null)}
            />
            {checkSync?.run ? (
              <div className="space-y-3 border-t border-[var(--nimi-border-subtle)] pt-4" data-testid="data-management-check-sync">
                <p className="text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-secondary)]">
                  {t('DataManagement.checkSyncState', {
                    state: t(`DataManagement.checkSyncRunState.${checkSync.run.state}`, {
                      defaultValue: checkSync.run.state,
                    }),
                  })}
                </p>
                {checkSync.run.owners.map((owner) => {
                  const adoptedCount = owner.resources.filter((resource) => resource.change === 'adopted').length;
                  const rebasedCount = owner.resources.filter((resource) => resource.change === 'rebased').length;
                  const rebuiltCount = owner.resources.filter((resource) => resource.change === 'rebuilt').length;
                  const notes = owner.resources.filter((resource) => checkSyncNote(resource));
                  const highlighted = owner.resources.filter((resource) => !checkSyncNote(resource) && (resource.change || resource.status !== 'available'));
                  const attentionCount = highlighted.filter((resource) => resource.status !== 'available').length;
                  const unchanged = owner.resources.filter((resource) => !resource.change && resource.status === 'available');
                  const collapseUnchanged = unchanged.length > 5;
                  const summaryParts = [
                    t('DataManagement.checkSyncSummaryChecked', { count: owner.resources.length, defaultValue: '{{count}} checked' }),
                    ...(adoptedCount > 0 ? [t('DataManagement.checkSyncSummaryAdopted', { count: adoptedCount, defaultValue: '{{count}} re-registered from disk' })] : []),
                    ...(rebasedCount > 0 ? [t('DataManagement.checkSyncSummaryRebased', { count: rebasedCount, defaultValue: '{{count}} path-updated' })] : []),
                    ...(rebuiltCount > 0 ? [t('DataManagement.checkSyncSummaryRebuilt', { count: rebuiltCount, defaultValue: '{{count}} rebuilt' })] : []),
                    ...(attentionCount > 0 ? [t('DataManagement.checkSyncSummaryAttention', { count: attentionCount, defaultValue: '{{count}} need attention' })] : []),
                    ...(notes.length > 0 ? [t('DataManagement.checkSyncSummaryNotes', { count: notes.length })] : []),
                    ...(unchanged.length > 0 && (highlighted.length > 0 || notes.length > 0 || collapseUnchanged)
                      ? [t('DataManagement.checkSyncSummaryUnchanged', { count: unchanged.length, defaultValue: '{{count}} unchanged' })]
                      : []),
                  ];
                  const renderResource = (resource: CheckSyncResource, index: number) => {
                    const note = checkSyncNote(resource);
                    const label = note ? t(`DataManagement.${note}`) : t(`DataManagement.checkSyncResourceStatus.${resource.status}`);
                    const name = resource.reference ?? resource.locator;
                    return (
                      <div
                        key={`${resource.kind}-${resource.reference ?? resource.locator ?? ""}-${index}`}
                        className="space-y-1"
                        data-check-sync-next-action={resource.nextAction}
                        data-check-sync-change={resource.change}
                      >
                        <p className="text-xs text-[var(--nimi-text-secondary)]">
                          {resource.nextAction === 'run_local_model_offline_conversion'
                            ? t('DataManagement.checkSyncModelOfflineConversion')
                            : resource.change
                              ? `${t(`DataManagement.checkSyncResourceChange.${resource.change}`, { defaultValue: resource.change })}${resource.reference ? ` · ${resource.reference}` : ''}`
                              : [label, name].filter(Boolean).join(' · ')}
                        </p>
                        <details className="text-xs text-[var(--nimi-text-muted)]">
                          <summary className="cursor-pointer">{t('DataManagement.checkSyncTechnicalDetails')}</summary>
                          <p className="mt-1 break-all">
                            {[resource.kind, resource.reference ?? resource.locator, resource.status, resource.change, resource.reason, resource.nextAction]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </details>
                        {resource.nextAction && isExecutableCheckSyncNextAction(resource.nextAction) ? (
                          <Button
                            variant="secondary"
                            disabled={dataRootBusy}
                            onClick={() => { void handleCheckSync(); }}
                          >
                            {t('DataManagement.checkSyncRerun')}
                          </Button>
                        ) : null}
                      </div>
                    );
                  };
                  return (
                    <div key={owner.ownerId} className="space-y-1 border-t border-[var(--nimi-border-subtle)] pt-2">
                      <p className="text-xs font-medium text-[var(--nimi-text-primary)]">
                        {owner.ownerId} · {t(`DataManagement.checkSyncOwnerState.${owner.state}`)}
                      </p>
                      {owner.resources.length > 0 ? (
                        <p className="text-xs text-[var(--nimi-text-muted)]" data-testid={`data-management-check-sync-summary-${owner.ownerId}`}>
                          {summaryParts.join(' · ')}
                        </p>
                      ) : null}
                      {highlighted.map(renderResource)}
                      {notes.length > 0 ? (
                        <details className="text-xs text-[var(--nimi-text-muted)]">
                          <summary className="cursor-pointer">{t('DataManagement.checkSyncShowNotes', { count: notes.length })}</summary>
                          <div className="mt-2 space-y-2">{notes.map(renderResource)}</div>
                        </details>
                      ) : null}
                      {collapseUnchanged ? (
                        <details className="text-xs text-[var(--nimi-text-muted)]">
                          <summary className="cursor-pointer">
                            {t('DataManagement.checkSyncUnchangedToggle', { count: unchanged.length, defaultValue: 'Show {{count}} unchanged items' })}
                          </summary>
                          <div className="mt-2 space-y-2">{unchanged.map(renderResource)}</div>
                        </details>
                      ) : (
                        unchanged.map(renderResource)
                      )}
                    </div>
                  );
                })}
                {checkSync.run.unclaimed.map((entry) => (
                  <p key={entry.locator} className="break-all text-xs text-[var(--nimi-status-warning)]">
                    {entry.locator}: {entry.status} · {entry.reason}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        </Card>
      </Section>

      {/* Clear Cache */}
      <Section title={t('DataManagement.clearCacheTitle')}>
        <Card>
          <p className="text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-secondary)]">{t('DataManagement.clearCacheBody')}</p>
          <Button
            variant="secondary"
            className="mt-4"
            icon={<TrashIcon className="h-4 w-4" />}
            onClick={handleClearCache}
          >
            {t('DataManagement.clearCacheButton')}
          </Button>
        </Card>
      </Section>

      <SupportAppHostCacheCard />
      {update.status?.maintenanceAvailable ? <Section title={t('DataManagement.productVersions')}>
        <Card><Button variant="secondary" disabled={update.busy} onClick={update.openDetails}>{t('ProductUpdate.retention.open')}</Button></Card>
      </Section> : null}

    </PageShell>
  );
}

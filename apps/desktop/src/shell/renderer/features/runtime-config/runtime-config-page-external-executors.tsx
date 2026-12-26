import { Button, ConfirmDialog, EmptyState, InlineAlert, StatusBadge } from '@nimiplatform/kit/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toDesktopUserFacingError } from '../../ui/feedback/user-facing-error.js';
import {
  ExternalExecutorAuthKind,
  ExternalExecutorStatus,
  type DiscoverExternalTargetsResponse,
  type ExternalExecutor,
  type ExternalTarget,
  type SaveExternalTargetRequest,
} from '@nimiplatform/sdk/runtime/wire-types';
import {
  Activity,
  FileJson,
  PencilLine,
  Plus,
  Power,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { homeRuntimeDestination } from '../../app-shell/providers/home-navigation.js';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { RuntimePageHeader, RuntimePageShell } from './runtime-config-page-shell';
import type { RuntimeConfigPanelControllerModel } from './runtime-config-panel-types';

import { ExternalComfyTargetDialog } from './runtime-config-external-comfy-target-dialog';
import { ExternalExecutorFormDialog } from './runtime-config-external-executor-form-dialog';
import { ExternalOllamaTargetsSection } from './runtime-config-external-ollama-targets-section';
import {
  extractExternalDestinationDisplay,
  isComfyExternalAdapter,
  isOllamaExternalAdapter,
  useExternalExecutorSdkService,
  type ExternalExecutorFormValues,
} from './runtime-config-external-executor-sdk-service';
import {
  externalAdapterLabel,
  externalAuthKindLabel,
  externalLocalityLabel,
  externalStatusLabel,
  formatProtoTimestamp,
  formatShortSha256,
} from './runtime-config-external-executor-presentation';

export function ExternalExecutorsPage(props: {
  readonly model: RuntimeConfigPanelControllerModel;
}) {
  const { t } = useTranslation();
  const navigation = useHomeNavigation();
  const destination = useHomeDestination();
  const service = useExternalExecutorSdkService();
  const writesDisabled = props.model.runtimeWritesDisabled;

  const [executors, setExecutors] = useState<ExternalExecutor[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [selectedExecutorId, setSelectedExecutorId] = useState<string>(
    () => destination.runtime?.executorId ?? '',
  );

  // Executor form dialog
  const [executorDialogOpen, setExecutorDialogOpen] = useState(false);
  const [editingExecutor, setEditingExecutor] = useState<ExternalExecutor | null>(null);
  const [executorSaving, setExecutorSaving] = useState(false);
  const [executorSubmitError, setExecutorSubmitError] = useState('');

  // Executor mutations
  const [testingExecutorId, setTestingExecutorId] = useState('');
  const [togglingExecutorId, setTogglingExecutorId] = useState('');
  const [deleteExecutorTarget, setDeleteExecutorTarget] = useState<ExternalExecutor | null>(null);
  const [deletingExecutor, setDeletingExecutor] = useState(false);

  // ComfyUI saved targets
  const [savedTargets, setSavedTargets] = useState<ExternalTarget[]>([]);
  const [targetsLoading, setTargetsLoading] = useState(false);
  const [targetsError, setTargetsError] = useState('');
  const [comfyDialogOpen, setComfyDialogOpen] = useState(false);
  const [editingTarget, setEditingTarget] = useState<ExternalTarget | null>(null);
  const [targetSaving, setTargetSaving] = useState(false);
  const [targetSubmitError, setTargetSubmitError] = useState('');
  const [deleteTargetConfirm, setDeleteTargetConfirm] = useState<ExternalTarget | null>(null);
  const [deletingTarget, setDeletingTarget] = useState(false);

  // Ollama discovered targets
  const [ollamaDiscovery, setOllamaDiscovery] = useState<DiscoverExternalTargetsResponse | null>(null);
  const [ollamaLoading, setOllamaLoading] = useState(false);
  const [ollamaError, setOllamaError] = useState('');

  const listSeqRef = useRef(0);
  const targetSeqRef = useRef(0);

  const selectedExecutor = useMemo(() => {
    if (executors.length === 0) return null;
    const requested = destination.runtime?.executorId || selectedExecutorId;
    return executors.find((item) => item.executorId === requested) ?? executors[0] ?? null;
  }, [destination.runtime?.executorId, executors, selectedExecutorId]);

  const selectExecutor = useCallback((executorId: string) => {
    setSelectedExecutorId(executorId);
    void navigation.replace(homeRuntimeDestination('externalExecutors', executorId ? { executorId } : {}));
  }, [navigation]);

  useEffect(() => {
    const requested = destination.runtime?.executorId;
    if (!listLoading && !listError && requested && selectedExecutor?.executorId !== requested) {
      selectExecutor(selectedExecutor?.executorId ?? '');
    }
  }, [destination.runtime?.executorId, listError, listLoading, selectExecutor, selectedExecutor?.executorId]);

  const loadExecutors = useCallback(async () => {
    const seq = ++listSeqRef.current;
    setListLoading(true);
    setListError('');
    try {
      const items = await service.listExecutors();
      if (seq !== listSeqRef.current) return;
      setExecutors(items);
      setSelectedExecutorId((current) => {
        if (current && items.some((item) => item.executorId === current)) {
          return current;
        }
        return items[0]?.executorId ?? '';
      });
    } catch (error) {
      if (seq !== listSeqRef.current) return;
      setListError(toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.errors.loadFailed'), t).message);
    } finally {
      if (seq === listSeqRef.current) {
        setListLoading(false);
      }
    }
  }, [service, t]);

  useEffect(() => {
    void loadExecutors();
  }, [loadExecutors]);

  const loadComfyTargets = useCallback(async (executorId: string) => {
    const seq = ++targetSeqRef.current;
    setTargetsLoading(true);
    setTargetsError('');
    try {
      const items = await service.listTargets(executorId);
      if (seq !== targetSeqRef.current) return;
      setSavedTargets(items);
    } catch (error) {
      if (seq !== targetSeqRef.current) return;
      setTargetsError(toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.errors.loadTargetsFailed'), t).message);
    } finally {
      if (seq === targetSeqRef.current) {
        setTargetsLoading(false);
      }
    }
  }, [service, t]);

  const runOllamaDiscovery = useCallback(async (executorId: string, forceRefresh: boolean) => {
    const seq = ++targetSeqRef.current;
    setOllamaLoading(true);
    setOllamaError('');
    try {
      const response = await service.discoverTargets(executorId, { forceRefresh });
      if (seq !== targetSeqRef.current) return;
      setOllamaDiscovery(response);
    } catch (error) {
      if (seq !== targetSeqRef.current) return;
      setOllamaError(toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.errors.discoverFailed'), t).message);
    } finally {
      if (seq === targetSeqRef.current) {
        setOllamaLoading(false);
      }
    }
  }, [service, t]);

  useEffect(() => {
    setSavedTargets([]);
    setTargetsError('');
    setOllamaDiscovery(null);
    setOllamaError('');
    if (!selectedExecutor) return;
    if (isComfyExternalAdapter(selectedExecutor.adapterKind)) {
      void loadComfyTargets(selectedExecutor.executorId);
    } else if (
      isOllamaExternalAdapter(selectedExecutor.adapterKind)
      && selectedExecutor.status === ExternalExecutorStatus.ACTIVE
    ) {
      void runOllamaDiscovery(selectedExecutor.executorId, false);
    }
  }, [loadComfyTargets, runOllamaDiscovery, selectedExecutor?.executorId, selectedExecutor?.adapterKind, selectedExecutor?.status]);

  const openCreateExecutor = () => {
    setEditingExecutor(null);
    setExecutorSubmitError('');
    setExecutorDialogOpen(true);
  };

  const openEditExecutor = (executor: ExternalExecutor) => {
    setEditingExecutor(executor);
    setExecutorSubmitError('');
    setExecutorDialogOpen(true);
  };

  const handleExecutorSubmit = async (values: ExternalExecutorFormValues) => {
    setExecutorSaving(true);
    setExecutorSubmitError('');
    try {
      const saved = editingExecutor
        ? await service.updateExecutor(editingExecutor, values)
        : await service.createExecutor(values);
      setExecutors((prev) => {
        const exists = prev.some((item) => item.executorId === saved.executorId);
        return exists
          ? prev.map((item) => (item.executorId === saved.executorId ? saved : item))
          : [...prev, saved];
      });
      selectExecutor(saved.executorId);
      setExecutorDialogOpen(false);
      emitFeedbackToast({
        kind: 'success',
        message: t(
          editingExecutor
            ? 'runtimeConfig.externalExecutors.feedback.updated'
            : 'runtimeConfig.externalExecutors.feedback.registered',
          { name: saved.displayName },
        ),
      });
    } catch (error) {
      setExecutorSubmitError(
        toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.errors.saveFailed'), t).message,
      );
    } finally {
      setExecutorSaving(false);
    }
  };

  const handleTestExecutor = async (executor: ExternalExecutor) => {
    setTestingExecutorId(executor.executorId);
    try {
      const response = await service.testExecutor(executor.executorId);
      const updated = response.executor ?? (response.health ? { ...executor, lastHealth: response.health } : executor);
      setExecutors((prev) => prev.map((item) => (item.executorId === updated.executorId ? updated : item)));
      const ok = response.health?.ok === true;
      emitFeedbackToast({
        kind: ok ? 'success' : 'warning',
        message: ok
          ? t('runtimeConfig.externalExecutors.feedback.testPassed', {
              name: updated.displayName,
              version: response.health?.serverVersion || '-',
            })
          : t('runtimeConfig.externalExecutors.feedback.testFailed', {
              name: updated.displayName,
              detail: response.health?.detail
                ? toDesktopUserFacingError(response.health.detail, t('runtimeConfig.externalExecutors.health.unreachable'), t).message
                : t('runtimeConfig.externalExecutors.health.unreachable'),
            }),
      });
    } catch (error) {
      emitFeedbackToast({
        kind: 'error',
        message: toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.errors.testFailed'), t).message,
      });
    } finally {
      setTestingExecutorId('');
    }
  };

  const handleToggleExecutorStatus = async (executor: ExternalExecutor) => {
    const nextStatus = executor.status === ExternalExecutorStatus.ACTIVE
      ? ExternalExecutorStatus.DISABLED
      : ExternalExecutorStatus.ACTIVE;
    setTogglingExecutorId(executor.executorId);
    try {
      const updated = await service.setExecutorStatus(executor.executorId, nextStatus);
      setExecutors((prev) => prev.map((item) => (item.executorId === updated.executorId ? updated : item)));
      emitFeedbackToast({
        kind: 'success',
        message: t(
          nextStatus === ExternalExecutorStatus.ACTIVE
            ? 'runtimeConfig.externalExecutors.feedback.enabled'
            : 'runtimeConfig.externalExecutors.feedback.disabled',
          { name: updated.displayName },
        ),
      });
    } catch (error) {
      emitFeedbackToast({
        kind: 'error',
        message: toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.errors.statusFailed'), t).message,
      });
    } finally {
      setTogglingExecutorId('');
    }
  };

  const handleConfirmDeleteExecutor = async () => {
    const target = deleteExecutorTarget;
    if (!target || deletingExecutor) return;
    setDeletingExecutor(true);
    try {
      await service.deleteExecutor(target.executorId);
      setExecutors((prev) => prev.filter((item) => item.executorId !== target.executorId));
      setDeleteExecutorTarget(null);
      emitFeedbackToast({
        kind: 'success',
        message: t('runtimeConfig.externalExecutors.feedback.deleted', { name: target.displayName }),
      });
    } catch (error) {
      emitFeedbackToast({
        kind: 'error',
        message: toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.errors.deleteFailed'), t).message,
      });
    } finally {
      setDeletingExecutor(false);
    }
  };

  const openImportComfyTarget = () => {
    setEditingTarget(null);
    setTargetSubmitError('');
    setComfyDialogOpen(true);
  };

  const openEditComfyTarget = (target: ExternalTarget) => {
    setEditingTarget(target);
    setTargetSubmitError('');
    setComfyDialogOpen(true);
  };

  const handleSaveComfyTarget = async (request: SaveExternalTargetRequest) => {
    setTargetSaving(true);
    setTargetSubmitError('');
    try {
      const saved = await service.saveTarget(request);
      setSavedTargets((prev) => {
        const exists = prev.some((item) => item.targetId === saved.targetId);
        return exists
          ? prev.map((item) => (item.targetId === saved.targetId ? saved : item))
          : [...prev, saved];
      });
      setComfyDialogOpen(false);
      emitFeedbackToast({
        kind: 'success',
        message: t(
          editingTarget
            ? 'runtimeConfig.externalExecutors.comfy.feedback.updated'
            : 'runtimeConfig.externalExecutors.comfy.feedback.saved',
          { name: saved.displayName },
        ),
      });
    } catch (error) {
      setTargetSubmitError(
        toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.comfy.errors.saveFailed'), t).message,
      );
    } finally {
      setTargetSaving(false);
    }
  };

  const handleConfirmDeleteTarget = async () => {
    const target = deleteTargetConfirm;
    if (!target || !selectedExecutor || deletingTarget) return;
    setDeletingTarget(true);
    try {
      await service.deleteTarget(selectedExecutor.executorId, target.targetId);
      setSavedTargets((prev) => prev.filter((item) => item.targetId !== target.targetId));
      setDeleteTargetConfirm(null);
      emitFeedbackToast({
        kind: 'success',
        message: t('runtimeConfig.externalExecutors.comfy.feedback.deleted', { name: target.displayName }),
      });
    } catch (error) {
      emitFeedbackToast({
        kind: 'error',
        message: toDesktopUserFacingError(error, t('runtimeConfig.externalExecutors.comfy.errors.deleteFailed'), t).message,
      });
    } finally {
      setDeletingTarget(false);
    }
  };

  return (
    <RuntimePageShell>
      <div className="space-y-4" data-testid="external-executors-page">
        <RuntimePageHeader
          title={t('runtimeConfig.nav.externalExecutors')}
          description={t('runtimeConfig.externalExecutors.pageDescription')}
          actions={(
            <>
              <Button
                tone="secondary"
                size="sm"
                loading={listLoading}
                disabled={listLoading}
                onClick={() => { void loadExecutors(); }}
                data-testid="external-executors-refresh-button"
              >
                <RefreshCw size={14} aria-hidden="true" />
                {t('Common.refresh')}
              </Button>
              <Button
                tone="primary"
                size="sm"
                disabled={writesDisabled}
                onClick={openCreateExecutor}
                data-testid="external-executors-add-button"
              >
                <Plus size={14} aria-hidden="true" />
                {t('runtimeConfig.externalExecutors.registerAction')}
              </Button>
            </>
          )}
        />

        <InlineAlert
          tone="warning"
          icon={<ShieldAlert size={16} aria-hidden="true" />}
          data-testid="external-executors-privacy-notice"
        >
          <p className="font-semibold text-[var(--nimi-text-primary)]">
            {t('runtimeConfig.externalExecutors.privacy.title')}
          </p>
          <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">
            {t('runtimeConfig.externalExecutors.privacy.body')}
          </p>
        </InlineAlert>

        {listError ? (
          <InlineAlert
            tone="danger"
            data-testid="external-executors-list-error"
            action={(
              <Button tone="secondary" size="sm" onClick={() => { void loadExecutors(); }}>
                {t('Common.retry')}
              </Button>
            )}
          >
            <p>{listError}</p>
          </InlineAlert>
        ) : null}

        {!listLoading && executors.length === 0 && !listError ? (
          <EmptyState
            className="rounded-[var(--nimi-radius-md)] border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] shadow-none"
            icon={<Server size={24} aria-hidden="true" />}
            title={t('runtimeConfig.externalExecutors.empty.title')}
            description={t('runtimeConfig.externalExecutors.empty.description')}
            action={(
              <Button
                tone="primary"
                size="sm"
                disabled={writesDisabled}
                onClick={openCreateExecutor}
                data-testid="external-executors-empty-add-button"
              >
                <Plus size={14} aria-hidden="true" />
                {t('runtimeConfig.externalExecutors.registerAction')}
              </Button>
            )}
          />
        ) : null}

        {executors.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <section
              className="space-y-2 lg:col-span-4"
              aria-label={t('runtimeConfig.externalExecutors.listAriaLabel')}
              data-testid="external-executors-list"
            >
              {executors.map((executor) => {
                const active = selectedExecutor?.executorId === executor.executorId;
                const disabled = executor.status === ExternalExecutorStatus.DISABLED;
                const destinationText = extractExternalDestinationDisplay(executor.baseUrl);
                return (
                  <button
                    key={executor.executorId}
                    type="button"
                    onClick={() => selectExecutor(executor.executorId)}
                    aria-current={active ? 'true' : undefined}
                    data-testid={`external-executor-row:${executor.executorId}`}
                    className={`w-full rounded-[var(--nimi-radius-md)] border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] ${
                      active
                        ? 'border-[var(--nimi-action-primary-bg)] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,var(--nimi-surface-panel))]'
                        : 'border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] hover:bg-[var(--nimi-surface-active)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--nimi-text-primary)]">
                        {executor.displayName}
                      </span>
                      <StatusBadge tone={disabled ? 'neutral' : 'success'} shape="dot">
                        {externalStatusLabel(executor.status, t)}
                      </StatusBadge>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <StatusBadge tone="info" shape="soft">
                        {externalAdapterLabel(executor.adapterKind, t)}
                      </StatusBadge>
                      <StatusBadge tone="neutral" shape="outline">
                        {externalLocalityLabel(executor.locality, t)}
                      </StatusBadge>
                    </div>
                    <p className="mt-1.5 truncate font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                      {destinationText}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[length:var(--nimi-type-caption-size)]">
                      <span className="text-[var(--nimi-text-secondary)]">
                        {executor.authKind === ExternalExecutorAuthKind.BEARER_TOKEN
                          ? t(
                              executor.hasCredential
                                ? 'runtimeConfig.externalExecutors.auth.credentialStored'
                                : 'runtimeConfig.externalExecutors.auth.credentialAbsent',
                            )
                          : t('runtimeConfig.externalExecutors.auth.none')}
                      </span>
                      <ExecutorHealthSummaryBadge executor={executor} />
                    </div>
                  </button>
                );
              })}
            </section>

            {selectedExecutor ? (
              <section
                className="space-y-4 lg:col-span-8"
                data-testid="external-executor-detail-panel"
              >
                <DesktopRecessedWell padding="md">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate text-base font-semibold text-[var(--nimi-text-primary)]">
                            {selectedExecutor.displayName}
                          </h2>
                          <StatusBadge
                            tone={selectedExecutor.status === ExternalExecutorStatus.ACTIVE ? 'success' : 'neutral'}
                            shape="dot"
                            data-testid="external-executor-detail-status"
                          >
                            {externalStatusLabel(selectedExecutor.status, t)}
                          </StatusBadge>
                        </div>
                        <p className="mt-1 break-all font-mono text-xs text-[var(--nimi-text-secondary)]">
                          {selectedExecutor.baseUrl}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          tone="secondary"
                          size="sm"
                          loading={testingExecutorId === selectedExecutor.executorId}
                          disabled={testingExecutorId === selectedExecutor.executorId}
                          onClick={() => { void handleTestExecutor(selectedExecutor); }}
                          data-testid="external-executor-test-button"
                        >
                          <Activity size={14} aria-hidden="true" />
                          {t('runtimeConfig.externalExecutors.testAction')}
                        </Button>
                        <Button
                          tone="secondary"
                          size="sm"
                          loading={togglingExecutorId === selectedExecutor.executorId}
                          disabled={writesDisabled || togglingExecutorId === selectedExecutor.executorId}
                          onClick={() => { void handleToggleExecutorStatus(selectedExecutor); }}
                          data-testid="external-executor-toggle-status-button"
                        >
                          <Power size={14} aria-hidden="true" />
                          {t(
                            selectedExecutor.status === ExternalExecutorStatus.ACTIVE
                              ? 'runtimeConfig.externalExecutors.disableAction'
                              : 'runtimeConfig.externalExecutors.enableAction',
                          )}
                        </Button>
                        <Button
                          tone="ghost"
                          size="sm"
                          disabled={writesDisabled}
                          onClick={() => openEditExecutor(selectedExecutor)}
                          data-testid="external-executor-edit-button"
                        >
                          <PencilLine size={14} aria-hidden="true" />
                          {t('runtimeConfig.externalExecutors.editAction')}
                        </Button>
                        <Button
                          tone="danger"
                          size="sm"
                          disabled={writesDisabled}
                          onClick={() => setDeleteExecutorTarget(selectedExecutor)}
                          data-testid="external-executor-delete-button"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          {t('runtimeConfig.externalExecutors.deleteAction')}
                        </Button>
                      </div>
                    </div>

                    <dl className="grid grid-cols-1 gap-2 border-t border-[var(--nimi-border-subtle)] pt-3 text-xs sm:grid-cols-2">
                      <div>
                        <dt className="text-[var(--nimi-text-muted)]">{t('runtimeConfig.externalExecutors.detail.adapterLabel')}</dt>
                        <dd className="mt-0.5 font-medium text-[var(--nimi-text-primary)]">
                          {externalAdapterLabel(selectedExecutor.adapterKind, t)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--nimi-text-muted)]">{t('runtimeConfig.externalExecutors.detail.localityLabel')}</dt>
                        <dd className="mt-0.5 font-medium text-[var(--nimi-text-primary)]">
                          {externalLocalityLabel(selectedExecutor.locality, t)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--nimi-text-muted)]">{t('runtimeConfig.externalExecutors.detail.authLabel')}</dt>
                        <dd className="mt-0.5 flex flex-wrap items-center gap-1.5 font-medium text-[var(--nimi-text-primary)]">
                          <span>{externalAuthKindLabel(selectedExecutor.authKind, t)}</span>
                          {selectedExecutor.authKind === ExternalExecutorAuthKind.BEARER_TOKEN ? (
                            <StatusBadge
                              tone={selectedExecutor.hasCredential ? 'success' : 'warning'}
                              shape="soft"
                            >
                              {t(
                                selectedExecutor.hasCredential
                                  ? 'runtimeConfig.externalExecutors.auth.credentialStored'
                                  : 'runtimeConfig.externalExecutors.auth.credentialAbsent',
                              )}
                            </StatusBadge>
                          ) : null}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[var(--nimi-text-muted)]">{t('runtimeConfig.externalExecutors.detail.generationLabel')}</dt>
                        <dd className="mt-0.5 font-mono text-[var(--nimi-text-primary)]">
                          {selectedExecutor.generation || '1'}
                        </dd>
                      </div>
                    </dl>

                    <InlineAlert tone="neutral" data-testid="external-executor-destination-notice">
                      <p className="text-xs">
                        {t('runtimeConfig.externalExecutors.privacy.destinationReminder', {
                          locality: externalLocalityLabel(selectedExecutor.locality, t),
                          destination: extractExternalDestinationDisplay(selectedExecutor.baseUrl),
                        })}
                      </p>
                    </InlineAlert>

                    {selectedExecutor.lastHealth ? (
                      <div
                        className="border-t border-[var(--nimi-border-subtle)] pt-3 text-xs"
                        data-testid="external-executor-health-card"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <StatusBadge tone={selectedExecutor.lastHealth.ok ? 'success' : 'danger'} shape="dot">
                              {t(
                                selectedExecutor.lastHealth.ok
                                  ? 'runtimeConfig.externalExecutors.health.reachable'
                                  : 'runtimeConfig.externalExecutors.health.unreachable',
                              )}
                            </StatusBadge>
                            {selectedExecutor.lastHealth.serverVersion ? (
                              <span className="font-mono text-[var(--nimi-text-secondary)]">
                                {selectedExecutor.lastHealth.serverVersion}
                              </span>
                            ) : null}
                            {selectedExecutor.lastHealth.latencyMs && Number(selectedExecutor.lastHealth.latencyMs) > 0 ? (
                              <span className="text-[var(--nimi-text-muted)]">
                                {t('runtimeConfig.externalExecutors.health.latency', {
                                  ms: selectedExecutor.lastHealth.latencyMs,
                                })}
                              </span>
                            ) : null}
                          </div>
                          {selectedExecutor.lastHealth.checkedAt ? (
                            <span className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                              {formatProtoTimestamp(selectedExecutor.lastHealth.checkedAt)}
                            </span>
                          ) : null}
                        </div>
                        {selectedExecutor.lastHealth.detail ? (
                          <p className="mt-1.5 text-[var(--nimi-text-secondary)]">
                            {selectedExecutor.lastHealth.detail}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </DesktopRecessedWell>

                {isOllamaExternalAdapter(selectedExecutor.adapterKind) ? (
                  <ExternalOllamaTargetsSection
                    executorDisabled={selectedExecutor.status === ExternalExecutorStatus.DISABLED}
                    targets={ollamaDiscovery?.targets ?? []}
                    warnings={ollamaDiscovery?.warnings ?? []}
                    discoveredAt={ollamaDiscovery?.discoveredAt}
                    loading={ollamaLoading}
                    error={ollamaError}
                    onDiscover={(forceRefresh) => {
                      void runOllamaDiscovery(selectedExecutor.executorId, forceRefresh);
                    }}
                  />
                ) : null}

                {isComfyExternalAdapter(selectedExecutor.adapterKind) ? (
                  <DesktopRecessedWell padding="md">
                    <div className="space-y-3" data-testid="external-comfy-targets-section">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
                            {t('runtimeConfig.externalExecutors.comfy.sectionTitle')}
                          </h3>
                          <p className="mt-0.5 text-xs text-[var(--nimi-text-secondary)]">
                            {t('runtimeConfig.externalExecutors.comfy.sectionDescription')}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            tone="secondary"
                            size="sm"
                            loading={targetsLoading}
                            disabled={targetsLoading}
                            onClick={() => { void loadComfyTargets(selectedExecutor.executorId); }}
                          >
                            <RefreshCw size={14} aria-hidden="true" />
                            {t('Common.refresh')}
                          </Button>
                          <Button
                            tone="primary"
                            size="sm"
                            disabled={writesDisabled}
                            onClick={openImportComfyTarget}
                            data-testid="external-comfy-import-button"
                          >
                            <FileJson size={14} aria-hidden="true" />
                            {t('runtimeConfig.externalExecutors.comfy.importAction')}
                          </Button>
                        </div>
                      </div>

                      {targetsError ? (
                        <InlineAlert tone="danger">
                          <p>{targetsError}</p>
                        </InlineAlert>
                      ) : null}

                      {!targetsLoading && savedTargets.length === 0 ? (
                        <div className="flex flex-col items-center justify-center gap-3 border-t border-[var(--nimi-border-subtle)] px-4 py-6 text-center">
                          <div className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]">
                            <FileJson size={20} aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[var(--nimi-text-primary)]">
                              {t('runtimeConfig.externalExecutors.comfy.emptyTitle')}
                            </p>
                            <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
                              {t('runtimeConfig.externalExecutors.comfy.emptyDescription')}
                            </p>
                          </div>
                          <Button
                            tone="primary"
                            size="sm"
                            disabled={writesDisabled}
                            onClick={openImportComfyTarget}
                          >
                            <FileJson size={14} aria-hidden="true" />
                            {t('runtimeConfig.externalExecutors.comfy.importAction')}
                          </Button>
                        </div>
                      ) : (
                        <div className="divide-y divide-[var(--nimi-border-subtle)] border-t border-[var(--nimi-border-subtle)]" role="list" aria-label={t('runtimeConfig.externalExecutors.comfy.sectionTitle')}>
                          {savedTargets.map((target) => {
                            const template = target.spec.oneofKind === 'comfyWorkflow' ? target.spec.comfyWorkflow : null;
                            const inputFields = template?.inputBindings.map((item) => item.logicalField) ?? [];
                            const primaryOutput = template?.outputBindings[0] ?? null;
                            const shortHash = formatShortSha256(target.contentSha256);

                            return (
                              <div
                                key={target.targetId}
                                role="listitem"
                                data-testid={`external-comfy-target:${target.targetId}`}
                                className="py-3 last:pb-0"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <p className="truncate text-sm font-semibold text-[var(--nimi-text-primary)]">
                                        {target.displayName}
                                      </p>
                                      <StatusBadge tone="info" shape="soft">
                                        {target.capabilityContract}
                                      </StatusBadge>
                                      {target.supportedFeatures.map((feature) => (
                                        <StatusBadge key={feature} tone="success" shape="soft">
                                          {feature}
                                        </StatusBadge>
                                      ))}
                                    </div>
                                    <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">
                                      {t('runtimeConfig.externalExecutors.comfy.targetSummary', {
                                        inputs: inputFields.join(', ') || '-',
                                        output: primaryOutput ? `#${primaryOutput.nodeId}.${primaryOutput.outputKey}` : '-',
                                        nodes: template?.requiredNodeClasses.length ?? 0,
                                      })}
                                    </p>
                                    {shortHash ? (
                                      <p className="mt-1 font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                                        {t('runtimeConfig.externalExecutors.comfy.shaLabel', { hash: shortHash })}
                                      </p>
                                    ) : null}
                                  </div>

                                  <div className="flex items-center gap-1.5">
                                    <Button
                                      tone="ghost"
                                      size="sm"
                                      disabled={writesDisabled}
                                      onClick={() => openEditComfyTarget(target)}
                                      data-testid={`external-comfy-target-edit:${target.targetId}`}
                                    >
                                      <PencilLine size={14} aria-hidden="true" />
                                      {t('runtimeConfig.externalExecutors.editAction')}
                                    </Button>
                                    <Button
                                      tone="danger"
                                      size="sm"
                                      disabled={writesDisabled}
                                      onClick={() => setDeleteTargetConfirm(target)}
                                      data-testid={`external-comfy-target-delete:${target.targetId}`}
                                    >
                                      <Trash2 size={14} aria-hidden="true" />
                                      {t('runtimeConfig.externalExecutors.deleteAction')}
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </DesktopRecessedWell>
                ) : null}
              </section>
            ) : null}
          </div>
        ) : null}
      </div>

      <ExternalExecutorFormDialog
        open={executorDialogOpen}
        existing={editingExecutor}
        saving={executorSaving}
        submitError={executorSubmitError}
        onClose={() => setExecutorDialogOpen(false)}
        onSubmit={handleExecutorSubmit}
      />

      {selectedExecutor && isComfyExternalAdapter(selectedExecutor.adapterKind) ? (
        <ExternalComfyTargetDialog
          open={comfyDialogOpen}
          executorId={selectedExecutor.executorId}
          existing={editingTarget}
          saving={targetSaving}
          submitError={targetSubmitError}
          onClose={() => setComfyDialogOpen(false)}
          onSubmit={handleSaveComfyTarget}
        />
      ) : null}

      <ConfirmDialog
        open={deleteExecutorTarget !== null}
        title={t('runtimeConfig.externalExecutors.deleteConfirm.title')}
        message={t('runtimeConfig.externalExecutors.deleteConfirm.body', {
          name: deleteExecutorTarget?.displayName ?? '',
        })}
        confirmLabel={t('runtimeConfig.externalExecutors.deleteAction')}
        cancelLabel={t('Common.cancel')}
        confirmTone="danger"
        onConfirm={() => { void handleConfirmDeleteExecutor(); }}
        onClose={() => setDeleteExecutorTarget(null)}
      />

      <ConfirmDialog
        open={deleteTargetConfirm !== null}
        title={t('runtimeConfig.externalExecutors.comfy.deleteConfirm.title')}
        message={t('runtimeConfig.externalExecutors.comfy.deleteConfirm.body', {
          name: deleteTargetConfirm?.displayName ?? '',
        })}
        confirmLabel={t('runtimeConfig.externalExecutors.deleteAction')}
        cancelLabel={t('Common.cancel')}
        confirmTone="danger"
        onConfirm={() => { void handleConfirmDeleteTarget(); }}
        onClose={() => setDeleteTargetConfirm(null)}
      />
    </RuntimePageShell>
  );
}

function ExecutorHealthSummaryBadge(props: { readonly executor: ExternalExecutor }) {
  const { t } = useTranslation();
  const health = props.executor.lastHealth;
  if (!health) {
    return (
      <span className="text-[var(--nimi-text-muted)]">
        {t('runtimeConfig.externalExecutors.health.notTested')}
      </span>
    );
  }
  return (
    <span className={health.ok ? 'text-[var(--nimi-status-success)]' : 'text-[var(--nimi-status-danger)]'}>
      {t(
        health.ok
          ? 'runtimeConfig.externalExecutors.health.reachable'
          : 'runtimeConfig.externalExecutors.health.unreachable',
      )}
    </span>
  );
}

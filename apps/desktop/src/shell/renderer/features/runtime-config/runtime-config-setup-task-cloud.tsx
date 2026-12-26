// @nimi-authority: rule.nimi.desktop.ai-consumption.r023

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  NimiAIConfigCloudConnectorOption,
  NimiAIConfigCloudTargetOption,
} from '@nimiplatform/sdk/ai';
import {
  Button,
  InlineAlert,
  LoadingSkeleton,
  SearchField,
  SelectField,
  StatusBadge,
  TextField,
} from '@nimiplatform/kit/ui';
import { Check, Cloud, Plus, RefreshCw } from 'lucide-react';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import { ProviderLogoTile } from '../../components/provider-logo-tile.js';
import {
  formatNimiErrorTechnicalDetail,
  isOpenAICompatibleProviderId,
} from './runtime-config-error-diagnostic.js';
import {
  commitRuntimeSetupCloudUse,
  type RuntimeSetupCloudTargetSelection,
  type RuntimeSetupRunnerPorts,
} from './runtime-setup-task-runner.js';
import type {
  RuntimeSetupTask,
  RuntimeSetupTaskStore,
  RuntimeSetupCloudRecommendation,
} from './runtime-setup-task-store.js';
import { RuntimeConfigConnectorCreateForm } from './runtime-config-connector-create-form.js';

const DEFAULT_WIRE_DIALECT_SENTINEL = '__capability_default__';
type CloudChoice = Pick<NimiAIConfigCloudTargetOption, 'connectorRef' | 'label' | 'target'>;

// Catalog and discovered choices must resolve against the current options.
// Only an explicit custom ID can be reconstructed from the stored identity.
function directModelOption(
  key: string | undefined,
  connector: NimiAIConfigCloudConnectorOption | null,
  capabilityContract: string,
): NimiAIConfigCloudTargetOption | null {
  if (!key || !connector) return null;
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { return null; }
  if (!Array.isArray(parts) || parts.length !== 6) return null;
  const [ref, provider, modelId, wireDialect, source, binding] = parts;
  if (source !== 'direct' || ref !== connector.connectorRef || provider !== connector.provider || binding !== ''
    || typeof modelId !== 'string' || !modelId.trim() || modelId.length > 256 || typeof wireDialect !== 'string') return null;
  return {
    connectorRef: ref, label: modelId, capabilityContract,
    target: { provider, modelId, wireDialect, targetSource: 'direct' },
    state: 'ready', supportedFeatures: [], reasons: [],
  };
}

/**
 * Stable identity for one exact cloud target: connector + CloudModelTarget fields.
 */
export function runtimeSetupCloudTargetKey(target: CloudChoice): string {
  return JSON.stringify([
    target.connectorRef,
    target.target.provider,
    target.target.modelId,
    target.target.wireDialect,
    target.target.targetSource,
    target.target.providerBindingId ?? '',
  ]);
}

export function matchesRuntimeSetupCloudRecommendation(
  target: NimiAIConfigCloudTargetOption,
  recommendation: RuntimeSetupCloudRecommendation,
): boolean {
  if (target.target.provider !== recommendation.target.provider) return false;
  if (target.target.modelId !== recommendation.target.modelId) return false;
  if (recommendation.target.wireDialect && target.target.wireDialect !== recommendation.target.wireDialect) {
    return false;
  }
  if (
    recommendation.target.providerBindingId
    && (target.target.providerBindingId ?? '') !== recommendation.target.providerBindingId
  ) {
    return false;
  }
  return true;
}

function targetSourceLabelKey(source: NimiAIConfigCloudTargetOption['target']['targetSource']): string {
  switch (source) {
    case 'catalog':
      return 'runtimeConfig.cloudWorkspace.sourceCatalog';
    case 'discovered':
      return 'runtimeConfig.cloudWorkspace.sourceDiscovered';
    case 'direct':
      return 'runtimeConfig.cloudWorkspace.sourceDirect';
  }
}

/**
 * Cloud branch of the setup task: pick one visible connection, then one exact
 * cloud target (Catalog, explicit Live discovery, or Custom direct model ID),
 * then save the source owner's AIConfig route. Saving performs no machine
 * write. When no connection exists, the shared creation form is embedded in
 * place; probe/test results never claim inference success.
 */
export function RuntimeSetupTaskCloudPanel(props: {
  readonly task: RuntimeSetupTask;
  readonly store: RuntimeSetupTaskStore;
  readonly ports: RuntimeSetupRunnerPorts;
  readonly onBusyChange?: (busy: boolean) => void;
  readonly onSelection?: (taskId: string, selection: RuntimeSetupCloudTargetSelection | undefined) => void;
  readonly disabled?: boolean;
  readonly ownerLabel?: string;
}) {
  const { t } = useTranslation();
  const { task } = props;
  const aiConfig = useMemo(
    () => props.ports.aiConfigForSource(task.source),
    [props.ports, task.source],
  );
  const [connectors, setConnectors] = useState<readonly NimiAIConfigCloudConnectorOption[] | null>(null);
  const [connectorsError, setConnectorsError] = useState('');
  const [targets, setTargets] = useState<readonly NimiAIConfigCloudTargetOption[] | null>(null);
  const [searchSelection, setSearchSelection] = useState<NimiAIConfigCloudTargetOption | null>(null);
  const [targetsError, setTargetsError] = useState('');
  const [liveRefreshBusy, setLiveRefreshBusy] = useState(false);
  const [liveRefreshError, setLiveRefreshError] = useState('');
  const selectedConnectorRef = task.draft?.cloudConnectorRef ?? '';
  const selectedTargetKey = task.draft?.cloudTargetKey;
  const [targetQuery, setTargetQuery] = useState(task.draft?.cloudTargetSearch ?? '');
  const [customModelId, setCustomModelId] = useState('');
  const [customWireDialect, setCustomWireDialect] = useState('');
  const [wireDialectExpanded, setWireDialectExpanded] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blockedMessage, setBlockedMessage] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const recommendation = task.draft?.cloudRecommendation;
  const liveRefreshSeqRef = useRef(0);
  const selectedConnectorRefRef = useRef(selectedConnectorRef);
  selectedConnectorRefRef.current = selectedConnectorRef;

  const selectedConnector = useMemo(
    () => (connectors ?? []).find((option) => option.connectorRef === selectedConnectorRef) ?? null,
    [connectors, selectedConnectorRef],
  );

  useEffect(() => {
    liveRefreshSeqRef.current += 1;
    setWireDialectExpanded(isOpenAICompatibleProviderId(selectedConnector?.provider));
    setCustomWireDialect('');
    setCustomModelId('');
    setLiveRefreshBusy(false);
    setSearchSelection(null);
    setLiveRefreshError('');
  }, [selectedConnectorRef, selectedConnector?.provider, task.capabilityContract, reloadNonce]);

  useEffect(() => {
    if (!aiConfig) return undefined;
    let active = true;
    setConnectorsError('');
    void aiConfig.listOptions({ kind: 'cloud-connectors', capabilityContract: task.capabilityContract })
      .then((result) => {
        if (!active) return;
        setConnectors(result.kind === 'cloud-connectors' ? result.options : []);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setConnectorsError(formatNimiErrorTechnicalDetail(error));
      });
    return () => {
      active = false;
    };
  }, [aiConfig, reloadNonce, task.capabilityContract]);

  useEffect(() => {
    if (!aiConfig || !selectedConnectorRef || connectors === null) {
      setTargets(null);
      return undefined;
    }
    if (!connectors.some(option => option.connectorRef === selectedConnectorRef)) {
      setTargets([]);
      setTargetsError(t('runtimeConfig.cloudWorkspace.connectionNotSelectable'));
      return undefined;
    }
    let active = true;
    setTargets(null);
    setTargetsError('');
    void aiConfig.listOptions({
      kind: 'cloud-targets',
      capabilityContract: task.capabilityContract,
      connectorRef: selectedConnectorRef,
      ...(targetQuery.trim() ? { search: targetQuery.trim() } : {}),
    })
      .then((result) => {
        if (!active) return;
        if (result.kind !== 'cloud-targets') throw new Error('Cloud target options mismatch');
        setTargets(result.options);
        if (!targetQuery.trim() && !result.truncated) setSearchSelection(null);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setTargetsError(formatNimiErrorTechnicalDetail(error));
      });
    return () => {
      active = false;
    };
  }, [aiConfig, connectors, reloadNonce, selectedConnectorRef, targetQuery, task.capabilityContract, t]);

  const customTarget = useMemo(() => directModelOption(selectedTargetKey, selectedConnector, task.capabilityContract),
    [selectedTargetKey, selectedConnector, task.capabilityContract]);
  const mergedTargets = useMemo(() => {
    const available = (targets ?? []).filter((target) => target.connectorRef === selectedConnectorRef);
    if (customTarget) available.unshift(customTarget);
    return [...new Map(available.map((target) => [runtimeSetupCloudTargetKey(target), target])).values()];
  }, [targets, customTarget, selectedConnectorRef]);

  // Prefill only after the user chooses a connection, and never replace an
  // explicit target selection with a late recommendation response.
  useEffect(() => {
    if (!recommendation || !targets || !selectedConnectorRef || selectedTargetKey) return;
    const matches = mergedTargets.filter((target) =>
      target.state === 'ready' && matchesRuntimeSetupCloudRecommendation(target, recommendation));
    if (matches.length !== 1) return;
    const target = matches[0]!;
    const key = runtimeSetupCloudTargetKey(target);
    props.store.updateTask(task.taskId, (current) => (
      current.draft?.cloudConnectorRef === selectedConnectorRef && !current.draft.cloudTargetKey
        ? { draft: { ...current.draft, cloudTargetKey: key, cloudTargetLabel: target.label } }
        : {}
    ));
  }, [mergedTargets, recommendation, targets, selectedConnectorRef, selectedTargetKey, props.store, task.taskId]);

  const onSelectConnector = useCallback((connectorRef: string) => {
    setTargetQuery('');
    setBlockedMessage('');
    props.store.updateTask(props.task.taskId, (current) => ({
      draft: {
        ...(current.draft ?? {}),
        route: 'cloud',
        cloudConnectorRef: connectorRef,
        cloudTargetSearch: undefined,
        cloudTargetKey: undefined,
        cloudTargetLabel: undefined,
      },
    }));
  }, [props.store, props.task.taskId]);

  const onSelectTarget = useCallback((target: CloudChoice) => {
    const key = runtimeSetupCloudTargetKey(target);
    setBlockedMessage('');
    props.store.updateTask(props.task.taskId, (current) => ({
      draft: {
        ...(current.draft ?? {}),
        route: 'cloud',
        cloudTargetKey: key,
        cloudTargetLabel: target.label,
      },
    }));
  }, [props.store, props.task.taskId]);

  const onRefreshLive = useCallback(() => {
    if (!aiConfig || !selectedConnector?.supportsLiveDiscovery || liveRefreshBusy) return;
    const requestConnectorRef = selectedConnectorRef;
    const requestSeq = liveRefreshSeqRef.current + 1;
    liveRefreshSeqRef.current = requestSeq;
    setLiveRefreshBusy(true);
    setLiveRefreshError('');
    void aiConfig.listOptions({
      kind: 'cloud-targets',
      refreshLive: true,
      ...(targetQuery.trim() ? { search: targetQuery.trim() } : {}),
      connectorRef: requestConnectorRef,
      capabilityContract: task.capabilityContract,
    }).then((result) => {
      if (liveRefreshSeqRef.current !== requestSeq || selectedConnectorRefRef.current !== requestConnectorRef) {
        return;
      }
      if (result.kind !== 'cloud-targets') throw new Error('Cloud target options mismatch');
      setSearchSelection(null);
      setTargets(result.options);
      setTargetsError('');
    }).catch((error: unknown) => {
      if (liveRefreshSeqRef.current !== requestSeq || selectedConnectorRefRef.current !== requestConnectorRef) {
        return;
      }
      setLiveRefreshError(formatNimiErrorTechnicalDetail(error));
    }).finally(() => {
      if (liveRefreshSeqRef.current !== requestSeq) {
        return;
      }
      setLiveRefreshBusy(false);
    });
  }, [aiConfig, liveRefreshBusy, selectedConnector, selectedConnectorRef, targetQuery, task.capabilityContract]);

  const onApplyCustomDirectModel = useCallback(() => {
    if (!selectedConnector) return;
    const trimmedModelId = customModelId.trim();
    if (!trimmedModelId || trimmedModelId.length > 256) return;
    setTargetQuery('');
    onSelectTarget({
      connectorRef: selectedConnector.connectorRef,
      label: trimmedModelId,
      target: {
        provider: selectedConnector.provider,
        modelId: trimmedModelId,
        wireDialect: customWireDialect.trim(),
        targetSource: 'direct',
      },
    });
  }, [customModelId, customWireDialect, onSelectTarget, selectedConnector]);

  // A bounded search can omit the chosen row. A fresh projection of that exact
  // target always wins, including when the connection reports it as blocked.
  const selectedTarget = mergedTargets.find((target) => runtimeSetupCloudTargetKey(target) === selectedTargetKey)
    ?? (searchSelection && runtimeSetupCloudTargetKey(searchSelection) === selectedTargetKey ? searchSelection : null);
  const changeSearch = (value: string) => {
    setSearchSelection(selectedTarget);
    setTargetQuery(value);
  };
  const selectedLabel = selectedTarget?.label;
  const visibleTargets = mergedTargets.filter((target) => target !== customTarget || (
    `${target.label} ${target.target.modelId}`.toLocaleLowerCase().includes(targetQuery.trim().toLocaleLowerCase())
  ));
  const selectedTargetReady = selectedTarget?.state === 'ready'
    && selectedTarget.connectorRef === selectedConnectorRef
    && selectedConnector?.state === 'ready'
    && !connectorsError && !liveRefreshBusy
    && (selectedTarget === customTarget || (targets !== null && !targetsError));
  const selection = useMemo<RuntimeSetupCloudTargetSelection | undefined>(() => (
    aiConfig && selectedTargetReady && selectedTarget
      ? { connectorRef: selectedTarget.connectorRef, target: selectedTarget.target, targetLabel: selectedTarget.label }
      : undefined
  ), [aiConfig, selectedTarget, selectedTargetReady]);
  const { onSelection } = props;
  useLayoutEffect(() => {
    if (!onSelection || !selection) return;
    onSelection(task.taskId, selection);
    return () => onSelection(task.taskId, undefined);
  }, [onSelection, task.taskId, selection]);
  const connectorSelectableDialects = (selectedConnector?.selectableDialects ?? [])
    .map((entry) => entry.trim())
    .filter(Boolean);
  const connectorObservedDialects = mergedTargets
    .filter((target) => target.connectorRef === selectedConnectorRef)
    .map((target) => target.target.wireDialect.trim())
    .filter(Boolean);
  const dialectChoices = selectedConnector
    ? [...new Set(
        connectorSelectableDialects.length > 0
          ? connectorSelectableDialects
          : connectorObservedDialects,
      )]
    : [];

  const onSave = useCallback(() => {
    if (!selection) return;
    setBusy(true);
    props.onBusyChange?.(true);
    setBlockedMessage('');
    void commitRuntimeSetupCloudUse(props.store, props.task.taskId, props.ports, selection).then((result) => {
      if (result.status === 'blocked') {
        setBlockedMessage(result.failure.message);
      }
      // ok/needs-attention/failed are projected from the task status by the
      // parent view; nothing else is written here.
    }).finally(() => {
      setBusy(false);
      props.onBusyChange?.(false);
    });
  }, [props, selection]);

  if (!aiConfig) {
    return (
      <InlineAlert tone="warning" data-testid="runtime-setup-cloud-owner-required">
        {t('runtimeConfig.setupTask.cloud.ownerRequired', {
          defaultValue: 'A cloud route can only be saved for a specific app or the shared LocalAgent.',
        })}
      </InlineAlert>
    );
  }

  const readyConnectors = (connectors ?? []).filter((connector) => connector.state === 'ready');
  const blockedConnectors = (connectors ?? []).filter((connector) => connector.state !== 'ready');

  return (
    <fieldset disabled={props.disabled} className="min-w-0 space-y-5" data-testid="runtime-setup-task-cloud">
      {recommendation ? (
        <InlineAlert tone="info" data-testid="runtime-setup-cloud-recommendation">
          <div>{t('runtimeConfig.setupTask.cloud.profileRecommendation', {
            defaultValue: 'Shared setup recommendation: {{model}}. Choose your connection to check availability.',
            model: recommendation.target.modelId || recommendation.target.provider,
          })}</div>
          {targets && !targetsError && !mergedTargets.some((target) => target.state === 'ready' && matchesRuntimeSetupCloudRecommendation(target, recommendation)) ? (
            <p className="mt-1">{t('runtimeConfig.setupTask.cloud.recommendationUnavailable', { defaultValue: 'The recommended model is not available through this connection. You can choose another model below.' })}</p>
          ) : null}
          {selectedTarget && !matchesRuntimeSetupCloudRecommendation(selectedTarget, recommendation) ? (
            <p className="mt-1">{t('runtimeConfig.setupTask.cloud.recommendationReplaced', { defaultValue: 'Saving will use your selected model instead of the shared recommendation.' })}</p>
          ) : null}
        </InlineAlert>
      ) : null}
      <DesktopRecessedWell as="section" padding="md" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t('runtimeConfig.setupTask.cloud.connectionLabel', { defaultValue: 'Cloud service' })}</h2>
          {!showCreateForm ? <Button tone="ghost" size="sm" disabled={busy} onClick={() => setShowCreateForm(true)} data-testid="runtime-setup-cloud-add-connector">
            <Plus size={15} aria-hidden="true" />{t('runtimeConfig.setupTask.cloud.addConnection', { defaultValue: 'Add a connection' })}
          </Button> : null}
        </div>
      {connectorsError ? (
        <InlineAlert tone="danger">
          <div>{t('runtimeConfig.setupTask.cloud.loadFailed', { defaultValue: 'Cloud options could not be loaded.' })}</div>
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer">{t('Feedback.technicalDetails', { defaultValue: 'Technical details' })}</summary>
            <div className="mt-1 break-all font-mono text-[11px]">{connectorsError}</div>
          </details>
          <Button size="sm" tone="secondary" className="mt-2" onClick={() => setReloadNonce((value) => value + 1)}>
            {t('Common.retry', { defaultValue: 'Retry' })}
          </Button>
        </InlineAlert>
      ) : null}
      {connectors === null && !connectorsError ? <LoadingSkeleton className="h-20 w-full" /> : null}
      {connectors !== null ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3" data-testid="runtime-setup-cloud-connectors" role="radiogroup" aria-label={t('runtimeConfig.setupTask.cloud.connectionLabel')}>
          {readyConnectors.map((connector) => (
            <label
              key={connector.connectorRef}
              className={`flex cursor-pointer items-center gap-3 rounded-[var(--nimi-radius-sm)] border p-3.5 transition-colors has-[:focus-visible]:border-[var(--nimi-field-focus)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--nimi-focus-ring-color)] ${selectedConnectorRef === connector.connectorRef ? 'border-[var(--nimi-action-primary-bg)] bg-[var(--nimi-surface-active)]' : 'border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] hover:border-[var(--nimi-border-strong)]'}`}
              data-testid={`runtime-setup-cloud-connector:${connector.connectorRef}`}
            >
              <input
                type="radio"
                name="runtime-setup-cloud-connector"
                className="sr-only"
                disabled={busy}
                checked={selectedConnectorRef === connector.connectorRef}
                onChange={() => onSelectConnector(connector.connectorRef)}
              />
              <ProviderLogoTile provider={connector.provider} label={connector.label} size="md" />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-medium text-[var(--nimi-text-primary)]">{connector.label}</span>
                {connector.label.toLocaleLowerCase() !== connector.provider.toLocaleLowerCase() ? <span className="mt-0.5 block text-xs text-[var(--nimi-text-secondary)]">{connector.provider}</span> : null}
              </span>
              <span aria-hidden="true" className={`flex size-5 shrink-0 items-center justify-center rounded-full ${selectedConnectorRef === connector.connectorRef ? 'bg-[var(--nimi-action-primary-bg)] text-[var(--nimi-action-primary-text)]' : 'border border-[var(--nimi-border-strong)]'}`}>
                {selectedConnectorRef === connector.connectorRef ? <Check size={13} /> : null}
              </span>
            </label>
          ))}
          {blockedConnectors.map((connector) => (
            <div
              key={connector.connectorRef}
              className="flex items-center justify-between gap-2 rounded-[var(--nimi-radius-sm)] border border-dashed border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2 opacity-75"
              data-testid={`runtime-setup-cloud-connector-blocked:${connector.connectorRef}`}
            >
              <span className="min-w-0 truncate text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-secondary)]">
                {connector.label}
              </span>
              <StatusBadge tone="warning" shape="soft">
                {t('runtimeConfig.setupTask.cloud.connectorBlocked', { defaultValue: 'Needs attention' })}
              </StatusBadge>
            </div>
          ))}
          {readyConnectors.length === 0 && blockedConnectors.length === 0 && !showCreateForm ? (
            <p className="text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-muted)]">
              {t('runtimeConfig.setupTask.cloud.noConnectors', {
                defaultValue: 'No connection is available yet. Add one to continue.',
              })}
            </p>
          ) : null}
        </div>
      ) : null}
      {showCreateForm ? (
        <div className="rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3" data-testid="runtime-setup-cloud-create">
          <RuntimeConfigConnectorCreateForm
            testIdPrefix="runtime-setup-cloud-create-form"
            onCreated={(connectorId) => {
              setShowCreateForm(false);
              onSelectConnector(connectorId);
              setReloadNonce((value) => value + 1);
            }}
            onCancel={() => setShowCreateForm(false)}
          />
          <p className="mt-2 text-xs text-[var(--nimi-text-muted)]">
            {t('runtimeConfig.setupTask.cloud.createHonestyNote', {
              defaultValue: 'Creating a connection stores its credential. It does not prove that a real model request succeeds.',
            })}
          </p>
        </div>
      ) : null}
      </DesktopRecessedWell>
      {selectedConnectorRef && connectors !== null ? (
        <DesktopRecessedWell as="section" padding="md" className="space-y-4" data-testid="runtime-setup-cloud-targets">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t('runtimeConfig.setupTask.cloud.targetLabel', { defaultValue: 'Choose a model' })}</h2>
            {selectedConnector?.supportsLiveDiscovery ? (
              <Button
                tone="ghost"
                size="sm"
                loading={liveRefreshBusy}
                disabled={busy || liveRefreshBusy || (targets === null && !targetsError)}
                onClick={onRefreshLive}
                data-testid="runtime-setup-cloud-refresh-live"
              >
                <RefreshCw size={14} aria-hidden="true" />
                {t(liveRefreshBusy ? 'runtimeConfig.setupTask.cloud.refreshingLiveModels' : 'runtimeConfig.setupTask.cloud.refreshLiveModels', {
                  defaultValue: liveRefreshBusy ? 'Refreshing live models…' : 'Refresh live models',
                })}
              </Button>
            ) : null}
          </div>
          {liveRefreshError ? (
            <InlineAlert tone="warning" data-testid="runtime-setup-cloud-live-refresh-error">
              <div>{t('runtimeConfig.setupTask.cloud.liveRefreshFailed', { defaultValue: 'Live models could not be refreshed.' })}</div>
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer">{t('Feedback.technicalDetails', { defaultValue: 'Technical details' })}</summary>
                <div className="mt-1 break-all font-mono text-[11px]">{liveRefreshError}</div>
              </details>
            </InlineAlert>
          ) : null}
          {targets === null && !targetsError ? <LoadingSkeleton className="h-16 w-full" /> : null}
          {targetsError ? (
            <InlineAlert tone="danger">
              <div>{t('runtimeConfig.setupTask.cloud.loadFailed', { defaultValue: 'Cloud options could not be loaded.' })}</div>
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer">{t('Feedback.technicalDetails', { defaultValue: 'Technical details' })}</summary>
                <div className="mt-1 break-all font-mono text-[11px]">{targetsError}</div>
              </details>
              <Button tone="secondary" size="sm" className="mt-2" onClick={() => setReloadNonce((value) => value + 1)}>{t('Common.retry', { defaultValue: 'Retry' })}</Button>
            </InlineAlert>
          ) : null}
          {targets !== null && !targetQuery && mergedTargets.length === 0 ? (
            <p className="text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-muted)]">
              {t('runtimeConfig.setupTask.cloud.noTargets', {
                defaultValue: 'This connection has no available models for this capability.',
              })}
            </p>
          ) : null}
          {mergedTargets.length > 0 || targetQuery ? (
            <SearchField
              value={targetQuery} onChange={(event) => changeSearch(event.currentTarget.value)}
              onClear={() => changeSearch('')} clearLabel={t('Common.clear')}
              disabled={busy || liveRefreshBusy}
              aria-label={t('runtimeConfig.setupTask.cloud.searchModels', { defaultValue: 'Search models' })}
              placeholder={t('runtimeConfig.setupTask.cloud.searchModels', { defaultValue: 'Search models' })}
              className="w-full"
              data-testid="runtime-setup-cloud-search"
            />
          ) : null}
          {targets !== null && targetQuery && visibleTargets.length === 0 ? (
            <p className="text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.setupTask.cloud.noSearchMatches', { defaultValue: 'No matching models. Try another name.' })}</p>
          ) : null}
          <div className="space-y-2.5" role="radiogroup" aria-label={t('runtimeConfig.setupTask.cloud.targetLabel')}>
          {visibleTargets.map((target) => {
            const key = runtimeSetupCloudTargetKey(target);
            const ready = target.state === 'ready';
            const selected = selectedTargetKey === key;
            const contextWindowTokens = target.capabilityProfile?.contextWindowTokens;
            const hasContextWindow = typeof contextWindowTokens === 'number'
              && Number.isSafeInteger(contextWindowTokens)
              && contextWindowTokens > 0;
            const technicalParts = [
              target.target.provider,
              target.target.modelId,
              target.target.wireDialect,
              target.target.targetSource,
              target.target.providerBindingId,
            ].filter(Boolean);
            return (
              <div
                key={key}
                className={`overflow-hidden rounded-[var(--nimi-radius-sm)] border transition-colors has-[:focus-visible]:border-[var(--nimi-field-focus)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--nimi-focus-ring-color)] ${selected ? 'border-[var(--nimi-action-primary-bg)] bg-[var(--nimi-surface-active)]' : 'border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]'} ${ready ? 'hover:border-[var(--nimi-action-primary-bg)]' : 'border-dashed'}`}
                data-testid={`runtime-setup-cloud-target:${target.label}`}
              >
                <label className={`flex items-center gap-4 p-3.5 ${ready && !busy ? 'cursor-pointer' : 'cursor-default'}`}>
                <input
                  type="radio"
                  name="runtime-setup-cloud-target"
                  className="sr-only"
                  disabled={!ready || busy}
                  checked={selected}
                  onChange={() => onSelectTarget(target)}
                />
                <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-[var(--nimi-radius-sm)] bg-[var(--nimi-surface-panel)] text-[var(--nimi-action-primary-bg)]"><Cloud size={20} strokeWidth={1.6} /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="break-words text-sm font-semibold text-[var(--nimi-text-primary)]">{target.label}</span>
                    {target.target.targetSource !== 'catalog' ? (
                      <StatusBadge tone="neutral" shape="soft">
                        {t(targetSourceLabelKey(target.target.targetSource))}
                      </StatusBadge>
                    ) : null}
                  </span>
                  {hasContextWindow ? (
                    <span className="mt-1 block text-xs text-[var(--nimi-text-muted)]">
                      {t('runtimeConfig.cloudWorkspace.contextWindow', { count: contextWindowTokens })}
                    </span>
                  ) : null}
                  {target.reasons.length > 0 ? <span className="mt-1 block text-xs text-[var(--nimi-text-secondary)]">{target.reasons.join(', ')}</span> : null}
                  {recommendation && matchesRuntimeSetupCloudRecommendation(target, recommendation) ? <span className="mt-1 block text-xs text-[var(--nimi-text-secondary)]">{t('runtimeConfig.setupTask.cloud.recommendedTarget', { defaultValue: 'From shared setup' })}</span> : null}
                </span>
                {!ready ? (
                  <StatusBadge tone="warning" shape="soft">
                    {t('runtimeConfig.setupTask.cloud.targetBlocked', { defaultValue: 'Not ready' })}
                  </StatusBadge>
                ) : null}
                <span aria-hidden="true" className={`flex size-5 shrink-0 items-center justify-center rounded-full ${selected ? 'bg-[var(--nimi-action-primary-bg)] text-[var(--nimi-action-primary-text)]' : 'border border-[var(--nimi-border-strong)]'}`}>
                  {selected ? <Check size={13} /> : null}
                </span>
                </label>
                <details className="px-4 pb-3 text-xs text-[var(--nimi-text-secondary)]">
                  <summary className="w-fit cursor-pointer">{t('runtimeConfig.profiles.technicalDetails', { defaultValue: 'Technical details' })}</summary>
                  <p className="mt-2 break-all font-mono">{technicalParts.join(' · ')}</p>
                </details>
              </div>
            );
          })}
          </div>
          {selectedConnector ? (
            <div className="space-y-3 border-t border-[var(--nimi-border-subtle)] pt-4" data-testid="runtime-setup-cloud-custom-direct">
              <div className="text-xs font-semibold text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.setupTask.cloud.customModelSection', { defaultValue: 'Custom Model ID' })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <TextField
                    value={customModelId}
                    disabled={busy}
                    maxLength={256}
                    onChange={(event) => setCustomModelId(event.currentTarget.value)}
                    aria-label={t('runtimeConfig.setupTask.cloud.customModelSection', { defaultValue: 'Custom Model ID' })}
                    placeholder={t('runtimeConfig.setupTask.cloud.customModelIdPlaceholder', { defaultValue: 'Enter model ID (e.g. gpt-5.4)' })}
                    data-testid="runtime-setup-cloud-custom-model-id"
                  />
                </div>
                <Button
                  tone="secondary"
                  size="sm"
                  disabled={busy || !customModelId.trim()}
                  onClick={onApplyCustomDirectModel}
                  data-testid="runtime-setup-cloud-custom-apply"
                >
                  {t('runtimeConfig.setupTask.cloud.customModelApply', { defaultValue: 'Use custom model' })}
                </Button>
              </div>
              <details
                open={wireDialectExpanded}
                onToggle={(event) => setWireDialectExpanded(event.currentTarget.open)}
                className="rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2 text-xs"
                data-testid="runtime-setup-cloud-wire-dialect-advanced"
              >
                <summary className="cursor-pointer font-medium text-[var(--nimi-text-secondary)]">
                  {t('runtimeConfig.setupTask.cloud.wireDialectAdvanced', { defaultValue: 'Wire Dialect (Advanced)' })}
                </summary>
                <div className="mt-2 space-y-1.5">
                  <SelectField
                    aria-label={t('runtimeConfig.setupTask.cloud.wireDialectLabel', { defaultValue: 'Wire Dialect' })}
                    disabled={busy}
                    value={customWireDialect || DEFAULT_WIRE_DIALECT_SENTINEL}
                    onValueChange={(value) => setCustomWireDialect(value === DEFAULT_WIRE_DIALECT_SENTINEL ? '' : value)}
                    options={[
                      {
                        value: DEFAULT_WIRE_DIALECT_SENTINEL,
                        label: t('runtimeConfig.setupTask.cloud.wireDialectDefault', { defaultValue: 'Capability default' }),
                      },
                      ...dialectChoices.map((dialect) => ({ value: dialect, label: dialect })),
                    ]}
                  />
                </div>
              </details>
            </div>
          ) : null}
        </DesktopRecessedWell>
      ) : null}
      {blockedMessage ? <InlineAlert tone="warning">{blockedMessage}</InlineAlert> : null}
      {selectedTarget?.capabilityProfile?.silentIgnoreFields.length ? (
        <InlineAlert tone="warning" data-testid="runtime-setup-cloud-ignored-fields">
          {t('runtimeConfig.setupTask.cloud.ignoredFields', { fields: selectedTarget.capabilityProfile.silentIgnoreFields.join(', ') })}
        </InlineAlert>
      ) : null}
      <div className="space-y-4 px-1 pt-1">
      <div className="flex flex-wrap items-center justify-between gap-4">
      {selectedLabel ? (
        <p className="min-w-0 break-words text-sm font-medium text-[var(--nimi-text-primary)]" data-testid="runtime-setup-cloud-selected" aria-live="polite">
          {t('runtimeConfig.setupTask.cloud.selectedModel', { defaultValue: 'Selected model: {{model}}', model: selectedLabel })}
        </p>
      ) : <p className="text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.setupTask.cloud.chooseBeforeSave', { defaultValue: 'Select a model before saving.' })}</p>}
      {!onSelection ? (
        <Button
          tone="primary"
          className="max-w-full whitespace-normal text-center"
          loading={busy}
          disabled={!selection}
          onClick={onSave}
          data-testid="runtime-setup-cloud-save"
        >
          {props.ownerLabel
            ? t('runtimeConfig.setupTask.cloud.saveForOwner', { defaultValue: 'Save for {{owner}}', owner: props.ownerLabel })
            : t('runtimeConfig.setupTask.cloud.saveRoute', { defaultValue: 'Save and use this model' })}
        </Button>
      ) : null}
      </div>
      <p className="text-xs leading-relaxed text-[var(--nimi-text-secondary)]">{t('runtimeConfig.setupTask.cloud.executionNote', { defaultValue: 'Saving doesn’t send any AI requests. Requests go to this cloud service only when used, and may incur provider charges.' })}</p>
      </div>
    </fieldset>
  );
}

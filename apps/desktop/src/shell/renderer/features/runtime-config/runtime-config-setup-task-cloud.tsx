// @nimi-authority: rule.nimi.desktop.ai-consumption.r023

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  type RuntimeSetupRunnerPorts,
} from './runtime-setup-task-runner.js';
import type {
  RuntimeSetupTask,
  RuntimeSetupTaskStore,
  RuntimeSetupCloudRecommendation,
} from './runtime-setup-task-store.js';
import { RuntimeConfigConnectorCreateForm } from './runtime-config-connector-create-form.js';

const DEFAULT_WIRE_DIALECT_SENTINEL = '__capability_default__';

function normalizedCloudTargetKey(key: string | undefined): string {
  if (!key) return '';
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && parsed.length === 6 && parsed.every((item) => typeof item === 'string')
      ? JSON.stringify(parsed)
      : '';
  } catch {
    return '';
  }
}

/**
 * Stable identity for one exact cloud target: connector + CloudModelTarget fields.
 */
export function runtimeSetupCloudTargetKey(target: NimiAIConfigCloudTargetOption): string {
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
  readonly onBusyChange: (busy: boolean) => void;
  readonly selectionOnly?: boolean;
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
  const [liveTargets, setLiveTargets] = useState<readonly NimiAIConfigCloudTargetOption[]>([]);
  const [customTarget, setCustomTarget] = useState<NimiAIConfigCloudTargetOption | null>(null);
  const [targetsError, setTargetsError] = useState('');
  const [liveRefreshBusy, setLiveRefreshBusy] = useState(false);
  const [liveRefreshError, setLiveRefreshError] = useState('');
  const [selectedConnectorRef, setSelectedConnectorRef] = useState(task.draft?.cloudConnectorRef ?? '');
  const [selectedTargetKey, setSelectedTargetKey] = useState(() => normalizedCloudTargetKey(task.draft?.cloudTargetKey));
  const [targetQuery, setTargetQuery] = useState(task.draft?.cloudTargetSearch ?? '');
  const [customModelId, setCustomModelId] = useState('');
  const [customWireDialect, setCustomWireDialect] = useState('');
  const [wireDialectExpanded, setWireDialectExpanded] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blockedMessage, setBlockedMessage] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [liveDiscoveryByProvider, setLiveDiscoveryByProvider] = useState<ReadonlyMap<string, boolean> | null>(null);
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
    setLiveTargets([]);
    setCustomTarget(null);
    setLiveRefreshError('');
  }, [selectedConnectorRef, selectedConnector?.provider, task.capabilityContract, reloadNonce]);

  useEffect(() => {
    const loader = props.ports.listLiveDiscoveryProviders;
    if (!loader) {
      setLiveDiscoveryByProvider(null);
      return undefined;
    }
    let active = true;
    void loader()
      .then((byProvider) => {
        if (active) setLiveDiscoveryByProvider(byProvider);
      })
      .catch(() => {
        if (active) setLiveDiscoveryByProvider(new Map());
      });
    return () => { active = false; };
  }, [props.ports]);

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
    })
      .then((result) => {
        if (!active) return;
        setTargets(result.kind === 'cloud-targets'
          ? [...new Map(result.options.map((target) => [runtimeSetupCloudTargetKey(target), target])).values()]
          : []);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setTargetsError(formatNimiErrorTechnicalDetail(error));
      });
    return () => {
      active = false;
    };
  }, [aiConfig, connectors, reloadNonce, selectedConnectorRef, task.capabilityContract, t]);

  const mergedTargets = useMemo(() => {
    const byKey = new Map<string, NimiAIConfigCloudTargetOption>();
    for (const target of targets ?? []) {
      if (target.connectorRef !== selectedConnectorRef) continue;
      byKey.set(runtimeSetupCloudTargetKey(target), target);
    }
    for (const target of liveTargets) {
      if (target.connectorRef !== selectedConnectorRef) continue;
      const key = runtimeSetupCloudTargetKey(target);
      if (!byKey.has(key)) byKey.set(key, target);
    }
    if (customTarget && customTarget.connectorRef === selectedConnectorRef) {
      byKey.set(runtimeSetupCloudTargetKey(customTarget), customTarget);
    }
    return [...byKey.values()];
  }, [targets, liveTargets, customTarget, selectedConnectorRef]);

  // Prefill only after the user chooses a connection, and never replace an
  // explicit target selection with a late recommendation response.
  useEffect(() => {
    if (!recommendation || !targets || !selectedConnectorRef || selectedTargetKey) return;
    const matches = targets.filter((target) => target.connectorRef === selectedConnectorRef
      && target.state === 'ready' && matchesRuntimeSetupCloudRecommendation(target, recommendation));
    if (matches.length !== 1) return;
    const target = matches[0]!;
    const key = runtimeSetupCloudTargetKey(target);
    setSelectedTargetKey((previous) => previous || key);
    props.store.updateTask(task.taskId, (current) => (
      current.draft?.cloudConnectorRef === selectedConnectorRef && !current.draft.cloudTargetKey
        ? { draft: { ...current.draft, cloudTargetKey: key, cloudTargetLabel: target.label } }
        : {}
    ));
  }, [recommendation, targets, selectedConnectorRef, selectedTargetKey, props.store, task.taskId]);

  const onSelectConnector = useCallback((connectorRef: string) => {
    setSelectedConnectorRef(connectorRef);
    setSelectedTargetKey('');
    setTargetQuery('');
    setBlockedMessage('');
    props.store.updateTask(props.task.taskId, (current) => ({
      draft: {
        ...(current.draft ?? {}),
        route: 'cloud',
        cloudConnectorRef: connectorRef,
        cloudTargetKey: undefined,
        cloudTargetLabel: undefined,
      },
    }));
  }, [props.store, props.task.taskId]);

  const onSelectTarget = useCallback((target: NimiAIConfigCloudTargetOption) => {
    const key = runtimeSetupCloudTargetKey(target);
    setSelectedTargetKey(key);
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
    if (!props.ports.refreshLiveCloudModels || !selectedConnectorRef || liveRefreshBusy) return;
    const requestConnectorRef = selectedConnectorRef;
    const requestSeq = liveRefreshSeqRef.current + 1;
    liveRefreshSeqRef.current = requestSeq;
    setLiveRefreshBusy(true);
    setLiveRefreshError('');
    void props.ports.refreshLiveCloudModels({
      connectorRef: requestConnectorRef,
      capabilityContract: task.capabilityContract,
    }).then((discovered) => {
      if (liveRefreshSeqRef.current !== requestSeq || selectedConnectorRefRef.current !== requestConnectorRef) {
        return;
      }
      setLiveTargets(discovered.filter((entry) => entry.connectorRef === requestConnectorRef));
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
  }, [liveRefreshBusy, props.ports, selectedConnectorRef, task.capabilityContract]);

  const onApplyCustomDirectModel = useCallback(() => {
    if (!selectedConnector) return;
    const trimmedModelId = customModelId.trim();
    if (!trimmedModelId || trimmedModelId.length > 256) return;
    const directTarget: NimiAIConfigCloudTargetOption = {
      connectorRef: selectedConnector.connectorRef,
      label: trimmedModelId,
      capabilityContract: task.capabilityContract,
      target: {
        provider: selectedConnector.provider,
        modelId: trimmedModelId,
        wireDialect: customWireDialect.trim(),
        targetSource: 'direct',
      },
      supportedFeatures: [],
      state: 'ready',
      reasons: [],
      verificationState: 'unverified',
    };
    setCustomTarget(directTarget);
    onSelectTarget(directTarget);
  }, [customModelId, customWireDialect, onSelectTarget, selectedConnector, task.capabilityContract]);

  const selectedTarget = mergedTargets.find((target) => runtimeSetupCloudTargetKey(target) === selectedTargetKey) ?? null;
  const visibleTargets = mergedTargets.filter((target) => (
    `${target.label} ${target.target.modelId}`.toLocaleLowerCase().includes(targetQuery.trim().toLocaleLowerCase())
  ));
  const selectedTargetReady = selectedTarget?.state === 'ready'
    && selectedTarget.connectorRef === selectedConnectorRef
    && Boolean(connectors?.some((option) => option.connectorRef === selectedConnectorRef));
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
    if (!selectedTarget || !selectedTargetReady || selectedTarget.connectorRef !== selectedConnectorRef) return;
    setBusy(true);
    props.onBusyChange(true);
    setBlockedMessage('');
    void commitRuntimeSetupCloudUse(props.store, props.task.taskId, props.ports, {
      connectorRef: selectedTarget.connectorRef,
      target: selectedTarget.target,
      ...(selectedTarget.label ? { targetLabel: selectedTarget.label } : {}),
    }).then((result) => {
      if (result.status === 'blocked') {
        setBlockedMessage(result.failure.message);
      }
      // ok/needs-attention/failed are projected from the task status by the
      // parent view; nothing else is written here.
    }).finally(() => {
      setBusy(false);
      props.onBusyChange(false);
    });
  }, [props, selectedConnectorRef, selectedTarget, selectedTargetReady]);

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
    <div className="space-y-5" data-testid="runtime-setup-task-cloud">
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
          <div className="mt-1 break-all font-mono text-xs">{connectorsError}</div>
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
            {props.ports.refreshLiveCloudModels
              && selectedConnector
              && (typeof selectedConnector.supportsLiveDiscovery === 'boolean'
                ? selectedConnector.supportsLiveDiscovery
                : liveDiscoveryByProvider !== null
                  && liveDiscoveryByProvider.get(selectedConnector.provider.trim().toLowerCase().replaceAll('-', '_')) === true) ? (
              <Button
                tone="ghost"
                size="sm"
                loading={liveRefreshBusy}
                disabled={busy || liveRefreshBusy}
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
              <div className="mt-1 break-all font-mono text-xs">{liveRefreshError}</div>
            </InlineAlert>
          ) : null}
          {targets === null && !targetsError ? <LoadingSkeleton className="h-16 w-full" /> : null}
          {targetsError ? (
            <InlineAlert tone="danger">
              <div>{t('runtimeConfig.setupTask.cloud.loadFailed', { defaultValue: 'Cloud options could not be loaded.' })}</div>
              <div className="mt-1 break-all font-mono text-xs">{targetsError}</div>
              <Button tone="secondary" size="sm" className="mt-2" onClick={() => setReloadNonce((value) => value + 1)}>{t('Common.retry', { defaultValue: 'Retry' })}</Button>
            </InlineAlert>
          ) : null}
          {targets !== null && mergedTargets.length === 0 ? (
            <p className="text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-muted)]">
              {t('runtimeConfig.setupTask.cloud.noTargets', {
                defaultValue: 'This connection has no available models for this capability.',
              })}
            </p>
          ) : null}
          {mergedTargets.length > 0 ? (
            <SearchField
              value={targetQuery} onChange={(event) => setTargetQuery(event.currentTarget.value)}
              onClear={() => setTargetQuery('')} clearLabel={t('Common.clear')}
              disabled={busy}
              aria-label={t('runtimeConfig.setupTask.cloud.searchModels', { defaultValue: 'Search models' })}
              placeholder={t('runtimeConfig.setupTask.cloud.searchModels', { defaultValue: 'Search models' })}
              className="w-full"
              data-testid="runtime-setup-cloud-search"
            />
          ) : null}
          {mergedTargets.length > 0 && visibleTargets.length === 0 ? (
            <p className="text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.setupTask.cloud.noSearchMatches', { defaultValue: 'No matching models. Try another name.' })}</p>
          ) : null}
          <div className="space-y-2.5" role="radiogroup" aria-label={t('runtimeConfig.setupTask.cloud.targetLabel')}>
          {visibleTargets.map((target) => {
            const key = runtimeSetupCloudTargetKey(target);
            const ready = target.state === 'ready';
            const selected = selectedTargetKey === key;
            const verificationState = target.verificationState === 'verified' ? 'verified' : 'unverified';
            const verified = verificationState === 'verified';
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
                    <StatusBadge tone={verified ? 'success' : 'neutral'} shape="soft">
                      {t(verified ? 'runtimeConfig.cloudWorkspace.verificationVerified' : 'runtimeConfig.cloudWorkspace.verificationUnverified')}
                    </StatusBadge>
                    <StatusBadge tone="neutral" shape="soft">
                      {t(targetSourceLabelKey(target.target.targetSource))}
                    </StatusBadge>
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
      <div className="space-y-4 px-1 pt-1">
      <div className="flex flex-wrap items-center justify-between gap-4">
      {selectedTarget ? (
        <p className="min-w-0 break-words text-sm font-medium text-[var(--nimi-text-primary)]" data-testid="runtime-setup-cloud-selected" aria-live="polite">
          {t('runtimeConfig.setupTask.cloud.selectedModel', { defaultValue: 'Selected model: {{model}}', model: selectedTarget.label })}
        </p>
      ) : <p className="text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.setupTask.cloud.chooseBeforeSave', { defaultValue: 'Select a model before saving.' })}</p>}
      {!props.selectionOnly ? (
        <Button
          tone="primary"
          className="max-w-full whitespace-normal text-center"
          loading={busy}
          disabled={!selectedTargetReady}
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
    </div>
  );
}

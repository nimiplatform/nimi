import { useMemo, useState } from 'react';
import { Button, SelectField, StatusBadge, TextField } from '@nimiplatform/kit/ui';
import type { TFunction } from 'i18next';
import type { ConnectorSVGAuthorUpdate, ProviderCatalogEntry } from '@nimiplatform/sdk/runtime/wire-types';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import type { ApiConnector } from './runtime-config-state-types.js';
import type { ConnectorModelInfo } from './runtime-config-connector-sdk-service.js';
import { useRuntimeConfigConnectorSdk } from './runtime-config-connector-sdk-context.js';
import {
  extractNimiExecutionDiagnostic,
  formatNimiExecutionDiagnosticSummary,
  isOpenAICompatibleProviderId,
} from './runtime-config-error-diagnostic.js';

const WIRE_DIALECT_DEFAULT_SENTINEL = '__capability_default__';

function normalizeProviderKey(provider: string | undefined): string {
  return (provider ?? '').trim().toLowerCase().replaceAll('-', '_');
}

// @nimi-authority: rule.nimi.runtime.ai-provider.openai-svg-author
export function CloudSVGAuthor({
  connector,
  providerCatalogEntry,
  disabled,
  onSaved,
  t,
}: {
  connector: ApiConnector;
  providerCatalogEntry?: ProviderCatalogEntry | null;
  disabled: boolean;
  onSaved: (value: ApiConnector) => void;
  t: TFunction;
}) {
  const sdk = useRuntimeConfigConnectorSdk();
  const [editing, setEditing] = useState(false);
  const [busyAction, setBusyAction] = useState<'begin' | 'refresh' | 'save' | 'remove' | null>(null);
  const busy = busyAction !== null;
  const [models, setModels] = useState<ConnectorModelInfo[]>([]);
  const [loadedCatalogEntry, setLoadedCatalogEntry] = useState<ProviderCatalogEntry | null>(null);
  const [providerModelId, setProviderModelId] = useState('');
  const [wireDialect, setWireDialect] = useState('');
  const [wireDialectOpen, setWireDialectOpen] = useState(false);
  const [error, setError] = useState('');
  const [diagnostic, setDiagnostic] = useState('');

  const resolvedCatalogEntry = providerCatalogEntry ?? loadedCatalogEntry;

  async function begin() {
    setBusyAction('begin');
    setError('');
    setDiagnostic('');
    try {
      const [candidates, catalog] = await Promise.all([
        sdk.sdkListConnectorModelDescriptors(connector.id, { mode: 'snapshot' }),
        providerCatalogEntry === undefined && typeof sdk.sdkListProviderCatalog === 'function'
          ? sdk.sdkListProviderCatalog().catch(() => [] as ProviderCatalogEntry[])
          : Promise.resolve([] as ProviderCatalogEntry[]),
      ]);
      const textCandidates = candidates.filter((model) => model.capabilities.includes('text.generate'));
      setModels(textCandidates);
      if (providerCatalogEntry === undefined && catalog.length > 0) {
        const providerKey = normalizeProviderKey(connector.provider);
        setLoadedCatalogEntry(
          catalog.find((entry) => normalizeProviderKey(entry.provider) === providerKey) ?? null,
        );
      }
      const savedModelId = connector.svgAuthor?.providerModelId?.trim() ?? '';
      const matched = textCandidates.find((model) => model.providerModelId === savedModelId);
      const defaultDialect = matched?.defaultWireDialectByCapability['text.generate']?.trim() ?? '';
      const initialDialect = connector.svgAuthor?.wireDialect?.trim() || defaultDialect;
      setProviderModelId(savedModelId || matched?.providerModelId || '');
      setWireDialect(initialDialect);
      setWireDialectOpen(
        isOpenAICompatibleProviderId(connector.provider)
        || Boolean(initialDialect && initialDialect !== defaultDialect),
      );
      setEditing(true);
    } catch (cause) {
      setError(t('runtimeConfig.svgAuthor.loadFailed'));
      setDiagnostic(formatNimiExecutionDiagnosticSummary(extractNimiExecutionDiagnostic(cause), { includeUpstreamMessage: false }));
    } finally {
      setBusyAction(null);
    }
  }

  async function refreshLive() {
    setBusyAction('refresh');
    setError('');
    setDiagnostic('');
    try {
      const discovered = (await sdk.sdkListConnectorModelDescriptors(connector.id, { mode: 'live', forceRefresh: true }))
        .filter((model) => model.capabilities.length === 0 || model.capabilities.includes('text.generate'));
      setModels((current) => {
        const merged = new Map<string, ConnectorModelInfo>();
        for (const item of current) merged.set(item.providerModelId, item);
        for (const item of discovered) merged.set(item.providerModelId, item);
        return [...merged.values()];
      });
    } catch (cause) {
      setError(t('runtimeConfig.svgAuthor.loadFailed'));
      setDiagnostic(formatNimiExecutionDiagnosticSummary(extractNimiExecutionDiagnostic(cause), { includeUpstreamMessage: false }));
    } finally {
      setBusyAction(null);
    }
  }

  async function save(change: ConnectorSVGAuthorUpdate['change']) {
    setBusyAction(change.oneofKind === 'remove' ? 'remove' : 'save');
    setError('');
    setDiagnostic('');
    try {
      const saved = await sdk.sdkUpdateConnector({ connectorId: connector.id, svgAuthor: { change } });
      if (!saved) throw new Error();
      onSaved(saved);
      setEditing(false);
    } catch (cause) {
      setError(t('runtimeConfig.svgAuthor.saveFailed'));
      setDiagnostic(formatNimiExecutionDiagnosticSummary(extractNimiExecutionDiagnostic(cause), { includeUpstreamMessage: false }));
    } finally {
      setBusyAction(null);
    }
  }

  const trimmedModelId = providerModelId.trim();
  const chosen = models.find((model) => model.providerModelId === trimmedModelId);
  const dialectOptions = useMemo(() => {
    const ordered = new Set<string>();
    const defaultDialect = chosen?.defaultWireDialectByCapability['text.generate']?.trim();
    if (defaultDialect) ordered.add(defaultDialect);
    for (const entry of chosen?.selectableDialects ?? []) {
      if (entry.capabilityContract !== 'text.generate') continue;
      for (const dialect of entry.wireDialects) {
        const trimmed = dialect.trim();
        if (trimmed) ordered.add(trimmed);
      }
    }
    const catalogDefaultDialect = resolvedCatalogEntry?.defaultWireDialectByCapability['text.generate']?.trim();
    if (catalogDefaultDialect) ordered.add(catalogDefaultDialect);
    for (const entry of resolvedCatalogEntry?.selectableDialects ?? []) {
      if (entry.capabilityContract !== 'text.generate') continue;
      for (const dialect of entry.wireDialects) {
        const trimmed = dialect.trim();
        if (trimmed) ordered.add(trimmed);
      }
    }
    if (wireDialect.trim()) ordered.add(wireDialect.trim());
    return [...ordered];
  }, [chosen, resolvedCatalogEntry, wireDialect]);

  const effectiveWireDialect = wireDialect.trim() || chosen?.defaultWireDialectByCapability['text.generate']?.trim() || '';
  const verificationState = chosen?.verificationState ?? (trimmedModelId ? 'unverified' : undefined);
  const canRefreshLive = resolvedCatalogEntry ? resolvedCatalogEntry.supportsLiveDiscovery : true;

  return (
    <DesktopRecessedWell as="section" padding="md" className="space-y-3" data-testid="cloud-svg-author">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--nimi-text-primary)]">{t('runtimeConfig.svgAuthor.title')}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--nimi-text-secondary)]">
            <span>{connector.svgAuthor?.providerModelId ?? t('runtimeConfig.svgAuthor.unconfigured')}</span>
            {connector.svgAuthor?.wireDialect ? (
              <StatusBadge tone="neutral" shape="soft" data-testid="cloud-svg-author-saved-dialect">
                {connector.svgAuthor.wireDialect}
              </StatusBadge>
            ) : null}
          </div>
        </div>
        {!editing ? (
          <Button
            size="sm"
            tone="secondary"
            loading={busyAction === 'begin'}
            disabled={disabled || (busy && busyAction !== 'begin')}
            onClick={() => void begin()}
          >
            {t('runtimeConfig.svgAuthor.configure')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-[var(--nimi-text-muted)]">{t('runtimeConfig.svgAuthor.description')}</p>
      {editing ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <SelectField
                aria-label={t('runtimeConfig.svgAuthor.model')}
                value={chosen ? chosen.providerModelId : 'unselected'}
                disabled={disabled || busy}
                options={[
                  { value: 'unselected', label: t('runtimeConfig.svgAuthor.choose') },
                  ...models.map((model) => ({
                    value: model.providerModelId,
                    label: model.modelLabel && model.modelLabel !== model.providerModelId
                      ? `${model.modelLabel} (${model.providerModelId})`
                      : model.providerModelId,
                  })),
                ]}
                onValueChange={(value) => {
                  if (value === 'unselected') {
                    setProviderModelId('');
                    setWireDialect('');
                    return;
                  }
                  const nextModel = models.find((model) => model.providerModelId === value);
                  setProviderModelId(value);
                  setWireDialect(nextModel?.defaultWireDialectByCapability['text.generate'] ?? '');
                }}
              />
            </div>
            {canRefreshLive ? (
              <Button
                size="sm"
                tone="secondary"
                data-testid="cloud-svg-author-refresh-live"
                loading={busyAction === 'refresh'}
                disabled={disabled || (busy && busyAction !== 'refresh')}
                onClick={() => void refreshLive()}
              >
                {busyAction === 'refresh'
                  ? t('runtimeConfig.svgAuthor.refreshingLive')
                  : t('runtimeConfig.svgAuthor.refreshLive')}
              </Button>
            ) : null}
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`cloud-svg-author-model-id:${connector.id}`}
                className="text-xs font-medium text-[var(--nimi-text-secondary)]"
              >
                {t('runtimeConfig.svgAuthor.customModelId')}
              </label>
              {verificationState ? (
                <StatusBadge
                  tone={verificationState === 'verified' ? 'success' : 'warning'}
                  shape="soft"
                  data-testid="cloud-svg-author-verification"
                >
                  {t(verificationState === 'verified'
                    ? 'runtimeConfig.cloudWorkspace.verificationVerified'
                    : 'runtimeConfig.cloudWorkspace.verificationUnverified')}
                </StatusBadge>
              ) : null}
            </div>
            <TextField
              id={`cloud-svg-author-model-id:${connector.id}`}
              data-testid="cloud-svg-author-model-id"
              aria-label={t('runtimeConfig.svgAuthor.customModelId')}
              disabled={disabled || busy}
              placeholder={t('runtimeConfig.svgAuthor.customModelIdPlaceholder')}
              value={providerModelId}
              onChange={(event) => {
                const nextId = event.currentTarget.value;
                setProviderModelId(nextId);
                const matched = models.find((model) => model.providerModelId === nextId.trim());
                if (matched?.defaultWireDialectByCapability['text.generate']) {
                  setWireDialect(matched.defaultWireDialectByCapability['text.generate']);
                }
              }}
            />
          </div>
          <details
            className="rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3 text-xs"
            open={wireDialectOpen}
            onToggle={(event) => setWireDialectOpen(event.currentTarget.open)}
            data-testid="cloud-svg-author-wire-dialect-advanced"
          >
            <summary className="cursor-pointer font-medium text-[var(--nimi-text-secondary)]">
              {t('runtimeConfig.svgAuthor.wireDialectAdvanced')}
            </summary>
            <div className="mt-2 space-y-2">
              <SelectField
                aria-label={t('runtimeConfig.svgAuthor.wireDialect')}
                value={wireDialect.trim() || WIRE_DIALECT_DEFAULT_SENTINEL}
                disabled={disabled || busy}
                options={[
                  { value: WIRE_DIALECT_DEFAULT_SENTINEL, label: t('runtimeConfig.svgAuthor.wireDialectDefault') },
                  ...dialectOptions.map((dialect) => ({ value: dialect, label: dialect })),
                ]}
                onValueChange={(value) => setWireDialect(value === WIRE_DIALECT_DEFAULT_SENTINEL ? '' : value)}
              />
              <TextField
                data-testid="cloud-svg-author-wire-dialect"
                aria-label={t('runtimeConfig.svgAuthor.wireDialect')}
                disabled={disabled || busy}
                placeholder="openai.responses"
                value={wireDialect}
                onChange={(event) => setWireDialect(event.currentTarget.value)}
              />
              <p className="text-[var(--nimi-text-muted)]">{t('runtimeConfig.svgAuthor.wireDialectHint')}</p>
            </div>
          </details>
          <p className="text-xs text-[var(--nimi-text-muted)]">{t('runtimeConfig.svgAuthor.availability')}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={busyAction === 'save'}
              disabled={disabled || (busy && busyAction !== 'save') || !trimmedModelId}
              onClick={() => {
                if (trimmedModelId) {
                  void save({
                    oneofKind: 'author',
                    author: {
                      providerModelId: trimmedModelId,
                      wireDialect: effectiveWireDialect,
                    },
                  });
                }
              }}
            >
              {t('runtimeConfig.svgAuthor.save')}
            </Button>
            <Button size="sm" tone="ghost" disabled={busy} onClick={() => setEditing(false)}>
              {t('runtimeConfig.svgAuthor.cancel')}
            </Button>
            {connector.svgAuthor ? (
              <Button
                size="sm"
                tone="ghost"
                loading={busyAction === 'remove'}
                disabled={disabled || (busy && busyAction !== 'remove')}
                onClick={() => void save({ oneofKind: 'remove', remove: true })}
              >
                {t('runtimeConfig.svgAuthor.remove')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="text-xs text-[var(--nimi-status-danger)]">
          <p>{error}</p>
          {diagnostic ? <p className="mt-1 break-all font-mono text-[var(--nimi-text-muted)]">{diagnostic}</p> : null}
        </div>
      ) : null}
    </DesktopRecessedWell>
  );
}

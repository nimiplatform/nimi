import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchField, SelectField, StatusBadge } from '@nimiplatform/kit/ui';
import { normalizeNimiRuntimeReasonCode, type NimiRuntimeConnectorCatalogEntry } from '@nimiplatform/sdk/runtime';
import { asNimiError } from '@nimiplatform/sdk/types';
import { useAppStore } from '../../app-shell/providers/app-store.js';
import { useRuntimeConfigConnectorSdk } from './runtime-config-connector-sdk-context.js';
import { Button } from './runtime-config-page-cloud-primitives.js';
import type { ApiConnector } from './runtime-config-state-types.js';
import { displayRuntimeConfigCapabilityLabel } from './runtime-config-capability-labels.js';
import {
  extractNimiExecutionDiagnostic,
  formatNimiExecutionDiagnosticSummary,
} from './runtime-config-error-diagnostic.js';

type CatalogRead = {
  key: string;
  rows: readonly NimiRuntimeConnectorCatalogEntry[];
  loaded: boolean;
  loading: boolean;
  error: string;
  diagnostic: string;
};

function targetSourceLabelKey(source: NimiRuntimeConnectorCatalogEntry['targetSource']): string | null {
  switch (source) {
    case 'catalog':
      return 'runtimeConfig.cloudWorkspace.sourceCatalog';
    case 'discovered':
      return 'runtimeConfig.cloudWorkspace.sourceDiscovered';
    case 'direct':
      return 'runtimeConfig.cloudWorkspace.sourceDirect';
    default:
      return null;
  }
}

// @nimi-authority: rule.nimi.desktop.ai-consumption.cloud-services-workspace
export function CloudConnectorCatalog({ connector, supportsLiveDiscovery = false, onConfigure }: {
  connector: ApiConnector;
  supportsLiveDiscovery?: boolean;
  onConfigure?: (entry: NimiRuntimeConnectorCatalogEntry) => void;
}) {
  const { t } = useTranslation();
  const sdk = useRuntimeConfigConnectorSdk();
  const account = useAppStore(state => JSON.stringify([state.auth.status, state.auth.authorizationRevision, state.auth.user?.id]));
  const key = JSON.stringify([account, connector.id, connector.configurationVersion, connector.managementStatus, connector.hasCredential]);
  const [read, setRead] = useState<CatalogRead>({ key: '', rows: [], loaded: false, loading: true, error: '', diagnostic: '' });
  const [reload, setReload] = useState(0);
  const requestedModeRef = useRef<'snapshot' | 'live'>('snapshot');
  const [query, setQuery] = useState('');
  const [capability, setCapability] = useState('');
  const [limit, setLimit] = useState(20);
  const canLiveDiscovery = supportsLiveDiscovery === true;
  useEffect(() => { setQuery(''); setCapability(''); setLimit(20); }, [key]);
  useEffect(() => {
    let current = true;
    const mode = canLiveDiscovery && requestedModeRef.current === 'live' ? 'live' : 'snapshot';
    requestedModeRef.current = 'snapshot';
    setRead(previous => ({
      key,
      rows: previous.key === key ? previous.rows : [],
      loaded: previous.key === key && previous.loaded,
      loading: true,
      error: '',
      diagnostic: '',
    }));
    const listOptions = mode === 'live'
      ? { mode: 'live' as const, forceRefresh: true }
      : { mode: 'snapshot' as const };
    void sdk.sdkListConnectorCatalog(connector.id, listOptions).then(rows => {
      if (current) setRead({ key, rows, loaded: true, loading: false, error: '', diagnostic: '' });
    }, error => {
      if (!current) return;
      const reason = normalizeNimiRuntimeReasonCode(asNimiError(error).reasonCode) || 'RUNTIME_CALL_FAILED';
      const diagnostic = formatNimiExecutionDiagnosticSummary(
        extractNimiExecutionDiagnostic(error),
        { includeUpstreamMessage: false },
      );
      setRead(previous => ({ ...previous, loading: false, error: reason, diagnostic }));
    });
    return () => { current = false; };
  }, [sdk, key, connector.id, reload, canLiveDiscovery]);
  const visible = read.key === key ? read : { key, rows: [], loaded: false, loading: true, error: '', diagnostic: '' };
  const capabilities = [...new Set(visible.rows.flatMap(row => row.capabilities))];
  const filtered = visible.rows.filter(row => (!capability || row.capabilities.includes(capability))
    && `${row.modelLabel} ${row.providerModelId} ${row.capabilities.map(value => `${value} ${displayRuntimeConfigCapabilityLabel(value, t)}`).join(' ')}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className="p-4" data-testid="cloud-model-catalog" aria-busy={visible.loading}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="desktop-module-section-title">{t('runtimeConfig.cloudWorkspace.catalogTitle')}
        {visible.loaded && !visible.error ? <span className="ml-2 text-sm font-normal text-[var(--nimi-text-muted)]">{visible.rows.length}</span> : null}
      </h2>
      {canLiveDiscovery || visible.error ? (
        <Button
          size="sm"
          variant="ghost"
          loading={visible.loading}
          onClick={() => {
            requestedModeRef.current = canLiveDiscovery ? 'live' : 'snapshot';
            setReload(value => value + 1);
          }}
        >
          {t('runtimeConfig.cloudWorkspace.reloadCatalog')}
        </Button>
      ) : null}
    </div>
    <p className="mt-1 text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.cloudWorkspace.catalogIntro')}</p>
    {visible.loaded && visible.rows.length > 0 ? <div className="mt-5 flex flex-wrap items-center gap-3">
      <div className="min-w-0 flex-1"><SearchField value={query} onChange={event => { setQuery(event.target.value); setLimit(20); }}
        onClear={() => { setQuery(''); setLimit(20); }} clearLabel={t('Common.clear')}
        aria-label={t('runtimeConfig.cloudWorkspace.searchModels')} placeholder={t('runtimeConfig.cloudWorkspace.searchModels')} /></div>
      {capabilities.length > 1 ? (
        <SelectField
          aria-label={t('runtimeConfig.cloudWorkspace.filterCapability')}
          className="w-auto min-w-44 max-w-full"
          value={capability || '__all__'}
          onValueChange={(nextValue) => {
            setCapability(nextValue === '__all__' ? '' : nextValue);
            setLimit(20);
          }}
          options={[
            { value: '__all__', label: t('runtimeConfig.cloudWorkspace.allCapabilities') },
            ...capabilities.map((value) => ({
              value,
              label: displayRuntimeConfigCapabilityLabel(value, t),
            })),
          ]}
        />
      ) : null}
      {query || capability ? <Button size="sm" variant="ghost" onClick={() => { setQuery(''); setCapability(''); setLimit(20); }}>{t('runtimeConfig.cloudWorkspace.clearFilters')}</Button> : null}
    </div> : null}
    <div aria-live="polite" className="mt-3 text-sm text-[var(--nimi-text-secondary)]">
      {visible.loading ? <p>{t(visible.loaded ? 'runtimeConfig.cloudWorkspace.refreshingCatalog' : 'Common.loading')}</p> : null}
      {visible.error ? (
        <div role="alert">
          <p>{t(visible.loaded ? 'runtimeConfig.cloudWorkspace.catalogStale' : 'runtimeConfig.cloudWorkspace.catalogFailed')}</p>
          <p className="mt-1 font-mono text-xs">{visible.error}</p>
          {visible.diagnostic ? <p className="mt-1 break-all font-mono text-xs text-[var(--nimi-text-muted)]">{visible.diagnostic}</p> : null}
        </div>
      ) : null}
      {visible.loaded && !visible.error && !visible.rows.length ? <p>{t('runtimeConfig.cloudWorkspace.catalogEmpty')}</p> : null}
      {visible.loaded && visible.rows.length > 0 && !filtered.length ? <p>{t('runtimeConfig.setupTask.cloud.noSearchMatches')}</p> : null}
    </div>
    {filtered.length ? <ul className="mt-4 divide-y divide-[var(--nimi-border-subtle)]">
      {filtered.slice(0, limit).map(row => {
        const sourceKey = targetSourceLabelKey(row.targetSource);
        const verified = row.verificationState === 'verified';
        const hasContextWindow = typeof row.contextWindowTokens === 'number'
          && Number.isSafeInteger(row.contextWindowTokens)
          && row.contextWindowTokens > 0;
        return (
          <li key={`${row.provider}:${row.providerModelId}`} className="flex flex-wrap items-center justify-between gap-4 py-4" data-testid={`cloud-model:${row.providerModelId}`}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="break-words text-sm font-medium text-[var(--nimi-text-primary)]">{row.modelLabel}</p>
                {row.verificationState ? (
                  <StatusBadge tone={verified ? 'success' : 'neutral'} shape="soft">
                    {t(verified ? 'runtimeConfig.cloudWorkspace.verificationVerified' : 'runtimeConfig.cloudWorkspace.verificationUnverified')}
                  </StatusBadge>
                ) : null}
                {sourceKey ? (
                  <StatusBadge tone="neutral" shape="soft">
                    {t(sourceKey)}
                  </StatusBadge>
                ) : null}
              </div>
              {row.modelLabel !== row.providerModelId ? <p className="mt-1 break-all font-mono text-xs text-[var(--nimi-text-muted)]">{row.providerModelId}</p> : null}
              <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">
                {row.capabilities.length ? row.capabilities.map(item => displayRuntimeConfigCapabilityLabel(item, t)).join(' · ') : t('runtimeConfig.cloudWorkspace.capabilitiesUnknown')}
                {hasContextWindow ? ` · ${t('runtimeConfig.cloudWorkspace.contextWindow', { count: row.contextWindowTokens })}` : ''}
              </p>
              {!row.available ? <p className="mt-1 text-xs text-[var(--nimi-status-warning)]">{t('runtimeConfig.cloudWorkspace.unavailableInCatalog')}</p> : null}
            </div>
            {onConfigure ? <Button size="sm" variant="secondary" disabled={!row.available || connector.managementStatus === 'disabled'} onClick={() => onConfigure(row)}>{t('runtimeConfig.cloudWorkspace.configureUse')}</Button> : null}
          </li>
        );
      })}
    </ul> : null}
    {filtered.length > 20 ? <div className="mt-3 flex items-center justify-between gap-3 text-xs text-[var(--nimi-text-secondary)]"><span>{t('runtimeConfig.cloudWorkspace.showingModels', { shown: Math.min(limit, filtered.length), total: filtered.length })}</span>{limit < filtered.length ? <Button size="sm" variant="secondary" onClick={() => setLimit(value => value + 20)}>{t('runtimeConfig.cloudWorkspace.loadMore')}</Button> : null}</div> : null}
    <details className="mt-5 border-t border-[var(--nimi-border-subtle)] pt-4 text-xs leading-relaxed text-[var(--nimi-text-secondary)]"><summary className="cursor-pointer">{t('runtimeConfig.cloudWorkspace.catalogMeaning')}</summary><p className="mt-2">{t('runtimeConfig.cloudWorkspace.catalogScope')}</p></details>
  </section>;
}

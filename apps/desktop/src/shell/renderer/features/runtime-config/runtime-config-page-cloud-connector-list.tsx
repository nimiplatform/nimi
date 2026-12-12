import { nimiRuntimeConfigConnectorVendorLabel } from '@nimiplatform/sdk/runtime';
import { ActionMenu, Button, IconButton, Popover, PopoverContent, PopoverTrigger, ScrollArea, StatusBadge, Tooltip } from '@nimiplatform/kit/ui';
import {
  DesktopModuleSidebar,
  DesktopSidebarSearch,
  useDesktopModuleSidebarClose,
  type DesktopModuleSidebarHandle,
} from '../../components/desktop-module-sidebar.js';
import { Check, Funnel, History, Plus, SlidersHorizontal } from 'lucide-react';
import { useRef, useState } from 'react';
import { ProviderLogoTile } from '../../components/provider-logo-tile.js';
import { E2E_IDS } from '../../testability/e2e-ids';
import { endpointHost } from './runtime-config-page-cloud-primitives';
import type { RuntimeConfigState } from './runtime-config-state-types';

import { matchesConnectorCheck, type ConnectorCheckIdentity } from './runtime-config-connector-test-command.js';
import { humanizeConnectorError } from './runtime-config-connector-error-copy.js';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Connector = RuntimeConfigState['connectors'][number];
const CONNECTOR_FILTERS = ['all', 'attention', 'unchecked'] as const;
type ConnectorFilter = typeof CONNECTOR_FILTERS[number];

export type ConnectorPresentationState = 'healthy' | 'unchecked' | 'needs-credential' | 'attention' | 'disabled';

/** One reading of a connection's state shared by the list and the detail header. */
export function connectorPresentationState(connector: Pick<Connector, 'hasCredential' | 'status'> & Partial<Pick<Connector, 'managementStatus'>>): ConnectorPresentationState {
  if (connector.managementStatus === 'disabled') return 'disabled';
  if (!connector.hasCredential) return 'needs-credential';
  if (connector.status === 'healthy') return 'healthy';
  if (connector.status === 'idle') return 'unchecked';
  return 'attention';
}

function filterConnectors(connectors: Connector[], query: string, filter: ConnectorFilter): Connector[] {
  const search = query.trim().toLocaleLowerCase();
  return connectors.filter(connector => {
    const state = connectorPresentationState(connector);
    return `${connector.label} ${connector.vendor} ${connector.accountLabel ?? ''}`.toLocaleLowerCase().includes(search)
      && (filter === 'all' || filter === 'unchecked' && state === 'unchecked' || filter === 'attention' && ['attention', 'needs-credential', 'disabled'].includes(state));
  });
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r025
export function CloudConnectorStatus({ connector, checking = false, compact = false, t }: { connector: Connector; checking?: boolean; compact?: boolean; t: Translate }) {
  const state = connectorPresentationState(connector);
  const tone = checking || state === 'unchecked' || state === 'disabled' ? 'neutral' : state === 'healthy' ? 'success' : 'danger';
  const label = t(state === 'disabled' ? 'runtimeConfig.cloudWorkspace.disabled' : checking ? 'runtimeConfig.cloud.testing' : `runtimeConfig.product.${state === 'healthy' ? 'checkedBadge' : state === 'attention' ? 'attentionBadge' : state === 'needs-credential' ? 'credentialMissing' : 'uncheckedBadge'}`);
  if (compact) return <span className="flex items-center gap-1.5 text-xs text-[var(--nimi-text-secondary)]">
    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${tone === 'success' ? 'bg-[var(--nimi-status-success)]' : tone === 'danger' ? 'bg-[var(--nimi-status-danger)]' : 'bg-[var(--nimi-text-muted)]'}`} />
    {label}
  </span>;
  return <Tooltip placement="bottom" contentClassName="max-w-xs text-left" content={<div className="space-y-1.5">
    <p>{state === 'disabled' ? t('runtimeConfig.cloudWorkspace.disabledHelp') : checking ? t('runtimeConfig.cloud.testing') : state === 'healthy' ? t('runtimeConfig.product.connectionChecked')
      : state === 'needs-credential' ? t('runtimeConfig.product.connectionNeedsCredential')
        : state === 'unchecked' ? t('runtimeConfig.product.connectionUnchecked') : humanizeConnectorError(connector.lastDetail, t, 'check')}</p>
    {connector.lastCheckedAt ? <p>{t('runtimeConfig.product.lastConnectionCheck', { time: new Date(connector.lastCheckedAt).toLocaleString() })}</p> : null}
  </div>}>
    <span tabIndex={0} className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]" aria-label={label}>
      <StatusBadge tone={tone}>{label}</StatusBadge>
    </span>
  </Tooltip>;
}

/** The connection rail shares Home's module navigation geometry. */
export function CloudConnectorListPanel(props: {
  connectors: Connector[];
  defaultEndpointFor: (connector: Connector) => string;
  onSelectConnector: (connectorId: string) => Promise<boolean>;
  onAddConnector: () => void;
  onOpenHistory: () => void;
  selectedConnectorId: string;
  uncheckedCount: number;
  checkingConnector: ConnectorCheckIdentity | null;
  t: Translate;
}) {
  const { connectors, t, uncheckedCount } = props;
  const sidebarRef = useRef<DesktopModuleSidebarHandle>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ConnectorFilter>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const showUnchecked = filter === 'all' && !query.trim() && uncheckedCount > 0;
  const filterSummary = showUnchecked
    ? t('runtimeConfig.product.cloudSummaryUnchecked', { count: uncheckedCount })
    : t(`runtimeConfig.cloudWorkspace.filter.${filter}`);
  const visibleConnectors = filterConnectors(connectors, query, filter);
  const selectedConnector = connectors.find(connector => connector.id === props.selectedConnectorId);
  const selectedHidden = selectedConnector
    && !visibleConnectors.some(connector => connector.id === props.selectedConnectorId);
  const selectFilter = async (nextFilter: ConnectorFilter) => {
    const matches = filterConnectors(connectors, query, nextFilter);
    if (matches.length > 0 && !matches.some(connector => connector.id === props.selectedConnectorId)) {
      // The detail editor's leave guard must allow the selection before the
      // rail hides it; cancelling an edit departure preserves both panes.
      if (!await props.onSelectConnector(matches[0]!.id)) return;
    }
    setFilter(nextFilter);
  };
  return (
    <DesktopModuleSidebar ref={sidebarRef} label={t('runtimeConfig.nav.cloudServices')} selectionKey={props.selectedConnectorId}>
      {connectors.length > 0 ? (
        <DesktopSidebarSearch
          value={query}
          onValueChange={setQuery}
          clearLabel={t('Common.clear')}
          label={t('runtimeConfig.cloudWorkspace.searchConnections')}
          results={{ count: visibleConnectors.length, label: t('runtimeConfig.nav.cloudServices') }}
        >
          <Popover open={filterOpen} onOpenChange={setFilterOpen}>
            <Tooltip content={filterOpen ? undefined : `${t('runtimeConfig.cloudWorkspace.filterConnections')} · ${filterSummary}`} placement="right">
              <PopoverTrigger asChild>
                <IconButton
                  icon={filter !== 'all' ? <Funnel size={16} fill="currentColor" aria-hidden="true" /> : (
                    <>
                      <SlidersHorizontal size={16} aria-hidden="true" />
                      {showUnchecked && (
                        <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 min-w-3.5 rounded-full bg-[var(--nimi-status-warning-soft-bg)] px-1 text-[10px] leading-3.5 tabular-nums text-[var(--nimi-status-warning-soft-text)]">
                          {uncheckedCount}
                        </span>
                      )}
                    </>
                  )}
                  active={filter !== 'all'}
                  size="sm"
                  aria-label={t('runtimeConfig.cloudWorkspace.filterConnections')}
                  aria-description={filterSummary}
                  className="relative h-8 w-8 rounded-[var(--nimi-radius-sm)]"
                />
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="start" side="right" sideOffset={12} className="p-1">
              {showUnchecked && (
                <p className="px-3 py-1.5 text-xs text-[var(--nimi-text-muted)]">{filterSummary}</p>
              )}
              <ActionMenu
                ariaLabel={t('runtimeConfig.cloudWorkspace.filterConnections')}
                onRequestClose={() => setFilterOpen(false)}
                items={CONNECTOR_FILTERS.map(id => ({
                  id,
                  label: t(`runtimeConfig.cloudWorkspace.filter.${id}`),
                  trailingIcon: id === filter ? <Check className="h-4 w-4" aria-hidden="true" /> : undefined,
                  onSelect: () => { void selectFilter(id); },
                }))}
              />
            </PopoverContent>
          </Popover>
        </DesktopSidebarSearch>
      ) : null}
      <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block" contentClassName="desktop-sidebar__body min-w-0">
        {connectors.length === 0 ? (
          <p className="px-2 py-4 text-xs text-[var(--nimi-text-muted)]" data-testid="cloud-sidebar-empty">
            {t('runtimeConfig.product.cloudEmptyTitle')}
          </p>
        ) : null}
        {connectors.length > 0 && !visibleConnectors.length ? <p className="px-2 py-4 text-sm text-[var(--nimi-text-muted)]">{t('runtimeConfig.cloudWorkspace.noConnectionsMatch')}</p> : null}
        <div className="desktop-sidebar__items" role="list" aria-label={t('runtimeConfig.product.yourConnections', { count: connectors.length })}>
          {visibleConnectors.map((connector) => (
            <CloudConnectorRow
              key={connector.id}
              active={connector.id === props.selectedConnectorId}
              connector={connector}
              checking={matchesConnectorCheck(props.checkingConnector, connector)}
              duplicateLabel={connectors.some(other => other.id !== connector.id && other.label.trim().toLocaleLowerCase() === connector.label.trim().toLocaleLowerCase())}
              showEndpoint={!props.defaultEndpointFor(connector)
                || connector.endpoint.replace(/\/+$/, '') !== props.defaultEndpointFor(connector).replace(/\/+$/, '')
                || connectors.some((other) => other.id !== connector.id && other.label.trim().toLowerCase() === connector.label.trim().toLowerCase())}
              onSelectConnector={props.onSelectConnector}
              t={t}
            />
          ))}
        </div>
        {selectedHidden && (
          <p className="px-2 py-1.5 text-xs leading-5 text-[var(--nimi-text-secondary)]">
            {t('runtimeConfig.cloudWorkspace.selectedHidden', { name: selectedConnector.label })}{' '}
            <button className="underline" onClick={() => { setQuery(''); setFilter('all'); }}>{t('runtimeConfig.cloudWorkspace.clearFilters')}</button>
          </p>
        )}
      </ScrollArea>
      <div className="desktop-sidebar__footer border-t border-[var(--nimi-border-subtle)]">
        <Button
          tone="primary"
          size="sm"
          fullWidth
          className="justify-start"
          leadingIcon={<Plus size={14} aria-hidden="true" />}
          onClick={() => {
            sidebarRef.current?.close();
            props.onAddConnector();
          }}
        >
          {t('runtimeConfig.cloud.addConnector')}
        </Button>
        <Button
          tone="ghost"
          size="sm"
          fullWidth
          className="justify-start"
          leadingIcon={<History size={14} aria-hidden="true" />}
          onClick={() => {
            sidebarRef.current?.close();
            props.onOpenHistory();
          }}
        >
          {t('runtimeConfig.cloudWorkspace.historyTitle')}
        </Button>
      </div>
    </DesktopModuleSidebar>
  );
}

function CloudConnectorRow(props: {
  active: boolean;
  connector: Connector;
  checking?: boolean;
  duplicateLabel: boolean;
  showEndpoint: boolean;
  onSelectConnector: (connectorId: string) => Promise<boolean>;
  t: Translate;
}) {
  const { active, connector, t } = props;
  const closeSidebar = useDesktopModuleSidebarClose();
  const vendorLabel = nimiRuntimeConfigConnectorVendorLabel(connector.vendor);
  const host = connector.endpoint ? endpointHost(connector.endpoint) : '';
  const subtitle = [
    vendorLabel.toLowerCase() !== connector.label.toLowerCase() ? vendorLabel : '',
    props.showEndpoint ? host : '',
  ].filter(Boolean).join(' · ');
  return (
    <div
      role="listitem"
      className="desktop-sidebar__row group relative transition-colors"
      data-active={active}
    >
      <button
        type="button"
        data-sidebar-result
        onClick={() => {
          void props.onSelectConnector(connector.id).then((allowed) => {
            if (allowed) closeSidebar();
          });
        }}
        aria-current={active ? 'page' : undefined}
        className="desktop-sidebar__control flex w-full min-w-0 items-center gap-2.5 rounded-lg text-left"
      >
        <ProviderLogoTile provider={connector.provider || connector.vendor} label={vendorLabel} size="sm" className="desktop-sidebar__icon" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="desktop-sidebar__label min-w-0 text-[var(--nimi-text-primary)]" title={connector.label}>{connector.label}</span>
            <CloudConnectorScopeBadge connector={connector} t={t} />
          </span>
          {subtitle ? <span className="mt-0.5 block truncate text-xs text-[var(--nimi-text-muted)]">{subtitle}</span> : null}
          {props.duplicateLabel ? <span className="mt-1 block break-all font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">{connector.id}</span> : null}
          <span className="mt-1 block"><CloudConnectorStatus connector={connector} checking={props.checking} compact t={t} /></span>
        </span>
      </button>
    </div>
  );
}

function CloudConnectorScopeBadge(props: {
  connector: Connector;
  t: Translate;
}) {
  const { connector, t } = props;
  if (connector.scope === 'runtime-system') {
    return (
      <span
        data-testid={E2E_IDS.runtimeConnectorScopeBadge(connector.id)}
        className="shrink-0 rounded-full bg-[var(--nimi-status-neutral-soft-bg)] px-1.5 py-0.5 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-status-neutral-soft-text)]"
      >
        {t('runtimeConfig.cloud.runtimeSystem', { defaultValue: 'runtime managed' })}
      </span>
    );
  }
  if (connector.scope === 'machine-global') {
    return (
      <span
        data-testid={E2E_IDS.runtimeConnectorScopeBadge(connector.id)}
        className="shrink-0 rounded-full bg-[var(--nimi-status-info-soft-bg)] px-1.5 py-0.5 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-status-info-soft-text)]"
      >
        {t('runtimeConfig.cloud.machineGlobal', { defaultValue: 'machine global' })}
      </span>
    );
  }
  if (connector.isDraft) {
    return (
      <span className="shrink-0 rounded-full bg-[var(--nimi-status-warning-soft-bg)] px-1.5 py-0.5 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-status-warning-soft-text)]">
        {t('runtimeConfig.cloud.draft', { defaultValue: 'draft' })}
      </span>
    );
  }
  return null;
}

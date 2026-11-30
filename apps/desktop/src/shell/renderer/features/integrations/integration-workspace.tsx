import { Blocks, Clock3, KeyRound, SearchX } from 'lucide-react';
import { Button, ScrollArea, SearchField } from '@nimiplatform/kit/ui';
import { DesktopModuleSidebar, type DesktopModuleSidebarHandle } from '../../components/desktop-module-sidebar.js';
import { useTranslation } from 'react-i18next';
import { useRef, useState } from 'react';
import type { NimiIntegrationTarget } from '@nimiplatform/sdk/app';

export const INTEGRATION_SERVICES = [
  'feishu',
  'weixin',
  'qq-official',
  'telegram',
  'mcp',
  'onebot-v11',
  'app',
] as const;
export type IntegrationTab = 'permissions' | 'calls' | 'settings';

export function serviceLabel(kind: string, t: (key: string, options?: { defaultValue: string }) => string) {
  return kind === 'app'
    ? t('Integrations.appProvided')
    : t(`Integrations.adapters.${kind}`, { defaultValue: kind });
}

// Vendored official marks; sources are listed alongside the assets.
const SERVICE_LOGOS: Readonly<Record<string, string>> = {
  feishu: './integration-logos/feishu.svg',
  weixin: './integration-logos/weixin.png',
  'qq-official': './integration-logos/qq-official.png',
  telegram: './integration-logos/telegram.svg',
  mcp: './integration-logos/mcp.svg',
  'onebot-v11': './integration-logos/onebot-v11.png',
};

// Monochrome black marks invert under dark scheme for legible contrast;
// full-color brand marks render as-is.
const MONOCHROME_SERVICE_LOGOS: ReadonlySet<string> = new Set(['mcp', 'onebot-v11']);

export function IntegrationServiceIcon({
  kind,
  large = false,
  frameless = false,
  className = '',
}: {
  kind: string;
  large?: boolean;
  frameless?: boolean;
  className?: string;
}) {
  const logo = SERVICE_LOGOS[kind];
  const monochrome = MONOCHROME_SERVICE_LOGOS.has(kind);
  const logoElement = logo ? (
    <img
      src={logo}
      alt=""
      aria-hidden="true"
      className={`object-contain ${large ? 'size-10' : 'size-6'}${monochrome ? ' [[data-nimi-scheme="dark"]_&]:invert [.dark_&]:invert' : ''}`}
    />
  ) : (
    <Blocks size={large ? 28 : 17} aria-hidden="true" />
  );
  if (frameless) {
    return (
      <span className={`inline-flex shrink-0 items-center justify-center ${logo ? '' : 'text-[var(--nimi-action-primary-bg)]'} ${className}`}>
        {logoElement}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${logo ? 'border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)]' : 'bg-[var(--nimi-surface-active)] text-[var(--nimi-action-primary-bg)]'} ${large ? 'size-14 rounded-2xl' : 'size-7 rounded-lg'} ${className}`}
    >
      {logoElement}
    </span>
  );
}

export function IntegrationSidebar({
  targets,
  selected,
  onSelect,
  disabled,
}: {
  targets: readonly NimiIntegrationTarget[];
  selected: string;
  onSelect: (kind: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const sidebarRef = useRef<DesktopModuleSidebarHandle>(null);
  const [query, setQuery] = useState('');
  const selectService = (kind: string) => {
    onSelect(kind);
    sidebarRef.current?.close();
  };
  // Retain Runtime kinds that are not represented by a built-in connection form.
  const services = [
    ...INTEGRATION_SERVICES,
    ...new Set(
      targets
        .map((target) => target.kind)
        .filter((kind) => !INTEGRATION_SERVICES.includes(kind as (typeof INTEGRATION_SERVICES)[number])),
    ),
  ];
  const visible = services.filter((kind) =>
    `${serviceLabel(kind, t)} ${kind}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const itemClass = 'desktop-sidebar__row flex w-full items-center text-left';
  return (
    <DesktopModuleSidebar ref={sidebarRef} label={t('Integrations.title')} selectionKey={selected} data-testid="integrations-sidebar">
      <div className="desktop-sidebar__header flex min-w-0 items-center justify-between gap-2">
        <h2 className="desktop-sidebar__title shrink-0 font-semibold text-[var(--nimi-text-primary)]">{t('Integrations.title')}</h2>
        <p className="min-w-0 text-right text-xs leading-4 text-[var(--nimi-text-secondary)]">
          {t('Integrations.serviceCount', { count: services.length })}
        </p>
      </div>
      <div className="desktop-sidebar__search">
        <SearchField
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery('')}
          clearLabel={t('Common.clear')}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setQuery('');
          }}
          placeholder={t('Integrations.searchServices')}
          aria-label={t('Integrations.searchServices')}
          className="min-w-0 flex-1"
        />
      </div>
      <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block" contentClassName="desktop-sidebar__body desktop-sidebar__items">
        {visible.map((kind) => {
          const count = targets.filter((target) => target.kind === kind).length;
          return (
            <button
              type="button"
              key={kind}
              data-testid={`integration-service-${kind}`}
              disabled={disabled}
              className={itemClass}
              data-active={selected === kind}
              aria-current={selected === kind ? 'page' : undefined}
              onClick={() => selectService(kind)}
            >
              <IntegrationServiceIcon kind={kind} className="desktop-sidebar__icon" />
              <span className="desktop-sidebar__label min-w-0 flex-1">{serviceLabel(kind, t)}</span>
              {count > 0 ? (
                <span className="text-xs tabular-nums text-[var(--nimi-text-muted)]">{count}</span>
              ) : null}
            </button>
          );
        })}
        {!visible.length ? (
          <div className="px-2 py-4 text-center text-xs text-[var(--nimi-text-muted)]">
            <SearchX size={18} className="mx-auto mb-2" />
            <p>{t('Integrations.noMatchingServices')}</p>
            <Button tone="ghost" size="sm" onClick={() => setQuery('')}>
              {t('Integrations.clearFilters')}
            </Button>
          </div>
        ) : null}
      </ScrollArea>
      <div className="desktop-sidebar__footer border-t border-[var(--nimi-border-subtle)]">
        <button
          type="button"
          data-testid="integration-all-permissions"
          className={itemClass}
          data-active={selected === 'all-permissions'}
          aria-current={selected === 'all-permissions' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => selectService('all-permissions')}
        >
          <KeyRound size={16} aria-hidden="true" />
          {t('Integrations.allPermissions')}
        </button>
        <button
          type="button"
          data-testid="integration-all-calls"
          className={itemClass}
          data-active={selected === 'all-calls'}
          aria-current={selected === 'all-calls' ? 'page' : undefined}
          disabled={disabled}
          onClick={() => selectService('all-calls')}
        >
          <Clock3 size={16} aria-hidden="true" />
          {t('Integrations.allCalls')}
        </button>
      </div>
    </DesktopModuleSidebar>
  );
}

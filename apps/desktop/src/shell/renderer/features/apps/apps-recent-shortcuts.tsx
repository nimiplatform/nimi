import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Download, Info, LoaderCircle, MoreHorizontal, X } from 'lucide-react';
import { ActionMenu, IconButton, Popover, PopoverContent, PopoverTrigger, type NimiMenuItem } from '@nimiplatform/kit/ui';
import { appName } from '@nimiplatform/storefront-ui';
import { storefrontImage, type StorefrontCard } from '@nimiplatform/storefront-ui/core';
import { zhiyuIcon } from '@nimiplatform/zhiyu/home/icon';
import {
  actionPlanForEntry,
  appsActionsLocked,
  pendingActionForEntry,
  type AppCardActionId,
  type AppsPendingAction,
} from './apps-card-actions.js';
import { appPackagePhaseLocaleKey, appRunTransition, appRunVisualState, installedFocusFailure } from './apps-card-fields.js';
import { AppArtworkIcon, AppSourceBadge } from './apps-card-visuals.js';
import { useAppsDownloads } from './apps-downloads-context.js';
import { packageJobKey } from './apps-downloads-observer.js';
import type { DesktopAppGroup } from './apps-entry-groups.js';
import { useAppEntryMenu } from './apps-entry-menu.js';
import { resolveEntryLocalizedName } from './apps-storefront.js';
import { BUNDLED_ZHIYU_APP_ID, isPackageJobActive } from './apps-unified-model.js';
import type { UnifiedAppResults } from './store/apps-unified-results.js';

const SHORTCUT_LIMIT = 6;

type ShortcutProps = {
  appId: string;
  displayName: string;
  iconUrl: string | null;
  testId: string;
  actionId: string;
  label: string;
  onOpen: () => void;
  onHide?: () => void;
  disabled?: boolean;
  running?: boolean;
  busy?: boolean;
  warning?: boolean;
  status?: ReactNode;
  menu?: ReactNode;
};

function Shortcut({ appId, displayName, iconUrl, testId, actionId, label, onOpen, onHide,
  disabled, running, busy, warning, status, menu }: ShortcutProps) {
  const { t } = useTranslation();
  const title = onHide ? t('Apps.unified.hideShortcut', { app: displayName }) : displayName + ' · ' + label;
  return (
    <div data-testid={testId} className="group/shortcut relative min-w-0 snap-start rounded-xl bg-[var(--nimi-surface-panel)] transition-colors hover:bg-[var(--nimi-surface-active)] focus-within:bg-[var(--nimi-surface-active)]">
      <button
        type="button"
        data-testid={onHide ? 'apps-hide-shortcut-' + appId : actionId}
        data-view-key={'recent-' + appId}
        title={title}
        aria-label={title}
        aria-busy={busy && !onHide}
        disabled={!onHide && disabled}
        onClick={onHide ?? onOpen}
        className="flex h-[60px] w-full min-w-0 items-center gap-2 rounded-xl px-2.5 text-left text-[13px] font-medium text-[var(--nimi-text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nimi-focus-ring-color)] disabled:opacity-60 @max-[900px]:gap-1.5 @max-[900px]:px-2 [@media(max-height:760px)]:h-[52px]"
      >
        <AppArtworkIcon appId={appId} displayName={displayName} iconUrl={iconUrl} size="sm"
          className="[@media(min-height:761px)]:size-9" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{displayName}</span>
          {!onHide && status ? <span className="block truncate text-[11px] leading-4 text-[var(--nimi-text-secondary)]">{status}</span> : null}
        </span>
        {onHide ? <X size={14} aria-hidden="true" /> : busy ? (
          <LoaderCircle size={14} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : warning ? (
          <AlertTriangle size={14} className="shrink-0 text-[var(--nimi-status-warning)]" aria-hidden="true" />
        ) : running ? (
          <span aria-hidden="true" className="absolute bottom-1.5 right-1.5 size-1.5 rounded-full bg-[var(--nimi-status-success)]" />
        ) : null}
      </button>
      {!onHide && menu ? (
        <div className="absolute right-0.5 top-0.5 rounded-lg bg-[var(--nimi-surface-active)] opacity-0 transition-opacity group-hover/shortcut:opacity-100 group-focus-within/shortcut:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:opacity-100">
          {menu}
        </div>
      ) : null}
    </div>
  );
}

function LocalShortcut({ group, pending, onAction, onHide }: {
  group: DesktopAppGroup;
  pending: readonly AppsPendingAction[];
  onAction: (action: AppCardActionId) => void;
  onHide?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const downloads = useAppsDownloads();
  const entry = group.primary;
  const { entryKey, sourceClass } = entry.identity;
  const displayName = resolveEntryLocalizedName(entry, i18n.language) || group.displayName;
  const activeAction = pendingActionForEntry(pending, entryKey);
  const actionsDisabled = appsActionsLocked(pending, group.appId);
  const { menuItems, confirmElement } = useAppEntryMenu({
    entry, actionsDisabled, activeAction, removePending: activeAction === 'remove', onAction,
  });
  const job = entry.packageJob;
  const items: NimiMenuItem[] = [...menuItems];
  if (job && downloads) {
    items.push({
      id: 'downloads', label: t('Apps.downloads.viewTask'),
      icon: <Download size={16} aria-hidden="true" />,
      onSelect: () => downloads.openDownloads(packageJobKey(job)),
    });
  }
  if (entry.aiConfigSummary?.issues.length || entry.aiConfigSummary?.healthPosture === 'unavailable') {
    items.push({ id: 'ai-config', label: t('Apps.aiConfig.openSettings'), onSelect: () => onAction('open-ai-config') });
  }
  const visual = appRunVisualState(entry.run?.state ?? null);
  const transition = appRunTransition(visual, activeAction);
  const primary = actionPlanForEntry(entry).primary?.id;
  const action = primary === 'launch' && !transition ? 'launch' : 'details';
  const phase = isPackageJobActive(job) ? appPackagePhaseLocaleKey(job) : null;
  const status = transition ? t('Apps.runState.' + transition)
    : primary === 'repair' ? t('Apps.unified.repairBadge')
    : phase ? t('Apps.phase.' + phase)
    : entry.catalogTarget?.policyBlocked ? t('Apps.state.blockedByPolicy')
    : installedFocusFailure(entry.run) ? t('Apps.focusFailed')
    : visual === 'failed' ? t('Apps.runState.failed')
    : null;
  const actionLabel = action === 'details' ? t('Apps.action.details')
    : visual === 'running' ? t('Apps.action.focus') : t('Apps.action.launch');
  const testId = 'apps-entry-' + entryKey;
  return (
    <>
      <Shortcut
        appId={group.appId}
        displayName={displayName}
        iconUrl={group.iconUrl}
        testId={testId}
        actionId={testId + '-' + (transition ?? action)}
        label={[status ?? (group.running && t('Apps.runState.running')), actionLabel].filter(Boolean).join(' · ')}
        running={group.running}
        busy={Boolean(activeAction || transition || phase)}
        warning={Boolean(status)}
        disabled={action === 'launch' && actionsDisabled}
        onOpen={() => onAction(action)}
        onHide={onHide}
        status={status ?? (group.entries.length > 1 || sourceClass === 'user_imported' || group.appId === BUNDLED_ZHIYU_APP_ID
          ? <AppSourceBadge source={sourceClass} variant="quiet" /> : null)}
        menu={(
          <Popover>
            <PopoverTrigger asChild>
              <IconButton size="sm" tone="ghost" icon={<MoreHorizontal size={15} />} className="size-6"
                data-testid={testId + '-menu'} aria-label={displayName + ' · ' + t('Apps.library.cardMenuLabel')} />
            </PopoverTrigger>
            <PopoverContent align="end" sideOffset={6} className="p-1">
              <ActionMenu items={items} ariaLabel={displayName} />
            </PopoverContent>
          </Popover>
        )}
      />
      {confirmElement}
    </>
  );
}

export function AppsRecentShortcuts({ groups, directory, web, pending, actionFor, onOpenProduct,
  onOpenBundled, bundledBusy, hidden, onHiddenChange }: {
  groups: readonly DesktopAppGroup[];
  directory?: Pick<UnifiedAppResults, 'productsById' | 'statusByAppId'>;
  web?: { readonly products: readonly StorefrontCard[]; readonly open: (url: string) => void };
  pending: readonly AppsPendingAction[];
  actionFor: (entryKey: string) => (action: AppCardActionId) => void;
  onOpenProduct: (product: StorefrontCard) => void;
  onOpenBundled: () => void;
  bundledBusy: boolean;
  hidden: readonly string[];
  onHiddenChange: (hidden: readonly string[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState(false);
  const shortcuts = new Map<string, ReactNode>();
  const add = (id: string, render: (onHide?: () => void) => ReactNode) => {
    if (shortcuts.size >= SHORTCUT_LIMIT || shortcuts.has(id) || hidden.includes(id)) return;
    shortcuts.set(id, render(editing ? () => onHiddenChange([...hidden, id]) : undefined));
  };
  const addGroup = (group: DesktopAppGroup) => add(group.appId, (onHide) => (
    <LocalShortcut key={group.primary.identity.entryKey} group={group} pending={pending}
      onAction={actionFor(group.primary.identity.entryKey)} onHide={onHide} />
  ));
  const addPublic = (product: StorefrontCard | undefined, open: () => void, bundled: boolean) => {
    const id = product?.app_id ?? BUNDLED_ZHIYU_APP_ID;
    const name = product ? appName(product, i18n.language) : t('Apps.bundled.zhiyu');
    add(id, (onHide) => (
      <Shortcut
        key={id}
        appId={id}
        displayName={name}
        iconUrl={product ? storefrontImage(product.media.icon, i18n.language).url : zhiyuIcon}
        testId={bundled ? 'apps-continue-bundled-zhiyu' : 'apps-continue-web-' + product?.slug}
        actionId={bundled ? 'apps-continue-open-zhiyu' : 'apps-continue-open-' + product?.slug}
        label={t(bundled ? 'Apps.bundled.openZhiyu' : 'Apps.store.web')}
        status={bundled ? null : t('Apps.unified.webBadge')}
        busy={bundled && bundledBusy}
        disabled={bundled && bundledBusy}
        onOpen={open}
        onHide={onHide}
        menu={product && (
          <IconButton size="sm" tone="ghost" className="size-6" icon={<Info size={14} />}
            aria-label={name + ' · ' + t('Apps.action.details')} onClick={() => onOpenProduct(product)} />
        )}
      />
    ));
  };
  for (const group of groups) if (group.active) addGroup(group);
  if (web) for (const product of web.products) {
    const url = directory?.statusByAppId.get(product.app_id)?.webUrl;
    if (url) addPublic(product, () => web.open(url), false);
  }
  for (const group of groups) if (!group.active) addGroup(group);
  const bundled = directory?.statusByAppId.get(BUNDLED_ZHIYU_APP_ID);
  if (bundled?.isBundledZhiyu && bundled.readyToOpen) {
    addPublic(directory?.productsById.get(BUNDLED_ZHIYU_APP_ID), onOpenBundled, true);
  }

  if (!shortcuts.size && !hidden.length) return null;
  return (
    <section data-testid="apps-home-recent" aria-label={t('Apps.unified.continueTitle')}
      className="min-w-0 border-b border-[var(--nimi-border-subtle)] pb-[18px] [@media(max-height:760px)]:pb-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold leading-6 text-[var(--nimi-text-primary)]">{t('Apps.unified.continueTitle')}</h2>
        <div className="flex items-center gap-3 text-[13px] text-[var(--nimi-text-secondary)]">
          {hidden.length > 0 && (
            <button type="button" className="hover:text-[var(--nimi-action-primary-bg)]" onClick={() => onHiddenChange([])}>
              {t('Apps.unified.restoreShortcuts')}
            </button>
          )}
          {(editing || shortcuts.size > 0) && (
            <button type="button" className="hover:text-[var(--nimi-action-primary-bg)]" aria-pressed={editing}
              onClick={() => setEditing(!editing)}>
              {t(editing ? 'Apps.unified.finishEditing' : 'Apps.unified.editShortcuts')}
            </button>
          )}
        </div>
      </div>
      {editing && <p className="mt-1 text-xs text-[var(--nimi-text-secondary)]">{t('Apps.unified.editHint')}</p>}
      {shortcuts.size > 0 && (
        <div className="mt-2.5 grid snap-x grid-flow-col auto-cols-[max(116px,calc((100%_-_45px)/6))] gap-[9px] overflow-x-auto [@media(max-height:760px)]:mt-1.5">
          {Array.from(shortcuts.values())}
        </div>
      )}
    </section>
  );
}

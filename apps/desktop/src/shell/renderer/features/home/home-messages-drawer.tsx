import { Button, OverlayShell, ScrollArea } from '@nimiplatform/kit/ui';
import { ArrowRight, Bell } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useHomeExecutionNotificationControls,
  type ExecutionNoticeAppArtworkResolver,
} from './execution-notices.js';
import { HomeAttentionStrip, type HomeAttentionStripProps } from './home-attention-strip.js';
import type { HomeMessageCardContext } from './home-message-card.js';
import { HomeMessagesColumn, pendingSummary } from './home-messages-column.js';
import type { HomeMessages } from './home-messages-controller.js';
import { toggleHomeMessagesDrawer } from './home-messages-drawer-state.js';
import { isUnreadMessage, type HomeTimelineQuickFilter } from './home-messages-model.js';

// @nimi-authority: rule.nimi.desktop.product-surfaces.home-system-activity
export function HomeMessagesDrawerTrigger({ messages, drawerAttention, open }: {
  messages: HomeMessages | null;
  drawerAttention: Pick<HomeAttentionStripProps, 'attention' | 'executions' | 'downloads'>;
  open: boolean;
}) {
  const { t } = useTranslation();
  const pending = messages ? pendingSummary(messages) : null;
  const hasPending = Boolean(pending && pending.count > 0);
  const hasUnread = Boolean(messages?.homeMessages?.some(isUnreadMessage));
  const hasDrawerAttention = drawerAttention.attention.length > 0;
  const hasDrawerActiveWork = drawerAttention.executions.length > 0 || drawerAttention.downloads.length > 0;
  if (!hasPending && !hasUnread && !hasDrawerAttention && !hasDrawerActiveWork) return null;
  const drawerTriggerLabel = pending && pending.count > 0
    ? t(
        pending.more
          ? 'runtimeConfig.overview.messages.drawerTriggerPendingMore'
          : 'runtimeConfig.overview.messages.drawerTriggerPending',
        { count: pending.count },
      )
    : hasDrawerAttention
      ? t('runtimeConfig.overview.messages.drawerTriggerAttention', { count: drawerAttention.attention.length })
      : hasUnread
        ? t('runtimeConfig.overview.messages.hasUnread')
        : t('runtimeConfig.overview.messages.drawerTriggerActiveWork');
  const drawerTriggerFilter: HomeTimelineQuickFilter = hasPending
    ? 'pending'
    : hasUnread && !hasDrawerAttention && !hasDrawerActiveWork
      ? 'unread'
      : 'all';
  const drawerSignalIconClass = drawerAttention.attention.some((item) => item.tone === 'danger')
    ? 'text-[var(--nimi-status-danger)]'
    : drawerAttention.attention.some((item) => item.tone === 'warning')
      ? 'text-[var(--nimi-status-warning)]'
      : 'text-[var(--nimi-action-primary-bg)]';

  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => toggleHomeMessagesDrawer(drawerTriggerFilter)}
      data-testid="home-messages-drawer-trigger"
      className="inline-flex h-[30px] items-center gap-2 rounded-full border border-[var(--nimi-home-whisper-border)] bg-[var(--nimi-home-whisper-surface)] px-3 text-xs font-medium text-[var(--nimi-text-primary)] shadow-[var(--nimi-elevation-base)] transition-[transform,opacity,background-color,border-color,color,box-shadow] duration-150 hover:bg-[var(--nimi-home-whisper-surface-hover)] hover:shadow-[var(--nimi-home-porcelain-shadow)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
    >
      <span className={`relative inline-flex items-center justify-center ${drawerSignalIconClass}`}>
        <Bell size={13} aria-hidden="true" />
        <span
          className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-current"
          aria-hidden="true"
        />
      </span>
      <span>{drawerTriggerLabel}</span>
    </button>
  );
}

export type HomeMessagesDrawerProps = {
  open: boolean;
  initialFilter?: HomeTimelineQuickFilter;
  messages: HomeMessages | null;
  context: HomeMessageCardContext | null;
  attentionStrip?: HomeAttentionStripProps | null;
  appArtworkForNotice?: ExecutionNoticeAppArtworkResolver;
  onClose: () => void;
  onViewAll: () => void;
  onOpenSettings: () => void;
  onOpenPermissions: () => void;
};

// @nimi-authority: rule.nimi.desktop.product-surfaces.r015
// @nimi-authority: rule.nimi.desktop.product-surfaces.r036
// @nimi-authority: rule.nimi.desktop.product-surfaces.home-system-activity
export function HomeMessagesDrawer({
  open,
  initialFilter = 'all',
  messages,
  context,
  attentionStrip,
  appArtworkForNotice,
  onClose,
  onViewAll,
  onOpenSettings,
  onOpenPermissions,
}: HomeMessagesDrawerProps) {
  const { t } = useTranslation();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const notificationControls = useHomeExecutionNotificationControls();
  const isPaused = notificationControls.pausedUntil > 0;

  // The account timeline already owns downloads once its Home projection is available.
  const stripDownloads = messages?.homeMessages && context ? [] : (attentionStrip?.downloads ?? []);
  const hasAttentionStripContent = Boolean(
    attentionStrip
    && (attentionStrip.attention.length > 0
      || attentionStrip.executions.length > 0
      || stripDownloads.length > 0),
  );
  const attentionNode = hasAttentionStripContent && attentionStrip ? (
    <HomeAttentionStrip
      {...attentionStrip}
      downloads={stripDownloads}
      onOpenActivity={() => {
        onClose();
        attentionStrip.onOpenActivity();
      }}
      onOpenDownloads={() => {
        onClose();
        attentionStrip.onOpenDownloads();
      }}
    />
  ) : null;

  return (
    <OverlayShell
      open={open}
      kind="drawer"
      side="right"
      size="sm"
      onClose={onClose}
      closeLabel={t('Common.close', { defaultValue: 'Close' })}
      title={t('runtimeConfig.overview.messages.sectionItems')}
      data-testid="home-messages-drawer"
      panelClassName="bg-[var(--nimi-home-drawer-bg)]"
      contentClassName="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-2"
      footer={(
        <div className="flex items-center justify-between gap-2 border-t border-[var(--nimi-border-subtle)] pt-3 text-xs text-[var(--nimi-text-secondary)]">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenPermissions();
            }}
            className="transition-colors duration-150 hover:text-[var(--nimi-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
          >
            {t('runtimeConfig.overview.messages.appPermissionsLabel')}
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onViewAll();
            }}
            data-testid="home-messages-drawer-view-all"
            className="group inline-flex items-center gap-1 font-medium text-[var(--nimi-text-primary)] transition-colors duration-150 hover:text-[var(--nimi-action-primary-bg)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
          >
            <span>{t('runtimeConfig.overview.messages.viewAll')}</span>
            <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0 transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" />
          </button>
        </div>
      )}
    >
      <div className="flex shrink-0 items-center justify-end">
        <Button
          tone="secondary"
          size="sm"
          aria-expanded={preferencesOpen}
          onClick={() => setPreferencesOpen((current) => !current)}
          data-testid="home-messages-drawer-preferences-toggle"
        >
          {t('runtimeConfig.overview.messages.quickPreferences')}
        </Button>
      </div>

      {preferencesOpen ? (
        <div
          className="flex shrink-0 flex-col gap-2.5 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3.5 text-xs"
          data-testid="home-messages-drawer-preferences"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--nimi-text-primary)]">
              {t('runtimeConfig.overview.messages.settings')}
            </span>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="group inline-flex items-center gap-1 font-medium text-[var(--nimi-action-primary-bg)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
            >
              <span className="group-hover:underline">{t('runtimeConfig.overview.messages.view')}</span>
              <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0 transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" />
            </button>
          </div>

          {notificationControls.enabled ? (
            <div className="flex items-center justify-between gap-2 text-[var(--nimi-text-secondary)]">
              <span>{t('runtimeConfig.overview.messages.desktopAlertsLabel')}</span>
              <Button
                tone="secondary"
                size="sm"
                onClick={() => {
                  void (isPaused ? notificationControls.resume() : notificationControls.pause()).catch(() => undefined);
                }}
              >
                {t(isPaused ? 'runtimeConfig.overview.messages.resumeAlerts' : 'runtimeConfig.overview.messages.pauseOneHour')}
              </Button>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2 text-[var(--nimi-text-secondary)]">
            <span>{t('runtimeConfig.overview.messages.appPermissionsLabel')}</span>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenPermissions();
              }}
              className="group inline-flex items-center gap-1 font-medium text-[var(--nimi-action-primary-bg)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
            >
              <span className="group-hover:underline">{t('Integrations.homeManagePermissions')}</span>
              <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0 transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0" />
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col">
        {messages && context ? (
          <HomeMessagesColumn
            variant="drawer"
            initialFilter={initialFilter}
            messages={messages}
            context={context}
            topNotices={attentionNode}
            appArtworkForNotice={appArtworkForNotice}
            onViewAll={() => {
              onClose();
              onViewAll();
            }}
          />
        ) : attentionNode ? (
          <ScrollArea className="min-h-0 flex-1 min-w-0" contentClassName="flex flex-col gap-3">
            {attentionNode}
          </ScrollArea>
        ) : (
          <div className="flex flex-1 items-center justify-center rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-4 py-6 text-center text-xs text-[var(--nimi-text-secondary)]">
            {t('runtimeConfig.overview.messages.empty')}
          </div>
        )}
      </div>
    </OverlayShell>
  );
}

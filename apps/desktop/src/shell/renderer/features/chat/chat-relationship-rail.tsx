import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  Button,
  NimiTabs,
  ScrollArea,
  SearchField,
  SegmentedControl,
} from '@nimiplatform/kit/ui';
import type { ConversationTargetSummary } from '@nimiplatform/kit/features/chat/headless';
import { useTranslation } from 'react-i18next';
import { DesktopModuleSidebar, type DesktopModuleSidebarHandle } from '../../components/desktop-module-sidebar.js';
import { E2E_IDS } from '../../testability/e2e-ids';
import { ChatHumanAvatarCard } from './chat-human-avatar-card.js';
import { ChatPartnerAvatarCard } from './chat-partner-avatar-card.js';
import { RealmHumanAvatar } from './realm-human-avatar.js';
import './chat-relationship-rail.css';

function normalizeText(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }

function PartnerConversationRow({ target, selected, onSelect }: {
  target: ConversationTargetSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const unread = target.unreadCount || 0;
  const label = `${t('Chat.hoverCardOpenChat')}: ${target.title}${unread ? ` · ${t('Relationship.contacts.unreadMessages', { count: unread })}` : ''}`;
  return (
    <ChatPartnerAvatarCard
      agentHandle={normalizeText(target.metadata?.agentHandle)}
      name={target.title}
      avatarUrl={target.avatarUrl}
      placement="rail"
      onSelect={onSelect}
    >
      <button
        type="button"
        data-testid={E2E_IDS.chatTarget(String(target.id))}
        data-active={selected ? 'true' : undefined}
        aria-label={label}
        aria-pressed={selected}
        aria-current={selected ? 'page' : undefined}
        className="desktop-sidebar__row contacts-conversation-row flex w-full min-w-0 items-center gap-2.5 rounded-[var(--nimi-radius-sm)] px-2.5 py-2 text-left transition-colors"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--nimi-surface-panel)] text-xs font-semibold text-[var(--nimi-text-secondary)]">
          {target.avatarUrl ? (
            <img src={target.avatarUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <span>{(target.avatarFallback || target.title || '?').charAt(0)}</span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-[var(--nimi-text-primary)]">{target.title}</span>
          {target.previewText ? (
            <span className="mt-0.5 block truncate text-xs text-[var(--nimi-text-secondary)]">{target.previewText}</span>
          ) : null}
        </span>
        {unread ? (
          <span
            aria-hidden="true"
            className="shrink-0 rounded-full bg-[var(--nimi-status-danger)] px-1.5 py-px text-[10px] font-semibold tabular-nums text-[var(--nimi-text-inverse)]"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>
    </ChatPartnerAvatarCard>
  );
}

function HumanConversationRow({ target, selected, onSelect }: {
  target: ConversationTargetSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const id = normalizeText(target.metadata?.otherUserId) || target.id;
  const unread = target.unreadCount || 0;
  const label = `${t('Chat.hoverCardOpenChat')}: ${target.title}${unread ? ` · ${t('Relationship.contacts.unreadMessages', { count: unread })}` : ''}`;
  const subtitle = target.previewText || target.handle || null;
  return (
    <ChatHumanAvatarCard
      person={{
        id,
        name: target.title,
        handle: target.handle,
        avatarUrl: target.avatarUrl,
        avatarMedia: target.avatarMedia,
        avatarResourceId: target.avatarResourceId,
        deleted: target.metadata?.isDeleted === true,
      }}
      placement="rail"
      onSelect={onSelect}
    >
      <button
        type="button"
        data-testid={E2E_IDS.chatRow(String(target.canonicalSessionId || target.id))}
        data-active={selected ? 'true' : undefined}
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        className="desktop-sidebar__row contacts-conversation-row flex w-full min-w-0 items-center gap-2.5 rounded-[var(--nimi-radius-sm)] px-2.5 py-2 text-left transition-colors"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--nimi-surface-active)] text-[var(--nimi-action-primary-bg)]">
          <RealmHumanAvatar
            accountId={id}
            name={target.title}
            imageUrl={target.avatarUrl}
            media={target.avatarMedia}
            resourceId={target.avatarResourceId}
            className="h-full w-full"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-[var(--nimi-text-primary)]">{target.title}</span>
          {subtitle ? (
            <span className="mt-0.5 block truncate text-xs text-[var(--nimi-text-secondary)]">{subtitle}</span>
          ) : null}
        </span>
        {unread ? (
          <span
            aria-hidden="true"
            className="shrink-0 rounded-full bg-[var(--nimi-status-danger)] px-1.5 py-px text-[10px] font-semibold tabular-nums text-[var(--nimi-text-inverse)]"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>
    </ChatHumanAvatarCard>
  );
}

export type ContactsSidebarTab = 'conversations' | 'friends' | 'partners';

export type ContactsSidebarProps = {
  targets: readonly ConversationTargetSummary[];
  selectedId: string | null;
  side: 'human' | 'companion';
  activeTab: ContactsSidebarTab;
  selectionKey?: string | null;
  pendingRequests: number;
  friendsContent: ReactNode;
  partnersContent: ReactNode;
  onSelect: (target: ConversationTargetSummary) => void;
  onSwitch: (nextSide: 'human' | 'companion') => void;
  onTabChange: (tab: ContactsSidebarTab) => void;
  onMore?: () => void;
  sidebarRef?: Ref<DesktopModuleSidebarHandle>;
};

// @nimi-authority: rule.nimi.desktop.shell-ui.chat-sides
export function ContactsSidebar({
  targets,
  selectedId,
  side,
  activeTab,
  selectionKey,
  pendingRequests,
  friendsContent,
  partnersContent,
  onSelect,
  onSwitch,
  onTabChange,
  onMore,
  sidebarRef,
}: ContactsSidebarProps) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const human = side === 'human';
  const visible = useMemo(
    () => targets.filter(target => (human ? target.source === 'human' : target.source === 'agent')),
    [human, targets],
  );
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const filtered = useMemo(() => {
    if (!normalizedSearch) return visible;
    return visible.filter(target => (
      target.title.toLocaleLowerCase().includes(normalizedSearch)
      || (target.handle ?? '').toLocaleLowerCase().includes(normalizedSearch)
      || (target.previewText ?? '').toLocaleLowerCase().includes(normalizedSearch)
    ));
  }, [normalizedSearch, visible]);

  const totalUnreadConversations = useMemo(
    () => targets.reduce((sum, target) => sum + (target.unreadCount || 0), 0),
    [targets],
  );
  const otherUnread = (!human && pendingRequests > 0) || targets.some(target =>
    target.source === (human ? 'agent' : 'human') && Boolean(target.unreadCount));

  useEffect(() => {
    if (activeTab === 'conversations') {
      listRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedId, side, activeTab]);

  return (
    <DesktopModuleSidebar
      ref={sidebarRef}
      label={t('Relationship.contacts.title')}
      selectionKey={selectionKey}
      data-testid="contacts-sidebar"
      header={(
        <div className="shrink-0 border-b border-[var(--nimi-border-subtle)] px-2 pt-1.5">
          <NimiTabs
            className="contacts-sidebar-tabs w-full border-b-0"
            ariaLabel={t('Relationship.contacts.title')}
            value={activeTab}
            onValueChange={value => onTabChange(value as ContactsSidebarTab)}
            items={[
              {
                value: 'conversations',
                dataTestId: 'contacts-tab-conversations',
                label: (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <span className="truncate">{t('Relationship.contacts.tabs.conversations')}</span>
                    {totalUnreadConversations > 0 && activeTab !== 'conversations' ? (
                      <span className="shrink-0 rounded-full bg-[var(--nimi-status-danger)] px-1 py-px text-[10px] font-semibold tabular-nums text-[var(--nimi-text-inverse)]">
                        {totalUnreadConversations > 99 ? '99+' : totalUnreadConversations}
                      </span>
                    ) : null}
                  </span>
                ),
              },
              {
                value: 'friends',
                dataTestId: 'contacts-tab-friends',
                label: (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <span className="truncate">{t('Relationship.contacts.tabs.friends')}</span>
                    {pendingRequests > 0 && activeTab !== 'friends' ? (
                      <span className="shrink-0 rounded-full bg-[var(--nimi-status-danger)] px-1 py-px text-[10px] font-semibold tabular-nums text-[var(--nimi-text-inverse)]">
                        {pendingRequests > 99 ? '99+' : pendingRequests}
                      </span>
                    ) : null}
                  </span>
                ),
              },
              {
                value: 'partners',
                dataTestId: 'contacts-tab-partners',
                label: t('Chat.contactsPartners'),
              },
            ]}
          />
        </div>
      )}
    >
      {activeTab === 'conversations' ? (
        <div
          data-testid="contacts-conversations-panel"
          data-chat-side={side}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="shrink-0 space-y-2 px-2.5 pb-2 pt-2.5">
            <div data-testid="chat-side-flip">
              <SegmentedControl
                size="sm"
                className="grid w-full grid-cols-2"
                ariaLabel={t('Relationship.contacts.tabs.conversations')}
                value={side}
                onValueChange={value => {
                  const nextSide = value as 'human' | 'companion';
                  if (nextSide !== side) onSwitch(nextSide);
                }}
                items={[
                  {
                    value: 'human',
                    label: (
                      <span className="inline-flex min-w-0 items-center gap-1">
                        <span className="truncate">{t('Chat.rail.people')}</span>
                        {!human && otherUnread ? (
                          <span
                            className="h-2 w-2 shrink-0 rounded-full bg-[var(--nimi-status-danger)]"
                            role="status"
                            aria-label={t('Chat.rail.otherUnread')}
                          />
                        ) : null}
                      </span>
                    ),
                  },
                  {
                    value: 'companion',
                    label: (
                      <span className="inline-flex min-w-0 items-center gap-1">
                        <span className="truncate">{t('Chat.rail.companions')}</span>
                        {human && otherUnread ? (
                          <span
                            className="h-2 w-2 shrink-0 rounded-full bg-[var(--nimi-status-danger)]"
                            role="status"
                            aria-label={t('Chat.rail.companionUnread')}
                          />
                        ) : null}
                      </span>
                    ),
                  },
                ]}
              />
            </div>

            <SearchField
              className="w-full"
              value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)}
              onClear={() => setSearchQuery('')}
              clearLabel={t('Common.clear')}
              aria-label={t('Chat.searchPlaceholder')}
              placeholder={t('Chat.searchPlaceholder')}
            />
          </div>

          <ScrollArea
            viewportRef={listRef}
            className="min-h-0 flex-1"
            contentClassName="space-y-0.5 px-2 pb-4 pt-0.5"
          >
            <div data-testid={E2E_IDS.chatList} data-chat-side={side} className="flex flex-col gap-0.5">
              {filtered.map(target => (target.source === 'agent'
                ? (
                  <PartnerConversationRow
                    key={target.id}
                    target={target}
                    selected={selectedId === target.id}
                    onSelect={() => onSelect(target)}
                  />
                )
                : (
                  <HumanConversationRow
                    key={target.id}
                    target={target}
                    selected={selectedId === target.id}
                    onSelect={() => onSelect(target)}
                  />
                )))}
              {visible.length > 0 && filtered.length === 0 ? (
                <p className="px-2.5 py-6 text-center text-xs text-[var(--nimi-text-secondary)]">
                  {t('Chat.noMessages')}
                </p>
              ) : null}
              {onMore ? (
                <Button
                  size="sm"
                  tone="ghost"
                  className="mt-1 w-full"
                  onClick={onMore}
                >
                  {t('Relationship.contacts.loadMore')}
                </Button>
              ) : null}
            </div>
          </ScrollArea>
        </div>
      ) : activeTab === 'friends' ? (
        <div
          data-testid="contacts-friends-panel"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {friendsContent}
        </div>
      ) : (
        <div
          data-testid="contacts-partners-panel"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {partnersContent}
        </div>
      )}
    </DesktopModuleSidebar>
  );
}

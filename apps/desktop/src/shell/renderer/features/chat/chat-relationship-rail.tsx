import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { motion, nimiReducedFade, nimiSpring } from '@nimiplatform/kit/ui/motion';
import {
  Button,
  IconButton,
  NimiTabs,
  ScrollArea,
  Tooltip,
} from '@nimiplatform/kit/ui';
import type { ConversationTargetSummary } from '@nimiplatform/kit/features/chat/headless';
import { UserPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DesktopModuleSidebar, DesktopSidebarSearch, type DesktopModuleSidebarHandle } from '../../components/desktop-module-sidebar.js';
import { E2E_IDS } from '../../testability/e2e-ids';
import { useDesktopReducedMotion } from '../../ui/motion/desktop-motion.js';
import type { PartnerDirectoryItem } from '../agents/partner-directory-model.js';
import { PartnerDirectoryRow } from '../agents/partner-directory-row.js';
import { ChatHumanAvatarCard } from './chat-human-avatar-card.js';
import { ChatPartnerAvatarCard } from './chat-partner-avatar-card.js';
import { visibleChatRailTargets } from './chat-sidebar-targets.js';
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
        data-sidebar-result
        data-active={selected ? 'true' : undefined}
        aria-label={label}
        aria-pressed={selected}
        aria-current={selected ? 'page' : undefined}
        className="desktop-sidebar__row contacts-conversation-row flex min-h-[52px] w-full min-w-0 items-center gap-2.5 rounded-[var(--nimi-radius-sm)] px-2.5 py-2 text-left transition-colors"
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

export type SidebarInventoryPartner = Readonly<{
  partner: PartnerDirectoryItem;
  accountId: string;
  scopeKey: string;
  enabled: boolean;
}>;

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
        data-sidebar-result
        data-active={selected ? 'true' : undefined}
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        className="desktop-sidebar__row contacts-conversation-row flex min-h-[52px] w-full min-w-0 items-center gap-2.5 rounded-[var(--nimi-radius-sm)] px-2.5 py-2 text-left transition-colors"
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

export type ContactsSidebarProps = {
  targets: readonly ConversationTargetSummary[];
  hasUnreadPartners: boolean;
  inventoryPartners?: readonly SidebarInventoryPartner[];
  selectedId: string | null;
  selectedPartnerRef?: string | null;
  side: 'human' | 'companion';
  manageOpen: boolean;
  manageTriggerRef: Ref<HTMLButtonElement>;
  listNotice?: ReactNode;
  initialPartnerQuery?: string;
  onPartnerQueryChange?: (query: string) => void;
  selectionKey?: string | null;
  pendingRequests: number;
  onSelect: (target: ConversationTargetSummary) => void;
  onSelectInventoryPartner?: (partner: PartnerDirectoryItem) => void;
  onSwitch: (nextSide: 'human' | 'companion') => void;
  onToggleManage: () => void;
  onMore?: () => void;
  onMorePartners?: () => void;
  sidebarRef?: Ref<DesktopModuleSidebarHandle>;
};

// @nimi-authority: rule.nimi.desktop.shell-ui.chat-sides
export function ContactsSidebar({
  targets,
  hasUnreadPartners,
  inventoryPartners = [],
  selectedId,
  selectedPartnerRef = null,
  side,
  manageOpen,
  manageTriggerRef,
  listNotice,
  initialPartnerQuery,
  onPartnerQueryChange,
  selectionKey,
  pendingRequests,
  onSelect,
  onSelectInventoryPartner,
  onSwitch,
  onToggleManage,
  onMore,
  onMorePartners,
  sidebarRef,
}: ContactsSidebarProps) {
  const { t } = useTranslation();
  const reducedMotion = useDesktopReducedMotion();
  const tabsId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [humanQuery, setHumanQuery] = useState('');
  const [partnerQuery, setPartnerQuery] = useState('');
  const human = side === 'human';
  const searchQuery = human ? humanQuery : initialPartnerQuery ?? partnerQuery;

  const updateSearch = (next: string) => {
    if (human) setHumanQuery(next);
    else {
      setPartnerQuery(next);
      onPartnerQueryChange?.(next);
    }
  };

  const visible = useMemo(
    () => visibleChatRailTargets(targets, human),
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

  const filteredInventoryPartners = useMemo(() => {
    if (human) return [];
    if (!normalizedSearch) return inventoryPartners;
    return inventoryPartners.filter(item =>
      (item.partner.displayName || '').toLocaleLowerCase().includes(normalizedSearch),
    );
  }, [human, inventoryPartners, normalizedSearch]);

  const humanUnread = pendingRequests > 0
    || targets.some(target => target.source === 'human' && Boolean(target.unreadCount));
  const sides = [
    { value: 'human', label: t('Chat.rail.people'), unread: !human && humanUnread && t('Chat.rail.otherUnread') },
    { value: 'companion', label: t('Chat.rail.companions'), unread: human && hasUnreadPartners && t('Chat.rail.companionUnread') },
  ];
  const manageLabel = manageOpen
    ? t('Common.close')
    : pendingRequests > 0
      ? `${t('Relationship.contacts.requests')} (${pendingRequests})`
      : t('Relationship.findByHandleTitle');
  const searchPlaceholder = human ? t('Chat.searchPlaceholder') : t('runtimeConfig.partners.search');
  const totalCountOnSide = visible.length + (human ? 0 : inventoryPartners.length);
  const filteredCountOnSide = filtered.length + filteredInventoryPartners.length;
  const springTransition = reducedMotion ? nimiReducedFade(0) : nimiSpring('default');

  useEffect(() => {
    if (!manageOpen) {
      listRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedId, selectedPartnerRef, side, manageOpen]);

  return (
    <DesktopModuleSidebar
      ref={sidebarRef}
      label={t('Relationship.contacts.title')}
      selectionKey={selectionKey}
      data-testid="contacts-sidebar"
      header={
        <div className="flex shrink-0 items-center justify-between gap-1 border-b border-[var(--nimi-border-subtle)] px-2 pt-1">
          <NimiTabs
            ariaLabel={t('Relationship.contacts.title')}
            value={side}
            onValueChange={next => {
              if ((next === 'human' || next === 'companion') && next !== side) {
                onSwitch(next);
              }
            }}
            className="chat-rail-tabs -mb-px min-w-0 flex-1 gap-1 border-b-0"
            items={sides.map(({ value, label, unread }) => ({
              value,
              id: `${tabsId}-${value}`,
              ariaControls: `${tabsId}-panel`,
              dataTestId: `chat-side-${value}`,
              ariaLabel: unread ? `${label} · ${unread}` : undefined,
              label: unread ? (
                <>
                  <span className="truncate">{label}</span>
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-[var(--nimi-status-danger)]"
                    aria-hidden="true"
                    data-testid={`chat-side-${value}-unread`}
                  />
                </>
              ) : label,
            }))}
          />
          {human ? (
            <div className="relative shrink-0">
              <Tooltip content={manageLabel} placement="bottom">
                <IconButton
                  ref={manageTriggerRef}
                  size="sm"
                  tone="ghost"
                  active={manageOpen}
                  aria-expanded={manageOpen}
                  icon={<UserPlus size={15} />}
                  aria-label={manageLabel}
                  data-testid="contacts-manage-friends-trigger"
                  onClick={onToggleManage}
                  className="h-8 w-8 rounded-[var(--nimi-radius-sm)] text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]"
                />
              </Tooltip>
              {pendingRequests > 0 ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-0.5 -top-0.5 rounded-full bg-[var(--nimi-status-danger)] px-1 text-[9px] font-semibold leading-tight tabular-nums text-[var(--nimi-text-inverse)] ring-2 ring-[var(--nimi-sidebar-canvas)]"
                >
                  {pendingRequests > 99 ? '99+' : pendingRequests}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      }
    >
      <div
        role="tabpanel"
        id={`${tabsId}-panel`}
        aria-labelledby={`${tabsId}-${side}`}
        data-testid="contacts-conversations-panel"
        data-chat-side={side}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <DesktopSidebarSearch
          value={searchQuery}
          onValueChange={updateSearch}
          clearLabel={t('Common.clear')}
          label={searchPlaceholder}
        />

        <ScrollArea
          viewportRef={listRef}
          className="min-h-0 flex-1"
          contentClassName="space-y-0.5 px-2 pb-4 pt-0.5"
        >
          <motion.div
            key={side}
            initial={reducedMotion ? false : { opacity: 0.35, x: human ? -8 : 8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={springTransition}
            data-testid={E2E_IDS.chatList}
            data-chat-side={side}
            className="flex flex-col gap-0.5"
          >
            {listNotice}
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
            {filteredInventoryPartners.map(item => (
              <PartnerDirectoryRow
                key={item.partner.localAgentRef}
                {...item}
                selected={selectedPartnerRef === item.partner.localAgentRef}
                onSelect={() => onSelectInventoryPartner?.(item.partner)}
              />
            ))}
            {totalCountOnSide > 0 && filteredCountOnSide === 0 ? (
              <p className="px-2.5 py-6 text-center text-xs text-[var(--nimi-text-secondary)]">
                {human ? t('Chat.rail.noSearchResults') : t('runtimeConfig.partners.noMatch')}
              </p>
            ) : null}
            {human && onMore ? (
              <Button
                size="sm"
                tone="ghost"
                className="mt-1 w-full"
                onClick={onMore}
              >
                {t('Relationship.contacts.loadMore')}
              </Button>
            ) : null}
            {!human && onMorePartners ? (
              <Button
                size="sm"
                tone="ghost"
                className="mt-1 w-full"
                onClick={onMorePartners}
              >
                {t('runtimeConfig.partners.loadMore')}
              </Button>
            ) : null}
          </motion.div>
        </ScrollArea>
      </div>
    </DesktopModuleSidebar>
  );
}

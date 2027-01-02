import { useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { useInfiniteQuery, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { useTranslation } from 'react-i18next';
import nimiGrayLogo from '../../assets/logo-gray.png';
import { useAppStoreApi, useHomeDestination, useHomeEntryKey, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { captureHomeNavigationScope } from '../../app-shell/providers/home-navigation.js';
import type { DesktopModuleSidebarHandle } from '../../components/desktop-module-sidebar.js';
import { DesktopStageContent, DesktopUnifiedStageLayout } from '../../components/desktop-unified-stage-shell.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { useDesktopReducedMotion } from '../../ui/motion/desktop-motion.js';
import {
  partnerDirectoryQueryKey,
  readPartnerDirectoryPage,
  resolvePartnerForHandle,
  type PartnerDirectoryItem,
} from '../agents/partner-directory-model.js';
import { PartnersPanel } from '../agents/partners-panel.js';
import { useReceivedFriendRequests } from '../relationship/human-contact-data.js';
import { ProfilePanel } from '../profile/profile-panel.js';
import { HumanContactsPanel, type HumanContactsManageView } from '../relationship/human-contacts-panel.js';
import { useSystemEntry } from '../system-entry/system-entry-context.js';
import { unreadCompanionReplies } from '../home/home-app-activity-model.js';
import { useRealmHumanChatData } from './data/realm-human-chat-data-context.js';
import { ChatHumanModeContent } from './chat-human-mode-content.js';
import { ContactsSidebar, type SidebarInventoryPartner } from './chat-relationship-rail.js';
import { toRecentAgentTargets, useChatSidebarData } from './chat-sidebar-targets.js';
import { HomePartnerConversation } from './home-partner-conversation.js';
import { useContactsScope } from './contacts-scope.js';
import type { ConversationTargetSummary } from '@nimiplatform/kit/features/chat/headless';

const EASE_STAGE = [0.05, 0.7, 0.1, 1] as const;

function NimiLogoWatermark() {
  return (
    <span
      aria-hidden="true"
      data-testid="contacts-watermark"
      className="pointer-events-none block h-[72px] w-[72px] select-none bg-[color-mix(in_srgb,var(--nimi-text-muted)_14%,transparent)]"
      style={{
        WebkitMaskImage: `url("${nimiGrayLogo}")`,
        maskImage: `url("${nimiGrayLogo}")`,
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
      }}
    />
  );
}

function ContactsEmptyStage({
  canShowRail,
  hasVisibleConversations,
  suppressZeroPrompt,
  onDiscoverPartners,
}: {
  canShowRail: boolean;
  hasVisibleConversations: boolean;
  suppressZeroPrompt: boolean;
  onDiscoverPartners: () => void;
}) {
  const { t } = useTranslation();
  const mode = !canShowRail || suppressZeroPrompt
    ? 'quiet'
    : hasVisibleConversations
      ? 'has-conversations'
      : 'zero-conversations';

  return (
    <div
      data-testid="contacts-empty-stage"
      data-empty-stage-mode={mode}
      className="flex min-h-0 flex-1 select-none flex-col items-center justify-center p-6"
    >
      <NimiLogoWatermark />
      {mode === 'zero-conversations' ? (
        <div className="mt-4 flex max-w-xs flex-col items-center gap-3 text-center">
          <div className="space-y-1">
            <p className="text-sm font-medium text-[var(--nimi-text-primary)]">
              {t('Chat.contactsZeroTitle')}
            </p>
            <p className="text-xs leading-relaxed text-[var(--nimi-text-secondary)]">
              {t('Chat.contactsZeroDescription')}
            </p>
          </div>
          <Button
            tone="primary"
            size="sm"
            data-testid="contacts-empty-discover-cta"
            onClick={onDiscoverPartners}
          >
            {t('Chat.contactsZeroDiscoverAction')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// @nimi-authority: rule.nimi.desktop.shell-ui.chat-sides
export function ContactsPage() {
  const { t } = useTranslation();
  const reducedMotion = useDesktopReducedMotion();
  const destination = useHomeDestination();
  const entryKey = useHomeEntryKey();
  const navigation = useHomeNavigation();
  const store = useAppStoreApi();
  const queryClient = useQueryClient();
  const sdk = useDesktopRendererSdk();
  const realmHumanChatData = useRealmHumanChatData();
  const { auth, accountId, realm, scope } = useContactsScope();
  const { appActivity, recentPartners } = useSystemEntry();

  const hasPartnerProfile = Boolean(destination.partnerManagerAnchorId || destination.partner);
  const hasUserProfile = Boolean(destination.profileId);
  const humanChat = destination.chat?.mode === 'human' ? destination.chat : undefined;
  const hasHuman = Boolean(humanChat?.targetId || humanChat?.threadId);
  const defaultSide: 'human' | 'companion' = destination.partnerChat
    || destination.conversationFilter === 'partner'
    || destination.contactView === 'partners'
    || hasPartnerProfile
    ? 'companion'
    : 'human';
  const [sideState, setSideState] = useState<{ entryKey: string; side: 'human' | 'companion' } | null>(null);
  const side: 'human' | 'companion' = sideState?.entryKey === entryKey ? sideState.side : defaultSide;

  const { humanTargets, humans, friends } = useChatSidebarData(auth.status, { friendsEnabled: side === 'human' });
  const requests = useReceivedFriendRequests().data?.pages[0]?.total ?? 0;

  const routeManageSection: HumanContactsManageView | null =
    humanChat?.contactsSection === 'received'
    || humanChat?.contactsSection === 'sent'
    || humanChat?.contactsSection === 'blocked'
      ? humanChat.contactsSection
      : null;

  const [manageState, setManageState] = useState<{
    entryKey: string;
    open: boolean;
    view: HumanContactsManageView;
  } | null>(null);
  const canShowRail = auth.status === 'authenticated' || auth.status === 'refresh-pending';
  const manageOpen = canShowRail && side === 'human' && (
    manageState?.entryKey === entryKey ? manageState.open : Boolean(routeManageSection)
  );
  const manageInitialView: HumanContactsManageView =
    manageState?.entryKey === entryKey
      ? manageState.view
      : routeManageSection ?? (requests > 0 ? 'received' : 'add');

  const [openFailure, setOpenFailure] = useState<{ scope: string; entryKey: string; message: string } | null>(null);
  const openingTarget = useRef(0);

  const companionActive = auth.status === 'authenticated' && side === 'companion';
  const hasUnreadCompanionActivity = useMemo(
    () => unreadCompanionReplies(appActivity.recent.records).size > 0,
    [appActivity.recent.records],
  );

  const references = useQuery({
    networkMode: 'always',
    queryKey: ['home-rail-agent-references', scope],
    queryFn: () => sdk.appProduct().agents.listReferences(),
    enabled: companionActive || (auth.status === 'authenticated' && hasUnreadCompanionActivity),
    staleTime: 15_000,
    retry: false,
  });

  const partnerInventory = useInfiniteQuery({
    queryKey: [...partnerDirectoryQueryKey(accountId, realm), auth.authorizationRevision],
    queryFn: ({ pageParam }) => readPartnerDirectoryPage(sdk, accountId, pageParam),
    initialPageParam: '',
    getNextPageParam: page => page.nextPageToken || undefined,
    enabled: companionActive,
    staleTime: 15_000,
    networkMode: 'always',
  });

  const selectedPartner = destination.partnerChat?.localAgentRef ?? destination.partner?.localAgentRef;
  const selectedReference = useQuery({
    networkMode: 'always',
    queryKey: ['home-rail-selected-reference', scope, selectedPartner],
    queryFn: () => sdk.resolveDesktopAgentReference({ localAgentRef: selectedPartner! }),
    enabled: auth.status === 'authenticated' && Boolean(selectedPartner),
    staleTime: 15_000,
    retry: false,
  });

  const partnerTargets = useMemo(
    () => toRecentAgentTargets(references.data ?? [], appActivity.recent.records),
    [references.data, appActivity.recent.records],
  );
  const allInventoryPartners = useMemo(
    () => [...new Map((partnerInventory.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.localAgentRef, item])).values()],
    [partnerInventory.data],
  );
  const scopeKey = `${realm}:${auth.authorizationRevision}`;
  const targetsByActivity = new Map(partnerTargets.map(target => [target.metadata?.activityAgentRef, target]));
  const knownActivities = new Map(recentPartners?.map(partner => [partner.localAgentRef, partner.activityAgentRef]));
  const unmatched = companionActive
    ? allInventoryPartners.filter(partner => partnerTargets.length > 0
        && partner.lifecycle === AgentLifecycleStatus.ACTIVE
        && !targetsByActivity.has(knownActivities.get(partner.localAgentRef)))
    : [];
  const resolved = useQueries({ queries: unmatched.map(partner => ({
    queryKey: ['home-partner-reference', accountId, scopeKey, partner.localAgentRef],
    queryFn: () => sdk.resolveDesktopAgentReference({ localAgentRef: partner.localAgentRef }),
    enabled: companionActive, staleTime: 15_000, retry: false, networkMode: 'always' as const,
  })) });
  const handles = new Map(unmatched.map((partner, index) => [partner.localAgentRef, resolved[index]?.data?.reference?.agentHandle]));
  const targetsByHandle = new Map(partnerTargets.map(target => [target.id, target]));
  const inventoryByHandle = new Map<string, PartnerDirectoryItem>();
  const sidebarInventoryPartners: SidebarInventoryPartner[] = [];
  for (const partner of allInventoryPartners) {
    const target = partner.lifecycle === AgentLifecycleStatus.ACTIVE
      ? targetsByActivity.get(knownActivities.get(partner.localAgentRef)) ?? targetsByHandle.get(handles.get(partner.localAgentRef) ?? '')
      : undefined;
    if (target) inventoryByHandle.set(target.id, partner);
    else sidebarInventoryPartners.push({ partner, accountId, scopeKey, enabled: companionActive });
  }
  // An inventory page owns membership. A reference from a separately timed read
  // supplies recency and attention only when its identity matches a loaded row.
  const visiblePartnerTargets = partnerInventory.data
    ? partnerTargets.filter(target => inventoryByHandle.has(target.id))
    : partnerTargets;

  const visibleRailCount = side === 'companion'
    ? visiblePartnerTargets.length + sidebarInventoryPartners.length
    : humanTargets.length;
  const loadingSideTargets = auth.status === 'refresh-pending'
    || (side === 'companion' ? (references.isLoading || partnerInventory.isPending) : (humans.isLoading || friends.isLoading));
  const sideTargetsFailed = side === 'companion'
    ? (references.isError || partnerInventory.isError)
    : (humans.isError || friends.isError);
  const retrySideTargets = () => {
    const queries = side === 'companion' ? [references, partnerInventory] : [humans, friends];
    for (const query of queries) if (query.isError) void query.refetch();
  };

  const unreadByUserId = useMemo(() => {
    const map = new Map<string, number>();
    for (const target of humanTargets) {
      const count = target.unreadCount || 0;
      if (!count) continue;
      const userId = typeof target.metadata?.otherUserId === 'string' && target.metadata.otherUserId.trim()
        ? target.metadata.otherUserId.trim()
        : target.id;
      if (userId) map.set(userId, (map.get(userId) ?? 0) + count);
    }
    return map;
  }, [humanTargets]);

  const selectedId = selectedPartner
    ? selectedReference.data?.reference?.agentHandle ?? null
    : humanChat?.targetId
      ?? humanTargets.find(target => target.canonicalSessionId && target.canonicalSessionId === humanChat?.threadId)?.id
      ?? destination.profileId
      ?? null;

  const hasMainView = hasPartnerProfile || hasUserProfile || Boolean(destination.partnerChat) || hasHuman;

  const sidebarRef = useRef<DesktopModuleSidebarHandle>(null);
  const manageTriggerRef = useRef<HTMLButtonElement>(null);
  const closeManage = () => {
    setManageState({ entryKey, open: false, view: 'add' });
    manageTriggerRef.current?.focus();
    if (routeManageSection && !hasMainView && destination.id === 'contacts') {
      void navigation.replace({ id: 'contacts', conversationFilter: 'human' });
    }
  };

  const toggleManage = () => {
    ++openingTarget.current;
    setOpenFailure(null);
    sidebarRef.current?.close();
    if (manageOpen) {
      closeManage();
      return;
    }
    setManageState({
      entryKey,
      open: true,
      view: requests > 0 ? 'received' : 'add',
    });
  };

  const selectTarget = (target: ConversationTargetSummary) => {
    const request = ++openingTarget.current;
    setOpenFailure(null);
    if (target.source === 'human') {
      if (target.canonicalSessionId) {
        setManageState(null);
        sidebarRef.current?.close();
        void navigation.push({ id: 'contacts', chat: { mode: 'human', targetId: target.id, threadId: target.canonicalSessionId } });
        return;
      }
      const account = captureAccountActionScope(store);
      if (!account) return;
      const position = captureHomeNavigationScope(navigation);
      const current = () => account.isCurrent() && position.isCurrent() && request === openingTarget.current;
      void (async () => {
        const opened = await realmHumanChatData.startChatWithTarget(target.id);
        if (!opened?.chatId) throw new Error(t('Relationship.openChatFailed'));
        if (current()) {
          setManageState(null);
          sidebarRef.current?.close();
          void queryClient.invalidateQueries({ queryKey: ['chats'] });
          await navigation.push({ id: 'contacts', chat: { mode: 'human', targetId: target.id, threadId: opened.chatId } });
        }
      })().catch(() => { if (current()) setOpenFailure({ scope, entryKey, message: 'Relationship.openChatFailed' }); }).finally(() => { position.dispose(); account.dispose(); });
      return;
    }
    if (target.source !== 'agent') return;
    const account = captureAccountActionScope(store);
    if (!account) return;
    const position = captureHomeNavigationScope(navigation);
    const current = () => account.isCurrent() && position.isCurrent() && request === openingTarget.current;
    void (async () => {
      const known = recentPartners?.find(partner => partner.activityAgentRef === target.metadata?.activityAgentRef);
      const localAgentRef = inventoryByHandle.get(target.id)?.localAgentRef ?? known?.localAgentRef ??
        (await resolvePartnerForHandle(sdk, accountId, target.id)).partner.localAgentRef;
      if (current()) {
        setManageState(null);
        sidebarRef.current?.close();
        await navigation.push({ id: 'contacts', partnerChat: { localAgentRef } });
      }
    })().catch(() => { if (current()) setOpenFailure({ scope, entryKey, message: 'runtimeConfig.partners.unavailable' }); }).finally(() => { position.dispose(); account.dispose(); });
  };

  const selectInventoryPartner = (partner: PartnerDirectoryItem) => {
    ++openingTarget.current;
    setOpenFailure(null);
    setManageState(null);
    sidebarRef.current?.close();
    if (partner.lifecycle === AgentLifecycleStatus.ACTIVE) {
      void navigation.push({ id: 'contacts', partnerChat: { localAgentRef: partner.localAgentRef } });
      return;
    }
    void navigation.push({
      id: 'contacts',
      contactView: 'partners',
      partner: { localAgentRef: partner.localAgentRef },
    });
  };

  const stageKey = hasPartnerProfile
    ? `partner-profile:${destination.partner?.localAgentRef ?? destination.partnerManagerAnchorId ?? ''}`
    : hasUserProfile
      ? `user-profile:${destination.profileId ?? ''}`
      : destination.partnerChat
        ? `partner-chat:${scope}:${destination.partnerChat.localAgentRef}`
        : hasHuman
          ? `human-chat:${humanChat?.threadId ?? humanChat?.targetId}`
          : 'empty';

  const stageTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.2, ease: EASE_STAGE };

  const sidebar = canShowRail ? (
    <ContactsSidebar
      key={scope}
      sidebarRef={sidebarRef}
      targets={[...humanTargets, ...visiblePartnerTargets]}
      hasUnreadPartners={partnerTargets.some(target => Boolean(target.unreadCount))}
      inventoryPartners={sidebarInventoryPartners}
      selectedId={manageOpen ? null : selectedId}
      selectedPartnerRef={selectedPartner ?? null}
      side={side}
      manageOpen={manageOpen}
      manageTriggerRef={manageTriggerRef}
      listNotice={sideTargetsFailed && auth.status === 'authenticated' ? (
        <InlineAlert tone="warning" action={<Button size="sm" onClick={retrySideTargets}>{t('Common.retry')}</Button>}>
          {side === 'companion' ? t('runtimeConfig.partners.loadFailed')
            : humans.isError ? t('Chat.contactsConversationsUnavailable') : t('Relationship.contacts.loadFailed')}
        </InlineAlert>
      ) : undefined}
      initialPartnerQuery={destination.contactView === 'partners' ? destination.partnerQuery : undefined}
      onPartnerQueryChange={nextQuery => {
        if (destination.contactView === 'partners') {
          void navigation.replace({ ...destination, partnerQuery: nextQuery });
        }
      }}
      selectionKey={stageKey}
      pendingRequests={requests}
      onSelect={selectTarget}
      onSelectInventoryPartner={selectInventoryPartner}
      onSwitch={nextSide => {
        ++openingTarget.current;
        setOpenFailure(null);
        setManageState(null);
        setSideState({ entryKey, side: nextSide });
        sidebarRef.current?.open();
        if (!hasMainView && destination.id === 'contacts') {
          void navigation.replace({ id: 'contacts', conversationFilter: nextSide === 'companion' ? 'partner' : 'human' });
        }
      }}
      onToggleManage={toggleManage}
      onMore={side === 'human' && (humans.hasNextPage || friends.hasNextPage) ? () => {
        if (humans.hasNextPage && !humans.isFetchingNextPage) void humans.fetchNextPage();
        if (friends.hasNextPage && !friends.isFetchingNextPage) void friends.fetchNextPage();
      } : undefined}
      onMorePartners={side === 'companion' && partnerInventory.hasNextPage && !partnerInventory.isFetchingNextPage ? () => { void partnerInventory.fetchNextPage(); } : undefined}
    />
  ) : undefined;

  return (
    <DesktopUnifiedStageLayout
      data-testid="contacts-page"
      sidebar={sidebar}
      contentPaneClassName="relative"
    >
      {manageOpen && (
        <div
          key={scope}
          data-testid="contacts-manage-friends-panel"
          className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-3 pt-3 sm:px-6 sm:pt-5"
        >
          <HumanContactsPanel
            mode="manage"
            initialManageView={manageInitialView}
            unreadByUserId={unreadByUserId}
            onCloseManage={closeManage}
            onOpenConversation={() => setManageState(null)}
          />
        </div>
      )}
      {/* Preserve the current conversation, including its composer, while managing friends. */}
      <motion.div
        key={stageKey}
        initial={reducedMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={stageTransition}
        inert={manageOpen}
        className={manageOpen ? 'hidden' : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'}
      >
        {hasPartnerProfile ? (
          <PartnersPanel onBackToContacts={() => { sidebarRef.current?.open(); }} />
        ) : hasUserProfile ? (
          <ProfilePanel embedded onBackToContacts={() => { sidebarRef.current?.open(); }} />
        ) : destination.partnerChat ? (
          <DesktopStageContent disableScroll contentClassName="pt-0 pb-0">
            <HomePartnerConversation
              key={scope + ':' + destination.partnerChat.localAgentRef}
              target={destination.partnerChat}
              railReserved={false}
            />
          </DesktopStageContent>
        ) : hasHuman ? (
          <DesktopStageContent disableScroll contentClassName="pt-0 pb-0">
            <ChatHumanModeContent
              railReserved={false}
              allTargets={humanTargets}
              settingsOpen={false}
              onCloseSettings={() => {}}
              onSelectTarget={id => {
                const target = humanTargets.find(item => item.id === id);
                if (target) selectTarget(target);
              }}
              onSetupAction={() => {}}
            />
          </DesktopStageContent>
        ) : !manageOpen ? (
          <DesktopStageContent fillHeight contentClassName="items-center justify-center">
            <ContactsEmptyStage
              canShowRail={canShowRail}
              hasVisibleConversations={visibleRailCount > 0}
              suppressZeroPrompt={loadingSideTargets || sideTargetsFailed}
              onDiscoverPartners={() => {
                void navigation.push({
                  id: 'explore',
                  exploreSection: 'worlds',
                  exploreSearchKind: 'characters',
                });
              }}
            />
          </DesktopStageContent>
        ) : null}
      </motion.div>

      {openFailure?.scope === scope && openFailure.entryKey === entryKey ? (
        <InlineAlert tone="warning" className="absolute right-6 top-4 z-10">
          {t(openFailure.message)}
        </InlineAlert>
      ) : null}
    </DesktopUnifiedStageLayout>
  );
}

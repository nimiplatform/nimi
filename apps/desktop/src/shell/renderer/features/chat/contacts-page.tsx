import { useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { useQuery } from '@tanstack/react-query';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import nimiGrayLogo from '../../assets/logo-gray.png';
import { useAppStoreApi, useHomeDestination, useHomeEntryKey, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { captureHomeNavigationScope } from '../../app-shell/providers/home-navigation.js';
import type { DesktopModuleSidebarHandle } from '../../components/desktop-module-sidebar.js';
import { DesktopStageContent, DesktopUnifiedStageLayout } from '../../components/desktop-unified-stage-shell.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { useDesktopReducedMotion } from '../../ui/motion/desktop-motion.js';
import { PartnerDirectory } from '../agents/partner-directory.js';
import { resolvePartnerForHandle } from '../agents/partner-directory-model.js';
import { PartnersPanel } from '../agents/partners-panel.js';
import { useReceivedFriendRequests } from '../relationship/human-contact-data.js';
import { ProfilePanel } from '../profile/profile-panel.js';
import { HumanContactsPanel } from '../relationship/human-contacts-panel.js';
import { useSystemEntry } from '../system-entry/system-entry-context.js';
import { ChatHumanModeContent } from './chat-human-mode-content.js';
import { ContactsSidebar, type ContactsSidebarTab } from './chat-relationship-rail.js';
import { useHumanChatList } from './use-human-chat-list.js';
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
  contactsOpen,
  canShowRail,
  hasVisibleConversations,
  suppressZeroPrompt,
  onDiscoverPartners,
}: {
  contactsOpen: boolean;
  canShowRail: boolean;
  hasVisibleConversations: boolean;
  suppressZeroPrompt: boolean;
  onDiscoverPartners: () => void;
}) {
  const { t } = useTranslation();
  const mode = contactsOpen
    ? 'contacts-open'
    : !canShowRail || suppressZeroPrompt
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
  const sdk = useDesktopRendererSdk();
  const { auth, accountId, scope } = useContactsScope();
  const { appActivity, recentPartners } = useSystemEntry();
  const { targets } = useChatSidebarData(auth.status);
  const humans = useHumanChatList(auth.status);
  const requests = useReceivedFriendRequests().data?.pages[0]?.total ?? 0;

  const hasPartnerProfile = Boolean(destination.partnerManagerAnchorId || destination.partner);
  const hasUserProfile = Boolean(destination.profileId);
  const humanChat = destination.chat?.mode === 'human' ? destination.chat : undefined;
  const hasHuman = Boolean(humanChat?.targetId || humanChat?.threadId);
  const side = destination.partnerChat || destination.conversationFilter === 'partner' || destination.contactView === 'partners'
    ? 'companion'
    : 'human';
  const defaultTab: ContactsSidebarTab = destination.contactView === 'partners' || hasPartnerProfile
    ? 'partners'
    : hasUserProfile || (humanChat?.contactsSection && humanChat.contactsSection !== 'conversations')
      ? 'friends'
      : 'conversations';

  const [tabState, setTabState] = useState<{ entryKey: string; tab: ContactsSidebarTab } | null>(null);
  const canShowRail = auth.status === 'authenticated' || auth.status === 'refresh-pending';
  const activeTab: ContactsSidebarTab = tabState?.entryKey === entryKey ? tabState.tab : defaultTab;
  const contactsOpen = canShowRail && activeTab !== 'conversations';

  const [failedScope, setFailedScope] = useState<string | null>(null);
  const openingPartner = useRef(0);
  const references = useQuery({
    queryKey: ['home-rail-agent-references', scope],
    queryFn: () => sdk.appProduct().agents.listReferences(),
    enabled: auth.status === 'authenticated',
    staleTime: 15_000,
    retry: false,
  });
  const selectedPartner = destination.partnerChat?.localAgentRef;
  const selectedReference = useQuery({
    queryKey: ['home-rail-selected-reference', scope, selectedPartner],
    queryFn: () => sdk.resolveDesktopAgentReference({ localAgentRef: selectedPartner! }),
    enabled: auth.status === 'authenticated' && Boolean(selectedPartner),
    staleTime: 15_000,
    retry: false,
  });

  const humanTargets = useMemo(() => targets.filter(target => target.source === 'human'), [targets]);
  const humanSessionTargets = useMemo(
    () => humanTargets.filter(target => Boolean(target.canonicalSessionId)),
    [humanTargets],
  );
  const partnerTargets = useMemo(
    () => toRecentAgentTargets(references.data ?? [], appActivity.recent.records),
    [references.data, appActivity.recent.records],
  );
  const visibleRailTargets = side === 'companion' ? partnerTargets : humanSessionTargets;
  const loadingSideTargets = auth.status === 'refresh-pending'
    || (side === 'companion' ? references.isLoading : humans.isLoading);
  const sideTargetsFailed = side === 'companion' ? references.isError : humans.isError;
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
    : humanChat?.targetId ?? humanSessionTargets.find(target => target.canonicalSessionId === humanChat?.threadId)?.id ?? null;

  const selectTab = (tab: ContactsSidebarTab) => {
    setTabState({ entryKey, tab });
  };

  const selectTarget = (target: ConversationTargetSummary) => {
    if (target.source === 'human' && target.canonicalSessionId) {
      setTabState(null);
      sidebarRef.current?.close();
      void navigation.push({ id: 'contacts', chat: { mode: 'human', targetId: target.id, threadId: target.canonicalSessionId } });
      return;
    }
    if (target.source !== 'agent') return;
    const account = captureAccountActionScope(store);
    if (!account) return;
    const position = captureHomeNavigationScope(navigation);
    const request = ++openingPartner.current;
    const current = () => account.isCurrent() && position.isCurrent() && request === openingPartner.current;
    setFailedScope(null);
    void (async () => {
      const known = recentPartners?.find(partner => partner.activityAgentRef === target.metadata?.activityAgentRef);
      const localAgentRef = known?.localAgentRef ??
        (await resolvePartnerForHandle(sdk, accountId, target.id)).partner.localAgentRef;
      if (current()) {
        setTabState(null);
        sidebarRef.current?.close();
        await navigation.push({ id: 'contacts', partnerChat: { localAgentRef } });
      }
    })().catch(() => { if (current()) setFailedScope(scope); }).finally(() => { position.dispose(); account.dispose(); });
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

  const sidebarRef = useRef<DesktopModuleSidebarHandle>(null);
  const sidebar = canShowRail ? (
    <ContactsSidebar
      sidebarRef={sidebarRef}
      targets={[...humanSessionTargets, ...partnerTargets]}
      selectedId={selectedId}
      side={side}
      activeTab={activeTab}
      selectionKey={stageKey}
      pendingRequests={requests}
      friendsContent={
        <HumanContactsPanel
          unreadByUserId={unreadByUserId}
          onOpenConversation={() => setTabState(null)}
        />
      }
      partnersContent={
        <PartnerDirectory onOpenConversation={() => setTabState(null)} />
      }
      onSelect={selectTarget}
      onSwitch={nextSide => {
        setTabState({ entryKey, tab: 'conversations' });
        sidebarRef.current?.open();
        void navigation.push({ id: 'contacts', conversationFilter: nextSide === 'companion' ? 'partner' : 'human' });
      }}
      onTabChange={selectTab}
      onMore={side === 'human' && humans.hasNextPage && !humans.isFetchingNextPage ? () => { void humans.fetchNextPage(); } : undefined}
    />
  ) : undefined;

  return (
    <DesktopUnifiedStageLayout
      data-testid="contacts-page"
      sidebar={sidebar}
      contentPaneClassName="relative"
    >
      <motion.div
        key={stageKey}
        initial={reducedMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={stageTransition}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {hasPartnerProfile ? (
          <PartnersPanel onBackToContacts={() => { selectTab('partners'); sidebarRef.current?.open(); }} />
        ) : hasUserProfile ? (
          <ProfilePanel embedded onBackToContacts={() => { selectTab('friends'); sidebarRef.current?.open(); }} />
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
        ) : canShowRail && !contactsOpen && side === 'human' && humans.isError && humanSessionTargets.length === 0 ? (
          <DesktopStageContent fillHeight contentClassName="items-center justify-center">
            <InlineAlert tone="warning" action={<Button size="sm" onClick={() => void humans.refetch()}>{t('Common.retry')}</Button>}>
              {t('Chat.contactsConversationsUnavailable')}
            </InlineAlert>
          </DesktopStageContent>
        ) : (
          <DesktopStageContent fillHeight contentClassName="items-center justify-center">
            <ContactsEmptyStage
              contactsOpen={contactsOpen}
              canShowRail={canShowRail}
              hasVisibleConversations={visibleRailTargets.length > 0}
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
        )}
      </motion.div>

      {failedScope === scope || (side === 'companion' && references.isError) ? (
        <InlineAlert
          tone="warning"
          className="absolute right-6 top-4 z-10"
          action={references.isError ? <Button size="sm" onClick={() => { void references.refetch(); }}>{t('Common.retry')}</Button> : undefined}
        >
          {t('runtimeConfig.partners.unavailable')}
        </InlineAlert>
      ) : null}
    </DesktopUnifiedStageLayout>
  );
}

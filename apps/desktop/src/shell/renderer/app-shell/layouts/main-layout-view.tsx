import { useHomeAppActivity } from '../../features/system-entry/system-entry-context.js';
import { messageCenterActivities, unreadCompanionReplies } from '../../features/home/home-app-activity-model.js';
import { useHumanChatList } from '../../features/chat/use-human-chat-list.js';
import { openHomeSettings } from '../../features/settings/settings-entry.js';
import { useHomeNavigation, useHomeDestination } from '../providers/app-store.js';
import { homeNavigationColumn } from '../providers/home-navigation.js';
// @nimi-authority: rule.nimi.desktop.shell-ui.r023
import { ExecutionNotificationPreferenceSync } from '../../features/home/execution-notices.js';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Plug } from 'lucide-react';
import logoImage from '../../assets/logo.png';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { loadNimiRealmNotificationUnreadCount } from '@nimiplatform/sdk/realm';
import { AnimatePresence, motion } from 'motion/react';
import { useAppStore, type AppTab, type AuthStatus } from '../providers/app-store';
import { EntityAvatar } from '../../components/entity-avatar.js';
import { HomeShellFrame, type HomeShellNavItem } from '@nimiplatform/home-shell-ui';
import { ConfirmDialog, NimiToaster, Tooltip } from '@nimiplatform/kit/ui';
import {
  notificationQueryKeys,
  resolveNotificationIdentityRef,
} from '../../features/notification/notification-query.js';
import { MainLayoutPanelStack } from './main-layout-panel-stack';
import {
  MainLayoutSettingsMenu,
  type SettingsMenuAnchorPosition,
  type SettingsSubmenuItemId,
} from './main-layout-settings-menu';
import { OfflineShellStrip } from './offline-shell-strip';
import {
  SHELL_CHROME_INTERACTIVE_RADIUS_CLASS,
  SHELL_CHROME_RAIL_ICON_SIZE,
  SHELL_CHROME_RAIL_ICON_STROKE_WIDTH,
  SHELL_CHROME_RAIL_ITEM_SIZE_CLASS,
  SHELL_CHROME_RAIL_SELECTED_BG_CLASS,
  SHELL_CHROME_TOOLTIP_CLASS,
} from './shell-chrome-classes';
import {
  DESKTOP_MENU_VARIANTS,
  desktopActiveIndicatorTransition,
  useDesktopInteractiveMotion,
  useDesktopReducedMotion,
} from '../../ui/motion/desktop-motion';
import { MessagesBell, renderShellNavIcon } from './navigation-config';
import { E2E_IDS } from '../../testability/e2e-ids';
import { useDesktopRendererBindings } from '../../renderer/binding-context';
import { GlobalDownloadsNavigation } from '../../features/runtime-config/global-downloads-navigation.js';
import { setHomeMessagesDrawerOpen } from '../../features/home/home-messages-drawer-state.js';
import { ProductUpdateNotice } from '../../features/home/product-update-notice.js';
import { useProductUpdate } from '../../features/home/product-update-context.js';

const GlobalMessagesDrawer = lazy(async () => ({
  default: (await import('../../features/home/nimi-overview.js')).GlobalMessagesDrawer,
}));

/** Track window focus so polling queries can pause when the app is not focused. */
function useWindowFocused(
  initialFocused: boolean,
  subscribe: (listener: (focused: boolean) => void) => () => void,
): boolean {
  const [focused, setFocused] = useState(initialFocused);
  useEffect(() => subscribe(setFocused), [subscribe]);
  return focused;
}

type MainLayoutViewProps = {
  activeTab: AppTab;
  authStatus: AuthStatus;
  displayName: string;
  userAvatarUrl: string | null;
  userEmail?: string | null;
  onNav: (tabId: string) => void;
  onSwitchAccount: () => void;
  onLogout: () => void;
  onLogin: () => void;
};

// @nimi-authority: rule.nimi.desktop.shell-ui.r001
export function MainLayoutView(props: MainLayoutViewProps) {
  const navigation = useHomeNavigation();
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const { homeReady } = useProductUpdate();
  useEffect(homeReady, [homeReady]);
  const authUser = useAppStore((state) => state.auth.user);

  const destination = useHomeDestination();
  const homeEntryDestination = destination.homeSection ?? 'overview';
  const hasMessageTimeline = destination.id === 'notification' || (destination.id === 'home' && homeEntryDestination === 'overview');
  useLayoutEffect(() => () => setHomeMessagesDrawerOpen(false), [destination.id, homeEntryDestination, authUser?.id]);
  const downloadsActive = props.activeTab === 'downloads';
  const exploreActiveSection = destination.exploreSection ?? 'worlds';
  const exploreSearchText = destination.search ?? '';
  const showPrimaryRail = useAppStore(state => state.primaryRailVisible);
  const navigationColumn = homeNavigationColumn(destination);
  const notificationIdentityRef = useMemo(
    () => resolveNotificationIdentityRef(props.authStatus, authUser),
    [props.authStatus, authUser],
  );
  const notificationQueryIdentityRef = notificationIdentityRef ?? 'missing-auth-identity';
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [pendingAccountAction, setPendingAccountAction] = useState<'logout' | 'switch-account' | null>(null);
  const [settingsMenuPosition, setSettingsMenuPosition] = useState<SettingsMenuAnchorPosition>({
    bottom: 16,
    left: 58,
  });
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useDesktopReducedMotion();
  const interactiveMotion = useDesktopInteractiveMotion();

  // Keep-alive: once the runtime tab is visited, keep the component mounted (display:none
  // when inactive) so that subsequent visits are instant — no re-init, no re-hydration.
  const runtimeActive = ['runtime', 'cloud', 'diagnostics'].includes(props.activeTab);
  const runtimeEverMountedRef = useRef(false);
  if (runtimeActive) runtimeEverMountedRef.current = true;
  const runtimeEverMounted = runtimeEverMountedRef.current;

  const windowFocused = useWindowFocused(
    bindings.app.projection.windowFocused(),
    bindings.app.events.subscribeWindowFocus,
  );
  const unreadCountQuery = useQuery({
    queryKey: notificationQueryKeys.topbarUnreadCount(notificationQueryIdentityRef),
    queryFn: async () => loadNimiRealmNotificationUnreadCount(bindings.sdk.realm()),
    enabled: props.authStatus === 'authenticated' && Boolean(notificationIdentityRef),
    staleTime: 15_000,
    refetchInterval: windowFocused ? 30_000 : false,
  });

  const messageActivity = useHomeAppActivity();
  const activityUnread = useMemo(() => messageCenterActivities(messageActivity.pending, messageActivity.recent)
    .some(record => record.userView.unread), [messageActivity.pending, messageActivity.recent]);
  const humanChats = useHumanChatList(props.authStatus);
  const hasUnreadCompanion = useMemo(() => unreadCompanionReplies(messageActivity.recent.records).size > 0, [messageActivity.recent.records]);
  const hasUnreadHumanChat = humanChats.data?.items.some(chat => chat.unreadCount > 0);
  const hasUnreadMessages = (unreadCountQuery.data?.total ?? 0) > 0 || activityUnread;
  const integrationsRailActive = props.activeTab === 'home' && homeEntryDestination === 'integrations';
  const homeRailActive = navigationColumn === 'home' && !integrationsRailActive;

  const updateSettingsMenuPosition = useCallback(() => {
    const triggerRect = settingsTriggerRef.current?.getBoundingClientRect();
    if (!triggerRect) {
      setSettingsMenuPosition({ bottom: 16, left: 58 });
      return;
    }
    const viewportHeight = bindings.app.projection.viewportHeight();
    setSettingsMenuPosition({
      bottom: Math.max(8, Math.round(viewportHeight - triggerRect.bottom)),
      left: Math.max(12, Math.round(triggerRect.right + 10)),
    });
  }, [bindings]);

  useLayoutEffect(() => {
    if (settingsMenuOpen) {
      updateSettingsMenuPosition();
    }
  }, [settingsMenuOpen, updateSettingsMenuPosition]);

  useEffect(() => {
    if (!settingsMenuOpen) {
      return;
    }
    return bindings.app.events.subscribeWindowResize(updateSettingsMenuPosition);
  }, [bindings, settingsMenuOpen, updateSettingsMenuPosition]);

  useEffect(() => {
    if (!settingsMenuOpen) {
      return;
    }
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (settingsTriggerRef.current?.contains(target)) {
        return;
      }
      if (settingsMenuRef.current?.contains(target)) {
        return;
      }
      setSettingsMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSettingsMenuOpen(false);
        settingsTriggerRef.current?.focus();
      }
    };
    const unsubscribePointerDown = bindings.app.events.subscribeDocumentPointerDown(onPointerDown);
    const unsubscribeKeyDown = bindings.app.events.subscribeWindowKeyDown(onKeyDown);
    return () => {
      unsubscribeKeyDown();
      unsubscribePointerDown();
    };
  }, [bindings, settingsMenuOpen]);

  useEffect(() => {
    setSettingsMenuOpen(false);
  }, [props.activeTab, showPrimaryRail]);

  const currentUserAvatarSeed = String(authUser?.id || authUser?.handle || props.displayName);
  const avatarNode = (
    <EntityAvatar
      imageUrl={props.userAvatarUrl}
      name={props.displayName}
      seed={currentUserAvatarSeed}
      kind="human"
      sizeClassName="h-6 w-6"
      className="shrink-0"
      textClassName="text-[11px] font-semibold"
    />
  );
  const isSettingsMenuItemActive = (itemId: SettingsSubmenuItemId): boolean => {
    if (itemId === 'profile') {
      return props.activeTab === 'profile';
    }
    if (itemId === 'settings') {
      return props.activeTab === 'settings';
    }
    return false;
  };

  const openSettingsSubmenuItem = (itemId: SettingsSubmenuItemId) => {
    if (itemId === 'profile') {
      props.onNav('profile');
      setSettingsMenuOpen(false);
      return;
    }
    if (itemId === 'settings') {
      void openHomeSettings(navigation);
      setSettingsMenuOpen(false);
      return;
    }
    if (itemId === 'support') {
      void openHomeSettings(navigation, 'troubleshooting');
      setSettingsMenuOpen(false);
      return;
    }
    if (itemId === 'logout') {
      setPendingAccountAction('logout');
      setSettingsMenuOpen(false);
    }
  };

  const toggleSettingsMenuFromSidebar = () => {
    if (settingsMenuOpen) {
      setSettingsMenuOpen(false);
      return;
    }
    updateSettingsMenuPosition();
    setSettingsMenuOpen(true);
  };

  const accountActive = props.activeTab === 'profile' || props.activeTab === 'settings';
  function destinationItem(
    id: 'home' | 'explore' | 'apps' | 'runtime' | 'cloud' | 'connections' | 'integrations' | 'contacts',
    label: string,
  ): HomeShellNavItem {
    const active = id === 'home' ? homeRailActive
      : id === 'integrations' ? integrationsRailActive : navigationColumn === id;
    return {
      label,
      active,
      render: (control) => (
        <motion.button
          {...control}
          {...interactiveMotion}
          type="button"
          layout={id !== 'home' && !reducedMotion}
          data-testid={id === 'integrations' ? 'integrations-rail-entry' : E2E_IDS.navTab(id)}
          data-nimi-semantic-id={id === 'home' ? 'desktop-main-shell-primary' : undefined}
          onClick={() => {
            setSettingsMenuOpen(false);
            if (id === 'integrations') {
              void navigation.push({ id: 'home', homeSection: 'integrations' });
            } else {
              props.onNav(id);
            }
          }}
        />
      ),
    };
  }

  return (
    <>
      <ExecutionNotificationPreferenceSync />
      <HomeShellFrame
        data-testid={E2E_IDS.mainShell}
        navLabel="Nimi Home"
        logoSrc={logoImage}
        railVisible={showPrimaryRail}
        reducedMotion={reducedMotion}
        railTestId={E2E_IDS.shellSidebarRail}
        stageTestId="desktop-unified-stage-card"
        stageCardClassName="desktop-unified-stage-card"
        beforeStage={<NimiToaster dismissLabel={t('Common.close', { defaultValue: 'Close' })} />}
        navigation={{
          home: destinationItem('home', t('Navigation.home', { defaultValue: 'Home' })),
          explore: destinationItem('explore', t('Navigation.explore', { defaultValue: 'Explore' })),
          apps: destinationItem('apps', t('Navigation.apps', { defaultValue: 'Apps' })),
          runtime: {
            ...destinationItem('runtime', t('Navigation.runtime', { defaultValue: 'AI Capabilities' })),
            icon: renderShellNavIcon('runtime'),
          },
          cloud: {
            ...destinationItem('cloud', t('Navigation.cloud', { defaultValue: 'Cloud Services' })),
            icon: renderShellNavIcon('cloud'),
          },
          connections: destinationItem('connections', t('Navigation.connections', { defaultValue: 'Connections & access' })),
          integrations: {
            ...destinationItem('integrations', t('Integrations.title')),
            icon: <Plug size={SHELL_CHROME_RAIL_ICON_SIZE} strokeWidth={SHELL_CHROME_RAIL_ICON_STROKE_WIDTH} />,
          },
          contacts: {
            ...destinationItem('contacts', t('Navigation.contacts', { defaultValue: 'Contacts & Conversations' })),
            icon: renderShellNavIcon('contacts'),
            badge: hasUnreadHumanChat || hasUnreadCompanion ? t('Chat.rail.unreadChats') : undefined,
          },
        }}
        utilities={(
          <>
            <ProductUpdateNotice />
            <div className={`relative flex ${SHELL_CHROME_RAIL_ITEM_SIZE_CLASS} items-center justify-center ${SHELL_CHROME_INTERACTIVE_RADIUS_CLASS}`}>
              {downloadsActive ? (
                <motion.span
                  layoutId="home-shell-active-nav-indicator"
                  className={`pointer-events-none absolute inset-0 rounded-[inherit] ${SHELL_CHROME_RAIL_SELECTED_BG_CLASS}`}
                  transition={desktopActiveIndicatorTransition(reducedMotion)}
                  aria-hidden="true"
                />
              ) : null}
              <div className="relative z-10 [&_button[aria-current='page']]:bg-transparent">
                <GlobalDownloadsNavigation selected={downloadsActive} onOpen={() => props.onNav('downloads')} />
              </div>
            </div>
            <MessagesBell hasUnread={hasUnreadMessages} />
            <Tooltip
              content={t('Common.openAccountMenu')}
              placement="right"
              contentClassName={SHELL_CHROME_TOOLTIP_CLASS}
            >
              <motion.button
                ref={settingsTriggerRef}
                type="button"
                data-testid="desktop-account-menu-trigger"
                aria-haspopup="menu"
                onKeyDown={event => {
                  if (event.key !== 'ArrowDown') return;
                  event.preventDefault();
                  if (settingsMenuOpen) settingsMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
                  else toggleSettingsMenuFromSidebar();
                }}
                onClick={toggleSettingsMenuFromSidebar}
                whileHover={interactiveMotion.whileHover}
                whileTap={interactiveMotion.whileTap}
                transition={interactiveMotion.transition}
                className={`flex ${SHELL_CHROME_RAIL_ITEM_SIZE_CLASS} items-center justify-center p-0 text-[var(--nimi-text-primary)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nimi-focus-ring-color)] ${SHELL_CHROME_INTERACTIVE_RADIUS_CLASS} ${
                  (settingsMenuOpen || accountActive)
                    ? SHELL_CHROME_RAIL_SELECTED_BG_CLASS
                    : 'hover:bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,transparent)]'
                }`}
                aria-label={t('Common.openAccountMenu')}
                aria-expanded={settingsMenuOpen}
                aria-controls={settingsMenuOpen ? 'desktop-account-menu' : undefined}
                aria-current={accountActive ? 'page' : undefined}
              >
                {avatarNode}
              </motion.button>
            </Tooltip>
          </>
        )}
      >
        <OfflineShellStrip />

        <MainLayoutPanelStack
          activeTab={props.activeTab}
          exploreActiveSection={exploreActiveSection}
          exploreSearchText={exploreSearchText}
          runtimeActive={runtimeActive}
          runtimeEverMounted={runtimeEverMounted}
          onExploreSectionChange={section => void navigation.push({ ...destination, id: 'explore', exploreSection: section,
            search: destination.search ?? '' })}
          onExploreSearchTextChange={search => void navigation.replace({ ...destination, id: 'explore', exploreSection: destination.exploreSection ?? 'worlds', search })}
        />
      </HomeShellFrame>

      {!hasMessageTimeline ? (
        <Suspense fallback={null}>
          <GlobalMessagesDrawer />
        </Suspense>
      ) : null}

      <AnimatePresence initial={false}>
        {settingsMenuOpen ? (
          <motion.div
            key="settings-menu"
            id="desktop-account-menu"
            onBlur={event => {
              const next = event.relatedTarget;
              if (next instanceof Node && next !== settingsTriggerRef.current && !event.currentTarget.contains(next)) {
                setSettingsMenuOpen(false);
              }
            }}
            ref={settingsMenuRef}
            custom={reducedMotion}
            variants={DESKTOP_MENU_VARIANTS}
            initial="initial"
            animate="animate"
            exit="exit"
            className="fixed z-[var(--nimi-z-popover)] origin-bottom-left max-md:!left-auto max-md:right-3 max-md:!bottom-11 max-md:origin-bottom-right"
            style={{
              bottom: settingsMenuPosition.bottom,
              left: settingsMenuPosition.left,
            }}
          >
            <MainLayoutSettingsMenu
              userAvatarUrl={props.userAvatarUrl}
              userSeed={currentUserAvatarSeed}
              displayName={props.displayName}
              userEmail={props.userEmail}
              isItemActive={isSettingsMenuItemActive}
              onOpenItem={openSettingsSubmenuItem}
              onEditProfile={() => {
              void openHomeSettings(navigation, 'profile');
              setSettingsMenuOpen(false);
              }}
              onSwitchAccount={() => {
              setPendingAccountAction('switch-account');
              setSettingsMenuOpen(false);
              }}
              onLogout={() => {
              setPendingAccountAction('logout');
              setSettingsMenuOpen(false);
              }}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>

      <ConfirmDialog
        open={pendingAccountAction !== null}
        title={
          pendingAccountAction === 'switch-account'
            ? t('Menu.switchAccountConfirmTitle', { defaultValue: 'Switch account?' })
            : t('Menu.logoutConfirmTitle', { defaultValue: 'Log out of your current account?' })
        }
        message={
          pendingAccountAction === 'switch-account'
            ? t('Menu.switchAccountConfirmBody', {
                defaultValue:
                  'You will be signed out of the current account and returned to the sign-in screen.',
              })
            : null
        }
        confirmLabel={
          pendingAccountAction === 'switch-account'
            ? t('Menu.switchAccountConfirmAction', { defaultValue: 'Switch account' })
            : t('Menu.logoutConfirmAction', { defaultValue: 'Log Out' })
        }
        cancelLabel={t('Common.cancel', { defaultValue: 'Cancel' })}
        confirmTone="primary"
        onConfirm={() => {
          const action = pendingAccountAction;
          setPendingAccountAction(null);
          if (action === 'switch-account') {
            props.onSwitchAccount();
          } else if (action === 'logout') {
            props.onLogout();
          }
        }}
        onClose={() => setPendingAccountAction(null)}
      />
    </>
  );
}

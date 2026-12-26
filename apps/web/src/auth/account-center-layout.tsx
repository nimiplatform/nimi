import {
  HomeShellFrame,
  HomeStageContent,
  HomeStageLayout,
  type HomeShellNavGroup,
  type HomeShellNavItem,
  type HomeStageContentWidth,
} from '@nimiplatform/home-shell-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate, type Blocker } from 'react-router-dom';
import {
  AppWindow,
  ArrowDownToLine,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Compass,
  Cpu,
  Database,
  House,
  LogOut,
  Monitor,
  Pencil,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  UsersRound,
} from 'lucide-react';
import {
  AnimatePresence,
  Surface,
  Tooltip,
  getAvatarMonogram,
  motion,
  nimiOverlayPanelMotion,
  resolveAvatarMeshPalette,
  useNimiReducedMotion,
} from '@nimiplatform/kit/ui';
import { useAccountCopy, type AccountCopyKey } from './account-center-copy.js';
import { STOREFRONT_SEARCH_MAX_LENGTH } from '@nimiplatform/storefront-ui/core';
import { accountHandle } from './account-center-model.js';
import { LanguageToggle } from '../shared/language-toggle.js';
import { usePublicPageLocale } from '../shared/use-page-locale.js';
import { withLocaleQuery } from '../shared/locale.js';

const ACCOUNT_LOCALE_OPTIONS = {
  zh: {
    en: 'English',
    zh: '中文',
    switchToEn: '切换为英文',
    switchToZh: '切换为中文',
  },
  en: {
    en: 'English',
    zh: '中文',
    switchToEn: 'Switch to English',
    switchToZh: 'Switch to Chinese',
  },
} as const;

type SettingsNavItem = readonly [to: string, label: AccountCopyKey, icon: typeof House];
type SettingsNavGroup = readonly [heading: AccountCopyKey, items: readonly SettingsNavItem[]];

const primaryMobilePopoverItems: readonly SettingsNavItem[] = [
  ['/account', 'navPortal', House],
  ['/account/explore', 'navExplore', Compass],
  ['/account/apps', 'navApps', AppWindow],
  ['/account/runtime', 'runtimeNav', Cpu],
  ['/account/download', 'navDownloadDesktop', ArrowDownToLine],
];

const identityMenuItems: readonly SettingsNavItem[] = [
  ['/account/profile', 'profile', UserRound],
  ['/account/friends', 'friends', UsersRound],
  ['/account/privacy', 'privacy', SlidersHorizontal],
];

const securityMenuItems: readonly SettingsNavItem[] = [
  ['/account/security', 'security', ShieldCheck],
  ['/account/sessions', 'sessions', Monitor],
  ['/account/data', 'data', Database],
];

const settingsSidebarGroups: readonly SettingsNavGroup[] = [
  ['navGroupIdentity', identityMenuItems],
  ['navGroupSecurity', securityMenuItems],
];

type AccountLayoutMode = 'portal' | 'explore' | 'apps' | 'host' | 'download' | 'settings' | 'connect';

function resolveLayoutMode(pathname: string): AccountLayoutMode {
  const segment = pathname.replace(/\/+$/, '').split('/')[2] || '';
  if (!segment) return 'portal';
  if (segment === 'explore') return 'explore';
  if (segment === 'apps') return 'apps';
  if (segment === 'runtime') return 'host';
  if (segment === 'download') return 'download';
  if (segment === 'connect') return 'connect';
  if (['profile', 'friends', 'privacy', 'security', 'sessions', 'data', 'delete'].includes(segment)) {
    return 'settings';
  }
  return 'portal';
}

export function AccountAvatar({
  user,
  size = 'normal',
}: {
  user: { id?: unknown; displayName?: unknown; handle?: unknown; avatarUrl?: unknown };
  size?: 'normal' | 'large' | 'small';
}) {
  const name = String(user.displayName || user.handle || 'N');
  const url = typeof user.avatarUrl === 'string' && user.avatarUrl.trim() ? user.avatarUrl : null;
  const seed = String(user.id || user.handle || user.displayName || 'N');
  const palette = url ? null : resolveAvatarMeshPalette(seed);
  return (
    <span
      className={`ac-avatar ac-avatar--${size}`}
      data-nimi-avatar-mesh={palette?.id}
    >
      {url ? (
        <img src={url} alt="" />
      ) : (
        <span aria-hidden="true">{getAvatarMonogram(name)}</span>
      )}
    </span>
  );
}

export function AccountHeading({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <header className="ac-page-heading">
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {action}
    </header>
  );
}

export function AccountFeedback({
  error,
  message,
}: {
  error?: string | null;
  message?: string | null;
}) {
  return (
    <>
      {error ? (
        <p className="ac-feedback ac-feedback--error" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="ac-feedback" role="status">
          {message}
        </p>
      ) : null}
    </>
  );
}

function IdentityMenu({
  placement,
  user,
  displayName,
  secondaryIdentity,
  twoFactor,
  hasPendingRequests,
  pendingReceivedCount,
  isDeleteRoute,
  working,
  onSignOut,
}: {
  placement: 'rail' | 'topbar' | 'home';
  user: Record<string, unknown>;
  displayName: string;
  secondaryIdentity: string | null;
  twoFactor: boolean;
  hasPendingRequests: boolean;
  pendingReceivedCount: number | null;
  isDeleteRoute: boolean;
  working: boolean;
  onSignOut: () => void;
}) {
  const c = useAccountCopy();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuPopoverRef = useRef<HTMLDivElement>(null);
  const openViaKeyboardRef = useRef(false);
  const reducedMotion = useNimiReducedMotion();
  const popoverMotion = nimiOverlayPanelMotion({
    kind: 'popover',
    side: placement === 'rail' ? 'right' : 'bottom',
    align: 'end',
    reducedMotion,
  });

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!menuOpen) return;
    if (openViaKeyboardRef.current) {
      openViaKeyboardRef.current = false;
      window.requestAnimationFrame(() => {
        const items = menuPopoverRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)');
        items?.[0]?.focus({ preventScroll: true });
      });
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setMenuOpen(false);
        menuTriggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (!menuPopoverRef.current?.contains(document.activeElement)) return;
      const items = Array.from(
        menuPopoverRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'),
      ).filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const currentIndex = items.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(currentIndex + 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(currentIndex - 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (menuContainerRef.current?.contains(event.target)) return;
      setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [menuOpen]);

  const popoverId = placement === 'rail' ? 'ac-identity-popover-rail' : 'ac-identity-popover';

  const triggerButton = placement === 'rail' ? (
    <Tooltip content={displayName} placement="right">
      <button
        ref={menuTriggerRef}
        type="button"
        data-testid="home-shell-account-trigger"
        className={`relative mx-auto flex h-8 w-8 items-center justify-center rounded-full transition-transform duration-[var(--nimi-motion-fast)] hover:ring-2 hover:ring-[var(--nimi-border-strong)] active:scale-[var(--nimi-motion-pressed-scale)] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-[length:var(--nimi-focus-ring-width)] focus-visible:ring-[color:var(--nimi-focus-ring-color)] focus-visible:ring-offset-1${menuOpen ? ' ring-2 ring-[var(--nimi-action-primary-bg)]' : ''}`}
        aria-label={displayName}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-controls={popoverId}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
            openViaKeyboardRef.current = true;
            if (event.key === 'ArrowDown' && !menuOpen) {
              event.preventDefault();
              setMenuOpen(true);
            }
          }
        }}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <AccountAvatar user={user} size="small" />
        {hasPendingRequests ? (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[var(--nimi-action-primary-bg)] ring-2 ring-[var(--nimi-surface-canvas)]"
          />
        ) : null}
      </button>
    </Tooltip>
  ) : (
    <button
      ref={menuTriggerRef}
      type="button"
      aria-label={displayName}
      className={`ac-identity-trigger${menuOpen ? ' is-open' : ''}`}
      aria-expanded={menuOpen}
      aria-haspopup="menu"
      aria-controls={popoverId}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          openViaKeyboardRef.current = true;
          if (event.key === 'ArrowDown' && !menuOpen) {
            event.preventDefault();
            setMenuOpen(true);
          }
        }
      }}
      onClick={() => setMenuOpen((open) => !open)}
    >
      <AccountAvatar user={user} size="small" />
      <span className="ac-identity-trigger-name">{displayName}</span>
      {hasPendingRequests ? <span className="ac-identity-trigger-dot" aria-hidden="true" /> : null}
      <ChevronDown size={15} aria-hidden="true" className="ac-identity-trigger-chevron" />
    </button>
  );

  return (
    <div
      className={`ac-identity-menu${placement === 'rail' ? ' ac-identity-menu--rail' : ''}`}
      ref={menuContainerRef}
      onBlur={(event) => {
        if (!menuOpen) return;
        const next = event.relatedTarget;
        if (next instanceof Node && menuContainerRef.current?.contains(next)) return;
        setMenuOpen(false);
      }}
    >
      {triggerButton}

      <AnimatePresence>
        {menuOpen ? (
          <motion.div
            ref={menuPopoverRef}
            {...popoverMotion}
            style={{
              ...popoverMotion.style,
              transformOrigin: placement === 'rail' ? 'bottom left' : 'top right',
            }}
            className={
              placement === 'rail'
                ? 'ac-identity-popover-motion ac-identity-popover-motion--rail'
                : 'ac-identity-popover-motion'
            }
          >
            <Surface
              as="div"
              material="solid"
              tone="overlay"
              elevation="floating"
              padding="none"
              id={popoverId}
              className="ac-identity-popover"
              role="menu"
            >
              <div className="ac-popover-person">
                <AccountAvatar user={user} size="normal" />
                <div className="ac-popover-person-copy">
                  <strong>{displayName}</strong>
                  {secondaryIdentity ? <small>{secondaryIdentity}</small> : null}
                </div>
                <Link
                  to="/account/profile"
                  role="menuitem"
                  className="ac-popover-edit"
                  title={c('edit')}
                  aria-label={c('edit')}
                >
                  <Pencil size={15} aria-hidden="true" />
                </Link>
              </div>

              <div className="ac-popover-divider ac-popover-divider--accent" aria-hidden="true" />

              {placement === 'topbar' ? (
                <div className="ac-popover-mobile-nav">
                  {primaryMobilePopoverItems.map(([to, label, Icon]) => (
                    <NavLink
                      key={to}
                      to={to}
                      end={to === '/account'}
                      role="menuitem"
                      className={({ isActive }) => `ac-popover-item${isActive ? ' is-active' : ''}`}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span className="ac-popover-item-label">{c(label)}</span>
                      <ChevronRight size={14} aria-hidden="true" className="ac-popover-chevron" />
                    </NavLink>
                  ))}
                  <div className="ac-popover-divider" aria-hidden="true" />
                </div>
              ) : null}

              <div className="ac-popover-group">
                <span className="ac-popover-group-label">{c('navGroupIdentity')}</span>
                <div className="ac-popover-list">
                  {identityMenuItems.map(([to, label, Icon]) => (
                    <NavLink
                      key={to}
                      to={to}
                      role="menuitem"
                      className={({ isActive }) => `ac-popover-item${isActive ? ' is-active' : ''}`}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span className="ac-popover-item-label">{c(label)}</span>
                      {to === '/account/friends' && hasPendingRequests ? (
                        <span className="ac-badge">{pendingReceivedCount}</span>
                      ) : null}
                      <ChevronRight size={14} aria-hidden="true" className="ac-popover-chevron" />
                    </NavLink>
                  ))}
                </div>
              </div>

              <div className="ac-popover-group">
                <span className="ac-popover-group-label">{c('navGroupSecurity')}</span>
                <div className="ac-popover-list">
                  {securityMenuItems.map(([to, label, Icon]) => (
                    <NavLink
                      key={to}
                      to={to}
                      role="menuitem"
                      className={({ isActive }) =>
                        `ac-popover-item${isActive || (to === '/account/data' && isDeleteRoute) ? ' is-active' : ''}`
                      }
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span className="ac-popover-item-label">{c(label)}</span>
                      {to === '/account/security' ? (
                        <span className={`ac-popover-pill${twoFactor ? ' is-enabled' : ''}`}>
                          {c(twoFactor ? 'enabled' : 'notEnabled')}
                        </span>
                      ) : null}
                      <ChevronRight size={14} aria-hidden="true" className="ac-popover-chevron" />
                    </NavLink>
                  ))}
                </div>
              </div>

              <div className="ac-popover-divider" aria-hidden="true" />

              <div className="ac-popover-list ac-popover-list--bottom">
                <Link to="/account/download" role="menuitem" className="ac-popover-item">
                  <ArrowDownToLine size={16} aria-hidden="true" />
                  <span className="ac-popover-item-label">{c('navDownloadDesktop')}</span>
                  <ChevronRight size={14} aria-hidden="true" className="ac-popover-chevron" />
                </Link>
                <Link to="/account/recovery" role="menuitem" className="ac-popover-item">
                  <CircleHelp size={16} aria-hidden="true" />
                  <span className="ac-popover-item-label">{c('help')}</span>
                  <ChevronRight size={14} aria-hidden="true" className="ac-popover-chevron" />
                </Link>
                <button
                  type="button"
                  role="menuitem"
                  className="ac-popover-item ac-popover-item--danger"
                  disabled={working}
                  onClick={onSignOut}
                >
                  <LogOut size={16} aria-hidden="true" />
                  <span className="ac-popover-item-label">{c('signOut')}</span>
                  <ChevronRight size={14} aria-hidden="true" className="ac-popover-chevron" />
                </button>
              </div>
            </Surface>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function HomeNavigation({ locale }: { locale: 'zh' | 'en' }) {
  const c = useAccountCopy();
  const navigate = useNavigate();
  const searchLabel = c('overviewSearchAppsPlaceholder');
  return (
    <>
      <nav className="ac-home-nav" aria-label="Nimi Home">
        <NavLink end to={withLocaleQuery('/account', locale)}>{c('navPortal')}</NavLink>
        <NavLink to={withLocaleQuery('/account/apps', locale)}>{c('navApps')}</NavLink>
        <NavLink to={withLocaleQuery('/account/explore', locale)}>{c('navExplore')}</NavLink>
      </nav>
      <form
        className="ac-home-search"
        role="search"
        aria-label={searchLabel}
        onSubmit={(event) => {
          event.preventDefault();
          const query = String(new FormData(event.currentTarget).get('q') ?? '').trim();
          const params = new URLSearchParams({ lang: locale });
          if (query) params.set('q', query);
          navigate(`/account/apps?${params}`);
        }}
      >
        <button type="submit" aria-label={searchLabel}><Search size={16} aria-hidden="true" /></button>
        <input type="search" name="q" aria-label={searchLabel} placeholder={searchLabel} maxLength={STOREFRONT_SEARCH_MAX_LENGTH} />
      </form>
    </>
  );
}

const RAIL_DESTINATIONS: Readonly<Record<string, { to: string; end?: boolean }>> = {
  home: { to: '/account', end: true },
  explore: { to: '/account/explore' },
  apps: { to: '/account/apps' },
  runtime: { to: '/account/runtime' },
};

export type AccountHostTopBarStatus = {
  readonly displayName: string | null;
  readonly state: 'connected' | 'online' | 'offline' | 'unbound' | 'unknown';
};

function resolveStageWidth(layoutMode: AccountLayoutMode): HomeStageContentWidth {
  if (layoutMode === 'portal' || layoutMode === 'apps' || layoutMode === 'explore') {
    return 'wide';
  }
  if (layoutMode === 'connect') {
    return 'reading';
  }
  return 'default';
}

export function AccountFrame({
  user,
  onSignOut,
  working,
  pendingReceivedCount = null,
  hostActive = false,
  hostStatus,
  children,
}: {
  user: Record<string, unknown>;
  onSignOut: () => void;
  working: boolean;
  pendingReceivedCount?: number | null;
  hostActive?: boolean;
  hostStatus?: AccountHostTopBarStatus;
  children: ReactNode;
}) {
  const c = useAccountCopy();
  const location = useLocation();
  const [locale, setLocale] = usePublicPageLocale();
  const layoutMode = resolveLayoutMode(location.pathname);
  const stageWidth = resolveStageWidth(layoutMode);
  const isHome = layoutMode === 'portal';
  const displayName = String(user.displayName || user.handle || c('profile'));
  const handle = accountHandle(user.handle);
  const email = typeof user.email === 'string' && user.email.trim() ? user.email.trim() : null;
  const secondaryIdentity = email || (handle ? `@${handle}` : null);
  const twoFactor = user.isTwoFactorEnabled === true;
  const hasPendingRequests = Boolean(pendingReceivedCount && pendingReceivedCount > 0);
  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/account';
  const isDeleteRoute = normalizedPath === '/account/delete';
  const settingsActive = layoutMode === 'settings';

  const isNavActive = (id: string) => {
    if (id === 'home') return normalizedPath === '/account';
    if (id === 'explore') return normalizedPath === '/account/explore' || normalizedPath.startsWith('/account/explore/');
    if (id === 'apps') return normalizedPath === '/account/apps' || normalizedPath.startsWith('/account/apps/');
    if (id === 'runtime') return normalizedPath === '/account/runtime';
    return false;
  };

  const pcName = hostStatus?.state === 'unbound'
    ? ''
    : hostStatus?.displayName?.trim() || (locale === 'zh' ? '我的主电脑' : 'My PC');
  const pcState = hostStatus ? {
    connected: c('overviewDirect'),
    online: c('overviewOnline'),
    offline: locale === 'zh' ? '离线' : 'Offline',
    unbound: locale === 'zh' ? '未绑定主电脑' : 'No primary PC',
    unknown: isHome && hostStatus.displayName ? c('overviewBoundBadge') : '',
  }[hostStatus.state] : '';
  const pcLabel = [pcName, pcState].filter(Boolean).join(' · ');

  const railGroups: readonly HomeShellNavGroup[] = [
    {
      id: 'discovery',
      items: [
        { id: 'home', label: c('navPortal'), icon: <House size={18} strokeWidth={1.75} aria-hidden="true" />, active: isNavActive('home'), testId: 'nav-item:home' },
        { id: 'explore', label: c('navExplore'), icon: <Compass size={18} strokeWidth={1.75} aria-hidden="true" />, active: isNavActive('explore'), testId: 'nav-item:explore' },
        { id: 'apps', label: c('navApps'), icon: <AppWindow size={18} strokeWidth={1.75} aria-hidden="true" />, active: isNavActive('apps'), testId: 'nav-item:apps' },
      ],
    },
    {
      id: 'host',
      items: [
        {
          id: 'runtime',
          label: c('runtimeNav'),
          icon: <Cpu size={18} strokeWidth={1.75} aria-hidden="true" />,
          active: isNavActive('runtime'),
          badge: hostActive,
          testId: 'nav-item:runtime',
        },
      ],
    },
  ];

  const mobileNavItems: readonly HomeShellNavItem[] = [
    { id: 'home', label: c('navPortal'), icon: <House size={18} strokeWidth={1.75} aria-hidden="true" />, active: isNavActive('home'), testId: 'mobile-nav:home' },
    { id: 'explore', label: c('navExplore'), icon: <Compass size={18} strokeWidth={1.75} aria-hidden="true" />, active: isNavActive('explore'), testId: 'mobile-nav:explore' },
    { id: 'apps', label: c('navApps'), icon: <AppWindow size={18} strokeWidth={1.75} aria-hidden="true" />, active: isNavActive('apps'), testId: 'mobile-nav:apps' },
    {
      id: 'runtime',
      label: c('runtimeNav'),
      icon: <Cpu size={18} strokeWidth={1.75} aria-hidden="true" />,
      active: isNavActive('runtime'),
      badge: hostActive,
      testId: 'mobile-nav:runtime',
    },
  ];

  const identityMenuSharedProps = {
    user,
    displayName,
    secondaryIdentity,
    twoFactor,
    hasPendingRequests,
    pendingReceivedCount,
    isDeleteRoute,
    working,
    onSignOut,
  };

  const settingsSidebar = layoutMode === 'settings' ? (
    <aside className="ac-settings-sidebar ac-settings-sidebar--stage" aria-label={c('center')}>
      <Link to="/account" className="ac-back-portal">
        <ArrowLeft size={15} aria-hidden="true" />
        <span>{c('navBackPortal')}</span>
      </Link>

      <nav className="ac-settings-nav" aria-label={c('center')}>
        {settingsSidebarGroups.map(([groupKey, items]) => (
          <div className="ac-settings-nav-group" key={groupKey}>
            <span className="ac-settings-nav-label">{c(groupKey)}</span>
            <div className="ac-settings-nav-items">
              {items.map(([to, label, Icon]) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    `ac-settings-nav-item${isActive || (to === '/account/data' && isDeleteRoute) ? ' is-active' : ''}`
                  }
                >
                  <Icon size={17} aria-hidden="true" />
                  <span className="ac-settings-nav-text">{c(label)}</span>
                  {to === '/account/friends' && hasPendingRequests ? (
                    <span className="ac-badge">{pendingReceivedCount}</span>
                  ) : null}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
        <div className="ac-settings-nav-group">
          <div className="ac-settings-nav-items">
            <NavLink
              to="/account/download"
              className={({ isActive }) => `ac-settings-nav-item${isActive ? ' is-active' : ''}`}
            >
              <ArrowDownToLine size={17} aria-hidden="true" />
              <span className="ac-settings-nav-text">{c('navDownloadDesktop')}</span>
            </NavLink>
          </div>
        </div>
      </nav>
    </aside>
  ) : undefined;

  return (
    <HomeShellFrame
      className={`ac-root ac-root--home-shell${isHome ? ' ac-home-frame' : ''}`}
      stageCardClassName={isHome ? 'ac-home-surface' : undefined}
      dataAccountLayout={layoutMode}
      navLabel="Nimi Home"
      railVisible={!isHome && layoutMode !== 'connect'}
      skipLink={(
        <a className="ac-skip" href="#account-content">
          {locale === 'zh' ? '跳到主要内容' : 'Skip to content'}
        </a>
      )}
      brandSlot={(
        <Tooltip content="Nimi Home" placement="right">
          <Link
            to={withLocaleQuery('/account', locale)}
            aria-label="Nimi Home"
            className="mx-auto flex h-8 w-8 items-center justify-center rounded-lg transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-[length:var(--nimi-focus-ring-width)] focus-visible:ring-[color:var(--nimi-focus-ring-color)]"
          >
            <img src="/logo.svg" alt="" width={22} height={22} />
          </Link>
        </Tooltip>
      )}
      desktopTopBarLeading={(
        <Link to={withLocaleQuery('/account', locale)} className={isHome ? 'ac-brand' : 'ac-brand ac-brand--compact'} aria-label="Nimi Home">
          {isHome && <img src="/logo.svg" alt="" width={32} height={32} />}
          <span>Nimi Home</span>
        </Link>
      )}
      mobileTopBarLeading={(
        <Link to={withLocaleQuery('/account', locale)} className="ac-brand" aria-label="Nimi Home">
          <img src="/logo.svg" alt="" width={24} height={24} />
          <span>Nimi Home</span>
        </Link>
      )}
      topBarTrailing={(
        <div className="ac-topbar-actions">
          {isHome && <HomeNavigation locale={locale} />}
          {hostStatus ? (
            <Link
              to={withLocaleQuery('/account/runtime', locale)}
              data-testid="home-shell-pc-status"
              data-pc-state={hostStatus.state}
              className="ac-topbar-pc-pill"
              aria-label={`${c('runtimeNav')}: ${pcLabel}`}
              title={pcLabel}
            >
              {isHome && <Monitor size={16} aria-hidden="true" />}
              <span className="ac-topbar-pc-dot" aria-hidden="true" />
              {isHome ? (
                <>
                  {pcName && <span className="ac-home-pc-name">{pcName}</span>}
                  {pcState && <span>{pcState}</span>}
                </>
              ) : <span className="ac-topbar-pc-label">{pcLabel}</span>}
            </Link>
          ) : null}

          {hasPendingRequests ? (
            <Link
              to="/account/friends?view=received"
              className="ac-friend-alert-pill"
              aria-label={`${pendingReceivedCount} ${c('overviewPendingRequests')}`}
            >
              <span className="ac-friend-alert-dot" aria-hidden="true" />
              <span>
                {pendingReceivedCount} {c('navPendingShort')}
              </span>
            </Link>
          ) : null}

          <div className="ac-topbar-lang">
            <LanguageToggle
              locale={locale}
              label={locale === 'zh' ? '语言' : 'Language'}
              options={ACCOUNT_LOCALE_OPTIONS[locale]}
              onChange={setLocale}
            />
          </div>

          <div className={isHome ? undefined : "md:hidden"}>
            <IdentityMenu placement={isHome ? 'home' : 'topbar'} {...identityMenuSharedProps} />
          </div>
        </div>
      )}
      railGroups={railGroups}
      railFooter={(
        <>
          <Tooltip content={c('center')} placement="right">
            <NavLink
              to="/account/profile"
              aria-label={c('center')}
              data-testid="nav-item:settings"
              className={`relative mx-auto flex h-8 w-8 items-center justify-center rounded-lg transition-[color,background-color,transform] duration-[var(--nimi-motion-fast)] active:scale-[var(--nimi-motion-pressed-scale)] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-[length:var(--nimi-focus-ring-width)] focus-visible:ring-[color:var(--nimi-focus-ring-color)] focus-visible:ring-offset-1 ${
                settingsActive
                  ? 'bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_14%,transparent)] text-[var(--nimi-action-primary-bg)]'
                  : 'text-[var(--nimi-text-secondary)] hover:bg-[var(--nimi-action-ghost-hover)] hover:text-[var(--nimi-text-primary)]'
              }`}
            >
              <Settings size={18} strokeWidth={1.75} aria-hidden="true" />
            </NavLink>
          </Tooltip>
          <IdentityMenu placement="rail" {...identityMenuSharedProps} />
        </>
      )}
      mobileNavItems={mobileNavItems}
      renderRailItem={(item, className, content) => {
        const target = RAIL_DESTINATIONS[item.id] ?? { to: '/account' };
        return (
          <NavLink
            to={target.to}
            end={target.end}
            aria-label={item.label}
            data-testid={item.testId}
            className={className}
          >
            {content}
          </NavLink>
        );
      }}
      renderMobileItem={(item, className, content) => {
        const target = RAIL_DESTINATIONS[item.id] ?? { to: '/account' };
        return (
          <NavLink
            to={target.to}
            end={target.end}
            data-testid={item.testId}
            className={className}
          >
            {content}
          </NavLink>
        );
      }}
    >
      <HomeStageLayout
        sidebar={settingsSidebar}
        paneAs="main"
        paneId="account-content"
        className={layoutMode === 'settings' ? 'ac-stage-layout--settings' : undefined}
        contentPaneClassName="ac-main"
      >
        <HomeStageContent
          width={stageWidth}
          contentClassName={
            layoutMode === 'connect'
              ? 'pt-6 pb-12'
              : isHome ? 'ac-home-column' : 'pt-5 pb-12 max-md:px-4'
          }
        >
          {children}
        </HomeStageContent>
      </HomeStageLayout>
    </HomeShellFrame>
  );
}

export function AccountSignedOut({
  loginUrl,
  error,
  onRetry,
}: {
  loginUrl: string;
  error?: string | null;
  onRetry: () => void;
}) {
  const c = useAccountCopy();
  const location = useLocation();
  const lang = new URLSearchParams(location.search).get('lang')?.trim().toLowerCase();
  const homeHref = lang === 'zh' || lang === 'en' ? `/?lang=${lang}` : '/';
  return (
    <main className="ac-entry">
      <Link reloadDocument to={homeHref} className="ac-brand">
        <img src="/logo.svg" alt="" />
        <span>Nimi</span>
      </Link>
      <div className="ac-entry-content">
        <UserRound size={32} />
        <h1>{c(error ? 'accountUnavailable' : 'signedOut')}</h1>
        {!error ? <p>{c('signedOutHint')}</p> : null}
        <AccountFeedback error={error} />
        {error ? (
          <>
            <button className="ac-button" onClick={onRetry}>
              {c('retry')}
            </button>
            <Link className="ac-text-link" to={loginUrl}>
              {c('signedOut')}
            </Link>
          </>
        ) : (
          <Link className="ac-button" to={loginUrl}>
            {c('signedOut')}
          </Link>
        )}
        <Link reloadDocument to={homeHref} className="ac-text-link">
          <ArrowLeft size={16} />
          {c('home')}
        </Link>
      </div>
    </main>
  );
}

export function AccountDraftDialog({ blocker }: { blocker: Blocker }) {
  const c = useAccountCopy();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (blocker.state === 'blocked') dialog.current?.showModal();
  }, [blocker.state]);
  if (blocker.state !== 'blocked') return null;
  return (
    <dialog
      ref={dialog}
      className="ac-dialog"
      aria-labelledby="ac-discard-title"
      onCancel={() => blocker.reset()}
    >
      <h2 id="ac-discard-title">{c('discard')}</h2>
      <div className="ac-actions">
        <button
          autoFocus
          type="button"
          className="ac-button ac-button--secondary"
          onClick={() => blocker.reset()}
        >
          {c('keepEditing')}
        </button>
        <button type="button" className="ac-button" onClick={() => blocker.proceed()}>
          {c('discardChanges')}
        </button>
      </div>
    </dialog>
  );
}

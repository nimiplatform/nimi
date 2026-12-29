import {
  HomeAccountMenu,
  type HomeAccountAction,
  HomeSettingsWorkspace,
  HomeShellFrame,
  HomeStageContent,
  HomeStageLayout,
  type HomeShellNavItem,
  type HomeStageContentWidth,
} from '@nimiplatform/home-shell-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, type Blocker } from 'react-router-dom';
import {
  ArrowDownToLine,
  ArrowLeft,
  ChevronDown,
  CircleHelp,
  Database,
  LogOut,
  Monitor,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  UsersRound,
} from 'lucide-react';
import {
  AnimatePresence,
  ConfirmDialog,
  Tooltip,
  getAvatarMonogram,
  motion,
  nimiOverlayPanelMotion,
  resolveAvatarMeshPalette,
  useNimiReducedMotion,
} from '@nimiplatform/kit/ui';
import { useAccountCopy, type AccountCopyKey } from './account-center-copy.js';
import { accountHandle } from './account-center-model.js';
import { useCatalogNavigation } from './catalog-navigation.js';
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

type SettingsNavItem = readonly [to: keyof typeof settingsDescriptions, label: AccountCopyKey, icon: typeof UserRound];
type SettingsNavGroup = readonly [heading: AccountCopyKey, items: readonly SettingsNavItem[]];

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
  ['navDownload', [['/account/download', 'navDownloadDesktop', ArrowDownToLine]]],
];

const settingsDescriptions = {
  '/account/profile': ['Name, avatar and bio', '个人姓名、头像与简介'],
  '/account/friends': ['Contacts, requests and blocked accounts', '好友、申请与已屏蔽的账号'],
  '/account/privacy': ['Profile visibility, online status and direct messages', '个人资料、在线状态和私信的可见范围'],
  '/account/security': ['Password, two-factor authentication and connected apps', '账号密码、两步验证与已授权应用'],
  '/account/sessions': ['Current browser and other signed-in devices', '当前浏览器和其他登录设备'],
  '/account/data': ['Export data or delete your account', '导出数据、注销账号'],
  '/account/download': ['Desktop installers and verification', '桌面端安装包与校验说明'],
} as const;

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
  size?: 'normal' | 'small';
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
  locale,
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
  locale: 'zh' | 'en';
  placement: 'rail' | 'topbar';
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
  const mode = resolveLayoutMode(location.pathname);
  const selected = mode === 'settings' || (placement === 'topbar' && mode === 'download');
  const accountName = `${locale === 'zh' ? '账号菜单' : 'Account menu'} · ${displayName}`;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuPopoverRef = useRef<HTMLDivElement>(null);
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setMenuOpen(false);
        menuTriggerRef.current?.focus({ preventScroll: true });
        return;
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

  function destination(path: string, label: string, icon?: ReactNode, badge?: ReactNode): HomeAccountAction {
    return {
      label, icon, badge,
      active: location.pathname === path || (isDeleteRoute && path === '/account/data'),
      link: props => <Link {...props} to={withLocaleQuery(path, locale)} />,
    };
  }
  const task = ([path, label, Icon]: SettingsNavItem) => {
    const badge = path === '/account/friends' && hasPendingRequests ? <span className="ac-badge">{pendingReceivedCount}</span>
      : path === '/account/security'
        ? <span className="text-xs text-[var(--nimi-text-muted)]">{c(twoFactor ? 'enabled' : 'notEnabled')}</span>
        : null;
    return destination(path, c(label), <Icon size={16} aria-hidden />, badge);
  };

  const triggerButton = (
    <button
      ref={menuTriggerRef}
      type="button"
      data-testid="home-shell-account-trigger"
      aria-label={hasPendingRequests ? `${accountName} · ${pendingReceivedCount} ${c('overviewPendingRequests')}` : accountName}
      aria-current={selected ? 'page' : undefined}
      aria-expanded={menuOpen}
      aria-haspopup="menu"
      aria-controls={menuOpen ? popoverId : undefined}
      className={placement === 'rail'
        ? `relative mx-auto flex size-8 items-center justify-center rounded-lg hover:bg-[var(--nimi-action-ghost-hover)] ${menuOpen || selected ? 'bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_14%,transparent)]' : ''}`
        : `ac-identity-trigger${menuOpen ? ' is-open' : ''}`}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          if (menuOpen) menuPopoverRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
          else setMenuOpen(true);
        }
      }}
      onClick={() => setMenuOpen((open) => !open)}
    >
      <AccountAvatar user={user} size="small" />
      {placement === 'topbar' && <span className="ac-identity-trigger-name">{displayName}</span>}
      {hasPendingRequests && (
        <span aria-hidden="true" className={placement === 'rail'
          ? 'absolute right-0 top-0 size-2 rounded-full bg-[var(--nimi-action-primary-bg)] ring-2 ring-[var(--nimi-surface-canvas)]'
          : 'ac-identity-trigger-dot'} />
      )}
      {placement === 'topbar' && <ChevronDown size={15} aria-hidden="true" className="ac-identity-trigger-chevron" />}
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
      {placement === 'rail' ? <Tooltip content={accountName} placement="right">{triggerButton}</Tooltip> : triggerButton}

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
            <HomeAccountMenu
              id={popoverId}
              name={displayName}
              seed={String(user.id)}
              photo={typeof user.avatarUrl === 'string' ? user.avatarUrl : null}
              identity={secondaryIdentity}
              edit={destination('/account/profile', c('edit'))}
              groups={[
                identityMenuItems.map(task),
                securityMenuItems.map(task),
                [
                  destination('/account/download', c('navDownloadDesktop'), <ArrowDownToLine size={16} aria-hidden />),
                  destination('/account/recovery', c('help'), <CircleHelp size={16} aria-hidden />),
                  { label: c('signOut'), icon: <LogOut size={16} aria-hidden />, danger: true, disabled: working, select: onSignOut },
                ],
              ]}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export function AccountFrame({
  user,
  onSignOut,
  working,
  pendingReceivedCount = null,
  hostActive = false,
  children,
}: {
  user: Record<string, unknown>;
  onSignOut: () => void;
  working: boolean;
  pendingReceivedCount?: number | null;
  hostActive?: boolean;
  children: ReactNode;
}) {
  const c = useAccountCopy();
  const location = useLocation();
  const [locale, setLocale] = usePublicPageLocale();
  const layoutMode = resolveLayoutMode(location.pathname);
  const stageWidth: HomeStageContentWidth = layoutMode === 'apps'
    ? 'wide' : layoutMode === 'connect' ? 'reading' : 'default';
  const displayName = String(user.displayName || user.handle || c('profile'));
  const handle = accountHandle(user.handle);
  const email = typeof user.email === 'string' && user.email.trim() ? user.email.trim() : null;
  const secondaryIdentity = email || (handle ? `@${handle}` : null);
  const twoFactor = user.isTwoFactorEnabled === true;
  const hasPendingRequests = Boolean(pendingReceivedCount && pendingReceivedCount > 0);
  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/account';
  const { scrollRef, destination, reader } = useCatalogNavigation(normalizedPath, location.search);
  const isDeleteRoute = normalizedPath === '/account/delete';

  function destinationItem(path: string, label: AccountCopyKey, mode: AccountLayoutMode): HomeShellNavItem {
    return {
      label: c(label),
      active: layoutMode === mode,
      render: (control, compact) => (
        <Link
          {...control}
          to={withLocaleQuery(destination(path), locale)}
          data-testid={`${compact ? 'mobile-nav' : 'nav-item'}:${control['data-home-destination']}`}
        />
      ),
    };
  }

  const identityMenuSharedProps = {
    locale,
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

  const settingGroups = settingsSidebarGroups.map(([label, items]) => ({
    label: c(label),
    items: items.map(([path, name, Icon]) => ({
      id: path,
      label: c(name),
      terms: path.slice('/account/'.length),
      description: settingsDescriptions[path][locale === 'zh' ? 1 : 0],
      icon: <Icon size={14} aria-hidden="true" />,
      badge: path === '/account/friends' && hasPendingRequests ? <span className="ac-badge">{pendingReceivedCount}</span> : null,
    })),
  }));
  return (
    <HomeShellFrame
      className="ac-root ac-root--home-shell h-[100dvh]"
      dataAccountLayout={layoutMode}
      navLabel="Nimi Home"
      logoSrc="/logo.svg"
      railVisible={layoutMode !== 'connect'}
      skipLink={(
        <a className="ac-skip" href="#account-content">
          {locale === 'zh' ? '跳到主要内容' : 'Skip to content'}
        </a>
      )}
      topBar={layoutMode === 'connect' ? undefined : (compact) => (
        <>
          <span className="ac-brand--compact min-w-0 truncate">Nimi Home</span>
          <div className="ac-topbar-actions">
            {hasPendingRequests && layoutMode !== 'portal' && (
              <Link
                to={withLocaleQuery('/account/friends?view=received', locale)}
                className="ac-friend-alert-pill"
                aria-label={`${pendingReceivedCount} ${c('overviewPendingRequests')}`}
              >
                <span className="ac-friend-alert-dot" aria-hidden="true" />
                <span>{pendingReceivedCount} {c('navPendingShort')}</span>
              </Link>
            )}
            <div className="ac-topbar-lang">
              <LanguageToggle
                locale={locale}
                label={locale === 'zh' ? '语言' : 'Language'}
                options={ACCOUNT_LOCALE_OPTIONS[locale]}
                onChange={setLocale}
              />
            </div>
            {compact && <IdentityMenu placement="topbar" {...identityMenuSharedProps} />}
          </div>
        </>
      )}
      navigation={{
        home: destinationItem('/account', 'navPortal', 'portal'),
        explore: destinationItem('/account/explore', 'navExplore', 'explore'),
        apps: destinationItem('/account/apps', 'navApps', 'apps'),
        connections: {
          ...destinationItem('/account/runtime', 'runtimeNav', 'host'),
          badge: hostActive ? c('overviewDirect') : undefined,
        },
        download: {
          ...destinationItem('/account/download', 'navDownloadDesktop', 'download'),
          icon: <ArrowDownToLine size={18} strokeWidth={1.75} aria-hidden="true" />,
        },
      }}
      railFooter={<IdentityMenu placement="rail" {...identityMenuSharedProps} />}
    >
      {layoutMode === 'settings' ? (
        <HomeSettingsWorkspace
          paneId="account-content"
          selectedId={isDeleteRoute ? '/account/data' : normalizedPath}
          groups={settingGroups}
          labels={{
            title: c('settingsTitle'), search: c('settingsSearch'), clear: c('clearSearch'),
            empty: c('settingsNoMatch'), resize: c('settingsResize'), back: c('settingsBack'),
          }}
          renderLink={(id, props) => <Link {...props} to={withLocaleQuery(id, locale)} />}
        >
          <HomeStageContent scrollRef={scrollRef} contentClassName="flex flex-col gap-4 max-md:px-4">
            {children}
          </HomeStageContent>
        </HomeSettingsWorkspace>
      ) : (
        <HomeStageLayout paneAs="main" paneId="account-content" contentPaneClassName="ac-main">
          {reader ? children : (
            <HomeStageContent scrollRef={scrollRef} width={stageWidth} fillHeight={layoutMode === 'portal'}
              contentClassName={layoutMode === 'portal'
                ? 'flex min-h-full flex-1 flex-col pt-3 pb-4 max-md:px-4'
                : normalizedPath === '/account/explore' ? 'pt-0 pb-12 max-md:px-4' : 'pb-12 max-md:px-4'}>
              {children}
            </HomeStageContent>
          )}
        </HomeStageLayout>
      )}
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

export function AccountDraftDialog({
  blocker, dirty = true, saving = false, onDiscard, children,
}: { blocker: Blocker; dirty?: boolean; saving?: boolean; onDiscard?: () => void; children?: ReactNode }) {
  const c = useAccountCopy();
  // Keep this effect mounted while a custom save prompt opens and closes.
  // Saving resumes the latest blocked destination only once the draft is clean.
  useEffect(() => {
    if (blocker.state === 'blocked' && !saving && !dirty) blocker.proceed();
  }, [blocker, dirty, saving]);
  if (blocker.state !== 'blocked' || !dirty) return null;
  if (children) return children;
  if (saving) return null;
  return (
    <ConfirmDialog
      open
      title={c('discard')}
      message={c('discardHint')}
      cancelLabel={c('keepEditing')}
      confirmLabel={c('discardChanges')}
      confirmTone="danger"
      onClose={blocker.reset}
      onConfirm={onDiscard ?? blocker.proceed}
    />
  );
}

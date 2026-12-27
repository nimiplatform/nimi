import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AppWindow, Bell, Blocks, Download, Globe2, Network, RefreshCw, ShieldCheck, UserRound, UsersRound } from 'lucide-react';
import {
  HomeApplicationDock,
  HomeDestinationSearch,
  HomeOverview,
  HomeStatusStrip,
  homeGreetingPeriod,
  type HomeQuickJumpItem,
  type HomeStatusItem,
} from '@nimiplatform/home-shell-ui';
import { STOREFRONT_SEARCH_MAX_LENGTH, storefrontImage, storefrontText, type StorefrontCard } from '@nimiplatform/storefront-ui/core';
import { publicStorefrontDirectory } from '../shared/storefront.js';
import { isPublished } from '../shared/publication.js';
import { QUICK_LAUNCH_LIMIT, useAccountCatalogCache } from '../shared/catalog-cache.js';
import { withLocaleQuery, type WebLocale } from '../shared/locale.js';
import { useAccountManager } from './account-manager-session.js';
import { accountCopyForLocale } from './account-center-copy.js';
import { deriveLivePhase, primaryPcStatus } from './primary-pc-status.js';
import { useWebAppEntry } from './web-app-entry.js';

const quickApps = { carrier: 'hosted-web', limit: QUICK_LAUNCH_LIMIT } as const;

function useHomeApplications() {
  const cache = useAccountCatalogCache();
  const [initial] = useState(() => cache.readPage(quickApps));
  const [page, setPage] = useState(initial?.value);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>(initial?.fresh ? 'ready' : 'loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!attempt && initial?.fresh) return;
    const controller = new AbortController();
    void publicStorefrontDirectory.list(quickApps, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      cache.writePage(quickApps, next);
      setPage(next);
      setStatus('ready');
    }, () => {
      if (!controller.signal.aborted) setStatus('failed');
    });
    return () => controller.abort();
  }, [cache, initial, attempt]);

  const available = page?.products.filter((app) => app.web && !app.blocked) ?? [];
  const visited = cache.recentProducts();
  const recent = new Set(visited.map(app => app.app_id));
  // Keep the dock full after the first visit. The Apps page retains the full
  // visit history, including expired entries outside the current quick list.
  const shortcuts = visited.flatMap(previous => {
    const match = available.find(app => app.slug === previous.slug && app.app_id === previous.app_id);
    return match ? [match] : isPublished(previous) ? [previous] : [];
  });
  return {
    apps: [...shortcuts, ...available.filter(app => !recent.has(app.app_id))].slice(0, QUICK_LAUNCH_LIMIT),
    recent,
    loading: !page && status === 'loading' && !shortcuts.length,
    refreshing: status === 'loading',
    failed: status === 'failed',
    retry() {
      setStatus('loading');
      setAttempt((value) => value + 1);
    },
  };
}

function AppIcon({ app, locale }: { app: StorefrontCard; locale: WebLocale }) {
  const [failure, setFailure] = useState<string>();
  const url = storefrontImage(app.media.icon, locale).url;
  return failure === url ? <Blocks size={19} aria-hidden="true" /> : (
    <img src={url} alt="" width={28} height={28} crossOrigin="anonymous" onError={() => setFailure(url)} />
  );
}

function DeviceStatus({ locale }: { locale: WebLocale }) {
  const manager = useAccountManager();
  const navigate = useNavigate();
  const c = accountCopyForLocale(locale);
  const zh = locale === 'zh';
  const manage = () => void navigate(withLocaleQuery('/account/runtime', locale));
  const items: HomeStatusItem[] = [];
  if (manager.primaryStatus === 'error') {
    items.push({ id: 'remote', tone: 'warning', label: zh ? '无法读取主电脑 · 重试' : 'PC status unavailable · Retry',
      onSelect: () => void manager.refreshPrimary().catch(() => undefined) });
  } else if (manager.primary === undefined) {
    items.push({ id: 'remote', tone: 'muted', label: zh ? '正在检查主电脑' : 'Checking primary PC', onSelect: manage });
  } else if (manager.primary === null) {
    items.push({ id: 'remote', tone: 'muted', label: c('appsBindPrimary'), onSelect: manage });
    items.push({ id: 'download', label: c('navDownloadDesktop'), onSelect: () => void navigate(withLocaleQuery('/account/download', locale)) });
  } else {
    const device = manager.primary.displayName || c('runtime');
    const phase = deriveLivePhase(manager.connected, manager.state);
    const status = primaryPcStatus(phase, manager.presence, locale);
    items.push({
      id: 'remote', label: `${device} · ${status}`, state: phase,
      tone: phase === 'running' ? 'success' : phase === 'maintenance' || phase === 'stopped' || manager.presence === 'offline' ? 'warning' : 'muted',
      onSelect: manage,
    });
    if (manager.activationPending && manager.primary.validAfter) {
      const date = new Date(manager.primary.validAfter).toLocaleString(locale);
      items.push({ id: 'eligibility', label: `${c('runtimeActivationTime')} ${date}`, onSelect: manage });
    }
  }
  items.push({ id: 'connections', label: c('overviewManageHost'), onSelect: manage });
  return <HomeStatusStrip label={c('runtimeNav')} items={items} />;
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.home-overview
export function AccountOverview({ user, pendingReceivedCount }: {
  user: Record<string, unknown>;
  pendingReceivedCount?: number | null;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const zh = locale === 'zh';
  const c = accountCopyForLocale(locale);
  const navigate = useNavigate();
  const catalog = useHomeApplications();
  const resolve = useWebAppEntry();
  const now = new Date();
  const name = String(user.displayName || user.handle || '').trim();
  const greeting = c(`greeting${homeGreetingPeriod(now.getHours())}`);
  const go = (path: string) => () => void navigate(withLocaleQuery(path, locale));
  const discover = (tab: 'worlds' | 'characters') => (q: string) => {
    const params = new URLSearchParams({ lang: locale, tab });
    if (q) params.set('q', q);
    void navigate(`/account/explore?${params}`);
  };
  const apps = catalog.apps.map((app) => ({
    app, entry: resolve(app),
    name: storefrontText(app.names, locale, app.default_locale) || app.display_name,
  }));
  const destinations = [
    { path: '/account/explore', label: c('navExplore'), icon: Globe2, keywords: 'worlds 世界' },
    { path: '/account/explore?tab=characters', label: c('discoverCharacters'), icon: UserRound, keywords: 'characters 角色' },
    { path: '/account/apps', label: c('navApps'), icon: AppWindow, keywords: 'apps 应用' },
    { path: '/account/runtime', label: c('runtimeNav'), icon: Network, keywords: 'pc remote 远程管理 绑定' },
    { path: '/account/profile', label: c('profile'), icon: UserRound, keywords: 'account 账号' },
    { path: '/account/friends', label: c('friends'), icon: UsersRound, keywords: 'friends 好友' },
    { path: '/account/security', label: c('security'), icon: ShieldCheck, keywords: 'security 安全' },
    { path: '/account/download', label: c('navDownloadDesktop'), icon: Download, keywords: 'install 安装' },
  ];
  const jumpItems: HomeQuickJumpItem[] = [
    ...apps.map(({ app, entry, name }) => ({
      id: app.app_id, label: name, group: 'apps' as const, keywords: app.slug,
      onSelect: () => void navigate(entry.detail), icon: <AppIcon app={app} locale={locale} />,
    })),
    ...destinations.map(({ path, label, keywords, icon: Icon }) => ({
      id: path, label, keywords, group: 'pages' as const, onSelect: go(path), icon: <Icon size={15} aria-hidden="true" />,
    })),
  ];
  return (
    <HomeOverview
      date={now.toLocaleDateString(locale, { month: 'long', day: 'numeric', weekday: 'long' })}
      greeting={name ? `${greeting}${zh ? '，' : ', '}${name}` : greeting}
      attention={pendingReceivedCount != null && pendingReceivedCount > 0 && (
        <Link to={withLocaleQuery('/account/friends?view=received', locale)} className="home-attention">
          <Bell size={14} aria-hidden="true" />{pendingReceivedCount} {c('overviewPendingRequests')}
        </Link>
      )}
      jump={{
        items: jumpItems,
        shortcut: typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl+K',
        labels: {
          title: c('quickJump'), description: c('quickJumpHint'), placeholder: c('quickJumpHint'),
          clear: c('clearSearch'), empty: c('quickJumpEmpty'),
          groups: { apps: c('navApps'), pages: c('workspace'), partners: c('discoverCharacters'), capabilities: c('runtimeNav') },
        },
      }}
      task={<HomeDestinationSearch label={c('searchScope')} scopes={[
        { id: 'apps', label: c('navApps'), prompt: c('searchAvailableApps'), icon: <AppWindow size={15} aria-hidden="true" />,
          maxLength: STOREFRONT_SEARCH_MAX_LENGTH, search: (q) => {
            const params = new URLSearchParams({ lang: locale });
            if (q) params.set('q', q);
            void navigate(`/account/apps?${params}`);
          } },
        { id: 'worlds', label: c('worlds'), prompt: c('searchWorlds'), icon: <Globe2 size={15} aria-hidden="true" />,
          maxLength: 100, search: discover('worlds') },
        { id: 'characters', label: c('discoverCharacters'), prompt: c('searchCharacters'), icon: <UserRound size={15} aria-hidden="true" />,
          maxLength: 100, search: discover('characters') },
      ]} />}
      dock={<HomeApplicationDock
        title={c('webApps')}
        manageLabel={c('overviewAppDetails')}
        allLabel={c('homeAllApps')}
        onOpenAll={go('/account/apps')}
        loading={catalog.loading ? c('overviewWebAppsLoading') : undefined}
        items={apps.map(({ app, name, entry }) => {
          const manage = () => void navigate(entry.detail);
          const action = entry.kind === 'open' ? c('overviewOpenAppAria')
            : entry.kind === 'paused' ? c('appsPaused') : c('overviewAppDetails');
          return {
            id: app.app_id, name, label: `${action} ${name}${catalog.recent.has(app.app_id) ? ' · ' + c('recentVisits') : ''}`,
            artwork: <AppIcon app={app} locale={locale} />,
            manage, action: entry.kind === 'open' ? entry : { onActivate: manage },
          };
        })}
        feedback={catalog.failed ? (
          <div className="ac-actions" role="alert">
            <span>{c(apps.length ? 'overviewWebAppsRefreshFailed' : 'overviewWebAppsUnavailable')}</span>
            <button type="button" className="ac-text-button" onClick={catalog.retry}>{c('retry')}</button>
          </div>
        ) : !catalog.loading && !apps.length ? <p className="ac-muted">{c('overviewNoWebAppsBody')}</p>
          : apps.some(({ app }) => !isPublished(app)) ? (
            <button type="button" className="ac-text-button home-dock-refresh" disabled={catalog.refreshing} onClick={catalog.retry}>
              <RefreshCw size={13} aria-hidden="true" />{c('overviewRefreshWebApps')}
            </button>
          ) : null}
      />}
      status={<DeviceStatus locale={locale} />}
    />
  );
}

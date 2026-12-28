import { accountCopyForLocale } from './account-center-copy.js';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Info,
  Monitor,
  MonitorOff,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { Button, InlineAlert, NimiText, StatusBadge } from '@nimiplatform/kit/ui';
import { readRuntimeClientSource } from '@nimiplatform/sdk/realm/runtime-client';
import type { GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import {
  AppDiscovery,
  AppDiscoveryFilters,
  AppIcon,
  appName,
  RecentApps,
  RecentAppShortcut,
  useDiscoveryView,
  useStorefrontDiscovery,
  type DiscoveryPosition,
  StorefrontDetailPage,
  StorefrontDetailView,
} from '@nimiplatform/storefront-ui';
import {
  isDiscoverableProduct,
  isStorefrontDetailReady,
  matchesDiscoveryProduct,
  storefrontText,
  type StorefrontCard,
  type StorefrontDetail,
} from '@nimiplatform/storefront-ui/core';
import {
  BundledInstallActions,
  formatDesktopAvailability,
  InertMarkdownBlocks,
  publicStorefrontDirectory,
  useStorefrontFilters,
} from '../shared/storefront.js';
import { withLocaleQuery } from '../shared/locale.js';
import { isPublished } from '../shared/publication.js';
import { webRealmOrigin } from './browser-realm.js';
import { useAccountAppDirectory } from './account-app-directory.js';
import { useWebAppEntry } from './web-app-entry.js';
import { onAccountForeground } from './account-foreground.js';
import { useAccountManager, type ManagerConnection } from './account-manager-session.js';
import { useAccountCatalogCache, type AccountCatalogCache } from '../shared/catalog-cache.js';
import {
  appAccessBadgeForCard,
  matchesPublishedSource,
  projectAppAccess,
  type AdmittedSource,
  type AppAccessStatus,
} from './account-app-access.js';

type PublishedWebProduct = Pick<StorefrontCard, 'app_id' | 'web'>;

async function verifyPublishedSource(product: PublishedWebProduct, signal?: AbortSignal) {
  if (!product.web?.client_id) return undefined;
  const source = await readRuntimeClientSource({
    realmBaseUrl: webRealmOrigin(),
    clientId: product.web.client_id,
    appId: product.app_id,
    redirectUri: product.web.url,
    fetch: (input, init) => fetch(input, { ...init, signal: signal ?? init?.signal }),
  });
  return matchesPublishedSource(product, source) ? source : undefined;
}

const ACCESS_STATUS_META: Readonly<
  Record<
    AppAccessStatus,
    {
      icon: typeof CheckCircle2;
      tone: 'success' | 'warning' | 'neutral' | 'info';
      zh: string;
      en: string;
    }
  >
> = {
  allowed: { icon: CheckCircle2, tone: 'success', zh: '已获准接入', en: 'Access approved' },
  new: { icon: ShieldAlert, tone: 'info', zh: '首次需确认', en: 'First access needs approval' },
  updated: { icon: ShieldAlert, tone: 'warning', zh: '来源已更新', en: 'Source updated' },
  pending: { icon: Clock3, tone: 'warning', zh: '请在电脑端确认', en: 'Confirm in PC Home' },
  paused: { icon: PauseCircle, tone: 'neutral', zh: '已暂停接入', en: 'Access paused' },
  offline: { icon: MonitorOff, tone: 'warning', zh: '主电脑离线', en: 'Primary PC offline' },
  unbound: { icon: Monitor, tone: 'neutral', zh: '未绑定主电脑', en: 'No primary PC linked' },
  unknown: { icon: CircleHelp, tone: 'neutral', zh: '接入状态未知', en: 'Access unknown' },
  'no-web': { icon: Monitor, tone: 'neutral', zh: '暂无网页版', en: 'No Web edition' },
};

export const MAX_CONCURRENT_VERIFICATIONS = 4;
export const SOURCE_VERIFICATION_TTL_MS = 5 * 60_000;
export const ACCESS_POLL_PENDING_INTERVAL_MS = 5_000;
export const ACCESS_POLL_IDLE_INTERVAL_MS = 30_000;
export const SOURCE_FOREGROUND_COOLDOWN_MS = 30_000;
export const SOURCE_REGISTRY_REFRESH_INTERVAL_MS = 300_000;

const EMPTY_PRODUCTS: readonly PublishedWebProduct[] = [];

export function resolveAccessPollIntervalMs(hasPending: boolean): number {
  return hasPending ? ACCESS_POLL_PENDING_INTERVAL_MS : ACCESS_POLL_IDLE_INTERVAL_MS;
}

export function resolveEarliestPendingExpiry(input: {
  readonly active: boolean;
  readonly cards: readonly PublishedWebProduct[];
  readonly bindingId: string | null | undefined;
  readonly presence: string;
  readonly access: GetRemoteAccessStateResponse | null;
  readonly sources: ReadonlyMap<string, AdmittedSource> | undefined;
  readonly nowMs: number;
}): number {
  if (!input.active) return Number.POSITIVE_INFINITY;
  const times = input.cards.flatMap((card) => {
    const result = projectAppAccess(
      card,
      input.bindingId,
      input.presence,
      input.access,
      input.sources?.get(card.app_id),
      input.nowMs,
    );
    return result.expiresAt ? [result.expiresAt] : [];
  });
  return times.length > 0 ? Math.min(...times) : Number.POSITIVE_INFINITY;
}

export type CachedVerifiedSource = {
  readonly appId: string;
  readonly clientId: string;
  readonly url: string;
  readonly version: string;
  readonly source: AdmittedSource;
  readonly verifiedAt: number;
};

export type VerifiedSourceCache = Map<string, CachedVerifiedSource>;

const connectionSourceCaches = new WeakMap<object, VerifiedSourceCache>();

function getConnectionSourceCache(connection: object): VerifiedSourceCache {
  let cache = connectionSourceCaches.get(connection);
  if (!cache) {
    cache = new Map();
    connectionSourceCaches.set(connection, cache);
  }
  return cache;
}

export type VerifiedSourcesEvidence<TPeer extends { readonly closed: boolean } = ManagerConnection> = {
  readonly peer: TPeer;
  readonly sources: ReadonlyMap<string, AdmittedSource>;
};

export async function runVerifiedPublishedSourcesRefresh<TPeer extends { readonly closed: boolean }>(input: {
  readonly connection: TPeer | null;
  readonly webTargets: readonly PublishedWebProduct[];
  readonly signal: AbortSignal;
  readonly setEvidence: (
    updater: (prev: VerifiedSourcesEvidence<TPeer> | null) => VerifiedSourcesEvidence<TPeer> | null,
  ) => void;
  readonly verify?: (product: PublishedWebProduct, signal?: AbortSignal) => Promise<AdmittedSource | undefined>;
  readonly cache?: VerifiedSourceCache;
  readonly force?: boolean;
  readonly ttlMs?: number;
  readonly now?: () => number;
}): Promise<void> {
  const {
    connection,
    webTargets,
    signal,
    setEvidence,
    verify = verifyPublishedSource,
    cache,
    force = false,
    ttlMs = SOURCE_VERIFICATION_TTL_MS,
    now = Date.now,
  } = input;
  if (!connection) {
    setEvidence(() => null);
    return;
  }
  // Stale-while-revalidate: drop old evidence only when switching to a different peer instance,
  // never while a refresh is in flight for the same live connection (eliminates Alt-Tab flicker).
  setEvidence((prev) => (prev && prev.peer === connection ? prev : null));
  if (webTargets.length === 0) return;
  const next = new Map<string, AdmittedSource>();
  const toVerify: PublishedWebProduct[] = [];
  const startNow = now();
  for (const product of webTargets) {
    const clientId = product.web?.client_id;
    if (!clientId) continue;
    const cached = !force && cache ? cache.get(clientId) : undefined;
    if (
      cached
      && cached.appId === product.app_id
      && cached.url === product.web?.url
      && cached.version === product.web.version
      && startNow - cached.verifiedAt < ttlMs
    ) {
      next.set(product.app_id, cached.source);
    } else {
      toVerify.push(product);
    }
  }
  if (toVerify.length > 0) {
    let cursor = 0;
    const workerCount = Math.min(MAX_CONCURRENT_VERIFICATIONS, toVerify.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (!signal.aborted && !connection.closed) {
          const index = cursor++;
          if (index >= toVerify.length) return;
          const product = toVerify[index]!;
          const web = product.web;
          const clientId = web?.client_id;
          const source = await verify(product, signal).catch(() => undefined);
          if (signal.aborted || connection.closed) return;
          if (source && clientId) {
            next.set(product.app_id, source);
            cache?.set(clientId, {
              appId: product.app_id,
              clientId,
              url: web.url,
              version: web.version,
              source,
              verifiedAt: now(),
            });
          } else if (clientId) {
            cache?.delete(clientId);
          }
        }
      }),
    );
  }
  if (!signal.aborted && !connection.closed) {
    setEvidence(() => ({ peer: connection, sources: next }));
  }
}

function useVerifiedPublishedSources(
  products: readonly PublishedWebProduct[],
  connection: ManagerConnection | null,
  refreshGeneration: number,
  enabled = true,
) {
  const [evidence, setEvidence] = useState<VerifiedSourcesEvidence<ManagerConnection> | null>(null);

  const webTargets = useMemo(
    () => (enabled ? products.filter((product) => Boolean(product.web?.client_id)) : EMPTY_PRODUCTS),
    [enabled, products],
  );
  const targetKey = useMemo(
    () => webTargets.map((p) => `${p.app_id}:${p.web?.client_id ?? ''}:${p.web?.version ?? ''}:${p.web?.url ?? ''}`).sort().join('|'),
    [webTargets],
  );

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const cache = connection ? getConnectionSourceCache(connection) : undefined;
    void runVerifiedPublishedSourcesRefresh({
      connection,
      webTargets,
      signal: controller.signal,
      setEvidence,
      cache,
      // A manual refresh also remounts the detail. Bypass evidence from before that refresh.
      force: refreshGeneration > 0,
    });
    return () => controller.abort();
  }, [connection, enabled, targetKey, refreshGeneration]);

  return enabled && evidence && evidence.peer === connection ? evidence.sources : undefined;
}

function useAccountAppsRefreshLoop(input: {
  readonly active: boolean;
  readonly connection: ManagerConnection | null;
  readonly hasPendingAccess: boolean;
  readonly refreshAccess: () => Promise<unknown>;
  readonly onBumpSources: () => void;
}) {
  const { active, connection, hasPendingAccess, refreshAccess, onBumpSources } = input;
  const pollAccess = useEffectEvent(refreshAccess);
  const bump = useEffectEvent(onBumpSources);
  const runningRef = useRef(false);
  const pollIntervalMs = resolveAccessPollIntervalMs(hasPendingAccess);

  const poll = useEffectEvent(async () => {
    if (!active || runningRef.current || document.visibilityState !== 'visible') return;
    runningRef.current = true;
    try {
      await pollAccess();
    } catch {
      /* Stale permission evidence is cleared by the controller if the peer fails. */
    } finally {
      runningRef.current = false;
    }
  });

  useEffect(() => {
    if (!active || !connection) return;
    void poll();
  }, [active, connection]);

  useEffect(() => {
    if (!active || !connection) return;
    const timer = setInterval(() => void poll(), pollIntervalMs);
    return () => clearInterval(timer);
  }, [active, connection, pollIntervalMs]);

  useEffect(() => {
    if (!active || !connection) return;
    const bumpSources = () => {
      if (document.visibilityState === 'visible') bump();
    };
    const stopForeground = onAccountForeground(bumpSources, {
      cooldownMs: SOURCE_FOREGROUND_COOLDOWN_MS,
    });
    const registryRefresh = setInterval(bumpSources, SOURCE_REGISTRY_REFRESH_INTERVAL_MS);
    return () => {
      clearInterval(registryRefresh);
      stopForeground();
    };
  }, [active, connection]);
}

function HomeStorefrontDetail({
  product,
  locale,
  onBack,
  refreshGeneration,
  onBumpSources,
  onRefreshAll,
}: {
  product: StorefrontDetail;
  locale: 'zh' | 'en';
  onBack: () => void;
  refreshGeneration: number;
  onBumpSources: () => void;
  onRefreshAll: () => void;
}) {
  const c = useMemo(() => accountCopyForLocale(locale), [locale]);
  const manager = useAccountManager();
  const [now, setNow] = useState(Date.now);
  const trackedProducts = useMemo(() => [product], [product]);
  const ready = isStorefrontDetailReady(product);
  const sources = useVerifiedPublishedSources(trackedProducts, manager.connection, refreshGeneration, ready);
  const resolveEntry = useWebAppEntry();
  const source = sources?.get(product.app_id);
  const entry = resolveEntry(product, source);
  const bindingId = manager.primary === null ? null : manager.primary?.bindingId;
  const projected = projectAppAccess(
    product,
    bindingId,
    manager.presence,
    manager.connection ? manager.access : null,
    source,
    Math.max(now, Date.now()),
  );

  useAccountAppsRefreshLoop({
    active: Boolean(ready && manager.connection && product.web?.client_id),
    connection: manager.connection,
    hasPendingAccess: projected.status === 'pending',
    refreshAccess: () => manager.refreshAccess(),
    onBumpSources,
  });

  useEffect(() => {
    if (!projected.expiresAt || !Number.isFinite(projected.expiresAt)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, projected.expiresAt - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [projected.expiresAt]);

  async function handleResume() {
    const peer = manager.connection;
    if (!peer || !bindingId) return;
    let refreshSource = false;
    await manager.action(async () => {
      const [source, access] = await Promise.all([
        verifyPublishedSource(product),
        manager.refreshAccess(peer),
      ]);
      const current = projectAppAccess(
        product,
        bindingId,
        'unknown',
        access ?? null,
        source,
        Date.now(),
      );
      if (peer.closed) return;
      if (current.status === 'paused' && source && isPublished(product)) {
        await manager.pauseSource(peer, source.clientId, false);
      }
      refreshSource = true;
    });
    // The manager already installs the latest access receipt. Refresh only
    // the publication, including when a changed source prevented resuming.
    if (refreshSource) onBumpSources();
  }

  const statusMeta = ACCESS_STATUS_META[projected.status];
  const StatusIcon = statusMeta.icon;
  const launch = ready && entry.kind === 'open' ? entry : null;
  const pairing = projected.status === 'new' || projected.status === 'updated';
  const desktopAvailability = formatDesktopAvailability(product, locale);
  const isBundled = product.distribution_modes.includes('bundled');

  return (
    <div className="space-y-4">
      <HomeRecessedWell padding="sm" className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={statusMeta.tone}>
            <StatusIcon size={13} className="mr-1 inline-block" aria-hidden="true" />
            {statusMeta[locale]}
          </StatusBadge>
          {projected.status === 'pending' ? (
            <NimiText role="caption" className="text-[var(--nimi-text-secondary)]">
              {c('appsConfirmSource')}
            </NimiText>
          ) : pairing && launch ? (
            <NimiText role="caption" className="text-[var(--nimi-text-secondary)]">
              {c('appsFirstApproval')}
            </NimiText>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {ready && product.web?.client_id && manager.primary && !manager.connection && manager.ready ? (
            <Button size="sm" tone="primary" disabled={manager.busy || manager.activationPending} onClick={() => void manager.connect()}>
              {c(manager.activationPending ? 'runtimeActivationPending' : 'appsConnectPrimary')}
            </Button>
          ) : null}
          <Button
            size="sm"
            tone="secondary"
            disabled={manager.busy}
            leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
            onClick={onRefreshAll}
          >
            {c('refresh')}
          </Button>
        </div>
      </HomeRecessedWell>

      {ready && entry.kind === 'verify' && (
        <InlineAlert tone="warning">
          {projected.status === 'updated' && isPublished(product) ? c('appsConfirmSource')
            : locale === 'zh' ? '网页版入口待核验。请刷新以检查当前版本和接入状态。'
            : 'Web access needs verification. Refresh to check the current version and access status.'}
          {!isPublished(product) && (locale === 'zh' ? '仍无法确认时，请检查设备的日期和时间。'
            : ' If it still cannot be verified, check your device’s date and time.')}
        </InlineAlert>
      )}
      {manager.error ? <InlineAlert tone="danger">{manager.error}</InlineAlert> : null}

      <StorefrontDetailView
        key={product.app_id}
        product={product}
        language={locale}
        variant="web"
        onBack={onBack}
        actions={(
          <>
            {projected.status === 'paused' && entry.kind === 'paused' ? (
              <button
                type="button"
                className="sf-action sf-primary"
                disabled={manager.busy}
                onClick={() => void handleResume()}
              >
                {c('appsResumeAccess')}
              </button>
            ) : null}
            {projected.status === 'unbound' ? (
              <Link className={launch ? 'sf-action sf-secondary' : 'sf-action sf-primary'} to={withLocaleQuery('/account/runtime', locale)}>
                {c('appsBindPrimary')}
              </Link>
            ) : null}
            {projected.status === 'offline' ? (
              <button
                type="button"
                className="sf-action sf-secondary"
                disabled={manager.busy}
                onClick={onRefreshAll}
              >
                {c('appsCheckAgain')}
              </button>
            ) : null}
            {launch ? (
              <a
                className="sf-action sf-primary"
                href={launch.href}
                onClick={launch.onClick}
                onAuxClick={event => { if (event.button === 1) launch.onClick(event); }}
                target="_blank"
                rel="noreferrer"
              >
                {pairing
                  ? (c('appsPair'))
                  : projected.status === 'allowed'
                    ? (c('appsLaunch'))
                    : (c('appsOpenWeb'))}
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            ) : null}
            <BundledInstallActions product={product} locale={locale} />
            {!isBundled && product.pc_targets.length > 0 ? (
              <Link
                className={`sf-action ${launch ? 'sf-secondary' : 'sf-primary'}`}
                to={withLocaleQuery('/account/download', locale)}
              >
                {c('navDownloadDesktop')}
              </Link>
            ) : null}
          </>
        )}
        requirements={(
          <>
            {desktopAvailability ? <p>{desktopAvailability}</p> : null}
            {product.web ? (
              <p>
                {c('appsRemoteRequirement').replace('{version}', product.web.version)}
              </p>
            ) : null}
          </>
        )}
        renderIntroduction={(content) => <InertMarkdownBlocks content={content} />}
      />
    </div>
  );
}

export function AccountApps() {
  const { slug } = useParams<{ slug?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { i18n } = useTranslation();
  const manager = useAccountManager();
  const locale: 'zh' | 'en' = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [sourceRefreshKey, setSourceRefreshKey] = useState(0);

  const bumpSources = useCallback(() => {
    setSourceRefreshKey((value) => value + 1);
  }, []);

  const handleRefreshAll = useCallback(() => {
    setCatalogVersion((value) => value + 1);
    setSourceRefreshKey((value) => value + 1);
    void manager.action(async () => {
      await manager.refreshPrimary();
      await manager.refreshPresence();
      if (manager.connection) await manager.refreshAccess();
    });
  }, [manager]);

  const goBack = useCallback(() => {
    if ((location.state as { fromAccountApps?: boolean } | null)?.fromAccountApps) {
      void navigate(-1);
    } else {
      void navigate(withLocaleQuery('/account/apps', locale));
    }
  }, [locale, location.state, navigate]);

  if (slug) {
    return (
      <StorefrontDetailPage
        key={`${slug}:${catalogVersion}`}
        api={publicStorefrontDirectory}
        preview={{ section: 'overview', collapsedGallery: false }}
        slug={slug}
        language={locale}
        onBack={goBack}
        render={(product) => (
          <HomeStorefrontDetail
            product={product}
            locale={locale}
            onBack={goBack}
            refreshGeneration={sourceRefreshKey}
            onBumpSources={bumpSources}
            onRefreshAll={handleRefreshAll}
          />
        )}
      />
    );
  }

  return <AccountAppDiscovery locale={locale} />;
}

const positions = new WeakMap<AccountCatalogCache, DiscoveryPosition>();

function AccountAppDiscovery({ locale }: { locale: 'zh' | 'en' }) {
  const zh = locale === 'zh';
  const c = accountCopyForLocale(locale);
  const navigate = useNavigate();
  const manager = useAccountManager();
  const cache = useAccountCatalogCache();
  const [filters, setFilters] = useStorefrontFilters();
  const directory = useAccountAppDirectory(filters);
  const resolveEntry = useWebAppEntry();
  const [params, setParams] = useSearchParams();
  const view = useDiscoveryView(positions.get(cache), {
    shelfId: params.get('shelf'),
    select(shelfId) {
      const next = new URLSearchParams({ lang: locale });
      if (shelfId) next.set('shelf', shelfId);
      setParams(next);
    },
  });
  const { shelfId, featureId, list, offsets } = view;
  useLayoutEffect(() => {
    positions.set(cache, { featureId, list, offsets: offsets.current });
  }, [cache, featureId, list, offsets]);

  const filtered = Boolean(filters.q?.trim() || filters.genre || filters.tag || filters.carrier
    || filters.origin || filters.os || filters.sort || filters.after);
  // A shelf can include later pages. Advanced queries use the server's ordering and cursor.
  const shelf = filters.os || filters.origin || filters.tag || filters.sort || filters.after
    ? undefined : directory.home?.shelves.find(item => item.id === shelfId);
  const products = (shelf?.items ?? directory.page?.products ?? []).filter(product =>
    isDiscoverableProduct(product) && matchesDiscoveryProduct(product, filters));
  const state = { fromAccountApps: true };
  const verifyLabel = zh ? '查看并核验' : 'Check availability';
  function status(kind: ReturnType<typeof resolveEntry>['kind']) {
    if (kind === 'paused') return appAccessBadgeForCard('paused', locale).label;
    if (kind === 'verify') return verifyLabel;
    if (kind === 'unavailable') return appAccessBadgeForCard('no-web', locale).label;
    return c('appsOpenWeb');
  }
  const discovery = useStorefrontDiscovery({
    api: publicStorefrontDirectory,
    language: locale,
    home: directory.home,
    products,
    visibleProduct: isDiscoverableProduct,
    entryFor: product => {
      const entry = resolveEntry(product);
      return {
        onOpen: () => { void navigate(entry.detail, { state }); },
        detailHref: entry.detail,
        quickOpen: entry.kind === 'open'
          ? { href: entry.href, label: c('appsOpen'), onClick: entry.onClick } : undefined,
        status: entry.kind === 'open' ? undefined : status(entry.kind),
      };
    },
  });
  const recent = !filtered && !shelf ? cache.recentProducts() : [];
  const needsRefresh = directory.revisionMismatch || products.some(product => product.web && resolveEntry(product).kind === 'verify');
  const { listError, homeError, loading, page, retry } = directory;
  const error = listError && !page
    ? (zh ? '暂时无法读取应用目录。' : 'The app catalog could not be loaded.')
    : listError ? (zh ? '暂时无法更新应用列表。' : 'Could not refresh the app list.')
    : homeError ? (zh ? '暂时无法更新推荐和分类。' : 'Could not refresh recommendations and categories.')
    : null;

  return (
    <section className="space-y-4" aria-label={c('navApps')}>
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{c('navApps')}</h1>
        {needsRefresh && !error && (
          <Button size="sm" tone="secondary" leadingIcon={<RefreshCw size={14} aria-hidden="true" />}
            disabled={loading} onClick={directory.refresh}>{c('refresh')}</Button>
        )}
      </div>
      <AppDiscoveryFilters language={locale} taxonomy={directory.taxonomy} taxonomyLoading={!directory.taxonomy && !homeError}
        filters={filters} onFilters={setFilters} search advanced hasBundled={directory.home?.has_bundled_apps} />
      {manager.error && <InlineAlert tone="danger">{manager.error}</InlineAlert>}
      {error && (
        <InlineAlert role="alert" tone="warning"
          action={<Button size="sm" tone="secondary" onClick={retry}>{c('retry')}</Button>}>
          {error}
        </InlineAlert>
      )}
      {recent.length > 0 && (
        <RecentApps title={zh ? '最近访问' : 'Recently visited'}>
          {recent.map(previous => {
            const product = products.find(item => item.app_id === previous.app_id && item.slug === previous.slug) ?? previous;
            const entry = resolveEntry(product);
            const name = appName(product, locale);
            const details = name + (zh ? ' · 查看应用' : ' · View app');
            return (
              <RecentAppShortcut key={product.slug} id={product.app_id} name={name}
                title={entry.kind === 'open' ? name + ' · ' + c('appsOpenWeb') : details}
                icon={<AppIcon product={product} language={locale} />}
                status={status(entry.kind)}
                action={entry.kind === 'open'
                  ? { href: entry.href, onClick: entry.onClick, external: true }
                  : { href: entry.detail, external: false, onClick: event => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                    event.preventDefault();
                    void navigate(entry.detail, { state });
                  } }}
                menu={entry.kind === 'open' && (
                  <Link className="grid size-7 place-items-center" aria-label={details}
                    to={entry.detail} state={state} data-view-key={'recent-detail:' + product.app_id}>
                    <Info size={15} aria-hidden="true" />
                  </Link>
                )} />
            );
          })}
        </RecentApps>
      )}
      {loading && page && <span className="sr-only" role="status">{zh ? '正在更新…' : 'Updating…'}</span>}
      <AppDiscovery
        {...discovery}
        language={locale}
        view={view}
        filtered={filtered}
        loadingLabel={loading && !page ? (zh ? '正在读取应用目录…' : 'Loading the app catalog…') : undefined}
        loadFailed={listError && !page}
        resultTitle={shelf ? storefrontText(shelf.title, locale, 'en') : undefined}
        more={shelf ? undefined : directory.more}
        onClear={() => setFilters({})}
      />
    </section>
  );
}

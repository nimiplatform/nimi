import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Monitor,
  MonitorOff,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { HomeRecessedWell } from '@nimiplatform/home-shell-ui';
import { Button, InlineAlert, NimiText, StatusBadge } from '@nimiplatform/kit/ui';
import { readRuntimeClientSource } from '@nimiplatform/sdk/realm/runtime-client';
import { RemoteSourceAccessState, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import {
  StorefrontCatalog,
  StorefrontDetailPage,
  StorefrontDetailView,
  deriveCarrierBadges,
  type StorefrontDirectory,
} from '@nimiplatform/storefront-ui';
import {
  storefrontFiltersSchema,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontFilters,
} from '@nimiplatform/storefront-ui/core';
import { publicStorefrontDirectory } from '../pages/storefront/web-storefront-api.js';
import { formatDesktopAvailability } from '../pages/storefront/public-storefront-page.js';
import { InertMarkdownBlocks } from '../pages/inert-markdown-blocks.js';
import { withLocaleQuery } from '../landing/config/landing-links.js';
import { webRealmOrigin } from './browser-realm.js';
import { buildAppLaunchUrl } from './account-center-model.js';
import { onAccountForeground } from './account-foreground.js';
import { useAccountManager, type ManagerConnection } from './account-manager-session.js';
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
  unbound: { icon: Monitor, tone: 'neutral', zh: '需绑定主电脑', en: 'Bind a primary PC' },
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
          const clientId = product.web?.client_id;
          const source = await verify(product, signal).catch(() => undefined);
          if (signal.aborted || connection.closed) return;
          if (source && clientId) {
            next.set(product.app_id, source);
            cache?.set(clientId, {
              appId: product.app_id,
              clientId,
              url: product.web?.url ?? '',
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
  const lastGenerationRef = useRef(refreshGeneration);

  const webTargets = useMemo(
    () => (enabled ? products.filter((product) => Boolean(product.web?.client_id)) : EMPTY_PRODUCTS),
    [enabled, products],
  );
  const targetKey = useMemo(
    () => webTargets.map((p) => `${p.app_id}:${p.web?.client_id ?? ''}:${p.web?.url ?? ''}`).sort().join('|'),
    [webTargets],
  );

  useEffect(() => {
    if (!enabled) return;
    const force = refreshGeneration !== lastGenerationRef.current;
    lastGenerationRef.current = refreshGeneration;
    const controller = new AbortController();
    const cache = connection ? getConnectionSourceCache(connection) : undefined;
    void runVerifiedPublishedSourcesRefresh({
      connection,
      webTargets,
      signal: controller.signal,
      setEvidence,
      cache,
      force,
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
  const zh = locale === 'zh';
  const manager = useAccountManager();
  const [now, setNow] = useState(Date.now);
  const trackedProducts = useMemo(() => [product], [product]);
  const sources = useVerifiedPublishedSources(trackedProducts, manager.connection, refreshGeneration, true);
  const bindingId = manager.primary === null ? null : manager.primary?.bindingId;
  const projected = projectAppAccess(
    product,
    bindingId,
    manager.presence,
    manager.connection ? manager.access : null,
    sources?.get(product.app_id),
    Math.max(now, Date.now()),
  );

  useAccountAppsRefreshLoop({
    active: Boolean(manager.connection && product.web?.client_id),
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
    if (!peer) return;
    await manager.action(async () => {
      const [source, access] = await Promise.all([
        verifyPublishedSource(product),
        manager.refreshAccess(peer),
      ]);
      const current = projectAppAccess(
        product,
        manager.primary?.bindingId,
        manager.presence,
        access ?? null,
        source,
        Date.now(),
      );
      if (peer.closed || current.status !== 'paused' || !source) return;
      await manager.pauseSource(peer, source.clientId, false);
      onRefreshAll();
    });
  }

  const statusMeta = ACCESS_STATUS_META[projected.status];
  const StatusIcon = statusMeta.icon;
  const launchUrl = product.web ? buildAppLaunchUrl(product.web.url, locale) : null;
  const pairing = projected.status === 'new' || projected.status === 'updated';
  const desktopAvailability = formatDesktopAvailability(product, locale);
  const isBundled = product.distribution_modes.includes('bundled');

  return (
    <div className="space-y-4">
      <HomeRecessedWell padding="sm" className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={statusMeta.tone}>
            <StatusIcon size={13} className="mr-1 inline-block" aria-hidden="true" />
            {zh ? statusMeta.zh : statusMeta.en}
          </StatusBadge>
          {projected.status === 'pending' ? (
            <NimiText role="caption" className="text-[var(--nimi-text-secondary)]">
              {zh
                ? '请在主电脑的 Nimi Home「连接与接入」中核对并确认来源。'
                : 'Review and confirm this source in Connections & access on your primary PC.'}
            </NimiText>
          ) : pairing ? (
            <NimiText role="caption" className="text-[var(--nimi-text-secondary)]">
              {zh
                ? '打开应用并登录后，在电脑端 Nimi Home「连接与接入」完成首次来源确认。'
                : 'Open the App and sign in, then confirm its source in Connections & access on your PC.'}
            </NimiText>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {product.web?.client_id && manager.primary && !manager.connection && manager.ready ? (
            <Button size="sm" tone="primary" disabled={manager.busy} onClick={() => void manager.connect()}>
              {zh ? '连接我的主电脑' : 'Connect my PC'}
            </Button>
          ) : null}
          <Button
            size="sm"
            tone="secondary"
            disabled={manager.busy}
            leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
            onClick={onRefreshAll}
          >
            {zh ? '刷新状态' : 'Refresh'}
          </Button>
        </div>
      </HomeRecessedWell>

      {manager.error ? <InlineAlert tone="danger">{manager.error}</InlineAlert> : null}

      <StorefrontDetailView
        key={product.app_id}
        product={product}
        language={locale}
        variant="web"
        onBack={onBack}
        actions={(
          <>
            {projected.status === 'paused' ? (
              <button
                type="button"
                className="sf-action sf-primary"
                disabled={manager.busy}
                onClick={() => void handleResume()}
              >
                {zh ? '恢复接入' : 'Resume access'}
              </button>
            ) : null}
            {projected.status === 'unbound' ? (
              <Link className="sf-action sf-primary" to={withLocaleQuery('/account/runtime', locale)}>
                {zh ? '查看安装和绑定步骤' : 'Bind primary PC'}
              </Link>
            ) : null}
            {projected.status === 'offline' ? (
              <button
                type="button"
                className="sf-action sf-secondary"
                disabled={manager.busy}
                onClick={onRefreshAll}
              >
                {zh ? '重新检查' : 'Check again'}
              </button>
            ) : null}
            {launchUrl && projected.status !== 'unbound' && projected.status !== 'paused' ? (
              <a
                className={`sf-action ${projected.status === 'offline' ? 'sf-secondary' : 'sf-primary'}`}
                href={launchUrl}
                target="_blank"
                rel="noreferrer"
              >
                {pairing
                  ? (zh ? '打开应用发起配对' : 'Open App to pair')
                  : projected.status === 'allowed'
                    ? (zh ? '启动' : 'Launch')
                    : (zh ? '打开网页版' : 'Open Web App')}
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            ) : null}
            {(isBundled || product.pc_targets.length > 0) ? (
              <Link
                className={`sf-action ${launchUrl ? 'sf-secondary' : 'sf-primary'}`}
                to={withLocaleQuery('/account/download', locale)}
              >
                {zh ? '下载 Nimi' : 'Download Nimi'}
              </Link>
            ) : null}
          </>
        )}
        requirements={(
          <>
            {desktopAvailability ? <p>{desktopAvailability}</p> : null}
            {isBundled && product.bundled_target ? (
              <p>
                {zh
                  ? `随 Nimi 桌面端（≥ v${product.bundled_target.min_host_version}）预装。`
                  : `Included with Nimi desktop (≥ v${product.bundled_target.min_host_version}).`}
              </p>
            ) : null}
            {product.web ? (
              <p>
                {zh
                  ? `网页版 v${product.web.version} · 使用本地或云端 AI 能力时需保持主电脑在线并开启远程接入；首次使用需在电脑端 Nimi Home 确认来源。`
                  : `Web v${product.web.version} · Keep your primary PC online with remote access enabled; confirm first access in Nimi Home on your PC.`}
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
  const zh = locale === 'zh';

  const [filters, setFilters] = useState<StorefrontFilters>(() => {
    const params = new URLSearchParams(location.search);
    const input = Object.fromEntries(
      [...params].filter(([key]) => Object.hasOwn(storefrontFiltersSchema.shape, key)),
    );
    const parsed = storefrontFiltersSchema.safeParse(input);
    return parsed.success ? parsed.data : {};
  });
  const [observedCards, setObservedCards] = useState<readonly StorefrontCard[]>([]);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [sourceRefreshKey, setSourceRefreshKey] = useState(0);
  const [now, setNow] = useState(Date.now);

  // Wrap publicStorefrontDirectory so StorefrontCatalog loads live pages and
  // feeds discovered cards into our Option A source verifier with zero duplicate fetching.
  const directoryApi = useMemo<StorefrontDirectory>(() => ({
    async home(signal) {
      const home = await publicStorefrontDirectory.home(signal);
      const discovered = [
        ...home.hero_spotlight.map((spot) => spot.product),
        ...home.shelves.flatMap((shelf) => shelf.items),
      ];
      if (discovered.length > 0) {
        setObservedCards((prev) => {
          const map = new Map(prev.map((item) => [item.app_id, item]));
          for (const item of discovered) map.set(item.app_id, item);
          return [...map.values()];
        });
      }
      return home;
    },
    async list(nextFilters, signal) {
      const page = await publicStorefrontDirectory.list(nextFilters, signal);
      if (page.products.length > 0) {
        setObservedCards((prev) => {
          const map = new Map(prev.map((item) => [item.app_id, item]));
          for (const item of page.products) map.set(item.app_id, item);
          return [...map.values()];
        });
      }
      return page;
    },
    detail: (targetSlug, signal) => publicStorefrontDirectory.detail(targetSlug, signal),
  }), [catalogVersion]);

  const listActive = !slug;
  const sources = useVerifiedPublishedSources(observedCards, manager.connection, sourceRefreshKey, listActive);
  const hasPublishedSources = observedCards.some((card) => Boolean(card.web?.client_id));
  const bumpSources = useCallback(() => {
    setSourceRefreshKey((value) => value + 1);
  }, []);

  const bindingId = manager.primary === null ? null : manager.primary?.bindingId;
  const earliestExpiry = useMemo(
    () =>
      resolveEarliestPendingExpiry({
        active: listActive,
        cards: observedCards,
        bindingId,
        presence: manager.presence,
        access: manager.connection ? manager.access : null,
        sources,
        nowMs: Math.max(now, Date.now()),
      }),
    [listActive, observedCards, bindingId, manager.presence, manager.connection, manager.access, sources, now],
  );

  const hasPendingAccess = useMemo(() => {
    if (!listActive) return false;
    if (Number.isFinite(earliestExpiry)) return true;
    const currentNow = Math.max(now, Date.now());
    return Boolean(
      manager.access?.sources.some((row) => {
        if (row.state !== RemoteSourceAccessState.PENDING || !row.pendingRequestId) return false;
        const expiry = row.pendingExpiresAt;
        const expiresAt = expiry ? Number(expiry.seconds) * 1000 + Math.floor(expiry.nanos / 1e6) : 0;
        return Number.isSafeInteger(expiresAt) && expiresAt > currentNow;
      }),
    );
  }, [listActive, earliestExpiry, manager.access, now]);

  useAccountAppsRefreshLoop({
    active: listActive && Boolean(manager.connection) && hasPublishedSources,
    connection: manager.connection,
    hasPendingAccess,
    refreshAccess: () => manager.refreshAccess(),
    onBumpSources: bumpSources,
  });

  useEffect(() => {
    if (!listActive || !Number.isFinite(earliestExpiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, earliestExpiry - Date.now() + 1));
    return () => clearTimeout(timer);
  }, [listActive, earliestExpiry]);

  const handleRefreshAll = useCallback(() => {
    setCatalogVersion((value) => value + 1);
    setSourceRefreshKey((value) => value + 1);
    void manager.action(async () => {
      await manager.refreshPrimary();
      await manager.refreshPresence();
      if (manager.connection) await manager.refreshAccess();
    });
  }, [manager]);

  const cardStatusFor = useCallback(
    (product: StorefrontCard) => {
      const baseBadges = deriveCarrierBadges(product, locale);
      if (!product.web) {
        return { badges: baseBadges, muted: false };
      }
      const projected = projectAppAccess(
        product,
        bindingId,
        manager.presence,
        manager.connection ? manager.access : null,
        sources?.get(product.app_id),
        Math.max(now, Date.now()),
      );
      const accessBadge = appAccessBadgeForCard(projected.status, locale);
      return {
        badges: [accessBadge, ...baseBadges.filter((b) => b.id !== 'web')],
        muted: projected.status === 'paused',
      };
    },
    [bindingId, locale, manager.access, manager.connection, manager.presence, now, sources],
  );

  const openProduct = useCallback(
    (product: StorefrontCard) => {
      void navigate(withLocaleQuery(`/account/apps/${encodeURIComponent(product.slug)}`, locale), {
        state: { fromAccountApps: true },
      });
    },
    [locale, navigate],
  );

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
        api={directoryApi}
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

  const presenceBadge = manager.connected
    ? { tone: 'success' as const, label: zh ? '已直连主电脑' : 'Connected to PC' }
    : manager.primary === null
      ? { tone: 'neutral' as const, label: zh ? '未绑定主电脑' : 'No primary PC' }
      : manager.presence === 'recently_online'
        ? { tone: 'success' as const, label: zh ? '主电脑在线' : 'Primary PC online' }
        : manager.presence === 'offline'
          ? { tone: 'warning' as const, label: zh ? '主电脑离线' : 'Primary PC offline' }
          : { tone: 'neutral' as const, label: zh ? '主电脑状态未知' : 'PC status unknown' };

  return (
    <section className="space-y-5" aria-label={zh ? '应用' : 'Apps'}>
      <HomeRecessedWell padding="md" className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Monitor size={19} className="mt-0.5 shrink-0 text-[var(--nimi-action-primary-bg)]" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-sm font-semibold text-[var(--nimi-text-primary)]">
                {manager.primary?.displayName || (zh ? '主电脑与应用接入' : 'Primary PC & App access')}
              </strong>
              <StatusBadge tone={presenceBadge.tone}>{presenceBadge.label}</StatusBadge>
            </div>
            <NimiText role="caption" className="text-[var(--nimi-text-secondary)]">
              {manager.connected
                ? (zh
                    ? '已连接主电脑，下方显示各网页应用的实时接入状态。点击应用即可启动或配对。'
                    : 'Connected to your primary PC. Live per-App access states are shown below.')
                : manager.primary
                  ? manager.ready
                    ? (zh
                        ? '连接主电脑可查看各应用的实时接入与配对状态；首次连接需在电脑端 Nimi Home 确认。'
                        : 'Connect to your PC to check live per-App access states; confirm first use in Nimi Home on your PC.')
                    : (zh
                        ? '当前网站未启用官方管理直连，你仍可浏览应用目录并打开已发布的网页版。'
                        : 'Official remote management is not configured on this origin; published Web Apps remain openable.')
                  : (zh
                      ? '安装并绑定主电脑后，即可在浏览器中直连本地与云端 AI 运行网页应用。'
                      : 'Install and bind Nimi on your primary PC to run Web Apps with local and cloud AI.')}
            </NimiText>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {manager.primary && !manager.connected && manager.ready ? (
            <Button
              size="sm"
              tone="primary"
              disabled={manager.busy}
              onClick={() => void manager.connect()}
            >
              {zh ? '连接我的主电脑' : 'Connect my PC'}
            </Button>
          ) : null}
          {manager.primary === null ? (
            <Link className="ac-button ac-button--pill ac-button--small" to={withLocaleQuery('/account/runtime', locale)}>
              {zh ? '绑定主电脑' : 'Bind primary PC'}
            </Link>
          ) : null}
          <Button
            size="sm"
            tone="secondary"
            disabled={manager.busy}
            leadingIcon={<RefreshCw size={13} aria-hidden="true" />}
            onClick={handleRefreshAll}
          >
            {zh ? '刷新状态' : 'Refresh status'}
          </Button>
        </div>
      </HomeRecessedWell>

      {manager.error ? <InlineAlert tone="danger">{manager.error}</InlineAlert> : null}

      <StorefrontCatalog
        key={catalogVersion}
        api={directoryApi}
        language={locale}
        title={zh ? '应用' : 'Apps'}
        filters={filters}
        onFilters={setFilters}
        cardStatusFor={cardStatusFor}
        nav={{
          onOpen: openProduct,
          hrefFor: (product) => withLocaleQuery(`/account/apps/${encodeURIComponent(product.slug)}`, locale),
        }}
      />
    </section>
  );
}

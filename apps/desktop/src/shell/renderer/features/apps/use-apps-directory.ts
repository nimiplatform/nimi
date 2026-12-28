import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { continueStorefront, readDirectoryListing, type StorefrontDirectory } from '@nimiplatform/storefront-ui';
import { isStorefrontDetailReady, type StorefrontCard, type StorefrontDetail, type StorefrontFilters, type StorefrontHome, type StorefrontPage } from '@nimiplatform/storefront-ui/core';
import type { ApprovedAppCatalogTarget } from '@nimiplatform/sdk/runtime/wire-types';
import { currentWebEntry, usePublicationClock } from './apps-publication.js';
import { resolveProductDesktopTarget } from './apps-unified-model.js';
import { useAppsPresentationCache } from './use-apps-presentation-cache.js';
import type { AppsPresentationCache } from './apps-presentation-cache.js';
import type { UnifiedDirectoryState } from './store/apps-store-view.js';
import type { readApprovedCatalog } from './apps-catalog.js';

type Saved<T> = { value: T; savedAt: number };
type Read<T> = { value: T; recentAt?: number };
type DirectoryDetail = StorefrontDetail & { freshUntil?: number };

function detailPrefix(slug: string) {
  // All versions and storefront revisions share this prefix, including unversioned links.
  return 'storefront:[' + JSON.stringify(slug) + ',';
}

function isDetail(value: unknown): value is DirectoryDetail {
  return typeof value === 'object' && value !== null && 'detail_status' in value;
}

// Only display projections are persisted. A removed product or rejected cursor
// must never be replaced with a previous successful response.
export async function readStorefront<T>(
  cache: AppsPresentationCache,
  key: string,
  fetch: () => Promise<T>,
  options: { reuse?: boolean; allowRecent?: boolean; slug?: string; signal?: AbortSignal } = {},
): Promise<Read<T>> {
  let saved: Saved<T> | undefined;
  const cacheable = ({ value }: Saved<T>) => !isDetail(value) || isStorefrontDetailReady(value);
  const discard = () => cache.removePrefix(options.slug ? detailPrefix(options.slug) : 'storefront:' + key);
  try {
    const current = await cache.get<Saved<T>>('storefront:' + key, async () => ({
      value: await fetch(), savedAt: Date.now(),
    }), {
      maxAgeMs: options.reuse ? 60_000 : 0,
      freshUntil: ({ value }) => isDetail(value) ? value.freshUntil ?? 0 : Infinity,
      cacheValue: cacheable,
      revalidateOnRestore: true,
      timeoutMs: 9_000,
      cacheFailures: false,
      signal: options.signal,
      onCached: previous => { if (cacheable(previous)) saved = previous; },
    });
    if (!cacheable(current)) await discard();
    return { value: current.value };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    if (/storefront-(not-found|product-mismatch|version-changed)/u.test(String(error))) {
      await discard();
      throw error;
    }
    if (options.allowRecent === false || !saved || String(error).includes('storefront-invalid-cursor')) throw error;
    return { value: saved.value, recentAt: saved.savedAt };
  }
}

type Listing = Read<StorefrontPage> & {
  readonly key: string;
  readonly more?: 'loading' | 'failed';
  readonly batch: readonly StorefrontCard[];
};

export function useAppsDirectory(
  source: StorefrontDirectory,
  filters: Pick<StorefrontFilters, 'q' | 'genre' | 'carrier'>,
  refresh: number,
  hostTarget: string | null | undefined,
  catalog: (options: { appIds: string[]; awaitRefresh?: boolean }) => ReturnType<typeof readApprovedCatalog>,
  selectedSlug?: string | null,
  runtimeChange?: { slug: string },
): UnifiedDirectoryState {
  const cache = useAppsPresentationCache();
  const [homeRead, setHome] = useState<Read<StorefrontHome> | undefined>(() => {
    const saved = cache.peek<Saved<StorefrontHome>>('storefront:home');
    return saved && { value: saved.value, recentAt: saved.savedAt };
  });
  const [listing, setListing] = useState<Listing>();
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [targets, setTargets] = useState(new Map<string, ApprovedAppCatalogTarget>());
  const [changedSlug, setChangedSlug] = useState<string>();
  const [versionRefresh, setVersionRefresh] = useState(0);
  const [restrictions, setRestrictions] = useState(new Map<string, 'withdrawn' | 'temporary'>());
  const withdrawalRevision = useRef(0);
  const restoreListed = useCallback((revision: number, cards: readonly StorefrontCard[]) => {
    // A list read that started before the withdrawal cannot undo it.
    if (revision !== withdrawalRevision.current) return;
    setRestrictions(previous => {
      if (!previous.size) return previous;
      const next = new Map(previous);
      for (const card of cards) {
        if (!card.blocked && card.active_revision !== null && previous.get(card.slug) === 'withdrawn') next.delete(card.slug);
      }
      return next.size === previous.size ? previous : next;
    });
  }, []);
  const more = useRef<AbortController | null>(null);
  const { q, genre, carrier } = filters;
  const query = useMemo<StorefrontFilters>(() => ({
    limit: 50, ...(q && { q }), ...(genre && { genre }), ...(carrier && { carrier }),
  }), [q, genre, carrier]);
  const key = JSON.stringify(query);
  const current = useMemo<Listing | undefined>(() => {
    if (listing?.key === key) return listing;
    const saved = cache.peek<Saved<StorefrontPage>>('storefront:' + key);
    // Restored cards are display-only until this visit's live read succeeds.
    return saved && { key, value: saved.value, recentAt: saved.savedAt, batch: [] };
  }, [listing, key, cache]);

  useEffect(() => {
    if (!runtimeChange) return;
    void cache.removePrefix(detailPrefix(runtimeChange.slug));
    setChangedSlug(runtimeChange.slug);
  }, [runtimeChange, cache]);

  // Keep the open choice invalid until the user leaves it, even if the new
  // directory points to a different version. Refresh the original filters once.
  useEffect(() => {
    if (!changedSlug) return;
    if (selectedSlug !== undefined && changedSlug !== selectedSlug) setChangedSlug(undefined);
    else setVersionRefresh(count => count + 1);
  }, [changedSlug, selectedSlug]);

  useEffect(() => {
    const abort = new AbortController();
    const revision = withdrawalRevision.current;
    void readStorefront(cache, 'home', () => source.home(abort.signal), { signal: abort.signal })
      .then(result => {
        if (abort.signal.aborted) return;
        setHome(result);
        if (!result.recentAt) restoreListed(revision, [
          ...result.value.hero_spotlight.map(spot => spot.product),
          ...result.value.shelves.flatMap(shelf => shelf.items),
        ]);
      })
      .catch(() => { if (!abort.signal.aborted) setHome(undefined); });
    return () => abort.abort();
  }, [source, cache, refresh, versionRefresh, restoreListed]);

  useEffect(() => {
    const abort = new AbortController();
    setFailed(false);
    setRefreshing(true);
    setTargets(new Map());
    const start = () => {
      const revision = withdrawalRevision.current;
      const previous = cache.peek<Saved<StorefrontPage>>('storefront:' + key);
      void readStorefront(cache, key, () => readDirectoryListing(source, query, abort.signal, previous?.value), { signal: abort.signal })
        .then(result => {
          if (abort.signal.aborted) return;
          setListing({ ...result, key, batch: result.value.products });
          if (!result.recentAt) restoreListed(revision, result.value.products);
        })
        .catch(() => { if (!abort.signal.aborted) setFailed(true); })
        .finally(() => { if (!abort.signal.aborted) setRefreshing(false); });
    };
    const timer = window.setTimeout(start, query.q ? 160 : 0);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
      more.current?.abort();
      more.current = null;
    };
  }, [source, query, key, cache, refresh, versionRefresh, restoreListed]);

  // Only ask about the new page. Summaries may restrict a public card but
  // cannot create a listing or authorize installation.
  useEffect(() => {
    const appIds = current?.batch.filter(p => !p.blocked && p.active_revision !== null && p.pc_targets.length).map(p => p.app_id);
    if (!appIds?.length || current?.recentAt) return;
    let active = true;
    for (let i = 0; i < appIds.length; i += 50) {
      const batch = appIds.slice(i, i + 50);
      void catalog({ appIds: batch }).then(result => result.refreshInProgress
        ? catalog({ appIds: batch, awaitRefresh: true }) : result)
        .then(({ status, targets }) => {
          // A stale browse page cannot override a newer installed policy decision.
          if (active && status === 'loaded') setTargets(previous => new Map([...previous, ...targets.map(t => [t.appId, t] as const)]));
        }).catch(() => { /* Exact selection checks Runtime independently. */ });
    }
    return () => { active = false; };
  }, [current?.batch, current?.recentAt, catalog]);

  const load = async () => {
    if (!current?.value.next || more.current) return;
    const abort = new AbortController();
    more.current = abort;
    const revision = withdrawalRevision.current;
    setListing({ ...current, more: 'loading' });
    try {
      let batch: StorefrontCard[] = [];
      const result = await readStorefront(cache, key, async () => {
        const appended = await continueStorefront(source, query, current.value, abort.signal);
        batch = appended.batch;
        return appended.value;
      }, { allowRecent: false, signal: abort.signal });
      if (!abort.signal.aborted) {
        setListing({ key, batch, ...result });
        restoreListed(revision, batch);
      }
    } catch {
      if (!abort.signal.aborted) setListing({ ...current, more: 'failed' });
    } finally {
      if (more.current === abort) more.current = null;
    }
  };

  // Do not mix a refreshed listing with spotlights from a different revision.
  const home = !current || homeRead?.value.revision === current.value.revision ? homeRead : undefined;
  const recentAt = current?.recentAt ?? home?.recentAt;
  const products = current?.value.products;
  const entries = useMemo(() => [
    ...(home?.value.hero_spotlight.map(spot => spot.product) ?? []),
    ...(home?.value.shelves.flatMap(shelf => shelf.items) ?? []),
    ...(products ?? []),
  ], [home, products]);
  const now = usePublicationClock(entries);
  const webExpired = entries.some(entry => entry.web && !currentWebEntry(entry, now));
  const api = useMemo<StorefrontDirectory>(() => {
    const cards = new Map(entries.map(p => [p.slug, p]));
    return {
      ...source,
      async detail(slug, signal, explicitVersion) {
        if (slug === changedSlug) throw new Error('storefront-version-changed');
        const card = cards.get(slug);
        const chosen = resolveProductDesktopTarget(card, hostTarget).target;
        const version = explicitVersion ?? chosen?.version;
        const load = (selected?: string) => readStorefront<StorefrontDetail>(
          cache, JSON.stringify([slug, selected, card?.active_revision, card?.app_id, card?.web?.client_id, card?.web?.version]),
          async () => {
            const detail = await source.detail(slug, signal, selected);
            if (card && detail.app_id !== card.app_id) throw new Error('storefront-product-mismatch');
            if (card?.web && detail.web && isStorefrontDetailReady(detail)
              && (detail.web.client_id !== card.web.client_id || detail.web.version !== card.web.version
                || detail.web.url !== card.web.url)) throw new Error('storefront-version-changed');
            if (selected && isStorefrontDetailReady(detail)) {
              const target = resolveProductDesktopTarget(detail, hostTarget).target;
              if (target?.version !== selected || (chosen && chosen.targetId !== target.targetId)) {
                throw new Error('storefront-version-changed');
              }
            }
            return detail;
          }, { reuse: !recentAt, slug },
        );
        const restrict = (reason?: 'withdrawn' | 'temporary') => {
          if (signal.aborted) return;
          if (reason === 'withdrawn') withdrawalRevision.current++;
          setRestrictions(previous => {
            if (previous.get(slug) === reason) return previous;
            const next = new Map(previous);
            if (reason) next.set(slug, reason); else next.delete(slug);
            return next;
          });
        };
        try {
          let result = await load(version);
          const exact = resolveProductDesktopTarget(result.value, hostTarget).target?.version;
          if (!version && exact && result.value.technical?.version !== exact && !result.recentAt && isStorefrontDetailReady(result.value)) {
            result = await load(exact);
          }
          if (result.value.blocked || result.value.detail_status === 'blocked') restrict('withdrawn');
          else if (result.value.detail_status === 'pending' || result.recentAt
            || (card?.web && !currentWebEntry(result.value))) restrict('temporary');
          else restrict();
          if (result.recentAt) return { ...result.value, recentAt: result.recentAt, web: null };
          return result.value;
        } catch (error) {
          if (!signal.aborted && error instanceof Error && error.message === 'storefront-version-changed') {
            restrict('temporary');
            setChangedSlug(slug);
          } else if (error instanceof Error && /storefront-(not-found|product-mismatch)/u.test(error.message)) {
            restrict(error.message === 'storefront-not-found' ? 'withdrawn' : 'temporary');
          }
          throw error;
        }
      },
    };
  }, [source, cache, hostTarget, entries, recentAt, changedSlug]);
  const unavailable = useMemo(() => new Set([...restrictions].filter(([, reason]) => reason === 'withdrawn').map(([slug]) => slug)), [restrictions]);
  const webUnavailable = useMemo(() => new Set(restrictions.keys()), [restrictions]);
  return {
    status: current ? 'loaded' : failed ? 'unavailable' : 'loading',
    refreshFailed: Boolean(current && (failed || (current === listing && recentAt))),
    products: products ?? [],
    home: home?.value ?? null,
    revisionMismatch: Boolean(!refreshing && homeRead && !home),
    api, hostTarget, targets, recentAt, unavailable, webUnavailable, webExpired,
    more: current?.value.next && !current.recentAt && !refreshing && !failed
      ? { loading: current.more === 'loading', failed: current.more === 'failed', load }
      : undefined,
  };
}

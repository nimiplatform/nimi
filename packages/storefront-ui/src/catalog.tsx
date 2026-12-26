import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Search, SlidersHorizontal } from 'lucide-react';
import { useStorefrontPreviews } from './card-preview.js';
import {
  STOREFRONT_SEARCH_MAX_LENGTH,
  limitStorefrontSearch,
  storefrontText,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontFilters,
  type StorefrontHome,
  type StorefrontPage,
} from './core.js';
import {
  AppIcon,
  CapsuleCard,
  ProductLink,
  StoreImage,
  appName,
  artworkStyle,
  isChinese,
  type CardStatusBadge,
  type ProductNavigation,
} from './presentation.js';

export interface StorefrontDirectory {
  home(signal: AbortSignal): Promise<StorefrontHome>;
  list(filters: StorefrontFilters, signal: AbortSignal): Promise<StorefrontPage>;
  detail(slug: string, signal: AbortSignal, version?: string): Promise<StorefrontDetail>;
}

// A cursor belongs to one filtered view. A changed view starts over with
// the same filters, and a failed request leaves the caller's page intact.
export async function continueStorefront(
  api: StorefrontDirectory,
  filters: StorefrontFilters,
  current: StorefrontPage,
  signal: AbortSignal,
): Promise<{ value: StorefrontPage; batch: StorefrontCard[] }> {
  let next: StorefrontPage | undefined;
  try {
    next = await api.list({ ...filters, after: current.next! }, signal);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'storefront-invalid-cursor')) throw error;
  }
  if (!next || current.revision !== next.revision) {
    signal.throwIfAborted();
    const { after: _cursor, ...firstPage } = filters;
    const first = await api.list(firstPage, signal);
    return { value: first, batch: first.products };
  }
  return { value: { ...next, products: [...current.products, ...next.products] }, batch: next.products };
}

export function StorefrontSpotlight({
  home,
  language,
  nav,
}: {
  home: StorefrontHome;
  language: string;
  nav: ProductNavigation;
}) {
  const [selected, setSelected] = useState(0);
  const group = useId();
  const dotRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const spots = home.hero_spotlight;
  const count = spots.length;
  const index = count > 0 ? Math.min(selected, count - 1) : 0;
  const spot = spots[index];
  if (!spot) return null;

  const zh = isChinese(language);
  const p = spot.product;
  const name = appName(p, language);
  const defaults = p.default_locale;
  const heroArt = p.media.hero_banner ?? p.media.capsule_wide;

  const move = (dir: number, focusDot = false) => {
    const nextIdx = (index + dir + count) % count;
    setSelected(nextIdx);
    if (focusDot) dotRefs.current[nextIdx]?.focus();
  };

  return (
    <section
      className={'sf-spotlight' + (heroArt ? ' has-art' : '')}
      style={artworkStyle(p)}
      aria-label={name}
      data-nimi-density="expressive"
      onKeyDown={(e) => {
        if (count <= 1) return;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          move(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          move(1);
        }
      }}
    >
      {heroArt && (
        <div className="sf-hero-art">
          <StoreImage
            slot={heroArt}
            language={language}
            defaultLocale={defaults}
            sizes="(max-width: 700px) 100vw, 1360px"
            priority
          />
        </div>
      )}
      <div className="sf-spotlight-copy" role="tabpanel" id={group + '-panel'} aria-labelledby={group + '-dot-' + index}>
        <span className="sf-eyebrow">{storefrontText(spot.eyebrow, language, defaults)}</span>
        {p.media?.logo_mark ? (
          <span className="sf-wordmark">
            <StoreImage
              slot={p.media.logo_mark}
              language={language}
              defaultLocale={defaults}
              sizes="220px"
              contain
              priority
            />
          </span>
        ) : (
          <span className="sf-spotlight-name">
            <AppIcon product={p} language={language} />
            {name}
          </span>
        )}
        <h2>{storefrontText(spot.headline, language, defaults)}</h2>
        <p>{storefrontText(spot.subheadline, language, defaults)}</p>
        <ProductLink product={p} nav={nav} className="sf-action sf-on-dark">
          {zh ? '了解应用' : 'Explore app'} <ArrowRight size={16} aria-hidden="true" />
        </ProductLink>
      </div>
      {count > 1 && (
        <div className="sf-spotlight-nav">
          <button
            type="button"
            aria-label={zh ? '上一个推荐' : 'Previous feature'}
            onClick={() => move(-1)}
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
          <div className="sf-spotlight-dots" role="tablist" aria-label={zh ? '精选切换' : 'Featured slides'}>
            {spots.map((item, i) => {
              const itemName = appName(item.product, language);
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    dotRefs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  id={group + '-dot-' + i}
                  aria-selected={i === index}
                  aria-controls={group + '-panel'}
                  tabIndex={i === index ? 0 : -1}
                  aria-label={`${i + 1} / ${count}: ${itemName}`}
                  onClick={() => setSelected(i)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                      e.preventDefault();
                      e.stopPropagation();
                      move(e.key === 'ArrowRight' ? 1 : -1, true);
                    } else if (e.key === 'Home' || e.key === 'End') {
                      e.preventDefault();
                      e.stopPropagation();
                      const target = e.key === 'Home' ? 0 : count - 1;
                      setSelected(target);
                      dotRefs.current[target]?.focus();
                    }
                  }}
                />
              );
            })}
          </div>
          <span aria-live="polite" className="sf-sr">
            {index + 1} / {count}
          </span>
          <button
            type="button"
            aria-label={zh ? '下一个推荐' : 'Next feature'}
            onClick={() => move(1)}
          >
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}

const CARRIER_OPTIONS: readonly {
  readonly id: StorefrontFilters['carrier'];
  readonly zh: string;
  readonly en: string;
}[] = [
  { id: undefined, zh: '全部方式', en: 'All formats' },
  { id: 'hosted-web', zh: '网页可用', en: 'Web' },
  { id: 'desktop', zh: '桌面版', en: 'Desktop' },
  { id: 'bundled', zh: '随 Nimi 预装', en: 'Included with Nimi' },
];

export function StorefrontCatalog({
  api,
  language,
  filters,
  onFilters,
  nav,
  libraryAction,
  title,
  initialHome,
  cardStatusFor,
  cardActionFor,
  prioritizeWeb = false,
}: {
  api: StorefrontDirectory;
  language: string;
  filters: StorefrontFilters;
  onFilters: (next: StorefrontFilters) => void;
  nav: ProductNavigation;
  libraryAction?: ReactNode;
  title?: string;
  initialHome?: StorefrontHome;
  cardStatusFor?: (product: StorefrontCard) => { badges?: readonly CardStatusBadge[]; muted?: boolean } | undefined;
  cardActionFor?: (product: StorefrontCard) => ReactNode;
  prioritizeWeb?: boolean;
}) {
  const zh = isChinese(language);
  const [home, setHome] = useState<StorefrontHome | null>(initialHome ?? null);
  const [listing, setListing] = useState<{ key: string; page: StorefrontPage } | null>(null);
  const [homeError, setHomeError] = useState(false);
  const [listError, setListError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [more, setMore] = useState(false);
  const pageRequest = useRef<AbortController | null>(null);
  const filterKey = JSON.stringify(filters);
  const currentPage = listing?.key === filterKey ? listing.page : null;
  const page = currentPage ?? (!listError ? listing?.page : null);
  const previewFor = useStorefrontPreviews(api, language);

  useEffect(() => {
    if (initialHome && refresh === 0) return;
    const abort = new AbortController();
    setHomeError(false);
    api
      .home(abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) setHome(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) setHomeError(true);
      });
    return () => abort.abort();
  }, [api, refresh, initialHome]);

  useEffect(() => {
    const abort = new AbortController();
    pageRequest.current?.abort();
    pageRequest.current = null;
    setMore(false);
    setLoading(true);
    setListError(false);
    const delay = window.setTimeout(
      () => {
        api
          .list(JSON.parse(filterKey) as StorefrontFilters, abort.signal)
          .then((data) => {
            if (!abort.signal.aborted) setListing({ key: filterKey, page: data });
          })
          .catch(() => {
            if (!abort.signal.aborted) setListError(true);
          })
          .finally(() => {
            if (!abort.signal.aborted) setLoading(false);
          });
      },
      filters.q ? 160 : 0,
    );
    return () => {
      window.clearTimeout(delay);
      abort.abort();
      pageRequest.current?.abort();
    };
  }, [api, filterKey, refresh, filters.q]);

  const change = (next: Partial<StorefrontFilters>) => {
    const n = { ...filters, ...next };
    delete n.after;
    onFilters(n);
  };

  const filtered = Boolean(
    filters.q ||
      filters.genre ||
      filters.tag ||
      filters.carrier ||
      filters.origin ||
      filters.os ||
      filters.sort,
  );
  const hasAdvancedFilter = Boolean(filters.os || filters.origin || filters.tag || filters.sort);
  const labels = new Map(home?.taxonomy.genres.map((g) => [g.id, storefrontText(g.label, language, 'en')]));

  const visibleGenres = home?.taxonomy.genres ?? [];

  const tile = (p: StorefrontCard, portrait = false) => {
    const status = cardStatusFor?.(p);
    return (
      <CapsuleCard
        key={p.app_id}
        product={p}
        preview={previewFor(p)}
        language={language}
        nav={nav}
        genre={labels.get(p.primary_genre)}
        portrait={portrait}
        statusBadges={status?.badges}
        action={cardActionFor?.(p)}
        muted={status?.muted}
      />
    );
  };

  const loadMore = async () => {
    if (loading || !currentPage?.next || pageRequest.current) return;
    const abort = new AbortController();
    pageRequest.current = abort;
    setMore(true);
    setListError(false);
    try {
      const { value: page } = await continueStorefront(api, filters, currentPage, abort.signal);
      if (!abort.signal.aborted) setListing({ key: filterKey, page });
    } catch {
      if (!abort.signal.aborted) setListError(true);
    } finally {
      if (pageRequest.current === abort) {
        pageRequest.current = null;
        setMore(false);
      }
    }
  };

  const showTotalError =
    (filtered && listError && !page) || (!filtered && listError && homeError && !home && !page);
  const showScopedListError = listError && !showTotalError;

  return (
    <div className="sf sf-catalog" data-nimi-density="regular">
      <header className="sf-discovery-head">
        <h1>{title ?? (zh ? '探索应用' : 'Explore apps')}</h1>
        <div className="sf-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            maxLength={STOREFRONT_SEARCH_MAX_LENGTH}
            aria-label={zh ? '搜索应用' : 'Search apps'}
            placeholder={zh ? '搜索应用' : 'Search apps'}
            value={filters.q ?? ''}
            onChange={(e) => change({ q: limitStorefrontSearch(e.target.value) || undefined })}
          />
          <button
            type="button"
            aria-expanded={advanced}
            aria-label={zh ? '更多筛选' : 'More filters'}
            data-active={hasAdvancedFilter || undefined}
            onClick={() => setAdvanced(!advanced)}
          >
            <SlidersHorizontal size={17} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="sf-filter-bar">
        <div className="sf-genres" role="group" aria-label={zh ? '应用品类' : 'Browse by genre'}>
          <button type="button" aria-pressed={!filters.genre} onClick={() => change({ genre: undefined })}>
            {zh ? '全部' : 'All'}
          </button>
          {visibleGenres.map((g) => (
            <button
              key={g.id}
              type="button"
              aria-pressed={filters.genre === g.id}
              onClick={() => change({ genre: filters.genre === g.id ? undefined : g.id })}
            >
              {labels.get(g.id)}
            </button>
          ))}
        </div>
        <div className="sf-carriers" role="group" aria-label={zh ? '使用方式' : 'Filter by format'}>
          {CARRIER_OPTIONS.map((option) => (
            <button
              key={option.id ?? 'all'}
              type="button"
              aria-pressed={filters.carrier === option.id}
              onClick={() =>
                change({ carrier: filters.carrier === option.id ? undefined : option.id })
              }
            >
              {zh ? option.zh : option.en}
            </button>
          ))}
        </div>
      </div>
      {advanced && (
        <div className="sf-filters">
          <label>
            {zh ? '系统' : 'System'}
            <select
              value={filters.os ?? ''}
              onChange={(e) => change({ os: (e.target.value || undefined) as StorefrontFilters['os'] })}
            >
              <option value="">{zh ? '全部' : 'All'}</option>
              <option value="windows">Windows</option>
              <option value="macos">macOS</option>
            </select>
          </label>
          <label>
            {zh ? '来源' : 'Origin'}
            <select
              value={filters.origin ?? ''}
              onChange={(e) =>
                change({ origin: (e.target.value || undefined) as StorefrontFilters['origin'] })
              }
            >
              <option value="">{zh ? '全部' : 'All'}</option>
              <option value="nimi-official">{zh ? 'Nimi 原生' : 'Nimi original'}</option>
              <option value="open-source-adapted">{zh ? '开源适配' : 'Open-source adaptation'}</option>
              <option value="community">{zh ? '社区作品' : 'Community'}</option>
            </select>
          </label>
          <label>
            {zh ? '标签' : 'Tag'}
            <select value={filters.tag ?? ''} onChange={(e) => change({ tag: e.target.value || undefined })}>
              <option value="">{zh ? '全部' : 'All'}</option>
              {(home?.taxonomy.tags ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {storefrontText(t.label, language, 'en')}
                </option>
              ))}
            </select>
          </label>
          <label>
            {zh ? '排序' : 'Sort'}
            <select
              value={filters.sort ?? 'featured'}
              onChange={(e) =>
                change({
                  sort:
                    e.target.value === 'featured' ? undefined : (e.target.value as StorefrontFilters['sort']),
                })
              }
            >
              <option value="featured">{zh ? '推荐' : 'Featured'}</option>
              <option value="updated">{zh ? '最近更新' : 'Recently updated'}</option>
              <option value="name">{zh ? '名称' : 'Name'}</option>
            </select>
          </label>
        </div>
      )}
      {!filtered && home && (
        <>
          <StorefrontSpotlight home={home} language={language} nav={nav} />
          {home.shelves.map((s) => (
            <section key={s.id} className="sf-shelf">
              <div className="sf-section-head">
                <div>
                  <h2>{storefrontText(s.title, language, 'en')}</h2>
                  {s.subtitle && <p>{storefrontText(s.subtitle, language, 'en')}</p>}
                </div>
              </div>
              <div
                className={s.layout === 'grid' ? 'sf-grid' : s.layout === 'hero-pair' ? 'sf-pair' : 'sf-row'}
                data-layout={s.layout}
              >
                {s.items.map((p) => tile(p, s.layout === 'portrait-row'))}
              </div>
            </section>
          ))}
        </>
      )}
      <section className="sf-all" aria-busy={loading}>
        <div className="sf-section-head">
          <h2>{filtered ? (zh ? '匹配的应用' : 'Matching apps') : zh ? '全部应用' : 'All apps'}</h2>
          <div className="sf-section-actions">
            {loading && page && (
              <span className="sf-updating" role="status">
                {zh ? '正在更新…' : 'Updating…'}
              </span>
            )}
            {filtered && (
              <button type="button" className="sf-inline" onClick={() => onFilters({})}>
                {zh ? '清除筛选' : 'Clear filters'}
              </button>
            )}
          </div>
        </div>
        {page && page.products.length > 0 && (() => {
          if (prioritizeWeb && !filtered) {
            const webApps = page.products.filter((p) => Boolean(p.web?.url));
            const desktopOnlyApps = page.products.filter((p) => !p.web?.url);
            if (webApps.length > 0 && desktopOnlyApps.length > 0) {
              return (
                <div className="sf-grouped-catalog">
                  <div className="sf-subsection">
                    <h3 className="sf-subsection-head">
                      {zh ? '网页即刻使用' : 'Instant Web apps'}
                      <span>{webApps.length}</span>
                    </h3>
                    <div className="sf-grid">{webApps.map((p) => tile(p))}</div>
                  </div>
                  <div className="sf-subsection">
                    <h3 className="sf-subsection-head">
                      {zh ? '桌面应用' : 'Desktop apps'}
                      <span>{desktopOnlyApps.length}</span>
                    </h3>
                    <div className="sf-grid">{desktopOnlyApps.map((p) => tile(p))}</div>
                  </div>
                </div>
              );
            }
          }
          return <div className="sf-grid">{page.products.map((p) => tile(p))}</div>;
        })()}
        {loading && !page && (
          <p className="sf-status" role="status">
            {zh ? '正在读取应用目录…' : 'Loading the app catalog…'}
          </p>
        )}
        {showTotalError && (
          <div className="sf-status" role="status">
            <p>{zh ? '暂时无法读取应用目录。' : 'The app catalog could not be loaded.'}</p>
            <button type="button" className="sf-action sf-secondary" onClick={() => setRefresh((t) => t + 1)}>
              {zh ? '重试' : 'Try again'}
            </button>
            {libraryAction}
          </div>
        )}
        {showScopedListError && (
          <div className="sf-status" role="status">
            <p>{zh ? '暂时无法更新应用列表。' : 'Could not refresh the app list.'}</p>
            <button type="button" className="sf-action sf-secondary" onClick={() => currentPage?.next ? void loadMore() : setRefresh((t) => t + 1)}>
              {zh ? '重试' : 'Try again'}
            </button>
          </div>
        )}
        {page && !page.products.length && !loading && !listError && (
          <p className="sf-status">{zh ? '没有找到符合这些条件的应用。' : 'No apps match these filters.'}</p>
        )}
        {currentPage?.next && (
          <button
            type="button"
            className="sf-action sf-secondary"
            disabled={loading || more}
            onClick={() => void loadMore()}
          >
            {more ? (zh ? '正在加载…' : 'Loading…') : zh ? '加载更多' : 'Load more'}
          </button>
        )}
      </section>
    </div>
  );
}

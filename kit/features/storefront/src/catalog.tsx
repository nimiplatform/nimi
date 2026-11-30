import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Search, SlidersHorizontal } from 'lucide-react';
import {
  storefrontText,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontFilters,
  type StorefrontHome,
  type StorefrontPage,
} from '@nimiplatform/kit/core/storefront';
import {
  AppIcon,
  CapsuleCard,
  ProductLink,
  StoreImage,
  appName,
  artworkStyle,
  isChinese,
  type ProductNavigation,
} from './presentation.js';

export interface StorefrontDirectory {
  home(signal: AbortSignal): Promise<StorefrontHome>;
  list(filters: StorefrontFilters, signal: AbortSignal): Promise<StorefrontPage>;
  detail(slug: string, signal: AbortSignal): Promise<StorefrontDetail>;
}
function Spotlight({
  home,
  language,
  nav,
}: {
  home: StorefrontHome;
  language: string;
  nav: ProductNavigation;
}) {
  const [selected, setSelected] = useState(0);
  const spots = home.hero_spotlight,
    index = Math.min(selected, spots.length - 1),
    spot = spots[index];
  if (!spot) return null;
  const zh = isChinese(language),
    p = spot.product,
    name = appName(p, language),
    defaults = p.default_locale;
  return (
    <section
      className="sf-spotlight"
      style={artworkStyle(p)}
      aria-label={name}
      data-nimi-density="expressive"
    >
      <div className="sf-hero-art">
        {p.media?.hero_banner && (
          <StoreImage
            slot={p.media.hero_banner}
            language={language}
            defaultLocale={defaults}
            sizes="(max-width: 700px) 100vw, 1360px"
            priority
          />
        )}
      </div>
      <div className="sf-spotlight-copy">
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
          {zh ? '了解应用' : 'Explore app'} <ArrowRight size={16} />
        </ProductLink>
      </div>
      {spots.length > 1 && (
        <div className="sf-spotlight-nav">
          <button
            type="button"
            aria-label={zh ? '上一个推荐' : 'Previous feature'}
            onClick={() => setSelected((index + spots.length - 1) % spots.length)}
          >
            <ArrowLeft size={16} />
          </button>
          <span aria-live="polite">
            {index + 1} / {spots.length}
          </span>
          <button
            type="button"
            aria-label={zh ? '下一个推荐' : 'Next feature'}
            onClick={() => setSelected((index + 1) % spots.length)}
          >
            <ArrowRight size={16} />
          </button>
        </div>
      )}
    </section>
  );
}
export function StorefrontCatalog({
  api,
  language,
  filters,
  onFilters,
  nav,
  libraryAction,
  title,
  initialHome,
}: {
  api: StorefrontDirectory;
  language: string;
  filters: StorefrontFilters;
  onFilters: (next: StorefrontFilters) => void;
  nav: ProductNavigation;
  libraryAction?: ReactNode;
  title?: string;
  initialHome?: StorefrontHome;
}) {
  const zh = isChinese(language);
  const [home, setHome] = useState<StorefrontHome | null>(initialHome ?? null),
    [page, setPage] = useState<StorefrontPage | null>(null);
  const [homeError, setHomeError] = useState(false),
    [listError, setListError] = useState(false);
  const [loading, setLoading] = useState(true),
    [refresh, setRefresh] = useState(0),
    [advanced, setAdvanced] = useState(false),
    [more, setMore] = useState(false);
  const pageRequest = useRef<AbortController | null>(null);
  const filterKey = JSON.stringify(filters);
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
    setMore(false);
    setLoading(true);
    setListError(false);
    setPage(null);
    const delay = window.setTimeout(
      () => {
        api
          .list(JSON.parse(filterKey) as StorefrontFilters, abort.signal)
          .then((data) => {
            if (!abort.signal.aborted) setPage(data);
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
  const labels = new Map(home?.taxonomy.genres.map((g) => [g.id, storefrontText(g.label, language, 'en')]));
  const tile = (p: StorefrontCard, portrait = false) => (
    <CapsuleCard
      key={p.app_id}
      product={p}
      language={language}
      nav={nav}
      genre={labels.get(p.primary_genre ?? '')}
      portrait={portrait}
    />
  );
  const loadMore = async () => {
    if (!page?.next || more) return;
    const abort = new AbortController();
    pageRequest.current?.abort();
    pageRequest.current = abort;
    setMore(true);
    setListError(false);
    try {
      const next = await api.list({ ...filters, after: page.next }, abort.signal);
      if (!abort.signal.aborted)
        setPage((current) =>
          current?.revision === next.revision
            ? { ...next, products: [...current.products, ...next.products] }
            : next,
        );
    } catch {
      if (!abort.signal.aborted) setListError(true);
    } finally {
      if (!abort.signal.aborted) setMore(false);
    }
  };
  return (
    <div className="sf sf-catalog" data-nimi-density="regular">
      <header className="sf-discovery-head">
        <h1>{title ?? (zh ? '应用商店' : 'App Store')}</h1>
        <div className="sf-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            aria-label={zh ? '搜索应用' : 'Search apps'}
            placeholder={zh ? '搜索应用' : 'Search apps'}
            value={filters.q ?? ''}
            onChange={(e) => change({ q: e.target.value || undefined })}
          />
          <button
            type="button"
            aria-expanded={advanced}
            aria-label={zh ? '更多筛选' : 'More filters'}
            onClick={() => setAdvanced(!advanced)}
          >
            <SlidersHorizontal size={17} />
          </button>
        </div>
      </header>
      <div className="sf-genres" role="group" aria-label={zh ? '应用品类' : 'Browse by genre'}>
        <button type="button" aria-pressed={!filters.genre} onClick={() => change({ genre: undefined })}>
          {zh ? '全部' : 'All'}
        </button>
        {(home?.taxonomy.genres ?? []).map((g) => (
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
      {advanced && (
        <div className="sf-filters">
          <label>
            {zh ? '使用方式' : 'Open with'}
            <select
              value={filters.carrier ?? ''}
              onChange={(e) =>
                change({ carrier: (e.target.value || undefined) as StorefrontFilters['carrier'] })
              }
            >
              <option value="">{zh ? '全部' : 'All'}</option>
              <option value="desktop">{zh ? '桌面版' : 'Desktop'}</option>
              <option value="hosted-web">{zh ? '在浏览器打开' : 'Web'}</option>
              <option value="bundled">{zh ? '随 Nimi 预装' : 'Included with Nimi'}</option>
            </select>
          </label>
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
          <Spotlight home={home} language={language} nav={nav} />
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
          {filtered && (
            <button type="button" className="sf-inline" onClick={() => onFilters({})}>
              {zh ? '清除筛选' : 'Clear filters'}
            </button>
          )}
        </div>
        {page && <div className="sf-grid">{page.products.map((p) => tile(p))}</div>}
        {loading && (
          <p className="sf-status" role="status">
            {zh ? '正在读取应用目录…' : 'Loading the catalog…'}
          </p>
        )}
        {(listError || (!home && homeError && !filtered)) && (
          <div className="sf-status" role="status">
            <p>{zh ? '暂时无法读取商店。' : 'The store could not be loaded.'}</p>
            <button type="button" className="sf-action sf-secondary" onClick={() => setRefresh((t) => t + 1)}>
              {zh ? '重试' : 'Try again'}
            </button>
            {libraryAction}
          </div>
        )}
        {page && !page.products.length && !loading && !listError && (
          <p className="sf-status">{zh ? '没有找到符合这些条件的应用。' : 'No apps match these filters.'}</p>
        )}
        {page?.next && (
          <button
            type="button"
            className="sf-action sf-secondary"
            disabled={more}
            onClick={() => void loadMore()}
          >
            {more ? (zh ? '正在加载…' : 'Loading…') : zh ? '加载更多' : 'Load more'}
          </button>
        )}
      </section>
    </div>
  );
}

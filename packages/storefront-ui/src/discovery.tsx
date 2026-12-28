import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, ImageOff, LayoutGrid, Rows3, SlidersHorizontal } from 'lucide-react';
import { Button, IconButton, InlineAlert, SearchField, SegmentedControl, SelectField } from '@nimiplatform/kit/ui';
import {
  limitStorefrontSearch,
  STOREFRONT_SEARCH_MAX_LENGTH,
  storefrontImage,
  storefrontText,
  type StorefrontFilters,
  type StorefrontHome,
  type StorefrontSlot,
} from './core.js';
import { isChinese, StoreImage } from './presentation.js';
import { useCardPreview, usePreviewRequest, type CardPreview } from './card-preview.js';

// SelectField reserves the empty string. This value cannot collide with a genre slug.
const ALL_GENRES = '__all_genres__';

/** Only presentation data crosses this boundary. Launch, detail and availability belong to each host. */
export interface DiscoveryApp extends CardPreview {
  id: string;
  name: string;
  summary: string;
  cover: StorefrontSlot;
  icon: ReactNode;
  status?: ReactNode;
  actionLabel: string;
  onOpen: () => void;
  detailHref?: string;
  quickOpen?: { href: string; label: string; onClick: React.MouseEventHandler<HTMLAnchorElement> };
  accent?: string;
  defaultLocale?: string | null;
  muted?: boolean;
}

export interface DiscoveryFeature {
  app: DiscoveryApp;
  description: string;
  images?: readonly StorefrontSlot[];
}

export interface DiscoveryShelf {
  id: string;
  title: string;
  subtitle?: string;
  items: readonly DiscoveryApp[];
}

export interface AppDiscoveryFiltersProps {
  language: string;
  taxonomy?: StorefrontHome['taxonomy'];
  taxonomyLoading?: boolean;
  filters: StorefrontFilters;
  onFilters: (filters: StorefrontFilters) => void;
  search?: boolean;
  advanced?: boolean;
  hasBundled?: boolean;
}

export interface AppDiscoveryProps {
  language: string;
  apps: readonly DiscoveryApp[];
  features: readonly DiscoveryFeature[];
  shelves: readonly DiscoveryShelf[];
  filtered: boolean;
  onClear: () => void;
  loadingLabel?: string;
  loadFailed?: boolean;
  more?: { loading: boolean; failed: boolean; load: () => void };
  empty?: ReactNode;
  resultTitle?: string;
  className?: string;
  onFeatureChange?: (appId: string | null) => void;
  view?: DiscoveryView;
}

type Section = { mode: 'explore'; shelfId: null } | { mode: 'shelf'; shelfId: string };

export type DiscoveryPosition = {
  featureId: string | null;
  list: boolean;
  offsets: Map<string, number>;
};

/** Hosts may keep the last browsing position when navigation unmounts discovery. */
export function useDiscoveryView(initial?: DiscoveryPosition, route?: {
  shelfId: string | null;
  select: (shelfId: string | null) => void;
}) {
  const [localShelf, setLocalShelf] = useState<string | null>(null);
  const shelfId = route ? route.shelfId : localShelf;
  const section: Section = shelfId ? { mode: 'shelf', shelfId } : { mode: 'explore', shelfId: null };
  const select = route ? route.select : setLocalShelf;
  const setSection = useCallback((next: Section) => select(next.shelfId), [select]);
  const [featureId, setFeatureId] = useState<string | null>(initial?.featureId ?? null);
  const [list, setList] = useState(initial?.list ?? false);
  const offsets = useRef(initial?.offsets ?? new Map<string, number>());
  return { ...section, setSection, featureId, setFeatureId, list, setList, offsets };
}
export type DiscoveryView = ReturnType<typeof useDiscoveryView>;

// Native lazy loading reaches several screens into the nested catalog and each horizontal shelf.
export function useDiscoveryImages() {
  const observer = useRef<IntersectionObserver | null>(null);
  return useCallback((image: HTMLImageElement | null) => {
    if (!image || image.hasAttribute('src')) return;
    const loader = observer.current ??= new IntersectionObserver((entries, self) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target as HTMLImageElement;
        if (element.dataset.srcset) element.srcset = element.dataset.srcset;
        element.src = element.dataset.src!;
        self.unobserve(element);
      }
    });
    loader.observe(image);
    return () => loader.unobserve(image);
  }, []);
}

type CardContext = {
  language: string;
  defer: ReturnType<typeof useDiscoveryImages>;
};

function DiscoverySkeleton({ list, more }: { list: boolean; more?: boolean }) {
  return (
    <div className={list ? 'sf-discovery-list' : 'sf-discovery-grid'} aria-hidden="true" data-sf-skeleton="visible">
      {Array.from({ length: more ? 4 : 12 }, (_, index) => (
        <div key={index} className="sf-discovery-app">
          <div className={list ? 'sf-placeholder sf-icon' : 'sf-placeholder sf-discovery-cover'} />
          <div className="sf-discovery-copy">
            <span className="sf-placeholder" style={{ width: '46%' }} />
            {!list && <span className="sf-placeholder" style={{ width: '64%' }} />}
            <span className="sf-placeholder" style={{ width: '82%' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function DetailLink({ app, group, describedBy, onNavigate, children }: {
  app: DiscoveryApp;
  group: string;
  describedBy?: string;
  onNavigate?: () => void;
  children?: ReactNode;
}) {
  const props = {
    'data-view-key': group + ':' + app.id,
    'aria-label': app.name + ' · ' + app.actionLabel,
    'aria-describedby': describedBy,
    className: children ? 'sf-action sf-discovery-action' : 'sf-discovery-open',
  };
  function open() {
    onNavigate?.();
    app.onOpen();
  }
  if (app.detailHref) {
    return (
      <a {...props} href={app.detailHref} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        open();
      }}>{children}</a>
    );
  }
  return <button {...props} type="button" onClick={open}>{children}</button>;
}

function QuickOpen({ app }: { app: DiscoveryApp }) {
  const link = app.quickOpen;
  if (!link) return null;
  return (
    <a className="sf-discovery-launch" aria-label={link.label + ' · ' + app.name}
      href={link.href} target="_blank" rel="noreferrer" onClick={link.onClick}
      onAuxClick={event => { if (event.button === 1) link.onClick(event); }}>
      {link.label}<ArrowUpRight size={14} aria-hidden="true" />
    </a>
  );
}

function DiscoveryCard({ app, language, list, defer, group }: CardContext & {
  app: DiscoveryApp;
  list: boolean;
  group: string;
}) {
  const preview = useCardPreview(list ? undefined : app, language);
  const labelId = useId();
  return (
    <article className="sf-discovery-app" data-app-id={app.id} data-muted={app.muted || undefined} {...preview.events}>
      <DetailLink app={app} group={group} describedBy={labelId} onNavigate={preview.stop} />
      {list ? app.icon : (
        <div className="sf-discovery-cover">
          <StoreImage slot={app.cover} language={language} defaultLocale={app.defaultLocale}
            sizes="(max-width: 650px) 80vw, 360px" defer={defer} />
          {preview.image}
        </div>
      )}
      <div className="sf-discovery-copy" id={labelId}>
        <div className="sf-discovery-name">
          <strong title={app.name}>{app.name}</strong>
          {app.quickOpen
            ? <QuickOpen app={app} />
            : app.status && <span className="sf-discovery-status">{app.status}</span>}
        </div>
        <span className="sf-discovery-summary">{app.summary}</span>
      </div>
      {list && <ChevronRight size={16} aria-hidden="true" />}
    </article>
  );
}

function Arrows({ previous, next, onStep, first = false, last = false, children }: {
  previous: string;
  next: string;
  onStep: (step: -1 | 1) => void;
  first?: boolean;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="sf-discovery-arrows">
      <IconButton size="sm" aria-label={previous} disabled={first} onClick={() => onStep(-1)}
        icon={<ChevronLeft size={16} aria-hidden="true" />} />
      {children}
      <IconButton size="sm" aria-label={next} disabled={last} onClick={() => onStep(1)}
        icon={<ChevronRight size={16} aria-hidden="true" />} />
    </div>
  );
}

function Spotlight({ feature, language, onStep, position, count }: {
  feature: DiscoveryFeature;
  language: string;
  onStep: (step: -1 | 1) => void;
  position: number;
  count: number;
}) {
  const { app, description } = feature;
  usePreviewRequest(feature.images ? undefined : app.previewRequest);
  const [selected, setSelected] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    setSelected(0);
    setHover(null);
  }, [app.id]);
  const images = [app.cover, ...(feature.images ?? app.samples ?? [])].slice(0, 4);
  const index = Math.min(hover ?? selected, images.length - 1);
  const zh = isChinese(language);
  return (
    <section className="sf-discovery-feature" data-nimi-density="expressive"
      style={{ '--sf-accent': app.accent } as CSSProperties}
      aria-label={zh ? '精选应用' : 'Featured apps'}
      onKeyDown={event => {
        if (count < 2 || event.altKey || event.metaKey || event.ctrlKey) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          onStep(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}>
      <div className="sf-discovery-art">
        <StoreImage slot={images[index]!} language={language} defaultLocale={app.defaultLocale}
          sizes="(max-width: 660px) 96vw, 650px" priority contain />
        <DetailLink app={app} group="featured-cover" />
      </div>
      <div className="sf-discovery-feature-body">
        <div className="sf-discovery-name">
          <h2>{app.name}</h2>
          {app.status && <span className="sf-discovery-status">{app.status}</span>}
        </div>
        <p>{description}</p>
        {images.length > 1 && (
          <div className="sf-discovery-thumbs" onPointerLeave={() => setHover(null)}
            role="group" aria-label={zh ? '切换展示图' : 'Choose featured image'}>
            {images.map((slot, i) => {
              const asset = storefrontImage(slot, language);
              const src = asset.variants?.w480 ?? asset.url;
              const title = storefrontText(slot.alt, language, app.defaultLocale);
              return (
                <button key={src} type="button" aria-label={title || String(i + 1)} aria-pressed={selected === i}
                  data-current={index === i} onPointerEnter={event => { if (event.pointerType === 'mouse') setHover(i); }}
                  onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setHover(i); }}
                  onBlur={() => setHover(null)} onClick={() => { setSelected(i); setHover(null); }}>
                  <img alt="" src={src} crossOrigin={src.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
                    onError={event => { event.currentTarget.hidden = true; }} />
                  <ImageOff size={15} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}
        <div className="sf-discovery-row">
          <div className="sf-discovery-buttons">
            <DetailLink app={app} group="featured">{app.actionLabel}<ArrowRight size={16} aria-hidden="true" /></DetailLink>
            <QuickOpen app={app} />
          </div>
          {count > 1 && (
            <Arrows previous={zh ? '上一款精选' : 'Previous feature'} next={zh ? '下一款精选' : 'Next feature'}
              onStep={onStep}>
              <span role="status">{position} / {count}<span className="sf-sr"> {app.name}</span></span>
            </Arrows>
          )}
        </div>
      </div>
    </section>
  );
}

function Shelf({ shelf, language, defer, view, onBrowse }: CardContext & {
  shelf: DiscoveryShelf;
  view: DiscoveryView;
  onBrowse: () => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ first: true, last: false });
  const zh = isChinese(language);
  const { offsets } = view;
  useLayoutEffect(() => {
    const node = rail.current!;
    node.scrollLeft = offsets.current.get(shelf.id) ?? 0;
    function measure() {
      const { scrollLeft, clientWidth, scrollWidth } = node;
      setBounds({ first: scrollLeft < 2, last: scrollLeft + clientWidth >= scrollWidth - 2 });
      offsets.current.set(shelf.id, scrollLeft);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener('scroll', measure);
    measure();
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', measure);
    };
  }, [shelf.id, shelf.items.length, offsets]);
  return (
    <section className="sf-discovery-shelf" aria-label={shelf.title}>
      <div className="sf-discovery-row">
        <div><h3>{shelf.title}</h3>{shelf.subtitle && <p>{shelf.subtitle}</p>}</div>
        <div className="sf-discovery-tools">
          <Button tone="ghost" size="sm" onClick={onBrowse}
            aria-label={(zh ? '查看全部 · ' : 'View all · ') + shelf.title}>
            {zh ? '查看全部' : 'View all'}
          </Button>
          {!(bounds.first && bounds.last) && (
            <Arrows previous={(zh ? '上一组 · ' : 'Previous · ') + shelf.title}
              next={(zh ? '下一组 · ' : 'Next · ') + shelf.title} {...bounds}
              onStep={step => {
                const node = rail.current!;
                const gap = parseFloat(getComputedStyle(node).columnGap);
                node.scrollBy({ left: (node.clientWidth + gap) * step });
              }} />
          )}
        </div>
      </div>
      <div ref={rail} className="sf-discovery-strip">
        {shelf.items.map(app => (
          <DiscoveryCard key={app.id} app={app} group={shelf.id} language={language} list={false} defer={defer} />
        ))}
      </div>
    </section>
  );
}

export function AppDiscoveryFilters({
  language, taxonomy, taxonomyLoading, filters, onFilters, search, advanced, hasBundled,
}: AppDiscoveryFiltersProps) {
  const zh = isChinese(language);
  const [expanded, setExpanded] = useState(Boolean(filters.os || filters.origin || filters.tag || filters.sort));
  // Consecutive changes can arrive before the host commits its URL update.
  const pending = useRef(filters);
  useLayoutEffect(() => { pending.current = filters; }, [filters]);
  const change = (next: Partial<StorefrontFilters>) => {
    const { after: _cursor, ...updated } = { ...pending.current, ...next };
    pending.current = updated;
    onFilters(updated);
  };
  const genres = taxonomy?.genres ?? [];
  const all = zh ? '全部' : 'All';
  const searchLabel = zh ? '搜索应用' : 'Search apps';
  const platform = [
    { value: 'all', label: zh ? '全部方式' : 'All formats' },
    { value: 'hosted-web', label: zh ? '网页可用' : 'Web' },
    { value: 'desktop', label: zh ? '桌面版' : 'Desktop' },
  ];
  if ((hasBundled && (!advanced || expanded)) || filters.carrier === 'bundled') {
    platform.push({ value: 'bundled', label: zh ? '随 Nimi 预装' : 'Included with Nimi' });
  }
  return (
    <div className="sf sf-discovery" data-nimi-density="regular">
      <div className="sf-discovery-row sf-discovery-filters">
        <div className="sf-discovery-tools">
          <h2>{zh ? '探索应用' : 'Explore apps'}</h2>
          {search && (
            <div className="sf-discovery-search">
              <SearchField name="q" maxLength={STOREFRONT_SEARCH_MAX_LENGTH} aria-label={searchLabel}
                placeholder={searchLabel} value={filters.q ?? ''}
                onChange={event => change({ q: limitStorefrontSearch(event.target.value) || undefined })}
                clearLabel={zh ? '清除搜索' : 'Clear search'} onClear={() => change({ q: undefined })} />
            </div>
          )}
          {taxonomyLoading && !filters.genre && (
            <div aria-hidden="true" className="sf-discovery-genre sf-placeholder" data-sf-skeleton="visible" />
          )}
          {(genres.length > 0 || filters.genre) && (
            <div className="sf-discovery-genre">
              <SelectField aria-label={zh ? '应用分类' : 'App category'} className="min-h-8"
                value={filters.genre || ALL_GENRES}
                options={[
                  { value: ALL_GENRES, label: zh ? '全部分类' : 'All genres' },
                  ...genres.map(genre => ({ value: genre.id, label: storefrontText(genre.label, language, 'en') })),
                ]}
                onValueChange={value => change({ genre: value === ALL_GENRES ? undefined : value })} />
            </div>
          )}
          {advanced && (
            <Button size="sm" tone="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
              leadingIcon={<SlidersHorizontal size={16} aria-hidden="true" />}>
              {zh ? '更多筛选' : 'More filters'}
            </Button>
          )}
        </div>
        <SegmentedControl size="sm" className="shadow-none" ariaLabel={zh ? '平台筛选' : 'Platforms'}
          items={platform} value={filters.carrier ?? 'all'}
          onValueChange={value => change({ carrier: value === 'all' ? undefined : value as StorefrontFilters['carrier'] })} />
      </div>
      {advanced && expanded && (
        <div className="sf-discovery-advanced">
          <label>{zh ? '系统' : 'System'}
            <select value={filters.os ?? ''} onChange={e => change({ os: e.target.value as StorefrontFilters['os'] || undefined })}>
              <option value="">{all}</option>
              <option value="windows">Windows</option>
              <option value="macos">macOS</option>
            </select>
          </label>
          <label>{zh ? '来源' : 'Origin'}
            <select value={filters.origin ?? ''} onChange={e => change({ origin: e.target.value as StorefrontFilters['origin'] || undefined })}>
              <option value="">{all}</option>
              <option value="nimi-official">{zh ? 'Nimi 原生' : 'Nimi original'}</option>
              <option value="open-source-adapted">{zh ? '开源适配' : 'Open-source adaptation'}</option>
              <option value="community">{zh ? '社区作品' : 'Community'}</option>
            </select>
          </label>
          <label>{zh ? '标签' : 'Tag'}
            <select value={filters.tag ?? ''} onChange={e => change({ tag: e.target.value || undefined })}>
              <option value="">{all}</option>
              {taxonomy?.tags.map(tag => (
                <option key={tag.id} value={tag.id}>{storefrontText(tag.label, language, 'en')}</option>
              ))}
            </select>
          </label>
          <label>{zh ? '排序' : 'Sort'}
            <select value={filters.sort ?? 'featured'} onChange={e => change({
              sort: e.target.value === 'featured' ? undefined : e.target.value as StorefrontFilters['sort'],
            })}>
              <option value="featured">{zh ? '推荐' : 'Featured'}</option>
              <option value="updated">{zh ? '最近更新' : 'Recently updated'}</option>
              <option value="name">{zh ? '名称' : 'Name'}</option>
            </select>
          </label>
        </div>
      )}
    </div>
  );
}

export function AppDiscovery({ language, apps, features, shelves, filtered, loadingLabel, loadFailed, more,
  onClear, empty, resultTitle, className, onFeatureChange, view: suppliedView }: AppDiscoveryProps) {
  const localView = useDiscoveryView();
  const view = suppliedView ?? localView;
  const defer = useDiscoveryImages();
  const zh = isChinese(language);
  const all = zh ? '全部应用' : 'All apps';
  const noResults = filtered
    ? (zh ? '没有匹配的公开应用。' : 'No matching apps')
    : (zh ? '暂无公开应用。' : 'No public apps yet.');
  const shelf = !filtered && shelves.find(item => item.id === view.shelfId);
  const explore = !filtered && !shelf;
  const featureIndex = Math.max(0, features.findIndex(item => item.app.id === view.featureId));
  const feature = explore ? features[featureIndex] : undefined;
  const activeId = feature?.app.id ?? null;
  useEffect(() => { onFeatureChange?.(activeId); }, [activeId, onFeatureChange]);

  const visible = shelf ? shelf.items : apps;
  const loading = Boolean(loadingLabel) && !visible.length;
  const paging = shelf ? undefined : more;
  const title = filtered ? resultTitle ?? (zh ? '公开应用' : 'Public apps') : shelf ? shelf.title : all;
  function back() {
    if (filtered) onClear();
    view.setSection({ mode: 'explore', shelfId: null });
  }
  return (
    <div className={'sf sf-discovery' + (className ? ' ' + className : '')} data-nimi-density="regular">
      {explore && !loading && !apps.length && !features.length && !shelves.length && empty ? empty : (
        <>
          {feature && (
            <Spotlight feature={feature} language={language} position={featureIndex + 1} count={features.length}
              onStep={step => view.setFeatureId(features[(featureIndex + step + features.length) % features.length]!.app.id)} />
          )}
          {explore && shelves.map(item => {
            const items = item.items.filter(app => app.id !== activeId);
            return items.length > 0 && (
              <Shelf key={item.id} shelf={{ ...item, items }} view={view} language={language} defer={defer}
                onBrowse={() => view.setSection({ mode: 'shelf', shelfId: item.id })} />
            );
          })}
          <section className="sf-discovery-results" aria-busy={loading || paging?.loading || undefined}>
            <div className="sf-discovery-row">
              <h3>{title}{!loading && !loadFailed && <> <span role="status">{visible.length}</span></>}</h3>
              <div className="sf-discovery-tools">
                {!explore && (
                  <Button size="sm" tone="ghost" onClick={back}>
                    {filtered ? (zh ? '清除筛选' : 'Clear filters') : (zh ? '返回探索' : 'Back to explore')}
                  </Button>
                )}
                <IconButton size="sm" aria-label={view.list ? (zh ? '网格视图' : 'Grid view') : (zh ? '列表视图' : 'List view')}
                  onClick={() => view.setList(!view.list)}
                  icon={view.list ? <LayoutGrid size={16} aria-hidden="true" /> : <Rows3 size={16} aria-hidden="true" />} />
              </div>
            </div>
            {loading ? <DiscoverySkeleton list={view.list} /> : visible.length ? (
              <div className={view.list ? 'sf-discovery-list' : 'sf-discovery-grid'}>
                {visible.map(app => (
                  <DiscoveryCard key={app.id} app={app} group="catalog" language={language} list={view.list} defer={defer} />
                ))}
              </div>
            ) : loadFailed ? null : <p role="status" className="sf-status">{noResults}</p>}
            {paging && (
              <div className="sf-discovery-paging">
                {paging.loading && (
                  <>
                    <span role="status" className="sf-sr">{zh ? '正在加载更多应用…' : 'Loading more apps…'}</span>
                    <DiscoverySkeleton list={view.list} more />
                  </>
                )}
                {paging.failed && (
                  <InlineAlert tone="warning">{zh ? '暂时无法加载更多应用。' : 'Could not load more apps.'}</InlineAlert>
                )}
                <Button tone="secondary" size="sm" loading={paging.loading} onClick={paging.load}>
                  {paging.failed ? (zh ? '重试' : 'Try again') : (zh ? '加载更多' : 'Load more')}
                </Button>
              </div>
            )}
          </section>
          {loading && <span role="status" className="sf-sr">{loadingLabel}</span>}
        </>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, ImageOff, LayoutGrid, Rows3 } from 'lucide-react';
import { Button, IconButton, SegmentedControl, SelectField, type SelectFieldProps } from '@nimiplatform/kit/ui';
import { storefrontImage, storefrontText, type StorefrontSlot } from './core.js';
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
  accent?: string;
  defaultLocale?: string | null;
  muted?: boolean;
}

export interface DiscoveryFeature {
  app: DiscoveryApp;
  description: string;
  actionLabel?: string;
  images?: readonly StorefrontSlot[];
}

export interface DiscoveryShelf {
  id: string;
  title: string;
  subtitle?: string;
  items: readonly DiscoveryApp[];
}

export interface DiscoveryFilter {
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}

export interface AppDiscoveryFiltersProps {
  language: string;
  heading?: string;
  platform: DiscoveryFilter;
  genre?: DiscoveryFilter & Pick<SelectFieldProps, 'contentLayer'>;
  search?: ReactNode;
}

export interface AppDiscoveryProps {
  language: string;
  apps: readonly DiscoveryApp[];
  features: readonly DiscoveryFeature[];
  shelves: readonly DiscoveryShelf[];
  filtered: boolean;
  onClear: () => void;
  loadingLabel?: string;
  empty?: ReactNode;
  allTitle?: string;
  resultTitle?: string;
  noResults?: string;
  className?: string;
  onFeatureChange?: (appId: string | null) => void;
  view?: DiscoveryView;
}

type Section = { mode: 'explore'; shelfId: null } | { mode: 'shelf'; shelfId: string };

/** Keep this in the parent when detail navigation unmounts the catalog. */
export function useDiscoveryView() {
  const [section, setSection] = useState<Section>({ mode: 'explore', shelfId: null });
  const [featureId, setFeatureId] = useState<string | null>(null);
  const [list, setList] = useState(false);
  const offsets = useRef(new Map<string, number>());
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

function DiscoverySkeleton({ list }: { list: boolean }) {
  return (
    <div className={list ? 'sf-discovery-list' : 'sf-discovery-grid'} aria-hidden="true" data-sf-skeleton="visible">
      {Array.from({ length: 12 }, (_, index) => (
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

function DiscoveryCard({ app, language, list, defer, group }: CardContext & {
  app: DiscoveryApp;
  list: boolean;
  group: string;
}) {
  const preview = useCardPreview(list ? undefined : app, language);
  const labelId = useId();
  return (
    <article className="sf-discovery-app" data-app-id={app.id} data-muted={app.muted || undefined} {...preview.events}>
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
          {app.status && <span className="sf-discovery-status">{app.status}</span>}
        </div>
        <span className="sf-discovery-summary">{app.summary}</span>
      </div>
      {list && <ChevronRight size={16} aria-hidden="true" />}
      <button type="button" className="sf-discovery-open" data-view-key={group + ':' + app.id}
        aria-label={app.name + ' · ' + app.actionLabel} aria-describedby={labelId}
        onClick={() => { preview.stop(); app.onOpen(); }} />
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
  const { app, description, actionLabel = app.actionLabel } = feature;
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
  const label = app.name + ' · ' + actionLabel;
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
        <button className="sf-discovery-open" type="button" onClick={app.onOpen}
          data-view-key={'featured-cover:' + app.id} aria-label={label} />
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
          <Button size="md" tone="primary" className="sf-discovery-action" onClick={app.onOpen}
            data-view-key={'featured:' + app.id} trailingIcon={<ArrowRight size={16} aria-hidden="true" />}>
            {actionLabel}
          </Button>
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

export function AppDiscoveryFilters({ language, heading, genre, platform, search }: AppDiscoveryFiltersProps) {
  const zh = isChinese(language);
  return (
    <div className="sf sf-discovery" data-nimi-density="regular">
      <div className="sf-discovery-row sf-discovery-filters">
        <div className="sf-discovery-tools">
          {heading && <h2>{heading}</h2>}
          {search && <div className="sf-discovery-search">{search}</div>}
          {genre && (
            <div className="sf-discovery-genre">
              <SelectField aria-label={zh ? '应用分类' : 'App category'} contentLayer={genre.contentLayer} className="min-h-8"
                value={genre.value || ALL_GENRES}
                options={genre.options.map(item => item.value ? item : { ...item, value: ALL_GENRES })}
                onValueChange={value => genre.onChange(value === ALL_GENRES ? '' : value)} />
            </div>
          )}
        </div>
        <SegmentedControl size="sm" className="shadow-none" ariaLabel={zh ? '平台筛选' : 'Platforms'} items={[...platform.options]}
          value={platform.value} onValueChange={platform.onChange} />
      </div>
    </div>
  );
}

export function AppDiscovery({ language, apps, features, shelves, filtered, loadingLabel,
  onClear, empty, allTitle, resultTitle, noResults, className, onFeatureChange, view: suppliedView }: AppDiscoveryProps) {
  const localView = useDiscoveryView();
  const view = suppliedView ?? localView;
  const defer = useDiscoveryImages();
  const zh = isChinese(language);
  const all = allTitle ?? (zh ? '全部应用' : 'All apps');
  const shelf = !filtered && shelves.find(item => item.id === view.shelfId);
  const explore = !filtered && view.mode === 'explore';
  const featureIndex = Math.max(0, features.findIndex(item => item.app.id === view.featureId));
  const feature = explore ? features[featureIndex] : undefined;
  const activeId = feature?.app.id ?? null;
  useEffect(() => { onFeatureChange?.(activeId); }, [activeId, onFeatureChange]);

  const visible = shelf ? shelf.items : apps;
  const loading = Boolean(loadingLabel) && !visible.length;
  const title = filtered ? resultTitle ?? (zh ? '匹配的应用' : 'Matching apps') : shelf ? shelf.title : all;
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
          <section className="sf-discovery-results" aria-busy={loading || undefined}>
            <div className="sf-discovery-row">
              <h3>{title}{!loading && <> <span role="status">{visible.length}</span></>}</h3>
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
            ) : <p role="status" className="sf-status">{noResults ?? (zh ? '没有匹配的应用' : 'No matching apps')}</p>}
          </section>
          {loading && <span role="status" className="sf-sr">{loadingLabel}</span>}
        </>
      )}
    </div>
  );
}

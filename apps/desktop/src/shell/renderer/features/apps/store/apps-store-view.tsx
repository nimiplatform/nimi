import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import {
  AppIcon,
  CapsuleCard,
  ProductLink,
  StoreImage,
  StorefrontDetailPage,
  appName,
  artworkStyle,
  type ProductNavigation,
  type StorefrontDirectory,
} from '@nimiplatform/storefront-ui';
import {
  storefrontText,
  type StorefrontCard,
  type StorefrontFilters,
  type StorefrontHome,
} from '@nimiplatform/storefront-ui/core';
import { DesktopStageContent } from '../../../components/desktop-unified-stage-shell.js';
import type { DesktopAppsEntry } from '../apps-panel-projection.js';
import type { AppsPendingAction } from '../apps-card-actions.js';
import { resolveUnifiedAppStatus } from '../apps-unified-model.js';
import { StoreDetail, type AppsStoreViewProps } from './apps-store-detail.js';

export type UnifiedDirectoryState = {
  readonly status: 'loading' | 'loaded' | 'fallback';
  readonly home: StorefrontHome | null;
  readonly products: readonly StorefrontCard[];
  readonly api: StorefrontDirectory;
};

function UnifiedSpotlight({
  home,
  language,
  nav,
}: {
  readonly home: StorefrontHome;
  readonly language: string;
  readonly nav: ProductNavigation;
}) {
  const [selected, setSelected] = useState(0);
  const group = useId();
  const dotRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const spots = home.hero_spotlight;
  const count = spots.length;
  const index = count > 0 ? Math.min(selected, count - 1) : 0;
  const spot = spots[index];
  if (!spot) return null;

  const zh = language.toLowerCase().startsWith('zh');
  const product = spot.product;
  const heroArt = product.media.hero_banner ?? product.media.capsule_wide;
  const name = appName(product, language);
  const defaults = product.default_locale;

  const move = (dir: number, focusDot = false) => {
    const nextIdx = (index + dir + count) % count;
    setSelected(nextIdx);
    if (focusDot) dotRefs.current[nextIdx]?.focus();
  };

  return (
    <section
      className={'sf-spotlight' + (heroArt ? ' has-art' : '')}
      style={artworkStyle(product)}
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
        {product.media?.logo_mark ? (
          <span className="sf-wordmark">
            <StoreImage
              slot={product.media.logo_mark}
              language={language}
              defaultLocale={defaults}
              sizes="220px"
              contain
              priority
            />
          </span>
        ) : (
          <span className="sf-spotlight-name">
            <AppIcon product={product} language={language} />
            {name}
          </span>
        )}
        <h2>{storefrontText(spot.headline, language, defaults)}</h2>
        <p>{storefrontText(spot.subheadline, language, defaults)}</p>
        <ProductLink product={product} nav={nav} className="sf-action sf-on-dark">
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

const CARRIER_CHIP_KEYS: readonly {
  readonly id: StorefrontFilters['carrier'];
  readonly key: string;
}[] = [
  { id: undefined, key: 'Apps.unified.allFormats' },
  { id: 'hosted-web', key: 'Apps.unified.formatWeb' },
  { id: 'desktop', key: 'Apps.unified.formatDesktop' },
  { id: 'bundled', key: 'Apps.unified.formatBundled' },
];

export function AppsUnifiedCoverWall({
  directory,
  entries,
  pending,
  searchQuery,
  genreFilter,
  carrierFilter,
  readyOnly,
  hostTarget,
  onGenreChange,
  onCarrierChange,
  onClearFilters,
  onOpenProduct,
}: {
  readonly directory: UnifiedDirectoryState;
  readonly entries: readonly DesktopAppsEntry[];
  readonly pending: readonly AppsPendingAction[];
  readonly searchQuery: string;
  readonly genreFilter: string | undefined;
  readonly carrierFilter: StorefrontFilters['carrier'];
  readonly readyOnly: boolean;
  readonly hostTarget?: string | null;
  readonly onGenreChange: (genre: string | undefined) => void;
  readonly onCarrierChange: (carrier: StorefrontFilters['carrier']) => void;
  readonly onClearFilters: () => void;
  readonly onOpenProduct: (product: StorefrontCard) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const home = directory.home;
  const genreLabels = useMemo(
    () => new Map((home?.taxonomy.genres ?? []).map((genre) => [genre.id, storefrontText(genre.label, language, 'en')])),
    [home, language],
  );
  const nav: ProductNavigation = useMemo(() => ({ onOpen: onOpenProduct }), [onOpenProduct]);

  const statusByAppId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof resolveUnifiedAppStatus>>();
    const allProducts = new Map<string, StorefrontCard>();
    for (const product of directory.products) allProducts.set(product.app_id, product);
    for (const spot of home?.hero_spotlight ?? []) allProducts.set(spot.product.app_id, spot.product);
    for (const shelf of home?.shelves ?? []) {
      for (const item of shelf.items) allProducts.set(item.app_id, item);
    }
    for (const [appId, product] of allProducts) {
      map.set(
        appId,
        resolveUnifiedAppStatus({
          appId,
          product,
          allEntries: entries,
          pending,
          language,
          hostTarget,
        }),
      );
    }
    return map;
  }, [directory.products, home, entries, pending, language, hostTarget]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filtered = Boolean(normalizedQuery || genreFilter || carrierFilter || readyOnly);

  const matchingProducts = useMemo(() => directory.products.filter((product) => {
    const status = statusByAppId.get(product.app_id);
    if (readyOnly && !status?.readyToOpen) return false;
    if (genreFilter && product.primary_genre !== genreFilter && !product.secondary_genres.includes(genreFilter)) {
      return false;
    }
    if (carrierFilter) {
      if (carrierFilter === 'hosted-web' && !product.web && !product.distribution_modes.includes('hosted-web')) {
        return false;
      }
      if (carrierFilter === 'desktop' && !product.distribution_modes.includes('desktop') && Object.keys(product.pc_target_releases).length === 0) {
        return false;
      }
      if (carrierFilter === 'bundled' && !product.distribution_modes.includes('bundled')) {
        return false;
      }
    }
    if (normalizedQuery) {
      const haystacks = [
        product.app_id,
        product.slug,
        product.display_name,
        ...Object.values(product.names),
        ...Object.values(product.taglines),
        ...Object.values(product.summaries),
        ...product.tag_ids,
      ];
      if (!haystacks.some((item) => item.toLowerCase().includes(normalizedQuery))) return false;
    }
    return true;
  }), [directory.products, statusByAppId, readyOnly, genreFilter, carrierFilter, normalizedQuery]);

  const activeGenreIds = useMemo(() => {
    const ids = new Set<string>();
    for (const product of directory.products) {
      ids.add(product.primary_genre);
      for (const sec of product.secondary_genres) ids.add(sec);
    }
    return ids;
  }, [directory.products]);

  const visibleGenres = useMemo(
    () => (home?.taxonomy.genres ?? []).filter((genre) => genre.id === genreFilter || activeGenreIds.has(genre.id)),
    [home, genreFilter, activeGenreIds],
  );

  const renderTile = (product: StorefrontCard, portrait = false) => {
    const status = statusByAppId.get(product.app_id);
    return (
      <CapsuleCard
        key={product.app_id}
        product={product}
        language={language}
        nav={nav}
        genre={genreLabels.get(product.primary_genre)}
        portrait={portrait}
        statusBadges={status?.cardBadges}
        muted={status?.cardMuted}
      />
    );
  };

  return (
    <div
      data-testid="apps-store-root"
      className="sf sf-catalog"
      data-nimi-density="regular"
    >
      <div className="sf-filter-bar">
        {visibleGenres.length > 0 && (
          <div className="sf-genres" role="group" aria-label={t('Apps.unified.genreFilterLabel')}>
            <button
              type="button"
              aria-pressed={!genreFilter}
              onClick={() => onGenreChange(undefined)}
            >
              {t('Apps.unified.allGenres')}
            </button>
            {visibleGenres.map((genre) => (
              <button
                key={genre.id}
                type="button"
                aria-pressed={genreFilter === genre.id}
                onClick={() => onGenreChange(genreFilter === genre.id ? undefined : genre.id)}
              >
                {genreLabels.get(genre.id)}
              </button>
            ))}
          </div>
        )}
        <div className="sf-carriers" role="group" aria-label={t('Apps.unified.allFormats')}>
          {CARRIER_CHIP_KEYS.map((option) => (
            <button
              key={option.id ?? 'all'}
              type="button"
              aria-pressed={carrierFilter === option.id}
              onClick={() => onCarrierChange(carrierFilter === option.id ? undefined : option.id)}
            >
              {t(option.key)}
            </button>
          ))}
        </div>
      </div>

      {!filtered && home && (
        <>
          <UnifiedSpotlight home={home} language={language} nav={nav} />
          {home.shelves.map((shelf) => (
            <section key={shelf.id} className="sf-shelf">
              <div className="sf-section-head">
                <div>
                  <h2>{storefrontText(shelf.title, language, 'en')}</h2>
                  {shelf.subtitle && <p>{storefrontText(shelf.subtitle, language, 'en')}</p>}
                </div>
              </div>
              <div
                className={shelf.layout === 'grid' ? 'sf-grid' : shelf.layout === 'hero-pair' ? 'sf-pair' : 'sf-row'}
                data-layout={shelf.layout}
              >
                {shelf.items.map((product) => renderTile(product, shelf.layout === 'portrait-row'))}
              </div>
            </section>
          ))}
        </>
      )}

      <section className="sf-all" data-testid="apps-unified-cover-wall">
        <div className="sf-section-head">
          <h2>{filtered ? t('Apps.unified.matchingAppsTitle') : t('Apps.unified.exploreWallTitle')}</h2>
          {filtered && (
            <button type="button" className="sf-inline" onClick={onClearFilters}>
              {t('Apps.storefront.filter.clearFilters')}
            </button>
          )}
        </div>
        {matchingProducts.length > 0 ? (
          <div className="sf-grid">{matchingProducts.map((product) => renderTile(product))}</div>
        ) : (
          <p className="sf-status" role="status">{t('Apps.unified.emptyMatch')}</p>
        )}
      </section>
    </div>
  );
}

export function AppsUnifiedPublicDetail(
  props: AppsStoreViewProps & {
    readonly api: StorefrontDirectory;
    readonly slug: string;
    readonly onBack: () => void;
  },
) {
  const { i18n } = useTranslation();
  const language = i18n.language;
  return (
    <DesktopStageContent data-testid="apps-store-detail-root" className="h-full">
      <div data-nimi-density="regular">
        <StorefrontDetailPage
          api={props.api}
          slug={props.slug}
          language={language}
          onBack={props.onBack}
          render={(product) => (
            <StoreDetail
              key={product.app_id}
              p={product}
              language={language}
              onBack={props.onBack}
              destination={props.destination}
              navigation={props.navigation}
              entries={props.entries}
              pending={props.pending}
              act={props.act}
              refresh={props.refresh}
              actionFeedback={props.actionFeedback}
              hostTarget={props.hostTarget}
              onOpenExternal={props.onOpenExternal}
              onOpenBundledZhiyu={props.onOpenBundledZhiyu}
            />
          )}
        />
      </div>
    </DesktopStageContent>
  );
}

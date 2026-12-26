import { ChevronRight, Layers } from 'lucide-react';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import {
  AppDiscovery,
  AppDiscoveryFilters,
  AppIcon,
  StorefrontDetailPage,
  useStorefrontPreviews,
  type DiscoveryApp,
  type DiscoveryView,
  type StorefrontDirectory,
} from '@nimiplatform/storefront-ui';
import {
  storefrontText,
  type StorefrontCard,
  type StorefrontFilters,
  type StorefrontHome,
} from '@nimiplatform/storefront-ui/core';
import { DesktopStageContent } from '../../../components/desktop-unified-stage-shell.js';
import { appRunVisualState } from '../apps-card-fields.js';
import { AppArtworkIcon } from '../apps-card-visuals.js';
import { resolveEntryLocalizedName } from '../apps-storefront.js';
import { discoveryCardStatus } from '../apps-unified-model.js';
import type { UnifiedAppResults } from './apps-unified-results.js';
import { StoreDetail, type AppsStoreViewProps } from './apps-store-detail.js';

export type UnifiedDirectoryState = {
  readonly status: 'loading' | 'loaded' | 'unavailable';
  readonly refreshFailed?: boolean;
  readonly home: StorefrontHome | null;
  readonly products: readonly StorefrontCard[];
  readonly api: StorefrontDirectory;
  readonly recentAt?: number;
  readonly unavailable?: ReadonlySet<string>;
  readonly webUnavailable?: ReadonlySet<string>;
  readonly targets?: ReadonlyMap<string, import('@nimiplatform/sdk/runtime/wire-types').ApprovedAppCatalogTarget>;
  readonly more?: { loading: boolean; failed: boolean; load: () => void };
  readonly hostTarget?: string | null;
};

const CARRIER_CHIP_KEYS: readonly {
  readonly id: StorefrontFilters['carrier'];
  readonly key: string;
}[] = [
  { id: undefined, key: 'Apps.unified.allFormats' },
  { id: 'hosted-web', key: 'Apps.unified.formatWeb' },
  { id: 'desktop', key: 'Apps.unified.formatDesktop' },
];

type LocalResultsProps = {
  results: UnifiedAppResults;
  onOpenLocalEntry: (key: string) => void;
  onClearFilters: () => void;
};

function LocalResults({ results, onOpenLocalEntry, onClearFilters }: LocalResultsProps) {
  const { t, i18n } = useTranslation();
  const onlyLocal = results.localOnly;
  const rows = results.unifiedRows.flatMap(({ appId, status, iconUrl }) => {
    if (status.slug || !status.verifiedEntry) return [];
    const entryKey = status.verifiedEntry.identity.entryKey;
    return [{
      key: entryKey,
      appId,
      name: status.displayName,
      iconUrl,
      description: status.cardBadges.map(badge => badge.label).join(' · '),
      open: () => onOpenLocalEntry(entryKey),
    }];
  });
  for (const entry of [...results.localDevEntries, ...results.privateImportedEntries]) {
    const { identity, localDevelopment } = entry;
    const visual = appRunVisualState(entry.run?.state ?? null);
    rows.push({
      key: identity.entryKey,
      appId: identity.appId,
      name: resolveEntryLocalizedName(entry, i18n.language) || identity.displayName,
      iconUrl: entry.iconUrl,
      description: [
        t(localDevelopment ? 'Apps.unified.localDevSection' : 'Apps.unified.privateImportedSection'),
        results.projectSelector(entry),
        visual !== 'stopped' && t('Apps.runState.' + visual),
      ].filter(Boolean).join(' · '),
      open: () => onOpenLocalEntry(identity.entryKey),
    });
  }
  if (!onlyLocal && !rows.length) return null;
  return (
    <section data-testid="apps-local-results" className="mb-4 min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="desktop-module-section-title">
          {t('Apps.unified.matchingLocalTitle')} <span role="status" className="text-sm font-normal text-[var(--nimi-text-muted)]">{rows.length}</span>
        </h2>
        {onlyLocal && (
          <Button tone="ghost" size="sm" onClick={onClearFilters}>{t('Apps.storefront.filter.clearFilters')}</Button>
        )}
      </div>
      {rows.length ? (
        <div className="grid min-w-0 gap-1 @min-[720px]:grid-cols-2 @min-[720px]:gap-x-4">
          {rows.map(row => (
            <button key={row.key} type="button" data-view-key={'local:' + row.key} onClick={row.open}
              className="flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none hover:bg-[var(--nimi-surface-active)] focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]">
              <AppArtworkIcon appId={row.appId} displayName={row.name} iconUrl={row.iconUrl} size="md" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{row.name}</span>
                <span className="block truncate text-xs text-[var(--nimi-text-secondary)]">{row.description}</span>
              </span>
              <ChevronRight size={16} className="shrink-0 text-[var(--nimi-text-muted)]" aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : <p role="status" className="py-6 text-sm text-[var(--nimi-text-secondary)]">{t('Apps.unified.noLocalMatches')}</p>}
    </section>
  );
}

export function AppsStoreFilters({
  directory,
  genreFilter,
  carrierFilter,
  onGenreChange,
  onCarrierChange,
}: {
  readonly directory: UnifiedDirectoryState;
  readonly genreFilter: string | undefined;
  readonly carrierFilter: StorefrontFilters['carrier'];
  readonly onGenreChange: (genre: string | undefined) => void;
  readonly onCarrierChange: (carrier: StorefrontFilters['carrier']) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const home = directory.home;
  const visibleGenres = home?.taxonomy.genres ?? [];

  return (
    <AppDiscoveryFilters
      language={language}
      heading={t('Apps.unified.discoverTitle')}
      genre={visibleGenres.length ? {
        value: genreFilter ?? '',
        options: [
          { value: '', label: t('Apps.unified.allGenres') },
          ...visibleGenres.map((genre) => ({ value: genre.id, label: storefrontText(genre.label, language, 'en') })),
        ],
        onChange: (value) => onGenreChange(value || undefined),
      } : undefined}
      platform={{
        value: carrierFilter ?? 'all',
        options: CARRIER_CHIP_KEYS.map(({ id, key }) => ({ value: id ?? 'all', label: t(key) })),
        onChange: (value) => onCarrierChange(CARRIER_CHIP_KEYS.find(({ id }) => id === value)?.id),
      }}
    />
  );
}

export function AppsUnifiedCoverWall({
  view,
  onViewMyApps,
  directory,
  results,
  onOpenLocalEntry,
  onClearFilters,
  onOpenProduct,
}: LocalResultsProps & {
  readonly view: DiscoveryView;
  readonly onViewMyApps: () => void;
  readonly directory: UnifiedDirectoryState;
  readonly onOpenProduct: (product: StorefrontCard) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const home = directory.home;
  const previewFor = useStorefrontPreviews(directory.api, language);
  const { filtered, matchingProducts } = results;

  function discoveryApp(product: StorefrontCard): DiscoveryApp {
    const status = results.resolve(product.app_id, product);
    return {
      id: product.app_id,
      name: status.displayName,
      summary: storefrontText(product.taglines, language, product.default_locale)
        || storefrontText(product.summaries, language, product.default_locale),
      cover: product.media.capsule_wide,
      ...previewFor(product),
      accent: product.accent_color,
      defaultLocale: product.default_locale,
      icon: <AppIcon product={product} language={language} />,
      status: discoveryCardStatus(status, results.carrierFilter, language),
      muted: status.cardMuted,
      actionLabel: t('Apps.unified.viewApp'),
      onOpen: () => onOpenProduct(product),
    };
  }

  const features = (home?.hero_spotlight ?? []).flatMap((spot) => {
    const product = spot.product;
    if (!results.visibleProduct(product)) return [];
    const app = discoveryApp(product);
    const description = [
      storefrontText(spot.headline, language, app.defaultLocale),
      storefrontText(spot.subheadline, language, app.defaultLocale),
    ].filter((text) => text && text !== app.name).join(' ');
    return [{ app, description: description || storefrontText(product.summaries, language, app.defaultLocale) || app.summary }];
  });
  const shelves = (home?.shelves ?? []).map((shelf) => ({
    id: shelf.id,
    title: storefrontText(shelf.title, language, 'en'),
    subtitle: storefrontText(shelf.subtitle, language, 'en'),
    items: shelf.items.filter(results.visibleProduct).map(discoveryApp),
  })).filter(shelf => shelf.items.length > 0);

  return (
    <div data-testid="apps-store-root">
      <div data-testid="apps-unified-cover-wall">
        {filtered && (results.showLocal || results.localOnly) && (
          <LocalResults results={results} onOpenLocalEntry={onOpenLocalEntry} onClearFilters={onClearFilters} />
        )}
        {(!filtered || !results.localOnly) && <AppDiscovery
          view={results.localOnly ? undefined : view}
          loadingLabel={directory.status === 'loading' ? t('Apps.catalog.loading') : undefined}
          language={language}
          allTitle={t('Apps.unified.exploreWallTitle')}
          resultTitle={results.shelf ? storefrontText(results.shelf.title, language, 'en') : t('Apps.unified.matchingPublicTitle')}
          noResults={t('Apps.unified.noPublicMatches')}
          apps={matchingProducts.map(discoveryApp)}
          features={features}
          shelves={shelves}
          filtered={filtered}
          onClear={onClearFilters}
          empty={(
            <section data-testid="apps-public-empty"
              className="flex min-h-[292px] flex-col items-center justify-center gap-4 rounded-2xl bg-[var(--nimi-surface-panel)] px-6 py-12 text-center">
              <Layers size={32} className="text-[var(--nimi-text-muted)]" aria-hidden="true" />
              <h2 className="desktop-module-section-title">{t('Apps.unified.emptyDirectory')}</h2>
              <p className="text-sm text-[var(--nimi-text-secondary)]">{t('Apps.unified.emptyDirectoryHint')}</p>
              <Button size="md" tone="secondary" onClick={onViewMyApps}>{t('Apps.unified.viewMyApps')}</Button>
            </section>
          )}
        />}
        {directory.more && !results.shelf && !results.localOnly && (
          <div className="mt-4 flex flex-col items-center gap-2" aria-busy={directory.more.loading}>
            {directory.more.failed && <InlineAlert tone="warning">{t('Apps.unified.moreFailed')}</InlineAlert>}
            <Button tone="secondary" size="sm" loading={directory.more.loading} onClick={directory.more.load}>
              {t(directory.more.failed ? 'Common.retry' : 'Common.loadMore')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function AppsUnifiedPublicDetail(
  props: AppsStoreViewProps & {
    readonly api: StorefrontDirectory;
    readonly slug: string;
    readonly card?: StorefrontCard;
    readonly installed: boolean;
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
          preview={{
            card: props.card,
            section: props.destination.appSection === 'specs' ? 'specs' : 'overview',
            collapsedGallery: props.installed,
          }}
          language={language}
          onBack={props.onBack}
          render={(product) => (
            <StoreDetail
              key={product.app_id}
              p={product}
              targets={props.targets}
              language={language}
              onBack={props.onBack}
              destination={props.destination}
              navigation={props.navigation}
              entries={props.entries}
              pending={props.pending}
              act={props.act}
              actionFeedback={props.actionFeedback}
              hostTarget={props.hostTarget}
              onOpenExternal={props.onOpenExternal}
            />
          )}
        />
      </div>
    </DesktopStageContent>
  );
}

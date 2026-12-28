import { useState } from 'react';
import { ChevronRight, Layers } from 'lucide-react';
import { Button } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import {
  AppDiscovery,
  AppDiscoveryFilters,
  StorefrontDetailPage,
  useStorefrontDiscovery,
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
  readonly webExpired?: boolean;
  readonly revisionMismatch?: boolean;
  readonly targets?: ReadonlyMap<string, import('@nimiplatform/sdk/runtime/wire-types').ApprovedAppCatalogTarget>;
  readonly more?: { loading: boolean; failed: boolean; load: () => void };
  readonly hostTarget?: string | null;
};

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
  const { i18n } = useTranslation();
  return (
    <AppDiscoveryFilters
      language={i18n.language}
      taxonomy={directory.home?.taxonomy}
      hasBundled={directory.home?.has_bundled_apps}
      taxonomyLoading={!directory.home && directory.status === 'loading'}
      filters={{ genre: genreFilter, carrier: carrierFilter }}
      onFilters={next => {
        if (next.genre !== genreFilter) onGenreChange(next.genre);
        else onCarrierChange(next.carrier);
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
  const { filtered } = results;
  const discovery = useStorefrontDiscovery({
    api: directory.api,
    language,
    home: directory.home,
    products: results.matchingProducts,
    visibleProduct: results.visibleProduct,
    entryFor: product => {
      const status = results.resolve(product.app_id, product);
      return {
        status: discoveryCardStatus(status, results.carrierFilter, language),
        muted: status.cardMuted,
        onOpen: () => onOpenProduct(product),
      };
    },
  });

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
          resultTitle={results.shelf ? storefrontText(results.shelf.title, language, 'en') : undefined}
          {...discovery}
          more={results.shelf || results.localOnly ? undefined : directory.more}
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
  const [attempt, setAttempt] = useState(0);
  return (
    <DesktopStageContent data-testid="apps-store-detail-root" className="h-full">
      <div data-nimi-density="regular">
        <StorefrontDetailPage
          key={attempt}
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
              onRefresh={() => setAttempt(n => n + 1)}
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

import { formatBytes } from '../../components/download-format.js';
import { toDesktopUserFacingError } from '../../ui/feedback/user-facing-error.js';
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Button,
  InlineAlert,
  LoadingSkeleton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchField,
  ScrollShell,
  SelectField,
  StatusBadge,
  Tooltip,
} from '@nimiplatform/kit/ui';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import {
  Boxes,
  Filter,
  Image as ImageIcon,
  MessageSquare,
  Mic,
  Music,
  Play,
  type LucideIcon,
} from 'lucide-react';
import type {
  NimiRuntimeFeaturedModelAssets,
  NimiRuntimeLocalInstallPlanDescriptor,
  NimiRuntimeModelAssetCatalogSearchResult,
  NimiRuntimeModelAssetMarketCandidate,
  NimiRuntimeRecommendationApplicability,
} from '@nimiplatform/sdk/runtime';
import { isNimiError } from '@nimiplatform/sdk/types';

import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { ModelAboutCard } from './runtime-config-model-card';

import { useRuntimeConfigLocalEnvironmentClient } from './runtime-config-local-environment-sdk-service';
import {
  MarketDetailColumns,
  MarketMeta,
  ModelIdentityHeader,
  ModelMakerLogo,
  ModelSpecsCard,
  ModelStatsCard,
  ModelTagRow,
} from './runtime-config-model-market-detail';
import type { ModelSpecEntry } from './runtime-config-model-market-detail';
import {
  buildNimiCollection,
  communityFeedCategories,
  initialModelLibraryCategory,
  mergeCommunityFeeds,
  MODEL_LIBRARY_CATEGORIES,
  nimiCollectionForCategory,
  onDeviceContentIds,
  type ModelLibraryCategory,
  type NimiCollectionItem,
} from './runtime-config-model-library-collection';
import {
  MarketSectionHeader,
  NimiCollectionDetail,
  NimiCollectionList,
  NimiCollectionSection,
} from './runtime-config-model-library-collection-view';
import type {
  RuntimeConfigModelMarketContext,
  RuntimeConfigModelMarketSlotContext,
  RuntimeConfigPanelControllerModel,
} from './runtime-config-panel-types';
import { useRuntimeAssetCatalog, useRuntimeInstalledAssets } from './use-runtime-model-library';

// The market toolbar keeps search, the filter popover, and the sort select on
// one row; the sort trigger shares field tokens with the adjacent search field.
const MARKET_FILTER_TRIGGER_CLASS = 'min-h-9 gap-1.5 rounded-lg border-[var(--nimi-field-border)] bg-[var(--nimi-field-bg)] px-2.5 text-xs font-medium text-[var(--nimi-text-secondary)] shadow-none';

// Category chips carry a small glyph per kind; "All" stays text-only.
const CATEGORY_ICONS: Readonly<Record<ModelLibraryCategory, LucideIcon | null>> = {
  all: null,
  chat: MessageSquare,
  image: ImageIcon,
  video: Play,
  voice: Mic,
  music: Music,
  other: Boxes,
};

export function filterModelMarketRows<T extends { title: string; author?: string; license?: string; downloads?: number; totalSizeBytes?: number }>(
  rows: readonly T[], author: string, license: string, sort: string,
): T[] {
  const filtered = rows.filter((row) => (author === 'all' || `author:${row.author}` === author)
    && (license === 'all' || `license:${row.license}` === license));
  if (sort === 'default') return filtered;
  return filtered.sort((a, b) => {
    if (sort === 'downloads') return (b.downloads ?? 0) - (a.downloads ?? 0) || a.title.localeCompare(b.title);
    if (sort === 'size') return (a.totalSizeBytes ?? Infinity) - (b.totalSizeBytes ?? Infinity) || a.title.localeCompare(b.title);
    return a.title.localeCompare(b.title);
  });
}

/**
 * Discovery opens on the collection preview above every community pick;
 * "View all" and the companion files entry open a full collection list.
 */
type DiscoveryView = 'previews' | 'nimi' | 'parts';

type RecommendPageProps = {
  readonly model: RuntimeConfigPanelControllerModel;
  readonly context: RuntimeConfigModelMarketContext | null;
  /** Refreshes the downloaded files after a Nimi collection install completes. */
  readonly onModelInstalled: () => Promise<void>;
  readonly onReturnToLoadout: () => void;
  /** Opens the Model Library downloaded tab (installed inventory). */
  readonly onOpenDownloaded: () => void;
};

export function RecommendPage(props: RecommendPageProps) {
  const { t } = useTranslation();
  const client = useRuntimeConfigLocalEnvironmentClient();
  const sdk = useDesktopRendererSdk();
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<ModelLibraryCategory>(() => initialModelLibraryCategory(props.context?.capabilityContract));
  const [query, setQuery] = useState('');
  const [author, setAuthor] = useState('all');
  const [license, setLicense] = useState('all');
  const [sort, setSort] = useState('default');
  const [selectedSearchResult, setSelectedSearchResult] = useState<NimiRuntimeModelAssetCatalogSearchResult | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<NimiRuntimeModelAssetMarketCandidate | null>(null);
  const [view, setView] = useState<DiscoveryView>('previews');
  // Collection details opened from one another; back returns to the previous one.
  const [openedItems, setOpenedItems] = useState<readonly NimiCollectionItem[]>([]);
  const normalizedQuery = query.trim();
  const scopedCapability = props.context?.kind === 'browse' && category === initialModelLibraryCategory(props.context.capabilityContract)
    ? props.context.capabilityContract : undefined;
  const feedCategories = communityFeedCategories(category, scopedCapability);
  // Runtime search narrows only by the community feed categories.
  const searchCategory = category !== 'all' ? feedCategories[0] : undefined;

  // A full list stays open across categories; details and filters belong to the category they came from.
  useEffect(() => {
    setSelectedSearchResult(null);
    setSelectedCandidate(null);
    setOpenedItems([]);
    setAuthor('all');
    setLicense('all');
  }, [category]);

  const [refreshingFeed, setRefreshingFeed] = useState(false);
  const featuredQuery = useQuery({
    queryKey: ['model-market', 'featured', category],
    queryFn: async () => mergeCommunityFeeds(await Promise.all(
      feedCategories.map((value) => client.listFeaturedModelAssets({ category: value, pageSize: 80 })),
    )),
    enabled: feedCategories.length > 0,
    refetchOnWindowFocus: false,
  });
  const featuredRefreshInProgress = Boolean(featuredQuery.data?.source.refreshInProgress);
  const featuredGeneration = featuredQuery.data?.source.generation ?? '';
  const feedCategoryKey = feedCategories.join(',');
  useEffect(() => {
    if (!featuredRefreshInProgress || feedCategories.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const updated = mergeCommunityFeeds(await Promise.all(
          feedCategories.map((value) => client.listFeaturedModelAssets({ category: value, pageSize: 80, awaitRefresh: true })),
        ));
        if (cancelled) return;
        queryClient.setQueryData(['model-market', 'featured', category], updated);
        void queryClient.invalidateQueries({
          queryKey: ['model-market', 'featured'],
          predicate: (cached) => cached.queryKey[2] !== category,
          refetchType: 'none',
        });
      } catch {
        if (cancelled) return;
        // Keep the validated local snapshot visible and clear refresh state if waiting is interrupted.
        queryClient.setQueryData<NimiRuntimeFeaturedModelAssets | undefined>(
          ['model-market', 'featured', category],
          (previous) => (previous?.source.refreshInProgress
            ? { ...previous, source: { ...previous.source, refreshInProgress: false } }
            : previous),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [category, client, feedCategoryKey, featuredGeneration, featuredRefreshInProgress, queryClient]);

  const refreshFeaturedFeed = async () => {
    const [firstCategory, ...restCategories] = feedCategories;
    if (!firstCategory || refreshingFeed) return;
    setRefreshingFeed(true);
    try {
      const first = await client.listFeaturedModelAssets({ category: firstCategory, pageSize: 80, forceRefresh: true });
      const rest = await Promise.all(
        restCategories.map((value) => client.listFeaturedModelAssets({ category: value, pageSize: 80, awaitRefresh: true })),
      );
      queryClient.setQueryData(['model-market', 'featured', category], mergeCommunityFeeds([first, ...rest]));
      void queryClient.invalidateQueries({
        queryKey: ['model-market', 'featured'],
        predicate: (cached) => cached.queryKey[2] !== category,
        refetchType: 'none',
      });
    } catch {
      // Keep the validated local snapshot or current error state visible on transport failure.
    } finally {
      setRefreshingFeed(false);
    }
  };
  const searchQuery = useQuery({
    queryKey: ['model-market', 'search', category, normalizedQuery],
    queryFn: () => client.searchCatalog({ query: normalizedQuery, category: searchCategory, pageSize: 50 }),
    enabled: normalizedQuery.length > 0,
    refetchOnWindowFocus: false,
  });
  // The catalog and recipes make up the collection. The installed files only
  // add the on-device mark, so a failed inventory read never hides browsing.
  const catalogQuery = useRuntimeAssetCatalog();
  const recipesQuery = useQuery({
    queryKey: ['model-market', 'collection-recipes'],
    queryFn: () => sdk.machineProduct().local.loadouts.listRecipes(),
    refetchOnWindowFocus: false,
  });
  const assetsQuery = useRuntimeInstalledAssets();
  const collection = useMemo(
    () => buildNimiCollection({ catalog: catalogQuery.data ?? [], recipes: recipesQuery.data ?? [] }),
    [catalogQuery.data, recipesQuery.data],
  );
  const categoryCollection = useMemo(() => nimiCollectionForCategory(collection, category, scopedCapability), [collection, category, scopedCapability]);
  const collectionItems = useMemo(
    () => new Map([...collection.models, ...collection.parts].map((item) => [item.key, item])),
    [collection],
  );
  const onDevice = useMemo(() => onDeviceContentIds(assetsQuery.data ?? []), [assetsQuery.data]);
  const collectionLoading = catalogQuery.isPending || recipesQuery.isPending;
  const collectionFailed = catalogQuery.isError || recipesQuery.isError;
  const openCollectionItem = (item: NimiCollectionItem) => setOpenedItems((items) => [...items, item]);

  const installFromCollection = async (templateId: string) => {
    const plan = await client.resolveInstallPlan({ source: 'verified', templateId });
    if (!plan.installAvailable) throw new Error(plan.warnings.join(' · ') || plan.reasonCode);
    const result = await props.model.installResolvedModelPlan(plan);
    if (result.status === 'failed') throw result.error;
    if (result.status === 'completed') {
      await Promise.all([
        props.onModelInstalled(),
        queryClient.invalidateQueries({ queryKey: ['model-market'] }),
      ]);
    }
  };

  if (props.context?.kind === 'slot') {
    return (
      <ContextualMarketDetail
        context={props.context}
        model={props.model}
        onBack={props.onReturnToLoadout}
        onOpenDownloaded={props.onOpenDownloaded}
      />
    );
  }
  const openedItem = openedItems.at(-1);
  if (openedItem) {
    return (
      <NimiCollectionDetail
        key={openedItem.key}
        item={openedItem}
        onDevice={onDevice}
        runtimeWritesDisabled={props.model.runtimeWritesDisabled}
        resolveItem={(key) => collectionItems.get(key)}
        onBack={() => setOpenedItems((items) => items.slice(0, -1))}
        onOpenItem={openCollectionItem}
        onInstall={installFromCollection}
      />
    );
  }
  if (selectedCandidate) {
    return (
      <MarketCandidateDetail
        candidate={selectedCandidate}
        model={props.model}
        onBack={() => setSelectedCandidate(null)}
        onOpenDownloaded={props.onOpenDownloaded}
      />
    );
  }
  if (selectedSearchResult) {
    return (
      <CatalogSearchDetail
        result={selectedSearchResult}
        onBack={() => setSelectedSearchResult(null)}
        onSelectCandidate={setSelectedCandidate}
      />
    );
  }

  const featured = feedCategories.length > 0 ? featuredQuery.data : undefined;
  const showSearch = normalizedQuery.length > 0;
  const rawRows = showSearch ? searchQuery.data?.items ?? [] : featured?.items ?? [];
  const huggingFaceUnavailable = showSearch && Boolean(searchQuery.data?.huggingFaceUnavailable);
  const rows = filterModelMarketRows<NimiRuntimeModelAssetCatalogSearchResult | NimiRuntimeModelAssetMarketCandidate>(rawRows, author, license, sort);
  const authors = [...new Set(rawRows.map((row) => row.author).filter((value): value is string => Boolean(value)))].sort();
  const licenses = [...new Set(rawRows.map((row) => row.license).filter((value): value is string => Boolean(value)))].sort();
  const showStaleSnapshot = !showSearch && featured?.source.availability === 'available' && featured.source.freshness === 'stale';
  const candidateSourceCount = showSearch
    ? 0
    : new Set((rows as readonly NimiRuntimeModelAssetMarketCandidate[]).map((candidate) => candidate.sourceLabel)).size;
  const filtersActive = author !== 'all' || license !== 'all';
  // Filter and sort act on community and search rows only, so a collection list leaves them out.
  const rowControls = showSearch || view === 'previews';
  const totalCount = showSearch ? rows.length : categoryCollection.models.length + rows.length;

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchField
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onClear={() => setQuery('')}
            clearLabel={t('Common.clear')}
            placeholder={t('runtimeConfig.recommend.searchPlaceholder', { defaultValue: 'Search models' })}
            className="min-h-9 min-w-56 flex-1"
          />
          {rowControls ? (
            <>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    size="sm"
                    tone="secondary"
                    active={filtersActive}
                    className="min-h-9"
                    leadingIcon={<Filter className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    {t('runtimeConfig.recommend.filterButton', { defaultValue: 'Filter' })}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64">
                  <div className="space-y-3">
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-[var(--nimi-text-secondary)]">{t('runtimeConfig.recommend.filterAuthor')}</span>
                      <SelectField aria-label={t('runtimeConfig.recommend.filterAuthor')} value={author} onValueChange={setAuthor}
                        className="w-full"
                        options={[{ value: 'all', label: t('runtimeConfig.recommend.allAuthors') }, ...authors.map((value) => ({ value: `author:${value}`, label: value }))]} />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-[var(--nimi-text-secondary)]">{t('runtimeConfig.recommend.filterLicense')}</span>
                      <SelectField aria-label={t('runtimeConfig.recommend.filterLicense')} value={license} onValueChange={setLicense}
                        className="w-full"
                        options={[{ value: 'all', label: t('runtimeConfig.recommend.allLicenses') }, ...licenses.map((value) => ({ value: `license:${value}`, label: value }))]} />
                    </label>
                  </div>
                </PopoverContent>
              </Popover>
              <SelectField aria-label={t('runtimeConfig.recommend.sortResults')} value={sort} onValueChange={setSort}
                className="w-auto min-w-36" selectClassName={MARKET_FILTER_TRIGGER_CLASS}
                options={['default', 'title', 'downloads', ...(rawRows.some((row) => 'totalSizeBytes' in row && row.totalSizeBytes) ? ['size'] : [])].map((value) => ({ value, label: t(`runtimeConfig.recommend.resultSort.${value}`) }))} />
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {MODEL_LIBRARY_CATEGORIES.map((value) => {
            const Icon = CATEGORY_ICONS[value];
            const selected = category === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={selected}
                onClick={() => setCategory(value)}
                className={`inline-flex min-h-8 items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] active:scale-[var(--nimi-motion-pressed-scale)] ${selected
                  ? 'bg-[var(--nimi-action-primary-bg)] text-[var(--nimi-action-primary-text)] shadow-[var(--nimi-elevation-base)]'
                  : 'text-[var(--nimi-text-secondary)] hover:bg-[var(--nimi-action-ghost-hover)] hover:text-[var(--nimi-text-primary)]'}`}
              >
                {Icon ? <Icon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                {t(`runtimeConfig.recommend.category.${value}`, { defaultValue: value[0]!.toUpperCase() + value.slice(1) })}
              </button>
            );
          })}
          {(showSearch || view === 'previews') && totalCount > 0 ? (
            <span className="ml-auto text-xs text-[var(--nimi-text-muted)]">
              {t('runtimeConfig.recommend.totalCount', { count: totalCount, defaultValue: '{{count}} models' })}
            </span>
          ) : null}
        </div>
      </div>

      {showSearch ? (
        <div className="space-y-4">
          {huggingFaceUnavailable || searchQuery.isError ? (
            <InlineAlert tone={searchQuery.isError ? 'danger' : 'warning'}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{searchQuery.isError
                  ? t('runtimeConfig.recommend.searchFailed', { defaultValue: 'Catalog search failed.' })
                  : t('runtimeConfig.recommend.hfSearchUnavailable', {
                    defaultValue: 'Hugging Face is unavailable. Search is limited to the local catalog.',
                  })}</span>
                <Button size="sm" tone="secondary" disabled={searchQuery.isFetching} onClick={() => { void searchQuery.refetch(); }}>
                  {t('Common.retry', { defaultValue: 'Retry' })}
                </Button>
              </div>
            </InlineAlert>
          ) : null}
          {searchQuery.isPending ? (
            <ModelMarketLoadingState />
          ) : rows.length === 0 ? (
            searchQuery.isError || huggingFaceUnavailable ? null : (
              <DesktopRecessedWell padding="md" className="border-dashed text-sm text-[var(--nimi-text-muted)]">
                {t('runtimeConfig.recommend.noSearchResults', { defaultValue: 'No catalog models matched this query.' })}
              </DesktopRecessedWell>
            )
          ) : (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {(rows as readonly NimiRuntimeModelAssetCatalogSearchResult[]).map((row) => (
                <SearchResultCard key={row.modelLocator} result={row} onOpen={() => setSelectedSearchResult(row)} />
              ))}
            </div>
          )}
        </div>
      ) : view === 'nimi' || view === 'parts' ? (
        <NimiCollectionList
          kind={view === 'nimi' ? 'models' : 'parts'}
          items={view === 'nimi' ? categoryCollection.models : categoryCollection.parts}
          category={category}
          loading={collectionLoading}
          failed={collectionFailed}
          onOpen={openCollectionItem}
          onBack={() => setView('previews')}
        />
      ) : (
        <>
          <NimiCollectionSection
            collection={categoryCollection}
            category={category}
            loading={collectionLoading}
            failed={collectionFailed}
            onOpen={openCollectionItem}
            onViewAll={() => setView('nimi')}
            onViewParts={() => setView('parts')}
          />
          <CommunitySection
            inCategory={feedCategories.length > 0}
            capabilityScoped={scopedCapability !== undefined && communityFeedCategories(category).length > 0}
            featured={featured}
            pending={featuredQuery.isPending}
            failed={featuredQuery.isError}
            refreshing={refreshingFeed || featuredRefreshInProgress}
            rows={rows as readonly NimiRuntimeModelAssetMarketCandidate[]}
            showSource={candidateSourceCount > 1}
            staleSnapshot={showStaleSnapshot}
            onRefresh={() => { void refreshFeaturedFeed(); }}
            onOpen={setSelectedCandidate}
          />
        </>
      )}
    </div>
  );
}

function ModelMarketLoadingState() {
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <div className="flex items-center gap-3 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-4 py-3 shadow-none">
        <span
          className="inline-block h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none rounded-full border-2 border-[var(--nimi-border-strong)] border-t-transparent"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="text-sm font-medium text-[var(--nimi-text-primary)]">
            {t('runtimeConfig.recommend.loadingTitle', { defaultValue: 'Fetching the latest model market data…' })}
          </p>
          <p className="mt-0.5 text-xs text-[var(--nimi-text-muted)]">
            {t('runtimeConfig.recommend.loadingDescription', { defaultValue: 'Syncing catalog recommendations and installable variants. This usually takes a few seconds.' })}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2" aria-hidden="true">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4 shadow-none"
          >
            <LoadingSkeleton lines={3} className="animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Community picks, every card laid out below the collection preview. */
function CommunitySection(props: {
  /** The community feeds serve the selected category. */
  readonly inCategory: boolean;
  readonly capabilityScoped: boolean;
  readonly featured: NimiRuntimeFeaturedModelAssets | undefined;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly refreshing: boolean;
  /** Candidates after the filter and sort. */
  readonly rows: readonly NimiRuntimeModelAssetMarketCandidate[];
  readonly showSource: boolean;
  readonly staleSnapshot: boolean;
  readonly onRefresh: () => void;
  readonly onOpen: (candidate: NimiRuntimeModelAssetMarketCandidate) => void;
}) {
  const { t } = useTranslation();
  if (!props.inCategory) {
    return <p className="text-xs text-[var(--nimi-text-muted)]">{t(props.capabilityScoped ? 'runtimeConfig.modelLibrary.community.notForCapability' : 'runtimeConfig.modelLibrary.community.notInCategory')}</p>;
  }
  return (
    <section data-testid="model-library-community" className="space-y-3" aria-labelledby="model-library-community-title">
      <MarketSectionHeader
        titleId="model-library-community-title"
        title={t('runtimeConfig.modelLibrary.community.title')}
        count={props.featured ? props.featured.items.length : undefined}
        description={t('runtimeConfig.modelLibrary.community.description')}
        aside={(
          <div className="flex items-center gap-2">
            {props.staleSnapshot ? (
              <Tooltip
                content={t('runtimeConfig.recommend.staleNotice', { defaultValue: 'Showing the last successful model recommendation snapshot.' })}
                placement="top"
                contentClassName="max-w-xs text-left"
              >
                <StatusBadge
                  tone="warning"
                  shape="soft"
                >
                  {t('runtimeConfig.recommend.staleBadge', { defaultValue: 'Snapshot' })}
                </StatusBadge>
              </Tooltip>
            ) : null}
            <Button
              size="sm"
              tone="ghost"
              data-testid="model-library-community-refresh"
              disabled={props.pending || props.refreshing}
              onClick={props.onRefresh}
            >
              {props.refreshing
                ? t('runtimeConfig.recommend.refreshing', { defaultValue: 'Refreshing…' })
                : t('runtimeConfig.recommend.refresh', { defaultValue: 'Refresh feed' })}
            </Button>
          </div>
        )}
      />
      {props.featured?.source.availability === 'unavailable' ? (
        <InlineAlert tone="warning">
          {t('runtimeConfig.recommend.recommendationsUnavailable', {
            defaultValue: 'Model recommendations are unavailable. Full catalog search is still available.',
          })}
        </InlineAlert>
      ) : null}
      {props.failed ? (
        <InlineAlert tone="danger">{t('runtimeConfig.recommend.loadFailed', { defaultValue: 'Model recommendations could not be loaded.' })}</InlineAlert>
      ) : null}
      {props.pending ? (
        <ModelMarketLoadingState />
      ) : props.rows.length === 0 ? (
        props.failed ? null : (
          <DesktopRecessedWell padding="md" className="border-dashed text-sm text-[var(--nimi-text-muted)]">
            {props.featured?.source.availability === 'available'
              ? t('runtimeConfig.recommend.recommendationsEmpty', { defaultValue: 'This recommendation snapshot contains no models in the selected category.' })
              : t('runtimeConfig.recommend.searchInstead', { defaultValue: 'Search the catalog to find a model.' })}
          </DesktopRecessedWell>
        )
      ) : (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {props.rows.map((candidate) => (
            <CandidateCard key={candidate.offerRef} candidate={candidate} showSource={props.showSource} onOpen={() => props.onOpen(candidate)} />
          ))}
        </div>
      )}
    </section>
  );
}

function SearchResultCard(props: {
  readonly result: NimiRuntimeModelAssetCatalogSearchResult;
  readonly onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { result } = props;
  return (
    <button type="button" onClick={props.onOpen} className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4 text-left shadow-none transition-colors hover:border-[var(--nimi-border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] active:scale-[var(--nimi-motion-pressed-scale)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ModelMakerLogo author={result.author} tags={result.tags} />
            <h3 className="truncate text-sm font-semibold text-[var(--nimi-text-primary)]">{result.title}</h3>
          </div>
          <p className="mt-1 truncate text-xs text-[var(--nimi-text-muted)]">{result.sourceLabel}</p>
        </div>
        {result.verified ? <div className="shrink-0"><StatusBadge tone="success" shape="soft">{t('runtimeConfig.recommend.verified', { defaultValue: 'Verified' })}</StatusBadge></div> : null}
      </div>
      {result.description ? <p className="mt-2 line-clamp-2 text-xs text-[var(--nimi-text-secondary)]">{result.description}</p> : null}
      <MarketMeta categories={result.categories} license={result.license} updatedAt={result.lastModified} downloads={result.downloads} likes={result.likes} />
      <p className="mt-3 text-xs font-medium text-[var(--nimi-action-primary-bg)]">
        {t('runtimeConfig.recommend.inspectVariants', { defaultValue: 'Inspect exact variants' })}
      </p>
    </button>
  );
}

function CandidateCard(props: {
  readonly candidate: NimiRuntimeModelAssetMarketCandidate;
  readonly showSource?: boolean;
  readonly onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { candidate } = props;
  // The variant label is the only per-card differentiator (repo title is
  // identical across variants), so it owns the headline. Allow a second
  // wrapped line instead of tail-truncating the quant suffix away.
  const variantTitle = candidate.variantLabel || candidate.title;
  return (
    <button type="button" data-community-candidate={candidate.offerRef} onClick={props.onOpen} className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4 text-left shadow-none transition-colors hover:border-[var(--nimi-border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] active:scale-[var(--nimi-motion-pressed-scale)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ModelMakerLogo author={candidate.author} tags={candidate.tags} />
            <h3 className="line-clamp-2 break-all text-sm font-semibold text-[var(--nimi-text-primary)]" title={variantTitle}>{variantTitle}</h3>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {props.showSource && candidate.sourceLabel ? <StatusBadge tone="neutral" shape="soft">{candidate.sourceLabel}</StatusBadge> : null}
          {candidate.installed ? <StatusBadge tone="success" shape="soft">{t('runtimeConfig.recommend.installedState', { defaultValue: 'Installed' })}</StatusBadge> : null}
        </div>
      </div>
      {candidate.editorialReason ? <p className="mt-2 text-xs text-[var(--nimi-text-secondary)]">{candidate.editorialReason}</p> : null}
      <MarketMeta categories={candidate.categories} size={candidate.totalSizeBytes} license={candidate.license} updatedAt={candidate.lastModified} downloads={candidate.downloads} likes={candidate.likes} />
    </button>
  );
}

function CatalogSearchDetail(props: {
  readonly result: NimiRuntimeModelAssetCatalogSearchResult;
  readonly onBack: () => void;
  readonly onSelectCandidate: (candidate: NimiRuntimeModelAssetMarketCandidate) => void;
}) {
  const { t } = useTranslation();
  const client = useRuntimeConfigLocalEnvironmentClient();
  const variants = useQuery({
    queryKey: ['model-market', 'variants', props.result.modelLocator],
    queryFn: () => client.listCatalogVariants(props.result.modelLocator),
    refetchOnWindowFocus: false,
  });
  const result = props.result;
  return (
    <div className="space-y-4">
      <Button size="sm" tone="ghost" onClick={props.onBack}>{t('Common.back', { defaultValue: 'Back' })}</Button>
      <ModelIdentityHeader author={result.author} tags={result.tags} title={result.title} verified={result.verified} />
      <MarketMeta categories={result.categories} license={result.license} updatedAt={result.lastModified} downloads={result.downloads} likes={result.likes} />
      <ModelTagRow tags={result.tags} />
      <MarketDetailColumns
        main={(
          <>
            <ModelAboutCard modelLocator={result.modelLocator} />
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-[var(--nimi-text-primary)]">{t('runtimeConfig.recommend.variantsTitle', { defaultValue: 'Exact variants' })}</h3>
              {variants.isPending ? <p className="text-sm text-[var(--nimi-text-muted)]">{t('Common.loading', { defaultValue: 'Loading…' })}</p> : null}
              {variants.isError ? <InlineAlert tone="danger">{t('runtimeConfig.recommend.variantsFailed', { defaultValue: 'Variants could not be loaded.' })}</InlineAlert> : null}
              {variants.data?.length === 0 ? <InlineAlert tone="info">{t('runtimeConfig.recommend.variantsUnavailable', { defaultValue: 'No installable variants were returned.' })}</InlineAlert> : null}
              <div className="grid gap-3">
                {variants.data?.map((candidate) => (
                  <CandidateCard key={candidate.offerRef} candidate={candidate} onOpen={() => props.onSelectCandidate(candidate)} />
                ))}
              </div>
            </section>
          </>
        )}
        sidebar={(
          <>
            <ModelStatsCard downloads={result.downloads} likes={result.likes} updatedAt={result.lastModified} />
            <ModelSpecsCard
              title={t('runtimeConfig.recommend.specsTitle', { defaultValue: 'Specifications' })}
              entries={searchResultSpecEntries(result, t)}
            />
          </>
        )}
      />
    </div>
  );
}

function MarketCandidateDetail(props: {
  readonly candidate: NimiRuntimeModelAssetMarketCandidate;
  readonly model: RuntimeConfigPanelControllerModel;
  readonly onBack: () => void;
  readonly onOpenDownloaded: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const client = useRuntimeConfigLocalEnvironmentClient();
  const [plan, setPlan] = useState<NimiRuntimeLocalInstallPlanDescriptor | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const review = async () => {
    setBusy(true);
    setError('');
    try {
      setPlan(await client.resolveOfferInstallPlan(props.candidate.offerRef));
    } catch (reason) {
      setPlan(null);
      setError(formatInstallPlanError(reason, t));
    } finally {
      setBusy(false);
    }
  };
  const install = async () => {
    if (!plan?.installAvailable) return;
    setBusy(true);
    try {
      const result = await props.model.installResolvedModelPlan(plan);
      if (result.status === 'cancelled') {
        return;
      }
      if (result.status === 'failed') {
        setPlan(null);
        setError(formatInstallPlanError(result.error, t));
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['model-market'] });
      props.onBack();
    } catch (reason) {
      setPlan(null);
      setError(formatInstallPlanError(reason, t));
    } finally {
      setBusy(false);
    }
  };

  const candidate = props.candidate;
  const reviewCheckpoint = candidate.sourceLabel === 'huggingface'
    && candidate.format === 'safetensors'
    && !candidate.installable
    && !isNumberedWeightShard(candidate.variantLabel);
  return (
    <div className="space-y-4">
      <Button size="sm" tone="ghost" onClick={props.onBack}>{t('Common.back', { defaultValue: 'Back' })}</Button>
      <ModelIdentityHeader
        author={candidate.author}
        tags={candidate.tags}
        title={candidate.title}
        verified={candidate.verified}
        actions={(
          <ModelInstallAction
            installed={candidate.installed}
            installable={candidate.installable || reviewCheckpoint}
            plan={plan}
            busy={busy}
            runtimeWritesDisabled={props.model.runtimeWritesDisabled}
            onReview={() => { void review(); }}
            onInstall={() => { void install(); }}
            onOpenLocalAssets={props.onOpenDownloaded}
          />
        )}
      />
      <MarketMeta categories={candidate.categories} format={candidate.format} size={candidate.totalSizeBytes} license={candidate.license} updatedAt={candidate.lastModified} downloads={candidate.downloads} likes={candidate.likes} />
      <ModelTagRow tags={candidate.tags} />
      {candidate.editorialReason ? <InlineAlert tone="info">{candidate.editorialReason}</InlineAlert> : null}
      <MarketDetailColumns
        main={(
          <>
            <InstallPlanPanel
              installed={candidate.installed}
              installable={candidate.installable || (reviewCheckpoint && (!plan || plan.installAvailable))}
              onImport={candidate.format === 'safetensors' || (candidate.sourceLabel === 'huggingface' && candidate.format === 'gguf')
                ? props.model.onOpenModelImport : undefined}
              importDisabled={props.model.runtimeWritesDisabled}
              plan={plan}
              error={error}
              busy={busy}
              onReview={() => { void review(); }}
            />
            <ModelAboutCard offerRef={candidate.offerRef} />
          </>
        )}
        sidebar={(
          <>
            <ModelStatsCard downloads={candidate.downloads} likes={candidate.likes} updatedAt={candidate.lastModified} installed={candidate.installed} />
            <ModelSpecsCard
              title={t('runtimeConfig.recommend.specsTitle', { defaultValue: 'Specifications' })}
              entries={candidateSpecEntries(candidate, t)}
            />
          </>
        )}
      />
    </div>
  );
}

function ContextualMarketDetail(props: {
  readonly context: RuntimeConfigModelMarketSlotContext;
  readonly model: RuntimeConfigPanelControllerModel;
  readonly onBack: () => void;
  readonly onOpenDownloaded: () => void;
}) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const client = useRuntimeConfigLocalEnvironmentClient();
  const loadouts = useMemo(() => sdk.machineProduct().local.loadouts, [sdk]);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<NimiRuntimeLocalInstallPlanDescriptor | null>(null);
  const [planError, setPlanError] = useState('');
  const [planLoading, setPlanLoading] = useState(false);
  const recipesQuery = useQuery({
    queryKey: ['model-market', 'recipe-context', props.context.capabilityContract],
    queryFn: () => loadouts.listRecipes(props.context.capabilityContract),
    refetchOnWindowFocus: false,
  });
  const recipe = recipesQuery.data?.find((item) => (
    item.recipeId === props.context.recipeId && item.revision === props.context.recipeRevision
  ));
  const slot = recipe?.slots.find((item) => item.slotId === props.context.slotId);
  const offer = slot?.offers.find((item) => item.candidate.offerRef === props.context.candidate.offerRef);
  const contextValid = Boolean(recipe && slot && offer);

  useEffect(() => {
    setPlan(null);
    setPlanError('');
  }, [props.context.candidate.offerRef]);

  const review = async () => {
    if (!contextValid || offer?.installedModelAssetId || offer?.candidate.installed) return;
    setPlanLoading(true);
    setPlanError('');
    try {
      setPlan(await client.resolveOfferInstallPlan(props.context.candidate.offerRef));
    } catch (error) {
      setPlan(null);
      setPlanError(formatInstallPlanError(error, t));
    } finally {
      setPlanLoading(false);
    }
  };

  const install = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const result = await props.model.installResolvedModelPlan(plan);
      if (result.status === 'cancelled') {
        return;
      }
      if (result.status === 'failed') {
        setPlan(null);
        setPlanError(formatInstallPlanError(result.error, t));
        return;
      }
      await Promise.all([
        recipesQuery.refetch(),
        queryClient.invalidateQueries({ queryKey: ['model-market', 'featured'] }),
      ]);
      props.onBack();
    } catch (error) {
      setPlan(null);
      setPlanError(formatInstallPlanError(error, t));
    } finally {
      setBusy(false);
    }
  };

  const candidate = props.context.candidate;
  return (
    <div className="space-y-4">
      <Button size="sm" tone="ghost" onClick={props.onBack}>{t('runtimeConfig.recommend.backToPlan', { defaultValue: 'Back to capability plan' })}</Button>
      <ModelIdentityHeader
        author={candidate.author}
        tags={candidate.tags}
        title={candidate.title || slot?.displayLabel || t('runtimeConfig.recommend.contextTitle', { defaultValue: 'Model for this capability slot' })}
        verified={candidate.verified}
        actions={offer ? (
          <ModelInstallAction
            installed={Boolean(offer.installedModelAssetId) || offer.candidate.installed}
            installable={offer.applicability !== 'unsupported' && offer.candidate.installable}
            plan={plan}
            busy={busy || planLoading}
            runtimeWritesDisabled={props.model.runtimeWritesDisabled}
            onReview={() => { void review(); }}
            onInstall={() => { void install(); }}
            onOpenLocalAssets={props.onOpenDownloaded}
          />
        ) : null}
      />
      <p className="text-sm text-[var(--nimi-text-muted)]">
        {recipe
          ? `${recipe.title} · ${slot?.displayLabel || props.context.slotId} · ${candidate.variantLabel}`
          : `${props.context.slotId} · ${candidate.variantLabel}`}
      </p>
      <MarketMeta
        categories={candidate.categories}
        format={candidate.format}
        size={candidate.totalSizeBytes}
        license={candidate.license}
        updatedAt={candidate.lastModified}
        downloads={candidate.downloads}
        likes={candidate.likes}
      />
      <ModelTagRow tags={candidate.tags} />
      {recipesQuery.isPending ? <p className="text-sm text-[var(--nimi-text-muted)]">{t('Common.loading', { defaultValue: 'Loading…' })}</p> : null}
      {!recipesQuery.isPending && !contextValid ? (
        <InlineAlert tone="danger">{t('runtimeConfig.recommend.contextInvalid', { defaultValue: 'This offer is no longer admitted for the selected Recipe slot.' })}</InlineAlert>
      ) : null}
      {offer ? <ApplicabilityNotice applicability={offer.applicability} reasons={offer.reasons} /> : null}
      {offer ? (
        <MarketDetailColumns
          main={(
            <>
              <InstallPlanPanel
                installed={Boolean(offer.installedModelAssetId) || offer.candidate.installed}
                installable={offer.applicability !== 'unsupported' && offer.candidate.installable}
                hostRecipeMatched={recipe?.applicability === 'supported' && offer.applicability === 'supported'}
                plan={plan}
                error={planError}
                busy={busy || planLoading}
                onReview={() => { void review(); }}
              />
              <ModelAboutCard offerRef={candidate.offerRef} />
            </>
          )}
          sidebar={(
            <>
              <ModelStatsCard
                downloads={candidate.downloads}
                likes={candidate.likes}
                updatedAt={candidate.lastModified}
                installed={Boolean(offer.installedModelAssetId) || offer.candidate.installed}
              />
              <ModelSpecsCard
                title={t('runtimeConfig.recommend.specsTitle', { defaultValue: 'Specifications' })}
                entries={candidateSpecEntries(candidate, t)}
              />
            </>
          )}
        />
      ) : null}
    </div>
  );
}

function ApplicabilityNotice(props: {
  readonly applicability: NimiRuntimeRecommendationApplicability;
  readonly reasons: readonly string[];
}) {
  const { t } = useTranslation();
  const tone = props.applicability === 'supported' ? 'success' : props.applicability === 'unknown' ? 'warning' : 'danger';
  return (
    <InlineAlert tone={tone}>
      <p>{t(`runtimeConfig.recommend.applicability.${props.applicability}`, { defaultValue: props.applicability })}</p>
      {props.reasons.length > 0 ? <p className="mt-1 font-mono text-xs">{props.reasons.join(' · ')}</p> : null}
    </InlineAlert>
  );
}

// The install entry lives in the detail header so it stays visible without
// scrolling; the panel below only carries resolved plan details, errors, and
// availability notes once a review has run.
export function ModelInstallAction(props: {
  readonly installed: boolean;
  readonly installable: boolean;
  readonly plan: NimiRuntimeLocalInstallPlanDescriptor | null;
  readonly busy: boolean;
  readonly runtimeWritesDisabled: boolean;
  readonly onReview: () => void;
  readonly onInstall: () => void;
  readonly onOpenLocalAssets: () => void;
}) {
  const { t } = useTranslation();
  if (props.installed) {
    return (
      <Button size="sm" tone="secondary" onClick={props.onOpenLocalAssets}>
        {t('runtimeConfig.recommend.openLocalAssets', { defaultValue: 'Open Downloaded' })}
      </Button>
    );
  }
  if (!props.installable || (props.plan && !props.plan.installAvailable)) {
    return null;
  }
  if (props.plan) {
    return (
      <Button size="sm" tone="primary" loading={props.busy} disabled={props.runtimeWritesDisabled || !props.plan.installAvailable} onClick={props.onInstall}>
        {t('runtimeConfig.recommend.startInstall', { defaultValue: 'Download and install' })}
      </Button>
    );
  }
  return (
    <Button size="sm" tone="primary" loading={props.busy} onClick={props.onReview}>
      {t('runtimeConfig.recommend.reviewInstallPlan', { defaultValue: 'Review install' })}
    </Button>
  );
}

// @nimi-authority: rule.nimi.runtime.local-compute.r016
export function InstallPlanPanel(props: {
  readonly installed: boolean;
  readonly installable: boolean;
  readonly hostRecipeMatched?: boolean;
  readonly onImport?: () => void;
  readonly importDisabled?: boolean;
  readonly plan: NimiRuntimeLocalInstallPlanDescriptor | null;
  readonly error: string;
  readonly busy: boolean;
  readonly onReview: () => void;
}) {
  const { t } = useTranslation();
  const plan = props.plan;
  const communitySource = plan?.source === 'huggingface' || plan?.source === 'model-index';
  // Recipe compatibility already has its own row in the plan.
  const warnings = plan?.warnings.filter((code) => code !== 'WARN_COMMUNITY_RECIPE_COMPATIBILITY_UNVERIFIED') ?? [];
  // The header owns the install action, so this card only appears when there
  // is plan detail, an error, or an availability note worth showing.
  if (props.installed || (!plan && !props.error && props.installable)) {
    return null;
  }
  return (
    <DesktopRecessedWell padding="md" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-[var(--nimi-text-primary)]">{t('runtimeConfig.recommend.detailInstallTitle', { defaultValue: 'Install' })}</h3>
        {plan ? (
          <Button size="sm" tone="ghost" disabled={props.busy} onClick={props.onReview}>
            {t('runtimeConfig.recommend.reviewInstallPlan', { defaultValue: 'Review install' })}
          </Button>
        ) : null}
      </div>
      {props.error ? <InlineAlert tone="danger">{props.error}</InlineAlert> : null}
      {plan?.installAvailable ? (
        <div className="space-y-2 text-xs text-[var(--nimi-text-secondary)]">
          <p className="font-medium text-[var(--nimi-text-primary)]">{t('runtimeConfig.recommend.installPlanReady', { defaultValue: 'Install plan ready' })}</p>
          <dl className="space-y-1.5">
            <PlanRow label={t('runtimeConfig.recommend.planEntry', { defaultValue: 'Entry' })} value={plan.entry || plan.modelId} mono />
            <PlanRow label={t('runtimeConfig.recommend.planRepo', { defaultValue: 'Repo' })} value={plan.repo ? `${plan.repo}@${plan.revision}` : ''} mono />
            {plan.engine ? <PlanRow label={t('runtimeConfig.recommend.planEngine', { defaultValue: 'Engine' })} value={plan.engine} /> : null}
            <PlanRow
              label={t('runtimeConfig.recommend.colSize', { defaultValue: 'Size' })}
              value={plan.totalSizeBytes ? formatBytes(plan.totalSizeBytes) : t('runtimeConfig.local.unknownDownloadSize')}
            />
            <PlanRow label={t('runtimeConfig.recommend.planFiles', { defaultValue: 'File count' })} value={String(plan.files.length)} />
            <PlanRow
              label={t('runtimeConfig.recommend.planHostRecipeLabel', { defaultValue: 'Host recipe' })}
              value={formatHostRecipeCompatibility(plan.warnings, props.hostRecipeMatched === true, t)}
            />
            {plan.license ? <PlanRow label={t('runtimeConfig.recommend.specLicense', { defaultValue: 'License' })} value={plan.license} /> : null}
          </dl>
          {plan.files.length > 0 ? (
            <details className="rounded-lg border border-[var(--nimi-border-subtle)] px-2.5 py-1.5">
              <summary className="cursor-pointer select-none font-medium text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.recommend.planFileList', { count: plan.files.length, defaultValue: '{{count}} files' })}
              </summary>
              <ScrollShell className="mt-1.5 max-h-44">
                <ul className="space-y-0.5 font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                  {plan.files.map((file) => (
                    <li key={file} className="break-all">{file}</li>
                  ))}
                </ul>
              </ScrollShell>
            </details>
          ) : null}
          {communitySource || warnings.length > 0 ? (
            <InlineAlert tone="warning" data-testid="install-plan-warnings">
              <ul className="space-y-1 text-xs">
                {communitySource ? <li>{t('runtimeConfig.recommend.communitySourceNotice', {
                  defaultValue: 'Nimi verifies the download with SHA-256. The community publisher, model templates, and outputs are unreviewed. Check what any suggested system command does before running it.',
                })}</li> : null}
                {warnings.map((warning) => (
                  <li key={warning}>{formatInstallPlanWarning(warning, t)}</li>
                ))}
              </ul>
            </InlineAlert>
          ) : null}
        </div>
      ) : null}
      {!props.installable && props.onImport ? (
        <div className="space-y-2">
          <p className="text-sm text-[var(--nimi-text-muted)]">{t('runtimeConfig.recommend.manualImportHint')}</p>
          <Button size="sm" tone="secondary" disabled={props.importDisabled} onClick={props.onImport}>
            {t('runtimeConfig.recommend.openModelImport', { defaultValue: 'Open Model Library Import' })}
          </Button>
        </div>
      ) : !props.installable ? (
        <p className="text-sm text-[var(--nimi-text-muted)]">{t('runtimeConfig.recommend.notInstallable', { defaultValue: 'This offer is not installable.' })}</p>
      ) : null}
    </DesktopRecessedWell>
  );
}

function PlanRow(props: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-[var(--nimi-text-muted)]">{props.label}</dt>
      <dd className={`min-w-0 break-all text-right ${props.mono ? 'font-mono text-[length:var(--nimi-type-caption-size)]' : 'font-medium'}`}>{props.value}</dd>
    </div>
  );
}

function categoryLabels(categories: readonly string[], t: TFunction): string {
  return categories
    .map((value) => t(`runtimeConfig.recommend.capability.${value}`, { defaultValue: value }))
    .join(' / ');
}

function searchResultSpecEntries(result: NimiRuntimeModelAssetCatalogSearchResult, t: TFunction): ModelSpecEntry[] {
  return [
    { key: 'capability', label: t('runtimeConfig.recommend.capabilityLabel', { defaultValue: 'Capability' }), value: categoryLabels(result.categories, t) },
    { key: 'modelType', label: t('runtimeConfig.recommend.specModelType', { defaultValue: 'Model Type' }), value: result.modelType },
    { key: 'license', label: t('runtimeConfig.recommend.specLicense', { defaultValue: 'License' }), value: result.license },
    { key: 'author', label: t('runtimeConfig.recommend.specAuthor', { defaultValue: 'Author' }), value: result.author },
    { key: 'source', label: t('runtimeConfig.recommend.specSource', { defaultValue: 'Source' }), value: result.sourceLabel },
  ];
}

function candidateSpecEntries(candidate: NimiRuntimeModelAssetMarketCandidate, t: TFunction): ModelSpecEntry[] {
  return [
    { key: 'capability', label: t('runtimeConfig.recommend.capabilityLabel', { defaultValue: 'Capability' }), value: categoryLabels(candidate.categories, t) },
    { key: 'variant', label: t('runtimeConfig.recommend.specVariant', { defaultValue: 'Variant' }), value: candidate.variantLabel },
    { key: 'format', label: t('runtimeConfig.recommend.specFormats', { defaultValue: 'Formats' }), value: candidate.format },
    { key: 'modelType', label: t('runtimeConfig.recommend.specModelType', { defaultValue: 'Model Type' }), value: candidate.modelType },
    { key: 'size', label: t('runtimeConfig.recommend.colSize', { defaultValue: 'Size' }), value: candidate.totalSizeBytes ? formatBytes(candidate.totalSizeBytes) : undefined },
    { key: 'license', label: t('runtimeConfig.recommend.specLicense', { defaultValue: 'License' }), value: candidate.license },
    { key: 'author', label: t('runtimeConfig.recommend.specAuthor', { defaultValue: 'Author' }), value: candidate.author },
    { key: 'source', label: t('runtimeConfig.recommend.specSource', { defaultValue: 'Source' }), value: candidate.sourceLabel },
  ];
}

const NUMBERED_WEIGHT_SHARD_PATTERN = /-([0-9]+)-of-([0-9]+)\.(gguf|gguf_file|safetensors)$/iu;

function isNumberedWeightShard(entry: string): boolean {
  const match = NUMBERED_WEIGHT_SHARD_PATTERN.exec(entry.trim());
  if (!match) return false;
  const part = match[1]?.replace(/^0+/u, '') ?? '';
  const total = match[2]?.replace(/^0+/u, '') ?? '';
  return part !== '1' || total !== '1';
}

function formatHostRecipeCompatibility(warnings: readonly string[], matched: boolean, t: TFunction): string {
  if (warnings.includes('WARN_NO_HOST_RECIPE_SD1')) {
    return t('runtimeConfig.recommend.planHostRecipeNoSd1', { defaultValue: 'No SD 1.x recipe on this host (file storage only)' });
  }
  if (warnings.includes('WARN_COMMUNITY_RECIPE_COMPATIBILITY_UNVERIFIED')) {
    return t('runtimeConfig.recommend.planHostRecipeUnverified', { defaultValue: 'Checked when creating a configuration (community file)' });
  }
  if (matched) return t('runtimeConfig.recommend.planHostRecipeSupported', { defaultValue: 'Supported by the selected recipe on this device.' });
  return t('runtimeConfig.recommend.planHostRecipePending', { defaultValue: 'Compatibility has not been checked for this device.' });
}

function formatInstallPlanWarning(code: string, t: TFunction): string {
  switch (code) {
    case 'WARN_NO_HOST_RECIPE_SD1':
      return t('runtimeConfig.recommend.warningNoHostRecipeSd1', {
        defaultValue: 'This is a single-file SD 1.x checkpoint. It can be verified and saved to the Model Library, but this host has no SD 1.x execution recipe yet, so it cannot generate images in Lab.',
      });
    case 'WARN_GPU_REQUIRED':
      return t('runtimeConfig.recommend.warningGpuRequired', { defaultValue: 'A compatible GPU is recommended or required for this model.' });
    case 'WARN_PYTHON_REQUIRED':
      return t('runtimeConfig.recommend.warningPythonRequired', { defaultValue: 'A Python runtime environment is required for this model.' });
    case 'WARN_NPU_REQUIRED':
      return t('runtimeConfig.recommend.warningNpuRequired', { defaultValue: 'A ready NPU backend is required for this model.' });
    default:
      return code;
  }
}

function formatInstallPlanError(error: unknown, t: TFunction): string {
  if (isNimiError(error) && error.reasonCode === 'AI_PROVIDER_RATE_LIMITED') {
    return t('runtimeConfig.setupTask.hfRateLimited', {
      defaultValue: 'Hugging Face rate limit reached. Wait for the reset window to pass, then retry.',
    });
  }
  return toDesktopUserFacingError(
    error,
    t('runtimeConfig.recommend.installPlanFailed', {
      defaultValue: 'Could not prepare the download plan. Please try again.',
    }),
    t,
  ).message;
}

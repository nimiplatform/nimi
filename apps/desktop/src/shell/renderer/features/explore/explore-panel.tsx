import { useState, useEffect, useEffectEvent, useMemo, useRef, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, InlineAlert, LoadingSkeleton, NimiText, ScrollArea, SearchField } from '@nimiplatform/kit/ui';
import { useAppStore, useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useHomeListPosition } from '../../app-shell/providers/use-home-list-position.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import {
  ExploreSectionNav,
  type ExploreDiscoveryViewId,
  type ExploreSectionId,
} from './explore-section-nav.js';
import { useExploreCatalogQuery } from './explore-catalog-query.js';
import { characterSourceRefKey } from '../realm-source/realm-source-identity.js';
import { interleaveCharactersByWorld, readCharacterCatalog, type CharacterCatalogItem } from './character-catalog-data.js';
import { stopCharacterVoicePreview } from './character-voice-preview.js';
import {
  CharacterEncounterStrip,
  CharacterMasonryGallery,
  CharacterTopicsRail,
  CharacterWorldFilterPopover,
} from './character-discovery-view.js';
import { createRealmWorldData } from '../world/data/realm-world-data.js';
import { WorldCatalogContent, type WorldCatalogPaging } from '../world/world-list.js';
import { useWorldAtlasLeadWorlds } from '../world/world-atlas-data.js';
import { selectWorldCatalogWorlds } from '../world/world-list-catalog-model.js';
import { WORLD_CATALOG_CONTRACT_VERSION, fetchWorldCatalogPage, worldCatalogQueryKey } from '../world/world-detail-queries.js';
import { useWorldFavorites } from '../world/use-world-favorites.js';
import type { WorldListItem } from '../world/world-list-model.js';

// @nimi-authority: rule.nimi.desktop.product-surfaces.r002
export function ExplorePanel(props: {
  activeSection: ExploreSectionId; searchText: string;
  onSectionChange(section: ExploreSectionId): void; onSearchTextChange(value: string): void;
}) {
  const destination = useHomeDestination();
  const navigation = useHomeNavigation();
  const characters = destination.exploreSearchKind === 'characters';
  const activeView: ExploreDiscoveryViewId = characters ? 'characters' : 'worlds';
  const handleViewSelect = (view: ExploreDiscoveryViewId) => {
    if (view === 'characters') {
      if (!characters) {
        void navigation.push({
          ...destination,
          exploreSection: 'worlds',
          exploreSearchKind: 'characters',
          exploreWorldId: undefined,
          exploreTopicId: undefined,
        });
      }
      return;
    }
    if (characters) {
      void navigation.push({
        ...destination,
        exploreSection: 'worlds',
        exploreSearchKind: undefined,
        exploreWorldId: undefined,
        exploreTopicId: undefined,
      });
      return;
    }
    props.onSectionChange('worlds');
  };
  const headerNav = <ExploreSectionNav active={activeView} onSelect={handleViewSelect} />;
  return <div data-testid="panel:explore" className="flex min-h-0 flex-1 flex-col gap-3 px-3 pb-3 pt-2">
    {characters
      ? <CharacterDiscovery headerLeading={headerNav} />
      : <WorldDiscovery headerLeading={headerNav} headerTrailing={null} />}
  </div>;
}

function useSearch(value: string) {
  const [query, setQuery] = useState(value.trim());
  useEffect(() => { const timer = setTimeout(() => setQuery(value.trim()), 300); return () => clearTimeout(timer); }, [value]);
  return query;
}

function WorldDiscovery({ headerLeading, headerTrailing }: { headerLeading: ReactNode; headerTrailing: ReactNode }) {
  const bindings = useDesktopRendererBindings();
  const destination = useHomeDestination();
  const navigation = useHomeNavigation();
  const bootstrapReady = useAppStore(state => state.bootstrapReady);
  const realmBaseUrl = useAppStore(state => state.runtimeDefaults?.realm.realmBaseUrl ?? '');
  const networkOffline = useAppStore(state => state.offlineTier !== 'L0');
  const realmWorldData = useMemo(() => createRealmWorldData(bindings.sdk), [bindings.sdk]);
  const worldSearchText = destination.worldSearch ?? '';
  const query = useSearch(worldSearchText);
  const topicId = destination.worldTopicId ?? '';
  const favoritesSelected = destination.worldCollection === 'favorites';
  const setTopic = (value: string) => { void navigation.replace({ ...destination, worldTopicId: value || undefined, worldCollection: undefined }); };
  const favorites = useWorldFavorites({ data: realmWorldData, realmBaseUrl, enabled: bootstrapReady && favoritesSelected, offline: networkOffline, search: query });
  const topics = useQuery({ queryKey: ['world-topics', WORLD_CATALOG_CONTRACT_VERSION, realmBaseUrl], queryFn: () => realmWorldData.loadWorldTopics(), enabled: bootstrapReady && !networkOffline, staleTime: 60_000 });
  const catalog = useExploreCatalogQuery({ queryKey: worldCatalogQueryKey(realmBaseUrl, query, { topicId: topicId || undefined }),
    loadPage: cursor => fetchWorldCatalogPage(realmWorldData, query, cursor, { topicId: topicId || undefined }), enabled: bootstrapReady && !favoritesSelected, networkOffline, staleTime: 30_000 });
  const worlds = useMemo(() => selectWorldCatalogWorlds(catalog.query.data?.pages ?? [], worldSearchText, topicId), [catalog.query.data, worldSearchText, topicId]);
  const paging: WorldCatalogPaging = { totalCount: catalog.query.data?.pages[0]?.totalCount ?? 0, hasMore: Boolean(catalog.query.hasNextPage),
    loadingMore: catalog.query.isFetchingNextPage, loadMoreFailed: catalog.query.isFetchNextPageError,
    offlineIncomplete: catalog.offline && Boolean(catalog.query.data), onLoadMore: () => { void catalog.query.fetchNextPage(); } };
  const source = { data: realmWorldData, realmBaseUrl, enabled: bootstrapReady, offline: networkOffline };
  const spotlight = useWorldAtlasLeadWorlds({ ...source, enabled: bootstrapReady && !favoritesSelected && !topicId && !worldSearchText.trim() }, (catalog.query.data?.pages.length ?? 0) > 1);
  return <WorldCatalogContent embedded favorites={favoritesSelected} headerLeading={headerLeading} headerTrailing={headerTrailing}
    onFavoritesSelect={() => { void navigation.replace({ ...destination, worldTopicId: undefined, worldCollection: 'favorites' }); }}
    favoritesUnavailable={favoritesSelected ? favorites.unavailable : undefined} favoritesPartialError={favoritesSelected && favorites.partialError}
    loading={favoritesSelected ? favorites.loading : catalog.initialLoading} error={favoritesSelected ? favorites.error : catalog.initialUnavailable}
    offline={favoritesSelected ? favorites.offline : catalog.offline} onRetry={() => { if (favoritesSelected) favorites.retry(); else void catalog.query.refetch(); }}
    worlds={favoritesSelected ? favorites.worlds : worlds}
    pendingLeadIds={spotlight.pendingIds} leadWorlds={spotlight.worlds} spotlightLoading={spotlight.loading} spotlightError={spotlight.error} onRetrySpotlight={spotlight.retry}
    paging={favoritesSelected ? { totalCount: favorites.worlds.length, hasMore: false, loadingMore: false, loadMoreFailed: false, offlineIncomplete: favorites.offline && favorites.worlds.length > 0, onLoadMore() {} } : paging}
    topics={topics.data ?? []} topicId={topicId} onTopicChange={setTopic} topicsFailed={topics.isError} onRetryTopics={() => { void topics.refetch(); }}
    searchQuery={worldSearchText} onSearchQueryChange={worldSearch => { void navigation.replace({ ...destination, worldSearch }); }} />;
}

function CharacterDiscovery({ headerLeading }: { headerLeading: ReactNode }) {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const destination = useHomeDestination();
  const navigation = useHomeNavigation();
  const realmBaseUrl = useAppStore(state => state.runtimeDefaults?.realm.realmBaseUrl ?? '');
  const accountId = useAppStore(state => state.auth.user?.id ?? '');
  const bootstrapReady = useAppStore(state => state.bootstrapReady);
  const offline = useAppStore(state => state.offlineTier !== 'L0');
  const realmWorldData = useMemo(() => createRealmWorldData(bindings.sdk), [bindings.sdk]);
  const loadMoreSentinel = useRef<HTMLDivElement>(null);
  const queryText = destination.search ?? '';
  const query = useSearch(queryText);
  const selectedWorldId = destination.exploreWorldId ?? '';
  const selectedTopicId = destination.exploreTopicId ?? '';
  const tooLong = [...query].length > 100;
  const diversifyAcrossWorlds = !query && !selectedWorldId;
  const hasActiveFilter = Boolean(queryText.trim() || selectedWorldId || selectedTopicId);
  const [encounterKey, setEncounterKey] = useState<string | null>(null);
  const [worldSearchText, setWorldSearchText] = useState('');
  const [pickedWorld, setPickedWorld] = useState<WorldListItem | null>(null);
  const debouncedWorldSearch = useSearch(worldSearchText);
  const worldSearch = !offline && worldSearchText.trim() ? debouncedWorldSearch : '';
  const worldSearchPending = !offline && worldSearchText.trim() !== worldSearch;

  useEffect(() => {
    setEncounterKey(null);
    return stopCharacterVoicePreview;
  }, [query, selectedWorldId, selectedTopicId]);

  const topicsQuery = useQuery({
    queryKey: ['world-topics', WORLD_CATALOG_CONTRACT_VERSION, realmBaseUrl],
    queryFn: () => realmWorldData.loadWorldTopics(),
    enabled: bootstrapReady && !offline,
    staleTime: 60_000,
  });

  const worldFilters = { topicId: selectedTopicId || undefined };
  const worldCatalog = useExploreCatalogQuery({
    queryKey: worldCatalogQueryKey(realmBaseUrl, worldSearch, worldFilters),
    loadPage: cursor => fetchWorldCatalogPage(realmWorldData, worldSearch, cursor, worldFilters),
    enabled: bootstrapReady && !offline,
    networkOffline: offline,
    staleTime: 30_000,
  });

  const catalog = useExploreCatalogQuery({
    queryKey: ['explore-characters', realmBaseUrl, accountId, query, selectedWorldId, selectedTopicId],
    loadPage: cursor => readCharacterCatalog(
      bindings.sdk,
      query,
      cursor ?? undefined,
      selectedWorldId || undefined,
      {
        topicId: selectedTopicId || undefined,
        limit: diversifyAcrossWorlds ? 100 : 24,
      },
    ),
    enabled: bootstrapReady && !tooLong,
    networkOffline: offline,
  });

  const items = useMemo(() => {
    const pages = catalog.query.data?.pages ?? [];
    if (!diversifyAcrossWorlds) {
      return pages.flatMap(page => page.items);
    }
    return pages.flatMap(page => interleaveCharactersByWorld(page.items));
  }, [catalog.query.data, diversifyAcrossWorlds]);

  const totalCount = catalog.query.data?.pages[0]?.totalCount ?? 0;
  const viewport = useHomeListPosition(
    JSON.stringify(['characters', realmBaseUrl, accountId, query, selectedWorldId, selectedTopicId]),
    !catalog.initialLoading,
  );
  const loadMore = useEffectEvent(() => { void catalog.query.fetchNextPage(); });

  useEffect(() => {
    const root = viewport.current;
    const sentinel = loadMoreSentinel.current;
    if (!root || !sentinel || catalog.initialLoading || catalog.initialUnavailable || catalog.offline
      || !catalog.query.hasNextPage || catalog.query.isFetchingNextPage || catalog.query.isFetchNextPageError) return;
    let requested = false;
    const observer = new IntersectionObserver((entries) => {
      if (requested || !entries.some((entry) => entry.isIntersecting)) return;
      requested = true;
      observer.disconnect();
      loadMore();
    }, { root, rootMargin: `0px 0px ${Math.max(root.clientHeight, 320)}px 0px` });
    observer.observe(sentinel);
    return () => { requested = true; observer.disconnect(); };
  }, [viewport, catalog.initialLoading, catalog.initialUnavailable, catalog.offline, catalog.query.hasNextPage,
    catalog.query.isFetchingNextPage, catalog.query.isFetchNextPageError, items.length, query, selectedWorldId, selectedTopicId]);

  const topics = topicsQuery.data ?? [];
  const worldOptions = worldCatalog.query.data?.pages.flatMap(page => page.items) ?? [];
  const selectedWorld = worldOptions.find(world => world.id === selectedWorldId)
    ?? (pickedWorld?.id === selectedWorldId ? pickedWorld : undefined);
  const showWorldFilter = worldOptions.length > 0
    || Boolean(worldSearchText)
    || worldCatalog.initialLoading
    || Boolean(selectedWorldId)
    || worldCatalog.initialUnavailable
    || worldCatalog.query.isFetchNextPageError;

  const encounterItem = useMemo(
    () => (encounterKey ? items.find((item) => characterSourceRefKey(item.sourceRef) === encounterKey) ?? null : null),
    [encounterKey, items],
  );

  const handleTopicChange = (topicId: string) => {
    void navigation.replace({
      ...destination,
      exploreTopicId: topicId || undefined,
      exploreWorldId: !topicId || topicId === selectedTopicId || selectedWorld?.topicIds?.includes(topicId)
        ? destination.exploreWorldId : undefined,
    });
  };

  const handleWorldSelect = (worldId: string) => {
    if (worldId === selectedWorldId) return;
    setPickedWorld(worldOptions.find(world => world.id === worldId) ?? null);
    void navigation.replace({
      ...destination,
      exploreWorldId: worldId || undefined,
    });
  };

  const handleResetFilters = () => {
    void navigation.replace({
      ...destination,
      search: '',
      exploreWorldId: undefined,
      exploreTopicId: undefined,
    });
  };

  const handleOpenCharacter = (item: CharacterCatalogItem) => {
    stopCharacterVoicePreview();
    void navigation.push({ id: 'source-detail', sourceRef: item.sourceRef });
  };

  const handlePickRandom = () => {
    if (items.length === 0) return;
    stopCharacterVoicePreview();
    const candidates = items.length > 1 && encounterKey
      ? items.filter((item) => characterSourceRefKey(item.sourceRef) !== encounterKey)
      : items;
    const chosen = candidates[Math.floor(Math.random() * candidates.length)] ?? items[0]!;
    setEncounterKey(characterSourceRefKey(chosen.sourceRef));
  };

  return (
    <div
      data-testid="explore-character-discovery"
      data-nimi-density="regular"
      className="character-discovery-surface flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="mx-auto flex min-h-16 w-full max-w-[1480px] flex-wrap items-center justify-between gap-4 px-[22px] py-2">
        <div className="flex min-w-0 items-center gap-5">
          {headerLeading}
          {!catalog.initialLoading && !catalog.initialUnavailable && !tooLong ? (
            <NimiText
              role="caption"
              data-testid="explore-character-count"
              className="shrink-0 whitespace-nowrap border-l border-[color-mix(in_srgb,var(--nimi-text-secondary)_22%,transparent)] pl-5"
            >
              {t('WorldDetail.discovery.peopleCount', { count: totalCount })}
            </NimiText>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {showWorldFilter ? (
            <CharacterWorldFilterPopover
              worldOptions={worldOptions}
              searchText={worldSearchText}
              onSearchChange={setWorldSearchText}
              selectedWorldId={selectedWorldId}
              selectedWorldName={selectedWorld?.name}
              fallbackWorldName={items[0]?.worldName}
              loading={worldCatalog.initialLoading || worldSearchPending}
              hasNextPage={Boolean(worldCatalog.query.hasNextPage)}
              loadingMore={worldCatalog.query.isFetchingNextPage}
              offline={worldCatalog.offline}
              loadError={worldCatalog.initialUnavailable}
              loadMoreError={worldCatalog.query.isFetchNextPageError}
              onSelectWorld={handleWorldSelect}
              onLoadMore={() => { void worldCatalog.query.fetchNextPage(); }}
              onRetry={() => {
                if (worldCatalog.query.isFetchNextPageError) void worldCatalog.query.fetchNextPage();
                else void worldCatalog.query.refetch();
              }}
            />
          ) : null}
          <SearchField
            className="w-full min-w-[13rem] sm:w-64"
            aria-label={t('runtimeConfig.partners.characterSearch')}
            placeholder={t('runtimeConfig.partners.characterSearch')}
            value={queryText}
            maxLength={100}
            onChange={event => { void navigation.replace({ ...destination, search: event.target.value }); }}
            onKeyDown={event => { if (event.key === 'Escape' && queryText) void navigation.replace({ ...destination, search: '' }); }}
            onClear={() => { void navigation.replace({ ...destination, search: '' }); }}
            clearLabel={t('Common.clear')}
          />
        </div>
      </header>

      <ScrollArea
        viewportRef={viewport}
        className="min-h-0 flex-1"
        contentClassName="mx-auto w-full max-w-[1480px] space-y-5 px-[22px] pb-8 pt-2"
      >
        <CharacterTopicsRail
          topics={topics}
          selectedTopicId={selectedTopicId}
          topicsFailed={topicsQuery.isError}
          offline={offline}
          onTopicChange={handleTopicChange}
          onRetryTopics={() => { void topicsQuery.refetch(); }}
        />

        {tooLong ? (
          <InlineAlert tone="warning">{t('runtimeConfig.partners.searchLimit')}</InlineAlert>
        ) : catalog.initialLoading ? (
          <LoadingSkeleton lines={5} />
        ) : catalog.initialUnavailable ? (
          <InlineAlert
            tone="warning"
            action={<Button onClick={() => { void catalog.query.refetch(); }}>{t('Common.retry')}</Button>}
          >
            {t('runtimeConfig.partners.charactersUnavailable')}
          </InlineAlert>
        ) : (
          <>
            {catalog.offline ? (
              <InlineAlert tone="warning">{t('runtimeConfig.partners.charactersOffline')}</InlineAlert>
            ) : null}

            {!hasActiveFilter && items.length > 0 ? (
              <CharacterEncounterStrip
                encounterItem={encounterItem}
                previewItems={items}
                canShuffle={items.length > 1}
                onPickRandom={handlePickRandom}
                onDismiss={() => {
                  stopCharacterVoicePreview();
                  setEncounterKey(null);
                }}
                onOpenCharacter={handleOpenCharacter}
              />
            ) : hasActiveFilter ? (
              <div
                data-testid="explore-character-active-filters"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3.5 py-2 text-xs"
              >
                <NimiText role="caption" className="text-[var(--nimi-text-secondary)]">
                  {t('WorldDetail.discovery.peopleCount', { count: totalCount })}
                </NimiText>
                <button
                  type="button"
                  data-testid="explore-character-reset-filters"
                  onClick={handleResetFilters}
                  className="rounded-full bg-[var(--nimi-surface-panel)] px-3 py-1 text-xs font-semibold text-[var(--nimi-text-primary)] transition-colors hover:bg-[var(--nimi-surface-active)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
                >
                  {t('runtimeConfig.partners.resetFilters')}
                </button>
              </div>
            ) : null}

            {items.length ? (
              <CharacterMasonryGallery
                items={items}
                hideWorldBadge={Boolean(selectedWorldId)}
                onOpenCharacter={handleOpenCharacter}
              />
            ) : (
              <EmptyState title={t('runtimeConfig.partners.noCharacters')} />
            )}

            {catalog.query.isFetchNextPageError ? (
              <InlineAlert
                tone="warning"
                action={(
                  <Button size="sm" tone="secondary" onClick={() => { void catalog.query.fetchNextPage(); }}>
                    {t('Common.retry')}
                  </Button>
                )}
              >
                {t('runtimeConfig.partners.moreFailed')}
              </InlineAlert>
            ) : null}

            {catalog.query.hasNextPage ? (
              <div ref={loadMoreSentinel} className="flex min-h-10 items-center justify-center py-2" data-testid="explore-characters-load-more">
                <Button
                  tone="secondary"
                  size="sm"
                  disabled={catalog.offline || catalog.query.isFetchingNextPage}
                  loading={catalog.query.isFetchingNextPage}
                  onClick={() => { void catalog.query.fetchNextPage(); }}
                >
                  {t('runtimeConfig.partners.loadMore')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </ScrollArea>
    </div>
  );
}

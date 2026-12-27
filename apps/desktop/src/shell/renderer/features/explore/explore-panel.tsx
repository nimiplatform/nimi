import { useState, useEffect, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { useAppStore, useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useHomeListPosition } from '../../app-shell/providers/use-home-list-position.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import {
  DesktopStageContent,
  DesktopUnifiedStageLayout,
} from '../../components/desktop-unified-stage-shell.js';
import {
  CharacterTopicsRail, CharacterWorldFilterPopover, ExploreCharacterResults,
  ExplorePagination, ExploreRefreshNotice, ExploreCatalogHeader, ExploreProvider, ExploreSectionNav, characterDiscoveryQuery, selectExploreCharacters,
  selectWorldCatalogWorlds, useExploreSearch, type ExploreDiscoveryViewId,
} from '@nimiplatform/home-shell-ui/explore';
import type { ExploreSectionId } from './explore-section-nav.js';
import { useExploreCatalogQuery } from './explore-catalog-query.js';
import { readCharacterCatalog, type CharacterCatalogItem } from './character-catalog-data.js';
import { stopCharacterVoicePreview } from '@nimiplatform/home-shell-ui/explore';
import { createRealmWorldData } from '../world/data/realm-world-data.js';
import { WorldCatalogContent, type WorldCatalogPaging } from '../world/world-list.js';
import { useWorldAtlasLeadWorlds } from '../world/world-atlas-data.js';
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
  return (
    <DesktopUnifiedStageLayout data-testid="panel:explore">
      {characters
        ? <CharacterDiscovery headerLeading={headerNav} />
        : <WorldDiscovery headerLeading={headerNav} headerTrailing={null} />}
    </DesktopUnifiedStageLayout>
  );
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
  const query = useExploreSearch(worldSearchText);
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
    refreshFailed={!favoritesSelected && catalog.refreshFailed}
    worlds={favoritesSelected ? favorites.worlds : worlds}
    pendingLeadIds={catalog.accessDenied ? undefined : spotlight.pendingIds}
    leadWorlds={catalog.accessDenied ? [] : spotlight.worlds}
    spotlightLoading={!catalog.accessDenied && spotlight.loading}
    spotlightError={!catalog.accessDenied && spotlight.error} onRetrySpotlight={spotlight.retry}
    paging={favoritesSelected ? { totalCount: favorites.worlds.length, hasMore: false, loadingMore: false, loadMoreFailed: false, offlineIncomplete: favorites.offline && favorites.worlds.length > 0, onLoadMore() {} } : paging}
    topics={topics.data ?? []} topicId={topicId} onTopicChange={setTopic} topicsFailed={topics.isError} onRetryTopics={() => { void topics.refetch(); }}
    searchQuery={worldSearchText} onSearchQueryChange={worldSearch => { void navigation.replace({ ...destination, worldSearch }); }} />;
}

function CharacterDiscovery({ headerLeading }: { headerLeading: ReactNode }) {
  const { t, i18n } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const destination = useHomeDestination();
  const navigation = useHomeNavigation();
  const realmBaseUrl = useAppStore(state => state.runtimeDefaults?.realm.realmBaseUrl ?? '');
  const accountId = useAppStore(state => state.auth.user?.id ?? '');
  const bootstrapReady = useAppStore(state => state.bootstrapReady);
  const offline = useAppStore(state => state.offlineTier !== 'L0');
  const realmWorldData = useMemo(() => createRealmWorldData(bindings.sdk), [bindings.sdk]);
  const queryText = destination.search ?? '';
  const query = useExploreSearch(queryText);
  const selectedWorldId = destination.exploreWorldId ?? '';
  const selectedTopicId = destination.exploreTopicId ?? '';
  const tooLong = [...query].length > 100;
  const { diversify, limit } = characterDiscoveryQuery(query, selectedWorldId);
  const hasActiveFilter = Boolean(queryText.trim() || selectedWorldId || selectedTopicId);
  const [worldSearchText, setWorldSearchText] = useState('');
  const [pickedWorld, setPickedWorld] = useState<WorldListItem | null>(null);
  const debouncedWorldSearch = useExploreSearch(worldSearchText);
  const worldSearch = !offline && worldSearchText.trim() ? debouncedWorldSearch : '';
  const worldSearchPending = !offline && worldSearchText.trim() !== worldSearch;

  useEffect(() => {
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
        limit,
      },
    ),
    enabled: bootstrapReady && !tooLong,
    networkOffline: offline,
  });

  const items = useMemo(() => selectExploreCharacters(catalog.query.data?.pages ?? [], diversify),
    [catalog.query.data, diversify]);

  const totalCount = catalog.query.data?.pages[0]?.totalCount ?? 0;
  const viewport = useHomeListPosition(
    JSON.stringify(['characters', realmBaseUrl, accountId, query, selectedWorldId, selectedTopicId]),
    !catalog.initialLoading,
  );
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

  const header = (
    <ExploreCatalogHeader view="characters" navigation={headerLeading}
      count={!catalog.initialLoading && !catalog.initialUnavailable && !tooLong ? totalCount : undefined}
      value={queryText} onChange={search => { void navigation.replace({ ...destination, search }); }}
      tools={showWorldFilter ? (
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
            loadError={worldCatalog.initialUnavailable || worldCatalog.refreshFailed}
            loadMoreError={worldCatalog.query.isFetchNextPageError}
            onSelectWorld={handleWorldSelect}
            onLoadMore={() => { void worldCatalog.query.fetchNextPage(); }}
            onRetry={() => {
              if (worldCatalog.query.isFetchNextPageError) void worldCatalog.query.fetchNextPage();
              else void worldCatalog.query.refetch();
            }}
          />
        ) : null}
    />
  );

  return (
    <ExploreProvider locale={i18n.language.startsWith('zh') ? 'zh' : 'en'}
      worldTarget={worldId => ({ open: () => { void navigation.push({ id: 'world-detail', worldId }); } })}>
      <DesktopStageContent data-testid="explore-character-discovery" className="character-discovery-surface"
        header={header} scrollRef={viewport} contentClassName="space-y-5">
        <div data-nimi-density="regular" className="space-y-5">
          <CharacterTopicsRail topics={topics} selectedTopicId={selectedTopicId} topicsFailed={topicsQuery.isError}
            offline={offline} onTopicChange={handleTopicChange} onRetryTopics={() => { void topicsQuery.refetch(); }} />
          {catalog.offline && !catalog.initialUnavailable ? (
            <InlineAlert tone="warning">{t('runtimeConfig.partners.charactersOffline')}</InlineAlert>
          ) : null}
          {catalog.refreshFailed ? (
            <ExploreRefreshNotice locale={i18n.language.startsWith('zh') ? 'zh' : 'en'} retry={() => { void catalog.query.refetch(); }} />
          ) : null}
          <ExploreCharacterResults items={items} totalCount={totalCount} filtered={hasActiveFilter}
            selectedWorldId={selectedWorldId} onReset={handleResetFilters}
            characterTarget={item => ({ open: () => handleOpenCharacter(item) })}
            loading={!tooLong && catalog.initialLoading}
            problem={tooLong ? <InlineAlert tone="warning">{t('runtimeConfig.partners.searchLimit')}</InlineAlert>
              : catalog.initialUnavailable ? (
                <InlineAlert tone="warning" action={<Button onClick={() => { void catalog.query.refetch(); }}>{t('Common.retry')}</Button>}>
                  {t('runtimeConfig.partners.charactersUnavailable')}
                </InlineAlert>
              ) : null}
            footer={catalog.query.isFetchNextPageError ? (
              <InlineAlert tone="warning" action={(
                <Button size="sm" tone="secondary" onClick={() => { void catalog.query.fetchNextPage(); }}>
                  {t('Common.retry')}
                </Button>
              )}>
                {t('runtimeConfig.partners.moreFailed')}
              </InlineAlert>
            ) : catalog.query.hasNextPage && !catalog.refreshFailed ? (
              <ExplorePagination view="characters" key={JSON.stringify([query, selectedWorldId, selectedTopicId, items.length])}
                disabled={catalog.offline} loading={catalog.query.isFetchingNextPage}
                onLoadMore={() => { void catalog.query.fetchNextPage(); }} />
            ) : null} />
        </div>
      </DesktopStageContent>
    </ExploreProvider>
  );
}

import * as React from 'react';
import type { ReactNode } from 'react';
import { Button, EmptyState, LoadingSkeleton, NimiText } from '@nimiplatform/kit/ui';
import { WorldsLoadingSkeleton } from './loading.js';
import { WorldAlbumCard, WorldAtlasHero, WorldDiscoveryCard, type WorldAtlasTopic } from './world-atlas.js';
import { selectWorldDiscoverySlots, selectWorldSpotlight, type ExploreWorldItem } from './catalog-model.js';
import { WorldTopicsRail } from './world-topics-rail.js';
import { useExplore } from './presentation.js';
import { exploreCopy } from './copy.js';

export function WorldsLoadError({ embedded = false, offline = false, onRetry }: {
  embedded?: boolean; offline?: boolean; onRetry?: () => void;
}) {
  const copy = exploreCopy(useExplore().locale);
  return <EmptyState className={embedded ? 'min-h-[220px]' : 'h-full'} title={offline ? copy.searchUnavailableOffline : copy.loadError} action={onRetry ? <Button tone="secondary" size="sm" onClick={onRetry}>{copy.refresh}</Button> : undefined} />;
}

export function ExploreWorldGallery({ worlds, searchQuery, footer, problem, topics = [], topicId = '', onTopicChange, loading = false, error = false, offline = false, onRetry, favorites = false, onFavoritesSelect, favoritesUnavailable, favoritesNote, favoritesPartialError = false, leadWorlds = [], pendingLeadIds = new Set(), spotlightLoading = false, spotlightError = false, onRetrySpotlight }: {
  worlds: ExploreWorldItem[]; footer?: ReactNode; problem?: ReactNode;
  topics?: readonly WorldAtlasTopic[]; topicId?: string; onTopicChange?: (value: string) => void;
  searchQuery?: string;
  loading?: boolean; error?: boolean; offline?: boolean; onRetry?: () => void;
  favorites?: boolean; onFavoritesSelect?: () => void; favoritesUnavailable?: string; favoritesNote?: string; favoritesPartialError?: boolean;
  leadWorlds?: ExploreWorldItem[]; pendingLeadIds?: ReadonlySet<string>; spotlightLoading?: boolean; spotlightError?: boolean; onRetrySpotlight?: () => void;
}) {
  const { locale, spotlightPosition } = useExplore();
  const copy = exploreCopy(locale);
  const query = searchQuery ?? '';
  const browse = !query.trim() && !topicId && !favorites;
  const spotlightWorlds = browse ? selectWorldSpotlight(worlds, leadWorlds, pendingLeadIds) : [];
  const { slots: discoverySlots, waitingForSpotlight } = browse
    ? selectWorldDiscoverySlots(worlds, leadWorlds, pendingLeadIds, new Set(spotlightWorlds.map(world => world.id)))
    : { slots: [], waitingForSpotlight: false };
  const hasCards = browse ? discoverySlots.length > 0 : worlds.length > 0;
  const selectedTopic = topics.find((topic) => topic.id === topicId);
  const topicTitle = (topic: WorldAtlasTopic) => locale === 'zh' ? topic.title : topic.titleEn;
  const title = favorites ? copy.favoritesTitle
    : query.trim() ? copy.searchResults : selectedTopic ? topicTitle(selectedTopic) : copy.exploreMore;
  const empty = query.trim() ? copy.noSearchResults
    : favorites ? copy.empty : topicId ? copy.noTopicWorlds : copy.noWorlds;
  return (
    <div data-nimi-density="regular">
      {browse && (spotlightWorlds.length > 0 ? (
        <WorldAtlasHero key={spotlightPosition?.entry} worlds={spotlightWorlds} topics={topics} />
      ) : spotlightLoading ? (
        <div className="world-atlas-hero" aria-busy="true">
          <div className="world-atlas-hero-art"><LoadingSkeleton lines={5} label={copy.loading} /></div>
        </div>
      ) : spotlightError ? <WorldsLoadError embedded offline={offline} onRetry={onRetrySpotlight} /> : null)}
      {onTopicChange ? (
        <WorldTopicsRail
          topics={topics}
          selectedTopicId={topicId}
          allLabel={copy.allTopics}
          onTopicChange={onTopicChange}
          favorites={favorites}
          onFavoritesSelect={onFavoritesSelect}
          testId="world-atlas-topic-filters"
          className="world-atlas-filters-rail"
        />
      ) : null}
      {favoritesUnavailable ? <EmptyState title={favoritesUnavailable} /> : error ? (
        problem ?? <WorldsLoadError embedded offline={offline} onRetry={onRetry} />
      ) : (loading || waitingForSpotlight) && !discoverySlots.length ? (
        <WorldsLoadingSkeleton locale={locale} embedded />
      ) : (
        <>
          <section className={`world-atlas-section${browse ? ' world-discovery-section' : ''}`}
            aria-label={favorites ? copy.favoritesTitle : browse ? copy.exploreMore : copy.allWorlds}>
            <div className="world-atlas-section-heading">
              <div>
                <h2>{title}</h2>
                {favorites ? <NimiText role="caption">{favoritesNote ?? copy.localOnly}</NimiText> : null}
              </div>
            </div>
            {favoritesPartialError ? (
              <div className="mb-4 flex items-center gap-3" role="status">
                <NimiText role="helper">{copy.partialError}</NimiText>
                {!offline ? <Button tone="secondary" size="sm" onClick={onRetry}>{copy.refresh}</Button> : null}
              </div>
            ) : null}
            {!hasCards && !spotlightWorlds.length ? (
              <EmptyState title={empty} description={favorites && !query.trim() ? copy.emptyBody : undefined} />
            ) : browse ? (
              <div className="world-discovery-grid">
                {discoverySlots.map(({ id, world }) => world
                  ? <WorldDiscoveryCard key={id} world={world} topics={topics} />
                  : <div key={id} className="world-discovery-placeholder" aria-hidden="true"><span className="world-atlas-image" /></div>)}
              </div>
            ) : (
              <div className="world-atlas-grid">
                {worlds.map(world => <WorldAlbumCard key={world.id} world={world} topics={topics} viewKey={`all:${world.id}`} />)}
              </div>
            )}
          </section>
          {!waitingForSpotlight && footer}
        </>
      )}
    </div>
  );
}

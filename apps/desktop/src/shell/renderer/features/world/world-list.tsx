import type { ReactNode } from 'react';
import { useHomeListPosition } from '../../app-shell/providers/use-home-list-position.js';
import { useTranslation } from 'react-i18next';
import { Button, NimiText } from '@nimiplatform/kit/ui';
import {
  DesktopStageContent,
  DesktopUnifiedStageLayout,
} from '../../components/desktop-unified-stage-shell.js';
import { ExploreCatalogHeader, ExploreRefreshNotice, ExplorePagination, ExploreProvider, ExploreWorldGallery, type WorldAtlasTopic } from '@nimiplatform/home-shell-ui/explore';
import { useDesktopReducedMotion } from '../../ui/motion/desktop-motion.js';
import { useHomeEntryKey, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import type { WorldListItem } from './world-list-model.js';

export type WorldCatalogPaging = {
  totalCount: number; hasMore: boolean; loadingMore: boolean; loadMoreFailed: boolean;
  offlineIncomplete: boolean; onLoadMore: () => void;
};

export function WorldCatalogContent({ worlds, paging, embedded = false, searchQuery, onSearchQueryChange, railFlap, headerLeading, headerTrailing, topics = [], topicId = '', onTopicChange, topicsFailed = false, onRetryTopics, loading = false, error = false, offline = false, refreshFailed = false, onRetry, favorites = false, onFavoritesSelect, favoritesUnavailable, favoritesPartialError = false, leadWorlds = [], pendingLeadIds = new Set(), spotlightLoading = false, spotlightError = false, onRetrySpotlight }: {
  worlds: WorldListItem[]; paging: WorldCatalogPaging; embedded?: boolean;
  topics?: readonly WorldAtlasTopic[]; topicId?: string; onTopicChange?: (value: string) => void; topicsFailed?: boolean; onRetryTopics?: () => void;
  searchQuery?: string; onSearchQueryChange?: (value: string) => void; railFlap?: ReactNode;
  headerLeading?: ReactNode; headerTrailing?: ReactNode;
  loading?: boolean; error?: boolean; offline?: boolean; refreshFailed?: boolean; onRetry?: () => void;
  favorites?: boolean; onFavoritesSelect?: () => void; favoritesUnavailable?: string; favoritesPartialError?: boolean;
  leadWorlds?: WorldListItem[]; pendingLeadIds?: ReadonlySet<string>; spotlightLoading?: boolean; spotlightError?: boolean; onRetrySpotlight?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const query = searchQuery ?? '';
  const navigation = useHomeNavigation();
  const entry = useHomeEntryKey();
  const reducedMotion = useDesktopReducedMotion();
  const viewport = useHomeListPosition(JSON.stringify(['worlds', topicId, query, favorites]), !error && (!loading || worlds.length > 0 || leadWorlds.length > 0));
  const header = (
    <ExploreCatalogHeader view="worlds" navigation={headerLeading ?? <h1>{t('World.title')}</h1>}
      count={!loading && !error && !favoritesUnavailable ? paging.totalCount : undefined}
      tools={topicsFailed ? <Button tone="secondary" size="sm" onClick={onRetryTopics}>{t('World.retryTopics')}</Button> : null}
      value={query} onChange={value => onSearchQueryChange?.(value)} trailing={<>{railFlap}{headerTrailing}</>} />
  );
  const stageContent = (
    <DesktopStageContent
      data-testid="world-atlas-gallery"
      className="world-atlas"
      header={header}
      scrollRef={viewport}
      viewportClassName="world-atlas-viewport"
      contentClassName="world-atlas-body"
    >
      {refreshFailed && onRetry ? (
        <ExploreRefreshNotice locale={i18n.language.startsWith('zh') ? 'zh' : 'en'} retry={onRetry} />
      ) : null}
      <ExploreWorldGallery worlds={worlds} searchQuery={query} topics={topics} topicId={topicId}
        onTopicChange={onTopicChange} loading={loading} error={error} offline={offline} onRetry={onRetry}
        favorites={favorites} onFavoritesSelect={onFavoritesSelect} favoritesPartialError={favoritesPartialError}
        favoritesUnavailable={favoritesUnavailable ? t(favoritesUnavailable) : undefined}
        leadWorlds={leadWorlds} pendingLeadIds={pendingLeadIds} spotlightLoading={spotlightLoading}
        spotlightError={spotlightError} onRetrySpotlight={onRetrySpotlight}
        footer={paging.offlineIncomplete ? <NimiText role="helper" className="mt-4 text-center" aria-live="polite">{t('World.atlas.offlineIncomplete')}</NimiText> : paging.hasMore && !refreshFailed ? (
          paging.loadMoreFailed ? (
            <div data-testid="world-catalog-load-more" className="mt-6 flex flex-col items-center gap-2">
              <NimiText role="helper" className="text-[var(--nimi-status-danger)]" aria-live="polite">{t('World.atlas.loadMoreError')}</NimiText>
              <Button tone="secondary" disabled={offline} onClick={paging.onLoadMore}>{t('WorldDetail.paper.gallery.retry')}</Button>
            </div>
          ) : (
            <ExplorePagination key={JSON.stringify([query, topicId, worlds.length])} view="worlds"
              disabled={offline || loading} loading={paging.loadingMore} onLoadMore={paging.onLoadMore} />
          )
        ) : null} />
    </DesktopStageContent>
  );
  return (
    <ExploreProvider spotlightPosition={{ owner: navigation, entry }} locale={i18n.language.startsWith('zh') ? 'zh' : 'en'} reducedMotion={reducedMotion}
      worldTarget={worldId => ({ open: () => { void navigation.push({ id: 'world-detail', worldId }); } })}>
      {embedded ? stageContent : <DesktopUnifiedStageLayout>{stageContent}</DesktopUnifiedStageLayout>}
    </ExploreProvider>
  );
}

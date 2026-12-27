import { ExploreWorldPeopleMore } from '@nimiplatform/home-shell-ui/explore';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '@nimiplatform/kit/ui';
import { formatNum } from './world-detail-template-model.js';
import type { WorldPeopleCatalogState } from './world-detail-types.js';

// Shown in place of the people list until the first page of the current query is ready: a
// loading, offline or failed first page is never presented as an empty World.
export function PeopleCatalogFirstPageStatus({ catalog }: { readonly catalog: WorldPeopleCatalogState }) {
  const { t } = useTranslation();
  if (catalog.status === 'partial') return <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-[var(--nimi-text-secondary)]">
    <span>{t('runtimeConfig.partners.peoplePartial')}</span>
    {catalog.canRetryFirstPage ? <Button tone="secondary" size="sm" onClick={catalog.onRetry}>{t('WorldDetail.paper.gallery.retry')}</Button> : null}
  </div>;
  if (catalog.status === 'offline') {
    // The page is waiting for the connection and loads by itself once it returns.
    return (
      <EmptyState
        data-testid="world-people-catalog-offline"
        role="status"
        title={t('WorldDetail.paper.gallery.peopleWaitingForNetwork')}
        style={{ margin: '36px 20px' }}
      />
    );
  }
  if (catalog.status === 'loading') {
    return (
      <EmptyState
        data-testid="world-people-catalog-loading"
        title={t('WorldDetail.paper.gallery.loadingPeople')}
        style={{ margin: '36px 20px' }}
      />
    );
  }
  if (catalog.status === 'error') {
    return (
      <EmptyState
        data-testid="world-people-catalog-error"
        role="alert"
        title={catalog.offline ? t('WorldDetail.paper.gallery.loadFailedOffline') : t('WorldDetail.paper.gallery.loadFailed')}
        action={(
          <Button tone="secondary" size="sm" onClick={catalog.onRetry}>
            {t('WorldDetail.paper.gallery.retry')}
          </Button>
        )}
        style={{ margin: '36px 20px' }}
      />
    );
  }
  return null;
}

// The next-page control. A failed, offline or waiting next page keeps the loaded people and
// states why nothing more arrived; the list never ends while the catalog still has more.
export function PeopleCatalogMoreControl({
  catalog,
  loadedCount,
}: {
  readonly catalog: WorldPeopleCatalogState;
  readonly loadedCount: number;
}) {
  const { t, i18n } = useTranslation();
  if ((catalog.status !== 'ready' && catalog.status !== 'partial') || !catalog.hasMore) {
    return null;
  }
  const failedOffline = catalog.loadMoreFailed && catalog.offline;
  return (
    <ExploreWorldPeopleMore
      locale={i18n.language.startsWith('zh') ? 'zh' : 'en'}
      counts={catalog.status === 'ready' ? { loaded: formatNum(loadedCount), total: formatNum(catalog.totalCount) } : undefined}
      loading={catalog.loadingMore} disabled={catalog.loadMorePaused} onLoadMore={catalog.onLoadMore}
      label={catalog.loadMoreFailed ? t('WorldDetail.paper.gallery.retry')
        : catalog.status === 'partial' ? t('runtimeConfig.partners.loadMore') : undefined}
      notice={catalog.loadMorePaused ? (
        <span role="status" className="text-xs text-[var(--nimi-text-secondary)]">
          {t('WorldDetail.paper.gallery.loadMoreWaiting')}
        </span>
      ) : catalog.loadMoreFailed ? (
        <span role="status" className="text-xs text-[var(--nimi-status-danger)]">
          {failedOffline ? t('WorldDetail.paper.gallery.loadMoreOffline') : t('WorldDetail.paper.gallery.loadMoreError')}
        </span>
      ) : null}
    />
  );
}

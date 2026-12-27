import * as React from 'react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { Button, InlineAlert, LoadingSkeleton } from '@nimiplatform/kit/ui';
import { useExplore } from './presentation.js';
import { exploreCopy } from './copy.js';
import type { ExploreDiscoveryViewId } from './header.js';

export function ExplorePagination({ view, loading, disabled, onLoadMore }: {
  view: ExploreDiscoveryViewId;
  loading: boolean;
  disabled?: boolean;
  onLoadMore: () => void;
}) {
  const { locale } = useExplore();
  const copy = exploreCopy(locale);
  const sentinel = useRef<HTMLDivElement>(null);
  const loadMore = useEffectEvent(onLoadMore);
  useEffect(() => {
    const node = sentinel.current;
    const root = node?.closest<HTMLElement>('.home-stage-scroll-viewport');
    if (!root || !node || loading || disabled || typeof IntersectionObserver === 'undefined') return;
    let requested = false;
    const observer = new IntersectionObserver(entries => {
      if (requested || !entries.some(entry => entry.isIntersecting)) return;
      requested = true;
      observer.disconnect();
      loadMore();
    }, { root, rootMargin: '0px 0px ' + Math.max(root.clientHeight, 320) + 'px 0px' });
    observer.observe(node);
    return () => { requested = true; observer.disconnect(); };
  }, [disabled, loading]);
  const characters = view === 'characters';
  return (
    <div ref={sentinel} className="mt-6 flex min-h-10 flex-col items-center justify-center gap-2"
      data-testid={characters ? 'explore-characters-load-more' : 'world-catalog-load-more'} aria-busy={loading}>
      {loading ? (
        <div className="w-full" role="status">
          <span className="sr-only">{locale === 'zh' ? (characters ? '正在加载更多角色…' : copy.loading) : 'Loading more…'}</span>
          <div className={characters ? 'grid grid-cols-2 gap-4 sm:grid-cols-4' : 'world-discovery-grid'} aria-hidden="true">
            {Array.from({ length: characters ? 4 : 3 }, (_, i) => <LoadingSkeleton key={i} lines={3} label="" />)}
          </div>
        </div>
      ) : (
        <Button type="button" size="sm" tone="secondary" disabled={disabled} onClick={onLoadMore}>
          {locale === 'zh' ? '加载更多' : 'Load more'}
        </Button>
      )}
    </div>
  );
}

export function ExploreRefreshNotice({ locale, retry }: { locale: 'zh' | 'en'; retry: () => void }) {
  return (
    <InlineAlert tone="warning" action={<Button type="button" tone="secondary" size="sm" onClick={retry}>
      {locale === 'zh' ? '重试' : 'Try again'}
    </Button>}>
      {locale === 'zh' ? '更新探索内容失败，仍显示上次加载的内容。'
        : 'Could not refresh Explore. Showing previously loaded content.'}
    </InlineAlert>
  );
}

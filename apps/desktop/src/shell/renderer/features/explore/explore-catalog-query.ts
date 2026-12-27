import { useInfiniteQuery } from '@tanstack/react-query';
import { asNimiError, isRealmOfflineErrorLike } from '@nimiplatform/sdk/types';
import type { RealmCatalogPage } from '../world/data/realm-world-data.js';

export function exploreAccessDenial(error: unknown) {
  if (!error) return undefined;
  const failure = asNimiError(error);
  const status = failure.details?.status;
  return status === 401 || status === 403 || status === 404 || status === 410 ? failure : undefined;
}

// A transport failure keeps accepted pages. TanStack's paused first request
// has no error and is still pending, so it needs an explicit offline projection.
export function useExploreCatalogQuery<T>(input: {
  queryKey: readonly unknown[];
  loadPage: (cursor: string | null) => Promise<RealmCatalogPage<T>>;
  enabled: boolean;
  networkOffline: boolean;
  staleTime?: number;
}) {
  const query = useInfiniteQuery({
    queryKey: input.queryKey,
    queryFn: async ({ pageParam, signal, client, queryKey }) => {
      try {
        return await input.loadPage(pageParam);
      } catch (error) {
        // Evict the denied pages themselves. Masking the current render would
        // let a retry reuse the old cursor or reveal rows from the stale cache.
        if (!signal.aborted && exploreAccessDenial(error)) {
          client.getQueryCache().find({ queryKey, exact: true })?.setState({ data: undefined, dataUpdatedAt: 0 });
        }
        throw error;
      }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: input.enabled,
    staleTime: input.staleTime,
    retry: false,
  });
  const offline = input.networkOffline || query.isPaused || isRealmOfflineErrorLike(query.error);
  return {
    query,
    offline,
    accessDenied: Boolean(exploreAccessDenial(query.error)),
    refreshFailed: Boolean(query.data && query.isRefetchError && !query.isFetchNextPageError && !offline),
    initialLoading: !query.data && query.isPending && !offline,
    initialUnavailable: !query.data && (query.isError || offline),
  };
}

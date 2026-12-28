import { useEffect, useMemo, useRef, useState } from 'react';
import { continueStorefront, readDirectoryListing } from '@nimiplatform/storefront-ui';
import type { StorefrontFilters, StorefrontHome, StorefrontPage } from '@nimiplatform/storefront-ui/core';
import { useAccountCatalogCache } from '../shared/catalog-cache.js';
import { publicStorefrontDirectory as api } from '../shared/storefront.js';

export function useAccountAppHome() {
  const cache = useAccountCatalogCache();
  const [homeRetry, setHomeRetry] = useState(0);

  const homeQuery = useMemo(() => ({
    cache, entry: cache.readHome(),
  }), [cache, homeRetry]);
  const [homeResult, setHomeResult] = useState<{ query: typeof homeQuery; value: StorefrontHome }>();
  const [failedHome, setFailedHome] = useState<typeof homeQuery>();
  const home = homeResult?.query === homeQuery ? homeResult.value : homeQuery.entry?.value;
  const homeError = failedHome === homeQuery;

  useEffect(() => {
    if (homeQuery.entry?.fresh) return;
    const abort = new AbortController();
    api.home(abort.signal)
      .then((value) => {
        if (abort.signal.aborted) return;
        homeQuery.cache.writeHome(value);
        setHomeResult({ query: homeQuery, value });
        setFailedHome(undefined);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailedHome(homeQuery);
      });
    return () => abort.abort();
  }, [homeQuery]);

  return {
    cache, home, homeError,
    refreshing: !homeQuery.entry?.fresh && homeResult?.query !== homeQuery && !homeError,
    refreshHome: () => {
      cache.invalidateDirectory();
      setHomeRetry(t => t + 1);
    },
  };
}

export function useAccountAppDirectory(filters: StorefrontFilters) {
  const { cache, home, homeError, refreshHome, refreshing } = useAccountAppHome();
  const [listRetry, setListRetry] = useState(0);
  const pageRequest = useRef<AbortController | null>(null);
  const filterKey = JSON.stringify({ ...filters, q: filters.q?.trim() || undefined });
  const query = useMemo(() => {
    const params = JSON.parse(filterKey) as StorefrontFilters;
    return { cache, params, entry: cache.readPage(params) };
  }, [cache, filterKey, listRetry]);
  const [listing, setListing] = useState<{
    query: typeof query;
    page?: StorefrontPage;
    status: 'ready' | 'more' | 'refresh-error' | 'more-error';
  }>();
  const current = listing?.query === query ? listing : undefined;
  const currentPage = current?.page ?? query.entry?.value;
  const more = current?.status === 'more';
  const listError = current?.status === 'refresh-error';
  const loading = !current && !query.entry?.fresh;

  useEffect(() => {
    const abort = new AbortController();
    let delay: number | undefined;
    if (!query.entry?.fresh) {
      delay = window.setTimeout(() => {
        readDirectoryListing(api, query.params, abort.signal, query.entry?.value)
          .then((page) => {
            if (abort.signal.aborted) return;
            query.cache.writePage(query.params, page);
            setListing({ query, page, status: 'ready' });
          })
          .catch(() => {
            if (!abort.signal.aborted) setListing({ query, status: 'refresh-error' });
          });
      }, query.params.q ? 160 : 0);
    }
    return () => {
      window.clearTimeout(delay);
      abort.abort();
      pageRequest.current?.abort();
      pageRequest.current = null;
    };
  }, [query]);

  const loadMore = async () => {
    if (loading || !currentPage?.next || pageRequest.current) return;
    const abort = new AbortController();
    pageRequest.current = abort;
    setListing({ query, page: currentPage, status: 'more' });
    try {
      const { value: page } = await continueStorefront(api, query.params, currentPage, abort.signal);
      if (abort.signal.aborted) return;
      cache.writePage(query.params, page);
      setListing({ query, page, status: 'ready' });
    } catch {
      if (!abort.signal.aborted) setListing({ query, page: currentPage, status: 'more-error' });
    } finally {
      if (pageRequest.current === abort) pageRequest.current = null;
    }
  };

  function retry() {
    if (homeError) refreshHome();
    if (listError) setListRetry(t => t + 1);
  }
  function refresh() {
    refreshHome();
    cache.invalidateDirectory(query.params);
    setListRetry(t => t + 1);
  }
  const revisionMismatch = Boolean(home && currentPage && home.revision !== currentPage.revision);
  return {
    // Avoid mixing a new page with shelves from a retired directory revision.
    taxonomy: home?.taxonomy,
    home: revisionMismatch ? undefined : home,
    revisionMismatch: revisionMismatch && !loading && !refreshing,
    page: currentPage,
    loading,
    listError,
    homeError,
    retry,
    refresh,
    more: currentPage?.next && !loading && !listError
      ? { loading: more, failed: current?.status === 'more-error', load: loadMore }
      : undefined,
  };
}

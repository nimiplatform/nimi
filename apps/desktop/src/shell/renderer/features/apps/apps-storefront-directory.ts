import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import type { StorefrontDetail, StorefrontHome, StorefrontPage } from '@nimiplatform/storefront-ui/core';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';
import type { UnifiedDirectoryState } from './store/apps-store-view.js';

// The main process validates the server response before it crosses this IPC boundary.
export const homeStorefrontDirectory: StorefrontDirectory = {
  home: () => invokeChecked('storefront_read_home', {}, (value) => value as StorefrontHome),
  list: (filters) => invokeChecked('storefront_list_catalog', filters, (value) => value as StorefrontPage),
  detail: (slug) => invokeChecked('storefront_read_detail', { slug }, (value) => value as StorefrontDetail),
};

export function useAppsStorefrontDirectory(api: StorefrontDirectory) {
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ['desktop', 'apps-storefront-directory'],
    // Keep the complete directory for this session and revalidate it on each visit.
    gcTime: Infinity,
    refetchOnMount: 'always',
    networkMode: 'always',
    retry: false,
    queryFn: async ({ signal }) => {
      const [home, firstPage] = await Promise.all([
        api.home(signal).catch(() => null),
        api.list({ limit: 50 }, signal),
      ]);
      const revision = home?.revision ?? firstPage.revision;
      const products: StorefrontPage['products'] = [];
      const cursors = new Set<string>();
      const ids = new Set<string>();
      const slugs = new Set<string>();
      let page = firstPage;
      for (;;) {
        signal.throwIfAborted();
        if (page.revision !== revision) throw new Error('Storefront changed during pagination');
        for (const product of page.products) {
          if (ids.has(product.app_id) || slugs.has(product.slug)) throw new Error('Duplicate storefront product');
          ids.add(product.app_id);
          slugs.add(product.slug);
          products.push(product);
        }
        if (!page.next) break;
        if (cursors.has(page.next)) throw new Error('Repeated storefront cursor');
        cursors.add(page.next);
        page = await api.list({ limit: 50, after: page.next }, signal);
      }
      return { home, products };
    },
  });
  const refreshFailed = isError && !isFetching;
  const directory = useMemo<UnifiedDirectoryState>(() => ({
    api,
    status: data ? 'loaded' : isError ? 'unavailable' : 'loading',
    home: data?.home ?? null,
    products: data?.products ?? [],
    refreshFailed: Boolean(data) && refreshFailed,
  }), [api, data, isError, refreshFailed]);
  return { directory, refetch };
}

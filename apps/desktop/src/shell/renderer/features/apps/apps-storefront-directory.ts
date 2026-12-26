import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import type { StorefrontDetail, StorefrontFilters, StorefrontHome, StorefrontPage } from '@nimiplatform/storefront-ui/core';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';

// The main process validates responses. Preserve the directory's named
// outcomes when Electron wraps IPC errors in a shell error.
async function readDirectory<T>(command: string, payload: unknown): Promise<T> {
  try {
    return await invokeChecked(command, payload, value => value as T);
  } catch (error) {
    const message = (error as { details?: { rawMessage?: string } }).details?.rawMessage ?? String(error);
    const code = message.match(/storefront-(invalid-cursor|version-changed|not-found|product-mismatch)/u)?.[0];
    if (code) throw new Error(code, { cause: error });
    throw error;
  }
}

export const homeStorefrontDirectory: StorefrontDirectory = {
  home: () => readDirectory<StorefrontHome>('storefront_read_home', {}),
  list: filters => readDirectory<StorefrontPage>('storefront_list_catalog', filters),
  detail: (slug, _signal, version) => readDirectory<StorefrontDetail>('storefront_read_detail', { slug, version }),
};

// Keep a completed directory intact during revalidation. New searches and
// partially browsed lists continue to load one page at a time.
export async function readDirectoryListing(
  api: StorefrontDirectory,
  query: StorefrontFilters,
  signal: AbortSignal,
  complete: boolean,
): Promise<StorefrontPage> {
  const firstPage = await api.list(query, signal);
  const revision = firstPage.revision;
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
    if (!complete || !page.next) break;
    if (cursors.has(page.next)) throw new Error('Repeated storefront cursor');
    cursors.add(page.next);
    page = await api.list({ ...query, after: page.next }, signal);
  }
  return { ...page, products };
}

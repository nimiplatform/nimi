import { useStorefrontPreviews } from './card-preview.js';
import {
  storefrontText,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontFilters,
  type StorefrontHome,
  type StorefrontPage,
} from './core.js';
import type { DiscoveryApp } from './discovery.js';
import { AppIcon, appName, isChinese } from './presentation.js';

export interface StorefrontDirectory {
  home(signal: AbortSignal): Promise<StorefrontHome>;
  list(filters: StorefrontFilters, signal: AbortSignal): Promise<StorefrontPage>;
  detail(slug: string, signal: AbortSignal, version?: string): Promise<StorefrontDetail>;
}

// Rebuild the previously visible depth from one revision. A host may retain
// an unchanged suffix only when all its cards still have current evidence.
export async function readDirectoryListing(
  api: StorefrontDirectory,
  query: StorefrontFilters,
  signal: AbortSignal,
  previous?: StorefrontPage,
  canReuse?: (card: StorefrontCard) => boolean,
): Promise<StorefrontPage> {
  const firstPage = await api.list(query, signal);
  signal.throwIfAborted();
  const revision = firstPage.revision;
  if (previous && canReuse) {
    if (firstPage.revision !== previous.revision || !firstPage.next
      || firstPage.products.length >= previous.products.length
      || !firstPage.products.every((product, i) => product.app_id === previous.products[i]?.app_id)) {
      return firstPage;
    }
    const remaining = previous.products.slice(firstPage.products.length);
    if (remaining.every(canReuse)) {
      return { ...previous, products: [...firstPage.products, ...remaining] };
    }
  }
  const depth = previous?.next === null ? Infinity : previous?.products.length ?? 0;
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
    if (!page.next || products.length >= depth) break;
    if (cursors.has(page.next)) throw new Error('Repeated storefront cursor');
    cursors.add(page.next);
    page = await api.list({ ...query, after: page.next }, signal);
  }
  return { ...page, products };
}

// A cursor belongs to one filtered view. A changed view starts over with
// the same filters, and a failed request leaves the caller's page intact.
export async function continueStorefront(
  api: StorefrontDirectory,
  filters: StorefrontFilters,
  current: StorefrontPage,
  signal: AbortSignal,
): Promise<{ value: StorefrontPage; batch: StorefrontCard[] }> {
  let next: StorefrontPage | undefined;
  try {
    next = await api.list({ ...filters, after: current.next! }, signal);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'storefront-invalid-cursor')) throw error;
  }
  if (!next || current.revision !== next.revision) {
    signal.throwIfAborted();
    const { after: _cursor, ...firstPage } = filters;
    const first = await api.list(firstPage, signal);
    return { value: first, batch: first.products };
  }
  return { value: { ...next, products: [...current.products, ...next.products] }, batch: next.products };
}

type DiscoveryEntry = Pick<DiscoveryApp, 'onOpen' | 'detailHref' | 'quickOpen' | 'status' | 'muted'>;

/** Keep the directory's order and copy. A host supplies the current actions and local status only. */
export function useStorefrontDiscovery({
  api, language, products, home, visibleProduct, entryFor,
}: {
  api: StorefrontDirectory;
  language: string;
  products: readonly StorefrontCard[];
  home?: StorefrontHome | null;
  visibleProduct: (product: StorefrontCard) => boolean;
  entryFor: (product: StorefrontCard) => DiscoveryEntry;
}) {
  const previewFor = useStorefrontPreviews(api, language);
  function card(product: StorefrontCard): DiscoveryApp {
    return {
      id: product.app_id,
      name: appName(product, language),
      summary: storefrontText(product.taglines, language, product.default_locale)
        || storefrontText(product.summaries, language, product.default_locale),
      cover: product.media.capsule_wide,
      ...previewFor(product),
      accent: product.accent_color,
      defaultLocale: product.default_locale,
      icon: <AppIcon product={product} language={language} />,
      actionLabel: isChinese(language) ? '查看应用' : 'View app',
      ...entryFor(product),
    };
  }

  const features = (home?.hero_spotlight ?? []).flatMap(spot => {
    const product = spot.product;
    if (!visibleProduct(product)) return [];
    const app = card(product);
    const description = [
      storefrontText(spot.headline, language, app.defaultLocale),
      storefrontText(spot.subheadline, language, app.defaultLocale),
    ].filter(text => text && text !== app.name).join(' ');
    return [{ app, description: description || storefrontText(product.summaries, language, app.defaultLocale) || app.summary }];
  });
  const shelves = (home?.shelves ?? []).map(shelf => ({
    id: shelf.id,
    title: storefrontText(shelf.title, language, 'en'),
    subtitle: storefrontText(shelf.subtitle, language, 'en'),
    items: shelf.items.filter(visibleProduct).map(card),
  })).filter(shelf => shelf.items.length > 0);
  return { apps: products.map(card), features, shelves };
}

import { storefrontFiltersSchema, storefrontSlug, type StorefrontFilters } from '@nimiplatform/storefront-ui/core';
import type { ExploreTab } from '../explore/explore-data.js';

export function readStorefrontFilters(params: URLSearchParams): StorefrontFilters {
  const filters: StorefrontFilters = {};
  for (const [key, schema] of Object.entries(storefrontFiltersSchema.shape)) {
    const raw = params.get(key);
    if (raw === null) continue;
    const field = schema.safeParse(key === 'limit' ? Number(raw) : raw);
    if (field.success) Object.assign(filters, { [key]: field.data });
  }
  return filters;
}

export function appCatalogQuery(search: string) {
  const result = new URLSearchParams();
  const params = new URLSearchParams(search);
  const shelf = storefrontSlug.safeParse(params.get('shelf'));
  if (shelf.success) result.set('shelf', shelf.data);
  for (const [key, value] of Object.entries(readStorefrontFilters(params))) {
    result.set(key, String(value));
  }
  return result;
}

export function resolveExploreTab(search: string): ExploreTab {
  return new URLSearchParams(search).get('tab') === 'characters' ? 'characters' : 'worlds';
}

// Keep the active term in q for existing deep links. Only the inactive
// category has a named parameter, so clearing q never clears the other view.
export function exploreCatalogQuery(search: string) {
  const input = new URLSearchParams(search);
  const result = new URLSearchParams();
  const characters = resolveExploreTab(search) === 'characters';
  if (characters) result.set('tab', 'characters');
  else if (input.get('collection') === 'favorites') result.set('collection', 'favorites');
  for (const key of ['q', characters ? 'worldQ' : 'characterQ', 'topicId', ...(characters ? ['worldId'] : [])]) {
    const value = input.get(key)?.trim();
    if (!value) continue;
    if (key === 'topicId' || key === 'worldId') {
      if (!/^[^\\/%?#\u0000-\u001f\u007f]+$/u.test(value) || value === '..' || value === '.') continue;
    }
    result.set(key, value);
  }
  return result;
}

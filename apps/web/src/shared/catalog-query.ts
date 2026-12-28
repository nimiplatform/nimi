import type { StorefrontFilters } from '@nimiplatform/storefront-ui/core';
import {
  STOREFRONT_PAGE_LIMIT, STOREFRONT_SEARCH_MAX_LENGTH, storefrontChoices, storefrontCursorPattern, storefrontSlugPattern,
} from '@nimiplatform/storefront-ui/query';
import type { ExploreTab } from '../explore/explore-data.js';

export function readStorefrontFilters(params: URLSearchParams): StorefrontFilters {
  const filters: StorefrontFilters = {};
  const q = params.get('q');
  if (q !== null && q.length <= STOREFRONT_SEARCH_MAX_LENGTH) filters.q = q;
  for (const key of ['genre', 'tag'] as const) {
    const raw = params.get(key);
    if (raw && storefrontSlugPattern.test(raw)) filters[key] = raw;
  }
  for (const [key, choices] of Object.entries(storefrontChoices)) {
    const raw = params.get(key);
    if (choices.some(choice => choice === raw)) Object.assign(filters, { [key]: raw });
  }
  const after = params.get('after');
  if (after && storefrontCursorPattern.test(after)) filters.after = after;
  const limit = Number(params.get('limit'));
  if (Number.isInteger(limit) && limit >= 1 && limit <= STOREFRONT_PAGE_LIMIT) filters.limit = limit;
  return filters;
}

export function appCatalogQuery(search: string) {
  const result = new URLSearchParams();
  const params = new URLSearchParams(search);
  const shelf = params.get('shelf');
  if (shelf && storefrontSlugPattern.test(shelf)) result.set('shelf', shelf);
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

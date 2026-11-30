import {
  storefrontDetailSchema,
  storefrontHomeSchema,
  storefrontPageSchema,
  type StorefrontFilters,
} from '@nimiplatform/kit/core/storefront';
import type { StorefrontDirectory } from '@nimiplatform/kit/features/storefront';
import { DIRECTORY_ENDPOINT } from '../hosted-directory-data.js';

async function get(path: string, signal: AbortSignal) {
  const response = await fetch(DIRECTORY_ENDPOINT + path, {
    signal,
    credentials: 'omit',
    redirect: 'error',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok)
    throw new Error(response.status === 404 ? 'storefront-not-found' : 'storefront-unavailable');
  return response.json() as Promise<unknown>;
}
export const publicStorefrontDirectory: StorefrontDirectory = {
  async home(signal) {
    return storefrontHomeSchema.parse(await get('/home', signal));
  },
  async list(filters: StorefrontFilters, signal) {
    const p = new URLSearchParams();
    for (const [key, value] of Object.entries(filters))
      if (value !== undefined && value !== '') p.set(key, String(value));
    return storefrontPageSchema.parse(await get(p.size ? '?' + p.toString() : '', signal));
  },
  async detail(slug, signal) {
    const detail = storefrontDetailSchema.parse(await get('/' + encodeURIComponent(slug), signal));
    if (detail.slug !== slug) throw new Error('storefront-product-mismatch');
    return detail;
  },
};

import { useSearchParams } from 'react-router-dom';
import { storefrontFiltersSchema, type StorefrontFilters } from '@nimiplatform/storefront-ui/core';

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

export function useStorefrontFilters(): [StorefrontFilters, (next: StorefrontFilters) => void] {
  const [params, setParams] = useSearchParams();
  function setFilters(next: StorefrontFilters) {
    // The URL controls the search input. Commit it before the next keystroke.
    setParams((current) => {
      const result = new URLSearchParams(current);
      for (const key of Object.keys(storefrontFiltersSchema.shape)) result.delete(key);
      for (const [key, value] of Object.entries(next)) if (value !== undefined && value !== '') result.set(key, String(value));
      return result;
    }, { replace: true, preventScrollReset: true, flushSync: true });
  }
  return [readStorefrontFilters(params), setFilters];
}

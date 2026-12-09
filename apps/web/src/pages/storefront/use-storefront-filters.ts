import { useSearchParams } from 'react-router-dom';
import { storefrontFiltersSchema, type StorefrontFilters } from '@nimiplatform/storefront-ui/core';

export function useStorefrontFilters(): [StorefrontFilters, (next: StorefrontFilters) => void] {
  const [params, setParams] = useSearchParams();
  const input = Object.fromEntries([...params].filter(([key]) => Object.hasOwn(storefrontFiltersSchema.shape, key)));
  const parsed = storefrontFiltersSchema.safeParse({ ...input, ...(input.limit !== undefined && { limit: Number(input.limit) }) });
  function setFilters(next: StorefrontFilters) {
    setParams((current) => {
      const result = new URLSearchParams(current);
      for (const key of Object.keys(storefrontFiltersSchema.shape)) result.delete(key);
      for (const [key, value] of Object.entries(next)) if (value !== undefined && value !== '') result.set(key, String(value));
      return result;
    }, { replace: true, preventScrollReset: true });
  }
  return [parsed.success ? parsed.data : {}, setFilters];
}

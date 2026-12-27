import { useEffect, useState } from 'react';
import { hasPublishedWebEntry, type StorefrontCard, type StorefrontDetail } from '@nimiplatform/storefront-ui/core';

// Only the Desktop host can attach an absolute deadline to a validated directory read.
type Publication = (StorefrontCard | StorefrontDetail) & { readonly freshUntil?: number; readonly recentAt?: number };

export function currentWebEntry(product: Publication, now = Date.now()) {
  return hasPublishedWebEntry(product) && !product.recentAt && (product.freshUntil ?? 0) > now ? product.web : null;
}

/** Re-render once per distinct deadline. An action rechecks the clock even if a timer was throttled. */
export function usePublicationClock(products: readonly Publication[]) {
  const [checked, setChecked] = useState(Date.now);
  const now = Math.max(checked, Date.now());
  let next = Infinity;
  for (const product of products) {
    const deadline = product.freshUntil;
    if (product.web && deadline && deadline > now && deadline < next) next = deadline;
  }
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setChecked(Date.now()), Math.max(0, next - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [next]);
  return now;
}

import { useSyncExternalStore } from 'react';
import { asNimiError } from '@nimiplatform/sdk/types';
import { useAccountCatalogCache } from '../shared/catalog-cache.js';

export function isExploreUnavailable(error: unknown) {
  const status = asNimiError(error).details?.status;
  return status === 401 || status === 403 || status === 404 || status === 410;
}

// All parallel reads share one account session. Resource denials invalidate
// saved results, while an expired login also withdraws every mounted result.
export function useExploreSession() {
  const cache = useAccountCatalogCache();
  const session = cache.exploreSession.signal;
  const expired = useSyncExternalStore(listener => {
    session.addEventListener('abort', listener);
    return () => session.removeEventListener('abort', listener);
  }, () => session.aborted, () => false);
  return { cache, session, expired };
}

export function rejectExploreAccess(cache: ReturnType<typeof useAccountCatalogCache>, error: unknown) {
  if (asNimiError(error).details?.status === 401) cache.expireExploreSession(error);
  else cache.clearExplore();
}

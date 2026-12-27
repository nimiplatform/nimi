import { useMemo, useSyncExternalStore } from 'react';
import { createWorldFollowStore, type WorldFollowPort } from '@nimiplatform/home-shell-ui/explore';
import { readStorageJsonFrom, resolveBrowserStorage, writeStorageJsonTo } from '@nimiplatform/kit/core/storage-json';

// Save only the current browser account's explicit selections. Realm still
// decides which of those IDs can be shown on each catalog lookup.
const PREFIX = 'nimi.web.world-favorites.';

const browserFavorites: WorldFollowPort = {
  read(accountId) {
    const result = readStorageJsonFrom(resolveBrowserStorage(), PREFIX + accountId);
    if (result.state === 'ready') return result;
    if (result.state === 'missing') return { state: 'missing' };
    return { state: 'error', error: result.error ?? result.state };
  },
  write(accountId, ids) {
    const result = writeStorageJsonTo(resolveBrowserStorage(), PREFIX + accountId, ids);
    return result.state === 'saved' ? result : { state: 'error', error: result.error ?? result.state };
  },
  subscribe(listener) {
    const change = ({ key }: StorageEvent) => {
      if (key === null) listener(null);
      else if (key.startsWith(PREFIX)) listener(key.slice(PREFIX.length));
    };
    window.addEventListener('storage', change);
    return () => window.removeEventListener('storage', change);
  },
};

export function useWebWorldFavorites(accountId: string) {
  const store = useMemo(() => createWorldFollowStore(browserFavorites), [accountId]);
  const saved = useSyncExternalStore(store.subscribe, () => store.getSnapshot(accountId), () => store.emptySnapshot);
  return { ...saved, toggle: (id: string) => store.toggle(accountId, id) };
}

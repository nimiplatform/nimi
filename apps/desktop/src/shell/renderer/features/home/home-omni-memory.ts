import { useCallback, useLayoutEffect, useMemo } from 'react';
import type { HomeDraftMemory, HomeWorkRequest } from '@nimiplatform/home-shell-ui/partner';
import type { NimiNavigationResult } from '@nimiplatform/kit/core/navigation';
import { useAppStore, useAppStoreApi, type AppStoreState } from '../../app-shell/providers/app-store.js';
import type { AppStoreApi } from '../../app-shell/providers/app-store-factory.js';

type OmniMemory = {
  scopeKey: string | null;
  current: HomeDraftMemory | null;
  request: HomeWorkRequest | null;
};

// Home and Contacts unmount on navigation. Keep drafts in this renderer only,
// and end their lifetime with the authorization, even while both pages are away.
const drafts = new WeakMap<AppStoreApi, OmniMemory>();

function omniScopeKey({ auth, runtimeDefaults }: AppStoreState) {
  if (auth.status !== 'authenticated' && auth.status !== 'refresh-pending') return null;
  return JSON.stringify([
    auth.user?.id, auth.user?.realmEnvironmentId, auth.authorizationRevision, runtimeDefaults?.realm.realmBaseUrl,
  ]);
}

function memoryFor(store: AppStoreApi, scopeKey: string | null): OmniMemory {
  const saved = drafts.get(store);
  return saved?.scopeKey === scopeKey ? saved : { scopeKey, current: null, request: null };
}

function retain(store: AppStoreApi, memory: OmniMemory) {
  if (!memory.scopeKey || drafts.get(store) === memory) return;
  drafts.set(store, memory);
  const unsubscribe = store.subscribe(state => {
    // A transient account outage hides the draft. Restore it only if Home
    // proves the same account, environment and authorization on return.
    if (state.auth.status === 'unavailable' || state.auth.status === 'bootstrapping') {
      memory.request = null;
      return;
    }
    if (omniScopeKey(state) === memory.scopeKey) return;
    if (drafts.get(store) === memory) drafts.delete(store);
    memory.current = null;
    memory.request = null;
    unsubscribe();
  });
}

export function useHomeOmniMemory() {
  const store = useAppStoreApi();
  const scopeKey = useAppStore(omniScopeKey);
  const memory = useMemo(() => memoryFor(store, scopeKey), [store, scopeKey]);
  useLayoutEffect(() => retain(store, memory), [memory, store]);
  return memory;
}

// Only a saved partner draft acknowledges the original shortcut. A rejected
// transfer or a later edit on Home must leave the shortcut alone.
export function consumeHomeChatDraft(store: AppStoreApi, binding: string, text: string) {
  const memory = drafts.get(store);
  if (!memory || memory.scopeKey !== omniScopeKey(store.getState())) return;
  const saved = memory.current;
  if (!saved || saved.partner !== binding || saved.draft.text.trim() !== text) return;
  const { draft, previous, pending } = saved;
  if (draft.target || draft.mode === 'work' || draft.files.length || draft.workspace) return;
  memory.current = { draft: { text: '', mode: 'ask', files: [] }, previous, pending };
}

export function useOpenHomeWorkRequest() {
  const store = useAppStoreApi();
  const scopeKey = useAppStore(omniScopeKey);
  return useCallback(async (request: HomeWorkRequest): Promise<NimiNavigationResult> => {
    if (!scopeKey || omniScopeKey(store.getState()) !== scopeKey) return { status: 'invalidated' };
    const memory = memoryFor(store, scopeKey);
    retain(store, memory);
    memory.request = request;
    const result = await store.navigation.push({ id: 'home', homeSection: 'overview' });
    if (result.status !== 'committed' && memory.request === request) memory.request = null;
    return result;
  }, [store, scopeKey]);
}

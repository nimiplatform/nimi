import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { replaceEqualDeep, useInfiniteQuery, type InfiniteData } from '@tanstack/react-query';
import type { RealmChatViewDto, RealmListChatsResultDto } from '@nimiplatform/kit/features/chat/realm';
import { useAppStore, type AuthStatus } from '../../app-shell/providers/app-store.js';
import { useRealmHumanChatData } from './data/realm-human-chat-data-context.js';
import { previewRecalls, redactPreview } from '../../infra/offline/chat-update.js';

export function isDeletedChatPeer(peer?: RealmChatViewDto['otherUser'] | null): boolean {
  return peer?.status === 'SUSPENDED' && peer.handle === '';
}

export type HumanChatListPage = RealmListChatsResultDto & { readonly fromCache?: true };
export const humanChatListQueryKey = (realm: string, accountId: string) => ['chats', realm, accountId] as const;

export function useHumanChatList(authStatus: AuthStatus) {
  const { t } = useTranslation();
  const data = useRealmHumanChatData();
  const accountId = useAppStore(state => String(state.auth.user?.id || ''));
  const realm = useAppStore(state => String(state.auth.user?.realmEnvironmentId || ''));
  const query = useInfiniteQuery({
    queryKey: humanChatListQueryKey(realm, accountId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<HumanChatListPage> => {
      const page = pageParam ? await data.loadMoreChatList(pageParam, signal) : await data.loadChatList(undefined, signal);
      if (!page) throw new Error("Could not load conversations.");
      return page;
    },
    structuralSharing(previous, incoming) {
      // Fetching a continuation retains a copy of the earlier pages. A
      // moved chat can occur twice before the visible list deduplicates it.
      const loaded = previous as InfiniteData<HumanChatListPage> | undefined;
      const next = incoming as InfiniteData<HumanChatListPage>;
      const recalls = previewRecalls([...(loaded?.pages ?? []), ...next.pages].flatMap(page => page.items));
      const pages = next.pages.map(page => ({
        ...page, items: page.items.map(chat => redactPreview(chat, recalls.get(chat.id)!)),
      }));
      return replaceEqualDeep(previous, { ...next, pages });
    },
    getNextPageParam: page => page.nextCursor || undefined,
    enabled: authStatus === 'authenticated' && Boolean(accountId),
    staleTime: 30_000,
  });
  const projected = useMemo(() => {
    if (!query.data) return undefined;
    const items = new Map<string, RealmChatViewDto>();
    for (const page of query.data.pages) for (const item of page.items) {
      if (!items.has(item.id)) items.set(item.id, isDeletedChatPeer(item.otherUser)
        ? { ...item, otherUser: { ...item.otherUser, displayName: t('Relationship.contacts.deletedUser') } } : item);
    }
    return { items: [...items.values()] };
  }, [query.data, t]);
  return { ...query, data: projected };
}

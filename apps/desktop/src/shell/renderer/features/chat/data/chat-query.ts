import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { RealmChatViewDto, RealmListChatsResultDto, RealmListMessagesResultDto } from '@nimiplatform/kit/features/chat/realm';
import type { OfflineAccountScope } from '../../../infra/offline/types.js';
import { chatProjection, collectRecalls, type ChatUpdate } from '../../../infra/offline/chat-update.js';

export function chatQueryKeys(owner: OfflineAccountScope, chatId: string) {
  const account = [owner.realmEnvironmentId, owner.accountId];
  return {
    chats: ['chats', ...account],
    messages: ['messages', chatId, ...account],
    detail: ['human-chat-detail', chatId, ...account],
  };
}

// A local recall can finish while a page or snapshot is in flight. Include
// loaded evidence in the same set that will protect the incoming cache write.
export function projectChatQueries(
  queries: QueryClient,
  owner: OfflineAccountScope,
  chatId: string,
  recalled: Set<string>,
  snapshot?: ChatUpdate['snapshot'],
) {
  const keys = chatQueryKeys(owner, chatId);
  const history = queries.getQueryData<InfiniteData<RealmListMessagesResultDto>>(keys.messages);
  const list = queries.getQueryData<InfiniteData<RealmListChatsResultDto>>(keys.chats);
  const detail = queries.getQueryData<RealmChatViewDto>(keys.detail);
  for (const page of history?.pages ?? []) for (const item of page.items) collectRecalls(recalled, item);
  for (const page of list?.pages ?? []) for (const row of page.items) {
    if (row.id === chatId) collectRecalls(recalled, row.lastMessage);
  }
  collectRecalls(recalled, detail?.lastMessage);
  if (!snapshot && !recalled.size) return;

  const projection = chatProjection({ chatId, recalled, snapshot });
  if (history) {
    const pages = history.pages.map(projection.messages);
    if (pages.some((page, i) => page !== history.pages[i])) queries.setQueryData(keys.messages, { ...history, pages });
  } else if (snapshot) {
    queries.setQueryData(keys.messages, { pages: [projection.messages({ items: [] })], pageParams: [null] });
  }
  if (list) {
    const pages = list.pages.map(projection.chats);
    if (pages.some((page, i) => page !== list.pages[i])) queries.setQueryData(keys.chats, { ...list, pages });
  }
  if (detail) {
    const [updated] = projection.chats({ items: [detail] }).items;
    if (updated !== detail) queries.setQueryData(keys.detail, updated);
  }
}

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { logRendererEvent } from '@nimiplatform/kit/telemetry';
import {
  applyRealmMessageUpdateToChatsResult,
  applyRealmMessageUpdateToMessagesResult,
  type RealmListChatsResultDto,
  type RealmListMessagesResultDto,
} from '@nimiplatform/kit/features/chat/realm';
import type { DesktopRendererOfflinePort } from '../../../renderer/offline-port.js';
import type { OfflineAccountScope } from '../../../infra/offline/types.js';

export async function applyChatRecall(
  queries: QueryClient,
  offline: DesktopRendererOfflinePort,
  owner: OfflineAccountScope & { isCurrent(): boolean },
  recall: { chatId: string; messageId: string },
) {
  if (!owner.isCurrent()) return;
  const chats = ['chats', owner.realmEnvironmentId, owner.accountId];
  const messages = ['messages', recall.chatId, owner.realmEnvironmentId, owner.accountId];
  // A response started before the recall must not put the quote back.
  await Promise.all([queries.cancelQueries({ queryKey: messages }), queries.cancelQueries({ queryKey: chats })]);
  if (!owner.isCurrent()) return;
  const history = queries.getQueryData<InfiniteData<RealmListMessagesResultDto>>(messages);
  if (history) {
    const pages = history.pages.map(page => applyRealmMessageUpdateToMessagesResult(page, recall)!);
    if (pages.some((page, i) => page !== history.pages[i])) queries.setQueryData(messages, { ...history, pages });
  }
  const list = queries.getQueryData<InfiniteData<RealmListChatsResultDto>>(chats);
  if (list) {
    const pages = list.pages.map(current =>
      applyRealmMessageUpdateToChatsResult({ current, chatId: recall.chatId, message: recall }).data!,
    );
    if (pages.some((page, i) => page !== list.pages[i])) queries.setQueryData(chats, { ...list, pages });
  }

  try {
    await offline.capture().recallChatMessage(recall.chatId, recall.messageId);
  } catch {
    // The recall is already confirmed. Keep the in-memory redaction and let
    // both the local action and the live subscription refresh from Realm.
    if (owner.isCurrent()) logRendererEvent({
      level: 'warn', area: 'realm-realtime', message: 'chat:recall:cache-write-failed',
    });
  }
}

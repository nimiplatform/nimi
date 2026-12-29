import {
  applyRealmMessageUpdateToMessagesResult,
  type RealmChatViewDto,
  type RealmListChatsResultDto,
  type RealmListMessagesResultDto,
  type RealmMessageViewDto,
} from '@nimiplatform/kit/features/chat/realm';
import type { OfflineAccountScope } from './types.js';

export type ChatReadOptions = {
  /** Older pages and a single chat can revoke content without replacing the newest window. */
  readonly continuation?: boolean;
  readonly project?: (owner: OfflineAccountScope, chatId: string, recalled: Set<string>) => void;
};

export type ChatUpdate = {
  readonly chatId: string;
  readonly recalled: ReadonlySet<string>;
  readonly snapshot?: { readonly messages: readonly RealmMessageViewDto[]; readonly unreadCount: number };
};

// A recalled quote is evidence even if the original falls outside the window.
export function collectRecalls(ids: Set<string>, message: RealmMessageViewDto | null | undefined) {
  if (message?.type === 'RECALL') ids.add(message.id);
  if (message?.replyTo?.type === 'RECALL') ids.add(message.replyTo.id);
}

export function chatRecalls(messages: Iterable<RealmMessageViewDto | null | undefined>) {
  const ids = new Set<string>();
  for (const message of messages) collectRecalls(ids, message);
  return ids;
}

export function previewRecalls(chats: readonly RealmChatViewDto[]) {
  const byChat = new Map<string, Set<string>>();
  for (const { id, lastMessage } of chats) {
    const ids = byChat.get(id) ?? new Set<string>();
    collectRecalls(ids, lastMessage);
    byChat.set(id, ids);
  }
  return byChat;
}

export function redactMessage(message: RealmMessageViewDto, recalled: ReadonlySet<string>) {
  const { chatId, id, replyTo } = message;
  const body = recalled.has(id);
  const quote = replyTo && recalled.has(replyTo.id);
  if (!body && !quote) return message;
  let page: RealmListMessagesResultDto = { items: [message] };
  if (body) page = applyRealmMessageUpdateToMessagesResult(page, { chatId, messageId: id })!;
  if (quote) page = applyRealmMessageUpdateToMessagesResult(page, { chatId, messageId: replyTo.id })!;
  return page.items[0]!;
}

export function redactPreview(chat: RealmChatViewDto, recalled: ReadonlySet<string>) {
  const lastMessage = chat.lastMessage && redactMessage(chat.lastMessage, recalled);
  return lastMessage === chat.lastMessage ? chat : { ...chat, lastMessage };
}

// The query pages and the account cache must apply exactly the same window.
export function chatProjection(update: ChatUpdate) {
  const { chatId, recalled, snapshot } = update;
  const messages = snapshot?.messages.map(item => redactMessage(item, recalled));
  const covered = new Set(messages?.map(message => message.id));
  const lastMessage = messages?.[0] ?? null;
  return {
    messages(current: RealmListMessagesResultDto, pageIndex = 0): RealmListMessagesResultDto {
      if (messages && !lastMessage) return { ...current, items: [], nextBefore: null, nextAfter: null };
      // Realm orders this bounded window newest first. Keep older pages,
      // opaque continuations and local outbox entries outside the window.
      const older = current.items.filter(item => !covered.has(item.id)).map(item => redactMessage(item, recalled));
      const items = messages && pageIndex === 0 ? [...messages, ...older] : older;
      return items.length === current.items.length && items.every((item, i) => item === current.items[i])
        ? current : { ...current, items };
    },
    chats(current: RealmListChatsResultDto): RealmListChatsResultDto {
      const items = current.items.map(chat => {
        if (chat.id !== chatId) return chat;
        return snapshot ? { ...chat, lastMessage, lastMessageAt: lastMessage?.createdAt ?? null, unreadCount: snapshot.unreadCount }
          : redactPreview(chat, recalled);
      });
      return items.some((item, i) => item !== current.items[i]) ? { ...current, items } : current;
    },
  };
}

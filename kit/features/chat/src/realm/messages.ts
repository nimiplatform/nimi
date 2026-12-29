import { normalizeRealmMessagePayload, type RealmMessageInputPayload, type RealmMessageViewDto, type RealmSendMessageInputDto } from './codec.js';
import type {
  RealmChatTimelineMessage,
  RealmChatViewDto,
  RealmListChatsResultDto,
  RealmListMessagesResultDto,
} from './types.js';
import { asRecord, normalizeDateString, normalizeString, normalizeText } from './shared.js';
import type { RealmModel } from '@nimiplatform/kit/core/sdk-contract';

type MessageUpdate = RealmMessageViewDto | Pick<RealmModel<'ChatMessageRecalledRealtimePayloadDto'>, 'chatId' | 'messageId'>;

function createCanonicalTextPayload(
  content: string,
): Extract<RealmMessageInputPayload, { content: string }> {
  return { content };
}

function normalizeMessageType(value: unknown): RealmMessageViewDto['type'] | null {
  const normalized = normalizeString(value);
  const allowed = new Set<RealmMessageViewDto['type']>([
    'TEXT',
    'ATTACHMENT',
    'USER_REF',
    'LINK_REF',
    'FRIEND_REQUEST',
    'SYSTEM',
    'RECALL',
  ]);
  return allowed.has(normalized as RealmMessageViewDto['type'])
    ? (normalized as RealmMessageViewDto['type'])
    : null;
}

function normalizeReplyTo(input: unknown): RealmMessageViewDto['replyTo'] {
  const record = asRecord(input);
  if (!record) {
    return undefined;
  }
  const id = normalizeString(record.id);
  const senderId = normalizeString(record.senderId);
  const type = normalizeString(record.type);
  if (!id || !senderId || !type) {
    return undefined;
  }
  const textValue = record.text;
  return {
    id,
    senderId,
    type,
    text: typeof textValue === 'string' ? textValue : '',
    payload: normalizeRealmMessagePayload(record.payload),
  };
}

function resolveMessageTimestamp(message: RealmMessageViewDto): number {
  const timestamp = Date.parse(String(message.createdAt || ''));
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function resolveTimelineMessageTimestamp(message: RealmChatTimelineMessage): number {
  const timestamp = Date.parse(String(message.createdAt || ''));
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function compareMessageDesc(left: RealmMessageViewDto, right: RealmMessageViewDto): number {
  const timeDiff = resolveMessageTimestamp(right) - resolveMessageTimestamp(left);
  if (timeDiff !== 0) {
    return timeDiff;
  }
  return String(right.id || '').localeCompare(String(left.id || ''));
}

function sameMessageIdentity(left: RealmMessageViewDto, right: RealmMessageViewDto): boolean {
  return left.chatId === right.chatId && left.senderId === right.senderId && sameRealmChatTimelineIdentity(left, right);
}

export function sameRealmChatTimelineIdentity(
  left: Pick<RealmMessageViewDto, 'id' | 'clientMessageId'>,
  right: Pick<RealmMessageViewDto, 'id' | 'clientMessageId'>,
): boolean {
  if (String(left.id || '') === String(right.id || '')) {
    return true;
  }
  const leftClientMessageId = normalizeString(left.clientMessageId);
  const rightClientMessageId = normalizeString(right.clientMessageId);
  return Boolean(
    leftClientMessageId
    && rightClientMessageId
    && leftClientMessageId === rightClientMessageId,
  );
}

function applyMessageUpdate(current: RealmMessageViewDto, incoming: MessageUpdate): RealmMessageViewDto {
  if (current.chatId !== incoming.chatId) return current;
  if ('messageId' in incoming || incoming.type === 'RECALL') {
    const id = 'messageId' in incoming ? incoming.messageId : incoming.id;
    if (current.id === id) return current.type === 'RECALL' ? current : { ...current, type: 'RECALL', text: null, payload: null };
    // A recalled reply can still contain a quote of a separately recalled message.
    const reply = current.replyTo;
    if (!reply || reply.id !== id || reply.type === 'RECALL') return current;
    return { ...current, replyTo: { ...reply, type: 'RECALL', text: '', payload: null } };
  }
  if (current.type === 'RECALL' || !sameMessageIdentity(current, incoming)) return current;
  const newest = Date.parse(incoming.editedAt || incoming.createdAt) >= Date.parse(current.editedAt || current.createdAt)
    ? incoming : current;
  // Edits only change the body. A late frame cannot restore a hidden quote.
  const hidden = current.replyTo?.type === 'RECALL' ? current.replyTo : incoming.replyTo;
  return hidden?.type === 'RECALL' && hidden !== newest.replyTo ? { ...newest, replyTo: hidden } : newest;
}

function moveChatToTop(
  items: RealmChatViewDto[],
  index: number,
  nextChat: RealmChatViewDto,
): RealmChatViewDto[] {
  if (index <= 0) {
    const cloned = items.slice();
    cloned[0] = nextChat;
    return cloned;
  }
  const nextItems = items.slice();
  nextItems.splice(index, 1);
  nextItems.unshift(nextChat);
  return nextItems;
}

export function buildRealmTextMessageInput(
  content: string,
  options: Partial<RealmSendMessageInputDto> = {},
): RealmSendMessageInputDto {
  const text = normalizeText(content);
  if (!text) {
    throw new Error('Chat message text is required');
  }
  if (text.length > 10_000) throw new Error('Chat messages can contain up to 10,000 characters');
  if ((options.text !== undefined && normalizeText(options.text) !== text)
    || (options.payload !== undefined && (!('content' in options.payload)
      || normalizeText(options.payload.content) !== text))) {
    throw new Error('Chat message text must match its payload');
  }
  return {
    ...options,
    clientMessageId: options.clientMessageId ?? crypto.randomUUID(),
    type: 'TEXT',
    text,
    payload: createCanonicalTextPayload(text),
  };
}

export function normalizeRealmMessageView(
  payload: unknown,
): RealmMessageViewDto | null {
  const record = asRecord(payload);
  if (!record) {
    return null;
  }

  const id = normalizeString(record.id);
  const chatId = normalizeString(record.chatId);
  const senderId = normalizeString(record.senderId);
  const type = normalizeMessageType(record.type);
  if (!id || !chatId || !senderId || !type) {
    return null;
  }

  const body = normalizeRealmMessagePayload(record.payload);
  let textValue = record.text;
  if (type === 'TEXT') {
    if (!body || !('content' in body)) return null;
    textValue = body.content;
  }
  const replyTo = normalizeReplyTo(record.replyTo);
  return {
    id,
    chatId,
    senderId,
    type,
    clientMessageId: normalizeString(record.clientMessageId) || undefined,
    payload: body,
    text:
      typeof textValue === 'string' || textValue === null
        ? (textValue as string | null)
        : undefined,
    isRead: Boolean(record.isRead),
    createdAt: normalizeDateString(record.createdAt),
    editedAt: record.editedAt ? normalizeDateString(record.editedAt) : null,
    ...(replyTo ? { replyTo } : {}),
  };
}

function upsertMessageDescending(
  items: RealmMessageViewDto[],
  message: RealmMessageViewDto,
): RealmMessageViewDto[] {
  const existing = items.find((item) => sameMessageIdentity(item, message));
  const deduped = items.filter((item) => !sameMessageIdentity(item, message))
    .map(item => message.type === 'RECALL' ? applyMessageUpdate(item, message) : item);
  deduped.push(existing ? applyMessageUpdate(existing, message) : message);
  deduped.sort(compareMessageDesc);
  return deduped;
}

export function mergeRealmMessageIntoMessagesResult(
  current: RealmListMessagesResultDto | undefined,
  message: RealmMessageViewDto,
): RealmListMessagesResultDto {
  const items = Array.isArray(current?.items) ? current.items : [];
  return {
    items: upsertMessageDescending(items, message),
    nextBefore: current?.nextBefore ?? null,
    nextAfter: current?.nextAfter ?? null,
  };
}

export function applyRealmMessageUpdateToMessagesResult(
  current: RealmListMessagesResultDto | undefined,
  message: MessageUpdate,
): RealmListMessagesResultDto | undefined {
  if (!current || !Array.isArray(current.items) || current.items.length === 0) {
    return current;
  }

  let updated = false;
  const nextItems = current.items.map((item) => {
    const next = applyMessageUpdate(item, message);
    if (next !== item) updated = true;
    return next;
  });

  if (!updated) {
    return current;
  }

  return {
    ...current,
    items: nextItems,
  };
}

export function applyRealmMessageToChatsResult(input: {
  current: RealmListChatsResultDto | undefined;
  message: RealmMessageViewDto;
  currentUserId: string;
  selectedChatId: string | null;
}): { data: RealmListChatsResultDto | undefined; found: boolean; shouldMarkRead: boolean } {
  const items = Array.isArray(input.current?.items) ? input.current.items : [];
  if (items.length === 0) {
    return { data: input.current, found: false, shouldMarkRead: false };
  }

  const chatIndex = items.findIndex(
    (item) => String(item.id || '') === String(input.message.chatId || ''),
  );
  if (chatIndex < 0) {
    return { data: input.current, found: false, shouldMarkRead: false };
  }

  const previous = items[chatIndex]!;
  if (previous.lastMessage && sameMessageIdentity(previous.lastMessage, input.message)) {
    return { ...applyRealmMessageUpdateToChatsResult({ ...input, chatId: input.message.chatId }), shouldMarkRead: false };
  }
  const isSelected = input.selectedChatId === input.message.chatId;
  const hasCurrentUser = Boolean(input.currentUserId);
  const isFromOther = hasCurrentUser && input.message.senderId !== input.currentUserId;
  const nextUnreadCount = isFromOther && !isSelected
    ? Math.max(0, Number(previous.unreadCount || 0) + 1)
    : 0;
  const nextChat: RealmChatViewDto = {
    ...previous,
    lastMessage: input.message,
    lastMessageAt: input.message.createdAt,
    unreadCount: nextUnreadCount,
  };

  return {
    data: input.current
      ? {
        ...input.current,
        items: moveChatToTop(items, chatIndex, nextChat),
      }
      : input.current,
    found: true,
    shouldMarkRead: Boolean(isFromOther && isSelected),
  };
}

export function applyRealmMessageUpdateToChatsResult(input: {
  current: RealmListChatsResultDto | undefined;
  chatId: string;
  message: MessageUpdate;
}): { data: RealmListChatsResultDto | undefined; found: boolean } {
  const items = Array.isArray(input.current?.items) ? input.current.items : [];
  if (items.length === 0) {
    return { data: input.current, found: false };
  }
  const chatIndex = items.findIndex(
    (item) => String(item.id || '') === String(input.chatId || ''),
  );
  if (chatIndex < 0) {
    return { data: input.current, found: false };
  }

  const chat = items[chatIndex]!;
  const lastMessage = chat.lastMessage && applyMessageUpdate(chat.lastMessage, input.message);
  if (lastMessage === chat.lastMessage) return { data: input.current, found: true };
  const nextItems = items.slice();
  nextItems[chatIndex] = { ...chat, lastMessage };
  return {
    data: input.current
      ? {
        ...input.current,
        items: nextItems,
      }
      : input.current,
    found: true,
  };
}

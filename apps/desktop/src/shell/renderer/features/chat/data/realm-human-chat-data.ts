import { createNimiClientId } from '@nimiplatform/sdk';
import type { QueryClient } from '@tanstack/react-query';
import {
  buildRealmTextMessageInput,
  createRealmChatService,
  filterRealmDirectHumanChats,
  listRealmChatMessages,
  markRealmChatRead,
  normalizeRealmChatLimit,
  normalizeRealmMessagePayload,
  startRealmChatWithTarget,
  type RealmMessageViewDto,
  type RealmChatViewDto,
  type RealmMessagePayload,
  type RealmSendMessageInputDto,
  type RealmChatService,
} from '@nimiplatform/kit/features/chat/realm';
import type {
  NimiRealmChatAttachment,
  NimiRealmChatListItem,
  NimiRealmRealtimeMessage,
  NimiRealmRealtimeMessagePayload,
} from '@nimiplatform/sdk/app';
import {
  isRealmOfflineErrorLike as isRealmOfflineError,
  type JsonObject,
} from '@nimiplatform/sdk/types';
import type { DesktopRendererOfflinePort } from '../../../renderer/offline-port.js';
import type { DesktopRendererSdkPort } from '../../../renderer/sdk-port.js';
import type { ChatReadOptions } from '../../../infra/offline/chat-update.js';
import { projectChatQueries } from './chat-query.js';

type DesktopChatErrorEmitter = (
  action: string,
  error: unknown,
  details?: JsonObject,
) => void;

type DesktopRealmHumanChatService = RealmChatService;
type DesktopRealmAttachmentEnvelope = Extract<RealmMessagePayload, { attachment: unknown }>['attachment'];

export function createDesktopRealmChatService(
  sdk: Pick<DesktopRendererSdkPort, 'appProduct' | 'socialData'>,
): RealmChatService {
  function callService<T>(task: (service: RealmChatService) => Promise<T>): Promise<T> {
    return sdk.socialData.callApi((realm) => task(createRealmChatService(realm.humanChats)));
  }
  return Object.freeze({
    listChats: async (limit = 20, cursor) => {
      const page = await sdk.appProduct().realm.chat.list({ limit, ...(cursor ? { cursor } : {}) });
      return {
        items: page.items.map(projectCanonicalRealmChatListItem),
        nextCursor: page.nextCursor,
      };
    },
    getChatById: (chatId) => callService((service) => service.getChatById(chatId)),
    startChat: (input) => callService((service) => service.startChat(input)),
    listMessages: (chatId, limit, cursor) => callService((service) => service.listMessages(chatId, limit, cursor)),
    sendMessage: (chatId, input) => callService((service) => service.sendMessage(chatId, input)),
    markChatRead: (chatId, readThroughMessageId) => callService((service) => service.markChatRead(chatId, readThroughMessageId)),
    syncChatEvents: (chatId, afterSeq, limit) => callService((service) => service.syncChatEvents(chatId, afterSeq, limit)),
  });
}

function projectCanonicalRealmChatListItem(item: NimiRealmChatListItem): RealmChatViewDto {
  return {
    id: item.chatId,
    createdAt: realtimeTimestampToIso(item.createdAt),
    updatedAt: realtimeTimestampToIso(item.updatedAt),
    lastMessageAt: item.lastMessageAt ? realtimeTimestampToIso(item.lastMessageAt) : null,
    unreadCount: item.unreadCount,
    otherUser: {
      id: item.otherUser.id,
      handle: item.otherUser.handle,
      displayName: item.otherUser.displayName,
      avatarUrl: item.otherUser.avatarUrl,
      avatarResourceId: item.otherUser.avatarResourceId,
      avatarMedia: item.otherUser.avatarMedia,
      ...(item.otherUser.status ? { status: item.otherUser.status as RealmChatViewDto['otherUser']['status'] } : {}),
      presenceStatus: item.otherUser.presenceStatus,
      presenceText: item.otherUser.presenceText,
      presenceEmoji: item.otherUser.presenceEmoji,
      createdAt: realtimeTimestampToIso(item.otherUser.createdAt),
    },
    lastMessage: item.lastMessage ? projectCanonicalRealmMessage(item.lastMessage) : null,
  };
}

export function projectCanonicalRealmMessage(message: NimiRealmRealtimeMessage): RealmMessageViewDto {
  return {
    id: message.id,
    chatId: message.chatId,
    senderId: message.senderId,
    clientMessageId: message.clientMessageId ?? undefined,
    type: message.messageType.replaceAll('-', '_').toUpperCase() as RealmMessageViewDto['type'],
    text: message.text,
    payload: projectCanonicalRealmMessagePayload(message.payload),
    isRead: message.isRead,
    replyTo: message.replyTo ? {
      id: message.replyTo.id,
      senderId: message.replyTo.senderId,
      type: message.replyTo.messageType.replaceAll('-', '_').toUpperCase(),
      text: message.replyTo.text ?? '',
      payload: projectCanonicalRealmMessagePayload(message.replyTo.payload),
    } : undefined,
    createdAt: realtimeTimestampToIso(message.createdAt),
    editedAt: message.editedAt ? realtimeTimestampToIso(message.editedAt) : null,
  };
}

function projectCanonicalRealmMessagePayload(payload: NimiRealmRealtimeMessagePayload | null): RealmMessagePayload | null {
  if (!payload) return null;
  switch (payload.type) {
    case 'text': return { content: payload.content };
    case 'attachment': return { attachment: projectCanonicalRealmAttachment(payload.attachment) };
    case 'user-ref': return {
      userId: payload.userId,
      ...(payload.snapshot ? { snapshot: { ...payload.snapshot } } : {}),
    };
    case 'link-ref': return { url: payload.url, ...(payload.title ? { title: payload.title } : {}) };
    case 'friend-request': return {
      requestId: payload.requestId,
      status: payload.status,
      ...(payload.requestMessage ? { requestMessage: payload.requestMessage } : {}),
    };
    case 'system': return payload.message ? { content: payload.message } : null;
  }
}

function projectCanonicalRealmAttachment(attachment: NimiRealmChatAttachment): DesktopRealmAttachmentEnvelope {
  return {
    targetType: 'RESOURCE',
    targetId: attachment.targetId,
    ...(attachment.displayKind ? { displayKind: attachment.displayKind.toUpperCase() as NonNullable<DesktopRealmAttachmentEnvelope['displayKind']> } : {}),
    delivery: attachment.delivery,
    externalUrl: attachment.externalUrl,
    unavailable: attachment.unavailable,
    ...(attachment.width > 0 ? { width: attachment.width } : {}),
    ...(attachment.height > 0 ? { height: attachment.height } : {}),
    ...(attachment.duration > 0 ? { duration: attachment.duration } : {}),
  };
}

function realtimeTimestampToIso(timestamp: { readonly seconds: string; readonly nanos: number }): string {
  const milliseconds = Number(BigInt(timestamp.seconds) * 1_000n + BigInt(Math.floor(timestamp.nanos / 1_000_000)));
  if (!Number.isSafeInteger(milliseconds)) throw new Error('Realm timestamp is outside the Desktop display range.');
  return new Date(milliseconds).toISOString();
}

const missingRealmChatService = async (): Promise<never> => {
  throw new Error('DESKTOP_REALM_CHAT_SERVICE_REQUIRED');
};
const unavailableRealmChatService: RealmChatService = Object.freeze({
  listChats: missingRealmChatService,
  getChatById: missingRealmChatService,
  startChat: missingRealmChatService,
  listMessages: missingRealmChatService,
  sendMessage: missingRealmChatService,
  markChatRead: missingRealmChatService,
  syncChatEvents: missingRealmChatService,
});

function emitNoop() {}

function createClientMessageId(): string {
  return createNimiClientId('cm');
}

function requireOffline(
  offline: DesktopRendererOfflinePort | undefined,
): DesktopRendererOfflinePort {
  if (!offline) throw new Error('DESKTOP_REALM_CHAT_OFFLINE_PORT_REQUIRED');
  return offline;
}


export async function loadChatList(
  service: Pick<DesktopRealmHumanChatService, 'listChats'> = unavailableRealmChatService,
  emitChatError: DesktopChatErrorEmitter = emitNoop,
  limit = 20,
  offline?: DesktopRendererOfflinePort,
  signal?: AbortSignal,
  options?: ChatReadOptions,
) {
  const cache = requireOffline(offline).capture();
  try {
    const result = await service.listChats(limit);
    signal?.throwIfAborted();
    const items = await cache.syncChatList(filterRealmDirectHumanChats(result?.items), options);
    return {
      ...result,
      items,
    };
  } catch (error) {
    if (signal?.aborted && error === signal.reason) throw error;
    if (isRealmOfflineError(error)) {
      const cached = await cache.getCachedChatList<RealmChatViewDto>();
      const items = await cache.syncChatList(filterRealmDirectHumanChats(cached), { ...options, continuation: true });
      cache.markCacheFallbackUsed();
      return {
        items,
        fromCache: true as const,
      };
    }
    emitChatError('load-chats', error);
    throw error;
  }
}

export async function loadMoreChatList(
  service: Pick<DesktopRealmHumanChatService, 'listChats'> = unavailableRealmChatService,
  emitChatError: DesktopChatErrorEmitter = emitNoop,
  cursor?: string,
) {
  if (!cursor) return undefined;

  try {
    const result = await service.listChats(20, cursor);
    return {
      ...result,
      items: filterRealmDirectHumanChats(result?.items),
    };
  } catch (error) {
    emitChatError('load-more-chats', error);
    throw error;
  }
}

export async function startChatWithTarget(
  targetAccountId: string,
  initialMessage: string | null = null,
  service: Pick<DesktopRealmHumanChatService, 'startChat' | 'getChatById'> = unavailableRealmChatService,
  emitChatError: DesktopChatErrorEmitter = emitNoop,
) {
  try {
    return await startRealmChatWithTarget(targetAccountId, initialMessage, service);
  } catch (error) {
    emitChatError('start-chat', error, {
      targetAccountId,
      hasInitialMessage: Boolean(initialMessage),
    });
    throw error;
  }
}

export async function loadChatMessages(
  chatId: string,
  limit: number,
  markChatRead?: (chatId: string) => Promise<void>,
  service: Pick<DesktopRealmHumanChatService, 'listMessages'> = unavailableRealmChatService,
  emitChatError: DesktopChatErrorEmitter = emitNoop,
  offline?: DesktopRendererOfflinePort,
  signal?: AbortSignal,
  options?: ChatReadOptions,
) {
  const offlinePort = requireOffline(offline).capture();
  try {
    const result = await service.listMessages(chatId, limit);
    signal?.throwIfAborted();
    const items = await offlinePort.syncChatMessages(chatId, Array.isArray(result?.items) ? result.items : [], options);
    if (markChatRead) {
      await markChatRead(chatId);
    }
    return {
      ...result,
      items,
      offlineOutbox: await offlinePort.getChatOutboxEntries(chatId),
    };
  } catch (error) {
    if (signal?.aborted && error === signal.reason) throw error;
    if (isRealmOfflineError(error)) {
      const cached = await offlinePort.getCachedMessages<RealmMessageViewDto>(chatId);
      const items = await offlinePort.syncChatMessages(chatId, cached, { ...options, continuation: true });
      const offlineOutbox = await offlinePort.getChatOutboxEntries(chatId);
      offlinePort.markCacheFallbackUsed();
      return {
        items,
        offlineOutbox,
        fromCache: true as const,
      };
    }
    emitChatError('load-messages', error, { chatId });
    throw error;
  }
}

export async function loadMoreChatMessages(
  chatId: string,
  cursor?: string,
  pageSize = 20,
  service: Pick<DesktopRealmHumanChatService, 'listMessages'> = unavailableRealmChatService,
  emitChatError: DesktopChatErrorEmitter = emitNoop,
) {
  if (!cursor) return undefined;

  try {
    const result = await listRealmChatMessages(
      chatId,
      normalizeRealmChatLimit(pageSize, 20, 100),
      cursor,
      service,
    );
    return result;
  } catch (error) {
    emitChatError('load-more-messages', error, { chatId });
    throw error;
  }
}

export async function sendChatMessage(
  chatId: string,
  content: string,
  options: Partial<RealmSendMessageInputDto>,
  service: Pick<DesktopRealmHumanChatService, 'sendMessage'> = unavailableRealmChatService,
  emitChatError: DesktopChatErrorEmitter = emitNoop,
  offline?: DesktopRendererOfflinePort,
) {
  const clientMessageId = String(options.clientMessageId || '').trim() || createClientMessageId();
  try {
    let input: RealmSendMessageInputDto;
    if (options.type && options.type !== 'TEXT') {
      if (!options.payload) throw new Error('Chat message payload is required');
      input = {
        ...options,
        type: options.type,
        payload: options.payload,
        clientMessageId,
        ...(content ? { text: content } : {}),
      };
    } else {
      input = buildRealmTextMessageInput(content, { ...options, clientMessageId });
    }
    return await service.sendMessage(
      chatId,
      input,
    );
  } catch (error) {
    if (offline && isRealmOfflineError(error)) {
      offline.markRealmUnreachable();
    }
    emitChatError('send-message', error, { chatId });
    throw error;
  }
}

export async function markChatAsRead(
  chatId: string,
  readThroughMessageId: string,
  service: Pick<DesktopRealmHumanChatService, 'markChatRead'> = unavailableRealmChatService,
  emitChatError: DesktopChatErrorEmitter = emitNoop,
) {
  try {
    await markRealmChatRead(chatId, readThroughMessageId, service);
  } catch (error) {
    emitChatError('mark-chat-read', error, { chatId });
    throw error;
  }
}

export function createRealmHumanChatData(sdk: DesktopRendererSdkPort, queries: QueryClient) {
  const service = createDesktopRealmChatService(sdk);
  const emit = sdk.socialData.emitDataError;
  // A notification detail can reveal a recall before either cache contains
  // the target. Keep those IDs only for reads already in flight at that time.
  const pending = new Set<{ chatId: string | undefined; recalls: Map<string, Set<string>> }>();
  async function read<T>(chatId: string | undefined, load: (options: ChatReadOptions) => Promise<T>) {
    const current = { chatId, recalls: new Map<string, Set<string>>() };
    pending.add(current);
    try {
      return await load({
        project(owner, id, recalled) {
          const key = JSON.stringify([owner.realmEnvironmentId, owner.accountId, id]);
          for (const messageId of current.recalls.get(key) ?? []) recalled.add(messageId);
          current.recalls.set(key, recalled);
          projectChatQueries(queries, owner, id, recalled);
          if (recalled.size) {
            for (const other of pending) {
              if (other === current || (other.chatId !== undefined && other.chatId !== id)) continue;
              const known = other.recalls.get(key) ?? new Set<string>();
              for (const messageId of recalled) known.add(messageId);
              other.recalls.set(key, known);
            }
          }
        },
      });
    } finally {
      pending.delete(current);
    }
  }
  return Object.freeze({
    loadChatById: (chatId: string, signal?: AbortSignal) => read(chatId, async options => {
      const cache = sdk.offline.capture();
      const chat = await service.getChatById(chatId);
      signal?.throwIfAborted();
      return (await cache.syncChatList([chat], { ...options, continuation: true }))[0]!;
    }),
    loadChatList: (limit = 20, signal?: AbortSignal) =>
      read(undefined, options => loadChatList(service, emit, limit, sdk.offline, signal, options)),
    loadMoreChatList: (cursor?: string, signal?: AbortSignal) => read(undefined, async options => {
      const cache = sdk.offline.capture();
      const page = await loadMoreChatList(service, emit, cursor);
      signal?.throwIfAborted();
      if (!page) return undefined;
      return { ...page, items: await cache.syncChatList(page.items, { ...options, continuation: true }) };
    }),
    startChatWithTarget: (targetAccountId: string, initialMessage: string | null = null) =>
      startChatWithTarget(targetAccountId, initialMessage, service, emit),
    loadChatMessages: (chatId: string, limit: number, markRead?: (chatId: string) => Promise<void>, signal?: AbortSignal) =>
      read(chatId, options => loadChatMessages(chatId, limit, markRead, service, emit, sdk.offline, signal, options)),
    refreshMessageMedia: (chatId: string, messageId: string) => read(chatId, async options => {
      // Re-read the containing message even when it is older than the newest page.
      // `around` is the existing Realm-owned message-id read, not a synthesized paging cursor.
      const cache = sdk.offline.capture();
      const result = await sdk.realm().humanChats.listMessages({ path: { chatId }, query: { around: messageId, limit: 1 } });
      const items = await cache.syncChatMessages(chatId, [...result.items], { ...options, continuation: true });
      const message = items.find((item) => item.id === messageId && item.chatId === chatId);
      const payload = normalizeRealmMessagePayload(message?.payload);
      return payload && 'attachment' in payload && !payload.attachment.unavailable ? payload.attachment.delivery ?? null : null;
    }),
    loadMoreChatMessages: (chatId: string, cursor?: string, pageSize = 20, signal?: AbortSignal) => read(chatId, async options => {
      const cache = sdk.offline.capture();
      const page = await loadMoreChatMessages(chatId, cursor, pageSize, service, emit);
      signal?.throwIfAborted();
      if (!page) return undefined;
      return { ...page, items: await cache.syncChatMessages(chatId, [...page.items], { ...options, continuation: true }) };
    }),
    sendChatMessage: (chatId: string, content: string, options: Partial<RealmSendMessageInputDto>) =>
      sendChatMessage(chatId, content, options, service, emit, sdk.offline),
    markChatAsRead: (chatId: string, readThroughMessageId: string) => markChatAsRead(chatId, readThroughMessageId, service, emit),
  });
}

export type RealmHumanChatData = ReturnType<typeof createRealmHumanChatData>;

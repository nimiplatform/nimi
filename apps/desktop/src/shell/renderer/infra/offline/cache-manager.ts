import type { JsonObject } from '@nimiplatform/sdk/types';
import type { RealmChatViewDto, RealmMessageViewDto } from '@nimiplatform/kit/features/chat/realm';
import { chatProjection, chatRecalls, collectRecalls, previewRecalls, redactMessage, redactPreview, type ChatReadOptions, type ChatUpdate } from './chat-update.js';
import {
  OFFLINE_CACHE_MAX_CHATS,
  OFFLINE_CACHE_MAX_MESSAGES_PER_CHAT,
  offlineScopeKey,
  type OfflineAccountScope,
  type HumanChatDraft,
} from './types.js';
import {
  hasIndexedDb,
  OFFLINE_STORE_PROFILE_METADATA,
  OFFLINE_STORE_CHAT_LIST,
  OFFLINE_STORE_CHAT_MESSAGES,
  OFFLINE_STORE_HUMAN_DRAFTS,
  openOfflineDatabase,
} from './database.js';


type MetadataRow = {
  cacheKey: string;
  payload: object | object[];
};

export type OfflineEphemeralStoreOptions = {
  readonly scope: OfflineAccountScope;
  readonly enableEphemeralStore?: boolean;
};

type OfflineEphemeralStore = {
  chatList: Map<string, object>;
  chatListReady: boolean;
  chatMessages: Map<string, Map<string, object>>;
  profileMetadata: Map<string, MetadataRow>;
  drafts: Map<string, HumanChatDraft>;
};

function createEphemeralStore(): OfflineEphemeralStore {
  return {
    chatList: new Map(),
    chatListReady: false,
    chatMessages: new Map(),
    profileMetadata: new Map(),
    drafts: new Map(),
  };
}

function toMetadataRow(
  cacheKey: string,
  payload: object | object[],
): MetadataRow {
  return { cacheKey, payload };
}

/**
 * D-OFFLINE-005: IndexedDB offline cache with explicit ephemeral store for non-browser tests.
 */
export class OfflineCacheManager {
  private db: IDBDatabase | null = null;
  private ephemeral: OfflineEphemeralStore | null = null;

  constructor(private readonly options: OfflineEphemeralStoreOptions) { offlineScopeKey(options.scope); }

  async open(): Promise<void> {
    if (this.db || this.ephemeral) {
      return;
    }
    if (!hasIndexedDb()) {
      if (this.options.enableEphemeralStore === true) {
        this.ephemeral = createEphemeralStore();
        return;
      }
      throw new Error(
        'OfflineCacheManager requires IndexedDB or explicit enableEphemeralStore=true',
      );
    }
    this.db = await openOfflineDatabase(this.options.scope);
    this.db.onversionchange = () => this.close();
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.ephemeral = null;
  }

  private ensureDb(): IDBDatabase {
    if (!this.db) {
      throw new Error('OfflineCacheManager not opened');
    }
    return this.db;
  }

  private ensureEphemeralStore(): OfflineEphemeralStore {
    if (!this.ephemeral) {
      throw new Error('OfflineCacheManager ephemeral store not opened');
    }
    return this.ephemeral;
  }

  private async complete(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  private async readChatView<T>(chatId?: string): Promise<T[]> {
    const list = chatId === undefined;
    const table = list ? OFFLINE_STORE_CHAT_LIST : OFFLINE_STORE_CHAT_MESSAGES;
    const key = list ? 'cache-state:chat-list' : `cache-state:messages:${chatId}`;
    const tx = this.ensureDb().transaction([table, OFFLINE_STORE_PROFILE_METADATA], 'readonly');
    const ready = tx.objectStore(OFFLINE_STORE_PROFILE_METADATA).getKey(key);
    const store = tx.objectStore(table);
    const rows = list ? store.getAll()
      : store.index('chatId_createdAt').getAll(IDBKeyRange.bound([chatId], [chatId, '\uffff']));
    await this.complete(tx);
    if (!ready.result) throw new Error(list ? 'OFFLINE_CHAT_CACHE_UNAVAILABLE' : 'OFFLINE_MESSAGE_CACHE_UNAVAILABLE');
    return rows.result as T[];
  }

  private async getByKey<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
    const db = this.ensureDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
  }

  // Commit revocation through the same two-store write as an event, even if
  // replacing the ordinary cache window subsequently fails.
  private applyReadRecalls(chatId: string, recalled: Set<string>, options: ChatReadOptions) {
    options.project?.(this.options.scope, chatId, recalled);
    return recalled.size ? this.applyChatUpdate({ chatId, recalled }) : undefined;
  }

  async syncChatList<T extends object>(chats: T[], options: ChatReadOptions = {}): Promise<T[]> {
    // A request issued before a recall may finish after it. Only consult the
    // previous list and the referenced messages, never unrelated histories.
    const incoming = chats as (T & RealmChatViewDto)[];
    const recalls = previewRecalls(incoming);
    const updates = [];
    for (const [id, recalled] of recalls) {
      const update = this.applyReadRecalls(id, recalled, options);
      if (update) updates.push(update);
    }
    if (updates.length) await Promise.all(updates);
    const project = (previous: Map<string, object>, lookup: (chatId: string, id: string) => object | undefined) =>
      incoming.map(chat => {
        const last = chat.lastMessage;
        if (!last) return chat;
        const recalled = recalls.get(chat.id)!;
        collectRecalls(recalled, (previous.get(chat.id) as RealmChatViewDto | undefined)?.lastMessage);
        for (const id of [last.id, last.replyTo?.id]) {
          if (!id) continue;
          const row = lookup(chat.id, id) as RealmMessageViewDto | undefined;
          if (row?.chatId === chat.id) collectRecalls(recalled, row);
        }
        return redactPreview(chat, recalled) as T;
      });
    if (this.ephemeral) {
      const ephemeral = this.ensureEphemeralStore();
      const items = project(ephemeral.chatList, (chatId, id) => ephemeral.chatMessages.get(chatId)?.get(id));
      if (options.continuation) return items;
      ephemeral.chatList.clear();
      ephemeral.chatListReady = true;
      for (const chat of items.slice(0, OFFLINE_CACHE_MAX_CHATS)) {
        const record = chat as JsonObject;
        const id = String(record.id || '').trim();
        if (!id) continue;
        ephemeral.chatList.set(id, chat);
      }
      return items;
    }
    const db = this.ensureDb();
    const tx = db.transaction([OFFLINE_STORE_CHAT_LIST, OFFLINE_STORE_CHAT_MESSAGES, OFFLINE_STORE_PROFILE_METADATA], 'readwrite');
    const messages = tx.objectStore(OFFLINE_STORE_CHAT_MESSAGES);
    const referenced = new Map<string, IDBRequest>();
    for (const { lastMessage } of incoming) {
      for (const id of [lastMessage?.id, lastMessage?.replyTo?.id]) {
        if (id && !referenced.has(id)) referenced.set(id, messages.get(id));
      }
    }
    const store = tx.objectStore(OFFLINE_STORE_CHAT_LIST);
    const previous = store.getAll();
    let items: T[];
    previous.onsuccess = () => {
      items = project(new Map(previous.result.map(row => [row.id, row])), (_, id) => referenced.get(id)?.result);
      if (options.continuation) return;
      store.clear();
      for (const chat of items.slice(0, OFFLINE_CACHE_MAX_CHATS)) store.put(chat);
      tx.objectStore(OFFLINE_STORE_PROFILE_METADATA).put(toMetadataRow('cache-state:chat-list', { available: true }));
    };
    await this.complete(tx);
    return items!;
  }

  async getCachedChatList<T extends object = JsonObject>(): Promise<T[]> {
    if (this.ephemeral) {
      if (!this.ephemeral.chatListReady) throw new Error('OFFLINE_CHAT_CACHE_UNAVAILABLE');
      return Array.from(this.ensureEphemeralStore().chatList.values()) as T[];
    }
    return this.readChatView<T>();
  }

  async syncChatMessages<T extends object>(chatId: string, messages: T[], options: ChatReadOptions = {}): Promise<T[]> {
    const incoming = messages as (T & RealmMessageViewDto)[];
    const recalled = chatRecalls(incoming);
    const update = this.applyReadRecalls(chatId, recalled, options);
    if (update) await update;
    const project = (previous: Iterable<object>, chat: RealmChatViewDto | undefined) => {
      collectRecalls(recalled, chat?.lastMessage);
      for (const item of previous) collectRecalls(recalled, item as RealmMessageViewDto);
      return incoming.map(item => redactMessage(item, recalled) as T);
    };
    if (this.ephemeral) {
      const ephemeral = this.ensureEphemeralStore();
      const items = project(ephemeral.chatMessages.get(chatId)?.values() ?? [], ephemeral.chatList.get(chatId) as RealmChatViewDto | undefined);
      if (options.continuation) return items;
      const byId = new Map<string, object>();
      for (const message of items.slice(0, OFFLINE_CACHE_MAX_MESSAGES_PER_CHAT)) {
        const record = message as JsonObject;
        const id = String(record.id || '').trim();
        if (!id) continue;
        byId.set(id, {
          ...message,
          chatId,
        });
      }
      ephemeral.chatMessages.set(chatId, byId);
      return items;
    }
    const db = this.ensureDb();
    const tx = db.transaction([OFFLINE_STORE_CHAT_LIST, OFFLINE_STORE_CHAT_MESSAGES, OFFLINE_STORE_PROFILE_METADATA], 'readwrite');
    const chat = tx.objectStore(OFFLINE_STORE_CHAT_LIST).get(chatId);
    const store = tx.objectStore(OFFLINE_STORE_CHAT_MESSAGES);
    const index = store.index('chatId_createdAt');
    const range = IDBKeyRange.bound([chatId], [chatId, '\uffff']);
    const previous = index.getAll(range);
    let items: T[];
    previous.onsuccess = () => {
      items = project(previous.result, chat.result);
      if (options.continuation) return;
      for (const message of previous.result) store.delete(message.id);
      for (const message of items.slice(0, OFFLINE_CACHE_MAX_MESSAGES_PER_CHAT)) store.put({ ...message, chatId });
      tx.objectStore(OFFLINE_STORE_PROFILE_METADATA).put(toMetadataRow(`cache-state:messages:${chatId}`, { available: true }));
    };
    await this.complete(tx);
    return items!;
  }

  async getCachedMessages<T extends object = JsonObject>(chatId: string): Promise<T[]> {
    if (this.ephemeral) {
      if (!this.ephemeral.chatMessages.has(chatId)) throw new Error('OFFLINE_MESSAGE_CACHE_UNAVAILABLE');
      return Array.from((this.ensureEphemeralStore().chatMessages.get(chatId) || new Map()).values()) as T[];
    }
    return this.readChatView<T>(chatId);
  }

  async applyChatUpdate(update: ChatUpdate): Promise<ReadonlySet<string>> {
    const { chatId, snapshot } = update;
    const recalled = new Set(update.recalled);
    const project = (chat: RealmChatViewDto | undefined, previous: RealmMessageViewDto[], readable: boolean) => {
      if (snapshot) {
        collectRecalls(recalled, chat?.lastMessage);
        for (const message of previous) collectRecalls(recalled, message);
      }
      const projection = chatProjection({ ...update, recalled });
      const updated = chat && projection.chats({ items: [chat] }).items[0];
      return {
        changed: updated !== chat ? updated : undefined,
        items: projection.messages({ items: readable ? previous : [] }).items.slice(0, OFFLINE_CACHE_MAX_MESSAGES_PER_CHAT),
      };
    };

    if (this.ephemeral) {
      const chat = this.ephemeral.chatList.get(chatId) as RealmChatViewDto | undefined;
      const messages = this.ephemeral.chatMessages.get(chatId);
      const { changed, items } = project(chat, messages ? [...messages.values()] as RealmMessageViewDto[] : [], true);
      if (changed) this.ephemeral.chatList.set(chatId, changed);
      if (messages || snapshot) {
        this.ephemeral.chatMessages.set(chatId, new Map(items.map(item => [item.id, item])));
      }
      return recalled;
    }

    // Queue both transactions together. Readability must be revoked before
    // redaction so even a concurrent reader can't see a rolled-back quote.
    const db = this.ensureDb();
    const hide = db.transaction(OFFLINE_STORE_PROFILE_METADATA, 'readwrite');
    const metadata = hide.objectStore(OFFLINE_STORE_PROFILE_METADATA);
    const markers = ['cache-state:chat-list', `cache-state:messages:${chatId}`].map(key => {
      const previous = metadata.get(key);
      metadata.delete(key);
      return previous;
    });
    const tx = db.transaction([OFFLINE_STORE_CHAT_LIST, OFFLINE_STORE_CHAT_MESSAGES, OFFLINE_STORE_PROFILE_METADATA], 'readwrite');
    const chats = tx.objectStore(OFFLINE_STORE_CHAT_LIST);
    const chat = chats.get(chatId);
    const messages = tx.objectStore(OFFLINE_STORE_CHAT_MESSAGES);
    const range = IDBKeyRange.bound([chatId], [chatId, '\uffff']);
    const page = messages.index('chatId_createdAt').getAll(range);
    page.onsuccess = () => {
      // A failed write leaves unreadable rows. Retain their recall IDs
      // when redacting the snapshot, but never copy their bodies into it.
      const previous: RealmMessageViewDto[] = page.result;
      const { changed, items } = project(chat.result, previous, Boolean(markers[1]!.result));
      if (changed) chats.put(changed);
      const byId = new Map(items.map(item => [item.id, item]));
      for (const item of previous) {
        if (!byId.has(item.id)) messages.delete(item.id);
        else if (byId.get(item.id) === item) byId.delete(item.id);
      }
      for (const item of byId.values()) messages.put(item);
      const restore = tx.objectStore(OFFLINE_STORE_PROFILE_METADATA);
      if (markers[0]!.result) restore.put(markers[0]!.result);
      if (snapshot || markers[1]!.result) restore.put(toMetadataRow(`cache-state:messages:${chatId}`, { available: true }));
    };
    await Promise.all([this.complete(hide), this.complete(tx)]);
    return recalled;
  }

  async syncProfileMetadata<T extends object>(profileKey: string, payload: T): Promise<void> {
    const row = toMetadataRow(profileKey, payload);
    if (this.ephemeral) {
      this.ensureEphemeralStore().profileMetadata.set(profileKey, row);
      return;
    }
    const db = this.ensureDb();
    const tx = db.transaction(OFFLINE_STORE_PROFILE_METADATA, 'readwrite');
    tx.objectStore(OFFLINE_STORE_PROFILE_METADATA).put(row);
    await this.complete(tx);
  }

  async getCachedProfileMetadata<T extends object = JsonObject>(profileKey: string): Promise<T | null> {
    if (this.ephemeral) {
      const row = this.ensureEphemeralStore().profileMetadata.get(profileKey);
      return row && !Array.isArray(row.payload) ? row.payload as T : null;
    }
    const row = await this.getByKey<MetadataRow>(OFFLINE_STORE_PROFILE_METADATA, profileKey);
    return row && !Array.isArray(row.payload) ? row.payload as T : null;
  }

  async removeProfileMetadata(profileKey: string): Promise<void> {
    if (this.ephemeral) { this.ephemeral.profileMetadata.delete(profileKey); return; }
    const tx = this.ensureDb().transaction(OFFLINE_STORE_PROFILE_METADATA, 'readwrite');
    tx.objectStore(OFFLINE_STORE_PROFILE_METADATA).delete(profileKey);
    await this.complete(tx);
  }

  async saveHumanDraft(draft: HumanChatDraft): Promise<void> {
    if (this.ephemeral) {
      this.ephemeral.drafts.set(draft.peerAccountId, structuredClone(draft));
      return;
    }
    const tx = this.ensureDb().transaction(OFFLINE_STORE_HUMAN_DRAFTS, 'readwrite');
    tx.objectStore(OFFLINE_STORE_HUMAN_DRAFTS).put(draft);
    await this.complete(tx);
  }

  async loadHumanDraft(peerAccountId: string): Promise<HumanChatDraft | null> {
    return this.ephemeral
      ? structuredClone(this.ephemeral.drafts.get(peerAccountId) ?? null)
      : (await this.getByKey<HumanChatDraft>(OFFLINE_STORE_HUMAN_DRAFTS, peerAccountId)) ?? null;
  }
}

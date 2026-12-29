import type { JsonObject } from '@nimiplatform/sdk/types';
import type { ChatReadOptions, ChatUpdate } from '../infra/offline/chat-update.js';
import type {
  PersistentOutboxEntry,
  OfflineAccountScope,
  HumanChatDraft,
} from '../infra/offline/types.js';

export interface DesktopRendererOfflinePort {
  /** Capture before starting a remote read or mutation, not after it returns. */
  capture(): DesktopRendererOfflinePort;
  purgeAccount(scope: OfflineAccountScope): Promise<void>;
  saveHumanDraft(draft: HumanChatDraft): Promise<void>;
  loadHumanDraft(peerAccountId: string): Promise<HumanChatDraft | null>;
  syncChatList<T extends object>(chats: T[], options?: ChatReadOptions): Promise<T[]>;
  getCachedChatList<T extends object = JsonObject>(): Promise<T[]>;
  syncChatMessages<T extends object>(chatId: string, messages: T[], options?: ChatReadOptions): Promise<T[]>;
  getCachedMessages<T extends object = JsonObject>(chatId: string): Promise<T[]>;
  applyChatUpdate(update: ChatUpdate): Promise<ReadonlySet<string>>;
  syncProfileMetadata<T extends object>(profileKey: string, payload: T): Promise<void>;
  getCachedProfileMetadata<T extends object = JsonObject>(profileKey: string): Promise<T | null>;
  removeProfileMetadata(profileKey: string): Promise<void>;
  upsertChatOutboxEntry(entry: PersistentOutboxEntry): Promise<void>;
  getChatOutboxEntry(clientMessageId: string): Promise<PersistentOutboxEntry | undefined>;
  getChatOutboxEntries(chatId?: string): Promise<PersistentOutboxEntry[]>;
  removeChatOutboxEntry(clientMessageId: string): Promise<void>;
  markChatOutboxFailed(clientMessageId: string, reason: string): Promise<void>;
  markCacheFallbackUsed(): void;
  markRealmUnreachable(): void;
  getTier(): 'L0' | 'L1' | 'L2';
  dispose(): void;
}

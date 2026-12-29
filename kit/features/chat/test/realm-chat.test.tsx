import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealm, createRealmFetchTransport } from '@nimiplatform/sdk/realm';
import {
  ChatComposerResizeHandle,
  ChatComposerShell,
  ChatPanelState,
  ChatStreamStatus,
  ChatThreadHeader,
  RealmChatTimeline,
} from '../src/ui.js';
import {
  applyRealmMessageToChatsResult,
  applyRealmMessageUpdateToChatsResult,
  applyRealmMessageUpdateToMessagesResult,
  buildRealmStartChatInput,
  buildRealmTextMessageInput,
  createRealmChatResourceAttachmentPayload,
  createRealmChatService,
  createRealmChatComposerAdapter,
  extractRealmChatAttachmentTargetId,
  filterRealmDirectHumanChats,
  getRealmChatTimelineDisplayModel,
  getRealmHumanChatTitle,
  getRealmHumanTargetId,
  isRealmDirectHumanChat,
  listRealmChatMessages,
  listRealmChats,
  mergeRealmMessageIntoMessagesResult,
  normalizeRealmChatLimit,
  normalizeRealmMessageView,
  normalizeRealmMessagePayload,
  resolveCanonicalRealmHumanChatId,
  resolveRealmChatAttachmentPreviewText,
  resolveRealmChatMediaUrl,
  resolveRealmChatPayloadMediaUrl,
  sendRealmChatMessage,
  startRealmChatWithTarget,
  syncRealmChatEvents,
  collapseRealmHumanChatsToTargets,
  toRealmHumanConversationThreadSummary,
  toRealmHumanTargetSummary,
  useRealmMessageTimeline,
  useRealmChatComposer,
  type RealmChatService,
  type RealmChatViewDto,
  type RealmMessageViewDto,
} from '../src/realm.js';

(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  }
).IS_REACT_ACT_ENVIRONMENT = true;

function flush() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function dispatchTextareaValue(element: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
      await flush();
    });
  }
  container?.remove();
  root = null;
  container = null;
});

function ComposerHarness({
  chatId,
  service,
}: {
  chatId: string;
  service: RealmChatService;
}) {
  const composer = useRealmChatComposer({
    chatId,
    service,
  });

  return (
    <div>
      <textarea
        ref={composer.textareaRef}
        value={composer.text}
        onInput={(event) => composer.handleTextChange(event as never)}
        onKeyDown={(event) => composer.handleKeyDown(event)}
      />
      <button type="button" onClick={() => {
        void composer.handleSubmit();
      }}>
        send
      </button>
      <div data-testid="error">{composer.error || ''}</div>
    </div>
  );
}

function TimelineHarness(input: {
  messagesData: Parameters<typeof useRealmMessageTimeline>[0]['messagesData'];
  uploadPlaceholders?: Parameters<typeof useRealmMessageTimeline>[0]['uploadPlaceholders'];
}) {
  const messages = useRealmMessageTimeline({
    messagesData: input.messagesData,
    uploadPlaceholders: input.uploadPlaceholders,
  });
  return <div data-testid="timeline-count">{messages.length}</div>;
}

describe('Realm chat response identity', () => {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const message = {
    id: 'm', chatId: 'chat', clientMessageId: 'send-1', senderId: 'me', createdAt,
    type: 'TEXT', text: 'hello', payload: { content: 'hello' }, isRead: false,
  };
  const chat = {
    id: 'chat', createdAt, updatedAt: createdAt, lastMessageAt: createdAt, unreadCount: 0, lastMessage: message,
    otherUser: { id: 'peer', handle: 'peer', displayName: 'Peer', createdAt },
  };
  function serviceFor(...responses: unknown[]) {
    const transport = createRealmFetchTransport({
      baseUrl: 'https://realm.test',
      fetch: async (_, init) => Response.json(responses.shift(), { status: init?.method === 'POST' ? 201 : 200 }),
    });
    return createRealmChatService(createRealm({ transport }).humanChats);
  }

  it('rejects a foreign chat or last message and accepts a chat without a preview', async () => {
    const mixed = { ...chat, lastMessage: { ...message, chatId: 'other' } };
    await expect(serviceFor(chat).getChatById('other')).rejects.toThrow(/chat/i);
    await expect(serviceFor(mixed).getChatById('chat')).rejects.toThrow(/chat/i);
    await expect(serviceFor({ items: [mixed], nextCursor: null }).listChats()).rejects.toThrow(/chat/i);
    const empty = { ...chat, lastMessage: null, lastMessageAt: null };
    await expect(serviceFor(empty).getChatById(' chat ')).resolves.toEqual(empty);
  });

  it('rejects the whole page when one message belongs to a different chat', async () => {
    const page = { items: [message, { ...message, id: 'other-id', chatId: 'other' }], nextBefore: 'older', nextAfter: null };
    await expect(serviceFor(page).listMessages('chat')).rejects.toThrow(/chat/i);
    const history = { ...page, items: [{ ...message, clientMessageId: undefined }] };
    await expect(serviceFor(history).listMessages(' chat ')).resolves.toMatchObject(history);
  });

  it('only confirms a response for this chat and this send intent', async () => {
    const onResponse = vi.fn();
    const submit = (response: unknown) => createRealmChatComposerAdapter({
      chatId: ' chat ', service: serviceFor(response), messageOptions: { clientMessageId: 'send-1' }, onResponse,
    }).submit({ text: 'hello', attachments: [] });
    await expect(submit({ ...message, chatId: 'other' })).rejects.toThrow(/chat/i);
    await expect(submit({ ...message, clientMessageId: 'send-2' })).rejects.toThrow(/message/i);
    await expect(submit({ ...message, clientMessageId: undefined })).rejects.toThrow(/message/i);
    expect(onResponse).not.toHaveBeenCalled();
    await submit(message);
    expect(onResponse).toHaveBeenCalledOnce();
  });

  it('opens an existing conversation only with the requested peer, even without an initial message', async () => {
    const existing = { chatId: chat.id, created: false, initialMessage: null };
    const foreign = { ...chat, otherUser: { ...chat.otherUser, id: 'other' } };
    await expect(startRealmChatWithTarget('peer', null, serviceFor(existing, foreign))).rejects.toThrow(/peer/i);
    await expect(startRealmChatWithTarget(' peer ', null, serviceFor(existing, chat))).resolves.toMatchObject({ ...existing, chat });
    await expect(startRealmChatWithTarget('peer', 'hello', serviceFor(existing, chat))).resolves.toMatchObject({ ...existing, chat });
  });

  it('binds the initial message to the opened chat and the supplied send ID', async () => {
    const created = { chatId: chat.id, created: true, initialMessage: message };
    const input = { targetAccountId: 'peer', ...buildRealmTextMessageInput('hello', { clientMessageId: 'send-1' }) };
    const start = (initialMessage: unknown) => serviceFor({ ...created, initialMessage }).startChat(input);
    await expect(start({ ...message, chatId: 'other' })).rejects.toThrow(/chat/i);
    await expect(start({ ...message, clientMessageId: 'other' })).rejects.toThrow(/message/i);
    await expect(start({ ...message, clientMessageId: undefined })).rejects.toThrow(/message/i);
    await expect(start(message)).resolves.toEqual(created);
    await expect(serviceFor(created).startChat({ ...input, clientMessageId: undefined })).resolves.toEqual(created);
  });

  it('checks both the event and payload identities of chat deltas', async () => {
    const event = {
      chatId: chat.id, streamId: 'stream', eventId: 'event', seq: 1, actorId: 'me', occurredAt: createdAt,
      kind: 'message.created', payload: { message: { ...message, editedAt: null } },
    };
    const delta = { mode: 'delta', highWatermarkSeq: 1, events: [event] };
    const sync = (change: unknown) => serviceFor({ ...delta, events: [change] }).syncChatEvents('chat', 0);
    await expect(sync({ ...event, chatId: 'other' })).rejects.toThrow(/chat/i);
    await expect(sync({ ...event, payload: { message: { ...event.payload.message, chatId: 'other' } } })).rejects.toThrow(/chat/i);
    await expect(sync({ ...event, kind: 'message.recalled', payload: {
      chatId: 'other', messageId: message.id, recalledAt: createdAt,
    } })).rejects.toThrow(/chat/i);
    await expect(sync({ ...event, kind: 'chat.read', payload: {
      chatId: 'other', readerId: 'me', readThroughMessageId: message.id, readAt: createdAt,
    } })).rejects.toThrow(/chat/i);
    await expect(sync(event)).resolves.toEqual(delta);
  });

  it('rejects a foreign chat, preview or message in a full sync', async () => {
    const snapshot = { chat, messages: [message] };
    const full = { mode: 'full', highWatermarkSeq: 1, events: [], snapshot };
    const other = { ...message, chatId: 'other' };
    const sync = (value: unknown) => serviceFor({ ...full, snapshot: value }).syncChatEvents(' chat ', 0);
    await expect(sync({ ...snapshot, chat: { ...chat, id: 'other', lastMessage: other } })).rejects.toThrow(/chat/i);
    await expect(sync({ ...snapshot, chat: { ...chat, lastMessage: other } })).rejects.toThrow(/chat/i);
    await expect(sync({ ...snapshot, messages: [message, other] })).rejects.toThrow(/chat/i);
    await expect(sync(snapshot)).resolves.toEqual(full);
  });
});

describe('chat realm helpers', () => {
  it('builds a default TEXT payload for realm chat messages', () => {
    const message = buildRealmTextMessageInput('  hello realm  ');
    expect(message).toMatchObject({
      clientMessageId: expect.stringMatching(/\S/),
      type: 'TEXT',
      text: 'hello realm',
      payload: { content: 'hello realm' },
    });
    expect(buildRealmTextMessageInput('hello realm').clientMessageId).not.toBe(message.clientMessageId);
  });

  it('keeps a single bounded body across typed text and message options', () => {
    expect(buildRealmTextMessageInput(' hello ', { clientMessageId: 'id', text: 'hello' }))
      .toEqual({ clientMessageId: 'id', type: 'TEXT', text: 'hello', payload: { content: 'hello' } });
    expect(() => buildRealmTextMessageInput('hello', { text: 'other' })).toThrow(/match/);
    expect(() => buildRealmTextMessageInput('hello', { payload: { content: 'other' } })).toThrow(/match/);
    expect(() => buildRealmTextMessageInput('x'.repeat(10_001))).toThrow(/10,000/);
  });

  it('owns direct human chat filtering and canonical target projection', () => {
    const chats = [
      {
        id: 'chat-older',
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
        lastMessageAt: '2026-04-01T00:00:00.000Z',
        unreadCount: 0,
        otherUser: {
          id: 'user-1',
          displayName: '',
          handle: '~alice',
          avatarUrl: '/alice.png',
        },
        lastMessage: {
          id: 'msg-older',
          chatId: 'chat-older',
          senderId: 'user-1',
          type: 'TEXT',
          text: 'older',
          createdAt: '2026-04-01T00:00:00.000Z',
          isRead: true,
          payload: { content: 'older' },
        },
      },
      {
        id: 'chat-newer',
        createdAt: '2026-04-02T00:00:00.000Z',
        updatedAt: '2026-04-02T00:00:00.000Z',
        lastMessageAt: '2026-04-02T00:00:00.000Z',
        unreadCount: 2,
        otherUser: {
          id: 'user-1',
          displayName: 'Alice',
          handle: 'alice',
          avatarUrl: '/alice.png',
        },
        lastMessage: {
          id: 'msg-newer',
          chatId: 'chat-newer',
          senderId: 'user-1',
          type: 'TEXT',
          text: '',
          createdAt: '2026-04-02T00:00:00.000Z',
          isRead: false,
          payload: { content: 'newer' },
        },
      },
      {
        id: 'chat-source',
        createdAt: '2026-04-03T00:00:00.000Z',
        updatedAt: '2026-04-03T00:00:00.000Z',
        lastMessageAt: '2026-04-03T00:00:00.000Z',
        unreadCount: 9,
        sourceRef: 'realm-persona:persona-1',
        runtimeSourceRef: 'runtime-source-1',
        otherUser: {
          id: 'persona-1',
          displayName: 'Persona',
          handle: 'persona',
        },
        lastMessage: null,
      },
      {
        id: 'chat-missing-id',
        otherUser: {
          displayName: 'Bob',
        },
      },
      {
        id: 'chat-malformed',
        otherUser: 'user-3',
      },
    ] as unknown as readonly RealmChatViewDto[];
    const aliceNewer = chats[1] as RealmChatViewDto;

    expect(isRealmDirectHumanChat(chats[0])).toBe(true);
    expect(isRealmDirectHumanChat(chats[2])).toBe(false);
    expect(isRealmDirectHumanChat(chats[3])).toBe(false);
    expect(isRealmDirectHumanChat(chats[4])).toBe(false);
    expect(filterRealmDirectHumanChats(chats).map((chat) => chat.id)).toEqual(['chat-older', 'chat-newer']);

    const collapsed = collapseRealmHumanChatsToTargets(filterRealmDirectHumanChats(chats));
    expect(collapsed.map((chat) => chat.id)).toEqual(['chat-newer']);
    expect(resolveCanonicalRealmHumanChatId(filterRealmDirectHumanChats(chats), 'user-1')).toBe('chat-newer');
    expect(getRealmHumanTargetId(aliceNewer)).toBe('user-1');
    expect(getRealmHumanChatTitle(aliceNewer)).toBe('Alice');

    const uploadedAvatar = { resourceId: 'avatar-resource', contentVersion: 'a'.repeat(64), publicationGeneration: 1,
      policyVersion: 'v1', expiresAt: null, images: [], originalUrl: null, previewUrl: null, video: null };
    const withAvatar = {
      ...aliceNewer,
      otherUser: { ...aliceNewer.otherUser, avatarResourceId: uploadedAvatar.resourceId, avatarMedia: uploadedAvatar, avatarUrl: null },
    };
    expect(toRealmHumanTargetSummary(withAvatar, {
      noMessagesFallback: 'No messages',
      unknownTitle: 'Unknown',
    })).toMatchObject({
      id: 'user-1',
      source: 'human',
      canonicalSessionId: 'chat-newer',
      title: 'Alice',
      handle: '@alice',
      previewText: 'newer',
      unreadCount: 2,
      avatarUrl: null,
      avatarResourceId: uploadedAvatar.resourceId,
      avatarMedia: uploadedAvatar,
      metadata: {
        otherUserId: 'user-1',
      },
    });

    expect(toRealmHumanConversationThreadSummary(aliceNewer, {
      formatUpdatedAt: ({ timestamp }) => `formatted:${timestamp}`,
    })).toMatchObject({
      id: 'chat-newer',
      mode: 'human',
      title: 'Alice',
      updatedAt: 'formatted:2026-04-02T00:00:00.000Z',
      targetId: 'user-1',
    });
  });

  it('submits through the realm chat composer adapter', async () => {
    const sendMessage = vi.fn(async () => ({
      id: 'msg-1',
      chatId: 'chat-1',
      text: 'hello realm',
      type: 'TEXT',
    }));
    const onResponse = vi.fn(async () => {});
    const adapter = createRealmChatComposerAdapter({
      chatId: 'chat-1',
      service: {
        listChats: async () => ({ items: [] }),
        getChatById: async () => ({ id: 'chat-1' }),
        startChat: async () => ({ chatId: 'chat-1' }),
        listMessages: async () => ({ items: [] }),
        sendMessage,
        markChatRead: async () => {},
        syncChatEvents: async () => ({ items: [], snapshot: null }),
      } as unknown as RealmChatService,
      onResponse,
    });

    await adapter.submit({
      text: 'hello realm',
      attachments: [],
    });

    expect(sendMessage).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      clientMessageId: expect.stringMatching(/\S/),
      type: 'TEXT',
      text: 'hello realm',
      payload: { content: 'hello realm' },
    }));
    expect(onResponse).toHaveBeenCalledTimes(1);
  });

  it('binds realm chat service into useChatComposer', async () => {
    const sendMessage = vi.fn(async () => ({
      id: 'msg-1',
      chatId: 'chat-1',
      text: 'hello from hook',
      type: 'TEXT',
    }));

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <ComposerHarness
          chatId="chat-1"
          service={{
            listChats: async () => ({ items: [] }),
            getChatById: async () => ({ id: 'chat-1' }),
            startChat: async () => ({ chatId: 'chat-1' }),
            listMessages: async () => ({ items: [] }),
            sendMessage,
            markChatRead: async () => {},
            syncChatEvents: async () => ({ items: [], snapshot: null }),
          } as unknown as RealmChatService}
        />,
      );
      await flush();
    });

    const textarea = container.querySelector('textarea');
    expect(textarea).toBeTruthy();
    dispatchTextareaValue(textarea as HTMLTextAreaElement, 'hello from hook');

    await act(async () => {
      textarea?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await flush();
    });

    expect(sendMessage).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      text: 'hello from hook',
    }));
  });

  it('routes convenience helpers through the realm chat service', async () => {
    const sendMessage = vi.fn(async () => ({
      id: 'msg-1',
      chatId: 'chat-1',
      text: 'hello helper',
      type: 'TEXT',
    }));
    const startChat = vi.fn(async () => ({ chatId: 'chat-started', created: false, initialMessage: null }));
    const getChatById = vi.fn(async (chatId: string) => ({ id: chatId, otherUser: { id: 'user-2' } }));
    const listMessages = vi.fn(async () => ({ items: [] }));
    const syncChatEventsSpy = vi.fn(async () => ({
      items: [],
      snapshot: null,
    }));
    const service = {
      listChats: async () => ({ items: [] }),
      getChatById,
      startChat,
      listMessages,
      sendMessage,
      markChatRead: async () => {},
      syncChatEvents: syncChatEventsSpy,
    } as unknown as RealmChatService;

    await sendRealmChatMessage('chat-1', 'hello helper', service);
    await startRealmChatWithTarget(' user-2 ', ' hello start ', service);
    await listRealmChatMessages(' chat-1 ', 250, 'cursor-1', service);
    await listRealmChatMessages('chat-1', 0, 'cursor-2', service);
    await syncRealmChatEvents('chat-1', 12, 300, service);
    await syncRealmChatEvents('chat-1', -1, 999, service);

    expect(sendMessage).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      clientMessageId: expect.stringMatching(/\S/),
      text: 'hello helper',
    }));
    expect(buildRealmStartChatInput(' user-2 ', ' hello start ')).toEqual({
      clientMessageId: expect.stringMatching(/\S/),
      targetAccountId: 'user-2',
      type: 'TEXT',
      text: 'hello start',
      payload: { content: 'hello start' },
    });
    expect(startChat).toHaveBeenCalledWith(expect.objectContaining({
      clientMessageId: expect.stringMatching(/\S/),
      targetAccountId: 'user-2',
      type: 'TEXT',
      text: 'hello start',
      payload: { content: 'hello start' },
    }));
    expect(getChatById).toHaveBeenCalledWith('chat-started');
    expect(normalizeRealmChatLimit(0, 20, 100)).toBe(20);
    expect(normalizeRealmChatLimit(250, 20, 100)).toBe(100);
    expect(listMessages).toHaveBeenCalledWith('chat-1', 100, 'cursor-1');
    expect(listMessages).toHaveBeenCalledWith('chat-1', 50, 'cursor-2');
    expect(syncChatEventsSpy).toHaveBeenCalledWith('chat-1', 12, 300);
    expect(syncChatEventsSpy).toHaveBeenCalledWith('chat-1', 0, 500);
  });

  it('normalizes generated Realm message payloads', () => {
    const message = normalizeRealmMessageView({
      id: 'msg-1',
      chatId: 'chat-1',
      senderId: 'user-2',
      type: 'TEXT',
      text: 'hello confirmed',
      payload: { content: 'hello confirmed' },
      createdAt: '2026-03-24T10:00:00.000Z',
    });
    expect(message).toMatchObject({
      id: 'msg-1',
      chatId: 'chat-1',
      senderId: 'user-2',
      text: 'hello confirmed',
    });
  });

  it('rejects unknown message types and missing text bodies', () => {
    expect(normalizeRealmMessageView({
      id: 'msg-unsupported',
      chatId: 'chat-1',
      senderId: 'user-1',
      type: 'UNSUPPORTED',
      createdAt: '2026-03-21T00:00:00.000Z',
      isRead: false,
      payload: null,
    })).toBeNull();

    expect(normalizeRealmMessageView({
      id: 'msg-text',
      chatId: 'chat-1',
      senderId: 'user-1',
      type: 'TEXT',
      createdAt: '2026-03-21T00:00:00.000Z',
      isRead: false,
      payload: null,
    })).toBeNull();
  });

  it('keeps edited answers, older pages and list previews redacted after recall', () => {
    const replyTo = { id: 'original', senderId: 'owner', type: 'TEXT', text: 'quoted', payload: null };
    const answer = normalizeRealmMessageView({
      id: 'answer', chatId: 'chat-1', senderId: 'peer', type: 'TEXT',
      text: 'answer', payload: { content: 'answer' }, replyTo, createdAt: '2026-01-01T00:00:00Z',
    })!;
    const edited = normalizeRealmMessageView({
      ...answer, payload: { content: 'edited answer' }, editedAt: '2026-01-01T00:00:01.000Z',
    })!;
    const sibling = { ...answer, id: 'sibling', replyTo: { ...replyTo, id: 'other' } };
    const recall = { chatId: answer.chatId, messageId: replyTo.id };
    const hidden = { ...replyTo, type: 'RECALL', text: '' };
    const page = applyRealmMessageUpdateToMessagesResult({ items: [answer, sibling], nextBefore: 'older' }, recall)!;
    expect(page.nextBefore).toBe('older');
    expect(page.items).toEqual([{ ...answer, replyTo: hidden }, sibling]);
    const afterEdit = applyRealmMessageUpdateToMessagesResult(page, edited)!;
    expect(afterEdit.items[0]).toMatchObject({ text: 'edited answer', replyTo: hidden, editedAt: '2026-01-01T00:00:01.000Z' });
    expect(mergeRealmMessageIntoMessagesResult(afterEdit, answer).items.find(item => item.id === answer.id)).toEqual(afterEdit.items[0]);
    const original = { ...answer, id: 'original', replyTo: undefined };
    const recalled = applyRealmMessageUpdateToMessagesResult({ items: [original] }, recall)!;
    expect(mergeRealmMessageIntoMessagesResult(recalled, original).items[0]).toMatchObject({ type: 'RECALL', text: null, payload: null });
    const recalledAnswer = applyRealmMessageUpdateToMessagesResult({ items: [answer] }, { chatId: answer.chatId, messageId: answer.id })!;
    const bothRecalled = applyRealmMessageUpdateToMessagesResult(recalledAnswer, recall)!;
    expect(bothRecalled.items[0]).toMatchObject({ type: 'RECALL', text: null, payload: null, replyTo: hidden });
    expect(applyRealmMessageUpdateToMessagesResult({ items: [answer] }, { ...recall, chatId: 'other' })?.items[0]).toBe(answer);
    const chat = { id: answer.chatId, lastMessage: edited, unreadCount: 1 } as RealmChatViewDto;
    const list = applyRealmMessageUpdateToChatsResult({ current: { items: [chat] }, chatId: answer.chatId, message: recall });
    expect(list.data?.items[0]).toEqual({ ...chat, lastMessage: { ...edited, replyTo: hidden } });
  });

  it('merges confirmed messages into chat list state', () => {
    const result = applyRealmMessageToChatsResult({
      current: {
        items: [
          {
            id: 'chat-1',
            createdAt: '2026-03-24T08:00:00.000Z',
            updatedAt: '2026-03-24T09:00:00.000Z',
            unreadCount: 0,
            lastMessageAt: '2026-03-24T09:00:00.000Z',
            otherUser: {
              id: 'user-2',
              createdAt: '2026-03-24T08:00:00.000Z',
              displayName: 'Alex',
              handle: 'alex',
            },
            lastMessage: {
              id: 'old-msg',
              chatId: 'chat-1',
              senderId: 'user-1',
              type: 'TEXT',
              text: 'older',
              createdAt: '2026-03-24T09:00:00.000Z',
              isRead: true,
              payload: { content: 'older' },
            },
          },
        ],
        nextCursor: '',
      },
      message: {
        id: 'msg-2',
        chatId: 'chat-1',
        senderId: 'user-2',
        type: 'TEXT',
        text: 'newer',
        createdAt: '2026-03-24T10:00:00.000Z',
        isRead: false,
        payload: { content: 'newer' },
      },
      currentUserId: 'user-1',
      selectedChatId: null,
    });

    expect(result.found).toBe(true);
    expect(result.shouldMarkRead).toBe(false);
    expect(result.data?.items?.[0]).toMatchObject({
      id: 'chat-1',
      unreadCount: 1,
      lastMessageAt: '2026-03-24T10:00:00.000Z',
    });
  });

  it('merges confirmed and upload placeholder messages for timeline state', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <TimelineHarness
          messagesData={{
            items: [
              {
                id: 'msg-1',
                chatId: 'chat-1',
                senderId: 'user-2',
                type: 'TEXT',
                text: 'hello',
                createdAt: '2026-03-24T09:00:00.000Z',
                isRead: false,
                payload: { content: 'hello' },
              },
            ],
          }}
          uploadPlaceholders={[
            {
              id: 'upload-1',
              chatId: 'chat-1',
              previewUrl: '/preview.png',
              kind: 'image',
              senderId: 'user-1',
              createdAt: '2026-03-24T09:02:00.000Z',
            },
          ]}
        />,
      );
      await flush();
    });

    expect(container.querySelector('[data-testid="timeline-count"]')?.textContent).toBe('2');
  });

  it('derives a stable display model for uploading media timeline messages', () => {
    expect(getRealmChatTimelineDisplayModel({
      id: 'upload-1',
      chatId: 'chat-1',
      senderId: 'user-1',
      type: 'ATTACHMENT',
      text: null,
      payload: {
        attachment: {
          targetType: 'RESOURCE',
          targetId: 'resource-preview-upload-1',
          displayKind: 'IMAGE',
          externalUrl: '/preview.png',
        },
      },
      createdAt: '2026-03-24T09:01:00.000Z',
      isRead: true,
      deliveryState: 'pending',
      deliveryError: null,
      localPreviewUrl: '/preview.png',
      localUploadState: 'uploading',
    }, 'user-1')).toMatchObject({
      isMe: true,
      kind: 'image',
      isImageMessage: true,
      isMediaMessage: true,
      localPreviewUrl: '/preview.png',
      isUploadingMedia: true,
      showDeliveryState: true,
      deliveryState: 'pending',
    });

    expect(getRealmChatTimelineDisplayModel({
      id: 'attachment-1', chatId: 'chat-1', senderId: 'user-2', type: 'ATTACHMENT', text: null,
      payload: { attachment: { targetType: 'RESOURCE', targetId: 'r', displayKind: 'IMAGE', unavailable: true } },
      createdAt: '2026-03-24T09:02:00.000Z', isRead: true, deliveryState: 'sent',
      deliveryError: null, localPreviewUrl: null, localUploadState: null,
    }, 'user-1')).toMatchObject({
      isMe: false, kind: 'text', isImageMessage: false, isMediaMessage: false, resolvedText: 'Attachment unavailable',
    });
  });

  it('shows links and user references without captions in both the timeline and the conversation list', async () => {
    const createdAt = '2026-03-24T09:02:00.000Z';
    const cases = [
      ['LINK_REF', { url: 'https://example.com', title: 'Example' }, null, 'Example'],
      ['LINK_REF', { url: 'https://example.com/about' }, '', 'https://example.com/about'],
      ['USER_REF', { userId: '123', snapshot: { displayName: 'Mika', handle: 'mika' } }, '', 'Mika'],
      ['USER_REF', { userId: '123', snapshot: { handle: 'mika' } }, null, '@mika'],
      ['USER_REF', { userId: '123' }, '', '@123'],
      ['LINK_REF', { url: 'https://example.com' }, 'My caption', 'My caption'],
    ] as const;
    const messages = cases.map(([type, payload, text, expected], i) => {
      const message = { id: String(i), chatId: 'chat', senderId: 'other', type, text, payload,
        createdAt, isRead: true, deliveryState: 'sent' } as const;
      const chat = { id: 'chat', lastMessage: message, unreadCount: 0, lastMessageAt: createdAt,
        createdAt, updatedAt: createdAt, otherUser: { id: 'other', handle: 'other', displayName: 'Other', createdAt } };
      expect(toRealmHumanConversationThreadSummary(chat).previewText).toBe(expected);
      expect(toRealmHumanTargetSummary(chat).previewText).toBe(expected);
      expect(getRealmChatTimelineDisplayModel(message, 'me').resolvedText).toBe(expected);
      return message;
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(<RealmChatTimeline currentUserId="me" messages={messages} />); });
    for (const [, , , expected] of cases) expect(container.textContent).toContain(expected);
  });

  it('keeps a caption and a localized notice in the timeline and conversation previews', async () => {
    const message = {
      id: 'caption', chatId: 'chat', senderId: 'other', type: 'ATTACHMENT', text: '原消息',
      payload: { attachment: { targetType: 'RESOURCE', targetId: 'r', displayKind: 'IMAGE', unavailable: true } },
      createdAt: '2026-03-24T09:02:00.000Z', isRead: true, deliveryState: 'sent',
    } as const;
    const notice = '附件不可用';
    const caption = '原消息\n附件不可用';
    const chat: RealmChatViewDto = {
      id: 'chat', lastMessage: message, unreadCount: 0, lastMessageAt: message.createdAt,
      createdAt: message.createdAt, updatedAt: message.createdAt,
      otherUser: { id: 'other', handle: 'other', displayName: 'Other', createdAt: message.createdAt },
    };
    const options = { attachmentUnavailableLabel: notice };
    expect(toRealmHumanConversationThreadSummary(chat, options).previewText).toBe(caption);
    expect(toRealmHumanTargetSummary(chat, options).previewText).toBe(caption);
    expect(getRealmChatTimelineDisplayModel(message, 'me', notice)).toMatchObject({
      kind: 'text', isMediaMessage: false, resolvedText: caption,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<RealmChatTimeline currentUserId="me" messages={[message]} attachmentUnavailableLabel={notice} />);
    });
    expect(container.textContent).toContain(caption);
    expect(container.querySelector('img,video')).toBeNull();
  });

  it('keeps the opaque chat continuation and the 50-row owner limit', async () => {
    const listChats = vi.fn(async () => ({ items: [], nextCursor: 'cursor:2' }));
    const service = createRealmChatService({ listChats } as never);
    expect(await listRealmChats(200, 'cursor:1', service)).toEqual({ items: [], nextCursor: 'cursor:2' });
    expect(listChats).toHaveBeenCalledWith({ path: {}, query: { limit: 50, cursor: 'cursor:1' } });
  });

  it('sends only the resource identity and renders direct attachment labels including replies', () => {
    expect(extractRealmChatAttachmentTargetId({ resourceId: ' resource-1 ' })).toBe('resource-1');
    expect(() => extractRealmChatAttachmentTargetId({ storageRef: 'legacy-ref' } as never)).toThrow('chat-attachment-target-id-required');
    const reference = { targetType: 'RESOURCE', targetId: 'resource-1' };
    expect(createRealmChatResourceAttachmentPayload(' resource-1 ')).toEqual({ attachment: reference });
    for (const [displayKind, label] of Object.entries({ IMAGE: 'Image', VIDEO: 'Video', AUDIO: 'Audio', TEXT: 'Text' })) {
      const payload = { attachment: { ...reference, displayKind } };
      const message = normalizeRealmMessageView({
        id: 'm', chatId: 'chat', senderId: 'user', type: 'ATTACHMENT', payload, createdAt: '2026-03-01T00:00:00Z',
        replyTo: { id: 'prior', senderId: 'peer', type: 'ATTACHMENT', payload },
      });
      expect(resolveRealmChatAttachmentPreviewText(message?.payload)).toBe(label);
      expect(message?.replyTo?.payload).toEqual(message?.payload);
    }
    expect(resolveRealmChatAttachmentPreviewText({ imageId: 'legacy-image' })).toBe('');
    expect(normalizeRealmMessagePayload({ url: 'https://example.com', title: 'Link' })).toEqual({
      url: 'https://example.com', title: 'Link',
    });
    for (const field of [{ displayKind: 'CARD' }, { preview: {} }, { title: '' }, { subtitle: '' }, { targetType: 'ASSET' }]) {
      expect(normalizeRealmMessagePayload({ attachment: { ...reference, ...field } })).toBeNull();
    }
  });

  it('selects chat images and audio previews from the authorized resource and never opens unavailable media', () => {
    const reference = { targetType: 'RESOURCE', targetId: 'resource-1' };
    const image = (purpose: string) => ({
      purpose, families: [{ mimeType: 'image/webp', sources: [
        { url: 'https://media.example/' + purpose, width: 320, height: 180, mimeType: 'image/webp' },
      ] }],
    });
    const delivery = {
      resourceId: 'resource-1', contentVersion: 'a'.repeat(64), publicationGeneration: 1, policyVersion: 'v1',
      expiresAt: null, previewUrl: null, originalUrl: null, video: null, images: [image('card'), image('chat')],
    };
    const picture = normalizeRealmMessagePayload({ attachment: { ...reference, displayKind: 'IMAGE', delivery } });
    expect(resolveRealmChatPayloadMediaUrl(picture, '')).toBe('https://media.example/chat');
    expect(resolveRealmChatMediaUrl({ attachment: { ...reference, targetId: 'other', delivery } }, '')).toBe('');
    const audio = normalizeRealmMessagePayload({ attachment: {
      ...reference, displayKind: 'AUDIO', delivery: { ...delivery, images: [], previewUrl: 'https://media.example/audio' },
    } });
    expect(resolveRealmChatPayloadMediaUrl(audio, '')).toBe('https://media.example/audio');
    const unavailable = { attachment: { ...reference, displayKind: 'IMAGE', unavailable: true } };
    expect(resolveRealmChatAttachmentPreviewText(normalizeRealmMessagePayload(unavailable))).toBe('Attachment unavailable');
    expect(resolveRealmChatMediaUrl({ attachment: { ...unavailable.attachment, delivery } }, '')).toBe('');
    expect(normalizeRealmMessagePayload({ attachment: { ...reference, targetId: 'other', delivery } })).toBeNull();
    expect(normalizeRealmMessagePayload({ attachment: { ...unavailable.attachment, delivery } })).toBeNull();
    expect(resolveRealmChatMediaUrl({ attachment: { ...reference, externalUrl: 'https://cdn.example.com/media.mp4' } }, '')).toBe('https://cdn.example.com/media.mp4');
    const relative = { attachment: { ...reference, externalUrl: '/resources/resource-1' } };
    expect(resolveRealmChatMediaUrl(relative, '')).toBe('');
    expect(resolveRealmChatMediaUrl(relative, 'https://realm.example.com/')).toBe('https://realm.example.com/resources/resource-1');
    expect(resolveRealmChatMediaUrl({ imageId: 'legacy-image' }, 'https://realm.example.com')).toBe('');
    expect(resolveRealmChatMediaUrl({ videoId: 'legacy-video' }, 'https://realm.example.com')).toBe('');
  });

  it('keeps newer confirmed message evidence during conflict handling', () => {
    const newer: RealmMessageViewDto = {
      id: 'msg-1',
      chatId: 'chat-1',
      senderId: 'user-1',
      type: 'TEXT',
      text: 'new state',
      payload: { content: 'new state' },
      isRead: true,
      createdAt: '2026-03-10T10:00:00.000Z',
      clientMessageId: 'cm-1',
    };
    const older = {
      ...newer,
      text: 'stale replay',
      payload: { content: 'stale replay' },
      isRead: false,
      createdAt: '2026-03-10T09:59:00.000Z',
    };

    expect(mergeRealmMessageIntoMessagesResult({
      items: [newer],
      nextBefore: null,
      nextAfter: null,
    }, older).items[0]?.text).toBe('new state');

    expect(applyRealmMessageUpdateToMessagesResult({
      items: [newer],
      nextBefore: null,
      nextAfter: null,
    }, older)?.items[0]?.isRead).toBe(true);

    expect(applyRealmMessageUpdateToChatsResult({
      current: {
        items: [{
          id: 'chat-1',
          createdAt: '2026-03-10T09:58:00.000Z',
          updatedAt: '2026-03-10T10:00:00.000Z',
          otherUser: {
            id: 'user-1',
            createdAt: '2026-03-10T09:58:00.000Z',
            displayName: 'Alex',
            handle: 'alex',
          },
          lastMessage: newer,
          lastMessageAt: newer.createdAt,
          unreadCount: 0,
        }],
        nextCursor: null,
      },
      chatId: 'chat-1',
      message: older,
    }).data?.items[0]?.lastMessage?.text).toBe('new state');
  });

  it('renders the default realm chat timeline UI with avatars and media', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <RealmChatTimeline
          currentUserId="user-1"
          messages={[
            {
              id: 'text-1',
              chatId: 'chat-1',
              senderId: 'user-2',
              type: 'TEXT',
              text: 'Hello',
              payload: { content: 'Hello' },
              createdAt: '2026-03-24T09:00:00.000Z',
              isRead: true,
              deliveryState: 'sent',
              deliveryError: null,
              localPreviewUrl: null,
              localUploadState: null,
            },
            {
              id: 'upload-1',
              chatId: 'chat-1',
              senderId: 'user-1',
              type: 'ATTACHMENT',
              text: null,
              payload: {
                attachment: {
                  targetType: 'RESOURCE',
                  targetId: 'resource-preview-upload-1',
                  displayKind: 'IMAGE',
                  externalUrl: '/preview.png',
                },
              },
              createdAt: '2026-03-24T09:10:00.000Z',
              isRead: true,
              deliveryState: 'pending',
              deliveryError: null,
              localPreviewUrl: '/preview.png',
              localUploadState: 'uploading',
            },
          ]}
          uploadingMediaLabel="Uploading..."
          renderAvatar={({ isMe }) => <span data-testid={isMe ? 'avatar-self' : 'avatar-other'} />}
        />,
      );
      await flush();
    });

    expect(container.textContent).toContain('Hello');
    expect(container.querySelector('[data-testid="avatar-self"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="avatar-other"]')).toBeTruthy();
    expect(container.textContent).toContain('Uploading...');
  });

  it('resolves protected timeline media through the owner adapter without Kit bearer custody', async () => {
    const dispose = vi.fn();
    const resolveMediaSource = vi.fn(async () => ({
      url: 'blob:nimi-runtime-media-1',
      dispose,
    }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <RealmChatTimeline
          currentUserId="user-1"
          messages={[{
            id: 'media-1',
            chatId: 'chat-1',
            senderId: 'user-2',
            type: 'ATTACHMENT',
            text: null,
            payload: {
              attachment: {
                targetType: 'RESOURCE',
                targetId: 'resource-1',
                displayKind: 'IMAGE',
                externalUrl: 'https://realm.example.test/media/resource-1',
              },
            },
            createdAt: '2026-03-24T09:20:00.000Z',
            isRead: true,
            deliveryState: 'sent',
            deliveryError: null,
            localPreviewUrl: null,
            localUploadState: null,
          }]}
          resolveMediaSource={resolveMediaSource}
        />,
      );
      await flush();
    });

    expect(resolveMediaSource).toHaveBeenCalledWith(expect.objectContaining({
      sourceUrl: 'https://realm.example.test/media/resource-1',
      kind: 'image',
    }));
    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:nimi-runtime-media-1');

    await act(async () => {
      root?.unmount();
      await flush();
    });
    root = null;
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('renders stream status UI for streaming and interrupted states', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <div>
          <ChatStreamStatus
            mode="streaming"
            partialText=""
            avatar={<span data-testid="stream-avatar" />}
            actions={<button type="button">Stop</button>}
          />
          <ChatStreamStatus
            mode="interrupted"
            partialText="Partial answer"
            errorMessage="Socket closed"
            interruptedSuffix={<span data-testid="interrupted-flag">[Interrupted]</span>}
          />
        </div>,
      );
      await flush();
    });

    expect(container.querySelector('[data-testid="stream-avatar"]')).toBeTruthy();
    expect(container.textContent).toContain('Stop');
    expect(container.querySelector('[data-testid="interrupted-flag"]')).toBeTruthy();
    expect(container.textContent).toContain('Socket closed');
  });

  it('renders thread header and panel state shells', async () => {
    const onTitleClick = vi.fn();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <div>
          <ChatThreadHeader
            title="Alex"
            onTitleClick={onTitleClick}
            titleAriaLabel="Open profile"
          />
          <ChatPanelState dataTestId="chat-state" activeChatId="chat-1" tone="error">
            Failed to load
          </ChatPanelState>
        </div>,
      );
      await flush();
    });

    const button = container.querySelector('button');
    expect(button?.textContent).toBe('Alex');
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onTitleClick).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="chat-state"]')?.getAttribute('data-active-chat-id')).toBe('chat-1');
    expect(container.textContent).toContain('Failed to load');
  });

  it('renders composer shell and resize handle', async () => {
    const onMouseDown = vi.fn();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <div>
          <ChatComposerResizeHandle ariaLabel="Resize composer" onMouseDown={onMouseDown} />
          <ChatComposerShell height={240}>
            <div data-testid="composer-shell-child">composer</div>
          </ChatComposerShell>
        </div>,
      );
      await flush();
    });

    const separator = container.querySelector('[role="separator"]');
    expect(separator?.getAttribute('aria-label')).toBe('Resize composer');
    separator?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onMouseDown).toHaveBeenCalledTimes(1);
    const shell = container.querySelector('[data-testid="composer-shell-child"]')?.parentElement;
    expect(shell?.getAttribute('style')).toContain('height: 240px');
  });
});

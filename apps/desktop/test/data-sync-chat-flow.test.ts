import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient } from '@tanstack/react-query';
import { applyChatUpdate } from '../src/shell/renderer/features/chat/data/chat-update.js';
import {
  createOfflineNimiError as createOfflineError,
  ReasonCode,
} from '@nimiplatform/sdk/types';
import {
  createDesktopRealmChatService,
  loadChatList,
  loadChatMessages,
  loadMoreChatList,
  loadMoreChatMessages,
  sendChatMessage,
  startChatWithTarget,
} from '../src/shell/renderer/features/chat/data/realm-human-chat-data.js';
import { OfflineCoordinator } from '@nimiplatform/kit/core/offline-coordinator';
import { createDesktopProductionOfflinePort } from '../src/shell/renderer/infra/offline/production-offline-port.js';

function createTestOfflinePort() {
  return createDesktopProductionOfflinePort(
    new OfflineCoordinator(),
    { enableEphemeralStore: true, readScope: () => ({ realmEnvironmentId: 'realm-test', accountId: 'user-1', generation: 0 }) },
  );
}

describe('desktop human chat behavior', () => {
  test('cancelled chat reads stay silent without hiding unrelated failures', async (t) => {
    const offline = createTestOfflinePort();
    t.after(() => offline.dispose());
    const controller = new AbortController();
    const { signal } = controller;
    const errors: unknown[] = [];
    const emit = (action: string, error: unknown) => { errors.push([action, error]); };
    const markRead = t.mock.fn(async () => {});
    const empty = async () => ({ items: [] });
    const chats = loadChatList({ listChats: empty }, emit, 20, offline, signal);
    const messages = loadChatMessages('chat-1', 50, markRead, { listMessages: empty }, emit, offline, signal);
    controller.abort();
    await assert.rejects(chats, (error: unknown) => error === signal.reason);
    await assert.rejects(messages, (error: unknown) => error === signal.reason);
    assert.equal(markRead.mock.callCount(), 0);
    assert.deepEqual(errors, []);

    const failure = new DOMException('Independent transport error', 'AbortError');
    const fail = async () => { throw failure; };
    await assert.rejects(loadChatList({ listChats: fail }, emit, 20, offline, signal), failure);
    await assert.rejects(loadChatMessages('chat-1', 50, markRead, { listMessages: fail }, emit, offline, signal), failure);
    assert.deepEqual(errors, [['load-chats', failure], ['load-messages', failure]]);
  });

  test('recall updates all loaded pages, the list and the account cache before refetch completes', async () => {
    const offline = createTestOfflinePort();
    const owner = { realmEnvironmentId: 'realm-test', accountId: 'user-1', isCurrent: () => true };
    const queries = new QueryClient();
    const keys = ['messages', 'chat-1', owner.realmEnvironmentId, owner.accountId];
    const chats = ['chats', owner.realmEnvironmentId, owner.accountId];
    const replyTo = { id: 'original', senderId: 'owner', type: 'TEXT', text: 'quoted', payload: null };
    const answer = { chatId: 'chat-1', id: 'answer', senderId: 'peer', type: 'TEXT', text: 'answer',
      payload: { content: 'answer' }, replyTo, createdAt: '2026-01-01T00:00:00Z', isRead: true };
    const previous = { ...answer, id: 'previous' };
    const other = { ...answer, id: 'other', replyTo: { ...replyTo, id: 'independent' } };
    const history = { pages: [{ items: [answer], nextBefore: 'previous' }, { items: [previous, other] }], pageParams: [null, 'previous'] };
    const list = { pages: [{ items: [{ id: 'chat-1', lastMessage: answer }] }], pageParams: [null] };
    queries.setQueryData(keys, history);
    queries.setQueryData([...keys.slice(0, -1), 'other-user'], history);
    queries.setQueryData(chats, list);
    await offline.syncChatList(list.pages[0]!.items);
    await offline.syncChatMessages('chat-1', [answer]);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const late = queries.fetchQuery({
      queryKey: keys, queryFn: async ({ signal }) => {
        await loadChatMessages('chat-1', 50, undefined, {
          listMessages: async () => { await pending; return { items: [answer] }; },
        } as never, undefined, offline, signal);
        return history;
      },
    }).catch(() => undefined);
    await applyChatUpdate(queries, offline, owner, { chatId: 'chat-1', messageId: 'original' });
    finish();
    await late;
    await new Promise(resolve => setImmediate(resolve));
    const hidden = { ...replyTo, type: 'RECALL', text: '' };
    const masked = { ...answer, replyTo: hidden };
    assert.deepEqual(queries.getQueryData(keys), { ...history, pages: [
      { items: [masked], nextBefore: 'previous' }, { items: [{ ...previous, replyTo: hidden }, other] },
    ] });
    assert.deepEqual(queries.getQueryData([...keys.slice(0, -1), 'other-user']), history);
    const updatedList = [{ id: 'chat-1', lastMessage: masked }];
    assert.deepEqual(queries.getQueryData(chats), { ...list, pages: [{ items: updatedList }] });
    assert.deepEqual(await offline.getCachedChatList(), updatedList);
    assert.deepEqual(await offline.getCachedMessages('chat-1'), [masked]);
    queries.clear();
    // A reconnect can deliver the recall before the first read hydrates a new query client.
    await offline.syncChatList(list.pages[0]!.items);
    await offline.syncChatMessages('chat-1', [answer]);
    await applyChatUpdate(queries, offline, owner, { chatId: 'chat-1', messageId: 'original' });
    assert.deepEqual(await offline.getCachedChatList(), updatedList);
    assert.deepEqual(await offline.getCachedMessages('chat-1'), [masked]);
    assert.equal(queries.getQueryData(keys), undefined);
    offline.dispose();
  });

  test('attachment-only messages retain their Resource reference without requiring text', async () => {
    const payload = { attachment: { targetType: 'RESOURCE' as const, targetId: 'resource-image' } };
    let captured: Record<string, unknown> | undefined;
    await sendChatMessage('chat-1', '', { type: 'ATTACHMENT', payload, clientMessageId: 'attachment-1' }, {
      sendMessage: async (_chatId: string, body: Record<string, unknown>) => { captured = body; return { id: 'message-1' }; },
    } as never);
    assert.deepEqual(captured, { type: 'ATTACHMENT', payload, clientMessageId: 'attachment-1' });
    await assert.rejects(() => sendChatMessage('chat-1', '', {}, {
      sendMessage: async () => assert.fail('Empty text must not reach Realm'),
    } as never), /Chat message text is required/);
  });

  test('failed send remains explicit retry and does not enter a durable outbox', async () => {
    const offline = createTestOfflinePort();
    await assert.rejects(() => sendChatMessage('chat-1', 'hello', {}, {
      sendMessage: async () => {
        throw createOfflineError({
          source: 'realm',
          reasonCode: ReasonCode.REALM_UNAVAILABLE,
          message: 'realm offline',
          actionHint: 'retry',
        });
      },
    } as never, undefined, offline), { reasonCode: ReasonCode.REALM_UNAVAILABLE });
    assert.deepEqual(await offline.getChatOutboxEntries('chat-1'), []);
  });

  test('attachment messages without a payload fail before dispatch', async () => {
    await assert.rejects(() => sendChatMessage('chat-1', '', { type: 'ATTACHMENT' }, {
      sendMessage: async () => assert.fail('Missing attachment must not reach Realm'),
    } as never), /Chat message payload is required/);
  });

  test('sendChatMessage writes canonical TEXT payload', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const offline = createTestOfflinePort();
    await sendChatMessage('chat-1', 'hello world', {}, {
      sendMessage: async (_chatId: string, body: Record<string, unknown>) => {
        capturedBody = body;
        return {
          id: 'server:1',
          chatId: 'chat-1',
          clientMessageId: String(body.clientMessageId || ''),
          senderId: 'user-1',
          createdAt: new Date().toISOString(),
          isRead: true,
          text: String(body.text || ''),
          type: 'TEXT',
          payload: body.payload as Record<string, unknown>,
        };
      },
    } as never, undefined, offline);

    assert.ok(capturedBody);
    assert.deepEqual((capturedBody as Record<string, unknown>).payload, { content: 'hello world' });
    assert.equal((capturedBody as Record<string, unknown>).text, 'hello world');
  });

  test('startChatWithTarget writes canonical TEXT payload for initial message', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    await startChatWithTarget('user-2', 'hi there', {
      startChat: async (body: Record<string, unknown>) => {
        capturedBody = body;
        return { chatId: 'chat-1', created: false, initialMessage: null };
      },
      getChatById: async (chatId: string) => ({ id: chatId, otherUser: { id: 'user-2' } }),
    } as never);

    assert.ok(capturedBody);
    assert.equal((capturedBody as Record<string, unknown>).type, 'TEXT');
    assert.equal((capturedBody as Record<string, unknown>).text, 'hi there');
    assert.ok((capturedBody as Record<string, unknown>).clientMessageId);
    assert.deepEqual((capturedBody as Record<string, unknown>).payload, { content: 'hi there' });
  });
});

describe('desktop human chat filtering', () => {
  test('loadChatList fails closed for missing, malformed, or source chat rows', async () => {
    const offline = createTestOfflinePort();
    const result = await loadChatList({
      listChats: async () => ({
        items: [
          { id: 'human-1', otherUser: { id: 'user-1', isSource: false } },
          { id: 'missing-other-user' },
          { id: 'malformed-other-user', otherUser: 'user-2' },
          {
            id: 'source-ref-chat',
            sourceRef: {
              kind: 'personaCharacter',
              id: 'persona-1',
              worldId: 'oasis',
              ownerAccountId: 'account-1',
              sourceHash: 'a'.repeat(64),
            },
            otherUser: { id: 'persona-1' },
          },
          {
            id: 'runtime-source-chat',
            runtimeSourceRef: 'runtime-source:personaCharacter:oasis:persona-2',
            otherUser: { id: 'persona-2' },
          },
          { id: 'human-2', otherUser: { id: 'user-3' } },
        ],
      }),
    } as never, undefined, 20, offline);

    assert.deepEqual(
      (result.items as Array<{ id: string }>).map((item) => item.id),
      ['human-1', 'human-2'],
    );
  });
});

describe('desktop human chat pagination', () => {
  test('protected chat pages keep their opaque cursor, direct resource and unavailable quoted attachment', async () => {
    const timestamp = { seconds: '1', nanos: 0 };
    const attachment = { targetType: 'resource', targetId: 'r', displayKind: 'audio', delivery: null,
      externalUrl: 'https://media.example/voice', unavailable: false, width: 0, height: 0, duration: 2 };
    const service = createDesktopRealmChatService({
      appProduct: () => ({ realm: { chat: { async list(input: { cursor?: string; limit: number }) {
        if (input.cursor) {
          assert.deepEqual(input, { limit: 20, cursor: 'opaque:chat:2' });
          return { items: [], nextCursor: null };
        }
        return { items: [{
          chatId: 'chat', createdAt: timestamp, updatedAt: timestamp, unreadCount: 0,
          otherUser: { id: 'peer', handle: 'peer', displayName: 'Peer', createdAt: timestamp, presenceStatus: 'ONLINE' },
          lastMessage: {
            id: 'm', chatId: 'chat', senderId: 'peer', messageType: 'attachment', createdAt: timestamp,
            payload: { type: 'attachment', attachment },
            replyTo: { id: 'quoted', senderId: 'self', messageType: 'attachment', payload: {
              type: 'attachment', attachment: { ...attachment, targetId: 'old', unavailable: true, externalUrl: null },
            } },
          },
        }], nextCursor: 'opaque:chat:2' };
      } } } }),
    } as never);
    const first = await loadChatList(service, undefined, 20, createTestOfflinePort());
    assert.equal(first.items[0]?.otherUser.presenceStatus, 'ONLINE');
    assert.equal(first.items[0]?.otherUser.isOnline, undefined);
    const message = first.items[0]?.lastMessage;
    const expected = { targetType: 'RESOURCE', targetId: 'r', displayKind: 'AUDIO',
      delivery: null, externalUrl: attachment.externalUrl, unavailable: false, duration: 2 };
    assert.deepEqual(message?.payload, { attachment: expected });
    assert.deepEqual(message?.replyTo?.payload, { attachment: { ...expected, targetId: 'old', externalUrl: null, unavailable: true } });
    assert.ok('nextCursor' in first && first.nextCursor);
    const last = await loadMoreChatList(service, undefined, first.nextCursor);
    assert.deepEqual(last, { items: [], nextCursor: null });
  });

  test('loadMoreChatMessages defaults to page size 20', async () => {
    let capturedLimit: number | undefined;
    await loadMoreChatMessages('chat-1', 'cursor-1', undefined, {
      listMessages: async (_chatId: string, limit: number) => {
        capturedLimit = limit;
        return { items: [], hasMore: false };
      },
    } as never);

    assert.equal(capturedLimit, 20);
  });

  test('loadMoreChatMessages allows override and caps at 100', async () => {
    const capturedLimits: number[] = [];
    const service = {
      listMessages: async (_chatId: string, limit: number) => {
        capturedLimits.push(limit);
        return { items: [], hasMore: false };
      },
    };

    await loadMoreChatMessages('chat-1', 'cursor-1', 35, service as never);
    await loadMoreChatMessages('chat-1', 'cursor-2', 250, service as never);
    await loadMoreChatMessages('chat-1', 'cursor-3', 0, service as never);

    assert.deepEqual(capturedLimits, [35, 100, 20]);
  });
});

describe('desktop human chat shared Kit identity ownership', () => {
});

describe('desktop human chat defaults', () => {
});

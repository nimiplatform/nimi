import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { QueryClient } from '@tanstack/react-query';
import type { RealmChatViewDto, RealmMessageViewDto } from '@nimiplatform/kit/features/chat/realm';
import { OfflineCoordinator } from '@nimiplatform/kit/core/offline-coordinator';
import { AccountReasonCode } from '@nimiplatform/kit/core/sdk-contract';
import { createDesktopProductionOfflinePort } from '../src/shell/renderer/infra/offline/production-offline-port.js';
import { deletedOfflineAccount } from '../src/shell/renderer/infra/offline/account-cleanup.js';
import { offlineDatabaseName } from '../src/shell/renderer/infra/offline/database.js';
import { createOfflineNimiError, ReasonCode } from '@nimiplatform/sdk/types';
import { createRealmHumanChatData, loadChatList, loadChatMessages } from '../src/shell/renderer/features/chat/data/realm-human-chat-data.js';
import { applyChatUpdate } from '../src/shell/renderer/features/chat/data/chat-update.js';
import { createHumanChatNoticeSync } from '../src/shell/renderer/features/realtime/human-chat-notice-sync.js';
import { createHumanChatNoticeTracker } from '../src/shell/renderer/features/realtime/human-chat-notices.js';
import { loadUserProfileById } from '../src/shell/renderer/features/social/data/profile-data.js';
import type { RealmSocialOfflinePort } from '../src/shell/renderer/features/social/data/social-offline-port.js';
import type { OfflineAccessScope } from '../src/shell/renderer/infra/offline/types.js';
import type { AppStoreState } from '../src/shell/renderer/app-shell/providers/store-types.js';

Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
const alice = { realmEnvironmentId: 'realm-a', accountId: 'alice', generation: 0 };
const bob = { ...alice, accountId: 'bob', generation: 1 };
const create = (readScope: () => OfflineAccessScope | null) => createDesktopProductionOfflinePort(new OfflineCoordinator(), { readScope });

test('a notice detail protects an in-flight page even when neither cached view contains the target', async t => {
  const owner = { ...alice, accountId: 'notice-detail' };
  const offline = create(() => owner);
  const queries = new QueryClient();
  const chatId = 'A';
  const createdAt = '2026-01-01T00:00:00.000Z';
  const original = { id: 'M', chatId, senderId: 'peer', createdAt, isRead: true,
    type: 'TEXT', text: 'withdrawn', payload: { content: 'withdrawn' } } as const;
  const quote = { id: original.id, senderId: original.senderId, type: original.type, text: original.text, payload: null };
  const reply = { ...original, id: 'R', text: 'answer', payload: { content: 'answer' }, replyTo: quote };
  const older = { ...original, id: 'O', text: 'older', payload: { content: 'older' } };
  await offline.syncChatList([{ id: 'B' }]);
  await offline.syncChatMessages(chatId, [older]);
  let finish!: (page: { items: RealmMessageViewDto[] }) => void;
  const response = new Promise<{ items: RealmMessageViewDto[] }>(resolve => { finish = resolve; });
  const data = createRealmHumanChatData({
    offline, socialData: { callApi: (run: (realm: object) => unknown) => run({ humanChats: {
      listMessages: () => response,
      getChatById: async () => ({
        id: chatId, createdAt, updatedAt: createdAt, lastMessageAt: createdAt, unreadCount: 0,
        otherUser: { id: 'peer', displayName: 'Peer', handle: 'peer', createdAt },
        lastMessage: { ...reply, replyTo: { ...quote, type: 'RECALL', text: '' } },
      }),
    } }) },
  } as never, queries);
  const notices = createHumanChatNoticeSync({
    queryClient: queries, chatKey: ['chats', owner.realmEnvironmentId, owner.accountId],
    tracker: createHumanChatNoticeTracker(), loadChat: data.loadChatById, isCurrent: () => true, notify: async () => {},
  });
  t.after(() => { notices.dispose(); queries.clear(); offline.dispose(); });
  const pending = queries.fetchInfiniteQuery({
    queryKey: ['messages', chatId, owner.realmEnvironmentId, owner.accountId],
    initialPageParam: null, getNextPageParam: () => undefined,
    queryFn: ({ signal }) => data.loadChatMessages(chatId, 50, undefined, signal),
  });
  await notices.onInboxRefreshed({ kind: 'chat', chatId });
  finish({ items: [reply, original, older] });
  const page = await pending;
  offline.dispose();
  const reopened = create(() => owner);
  t.after(() => reopened.dispose());
  const saved = await reopened.getCachedMessages<RealmMessageViewDto>(chatId);
  for (const items of [page.pages[0]!.items, saved]) {
    const byId = new Map(items.map(row => [row.id, row]));
    assert.equal(byId.get('M')?.type, 'RECALL');
    assert.equal(byId.get('R')?.replyTo?.type, 'RECALL');
    assert.equal(byId.get('R')?.text, 'answer');
    assert.equal(byId.get('O')?.text, 'older');
    assert.doesNotMatch(JSON.stringify(items), /withdrawn/);
  }
  assert.deepEqual(await reopened.getCachedChatList(), [{ id: 'B' }]);
});

for (const source of ['last', 'quote', 'timeline', 'older conversations', 'older messages', 'detail']) {
  test(`a recall learned from ${source} covers both loaded views and a cold offline restart`, async t => {
    const owner = { ...alice, accountId: 'reader-' + source };
    const offline = create(() => owner);
    const queries = new QueryClient();
    t.after(() => { queries.clear(); offline.dispose(); });
    const chatId = 'A';
    const createdAt = '2026-01-01T00:00:00.000Z';
    const otherUser = { id: 'peer', displayName: 'Peer', handle: 'peer', createdAt };
    const original = { chatId, id: 'original', senderId: 'peer', type: 'ATTACHMENT', text: 'private caption',
      payload: { attachment: { targetType: 'RESOURCE', targetId: 'image', externalUrl: 'https://image.test/private' } },
      createdAt, isRead: true } as const;
    const quote = { id: original.id, senderId: original.senderId, type: original.type, text: original.text, payload: original.payload };
    const answer = { ...original, id: 'answer', type: 'TEXT', text: 'my reply', payload: { content: 'my reply' }, replyTo: quote } as const;
    const unrelated = { ...original, id: 'same-caption' };
    const hidden = { ...original, type: 'RECALL', text: null, payload: null } as const;
    const safeAnswer = { ...answer, replyTo: { ...quote, type: 'RECALL', text: '', payload: null } };
    const last = source === 'last';
    const row = { id: chatId, otherUser, createdAt, updatedAt: createdAt, lastMessageAt: createdAt,
      unreadCount: 0, lastMessage: last ? original : answer };
    const sibling = { ...row, id: 'B', lastMessage: { ...answer, chatId: 'B' } };
    const history = { pages: [{ items: [answer], nextBefore: 'older' }, { items: [original, unrelated] }], pageParams: [null, 'older'] };
    const messages = ['messages', chatId, owner.realmEnvironmentId, owner.accountId];
    const chats = ['chats', owner.realmEnvironmentId, owner.accountId];
    const detail = ['human-chat-detail', chatId, owner.realmEnvironmentId, owner.accountId];
    queries.setQueryData(messages, history);
    queries.setQueryData([...messages.slice(0, -1), 'someone-else'], history);
    queries.setQueryData(chats, { pages: [{ items: [sibling] }, { items: [row] }], pageParams: [null, 'older'] });
    queries.setQueryData(detail, row);
    await offline.syncChatList([row, sibling]);
    await offline.syncChatMessages(chatId, [answer, original, unrelated]);
    const stamp = { seconds: '1767225600', nanos: 0 };
    const wire = { chatId, senderId: 'peer', isRead: true, createdAt: stamp, editedAt: null, clientMessageId: null };
    const removed = { id: original.id, senderId: 'peer', messageType: 'recall', text: null, payload: null };
    const item = { chatId, otherUser: { ...otherUser, createdAt: stamp }, createdAt: stamp, updatedAt: stamp,
      lastMessageAt: stamp, unreadCount: 0, lastMessage: last ? { ...wire, ...removed, replyTo: null }
        : { ...wire, id: answer.id, messageType: 'text', text: answer.text, payload: { type: 'text', content: answer.text }, replyTo: removed } };
    const sdk = {
      offline,
      appProduct: () => ({ realm: { chat: { list: async () => ({ items: [item] }) } } }),
      socialData: { callApi: (run: (realm: object) => unknown) => run({ humanChats: {
        getChatById: async () => ({ ...row, lastMessage: safeAnswer }),
        listMessages: async () => ({ items: source === 'timeline' ? [answer, hidden, unrelated] : [hidden] }),
      } }) },
    };
    const data = createRealmHumanChatData(sdk as never, queries);
    if (source === 'timeline') await data.loadChatMessages(chatId, 50);
    else if (source === 'detail') await data.loadChatById(chatId);
    else if (source === 'older messages') await data.loadMoreChatMessages(chatId, 'older');
    else if (source === 'older conversations') await data.loadMoreChatList('older');
    else await data.loadChatList();
    offline.dispose();
    const reopened = create(() => owner);
    t.after(() => reopened.dispose());
    const fail = async () => { throw createOfflineNimiError({
      source: 'realm', reasonCode: ReasonCode.REALM_UNAVAILABLE, message: 'offline', actionHint: 'retry',
    }); };
    const cold = (await loadChatMessages(chatId, 50, undefined, { listMessages: fail }, undefined, reopened)).items;
    const list = (await loadChatList({ listChats: fail }, undefined, 20, reopened)).items;
    const check = (items: readonly RealmMessageViewDto[]) => {
      const byId = new Map(items.map(item => [item.id, item]));
      assert.equal(byId.get(original.id)?.type, 'RECALL');
      assert.equal(byId.get(original.id)?.payload, null);
      assert.equal(byId.get(original.id)?.text, null);
      assert.equal(byId.get(answer.id)?.text, 'my reply');
      assert.deepEqual(byId.get(answer.id)?.replyTo, safeAnswer.replyTo);
      assert.equal(byId.get(unrelated.id)?.text, unrelated.text);
      assert.equal(byId.get(unrelated.id)?.type, unrelated.type);
    };
    check(cold);
    assert.equal(JSON.stringify(list.find(chat => chat.id === chatId)?.lastMessage).includes('private'), false);
    if (source.startsWith('older')) assert.deepEqual(list.find(chat => chat.id === 'B'), sibling);
    check(queries.getQueryData<{ pages: { items: RealmMessageViewDto[] }[] }>(messages)!.pages.flatMap(page => page.items));
    assert.deepEqual(queries.getQueryData([...messages.slice(0, -1), 'someone-else']), history);
    const loaded = queries.getQueryData<{ pages: { items: RealmChatViewDto[] }[] }>(chats)!;
    assert.deepEqual(loaded.pages[0]?.items[0], sibling);
    assert.equal(loaded.pages[1]?.items[0]?.lastMessage?.type, last ? 'RECALL' : 'TEXT');
    if (!last) assert.deepEqual(loaded.pages[1]?.items[0]?.lastMessage?.replyTo, safeAnswer.replyTo);
    assert.equal(JSON.stringify(queries.getQueryData(detail)).includes('private'), false);
  });
}

test('the attachment upgrade invalidates only old chat views, preserving pending sends and drafts across restart', async () => {
  const owner = { ...alice, accountId: 'upgrading' };
  const pending = { clientMessageId: 'send-1', chatId: 'room', body: { type: 'TEXT', text: 'Still here' },
    enqueuedAt: 1, attempts: 0, status: 'pending' };
  const upload = { ...pending, clientMessageId: 'send-2', enqueuedAt: 2, body: { type: 'ATTACHMENT', uploadNeeded: true },
    transferredFile: { requestId: 'send-2', resourceId: 'r', resourceType: 'IMAGE',
      hashSha256: 'a'.repeat(64), sizeBytes: 5, contentType: 'image/png' } };
  const draft = { peerAccountId: 'peer', text: 'Draft', attachmentNames: ['voice.wav'] };
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(offlineDatabaseName(owner), 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const message = { id: 'old', chatId: 'room', createdAt: '2026-01-01',
        payload: { attachment: { targetType: 'RESOURCE', targetId: 'r', displayKind: 'CARD' } } };
      const list = db.createObjectStore('chat-list', { keyPath: 'id' });
      list.createIndex('lastMessageAt', 'lastMessageAt');
      list.put({ id: 'room', lastMessage: message });
      const messages = db.createObjectStore('chat-messages', { keyPath: 'id' });
      messages.createIndex('chatId_createdAt', ['chatId', 'createdAt']);
      messages.put(message);
      const metadata = db.createObjectStore('profile-metadata', { keyPath: 'cacheKey' });
      metadata.put({ cacheKey: 'cache-state:chat-list', payload: { available: true } });
      metadata.put({ cacheKey: 'cache-state:messages:room', payload: { available: true } });
      metadata.put({ cacheKey: 'user:peer', payload: { id: 'peer' } });
      const outbox = db.createObjectStore('chat-outbox', { keyPath: 'clientMessageId' });
      outbox.createIndex('chatId_enqueuedAt', ['chatId', 'enqueuedAt']);
      outbox.put(pending);
      outbox.put(upload);
      db.createObjectStore('human-drafts', { keyPath: 'peerAccountId' }).put(draft);
    };
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  });
  const upgraded = create(() => owner);
  await assert.rejects(() => upgraded.getCachedChatList(), /OFFLINE_CHAT_CACHE_UNAVAILABLE/);
  await assert.rejects(() => upgraded.getCachedMessages('room'), /OFFLINE_MESSAGE_CACHE_UNAVAILABLE/);
  assert.deepEqual(await upgraded.getCachedProfileMetadata('user:peer'), { id: 'peer' });
  await upgraded.syncChatList([{ id: 'room' }]);
  await upgraded.syncChatMessages('room', [{ id: 'new', createdAt: '2026-01-02' }]);
  upgraded.dispose();
  const reopened = create(() => owner);
  assert.deepEqual(await reopened.getChatOutboxEntries('room'), [
    pending, { ...upload, transferredFile: { ...upload.transferredFile, deliveryAccess: 'SIGNED' } },
  ]);
  assert.deepEqual(await reopened.loadHumanDraft('peer'), draft);
  assert.deepEqual(await reopened.getCachedChatList(), [{ id: 'room' }]);
  assert.deepEqual((await reopened.getCachedMessages('room')).map(message => message.id), ['new']);
  reopened.dispose();
});

test('overlapping local and realtime recalls both survive reopening the account cache', async () => {
  const owner = { ...alice, accountId: 'recalling', isCurrent: () => true };
  const offline = create(() => owner);
  const queries = new QueryClient();
  const chatId = 'room';
  const messages = ['first', 'second'].map(id => ({
    chatId, id, senderId: owner.accountId, type: 'TEXT', text: id, payload: { content: id },
    createdAt: '2026-01-01T00:00:00Z', isRead: true,
  }));
  const replyTo = { id: 'first', senderId: owner.accountId, type: 'TEXT', text: 'first', payload: { content: 'first' } };
  const answer = { ...messages[1], id: 'answer', replyTo };
  const otherChat = { id: 'other', lastMessage: { ...answer, chatId: 'other' } };
  await offline.syncChatList([{ id: chatId, lastMessage: answer }, otherChat]);
  await offline.syncChatMessages(chatId, messages);
  await Promise.all(messages.map(({ id }) => applyChatUpdate(queries, offline, owner, { chatId, messageId: id })));
  offline.dispose();
  const reopened = create(() => owner);
  const saved = await reopened.getCachedMessages(chatId);
  assert.deepEqual(saved, messages.map(message => ({ ...message, type: 'RECALL', text: null, payload: null })));
  assert.deepEqual(await reopened.getCachedChatList(), [otherChat, { id: chatId, lastMessage: {
    ...answer, replyTo: { ...replyTo, type: 'RECALL', text: '', payload: null },
  } }]);
  reopened.dispose();
});

test('a snapshot replaces the covered messages and quotes before a failed refetch and survives restart', async t => {
  const owner = { ...alice, accountId: 'snapshot', isCurrent: () => true };
  const offline = create(() => owner);
  const queries = new QueryClient();
  t.after(() => { queries.clear(); offline.dispose(); });
  const chatId = 'room';
  const messages = ['messages', chatId, owner.realmEnvironmentId, owner.accountId];
  const chats = ['chats', owner.realmEnvironmentId, owner.accountId];
  const original = { chatId, id: 'original', senderId: 'peer', type: 'TEXT', text: 'quoted',
    payload: { content: 'quoted' }, createdAt: '2026-01-01T00:00:00.000Z', isRead: true } as const;
  const quote = { id: 'original', senderId: 'peer', type: 'TEXT', text: 'quoted', payload: original.payload };
  const answer = { ...original, id: 'answer', text: 'kept', payload: { content: 'kept' }, replyTo: quote };
  const older = { ...answer, id: 'older' };
  const unrelated = { ...answer, id: 'unrelated', replyTo: { ...quote, id: 'different' } };
  const history = { pages: [{ items: [answer, original], nextBefore: 'before', offlineOutbox: ['draft'] },
    { items: [older, unrelated], nextBefore: 'more' }], pageParams: [null, 'before'] };
  const createdAt = original.createdAt;
  const chat = { id: chatId, createdAt, updatedAt: createdAt, lastMessageAt: createdAt, unreadCount: 2,
    lastMessage: answer, otherUser: { id: 'peer', displayName: 'Peer', handle: 'peer', createdAt } };
  const rows: RealmChatViewDto[] = [chat,
    { ...chat, id: 'sibling', lastMessage: { ...answer, chatId: 'sibling' }, otherUser: { ...chat.otherUser, id: 'peer-2' } }];
  const list = { pages: [{ items: rows }], pageParams: [null] };
  queries.setQueryData(messages, history);
  queries.setQueryData([...messages.slice(0, -1), 'bob'], history);
  queries.setQueryData(chats, list);
  await offline.syncChatList(rows);
  await offline.syncChatMessages(chatId, [answer, original, older, unrelated]);
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const staleReads: AbortSignal[] = [];
  const late = [queries.fetchQuery({ queryKey: messages, queryFn: async ({ signal }) => {
    staleReads.push(signal);
    await loadChatMessages(chatId, 50, undefined, { listMessages: async () => {
      await pending;
      return { items: [answer, original] };
    } }, undefined, offline, signal);
    return history;
  } }), queries.fetchQuery({ queryKey: chats, queryFn: async ({ signal }) => {
    staleReads.push(signal);
    await loadChatList({ listChats: async () => { await pending; return { items: rows }; } }, undefined, 20, offline, signal);
    return list;
  } })];
  const cancelled = Promise.allSettled(late);
  const stamp = { seconds: '1767225600', nanos: 0 };
  const wire = { chatId, senderId: 'peer', isRead: true, createdAt: stamp, editedAt: null, clientMessageId: null };
  await applyChatUpdate(queries, offline, owner, {
    chatId, messages: [
      { ...wire, id: 'answer', messageType: 'text', text: 'edited', payload: { type: 'text', content: 'edited' },
        replyTo: { id: 'original', senderId: 'peer', messageType: 'recall', text: null, payload: null } },
      { ...wire, id: 'original', messageType: 'recall', text: null, payload: null, replyTo: null },
    ], unreadCount: 3,
  });
  finish();
  await cancelled;
  assert.deepEqual(staleReads.map(signal => signal.aborted), [true, true]);
  await new Promise(resolve => setImmediate(resolve));
  const updated = queries.getQueryData<typeof history>(messages)!;
  assert.deepEqual(updated.pageParams, history.pageParams);
  assert.deepEqual(updated.pages[0]?.offlineOutbox, ['draft']);
  assert.equal(updated.pages[1]?.nextBefore, 'more');
  assert.deepEqual(queries.getQueryData([...messages.slice(0, -1), 'bob']), history);
  const byId = (items: readonly RealmMessageViewDto[]) => Object.fromEntries(items.map(row => [row.id, row]));
  const saved = byId(updated.pages.flatMap(page => page.items));
  assert.ok(saved.answer && saved.original && saved.older);
  assert.equal(saved.answer.text, 'edited');
  assert.equal(saved.original.type, 'RECALL');
  assert.equal(saved.original.text, null);
  assert.equal(saved.original.payload, null);
  assert.equal(saved.older.text, 'kept');
  assert.deepEqual(saved.unrelated, unrelated);
  for (const item of [saved.older, saved.answer]) assert.deepEqual(item.replyTo, { ...quote, type: 'RECALL', text: '', payload: null });
  const currentRows = queries.getQueryData<typeof list>(chats)!.pages[0]!.items;
  assert.deepEqual(currentRows[1], rows[1]);
  assert.deepEqual(currentRows[0]?.lastMessage, saved.answer);
  assert.equal(currentRows[0]?.unreadCount, 3);
  offline.dispose();
  const reopened = create(() => owner);
  t.after(() => reopened.dispose());
  const fail = async () => { throw createOfflineNimiError({
    source: 'realm', reasonCode: ReasonCode.REALM_UNAVAILABLE, message: 'offline', actionHint: 'retry',
  }); };
  const page = await loadChatMessages(chatId, 50, undefined, { listMessages: fail }, undefined, reopened);
  assert.deepEqual(byId(page.items), saved);
  assert.deepEqual((await loadChatList({ listChats: fail }, undefined, 20, reopened)).items, currentRows);
  await applyChatUpdate(queries, reopened, owner, { chatId, messages: [], unreadCount: 0 });
  assert.deepEqual(await reopened.getCachedMessages(chatId), []);
  assert.equal((await reopened.getCachedChatList())[0]?.lastMessage, null);
  assert.deepEqual((await reopened.getCachedChatList())[1], rows[1]);
});

test('a local recall survives an older snapshot and a late list and message read, including after restart', async t => {
  const owner = { ...alice, accountId: 'local-first', isCurrent: () => true };
  const offline = create(() => owner);
  const queries = new QueryClient();
  t.after(() => { queries.clear(); offline.dispose(); });
  const chatId = 'room';
  const key = ['messages', chatId, owner.realmEnvironmentId, owner.accountId];
  const listKey = ['chats', owner.realmEnvironmentId, owner.accountId];
  const createdAt = '2026-01-01T00:00:00.000Z';
  const original = { id: 'original', chatId, senderId: owner.accountId, createdAt, isRead: true,
    type: 'TEXT', text: 'old', payload: { content: 'old' } } as const;
  const quote = { id: original.id, senderId: original.senderId, type: 'TEXT', text: 'old', payload: original.payload };
  const reply = { ...original, id: 'answer', senderId: 'peer', text: 'answer', payload: { content: 'answer' }, replyTo: quote };
  const older = { ...reply, id: 'older' };
  const other = { ...reply, id: 'other', replyTo: { ...quote, id: 'same-text' } };
  const row = { id: chatId, createdAt, updatedAt: createdAt, lastMessageAt: createdAt, unreadCount: 1, lastMessage: reply,
    otherUser: { id: 'peer', displayName: 'Peer', handle: 'peer', createdAt } };
  const history = { pages: [{ items: [reply], nextBefore: 'first' }, { items: [older, original, other], nextBefore: 'second' }],
    pageParams: [null, 'first'] };
  queries.setQueryData(key, history);
  queries.setQueryData(listKey, { pages: [{ items: [row] }], pageParams: [null] });
  await offline.syncChatList([row]);
  await offline.syncChatMessages(chatId, [reply, older, original, other]);
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  const lateList = loadChatList({ listChats: async () => { await delayed; return { items: [row] }; } }, undefined, 20, offline);
  const lateMessages = loadChatMessages(chatId, 50, undefined, { listMessages: async () => {
    await delayed;
    return { items: [reply, original, older, other] };
  } }, undefined, offline);
  await applyChatUpdate(queries, offline, owner, { chatId, messageId: original.id });
  const stamp = { seconds: '1767225600', nanos: 0 };
  const old = { id: original.id, senderId: owner.accountId, messageType: 'text', text: 'old',
    payload: { type: 'text', content: 'old' } } as const;
  const wire = { chatId, createdAt: stamp, editedAt: null, isRead: true, clientMessageId: null };
  const snapshot = { chatId, unreadCount: 1, messages: [
    { ...wire, id: 'answer', senderId: 'peer', messageType: 'text', text: 'answer',
      payload: { type: 'text', content: 'answer' }, replyTo: old },
    { ...wire, ...old, replyTo: null },
  ] } as const;
  await applyChatUpdate(queries, offline, owner, snapshot);
  const checkMessages = (items: readonly RealmMessageViewDto[]) => {
    const byId = new Map(items.map(item => [item.id, item]));
    assert.equal(byId.get(original.id)?.type, 'RECALL');
    assert.equal(byId.get(original.id)?.text, null);
    assert.equal(byId.get(original.id)?.payload, null);
    for (const id of ['answer', 'older']) {
      assert.equal(byId.get(id)?.text, 'answer');
      assert.deepEqual(byId.get(id)?.replyTo, { ...quote, type: 'RECALL', text: '', payload: null });
    }
    assert.deepEqual(byId.get(other.id), other);
  };
  const updated = queries.getQueryData<typeof history>(key)!;
  checkMessages(updated.pages.flatMap(page => page.items));
  assert.deepEqual(updated.pageParams, history.pageParams);
  assert.equal(updated.pages[1]?.nextBefore, 'second');
  assert.equal(queries.getQueryData<{ pages: { items: RealmChatViewDto[] }[] }>(listKey)?.pages[0]?.items[0]?.lastMessage?.replyTo?.type, 'RECALL');
  checkMessages(await offline.getCachedMessages<RealmMessageViewDto>(chatId));
  assert.equal((await offline.getCachedChatList<RealmChatViewDto>())[0]?.lastMessage?.replyTo?.type, 'RECALL');
  finish();
  checkMessages((await lateMessages).items);
  assert.equal((await lateList).items[0]?.lastMessage?.replyTo?.type, 'RECALL');
  offline.dispose();
  const reopened = create(() => owner);
  t.after(() => reopened.dispose());
  checkMessages(await reopened.getCachedMessages<RealmMessageViewDto>(chatId));
  assert.equal((await reopened.getCachedChatList<RealmChatViewDto>())[0]?.lastMessage?.replyTo?.type, 'RECALL');
  queries.clear();
  await applyChatUpdate(queries, reopened, owner, snapshot);
  const cold = queries.getQueryData<{ pages: { items: RealmMessageViewDto[] }[] }>(key)!;
  assert.equal(cold.pages[0]?.items[0]?.replyTo?.type, 'RECALL');
  assert.equal(cold.pages[0]?.items[1]?.type, 'RECALL');
});

test('an off-window recalled quote alone protects an older snapshot across all pages and the list', async t => {
  const owner = { ...alice, accountId: 'quote-only', isCurrent: () => true };
  const offline = create(() => owner);
  const queries = new QueryClient();
  t.after(() => { queries.clear(); offline.dispose(); });
  const chatId = 'room';
  const key = ['messages', chatId, owner.realmEnvironmentId, owner.accountId];
  const listKey = ['chats', owner.realmEnvironmentId, owner.accountId];
  const earlier = { id: 'earlier', chatId, senderId: 'peer', createdAt: '2026-01-01T00:00:00.000Z',
    type: 'TEXT', text: 'answer', payload: { content: 'answer' }, isRead: true,
    replyTo: { id: 'hidden', senderId: 'peer', type: 'RECALL', text: '', payload: null } };
  queries.setQueryData(key, { pages: [{ items: [] }, { items: [earlier] }], pageParams: [null, 'older'] });
  queries.setQueryData(listKey, { pages: [{ items: [{ id: chatId }] }], pageParams: [null] });
  await offline.syncChatList([{ id: chatId }]);
  await offline.syncChatMessages(chatId, []);
  const old = { id: 'hidden', senderId: 'peer', messageType: 'text', text: 'old',
    payload: { type: 'text', content: 'old' } } as const;
  const wire = { chatId, createdAt: { seconds: '1767225600', nanos: 0 }, editedAt: null, isRead: true, clientMessageId: null };
  await applyChatUpdate(queries, offline, owner, { chatId, unreadCount: 1, messages: [
    { ...wire, ...old, replyTo: null },
    { ...wire, ...old, id: 'later', replyTo: old },
  ] });
  const first = queries.getQueryData<{ pages: { items: RealmMessageViewDto[] }[] }>(key)!.pages[0]!.items;
  assert.equal(first[0]?.type, 'RECALL');
  assert.equal(first[1]?.text, 'old');
  assert.deepEqual(first[1]?.replyTo, earlier.replyTo);
  assert.equal(queries.getQueryData<{ pages: { items: RealmChatViewDto[] }[] }>(listKey)?.pages[0]?.items[0]?.lastMessage?.type, 'RECALL');
  assert.equal((await offline.getCachedChatList<RealmChatViewDto>())[0]?.lastMessage?.type, 'RECALL');
  assert.deepEqual((await offline.getCachedMessages<RealmMessageViewDto>(chatId)).find(row => row.id === 'later')?.replyTo, earlier.replyTo);
});

test('a rolled-back recall keeps the old text out of offline reads until refreshed', async t => {
  const owner = { ...alice, accountId: 'failed-recall' };
  const offline = create(() => owner);
  const message = { id: 'original', chatId: 'room', type: 'TEXT', text: 'private',
    payload: { content: 'private' }, createdAt: '2026-01-01T00:00:00Z' };
  await offline.syncChatList([{ id: 'room', lastMessage: message }]);
  await offline.syncChatMessages('room', [message]);
  const concurrent = create(() => owner);
  await concurrent.getCachedMessages('room');
  let concurrentReads: Promise<PromiseSettledResult<object[]>[]> | undefined;
  const put = IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown) {
    const request = put.call(this, value);
    this.transaction.abort();
    concurrentReads = Promise.allSettled([concurrent.getCachedChatList(), concurrent.getCachedMessages('room')]);
    return request;
  }, { times: 1 });
  await assert.rejects(offline.applyChatUpdate({ chatId: 'room', recalled: new Set(['original']) }));
  assert.deepEqual((await concurrentReads)?.map(result => result.status), ['rejected', 'rejected']);
  concurrent.dispose();
  offline.dispose();
  const reopened = create(() => owner);
  await assert.rejects(reopened.getCachedChatList(), /OFFLINE_CHAT_CACHE_UNAVAILABLE/);
  await assert.rejects(reopened.getCachedMessages('room'), /OFFLINE_MESSAGE_CACHE_UNAVAILABLE/);
  await reopened.syncChatMessages('room', []);
  assert.deepEqual(await reopened.getCachedMessages('room'), []);
  await assert.rejects(reopened.getCachedChatList(), /OFFLINE_CHAT_CACHE_UNAVAILABLE/);
  reopened.dispose();
});

test('a failed snapshot transaction cannot restore a body recalled only in the account cache', async t => {
  const owner = { ...alice, accountId: 'failed-snapshot', isCurrent: () => true };
  const offline = create(() => owner);
  const queries = new QueryClient();
  t.after(() => { offline.dispose(); queries.clear(); });
  const chatId = 'room';
  const key = ['messages', chatId, owner.realmEnvironmentId, owner.accountId];
  const message = { id: 'original', chatId, senderId: 'peer', type: 'RECALL', text: null,
    payload: null, createdAt: '2026-01-01T00:00:00Z', isRead: true };
  await offline.syncChatMessages(chatId, [message]);
  const put = IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown) {
    const request = put.call(this, value);
    this.transaction.abort();
    return request;
  }, { times: 1 });
  const snapshot = { chatId, unreadCount: 1, messages: [{
    chatId, id: 'original', senderId: 'peer', messageType: 'text', text: 'private',
    payload: { type: 'text', content: 'private' }, replyTo: null, createdAt: { seconds: '1767225600', nanos: 0 },
    editedAt: null, isRead: true, clientMessageId: null,
  }] } as const;
  await applyChatUpdate(queries, offline, owner, snapshot);
  assert.doesNotMatch(JSON.stringify(queries.getQueryData(key) ?? null), /private/);
  await assert.rejects(offline.getCachedMessages(chatId), /OFFLINE_MESSAGE_CACHE_UNAVAILABLE/);
  await applyChatUpdate(queries, offline, owner, snapshot);
  assert.doesNotMatch(JSON.stringify(queries.getQueryData(key)), /private/);
  assert.equal((await offline.getCachedMessages<RealmMessageViewDto>(chatId))[0]?.type, 'RECALL');
});

test('persistent caches, viewer profiles, outbox and drafts reopen only for their account and Realm', async () => {
  let current: OfflineAccessScope | null = alice;
  const first = create(() => current);
  await first.syncChatList([{ id: 'same-chat', title: 'private A' }]);
  await first.syncChatMessages('same-chat', [{ id: 'same-message', text: 'private A', createdAt: '2026-01-01' }]);
  await first.syncProfileMetadata('user:peer', { id: 'peer', bio: 'viewer A only' });
  await first.saveHumanDraft({ peerAccountId: 'peer', text: 'A draft', attachmentNames: ['image.png'] });
  await first.upsertChatOutboxEntry({ clientMessageId: 'intent', chatId: 'same-chat', peerAccountId: 'peer', body: { text: 'A intent' }, enqueuedAt: 1, attempts: 1, status: 'pending' });
  first.dispose();
  const reopened = create(() => current);
  assert.equal((await reopened.getCachedChatList())[0]?.title, 'private A');
  assert.equal((await reopened.getCachedMessages('same-chat'))[0]?.text, 'private A');
  assert.equal((await reopened.loadHumanDraft('peer'))?.text, 'A draft');
  for (const other of [bob, { ...alice, realmEnvironmentId: 'realm-b', generation: 2 }]) {
    current = other;
    await assert.rejects(() => reopened.getCachedChatList(), /OFFLINE_CHAT_CACHE_UNAVAILABLE/);
    await assert.rejects(() => reopened.getCachedMessages('same-chat'), /OFFLINE_MESSAGE_CACHE_UNAVAILABLE/);
    assert.equal(await reopened.getCachedProfileMetadata('user:peer'), null);
    assert.equal(await reopened.loadHumanDraft('peer'), null);
    assert.deepEqual(await reopened.getChatOutboxEntries(), []);
  }
  current = { ...alice, generation: 3 };
  assert.equal((await reopened.getChatOutboxEntries())[0]?.clientMessageId, 'intent');
  assert.equal((await reopened.getCachedProfileMetadata('user:peer'))?.bio, 'viewer A only');
  reopened.dispose();
});

test('remote response after account switch cannot populate the new cache', async () => {
  let current: OfflineAccessScope | null = { ...alice, accountId: 'late-a' };
  const offline = create(() => current);
  let resolve!: (value: { items: object[] }) => void;
  const task = loadChatList({ listChats: () => new Promise(done => { resolve = done; }) } as never, undefined, 20, offline);
  current = { ...bob, accountId: 'late-b' };
  resolve({ items: [{ id: 'late-chat' }] });
  await assert.rejects(task, /OFFLINE_ACCOUNT_CHANGED/);
  await assert.rejects(() => offline.getCachedChatList(), /OFFLINE_CHAT_CACHE_UNAVAILABLE/);
  const captured = offline.capture();
  current = { ...current, generation: current.generation + 1 };
  assert.throws(() => captured.getChatOutboxEntries(), /OFFLINE_ACCOUNT_CHANGED/);
  offline.dispose();
});

test('unknown scope never opens the legacy database or returns a fallback', async () => {
  const offline = create(() => null);
  assert.throws(() => offline.capture(), /OFFLINE_ACCOUNT_SCOPE_REQUIRED/);
  assert.throws(() => offline.getCachedChatList(), /OFFLINE_ACCOUNT_SCOPE_REQUIRED/);
  const old = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('nimi-offline-cache', 3);
    request.onupgradeneeded = () => request.result.createObjectStore('chat-list', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = old.transaction('chat-list', 'readwrite'); tx.objectStore('chat-list').put({ id: 'unowned' });
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
  });
  old.close();
  const scoped = create(() => ({ ...alice, accountId: 'new-owned' }));
  await assert.rejects(() => scoped.getCachedChatList(), /OFFLINE_CHAT_CACHE_UNAVAILABLE/);
  scoped.dispose(); offline.dispose();
});

test('correlated deletion removes only its scope; logout and another user never authorize cleanup', async () => {
  let current: OfflineAccessScope | null = { ...alice, accountId: 'delete-a' };
  const offline = create(() => current);
  const removed = current;
  await offline.saveHumanDraft({ peerAccountId: 'peer', text: 'delete me', attachmentNames: [] });
  await offline.upsertChatOutboxEntry({ clientMessageId: 'remove-intent', chatId: 'chat', body: {}, enqueuedAt: 0, attempts: 0, status: 'pending' });
  current = { ...bob, accountId: 'keep-b' };
  await offline.saveHumanDraft({ peerAccountId: 'peer', text: 'keep me', attachmentNames: [] });
  await offline.purgeAccount(removed);
  assert.equal((await offline.loadHumanDraft('peer'))?.text, 'keep me');
  offline.dispose();
  current = removed;
  const reopened = create(() => current);
  assert.equal(await reopened.loadHumanDraft('peer'), null);
  assert.deepEqual(await reopened.getChatOutboxEntries(), []);
  reopened.dispose();
  const previous: AppStoreState['auth'] = { status: 'authenticated', user: { id: 'alice', realmEnvironmentId: 'realm-a' }, accountReasonCode: 0, reasonCode: 0, sequence: '1', authorizationRevision: 'revision' };
  const terminal = { ...previous, status: 'reauth-required', user: null, deletedOwner: { accountId: 'alice', realmEnvironmentId: 'realm-a' }, accountReasonCode: AccountReasonCode.ACCOUNT_DELETED } as AppStoreState['auth'];
  assert.deepEqual(deletedOfflineAccount(previous, terminal), { accountId: 'alice', realmEnvironmentId: 'realm-a' });
  assert.equal(deletedOfflineAccount(previous, { ...terminal, accountReasonCode: 0 }), null);
  assert.equal(deletedOfflineAccount(previous, { ...terminal, user: { id: 'bob', realmEnvironmentId: 'realm-a' } }), null);
  assert.deepEqual(deletedOfflineAccount({ ...previous, status: 'bootstrapping', user: null }, terminal), terminal.deletedOwner);
  assert.equal(deletedOfflineAccount(previous, { ...terminal, deletedOwner: undefined }), null);
});

test('a confirmed empty list differs from no cache, and a new draft read waits for pending writes', async () => {
  const offline = create(() => ({ ...alice, accountId: 'empty' }));
  await assert.rejects(() => offline.getCachedChatList(), /CACHE_UNAVAILABLE/);
  await offline.syncChatList([]);
  assert.deepEqual(await offline.getCachedChatList(), []);
  const one = offline.saveHumanDraft({ peerAccountId: 'peer', text: 'first', attachmentNames: [] });
  const two = offline.saveHumanDraft({ peerAccountId: 'peer', text: 'latest', attachmentNames: [] });
  assert.equal((await offline.loadHumanDraft('peer'))?.text, 'latest');
  await Promise.all([one, two]); offline.dispose();
});

test('a known private/deleted profile is retired from its viewer cache before a later offline read', async () => {
  const offline = create(() => ({ ...alice, accountId: 'viewer' }));
  await offline.syncProfileMetadata('user:peer', { id: 'peer', bio: 'previously public' });
  await offline.syncProfileMetadata('user:other', { id: 'other', bio: 'still cached' });
  const social: RealmSocialOfflinePort = {
    capture() { return this; }, syncProfileMetadata: offline.syncProfileMetadata,
    loadProfileMetadata: offline.getCachedProfileMetadata, removeProfileMetadata: offline.removeProfileMetadata,
    markCacheFallbackUsed: offline.markCacheFallbackUsed, markRealmUnreachable: offline.markRealmUnreachable,
  };
  await assert.rejects(() => loadUserProfileById(async () => { throw Object.assign(new Error('private'), { status: 403 }); }, () => undefined, social, 'peer'), /private/);
  assert.equal(await offline.getCachedProfileMetadata('user:peer'), null);
  assert.equal((await offline.getCachedProfileMetadata('user:other'))?.bio, 'still cached');
  offline.dispose();
});

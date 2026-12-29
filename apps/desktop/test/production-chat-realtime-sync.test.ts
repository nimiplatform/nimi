import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { NimiRealmRealtimeClient, NimiRealmRealtimeEvent, NimiRealmRealtimeSubscription } from '@nimiplatform/sdk/app';
import { connectProductionChatRealtimeSync } from '../src/shell/renderer/infra/realtime/production-chat-realtime-sync.js';
import { applyChatUpdate } from '../src/shell/renderer/features/chat/data/chat-update.js';
import { createDesktopProductionOfflinePort } from '../src/shell/renderer/infra/offline/production-offline-port.js';
import { getOfflineCoordinator } from '../src/shell/renderer/infra/offline/coordinator.js';
import {
  clearDesktopNimiClientSession,
  configureDesktopRuntimeRealmSession,
  setDesktopNimiClientSessionForTests,
} from '../src/shell/renderer/infra/sdk/desktop-nimi-client-session.js';

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

const opened: Awaited<ReturnType<NimiRealmRealtimeClient['open']>> = {
  realtimeSessionId: 'session-1', channelId: 'channel-1', generation: '1',
  control: {
    realtimeSessionId: 'session-1', channelId: 'channel-1', subscriptionId: '', adapterKind: 'realm',
    lifecycle: 'ready', generation: '1', sequence: '1', correlationId: '', backpressure: 'normal',
    bufferedItems: 0, bufferCapacity: 128, terminalReason: '', actionHint: '', occurredAt: null,
  },
};
const chatEvent: NimiRealmRealtimeEvent = {
  realtimeSessionId: 'session-1', channelId: 'channel-1', subscriptionId: 'chat-sub', generation: '1',
  sequence: '1', correlationId: '', occurredAt: { seconds: '1', nanos: 0 },
  event: {
    type: 'chat', kind: 'chat-read', streamId: 'chat-stream', cursor: '1', eventId: 'event-1',
    chatId: 'chat-1', actorId: 'user-1', occurredAt: { seconds: '1', nanos: 0 },
    payload: { chatId: 'chat-1', readerId: 'user-1', readThroughMessageId: null, readAt: { seconds: '1', nanos: 0 } },
  },
};
const chatControl = (lifecycle: 'ready' | 'reconnecting' | 'degraded' | 'failed'): NimiRealmRealtimeEvent => ({
  ...chatEvent, event: { type: 'control', control: { ...opened.control, subscriptionId: chatEvent.subscriptionId,
    lifecycle, terminalReason: lifecycle === 'failed' ? 'not-found' : '' } },
});
function atCursor(cursor: number): NimiRealmRealtimeEvent {
  assert.ok(chatEvent.event.type === 'chat');
  return { ...chatEvent, event: { ...chatEvent.event, cursor: String(cursor), eventId: `event-${cursor}` } };
}
function recallAt(cursor: number): NimiRealmRealtimeEvent {
  return { ...chatEvent, event: {
    type: 'chat', kind: 'message-recalled', streamId: 'chat-stream', cursor: String(cursor), eventId: `event-${cursor}`,
    chatId: 'chat-1', actorId: 'owner', occurredAt: chatEvent.occurredAt,
    payload: { chatId: 'chat-1', messageId: 'original', recalledAt: chatEvent.occurredAt },
  } };
}

function controlledSubscription(events: readonly NimiRealmRealtimeEvent[] = []) {
  const queued = [...events];
  let done = false, nextCalls = 0, cancellations = 0;
  let pending: ReturnType<typeof deferred<IteratorResult<NimiRealmRealtimeEvent>>> | null = null;
  const cancel = async () => {
    if (done) return;
    done = true; cancellations += 1;
    pending?.resolve({ done: true, value: undefined });
  };
  const subscription: NimiRealmRealtimeSubscription = {
    cancel,
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        nextCalls += 1;
        if (done) return { done: true, value: undefined };
        const event = queued.shift();
        if (event) return { done: false, value: event };
        pending = deferred<IteratorResult<NimiRealmRealtimeEvent>>();
        return pending.promise;
      },
      return: async () => { await cancel(); return { done: true, value: undefined }; },
    }),
  };
  return {
    subscription,
    nextCalls: () => nextCalls,
    cancellations: () => cancellations,
    emit(event: NimiRealmRealtimeEvent) {
      if (!pending) { queued.push(event); return; }
      const reader = pending;
      pending = null;
      reader.resolve({ done: false, value: event });
    },
  };
}

function realtimeFixture(overrides: Partial<NimiRealmRealtimeClient> = {}) {
  const closedChannels: string[] = [], closedSubscriptions: string[] = [];
  const acknowledgements: Parameters<NimiRealmRealtimeClient['ack']>[0][] = [];
  let opens = 0;
  const ack = { ok: true, reasonCode: 'ACTION_EXECUTED', actionHint: '' };
  const client: NimiRealmRealtimeClient = {
    open: async () => { opens += 1; return opened; },
    subscribe: async () => { throw new Error('unexpected subscription'); },
    ack: async input => { acknowledgements.push(input); return ack; },
    closeSubscription: async input => { closedSubscriptions.push(input.subscriptionId); return ack; },
    closeChannel: async input => { closedChannels.push(input.channelId); return ack; },
    ...overrides,
  };
  return { client, closedChannels, closedSubscriptions, acknowledgements, opens: () => opens };
}

async function installClient(t: TestContext, realtime: NimiRealmRealtimeClient) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  const session = await configureDesktopRuntimeRealmSession({ appId: 'nimi.desktop', runtimeTransport: { type: 'electron-ipc' } });
  setDesktopNimiClientSessionForTests({
    ...session,
    localAppClient: { ...session.localAppClient, realm: { ...session.localAppClient.realm, realtime } },
  });
  const queryClient = new QueryClient();
  const cleanups: Array<() => void> = [];
  t.after(async () => {
    for (const cleanup of cleanups) cleanup();
    await flush();
    clearDesktopNimiClientSession();
    getOfflineCoordinator().markRealmSocketReachability('unknown');
    queryClient.clear();
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  return { queryClient, document, onCleanup: (cleanup: () => void) => { cleanups.push(cleanup); } };
}

test('a channel opened after stop is closed without subscribing', async (t) => {
  const pending = deferred<typeof opened>();
  let subscriptions = 0;
  const fixture = realtimeFixture({
    open: () => pending.promise,
    subscribe: async () => { subscriptions += 1; return controlledSubscription().subscription; },
  });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const stop = connectProductionChatRealtimeSync({ queryClient }).dispose;
  onCleanup(stop);
  stop(); clearDesktopNimiClientSession();
  pending.resolve(opened); await flush();
  assert.equal(subscriptions, 0);
  assert.deepEqual(fixture.closedChannels, ['channel-1']);
});

test('late subscriptions after stop are cancelled before any next and cleanup uses the captured client', async (t) => {
  const presence = controlledSubscription(), inbox = controlledSubscription();
  const pendingPresence = deferred<NimiRealmRealtimeSubscription>();
  const pendingInbox = deferred<NimiRealmRealtimeSubscription>();
  const fixture = realtimeFixture({
    subscribe: input => input.target.type === 'presence' ? pendingPresence.promise : pendingInbox.promise,
  });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const stop = connectProductionChatRealtimeSync({ queryClient }).dispose;
  onCleanup(stop);
  await flush();
  clearDesktopNimiClientSession();
  assert.doesNotThrow(stop);
  pendingPresence.resolve(presence.subscription); pendingInbox.resolve(inbox.subscription); await flush();
  assert.equal(presence.nextCalls(), 0); assert.equal(inbox.nextCalls(), 0);
  assert.equal(presence.cancellations(), 1); assert.equal(inbox.cancellations(), 1);
  assert.deepEqual(fixture.closedChannels, ['channel-1']);
});

test('recall reaches the current account before rereading chat pages and acknowledging', async t => {
  const chat = controlledSubscription();
  const fixture = realtimeFixture({ subscribe: async ({ target }) =>
    target.type === 'chat' ? chat.subscription : controlledSubscription().subscription });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const pending = deferred<void>();
  const recalls: string[] = [];
  const sync = connectProductionChatRealtimeSync({ queryClient, onChatUpdate: async update => {
    assert.ok('messageId' in update);
    recalls.push(update.chatId, update.messageId);
    await pending.promise;
  } });
  sync.selectChat('chat-1');
  onCleanup(sync.dispose);
  chat.emit(recallAt(4));
  chat.emit(chatControl('ready'));
  await flush();
  assert.deepEqual(recalls, ['chat-1', 'original']);
  assert.equal(fixture.acknowledgements.length, 0);
  pending.resolve();
  await flush();
  assert.equal(fixture.acknowledgements[0]?.cursor, '4');
});

test('replay applies recalled bodies and quotes before ready without treating unavailable media as recall', async t => {
  const chat = controlledSubscription();
  const fixture = realtimeFixture({ subscribe: async ({ target }) =>
    target.type === 'chat' ? chat.subscription : controlledSubscription().subscription });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const recalls: string[] = [];
  const sync = connectProductionChatRealtimeSync({ queryClient, onChatUpdate: async update => {
    if ('messageId' in update) recalls.push(update.messageId);
  } });
  sync.selectChat('chat-1');
  onCleanup(sync.dispose);
  const chatId = 'chat-1';
  const base = { type: 'chat', chatId, actorId: 'owner', streamId: 'chat-stream', occurredAt: chatEvent.occurredAt } as const;
  const fields = { chatId, senderId: 'owner', clientMessageId: null, isRead: false, createdAt: chatEvent.occurredAt, editedAt: null };
  chat.emit({ ...chatEvent, event: { ...base, kind: 'message-created', cursor: '1', eventId: 'event-1',
    payload: { message: { ...fields, id: 'original', messageType: 'recall', text: null, payload: null, replyTo: null } } } });
  chat.emit({ ...chatEvent, event: { ...base, kind: 'message-edited', cursor: '2', eventId: 'event-2',
    payload: { message: { ...fields, id: 'reply', messageType: 'attachment', text: null,
      payload: { type: 'attachment', attachment: { targetType: 'resource', targetId: 'resource', displayKind: null,
        unavailable: true, delivery: null, externalUrl: null, width: 0, height: 0, duration: 0 } },
      replyTo: { id: 'quoted', messageType: 'recall', senderId: 'peer', text: null, payload: null } } } } });
  await flush();
  assert.deepEqual(recalls, ['original', 'quoted']);
  assert.equal(fixture.acknowledgements.length, 0);
  chat.emit(chatControl('ready'));
  await flush();
  assert.deepEqual(fixture.acknowledgements.map(ack => ack.cursor), ['2']);
});

test('replay restores a selected chat outside the list when a recall cancelled its first detail read', async t => {
  const chat = controlledSubscription([recallAt(1), recallAt(2), chatControl('ready')]);
  const fixture = realtimeFixture({ subscribe: async ({ target }) =>
    target.type === 'chat' ? chat.subscription : controlledSubscription().subscription });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const owner = { realmEnvironmentId: 'test', accountId: 'owner', generation: 1, isCurrent: () => true };
  const offline = createDesktopProductionOfflinePort(getOfflineCoordinator(), { readScope: () => owner, enableEphemeralStore: true });
  onCleanup(offline.dispose);
  const first = deferred<{ id: string }>();
  const signals: AbortSignal[] = [];
  const observer = new QueryObserver(queryClient, {
    queryKey: ['human-chat-detail', 'chat-1', owner.realmEnvironmentId, owner.accountId],
    queryFn: async ({ signal }) => {
      signals.push(signal);
      return signals.length === 1 ? first.promise : { id: 'chat-1' };
    },
  });
  onCleanup(observer.subscribe(() => {}));
  const sync = connectProductionChatRealtimeSync({
    queryClient, onChatUpdate: event => applyChatUpdate(queryClient, offline, owner, event),
  });
  onCleanup(sync.dispose);
  sync.selectChat('chat-1');
  await flush();
  first.resolve({ id: 'stale' });
  await flush();
  assert.equal(signals[0]?.aborted, true);
  assert.equal(signals.length, 2);
  assert.equal(observer.getCurrentResult().data?.id, 'chat-1');
  assert.deepEqual(fixture.acknowledgements.map(ack => ack.cursor), ['2']);
});

test('a failed offline recall write keeps the redaction and does not end chat delivery', async t => {
  const chat = controlledSubscription();
  const fixture = realtimeFixture({ subscribe: async ({ target }) =>
    target.type === 'chat' ? chat.subscription : controlledSubscription().subscription });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const owner = { realmEnvironmentId: 'test', accountId: 'owner', generation: 1, isCurrent: () => true };
  const offline = createDesktopProductionOfflinePort(getOfflineCoordinator(), { readScope: () => owner });
  onCleanup(offline.dispose);
  const failedCache = { ...offline, applyChatUpdate: async () => { throw new Error('write failed'); } };
  const key = ['messages', 'chat-1', 'test', 'owner'];
  const original = { chatId: 'chat-1', id: 'original', type: 'TEXT', text: 'private', payload: { content: 'private' } };
  queryClient.setQueryData(key, { pages: [{ items: [original] }], pageParams: [null] });
  const sync = connectProductionChatRealtimeSync({
    queryClient,
    onChatUpdate: recall => applyChatUpdate(queryClient, { ...offline, capture: () => failedCache }, owner, recall),
  });
  onCleanup(sync.dispose);
  sync.selectChat('chat-1');
  chat.emit(recallAt(1));
  chat.emit(atCursor(2));
  chat.emit(chatControl('ready'));
  await flush();
  assert.deepEqual(queryClient.getQueryData(key), {
    pages: [{ items: [{ ...original, type: 'RECALL', text: null, payload: null }] }], pageParams: [null],
  });
  assert.equal(queryClient.getQueryState(key)?.isInvalidated, true);
  assert.deepEqual(fixture.acknowledgements.map(ack => ack.cursor), ['2']);
  assert.equal(chat.cancellations(), 0);
});

test('stop during chat invalidation prevents a late acknowledgement and cancels the waiting pull', async (t) => {
  const pendingInvalidation = deferred<void>();
  const presence = controlledSubscription(), inbox = controlledSubscription(), chat = controlledSubscription([chatEvent, chatControl('ready')]);
  const fixture = realtimeFixture({ subscribe: async input => input.target.type === 'chat' ? chat.subscription
    : input.target.type === 'presence' ? presence.subscription : inbox.subscription });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  t.mock.method(queryClient, 'invalidateQueries', async (filters?: { queryKey?: readonly unknown[] }) => {
    if (filters?.queryKey?.[0] === 'messages') await pendingInvalidation.promise;
  });
  const sync = connectProductionChatRealtimeSync({ queryClient });
  const stop = sync.dispose;
  sync.selectChat('chat-1');
  onCleanup(stop);
  await flush();
  const pulls = chat.nextCalls();
  assert.equal(pulls, 3);
  stop(); pendingInvalidation.resolve(); await flush();
  assert.deepEqual(fixture.acknowledgements, []);
  assert.equal(chat.nextCalls(), pulls);
  assert.equal(chat.cancellations(), 1);
  assert.deepEqual(fixture.closedSubscriptions, ['chat-sub']);
  assert.deepEqual(fixture.closedChannels, ['channel-1']);
});

test('Inbox delivers unrelated chats across selection, subscription rejection and terminal failure', async (t) => {
  const control = (subscriptionId: string, lifecycle: 'ready' | 'failed'): NimiRealmRealtimeEvent => ({
    ...chatEvent, subscriptionId,
    event: { type: 'control', control: {
      ...opened.control, subscriptionId, lifecycle,
      terminalReason: lifecycle === 'failed' ? 'permission-denied' : '',
    } },
  });
  const presence = controlledSubscription();
  const inbox = controlledSubscription([control('inbox-sub', 'ready')]);
  const chat = controlledSubscription([control('chat-sub', 'ready')]);
  const targets: string[] = [];
  const fixture = realtimeFixture({ subscribe: async ({ target }) => {
    targets.push(target.type === 'chat' ? target.chatId : target.type);
    if (target.type === 'presence') return presence.subscription;
    if (target.type === 'inbox') return inbox.subscription;
    if (target.chatId === 'rejected') throw new Error('subscription rejected');
    return chat.subscription;
  } });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const refreshes: unknown[] = [], invalidations: unknown[] = [];
  t.mock.method(queryClient, 'invalidateQueries', async (filters?: { queryKey?: readonly unknown[] }) => {
    invalidations.push(filters?.queryKey);
  });
  const sync = connectProductionChatRealtimeSync({ queryClient, onInboxRefreshed: async event => { refreshes.push(event); } });
  onCleanup(sync.dispose);
  await flush();
  assert.deepEqual(refreshes, [{ kind: 'ready' }]);

  sync.selectChat('rejected');
  await flush();
  assert.equal(getOfflineCoordinator().getStatus().realm.socket, 'reachable');
  const incoming = (chatId: string): NimiRealmRealtimeEvent => ({
    ...chatEvent, subscriptionId: 'inbox-sub',
    event: { type: 'inbox', chatId, highWatermarkSeq: '1', occurredAt: chatEvent.occurredAt },
  });
  inbox.emit(incoming('unselected-a'));
  sync.selectChat('chat-1');
  await flush();
  chat.emit(control('chat-sub', 'failed'));
  await flush();
  inbox.emit(incoming('unselected-b'));
  sync.selectChat(null);
  await flush();

  assert.deepEqual(targets, ['inbox', 'presence', 'rejected', 'chat-1']);
  assert.equal(fixture.opens(), 1);
  assert.deepEqual(fixture.closedChannels, []);
  assert.deepEqual(fixture.closedSubscriptions, ['chat-sub']);
  assert.equal(inbox.cancellations(), 0);
  assert.equal(presence.cancellations(), 0);
  assert.equal(getOfflineCoordinator().getStatus().realm.socket, 'reachable');
  assert.deepEqual(refreshes.slice(1), [
    { kind: 'chat', chatId: 'unselected-a' }, { kind: 'chat', chatId: 'unselected-b' },
  ]);
  assert.ok(invalidations.some(key => JSON.stringify(key) === '["messages","unselected-b"]'));
});

test('switching cancels a late previous selection without touching the new chat or Inbox', async (t) => {
  const pendingChat = deferred<NimiRealmRealtimeSubscription>();
  const inbox = controlledSubscription(), oldChat = controlledSubscription(), newChat = controlledSubscription();
  const fixture = realtimeFixture({ subscribe: async ({ target }) => {
    if (target.type !== 'chat') return target.type === 'inbox' ? inbox.subscription : controlledSubscription().subscription;
    return target.chatId === 'chat-1' ? pendingChat.promise : newChat.subscription;
  } });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const sync = connectProductionChatRealtimeSync({ queryClient });
  onCleanup(sync.dispose);
  sync.selectChat('chat-1');
  await flush();
  sync.selectChat('chat-2');
  pendingChat.resolve(oldChat.subscription);
  await flush();
  assert.equal(oldChat.cancellations(), 1);
  assert.equal(oldChat.nextCalls(), 0);
  assert.equal(newChat.nextCalls(), 1);
  assert.equal(inbox.nextCalls(), 1);
  assert.equal(fixture.opens(), 1);
});

test('a completed replay refreshes both views and acknowledges its last accepted cursor', async (t) => {
  const presence = controlledSubscription(), inbox = controlledSubscription(), chat = controlledSubscription([chatEvent, chatControl('ready')]);
  const fixture = realtimeFixture({ subscribe: async input => input.target.type === 'chat' ? chat.subscription
    : input.target.type === 'presence' ? presence.subscription : inbox.subscription });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const keys: unknown[][] = [];
  t.mock.method(queryClient, 'invalidateQueries', async (filters?: { queryKey?: readonly unknown[] }) => {
    if (filters?.queryKey) keys.push([...filters.queryKey]);
  });
  const sync = connectProductionChatRealtimeSync({ queryClient });
  const stop = sync.dispose;
  sync.selectChat('chat-1');
  onCleanup(stop);
  await flush();
  assert.ok(keys.some(key => key[0] === 'chats'));
  assert.ok(keys.some(key => key[0] === 'messages' && key[1] === 'chat-1'));
  assert.deepEqual(fixture.acknowledgements, [{ channelId: 'channel-1', subscriptionId: 'chat-sub', cursor: '1' }]);
  assert.equal(chat.nextCalls(), 3);
  assert.deepEqual(fixture.closedChannels, []);
});

test('replay and live bursts coalesce while a slow read does not delay recall or sibling Inbox', async t => {
  const chat = controlledSubscription([...Array.from({ length: 200 }, (_, i) => atCursor(i + 1)), chatControl('ready')]);
  const inbox = controlledSubscription();
  const fixture = realtimeFixture({ subscribe: async ({ target }) => target.type === 'chat' ? chat.subscription
    : target.type === 'inbox' ? inbox.subscription : controlledSubscription().subscription });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const first = deferred<void>();
  let reads = 0, recalls = 0;
  const notifications: string[] = [];
  t.mock.method(queryClient, 'invalidateQueries', async (filters?: { queryKey?: readonly unknown[] }) => {
    if (filters?.queryKey?.[0] === 'messages' && filters.queryKey[1] === 'chat-1') {
      if (++reads === 1) await first.promise;
    }
  });
  const sync = connectProductionChatRealtimeSync({ queryClient,
    onChatUpdate: async () => { recalls += 1; },
    onInboxRefreshed: async event => { if (event.kind === 'chat') notifications.push(event.chatId); },
  });
  onCleanup(sync.dispose);
  sync.selectChat('chat-1');
  await flush();
  assert.equal(reads, 1);
  assert.equal(chat.nextCalls(), 202);
  for (let i = 201; i < 400; i += 1) chat.emit(atCursor(i));
  chat.emit(recallAt(400));
  inbox.emit({ ...chatEvent, subscriptionId: 'inbox-sub',
    event: { type: 'inbox', chatId: 'other', highWatermarkSeq: '5', occurredAt: chatEvent.occurredAt } });
  await flush();
  assert.equal(recalls, 1);
  assert.equal(reads, 1);
  assert.deepEqual(notifications, ['other']);
  assert.equal(fixture.acknowledgements.length, 0);
  first.resolve();
  await flush();
  assert.equal(reads, 2);
  assert.deepEqual(fixture.acknowledgements.map(ack => ack.cursor), ['200', '400']);
});

test('an unavailable ACK waits for Runtime ready, survives a second disconnect and respects the snapshot barrier', async t => {
  const chat = controlledSubscription([atCursor(1), chatControl('ready')]);
  const cursors: string[] = [], changes: string[] = [];
  let unavailable = true;
  const fixture = realtimeFixture({
    subscribe: async ({ target }) => target.type === 'chat' ? chat.subscription : controlledSubscription().subscription,
    ack: async ({ cursor }) => {
      cursors.push(cursor);
      if (unavailable) throw Object.assign(new Error('connection closed'), { reasonCode: 'REALM_UNAVAILABLE' });
      return { ok: true, reasonCode: 'ACTION_EXECUTED', actionHint: '' };
    },
  });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const sync = connectProductionChatRealtimeSync({ queryClient, onChatUpdate: async update => {
    changes.push('messages' in update ? 'snapshot' : update.messageId);
  } });
  onCleanup(sync.dispose);
  sync.selectChat('chat-1');
  await flush();
  assert.deepEqual(cursors, ['1']);
  assert.equal(chat.cancellations(), 0);
  unavailable = false;
  chat.emit(chatControl('reconnecting'));
  chat.emit(chatControl('ready'));
  await flush();
  assert.deepEqual(cursors, ['1', '1']);
  unavailable = true;
  chat.emit(atCursor(2));
  await flush();
  chat.emit(chatControl('reconnecting'));
  chat.emit(chatControl('degraded'));
  chat.emit({ ...chatEvent, event: { type: 'snapshot', chatId: 'chat-1', messages: [], otherUser: null,
    unreadCount: 0, throughCursor: '7', appliedAt: chatEvent.occurredAt } });
  unavailable = false;
  chat.emit(chatControl('ready'));
  await flush();
  assert.deepEqual(cursors, ['1', '1', '2']);
  chat.emit(recallAt(8));
  await flush();
  assert.deepEqual(changes, ['snapshot', 'original']);
  assert.deepEqual(cursors, ['1', '1', '2', '8']);
  assert.equal(chat.cancellations(), 0);
  chat.emit(chatControl('failed'));
  await flush();
  assert.equal(chat.cancellations(), 1);
  assert.deepEqual(fixture.closedSubscriptions, ['chat-sub']);
  assert.equal(fixture.opens(), 1);
});

for (const mode of ['returned', 'thrown'] as const) {
  test(`a ${mode} protocol error from a previous connection cannot terminate a recovered chat`, async t => {
    const chat = controlledSubscription([atCursor(1), chatControl('ready')]);
    const previous = deferred<Awaited<ReturnType<NimiRealmRealtimeClient['ack']>>>();
    const cursors: string[] = [], recalls: string[] = [];
    const fixture = realtimeFixture({
      subscribe: async ({ target }) => target.type === 'chat' ? chat.subscription : controlledSubscription().subscription,
      ack: async ({ cursor }) => {
        cursors.push(cursor);
        if (cursors.length === 1) return previous.promise;
        return { ok: true, reasonCode: 'ACTION_EXECUTED', actionHint: '' };
      },
    });
    const { queryClient, onCleanup } = await installClient(t, fixture.client);
    const sync = connectProductionChatRealtimeSync({ queryClient, onChatUpdate: async update => {
      if ('messageId' in update) recalls.push(update.messageId);
    } });
    onCleanup(sync.dispose);
    sync.selectChat('chat-1');
    await flush();
    assert.deepEqual(cursors, ['1']);
    chat.emit(chatControl('reconnecting'));
    chat.emit(chatControl('ready'));
    await flush();
    const failure = { ok: false, reasonCode: 'PROTOCOL_ENVELOPE_INVALID', actionHint: '' };
    if (mode === 'returned') previous.resolve(failure);
    else previous.reject(Object.assign(new Error('old connection'), failure));
    await flush();
    chat.emit(recallAt(2));
    await flush();
    assert.deepEqual(cursors, ['1', '1', '2']);
    assert.deepEqual(recalls, ['original']);
    assert.equal(chat.cancellations(), 0);
    assert.deepEqual(fixture.closedSubscriptions, []);
  });
}

test('a newer cursor supersedes an unavailable ACK, while explicit denial ends just this subscription', async t => {
  const chat = controlledSubscription([atCursor(1), chatControl('ready')]);
  const inbox = controlledSubscription();
  const cursors: string[] = [];
  const fixture = realtimeFixture({
    subscribe: async ({ target }) => target.type === 'chat' ? chat.subscription
      : target.type === 'inbox' ? inbox.subscription : controlledSubscription().subscription,
    ack: async ({ cursor }) => {
      cursors.push(cursor);
      return { ok: cursor === '2', reasonCode: cursor === '1' ? 'REALM_UNAVAILABLE'
        : cursor === '2' ? 'ACTION_EXECUTED' : 'ACTION_PERMISSION_DENIED', actionHint: '' };
    },
  });
  const { queryClient, onCleanup } = await installClient(t, fixture.client);
  const sync = connectProductionChatRealtimeSync({ queryClient });
  onCleanup(sync.dispose);
  sync.selectChat('chat-1');
  await flush();
  chat.emit(atCursor(2));
  await flush();
  chat.emit(chatControl('ready'));
  await flush();
  assert.deepEqual(cursors, ['1', '2']);
  chat.emit(atCursor(3));
  await flush();
  assert.deepEqual(cursors, ['1', '2', '3']);
  assert.deepEqual(fixture.closedSubscriptions, ['chat-sub']);
  assert.equal(inbox.cancellations(), 0);
  assert.deepEqual(fixture.closedChannels, []);
});

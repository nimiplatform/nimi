import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import type { RealmMessageViewDto } from '@nimiplatform/kit/features/chat/realm';
import type { RealmHumanChatData } from '../src/shell/renderer/features/chat/data/realm-human-chat-data.js';

test('the mounted human timeline follows visible receipts and recalled quotes', async (t) => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  let focused = false;
  dom.window.document.hasFocus = () => focused;
  let observe: IntersectionObserverCallback = () => {};
  let disconnected = false;
  class Observer {
    constructor(callback: IntersectionObserverCallback) { observe = callback; }
    observe() { disconnected = false; }
    disconnect() { disconnected = true; }
  }
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, React, IntersectionObserver: Observer, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { RealmHumanChatDataProvider } = await import('../src/shell/renderer/features/chat/data/realm-human-chat-data-context.js');
  const { useHumanTimelineModel } = await import('../src/shell/renderer/features/chat/chat-human-timeline-model.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  await changeLocale('en');
  const { ConversationReadMarker } = await import('@nimiplatform/kit/features/chat/ui');
  const { ChatUploadPlaceholderProvider } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-context.js');
  const { createChatUploadPlaceholderStore } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-store.js');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore();
  store.getState().applyRuntimeAccountProjection({ status: 'authenticated', user: { id: 'alice', realmEnvironmentId: 'realm' },
    sequence: '1', reasonCode: 0, accountReasonCode: 0, authorizationRevision: 'revision' });
  await store.navigation.push({ id: 'contacts', chat: { mode: 'human', threadId: 'chat' } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  const uploads = createChatUploadPlaceholderStore(Date.now);
  const acknowledgements: string[] = [];
  let failNextReceipt = false;
  const chatData = { async markChatAsRead(chatId: string, id: string) {
    assert.equal(chatId, 'chat');
    acknowledgements.push(id);
    if (failNextReceipt) {
      failNextReceipt = false;
      throw new Error('Connection lost');
    }
  } } as RealmHumanChatData;
  function TimelineMarker() {
    const { newestMessageId, acknowledgeRead, readError } = useHumanTimelineModel('chat', null);
    return <>
      {newestMessageId && <ConversationReadMarker value={newestMessageId} onVisible={acknowledgeRead} />}
      {readError && <button onClick={() => void acknowledgeRead(readError)}>Retry {readError}</button>}
    </>;
  }
  const message = (id: string, createdAt: string): RealmMessageViewDto => ({
    id, createdAt, chatId: 'chat', senderId: 'bob', type: 'TEXT', text: id, isRead: false, payload: { content: id },
  });
  const renderPages = async (...pages: RealmMessageViewDto[][]) => act(async () => {
    queryClient.setQueryData(['messages', 'chat', 'realm', 'alice'], {
      pages: pages.map(items => ({ items })), pageParams: pages.map((_, index) => index === 0 ? null : 'older'),
    });
    root.render(<QueryClientProvider client={queryClient}><AppStoreProvider store={store}>
      <ChatUploadPlaceholderProvider store={uploads}>
        <RealmHumanChatDataProvider resource={chatData}><TimelineMarker /></RealmHumanChatDataProvider>
      </ChatUploadPlaceholderProvider>
    </AppStoreProvider></QueryClientProvider>);
  });
  const intersect = (...values: boolean[]) => act(async () => {
    observe(values.map(isIntersecting => ({ isIntersecting } as IntersectionObserverEntry)), {} as IntersectionObserver);
  });
  try {
    const first = message('z-first', '2026-10-01T12:00:00Z');
    const newest = message('a-newest', '2026-10-01T12:01:00Z');
    await renderPages([first]);
    await intersect(false);
    assert.deepEqual(acknowledgements, []);
    Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'hidden' });
    await intersect(true);
    assert.deepEqual(acknowledgements, []);
    Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange')); });
    assert.deepEqual(acknowledgements, [], 'a visible but unfocused window keeps the reply unread');
    focused = true;
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    assert.deepEqual(acknowledgements, ['z-first']);
    await act(async () => uploads.add(uploads.create({ chatId: 'chat', kind: 'image', previewUrl: 'blob:pending', senderId: 'alice',
      createdAt: '2026-10-01T12:02:00Z' })));
    await renderPages([newest, first]);
    assert.deepEqual(acknowledgements, ['z-first'], 'a background update does not acknowledge the newly loaded message');
    await intersect(true, false);
    assert.deepEqual(acknowledgements, ['z-first'], 'a batch ending offscreen must not acknowledge an intermediate visible position');
    await intersect(false, true);
    assert.deepEqual(acknowledgements, ['z-first', 'a-newest']);
    await renderPages([newest, first], [message('zz-older', '2026-10-01T11:59:00Z')]);
    await intersect(true);
    assert.deepEqual(acknowledgements, ['z-first', 'a-newest'], 'an older page and repeat observation do not move the receipt');
    // The owner places this new message ahead of another from the same millisecond.
    const failed = message('0-retry', newest.createdAt);
    await renderPages([failed, newest]);
    failNextReceipt = true;
    await intersect(true);
    await renderPages([message('unseen', '2026-10-01T12:04:00Z'), failed]);
    const retry = dom.window.document.querySelector('button');
    assert.ok(retry);
    await act(async () => retry.click());
    assert.deepEqual(acknowledgements, ['z-first', 'a-newest', '0-retry', '0-retry'],
      'retry targets the previously seen message even after a newer one loads');
    // Native notice navigation commits before focus, while the old transcript
    // can still be mounted until React paints the new destination.
    await store.navigation.push({ id: 'contacts', chat: { mode: 'human', threadId: 'another-chat' } });
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')); });
    assert.equal(acknowledgements.length, 4, 'a focus for another target cannot mark the old thread read');
    await t.test('an off-page recall replaces the mounted quote and keeps the answer', async () => {
      const { useHumanCanonicalTranscriptProps } = await import('../src/shell/renderer/features/chat/chat-human-canonical-components.js');
      const { applyChatUpdate } = await import('../src/shell/renderer/features/chat/data/chat-update.js');
      const { loadChatMessages } = await import('../src/shell/renderer/features/chat/data/realm-human-chat-data.js');
      const { createOfflineNimiError, ReasonCode } = await import('@nimiplatform/sdk/types');
      const { OfflineCoordinator } = await import('@nimiplatform/kit/core/offline-coordinator');
      const { createDesktopProductionOfflinePort } = await import('../src/shell/renderer/infra/offline/production-offline-port.js');
      const owner = { realmEnvironmentId: 'realm', accountId: 'alice', generation: 1, isCurrent: () => true };
      const offline = createDesktopProductionOfflinePort(new OfflineCoordinator(), { enableEphemeralStore: true, readScope: () => owner });
      const answer = {
        ...message('answer', newest.createdAt),
        replyTo: { id: 'original', senderId: 'alice', type: 'TEXT', text: 'quoted', payload: null },
      };
      function Reply() {
        const props = useHumanCanonicalTranscriptProps({ selectedChatId: 'chat', selectedChat: null });
        const item = props.messages.find(row => row.id === answer.id)!;
        return <article>{props.messages.map(row => row.text).join(' ')}{props.renderMessageAccessory?.(item, {
          groupIndex: 0, indexInGroup: 0, groupSize: 1, position: 'single',
          isCurrentUser: false, isFocusedAssistantGroup: false, displayContext: 'transcript',
        })}</article>;
      }
      await act(async () => {
        queryClient.setQueryData(['messages', 'chat', 'realm', 'alice'], { pages: [{ items: [answer] }], pageParams: [null] });
        root.render(<QueryClientProvider client={queryClient}><AppStoreProvider store={store}>
          <ChatUploadPlaceholderProvider store={uploads}>
            <RealmHumanChatDataProvider resource={chatData}><Reply /></RealmHumanChatDataProvider>
          </ChatUploadPlaceholderProvider>
        </AppStoreProvider></QueryClientProvider>);
      });
      assert.equal(dom.window.document.querySelector('blockquote')?.textContent, 'quoted');
      const unavailable = { ...answer, replyTo: {
        ...answer.replyTo, type: 'ATTACHMENT', text: '',
        payload: { attachment: { targetType: 'RESOURCE', targetId: 'photo', displayKind: 'IMAGE', unavailable: true } },
      } };
      await act(async () => {
        queryClient.setQueryData(['messages', 'chat', 'realm', 'alice'], { pages: [{ items: [unavailable] }], pageParams: [null] });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      assert.equal(dom.window.document.querySelector('blockquote')?.textContent, 'Attachment unavailable');
      await act(async () => {
        await applyChatUpdate(queryClient, offline, owner, { chatId: 'chat', messageId: 'original' });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      assert.equal(dom.window.document.querySelector('blockquote')?.textContent, 'Message recalled');
      assert.match(dom.window.document.querySelector('article')!.textContent!, /answer/);
      const key = ['messages', 'chat', 'realm', 'alice'];
      const older = message('older', '2026-10-01T11:00:00Z');
      const stamp = { seconds: '1790856060', nanos: 0 };
      const restore = chatData.loadChatMessages;
      let reads = 0;
      chatData.loadChatMessages = (id, limit, markRead, signal) => loadChatMessages(id, limit, markRead, {
        async listMessages() {
          reads += 1;
          throw createOfflineNimiError({ source: 'realm', reasonCode: ReasonCode.REALM_UNAVAILABLE, message: 'offline', actionHint: 'retry' });
        },
      }, undefined, offline, signal);
      await act(async () => {
        queryClient.setQueryData(key, {
          pages: [{ items: [answer], nextBefore: 'before' }, { items: [older], nextBefore: 'older' }],
          pageParams: [null, 'before'],
        });
        await applyChatUpdate(queryClient, offline, owner, { chatId: 'chat', unreadCount: 0, messages: [{
          id: 'answer', chatId: 'chat', senderId: 'bob', clientMessageId: null, messageType: 'text',
          text: 'kept', payload: { type: 'text', content: 'kept' }, isRead: false, createdAt: stamp, editedAt: null,
          replyTo: { id: 'original', senderId: 'alice', messageType: 'recall', text: null, payload: null },
        }] });
        await queryClient.invalidateQueries({ queryKey: key });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      assert.equal(reads, 1);
      assert.equal(dom.window.document.querySelector('blockquote')?.textContent, 'Message recalled');
      assert.match(dom.window.document.querySelector('article')!.textContent!, /kept/);
      assert.match(dom.window.document.querySelector('article')!.textContent!, /older/);
      assert.deepEqual(queryClient.getQueryData<{ pageParams: unknown[] }>(key)?.pageParams, [null, 'before']);
      // A previous list-only refresh can leave a wider in-memory timeline
      // than the offline page. The incoming recall still covers that history.
      const target = message('older', older.createdAt);
      await act(async () => {
        queryClient.setQueryData(key, {
          pages: [{ items: [answer], nextBefore: 'before' }, { items: [target], nextBefore: 'older' }],
          pageParams: [null, 'before'],
        });
        await offline.syncChatMessages('chat', [{ ...target, type: 'RECALL', text: null, payload: null }]);
        await queryClient.invalidateQueries({ queryKey: key });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
      const retained = queryClient.getQueryData<{ pages: { items: RealmMessageViewDto[] }[] }>(key)!;
      assert.equal(retained.pages[1]?.items[0]?.type, 'RECALL');
      assert.doesNotMatch(dom.window.document.querySelector('article')!.textContent!, /older/);
      assert.match(dom.window.document.querySelector('article')!.textContent!, /answer/);
      chatData.loadChatMessages = restore;
      offline.dispose();
    });
    await t.test('a moved chat on a later page cannot restore its earlier preview', async () => {
      const { useHumanChatList } = await import('../src/shell/renderer/features/chat/use-human-chat-list.js');
      const chat = { id: 'chat', otherUser: { id: 'bob' }, lastMessage: first };
      const hidden = { ...chat, lastMessage: { ...first, type: 'RECALL', text: null, payload: null } };
      const loadMore = async () => ({ items: [hidden] });
      const resource = { ...chatData, loadMoreChatList: loadMore } as RealmHumanChatData;
      function List() {
        const list = useHumanChatList('authenticated');
        return <button onClick={() => void list.fetchNextPage()}>{list.data?.items[0]?.lastMessage?.type}</button>;
      }
      const key = ['chats', 'realm', 'alice'];
      queryClient.setQueryData(key, { pages: [{ items: [chat], nextCursor: 'more' }], pageParams: [null] });
      await act(async () => root.render(<QueryClientProvider client={queryClient}><AppStoreProvider store={store}>
        <RealmHumanChatDataProvider resource={resource}><List /></RealmHumanChatDataProvider>
      </AppStoreProvider></QueryClientProvider>));
      const button = dom.window.document.querySelector('button')!;
      assert.equal(button.textContent, 'TEXT');
      await act(async () => { button.click(); await new Promise(resolve => setTimeout(resolve, 10)); });
      assert.equal(button.textContent, 'RECALL');
      assert.doesNotMatch(JSON.stringify(queryClient.getQueryData(key)), /"content":"z-first"/);
    });
    await act(async () => root.unmount());
    assert.equal(disconnected, true);
    dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
    assert.equal(acknowledgements.length, 4);
  } finally {
    queryClient.clear();
    uploads.dispose();
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', shortCircuit: true, source: 'export default {};' };
    }
    if (/\.(png|svg|webp|jpg|jpeg)$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    return nextLoad(url, context);
  },
});

test('ContactsPage uses header Friends and AI partners tabs above full-width search without redundant shortcuts or filter pills', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLFormElement: dom.window.HTMLFormElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    KeyboardEvent: dom.window.KeyboardEvent,
    getComputedStyle: dom.window.getComputedStyle,
    ResizeObserver: Observer,
    IntersectionObserver: Observer,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider, onlineManager } = await import('@tanstack/react-query');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { initI18n, changeLocale, productionDesktopI18n } = await import('../src/shell/renderer/i18n/index.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { RealmHumanChatDataProvider } = await import('../src/shell/renderer/features/chat/data/realm-human-chat-data-context.js');
  const { RealmSocialDataProvider } = await import('../src/shell/renderer/features/social/data/realm-social-data-context.js');
  const { ChatUploadPlaceholderProvider } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-context.js');
  const { createChatUploadPlaceholderStore } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-store.js');
  const { DesktopI18nResourceProvider } = await import('../src/shell/renderer/i18n/i18n-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { SystemEntryProviderContext } = await import('../src/shell/renderer/features/system-entry/system-entry-context.js');
  const { ContactsPage } = await import('../src/shell/renderer/features/chat/contacts-page.js');

  await initI18n();
  await changeLocale('en');

  const accountId = 'account-a';
  const activePartnerRef = 'local-agent:11111111-1111-4111-8111-111111111111';
  const newPartnerRef = 'local-agent:44444444-4444-4444-8444-444444444444';
  const pausedPartnerRef = 'local-agent:33333333-3333-4333-8333-333333333333';
  const activePartnerRecord = {
    localAgentRef: activePartnerRef,
    ownerUserId: accountId,
    runtimeSourceRef: 'source-laurent',
    displayName: '洛朗·德·瓦尔蒙',
    lifecycleStatus: AgentLifecycleStatus.ACTIVE,
  };
  const pausedPartnerRecord = {
    localAgentRef: pausedPartnerRef,
    ownerUserId: accountId,
    runtimeSourceRef: 'source-paused',
    displayName: '休眠伙伴',
    lifecycleStatus: AgentLifecycleStatus.PAUSED,
  };

  const store = createAppStore();
  store.setState({
    auth: {
      status: 'authenticated',
      sequence: '1',
      reasonCode: 0,
      accountReasonCode: 0,
      authorizationRevision: 'rev-1',
      user: { id: accountId },
    },
  });
  await store.navigation.replace({ id: 'contacts' });

  let socialFriends: Array<{ id: string; displayName: string; handle: string; avatarUrl: null }> = [];
  let moreFriends: typeof socialFriends = [];
  let friendsUnavailable = false;
  const realm = {
    generated: {
      listMyFriendsWithDetails: async ({ query }: { query: { cursor?: string } }) => {
        if (friendsUnavailable) throw new Error('Friend list unavailable');
        return {
          items: query.cursor ? moreFriends : socialFriends,
          nextCursor: !query.cursor && moreFriends.length ? 'second' : null,
          total: socialFriends.length + moreFriends.length,
        };
      },
      getMyPendingFriendRequests: async () => ({ items: [], nextCursor: null, total: 0 }),
    },
    social: {
      getMyRelationshipWithUser: async ({ path }: { path: { id: string } }) => ({
        userId: path.id,
        relationshipId: `rel-${path.id}`,
        state: 'active',
        blockedByMe: false,
        canMessage: true,
        canRequest: false,
      }),
    },
  };

  let listActiveReferences = true;
  const sdk = {
    realm: () => realm,
    appProduct: () => ({
      agents: {
        listReferences: async () => listActiveReferences ? [{
          agentHandle: 'handle-laurent',
          activityAgentRef: 'activity-laurent',
          agentBinding: 'binding-laurent',
          displayName: '洛朗·德·瓦尔蒙',
          avatarUrl: null,
        }] : [],
      },
    }),
    accountProduct: () => ({
      agents: {
        listAgents: async () => ({
          agents: [activePartnerRecord, { ...activePartnerRecord, localAgentRef: newPartnerRef }, pausedPartnerRecord],
          nextPageToken: '',
        }),
        getAgent: async ({ agentId }: { agentId: string }) => ({
          agent: agentId === activePartnerRef
            ? activePartnerRecord
            : agentId === pausedPartnerRef
              ? pausedPartnerRecord
              : undefined,
        }),
      },
    }),
    withRuntimeProtectedScopes: async (_scopes: string[], fn: (options: Record<string, never>) => Promise<unknown>) => fn({}),
    resolveDesktopAgentReference: async ({ localAgentRef }: { localAgentRef: string }) => ({
      reference: localAgentRef === activePartnerRef ? { agentHandle: 'handle-laurent', avatarUrl: null } : null,
    }),
  };
  const bindings = {
    sdk,
    app: { commands: {} },
  };

  const socialResource = {
    contacts: () => ({ friends: socialFriends }),
    loadSocialSnapshot: async () => { throw new Error('Other relationship lists are unavailable'); },
    loadUserProfile: async (id: string) => ({
      id,
      displayName: id === 'eric' ? 'Eric' : id,
      handle: id,
      bio: 'Midnight architect in Realm.',
      avatarUrl: null,
    }),
  };

  const chatListItems: Array<Record<string, unknown>> = [];
  let chatListUnavailable = false;
  const startedHumanTargets: string[] = [];
  let openUnavailable = false;
  const chatResource = {
    loadChatList: async () => {
      if (chatListUnavailable) throw new Error('Conversation list unavailable');
      return { items: chatListItems, nextCursor: null };
    },
    loadChatById: async (chatId: string) => ({
      id: chatId,
      otherUser: { id: 'eric', displayName: 'Eric', handle: 'eric', avatarUrl: null },
      lastMessage: null,
      unreadCount: 0,
    }),
    loadMessages: async () => ({ items: [], nextCursor: null }),
    startChatWithTarget: async (targetId: string) => {
      startedHumanTargets.push(targetId);
      if (openUnavailable) throw new Error('Cannot open');
      return { chatId: `thread-${targetId}` };
    },
  };
  const uploadPlaceholderStore = createChatUploadPlaceholderStore();

  const emptyActivitySnapshot = { status: 'ready' as const, records: [], hasMore: false, loadingMore: false, errorMessage: null };
  const systemEntry = {
    hostContext: null,
    homeVisible: true,
    projection: null,
    appActivity: {
      pending: emptyActivitySnapshot,
      recent: emptyActivitySnapshot,
      busy: {},
      notices: {},
      open: () => {},
      markRead: () => {},
      retry: () => {},
      loadMore: () => {},
    },
    recentPartners: [{ localAgentRef: activePartnerRef, activityAgentRef: 'activity-laurent' }],
    ai: null,
    refresh: async () => {},
    openAIActivity: async () => {},
  };

  const root = createRoot(dom.window.document.getElementById('root')!);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <AppStoreProvider store={store}>
            <DesktopRendererBindingProvider bindings={bindings as never}>
              <ChatUploadPlaceholderProvider store={uploadPlaceholderStore}>
                <RealmHumanChatDataProvider resource={chatResource as never}>
                  <RealmSocialDataProvider resource={socialResource as never}>
                    <DesktopI18nResourceProvider resource={productionDesktopI18n}>
                      <DesktopMotionProvider>
                        <TooltipProvider>
                          <SystemEntryProviderContext.Provider value={systemEntry}>
                            <ContactsPage />
                          </SystemEntryProviderContext.Provider>
                        </TooltipProvider>
                      </DesktopMotionProvider>
                    </DesktopI18nResourceProvider>
                  </RealmSocialDataProvider>
                </RealmHumanChatDataProvider>
              </ChatUploadPlaceholderProvider>
            </DesktopRendererBindingProvider>
          </AppStoreProvider>
        </QueryClientProvider>,
      );
    });
    await settle();

    // 1. Top header row shows Friends / AI partners tabs with friend management on the right, above a dedicated full-width search bar.
    assert.equal(
      dom.window.document.querySelector('[data-testid="contacts-page"]')?.getAttribute('data-stage-layout'),
      'sidebar-content',
    );
    const sidebar = dom.window.document.querySelector('[data-testid="contacts-sidebar"]');
    assert.ok(sidebar, 'joined left 248px sidebar is shown');
    const humanTab = sidebar.querySelector<HTMLButtonElement>('[data-testid="chat-side-human"]');
    const companionTab = sidebar.querySelector<HTMLButtonElement>('[data-testid="chat-side-companion"]');
    assert.ok(humanTab);
    assert.ok(companionTab);
    assert.equal(humanTab.textContent?.trim(), 'Friends');
    assert.equal(companionTab.textContent?.trim(), 'AI partners');
    assert.equal(humanTab.getAttribute('aria-selected'), 'true');
    assert.equal(companionTab.getAttribute('aria-selected'), 'false');
    const panel = sidebar.querySelector('[role="tabpanel"]');
    assert.ok(panel);
    assert.equal(humanTab.getAttribute('aria-controls'), panel.id);
    assert.equal(companionTab.getAttribute('aria-controls'), panel.id);
    assert.equal(panel.getAttribute('aria-labelledby'), humanTab.id);
    assert.equal(sidebar.querySelector('input[type="search"]')?.getAttribute('aria-label'), 'Search friends and chats');
    assert.equal(sidebar.querySelector('input[type="search"]')?.getAttribute('placeholder'), 'Search friends and chats');
    assert.equal(sidebar.querySelector('[data-testid="contacts-tab-conversations"]'), null, 'no top Chats tab');
    assert.equal(sidebar.querySelector('[data-testid="contacts-tab-friends"]'), null, 'no legacy Friends tab');
    assert.equal(sidebar.querySelector('[data-testid="contacts-tab-partners"]'), null, 'no legacy Partners tab');
    assert.equal(sidebar.querySelector('[role="radiogroup"]'), null, 'no duplicate inline filter chips');

    // Compact friend-management icon trigger lives in the top header row on User side, leaving search full-width.
    const manageTrigger = sidebar.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-friends-trigger"]');
    assert.ok(manageTrigger, 'User side exposes compact management icon in the header row');
    const searchRow = sidebar.querySelector('input[type="search"]')?.parentElement?.parentElement;
    assert.equal(searchRow?.contains(manageTrigger), false, 'search row stays free of action buttons');
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-empty-stage"]')?.getAttribute('data-empty-stage-mode'), 'zero-conversations');
    const discoverCta = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="contacts-empty-discover-cta"]');
    assert.ok(discoverCta, 'zero-conversations renders primary discover partners CTA');

    await act(async () => { discoverCta.click(); });
    assert.equal(store.navigation.getSnapshot().current.destination.id, 'explore');
    await act(async () => { await store.navigation.replace({ id: 'contacts' }); });
    await settle();

    // Error state retry keeps functioning.
    chatListUnavailable = true;
    await act(async () => { await client.invalidateQueries({ queryKey: ['chats'] }); });
    await settle();
    assert.match(dom.window.document.body.textContent ?? '', /Could not load your conversations/);
    const retry = [...dom.window.document.querySelectorAll('button')].find(button => button.textContent === 'Retry');
    assert.ok(retry);
    chatListUnavailable = false;
    await act(async () => retry.click());
    await settle();
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-empty-stage"]')?.getAttribute('data-empty-stage-mode'), 'zero-conversations');

    // Restoring AI position does not start a Realm chat.
    await act(async () => { await store.navigation.push({ id: 'chat' }); });
    await settle();
    assert.deepEqual(startedHumanTargets, []);
    await act(async () => { await store.navigation.back(); });
    await settle();

    // 2. Friend management uses the main pane. Switching tabs keeps the unsent invitation.
    await act(async () => {
      dom.window.document.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-friends-trigger"]')?.click();
    });
    await settle();
    const management = dom.window.document.querySelector('[data-testid="contacts-manage-friends-panel"]')!;
    assert.ok(management);
    assert.equal(sidebar.contains(management), false);
    assert.ok(sidebar.querySelector('input[type="search"]'), 'the list stays searchable');
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-empty-stage"]'), null);
    assert.ok(sidebar.querySelector('[data-testid="chat-side-companion"]'), 'side switch stays available while managing friends');
    assert.ok(dom.window.document.querySelector('[data-testid="contacts-manage-tab-add"]'));
    assert.ok(dom.window.document.querySelector('[data-testid="contacts-manage-tab-requests"]'));
    assert.ok(dom.window.document.querySelector('[data-testid="contacts-manage-tab-blocked"]'));
    const username = management.querySelector<HTMLInputElement>('[data-testid="friend-handle-lookup"] input')!;
    const note = management.querySelector<HTMLTextAreaElement>('textarea')!;
    assert.equal(dom.window.document.activeElement, username);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(username, '@alex');
      username.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'Hello Alex');
      note.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    for (const tab of ['requests', 'blocked', 'add']) {
      await act(async () => management.querySelector<HTMLButtonElement>(`[data-testid="contacts-manage-tab-${tab}"]`)!.click());
      await settle();
      assert.equal(Boolean(username.closest('[hidden]')), tab !== 'add');
    }
    assert.equal(management.querySelector<HTMLInputElement>('input')?.value, '@alex');
    assert.equal(management.querySelector('textarea')?.value, 'Hello Alex');
    await act(async () => {
      dom.window.document.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-back"]')?.click();
    });
    await settle();
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-manage-friends-panel"]'), null, 'Back returns to pure Search + List');
    assert.equal(dom.window.document.activeElement, sidebar.querySelector('[data-testid="contacts-manage-friends-trigger"]'));

    // Routing directly to friend requests (e.g. from Home notification) opens management subview on Requests tab.
    await act(async () => {
      await store.navigation.push({ id: 'contacts', chat: { mode: 'human', contactsSection: 'received' } });
    });
    await settle();
    assert.ok(dom.window.document.querySelector('[data-testid="contacts-manage-friends-panel"]'));
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-manage-tab-requests"]')?.getAttribute('aria-selected'), 'true');
    await act(async () => {
      dom.window.document.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-back"]')?.click();
    });
    await settle();

    // 3. Friends side merges existing conversations + friends without an existing chat yet; clicking a new friend starts their chat.
    friendsUnavailable = true;
    await act(async () => { await client.invalidateQueries({ queryKey: ['contacts'] }); });
    await settle();
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-empty-discover-cta"]'), null);
    assert.match(sidebar.textContent ?? '', /Couldn’t load this list/);
    friendsUnavailable = false;
    socialFriends = [{ id: 'alex', displayName: 'Alex', handle: 'alex', avatarUrl: null }];
    moreFriends = [{ id: 'eric', displayName: 'Eric', handle: 'eric', avatarUrl: null }];
    const retryFriends = [...sidebar.querySelectorAll('button')].find(button => button.textContent === 'Retry');
    assert.ok(retryFriends);
    await act(async () => retryFriends.click());
    await settle();
    const loadMoreFriends = [...sidebar.querySelectorAll('button')].find(button => button.textContent === 'Load more');
    assert.ok(loadMoreFriends);
    await act(async () => loadMoreFriends.click());
    await settle();
    const ericRow = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="chat-row:eric"]');
    assert.ok(ericRow, 'friend without an existing chat appears in the merged Friends list');
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-empty-stage"]')?.getAttribute('data-empty-stage-mode'), 'has-conversations');
    openUnavailable = true;
    await act(async () => { ericRow.click(); });
    await settle();
    assert.match(dom.window.document.body.textContent ?? '', /Failed to open chat/);
    openUnavailable = false;
    await act(async () => { ericRow.click(); });
    await settle();
    assert.deepEqual(startedHumanTargets, ['eric', 'eric']);
    assert.equal(store.navigation.getSnapshot().current.destination.chat?.threadId, 'thread-eric');

    // The underlying conversation stays mounted and inert until management closes.
    const manage = sidebar.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-friends-trigger"]')!;
    await act(async () => manage.click());
    await settle();
    const retainedPane = dom.window.document.querySelector('[data-testid="contacts-page"] [inert]')!;
    assert.ok(retainedPane);
    assert.equal(store.navigation.getSnapshot().current.destination.chat?.threadId, 'thread-eric');
    const nextLookup = dom.window.document.querySelector<HTMLInputElement>('[data-testid="friend-handle-lookup"] input')!;
    assert.equal(nextLookup.value, '', 'closing management ends the previous draft');
    await act(async () => {
      nextLookup.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(retainedPane.isConnected, true);
    assert.equal(retainedPane.hasAttribute('inert'), false);
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-manage-friends-panel"]'), null);

    // 4. Searches stay with their own side, independently of the conversation in the main pane.
    const friendsSearch = dom.window.document.querySelector<HTMLInputElement>('[data-testid="contacts-sidebar"] input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(friendsSearch, 'eric');
      friendsSearch.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const matchingFriends = dom.window.document.querySelectorAll('[data-testid="contacts-sidebar"] .contacts-conversation-row');
    assert.equal(matchingFriends.length, 1);
    assert.match(matchingFriends[0]!.textContent ?? '', /Eric/);
    // Local partner reads must run even when browser network queries are paused.
    onlineManager.setOnline(false);
    await act(async () => {
      humanTab.focus();
      humanTab.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await settle();
    assert.equal(dom.window.document.activeElement, companionTab);
    assert.equal(panel.getAttribute('aria-labelledby'), companionTab.id);
    assert.equal(companionTab.getAttribute('aria-selected'), 'true');
    assert.equal(humanTab.getAttribute('aria-selected'), 'false');
    assert.equal(dom.window.document.querySelector<HTMLInputElement>('[data-testid="contacts-sidebar"] input[type="search"]')?.value, '');
    assert.equal(
      dom.window.document.querySelector('[data-testid="contacts-conversations-panel"]')?.getAttribute('data-chat-side'),
      'companion',
    );
    assert.equal(dom.window.document.querySelector('[data-testid="contacts-manage-friends-trigger"]'), null, 'User manage button is hidden on AI partners side');
    assert.equal(
      store.navigation.getSnapshot().current.destination.chat?.threadId,
      'thread-eric',
      'switching tabs preserves the active conversation in the main pane',
    );

    const activeRow = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="chat-target:handle-laurent"]');
    const pausedRow = dom.window.document.querySelector<HTMLButtonElement>(`[data-view-key="${pausedPartnerRef}"]`);
    assert.ok(activeRow, 'active partner renders in AI partners list');
    assert.ok(dom.window.document.querySelector(`[data-view-key="${newPartnerRef}"]`),
      'a same-name active inventory partner without a listed reference remains selectable');
    assert.equal(dom.window.document.querySelectorAll('.contacts-conversation-row').length, 3,
      'each inventory identity appears exactly once across listed references and inventory rows');
    assert.ok(pausedRow, 'inactive partner from inventory remains discoverable in AI partners list');
    assert.match(pausedRow.textContent ?? '', /休眠伙伴/);

    // Clicking an inactive partner opens Partner Details profile instead of attempting to open a conversation.
    await act(async () => { pausedRow.click(); });
    await settle();
    await settle();
    assert.equal(store.navigation.getSnapshot().current.destination.partner?.localAgentRef, pausedPartnerRef);
    assert.equal(store.navigation.getSnapshot().current.destination.partnerChat, undefined);
    assert.ok(dom.window.document.querySelector('[aria-label="Partner details"]'), 'inactive partner opens Partner Details in main pane');

    // 5. Switching back to Friends updates ONLY the sidebar while preserving Partner Details in the main pane (never restoring a previous thread).
    await act(async () => {
      dom.window.document.querySelector<HTMLButtonElement>('[data-testid="chat-side-human"]')?.click();
    });
    await settle();
    assert.equal(
      dom.window.document.querySelector('[data-testid="chat-side-human"]')?.getAttribute('aria-selected'),
      'true',
    );
    assert.equal(dom.window.document.querySelector<HTMLInputElement>('[data-testid="contacts-sidebar"] input[type="search"]')?.value, 'eric');
    assert.equal(store.navigation.getSnapshot().current.destination.chat?.threadId, undefined, 'switching tabs never restores a previous thread');
    assert.ok(dom.window.document.querySelector('[aria-label="Partner details"]'), 'switching tabs preserves the active main pane');

    // An active owner inventory row keeps its own profile card when the reference list is empty.
    listActiveReferences = false;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['home-rail-agent-references'] });
      dom.window.document.querySelector<HTMLButtonElement>('[data-testid="chat-side-companion"]')?.click();
    });
    await settle();
    const inventoryRow = dom.window.document.querySelector<HTMLButtonElement>(`[data-view-key="${activePartnerRef}"]`);
    assert.ok(inventoryRow);
    await act(async () => { inventoryRow.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    await settle();
    const profileAction = [...dom.window.document.querySelectorAll<HTMLButtonElement>('[data-testid="chat-partner-card"] button')]
      .find(button => button.textContent === 'View profile');
    assert.ok(profileAction && !profileAction.disabled);
    await act(async () => { profileAction.click(); });
    await settle();
    assert.equal(store.navigation.getSnapshot().current.destination.partner?.localAgentRef, activePartnerRef);
    assert.equal(store.navigation.getSnapshot().current.destination.partnerChat, undefined);
    await act(async () => { inventoryRow.click(); });
    await settle();
    assert.equal(store.navigation.getSnapshot().current.destination.partnerChat?.localAgentRef, activePartnerRef);
  } finally {
    await act(async () => {
      root.unmount();
      onlineManager.setOnline(true);
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    client.clear();
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('ContactsPage compact mode back button opens the Contacts sidebar drawer for both Friend and Partner profiles', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 767px)',
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  })) as unknown as typeof dom.window.matchMedia;

  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLFormElement: dom.window.HTMLFormElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    KeyboardEvent: dom.window.KeyboardEvent,
    MouseEvent: dom.window.MouseEvent,
    PointerEvent: dom.window.MouseEvent,
    getComputedStyle: dom.window.getComputedStyle,
    ResizeObserver: Observer,
    IntersectionObserver: Observer,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { initI18n, changeLocale, productionDesktopI18n } = await import('../src/shell/renderer/i18n/index.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { RealmHumanChatDataProvider } = await import('../src/shell/renderer/features/chat/data/realm-human-chat-data-context.js');
  const { RealmSocialDataProvider } = await import('../src/shell/renderer/features/social/data/realm-social-data-context.js');
  const { ChatUploadPlaceholderProvider } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-context.js');
  const { createChatUploadPlaceholderStore } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-store.js');
  const { DesktopI18nResourceProvider } = await import('../src/shell/renderer/i18n/i18n-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { SystemEntryProviderContext } = await import('../src/shell/renderer/features/system-entry/system-entry-context.js');
  const { ContactsPage } = await import('../src/shell/renderer/features/chat/contacts-page.js');

  await initI18n();
  await changeLocale('en');

  const accountId = 'account-compact';
  const partnerRef = 'local-agent:22222222-2222-4222-8222-222222222222';
  const partnerRecord = {
    localAgentRef: partnerRef,
    ownerUserId: accountId,
    runtimeSourceRef: 'source-laurent',
    displayName: '洛朗·德·瓦尔蒙',
    lifecycleStatus: AgentLifecycleStatus.PAUSED,
  };

  const store = createAppStore();
  store.setState({
    auth: {
      status: 'authenticated',
      sequence: '1',
      reasonCode: 0,
      accountReasonCode: 0,
      authorizationRevision: 'rev-1',
      user: { id: accountId },
    },
  });
  await store.navigation.replace({ id: 'contacts', profileId: 'eric' });

  const realm = {
    generated: {
      listMyFriendsWithDetails: async () => ({
        items: [{ id: 'eric', relationshipId: 'rel-eric', displayName: 'Eric', handle: 'eric', avatarUrl: null, isDeleted: false }],
        nextCursor: null,
        total: 1,
      }),
      getMyPendingFriendRequests: async () => ({ items: [], nextCursor: null, total: 0 }),
    },
    social: {
      getMyRelationshipWithUser: async ({ path }: { path: { id: string } }) => ({
        userId: path.id,
        relationshipId: `rel-${path.id}`,
        state: 'active',
        blockedByMe: false,
        canMessage: true,
        canRequest: false,
      }),
    },
  };

  const sdk = {
    realm: () => realm,
    appProduct: () => ({ agents: { listReferences: async () => [] } }),
    accountProduct: () => ({
      agents: {
        listAgents: async () => ({ agents: [partnerRecord], nextPageToken: '' }),
        getAgent: async ({ agentId }: { agentId: string }) => ({
          agent: agentId === partnerRef ? partnerRecord : undefined,
        }),
      },
    }),
    withRuntimeProtectedScopes: async (_scopes: string[], fn: (options: Record<string, never>) => Promise<unknown>) => fn({}),
    resolveDesktopAgentReference: async () => ({ reference: null }),
  };
  const bindings = { sdk, app: { commands: {} } };
  const socialResource = {
    contacts: () => ({ friends: [{ id: 'eric', displayName: 'Eric', handle: 'eric', avatarUrl: null }] }),
    loadUserProfile: async (id: string) => ({
      id,
      displayName: id === 'eric' ? 'Eric' : id,
      handle: id,
      bio: 'Midnight architect in Realm.',
      avatarUrl: null,
    }),
  };
  const chatResource = {
    loadChatList: async () => ({ items: [], nextCursor: null }),
    startChatWithTarget: async (targetId: string) => ({ chatId: `thread-${targetId}` }),
  };
  const uploadPlaceholderStore = createChatUploadPlaceholderStore();
  const emptyActivitySnapshot = { status: 'ready' as const, records: [], hasMore: false, loadingMore: false, errorMessage: null };
  const systemEntry = {
    hostContext: null,
    homeVisible: true,
    projection: null,
    appActivity: {
      pending: emptyActivitySnapshot,
      recent: emptyActivitySnapshot,
      busy: {},
      notices: {},
      open: () => {},
      markRead: () => {},
      retry: () => {},
      loadMore: () => {},
    },
    recentPartners: [],
    ai: null,
    refresh: async () => {},
    openAIActivity: async () => {},
  };

  const root = createRoot(dom.window.document.getElementById('root')!);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <AppStoreProvider store={store}>
            <DesktopRendererBindingProvider bindings={bindings as never}>
              <ChatUploadPlaceholderProvider store={uploadPlaceholderStore}>
                <RealmHumanChatDataProvider resource={chatResource as never}>
                  <RealmSocialDataProvider resource={socialResource as never}>
                    <DesktopI18nResourceProvider resource={productionDesktopI18n}>
                      <DesktopMotionProvider>
                        <TooltipProvider>
                          <SystemEntryProviderContext.Provider value={systemEntry}>
                            <ContactsPage />
                          </SystemEntryProviderContext.Provider>
                        </TooltipProvider>
                      </DesktopMotionProvider>
                    </DesktopI18nResourceProvider>
                  </RealmSocialDataProvider>
                </RealmHumanChatDataProvider>
              </ChatUploadPlaceholderProvider>
            </DesktopRendererBindingProvider>
          </AppStoreProvider>
        </QueryClientProvider>,
      );
    });
    await settle();
    await settle();

    // 1. Friend profile in compact mode: back button opens the Friends sidebar drawer.
    const profilePanel = dom.window.document.querySelector('[data-testid="panel:profile"]');
    assert.ok(profilePanel, 'compact mode renders embedded User Profile');
    const compactTrigger = dom.window.document.querySelector<HTMLButtonElement>('.desktop-module-sidebar-trigger');
    assert.ok(compactTrigger, 'compact sidebar trigger renders at <= 767px');
    assert.equal(compactTrigger.getAttribute('aria-expanded'), 'false', 'compact sidebar drawer starts closed');

    const friendBackButton = [...profilePanel.querySelectorAll('button')].find(btn => btn.textContent?.trim() === 'Contacts');
    assert.ok(friendBackButton, 'Friend profile renders compact Contacts back button');
    await act(async () => { friendBackButton.click(); });
    await settle();

    assert.equal(compactTrigger.getAttribute('aria-expanded'), 'true', 'clicking Friend back button opens compact Contacts drawer');
    assert.equal(
      dom.window.document.querySelector('[data-testid="chat-side-human"]')?.getAttribute('aria-selected'),
      'true',
    );

    // The compact drawer closes when management opens. Returning restores the same profile.
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-friends-trigger"]')!.click());
    await settle();
    assert.equal(compactTrigger.getAttribute('aria-expanded'), 'false');
    assert.ok(dom.window.document.querySelector('[data-testid="friend-handle-lookup"]'));
    assert.ok(profilePanel.closest('[inert]'));
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('[data-testid="contacts-manage-back"]')!.click());
    await settle();
    assert.equal(dom.window.document.querySelector('[data-testid="panel:profile"]'), profilePanel);
    assert.equal(profilePanel.closest('[inert]'), null);
    await act(async () => friendBackButton.click());
    await settle();

    // 2. Switching tabs inside the compact drawer keeps it open and switches to AI partners; selecting a Partner closes the drawer.
    const companionTab = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="chat-side-companion"]');
    assert.ok(companionTab);
    await act(async () => { companionTab.click(); });
    await settle();
    assert.equal(compactTrigger.getAttribute('aria-expanded'), 'true', 'switching side keeps compact Contacts drawer open');
    assert.equal(
      dom.window.document.querySelector('[data-testid="chat-side-companion"]')?.getAttribute('aria-selected'),
      'true',
    );

    const partnerRow = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="partner-row"]');
    assert.ok(partnerRow, 'Partner row renders inside compact Contacts drawer');
    await act(async () => { partnerRow.click(); });
    await settle();
    await settle();

    const partnerRegion = dom.window.document.querySelector('[aria-label="Partner details"]');
    assert.ok(partnerRegion, 'compact mode renders Partner details');
    assert.equal(compactTrigger.getAttribute('aria-expanded'), 'false', 'compact sidebar drawer closes on selection change');

    const partnerBackButton = [...partnerRegion.querySelectorAll('button')].find(btn => btn.textContent?.trim() === 'Contacts');
    assert.ok(partnerBackButton, 'Partner profile renders compact Contacts back button');
    await act(async () => { partnerBackButton.click(); });
    await settle();
    assert.equal(compactTrigger.getAttribute('aria-expanded'), 'true', 'clicking Partner back button opens compact Contacts drawer');

    const samePartnerRow = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="partner-row"]');
    assert.ok(samePartnerRow);
    await act(async () => { samePartnerRow.click(); });
    await settle();
    assert.equal(compactTrigger.getAttribute('aria-expanded'), 'false', 're-selecting the current Partner closes compact Contacts drawer');
  } finally {
    await act(async () => {
      root.unmount();
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    client.clear();
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

test('ContactsPage lazy-loads partner inventory, agent references, unmatched resolutions, and friends by active side', async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLFormElement: dom.window.HTMLFormElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    KeyboardEvent: dom.window.KeyboardEvent,
    getComputedStyle: dom.window.getComputedStyle,
    ResizeObserver: Observer,
    IntersectionObserver: Observer,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { initI18n, changeLocale, productionDesktopI18n } = await import('../src/shell/renderer/i18n/index.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { RealmHumanChatDataProvider } = await import('../src/shell/renderer/features/chat/data/realm-human-chat-data-context.js');
  const { RealmSocialDataProvider } = await import('../src/shell/renderer/features/social/data/realm-social-data-context.js');
  const { ChatUploadPlaceholderProvider } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-context.js');
  const { createChatUploadPlaceholderStore } = await import('../src/shell/renderer/features/turns/chat-upload-placeholder-store.js');
  const { DesktopI18nResourceProvider } = await import('../src/shell/renderer/i18n/i18n-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { SystemEntryProviderContext } = await import('../src/shell/renderer/features/system-entry/system-entry-context.js');
  const { ContactsPage } = await import('../src/shell/renderer/features/chat/contacts-page.js');
  const { NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE } = await import('@nimiplatform/sdk/app');

  await initI18n();
  await changeLocale('en');

  const accountId = 'account-lazy';
  const partnerRefA = 'local-agent:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const partnerRefB = 'local-agent:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const makeHarness = async (options: {
    initialDestination: Record<string, unknown>;
    recentRecords?: Array<Record<string, unknown>>;
  }) => {
    const counts = {
      listFriends: 0,
      listReferences: 0,
      listAgents: 0,
      resolveReference: 0,
    };
    const store = createAppStore();
    store.setState({
      auth: {
        status: 'authenticated',
        sequence: '1',
        reasonCode: 0,
        accountReasonCode: 0,
        authorizationRevision: 'rev-1',
        user: { id: accountId },
      },
    });
    await store.navigation.replace(options.initialDestination as never);

    const realm = {
      generated: {
        listMyFriendsWithDetails: async () => {
          counts.listFriends += 1;
          return { items: [], nextCursor: null, total: 0 };
        },
        getMyPendingFriendRequests: async () => ({ items: [], nextCursor: null, total: 0 }),
      },
      social: {
        getMyRelationshipWithUser: async () => ({
          userId: 'u',
          relationshipId: 'rel-u',
          state: 'active',
          blockedByMe: false,
          canMessage: true,
          canRequest: false,
        }),
      },
    };
    const sdk = {
      realm: () => realm,
      appProduct: () => ({
        agents: {
          listReferences: async () => {
            counts.listReferences += 1;
            return [{
              agentHandle: 'handle-a',
              activityAgentRef: 'activity-a',
              agentBinding: 'binding-a',
              displayName: 'Partner A',
              avatarUrl: null,
            }];
          },
        },
      }),
      accountProduct: () => ({
        agents: {
          listAgents: async () => {
            counts.listAgents += 1;
            return {
              agents: [
                { localAgentRef: partnerRefA, ownerUserId: accountId, runtimeSourceRef: 'src-a', displayName: 'Partner A', lifecycleStatus: AgentLifecycleStatus.ACTIVE },
                { localAgentRef: partnerRefB, ownerUserId: accountId, runtimeSourceRef: 'src-b', displayName: 'Partner B', lifecycleStatus: AgentLifecycleStatus.ACTIVE },
              ],
              nextPageToken: '',
            };
          },
          getAgent: async () => ({ agent: undefined }),
        },
      }),
      withRuntimeProtectedScopes: async (_scopes: string[], fn: (opts: Record<string, never>) => Promise<unknown>) => fn({}),
      resolveDesktopAgentReference: async ({ localAgentRef }: { localAgentRef: string }) => {
        counts.resolveReference += 1;
        return { reference: localAgentRef === partnerRefA ? { agentHandle: 'handle-a', avatarUrl: null } : null };
      },
    };
    const bindings = { sdk, app: { commands: {} } };
    const socialResource = { contacts: () => ({ friends: [] }) };
    const chatResource = {
      loadChatList: async () => ({ items: [], nextCursor: null }),
      startChatWithTarget: async (id: string) => ({ chatId: `thread-${id}` }),
    };
    const uploadPlaceholderStore = createChatUploadPlaceholderStore();
    const emptySnapshot = { status: 'ready' as const, records: [], hasMore: false, loadingMore: false, errorMessage: null };
    const systemEntry = {
      hostContext: null,
      homeVisible: true,
      projection: null,
      appActivity: {
        pending: emptySnapshot,
        recent: { ...emptySnapshot, records: (options.recentRecords ?? []) as never[] },
        busy: {},
        notices: {},
        open: () => {},
        markRead: () => {},
        retry: () => {},
        loadMore: () => {},
      },
      recentPartners: [],
      ai: null,
      refresh: async () => {},
      openAIActivity: async () => {},
    };

    const container = dom.window.document.getElementById('root')!;
    const root = createRoot(container);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <AppStoreProvider store={store}>
            <DesktopRendererBindingProvider bindings={bindings as never}>
              <ChatUploadPlaceholderProvider store={uploadPlaceholderStore}>
                <RealmHumanChatDataProvider resource={chatResource as never}>
                  <RealmSocialDataProvider resource={socialResource as never}>
                    <DesktopI18nResourceProvider resource={productionDesktopI18n}>
                      <DesktopMotionProvider>
                        <TooltipProvider>
                          <SystemEntryProviderContext.Provider value={systemEntry}>
                            <ContactsPage />
                          </SystemEntryProviderContext.Provider>
                        </TooltipProvider>
                      </DesktopMotionProvider>
                    </DesktopI18nResourceProvider>
                  </RealmSocialDataProvider>
                </RealmHumanChatDataProvider>
              </ChatUploadPlaceholderProvider>
            </DesktopRendererBindingProvider>
          </AppStoreProvider>
        </QueryClientProvider>,
      );
    });
    await settle();
    return {
      counts,
      settle,
      cleanup: async () => {
        await act(async () => {
          root.unmount();
          await new Promise(resolve => setTimeout(resolve, 20));
        });
        client.clear();
        store.navigation.dispose();
      },
    };
  };

  try {
    // 1. Default Friends side with no unread companion replies: loads friends, 0 Runtime agent / inventory / resolve calls.
    const friendsSide = await makeHarness({ initialDestination: { id: 'contacts' } });
    try {
      assert.equal(friendsSide.counts.listFriends, 1);
      assert.equal(friendsSide.counts.listAgents, 0);
      assert.equal(friendsSide.counts.listReferences, 0);
      assert.equal(friendsSide.counts.resolveReference, 0);

      // Switching to Companion side lazily triggers partnerInventory, references, and unmatched resolveDesktopAgentReference.
      const companionTab = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="chat-side-companion"]');
      assert.ok(companionTab);
      await act(async () => { companionTab.click(); });
      await friendsSide.settle();
      await friendsSide.settle();
      assert.equal(friendsSide.counts.listAgents, 1);
      assert.equal(friendsSide.counts.listReferences, 1);
      assert.ok(friendsSide.counts.resolveReference >= 1);
    } finally {
      await friendsSide.cleanup();
    }

    // 2. Unread companion activity loads references for the tab indicator without fetching the full inventory.
    const unreadDot = await makeHarness({
      initialDestination: { id: 'contacts' },
      recentRecords: [{
        activityId: 'act-1',
        changeSequence: '1',
        kind: 'notice',
        type: NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE,
        occurredAt: '2026-12-05T09:00:00Z',
        source: { kind: 'runtime-agent', appId: null, displayName: 'Partner A' },
        agent: { agentRef: 'activity-a', displayName: 'Partner A' },
        userView: { unread: true },
      }],
    });
    try {
      assert.equal(unreadDot.counts.listFriends, 1);
      assert.equal(unreadDot.counts.listReferences, 1);
      assert.equal(unreadDot.counts.listAgents, 0);
      assert.equal(unreadDot.counts.resolveReference, 0);
      const companionTabWithUnread = dom.window.document.querySelector('[data-testid="chat-side-companion"]');
      assert.ok(
        companionTabWithUnread?.querySelector('[data-testid="chat-side-companion-unread"]')?.getAttribute('aria-hidden') === 'true',
        'AI partners tab shows decorative unread dot with aria-hidden="true"',
      );
      assert.equal(
        companionTabWithUnread?.querySelector('[role="status"]'),
        null,
        'tab button must not nest role="status" inside role="tab"',
      );
      assert.ok(
        companionTabWithUnread?.getAttribute('aria-label')?.includes('·'),
        'AI partners tab exposes unread info on the tab accessible name',
      );
    } finally {
      await unreadDot.cleanup();
    }

    // 3. Direct Companion side entry: 0 listMyFriendsWithDetails calls until switching to Friends.
    const companionSide = await makeHarness({ initialDestination: { id: 'contacts', conversationFilter: 'partner' } });
    try {
      assert.equal(companionSide.counts.listFriends, 0);
      assert.equal(companionSide.counts.listAgents, 1);
      assert.equal(companionSide.counts.listReferences, 1);

      const humanTab = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="chat-side-human"]');
      assert.ok(humanTab);
      await act(async () => { humanTab.click(); });
      await companionSide.settle();
      assert.equal(companionSide.counts.listFriends, 1);
    } finally {
      await companionSide.cleanup();
    }
  } finally {
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

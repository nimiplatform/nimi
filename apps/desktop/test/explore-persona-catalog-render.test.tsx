import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

function setupDom() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    getComputedStyle: dom.window.getComputedStyle,
    IntersectionObserver: Observer,
    ResizeObserver: Observer,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  return {
    dom,
    restore() {
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('character discovery stays in Worlds and pages world choices within the selected topic via searchable popover', async () => {
  const env = setupDom();
  const { dom } = env;
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { WorldFollowStoreProvider } = await import('../src/shell/renderer/features/world/world-follow-store-context.js');
  const { ExplorePanel } = await import('../src/shell/renderer/features/explore/explore-panel.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  await changeLocale('en');
  const emptyFollowSnapshot = Object.freeze({ ids: Object.freeze([] as string[]), set: new Set<string>(), error: null });
  const followStore = {
    emptySnapshot: emptyFollowSnapshot,
    getSnapshot: () => emptyFollowSnapshot,
    toggle: () => false,
    subscribe: () => () => {},
    dispose: () => {},
  };
  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  await store.navigation.push({ id: 'explore', exploreSearchKind: 'characters' });
  store.getState().setBootstrapReady(true);
  const worlds = Array.from({ length: 91 }, (_, index) => ({
    id: `world-${index + 1}`, name: `World ${index + 1}`, summary: 'A public world', type: 'CREATOR', visibility: 'public',
    topicIds: index >= 50 ? ['comedy'] : [], media: {}, stats: {}, entityKinds: [], relationshipTypes: [],
    time: { mode: 'static' }, createdAt: '2026-01-01', updatedAt: '2026-01-01',
  }));
  const characterRequests: { topicId?: string; worldId?: string }[] = [];
  const worldPublic = {
    worldPublicControllerListWorldTopics: async () => [{ id: 'comedy', title: '轻喜剧', titleEn: 'Comedy' }],
    worldPublicControllerListWorldCatalog: async ({ query }: { query: { topicId?: string; q?: string; cursor?: string; limit: number } }) => {
      const { topicId } = query;
      const rows = worlds.filter(world => (!topicId || world.topicIds.includes(topicId)) && world.name.includes(query.q ?? ''));
      const start = Number(query.cursor ?? 0);
      const items = rows.slice(start, start + query.limit);
      const hasMore = start + items.length < rows.length;
      return { items, hasMore, nextCursor: hasMore ? String(start + items.length) : null, totalCount: rows.length };
    },
    worldPublicControllerListCharacterCatalog: async ({ query }: { query: typeof characterRequests[number] }) => {
      characterRequests.push(query);
      return { items: [], nextCursor: null, hasMore: false, totalCount: 0 };
    },
  };
  const realm = () => ({ worldPublic });
  const bindings = { sdk: { realm, socialData: { callApi: (read: (api: ReturnType<typeof realm>) => unknown) => read(realm()), emitDataError() {} } } } as never;
  const client = new QueryClient();
  const root = createRoot(dom.window.document.getElementById('root')!);
  const document = dom.window.document;
  const waitFor = async (condition: () => boolean) => {
    for (let attempt = 0; attempt < 200 && !condition(); attempt++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    }
    assert.ok(condition());
  };
  const worldTrigger = () => document.querySelector<HTMLButtonElement>('[data-testid="explore-character-world-filter"]');
  const worldOption = (id: string) => document.querySelector<HTMLButtonElement>(`[data-world-option-id="${id}"]`);

  try {
    await act(async () => root.render(<QueryClientProvider client={client}><AppStoreProvider store={store}>
      <WorldFollowStoreProvider store={followStore}><DesktopRendererBindingProvider bindings={bindings}><ExplorePanel activeSection="worlds" searchText=""
        onSectionChange={() => {}} onSearchTextChange={() => {}} /></DesktopRendererBindingProvider></WorldFollowStoreProvider>
    </AppStoreProvider></QueryClientProvider>));
    assert.deepEqual(
      [...document.querySelectorAll('[role="tab"]')].map(tab => [tab.textContent, tab.getAttribute('aria-selected')]),
      [['Worlds', 'false'], ['Discover partners', 'true']],
    );
    assert.ok(document.querySelector('[data-testid="panel:explore"][data-stage-layout="content-only"]'));
    const charSearchClass = document.querySelector<HTMLElement>('.world-atlas-header-combined .world-atlas-search')?.className;
    assert.ok(charSearchClass, 'character discovery renders unified explore header search');

    await waitFor(() => !!worldTrigger());
    await act(async () => worldTrigger()!.click());
    await waitFor(() => !!worldOption('world-1'));
    assert.equal(worldOption('world-51'), null);
    assert.equal(document.querySelector('[data-testid="explore-character-world-popover"] .overflow-y-auto'), null);

    const loadMoreBtn = [...document.querySelectorAll('button')].find(button => button.textContent === 'Load more worlds');
    assert.ok(loadMoreBtn);
    await act(async () => loadMoreBtn.click());
    await waitFor(() => !!worldOption('world-51'));
    await act(async () => {
      document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await waitFor(() => document.activeElement === worldTrigger());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-topic-id="comedy"]')!.click());

    // World 91 is beyond the first page of this topic.
    await act(async () => worldTrigger()!.click());
    await waitFor(() => !!worldOption('world-51'));
    assert.equal(worldOption('world-1'), null);
    assert.equal(worldOption('world-91'), null);

    const search = document.querySelector<HTMLInputElement>('[data-testid="explore-character-world-search"]')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(search, 'World 91');
      search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await waitFor(() => !!worldOption('world-91'));
    assert.equal(worldOption('world-51'), null);

    await act(async () => worldOption('world-91')!.click());
    await waitFor(() => characterRequests.at(-1)?.worldId === 'world-91');
    assert.deepEqual(characterRequests.at(-1), { worldId: 'world-91', topicId: 'comedy', limit: 24 });
    await waitFor(() => document.activeElement === worldTrigger());
    assert.match(worldTrigger()!.getAttribute('aria-label')!, /World 91/);

    // Switching back to Worlds tab deactivates Discover partners and activates Worlds.
    const worldsTab = document.querySelector<HTMLButtonElement>('[data-testid="explore-section-tab-worlds"]');
    assert.ok(worldsTab);
    await act(async () => worldsTab.click());
    assert.equal(store.navigation.getSnapshot().current.destination.exploreSection, 'worlds');
    assert.equal(store.navigation.getSnapshot().current.destination.exploreSearchKind, undefined);
    assert.deepEqual(
      [...document.querySelectorAll('[role="tab"]')].map(tab => [tab.textContent, tab.getAttribute('aria-selected')]),
      [['Worlds', 'true'], ['Discover partners', 'false']],
    );
    const worldsSearchClass = document.querySelector<HTMLElement>('.world-atlas-header-combined .world-atlas-search')?.className;
    assert.equal(worldsSearchClass, charSearchClass, 'toggling Worlds <-> Characters keeps identical search field styling');
  } finally {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
    await act(async () => root.unmount());
    client.clear();
    env.restore();
  }
});

test('character discovery renders single-row topics rail, random encounter strip, and masonry full-bleed cards', async () => {
  const env = setupDom();
  const { dom } = env;
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { WorldFollowStoreProvider } = await import('../src/shell/renderer/features/world/world-follow-store-context.js');
  const { ExplorePanel } = await import('../src/shell/renderer/features/explore/explore-panel.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  await changeLocale('en');
  const emptyFollowSnapshot = Object.freeze({ ids: Object.freeze([] as string[]), set: new Set<string>(), error: null });
  const followStore = {
    emptySnapshot: emptyFollowSnapshot,
    getSnapshot: () => emptyFollowSnapshot,
    toggle: () => false,
    subscribe: () => () => {},
    dispose: () => {},
  };
  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  await store.navigation.push({ id: 'explore', exploreSearchKind: 'characters' });
  store.getState().setBootstrapReady(true);

  const hash = 'a'.repeat(64);
  const catalogItems = [
    {
      id: 'char-1',
      sourceRef: { kind: 'worldCharacter', id: 'char-1', worldId: 'w-1', worldEntityRef: { kind: 'worldEntity', worldId: 'w-1', entityId: 'e-1' }, sourceHash: hash },
      displayName: 'Chi Wanzhao',
      summary: 'A free-spirited flutist wandering spring hills.',
      role: 'Flutist',
      worldName: 'Spring Breeze: Lantern Harbor',
      avatarMedia: null,
      avatarUrl: null,
      portraitMedia: null,
      portraitUrl: 'https://assets-preview.nimi.ai/p1.webp',
      voiceSampleUrl: 'https://assets-preview.nimi.ai/v1.mp3',
      relation: { state: 'connectable' },
    },
    {
      id: 'char-2',
      sourceRef: { kind: 'worldCharacter', id: 'char-2', worldId: 'w-2', worldEntityRef: { kind: 'worldEntity', worldId: 'w-2', entityId: 'e-2' }, sourceHash: hash },
      displayName: 'Lan E',
      summary: 'Steady deep-sea ecological observer.',
      role: null,
      worldName: 'Deepblue Stations',
      avatarMedia: null,
      avatarUrl: 'https://assets-preview.nimi.ai/a2.webp',
      portraitMedia: null,
      portraitUrl: null,
      voiceSampleUrl: null,
      relation: { state: 'connectable' },
    },
  ];
  const firstCharacter = catalogItems[0]!;
  for (const number of [3, 4, 5]) {
    const id = `char-${number}`;
    catalogItems.push({
      ...firstCharacter,
      id,
      displayName: `Traveler ${number}`,
      sourceRef: {
        ...firstCharacter.sourceRef,
        id,
        worldEntityRef: { ...firstCharacter.sourceRef.worldEntityRef, entityId: `e-${number}` },
      },
    });
  }

  const worldPublic = {
    worldPublicControllerListWorldTopics: async () => [
      { id: 'history', title: '历史', titleEn: 'History' },
      { id: 'fantasy', title: '奇幻', titleEn: 'Fantasy' },
      { id: 'future', title: '未来', titleEn: 'Future horizons' },
    ],
    worldPublicControllerListWorldCatalog: async () => ({
      items: [
        {
          id: 'w-1', name: 'Spring Breeze: Lantern Harbor', summary: 'A spring world', type: 'CREATOR', visibility: 'public',
          topicIds: ['fantasy'], media: {}, stats: {}, entityKinds: [], relationshipTypes: [],
          time: { mode: 'static' }, createdAt: '2026-01-01', updatedAt: '2026-01-01',
        },
      ],
      hasMore: false,
      nextCursor: null,
      totalCount: 1,
    }),
    worldPublicControllerListCharacterCatalog: async ({ query }: { query: { worldId?: string } }) => {
      const items = query.worldId ? catalogItems.filter(item => item.sourceRef.worldId === query.worldId) : catalogItems;
      return { items, nextCursor: null, hasMore: false, totalCount: items.length };
    },
  };
  const realm = () => ({ worldPublic });
  const bindings = { sdk: { realm, socialData: { callApi: (read: (api: ReturnType<typeof realm>) => unknown) => read(realm()), emitDataError() {} } } } as never;
  const client = new QueryClient();
  const root = createRoot(dom.window.document.getElementById('root')!);
  const document = dom.window.document;
  const waitFor = async (condition: () => boolean) => {
    for (let attempt = 0; attempt < 50 && !condition(); attempt++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    }
    assert.ok(condition());
  };

  try {
    await act(async () => root.render(<QueryClientProvider client={client}><AppStoreProvider store={store}>
      <WorldFollowStoreProvider store={followStore}><DesktopRendererBindingProvider bindings={bindings}><ExplorePanel activeSection="worlds" searchText=""
        onSectionChange={() => {}} onSearchTextChange={() => {}} /></DesktopRendererBindingProvider></WorldFollowStoreProvider>
    </AppStoreProvider></QueryClientProvider>));

    await waitFor(() => !!document.querySelector('[data-testid="explore-character-results"]'));

    // Topics rail stays single-row (flex-nowrap + overflow-x-auto)
    const topicsNav = document.querySelector<HTMLElement>('[data-testid="explore-character-topic-filters"]');
    assert.ok(topicsNav);
    assert.ok(topicsNav.className.includes('flex-nowrap'), 'topics rail should stay single row');

    // Masonry gallery renders minimal 2-line poster cards with icon-only voice button and hover-reveal short world pill
    const results = document.querySelector<HTMLElement>('[data-testid="explore-character-results"]');
    assert.ok(results);
    const cards = [...results.querySelectorAll('article')];
    assert.equal(cards.length, catalogItems.length);
    for (const [index, character] of catalogItems.entries()) {
      assert.ok(cards[index]?.querySelector('button')?.textContent?.includes(character.displayName),
        'poster buttons follow catalog order across masonry columns');
    }
    assert.equal(cards[0]!.querySelector('[data-testid="character-poster-subtitle"]')?.textContent?.trim(), 'Flutist');
    assert.equal(cards[0]!.textContent?.includes('A free-spirited flutist wandering spring hills.'), false);
    const firstWorldPill = cards[0]!.querySelector<HTMLElement>('[data-testid="character-poster-world-pill"]');
    assert.equal(firstWorldPill?.textContent?.trim(), 'Spring Breeze');
    assert.equal(firstWorldPill?.getAttribute('title'), 'Spring Breeze: Lantern Harbor');
    // Without a role, card subtitle falls back to summary
    assert.equal(cards[1]!.querySelector('[data-testid="character-poster-subtitle"]')?.textContent?.trim(), 'Steady deep-sea ecological observer.');
    const voiceBtn = results.querySelector<HTMLButtonElement>('[data-testid="character-voice-preview-button"]');
    assert.ok(voiceBtn);
    assert.equal(voiceBtn.textContent?.trim(), '', 'card overlay voice preview stays icon-only');

    // Encounter strip renders in browse mode, transforms into spotlight card on pick, can shuffle in place and dismiss
    const randomBtn = document.querySelector<HTMLButtonElement>('[data-testid="explore-random-encounter-button"]');
    assert.ok(randomBtn);
    await act(async () => randomBtn.click());
    const encounterCard = document.querySelector<HTMLElement>('[data-testid="explore-random-encounter-card"]');
    assert.ok(encounterCard);
    const shuffleInCardBtn = encounterCard.querySelector<HTMLButtonElement>('[data-testid="explore-random-encounter-button"]');
    assert.ok(shuffleInCardBtn, 'expanded encounter card should expose in-place shuffle action');
    const firstPickedText = encounterCard.textContent;
    await act(async () => shuffleInCardBtn.click());
    assert.notEqual(encounterCard.textContent, firstPickedText, 'in-place shuffle should switch to another character');
    const dismissBtn = encounterCard.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    assert.ok(dismissBtn);
    await act(async () => dismissBtn.click());
    assert.equal(document.querySelector('[data-testid="explore-random-encounter-card"]'), null);
    assert.ok(document.querySelector('[data-testid="explore-random-encounter-button"]'));

    // Filtering by a specific world hides the redundant world pill on cards
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="explore-character-world-filter"]')!.click());
    await waitFor(() => !!document.querySelector('[data-world-option-id="w-1"]'));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-world-option-id="w-1"]')!.click());
    await waitFor(() => (
      document.querySelectorAll('[data-testid="explore-character-results"] article').length === 4
      && document.querySelectorAll('[data-testid="character-poster-world-pill"]').length === 0
      && Boolean(document.querySelector('[data-testid="explore-character-reset-filters"]'))
    ));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="explore-character-reset-filters"]')!.click());
    await waitFor(() => document.querySelectorAll('[data-testid="character-poster-world-pill"]').length === catalogItems.length);

    // Selecting a topic hides the browse-only encounter strip and shows reset filters control
    await act(async () => document.querySelector<HTMLButtonElement>('[data-topic-id="fantasy"]')!.click());
    await waitFor(() => !!document.querySelector('[data-testid="explore-character-reset-filters"]'));
    assert.equal(document.querySelector('[data-testid="explore-encounter-strip"]'), null);

    // Resetting filters restores browse mode encounter strip
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="explore-character-reset-filters"]')!.click());
    await waitFor(() => !!document.querySelector('[data-testid="explore-encounter-strip"]'));

    // Opening picked random encounter navigates to canonical source-detail
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="explore-random-encounter-button"]')!.click());
    await waitFor(() => !!document.querySelector('[data-testid="explore-random-encounter-open"]'));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="explore-random-encounter-open"]')!.click());
    assert.equal(store.navigation.getSnapshot().current.destination.id, 'source-detail');
  } finally {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); });
    await act(async () => root.unmount());
    client.clear();
    env.restore();
  }
});

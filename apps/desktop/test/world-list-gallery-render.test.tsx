import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { changeLocale, initI18n } from '../src/shell/renderer/i18n';
import { AppStoreProvider } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';
import { createHomeNavigation } from '../src/shell/renderer/app-shell/providers/home-navigation.js';
import { WorldCatalogContent, type WorldCatalogPaging } from '../src/shell/renderer/features/world/world-list.js';
import { ExploreSectionNav, ExploreProvider } from '@nimiplatform/home-shell-ui/explore';
import { WorldAlbumCard, WorldAtlasHero, WorldDiscoveryCard } from '@nimiplatform/home-shell-ui/explore';
import type { WorldListItem } from '../src/shell/renderer/features/world/world-list-model.js';
import { WORLD_ATLAS_LEAD_WORLD_IDS, WORLD_DISCOVERY_OPENING_IDS, WORLD_DISCOVERY_DEFERRED_IDS } from '@nimiplatform/home-shell-ui/explore';

(globalThis as { React?: typeof React }).React = React;
const world: WorldListItem = {
  id: 'world-tang-literati',
  name: '唐代文人世界',
  description: '唐代文人交游与学术资料世界。',
  tagline: null,
  motto: null,
  overview: null,
  contentRating: null,
  genre: '历史生活',
  themes: ['草堂'],
  era: '唐',
  iconUrl: null,
  bannerUrl: null,
  highlightUrls: [],
  type: 'CREATOR',
  status: 'DISCOVERABLE',
  visibility: 'public',
  entityKinds: [],
  relationshipTypes: [],
  level: 1,
  levelUpdatedAt: null,
  entityCount: 0,
  relationshipCount: 0,
  characterCount: 80,
  personaCharacterCount: 0,
  sceneCount: 0,
  systemCount: 0,
  timelineEventCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  creatorId: null,
  freezeReason: null,
  scoreA: 0,
  scoreC: 0,
  scoreE: 0,
  scoreEwma: 0,
  scoreQ: 0,
  computed: {
    time: { mode: 'static', label: '乾元三年·春', currentWorldTime: null },
    languages: {
      primary: null,
      common: [],
    },
    entry: {
      recommendedCharacters: [],
    },
    score: {
      scoreEwma: 0,
    },
    featuredCharacterCount: 0,
  },
};


const store = createAppStore();
const paging: WorldCatalogPaging = { totalCount: 137, hasMore: true, loadingMore: false, loadMoreFailed: false, offlineIncomplete: false, onLoadMore() {} };
const render = (overrides: Partial<WorldCatalogPaging> = {}, worlds = [world], query = '') => new JSDOM(renderToStaticMarkup(
  <AppStoreProvider store={store}><WorldCatalogContent worlds={worlds} paging={{ ...paging, ...overrides }} searchQuery={query} /></AppStoreProvider>,
)).window.document;
test.before(async () => { await initI18n(); await changeLocale('zh'); });

test('world gallery shows typed summaries and keeps the server total separate from loaded worlds', () => {
  const document = render();
  assert.equal(document.querySelectorAll('[data-testid="world-discovery-card"]').length, 1);
  assert.ok(document.body.textContent?.includes('137 个世界'));
  assert.ok(document.body.textContent?.includes('唐代文人世界'));
  assert.ok(document.querySelector('button[aria-label="探索唐代文人世界"]'));
  assert.ok(document.querySelector('[data-testid="world-catalog-load-more"]'));
  assert.equal(document.querySelector('[data-testid="world-catalog-load-more"] button')?.textContent, '加载更多');
  assert.equal(document.querySelector('[data-testid="world-detail-discovery"]'), null);
});

test('world pagination observes its scroll viewport, loads once per page, and pauses on errors or offline', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  let viewportHeight = 640;
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', {
    get(this: HTMLElement) { return this.classList.contains('world-atlas-viewport') ? viewportHeight : 0; },
  });
  const observers: Observer[] = [];
  class Observer {
    target: Element | null = null;
    disconnected = false;
    constructor(readonly callback: IntersectionObserverCallback, readonly options: IntersectionObserverInit) {}
    observe(target: Element) {
      this.target = target;
      if (target.getAttribute('data-testid') === 'world-catalog-load-more') observers.push(this);
    }
    unobserve(target: Element) { if (this.target === target) this.target = null; }
    disconnect() { this.disconnected = true; }
    notify(isIntersecting: boolean) {
      this.callback([{ isIntersecting, target: this.target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
  }
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IntersectionObserver: Observer, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  let calls = 0;
  const draw = async (overrides: Partial<WorldCatalogPaging> = {}, query = '') => {
    await act(async () => { root.render(<AppStoreProvider store={store}><WorldCatalogContent worlds={[world]}
      searchQuery={query} paging={{ ...paging, onLoadMore: () => { calls++; }, ...overrides }} /></AppStoreProvider>); });
  };
  try {
    await draw();
    const first = observers.at(-1)!;
    assert.ok(first.options.root instanceof dom.window.HTMLElement);
    assert.ok((first.options.root as Element).contains(first.target));
    assert.equal(first.options.rootMargin, '0px 0px 640px 0px');
    assert.equal(first.target, dom.window.document.querySelector('[data-testid="world-catalog-load-more"]'));
    await act(async () => { first.notify(false); });
    assert.equal(calls, 0, 'a distant list end does not fetch');
    await act(async () => { first.notify(true); first.notify(true); });
    assert.equal(calls, 1, 'repeated notifications cannot duplicate the page request');
    await draw();
    assert.equal(observers.at(-1), first, 'an unrelated render does not rearm a pending request');
    await draw({ loadingMore: true });
    assert.equal(first.disconnected, true);
    assert.equal(dom.window.document.querySelector('[aria-busy="true"]')?.textContent, '正在加载世界...');
    await draw({ loadMoreFailed: true });
    assert.equal(observers.length, 1, 'failure stops automatic retries');
    const retry = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="world-catalog-load-more"] button');
    assert.ok(retry);
    await act(async () => { retry.click(); });
    assert.equal(calls, 2);
    await draw({ loadingMore: true });
    viewportHeight = 480;
    await draw();
    const second = observers.at(-1)!;
    assert.equal(second.options.rootMargin, '0px 0px 480px 0px');
    assert.notEqual(second, first, 'the next accepted page rearms observation, including an underfilled viewport');
    await act(async () => { second.notify(true); });
    assert.equal(calls, 3);
    await draw({ offlineIncomplete: true });
    const offlineCount = observers.length;
    assert.equal(dom.window.document.querySelector('[data-testid="world-catalog-load-more"]'), null);
    await draw({ offlineIncomplete: true });
    assert.equal(observers.length, offlineCount);
    await draw();
    assert.equal(observers.length, offlineCount + 1, 'reconnection resumes pagination');
    await draw({}, 'new search');
    const searchObserver = observers.at(-1)!;
    await act(async () => { searchObserver.notify(true); });
    assert.equal(calls, 4, 'a changed search observes its own list end');
    await draw({ hasMore: false });
    assert.equal(searchObserver.disconnected, true);
    assert.equal(dom.window.document.querySelector('[data-testid="world-catalog-load-more"]'), null);
    await act(async () => { searchObserver.notify(true); });
    assert.equal(calls, 4, 'stale observer callbacks cannot fetch after completion');
  } finally {
    await act(async () => { root.unmount(); }); dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('world gallery combines section tabs, count, search and partner discovery in one header', () => {
  const document = new JSDOM(renderToStaticMarkup(
    <AppStoreProvider store={store}><WorldCatalogContent
      worlds={[world]} paging={paging}
      headerLeading={<ExploreSectionNav active="worlds" onSelect={() => {}} />}
      headerTrailing={<button>发现伙伴</button>}
    /></AppStoreProvider>,
  )).window.document;
  const header = document.querySelector('.world-atlas-header-combined');
  assert.ok(header?.querySelector('[data-testid="explore-section-nav"]'));
  assert.equal(header?.querySelector('.world-atlas-count')?.textContent, '137 个世界');
  assert.ok(header?.querySelector('input'));
  assert.equal(header?.querySelector('h1'), null);
  assert.equal(header?.querySelector('.world-atlas-tools')?.lastElementChild?.textContent, '发现伙伴');
});

test('world layouts preserve reviewed copy including taglines on discovery cards and hero CTA', () => {
  const reviewedWorld = {
    ...world,
    name: '拆了演武场赔不起，我和宿敌连夜组队抢奖金',
    tagline: '第18次约架拆了军校最豪华的演武场，背上五百万巨债的你和死对头姜燎被迫绑死组队，拉上毒舌改装师程野，开启一边打爆全国联赛抢奖金、一边抠门算账的疯狗夺冠路！',
    topicIds: ['arena', 'comedy'],
  };
  const topics = [
    { id: 'arena', title: '热血竞技', titleEn: 'Arena' },
    { id: 'comedy', title: '脑洞轻喜', titleEn: 'Comedy' },
  ];
  for (const layout of [
    <WorldAtlasHero worlds={[reviewedWorld]} topics={topics} />,
    <WorldAlbumCard world={reviewedWorld} topics={topics} />,
    <WorldDiscoveryCard world={reviewedWorld} topics={topics} />,
  ]) {
    const document = new JSDOM(renderToStaticMarkup(<ExploreProvider locale="zh" worldTarget={() => ({ open: () => {} })}>{layout}</ExploreProvider>)).window.document;
    assert.equal(document.querySelector('h2, h3')?.textContent, reviewedWorld.name);
    assert.deepEqual(Array.from(document.querySelectorAll('p')).map(node => node.textContent), [reviewedWorld.tagline]);
    assert.ok(document.body.textContent?.includes('热血竞技'));
    assert.ok(document.body.textContent?.includes('80 位角色'));
  }
  const heroDocument = new JSDOM(renderToStaticMarkup(<ExploreProvider locale="zh" worldTarget={() => ({ open: () => {} })}><WorldAtlasHero worlds={[reviewedWorld]} topics={topics} /></ExploreProvider>)).window.document;
  assert.ok(heroDocument.querySelector('[data-testid="world-atlas-hero-cta"]'), 'hero shows explicit entry CTA');
  const searchDocument = render({}, [world], '唐');
  assert.equal(searchDocument.querySelector('.world-album-caption p')?.textContent, world.description);
});

test('world gallery preserves returned order and does not filter loaded rows again', () => {
  const document = render({}, [{ ...world, id: 'world-b', name: '另一个世界' }, world], '唐');
  assert.deepEqual(Array.from(document.querySelectorAll('h2[title]')).map((heading) => heading.textContent), ['另一个世界', world.name]);
  assert.equal(document.querySelector('input')?.value, '唐');
});

test('offline incomplete catalog states its limit and does not expose another page', () => {
  const document = render({ offlineIncomplete: true });
  assert.ok(document.body.textContent?.includes('结果不完整'));
  assert.equal(document.querySelector('[data-testid="world-catalog-load-more"]'), null);
});

test('topic filters remain available during loading and errors without showing old worlds', () => {
  for (const state of [{ loading: true }, { error: true }]) {
    const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
      worlds={[world]} paging={paging} {...state}
      topics={[{ id: 'history', title: '历史长卷', titleEn: 'History' }]} topicId="history" onTopicChange={() => {}}
    /></AppStoreProvider>)).window.document;
    assert.ok(document.querySelector('nav[aria-label="专题"] button[aria-pressed="true"]'));
    assert.ok(document.querySelector('input'));
    assert.equal(document.querySelectorAll('[data-testid="world-discovery-card"]').length, 0);
  }
});

test('unassigned worlds remain in all worlds without inferred topic rows or invented covers', () => {
  const document = render();
  assert.equal(document.querySelector('.world-atlas-hero'), null);
  assert.equal(document.querySelector('.world-atlas-shelf'), null);
  assert.equal(document.querySelector('.world-discovery-card img'), null);
  assert.equal(document.querySelectorAll('[data-testid="world-discovery-card"]').length, 1);
});

test('hero uses covered creator worlds while keeping the main world in the catalog', () => {
  const document = render({}, [{ ...world, id: 'main', type: 'OASIS', bannerUrl: 'https://example.com/main.png' }, { ...world, bannerUrl: 'https://example.com/real-cover.png' }]);
  assert.equal(document.querySelector('.world-atlas-hero h2')?.textContent, world.name);
  assert.equal(document.querySelector('.world-atlas-hero img')?.getAttribute('src'), 'https://example.com/real-cover.png');
  assert.equal(document.querySelectorAll('[data-testid="world-discovery-card"]').length, 1);
  assert.equal(document.querySelector('[aria-label="下一个世界"]'), null);
});

test('search results omit the hero', () => {
  const document = render({}, [{ ...world, bannerUrl: 'https://example.com/real-cover.png' }], '唐');
  assert.equal(document.querySelector('.world-atlas-hero'), null);
  assert.equal(document.querySelectorAll('[data-testid="world-discovery-card"]').length, 1);
});

test('discovery removes only spotlight worlds from exploration', () => {
  const worlds = [
    { ...world, id: 'main', type: 'OASIS', bannerUrl: 'https://example.com/main.png' },
    { ...world, id: 'uncovered' },
    ...['first', 'second', 'third'].map(id => ({ ...world, id, name: id, bannerUrl: `https://example.com/${id}.png`, tagline: `Introduction to ${id}` })),
  ];
  const document = render({}, worlds);
  assert.deepEqual(Array.from(document.querySelectorAll('.world-discovery-grid h3')).map(node => node.textContent), worlds.slice(0, 2).map(item => item.name));
  assert.equal(document.querySelector('.world-discovery-grid p')?.textContent, world.description);
  assert.equal(document.querySelector('section[aria-label="为你精选的世界"]'), null);
  assert.ok(document.querySelector('section[aria-label="探索更多世界"]'));
});

test('spotlight leads resolve outside the first page and stay out of exploration after pagination', () => {
  const leads = WORLD_ATLAS_LEAD_WORLD_IDS.map(id => ({ ...world, id, name: id, bannerUrl: `https://example.com/${id}.png` }));
  const catalog = Array.from({ length: 8 }, (_, index) => ({ ...world, id: `catalog-${index}`, name: `Catalog ${index}`, bannerUrl: `https://example.com/${index}.png` }));
  for (const worlds of [catalog, [...catalog, ...leads]]) {
    const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
      worlds={worlds} leadWorlds={[...leads].reverse()} paging={paging}
    /></AppStoreProvider>)).window.document;
    assert.deepEqual(Array.from(document.querySelectorAll('.world-atlas-hero-dots button')).map(node => node.getAttribute('aria-label')), leads.map(item => `查看${item.name}`));
    assert.equal(document.querySelector('.world-atlas-hero h2')?.textContent, leads[0]!.name);
    assert.deepEqual(Array.from(document.querySelectorAll('.world-discovery-grid h3')).map(node => node.textContent), catalog.map(item => item.name));
    assert.ok(document.querySelector('[data-testid="world-catalog-load-more"]'));
  }
});

test('reviewed populated illustrated worlds lead the grid before paging and appear only once after paging', () => {
  const leads = [...WORLD_ATLAS_LEAD_WORLD_IDS, ...WORLD_DISCOVERY_OPENING_IDS, ...WORLD_DISCOVERY_DEFERRED_IDS]
    .map(id => ({ ...world, id, name: id, bannerUrl: `https://example.com/${id}.png` }));
  const catalog = [{ ...world, id: 'catalog', name: 'Catalog' }];
  for (const worlds of [catalog, [...catalog, ...leads]]) {
    const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
      worlds={worlds} leadWorlds={[...leads].reverse()} paging={paging}
    /></AppStoreProvider>)).window.document;
    assert.deepEqual(Array.from(document.querySelectorAll('.world-discovery-grid h3')).map(node => node.textContent), [
      ...WORLD_DISCOVERY_OPENING_IDS, 'Catalog',
    ]);
    assert.equal(document.querySelectorAll('.world-atlas-hero-dots button').length, 5);
    assert.ok(document.body.textContent?.includes('137 个世界'));
  }
  for (const state of [{ searchQuery: 'query' }, { topicId: 'history' }, { favorites: true }]) {
    const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
      worlds={catalog} leadWorlds={leads} paging={paging} {...state}
    /></AppStoreProvider>)).window.document;
    assert.deepEqual(Array.from(document.querySelectorAll('.world-album-caption h2')).map(node => node.textContent), ['Catalog']);
  }
});

test('available catalog covers render while spotlight reads are pending or failed', () => {
  const worlds = Array.from({ length: 4 }, (_, index) => ({ ...world, id: `world-${index}`, name: `World ${index}`, bannerUrl: `https://example.com/${index}.png` }));
  for (const state of [{ spotlightLoading: true }, { spotlightError: true }]) {
    const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
      worlds={worlds} paging={paging} {...state}
    /></AppStoreProvider>)).window.document;
    assert.equal(document.querySelector('.world-atlas-hero h2')?.textContent, worlds[0]!.name);
    assert.equal(document.querySelectorAll('.world-atlas-hero-dots button').length, worlds.length);
    assert.equal(document.querySelectorAll('.world-discovery-grid h3').length, 0);
  }
});

test('a ready lead renders independently of pending or failed catalog and other leads', () => {
  const leadId = WORLD_ATLAS_LEAD_WORLD_IDS[1];
  for (const state of [{ loading: true, spotlightLoading: true }, { error: true, spotlightError: true }]) {
    const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
      worlds={[]} leadWorlds={[{ ...world, id: leadId, bannerUrl: 'https://example.com/ready.png' }]} paging={paging} {...state}
    /></AppStoreProvider>)).window.document;
    assert.equal(document.querySelector('.world-atlas-hero')?.getAttribute('data-world-id'), leadId);
    assert.equal(document.querySelector('.world-atlas-hero img')?.getAttribute('src'), 'https://example.com/ready.png');
  }
});

test('all 10 official world topics render distinct icons in the filter bar', async () => {
  const { WORLD_TOPIC_ICONS } = await import('@nimiplatform/home-shell-ui/explore');
  const expectedIds = ['history', 'everyday', 'fantasy', 'future', 'ecology', 'journey', 'mystery', 'romance', 'comedy', 'arena'] as const;
  const icons = expectedIds.map((id) => WORLD_TOPIC_ICONS[id]);
  assert.equal(new Set(icons).size, expectedIds.length, 'each of the 10 topics has its own distinct icon');
});

test('an unavailable spotlight without usable covers keeps its retry and the catalog', () => {
  const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
    worlds={[world]} paging={paging} spotlightError onRetrySpotlight={() => {}}
  /></AppStoreProvider>)).window.document;
  assert.equal(document.querySelector('.world-atlas-hero'), null);
  assert.ok(Array.from(document.querySelectorAll('button')).some(button => button.textContent === '刷新'));
  assert.equal(document.querySelector('.world-discovery-grid h3')?.textContent, world.name);
});

test('canonical world navigation restores the originating people query after source detail', async () => {
  const navigation = createHomeNavigation();
  await navigation.push({ id: 'world-detail', worldId: 'world-1', search: '采薇' });
  const sourceRef = { kind: 'worldCharacter' as const, id: 'character-1', worldId: 'world-1', worldEntityRef: { kind: 'worldEntity' as const, worldId: 'world-1', entityId: 'entity-1' }, sourceHash: 'a'.repeat(64) };
  assert.equal((await navigation.push({ id: 'source-detail', sourceRef })).status, 'committed');
  await navigation.back();
  assert.deepEqual(navigation.getSnapshot().current.destination, { id: 'world-detail', worldId: 'world-1', search: '采薇' });
});


test('world catalog navigation preserves its topic and independent search when returning from a world', async () => {
  const navigation = createHomeNavigation();
  await navigation.push({ id: 'explore', exploreSection: 'worlds', search: 'persona query', worldSearch: '富春', worldTopicId: 'history' });
  await navigation.push({ id: 'world-detail', worldId: 'world-1' });
  await navigation.back();
  assert.deepEqual(navigation.getSnapshot().current.destination, { id: 'explore', exploreSection: 'worlds', search: 'persona query', worldSearch: '富春', worldTopicId: 'history' });
});

test('favorites navigation preserves the collection and its search when returning from detail', async () => {
  const navigation = createHomeNavigation();
  await navigation.push({ id: 'explore', exploreSection: 'worlds', worldCollection: 'favorites', worldSearch: '唐' });
  await navigation.push({ id: 'world-detail', worldId: world.id });
  await navigation.back();
  assert.equal(navigation.getSnapshot().current.destination.worldCollection, 'favorites');
  assert.equal(navigation.getSnapshot().current.destination.worldSearch, '唐');
});

test('favorites show the saved world grid without discovery shelves and keep the collection selected', () => {
  const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
    worlds={[{ ...world, bannerUrl: 'https://example.com/cover.png' }]} paging={{ ...paging, totalCount: 1, hasMore: false }}
    favorites onFavoritesSelect={() => {}} onTopicChange={() => {}}
  /></AppStoreProvider>)).window.document;
  assert.equal(document.querySelector('nav button[aria-pressed="true"]')?.textContent, '我的收藏');
  assert.equal(document.querySelectorAll('[data-testid="world-discovery-card"]').length, 1);
  assert.equal(document.querySelector('.world-atlas-hero'), null);
  assert.equal(document.querySelector('[data-testid="world-catalog-load-more"]'), null);
});

test('favorites distinguish empty, signed-out, and partially unavailable collections', () => {
  for (const [props, message] of [
    [{}, '还没有收藏的世界'],
    [{ favoritesUnavailable: 'World.favorites.signIn' }, '登录后查看你在本机的收藏'],
    [{ favoritesPartialError: true, worlds: [world] }, '部分收藏的世界暂时无法加载。'],
  ] as const) {
    const document = new JSDOM(renderToStaticMarkup(<AppStoreProvider store={store}><WorldCatalogContent
      worlds={[]} paging={{ ...paging, hasMore: false }} favorites {...props}
    /></AppStoreProvider>)).window.document;
    assert.ok(document.body.textContent?.includes(message));
    assert.equal(document.body.textContent?.includes('暂无公开世界'), false);
    if ('favoritesPartialError' in props) assert.equal(document.querySelectorAll('[data-testid="world-discovery-card"]').length, 1);
  }
});

test('world topic rail stays single-row and exposes right-side scroll buttons when overflowing', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  let trackWidth = 600;
  const trackScrollWidth = 1000;
  let resizeCallback: ResizeObserverCallback | null = null;
  class MockResizeObserver {
    constructor(callback: ResizeObserverCallback) { resizeCallback = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) { return this.getAttribute('data-testid') === 'world-atlas-topic-filters' ? trackWidth : 0; },
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) { return this.getAttribute('data-testid') === 'world-atlas-topic-filters' ? trackScrollWidth : 0; },
  });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    ResizeObserver: MockResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const topics = [
    { id: 'history', title: '历史长卷', titleEn: 'History' },
    { id: 'everyday', title: '市井日常', titleEn: 'Everyday' },
    { id: 'fantasy', title: '奇幻异域', titleEn: 'Fantasy' },
    { id: 'arena', title: '热血竞技', titleEn: 'Arena' },
  ];
  try {
    await act(async () => {
      root.render(
        <AppStoreProvider store={store}>
          <WorldCatalogContent
            worlds={[world]}
            paging={{ ...paging, hasMore: false }}
            topics={topics}
            topicId=""
            onTopicChange={() => {}}
            onFavoritesSelect={() => {}}
          />
        </AppStoreProvider>,
      );
    });
    const doc = dom.window.document;
    const nav = doc.querySelector<HTMLElement>('[data-testid="world-atlas-topic-filters"]');
    assert.ok(nav);
    nav.scrollBy = (distance: ScrollToOptions | number = {}) => {
      const left = typeof distance === 'number' ? distance : distance.left ?? 0;
      nav.scrollLeft = Math.max(0, Math.min(nav.scrollWidth - nav.clientWidth, nav.scrollLeft + left));
      nav.dispatchEvent(new dom.window.Event('scroll'));
    };
    assert.ok(nav.className.includes('flex-nowrap'), 'world topic rail stays single row');
    assert.ok(nav.className.includes('overflow-x-auto'), 'world topic rail scrolls horizontally');

    const prevButton = () => doc.querySelector<HTMLButtonElement>('button[aria-label="向左浏览专题"]');
    const nextButton = () => doc.querySelector<HTMLButtonElement>('button[aria-label="向右浏览专题"]');
    assert.ok(prevButton());
    assert.ok(nextButton());
    assert.equal(prevButton()!.disabled, true);
    assert.equal(nextButton()!.disabled, false);
    assert.equal(doc.querySelector('.world-topics-fade-left'), null);
    assert.ok(doc.querySelector('.world-topics-fade-right'));

    await act(async () => { nextButton()!.click(); });
    assert.equal(nav.scrollLeft, 260);
    assert.equal(prevButton()!.disabled, false);
    assert.equal(nextButton()!.disabled, false);
    assert.ok(doc.querySelector('.world-topics-fade-left'));
    assert.ok(doc.querySelector('.world-topics-fade-right'));

    await act(async () => { nextButton()!.click(); });
    assert.equal(nav.scrollLeft, 400);
    assert.equal(prevButton()!.disabled, false);
    assert.equal(nextButton()!.disabled, true);
    assert.equal(doc.querySelector('.world-topics-fade-right'), null);

    await act(async () => { prevButton()!.click(); });
    assert.equal(nav.scrollLeft, 140);
    assert.equal(prevButton()!.disabled, false);
    assert.equal(nextButton()!.disabled, false);

    trackWidth = 1000;
    nav.scrollLeft = 0;
    await act(async () => { resizeCallback?.([], {} as ResizeObserver); });
    assert.equal(prevButton(), null, 'arrows hide when all topics fit');
    assert.equal(nextButton(), null);
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('the gallery requests the card family when the covered world has no hero-size rendition', () => {
  const imageUrl = 'https://media.example/garden-640.webp';
  const heroMedia: NonNullable<WorldListItem['heroMedia']> = {
    resourceId: 'garden-cover', contentVersion: 'b'.repeat(64), publicationGeneration: 1,
    policyVersion: 'v1', expiresAt: null, previewUrl: null, originalUrl: 'https://media.example/original',
    video: null,
    images: [{ purpose: 'card', families: [{
      mimeType: 'image/webp', sources: [{ url: imageUrl, width: 640, height: 400, mimeType: 'image/webp' }],
    }] }],
  };
  const document = render({}, [{ ...world, heroMedia }], 'Garden');
  const image = document.querySelector('.world-album-link img');
  assert.equal(image?.getAttribute('src'), imageUrl);
  assert.equal(image?.getAttribute('srcset'), imageUrl + ' 640w');
});

test('the gallery keeps the accepted rows visible during refresh failure and offers retry without paging', async () => {
  let retries = 0;
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => root.render(<AppStoreProvider store={store}>
      <WorldCatalogContent worlds={[world]} paging={paging} refreshFailed onRetry={() => { retries++; }} />
    </AppStoreProvider>));
    assert.match(dom.window.document.body.textContent ?? '', /更新探索内容失败.*唐代文人世界/);
    assert.equal(dom.window.document.querySelector('[data-testid="world-catalog-load-more"]'), null);
    const retry = [...dom.window.document.querySelectorAll('button')].find(node => node.textContent === '重试');
    assert.ok(retry);
    await act(async () => retry.click());
    assert.equal(retries, 1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

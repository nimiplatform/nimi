import { resolveExploreTab } from '../src/shared/catalog-query.js';
import { groupedCharacters, discoveryOrder } from '../../../packages/home-shell-ui/test/explore-cases.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { createNimiError } from '@nimiplatform/sdk/types';
import type { StorefrontDetail } from '@nimiplatform/storefront-ui/core';
import {
  characterPath,
  loadCharacter,
  openingWorldIds,
  loadWorldRelationships,
  worldPath,
  type CharacterRef,
} from '../src/explore/explore-data.js';
import { ExploreCatalog } from '../src/explore/explore-catalog.js';
import { AccountCatalogProvider } from '../src/shared/catalog-cache.js';
import { observeProducts, startPublicationRead, withdrawProduct } from '../src/shared/publication.js';
import { publicStorefrontDirectory } from '../src/shared/storefront.js';
import { CharacterAction, ExploreCharacter, ExploreWorld } from '../src/explore/explore-detail.js';
import { OFFICIAL_ZHIYU_WEB_URL, publishedCharacterHandoff } from '../src/explore/zhiyu-release.js';

const sampleRef: CharacterRef = {
  kind: 'worldCharacter',
  id: 'char-linxia',
  worldId: 'world-emberware',
  sourceHash: 'hash-123',
  worldEntityRef: { kind: 'worldEntity', worldId: 'world-emberware', entityId: 'ent-linxia' },
};

function makeZhiyuProduct(overrides: Partial<StorefrontDetail> = {}): StorefrontDetail {
  return {
    app_id: 'nimi.zhiyu',
    slug: 'zhiyu',
    publisher_id: 'nimi',
    display_name: 'Zhiyu',
    names: { zh: '织羽', en: 'Zhiyu' },
    taglines: {},
    summaries: { zh: '陪伴', en: 'Companion' },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['hosted-web'],
    bundled_target: null,
    pc_targets: [],
    pc_target_releases: {},
    displayed_version: '0.4.0',
    web: { url: OFFICIAL_ZHIYU_WEB_URL, version: '0.4.0', client_id: 'nimi.zhiyu.web' },
    capabilities: [],
    primary_genre: 'companions-worlds',
    secondary_genres: [],
    tag_ids: [],
    accent_color: null,
    surface_tone: null,
    active_revision: 1,
    updated_at: null,
    blocked: false,
    media: null,
    license: 'MIT',
    repository: null,
    safety_summary: null,
    storefront: null,
    technical: null,
    ...overrides,
  } as StorefrontDetail;
}

test('publishedCharacterHandoff dynamically gates on live directory without CI version env lockstep', () => {
  const url = publishedCharacterHandoff(makeZhiyuProduct(), sampleRef, 'zh');
  assert.ok(url);
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, OFFICIAL_ZHIYU_WEB_URL);
  assert.equal(parsed.searchParams.get('nimi_launch'), '1');
  assert.equal(parsed.searchParams.get('lang'), 'zh');
  assert.ok(parsed.hash.startsWith('#sourceRef='));
  assert.deepEqual(JSON.parse(decodeURIComponent(parsed.hash.slice('#sourceRef='.length))), sampleRef);

  assert.equal(publishedCharacterHandoff(makeZhiyuProduct({ active_revision: null }), sampleRef, 'zh'), null);
  assert.equal(publishedCharacterHandoff(makeZhiyuProduct({
    web: { url: OFFICIAL_ZHIYU_WEB_URL, version: '1.0.0' },
  }), sampleRef, 'zh'), null);
  assert.equal(publishedCharacterHandoff(makeZhiyuProduct({ blocked: true }), sampleRef, 'zh'), null);
  assert.equal(publishedCharacterHandoff(makeZhiyuProduct({ web: null }), sampleRef, 'zh'), null);
  assert.equal(
    publishedCharacterHandoff(makeZhiyuProduct({ distribution_modes: ['desktop'] }), sampleRef, 'zh'),
    null,
  );
  assert.equal(
    publishedCharacterHandoff(
      makeZhiyuProduct({ web: { url: 'https://spoof.nimi.xyz/', version: '1.0.0' } }),
      sampleRef,
      'zh',
    ),
    null,
  );
});

test('Explore defaults to worlds and preserves independent detail URLs', () => {
  assert.equal(resolveExploreTab(''), 'worlds');
  assert.equal(resolveExploreTab('?tab=worlds'), 'worlds');
  assert.equal(resolveExploreTab('?tab=characters'), 'characters');
  assert.equal(resolveExploreTab('?tab=unknown'), 'worlds');
  assert.equal(worldPath('w/1'), '/account/explore/worlds/w%2F1');
  assert.equal(
    characterPath({ kind: 'worldCharacter', worldId: 'w1', id: 'c1' }),
    '/account/explore/characters/worldCharacter/w1/c1',
  );
});

test('only available characters offer Home chat', () => {
  const props = { sourceRef: sampleRef, open() {} };
  const unavailableHtml = renderToStaticMarkup(createElement(CharacterAction, { ...props, relation: 'unavailable', locale: 'zh' }));
  assert.ok(unavailableHtml.includes('暂不可建立伙伴关系'));
  assert.doesNotMatch(unavailableHtml, /<button|<a /);
  const connectable = renderToStaticMarkup(createElement(CharacterAction, { ...props, relation: 'connectable', locale: 'en' }));
  assert.match(connectable, /Chat in Home/);
  const connected = renderToStaticMarkup(createElement(CharacterAction, { ...props, relation: 'connected', locale: 'en' }));
  assert.match(connected, /Continue in Home/);
});

test('loadCharacter blocks non-public drafts while loading public character relationships', async () => {
  const privateRealm = {
    worldCore: {
      worldCoreControllerGetWorldCharacter: async () => ({
        id: 'c-priv',
        worldId: 'w1',
        visibility: 'private',
      }),
    },
  };
  await assert.rejects(
    loadCharacter(privateRealm as never, { kind: 'worldCharacter', worldId: 'w1', id: 'c-priv' }, new AbortController().signal),
    /outside the public catalog/,
  );

  const relRealm = {
    worldCore: {
      worldCoreControllerListWorldRelationships: async () => [
        {
          id: 'edge-1',
          worldId: 'w1',
          sourceEntityId: 'e1',
          targetEntityId: 'e2',
          type: 'ally',
          core: { presentation: { summary: 'Old friends' } },
        },
      ],
      worldCoreControllerGetRelationshipTargets: async () => [
        { worldId: 'w1', entityId: 'e1', name: 'Lin Xia' },
        { worldId: 'w1', entityId: 'e2', name: 'A-He' },
      ],
    },
  };
  const page = await loadWorldRelationships(relRealm as never, 'w1', null, new AbortController().signal);
  assert.equal(page.next, null);
  assert.deepEqual(page.items, [
    { id: 'edge-1', from: 'Lin Xia', to: 'A-He', type: 'ally', summary: 'Old friends' },
  ]);
});

test('Explore source files use semantic Kit tokens with zero hardcoded light hexes or CI version lockstep', () => {
  const exploreDir = path.resolve(import.meta.dirname, '..', 'src', 'explore');
  const files = fs.readdirSync(exploreDir).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'));
  assert.ok(files.length >= 5);
  for (const file of files) {
    const content = fs.readFileSync(path.join(exploreDir, file), 'utf8');
    assert.doesNotMatch(content, /VITE_NIMI_ZHIYU_CHARACTER_WEB_VERSION/, `${file} must not hardcode CI version env lockstep`);
    assert.doesNotMatch(content, /#(153c42|e1e9e8|ecf4f2|194e49|ffffff)\b/i, `${file} must not hardcode light-mode hex colors`);
    assert.doesNotMatch(content, /下载 Nimi Home|Download Nimi Home/, `${file} must use canonical Download Nimi copy`);
  }
});

async function mountExplore(t: TestContext) {
  const { JSDOM } = createRequire(import.meta.url)('jsdom');
  const dom = new JSDOM('<main></main>', { url: 'https://nimi.test/account/explore' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.querySelector('main')!;
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(host);
  t.after(() => {
    act(() => root.unmount());
    dom.window.close();
    for (const key of ['window', 'document', 'HTMLElement', 'Element', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key);
  });
  return { host, root, dom };
}

test('Home chat works independently of the optional, current published App', async t => {
  const { host, root } = await mountExplore(t);
  const product = makeZhiyuProduct();
  const detail = t.mock.method(publicStorefrontDirectory, 'detail', async () => {
    observeProducts([product], Date.now() + 60_000, startPublicationRead());
    return product;
  });
  const open = t.mock.fn();
  await act(async () => root.render(createElement(CharacterAction, { relation: 'connected', sourceRef: sampleRef, locale: 'zh', open })));
  const primary = host.querySelector('button')!;
  assert.match(host.textContent, /已建立伙伴关系.*在 Home 继续对话/);
  await act(async () => primary.click());
  assert.equal(open.mock.callCount(), 1);
  assert.equal(detail.mock.callCount(), 0);
  assert.equal(host.querySelector('a'), null);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-expanded=false]')!.click());
  assert.equal(detail.mock.callCount(), 1);
  assert.match(host.textContent, /在织羽中打开此角色/);
  assert.match(host.querySelector('a')!.href, /#sourceRef=/);
  await act(async () => withdrawProduct('zhiyu'));
  assert.equal(host.querySelector('a'), null);
  assert.match(host.textContent, /其他聊天应用暂不可用/);
  await act(async () => primary.click());
  assert.equal(open.mock.callCount(), 2);
});

test('Explore restores the entire matching list, refreshes atomically and drops inaccessible content', async (t) => {
  const { host, root } = await mountExplore(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const requests: Array<{
    query: { q?: string; cursor?: string; limit: number };
    signal: AbortSignal;
    resolve: (response: unknown) => void;
    reject: (error: unknown) => void;
  }> = [];
  const read = ({ query }: Pick<typeof requests[number], 'query'>, { signal }: { signal: AbortSignal }) =>
    new Promise((resolve, reject) => requests.push({ query, signal, resolve, reject }));
  let lateOpening: { signal: AbortSignal; resolve: (items: unknown[]) => void } | undefined;
  let delayOpening = false;
  const realm = {
    worldPublic: {
      worldPublicControllerListWorldCatalog: read,
      worldPublicControllerListCharacterCatalog: read,
      worldPublicControllerListWorldTopics: async () => [],
      worldPublicControllerGetWorldCatalogByIds: (_: unknown, { signal }: { signal: AbortSignal }) => delayOpening
        ? new Promise<unknown[]>(resolve => { lateOpening = { signal, resolve }; })
        : Promise.resolve([]),
    },
  } as never;
  const render = (search: string, owner = 'viewer') => act(async () => root.render(createElement(MemoryRouter, {},
    createElement(AccountCatalogProvider, {
      owner,
      children: createElement(ExploreCatalog, { accountId: owner, realm, search, locale: 'en' }),
    }),
  )));
  const worldPage = (prefix: string, nextCursor: string | null) => ({
    items: Array.from({ length: 36 }, (_, i) => ({
      id: prefix + i, name: prefix + i, type: 'CREATOR', media: { assets: {}, external: {} }, stats: { characterCount: 0, personaCharacterCount: 0 },
    })),
    totalCount: 72, nextCursor,
  });
  const click = () => act(async () => Array.from(host.querySelectorAll('button')).find(button => ['Load more', 'Try again'].includes(button.textContent!.trim()))!.click());

  await render('');
  assert.ok(host.querySelector('.world-atlas [aria-busy=true]'));
  const first = requests.shift()!;
  assert.equal(first.query.limit, 36);
  await act(async () => first.resolve(worldPage('first', 'more')));
  await click();
  assert.equal(host.querySelectorAll('.world-discovery-grid a').length, 36);
  assert.match(host.textContent, /Loading more/);
  const more = requests.shift()!;
  assert.equal(more.query.cursor, 'more');
  await act(async () => more.reject(new Error('offline')));
  assert.match(host.textContent, /first0.*Try again/);
  await click();
  const retryMore = requests.shift()!;
  assert.equal(retryMore.query.cursor, 'more');
  const second = worldPage('second', null);
  second.items.unshift(worldPage('first', 'more').items[0]!);
  await act(async () => retryMore.resolve(second));
  assert.equal(host.querySelectorAll('.world-discovery-grid a').length, 72);

  await render('?q=sea');
  const search = requests.shift()!;
  assert.equal(search.query.q, 'sea');
  assert.doesNotMatch(host.textContent, /first0|second0/);
  await render('?tab=characters');
  assert.equal(search.signal.aborted, true);
  assert.ok(host.querySelector('.character-discovery-surface [aria-busy=true]'));
  await act(async () => search.resolve(worldPage('late', null)));
  assert.doesNotMatch(host.textContent, /late0/);
  const people = requests.shift()!;
  assert.equal(people.query.limit, 100);
  await act(async () => people.resolve({
    items: groupedCharacters, totalCount: groupedCharacters.length, nextCursor: null,
  }));
  const cards = host.querySelectorAll('.character-poster-card a');
  assert.equal(cards.length, discoveryOrder.length);
  for (const [index, name] of discoveryOrder.entries()) {
    assert.ok(cards[index]?.textContent?.includes(name));
  }
  assert.equal(cards[0]?.getAttribute('href'), '/account/explore/characters/worldCharacter/w-1/char-1?lang=en');
  const voice = host.querySelector<HTMLButtonElement>('[data-testid=character-voice-preview-button]')!;
  assert.match(voice.getAttribute('aria-label')!, /Chi Wanzhao/);
  const playback: string[] = [];
  class AudioProbe {
    src = '';
    paused = true;
    addEventListener() {}
    async play() { playback.push(this.src); this.paused = false; }
    pause() { playback.push('pause'); this.paused = true; }
  }
  Object.assign(globalThis, { Audio: AudioProbe });
  t.after(() => { Reflect.deleteProperty(globalThis, 'Audio'); });
  await act(async () => voice.click());
  assert.equal(voice.getAttribute('aria-pressed'), 'true');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid=explore-random-encounter-button]')!.click());
  assert.deepEqual(playback, [groupedCharacters[0]!.voiceSampleUrl, 'pause']);
  assert.ok(host.querySelector('[data-testid=explore-random-encounter-card]'));
  assert.equal(host.querySelectorAll('.character-poster-card').length, cards.length);
  await render('?lang=zh');
  assert.equal(host.querySelectorAll('.world-discovery-grid a').length, 72);
  assert.equal(requests.length, 0);

  now += 300_001;
  await render('?q=sea');
  assert.doesNotMatch(host.textContent, /late0/);
  requests.shift();
  await render('');
  assert.equal(host.querySelectorAll('.world-discovery-grid a').length, 72);
  assert.equal(host.querySelector('.world-atlas [aria-busy=true]'), null);
  await act(async () => requests.shift()!.resolve(worldPage('updated', 'new-cursor')));
  const refreshMore = requests.shift()!;
  assert.equal(refreshMore.query.cursor, 'new-cursor');
  await act(async () => refreshMore.reject(new Error('offline')));
  assert.match(host.textContent, /first0.*second0.*Try again/);
  assert.doesNotMatch(host.textContent, /updated0/);
  await click();
  const retry = requests.shift()!;
  assert.equal(retry.query.cursor, undefined);
  await act(async () => retry.resolve(worldPage('updated', 'new-cursor')));
  await act(async () => requests.shift()!.resolve(worldPage('newer', null)));
  assert.match(host.textContent, /updated0.*newer0/);
  assert.doesNotMatch(host.textContent, /first0|second0|Try again/);
  now += 300_001;
  delayOpening = true;
  await render('?q=other');
  requests.shift();
  await render('');
  await act(async () => requests.shift()!.reject(createNimiError({
    reasonCode: 'REALM_REQUEST_FAILED', source: 'realm', message: 'Forbidden', details: { status: 403 },
  })));
  assert.match(host.textContent, /content is unavailable/);
  assert.ok(lateOpening?.signal.aborted);
  await act(async () => lateOpening!.resolve(worldPage('forbidden', null).items));
  delayOpening = false;
  assert.doesNotMatch(host.textContent, /updated0|newer0/);
  await render('?q=other');
  await render('');
  assert.ok(host.querySelector('.world-atlas [aria-busy=true]'));
  requests.shift();
  await act(async () => requests.shift()!.resolve(worldPage('private-session', null)));
  await render('?q=expired');
  await act(async () => requests.shift()!.reject(createNimiError({
    reasonCode: 'REALM_REQUEST_FAILED', source: 'realm', message: 'Expired', details: { status: 401 },
  })));
  await render('');
  assert.doesNotMatch(host.textContent, /private-session/);
  assert.match(host.textContent, /session expired/);
  assert.equal(requests.length, 0);
  await render('', 'new-login');
  const oldAccount = requests.shift()!;
  await render('', 'other-account');
  assert.equal(oldAccount.signal.aborted, true);
  await act(async () => oldAccount.resolve(worldPage('other-session', null)));
  assert.doesNotMatch(host.textContent, /other-session/);
});


test('catalog tabs retain separate terms, localized detail links and history', async t => {
  const { host, root, dom } = await mountExplore(t);
  const q: { q?: string; worldId?: string; topicId?: string; limit: number }[] = [];
  const world = {
    id: 'garden', name: '花园', type: 'CREATOR', topicIds: ['life'], media: { assets: {}, external: {} },
    stats: { characterCount: 1, personaCharacterCount: 0 },
  };
  const realm = {
    worldPublic: {
      worldPublicControllerListWorldTopics: async () => [{ id: 'life', title: '日常', titleEn: 'Everyday' }],
      worldPublicControllerListWorldCatalog: async () => ({ items: [world], totalCount: 1, nextCursor: null }),
      worldPublicControllerGetWorldCatalogByIds: async () => [],
      worldPublicControllerListCharacterCatalog: async ({ query }: { query: typeof q[number] }) => {
        q.push(query);
        return { items: [{ displayName: '林夏', sourceRef: sampleRef, summary: '园丁', worldName: '花园' }], nextCursor: null, totalCount: 1 };
      },
    },
  } as never;
  function Workspace() {
    const location = useLocation();
    return createElement(ExploreCatalog, { accountId: 'viewer', realm, search: location.search, locale: 'zh' });
  }
  const router = createMemoryRouter([
    { path: '/account/explore', element: createElement(Workspace) },
    { path: '/account/explore/*', element: createElement('div', {}, 'detail') },
  ], { initialEntries: ['/account/explore?lang=zh&tab=worlds&q=花园&characterQ=林夏'] });
  t.after(() => router.dispose());
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const input = () => host.querySelector<HTMLInputElement>('header input')!;
  const tab = (name: string) => act(async () => host.querySelector<HTMLButtonElement>('[data-testid=explore-section-tab-' + name + ']')!.click());
  const params = () => new URLSearchParams(router.state.location.search);
  assert.equal(input().value, '花园');
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    input().dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  });
  await act(async () => {
    setValue.call(input(), 'hua');
    input().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
  });
  assert.equal(params().get('q'), '花园', 'composition cannot clear the last committed term');
  await act(async () => {
    setValue.call(input(), '花园里');
    input().dispatchEvent(new dom.window.CompositionEvent('compositionend', { data: '里', bubbles: true }));
  });
  assert.equal(params().get('q'), '花园里');
  await act(async () => {
    setValue.call(input(), '花园');
    input().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  await tab('characters');
  assert.equal(input().value, '林夏');
  assert.equal(params().get('worldQ'), '花园');
  assert.equal(q.at(-1)?.limit, 24);
  assert.equal(q.at(-1)?.q, '林夏');
  assert.equal(params().get('lang'), 'zh');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-topic-id=life]')!.click());
  assert.equal(q.at(-1)?.topicId, 'life');
  await act(async () => host.querySelector<HTMLAnchorElement>('.character-poster-card a')!.click());
  assert.equal(router.state.location.pathname, characterPath(sampleRef));
  assert.equal(router.state.location.search, '?lang=zh');
  await act(async () => router.navigate(-1));
  assert.equal(input().value, '林夏');
  assert.equal(params().get('topicId'), 'life');
  await act(async () => {
    input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  assert.equal(input().value, '');
  assert.equal(params().get('q'), null);
  assert.equal(params().get('worldQ'), '花园');
  await tab('worlds');
  assert.equal(input().value, '花园');
  assert.equal(host.querySelector('a')?.getAttribute('href'), '/account/explore/worlds/garden?lang=zh');
});

test('world carousel returns to the selected world and isolates the next account', async t => {
  const { root, host } = await mountExplore(t);
  const worlds = ['Gate', 'Chang’an'].map((name, i) => ({
    ...worldDetail, id: 'world-' + i, name,
    media: { assets: {}, external: { bannerUrl: 'https://example.test/' + i + '.jpg' } },
  }));
  const realm = {
    worldPublic: {
      worldPublicControllerListWorldTopics: async () => [],
      worldPublicControllerGetWorldCatalogByIds: async () => [],
      worldPublicControllerListWorldCatalog: async () => ({ items: worlds, totalCount: 2, nextCursor: null }),
    },
  } as never;
  const router = createMemoryRouter([
    { path: '/account/explore', element: createElement(ExploreCatalog, { accountId: 'a', realm, locale: 'en', search: '' }) },
    { path: '/account/explore/worlds/:worldId', element: createElement('div', {}, 'detail') },
  ], { initialEntries: ['/account/explore'] });
  t.after(() => router.dispose());
  const render = (owner: string) => act(async () => root.render(createElement(AccountCatalogProvider, {
    owner, children: createElement(RouterProvider, { router, key: owner }),
  })));
  const selected = () => host.querySelector<HTMLElement>('.world-atlas-hero')?.dataset.worldId;
  await render('a');
  const first = selected();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Next world"]')!.click());
  const second = selected();
  assert.ok(second && second !== first);
  await act(async () => host.querySelector<HTMLAnchorElement>('[data-testid=world-atlas-hero-cta]')!.click());
  assert.equal(router.state.location.pathname, worldPath(second));
  await act(async () => router.navigate(-1));
  assert.equal(selected(), second);
  assert.equal(host.querySelector('[data-testid=world-atlas-hero-cta]')?.getAttribute('href'), worldPath(second) + '?lang=en');
  await render('b');
  assert.equal(selected(), first);
});

test('world overview shows people before the excerpt, then opens the full reader with history', async t => {
  const { host, root } = await mountExplore(t);
  const realm = {
    worldPublic: {
      worldPublicControllerListWorldTopics: async () => [],
      worldPublicControllerGetWorldDetailWithCharacters: async () => ({
        world: {
          id: 'garden', name: 'Garden', summary: 'First paragraph.\n\nMore.', type: 'CREATOR',
          setting: '## Setting\n\nLong prose.', themes: [], scenes: [],
          systems: [{ name: 'Visitors', summary: 'Garden hours.', principles: ['Leave by sunset.'] }],
          rules: ['Leave by sunset.', 'Keep to the paths.'],
          timeline: [
            { eventId: 'end', title: 'Closing day', sequence: 2, startsAt: 'Autumn' },
            { eventId: 'event', title: 'Opening day', sequence: 1, timestamp: 'Spring' },
          ],
          stats: { characterCount: 1, personaCharacterCount: 0, sceneCount: 0, relationshipCount: 0 },
          media: { assets: { highlights: [] }, external: { highlightUrls: [] } }, time: { mode: 'static', label: null },
        },
        sources: {
          characters: [{ sourceRef: sampleRef, displayName: 'Lin Xia', summary: 'Gardener', media: { assets: {}, external: {} } }],
          personaCharacters: [], charactersNextCursor: null, personaCharactersNextCursor: null,
        },
      }),
    },
  } as never;
  const router = createMemoryRouter([{
    path: '/account/explore/worlds/garden',
    element: createElement(ExploreWorld, { accountId: 'viewer', realm, worldId: 'garden', locale: 'en' }),
  }], { initialEntries: ['/account/explore/worlds/garden?lang=en'] });
  t.after(() => router.dispose());
  await act(async () => root.render(createElement(RouterProvider, { router })));
  assert.match(host.textContent, /First paragraph.*Lin Xia/);
  assert.match(host.textContent, /Lin Xia.*Long prose/s);
  assert.doesNotMatch(host.textContent, /More\.|Opening day/);
  assert.equal(host.querySelector('[data-testid=world-person-card] a')?.getAttribute('href'), characterPath(sampleRef) + '?lang=en');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid=world-detail-hero-read]')!.click());
  assert.equal(router.state.location.search, '?lang=en&view=reader');
  assert.match(host.textContent, /Long prose.*Rules.*Keep to the paths.*World systems.*Leave by sunset.*World history.*Opening day.*Autumn.*Closing day/);
  assert.equal(host.textContent.match(/Leave by sunset/g)?.length, 1);
  const contents = () => host.querySelector<HTMLElement>('[data-testid=world-reader-contents]');
  assert.equal(host.querySelector('[data-testid=world-reader-settings]')?.textContent, 'Reading settings');
  const history = host.querySelector<HTMLElement>('[data-reading-section=history]')!;
  let scrolled = false;
  history.scrollIntoView = () => { scrolled = true; };
  const historyLink = Array.from(contents()!.querySelectorAll('button')).find(item => item.textContent === 'World history')!;
  await act(async () => historyLink.click());
  assert.ok(scrolled);
  assert.equal(document.activeElement, history);
  assert.equal(historyLink.getAttribute('aria-current'), 'location');
  await act(async () => contents()!.querySelector('button')!.click());
  assert.equal(contents(), null);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid=world-reader-show-contents]')!.click());
  assert.ok(contents());
  await act(async () => router.navigate(-1));
  assert.match(host.textContent, /Lin Xia/);
});

test('scene cards load the selected public scene on demand and cancel on departure', async t => {
  const { host, root } = await mountExplore(t);
  const scene = {
    sceneId: 'gate', name: 'Garden entrance', summary: 'The east gate.',
    media: [], activeEntities: [], relatedCharacters: [], relatedEvents: [], relatedResources: [],
  };
  const requests: { worldId: string; sceneId: string; signal: AbortSignal }[] = [];
  const realm = {
    worldPublic: {
      worldPublicControllerListWorldTopics: async () => [],
      worldPublicControllerGetWorldDetailWithCharacters: async () => ({
        world: { ...worldDetail, scenes: [scene] },
        sources: { characters: [], personaCharacters: [], charactersNextCursor: null, personaCharactersNextCursor: null },
      }),
      worldPublicControllerGetWorldScene: (
        { path }: { path: { worldId: string; sceneId: string } },
        { signal }: { signal: AbortSignal },
      ) => {
        requests.push({ ...path, signal });
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      },
    },
  } as never;
  await act(async () => root.render(createElement(MemoryRouter, {}, createElement(ExploreWorld, {
    accountId: 'viewer', realm, worldId: 'garden', locale: 'en',
  }))));
  const card = host.querySelector<HTMLButtonElement>('[data-testid=world-scene-card]')!;
  assert.match(card.textContent!, /Garden entrance.*The east gate/);
  assert.equal(requests.length, 0);
  await act(async () => card.click());
  assert.equal(requests[0]?.worldId, 'garden');
  assert.equal(requests[0]?.sceneId, 'gate');
  await act(async () => root.render(null));
  assert.equal(requests[0]?.signal.aborted, true);
});

test('an unavailable character source retains the authored profile without opening an App or playing audio', async t => {
  const { host, root } = await mountExplore(t);
  const location = { id: 'lin', kind: 'personaCharacter' as const, worldId: 'garden' };
  const detail = t.mock.method(publicStorefrontDirectory, 'detail', () => { throw new Error('Unexpected publication read'); });
  const realm = {
    worldCore: {
      worldCoreControllerGetPersonaCharacter: async () => ({
        ...location, visibility: 'public', sourceHash: 'a'.repeat(64), ownerAccountId: 'author',
        profile: { narrative: { summary: 'Public narrative.' }, relationships: [], presentation: {}, identity: {}, interactionProfile: {} },
      }),
    },
    worldPublic: {
      worldPublicControllerGetWorldCatalogByIds: async () => [],
      worldPublicControllerGetCharacterSource: async () => ({
        sourceRef: location, sourceKind: location.kind, displayName: 'Lin', role: 'Gardener',
        summary: 'A garden story', worldName: 'Garden', disposition: 'Patient', relation: { state: 'unavailable' },
        characterBiography: { lifeEvents: [{ id: 'spring', title: 'First bloom', periodLabel: 'Spring' }] },
        traits: ['Gentle'], topics: [], media: { assets: { referenceImages: [] }, external: { referenceImageUrls: [] } },
      }),
    },
  } as never;
  await act(async () => root.render(createElement(MemoryRouter, {},
    createElement(ExploreCharacter, { realm, location, locale: 'en', onOpenCharacterChat: () => assert.fail() }),
  )));
  assert.match(host.textContent, /Lin.*Gardener.*Unavailable as a companion.*Public narrative.*Patient.*First bloom/);
  assert.equal(host.querySelectorAll('a').length, 1);
  assert.equal(host.querySelector('a')?.getAttribute('href'), '/account/explore/worlds/garden?lang=en');
  assert.equal(host.querySelector('audio,button'), null);
  assert.equal(detail.mock.callCount(), 0);
});

test('public character presents the matching world cover, ordered gallery, voice and authored meeting', async t => {
  const { host, root, dom } = await mountExplore(t);
  host.classList.add('home-stage-scroll-viewport');
  const directory = t.mock.method(publicStorefrontDirectory, 'detail', async () => { throw new Error('Offline'); });
  const location = { id: 'lin', kind: 'personaCharacter' as const, worldId: 'garden' };
  const sourceRef = { ...location, sourceHash: 'a'.repeat(64), ownerAccountId: 'author' };
  const portrait = { id: 'portrait', kind: 'portrait', externalUrl: 'https://example.test/portrait.jpg' };
  const moment = { id: 'story', kind: 'referenceImage', purpose: 'scene_moment', externalUrl: 'https://example.test/story.jpg' };
  const realm = {
    worldCore: {
      worldCoreControllerGetPersonaCharacter: async () => ({
        ...location, visibility: 'public', sourceHash: 'a'.repeat(64), ownerAccountId: 'author',
        profile: {
          narrative: { summary: 'Public narrative.', traits: ['Patient'] },
          presentation: { profileLine: 'Keeper' }, identity: { ageDescription: 'Old as the garden' },
          psychology: { drives: ['Grow roses'] },
          interactionProfile: { scenario: 'By the gate.', greeting: 'Welcome.' },
        },
      }),
    },
    worldPublic: {
      worldPublicControllerGetWorldCatalogByIds: async () => [
        { id: 'other', media: { assets: {}, external: { bannerUrl: 'https://example.test/other.jpg' } } },
        { ...worldDetail, id: 'garden', media: { assets: {}, external: { bannerUrl: 'https://example.test/garden.jpg' } } },
      ],
      worldPublicControllerGetCharacterSource: async () => ({
        sourceRef, sourceKind: location.kind, displayName: 'Lin', worldName: 'Garden',
        summary: 'Short card', relation: { state: 'connectable' }, traits: [], topics: [],
        media: {
          assets: {
            portrait, referenceImages: [moment, portrait],
            voiceSample: { externalUrl: 'https://example.test/voice.mp3', durationSec: 19 },
          },
          external: { referenceImageUrls: [moment.externalUrl] },
        },
      }),
    },
  } as never;
  const open = t.mock.fn();
  const router = createMemoryRouter([
    { path: '/account', element: createElement('div') },
    { path: characterPath(location), element: createElement(ExploreCharacter, { realm, location, locale: 'en', onOpenCharacterChat: open }) },
  ], { initialEntries: [characterPath(location)] });
  t.after(() => router.dispose());
  await act(async () => root.render(createElement(RouterProvider, { router })));
  assert.equal(host.querySelector('[data-testid=world-character-hero-banner] img')?.getAttribute('src'), 'https://example.test/garden.jpg');
  const images = Array.from(host.querySelectorAll('[data-testid=world-character-gallery-strip] img'));
  assert.deepEqual(images.map(image => image.getAttribute('src')), [portrait.externalUrl, moment.externalUrl]);
  assert.doesNotMatch(host.textContent, /Short card/);
  assert.match(host.textContent, /Public narrative.*First meeting.*By the gate.*Welcome.*Old as the garden.*Grow roses/s);
  const audio = host.querySelector<HTMLAudioElement>('audio')!;
  const button = host.querySelector<HTMLButtonElement>('[data-testid=world-character-voice-play-button]')!;
  assert.equal(audio.preload, 'none');
  assert.match(button.textContent!, /19s/);
  await act(async () => audio.dispatchEvent(new dom.window.Event('play')));
  assert.equal(button.getAttribute('aria-label'), 'Pause voice');
  await act(async () => audio.dispatchEvent(new dom.window.Event('pause')));
  assert.equal(button.getAttribute('aria-label'), 'Play voice');
  host.getBoundingClientRect = () => new dom.window.DOMRect(0, 40, 900, 640);
  const sentinel = host.querySelector<HTMLElement>('[data-testid=world-character-hero-sentinel]')!;
  sentinel.getBoundingClientRect = () => new dom.window.DOMRect(0, 20, 900, 1);
  await act(async () => host.dispatchEvent(new dom.window.Event('scroll')));
  const sticky = host.querySelector<HTMLElement>('[data-testid=world-character-sticky-bar]')!;
  const action = Array.from(sticky.querySelectorAll('button')).find(item => item.textContent === 'Chat in Home')!;
  await act(async () => action.click());
  assert.equal(directory.mock.callCount(), 0);
  assert.deepEqual(open.mock.calls.map(call => call.arguments), [[{
    displayName: 'Lin', avatarUrl: portrait.externalUrl, sourceRef,
    agentHandle: null, agentBinding: null, lifecycleStatus: 'available',
  }]]);
  assert.equal(router.state.location.pathname + router.state.location.search, '/account?lang=en');
  assert.equal(router.state.location.state, null);
  await act(async () => router.navigate(-1));
  assert.equal(router.state.location.pathname, characterPath(location));
  assert.equal(open.mock.callCount(), 1);
});

function accessError(status: number) {
  return createNimiError({ source: 'realm', reasonCode: 'REALM_REQUEST_FAILED', details: { status }, message: 'Not available' });
}

test('an expired auxiliary request clears the mounted directory and cancels the other pending reads', async t => {
  const { root, host } = await mountExplore(t);
  let denyTopics!: (reason: unknown) => void;
  let finishOpening!: (rows: unknown[]) => void;
  let signal!: AbortSignal;
  const world = {
    id: openingWorldIds[0], name: 'Previously visible', type: 'CREATOR',
    media: { assets: {}, external: {} }, stats: { characterCount: 0, personaCharacterCount: 0 },
  };
  const realm = {
    worldPublic: {
      worldPublicControllerListWorldTopics: () => new Promise((_, reject) => { denyTopics = reject; }),
      worldPublicControllerListWorldCatalog: async () => ({ items: [world], totalCount: 1, nextCursor: null }),
      worldPublicControllerGetWorldCatalogByIds: (_: unknown, options: { signal: AbortSignal }) =>
        new Promise(resolve => { signal = options.signal; finishOpening = resolve; }),
    },
  } as never;
  await act(async () => root.render(createElement(MemoryRouter, {}, createElement(AccountCatalogProvider, {
    owner: 'reader', children: createElement(ExploreCatalog, { accountId: 'reader', realm, locale: 'en', search: '' }),
  }))));
  assert.match(host.textContent, /Previously visible/);
  await act(async () => denyTopics(accessError(401)));
  assert.equal(signal.aborted, true);
  await act(async () => finishOpening([world]));
  assert.match(host.textContent, /session expired/);
  assert.doesNotMatch(host.textContent, /Previously visible/);
});

const worldDetail = {
  id: 'garden', name: 'Garden', summary: 'Planting', type: 'CREATOR',
  themes: [], scenes: [], systems: [], rules: [], timeline: [],
  stats: { characterCount: 7, personaCharacterCount: 0, sceneCount: 0, relationshipCount: 0 },
  media: { assets: { highlights: [] }, external: { highlightUrls: [] } }, time: { mode: 'static', label: null },
};

for (const search of ['', 'Lin']) {
  test('world people revisit reads the requested range with new cursors, query=' + search, async t => {
    const { root, host, dom } = await mountExplore(t);
    const person = (id: string, displayName: string) => ({
      sourceRef: { ...sampleRef, id }, displayName, summary: 'Garden story', media: { assets: {}, external: {} },
    });
    const calls: string[] = [];
    let visit = 0;
    const realm = {
      worldPublic: {
        worldPublicControllerListWorldTopics: async () => [],
        worldPublicControllerGetWorldDetailWithCharacters: async () => {
          visit++;
          return { world: worldDetail, sources: {
            characters: [person('base', 'Base')], personaCharacters: [],
            charactersNextCursor: 'base-' + visit, personaCharactersNextCursor: null,
          } };
        },
        worldPublicControllerListWorldCharacterCatalog: async ({ query }: { query: { cursor?: string; q?: string } }) => {
          calls.push([query.q ?? '', query.cursor ?? 'first'].join('/'));
          return query.cursor
            ? { items: [person('later', visit === 1 ? 'Previous Lin' : 'Current Lin')], totalCount: 7, nextCursor: null }
            : { items: [person('first', 'First Lin')], totalCount: 7, nextCursor: 'filtered-' + visit };
        },
        worldPublicControllerListPersonaCharacterCatalog: async () => ({ items: [], totalCount: 0, nextCursor: null }),
      },
    } as never;
    const router = createMemoryRouter([
      { path: '/account/explore/worlds/garden', element: createElement(ExploreWorld, {
        accountId: 'viewer', realm, worldId: 'garden', locale: 'en',
      }) },
      { path: '/account/explore/characters/*', element: createElement('div', {}, 'character') },
    ], { initialEntries: ['/account/explore/worlds/garden?lang=en'] });
    t.after(() => router.dispose());
    await act(async () => root.render(createElement(AccountCatalogProvider, {
      owner: 'viewer', children: createElement(RouterProvider, { router }),
    })));
    const field = () => host.querySelector<HTMLInputElement>('#world-detail-characters input')!;
    if (search) {
      const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setValue.call(field(), search);
        field().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
    }
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid=world-detail-people-load-more] button')!.click());
    assert.match(host.textContent, /Previous Lin/);
    await act(async () => host.querySelector<HTMLAnchorElement>('a[href*="/later?"]')!.click());
    assert.equal(host.textContent, 'character');
    await act(async () => router.navigate(-1));
    assert.equal(field().value, search);
    assert.match(host.textContent, /Current Lin/);
    assert.doesNotMatch(host.textContent, /Previous Lin/);
    assert.deepEqual(calls, search
      ? ['Lin/first', 'Lin/filtered-1', 'Lin/first', 'Lin/filtered-2'] : ['/base-1', '/base-2']);
    assert.equal(dom.window.sessionStorage.length, 0);
  });
}

for (const status of [403, 410]) {
  test('a refused people page requires a fresh world projection before showing characters again (' + status + ')', async t => {
    const { root, host } = await mountExplore(t);
    const card = {
      sourceRef: sampleRef, displayName: 'Removed', summary: 'Old source',
      media: { assets: {}, external: { voiceSampleUrl: 'https://assets.nimi.ai/sample.mp3' } },
    };
    let reads = 0;
    let finish!: (projection: unknown) => void;
    const realm = {
      worldPublic: {
        worldPublicControllerListWorldTopics: async () => [],
        worldPublicControllerGetWorldDetailWithCharacters: async () => {
          if (++reads > 1) return new Promise(resolve => { finish = resolve; });
          return {
            world: worldDetail,
            sources: { characters: [card], personaCharacters: [], charactersNextCursor: 'more', personaCharactersNextCursor: null },
          };
        },
        worldPublicControllerListWorldCharacterCatalog: async () => { throw accessError(status); },
      },
    } as never;
    await act(async () => root.render(createElement(MemoryRouter, {}, createElement(ExploreWorld, {
      accountId: 'reader', realm, worldId: 'garden', locale: 'en',
    }))));
    const click = (label: string) => act(async () => {
      Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === label)!.click();
    });
    assert.ok(host.querySelector('[data-testid=character-voice-preview-button]'));
    await click('Load more people (1 of 7 loaded)');
    assert.doesNotMatch(host.textContent, /Removed/);
    assert.equal(host.querySelector('[data-testid=character-voice-preview-button], input'), null);
    await click('Try again');
    assert.equal(reads, 2);
    assert.doesNotMatch(host.textContent, /Removed/);
    await act(async () => finish({
      world: worldDetail, sources: {
        characters: [{ ...card, displayName: 'Current' }], personaCharacters: [],
        charactersNextCursor: null, personaCharactersNextCursor: null,
      },
    }));
    assert.doesNotMatch(host.textContent, /Removed/);
    assert.match(host.textContent, /Current/);
  });
}

test('browser favorites store only explicitly chosen IDs, isolate accounts and resolve the visible summaries', async t => {
  const { root, host, dom } = await mountExplore(t);
  const requests: string[][] = [];
  const realm = {
    worldPublic: {
      worldPublicControllerListWorldTopics: async () => [],
      worldPublicControllerGetWorldDetailWithCharacters: async () => ({
        world: worldDetail, sources: { characters: [], personaCharacters: [], charactersNextCursor: null, personaCharactersNextCursor: null },
      }),
      worldPublicControllerGetWorldCatalogByIds: async ({ body }: { body: { worldIds: string[] } }) => {
        requests.push(body.worldIds);
        return [worldDetail];
      },
    },
  } as never;
  async function render(accountId: string, catalog: boolean) {
    await act(async () => root.render(createElement(MemoryRouter, {}, createElement(AccountCatalogProvider, {
      owner: accountId,
      children: catalog
        ? createElement(ExploreCatalog, { accountId, realm, locale: 'en', search: '?collection=favorites' })
        : createElement(ExploreWorld, { accountId, realm, worldId: 'garden', locale: 'en' }),
    }))));
  }
  await render('a', false);
  assert.equal(dom.window.localStorage.length, 0);
  const button = () => host.querySelector<HTMLButtonElement>('[data-testid=world-detail-follow-world]')!;
  await act(async () => button().click());
  assert.equal(button().getAttribute('aria-pressed'), 'true');
  assert.equal(dom.window.localStorage.getItem(dom.window.localStorage.key(0)!), '["garden"]');
  await render('a', true);
  assert.match(host.textContent, /Saved in this browser only.*Garden/);
  assert.deepEqual(requests, [['garden']]);
  await render('b', true);
  assert.doesNotMatch(host.textContent, /Garden/);
  await render('a', false);
  await act(async () => button().click());
  assert.equal(button().getAttribute('aria-pressed'), 'false');
  await render('a', true);
  assert.doesNotMatch(host.textContent, /Garden/);
});

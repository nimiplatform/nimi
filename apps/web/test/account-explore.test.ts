import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { StorefrontDetail } from '@nimiplatform/storefront-ui/core';
import {
  characterPath,
  loadCharacter,
  loadWorldRelationships,
  resolveExploreTab,
  worldPath,
  type CharacterRef,
} from '../src/explore/explore-data.js';
import { HomeExploreView } from '../src/auth/account-home-explore.js';
import { exploreCatalogPath } from '../src/explore/explore-catalog.js';
import { resolveExploreScrollViewport } from '../src/explore/account-explore.js';
import { CharacterAction } from '../src/explore/explore-detail.js';
import { OFFICIAL_ZHIYU_WEB_URL, publishedCharacterHandoff } from '../src/explore/zhiyu-release.js';

const sampleRef: CharacterRef = {
  kind: 'worldCharacter',
  id: 'char-linxia',
  worldId: 'world-emberware',
  sourceHash: 'hash-123',
  worldEntityRef: { kind: 'worldEntity', worldId: 'world-emberware', entityId: 'ent-linxia' },
};

test('Home features one world once, keeps character and world detail links localized, and supports partial catalogs', () => {
  const world = (id: string) => ({
    to: worldPath(id), title: id, summary: 'Coastal town', eyebrow: 'Summer', delivery: null, url: null,
  });
  const character = { ...world('Linxia'), to: characterPath(sampleRef) };
  function render(worlds: ReturnType<typeof world>[]) {
    return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(HomeExploreView, {
      worlds, characters: [character], locale: 'zh', loading: false,
      problem: worlds.length ? null : 'Worlds unavailable', ideas: 'App activities',
    })));
  }
  const html = render([world('a'), world('b')]);
  assert.equal(html.match(/href="\/account\/explore\/worlds\/a\?lang=zh"/g)?.length, 1);
  assert.match(html, /characters\/worldCharacter\/world-emberware\/char-linxia\?lang=zh/);
  assert.match(html, /Linxia.*App activities.*更多世界.*worlds\/b\?lang=zh/);
  const partial = render([]);
  assert.match(partial, /Worlds unavailable.*Linxia.*App activities/);
  assert.doesNotMatch(partial, /更多世界/);
});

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
    active_revision: null,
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

test('Explore defaults to worlds tab and tab links clear cross-tab search queries', () => {
  assert.equal(resolveExploreTab(''), 'worlds');
  assert.equal(resolveExploreTab('?tab=worlds'), 'worlds');
  assert.equal(resolveExploreTab('?tab=characters'), 'characters');
  assert.equal(resolveExploreTab('?tab=unknown'), 'worlds');
  assert.equal(exploreCatalogPath('worlds', '', 'zh'), '/account/explore?lang=zh&tab=worlds');
  assert.equal(exploreCatalogPath('characters', '林夏', 'zh'), '/account/explore?lang=zh&tab=characters&q=%E6%9E%97%E5%A4%8F');
  assert.equal(worldPath('w/1'), '/account/explore/worlds/w%2F1');
  assert.equal(
    characterPath({ kind: 'worldCharacter', worldId: 'w1', id: 'c1' }),
    '/account/explore/characters/worldCharacter/w1/c1',
  );
});

test('CharacterAction honestly maps all 3 viewerRelation states (connected, connectable, unavailable)', () => {
  const unavailableHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(CharacterAction, { relation: 'unavailable', locale: 'zh' }),
    ),
  );
  assert.ok(unavailableHtml.includes('暂不可建立伙伴关系'));

  const connectedLiveHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(CharacterAction, {
        relation: 'connected',
        locale: 'zh',
        sourceRef: sampleRef,
        initialHandoff: 'https://zhiyu.nimi.xyz/?nimi_launch=1&lang=zh#sourceRef=%7B%7D',
      }),
    ),
  );
  assert.ok(connectedLiveHtml.includes('已建立伙伴关系'));
  assert.ok(connectedLiveHtml.includes('在织羽网页版查看'));

  const connectableLiveHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(CharacterAction, {
        relation: 'connectable',
        locale: 'zh',
        sourceRef: sampleRef,
        initialHandoff: 'https://zhiyu.nimi.xyz/?nimi_launch=1&lang=zh#sourceRef=%7B%7D',
      }),
    ),
  );
  assert.ok(connectableLiveHtml.includes('在织羽网页版认识 TA'));

  const pcFallbackHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(CharacterAction, {
        relation: 'connectable',
        locale: 'en',
      }),
    ),
  );
  assert.ok(pcFallbackHtml.includes('Add companion on PC'));
  assert.ok(!pcFallbackHtml.includes('Download Nimi Home'));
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

test('resolveExploreScrollViewport targets the real inner ScrollArea viewport inside #account-content', () => {
  const stageViewport = { scrollTop: 420 } as unknown as HTMLElement;
  const radixViewport = { scrollTop: 210 } as unknown as HTMLElement;
  const hostWithStage = {
    scrollTop: 0,
    querySelector(selector: string) {
      if (selector === '.home-stage-scroll-viewport') return stageViewport;
      if (selector === '[data-radix-scroll-area-viewport]') return radixViewport;
      return null;
    },
  } as unknown as HTMLElement;
  assert.equal(
    resolveExploreScrollViewport({ getElementById: (id) => (id === 'account-content' ? hostWithStage : null) }),
    stageViewport,
  );

  const hostWithRadixOnly = {
    scrollTop: 0,
    querySelector(selector: string) {
      return selector === '[data-radix-scroll-area-viewport]' ? radixViewport : null;
    },
  } as unknown as HTMLElement;
  assert.equal(
    resolveExploreScrollViewport({ getElementById: (id) => (id === 'account-content' ? hostWithRadixOnly : null) }),
    radixViewport,
  );

  const plainHost = {
    scrollTop: 150,
    querySelector: () => null,
  } as unknown as HTMLElement;
  assert.equal(
    resolveExploreScrollViewport({ getElementById: (id) => (id === 'account-content' ? plainHost : null) }),
    plainHost,
  );

  assert.equal(resolveExploreScrollViewport({ getElementById: () => null }), null);
});

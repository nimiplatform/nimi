import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DemoExploreSurface, filterExploreWorlds } from '../src/landing/components/demo-explore.js';
import { getDiscoveryWorlds, getExploreWorlds, getExploreCharacters, getWorldCatalog } from '../src/landing/content/explore-demo-data.js';
import { loadLandingContent } from '../src/landing/content/landing-content.js';
import { createExploreAgent, toLocalAgentDemoPartner, withDiscoveryPartners } from '../src/landing/content/local-agent-demo-data.js';
import { COURTYARD_PARTNER, demoChapters } from '../src/landing/content/demo-tour.js';
import { initialDemoSection, reduceDemoNavigation } from '../src/landing/content/demo-navigation.js';

test('Explore tour introduces worlds and varied characters before following one into a local conversation', async () => {
  const chapter = demoChapters[0]!;
  let state = reduceDemoNavigation({ entries: [{ surface: 'home' }], position: 0 }, { type: 'enter-section', index: initialDemoSection('#worlds') });
  assert.deepEqual(state.entries[state.position], { surface: 'explore' });
  const targets = ['characters', 'world:emberware-court', `character:${COURTYARD_PARTNER}`, `partner:${COURTYARD_PARTNER}`, COURTYARD_PARTNER];
  for (const [index, target] of targets.entries()) {
    state = reduceDemoNavigation(state, { type: 'guide', step: index + 1 });
    assert.deepEqual(state.entries[state.position], { surface: index === 4 ? 'chat' : 'explore', target });
  }
  for (const locale of ['zh', 'en'] as const) {
    const content = await loadLandingContent(locale);
    assert.equal(content.worlds.stops.length, chapter.stops.length);
    assert.ok(content.worlds.intro.includes('Local Agent'));
    assert.ok(!content.worlds.title.includes('禾罐') && !content.worlds.title.includes('Heguan'));
  }
});

test('Explore uses published world artwork and keeps every character attached to its source world', () => {
  const exploreWorlds = getExploreWorlds('zh');
  const exploreCharacters = getExploreCharacters('zh');
  const provenance = JSON.parse(readFileSync(new URL('../public/demo/explore/SOURCES.json', import.meta.url), 'utf8'));
  const files = new Set(provenance.assets.map((asset: { file: string }) => asset.file));
  assert.equal(new Set(exploreWorlds.map(world => world.id)).size, exploreWorlds.length);
  assert.equal(new Set(exploreCharacters.map(person => person.id)).size, exploreCharacters.length);
  const published = getWorldCatalog('zh');
  assert.equal(published.length, 36);
  assert.deepEqual(published.filter(world => world.featured).map(world => world.id), [
    'tianting-outsourcing', 'changan-demon-ward', 'neon-kowloon-sector9', 'z04', 'pawprint-harbor-town',
  ]);
  for (const world of published) {
    assert.equal(world.people.length, 2);
    assert.ok(world.summary && world.story);
    const cover = provenance.assets.find((asset: { file: string }) => asset.file === world.image);
    assert.equal(cover.worldId, world.id);
    assert.equal(cover.name, world.name);
  }
  const people = published.flatMap(world => world.people);
  assert.equal(new Set(people.map(person => person.voiceUrl)).size, people.length);
  for (const person of people) {
    assert.ok(person.voiceUrl && person.voiceDuration && person.avatarUrl);
    for (const path of [person.image, person.avatarUrl, person.voiceUrl]) {
      const source = provenance.assets.find((asset: { file: string }) => asset.file === path);
      assert.equal(source.characterId, person.id.slice('demo:'.length));
      assert.equal(source.worldId, person.worldId);
      assert.equal(source.name, person.name);
      assert.ok(existsSync(new URL('../public' + path, import.meta.url)), path);
    }
  }
  for (const world of exploreWorlds) {
    for (const image of [world.image, world.illustration, ...world.people.map(person => person.image)].filter(Boolean)) {
      assert.ok(files.has(image), `Missing provenance: ${image}`);
      assert.ok(existsSync(fileURLToPath(new URL(`../public${image}`, import.meta.url))), `Missing asset: ${image}`);
    }
    for (const person of world.people) {
      assert.equal(person.worldId, world.id);
      assert.equal(person.worldName, world.name);
      assert.ok(person.bio.length > 0);
    }
  }
});

test('world search, topic filtering and saved worlds compose without leaking unrelated results', () => {
  const worlds = getExploreWorlds('zh');
  assert.deepEqual(filterExploreWorlds(worlds, ' 薄墨 ', '', []).map(world => world.id), ['thinink-plains']);
  assert.deepEqual(filterExploreWorlds(getExploreWorlds('en'), ' THININK ', '', []).map(world => world.id), ['thinink-plains']);
  assert.deepEqual(filterExploreWorlds(worlds, '海港镇', 'everyday', []).map(world => world.id), ['pawprint-harbor-town']);
  assert.deepEqual(filterExploreWorlds(worlds, '薄墨', 'future', []), []);
  assert.deepEqual(filterExploreWorlds(worlds, '', 'favorites', []), []);
  assert.deepEqual(filterExploreWorlds(worlds, '', 'favorites', ['prism-city-network']).map(world => world.id), ['prism-city-network']);
});

test('discovery companions keep the same portrait, avatar, greeting and voice in Home and Zhiyu', async () => {
  for (const locale of ['zh', 'en'] as const) {
    const { hero: { demo } } = await loadLandingContent(locale);
    const { chat, appPreview } = withDiscoveryPartners(demo);
    const people = getDiscoveryWorlds(locale).flatMap(world => world.people);
    assert.equal(people.length, 18);
    assert.equal(chat.agents[0]?.name, locale === 'zh' ? '叶小满' : 'Ye Xiaoman');
    assert.deepEqual(chat.agents.map(agent => agent.id), appPreview.zhiyu.partners.map(partner => partner.id));
    for (const person of people) {
      assert.ok(person.greeting);
      const home = chat.agents.find(agent => agent.id === person.id) ?? createExploreAgent(person, locale);
      const zhiyu = appPreview.zhiyu.partners.find(partner => partner.id === person.id) ?? toLocalAgentDemoPartner(home, locale);
      assert.equal(home.avatarUrl, person.avatarUrl);
      assert.equal(zhiyu.avatarUrl, person.avatarUrl);
      assert.equal(home.voiceUrl, person.voiceUrl);
      assert.equal(home.introduction?.referenceImageUrl, person.image);
      assert.equal(home.introduction?.greeting, person.greeting);
      assert.equal(home.introduction?.voicePreviewUrl, person.voiceUrl);
      assert.equal(home.introduction?.voiceSampleDurationSeconds, person.voiceDuration);
      assert.deepEqual(zhiyu.introduction, home.introduction);
    }
  }
});

test('world gallery, character discovery and companion directory remain distinct in both interface languages', async () => {
  for (const locale of ['zh', 'en'] as const) {
    const { hero: { demo } } = await loadLandingContent(locale);
    const props = { demo, onNavigate() {}, onAddPartner() {}, onChat() {} };
    const gallery = renderToStaticMarkup(createElement(DemoExploreSurface, props));
    assert.ok(gallery.includes(locale === 'zh' ? '南天门外包部' : 'South Gate Contractors'));
    assert.ok(gallery.includes(locale === 'zh' ? '山海 749' : 'Shanhai 749'));
    assert.ok(!gallery.includes(locale === 'zh' ? '薄墨平原' : 'Thinink Plains'));
    assert.ok(gallery.includes(locale === 'zh' ? '发现伙伴' : 'Discover companions'));
    assert.ok(!gallery.includes('/demo/storybook/'));
    const discovery = renderToStaticMarkup(createElement(DemoExploreSurface, { ...props, target: 'characters' }));
    const [first, second, other] = locale === 'zh' ? ['柯芬', '雅图', '唐龙'] : ['Ke Fen', 'Yatu', 'Tang Long'];
    assert.ok(discovery.includes(locale === 'zh' ? '叶小满' : 'Ye Xiaoman'));
    assert.ok(!discovery.includes(other));
    assert.ok(discovery.includes(locale === 'zh' ? '搜索角色' : 'Search characters'));
    assert.ok(discovery.includes(locale === 'zh' ? '全部专题' : 'All topics'));
    for (const person of getDiscoveryWorlds(locale).flatMap(world => world.people)) {
      assert.ok(discovery.includes(person.cardRole));
      assert.ok(discovery.includes(person.image));
      const label = (locale === 'zh' ? '试听声音' : 'Play voice') + ' · ' + person.name;
      assert.ok(discovery.includes(label), label);
    }
    const partners = renderToStaticMarkup(createElement(DemoExploreSurface, { ...props, target: 'partners' }));
    assert.ok(partners.includes(other));
    assert.ok(partners.includes(locale === 'zh' ? '我创建的' : 'Created by me'));
    const world = renderToStaticMarkup(createElement(DemoExploreSurface, { ...props, target: 'world:thinink-plains' }));
    assert.ok(world.includes(first));
    assert.ok(world.includes(second));
    assert.ok(!world.includes(other));
  }
});

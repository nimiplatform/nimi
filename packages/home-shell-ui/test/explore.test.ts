import { expect, it } from 'vitest';
import {
  characterDiscoveryQuery, selectExploreCharacters, selectWorldCatalogWorlds, selectWorldDiscoverySlots,
  selectWorldSpotlight, WORLD_ATLAS_LEAD_WORLD_IDS, WORLD_DISCOVERY_OPENING_IDS,
} from '../src/explore/catalog-model.js';
import { discoveryOrder, groupedCharacters } from './explore-cases.js';

it('keeps character source identity across overlap and preserves the ranking of a scoped search', () => {
  const first = groupedCharacters[0]!;
  const otherSource = { ...first, sourceRef: { ...first.sourceRef, kind: 'personaCharacter' }, displayName: 'Author' };
  const pages = [{ items: groupedCharacters }, { items: [first, otherSource] }];
  expect(characterDiscoveryQuery('', '')).toEqual({ diversify: true, limit: 100 });
  expect(selectExploreCharacters(pages, true).map(person => person.displayName)).toEqual([...discoveryOrder, 'Author']);
  for (const [query, world] of [['林', ''], ['', 'w-1']] as const) {
    const policy = characterDiscoveryQuery(query, world);
    expect(policy.limit).toBe(24);
    expect(selectExploreCharacters(pages, policy.diversify)).toEqual([...groupedCharacters, otherSource]);
  }
});

it('reserves a single spotlight and opening slot and keeps topic results in service order', () => {
  function world(id: string) {
    return { id, type: 'CREATOR', name: id, bannerUrl: 'https://example.com/image', characterCount: 0, personaCharacterCount: 0 };
  }
  const lead = world(WORLD_ATLAS_LEAD_WORLD_IDS[0]!);
  const opening = world(WORLD_DISCOVERY_OPENING_IDS[0]!);
  const other = { ...world('other'), bannerUrl: null };
  const pages = [{ items: [other, lead] }, { items: [lead, opening] }];
  const worlds = selectWorldCatalogWorlds(pages, '', '');
  const leads = selectWorldSpotlight(worlds, [lead, opening]);
  expect(leads).toEqual([lead]);
  const slots = selectWorldDiscoverySlots(worlds, [lead, opening], new Set(), new Set(leads.map(item => item.id)));
  expect(slots.slots.map(slot => slot.world)).toEqual([opening, other]);
  expect(selectWorldCatalogWorlds(pages, '', 'history')).toEqual([other, lead, opening]);
  expect(selectWorldCatalogWorlds(pages, '春', '')).toEqual([other, lead, opening]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createNimiAppCharacterDiscoveryClient, createNimiAppCharacterDiscoveryRuntimeClient } from './local-app-character-discovery.js';
import { toRuntimeCharacterSourceRefV3 } from '../../runtime/runtime-materialization-input.js';
import { parseNimiDesktopOpenIntent } from './desktop-open.js';

test('exact character lookup sends the full ref and rejects search mixing, another source and pagination', async () => {
  const ref = { kind: 'personaCharacter' as const, id: 'person', worldId: 'world', ownerAccountId: 'owner', sourceHash: 'a'.repeat(64) };
  let returned = ref, cursor = '';
  const client = createNimiAppCharacterDiscoveryRuntimeClient({
    async listLocalAppCharacterSources(input) {
      assert.deepEqual(input, { query: '', cursor: '', pageSize: 0, sourceRef: toRuntimeCharacterSourceRefV3(ref) });
      return { items: [{ sourceRef: toRuntimeCharacterSourceRefV3(returned), displayName: 'Person', summary: '', worldName: 'World',
        disposition: '', traits: [], topics: [], connectable: true }], nextCursor: cursor };
    },
    async connectLocalAppCharacterSource() { throw Error('Lookup must not create a partner'); },
  });
  const page = await client.listCharacters({ sourceRef: ref });
  assert.equal(page.items[0]?.existingPartner, null);
  await assert.rejects(client.listCharacters({ sourceRef: ref, query: '' }));
  returned = { ...ref, ownerAccountId: 'other' };
  await assert.rejects(client.listCharacters({ sourceRef: ref }));
  returned = ref; cursor = 'next';
  await assert.rejects(client.listCharacters({ sourceRef: ref }));
});

test('Character discovery carries the exact source, cursor and returned partner through the public client', async () => {
  const source = { kind: 'personaCharacter' as const, id: 'character', worldId: 'world', ownerAccountId: 'author', sourceHash: 'a'.repeat(64) };
  const partner = { agentHandle: `agent_ref_${'a'.repeat(43)}`, agentBinding: `agent_binding_${'b'.repeat(43)}`, activityAgentRef: 'agr_partner', displayName: 'Partner' };
  const reads: unknown[] = [], writes: unknown[] = [];
  const client = createNimiAppCharacterDiscoveryRuntimeClient({
    async listLocalAppCharacterSources(input) { reads.push(input); return { items: [{ sourceRef: toRuntimeCharacterSourceRefV3(source), displayName: 'Partner', summary: 'Public description', worldName: 'World', disposition: '', traits: [], topics: [], connectable: true, existingPartner: partner }], nextCursor: 'next' }; },
    async connectLocalAppCharacterSource(input) { writes.push(input); return { partner, created: false }; },
  });
  const page = await client.listCharacters({ query: 'Partner', cursor: 'cursor', pageSize: 10 });
  assert.deepEqual(reads, [{ query: 'Partner', cursor: 'cursor', pageSize: 10 }]);
  assert.deepEqual(page.items[0]?.sourceRef, source);
  assert.equal(page.items[0]?.existingPartner?.agentHandle, partner.agentHandle);
  const result = await client.connectCharacter({ sourceRef: source, requestId: 'explicit-request' });
  assert.equal(result.created, false); assert.equal(result.partner.agentHandle, partner.agentHandle);
  assert.deepEqual(writes, [{ sourceRef: toRuntimeCharacterSourceRefV3(source), requestId: 'explicit-request' }]);
  await assert.rejects(client.connectCharacter({ sourceRef: { ...source, accountId: 'injected' } as never, requestId: 'invalid' }));
  assert.equal(writes.length, 1);
});

test('Home world handoff accepts only an exact public world reference', () => {
  assert.deepEqual(parseNimiDesktopOpenIntent({ kind: 'open-world', worldId: 'world_123' }), { kind: 'open-world', worldId: 'world_123' });
  assert.throws(() => parseNimiDesktopOpenIntent({ kind: 'open-world', worldId: 'https://private' }));
  assert.throws(() => parseNimiDesktopOpenIntent({ kind: 'open-world', worldId: 'world_123', accountId: 'foreign' }));
});

test('public media belongs to one verified Persona detail and carries only display renditions', async () => {
  const sourceRef = { kind: 'personaCharacter' as const, id: 'person', worldId: 'world', ownerAccountId: 'owner', sourceHash: 'a'.repeat(64) };
  const display = { profileCoverUrl: 'https://assets.example.test/cover.webp', portraitUrl: null,
    referenceImageUrls: ['https://assets.example.test/reference.webp'], voicePreviewUrl: 'https://assets.example.test/audio-preview.mp3', hasUnavailableMedia: false };
  let media: unknown = display;
  const client = createNimiAppCharacterDiscoveryClient({
    async listCharacters() {
      return { items: [{ sourceRef, publicMedia: media, displayName: 'Person', summary: '', worldName: 'World',
        disposition: '', traits: [], topics: [], connectable: true, existingPartner: null, avatarUrl: null }], nextCursor: '' };
    },
    async connectCharacter() { throw Error('Read only'); },
  });
  const result = await client.listCharacters({ sourceRef });
  assert.deepEqual(result.items[0]?.publicMedia, display);
  assert.equal(Object.isFrozen(result.items[0]?.publicMedia?.referenceImageUrls), true);
  const selection = { sourceRef: { ...sourceRef, sourceHash: 'b'.repeat(64) } };
  const inFlight = client.listCharacters(selection);
  selection.sourceRef.sourceHash = sourceRef.sourceHash;
  await assert.rejects(inFlight);
  const catalog: { sourceRef?: typeof sourceRef } = {};
  const listing = client.listCharacters(catalog);
  catalog.sourceRef = sourceRef;
  await assert.rejects(listing);
  await assert.rejects(client.listCharacters({ query: '' }));
  await assert.rejects(client.listCharacters({ sourceRef: { ...sourceRef, sourceHash: 'b'.repeat(64) } }));
  for (const input of [null, undefined, { ...display, originalUrl: 'https://assets.example.test/original.bin' },
    { ...display, voicePreviewUrl: 'https://assets.example.test/v1/original.bin' },
    { ...display, voicePreviewUrl: 'https://assets.example.test/audio-preview.mp3?grant=x' },
    { ...display, portraitUrl: 'https://assets.example.test/portrait.webp?grant=x' },
    { ...display, profileCoverUrl: 'http://assets.example.test/cover.webp' },
    { ...display, referenceImageUrls: [null] }, { ...display, referenceImageUrls: Array(13).fill(display.profileCoverUrl) }]) {
    media = input;
    await assert.rejects(client.listCharacters({ sourceRef }));
  }
});

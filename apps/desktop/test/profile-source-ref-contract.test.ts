import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveCharacterSourceRefV3 } from '../src/shell/renderer/features/explore/character-source-materialization.js';
import {
  toAgentTargetSnapshotFromSummary,
  toHumanFriendTargetSummary,
} from '../src/shell/renderer/features/chat/chat-sidebar-targets.js';
import { toWorldListItem } from '../src/shell/renderer/features/world/world-list-model.js';

const sourceRef = {
  kind: 'personaCharacter' as const,
  id: 'persona-a',
  worldId: 'world-a',
  ownerAccountId: 'account-a',
  sourceHash: 'a'.repeat(64),
};

const worldCharacterSourceRef = {
  kind: 'worldCharacter' as const,
  id: 'character-a',
  worldId: 'world-a',
  worldEntityRef: {
    kind: 'worldEntity' as const,
    worldId: 'world-a',
    entityId: 'character-a',
  },
  sourceHash: 'b'.repeat(64),
};

test('shared Realm source materialization rejects nested sourceRef that does not match display identity', () => {
  assert.deepEqual(resolveCharacterSourceRefV3({
    id: 'persona-a',
    sourceKind: 'personaCharacter',
    sourceRef,
  }), sourceRef);

  assert.equal(resolveCharacterSourceRefV3({
    id: 'persona-a',
    sourceKind: 'personaCharacter',
    sourceRef: {
      ...sourceRef,
      id: 'persona-b',
    },
  }), null);
});

test('world list drops a Character sourceRef that belongs to another world', () => {
  const worldRecord = {
    id: 'world-a',
    name: 'World A',
    summary: 'World summary',
    media: {},
    stats: {},
    time: { mode: 'static', label: null, currentWorldTime: null },
    characters: [{
      id: worldCharacterSourceRef.id,
      name: 'Character A',
      sourceKind: worldCharacterSourceRef.kind,
      sourceRef: worldCharacterSourceRef,
    }],
  };

  assert.deepEqual(
    toWorldListItem(worldRecord).characters?.[0]?.sourceRef,
    worldCharacterSourceRef,
  );
  assert.equal(
    toWorldListItem({
      ...worldRecord,
      characters: [{
        ...worldRecord.characters[0],
        sourceRef: {
          ...worldCharacterSourceRef,
          worldId: 'world-b',
        },
      }],
    }).characters?.[0]?.sourceRef,
    null,
  );
});

test('human friend target summary rejects legacy isSource payloads', () => {
  assert.equal(toHumanFriendTargetSummary({
    id: 'account-a',
    displayName: 'Legacy-shaped Human',
    handle: 'account-a',
    isSource: false,
  }), null);
});

test('chat target projection accepts only canonical handle plus Runtime-issued anchor', () => {
  const target = toAgentTargetSnapshotFromSummary({
    id: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    source: 'agent',
    canonicalSessionId: 'anchor-a',
    title: 'Persona A',
    metadata: {
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      conversationAnchorId: 'anchor-a',
      displayName: 'Persona A',
    },
  });

  assert.equal(target?.agentHandle, 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.equal(target?.conversationAnchorId, 'anchor-a');
  assert.equal(Object.hasOwn(target ?? {}, 'localAgentRef'), false);
  assert.equal(toAgentTargetSnapshotFromSummary({
    id: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    source: 'agent',
    canonicalSessionId: 'anchor-a',
    title: 'Persona A',
    metadata: {
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      displayName: 'Persona A',
    },
  }), null);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { validateHomeDestination } from '../src/shell/renderer/app-shell/providers/home-navigation.js';

test('removed Home Agent routes reject instead of falling back to Nimi Chat', () => {
  assert.throws(() => validateHomeDestination({ id: 'chat', chat: { mode: 'agent', agentHandle: 'a', conversationAnchorId: 'anchor-a' } }));
  assert.throws(() => validateHomeDestination({ id: 'chat', chat: { mode: 'human' } }));
  assert.throws(() => validateHomeDestination({ id: 'contacts', chat: { mode: 'ai' } }));
  assert.equal(validateHomeDestination({ id: 'contacts' }).chat?.mode, 'human');
  assert.equal(validateHomeDestination({ id: 'chat' }).chat?.mode, 'ai');
});

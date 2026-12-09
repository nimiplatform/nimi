import assert from 'node:assert/strict';
import test from 'node:test';
import { validateHomeDestination } from '../src/shell/renderer/app-shell/providers/home-navigation.js';

test('Contacts accepts human conversations and rejects retired chat destinations', () => {
  assert.throws(() => validateHomeDestination({ id: 'chat', chat: { mode: 'agent', agentHandle: 'a', conversationAnchorId: 'anchor-a' } }));
  assert.throws(() => validateHomeDestination({ id: 'chat', chat: { mode: 'human' } }));
  assert.throws(() => validateHomeDestination({ id: 'contacts', chat: { mode: 'ai' } }));
  assert.equal(validateHomeDestination({ id: 'contacts' }).chat?.mode, 'human');
  assert.throws(() => validateHomeDestination({ id: 'chat' }));
});

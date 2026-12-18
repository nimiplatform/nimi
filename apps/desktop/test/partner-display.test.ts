import assert from 'node:assert/strict';
import test from 'node:test';
import type { NimiDisplayRequest, NimiDisplaySelection, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import { recallDesktopDisplay, requestDesktopDisplay } from '@nimiplatform/kit/features/avatar/headless';

const agentHandle = 'agent_ref_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as NimiLocalAppAgentHandle;
const target = { agentHandle, conversationAnchorId: 'anchor-a', receiverRef: 'one-time' };

function receiver(terminal: string) {
  const calls: NimiDisplayRequest[] = [];
  const selection: NimiDisplaySelection = {
    state: 'confirmation', receivers: [{ receiverRef: 'one-time', appId: 'community.viewer', displayName: 'Viewer',
      source: 'verified', formats: ['vrm', 'vrma'], interactive: false }],
    receiverRef: 'one-time', defaultReceiver: 'default', agentReceiver: 'partner', currentReceiver: 'previous',
    requestId: 'one-request', format: 'vrm', hasMotion: true, replacesOther: true, quiet: true, canPlay: false,
    needsLaunch: false,
  };
  return {
    calls,
    async request(input: NimiDisplayRequest) {
      calls.push(input);
      return { ...selection, state: input.action === 'prepare' || input.action === 'prepare-here' ? 'confirmation' : input.action === 'confirm'
        ? 'active' : input.action === 'cancel' ? 'cancelled' : terminal };
    },
  };
}

test('one-time display waits for real visibility and sends no preference change', async () => {
  const client = receiver('visible');
  const result = await requestDesktopDisplay(client, target, async selection => {
    assert.deepEqual(client.calls, [{ ...target, action: 'prepare' }]);
    assert.equal(selection.receivers[0]?.appId, 'community.viewer');
    assert.ok(selection.hasMotion && selection.replacesOther);
    return true;
  });
  assert.equal(result.state, 'visible');
  assert.equal(result.canPlay, false);
  assert.deepEqual(client.calls.slice(1), ['confirm', 'status'].map(action => ({ agentHandle, action, requestId: 'one-request' })));
});

test('selecting a partner in the receiving App confirms only its own Runtime selection', async () => {
  const client = receiver('visible');
  const result = await requestDesktopDisplay(client, { agentHandle, here: true }, async selection => selection.receiverRef === 'one-time');
  assert.equal(result.state, 'visible');
  assert.deepEqual(client.calls, [
    { action: 'prepare-here', agentHandle },
    { action: 'confirm', agentHandle, requestId: 'one-request' },
    { action: 'status', agentHandle, requestId: 'one-request' },
  ]);
});

test('departing during confirmation cancels without launching or exposing material', async () => {
  const client = receiver('visible');
  const result = await requestDesktopDisplay(client, target, async () => false);
  assert.equal(result.state, 'cancelled');
  assert.deepEqual(client.calls.map(input => input.action), ['prepare', 'cancel']);
});

test('successful activation followed by loss cannot count as an opened window', async () => {
  const client = receiver('released');
  const result = await requestDesktopDisplay(client, target, async () => true);
  assert.equal(result.state, 'released');
  assert.deepEqual(client.calls.map(input => input.action), ['prepare', 'confirm', 'status']);
});

test('a visible window waiting on an old speaker remains a silent display', async () => {
  const client = receiver('visible-awaiting-release');
  const result = await requestDesktopDisplay(client, target, async () => true);
  assert.equal(result.state, 'visible-awaiting-release');
  assert.equal(result.canPlay, false);
  assert.deepEqual(client.calls.map(input => input.action), ['prepare', 'confirm', 'status']);
});

test('recall waits for the same receiver, ignoring a different stored preference', async () => {
  const client = receiver('visible');
  const result = await recallDesktopDisplay({
    request: async input => ({
      ...await client.request(input), state: input.action === 'recall' ? 'recalling' : 'visible',
      currentReceiver: target.receiverRef, receiverRef: 'partner',
    }),
  }, target);
  assert.equal(result.state, 'visible');
  assert.deepEqual(client.calls, [
    { ...target, action: 'recall' },
    { action: 'list', agentHandle, conversationAnchorId: target.conversationAnchorId },
  ]);
});

test('a different window appearing during recall is not a successful handoff', async () => {
  const client = receiver('visible');
  const result = await recallDesktopDisplay({
    request: async input => ({
      ...await client.request(input), state: input.action === 'recall' ? 'recalling' : 'visible',
      currentReceiver: input.action === 'recall' ? target.receiverRef : 'unrelated',
    }),
  }, target);
  assert.equal(result.state, 'released');
  assert.deepEqual(client.calls.map(input => input.action), ['recall', 'list']);
});

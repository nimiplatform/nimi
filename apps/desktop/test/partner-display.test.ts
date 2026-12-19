import assert from 'node:assert/strict';
import test from 'node:test';
import type { NimiDisplayRequest, NimiDisplaySelection, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import {
  formatDisplayReceiverName,
  partitionDisplayReceivers,
  recallDesktopDisplay,
  requestDesktopDisplay,
} from '@nimiplatform/kit/features/avatar/headless';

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

test('confirm failure rethrows without issuing a redundant Kit-side cancel that could revoke a claimed handoff', async () => {
  const calls: string[] = [];
  const base = receiver('visible');
  await assert.rejects(
    requestDesktopDisplay({
      request: async input => {
        calls.push(input.action);
        if (input.action === 'confirm') throw new Error('launch-failed');
        return base.request(input);
      },
    }, target, async () => true),
    /launch-failed/,
  );
  assert.deepEqual(calls, ['prepare', 'confirm']);
});

test('confirm returning already-claimed prepare state continues observing until visible', async () => {
  const calls: string[] = [];
  const base = receiver('visible');
  let statusCalls = 0;
  const result = await requestDesktopDisplay({
    request: async input => {
      calls.push(input.action);
      if (input.action === 'confirm') {
        return { ...(await base.request(input)), state: 'prepare', needsLaunch: false };
      }
      if (input.action === 'status') {
        statusCalls += 1;
        return { ...(await base.request(input)), state: statusCalls === 1 ? 'active' : 'visible' };
      }
      return base.request(input);
    },
  }, target, async () => true);
  assert.equal(result.state, 'visible');
  assert.deepEqual(calls, ['prepare', 'confirm', 'status', 'status']);
});

test('timeout cancel racing with late activation falls back to final status instead of throwing', async () => {
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const calls: string[] = [];
    const base = receiver('pending');
    const result = await requestDesktopDisplay({
      request: async input => {
        calls.push(input.action);
        if (input.action === 'confirm') {
          // Simulate slow cold launch exhausting the 43s client budget before confirm returns.
          now += 44_000;
          return { ...(await base.request(input)), state: 'pending' };
        }
        if (input.action === 'cancel') {
          throw new Error('display already active');
        }
        if (input.action === 'status') {
          return { ...(await base.request(input)), state: 'visible' };
        }
        return base.request(input);
      },
    }, target, async () => true);
    assert.equal(result.state, 'visible');
    assert.deepEqual(calls, ['prepare', 'confirm', 'cancel', 'status']);
  } finally {
    Date.now = realNow;
  }
});

test('aborting requestDesktopDisplay stops post-confirm observation without cancelling an already-confirmed display', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const base = receiver('pending');
  const result = await requestDesktopDisplay({
    request: async input => {
      calls.push(input.action);
      if (input.action === 'confirm') {
        controller.abort();
        return { ...(await base.request(input)), state: 'pending' };
      }
      return base.request(input);
    },
  }, target, async () => true, { signal: controller.signal });
  assert.equal(result.state, 'aborted');
  assert.deepEqual(calls, ['prepare', 'confirm']);
});

test('aborting recallDesktopDisplay stops polling immediately', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const base = receiver('visible');
  const result = await recallDesktopDisplay({
    request: async input => {
      calls.push(input.action);
      if (input.action === 'recall') {
        controller.abort();
        return { ...(await base.request(input)), state: 'recalling' };
      }
      return base.request(input);
    },
  }, target, { signal: controller.signal });
  assert.equal(result.state, 'aborted');
  assert.deepEqual(calls, ['recall']);
});

test('shared display helpers disambiguate duplicate receiver names and partition development receivers', () => {
  const selection: NimiDisplaySelection = {
    state: 'list',
    receivers: [
      { receiverRef: 'ref-aaaaaaaa', appId: 'org.one.viewer', displayName: 'Viewer', source: 'verified', formats: ['glb'], interactive: false },
      { receiverRef: 'ref-bbbbbbbb', appId: 'org.two.viewer', displayName: 'Viewer', source: 'verified', formats: ['glb'], interactive: false },
      { receiverRef: 'ref-cccccccc', appId: 'org.dev.viewer', displayName: 'DevViewer', source: 'local_development', formats: ['glb'], interactive: false },
    ],
    receiverRef: '',
    defaultReceiver: 'ref-bbbbbbbb',
    agentReceiver: '',
    currentReceiver: '',
    requestId: '',
    format: 'glb',
    hasMotion: false,
    replacesOther: false,
    quiet: false,
    canPlay: false,
    needsLaunch: false,
  };
  assert.equal(formatDisplayReceiverName(selection, selection.receivers[0]!), 'Viewer · org.one.viewer');
  assert.equal(formatDisplayReceiverName(selection, selection.receivers[1]!), 'Viewer · org.two.viewer');
  const partitioned = partitionDisplayReceivers(selection);
  assert.equal(partitioned.preferred, 'ref-bbbbbbbb');
  assert.equal(partitioned.primary[0]?.receiverRef, 'ref-bbbbbbbb');
  assert.deepEqual(partitioned.development.map(r => r.receiverRef), ['ref-cccccccc']);
});

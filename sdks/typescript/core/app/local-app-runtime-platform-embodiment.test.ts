import assert from 'node:assert/strict';
import test from 'node:test';

import type { NimiLocalAppAgentHandle } from './local-app-agent-selector.js';
import {
  createNimiLocalAppEmbodimentClient,
  type NimiLocalAppEmbodimentShell,
} from './local-app-runtime-platform-embodiment.js';

const HANDLE = `agent_ref_${'a'.repeat(43)}` as NimiLocalAppAgentHandle;

test('a running viewer asks for its own registration without guessing a receiver', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppEmbodimentClient({
    async request(input) {
      calls.push(input);
      return { receivers: [], defaultReceiver: 'another', agentReceiver: '', currentReceiver: '', receiverRef: '',
        requestId: '', state: 'unavailable', format: 'self', hasMotion: false, replacesOther: false,
        quiet: false, canPlay: false, needsLaunch: false };
    },
    async snapshot() { throw new Error('unexpected snapshot'); },
    async subscribe() { throw new Error('unexpected subscription'); },
    async receive() { throw new Error('unexpected receipt'); },
  });
  const input = { action: 'prepare-here', agentHandle: HANDLE } as const;
  await assert.rejects(client.request({ ...input, receiverRef: 'another' }));
  assert.equal((await client.request(input)).state, 'unavailable');
  assert.deepEqual(calls, [{ ...input, receiverRef: '', conversationAnchorId: '', requestId: '' }]);
});

function base(sequence: string) {
  return { sequence, observedAt: { seconds: '1', nanos: 2 }, provenance: 'runtime_agent_owner' };
}

test('recall is an active poll on the existing window, never a new grant or another window', async () => {
  const client = createNimiLocalAppEmbodimentClient({
    async request() { throw new Error('no launch expected'); },
    async snapshot() { throw new Error('unexpected snapshot'); },
    async subscribe() { throw new Error('unexpected subscription'); },
    async receive() {
      return { state: 'recall', displayId: 'bound', agentHandle: HANDLE, conversationAnchorId: 'live',
        displayName: 'Companion', format: 'self', hasMotion: false, revision: '1',
        quiet: true, autoplay: true, canPlay: false, voiceId: '', voiceMediaType: '', voiceTurnRef: '',
        data: new Uint8Array(), total: 0, signals: null };
    },
  });
  const current = await client.receive({ action: 'poll', displayId: 'bound' });
  assert.equal(current.state, 'active');
  assert.equal(current.recall, true);
  assert.equal(current.canPlay, false);
  await assert.rejects(client.receive({ action: 'poll' }));
  await assert.rejects(client.receive({ action: 'poll', displayId: 'other' }));
  await assert.rejects(client.receive({ action: 'activate', displayId: 'bound' }));
});

test('visible but muted display sends a single receipt without requesting audible playback', async () => {
  const calls: unknown[] = [];
  const client = createNimiLocalAppEmbodimentClient({
    async request() { throw new Error('unexpected request'); },
    async snapshot() { throw new Error('unexpected snapshot'); },
    async subscribe() { throw new Error('unexpected subscription'); },
    async receive(input) {
      calls.push(input);
      return {
        state: 'active', displayId: input.displayId, agentHandle: HANDLE, conversationAnchorId: 'anchor-1',
        displayName: 'Companion', format: 'self', hasMotion: false, revision: '1',
        quiet: false, autoplay: true, canPlay: false, voiceId: '', voiceMediaType: '', voiceTurnRef: '',
        data: new Uint8Array(), total: 0, signals: null,
      };
    },
  });
  const delivery = await client.receive({ action: 'muted', displayId: 'display-1' });
  assert.equal(delivery.canPlay, false);
  assert.equal(delivery.autoplay, true);
  assert.equal(delivery.quiet, false);
  assert.deepEqual(calls, [{ action: 'muted', displayId: 'display-1', material: '', offset: 0, voiceId: '' }]);
});

test('canonical embodiment client projects bounded snapshot and ordered events', async () => {
  const calls: unknown[] = [];
  let canceled = false;
  const shell: NimiLocalAppEmbodimentShell = {
      request: async () => { throw new Error("unexpected request"); }, receive: async () => { throw new Error("unexpected receipt"); },
    async snapshot(input) {
      calls.push(input);
      return {
        ...base('4'),
        activity: { name: 'thinking', category: 'interaction', intensity: '', source: 'runtime', turnRef: 'turn-1' },
        emotion: { name: 'happy', source: 'runtime' },
        posture: { actionFamily: 'support', interruptMode: 'cautious' },
        voiceTiming: { phase: 'active', durationMillis: 640, deadlineOffsetMillis: 80, turnRef: 'turn-1', correlationRef: 'voice-1' },
      };
    },
    async subscribe(input) {
      calls.push(input);
      return {
        events: (async function* () {
          yield { ...base('5'), kind: 'activity', payload: { name: 'speaking', category: 'interaction', intensity: '', source: 'runtime', turnRef: 'turn-1' } };
          yield { ...base('6'), kind: 'voice-timing', payload: { phase: 'completed', durationMillis: 700, deadlineOffsetMillis: 90, turnRef: 'turn-1', correlationRef: 'voice-1' } };
        }()),
        async cancel() { canceled = true; },
      };
    },
  };
  const client = createNimiLocalAppEmbodimentClient(shell);
  const scope = { agentHandle: HANDLE, conversationAnchorId: 'anchor-1' };
  const snapshot = await client.snapshot(scope);
  assert.equal(snapshot.activity?.name, 'thinking');
  assert.equal(snapshot.voiceTiming?.phase, 'active');
  assert.deepEqual(calls[0], scope);

  const subscription = await client.subscribe({ ...scope, afterSequence: '4' });
  const events = [];
  for await (const event of subscription) events.push(event);
  assert.deepEqual(events.map((event) => [event.sequence, event.kind]), [['5', 'activity'], ['6', 'voice-timing']]);
  assert.deepEqual(calls[1], { ...scope, afterSequence: '4' });
  await subscription.cancel();
  assert.equal(canceled, true);
});

test('canonical embodiment client rejects authority, renderer, raw identity, and unbounded timing', async () => {
  let calls = 0;
  const shell: NimiLocalAppEmbodimentShell = {
      request: async () => { throw new Error("unexpected request"); }, receive: async () => { throw new Error("unexpected receipt"); },
    async snapshot() {
      calls++;
      return {
        ...base('1'), activity: null, emotion: null, posture: null,
        voiceTiming: { phase: 'active', durationMillis: 86_400_001, deadlineOffsetMillis: 0, turnRef: 'turn-1', correlationRef: 'voice-1' },
      };
    },
    async subscribe() { throw new Error('not reached'); },
  };
  const client = createNimiLocalAppEmbodimentClient(shell);
  await assert.rejects(() => client.snapshot({
    agentHandle: HANDLE,
    conversationAnchorId: 'anchor-1',
    ownerUserId: 'raw-owner',
  } as never));
  assert.equal(calls, 0);
  await assert.rejects(() => client.snapshot({ agentHandle: HANDLE, conversationAnchorId: 'anchor-1' }));
  assert.equal(calls, 1);

  const rawShell: NimiLocalAppEmbodimentShell = {
      request: async () => { throw new Error("unexpected request"); }, receive: async () => { throw new Error("unexpected receipt"); },
    async snapshot() {
      return {
        ...base('2'), activity: null, emotion: null, posture: null, voiceTiming: null,
        rendererCommand: { expression: 'smile' },
      };
    },
    async subscribe() { throw new Error('not reached'); },
  };
  await assert.rejects(() => createNimiLocalAppEmbodimentClient(rawShell).snapshot({
    agentHandle: HANDLE,
    conversationAnchorId: 'anchor-1',
  }));
});

test('canonical embodiment client enforces proto uint64 cursors before transport and projection', async () => {
  const subscribeInputs: unknown[] = [];
  let snapshotSequence = '18446744073709551615';
  const shell: NimiLocalAppEmbodimentShell = {
      request: async () => { throw new Error("unexpected request"); }, receive: async () => { throw new Error("unexpected receipt"); },
    async snapshot() {
      return {
        ...base(snapshotSequence),
        activity: null,
        emotion: null,
        posture: null,
        voiceTiming: null,
      };
    },
    async subscribe(input) {
      subscribeInputs.push(input);
      return { events: (async function* () {})(), async cancel() {} };
    },
  };
  const client = createNimiLocalAppEmbodimentClient(shell);
  const scope = { agentHandle: HANDLE, conversationAnchorId: 'anchor-1' };

  await client.subscribe({ ...scope, afterSequence: '18446744073709551615' });
  assert.equal(subscribeInputs.length, 1);
  await assert.rejects(() => client.subscribe({
    ...scope,
    afterSequence: '18446744073709551616',
  }));
  assert.equal(subscribeInputs.length, 1);

  assert.equal((await client.snapshot(scope)).sequence, '18446744073709551615');
  snapshotSequence = '18446744073709551616';
  await assert.rejects(() => client.snapshot(scope));
});

test('display client classifies caller errors as input-invalid and copies cross-realm bytes', async () => {
  const vm = await import('node:vm');
  const foreignBytes = vm.runInNewContext('Uint8Array.of(10, 20, 30)') as Uint8Array;
  const client = createNimiLocalAppEmbodimentClient({
    async request() { throw new Error('not called'); },
    async snapshot() { throw new Error('not called'); },
    async subscribe() { throw new Error('not called'); },
    async receive() {
      return {
        state: 'active', displayId: 'disp-1', agentHandle: HANDLE, conversationAnchorId: 'anchor-1',
        displayName: 'Companion', format: 'glb', hasMotion: false, revision: '1',
        quiet: false, autoplay: false, canPlay: false, voiceId: '', voiceMediaType: '', voiceTurnRef: '',
        data: foreignBytes, total: 3, signals: null,
      };
    },
  });

  await assert.rejects(
    () => client.request({ action: 'recall', agentHandle: HANDLE }),
    { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' },
  );
  await assert.rejects(
    () => client.receive({ action: 'read', displayId: 'disp-1' }),
    { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' },
  );

  const delivery = await client.receive({ action: 'read', displayId: 'disp-1', material: 'body', offset: 0 });
  assert.ok(delivery.data instanceof Uint8Array);
  assert.deepEqual([...delivery.data], [10, 20, 30]);
  foreignBytes[0] = 99;
  assert.equal(delivery.data[0], 10);
});

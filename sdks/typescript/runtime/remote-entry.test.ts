import assert from 'node:assert/strict';
import test from 'node:test';
import { connectRemoteRuntime, createBrowserRuntimePeer } from '@nimiplatform/sdk/runtime/remote';
import type { RuntimeClientSession } from '@nimiplatform/sdk/realm/runtime-client';
import { createNimiError } from '../types/index.js';
import type { RuntimeConnectionStateDto } from '../core-generated/realm-typed-client.js';

function negotiation(lifetime: number, read: (time: number, signal: AbortSignal) => Promise<void>) {
  const started = Date.now();
  const request = {
    bindingId: 'primary', connectionId: 'attempt', status: 'pending', answerSdp: null,
    expiresAt: new Date(started + lifetime).toISOString(), rejectionReason: null,
  } satisfies RuntimeConnectionStateDto;
  const controller = new AbortController();
  let offers = 0;
  const polls: number[] = [];
  const session = {
    active: true, signal: controller.signal, read: async () => ({
      primary: { bindingId: 'primary', presence: 'recently_online' }, source: { role: 'official_manager', sourceRevision: 1 }, stunUrls: [],
    }),
    createConnection: async () => { offers++; return request; },
    readConnection: async (id: string, binding: string, signal: AbortSignal) => {
      assert.equal(id, request.connectionId);
      assert.equal(binding, request.bindingId);
      polls.push(Date.now() - started);
      await read(polls.at(-1)!, signal);
      return { ...request, status: 'answered', answerSdp: 'v=0' };
    },
  } as unknown as RuntimeClientSession;
  const listen = () => () => {};
  const peerFactory = () => ({
    createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0' }), localDescription: { type: 'offer', sdp: 'v=0' },
    iceGatheringState: 'complete', connectionState: 'new', close() {}, onGatheringChange: listen, onConnectionChange: listen,
    async setLocalDescription() {}, async setRemoteDescription() {}, createDataChannel: () => ({
      readyState: 'open', bufferedAmount: 0, send() {}, close() {}, onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
    }),
  });
  const result = connectRemoteRuntime(session, { peerFactory });
  return { result, polls, offers: () => offers, cancel: () => controller.abort() };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const limited = (retryAfterMs?: number) => createNimiError({
  message: 'Too many requests', reasonCode: 'AUTH_RATE_LIMITED', source: 'realm',
  details: { status: 429, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) },
});

test('a throttled connection poll waits the full Retry-After and retrieves the same accepted offer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const run = negotiation(75_000, async time => { if (time === 300) throw limited(40_000); });
  await flush();
  t.mock.timers.tick(300); await flush();
  t.mock.timers.tick(39_999); await flush();
  assert.deepEqual(run.polls, [300]);
  t.mock.timers.tick(1);
  const connected = await run.result;
  assert.equal(connected.role, 'official_manager');
  assert.deepEqual(run.polls, [300, 40_300]);
  assert.equal(run.offers(), 1);
  connected.close();
});

test('a missing or unusable Retry-After preserves the Realm failure without submitting a second offer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const retryAfter of [undefined, 6000]) {
    const error = limited(retryAfter);
    const run = negotiation(5000, async () => { throw error; });
    const rejected = assert.rejects(run.result, candidate => candidate === error);
    await flush();
    t.mock.timers.tick(300); await rejected;
    assert.deepEqual(run.polls, [300]);
    assert.equal(run.offers(), 1);
  }
});

test('expiry aborts an outstanding read and sign-out cancels a rate-limited wait', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const scenario of ['expiry', 'sign-out']) {
    const run = negotiation(5000, async (_time, signal) => {
      if (scenario === 'sign-out') throw limited(2000);
      await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    const rejected = assert.rejects(run.result, { reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' });
    await flush();
    t.mock.timers.tick(300); await flush();
    if (scenario === 'sign-out') run.cancel();
    else t.mock.timers.tick(4700);
    await rejected;
    t.mock.timers.tick(90000);
    assert.deepEqual(run.polls, [300]);
    assert.equal(run.offers(), 1);
  }
});

test('reconnecting a retained view cannot issue an offer for another binding or source revision', async () => {
  const session = { active: true, read: async () => ({
    primary: { bindingId: 'new-binding', presence: 'recently_online' }, source: { sourceRevision: 2 },
  }) } as RuntimeClientSession;
  for (const [expected, reasonCode] of [
    [{ expectedBindingId: 'old-binding' }, 'PRIMARY_RUNTIME_BINDING_CHANGED'],
    [{ expectedSourceRevision: 1 }, 'RUNTIME_CLIENT_SOURCE_CHANGED'],
  ] as const) {
    await assert.rejects(connectRemoteRuntime(session, { ...expected, peerFactory() { throw new Error('must not offer'); } }), { reasonCode });
  }
});

test('public remote entry refuses an inactive context before discovery or platform effects', async () => {
  let effects = 0;
  await assert.rejects(connectRemoteRuntime({ active: false } as RuntimeClientSession, {
    peerFactory: () => { effects++; throw new Error('must not create a peer'); },
  }), { reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' });
  assert.equal(effects, 0);
});

test('public browser adapter remains explicitly unavailable without browser WebRTC', () => {
  assert.equal(typeof globalThis.RTCPeerConnection, 'undefined');
  assert.throws(() => createBrowserRuntimePeer([]), { reasonCode: 'SDK_RUNTIME_REMOTE_ADAPTER_REQUIRED' });
});

test('offline and unknown primary presence fail before creating an offer', async () => {
  for (const [presence, reasonCode] of [
    ['offline', 'PRIMARY_RUNTIME_OFFLINE'],
    ['unknown', 'RUNTIME_COORDINATION_UNAVAILABLE'],
  ]) {
    const session = { active: true, read: async () => ({ primary: { presence } }) } as RuntimeClientSession;
    await assert.rejects(connectRemoteRuntime(session, {
      peerFactory: () => { throw new Error('must not create a peer'); },
    }), { reasonCode });
  }
});

async function establishPeer(disconnectGraceMs?: number) {
  const controller = new AbortController();
  let connectionState = 'connected';
  const listeners = new Set<() => void>();
  const states: string[] = [];
  let peerClosed = 0;
  const session = {
    active: true,
    signal: controller.signal,
    identity: { accountId: 'A', appId: 'unit', clientId: 'unit.web', contextId: 'ctx-1', realmEnvironmentId: 'unit', expiresAt: '2099-01-01T00:00:00Z' },
    read: async () => ({
      primary: { bindingId: 'primary', presence: 'recently_online' },
      source: { role: 'official_manager', sourceRevision: 1 },
      stunUrls: [],
    }),
    createConnection: async () => ({
      bindingId: 'primary', connectionId: 'conn-1', status: 'pending', answerSdp: null,
      expiresAt: new Date(Date.now() + 60_000).toISOString(), rejectionReason: null,
    }),
    readConnection: async () => ({
      bindingId: 'primary', connectionId: 'conn-1', status: 'answered', answerSdp: 'v=0',
      expiresAt: new Date(Date.now() + 60_000).toISOString(), rejectionReason: null,
    }),
  } as unknown as RuntimeClientSession;
  const listen = () => () => {};
  const peerFactory = () => ({
    createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0' }),
    localDescription: { type: 'offer', sdp: 'v=0' },
    iceGatheringState: 'complete',
    get connectionState() { return connectionState; },
    close() { peerClosed += 1; },
    onGatheringChange: listen,
    onConnectionChange(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async setLocalDescription() {},
    async setRemoteDescription() {},
    createDataChannel: () => ({
      readyState: 'open', bufferedAmount: 0, send() {}, close() {},
      onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
    }),
  });
  const pending = connectRemoteRuntime(session, {
    peerFactory,
    ...(disconnectGraceMs !== undefined ? { disconnectGraceMs } : {}),
    onState: state => { states.push(state); },
  });
  return {
    pending,
    states,
    peerClosed: () => peerClosed,
    emitState(next: string) {
      connectionState = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

test('transient ICE disconnected -> connected within the 15s grace window keeps the peer open', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const harness = await establishPeer();
  await flush();
  t.mock.timers.tick(300);
  const connected = await harness.pending;
  assert.equal(connected.closed, false);

  harness.emitState('disconnected');
  t.mock.timers.tick(8000);
  // Repeat disconnected must not close early or extend grace.
  harness.emitState('disconnected');
  t.mock.timers.tick(6999);
  assert.equal(connected.closed, false);

  // Recovering to connected cancels the grace timer cleanly.
  harness.emitState('connected');
  t.mock.timers.tick(20_000);
  assert.equal(connected.closed, false);
  assert.equal(harness.peerClosed(), 0);
  assert.equal(harness.states.includes('closed'), false);

  connected.close();
  assert.equal(connected.closed, true);
});

test('sustained ICE disconnected past grace closes the peer without extending on repeat events, and failed closes immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sustained = await establishPeer();
  await flush();
  t.mock.timers.tick(300);
  const peerA = await sustained.pending;

  sustained.emitState('disconnected');
  t.mock.timers.tick(10_000);
  // Repeat disconnected at 10000ms must not reset the 15000ms deadline.
  sustained.emitState('disconnected');
  t.mock.timers.tick(4999);
  assert.equal(peerA.closed, false);
  t.mock.timers.tick(1);
  assert.equal(peerA.closed, true);
  assert.equal(sustained.peerClosed(), 1);
  assert.equal(sustained.states.at(-1), 'closed');

  const customGrace = await establishPeer(250);
  await flush();
  t.mock.timers.tick(300);
  const peerB = await customGrace.pending;
  customGrace.emitState('disconnected');
  t.mock.timers.tick(249);
  assert.equal(peerB.closed, false);
  t.mock.timers.tick(1);
  assert.equal(peerB.closed, true);

  const failed = await establishPeer();
  await flush();
  t.mock.timers.tick(300);
  const peerC = await failed.pending;
  failed.emitState('failed');
  assert.equal(peerC.closed, true);
});

test('awaiting_pc_approval is non-terminal on both initial createConnection and readConnection polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const initialStatus of ['pending', 'awaiting_pc_approval'] as const) {
    const started = Date.now();
    const states: string[] = [];
    let pollCount = 0;
    const controller = new AbortController();
    const baseDto = {
      bindingId: 'primary',
      connectionId: 'conn-approval',
      answerSdp: null,
      expiresAt: new Date(started + 60_000).toISOString(),
      rejectionReason: null,
    };
    const session = {
      active: true,
      signal: controller.signal,
      read: async () => ({
        primary: { bindingId: 'primary', presence: 'recently_online' },
        source: { role: 'official_manager', sourceRevision: 1 },
        stunUrls: [],
      }),
      createConnection: async () => ({ ...baseDto, status: initialStatus }),
      readConnection: async () => {
        pollCount += 1;
        if (pollCount <= 2) {
          return { ...baseDto, status: 'awaiting_pc_approval' };
        }
        return { ...baseDto, status: 'answered', answerSdp: 'v=0' };
      },
    } as unknown as RuntimeClientSession;
    const listen = () => () => {};
    const peerFactory = () => ({
      createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0' }),
      localDescription: { type: 'offer', sdp: 'v=0' },
      iceGatheringState: 'complete',
      connectionState: 'connected',
      close() {},
      onGatheringChange: listen,
      onConnectionChange: listen,
      async setLocalDescription() {},
      async setRemoteDescription() {},
      createDataChannel: () => ({
        readyState: 'open', bufferedAmount: 0, send() {}, close() {},
        onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
      }),
    });
    const pending = connectRemoteRuntime(session, {
      peerFactory,
      onState: state => { states.push(state); },
    });
    await flush();
    if (initialStatus === 'awaiting_pc_approval') {
      assert.equal(states.includes('awaiting-pc-approval'), true);
    }
    t.mock.timers.tick(300); await flush();
    assert.equal(states.includes('awaiting-pc-approval'), true);
    t.mock.timers.tick(300); await flush();
    t.mock.timers.tick(300);
    const connected = await pending;
    assert.equal(pollCount, 3);
    assert.equal(states.filter(s => s === 'awaiting-pc-approval').length, 1);
    assert.equal(states.at(-1), 'connected');
    connected.close();
  }
});

test('fast-initial Answer polling runs every 300ms for the first 3000ms then backs off to 1500ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const started = Date.now();
  const polls: number[] = [];
  const controller = new AbortController();
  const baseDto: RuntimeConnectionStateDto = {
    bindingId: 'primary',
    connectionId: 'conn-backoff',
    status: 'pending',
    answerSdp: null,
    expiresAt: new Date(started + 60_000).toISOString(),
    rejectionReason: null,
  };
  const session = {
    active: true,
    signal: controller.signal,
    read: async () => ({
      primary: { bindingId: 'primary', presence: 'recently_online' },
      source: { role: 'official_manager', sourceRevision: 1 },
      stunUrls: [],
    }),
    createConnection: async () => baseDto,
    readConnection: async () => {
      polls.push(Date.now() - started);
      if (polls.length < 13) {
        return { ...baseDto, status: 'pending' };
      }
      return { ...baseDto, status: 'answered', answerSdp: 'v=0' };
    },
  } as unknown as RuntimeClientSession;
  const listen = () => () => {};
  const peerFactory = () => ({
    createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0' }),
    localDescription: { type: 'offer', sdp: 'v=0' },
    iceGatheringState: 'complete',
    connectionState: 'connected',
    close() {},
    onGatheringChange: listen,
    onConnectionChange: listen,
    async setLocalDescription() {},
    async setRemoteDescription() {},
    createDataChannel: () => ({
      readyState: 'open', bufferedAmount: 0, send() {}, close() {},
      onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
    }),
  });

  const pending = connectRemoteRuntime(session, { peerFactory });
  await flush();

  // First 3000ms: 10 fast polls at 300ms intervals.
  for (let i = 0; i < 10; i += 1) {
    t.mock.timers.tick(300);
    await flush();
  }
  assert.deepEqual(polls, [300, 600, 900, 1200, 1500, 1800, 2100, 2400, 2700, 3000]);

  // After 3000ms, interval backs off to 1500ms: no poll at 4499ms, fires at 4500ms.
  t.mock.timers.tick(1499);
  await flush();
  assert.equal(polls.length, 10);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(polls.slice(10), [4500]);

  // Next polls also stay at 1500ms (6000ms, 7500ms).
  t.mock.timers.tick(1500);
  await flush();
  assert.deepEqual(polls.slice(10), [4500, 6000]);
  t.mock.timers.tick(1500);
  const connected = await pending;
  assert.deepEqual(polls, [300, 600, 900, 1200, 1500, 1800, 2100, 2400, 2700, 3000, 4500, 6000, 7500]);
  connected.close();
});

test('a 429 during the fast-poll window permanently backs off to at least 1500ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const started = Date.now();
  const polls: number[] = [];
  const controller = new AbortController();
  const baseDto: RuntimeConnectionStateDto = {
    bindingId: 'primary',
    connectionId: 'conn-429-fast',
    status: 'pending',
    answerSdp: null,
    expiresAt: new Date(started + 60_000).toISOString(),
    rejectionReason: null,
  };
  const session = {
    active: true,
    signal: controller.signal,
    read: async () => ({
      primary: { bindingId: 'primary', presence: 'recently_online' },
      source: { role: 'official_manager', sourceRevision: 1 },
      stunUrls: [],
    }),
    createConnection: async () => baseDto,
    readConnection: async () => {
      polls.push(Date.now() - started);
      if (polls.length === 1) throw limited(500);
      if (polls.length === 2) return { ...baseDto, status: 'pending' };
      return { ...baseDto, status: 'answered', answerSdp: 'v=0' };
    },
  } as unknown as RuntimeClientSession;
  const listen = () => () => {};
  const peerFactory = () => ({
    createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0' }),
    localDescription: { type: 'offer', sdp: 'v=0' },
    iceGatheringState: 'complete',
    connectionState: 'connected',
    close() {},
    onGatheringChange: listen,
    onConnectionChange: listen,
    async setLocalDescription() {},
    async setRemoteDescription() {},
    createDataChannel: () => ({
      readyState: 'open', bufferedAmount: 0, send() {}, close() {},
      onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
    }),
  });

  const pending = connectRemoteRuntime(session, { peerFactory });
  await flush();
  t.mock.timers.tick(300); await flush();
  assert.deepEqual(polls, [300]);
  // Retry-After 500ms is clamped up to 1500ms -> next poll at 1800ms.
  t.mock.timers.tick(1499); await flush();
  assert.deepEqual(polls, [300]);
  t.mock.timers.tick(1); await flush();
  assert.deepEqual(polls, [300, 1800]);
  // Even though 1800ms < 3000ms, after 429 it must stay at 1500ms (next poll at 3300ms, NOT 2100ms).
  t.mock.timers.tick(1499); await flush();
  assert.deepEqual(polls, [300, 1800]);
  t.mock.timers.tick(1);
  const connected = await pending;
  assert.deepEqual(polls, [300, 1800, 3300]);
  connected.close();
});

test('offer ICE gathering proceeds after 2500ms grace when a local candidate arrives with non-completing STUN', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const started = Date.now();
  const offeredSdps: string[] = [];
  const controller = new AbortController();
  const candidateListeners = new Set<(candidate: string | null) => void>();
  const gatheringListeners = new Set<() => void>();
  let localSdp = 'v=0\r\n';
  let gatheringState = 'gathering';

  const session = {
    active: true,
    signal: controller.signal,
    read: async () => ({
      primary: { bindingId: 'primary', presence: 'recently_online' },
      source: { role: 'official_manager', sourceRevision: 1 },
      stunUrls: ['stun:blackholed.stun.example:3478'],
    }),
    createConnection: async (offerSdp: string) => {
      offeredSdps.push(offerSdp);
      return {
        bindingId: 'primary',
        connectionId: 'conn-stun-grace',
        status: 'pending',
        answerSdp: null,
        expiresAt: new Date(started + 60_000).toISOString(),
        rejectionReason: null,
      };
    },
    readConnection: async () => ({
      bindingId: 'primary',
      connectionId: 'conn-stun-grace',
      status: 'answered',
      answerSdp: 'v=0',
      expiresAt: new Date(started + 60_000).toISOString(),
      rejectionReason: null,
    }),
  } as unknown as RuntimeClientSession;
  const listen = () => () => {};
  const peerFactory = () => ({
    createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0\r\n' }),
    get localDescription() { return { type: 'offer', sdp: localSdp }; },
    get iceGatheringState() { return gatheringState; },
    connectionState: 'connected',
    close() {},
    onGatheringChange(listener: () => void) {
      gatheringListeners.add(listener);
      return () => { gatheringListeners.delete(listener); };
    },
    onIceCandidate(listener: (candidate: string | null) => void) {
      candidateListeners.add(listener);
      return () => { candidateListeners.delete(listener); };
    },
    onConnectionChange: listen,
    async setLocalDescription() {},
    async setRemoteDescription() {},
    createDataChannel: () => ({
      readyState: 'open', bufferedAmount: 0, send() {}, close() {},
      onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
    }),
  });

  const pending = connectRemoteRuntime(session, { peerFactory });
  await flush();

  // At 400ms, host candidate arrives while STUN remains stalled in 'gathering'.
  t.mock.timers.tick(400); await flush();
  assert.equal(offeredSdps.length, 0);
  const hostCandidate = 'candidate:1 1 udp 2122260223 127.0.0.1 51234 typ host';
  localSdp = `v=0\r\na=${hostCandidate}\r\n`;
  for (const listener of [...candidateListeners]) listener(hostCandidate);

  // Grace window is 2500ms from first candidate: still gathering at +2499ms.
  t.mock.timers.tick(2499); await flush();
  assert.equal(offeredSdps.length, 0);

  // At +2500ms, gathering proceeds with the gathered localDescription SDP.
  t.mock.timers.tick(1); await flush();
  assert.equal(offeredSdps.length, 1);
  assert.equal(offeredSdps[0], localSdp);

  // Answer poll arrives at 300ms and completes the connection.
  t.mock.timers.tick(300);
  const connected = await pending;
  assert.equal(connected.role, 'official_manager');
  connected.close();
});

test('offer ICE gathering resolves immediately on complete without waiting out the 2500ms candidate grace', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const started = Date.now();
  let offerSentAt = -1;
  const controller = new AbortController();
  const candidateListeners = new Set<(candidate: string | null) => void>();
  const gatheringListeners = new Set<() => void>();
  let localSdp = 'v=0\r\n';
  let gatheringState = 'gathering';

  const session = {
    active: true,
    signal: controller.signal,
    read: async () => ({
      primary: { bindingId: 'primary', presence: 'recently_online' },
      source: { role: 'official_manager', sourceRevision: 1 },
      stunUrls: [],
    }),
    createConnection: async () => {
      offerSentAt = Date.now() - started;
      return {
        bindingId: 'primary',
        connectionId: 'conn-fast-complete',
        status: 'pending',
        answerSdp: null,
        expiresAt: new Date(started + 60_000).toISOString(),
        rejectionReason: null,
      };
    },
    readConnection: async () => ({
      bindingId: 'primary',
      connectionId: 'conn-fast-complete',
      status: 'answered',
      answerSdp: 'v=0',
      expiresAt: new Date(started + 60_000).toISOString(),
      rejectionReason: null,
    }),
  } as unknown as RuntimeClientSession;
  const listen = () => () => {};
  const peerFactory = () => ({
    createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0\r\n' }),
    get localDescription() { return { type: 'offer', sdp: localSdp }; },
    get iceGatheringState() { return gatheringState; },
    connectionState: 'connected',
    close() {},
    onGatheringChange(listener: () => void) {
      gatheringListeners.add(listener);
      return () => { gatheringListeners.delete(listener); };
    },
    onIceCandidate(listener: (candidate: string | null) => void) {
      candidateListeners.add(listener);
      return () => { candidateListeners.delete(listener); };
    },
    onConnectionChange: listen,
    async setLocalDescription() {
      // Simulate synchronous host candidate arrival during setLocalDescription.
      const hostCandidate = 'candidate:1 1 udp 2122260223 127.0.0.1 51234 typ host';
      localSdp = `v=0\r\na=${hostCandidate}\r\n`;
      for (const listener of [...candidateListeners]) listener(hostCandidate);
    },
    async setRemoteDescription() {},
    createDataChannel: () => ({
      readyState: 'open', bufferedAmount: 0, send() {}, close() {},
      onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
    }),
  });

  const pending = connectRemoteRuntime(session, { peerFactory });
  await flush();
  t.mock.timers.tick(50);
  gatheringState = 'complete';
  for (const listener of [...gatheringListeners]) listener();
  await flush();
  assert.equal(offerSentAt, 50);

  t.mock.timers.tick(300);
  const connected = await pending;
  connected.close();
});

test('offer ICE gathering still fails closed at 15s when zero candidates arrive', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const controller = new AbortController();
  const candidateListeners = new Set<(candidate: string | null) => void>();
  let offers = 0;

  const session = {
    active: true,
    signal: controller.signal,
    read: async () => ({
      primary: { bindingId: 'primary', presence: 'recently_online' },
      source: { role: 'official_manager', sourceRevision: 1 },
      stunUrls: ['stun:blackholed.stun.example:3478'],
    }),
    createConnection: async () => {
      offers += 1;
      throw new Error('must not create connection with zero candidates');
    },
  } as unknown as RuntimeClientSession;
  const listen = () => () => {};
  const peerFactory = () => ({
    createOffer: async () => ({ type: 'offer' as const, sdp: 'v=0\r\n' }),
    localDescription: { type: 'offer', sdp: 'v=0\r\n' },
    iceGatheringState: 'gathering',
    connectionState: 'new',
    close() {},
    onGatheringChange: listen,
    onIceCandidate(listener: (candidate: string | null) => void) {
      candidateListeners.add(listener);
      return () => { candidateListeners.delete(listener); };
    },
    onConnectionChange: listen,
    async setLocalDescription() {},
    async setRemoteDescription() {},
    createDataChannel: () => ({
      readyState: 'connecting', bufferedAmount: 0, send() {}, close() {},
      onMessage: listen, onClose: listen, onBufferLow: listen, onOpen: listen,
    }),
  });

  const pending = connectRemoteRuntime(session, { peerFactory });
  let settled = false;
  const rejected = assert.rejects(pending, { reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' }).then(() => { settled = true; });
  await flush();

  // Null end-of-candidates without any real candidate must not arm grace.
  for (const listener of [...candidateListeners]) listener(null);
  t.mock.timers.tick(14_999); await flush();
  assert.equal(settled, false);
  assert.equal(offers, 0);

  t.mock.timers.tick(1);
  await rejected;
  assert.equal(settled, true);
  assert.equal(offers, 0);
});

test('createBrowserRuntimePeer forwards icecandidate events to onIceCandidate', () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  class FakeRTCPeerConnection {
    localDescription = null;
    iceGatheringState = 'gathering';
    connectionState = 'new';
    addEventListener(name: string, listener: (event: unknown) => void) {
      let bucket = listeners.get(name);
      if (!bucket) {
        bucket = new Set();
        listeners.set(name, bucket);
      }
      bucket.add(listener);
    }
    removeEventListener(name: string, listener: (event: unknown) => void) {
      listeners.get(name)?.delete(listener);
    }
    close() {}
  }

  const previous = (globalThis as Record<string, unknown>).RTCPeerConnection;
  (globalThis as Record<string, unknown>).RTCPeerConnection = FakeRTCPeerConnection;
  try {
    const peer = createBrowserRuntimePeer([]);
    const observed: Array<string | null> = [];
    assert.equal(typeof peer.onIceCandidate, 'function');
    const off = peer.onIceCandidate!(candidate => { observed.push(candidate); });
    const emit = (event: unknown) => {
      for (const listener of [...(listeners.get('icecandidate') ?? [])]) listener(event);
    };
    emit({ candidate: { candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 51234 typ host' } });
    emit({ candidate: { candidate: '' } });
    emit({ candidate: null });
    off();
    emit({ candidate: { candidate: 'candidate:2 1 udp 2122260223 127.0.0.1 51235 typ host' } });
    assert.deepEqual(observed, [
      'candidate:1 1 udp 2122260223 127.0.0.1 51234 typ host',
      null,
      null,
    ]);
  } finally {
    if (previous === undefined) {
      delete (globalThis as Record<string, unknown>).RTCPeerConnection;
    } else {
      (globalThis as Record<string, unknown>).RTCPeerConnection = previous;
    }
  }
});

test('official_manager management.appAIConfig narrows away seedFromAccountDefault while preserving supported manager operations', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const run = negotiation(10_000, async () => {});
  await flush();
  t.mock.timers.tick(300);
  const connected = await run.result;
  try {
    assert.equal(connected.role, 'official_manager');
    if (connected.role !== 'official_manager') throw new Error('expected official_manager');
    const aiConfig = connected.management.appAIConfig('acme.widget');
    assert.equal(aiConfig.appId, 'acme.widget');
    assert.equal(typeof aiConfig.get, 'function');
    assert.equal(typeof aiConfig.overwrite, 'function');
    assert.equal(typeof aiConfig.listOptions, 'function');
    assert.equal(typeof aiConfig.deleteSlot, 'function');
    assert.equal('seedFromAccountDefault' in aiConfig, false);
    assert.deepEqual(Object.keys(aiConfig).sort(), ['appId', 'deleteSlot', 'get', 'listOptions', 'overwrite', 'owner']);
    // Compile-time check that seedFromAccountDefault is absent from the narrowed client type:
    type HasSeed = 'seedFromAccountDefault' extends keyof typeof aiConfig ? true : false;
    const hasSeed: HasSeed = false;
    assert.equal(hasSeed, false);
  } finally {
    connected.close();
  }
});

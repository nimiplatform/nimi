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
  const run = negotiation(75_000, async time => { if (time === 1500) throw limited(40_000); });
  await flush();
  t.mock.timers.tick(1500); await flush();
  t.mock.timers.tick(39_999); await flush();
  assert.deepEqual(run.polls, [1500]);
  t.mock.timers.tick(1);
  const connected = await run.result;
  assert.equal(connected.role, 'official_manager');
  assert.deepEqual(run.polls, [1500, 41500]);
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
    t.mock.timers.tick(1500); await rejected;
    assert.deepEqual(run.polls, [1500]);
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
    t.mock.timers.tick(1500); await flush();
    if (scenario === 'sign-out') run.cancel();
    else t.mock.timers.tick(3500);
    await rejected;
    t.mock.timers.tick(90000);
    assert.deepEqual(run.polls, [1500]);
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

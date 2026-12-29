import { afterEach, expect, it, vi } from 'vitest';
import { createNimiClient } from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID, NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { createNimiLocalAppStandardShellSurface, getNimiContentRefusalNotice } from '@nimiplatform/kit/shell/renderer/bridge';
import { registerNimiElectronRuntimeBridge } from '../src/main/host.js';
import { NimiElectronLocalAppHostError, type NimiElectronLocalAppHost } from '../src/main/local-app-host.js';
import { createInvokeEvent, FakeIpcMain, invokeBridge } from './electron-shell-test-utils.js';

afterEach(() => vi.unstubAllGlobals());

const channelId = 'channel-1';
const chatId = 'chat-1';
const occurredAt = { seconds: '1788777600', nanos: 0 };

function setup(read: (id: string) => Promise<unknown>, close?: (id: string) => void) {
  const ipcMain = new FakeIpcMain();
  const { event, sent } = createInvokeEvent();
  const closed: string[] = [];
  const bridge = registerNimiElectronRuntimeBridge({
    appId: 'test.realtime', runtimeEndpoint: '127.0.0.1:46371', allowedOrigins: ['http://localhost:1430'], ipcMain,
    createGrpcClient: async () => { throw new Error('ordinary gRPC is not used'); },
    standardShellHost: {
      capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
      localAppHost: {
        realmRealtimeSubscribe: async ({ target }: { target: { type: string } }) => ({ streamId: target.type }),
        aiRealtimeSubscribe: async () => ({ streamId: 'ai' }),
        agentRealtimeSubscribe: async () => ({ streamId: 'agent' }),
        agentWorkSubscribe: async () => ({ streamId: 'work' }),
        embodimentSubscribe: async () => ({ streamId: 'embodiment' }),
        realtimeStreamNext: ({ streamId }: { streamId: string }) => read(streamId),
        realtimeStreamClose: async ({ streamId }: { streamId: string }) => {
          closed.push(streamId);
          close?.(streamId);
          return { closed: true };
        },
      } as unknown as NimiElectronLocalAppHost,
    },
  });
  const invoke = (command: string, payload: unknown) => invokeBridge(ipcMain, event, { command, payload });
  vi.stubGlobal('__NIMI_ELECTRON_TEST__', { invoke });
  const surface = createNimiLocalAppStandardShellSurface();
  return { surface, sent, closed, bridge, invoke, event, ipcMain };
}

function frame(stream: string, number: number, event: unknown) {
  return { completed: false, event: {
    realtimeSessionId: 'session-1', channelId, subscriptionId: 'runtime-' + stream, generation: '1',
    sequence: String(number), correlationId: 'correlation-1', occurredAt, event,
  } };
}

function ready(adapterKind: string, sequence: number) {
  return {
    realtimeSessionId: 'session-1', channelId, subscriptionId: 'runtime-' + (adapterKind === 'realm' ? 'chat' : adapterKind),
    adapterKind, lifecycle: 'ready', generation: '1', sequence: String(sequence), correlationId: 'correlation-1', occurredAt,
    backpressure: 'normal', bufferedItems: 0, bufferCapacity: 32, terminalReason: '', actionHint: '',
  };
}

it.each([33, 34, 129, 201])('reads %i Realm frames on demand with an independent Inbox', async count => {
  let chatReads = 0;
  const { surface, sent, closed, bridge } = setup(async id => {
    if (id === 'inbox') return frame(id, 1, { type: 'inbox', chatId, highWatermarkSeq: '1', occurredAt });
    const n = ++chatReads;
    if (n > count + 1) return { completed: true };
    return frame(id, n, n === count ? { type: 'control', control: ready('realm', n) } : {
      type: 'chat', streamId: 'stream-1', cursor: String(n), eventId: 'event-' + n, chatId, actorId: 'user-1',
      occurredAt, kind: 'message-recalled', payload: { chatId, messageId: 'message-' + n, recalledAt: occurredAt },
    });
  });
  try {
    const client = createNimiClient({ localApp: { standardShell: surface } });
    const chat = await client.realm.realtime.subscribe({ channelId, target: { type: 'chat', chatId } });
    const iterator = chat[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ value: { sequence: '1' } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(chatReads).toBe(1);
    const inbox = await client.realm.realtime.subscribe({ channelId, target: { type: 'inbox' } });
    await expect(inbox[Symbol.asyncIterator]().next()).resolves.toMatchObject({ value: { event: { type: 'inbox' } } });
    await inbox.cancel();
    expect(chatReads).toBe(1);
    for (let n = 2; n <= count; n++) {
      const next = await iterator.next();
      expect(next.value.sequence).toBe(String(n));
      if (n === count) expect(next.value.event.control.lifecycle).toBe('ready');
    }
    await expect(iterator.next()).resolves.toMatchObject({
      value: { sequence: String(count + 1), event: { kind: 'message-recalled' } },
    });
    await expect(iterator.next()).resolves.toMatchObject({ done: true });
    await chat.cancel();
    expect(chatReads).toBe(count + 2);
    expect(closed).toEqual(['inbox']);
    expect(sent).toEqual([]);
  } finally { bridge.unregister(); }
});

it.each(['ai', 'agent'])('serializes %s realtime reads and discards late results on cancellation', async kind => {
  const waiting = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const value = {
    control: ready(kind === 'ai' ? 'ai' : 'local-agent', 1),
    event: { type: 'text-output', requestId: 'request-1', outputTrackId: 'track-1', text: 'hello', final: false },
  };
  const reads: string[] = [];
  const { surface, bridge, closed } = setup(async id => {
    reads.push(id);
    if (reads.length === 1) return { completed: false, event: value };
    started.resolve();
    return waiting.promise;
  }, () => {
    if (kind === 'ai') waiting.resolve({ completed: false, event: value });
    else waiting.reject(new NimiElectronLocalAppHostError('runtime-permission-denied', false, {}, undefined, 'AI_CONTENT_FILTER_BLOCKED'));
  });
  try {
    const scope = { realtimeSessionId: 'session-1', generation: '1' };
    const client = createNimiClient({ localApp: { standardShell: surface } });
    const subscription = kind === 'ai'
      ? await client.ai.realtime.subscribe(scope)
      : await client.agentRealtime.subscribe({ ...scope, agentHandle: 'agent-1' });
    const iterator = subscription[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual({ done: false, value });
    const active = iterator.next();
    const queued = subscription[Symbol.asyncIterator]().next();
    await started.promise;
    await Promise.all([iterator.return!(), subscription.cancel()]);
    await expect(active).resolves.toMatchObject({ done: true });
    await expect(queued).resolves.toMatchObject({ done: true });
    expect(reads).toEqual([kind, kind]);
    expect(closed).toEqual([kind]);
    expect(getNimiContentRefusalNotice()).toBeNull();
  } finally { bridge.unregister(); }
});

it('preserves a terminal host failure and retires the failed pull exactly once', async () => {
  const { surface, bridge, closed } = setup(async () => {
    throw new NimiElectronLocalAppHostError('resource-exhausted', true, { action_hint: 'resume_subscription' });
  });
  try {
    const subscription = await surface.realm.realtime.subscribe({ channelId, target: { type: 'inbox' } });
    const iterator = subscription.events[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toMatchObject({
      reasonCode: 'resource-exhausted', actionHint: 'resume_subscription', source: 'runtime',
      details: { retryable: true, reasonMetadata: { action_hint: 'resume_subscription' } },
    });
    await subscription.cancel();
    expect(closed).toEqual(['inbox']);
  } finally { bridge.unregister(); }
});

it('binds idle subscriptions to their sender and command and closes them on renderer loss', async () => {
  const { surface, bridge, closed, invoke, event, ipcMain } = setup(async () => ({ completed: true }));
  try {
    await surface.realm.realtime.subscribe({ channelId, target: { type: 'inbox' } });
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscribe'];
    const payload = { payload: { subscriptionId: 'inbox', action: 'cancel' } };
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, { command, payload }))
      .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(invoke(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubscribe'], {
      payload: { subscriptionId: 'inbox', action: 'next' },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(closed).toEqual([]);
    event.sender.emit('render-process-gone');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(closed).toEqual(['inbox']);
  } finally { bridge.unregister(); }
});

it('closes the work and embodiment pulls owned by a departed renderer', async () => {
  const { bridge, closed, invoke, event } = setup(async () => ({ completed: true }));
  try {
    const scope = { agentHandle: `agent_ref_${'a'.repeat(43)}`, afterSequence: '0' };
    await invoke(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentWorkSubscribe'], {
      payload: { ...scope, executionId: 'execution-1' },
    });
    await invoke(NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'], {
      payload: { ...scope, conversationAnchorId: 'anchor-1' },
    });
    event.sender.emit('render-process-gone');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(closed.sort()).toEqual(['embodiment', 'work']);
  } finally { bridge.unregister(); }
});

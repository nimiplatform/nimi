import { expect, it, vi } from 'vitest';
import { registerNimiElectronAppBridge } from '../src/main/app-bridge.js';
import { FakeIpcMain, createInvokeEvent, invokeBridge } from './electron-shell-test-utils.js';
import type { NimiElectronAppBusinessServices } from '../src/main/app-business-services.js';
import type { NimiElectronLocalAppHost, NimiElectronLocalAppMaintenanceFailure } from '../src/main/local-app-host.js';
import { dispatchElectronLocalAppCommand } from '../src/main/local-app-commands.js';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';

import type { NimiLocalAppTunnelTransport } from '../src/main/local-app-tunnel-proxy.js';

const lifecycle = vi.hoisted(() => ({
  invalidate: (_cause?: NimiElectronLocalAppMaintenanceFailure) => {}, ready: () => {},
  status: async (): Promise<Record<string, unknown>> => ({ state: 'ready' }),
  host: undefined as NimiElectronLocalAppHost | undefined,
  tunnelTransportFactory: undefined as (() => NimiLocalAppTunnelTransport | undefined) | undefined,
}));
vi.mock('../src/main/local-app-host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/local-app-host.js')>();
  return { ...actual,
    createNimiElectronLocalAppHost: (invalidate: (cause: NimiElectronLocalAppMaintenanceFailure) => void, ready: () => void) => {
      lifecycle.invalidate = (cause = { reasonCode: 'revoked', retryable: false }) => invalidate(cause);
      lifecycle.ready = ready;
      lifecycle.host = {
        storageReadJson: async () => ({ value: { current: true }, sizeBytes: 16 }),
        sessionStatus: () => lifecycle.status(),
      } as NimiElectronLocalAppHost;
      return lifecycle.host;
    },
    createNimiElectronLocalAppHostTunnelTransport: () => lifecycle.tunnelTransportFactory?.(),
    startNimiElectronLocalAppHostMaintenance: () => ({ ready: Promise.resolve(), close: () => {} }),
  };
});

it('closes renderer conversation waits on invalidation and unregister without delivering old events', async () => {
  const pending = new Map<string, (value: Record<string, unknown>) => void>();
  const closed: string[] = [];
  const sent = vi.fn();
  let streamNumber = 0;
  const bridge = registerNimiElectronAppBridge({
    appId: 'fixture.renderer-stream', allowedRendererUrls: ['app://fixture/index.html'], ipcMain: new FakeIpcMain(),
    assetMediaPlatform: { protocol: { handle: () => undefined, unhandle: () => undefined }, webRequest: { onBeforeRequest: () => undefined }, webContents: { fromId: () => undefined } },
    onSessionInvalidated: () => expect(pending.size).toBe(0),
  });
  const host = lifecycle.host!;
  Object.assign(host, {
    conversationSubscribe: async () => ({ streamId: `conversation-${++streamNumber}` }),
    conversationStreamNext: ({ streamId }: { streamId: string }) => new Promise(resolve => pending.set(streamId, resolve)),
    conversationStreamClose: async ({ streamId }: { streamId: string }) => {
      closed.push(streamId);
      pending.get(streamId)?.({ completed: false, event: { old: true } });
      pending.delete(streamId);
      return { closed: true };
    },
  });
  const subscribe = () => dispatchElectronLocalAppCommand({
    host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSubscribe'],
    payload: { agentHandle: 'agent-1', conversationAnchorId: 'anchor-1' }, sendEvent: sent,
  });
  try {
    await subscribe();
    await vi.waitFor(() => expect(pending.has('conversation-1')).toBe(true));
    lifecycle.invalidate();
    expect(closed).toContain('conversation-1');
    await vi.waitFor(() => expect(pending.size).toBe(0));
    lifecycle.ready();
    await subscribe();
    await vi.waitFor(() => expect(pending.has('conversation-2')).toBe(true));
    bridge.unregister();
    expect(closed).toContain('conversation-2');
    await Promise.resolve();
    expect(sent).not.toHaveBeenCalled();
  } finally { bridge.unregister(); }
});

it('limits renderer JSON operations across rebind without restricting the Host storage service', async () => {
  const ipcMain = new FakeIpcMain();
  const url = 'http://localhost:1430/';
  const input = {
    appId: 'fixture.storage', allowedRendererUrls: [url], ipcMain,
    assetMediaPlatform: { protocol: { handle: () => undefined, unhandle: () => undefined }, webRequest: { onBeforeRequest: () => undefined }, webContents: { fromId: () => undefined } },
  };
  expect(() => registerNimiElectronAppBridge({ ...input, allowRendererStorageJson: true as never })).toThrow(/Host function/);
  const policy = vi.fn((path: string) => path === 'draft.json');
  const bridge = registerNimiElectronAppBridge({ ...input, allowRendererStorageJson: policy });
  const { event } = createInvokeEvent();
  const invoke = (command: string, relativePath: string) => invokeBridge(ipcMain, {
    ...event, senderFrame: { ...event.senderFrame, url },
  }, {
    command, payload: { payload: { relativePath, ...(command === NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'] ? { value: {} } : {}) } },
  });
  const read = vi.fn(lifecycle.host!.storageReadJson);
  const write = vi.fn(async () => ({ value: {}, sizeBytes: 2 }));
  const remove = vi.fn(async () => ({ removed: true }));
  Object.assign(lifecycle.host!, { storageReadJson: read, storageWriteJson: write, storageRemoveJson: remove });
  try {
    lifecycle.ready();
    await expect(invoke(NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'], '../draft.json')).rejects.toMatchObject({ code: 'invalid-payload' });
    expect(policy).not.toHaveBeenCalled();
    for (const operation of ['storage.readJson', 'storage.writeJson', 'storage.removeJson'] as const) {
      const command = NIMI_STANDARD_SHELL_COMMANDS[operation];
      await expect(invoke(command, 'private.json')).rejects.toMatchObject({ code: 'invalid-path', reasonCode: 'access-denied' });
      await expect(invoke(command, 'draft.json')).resolves.toBeDefined();
    }
    for (const method of [read, write, remove]) expect(method).toHaveBeenCalledTimes(1);
    const retired = bridge.services;
    lifecycle.invalidate();
    lifecycle.ready();
    await expect(invoke(NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'], 'private.json')).rejects.toMatchObject({ code: 'invalid-path', reasonCode: 'access-denied' });
    await expect(retired.storage.readJson('private.json')).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await expect(bridge.services.storage.readJson('private.json')).resolves.toMatchObject({ value: { current: true } });
    await expect(bridge.services.storage.writeJson('private.json', {})).resolves.toMatchObject({ value: {} });
    await expect(bridge.services.storage.removeJson('private.json')).resolves.toBeDefined();
    for (const method of [read, write, remove]) expect(method).toHaveBeenCalledTimes(2);
  } finally { bridge.unregister(); }
});

it('prepares new Node work on the same Host while retired business services stay closed', async () => {
  const delivered: NimiElectronAppBusinessServices[] = [];
  const bridge = registerNimiElectronAppBridge({
    appId: 'fixture.node-work', allowedRendererUrls: ['app://fixture/index.html'], ipcMain: new FakeIpcMain(),
    assetMediaPlatform: { protocol: { handle: () => undefined, unhandle: () => undefined }, webRequest: { onBeforeRequest: () => undefined }, webContents: { fromId: () => undefined } },
    onSessionReady: services => delivered.push(services),
  });
  try {
    lifecycle.ready();
    const retired = bridge.services;
    lifecycle.invalidate();
    lifecycle.status = async () => { lifecycle.ready(); return { state: 'ready' }; };
    await bridge.prepareSession();
    expect(delivered).toHaveLength(2);
    expect(bridge.services).not.toBe(retired);
    await expect(retired.storage.readJson('record.json')).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await expect(bridge.services.storage.readJson('record.json')).resolves.toEqual({ value: { current: true }, sizeBytes: 16 });
  } finally { bridge.unregister(); }
  await expect(bridge.prepareSession()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
});

it('refuses canceled, unavailable or closed preparation without admitting business work', async () => {
  const bridge = registerNimiElectronAppBridge({
    appId: 'fixture.node-cancel', allowedRendererUrls: ['app://fixture/index.html'], ipcMain: new FakeIpcMain(),
    assetMediaPlatform: { protocol: { handle: () => undefined, unhandle: () => undefined }, webRequest: { onBeforeRequest: () => undefined }, webContents: { fromId: () => undefined } },
  });
  try {
    const controller = new AbortController(); controller.abort();
    const status = vi.fn(async () => ({ state: 'runtime-unavailable', reasonCode: 'runtime-service-unavailable', retryable: true }));
    lifecycle.status = status;
    await expect(bridge.prepareSession(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(status).not.toHaveBeenCalled();
    await expect(bridge.prepareSession()).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable', retryable: true });
    let settle!: (value: Record<string, unknown>) => void;
    lifecycle.status = () => new Promise(resolve => { settle = resolve; });
    const pending = bridge.prepareSession();
    bridge.unregister();
    settle({ state: 'ready' });
    await expect(pending).rejects.toMatchObject({ reasonCode: 'session-invalid' });
  } finally { bridge.unregister(); }
});

it('supplies services once per ready scope and permanently retires objects captured before invalidation', async () => {
  const delivered: NimiElectronAppBusinessServices[] = [];
  const invalidated = vi.fn();
  const bridge = registerNimiElectronAppBridge({
    appId: 'fixture.business', allowedRendererUrls: ['app://fixture/index.html'], ipcMain: new FakeIpcMain(),
    assetMediaPlatform: { protocol: { handle: () => undefined, unhandle: () => undefined }, webRequest: { onBeforeRequest: () => undefined }, webContents: { fromId: () => undefined } },
    onSessionInvalidated: invalidated, onSessionReady: services => delivered.push(services),
  });
  try {
    const captured = bridge.services;
    lifecycle.ready(); lifecycle.ready();
    expect(delivered).toEqual([captured]);
    const interruption = { reasonCode: 'runtime-service-unavailable', retryable: true };
    lifecycle.invalidate(interruption); lifecycle.invalidate(interruption);
    expect(invalidated).toHaveBeenCalledExactlyOnceWith(interruption);
    await expect(captured.storage.readJson('record.json')).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await expect(captured.storage.writeJson('record.json', {})).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    lifecycle.ready(); lifecycle.ready();
    expect(delivered).toHaveLength(2);
    expect(bridge.services).toBe(delivered[1]);
    expect(bridge.services).not.toBe(captured);
    await expect(captured.storage.readJson('record.json')).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await expect(bridge.services.storage.readJson('record.json')).resolves.toEqual({ value: { current: true }, sizeBytes: 16 });
  } finally { bridge.unregister(); }
  expect(invalidated).toHaveBeenLastCalledWith({ reasonCode: 'session-invalid', retryable: false });
});

it('guards startLocalAppTunnel against invalidate, unregister, and concurrent superseding starts via monotonic tunnelGeneration', async () => {
  type SessionControl = {
    readonly id: number;
    readonly resolveOpen: () => void;
    closed: boolean;
  };
  const sessions: SessionControl[] = [];
  let nextId = 0;

  lifecycle.tunnelTransportFactory = () => ({
    open: ({ routes }) => new Promise((resolve) => {
      const id = ++nextId;
      let finishNext!: () => void;
      const nextGate = new Promise<void>((r) => { finishNext = r; });
      const ctrl: SessionControl = {
        id,
        closed: false,
        resolveOpen: () => {
          resolve({
            activeRoutes: routes,
            send: async () => undefined,
            next: async () => {
              await nextGate;
              return { completed: true as const };
            },
            close: async () => {
              ctrl.closed = true;
              finishNext();
            },
          });
        },
      };
      sessions.push(ctrl);
    }),
  });

  const bridge = registerNimiElectronAppBridge({
    appId: 'fixture.tunnel-generation',
    allowedRendererUrls: ['app://fixture/index.html'],
    ipcMain: new FakeIpcMain(),
    assetMediaPlatform: {
      protocol: { handle: () => undefined, unhandle: () => undefined },
      webRequest: { onBeforeRequest: () => undefined },
      webContents: { fromId: () => undefined },
    },
  });

  try {
    lifecycle.ready();

    // 1) invalidate() + ready() while proxy.start() is in flight -> first proxy is closed and rejects!
    const start1 = bridge.startLocalAppTunnel({
      baseUrl: 'http://127.0.0.1:4101',
      routes: [{ path: '/api/ping', methods: ['GET'], websocket: false }],
    });
    await vi.waitFor(() => expect(sessions).toHaveLength(1));
    lifecycle.invalidate();
    lifecycle.ready();
    sessions[0]!.resolveOpen();
    await expect(start1).rejects.toMatchObject({ reasonCode: 'tunnel-superseded' });
    expect(sessions[0]!.closed).toBe(true);

    // 2) Concurrent second startLocalAppTunnel supersedes first call while first start() is in flight
    const start2 = bridge.startLocalAppTunnel({
      baseUrl: 'http://127.0.0.1:4102',
      routes: [{ path: '/api/ping', methods: ['GET'], websocket: false }],
    });
    await vi.waitFor(() => expect(sessions).toHaveLength(2));

    const start3 = bridge.startLocalAppTunnel({
      baseUrl: 'http://127.0.0.1:4103',
      routes: [{ path: '/api/ping', methods: ['GET'], websocket: false }],
    });
    await vi.waitFor(() => expect(sessions).toHaveLength(3));

    sessions[1]!.resolveOpen();
    await expect(start2).rejects.toThrow();
    expect(sessions[1]!.closed).toBe(true);

    sessions[2]!.resolveOpen();
    const activeProxy = await start3;
    expect(activeProxy.closed).toBe(false);
    expect(sessions[2]!.closed).toBe(false);

    // 3) unregister() while a new start() is awaiting open closes both previous and newly opened proxy
    const start4 = bridge.startLocalAppTunnel({
      baseUrl: 'http://127.0.0.1:4104',
      routes: [{ path: '/api/ping', methods: ['GET'], websocket: false }],
    });
    await vi.waitFor(() => expect(sessions).toHaveLength(4));
    expect(sessions[2]!.closed).toBe(true);

    bridge.unregister();
    sessions[3]!.resolveOpen();
    await expect(start4).rejects.toThrow();
    expect(sessions[3]!.closed).toBe(true);
  } finally {
    lifecycle.tunnelTransportFactory = undefined;
    bridge.unregister();
  }
});

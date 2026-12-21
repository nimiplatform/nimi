import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNimiError } from '@nimiplatform/sdk/types';
import { completeRuntimeClientLogin, prepareRuntimeClientLogin, restoreRuntimeClientSession } from '@nimiplatform/sdk/realm/runtime-client';
import { connectRemoteRuntime } from '@nimiplatform/sdk/runtime/remote';
import {
  createWebNimiAppSession,
  registerNimiShellElements,
  type NimiAppSession,
  type NimiShellCustomElement,
  type NimiShellEvents,
  type NimiShellTunnelStatus,
} from '../src/runtime.js';
import { createMobileNimiAppSession } from '../src/mobile.js';

vi.mock('@nimiplatform/sdk/realm/runtime-client', async (load) => ({
  ...await load<typeof import('@nimiplatform/sdk/realm/runtime-client')>(),
  restoreRuntimeClientSession: vi.fn(),
  completeRuntimeClientLogin: vi.fn(),
  prepareRuntimeClientLogin: vi.fn(),
}));
vi.mock('@nimiplatform/sdk/runtime/remote', () => ({ connectRemoteRuntime: vi.fn() }));
let appState: (event: { isActive: boolean }) => void;
vi.mock('@capacitor/app', () => ({
  App: {
    async addListener(name: string, listener: typeof appState) {
      if (name === 'appStateChange') appState = listener;
      return { remove: vi.fn() };
    },
    getLaunchUrl: async () => undefined,
  },
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => ({ verifySource: async () => {} }),
}));
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn(), close: vi.fn() } }));

const config = {
  appId: 'app.example',
  clientId: 'example',
  realmEnvironmentId: 'prod',
  realmBaseUrl: 'https://app.nimi.app',
  officialWebBaseUrl: 'https://nimi.ai',
  redirectUri: 'https://app.nimi.app/',
};
const connect = vi.mocked(connectRemoteRuntime);
let session: NimiAppSession;

function remote(accountId = 'alice') {
  const controller = new AbortController();
  const identity = {
    ...config, displayName: accountId, accountId, contextId: `ctx-${accountId}`,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };
  const context = {
    ...identity,
    source: { kind: 'web', role: 'app', sourceRevision: 1 },
    primary: { bindingId: 'pc-1', displayName: 'PC' },
  };
  const read = vi.fn(async () => context);
  const detach = () => controller.abort();
  const verified = {
    identity, initialContext: context, read, signal: controller.signal,
    get active() { return !controller.signal.aborted; },
    detach, end: async () => detach(),
  };
  vi.mocked(restoreRuntimeClientSession).mockResolvedValue(verified as never);
  connect.mockImplementation(async () => ({
    role: 'app', sourceRevision: 1, closed: false, close: vi.fn(),
    primary: context.primary,
    features: { modelSettings: false, localAgents: false, agentManagement: false },
  }) as never);
  return { read, context, verified };
}

function crossTab(kind: 'ended' | 'established', contextId: string) {
  window.dispatchEvent(new StorageEvent('storage', {
    storageArea: localStorage, key: 'nimi.app-session:example',
    newValue: JSON.stringify({ kind, contextId }),
  }));
}

async function mountWeb() {
  const io = remote();
  session = createWebNimiAppSession({ ...config, credentialMode: 'same-origin-cookie' });
  const draft = document.createElement('textarea');
  draft.value = 'Unsent';
  const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
  shell.attachSession(session, { autoStart: false });
  document.body.append(draft, shell);
  await session.start();
  const scope = shell.scope!;
  expect(scope.signal.aborted).toBe(false);
  const events: string[] = [];
  const changes: NimiShellEvents['nimi:scope-change']['detail'][] = [];
  shell.addEventListener('nimi:scope-change', ({ detail }) => {
    changes.push(detail);
    events.push(detail.reason);
  });
  shell.addEventListener('nimi:revoked', () => events.push('revoked-event'));
  shell.addEventListener('nimi:disconnected', ({ detail }) => {
    events.push(detail.manual ? 'manual' : 'lost');
  });
  return { ...io, draft, shell, scope, changes, events };
}

beforeEach(() => {
  registerNimiShellElements();
  vi.stubGlobal('BroadcastChannel', undefined);
  document.documentElement.lang = 'en';
});

afterEach(() => {
  document.body.replaceChildren();
  session.dispose();
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function page(type: 'pagehide' | 'pageshow') {
  window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
}

async function startMobile() {
  const io = remote();
  Object.assign(io.context.source, {
    kind: 'android-app-link', androidPackageName: 'example', androidCertificateSha256: 'sha256',
  });
  vi.mocked(completeRuntimeClientLogin).mockResolvedValue(io.verified as never);
  sessionStorage.setItem('nimi.remote-app.example.login', JSON.stringify({ state: 'attempt' }));
  session = createMobileNimiAppSession(config);
  await session.start();
  await session.acceptCallback(config.redirectUri + '?code=test&state=attempt');
  expect(session.getSnapshot().runtime.status).toBe('connected');
  return io;
}

describe('foreground recovery', () => {
  it('respects a disconnect recorded by another tab while this page was cached', async () => {
    const { shell } = await mountWeb();
    page('pagehide');
    const other = createWebNimiAppSession({ ...config, credentialMode: 'same-origin-cookie', autoConnect: false });
    try {
      await other.start();
      other.disconnectRuntime();
      page('pageshow');
      await settle();
      expect(connect).toHaveBeenCalledOnce();
      expect(shell.snapshot.runtime).toMatchObject({ status: 'disconnected', reason: 'manual-disconnect' });
    } finally {
      other.dispose();
    }
  });

  it('pins the original PC even if the page was cached before the first connection finished', async () => {
    const { context } = remote();
    const first = deferred<never>();
    connect.mockReturnValueOnce(first.promise);
    session = createWebNimiAppSession({ ...config, credentialMode: 'same-origin-cookie' });
    const started = session.start();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    page('pagehide');
    expect(connect.mock.calls[0]![1]!.signal?.aborted).toBe(true);
    first.reject(new Error('Suspended'));
    await started;
    context.primary.bindingId = 'pc-2';
    page('pageshow');
    await settle();
    expect(connect).toHaveBeenCalledOnce();
    expect(session.getSnapshot().issue?.reasonCode).toBe('PRIMARY_RUNTIME_BINDING_CHANGED');
  });

  it.each(['binding', 'revision', 'disconnect', 'sign-out', 'hidden', 'same'])('respects %s during bfcache return', async (change) => {
    const { read, context, shell } = await mountWeb();
    const response = deferred<typeof context>();
    read.mockReturnValueOnce(response.promise);
    page('pagehide');
    page('pageshow');
    expect(read).toHaveBeenCalledTimes(1);
    if (change === 'disconnect') session.disconnectRuntime();
    if (change === 'sign-out') crossTab('ended', 'ctx-alice');
    if (change === 'hidden') page('pagehide');
    if (change === 'binding') context.primary.bindingId = 'pc-2';
    if (change === 'revision') context.source.sourceRevision++;
    response.resolve(context);
    await settle();
    if (change !== 'same') {
      expect(connect).toHaveBeenCalledTimes(1);
      expect(shell.scope).toBeNull();
      if (change === 'binding' || change === 'revision') {
        expect(shell.snapshot.webView).toBeNull();
        expect(shell.snapshot.issue?.reasonCode).toBe(change === 'binding'
          ? 'PRIMARY_RUNTIME_BINDING_CHANGED' : 'RUNTIME_CLIENT_SOURCE_CHANGED');
      }
      if (change !== 'hidden') return;
      page('pageshow');
    }
    await vi.waitFor(() => expect(shell.snapshot.runtime.status).toBe('connected'));
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls[1]![1]).toMatchObject({ expectedBindingId: 'pc-1', expectedSourceRevision: 1 });
  });

  it.each(['background', 'disconnect', 'binding', 'revoked'])('respects %s during Android resume', async (change) => {
    const { read, context, verified } = await startMobile();
    const response = deferred<typeof context>();
    read.mockReturnValueOnce(response.promise);
    appState({ isActive: false });
    appState({ isActive: true });
    expect(read).toHaveBeenCalledTimes(1);
    if (change === 'background') appState({ isActive: false });
    if (change === 'disconnect') session.disconnectRuntime();
    if (change === 'binding') context.primary.bindingId = 'pc-2';
    if (change === 'revoked') verified.detach();
    response.resolve(context);
    await settle();
    expect(connect).toHaveBeenCalledTimes(1);
    if (change === 'background') {
      appState({ isActive: true });
      await vi.waitFor(() => expect(session.getSnapshot().runtime.status).toBe('connected'));
      expect(connect.mock.calls[1]![1]).toMatchObject({ expectedBindingId: 'pc-1', expectedSourceRevision: 1 });
    }
  });

  it.each(['wake-error', 'wake-success', 'check'])('ignores late %s replies after cross-tab sign-out', async (change) => {
    const { shell } = await mountWeb();
    const response = deferred<NimiShellTunnelStatus>();
    const getStatus = vi.fn(async (): Promise<NimiShellTunnelStatus> => ({ state: 'app-not-running' }));
    const requestWake = vi.fn(() => response.promise);
    shell.attachTunnelTransport({ fetch: vi.fn(), requestWake, getStatus });
    await settle();
    const root = shell.shadowRoot!;
    if (change === 'check') {
      getStatus.mockReturnValueOnce(response.promise);
      shell.triggerCheckAgain();
      expect(getStatus).toHaveBeenCalledTimes(2);
    } else {
      root.querySelector<HTMLButtonElement>('button.btn-primary')!.click();
      expect(requestWake).toHaveBeenCalledOnce();
    }
    crossTab('ended', 'ctx-alice');
    if (change === 'wake-error') response.reject(new Error('App unavailable'));
    else response.resolve({ state: 'app-not-running' });
    await settle();
    const signIn = root.querySelector<HTMLButtonElement>('button.btn-primary')!;
    expect(signIn.textContent).toContain('Sign in');
    signIn.click();
    await settle();
    expect(prepareRuntimeClientLogin).toHaveBeenCalledOnce();
  });
});

describe('session and shell invalidation', () => {
  it.each(['shell', 'session'])('publishes one signed-out transition from the %s', async (entry) => {
    const { shell, scope, changes, events, draft } = await mountWeb();
    if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
    if (entry === 'shell') shell.triggerSignOut();
    else await session.account.signOut();
    expect(scope.signal.aborted).toBe(true);
    expect(events).toEqual(['signed-out']);
    expect(changes).toEqual([{ reason: 'signed-out', retained: false, viewKey: null, scope: null }]);
    expect(draft.hasAttribute('inert')).toBe(true);
  });

  it.each(['shell', 'session'])('publishes one manual disconnect from the %s', async (entry) => {
    const { shell, scope, changes, events } = await mountWeb();
    if (entry === 'shell') shell.triggerDisconnect();
    else session.disconnectRuntime();
    expect(scope.signal.aborted).toBe(true);
    expect(events).toEqual(['manual-disconnect', 'manual']);
    expect(changes).toEqual([{ reason: 'manual-disconnect', retained: false, viewKey: null, scope: null }]);
    expect(shell.snapshot.identity.status).toBe('signed-in');
  });

  it('publishes pause with the cleared scope and blocks private work immediately', async () => {
    const { read, events, changes, draft } = await mountWeb();
    read.mockRejectedValueOnce(createNimiError({
      message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm',
    }));
    await session.recheck();
    expect(events).toEqual(['revoked-event', 'revoked']);
    expect(changes).toEqual([{ reason: 'revoked', retained: false, viewKey: null, scope: null }]);
    expect(draft.hasAttribute('inert')).toBe(true);
  });

  it('locks the old account before a cross-tab account switch requests reload', async () => {
    const { shell, scope, events, draft } = await mountWeb();
    const reload = vi.fn();
    shell.onAccountSwitchReload = reload;
    crossTab('established', 'ctx-bob');
    expect(scope.signal.aborted).toBe(true);
    expect(events).toEqual(['revoked-event', 'revoked']);
    expect(draft.hasAttribute('inert')).toBe(true);
    remote('bob');
    await session.recheck();
    expect(reload).toHaveBeenCalled();
    expect(draft.hasAttribute('inert')).toBe(true);
    expect(events).toEqual(['revoked-event', 'revoked']);
  });

  it('retains the draft and view only while reconnecting to the same PC', async () => {
    vi.useFakeTimers();
    const { shell, scope, events, changes, draft } = await mountWeb();
    const viewKey = shell.snapshot.webView!.viewKey;
    connect.mock.calls[0]![1]!.onState!('closed');
    expect(scope.signal.aborted).toBe(true);
    expect(events).toEqual(['lost', 'transient-disconnect']);
    expect(changes[0]).toEqual({ reason: 'transient-disconnect', retained: true, viewKey, scope: null });
    expect(draft.hasAttribute('inert')).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect.mock.calls[1]![1]).toMatchObject({ expectedBindingId: 'pc-1', expectedSourceRevision: 1 });
    expect(shell.scope).not.toBe(scope);
    expect(changes[1]).toEqual({ reason: 'connected', retained: true, viewKey, scope: shell.scope });
    expect(draft.value).toBe('Unsent');
  });
});

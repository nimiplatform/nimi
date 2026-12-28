import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNimiError } from '@nimiplatform/sdk/types';
import {
  completeRuntimeClientLogin,
  prepareRuntimeClientLogin,
  restoreRuntimeClientSession,
} from '@nimiplatform/sdk/realm/runtime-client';
import { connectRemoteRuntime } from '@nimiplatform/sdk/runtime/remote';
import {
  createDesktopNimiAppSession,
  createNimiAppSession,
  createWebNimiAppSession,
  registerNimiShellElements,
  type NimiAppSession,
  type NimiAppSessionSnapshot,
  type NimiAppView,
  type NimiAppWebView,
  type NimiRemoteAppPlatform,
  type NimiShellConnectStage,
  type NimiShellCustomElement,
} from '../src/runtime.js';
import { createRuntimeLifecycle } from '../src/core/app-session.js';
import { createMobileNimiAppSession } from '../src/mobile.js';
import * as rootExports from '../src/index.js';
import * as runtimeExports from '../src/runtime.js';
import * as mobileExports from '../src/mobile.js';

vi.mock('@nimiplatform/sdk/realm/runtime-client', async (load) => ({
  ...(await load<typeof import('@nimiplatform/sdk/realm/runtime-client')>()),
  restoreRuntimeClientSession: vi.fn(),
  completeRuntimeClientLogin: vi.fn(),
  prepareRuntimeClientLogin: vi.fn(),
}));
vi.mock('@nimiplatform/sdk/runtime/remote', () => ({ connectRemoteRuntime: vi.fn() }));
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async () => ({ remove: vi.fn() }),
    getLaunchUrl: async () => undefined,
  },
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => ({ verifySource: async () => {} }),
}));
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn(), close: vi.fn() } }));

const BASE_CONFIG = {
  appId: 'app.convergence.test',
  clientId: 'convergence-client',
  realmEnvironmentId: 'prod',
  realmBaseUrl: 'https://app.nimi.app',
  officialWebBaseUrl: 'https://nimi.ai',
  redirectUri: 'https://app.nimi.app/',
};

const connectMock = vi.mocked(connectRemoteRuntime);
const restoreMock = vi.mocked(restoreRuntimeClientSession);
const completeMock = vi.mocked(completeRuntimeClientLogin);
const prepareMock = vi.mocked(prepareRuntimeClientLogin);

const ALL_REVOCATION_REASON_CODES = [
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
] as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeRemoteFixture(options: {
  accountId?: string;
  sourceKind?: 'web' | 'android-app-link';
  expiresInMs?: number;
  endImpl?: () => Promise<void>;
  modelSettings?: boolean;
} = {}) {
  const accountId = options.accountId ?? 'alice';
  const sourceKind = options.sourceKind ?? 'web';
  const controller = new AbortController();
  const identity = {
    ...BASE_CONFIG,
    displayName: accountId,
    accountId,
    contextId: `ctx-${accountId}`,
    expiresAt: new Date(Date.now() + (options.expiresInMs ?? 3600_000)).toISOString(),
  };
  const context = {
    ...identity,
    source: {
      kind: sourceKind,
      role: 'app',
      sourceRevision: 1,
      ...(sourceKind === 'android-app-link'
        ? { androidPackageName: 'app.convergence', androidCertificateSha256: 'sha256' }
        : {}),
    },
    primary: { bindingId: 'pc-1', displayName: 'Studio PC' },
  };
  const read = vi.fn(async () => context);
  const detach = vi.fn(() => controller.abort());
  const end = vi.fn(async () => {
    if (options.endImpl) {
      await options.endImpl();
    }
    detach();
  });
  const verified = {
    identity,
    initialContext: context,
    read,
    signal: controller.signal,
    get active() {
      return !controller.signal.aborted;
    },
    detach,
    end,
  };
  const close = vi.fn();
  const aiConfigGet = vi.fn(async () => ({ revision: '0', config: null, effectiveSelections: [] }));
  const makeConnection = () => ({
    role: 'app',
    sourceRevision: context.source.sourceRevision,
    closed: false,
    close,
    primary: { ...context.primary },
    features: {
      modelSettings: Boolean(options.modelSettings),
      localAgents: false,
      agentManagement: false,
    },
    aiConfig: {
      get: aiConfigGet,
      listOptions: vi.fn(async ({ kind }: { kind: string }) => ({ kind, options: [], truncated: false })),
    },
  });
  let lastOnState: ((stage: NimiShellConnectStage) => void) | undefined;
  restoreMock.mockResolvedValue(verified as never);
  connectMock.mockImplementation(async (_verified, opts) => {
    lastOnState = opts?.onState as ((stage: NimiShellConnectStage) => void) | undefined;
    return makeConnection() as never;
  });
  return {
    controller,
    identity,
    context,
    read,
    detach,
    end,
    verified,
    close,
    makeConnection,
    emitStage(stage: NimiShellConnectStage) {
      lastOnState?.(stage);
    },
  };
}

function dispatchCrossTab(kind: 'ended' | 'established', contextId: string) {
  window.dispatchEvent(
    new StorageEvent('storage', {
      storageArea: localStorage,
      key: `nimi.app-session:${BASE_CONFIG.clientId}`,
      newValue: JSON.stringify({ kind, contextId }),
    }),
  );
}

function mountShell(session: NimiAppSession, options: {
  accessMode?: 'auth-required' | 'guest-preview';
  aiSlots?: readonly { slotId: string; capabilityContract: string; label?: string }[];
} = {}) {
  const bootstrap = document.createElement('script');
  bootstrap.id = 'nimi-shell-bootstrap';
  bootstrap.type = 'application/json';
  bootstrap.textContent = JSON.stringify({
    appId: BASE_CONFIG.appId,
    displayName: 'Convergence App',
    accessMode: options.accessMode ?? 'guest-preview',
    ...(options.aiSlots ? { aiSlots: options.aiSlots } : {}),
  });
  document.head.appendChild(bootstrap);

  const main = document.createElement('main');
  main.id = 'workspace';
  const draft = document.createElement('textarea');
  draft.value = 'Draft work';
  main.appendChild(draft);
  document.body.appendChild(main);

  const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
  shell.attachSession(session, { autoStart: false });
  document.body.appendChild(shell);
  return { shell, main, draft };
}

describe('app-shell public semantics convergence (revoked & view)', () => {
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  beforeEach(() => {
    registerNimiShellElements();
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.lang = 'en';
  });

  afterEach(() => {
    for (const item of disposables.splice(0)) {
      item.dispose();
    }
    document.head.replaceChildren();
    document.body.replaceChildren();
    delete (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__;
    sessionStorage.clear();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('keeps public exports minimal without leaking internal revocation tables or transition-only fields on snapshots', () => {
    expect('REVOCATION_REASON_CODES' in rootExports).toBe(false);
    expect('REVOCATION_REASON_CODES' in runtimeExports).toBe(false);
    expect('REVOCATION_REASON_CODES' in mobileExports).toBe(false);

    // Compile-time check that NimiAppWebView is an alias of NimiAppView and snapshot has revoked & view without retained.
    const view: NimiAppView = { viewKey: 'v1', scope: null };
    const webView: NimiAppWebView = view;
    expect(webView).toBe(view);

    const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    const initial: NimiAppSessionSnapshot = session.getSnapshot();
    expect(initial.identity.status).toBe('checking');
    expect(initial.revoked).toBe(false);
    expect(initial.view).toBeNull();
    expect(initial.webView).toBeNull();
    expect('retained' in initial).toBe(false);
    expect('hadAdmittedSession' in initial).toBe(false);
    expect('revokedLatch' in initial).toBe(false);
  });

  it('uses an inline login only in memory and retains the admitted view through peer recovery', async () => {
    vi.useFakeTimers();
    const fixture = makeRemoteFixture();
    const authorize = vi.fn().mockResolvedValue(fixture.verified);
    const session = track(rootExports.createWebNimiAppSession({
      ...BASE_CONFIG,
      inline: { authorize, currentAccountId: async () => 'alice', expectedAccountId: 'alice', expectedBindingId: 'pc-1' },
    }));
    expect(rootExports.createNimiAppSession).toBe(createNimiAppSession);
    expect(authorize).not.toHaveBeenCalled();
    await session.start();
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ expectedAccountId: 'alice' }));
    expect(connectMock).toHaveBeenCalledWith(fixture.verified, expect.objectContaining({
      expectedBindingId: 'pc-1', enableTunnel: false,
    }));
    expect(await session.acceptCallback(`${BASE_CONFIG.redirectUri}?code=foreign&state=other`)).toBe(false);
    expect(prepareMock).not.toHaveBeenCalled();
    expect(restoreMock).not.toHaveBeenCalled();
    expect(completeMock).not.toHaveBeenCalled();
    expect(sessionStorage.length + localStorage.length).toBe(0);
    const before = session.getSnapshot().view!;
    fixture.emitStage('closed');
    expect(before.scope?.signal.aborted).toBe(true);
    expect(session.getSnapshot().view).toEqual({ viewKey: before.viewKey, scope: null });
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.getSnapshot().view?.viewKey).toBe(before.viewKey);
    expect(session.getSnapshot().view?.scope?.client).not.toBe(before.scope?.client);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledTimes(2);
    session.disconnectRuntime();
    await session.recheck();
    expect(session.getSnapshot().view).toBeNull();
    expect(connectMock).toHaveBeenCalledTimes(2);
  });

  it('distinguishes an expired inline login from revocation and retires the old view', async () => {
    vi.useFakeTimers();
    const fixture = makeRemoteFixture({ expiresInMs: 1_000 });
    const session = track(createWebNimiAppSession({
      ...BASE_CONFIG,
      inline: {
        authorize: vi.fn().mockResolvedValue(fixture.verified), currentAccountId: async () => 'alice',
        expectedAccountId: 'alice', expectedBindingId: 'pc-1',
      },
    }));
    await session.start();
    const scope = session.getSnapshot().view!.scope!;
    await vi.advanceTimersByTimeAsync(1_001);
    expect(session.getSnapshot()).toMatchObject({
      view: null, revoked: true, issue: { area: 'identity', reasonCode: 'APP_SHELL_REMOTE_APP_LOGIN_EXPIRED' },
    });
    expect(scope.signal.aborted).toBe(true);
    expect(fixture.verified.signal.aborted).toBe(true);
    await session.recheck();
    expect(session.getSnapshot().issue?.reasonCode).toBe('APP_SHELL_REMOTE_APP_LOGIN_EXPIRED');
  });

  it('does not adopt a different primary PC while an inline session is disconnected', async () => {
    const fixture = makeRemoteFixture();
    const session = track(createWebNimiAppSession({
      ...BASE_CONFIG, autoConnect: false,
      inline: {
        authorize: vi.fn().mockResolvedValue(fixture.verified), currentAccountId: async () => 'alice',
        expectedAccountId: 'alice', expectedBindingId: 'pc-1',
      },
    }));
    await session.start();
    fixture.context.primary.bindingId = 'pc-2';
    await session.recheck();
    expect(session.getSnapshot()).toMatchObject({
      identity: { status: 'signed-out' }, view: null, revoked: true, issue: { reasonCode: 'PRIMARY_RUNTIME_BINDING_CHANGED' },
    });
    expect(fixture.end).toHaveBeenCalledOnce();
    fixture.context.primary.bindingId = 'pc-1';
    await session.recheck();
    await session.connectRuntime();
    expect(connectMock).not.toHaveBeenCalled();
  });

  it('preserves an inline admission error when revocation is uncertain', async () => {
    const fixture = makeRemoteFixture();
    fixture.context.primary.bindingId = 'pc-2';
    fixture.end.mockRejectedValueOnce(new Error('offline'));
    const session = track(createWebNimiAppSession({
      ...BASE_CONFIG,
      inline: {
        authorize: vi.fn().mockResolvedValue(fixture.verified), currentAccountId: async () => 'alice',
        expectedAccountId: 'alice', expectedBindingId: 'pc-1',
      },
    }));
    await session.start();
    expect(session.getSnapshot()).toMatchObject({
      identity: { status: 'signed-out' }, pendingRevocation: true, issue: { reasonCode: 'PRIMARY_RUNTIME_BINDING_CHANGED' },
    });
    await session.recheck();
    await session.connectRuntime();
    expect(connectMock).not.toHaveBeenCalled();
    if (session.account.kind !== 'app-session') throw new Error('expected an App session');
    await session.account.signOut();
    expect(fixture.end).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot().pendingRevocation).toBe(false);
  });

  it('rechecks the current browser login before restoring a cached inline page', async () => {
    const fixture = makeRemoteFixture();
    const session = track(rootExports.createWebNimiAppSession({
      ...BASE_CONFIG,
      inline: {
        authorize: vi.fn().mockResolvedValue(fixture.verified), currentAccountId: async () => 'bob',
        expectedAccountId: 'alice', expectedBindingId: 'pc-1',
      },
    }));
    await session.start();
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    expect(session.getSnapshot().view?.scope).toBeNull();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await vi.waitFor(() => expect(fixture.end).toHaveBeenCalledOnce());
    expect(session.getSnapshot()).toMatchObject({ identity: { status: 'signed-out' }, view: null, revoked: true });
    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('ends an inline authorization that finishes after the account has left', async () => {
    const fixture = makeRemoteFixture();
    const pending = deferred<typeof fixture.verified>();
    const session = track(rootExports.createWebNimiAppSession({
      ...BASE_CONFIG,
      inline: {
        authorize: vi.fn().mockReturnValue(pending.promise), currentAccountId: async () => 'alice',
        expectedAccountId: 'alice', expectedBindingId: 'pc-1',
      },
    }));
    const started = session.start();
    session.dispose();
    pending.resolve(fixture.verified);
    await started;
    expect(fixture.end).toHaveBeenCalledOnce();
    expect(connectMock).not.toHaveBeenCalled();
  });

  it('leaves sign-in when the inline context ends before it can be adopted', async () => {
    const fixture = makeRemoteFixture();
    const pending = deferred<typeof fixture.verified>();
    const session = track(rootExports.createWebNimiAppSession({
      ...BASE_CONFIG,
      inline: {
        authorize: vi.fn().mockReturnValue(pending.promise), currentAccountId: async () => 'alice',
        expectedAccountId: 'alice', expectedBindingId: 'pc-1',
      },
    }));
    const started = session.start();
    fixture.verified.detach();
    pending.resolve(fixture.verified);
    await started;
    expect(session.getSnapshot()).toMatchObject({
      busy: 'none', identity: { status: 'signed-out' }, view: null,
      issue: { area: 'identity', reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' },
    });
    expect(fixture.end).toHaveBeenCalledOnce();
    expect(connectMock).not.toHaveBeenCalled();
  });

  it.each([
    ['pc-2', 'app', 'PRIMARY_RUNTIME_BINDING_CHANGED'],
    ['pc-1', 'official_manager', 'APP_SHELL_REMOTE_APP_SOURCE_REQUIRED'],
  ])('rejects an inline context for %s and %s before creating a peer', async (bindingId, role, reasonCode) => {
    const fixture = makeRemoteFixture();
    fixture.context.primary.bindingId = bindingId;
    fixture.context.source.role = role;
    const session = track(rootExports.createWebNimiAppSession({
      ...BASE_CONFIG,
      inline: {
        authorize: vi.fn().mockResolvedValue(fixture.verified), currentAccountId: async () => 'alice',
        expectedAccountId: 'alice', expectedBindingId: 'pc-1',
      },
    }));
    await session.start();
    expect(session.getSnapshot()).toMatchObject({ issue: { reasonCode }, view: null });
    expect(fixture.end).toHaveBeenCalledOnce();
    expect(connectMock).not.toHaveBeenCalled();
  });

  it('maintains carrier view parity across Cookie Web, Managed Web, Desktop, and Mobile', async () => {
    // 1. Cookie-backed Web: view === webView (strict reference equality)
    makeRemoteFixture();
    const webSession = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await webSession.start();
    const webSnap = webSession.getSnapshot();
    expect(webSnap.revoked).toBe(false);
    expect(webSnap.runtime.status).toBe('connected');
    expect(webSnap.webView).not.toBeNull();
    expect(webSnap.view).toBe(webSnap.webView);
    if (webSnap.runtime.status === 'connected') {
      expect(webSnap.view?.scope).toBe(webSnap.runtime.scope);
    }

    // 2. Non-cookie Managed Web: webView === null, view = { viewKey: scope.viewKey, scope }
    const managedFixture = makeRemoteFixture();
    completeMock.mockResolvedValueOnce(managedFixture.verified as never);
    sessionStorage.setItem(`nimi.remote-app.${BASE_CONFIG.clientId}.login`, JSON.stringify({ state: 'st-managed' }));
    const managedSession = track(createWebNimiAppSession({ ...BASE_CONFIG }));
    await managedSession.start();
    expect(managedSession.getSnapshot().identity.status).toBe('signed-out');
    expect(managedSession.getSnapshot().revoked).toBe(false);
    expect(managedSession.getSnapshot().view).toBeNull();
    await managedSession.acceptCallback(`${BASE_CONFIG.redirectUri}?code=ok&state=st-managed`);
    const managedSnap = managedSession.getSnapshot();
    expect(managedSnap.revoked).toBe(false);
    expect(managedSnap.webView).toBeNull();
    expect(managedSnap.runtime.status).toBe('connected');
    if (managedSnap.runtime.status === 'connected') {
      expect(managedSnap.view).toEqual({
        viewKey: managedSnap.runtime.scope.viewKey,
        scope: managedSnap.runtime.scope,
      });
    }

    // 3. Desktop: webView === null, view = { viewKey: scope.viewKey, scope }
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__ = {
      invoke: async (command: string) => {
        if (command === 'nimi.shell.localApp.sessionStatus') {
          return {
            state: 'ready',
            reasonCode: 'action-executed',
            retryable: false,
            features: { modelSettings: true, localAgents: false, agentManagement: false },
            currentUser: {
              state: 'ready',
              value: { handle: 'alice', displayName: 'Alice Desktop', avatarUrl: null },
              reasonCode: 'action-executed',
              retryable: false,
            },
          };
        }
        throw new Error(`Unexpected IPC ${command}`);
      },
    };
    const desktopSession = track(createDesktopNimiAppSession());
    await desktopSession.start();
    const desktopSnap = desktopSession.getSnapshot();
    expect(desktopSnap.revoked).toBe(false);
    expect(desktopSnap.webView).toBeNull();
    expect(desktopSnap.runtime.status).toBe('connected');
    if (desktopSnap.runtime.status === 'connected') {
      expect(desktopSnap.view).toEqual({
        viewKey: desktopSnap.runtime.scope.viewKey,
        scope: desktopSnap.runtime.scope,
      });
    }

    // 4. Mobile: webView === null, view = { viewKey: scope.viewKey, scope }
    const mobileFixture = makeRemoteFixture({ sourceKind: 'android-app-link' });
    completeMock.mockResolvedValueOnce(mobileFixture.verified as never);
    sessionStorage.setItem(`nimi.remote-app.${BASE_CONFIG.clientId}.login`, JSON.stringify({ state: 'st-mobile' }));
    const mobileSession = track(createMobileNimiAppSession(BASE_CONFIG));
    await mobileSession.start();
    await mobileSession.acceptCallback(`${BASE_CONFIG.redirectUri}?code=ok&state=st-mobile`);
    const mobileSnap = mobileSession.getSnapshot();
    expect(mobileSnap.revoked).toBe(false);
    expect(mobileSnap.webView).toBeNull();
    expect(mobileSnap.runtime.status).toBe('connected');
    if (mobileSnap.runtime.status === 'connected') {
      expect(mobileSnap.view).toEqual({
        viewKey: mobileSnap.runtime.scope.viewKey,
        scope: mobileSnap.runtime.scope,
      });
    }
  });

  it('preserves retained view with revoked=false across Web transient disconnect, suspendRuntime, 30s timeout, and non-revocation errors', async () => {
    vi.useFakeTimers();
    const fixture = makeRemoteFixture();
    const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await session.start();
    const connectedSnap = session.getSnapshot();
    const initialViewKey = connectedSnap.view!.viewKey;

    // 1. Transient peer drop -> recovering, view === webView with same viewKey & scope: null, revoked: false
    connectMock.mockRejectedValue(
      createNimiError({
        message: 'Primary offline',
        reasonCode: 'PRIMARY_RUNTIME_OFFLINE',
        source: 'realm',
      }),
    );
    fixture.emitStage('closed');
    const recoveringSnap = session.getSnapshot();
    expect(recoveringSnap.runtime.status).toBe('recovering');
    expect(recoveringSnap.revoked).toBe(false);
    expect(recoveringSnap.view).toBe(recoveringSnap.webView);
    expect(recoveringSnap.view).toEqual({ viewKey: initialViewKey, scope: null });

    // 2. 30s recoveryDeadline fires -> disconnected with DIRECT_CONNECTION_UNAVAILABLE, view still retained, revoked: false
    await vi.advanceTimersByTimeAsync(30_000);
    const timedOutSnap = session.getSnapshot();
    expect(timedOutSnap.runtime.status).toBe('disconnected');
    expect(timedOutSnap.issue?.reasonCode).toBe('DIRECT_CONNECTION_UNAVAILABLE');
    expect(timedOutSnap.revoked).toBe(false);
    expect(timedOutSnap.view).toBe(timedOutSnap.webView);
    expect(timedOutSnap.view).toEqual({ viewKey: initialViewKey, scope: null });

    // 3. Reconnect succeeds -> same viewKey restored
    connectMock.mockImplementationOnce(async () => fixture.makeConnection() as never);
    await session.connectRuntime();
    const reconnectedSnap = session.getSnapshot();
    expect(reconnectedSnap.runtime.status).toBe('connected');
    expect(reconnectedSnap.revoked).toBe(false);
    expect(reconnectedSnap.view?.viewKey).toBe(initialViewKey);
    expect(reconnectedSnap.view?.scope).not.toBeNull();

    // 4. suspendRuntime() retains view & keeps revoked === false
    session.suspendRuntime();
    const suspendedSnap = session.getSnapshot();
    expect(suspendedSnap.runtime.status).toBe('disconnected');
    expect(suspendedSnap.revoked).toBe(false);
    expect(suspendedSnap.view).toBe(suspendedSnap.webView);
    expect(suspendedSnap.view).toEqual({ viewKey: initialViewKey, scope: null });

    // 5. Manual disconnect clears view but NEVER sets revoked === true
    session.disconnectRuntime();
    const manualSnap = session.getSnapshot();
    expect(manualSnap.runtime).toMatchObject({ status: 'disconnected', reason: 'manual-disconnect' });
    expect(manualSnap.revoked).toBe(false);
    expect(manualSnap.view).toBeNull();
    expect(manualSnap.webView).toBeNull();

    // 6. Non-revocation errors NEVER set revoked === true
    for (const nonRevocationCode of [
      'PRIMARY_RUNTIME_OFFLINE',
      'PRIMARY_RUNTIME_NOT_BOUND',
      'RUNTIME_COORDINATION_UNAVAILABLE',
      'REALM_UNAVAILABLE',
    ]) {
      connectMock.mockRejectedValueOnce(
        createNimiError({ message: nonRevocationCode, reasonCode: nonRevocationCode, source: 'realm' }),
      );
      await session.connectRuntime();
      expect(session.getSnapshot().issue?.reasonCode).toBe(nonRevocationCode);
      expect(session.getSnapshot().revoked).toBe(false);
    }

    // 7. dispose() NEVER sets revoked === true
    session.dispose();
    expect(session.getSnapshot().revoked).toBe(false);
  });

  it.each(ALL_REVOCATION_REASON_CODES)(
    'latches revoked=true and clears view/webView on revocation reason code %s',
    async (reasonCode) => {
      const fixture = makeRemoteFixture();
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      const { shell } = mountShell(session, { accessMode: 'guest-preview' });
      await session.start();
      expect(session.getSnapshot().revoked).toBe(false);
      expect(shell.scope).not.toBeNull();

      fixture.read.mockRejectedValueOnce(
        createNimiError({ message: `Revoked: ${reasonCode}`, reasonCode, source: 'realm' }),
      );
      await session.recheck();

      const snap = session.getSnapshot();
      expect(snap.revoked).toBe(true);
      expect(snap.view).toBeNull();
      expect(snap.webView).toBeNull();
      expect(snap.runtime.status).not.toBe('connected');
      expect(shell.snapshot).toBe(snap);
      expect(shell.scope).toBeNull();
      expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'revoked' });
    },
  );

  it('latches revoked=true on all unexpected session loss paths (Remote & Desktop) and NOT on non-revocation Desktop outages', async () => {
    // 1. Remote watchIdentity signal abort
    {
      const fixture = makeRemoteFixture();
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      fixture.detach();
      expect(session.getSnapshot().revoked).toBe(true);
      expect(session.getSnapshot().view).toBeNull();
    }

    // 2. Remote watchIdentity expiry timer
    {
      vi.useFakeTimers();
      const fixture = makeRemoteFixture({ expiresInMs: 5000 });
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      // Mark inactive right before expiry callback fires (matches SDK expiry semantics)
      Object.defineProperty(fixture.verified, 'active', { get: () => false, configurable: true });
      await vi.advanceTimersByTimeAsync(5000);
      expect(session.getSnapshot().revoked).toBe(true);
      expect(session.getSnapshot().view).toBeNull();
      vi.useRealTimers();
    }

    // 3. Remote recheck() with !verified.active (generic error code)
    {
      const fixture = makeRemoteFixture();
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      fixture.read.mockImplementationOnce(async () => {
        Object.defineProperty(fixture.verified, 'active', { get: () => false, configurable: true });
        throw createNimiError({ message: 'Expired', reasonCode: 'AUTH_SESSION_REVOKED', source: 'realm' });
      });
      await session.recheck();
      expect(session.getSnapshot().revoked).toBe(true);
      expect(session.getSnapshot().view).toBeNull();
    }

    // 4. Remote recheck() invalid source role/kind -> non-manual signOut stays revoked even after end() completes
    {
      const fixture = makeRemoteFixture();
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      fixture.context.source.role = 'admin';
      await session.recheck();
      expect(session.getSnapshot().identity.status).toBe('signed-out');
      expect(session.getSnapshot().pendingRevocation).toBe(false);
      expect(session.getSnapshot().revoked).toBe(true);
      expect(session.getSnapshot().view).toBeNull();
    }

    // 5. Remote accountBinding change while admitted -> stays revoked even after end() completes
    {
      const fixture = makeRemoteFixture();
      let currentContext = { contextKey: 'site-user-1', expectedNimiAccountId: 'alice' };
      const bindingListeners = new Set<() => void>();
      const session = track(
        createWebNimiAppSession({
          ...BASE_CONFIG,
          credentialMode: 'same-origin-cookie',
          accountBinding: {
            current: () => currentContext,
            subscribe: (fn) => {
              bindingListeners.add(fn);
              return () => bindingListeners.delete(fn);
            },
          },
        }),
      );
      await session.start();
      expect(session.getSnapshot().revoked).toBe(false);

      currentContext = { contextKey: 'site-user-2', expectedNimiAccountId: 'bob' };
      for (const fn of bindingListeners) fn();
      await vi.waitFor(() => expect(session.getSnapshot().busy).toBe('none'));
      expect(fixture.end).toHaveBeenCalledOnce();
      expect(session.getSnapshot().identity.status).toBe('signed-out');
      expect(session.getSnapshot().revoked).toBe(true);
      expect(session.getSnapshot().view).toBeNull();
    }

    // 6. Remote cross-tab ended & established after manual disconnect STILL triggers revoked=true
    {
      makeRemoteFixture();
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      session.disconnectRuntime();
      expect(session.getSnapshot().revoked).toBe(false);
      dispatchCrossTab('ended', 'ctx-alice');
      expect(session.getSnapshot().revoked).toBe(true);
    }

    // 7. Desktop recheck(): unavailable & IPC catch do NOT set revoked; !sessionBound with state !== 'unavailable' DOES set revoked
    {
      let desktopMode: 'authorizing-cold' | 'ready' | 'unavailable' | 'ipc-throw' | 'revoked-lost' = 'authorizing-cold';
      (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__ = {
        invoke: async (command: string) => {
          if (command !== 'nimi.shell.localApp.sessionStatus') throw new Error(`Unexpected ${command}`);
          if (desktopMode === 'ipc-throw') {
            throw createNimiError({ message: 'IPC down', reasonCode: 'IPC_TRANSPORT_ERROR', source: 'runtime' });
          }
          if (desktopMode === 'authorizing-cold') {
            return {
              state: 'authorizing',
              reasonCode: 'auth-required',
              retryable: false,
              features: { modelSettings: false, localAgents: false, agentManagement: false },
              currentUser: { state: 'unavailable', value: null, reasonCode: 'current-user-display-unavailable', retryable: true },
            };
          }
          if (desktopMode === 'revoked-lost') {
            return {
              state: 'revoked',
              reasonCode: 'local-app-session-revoked',
              retryable: false,
              features: { modelSettings: false, localAgents: false, agentManagement: false },
              currentUser: { state: 'unavailable', value: null, reasonCode: 'current-user-display-unavailable', retryable: true },
            };
          }
          if (desktopMode === 'unavailable') {
            return {
              state: 'runtime-unavailable',
              reasonCode: 'runtime-daemon-restarting',
              retryable: true,
              features: { modelSettings: false, localAgents: false, agentManagement: false },
              currentUser: { state: 'unavailable', value: null, reasonCode: 'current-user-display-unavailable', retryable: true },
            };
          }
          return {
            state: 'ready',
            reasonCode: 'action-executed',
            retryable: false,
            features: { modelSettings: true, localAgents: false, agentManagement: false },
            currentUser: {
              state: 'ready',
              value: { handle: 'alice', displayName: 'Alice Desktop', avatarUrl: null },
              reasonCode: 'action-executed',
              retryable: false,
            },
          };
        },
      };
      const desktop = track(createDesktopNimiAppSession());
      await desktop.start();
      // Cold signed-out (never admitted) -> NOT revoked
      expect(desktop.getSnapshot().identity.status).toBe('signed-out');
      expect(desktop.getSnapshot().revoked).toBe(false);

      // Admitted -> connected
      desktopMode = 'ready';
      await desktop.recheck();
      expect(desktop.getSnapshot().runtime.status).toBe('connected');
      expect(desktop.getSnapshot().revoked).toBe(false);
      expect(desktop.getSnapshot().view).not.toBeNull();

      // Temporary unavailable state -> NOT revoked
      desktopMode = 'unavailable';
      await desktop.recheck();
      expect(desktop.getSnapshot().identity.status).toBe('unavailable');
      expect(desktop.getSnapshot().revoked).toBe(false);
      expect(desktop.getSnapshot().view).toBeNull();

      // IPC catch -> NOT revoked
      desktopMode = 'ipc-throw';
      await desktop.recheck();
      expect(desktop.getSnapshot().identity.status).toBe('unavailable');
      expect(desktop.getSnapshot().revoked).toBe(false);

      // Now runtime returns revoked (!sessionBound, state !== 'unavailable') after prior admission -> REVOKED!
      desktopMode = 'revoked-lost';
      await desktop.recheck();
      expect(desktop.getSnapshot().identity.status).toBe('signed-out');
      expect(desktop.getSnapshot().revoked).toBe(true);
      expect(desktop.getSnapshot().view).toBeNull();

      // Subsequent IPC error while revoked MUST preserve revoked === true
      desktopMode = 'ipc-throw';
      await desktop.recheck();
      expect(desktop.getSnapshot().revoked).toBe(true);

      // Re-admission in Home clears revoked === false and restores view
      desktopMode = 'ready';
      await desktop.recheck();
      expect(desktop.getSnapshot().revoked).toBe(false);
      expect(desktop.getSnapshot().runtime.status).toBe('connected');
      expect(desktop.getSnapshot().view).not.toBeNull();
    }
  });

  it('prevents transient unlock during connecting/recheck/cancelSignIn and renders PC-approval prompt inside locked gate while revoked', async () => {
    const fixture = makeRemoteFixture();
    const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    const { shell, main } = mountShell(session, { accessMode: 'guest-preview' });
    await session.start();
    expect(main.hasAttribute('inert')).toBe(false);

    // Binding changed during recheck -> revoked === true, Light DOM inert
    fixture.context.primary.bindingId = 'pc-2';
    await session.recheck();
    expect(session.getSnapshot().issue?.reasonCode).toBe('PRIMARY_RUNTIME_BINDING_CHANGED');
    expect(session.getSnapshot().revoked).toBe(true);
    expect(session.getSnapshot().view).toBeNull();
    expect(main.hasAttribute('inert')).toBe(true);

    // Click "Check again" -> connectRuntime() enters connecting (issue: null) -> MUST STAY revoked & inert!
    const pendingConnect = deferred<ReturnType<typeof fixture.makeConnection>>();
    let emitRetryStage: ((stage: NimiShellConnectStage) => void) | undefined;
    connectMock.mockReset();
    connectMock.mockImplementationOnce(async (_verified, opts) => {
      emitRetryStage = opts?.onState as ((stage: NimiShellConnectStage) => void) | undefined;
      return pendingConnect.promise as never;
    });
    const observedRevokedDuringRetry: boolean[] = [];
    const unsubscribe = session.subscribe(() => {
      observedRevokedDuringRetry.push(session.getSnapshot().revoked);
    });

    const shadow = shell.shadowRoot!;
    const checkAgainBtn = shadow.querySelector<HTMLButtonElement>('button.btn-primary')!;
    checkAgainBtn.click();
    await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));

    // In-flight connecting (issue cleared to null) -> STILL revoked, STILL inert, shows connecting card
    expect(session.getSnapshot().issue).toBeNull();
    expect(session.getSnapshot().runtime.status).toBe('connecting');
    expect(session.getSnapshot().revoked).toBe(true);
    expect(main.hasAttribute('inert')).toBe(true);
    expect(shadow.textContent).toContain('Connecting to your Nimi PC');

    // waiting-for-pc -> STILL revoked, STILL inert, shows waiting-for-pc prompt
    emitRetryStage?.('waiting-for-pc');
    expect(session.getSnapshot().revoked).toBe(true);
    expect(main.hasAttribute('inert')).toBe(true);
    expect(shadow.textContent).toContain('Connecting to Studio PC');

    // awaiting-pc-approval -> STILL revoked, STILL inert, shows PC-approval prompt inside Shadow DOM gate!
    emitRetryStage?.('awaiting-pc-approval');
    expect(session.getSnapshot().revoked).toBe(true);
    expect(session.getSnapshot().view).toBeNull();
    expect(main.hasAttribute('inert')).toBe(true);
    expect(shadow.textContent).toContain('Confirm on Studio PC in Nimi Home');

    // Every tick during retry stayed revoked === true
    expect(observedRevokedDuringRetry.every((v) => v === true)).toBe(true);

    // PC approves -> connected clears revoked === false and unlocks Light DOM!
    unsubscribe();
    pendingConnect.resolve(fixture.makeConnection());
    await vi.waitFor(() => expect(session.getSnapshot().runtime.status).toBe('connected'));
    expect(session.getSnapshot().revoked).toBe(false);
    expect(session.getSnapshot().view).not.toBeNull();
    expect(main.hasAttribute('inert')).toBe(false);

    // Now test signed-out revoked persistence across recheck (!session.active), signIn, and cancelSignIn
    fixture.detach();
    expect(session.getSnapshot().revoked).toBe(true);
    expect(main.hasAttribute('inert')).toBe(true);

    await session.recheck();
    expect(session.getSnapshot().revoked).toBe(true);
    expect(main.hasAttribute('inert')).toBe(true);

    const pendingPrepare = deferred<{ authorizationUrl: string; transaction: { state: string } }>();
    prepareMock.mockReturnValueOnce(pendingPrepare.promise as never);
    if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
    const signInPromise = session.account.signIn();
    expect(session.getSnapshot().busy).toBe('sign-in');
    expect(session.getSnapshot().revoked).toBe(true);
    expect(main.hasAttribute('inert')).toBe(true);

    session.cancelSignIn();
    pendingPrepare.resolve({ authorizationUrl: 'https://nimi.ai/auth', transaction: { state: 'x' } });
    await signInPromise;
    expect(session.getSnapshot().busy).toBe('none');
    expect(session.getSnapshot().revoked).toBe(true);
    expect(main.hasAttribute('inert')).toBe(true);

    // Fresh verified identify() (Exit b) via callback clears revoked=false!
    const freshFixture = makeRemoteFixture();
    completeMock.mockResolvedValueOnce(freshFixture.verified as never);
    sessionStorage.setItem(`nimi.remote-app.${BASE_CONFIG.clientId}.login`, JSON.stringify({ state: 're-admit' }));
    localStorage.setItem(`nimi.app-session:${BASE_CONFIG.clientId}:attempt`, 're-admit');
    await session.acceptCallback(`${BASE_CONFIG.redirectUri}?code=fresh&state=re-admit`);
    expect(session.getSnapshot().identity.status).toBe('signed-in');
    expect(session.getSnapshot().revoked).toBe(false);
    expect(main.hasAttribute('inert')).toBe(false);
  });

  it('keeps explicit signIn() start non-revoked unless previous.end() fails, and verifies deterministic event order for transient/manual disconnect & sign-out', async () => {
    // 1. Explicit signIn() from admitted session: previous.end() succeeds -> revoked stays false; if previous.end() fails -> pendingRevocation=true -> revoked=true
    {
      const fixture = makeRemoteFixture();
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      prepareMock.mockResolvedValueOnce({ authorizationUrl: 'https://nimi.ai/auth', transaction: { state: 's1' } } as never);
      if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
      await session.account.signIn();
      expect(session.getSnapshot().revoked).toBe(false);
      expect(fixture.end).toHaveBeenCalledOnce();
    }
    {
      const fixture = makeRemoteFixture({
        endImpl: async () => {
          throw createNimiError({ message: 'End failed', reasonCode: 'REALM_UNAVAILABLE', source: 'realm' });
        },
      });
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
      await session.account.signIn();
      expect(fixture.end).toHaveBeenCalledOnce();
      expect(session.getSnapshot().pendingRevocation).toBe(true);
      expect(session.getSnapshot().revoked).toBe(true);
    }

    // 2. Deterministic event order on transient disconnect, manual disconnect, and manual sign-out
    {
      localStorage.clear();
      sessionStorage.clear();
      const fixture = makeRemoteFixture({ accountId: 'carol' });
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      const { shell } = mountShell(session, { accessMode: 'guest-preview' });
      await session.start();

      const events: Array<{ type: string; detail: unknown; scopeNull: boolean }> = [];
      for (const type of ['nimi:revoked', 'nimi:scope-change', 'nimi:disconnected', 'nimi:state-change'] as const) {
        shell.addEventListener(type, (ev) => {
          events.push({ type, detail: ev.detail, scopeNull: shell.scope === null });
        });
      }

      // Transient disconnect -> scope-change -> disconnected -> state-change
      fixture.emitStage('closed');
      expect(events.map((e) => e.type)).toEqual(['nimi:scope-change', 'nimi:disconnected', 'nimi:state-change']);
      expect(events[0]!.detail).toMatchObject({ scope: null, retained: true, reason: 'transient-disconnect' });
      expect(events[1]!.detail).toEqual({ manual: false, retained: true });
      expect(events.every((e) => e.scopeNull)).toBe(true);

      // Manual disconnect from recovering -> scope-change -> disconnected -> state-change
      events.length = 0;
      session.disconnectRuntime();
      expect(events.map((e) => e.type)).toEqual(['nimi:scope-change', 'nimi:disconnected', 'nimi:state-change']);
      expect(events[0]!.detail).toEqual({ scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' });
      expect(events[1]!.detail).toEqual({ manual: true, retained: false });

      // Reconnect then manual sign-out -> scope-change -> state-change (NO revoked, NO disconnected)
      await session.connectRuntime();
      events.length = 0;
      if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
      await session.account.signOut();
      expect(events.filter((e) => e.type !== 'nimi:state-change').map((e) => e.type)).toEqual(['nimi:scope-change']);
      expect(events[0]!.detail).toEqual({ scope: null, viewKey: null, retained: false, reason: 'signed-out' });
    }
  });

  it.each(['identity', 'runtime'] as const)(
    'preserves the signed-out event when the %s abort handler disconnects',
    async (source) => {
      makeRemoteFixture();
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      const { shell } = mountShell(session);
      await session.start();
      const { identity, runtime } = session.getSnapshot();
      if (identity.status !== 'signed-in' || runtime.status !== 'connected'
        || session.account.kind !== 'app-session') throw new Error('Expected a connected web session');
      const reasons: string[] = [];
      shell.addEventListener('nimi:scope-change', ({ detail }) => reasons.push(detail.reason));
      const signal = source === 'identity' ? identity.signal : runtime.scope.signal;
      signal.addEventListener('abort', () => shell.triggerDisconnect(), { once: true });
      await session.account.signOut();
      expect(signal.aborted).toBe(true);
      expect(reasons).toEqual(['signed-out']);
      expect(Object.keys(localStorage).some((key) => key.endsWith(':disconnected'))).toBe(false);
    },
  );

  it.each(['sync on revocation', 'microtask on sign-out', 'microtask on revocation'] as const)(
    'keeps a failed sign-out locked and retryable after a disconnect (%s)',
    async (timing) => {
      const fixture = makeRemoteFixture();
      fixture.end.mockRejectedValueOnce(new Error('Realm unavailable'));
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      const { shell, main } = mountShell(session);
      await session.start();
      const disconnect = vi.fn(() => shell.triggerDisconnect());
      if (timing === 'sync on revocation') {
        shell.addEventListener('nimi:revoked', disconnect);
      } else if (timing === 'microtask on revocation') {
        shell.addEventListener('nimi:revoked', () => queueMicrotask(disconnect));
      } else {
        shell.addEventListener('nimi:scope-change', ({ detail }) => {
          if (detail.reason === 'signed-out') queueMicrotask(disconnect);
        });
      }

      if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
      await session.account.signOut();
      expect(disconnect).toHaveBeenCalledOnce();
      expect(shell.snapshot).toMatchObject({
        busy: 'none', pendingRevocation: true, revoked: true, view: null,
        issue: { area: 'identity', message: 'Realm unavailable' },
      });
      expect(main.hasAttribute('inert')).toBe(true);
      const retry = Array.from(shell.shadowRoot!.querySelectorAll('button'))
        .find((button) => button.textContent === 'Retry sign-out');
      expect(retry?.disabled).toBe(false);
      retry!.click();
      expect(main.hasAttribute('inert')).toBe(true);
      await vi.waitFor(() => expect(shell.snapshot.busy).toBe('none'));
      expect(fixture.end).toHaveBeenCalledTimes(2);
      expect(shell.snapshot).toMatchObject({ pendingRevocation: false, revoked: false, issue: null });
      expect(main.hasAttribute('inert')).toBe(false);
    },
  );

  it.each(['disconnectRuntime', 'suspendRuntime', 'connectRuntime'] as const)(
    'finishes sign-out despite %s while the Realm response is pending',
    async (action) => {
      const gate = deferred<void>();
      const fixture = makeRemoteFixture({ endImpl: () => gate.promise });
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
      const ending = session.account.signOut();
      await session[action]();
      gate.resolve();
      await ending;
      expect(fixture.end).toHaveBeenCalledOnce();
      expect(connectMock).toHaveBeenCalledOnce();
      expect(session.getSnapshot()).toMatchObject({
        identity: { status: 'signed-out' }, runtime: { status: 'disconnected', reason: 'signed-out' },
        busy: 'none', pendingRevocation: false, revoked: false, view: null,
      });
    },
  );

  it('guarantees zero true->false->true bounce during manual signOut(true) while end() is in flight', async () => {
    // Case A: end() FAILS while revoked -> stays true on every single tick!
    {
      const endGate = deferred<void>();
      const fixture = makeRemoteFixture({ endImpl: () => endGate.promise });
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();

      // Revoke via pause
      fixture.read.mockRejectedValueOnce(
        createNimiError({ message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
      );
      await session.recheck();
      expect(session.getSnapshot().revoked).toBe(true);

      const history: boolean[] = [session.getSnapshot().revoked];
      session.subscribe(() => history.push(session.getSnapshot().revoked));

      if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
      const signOutPromise = session.account.signOut();
      // While end() is in flight: STILL revoked === true
      expect(session.getSnapshot().busy).toBe('sign-out');
      expect(session.getSnapshot().revoked).toBe(true);

      endGate.reject(createNimiError({ message: 'Realm unreachable', reasonCode: 'REALM_UNAVAILABLE', source: 'realm' }));
      await signOutPromise;
      expect(session.getSnapshot().pendingRevocation).toBe(true);
      expect(session.getSnapshot().revoked).toBe(true);
      expect(history.every((v) => v === true)).toBe(true);

      // Retry signOut(true) and succeed -> stays true during flight, then clears to false ONLY on confirmation!
      const retryGate = deferred<void>();
      fixture.end.mockImplementationOnce(() => retryGate.promise);
      const retryHistory: Array<{ busy: string; pendingRevocation: boolean; revoked: boolean }> = [];
      session.subscribe(() => {
        const s = session.getSnapshot();
        retryHistory.push({ busy: s.busy, pendingRevocation: s.pendingRevocation, revoked: s.revoked });
      });
      const retryPromise = session.account.signOut();
      expect(session.getSnapshot().revoked).toBe(true);
      expect(session.getSnapshot().pendingRevocation).toBe(true);
      retryGate.resolve();
      await retryPromise;
      expect(session.getSnapshot().pendingRevocation).toBe(false);
      expect(session.getSnapshot().revoked).toBe(false);
      // Verify monotonic transition: all true while pending, then false after confirmed
      const firstFalse = retryHistory.findIndex((entry) => !entry.revoked);
      expect(firstFalse).toBeGreaterThan(0);
      expect(retryHistory.slice(0, firstFalse).every((entry) => entry.revoked)).toBe(true);
      expect(retryHistory.slice(firstFalse).every((entry) => !entry.revoked)).toBe(true);
    }

    // Case B: revoked via pause (pendingRevocation=false), manual signOut(true) succeeds -> true during end(), false once confirmed
    {
      const endGate = deferred<void>();
      const fixture = makeRemoteFixture({ endImpl: () => endGate.promise });
      const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      await session.start();
      fixture.read.mockRejectedValueOnce(
        createNimiError({ message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
      );
      await session.recheck();
      expect(session.getSnapshot().revoked).toBe(true);
      expect(session.getSnapshot().pendingRevocation).toBe(false);

      if (session.account.kind !== 'app-session') throw new Error('Expected remote session');
      const p = session.account.signOut();
      expect(session.getSnapshot().revoked).toBe(true);
      endGate.resolve();
      await p;
      expect(session.getSnapshot().pendingRevocation).toBe(false);
      expect(session.getSnapshot().revoked).toBe(false);
    }
  });

  it('guards createRuntimeLifecycle.resume() with !next.revoked so revoked sessions never auto-reconnect', async () => {
    const connectRuntime = vi.fn(async () => {});
    const suspendRuntime = vi.fn();
    let current: NimiAppSessionSnapshot = Object.freeze<NimiAppSessionSnapshot>({
      identity: { status: 'signed-in', user: { displayName: 'Alice' }, viewKey: 'id-1', signal: new AbortController().signal },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: null },
      webView: { viewKey: 'web-1', scope: null },
    });
    const recheck = vi.fn(async () => {
      // Simulate recheck observing revoked=true even with issue=null and pendingRevocation=false
      current = Object.freeze({
        ...current,
        revoked: true,
        view: null,
        webView: null,
      });
    });
    const fakeSession: NimiAppSession = Object.freeze({
      getSnapshot: () => current,
      subscribe: () => () => {},
      start: async () => {},
      acceptCallback: async () => false,
      recheck,
      connectRuntime,
      cancelSignIn: () => {},
      disconnectRuntime: () => {},
      suspendRuntime,
      account: { kind: 'app-session' as const, signIn: async () => {}, signOut: async () => {} },
      dispose: () => {},
    });

    // Start connected so suspend() captures pending snapshot
    const liveScope = {
      client: {} as never,
      features: { modelSettings: false, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'conn-1',
    };
    const connectedSnap: NimiAppSessionSnapshot = Object.freeze<NimiAppSessionSnapshot>({
      ...current,
      runtime: { status: 'connected', scope: liveScope },
      view: { viewKey: 'web-1', scope: liveScope },
      webView: { viewKey: 'web-1', scope: liveScope },
    });
    const disconnectedSnap = current;
    current = connectedSnap;
    suspendRuntime.mockImplementation(() => {
      current = disconnectedSnap;
    });

    const lifecycle = createRuntimeLifecycle(fakeSession, true);
    lifecycle.suspend();
    expect(lifecycle.pending).toBe(true);
    await lifecycle.resume();
    expect(recheck).toHaveBeenCalledOnce();
    expect(connectRuntime).not.toHaveBeenCalled();
  });

  it('enforces NimiShellElement zero-dual-truth parity, post-commit consistency, deterministic event order, and rising-edge nimi:revoked', async () => {
    const fixture = makeRemoteFixture({ modelSettings: true });
    const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    const { shell } = mountShell(session, {
      accessMode: 'guest-preview',
      aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', label: 'Chat' }],
    });
    await session.start();

    const trace: Array<{
      event: string;
      snapshotRevoked: boolean;
      snapshotViewNull: boolean;
      shellScopeNull: boolean;
      requireReason: string | null;
      detail: unknown;
    }> = [];

    const record = (event: string, detail: unknown) => {
      const req = shell.requireRuntime({ silent: true });
      trace.push({
        event,
        snapshotRevoked: shell.snapshot.revoked,
        snapshotViewNull: shell.snapshot.view === null,
        shellScopeNull: shell.scope === null,
        requireReason: req.ok ? null : req.reason,
        detail,
      });
      // Parity invariant inside EVERY listener: shell.snapshot === session.getSnapshot(), shell.scope === view?.scope ?? null
      expect(shell.snapshot).toBe(session.getSnapshot());
      expect(shell.scope).toBe(shell.snapshot.view?.scope ?? null);
    };

    shell.addEventListener('nimi:revoked', (e) => record('nimi:revoked', e.detail));
    shell.addEventListener('nimi:scope-change', (e) => record('nimi:scope-change', e.detail));
    shell.addEventListener('nimi:disconnected', (e) => record('nimi:disconnected', e.detail));
    shell.addEventListener('nimi:state-change', (e) => record('nimi:state-change', { revoked: e.detail.snapshot.revoked }));

    // 1. Revocation -> exact order: nimi:revoked -> nimi:scope-change -> nimi:state-change (NO nimi:disconnected)
    fixture.read.mockRejectedValueOnce(
      createNimiError({ message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
    );
    await session.recheck();

    expect(trace.map((t) => t.event)).toEqual(['nimi:revoked', 'nimi:scope-change', 'nimi:state-change']);
    for (const entry of trace) {
      expect(entry.snapshotRevoked).toBe(true);
      expect(entry.snapshotViewNull).toBe(true);
      expect(entry.shellScopeNull).toBe(true);
      expect(entry.requireReason).toBe('revoked');
    }
    expect(trace[1]!.detail).toEqual({ scope: null, viewKey: null, retained: false, reason: 'revoked' });

    // 2. Rising-edge check: staying revoked across failed retry MUST NOT re-fire nimi:revoked!
    trace.length = 0;
    connectMock.mockRejectedValueOnce(
      createNimiError({ message: 'Still paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
    );
    await session.connectRuntime();
    expect(trace.filter((t) => t.event === 'nimi:revoked')).toHaveLength(0);
    expect(shell.snapshot.revoked).toBe(true);

    // 3. Reconnect clears revoked, then revoking a second time fires nimi:revoked again!
    connectMock.mockImplementationOnce(async () => fixture.makeConnection() as never);
    await session.connectRuntime();
    expect(shell.snapshot.revoked).toBe(false);

    trace.length = 0;
    fixture.detach();
    expect(trace.map((t) => t.event)).toEqual(['nimi:revoked', 'nimi:scope-change', 'nimi:state-change']);
    expect(trace[0]!.snapshotRevoked).toBe(true);
  });

  it('supports late hydration of an already-revoked session and clean attachSession swap without stale latch carry-over', async () => {
    // 1. Create and revoke session BEFORE mounting <nimi-shell>
    const fixtureA = makeRemoteFixture();
    const sessionA = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await sessionA.start();
    fixtureA.detach();
    expect(sessionA.getSnapshot().revoked).toBe(true);

    const readySnapshots: NimiAppSessionSnapshot[] = [];
    document.addEventListener('nimi:ready', (e) => {
      readySnapshots.push((e as CustomEvent<{ snapshot: NimiAppSessionSnapshot }>).detail.snapshot);
    });

    const { shell, main } = mountShell(sessionA, { accessMode: 'guest-preview' });
    expect(readySnapshots).toHaveLength(1);
    expect(readySnapshots[0]!.revoked).toBe(true);
    expect(shell.snapshot.revoked).toBe(true);
    expect(shell.scope).toBeNull();
    expect(main.hasAttribute('inert')).toBe(true);
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'revoked' });

    // 2. Swap to a fresh non-revoked sessionB via attachSession -> ZERO stale revocation latch carry-over!
    restoreMock.mockResolvedValueOnce(null);
    const sessionB = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await sessionB.start();
    expect(sessionB.getSnapshot().identity.status).toBe('signed-out');
    expect(sessionB.getSnapshot().revoked).toBe(false);

    const revokedEvents: unknown[] = [];
    shell.addEventListener('nimi:revoked', (e) => revokedEvents.push(e.detail));

    shell.attachSession(sessionB, { autoStart: false });
    expect(revokedEvents).toHaveLength(0);
    expect(shell.snapshot.revoked).toBe(false);
    expect(main.hasAttribute('inert')).toBe(false);
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'signed-out' });

    // 3. Swap back to already-revoked sessionA -> rising edge triggers nimi:revoked and locks Light DOM!
    shell.attachSession(sessionA, { autoStart: false });
    expect(revokedEvents).toHaveLength(1);
    expect(shell.snapshot.revoked).toBe(true);
    expect(main.hasAttribute('inert')).toBe(true);
  });

  it('closes the AI slot BroadcastChannel immediately when snapshot becomes revoked', async () => {
    const openedChannels: Array<{ name: string; closed: boolean; onmessage: ((ev: MessageEvent) => void) | null }> = [];
    class FakeBroadcastChannel {
      readonly name: string;
      closed = false;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(name: string) {
        this.name = name;
        openedChannels.push(this);
      }
      postMessage() {}
      close() {
        this.closed = true;
      }
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel as unknown as typeof BroadcastChannel);

    const fixture = makeRemoteFixture({ modelSettings: true });
    // Build a minimal remote platform without web BroadcastChannel side effects so only slot channel opens
    const platform: NimiRemoteAppPlatform = {
      kind: 'remote',
      sourceKind: 'web',
      config: { ...BASE_CONFIG },
      storage: window.sessionStorage,
      callbackUrl: () => `${BASE_CONFIG.redirectUri}?code=ok&state=slot-ch`,
      navigate: vi.fn(),
      clearCallback: vi.fn(),
      prepare: vi.fn() as never,
      complete: vi.fn(async () => fixture.verified as never),
      connect: vi.fn(async () => fixture.makeConnection() as never),
    };
    sessionStorage.setItem(`nimi.remote-app.${BASE_CONFIG.clientId}.login`, JSON.stringify({ state: 'slot-ch' }));
    const session = track(createNimiAppSession(platform));
    mountShell(session, {
      accessMode: 'guest-preview',
      aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', label: 'Chat' }],
    });
    await session.start();

    const slotChannels = openedChannels.filter((c) => c.name.startsWith('nimi.ai-config:'));
    expect(slotChannels).toHaveLength(1);
    expect(slotChannels[0]!.closed).toBe(false);

    // Revoke -> slot channel MUST close immediately!
    fixture.read.mockRejectedValueOnce(
      createNimiError({ message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
    );
    await session.recheck();
    expect(session.getSnapshot().revoked).toBe(true);
    expect(slotChannels[0]!.closed).toBe(true);
  });

  it('stops recovery and stale event dispatch when nimi:scope-change synchronously calls disconnectRuntime()', async () => {
    vi.useFakeTimers();
    const fixture = makeRemoteFixture();
    const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    const { shell } = mountShell(session, { accessMode: 'guest-preview' });
    await session.start();

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(shell.snapshot.runtime.status).toBe('connected');

    const events: Array<
      | { type: 'scope-change'; reason: string; retained: boolean; viewKey: string | null }
      | { type: 'disconnected'; manual: boolean; retained: boolean }
      | { type: 'state-change'; runtimeStatus: string; reason?: string; viewNull: boolean }
    > = [];

    shell.addEventListener('nimi:scope-change', (event) => {
      events.push({
        type: 'scope-change',
        reason: event.detail.reason,
        retained: event.detail.retained,
        viewKey: event.detail.viewKey,
      });
      if (event.detail.reason === 'transient-disconnect') {
        shell.session?.disconnectRuntime();
      }
    });
    shell.addEventListener('nimi:disconnected', (event) => {
      events.push({
        type: 'disconnected',
        manual: event.detail.manual,
        retained: event.detail.retained,
      });
    });
    shell.addEventListener('nimi:state-change', (event) => {
      const runtime = event.detail.snapshot.runtime;
      events.push({
        type: 'state-change',
        runtimeStatus: runtime.status,
        ...(runtime.status === 'disconnected' || runtime.status === 'unavailable' ? { reason: runtime.reason } : {}),
        viewNull: event.detail.snapshot.view === null,
      });
    });

    fixture.emitStage('closed');
    await vi.advanceTimersByTimeAsync(35_000);

    expect(connectMock).toHaveBeenCalledTimes(1);
    const finalSnap = shell.snapshot;
    expect(finalSnap).toBe(session.getSnapshot());
    expect(finalSnap.runtime.status).toBe('disconnected');
    if (finalSnap.runtime.status === 'disconnected') {
      expect(finalSnap.runtime.reason).toBe('manual-disconnect');
    }
    expect(finalSnap.view).toBeNull();
    expect(finalSnap.webView).toBeNull();
    expect(finalSnap.revoked).toBe(false);
    expect(finalSnap.issue).toBeNull();
    expect(shell.scope).toBeNull();

    const manualDisconnectIndex = events.findIndex(
      (entry) => entry.type === 'scope-change' && entry.reason === 'manual-disconnect',
    );
    expect(manualDisconnectIndex).toBeGreaterThanOrEqual(0);
    expect(events.slice(manualDisconnectIndex)).toEqual([
      { type: 'scope-change', reason: 'manual-disconnect', retained: false, viewKey: null },
      { type: 'disconnected', manual: true, retained: false },
      { type: 'state-change', runtimeStatus: 'disconnected', reason: 'manual-disconnect', viewNull: true },
    ]);
  });

  it('still emits nimi:scope-change when nimi:revoked listener synchronously calls signOut()', async () => {
    const fixture = makeRemoteFixture();
    const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    const { shell } = mountShell(session, { accessMode: 'guest-preview' });
    await session.start();
    expect(shell.scope).not.toBeNull();

    const trace: Array<{ event: string; detail?: unknown }> = [];
    shell.addEventListener('nimi:revoked', (event) => {
      trace.push({ event: 'nimi:revoked', detail: event.detail });
      if (shell.session?.account.kind === 'app-session') {
        void shell.session.account.signOut();
      }
    });
    shell.addEventListener('nimi:scope-change', (event) => {
      trace.push({ event: 'nimi:scope-change', detail: event.detail });
    });

    fixture.read.mockRejectedValueOnce(
      createNimiError({ message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
    );
    await session.recheck();

    expect(trace.filter((e) => e.event === 'nimi:revoked')).toHaveLength(1);
    const scopeChanges = trace.filter((e) => e.event === 'nimi:scope-change');
    expect(scopeChanges).toHaveLength(1);
    expect(scopeChanges[0]!.detail).toEqual({
      scope: null,
      viewKey: null,
      retained: false,
      reason: 'revoked',
    });
    expect(shell.scope).toBeNull();
  });

  it('still emits nimi:disconnected when nimi:scope-change synchronously calls suspendRuntime() or disconnectRuntime() on non-retained close', async () => {
    vi.useFakeTimers();

    // (a) Cookie Web transient disconnect -> listener calls suspendRuntime()
    const webFixture = makeRemoteFixture();
    const webSession = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    const { shell: webShell } = mountShell(webSession, { accessMode: 'guest-preview' });
    await webSession.start();
    const retainedViewKey = webShell.snapshot.view!.viewKey;

    const webDisconnected: Array<{ manual: boolean; retained: boolean }> = [];
    webShell.addEventListener('nimi:scope-change', (event) => {
      if (event.detail.reason === 'transient-disconnect') {
        webShell.session?.suspendRuntime();
      }
    });
    webShell.addEventListener('nimi:disconnected', (event) => {
      webDisconnected.push(event.detail);
    });

    webFixture.emitStage('closed');
    await vi.advanceTimersByTimeAsync(35_000);

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(webDisconnected).toEqual([{ manual: false, retained: true }]);
    expect(webShell.snapshot.runtime.status).toBe('disconnected');
    expect(webShell.snapshot.view).toEqual({ viewKey: retainedViewKey, scope: null });

    webShell.remove();
    document.head.replaceChildren();
    document.body.replaceChildren();

    // (b) Non-cookie Managed Web non-retained disconnect -> listener calls disconnectRuntime()
    const managedFixture = makeRemoteFixture();
    completeMock.mockResolvedValueOnce(managedFixture.verified as never);
    sessionStorage.setItem(`nimi.remote-app.${BASE_CONFIG.clientId}.login`, JSON.stringify({ state: 'st-repro2' }));
    const managedSession = track(createWebNimiAppSession({ ...BASE_CONFIG }));
    const { shell: managedShell } = mountShell(managedSession, { accessMode: 'guest-preview' });
    await managedSession.start();
    await managedSession.acceptCallback(`${BASE_CONFIG.redirectUri}?code=ok&state=st-repro2`);
    expect(managedShell.scope).not.toBeNull();

    const managedDisconnected: Array<{ manual: boolean; retained: boolean }> = [];
    managedShell.addEventListener('nimi:scope-change', (event) => {
      if (event.detail.reason === 'session-changed') {
        managedShell.session?.disconnectRuntime();
      }
    });
    managedShell.addEventListener('nimi:disconnected', (event) => {
      managedDisconnected.push(event.detail);
    });

    managedFixture.emitStage('closed');

    expect(managedDisconnected).toEqual([{ manual: true, retained: false }]);
    expect(managedShell.snapshot.runtime.status).toBe('disconnected');
    if (managedShell.snapshot.runtime.status === 'disconnected') {
      expect(managedShell.snapshot.runtime.reason).toBe('manual-disconnect');
    }
  });

  it('guards suspendRuntime() and clearRuntime() when scope.signal abort listener re-entrantly calls disconnectRuntime() or signOut()', async () => {
    // REPRO 3: suspendRuntime() with scope.signal abort -> disconnectRuntime() must NOT throw TypeError
    const fixtureA = makeRemoteFixture();
    const sessionA = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await sessionA.start();
    const scopeA = sessionA.getSnapshot().view!.scope!;
    scopeA.signal.addEventListener('abort', () => {
      sessionA.disconnectRuntime();
    }, { once: true });

    expect(() => sessionA.suspendRuntime()).not.toThrow();
    const snapA = sessionA.getSnapshot();
    expect(snapA.runtime.status).toBe('disconnected');
    if (snapA.runtime.status === 'disconnected') {
      expect(snapA.runtime.reason).toBe('manual-disconnect');
    }
    expect(snapA.view).toBeNull();
    expect(fixtureA.close).toHaveBeenCalledTimes(1);

    // REPRO 5: non-revocation disconnectRuntime() with scope.signal abort -> signOut() preserves reason: 'signed-out'
    makeRemoteFixture({ accountId: 'bob' });
    const sessionB = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await sessionB.start();
    const scopeB = sessionB.getSnapshot().view!.scope!;
    let signOutPromise: Promise<void> | undefined;
    scopeB.signal.addEventListener('abort', () => {
      if (sessionB.account.kind === 'app-session') {
        signOutPromise = sessionB.account.signOut();
      }
    }, { once: true });

    sessionB.disconnectRuntime();
    await signOutPromise;
    const snapB = sessionB.getSnapshot();
    expect(snapB.identity.status).toBe('signed-out');
    expect(snapB.runtime.status).toBe('disconnected');
    if (snapB.runtime.status === 'disconnected') {
      expect(snapB.runtime.reason).toBe('signed-out');
    }
    expect(snapB.view).toBeNull();

    // REPRO 6: revocation (RUNTIME_CLIENT_SOURCE_PAUSED & RUNTIME_CLIENT_SOURCE_CHANGED) with scope.signal abort -> disconnectRuntime()
    // MUST stay fail-closed: revoked=true, issue.reasonCode preserved, nimi:revoked fired, requireRuntime='revoked', Light DOM inert!
    for (const [accountId, trigger] of [
      [
        'dave',
        (fx: ReturnType<typeof makeRemoteFixture>) => {
          fx.read.mockRejectedValueOnce(
            createNimiError({ message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', source: 'realm' }),
          );
          return 'RUNTIME_CLIENT_SOURCE_PAUSED';
        },
      ],
      [
        'erin',
        (fx: ReturnType<typeof makeRemoteFixture>) => {
          fx.read.mockResolvedValueOnce({
            ...fx.context,
            source: { ...fx.context.source, sourceRevision: 2 },
          } as never);
          return 'RUNTIME_CLIENT_SOURCE_CHANGED';
        },
      ],
    ] as const) {
      document.head.replaceChildren();
      document.body.replaceChildren();
      const fx = makeRemoteFixture({ accountId });
      const sess = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
      const { shell, main } = mountShell(sess, { accessMode: 'guest-preview' });
      await sess.start();
      expect(main.hasAttribute('inert')).toBe(false);

      const revokedEvents: unknown[] = [];
      shell.addEventListener('nimi:revoked', (e) => revokedEvents.push(e.detail));
      shell.scope!.signal.addEventListener('abort', () => {
        shell.session?.disconnectRuntime();
      }, { once: true });

      const expectedCode = trigger(fx);
      await sess.recheck();

      expect(sess.getSnapshot().revoked).toBe(true);
      expect(sess.getSnapshot().issue?.reasonCode).toBe(expectedCode);
      expect(sess.getSnapshot().view).toBeNull();
      expect(shell.scope).toBeNull();
      expect(revokedEvents).toHaveLength(1);
      expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'revoked' });
      expect(main.hasAttribute('inert')).toBe(true);
      shell.remove();
    }

    // Adjacent safeguard: signOut() with scope.signal abort -> disconnectRuntime() MUST still transition identity to signed-out
    makeRemoteFixture({ accountId: 'carol' });
    const sessionC = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await sessionC.start();
    const scopeC = sessionC.getSnapshot().view!.scope!;
    scopeC.signal.addEventListener('abort', () => {
      sessionC.disconnectRuntime();
    }, { once: true });
    if (sessionC.account.kind === 'app-session') {
      await sessionC.account.signOut();
    }
    expect(sessionC.getSnapshot().identity.status).toBe('signed-out');
  });

  it('executes a synchronous re-entrant connectRuntime() invoked during failed/closed recovery publish', async () => {
    vi.useFakeTimers();
    const fixture = makeRemoteFixture();
    const session = track(createWebNimiAppSession({ ...BASE_CONFIG, credentialMode: 'same-origin-cookie' }));
    await session.start();
    expect(connectMock).toHaveBeenCalledTimes(1);

    // Next recovery attempt rejects transiently; subsequent immediate re-entrant attempt succeeds
    connectMock
      .mockRejectedValueOnce(
        createNimiError({ message: 'Transient', reasonCode: 'DIRECT_CONNECTION_UNAVAILABLE', source: 'sdk' }),
      )
      .mockImplementationOnce(async () => fixture.makeConnection() as never);

    let reentrantAttempted = false;
    const unsubscribe = session.subscribe(() => {
      const snap = session.getSnapshot();
      // During the failed recovery attempt (after 1st timer fired -> connectMock called 2 times), trigger immediate reconnect
      if (!reentrantAttempted && connectMock.mock.calls.length === 2 && snap.runtime.status === 'recovering') {
        reentrantAttempted = true;
        void session.connectRuntime();
      }
    });

    // Drop peer -> schedules 1s timer -> fires 2nd connectMock (rejects transiently) -> listener immediately calls connectRuntime() (3rd connectMock!)
    fixture.emitStage('closed');
    await vi.advanceTimersByTimeAsync(1_000);
    unsubscribe();

    expect(reentrantAttempted).toBe(true);
    expect(connectMock).toHaveBeenCalledTimes(3);
    expect(session.getSnapshot().runtime.status).toBe('connected');
    expect(session.getSnapshot().view?.scope).not.toBeNull();
  });
});

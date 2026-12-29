import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDesktopNimiAppSession,
  createNimiLocalAppStandardShellSurface,
  createNimiAppSession,
  hasElectronRuntime,
  NIMI_PRELOAD_BRIDGE_KEY,
  openDesktopIntent,
  type NimiShellPreloadBridgeHandle,
  type NimiRemoteAppPlatform,
} from '../src/runtime.js';

describe('zero-Kit desktop session, Electron renderer bridge, core app-session, and compiled preload script', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__;
    delete (globalThis as Record<string, unknown>).__NIMI_ELECTRON_TEST__;
    vi.restoreAllMocks();
  });

  it('rejects invalid timeouts before IPC and checks the rerank result against the actual input count', async () => {
    const invoke=vi.fn(async () => ({ output:{ type:'text-rerank',results:[{index:0,relevanceScore:0.9}] },traceId:'trace' }));
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__={invoke};
    const surface=createNimiLocalAppStandardShellSurface();
    const spec={type:'text-rerank' as const,query:'find',imageArtifactIds:['art-a','art-b']};
    for(const timeoutMs of [NaN, Infinity, 0, 1.5]) expect(()=>surface.ai.scenario.execute(spec,{timeoutMs})).toThrow(/timeoutMs/);
    expect(invoke).not.toHaveBeenCalled();
    await expect(surface.ai.scenario.execute(spec)).rejects.toThrow();
  });

  it.each(['tool-call', 'reasoning-continuity'] as const)('accounts for %s bytes across stream events', async kind => {
    let emit!: (event: { payload: unknown }) => void;
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__ = {
      invoke: async (_command: string, { payload }: { payload: { action?: string } }) => payload.action === 'cancel'
        ? { subscriptionId: 'sub', closed: true } : { subscriptionId: 'sub', eventName: 'tokens' },
      listen: (_name: string, listener: typeof emit) => { emit=listener; return () => {}; },
    };
    const stream = await createNimiLocalAppStandardShellSurface().ai.text.streamTurn({ messages: [{role:'user',text:'hello'}] });
    const it = stream.events[Symbol.asyncIterator]();
    const payload = kind === 'tool-call' ? { toolCall:{id:'call',name:'search',arguments:{text:'x'.repeat(4096)}} } :
      {carrier:{kind:'test.encrypted',version:1,payload:Array(4096).fill(1)}};
    let accepted = 0;
    for (let n=0;n<66;n++) {
      emit({ payload:{subscriptionId:'sub',eventType:'next',event:{
        type:kind, sequence:String(n+1),traceId:'trace',itemIndex:n,...payload,
      }} });
      try { await it.next(); accepted++; }
      catch (err) { expect(String(err)).toContain('too large'); break; }
    }
    expect(accepted).toBeGreaterThan(0);
    expect(accepted).toBeLessThan(66);
    await stream.cancel();
  });

  it('checks cancellation after listener registration, including a change during IPC submission', async () => {
    const ctl = new AbortController();
    const invoke = vi.fn(async (_cmd: string, args: {payload: {action?:string}}) => {
      if (args.payload.action==='cancel') return {};
      ctl.abort();
      return {output:{type:'text-rerank',results:[{index:0,relevanceScore:1}]},traceId:'trace'};
    });
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__={invoke};
    const surface=createNimiLocalAppStandardShellSurface();
    await expect(surface.ai.scenario.execute({type:'text-rerank',query:'find',imageArtifactIds:['art']},{signal:ctl.signal})).rejects.toMatchObject({name:'AbortError'});
  });

  it('validates Realm world lists and their records at the bridge', async () => {
    const invoke=vi.fn().mockResolvedValue({unexpected:true});
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__={invoke};
    const surface=createNimiLocalAppStandardShellSurface();
    await expect(surface.realm.worldCore.list()).rejects.toThrow(/array/);
    expect(() => surface.realm.worldCore.list({take:-1})).toThrow(/take/);
    const owned = { id: 'world-a', canEdit: true, core: { title: 'Test' } };
    invoke.mockResolvedValue([{ ...owned, accessToken: 'private-field' }]);
    await expect(surface.realm.worldCore.list()).rejects.toThrow(/frame/);
    for (const invalid of [{ id: owned.id, core: owned.core }, { ...owned, canEdit: 'true' }]) {
      invoke.mockResolvedValue([invalid]);
      await expect(surface.realm.worldCore.list()).rejects.toThrow(/edit access/);
    }
    invoke.mockResolvedValue([owned]);
    const page = { q: '海 & 风', afterId: '界+A/%', take: 20, visibility: 'private' } as const;
    await expect(surface.realm.worldCore.list(page)).resolves.toEqual([owned]);
    expect(invoke).toHaveBeenLastCalledWith('nimi.shell.localApp.realmWorldCoreList', { payload: page });
    const oasis = { id: 'OASIS', visibility: 'public', canEdit: false };
    invoke.mockResolvedValue([oasis]);
    await expect(surface.realm.worldCore.list()).resolves.toEqual([oasis]);
    invoke.mockResolvedValue([null]);
    await expect(surface.realm.worldCore.list()).rejects.toThrow(/record/);
  });

  it('rejects invalid shared options and scenario controls before IPC and checks individual Realm replies', async () => {
    const invoke = vi.fn();
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__ = { invoke };
    const surface = createNimiLocalAppStandardShellSurface();
    expect(() => surface.agentConfigure.sharedAIConfig.listOptions({ kind: 'cloud-targets', capabilityContract: 'text.generate', connectorRef: '' })).toThrow();
    const spec = { type: 'text-rerank' as const, query: 'find', imageArtifactIds: ['art'] };
    expect(() => surface.ai.scenario.execute(spec, { caller: 'outside' } as never)).toThrow(/input fields/);
    expect(invoke).not.toHaveBeenCalled();
    invoke.mockResolvedValue({ kind: 'local-loadouts', items: [{ baseUrl: 'https://example.invalid' }] });
    await expect(surface.agentConfigure.sharedAIConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'text.generate' }))
      .rejects.toThrow(/forbidden/);
    invoke.mockResolvedValue({ canCreateWorld: 'true' });
    await expect(surface.realm.worldCore.getCreationEligibility()).rejects.toThrow();
    invoke.mockResolvedValue({ id: 'world', canEdit: false, unexpected: true });
    await expect(surface.realm.worldCore.get('world')).rejects.toThrow(/frame/);
    invoke.mockResolvedValue({ personaCharacterId: 'other', deleted: true });
    await expect(surface.realm.personaCharacter.delete('mine')).rejects.toThrow();
  });

  it('round-trips application-owned chat identifiers inside a storage document', async () => {
    const value = { threads: [{ sessionId: 'chat-1', title: 'Field notes' }] };
    const document = { value, sizeBytes: new TextEncoder().encode(JSON.stringify(value)).length };
    const invoke = vi.fn().mockResolvedValue(document);
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__ = { invoke };
    const { storage } = createNimiLocalAppStandardShellSurface();

    await expect(storage.writeJson('chats/notes.json', value)).resolves.toEqual(document);
    await expect(storage.readJson('chats/notes.json')).resolves.toEqual(document);
    invoke.mockResolvedValue({ ...document, unexpected: 'outside the document' });
    await expect(storage.readJson('chats/notes.json')).rejects.toThrow();
  });

  it('connects createDesktopNimiAppSession via window.__NIMI_ELECTRON_RUNTIME__ using createNimiLocalAppClient', async () => {
    const invoked: Array<{ command: string; payload: unknown }> = [];
    (globalThis as Record<string, unknown>).__NIMI_ELECTRON_RUNTIME__ = {
      invoke: async (command: string, payload: unknown) => {
        invoked.push({ command, payload });
        if (command === 'nimi.shell.localApp.sessionStatus') {
          return {
            state: 'ready',
            reasonCode: 'action-executed',
            retryable: false,
            features: { modelSettings: true, localAgents: false, agentManagement: false },
            currentUser: {
              state: 'ready',
              value: {
                handle: 'alice',
                displayName: 'Alice Desktop',
                avatarUrl: null,
              },
              reasonCode: 'action-executed',
              retryable: false,
            },
          };
        }
        if (command === 'nimi.shell.desktopOpen.openIntent') {
          return {
            status: 'accepted',
            confirmation: 'desktop-accepted',
            bridgeId: 'desktop-open-bridge-0001',
            requestId: 'desktop-open-req-0001',
            appliedTarget: 'open-settings',
          };
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    };

    expect(hasElectronRuntime()).toBe(true);
    const session = createDesktopNimiAppSession();
    await session.start();

    const snap = session.getSnapshot();
    expect(snap.identity.status).toBe('signed-in');
    if (snap.identity.status === 'signed-in') {
      expect(snap.identity.user?.displayName).toBe('Alice Desktop');
    }
    expect(snap.runtime.status).toBe('connected');
    expect(invoked.some((entry) => entry.command === 'nimi.shell.localApp.sessionStatus')).toBe(true);

    const openResult = await openDesktopIntent({
      intent: { kind: 'open-settings', section: 'profile' },
    });
    expect(openResult.status).toBe('accepted');

    session.dispose();
  });

  it('restores a selected slot only after its Web login succeeds and never persists a session-local partner handle', async () => {
    const restore = vi.fn();
    const platform: NimiRemoteAppPlatform = {
      kind: 'remote', sourceKind: 'web',
      config: {
        appId: 'app.demo', clientId: 'client-center', realmEnvironmentId: 'local',
        realmBaseUrl: 'https://app.nimi.app', officialWebBaseUrl: 'https://nimi.ai',
        redirectUri: 'https://app.nimi.app/', credentialMode: 'same-origin-cookie', autoConnect: false,
      },
      storage: window.sessionStorage,
      callbackUrl: () => 'https://app.nimi.app/',
      navigate: vi.fn(), clearCallback: vi.fn(),
      center: { current: () => ({ section: 'models', slotId: 'director' }), restore },
      web: {
        restore: async () => null, exclusive: async work => work(), rememberAttempt: vi.fn(),
        isCurrentAttempt: () => true, forgetAttempt: vi.fn(), isRevocationPending: () => false,
        confirmRevocation: vi.fn(), returnPath: () => '/', notify: vi.fn(), subscribe: () => () => {},
      },
      prepare: async () => ({ authorizationUrl: 'https://nimi.ai/', transaction: { state: 'attempt' } }) as never,
      complete: async () => ({
        active: true, identity: { contextId: 'ctx', accountId: 'owner', expiresAt: new Date(Date.now() + 60_000).toISOString() },
        initialContext: { source: { role: 'app', kind: 'web', sourceRevision: 1 } },
        signal: new AbortController().signal, detach: vi.fn(),
      }) as never,
      connect: vi.fn() as never,
    };
    const begin = async () => {
      const before = createNimiAppSession(platform);
      if (before.account.kind !== 'app-session') throw new Error('Expected a Web session.');
      await before.account.signIn();
      before.dispose();
    };
    await begin();
    const after = createNimiAppSession(platform);
    expect(await after.acceptCallback('https://app.nimi.app/?code=test&state=stale')).toBe(false);
    expect(restore).not.toHaveBeenCalled();
    await after.acceptCallback('https://app.nimi.app/?code=test&state=attempt');
    expect(restore).toHaveBeenCalledExactlyOnceWith({ section: 'models', slotId: 'director' });
    after.dispose();

    platform.center = { current: () => ({ section: 'agents', agentHandle: 'old-handle' as never }), restore };
    await begin();
    const login = 'nimi.remote-app.client-center.login';
    expect(JSON.parse(sessionStorage.getItem(login)!).center).toEqual({ section: 'agents' });
    sessionStorage.removeItem(login);
  });

  it('propagates awaiting-pc-approval stage and retains webView across transient disconnect without auto-reconnecting after manual disconnect', async () => {
    let triggerStage: ((stage: string) => void) | undefined;
    let resolveConnect: ((conn: unknown) => void) | undefined;
    let disconnectedFlag = false;
    const closeSpy = vi.fn();

    const session = createNimiAppSession({
      kind: 'remote',
      sourceKind: 'web',
      config: {
        appId: 'app.demo.web',
        clientId: 'client-1',
        realmBaseUrl: 'https://app.nimi.app',
        officialWebBaseUrl: 'https://nimi.ai',
        realmEnvironmentId: 'prod',
        redirectUri: 'https://app.nimi.app/',
        credentialMode: 'same-origin-cookie',
      },
      storage: window.sessionStorage,
      callbackUrl: () => 'https://app.nimi.app/',
      navigate: () => {},
      clearCallback: () => {},
      web: {
        restore: async () => ({
          identity: {
            realmEnvironmentId: 'prod',
            accountId: 'acc-1',
            displayName: 'Alice',
            appId: 'app.demo.web',
            clientId: 'client-1',
            contextId: 'ctx-1',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          },
          initialContext: {
            contextId: 'ctx-1',
            accountId: 'acc-1',
            displayName: 'Alice',
            appId: 'app.demo.web',
            clientId: 'client-1',
            realmEnvironmentId: 'prod',
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            source: {
              kind: 'web',
              role: 'app',
              appId: 'app.demo.web',
              clientId: 'client-1',
              origin: 'https://app.nimi.app',
              redirectUri: 'https://app.nimi.app/',
              sourceRevision: 1,
            },
            primary: {
              bindingId: 'bind-1',
              displayName: 'Studio PC',
              presence: 'online',
            },
            stunUrls: ['stun:stun.l.google.com:19302'],
          } as never,
          closed: false,
          active: true,
          signal: new AbortController().signal,
          read: async () => ({}) as never,
          createConnection: async () => ({}) as never,
          readConnection: async () => ({}) as never,
          detach: () => {},
          end: async () => {},
        }),
        exclusive: async (work) => work(),
        rememberAttempt: () => {},
        isCurrentAttempt: () => true,
        forgetAttempt: () => {},
        isRevocationPending: () => false,
        confirmRevocation: () => {},
        returnPath: () => '/',
        notify: () => {},
        subscribe: () => () => {},
        isDisconnected: () => disconnectedFlag,
        setDisconnected: (_id, value) => {
          disconnectedFlag = value;
        },
      },
      prepare: vi.fn() as never,
      complete: vi.fn() as never,
      connect: vi.fn((_verified, opts) => {
        triggerStage = opts?.onState as ((stage: string) => void) | undefined;
        return new Promise((resolve) => {
          resolveConnect = resolve;
        }) as never;
      }),
    });

    const startPromise = session.start();
    await new Promise((r) => setTimeout(r, 10));

    triggerStage?.('awaiting-pc-approval');
    expect(session.getSnapshot().runtime).toMatchObject({
      status: 'connecting',
      stage: 'awaiting-pc-approval',
      displayName: 'Studio PC',
    });

    resolveConnect?.({
      role: 'app',
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      closed: false,
      sourceRevision: 1,
      primary: { bindingId: 'bind-1', displayName: 'Studio PC' },
      close: closeSpy,
    });
    await startPromise;

    const connectedSnap = session.getSnapshot();
    expect(connectedSnap.runtime.status).toBe('connected');
    expect(connectedSnap.webView).not.toBeNull();
    const initialSignal = connectedSnap.runtime.status === 'connected' ? connectedSnap.runtime.scope.signal : null;
    expect(initialSignal?.aborted).toBe(false);

    // Transient peer drop -> old AbortSignal aborts, webView retained, status enters recovering
    triggerStage?.('closed');
    expect(initialSignal?.aborted).toBe(true);
    expect(session.getSnapshot().runtime.status).toBe('recovering');
    expect(session.getSnapshot().webView).not.toBeNull();
    expect(session.getSnapshot().webView?.scope).toBeNull();

    // Manual disconnect -> clears webView, sets disconnected flag, never auto-reconnects
    session.disconnectRuntime();
    expect(session.getSnapshot().runtime.status).toBe('disconnected');
    expect(session.getSnapshot().webView).toBeNull();
    expect(disconnectedFlag).toBe(true);

    session.dispose();
  });

  it('executes compiled dist/browser/shell-preload.js against #nimi-shell-bootstrap and intercepts declared routes', async () => {
    const preloadPath = path.resolve(import.meta.dirname, '../dist/browser/shell-preload.js');
    const code = fs.readFileSync(preloadPath, 'utf8');

    const bootstrapEl = {
      textContent: JSON.stringify({
        remoteAccess: {
          mode: 'pc-app-tunnel',
          routes: [{ path: '/api/workspaces', methods: ['GET'], kind: 'http' }],
        },
      }),
    };
    const nativeFetch = vi.fn(async () => new Response('from-native', { status: 200 }));
    const sandboxWindow: Record<string, unknown> = {
      location: { href: 'https://demo.nimi.app/', origin: 'https://demo.nimi.app' },
      document: {
        getElementById: (id: string) => (id === 'nimi-shell-bootstrap' ? bootstrapEl : null),
      },
      fetch: nativeFetch,
      URL,
      Request,
      Response,
      EventTarget,
      Event,
      MessageEvent,
      AbortController,
      DOMException,
      TextDecoder,
      Uint8Array,
      ArrayBuffer,
      Blob,
    };
    sandboxWindow.window = sandboxWindow;
    sandboxWindow.globalThis = sandboxWindow;

    vm.runInNewContext(code, sandboxWindow);

    const bridge = sandboxWindow[NIMI_PRELOAD_BRIDGE_KEY] as NimiShellPreloadBridgeHandle;
    expect(bridge?.installed).toBe(true);
    expect(bridge.routes).toEqual([{ path: '/api/workspaces', methods: ['GET'], kind: 'http' }]);

    const fetchFn = sandboxWindow.fetch as typeof fetch;
    // Unmatched goes to native
    const unmatched = await fetchFn('/assets/logo.png');
    expect(await unmatched.text()).toBe('from-native');

    // Matched queues until DC2 attaches
    const dc2Fetch = vi.fn(async () => new Response('from-dc2', { status: 200 }));
    const pending = fetchFn('/api/workspaces');
    bridge.attachTransport({ fetch: dc2Fetch });
    const matched = await pending;
    expect(await matched.text()).toBe('from-dc2');
    bridge.uninstall();
  });
});

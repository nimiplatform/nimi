import type { NimiAppRuntimeClient, NimiLocalAppClient } from '@nimiplatform/sdk/app';
// @vitest-environment node
import { expect, expectTypeOf, it, vi } from 'vitest';
import { createNimiAppSession, type NimiAppAccountBinding, type NimiRemoteAppPlatform, type NimiAppSession, type NimiAppSessionSnapshot, type WebAppRevisit } from '../src/app-session.js';
import { prepareRuntimeClientLogin, completeRuntimeClientLogin, restoreRuntimeClientSession } from '@nimiplatform/sdk/realm/runtime-client';

// Real SDK protocol and Kit composition; network/peer fixtures are not product acceptance.
function fixture(binding?: NimiAppAccountBinding, autoConnect = true) {
  let saved: string | null = null, callback = 'https://site.example/', invalid = false, outage = false, sourceRole = 'app';
  const navigation: string[] = []; let closes = 0, connects = 0;
  const token = { realmEnvironmentId: 'unit', appId: 'unit.app', clientId: 'unit.web', contextId: 'ctx', accountId: 'A', displayName: 'Alice',
    contextToken: 't'.repeat(43), expiresAt: new Date(Date.now() + 10000).toISOString() };
  const platform: NimiRemoteAppPlatform = {
    kind: 'remote', sourceKind: 'web', config: { appId: token.appId, clientId: token.clientId, realmEnvironmentId: 'unit', realmBaseUrl: 'https://site.example',
      officialWebBaseUrl: 'https://nimi.example', redirectUri: callback, accountBinding: binding, autoConnect,
      fetch: async input => {
        if (String(input).endsWith('/token')) return Response.json(token);
        if (outage) return Response.json({ reasonCode: 'REALM_UNAVAILABLE' }, { status: 503 });
        if (invalid) return Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 });
        return Response.json(String(input).endsWith('/end') ? { ended: true } : { ...token, stunUrls: [], source: { kind: 'web', role: sourceRole, appId: token.appId, clientId: token.clientId, displayName: 'Test App', origin: 'https://site.example', redirectUri: 'https://site.example/', sourceRevision: 1, appAccess: ['runtime.consume'], capabilityContractRefs: ['text.generate'] }, primary: null });
      } },
    storage: { getItem: () => saved, setItem: (_, value) => { saved = value; }, removeItem: () => { saved = null; } },
    callbackUrl: () => callback, clearCallback() {}, navigate: url => { navigation.push(url); },
    prepare: prepareRuntimeClientLogin, complete: completeRuntimeClientLogin,
    connect: async (_identity, options) => {
      connects++; let closed = false;
      return { role: 'app', primary: { displayName: 'PC' }, get closed() { return closed; }, close() { if (!closed) { closed = true; closes++; options?.onState?.('closed'); } } } as never;
    },
  };
  const create = () => createNimiAppSession(platform);
  async function login() {
    const initial = create(); if (initial.account.kind !== 'app-session') throw new Error('wrong mode');
    await initial.account.signIn(); const tx = JSON.parse(saved!); initial.dispose();
    callback = `https://site.example/?code=${'c'.repeat(43)}&state=${tx.state}`;
    const result = create(); await result.start(); return result;
  }
  return { platform, create, login, token, navigation, stats: () => ({ closes, connects }), invalidate: () => { invalid = true; }, failNetwork: () => { outage = true; }, useManager: () => { sourceRole = 'official_manager'; } };
}
it('keeps identity without a primary Runtime, and only emits verified identity to the captured website user', async () => {
  let notify = () => {}; let user = 'website-A'; const verified: unknown[] = [];
  const f = fixture({ current: () => user ? { contextKey: user } : null, subscribe: listener => { notify = listener; return () => {}; },
    onVerifiedIdentity: (identity, context) => { verified.push([identity.accountId, context]); } }, false);
  const session = await f.login();
  expect(session.getSnapshot().identity.status).toBe('signed-in');
  expect(session.getSnapshot().runtime.status).toBe('disconnected');
  expect(verified).toEqual([['A', 'website-A']]);
  const identity = session.getSnapshot().identity;
  user = 'website-B'; notify();
  expect(session.getSnapshot().identity.status).toBe('signed-out');
  expect(identity.status === 'signed-in' && identity.signal.aborted).toBe(true);
  session.dispose();
});
it('a delayed first association cannot publish into a changed website context', async () => {
  let user = 'website-A', notify = () => {}; const accepted = Promise.withResolvers<void>(); let entered = false;
  const f = fixture({ current: () => ({ contextKey: user }), subscribe: callback => { notify = callback; return () => {}; },
    onVerifiedIdentity: async () => { entered = true; await accepted.promise; } });
  const pending = f.login();
  while (!entered) await new Promise(resolve => setImmediate(resolve));
  user = 'website-B'; notify(); accepted.resolve();
  const session = await pending;
  expect(session.getSnapshot().identity.status).toBe('signed-out'); expect(f.stats().connects).toBe(0); session.dispose();
});
it('consumes a callback once and closes old connection scopes before reconnect', async () => {
  const f = fixture(), session = await f.login(); await session.start();
  const old = session.getSnapshot().runtime;
  session.disconnectRuntime();
  expect(old.status === 'connected' && old.scope.signal.aborted).toBe(true);
  expect(session.getSnapshot().identity.status).toBe('signed-in');
  await session.connectRuntime(); expect(f.stats().connects).toBe(2);
  expect(session.getSnapshot().runtime).not.toBe(old); session.dispose();
});
it('does not mount a late connection after explicit disconnect', async () => {
  const f = fixture(undefined, false), session = await f.login();
  let close = 0; const delayed = Promise.withResolvers<Awaited<ReturnType<NimiRemoteAppPlatform['connect']>>>();
  f.platform.connect = () => delayed.promise;
  const pending = session.connectRuntime(); session.disconnectRuntime();
  delayed.resolve({ role: 'app', closed: false, close: () => { close++; } } as never); await pending;
  expect(session.getSnapshot().runtime.status).toBe('disconnected'); expect(close).toBe(1); session.dispose();
});
it('terminates an identity-only session at its known expiry without polling', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture(undefined, false), session = await f.login(); const identity = session.getSnapshot().identity;
    await vi.advanceTimersByTimeAsync(10001);
    expect(session.getSnapshot().identity.status).toBe('signed-out');
    expect(identity.status === 'signed-in' && identity.signal.aborted).toBe(true); session.dispose();
  } finally { vi.useRealTimers(); }
});
it('Realm invalidation clears identity but an outage preserves a still-valid session', async () => {
  for (const invalid of [true, false]) {
    const f = fixture(), session = await f.login();
    if (invalid) f.invalidate(); else f.failNetwork();
    await session.recheck();
    expect(session.getSnapshot().identity.status).toBe(invalid ? 'signed-out' : 'signed-in');
    session.dispose();
  }
});
it('a cleaned context permits new login, while uncertain revocation is explicitly pending', async () => {
  for (const invalid of [true, false]) {
    const f = fixture(), session = await f.login(); if (invalid) f.invalidate(); else f.failNetwork();
    if (session.account.kind !== 'app-session') throw new Error('wrong mode');
    await session.account.signIn();
    expect(f.navigation.length).toBe(invalid ? 2 : 1); expect(session.getSnapshot().pendingRevocation).toBe(!invalid); session.dispose();
  }
});
it('Desktop uses existing display and never gains an App-scoped logout or account credential', async () => {
  let status = 'session-bound', opened = 0;
  const session = createNimiAppSession({ kind: 'desktop', client: {
    auth: { status: async () => ({ sessionBound: status === 'session-bound', state: status }) },
    currentUser: { get: async () => { throw { reasonCode: 'SDK_LOCAL_APP_CURRENT_USER_UNAVAILABLE' }; } },
  } as never, openAccountOwner: async () => { opened++; } });
  await session.start(); expect(session.getSnapshot().identity).toMatchObject({ status: 'signed-in', user: null });
  expect(session.getSnapshot().runtime.status).toBe('connected'); expect(session.account.kind).toBe('home-managed');
  if (session.account.kind === 'home-managed') await session.account.openAccountOwner(); expect(opened).toBe(1);
  status = 'unavailable'; await session.recheck(); expect(session.getSnapshot().identity.status).toBe('unavailable'); session.dispose();
});

it('a slow older Desktop check cannot replace a newer unavailable posture', async () => {
  const delayed = Promise.withResolvers<unknown>(); let reads = 0;
  const session = createNimiAppSession({ kind: 'desktop', client: {
    auth: { status: () => ++reads === 1 ? delayed.promise : Promise.resolve({ sessionBound: false, state: 'unavailable' }) },
    currentUser: { get: async () => ({ displayName: 'Old user' }) },
  } as never, openAccountOwner: async () => {} });
  const first = session.start(); await session.recheck();
  delayed.resolve({ sessionBound: true, state: 'session-bound' }); await first;
  expect(session.getSnapshot().identity.status).toBe('unavailable'); session.dispose();
});

it('keeps the owner recovery hint for denied status and thrown failures', async () => {
  for (const thrown of [false, true]) {
    const failure = { reasonCode: 'runtime-permission-denied', actionHint: 'review_app_access_in_home' };
    const session = createNimiAppSession({ kind: 'desktop', client: {
      auth: { status: async () => {
        if (thrown) throw Object.assign(new Error('Access denied'), failure);
        return { state: 'unavailable', sessionBound: false, ...failure };
      } },
    } as never, openAccountOwner: async () => {} });
    await session.start();
    expect(session.getSnapshot().issue).toMatchObject(failure);
    expect(session.getSnapshot().runtime.status).toBe('unavailable');
    session.dispose();
  }
});

it('ordinary entry refuses manager qualification before publishing identity or first association', async () => {
  let associated = false;
  const f = fixture({ current: () => ({ contextKey: 'site-A' }), subscribe: () => () => {}, onVerifiedIdentity: () => { associated = true; } });
  f.useManager(); const session = await f.login();
  expect(session.getSnapshot().identity.status).toBe('signed-out');
  expect(session.getSnapshot().issue?.reasonCode).toBe('KIT_REMOTE_APP_SOURCE_REQUIRED');
  session.dispose();
  expect(associated).toBe(false); expect(f.stats().connects).toBe(0);
});

it('initial page resume cannot cancel an in-flight callback; explicitly abandoning sign-in can', async () => {
  for (const abandon of [false, true]) {
    const f = fixture(undefined, false);
    const first = f.create(); if (first.account.kind !== 'app-session') throw new Error('wrong mode');
    await first.account.signIn();
    const transaction = JSON.parse(f.platform.storage.getItem('ignored')!); first.dispose();
    f.platform.callbackUrl = () => `https://site.example/?code=${'c'.repeat(43)}&state=${transaction.state}`;
    const release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
    const complete = f.platform.complete;
    f.platform.complete = async (...args) => { entered.resolve(); await release.promise; return complete(...args); };
    const session = f.create(), starting = session.start(); await entered.promise;
    await session.recheck();
    if (abandon) session.cancelSignIn();
    release.resolve(); await starting;
    expect(session.getSnapshot().identity.status).toBe(abandon ? 'signed-out' : 'signed-in');
    expect(session.getSnapshot().busy).toBe('none'); session.dispose();
  }
});

it('receives a warm native callback without a new controller and leaves unrelated callbacks unconsumed', async () => {
  const f = fixture(undefined, false), session = f.create(); await session.start();
  if (session.account.kind !== 'app-session') throw new Error('wrong mode');
  await session.account.signIn();
  const transaction = JSON.parse(f.platform.storage.getItem('unused')!);
  const matching = `https://site.example/?code=${'c'.repeat(43)}&state=${transaction.state}`;
  expect(await session.acceptCallback(`https://unrelated.example/?code=${'c'.repeat(43)}&state=${transaction.state}`)).toBe(false);
  expect(await session.acceptCallback(`https://site.example/?code=${'c'.repeat(43)}&state=${'x'.repeat(43)}`)).toBe(false);
  expect(f.platform.storage.getItem('unused')).not.toBeNull();
  const results = await Promise.all([session.acceptCallback(matching), session.acceptCallback(matching)]);
  expect(results.sort()).toEqual([false, true]);
  expect(session.getSnapshot().identity.status).toBe('signed-in'); session.dispose();
});
it('never emits an old identity after asynchronous platform source verification', async () => {
  let user = 'A', notify = () => {}; const gate = Promise.withResolvers<void>(); let entered = false;
  const verified = vi.fn();
  const f = fixture({ current: () => ({ contextKey: user }), subscribe: listener => { notify = listener; return () => {}; }, onVerifiedIdentity: verified });
  f.platform.verifySource = async () => { entered = true; await gate.promise; };
  const result = f.login(); while (!entered) await new Promise(resolve => setImmediate(resolve));
  user = 'B'; notify(); gate.resolve(); const session = await result;
  expect(verified).not.toHaveBeenCalled(); expect(session.getSnapshot().identity.status).toBe('signed-out'); session.dispose();
});
it('rejects a Web source in an Android platform adapter before mounting identity', async () => {
  const f = fixture(undefined, false); f.platform.sourceKind = 'android-app-link';
  const session = await f.login();
  expect(session.getSnapshot().identity.status).toBe('signed-out');
  expect(f.stats().connects).toBe(0); session.dispose();
});

it('ignores an old callback while a new native login preflight has not stored its transaction', async () => {
  const f = fixture(undefined, false), session = f.create(); await session.start();
  const ready = Promise.withResolvers<void>();
  f.platform.prepare = async (...args) => { await ready.promise; return prepareRuntimeClientLogin(...args); };
  if (session.account.kind !== 'app-session') throw new Error('wrong mode');
  const signingIn = session.account.signIn();
  expect(await session.acceptCallback(`https://site.example/?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`)).toBe(false);
  expect(session.getSnapshot().busy).toBe('sign-in');
  ready.resolve(); await signingIn;
  expect(f.navigation).toHaveLength(1); expect(f.platform.storage.getItem('unused')).not.toBeNull(); session.dispose();
});

it('retains the actual native client type and keeps the default session surface portable', async () => {
  const client = {
    auth: { status: async () => ({ sessionBound: true }) },
    currentUser: { get: async () => ({ displayName: 'Native owner', handle: 'native', avatarUrl: null }) },
  } as unknown as NimiLocalAppClient;
  const session = createNimiAppSession({ kind: 'desktop', client, openAccountOwner: async () => {} });
  await session.start();
  const snapshot = session.getSnapshot();
  if (snapshot.runtime.status !== 'connected') throw new Error('native fixture did not connect');
  expectTypeOf(snapshot.runtime.scope.client).toEqualTypeOf<NimiLocalAppClient>();
  expect(snapshot.runtime.scope.client).toBe(client);
  type CommonClient = Extract<NimiAppSessionSnapshot['runtime'], { status: 'connected' }>['scope']['client'];
  expectTypeOf<CommonClient>().toEqualTypeOf<NimiAppRuntimeClient>();
  expectTypeOf(session).toExtend<NimiAppSession>();
  session.dispose(); expect(snapshot.runtime.scope.signal.aborted).toBe(true);
});

it('keeps sign-in in progress when a website republishes the same account binding', async () => {
  let notify = () => {};
  const f = fixture({ current: () => ({ contextKey: 'site-A' }), subscribe: listener => { notify = listener; return () => {}; } });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const prepare = f.platform.prepare;
  f.platform.prepare = async (...args) => { entered.resolve(); await release.promise; return prepare(...args); };
  const session = f.create();
  if (session.account.kind !== 'app-session') throw new Error('wrong mode');
  const pending = session.account.signIn();
  await entered.promise;
  notify();
  release.resolve();
  await pending;
  expect(f.navigation).toHaveLength(1);
  expect(f.platform.storage.getItem('unused')).not.toBeNull();
  session.dispose();
});

function hostedFixture(binding?: NimiAppAccountBinding, launchHandoff = false) {
  const f = fixture(binding), storage = new Map<string, string>();
  let revisit: WebAppRevisit | null = null, disconnected = '';
  let currentAttempt = '', revoking = '', cookie = true, endUnavailable = false, revision = 1, bindingId = 'PC';
  let notice: (change: { kind: 'ended' | 'established'; contextId: string }) => void = () => {};
  let drop = () => {};
  const restored = vi.fn(restoreRuntimeClientSession), requests: string[] = [];
  const { contextToken: _token, ...identity } = f.token;
  identity.expiresAt = new Date(Date.now() + 120_000).toISOString();
  const buildContext = () => ({
    ...identity,
    stunUrls: [],
    primary: { bindingId, runtimeId: 'host', publicKey: 'key', validAfter: '', displayName: 'PC', presence: 'recently_online' },
    source: { kind: 'web', role: 'app', appId: identity.appId, clientId: identity.clientId, origin: 'https://site.example', redirectUri: 'https://site.example/',
      displayName: 'Test App', sourceRevision: revision, capabilityContractRefs: [], appAccess: [] },
  });
  f.platform.storage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); }, removeItem: key => { storage.delete(key); } };
  f.platform.config = { ...f.platform.config, credentialMode: 'same-origin-cookie', fetch: async input => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    if (path.endsWith('/token')) { cookie = true; return Response.json(buildContext()); }
    if (path.endsWith('/end')) {
      if (endUnavailable) return Response.json({ reasonCode: 'REALM_UNAVAILABLE' }, { status: 503 });
      cookie = false; return Response.json({ ended: true });
    }
    if (!cookie) return Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 });
    return Response.json(buildContext());
  } };
  const connect = vi.fn<NimiRemoteAppPlatform['connect']>(async (_verified, options) => {
    let closed = false;
    drop = () => { if (!closed) { closed = true; options?.onState?.('closed'); } };
    return { role: 'app', primary: { bindingId, displayName: 'PC' }, sourceRevision: revision, get closed() { return closed; }, close: drop } as never;
  });
  f.platform.connect = connect;
  f.platform.web = {
    restore: restored, exclusive: work => work(), returnPath: () => '/reading?tab=notes#draft',
    rememberAttempt: state => { currentAttempt = state; }, isCurrentAttempt: state => currentAttempt === state, forgetAttempt: () => { currentAttempt = ''; },
    isRevocationPending: id => revoking === id, confirmRevocation: id => { if (revoking === id) revoking = ''; },
    rememberRevisit: hint => { revisit = hint; }, takeRevisit: () => { const previous = revisit; revisit = null; return previous; },
    isOfficialLaunchHandoff: () => launchHandoff,
    isDisconnected: id => disconnected === id, setDisconnected: (id, value) => { if (value || id === disconnected) disconnected = value ? id : ''; },
    notify: event => { if (event.kind === 'ended') { revoking = event.contextId; if (revisit?.contextId === event.contextId) revisit = null; } },
    subscribe: listener => { notice = listener; return () => {}; },
  };
  return {
    ...f, restored, requests, connect, drop: () => drop(), cookie: () => cookie, closeTab: () => storage.clear(),
    expireCookie: () => { cookie = false; }, withRevision: () => revision++, withBinding: () => { bindingId = 'PC2'; },
    replaceContext: (contextId: string, displayName: string) => { identity.contextId = contextId; identity.displayName = displayName; },
    failEnd: (fail: boolean) => { endUnavailable = fail; }, attempt: () => currentAttempt,
    notice: (kind: 'ended' | 'established', id: string) => notice({ kind, contextId: id }),
  };
}

it('never redirects silently on cold unauthenticated page load; only explicit launch handoff or signIn uses prompt=none', async () => {
  const initialTime = Date.now();
  const cold = hostedFixture(undefined, false);
  const navigateCold = vi.fn(); cold.platform.navigate = navigateCold;
  const first = cold.create(); await first.start(); first.dispose();
  cold.expireCookie();
  const now = vi.spyOn(Date, 'now').mockReturnValue(initialTime + 121_000);
  try {
    const visited = cold.create(); await visited.start();
    expect(navigateCold).not.toHaveBeenCalled();
    expect(visited.getSnapshot().identity.status).toBe('signed-out');
    if (visited.account.kind !== 'app-session') throw new Error('wrong fixture');
    await visited.account.signIn();
    expect(navigateCold).toHaveBeenCalledTimes(1);
    const signInUrl = new URL(navigateCold.mock.calls[0]![0]);
    expect(signInUrl.searchParams.get('prompt')).toBe('none');
    expect(signInUrl.searchParams.get('expected_account_id')).toBe('A');
    expect(signInUrl.searchParams.get('source_revision')).toBe('1');
    visited.dispose();

    const launched = hostedFixture(undefined, true);
    const navigateLaunch = vi.fn(); launched.platform.navigate = navigateLaunch;
    const seed = launched.create(); await seed.start(); seed.dispose();
    launched.expireCookie();
    now.mockReturnValue(initialTime + 242_000);
    const handoff = launched.create(); await handoff.start();
    expect(navigateLaunch).toHaveBeenCalledTimes(1);
    expect(new URL(navigateLaunch.mock.calls[0]![0]).searchParams.get('prompt')).toBe('none');
    handoff.dispose();
  } finally { now.mockRestore(); }
});

it('handles login_required and consent_required callbacks cleanly without an error banner', async () => {
  for (const errorCode of ['login_required', 'consent_required'] as const) {
    const f = hostedFixture(), initiator = f.create();
    if (initiator.account.kind !== 'app-session') throw new Error('wrong fixture');
    await initiator.account.signIn();
    f.platform.callbackUrl = () => `https://site.example/?error=${errorCode}&state=${f.attempt()}`;
    initiator.dispose();
    const returned = f.create(); await returned.start();
    expect(returned.getSnapshot().identity.status).toBe('signed-out');
    expect(returned.getSnapshot().issue).toBeNull();
    returned.dispose();
  }
});

it('consumes verified context directly from /browser/v1/token without an extra GET /context hop', async () => {
  const f = hostedFixture(), initiator = f.create();
  if (initiator.account.kind !== 'app-session') throw new Error('wrong fixture');
  await initiator.account.signIn();
  f.platform.callbackUrl = () => `https://site.example/?code=${'c'.repeat(43)}&state=${f.attempt()}`;
  f.platform.clearCallback = vi.fn();
  initiator.dispose();
  f.requests.length = 0;
  const returned = f.create(); await returned.start();
  expect(f.restored).not.toHaveBeenCalled();
  expect(f.requests).toEqual(['/api/runtime-access/browser/v1/token']);
  expect(returned.getSnapshot().webView?.scope).toBeTruthy();
  expect(f.platform.clearCallback).toHaveBeenCalledWith('/reading?tab=notes#draft');
  returned.dispose();
  expect(f.cookie()).toBe(true);
  f.platform.callbackUrl = () => 'https://site.example/reading';
  f.requests.length = 0;
  const reload = f.create(); await reload.start();
  expect(f.restored).toHaveBeenCalledTimes(1);
  expect(f.requests).toEqual(['/api/runtime-access/browser/v1/context']);
  expect(reload.getSnapshot().identity.status).toBe('signed-in');
  if (reload.account.kind !== 'app-session') throw new Error('wrong fixture');
  await reload.account.signOut(); reload.dispose();
  expect(f.cookie()).toBe(false); expect(f.requests.filter(path => path.endsWith('/end'))).toHaveLength(1);
});

it('suspendRuntime preserves retained webView and draft key across bfcache while closing WebRTC handles', async () => {
  const f = hostedFixture(), session = f.create(); await session.start();
  const initialView = session.getSnapshot().webView!;
  expect(initialView.scope).toBeTruthy();
  session.suspendRuntime();
  expect(initialView.scope!.signal.aborted).toBe(true);
  expect(session.getSnapshot().runtime.status).toBe('disconnected');
  expect(session.getSnapshot().webView).toEqual({ viewKey: initialView.viewKey, scope: null });
  await session.connectRuntime();
  const resumedView = session.getSnapshot().webView!;
  expect(resumedView.viewKey).toBe(initialView.viewKey);
  expect(resumedView.scope).toBeTruthy();
  expect(resumedView.scope!.client).not.toBe(initialView.scope!.client);
  session.dispose();
});

it('reconnects the admitted Web view when Realm no longer has its signaling attempt', async () => {
  vi.useFakeTimers();
  try {
    const f = hostedFixture();
    const fetchContext = f.platform.config.fetch!;
    const expiredAttemptId = '06911c35-e4c5-4036-9942-b03f7ba7d619';
    f.platform.config.fetch = async (input, init) => new URL(String(input)).pathname === `/api/runtime-access/browser/v1/connections/${expiredAttemptId}`
      ? Response.json({ reasonCode: 'RUNTIME_CONNECTION_UNAVAILABLE' }, { status: 404 })
      : fetchContext(input, init);
    const session = f.create();
    await session.start();
    const first = session.getSnapshot().webView!;
    f.connect.mockImplementationOnce(async verified => {
      await verified.readConnection(expiredAttemptId, 'PC');
      throw new Error('Expected Realm to reject the missing attempt');
    });
    f.drop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.getSnapshot().runtime.status).toBe('recovering');
    expect(session.getSnapshot().webView).toEqual({ viewKey: first.viewKey, scope: null });
    expect(first.scope!.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.connect).toHaveBeenCalledTimes(3);
    expect(f.connect.mock.calls[2]![1]).toMatchObject({ expectedBindingId: 'PC', expectedSourceRevision: 1 });
    const restored = session.getSnapshot().webView!;
    expect(restored.viewKey).toBe(first.viewKey);
    expect(restored.scope!.signal.aborted).toBe(false);
    session.dispose();
  } finally { vi.useRealTimers(); }
});

it('retains presentation on transient drop, reconnects with bound handles, and respects manual disconnect across reload', async () => {
  vi.useFakeTimers();
  try {
    const f = hostedFixture(), session = f.create(); await session.start();
    const first = session.getSnapshot().webView!;
    f.drop();
    expect(session.getSnapshot().webView).toEqual({ viewKey: first.viewKey, scope: null });
    expect(first.scope?.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1001);
    expect(f.connect).toHaveBeenCalledTimes(2);
    expect(f.connect.mock.calls[1]![1]).toMatchObject({ expectedBindingId: 'PC', expectedSourceRevision: 1 });
    const second = session.getSnapshot().webView!;
    expect(second.viewKey).toBe(first.viewKey); expect(second.scope?.client).not.toBe(first.scope?.client);
    session.disconnectRuntime(); expect(session.getSnapshot().webView).toBeNull(); session.dispose();
    const reload = f.create(); await reload.start(); await vi.advanceTimersByTimeAsync(5000);
    expect(f.connect).toHaveBeenCalledTimes(2);
    await reload.connectRuntime(); expect(f.connect).toHaveBeenCalledTimes(3); reload.dispose();
  } finally { vi.useRealTimers(); }
});

it('stops automatic recovery after 30s and lets a manual retry resume the same admitted view', async () => {
  vi.useFakeTimers();
  try {
    const f = hostedFixture(), session = f.create(); await session.start();
    const first = session.getSnapshot().webView!;
    const connect = f.connect.getMockImplementation()!;
    const delayed = Promise.withResolvers<Awaited<ReturnType<typeof connect>>>();
    f.connect.mockImplementationOnce(() => delayed.promise);
    f.drop(); await vi.advanceTimersByTimeAsync(29_000);
    expect(first.scope!.signal.aborted).toBe(true);
    const retryOptions = f.connect.mock.calls[1]![1]!;
    await vi.advanceTimersByTimeAsync(1_001);
    expect(retryOptions.signal!.aborted).toBe(true);
    expect(session.getSnapshot().runtime.status).toBe('disconnected');
    expect(session.getSnapshot().issue?.reasonCode).toBe('DIRECT_CONNECTION_UNAVAILABLE');
    const stale = await connect(...f.connect.mock.calls[1]!);
    delayed.resolve(stale);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stale.closed).toBe(true);
    expect(f.connect).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot().webView).toEqual({ viewKey: first.viewKey, scope: null });
    const retry = session.connectRuntime();
    expect(session.getSnapshot().runtime.status).toBe('recovering');
    await retry;
    expect(f.connect.mock.calls[2]![1]).toMatchObject({ expectedBindingId: 'PC', expectedSourceRevision: 1 });
    const restored = session.getSnapshot().webView!;
    expect(restored.viewKey).toBe(first.viewKey);
    expect(restored.scope!.client).not.toBe(first.scope!.client);
    expect(restored.scope!.signal.aborted).toBe(false);
    expect(session.getSnapshot().issue).toBeNull();
    session.dispose();
  } finally { vi.useRealTimers(); }
});

it('removes the retained view on binding, revision, access, context and logout changes', async () => {
  for (const change of ['binding', 'revision', 'access', 'replacement', 'logout'] as const) {
    const f = hostedFixture(), session = f.create(); await session.start(); const old = session.getSnapshot().webView!;
    f.notice('ended', 'an-older-context');
    expect(session.getSnapshot().webView).toBe(old);
    f.drop();
    expect(session.getSnapshot().webView).toEqual({ viewKey: old.viewKey, scope: null });
    if (change === 'binding') { f.withBinding(); await session.recheck(); }
    if (change === 'revision') { f.withRevision(); await session.recheck(); }
    if (change === 'access') {
      f.connect.mockRejectedValueOnce({ reasonCode: 'SOURCE_NOT_ALLOWED' });
      await session.connectRuntime();
      expect(session.getSnapshot().issue?.reasonCode).toBe('SOURCE_NOT_ALLOWED');
    }
    if (change === 'replacement') f.notice('established', 'new-account-context');
    if (change === 'logout') f.notice('ended', f.token.contextId);
    expect(old.scope?.signal.aborted).toBe(true); expect(session.getSnapshot().webView).toBeNull();
    expect(f.requests.filter(path => path.endsWith('/end'))).toHaveLength(0); session.dispose();
  }
});

it('holds valid cookie behind interrupted sign-out after reload until exact-context revocation succeeds', async () => {
  const f = hostedFixture(), first = f.create(); await first.start();
  if (first.account.kind !== 'app-session') throw new Error('wrong fixture');
  f.failEnd(true); await first.account.signOut();
  expect(first.getSnapshot().pendingRevocation).toBe(true); expect(f.cookie()).toBe(true);
  first.dispose(); f.failEnd(false);
  const next = f.create(); const projected: string[] = [];
  next.subscribe(() => projected.push(next.getSnapshot().identity.status));
  await next.start();
  expect(projected).not.toContain('signed-in');
  expect(next.getSnapshot().pendingRevocation).toBe(true); expect(f.connect).toHaveBeenCalledTimes(1);
  if (next.account.kind !== 'app-session') throw new Error('wrong fixture');
  await next.account.signOut();
  expect(next.getSnapshot().pendingRevocation).toBe(false); expect(f.cookie()).toBe(false); next.dispose();
});

it('checks the current website account binding when the official callback returns', async () => {
  let expectedAccount = 'A';
  const associated = vi.fn();
  const f = fixture({ current: () => ({ contextKey: 'site-A', expectedNimiAccountId: expectedAccount }),
    subscribe: () => () => {}, onVerifiedIdentity: associated });
  const first = f.create();
  if (first.account.kind !== 'app-session') throw new Error('wrong mode');
  await first.account.signIn();
  const transaction = JSON.parse(f.platform.storage.getItem('unused')!);
  first.dispose();
  expectedAccount = 'B';
  f.platform.callbackUrl = () => `https://site.example/?code=${'c'.repeat(43)}&state=${transaction.state}`;
  const returned = f.create();
  await returned.start();
  expect(returned.getSnapshot().identity.status).toBe('signed-out');
  expect(returned.getSnapshot().issue?.reasonCode).toBe('RUNTIME_CLIENT_CONTEXT_INVALID');
  expect(associated).not.toHaveBeenCalled();
  expect(f.stats().connects).toBe(0);
  returned.dispose();
});

it('forwards localDev for http loopback callbacks, cancel flows, and mismatched attempts', async () => {
  const localSite = 'http://shijing.localhost:4401';
  const localOfficial = 'http://127.0.0.1:4401';
  const localRedirect = `${localSite}/`;

  const makeLocal = (localDev: boolean) => {
    const f = hostedFixture();
    f.platform.config = {
      ...f.platform.config,
      localDev,
      realmBaseUrl: localSite,
      officialWebBaseUrl: localOfficial,
      redirectUri: localRedirect,
      fetch: async input => {
        const path = new URL(String(input)).pathname;
        f.requests.push(path);
        if (path.endsWith('/end')) return Response.json({ ended: true });
        return Response.json({
          ...f.token,
          contextToken: undefined,
          stunUrls: [],
          primary: { bindingId: 'local-dev', runtimeId: 'host', publicKey: 'key', validAfter: '', displayName: 'PC', presence: 'recently_online' },
          source: { kind: 'web', role: 'app', appId: f.token.appId, clientId: f.token.clientId, origin: localSite, redirectUri: localRedirect,
            displayName: 'Shijing', sourceRevision: 1, capabilityContractRefs: [], appAccess: [] },
        });
      },
    };
    return f;
  };

  // Success callback flow
  const ok = makeLocal(true);
  const start = ok.create();
  expect(start.officialWebBaseUrl).toBeUndefined();
  if (start.account.kind !== 'app-session') throw new Error('wrong fixture');
  await start.account.signIn();
  expect(new URL(ok.navigation[0]!).origin).toBe(localOfficial);
  ok.platform.callbackUrl = () => `${localRedirect}?code=${'c'.repeat(43)}&state=${ok.attempt()}`;
  start.dispose();
  const signedIn = ok.create();
  await signedIn.start();
  expect(signedIn.getSnapshot().identity.status).toBe('signed-in');
  expect(signedIn.getSnapshot().runtime.status).toBe('connected');
  signedIn.dispose();

  // Cancel callback flow
  const canceled = makeLocal(true);
  const cancelStart = canceled.create();
  if (cancelStart.account.kind !== 'app-session') throw new Error('wrong fixture');
  await cancelStart.account.signIn();
  canceled.platform.callbackUrl = () => `${localRedirect}?error=access_denied&state=${canceled.attempt()}`;
  cancelStart.dispose();
  const afterCancel = canceled.create();
  await afterCancel.start();
  expect(afterCancel.getSnapshot().identity.status).toBe('signed-out');
  expect(afterCancel.getSnapshot().issue?.reasonCode).toBe('RUNTIME_CLIENT_LOGIN_CANCELLED');
  afterCancel.dispose();

  // Mismatched callback on localDev redirectUri (with an active stored transaction of another state) is cleared and reported
  const mismatched = makeLocal(true);
  const mismatchStart = mismatched.create();
  if (mismatchStart.account.kind !== 'app-session') throw new Error('wrong fixture');
  await mismatchStart.account.signIn();
  mismatchStart.dispose();
  mismatched.platform.clearCallback = vi.fn();
  mismatched.platform.callbackUrl = () => `${localRedirect}?code=${'c'.repeat(43)}&state=${'x'.repeat(43)}`;
  const mismatchSession = mismatched.create();
  await mismatchSession.start();
  expect(mismatched.platform.clearCallback).toHaveBeenCalled();
  expect(mismatchSession.getSnapshot().issue?.reasonCode).toBe('RUNTIME_CLIENT_INPUT_INVALID');
  mismatchSession.dispose();

  // Non-localDev refuses http loopback callback
  const disallowed = makeLocal(false);
  const disallowedSession = disallowed.create();
  expect(await disallowedSession.acceptCallback(`${localRedirect}?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`)).toBe(false);
  disallowedSession.dispose();
});

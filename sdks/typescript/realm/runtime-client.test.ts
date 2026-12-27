import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createHash } from 'node:crypto';
import {
  authorizeRuntimeClientAppInline, completeRuntimeClientLogin, isRuntimeClientRedirectUri, matchesRuntimeClientCallback,
  prepareRuntimeClientLogin, readRuntimeClientSource, restoreRuntimeClientSession,
  type RuntimeClientAppInlineOptions, type RuntimeClientLoginOptions, type RuntimeClientLoginTransaction,
} from '@nimiplatform/sdk/realm/runtime-client';

function fixture() {
  let user = 'verified-app-session-A';
  const requests: Array<{ path: string; init: RequestInit }> = [];
  const token = { realmEnvironmentId: 'test-realm', accountId: 'nimi-user-A', displayName: 'A',
    appId: 'publisher.editor', clientId: 'publisher.editor.web', contextId: 'd214aa08-6e81-4a49-af85-d71bed06dcd8',
    expiresAt: new Date(Date.now() + 60000).toISOString(), contextToken: 't'.repeat(43) };
  const state = { ...token, stunUrls: [], ownerApprovedBindingId: null, source: { kind: 'web', appId: token.appId, clientId: token.clientId, displayName: 'Editor', origin: 'https://editor.test',
    redirectUri: 'https://editor.test/callback', sourceRevision: 1, role: 'app', appAccess: ['runtime.consume'], capabilityContractRefs: ['text.generate'] }, primary: null };
  let respond = (path: string): Promise<Response> => Promise.resolve(Response.json(path.endsWith('/token') ? token : path.endsWith('/end') ? { ended: true } : state,
    { status: path.endsWith('/context') ? 200 : 201 }));
  const options: RuntimeClientLoginOptions = { realmBaseUrl: 'https://realm.test', officialWebBaseUrl: 'https://nimi.test',
    realmEnvironmentId: token.realmEnvironmentId, appId: token.appId, clientId: token.clientId, redirectUri: 'https://editor.test/callback',
    currentUserContext: () => user, fetch: async (input, init = {}) => { const path = new URL(String(input)).pathname; requests.push({ path, init }); return respond(path); } };
  return { options, token, state, requests, switchUser: () => { user = 'verified-app-session-B'; },
    respond: (next: typeof respond) => { respond = next; } };
}
function callback(transaction: RuntimeClientLoginTransaction) {
  return `${transaction.redirectUri}?code=${'c'.repeat(43)}&state=${transaction.state}`;
}

function hostedFixture() {
  const f = fixture();
  const options = { ...f.options, credentialMode: 'same-origin-cookie' as const, realmBaseUrl: 'https://editor.test' };
  const { contextToken: _credential, ...identity } = f.token;
  const context = { ...identity, source: f.state.source, primary: null, stunUrls: [], ownerApprovedBindingId: null };
  return { ...f, options, identity, context };
}

function officialBrowser(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://nimi.test' } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'location', original);
    else Reflect.deleteProperty(globalThis, 'location');
  });
}

function inlineFixture() {
  const f = fixture();
  const options: RuntimeClientAppInlineOptions = { ...f.options, credentialMode: undefined,
    expectedAccountId: f.token.accountId, redirectUri: 'https://nimi.test/account/home' };
  const { contextToken: _credential, ...state } = f.state;
  const source = { ...state.source, origin: options.officialWebBaseUrl, redirectUri: options.redirectUri,
    appAccess: ['agent.local', 'agent.personal'], sourceRevision: 7 };
  const context = { ...state, source: { ...source } };
  const authorization = { code: 'a'.repeat(43), expiresAt: f.token.expiresAt };
  async function respond(path: string) {
    if (path.endsWith('/authorize/app')) {
      const body = JSON.parse(String(f.requests.at(-1)?.init.body));
      return Response.json({ state: body.state, ...authorization }, { status: 201 });
    }
    if (path.endsWith('/token')) return Response.json(f.token, { status: 201 });
    if (path.endsWith('/context')) return Response.json(context);
    if (path.endsWith('/end')) return Response.json({ ended: true }, { status: 201 });
    return Response.json(source);
  }
  f.respond(respond);
  return { ...f, options, source, context, authorization, respondNormally: respond };
}

test('inline Home sign-in sends browser credentials only to Realm App confirmation and binds the PKCE exchange', async t => {
  officialBrowser(t);
  const f = inlineFixture();
  const session = await authorizeRuntimeClientAppInline({ ...f.options, fetch: (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, f.options.realmBaseUrl);
    assert.equal(url.search, '');
    return f.options.fetch!(input, init);
  } });
  assert.equal(session.identity.accountId, f.options.expectedAccountId);
  assert.equal('contextToken' in session.identity, false);
  assert.deepEqual(session.initialContext, f.context);
  await session.end();
  assert.deepEqual(f.requests.map(r => r.path), [
    '/api/auth/runtime-clients/' + f.options.clientId, '/api/auth/runtime-clients/authorize/app',
    '/api/runtime-access/token', '/api/runtime-access/context', '/api/runtime-access/context/end',
  ]);
  const confirm = f.requests[1].init;
  assert.equal(confirm.method, 'POST');
  assert.equal(new Headers(confirm.headers).get('content-type'), 'application/json');
  const auth = JSON.parse(String(confirm.body));
  const exchange = JSON.parse(String(f.requests[2].init.body));
  assert.match(auth.state, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(auth, {
    clientId: f.options.clientId, redirectUri: f.options.redirectUri,
    expectedAccountId: f.options.expectedAccountId, expectedSourceRevision: f.source.sourceRevision,
    codeChallenge: createHash('sha256').update(exchange.codeVerifier).digest('base64url'),
    codeChallengeMethod: 'S256', state: auth.state,
  });
  assert.deepEqual(exchange, { clientId: f.options.clientId, redirectUri: f.options.redirectUri,
    authorizationCode: f.authorization.code, codeVerifier: exchange.codeVerifier });
  for (const [index, { init }] of f.requests.entries()) {
    assert.equal(init.credentials, index === 1 ? 'include' : 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('authorization'), index >= 3 ? 'Bearer ' + f.token.contextToken : null);
  }
});

test('inline sign-in requires a current first-party browser, verified account and exact registered Web App', async t => {
  const f = inlineFixture();
  const invalid = { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' };
  await assert.rejects(authorizeRuntimeClientAppInline(f.options), invalid);
  officialBrowser(t);
  await assert.rejects(authorizeRuntimeClientAppInline({ ...f.options, currentUserContext: () => null }),
    { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  for (const patch of [
    { expectedAccountId: '' }, { officialWebBaseUrl: 'https://elsewhere.test' }, { redirectUri: 'https://elsewhere.test/callback' },
    { redirectUri: 'ai.nimi.home:/callback' }, { credentialMode: 'same-origin-cookie' },
  ]) {
    await assert.rejects(authorizeRuntimeClientAppInline({ ...f.options, ...patch } as RuntimeClientAppInlineOptions), invalid);
  }
  assert.equal(f.requests.length, 0);
  for (const patch of [
    { role: 'official_manager' }, { kind: 'android-app-link' }, { origin: 'https://elsewhere.test' },
    { redirectUri: f.source.origin + '/other' }, { appAccess: ['agent.local'] }, { appAccess: ['agent.personal'] },
    { sourceRevision: 0 }, { sourceRevision: 2147483648 },
  ]) {
    f.respond(async () => Response.json({ ...f.source, ...patch }));
    await assert.rejects(authorizeRuntimeClientAppInline(f.options), invalid);
  }
  for (const appAccess of [null, 'agent.local,agent.personal']) {
    f.respond(async () => Response.json({ ...f.source, appAccess }));
    await assert.rejects(authorizeRuntimeClientAppInline(f.options), { reasonCode: 'SDK_REALM_RESPONSE_DECODE_FAILED' });
  }
  assert.ok(f.requests.every(request => request.init.credentials === 'omit' && request.init.method === 'GET'));
});

test('Realm denial, malformed or expired inline authorization and wrong state stop before exchange', async t => {
  officialBrowser(t);
  const f = inlineFixture();
  for (const [payload, status, reasonCode] of [
    [{ reasonCode: 'RUNTIME_CLIENT_SOURCE_CHANGED' }, 409, 'RUNTIME_CLIENT_SOURCE_CHANGED'],
    [{ code: f.authorization.code }, 201, 'SDK_REALM_RESPONSE_DECODE_FAILED'],
    [{ state: 'wrong' }, 201, 'RUNTIME_CLIENT_INPUT_INVALID'],
    [{ expiresAt: new Date(0).toISOString() }, 201, 'RUNTIME_CLIENT_INPUT_INVALID'],
    [{ code: 'bad' }, 201, 'RUNTIME_CLIENT_INPUT_INVALID'],
  ] as const) {
    f.respond(async path => {
      if (!path.endsWith('/authorize/app')) return f.respondNormally(path);
      const result = await f.respondNormally(path);
      return Response.json(reasonCode === 'RUNTIME_CLIENT_INPUT_INVALID' ? { ...await result.json(), ...payload } : payload, { status });
    });
    await assert.rejects(authorizeRuntimeClientAppInline(f.options), { reasonCode });
  }
  assert.equal(f.requests.length, 10);
  assert.ok(f.requests.every(r => r.path.startsWith('/api/auth/runtime-clients/')));
});

test('inline sign-in drops late results on session change and revokes any exchanged context', async t => {
  officialBrowser(t);
  for (const step of ['/publisher.editor.web', '/authorize/app', '/token', '/context']) {
    const f = inlineFixture();
    f.respond(async path => {
      if (path.endsWith(step)) f.switchUser();
      return f.respondNormally(path);
    });
    await assert.rejects(authorizeRuntimeClientAppInline(f.options), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
    const exchanged = step === '/token' || step === '/context';
    assert.ok(f.requests.at(-1)?.path.endsWith(exchanged ? '/context/end' : step));
    assert.equal(f.requests.some(r => r.path.endsWith('/token')), exchanged);
  }
});

test('inline sign-in verifies the account and personal source on the initial and subsequent context reads', async t => {
  officialBrowser(t);
  for (const patch of [
    { sourceRevision: 8 }, { role: 'official_manager' }, { appAccess: ['agent.local'] },
    { origin: 'https://elsewhere.test' }, { redirectUri: 'https://nimi.test/other' },
  ]) {
    const f = inlineFixture();
    Object.assign(f.context.source, patch);
    await assert.rejects(authorizeRuntimeClientAppInline(f.options), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
    assert.equal(f.requests.at(-1)?.path, '/api/runtime-access/context/end');
  }
  const mismatch = inlineFixture();
  mismatch.token.accountId = 'another-account';
  await assert.rejects(authorizeRuntimeClientAppInline(mismatch.options), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.equal(mismatch.requests.at(-1)?.path, '/api/runtime-access/context/end');
  const f = inlineFixture();
  const session = await authorizeRuntimeClientAppInline(f.options);
  f.context.source.sourceRevision++;
  await assert.rejects(session.read(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.ok(session.closed);
  assert.equal(f.requests.at(-1)?.path, '/api/runtime-access/context/end');
});

test('inline sign-in revokes the new bearer if the first context is expired or unavailable', async t => {
  officialBrowser(t);
  for (const unavailable of [false, true]) {
    const f = inlineFixture();
    if (unavailable) {
      f.respond(path => path.endsWith('/context') ? Promise.resolve(Response.json({ reasonCode: 'REALM_UNAVAILABLE' }, { status: 503 }))
        : f.respondNormally(path));
    } else {
      f.context.expiresAt = new Date(0).toISOString();
    }
    await assert.rejects(authorizeRuntimeClientAppInline(f.options),
      { reasonCode: unavailable ? 'REALM_UNAVAILABLE' : 'RUNTIME_CLIENT_CONTEXT_INVALID' });
    assert.equal(f.requests.at(-1)?.path, '/api/runtime-access/context/end');
  }
});

test('hosted Web exchanges full verified context without a JS token and pins established operations', async () => {
  const f = hostedFixture();
  const connection = { bindingId: 'binding', status: 'pending', connectionId: 'connection', answerSdp: null,
    expiresAt: f.identity.expiresAt, rejectionReason: null };
  f.respond(async path => Response.json(path.endsWith('/token') ? f.context : path.endsWith('/end') ? { ended: true }
    : path.includes('/connections') ? connection : f.context));
  const { transaction } = await prepareRuntimeClientLogin(f.options);
  const exchanged = await completeRuntimeClientLogin(f.options, transaction, callback(transaction));
  assert.deepEqual(exchanged.identity, f.identity);
  assert.deepEqual(exchanged.initialContext, f.context);
  exchanged.detach();
  assert.ok(exchanged.signal.aborted);
  await assert.rejects(exchanged.read(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  const restored = await restoreRuntimeClientSession(f.options, f.identity.accountId);
  assert.ok(restored);
  assert.deepEqual(restored.identity, f.identity);
  assert.equal(new Headers(f.requests.at(-1)?.init.headers).has('x-nimi-optional-context'), false);
  assert.deepEqual(restored.initialContext, f.context);
  assert.deepEqual(await restored.read(), f.context);
  await restored.createConnection('offer', 'binding');
  await restored.readConnection('connection', 'binding');
  await restored.end();
  const prefix = '/api/runtime-access/browser/v1/';
  assert.deepEqual(f.requests.map(request => request.path), [
    'token', 'context', 'context', 'connections', 'connections/connection', 'context/end',
  ].map(path => prefix + path));
  for (const [index, { init }] of f.requests.entries()) {
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-nimi-expected-context-id'), index < 2 ? null : f.identity.contextId);
    assert.equal(headers.has('authorization'), false);
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
  }
});

test('hosted restoration verifies source, association, lifetime and App origin without ending an unclaimed context', async () => {
  const f = hostedFixture();
  for (const context of [
    { ...f.context, accountId: 'another-account' },
    { ...f.context, realmEnvironmentId: 'other' },
    { ...f.context, expiresAt: new Date(0).toISOString() },
    { ...f.context, contextId: '' },
    { ...f.context, source: { ...f.context.source, role: 'official_manager' } },
    { ...f.context, source: { ...f.context.source, origin: 'https://another.test' } },
    { ...f.context, source: { ...f.context.source, redirectUri: 'https://editor.test/other' } },
    { ...f.context, contextToken: f.token.contextToken },
  ]) {
    f.respond(async () => Response.json(context));
    await assert.rejects(restoreRuntimeClientSession(f.options, f.identity.accountId), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  }
  assert.ok(f.requests.every(({ path }) => path.endsWith('/context')));
  f.requests.length = 0;
  await assert.rejects(restoreRuntimeClientSession({ ...f.options, realmBaseUrl: 'https://another.test' }));
  await assert.rejects(restoreRuntimeClientSession({ ...f.options, redirectUri: 'ai.nimi.editor.dev:/callback' }));
  assert.equal(f.requests.length, 0);
  f.respond(async () => Response.json(f.token));
  const { transaction } = await prepareRuntimeClientLogin(f.options);
  await assert.rejects(completeRuntimeClientLogin(f.options, transaction, callback(transaction)), { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
});

test('a replacement Web cookie fences stale reads, offers, polling and sign-out while outages stay observable', async () => {
  for (const operation of ['read', 'create', 'poll', 'end'] as const) {
    const f = hostedFixture();
    f.respond(async () => Response.json(f.context));
    const session = await restoreRuntimeClientSession(f.options);
    assert.ok(session);
    f.respond(async () => Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' }, { status: 409 }));
    const call = operation === 'read' ? session.read() : operation === 'create' ? session.createConnection('offer', 'binding')
      : operation === 'poll' ? session.readConnection('connection', 'binding') : session.end();
    await assert.rejects(call, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' });
    assert.ok(session.signal.aborted);
    assert.equal(new Headers(f.requests.at(-1)?.init.headers).get('x-nimi-expected-context-id'), f.identity.contextId);
    assert.equal(f.requests.length, 2);
  }
  const f = hostedFixture();
  f.respond(async () => Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 }));
  assert.equal(await restoreRuntimeClientSession(f.options), null);
  f.respond(async () => Response.json({ reasonCode: 'REALM_UNAVAILABLE' }, { status: 503 }));
  await assert.rejects(restoreRuntimeClientSession(f.options), { reasonCode: 'REALM_UNAVAILABLE' });
});

test('reading session.active after expiry or user change has no hidden network side effects', async () => {
  const f = hostedFixture();
  f.respond(async () => Response.json(f.context));
  const session = await restoreRuntimeClientSession(f.options);
  assert.ok(session);
  assert.equal(f.requests.length, 1);
  f.switchUser();
  assert.equal(session.active, false);
  assert.equal(session.closed, false);
  assert.equal(f.requests.length, 1);
});

test('prepare forwards optional lang and complete classifies login_required and consent_required callbacks', async () => {
  const f = hostedFixture();
  const hint = { accountId: 'account-a', sourceRevision: 3 };
  const prepared = await prepareRuntimeClientLogin({ ...f.options, language: 'zh' }, undefined, hint);
  const url = new URL(prepared.authorizationUrl);
  assert.equal(url.searchParams.get('lang'), 'zh');
  assert.equal(url.searchParams.get('prompt'), 'none');
  assert.equal(url.searchParams.get('source_revision'), '3');
  assert.equal(url.searchParams.get('expected_account_id'), hint.accountId);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.has('code_verifier'), false);
  await assert.rejects(prepareRuntimeClientLogin({ ...f.options, language: 'fr' as 'zh' }));
  await assert.rejects(prepareRuntimeClientLogin({ ...f.options, credentialMode: undefined }, undefined, hint));
  await assert.rejects(prepareRuntimeClientLogin(f.options, 'other', hint));
  for (const [errorCode, expectedReason] of [
    ['access_denied', 'RUNTIME_CLIENT_LOGIN_CANCELLED'],
    ['login_required', 'RUNTIME_CLIENT_LOGIN_REQUIRED'],
    ['consent_required', 'RUNTIME_CLIENT_CONSENT_REQUIRED'],
    ['unknown_error', 'RUNTIME_CLIENT_INPUT_INVALID'],
  ] as const) {
    await assert.rejects(
      completeRuntimeClientLogin(f.options, prepared.transaction, `${prepared.transaction.redirectUri}?error=${errorCode}&state=${prepared.transaction.state}`),
      { reasonCode: expectedReason },
    );
  }
  assert.equal(f.requests.length, 0);
});

test('PKCE login returns an app-bound session and sends no account cookies or automatic redirects', async () => {
  const f = fixture(), prepared = await prepareRuntimeClientLogin(f.options, 'nimi-user-A');
  const url = new URL(prepared.authorizationUrl);
  assert.equal(url.origin, 'https://nimi.test'); assert.equal(url.pathname, '/account/connect');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(prepared.transaction.codeVerifier).digest('base64url'));
  assert.notEqual(url.searchParams.get('code_challenge'), prepared.transaction.codeVerifier);
  const session = await completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction));
  assert.equal(session.identity.accountId, 'nimi-user-A'); assert.equal('contextToken' in session.identity, false);
  assert.equal((await session.read()).primary, null);
  assert.equal(f.requests[0].init.credentials, 'omit'); assert.equal(f.requests[0].init.redirect, 'error');
  assert.equal(new Headers(f.requests[0].init.headers).has('authorization'), false);
  assert.equal(new Headers(f.requests[1].init.headers).get('authorization'), 'Bearer ' + f.token.contextToken);
  await session.end(); assert.equal(session.closed, true);
  await assert.rejects(session.read(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.deepEqual(f.requests.map(r => r.path), ['/api/runtime-access/token', '/api/runtime-access/context', '/api/runtime-access/context/end']);
});

test('wrong state, callback, stored association and application session cannot be accepted', async () => {
  const f = fixture(), prepared = await prepareRuntimeClientLogin(f.options, 'different-nimi-user');
  await assert.rejects(completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction).replace('editor.test', 'other.test')));
  await assert.rejects(completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction).replace(prepared.transaction.state, 's'.repeat(43))));
  assert.equal(f.requests.length, 0);
  await assert.rejects(completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction)), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.equal(f.requests.at(-1)?.path, '/api/runtime-access/context/end');
  f.requests.length = 0; f.switchUser();
  await assert.rejects(completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction)), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.equal(f.requests.length, 0);
});

test('a late code exchange is revoked and never applied to the new application user', async () => {
  const f = fixture(), prepared = await prepareRuntimeClientLogin(f.options);
  let deliver!: () => void;
  f.respond(path => path.endsWith('/token') ? new Promise(resolve => { deliver = () => resolve(Response.json(f.token, { status: 201 })); }) : Promise.resolve(Response.json({ ended: true }, { status: 201 })));
  const completion = completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction));
  while (!deliver) await new Promise(resolve => setImmediate(resolve));
  f.switchUser(); deliver();
  await assert.rejects(completion, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.deepEqual(f.requests.map(r => r.path), ['/api/runtime-access/token', '/api/runtime-access/context/end']);
});

test('a late discovery result is discarded after user switch and local closure survives failed revocation', async () => {
  const f = fixture(), prepared = await prepareRuntimeClientLogin(f.options);
  const session = await completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction));
  let deliver!: () => void;
  f.respond(path => path.endsWith('/context') ? new Promise(resolve => { deliver = () => resolve(Response.json(f.state)); }) : Promise.resolve(Response.json({ reasonCode: 'REALM_UNAVAILABLE' }, { status: 503 })));
  const pending = session.read();
  while (!deliver) await new Promise(resolve => setImmediate(resolve));
  f.switchUser(); deliver();
  await assert.rejects(pending, { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.equal(session.closed, true);
  await assert.rejects(session.end());
  await assert.rejects(session.read(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  f.respond(() => Promise.resolve(Response.json({ ended: true }, { status: 201 })));
  await session.end();
});

test('ending a Realm-cleaned context is terminal while unrelated authorization failures remain errors', async () => {
  for (const reasonCode of ['RUNTIME_CLIENT_CONTEXT_INVALID', 'PRINCIPAL_UNAUTHORIZED']) {
    const f = fixture(), prepared = await prepareRuntimeClientLogin(f.options);
    const session = await completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction));
    f.respond(() => Promise.resolve(Response.json({ reasonCode }, { status: 401 })));
    if (reasonCode === 'RUNTIME_CLIENT_CONTEXT_INVALID') {
      await session.end();
      await session.end();
      assert.equal(f.requests.filter(request => request.path.endsWith('/end')).length, 1);
    } else {
      await assert.rejects(session.end(), { reasonCode });
    }
    assert.equal(session.closed, true);
    assert.equal(session.active, false);
  }
});

test('Realm-confirmed invalid context closes every context operation, but outages do not revoke identity', async () => {
  for (const operation of ['read', 'create', 'poll'] as const) for (const invalid of [true, false]) {
    const f = fixture(), prepared = await prepareRuntimeClientLogin(f.options);
    const session = await completeRuntimeClientLogin(f.options, prepared.transaction, callback(prepared.transaction));
    const reasonCode = invalid ? 'RUNTIME_CLIENT_CONTEXT_INVALID' : 'REALM_UNAVAILABLE';
    f.respond(() => Promise.resolve(Response.json({ reasonCode }, { status: invalid ? 401 : 503 })));
    const call = operation === 'read' ? session.read() : operation === 'create' ? session.createConnection('offer', 'binding') : session.readConnection('connection', 'binding');
    await assert.rejects(call, { reasonCode });
    assert.equal(session.closed, invalid); assert.equal(session.signal.aborted, invalid);
    assert.equal(session.active, !invalid);
    f.respond(() => Promise.resolve(Response.json({ ended: true })));
    await session.end();
  }
});

test('source preflight exposes only the selected public source and preserves the cookie-free transport', async () => {
  const f = fixture(); f.respond(async () => Response.json(f.state.source));
  const source = await readRuntimeClientSource(f.options);
  assert.equal(source.clientId, f.options.clientId); assert.equal(source.kind, 'web');
  assert.equal(f.requests[0].init.credentials, 'omit'); assert.equal(f.requests[0].init.redirect, 'error');
  assert.equal(new Headers(f.requests[0].init.headers).has('authorization'), false);
  f.respond(async () => Response.json({ ...f.state.source, appId: 'another.app' }));
  await assert.rejects(readRuntimeClientSource(f.options), { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
});

test('private-use callbacks use the same PKCE exchange and reject another scheme with an opaque origin', async () => {
  const f = fixture();
  const options = { ...f.options, redirectUri: 'ai.nimi.editor.dev:/oauth/callback' };
  const prepared = await prepareRuntimeClientLogin(options);
  for (const wrong of ['ai.nimi.other.dev:/oauth/callback', 'ai.nimi.editor.dev:/other', 'ai.nimi.editor.dev://host/oauth/callback']) {
    await assert.rejects(completeRuntimeClientLogin(options, prepared.transaction,
      `${wrong}?code=${'c'.repeat(43)}&state=${prepared.transaction.state}`));
  }
  assert.equal(f.requests.length, 0);
  const session = await completeRuntimeClientLogin(options, prepared.transaction, callback(prepared.transaction));
  assert.equal(session.identity.accountId, f.token.accountId);
  assert.equal(JSON.parse(String(f.requests[0].init.body)).redirectUri, options.redirectUri);
  await session.end();
});

test('a local dev context survives watch transport loss and detaches on its authenticated end', async () => {
  const f = hostedFixture();
  const origin = 'http://editor.localhost:4401';
  const context = { ...f.context, source: { ...f.context.source, origin, redirectUri: origin + '/' } };
  let watch = Promise.withResolvers<Response>();
  let started = Promise.withResolvers<void>();
  const session = await restoreRuntimeClientSession({
    ...f.options, localDev: true, realmBaseUrl: origin, redirectUri: origin + '/', officialWebBaseUrl: 'http://127.0.0.1:4401',
    fetch: async (input, init) => {
      assert.equal(String(input), origin + '/api/runtime-access/browser/v1/context');
      const headers = new Headers(init?.headers);
      if (!headers.has('x-nimi-local-dev-watch')) return Response.json(context);
      assert.equal(headers.get('x-nimi-expected-context-id'), context.contextId);
      assert.equal(init?.credentials, 'same-origin');
      started.resolve();
      return watch.promise;
    },
  });
  assert.ok(session);
  await started.promise;
  watch.reject(new TypeError('connection closed'));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(session.active, true);
  watch = Promise.withResolvers<Response>();
  started = Promise.withResolvers<void>();
  await session.read();
  await started.promise;
  const ended = new Promise<void>(resolve => session.signal.addEventListener('abort', () => resolve(), { once: true }));
  watch.resolve(Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 }));
  await ended;
  assert.equal(session.active, false);
});

async function assertTabsCloseTogether(t: TestContext, serverStopped: boolean) {
  const f = hostedFixture();
  const origin = 'http://editor.localhost:4401';
  const context = { ...f.context, source: { ...f.context.source, origin, redirectUri: origin + '/' } };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const started = Promise.withResolvers<void>();
  const notice = Promise.withResolvers<Response>();
  let watching = 0;
  const options: RuntimeClientLoginOptions = {
    ...f.options, localDev: true, realmBaseUrl: origin, redirectUri: origin + '/',
    fetch: async (_input, init) => {
      if (!new Headers(init?.headers).has('x-nimi-local-dev-watch')) return Response.json(context);
      watching++;
      if (watching === 1) {
        started.resolve();
        return notice.promise;
      }
      // The next tab can acquire the lock before its broadcast is delivered.
      if (serverStopped) throw new TypeError('development server already stopped');
      const signal = init?.signal;
      assert.ok(signal);
      signal.throwIfAborted();
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  };
  const [first, second] = await Promise.all([restoreRuntimeClientSession(options), restoreRuntimeClientSession(options)]);
  assert.ok(first && second);
  const sessions = [first, second];
  for (const session of sessions) t.after(() => session.detach());
  await started.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(watching, 1);
  const ended = sessions.map(session => new Promise<void>(resolve => session.signal.addEventListener('abort', () => resolve(), { once: true })));
  notice.resolve(Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 }));
  await Promise.all(ended);
  assert.ok(sessions.every(session => !session.active));
}

test('active tabs share the local dev context watch and close the same context together',
  { timeout: 5000 }, t => assertTabsCloseTogether(t, false));
test('active tabs receive the context end after the local dev server stops answering',
  { timeout: 5000 }, t => assertTabsCloseTogether(t, true));

test('localDev allows http loopback origins and callbacks only when opted in and fails closed otherwise', async () => {
  for (const redirectUri of ['http://127.0.0.1:4401/', 'http://[::1]:4401/', 'http://localhost:4401/', 'http://shijing.localhost:4401/']) {
    assert.equal(isRuntimeClientRedirectUri(redirectUri), false);
    assert.equal(isRuntimeClientRedirectUri(redirectUri, true), true);
    assert.equal(matchesRuntimeClientCallback(`${redirectUri}?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`, redirectUri), false);
    assert.equal(matchesRuntimeClientCallback(`${redirectUri}?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`, redirectUri, true), true);
  }
  for (const nonLoopback of [
    'http://editor.test/',
    'http://shijing.localhost.evil.test:4401/',
    'http://.localhost:4401/',
    'http://-bad.localhost:4401/',
    'http://127.0.0.2:4401/',
    'http://[::]:4401/',
    'http://[fe80::1]:4401/',
    'http://[fc00::1]:4401/',
    'http://[fd00::1]:4401/',
    'http://[2001:db8::1]:4401/',
    'http://[::ffff:127.0.0.1]:4401/',
    'http://[::ffff:127.0.0.2]:4401/',
  ]) {
    assert.equal(isRuntimeClientRedirectUri(nonLoopback, true), false);
    assert.equal(matchesRuntimeClientCallback(`${nonLoopback}?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`, nonLoopback, true), false);
  }

  const f = hostedFixture();
  const localSite = 'http://shijing.localhost:4401';
  const localOfficial = 'http://127.0.0.1:4401';
  const localRedirect = `${localSite}/`;
  const localContext = {
    ...f.context,
    source: { ...f.context.source, origin: localSite, redirectUri: localRedirect },
  };
  const localOptions: RuntimeClientLoginOptions = {
    ...f.options,
    localDev: true,
    realmBaseUrl: localSite,
    officialWebBaseUrl: localOfficial,
    redirectUri: localRedirect,
  };
  const connection = { bindingId: 'local-dev', status: 'pending', connectionId: 'conn-1', answerSdp: null,
    expiresAt: f.identity.expiresAt, rejectionReason: null };
  f.respond(async path => Response.json(path.endsWith('/end') ? { ended: true }
    : path.includes('/connections') ? connection : localContext));

  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  try {
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: localSite } });
    const prepared = await prepareRuntimeClientLogin(localOptions);
    assert.equal(new URL(prepared.authorizationUrl).origin, localOfficial);
    const exchanged = await completeRuntimeClientLogin(localOptions, prepared.transaction, callback(prepared.transaction));
    assert.deepEqual(exchanged.identity, f.identity);
    await exchanged.createConnection('v=0...', 'local-dev');
    exchanged.detach();
    const restored = await restoreRuntimeClientSession(localOptions, f.identity.accountId);
    assert.ok(restored);
    assert.equal(new Headers(f.requests.at(-1)?.init.headers).get('x-nimi-optional-context'), '1');
    await restored.end();
    assert.equal(new Headers(f.requests.at(-1)?.init.headers).has('x-nimi-optional-context'), false);

    f.respond(async () => new Response(null, { status: 204 }));
    assert.equal(await restoreRuntimeClientSession(localOptions), null);
    f.respond(async () => Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 }));
    assert.equal(await restoreRuntimeClientSession(localOptions), null);
    f.respond(async () => Response.json({ reasonCode: 'REALM_UNAVAILABLE' }, { status: 503 }));
    await assert.rejects(restoreRuntimeClientSession(localOptions), { reasonCode: 'REALM_UNAVAILABLE' });

    // Non-localDev rejects http loopback even on a loopback page.
    await assert.rejects(prepareRuntimeClientLogin({ ...localOptions, localDev: false }), { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
    await assert.rejects(restoreRuntimeClientSession({ ...localOptions, localDev: undefined }), { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
    // Non-loopback http rejects even with localDev: true.
    await assert.rejects(prepareRuntimeClientLogin({ ...localOptions, realmBaseUrl: 'http://evil.test', redirectUri: 'http://evil.test/' }), { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
    for (const nonLoopbackIpv6 of [
      'http://[::]:4401',
      'http://[fe80::1]:4401',
      'http://[fc00::1]:4401',
      'http://[fd00::1]:4401',
      'http://[2001:db8::1]:4401',
      'http://[::ffff:127.0.0.1]:4401',
    ]) {
      await assert.rejects(
        prepareRuntimeClientLogin({ ...localOptions, realmBaseUrl: nonLoopbackIpv6, redirectUri: `${nonLoopbackIpv6}/` }),
        { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' },
      );
    }

    // IPv6 loopback [::1] is admitted when opted into localDev on a loopback browser origin.
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'http://[::1]:4401' } });
    const ipv6Prepared = await prepareRuntimeClientLogin({
      ...localOptions,
      realmBaseUrl: 'http://[::1]:4401',
      officialWebBaseUrl: 'http://[::1]:4401',
      redirectUri: 'http://[::1]:4401/',
    });
    assert.equal(new URL(ipv6Prepared.authorizationUrl).origin, 'http://[::1]:4401');

    // Non-loopback browser page fails closed even if localDev: true is passed.
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://shijing.nimi.xyz' } });
    assert.equal(isRuntimeClientRedirectUri(localRedirect, true), false);
    assert.equal(matchesRuntimeClientCallback(`${localRedirect}?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`, localRedirect, true), false);
    await assert.rejects(prepareRuntimeClientLogin(localOptions), { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
    await assert.rejects(restoreRuntimeClientSession(localOptions), { reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID' });
  } finally {
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete (globalThis as { location?: unknown }).location;
  }
});

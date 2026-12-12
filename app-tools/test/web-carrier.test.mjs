import { webPluginConfig } from './vite-config.fixture.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build as viteBuild, createServer as createViteServer } from 'vite';
import { parse as yaml, stringify as stringifyYaml } from 'yaml';
import { validateAppProjectInputs } from '../lib/app-doctor-update.mjs';
import { buildAppProject } from '../lib/app-project-lifecycle.mjs';
import { buildAppScaffoldSnapshot, hashScaffoldManagedContent } from '../lib/app-scaffold.mjs';
import { appScaffoldVersions, initAppScaffold, resolveAppCreatePlan } from '../lib/index.mjs';
import { handleNimiWebCoordination } from '../lib/web-coordination.mjs';
import { isWebCoordinationPath, readWebDevelopment, webOriginGuard } from '../lib/web-development.mjs';

const versions = appScaffoldVersions();
const snapshot = () => buildAppScaffoldSnapshot({
  profile: 'standalone',
  carriers: ['web'],
  versions,
  appId: 'unit.web',
  appTitle: 'Unit Web',
});

test('first init previews the hosted workflow and preserves a conflicting publisher file', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-web-init-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of snapshot().createFiles) {
    const out = path.join(root, file.path);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, file.content);
  }
  const file = path.join(root, 'nimi.app.yaml');
  const manifest = yaml(readFileSync(file, 'utf8'));
  manifest.public_slug = 'unit';
  Object.assign(manifest.local_development.web, {
    origin: 'https://unit.example.test',
    redirect_uri: 'https://unit.example.test/',
    client_id: 'unit.web.dev',
  });
  writeFileSync(file, stringifyYaml(manifest));
  const workflow = '.github/workflows/nimi-web-release.yml';
  const plan = initAppScaffold(root, { dryRun: true });
  assert.ok(plan.changes.some((change) => change.path === workflow && change.action === 'create'));
  const target = path.join(root, workflow);
  assert.equal(existsSync(target), false);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, 'publisher workflow');
  assert.throws(() => initAppScaffold(root, { dryRun: true }), /workflow collision/);
  assert.equal(readFileSync(target, 'utf8'), 'publisher workflow');
});

test('Web scaffold produces minimal <10-file @nimiplatform/app-shell starter without native shells or Kit', () => {
  const output = snapshot();
  assert.ok(output.createFiles.length < 10, `expected <10 files, got ${output.createFiles.length}`);
  const pkg = JSON.parse(output.filesByPath.get('package.json').content);
  assert.deepEqual(output.lock.carriers, ['web']);
  assert.equal(output.files.some((file) => /^(src-electron|src-tauri)\//u.test(file.path)), false);
  assert.equal(output.files.some((file) => file.path === '.nimi/app-scaffold/intent.json'), false);
  assert.equal(pkg.devDependencies.electron, undefined);
  assert.equal(pkg.dependencies['@nimiplatform/kit'], undefined);
  assert.equal(pkg.dependencies['@nimiplatform/app-shell'], versions.appShellVersion);
  assert.equal(pkg.scripts.dev, 'nimi-app dev --platform web');

  const webMain = output.filesByPath.get('src/main.ts').content;
  const webVite = output.filesByPath.get('vite.config.ts').content;
  assert.match(webMain, /waitForNimiShell/);
  assert.doesNotMatch(webMain, /@nimiplatform\/app-shell\/runtime/);
  assert.match(webVite, /nimiAppVitePlugin/);
});

test('create rejects invalid carriers, retired --platform, and retired --features before writing files', () => {
  assert.throws(() => resolveAppCreatePlan(os.tmpdir(), { appId: 'unit.unavailable', carrier: 'bogus' }), /Unsupported App carrier/u);
  assert.throws(() => resolveAppCreatePlan(os.tmpdir(), { appId: 'unit.web', platform: 'web' }), /--platform is retired/u);
  assert.throws(() => resolveAppCreatePlan(os.tmpdir(), { appId: 'unit.web', features: 'studio-create' }), /--features is retired/u);
});

test('Web source config binds HTTPS callback and prevents credential-cookie sharing', () => {
  const manifest = yaml(snapshot().filesByPath.get('nimi.app.yaml').content);
  assert.throws(() => readWebDevelopment(manifest), /Configure the exact registered official/);
  Object.assign(manifest.local_development.web, {
    origin: 'https://127.0.0.1:4499',
    redirect_uri: 'https://127.0.0.1:4499/',
    client_id: 'unit.web',
  });
  const web = readWebDevelopment(manifest);
  assert.equal(web.config.appId, 'unit.web');
  assert.equal(web.config.realmBaseUrl, web.site.origin);
  assert.throws(() => readWebDevelopment({ ...manifest, local_development: { web: { ...manifest.local_development.web, redirect_uri: 'https://other.example/' } } }), /callback/u);
  assert.throws(() => readWebDevelopment({ ...manifest, local_development: { web: { ...manifest.local_development.web, origin: 'https://nimi.ai', redirect_uri: 'https://nimi.ai/callback' } } }), /different hostnames/u);
  assert.equal(isWebCoordinationPath('GET', '/api/runtime-access/context'), true);
  assert.equal(isWebCoordinationPath('POST', '/api/runtime-access/context/end'), true);
  assert.equal(isWebCoordinationPath('GET', '/api/auth/runtime-clients/unit.web'), true);
  assert.equal(isWebCoordinationPath('GET', '/api/runtime-access/context/ai'), false);
  assert.equal(isWebCoordinationPath('POST', '/api/runtime-access/context'), false);
  let code;
  let next = 0;
  webOriginGuard(web.site)(
    { method: 'POST', headers: { host: web.site.host }, url: '/api/auth/runtime-clients/authorize' },
    { writeHead(value) { code = value; }, end() {} },
    () => { next += 1; },
  );
  assert.equal(code, 404);
  assert.equal(next, 0);
});

test('Web release builds require an explicit deployed source and embed its same-origin coordination URL', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-web-release-'));
  try {
    writeFileSync(path.join(root, 'nimi.app.yaml'), snapshot().filesByPath.get('nimi.app.yaml').content);
    writeFileSync(path.join(root, 'package.json'), snapshot().filesByPath.get('package.json').content);
    writeFileSync(
      path.join(root, 'pnpm-lock.yaml'),
      JSON.stringify({
        lockfileVersion: '9.0',
        importers: {
          '.': {
            dependencies: {
              '@nimiplatform/sdk': { specifier: '^0.24.0-rc.20', version: '0.24.0-rc.20' },
              '@nimiplatform/app-shell': { specifier: '^0.24.0-rc.32', version: '0.24.0-rc.32' },
            },
          },
        },
      }),
    );
    const options = { root, serve: false, release: true };
    const env = {
      NIMI_WEB_ORIGIN: 'https://app.example',
      NIMI_WEB_REDIRECT_URI: 'https://app.example/callback',
      NIMI_WEB_CLIENT_ID: 'unit.web.release',
      NIMI_WEB_REALM_ENVIRONMENT_ID: 'production',
      NIMI_WEB_OFFICIAL_WEB_URL: 'https://account.example',
    };
    await assert.rejects(() => webPluginConfig({ ...options, env: {} }), /NIMI_WEB_ORIGIN/u);
    await assert.rejects(() => webPluginConfig({ ...options, env, serve: true }), /requires a build/u);
    await assert.rejects(() => webPluginConfig({ ...options, env: { ...env, NIMI_WEB_OFFICIAL_WEB_URL: 'http://localhost:3000' } }), /HTTPS/u);
    await assert.rejects(() => webPluginConfig({ ...options, env: { ...env, NIMI_WEB_REDIRECT_URI: 'https://other.example/callback' } }), /callback/u);
    assert.deepEqual(JSON.parse((await webPluginConfig({ ...options, env })).define.__NIMI_APP_WEB_CONFIG__), {
      appId: 'unit.web',
      credentialMode: 'same-origin-cookie',
      clientId: 'unit.web.release',
      realmEnvironmentId: 'production',
      officialWebBaseUrl: 'https://account.example',
      realmBaseUrl: 'https://app.example',
      redirectUri: 'https://app.example/callback',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Pages coordination forwards only same-origin allowlisted calls without cookies or upstream redirects', async (t) => {
  const env = { NIMI_WEB_ORIGIN: 'https://app.example', NIMI_REALM_URL: 'https://realm.example' };
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('{"ok":true}', {
    headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'account=example' },
  }));
  const invoke = (reqPath, options) => handleNimiWebCoordination({ request: new Request(new URL(reqPath, env.NIMI_WEB_ORIGIN), options), env });
  assert.equal((await invoke('/api/runtime-access/context', { headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await invoke('/api/auth/login', { method: 'POST' })).status, 404);
  assert.equal(upstream.mock.callCount(), 0);
  const result = await invoke('/api/runtime-access/context?current=1', {
    headers: { Authorization: 'Bearer context', Cookie: 'account=example', Origin: env.NIMI_WEB_ORIGIN },
  });
  assert.equal(await result.text(), '{"ok":true}');
  assert.equal(result.headers.get('set-cookie'), null);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const [target, options] = upstream.mock.calls[0].arguments;
  assert.equal(target.href, 'https://realm.example/api/runtime-access/context?current=1');
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers.get('authorization'), 'Bearer context');
  assert.equal(options.headers.get('cookie'), null);
  let forwardedBody;
  upstream.mock.mockImplementation(async (url, init) => {
    forwardedBody = await new Request(url, init).text();
    return new Response(null, { status: 204 });
  });
  const submission = '{"example":"coordination"}';
  assert.equal((await invoke('/api/runtime-access/connections', { method: 'POST', body: submission })).status, 204);
  assert.equal(forwardedBody, submission);
  upstream.mock.mockImplementation(async () => Response.redirect('https://other.example/'));
  assert.equal((await invoke('/api/runtime-access/context')).status, 502);
});

test('Web cookie exchange returns verified context, clears cookie on end/401, and allows localhost port overwrite', async (t) => {
  const site = 'https://app.example';
  const env = {
    NIMI_WEB_ORIGIN: site,
    NIMI_REALM_URL: 'https://realm.example',
    NIMI_WEB_CLIENT_ID: 'unit.web',
    NIMI_WEB_APP_ID: 'unit.app',
    NIMI_WEB_REDIRECT_URI: `${site}/login`,
    NIMI_WEB_REALM_ENVIRONMENT_ID: 'local',
  };
  const credential = 'x'.repeat(43);
  const source = { role: 'app', kind: 'web', origin: site, redirectUri: `${site}/login`, appId: 'unit.app', clientId: 'unit.web', sourceRevision: 1 };
  const identity = {
    appId: source.appId,
    clientId: source.clientId,
    accountId: 'account',
    displayName: 'User',
    contextId: 'issued',
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    realmEnvironmentId: 'local',
  };
  let ownerApprovedBindingId;
  let paused = false;
  let invalidContextReply = false;
  let pollLimited = false;
  let previousEndStatus = 200;
  let previousEndReason;
  const previousToken = 'y'.repeat(43);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const req = new Request(url, init);
    calls.push({ path: url.pathname, body: await req.text() });
    assert.equal(req.headers.get('cookie'), null);
    assert.equal(req.headers.get('origin'), site);
    if (url.pathname.endsWith('/token')) {
      assert.equal(req.headers.get('authorization'), null);
      return Response.json({ ...identity, contextToken: credential });
    }
    if (url.pathname.endsWith('/context/end') && req.headers.get('authorization') === `Bearer ${previousToken}`) {
      return Response.json({ ended: previousEndStatus === 200, reasonCode: previousEndReason }, { status: previousEndStatus });
    }
    assert.equal(req.headers.get('authorization'), `Bearer ${credential}`);
    if (pollLimited && url.pathname.endsWith('/connections/abc')) {
      return Response.json({ reasonCode: 'AUTH_RATE_LIMITED' }, {
        status: 429,
        headers: { 'Retry-After': '12', 'Set-Cookie': 'account=private', 'X-Private-Header': 'private' },
      });
    }
    if (url.pathname.endsWith('/context')) {
      if (invalidContextReply) return Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 });
      return paused
        ? Response.json({ reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' }, { status: 403 })
        : Response.json({
            ...identity,
            ...(ownerApprovedBindingId !== undefined ? { ownerApprovedBindingId } : {}),
            source,
            primary: null,
            stunUrls: [],
            contextToken: credential,
          });
    }
    if (invalidContextReply && url.pathname.includes('/connections')) {
      return Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 });
    }
    if (invalidContextReply && url.pathname.endsWith('/context/end')) {
      return Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 });
    }
    return Response.json({ ended: true }, { headers: { 'Set-Cookie': 'account=unexpected' } });
  });
  const broker = (route, method = 'GET', headers = {}, body) => handleNimiWebCoordination({
    env,
    request: new Request(`${site}/api/runtime-access/browser/v1/${route}`, {
      method,
      headers: { 'Sec-Fetch-Site': 'same-origin', ...(method === 'POST' ? { Origin: site } : {}), ...headers },
      body,
    }),
  });
  const exchange = (headers = {}) => broker('token', 'POST', headers, JSON.stringify({
    clientId: source.clientId, redirectUri: source.redirectUri, authorizationCode: 'one-time', codeVerifier: 'pkce',
  }));

  assert.equal((await broker('token', 'POST', { Origin: 'https://foreign.example' }, '{}')).status, 403);
  assert.equal((await broker('context', 'GET', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await broker('context', 'GET', { Authorization: 'Bearer unused' })).status, 403);
  assert.equal((await broker('context?x=1')).status, 400);
  const anon = await broker('context');
  assert.equal(anon.status, 401);
  assert.equal(anon.headers.get('set-cookie'), null);

  const issued = await exchange();
  assert.deepEqual(await issued.json(), { ...identity, ownerApprovedBindingId: null, source, primary: null, stunUrls: [] });
  const setCookie = issued.headers.get('set-cookie');
  assert.deepEqual(setCookie.split('; ').slice(1), ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict', `Expires=${new Date(identity.expiresAt).toUTCString()}`]);
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie.startsWith('__Host-nimi_rc='));
  const session = { Cookie: `extra=private; ${cookie}` };
  const bound = { ...session, 'X-Nimi-Expected-Context-Id': identity.contextId };

  const restored = await broker('context', 'GET', session);
  assert.equal(restored.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await restored.json(), { ...identity, ownerApprovedBindingId: null, source, primary: null, stunUrls: [] });

  // Preserves explicit ownerApprovedBindingId from Realm coordination context on both restore and exchange.
  ownerApprovedBindingId = 'binding-owner-1';
  const restoredApproved = await broker('context', 'GET', session);
  assert.equal(restoredApproved.status, 200);
  assert.deepEqual(await restoredApproved.json(), {
    ...identity,
    ownerApprovedBindingId: 'binding-owner-1',
    source,
    primary: null,
    stunUrls: [],
  });
  const issuedApproved = await exchange();
  assert.equal(issuedApproved.status, 200);
  assert.equal((await issuedApproved.json()).ownerApprovedBindingId, 'binding-owner-1');
  ownerApprovedBindingId = undefined;
  const dup = await broker('context', 'GET', { Cookie: `${cookie}; ${cookie}` });
  assert.equal(dup.status, 401);
  assert.match(dup.headers.get('set-cookie'), /^__Host-nimi_rc=; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=0;/);

  const before = calls.length;
  assert.equal((await broker('connections', 'POST', session, '{}')).status, 400);
  for (const [method, route] of [['POST', 'context/end'], ['POST', 'connections'], ['GET', 'connections/abc'], ['GET', 'context']]) {
    const stale = await broker(route, method, { ...bound, 'X-Nimi-Expected-Context-Id': 'previous' });
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' });
    assert.equal(stale.headers.get('set-cookie'), null);
  }
  assert.equal(calls.length, before);

  const offer = JSON.stringify({ bindingId: 'pc', offerSdp: 'offer' });
  assert.equal((await broker('connections', 'POST', bound, offer)).status, 200);
  assert.equal((await broker('connections/abc', 'GET', bound)).status, 200);
  pollLimited = true;
  const limited = await broker('connections/abc', 'GET', bound);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '12');
  assert.equal(limited.headers.get('set-cookie'), null);
  assert.equal(limited.headers.get('x-private-header'), null);
  pollLimited = false;

  invalidContextReply = true;
  const boundInvalid = await broker('context', 'GET', bound);
  assert.equal(boundInvalid.status, 401);
  assert.deepEqual(await boundInvalid.json(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.equal(boundInvalid.headers.get('set-cookie'), null);

  const boundConnInvalid = await broker('connections', 'POST', bound, offer);
  assert.equal(boundConnInvalid.status, 401);
  assert.equal(boundConnInvalid.headers.get('set-cookie'), null);

  const unboundInvalid = await broker('context', 'GET', session);
  assert.equal(unboundInvalid.status, 401);
  assert.match(unboundInvalid.headers.get('set-cookie'), /^__Host-nimi_rc=; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=0;/);

  const endedInvalid = await broker('context/end', 'POST', bound);
  assert.equal(endedInvalid.status, 401);
  assert.match(endedInvalid.headers.get('set-cookie'), /^__Host-nimi_rc=; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=0;/);
  invalidContextReply = false;

  paused = true;
  const pausedRes = await broker('context', 'GET', session);
  assert.equal(pausedRes.status, 403);
  assert.equal(pausedRes.headers.get('set-cookie'), null);
  const ended = await broker('context/end', 'POST', bound);
  assert.equal(ended.status, 200);
  assert.match(ended.headers.get('set-cookie'), /^__Host-nimi_rc=; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=0;/);
  paused = false;

  const previous = { Cookie: `__Host-nimi_rc=${[site, env.NIMI_REALM_URL, source.clientId, 'old-context', previousToken].join('|')}` };
  const otherPort = { Cookie: previous.Cookie.replace(`${site}|`, `${site}:444|`) };
  const beforeForeign = calls.length;
  const foreignProbe = await broker('context', 'GET', otherPort);
  assert.equal(foreignProbe.status, 401);
  assert.equal(foreignProbe.headers.get('set-cookie'), null);
  assert.equal((await broker('context', 'GET', { ...otherPort, 'X-Nimi-Expected-Context-Id': 'old-context' })).status, 409);
  assert.equal((await broker('context/end', 'POST', { ...otherPort, 'X-Nimi-Expected-Context-Id': 'old-context' })).status, 409);
  assert.equal(calls.length, beforeForeign);
  const overwritten = await exchange(otherPort);
  assert.equal(overwritten.status, 200);
  assert.equal(overwritten.headers.get('set-cookie'), setCookie);
  assert.equal(calls.slice(beforeForeign).some((call) => call.path.endsWith('/context/end')), false);

  const replacement = await exchange(previous);
  assert.equal(replacement.headers.get('set-cookie'), setCookie);
  assert.equal(calls.at(-1).path, '/api/runtime-access/context/end');
  previousEndStatus = 502;
  const failedReplacement = await exchange(previous);
  assert.equal(failedReplacement.status, 502);
  assert.equal(failedReplacement.headers.get('set-cookie'), null);
  previousEndStatus = 401;
  previousEndReason = 'RUNTIME_CLIENT_CONTEXT_INVALID';
  assert.equal((await exchange(previous)).headers.get('set-cookie'), setCookie);
  source.role = 'official_manager';
  const denied = await exchange();
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('set-cookie'), null);
});

test('development Vite middleware applies the same cookie protocol before serving local assets', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-vite-broker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let vite;
  const dev = createServer((req, res) => vite.middlewares(req, res));
  await new Promise((resolve) => dev.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => dev.close(resolve)));
  const app = `https://127.0.0.1:${dev.address().port}`;
  const origin = `http://127.0.0.1:${dev.address().port}`;
  const realm = createServer((req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.origin, app);
    const identity = {
      contextId: 'issued', appId: 'unit.web', clientId: 'unit.dev', realmEnvironmentId: 'local',
      accountId: 'alice', displayName: 'Alice', expiresAt: '2099-01-02T00:00:00.000Z',
    };
    const source = { kind: 'web', role: 'app', redirectUri: `${app}/`, origin: app, appId: 'unit.web', clientId: 'unit.dev', sourceRevision: 1 };
    const token = 'Z'.repeat(43);
    const result = req.url.endsWith('/token') ? { ...identity, contextToken: token } : { ...identity, source, primary: null, stunUrls: [] };
    if (!req.url.endsWith('/token')) assert.equal(req.headers.authorization, `Bearer ${token}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result));
  });
  await new Promise((resolve) => realm.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => realm.close(resolve)));
  const manifest = {
    schema_version: 2,
    app_id: 'unit.web',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    locales: { en: { display_name: 'Unit Web', summary: '' } },
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: { web: { command: 'pnpm run dev', local: { origin: app, redirect_uri: `${app}/`, client_id: 'unit.dev' } } },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
  writeFileSync(path.join(root, 'test-tls-input'), 'unused in middleware mode');
  mkdirSync(path.join(root, '.nimi/local'), { recursive: true });
  mkdirSync(path.join(root, 'public/.local'), { recursive: true });
  writeFileSync(path.join(root, '.nimi/local/session.txt'), 'private fixture');
  writeFileSync(path.join(root, 'public/.local/session.txt'), 'private fixture');
  writeFileSync(path.join(root, 'public/asset.js'), 'static');
  const config = await webPluginConfig({
    root,
    credentialMode: 'same-origin-cookie',
    env: {
      NIMI_DEV_REALM: 'local',
      NIMI_DEV_REALM_URL: `http://127.0.0.1:${realm.address().port}`,
      NIMI_DEV_REALM_ENVIRONMENT_ID: 'local',
      NIMI_WEB_TLS_KEY: 'test-tls-input',
      NIMI_WEB_TLS_CERT: 'test-tls-input',
    },
  });
  let staticCookie;
  vite = await createViteServer({
    ...config,
    root,
    configFile: false,
    logLevel: 'silent',
    server: { ...config.server, middlewareMode: true, hmr: false, https: undefined },
    plugins: [...config.plugins, {
      name: 'observe-static-request',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === '/asset.js') staticCookie = req.headers.cookie;
          next();
        });
      },
    }],
  });
  t.after(() => vite.close());
  const headers = { 'Sec-Fetch-Site': 'same-origin' };
  const token = await fetch(`${origin}/api/runtime-access/browser/v1/token`, {
    method: 'POST',
    headers: { ...headers, Origin: app },
    body: JSON.stringify({ clientId: 'unit.dev', redirectUri: `${app}/`, authorizationCode: 'once', codeVerifier: 'verifier' }),
  });
  assert.equal(token.status, 200);
  const issued = await token.json();
  assert.equal(issued.contextToken, undefined);
  assert.equal(issued.source.clientId, 'unit.dev');
  const cookie = token.headers.get('set-cookie').split(';')[0];
  const session = { ...headers, Cookie: cookie };
  const restore = await fetch(`${origin}/api/runtime-access/browser/v1/context`, { headers: session });
  assert.equal((await restore.json()).accountId, 'alice');
  assert.equal(await (await fetch(`${origin}/asset.js`, { headers: session })).text(), 'static');
  assert.equal(staticCookie, undefined);
  for (const target of ['/.nimi/local/session.txt', '/.local/session.txt', `/@fs/${root.split(path.sep).join('/')}/.nimi/local/session.txt?raw`, '/test-tls-input', '/.env']) {
    const denied = await fetch(origin + target, { headers: session });
    assert.equal(denied.status, 403, target);
    assert.doesNotMatch(await denied.text(), /private fixture|PRIVATE_TEST=fixture|unused in middleware mode/);
  }
  assert.equal((await fetch(`${origin}/api/account`, { headers: session })).status, 404);
});

test('Web lifecycle validates its real command and delegates build to dist/renderer', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-web-unit-'));
  try {
    const output = snapshot();
    for (const file of output.files) {
      const target = path.join(root, file.path);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, file.content);
    }
    const manifest = yaml(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'));
    Object.assign(manifest.local_development.web, {
      origin: 'https://app.example',
      redirect_uri: 'https://app.example/callback',
      client_id: 'unit.web',
    });
    writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    validateAppProjectInputs(root, manifest, pkg, true);
    let calls = 0;
    const result = await buildAppProject(root, { json: true }, {
      runAppCommand(target, command, runOpts) {
        calls += 1;
        assert.equal(target, root);
        assert.equal(command, 'pnpm run build');
        assert.equal(runOpts?.env?.NIMI_APP_CARRIER, 'web');
        mkdirSync(path.join(root, 'dist', 'renderer'), { recursive: true });
        writeFileSync(path.join(root, 'dist', 'renderer', 'index.html'), '<html>unit fixture</html>');
        return { status: 0 };
      },
    });
    assert.equal(result.target, 'web');
    assert.equal(calls, 1);
    await assert.rejects(() => buildAppProject(root, { production: true }, {}), /Web release/u);
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});

test('Web connection inputs and v2 author fields are editable while App identity and carriers remain managed', () => {
  const output = snapshot();
  const source = output.filesByPath.get('nimi.app.yaml').content;
  const manifest = yaml(source);
  manifest.local_development.web.origin = 'https://work.example';
  manifest.local_development.web.redirect_uri = 'https://work.example/callback';
  manifest.local_development.web.client_id = 'unit.web.reviewed';
  manifest.surface_tone = 'dark';
  manifest.routing_mode = 'spa';
  manifest.ai_slots.push({ slot_id: 'embed', capability_contract: 'text.embed' });
  readWebDevelopment(manifest);
  assert.equal(hashScaffoldManagedContent('nimi.app.yaml', stringifyYaml(manifest)), hashScaffoldManagedContent('nimi.app.yaml', source));
  manifest.app_id = 'another.app';
  assert.notEqual(hashScaffoldManagedContent('nimi.app.yaml', stringifyYaml(manifest)), hashScaffoldManagedContent('nimi.app.yaml', source));
});

test('standalone Vite plugin injects #nimi-shell-bootstrap and emits standalone shell.js in build and serves /__nimi/shell/dev/shell.js in serve', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-standalone-web-shell-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const writeFakeAppShell = (dir) => {
    const pkgDir = path.join(dir, 'node_modules', '@nimiplatform', 'app-shell');
    mkdirSync(path.join(pkgDir, 'dist', 'browser'), { recursive: true });
    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: '@nimiplatform/app-shell',
      version: '0.24.0-rc.32',
      type: 'module',
      exports: {
        '.': { import: './dist/index.js', default: './dist/index.js' },
      },
    }));
    writeFileSync(path.join(pkgDir, 'dist', 'index.js'), 'export const waitForNimiShell = async () => null;\n');
    writeFileSync(path.join(pkgDir, 'dist', 'browser', 'shell.js'), 'export const nimiStandaloneShell = true;\n');
    writeFileSync(path.join(pkgDir, 'dist', 'browser', 'agent-center.js'), 'export const mount = () => {};\n');
    writeFileSync(path.join(pkgDir, 'dist', 'browser', 'shell-preload.js'), 'globalThis.__NIMI_STANDALONE_PRELOAD__ = true;\n');
  };

  writeFakeAppShell(root);
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'standalone-web', version: '1.0.0', private: true }));
  writeFileSync(path.join(root, 'pnpm-lock.yaml'), JSON.stringify({
    lockfileVersion: '9.0',
    importers: {
      '.': {
        dependencies: {
          '@nimiplatform/sdk': { specifier: '^0.24.0-rc.20', version: '0.24.0-rc.20' },
          '@nimiplatform/app-shell': { specifier: '^0.24.0-rc.32', version: '0.24.0-rc.32' },
        },
      },
    },
  }));
  writeFileSync(path.join(root, 'index.html'), '<!doctype html><html><head><title>Standalone</title></head><body><div id="root"></div><script type="module" src="/src/main.js"></script></body></html>');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'main.js'), 'console.log("standalone-app");\n');

  const manifest = {
    schema_version: 2,
    app_id: 'unit.standalone',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    locales: { en: { display_name: 'Standalone App', summary: 'Standalone web app' } },
    surface_tone: 'auto',
    access_mode: 'auth-required',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: {
      web: {
        command: 'pnpm run dev:web',
        local: {
          origin: 'https://standalone.localhost:4479',
          redirect_uri: 'https://standalone.localhost:4479/',
          client_id: 'unit.standalone.web.dev',
          realm_environment_id: 'dev',
          realm_url: 'http://127.0.0.1:3002',
          official_web_url: 'http://localhost:3000',
        },
      },
    },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));

  // 1. Standalone dev build (`!serve`, `release: false`) with relative `base: './'` (matches Zhiyu).
  const devBuildCfg = await webPluginConfig({
    root,
    serve: false,
    release: false,
    credentialMode: 'same-origin-cookie',
    env: { NIMI_DEV_REALM: 'local' },
  });
  await viteBuild({
    ...devBuildCfg,
    root,
    base: './',
    configFile: false,
    logLevel: 'silent',
    build: { outDir: 'dist-web-dev', emptyOutDir: true },
  });
  const devOutHtml = readFileSync(path.join(root, 'dist-web-dev', 'index.html'), 'utf8');
  assert.ok(devOutHtml.includes('id="nimi-shell-bootstrap"'));
  assert.ok(devOutHtml.includes('<script type="module" src="./__nimi/shell/standalone/shell.js"></script>'));
  assert.equal(devOutHtml.includes('shell-preload.js'), false);
  const devBootstrapMatch = /<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(devOutHtml);
  assert.ok(devBootstrapMatch);
  const devBootstrap = JSON.parse(devBootstrapMatch[1]);
  assert.equal(devBootstrap.appId, 'unit.standalone');
  assert.equal(devBootstrap.clientId, 'unit.standalone.web.dev');
  assert.equal(devBootstrap.carrier, 'hosted-web');
  assert.equal(devBootstrap.realmBaseUrl, 'https://standalone.localhost:4479');
  assert.ok(existsSync(path.join(root, 'dist-web-dev', '__nimi', 'shell', 'standalone', 'shell.js')));
  assert.equal(existsSync(path.join(root, 'dist-web-dev', '__nimi', 'shell', 'standalone', 'agent-center.js')), false);
  assert.ok(readFileSync(path.join(root, 'dist-web-dev', '__nimi', 'shell', 'standalone', 'shell.js'), 'utf8').includes('nimiStandaloneShell'));

  // 2. Standalone release build (`!serve`, `release: true`, `base: '/'`) with pc-app-tunnel emits both shell.js & shell-preload.js.
  const tunnelManifest = {
    ...manifest,
    app_access: ['runtime.consume', 'remote.tunnel', 'agent.local', 'agent.configure'],
    remote_access: { mode: 'pc-app-tunnel', routes: [{ path: '/api/items', methods: ['GET'] }] },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(tunnelManifest));
  const releaseCfg = await webPluginConfig({
    root,
    serve: false,
    release: true,
    credentialMode: 'same-origin-cookie',
    env: {
      NIMI_WEB_ORIGIN: 'https://standalone.example',
      NIMI_WEB_REDIRECT_URI: 'https://standalone.example/',
      NIMI_WEB_CLIENT_ID: 'unit.standalone.web',
      NIMI_WEB_REALM_ENVIRONMENT_ID: 'production',
      NIMI_WEB_OFFICIAL_WEB_URL: 'https://nimi.ai',
    },
  });
  await viteBuild({
    ...releaseCfg,
    root,
    base: '/',
    configFile: false,
    logLevel: 'silent',
    build: { outDir: 'dist-web-release', emptyOutDir: true },
  });
  const relHtml = readFileSync(path.join(root, 'dist-web-release', 'index.html'), 'utf8');
  assert.ok(relHtml.includes('id="nimi-shell-bootstrap"'));
  assert.ok(relHtml.includes('<script src="/__nimi/shell/standalone/shell-preload.js"></script>'));
  assert.ok(relHtml.includes('<script type="module" src="/__nimi/shell/standalone/shell.js"></script>'));
  assert.ok(existsSync(path.join(root, 'dist-web-release', '__nimi', 'shell', 'standalone', 'shell.js')));
  assert.ok(existsSync(path.join(root, 'dist-web-release', '__nimi', 'shell', 'standalone', 'agent-center.js')));
  assert.equal(relHtml.includes('agent-center.js'), false);
  assert.ok(existsSync(path.join(root, 'dist-web-release', '__nimi', 'shell', 'standalone', 'shell-preload.js')));

  // 3. Dev serve mode (`NIMI_WEB_LOCAL_DEV=1`) serves /__nimi/shell/dev/shell.js, rejects /__nimi/tunnel-sw.js, and injects dev bootstrap.
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
  let vite;
  const httpServer = createServer((req, res) => vite.middlewares(req, res));
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => httpServer.close(resolve)));
  const port = httpServer.address().port;
  const localCfg = await webPluginConfig({
    root,
    serve: true,
    release: false,
    credentialMode: 'same-origin-cookie',
    env: {
      NIMI_WEB_LOCAL_DEV: '1',
      NIMI_WEB_LOCAL_DEV_PORT: String(port),
      NIMI_WEB_LOCAL_DEV_RUN_ID: 'dev-run-shell-test',
    },
  });
  const localWebConfig = JSON.parse(localCfg.define.__NIMI_APP_WEB_CONFIG__);
  const siteHost = new URL(localWebConfig.realmBaseUrl).host;
  vite = await createViteServer({
    ...localCfg,
    root,
    configFile: false,
    logLevel: 'silent',
    server: { ...localCfg.server, middlewareMode: true, hmr: false },
  });
  t.after(() => vite.close());

  const sendLocalHttp = (reqPath) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: reqPath, headers: { Host: siteHost } }, (res) => {
      const chunks = [];
      res.on('error', reject);
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end();
  });

  const shellAssetRes = await sendLocalHttp('/__nimi/shell/dev/shell.js');
  assert.equal(shellAssetRes.status, 200);
  assert.equal(shellAssetRes.headers['x-nimi-shell-version'], 'dev');
  assert.ok(shellAssetRes.text.includes('nimiStandaloneShell'));

  const agentAsset = await sendLocalHttp('/__nimi/shell/dev/agent-center.js');
  assert.equal(agentAsset.status, 200);
  assert.ok(agentAsset.text.includes('export const mount'));
  assert.equal((await sendLocalHttp('/__nimi/shell/dev/unknown.js')).status, 404);
  const swRes = await sendLocalHttp('/__nimi/tunnel-sw.js');
  assert.equal(swRes.status, 404);

  const htmlTransformed = await vite.transformIndexHtml('/', readFileSync(path.join(root, 'index.html'), 'utf8'));
  assert.ok(htmlTransformed.includes('id="nimi-shell-bootstrap"'));
  assert.ok(htmlTransformed.includes('<script type="module" src="/__nimi/shell/dev/shell.js"></script>'));
  const servedBootstrapMatch = /<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(htmlTransformed);
  assert.ok(servedBootstrapMatch);
  const servedBootstrap = JSON.parse(servedBootstrapMatch[1]);
  assert.equal(servedBootstrap.localDev, true);
  assert.equal(servedBootstrap.shellVersion, 'dev');
  assert.equal(servedBootstrap.carrier, 'hosted-web');

  // 4. Realm dev serve mode (HTTPS middleware path) also serves /__nimi/shell/dev/shell.js and injects dev bootstrap.
  writeFileSync(path.join(root, 'test-tls'), 'unused in middleware mode');
  let realmVite;
  const realmHttpServer = createServer((req, res) => realmVite.middlewares(req, res));
  await new Promise((resolve) => realmHttpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => realmHttpServer.close(resolve)));
  const realmPort = realmHttpServer.address().port;
  const realmSiteOrigin = `https://127.0.0.1:${realmPort}`;
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml({
    ...manifest,
    local_development: {
      web: {
        command: 'pnpm run dev:web',
        local: {
          origin: realmSiteOrigin,
          redirect_uri: `${realmSiteOrigin}/`,
          client_id: 'unit.standalone.web.dev',
          realm_environment_id: 'dev',
          realm_url: 'http://127.0.0.1:3002',
          official_web_url: 'http://localhost:3000',
        },
      },
    },
  }));
  const realmDevCfg = await webPluginConfig({
    root,
    serve: true,
    release: false,
    credentialMode: 'same-origin-cookie',
    env: {
      NIMI_DEV_REALM: 'local',
      NIMI_WEB_TLS_KEY: 'test-tls',
      NIMI_WEB_TLS_CERT: 'test-tls',
    },
  });
  realmVite = await createViteServer({
    ...realmDevCfg,
    root,
    configFile: false,
    logLevel: 'silent',
    server: { ...realmDevCfg.server, middlewareMode: true, hmr: false, https: undefined },
  });
  t.after(() => realmVite.close());
  const realmShellRes = await fetch(`http://127.0.0.1:${realmPort}/__nimi/shell/dev/shell.js`);
  assert.equal(realmShellRes.status, 200);
  assert.equal(realmShellRes.headers.get('x-nimi-shell-version'), 'dev');
  assert.ok((await realmShellRes.text()).includes('nimiStandaloneShell'));
  assert.equal((await fetch(`http://127.0.0.1:${realmPort}/__nimi/tunnel-sw.js`)).status, 404);
  const realmHtml = await realmVite.transformIndexHtml('/', readFileSync(path.join(root, 'index.html'), 'utf8'));
  assert.ok(realmHtml.includes('id="nimi-shell-bootstrap"'));
  assert.ok(realmHtml.includes('<script type="module" src="/__nimi/shell/dev/shell.js"></script>'));
});

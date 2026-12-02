import { createNimiAppRecordStore } from '../../kit/dist/core/app-record-storage.js';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { createServer } from 'node:http';
import { createServer as createViteServer } from 'vite';
import vm from 'node:vm';
import ts from 'typescript';
import { parse as yaml, stringify as stringifyYaml } from 'yaml';
import { buildAppScaffoldSnapshot, buildAppScaffoldSnapshotFromIntent, hashScaffoldManagedContent } from '../lib/app-scaffold.mjs';
import { appScaffoldVersions, initAppScaffold, resolveAppCreatePlan } from '../lib/index.mjs';
import { readWebDevelopment, isWebCoordinationPath, nimiWebViteConfig, webOriginGuard } from '../lib/web-development.mjs';
import { handleNimiWebCoordination } from '../lib/web-coordination.mjs';
import { planManagedAppSync, validateAppProjectInputs } from '../lib/app-doctor-update.mjs';
import { buildAppProject } from '../lib/app-project-lifecycle.mjs';

const versions = appScaffoldVersions();
const snapshot = () => buildAppScaffoldSnapshot({ profile: 'standalone', platform: 'web', versions,
  appId: 'unit.web', appTitle: 'Unit Web', features: ['studio-create'] });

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
  Object.assign(manifest.local_development.web, { origin: 'https://unit.example.test', redirect_uri: 'https://unit.example.test/', client_id: 'unit.web.dev' });
  writeFileSync(file, stringifyYaml(manifest));
  const workflow = '.github/workflows/nimi-web-release.yml';
  const plan = initAppScaffold(root, { dryRun: true });
  assert.ok(plan.changes.some(change => change.path === workflow && change.action === 'create'));
  const target = path.join(root, workflow);
  assert.equal(existsSync(target), false);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, 'publisher workflow');
  assert.throws(() => initAppScaffold(root, { dryRun: true }), /workflow collision/);
  assert.equal(readFileSync(target, 'utf8'), 'publisher workflow');
});

test('Web scaffold preserves selected feature closure without native shells or dependencies', () => {
  const output = snapshot();
  const pkg = JSON.parse(output.filesByPath.get('package.json').content);
  assert.equal(output.lock.platform, 'web');
  assert.equal(output.files.some(file => /^(src-electron|src-tauri)\//u.test(file.path)), false);
  assert.equal(pkg.devDependencies.electron, undefined);
  assert.equal(pkg.devDependencies['@tauri-apps/cli'], undefined);
  assert.equal(pkg.scripts.dev, 'nimi-app dev --platform web');
  assert.equal(output.filesByPath.has('src/scaffold/generated/host-adapters.tsx'), true);
  const webMain = output.filesByPath.get('src/main.tsx').content;
  const webVite = output.filesByPath.get('vite.config.ts').content;
  assert.doesNotMatch(webMain, /^import\s+\{[^}]*\bApp\b[^}]*\}\s+from\s+['"]\.\/shell\/App\.js['"]/mu);
  assert.match(webMain, /React\.lazy\(\(\)\s*=>\s*import\(['"]\.\/shell\/App\.js['"]\)/u);
  assert.doesNotMatch(webMain, /<header\b|NimiAccountControl/u);
  assert.match(webMain, /retainWebView/u);
  assert.match(webMain, /webApp=\{\{\}\}/u);
  assert.match(webVite, /credentialMode:\s*'same-origin-cookie'/u);
  assert.deepEqual(output.lock.features, ['studio-create']);
  const intent = JSON.parse(output.filesByPath.get('.nimi/app-scaffold/intent.json').content);
  assert.deepEqual(buildAppScaffoldSnapshotFromIntent({ intent, versions }).lock, output.lock);
  const all = buildAppScaffoldSnapshot({ profile: 'standalone', platform: 'web', versions, appId: 'unit.web', appTitle: 'Unit', features: 'all' });
  assert.deepEqual(all.features, ['studio-create']);
});

test('sync hands an older Web product route to the App without replacing its edits', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-web-route-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = snapshot();
  for (const file of output.files) {
    const target = path.join(root, file.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, file.content);
  }
  const route = 'src/shell/routes/product-area.tsx';
  const lockPath = path.join(root, '.nimi/app-scaffold/lock.json');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const initial = lock.appOwnedInitialHashes[route];
  assert.ok(initial);
  delete lock.appOwnedInitialHashes[route];
  lock.managedFileHashes[route] = {
    class: 'scaffold-managed glue',
    sha256: hashScaffoldManagedContent(route, output.filesByPath.get(route).content),
  };
  lock.managedFileTaxonomy.appOwnedProductCode = lock.managedFileTaxonomy.appOwnedProductCode.filter(file => file !== route);
  lock.managedFileTaxonomy.scaffoldManagedGlue.push(route);
  writeFileSync(lockPath, JSON.stringify(lock));
  const authored = 'export function ProductArea() { return "My App"; }\n';
  writeFileSync(path.join(root, route), authored);
  const plan = planManagedAppSync(root, {}, versions);
  assert.equal(plan.planned.some(file => file.path === route), false);
  assert.deepEqual(plan.handovers.find(file => file.path === route), { path: route, owner: 'app', file: 'kept', earlierScaffoldContent: false });
  assert.equal(readFileSync(path.join(root, route), 'utf8'), authored);
});

test('create rejects unavailable platforms or features before writing a project', () => {
  assert.throws(() => resolveAppCreatePlan(os.tmpdir(), { appId: 'unit.unavailable', platform: 'mobile' }), /Unsupported App platform/u);
  assert.throws(() => buildAppScaffoldSnapshot({ profile: 'standalone', platform: 'web', versions, appId: 'unit.web', appTitle: 'Unit', features: ['studio-vision'] }), /feature|carrier/iu);
});

test('Web source config binds HTTPS callback and prevents credential-cookie sharing', () => {
  const manifest = yaml(snapshot().filesByPath.get('nimi.app.yaml').content);
  assert.throws(() => readWebDevelopment(manifest), /Configure the exact registered official/);
  Object.assign(manifest.local_development.web, { origin: 'https://127.0.0.1:4499', redirect_uri: 'https://127.0.0.1:4499/', client_id: 'unit.web' });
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
  let code, next = 0;
  webOriginGuard(web.site)({ method: 'POST', headers: { host: web.site.host }, url: '/api/auth/runtime-clients/authorize' }, { writeHead(value) { code = value; }, end() {} }, () => next++);
  assert.equal(code, 404); assert.equal(next, 0);
});

test('Web release builds require an explicit deployed source and embed its same-origin coordination URL', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-web-release-'));
  try {
    writeFileSync(path.join(root, 'nimi.app.yaml'), snapshot().filesByPath.get('nimi.app.yaml').content);
    const options = { root, serve: false, release: true };
    const env = {
      NIMI_WEB_ORIGIN: 'https://app.example',
      NIMI_WEB_REDIRECT_URI: 'https://app.example/callback',
      NIMI_WEB_CLIENT_ID: 'unit.web.release',
      NIMI_WEB_REALM_ENVIRONMENT_ID: 'production',
      NIMI_WEB_OFFICIAL_WEB_URL: 'https://account.example',
    };
    assert.throws(() => nimiWebViteConfig({ ...options, env: {} }), /NIMI_WEB_ORIGIN/u);
    assert.throws(() => nimiWebViteConfig({ ...options, env, serve: true }), /requires a build/u);
    assert.throws(() => nimiWebViteConfig({ ...options, env: { ...env, NIMI_WEB_OFFICIAL_WEB_URL: 'http://localhost:3000' } }), /HTTPS/u);
    assert.throws(() => nimiWebViteConfig({ ...options, env: { ...env, NIMI_WEB_REDIRECT_URI: 'https://other.example/callback' } }), /callback/u);
    assert.deepEqual(JSON.parse(nimiWebViteConfig({ ...options, env }).define.__NIMI_APP_WEB_CONFIG__), {
      appId: 'unit.web', clientId: 'unit.web.release', realmEnvironmentId: 'production',
      officialWebBaseUrl: 'https://account.example', realmBaseUrl: 'https://app.example', redirectUri: 'https://app.example/callback',
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Pages coordination forwards only same-origin allowlisted calls without cookies or upstream redirects', async t => {
  const env = { NIMI_WEB_ORIGIN: 'https://app.example', NIMI_REALM_URL: 'https://realm.example' };
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('{"ok":true}', {
    headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'account=example' },
  }));
  const invoke = (path, options) => handleNimiWebCoordination({ request: new Request(new URL(path, env.NIMI_WEB_ORIGIN), options), env });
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

test('Web cookie exchange returns verified context, clears cookie on end/401, and allows localhost port overwrite', async t => {
  const site = 'https://app.example';
  const env = {
    NIMI_WEB_ORIGIN: site, NIMI_REALM_URL: 'https://realm.example', NIMI_WEB_CLIENT_ID: 'unit.web',
    NIMI_WEB_APP_ID: 'unit.app', NIMI_WEB_REDIRECT_URI: site + '/login', NIMI_WEB_REALM_ENVIRONMENT_ID: 'local',
  };
  const credential = 'x'.repeat(43);
  const source = { role: 'app', kind: 'web', origin: site, redirectUri: site + '/login', appId: 'unit.app', clientId: 'unit.web', sourceRevision: 1 };
  const identity = {
    appId: source.appId, clientId: source.clientId, accountId: 'account', displayName: 'User',
    contextId: 'issued', expiresAt: new Date(Date.now() + 86400000).toISOString(), realmEnvironmentId: 'local',
  };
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
    if (url.pathname.endsWith('/context/end') && req.headers.get('authorization') === 'Bearer ' + previousToken) {
      return Response.json({ ended: previousEndStatus === 200, reasonCode: previousEndReason }, { status: previousEndStatus });
    }
    assert.equal(req.headers.get('authorization'), 'Bearer ' + credential);
    if (pollLimited && url.pathname.endsWith('/connections/abc')) {
      return Response.json({ reasonCode: 'AUTH_RATE_LIMITED' }, {
        status: 429, headers: { 'Retry-After': '12', 'Set-Cookie': 'account=private', 'X-Private-Header': 'private' },
      });
    }
    if (url.pathname.endsWith('/context')) {
      if (invalidContextReply) return Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 });
      return paused
        ? Response.json({ reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' }, { status: 403 })
        : Response.json({ ...identity, source, primary: null, stunUrls: [], contextToken: credential });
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
    request: new Request(site + '/api/runtime-access/browser/v1/' + route, {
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

  // POST /token returns the full verified context payload (without contextToken) in one hop.
  const issued = await exchange();
  assert.deepEqual(await issued.json(), { ...identity, source, primary: null, stunUrls: [] });
  const setCookie = issued.headers.get('set-cookie');
  assert.deepEqual(setCookie.split('; ').slice(1), ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Expires=' + new Date(identity.expiresAt).toUTCString()]);
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie.startsWith('__Host-nimi_rc='));
  const session = { Cookie: 'extra=private; ' + cookie };
  const bound = { ...session, 'X-Nimi-Expected-Context-Id': identity.contextId };

  const restored = await broker('context', 'GET', session);
  assert.equal(restored.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await restored.json(), { ...identity, source, primary: null, stunUrls: [] });
  // Duplicate/malformed cookie is rejected and cleared.
  const dup = await broker('context', 'GET', { Cookie: cookie + '; ' + cookie });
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

  // Bound 401 RUNTIME_CLIENT_CONTEXT_INVALID must NOT emit Set-Cookie (a late old-tab
  // response must never wipe a newer tab's fresh cookie); only unbound cold GET /context
  // and serialized POST /context/end clear the dead browser cookie.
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

  // Paused source keeps 403 on context without clearing cookie; explicit /context/end succeeds AND clears cookie.
  paused = true;
  const pausedRes = await broker('context', 'GET', session);
  assert.equal(pausedRes.status, 403);
  assert.equal(pausedRes.headers.get('set-cookie'), null);
  const ended = await broker('context/end', 'POST', bound);
  assert.equal(ended.status, 200);
  assert.match(ended.headers.get('set-cookie'), /^__Host-nimi_rc=; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=0;/);
  paused = false;

  // Foreign-port cookie: unbound /context probe returns 401 without clearing foreign cookie;
  // bound calls return 409; POST /token succeeds and overwrites cleanly without cross-origin revocation.
  const previous = { Cookie: '__Host-nimi_rc=' + [site, env.NIMI_REALM_URL, source.clientId, 'old-context', previousToken].join('|') };
  const otherPort = { Cookie: previous.Cookie.replace(site + '|', site + ':444|') };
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
  assert.equal(calls.slice(beforeForeign).some(call => call.path.endsWith('/context/end')), false);

  // Same-origin previous cookie replacement revokes the prior context.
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

test('development Vite middleware applies the same cookie protocol before serving local assets', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-vite-broker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let vite;
  const dev = createServer((req, res) => vite.middlewares(req, res));
  await new Promise(resolve => dev.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => dev.close(resolve)));
  const app = 'https://127.0.0.1:' + dev.address().port;
  const origin = 'http://127.0.0.1:' + dev.address().port;
  const realm = createServer((req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.origin, app);
    const identity = {
      contextId: 'issued', appId: 'unit.web', clientId: 'unit.dev', realmEnvironmentId: 'local',
      accountId: 'alice', displayName: 'Alice', expiresAt: '2099-01-02T00:00:00.000Z',
    };
    const source = { kind: 'web', role: 'app', redirectUri: app + '/', origin: app, appId: 'unit.web', clientId: 'unit.dev', sourceRevision: 1 };
    const token = 'Z'.repeat(43);
    const result = req.url.endsWith('/token') ? { ...identity, contextToken: token } : { ...identity, source, primary: null, stunUrls: [] };
    if (!req.url.endsWith('/token')) assert.equal(req.headers.authorization, 'Bearer ' + token);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result));
  });
  await new Promise(resolve => realm.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => realm.close(resolve)));
  const manifest = {
    app_id: 'unit.web',
    local_development: { web: { command: 'pnpm run dev', local: { origin: app, redirect_uri: app + '/', client_id: 'unit.dev' } } },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
  writeFileSync(path.join(root, 'test-tls-input'), 'unused in middleware mode');
  mkdirSync(path.join(root, '.nimi/local'), { recursive: true });
  mkdirSync(path.join(root, 'public/.local'), { recursive: true });
  writeFileSync(path.join(root, '.nimi/local/session.txt'), 'private fixture');
  writeFileSync(path.join(root, 'public/.local/session.txt'), 'private fixture');
  writeFileSync(path.join(root, '.env'), 'PRIVATE_TEST=fixture');
  writeFileSync(path.join(root, 'public/asset.js'), 'static');
  const config = nimiWebViteConfig({
    root, credentialMode: 'same-origin-cookie',
    env: {
      NIMI_DEV_REALM: 'local', NIMI_DEV_REALM_URL: 'http://127.0.0.1:' + realm.address().port,
      NIMI_DEV_REALM_ENVIRONMENT_ID: 'local', NIMI_WEB_TLS_KEY: 'test-tls-input', NIMI_WEB_TLS_CERT: 'test-tls-input',
    },
  });
  let staticCookie;
  vite = await createViteServer({
    ...config, root, configFile: false, logLevel: 'silent',
    server: { ...config.server, middlewareMode: true, hmr: false, https: undefined },
    plugins: [...config.plugins, { name: 'observe-static-request', configureServer(server) {
      server.middlewares.use((req, _res, next) => { if (req.url === '/asset.js') staticCookie = req.headers.cookie; next(); });
    } }],
  });
  t.after(() => vite.close());
  const headers = { 'Sec-Fetch-Site': 'same-origin' };
  const token = await fetch(origin + '/api/runtime-access/browser/v1/token', {
    method: 'POST', headers: { ...headers, Origin: app },
    body: JSON.stringify({ clientId: 'unit.dev', redirectUri: app + '/', authorizationCode: 'once', codeVerifier: 'verifier' }),
  });
  assert.equal(token.status, 200);
  const issued = await token.json();
  assert.equal(issued.contextToken, undefined);
  assert.equal(issued.source.clientId, 'unit.dev');
  const cookie = token.headers.get('set-cookie').split(';')[0];
  const session = { ...headers, Cookie: cookie };
  const restore = await fetch(origin + '/api/runtime-access/browser/v1/context', { headers: session });
  assert.equal((await restore.json()).accountId, 'alice');
  assert.equal(await (await fetch(origin + '/asset.js', { headers: session })).text(), 'static');
  assert.equal(staticCookie, undefined);
  for (const target of ['/.nimi/local/session.txt', '/.local/session.txt', '/@fs/' + root.split(path.sep).join('/') + '/.nimi/local/session.txt?raw', '/test-tls-input', '/.env']) {
    const denied = await fetch(origin + target, { headers: session });
    assert.equal(denied.status, 403, target);
    assert.doesNotMatch(await denied.text(), /private fixture|PRIVATE_TEST=fixture|unused in middleware mode/);
  }
  assert.equal((await fetch(origin + '/api/account', { headers: session })).status, 404);
});

test('Web lifecycle validates its real command and delegates build to its declared owner', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-web-unit-'));
  try {
    const output = snapshot();
    for (const file of output.files) { const target = path.join(root, file.path); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, file.content); }
    const manifest = yaml(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'));
    Object.assign(manifest.local_development.web, { origin: 'https://app.example', redirect_uri: 'https://app.example/callback', client_id: 'unit.web' });
    writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    validateAppProjectInputs(root, manifest, pkg, true);
    let calls = 0;
    const result = await buildAppProject(root, { json: true }, { runAppCommand(target, command) {
      calls++; assert.equal(target, root); assert.equal(command, 'pnpm run build');
      mkdirSync(path.join(root, 'dist')); writeFileSync(path.join(root, 'dist/index.html'), '<html>unit fixture</html>');
      return { status: 0 };
    } });
    assert.equal(result.target, 'web'); assert.equal(calls, 1);
    await assert.rejects(() => buildAppProject(root, { production: true }, {}), /Web release/u);
  } finally { assert.equal(path.dirname(root), path.resolve(os.tmpdir())); rmSync(root, { recursive: true, force: true }); }
});

test('Web connection inputs are authored by the App while the App identity remains managed', () => {
  const output = snapshot();
  const source = output.filesByPath.get('nimi.app.yaml').content;
  const manifest = yaml(source);
  manifest.local_development.web.origin = 'https://work.example';
  manifest.local_development.web.redirect_uri = 'https://work.example/callback';
  manifest.local_development.web.client_id = 'unit.web.reviewed';
  readWebDevelopment(manifest);
  assert.equal(hashScaffoldManagedContent('nimi.app.yaml', stringifyYaml(manifest)), hashScaffoldManagedContent('nimi.app.yaml', source));
  manifest.app_id = 'another.app';
  assert.notEqual(hashScaffoldManagedContent('nimi.app.yaml', stringifyYaml(manifest)), hashScaffoldManagedContent('nimi.app.yaml', source));
});

test('generated Web Runtime projection reports a disconnected client as unavailable', async () => {
  const source = snapshot().filesByPath.get('src/shell/auth/runtime-platform.ts').content
    .replace(/^import .*;$/gmu, '').replace(/^export \{.*;$/gmu, '').replace('export async function', 'async function');
  const load = new Function('getNimiLocalAppClient', stripTypeScriptTypes(source, { mode: 'transform' }) + '; return getRuntimePlatformProjection;');
  const connected = load(() => ({ identity: { displayName: 'verified fixture' } }));
  assert.equal((await connected()).status, 'ready');
  const disconnected = load(() => { throw new Error('connection ended'); });
  assert.deepEqual(await disconnected(), { status: 'unavailable', mode: 'remote-app', message: 'connection ended' });
});

test('generated services keep an already queued save on its original connection', async () => {
  const source = snapshot().filesByPath.get('src/scaffold/generated/host-adapters.tsx').content;
  const parsed = ts.createSourceFile('host.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const factory = parsed.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'createGeneratedServices');
  assert.ok(factory);
  let finishRead, currentClient;
  const written = [];
  const assets = name => ({
    async list() { return { assets: [], nextCursor: '' }; },
    async read() { return { asset: { sha256: 'sha256:' + '0'.repeat(64) }, body: (async function* () { yield new TextEncoder().encode(JSON.stringify({ id: name, capabilityId: 'text.generate', createdAt: '2026-11-09' })); })() }; },
    async remove() { written.push(name); return { removed: true }; },
  });
  const a = { identity: { realmEnvironmentId: 'unit', accountId: 'A', appId: 'unit.web', clientId: 'unit.client' }, primary: { bindingId: 'primary-A' },
    storage: { assets: { ...assets('A'), list: () => new Promise(resolve => { finishRead = resolve; }) } } };
  const b = { identity: { ...a.identity, accountId: 'B' }, primary: { bindingId: 'primary-B' }, storage: { assets: assets('B') } };
  currentClient = a;
  // Only the history-policy port is replaced: this tests generated lifetime
  // binding, not Runtime authorization or the policy owner's merge algorithm.
  const create = vm.runInNewContext(stripTypeScriptTypes(factory.getText(parsed), { mode: 'transform' }) + '; createGeneratedServices;', {
    getNimiLocalAppClient: () => currentClient,
    appId: 'unit.app', appTitle: 'unit', translate: value => value, generatedLocale: 'en', HISTORY_PATH: 'history.json', PROMPT_DRAFT_STORAGE_KEY: 'drafts',
    createNimiAppRecordStore, parseStudioRunHistoryRecord: value => value,
    createStudioPromptDraftRepository: () => ({ load: async () => ({ prompt: null }), save: async () => {} }),
    studioHistoryFromRecords: records => ({ 'text.generate': records }),
    createStudioRunTargetSummary: () => ({}), openAssetMediaUrl: async () => { throw new Error('not selected'); },
    clearStudioHistoryWithPolicy: async ({ commit }) => { await commit({}); return {}; },
  });
  const servicesA = create(a);
  assert.equal(servicesA.hostValue.sdk.storage, a.storage);
  const pending = servicesA.historyRepository.clear(null, false);
  await new Promise(resolve => setImmediate(resolve));
  currentClient = b;
  const servicesB = create(b);
  assert.equal(servicesB.hostValue.sdk.storage, b.storage);
  finishRead({ assets: [{ relativePath: 'ai-studio/history/A.json' }], nextCursor: '' }); await pending;
  assert.deepEqual(written, ['A']);
});

test('two generated Web clients retain independently saved runs in the same owner', async () => {
  const source = snapshot().filesByPath.get('src/scaffold/generated/host-adapters.tsx').content;
  const parsed = ts.createSourceFile('host.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const factory = parsed.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'createGeneratedServices');
  const records = new Map();
  const client = { identity: { realmEnvironmentId: 'unit', accountId: 'A', appId: 'unit.web', clientId: 'unit.client' }, primary: { bindingId: 'primary-A' }, storage: { assets: {
    async write({ relativePath, body }) { await Promise.resolve(); records.set(relativePath, body); },
    async read({ relativePath }) { const bytes = records.get(relativePath); if (!bytes) throw { code: 'not-found' }; return { asset: { sha256: 'sha256:' + '0'.repeat(64) }, body: (async function* () { yield bytes; })() }; },
    async list() { return { assets: [...records.keys()].sort().map(relativePath => ({ relativePath })), nextCursor: '' }; },
  } } };
  const create = vm.runInNewContext(stripTypeScriptTypes(factory.getText(parsed), { mode: 'transform' }) + '; createGeneratedServices;', {
    appId: 'unit.app', appTitle: 'unit', translate: value => value, generatedLocale: 'en',
    createNimiAppRecordStore, parseStudioRunHistoryRecord: value => value,
    createStudioPromptDraftRepository: () => ({ load: async () => ({ prompt: null }), save: async () => {} }),
    studioHistoryFromRecords: rows => ({ 'text.generate': rows }),
    projectStudioManagedHistory: ({ runHistory }) => runHistory,
    createStudioRunTargetSummary: () => ({}), openAssetMediaUrl: async () => { throw new Error('not selected'); },
  });
  const a = create(client), b = create(client);
  await Promise.all([
    a.historyRepository.appendRecord({ id: 'A', capabilityId: 'text.generate', createdAt: '2026-11-09T00:00:00Z' }),
    b.historyRepository.appendRecord({ id: 'B', capabilityId: 'text.generate', createdAt: '2026-11-09T00:00:01Z' }),
  ]);
  assert.deepEqual(Array.from((await a.historyRepository.load())['text.generate'], row => row.id), ['B', 'A']);
});

import './web-local-dev.test.mjs';

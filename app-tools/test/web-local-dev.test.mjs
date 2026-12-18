import { webPluginConfig } from './vite-config.fixture.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer as createViteServer } from 'vite';
import { createNimiLocalWebDevServer } from '@nimiplatform/app-tools/web/server';
import { stringify as stringifyYaml } from 'yaml';
import { validateAppProjectInputs } from '../lib/app-doctor-update.mjs';
import { adoptAppProject, checkAppProject } from '../lib/app-project-lifecycle.mjs';
import { appScaffoldVersions, runAppDevelopment } from '../lib/index.mjs';
import {
  deterministicLocalWebPort,
  normalizeLocalWebHost,
  readLocalWebDevelopment,
  resolveLocalWebDevOrigin,
} from '../lib/web-development.mjs';
import {
  assertLocalPortAvailable,
  createDesktopWebBridgeClient,
  createLocalWebDevMiddleware,
  runLocalWebDevelopment,
} from '../lib/web-local-dev.mjs';
import { exactDevelopmentOrigin } from '../lib/development-environment.mjs';

function httpRequest({ port, method = 'GET', path: reqPath = '/', headers = {}, body, signal }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers, signal }, (res) => {
      const chunks = [];
      res.on('error', reject);
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text,
          json() { return JSON.parse(text); },
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function makePkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
  const state = randomBytes(32).toString('base64url');
  return { verifier, challenge, state };
}

function writePresenceFile(dir, endpoint, callerToken = 'a'.repeat(64), now = Date.now()) {
  const descriptorPath = path.join(dir, 'presence.v1.json');
  writeFileSync(descriptorPath, JSON.stringify({
    schemaVersion: 1,
    desktopAppId: 'nimi.desktop',
    desktopPid: process.pid,
    endpoint,
    callerToken,
    startedAt: new Date(now - 2_000).toISOString(),
    lastHeartbeatAt: new Date(now).toISOString(),
  }));
  return { descriptorPath, callerToken };
}

test('deterministic local Web origin uses public_slug or full normalized app_id and deterministic port in 4400-4999', () => {
  const withSlug = resolveLocalWebDevOrigin({
    app_id: 'nimi.shijing',
    public_slug: 'shijing',
    local_development: { web: { command: 'pnpm run dev:web-renderer' } },
  });
  assert.match(withSlug.host, /^shijing-[a-f0-9]{16}$/u);
  assert.ok(withSlug.port >= 4400 && withSlug.port <= 4999);
  assert.equal(withSlug.site.origin, `http://${withSlug.host}.localhost:${withSlug.port}`);
  assert.equal(withSlug.official.origin, `http://127.0.0.1:${withSlug.port}`);
  assert.deepEqual(withSlug.config, {
    credentialMode: 'same-origin-cookie',
    localDev: true,
    appId: 'nimi.shijing',
    clientId: `local-dev.${withSlug.host}`,
    realmEnvironmentId: 'local-dev',
    officialWebBaseUrl: `http://127.0.0.1:${withSlug.port}`,
    realmBaseUrl: `http://${withSlug.host}.localhost:${withSlug.port}`,
    redirectUri: `http://${withSlug.host}.localhost:${withSlug.port}/`,
  });

  // Two apps with the same trailing segment MUST get distinct hostnames so they never share cookies.
  const alpha = resolveLocalWebDevOrigin({ app_id: 'com.alpha.editor' });
  const beta = resolveLocalWebDevOrigin({ app_id: 'com.beta.editor' });
  assert.match(alpha.host, /^com-alpha-editor-/u);
  assert.match(beta.host, /^com-beta-editor-/u);
  assert.notEqual(alpha.site.hostname, beta.site.hostname);
  assert.equal(deterministicLocalWebPort('com.alpha.editor'), alpha.port);

  // App IDs exceeding 63 chars truncate cleanly with an project-specific suffix.
  const longA = 'com.extremely-long-organization-name.product-family.suite.editor-alpha';
  const longB = 'com.extremely-long-organization-name.product-family.suite.editor-beta';
  assert.ok(longA.length > 63);
  const hostA = normalizeLocalWebHost(longA);
  const hostB = normalizeLocalWebHost(longB);
  assert.ok(hostA.length <= 63);
  assert.ok(hostB.length <= 63);
  assert.match(hostA, /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
  assert.match(hostB, /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
  assert.notEqual(hostA, hostB);
  assert.match(hostA, /-[a-f0-9]{16}$/u);

  // Port override precedence: CLI --port > env > manifest local_port > hash.
  const manifestWithPort = {
    app_id: 'com.alpha.editor',
    local_development: { web: { command: 'pnpm run dev', local_port: 4612 } },
  };
  assert.equal(resolveLocalWebDevOrigin(manifestWithPort).port, 4612);
  assert.equal(resolveLocalWebDevOrigin(manifestWithPort, { env: { NIMI_WEB_LOCAL_DEV_PORT: '4720' } }).port, 4720);
  assert.equal(resolveLocalWebDevOrigin(manifestWithPort, { port: '4830', env: { NIMI_WEB_LOCAL_DEV_PORT: '4720' } }).port, 4830);
  assert.throws(() => resolveLocalWebDevOrigin(manifestWithPort, { port: '80' }), /1024 and 65535/);
  assert.throws(() => resolveLocalWebDevOrigin(manifestWithPort, { port: '70000' }), /1024 and 65535/);
});

test('separate checkouts of the same Web App keep distinct cookie hosts even on different ports', (t) => {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'nimi-web-checkouts-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const manifest = { app_id: 'nimi.shijing', public_slug: 'shijing' };
  const first = path.join(parent, 'first');
  const second = path.join(parent, 'second');
  mkdirSync(first);
  mkdirSync(second);
  const site = (root, port) => resolveLocalWebDevOrigin(manifest, { root, port }).site;
  assert.notEqual(site(first, 4512).hostname, site(second, 4513).hostname);
  assert.equal(site(first, 4512).hostname, site(realpathSync(first), 4513).hostname);
});

test('occupied local Web dev port fails clearly with actionable --port error and never switches origin', async (t) => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const busyPort = blocker.address().port;
  await assert.rejects(
    () => assertLocalPortAvailable(busyPort, `http://demo.localhost:${busyPort}`),
    (error) => {
      assert.equal(error.reasonCode, 'local-development-port-in-use');
      assert.match(error.message, /--port/);
      assert.match(error.message, new RegExp(String(busyPort)));
      return true;
    },
  );
});

test('minimal Web manifest with only local_development.web.command passes check and adopt cleanly', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-minimal-web-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const versions = appScaffoldVersions();
  const manifest = {
    schema_version: 2,
    app_id: 'com.minimal.webdemo',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    locales: {
      en: {
        display_name: 'Minimal Web Demo',
        summary: 'Minimal local-dev Web app.',
      },
    },
    surface_tone: 'auto',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    build: {
      output_dir: 'dist/renderer',
      build_command: 'pnpm run build',
      test_command: 'pnpm run test',
    },
    local_development: {
      web: {
        command: 'pnpm run dev:web',
      },
    },
  };
  const pkg = {
    name: 'minimal-web-demo',
    version: '0.1.0',
    private: true,
    type: 'module',
    license: 'MIT',
    packageManager: versions.packageManager,
    scripts: {
      dev: 'nimi-app dev --platform web',
      'dev:web': 'vite',
      build: 'vite build',
      test: 'tsc --noEmit',
    },
    dependencies: {
      '@nimiplatform/sdk': versions.sdkVersion,
      '@nimiplatform/app-shell': versions.appShellVersion,
    },
    devDependencies: {
      '@nimiplatform/app-tools': versions.appToolsVersion,
      '@nimiplatform/nimi-coding': versions.nimicodingVersion,
      vite: versions.viteVersion,
    },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2));
  const sdkVer = versions.sdkVersion.replace(/^\^/u, '');
  const shellVer = versions.appShellVersion.replace(/^\^/u, '');
  const toolsVer = versions.appToolsVersion.replace(/^\^/u, '');
  const codingVer = versions.nimicodingVersion.replace(/^\^/u, '');
  const viteVer = versions.viteVersion.replace(/^\^/u, '');
  const lockDoc = stringifyYaml({
    lockfileVersion: '9.0',
    importers: {
      '.': {
        dependencies: {
          '@nimiplatform/sdk': { specifier: versions.sdkVersion, version: sdkVer },
          '@nimiplatform/app-shell': { specifier: versions.appShellVersion, version: shellVer },
        },
        devDependencies: {
          '@nimiplatform/app-tools': { specifier: versions.appToolsVersion, version: toolsVer },
          '@nimiplatform/nimi-coding': { specifier: versions.nimicodingVersion, version: codingVer },
          vite: { specifier: versions.viteVersion, version: viteVer },
        },
      },
    },
  });
  writeFileSync(path.join(root, 'pnpm-lock.yaml'), lockDoc);
  mkdirSync(path.join(root, 'node_modules', '.pnpm'), { recursive: true });
  writeFileSync(path.join(root, 'node_modules', '.modules.yaml'), stringifyYaml({ virtualStoreDir: '.pnpm' }));
  writeFileSync(path.join(root, 'node_modules', '.pnpm', 'lock.yaml'), lockDoc);
  for (const [pkgName, ver] of [
    ['@nimiplatform/sdk', sdkVer],
    ['@nimiplatform/app-shell', shellVer],
    ['@nimiplatform/app-tools', toolsVer],
    ['@nimiplatform/nimi-coding', codingVer],
  ]) {
    const pkgDir = path.join(root, 'node_modules', ...pkgName.split('/'));
    mkdirSync(pkgDir, { recursive: true });
    const installed = { name: pkgName, version: ver };
    if (pkgName === '@nimiplatform/app-shell') {
      installed.main = './dist/index.js';
      mkdirSync(path.join(pkgDir, 'dist/browser'), { recursive: true });
      writeFileSync(path.join(pkgDir, 'dist/index.js'), '');
      writeFileSync(path.join(pkgDir, 'dist/browser/shell.js'), '');
    }
    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(installed));
  }
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Minimal Web Demo\n\nHelps test minimal Web manifests.\n');
  writeFileSync(path.join(root, 'LICENSE'), 'MIT License\n');

  // Validates cleanly without public_slug or official origin/redirect_uri/client_id.
  assert.doesNotThrow(() => validateAppProjectInputs(root, manifest, pkg, false));

  // Dry-run adopt and check succeed on minimal Web manifest.
  const runners = { runNimicodingSync: () => ({ ok: true }) };
  const preview = adoptAppProject(root, { dryRun: true }, versions, runners);
  assert.equal(preview.ok, true);

  // Apply adopt so lifecycle guidance exists, then run checkAppProject.
  adoptAppProject(root, {}, versions, runners);
  const checked = checkAppProject(root, {}, versions, runners);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.carriers, ['web']);

  // If official origin IS declared with invalid http://, validation still rejects it.
  const badManifest = {
    ...manifest,
    local_development: {
      web: { command: 'pnpm run dev:web', origin: 'http://127.0.0.1:4475', redirect_uri: 'http://127.0.0.1:4475/', client_id: 'bad.web' },
    },
  };
  assert.throws(() => validateAppProjectInputs(root, badManifest, pkg, false), /HTTPS/);
});

test('local Web dev CLI default starts Desktop run, passes env vars, stops on exit, and fails clearly on old Home', async (t) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nimi-cli-local-web-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = {
    schema_version: 2,
    app_id: 'nimi.shijing',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    locales: { en: { display_name: 'ShiJing', summary: 'ShiJing web app' } },
    public_slug: 'shijing',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: { web: { command: 'pnpm run dev:web-renderer' } },
  };
  const pkg = {
    name: 'shijing-fixture',
    scripts: { 'dev:web-renderer': 'vite --config vite.web.config.ts' },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));

  const calls = [];
  let mode = 'ok';
  const desktopServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      calls.push({ url: req.url, auth: req.headers.authorization, body });
      if (req.url === '/v1/web/start') {
        if (mode === 'old-home-404') {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        if (mode === 'old-home-intent-invalid') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'error', reasonCode: 'local-development-intent-invalid' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'ok',
          runId: 'dev-run-abc123',
          registrationHandle: 'b'.repeat(64),
          sourceRevision: 3,
          account: {
            accountId: 'acct-1',
            displayName: 'Alice',
            handle: 'alice',
            avatarUrl: null,
            accountGeneration: 'rev-1',
          },
          app: {
            appId: 'nimi.shijing',
            displayName: 'ShiJing',
            appAccess: ['runtime.consume'],
            capabilityContractRefs: ['text.generate'],
          },
        }));
        return;
      }
      if (req.url === '/v1/web/stop') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const result = mode === 'stop-unavailable' ? { status: 'error', reasonCode: 'runtime-service-unavailable' }
          : mode === 'stop-unconfirmed' ? { status: 'ok', stopped: false } : { status: 'ok', stopped: true };
        res.end(JSON.stringify(result));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', active: true, developerMode: true, account: null }));
    });
  });
  await new Promise((resolve) => desktopServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => desktopServer.close(resolve)));
  const endpoint = `http://127.0.0.1:${desktopServer.address().port}`;
  const { descriptorPath, callerToken } = writePresenceFile(root, endpoint);

  // Old Home returning 404 or legacy intent-invalid MUST fail clearly with upgrade message.
  mode = 'old-home-404';
  await assert.rejects(
    () => runAppDevelopment(root, { platform: 'web', descriptorPath, skipPortCheck: true, installSignalHandlers: false }),
    /Upgrade Nimi Home/u,
  );
  mode = 'old-home-intent-invalid';
  await assert.rejects(
    () => runAppDevelopment(root, { platform: 'web', descriptorPath, skipPortCheck: true, installSignalHandlers: false }),
    /Upgrade Nimi Home/u,
  );

  // Normal local Web dev flow starts run, passes env vars, prints URL, and calls /v1/web/stop on exit.
  mode = 'ok';
  calls.length = 0;
  let capturedEnv;
  let printed = '';
  const result = await runLocalWebDevelopment({
    root,
    manifest,
    pkg,
    options: {
      descriptorPath,
      port: 4789,
      skipPortCheck: true,
      heartbeatIntervalMs: 0,
      installSignalHandlers: false,
      output: { write(chunk) { printed += chunk; } },
      async runCommand(_target, command, { env }) {
        assert.equal(command, 'pnpm run dev:web-renderer');
        capturedEnv = env;
        return { status: 0 };
      },
    },
  });
  assert.equal(result.runId, 'dev-run-abc123');
  const expectedOrigin = resolveLocalWebDevOrigin(manifest, { root, port: 4789 }).site.origin;
  assert.equal(result.origin, expectedOrigin);
  assert.equal(capturedEnv.NIMI_WEB_LOCAL_DEV, '1');
  assert.equal(capturedEnv.NIMI_WEB_LOCAL_DEV_ORIGIN, expectedOrigin);
  assert.equal(capturedEnv.NIMI_WEB_LOCAL_DEV_PORT, '4789');
  assert.equal(capturedEnv.NIMI_WEB_LOCAL_DEV_RUN_ID, 'dev-run-abc123');
  assert.equal(capturedEnv.NIMI_WEB_LOCAL_DEV_REGISTRATION_HANDLE, 'b'.repeat(64));
  assert.equal(capturedEnv.NIMI_WEB_LOCAL_DEV_PRESENCE_PATH, descriptorPath);
  assert.ok(printed.includes(expectedOrigin + '/'));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/v1/web/start');
  assert.equal(calls[0].auth, `Bearer ${callerToken}`);
  assert.equal(calls[0].body.origin, expectedOrigin);
  assert.equal(calls[1].url, '/v1/web/stop');
  assert.deepEqual(calls[1].body, { schemaVersion: 1, runId: 'dev-run-abc123' });

  for (mode of ['stop-unavailable', 'stop-unconfirmed']) {
    await assert.rejects(() => runLocalWebDevelopment({
      root, manifest, pkg,
      options: {
        descriptorPath, skipPortCheck: true, heartbeatIntervalMs: 0, installSignalHandlers: false,
        output: { write() {} }, runCommand: async () => ({ status: 0 }),
      },
    }), /Home did not confirm that the Web run stopped/u);
  }

  // Passing --port with --realm official is rejected.
  await assert.rejects(
    () => runAppDevelopment(root, { platform: 'web', realm: 'official', port: '4500' }),
    /--port applies only to local WebRTC Web development/,
  );
});

for (const stopReason of ['local-development-run-stopped', 'local-development-developer-mode-disabled', 'SIGINT', 'SIGTERM']) {
  test(`CLI keeps the renderer through unavailable heartbeats and releases its port on ${stopReason}`, async (t) => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nimi-web-cli-tree-')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const pkg = { scripts: { 'dev:web-renderer': 'node server.cjs' } };
    writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));
    writeFileSync(path.join(root, 'server.cjs'), [
      "process.on('SIGTERM', () => {});",
      "require('node:http').createServer(async (req, res) => {",
      "  if (req.url === '/' ) return res.end('ready');",
      "  if (req.url !== '/_nimi/local-web/context-end' || req.headers.authorization !== 'Bearer ' + process.env.NIMI_WEB_LOCAL_DEV_NOTICE_TOKEN) return res.writeHead(403).end();",
      "  const chunks = []; for await (const chunk of req) chunks.push(chunk);",
      "  require('node:fs').appendFileSync('notices.jsonl', Buffer.concat(chunks).toString() + '\\n');",
      "  res.writeHead(204).end();",
      "}).listen(Number(process.env.NIMI_WEB_LOCAL_DEV_PORT), '127.0.0.1');",
    ].join('\n'));
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const manifest = { app_id: 'nimi.tree', local_development: { web: { command: 'pnpm run dev:web-renderer' } } };
    let reasonCode = 'local-development-desktop-not-running';
    let heartbeats = 0;
    let output = '';
    const alice = { accountId: 'alice', accountGeneration: 'gen-1' };
    const bridge = {
      startWebRun: async () => ({ runId: 'tree', account: { displayName: 'Alice', ...alice } }),
      getWebStatus: async () => {
        heartbeats++;
        if (reasonCode === 'timeout') throw new Error('timeout');
        if (reasonCode === null) return { active: true, account: alice, reasonCode };
        return { reasonCode };
      },
      stopWebRun: async () => ({ ok: true, stopped: true }),
    };
    const terminalSignal = stopReason === 'SIGINT' || stopReason === 'SIGTERM';
    const run = runLocalWebDevelopment({ root, manifest, pkg, options: {
      port, bridge, heartbeatIntervalMs: 30, installSignalHandlers: terminalSignal, output: { write(chunk) { output += chunk; } },
    } });
    try {
      const deadline = Date.now() + 12000;
      let ready = false;
      while (!ready && Date.now() < deadline) {
        ready = await httpRequest({ port }).then(r => r.text === 'ready', () => false);
        if (!ready) await delay(40);
      }
      assert.ok(ready);
      for (const transient of ['local-development-launcher-unavailable', 'timeout']) {
        reasonCode = transient;
        const previous = heartbeats;
        await delay(100);
        assert.ok(heartbeats > previous);
        assert.equal((await httpRequest({ port })).text, 'ready');
      }
      // Recovery after transient unavailability reconciles once, and unchanged
      // healthy heartbeats do not re-post redundant notices.
      reasonCode = null;
      const observed = heartbeats;
      while (heartbeats < observed + 3 && Date.now() < deadline) await delay(20);
      assert.ok(heartbeats >= observed + 3);
    } finally {
      if (terminalSignal) process.emit(stopReason);
      else reasonCode = stopReason;
      await run;
    }
    if (!terminalSignal) assert.match(output, /Stopping the development server/);
    const notices = readFileSync(path.join(root, 'notices.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(notices.pop(), { runId: 'tree', kind: 'run-ended' });
    assert.deepEqual(notices, [{ runId: 'tree', kind: 'account-status', account: alice }]);
    await assertLocalPortAvailable(port, `http://nimi-tree.localhost:${port}`);
  });
}

test('CLI deduplicates heartbeat account notices, reconciles on change/recovery, and exits cleanly on Ctrl+C when Home is stopped', async (t) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nimi-web-cli-dedup-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = { scripts: { 'dev:web-renderer': 'node server.cjs' } };
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));
  writeFileSync(path.join(root, 'server.cjs'), [
    "require('node:http').createServer(async (req, res) => {",
    "  if (req.url === '/') return res.end('ready');",
    "  if (req.url !== '/_nimi/local-web/context-end' || req.headers.authorization !== 'Bearer ' + process.env.NIMI_WEB_LOCAL_DEV_NOTICE_TOKEN) return res.writeHead(403).end();",
    "  const chunks = []; for await (const chunk of req) chunks.push(chunk);",
    "  require('node:fs').appendFileSync('notices.jsonl', Buffer.concat(chunks).toString() + '\\n');",
    "  res.writeHead(204).end();",
    "}).listen(Number(process.env.NIMI_WEB_LOCAL_DEV_PORT), '127.0.0.1');",
  ].join('\n'));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const manifest = { app_id: 'nimi.dedup', local_development: { web: { command: 'pnpm run dev:web-renderer' } } };
  const alice = { accountId: 'alice', accountGeneration: 'gen-1' };
  const bob = { accountId: 'bob', accountGeneration: 'gen-2' };
  let statusResponse = { active: true, account: alice, reasonCode: null };
  let heartbeats = 0;
  let output = '';
  const desktop = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', stopped: true }));
  });
  await new Promise(resolve => desktop.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => desktop.close(resolve)));
  const { descriptorPath } = writePresenceFile(root, `http://127.0.0.1:${desktop.address().port}`);
  const realClient = createDesktopWebBridgeClient({ descriptorPath });
  const bridge = {
    startWebRun: async () => ({ runId: 'dedup-run', registrationHandle: 'c'.repeat(64), sourceRevision: 1, account: { displayName: 'Alice', ...alice }, app: { appId: 'nimi.dedup', displayName: 'Dedup', appAccess: [], capabilityContractRefs: [] } }),
    getWebStatus: async () => {
      heartbeats++;
      return statusResponse;
    },
    stopWebRun: (runId) => realClient.stopWebRun(runId),
  };

  const run = runLocalWebDevelopment({
    root, manifest, pkg,
    options: {
      port, bridge, heartbeatIntervalMs: 25, installSignalHandlers: true,
      output: { write(chunk) { output += chunk; } },
    },
  });
  const deadline = Date.now() + 12_000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    ready = await httpRequest({ port }).then(r => r.text === 'ready', () => false);
    if (!ready) await delay(30);
  }
  assert.ok(ready);
  const waitHeartbeats = async (delta) => {
    const start = heartbeats;
    while (heartbeats < start + delta && Date.now() < deadline) await delay(20);
    assert.ok(heartbeats >= start + delta);
  };
  // 1. Steady state matching started.account sends zero account-status notices.
  await waitHeartbeats(3);
  // 2. Account switch posts once, not on every subsequent heartbeat.
  statusResponse = { active: true, account: bob, reasonCode: null };
  await waitHeartbeats(3);
  // 3. Sign-out posts once, not on every subsequent heartbeat.
  statusResponse = { active: true, account: null, reasonCode: 'local-development-account-required' };
  await waitHeartbeats(3);
  // 4. Simulate Nimi Home shutting down before Ctrl+C (presence removed).
  rmSync(descriptorPath);
  process.emit('SIGINT');
  await run;
  assert.match(output, /Nimi Home is not running; local Web development server stopped/u);
  const notices = readFileSync(path.join(root, 'notices.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(notices, [
    { runId: 'dedup-run', kind: 'account-status', account: bob },
    { runId: 'dedup-run', kind: 'account-status', account: null },
    { runId: 'dedup-run', kind: 'run-ended' },
  ]);

  // Live Home failing /v1/web/stop during Ctrl+C MUST still throw.
  const failingBridge = {
    startWebRun: async () => ({ runId: 'fail-stop', registrationHandle: 'd'.repeat(64), sourceRevision: 1, account: { displayName: 'Alice', ...alice }, app: { appId: 'nimi.dedup', displayName: 'Dedup', appAccess: [], capabilityContractRefs: [] } }),
    getWebStatus: async () => ({ active: true, account: alice, reasonCode: null }),
    stopWebRun: async () => ({ ok: false, stopped: false, reasonCode: 'runtime-service-unavailable' }),
  };
  const failingRun = runLocalWebDevelopment({
    root, manifest, pkg,
    options: {
      port, bridge: failingBridge, heartbeatIntervalMs: 0, installSignalHandlers: true,
      output: { write() {} },
    },
  });
  let failingReady = false;
  while (!failingReady && Date.now() < deadline) {
    failingReady = await httpRequest({ port }).then(r => r.text === 'ready', () => false);
    if (!failingReady) await delay(30);
  }
  assert.ok(failingReady);
  process.emit('SIGINT');
  await assert.rejects(failingRun, /Home did not confirm that the Web run stopped/u);
});

test('bridge distinguishes missing Home presence from a failed online disconnect', async (t) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nimi-web-presence-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { descriptorPath } = writePresenceFile(root, 'http://127.0.0.1:4567');
  const bridge = createDesktopWebBridgeClient({ descriptorPath, fetch: async () => { throw new Error('timeout'); } });
  const request = { runId: 'web', connectionIds: ['peer'] };
  assert.equal((await bridge.disconnectWebPeers(request)).reasonCode, 'local-development-launcher-unavailable');
  rmSync(descriptorPath);
  assert.equal((await bridge.disconnectWebPeers(request)).reasonCode, 'local-development-desktop-not-running');
});

test('local Web dev Vite middleware handles PKCE confirm/cancel/prompt=none, cookie context, pending->answered, context/end vs stop, and accountGeneration mismatch', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-local-web-mw-'));
  const noticeToken = randomBytes(32).toString('base64url');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = {
    schema_version: 2,
    app_id: 'nimi.shijing',
    public_slug: 'shijing',
    carriers: ['web'],
    locales: { en: { display_name: 'ShiJing', summary: 'ShiJing' } },
    app_access: ['runtime.consume'],
    ai_slots: [{ slot_id: 'main', capability_contract: 'text.generate' }],
    local_development: { web: { command: 'pnpm run dev:web-renderer' } },
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
  mkdirSync(path.join(root, '.nimi/local'), { recursive: true });
  writeFileSync(path.join(root, '.nimi/local/secret.txt'), 'secret-data');
  writeFileSync(path.join(root, 'public-asset.txt'), 'ok-asset');

  let bridgeState = {
    active: true,
    developerMode: true,
    account: {
      accountId: 'acct-alice',
      displayName: 'Alice',
      handle: 'alice',
      avatarUrl: null,
      accountGeneration: 'gen-1',
    },
    app: {
      appId: 'nimi.shijing',
      displayName: 'ShiJing',
      appAccess: ['runtime.consume'],
      capabilityContractRefs: ['text.generate'],
    },
    sourceRevision: 2,
  };
  const bridgeCalls = [];
  let peerCounter = 0;
  const mockBridge = {
    async getWebStatus(runId) {
      bridgeCalls.push({ route: '/v1/web/status', runId });
      return { reasonCode: bridgeState.active ? null : 'local-development-run-not-found', ...bridgeState };
    },
    async connectWebPeer({ runId, origin, offerSdp, expectedAccountId, expectedAccountGeneration }) {
      assert.equal(expectedAccountId, bridgeState.account.accountId);
      assert.equal(expectedAccountGeneration, bridgeState.account.accountGeneration);
      bridgeCalls.push({ route: '/v1/web/connect', runId, origin, offerSdp });
      peerCounter += 1;
      return {
        ok: true,
        connectionId: `devconn_${peerCounter}`,
        answerSdp: `v=0\r\na=answer-${peerCounter}\r\n`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    async disconnectWebPeers({ runId, connectionIds }) {
      bridgeCalls.push({ route: '/v1/web/disconnect', runId, connectionIds });
      return { ok: true, closedPeers: connectionIds.length };
    },
    async stopWebRun(runId) {
      bridgeCalls.push({ route: '/v1/web/stop', runId });
      return { ok: true, stopped: true };
    },
  };

  let vite;
  const devServer = http.createServer((req, res) => vite.middlewares(req, res));
  await new Promise((resolve) => devServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => devServer.close(resolve)));
  const port = devServer.address().port;
  const localWeb = readLocalWebDevelopment(manifest, { port });
  const siteHost = localWeb.site.host;
  const officialHost = localWeb.official.host;
  const siteOrigin = localWeb.site.origin;
  const officialOrigin = localWeb.official.origin;

  let observedStaticCookie = 'not-called';
  let observedStaticDistinct = 'not-called';
  let observedStaticRawCookies = 'not-called';
  vite = await createViteServer({
    root,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false },
    plugins: [
      {
        name: 'test-local-web-dev',
        enforce: 'pre',
        configureServer(server) {
          server.middlewares.use(createLocalWebDevMiddleware({
            root,
            publicDir: server.config?.publicDir,
            localWeb,
            manifest,
            env: { NIMI_WEB_LOCAL_DEV: '1', NIMI_WEB_LOCAL_DEV_RUN_ID: 'dev-run-live', NIMI_WEB_LOCAL_DEV_NOTICE_TOKEN: noticeToken },
            bridge: mockBridge,
          }));
        },
      },
      {
        name: 'observe-static',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url === '/public-asset.txt' || req.url === '/api/orders' || req.url === '/api/runtime-access-extra') {
              observedStaticCookie = req.headers.cookie;
              observedStaticDistinct = req.headersDistinct?.cookie;
              observedStaticRawCookies = [];
              for (let i = 0; i < req.rawHeaders.length; i += 2) {
                if (req.rawHeaders[i].toLowerCase() === 'cookie') observedStaticRawCookies.push(req.rawHeaders[i + 1]);
              }
              res.writeHead(200, { 'Content-Type': 'text/plain' });
              res.end(req.url === '/public-asset.txt' ? 'ok-asset' : `app:${req.url}`);
              return;
            }
            next();
          });
        },
      },
    ],
  });
  t.after(() => vite.close());

  // 1. Host isolation, Nimi coordination namespace isolation, App /api/* passthrough & sensitive path blocking
  assert.equal((await httpRequest({ port, headers: { Host: 'evil.localhost:' + port } })).status, 421);
  assert.equal((await httpRequest({ port, headers: { Host: officialHost }, path: '/' })).status, 421);
  const appApiRes = await httpRequest({ port, headers: { Host: siteHost }, path: '/api/orders' });
  assert.equal(appApiRes.status, 200);
  assert.equal(appApiRes.text, 'app:/api/orders');
  const appPrefixSiblingRes = await httpRequest({ port, headers: { Host: siteHost }, path: '/api/runtime-access-extra' });
  assert.equal(appPrefixSiblingRes.status, 200);
  assert.equal(appPrefixSiblingRes.text, 'app:/api/runtime-access-extra');
  for (const isolatedPath of ['/api/runtime-access', '/api/runtime-access/', '/api/runtime-access/token', '/api/runtime-access/browser/v2/context']) {
    assert.equal((await httpRequest({ port, headers: { Host: siteHost }, path: isolatedPath })).status, 404);
  }
  assert.equal((await httpRequest({ port, headers: { Host: siteHost }, path: '/.nimi/local/secret.txt' })).status, 403);
  assert.equal((await httpRequest({ port, headers: { Host: siteHost }, path: '/.env' })).status, 403);

  // 2. Cold GET /context -> 401 without cookie
  const cold = await httpRequest({
    port,
    path: '/api/runtime-access/browser/v1/context',
    headers: { Host: siteHost, 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(cold.status, 401);
  assert.deepEqual(cold.json(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.equal(cold.headers['set-cookie'], undefined);

  const discoveryHeaders = { Host: siteHost, 'Sec-Fetch-Site': 'same-origin', 'X-Nimi-Optional-Context': '1' };
  const contextPath = '/api/runtime-access/browser/v1/context';
  const absent = await httpRequest({ port, path: contextPath, headers: discoveryHeaders });
  assert.equal(absent.status, 204);
  assert.equal(absent.text, '');
  assert.equal(absent.headers['cache-control'], 'no-store');
  assert.equal(absent.headers['set-cookie'], undefined);
  for (const cookie of ['nimi_dev_rc=invalid', 'nimi_dev_rc=', 'nimi_dev_rc']) {
    const malformed = await httpRequest({ port, path: contextPath, headers: { ...discoveryHeaders, Cookie: cookie } });
    assert.equal(malformed.status, 401);
    assert.match(malformed.headers['set-cookie'][0], /^nimi_dev_rc=;.*Max-Age=0/u);
  }
  const pinnedAbsent = await httpRequest({ port, path: contextPath, headers: { ...discoveryHeaders, 'X-Nimi-Expected-Context-Id': 'existing' } });
  assert.equal(pinnedAbsent.status, 401);
  const foreign = await httpRequest({ port, path: contextPath, headers: { ...discoveryHeaders, 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(foreign.status, 403);

  // 3. Invalid /account/connect parameters fail closed with 400 (no open redirect)
  const badAuth = await httpRequest({
    port,
    path: '/account/connect?client_id=wrong&redirect_uri=https://evil.example/&code_challenge=abc&code_challenge_method=S256&state=1234567890123456',
    headers: { Host: officialHost },
  });
  assert.equal(badAuth.status, 400);

  // 4. Interactive Cancel flow on 127.0.0.1:<port>/account/connect
  const pkceCancel = makePkce();
  const cancelQuery = new URLSearchParams({
    client_id: localWeb.config.clientId,
    redirect_uri: localWeb.config.redirectUri,
    code_challenge: pkceCancel.challenge,
    code_challenge_method: 'S256',
    state: pkceCancel.state,
  }).toString();
  const authPageCancel = await httpRequest({
    port,
    path: `/account/connect?${cancelQuery}`,
    headers: { Host: officialHost },
  });
  assert.equal(authPageCancel.status, 200);
  assert.equal(
    authPageCancel.headers['content-security-policy'],
    `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${siteOrigin}; frame-ancestors 'none'`,
  );
  assert.match(authPageCancel.text, /ShiJing/);
  assert.match(authPageCancel.text, /Alice/);
  const cancelReqId = /name="request_id" value="([^"]+)"/u.exec(authPageCancel.text)[1];
  const cancelCsrf = /name="csrf" value="([^"]+)"/u.exec(authPageCancel.text)[1];
  const cancelCsrfCookie = authPageCancel.headers['set-cookie'][0].split(';')[0];
  // 5. prompt=none silent redirect (matching vs mismatching expected_account_id)
  const pkceSilent = makePkce();
  const silentMismatch = await httpRequest({
    port,
    path: '/account/connect?' + new URLSearchParams({
      client_id: localWeb.config.clientId,
      redirect_uri: localWeb.config.redirectUri,
      code_challenge: pkceSilent.challenge,
      code_challenge_method: 'S256',
      state: pkceSilent.state,
      prompt: 'none',
      expected_account_id: 'acct-other',
      source_revision: '2',
    }).toString(),
    headers: { Host: officialHost },
  });
  assert.equal(silentMismatch.status, 302);
  assert.equal(new URL(silentMismatch.headers.location).searchParams.get('error'), 'consent_required');

  for (const field of ['expected_account_id', 'source_revision']) {
    const query = new URLSearchParams(cancelQuery);
    query.set('prompt', 'none');
    query.set('expected_account_id', 'acct-alice');
    query.set('source_revision', '2');
    query.delete(field);
    const denied = await httpRequest({ port, path: `/account/connect?${query}`, headers: { Host: officialHost } });
    assert.equal(new URL(denied.headers.location).searchParams.get('error'), 'consent_required');
  }

  const silentMatch = await httpRequest({
    port,
    path: '/account/connect?' + new URLSearchParams({
      client_id: localWeb.config.clientId,
      redirect_uri: localWeb.config.redirectUri,
      code_challenge: pkceSilent.challenge,
      code_challenge_method: 'S256',
      state: pkceSilent.state,
      prompt: 'none',
      expected_account_id: 'acct-alice',
      source_revision: '2',
    }).toString(),
    headers: { Host: officialHost },
  });
  assert.equal(silentMatch.status, 302);
  const silentCode = new URL(silentMatch.headers.location).searchParams.get('code');
  assert.match(silentCode, /^[A-Za-z0-9_-]{43}$/u);

  // 6. Interactive Confirm flow + PKCE verifier enforcement + full RuntimeClientContextDto
  const pkce = makePkce();
  const authPage = await httpRequest({
    port,
    path: '/account/connect?' + new URLSearchParams({
      client_id: localWeb.config.clientId,
      redirect_uri: localWeb.config.redirectUri,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state: pkce.state,
    }).toString(),
    headers: { Host: officialHost },
  });
  const reqId = /name="request_id" value="([^"]+)"/u.exec(authPage.text)[1];
  const csrf = /name="csrf" value="([^"]+)"/u.exec(authPage.text)[1];
  const csrfCookie = authPage.headers['set-cookie'][0].split(';')[0];
  assert.equal(csrfCookie, `nimi_dev_auth_csrf_${reqId}=${csrf}`);
  assert.equal(cancelCsrfCookie, `nimi_dev_auth_csrf_${cancelReqId}=${cancelCsrf}`);
  assert.match(authPage.headers['set-cookie'][0], /Max-Age=300/);
  const cancelSubmit = await httpRequest({
    port,
    method: 'POST',
    path: '/account/connect',
    headers: {
      Host: officialHost,
      Origin: officialOrigin,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: [csrfCookie, cancelCsrfCookie].join('; '),
    },
    body: new URLSearchParams({ request_id: cancelReqId, csrf: cancelCsrf, decision: 'cancel' }).toString(),
  });
  assert.equal(cancelSubmit.status, 302);
  const cancelLoc = new URL(cancelSubmit.headers.location);
  assert.equal(cancelLoc.origin + cancelLoc.pathname, localWeb.config.redirectUri);
  assert.equal(cancelLoc.searchParams.get('error'), 'access_denied');
  assert.equal(cancelLoc.searchParams.get('state'), pkceCancel.state);
  assert.equal([...cancelLoc.searchParams].length, 2);

  assert.ok(cancelSubmit.headers['set-cookie'][0].startsWith(`nimi_dev_auth_csrf_${cancelReqId}=;`));
  const approveRes = await httpRequest({
    port,
    method: 'POST',
    path: '/account/connect',
    headers: {
      Host: officialHost,
      Origin: officialOrigin,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: csrfCookie,
    },
    body: new URLSearchParams({ request_id: reqId, csrf, decision: 'approve' }).toString(),
  });
  assert.equal(approveRes.status, 302);
  const approveLoc = new URL(approveRes.headers.location);
  assert.equal([...approveLoc.searchParams].length, 2);
  const code = approveLoc.searchParams.get('code');
  assert.match(code, /^[A-Za-z0-9_-]{43}$/u);
  assert.equal(approveLoc.searchParams.get('state'), pkce.state);

  // Wrong Origin / Sec-Fetch-Site rejected on /token (403)
  assert.equal((await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/token',
    headers: { Host: siteHost, Origin: 'http://evil.localhost:' + port, 'Sec-Fetch-Site': 'same-origin' },
    body: '{}',
  })).status, 403);
  assert.equal((await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/token',
    headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'cross-site' },
    body: '{}',
  })).status, 403);

  // Wrong PKCE verifier consumes the silentCode and rejects with 401
  const badVerifier = await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/token',
    headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: localWeb.config.clientId,
      redirectUri: localWeb.config.redirectUri,
      authorizationCode: silentCode,
      codeVerifier: 'z'.repeat(43),
    }),
  });
  assert.equal(badVerifier.status, 401);

  // Valid PKCE exchange -> 200 RuntimeClientContextDto + nimi_dev_rc cookie (NO Secure!)
  const tokenRes = await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/token',
    headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: localWeb.config.clientId,
      redirectUri: localWeb.config.redirectUri,
      authorizationCode: code,
      codeVerifier: pkce.verifier,
    }),
  });
  assert.equal(tokenRes.status, 200);
  const setCookieHeader = tokenRes.headers['set-cookie'][0];
  assert.ok(setCookieHeader.startsWith('nimi_dev_rc='));
  assert.match(setCookieHeader, /Path=\/; HttpOnly; SameSite=Strict;/);
  assert.doesNotMatch(setCookieHeader, /;\s*Secure\b/i);
  const devCookie = setCookieHeader.split(';')[0];

  const ctxDto = tokenRes.json();
  assert.equal('contextToken' in ctxDto, false);
  assert.equal(ctxDto.accountId, 'acct-alice');
  assert.equal(ctxDto.displayName, 'Alice');
  assert.equal(ctxDto.appId, 'nimi.shijing');
  assert.equal(ctxDto.clientId, localWeb.config.clientId);
  assert.equal(ctxDto.realmEnvironmentId, 'local-dev');
  assert.equal(Object.hasOwn(ctxDto, 'ownerApprovedBindingId'), true);
  assert.equal(ctxDto.ownerApprovedBindingId, null);
  assert.deepEqual(ctxDto.stunUrls, []);
  assert.equal(ctxDto.primary.bindingId, 'local-dev');
  assert.equal(ctxDto.primary.presence, 'recently_online');
  assert.equal(ctxDto.source.kind, 'web');
  assert.equal(ctxDto.source.role, 'app');
  assert.equal(ctxDto.source.origin, siteOrigin);
  assert.equal(ctxDto.source.redirectUri, localWeb.config.redirectUri);
  assert.equal(ctxDto.source.sourceRevision, 2);

  // Replaying one-time code fails with 401
  assert.equal((await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/token',
    headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: localWeb.config.clientId,
      redirectUri: localWeb.config.redirectUri,
      authorizationCode: code,
      codeVerifier: pkce.verifier,
    }),
  })).status, 401);

  // Non-coordination requests strip ONLY nimi_dev_rc across headers.cookie, headersDistinct.cookie, and rawHeaders
  const assetRes = await httpRequest({
    port,
    path: '/public-asset.txt',
    headers: { Host: siteHost, Cookie: `; ${devCookie}; nimi_dev_rc; nimi_dev_rc=; ` },
  });
  assert.equal(assetRes.status, 200);
  assert.equal(observedStaticCookie, undefined);
  assert.equal(observedStaticDistinct, undefined);
  assert.deepEqual(observedStaticRawCookies, []);

  const mixedCookieRes = await httpRequest({
    port,
    path: '/api/orders',
    headers: {
      Host: siteHost,
      Cookie: `${devCookie}; app_session=keep-1; ; nimi_dev_rc ; nimi_dev_rc= ; other_nimi_dev_rc=keep-2; nimi_dev_rc_extra=keep-3; ${devCookie} `,
    },
  });
  assert.equal(mixedCookieRes.status, 200);
  assert.equal(mixedCookieRes.text, 'app:/api/orders');
  assert.equal(observedStaticCookie, 'app_session=keep-1; other_nimi_dev_rc=keep-2; nimi_dev_rc_extra=keep-3');
  assert.deepEqual(observedStaticDistinct, ['app_session=keep-1; other_nimi_dev_rc=keep-2; nimi_dev_rc_extra=keep-3']);
  assert.deepEqual(observedStaticRawCookies, ['app_session=keep-1; other_nimi_dev_rc=keep-2; nimi_dev_rc_extra=keep-3']);

  // Multiple raw Cookie headers: pure nimi_dev_rc header is removed while sibling headers retain non-Nimi crumbs.
  const multiHeaderText = await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write([
        'GET /api/orders HTTP/1.1',
        `Host: ${siteHost}`,
        `Cookie: ${devCookie}`,
        `Cookie: app_session=keep-1; ${devCookie}`,
        'Cookie: other_nimi_dev_rc=keep-2; nimi_dev_rc; nimi_dev_rc_extra=keep-3',
        'Connection: close',
        '',
        '',
      ].join('\r\n'));
    });
    const chunks = [];
    socket.on('error', reject);
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  assert.match(multiHeaderText, /^HTTP\/1\.1 200 /u);
  assert.equal(observedStaticCookie, 'app_session=keep-1; other_nimi_dev_rc=keep-2; nimi_dev_rc_extra=keep-3');
  assert.deepEqual(observedStaticDistinct, ['app_session=keep-1', 'other_nimi_dev_rc=keep-2; nimi_dev_rc_extra=keep-3']);
  assert.deepEqual(observedStaticRawCookies, ['app_session=keep-1', 'other_nimi_dev_rc=keep-2; nimi_dev_rc_extra=keep-3']);

  // 7. GET /context restores session; X-Nimi-Expected-Context-Id mismatch returns 409 without clearing cookie
  const healthyStatus = bridgeState;
  bridgeState = { active: false, reasonCode: 'local-development-launcher-unavailable' };
  const unavailable = await httpRequest({
    port, path: '/api/runtime-access/browser/v1/context',
    headers: { ...discoveryHeaders, Cookie: devCookie },
  });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers['set-cookie'], undefined);
  bridgeState = healthyStatus;
  const restored = await httpRequest({
    port,
    path: '/api/runtime-access/browser/v1/context',
    headers: { Host: siteHost, 'Sec-Fetch-Site': 'same-origin', Cookie: devCookie },
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.json().contextId, ctxDto.contextId);
  assert.equal(Object.hasOwn(restored.json(), 'ownerApprovedBindingId'), true);
  assert.equal(restored.json().ownerApprovedBindingId, null);
  const discovered = await httpRequest({ port, path: contextPath, headers: { ...discoveryHeaders, Cookie: devCookie } });
  assert.equal(discovered.status, 200);
  assert.deepEqual(discovered.json(), restored.json());

  const staleCtx = await httpRequest({
    port,
    path: '/api/runtime-access/browser/v1/context',
    headers: {
      Host: siteHost,
      'Sec-Fetch-Site': 'same-origin',
      Cookie: devCookie,
      'X-Nimi-Expected-Context-Id': 'devctx_stale',
    },
  });
  assert.equal(staleCtx.status, 409);
  assert.deepEqual(staleCtx.json(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_MISMATCH' });
  assert.equal(staleCtx.headers['set-cookie'], undefined);

  // 8. POST /connections -> strictly pending (answerSdp: null) -> GET /connections/:id -> answered
  const missingExpected = await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/connections',
    headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'same-origin', Cookie: devCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bindingId: 'local-dev', offerSdp: 'v=0\r\na=offer\r\n' }),
  });
  assert.equal(missingExpected.status, 400);

  const createdConn = await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/connections',
    headers: {
      Host: siteHost,
      Origin: siteOrigin,
      'Sec-Fetch-Site': 'same-origin',
      Cookie: devCookie,
      'X-Nimi-Expected-Context-Id': ctxDto.contextId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ bindingId: 'local-dev', offerSdp: 'v=0\r\na=offer-1\r\n' }),
  });
  assert.equal(createdConn.status, 200);
  const pendingDto = createdConn.json();
  assert.equal(pendingDto.connectionId, 'devconn_1');
  assert.equal(pendingDto.bindingId, 'local-dev');
  assert.equal(pendingDto.status, 'pending');
  assert.equal(pendingDto.answerSdp, null);
  assert.equal(pendingDto.rejectionReason, null);

  const polledConn = await httpRequest({
    port,
    path: `/api/runtime-access/browser/v1/connections/${pendingDto.connectionId}`,
    headers: {
      Host: siteHost,
      'Sec-Fetch-Site': 'same-origin',
      Cookie: devCookie,
      'X-Nimi-Expected-Context-Id': ctxDto.contextId,
    },
  });
  assert.equal(polledConn.status, 200);
  const answeredDto = polledConn.json();
  assert.equal(answeredDto.connectionId, 'devconn_1');
  assert.equal(answeredDto.bindingId, 'local-dev');
  assert.equal(answeredDto.status, 'answered');
  assert.equal(answeredDto.answerSdp, 'v=0\r\na=answer-1\r\n');
  assert.equal(answeredDto.rejectionReason, null);

  // 9. POST /context/end checks X-Nimi-Expected-Context-Id, calls /v1/web/disconnect ONLY, NEVER /v1/web/stop!
  const staleEnd = await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/context/end',
    headers: {
      Host: siteHost,
      Origin: siteOrigin,
      'Sec-Fetch-Site': 'same-origin',
      Cookie: devCookie,
      'X-Nimi-Expected-Context-Id': 'devctx_wrong',
    },
  });
  assert.equal(staleEnd.status, 409);
  assert.equal(staleEnd.headers['set-cookie'], undefined);
  assert.equal(bridgeCalls.some((c) => c.route === '/v1/web/disconnect'), false);

  const disconnect = mockBridge.disconnectWebPeers;
  let attempts = 0;
  mockBridge.disconnectWebPeers = async (input) => {
    if (++attempts === 1) {
      assert.deepEqual(input.connectionIds, ['devconn_1']);
      return { ok: false, reasonCode: 'local-development-launcher-unavailable' };
    }
    return disconnect(input);
  };
  const connecting = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const originalConnect = mockBridge.connectWebPeer;
  mockBridge.connectWebPeer = async (input) => {
    connecting.resolve();
    await answer.promise;
    return originalConnect(input);
  };
  const late = httpRequest({
    port, method: 'POST', path: '/api/runtime-access/browser/v1/connections',
    headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'same-origin', Cookie: devCookie,
      'X-Nimi-Expected-Context-Id': ctxDto.contextId, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bindingId: 'local-dev', offerSdp: 'late offer' }),
  });
  await connecting.promise;
  const endSession = () => httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/context/end',
    headers: {
      Host: siteHost,
      Origin: siteOrigin,
      'Sec-Fetch-Site': 'same-origin',
      Cookie: devCookie,
      'X-Nimi-Expected-Context-Id': ctxDto.contextId,
    },
  });
  const failed = await endSession();
  assert.equal(failed.status, 502);
  assert.equal(failed.headers['set-cookie'], undefined);
  const ended = await endSession();
  assert.equal(ended.status, 200);
  assert.deepEqual(ended.json(), { ended: true });
  assert.match(ended.headers['set-cookie'][0], /^nimi_dev_rc=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0;/);
  const disconnectCalls = bridgeCalls.filter((c) => c.route === '/v1/web/disconnect');
  assert.equal(disconnectCalls.length, 1);
  assert.deepEqual(disconnectCalls[0].connectionIds, ['devconn_1']);
  assert.equal(bridgeCalls.some((c) => c.route === '/v1/web/stop'), false);

  answer.resolve();
  assert.equal((await late).status, 401);
  assert.deepEqual(bridgeCalls.filter(c => c.route === '/v1/web/disconnect').at(-1).connectionIds, ['devconn_2']);

  // 10. accountGeneration mismatch during /token and /context fails closed and clears cookie
  const pkceSwitch = makePkce();
  const silentBeforeSwitch = await httpRequest({
    port,
    path: '/account/connect?' + new URLSearchParams({
      client_id: localWeb.config.clientId,
      redirect_uri: localWeb.config.redirectUri,
      code_challenge: pkceSwitch.challenge,
      code_challenge_method: 'S256',
      state: pkceSwitch.state,
      prompt: 'none',
      expected_account_id: 'acct-alice',
      source_revision: '2',
    }).toString(),
    headers: { Host: officialHost },
  });
  const codeBeforeSwitch = new URL(silentBeforeSwitch.headers.location).searchParams.get('code');
  assert.ok(codeBeforeSwitch);
  // Home switches account BEFORE /token is called -> /token MUST reject!
  bridgeState = {
    ...bridgeState,
    account: { ...bridgeState.account, accountId: 'acct-bob', displayName: 'Bob', accountGeneration: 'gen-2' },
  };
  const rejectedToken = await httpRequest({
    port,
    method: 'POST',
    path: '/api/runtime-access/browser/v1/token',
    headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: localWeb.config.clientId,
      redirectUri: localWeb.config.redirectUri,
      authorizationCode: codeBeforeSwitch,
      codeVerifier: pkceSwitch.verifier,
    }),
  });
  assert.equal(rejectedToken.status, 401);

  // Now sign in cleanly as Bob (gen-2), then flip Home to gen-3 -> GET /context returns 401 and clears cookie!
  async function signInBob() {
    const pkceBob = makePkce();
    const silentBob = await httpRequest({
      port,
      path: '/account/connect?' + new URLSearchParams({
        client_id: localWeb.config.clientId,
        redirect_uri: localWeb.config.redirectUri,
        code_challenge: pkceBob.challenge,
        code_challenge_method: 'S256',
        state: pkceBob.state,
        prompt: 'none',
        expected_account_id: 'acct-bob',
        source_revision: '2',
      }).toString(),
      headers: { Host: officialHost },
    });
    const bobCode = new URL(silentBob.headers.location).searchParams.get('code');
    const bobToken = await httpRequest({
      port,
      method: 'POST',
      path: '/api/runtime-access/browser/v1/token',
      headers: { Host: siteHost, Origin: siteOrigin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: localWeb.config.clientId,
        redirectUri: localWeb.config.redirectUri,
        authorizationCode: bobCode,
        codeVerifier: pkceBob.verifier,
      }),
    });
    assert.equal(bobToken.status, 200);
    return bobToken;
  }
  const bobToken = await signInBob();
  const bobCookie = bobToken.headers['set-cookie'][0].split(';')[0];

  bridgeState = {
    ...bridgeState,
    account: { ...bridgeState.account, accountGeneration: 'gen-3' },
  };
  const invalidated = await httpRequest({
    port,
    path: '/api/runtime-access/browser/v1/context',
    headers: { Host: siteHost, 'Sec-Fetch-Site': 'same-origin', Cookie: bobCookie },
  });
  assert.equal(invalidated.status, 401);
  assert.deepEqual(invalidated.json(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
  assert.match(invalidated.headers['set-cookie'][0], /^nimi_dev_rc=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0;/);

  const notify = (notice, token = noticeToken, runId = 'dev-run-live') => httpRequest({
    port, method: 'POST', path: '/_nimi/local-web/context-end',
    headers: { Host: officialHost, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId, ...notice }),
  });
  for (const scope of ['account-change', 'sign-out', 'run']) {
    const token = await signInBob();
    const headers = { Host: siteHost, 'Sec-Fetch-Site': 'same-origin', Cookie: token.headers['set-cookie'][0].split(';')[0],
      'X-Nimi-Expected-Context-Id': token.json().contextId };
    const endpoint = { port, path: '/api/runtime-access/browser/v1/context' };
    const waiting = httpRequest({ ...endpoint, headers: { ...headers, 'X-Nimi-Local-Dev-Watch': 'context-end' },
      signal: AbortSignal.timeout(5000) });
    const runEnded = { kind: 'run-ended' };
    assert.equal((await notify(runEnded, 'wrong')).status, 403);
    assert.equal((await notify(runEnded, noticeToken, 'some-other-run')).status, 400);
    assert.equal((await notify({ kind: 'account-status' })).status, 400);
    const bob = bridgeState.account;
    // The launcher sampled an earlier generation before this login reached Home.
    assert.equal((await notify({ kind: 'account-status', account: { accountId: bob.accountId, accountGeneration: 'gen-2' } })).status, 204);
    assert.equal((await httpRequest({ ...endpoint, headers })).status, 200);
    if (scope === 'run') {
      assert.equal((await notify(runEnded)).status, 204);
    } else {
      const account = scope === 'sign-out' ? null : { ...bob, accountGeneration: 'gen-4' };
      bridgeState = { ...bridgeState, account, reasonCode: account ? null : 'local-development-account-required' };
      assert.equal((await notify({ kind: 'account-status', account })).status, 204);
      bridgeState = { ...bridgeState, account: bob, reasonCode: null };
    }
    const notice = await waiting;
    assert.equal(notice.status, 401);
    assert.deepEqual(notice.json(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
    assert.equal(notice.headers['set-cookie'], undefined);
  }
});

test('hard production firewall rejects NIMI_WEB_LOCAL_DEV=1 in release/non-serve builds and never loads web-local-dev.mjs', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-release-firewall-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shijing', version: '1.0.0', private: true }));
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml({
    schema_version: 2,
    app_id: 'nimi.shijing',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    locales: { en: { display_name: 'ShiJing', summary: 'ShiJing web app' } },
    public_slug: 'shijing',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: { web: { command: 'pnpm run dev:web-renderer' } },
  }));
  writeFileSync(path.join(root, 'pnpm-lock.yaml'), stringifyYaml({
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

  // 1. release: true + NIMI_WEB_LOCAL_DEV=1 MUST throw immediately
  await assert.rejects(
    () => webPluginConfig({
      root,
      serve: false,
      release: true,
      credentialMode: 'same-origin-cookie',
      env: { NIMI_WEB_LOCAL_DEV: '1' },
    }),
    /not allowed in Web release builds/,
  );

  // 2. serve: false + NIMI_WEB_LOCAL_DEV=1 MUST throw immediately
  await assert.rejects(
    () => webPluginConfig({
      root,
      serve: false,
      release: false,
      credentialMode: 'same-origin-cookie',
      env: { NIMI_WEB_LOCAL_DEV: '1' },
    }),
    /requires Vite serve mode/,
  );

  // 3. Verify in an isolated Node process that release: true NEVER imports web-local-dev.mjs
  const webDevUrl = new URL('./vite-config.fixture.mjs', import.meta.url).href;
  const script = `
    import { registerHooks } from 'node:module';
    const loaded = [];
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.includes('web-local-dev')) loaded.push(specifier);
        return nextResolve(specifier, context);
      },
    });
    const { webPluginConfig } = await import(${JSON.stringify(webDevUrl)});
    const cfg = await webPluginConfig({ root: ${JSON.stringify(root)}, serve: false, release: true, credentialMode: 'same-origin-cookie', env: {} });
    const parsed = JSON.parse(cfg.define.__NIMI_APP_WEB_CONFIG__);
    if (parsed.localDev !== undefined) throw new Error('localDev leaked into release config');
    if (loaded.length > 0) throw new Error('web-local-dev was loaded during release: ' + loaded.join(','));
  `;
  const proc = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);

  // 4. serve: true + NIMI_WEB_LOCAL_DEV=1 returns HTTP loopback Vite config with localDev: true
  const devCfg = await webPluginConfig({
    root,
    serve: true,
    release: false,
    credentialMode: 'same-origin-cookie',
    env: { NIMI_WEB_LOCAL_DEV: '1', NIMI_WEB_LOCAL_DEV_PORT: '4666' },
  });
  const parsedDev = JSON.parse(devCfg.define.__NIMI_APP_WEB_CONFIG__);
  assert.equal(parsedDev.localDev, true);
  assert.equal(parsedDev.credentialMode, 'same-origin-cookie');
  assert.match(parsedDev.realmBaseUrl, /^http:\/\/shijing-[a-f0-9]{16}\.localhost:4666$/u);
  assert.equal(parsedDev.officialWebBaseUrl, 'http://127.0.0.1:4666');
  assert.equal(devCfg.server.host, '127.0.0.1');
  assert.equal(devCfg.server.port, 4666);
  assert.equal(devCfg.server.strictPort, true);
  assert.equal(devCfg.server.https, undefined);
  assert.deepEqual(devCfg.server.allowedHosts, [new URL(parsedDev.realmBaseUrl).hostname, '127.0.0.1']);

  // 5. Desktop bridge client throws clear errors for developer mode off / account required / consent denied
  const bridge = createDesktopWebBridgeClient({
    endpoint: 'http://127.0.0.1:43210',
    callerToken: 'c'.repeat(64),
    fetch: async () => new Response(JSON.stringify({
      status: 'error',
      reasonCode: 'local-development-developer-mode-disabled',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  return assert.rejects(
    () => bridge.startWebRun({ appId: 'nimi.shijing', projectRoot: root, origin: 'http://shijing.localhost:4666' }),
    /Developer Mode is disabled/u,
  );
});

test('App-owned Node servers mount the supervised carrier before their framework', async (t) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nimi-local-node-server-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = { app_id: 'nimi.node-app', local_development: { web: { command: 'pnpm run dev:web' } } };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml(manifest));
  const ownerStatus = {
    status: 'ok', active: true, developerMode: true,
    account: { accountId: 'account-a', accountGeneration: '1' },
    app: { appId: manifest.app_id, displayName: 'Node App', appAccess: ['runtime.consume'], capabilityContractRefs: [] },
    sourceRevision: 1,
  };
  const desktop = http.createServer((req, res) => {
    assert.equal(req.url, '/v1/web/status');
    assert.equal(req.headers.authorization, 'Bearer ' + 'a'.repeat(64));
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ownerStatus));
  });
  await new Promise(resolve => desktop.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => desktop.close(resolve)));
  const { descriptorPath } = writePresenceFile(root, `http://127.0.0.1:${desktop.address().port}`);
  t.mock.property(process, 'env', { ...process.env, NODE_ENV: 'development',
    NIMI_WEB_LOCAL_DEV: '1', NIMI_WEB_LOCAL_DEV_RUN_ID: 'dev-run-node',
    NIMI_WEB_LOCAL_DEV_REGISTRATION_HANDLE: 'b'.repeat(64), NIMI_WEB_LOCAL_DEV_PRESENCE_PATH: descriptorPath,
  });

  await t.test('Connect/Express-style static rendering retains its product route without receiving session cookies', async (t) => {
    let middleware;
    const server = http.createServer((req, res) => middleware(req, res, () => {
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headersDistinct.cookie, undefined);
      assert.equal(req.rawHeaders.some((name, i) => i % 2 === 0 && name.toLowerCase() === 'cookie'), false);
      res.end(`workspace:${req.url}`);
    }));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const port = server.address().port;
    const { site } = readLocalWebDevelopment(manifest, { root, port });
    process.env.NIMI_WEB_LOCAL_DEV_ORIGIN = site.origin;
    process.env.NIMI_WEB_LOCAL_DEV_PORT = String(port);
    const dev = await createNimiLocalWebDevServer({ root });
    middleware = dev.middleware;
    assert.equal(dev.host, '127.0.0.1');
    assert.equal(dev.port, port);
    assert.deepEqual(dev.config, readLocalWebDevelopment(manifest, { root, port }).config);
    const page = await httpRequest({ port, path: '/workspace', headers: { Host: site.host, Cookie: 'nimi_dev_rc=not-for-renderer' } });
    assert.equal(page.text, 'workspace:/workspace');
    assert.equal((await httpRequest({ port, path: '/workspace', headers: { Host: 'foreign.example' } })).status, 421);
    assert.equal((await httpRequest({ port, path: '/.env', headers: { Host: site.host } })).status, 403);
  });

  await t.test('a native Node listener for Next delegates pages and keeps coordination on the managed origin', async (t) => {
    let dev;
    const handle = async (req, res) => {
      if (req.url === '/failed-page') throw new Error('Page render failed');
      if (req.url === '/failed-stream') {
        await new Promise(resolve => res.write('partial page', resolve));
        throw new Error('Page render interrupted');
      }
      res.end(`next:${req.url}`);
    };
    const server = http.createServer((req, res) => dev.middleware(req, res, () => handle(req, res)));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const port = server.address().port;
    const { site } = readLocalWebDevelopment(manifest, { root, port });
    process.env.NIMI_WEB_LOCAL_DEV_ORIGIN = site.origin;
    process.env.NIMI_WEB_LOCAL_DEV_PORT = String(port);
    dev = await createNimiLocalWebDevServer({ root });
    const headers = { Host: site.host, 'Sec-Fetch-Site': 'same-origin' };
    assert.equal((await httpRequest({ port, path: '/diagram/1', headers })).text, 'next:/diagram/1');
    assert.equal((await httpRequest({ port, path: '/failed-page', headers })).status, 500);
    await assert.rejects(httpRequest({ port, path: '/failed-stream', headers, signal: AbortSignal.timeout(2_000) }),
      { code: 'ECONNRESET' });
    assert.equal((await httpRequest({ port, path: '/api/app-private', headers })).text, 'next:/api/app-private');
    assert.equal((await httpRequest({ port, path: '/api/runtime-access', headers })).status, 404);
    assert.equal((await httpRequest({ port, path: '/api/runtime-access/token', headers })).status, 404);
    const cold = await httpRequest({ port, path: '/api/runtime-access/browser/v1/context', headers });
    assert.equal(cold.status, 401);
    assert.deepEqual(cold.json(), { reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });
    assert.equal((await httpRequest({ port, path: '/api/runtime-access/browser/v1/context',
      headers: { ...headers, 'X-Nimi-Optional-Context': '1' } })).status, 204);
  });

  await t.test('supervised carrier middleware admits true IPv6/dual-stack loopback and rejects non-loopback sockets with 403', async (t) => {
    let dev;
    const server = http.createServer((req, res) => dev.middleware(req, res, () => res.end('loopback-ok')));
    let ipv6Ready = false;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '::1', resolve);
      });
      ipv6Ready = true;
    } catch {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    }
    t.after(() => new Promise(resolve => server.close(resolve)));
    const port = server.address().port;
    const { site } = readLocalWebDevelopment(manifest, { root, port });
    process.env.NIMI_WEB_LOCAL_DEV_ORIGIN = site.origin;
    process.env.NIMI_WEB_LOCAL_DEV_PORT = String(port);
    dev = await createNimiLocalWebDevServer({ root });

    if (ipv6Ready) {
      const ipv6Res = await new Promise((resolve, reject) => {
        const req = http.request({ host: '::1', family: 6, port, path: '/workspace', headers: { Host: site.host } }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(ipv6Res.status, 200);
      assert.equal(ipv6Res.text, 'loopback-ok');
    }

    const invokeMiddleware = (localAddress, remoteAddress, localPort = port) => new Promise((resolve) => {
      let calledNext = false;
      const req = {
        url: '/workspace',
        method: 'GET',
        headers: { host: site.host },
        headersDistinct: {},
        rawHeaders: ['Host', site.host],
        socket: { localAddress, remoteAddress, localPort },
      };
      const res = {
        statusCode: 0,
        headersSent: false,
        writableEnded: false,
        writeHead(status) { this.statusCode = status; this.headersSent = true; },
        end() { this.writableEnded = true; resolve({ status: this.statusCode, calledNext }); },
      };
      dev.middleware(req, res, () => {
        calledNext = true;
        resolve({ status: 200, calledNext });
      });
    });

    for (const [localAddr, remoteAddr] of [
      ['127.0.0.1', '127.0.0.1'],
      ['::1', '::1'],
      ['::ffff:127.0.0.1', '::ffff:127.0.0.1'],
      ['::FFFF:127.0.0.1', '::ffff:7f00:1'],
      ['::ffff:7f00:0001', '::FFFF:7F00:0001'],
    ]) {
      const outcome = await invokeMiddleware(localAddr, remoteAddr);
      assert.equal(outcome.status, 200, `${localAddr} / ${remoteAddr} should be admitted`);
      assert.equal(outcome.calledNext, true);
    }

    for (const badAddr of [
      '::',
      '0.0.0.0',
      'fe80::1',
      'fc00::1',
      'fd00::1',
      '2001:db8::1',
      '::ffff:192.168.1.10',
      '::ffff:127.0.0.2',
      '127.0.0.2',
      '192.168.1.10',
      undefined,
    ]) {
      assert.deepEqual(await invokeMiddleware('127.0.0.1', badAddr), { status: 403, calledNext: false });
      assert.deepEqual(await invokeMiddleware(badAddr, '127.0.0.1'), { status: 403, calledNext: false });
    }
    assert.deepEqual(await invokeMiddleware('::1', '::1', port + 1), { status: 403, calledNext: false });

    assert.equal(exactDevelopmentOrigin('http://[::1]:3002', 'NIMI_DEV_REALM_URL'), 'http://[::1]:3002');
    for (const badOrigin of [
      'http://[::]:3002',
      'http://[fe80::1]:3002',
      'http://[fc00::1]:3002',
      'http://[2001:db8::1]:3002',
      'http://[::ffff:127.0.0.1]:3002',
    ]) {
      assert.throws(() => exactDevelopmentOrigin(badOrigin, 'NIMI_DEV_REALM_URL'), /HTTPS origin/u);
    }
  });

  ownerStatus.app.appId = 'nimi.other';
  await assert.rejects(createNimiLocalWebDevServer({ root }), /Nimi Home must supervise/);
  process.env.NIMI_WEB_LOCAL_DEV_ORIGIN = 'http://other.localhost:4700';
  await assert.rejects(createNimiLocalWebDevServer({ root }), /does not match/);
  process.env.NODE_ENV = 'production';
  await assert.rejects(createNimiLocalWebDevServer({ root }), /nimi-app dev/);
  process.env.NODE_ENV = 'development';
  delete process.env.NIMI_WEB_LOCAL_DEV_RUN_ID;
  await assert.rejects(createNimiLocalWebDevServer({ root }), /nimi-app dev/);
});

test('Vite plugin configureServer dynamically loads web-local-dev.mjs and serves live HTTP loopback routes', async (t) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nimi-vite-local-live-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'shijing', version: '1.0.0', private: true }));
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringifyYaml({
    schema_version: 2,
    app_id: 'nimi.shijing',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    locales: { en: { display_name: 'ShiJing', summary: 'ShiJing web app' } },
    public_slug: 'shijing',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    local_development: { web: { command: 'pnpm run dev:web-renderer' } },
  }));
  writeFileSync(path.join(root, 'pnpm-lock.yaml'), stringifyYaml({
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
  const desktop = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/v1/web/status') {
        res.end(JSON.stringify({
          status: 'ok',
          active: true,
          developerMode: true,
          account: {
            accountId: 'acct-live',
            displayName: 'Live User',
            handle: null,
            avatarUrl: null,
            accountGeneration: 'rev-live',
          },
          app: {
            appId: 'nimi.shijing',
            displayName: 'ShiJing',
            appAccess: ['runtime.consume'],
            capabilityContractRefs: [],
          },
          sourceRevision: 1,
        }));
        return;
      }
      res.end(JSON.stringify({ status: 'ok' }));
    });
  });
  await new Promise((resolve) => desktop.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => desktop.close(resolve)));
  const { descriptorPath } = writePresenceFile(root, `http://127.0.0.1:${desktop.address().port}`);

  let vite;
  const httpServer = http.createServer((req, res) => vite.middlewares(req, res));
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => httpServer.close(resolve)));
  const port = httpServer.address().port;

  const cfg = await webPluginConfig({
    root,
    serve: true,
    release: false,
    credentialMode: 'same-origin-cookie',
    env: {
      NIMI_WEB_LOCAL_DEV: '1',
      NIMI_WEB_LOCAL_DEV_PORT: String(port),
      NIMI_WEB_LOCAL_DEV_RUN_ID: 'dev-run-vite-live',
      NIMI_WEB_LOCAL_DEV_PRESENCE_PATH: descriptorPath,
    },
  });
  vite = await createViteServer({
    ...cfg,
    root,
    configFile: false,
    logLevel: 'silent',
    server: { ...cfg.server, middlewareMode: true, hmr: false },
  });
  t.after(() => vite.close());

  const config = JSON.parse(cfg.define.__NIMI_APP_WEB_CONFIG__);
  const pkce = makePkce();
  const page = await httpRequest({
    port,
    path: '/account/connect?' + new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state: pkce.state,
    }).toString(),
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(page.status, 200);
  assert.match(page.text, /Live User/);
  assert.match(page.text, /local-auth-confirm/);
  assert.match(page.text, /local-auth-cancel/);
});

test('nimi-app CLI parses --port for dev and rejects --port on non-dev commands', () => {
  const cliPath = path.resolve(import.meta.dirname, '../bin/nimi-app.mjs');
  const help = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--port 1024\.\.65535/);

  const badCheck = spawnSync(process.execPath, [cliPath, 'check', '--port', '4500'], { encoding: 'utf8' });
  assert.notEqual(badCheck.status, 0);
  assert.match(badCheck.stderr, /--port is available only for dev/);
});

test('local Web dev emits COOP/COEP/CORP on App origin and /__nimi/shell/dev/* when cross_origin_isolation: true without affecting /account/connect', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-local-web-coi-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'local-coi-app',
    version: '0.1.0',
    private: true,
    scripts: { 'dev:web': 'vite' },
  }));
  mkdirSync(path.join(root, 'node_modules', '@nimiplatform', 'app-shell', 'dist', 'browser'), { recursive: true });
  writeFileSync(
    path.join(root, 'node_modules', '@nimiplatform', 'app-shell', 'package.json'),
    JSON.stringify({ name: '@nimiplatform/app-shell', version: '0.26.0', main: './dist/index.js' }),
  );
  writeFileSync(path.join(root, 'node_modules', '@nimiplatform', 'app-shell', 'dist', 'index.js'), 'export {};\n');
  writeFileSync(path.join(root, 'node_modules', '@nimiplatform', 'app-shell', 'dist', 'browser', 'shell.js'), 'export const devShell = 1;\n');
  writeFileSync(path.join(root, 'nimi.app.yaml'), [
    'schema_version: 2',
    'app_id: local.coi-app',
    'profile: standalone',
    'manifest_role: submitted-input',
    'carriers: [web]',
    'locales:',
    '  en:',
    '    display_name: Local COI App',
    '    summary: Local COI test',
    'public_slug: local-coi',
    'cross_origin_isolation: true',
    'app_access: [runtime.consume]',
    'storage_policy: { kind: nimi-mediated-default }',
    'local_development:',
    '  web:',
    '    command: pnpm run dev:web',
    '',
  ].join('\n'));
  writeFileSync(path.join(root, 'index.html'), '<!doctype html><html><head></head><body>ok</body></html>');

  const desktop = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        active: true,
        developerMode: true,
        account: { accountId: 'acct-coi', displayName: 'COI User', accountGeneration: '1' },
        app: { appId: 'local.coi-app', displayName: 'Local COI App', appAccess: ['runtime.consume'], capabilityContractRefs: [] },
        sourceRevision: 1,
      }));
    });
  });
  await new Promise((resolve) => desktop.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => desktop.close(resolve)));
  const { descriptorPath } = writePresenceFile(root, `http://127.0.0.1:${desktop.address().port}`);

  let vite;
  const httpServer = http.createServer((req, res) => vite.middlewares(req, res));
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => httpServer.close(resolve)));
  const port = httpServer.address().port;

  const cfg = await webPluginConfig({
    root,
    serve: true,
    release: false,
    credentialMode: 'same-origin-cookie',
    env: {
      NIMI_WEB_LOCAL_DEV: '1',
      NIMI_WEB_LOCAL_DEV_PORT: String(port),
      NIMI_WEB_LOCAL_DEV_RUN_ID: 'dev-run-coi',
      NIMI_WEB_LOCAL_DEV_PRESENCE_PATH: descriptorPath,
    },
  });
  vite = await createViteServer({
    ...cfg,
    root,
    configFile: false,
    logLevel: 'silent',
    server: { ...cfg.server, middlewareMode: true, hmr: false },
  });
  t.after(() => vite.close());

  const config = JSON.parse(cfg.define.__NIMI_APP_WEB_CONFIG__);
  const appHost = new URL(config.realmBaseUrl).host;
  const appPage = await httpRequest({ port, path: '/', headers: { Host: appHost } });
  assert.equal(appPage.status, 200);
  assert.equal(appPage.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(appPage.headers['cross-origin-embedder-policy'], 'require-corp');
  assert.equal(appPage.headers['cross-origin-resource-policy'], 'same-origin');

  const devShell = await httpRequest({ port, path: '/__nimi/shell/dev/shell.js', headers: { Host: appHost } });
  assert.equal(devShell.status, 200);
  assert.equal(devShell.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(devShell.headers['cross-origin-embedder-policy'], 'require-corp');
  assert.equal(devShell.headers['cross-origin-resource-policy'], 'same-origin');

  const pkce = makePkce();
  const connectPage = await httpRequest({
    port,
    path: '/account/connect?' + new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      state: pkce.state,
    }).toString(),
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(connectPage.status, 200);
  assert.equal(connectPage.headers['cross-origin-opener-policy'], undefined);
  assert.equal(connectPage.headers['cross-origin-embedder-policy'], undefined);
});

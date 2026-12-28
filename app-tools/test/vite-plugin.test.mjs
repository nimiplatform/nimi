import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build as viteBuild } from 'vite';
import YAML from 'yaml';
import { normalizeReleaseShellBootstrap } from '../lib/web-shell-bootstrap.mjs';
import {
  DEV_PREVIEW_SANDBOX_PATH,
  DEV_SHELL_JS_PATH,
  DEV_SHELL_PRELOAD_PATH,
  STANDALONE_SHELL_JS_FILE,
  STANDALONE_SHELL_PRELOAD_FILE,
  buildDevInjectedHeadHtml,
  nimiAppVitePlugin,
  parseAppManifestV2,
  projectShellBootstrapFromManifest,
  resolveAppShellBrowserDir,
  serializeSafeJsonForScript,
} from '../lib/vite-plugin.mjs';
import { hostedWebIdentity } from '../lib/app-identifiers.mjs';

const PUBLISHED_LOCK_YAML = YAML.stringify({
  lockfileVersion: '9.0',
  importers: {
    '.': {
      dependencies: {
        '@nimiplatform/sdk': { specifier: '^0.24.0-rc.20', version: '0.24.0-rc.20' },
        '@nimiplatform/app-shell': { specifier: '^0.24.0-rc.32', version: '0.24.0-rc.32' },
      },
    },
  },
});

function writeV2Project(manifestOverrides = {}, files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-vite-plugin-'));
  const manifest = {
    schema_version: 2,
    app_id: 'acme.viewer',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['managed-web', 'web'],
    locales: {
      en: {
        display_name: 'Acme </script> & Viewer',
        summary: 'Test viewer',
      },
    },
    surface_tone: 'dark',
    access_mode: 'guest-preview',
    app_access: ['runtime.consume'],
    ai_slots: [
      { slot_id: 'main', capability_contract: 'text.generate', label: 'Main Model', required: true },
    ],
    storage_policy: { kind: 'nimi-mediated-default' },
    ...manifestOverrides,
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), YAML.stringify(manifest), 'utf8');
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'acme-viewer', version: '0.2.0', private: true }), 'utf8');
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return root;
}

function createFakeShellDist() {
  const dir = mkdtempSync(path.join(tmpdir(), 'nimi-shell-dist-'));
  writeFileSync(path.join(dir, 'shell.js'), 'export const nimiShellDev = true;\n', 'utf8');
  writeFileSync(path.join(dir, 'shell-preload.js'), 'globalThis.__NIMI_PRELOAD__ = true;\n', 'utf8');
  return dir;
}

async function runMiddlewareChain(middlewares, method, urlPath) {
  let finalStatus = 200;
  let finalHeaders = {};
  let body = '';
  let ended = false;

  const res = {
    writeHead(status, headers = {}) {
      finalStatus = status;
      finalHeaders = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
      return res;
    },
    end(chunk) {
      if (chunk !== undefined) body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      ended = true;
    },
  };
  const req = { method, url: urlPath, headers: {} };

  let index = 0;
  const next = () => {
    if (ended || index >= middlewares.length) return;
    const fn = middlewares[index++];
    fn(req, res, next);
  };
  next();
  return { status: finalStatus, headers: finalHeaders, body, ended };
}

test('serializeSafeJsonForScript escapes script-breaking characters', () => {
  const escaped = serializeSafeJsonForScript({ name: '</script><img src=x>&\u2028\u2029' });
  assert.equal(escaped.includes('</script>'), false);
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
  assert.equal(escaped.includes('&'), false);
  assert.equal(escaped.includes('\u2028'), false);
  assert.equal(escaped.includes('\u2029'), false);
  assert.deepEqual(JSON.parse(escaped), { name: '</script><img src=x>&\u2028\u2029' });
});

test('injects #nimi-shell-bootstrap and shell.js in dev, plus single-track shell-preload.js ONLY for pc-app-tunnel (ZERO SW)', async () => {
  const directRoot = writeV2Project();
  const tunnelRoot = writeV2Project({
    app_access: ['runtime.consume', 'remote.tunnel'],
    remote_access: {
      mode: 'pc-app-tunnel',
      routes: [{ path: '/api/workspaces', methods: ['GET'] }],
    },
  });
  const nativeRoot = writeV2Project({ carriers: ['native'] });

  try {
    const directPlugin = nimiAppVitePlugin({ root: directRoot });
    await directPlugin.config({}, { command: 'serve', mode: 'development' });
    const directHtml = directPlugin.transformIndexHtml('<!doctype html><html><head><title>App</title></head><body></body></html>');
    assert.ok(directHtml.includes('id="nimi-shell-bootstrap"'));
    assert.ok(directHtml.includes(`<script type="module" src="${DEV_SHELL_JS_PATH}"></script>`));
    assert.equal(directHtml.includes('shell-preload.js'), false, 'direct mode must not inject shell-preload.js');
    assert.equal(directHtml.includes('tunnel-sw.js'), false, 'Service Worker tunnel must never be injected (1A)');
    assert.equal(directHtml.includes('</script> & Viewer'), false, 'displayName must be XSS-escaped inside JSON script');

    const tunnelPlugin = nimiAppVitePlugin({ root: tunnelRoot });
    await tunnelPlugin.config({}, { command: 'serve', mode: 'development' });
    const tunnelHtml = tunnelPlugin.transformIndexHtml('<!doctype html><html><head></head><body></body></html>');
    const preloadIdx = tunnelHtml.indexOf(`<script src="${DEV_SHELL_PRELOAD_PATH}"></script>`);
    const shellIdx = tunnelHtml.indexOf(`<script type="module" src="${DEV_SHELL_JS_PATH}"></script>`);
    assert.ok(preloadIdx > 0, 'pc-app-tunnel must inject blocking shell-preload.js');
    assert.ok(shellIdx > preloadIdx, 'shell-preload.js must precede shell.js');
    assert.equal(tunnelHtml.includes('tunnel-sw.js'), false, 'zero SW in pc-app-tunnel (1A)');

    const nativePlugin = nimiAppVitePlugin({ root: nativeRoot });
    await nativePlugin.config({}, { command: 'serve', mode: 'development' });
    const nativeHtml = nativePlugin.transformIndexHtml('<!doctype html><html><head></head><body></body></html>');
    assert.ok(nativeHtml.includes('id="nimi-shell-bootstrap"'));
    assert.equal(nativeHtml.includes(DEV_SHELL_JS_PATH), false, 'native carrier bundles @nimiplatform/app-shell/runtime instead of dev shell.js');
  } finally {
    rmSync(directRoot, { recursive: true, force: true });
    rmSync(tunnelRoot, { recursive: true, force: true });
    rmSync(nativeRoot, { recursive: true, force: true });
  }
});

test('serves /__nimi/shell/dev/{shell.js,shell-preload.js}, fails closed 404 on other /__nimi/* and unmatched /api/* while preserving app /api/* routes', async () => {
  const root = writeV2Project();
  const shellDir = createFakeShellDist();
  try {
    const plugin = nimiAppVitePlugin({ root, shellDistDir: shellDir });
    await plugin.config({}, { command: 'serve', mode: 'development' });

    const preMiddlewares = [];
    const postMiddlewares = [];
    const fakeServer = {
      config: { publicDir: path.join(root, 'public') },
      middlewares: {
        use(fn) {
          preMiddlewares.push(fn);
        },
      },
    };
    const registerPost = await plugin.configureServer(fakeServer);
    // Simulate an App-owned middleware registered BEFORE post-middleware
    const appApiMiddleware = (req, res, next) => {
      if (req.url === '/api/workspaces') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      next();
    };
    const fakePostServer = {
      middlewares: {
        use(fn) {
          postMiddlewares.push(fn);
        },
      },
    };
    const origMiddlewares = fakeServer.middlewares;
    fakeServer.middlewares = fakePostServer.middlewares;
    registerPost();
    fakeServer.middlewares = origMiddlewares;

    const chain = [...preMiddlewares, appApiMiddleware, ...postMiddlewares];

    const shellJs = await runMiddlewareChain(chain, 'GET', DEV_SHELL_JS_PATH);
    assert.equal(shellJs.status, 200);
    assert.equal(shellJs.headers['x-nimi-shell-version'], 'dev');
    assert.ok(shellJs.body.includes('nimiShellDev'));

    const preloadJs = await runMiddlewareChain(chain, 'GET', DEV_SHELL_PRELOAD_PATH);
    assert.equal(preloadJs.status, 200);
    assert.ok(preloadJs.body.includes('__NIMI_PRELOAD__'));

    const swProbe = await runMiddlewareChain(chain, 'GET', '/__nimi/tunnel-sw.js');
    assert.equal(swProbe.status, 404);

    const otherNimi = await runMiddlewareChain(chain, 'GET', '/__nimi/shell/v1/shell.js');
    assert.equal(otherNimi.status, 404);

    const appRoute = await runMiddlewareChain(chain, 'GET', '/api/workspaces');
    assert.equal(appRoute.status, 200);
    assert.deepEqual(JSON.parse(appRoute.body), { ok: true });

    const unmatchedApi = await runMiddlewareChain(chain, 'GET', '/api/does-not-exist');
    assert.equal(unmatchedApi.status, 404);
    assert.equal(JSON.parse(unmatchedApi.body).reasonCode, 'NOT_FOUND');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(shellDir, { recursive: true, force: true });
  }
});

test('web-release bundle metadata aligns 100% with apps/hosted-web/shell-bootstrap.mjs normalizeReleaseShellBootstrap', async () => {
  const root = writeV2Project({
    public_slug: 'acme-viewer',
    app_access: ['runtime.consume', 'remote.tunnel'],
    remote_access: {
      mode: 'pc-app-tunnel',
      routes: [{ path: '/api/workspaces', methods: ['GET'] }],
    },
  }, {
    'pnpm-lock.yaml': PUBLISHED_LOCK_YAML,
  });
  try {
    const plugin = nimiAppVitePlugin({
      root,
      release: true,
      env: { NIMI_WEB_VERSION: '1.2.3' },
    });
    const releaseConfig = await plugin.config({}, { command: 'build', mode: 'web-release' });
    assert.equal(releaseConfig.build.outDir, 'dist/renderer');
    const emitted = [];
    plugin.generateBundle.call({
      emitFile(file) {
        emitted.push(file);
      },
    });
    const bundleFile = emitted.find((f) => f.fileName === 'nimi-web-bundle.json');
    assert.ok(bundleFile, 'expected nimi-web-bundle.json to be emitted');
    const bundleInfo = JSON.parse(bundleFile.source);
    assert.equal(bundleInfo.shell_bootstrap.appId, 'acme.viewer');
    assert.equal(bundleInfo.shell_bootstrap.slug, 'acme-viewer');
    assert.equal(bundleInfo.shell_bootstrap.accessMode, 'guest-preview');
    assert.equal(bundleInfo.shell_bootstrap.surfaceTone, 'dark');
    assert.equal(bundleInfo.shell_bootstrap.remoteAccess.mode, 'pc-app-tunnel');
    assert.equal(bundleInfo.shell_bootstrap.aiSlots.length, 1);

    const context = {
      product: {
        app_id: 'acme.viewer',
        slug: 'acme-viewer',
        display_name: 'Acme </script> & Viewer',
      },
      web: {
        client_id: bundleInfo.client_id,
        source_revision: 1,
      },
      officialRealm: {
        webOrigin: bundleInfo.official_web_url,
        environmentId: bundleInfo.realm_environment_id,
      },
    };
    const parsed = JSON.parse(normalizeReleaseShellBootstrap(bundleInfo, context));
    bundleInfo.shell_bootstrap.aiSlots[0].capabilityContract = 'unknown.capability';
    assert.throws(() => normalizeReleaseShellBootstrap(bundleInfo, context), /capabilityContract/u);
    assert.equal(parsed.accessMode, 'guest-preview');
    assert.equal(parsed.surfaceTone, 'dark');
    assert.equal(parsed.remoteAccess.mode, 'pc-app-tunnel');
    assert.equal(parsed.aiSlots[0].slotId, 'main');
    assert.equal(buildDevInjectedHeadHtml(parsed).includes(DEV_SHELL_PRELOAD_PATH), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveAppShellBrowserDir resolves external app-shell via exported root entry without ./package.json export or monorepo fallback', async () => {
  const externalRoot = writeV2Project({}, {
    'node_modules/@nimiplatform/app-shell/package.json': JSON.stringify({
      name: '@nimiplatform/app-shell',
      version: '0.24.0-rc.32',
      type: 'module',
      exports: {
        '.': {
          types: './dist/index.d.ts',
          import: './dist/index.js',
          default: './dist/index.js',
        },
        './runtime': {
          types: './dist/runtime.d.ts',
          import: './dist/runtime.js',
          default: './dist/runtime.js',
        },
        './mobile': {
          types: './dist/mobile.d.ts',
          import: './dist/mobile.js',
          default: './dist/mobile.js',
        },
      },
    }, null, 2),
    'node_modules/@nimiplatform/app-shell/dist/index.js': 'export const waitForNimiShell = async () => null;\n',
    'node_modules/@nimiplatform/app-shell/dist/browser/shell.js': 'export const externalShell = true;\n',
    'node_modules/@nimiplatform/app-shell/dist/browser/shell-preload.js': 'globalThis.__EXTERNAL_PRELOAD__ = true;\n',
  });
  const emptyExternalRoot = writeV2Project();
  try {
    const expectedBrowserDir = path.join(externalRoot, 'node_modules', '@nimiplatform', 'app-shell', 'dist', 'browser');
    assert.equal(resolveAppShellBrowserDir(externalRoot), realpathSync(expectedBrowserDir));
    assert.equal(resolveAppShellBrowserDir(emptyExternalRoot), null, 'must not fall back to monorepo packages/app-shell layout');

    const plugin = nimiAppVitePlugin({ root: externalRoot });
    await plugin.config({}, { command: 'serve', mode: 'development' });
    const preMiddlewares = [];
    const postMiddlewares = [];
    const fakeServer = {
      config: { publicDir: path.join(externalRoot, 'public') },
      middlewares: {
        use(fn) {
          preMiddlewares.push(fn);
        },
      },
    };
    const registerPost = await plugin.configureServer(fakeServer);
    fakeServer.middlewares = { use(fn) { postMiddlewares.push(fn); } };
    registerPost();

    const chain = [...preMiddlewares, ...postMiddlewares];
    const shellJs = await runMiddlewareChain(chain, 'GET', DEV_SHELL_JS_PATH);
    assert.equal(shellJs.status, 200);
    assert.ok(shellJs.body.includes('externalShell'));

    const preloadJs = await runMiddlewareChain(chain, 'GET', DEV_SHELL_PRELOAD_PATH);
    assert.equal(preloadJs.status, 200);
    assert.ok(preloadJs.body.includes('__EXTERNAL_PRELOAD__'));
  } finally {
    rmSync(externalRoot, { recursive: true, force: true });
    rmSync(emptyExternalRoot, { recursive: true, force: true });
  }
});

test('web-release preserves userConfig.build.outDir and enforces published Nimi dependencies (rejects local .tgz)', async () => {
  const customOutRoot = writeV2Project({
    public_slug: 'acme-viewer',
    build: { output_dir: 'custom-manifest-out' },
  }, {
    'pnpm-lock.yaml': PUBLISHED_LOCK_YAML,
  });
  const tgzOverrideRoot = writeV2Project({
    public_slug: 'acme-viewer',
  }, {
    'pnpm-workspace.yaml': YAML.stringify({
      overrides: {
        '@nimiplatform/app-shell': 'file:./vendor/nimi-app-shell.tgz',
      },
    }),
    'pnpm-lock.yaml': PUBLISHED_LOCK_YAML,
  });
  const noSlugTgzRoot = writeV2Project({}, {
    'pnpm-workspace.yaml': YAML.stringify({
      overrides: {
        '@nimiplatform/sdk': 'file:./vendor/nimi-sdk.tgz',
      },
    }),
    'pnpm-lock.yaml': PUBLISHED_LOCK_YAML,
  });
  const missingLockRoot = writeV2Project({ public_slug: 'acme-viewer' });
  try {
    // Honors userConfig.build.outDir over manifest build.output_dir / DEFAULT_BUILD_OUTPUT_DIR
    const plugin1 = nimiAppVitePlugin({ root: customOutRoot, env: { NIMI_WEB_VERSION: '1.2.3' } });
    const cfgUserOut = await plugin1.config(
      { build: { outDir: 'dist-web', emptyOutDir: false } },
      { command: 'build', mode: 'web-release' },
    );
    assert.equal(cfgUserOut.build.outDir, 'dist-web');
    assert.equal(cfgUserOut.build.emptyOutDir, false);
    assert.equal(cfgUserOut.build.assetsDir, '_releases/1.2.3/assets');

    // Falls back to manifest build.output_dir when userConfig.build.outDir is omitted
    const plugin2 = nimiAppVitePlugin({ root: customOutRoot, env: { NIMI_WEB_VERSION: '1.2.3' } });
    const cfgManifestOut = await plugin2.config({}, { command: 'build', mode: 'web-release' });
    assert.equal(cfgManifestOut.build.outDir, 'custom-manifest-out');

    // Hard-blocks local .tgz overrides during web-release (both with and without public_slug)
    const tgzPlugin = nimiAppVitePlugin({ root: tgzOverrideRoot, env: { NIMI_WEB_VERSION: '1.2.3' } });
    await assert.rejects(
      () => tgzPlugin.config({}, { command: 'build', mode: 'web-release' }),
      /published Nimi dependencies|local override/iu,
    );

    const noSlugTgzPlugin = nimiAppVitePlugin({ root: noSlugTgzRoot, env: { NIMI_WEB_VERSION: '1.2.3' } });
    await assert.rejects(
      () => noSlugTgzPlugin.config({}, { command: 'build', mode: 'web-release' }),
      /published Nimi dependencies|local override/iu,
    );

    // Hard-blocks missing pnpm-lock.yaml during web-release
    const missingLockPlugin = nimiAppVitePlugin({ root: missingLockRoot, env: { NIMI_WEB_VERSION: '1.2.3' } });
    await assert.rejects(
      () => missingLockPlugin.config({}, { command: 'build', mode: 'web-release' }),
      /pnpm-lock\.yaml/u,
    );

    // resolveId hard-blocks @nimiplatform/app-shell/runtime during web-release builds
    assert.throws(
      () => plugin2.resolveId('@nimiplatform/app-shell/runtime'),
      /forbidden in Web/iu,
    );
  } finally {
    rmSync(customOutRoot, { recursive: true, force: true });
    rmSync(tgzOverrideRoot, { recursive: true, force: true });
    rmSync(noSlugTgzRoot, { recursive: true, force: true });
    rmSync(missingLockRoot, { recursive: true, force: true });
  }
});

test('renderStarterViteConfig emits pre-order transformIndexHtml for hybrid native+web desktop builds', async () => {
  const { renderStarterViteConfig } = await import('../lib/web-scaffold.mjs');
  const rendered = renderStarterViteConfig({ hasNative: true, hasWeb: true, hasManagedWeb: false });
  assert.ok(rendered.includes("order: 'pre' as const"), 'hybrid desktop HTML hook must declare order: pre');
  assert.ok(rendered.includes("handler(html: string)"), 'hybrid desktop HTML hook must use object handler syntax');
});

test('standalone Web build (web carrier without public_slug) emits shell assets and injects #nimi-shell-bootstrap while managed-web desktop build does not', async () => {
  const shellDir = createFakeShellDist();
  const webRoot = writeV2Project(
    { carriers: ['web'] },
    {
      'index.html': '<!doctype html><html><head><title>Standalone Web</title></head><body><div id="app"></div><script type="module" src="/src/main.js"></script></body></html>',
      'src/main.js': 'console.log("standalone");\n',
    },
  );
  const tunnelWebRoot = writeV2Project(
    {
      carriers: ['web'],
      app_access: ['runtime.consume', 'remote.tunnel'],
      remote_access: { mode: 'pc-app-tunnel', routes: [{ path: '/api/items', methods: ['GET'] }] },
    },
    {
      'index.html': '<!doctype html><html><head><title>Tunnel Web</title></head><body><script type="module" src="/src/main.js"></script></body></html>',
      'src/main.js': 'console.log("tunnel");\n',
    },
  );
  const managedWebRoot = writeV2Project(
    { carriers: ['managed-web', 'web'] },
    {
      'index.html': '<!doctype html><html><head><title>Managed</title></head><body><script type="module" src="/src/main.js"></script></body></html>',
      'src/main.js': 'console.log("managed");\n',
    },
  );
  try {
    // 1. Plain standalone `vite build` for carriers: ['web'] injects bootstrap + ./__nimi/shell/standalone/shell.js
    await viteBuild({
      root: webRoot,
      base: './',
      configFile: false,
      logLevel: 'silent',
      plugins: [nimiAppVitePlugin({ root: webRoot, shellDistDir: shellDir })],
      build: { outDir: 'dist/renderer', emptyOutDir: true },
    });
    const outHtml = readFileSync(path.join(webRoot, 'dist', 'renderer', 'index.html'), 'utf8');
    assert.ok(outHtml.includes('id="nimi-shell-bootstrap"'));
    assert.ok(outHtml.includes(`<script type="module" src="./${STANDALONE_SHELL_JS_FILE}"></script>`));
    assert.equal(outHtml.includes(STANDALONE_SHELL_PRELOAD_FILE), false);
    assert.ok(existsSync(path.join(webRoot, 'dist', 'renderer', ...STANDALONE_SHELL_JS_FILE.split('/'))));
    assert.ok(
      readFileSync(path.join(webRoot, 'dist', 'renderer', ...STANDALONE_SHELL_JS_FILE.split('/')), 'utf8').includes('nimiShellDev'),
    );
    const match = /<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(outHtml);
    assert.ok(match);
    assert.equal(JSON.parse(match[1]).carrier, 'hosted-web');

    // 2. Standalone pc-app-tunnel Web build emits both shell.js and shell-preload.js
    await viteBuild({
      root: tunnelWebRoot,
      base: '/',
      configFile: false,
      logLevel: 'silent',
      plugins: [nimiAppVitePlugin({ root: tunnelWebRoot, shellDistDir: shellDir })],
      build: { outDir: 'dist/renderer', emptyOutDir: true },
    });
    const tunnelOutHtml = readFileSync(path.join(tunnelWebRoot, 'dist', 'renderer', 'index.html'), 'utf8');
    assert.ok(tunnelOutHtml.includes(`<script src="/${STANDALONE_SHELL_PRELOAD_FILE}"></script>`));
    assert.ok(tunnelOutHtml.includes(`<script type="module" src="/${STANDALONE_SHELL_JS_FILE}"></script>`));
    assert.ok(existsSync(path.join(tunnelWebRoot, 'dist', 'renderer', ...STANDALONE_SHELL_PRELOAD_FILE.split('/'))));

    // 3. Multi-carrier managed-web + web ordinary desktop build (without NIMI_APP_CARRIER=web) must NOT emit __nimi/
    await viteBuild({
      root: managedWebRoot,
      base: './',
      configFile: false,
      logLevel: 'silent',
      plugins: [nimiAppVitePlugin({ root: managedWebRoot, shellDistDir: shellDir, env: { NIMI_APP_CARRIER: '' } })],
      build: { outDir: 'dist/renderer', emptyOutDir: true },
    });
    const managedHtml = readFileSync(path.join(managedWebRoot, 'dist', 'renderer', 'index.html'), 'utf8');
    assert.equal(managedHtml.includes('id="nimi-shell-bootstrap"'), false);
    assert.equal(existsSync(path.join(managedWebRoot, 'dist', 'renderer', '__nimi')), false);

    // 4. Same multi-carrier app built with NIMI_APP_CARRIER=web emits standalone shell assets
    await viteBuild({
      root: managedWebRoot,
      base: './',
      configFile: false,
      logLevel: 'silent',
      plugins: [nimiAppVitePlugin({ root: managedWebRoot, shellDistDir: shellDir, env: { NIMI_APP_CARRIER: 'web' } })],
      build: { outDir: 'dist-web', emptyOutDir: true },
    });
    const multiWebHtml = readFileSync(path.join(managedWebRoot, 'dist-web', 'index.html'), 'utf8');
    assert.ok(multiWebHtml.includes('id="nimi-shell-bootstrap"'));
    assert.ok(multiWebHtml.includes(`<script type="module" src="./${STANDALONE_SHELL_JS_FILE}"></script>`));
    assert.ok(existsSync(path.join(managedWebRoot, 'dist-web', ...STANDALONE_SHELL_JS_FILE.split('/'))));
  } finally {
    rmSync(shellDir, { recursive: true, force: true });
    rmSync(webRoot, { recursive: true, force: true });
    rmSync(tunnelWebRoot, { recursive: true, force: true });
    rmSync(managedWebRoot, { recursive: true, force: true });
  }
});

test('multi-carrier --platform web (NIMI_APP_CARRIER=web) enables realmDevState, injects web shell in serve, and blocks /runtime', async () => {
  const hybridRoot = writeV2Project(
    {
      carriers: ['native', 'web'],
      local_development: {
        electron: { renderer_origin: 'http://127.0.0.1:1420' },
        web: {
          command: 'pnpm run dev:web-renderer',
          local: {
            origin: 'https://127.0.0.1:4488',
            redirect_uri: 'https://127.0.0.1:4488/',
            client_id: 'acme.viewer.web.dev',
            realm_environment_id: 'dev',
            realm_url: 'http://127.0.0.1:3002',
            official_web_url: 'http://localhost:3000',
          },
        },
      },
    },
  );
  try {
    // Carrier selection uses the presence of configured files. This test does not perform a TLS handshake.
    const realmPlugin = nimiAppVitePlugin({
      root: hybridRoot,
      env: {
        NIMI_APP_CARRIER: 'web',
        NIMI_DEV_REALM: 'local',
        NIMI_WEB_TLS_KEY: 'nimi.app.yaml',
        NIMI_WEB_TLS_CERT: 'nimi.app.yaml',
      },
    });
    const realmCfg = await realmPlugin.config({}, { command: 'serve', mode: 'development' });
    assert.ok(realmCfg.define?.__NIMI_APP_WEB_CONFIG__, 'expected realmDevState to define __NIMI_APP_WEB_CONFIG__');
    assert.equal(JSON.parse(realmCfg.define.__NIMI_APP_WEB_CONFIG__).clientId, 'acme.viewer.web.dev');
    assert.equal(realmCfg.server.port, 4488);
    assert.throws(
      () => realmPlugin.resolveId('@nimiplatform/app-shell/runtime'),
      /forbidden in Web/iu,
    );
    const realmHtml = realmPlugin.transformIndexHtml('<!doctype html><html><head></head><body></body></html>');
    assert.ok(realmHtml.includes(`<script type="module" src="${DEV_SHELL_JS_PATH}"></script>`));
    const realmBootstrap = JSON.parse(/<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(realmHtml)[1]);
    assert.equal(realmBootstrap.carrier, 'hosted-web');
    assert.equal(realmBootstrap.clientId, 'acme.viewer.web.dev');

    // Even without TLS, NIMI_APP_CARRIER=web selects web carrier (injects dev shell.js instead of native)
    const plainWebDevPlugin = nimiAppVitePlugin({
      root: hybridRoot,
      env: { NIMI_APP_CARRIER: 'web' },
    });
    await plainWebDevPlugin.config({}, { command: 'serve', mode: 'development' });
    const plainHtml = plainWebDevPlugin.transformIndexHtml('<!doctype html><html><head></head><body></body></html>');
    assert.ok(plainHtml.includes(`<script type="module" src="${DEV_SHELL_JS_PATH}"></script>`));
    const plainBootstrap = JSON.parse(/<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(plainHtml)[1]);
    assert.equal(plainBootstrap.carrier, 'hosted-web');

    // Without NIMI_APP_CARRIER=web, native+web serve stays native and skips realmDevState
    const desktopPlugin = nimiAppVitePlugin({
      root: hybridRoot,
      env: {
        NIMI_APP_CARRIER: '',
        NIMI_DEV_REALM: 'local',
        NIMI_WEB_TLS_KEY: 'nimi.app.yaml',
        NIMI_WEB_TLS_CERT: 'nimi.app.yaml',
      },
    });
    const desktopCfg = await desktopPlugin.config({}, { command: 'serve', mode: 'development' });
    assert.equal(desktopCfg.define?.__NIMI_APP_WEB_CONFIG__, undefined);
    assert.equal(JSON.parse(desktopCfg.define.__NIMI_APP_SHELL_BOOTSTRAP__).appId, 'acme.viewer');
    assert.equal(JSON.parse(desktopCfg.define.__NIMI_APP_SHELL_BOOTSTRAP__).previewSandboxUrl, undefined);
    assert.equal(desktopPlugin.resolveId('@nimiplatform/app-shell/runtime'), null);
    const desktopHtml = desktopPlugin.transformIndexHtml('<!doctype html><html><head></head><body></body></html>');
    assert.equal(desktopHtml.includes(DEV_SHELL_JS_PATH), false);
  } finally {
    rmSync(hybridRoot, { recursive: true, force: true });
  }
});

test('local web dev serves isolated preview sandbox at /__nimi/sandbox/frame and projects __NIMI_APP_SHELL_BOOTSTRAP__ across all modes', async () => {
  const webRoot = writeV2Project(
    {
      carriers: ['web'],
      public_slug: 'acme-preview',
    },
    {
      'pnpm-lock.yaml': PUBLISHED_LOCK_YAML,
    },
  );
  const nativeRoot = writeV2Project({ carriers: ['native'] });
  try {
    // 1. Reserved slug `sandbox` is rejected by hostedWebIdentity and manifest v2 parser.
    assert.throws(() => hostedWebIdentity('acme.sandbox', 'sandbox'), /Reserved hosted Web slug: sandbox/u);
    assert.throws(
      () => parseAppManifestV2({
        schema_version: 2,
        app_id: 'acme.sandbox',
        profile: 'standalone',
        manifest_role: 'submitted-input',
        carriers: ['web'],
        public_slug: 'sandbox',
        locales: { en: { display_name: 'Sandbox', summary: '' } },
        app_access: ['runtime.consume'],
        storage_policy: { kind: 'nimi-mediated-default' },
      }),
      /Reserved hosted Web slug: sandbox/u,
    );

    // 2. Local web serve exposes /__nimi/sandbox/frame middleware with strict sandbox CSP and injects previewSandboxUrl.
    const servePlugin = nimiAppVitePlugin({ root: webRoot });
    const serveCfg = await servePlugin.config({}, { command: 'serve', mode: 'development' });
    const serveBootstrap = JSON.parse(serveCfg.define.__NIMI_APP_SHELL_BOOTSTRAP__);
    assert.equal(serveBootstrap.appId, 'acme.viewer');
    assert.equal(serveBootstrap.displayName, 'Acme </script> & Viewer');
    assert.equal(serveBootstrap.description, 'Test viewer');
    assert.equal(serveBootstrap.surfaceTone, 'dark');
    assert.equal(serveBootstrap.accessMode, 'guest-preview');
    assert.equal(serveBootstrap.previewSandboxUrl, DEV_PREVIEW_SANDBOX_PATH);

    const serveHtml = servePlugin.transformIndexHtml('<!doctype html><html><head></head><body></body></html>');
    const htmlBootstrap = JSON.parse(/<script type="application\/json" id="nimi-shell-bootstrap">([\s\S]*?)<\/script>/u.exec(serveHtml)[1]);
    assert.equal(htmlBootstrap.previewSandboxUrl, '/__nimi/sandbox/frame');

    const middlewares = [];
    const fakeServer = {
      config: { publicDir: path.join(webRoot, 'public') },
      middlewares: { use(fn) { middlewares.push(fn); } },
    };
    await servePlugin.configureServer(fakeServer);

    const sandboxGet = await runMiddlewareChain(middlewares, 'GET', DEV_PREVIEW_SANDBOX_PATH);
    assert.equal(sandboxGet.status, 200);
    assert.equal(sandboxGet.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(
      sandboxGet.headers['content-security-policy'],
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' https: blob: data:; img-src https: data: blob:; font-src https: data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
    );
    assert.equal(sandboxGet.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.equal(sandboxGet.headers['referrer-policy'], 'no-referrer');
    assert.equal(sandboxGet.headers['x-content-type-options'], 'nosniff');
    assert.ok(sandboxGet.body.includes('<iframe id="stage" sandbox="allow-scripts" allow="fullscreen" allowfullscreen'));
    assert.ok(sandboxGet.body.includes('nimi:sandbox-ready'));
    assert.ok(sandboxGet.body.includes('nimi:sandbox-render'));

    const sandboxHead = await runMiddlewareChain(middlewares, 'HEAD', DEV_PREVIEW_SANDBOX_PATH);
    assert.equal(sandboxHead.status, 200);
    assert.equal(sandboxHead.body, '');

    const sandboxPost = await runMiddlewareChain(middlewares, 'POST', DEV_PREVIEW_SANDBOX_PATH);
    assert.equal(sandboxPost.status, 405);
    assert.equal(sandboxPost.headers.allow, 'GET, HEAD');

    const sandboxQuery = await runMiddlewareChain(middlewares, 'GET', `${DEV_PREVIEW_SANDBOX_PATH}?x=1`);
    assert.equal(sandboxQuery.status, 404);

    const sandboxOther = await runMiddlewareChain(middlewares, 'GET', '/__nimi/sandbox/other');
    assert.equal(sandboxOther.status, 404);

    // 3. web-release and native desktop build both project __NIMI_APP_SHELL_BOOTSTRAP__ in define (without dev sandbox URL).
    const releasePlugin = nimiAppVitePlugin({ root: webRoot, release: true, env: { NIMI_WEB_VERSION: '1.0.0' } });
    const releaseCfg = await releasePlugin.config({}, { command: 'build', mode: 'web-release' });
    const releaseBootstrap = JSON.parse(releaseCfg.define.__NIMI_APP_SHELL_BOOTSTRAP__);
    assert.equal(releaseBootstrap.appId, 'acme.viewer');
    assert.equal(releaseBootstrap.slug, 'acme-preview');
    assert.equal(releaseBootstrap.previewSandboxUrl, undefined);

    const nativeBuildPlugin = nimiAppVitePlugin({ root: nativeRoot });
    const nativeBuildCfg = await nativeBuildPlugin.config({}, { command: 'build', mode: 'production' });
    const nativeBootstrap = JSON.parse(nativeBuildCfg.define.__NIMI_APP_SHELL_BOOTSTRAP__);
    assert.equal(nativeBootstrap.appId, 'acme.viewer');
    assert.equal(nativeBootstrap.carrier, 'native');
    assert.equal(nativeBootstrap.previewSandboxUrl, undefined);

    // 4. Direct projectShellBootstrapFromManifest export matches manifest.
    const parsedManifest = parseAppManifestV2(readFileSync(path.join(nativeRoot, 'nimi.app.yaml'), 'utf8'));
    const directProjected = projectShellBootstrapFromManifest(parsedManifest);
    assert.equal(directProjected.appId, 'acme.viewer');
    assert.equal(directProjected.description, 'Test viewer');
    assert.equal(directProjected.tagline, undefined);
    assert.equal(directProjected.highlights, undefined);
    assert.equal(Object.hasOwn(directProjected, 'locales'), false);
  } finally {
    rmSync(webRoot, { recursive: true, force: true });
    rmSync(nativeRoot, { recursive: true, force: true });
  }
});

test('projectShellBootstrapFromManifest and normalizeReleaseShellBootstrap safely project and validate optional storefront tagline and highlights', () => {
  const xssTagline = 'Write </script><img src=x> & dream';
  const manifest = parseAppManifestV2({
    schema_version: 2,
    app_id: 'acme.landing',
    profile: 'standalone',
    manifest_role: 'submitted-input',
    carriers: ['web'],
    public_slug: 'landing',
    locales: {
      en: { display_name: 'Landing Studio', summary: 'Studio summary' },
      zh: { display_name: '创作室', summary: '在电脑上创作' },
      'zh-CN': { display_name: '地区名称', summary: '地区简介' },
      fr: { display_name: 'Atelier', summary: 'Un atelier' },
    },
    access_mode: 'auth-required',
    app_access: ['runtime.consume'],
    storage_policy: { kind: 'nimi-mediated-default' },
    metadata: {
      storefront: {
        schema_version: 2,
        default_locale: 'en',
        locales: {
          en: {
            tagline: xssTagline,
            highlights: [
              { id: 'h1', title: 'Local First', description: 'Data stays on your PC' },
              { id: 'h2', title: 'XSS </script> Safe' },
            ],
          },
          zh: {
            tagline: '从草稿开始',
            highlights: [
              { id: 'h1', title: '本地优先', description: '数据保留在电脑上', showcase_id: 'pc' },
              { id: 'h2', title: '安全 </script> 显示' },
            ],
          },
        },
      },
    },
  });

  const projected = projectShellBootstrapFromManifest(manifest, {
    slug: 'landing',
    clientId: 'acme.landing.web',
    sourceRevision: 1,
    officialWebBaseUrl: 'https://nimi.ai',
    realmEnvironmentId: 'production',
  });
  assert.equal(projected.displayName, 'Landing Studio');
  assert.equal(projected.description, 'Studio summary');
  assert.equal(projected.tagline, xssTagline);
  assert.deepEqual(projected.highlights, [
    { title: 'Local First', description: 'Data stays on your PC' },
    { title: 'XSS </script> Safe' },
  ]);
  assert.deepEqual(projected.locales, {
    zh: {
      displayName: '创作室',
      description: '在电脑上创作',
      tagline: '从草稿开始',
      highlights: [{ title: '本地优先', description: '数据保留在电脑上' }, { title: '安全 </script> 显示' }],
    },
  });

  const normalized = JSON.parse(
    normalizeReleaseShellBootstrap(
      { version: '1.0.0', shell_bootstrap: projected },
      {
        product: { app_id: 'acme.landing', slug: 'landing' },
        web: { client_id: 'acme.landing.web', source_revision: 1 },
        officialRealm: { webOrigin: 'https://nimi.ai', environmentId: 'production' },
      },
    ),
  );
  assert.equal(normalized.tagline, xssTagline);
  assert.deepEqual(normalized.highlights, projected.highlights);
  assert.deepEqual(normalized.locales, projected.locales);
  const safeJson = serializeSafeJsonForScript(normalized);
  assert.equal(safeJson.includes('</script>'), false);
  assert.equal(safeJson.includes('<img'), false);

  // Invalid tagline or highlights fail closed
  const baseArgs = {
    product: { app_id: 'acme.landing', slug: 'landing' },
    web: { client_id: 'acme.landing.web', source_revision: 1 },
    officialRealm: { webOrigin: 'https://nimi.ai', environmentId: 'production' },
  };
  for (const [label, patch] of [
    ['empty-tagline', { tagline: '   ' }],
    ['multiline-tagline', { tagline: 'line1\nline2' }],
    ['empty-highlights', { highlights: [] }],
    ['too-many-highlights', { highlights: Array.from({ length: 5 }, (_, i) => ({ title: `H${i}` })) }],
    ['extra-highlight-key', { highlights: [{ title: 'Ok', id: 'forbidden' }] }],
  ]) {
    assert.throws(
      () => normalizeReleaseShellBootstrap({ version: '1.0.0', shell_bootstrap: { ...projected, ...patch } }, baseArgs),
      /Invalid hosted Web shell_bootstrap\.(?:tagline|highlights)/u,
      `expected failure for ${label}`,
    );
  }
});

test('Chinese regional manifest copy uses the matching storefront without inheriting English fields', () => {
  for (const lang of ['zh-CN', 'zh-cn']) {
    const manifest = parseAppManifestV2({
      schema_version: 2,
      app_id: 'acme.viewer',
      carriers: ['native', 'mobile'],
      locales: {
        en: { display_name: 'Viewer', summary: 'View documents' },
        [lang]: { display_name: '阅读器', summary: '' },
      },
      app_access: ['runtime.consume'],
      storage_policy: { kind: 'nimi-mediated-default' },
      metadata: { storefront: { schema_version: 2, locales: { [lang]: { tagline: '随时阅读' } } } },
    });
    const projected = projectShellBootstrapFromManifest(manifest, {
      description: 'English override',
      tagline: 'Start reading',
      highlights: [{ title: 'First document' }],
    });
    assert.deepEqual(projected.locales, { zh: { displayName: '阅读器', tagline: '随时阅读' } });
  }
});

test('nimiAppVitePlugin emits COOP/COEP/CORP headers on dev server and /__nimi/shell/dev/* only when cross_origin_isolation: true', async (t) => {
  const isolatedRoot = writeV2Project({ cross_origin_isolation: true });
  const defaultRoot = writeV2Project();
  const shellDir = createFakeShellDist();
  t.after(() => {
    rmSync(isolatedRoot, { recursive: true, force: true });
    rmSync(defaultRoot, { recursive: true, force: true });
    rmSync(shellDir, { recursive: true, force: true });
  });

  const runWithSetHeader = async (plugin) => {
    const pre = [];
    const post = [];
    const fakeServer = {
      config: { publicDir: path.join(isolatedRoot, 'public') },
      middlewares: { use(fn) { pre.push(fn); } },
    };
    const registerPost = await plugin.configureServer(fakeServer);
    fakeServer.middlewares = { use(fn) { post.push(fn); } };
    registerPost();
    const chain = [
      ...pre,
      (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html>ok</html>');
      },
      ...post,
    ];
    return async (urlPath) => {
      const accumulated = {};
      let status = 200;
      let body = '';
      let ended = false;
      const res = {
        setHeader(k, v) { accumulated[k.toLowerCase()] = v; },
        writeHead(code, headers = {}) {
          status = code;
          for (const [k, v] of Object.entries(headers)) accumulated[k.toLowerCase()] = v;
          return res;
        },
        end(chunk) {
          if (chunk !== undefined) body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          ended = true;
        },
      };
      const req = { method: 'GET', url: urlPath, headers: {} };
      let i = 0;
      const next = () => { if (!ended && i < chain.length) chain[i++](req, res, next); };
      next();
      return { status, headers: accumulated, body };
    };
  };

  const isolatedPlugin = nimiAppVitePlugin({ root: isolatedRoot, shellDistDir: shellDir });
  const isolatedCfg = await isolatedPlugin.config({}, { command: 'serve', mode: 'development' });
  assert.equal(JSON.parse(isolatedCfg.define.__NIMI_APP_SHELL_BOOTSTRAP__).previewSandboxUrl, undefined);
  assert.deepEqual(isolatedCfg.server.headers, {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  const callIsolated = await runWithSetHeader(isolatedPlugin);
  const isolatedShell = await callIsolated(DEV_SHELL_JS_PATH);
  assert.equal(isolatedShell.status, 200);
  assert.equal(isolatedShell.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(isolatedShell.headers['cross-origin-embedder-policy'], 'require-corp');
  assert.equal(isolatedShell.headers['cross-origin-resource-policy'], 'same-origin');

  const isolatedPage = await callIsolated('/index.html');
  assert.equal(isolatedPage.status, 200);
  assert.equal(isolatedPage.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(isolatedPage.headers['cross-origin-embedder-policy'], 'require-corp');
  assert.equal(isolatedPage.headers['cross-origin-resource-policy'], 'same-origin');

  const sandbox = await callIsolated(DEV_PREVIEW_SANDBOX_PATH);
  assert.equal(sandbox.status, 200);
  assert.equal(sandbox.headers['cross-origin-resource-policy'], 'cross-origin');
  assert.equal(sandbox.headers['cross-origin-opener-policy'], undefined);

  const defaultPlugin = nimiAppVitePlugin({ root: defaultRoot, shellDistDir: shellDir });
  const defaultCfg = await defaultPlugin.config({}, { command: 'serve', mode: 'development' });
  assert.equal(defaultCfg.server.headers, undefined);
  const callDefault = await runWithSetHeader(defaultPlugin);
  const defaultShell = await callDefault(DEV_SHELL_JS_PATH);
  assert.equal(defaultShell.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(defaultShell.headers['cross-origin-opener-policy'], undefined);
  assert.equal(defaultShell.headers['cross-origin-embedder-policy'], undefined);
  const defaultPage = await callDefault('/index.html');
  assert.equal(defaultPage.headers['cross-origin-opener-policy'], undefined);
  assert.equal(defaultPage.headers['cross-origin-embedder-policy'], undefined);
});

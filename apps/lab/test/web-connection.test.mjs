import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build as esbuild } from 'esbuild';
import { JSDOM } from 'jsdom';
import { build as buildVite } from 'vite';
import { labWebDevelopment, writeCoordinationResponseHeaders } from '../scripts/web-config.mjs';

const root = path.resolve(import.meta.dirname, '..');
mkdirSync(path.join(root, '.tmp'), { recursive: true });
const output = mkdtempSync(path.join(root, '.tmp', 'web-connection-'));
test.after(() => rmSync(output, { recursive: true, force: true }));

test('web development enforces the Lab origin, scoped browser protocol, and multi-Set-Cookie forwarding', async () => {
  const env = {
    NIMI_LAB_WEB_TLS_KEY: 'key',
    NIMI_LAB_WEB_TLS_CERT: 'cert',
    VITE_NIMI_OFFICIAL_WEB_URL: 'http://localhost:3000',
    VITE_NIMI_LAB_WEB_CLIENT_ID: 'lab.web',
    VITE_NIMI_REALM_ENVIRONMENT_ID: 'dev',
  };
  const config = labWebDevelopment(env, value => Buffer.from(value));
  assert.equal(config.server.host, '127.0.0.1');
  assert.equal(config.server.port, 4468);
  assert.throws(() => labWebDevelopment({ ...env, VITE_NIMI_OFFICIAL_WEB_URL: 'https://lab.localhost:3443' }, () => Buffer.alloc(0)), /different hostnames/);
  assert.throws(() => labWebDevelopment({}), /TLS_KEY/);

  const handlers = [];
  config.plugin.configureServer({ middlewares: { use(fn) { handlers.push(fn); } } });
  const [guard, serve] = handlers;
  let forwarded = false, code, body;
  const response = { writeHead(value) { code = value; }, end(value) { body = value; } };
  const req = { method: 'GET', headers: { ':authority': config.origin.host, 'sec-fetch-site': 'same-origin' }, url: '/api/runtime-access/browser/v1/context' };
  guard(req, response, () => { forwarded = true; });
  assert.equal(forwarded, true);
  await serve(req, response, () => assert.fail());
  assert.equal(code, 401);
  assert.equal(JSON.parse(body).reasonCode, 'RUNTIME_CLIENT_CONTEXT_INVALID');
  guard({ headers: { ':authority': config.origin.host, host: 'other.example' }, url: '/' }, response, () => assert.fail());
  assert.equal(code, 421);
  guard({ headers: { host: config.origin.host }, url: '/api/auth/login' }, response, () => assert.fail());
  assert.equal(code, 404);

  // Verify multi-Set-Cookie headers are forwarded via getSetCookie() instead of collapsed by Object.fromEntries.
  const multiHeaders = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' });
  multiHeaders.append('set-cookie', '__Host-nimi_rc=abc; Path=/; HttpOnly; Secure; SameSite=Lax');
  multiHeaders.append('set-cookie', '__Host-nimi_rc_aux=xyz; Path=/; HttpOnly; Secure; SameSite=Lax');
  let capturedStatus, capturedHeaders;
  writeCoordinationResponseHeaders(
    { writeHead(status, headers) { capturedStatus = status; capturedHeaders = headers; } },
    new Response('{}', { status: 200, headers: multiHeaders }),
  );
  assert.equal(capturedStatus, 200);
  assert.equal(capturedHeaders['content-type'], 'application/json');
  assert.deepEqual(capturedHeaders['set-cookie'], [
    '__Host-nimi_rc=abc; Path=/; HttpOnly; Secure; SameSite=Lax',
    '__Host-nimi_rc_aux=xyz; Path=/; HttpOnly; Secure; SameSite=Lax',
  ]);
});

test('LabWebApp renders clean signed-out gate and LabWebFrame disposes instances cleanly under StrictMode without inert', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://lab.localhost:4468/', pretendToBeVisual: true });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const prev = new Map();
  const injected = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    customElements: dom.window.customElements,
    AbortController: dom.window.AbortController,
    CSSStyleSheet: dom.window.CSSStyleSheet,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [k, v] of Object.entries(injected)) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  }
  const bundleFile = path.join(output, 'lab-web-app-bundle.mjs');
  let createdInstances = 0;
  let disposedInstances = 0;
  globalThis.__labTestLifecycleHooks = {
    onCreate() { createdInstances += 1; },
    onDispose() { disposedInstances += 1; },
  };
  await esbuild({
    stdin: {
      contents: `
        export { LabWebApp } from './src/web/app.tsx';
        export { useLabWebView } from './src/renderer/context.tsx';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    outfile: bundleFile,
    plugins: [
      {
        name: 'stub-css-and-factory',
        setup(b) {
          b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'css' }));
          b.onLoad({ filter: /src[\\/]renderer[\\/]factory\.tsx$/ }, () => ({
            loader: 'tsx',
            contents: `
              import React from 'react';
              import { useLabWebView } from './context.js';
              function StubSurface() {
                const webView = useLabWebView();
                return <div data-testid="lab-stub-surface" data-connected={String(webView.connected)}>Lab Workbench</div>;
              }
              export const labCanonicalRendererFactory = Object.freeze({
                factoryId: 'lab/stub',
                createInstance() {
                  let disposed = false;
                  globalThis.__labTestLifecycleHooks.onCreate();
                  return {
                    surfaces: { main: { id: 'main', render() { if (disposed) throw new Error('DISPOSED'); return <StubSurface />; } } },
                    dispose() { if (!disposed) { disposed = true; globalThis.__labTestLifecycleHooks.onDispose(); } },
                  };
                },
              });
            `,
          }));
          b.onLoad({ filter: /src[\\/]renderer[\\/]production-bindings\.ts$/ }, () => ({
            loader: 'ts',
            contents: `export function createLabProductionBindings() { return { route: { get: () => ({ pathname: '/' }) } }; }`,
          }));
        },
      },
    ],
  });

  const React = await import('react');
  const { act, StrictMode } = React;
  const { createRoot } = await import('react-dom/client');
  const { NimiMotionProvider, TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { createNimiRendererHostBinding, createNimiRendererThemeController } = await import('@nimiplatform/kit/shell/renderer/host');
  const mod = await import(pathToFileURL(bundleFile).href);

  const rootEl = dom.window.document.getElementById('root');
  const overlayEl = dom.window.document.createElement('div');
  dom.window.document.body.append(overlayEl);
  const reactRoot = createRoot(rootEl);

  try {
    const rendererHost = createNimiRendererHostBinding({
      opaqueScopePrefix: 'lab-web-test',
      declaredMethods: [],
      capabilities: [],
      localization: { locale: 'en-US', language: 'en', direction: 'ltr' },
      targets: { renderer: rootEl, overlay: overlayEl },
      theme: createNimiRendererThemeController({ scheme: 'light', density: 'regular' }),
      operations: { invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
      overlays: { target: overlayEl, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
      surfaceLifecycle: { reportReadyCandidate: () => undefined },
    });
    const listeners = new Set();
    let snapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    };
    const connection = {
      officialWebBaseUrl: 'https://nimi.ai',
      getSnapshot: () => snapshot,
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      start: async () => {},
      acceptCallback: async () => false,
      recheck: async () => {},
      connectRuntime: async () => {},
      cancelSignIn() {},
      disconnectRuntime() {},
      suspendRuntime() {},
      dispose() {},
      account: { kind: 'app-session', signIn: async () => {}, signOut: async () => {} },
    };
    const bootstrap = dom.window.document.createElement('script');
    bootstrap.id = 'nimi-shell-bootstrap';
    bootstrap.type = 'application/json';
    bootstrap.textContent = JSON.stringify({ appId: 'nimi.lab', displayName: 'Nimi Lab', officialWebBaseUrl: 'https://nimi.ai', aiSlots: [] });
    dom.window.document.head.append(bootstrap);
    const { registerNimiShellElements } = await import('@nimiplatform/app-shell/runtime');
    registerNimiShellElements();
    const hostShell = dom.window.document.createElement('nimi-shell');
    hostShell.attachSession(connection, { autoStart: false });
    dom.window.document.body.prepend(hostShell);
    const transition = async next => {
      snapshot = next;
      await act(async () => { for (const fn of [...listeners]) fn(); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    };

    await act(async () => {
      reactRoot.render(
        React.createElement(StrictMode, null,
          React.createElement(NimiMotionProvider, { reducedMotion: 'always' },
            React.createElement(TooltipProvider, null,
              React.createElement(mod.LabWebApp, { rendererHost, configurationErrors: [] })))),
      );
    });
    // The carrier owns the signed-out gate; the private workbench is absent.
    assert.equal(dom.window.document.querySelector('.lab-web-connection-bar'), null);
    assert.equal(dom.window.document.querySelector('header'), null, 'no redundant header when signed out');
    const shellEl = dom.window.document.querySelector('nimi-shell');
    assert.ok(shellEl?.shadowRoot?.querySelector('[data-shell-part="gate-card"]'), '<nimi-shell> renders signed-out gate card');

    // Connected under StrictMode: exactly 1 live (non-disposed) instance, <nimi-shell> floating dock, no inert.
    const scope1 = { viewKey: 'conn-1', client: {}, features: { modelSettings: true, localAgents: true, agentManagement: true }, signal: new AbortController().signal };
    const view1 = { viewKey: 'web-view-1', scope: scope1 };
    await transition({
      ...snapshot,
      identity: { status: 'signed-in', user: { displayName: 'Alice' }, viewKey: 'id-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope: scope1 },
      revoked: false,
      view: view1,
      webView: view1,
    });
    assert.equal(createdInstances - disposedInstances, 1, 'StrictMode double-invoke leaks zero canonical instances');
    assert.equal(dom.window.document.querySelector('[inert]'), null, 'workbench must not set inert');
    assert.ok(shellEl.shadowRoot?.querySelector('[data-shell-part="floating-dock"]'), '<nimi-shell> floating dock renders');
    assert.equal(dom.window.document.querySelector('[data-testid="lab-stub-surface"]')?.getAttribute('data-connected'), 'true');

    // A scope loss immediately disposes the previous account's workbench.
    const retainedView = { viewKey: 'web-view-1', scope: null };
    await transition({
      ...snapshot,
      runtime: { status: 'recovering' },
      revoked: false,
      view: retainedView,
      webView: retainedView,
    });
    assert.equal(createdInstances - disposedInstances, 0, 'disconnect disposes the scoped workbench');
    assert.equal(dom.window.document.querySelector('[data-testid="lab-stub-surface"]'), null);

    // Reconnect: creates new instance and disposes previous instance cleanly.
    const scope2 = { viewKey: 'conn-2', client: {}, features: { modelSettings: true, localAgents: true, agentManagement: true }, signal: new AbortController().signal };
    const view2 = { viewKey: 'web-view-1', scope: scope2 };
    await transition({
      ...snapshot,
      runtime: { status: 'connected', scope: scope2 },
      revoked: false,
      view: view2,
      webView: view2,
    });
    assert.equal(createdInstances - disposedInstances, 1, 'reconnect disposes previous instance and keeps exactly 1 live');
    assert.equal(dom.window.document.querySelector('[data-testid="lab-stub-surface"]')?.getAttribute('data-connected'), 'true');

    // Sign out / unmount: disposes all instances (0 live).
    await transition({
      ...snapshot,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      revoked: false,
      view: null,
      webView: null,
    });
    assert.equal(createdInstances - disposedInstances, 0, 'sign-out disposes all canonical instances');
  } finally {
    await act(async () => { reactRoot.unmount(); });
    delete globalThis.__labTestLifecycleHooks;
    overlayEl.remove();
    dom.window.close();
    for (const [k, desc] of prev) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

test('the actual Vite config selects Web bootstrap before compiling HTML, preserving the native entry', async () => {
  const fixtureRoot = path.join(output, 'entry-fixture');
  mkdirSync(path.join(fixtureRoot, 'src', 'web'), { recursive: true });
  writeFileSync(path.join(fixtureRoot, 'index.html'), '<div id="root"></div><script type="module" src="/src/main.tsx"></script>');
  writeFileSync(path.join(fixtureRoot, 'src/main.tsx'), 'globalThis.__labEntrySelection = "native";');
  writeFileSync(path.join(fixtureRoot, 'src/web/main.tsx'), 'globalThis.__labEntrySelection = "web";');
  for (const mode of ['web', 'production']) {
    const outDir = path.join(fixtureRoot, mode);
    const built = await buildVite({ configFile: path.join(root, 'vite.config.ts'), root: fixtureRoot, mode, logLevel: 'silent',
      build: { outDir, modulePreload: false, minify: false } });
    const output = Array.isArray(built) ? built.flatMap(item => item.output) : built.output;
    const entry = output.find(item => item.type === 'chunk' && item.isEntry);
    assert.ok(entry);
    try {
      await import(pathToFileURL(path.join(outDir, entry.fileName)).href);
      assert.equal(globalThis.__labEntrySelection, mode === 'web' ? 'web' : 'native');
    } finally { delete globalThis.__labEntrySelection; }
  }
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const kitRequire = createRequire(path.resolve(root, '../../kit/package.json'));
const { JSDOM } = kitRequire('jsdom');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
for (const key of ['window', 'document', 'navigator', 'customElements', 'CSSStyleSheet', 'HTMLElement', 'HTMLInputElement', 'HTMLFormElement', 'Element', 'Node', 'NodeFilter', 'Event', 'CustomEvent', 'KeyboardEvent', 'DocumentFragment', 'MutationObserver', 'getComputedStyle']) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
mkdirSync(path.join(root, '.tmp'), { recursive: true });
const buildDir = mkdtempSync(path.join(root, '.tmp', 'session-loss-recovery-'));
await build({
  stdin: {
    contents: `export { observeLabLocalAppSessionLoss, subscribeLabLocalAppSessionLoss } from './src/shell/auth/session-loss.ts';
      export { AuthGate } from './src/shell/auth/auth-gate.tsx';
      export { LabNavigationOwner } from './src/shell/routes/app-navigation.tsx';
      export { changeLocale } from './src/shell/i18n/index.ts';`,
    resolveDir: root, loader: 'ts',
  },
  outfile: path.join(buildDir, 'session-loss.mjs'), bundle: true, packages: 'external',
  platform: 'node', format: 'esm', target: 'es2022', jsx: 'automatic', logLevel: 'silent',
});
const { AuthGate, LabNavigationOwner, changeLocale, observeLabLocalAppSessionLoss, subscribeLabLocalAppSessionLoss } = await import(
  pathToFileURL(path.join(buildDir, 'session-loss.mjs')).href
);

test.after(async () => {
  dom.window.close();
  await rm(buildDir, { recursive: true, force: true });
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const shellError = (reasonCode) => Object.assign(new Error(reasonCode), { reasonCode, details: { retryable: false } });

test('a signed-out Lab mounts <nimi-shell> directing sign-in to Home and retries via window focus', async () => {
  const calls = [];
  const previousElectronTest = globalThis.__NIMI_ELECTRON_TEST__;
  globalThis.__NIMI_ELECTRON_TEST__ = {
    async invoke(command) {
      calls.push(command);
      throw Object.assign(shellError('runtime-unauthenticated'), {
        code: 'runtime-unauthenticated',
        actionHint: 'open_request_empty_local_app_session',
        source: 'runtime',
      });
    },
    listen() { return () => {}; },
  };
  const container = document.getElementById('root');
  const view = createRoot(container);
  try {
    await changeLocale('en');
    await act(async () => {
      view.render(createElement(LabNavigationOwner, null,
        createElement(AuthGate, null, createElement('p', { id: 'ready-workbench' }, 'Ready workbench'))));
      await flush();
    });
    const shell = container.querySelector('nimi-shell');
    assert.ok(shell, 'AuthGate mounts <nimi-shell>');
    const gateCard = shell.shadowRoot?.querySelector('[data-shell-part="gate-card"]');
    assert.ok(gateCard, '<nimi-shell> renders Shadow DOM gate card when signed out');
    assert.equal(container.querySelector('#ready-workbench'), null);
    assert.ok(calls.includes('nimi.shell.localApp.sessionStatus'));

    const beforeFocusCount = calls.filter((cmd) => cmd === 'nimi.shell.localApp.sessionStatus').length;
    await act(async () => {
      window.dispatchEvent(new window.Event('focus'));
      await flush();
    });
    const afterFocusCount = calls.filter((cmd) => cmd === 'nimi.shell.localApp.sessionStatus').length;
    assert.ok(afterFocusCount > beforeFocusCount, 'window focus triggers desktop session recheck');
  } finally {
    await act(async () => view.unmount());
    if (previousElectronTest === undefined) delete globalThis.__NIMI_ELECTRON_TEST__;
    else globalThis.__NIMI_ELECTRON_TEST__ = previousElectronTest;
  }
});

test('a lost technical session is reported without retrying the failed operation', async () => {
  const calls = [];
  const surface = {
    session: {
      status: async () => {
        calls.push('status');
        throw shellError('runtime-service-unavailable');
      },
    },
    ai: {
      scenario: {
        execute: async (input) => {
          calls.push(['execute', input]);
          throw shellError('runtime-unauthenticated');
        },
      },
    },
    aiConfig: {
      get: async () => {
        calls.push('get');
        throw shellError('ai-config-invalid');
      },
    },
    storage: { describe: () => 'synchronous' },
  };
  const observed = observeLabLocalAppSessionLoss(surface);
  assert.deepEqual(Object.keys(observed), Object.keys(surface));
  assert.deepEqual(Object.keys(observed.ai.scenario), ['execute']);
  // The status check is the recovery itself and is never observed.
  assert.equal(observed.session, surface.session);

  let losses = 0;
  const unsubscribe = subscribeLabLocalAppSessionLoss(() => { losses += 1; });
  try {
    const failure = observed.ai.scenario.execute({ type: 'text-generate', messages: [{ role: 'user', text: 'keep once' }] });
    await assert.rejects(failure, (error) => error.reasonCode === 'runtime-unauthenticated');
    assert.equal(losses, 1);
    assert.deepEqual(calls, [['execute', { type: 'text-generate', messages: [{ role: 'user', text: 'keep once' }] }]]);

    await assert.rejects(observed.aiConfig.get(), (error) => error.reasonCode === 'ai-config-invalid');
    await assert.rejects(observed.session.status(), (error) => error.reasonCode === 'runtime-service-unavailable');
    assert.equal(losses, 1);
    assert.equal(observed.storage.describe(), 'synchronous');
  } finally {
    unsubscribe();
  }
});

test('AuthGate binds <nimi-shell> to session state, unmounts on disconnect, and remounts with fresh viewKey on reconnect', async () => {
  const listeners = new Set();
  let recheckCount = 0;
  let mounts = 0;
  const scope1 = { viewKey: 'scope-1', client: {}, features: { modelSettings: true, localAgents: true, agentManagement: true }, signal: new AbortController().signal };
  let snapshot = {
    identity: { status: 'signed-in', user: { displayName: 'Lab User' }, viewKey: 'id-1', signal: new AbortController().signal },
    runtime: { status: 'connected', scope: scope1 },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    revoked: false,
    view: { viewKey: scope1.viewKey, scope: scope1 },
    webView: null,
  };
  const notify = () => { for (const fn of [...listeners]) fn(); };
  const fakeSession = {
    getSnapshot: () => snapshot,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    start: async () => {},
    acceptCallback: async () => false,
    recheck: async () => { recheckCount += 1; },
    connectRuntime: async () => {},
    cancelSignIn() {},
    disconnectRuntime() {},
    suspendRuntime() {},
    dispose() {},
    account: { kind: 'home-managed', openAccountOwner: async () => {} },
  };
  function App() {
    const [instance] = useState(() => { mounts += 1; return mounts; });
    return createElement('p', { id: 'app' }, `App instance ${instance}`);
  }
  const container = document.getElementById('root');
  const view = createRoot(container);
  try {
    await act(async () => {
      view.render(createElement(LabNavigationOwner, null,
        createElement(AuthGate, { session: fakeSession }, createElement(App))));
      await flush();
    });
    assert.equal(document.getElementById('app')?.textContent, 'App instance 1');

    // Disconnect blocks via <nimi-shell> and unmounts App.
    await act(async () => {
      snapshot = {
        ...snapshot,
        identity: { status: 'unavailable' },
        runtime: { status: 'unavailable' },
        issue: { area: 'runtime', reasonCode: 'runtime-service-unavailable', message: 'Runtime unavailable' },
        revoked: false,
        view: null,
      };
      notify();
      await flush();
    });
    assert.equal(document.getElementById('app'), null);
    const shell = container.querySelector('nimi-shell');
    assert.ok(shell?.shadowRoot?.querySelector('[data-shell-part="gate-card"]'));

    // Reconnect with a fresh viewKey opens a fresh App instance.
    await act(async () => {
      const scope2 = { viewKey: 'scope-2', client: {}, features: { modelSettings: true, localAgents: true, agentManagement: true }, signal: new AbortController().signal };
      snapshot = {
        ...snapshot,
        identity: { status: 'signed-in', user: { displayName: 'Lab User' }, viewKey: 'id-2', signal: new AbortController().signal },
        runtime: { status: 'connected', scope: scope2 },
        issue: null,
        revoked: false,
        view: { viewKey: scope2.viewKey, scope: scope2 },
      };
      notify();
      await flush();
    });
    assert.equal(document.getElementById('app')?.textContent, 'App instance 2');
    assert.equal(recheckCount, 0);
  } finally {
    await act(async () => view.unmount());
  }
});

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
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  IS_REACT_ACT_ENVIRONMENT: true,
};
const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createElement, act } = await import('react');
const { createRoot } = await import('react-dom/client');

const tempRoot = path.resolve(root, '.tmp');
mkdirSync(tempRoot, { recursive: true });
const buildDir = mkdtempSync(path.join(tempRoot, 'chat-session-configure-'));
await build({
  stdin: {
    contents: `
      export { LabChatSessionPage } from './src/lab/lab-only/chat-session-page.tsx';
      export { LabRendererProvider, LabWebViewContext } from './src/renderer/context.tsx';
    `,
    resolveDir: root,
    loader: 'ts',
  },
  outfile: path.join(buildDir, 'page.mjs'),
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  logLevel: 'silent',
});
const { LabChatSessionPage, LabRendererProvider, LabWebViewContext } = await import(
  pathToFileURL(path.join(buildDir, 'page.mjs')).href,
);

test.after(async () => {
  dom.window.close();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  const resolved = path.resolve(buildDir);
  assert.ok(resolved.startsWith(`${tempRoot}${path.sep}`));
  await rm(resolved, { recursive: true, force: true });
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function makeBindings(readJson, onWrite) {
  return {
    app: {
      projection: {
        promptDraft: () => '',
      },
      commands: {
        savePromptDraft: () => {},
        copyText: async () => ({ ok: true }),
        exportText: async () => ({ ok: true }),
        exportAsset: async () => ({ ok: true }),
      },
    },
    sdk: {
      storage: { assets: {} },
      runCapability: async () => { throw new Error('unused'); },
      deleteLocalAppVoiceAsset: async () => { throw new Error('unused'); },
      listLocalAppVoiceAssets: async () => [],
      uploadLocalAppArtifactStream: async () => { throw new Error('unused'); },
      aiConfig: {
        get: async () => ({
          config: { owner: { owner: { oneofKind: 'app', app: { appId: 'nimi.lab' } } }, capabilities: [] },
          revision: 'rev-1',
          effectiveSelections: [],
        }),
        overwrite: async () => {},
        listOptions: async () => ({ capabilities: [] }),
      },
      localAppClient: {
        storage: {
          readJson,
          writeJson: async (...args) => {
            onWrite(args);
            throw new Error('storage unavailable while offline');
          },
        },
        ai: {
          text: {
            stream: async () => { throw new Error('unused'); },
          },
        },
        aiConfig: {
          get: async () => ({
            config: { owner: { owner: { oneofKind: 'app', app: { appId: 'nimi.lab' } } }, capabilities: [] },
            revision: 'rev-1',
            effectiveSelections: [],
          }),
        },
      },
    },
    clock: { now: () => Date.now() },
  };
}

test('LabChatSessionPage disables Configure while loading, errored, or disconnected so offline clicks cannot save onto a dead client', async () => {
  const initialRead = deferred();
  let writes = 0;
  const bindings = makeBindings(() => initialRead.promise, () => { writes += 1; });

  const container = document.getElementById('root');
  const root = createRoot(container);
  const render = (connected, currentBindings = bindings) => act(async () => {
    root.render(
      createElement(
        LabRendererProvider,
        { bindings: currentBindings },
        createElement(
          LabWebViewContext.Provider,
          { value: { connected } },
          createElement(LabChatSessionPage, { runtime: null }),
        ),
      ),
    );
  });
  const configureButton = () => {
    const header = container.querySelector('.lab-realtime__head-actions');
    assert.ok(header, 'expected header actions container');
    const button = header.querySelector('button');
    assert.ok(button, 'expected Configure button');
    return button;
  };

  try {
    // 1. While initial load is in flight (blocked = true), Configure is disabled even when connected.
    await render(true);
    assert.equal(configureButton().disabled, true, 'Configure must stay disabled while conversation is still loading');

    // 2. Once loaded and connected, Configure is enabled even before a model is configured.
    await act(async () => {
      initialRead.resolve({ value: { version: 1, contextStart: 0, messages: [] } });
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    assert.equal(configureButton().disabled, false, 'Configure must be enabled when connected and loaded');

    // 3. When transport disconnects, Configure is disabled and clicking it cannot trigger a dead-client save.
    const writesBeforeOfflineClick = writes;
    await render(false);
    assert.equal(configureButton().disabled, true, 'Configure must be disabled when disconnected');
    await act(async () => {
      configureButton().click();
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    assert.equal(writes, writesBeforeOfflineClick, 'Offline Configure click must not invoke client.storage.writeJson');

    // 4. When load fails (blocked = true due to loadError), Configure stays disabled even when connected.
    const failedBindings = makeBindings(
      async () => { throw new Error('corrupt conversation file'); },
      () => { writes += 1; },
    );
    await render(true, failedBindings);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
    assert.equal(configureButton().disabled, true, 'Configure must remain disabled when loadError blocks the page');
    assert.equal(writes, writesBeforeOfflineClick);
  } finally {
    await act(async () => root.unmount());
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { NimiRuntimeConnectorCatalogEntry } from '@nimiplatform/sdk/runtime';
import type { RuntimeConfigConnectorSdkService } from '../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-service.js';

test('catalog browsing searches translated capabilities, pages results, and rejects stale or failed reads independently of connection checks', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  // Kit SelectField (Radix) calls pointer-capture and scroll APIs jsdom lacks.
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false;
  dom.window.HTMLElement.prototype.setPointerCapture = () => {};
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {};
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  const values: Record<string, unknown> = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver, ResizeObserver: ResizeObserverStub, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true };
  for (const name of Object.getOwnPropertyNames(dom.window)) {
    if (/^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in values)) values[name] = (dom.window as unknown as Record<string, unknown>)[name];
  }
  const previous = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { RuntimeConfigConnectorSdkProvider } = await import('../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-context.js');
  const { normalizeConnectorV11 } = await import('../src/shell/renderer/features/runtime-config/runtime-config-state-types.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { CloudConnectorCatalog } = await import('../src/shell/renderer/features/runtime-config/runtime-config-cloud-catalog.js');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  store.setState(state => ({ auth: { ...state.auth, status: 'authenticated', user: { id: 'account-a' } } }));
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: { runtimeConfig: { capabilityLabels: { textGenerate: '文本生成', imageGenerate: '图像生成' } } } } } });
  const reads: { id: string; options: unknown; resolve: (rows: readonly NimiRuntimeConnectorCatalogEntry[]) => void; reject: (error: Error) => void }[] = [];
  let checks = 0;
  const configured: string[] = [];
  const service = {
    sdkListConnectorCatalog: (id: string, options?: unknown) => new Promise<readonly NimiRuntimeConnectorCatalogEntry[]>((resolve, reject) => reads.push({ id, options, resolve, reject })),
    sdkTestConnector: () => { checks++; throw Error('not a catalog operation'); },
  } as unknown as RuntimeConfigConnectorSdkService;
  const render = (id: string, supportsLiveDiscovery = true) => act(async () => root.render(<AppStoreProvider store={store}><I18nextProvider i18n={i18n}><DesktopMotionProvider><RuntimeConfigConnectorSdkProvider service={service}>
    <CloudConnectorCatalog connector={normalizeConnectorV11({ id, hasCredential: true, status: 'healthy', managementStatus: 'active', lastCheckedAt: '2026-10-26T00:00:00Z' })} supportsLiveDiscovery={supportsLiveDiscovery} onConfigure={entry => configured.push(entry.providerModelId)} />
  </RuntimeConfigConnectorSdkProvider></DesktopMotionProvider></I18nextProvider></AppStoreProvider>));
  const row = (id: string): NimiRuntimeConnectorCatalogEntry => ({
    modelLabel: id,
    providerModelId: id,
    provider: 'test',
    capabilities: ['text.generate'],
    available: true,
    targetSource: 'catalog',
    verificationState: 'verified',
    defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
    selectableDialects: [],
  });
  try {
    await render('first');
    assert.equal(reads[0]!.id, 'first', 'historical success does not suppress catalog loading');
    assert.deepEqual(reads[0]!.options, { mode: 'snapshot' }, 'initial catalog open uses passive SNAPSHOT mode');
    await render('second');
    await act(async () => reads[0]!.resolve([row('late-first')]));
    assert.doesNotMatch(dom.window.document.body.textContent!, /late-first/);
    const rows = [row('second-model'), ...Array.from({ length: 44 }, (_, index) => ({ ...row(`model-${index}`), capabilities: [index < 20 ? 'text.generate' : 'image.generate'], available: index !== 0 }))];
    await act(async () => reads[1]!.resolve(rows));
    assert.match(dom.window.document.body.textContent!, /second-model/);
    const modelRows = () => [...dom.window.document.querySelectorAll('[data-testid^="cloud-model:"]')];
    const button = (label: string) => [...dom.window.document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label)!;
    assert.equal(modelRows().length, 20, 'large catalogs start with a bounded, browsable result set');
    await act(async () => button('runtimeConfig.cloudWorkspace.loadMore').click());
    assert.equal(modelRows().length, 40);
    await act(async () => button('runtimeConfig.cloudWorkspace.loadMore').click());
    assert.equal(modelRows().length, 45, 'all models remain reachable without duplicates');
    const capabilityTrigger = () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="runtimeConfig.cloudWorkspace.filterCapability"]')!;
    const selectCapability = async (label: string) => {
      await act(async () => {
        capabilityTrigger().click();
      });
      const option = [...dom.window.document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === label);
      assert.ok(option, label);
      await act(async () => { option.click(); });
      for (let i = 0; i < 40 && capabilityTrigger().getAttribute('aria-expanded') === 'true'; i++) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
      }
    };
    await selectCapability('图像生成');
    assert.equal(modelRows().length, 20);
    assert.ok(modelRows().every(item => item.textContent?.includes('图像生成')));
    await act(async () => button('runtimeConfig.cloudWorkspace.clearFilters').click());
    const input = dom.window.document.querySelector('input')!;
    const type = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await type('文本生成');
    assert.equal(modelRows().length, 20, 'search accepts the capability label the user sees');
    assert.ok(modelRows().every(item => item.textContent?.includes('文本生成')));
    await act(async () => button('runtimeConfig.cloudWorkspace.loadMore').click());
    assert.equal(modelRows().length, 21);
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Common.clear"]')!.click());
    assert.equal(input.value, '');
    assert.equal(modelRows().length, 20, 'clearing search resets the expanded result limit');
    assert.equal(dom.window.document.activeElement, input);
    await selectCapability('图像生成');
    await type('model-43');
    assert.equal(modelRows().length, 1);
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('button[aria-label="Common.clear"]')!.click());
    assert.match(capabilityTrigger().textContent ?? '', /图像生成/, 'clearing search preserves the selected capability');
    assert.equal(modelRows().length, 20);
    assert.ok(modelRows().every(item => item.textContent?.includes('图像生成')));
    await act(async () => button('runtimeConfig.cloudWorkspace.clearFilters').click());
    await type('not-a-model');
    assert.equal(modelRows().length, 0);
    assert.match(dom.window.document.body.textContent!, /noSearchMatches/);
    await act(async () => button('runtimeConfig.cloudWorkspace.clearFilters').click());
    const unavailable = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="cloud-model:model-0"] button')!;
    assert.equal(unavailable.disabled, true, 'unavailable models remain visible but cannot be configured');
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('[data-testid="cloud-model:second-model"] button')!.click());
    assert.deepEqual(configured, ['second-model'], 'the selected exact catalog entry reaches the consumer picker');
    await act(async () => button('runtimeConfig.cloudWorkspace.reloadCatalog').click());
    assert.deepEqual(reads[2]!.options, { mode: 'live', forceRefresh: true }, 'explicit reload triggers LIVE refresh');
    await act(async () => reads[2]!.resolve(rows));
    await act(async () => store.setState(state => ({ auth: { ...state.auth, user: { id: 'account-b' } } })));
    assert.doesNotMatch(dom.window.document.body.textContent!, /second-model/, 'old account content clears synchronously');
    await act(async () => reads[3]!.reject(new Error('private response secret=must-not-render')));
    assert.ok(dom.window.document.querySelector('[role="alert"]'));
    assert.doesNotMatch(dom.window.document.body.textContent!, /must-not-render/);

    // R2-P1-20: non-discovery provider never sends mode:'live' even on reload/error retry.
    await render('no-live', false);
    assert.deepEqual(reads[4]!.options, { mode: 'snapshot' });
    await act(async () => reads[4]!.resolve([row('snapshot-only-model')]));
    assert.equal(button('runtimeConfig.cloudWorkspace.reloadCatalog'), undefined, 'live reload button hidden when supportsLiveDiscovery is false');
    await render('no-live-err', false);
    await act(async () => reads[5]!.reject(new Error('snapshot failed')));
    await act(async () => button('runtimeConfig.cloudWorkspace.reloadCatalog').click());
    assert.deepEqual(reads[6]!.options, { mode: 'snapshot' }, 'retry on non-discovery provider stays on snapshot mode');
    await act(async () => reads[6]!.resolve([row('recovered-snapshot-model')]));
    assert.equal(checks, 0);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useEffect } from 'react';
import { JSDOM } from 'jsdom';

test('storage read failures stay unknown and prepared version maintenance does not depend on Check for updates', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { ProductUpdateProvider, useProductUpdate } = await import('../src/shell/renderer/features/home/product-update-context.js');
  const { DataManagementPage } = await import('../src/shell/renderer/features/settings/settings-data-management-page.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  await initI18n(); await changeLocale('en');
  let failEstimate = true, checks = 0, installs = 0;
  const status = { phase: 'prepared', currentVersion: '0.2.0', channel: 'beta', target: 'windows-amd64', candidateVersion: '0.3.0', releaseId: 'test-release',
    downloadedBytes: 1, totalBytes: 1, checkedAt: null, reason: null, installationAvailable: true, checkAvailable: false,
    recoveryAction: 'none', recoveryError: null, maintenanceAvailable: true };
  const bindings = { app: { commands: { settings: {
    estimateStorageUsage: async () => { if (failEstimate) throw new Error('estimate-unavailable'); return { localStorageBytes: 0, estimatedUsageBytes: 0, estimatedQuotaBytes: 0 }; },
    loadStorageDirs: async () => { throw new Error('dirs-unavailable'); },
    loadCheckSync: async () => { throw new Error('sync-unavailable'); },
  }, supportRepair: {}, productUpdate: {
    status: async () => status, homeReady: async () => status,
    check: async () => { checks++; return status; }, install: async () => { installs++; return status; },
  } } } } as never;
  function Page() { const update = useProductUpdate(); useEffect(update.homeReady, [update.homeReady]); return <DataManagementPage />; }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><DesktopRendererBindingProvider bindings={bindings}>
      <DesktopMotionProvider><ProductUpdateProvider><Page /></ProductUpdateProvider></DesktopMotionProvider>
    </DesktopRendererBindingProvider></QueryClientProvider>); await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const doc = dom.window.document;
    assert.match(doc.body.textContent!, /Storage estimates could not be read/);
    assert.match(doc.body.textContent!, /current data location could not be read/);
    assert.match(doc.body.textContent!, /Check and Sync status could not be read/);
    assert.doesNotMatch(doc.querySelector('#root')!.textContent!, /0 B/);
    failEstimate = false;
    const retry = [...doc.querySelectorAll('button')].find(button => button.textContent === 'Retry')!;
    await act(async () => { retry.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.match(doc.body.textContent!, /0 B/);
    assert.match(doc.body.textContent!, /current data location could not be read/);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    const maintenance = [...doc.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Review old versions')!;
    assert.ok(maintenance && !maintenance.disabled, doc.body.innerHTML.slice(-4500));
    await act(async () => { maintenance.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.ok(doc.querySelector('[data-testid="product-update-dialog"]'));
    assert.match(doc.querySelector('[data-testid="product-update-dialog"]')!.textContent!, /Review old versions/);
    assert.equal(checks, 0);
    assert.equal(installs, 0);
  } finally {
    await act(async () => root.unmount()); client.clear(); dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
  }
});

test('Check & Sync summarizes adopted disk assets separately from unchanged items', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { ProductUpdateProvider } = await import('../src/shell/renderer/features/home/product-update-context.js');
  const { DataManagementPage } = await import('../src/shell/renderer/features/settings/settings-data-management-page.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  await initI18n(); await changeLocale('en');
  const resources = [
    ...Array.from({ length: 6 }, (_, i) => ({ kind: 'model_asset', reference: `asset-unchanged-${i}`, status: 'available' as const, reason: 'MODEL_MANIFEST_REUSED' })),
    { kind: 'model_asset', reference: 'asset-adopted-inkling', status: 'available' as const, change: 'adopted' as const, reason: 'MODEL_MANIFEST_ADOPTED' },
    { kind: 'model_asset', reference: 'asset-adopted-mmproj', status: 'available' as const, change: 'adopted' as const, reason: 'MODEL_MANIFEST_ADOPTED' },
    { kind: 'media_codec', reference: 'ffmpeg', status: 'unavailable' as const, reason: 'MEDIA_CODEC_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED' },
    { kind: 'media_codec', reference: 'ffmpeg', status: 'unavailable' as const, reason: 'MEDIA_CODEC_PRIVATE_PREPARATION_REQUIRED' },
    { kind: 'environment_job', reference: 'earlier-job', status: 'failed' as const, reason: 'ENVIRONMENT_JOB_SUPERSEDED' },
    { kind: 'native-engine-package.llama', reference: 'earlier-selection', status: 'unavailable' as const, reason: 'ENVIRONMENT_SELECTION_SUPERSEDED' },
    { kind: 'environment_job', reference: 'current-failure', status: 'failed' as const, reason: 'ENVIRONMENT_JOB_TERMINAL_AFTER_REOPEN' },
    { kind: 'loadout', reference: 'missing-model', status: 'unavailable' as const, reason: 'LOADOUT_MODEL_ASSET_UNAVAILABLE' },
  ];
  const bindings = { app: { commands: { settings: {
    estimateStorageUsage: async () => ({ localStorageBytes: 0, estimatedUsageBytes: 0, estimatedQuotaBytes: 0 }),
    loadStorageDirs: async () => ({ nimiDataDir: 'D:/DataNimi', runtimeModelsDir: 'D:/DataNimi/models' }),
    loadCheckSync: async () => ({
      run: {
        runId: 'run-1', rootActivationId: 'act-1', trigger: 'manual', state: 'completed',
        owners: [{ ownerId: 'local_model_assets', state: 'completed', resources }],
        unclaimed: [],
      },
      obligation: null, error: null,
    }),
  }, supportRepair: {}, productUpdate: {
    status: async () => ({ phase: 'idle', currentVersion: '0.2.0', channel: 'beta', target: 'windows-amd64', candidateVersion: null, releaseId: null, downloadedBytes: 0, totalBytes: 0, checkedAt: null, reason: null, installationAvailable: false, checkAvailable: false, recoveryAction: 'none', recoveryError: null, maintenanceAvailable: false }),
    homeReady: async () => null,
    check: async () => null,
    install: async () => null,
  } } } } as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><DesktopRendererBindingProvider bindings={bindings}>
      <DesktopMotionProvider><ProductUpdateProvider><DataManagementPage /></ProductUpdateProvider></DesktopMotionProvider>
    </DesktopRendererBindingProvider></QueryClientProvider>); await new Promise(resolve => setTimeout(resolve, 20)); });
    const summary = dom.window.document.querySelector('[data-testid="data-management-check-sync-summary-local_model_assets"]');
    assert.ok(summary, 'expected Check & Sync owner summary');
    assert.match(summary.textContent!, /14 checked/);
    assert.match(summary.textContent!, /4 informational/);
    assert.match(summary.textContent!, /2 need attention/);
    assert.match(summary.textContent!, /2 re-registered from disk/);
    assert.match(summary.textContent!, /6 unchanged/);
    const checkSyncEl = dom.window.document.querySelector('[data-testid="data-management-check-sync"]')!;
    assert.match(checkSyncEl.textContent!, /Files verified and available for selection · ffmpeg/);
    assert.match(checkSyncEl.textContent!, /Shared installation files verified · ffmpeg/);
    assert.match(checkSyncEl.textContent!, /A later setup succeeded for this component · earlier-job/);
    assert.match(checkSyncEl.textContent!, /A newer verified selection is in use · earlier-selection/);
    assert.match(checkSyncEl.textContent!, /current-failure/);
    assert.match(checkSyncEl.textContent!, /missing-model/);
    assert.match(checkSyncEl.textContent!, /Re-registered from existing files on disk · asset-adopted-inkling/);
    assert.match(checkSyncEl.textContent!, /Re-registered from existing files on disk · asset-adopted-mmproj/);
    assert.match(checkSyncEl.textContent!, /Show 6 unchanged items/);
  } finally {
    await act(async () => root.unmount()); client.clear(); dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key]; }
  }
});

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';
import { NimiElectronInstalledAppError } from '@nimiplatform/kit/shell/electron/main';
import { createDesktopInstalledAppHost } from '../src-electron/installed-app-host.js';
import type { InstalledAppRun } from '../src/shell/shared/installed-app-types.js';
import { APP_INVENTORY_CHANGED_EVENT } from '../src/shell/shared/app-inventory-events.js';
import { groupAppsEntries } from '../src/shell/renderer/features/apps/apps-entry-groups.js';
import type { LocalDevelopmentRun } from '../src/shell/renderer/features/local-development/local-development-types.js';
import { AppPackageSourceClass, type ApprovedAppCatalogTarget, type AppPackageInfo } from '@nimiplatform/sdk/runtime/wire-types';
import type { DesktopAppsProjectionSource } from '../src/shell/renderer/features/apps/apps-panel-projection.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function mountOverview(source: DesktopAppsProjectionSource, online = true) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const ipc = Object.assign(new EventEmitter(), { invoke: async () => undefined });
  const bridge = installNimiElectronRuntimeBridge({
    contextBridge: { exposeInMainWorld: (key, api) => Object.assign(dom.window, { [key]: api }) },
    ipcRenderer: ipc,
  });
  const channel = bridge.listenChannelPrefix + APP_INVENTORY_CHANGED_EVENT;
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, React, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider, onlineManager } = await import('@tanstack/react-query');
  const { useAppsOverviewQuery, useAppInventoryInvalidation } = await import('../src/shell/renderer/features/apps/use-apps-overview.js');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  onlineManager.setOnline(online);
  let state!: ReturnType<typeof useAppsOverviewQuery>;
  function Harness() {
    useAppInventoryInvalidation();
    state = useAppsOverviewQuery(source);
    return <output>{state.isPending ? 'loading' : 'loaded'}</output>;
  }
  const root = createRoot(dom.window.document.getElementById('root')!);
  const settle = async () => {
    for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await act(async () => { root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>); });
  await settle();
  return {
    state: () => state,
    loaded: () => {
      const data = state.data;
      assert.equal(data?.status, 'loaded');
      if (data?.status !== 'loaded') throw Error('Inventory not loaded');
      return data;
    },
    settle,
    notify: () => ipc.emit(channel, {}, null),
    cleanup: async () => {
      await act(async () => { root.unmount(); });
      assert.equal(ipc.listenerCount(channel), 0);
      client.clear(); onlineManager.setOnline(true); dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

function localSource(): DesktopAppsProjectionSource {
  return {
    listRegistrations: async () => [],
    listRuns: async () => [],
    listPackageJobs: async () => [],
    listCommittedReleases: async () => [{
      appId: 'example.installed', displayName: 'Installed', sourceClass: AppPackageSourceClass.VERIFIED,
      version: '1.0.0', releaseRef: 'release:1', launchSelector: new Uint8Array([1]), appAccess: [],
    }],
  };
}

test('a run that starts during the first inventory read stays focusable without leaving Home', async () => {
  const current = { selector: 'dev-project-current', appId: 'example.dev', displayName: 'Example',
    canonicalProjectRoot: '/example', shell: 'electron' as const };
  const registration = { ...current, appAccess: [], capabilityContractRefs: [],
    sourceGeneration: 1, declarationGeneration: 1, registeredAtUnixMs: 1, updatedAtUnixMs: 1 };
  const run = (state: string): LocalDevelopmentRun =>
    ({ ...current, state, message: '', retryable: false, hostGeneration: 1 });
  const first = deferred<LocalDevelopmentRun[]>();
  let runs = 0;
  let catalog = 0;
  const view = await mountOverview({
    ...localSource(),
    listRegistrations: async () => [{ ...registration, selector: 'dev-project-other' }, registration],
    listRuns: async () => ++runs === 1 ? first.promise : [run(runs === 2 ? 'running' : 'stopped')],
    listApprovedCatalogTargets: async () => { catalog++; return { status: 'loaded', targets: [] }; },
  });
  const group = () => groupAppsEntries(view.loaded().entries).find(row => row.appId === current.appId);
  try {
    await act(async () => { view.notify(); });
    await view.settle();
    first.resolve([run('building')]);
    await view.settle();
    assert.equal(group()?.running, true);
    assert.equal(group()?.primary.localDevelopment?.selector, current.selector);
    await act(async () => { view.notify(); });
    await view.settle();
    assert.equal(group()?.active, false);
    assert.equal(runs, 3);
    assert.equal(catalog, 1);
  } finally { await view.cleanup(); }
});

test('Home refreshes once when the supervisor reaps two installed Apps without a renderer request', async () => {
  const base = localSource();
  const [release] = await base.listCommittedReleases();
  const apps = ['first', 'second'].map((launchSelector, index) => ({
    launchSelector, appId: 'example.' + launchSelector, version: '1.0.0', launchId: String(index + 1).repeat(64),
  }));
  let running = true, reads = 0, changes = 0;
  const stopped: string[] = [];
  const changed = deferred<void>();
  const host = createDesktopInstalledAppHost({
    list: async () => running ? apps : [],
    status: async () => {
      if (!running) throw new NimiElectronInstalledAppError('runtime-service-unavailable');
      return { running: true, exitCode: null };
    },
    access: async () => ({ available: false, reasonCode: 'LOCAL_APP_SESSION_REVOKED', executionScopeRef: '' }),
    launch: async () => { throw Error('must not relaunch'); },
    async focus() {}, async stop() {}, async end() {}, async completeUninstall() {},
  }, undefined, value => {
    if (value.state === 'stopped') stopped.push(value.displayName);
  }, undefined, () => { changes++; view.notify(); changed.resolve(); });
  const view = await mountOverview({
    ...base,
    listCommittedReleases: async () => apps.map(({ launchSelector, appId }) => ({
      ...release!, appId, releaseRef: 'release:' + appId, launchSelector: new TextEncoder().encode(launchSelector),
    })),
    listInstalledRuns: async () => {
      reads++;
      return host.commandHandlers.installed_app_runs_list!({ payload: {} }) as Promise<InstalledAppRun[]>;
    },
  });
  const groups = () => groupAppsEntries(view.loaded().entries);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    assert.deepEqual(groups().map(row => row.running), [true, true]);
    assert.equal(changes, 0);
    running = false;
    await act(async () => {
      await Promise.race([changed.promise, new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error('Home did not observe the exits')), 4000);
      })]);
    });
    await view.settle();
    assert.deepEqual(stopped.sort(), ['example.first', 'example.second']);
    assert.deepEqual(groups().map(row => row.active), [false, false]);
    assert.equal(changes, 1);
    assert.equal(reads, 2);
  } finally {
    clearTimeout(timeout);
    await host.detach();
    await view.cleanup();
  }
});

test('local inventory appears while catalog and artwork are pending; remote-only metadata is never read', async () => {
  const catalog = deferred<readonly ApprovedAppCatalogTarget[]>();
  const info = deferred<AppPackageInfo>();
  const reads: string[] = [];
  const view = await mountOverview({
    ...localSource(),
    listApprovedCatalogTargets: async () => ({ status: 'loaded', targets: await catalog.promise }),
    readPackageInfo: async (request) => { reads.push(request.installedReleaseRef); return info.promise; },
  });
  try {
    assert.equal(view.state().isPending, false);
    assert.equal(view.loaded().catalogStatus, 'loading');
    assert.equal(view.state().updatesStatus, 'loading');
    assert.equal(view.loaded().entries[0]?.identity.displayName, 'Installed');
    assert.equal(view.loaded().entries[0]?.iconUrl, null);
    await act(async () => {
      catalog.resolve([
        { appId: 'example.installed', version: '2.0.0' } as ApprovedAppCatalogTarget,
        { appId: 'example.remote', version: '1.0.0' } as ApprovedAppCatalogTarget,
      ]);
    });
    await view.settle();
    assert.equal(view.loaded().entries.length, 1);
    assert.equal(view.loaded().entries[0]?.catalogTarget?.version, '2.0.0');
    assert.deepEqual(reads, ['release:1']);
    await act(async () => { info.resolve({ appId: 'example.installed', version: '1.0.0', iconPngBase64: 'artwork' } as AppPackageInfo); });
    await view.settle();
    assert.equal(view.loaded().entries[0]?.iconUrl, 'data:image/png;base64,artwork');
    assert.equal(view.loaded().entries[0]?.catalogTarget?.version, '2.0.0');
    await act(async () => { await view.state().refetch(); });
    await view.settle();
    assert.deepEqual(reads, ['release:1'], 'unchanged installed metadata is reused on refresh');
  } finally { await view.cleanup(); }
});

test('catalog failure preserves imported local apps', async () => {
  const catalog = deferred<readonly ApprovedAppCatalogTarget[]>();
  let recovered = false;
  const base = localSource();
  const view = await mountOverview({
    ...base,
    listCommittedReleases: async () => (await base.listCommittedReleases()).map((row) => ({ ...row, sourceClass: AppPackageSourceClass.USER_IMPORTED })),
    listApprovedCatalogTargets: async () => ({ status: 'loaded', targets: recovered ? [] : await catalog.promise }),
  });
  try {
    assert.equal(view.state().isPending, false);
    await act(async () => { catalog.reject(Error('Registry offline')); });
    await view.settle();
    assert.equal(view.loaded().catalogStatus, 'unavailable');
    assert.equal(view.loaded().runtimeError, null);
    assert.equal(view.loaded().entries[0]?.identity.sourceClass, 'user_imported');
    assert.equal(view.state().updatesStatus, 'unavailable');
    recovered = true;
    await act(async () => { await view.state().refreshUpdates(); });
    await view.settle();
    assert.equal(view.state().updatesStatus, 'ready', 'retry refreshes the catalog as well as the inventory');
  } finally { await view.cleanup(); }
});

test('catalog updates cannot attach verified targets to an imported release', async () => {
  const base = localSource();
  const view = await mountOverview({
    ...base,
    listCommittedReleases: async () => (await base.listCommittedReleases()).map((row) => ({ ...row, sourceClass: AppPackageSourceClass.USER_IMPORTED })),
    listApprovedCatalogTargets: async () => ({ status: 'loaded', targets: [{ appId: 'example.installed', version: '2.0.0' } as ApprovedAppCatalogTarget] }),
  });
  try {
    assert.equal(view.loaded().catalogStatus, 'loaded');
    assert.equal(view.loaded().entries[0]?.catalogTarget, null);
    assert.equal(view.loaded().entries[0]?.committedRelease?.version, '1.0.0');
  } finally { await view.cleanup(); }
});

test('conflicting catalog rows fail only the remote projection', async () => {
  const target = { appId: 'example.installed', version: '2.0.0' } as ApprovedAppCatalogTarget;
  const view = await mountOverview({ ...localSource(), listApprovedCatalogTargets: async () => ({ status: 'loaded', targets: [target, target] }) });
  try {
    assert.equal(view.loaded().catalogStatus, 'unavailable');
    assert.equal(view.loaded().entries[0]?.identity.displayName, 'Installed');
    assert.equal(view.loaded().entries[0]?.catalogTarget, null);
  } finally { await view.cleanup(); }
});

test('offline browser state still reads local Runtime inventory and stored Catalog', async () => {
  let catalogReads = 0;
  const target = { appId: 'example.installed', version: '2.0.0' } as ApprovedAppCatalogTarget;
  const view = await mountOverview({
    ...localSource(),
    listApprovedCatalogTargets: async () => {
      catalogReads += 1;
      return { targets: [target], status: 'stale' as const, updatedAtUnixMs: 123 };
    },
  }, false);
  try {
    assert.equal(view.state().isPending, false);
    assert.equal(view.loaded().entries.length, 1);
    assert.equal(view.loaded().catalogStatus, 'stale');
    assert.equal(view.loaded().catalogUpdatedAtUnixMs, 123);
    assert.equal(view.loaded().entries[0]?.catalogTarget?.version, '2.0.0');
    assert.equal(view.loaded().entries[0]?.catalogStale, true);
    assert.equal(catalogReads, 1);
  } finally { await view.cleanup(); }
});

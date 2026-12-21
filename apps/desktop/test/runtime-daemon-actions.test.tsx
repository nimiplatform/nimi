import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { RuntimeConfigConnectorSdkService } from '../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-service.js';
import type { SystemEntryContextValue } from '../src/shell/renderer/features/system-entry/system-entry-context.js';

test('Diagnostics reports daemon actions independently of health checks and retains refresh failures', async t => {
  const { dom, cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  const { TooltipProvider, nimiToast } = await import('@nimiplatform/kit/ui');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopI18nResourceProvider } = await import('../src/shell/renderer/i18n/i18n-context.js');
  const { initI18n, changeLocale, productionDesktopI18n } = await import('../src/shell/renderer/i18n/index.js');
  const { SystemEntryProviderContext } = await import('../src/shell/renderer/features/system-entry/system-entry-context.js');
  const { RuntimeConfigConnectorSdkProvider } = await import('../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-context.js');
  const { useRuntimeConfigPanelController } = await import('../src/shell/renderer/features/runtime-config/runtime-config-panel-controller.js');
  const { AdvancedDiagnosticsPage } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-advanced-diagnostics.js');
  const { NimiRuntimeHealthCoordinator } = await import('../src/shell/renderer/features/runtime-config/runtime-health-coordinator.js');
  await initI18n();
  await changeLocale('en');
  const store = createAppStore();
  store.getState().setBootstrapReady(true);
  await store.navigation.push({ id: 'diagnostics' });
  const toasts = t.mock.method(nimiToast, 'show');
  t.after(() => nimiToast.clear());
  const messages = () => toasts.mock.calls.map(({ arguments: [toast] }) => [toast.tone, toast.message]);
  const unavailable = Object.assign(new Error('runtime-service-unavailable'), { reasonCode: 'runtime-service-unavailable' });
  const fetchRuntimeHealth = t.mock.fn(async () => { throw unavailable; });
  const coordinator = new NimiRuntimeHealthCoordinator({
    fetchRuntimeHealth,
    subscribeRuntimeHealth: async () => (async function* () {})(),
    subscribeRuntimeConnected: () => () => {},
    subscribeRuntimeDisconnected: () => () => {},
  });
  const running = { running: true, managed: true, launchMode: 'RELEASE', grpcAddr: 'protected' } as const;
  const stopped = { ...running, running: false, lastError: 'runtime-service-repair-required' };
  const daemon: DesktopCanonicalRendererBindings['app']['commands']['runtimeDaemon'] = {
    available: () => true,
    status: async () => running,
    restart: async () => running,
    start: async () => running,
  };
  const bindings = {
    app: { commands: {
      runtimeDaemon: daemon,
      runtimeConfigNavigation: { takeAction: () => null, subscribe: () => () => {} },
    } },
    clock: { now: Date.now },
    sdk: {
      runtimeHealthCoordinator: () => coordinator,
      auditAdmin: () => ({ listDesktopAuditEvents: async () => ({ events: [], nextPageToken: '' }) }),
      localAudit: () => ({ listLocalAudits: async () => ({ events: [], nextPageToken: '' }) }),
      localEnvironmentRpc: () => ({
        resolveLocalEnvironmentPlan: async () => ({ plan: { dependencies: [] } }),
        listLocalEnvironmentDependencyJobs: async () => ({ jobs: [] }),
      }),
    },
  } as unknown as DesktopCanonicalRendererBindings;
  function Diagnostics() { return <AdvancedDiagnosticsPage model={useRuntimeConfigPanelController()} />; }
  const doc: Document = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);
  const click = async (selector: string) => {
    const button = doc.querySelector<HTMLButtonElement>(selector);
    assert.ok(button && !button.disabled, selector);
    await act(async () => button.click());
  };
  try {
    await act(async () => root.render(
      <AppStoreProvider store={store}><DesktopRendererBindingProvider bindings={bindings}>
        <DesktopI18nResourceProvider resource={productionDesktopI18n}><TooltipProvider>
          <SystemEntryProviderContext.Provider value={{ homeVisible: false } as SystemEntryContextValue}>
            <RuntimeConfigConnectorSdkProvider service={{} as RuntimeConfigConnectorSdkService}>
              <Diagnostics />
            </RuntimeConfigConnectorSdkProvider>
          </SystemEntryProviderContext.Provider>
        </TooltipProvider></DesktopI18nResourceProvider>
      </DesktopRendererBindingProvider></AppStoreProvider>,
    ));
    const restart = '[data-testid="runtime-service-restart"]';
    const card = doc.querySelector('[data-testid="runtime-daemon-service-card"]')!;
    await click(restart);
    assert.deepEqual(messages(), [['success', 'Runtime daemon restart completed']]);
    assert.equal(fetchRuntimeHealth.mock.callCount(), 0);

    await click('button[aria-label="Refresh"]');
    assert.equal(fetchRuntimeHealth.mock.callCount(), 1);
    assert.equal(doc.querySelector('[role="alert"]')?.textContent, unavailable.message);
    daemon.status = async () => { throw unavailable; };
    await click('[data-testid="runtime-service-refresh"]');
    assert.match(card.textContent!, /runtime-service-unavailable/);

    daemon.restart = async () => { throw unavailable; };
    await click(restart);
    assert.deepEqual(messages().slice(1), [['danger', 'Runtime daemon restart failed: runtime-service-unavailable']]);
    assert.match(card.textContent!, /runtime-service-unavailable/);

    daemon.restart = async () => ({ ...running, running: false });
    daemon.status = async () => stopped;
    await click(restart);
    assert.deepEqual(messages().slice(2), [['warning', 'Runtime daemon restart stopped']]);
    assert.match(card.textContent!, /runtime-service-repair-required/);

    const start = [...card.querySelectorAll('button')].find(button => button.textContent === 'Start');
    assert.ok(start && !start.disabled);
    await act(async () => start.click());
    assert.deepEqual(messages().slice(3), [['success', 'Runtime daemon start completed']]);
    assert.doesNotMatch(card.textContent!, /runtime-service-repair-required/);
    assert.equal(fetchRuntimeHealth.mock.callCount(), 1);
    assert.equal(doc.querySelector('[role="alert"]')?.textContent, unavailable.message);

    daemon.status = async () => ({ ...running, managed: false, launchMode: 'SOURCE' });
    await click('[data-testid="runtime-service-refresh"]');
    assert.deepEqual([...card.querySelectorAll('button')].map(button => button.textContent), ['Refresh']);
    assert.match(card.textContent!, /development terminal/);
  } finally {
    await act(async () => root.unmount());
    coordinator.stop();
    store.navigation.dispose();
    cleanup();
  }
});

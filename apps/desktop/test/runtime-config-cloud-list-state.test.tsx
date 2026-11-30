import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState } from 'react';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';
import { I18nextProvider } from 'react-i18next';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { RuntimeConfigConnectorSdkService } from '../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-service.js';
import type { RuntimeConfigPanelControllerModel } from '../src/shell/renderer/features/runtime-config/runtime-config-panel-types.js';
import type { ApiConnector, RuntimeConfigStateV11 } from '../src/shell/renderer/features/runtime-config/runtime-config-state-types.js';

async function mountCloudPage(compact: boolean) {
  const { dom, cleanup } = installDomGlobals({ compact });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTo', { value: () => {} });
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { i18n, initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { RuntimeConfigConnectorSdkProvider } = await import('../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-context.js');
  const { normalizeConnectorV11 } = await import('../src/shell/renderer/features/runtime-config/runtime-config-state-types.js');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { CloudServicesPage } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-cloud.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { createRoot } = await import('react-dom/client');
  await initI18n();
  await changeLocale('en');
  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  await store.navigation.push({ id: 'cloud' });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const reads: { resolve: (rows: ApiConnector[]) => void; reject: (error: Error) => void }[] = [];
  const sdk = {
    sdkListProviderCatalog: async () => [],
    sdkListConnectors: () => new Promise<ApiConnector[]>((resolve, reject) => reads.push({ resolve, reject })),
  } as unknown as RuntimeConfigConnectorSdkService;
  const bindings = {
    sdk: {}, app: { commands: { connectorAuth: {} }, projection: { developerModeEnabled: () => false } },
    clock: { now: Date.now },
  } as unknown as DesktopCanonicalRendererBindings;
  const staleConnector = normalizeConnectorV11({ id: 'previous', label: 'Previously read connector', hasCredential: false });
  function Arrange({ cached }: { cached: boolean }) {
    const [state, updateState] = useState<RuntimeConfigStateV11>(() => ({
      connectors: cached ? [staleConnector] : [],
    }) as RuntimeConfigStateV11);
    const model = {
      selectedConnector: null, orderedConnectors: state.connectors, updateState, checkingConnector: null,
    } as unknown as RuntimeConfigPanelControllerModel;
    return <CloudServicesPage model={model} state={state} />;
  }
  const render = (cached: boolean) => act(async () => root.render(
    <I18nextProvider i18n={i18n}><AppStoreProvider store={store}><DesktopRendererBindingProvider bindings={bindings}>
      <RuntimeConfigConnectorSdkProvider service={sdk}><DesktopMotionProvider><TooltipProvider>
        <Arrange key={String(cached)} cached={cached} />
      </TooltipProvider></DesktopMotionProvider></RuntimeConfigConnectorSdkProvider>
    </DesktopRendererBindingProvider></AppStoreProvider></I18nextProvider>,
  ));
  const dispose = async () => {
    await act(async () => root.unmount());
    store.navigation.dispose();
    cleanup();
  };
  return { body: dom.window.document.body, render, reads, navigation: store.navigation, dispose };
}

test('Cloud distinguishes loading, list failure, stale rows, and confirmed empty', async () => {
  const { body, render, reads, dispose } = await mountCloudPage(false);
  try {
    await render(false);
    assert.match(body.textContent!, /Loading connections/);
    await act(async () => reads[0]!.reject(new Error('Runtime list failed')));
    assert.match(body.textContent!, /Couldn’t load connections/);
    assert.doesNotMatch(body.textContent!, /Showing the last available list/);
    assert.equal(body.querySelector('[data-testid="cloud-empty-state"]'), null);
    const retry = body.querySelector<HTMLButtonElement>('[data-testid="cloud-connector-list-unavailable"] button');
    assert.ok(retry);
    await act(async () => retry.click());
    await act(async () => reads[1]!.resolve([]));
    assert.equal(body.querySelector('[data-testid="cloud-connector-list-unavailable"]'), null);
    assert.ok(body.querySelector('[data-testid="cloud-empty-state"]'));
    const sidebarOnEmpty = body.querySelector('aside');
    assert.ok(sidebarOnEmpty, 'cloud sidebar stays mounted even with 0 connectors');
    assert.ok(sidebarOnEmpty.querySelector('[data-testid="cloud-sidebar-empty"]'));
    const footerButtons = [...sidebarOnEmpty.querySelectorAll<HTMLButtonElement>('.desktop-sidebar__footer button')];
    assert.equal(footerButtons.length, 2, 'sidebar footer keeps Add/History actions accessible');
    assert.ok(footerButtons[0]!.classList.contains('nimi-action--primary'), 'primary Add cloud service CTA uses Kit primary tone');
    assert.equal(footerButtons[0]!.classList.contains('desktop-sidebar__row'), false, 'primary CTA does not carry desktop-sidebar__row hover clobber class');
    assert.ok(footerButtons[1]!.classList.contains('nimi-action--ghost'), 'Call history action uses Kit ghost tone');
    assert.equal(footerButtons[1]!.classList.contains('desktop-sidebar__row'), false, 'Call history action does not carry desktop-sidebar__row');
    assert.equal(body.querySelector('[data-nimi-requested-material="glass-regular"]'), null, 'cloud stage uses solid-first surface without glass-regular');

    await render(true);
    await act(async () => reads[2]!.reject(new Error('Inventory temporarily unavailable')));
    assert.match(body.textContent!, /Showing the last available list/);
    assert.match(body.textContent!, /Previously read connector/);
    assert.ok(body.querySelector('aside'), 'cloud sidebar stays mounted with 1 connector');
  } finally {
    await dispose();
  }
});

test('Compact Cloud keeps a cancelled selection open and closes on navigation or reselection', async () => {
  const { body, render, navigation, dispose } = await mountCloudPage(true);
  try {
    await render(true);
    const trigger = body.querySelector<HTMLButtonElement>('.desktop-module-sidebar-trigger');
    assert.ok(trigger);
    const selectRow = async () => {
      const row = body.querySelector<HTMLButtonElement>('aside [role="listitem"] button');
      assert.ok(row, 'the open sidebar contains the cached connection');
      await act(async () => row.click());
    };

    await act(async () => trigger.click());
    const initial = navigation.getSnapshot().current;
    const removeGuard = navigation.registerLeaveGuard(() => 'cancel');
    await selectRow();
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(navigation.getSnapshot().current, initial);

    removeGuard();
    await selectRow();
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    const selected = navigation.getSnapshot().current;
    assert.deepEqual(selected.destination, { id: 'cloud', runtime: { connectorId: 'previous' } });

    await act(async () => trigger.click());
    await selectRow();
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(navigation.getSnapshot().current.key, selected.key);
  } finally {
    await dispose();
  }
});

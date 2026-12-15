import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', shortCircuit: true, source: 'export default {};' };
    }
    if (/\.(png|svg|webp|jpg|jpeg)$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (/\/features\/apps\/apps-panel(?:\.tsx|\.ts|\.js)?$/u.test(url)) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'import React from "react"; export function AppsPanel() { return React.createElement("div", { "data-testid": "stub-apps-panel" }, "Apps"); }',
      };
    }
    if (/\/features\/runtime-config\/runtime-config-panel-view(?:\.tsx|\.ts|\.js)?$/u.test(url)) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'import React from "react"; export function RuntimeConfigPanelBody() { return React.createElement("div", { "data-testid": "stub-runtime-panel" }, "Runtime"); }',
      };
    }
    return nextLoad(url, context);
  },
});

function installDomGlobals() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  class ObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number, y?: number) {
    this.scrollTop = typeof options === 'number' ? (y ?? 0) : (options?.top ?? 0);
    this.scrollLeft = typeof options === 'number' ? options : (options?.left ?? 0);
  };
  dom.window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  })) as unknown as typeof dom.window.matchMedia;

  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLFormElement: dom.window.HTMLFormElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle,
    ResizeObserver: ObserverStub,
    IntersectionObserver: ObserverStub,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of Object.getOwnPropertyNames(dom.window)) {
    if (/^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in globals)) {
      globals[name] = (dom.window as unknown as Record<string, unknown>)[name];
    }
  }
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  return {
    dom,
    cleanup() {
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

test('the rail bell toggles the drawer without changing the current page or filter', async () => {
  const { dom, cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { MessagesBell } = await import('../src/shell/renderer/app-shell/layouts/navigation-config.js');
  const { getHomeMessagesDrawerOpen, getHomeMessagesDrawerFilter, setHomeMessagesDrawerOpen } =
    await import('../src/shell/renderer/features/home/home-messages-drawer-state.js');
  const { initI18n } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  const store = createAppStore();
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await act(async () => root.render(
      <AppStoreProvider store={store}>
        <TooltipProvider><MessagesBell hasUnread /></TooltipProvider>
      </AppStoreProvider>,
    ));
    for (const destination of [
      { id: 'home' }, { id: 'explore', search: 'Mars' }, { id: 'home', homeSection: 'integrations' },
      { id: 'notification', messageFilter: 'unread', messageSource: 'realm' },
    ] as const) {
      await act(async () => { await store.navigation.push(destination); });
      const before = store.navigation.getSnapshot();
      const button = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="messages-bell"]')!;
      assert.equal(button.getAttribute('aria-current'), destination.id === 'notification' ? 'page' : null);
      assert.ok(button.querySelector('[role="status"]'));
      for (const open of [true, false]) {
        await act(async () => button.click());
        assert.equal(button.getAttribute('aria-expanded'), String(open));
        assert.equal(getHomeMessagesDrawerOpen(), open);
        assert.equal(getHomeMessagesDrawerFilter(), 'all');
        assert.equal(store.navigation.getSnapshot(), before);
      }
    }
  } finally {
    await act(async () => root.unmount());
    setHomeMessagesDrawerOpen(false);
    store.navigation.dispose();
    cleanup();
  }
});

test('OBS-004(a): Messages Drawer uses opaque Light and Dark surface tokens while preserving OBS-004(b) notice suppression', async () => {
  const [foundationCss, drawerSource, columnSource] = await Promise.all([
    readFile(new URL('../src/shell/renderer/foundation.css', import.meta.url), 'utf8'),
    readFile(new URL('../src/shell/renderer/features/home/home-messages-drawer.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/shell/renderer/features/home/home-messages-column.tsx', import.meta.url), 'utf8'),
  ]);

  const lightStart = foundationCss.indexOf(':root[data-nimi-scheme="light"],');
  const darkStart = foundationCss.indexOf('.dark, :root[data-nimi-scheme="dark"], [data-nimi-scheme="dark"]');
  const mediaStart = foundationCss.indexOf('@media (prefers-reduced-transparency: reduce)');
  assert.ok(lightStart >= 0 && darkStart > lightStart && mediaStart > darkStart, 'foundation.css has light and dark token blocks');

  const lightBlock = foundationCss.slice(lightStart, darkStart);
  const darkBlock = foundationCss.slice(darkStart, mediaStart);

  assert.match(lightBlock, /--nimi-home-drawer-bg:\s*var\(--nimi-surface-card(?:\s*,\s*#[0-9a-fA-F]{6})?\);/u);
  assert.match(darkBlock, /--nimi-home-drawer-bg:\s*var\(--nimi-surface-card(?:\s*,\s*#[0-9a-fA-F]{6})?\);/u);
  assert.doesNotMatch(foundationCss, /--nimi-home-drawer-bg:\s*rgba\(/u, 'drawer background must not be translucent rgba');
  assert.doesNotMatch(foundationCss, /--nimi-home-drawer-bg:\s*var\(--nimi-surface-overlay\)/u, 'drawer background must not use translucent overlay token');

  assert.match(drawerSource, /bg-\[var\(--nimi-home-drawer-bg\)\]/u);
  assert.match(columnSource, /group-has-\[\.home-message-notices:not\(:empty\)\]\/messages:hidden/u, 'OBS-004(b) notice suppression remains intact');
});

test('OBS-008(a): AI Capabilities sidebar adds bottom scroll clearance and fade above the sticky footer without altering OBS-008(b)', async () => {
  const { dom, cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { initI18n, changeLocale, productionDesktopI18n } = await import('../src/shell/renderer/i18n/index.js');
  const { DesktopI18nResourceProvider } = await import('../src/shell/renderer/i18n/i18n-context.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { homeRuntimeDestination } = await import('../src/shell/renderer/app-shell/providers/home-navigation.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { AiSettingsPage } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-ai-settings.js');

  await initI18n();
  await changeLocale('en');

  const store = createAppStore();
  store.navigation.reset(homeRuntimeDestination('aiSettings'));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

  const sdk = {
    appId: () => 'nimi.chat',
    machineProduct: () => ({
      local: {
        loadouts: {
          get: async () => ({ loadouts: [], selections: [], selectionRevisions: {} }),
          listRecipes: async () => [
            {
              recipeId: 'r-text',
              revision: '1',
              title: 'Gemma 4',
              capabilityContract: 'text.generate',
              implementation: { implementationId: 'impl', driverId: 'd', driverDialect: 'x' },
              defaultOptions: {},
              implementationSupportedFeatures: [],
              applicability: 'supported',
              reasons: [],
              slots: [],
            },
            {
              recipeId: 'r-audio',
              revision: '1',
              title: 'Separator',
              capabilityContract: 'audio.separate',
              implementation: { implementationId: 'impl', driverId: 'd', driverDialect: 'x' },
              defaultOptions: {},
              implementationSupportedFeatures: [],
              applicability: 'supported',
              reasons: [],
              slots: [],
            },
          ],
        },
      },
      apps: { listApprovedAppCatalogTargets: async () => ({ reasonCode: 'ACTION_EXECUTED', targets: [] }) },
    }),
    localEnvironmentRpc: () => ({
      listModelAssets: async () => ({ assets: [], nextPageToken: '' }),
      listVerifiedAssets: async () => ({ assets: [], nextPageToken: '' }),
      listLocalEnvironmentDependencyJobs: async () => ({ jobs: [] }),
      collectDeviceProfile: async () => ({
        profile: {
          os: 'darwin',
          arch: 'arm64',
          totalRamBytes: '0',
          availableRamBytes: '0',
          diskFreeBytes: '0',
          ports: [],
          gpu: { available: false, vendor: '', model: '', totalVramBytes: '0', availableVramBytes: '0', memoryModel: 0 },
          python: { available: false, version: '' },
          npu: { available: false, ready: false, vendor: '', runtime: '', detail: '' },
        },
      }),
    }),
    accountProduct: () => ({ profiles: { list: async () => [] } }),
    accountRuntime: () => ({ auth: {} }),
    withRuntimeProtectedScopes: async (_scopes: string[], fn: (options: Record<string, never>) => Promise<unknown>) => fn({}),
  };
  const bindings = { app: { commands: {} }, sdk };
  const root = createRoot(dom.window.document.getElementById('root')!);
  const noop = () => undefined;

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AppStoreProvider store={store}>
            <DesktopRendererBindingProvider bindings={bindings as never}>
              <DesktopI18nResourceProvider resource={productionDesktopI18n}>
                <DesktopMotionProvider>
                  <TooltipProvider>
                    <AiSettingsPage
                      runtimeWritesDisabled={false}
                      focusedTaskId={null}
                      actionFocus={null}
                      savedConfigsContext={null}
                      profileUseOwner={null}
                      onOpenSetupTask={noop}
                      onCloseSetupTask={noop}
                      onOpenModelFiles={noop}
                      onOpenSavedConfigs={noop}
                      onOpenModelMarket={noop}
                      onOpenAdvancedDiagnostics={noop}
                      onOpenCloudServices={noop}
                      onClearActionFocus={noop}
                      onCloseProfileUseOwner={noop}
                      onCloseSavedConfigs={noop}
                    />
                  </TooltipProvider>
                </DesktopMotionProvider>
              </DesktopI18nResourceProvider>
            </DesktopRendererBindingProvider>
          </AppStoreProvider>
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 35));
    });

    const search = dom.window.document.querySelector('[data-testid="ai-capabilities-search"]');
    assert.ok(search?.querySelector('input[aria-label="Search capabilities"]'), 'AI Capabilities sidebar search rendered');
    const scrollRoot = search.nextElementSibling as HTMLElement | null;
    const footer = dom.window.document.querySelector('.desktop-sidebar__footer');
    assert.ok(scrollRoot && footer, 'Sidebar ScrollArea and sticky footer rendered');
    assert.equal(scrollRoot.nextElementSibling, footer, 'ScrollArea sits directly above the sticky footer');
    assert.ok(scrollRoot.classList.contains('pb-3'), 'ScrollArea reserves bottom clearance padding above the sticky footer');

    const viewport = scrollRoot.querySelector('[data-fade-edges="bottom"]');
    assert.ok(viewport, 'ScrollArea viewport applies bottom fade mask so scrolled items do not slice against the divider');
    const groups = scrollRoot.querySelector('.desktop-sidebar__groups');
    assert.ok(groups?.classList.contains('pb-3'), 'Inner sidebar group stack adds extra bottom scroll clearance');

    // OBS-008(b) preserved: unset capabilities with no downloaded files keep accessible text only (no visible hollow ring).
    const textRow = dom.window.document.querySelector('[data-testid="ai-capability:text.generate"]');
    assert.ok(textRow, 'text.generate row rendered');
    assert.equal(textRow.querySelector('[data-rail-state="unset"]'), null, 'OBS-008(b): unset row without downloaded files omits hollow ring');
    assert.ok(textRow.querySelector('.sr-only'), 'OBS-008(b): unset row retains accessible screen-reader status');
  } finally {
    await act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    queryClient.clear();
    store.navigation.dispose();
    cleanup();
  }
});

test('OBS-010: DESKTOP_PANEL_VARIANTS and MainLayoutPanelStack stack active keep-alive runtime above exiting panels without ghosting', async () => {
  const { DESKTOP_PANEL_VARIANTS } = await import('../src/shell/renderer/ui/motion/desktop-motion.js');
  const initialVariant = DESKTOP_PANEL_VARIANTS.initial as (reduced: boolean) => Record<string, unknown>;
  const animateVariant = DESKTOP_PANEL_VARIANTS.animate as (reduced: boolean) => Record<string, unknown>;
  const exitVariant = DESKTOP_PANEL_VARIANTS.exit as (reduced: boolean) => Record<string, unknown>;
  for (const reduced of [false, true]) {
    assert.equal(initialVariant(reduced).y, 0, 'panel entry has zero vertical bounce');
    assert.equal(animateVariant(reduced).y, 0, 'panel animate stays at y=0');
    const target = exitVariant(reduced);
    assert.equal(target.y, 0, 'panel exit stays at y=0');
    assert.equal(target.position, 'absolute');
    assert.equal(target.inset, 0);
    assert.equal(target.zIndex, 0);
    assert.equal(target.pointerEvents, 'none');
    const transition = target.transition as Record<string, unknown>;
    assert.deepEqual(transition.zIndex, { duration: 0 }, 'exiting panel drops zIndex immediately without interpolating over active panel');
  }

  const { dom, cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { MainLayoutPanelStack } = await import('../src/shell/renderer/app-shell/layouts/main-layout-panel-stack.js');

  const root = createRoot(dom.window.document.getElementById('root')!);
  const noop = () => undefined;
  const renderStack = (activeTab: 'apps' | 'runtime', runtimeActive: boolean) => (
    <DesktopMotionProvider>
      <MainLayoutPanelStack
        activeTab={activeTab}
        exploreActiveSection="worlds"
        exploreSearchText=""
        runtimeActive={runtimeActive}
        runtimeEverMounted
        onExploreSectionChange={noop}
        onExploreSearchTextChange={noop}
      />
    </DesktopMotionProvider>
  );

  try {
    // 1. Mount with Apps active and keep-alive runtime already mounted in the background.
    await act(async () => {
      root.render(renderStack('apps', false));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const runtimePanel = dom.window.document.querySelector<HTMLElement>('[data-testid="panel:runtime"]');
    const appsPanel = dom.window.document.querySelector<HTMLElement>('[data-testid="panel:apps"]');
    assert.ok(runtimePanel && appsPanel, 'both keep-alive runtime and active apps panels exist');
    assert.ok(runtimePanel.classList.contains('hidden'), 'inactive keep-alive runtime stays hidden');
    assert.equal(runtimePanel.classList.contains('z-10'), false);
    assert.equal(appsPanel.classList.contains('pointer-events-none'), false, 'active Apps panel remains interactive');

    // 2. Switch Apps -> AI Capabilities: keep-alive runtime reuses the same DOM node stacked at z-10 transparently inside DesktopUnifiedStageCard.
    await act(async () => {
      root.render(renderStack('runtime', true));
    });

    const activeRuntimePanel = dom.window.document.querySelector<HTMLElement>('[data-testid="panel:runtime"]');
    assert.equal(activeRuntimePanel, runtimePanel, 'keep-alive runtime preserves its mounted DOM node for instant revisits');
    assert.ok(activeRuntimePanel.classList.contains('flex'));
    assert.ok(activeRuntimePanel.classList.contains('relative'));
    assert.ok(activeRuntimePanel.classList.contains('z-10'));
    assert.ok(activeRuntimePanel.classList.contains('bg-transparent'), 'keep-alive runtime panel stays transparent inside DesktopUnifiedStageCard');
    assert.equal(activeRuntimePanel.classList.contains('bg-[var(--nimi-surface-canvas)]'), false, 'must not paint canvas backdrop over unified stage card');
    assert.equal(activeRuntimePanel.classList.contains('hidden'), false);

    const exitingAppsPanel = dom.window.document.querySelector<HTMLElement>('[data-testid="panel:apps"]');
    assert.ok(exitingAppsPanel, 'Apps panel is in AnimatePresence exit phase immediately after tab switch');
    assert.ok(exitingAppsPanel.classList.contains('z-0'), 'exiting panel immediately drops to z-0 beneath panel:runtime');
    assert.ok(exitingAppsPanel.classList.contains('pointer-events-none'), 'exiting panel disables pointer events immediately');

    // 3. Switch back AI Capabilities -> Apps: runtime returns to hidden keep-alive state without unmounting.
    await act(async () => {
      root.render(renderStack('apps', false));
    });
    assert.equal(dom.window.document.querySelector('[data-testid="panel:runtime"]'), runtimePanel);
    assert.ok(runtimePanel.classList.contains('hidden'));
    assert.equal(runtimePanel.classList.contains('z-10'), false);
  } finally {
    await act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    cleanup();
  }
});

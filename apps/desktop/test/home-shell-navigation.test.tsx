import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React, { act } from 'react';
import type { AppTab } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { assertHomeNavigation } from '../../../packages/home-shell-ui/test/navigation-cases.js';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';

// Exercise the production frame and controller independent of each feature's startup work.
registerHooks({
  load(url, context, nextLoad) {
    if (/\.(css|png|svg|webp)$/u.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)}` };
    }
    if (/\/layouts\/main-layout-panel-stack\.tsx$/u.test(url)) {
      return { format: 'module', shortCircuit: true, source: 'export function MainLayoutPanelStack({ activeTab }) { return activeTab; }' };
    }
    if (/\/features\/home\/nimi-overview\.tsx$/u.test(url)) {
      return { format: 'module', shortCircuit: true, source: 'export function GlobalMessagesDrawer() { return null; }' };
    }
    return nextLoad(url, context);
  },
});

for (const compact of [false, true]) {
  test(`MainLayoutView retains controller history, utilities and collapse in ${compact ? 'compact' : 'wide'} Home`, async () => {
    const { dom, cleanup } = installDomGlobals({ compact });
    const { createRoot } = await import('react-dom/client');
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { AppStoreProvider, useHomeDestination } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
    const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
    const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
    const { SystemEntryProviderContext } = await import('../src/shell/renderer/features/system-entry/system-entry-context.js');
    const { RealmHumanChatDataProvider } = await import('../src/shell/renderer/features/chat/data/realm-human-chat-data-context.js');
    const { ProductUpdateProvider } = await import('../src/shell/renderer/features/home/product-update-context.js');
    const { MainLayoutView } = await import('../src/shell/renderer/app-shell/layouts/main-layout-view.js');
    const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
    await initI18n();
    const locale = compact ? 'zh' : 'en';
    await changeLocale(locale);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const store = createAppStore();
    const { navigation } = store;
    const original = { id: 'apps', appSlug: 'garden', appsSearch: 'Garden' } as const;
    navigation.reset(original);
    const noop = () => {};
    const bindings = {
      app: {
        commands: { productUpdate: { homeReady: async () => ({ phase: 'idle' }), status: async () => ({ phase: 'idle' }) } },
        projection: { windowFocused: () => true, viewportHeight: () => 600 },
        events: {
          subscribeWindowFocus: () => noop, subscribeDocumentPointerDown: () => noop,
          subscribeWindowResize: () => noop,
          subscribeWindowKeyDown: (onKey: (event: KeyboardEvent) => void) => {
            dom.window.addEventListener('keydown', onKey);
            return () => dom.window.removeEventListener('keydown', onKey);
          },
        },
      },
      sdk: {},
    };
    const context = { appActivity: { pending: { records: [] }, recent: { records: [] } } };
    function Shell() {
      return (
        <MainLayoutView
          activeTab={useHomeDestination().id} authStatus="anonymous" displayName="Reader" userAvatarUrl={null}
          onNav={id => void navigation.push({ id: id as AppTab })}
          onLogin={noop} onSwitchAccount={noop} onLogout={noop}
        />
      );
    }
    const root = createRoot(dom.window.document.getElementById('root')!);
    const doc = dom.window.document;
    const stage = () => doc.querySelector('[data-testid="desktop-unified-stage-card"]');
    const layout = compact ? 'mobile-tabs' : 'desktop-rail';
    const click = async (selector: string) => {
      const target = doc.querySelector<HTMLButtonElement>(selector);
      assert.ok(target, selector);
      await act(async () => target.click());
    };
    const select = (id: string) => click(`[data-home-destination="${id}"]`);
    try {
      await act(async () => root.render(
        <QueryClientProvider client={queryClient}>
          <AppStoreProvider store={store}>
            <DesktopRendererBindingProvider bindings={bindings as never}>
              <SystemEntryProviderContext.Provider value={context as never}>
                <RealmHumanChatDataProvider resource={{} as never}>
                  <ProductUpdateProvider><Shell /></ProductUpdateProvider>
                </RealmHumanChatDataProvider>
              </SystemEntryProviderContext.Provider>
            </DesktopRendererBindingProvider>
          </AppStoreProvider>
        </QueryClientProvider>,
      ));
      assertHomeNavigation(doc, layout, locale, 'apps');
      assert.deepEqual(navigation.getSnapshot().current.destination, original);
      const mountedStage = stage();
      assert.ok(mountedStage);
      const unguard = navigation.registerLeaveGuard(() => 'cancel');
      await select('home');
      assertHomeNavigation(doc, layout, locale, 'apps');
      unguard();
      await select('home');
      assertHomeNavigation(doc, layout, locale, 'home');
      assert.deepEqual(navigation.getSnapshot().current.destination, { id: 'home', homeSection: 'overview' });
      await act(async () => { await navigation.back(); });
      assert.deepEqual(navigation.getSnapshot().current.destination, original);
      await act(async () => { await navigation.forward(); });
      assertHomeNavigation(doc, layout, locale, 'home');
      await act(async () => { await navigation.push({ id: 'world-detail', worldId: 'mars' }); });
      assertHomeNavigation(doc, layout, locale, 'explore');
      for (const id of ['connections', 'runtime', 'cloud', 'contacts', 'apps', 'explore']) {
        await select(id);
        assert.equal(navigation.getSnapshot().current.destination.id, id);
        assert.equal(doc.querySelector('[data-home-destination][aria-current=page]')?.getAttribute('data-home-destination'), id);
      }
      await select('integrations');
      assert.deepEqual(navigation.getSnapshot().current.destination, { id: 'home', homeSection: 'integrations' });
      assertHomeNavigation(doc, layout, locale, null);
      await click('[data-testid="global-downloads-entry"]');
      assert.equal(navigation.getSnapshot().current.destination.id, 'downloads');
      assert.ok(doc.querySelector('[data-testid="messages-bell"]'));
      const trigger = '[data-testid="desktop-account-menu-trigger"]';
      await click(trigger);
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
      });
      assert.equal(doc.activeElement, doc.querySelector(trigger));
      await click(trigger);
      await click('[data-testid="desktop-account-menu-item:settings"]');
      assert.equal(navigation.getSnapshot().current.destination.id, 'settings');
      await act(async () => store.getState().setPrimaryRailVisible(false));
      assert.equal(doc.querySelector('nav[aria-label="Nimi Home"]'), null);
      assert.equal(stage()?.getAttribute('data-docked-left'), 'false');
      await act(async () => store.getState().setPrimaryRailVisible(true));
      assert.equal(stage(), mountedStage);
      assert.equal(stage()?.getAttribute('data-docked-left'), String(!compact));
      assertHomeNavigation(doc, layout, locale, null);
    } finally {
      await act(async () => root.unmount());
      queryClient.clear();
      navigation.dispose();
      cleanup();
    }
  });
}

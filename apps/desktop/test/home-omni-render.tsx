import { act } from 'react';
import type { TestContext } from 'node:test';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { HomeOmniComposerProps } from '../src/shell/renderer/features/home/home-omni-composer.js';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';

export async function renderDesktopOmni(t: TestContext, options: {
  sdk?: object;
  personal?: object;
  agents?: object;
  locale?: 'zh' | 'en';
  props?: Partial<HomeOmniComposerProps>;
} = {}) {
  const { dom, cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');
  await initI18n();
  await changeLocale(options.locale ?? 'en');
  const store = createAppStore();
  store.setState({ auth: {
    ...store.getState().auth, status: 'authenticated', authorizationRevision: 'access-1',
    user: { id: 'user', realmEnvironmentId: 'realm' },
  } });
  const bindings = { app: { commands: {} }, sdk: options.sdk ?? {} } as unknown as DesktopCanonicalRendererBindings;
  const root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); cleanup(); });
  const partnerClient = {
    personal: { inventory: async () => ({ partners: [] }), inbox: async () => null, ...options.personal },
    agents: options.agents ?? {},
  } as HomeOmniComposerProps['partnerClient'];
  const render = async (props: Partial<HomeOmniComposerProps> = {}) => act(async () => root.render(
    <AppStoreProvider store={store}>
      <DesktopRendererBindingProvider bindings={bindings}>
        <HomeOmniComposer accountKey="account" ownerUserId="user" partnerClient={partnerClient}
          work={null} cloudRouteStatus="local" onPartnerEstablished={() => {}}
          onOpenWorkReceiver={() => {}} onOpenModelSwitch={() => {}}
          onOpenHumanChatDraft={() => {}} onOpenPartnerChat={() => {}}
          {...options.props} {...props} />
      </DesktopRendererBindingProvider>
    </AppStoreProvider>,
  ));
  await render();
  const input = () => document.querySelector<HTMLTextAreaElement>('[data-testid="home-quick-start-input"]')!;
  const byId = (id: string) => document.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]')!;
  const button = (text: string) => [...document.querySelectorAll('button')].find(node => node.textContent?.includes(text))!;
  const click = async (node: HTMLElement) => act(async () => node.click());
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  const key = async (key: string) => act(async () => {
    input().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
  });
  return {
    dom, store, render, changeLocale, input, byId, button, click, type, key,
    send: () => click(byId('home-quick-start-submit')),
    leave: () => act(async () => root.render(null)),
  };
}

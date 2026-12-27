import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';

test('Home separates permissions, single connection disconnect and source pause with live confirmation', async () => {
  const { cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { HomeRemoteAccess } = await import('../src/shell/renderer/features/settings/home-remote-access.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { RemoteAccessConnectionState, RemoteSourceAccessState } = await import('@nimiplatform/sdk/runtime/wire-types');
  await initI18n(); await changeLocale('en');
  const store = createAppStore();
  store.getState().setAuthSession({ id: 'account', realmEnvironmentId: 'realm' });
  await store.navigation.push({ id: 'connections', connectionAppId: 'example.app' });
  let state: GetRemoteAccessStateResponse = { enabled: true, bindingId: 'binding', connectionState: RemoteAccessConnectionState.LISTENING, reasonCode: '',
    sources: [{ clientId: 'source', appId: 'example.app', displayName: 'Example App', origin: 'https://example.app', sourceRevision: '1', state: RemoteSourceAccessState.ALLOWED,
      officialManager: false, appAccess: ['runtime.consume'], capabilityContractRefs: ['text.generate'], pendingRequestId: '' },
      { clientId: 'pending', appId: 'example.app', displayName: 'Pending App', origin: 'https://pending.example', sourceRevision: '2', state: RemoteSourceAccessState.CHANGED,
        officialManager: false, appAccess: ['runtime.consume', 'agent.local', 'agent.personal'], capabilityContractRefs: [], pendingRequestId: 'request' },
      { clientId: 'paused', appId: 'example.app', displayName: 'Official Manager', origin: 'https://paused.example', sourceRevision: '1', state: RemoteSourceAccessState.PAUSED,
        officialManager: true, appAccess: [], capabilityContractRefs: [], pendingRequestId: '' }],
    connectedPeers: 2, connections: [
      { connectionId: 'first', clientId: 'source', connectedAt: { seconds: '1700000000', nanos: 0 } },
      { connectionId: 'second', clientId: 'source', connectedAt: { seconds: '1700000001', nanos: 0 } },
    ] };
  const ended: unknown[] = [];
  const changes: unknown[] = [];
  let failRead = false;
  const remoteAccess = {
    async getRemoteAccessState() { if (failRead) throw new Error('Read failed'); return state; },
    async disconnectRemoteConnection(request: { connectionId: string; expectedBindingId: string }) {
      ended.push(request);
      state = { ...state, connectedPeers: 1, connections: state.connections.filter(row => row.connectionId !== request.connectionId) };
      return { state };
    },
    async setRemoteSourcePaused(request: { clientId: string; paused: boolean; expectedBindingId: string }) {
      changes.push(request);
      state = { ...state, connectedPeers: 0, connections: [], sources: state.sources.map(source =>
        source.clientId !== request.clientId ? source : {
          ...source, state: request.paused ? RemoteSourceAccessState.PAUSED : RemoteSourceAccessState.ALLOWED,
        }) };
      return { state };
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(document.getElementById('root')!);
  const settle = async (predicate: () => boolean) => {
    // Allow the dialog's exit animation to release the portal before the next interaction.
    const deadline = Date.now() + 1500;
    while (!predicate() && Date.now() < deadline) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.ok(predicate());
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><AppStoreProvider store={store}>
      <DesktopMotionProvider><DesktopRendererBindingProvider bindings={{ sdk: { accountProduct: () => ({ remoteAccess }) } } as never}>
        <HomeRemoteAccess account="account" realm="realm" primaryBindingId="binding" thisRuntime primaryStatus="success" validAfter="" />
      </DesktopRendererBindingProvider></DesktopMotionProvider>
    </AppStoreProvider></QueryClientProvider>));
    await settle(() => document.querySelectorAll('[data-testid="remote-connection"]').length === 2);
    const clickButton = async (scope: string, name: string) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>(`${scope} button`)].find(item => item.textContent === name);
      assert.ok(button && !button.disabled, name);
      await act(async () => button.click());
    };
    const source = '[data-testid="remote-source:source"]';
    const dialog = '[role="dialog"]';
    const accessHelp = [...document.querySelectorAll('button')].find(button => button.textContent === 'About access')!;
    const helpText = document.getElementById(accessHelp.getAttribute('aria-controls')!)!;
    assert.equal(helpText.hidden, true);
    await act(async () => accessHelp.click());
    assert.equal(helpText.hidden, false);
    assert.match(helpText.textContent!, /primary PC, and source version/);
    await act(async () => accessHelp.click());
    assert.equal(helpText.hidden, true);
    const clickFilter = async (name: string) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('[aria-pressed]')].find(element => element.textContent?.startsWith(name));
      assert.ok(button);
      await act(async () => button.click());
    };
    await clickFilter('Pending');
    assert.equal(document.querySelectorAll('article').length, 1);
    assert.ok(document.querySelector('[data-testid="remote-source:pending"]')?.textContent?.includes('Cloud calls use this PC'));
    assert.match(document.querySelector('[data-testid="remote-source:pending"]')!.textContent!, /personal partners and work across devices/);
    assert.ok(document.body.textContent?.includes('AI use and this application'));
    assert.ok(document.body.textContent?.includes('Allow this source'));
    assert.ok(document.querySelector('article')?.textContent?.includes('Approval applies to this account'));
    await clickFilter('Paused');
    assert.equal(document.querySelectorAll('article').length, 1);
    await act(async () => (document.querySelector('article button[aria-expanded]') as HTMLButtonElement).click());
    assert.ok(document.querySelector('article')?.textContent?.includes('Resume access'));
    assert.match(document.querySelector('article')!.textContent!, /verifying your ownership on each connection/);
    assert.doesNotMatch(document.querySelector('article')!.textContent!, /Approval applies|until you resume access/);
    assert.equal(document.querySelector('article details'), null);
    await clickFilter('Connected');
    assert.equal(document.querySelectorAll('article').length, 1);
    await act(async () => (document.querySelector('article button[aria-expanded]') as HTMLButtonElement).click());
    const permissions = document.querySelector('article')!;
    assert.match(permissions.textContent!, /Cloud calls use this PC/);
    assert.doesNotMatch(permissions.textContent!, /Approval applies|until you resume access/);
    const details = permissions.querySelector('details')!;
    assert.equal(details.open, false);
    await act(async () => details.querySelector('summary')!.click());
    assert.equal(details.open, true);
    assert.match(details.textContent!, /text.generate/);
    await clickButton(source, 'Pause access');
    await settle(() => Boolean(document.querySelector(dialog)));
    assert.match(document.querySelector(dialog)!.textContent!, /Pause access for Example App/);
    assert.match(document.querySelector(dialog)!.textContent!, /\(2\).*live requests/);
    await clickButton(dialog, 'Cancel');
    await settle(() => !document.querySelector(dialog));
    assert.deepEqual(changes, []);
    await act(async () => (document.querySelector('[data-connection-id="second"] button') as HTMLButtonElement).click());
    await settle(() => document.querySelectorAll('[data-testid="remote-connection"]').length === 1);
    assert.deepEqual(ended, [{ connectionId: 'second', expectedBindingId: 'binding' }]);
    assert.ok(document.querySelector('[data-connection-id="first"]'));
    assert.equal(state.sources[0]?.state, RemoteSourceAccessState.ALLOWED);
    failRead = true;
    await act(async () => { await client.invalidateQueries({ queryKey: ['home-remote-access'] }); });
    await settle(() => Boolean((document.querySelector('[data-connection-id="first"] button') as HTMLButtonElement)?.disabled));
    assert.ok(document.body.textContent?.includes('Could not read or change remote access'));
    const pause = [...document.querySelectorAll<HTMLButtonElement>('article button')].find(button => button.textContent === 'Pause access');
    assert.equal(pause?.disabled, true);
    const disable = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Disable remote access"]');
    assert.equal(disable?.disabled, true);
    assert.ok(document.body.textContent?.includes('Showing the last records we could load'));
    assert.equal(document.body.textContent?.includes('No sources have requested access yet.'), false);
    failRead = false;
    await act(async () => { await client.invalidateQueries({ queryKey: ['home-remote-access'] }); });
    await settle(() => !pause?.disabled);
    assert.deepEqual(changes, []);
    await clickButton(source, 'Pause access');
    await settle(() => Boolean(document.querySelector(dialog)));
    assert.match(document.querySelector(dialog)!.textContent!, /\(1\)/);
    await clickButton(dialog, 'Pause access');
    await settle(() => !document.querySelector(dialog) && !document.querySelector(source));
    const pauseRequest = { clientId: 'source', paused: true, expectedBindingId: 'binding' };
    assert.deepEqual(changes, [pauseRequest]);
    await clickFilter('All');
    await clickButton(source, 'Resume access');
    await settle(() => Boolean(document.body.textContent?.includes('Access resumed for Example App')));
    assert.deepEqual(changes, [pauseRequest, { ...pauseRequest, paused: false }]);
    // A connection established after the last poll must not be silently interrupted.
    state = { ...state, connectedPeers: 1, connections: [
      { connectionId: 'new', clientId: 'source', connectedAt: { seconds: '1700000010', nanos: 0 } },
    ] };
    await clickButton(source, 'Pause access');
    await settle(() => Boolean(document.querySelector(dialog)));
    await clickButton(dialog, 'Cancel');
    await settle(() => !document.querySelector(dialog));
    state = { ...state, connectedPeers: 0, connections: [] };
    await act(async () => { await client.invalidateQueries({ queryKey: ['home-remote-access'] }); });
    await settle(() => !document.querySelector('[data-connection-id="new"]'));
    assert.equal(changes.length, 2);
    failRead = true;
    await clickButton(source, 'Pause access');
    await settle(() => Boolean(document.body.textContent?.includes('Showing the last records we could load')));
    assert.equal(changes.length, 2);
    failRead = false;
    await act(async () => { await client.invalidateQueries({ queryKey: ['home-remote-access'] }); });
    await settle(() => !document.body.textContent?.includes('Showing the last records we could load'));
    await clickButton(source, 'Pause access');
    await settle(() => Boolean(document.body.textContent?.includes('Access paused for Example App')));
    assert.equal(document.querySelector(dialog), null);
    assert.deepEqual(changes[2], pauseRequest);
    assert.ok(document.querySelector(source)?.textContent?.includes('Resume access'));
    await act(async () => { await store.navigation.push({ id: 'connections', connectionSourceId: 'pending' }); });
    await settle(() => Boolean(document.querySelector('[data-testid="remote-source:pending"]')));
    assert.equal(document.querySelectorAll('article').length, 1);
  } finally {
    await client.cancelQueries();
    await act(async () => root.unmount());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    client.clear(); store.navigation.dispose(); cleanup();
  }
});

test('Home exposes the appropriate access controls before and after this PC becomes primary', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, React, IS_REACT_ACT_ENVIRONMENT: true };
  const before = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { HomePrimaryRuntime } = await import('../src/shell/renderer/features/settings/home-primary-runtime.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { RemoteAccessConnectionState } = await import('@nimiplatform/sdk/runtime/wire-types');
  await initI18n(); await changeLocale('en');
  const store = createAppStore();
  store.getState().setAuthSession({ id: 'account', realmEnvironmentId: 'realm' });
  await store.navigation.push({ id: 'connections' });
  let binding = { bindingId: 'other-binding', displayName: 'Office Workstation', thisRuntime: false, validAfter: '' };
  let bindingReadFailed = false;
  const prepareActions: string[] = [];
  const primaryRuntime = {
    async getPrimaryRuntimeState() {
      if (bindingReadFailed) throw new Error('Binding unavailable');
      return binding;
    },
    async preparePrimaryRuntime(request: { action: string }) {
      prepareActions.push(request.action);
      throw Object.assign(new Error('Binding changed'), { reasonCode: 'REALM_CONFLICT' });
    },
  };
  const remoteAccess = {
    async getRemoteAccessState() {
      return {
        enabled: false,
        bindingId: '',
        connectionState: RemoteAccessConnectionState.DISABLED,
        reasonCode: '',
        sources: [],
        connectedPeers: 0,
        connections: [],
      };
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(document.getElementById('root')!);
  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 40 && !predicate(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.ok(predicate());
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><AppStoreProvider store={store}>
      <DesktopMotionProvider><DesktopRendererBindingProvider bindings={{ sdk: { accountProduct: () => ({ primaryRuntime, remoteAccess }) } } as never}>
        <HomePrimaryRuntime />
      </DesktopRendererBindingProvider></DesktopMotionProvider>
    </AppStoreProvider></QueryClientProvider>));
    await settle(() => Boolean(document.body.textContent?.includes('Current primary PC: Office Workstation')));
    assert.equal(document.getElementById('primary-runtime-name'), null);
    assert.equal(document.querySelectorAll('[aria-pressed]').length, 0);
    const switchBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'Use this PC instead');
    assert.ok(switchBtn);
    await act(async () => switchBtn.click());
    assert.ok(document.getElementById('primary-runtime-name'));
    assert.ok(document.body.textContent?.includes('Reinitialization ends the previous binding'));
    assert.ok([...document.querySelectorAll<HTMLButtonElement>('button')].some(btn => btn.textContent === 'Reinitialize on this PC'));

    const refreshBinding = () => client.invalidateQueries({ queryKey: ['primary-runtime-binding'] });
    const access = document.querySelector('section[aria-label="Application access"]')!;
    binding = { bindingId: '', displayName: '', thisRuntime: false, validAfter: '' };
    await act(refreshBinding);
    const findBind = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'Bind this PC');
    await settle(() => Boolean(findBind()));
    // The website confirmed while Home still showed the unbound snapshot.
    binding = { bindingId: 'new-binding', displayName: 'My PC', thisRuntime: true, validAfter: '' };
    await act(async () => findBind()!.click());
    await settle(() => Boolean(access.textContent?.includes('Enable remote access to manage external applications')));
    assert.deepEqual(prepareActions, ['bind']);
    assert.equal(document.getElementById('primary-runtime-name'), null);
    const enable = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Enable remote access"]');
    assert.equal(enable?.disabled, false);

    bindingReadFailed = true;
    await act(refreshBinding);
    await settle(() => Boolean(access.textContent?.includes('Could not read or change remote access')));
    assert.equal(document.querySelector<HTMLButtonElement>('button[role="switch"]')?.disabled, true);
    assert.equal(access.textContent?.includes('No sources have requested access yet.'), false);
  } finally {
    await client.cancelQueries();
    await act(async () => root.unmount());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    client.clear(); store.navigation.dispose(); dom.window.close();
    for (const [key, descriptor] of before) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});

test('ConnectionsPanel offers one-click local preview, web manager details and status refresh', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver ?? ResizeObserverStub,
    getComputedStyle: dom.window.getComputedStyle,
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
  const before = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { ConnectionsPanel } = await import('../src/shell/renderer/features/settings/connections-panel.js');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { RemoteAccessConnectionState } = await import('@nimiplatform/sdk/runtime/wire-types');
  await initI18n(); await changeLocale('en');
  const store = createAppStore();
  store.getState().setAuthSession({ id: 'account', realmEnvironmentId: 'realm' });
  await store.navigation.push({ id: 'connections' });
  const openedTargets: string[] = [];
  const previewUrl = 'http://127.0.0.1:4173/account/runtime';
  let entry: { url: string; localOnly: boolean } | null = { url: previewUrl, localOnly: true };
  let copiedUrl = '';
  let clipboardAvailable = false;
  let remoteBinding = 'b1';
  let primaryReads = 0;
  let remoteReads = 0;
  const primaryRuntime = {
    async getPrimaryRuntimeState() {
      primaryReads += 1;
      return { bindingId: 'b1', displayName: 'Studio PC', thisRuntime: true, validAfter: '' };
    },
    async preparePrimaryRuntime() { throw new Error('not invoked'); },
  };
  const remoteAccess = {
    async getRemoteAccessState() {
      remoteReads += 1;
      return {
        enabled: true,
        bindingId: remoteBinding,
        connectionState: RemoteAccessConnectionState.LISTENING,
        reasonCode: '',
        sources: [],
        connectedPeers: 0,
        connections: [],
      };
    },
  };
  const bindings = {
    sdk: { accountProduct: () => ({ primaryRuntime, remoteAccess }) },
    app: {
      projection: {
        runtimeManagerEntry: () => entry,
      },
      commands: {
        openAccountManagement: async (section: string) => { openedTargets.push(section); },
        writeClipboardText: async (text: string) => {
          if (!clipboardAvailable) throw new Error('Clipboard unavailable');
          copiedUrl = text;
        },
      },
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(document.getElementById('root')!);
  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 40 && !predicate(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.ok(predicate());
  };
  const renderPanel = () => act(async () => root.render(
    <QueryClientProvider client={client}><AppStoreProvider store={store}>
      <DesktopMotionProvider><DesktopRendererBindingProvider bindings={bindings as never}>
        <ConnectionsPanel key={entry?.url} />
      </DesktopRendererBindingProvider></DesktopMotionProvider>
    </AppStoreProvider></QueryClientProvider>,
  ));
  const openDetails = async () => {
    const trigger = document.querySelector<HTMLButtonElement>('header button[aria-haspopup="dialog"]');
    assert.ok(trigger);
    await act(async () => trigger.click());
    const dialogs = document.querySelectorAll('[role="dialog"]');
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0]?.getAttribute('aria-label'), 'Web manager');
    return dialogs[0]!;
  };
  try {
    await renderPanel();
    await settle(() => Boolean(document.body.textContent?.includes('Studio PC')));
    const preview = [...document.querySelectorAll<HTMLButtonElement>('header button')].find(
      button => button.textContent === 'Preview web manager on this PC',
    );
    assert.ok(preview);
    await act(async () => preview.click());
    assert.deepEqual(openedTargets, ['runtime']);
    const dialog = await openDetails();
    assert.ok(dialog.textContent?.includes(previewUrl));
    assert.ok(dialog.textContent?.includes('This development preview only works in a browser on this PC.'));
    const copy = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Copy');
    assert.ok(copy);
    await act(async () => copy.click());
    assert.equal(copy.textContent, 'Copy');
    assert.match(dialog.querySelector('[role="alert"]')?.textContent ?? '', /copy.*manually/i);
    clipboardAvailable = true;
    await act(async () => copy.click());
    assert.equal(copiedUrl, previewUrl);
    assert.equal(copy.textContent, 'Copied');
    assert.equal(dialog.querySelector('[role="alert"]'), null);
    const openBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Open local preview'));
    assert.ok(openBtn);
    await act(async () => openBtn.click());
    assert.deepEqual(openedTargets, ['runtime', 'runtime']);
    const readsBefore = primaryReads;
    const remoteBefore = remoteReads;
    const refreshBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Refresh status"]');
    assert.ok(refreshBtn);
    await act(async () => refreshBtn.click());
    await settle(() => primaryReads > readsBefore && remoteReads > remoteBefore);

    entry = { url: 'https://example.test/account/runtime', localOnly: false };
    await renderPanel();
    const remote = await openDetails();
    assert.ok(remote.textContent?.includes('Remote web entry'));
    assert.ok(remote.textContent?.includes(entry.url));
    assert.ok(!remote.textContent?.includes('local preview'));
    await settle(() => Boolean(remote.textContent?.includes('Sign in with the same Nimi account')));
    remoteBinding = 'another-device';
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Refresh status"]')!.click());
    await settle(() => Boolean(remote.textContent?.includes('Direct access status is not confirmed')));
    assert.ok(!remote.textContent?.includes('Enable direct remote access'));

    entry = null;
    await renderPanel();
    const unavailable = await openDetails();
    assert.match(unavailable.textContent ?? '', /No HTTPS web management entry/);
    assert.equal(unavailable.querySelectorAll('button').length, 1);
    assert.ok(unavailable.querySelector('button[aria-label="Close"]'));
    assert.deepEqual(openedTargets, ['runtime', 'runtime']);
  } finally {
    await client.cancelQueries();
    await act(async () => root.unmount());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    client.clear(); store.navigation.dispose(); dom.window.close();
    for (const [key, descriptor] of before) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AppPackageSourceClass,
  ReasonCode,
  RemoteAccessConnectionState,
  RemoteAppWakeOutcome,
  RemoteSourceAccessState,
  type GetRemoteAccessStateResponse,
  type ReportRemoteAppWakeResultRequest,
  type SetInstalledAppRemoteWakePolicyRequest,
  type SubscribeRemoteAppWakeRequestsResponse,
} from '@nimiplatform/sdk/runtime/wire-types';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection.js';

function installDom(): () => void {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const before = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  return () => {
    dom.window.close();
    for (const [key, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

function installedEntry(selector: Uint8Array, appId = 'acme.tunnel-app'): DesktopAppsEntry {
  return {
    identity: {
      entryKey: `verified:${appId}`,
      appId,
      sourceClass: 'verified',
      displayName: 'Tunnel App',
      updatedAtUnixMs: 1_722_000_000_000,
    },
    catalogTarget: null,
    localDevelopment: null,
    committedRelease: {
      appId,
      sourceClass: AppPackageSourceClass.VERIFIED,
      displayName: 'Tunnel App',
      version: '1.0.0',
      releaseRef: 'release-1',
      launchSelector: selector,
      appAccess: ['runtime.consume', 'remote.tunnel'],
      programFilesMissing: false,
      committedAt: { seconds: '1722000000', nanos: 0 },
    },
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: 'Installed app supporting remote tunnel',
  };
}

test('AppsDetailView exposes per-installation Allow remote wake toggle (default OFF) and calls setInstalledAppRemoteWakePolicy', async () => {
  const cleanupDom = installDom();
  const { createRoot } = await import('react-dom/client');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { AppsDetailView } = await import('../src/shell/renderer/features/apps/apps-detail-view.js');
  const { changeLocale, initI18n } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  await changeLocale('en');

  const selectorA = new TextEncoder().encode('install-selector-a');
  const selectorB = new TextEncoder().encode('install-selector-b');
  const mutations: SetInstalledAppRemoteWakePolicyRequest[] = [];
  let state: GetRemoteAccessStateResponse = {
    enabled: true,
    bindingId: 'binding-primary-1',
    connectionState: RemoteAccessConnectionState.LISTENING,
    reasonCode: '',
    sources: [],
    connectedPeers: 0,
    connections: [],
    wakePolicies: [],
  };

  const remoteAccess = {
    async getRemoteAccessState() {
      return state;
    },
    async setInstalledAppRemoteWakePolicy(request: SetInstalledAppRemoteWakePolicyRequest) {
      mutations.push(request);
      const remaining = state.wakePolicies.filter(
        (item) => Buffer.from(item.launchSelector).toString('hex') !== Buffer.from(request.launchSelector).toString('hex'),
      );
      state = {
        ...state,
        wakePolicies: [
          ...remaining,
          {
            launchSelector: request.launchSelector.slice(),
            appId: 'acme.tunnel-app',
            allowRemoteWake: request.allowRemoteWake,
          },
        ],
      };
      return { state };
    },
  };

  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  store.getState().setAuthSession({ id: 'account-1', realmEnvironmentId: 'realm-1' });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(document.getElementById('root')!);

  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 40 && !predicate(); i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    assert.ok(predicate());
  };

  const renderFor = (selector: Uint8Array) => (
    <QueryClientProvider client={queryClient}>
      <AppStoreProvider store={store}>
        <TooltipProvider>
          <DesktopRendererBindingProvider bindings={{ sdk: { accountProduct: () => ({ remoteAccess }) } } as never}>
            <AppsDetailView
              entry={installedEntry(selector)}
              sourceEntries={[]}
              requestedSection="access"
              navigationEntryKey="entry-access"
              onBack={() => {}}
              onOpenEntry={() => {}}
              onAction={() => {}}
              activeAction={null}
              actionsDisabled={false}
              actionError={null}
              onAIConfigChanged={() => {}}
            />
          </DesktopRendererBindingProvider>
        </TooltipProvider>
      </AppStoreProvider>
    </QueryClientProvider>
  );

  try {
    await act(async () => root.render(renderFor(selectorA)));
    const wakeSwitch = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="apps-remote-wake-section"] button[role="switch"]');

    await settle(() => Boolean(wakeSwitch()) && !wakeSwitch()!.disabled);
    assert.equal(wakeSwitch()!.getAttribute('aria-checked'), 'false', 'remote wake must default OFF');
    assert.equal(wakeSwitch()!.getAttribute('aria-label'), 'Allow remote wake');
    assert.ok(document.querySelector('[data-app-access="remote.tunnel"]')?.textContent?.includes('Remote app tunnel'));

    // Toggle ON for installation A
    await act(async () => wakeSwitch()!.click());
    await settle(() => wakeSwitch()!.getAttribute('aria-checked') === 'true');
    assert.equal(mutations.length, 1);
    assert.deepEqual(mutations[0]?.launchSelector, selectorA);
    assert.equal(mutations[0]?.allowRemoteWake, true);
    assert.equal(mutations[0]?.expectedBindingId, 'binding-primary-1');

    // Sibling installation B with a different launchSelector remains OFF (per-installation policy).
    await act(async () => root.render(renderFor(selectorB)));
    await settle(() => wakeSwitch()?.getAttribute('aria-checked') === 'false');

    // Switch back to installation A and toggle OFF again.
    await act(async () => root.render(renderFor(selectorA)));
    await settle(() => wakeSwitch()?.getAttribute('aria-checked') === 'true');
    await act(async () => wakeSwitch()!.click());
    await settle(() => wakeSwitch()?.getAttribute('aria-checked') === 'false');
    assert.equal(mutations.length, 2);
    assert.deepEqual(mutations[1]?.launchSelector, selectorA);
    assert.equal(mutations[1]?.allowRemoteWake, false);

    // Verify ZH copy renders cleanly without raw keys.
    await act(async () => {
      await changeLocale('zh');
    });
    await settle(() => wakeSwitch()?.getAttribute('aria-label') === '允许远程唤醒');
    assert.equal(document.body.textContent?.includes('Apps.remoteWake.'), false);
  } finally {
    await queryClient.cancelQueries();
    await act(async () => root.unmount());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    queryClient.clear();
    store.navigation.dispose();
    cleanupDom();
  }
});

test('HomeRemoteAccess exposes Allow remote wake toggle (default OFF) only for sources bound to a local installation', async () => {
  const cleanupDom = installDom();
  const { createRoot } = await import('react-dom/client');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { HomeRemoteAccess } = await import('../src/shell/renderer/features/settings/home-remote-access.js');
  const { changeLocale, initI18n } = await import('../src/shell/renderer/i18n/index.js');
  await initI18n();
  await changeLocale('en');

  const boundSelector = new TextEncoder().encode('bound-install-handle-1');
  const devBoundSelector = new TextEncoder().encode('dev-local-handle-1');
  const mutations: SetInstalledAppRemoteWakePolicyRequest[] = [];
  let state: GetRemoteAccessStateResponse = {
    enabled: true,
    bindingId: 'binding-1',
    connectionState: RemoteAccessConnectionState.LISTENING,
    reasonCode: '',
    sources: [
      {
        clientId: 'tunnel-source',
        appId: 'acme.tunnel-app',
        displayName: 'AnythingLLM Remote',
        origin: 'https://anythingllm.nimi.app',
        sourceRevision: '1',
        officialManager: false,
        appAccess: ['runtime.consume', 'remote.tunnel'],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.ALLOWED,
        pendingRequestId: '',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: boundSelector,
      },
      {
        clientId: 'dev-tunnel-source',
        appId: 'acme.dev-tunnel-app',
        displayName: 'Dev Tunnel App',
        origin: 'http://127.0.0.1:4173',
        sourceRevision: '1',
        officialManager: false,
        appAccess: ['runtime.consume', 'remote.tunnel'],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.ALLOWED,
        pendingRequestId: '',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: devBoundSelector,
      },
      {
        clientId: 'tier1-source',
        appId: 'acme.basic-web',
        displayName: 'Basic Web App',
        origin: 'https://basic.nimi.app',
        sourceRevision: '1',
        officialManager: false,
        appAccess: ['runtime.consume'],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.ALLOWED,
        pendingRequestId: '',
        autoApproved: true,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
    ],
    connectedPeers: 0,
    connections: [],
    wakePolicies: [],
  };

  const remoteAccess = {
    async getRemoteAccessState() {
      return state;
    },
    async setInstalledAppRemoteWakePolicy(request: SetInstalledAppRemoteWakePolicyRequest) {
      mutations.push(request);
      state = {
        ...state,
        sources: state.sources.map((source) =>
          source.clientId === 'tunnel-source'
            ? { ...source, remoteWakeAllowed: request.allowRemoteWake }
            : source,
        ),
        wakePolicies: [
          {
            launchSelector: request.launchSelector.slice(),
            appId: 'acme.tunnel-app',
            allowRemoteWake: request.allowRemoteWake,
          },
        ],
      };
      return { state };
    },
  };

  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  store.getState().setAuthSession({ id: 'account-1', realmEnvironmentId: 'realm-1' });
  await store.navigation.push({ id: 'connections' });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const root = createRoot(document.getElementById('root')!);

  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 40 && !predicate(); i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    assert.ok(predicate());
  };

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <AppStoreProvider store={store}>
            <DesktopMotionProvider>
              <DesktopRendererBindingProvider
                bindings={{
                  sdk: {
                    accountProduct: () => ({ remoteAccess }),
                    machineProduct: () => ({
                      apps: {
                        listCommittedAppReleases: async () => ({
                          reasonCode: ReasonCode.ACTION_EXECUTED,
                          releases: [
                            {
                              appId: 'acme.tunnel-app',
                              displayName: 'AnythingLLM Remote',
                              version: '1.0.0',
                              releaseRef: 'rel-1',
                              sourceClass: AppPackageSourceClass.USER_IMPORTED,
                              launchSelector: boundSelector,
                              programFilesMissing: false,
                            },
                          ],
                        }),
                      },
                    }),
                  },
                } as never}
              >
                <HomeRemoteAccess
                  account="account-1"
                  realm="realm-1"
                  primaryBindingId="binding-1"
                  thisRuntime
                  primaryStatus="success"
                  validAfter=""
                />
              </DesktopRendererBindingProvider>
            </DesktopMotionProvider>
          </AppStoreProvider>
        </QueryClientProvider>,
      ),
    );

    const boundWakeSwitch = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="remote-source-wake:tunnel-source"] button[role="switch"]');
    await settle(() => Boolean(boundWakeSwitch()));

    // Bound installed source has toggle defaulting to OFF; dev-mode and unbound sources have no remote-wake control.
    assert.equal(boundWakeSwitch()!.getAttribute('aria-checked'), 'false');
    assert.equal(document.querySelector('[data-testid="remote-source-wake:dev-tunnel-source"]'), null);
    assert.equal(document.querySelector('[data-testid="remote-source-wake:tier1-source"]'), null);

    await act(async () => boundWakeSwitch()!.click());
    await settle(() => boundWakeSwitch()!.getAttribute('aria-checked') === 'true');
    assert.equal(mutations.length, 1);
    assert.deepEqual(mutations[0]?.launchSelector, boundSelector);
    assert.equal(mutations[0]?.allowRemoteWake, true);
    assert.equal(mutations[0]?.expectedBindingId, 'binding-1');
  } finally {
    await queryClient.cancelQueries();
    await act(async () => root.unmount());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    queryClient.clear();
    store.navigation.dispose();
    cleanupDom();
  }
});

test('HomeRemoteWakeObserver subscribes when signed in, dispatches installed app launch IPC, and aborts on sign-out', async () => {
  const cleanupDom = installDom();
  const { createRoot } = await import('react-dom/client');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { HomeRemoteWakeObserver } = await import('../src/shell/renderer/features/settings/home-remote-wake-observer.js');

  const selector = new TextEncoder().encode('observer-install-handle');
  const ipcCalls: Array<{ command: string; payload: unknown }> = [];
  const reported: ReportRemoteAppWakeResultRequest[] = [];
  let streamAborted = false;
  let subscribeCalls = 0;

  const previousHook = Object.getOwnPropertyDescriptor(globalThis, '__NIMI_ELECTRON_TEST__');
  Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', {
    configurable: true,
    value: {
      invoke: async (command: string, payload?: unknown) => {
        ipcCalls.push({ command, payload });
        if (command === 'installed_app_runs_list') return [];
        if (command === 'installed_app_launch') {
          return {
            launchSelector: [...selector],
            state: 'running',
            accessAvailable: true,
            accessReasonCode: 'ready',
            message: '',
          };
        }
        throw new Error(`unexpected command: ${command}`);
      },
    },
  });

  const remoteAccess = {
    subscribeRemoteAppWakeRequests(_request: Record<string, never>, options?: { signal?: AbortSignal }) {
      subscribeCalls += 1;
      const signal = options?.signal;
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<SubscribeRemoteAppWakeRequestsResponse> {
          yield {
            wakeId: 'wake_observer_1',
            launchSelector: selector,
            deadlineUnixMs: String(Date.now() + 30_000),
          };
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              streamAborted = true;
              resolve();
              return;
            }
            signal?.addEventListener(
              'abort',
              () => {
                streamAborted = true;
                resolve();
              },
              { once: true },
            );
          });
        },
      };
    },
    async reportRemoteAppWakeResult(request: ReportRemoteAppWakeResultRequest) {
      reported.push(request);
      return { accepted: true };
    },
  };

  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  store.getState().setAuthSession({ id: 'account-1', realmEnvironmentId: 'realm-1' });
  const root = createRoot(document.getElementById('root')!);

  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 40 && !predicate(); i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    assert.ok(predicate());
  };

  try {
    await act(async () =>
      root.render(
        <AppStoreProvider store={store}>
          <DesktopRendererBindingProvider bindings={{ sdk: { accountProduct: () => ({ remoteAccess }) } } as never}>
            <HomeRemoteWakeObserver />
          </DesktopRendererBindingProvider>
        </AppStoreProvider>,
      ),
    );

    await settle(() => reported.length === 1);
    assert.equal(subscribeCalls, 1);
    assert.deepEqual(
      ipcCalls.map((call) => call.command),
      ['installed_app_runs_list', 'installed_app_launch'],
    );
    assert.deepEqual(reported[0], {
      wakeId: 'wake_observer_1',
      outcome: RemoteAppWakeOutcome.LAUNCHED,
      errorMessage: '',
    });

    // Sign out cancels the remote wake stream cleanly.
    await act(async () => {
      store.getState().clearAuthSession();
    });
    await settle(() => streamAborted);
    assert.equal(subscribeCalls, 1);
  } finally {
    await act(async () => root.unmount());
    store.navigation.dispose();
    if (previousHook) Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', previousHook);
    else Reflect.deleteProperty(globalThis, '__NIMI_ELECTRON_TEST__');
    cleanupDom();
  }
});

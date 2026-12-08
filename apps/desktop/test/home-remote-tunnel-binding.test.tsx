import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AppPackageSourceClass,
  ReasonCode,
  RemoteAccessConnectionState,
  RemoteSourceAccessState,
  type CommittedAppRelease,
  type GetRemoteAccessStateResponse,
} from '@nimiplatform/sdk/runtime/wire-types';
import {
  confirmRemoteSourceWithBinding,
  extractInstalledWakeCapableSelectors,
  extractTunnelInstallationCandidates,
  requiresTunnelInstallationBinding,
  resolveTunnelBindingSelection,
} from '../src/shell/renderer/features/settings/home-remote-tunnel-binding.js';

function makeRelease(overrides: Partial<CommittedAppRelease> & {
  readonly appId: string;
  readonly selector: string;
}): CommittedAppRelease {
  const { selector, ...rest } = overrides;
  return {
    sourceClass: AppPackageSourceClass.VERIFIED,
    version: '1.0.0',
    releaseRef: 'release-1',
    launchSelector: new TextEncoder().encode(selector),
    displayName: 'Tunnel App',
    appAccess: ['runtime.consume', 'remote.tunnel'],
    programFilesMissing: false,
    ...rest,
  };
}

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
    HTMLInputElement: dom.window.HTMLInputElement,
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

test('tunnel binding selector logic handles 0 installs, 1 install auto-select, multi-install explicit choice, and non-tunnel omission', async () => {
  assert.equal(requiresTunnelInstallationBinding({ officialManager: false, appAccess: ['runtime.consume', 'remote.tunnel'] }), true);
  assert.equal(requiresTunnelInstallationBinding({ officialManager: false, appAccess: ['runtime.consume'] }), false);
  assert.equal(requiresTunnelInstallationBinding({ officialManager: true, appAccess: ['remote.tunnel'] }), false);

  const releases: CommittedAppRelease[] = [
    makeRelease({ appId: 'other.app', selector: 'handle-other', displayName: 'Other App' }),
    makeRelease({
      appId: 'acme.tunnel',
      selector: 'handle-imported',
      sourceClass: AppPackageSourceClass.USER_IMPORTED,
      displayName: 'Tunnel App',
      version: '1.1.0-local',
      releaseRef: 'local-1',
    }),
    makeRelease({
      appId: 'acme.tunnel',
      selector: 'handle-verified',
      sourceClass: AppPackageSourceClass.VERIFIED,
      displayName: 'Tunnel App',
      version: '1.0.0',
      releaseRef: 'catalog-1',
    }),
    makeRelease({
      appId: 'acme.tunnel',
      selector: 'handle-missing-files',
      programFilesMissing: true,
    }),
    makeRelease({
      appId: 'acme.tunnel',
      selector: '',
    }),
  ];

  const candidates = extractTunnelInstallationCandidates('acme.tunnel', releases);
  assert.deepEqual(
    candidates.map((c) => c.launchSelector),
    ['handle-verified', 'handle-imported'],
    'should filter to active matching appId installs and order verified before user-imported',
  );

  // 0 installs blocked
  const zero = resolveTunnelBindingSelection({
    requiresTunnel: true,
    loading: false,
    error: false,
    candidates: [],
  });
  assert.equal(zero.status, 'no-installations');
  assert.equal(zero.canApprove, false);
  assert.equal(zero.selectedLaunchSelector, undefined);

  // 1 install auto-selected
  const one = resolveTunnelBindingSelection({
    requiresTunnel: true,
    loading: false,
    error: false,
    candidates: [candidates[0]!],
  });
  assert.equal(one.status, 'single-auto-selected');
  assert.equal(one.canApprove, true);
  assert.equal(one.selectedLaunchSelector, 'handle-verified');

  // Multiple installs require explicit choice
  const multiUnselected = resolveTunnelBindingSelection({
    requiresTunnel: true,
    loading: false,
    error: false,
    candidates,
  });
  assert.equal(multiUnselected.status, 'choice-required');
  assert.equal(multiUnselected.canApprove, false);
  assert.equal(multiUnselected.selectedLaunchSelector, undefined);

  const multiStale = resolveTunnelBindingSelection({
    requiresTunnel: true,
    loading: false,
    error: false,
    candidates,
    selectedLaunchSelector: 'handle-nonexistent',
  });
  assert.equal(multiStale.status, 'choice-required');
  assert.equal(multiStale.canApprove, false);

  const multiSelected = resolveTunnelBindingSelection({
    requiresTunnel: true,
    loading: false,
    error: false,
    candidates,
    selectedLaunchSelector: 'handle-imported',
  });
  assert.equal(multiSelected.status, 'selected');
  assert.equal(multiSelected.canApprove, true);
  assert.equal(multiSelected.selectedLaunchSelector, 'handle-imported');

  // Non-tunnel source omits selector and allows approval
  const nonTunnel = resolveTunnelBindingSelection({
    requiresTunnel: false,
    loading: false,
    error: false,
    candidates,
  });
  assert.equal(nonTunnel.status, 'not-required');
  assert.equal(nonTunnel.canApprove, true);
  assert.equal(nonTunnel.selectedLaunchSelector, undefined);

  // RPC adapter passes boundWakeLaunchSelector only when provided
  const recorded: Record<string, unknown>[] = [];
  const rpc = {
    async confirmRemoteSource(request: unknown) {
      recorded.push(request as Record<string, unknown>);
      return {};
    },
  };
  await confirmRemoteSourceWithBinding(rpc as never, {
    pendingRequestId: 'req-tunnel',
    expectedBindingId: 'bind-1',
    boundWakeLaunchSelector: 'handle-imported',
  });
  await confirmRemoteSourceWithBinding(rpc as never, {
    pendingRequestId: 'req-basic',
    expectedBindingId: 'bind-1',
  });
  assert.deepEqual(recorded, [
    { pendingRequestId: 'req-tunnel', expectedBindingId: 'bind-1', boundWakeLaunchSelector: 'handle-imported' },
    { pendingRequestId: 'req-basic', expectedBindingId: 'bind-1' },
  ]);
  assert.equal(Object.hasOwn(recorded[1]!, 'boundWakeLaunchSelector'), false);
});

test('HomeRemoteAccess approval UI enforces tunnel installation binding across 0, 1, multi installs and non-tunnel sources', async () => {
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

  const confirmCalls: Array<Record<string, unknown>> = [];
  let releases: CommittedAppRelease[] = [];

  const remoteState: GetRemoteAccessStateResponse = {
    enabled: true,
    bindingId: 'binding-1',
    connectionState: RemoteAccessConnectionState.LISTENING,
    reasonCode: '',
    connectedPeers: 0,
    connections: [],
    wakePolicies: [],
    sources: [
      {
        clientId: 'pending-tunnel-0',
        appId: 'acme.uninstalled',
        displayName: 'Uninstalled Tunnel App',
        origin: 'https://uninstalled.nimi.app',
        sourceRevision: '1',
        officialManager: false,
        appAccess: ['runtime.consume', 'remote.tunnel'],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.PENDING,
        pendingRequestId: 'req-0',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
      {
        clientId: 'pending-tunnel-1',
        appId: 'acme.single',
        displayName: 'Single Tunnel App',
        origin: 'https://single.nimi.app',
        sourceRevision: '1',
        officialManager: false,
        appAccess: ['runtime.consume', 'remote.tunnel'],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.PENDING,
        pendingRequestId: 'req-1',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
      {
        clientId: 'pending-tunnel-multi',
        appId: 'acme.multi',
        displayName: 'Multi Tunnel App',
        origin: 'https://multi.nimi.app',
        sourceRevision: '1',
        officialManager: false,
        appAccess: ['runtime.consume', 'remote.tunnel'],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.PENDING,
        pendingRequestId: 'req-multi',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
      {
        clientId: 'pending-basic',
        appId: 'acme.basic',
        displayName: 'Basic Web App',
        origin: 'https://basic.nimi.app',
        sourceRevision: '1',
        officialManager: false,
        appAccess: ['runtime.consume'],
        capabilityContractRefs: [],
        state: RemoteSourceAccessState.PENDING,
        pendingRequestId: 'req-basic',
        autoApproved: false,
        remoteWakeAllowed: false,
        boundWakeLaunchSelector: new Uint8Array(),
      },
    ],
  };

  releases = [
    makeRelease({
      appId: 'acme.single',
      selector: 'handle-single-verified',
      displayName: 'Single Tunnel App',
      version: '2.0.0',
      sourceClass: AppPackageSourceClass.VERIFIED,
    }),
    makeRelease({
      appId: 'acme.multi',
      selector: 'handle-multi-verified',
      displayName: 'Multi Tunnel App',
      version: '3.0.0',
      releaseRef: 'rel-catalog',
      sourceClass: AppPackageSourceClass.VERIFIED,
    }),
    makeRelease({
      appId: 'acme.multi',
      selector: 'handle-multi-imported',
      displayName: 'Multi Tunnel App',
      version: '3.1.0-rc.1',
      releaseRef: 'rel-local',
      sourceClass: AppPackageSourceClass.USER_IMPORTED,
    }),
  ];

  const remoteAccess = {
    async getRemoteAccessState() {
      return remoteState;
    },
    async confirmRemoteSource(request: Record<string, unknown>) {
      confirmCalls.push(request);
      return { state: remoteState };
    },
  };
  const apps = {
    async listCommittedAppReleases() {
      return { reasonCode: ReasonCode.ACTION_EXECUTED, releases };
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

  const allowButtonFor = (clientId: string): HTMLButtonElement => {
    const card = document.querySelector(`[data-testid="remote-source:${clientId}"]`);
    assert.ok(card, `expected card for ${clientId}`);
    const button = [...card.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
      btn.textContent?.includes('Allow this source'),
    );
    assert.ok(button, `expected Allow button for ${clientId}`);
    return button;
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
                    machineProduct: () => ({ apps }),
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

    await settle(() => Boolean(document.querySelector('[data-testid="remote-tunnel-binding-empty:pending-tunnel-0"]')));

    // 1. 0 active installs -> Allow disabled + explicit guidance message
    const zeroBtn = allowButtonFor('pending-tunnel-0');
    assert.equal(zeroBtn.disabled, true);
    assert.match(
      document.querySelector('[data-testid="remote-tunnel-binding-empty:pending-tunnel-0"]')?.textContent ?? '',
      /Install this App on this PC before approving remote tunnel access/u,
    );

    // 2. 1 active install -> auto-selected, displays name/target, Allow enabled and passes selector
    const singleBox = document.querySelector('[data-testid="remote-tunnel-binding-single:pending-tunnel-1"]');
    assert.ok(singleBox?.textContent?.includes('Single Tunnel App'));
    assert.ok(singleBox?.textContent?.includes('v2.0.0'));
    const oneBtn = allowButtonFor('pending-tunnel-1');
    assert.equal(oneBtn.disabled, false);
    await act(async () => oneBtn.click());
    await settle(() => confirmCalls.length === 1);
    assert.deepEqual(confirmCalls[0], {
      pendingRequestId: 'req-1',
      expectedBindingId: 'binding-1',
      boundWakeLaunchSelector: 'handle-single-verified',
    });

    // 3. Multi-install -> Allow disabled until user selects one, then passes chosen selector
    const multiBtn = allowButtonFor('pending-tunnel-multi');
    assert.equal(multiBtn.disabled, true);
    const radios = document.querySelectorAll<HTMLInputElement>(
      '[data-testid="remote-tunnel-binding-picker:pending-tunnel-multi"] input[type="radio"]',
    );
    assert.equal(radios.length, 2);
    const importedRadio = [...radios].find((r) => r.value === 'handle-multi-imported');
    assert.ok(importedRadio);
    await act(async () => {
      importedRadio.click();
    });
    await settle(() => !allowButtonFor('pending-tunnel-multi').disabled);
    await act(async () => allowButtonFor('pending-tunnel-multi').click());
    await settle(() => confirmCalls.length === 2);
    assert.deepEqual(confirmCalls[1], {
      pendingRequestId: 'req-multi',
      expectedBindingId: 'binding-1',
      boundWakeLaunchSelector: 'handle-multi-imported',
    });

    // 4. Non-tunnel pending source -> no tunnel binding selector, Allow enabled, omits boundWakeLaunchSelector
    assert.equal(document.querySelector('[data-testid="remote-tunnel-binding:pending-basic"]'), null);
    const basicBtn = allowButtonFor('pending-basic');
    assert.equal(basicBtn.disabled, false);
    await act(async () => basicBtn.click());
    await settle(() => confirmCalls.length === 3);
    assert.deepEqual(confirmCalls[2], {
      pendingRequestId: 'req-basic',
      expectedBindingId: 'binding-1',
    });
    assert.equal(Object.hasOwn(confirmCalls[2]!, 'boundWakeLaunchSelector'), false);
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

test('extractTunnelInstallationCandidates includes active Developer Mode registrations ranked after committed installs', () => {
  const verified = makeRelease({
    appId: 'publisher.dev-tunnel',
    selector: 'aa'.repeat(32),
    sourceClass: AppPackageSourceClass.VERIFIED,
    displayName: 'Dev Tunnel',
  });
  const candidates = extractTunnelInstallationCandidates(
    'publisher.dev-tunnel',
    [verified],
    [
      {
        selector: 'dev-project-1234',
        appId: 'publisher.dev-tunnel',
        displayName: 'Dev Tunnel',
        canonicalProjectRoot: 'D:/work/dev-tunnel',
        shell: 'electron',
      },
      {
        selector: 'dev-project-other',
        appId: 'publisher.other-app',
        displayName: 'Other',
        canonicalProjectRoot: 'D:/work/other',
        shell: 'electron',
      },
    ],
  );
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0]!.isLocalDevelopment, undefined);
  assert.equal(candidates[1]!.isLocalDevelopment, true);
  assert.equal(candidates[1]!.launchSelector, 'dev-project-1234');

  // When only Developer Mode registration exists, single candidate auto-selects and enables approval.
  const devOnly = extractTunnelInstallationCandidates(
    'publisher.dev-tunnel',
    [],
    [
      {
        selector: 'dev-project-solo',
        appId: 'publisher.dev-tunnel',
        displayName: 'Dev Tunnel',
        canonicalProjectRoot: 'D:/work/dev-tunnel',
        shell: 'electron',
      },
    ],
  );
  const resolved = resolveTunnelBindingSelection({
    requiresTunnel: true,
    loading: false,
    error: false,
    candidates: devOnly,
  });
  assert.equal(resolved.status, 'single-auto-selected');
  assert.equal(resolved.canApprove, true);
  assert.equal(resolved.selectedLaunchSelector, 'dev-project-solo');

  // Remote wake is only enabled for committed installed packages, never for Developer Mode registrations.
  const wakeSelectors = extractInstalledWakeCapableSelectors([
    makeRelease({ appId: 'publisher.dev-tunnel', selector: 'handle-installed', sourceClass: AppPackageSourceClass.VERIFIED, version: '1.0.0' }),
    makeRelease({ appId: 'publisher.dev-tunnel', selector: 'handle-missing', sourceClass: AppPackageSourceClass.USER_IMPORTED, version: '1.0.0', programFilesMissing: true }),
    makeRelease({ appId: 'publisher.dev-tunnel', selector: 'handle-dev-unspec', sourceClass: AppPackageSourceClass.UNSPECIFIED, version: '0.0.0' }),
  ]);
  assert.equal(wakeSelectors.has('handle-installed'), true);
  assert.equal(wakeSelectors.has('handle-missing'), false);
  assert.equal(wakeSelectors.has('handle-dev-unspec'), false);
  assert.equal(wakeSelectors.has('dev-project-solo'), false);
});

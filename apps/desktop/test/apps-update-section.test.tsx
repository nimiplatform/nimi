/**
 * 更新 pane of the installed-App properties dialog proof.
 *
 * Renders AppsUpdateSection under jsdom with an installed fixture that has a
 * newer Registry version, and asserts the policy select, the pending-update
 * action, the version facts, the installed version's release notes and license,
 * and the pending version's release notes all come from the real props rather
 * than fabricated state.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import {
  AppPackageSourceClass,
  ReasonCode,
  type ApprovedAppCatalogTarget,
  type AppPackageInfo,
  type CommittedAppRelease,
  type GetAppPackageInfoRequest,
} from '@nimiplatform/sdk/runtime/wire-types';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection';
import type { AppCardActionId } from '../src/shell/renderer/features/apps/apps-card-actions';
import { writeAppUpdatePolicy } from '../src/shell/renderer/features/apps/apps-update-preferences';

const declaration = {
  intendedAudience: 'general', contentDescriptors: [], aiDirectInteraction: false, aiInteractionNotice: 'absent',
  aiRiskFeatures: [], aiSubjectNotice: 'not-applicable', aiOutputs: [], publisherDirectExternalNetwork: false,
  telemetry: [], thirdPartyAccount: 'none', userContentSharing: 'none', commercialFeatures: [],
  sensitiveDataCategories: [], highImpactDecisionUses: [],
};

function entryFixture(): DesktopAppsEntry {
  return {
    identity: {
      entryKey: 'verified:nimi.lab',
      appId: 'nimi.lab',
      sourceClass: 'verified',
      displayName: 'Nimi Lab',
      updatedAtUnixMs: 1_700_000_000_000,
    },
    catalogTarget: {
      policyBlocked: false,
      version: '0.2.0', targetId: 'desktop-universal',
      safetyDeclaration: { ...declaration, intendedAudience: 'teen' },
      approvedTargetSelector: new Uint8Array([1, 2, 3, 4]),
    } as unknown as ApprovedAppCatalogTarget,
    localDevelopment: null,
    committedRelease: {
      sourceClass: AppPackageSourceClass.VERIFIED,
      version: '0.1.6',
      committedAt: { seconds: '1757600000', nanos: 0 },
    } as unknown as CommittedAppRelease,
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: null,
    appInfo: {
      appId: 'nimi.lab',
      version: '0.1.6', safetyDeclaration: declaration,
      releaseNotesMarkdown: '## 0.1.6\n- installed version notes',
      licenseIdentifier: 'Apache-2.0',
      licenseText: 'Apache License\nVersion 2.0',
    } as unknown as AppPackageInfo,
  };
}

async function withUpdateView(run: (dom: JSDOM, root: import('react-dom/client').Root) => Promise<void>) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  const values = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement, HTMLFormElement: dom.window.HTMLFormElement,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    SVGElement: dom.window.SVGElement, DOMRect: dom.window.DOMRect,
  };
  Object.assign(dom.window, { ResizeObserver: values.ResizeObserver, matchMedia: () => ({
    matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }) });
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.ts');
  await initI18n();
  await changeLocale('en');
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await run(dom, root);
  } finally {
    await act(async () => { root.unmount(); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('Apps update section renders policy, pending update, version facts and release notes', async () => {
  const actions: AppCardActionId[] = [];
  const infoRequests: GetAppPackageInfoRequest[] = [];
  const readPackageInfo = async (request: GetAppPackageInfoRequest): Promise<AppPackageInfo> => {
    infoRequests.push(request);
    return {
      appId: 'nimi.lab',
      version: '0.2.0', targetId: 'desktop-universal',
      releaseNotesMarkdown: '## Fixes\n- sandbox escapes closed',
    } as AppPackageInfo;
  };
  await withUpdateView(async (dom, root) => {
    const { AppsUpdateSection } = await import('../src/shell/renderer/features/apps/apps-update-section.js');
    await act(async () => {
      root.render(
        <AppsUpdateSection
          entry={entryFixture()}
          readPackageInfo={readPackageInfo}
          onAction={(action) => actions.push(action)}
          actionsDisabled={false}
          actionPending={false}
        />,
      );
    });
    const { document } = dom.window;
    const section = document.querySelector('[data-testid="apps-update-section"]');
    assert.ok(section, 'expected the update section');
    const policy = section.querySelector('[data-testid="apps-update-policy"]');
    assert.ok(policy, 'expected the auto-update policy select');
    assert.match(policy.textContent ?? '', /Notify me when an update is available/u);
    assert.match(section.querySelector('[data-testid="apps-update-available"]')?.textContent ?? '', /Update available: 0\.2\.0/u);
    const facts = section.textContent ?? '';
    assert.match(facts, /Installed version/u);
    assert.match(facts, /0\.1\.6/u);
    assert.match(facts, /Latest online version/u);
    assert.match(facts, /0\.2\.0/u);
    assert.match(facts, /Installed content updated/u);
    assert.match(facts, /2025/u);
    await act(async () => { await Promise.resolve(); });
    const diff = section.querySelector('[data-testid="apps-safety-declaration-diff"]');
    assert.equal(diff?.getAttribute('data-changes'), '1');
    assert.match(diff?.textContent ?? '', /General audience/u);
    assert.match(diff?.textContent ?? '', /Teens/u);
    assert.equal(infoRequests.length, 1);
    assert.deepEqual([...infoRequests[0]!.approvedTargetSelector], [1, 2, 3, 4]);
    assert.equal(infoRequests[0]!.launchSelector.length, 0);
    assert.equal(infoRequests[0]!.installedReleaseRef, '');
    assert.match(section.querySelector('[data-testid="apps-update-notes"]')?.textContent ?? '', /sandbox escapes closed/u);
    const installedDocs = section.querySelector('[data-testid="apps-update-installed-documents"]');
    assert.ok(installedDocs, 'expected the installed version documents in the update pane');
    assert.match(installedDocs.textContent ?? '', /Version notes/u);
    assert.match(installedDocs.textContent ?? '', /installed version notes/u);
    assert.match(installedDocs.textContent ?? '', /License · Apache-2\.0/u);
    assert.match(installedDocs.textContent ?? '', /Apache License/u);
    assert.equal(installedDocs.textContent?.includes('How to use'), false, 'the readme stays in the documents pane');
    const updateNow = section.querySelector('[data-testid="apps-update-now"]');
    assert.ok(updateNow, 'expected the update action');
    await act(async () => {
      updateNow.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.deepEqual(actions, ['update']);
    // Persisting the auto policy through the real write path updates the select.
    await act(async () => {
      writeAppUpdatePolicy('nimi.lab', 'auto');
    });
    assert.match(section.querySelector('[data-testid="apps-update-policy"]')?.textContent ?? '', /Start updates automatically/u);
  });
});

test('AppsPanel resolves update notes and safety differences for a unique appId link without an entryKey', async () => {
  await withUpdateView(async (dom, root) => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { TooltipProvider } = await import('@nimiplatform/kit/ui');
    const { AppsPanel } = await import('../src/shell/renderer/features/apps/apps-panel.js');
    const { AppsDownloadsProvider } = await import('../src/shell/renderer/features/apps/apps-downloads-context.js');
    const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
    const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
    const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
    const store = createAppStore();
    const client = new QueryClient();
    const entry = entryFixture();
    const appId = entry.identity.appId;
    const target = { ...entry.catalogTarget!, appId, appAccess: [], capabilityContractRefs: [], osStorageDisclosures: [] };
    const selections: object[] = [];
    const result = { reasonCode: ReasonCode.ACTION_EXECUTED };
    const apps = {
      listAppPackageJobs: async () => ({ ...result, jobs: [] }),
      listCommittedAppReleases: async () => ({ ...result, releases: [{
        ...entry.committedRelease, appId, appAccess: [], launchSelector: new Uint8Array([1]), releaseRef: 'editor',
      }] }),
      listApprovedAppCatalogTargets: async () => ({
        ...result, targets: [{ ...target, approvedTargetSelector: new Uint8Array(), safetyDeclaration: undefined }],
        hostTarget: 'windows-x86_64', stale: false, refreshInProgress: false,
      }),
      resolveApprovedAppTarget: async (selection: object) => { selections.push(selection); return { ...result, target }; },
      getAppPackageInfo: async (request: GetAppPackageInfoRequest) => ({ ...result, info: request.approvedTargetSelector.length
        ? { appId, version: target.version, targetId: target.targetId, releaseNotesMarkdown: 'Latest editor features' }
        : { ...entry.appInfo, iconPngBase64: 'aWNvbg==', summary: 'Editor', appAccess: [], capabilityContractRefs: [], osStorageDisclosure: [] } }),
    };
    const bindings = {
      sdk: { machineProduct: () => ({ apps }) },
      app: { commands: { firstRun: { getSelectedDataRoot: async () => ({
        state: 'ready_for_use', dataRoot: { status: 'ready', rootActivationId: 'test' }, hostProfileScopeRoot: '/test',
      }) } } },
    };
    Object.assign(dom.window, { __NIMI_ELECTRON_TEST__: { invoke: async () => [], listen: () => () => {} } });
    const offline = async () => { throw Error('offline'); };
    const click = async (id: string) => {
      const button = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]');
      assert.ok(button, id);
      await act(async () => button.click());
    };
    try {
      await store.navigation.push({ id: 'apps', appId });
      await act(async () => root.render(
        <AppStoreProvider store={store}><QueryClientProvider client={client}>
          <DesktopRendererBindingProvider bindings={bindings as never}><AppsDownloadsProvider>
            <TooltipProvider><AppsPanel storefrontDirectory={{ home: offline, list: offline, detail: offline }} /></TooltipProvider>
          </AppsDownloadsProvider></DesktopRendererBindingProvider>
        </QueryClientProvider></AppStoreProvider>,
      ));
      for (let i = 0; i < 6; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      assert.deepEqual(selections, [{ appId, targetId: 'desktop-universal', version: '0.2.0' }]);
      await click('apps-about-more');
      await click('apps-properties-nav:update');
      const doc = dom.window.document;
      assert.match(doc.querySelector('[data-testid="apps-update-notes"]')?.textContent ?? '', /Latest editor features/);
      assert.equal(doc.querySelector('[data-testid="apps-safety-declaration-diff"]')?.getAttribute('data-changes'), '1');
    } finally {
      await act(async () => root.render(null));
      client.clear();
      store.navigation.dispose();
    }
  });
});

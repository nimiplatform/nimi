import { AppStoreProvider, useHomeDestination } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';
/**
 * Apps panel home/detail render proof.
 *
 * Mounts AppsPanelView through the real i18n instance and asserts the loading,
 * error, empty, home sections, merged rail list, running section, and detail
 * states render with resolved copy. Effects do not run under
 * `renderToStaticMarkup`, so this covers static structure and translation
 * wiring; live polling and host actions are covered by the
 * controller/projection tests.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { TooltipProvider } from '@nimiplatform/kit/ui';

// ScrollArea / radix CJS primitives expect a global `React`.
(globalThis as { React?: typeof React }).React = React;

import { changeLocale, initI18n } from '../src/shell/renderer/i18n';
import {
  AppsPanelView,
  type AppsPanelViewProps,
} from '../src/shell/renderer/features/apps/apps-panel-view';
import type { LocalDevelopmentRegistration } from '../src/shell/renderer/features/local-development/local-development-types';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection';
import type { InstalledAppRun } from '../src/shell/shared/installed-app-types';
import {
  AppPackageJobKind,
  AppPackageJobPhase,
  AppPackageProgressBasis,
  AppPackageSourceClass,
  AppPackageTerminalResult,
  ReasonCode,
  type AppPackageInfo,
  type AppPackageJob,
  type ApprovedAppCatalogTarget,
  type CommittedAppRelease,
} from '@nimiplatform/sdk/runtime/wire-types';

function registration(
  overrides: Partial<LocalDevelopmentRegistration> = {},
): LocalDevelopmentRegistration {
  return {
    selector: 'dev-project-example',
    appId: 'nimi.lab',
    displayName: 'Nimi Lab',
    canonicalProjectRoot: '/projects/nimi-lab',
    shell: 'electron',
    appAccess: ['realm.data', 'runtime.consume'],
    capabilityContractRefs: [],
    sourceGeneration: 1,
    declarationGeneration: 2,
    registeredAtUnixMs: 1_721_000_000_000,
    updatedAtUnixMs: 1_722_000_000_000,
    ...overrides,
  };
}

function entry(
  overrides: Partial<LocalDevelopmentRegistration> = {},
  runState: string | null = null,
): DesktopAppsEntry {
  const row = registration(overrides);
  const entryKey = `local_development:${row.appId}:${row.selector}`;
  return {
    identity: {
      entryKey,
      appId: row.appId,
      sourceClass: 'local_development',
      displayName: row.displayName,
      updatedAtUnixMs: row.updatedAtUnixMs,
    },
    catalogTarget: null,
    localDevelopment: row,
    committedRelease: null,
    packageJob: null,
    run: runState === null
      ? null
      : {
        selector: row.selector,
        appId: row.appId,
        displayName: row.displayName,
        canonicalProjectRoot: row.canonicalProjectRoot,
        shell: row.shell,
        state: runState,
        message: '',
        retryable: false,
        hostGeneration: 1,
      },
    aiConfigSummary: null,
    iconUrl: null,
    summary: null,
  };
}

function installedRuntimeEntry(overrides: Partial<AppPackageJob> = {}): DesktopAppsEntry {
  const entry: DesktopAppsEntry = {
    identity: {
      entryKey: 'verified:example.catalog-app',
      appId: 'example.catalog-app',
      sourceClass: 'verified',
      displayName: 'example.catalog-app',
      updatedAtUnixMs: 1_788_134_400_000,
    },
    catalogTarget: null,
    localDevelopment: null,
    committedRelease: null,
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: null,
  };
  const committedRelease: CommittedAppRelease = {
    appId: entry.identity.appId,
    sourceClass: AppPackageSourceClass.VERIFIED,
    version: '1.0.0',
    releaseRef: 'release:example:1.0.0',
    launchSelector: new Uint8Array([1]),
    committedAt: { seconds: '1788134400', nanos: 0 },
  };
  const packageJob: AppPackageJob = {
    jobId: new Uint8Array([1]),
    appId: entry.identity.appId,
    sourceClass: AppPackageSourceClass.VERIFIED,
    kind: AppPackageJobKind.UPDATE,
    targetRef: 'release:example:1.1.0',
    phase: AppPackageJobPhase.DOWNLOADING,
    progressBasis: AppPackageProgressBasis.BYTES,
    bytesCompleted: '50',
    bytesTotal: '100',
    stepsCompleted: '0',
    terminalResult: AppPackageTerminalResult.UNSPECIFIED,
    reasonCode: '',
    cancelable: true,
    ...overrides,
  };
  return { ...entry, committedRelease, packageJob };
}

function verifiedLabEntry(): DesktopAppsEntry {
  const base = installedRuntimeEntry();
  return {
    ...base,
    identity: {
      entryKey: 'verified:nimi.lab',
      appId: 'nimi.lab',
      sourceClass: 'verified',
      displayName: 'Nimi Lab',
      updatedAtUnixMs: 1_788_134_400_000,
    },
    committedRelease: { ...base.committedRelease!, appId: 'nimi.lab' },
    packageJob: null,
  };
}

function catalogRuntimeEntry(policyBlocked = false): DesktopAppsEntry {
  const catalogTarget: ApprovedAppCatalogTarget = {
    approvedTargetSelector: new Uint8Array([1, 2, 3]), observedRegistryRevision: 'a'.repeat(40),
    descriptorId: 'example.catalog-app@1.0.0', appId: 'example.catalog-app', displayName: 'Example Catalog App', version: '1.0.0',
    publisherGithubNamespace: 'publisher', sourceRepository: 'https://github.com/publisher/example', sourceLicenseSpdxExpression: 'MIT', targetId: 'windows-x86_64', os: 'windows', arch: 'x86_64',
    assetName: 'example.catalog-app-1.0.0-windows-x86_64.nimiapp', assetSize: '42', executionProfileRef: 'windows-user-mode-as-invoker-v1',
    windowsCodeSigning: 'unsigned', macosNotarization: 'not-applicable', appAccess: ['runtime.consume'], capabilityContractRefs: ['text.generate'],
    storagePolicyKind: 'app-owned-os-storage', osStorageDisclosures: [{ pathPattern: '%LOCALAPPDATA%/Example', purpose: 'cache', expectedSizeBand: '1–10 MiB' }],
    policyBlocked, policyReason: policyBlocked ? 'security-review-revoked' : undefined, policyRevision: policyBlocked ? '7' : '0',
    productOrigin: '', admissionTrustTier: '',
  };
  return {
    identity: {
      entryKey: 'verified:example.catalog-app', appId: catalogTarget.appId, sourceClass: 'verified',
      displayName: catalogTarget.displayName, updatedAtUnixMs: 0,
    },
    catalogTarget,
    localDevelopment: null,
    committedRelease: null,
    packageJob: null,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: null,
  };
}

const ENTRIES: DesktopAppsEntry[] = [
  entry(),
  entry({ selector: 'dev-project-zhiyu', appId: 'nimi.zhiyu', displayName: '织羽 Zhiyu' }),
];

function baseProps(overrides: Partial<AppsPanelViewProps> = {}): AppsPanelViewProps {
  return {
    projection: { status: 'loaded', entries: ENTRIES, catalogStatus: 'not-implemented', runtimeError: null },
    searchQuery: '',
    onSearchChange: () => {},
    selectedEntryKey: null,
    requestedDetailSection: null,
    navigationEntryKey: 'entry-1',
    onCardAction: () => {},
    onBack: () => {},
    onOpenDeveloperMode: () => {},
    onImportLocal: () => {},
    onRetry: () => {},
    onAIConfigChanged: () => {},
    actionError: null,
    pendingActions: [],
    installConfirmation: null,
    onConfirmInstall: () => undefined,
    onCancelInstall: () => undefined,
    ...overrides,
  };
}

function renderView(props: AppsPanelViewProps): string {
  const store = createAppStore();
  try { return renderToStaticMarkup(<AppStoreProvider store={store}><TooltipProvider><AppsPanelView {...props} /></TooltipProvider></AppStoreProvider>); }
  finally { store.navigation.dispose(); }
}

function NavigationBoundView(props: AppsPanelViewProps) {
  const destination = useHomeDestination();
  return <AppsPanelView {...props} requestedDetailSection={destination.appSection ?? props.requestedDetailSection} />;
}

test('Nimi Access recognizes integration consumption and preserves unknown declarations in both locales', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const values = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement, HTMLFormElement: dom.window.HTMLFormElement, Element: dom.window.Element,
    Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  await initI18n();
  const appAccess = ['runtime.consume', 'integration.consume', 'future.unknown'];
  const installed = installedRuntimeEntry();
  const sources = [
    entry({ appAccess }),
    { ...installed, packageJob: null, committedRelease: { ...installed.committedRelease!, appAccess } },
  ];
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore();
  try {
    for (const locale of ['en', 'zh'] as const) {
      await act(async () => changeLocale(locale));
      for (const source of sources) {
        const props = baseProps({
          projection: { status: 'loaded', entries: [source], catalogStatus: 'loaded', runtimeError: null },
          selectedEntryKey: source.identity.entryKey,
        });
        await act(async () => {
          await store.navigation.push({ id: 'apps', appId: source.identity.appId, appEntryKey: source.identity.entryKey });
          root.render(<AppStoreProvider store={store}><TooltipProvider><NavigationBoundView {...props} /></TooltipProvider></AppStoreProvider>);
        });
        const accessTab = [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
          .find((tab) => tab.textContent === 'Nimi Access');
        assert.ok(accessTab);
        await act(async () => accessTab.click());
        assert.equal(store.navigation.getSnapshot().current.destination.appSection, 'access');
        const detailTabs = [...dom.window.document.querySelectorAll('[data-testid="apps-detail-body"] header [role="tab"]')];
        assert.equal(detailTabs.length, 3);
        assert.equal(new Set(detailTabs.map((tab) => tab.id)).size, detailTabs.length);
        for (const tab of detailTabs) {
          const panel = dom.window.document.getElementById(tab.getAttribute('aria-controls')!);
          assert.equal(panel?.getAttribute('role'), 'tabpanel');
          assert.equal(panel?.getAttribute('aria-labelledby'), tab.id);
          assert.equal(panel?.hidden, tab !== accessTab);
        }
        const access = dom.window.document.querySelector('[data-testid="apps-detail-app-access"]');
        assert.ok(access);
        const integration = access.querySelector('[data-app-access="integration.consume"]');
        const runtime = access.querySelector('[data-app-access="runtime.consume"]');
        const unknown = access.querySelector('[data-app-access="future.unknown"]');
        assert.equal(integration?.querySelector('h3')?.textContent, locale === 'en' ? 'Integration services' : '集成服务');
        assert.equal(integration?.querySelector('code')?.textContent, 'integration.consume');
        assert.equal(integration?.querySelector('p')?.textContent, locale === 'en'
          ? 'Declares calls to integration services through Nimi. Permissions to use specific connections and operations are configured separately in Integrations.'
          : '声明通过 Nimi 调用集成服务；具体连接和操作的使用许可在「集成」中单独配置。');
        assert.equal(runtime?.querySelector('h3')?.textContent, locale === 'en' ? 'AI runtime' : 'AI 运行时');
        assert.equal(unknown?.querySelector('h3')?.textContent, locale === 'en' ? 'Unrecognized declaration' : '未识别的声明');
        assert.equal(unknown?.querySelector('code')?.textContent, 'future.unknown');
        assert.match(unknown?.querySelector('p')?.textContent ?? '', locale === 'en' ? /developer diagnostics/ : /开发诊断/);
        assert.ok(dom.window.document.body.textContent?.includes(locale === 'en'
          ? 'App Access is a project declaration, not a user permission, approval, or consent setting.'
          : 'App Access 是项目声明，不是用户权限、批准或同意设置。'));
        assert.equal(access.textContent?.includes('Apps.accessDomain.'), false);
      }
    }
  } finally {
    await act(async () => root.unmount());
    store.navigation.dispose();
    await changeLocale('zh');
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('automatic update prompts wait until the current install confirmation closes', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const values = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement, HTMLFormElement: dom.window.HTMLFormElement, Element: dom.window.Element,
    Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { snapshotAppsInstallIntent } = await import('../src/shell/renderer/features/apps/apps-install-intent.js');
  const { writeAppUpdatePolicy, readAppUpdatePreference } = await import('../src/shell/renderer/features/apps/apps-update-preferences.js');
  await initI18n();
  const catalog = catalogRuntimeEntry();
  const entry: DesktopAppsEntry = {
    ...catalog,
    catalogTarget: { ...catalog.catalogTarget!, version: '2.0.0', descriptorId: 'example.catalog-app@2.0.0' },
    committedRelease: installedRuntimeEntry().committedRelease,
  };
  writeAppUpdatePolicy(entry.identity.appId, 'auto');
  const calls: string[] = [];
  const props = baseProps({
    projection: { status: 'loaded', entries: [entry], catalogStatus: 'loaded', runtimeError: null },
    onCardAction: (entryKey, action) => calls.push(`${entryKey}:${action}`),
    installConfirmation: snapshotAppsInstallIntent(catalog.catalogTarget!),
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore();
  try {
    await act(async () => root.render(<AppStoreProvider store={store}><TooltipProvider><AppsPanelView {...props} /></TooltipProvider></AppStoreProvider>));
    assert.deepEqual(calls, []);
    assert.equal(readAppUpdatePreference(entry.identity.appId).lastAutoPromptedVersion, null);
    await act(async () => root.render(<AppStoreProvider store={store}><TooltipProvider><AppsPanelView {...props} installConfirmation={null} /></TooltipProvider></AppStoreProvider>));
    assert.deepEqual(calls, [`${entry.identity.entryKey}:update`]);
    assert.equal(readAppUpdatePreference(entry.identity.appId).lastAutoPromptedVersion, '2.0.0');
  } finally {
    await act(async () => root.unmount());
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('installed AI model tabs follow installed access, independently of Catalog access', async () => {
  await initI18n();
  await changeLocale('en');
  const tabLabels = (markup: string) => Array.from(JSDOM.fragment(markup).querySelectorAll('[role="tab"]'), (tab) => tab.textContent);
  for (const source of [AppPackageSourceClass.VERIFIED, AppPackageSourceClass.USER_IMPORTED]) {
    const base = installedRuntimeEntry();
    const installed: DesktopAppsEntry = {
      ...base, packageJob: null,
      identity: { ...base.identity, sourceClass: source === AppPackageSourceClass.USER_IMPORTED ? 'user_imported' : 'verified' },
      committedRelease: { ...base.committedRelease!, sourceClass: source, appAccess: ['runtime.consume'] },
    };
    const markup = renderView(baseProps({
      projection: { status: 'loaded', entries: [installed], catalogStatus: 'loaded', runtimeError: null },
      selectedEntryKey: installed.identity.entryKey,
    }));
    assert.ok(tabLabels(markup).some((label) => /^AI models$/iu.test(label ?? '')));
    const catalogOnlyAccess: DesktopAppsEntry = {
      ...installed, appInfo: { capabilityContractRefs: ['text.generate'], osStorageDisclosure: [], version: '1.0.0' } as AppPackageInfo, committedRelease: { ...installed.committedRelease!, appAccess: [] },
      catalogTarget: { ...catalogRuntimeEntry().catalogTarget!, appAccess: ['runtime.consume'] },
    };
    const withoutAccess = renderView(baseProps({
      projection: { status: 'loaded', entries: [catalogOnlyAccess], catalogStatus: 'loaded', runtimeError: null },
      selectedEntryKey: installed.identity.entryKey,
    }));
    assert.ok(!tabLabels(withoutAccess).some((label) => /^AI models$/iu.test(label ?? '')));
    const capabilities = JSDOM.fragment(withoutAccess).querySelector('[data-testid="apps-capabilities-card"]');
    assert.equal(capabilities?.querySelector('button')?.textContent?.trim(), 'Open AI Capabilities');
    assert.doesNotMatch(capabilities?.textContent ?? '', /after installation/iu);
  }
});

test('Apps home renders the loading skeleton', async () => {
  await initI18n();
  await changeLocale('zh');
  const markup = renderView(baseProps({ projection: null }));
  assert.ok(markup.includes('data-testid="apps-panel-loading"'), 'expected loading skeleton');
});

test('Apps home fails visible on projection error with retry copy', async () => {
  await initI18n();
  await changeLocale('zh');
  const markup = renderView(baseProps({
    projection: { status: 'error', detail: 'fixed Runtime service unavailable' },
  }));
  assert.ok(markup.includes('data-testid="apps-inventory-error"'), 'expected error alert');
  assert.ok(markup.includes('无法读取这台设备上的应用列表。'), 'expected zh error copy');
  assert.equal((markup.match(/data-testid="apps-retry-projection"/g) ?? []).length, 1);
  assert.ok(markup.includes('重试'), 'expected zh retry copy');
});

test('Apps home renders the empty state with the add-app action', async () => {
  await initI18n();
  await changeLocale('zh');
  const markup = renderView(baseProps({ projection: { status: 'loaded', entries: [], catalogStatus: 'not-implemented', runtimeError: null } }));
  assert.ok(markup.includes('data-testid="apps-empty-local-development"'), 'expected empty state');
  assert.ok(markup.includes('还没有添加应用'));
  assert.ok(!markup.includes('打开织羽'), 'no unregistered app shortcut');
  assert.ok(markup.includes('data-testid="apps-connect-local"'), 'expected add-app action');
  assert.ok(markup.includes('添加应用'), 'expected add-app copy');
});

test('Apps home renders the header, recent rows, and the merged rail with resolved zh copy', async () => {
  await initI18n();
  await changeLocale('zh');
  const markup = renderView(baseProps());
  assert.ok(markup.includes('data-testid="apps-library-title"'), 'expected page title');
  assert.ok(markup.includes('应用中心'), 'expected app-center title copy');
  assert.ok(markup.includes('data-testid="apps-home-recent"'), 'expected recent section');
  assert.ok(markup.includes('最近活跃'), 'expected recent section copy');
  assert.ok(markup.includes('data-testid="apps-entry-local_development:nimi.lab:dev-project-example"'), 'expected first row');
  assert.ok(markup.includes('data-testid="apps-entry-local_development:nimi.zhiyu:dev-project-zhiyu"'), 'expected second row');
  assert.ok(markup.includes('Nimi Lab'), 'expected first display name');
  assert.ok(markup.includes('织羽 Zhiyu'), 'expected second display name');
  assert.equal(markup.includes('data-source-badge="local_development"'), false, 'single-source local rows keep the quiet name line');
  const panel = JSDOM.fragment(markup);
  const recent = panel.querySelector('[data-testid="apps-home-recent"]');
  assert.ok(recent);
  assert.doesNotMatch(recent.textContent ?? '', /本地开发/u, 'recent rows omit a redundant source label');
  const labRailRow = panel.querySelector('[data-testid="apps-rail-app-nimi.lab"]');
  assert.ok(labRailRow);
  assert.doesNotMatch(labRailRow.textContent ?? '', /本地开发/u, 'single-source rail rows omit a redundant source label');
  assert.ok(markup.includes('linear-gradient'), 'expected generated artwork gradients');
  assert.equal(markup.includes('未运行'), false, 'stopped rows stay silent; the launch action already says the App is not running');
  assert.ok(markup.includes('启动'), 'expected launch action copy');
  assert.ok(markup.includes('data-testid="apps-connect-local"'), 'expected header add-app action');
  assert.ok(markup.includes('添加应用'), 'expected add-app action copy');
  assert.ok(markup.includes('data-testid="apps-rail-app-nimi.lab"'), 'expected merged rail row for nimi.lab');
  assert.ok(markup.includes('data-testid="apps-rail-app-nimi.zhiyu"'), 'expected merged rail row for nimi.zhiyu');
  assert.ok(markup.includes('2 个 App'), 'expected merged rail count copy');
  assert.ok(markup.includes('placeholder="搜索应用"'), 'expected compact zh rail search placeholder');
  assert.equal(panel.querySelectorAll('input[type="search"], [data-testid="apps-sidebar-search"] input').length, 1, 'the rail is the only search');
  assert.ok(markup.includes('data-testid="apps-filter-installed-toggle"'), 'expected 1-click installed-only rail toggle');
  assert.ok(markup.includes('全部 App'), 'expected default filter copy');
  assert.equal(markup.includes('-installed-version"'), false, 'local-development rows have no package state');
  assert.equal(markup.includes('Apps.library.'), false, 'no raw i18n keys');
  assert.equal(markup.includes('Apps.sourceBadge.'), false, 'no raw i18n keys');
});

test('attention groups multiple registrations without losing exact source rows', async () => {
  await initI18n();
  await changeLocale('en');
  const first = entry({ selector: 'project-first', canonicalProjectRoot: '/projects/first' }, 'failed');
  const second = entry({ selector: 'project-second', canonicalProjectRoot: '/projects/second' }, 'failed');
  const markup = renderView(baseProps({ projection: {
    status: 'loaded', entries: [first, second], catalogStatus: 'not-implemented', runtimeError: null,
  } }));
  const dom = new JSDOM(markup);
  const group = dom.window.document.querySelector('[data-testid="apps-attention-group:nimi.lab"]');
  assert.ok(group);
  assert.equal(group.hasAttribute('open'), false);
  assert.ok(group.querySelector('summary')?.textContent?.includes('2 sources need attention'));
  for (const item of [first, second]) {
    assert.ok(group.querySelector(`[data-testid="apps-entry-${item.identity.entryKey}"]`));
    assert.ok(group.textContent?.includes(item.localDevelopment!.canonicalProjectRoot));
    assert.ok(group.textContent?.includes(item.localDevelopment!.selector));
  }
});

test('sources of one App merge into a single rail row with source glyphs', async () => {
  await initI18n();
  await changeLocale('zh');
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [entry(), verifiedLabEntry()], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  const railRows = markup.match(/data-rail-group="nimi\.lab"/g) ?? [];
  assert.equal(railRows.length, 1, 'two sources produce one merged rail row');
  const railButton = markup.match(/<button[^>]*data-testid="apps-rail-app-nimi\.lab"[\s\S]*?<\/button>/)?.[0];
  assert.ok(railButton, 'the merged App remains in the middle rail');
  assert.ok(!railButton.includes('已审核') && !railButton.includes('badge-check'), 'the middle rail omits review icons');
  assert.ok(markup.includes('1 个 App'), 'rail count follows the merged identity');
  assert.ok(markup.includes('本地开发'), 'multi-source row shows the development glyph');
  assert.ok(markup.includes('aria-label="已审核"'), 'reviewed App names retain an accessible review icon');
  assert.ok(!markup.includes('已通过 Registry 审核'), 'reviewed Apps omit the technical review sentence');
  assert.ok(markup.includes('data-testid="apps-entry-verified:nimi.lab"'), 'home recent row uses the installed primary');
  assert.equal(markup.includes('data-testid="apps-entry-local_development:nimi.lab:dev-project-example"'), false, 'duplicate source does not repeat on home');
});

test('Apps rail keeps running Apps in a 运行中 section and home orders them first', async () => {
  await initI18n();
  await changeLocale('zh');
  const running = entry({ updatedAtUnixMs: 1_721_000_000_000 }, 'running');
  const stopped = entry({
    selector: 'dev-project-zhiyu',
    appId: 'nimi.zhiyu',
    displayName: '织羽 Zhiyu',
    updatedAtUnixMs: 1_999_000_000_000,
  });
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [stopped, running], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(markup.includes('data-testid="apps-rail-running-section"'), 'expected running section');
  assert.ok(markup.includes('运行中'), 'expected running section copy');
  const runningIndex = markup.indexOf('data-testid="apps-rail-app-nimi.lab"');
  const stoppedIndex = markup.indexOf('data-testid="apps-rail-app-nimi.zhiyu"');
  assert.ok(runningIndex !== -1 && stoppedIndex !== -1, 'expected both rail rows');
  assert.ok(runningIndex < stoppedIndex, 'running section renders before the flat list');
  const runningCardIndex = markup.indexOf('data-testid="apps-entry-local_development:nimi.lab:dev-project-example"');
  const stoppedCardIndex = markup.indexOf('data-testid="apps-entry-local_development:nimi.zhiyu:dev-project-zhiyu"');
  assert.ok(runningCardIndex !== -1 && stoppedCardIndex !== -1, 'expected both home rows');
  assert.ok(runningCardIndex < stoppedCardIndex, 'running row pinned before the stopped row on home');
  assert.ok(markup.includes('data-testid="apps-entry-local_development:nimi.lab:dev-project-example-stop"'), 'running app exposes the supported stop action');
  assert.ok(markup.includes('停止'), 'expected stop action copy for the running app');
});

test('Apps rail rows keep actions in a context menu instead of hover buttons', async () => {
  await initI18n();
  await changeLocale('zh');
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [entry(), verifiedLabEntry()], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.equal(markup.includes('min-w-12'), false, 'no reserved hover-action slot narrows the rail name');
  assert.equal(/data-testid="apps-rail-app-[^"]+-(launch|stop)"/.test(markup), false, 'rail rows carry no hover quick actions');
  const menuButton = markup.match(/<button[^>]*data-testid="apps-rail-app-nimi\.lab-menu"[^>]*>/)?.[0] ?? '';
  assert.ok(menuButton, 'the rail row keeps its menu trigger');
  assert.ok(menuButton.includes('group-focus-within/rail-row:inline-flex'), 'the menu trigger reveals itself for keyboard focus');
});

test('Apps rail dims not-installed rows and leaves imported sources unmarked', async () => {
  await initI18n();
  await changeLocale('zh');
  const installed = installedRuntimeEntry();
  const imported: DesktopAppsEntry = {
    ...installed,
    identity: { ...installed.identity, entryKey: 'user_imported:example.catalog-app', sourceClass: 'user_imported' },
    committedRelease: { ...installed.committedRelease!, sourceClass: AppPackageSourceClass.USER_IMPORTED },
    packageJob: null,
  };
  const catalogOnly = catalogRuntimeEntry();
  const merged = renderView(baseProps({
    projection: { status: 'loaded', entries: [imported, catalogOnly], catalogStatus: 'loaded', runtimeError: null },
  }));
  const mergedRow = merged.match(/<button[^>]*data-testid="apps-rail-app-example\.catalog-app"[\s\S]*?<\/button>/)?.[0] ?? '';
  assert.ok(mergedRow, 'imported and catalog sources merge into one rail row');
  assert.equal(mergedRow.includes('本地导入'), false, 'the imported source no longer marks the rail row');
  assert.equal(mergedRow.includes('opacity-60'), false, 'an installed row keeps full-strength artwork');

  const notInstalled = renderView(baseProps({
    projection: { status: 'loaded', entries: [catalogOnly], catalogStatus: 'loaded', runtimeError: null },
  }));
  const catalogRow = notInstalled.match(/<button[^>]*data-testid="apps-rail-app-example\.catalog-app"[\s\S]*?<\/button>/)?.[0] ?? '';
  assert.ok(catalogRow.includes('text-[color:var(--nimi-text-muted)]'), 'a not-installed row mutes its name');
  assert.ok(catalogRow.includes('opacity-60'), 'a not-installed row dims its artwork');
});

test('Apps home surfaces only actionable App AIConfig postures', async () => {
  await initI18n();
  await changeLocale('zh');
  const blocked = {
    ...entry(),
    aiConfigSummary: {
      routePosture: 'partial-cloud' as const,
      healthPosture: 'blocked' as const,
      intentCount: 2,
      total: 9,
      blockedCount: 1,
      localCount: 0,
      cloudCount: 2,
      issues: [{ capabilityContract: 'text.generate', route: 'cloud' as const, reasons: ['AI_REMOTE_MODEL_CATALOG_STALE'] }],
    },
  };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [blocked], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(markup.includes('data-app-ai-config-summary="partial-cloud"'));
  assert.ok(markup.includes('data-app-ai-config-health="blocked"'));
  assert.ok(markup.includes('AI 配置受阻 · 1 项'), 'expected the blocked brief copy');
  assert.equal(markup.includes('AI 云端 · 2/9'), false, 'route fractions stay out of list rows');
  assert.ok(
    markup.includes('data-testid="apps-entry-local_development:nimi.lab:dev-project-example-ai-config-open"'),
    'expected the AI pill to be an actionable button',
  );
  assert.ok(markup.includes('打开 AI 模型设置'), 'expected the AI pill open-settings hint');
});

test('Apps home hides non-actionable AI postures as ambient state', async () => {
  await initI18n();
  await changeLocale('zh');
  const cases = [
    { routePosture: 'unconfigured' as const, healthPosture: 'healthy' as const, intentCount: 0, total: 9, blockedCount: 0, localCount: 0, cloudCount: 0, issues: [] },
    { routePosture: 'partial-local' as const, healthPosture: 'healthy' as const, intentCount: 2, total: 9, blockedCount: 0, localCount: 2, cloudCount: 0, issues: [] },
    { routePosture: 'local' as const, healthPosture: 'healthy' as const, intentCount: 9, total: 9, blockedCount: 0, localCount: 9, cloudCount: 0, issues: [] },
  ];
  for (const aiConfigSummary of cases) {
    const markup = renderView(baseProps({
      projection: { status: 'loaded', entries: [{ ...entry(), aiConfigSummary }], catalogStatus: 'not-implemented', runtimeError: null },
    }));
    assert.equal(markup.includes('-ai-config-open"'), false, `no AI pill for ${aiConfigSummary.routePosture}/${aiConfigSummary.healthPosture}`);
  }
});

test('Apps home lists Apps with an available catalog update in their own section', async () => {
  await initI18n();
  await changeLocale('zh');
  const installed = installedRuntimeEntry();
  const catalog = catalogRuntimeEntry();
  const updatable: DesktopAppsEntry = {
    ...catalog,
    catalogTarget: { ...catalog.catalogTarget!, version: '1.1.0' },
    committedRelease: installed.committedRelease,
  };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [updatable], catalogStatus: 'loaded', runtimeError: null },
  }));
  assert.ok(markup.includes('data-testid="apps-home-updates"'), 'expected updates section');
  assert.ok(markup.includes('有更新'), 'expected updates section copy');
  assert.ok(markup.includes(`data-testid="apps-entry-${updatable.identity.entryKey}-update"`), 'expected the update action');
  const updatesMarkup = markup.slice(markup.indexOf('apps-home-updates'), markup.indexOf('apps-home-recent'));
  assert.ok(updatesMarkup.includes(`data-testid="apps-entry-${updatable.identity.entryKey}-update-version"`), 'expected the new version line under the name');
  assert.ok(updatesMarkup.includes('版本 1.1.0'), 'expected App Store style new-version copy');
  assert.equal(updatesMarkup.includes('-launch"'), false, 'update rows carry the single Update capsule');
  const current = renderView(baseProps({
    projection: { status: 'loaded', entries: [{ ...catalog, committedRelease: installed.committedRelease }], catalogStatus: 'loaded', runtimeError: null },
  }));
  assert.equal(current.includes('data-testid="apps-home-updates"'), false, 'no updates section when everything is current');
});

test('App artwork stays current in updates, attention sources, recent rows and details without changing release targets', async () => {
  await initI18n();
  await changeLocale('en');
  const catalog = catalogRuntimeEntry();
  const installed: DesktopAppsEntry = {
    ...installedRuntimeEntry({ phase: AppPackageJobPhase.FAILED, terminalResult: AppPackageTerminalResult.FAILED }),
    catalogTarget: { ...catalog.catalogTarget!, version: '1.1.0' },
    iconUrl: 'data:image/png;base64,installed',
  };
  const development: DesktopAppsEntry = {
    ...entry({ appId: installed.identity.appId }, 'failed'),
    iconUrl: 'data:image/png;base64,current',
  };
  // Also cover the latest artwork coming from a source that needs no attention.
  for (const dev of [development, { ...development, run: null }]) {
    const props = baseProps({ projection: {
      status: 'loaded', entries: [installed, dev], catalogStatus: 'loaded', runtimeError: null,
    } });
    const document = new JSDOM(renderView(props)).window.document;
    for (const section of ['attention', 'updates', 'recent']) {
      const images = document.querySelectorAll(`[data-testid="apps-home-${section}"] img`);
      assert.ok(images.length > 0, section);
      for (const image of images) assert.equal(image.getAttribute('src'), development.iconUrl, section);
    }
    assert.ok(document.querySelector(`[data-testid="apps-home-updates"] [data-testid="apps-entry-${installed.identity.entryKey}-update"]`));
    for (const source of [installed, dev]) {
      const detail = new JSDOM(renderView({ ...props, selectedEntryKey: source.identity.entryKey })).window.document;
      const images = detail.querySelectorAll('main img');
      assert.ok(images.length > 0);
      for (const image of images) assert.equal(image.getAttribute('src'), development.iconUrl);
    }
  }
  assert.equal(installed.iconUrl, 'data:image/png;base64,installed');
  assert.equal(installed.committedRelease?.version, '1.0.0');
});

test('Apps home renders the host-read project summary under the app title', async () => {
  await initI18n();
  await changeLocale('zh');
  const withSummary = {
    ...entry(),
    summary: '面向本地项目的示例 App，演示 Nimi 平台能力。',
  };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [withSummary], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(markup.includes('data-testid="apps-entry-local_development:nimi.lab:dev-project-example-summary"'), 'expected summary element');
  assert.ok(markup.includes('面向本地项目的示例 App，演示 Nimi 平台能力。'), 'expected summary copy under the title');
  const withoutSummary = renderView(baseProps());
  assert.equal(withoutSummary.includes('-summary"'), false, 'no summary element when the project has none');
});

test('Apps rail search renders a clear button only when the query is non-empty', async () => {
  await initI18n();
  await changeLocale('zh');
  const withQuery = renderView(baseProps({ searchQuery: 'lab' }));
  assert.ok(withQuery.includes('data-testid="apps-search-clear"'), 'expected rail clear button');
  assert.ok(withQuery.includes('清除搜索'), 'expected zh clear copy');
  const emptyQuery = renderView(baseProps({ searchQuery: '' }));
  assert.equal(emptyQuery.includes('data-testid="apps-search-clear"'), false, 'no rail clear button when empty');
  assert.equal(withQuery.includes('data-testid="apps-search-clear-library"'), false, 'no second search clear button');
});

test('Apps rail keeps search results keyboard reachable when the selected App is filtered out', async () => {
  await initI18n();
  const markup = renderView(baseProps({
    selectedEntryKey: ENTRIES[0]!.identity.entryKey,
    searchQuery: 'nimi.zhiyu',
  }));
  const rows = (markup.match(/<button\b[^>]*>/g) ?? []).filter((button) => button.includes('data-app-row'));
  assert.equal(rows.length, 1);
  assert.ok(rows[0]!.includes('data-testid="apps-rail-app-nimi.zhiyu"'));
  assert.ok(rows[0]!.includes('tabindex="0"'), 'the visible result must remain in the Tab order');
});

test('Apps home surfaces entries needing attention in their own section', async () => {
  await initI18n();
  await changeLocale('zh');
  const failed = entry({}, 'registration-unavailable');
  const healthy = entry({ selector: 'dev-project-zhiyu', appId: 'nimi.zhiyu', displayName: '织羽 Zhiyu' });
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [failed, healthy], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(markup.includes('data-testid="apps-home-attention"'), 'expected attention section');
  assert.ok(markup.includes('需处理'), 'expected attention section copy');
  const calm = renderView(baseProps({
    projection: { status: 'loaded', entries: [healthy], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.equal(calm.includes('data-testid="apps-home-attention"'), false, 'attention section hidden when nothing needs it');
});

test('Apps detail mode renders the header, tabs, and overview', async () => {
  await initI18n();
  await changeLocale('zh');
  const markup = renderView(baseProps({ selectedEntryKey: 'local_development:nimi.lab:dev-project-example' }));
  assert.ok(markup.includes('data-testid="apps-detail-body"'), 'expected detail body');
  assert.ok(markup.includes('data-testid="apps-detail-title"'), 'expected detail title');
  assert.ok(markup.includes('Nimi Lab'), 'expected detail name');
  assert.ok(markup.includes('返回应用库'), 'expected back-to-library copy');
  assert.ok(markup.includes('概览'), 'expected overview tab');
  assert.equal(markup.includes('关于此 App'), false, 'the about heading uses the App name');
  assert.ok(markup.includes('data-testid="apps-about-section"'), 'expected the about section in the overview tab');
  assert.ok(markup.includes('关于 Nimi Lab'), 'expected the named about heading');
  assert.ok(markup.includes('已注册到当前 Nimi 的本地开发 App。'), 'about section falls back to the local summary copy when the project has none');
  assert.equal(markup.includes('开发者</dt>'), false, 'local registration does not supply a developer');
  assert.equal(markup.includes('来源</dt>'), false, 'unreviewed sources do not add an about fact');
  assert.equal(markup.includes('版本</dt>'), false, 'missing versions do not add an about fact');
  assert.equal(markup.includes('未提供'), false, 'missing metadata has no placeholder');
  assert.ok(markup.includes('最近更新'), 'expected the last-updated fact');
  assert.ok(markup.includes('data-testid="apps-about-more"'), 'expected the more-info entry into the properties dialog');
  assert.ok(markup.includes('更多信息'), 'expected more-info copy');
  assert.equal(markup.includes('注册时间'), false, 'registered-at stays in the properties dialog, not the about strip');
  assert.equal(markup.includes('Shell 类型'), false, 'shell type stays in the properties dialog, not the info panel');
  assert.equal(markup.includes('data-app-access-feature'), false, 'access features live in the Nimi Access tab, not the overview');
  assert.equal(markup.includes('Realm 数据'), false, 'access feature copy stays in the Nimi Access tab');
  assert.equal(markup.includes('AI 运行时'), false, 'runtime access is not an overview feature');
  assert.ok(markup.includes('data-testid="apps-documents-section"'), 'expected the documents section');
  assert.equal(markup.includes('应用文档'), false, 'overview content needs no extra document heading');
  assert.equal(markup.includes('>README<'), false, 'overview content needs no README kind tag');
  assert.ok(markup.includes('data-testid="apps-readme-loading"'), 'README renders in the overview tab');
  assert.equal(markup.includes('开发排查'), false, 'no developer-diagnostics copy in the overview README');
  assert.equal(markup.includes('data-testid="apps-detail-properties"'), false, 'properties action lives in the overflow menu, not next to launch');
  assert.ok(markup.includes('data-testid="apps-detail-more"'), 'expected the overflow menu carrying the properties action');
  assert.equal(markup.includes('开发者信息'), false, 'developer info lives behind the properties dialog, not a tab');
  assert.ok(markup.includes('data-testid="apps-detail-launch"'), 'expected primary launch action');
  assert.equal(markup.includes('-installed-version"'), false, 'local-development detail has no package state');
  assert.ok(markup.includes('data-testid="apps-sidebar"'), 'expected permanent rail');
  assert.ok(markup.includes('data-testid="apps-rail-app-nimi.zhiyu"'), 'expected rail rows');
});

test('Apps detail header carries the host-read project summary as the tagline', async () => {
  await initI18n();
  await changeLocale('zh');
  const withSummary = {
    ...entry(),
    summary: '面向本地项目的示例 App，演示 Nimi 平台能力。',
  };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [withSummary], catalogStatus: 'not-implemented', runtimeError: null },
    selectedEntryKey: withSummary.identity.entryKey,
  }));
  assert.ok(markup.includes('data-testid="apps-detail-summary"'), 'expected the header tagline element');
  assert.ok(markup.includes('面向本地项目的示例 App，演示 Nimi 平台能力。'), 'expected summary copy in the header');
  assert.equal(markup.includes('已注册到当前 Nimi 的本地开发 App。'), false, 'no fallback about copy when the project provides a summary');
});

test('Apps detail lists the other sources of the same App', async () => {
  await initI18n();
  await changeLocale('zh');
  const entries = [entry(), verifiedLabEntry()];
  const devDetail = renderView(baseProps({
    projection: { status: 'loaded', entries, catalogStatus: 'not-implemented', runtimeError: null },
    selectedEntryKey: 'local_development:nimi.lab:dev-project-example',
  }));
  assert.ok(devDetail.includes('data-testid="apps-other-sources"'), 'expected the other-sources banner');
  assert.ok(devDetail.includes('其他来源'), 'expected the other-sources accessible label');
  assert.ok(devDetail.includes('线上版本已安装'), 'expected the registry-installed headline');
  assert.ok(!devDetail.includes('已通过 Registry 审核'), 'other sources omit the technical review sentence');
  assert.ok(devDetail.includes('data-testid="apps-source-entry-verified:nimi.lab"'), 'expected the installed source link');
  assert.ok(devDetail.includes('已安装 1.0.0'), 'expected the installed source version');
  const installedDetail = renderView(baseProps({
    projection: { status: 'loaded', entries, catalogStatus: 'not-implemented', runtimeError: null },
    selectedEntryKey: 'verified:nimi.lab',
  }));
  assert.ok(installedDetail.includes('已注册本地开发来源'), 'expected the local-development headline');
  assert.ok(installedDetail.includes('data-testid="apps-source-entry-local_development:nimi.lab:dev-project-example"'), 'expected the development source link');
  assert.ok(installedDetail.includes('data-testid="apps-remove-source-local_development:nimi.lab:dev-project-example"'));
  assert.ok(installedDetail.includes('注册时间'));
  assert.equal(devDetail.includes('data-testid="apps-remove-source-verified:nimi.lab"'), false);
  const single = renderView(baseProps({ selectedEntryKey: 'local_development:nimi.lab:dev-project-example' }));
  assert.equal(single.includes('data-testid="apps-other-sources"'), false, 'single-source Apps render no sources banner');
});

test('Apps home exposes public catalog search as not implemented without fabricated entries', async () => {
  await initI18n();
  await changeLocale('en');
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(markup.includes('data-testid="apps-catalog-unavailable"'));
  assert.ok(markup.includes('Public App catalog search is not implemented yet.'));
  assert.equal(markup.includes('Example Catalog App'), false, 'must not fabricate public catalog data');
  await changeLocale('zh');
});

test('Runtime committed version and cancelable package job render without enabling launch', async () => {
  await initI18n();
  await changeLocale('en');
  const installed = installedRuntimeEntry();
  const cardMarkup = renderView(baseProps({
    projection: { status: 'loaded', entries: [installed], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(cardMarkup.includes('Installed 1.0.0'));
  assert.ok(cardMarkup.includes('Downloading package · 50 B / 100 B'));
  assert.equal(cardMarkup.includes(`apps-entry-${installed.identity.entryKey}-launch`), false);

  const detailMarkup = renderView(baseProps({
    projection: { status: 'loaded', entries: [installed], catalogStatus: 'not-implemented', runtimeError: null },
    selectedEntryKey: installed.identity.entryKey,
  }));
  assert.ok(detailMarkup.includes('data-testid="apps-detail-more"'), 'cancel-job lives in the detail overflow menu');
  assert.equal(detailMarkup.includes('data-testid="apps-installed-launch"'), false);
  assert.equal(detailMarkup.includes(`apps-entry-${installed.identity.entryKey}-installed-version`), false, 'the detail header does not repeat the installed version');
  assert.ok(detailMarkup.includes('>Version</dt>'), 'the About band keeps the version fact');
  await changeLocale('zh');
});

test('installed App detail keeps action and Runtime lifecycle failures visible', async () => {
  await initI18n();
  await changeLocale('en');
  const installed = installedRuntimeEntry();
  const markup = renderView(baseProps({
    projection: {
      status: 'loaded',
      entries: [installed],
      catalogStatus: 'not-implemented',
      runtimeError: 'package lifecycle unavailable',
    },
    selectedEntryKey: installed.identity.entryKey,
    actionError: { message: 'This action did not complete.', detail: 'package job phase changed' },
  }));
  assert.ok(markup.includes('data-testid="apps-inventory-error"'));
  assert.ok(markup.includes('Couldn’t refresh installed app versions and installation progress.'));
  assert.ok(markup.includes('package lifecycle unavailable'), 'raw lifecycle reason stays in technical details');
  assert.ok(markup.includes('data-testid="apps-action-error"'));
  assert.ok(markup.includes('This action did not complete.'));
  assert.ok(markup.includes('package job phase changed'), 'raw action reason stays in technical details');
  await changeLocale('zh');
});

test('an unreadable catalog offers retry without marking installed Apps as failed', async () => {
  await initI18n();
  await changeLocale('en');
  const installed = installedRuntimeEntry();
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [installed], catalogStatus: 'unavailable', runtimeError: null },
  }));
  assert.ok(markup.includes('data-testid="apps-catalog-read-failed"'));
  assert.ok(markup.includes('temporarily unavailable.'));
  assert.ok(markup.includes('data-testid="apps-catalog-stale-retry"'));
  assert.ok(!markup.includes('data-testid="apps-inventory-error"'));
  assert.ok(!markup.includes('Catalog list failed'));
  await changeLocale('zh');
});

test('latest Runtime package failure stays visible on the App card', async () => {
  await initI18n();
  await changeLocale('en');
  const failed = installedRuntimeEntry({
    phase: AppPackageJobPhase.FAILED,
    terminalResult: AppPackageTerminalResult.FAILED,
    reasonCode: 'package-signature-invalid',
    cancelable: false,
  });
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [failed], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(markup.includes('Failed'));
  assert.ok(markup.includes('package-signature-invalid'));
  await changeLocale('zh');
});

test('active uninstall phases use the non-terminal Apps locale copy', async () => {
  await initI18n();
  const uninstalling = installedRuntimeEntry({
    kind: AppPackageJobKind.UNINSTALL,
    phase: AppPackageJobPhase.REMOVING_PACKAGE,
    progressBasis: AppPackageProgressBasis.INDETERMINATE,
    cancelable: false,
  });
  await changeLocale('en');
  assert.ok(renderView(baseProps({
    projection: { status: 'loaded', entries: [uninstalling], catalogStatus: 'not-implemented', runtimeError: null },
  })).includes('Uninstalling'));
  await changeLocale('zh');
  assert.ok(renderView(baseProps({
    projection: { status: 'loaded', entries: [uninstalling], catalogStatus: 'not-implemented', runtimeError: null },
  })).includes('正在卸载'));
});

test('Apps home surfaces a terminal launch failure instead of a silent stop', async () => {
  await initI18n();
  await changeLocale('zh');
  const failed = entry({}, 'registration-unavailable');
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [failed], catalogStatus: 'not-implemented', runtimeError: null },
  }));
  assert.ok(markup.includes('data-run-visual="failed"'), 'expected failed run visual');
  assert.ok(markup.includes('启动失败'), 'expected zh failed status copy');
  assert.ok(markup.includes('重试'), 'expected zh retry action copy for the failed row');
  assert.ok(!markup.includes('Apps.runState.'), 'no raw i18n keys');
});

function buttonTags(markup: string): string[] {
  return [...markup.matchAll(/<button\b[^>]*>/g)].map((match) => match[0]);
}

/** Markup of one home row, from its card root to the next card. */
function homeRowMarkup(markup: string, entryKey: string): string {
  const start = markup.indexOf(`data-testid="apps-entry-${entryKey}"`);
  assert.ok(start >= 0, `expected home row ${entryKey}`);
  const next = markup.indexOf('data-app-card', start + 1);
  return markup.slice(start, next < 0 ? undefined : next);
}

/** Spinner elements: Kit button spinners and spinning icons, one per element. */
function spinnerCount(markup: string): number {
  return [...markup.matchAll(/class="([^"]*)"/g)]
    .filter((match) => /\bnimi-action__spinner\b|\banimate-spin\b/.test(match[1]!)).length;
}

function installedRun(state: InstalledAppRun['state']): InstalledAppRun {
  return { launchSelector: [1], state, accessAvailable: state === 'running', accessReasonCode: '', message: '' };
}

test('installed focus refusal is readable beside its action while running and Access stay independent', async () => {
  await initI18n();
  const base = installedRuntimeEntry();
  const installed: DesktopAppsEntry = {
    ...base, packageJob: null, run: { ...installedRun('running'), message: 'native activation refused' },
  };
  const projection = { status: 'loaded' as const, catalogStatus: 'loaded' as const, runtimeError: null, entries: [installed] };
  const home = renderView(baseProps({ projection }));
  const detail = renderView(baseProps({ projection, selectedEntryKey: installed.identity.entryKey }));
  assert.match(home, /data-testid="apps-focus-failed"[^>]*><summary/);
  assert.match(detail, /data-testid="apps-focus-failed"/);
  assert.match(home, /data-run-visual="running"/);
  assert.match(home, /native activation refused/);
  assert.match(home, new RegExp(`apps-entry-${installed.identity.entryKey}-launch`));
  assert.doesNotMatch(home, /data-run-visual="failed"/);
  const recovered = renderView(baseProps({
    projection: { ...projection, entries: [{ ...installed, run: installedRun('running') }] },
  }));
  assert.doesNotMatch(recovered, /apps-focus-failed|native activation refused/);
});

test('An action locks only its own App while other Apps stay available', async () => {
  await initI18n();
  await changeLocale('en');
  const installed = { ...installedRuntimeEntry(), packageJob: null };
  const launching = ENTRIES[0]!;
  const props = baseProps({
    projection: { status: 'loaded', entries: [installed, ...ENTRIES, entry({ selector: 'fourth', appId: 'example.fourth' })], catalogStatus: 'not-implemented', runtimeError: null },
    pendingActions: [{ entryKey: launching.identity.entryKey, appId: launching.identity.appId, action: 'launch' }],
  });
  const home = renderView(props);
  const buttons = buttonTags(home);
  const launches = buttons.filter((button) => button.includes(`data-testid="apps-entry-${installed.identity.entryKey}-launch"`));
  assert.equal(launches.length, 1, 'installed App appears once on the merged home');
  assert.ok(!launches[0]!.includes(' disabled=""'), 'another App launching leaves this launch available');
  assert.ok(!launches[0]!.includes('aria-busy="true"'), 'other App is not launching');
  assert.ok(home.includes(`data-testid="apps-rail-app-${installed.identity.appId}"`), 'the rail row stays rendered');
  assert.ok(!home.includes(`data-testid="apps-rail-app-${installed.identity.appId}-launch"`), 'rail actions live in the row context menu, not a hover button');
  const starting = buttons.filter((button) => button.includes(`data-testid="apps-entry-${launching.identity.entryKey}-starting"`));
  assert.equal(starting.length, 1, 'the launching App shows its progress on its own button');
  assert.ok(starting[0]!.includes('aria-busy="true"'));
  const detail = renderView({ ...props, selectedEntryKey: installed.identity.entryKey });
  const detailLaunch = buttonTags(detail).find((button) => button.includes('data-testid="apps-installed-launch"'));
  assert.ok(detailLaunch && !detailLaunch.includes(' disabled=""'), 'another App stays launchable from its detail');

  // Install and update share the one confirmation intent, so one in flight
  // still locks every App.
  const installing = renderView({
    ...props,
    pendingActions: [{ entryKey: 'verified:example.other', appId: 'example.other', action: 'install' }],
  });
  const lockedLaunch = buttonTags(installing).find((button) => button.includes(`data-testid="apps-entry-${installed.identity.entryKey}-launch"`));
  assert.ok(lockedLaunch?.includes(' disabled=""'), 'an install in flight locks other Apps');
});

test('A launch shows its progress once, on the pressed button, and a stop never reads as 启动中', async () => {
  await initI18n();
  await changeLocale('zh');
  const base = { ...installedRuntimeEntry(), packageJob: null };
  for (const [state, transition, label] of [['launching', 'starting', '启动中'], ['stopping', 'stopping', '停止中']] as const) {
    const installed: DesktopAppsEntry = { ...base, run: installedRun(state) };
    const home = renderView(baseProps({
      projection: { status: 'loaded', entries: [installed], catalogStatus: 'not-implemented', runtimeError: null },
    }));
    const row = homeRowMarkup(home, installed.identity.entryKey);
    const progress = buttonTags(row).find((button) => button.includes(`data-testid="apps-entry-${installed.identity.entryKey}-${transition}"`));
    assert.ok(progress?.includes('aria-busy="true"'), `${state}: the row button carries the progress`);
    assert.ok(row.includes(`>${label}<`), `${state}: button reads ${label}`);
    assert.equal(row.includes('data-run-visual='), false, `${state}: the status line shows no run state meanwhile`);
    assert.equal(spinnerCount(row), 1, `${state}: exactly one spinner in the row`);
    assert.ok(row.includes('Nimi Access 不可用'), `${state}: access stays an independent fact`);
    assert.ok(home.includes(`data-rail-transition="${transition}"`), `${state}: the rail keeps its own compact indicator`);
    assert.equal(home.includes(`data-testid="apps-rail-app-${installed.identity.appId}-launch"`), false, `${state}: the rail keeps only its compact indicator`);

    const detail = renderView(baseProps({
      projection: { status: 'loaded', entries: [installed], catalogStatus: 'not-implemented', runtimeError: null },
      selectedEntryKey: installed.identity.entryKey,
    }));
    assert.ok(detail.includes(`data-testid="apps-installed-${transition}"`), `${state}: detail header button carries the progress`);
    assert.equal(detail.includes('data-run-visual='), false, `${state}: detail badge stays hidden meanwhile`);
  }

  const running: DesktopAppsEntry = { ...base, run: installedRun('running') };
  const settled = homeRowMarkup(renderView(baseProps({
    projection: { status: 'loaded', entries: [running], catalogStatus: 'not-implemented', runtimeError: null },
  })), running.identity.entryKey);
  assert.ok(settled.includes('data-run-visual="running"'), 'the settled state returns to the status line');
  assert.ok(settled.includes('显示窗口'), 'a running installed App offers focus');
  assert.equal(spinnerCount(settled), 0);
});

test('A pending launch shows 启动中 before the first owner poll and keeps the row height', async () => {
  await initI18n();
  await changeLocale('zh');
  const target = ENTRIES[0]!;
  const home = renderView(baseProps({
    pendingActions: [{ entryKey: target.identity.entryKey, appId: target.identity.appId, action: 'launch' }],
  }));
  const row = homeRowMarkup(home, target.identity.entryKey);
  assert.ok(row.includes('>启动中<'), 'the pressed button switches to 启动中 at once');
  assert.equal(row.includes('data-run-visual='), false, 'no 未运行 next to 启动中');
  assert.equal(spinnerCount(row), 1);
  assert.ok(row.includes('min-h-4'), 'the local-development status line keeps its height');
});

test('A local-development build shows 启动中 on the detail header without a second badge', async () => {
  await initI18n();
  await changeLocale('zh');
  const building = entry({}, 'building');
  const detail = renderView(baseProps({
    projection: { status: 'loaded', entries: [building], catalogStatus: 'not-implemented', runtimeError: null },
    selectedEntryKey: building.identity.entryKey,
  }));
  assert.ok(detail.includes('data-testid="apps-detail-starting"'), 'header shows 启动中');
  assert.ok(detail.includes('data-testid="apps-detail-stop"'), 'a pending build remains stoppable');
  assert.equal(detail.includes('data-run-visual='), false, 'no second 启动中 badge next to the title');
});

test('Apps home renders with resolved en copy after locale switch', async () => {
  await initI18n();
  await changeLocale('en');
  const markup = renderView(baseProps());
  assert.ok(markup.includes('App Center'), 'expected en page title');
  assert.ok(markup.includes('Add App'), 'expected en add-app action copy');
  assert.ok(markup.includes('placeholder="Search apps"'), 'expected compact en rail search placeholder');
  assert.ok(markup.includes('Recent Activity'), 'expected en recent section copy');
  assert.ok(markup.includes('All apps'), 'expected en filter copy');
  assert.equal(markup.includes('Not running'), false, 'stopped rows stay silent next to the launch action');
  assert.equal(markup.includes('All Apps'), false, 'no second all-apps list on home');
  await changeLocale('zh');
});

test('approved Catalog facts render an install intent without claiming certification', async () => {
  await initI18n();
  await changeLocale('en');
  const catalog = catalogRuntimeEntry();
  const cardMarkup = renderView(baseProps({
    projection: { status: 'loaded', entries: [catalog], catalogStatus: 'loaded', runtimeError: null },
  }));
  assert.equal(cardMarkup.includes(`data-testid="apps-entry-${catalog.identity.entryKey}-install"`), false);
  assert.equal(cardMarkup.includes('data-testid="apps-home-recent"'), false, 'uninstalled catalog apps stay out of Recent Activity');
  assert.ok(cardMarkup.includes('Example Catalog App'), 'the local catalog entry remains available in the library');
  assert.ok(!cardMarkup.includes('Registry approved'));
  assert.equal(cardMarkup.includes('Nimi certified'), false);

  const detailMarkup = renderView(baseProps({
    projection: { status: 'loaded', entries: [catalog], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: catalog.identity.entryKey,
  }));
  assert.match(detailMarkup, /<h1[^>]*data-testid="apps-detail-title"[^>]*>[^<]+<span[^>]*data-source-badge="verified"[^>]*aria-label="Reviewed"[^>]*><svg[\s\S]*?<\/svg><\/span><\/h1>/, 'the review icon belongs to the App heading without visible review text');
  assert.equal(detailMarkup.includes('data-testid="apps-catalog-approved"'), false);
  assert.equal(detailMarkup.includes('Approval and verification do not guarantee'), false);
  assert.ok(detailMarkup.includes('data-testid="apps-detail-install"'));
  assert.ok(detailMarkup.includes('@publisher'), 'the about strip keeps the Registry publisher as the developer');
  assert.equal(detailMarkup.includes('data-testid="apps-catalog-target-facts"'), false, 'registry facts leave the overview for the properties dialog');
  assert.equal(detailMarkup.includes('Online version'), false, 'the registry card title stays behind the properties dialog');
  assert.ok(detailMarkup.includes('Version</dt>'), 'the about section displays the source version');
  const about = JSDOM.fragment(detailMarkup).querySelector('[data-testid="apps-about-section"]');
  const license = Array.from(about?.querySelectorAll('dt') ?? []).find((fact) => fact.textContent === 'License');
  assert.equal(license?.nextElementSibling?.textContent?.trim(), 'MIT', 'the overview presents the declared license identifier');
  assert.equal(detailMarkup.includes('unsigned'), false, 'the signing posture stays behind the properties dialog');
  assert.equal(detailMarkup.includes('Expected size: 1–10 MiB'), false, 'storage disclosures stay behind the properties dialog');

  const blocked = catalogRuntimeEntry(true);
  const blockedMarkup = renderView(baseProps({
    projection: { status: 'loaded', entries: [blocked], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: blocked.identity.entryKey,
  }));
  assert.ok(blockedMarkup.includes('data-testid="apps-catalog-policy-blocked"'));
  assert.ok(blockedMarkup.includes('security-review-revoked'));
  assert.equal(blockedMarkup.includes('data-testid="apps-detail-install"'), false);
  await changeLocale('zh');
});

test('installed App detail summarizes capabilities and leaves technical Registry and release facts in properties', async () => {
  await initI18n();
  await changeLocale('en');
  const catalog = catalogRuntimeEntry();
  const installed = installedRuntimeEntry();
  const appInfo = {
    version: '1.0.0', displayName: 'Example Catalog App', summary: 'Summary', iconPngBase64: '',
    readmeMarkdown: '# How to use\n\nCreate things.', releaseNotesMarkdown: '', licenseIdentifier: 'MIT', licenseText: '',
    appAccess: ['runtime.consume'], capabilityContractRefs: ['text.generate'],
    storagePolicyKind: 'app-owned-os-storage',
    osStorageDisclosure: [{ pathPattern: '%LOCALAPPDATA%/Example', purpose: 'cache', expectedSizeBand: '1–10 MiB' }],
    author: 'Publisher', homepageUrl: 'https://example.com', supportUrl: 'https://example.com/support',
  } as AppPackageInfo;
  const entry: DesktopAppsEntry = { ...catalog, committedRelease: installed.committedRelease, appInfo };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [entry], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: entry.identity.entryKey,
  }));
  assert.ok(markup.includes('data-testid="apps-about-section"'), 'the installed overview keeps the shared about section');
  assert.equal(markup.includes('data-testid="apps-catalog-approved"'), false);
  assert.equal(markup.includes('Approval and verification do not guarantee'), false);
  assert.ok(markup.includes('About Example Catalog App'), 'expected the named about heading');
  assert.ok(markup.includes('Developer'), 'expected the developer fact');
  assert.ok(markup.includes('Publisher'), 'expected the declared author as the developer');
  assert.equal(markup.includes('Last updated'), false, 'local installation time is not an online update date');
  assert.ok(markup.includes('data-testid="apps-about-more"'), 'expected the more-info entry into the properties dialog');
  assert.ok(markup.includes('https://example.com/support'), 'expected the support link under the about strip');
  assert.ok(markup.includes('data-testid="apps-documents-section"'), 'expected the documents section');
  assert.ok(markup.includes('data-testid="apps-readme"'), 'README renders inline in the overview');
  assert.ok(markup.includes('Create things.'), 'expected the README content');
  assert.equal(markup.includes('runtime.consume'), false, 'app access leaves the overview for the Nimi Access tab');
  assert.equal(markup.includes('data-testid="apps-catalog-target-facts"'), false, 'registry facts leave the overview once installed');
  assert.equal(markup.includes('Online version'), false, 'the registry card title stays behind the properties dialog');
  assert.equal(markup.includes('release:example:1.0.0'), false, 'the release reference leaves the overview');
  const capabilities = JSDOM.fragment(markup).querySelector('[data-testid="apps-capabilities-card"]');
  assert.equal(capabilities?.querySelector('[title="text.generate"]')?.textContent, 'Text generation');
  assert.equal(markup.includes('%LOCALAPPDATA%/Example'), false, 'storage disclosures move to the properties dialog');
  await changeLocale('zh');
});


test('offline detail keeps attribution and approval depth of the installed version without a catalog', async () => {
  await initI18n();
  await changeLocale('en');
  const base = installedRuntimeEntry();
  const entry = {
    ...base, catalogTarget: null,
    committedRelease: {
      ...base.committedRelease!, productOrigin: 'open-source-adapted', admissionTrustTier: 'verified-partner',
      productUpstream: { name: 'Sample project', url: 'https://example.org/project' },
    },
  };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [entry], catalogStatus: 'unavailable', runtimeError: null },
    selectedEntryKey: entry.identity.entryKey,
  }));
  assert.equal(JSDOM.fragment(markup).querySelector('[data-testid="apps-detail-origin-badge"]')?.textContent, 'Open-Source Adapted');
  assert.match(markup, /Sample project/u);
  assert.match(markup, /Verified-partner admission review/u);
  await changeLocale('zh');
});

test('an installed App keeps a later Registry policy block visible as an independent fact', async () => {
  await initI18n();
  await changeLocale('en');
  const blocked = catalogRuntimeEntry(true);
  const installed = installedRuntimeEntry();
  const entry: DesktopAppsEntry = { ...blocked, committedRelease: installed.committedRelease };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [entry], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: entry.identity.entryKey,
  }));
  assert.ok(markup.includes('data-testid="apps-catalog-policy-blocked"'));
  assert.ok(markup.includes('security-review-revoked'));
  assert.ok(markup.includes('data-testid="apps-installed-access"'));
  assert.ok(!markup.includes('data-testid="apps-installed-launch"'));
  assert.equal(markup.includes('data-testid="apps-detail-install"'), false);
  await changeLocale('zh');
});

test('imported package details never claim Registry approval', async () => {
  await initI18n();
  await changeLocale('en');
  const installed = installedRuntimeEntry();
  const imported: DesktopAppsEntry = {
    ...installed,
    identity: { ...installed.identity, entryKey: 'user_imported:example.catalog-app', sourceClass: 'user_imported' },
    committedRelease: { ...installed.committedRelease!, sourceClass: AppPackageSourceClass.USER_IMPORTED },
    packageJob: null,
  };
  const markup = renderView(baseProps({
    projection: { status: 'loaded', entries: [imported], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: imported.identity.entryKey,
  }));
  assert.ok(markup.includes('Imported'));
  assert.ok(!markup.includes('Registry approved'));
  await changeLocale('zh');
});

test('installed denial remains visible without an online catalog, and an absent row differs from a suspension', async () => {
  await initI18n();
  await changeLocale('en');
  const base = installedRuntimeEntry();
  for (const reasonCode of [ReasonCode.APP_CATALOG_ROW_ABSENT, ReasonCode.APP_PACKAGE_POLICY_BLOCKED]) {
    const entry = {
      ...base, catalogTarget: null,
      committedRelease: {
        ...base.committedRelease!, policyDenial: { reasonCode, reason: 'publisher-suspended', revision: '8' },
      },
    };
    const markup = renderView(baseProps({
      projection: { status: 'loaded', entries: [entry], catalogStatus: 'unavailable', runtimeError: null },
      selectedEntryKey: entry.identity.entryKey,
    }));
    assert.doesNotMatch(markup, /data-testid="apps-installed-launch"/);
    assert.match(markup, /data-testid="apps-about-more"/);
    const reason = JSDOM.fragment(markup).querySelector('[data-testid="apps-catalog-policy-blocked"]')?.textContent;
    assert.match(reason ?? '', reasonCode === ReasonCode.APP_CATALOG_ROW_ABSENT ? /no longer in the desktop catalog/ : /publisher-suspended/);
  }
  await changeLocale('zh');
});

test('policy-blocked Catalog-only rows are hidden from the ordinary discovery view but installed blocked Apps keep the reason without the revision', async () => {
  await initI18n();
  await changeLocale('en');
  const hidden = catalogRuntimeEntry(true);
  const hiddenEntry: DesktopAppsEntry = {
    ...hidden,
    identity: { ...hidden.identity, entryKey: 'verified:publisher.hidden', appId: 'publisher.hidden', displayName: 'Hidden Blocked App' },
    catalogTarget: { ...hidden.catalogTarget!, appId: 'publisher.hidden', displayName: 'Hidden Blocked App', policyReason: 'v1.0.0 declares content_descriptors as empty; the App provides gambling content' },
  };
  const visible = catalogRuntimeEntry();
  const installedBlocked: DesktopAppsEntry = {
    ...catalogRuntimeEntry(true),
    identity: { ...visible.identity, entryKey: 'verified:publisher.installed-blocked', appId: 'publisher.installed-blocked', displayName: 'Installed Blocked App' },
    catalogTarget: { ...catalogRuntimeEntry(true).catalogTarget!, appId: 'publisher.installed-blocked', displayName: 'Installed Blocked App' },
    committedRelease: { ...installedRuntimeEntry().committedRelease!, appId: 'publisher.installed-blocked' },
  };
  const home = renderView(baseProps({
    projection: { status: 'loaded', entries: [hiddenEntry, visible, installedBlocked], catalogStatus: 'loaded', runtimeError: null },
  }));
  assert.equal(home.includes('Hidden Blocked App'), false, 'a blocked Catalog-only row is not discoverable');
  assert.ok(home.includes('Example Catalog App'), 'an unblocked Catalog row stays discoverable');
  assert.ok(home.includes('Installed Blocked App'), 'an installed App keeps its row even while blocked');

  const detail = renderView(baseProps({
    projection: { status: 'loaded', entries: [hiddenEntry, visible, installedBlocked], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: installedBlocked.identity.entryKey,
  }));
  assert.ok(detail.includes('data-testid="apps-catalog-policy-blocked"'));
  assert.ok(detail.includes('blocked by the current Registry policy: security-review-revoked'), 'the reason is the primary message');
  assert.equal(/policy \(revision 7\)|revision 7\)/u.test(detail), false, 'the revision leaves the primary message for technical details');
  await changeLocale('zh');
});

test('App detail shows the publisher safety declaration or its undeclared state without a certification claim', async () => {
  await initI18n();
  await changeLocale('en');
  const undeclared = catalogRuntimeEntry();
  const undeclaredMarkup = renderView(baseProps({
    projection: { status: 'loaded', entries: [undeclared], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: undeclared.identity.entryKey,
  }));
  assert.ok(undeclaredMarkup.includes('data-testid="apps-detail-safety-overview"'));
  assert.ok(undeclaredMarkup.includes('data-declared="false"'));
  assert.ok(undeclaredMarkup.includes('has not declared audience, content, AI output or data facts'));
  assert.ok(undeclaredMarkup.includes('data-testid="apps-detail-install"'), 'an undeclared Catalog target stays installable');

  const declared: DesktopAppsEntry = {
    ...undeclared,
    catalogTarget: {
      ...undeclared.catalogTarget!,
      safetyDeclaration: {
        intendedAudience: 'teen', contentDescriptors: ['violence'], aiDirectInteraction: true, aiInteractionNotice: 'absent', aiRiskFeatures: [], aiSubjectNotice: 'not-applicable',
        aiOutputs: [{ modality: 'image', exposure: 'publishable', publicationControl: 'user-confirmed', inProductNotice: 'present', exportVisibleMarking: 'absent', machineReadableMarking: 'absent' }],
        publisherDirectExternalNetwork: false, telemetry: [], thirdPartyAccount: 'none', userContentSharing: 'none', commercialFeatures: [], sensitiveDataCategories: [], highImpactDecisionUses: [],
      },
    },
  };
  const declaredMarkup = renderView(baseProps({
    projection: { status: 'loaded', entries: [declared], catalogStatus: 'loaded', runtimeError: null },
    selectedEntryKey: declared.identity.entryKey,
  }));
  assert.ok(declaredMarkup.includes('data-declared="true"'));
  assert.ok(declaredMarkup.includes('data-declaration-source="registry"'));
  assert.ok(declaredMarkup.includes('Teens'));
  assert.ok(declaredMarkup.includes('Violence'));
  assert.ok(declaredMarkup.includes('Images (can be published from the App)'));
  assert.ok(declaredMarkup.includes('Nimi does not certify these statements'));
  await changeLocale('zh');
});

test('Apps rail splits bright installed/dev apps above muted catalog apps and toggles Installed only filter', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  const values: Record<string, unknown> = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver ?? ResizeObserverStub,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of Object.getOwnPropertyNames(dom.window)) {
    if (/^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in values)) {
      values[name] = (dom.window as unknown as Record<string, unknown>)[name];
    }
  }
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { createRoot } = await import('react-dom/client');
  await initI18n();
  await changeLocale('en');
  const devApp = entry({ appId: 'nimi.lab', displayName: 'Nimi Lab', updatedAtUnixMs: 1_000 });
  const catalogApp: DesktopAppsEntry = {
    ...catalogRuntimeEntry(),
    identity: {
      entryKey: 'verified:example.catalog-app',
      appId: 'example.catalog-app',
      sourceClass: 'verified',
      displayName: 'Example Catalog App',
      updatedAtUnixMs: 9_999_999_999,
    },
  };
  const props = baseProps({
    projection: { status: 'loaded', entries: [catalogApp, devApp], catalogStatus: 'loaded', runtimeError: null },
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore();
  try {
    await act(async () => root.render(<AppStoreProvider store={store}><TooltipProvider><AppsPanelView {...props} /></TooltipProvider></AppStoreProvider>));
    const document = dom.window.document;
    const installedSection = document.querySelector('[data-testid="apps-rail-installed-section"]');
    const catalogSection = document.querySelector('[data-testid="apps-rail-catalog-section"]');
    assert.ok(installedSection, 'installed section renders in default view');
    assert.ok(catalogSection, 'catalog section renders below installed section');
    const railRows = [...document.querySelectorAll<HTMLButtonElement>('[data-app-rail-list] [data-app-row]')];
    assert.deepEqual(
      railRows.map((row) => row.getAttribute('data-testid')),
      ['apps-rail-app-nimi.lab', 'apps-rail-app-example.catalog-app'],
      'installed/local-dev apps sort above uninstalled catalog rows regardless of timestamp',
    );
    assert.equal(railRows[0]!.innerHTML.includes('opacity-60'), false, 'installed row stays bright');
    assert.equal(railRows[1]!.innerHTML.includes('opacity-60'), true, 'uninstalled catalog row stays muted');

    const recentSection = document.querySelector('[data-testid="apps-home-recent"]');
    assert.ok(recentSection, 'Recent Activity renders for installed/local-dev apps');
    assert.equal(recentSection.textContent?.includes('Nimi Lab'), true);
    assert.equal(recentSection.textContent?.includes('Example Catalog App'), false, 'Recent Activity excludes uninstalled catalog apps');

    const installedToggle = document.querySelector<HTMLButtonElement>('[data-testid="apps-filter-installed-toggle"]');
    assert.ok(installedToggle, '1-click Installed only toggle exists in rail search bar');
    assert.equal(installedToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(installedToggle.getAttribute('aria-label'), 'Installed only');

    await act(async () => installedToggle.click());
    assert.equal(installedToggle.getAttribute('aria-pressed'), 'true');
    const filteredRows = [...document.querySelectorAll<HTMLButtonElement>('[data-app-rail-list] [data-app-row]')];
    assert.deepEqual(
      filteredRows.map((row) => row.getAttribute('data-testid')),
      ['apps-rail-app-nimi.lab'],
      'Installed only toggle hides uninstalled catalog rows immediately',
    );

    await act(async () => installedToggle.click());
    assert.equal(installedToggle.getAttribute('aria-pressed'), 'false');
    const restoredRows = [...document.querySelectorAll<HTMLButtonElement>('[data-app-rail-list] [data-app-row]')];
    assert.deepEqual(
      restoredRows.map((row) => row.getAttribute('data-testid')),
      ['apps-rail-app-nimi.lab', 'apps-rail-app-example.catalog-app'],
      'toggling off restores catalog rows',
    );
  } finally {
    await act(async () => root.unmount());
    store.navigation.dispose();
    await changeLocale('zh');
    await new Promise((resolve) => setTimeout(resolve, 50));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('Home Dock disambiguates matching names and Quick Jump presents only registered Apps', async () => {
  const { buildHomeRecentAppsDock } = await import('../src/shell/renderer/features/home/home-recent-apps-model.js');
  const { HomeAppsWorkbench } = await import('../src/shell/renderer/features/home/home-apps-workbench.js');
  const { buildHomeQuickJumpItems } = await import('../src/shell/renderer/features/home/home-quick-jump-modal.js');
  const { i18n } = await import('../src/shell/renderer/i18n/index.js');

  await initI18n();
  await changeLocale('en');
  const devZhiyu = entry({ selector: 'dev-project-zhiyu', appId: 'nimi.zhiyu', displayName: '织羽' }, 'running');
  const devHarness = entry({ selector: 'dev-project-harness', appId: 'nimi.harness', displayName: '织羽' });

  const dock = buildHomeRecentAppsDock({
    entries: [devZhiyu, devHarness],
    timestamps: {},
  });
  const devZhiyuItem = dock.items.find((item) => item.group.appId === 'nimi.zhiyu');
  assert.ok(devZhiyuItem);
  assert.equal(devZhiyuItem.disambiguator, 'DEV', 'duplicate names show the real source');

  const dockMarkup = renderToStaticMarkup(
    <TooltipProvider>
      <HomeAppsWorkbench
        focusGeneration="gen-1"
        entries={[devZhiyu, devHarness]}
        iconUrls={new Map()}
        loading={false}
        unavailable={false}
        onOpenAllApps={() => {}}
        onOpenApp={() => {}}
      />
    </TooltipProvider>,
  );
  assert.ok(dockMarkup.includes('data-testid="home-app-dev-badge:nimi.zhiyu"'), 'local-dev Zhiyu dock icon renders DEV badge');
  assert.ok(dockMarkup.includes('>DEV<'), 'DEV badge text is rendered clearly');
  assert.ok(dockMarkup.includes('aria-label="织羽 · DEV · Running · Focus"'), 'local-dev Zhiyu dock tooltip/aria-label includes DEV disambiguator');

  const quickJump = buildHomeQuickJumpItems({
    t: i18n.t.bind(i18n),
    apps: [devZhiyu, devHarness],
    partners: [],
    actions: {
      onOpenApp: () => {},
      onOpenPartner: () => {},
      onOpenCapability: () => {},
      onOpenExplore: () => {},
      onOpenApps: () => {},
      onOpenModelLibrary: () => {},
      onOpenAIProfiles: () => {},
      onOpenCloud: () => {},
      onOpenConnections: () => {},
      onOpenIntegrations: () => {},
      onOpenDownloads: () => {},
      onOpenAIActivity: () => {},
      onOpenTroubleshooting: () => {},
      onOpenDataStorage: () => {},
    },
  });
  const harnessQuickJump = quickJump.find((item) => item.id === 'app:nimi.harness');
  assert.equal(quickJump.filter(item => item.group === 'apps').length, 2);
  assert.equal(harnessQuickJump?.badge, 'DEV', 'local-dev app renders DEV badge in Quick Jump');
  await changeLocale('zh');
});

test('Apps home attention surfaces blocked External routes and links to External Executors or App AI config', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  const values = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement, HTMLFormElement: dom.window.HTMLFormElement, Element: dom.window.Element,
    Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  await initI18n();

  const disabledExternalApp: DesktopAppsEntry = {
    ...entry({ selector: 'dev-lab', appId: 'nimi.lab', displayName: 'Nimi Lab' }),
    aiConfigSummary: {
      routePosture: 'partial-external',
      healthPosture: 'blocked',
      intentCount: 1,
      total: 21,
      blockedCount: 1,
      localCount: 0,
      cloudCount: 0,
      externalCount: 1,
      issues: [{
        capabilityContract: 'image.generate',
        route: 'external',
        reasons: ['AI_CONNECTOR_DISABLED'],
        executorRef: 'ext_comfy_lan',
      }],
    },
  };
  const deletedExternalApp: DesktopAppsEntry = {
    ...entry({ selector: 'dev-zhiyu', appId: 'nimi.zhiyu', displayName: 'Zhiyu' }),
    aiConfigSummary: {
      routePosture: 'partial-external',
      healthPosture: 'blocked',
      intentCount: 1,
      total: 21,
      blockedCount: 1,
      localCount: 0,
      cloudCount: 0,
      externalCount: 1,
      issues: [{
        capabilityContract: 'text.generate',
        route: 'external',
        reasons: ['AI_CONNECTOR_NOT_FOUND'],
        executorRef: 'ext_removed',
      }],
    },
  };

  const actions: Array<{ entryKey: string; action: string }> = [];
  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore();
  try {
    await act(async () => changeLocale('en'));
    await act(async () => {
      root.render(
        <AppStoreProvider store={store}>
          <TooltipProvider>
            <AppsPanelView
              {...baseProps({
                projection: {
                  status: 'loaded',
                  entries: [disabledExternalApp, deletedExternalApp],
                  catalogStatus: 'not-implemented',
                  runtimeError: null,
                },
                onCardAction: (entryKey, action) => { actions.push({ entryKey, action }); },
              })}
            />
          </TooltipProvider>
        </AppStoreProvider>,
      );
    });

    const disabledItem = dom.window.document.querySelector('[data-testid="apps-external-issue:nimi.lab:image.generate"]');
    assert.ok(disabledItem, 'disabled External executor issue must render in attention choices');
    assert.match(disabledItem.textContent ?? '', /disabled or missing credentials/i);

    const deletedItem = dom.window.document.querySelector('[data-testid="apps-external-issue:nimi.zhiyu:text.generate"]');
    assert.ok(deletedItem, 'missing External executor issue must render in attention choices');
    assert.match(deletedItem.textContent ?? '', /Review the external executor and target/i);

    const manageDisabledBtn = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="apps-external-manage:nimi.lab:image.generate"]');
    assert.ok(manageDisabledBtn);
    await act(async () => manageDisabledBtn.click());
    assert.deepEqual(store.navigation.getSnapshot().current.destination, {
      id: 'runtime',
      runtime: { page: 'externalExecutors', executorId: 'ext_comfy_lan' },
    });

    const manageDeletedBtn = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="apps-external-manage:nimi.zhiyu:text.generate"]');
    assert.ok(manageDeletedBtn);
    await act(async () => manageDeletedBtn.click());
    assert.deepEqual(store.navigation.getSnapshot().current.destination, {
      id: 'runtime',
      runtime: { page: 'externalExecutors' },
    });

    const reviewBtn = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="apps-external-review:nimi.lab:image.generate"]');
    assert.ok(reviewBtn);
    await act(async () => reviewBtn.click());
    assert.deepEqual(actions, [{ entryKey: disabledExternalApp.identity.entryKey, action: 'open-ai-config' }]);

    await act(async () => changeLocale('zh'));
    assert.match(
      dom.window.document.querySelector('[data-testid="apps-external-issue:nimi.lab:image.generate"]')?.textContent ?? '',
      /外部执行器/,
    );
  } finally {
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous.entries()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    await changeLocale('zh');
  }
});

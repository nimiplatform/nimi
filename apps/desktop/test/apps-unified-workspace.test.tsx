import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { TooltipProvider } from '@nimiplatform/kit/ui';
import {
  AppPackageJobKind,
  AppPackageJobPhase,
  AppPackageProgressBasis,
  AppPackageSourceClass,
  AppPackageTerminalResult,
  type AppPackageJob,
  type ApprovedAppCatalogTarget,
  type CommittedAppRelease,
} from '@nimiplatform/sdk/runtime/wire-types';
import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import type { StorefrontCard, StorefrontDetail, StorefrontHome } from '@nimiplatform/storefront-ui/core';
import { AppStoreProvider } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';
import { validateHomeDestination } from '../src/shell/renderer/app-shell/providers/home-navigation.js';
import { changeLocale, initI18n } from '../src/shell/renderer/i18n/index.js';
import { AppsPanelView, type AppsPanelViewProps } from '../src/shell/renderer/features/apps/apps-panel-view.js';
import { AppsDetailView } from '../src/shell/renderer/features/apps/apps-detail-view.js';
import {
  buildAppsCatalogReturnDestination,
  buildAppsSearchDestination,
  isAppsCatalogListingDestination,
  navigateBackToAppsCatalog,
} from '../src/shell/renderer/features/apps/apps-catalog-navigation.js';
import { DevelopmentStorefrontPage } from '../src/shell/renderer/features/apps/store/apps-dev-storefront-preview.js';
import { StoreDetail } from '../src/shell/renderer/features/apps/store/apps-store-detail.js';
import type { UnifiedDirectoryState } from '../src/shell/renderer/features/apps/store/apps-store-view.js';
import { AppsUnifiedRail } from '../src/shell/renderer/features/apps/store/apps-unified-rail.js';
import { resolveUnifiedAppResults } from '../src/shell/renderer/features/apps/store/apps-unified-results.js';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection.js';
import {
  resolveProductDesktopTarget,
  resolveUnifiedAppStatus,
} from '../src/shell/renderer/features/apps/apps-unified-model.js';
import type { LocalDevelopmentStorefrontPreview } from '../src/shell/renderer/features/local-development/local-development-bridge.js';

(globalThis as { React?: typeof React; IS_REACT_ACT_ENVIRONMENT?: boolean }).React = React;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REVISION = 'b'.repeat(64);
const SHA_1 = '1'.repeat(64);
const SHA_2 = '2'.repeat(64);
const SHA_3 = '3'.repeat(64);
const SHA_4 = '4'.repeat(64);
const SHA_5 = '5'.repeat(64);

function makeProduct(overrides: Partial<StorefrontCard> & { app_id: string; slug: string; display_name: string }): StorefrontCard {
  const { app_id, slug, display_name, ...rest } = overrides;
  return {
    app_id,
    slug,
    publisher_id: 'nimi-official',
    display_name,
    names: { en: display_name, zh: display_name },
    taglines: { en: `${display_name} tagline`, zh: `${display_name} 标语` },
    summaries: { en: `${display_name} summary`, zh: `${display_name} 简介` },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: { name: 'Upstream Repo', url: 'https://github.com/example/upstream' },
    distribution_modes: ['desktop'],
    bundled_target: null,
    pc_targets: ['windows-x86_64'],
    pc_target_releases: {
      'windows-x86_64': { version: '1.0.0', size: 12_582_912, os: 'windows', arch: 'x86_64' },
    },
    displayed_version: '1.0.0',
    web: null,
    capabilities: [],
    primary_genre: 'lifestyle',
    secondary_genres: [],
    tag_ids: ['local-first'],
    accent_color: '#2563EB',
    surface_tone: 'dark',
    active_revision: 1,
    published_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
    blocked: false,
    media: {
      icon: {
        alt: { en: display_name, zh: display_name },
        default: { url: `https://media.nimi.ai/${app_id}/${SHA_1}.png`, width: 512, height: 512, media_type: 'image/png' },
      },
      capsule_wide: {
        alt: { en: display_name, zh: display_name },
        default: { url: `https://media.nimi.ai/${app_id}/${SHA_2}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
      },
      hero_banner: {
        alt: { en: display_name, zh: display_name },
        default: { url: `https://media.nimi.ai/${app_id}/${SHA_3}.webp`, width: 1920, height: 820, media_type: 'image/webp' },
      },
    },
    license: 'MIT',
    repository: `https://github.com/nimiplatform/${slug}`,
    safety_summary: { version: '1.0.0', declared: true },
    ...rest,
  };
}

function makeDetail(card: StorefrontCard, extra: Partial<StorefrontDetail> = {}): StorefrontDetail {
  return {
    ...card,
    schema_version: 2,
    detail_status: 'published',
    publisher: {
      publisher_id: 'nimi-official',
      display_name: { en: 'Nimi', zh: 'Nimi 官方' },
      website_url: 'https://nimi.ai',
      support_url: 'https://nimi.ai/support',
      verification_tier: 'first-party',
    },
    storefront: {
      app_id: card.app_id,
      rev: 1,
      default_locale: 'zh',
      primary_genre: card.primary_genre ?? 'lifestyle',
      secondary_genres: [],
      tag_ids: card.tag_ids,
      accent_color: card.accent_color ?? '#2563EB',
      surface_tone: 'dark',
      locales: {
        zh: { display_name: card.display_name, tagline: '中文标语', summary: '中文简介', introduction_markdown: '# 介绍', highlights: [] },
        en: { display_name: card.display_name, tagline: 'English tagline', summary: 'English summary', introduction_markdown: '# Intro', highlights: [] },
      },
      media: {
        ...card.media!,
        showcase: [
          {
            id: 'shot-1',
            kind: 'poster',
            target_carrier: 'desktop',
            is_fictional_sample: false,
            title: { en: 'Shot 1', zh: '画面 1' },
            caption: { en: 'Caption 1', zh: '说明 1' },
            alt: { en: 'Alt 1', zh: '图 1' },
            default: { url: `https://media.nimi.ai/${card.app_id}/${SHA_4}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
          },
          {
            id: 'shot-2',
            kind: 'poster',
            target_carrier: 'hosted-web',
            is_fictional_sample: false,
            title: { en: 'Shot 2', zh: '画面 2' },
            caption: { en: 'Caption 2', zh: '说明 2' },
            alt: { en: 'Alt 2', zh: '图 2' },
            default: { url: `https://media.nimi.ai/${card.app_id}/${SHA_5}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
          },
        ],
      },
    },
    technical: null,
    ...extra,
  };
}

function makeHome(): StorefrontHome {
  return {
    schema_version: 2,
    revision: REVISION,
    taxonomy: {
      genres: [
        {
          id: 'lifestyle',
          slug: 'lifestyle',
          label: { en: 'Lifestyle', zh: '生活' },
          description: { en: 'Daily life', zh: '生活应用' },
          icon_token: 'heart',
          display_order: 1,
        },
        {
          id: 'developer-tools',
          slug: 'developer-tools',
          label: { en: 'Developer Tools', zh: '开发工具' },
          description: { en: 'Tools', zh: '工具' },
          icon_token: 'code',
          display_order: 2,
        },
      ],
      tags: [],
    },
    hero_spotlight: [],
    shelves: [],
  };
}

function makeEntry(overrides: {
  appId: string;
  sourceClass?: 'verified' | 'user_imported' | 'local_development';
  displayName?: string;
  committedRelease?: Partial<CommittedAppRelease> | null;
  catalogTarget?: Partial<ApprovedAppCatalogTarget> | null;
  packageJob?: Partial<AppPackageJob> | null;
}): DesktopAppsEntry {
  const sourceClass = overrides.sourceClass ?? 'verified';
  const entryKey = sourceClass === 'local_development'
    ? `local_development:${overrides.appId}:dev-project-1`
    : `${sourceClass}:${overrides.appId}`;
  const committedRelease: CommittedAppRelease | null = overrides.committedRelease === null
    ? null
    : overrides.committedRelease
      ? {
          appId: overrides.appId,
          sourceClass: sourceClass === 'user_imported' ? AppPackageSourceClass.USER_IMPORTED : AppPackageSourceClass.VERIFIED,
          version: '1.0.0',
          releaseRef: `release:${overrides.appId}:1.0.0`,
          launchSelector: new Uint8Array([1]),
          committedAt: { seconds: '1788134400', nanos: 0 },
          appAccess: [],
          programFilesMissing: false,
          ...overrides.committedRelease,
        }
      : null;
  const catalogTarget: ApprovedAppCatalogTarget | null = overrides.catalogTarget
    ? {
        appId: overrides.appId,
        displayName: overrides.displayName ?? overrides.appId,
        version: '1.0.0',
        releaseRef: `release:${overrides.appId}:1.0.0`,
        targetId: 'windows-x86_64',
        os: 'windows',
        arch: 'x86_64',
        assetName: 'app.nimiapp',
        assetSize: '12582912',
        executionProfileRef: 'nimi-electron-v1',
        publisherGithubNamespace: 'nimiplatform',
        sourceRepository: `https://github.com/nimiplatform/${overrides.appId}`,
        sourceLicenseSpdxExpression: 'MIT',
        approvedTargetSelector: new Uint8Array([9]),
        policyBlocked: false,
        policyReason: '',
        policyRevision: '1',
        appAccess: [],
        capabilityContractRefs: [],
        windowsCodeSigning: 'unsigned',
        macosNotarization: 'unknown',
        observedSigningSubject: '',
        ...overrides.catalogTarget,
      }
    : null;
  const packageJob: AppPackageJob | null = overrides.packageJob
    ? {
        jobId: new Uint8Array([7]),
        appId: overrides.appId,
        sourceClass: sourceClass === 'user_imported' ? AppPackageSourceClass.USER_IMPORTED : AppPackageSourceClass.VERIFIED,
        kind: AppPackageJobKind.INSTALL,
        targetRef: `release:${overrides.appId}:1.0.0`,
        phase: AppPackageJobPhase.DOWNLOADING,
        progressBasis: AppPackageProgressBasis.BYTES,
        bytesCompleted: '512000',
        bytesTotal: '1024000',
        stepsCompleted: '0',
        terminalResult: AppPackageTerminalResult.UNSPECIFIED,
        reasonCode: '',
        cancelable: true,
        ...overrides.packageJob,
      }
    : null;
  return {
    identity: {
      entryKey,
      appId: overrides.appId,
      sourceClass,
      displayName: overrides.displayName ?? overrides.appId,
      updatedAtUnixMs: 1_788_134_400_000,
    },
    catalogTarget,
    localDevelopment: sourceClass === 'local_development'
      ? {
          selector: 'dev-project-1',
          appId: overrides.appId,
          displayName: overrides.displayName ?? overrides.appId,
          canonicalProjectRoot: '/projects/demo',
          shell: 'electron',
          appAccess: [],
          aiConfigAllowedRoutes: ['local', 'cloud'],
          capabilityContractRefs: [],
          sourceGeneration: 1,
          declarationGeneration: 1,
          registeredAtUnixMs: 1_721_000_000_000,
          updatedAtUnixMs: 1_722_000_000_000,
        }
      : null,
    committedRelease,
    packageJob,
    run: null,
    aiConfigSummary: null,
    iconUrl: null,
    summary: null,
  };
}

function withDom(run: (dom: JSDOM) => Promise<void>): Promise<void> {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
  });
  Object.assign(dom.window, {
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  });
  const keys = ['window', 'document', 'Element', 'HTMLElement', 'HTMLFormElement', 'Node', 'SVGElement', 'DOMRect', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'IntersectionObserver', 'ResizeObserver'] as const;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key] });
  }
  const prevMatchMedia = dom.window.matchMedia;
  dom.window.matchMedia = (() => ({
    matches: false,
    media: '',
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as typeof dom.window.matchMedia;
  return run(dom).finally(() => {
    dom.window.matchMedia = prevMatchMedia;
    dom.window.close();
    for (const [key, descriptor] of previous.entries()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });
}

async function withCatalogView(
  props: Partial<AppsPanelViewProps>,
  check: (doc: Document, render: (changes: Partial<AppsPanelViewProps>) => Promise<void>) => Promise<void>,
) {
  await initI18n();
  await changeLocale('zh');
  const store = createAppStore();
  await withDom(async (dom) => {
    const doc = dom.window.document;
    const root = createRoot(doc.getElementById('root')!);
    const render = async (changes: Partial<AppsPanelViewProps>) => {
      await act(async () => root.render(
        <AppStoreProvider store={store}>
          <TooltipProvider>
            <AppsPanelView
              destination={{ id: 'apps' }} navigation={store.navigation} navigationEntryKey="apps"
              projection={{ status: 'loaded', entries: [], catalogStatus: 'loaded', runtimeError: null }}
              selectedEntryKey={null} requestedDetailSection={null} searchQuery="" onSearchChange={() => {}}
              pendingActions={[]} actionError={null} installConfirmation={null}
              onCardAction={() => {}} onBack={() => {}} onRefreshInstallCatalog={async () => {}}
              onOpenDeveloperMode={() => {}} onImportLocal={() => {}} onRetry={() => {}}
              onAIConfigChanged={() => {}} onConfirmInstall={() => {}} onCancelInstall={() => {}}
              {...props} {...changes}
            />
          </TooltipProvider>
        </AppStoreProvider>,
      ));
    };
    try {
      await render({});
      await check(doc, render);
    } finally {
      await act(async () => root.unmount());
      store.navigation.dispose();
    }
  });
}

describe('Desktop Unified Apps Workspace (Rev 3)', () => {
  it('keeps empty-directory shortcuts launchable by exact source and only hides them while editing', async () => {
    const home = makeHome();
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products: [], next: null }),
      detail: async () => { throw new Error('No public products'); },
    };
    const directory: UnifiedDirectoryState = { status: 'loaded', products: [], home, api };
    const writing = makeEntry({ appId: 'nimi.a', displayName: 'Writing', committedRelease: {} });
    const broken = makeEntry({ appId: 'nimi.b', committedRelease: { programFilesMissing: true } });
    const downloading = makeEntry({ appId: 'nimi.c', committedRelease: {}, packageJob: {} });
    const entries = [
      writing, broken, downloading,
      makeEntry({ appId: 'nimi.a', sourceClass: 'local_development' }),
      ...['d', 'e', 'f', 'g'].map(id => makeEntry({ appId: 'nimi.' + id, sourceClass: 'local_development' })),
    ];
    const actions: string[] = [];
    await withCatalogView({
      unifiedDirectory: directory,
      projection: { status: 'loaded', entries, catalogStatus: 'loaded', runtimeError: null },
      onCardAction: (key, action) => actions.push(key + '/' + action),
      onOpenBundledZhiyu: async () => { actions.push('open Zhiyu'); },
    }, async (doc, render) => {
      const recent = doc.querySelector('[data-testid="apps-home-recent"]')!;
      const tile = (id: string) => recent.querySelector<HTMLButtonElement>('[data-view-key="recent-nimi.' + id + '"]');
      const click = (button: HTMLButtonElement) => act(async () => button.click());
      const command = (name: string) => [...recent.querySelectorAll('button')].find(button => button.textContent === name)!;
      assert.equal(recent.querySelectorAll('[data-view-key]').length, 6);
      assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.zhiyu"]'));
      assert.ok(doc.querySelector('[data-testid="apps-public-empty"]'));
      assert.equal(doc.querySelector('.sf-discovery-app'), null);
      await click(tile('a')!);
      await click(tile('b')!);
      await click(tile('c')!);
      assert.deepEqual(actions, ['verified:nimi.a/launch', 'verified:nimi.b/details', 'verified:nimi.c/details']);
      await click(command('编辑'));
      await click(tile('a')!);
      assert.equal(tile('a'), null);
      assert.ok(tile('g'));
      await click(command('完成'));
      assert.equal(actions.length, 3);
      await click(command('全部恢复'));
      assert.ok(tile('a'));
      await render({ projection: { status: 'loaded', entries: [], catalogStatus: 'loaded', runtimeError: null } });
      await click(tile('zhiyu')!);
      assert.equal(actions.at(-1), 'open Zhiyu');
      const search = doc.querySelector<HTMLInputElement>('[data-testid="apps-sidebar-search"] input')!;
      assert.equal(search.maxLength, 160);
      assert.doesNotThrow(() => validateHomeDestination({ id: 'apps', appsSearch: 'a'.repeat(search.maxLength) }));
      assert.throws(() => validateHomeDestination({ id: 'apps', appsSearch: 'a'.repeat(search.maxLength + 1) }));
      // React DOM was imported before jsdom installed document and uses its legacy input event path.
      Object.assign(search, { attachEvent() {}, detachEvent() {} });
      await click(doc.querySelector<HTMLButtonElement>('[data-testid="apps-public-empty"] button')!);
      assert.equal(doc.activeElement, search);
      assert.equal(doc.querySelector('[data-testid="apps-filter-installed-toggle"]')?.getAttribute('aria-pressed'), 'true');
      assert.ok(doc.querySelector('[data-testid="apps-local-results"]'));
      assert.equal(doc.querySelector('[aria-label="平台筛选"]'), null);
      await click(doc.querySelector<HTMLButtonElement>('[data-testid="apps-local-results"] button')!);
      assert.ok(doc.querySelector('[data-testid="apps-public-empty"]'));
      const suspended = makeProduct({
        app_id: 'nimi.zhiyu', slug: 'zhiyu', display_name: 'Zhiyu', distribution_modes: ['bundled'], blocked: true,
      });
      await render({
        unifiedDirectory: { ...directory, products: [suspended] },
        projection: { status: 'loaded', entries: [], catalogStatus: 'loaded', runtimeError: null },
      });
      assert.equal(doc.querySelectorAll('[data-testid="apps-continue-open-zhiyu"]').length, 0);
      assert.equal(doc.querySelectorAll('[data-testid="apps-rail-app-nimi.zhiyu"]').length, 0);
    });
  });

  it('shows local search hits from the rail with source-specific details and no synthetic public results', async () => {
    const local = makeEntry({ appId: 'nimi.notes', displayName: 'Notes', sourceClass: 'local_development' });
    const imported = makeEntry({ appId: 'nimi.notes', displayName: 'Notes', sourceClass: 'user_imported', committedRelease: {} });
    const verified = makeEntry({ appId: 'nimi.notes', displayName: 'Notes', committedRelease: {} });
    const product = makeProduct({
      app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes',
      distribution_modes: ['desktop', 'hosted-web'], web: null,
    });
    const home = makeHome();
    const reads: string[] = [];
    const actions: string[] = [];
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products: [], next: null }),
      detail: async slug => { reads.push(slug); return makeDetail(product); },
    };
    const directory: UnifiedDirectoryState = { status: 'loaded', products: [], home, api };
    const repairOnly = makeEntry({
      appId: 'nimi.damaged', sourceClass: 'user_imported', committedRelease: { programFilesMissing: true },
    });
    const sourceResults = (sourceFilter: 'user_imported' | 'local_development' | 'installed', ready: boolean) =>
      resolveUnifiedAppResults({
        directory, loadedEntries: [local, imported, verified, repairOnly], pendingActions: [], language: 'zh',
        searchQuery: '', sourceFilter, filterId: ready ? 'installed' : 'all',
      });
    assert.deepEqual(sourceResults('user_imported', false).privateImportedEntries, [imported, repairOnly]);
    assert.deepEqual(sourceResults('user_imported', true).privateImportedEntries, [imported]);
    assert.deepEqual(sourceResults('local_development', true).localDevEntries, [local]);
    assert.deepEqual(sourceResults('installed', false).unifiedRows.map(row => row.appId), ['nimi.zhiyu', 'nimi.notes']);
    await withCatalogView({
      unifiedDirectory: directory,
      searchQuery: 'notes',
      projection: { status: 'loaded', entries: [local, imported, verified], catalogStatus: 'loaded', runtimeError: null },
      onCardAction: (key, action) => actions.push(key + '/' + action),
    }, async (doc, render) => {
      const localButtons = () => [...doc.querySelectorAll<HTMLButtonElement>('[data-testid="apps-local-results"] [data-view-key]')];
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 3);
      assert.equal(localButtons().length, 3);
      assert.equal(doc.querySelector('[data-testid="apps-local-results"]')!.textContent!.includes(local.localDevelopment!.selector), false);
      assert.equal(doc.querySelector('[aria-label="平台筛选"]'), null);
      assert.equal(doc.querySelector('.sf-discovery-app'), null);
      for (const button of localButtons()) await act(async () => button.click());
      assert.deepEqual(actions, [verified, local, imported].map(entry => entry.identity.entryKey + '/details'));
      const populated = { ...directory, products: [product] };
      await render({ unifiedDirectory: populated });
      assert.equal(localButtons().length, 2, 'the matching verified source already has a public row');
      assert.equal(doc.querySelectorAll('.sf-discovery-app').length, 1);
      await render({ unifiedDirectory: populated, searchQuery: local.localDevelopment!.selector });
      assert.equal(localButtons().length, 1);
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 1);
      assert.match(doc.querySelector('.sf-discovery-results')!.textContent!, /没有匹配的公开应用/);
      await render({ unifiedDirectory: populated, searchQuery: '' });
      const platform = (label: string) => [...doc.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
        .find(button => button.textContent === label)!;
      await act(async () => platform('网页可用').click());
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 0, 'a declared Web carrier without a URL cannot open');
      assert.equal(doc.querySelector('.sf-discovery-app'), null);
      assert.ok(doc.querySelector('[data-testid="apps-rail-reset-filters"]'));
      assert.equal(localButtons().length, 0);
      await act(async () => platform('随 Nimi 预装').click());
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 1);
      assert.equal(localButtons().length, 1);
      assert.match(localButtons()[0]!.textContent!, /织羽/);
      await act(async () => platform('全部方式').click());
      const otherProject = {
        ...local,
        identity: { ...local.identity, entryKey: 'local_development:nimi.notes:dev-project-2' },
        localDevelopment: { ...local.localDevelopment!, selector: 'dev-project-2', canonicalProjectRoot: '/projects/notes' },
      };
      await render({
        projection: { status: 'loaded', entries: [local, otherProject], catalogStatus: 'loaded', runtimeError: null },
      });
      const projects = [...doc.querySelectorAll<HTMLButtonElement>('[data-testid="apps-rail-local-dev-section"] button')];
      assert.match(projects[0]!.textContent!, /dev-project-1/);
      assert.match(projects[1]!.textContent!, /dev-project-2/);
      await act(async () => projects[1]!.click());
      assert.equal(actions.at(-1), otherProject.identity.entryKey + '/details');
      assert.deepEqual(reads, []);
    });
  });

  it('previews the current App showcase on sustained card hover and reuses it on return', async () => {
    const product = makeProduct({ app_id: 'nimi.studio', slug: 'studio', display_name: 'Studio' });
    const detail = makeDetail(product);
    const home = makeHome();
    const reads: string[] = [];
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products: [product], next: null }),
      detail: async slug => {
        reads.push(slug);
        return detail;
      },
    };
    const directory = { status: 'loaded', products: [product], home, api } as const;
    await withCatalogView({ unifiedDirectory: directory }, async (doc, render) => {
      const card = () => doc.querySelector('[data-app-id="nimi.studio"] .sf-discovery-open')!;
      const sample = () => doc.querySelector('.sf-discovery-sample img')?.getAttribute('src');
      const pointer = (type: 'pointerover' | 'pointerout') => act(async () => {
        card().dispatchEvent(new doc.defaultView!.PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
      });
      const hover = async () => {
        await pointer('pointerover');
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
      };
      await pointer('pointerover');
      await pointer('pointerout');
      assert.deepEqual(reads, []);
      await hover();
      assert.equal(sample(), detail.storefront!.media.showcase[0]!.default.url);
      await pointer('pointerout');
      assert.equal(sample(), undefined);
      await hover();
      assert.deepEqual(reads, ['studio']);
      await render({ unifiedDirectory: { ...directory, products: [{ ...product, active_revision: 2 }] } });
      assert.deepEqual(reads, ['studio', 'studio']);
      assert.equal(sample(), undefined, 'a stale response must leave the card on its cover');
    });
  });

  it('loads screenshots for the visible feature only and restores the selected catalog view after details', async () => {
    const home = makeHome();
    const first = makeProduct({ app_id: 'nimi.first', slug: 'first', display_name: 'First' });
    const second = makeProduct({
      app_id: 'nimi.second', slug: 'second', display_name: 'Second', primary_genre: 'developer-tools',
      distribution_modes: ['hosted-web'], pc_targets: [], pc_target_releases: {},
      web: { url: 'https://second.nimi.xyz/', version: '1.0' },
    });
    const other = makeProduct({ app_id: 'nimi.other', slug: 'other', display_name: 'Other' });
    const products = [first, second, other];
    home.hero_spotlight = [first, second].map(product => ({
      id: 'spot-' + product.slug, app_id: product.app_id, slug: product.slug, product,
      eyebrow: { zh: '精选' }, headline: product.names, subheadline: product.summaries,
    }));
    home.shelves.push({ id: 'daily', title: { zh: '每日推荐' }, kind: 'featured', layout: 'capsule-row', items: [second, first] });
    const reads: string[] = [];
    const opened: string[] = [];
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products, next: null }),
      detail: async (slug) => {
        reads.push(slug);
        return makeDetail(products.find(product => product.slug === slug)!);
      },
    };
    await withCatalogView({
      unifiedDirectory: { status: 'loaded', products, home, api },
      onSelectProductSlug: (slug) => opened.push(slug),
    }, async (doc, render) => {
      const button = (label: string) => [...doc.querySelectorAll<HTMLButtonElement>('[data-testid="apps-store-root"] button')]
        .find(node => node.getAttribute('aria-label') === label || node.textContent === label)!;
      const click = (label: string) => act(async () => button(label).click());
      const visible = () => [...doc.querySelectorAll('.sf-discovery-results [data-app-id]')].map(el => el.getAttribute('data-app-id'));
      assert.deepEqual(reads, ['first']);
      assert.equal(doc.querySelector('.sf-discovery-feature .sf-origin')?.textContent, 'Nimi 原生');
      assert.equal(doc.querySelectorAll('.sf-discovery-thumbs img').length, 3);
      await click('图 1');
      assert.equal(doc.querySelector('.sf-discovery-art img')?.getAttribute('src'), makeDetail(first).storefront!.media.showcase[0]!.default.url);
      await click('下一款精选');
      assert.deepEqual(reads, ['first', 'second']);
      await click('网页可用');
      assert.deepEqual(visible(), ['nimi.second']);
      assert.equal(doc.querySelector('.sf-discovery-feature'), null);
      await click('清除筛选');
      assert.deepEqual(reads, ['first', 'second']);
      await click('查看全部 · 每日推荐');
      assert.deepEqual(visible(), ['nimi.second', 'nimi.first']);
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 2);
      await render({ searchQuery: 'other' });
      assert.deepEqual(visible(), []);
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 0);
      assert.match(doc.querySelector('.sf-discovery-results h3')!.textContent!, /每日推荐/);
      await render({});
      await click('桌面版');
      assert.deepEqual(visible(), ['nimi.first']);
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 1);
      await click('全部方式');
      await click('列表视图');
      await act(async () => doc.querySelector<HTMLButtonElement>('.sf-discovery-list .sf-discovery-open')!.click());
      assert.deepEqual(opened, ['second']);
      await render({ selectedProductSlug: 'second' });
      assert.ok(doc.querySelector('[data-testid="apps-store-detail-root"]'));
      await render({});
      assert.ok(doc.querySelector('.sf-discovery-list'));
      assert.deepEqual(visible(), ['nimi.second', 'nimi.first']);
      await click('返回探索');
      assert.equal(doc.querySelector('.sf-discovery-feature h2')?.textContent, 'Second');
      const revised = { ...second, active_revision: 2 };
      const changed = {
        ...home, hero_spotlight: [{ ...home.hero_spotlight[1]!, product: revised }],
      };
      await render({ unifiedDirectory: { status: 'loaded', home: changed, products: [first, revised], api } });
      assert.equal(reads.at(-1), 'second');
      assert.equal(doc.querySelector('.sf-discovery-feature [aria-label="图 1"]'), null,
        'neither cached revision 1 nor a stale detail response can supply revision 2 screenshots');
      await render({ searchQuery: 'First 标语' });
      assert.deepEqual(visible(), ['nimi.first']);
      await render({ searchQuery: 'never matches' });
      assert.equal(visible().length, 0);
      assert.equal(doc.querySelector('[data-testid="apps-public-empty"]'), null);
    });
  });

  it('removes Store/Library tab split from navigation validation and enforces section constraints', () => {
    assert.throws(
      () => validateHomeDestination({ id: 'apps', appsView: 'store' }),
      /Unexpected Home destination fields/,
    );
    assert.throws(
      () => validateHomeDestination({ id: 'apps', appId: 'nimi.parentos', appSection: 'specs' }),
      /Invalid App detail section/,
    );
    assert.deepEqual(
      validateHomeDestination({ id: 'apps', appSlug: 'parentos', appSection: 'specs' }),
      { id: 'apps', appSlug: 'parentos', appSection: 'specs' },
    );
    assert.deepEqual(
      validateHomeDestination({
        id: 'apps',
        appId: 'nimi.lab',
        appEntryKey: 'local_development:nimi.lab:dev-project-1',
        devPreview: true,
      }),
      {
        id: 'apps',
        appId: 'nimi.lab',
        appEntryKey: 'local_development:nimi.lab:dev-project-1',
        devPreview: true,
      },
    );
  });

  it('keeps uninstalled-desktop + openable-web ParentOS in Ready to open, isolates private imports, and omits commercial tabs', async () => {
    await initI18n();
    await changeLocale('zh');

    const zhIconUrl = `https://media.nimi.ai/nimi.parentos/${'9'.repeat(64)}.png`;
    const parentos = makeProduct({
      app_id: 'nimi.parentos',
      slug: 'parentos',
      display_name: 'ParentOS',
      distribution_modes: ['desktop', 'hosted-web'],
      web: { url: 'https://parentos.nimi.xyz/', version: '0.1.10' },
      capabilities: ['text.generate'],
      media: {
        ...makeProduct({ app_id: 'nimi.parentos', slug: 'parentos', display_name: 'ParentOS' }).media!,
        icon: {
          alt: { en: 'ParentOS', zh: 'ParentOS' },
          default: { url: `https://media.nimi.ai/nimi.parentos/${SHA_1}.png`, width: 512, height: 512, media_type: 'image/png' },
          locales: {
            zh: { url: zhIconUrl, width: 512, height: 512, media_type: 'image/png' },
          },
        },
      },
    });
    const inscape = makeProduct({
      app_id: 'nimi.inscape',
      slug: 'inscape',
      display_name: 'Inscape',
      distribution_modes: ['desktop', 'hosted-web'],
      web: { url: 'https://inscape.nimi.xyz/', version: '0.2.0' },
    });
    const desktopOnly = makeProduct({
      app_id: 'nimi.deeptutor',
      slug: 'deeptutor',
      display_name: 'DeepTutor',
      distribution_modes: ['desktop'],
      web: null,
      primary_genre: 'developer-tools',
    });
    const extraWebA = makeProduct({
      app_id: 'nimi.extra-a',
      slug: 'extra-a',
      display_name: 'ExtraA',
      distribution_modes: ['hosted-web'],
      pc_targets: [],
      pc_target_releases: {},
      web: { url: 'https://extra-a.nimi.xyz/', version: '1.0.0' },
    });
    const extraWebB = makeProduct({
      app_id: 'nimi.extra-b',
      slug: 'extra-b',
      display_name: 'ExtraB',
      distribution_modes: ['hosted-web'],
      pc_targets: [],
      pc_target_releases: {},
      web: { url: 'https://extra-b.nimi.xyz/', version: '1.0.0' },
    });

    // Same-ID private user_imported copy alongside public Inscape (verifies isolation & Continue deduplication).
    const privateInscape = makeEntry({
      appId: 'nimi.inscape',
      sourceClass: 'user_imported',
      displayName: 'Inscape Private',
      committedRelease: { version: '0.1.9-private' },
    });

    // Shared decision model verifies ParentOS stays readyToOpen with exact bilingual label,
    // and user_imported NEVER joins as verifiedEntry.
    const statusZh = resolveUnifiedAppStatus({
      appId: 'nimi.parentos',
      product: parentos,
      allEntries: [privateInscape],
      pending: [],
      language: 'zh',
      hostTarget: 'windows-x86_64',
    });
    assert.equal(statusZh.readyToOpen, true);
    assert.equal(statusZh.stateKind, 'web-ready-desktop-uninstalled');
    assert.equal(statusZh.verifiedEntry, null);
    assert.equal(statusZh.cardBadges[0]?.label, '网页可打开 · 桌面未安装');

    const inscapeStatus = resolveUnifiedAppStatus({
      appId: 'nimi.inscape',
      product: inscape,
      allEntries: [privateInscape],
      pending: [],
      language: 'zh',
      hostTarget: 'windows-x86_64',
    });
    assert.equal(inscapeStatus.verifiedEntry, null, 'user_imported must NEVER join as verifiedEntry');

    const allProducts = [parentos, inscape, desktopOnly, extraWebA, extraWebB];
    const directory: UnifiedDirectoryState = {
      status: 'loaded',
      home: makeHome(),
      products: allProducts,
      api: {
        home: async () => makeHome(),
        list: async () => ({ schema_version: 2, revision: REVISION, products: allProducts, next: null }),
        detail: async () => makeDetail(parentos),
      },
    };

    const openedExternal: string[] = [];
    const openedLocal: string[] = [];
    const store = createAppStore();

    await withDom(async (dom) => {
      const root = createRoot(dom.window.document.getElementById('root')!);
      try {
        const renderCatalog = (recent: StorefrontCard[]) => act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <AppsPanelView
                  unifiedDirectory={directory}
                  destination={{ id: 'apps' }}
                  navigation={store.navigation}
                  onRefreshInstallCatalog={async () => {}}
                  hostTarget="windows-x86_64"
                  onOpenExternal={async (url) => { openedExternal.push(url); }}
                  recentWeb={{ products: recent, open: (url) => { openedExternal.push(url); } }}
                  projection={{
                    status: 'loaded',
                    entries: [privateInscape],
                    catalogStatus: 'loaded',
                    runtimeError: null,
                  }}
                  searchQuery=""
                  onSearchChange={() => {}}
                  selectedEntryKey={null}
                  requestedDetailSection={null}
                  navigationEntryKey="entry-1"
                  onCardAction={(entryKey, action) => {
                    if (action === 'details') openedLocal.push(entryKey);
                  }}
                  onBack={() => {}}
                  onOpenDeveloperMode={() => {}}
                  onImportLocal={() => {}}
                  onRetry={() => {}}
                  onAIConfigChanged={() => {}}
                  actionError={null}
                  pendingActions={[]}
                  installConfirmation={null}
                  onConfirmInstall={() => {}}
                  onCancelInstall={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });

        await renderCatalog([]);
        const doc = dom.window.document;
        // Zero commercial Store | Library tabs, single search box in rail.
        assert.equal(doc.body.textContent?.includes('应用商店'), false);
        assert.equal(doc.body.textContent?.includes('我的应用库'), false);
        assert.equal(doc.querySelectorAll('input[type="search"], [data-testid="apps-sidebar-search"] input').length, 1);

        // No separate duplicate BundledZhiyuEntry banner when v2 Cover Wall is loaded;
        // Zhiyu renders once inside the Continue strip, and Continue NEVER pads with never-opened web catalog apps.
        assert.equal(doc.querySelector('[data-testid="bundled-zhiyu"]'), null);
        const recentSection = doc.querySelector('[data-testid="apps-home-recent"]');
        assert.ok(recentSection);
        const continueGrid = recentSection.querySelector('.grid');
        assert.ok(continueGrid);
        assert.equal(continueGrid.children.length, 2, 'Continue strip must show only real local/installed/bundled items (privateInscape + Zhiyu)');
        assert.ok(recentSection.querySelector('[data-testid="apps-continue-bundled-zhiyu"]'));
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-parentos"]'), null, 'never-opened web catalog app must not be injected into Continue');
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-inscape"]'), null, 'same-appId web row must not appear in Continue');
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-extra-a"]'), null, 'never-opened web-only app must not be injected into Continue');
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-extra-b"]'), null, 'never-opened web-only app must not be injected into Continue');

        // Both ParentOS (ready via web, with localized icon override) and DeepTutor (muted available) appear in rail before filter.
        const railParentos = doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]');
        assert.ok(railParentos);
        assert.equal(railParentos.querySelector('img')?.getAttribute('src'), zhIconUrl, 'Left rail must resolve locale icon override');
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.deeptutor"]'));
        assert.ok(doc.body.textContent?.includes('网页可打开 · 桌面未安装'));

        // Private imported copy sits in separated bottom section by exact entryKey.
        const privateSection = doc.querySelector('[data-testid="apps-rail-private-imported-section"]');
        assert.ok(privateSection);
        const privateBtn = privateSection.querySelector<HTMLButtonElement>('[data-testid="apps-rail-entry-user_imported:nimi.inscape"]');
        assert.ok(privateBtn);
        await act(async () => privateBtn.click());
        assert.deepEqual(openedLocal, ['user_imported:nimi.inscape']);

        // Toggle "Ready to open" ON -> ParentOS stays visible, uninstalled desktop-only DeepTutor hides,
        // and the adjacent funnel menu button does NOT get dual-highlighted.
        const readyToggle = doc.querySelector<HTMLButtonElement>('[data-testid="apps-filter-installed-toggle"]');
        const funnelBtn = doc.querySelector<HTMLButtonElement>('[data-testid="apps-filter-menu"]');
        assert.ok(readyToggle && funnelBtn);
        await act(async () => readyToggle.click());
        assert.equal(readyToggle.getAttribute('aria-pressed'), 'true');
        assert.notEqual(funnelBtn.getAttribute('data-active'), 'true');
        assert.equal(funnelBtn.className.includes('bg-[var(--nimi-action-primary-bg)]'), false, 'funnel button must not highlight when Ready toggle is active');
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]'));
        assert.equal(doc.querySelector('[data-testid="apps-rail-app-nimi.deeptutor"]'), null);
        assert.deepEqual(openedExternal, []);
        await act(async () => readyToggle.click());
        await renderCatalog([parentos]);
        const reopen = doc.querySelector<HTMLButtonElement>('[data-testid="apps-continue-open-parentos"]');
        assert.ok(reopen, 'a visited Web app can be reopened from Continue');
        await act(async () => reopen.click());
        assert.deepEqual(openedExternal, [parentos.web!.url]);
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('handles Repair CTA, active download without noTarget error, onOpenExternal links, gated AI models & web prerequisites, and same-ID isolation in StoreDetail', async () => {
    await initI18n();
    await changeLocale('en');

    const parentosCard = makeProduct({
      app_id: 'nimi.parentos',
      slug: 'parentos',
      display_name: 'ParentOS',
      distribution_modes: ['desktop', 'hosted-web'],
      web: { url: 'https://parentos.nimi.xyz/', version: '0.1.10' },
      capabilities: ['text.generate'],
    });
    const parentosDetail = makeDetail(parentosCard);

    const nonAiWebCard = makeProduct({
      app_id: 'nimi.plainweb',
      slug: 'plainweb',
      display_name: 'PlainWeb',
      distribution_modes: ['hosted-web'],
      pc_targets: [],
      pc_target_releases: {},
      web: { url: 'https://plainweb.nimi.xyz/', version: '1.2.0' },
      capabilities: [],
    });
    const nonAiWebDetail = makeDetail(nonAiWebCard);

    const store = createAppStore();

    await withDom(async (dom) => {
      const root = createRoot(dom.window.document.getElementById('root')!);
      try {
        // Case 1: Repair CTA + AI models gated ON + same-ID user_imported isolation + onOpenExternal.
        const actions: Array<{ key: string; action: string }> = [];
        const externalUrls: string[] = [];
        const brokenVerified = makeEntry({
          appId: 'nimi.parentos',
          sourceClass: 'verified',
          committedRelease: {
            version: '0.1.11',
            programFilesMissing: true,
            appAccess: ['runtime.consume'],
          },
        });
        const catalog = { appsGenre: 'lifestyle', appsCarrier: 'hosted-web', appsSearch: 'parent' } as const;
        const siblingImported = makeEntry({
          appId: 'nimi.parentos',
          sourceClass: 'user_imported',
          committedRelease: { version: '0.1.8-local' },
        });

        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <StoreDetail
                  p={parentosDetail}
                  language="en"
                  destination={{ id: 'apps', appSlug: 'parentos', ...catalog }}
                  navigation={store.navigation}
                  entries={[brokenVerified, siblingImported]}
                  pending={[]}
                  act={(key, action) => { actions.push({ key, action }); }}
                  refresh={async () => {}}
                  hostTarget="windows-x86_64"
                  onOpenExternal={async (url) => { externalUrls.push(url); }}
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });

        const doc = dom.window.document;
        const repairBtn = doc.querySelector<HTMLButtonElement>('[data-testid="apps-store-detail-repair"]');
        assert.ok(repairBtn, 'expected Repair CTA for programFilesMissing verified app');
        await act(async () => repairBtn.click());
        assert.deepEqual(actions, [{ key: 'verified:nimi.parentos', action: 'repair' }]);

        // AI models button shown when runtime.consume is declared.
        assert.ok(doc.querySelector('[data-testid="apps-store-detail-ai-models"]'));
        // Web AI prerequisite shown because capabilities includes text.generate.
        assert.match(doc.querySelector('[data-testid="apps-detail-web-prerequisite"]')?.textContent ?? '', /main PC online/i);
        // Same-ID sibling user_imported copy isolated into AppSourcesBanner.
        assert.ok(doc.querySelector('[data-testid="apps-source-entry-user_imported:nimi.parentos"]'));
        await act(async () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-store-detail-manage-local"]')!.click());
        const localDestination = {
          id: 'apps', appId: 'nimi.parentos', appEntryKey: brokenVerified.identity.entryKey, appSection: 'overview', ...catalog,
        };
        assert.deepEqual(store.navigation.getSnapshot().current.destination, localDestination);

        // Switch to Specifications & safety and verify Upstream + Source route through onOpenExternal.
        const specsTab = Array.from(doc.querySelectorAll<HTMLButtonElement>('.sf-detail-nav button'))
          .find((btn) => btn.textContent?.includes('Specifications'));
        assert.ok(specsTab);
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <StoreDetail
                  p={parentosDetail}
                  language="en"
                  destination={{ id: 'apps', appSlug: 'parentos', appSection: 'specs' }}
                  navigation={store.navigation}
                  entries={[brokenVerified, siblingImported]}
                  pending={[]}
                  act={() => {}}
                  refresh={async () => {}}
                  hostTarget="windows-x86_64"
                  onOpenExternal={async (url) => { externalUrls.push(url); }}
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });

        const links = Array.from(doc.querySelectorAll<HTMLAnchorElement>('.sf-specs a'));
        assert.equal(links.length, 2, 'expected Upstream and Source links');
        await act(async () => {
          links[0]!.click();
          links[1]!.click();
        });
        assert.deepEqual(externalUrls, [
          'https://github.com/example/upstream',
          'https://github.com/nimiplatform/parentos',
        ]);

        // Case 2: Active download job renders progress + Cancel, NEVER Install or noTarget error.
        const downloadingVerified = makeEntry({
          appId: 'nimi.parentos',
          sourceClass: 'verified',
          committedRelease: null,
          catalogTarget: { version: '0.1.11' },
          packageJob: { phase: AppPackageJobPhase.DOWNLOADING, cancelable: true },
        });
        const cancelActions: Array<{ key: string; action: string }> = [];
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <StoreDetail
                  p={parentosDetail}
                  language="en"
                  destination={{ id: 'apps', appSlug: 'parentos' }}
                  navigation={store.navigation}
                  entries={[downloadingVerified]}
                  pending={[]}
                  act={(key, action) => { cancelActions.push({ key, action }); }}
                  refresh={async () => {}}
                  hostTarget="windows-x86_64"
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        const downloadingBtn = doc.querySelector('[data-testid="apps-store-detail-downloading"]');
        assert.ok(downloadingBtn);
        assert.equal(downloadingBtn.textContent?.includes('Apps.unified.downloading'), false, 'must render translated copy, never raw i18n key');
        assert.equal(doc.querySelector('[data-testid="apps-store-detail-install"]'), null);
        assert.equal(doc.querySelector('[data-testid="apps-store-detail-error"]'), null);
        const cancelBtn = doc.querySelector<HTMLButtonElement>('[data-testid="apps-store-detail-cancel-job"]');
        assert.ok(cancelBtn);
        await act(async () => cancelBtn.click());
        assert.deepEqual(cancelActions, [{ key: 'verified:nimi.parentos', action: 'cancel-job' }]);

        // Case 2b: Unmapped active packageJob phase falls back to translated Apps.unified.downloading (never raw key).
        const unmappedPhaseVerified = makeEntry({
          appId: 'nimi.parentos',
          sourceClass: 'verified',
          committedRelease: null,
          catalogTarget: { version: '0.1.11' },
          packageJob: { phase: AppPackageJobPhase.UNSPECIFIED, cancelable: false },
        });
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <StoreDetail
                  p={parentosDetail}
                  language="en"
                  destination={{ id: 'apps', appSlug: 'parentos' }}
                  navigation={store.navigation}
                  entries={[unmappedPhaseVerified]}
                  pending={[]}
                  act={() => {}}
                  refresh={async () => {}}
                  hostTarget="windows-x86_64"
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        const fallbackDownloadingBtn = doc.querySelector('[data-testid="apps-store-detail-downloading"]');
        assert.ok(fallbackDownloadingBtn);
        assert.match(fallbackDownloadingBtn.textContent ?? '', /Downloading/);
        assert.equal(fallbackDownloadingBtn.textContent?.includes('Apps.unified.downloading'), false);

        // Case 2c: Dual-carrier app (Windows-only desktop + openable web) on macos-aarch64 shows BOTH web CTA and unsupported-OS note.
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <StoreDetail
                  p={parentosDetail}
                  language="en"
                  destination={{ id: 'apps', appSlug: 'parentos' }}
                  navigation={store.navigation}
                  entries={[]}
                  pending={[]}
                  act={() => {}}
                  refresh={async () => {}}
                  hostTarget="macos-aarch64"
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        assert.ok(doc.querySelector('[data-testid="apps-store-detail-open-web"]'));
        assert.equal(doc.querySelector('[data-testid="apps-store-detail-install"]'), null);
        const webReadyChip = doc.querySelector('[data-testid="apps-detail-web-ready-desktop-uninstalled"]');
        assert.ok(webReadyChip?.classList.contains('sf-carrier-pill'), 'status chip must use sf-carrier-pill styling');
        const unsupportedNote = doc.querySelector('[data-testid="apps-detail-unsupported-os"]');
        assert.ok(unsupportedNote, 'dual-carrier app must explain why desktop install is unavailable on unsupported OS');
        assert.match(unsupportedNote.textContent ?? '', /not available for this operating system.*web version/i);

        // Case 3: Installed verified app WITHOUT runtime.consume hides AI models; non-AI web app omits AI PC copy.
        const noAiInstalled = makeEntry({
          appId: 'nimi.plainweb',
          sourceClass: 'verified',
          committedRelease: { version: '1.2.0', appAccess: ['realm.data'] },
        });
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <StoreDetail
                  p={nonAiWebDetail}
                  language="en"
                  destination={{ id: 'apps', appSlug: 'plainweb' }}
                  navigation={store.navigation}
                  entries={[noAiInstalled]}
                  pending={[]}
                  act={() => {}}
                  refresh={async () => {}}
                  hostTarget="windows-x86_64"
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        assert.equal(doc.querySelector('[data-testid="apps-store-detail-ai-models"]'), null);
        assert.ok(doc.querySelector('[data-testid="apps-store-detail-access"]'));
        const webNote = doc.querySelector('[data-testid="apps-detail-web-prerequisite"]')?.textContent ?? '';
        assert.match(webNote, /Web v1\.2\.0/);
        assert.equal(/main PC online/i.test(webNote), false);
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('opens bundled Zhiyu from the rail unless the loaded directory supplies a product slug', async () => {
    await initI18n();
    await changeLocale('zh');

    const other = makeProduct({ app_id: 'nimi.shijing', slug: 'shijing', display_name: '时镜' });
    const zhiyu = makeProduct({
      app_id: 'nimi.zhiyu',
      slug: 'zhiyu-home',
      display_name: '织羽',
      distribution_modes: ['bundled'],
      bundled_target: {
        bundled_in: 'nimi-home-desktop',
        min_host_version: '1.0.0',
        installers: [{ target: 'windows-amd64', version: '1.0.0', url: 'https://nimi.ai/Home.exe' }],
      },
      pc_targets: [],
      pc_target_releases: {},
      displayed_version: null,
    });
    const local = makeEntry({ appId: 'nimi.zhiyu', sourceClass: 'local_development', displayName: '织羽' });
    await withDom(async (dom) => {
      const doc = dom.window.document;
      const root = createRoot(doc.getElementById('root')!);
      try {
        for (const { products, expected } of [
          { products: [other], expected: 'bundled' },
          { products: [other, zhiyu], expected: 'product:zhiyu-home' },
          { products: [], expected: 'bundled' },
        ]) {
          const actions: string[] = [];
          const directory: UnifiedDirectoryState = {
            status: 'loaded',
            home: makeHome(),
            products,
            api: {
              home: async () => makeHome(),
              list: async () => ({ schema_version: 2, revision: REVISION, products, next: null }),
              detail: async () => { throw new Error('unexpected detail request'); },
            },
          };
          await act(async () => {
            root.render(
              <TooltipProvider>
                <AppsUnifiedRail
                  directory={directory}
                  projection={{ status: 'loaded', entries: [local], catalogStatus: 'loaded', runtimeError: null }}
                  results={resolveUnifiedAppResults({
                    directory, loadedEntries: [local], pendingActions: [], language: 'zh', searchQuery: '', filterId: 'all', sourceFilter: 'all',
                  })}
                  selectedProductSlug={null}
                  selectedEntryKey={null}
                  searchQuery=""
                  onSearchChange={() => {}}
                  genreFilter={undefined}
                  onGenreChange={() => {}}
                  filterId="all"
                  filterOptions={[]}
                  onFilterChange={() => {}}
                  onSourceChange={() => {}}
                  onResetFilters={() => {}}
                  searchInputRef={React.createRef()}
                  sidebarRef={React.createRef()}
                  onSelectProductSlug={(slug) => actions.push(`product:${slug}`)}
                  onOpenLocalEntry={(key) => actions.push(`local:${key}`)}
                  onOpenBundledZhiyu={() => actions.push('bundled')}
                  onKeyDown={() => {}}
                  downloadsFooter={null}
                />
              </TooltipProvider>,
            );
          });
          const bundledRow = doc.querySelector<HTMLButtonElement>('[data-testid="apps-rail-app-nimi.zhiyu"]');
          const localRow = doc.querySelector<HTMLButtonElement>(`[data-testid="apps-rail-entry-${local.identity.entryKey}"]`);
          assert.ok(bundledRow);
          assert.ok(localRow);
          await act(async () => bundledRow.click());
          assert.deepEqual(actions, [expected]);
          await act(async () => localRow.click());
          assert.deepEqual(actions, [expected, `local:${local.identity.entryKey}`]);
        }
      } finally {
        await act(async () => root.unmount());
      }
    });
  });

  it('keeps local library and managed details available when the public directory cannot be read', async () => {
    await initI18n();
    await changeLocale('zh');

    const installed = makeEntry({
      appId: 'nimi.shijing',
      sourceClass: 'verified',
      displayName: '时镜',
      committedRelease: { version: '0.2.0' },
    });
    const catalogOnly = makeEntry({
      appId: 'nimi.deeptutor',
      sourceClass: 'verified',
      displayName: 'DeepTutor',
      catalogTarget: { version: '0.3.0' },
    });

    const failingApi: StorefrontDirectory = {
      home: async () => { throw new Error('storefront-not-found'); },
      list: async () => { throw new Error('storefront-not-found'); },
      detail: async () => { throw new Error('storefront-not-found'); },
    };
    const fallbackDirectory: UnifiedDirectoryState = {
      status: 'unavailable',
      home: null,
      products: [],
      api: failingApi,
    };
    const store = createAppStore();

    await withDom(async (dom) => {
      const root = createRoot(dom.window.document.getElementById('root')!);
      try {
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <AppsPanelView
                  unifiedDirectory={fallbackDirectory}
                  destination={{ id: 'apps' }}
                  navigation={store.navigation}
                  onRefreshInstallCatalog={async () => {}}
                  projection={{
                    status: 'loaded',
                    entries: [installed, catalogOnly],
                    catalogStatus: 'loaded',
                    runtimeError: null,
                  }}
                  searchQuery=""
                  onSearchChange={() => {}}
                  selectedEntryKey={null}
                  requestedDetailSection={null}
                  navigationEntryKey="entry-1"
                  onCardAction={() => {}}
                  onBack={() => {}}
                  onOpenDeveloperMode={() => {}}
                  onImportLocal={() => {}}
                  onRetry={() => {}}
                  onAIConfigChanged={() => {}}
                  actionError={null}
                  pendingActions={[]}
                  installConfirmation={null}
                  onConfirmInstall={() => {}}
                  onCancelInstall={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });

        const doc = dom.window.document;
        assert.ok(doc.querySelector('[data-testid="bundled-zhiyu"]'));
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.zhiyu"]'));
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.shijing"]'));
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.deeptutor"]'));
        assert.ok(doc.querySelector('[data-testid="apps-directory-unavailable"]'));
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('gives Runtime approved catalogTarget strict ownership of install version and size over stale directory snapshot', async () => {
    await initI18n();
    await changeLocale('en');

    const staleDirectoryProduct = makeProduct({
      app_id: 'nimi.parentos',
      slug: 'parentos',
      display_name: 'ParentOS',
      pc_targets: ['windows-x86_64'],
      pc_target_releases: {
        'windows-x86_64': { version: '0.1.11', size: 184_977_459, os: 'windows', arch: 'x86_64' },
      },
      displayed_version: '0.1.11',
    });
    const newerRuntimeEntry = makeEntry({
      appId: 'nimi.parentos',
      sourceClass: 'verified',
      committedRelease: null,
      catalogTarget: {
        version: '0.1.12',
        targetId: 'windows-x86_64',
        assetSize: '209715200', // 200.0 MB
      },
    });

    // Runtime version + size win unconditionally when Runtime provides both.
    const resolved = resolveProductDesktopTarget(staleDirectoryProduct, newerRuntimeEntry, [newerRuntimeEntry], 'windows-x86_64');
    assert.equal(resolved.unsupported, false);
    assert.equal(resolved.target?.version, '0.1.12');
    assert.equal(resolved.target?.sizeBytes, 209_715_200);
    assert.equal(resolved.target?.sizeLabel, '200.0 MB');

    // When Runtime omits size for a DIFFERENT version, directory's stale size is NOT reused.
    const newerRuntimeNoSize = makeEntry({
      appId: 'nimi.parentos',
      sourceClass: 'verified',
      committedRelease: null,
      catalogTarget: { version: '0.1.12', targetId: 'windows-x86_64', assetSize: '' },
    });
    const resolvedNoStaleSize = resolveProductDesktopTarget(staleDirectoryProduct, newerRuntimeNoSize, [newerRuntimeNoSize], 'windows-x86_64');
    assert.equal(resolvedNoStaleSize.target?.version, '0.1.12');
    assert.equal(resolvedNoStaleSize.target?.sizeBytes, null);
    assert.equal(resolvedNoStaleSize.target?.sizeLabel, null);

    // When Runtime omits size for the EXACT SAME version, directory size falls back cleanly.
    const sameVersionRuntimeNoSize = makeEntry({
      appId: 'nimi.parentos',
      sourceClass: 'verified',
      committedRelease: null,
      catalogTarget: { version: '0.1.11', targetId: 'windows-x86_64', assetSize: '' },
    });
    const resolvedSameVersionFallback = resolveProductDesktopTarget(
      staleDirectoryProduct,
      sameVersionRuntimeNoSize,
      [sameVersionRuntimeNoSize],
      'windows-x86_64',
    );
    assert.equal(resolvedSameVersionFallback.target?.version, '0.1.11');
    assert.equal(resolvedSameVersionFallback.target?.sizeBytes, 184_977_459);

    // Rendered StoreDetail displays Runtime's 0.1.12 + 200.0 MB on the Install CTA, never stale 0.1.11 / 176.4 MB.
    const detail = makeDetail(staleDirectoryProduct);
    const store = createAppStore();
    await withDom(async (dom) => {
      const root = createRoot(dom.window.document.getElementById('root')!);
      try {
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <StoreDetail
                  p={detail}
                  language="en"
                  destination={{ id: 'apps', appSlug: 'parentos' }}
                  navigation={store.navigation}
                  entries={[newerRuntimeEntry]}
                  pending={[]}
                  act={() => {}}
                  refresh={async () => {}}
                  hostTarget="windows-x86_64"
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        const doc = dom.window.document;
        const installBtn = doc.querySelector('[data-testid="apps-store-detail-install"]');
        assert.ok(installBtn);
        assert.match(installBtn.textContent ?? '', /200\.0 MB/);
        assert.equal(installBtn.textContent?.includes('176.4 MB'), false);
        assert.match(doc.body.textContent ?? '', /Desktop v0\.1\.12/);
        assert.equal(doc.body.textContent?.includes('Desktop v0.1.11'), false);
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('lets the user replace an ambiguous source query and clear a search without losing an open detail', async () => {
    const store = createAppStore();
    const { navigation } = store;
    const catalog = { id: 'apps', appsCarrier: 'desktop', appsGenre: 'lifestyle' } as const;
    const current = () => navigation.getSnapshot().current.destination;
    try {
      const ambiguous = { ...catalog, appId: 'nimi.notes', appSection: 'access' } as const;
      await navigation.push(ambiguous);
      await navigation.replace(buildAppsSearchDestination(current(), 'garden', { choosingSource: true }));
      assert.deepEqual(current(), { ...catalog, appsSearch: 'garden' });
      const detail = { ...catalog, appSlug: 'garden', appSection: 'specs' } as const;
      await navigation.push({ ...detail, appsSearch: 'garden' });
      await navigation.replace(buildAppsSearchDestination(current(), '', { choosingSource: false }));
      assert.deepEqual(current(), detail);
      assert.deepEqual(buildAppsCatalogReturnDestination(current()), catalog);
      await navigation.replace(buildAppsSearchDestination(current(), '', { choosingSource: false, resetFilters: true }));
      assert.deepEqual(current(), { id: 'apps', appSlug: 'garden', appSection: 'specs' });
      await navigation.back();
      assert.deepEqual(current(), { ...catalog, appsSearch: 'garden' });
      await navigation.push(ambiguous);
      await navigation.replace(buildAppsSearchDestination(current(), '', { choosingSource: true, resetFilters: true }));
      assert.deepEqual(current(), { id: 'apps' });
    } finally {
      navigation.dispose();
    }
  });

  it('preserves catalog genre/carrier/search filters across detail Back navigation and handles direct deep links cleanly', async () => {
    const store = createAppStore();
    try {
      // 1. Filtered catalog -> push detail -> switch detail tab (replace) -> Back restores exact catalog filters.
      await store.navigation.push({ id: 'apps' });
      const filterRes = await store.navigation.replace({ id: 'apps', appsGenre: 'lifestyle', appsCarrier: 'hosted-web', appsSearch: 'parent' });
      assert.equal(filterRes.status, 'committed');
      assert.equal(isAppsCatalogListingDestination(store.navigation.getSnapshot().current.destination), true);

      const detailRes = await store.navigation.push({
        id: 'apps',
        appSlug: 'parentos',
        appsGenre: 'lifestyle',
        appsCarrier: 'hosted-web',
        appsSearch: 'parent',
      });
      assert.equal(detailRes.status, 'committed');
      const tabRes = await store.navigation.replace({
        ...store.navigation.getSnapshot().current.destination,
        appSection: 'specs',
      });
      assert.equal(tabRes.status, 'committed');
      assert.equal(isAppsCatalogListingDestination(store.navigation.getSnapshot().current.destination), false);

      navigateBackToAppsCatalog(store.navigation, store.navigation.getSnapshot().current.destination, true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepEqual(store.navigation.getSnapshot().current.destination, {
        id: 'apps',
        appsGenre: 'lifestyle',
        appsCarrier: 'hosted-web',
        appsSearch: 'parent',
      });

      // 2. Direct deep-link from Home -> Back pushes clean Apps catalog instead of returning to Home.
      await store.navigation.push({ id: 'home' });
      await store.navigation.push({ id: 'apps', appSlug: 'parentos' });
      navigateBackToAppsCatalog(store.navigation, store.navigation.getSnapshot().current.destination, false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepEqual(store.navigation.getSnapshot().current.destination, { id: 'apps' });

      // 3. Direct deep-link carrying filter params preserves those filters via buildAppsCatalogReturnDestination.
      assert.deepEqual(
        buildAppsCatalogReturnDestination({
          id: 'apps',
          appSlug: 'parentos',
          appsGenre: 'lifestyle',
          appsSearch: 'parent',
        }),
        { id: 'apps', appsGenre: 'lifestyle', appsSearch: 'parent' },
      );
    } finally {
      store.navigation.dispose();
    }
  });

  it('excludes desktop-only needsRepair apps from readyToOpen while keeping dual-carrier web-openable needsRepair apps ready', async () => {
    await initI18n();
    await changeLocale('zh');

    const desktopOnlyCard = makeProduct({
      app_id: 'nimi.deeptutor',
      slug: 'deeptutor',
      display_name: 'DeepTutor',
      distribution_modes: ['desktop'],
      web: null,
    });
    const dualCarrierCard = makeProduct({
      app_id: 'nimi.parentos',
      slug: 'parentos',
      display_name: 'ParentOS',
      distribution_modes: ['desktop', 'hosted-web'],
      web: { url: 'https://parentos.nimi.xyz/', version: '0.1.10' },
    });
    const brokenDesktopOnly = makeEntry({
      appId: 'nimi.deeptutor',
      sourceClass: 'verified',
      displayName: 'DeepTutor',
      committedRelease: { version: '1.0.0', programFilesMissing: true },
    });
    const brokenDualCarrier = makeEntry({
      appId: 'nimi.parentos',
      sourceClass: 'verified',
      displayName: 'ParentOS',
      committedRelease: { version: '1.0.0', programFilesMissing: true },
    });

    const desktopRepairStatus = resolveUnifiedAppStatus({
      appId: 'nimi.deeptutor',
      product: desktopOnlyCard,
      allEntries: [brokenDesktopOnly, brokenDualCarrier],
      pending: [],
      language: 'zh',
      hostTarget: 'windows-x86_64',
    });
    assert.equal(desktopRepairStatus.stateKind, 'repair');
    assert.equal(desktopRepairStatus.needsRepair, true);
    assert.equal(desktopRepairStatus.readyToOpen, false, 'desktop-only needsRepair must NOT be readyToOpen');
    assert.deepEqual(desktopRepairStatus.cardBadges.map((b) => b.id), ['repair']);

    const suspendedDesktop = makeEntry({
      appId: desktopOnlyCard.app_id,
      committedRelease: { version: '1.0.0' },
      catalogTarget: { version: '1.0.0', policyBlocked: true },
    });
    const suspendedStatus = resolveUnifiedAppStatus({
      appId: desktopOnlyCard.app_id,
      product: desktopOnlyCard,
      allEntries: [suspendedDesktop],
      pending: [],
      language: 'zh',
    });
    assert.equal(suspendedStatus.actionPlan?.primary, null);
    assert.equal(suspendedStatus.readyToOpen, false);
    assert.equal(suspendedStatus.stateKind, 'blocked');
    await withCatalogView({
      unifiedDirectory: {
        status: 'loaded', home: makeHome(), products: [desktopOnlyCard],
        api: {
          home: async () => makeHome(),
          list: async () => ({ schema_version: 2, revision: REVISION, products: [desktopOnlyCard], next: null }),
          detail: async () => makeDetail(desktopOnlyCard),
        },
      },
      projection: { status: 'loaded', entries: [suspendedDesktop], catalogStatus: 'loaded', runtimeError: null },
    }, async (doc, render) => {
      const row = () => doc.querySelector('[data-testid="apps-rail-app-nimi.deeptutor"]')!.textContent!;
      assert.match(row(), /已暂停分发/);
      await render({
        hostTarget: 'macos-aarch64',
        projection: { status: 'loaded', entries: [], catalogStatus: 'loaded', runtimeError: null },
      });
      assert.match(row(), /当前系统暂不支持/);
    });

    const dualRepairStatus = resolveUnifiedAppStatus({
      appId: 'nimi.parentos',
      product: dualCarrierCard,
      allEntries: [brokenDesktopOnly, brokenDualCarrier],
      pending: [],
      language: 'zh',
      hostTarget: 'windows-x86_64',
    });
    assert.equal(dualRepairStatus.stateKind, 'repair');
    assert.equal(dualRepairStatus.needsRepair, true);
    assert.equal(dualRepairStatus.webOpenable, true);
    assert.equal(dualRepairStatus.readyToOpen, true, 'dual-carrier needsRepair with openable web remains readyToOpen');
    assert.deepEqual(dualRepairStatus.cardBadges.map((b) => b.id), ['repair', 'web']);

    const products = [desktopOnlyCard, dualCarrierCard];
    const directory: UnifiedDirectoryState = {
      status: 'loaded',
      home: makeHome(),
      products,
      api: {
        home: async () => makeHome(),
        list: async () => ({ schema_version: 2, revision: REVISION, products, next: null }),
        detail: async () => makeDetail(dualCarrierCard),
      },
    };
    const store = createAppStore();
    await withDom(async (dom) => {
      const root = createRoot(dom.window.document.getElementById('root')!);
      try {
        await act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <AppsPanelView
                  unifiedDirectory={directory}
                  destination={{ id: 'apps' }}
                  navigation={store.navigation}
                  onRefreshInstallCatalog={async () => {}}
                  hostTarget="windows-x86_64"
                  projection={{
                    status: 'loaded',
                    entries: [brokenDesktopOnly, brokenDualCarrier],
                    catalogStatus: 'loaded',
                    runtimeError: null,
                  }}
                  searchQuery=""
                  onSearchChange={() => {}}
                  selectedEntryKey={null}
                  requestedDetailSection={null}
                  navigationEntryKey="entry-1"
                  onCardAction={() => {}}
                  onBack={() => {}}
                  onOpenDeveloperMode={() => {}}
                  onImportLocal={() => {}}
                  onRetry={() => {}}
                  onAIConfigChanged={() => {}}
                  actionError={null}
                  pendingActions={[]}
                  installConfirmation={null}
                  onConfirmInstall={() => {}}
                  onCancelInstall={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        const doc = dom.window.document;
        // Both apps appear in the full rail before toggling "Ready to open".
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.deeptutor"]'));
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]'));

        // Toggle "Ready to open" ON -> desktop-only needsRepair hides, dual-carrier stays visible.
        const readyToggle = doc.querySelector<HTMLButtonElement>('[data-testid="apps-filter-installed-toggle"]');
        assert.ok(readyToggle);
        await act(async () => readyToggle.click());
        assert.equal(doc.querySelector('[data-testid="apps-rail-app-nimi.deeptutor"]'), null);
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]'));
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('keeps the selected local image across detail tabs and returns from the preview to the same tab', async () => {
    await initI18n();
    await changeLocale('zh');
    const entry = makeEntry({ appId: 'nimi.garden', sourceClass: 'local_development', displayName: 'Garden' });
    const preview = makeDetail(makeProduct({ app_id: 'nimi.garden', slug: 'garden', display_name: 'Garden' })).storefront!;
    preview.media.showcase[0]!.default.url = 'nimi-asset://project/first.webp';
    preview.media.showcase[1]!.default.url = 'nimi-asset://project/second.webp';
    preview.media.hero_banner!.default.url = 'nimi-asset://project/banner.webp';
    const selector = entry.localDevelopment!.selector;
    const store = createAppStore();
    await withDom(async (dom) => {
      let failed = false;
      let storefrontReads = 0;
      Object.assign(dom.window, {
        __NIMI_ELECTRON_TEST__: {
          invoke: async (command: string) => {
            if (command === 'local_development_project_readme') {
              return { selector, fileName: 'NIMI_APP.md', truncated: false, content: '# Garden', summary: null };
            }
            if (command === 'local_development_project_storefront') {
              storefrontReads += 1;
              return {
                selector,
                storefront: {
                  ...(failed ? { previewError: 'missing.webp' } : { preview }),
                  category: preview.primary_genre, defaultLocale: 'en', cover: null, gallery: [],
                  locales: [{
                    locale: 'zh', displayName: '花园', summary: '花园简介', tags: preview.tag_ids,
                    highlights: [{ title: '播种', description: '从一粒种子开始' }], introductionMarkdown: '# 花园指南',
                  }],
                },
              };
            }
          },
        },
      });
      const doc = dom.window.document;
      const root = createRoot(doc.getElementById('root')!);
      const render = (section: 'overview' | 'access') => act(async () => root.render(
        <AppStoreProvider store={store}>
          <TooltipProvider>
            <AppsDetailView
              entry={entry} sourceEntries={[]} requestedSection={section} navigationEntryKey="garden"
              onBack={() => {}} onOpenEntry={() => {}} onAction={() => {}} onAIConfigChanged={() => {}}
              activeAction={null} actionsDisabled={false} actionError={null}
            />
          </TooltipProvider>
        </AppStoreProvider>,
      ));
      try {
        const catalog = { appsGenre: 'lifestyle', appsCarrier: 'desktop', appsSearch: 'garden' } as const;
        await store.navigation.push({
          id: 'apps', appId: entry.identity.appId, appEntryKey: entry.identity.entryKey, ...catalog,
        });
        await render('overview');
        const currentImage = () => doc.querySelector('.sf-stage img')?.getAttribute('src');
        assert.equal(currentImage(), 'nimi-asset://project/first.webp');
        assert.equal(doc.querySelector('.sf-promo img')?.getAttribute('src'), 'nimi-asset://project/banner.webp');
        assert.equal(doc.querySelector('[data-testid="apps-detail-summary"]')?.textContent, '花园简介');
        assert.ok(doc.querySelector('header [data-testid="apps-detail-launch"]'));
        assert.equal(doc.querySelector('[data-testid="apps-dev-preview-open"]'), null);
        assert.match(doc.querySelector('.sf-facts')!.textContent!, /应用分类生活当前平台桌面版最近更新/);
        assert.equal(doc.querySelector('.sf-platforms')?.textContent, '本地优先');
        const about = doc.querySelector<HTMLDetailsElement>('details[data-testid="apps-about-section"]')!;
        assert.equal(about.open, false);
        assert.match(about.textContent!, /播种.*花园指南/s);
        await act(async () => doc.querySelector<HTMLButtonElement>('.sf-gallery [aria-label="下一张"]')!.click());
        assert.equal(currentImage(), 'nimi-asset://project/second.webp');
        assert.match(doc.querySelector('.sf-caption')!.textContent!, /说明 2/);
        const overview = doc.querySelector('header [role="tab"][aria-selected="true"]')!;
        await act(async () => doc.querySelector<HTMLButtonElement>('header [role="tab"][aria-selected="false"]')!.click());
        assert.deepEqual(store.navigation.getSnapshot().current.destination, {
          id: 'apps', appId: entry.identity.appId, appEntryKey: entry.identity.entryKey, appSection: 'access', ...catalog,
        });
        await render('access');
        assert.ok(doc.getElementById(overview.getAttribute('aria-controls')!)?.hidden);
        await act(async () => {
          await store.navigation.replace({
            ...store.navigation.getSnapshot().current.destination, devPreview: true,
          });
        });
        assert.equal(doc.querySelector('[data-testid="apps-detail-body"]'), null);
        assert.equal(currentImage(), 'nimi-asset://project/second.webp');
        await act(async () => doc.querySelector<HTMLButtonElement>('.sf-back')!.click());
        assert.equal(store.navigation.getSnapshot().current.destination.appSection, 'access');
        assert.equal(store.navigation.getSnapshot().current.destination.appsSearch, 'garden');
        assert.equal(store.navigation.getSnapshot().current.destination.devPreview, undefined);
        assert.equal(doc.querySelector('header [role="tab"][aria-selected="true"]')?.textContent, 'Nimi Access');
        await render('overview');
        assert.equal(currentImage(), 'nimi-asset://project/second.webp');
        assert.equal(storefrontReads, 1);

        failed = true;
        await act(async () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-dev-storefront-refresh"]')!.click());
        assert.equal(currentImage(), undefined);
        assert.match(doc.querySelector('[data-testid="apps-dev-preview-error"]')!.textContent!, /missing\.webp/);
        failed = false;
        await act(async () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-dev-preview-error"] button')!.click());
        assert.equal(currentImage(), 'nimi-asset://project/first.webp');
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('keeps the development preview artwork and copy separate while browsing screenshots', async () => {
    await initI18n();
    await changeLocale('en');
    const preview = makeDetail(makeProduct({ app_id: 'nimi.garden', slug: 'garden', display_name: 'Garden' })).storefront!;
    preview.media.logo_mark = {
      alt: { en: 'Garden wordmark' },
      default: { url: `https://media.nimi.ai/nimi.garden/${REVISION}.png`, width: 440, height: 104, media_type: 'image/png' },
    };

    await withDom(async (dom) => {
      const doc = dom.window.document;
      const root = createRoot(doc.getElementById('root')!);
      try {
        await act(async () => {
          root.render(<DevelopmentStorefrontPage preview={preview} language="en" onBack={() => {}} />);
        });
        assert.equal(doc.querySelector('.sf-detail-identity h2')?.textContent, 'Garden');
        assert.equal(doc.querySelector('.sf-detail-identity img')?.getAttribute('src'), preview.media.icon.default.url);
        const promo = doc.querySelector<HTMLImageElement>('.sf-promo img');
        assert.ok(promo);
        assert.equal(promo.src, preview.media.hero_banner!.default.url);
        assert.equal(promo.style.objectFit, 'contain');
        assert.equal(doc.querySelector('.sf-promo')?.textContent, '');
        assert.equal(doc.querySelector('.sf-summary-copy .sf-tagline')?.textContent, 'English tagline');
        assert.match(doc.querySelector('.sf-summary-copy')?.textContent ?? '', /English summary/);

        const next = doc.querySelector<HTMLButtonElement>('.sf-experience button[aria-label="Next image"]');
        assert.ok(next);
        await act(async () => next.click());
        assert.equal(doc.querySelector('[role="tabpanel"] img')?.getAttribute('src'), preview.media.showcase[1]!.default.url);
        assert.equal(doc.querySelector('.sf-promo img')?.getAttribute('src'), preview.media.hero_banner!.default.url);
        const card = doc.querySelector('section[aria-label="340 pixel card preview"]');
        assert.ok(card);
        assert.ok(doc.querySelector('.sf-introduction')!.compareDocumentPosition(card) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
        assert.equal(card.querySelector('.sf-card-art img')?.getAttribute('src'), preview.media.capsule_wide.default.url);
        assert.ok(doc.querySelector('img[alt="Garden wordmark"]'));

        const noBanner = { ...preview, media: { ...preview.media, hero_banner: undefined } };
        await act(async () => {
          root.render(<DevelopmentStorefrontPage preview={noBanner} language="fr" onBack={() => {}} />);
        });
        assert.equal(doc.querySelector('.sf-promo img')?.getAttribute('src'), preview.media.capsule_wide.default.url);
        assert.equal(doc.querySelector('.sf-summary-copy .sf-tagline')?.textContent, '中文标语');
      } finally {
        await act(async () => root.unmount());
      }
    });
  });

  it('surfaces missing locale introduction files explicitly in DevelopmentStorefrontPage instead of silently rendering default-locale copy', async () => {
    await initI18n();
    await changeLocale('zh');

    const preview: LocalDevelopmentStorefrontPreview = {
      default_locale: 'en',
      primary_genre: 'lifestyle',
      secondary_genres: [],
      tag_ids: [],
      accent_color: '#257050',
      surface_tone: 'light',
      missing_introductions: [{ locale: 'zh', file: 'NIMI_APP.zh.md' }],
      locales: {
        en: {
          display_name: 'Garden',
          tagline: 'Quiet notes',
          summary: 'Garden summary',
          highlights: [],
          introduction_markdown: '# Garden English Only',
        },
        zh: {
          display_name: '花园',
          tagline: '安静的笔记',
          summary: '花园简介',
          highlights: [],
          introduction_markdown: '',
        },
      },
      media: {
        icon: {
          alt: { en: 'Garden', zh: '花园' },
          default: { url: `https://media.nimi.ai/nimi.garden/${SHA_1}.png`, width: 512, height: 512, media_type: 'image/png' },
        },
        capsule_wide: {
          alt: { en: 'Garden', zh: '花园' },
          default: { url: `https://media.nimi.ai/nimi.garden/${SHA_2}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
        },
        hero_banner: {
          alt: { en: 'Garden', zh: '花园' },
          default: { url: `https://media.nimi.ai/nimi.garden/${SHA_3}.webp`, width: 1920, height: 820, media_type: 'image/webp' },
        },
        showcase: [
          {
            id: 'shot-1',
            kind: 'poster',
            target_carrier: 'desktop',
            is_fictional_sample: false,
            title: { en: 'Shot 1', zh: '图 1' },
            caption: { en: 'Caption 1', zh: '说明 1' },
            alt: { en: 'Alt 1', zh: '图 1' },
            default: { url: `https://media.nimi.ai/nimi.garden/${SHA_4}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
          },
          {
            id: 'shot-2',
            kind: 'poster',
            target_carrier: 'desktop',
            is_fictional_sample: false,
            title: { en: 'Shot 2', zh: '图 2' },
            caption: { en: 'Caption 2', zh: '说明 2' },
            alt: { en: 'Alt 2', zh: '图 2' },
            default: { url: `https://media.nimi.ai/nimi.garden/${SHA_5}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
          },
        ],
      },
    };

    await withDom(async (dom) => {
      const root = createRoot(dom.window.document.getElementById('root')!);
      try {
        // Previewing missing zh locale renders both summary banner + current-locale callout and NEVER English fallback copy.
        await act(async () => {
          root.render(<DevelopmentStorefrontPage preview={preview} language="zh" onBack={() => {}} />);
        });
        const doc = dom.window.document;
        const summaryAlert = doc.querySelector('[data-testid="apps-dev-preview-missing-introductions"]');
        const currentAlert = doc.querySelector('[data-testid="apps-dev-preview-missing-current-introduction"]');
        assert.ok(summaryAlert);
        assert.match(summaryAlert.textContent ?? '', /NIMI_APP\.zh\.md/);
        assert.ok(currentAlert);
        assert.match(currentAlert.textContent ?? '', /NIMI_APP\.zh\.md/);
        assert.equal(doc.body.textContent?.includes('Garden English Only'), false);

        // Switching to en still warns about missing zh at the top, while rendering en's actual markdown.
        await act(async () => {
          root.render(<DevelopmentStorefrontPage preview={preview} language="en" onBack={() => {}} />);
        });
        assert.ok(doc.querySelector('[data-testid="apps-dev-preview-missing-introductions"]'));
        assert.equal(doc.querySelector('[data-testid="apps-dev-preview-missing-current-introduction"]'), null);
        assert.ok(doc.body.textContent?.includes('Garden English Only'));
      } finally {
        await act(async () => root.unmount());
      }
    });
  });
});

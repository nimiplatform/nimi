import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { appHome, assertDiscovery, discoveryPage } from '../../../packages/storefront-ui/test/discovery-cases.js';
import { TooltipProvider } from '@nimiplatform/kit/ui';
import { createNimiError } from '@nimiplatform/sdk';
import {
  AppPackageJobKind,
  AppPackageJobPhase,
  AppPackageProgressBasis,
  AppPackageSourceClass,
  AppPackageTerminalResult,
  ReasonCode,
  type AppPackageJob,
  type ApprovedAppCatalogTarget,
  type CommittedAppRelease,
} from '@nimiplatform/sdk/runtime/wire-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAppsDirectory } from '../src/shell/renderer/features/apps/use-apps-directory.js';
import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import type { StorefrontCard, StorefrontDetail, StorefrontHome, StorefrontPage } from '@nimiplatform/storefront-ui/core';
import { AppStoreProvider } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';
import { validateHomeDestination } from '../src/shell/renderer/app-shell/providers/home-navigation.js';
import { changeLocale, initI18n } from '../src/shell/renderer/i18n/index.js';
import { createDesktopQueryClient } from '../src/shell/renderer/infra/query-client/query-client.js';
import { AppsPanelView, type AppsPanelViewProps } from '../src/shell/renderer/features/apps/apps-panel-view.js';
import { AppsPanel } from '../src/shell/renderer/features/apps/apps-panel.js';
import { AppsDownloadsProvider } from '../src/shell/renderer/features/apps/apps-downloads-context.js';
import { DesktopRendererBindingProvider } from '../src/shell/renderer/renderer/binding-context.js';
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

function makeProduct(overrides: Partial<StorefrontCard> & { app_id: string; slug: string; display_name: string; freshUntil?: number }): StorefrontCard & { freshUntil: number } {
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
    freshUntil: Date.now() + 60_000,
    ...rest,
    web: rest.web ? { client_id: slug + '.web', ...rest.web } : null,
  };
}

function makeDetail(card: StorefrontCard, extra: Partial<StorefrontDetail> = {}): StorefrontDetail {
  return {
    ...card,
    schema_version: 2,
    revision: REVISION,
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
    has_bundled_apps: false,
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
  props: Partial<AppsPanelViewProps> & Pick<AppsPanelViewProps, 'unifiedDirectory'>,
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
              onCardAction={() => {}} onBack={() => {}}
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
  it('groups the rail by usable entry, preserving exceptional states and omitting empty groups', async () => {
    const products = ['dual', 'online', 'download', 'install', 'broken'].map(slug => {
      const hasWeb = slug === 'dual' || slug === 'online';
      return makeProduct({
        app_id: 'nimi.' + slug, slug, display_name: slug,
        distribution_modes: hasWeb ? ['desktop', 'hosted-web'] : ['desktop'],
        web: hasWeb ? { url: `https://${slug}.nimi.xyz/`, version: '1.0.0' } : null,
      });
    });
    const home = makeHome();
    const desktop = makeEntry({ appId: 'nimi.dual', committedRelease: {} });
    const entries = [
      desktop,
      makeEntry({ appId: 'nimi.download', packageJob: {} }),
      makeEntry({ appId: 'nimi.broken', committedRelease: { programFilesMissing: true } }),
    ];
    const projection = { status: 'loaded', entries, catalogStatus: 'loaded', runtimeError: null } as const;
    await withCatalogView({
      projection, hostTarget: 'windows-x86_64',
      unifiedDirectory: {
        status: 'loaded', home, products,
        api: {
          home: async () => home,
          list: async () => ({ schema_version: 2, revision: REVISION, products, next: null }),
          detail: async slug => makeDetail(products.find(p => p.slug === slug)!),
        },
      },
    }, async (doc, render) => {
      const sections = () => [...doc.querySelectorAll('[data-app-rail-list] section')].map(section => [
        section.querySelector('h2')?.textContent,
        ...[...section.querySelectorAll('.desktop-sidebar__label')].map(label => label.textContent),
      ]);
      const row = (slug: string) => doc.querySelector<HTMLButtonElement>(`[data-testid="apps-rail-app-nimi.${slug}"]`)!;
      assert.deepEqual(sections(), [
        ['本机可打开', 'dual'], ['进行中', 'download'], ['网页可打开', 'online'],
        ['需要修复', 'broken'], ['可安装', 'install'],
      ]);
      assert.match(row('download').textContent!, /正在下载/);
      assert.match(row('broken').textContent!, /需要修复/);
      const cardStatus = (slug: string) => doc.querySelector(
        `.sf-discovery-results [data-app-id="nimi.${slug}"] .sf-discovery-status`,
      )?.textContent;
      assert.equal(cardStatus('dual'), '已安装');
      assert.equal(cardStatus('download'), '下载中 50%');
      assert.equal(cardStatus('broken'), '需要修复');
      assert.equal(cardStatus('online'), '网页可用');
      assert.equal(cardStatus('install'), '需安装');
      assert.equal(row('online').querySelector('.desktop-sidebar__label ~ * svg'), null);
      assert.equal(row('install').querySelector('.desktop-sidebar__label ~ * svg'), null);
      row('online').focus();
      row('online').dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      assert.equal(doc.activeElement, row('broken'));
      await render({ searchQuery: 'dual', projection: { ...projection, entries: [] } });
      assert.deepEqual(sections(), [['网页可打开', 'dual']]);
      await render({ searchQuery: 'dual', projection: { ...projection, entries: [{
        ...desktop, run: { launchSelector: [1], state: 'running', accessAvailable: true, accessReasonCode: '', message: '' },
      }] } });
      assert.deepEqual(sections(), [['本机可打开', 'dual']]);
      assert.match(row('dual').textContent!, /运行中/);
    });
  });

  it('keeps the title and cards stable during slow catalog reads and offers retry only on failure', async (t) => {
    const home = makeHome();
    const product = makeProduct({ app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes' });
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products: [product], next: null }),
      detail: async () => makeDetail(product),
    };
    const ready = { status: 'loaded', entries: [], catalogStatus: 'loaded', runtimeError: null } as const;
    const cached = { ...ready, catalogStatus: 'stale' } as const;
    const pending = { ...cached, catalogRefreshInProgress: true };
    let retries = 0;
    const directory: UnifiedDirectoryState = { status: 'loaded', home, products: [product], api };
    await withCatalogView({
      unifiedDirectory: directory,
      onRefreshInstallCatalog: async () => { retries++; },
    }, async (doc, render) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms); });
      const title = doc.querySelector('[data-testid="apps-library-title"]')!;
      const card = doc.querySelector('[data-app-id="nimi.notes"] .sf-discovery-open');
      assert.ok(card);
      const retry = () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-catalog-stale-retry"]');
      const assertQuiet = () => {
        assert.equal(title.closest('header')!.querySelector('[role="status"], .animate-spin'), null);
        assert.equal(doc.querySelector('[data-sf-skeleton], [data-testid="apps-panel-loading"]'), null);
        assert.equal(doc.querySelector('[data-app-id="nimi.notes"] .sf-discovery-open'), card);
        assert.equal(retry(), null);
      };
      await render({ projection: { ...ready, catalogStatus: 'loading' } });
      await tick(1000);
      assertQuiet();
      await render({ projection: pending });
      await tick(3000);
      assertQuiet();

      await render({ projection: cached });
      assert.ok(doc.body.textContent?.includes('目录刷新失败'));
      await act(async () => retry()!.click());
      assert.equal(retries, 1);
      await render({ projection: pending });
      await tick(3000);
      assertQuiet();
      await render({ projection: ready });
      assertQuiet();

      let allRetries = 0;
      const onRetry = () => { allRetries++; };
      await render({ unifiedDirectory: { ...directory, refreshFailed: true }, onRetry });
      assert.ok(doc.body.textContent?.includes('仍可浏览上次加载的内容'));
      assert.equal(doc.querySelector('[data-app-id="nimi.notes"] .sf-discovery-open'), card);
      await act(async () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-directory-unavailable"] button')!.click());
      assert.equal(allRetries, 1);

      await render({ projection: { ...ready, catalogStatus: 'unavailable' } });
      assert.ok(retry(), 'a populated public directory must not mask the failed install catalog');
      assert.ok(doc.body.textContent?.includes('无法加载应用目录'));
      await render({
        unifiedDirectory: { status: 'unavailable', home: null, products: [], api },
        projection: { ...ready, catalogStatus: 'unavailable' },
        onRetry,
      });
      assert.deepEqual([...doc.querySelectorAll('button')].filter(b => b.textContent === '重试'), [retry()]);
      await act(async () => retry()!.click());
      assert.equal(allRetries, 2);
      assert.equal(retries, 1, 'when both reads failed, use the combined retry only');
      await render({ projection: ready, unifiedDirectory: { ...directory, home: null, revisionMismatch: true }, onRetry });
      await act(async () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-directory-recheck"]')!.click());
      assert.equal(allRetries, 3);
      t.mock.timers.reset();
    });
  });

  it('reuses the last complete public directory on return, including empty results, until the session is cleared', async () => {
    const client = createDesktopQueryClient();
    const notes = makeProduct({ app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes', web: { url: 'https://notes.nimi.xyz/', version: '1.0.0' } });
    const page = (products: StorefrontCard[], next: string | null = null): StorefrontPage => ({
      schema_version: 2, revision: REVISION, products, next,
    });
    let read = Promise.withResolvers<StorefrontPage>();
    const requests: (string | undefined)[] = [];
    const pages: StorefrontPage[] = [];
    const api: StorefrontDirectory = {
      home: async () => makeHome(),
      list: ({ after }) => {
        requests.push(after);
        if (requests.length === 2) return Promise.resolve(page([], 'more'));
        if (pages.length) return Promise.resolve(pages.shift()!);
        return read.promise;
      },
      detail: async () => makeDetail(notes),
    };
    await withDom(async dom => {
      const root = createRoot(dom.window.document.getElementById('root')!);
      const store = createAppStore();
      const catalog = async () => ({ hostTarget: 'windows-x86_64', targets: [], status: 'loaded' as const, updatedAtUnixMs: 1, refreshInProgress: false });
      let directory!: UnifiedDirectoryState;
      const notesUrl = () => resolveUnifiedAppResults({
        directory, loadedEntries: [], pendingActions: [], language: 'en', searchQuery: '', filterId: 'all', sourceFilter: 'all',
      }).statusByAppId.get(notes.app_id)?.webUrl;
      let refresh = 0;
      function Directory() {
        directory = useAppsDirectory(api, {}, refresh, 'windows-x86_64', catalog);
        return null;
      }
      const show = (visible: boolean) => act(async () => {
        root.render(<AppStoreProvider store={store}><QueryClientProvider client={client}>
          {visible && <Directory />}
        </QueryClientProvider></AppStoreProvider>);
      });
      const refetch = () => { refresh++; return show(true); };
      const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      try {
        await show(true);
        assert.equal(directory.status, 'loading');
        read.resolve(page([notes]));
        await settle();
        assert.deepEqual(directory.products, [notes]);
        assert.equal(notesUrl(), notes.web!.url);
        await show(false);
        read = Promise.withResolvers<StorefrontPage>();
        await show(true);
        await settle();
        assert.deepEqual(requests, [undefined, undefined, 'more']);
        assert.equal(directory.status, 'loaded');
        assert.deepEqual(directory.products, [notes], 'an unfinished refresh must not publish a partial page');
        assert.equal(notesUrl(), null, 'a restored card cannot launch its cached web URL while revalidating');
        assert.equal(directory.refreshFailed, false);
        read.reject(new Error('Directory offline'));
        await settle();
        assert.equal(directory.refreshFailed, true);
        assert.deepEqual(directory.products, [notes]);

        for (const invalidPages of [
          [page([], 'second'), { ...page([]), revision: 'c'.repeat(64) }],
          [page([], 'loop'), page([], 'loop')],
          [page([notes], 'second'), page([notes])],
        ]) {
          pages.push(...invalidPages);
          await refetch();
          await settle();
          assert.equal(directory.refreshFailed, true);
          assert.deepEqual(directory.products, [notes], 'an inconsistent refresh must preserve the last complete directory');
        }

        const fifth = makeProduct({ app_id: 'nimi.calendar', slug: 'calendar', display_name: 'Calendar' });
        pages.push(page([], 'two'), page([], 'three'), page([], 'four'), page([], 'five'), page([fifth]));
        await refetch();
        await settle();
        assert.deepEqual(requests.slice(-5), [undefined, 'two', 'three', 'four', 'five']);
        assert.deepEqual(directory.products, [fifth], 'the last page is part of the cached directory');

        read = Promise.withResolvers<StorefrontPage>();
        await refetch();
        await settle();
        assert.equal(directory.refreshFailed, false);
        assert.deepEqual(directory.products, [fifth]);
        read.resolve(page([]));
        await settle();
        assert.deepEqual(directory.products, []);
        await show(false);
        read = Promise.withResolvers<StorefrontPage>();
        await show(true);
        assert.equal(directory.status, 'loaded', 'a successful empty directory is still a completed read');
        await show(false);
        client.clear();
        await show(true);
        assert.equal(directory.status, 'loading');
      } finally {
        await act(async () => root.unmount());
        client.clear();
        store.navigation.dispose();
      }
    });
  });

  it('keeps the public catalog skeleton through local inventory updates until the directory resolves', async () => {
    const home = makeHome();
    const product = makeProduct({ app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes' });
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products: [product], next: null }),
      detail: async () => makeDetail(product),
    };
    const directory: UnifiedDirectoryState = { status: 'loading', products: [], home: null, api };
    await withCatalogView({ unifiedDirectory: directory }, async (doc, render) => {
      const loading = () => doc.querySelector('.sf-discovery-results[aria-busy="true"]');
      assert.equal(loading()?.querySelector('h3')?.textContent, '全部应用');
      assert.ok(loading()?.querySelector('.sf-discovery-grid .sf-discovery-cover'));
      assert.equal(doc.querySelector('[data-testid="apps-empty-local-development"], [data-testid="apps-public-empty"]'), null);

      await render({ projection: null });
      assert.ok(loading());
      const local = makeEntry({ appId: 'nimi.local', sourceClass: 'local_development' });
      const projection = { status: 'loaded', entries: [local], catalogStatus: 'loaded', runtimeError: null } as const;
      await render({ projection });
      assert.ok(doc.querySelector('[data-testid="apps-home-recent"] button'));
      assert.ok(loading());
      await render({ projection, searchQuery: 'notes' });
      assert.equal(loading()?.querySelector('h3')?.textContent, '公开应用');
      assert.equal(doc.querySelector('[data-testid="apps-local-results"]'), null);

      await render({ projection, unifiedDirectory: { ...directory, status: 'loaded', home, products: [product] } });
      assert.equal(loading(), null);
      assert.equal(doc.querySelector('.sf-discovery-results h3')?.textContent, '全部应用 1');
      assert.ok(doc.querySelector('[data-app-id="nimi.notes"] .sf-discovery-open'));
    });
  });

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
    }, async (doc, render) => {
      const recent = doc.querySelector('[data-testid="apps-home-recent"]')!;
      const tile = (id: string) => recent.querySelector<HTMLButtonElement>('[data-view-key="recent-nimi.' + id + '"]');
      const click = (button: HTMLButtonElement) => act(async () => button.click());
      const command = (name: string) => [...recent.querySelectorAll('button')].find(button => button.textContent === name)!;
      assert.equal(recent.querySelectorAll('[data-view-key]').length, 6);
      assert.equal(doc.querySelector('[data-testid="apps-rail-app-nimi.zhiyu"]'), null);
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
      assert.equal(doc.querySelector('[data-testid="apps-home-recent"]'), null);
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
        app_id: 'nimi.zhiyu', slug: 'zhiyu', display_name: 'Zhiyu', distribution_modes: ['desktop'], blocked: true,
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
    assert.deepEqual(sourceResults('installed', false).unifiedRows.map(row => row.appId), ['nimi.notes']);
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
      const desktop = platform('桌面版');
      const viewport = doc.querySelector('.sf-discovery-results')!.closest('.home-stage-scroll-viewport')!;
      assert.ok(viewport.querySelector('[data-testid="apps-home-recent"]'));
      assert.equal(viewport.contains(desktop), false);
      assert.equal([...doc.querySelectorAll('button')].some(button => button.textContent === '全部应用'), false);
      await act(async () => { desktop.focus(); desktop.click(); });
      assert.equal(doc.activeElement, desktop);
      assert.equal(viewport.querySelector('[data-testid="apps-home-recent"]'), null);
      assert.ok(viewport.querySelector('[data-testid="apps-local-results"]'));
      await act(async () => platform('网页可用').click());
      assert.equal(platform('桌面版'), desktop);
      assert.equal(doc.querySelectorAll('[data-app-row]').length, 0, 'a declared Web carrier without a URL cannot open');
      assert.equal(doc.querySelector('.sf-discovery-app'), null);
      assert.ok(doc.querySelector('[data-testid="apps-rail-reset-filters"]'));
      assert.equal(localButtons().length, 0);
      assert.equal(platform('随 Nimi 预装'), undefined);
      await act(async () => platform('全部方式').click());
      assert.equal(platform('桌面版'), desktop);
      assert.ok(viewport.querySelector('[data-testid="apps-home-recent"]'));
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

  it('shows only the selected catalog identity while waiting and ignores late details after a switch', async () => {
    const first = makeProduct({ app_id: 'nimi.first', slug: 'first', display_name: 'First' });
    const second = makeProduct({ app_id: 'nimi.second', slug: 'second', display_name: 'Second' });
    const products = [first, second];
    const home = makeHome();
    const firstRead = Promise.withResolvers<StorefrontDetail>();
    const secondRead = Promise.withResolvers<StorefrontDetail>();
    const reads: string[] = [];
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products, next: null }),
      detail: (slug) => {
        reads.push(slug);
        return slug === first.slug ? firstRead.promise : secondRead.promise;
      },
    };
    const directory: UnifiedDirectoryState = { status: 'loaded', products, home, api };
    await withCatalogView({
      selectedProductSlug: first.slug,
      hostTarget: 'windows-x86_64',
      unifiedDirectory: { status: 'loading', products: [], home: null, api },
    }, async (doc, render) => {
      const detail = () => doc.querySelector('[data-testid="apps-store-detail-root"]')!;
      assert.ok(detail().querySelector('[aria-busy="true"]'));
      assert.equal(detail().querySelector('.sf-prerequisites'), null);
      assert.equal(detail().querySelector('h1'), null);
      await render({ unifiedDirectory: directory });
      assert.equal(detail().querySelector('h1')?.textContent, 'First');
      assert.equal(detail().querySelector('.sf-icon img')?.getAttribute('src'), first.media.icon.default.url);
      assert.deepEqual(reads, ['first']);

      await render({ unifiedDirectory: directory, selectedProductSlug: second.slug });
      await act(async () => firstRead.resolve(makeDetail(first)));
      assert.equal(detail().querySelector('h1')?.textContent, 'Second');
      assert.match(detail().textContent!, /Second 简介/);
      assert.ok(detail().querySelector('[role="status"]'));
      assert.deepEqual([...detail().querySelectorAll('button')].map(b => b.textContent), ['返回应用']);
      await act(async () => secondRead.resolve(makeDetail(second)));
      assert.equal(detail().querySelector('[aria-busy="true"]'), null);
      assert.ok(detail().querySelector('[data-testid="apps-store-detail-install"]'));

      const refresh = Promise.withResolvers<StorefrontDetail>();
      const updated = { ...directory, api: { ...api, detail: () => refresh.promise } };
      const gallery = detail().querySelector('.sf-gallery');
      assert.ok(gallery);
      await render({ unifiedDirectory: updated, selectedProductSlug: second.slug });
      assert.equal(detail().querySelector('.sf-gallery'), gallery);
      await act(async () => refresh.resolve(makeDetail(second, { summaries: { zh: '新简介' } })));
      assert.equal(detail().querySelector('.sf-detail-identity p')?.textContent, '新简介');
    });
  });

  it('lets a failed detail retry in place with a working Back action during the new read', async () => {
    const card = makeProduct({ app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes' });
    const home = makeHome();
    const retry = Promise.withResolvers<StorefrontDetail>();
    let attempts = 0;
    let backs = 0;
    const api: StorefrontDirectory = {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: REVISION, products: [card], next: null }),
      detail: async () => {
        if (++attempts === 1) throw new Error('storefront-directory-unavailable');
        return retry.promise;
      },
    };
    await withCatalogView({
      selectedProductSlug: card.slug,
      unifiedDirectory: { status: 'loaded', products: [card], home, api },
      onBack: () => { backs++; },
    }, async doc => {
      const root = doc.querySelector('[data-testid="apps-store-detail-root"]')!;
      assert.match(root.textContent!, /暂时无法读取应用详情/);
      await act(async () => root.querySelector<HTMLButtonElement>('button.sf-action')!.click());
      assert.equal(attempts, 2);
      assert.equal(root.querySelector('h1')?.textContent, 'Notes');
      assert.ok(root.querySelector('[aria-busy="true"]'));
      await act(async () => root.querySelector<HTMLButtonElement>('button.sf-back')!.click());
      assert.equal(backs, 1);
      await act(async () => retry.resolve(makeDetail(card)));
      assert.ok(root.querySelector('.sf-gallery'));
    });
  });

  it('shows the selected platform on cards without losing long names, repair notices or Web access', async () => {
    const name = 'StoryForge 故事熔炉（小说工作台）';
    const product = makeProduct({
      app_id: 'nimi.story', slug: 'story', display_name: name, origin: 'open-source-adapted',
      distribution_modes: ['desktop', 'hosted-web'],
      web: { url: 'https://story.nimi.xyz/', version: '1.0.0' },
    });
    const home = makeHome();
    const products = [product];
    await withCatalogView({
      hostTarget: 'windows-x86_64',
      unifiedDirectory: {
        status: 'loaded', home, products,
        api: {
          home: async () => home,
          list: async () => ({ schema_version: 2, revision: REVISION, products, next: null }),
          detail: async () => makeDetail(product),
        },
      },
    }, async (doc, render) => {
      const card = () => doc.querySelector('.sf-discovery-results [data-app-id="nimi.story"]')!;
      const status = () => card().querySelector('.sf-discovery-status')?.textContent;
      const choose = (label: string) => act(async () => {
        [...doc.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(el => el.textContent === label)!.click();
      });
      assert.equal(card().querySelector('.sf-discovery-open')?.getAttribute('aria-label'), name + ' · 查看应用');
      assert.doesNotMatch(card().textContent!, /开源适配|未安装|MB/);
      assert.equal(status(), '网页可用');
      await choose('桌面版');
      assert.equal(status(), '需安装');
      await render({ hostTarget: 'macos-aarch64' });
      assert.equal(status(), '设备不支持');
      await choose('网页可用');
      assert.equal(status(), undefined);
      await render({ projection: {
        status: 'loaded', catalogStatus: 'loaded', runtimeError: null,
        entries: [makeEntry({ appId: product.app_id, committedRelease: { programFilesMissing: true } })],
      } });
      assert.equal(status(), '桌面需修复');
      await choose('全部方式');
      assert.equal(status(), '桌面需修复 · 网页可用');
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
      const button = (label: string) => [...doc.querySelectorAll<HTMLButtonElement>('.sf-discovery button')]
        .find(node => node.getAttribute('aria-label') === label || node.textContent === label)!;
      const click = (label: string) => act(async () => button(label).click());
      const visible = () => [...doc.querySelectorAll('.sf-discovery-results [data-app-id]')].map(el => el.getAttribute('data-app-id'));
      assert.deepEqual(reads, ['first']);
      assert.equal(doc.querySelector('.sf-discovery .sf-origin'), null);
      assert.equal(doc.querySelector('.sf-discovery-results [data-app-id="nimi.second"] .sf-discovery-status')?.textContent, '网页可用');
      assert.equal(doc.querySelectorAll('.sf-discovery-thumbs img').length, 3);
      await click('图 1');
      assert.equal(doc.querySelector('.sf-discovery-art img')?.getAttribute('src'), makeDetail(first).storefront!.media.showcase[0]!.default.url);
      await click('下一款精选');
      assert.deepEqual(reads, ['first', 'second']);
      await click('网页可用');
      assert.deepEqual(visible(), ['nimi.second']);
      assert.equal(doc.querySelector('.sf-discovery-results .sf-discovery-status'), null);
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

    // A Web entry is usable without installing desktop. Private copies do not affect this state.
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
    assert.deepEqual(statusZh.cardBadges.map(b => b.label), ['网页可用']);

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
        const renderCatalog = (
          recent: StorefrontCard[],
          hostTarget = 'windows-x86_64',
          entries = [privateInscape],
        ) => act(async () => {
          root.render(
            <AppStoreProvider store={store}>
              <TooltipProvider>
                <AppsPanelView
                  unifiedDirectory={directory}
                  destination={{ id: 'apps' }}
                  navigation={store.navigation}
                  hostTarget={hostTarget}
                  onOpenExternal={async (url) => { openedExternal.push(url); }}
                  recentWeb={{ products: recent, open: (url) => { openedExternal.push(url); } }}
                  projection={{
                    status: 'loaded',
                    entries,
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

        assert.equal(doc.querySelector('[data-testid="bundled-zhiyu"]'), null);
        const recentSection = doc.querySelector('[data-testid="apps-home-recent"]');
        assert.ok(recentSection);
        const continueGrid = recentSection.querySelector('.grid');
        assert.ok(continueGrid);
        assert.equal(continueGrid.children.length, 1, 'only the real local app belongs in Continue');
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-parentos"]'), null, 'never-opened web catalog app must not be injected into Continue');
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-inscape"]'), null, 'same-appId web row must not appear in Continue');
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-extra-a"]'), null, 'never-opened web-only app must not be injected into Continue');
        assert.equal(recentSection.querySelector('[data-testid="apps-continue-web-extra-b"]'), null, 'never-opened web-only app must not be injected into Continue');

        // Both ParentOS (ready via web, with localized icon override) and DeepTutor (muted available) appear in rail before filter.
        const railParentos = doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]');
        assert.ok(railParentos);
        assert.equal(railParentos.querySelector('img')?.getAttribute('src'), zhIconUrl, 'Left rail must resolve locale icon override');
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.deeptutor"]'));
        assert.ok(railParentos.textContent?.includes('网页可打开 · 桌面未安装'));
        assert.equal(doc.querySelector('.sf-discovery-results [data-app-id="nimi.parentos"] .sf-discovery-status')?.textContent, '网页可用');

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

        await renderCatalog([], 'macos-aarch64');
        const macRow = doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]');
        assert.match(macRow?.textContent ?? '', /当前操作系统暂不支持桌面安装，可直接使用网页版/);
        assert.doesNotMatch(macRow?.textContent ?? '', /桌面未安装/);

        const staging = makeEntry({
          appId: 'nimi.parentos',
          packageJob: { phase: AppPackageJobPhase.STAGING, bytesCompleted: '1024000' },
        });
        await renderCatalog([], 'windows-x86_64', [staging]);
        const installing = doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]');
        assert.match(installing?.textContent ?? '', /正在准备发布文件/);
        assert.doesNotMatch(installing?.textContent ?? '', /正在下载|100%/);
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('keeps ordinary versions in specs and attaches requirements and errors to the detail actions', async () => {
    const product = makeProduct({
      app_id: 'nimi.studio', slug: 'studio', display_name: 'Studio',
      distribution_modes: ['desktop', 'hosted-web'],
      web: { url: 'https://studio.nimi.xyz/', version: '1.2.0' },
      capabilities: ['text.generate'],
    });
    const home = makeHome();
    const products = [product];
    const projection = (entry: DesktopAppsEntry) => ({
      status: 'loaded', entries: [entry], catalogStatus: 'loaded', runtimeError: null,
    } as const);
    await withCatalogView({
      selectedProductSlug: product.slug, hostTarget: 'windows-x86_64',
      unifiedDirectory: {
        status: 'loaded', home, products,
        api: {
          home: async () => home,
          list: async () => ({ schema_version: 2, revision: REVISION, products, next: null }),
          detail: async () => makeDetail(product),
        },
      },
      onOpenExternal: async () => { throw new Error('browser unavailable'); },
    }, async (doc, render) => {
      const detail = doc.querySelector('[data-testid="apps-store-detail-root"]')!;
      const actions = () => detail.querySelector('.sf-detail-head .sf-actions')!;
      assert.equal(detail.querySelector('.sf-detail-identity .sf-origin')?.textContent, 'Nimi 原生');
      assert.match(actions().querySelector('[data-testid="apps-store-detail-install"]')!.textContent!, /安装桌面版 · 12\.0 MB/);
      assert.equal(detail.querySelector('.sf-prerequisites'), null);
      assert.doesNotMatch(detail.textContent!, /网页可打开 · 桌面未安装|v1\.[02]\.0/);
      const web = actions().querySelector<HTMLButtonElement>('[data-testid="apps-store-detail-open-web"]')!;
      const hint = doc.getElementById(web.getAttribute('aria-describedby')!);
      assert.ok(hint && actions().contains(hint));
      assert.match(hint.textContent!, /主电脑在线且可直连[\s\S]*Nimi Home 确认/);
      await act(async () => web.click());
      assert.match(actions().querySelector('[role="alert"]')!.textContent!, /无法打开浏览器/);

      await render({
        destination: { id: 'apps', appSlug: product.slug, appSection: 'specs' },
        projection: projection(makeEntry({
          appId: product.app_id, catalogTarget: { policyBlocked: true, policyReason: '暂缓安装' },
        })),
      });
      const specs = detail.querySelector('.sf-specs')!;
      assert.match(specs.textContent!, /Windows x64v1\.0\.0/);
      assert.match(specs.textContent!, /网页版v1\.2\.0/);
      const install = actions().querySelector<HTMLButtonElement>('[data-testid="apps-store-detail-install"]')!;
      assert.ok(install.disabled);
      assert.match(doc.getElementById(install.getAttribute('aria-describedby')!)!.textContent!, /暂缓安装/);

      await render({
        projection: projection(makeEntry({
          appId: product.app_id, committedRelease: { version: '0.9.0' }, catalogTarget: { version: '1.0.0' },
        })),
      });
      assert.equal(actions().querySelector('[data-testid="apps-store-detail-update"]')?.textContent, '更新 0.9.0 → 1.0.0');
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
        assert.match(doc.querySelector('[data-testid="apps-detail-web-prerequisite"]')?.textContent ?? '', /main PC to be online and directly reachable/i);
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
                  hostTarget="macos-aarch64"
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        assert.ok(doc.querySelector('[data-testid="apps-store-detail-open-web"]'));
        assert.equal(doc.querySelector('[data-testid="apps-store-detail-install"]'), null);
        assert.equal(doc.querySelector('.sf-prerequisites'), null);
        const webReadyChip = doc.querySelector('[data-testid="apps-detail-web-ready-desktop-uninstalled"]');
        assert.equal(webReadyChip, null, 'an incompatible desktop build must not be advertised as merely uninstalled');
        const unsupportedNote = doc.querySelector('.sf-actions [data-testid="apps-detail-unsupported-os"]');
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
                  hostTarget="windows-x86_64"
                  onBack={() => {}}
                />
              </TooltipProvider>
            </AppStoreProvider>,
          );
        });
        assert.equal(doc.querySelector('[data-testid="apps-store-detail-ai-models"]'), null);
        assert.ok(doc.querySelector('[data-testid="apps-store-detail-access"]'));
        assert.equal(doc.querySelector('[data-testid="apps-detail-web-prerequisite"]'), null);
        assert.equal(doc.querySelector('[data-testid="apps-store-detail-open-web"]')?.hasAttribute('aria-describedby'), false);
        assert.doesNotMatch(doc.querySelector('.sf-detail-head')!.textContent!, /v1\.2\.0|main PC/i);
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('keeps the development registration separate from catalog products with the same App ID', async () => {
    await initI18n();
    await changeLocale('zh');

    const other = makeProduct({ app_id: 'nimi.shijing', slug: 'shijing', display_name: '时镜' });
    const zhiyu = makeProduct({
      app_id: 'nimi.zhiyu',
      slug: 'zhiyu-home',
      display_name: '织羽',
      distribution_modes: ['desktop'],
    });
    const local = makeEntry({ appId: 'nimi.zhiyu', sourceClass: 'local_development', displayName: '织羽' });
    await withDom(async (dom) => {
      const doc = dom.window.document;
      const root = createRoot(doc.getElementById('root')!);
      try {
        for (const { products, expected } of [
          { products: [other], expected: null },
          { products: [other, zhiyu], expected: 'product:zhiyu-home' },
          { products: [], expected: null },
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
                  onKeyDown={() => {}}
                  downloadsFooter={null}
                />
              </TooltipProvider>,
            );
          });
          const productRow = doc.querySelector<HTMLButtonElement>('[data-testid="apps-rail-app-nimi.zhiyu"]');
          const localRow = doc.querySelector<HTMLButtonElement>(`[data-testid="apps-rail-entry-${local.identity.entryKey}"]`);
          assert.ok(localRow);
          if (expected) {
            assert.ok(productRow);
            await act(async () => productRow.click());
          } else {
            assert.equal(productRow, null);
          }
          await act(async () => localRow.click());
          assert.deepEqual(actions, [...(expected ? [expected] : []), "local:" + local.identity.entryKey]);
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
        assert.equal(doc.querySelector('[data-testid="bundled-zhiyu"]'), null);
        assert.equal(doc.querySelector('[data-testid="apps-rail-app-nimi.zhiyu"]'), null);
        assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.shijing"]'));
        assert.equal(doc.querySelectorAll('[data-testid="apps-rail-app-nimi.deeptutor"]').length, 0);
        assert.ok(doc.querySelector('[data-testid="apps-directory-unavailable"]'));
      } finally {
        await act(async () => root.unmount());
        store.navigation.dispose();
      }
    });
  });

  it('retains the displayed version when Runtime has advanced and selects a compatible universal package', async () => {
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

    const resolved = resolveProductDesktopTarget(staleDirectoryProduct, 'windows-x86_64');
    assert.equal(resolved.target?.version, '0.1.11');
    assert.equal(resolved.target?.sizeBytes, 184_977_459);
    assert.equal(resolveProductDesktopTarget(staleDirectoryProduct).target, null);
    assert.equal(resolveProductDesktopTarget(staleDirectoryProduct, 'macos-aarch64').unsupported, true);
    const universal = { ...staleDirectoryProduct, pc_target_releases: {
      ...staleDirectoryProduct.pc_target_releases, 'desktop-universal': { version: '0.1.11' },
    }};
    assert.equal(resolveProductDesktopTarget(universal, 'windows-x86_64').target?.targetId, 'desktop-universal');
    assert.equal(resolveProductDesktopTarget(universal, 'macos-aarch64').target?.targetId, 'desktop-universal');
    const detail = makeDetail(staleDirectoryProduct);
    const requests: unknown[] = [];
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
                  act={(_key, _action, selected) => requests.push(selected)}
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
        assert.match(installBtn.textContent ?? '', /176\.4 MB/);
        assert.equal(installBtn.textContent?.includes('200.0 MB'), false);
        await act(async () => (installBtn as HTMLButtonElement).click());
        assert.deepEqual(requests, [{ appId: 'nimi.parentos', targetId: 'windows-x86_64', version: '0.1.11' }]);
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
    const allowedOffline = resolveUnifiedAppStatus({
      appId: desktopOnlyCard.app_id, product: desktopOnlyCard, pending: [], language: 'zh',
      allEntries: [{ ...suspendedDesktop, catalogStale: true }],
    });
    assert.equal(allowedOffline.policyBlocked, false);
    assert.equal(allowedOffline.readyToOpen, true);
    assert.equal(allowedOffline.stateKind, 'installed');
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
      assert.equal(doc.querySelector('[data-app-rail-list] h2')?.textContent, '暂不可用');
      assert.match(row(), /已暂停分发/);
      await render({
        hostTarget: 'macos-aarch64',
        projection: { status: 'loaded', entries: [], catalogStatus: 'loaded', runtimeError: null },
      });
        assert.match(row(), /当前系统暂不支持/);
      assert.equal(doc.querySelector('[data-app-rail-list] h2')?.textContent, '暂不可用');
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
        assert.deepEqual([...doc.querySelectorAll('[data-app-rail-list] h2')].map(h => h.textContent), ['网页可打开']);
        assert.match(doc.querySelector('[data-testid="apps-rail-app-nimi.parentos"]')!.textContent!, /需要修复/);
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
    preview.locales.en!.highlights = [
      { id: 'plant', title: 'Planting', description: 'Start with a seed', showcase_id: preview.media.showcase[0]!.id },
      { id: 'save', title: 'Saving', description: 'Keep a local copy' },
    ];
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
        assert.match(doc.querySelector('.sf-caption')!.textContent!, /Start with a seed/);
        const notes = doc.querySelector<HTMLDetailsElement>('.sf-introduction details')!;
        assert.equal(notes.open, false);
        assert.match(notes.textContent!, /Keep a local copy/);
        assert.doesNotMatch(notes.textContent!, /Start with a seed/);

        const next = doc.querySelector<HTMLButtonElement>('.sf-experience button[aria-label="Next image"]');
        assert.ok(next);
        await act(async () => next.click());
        assert.doesNotMatch(doc.querySelector('.sf-caption')!.textContent!, /Start with a seed/);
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

it('keeps later-page spotlights, shelves and genres when only the first list page has loaded', async () => {
  const home = makeHome();
  const first = makeProduct({ app_id: 'nimi.first', slug: 'first', display_name: 'First' });
  const hero = makeProduct({ app_id: 'nimi.hero', slug: 'hero', display_name: 'Later hero', primary_genre: 'developer-tools' });
  const other = makeProduct({ app_id: 'nimi.later', slug: 'later', display_name: 'Later shelf' });
  home.hero_spotlight.push({
    id: 'hero', app_id: hero.app_id, slug: hero.slug, product: hero,
    eyebrow: { en: 'Featured' }, headline: hero.names, subheadline: hero.summaries,
  });
  home.shelves.push({ id: 'daily', title: { en: 'Daily' }, kind: 'featured', layout: 'capsule-row', items: [other] });
  const opened: string[] = [];
  const api: StorefrontDirectory = {
    home: async () => home,
    list: async () => ({ schema_version: 2, revision: REVISION, products: [first], next: 'more' }),
    detail: async () => makeDetail(hero),
  };
  await withCatalogView({
    unifiedDirectory: { status: 'loaded', home, products: [first], api },
    onSelectProductSlug: slug => opened.push(slug),
  }, async doc => {
    assert.equal(doc.querySelector('.sf-discovery-feature h2')?.textContent, 'Later hero');
    const card = doc.querySelector<HTMLButtonElement>('[data-app-id="nimi.later"] .sf-discovery-open');
    assert.ok(card);
    await act(async () => card.click());
    assert.deepEqual(opened, ['later']);
    assert.deepEqual([...doc.querySelectorAll('.sf-discovery-results [data-app-id]')].map(n => n.getAttribute('data-app-id')), ['nimi.first']);
  });
});

it('removes a withdrawn detail from discovery and opens the local copy from the rail until a live relisting', async () => {
  const card = makeProduct({
    app_id: 'nimi.notes', slug: 'note-gen', display_name: 'NoteGen',
    web: { url: 'https://note-gen.nimi.xyz/', version: '1.0.0' },
  });
  const home = makeHome();
  home.hero_spotlight.push({
    id: 'notes', app_id: card.app_id, slug: card.slug, product: card,
    eyebrow: { en: 'Featured' }, headline: card.names, subheadline: card.summaries,
  });
  home.shelves.push({ id: 'daily', title: { en: 'Daily' }, kind: 'featured', layout: 'capsule-row', items: [card] });
  let mode = 'pending';
  let offline = false;
  const source: StorefrontDirectory = {
    home: async () => { if (offline) throw Error('offline'); return home; },
    list: async () => {
      if (offline) throw Error('offline');
      return { schema_version: 2, revision: REVISION, products: [card], next: null };
    },
    detail: async () => {
      if (mode === 'missing') throw Error('storefront-not-found');
      if (mode === 'offline') throw Error('offline');
      return { ...makeDetail(card, { blocked: mode === 'blocked', detail_status: mode as StorefrontDetail['detail_status'] }),
        freshUntil: Date.now() };
    },
  };
  const catalog = async () => ({ hostTarget: 'windows-x86_64', targets: [], status: 'loaded' as const, updatedAtUnixMs: 1, refreshInProgress: false });
  const store = createAppStore();
  const client = new QueryClient();
  const installed = makeEntry({ appId: card.app_id, displayName: 'Local Notes', committedRelease: {} });
  let directory!: UnifiedDirectoryState;
  function View({ refresh }: { refresh: number }) {
    directory = useAppsDirectory(source, {}, refresh, 'windows-x86_64', catalog);
    return null;
  }
  const results = (entries: DesktopAppsEntry[] = []) => resolveUnifiedAppResults({
    directory, loadedEntries: entries, pendingActions: [], language: 'en', searchQuery: '', filterId: 'all', sourceFilter: 'all',
  });
  let withdrawn!: UnifiedDirectoryState;
  await withDom(async dom => {
    const root = createRoot(dom.window.document.getElementById('root')!);
    let refresh = 0;
    const reload = async () => {
      await act(async () => root.render(<AppStoreProvider store={store}><QueryClientProvider client={client}>
        <View refresh={refresh++} />
      </QueryClientProvider></AppStoreProvider>));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    };
    const detail = () => directory.api.detail(card.slug, new AbortController().signal);
    try {
      await reload();
      await act(async () => { await detail(); });
      assert.equal(results().visibleProduct(card), true, 'pending is still discoverable');
      assert.equal(results().statusByAppId.get(card.app_id)?.webOpenable, false);
      mode = 'published';
      await act(async () => { await detail(); });
      mode = 'offline';
      await act(async () => { await detail(); });
      assert.equal(results().visibleProduct(card), true, 'an offline fallback is not a withdrawal');
      for (mode of ['missing', 'blocked']) {
        await act(async () => {
          if (mode === 'missing') await assert.rejects(detail(), /storefront-not-found/);
          else await detail();
        });
        withdrawn = directory;
        assert.equal(results().visibleProduct(card), false);
        assert.deepEqual(results().matchingProducts, []);
        assert.deepEqual(results().unifiedRows, []);
        const local = results([installed]).unifiedRows;
        assert.equal(local.length, 1);
        assert.equal(local[0]!.status.slug, null);
        assert.equal(local[0]!.status.displayName, 'Local Notes');
        offline = true;
        await reload();
        assert.equal(results().visibleProduct(card), false, 'an older saved list cannot relist a withdrawal');
        offline = false;
        await reload();
        assert.equal(results().visibleProduct(card), true, 'an online relisting restores the public product');
      }
    } finally {
      await act(async () => root.unmount());
      client.clear();
      store.navigation.dispose();
    }
  });
  const opened: string[] = [];
  await withCatalogView({
    unifiedDirectory: withdrawn,
    projection: { status: 'loaded', entries: [installed], catalogStatus: 'loaded', runtimeError: null },
    onSelectProductSlug: slug => opened.push(slug),
    onCardAction: (key, action) => opened.push(key + '/' + action),
  }, async doc => {
    assert.equal(doc.querySelector('[data-app-id="nimi.notes"], .sf-discovery-feature'), null);
    const row = doc.querySelector<HTMLButtonElement>('[data-testid="apps-rail-app-nimi.notes"]')!;
    await act(async () => row.click());
    assert.deepEqual(opened, ['verified:nimi.notes/details']);
  });
});

it('replaces a pending append and a pending refresh without losing the latest directory', async () => {
  const old = makeProduct({ app_id: 'nimi.old', slug: 'old', display_name: 'Old' });
  const fresh = makeProduct({ app_id: 'nimi.fresh', slug: 'fresh', display_name: 'Fresh' });
  const page: StorefrontPage = { schema_version: 2, revision: REVISION, products: [old], next: 'old-cursor' };
  const latest = { ...page, products: [fresh], revision: 'd'.repeat(64), next: 'new-cursor' };
  const append = Promise.withResolvers<StorefrontPage>();
  const refresh = Promise.withResolvers<StorefrontPage>();
  const home = Promise.withResolvers<StorefrontHome>();
  const calls: (string | undefined)[] = [];
  let generation = 0;
  const source: StorefrontDirectory = {
    home: async () => generation === 1 ? home.promise : { ...makeHome(), revision: generation ? latest.revision : 'c'.repeat(64) },
    list: async ({ after }) => {
      calls.push(after);
      if (after) return append.promise;
      if (generation === 3) throw Error('offline');
      return generation === 1 ? refresh.promise : generation === 2 ? latest : page;
    },
    detail: async () => makeDetail(old),
  };
  const catalog = async () => ({ hostTarget: 'windows-x86_64', targets: [], status: 'loaded' as const, updatedAtUnixMs: 1, refreshInProgress: false });
  const store = createAppStore();
  const client = new QueryClient();
  let directory!: UnifiedDirectoryState;
  function View() {
    directory = useAppsDirectory(source, {}, generation, 'windows-x86_64', catalog);
    return null;
  }
  await withDom(async dom => {
    const root = createRoot(dom.window.document.getElementById('root')!);
    const show = async (next: number) => {
      generation = next;
      await act(async () => root.render(<AppStoreProvider store={store}><QueryClientProvider client={client}>
        <View />
      </QueryClientProvider></AppStoreProvider>));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    };
    try {
      await show(0);
      assert.equal(directory.home, null);
      assert.equal(directory.revisionMismatch, true);
      await act(async () => { void directory.more!.load(); });
      await show(1);
      assert.deepEqual(calls, [undefined, 'old-cursor', undefined]);
      assert.equal(directory.more, undefined, 'the previous cursor is unavailable during refresh');
      await show(2);
      assert.deepEqual(directory.products, [fresh]);
      assert.equal(directory.revisionMismatch, false);
      assert.equal(directory.home?.revision, latest.revision);
      assert.ok(directory.more);
      await act(async () => {
        append.resolve({ ...page, next: null });
        refresh.resolve(page);
        home.resolve(makeHome());
      });
      await show(3);
      assert.ok(directory.recentAt);
      assert.deepEqual(directory.products, [fresh], 'late results cannot replace the offline snapshot');
    } finally {
      await act(async () => root.unmount());
      store.navigation.dispose();
      client.clear();
    }
  });
});

it('searches the server beyond 200 apps, retains pages on failure, and reopens the same filtered view on cursor expiry', async () => {
  const products = Array.from({ length: 201 }, (_, i) => makeProduct({
    app_id: 'nimi.app' + (i + 1), slug: 'app' + (i + 1), display_name: 'Notes ' + (i + 1),
  }));
  const calls: Array<Parameters<StorefrontDirectory['list']>[0]> = [];
  const detailCalls: unknown[] = [];
  let failure = '';
  const source: StorefrontDirectory = {
    home: async () => makeHome(),
    list: async filters => {
      calls.push(filters);
      if (failure && (filters.after || failure === 'offline')) throw new Error(failure);
      const offset = Number(filters.after ?? 0);
      return {
        schema_version: 2, revision: REVISION,
        products: filters.q ? products.slice(200) : products.slice(offset, offset + 50),
        next: filters.q || offset >= 200 ? null : String(offset + 50),
      };
    },
    detail: async (slug, _signal, version) => {
      detailCalls.push({ slug, version });
      return { ...makeDetail(products[200]!), freshUntil: Date.now() + 60_000 };
    },
  };
  const batches: string[][] = [];
  const catalog = async ({ appIds }: { appIds: string[] }) => {
    batches.push(appIds);
    return { hostTarget: 'windows-x86_64', targets: [], status: 'loaded' as const, updatedAtUnixMs: 1, refreshInProgress: false };
  };
  const store = createAppStore();
  const client = new QueryClient();
  let directory!: UnifiedDirectoryState;
  function View({ q, refresh }: { q?: string; refresh: number }) {
    directory = useAppsDirectory(source, { q, genre: 'lifestyle', carrier: 'desktop' }, refresh, 'windows-x86_64', catalog);
    return null;
  }
  await withDom(async dom => {
    const root = createRoot(dom.window.document.getElementById('root')!);
    const show = async (q?: string, refresh = 0) => {
      await act(async () => root.render(<AppStoreProvider store={store}><QueryClientProvider client={client}>
        <View q={q} refresh={refresh} />
      </QueryClientProvider></AppStoreProvider>));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, q ? 200 : 10)); });
    };
    const more = () => act(async () => { await directory.more!.load(); });
    try {
      await show();
      assert.equal(calls.length, 1);
      assert.equal(directory.products.length, 50);
      assert.equal(detailCalls.length, 0);
      await more();
      assert.equal(directory.products.length, 100);
      await show('Notes 201');
      await show();
      assert.deepEqual(directory.products.map(product => product.app_id), products.slice(0, 100).map(product => product.app_id));
      assert.deepEqual(calls.slice(-2).map(query => query.after), [undefined, '50']);
      assert.ok(directory.more);
      assert.deepEqual(batches.splice(-3).map(ids => ids.length), [1, 50, 50]);
      failure = 'storefront-directory-unavailable';
      await more();
      assert.equal(directory.more?.failed, true);
      assert.equal(directory.products.length, 100);
      failure = 'storefront-invalid-cursor';
      await more();
      assert.equal(directory.products.length, 50);
      assert.deepEqual(calls.at(-1), { genre: 'lifestyle', carrier: 'desktop', limit: 50 });
      failure = '';
      for (let i = 0; i < 4; i++) await more();
      assert.equal(directory.products.length, 201);
      assert.equal(directory.more, undefined);
      assert.deepEqual(batches.map(ids => ids.length), [50, 50, 50, 50, 50, 50, 1]);
      await show('Notes 201');
      assert.deepEqual(calls.at(-1), { q: 'Notes 201', genre: 'lifestyle', carrier: 'desktop', limit: 50 });
      assert.equal(directory.products[0]?.slug, 'app201');
      const detail = () => directory.api.detail('app201', new AbortController().signal);
      await act(async () => { await detail(); await detail(); });
      assert.deepEqual(detailCalls, [{ slug: 'app201', version: '1.0.0' }]);
      failure = 'offline';
      await show(undefined, 1);
      assert.ok(directory.recentAt);
      assert.equal(directory.products.length, 201);
      assert.equal(directory.more, undefined);
      failure = '';
      await show(undefined, 2);
      assert.equal(directory.products.length, 201);
      assert.deepEqual(batches.slice(-5).map(ids => ids.length), [50, 50, 50, 50, 1]);
    } finally {
      await act(async () => root.unmount());
      store.navigation.dispose();
      client.clear();
    }
  });
});

it('refreshes the filtered Apps panel once after a changed detail or Runtime choice and waits for a new click', async () => {
  await initI18n();
  await changeLocale('en');
  const store = createAppStore();
  const client = new QueryClient();
  const filters = { appsGenre: 'lifestyle', appsCarrier: 'desktop', appsSearch: 'Notes' } as const;
  await store.navigation.push({ id: 'apps', ...filters });
  const appId = 'nimi.notes';
  const listing: object[] = [];
  const requested: (string | undefined)[] = [];
  const resolved: string[] = [];
  const version = () => listing.length + '.0.0';
  const card = () => makeProduct({
    app_id: appId, slug: 'notes', display_name: 'Notes', displayed_version: version(),
    pc_target_releases: { 'windows-x86_64': { version: version() } },
    web: { url: 'https://notes.nimi.xyz/', version: '1.0.0' },
  });
  const source: StorefrontDirectory = {
    home: async () => makeHome(),
    list: async query => {
      listing.push(query);
      return { schema_version: 2, revision: REVISION, products: [card()], next: null };
    },
    detail: async (_slug, _signal, selected) => {
      requested.push(selected);
      if (selected === '1.0.0') throw Error('storefront-version-changed');
      return { ...makeDetail(card(), { detail_status: selected === '3.0.0' ? 'pending' : 'published' }), freshUntil: Date.now() + 60_000 };
    },
  };
  const result = { reasonCode: ReasonCode.ACTION_EXECUTED };
  let forceRefreshes = 0;
  const apps = {
    listAppPackageJobs: async () => ({ ...result, jobs: [] }),
    listCommittedAppReleases: async () => ({ ...result, releases: [] }),
    listApprovedAppCatalogTargets: async ({ forceRefresh }: { forceRefresh: boolean }) => {
      if (forceRefresh) forceRefreshes++;
      return { ...result, targets: [], hostTarget: 'windows-x86_64', stale: false, refreshInProgress: false };
    },
    resolveApprovedAppTarget: async ({ version }: { version: string }) => {
      resolved.push(version);
      throw createNimiError({ reasonCode: 'APP_PACKAGE_SELECTION_STALE', message: 'stale' });
    },
  };
  const bindings = {
    sdk: { machineProduct: () => ({ apps }) },
    app: { commands: { firstRun: { getSelectedDataRoot: async () => ({
      state: 'ready_for_use', dataRoot: { status: 'ready', rootActivationId: 'test' }, hostProfileScopeRoot: '/test',
    }) } } },
  };
  await withDom(async dom => {
    Object.assign(dom.window, { __NIMI_ELECTRON_TEST__: { invoke: async () => [], listen: () => () => {} } });
    const doc = dom.window.document;
    const root = createRoot(doc.getElementById('root')!);
    const click = async (selector: string) => {
      const button = doc.querySelector<HTMLButtonElement>(selector);
      assert.ok(button, selector + ': ' + doc.body.textContent);
      await act(async () => button.click());
    };
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
    const open = () => click('[data-app-id="nimi.notes"] .sf-discovery-open');
    try {
      await act(async () => root.render(
        <AppStoreProvider store={store}><QueryClientProvider client={client}>
          <DesktopRendererBindingProvider bindings={bindings as never}><AppsDownloadsProvider>
            <TooltipProvider><AppsPanel storefrontDirectory={source} /></TooltipProvider>
          </AppsDownloadsProvider></DesktopRendererBindingProvider>
        </QueryClientProvider></AppStoreProvider>,
      ));
      await settle();
      await open();
      await settle();
      assert.match(doc.body.textContent!, /Return to the app list to choose again/);
      assert.equal(doc.querySelector('.sf-action'), null);
      assert.equal(listing.length, 2);
      assert.deepEqual(requested, ['1.0.0']);
      await click('.sf-back');
      assert.deepEqual(store.navigation.getSnapshot().current.destination, { id: 'apps', ...filters });
      await open();
      await click('[data-testid="apps-store-detail-install"]');
      await settle();
      assert.match(doc.body.textContent!, /Return to the app list to choose again/);
      assert.deepEqual(resolved, ['2.0.0']);
      assert.equal(forceRefreshes, 1);
      assert.equal(listing.length, 3);
      assert.deepEqual(requested, ['1.0.0', '2.0.0']);
      await click('.sf-back');
      await open();
      assert.match(doc.body.textContent!, /being synchronized/);
      assert.equal(doc.querySelector('[data-testid="apps-store-detail-install"], [data-testid="apps-store-detail-open-web"]'), null);
      assert.deepEqual(requested, ['1.0.0', '2.0.0', '3.0.0']);
      assert.deepEqual(listing, Array(3).fill({ limit: 50, q: 'Notes', genre: 'lifestyle', carrier: 'desktop' }));
    } finally {
      await act(async () => root.unmount());
      client.clear();
      store.navigation.dispose();
    }
  });
});

it('presents the shared public discovery order, localized facts and matching results', async () => {
  const api: StorefrontDirectory = {
    home: async () => appHome,
    list: async () => discoveryPage,
    detail: async slug => makeDetail(discoveryPage.products.find(item => item.slug === slug)!),
  };
  await withCatalogView({
    unifiedDirectory: { status: 'loaded', home: appHome, products: discoveryPage.products, api },
  }, async (doc, render) => {
    assertDiscovery(doc);
    await render({ searchQuery: '园' });
    assertDiscovery(doc, true);
  });
});

it('revokes a held Web detail at its own deadline and never repeats a launch on retry', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const card = makeProduct({
    app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes',
    web: { url: 'https://notes.nimi.xyz/', version: '1.0.0' },
  });
  const home = makeHome();
  const opened: string[] = [];
  let reads = 0;
  const api: StorefrontDirectory = {
    home: async () => home,
    list: async () => ({ schema_version: 2, revision: REVISION, products: [card], next: null }),
    detail: async () => {
      if (++reads === 2) throw new Error('offline');
      return { ...makeDetail(card), freshUntil: now + 50 };
    },
  };
  await withCatalogView({
    unifiedDirectory: { status: 'loaded', home, products: [card], api },
    selectedProductSlug: card.slug, hostTarget: 'windows-x86_64',
    onOpenExternal: async url => { opened.push(url); },
  }, async doc => {
    const open = () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-store-detail-open-web"]');
    const recheck = () => doc.querySelector<HTMLButtonElement>('[data-testid="apps-store-detail-recheck"]');
    assert.ok(open());
    now += 51;
    await act(async () => open()!.click());
    assert.deepEqual(opened, [], 'the click must recheck even before the scheduled update');
    assert.equal(open(), null);
    assert.ok(doc.querySelector('[data-testid="apps-store-detail-install"]'), 'Web expiry does not cancel desktop selection');
    await act(async () => recheck()!.click());
    assert.equal(open(), null);
    assert.match(doc.body.textContent!, /暂时无法读取应用详情/);
    await act(async () => doc.querySelector<HTMLButtonElement>('button.sf-action')!.click());
    assert.equal(reads, 3);
    assert.deepEqual(opened, []);
    await act(async () => open()!.click());
    assert.deepEqual(opened, [card.web!.url]);
    now += 51;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 65)); });
    assert.equal(open(), null);
    assert.ok(recheck());
  });
});

it('never hands an expired recent shortcut to the browser while the timer is delayed', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const card = makeProduct({
    app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes', freshUntil: now + 20,
    web: { url: 'https://notes.nimi.xyz/', version: '1.0.0' },
  });
  const home = makeHome();
  const opened: string[] = [];
  const api: StorefrontDirectory = {
    home: async () => home,
    list: async () => ({ schema_version: 2, revision: REVISION, products: [card], next: null }),
    detail: async () => makeDetail(card),
  };
  await withCatalogView({
    unifiedDirectory: { status: 'loaded', home, products: [card], api },
    recentWeb: { products: [card], open: url => opened.push(url) },
    onSelectProductSlug: slug => opened.push('detail/' + slug),
  }, async doc => {
    const button = doc.querySelector<HTMLButtonElement>('[data-testid="apps-continue-open-notes"]');
    assert.ok(button);
    now += 21;
    await act(async () => button.click());
    assert.deepEqual(opened, ['detail/notes']);
  });
});

it('keeps expired Web listings searchable while removing them from Ready to open', () => {
  const card = makeProduct({
    app_id: 'nimi.notes', slug: 'notes', display_name: 'Notes', freshUntil: Date.now() - 1,
    web: { url: 'https://notes.nimi.xyz/', version: '1.0.0' },
  });
  const home = makeHome();
  const directory: UnifiedDirectoryState = {
    status: 'loaded', home, products: [card],
    api: { home: async () => home, list: async () => ({ schema_version: 2, revision: REVISION, products: [card], next: null }),
      detail: async () => makeDetail(card) },
  };
  const results = (filterId: 'all' | 'installed') => resolveUnifiedAppResults({
    directory, loadedEntries: [], pendingActions: [], language: 'en', searchQuery: 'Notes',
    filterId, sourceFilter: 'all', carrierFilter: 'hosted-web',
  });
  assert.deepEqual(results('all').matchingProducts, [card]);
  assert.equal(results('all').statusByAppId.get(card.app_id)?.webUrl, null);
  assert.deepEqual(results('installed').matchingProducts, []);
});

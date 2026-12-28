import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import React, { act, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';

(globalThis as { React?: typeof React }).React = React;

test('DesktopUnifiedStageShell supports strictly Sidebar + Content and Content Only layouts inside one stage card', async () => {
  const { cleanup } = installDomGlobals({ compact: false });
  try {
    const {
      DesktopRecessedWell,
      DesktopStageContent,
      DesktopUnifiedStageLayout,
    } = await import('../src/shell/renderer/components/desktop-unified-stage-shell.js');
    const { HomeStageCard } = await import('@nimiplatform/home-shell-ui');
    const { DesktopModuleSidebar } = await import('../src/shell/renderer/components/desktop-module-sidebar.js');

    const sidebarLayoutHtml = renderToStaticMarkup(
      <HomeStageCard>
        <DesktopUnifiedStageLayout
          sidebar={<DesktopModuleSidebar label="Settings" dataTestId="stage-sidebar"><div>Nav</div></DesktopModuleSidebar>}
        >
          <DesktopStageContent header={<h1>Settings</h1>}>
            <DesktopRecessedWell dataTestId="well-1">Group</DesktopRecessedWell>
          </DesktopStageContent>
        </DesktopUnifiedStageLayout>
      </HomeStageCard>,
    );
    assert.match(sidebarLayoutHtml, /data-testid="home-stage-card"/);
    assert.match(sidebarLayoutHtml, /data-docked-left="true"/);
    assert.match(sidebarLayoutHtml, /rounded-tl-\[var\(--nimi-radius-md\)\]/);
    assert.match(sidebarLayoutHtml, /rounded-tr-none/);
    assert.match(sidebarLayoutHtml, /rounded-br-none/);
    assert.match(sidebarLayoutHtml, /rounded-bl-none/);
    assert.match(sidebarLayoutHtml, /\bborder-t\b/);
    assert.match(sidebarLayoutHtml, /\bborder-l\b/);
    assert.match(sidebarLayoutHtml, /\bborder-r-0\b/);
    assert.match(sidebarLayoutHtml, /\bborder-b-0\b/);
    assert.doesNotMatch(sidebarLayoutHtml, /home-stage-card[^"]*\brounded-\[var\(--nimi-radius-md\)\]/);
    assert.match(sidebarLayoutHtml, /data-stage-layout="sidebar-content"/);
    assert.match(sidebarLayoutHtml, /data-testid="stage-sidebar"/);
    assert.match(sidebarLayoutHtml, /desktop-module-sidebar[^"]*\bh-full\b[^"]*\bmin-h-0\b/);
    assert.match(sidebarLayoutHtml, /max-w-\[var\(--nimi-home-content-max-w\)\]/);
    assert.match(sidebarLayoutHtml, /data-testid="well-1"/);
    assert.match(sidebarLayoutHtml, /desktop-recessed-well/);

    const contentOnlyHtml = renderToStaticMarkup(
      <HomeStageCard dockedLeft={false}>
        <DesktopUnifiedStageLayout>
          <DesktopStageContent fillHeight contentClassName="items-center justify-center">
            <div>Home</div>
          </DesktopStageContent>
        </DesktopUnifiedStageLayout>
      </HomeStageCard>,
    );
    assert.match(contentOnlyHtml, /data-docked-left="false"/);
    assert.match(contentOnlyHtml, /\brounded-none\b/);
    assert.doesNotMatch(contentOnlyHtml, /rounded-tl-\[var\(--nimi-radius-md\)\]/);
    assert.match(contentOnlyHtml, /\bborder-t\b/);
    assert.match(contentOnlyHtml, /\bborder-l-0\b/);
    assert.match(contentOnlyHtml, /\bborder-r-0\b/);
    assert.match(contentOnlyHtml, /\bborder-b-0\b/);
    assert.match(contentOnlyHtml, /data-stage-layout="content-only"/);
    assert.match(contentOnlyHtml, /max-w-\[var\(--nimi-home-content-max-w\)\]/);
    // fillHeight replaces Radix viewport wrapper display:block with flex-col + min-h-full
    // and stretches the inner content column via flex-1 so centered views fill full stage height.
    assert.match(contentOnlyHtml, /\[&amp;&gt;div\]:!flex/);
    assert.match(contentOnlyHtml, /\[&amp;&gt;div\]:min-h-full/);
    assert.match(contentOnlyHtml, /\[&amp;&gt;div\]:flex-col/);
    assert.doesNotMatch(contentOnlyHtml, /\[&amp;&gt;div\]:!block/);
    assert.match(contentOnlyHtml, /flex flex-1 flex-col/);
    // Default (non-fillHeight) preserves block viewport wrapper.
    assert.match(sidebarLayoutHtml, /\[&amp;&gt;div\]:!block/);
    assert.doesNotMatch(sidebarLayoutHtml, /\[&amp;&gt;div\]:!flex/);
  } finally {
    cleanup();
  }
});

test('DesktopModuleSidebarHandle.open() opens the compact popover and closes on subsequent selection changes', async () => {
  const { dom, cleanup } = installDomGlobals({ compact: true });
  const { createRoot } = await import('react-dom/client');
  const { DesktopModuleSidebar } = await import('../src/shell/renderer/components/desktop-module-sidebar.js');
  type SidebarHandle = import('../src/shell/renderer/components/desktop-module-sidebar.js').DesktopModuleSidebarHandle;
  const root = createRoot(dom.window.document.getElementById('root')!);
  const sidebarRef = createRef<SidebarHandle>();

  const renderSidebar = (selectionKey: string) => (
    <DesktopModuleSidebar
      ref={sidebarRef}
      label="Contacts"
      selectionKey={selectionKey}
      dataTestId="compact-contacts-sidebar"
    >
      <div data-testid="compact-contacts-items">Items</div>
    </DesktopModuleSidebar>
  );

  try {
    await act(async () => {
      root.render(renderSidebar('profile-a'));
    });

    const trigger = dom.window.document.querySelector<HTMLButtonElement>('.desktop-module-sidebar-trigger');
    assert.ok(trigger, 'compact trigger button renders');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'popover starts closed');
    assert.equal(dom.window.document.querySelector('[data-testid="compact-contacts-sidebar"]'), null);

    // Imperative open() opens the compact popover (even if paired with a selectionKey update).
    await act(async () => {
      sidebarRef.current?.open();
      root.render(renderSidebar('friends-tab'));
    });

    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'open() expands the compact popover');
    assert.ok(
      dom.window.document.querySelector('[data-radix-popper-content-wrapper] [data-testid="compact-contacts-sidebar"]'),
      'sidebar renders inside the live open compact popover',
    );
    assert.ok(dom.window.document.querySelector('[data-radix-popper-content-wrapper] [data-testid="compact-contacts-items"]'));

    // A subsequent selection change after opening closes the compact popover cleanly.
    await act(async () => {
      root.render(renderSidebar('conversation-1'));
    });

    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'selection change closes the compact popover');
    assert.equal(
      dom.window.document.querySelector('[data-radix-popper-content-wrapper]'),
      null,
      'live compact popover unmounts immediately on close',
    );
  } finally {
    await act(async () => {
      root.unmount();
    });
    cleanup();
  }
});

test('DesktopModuleSidebarHandle.close() and useDesktopModuleSidebarClose() close compact popover without selectionKey change', async () => {
  const { dom, cleanup } = installDomGlobals({ compact: true });
  const { createRoot } = await import('react-dom/client');
  const {
    DesktopModuleSidebar,
    useDesktopModuleSidebarClose,
  } = await import('../src/shell/renderer/components/desktop-module-sidebar.js');
  type SidebarHandle = import('../src/shell/renderer/components/desktop-module-sidebar.js').DesktopModuleSidebarHandle;
  const root = createRoot(dom.window.document.getElementById('root')!);
  const sidebarRef = createRef<SidebarHandle>();

  function ListActions() {
    const closeSidebar = useDesktopModuleSidebarClose();
    return (
      <div>
        <button type="button" data-testid="keep-open-action">Filter</button>
        <button type="button" data-testid="reselect-current-row" onClick={closeSidebar}>Current item</button>
      </div>
    );
  }

  try {
    await act(async () => {
      root.render(
        <DesktopModuleSidebar
          ref={sidebarRef}
          label="Apps"
          selectionKey="item-a"
          dataTestId="compact-apps-sidebar"
        >
          <ListActions />
        </DesktopModuleSidebar>,
      );
    });

    const trigger = dom.window.document.querySelector<HTMLButtonElement>('.desktop-module-sidebar-trigger');
    assert.ok(trigger);

    // Open compact popover and verify non-selection actions keep it open.
    await act(async () => { sidebarRef.current?.open(); });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const keepOpenButton = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="keep-open-action"]');
    assert.ok(keepOpenButton);
    await act(async () => { keepOpenButton.click(); });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'non-selection controls keep compact popover open');

    // Clicking a row that invokes useDesktopModuleSidebarClose() closes popover even with unchanged selectionKey.
    const reselectButton = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="reselect-current-row"]');
    assert.ok(reselectButton);
    await act(async () => { reselectButton.click(); });
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'useDesktopModuleSidebarClose closes compact popover');
    assert.equal(dom.window.document.querySelector('[data-radix-popper-content-wrapper]'), null);

    // Imperative handle.close() also closes compact popover with unchanged selectionKey.
    await act(async () => { sidebarRef.current?.open(); });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    await act(async () => { sidebarRef.current?.close(); });
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'handle.close() closes compact popover');
  } finally {
    await act(async () => {
      root.unmount();
    });
    cleanup();
  }
});

test('AppsUnifiedRail closes compact popover when re-selecting active app while keeping search and filter actions open', async () => {
  const { dom, cleanup } = installDomGlobals({ compact: true });
  const { createRoot } = await import('react-dom/client');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { changeLocale, initI18n } = await import('../src/shell/renderer/i18n/index.js');
  const { AppsPanelView } = await import('../src/shell/renderer/features/apps/apps-panel-view.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const store = createAppStore();
  type UnifiedDirectoryState = import('../src/shell/renderer/features/apps/store/apps-store-view.js').UnifiedDirectoryState;
  type StorefrontCard = import('@nimiplatform/storefront-ui/core').StorefrontCard;
  type StorefrontHome = import('@nimiplatform/storefront-ui/core').StorefrontHome;

  await initI18n();
  await changeLocale('zh');

  const rev = 'b'.repeat(64);
  const sha = '1'.repeat(64);
  const makeCard = (appId: string, slug: string, displayName: string): StorefrontCard => ({
    app_id: appId,
    slug,
    publisher_id: 'nimi-official',
    display_name: displayName,
    names: { en: displayName, zh: displayName },
    taglines: { en: displayName, zh: displayName },
    summaries: { en: displayName, zh: displayName },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: { name: 'Repo', url: 'https://github.com/example/repo' },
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
    tag_ids: [],
    accent_color: '#2563EB',
    surface_tone: 'dark',
    active_revision: 1,
    published_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
    blocked: false,
    media: {
      icon: {
        alt: { en: displayName, zh: displayName },
        default: { url: `https://media.nimi.ai/${appId}/${sha}.png`, width: 512, height: 512, media_type: 'image/png' },
      },
      capsule_wide: {
        alt: { en: displayName, zh: displayName },
        default: { url: `https://media.nimi.ai/${appId}/${sha}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
      },
      hero_banner: {
        alt: { en: displayName, zh: displayName },
        default: { url: `https://media.nimi.ai/${appId}/${sha}.webp`, width: 1920, height: 820, media_type: 'image/webp' },
      },
    },
    license: 'MIT',
    repository: `https://github.com/nimiplatform/${slug}`,
    safety_summary: { version: '1.0.0', declared: true },
  });

  const home: StorefrontHome = {
    schema_version: 2,
    revision: rev,
    taxonomy: {
      genres: [{
        id: 'lifestyle',
        slug: 'lifestyle',
        label: { en: 'Lifestyle', zh: '生活' },
        description: { en: 'Daily life', zh: '日常生活' },
        icon_token: 'heart',
        display_order: 1,
      }],
      tags: [],
    },
    has_bundled_apps: false,
    hero_spotlight: [],
    shelves: [],
  };
  const qiwuju = makeCard('nimi.qiwuju', 'qiwuju', '奇物局');
  const shijing = makeCard('nimi.shijing', 'shijing', '时镜');
  const directory: UnifiedDirectoryState = {
    status: 'loaded',
    home,
    products: [qiwuju, shijing],
    api: {
      home: async () => home,
      list: async () => ({ schema_version: 2, revision: rev, products: [qiwuju, shijing], next: null }),
      detail: async () => { throw new Error('unused'); },
    },
  };

  const root = createRoot(dom.window.document.getElementById('root')!);
  const selectedSlugs: string[] = [];

  function CompactAppsHarness() {
    const [inventoryAttempts, setInventoryAttempts] = React.useState(0);
    const [searchQuery, setSearchQuery] = React.useState('');
    const [selectedSlug, setSelectedSlug] = React.useState<string | null>('qiwuju');

    return (
      <TooltipProvider>
        <AppsPanelView
          unifiedDirectory={directory}
          projection={inventoryAttempts === 0 ? { status: 'error', detail: 'inventory unavailable' } : {
            status: 'loaded',
            entries: [],
            catalogStatus: 'loaded',
            runtimeError: inventoryAttempts === 1 ? 'package list unavailable' : null,
          }}
          pendingActions={[]}
          selectedProductSlug={selectedSlug}
          selectedEntryKey={null}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          hostTarget="windows-x86_64"
          onBack={() => setSelectedSlug(null)}
          onSelectProductSlug={(slug) => {
            selectedSlugs.push(slug);
            setSelectedSlug(slug);
          }}
          requestedDetailSection={null}
          navigationEntryKey="apps"
          onCardAction={() => {}}
          onOpenDeveloperMode={() => {}}
          onImportLocal={() => {}}
          onAIConfigChanged={() => {}}
          actionError={null}
          installConfirmation={null}
          onConfirmInstall={() => {}}
          onCancelInstall={() => {}}
          onRetry={() => setInventoryAttempts(value => value + 1)}
        />
      </TooltipProvider>
    );
  }

  try {
    await act(async () => {
      root.render(<AppStoreProvider store={store}><CompactAppsHarness /></AppStoreProvider>);
    });
    const doc = dom.window.document;
    const trigger = doc.querySelector<HTMLButtonElement>('.desktop-module-sidebar-trigger');
    assert.ok(trigger, 'compact Apps sidebar trigger renders');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');

    for (const reason of ['inventory unavailable', 'package list unavailable']) {
      const alerts = doc.querySelectorAll('[role="alert"]');
      assert.equal(alerts.length, 1);
      assert.ok(alerts[0]?.closest('main'), 'the error is visible with the sidebar closed');
      assert.ok(alerts[0].querySelector('details')?.textContent?.includes(reason));
      await act(async () => trigger.click());
      assert.equal(doc.querySelectorAll('[role="alert"]').length, 1, 'opening the sidebar does not duplicate the alert');
      assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.shijing"]'), 'directory remains available during local inventory failure');
      await act(async () => trigger.click());
      const retries = doc.querySelectorAll<HTMLButtonElement>('[data-testid="apps-retry-projection"]');
      assert.equal(retries.length, 1);
      await act(async () => retries[0]!.click());
    }
    assert.equal(doc.querySelector('[role="alert"]'), null);
    assert.equal(doc.querySelector('[data-testid="apps-retry-projection"]'), null);
    await act(async () => trigger.click());
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const searchInput = doc.querySelector<HTMLInputElement>('[data-testid="apps-sidebar-search"] input');
    assert.ok(searchInput, 'Apps search input renders inside open compact popover');
    assert.equal(doc.querySelector('[data-testid="apps-sidebar"] :is(input, button)'), searchInput, 'search is the first sidebar control');
    const resultCount = doc.querySelector('[data-testid="apps-sidebar-search"] [role="status"]');
    assert.equal(resultCount?.textContent, '匹配的应用 2');
    const filters = doc.querySelector<HTMLButtonElement>('[data-testid="apps-filter-menu"]')!;
    const emptyMessage = () => doc.querySelector('[data-testid="apps-sidebar"] p')?.textContent;
    assert.equal(doc.querySelector('[data-testid="apps-rail-genre-filter"]'), null);
    await act(async () => filters.click());
    const chooseFilter = async (label: string) => {
      const choice = [...doc.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
        .find((input) => input.labels?.[0]?.textContent === label);
      assert.ok(choice, label);
      await act(async () => choice.click());
      assert.equal(choice.checked, true);
    };
    await chooseFilter('生活');
    assert.equal(resultCount?.textContent, '匹配的应用 2');
    assert.equal(doc.querySelector('[data-testid="apps-rail-app-nimi.zhiyu"]'), null);
    await chooseFilter('运行中');
    assert.equal(filters.getAttribute('aria-label'), '筛选 · 运行中 · 生活');
    assert.equal(filters.textContent, '', 'the filter button does not show a second count');
    assert.equal(resultCount?.textContent, '匹配的应用 0');
    assert.equal(emptyMessage(), '没有同时符合以下条件的应用。运行中 · 生活');
    assert.equal(doc.querySelector('[data-testid="apps-rail-reset-filters"]')?.textContent, '显示全部应用');
    await chooseFilter('全部分类');
    assert.equal(emptyMessage(), '当前没有正在运行的应用。');
    await chooseFilter('有更新');
    assert.equal(emptyMessage(), '当前没有可更新的应用。');
    await chooseFilter('需处理');
    assert.equal(emptyMessage(), '当前没有需要处理的应用。');
    await chooseFilter('生活');
    await chooseFilter('全部 App');
    assert.equal(resultCount?.textContent, '匹配的应用 2', 'clearing status keeps the genre');
    await chooseFilter('全部分类');
    await chooseFilter('已安装');
    assert.equal(resultCount?.textContent, '匹配的应用 0', 'catalog entries are not installed');
    assert.equal(emptyMessage(), '还没有安装应用。');
    await chooseFilter('本地开发');
    assert.equal(resultCount?.textContent, '匹配的应用 0');
    assert.equal(emptyMessage(), '还没有接入本地开发项目。');
    assert.equal(doc.querySelector('[aria-label="平台筛选"]'), null);
    await chooseFilter('本地导入');
    assert.equal(filters.getAttribute('aria-label'), '筛选 · 本地导入');
    assert.equal(emptyMessage(), '还没有从本地导入应用。');
    await chooseFilter('全部来源');
    await act(async () => filters.click());
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'closing filters preserves the compact sidebar');
    assert.equal(filters.getAttribute('aria-label'), '筛选');
    assert.equal(resultCount?.textContent, '匹配的应用 2');
    assert.ok(doc.querySelector('[data-testid="apps-rail-app-nimi.shijing"]'));
    const setInputValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setInputValue.call(searchInput, '奇物');
      searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'searching keeps compact Apps popover open');

    assert.equal(doc.querySelector('[data-testid="apps-rail-app-nimi.shijing"]'), null);
    assert.equal(resultCount?.textContent, '匹配的应用 1');
    await act(async () => {
      searchInput.focus();
      searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    assert.equal(doc.activeElement, doc.querySelector('[data-testid="apps-rail-app-nimi.qiwuju"]'));
    assert.deepEqual(selectedSlugs, [], 'moving focus to the first result does not open it');
    const readyToggle = doc.querySelector<HTMLButtonElement>('[data-testid="apps-filter-installed-toggle"]');
    assert.ok(readyToggle);
    await act(async () => { readyToggle.click(); });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', 'toggling ready-only filter keeps compact Apps popover open');
    assert.equal(readyToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(doc.querySelector('[data-testid="apps-rail-app-nimi.qiwuju"]'), null);
    assert.equal(emptyMessage(), '在以下范围内未找到匹配的应用。仅显示立即可用');
    await act(async () => { readyToggle.click(); });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');

    // Re-selecting already-selected "奇物局" closes compact Apps popover immediately.
    const qiwujuRow = doc.querySelector<HTMLButtonElement>('[data-testid="apps-rail-app-nimi.qiwuju"]');
    assert.ok(qiwujuRow, 'active app row renders inside compact Apps popover');
    await act(async () => { qiwujuRow.click(); });
    assert.deepEqual(selectedSlugs, ['qiwuju']);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false', 're-selecting active app closes compact Apps popover');
    assert.equal(
      doc.querySelector('[data-radix-popper-content-wrapper] [data-state="open"]'),
      null,
      'compact Apps popover transitions to closed immediately on re-selection',
    );
  } finally {
    await act(async () => {
      root.unmount();
    });
    store.navigation.dispose();
    cleanup();
  }
});

test('desktop shell CSS protects Kit buttons in module sidebars, separates footer actions, and preserves concentric focus styling', async () => {
  const [stylesCss, overviewCss] = await Promise.all([
    readFile(new URL('../src/shell/renderer/styles.css', import.meta.url), 'utf8'),
    readFile(new URL('../../../packages/home-shell-ui/src/overview.css', import.meta.url), 'utf8'),
  ]);

  // Solid/Kit buttons (.nimi-action) inside module sidebars must never have hover/active/focus clobbered.
  assert.match(
    stylesCss,
    /\.desktop-module-sidebar\s+:is\(\.desktop-sidebar__row,\s*\.desktop-sidebar__row-surface\)\[data-active="true"\]:not\(\.nimi-action\)/u,
  );
  assert.match(
    stylesCss,
    /\.desktop-module-sidebar\s+:is\(\.desktop-sidebar__row,\s*\.desktop-sidebar__row-surface\):not\(\[data-active="true"\]\):not\(\.nimi-action\):hover/u,
  );
  assert.match(
    stylesCss,
    /\.desktop-module-sidebar\s+:is\(\.desktop-sidebar__row,\s*\.desktop-sidebar__control\):not\(\.nimi-action\):focus-visible/u,
  );

  // Module sidebar keeps full bounded height, 4px footer action gap, and SearchField :focus-within border color.
  assert.match(stylesCss, /\.desktop-module-sidebar\s*\{[^}]*height:\s*100%;[^}]*min-height:\s*0;/su);
  assert.match(stylesCss, /\.desktop-module-sidebar\s+\.desktop-sidebar__footer\s*\{[^}]*gap:\s*4px;/su);
  assert.match(
    stylesCss,
    /\.desktop-module-sidebar\s+\.desktop-sidebar__search\s*>\s*label:focus-within\s*\{[^}]*border-color:\s*var\(--nimi-field-focus\);/su,
  );

  // Home composer focus shadow uses calm neutral elevation in Light and Dark (no accent ring).
  const lightComposerFocus = overviewCss.match(
    /^\s*\.home-task-panel\s*\{[^}]*--nimi-home-composer-shadow-focus:\s*([^;]+);/mu,
  );
  const darkComposerFocus = overviewCss.match(
    /\[data-nimi-scheme="dark"\][^}]*--nimi-home-composer-shadow-focus:\s*([^;]+);/su,
  );
  assert.ok(lightComposerFocus?.[1], 'light theme defines --nimi-home-composer-shadow-focus');
  assert.ok(darkComposerFocus?.[1], 'dark theme defines --nimi-home-composer-shadow-focus');
  assert.doesNotMatch(lightComposerFocus[1], /--nimi-focus-ring-color/u);
  assert.doesNotMatch(darkComposerFocus[1], /--nimi-focus-ring-color/u);
});

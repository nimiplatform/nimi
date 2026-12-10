import { isAiRuntimeAccessDomain } from '@nimiplatform/storefront-ui/core';
import { bundledInstallers } from '../../../config/bundled-installers.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// tsx compiles workspace-linked .tsx outside apps/web using classic React.createElement
if (typeof (globalThis as { React?: typeof React }).React === 'undefined') {
  (globalThis as { React?: typeof React }).React = React;
}
import {
  storefrontDetailSchema,
  storefrontHomeSchema,
  type StorefrontDetail,
  type StorefrontHome,
} from '@nimiplatform/storefront-ui/core';
import {
  PublicStorefrontPage,
  WebStorefrontDetail,
  formatDesktopAvailability,
  resolveStorefrontDetailMetadata,
} from '../src/pages/storefront/public-storefront-page.js';
import {
  PublicSiteShell,
  applyPublicDocumentMetadata,
} from '../src/pages/public-site-shell.js';
import { InertMarkdownBlocks } from '../src/pages/inert-markdown-blocks.js';
import { StaticPage } from '../src/pages/static-page.js';

const WEB_ROOT = path.resolve(import.meta.dirname, '..');
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const HASH_D = 'd'.repeat(64);

function makeSampleDetail(overrides: Partial<StorefrontDetail> = {}): StorefrontDetail {
  const iconSlot = {
    alt: { en: 'Atlas Studio icon', zh: '图谱工坊图标' },
    default: {
      url: `https://media.nimi.ai/nimi.atlas-studio/${HASH_A}.png`,
      width: 256,
      height: 256,
      media_type: 'image/png' as const,
    },
  };
  const capsuleWideSlot = {
    alt: { en: 'Atlas Studio cover', zh: '图谱工坊封面' },
    default: {
      url: `https://media.nimi.ai/nimi.atlas-studio/${HASH_A}.webp`,
      width: 1280,
      height: 720,
      media_type: 'image/webp' as const,
      variants: { w960: `https://media.nimi.ai/nimi.atlas-studio/${HASH_A}.w960.webp` },
    },
    locales: {
      zh: {
        url: `https://media.nimi.ai/nimi.atlas-studio/${HASH_B}.webp`,
        width: 1280,
        height: 720,
        media_type: 'image/webp' as const,
        variants: { w960: `https://media.nimi.ai/nimi.atlas-studio/${HASH_B}.w960.webp` },
      },
    },
  };
  const heroBannerSlot = {
    alt: { en: 'Atlas Studio banner', zh: '图谱工坊横幅' },
    default: {
      url: `https://media.nimi.ai/nimi.atlas-studio/${HASH_C}.webp`,
      width: 1920,
      height: 620,
      media_type: 'image/webp' as const,
    },
  };
  const base: StorefrontDetail = {
    schema_version: 2,
    detail_status: 'published',
    app_id: 'nimi.atlas-studio',
    slug: 'atlas-studio',
    publisher_id: 'nimiplatform',
    display_name: 'Atlas Studio',
    names: { en: 'Atlas Studio', zh: '图谱工坊' },
    taglines: { en: 'Visual worldbuilding workspace', zh: '可视化世界构建工坊' },
    summaries: {
      en: 'Build interactive lore graphs and maps with local models.',
      zh: '使用本地模型构建交互式设定图谱与地图。',
    },
    default_locale: 'en',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['bundled', 'hosted-web', 'desktop'],
    bundled_target: {
      bundled_in: 'nimi-home-desktop',
      min_host_version: '0.5.0',
      installers: [
        {
          target: 'windows-amd64',
          version: '0.5.0',
          url: 'https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv0.5.0/Nimi-0.5.0-windows-amd64.exe',
        },
      ],
    },
    pc_targets: ['windows-x86_64'],
    pc_target_releases: { 'windows-x86_64': { version: '0.3.2', size: 24_000_000 } },
    displayed_version: '0.3.2',
    web: { url: 'https://atlas-studio.nimi.xyz/', version: '0.3.2' },
    capabilities: ['text.generate'],
    primary_genre: 'creative-studio',
    secondary_genres: [],
    tag_ids: ['local-first'],
    accent_color: '#0b72a8',
    surface_tone: 'light',
    active_revision: 1,
    updated_at: '2026-11-30T00:00:00.000Z',
    blocked: false,
    media: {
      icon: iconSlot,
      capsule_wide: capsuleWideSlot,
      hero_banner: heroBannerSlot,
    },
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/atlas-studio',
    safety_summary: null,
    publisher: {
      publisher_id: 'nimiplatform',
      display_name: { en: 'Nimi Official', zh: 'Nimi 官方' },
      website_url: 'https://nimi.ai',
      support_url: 'https://nimi.ai/support',
      verification_tier: 'first-party',
    },
    storefront: {
      app_id: 'nimi.atlas-studio',
      rev: 1,
      default_locale: 'en',
      primary_genre: 'creative-studio',
      secondary_genres: [],
      tag_ids: ['local-first'],
      accent_color: '#0b72a8',
      surface_tone: 'light',
      locales: {
        en: {
          display_name: 'Atlas Studio',
          tagline: 'Visual worldbuilding workspace',
          summary: 'Build interactive lore graphs and maps with local models.',
          introduction_markdown: 'Use `nimi-atlas` to explore worlds.',
          highlights: [
            { id: 'graph-memory', title: 'Local graph memory', description: 'Keep lore graphs on device.' },
          ],
        },
        zh: {
          display_name: '图谱工坊',
          tagline: '可视化世界构建工坊',
          summary: '使用本地模型构建交互式设定图谱与地图。',
          introduction_markdown: '使用 `nimi-atlas` 探索设定世界。',
          highlights: [
            { id: 'graph-memory', title: '本地图谱记忆', description: '设定数据保留在本地设备。' },
          ],
        },
      },
      media: {
        icon: iconSlot,
        capsule_wide: capsuleWideSlot,
        hero_banner: heroBannerSlot,
        showcase: [
          {
            id: 'shot-1',
            kind: 'poster',
            target_carrier: 'all',
            is_fictional_sample: false,
            title: { en: 'Graph canvas', zh: '图谱画布' },
            caption: { en: 'Inspect entity links.', zh: '查看实体关系。' },
            alt: { en: 'Graph canvas screenshot', zh: '图谱画布截图' },
            default: {
              url: `https://media.nimi.ai/nimi.atlas-studio/${HASH_C}.webp`,
              width: 1280,
              height: 720,
              media_type: 'image/webp',
            },
          },
          {
            id: 'shot-2',
            kind: 'poster',
            target_carrier: 'all',
            is_fictional_sample: false,
            title: { en: 'Timeline view', zh: '时间线视图' },
            caption: { en: 'Track story arcs.', zh: '追踪故事脉络。' },
            alt: { en: 'Timeline view screenshot', zh: '时间线视图截图' },
            default: {
              url: `https://media.nimi.ai/nimi.atlas-studio/${HASH_D}.webp`,
              width: 1280,
              height: 720,
              media_type: 'image/webp',
            },
          },
        ],
      },
    },
    technical: {
      version: '0.3.2',
      readme_markdown: 'Technical readme.',
      app_access: ['runtime.ai.text.generate'],
    },
  };
  return storefrontDetailSchema.parse({ ...base, ...overrides });
}

function makeSampleHome(): StorefrontHome {
  return storefrontHomeSchema.parse({
    schema_version: 2,
    revision: HASH_A,
    taxonomy: {
      genres: [
        {
          id: 'creative-studio',
          slug: 'creative-studio',
          label: { en: 'Creative Studio', zh: '创作工坊' },
          description: { en: 'Creative apps', zh: '创作类应用' },
          icon_token: 'sparkles',
          display_order: 1,
        },
      ],
      tags: [{ id: 'local-first', label: { en: 'Local-first', zh: '本地优先' }, group: 'privacy' }],
    },
    hero_spotlight: [],
    shelves: [],
  });
}

test('WebStorefrontDetail interpolates real bundled app names, shows desktop OS availability upfront, and preserves Web primary-PC disclosures', () => {
  const product = makeSampleDetail();

  const enHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/apps/atlas-studio'] },
      createElement(WebStorefrontDetail, { product, locale: 'en', onBack: () => {} }),
    ),
  );
  assert.ok(enHtml.includes('https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv0.5.0/Nimi-0.5.0-windows-amd64.exe'));
  assert.ok(enHtml.includes('Download Nimi v0.5.0 for Windows · x64 (includes Atlas Studio)'));
  assert.ok(!enHtml.includes('macos-arm64'));
  assert.ok(!enHtml.includes('#installer-windows'));
  assert.ok(!enHtml.includes('Zhiyu'), 'Bundled CTA must interpolate the real product name, never hardcode Zhiyu');
  assert.ok(enHtml.includes('Desktop v0.3.2 · Windows x64 only'));
  assert.ok(enHtml.includes('primary PC to be online and reachable'));
  assert.match(enHtml, /<code class="public-inline-code\b[^"]*">nimi-atlas<\/code>/u);
  assert.ok(!enHtml.includes('bg-black/5'));
  assert.doesNotMatch(enHtml, /App Store|应用商店/u);

  const zhHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/apps/atlas-studio?lang=zh'] },
      createElement(WebStorefrontDetail, { product, locale: 'zh', onBack: () => {} }),
    ),
  );
  assert.ok(zhHtml.includes('https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv0.5.0/Nimi-0.5.0-windows-amd64.exe'));
  assert.ok(zhHtml.includes('下载 Nimi v0.5.0（Windows · x64，含图谱工坊）'));
  assert.ok(!zhHtml.includes('macos-arm64'));
  assert.ok(!zhHtml.includes('#installer-windows'));
  assert.ok(!zhHtml.includes('织羽'));
  assert.ok(zhHtml.includes('桌面版 v0.3.2 · 仅支持 Windows x64'));
  assert.ok(zhHtml.includes('主电脑在线并可直连'));
  assert.doesNotMatch(zhHtml, /App Store|应用商店/u);

  assert.equal(
    formatDesktopAvailability(makeSampleDetail({ pc_target_releases: { 'macos-aarch64': { version: '0.3.2' }, 'windows-x86_64': { version: '0.3.2' } } }), 'en'),
    'Desktop v0.3.2 · macOS · Windows',
  );
  assert.equal(
    formatDesktopAvailability(makeSampleDetail({ pc_target_releases: { 'macos-aarch64': { version: '0.3.2' } } }), 'zh'),
    '桌面版 v0.3.2 · 仅支持 macOS arm64',
  );
  assert.equal(
    formatDesktopAvailability(makeSampleDetail({ pc_target_releases: {
      'windows-x86_64': { version: '0.2.0' }, 'macos-aarch64': { version: '0.1.0' },
    } }), 'en'),
    'Desktop · macOS arm64 v0.1.0 · Windows x64 v0.2.0',
  );
  assert.equal(
    formatDesktopAvailability(makeSampleDetail({ pc_target_releases: {} }), 'en'),
    null,
  );

  // Web app using only realm.* app_access (non-AI/non-runtime) must NOT show the primary-PC runtime requirement
  assert.equal(isAiRuntimeAccessDomain('realm.data'), false);
  assert.equal(isAiRuntimeAccessDomain('realm.profile'), false);
  assert.equal(isAiRuntimeAccessDomain('runtime.consume'), true);
  assert.equal(isAiRuntimeAccessDomain('runtime.ai.text.generate'), false);
  assert.equal(isAiRuntimeAccessDomain('ai.text'), false);

  const realmOnlyWebHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/apps/atlas-studio'] },
      createElement(WebStorefrontDetail, {
        product: makeSampleDetail({
          capabilities: [],
          technical: {
            version: '0.3.2',
            readme_markdown: 'Realm data app.',
            app_access: ['realm.data', 'realm.profile'],
          },
          distribution_modes: ['hosted-web'],
          bundled_target: null,
          pc_targets: [],
        }),
        locale: 'en',
        onBack: () => {},
      }),
    ),
  );
  assert.ok(realmOnlyWebHtml.includes('Opens directly in your browser'));
  assert.ok(!realmOnlyWebHtml.includes('primary PC to be online and reachable'));

  // Web app declaring runtime.consume via app_access (even with empty capabilities[]) MUST show primary-PC disclosure
  const runtimeAccessOnlyWebHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/apps/atlas-studio'] },
      createElement(WebStorefrontDetail, {
        product: makeSampleDetail({
          capabilities: [],
          technical: {
            version: '0.3.2',
            readme_markdown: 'Runtime app.',
            app_access: ['realm.data', 'runtime.consume'],
          },
          distribution_modes: ['hosted-web'],
          bundled_target: null,
          pc_targets: [],
        }),
        locale: 'en',
        onBack: () => {},
      }),
    ),
  );
  assert.ok(runtimeAccessOnlyWebHtml.includes('primary PC to be online and reachable'));

  // Web app without technical metadata or AI/runtime capabilities uses the lighter browser-direct disclosure
  const lightWebHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/apps/atlas-studio'] },
      createElement(WebStorefrontDetail, {
        product: makeSampleDetail({
          capabilities: [],
          technical: null,
          distribution_modes: ['hosted-web'],
          bundled_target: null,
          pc_targets: [],
        }),
        locale: 'en',
        onBack: () => {},
      }),
    ),
  );
  assert.ok(lightWebHtml.includes('Opens directly in your browser'));
  assert.ok(!lightWebHtml.includes('primary PC to be online and reachable'));
});

test('detail metadata resolves localized title, summary, and og:image across zh -> en locale switch without reverting to catalog title', () => {
  const product = makeSampleDetail();
  const zhMeta = resolveStorefrontDetailMetadata(product, 'zh');
  const enMeta = resolveStorefrontDetailMetadata(product, 'en');

  assert.equal(zhMeta.title, '图谱工坊 | Nimi');
  assert.equal(zhMeta.path, '/apps/atlas-studio');
  assert.equal(zhMeta.ogImage, `https://media.nimi.ai/nimi.atlas-studio/${HASH_B}.webp`);
  assert.equal(enMeta.title, 'Atlas Studio | Nimi');
  assert.equal(enMeta.ogImage, `https://media.nimi.ai/nimi.atlas-studio/${HASH_A}.webp`);

  // Exercise applyPublicDocumentMetadata against a lightweight mock document
  const headValues = new Map<string, string>();
  const mockDoc = {
    title: '',
    documentElement: { lang: '' },
    getElementById() {
      return null;
    },
    head: {
      querySelector(selector: string) {
        return {
          set content(value: string) {
            headValues.set(selector, value);
          },
          setAttribute(_attr: string, value: string) {
            headValues.set(selector, value);
          },
        };
      },
      appendChild() {},
    },
    createElement() {
      return { rel: '', href: '' };
    },
  };
  const previousDocument = globalThis.document;
  (globalThis as unknown as { document: unknown }).document = mockDoc;
  try {
    applyPublicDocumentMetadata(zhMeta.title, zhMeta.description, zhMeta.path, 'zh', zhMeta.ogImage);
    assert.equal(mockDoc.title, '图谱工坊 | Nimi');
    assert.equal(mockDoc.documentElement.lang, 'zh');
    assert.equal(headValues.get('meta[property="og:image"]'), zhMeta.ogImage);
    assert.equal(headValues.get('link[rel="canonical"]'), 'https://nimi.ai/apps/atlas-studio');

    // Locale switch zh -> en keeps detail title & updates og:image
    applyPublicDocumentMetadata(enMeta.title, enMeta.description, enMeta.path, 'en', enMeta.ogImage);
    assert.equal(mockDoc.title, 'Atlas Studio | Nimi');
    assert.equal(mockDoc.documentElement.lang, 'en');
    assert.equal(headValues.get('meta[property="og:title"]'), 'Atlas Studio | Nimi');
    assert.equal(headValues.get('meta[property="og:image"]'), enMeta.ogImage);

    // Returning to /apps catalog resets og:image back to default portal image
    applyPublicDocumentMetadata('Explore Apps | Nimi', 'Explore apps on Nimi.', '/apps', 'en');
    assert.equal(mockDoc.title, 'Explore Apps | Nimi');
    assert.equal(headValues.get('meta[property="og:image"]'), 'https://nimi.ai/og-image.png');
    assert.equal(headValues.get('link[rel="canonical"]'), 'https://nimi.ai/apps');
  } finally {
    if (previousDocument === undefined) {
      delete (globalThis as unknown as { document?: unknown }).document;
    } else {
      (globalThis as unknown as { document: unknown }).document = previousDocument;
    }
  }

  // Verify single-metadata-writer gate: PublicStorefrontPage disables catalog metadata whenever slug is present
  const pageSource = fs.readFileSync(
    path.join(WEB_ROOT, 'src', 'pages', 'storefront', 'public-storefront-page.tsx'),
    'utf8',
  );
  assert.match(pageSource, /usePublicDocumentMetadata\([\s\S]*?\{\s*enabled:\s*!slug\s*\}/u);
});

test('PublicStorefrontPage, StaticPage apps shell, and apps.html use non-commercial copy and keep story-nav as a direct child of .story-site', () => {
  for (const locale of ['zh', 'en'] as const) {
    const catalogHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: [`/apps?lang=${locale}`] },
        createElement(PublicStorefrontPage, {
          locale,
          onLocaleChange: () => {},
          initialHome: makeSampleHome(),
        }),
      ),
    );
    assert.ok(catalogHtml.includes('id="apps-catalog"'));
    assert.ok(catalogHtml.includes('id="create-your-own"'));
    assert.ok(!catalogHtml.includes('public-storefront-nav-shell'), 'Header must not be wrapped in an extra shell div');
    assert.match(
      catalogHtml,
      /<div class="story-site public-site-shell public-storefront-shell"[^>]*><a href="#main-content" class="skip-link">[^<]*<\/a><header\b[^>]*class="[^"]*\bstory-nav\b/u,
      `story-nav must be a direct child of .story-site (${locale})`,
    );
    assert.doesNotMatch(catalogHtml, /App Store|应用商店/u);

    const staticAppsHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: [`/apps?lang=${locale}`] },
        createElement(StaticPage, { kind: 'apps' }),
      ),
    );
    assert.doesNotMatch(staticAppsHtml, /App Store|应用商店/u);
  }

  const appsHtml = fs.readFileSync(path.join(WEB_ROOT, 'apps.html'), 'utf8');
  assert.ok(appsHtml.includes('<title>Explore Apps | Nimi</title>'));
  assert.ok(appsHtml.includes('rel="canonical" href="https://nimi.ai/apps"'));
  assert.doesNotMatch(appsHtml, /App Store|应用商店/u);

  const shellHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(PublicSiteShell, {
        locale: 'en',
        onLocaleChange: () => {},
        shellClassName: 'public-storefront-shell',
        children: createElement(InertMarkdownBlocks, { content: 'Run `nimi start` locally.' }),
      }),
    ),
  );
  assert.match(shellHtml, /<code class="public-inline-code\b[^"]*">nimi start<\/code>/u);
  assert.ok(!shellHtml.includes('bg-black/5'));
});

test('web stylesheets preserve cascade layer, navy dark mode alignment, scroll mask, focus-ring exclusion, and icon aspect fixes', () => {
  const foundationCss = fs.readFileSync(path.join(WEB_ROOT, 'src', 'foundation.css'), 'utf8');
  const storefrontCss = fs.readFileSync(
    path.join(WEB_ROOT, 'src', 'pages', 'storefront', 'storefront.css'),
    'utf8',
  );
  const storyCss = fs.readFileSync(path.join(WEB_ROOT, 'src', 'landing', 'story.css'), 'utf8');
  const siteCss = fs.readFileSync(path.join(WEB_ROOT, 'src', 'site.css'), 'utf8');

  assert.ok(foundationCss.includes('@import "@nimiplatform/storefront-ui/styles.css";'));
  assert.ok(foundationCss.includes('@import "./pages/storefront/storefront.css";'));

  assert.match(storefrontCss, /@layer components\s*\{/u);
  assert.match(storefrontCss, /\.public-storefront-shell::before\s*\{/u);
  assert.match(storefrontCss, /:is\(\[data-nimi-scheme="dark"\],\s*\.dark\)/u);
  assert.ok(storefrontCss.includes('#0b1220'));
  assert.doesNotMatch(storefrontCss, /#101813|#17221d|#243129|prefers-color-scheme:\s*dark/u);

  assert.match(storyCss, /:not\(:where\(\[data-demo-interactive="true"\] \*,\s*\[data-canonical-composer-root="true"\] \*,\s*\.sf \*\)\):focus-visible/u);

  assert.match(siteCss, /\.public-app-card-media\s*>\s*img\s*\{/u);
  assert.doesNotMatch(siteCss, /\.public-app-card-media\s+img\s*\{/u);
  assert.match(siteCss, /\.public-site-shell\s+\.public-app-posture-callout/u);
  assert.match(siteCss, /\.public-site-shell\s+\.public-app-detail-icon\s*\{/u);
  assert.match(siteCss, /\.public-inline-code\s*\{/u);
  assert.match(siteCss, /\.public-app-card-media-fallback\s*\{/u);
});

test('only assets containing the App and meeting its declared minimum can be offered', () => {
  const mac = { target: 'macos-arm64', version: '1.2.0-rc.10', bundledApps: ['nimi.example'],
    minimumOsVersion: '26.0', url: 'https://example.test/mac.pkg', sha256: HASH_A };
  const win = { ...mac, target: 'windows-amd64', version: '1.2.0-rc.9' };
  const assets = [mac, win];
  assert.deepEqual(bundledInstallers('nimi.example', '1.2.0-rc.10', assets), [mac]);
  assert.deepEqual(bundledInstallers('nimi.other', '0.0.1', assets), []);
  assert.deepEqual(bundledInstallers('nimi.example', '1.2.0', assets), []);
  assert.deepEqual(bundledInstallers('nimi.example', '1.2.0-rc.9', []), []);
});

test('a registered product without a published storefront has no bundled download action', () => {
  const product = makeSampleDetail({
    app_id: 'nimi.zhiyu', storefront: null, active_revision: null, detail_status: 'product_only',
    bundled_target: {
      bundled_in: 'nimi-home-desktop',
      min_host_version: '0.2.5-rc.15',
      installers: [
        {
          target: 'windows-amd64',
          version: '0.2.5-rc.16',
          url: 'https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv0.2.5-rc.16/Nimi-0.2.5-rc.16-windows-amd64.exe',
        },
      ],
    },
  });
  const html = renderToStaticMarkup(createElement(MemoryRouter, {},
    createElement(WebStorefrontDetail, { product, locale: 'en', onBack() {} })));
  assert.ok(!html.includes('Nimi-0.2.5-rc.16-windows-amd64.exe'));
  assert.ok(!html.includes('#installer-'));
});

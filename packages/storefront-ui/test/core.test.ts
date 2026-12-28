import { describe, expect, it } from 'vitest';
import {
  appendRetryParam,
  hasPublishedWebEntry,
  publicationDeadline,
  storefrontCardSchema,
  storefrontDetailSchema,
  storefrontHomeSchema,
  storefrontPageSchema,
  storefrontImage,
  storefrontText,
  type StorefrontSlot,
} from '../src/core.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const REV = 'f'.repeat(64);

function makeAsset(appId: string, hash: string, ext: 'webp' | 'png' = 'webp') {
  const base = `https://media.nimi.ai/${appId}/${hash}`;
  return {
    url: `${base}.${ext}`,
    width: 1200,
    height: 675,
    media_type: ext === 'png' ? ('image/png' as const) : ('image/webp' as const),
    variants: {
      w480: `${base}.w480.webp`,
      w960: `${base}.w960.webp`,
    },
  };
}

function makeSlot(appId = 'world.nimi.demo', hash = HASH_A): StorefrontSlot {
  return {
    alt: { en: 'Demo image', zh: '示例图片' },
    default: makeAsset(appId, hash),
    locales: {
      zh: makeAsset(appId, HASH_B),
    },
  };
}

function makeCard(overrides: Record<string, unknown> = {}) {
  const appId = typeof overrides.app_id === 'string' ? overrides.app_id : 'world.nimi.demo';
  return {
    app_id: appId,
    slug: 'demo-app',
    publisher_id: 'nimi',
    display_name: 'Demo App',
    names: { en: 'Demo App', zh: '示例应用' },
    taglines: { en: 'Fast local workflow', zh: '快速本地工作流' },
    summaries: { en: 'A demo application', zh: '一个示例应用' },
    default_locale: 'en',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['hosted-web', 'desktop'],
    bundled_target: null,
    pc_targets: ['macos-aarch64', 'windows-x86_64'],
    pc_target_releases: {},
    displayed_version: '1.0.0',
    web: { url: 'https://demo-app.nimi.xyz/', version: '1.0.0' },
    capabilities: ['text.generate'],
    primary_genre: 'creation',
    secondary_genres: [],
    tag_ids: ['local-first'],
    accent_color: '#1b6ef3',
    surface_tone: 'dark',
    active_revision: 1,
    published_at: '2026-04-01T00:00:00Z',
    updated_at: '2026-04-01T00:00:00Z',
    blocked: false,
    media: {
      icon: makeSlot(appId),
      capsule_wide: makeSlot(appId),
      hero_banner: makeSlot(appId),
    },
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/demo-app',
    safety_summary: { version: '1.0.0', declared: true },
    ...overrides,
  };
}

describe('storefrontText and storefrontImage fallback separation', () => {
  it('resolves storefrontText through exact -> base -> defaultLocale -> en', () => {
    const translations = {
      'zh-CN': '简体标题',
      zh: '中文标题',
      ja: '日本語タイトル',
      en: 'English Title',
    };
    expect(storefrontText(translations, 'zh_CN', 'en')).toBe('简体标题');
    expect(storefrontText(translations, 'zh-TW', 'en')).toBe('中文标题');
    expect(storefrontText(translations, 'fr-FR', 'ja')).toBe('日本語タイトル');
    expect(storefrontText(translations, 'fr-FR', 'de')).toBe('English Title');
    expect(storefrontText({ ko: '한국어' }, 'fr-FR', 'de')).toBe('');
  });

  it('resolves storefrontImage through exact -> base -> slot.default without crossing defaultLocale', () => {
    const slot: StorefrontSlot = {
      alt: { en: 'Cover' },
      default: makeAsset('world.nimi.demo', HASH_A),
      locales: {
        zh: makeAsset('world.nimi.demo', HASH_B),
        'en-GB': makeAsset('world.nimi.demo', 'c'.repeat(64)),
      },
    };
    expect(storefrontImage(slot, 'en_GB').url).toContain('c'.repeat(64));
    expect(storefrontImage(slot, 'zh-CN').url).toContain(HASH_B);
    expect(storefrontImage(slot, 'fr-FR').url).toContain(HASH_A);
    expect(storefrontImage(slot, 'en-US').url).toContain(HASH_A);
  });
});

describe('media.nimi.ai URL & rendition validation', () => {
  it('accepts valid multi-segment app_id including single-character segments and undefined optional variants', () => {
    const appId = 'a.b-1.c';
    const card = makeCard({
      app_id: appId,
      media: {
        icon: {
          alt: { en: 'Icon' },
          default: {
            url: `https://media.nimi.ai/${appId}/${HASH_A}.png`,
            width: 512,
            height: 512,
            media_type: 'image/png',
            variants: { w480: undefined, w960: `https://media.nimi.ai/${appId}/${HASH_A}.w960.webp` },
          },
        },
        capsule_wide: makeSlot(appId),
        hero_banner: makeSlot(appId),
      },
    });
    expect(storefrontCardSchema.safeParse(card).success).toBe(true);
  });

  it('rejects leading or trailing hyphens in media.nimi.ai app_id segments', () => {
    for (const badId of ['-bad.app', 'bad-.app', 'world.-nimi.demo', 'world.nimi-.demo', 'single']) {
      const card = makeCard({
        media: {
          icon: {
            alt: { en: 'Icon' },
            default: {
              url: `https://media.nimi.ai/${badId}/${HASH_A}.webp`,
              width: 512,
              height: 512,
              media_type: 'image/webp',
            },
          },
          capsule_wide: makeSlot(),
          hero_banner: makeSlot(),
        },
      });
      expect(storefrontCardSchema.safeParse(card).success).toBe(false);
    }
  });

  it('rejects invalid variant rendition URLs', () => {
    const card = makeCard({
      media: {
        icon: {
          alt: { en: 'Icon' },
          default: {
            url: `https://media.nimi.ai/world.nimi.demo/${HASH_A}.webp`,
            width: 512,
            height: 512,
            media_type: 'image/webp',
            variants: {
              w480: `https://media.nimi.ai/world.nimi.demo/${HASH_A}.w480.png`,
            },
          },
        },
        capsule_wide: makeSlot(),
        hero_banner: makeSlot(),
      },
    });
    expect(storefrontCardSchema.safeParse(card).success).toBe(false);
  });

  it('enforces https://<slug>.nimi.xyz/ web launch parity', () => {
    const mismatch = makeCard({
      slug: 'demo-app',
      web: { url: 'https://other-app.nimi.xyz/', version: '1.0.0' },
    });
    expect(storefrontCardSchema.safeParse(mismatch).success).toBe(false);
  });

  it('hard-cuts storefrontCardSchema to non-null media/genre/brand while accepting minimal storefront omitting hero_banner', () => {
    expect(storefrontCardSchema.safeParse(makeCard({ media: null })).success).toBe(false);
    expect(storefrontCardSchema.safeParse(makeCard({ primary_genre: null })).success).toBe(false);
    const minimal = makeCard({
      media: {
        icon: makeSlot(),
        capsule_wide: makeSlot(),
      },
    });
    expect(storefrontCardSchema.safeParse(minimal).success).toBe(true);
  });
});

describe('storefrontHomeSchema and storefrontDetailSchema contract alignment', () => {
  const baseHome = () => ({
    schema_version: 2 as const,
    revision: REV,
    taxonomy: {
      genres: [
        {
          id: 'creation',
          slug: 'creation',
          label: { en: 'Creation', zh: '创作' },
          description: { en: 'Creative apps', zh: '创作应用' },
          icon_token: 'sparkles',
          display_order: 1,
        },
      ],
      tags: [{ id: 'local-first', label: { en: 'Local first' }, group: 'privacy' as const }],
    },
    has_bundled_apps: false,
    hero_spotlight: [
      {
        id: 'spot-1',
        app_id: 'world.nimi.demo',
        slug: 'demo-app',
        eyebrow: { en: 'Featured' },
        headline: { en: 'Demo App' },
        subheadline: { en: 'Try it now' },
        product: makeCard(),
      },
    ],
    shelves: [
      {
        id: 'featured',
        kind: 'featured' as const,
        layout: 'capsule-row' as const,
        title: { en: 'Featured' },
        items: [makeCard()],
      },
    ],
  });

  it('accepts shelves omitting subtitle and genre_id, and rejects explicit null values', () => {
    expect(storefrontHomeSchema.safeParse(baseHome()).success).toBe(true);

    const withNullGenre = baseHome();
    (withNullGenre.shelves[0] as Record<string, unknown>).genre_id = null;
    expect(storefrontHomeSchema.safeParse(withNullGenre).success).toBe(false);

    const withNullSubtitle = baseHome();
    (withNullSubtitle.shelves[0] as Record<string, unknown>).subtitle = null;
    expect(storefrontHomeSchema.safeParse(withNullSubtitle).success).toBe(false);
  });

  it('rejects spotlight identity mismatch', () => {
    const home = baseHome();
    home.hero_spotlight[0]!.slug = 'wrong-slug';
    expect(storefrontHomeSchema.safeParse(home).success).toBe(false);
  });

  it('rejects direct details without the required directory revision, even when active_revision is present', () => {
    const detail = {
      ...makeCard(), schema_version: 2, detail_status: 'published', publisher: null,
      storefront: null, technical: null,
    };
    expect(storefrontDetailSchema.safeParse(detail).success).toBe(false);
    expect(storefrontDetailSchema.safeParse({ ...detail, revision: 'invalid' }).success).toBe(false);
    expect(storefrontHomeSchema.safeParse({ ...baseHome(), revision: undefined }).success).toBe(false);
    expect(storefrontPageSchema.safeParse({ schema_version: 2, products: [], next: null }).success).toBe(false);
  });

  it('accepts technical localization entries with optional introduction_markdown', () => {
    const detail = {
      ...makeCard(),
      schema_version: 2 as const,
      revision: 'b'.repeat(64),
      detail_status: 'published' as const,
      publisher: null,
      storefront: null,
      technical: {
        version: '1.0.0',
        readme_markdown: '# Demo',
        localization: {
          default_locale: 'en',
          locales: {
            en: { display_name: 'Demo App', summary: 'Summary', introduction_markdown: '# Intro' },
            zh: { display_name: '示例应用', summary: '中文简介' },
          },
        },
      },
    };
    expect(storefrontDetailSchema.safeParse(detail).success).toBe(true);
  });
  it('requires verified HTTPS installers on non-null bundled_target and rejects legacy installer_targets', () => {
    expect(
      storefrontCardSchema.safeParse(
        makeCard({
          bundled_target: { bundled_in: 'nimi-home-desktop', min_host_version: '0.2.5' },
        }),
      ).success,
    ).toBe(false);
    expect(
      storefrontCardSchema.safeParse(
        makeCard({
          bundled_target: {
            bundled_in: 'nimi-home-desktop',
            min_host_version: '0.2.5',
            installer_targets: ['windows-amd64'],
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      storefrontCardSchema.safeParse(
        makeCard({
          bundled_target: {
            bundled_in: 'nimi-home-desktop',
            min_host_version: '0.2.5',
            installers: [{ target: 'windows-amd64', version: '0.2.5', url: 'http://insecure.example/nimi.exe' }],
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      storefrontCardSchema.safeParse(
        makeCard({
          bundled_target: {
            bundled_in: 'nimi-home-desktop',
            min_host_version: '0.2.5',
            installers: [
              {
                target: 'windows-amd64',
                version: '0.2.5',
                url: 'https://github.com/nimiplatform/nimi/releases/download/nimi%2Fv0.2.5/Nimi-0.2.5-windows-amd64.exe',
              },
            ],
          },
        }),
      ).success,
    ).toBe(true);
  });
});

describe('appendRetryParam', () => {
  it('leaves media.nimi.ai URLs and zero attempts untouched, and appends retry nonce to other URLs', () => {
    const cdn = `https://media.nimi.ai/world.nimi.demo/${HASH_A}.webp`;
    expect(appendRetryParam(cdn, 0)).toBe(cdn);
    expect(appendRetryParam(cdn, 2)).toBe(cdn);

    const localWithQuery = 'nimi-shell-file://local/?path=%2Ftmp%2Fposter.webp';
    expect(appendRetryParam(localWithQuery, 0)).toBe(localWithQuery);
    expect(appendRetryParam(localWithQuery, 1)).toBe(`${localWithQuery}&retry=1`);

    const localPlain = 'https://example.test/poster.webp';
    expect(appendRetryParam(localPlain, 2)).toBe(`${localPlain}?retry=2`);
  });
});

it('uses the older of apparent and upstream ages without extending a publication after a clock change', () => {
  const now = Date.UTC(2026, 11, 27);
  const headers = new Headers({ 'Cache-Control': 'max-age=60', Date: new Date(now - 59_000).toUTCString(), Age: '0' });
  expect(publicationDeadline(headers, now - 50, now)).toBe(now + 1000);
  headers.set('X-Storefront-Served-At', String(now));
  const fast = now + 120_000;
  expect(publicationDeadline(headers, fast - 50, fast)).toBe(fast + 1000);
  headers.set('Date', new Date(now).toUTCString());
  expect(publicationDeadline(headers, fast - 50, fast)).toBe(fast + 59_950);
  headers.set('Age', '59');
  expect(publicationDeadline(headers, fast - 50, fast)).toBe(fast + 950);
  headers.delete('X-Storefront-Served-At');
  headers.set('Date', new Date(now + 120_000).toUTCString());
  headers.set('Age', '59');
  expect(publicationDeadline(headers, now - 400, now)).toBe(now + 600);
  expect(publicationDeadline(headers, now + 500, now)).toBe(0);
  headers.set('Age', 'unknown');
  expect(publicationDeadline(headers, now, now)).toBe(0);
  headers.set('Age', '0');
  headers.set('Date', 'invalid');
  expect(publicationDeadline(headers, now, now)).toBe(0);
});

it('requires current publication and the reviewed client for a Web action', () => {
  const web = { url: 'https://demo-app.nimi.xyz/', client_id: 'demo.web', version: '1.0.0' };
  const product = { web, active_revision: 1, blocked: false };
  expect(hasPublishedWebEntry(product)).toBe(true);
  expect(hasPublishedWebEntry({ ...product, blocked: true })).toBe(false);
  expect(hasPublishedWebEntry({ ...product, active_revision: null })).toBe(false);
  expect(hasPublishedWebEntry({ ...product, web: { ...web, client_id: undefined } })).toBe(false);
  const headers = new Headers({ 'cache-control': 'public, max-age=120, must-revalidate', age: '58' });
  expect(publicationDeadline(headers, 10_000, 11_500)).toBe(12_000);
  headers.set('cache-control', 'no-cache, max-age=60');
  expect(publicationDeadline(headers, 10_000, 11_500)).toBe(0);
});

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import type { NimiElectronIpcMainInvokeEvent } from '@nimiplatform/kit/shell/electron/main';
import type { StorefrontCard, StorefrontDetail, StorefrontHome, StorefrontPage } from '@nimiplatform/storefront-ui/core';

const electronMockUrl = `data:text/javascript,${encodeURIComponent(`
export const state = { isPackaged: true, calls: [], responder: null };
export const app = {
  get isPackaged() { return state.isPackaged; },
};
export const net = {
  async fetch(url, init) {
    state.calls.push({ url, init });
    if (!state.responder) throw new Error('no-responder');
    return state.responder(url, init);
  },
};
`)}`.trim();

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') return { url: electronMockUrl, shortCircuit: true };
    return next(specifier, context);
  },
});

const { state } = await import(electronMockUrl);
const {
  PRODUCTION_STOREFRONT_ORIGIN,
  STOREFRONT_DIRECTORY_PATH,
  resolveStorefrontDirectoryEndpoint,
  storefrontDirectoryCommands,
} = await import('../src-electron/storefront-directory-host.js');
hooks.deregister();

const REVISION = 'a'.repeat(64);
const SHA_ICON = '1'.repeat(64);
const SHA_WIDE = '2'.repeat(64);
const SHA_HERO = '3'.repeat(64);
const SHA_SHOT_1 = '4'.repeat(64);
const SHA_SHOT_2 = '5'.repeat(64);

function makeCard(slug = 'parentos', appId = 'nimi.parentos'): StorefrontCard {
  return {
    app_id: appId,
    slug,
    publisher_id: 'nimi-official',
    display_name: 'ParentOS',
    names: { en: 'ParentOS', zh: 'ParentOS' },
    taglines: { en: 'Calm family rhythm', zh: '家庭日常节奏助手' },
    summaries: { en: 'Track family milestones.', zh: '记录家庭日常。' },
    default_locale: 'zh',
    origin: 'nimi-official',
    upstream: null,
    distribution_modes: ['desktop', 'hosted-web'],
    bundled_target: null,
    pc_targets: ['windows-x86_64'],
    pc_target_releases: {
      'windows-x86_64': { version: '0.1.11', size: 12_582_912, os: 'windows', arch: 'x86_64' },
    },
    displayed_version: '0.1.11',
    web: { url: `https://${slug}.nimi.xyz/`, version: '0.1.10' },
    capabilities: ['text.generate'],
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
        alt: { en: 'Icon', zh: '图标' },
        default: { url: `https://media.nimi.ai/${appId}/${SHA_ICON}.png`, width: 512, height: 512, media_type: 'image/png' },
      },
      capsule_wide: {
        alt: { en: 'Cover', zh: '封面' },
        default: { url: `https://media.nimi.ai/${appId}/${SHA_WIDE}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
      },
      hero_banner: {
        alt: { en: 'Hero', zh: '头图' },
        default: { url: `https://media.nimi.ai/${appId}/${SHA_HERO}.webp`, width: 1920, height: 820, media_type: 'image/webp' },
      },
    },
    license: 'MIT',
    repository: 'https://github.com/nimiplatform/parentos',
    safety_summary: { version: '0.1.11', declared: true },
  };
}

function makeHome(): StorefrontHome {
  const card = makeCard();
  return {
    schema_version: 2,
    revision: REVISION,
    taxonomy: {
      genres: [
        {
          id: 'lifestyle',
          slug: 'lifestyle',
          label: { en: 'Lifestyle', zh: '生活' },
          description: { en: 'Daily life apps', zh: '日常生活应用' },
          icon_token: 'heart',
          display_order: 1,
        },
      ],
      tags: [
        {
          id: 'local-first',
          label: { en: 'Local-first', zh: '本地优先' },
          group: 'privacy',
        },
      ],
    },
    has_bundled_apps: false,
    hero_spotlight: [
      {
        id: 'spot-parentos',
        app_id: card.app_id,
        slug: card.slug,
        eyebrow: { en: 'Featured', zh: '精选' },
        headline: { en: 'Calm family rhythm', zh: '把家庭日常收进一处' },
        subheadline: { en: 'Works on web and desktop.', zh: '网页即开，桌面常驻。' },
        product: card,
      },
    ],
    shelves: [],
  };
}

function makePage(): StorefrontPage {
  return {
    schema_version: 2,
    revision: REVISION,
    products: [makeCard()],
    next: null,
  };
}

function makeDetail(slug = 'parentos'): StorefrontDetail {
  const card = makeCard(slug, 'nimi.parentos');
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
      primary_genre: 'lifestyle',
      secondary_genres: [],
      tag_ids: ['local-first'],
      accent_color: '#2563EB',
      surface_tone: 'dark',
      locales: {
        zh: { display_name: 'ParentOS', tagline: '家庭日常节奏助手', summary: '记录家庭日常。', introduction_markdown: '# ParentOS', highlights: [] },
        en: { display_name: 'ParentOS', tagline: 'Calm family rhythm', summary: 'Track family milestones.', introduction_markdown: '# ParentOS', highlights: [] },
      },
      media: {
        ...card.media!,
        showcase: [
          {
            id: 'scene-1',
            kind: 'poster',
            target_carrier: 'desktop',
            is_fictional_sample: false,
            title: { en: 'Scene 1', zh: '场景 1' },
            caption: { en: 'Caption 1', zh: '说明 1' },
            alt: { en: 'Alt 1', zh: '图 1' },
            default: { url: `https://media.nimi.ai/nimi.parentos/${SHA_SHOT_1}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
          },
          {
            id: 'scene-2',
            kind: 'poster',
            target_carrier: 'hosted-web',
            is_fictional_sample: false,
            title: { en: 'Scene 2', zh: '场景 2' },
            caption: { en: 'Caption 2', zh: '说明 2' },
            alt: { en: 'Alt 2', zh: '图 2' },
            default: { url: `https://media.nimi.ai/nimi.parentos/${SHA_SHOT_2}.webp`, width: 1280, height: 720, media_type: 'image/webp' },
          },
        ],
      },
    },
    technical: null,
  };
}

const FAKE_EVENT = {} as NimiElectronIpcMainInvokeEvent;

describe('storefrontDirectoryCommands (main-process read-only IPC)', () => {
  it('exposes strictly 3 read-only commands, enforces sender auth, and validates home/list/detail', async () => {
    const calls: Array<{ url: string; init: { method: string; credentials: string; redirect: string } }> = [];
    const commands = storefrontDirectoryCommands((event) => event === FAKE_EVENT, {
      isPackaged: true,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.endsWith('/home')) return new Response(JSON.stringify(makeHome()), { status: 200 });
        if (url.includes('?genre=lifestyle')) return new Response(JSON.stringify(makePage()), { status: 200 });
        if (url.endsWith('/parentos')) return new Response(JSON.stringify(makeDetail('parentos')), { status: 200 });
        return new Response('Not found', { status: 404 });
      },
    });

    assert.deepEqual(Object.keys(commands).sort(), [
      'storefront_list_catalog',
      'storefront_read_detail',
      'storefront_read_home',
    ]);

    // Unauthorized sender must fail before touching network.
    await assert.rejects(
      () => commands.storefront_read_home({ event: {} as NimiElectronIpcMainInvokeEvent, payload: {} }),
      /storefront-home-sender-required/,
    );
    assert.equal(calls.length, 0);

    const home = await commands.storefront_read_home({ event: FAKE_EVENT, payload: {} });
    assert.equal(home.hero_spotlight[0]?.slug, 'parentos');

    const page = await commands.storefront_list_catalog({ event: FAKE_EVENT, payload: { genre: 'lifestyle' } });
    assert.equal(page.products[0]?.app_id, 'nimi.parentos');

    const detail = await commands.storefront_read_detail({ event: FAKE_EVENT, payload: { slug: 'parentos' } });
    assert.equal(detail.slug, 'parentos');

    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.ok(call.url.startsWith(PRODUCTION_STOREFRONT_ORIGIN + STOREFRONT_DIRECTORY_PATH));
      assert.equal(call.init.method, 'GET');
      assert.equal(call.init.credentials, 'omit');
      assert.equal(call.init.redirect, 'error');
    }

    await assert.rejects(
      () => commands.storefront_read_detail({ event: FAKE_EVENT, payload: { slug: 'missing' } }),
      /storefront-not-found/,
    );
  });

  it('forwards the entire page query, distinguishes expired cursors and verifies versioned details', async () => {
    const calls: URL[] = [];
    const commands = storefrontDirectoryCommands(() => true, {
      isPackaged: true,
      fetchImpl: async url => {
        calls.push(new URL(url));
        if (url.includes('version=0.1.10')) return Response.json({ error: 'version_not_found' }, { status: 404 });
        if (url.includes('after=')) return Response.json({ error: 'invalid_cursor' }, { status: 400 });
        return Response.json(makeDetail());
      },
    });
    const filters = { q: 'Notes + 201', genre: 'lifestyle', carrier: 'desktop', limit: 50, after: 'old-view' };
    await assert.rejects(() => commands.storefront_list_catalog({ event: FAKE_EVENT, payload: filters }), /storefront-invalid-cursor/);
    assert.deepEqual(Object.fromEntries(calls[0]!.searchParams), { ...filters, limit: '50' });
    const detail = await commands.storefront_read_detail({ event: FAKE_EVENT, payload: { slug: 'parentos', version: '0.1.11' } });
    assert.equal(detail.revision, REVISION);
    assert.equal(calls[1]!.searchParams.get('version'), '0.1.11');
    await assert.rejects(() => commands.storefront_read_detail({ event: FAKE_EVENT, payload: { slug: 'parentos', version: '0.1.10' } }), /storefront-version-changed/);
  });

  it('normalizes non-JSON HTML error pages and oversized responses to storefront-directory-unavailable', async () => {
    const htmlCommands = storefrontDirectoryCommands(() => true, {
      isPackaged: true,
      fetchImpl: async () => new Response('<html><body>Bad Gateway</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    });
    await assert.rejects(
      () => htmlCommands.storefront_read_home({ event: FAKE_EVENT, payload: {} }),
      /^Error: storefront-directory-unavailable$/,
    );

    const oversizedCommands = storefrontDirectoryCommands(() => true, {
      isPackaged: true,
      maxResponseBytes: 64,
      fetchImpl: async () => new Response(JSON.stringify(makeHome()), { status: 200 }),
    });
    await assert.rejects(
      () => oversizedCommands.storefront_read_home({ event: FAKE_EVENT, payload: {} }),
      /^Error: storefront-directory-unavailable$/,
    );

    const mismatchCommands = storefrontDirectoryCommands(() => true, {
      isPackaged: true,
      fetchImpl: async () => new Response(JSON.stringify(makeDetail('other-slug')), { status: 200 }),
    });
    await assert.rejects(
      () => mismatchCommands.storefront_read_detail({ event: FAKE_EVENT, payload: { slug: 'parentos' } }),
      /storefront-product-mismatch/,
    );
  });

  it('passes through only the remaining edge lifetime and treats non-storable details as unavailable for actions', async () => {
    let response = Response.json(makeDetail(), { headers: { 'Cache-Control': 'public, max-age=60', Age: '57' } });
    const commands = storefrontDirectoryCommands(() => true, {
      isPackaged: true,
      fetchImpl: async (_url, init) => {
        assert.equal(init.cache, 'no-store');
        return response;
      },
    });
    const read = () => commands.storefront_read_detail({ event: FAKE_EVENT, payload: { slug: 'parentos', version: '0.1.11' } });
    const before = Date.now();
    const result = await read();
    assert.ok('freshUntil' in result && result.freshUntil <= Date.now() + 3000 && result.freshUntil >= before + 3000);
    response = Response.json(makeDetail(), { headers: { 'Cache-Control': 'no-store' } });
    assert.equal((await read()).detail_status, 'pending');
    for (const status of [404, 410]) {
      response = new Response('Not found', { status });
      await assert.rejects(read, /storefront-not-found/);
    }
    response = Response.json({ ...makeDetail(), technical: { version: '0.1.12', readme_markdown: '' } });
    await assert.rejects(read, /storefront-version-changed/);
  });

  it('propagates the original edge deadline to each page and recommended card, ignoring untrusted timestamps', async () => {
    const date = Date.now();
    let headers: Record<string, string> = { 'Cache-Control': 'public, max-age=120', Age: '59' };
    const commands = storefrontDirectoryCommands(() => true, {
      isPackaged: true,
      fetchImpl: async url => {
        const value = url.endsWith('/home') ? makeHome() : makePage();
        if ('products' in value) Object.assign(value.products[0]!, { freshUntil: Number.MAX_SAFE_INTEGER });
        return Response.json(value, { headers });
      },
    });
    const request = { event: FAKE_EVENT, payload: {} };
    const page = await commands.storefront_list_catalog(request);
    assert.ok(page.freshUntil <= Date.now() + 1000 && page.freshUntil >= date + 1000);
    assert.equal(page.products[0]?.freshUntil, page.freshUntil);
    headers = { 'Cache-Control': 'max-age=60', Date: new Date(date - 59_000).toUTCString() };
    const home = await commands.storefront_read_home(request);
    assert.ok(home.freshUntil <= date + 1000);
    assert.equal(Reflect.get(home.hero_spotlight[0]!.product, 'freshUntil'), home.freshUntil);
    for (const policy of ['no-store', 'no-cache, max-age=60', 'invalid']) {
      headers = { 'Cache-Control': policy };
      assert.equal((await commands.storefront_list_catalog(request)).products[0]?.freshUntil, 0);
    }
  });

  it('locks packaged builds to production origin and restricts unpackaged preview origins to strict allowlist', async () => {
    // Packaged build ALWAYS ignores previewOrigin.
    assert.equal(
      resolveStorefrontDirectoryEndpoint({ isPackaged: true, previewOrigin: 'http://127.0.0.1:8788' }),
      'https://nimi.ai/.well-known/nimi-apps',
    );
    assert.equal(
      resolveStorefrontDirectoryEndpoint({ isPackaged: true, previewOrigin: 'https://evil.example' }),
      'https://nimi.ai/.well-known/nimi-apps',
    );

    // Unpackaged build accepts strictly allowlisted localhost / 127.0.0.1 / project-scoped nimi-6jb.pages.dev origins.
    assert.equal(
      resolveStorefrontDirectoryEndpoint({ isPackaged: false, previewOrigin: 'http://127.0.0.1:8788' }),
      'http://127.0.0.1:8788/.well-known/nimi-apps',
    );
    assert.equal(
      resolveStorefrontDirectoryEndpoint({ isPackaged: false, previewOrigin: 'http://localhost:8787' }),
      'http://localhost:8787/.well-known/nimi-apps',
    );
    assert.equal(
      resolveStorefrontDirectoryEndpoint({ isPackaged: false, previewOrigin: 'https://nimi-6jb.pages.dev' }),
      'https://nimi-6jb.pages.dev/.well-known/nimi-apps',
    );
    assert.equal(
      resolveStorefrontDirectoryEndpoint({ isPackaged: false, previewOrigin: 'https://preview-abc.nimi-6jb.pages.dev' }),
      'https://preview-abc.nimi-6jb.pages.dev/.well-known/nimi-apps',
    );

    // Unpackaged build rejects any untrusted origin, unrelated pages.dev project, subpath, credentials, or invalid port.
    for (const invalid of [
      'https://evil.example',
      'http://192.168.1.50:8788',
      'https://pilot-v2.pages.dev',
      'https://unrelated.pages.dev',
      'https://nimi-6jb.pages.dev/extra',
      'https://fixture-user@nimi-6jb.pages.dev',
      'http://localhost:99999',
      'http://127.0.0.1:0',
      'https://sub.preview-abc.nimi-6jb.pages.dev',
      'http://nimi-6jb.pages.dev',
    ]) {
      assert.throws(
        () => resolveStorefrontDirectoryEndpoint({ isPackaged: false, previewOrigin: invalid }),
        /storefront-preview-origin-invalid/,
        `expected rejection for ${invalid}`,
      );
    }

    // Verify default Electron app.isPackaged hook respects the same lock.
    state.isPackaged = false;
    state.calls.length = 0;
    state.responder = async () => new Response(JSON.stringify(makePage()), { status: 200 });
    const prevEnv = process.env.NIMI_STOREFRONT_PREVIEW_ORIGIN;
    process.env.NIMI_STOREFRONT_PREVIEW_ORIGIN = 'https://preview-abc.nimi-6jb.pages.dev';
    try {
      const envCommands = storefrontDirectoryCommands(() => true);
      await envCommands.storefront_list_catalog({ event: FAKE_EVENT, payload: {} });
      assert.equal(state.calls[0]?.url, 'https://preview-abc.nimi-6jb.pages.dev/.well-known/nimi-apps');

      state.isPackaged = true;
      await envCommands.storefront_list_catalog({ event: FAKE_EVENT, payload: {} });
      assert.equal(state.calls[1]?.url, 'https://nimi.ai/.well-known/nimi-apps');
    } finally {
      if (prevEnv === undefined) delete process.env.NIMI_STOREFRONT_PREVIEW_ORIGIN;
      else process.env.NIMI_STOREFRONT_PREVIEW_ORIGIN = prevEnv;
    }
  });
});

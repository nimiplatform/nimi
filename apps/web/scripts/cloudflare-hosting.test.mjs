import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../public/_worker.js';

test('all portal account aliases preserve the complete OAuth query on the official account origin', async () => {
  for (const host of ['www.nimi.ai', 'web.nimi.ai', 'nimi.xyz', 'www.nimi.xyz']) {
    for (const path of ['/login', '/register', '/account', '/account/runtime', '/account/connect', '/account/recovery']) {
      const suffix = '?oauth_next=https%3A%2F%2Frealm.nimi.ai%2Fapi%2Fauth%2Foauth%2Fauthorize%3Fstate%3Dtest&lang=zh';
      const response = await worker.fetch(new Request(`https://${host}${path}${suffix}`), {});
      assert.equal(response.status, 308);
      assert.equal(response.headers.get('location'), `https://nimi.ai${path}${suffix}`);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  }
});

test('public pages converge on the portal without redirecting near-matching account names', async () => {
  for (const host of ['www.nimi.ai', 'web.nimi.ai']) {
    for (const path of ['/', '/apps/zhiyu', '/privacy', '/accounting']) {
      const response = await worker.fetch(new Request(`https://${host}${path}`), {});
      assert.equal(response.headers.get('location'), `https://nimi.ai${path}`);
    }
  }
});

test('the canonical host serves account deep links with security headers and no credential proxy', async () => {
  let fetched = 0;
  const env = { ASSETS: { fetch: async (request) => {
    fetched += 1;
    assert.equal(new URL(request.url).pathname, '/account/runtime');
    return new Response('<html>static test asset</html>', { headers: { 'Content-Type': 'text/html' } });
  } } };
  const response = await worker.fetch(new Request('https://nimi.ai/account/runtime'), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(fetched, 1);
  const api = await worker.fetch(new Request('https://nimi.ai/api/auth/login'), env);
  assert.equal(api.status, 404);
  const post = await worker.fetch(new Request('https://nimi.ai/login', { method: 'POST' }), env);
  assert.equal(post.status, 405);
  assert.equal(fetched, 1);
});

test('only the canonical Runtime connection form retains its Origin without exposing URL details', async () => {
  const env = { ASSETS: { fetch: async () => new Response('<html>account document</html>', {
    headers: { 'Content-Type': 'text/html', 'Referrer-Policy': 'no-referrer' },
  }) } };
  for (const pathname of ['/account/connect', '/account/connect/']) {
    const response = await worker.fetch(new Request(`https://nimi.ai${pathname}?state=private-query`), env);
    assert.equal(response.headers.get('referrer-policy'), 'strict-origin');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  for (const pathname of ['/account/runtime?code=private-code&state=private-state', '/login', '/account/connectivity']) {
    const response = await worker.fetch(new Request(`https://nimi.ai${pathname}`), env);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  }
  const preview = await worker.fetch(new Request('https://candidate.nimi-6jb.pages.dev/account/connect'), env);
  assert.equal(preview.headers.get('referrer-policy'), 'no-referrer');
  assert.match(preview.headers.get('content-security-policy'), /connect-src 'self'; form-action 'self'/u);
});

test('preview pages do not redirect into production or gain production connect permission', async () => {
  const response = await worker.fetch(new Request('https://candidate.nimi-6jb.pages.dev/login'), {
    ASSETS: { fetch: async () => new Response('preview') },
  });
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self'; form-action 'self'/u);
});

test('the retired BlueYard page returns Gone before the static asset fallback', async () => {
  for (const path of ['/blueyard', '/blueyard.html', '/blueyard/']) {
    const url = `https://nimi.ai${path}?lang=en`;
    const response = await worker.fetch(new Request(url), {});
    assert.equal(response.status, 410);
    const head = await worker.fetch(new Request(url, { method: 'HEAD' }), {});
    assert.equal(head.status, 410);
    assert.equal(head.body, null);
  }
});

function assertProductionSecurityHeaders(response, context) {
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff', `${context}: nosniff`);
  assert.equal(response.headers.get('x-frame-options'), 'DENY', `${context}: frame-options`);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer', `${context}: referrer-policy`);
  assert.equal(
    response.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=()',
    `${context}: permissions-policy`,
  );
  assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000', `${context}: hsts`);
  assert.match(
    response.headers.get('content-security-policy') ?? '',
    /base-uri 'self'; object-src 'none'; frame-ancestors 'none'/u,
    `${context}: csp`,
  );
}

test('dynamic sitemap applies full security headers on GET, HEAD, and static fallback while filtering invalid or blocked slugs', async () => {
  const staticSitemap =
    '<?xml version="1.0" encoding="UTF-8"?><urlset><url><loc>https://nimi.ai/</loc></url><url><loc>https://nimi.ai/apps/stale-app</loc></url></urlset>';
  const env = {
    ASSETS: {
      fetch: async () =>
        new Response(staticSitemap, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } }),
    },
    APP_HOST: {
      fetch: async (request) => {
        const u = new URL(request.url);
        if (u.search === '') {
          return Response.json({
            schema_version: 2,
            products: [
              { slug: 'odd-bureau', blocked: false },
              { slug: 'blocked-app', blocked: true },
              { slug: 'home', blocked: false },
              { slug: 'Bad_Slug', blocked: false },
            ],
            next: 'cursor-2',
          });
        }
        assert.equal(u.search, '?after=cursor-2');
        return Response.json({
          schema_version: 2,
          products: [{ slug: 'zhiyu', blocked: false }],
          next: null,
        });
      },
    },
  };

  const getRes = await worker.fetch(new Request('https://nimi.ai/sitemap.xml'), env);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('content-type'), 'application/xml; charset=utf-8');
  assert.equal(getRes.headers.get('cache-control'), 'public, max-age=60, must-revalidate');
  const sitemapEtag = getRes.headers.get('etag');
  assert.ok(sitemapEtag);
  assertProductionSecurityHeaders(getRes, 'dynamic sitemap GET');
  const xml = await getRes.text();
  assert.ok(xml.includes('<loc>https://nimi.ai/</loc>'));
  assert.ok(xml.includes('<loc>https://nimi.ai/apps/odd-bureau</loc>'));
  assert.ok(xml.includes('<loc>https://nimi.ai/apps/zhiyu</loc>'));
  assert.ok(!xml.includes('stale-app'));
  assert.ok(!xml.includes('blocked-app'));
  assert.ok(!xml.includes('/apps/home</loc>'));
  assert.ok(!xml.includes('Bad_Slug'));

  const revalidatedSitemap = await worker.fetch(
    new Request('https://nimi.ai/sitemap.xml', { headers: { 'If-None-Match': sitemapEtag } }),
    env,
  );
  assert.equal(revalidatedSitemap.status, 304);
  assert.equal(revalidatedSitemap.body, null);
  assert.equal(revalidatedSitemap.headers.get('etag'), sitemapEtag);
  assertProductionSecurityHeaders(revalidatedSitemap, 'dynamic sitemap 304');

  const headRes = await worker.fetch(new Request('https://nimi.ai/sitemap.xml', { method: 'HEAD' }), env);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.body, null);
  assert.equal(headRes.headers.get('etag'), sitemapEtag);
  assertProductionSecurityHeaders(headRes, 'dynamic sitemap HEAD');

  const fallbackEnv = {
    ASSETS: env.ASSETS,
    APP_HOST: { fetch: async () => new Response('upstream error', { status: 503 }) },
  };
  const fallbackRes = await worker.fetch(new Request('https://nimi.ai/sitemap.xml'), fallbackEnv);
  assert.equal(fallbackRes.status, 200);
  assertProductionSecurityHeaders(fallbackRes, 'sitemap fallback on upstream 503');
  assert.ok((await fallbackRes.text()).includes('stale-app'));
});

test('edge /apps/:slug metadata rewrite honors default_locale fallback, ?lang=zh, and strict media.nimi.ai URL validation', async () => {
  const validHash = 'a'.repeat(64);
  const validZhCover = `https://media.nimi.ai/nimi.odd-bureau/${validHash}.w960.webp`;
  const validEnCover = `https://media.nimi.ai/nimi.odd-bureau/${'b'.repeat(64)}.webp`;
  const invalidHyphenCover = `https://media.nimi.ai/-bad.app/${validHash}.webp`;

  class MockHTMLRewriter {
    constructor() {
      this.handlers = [];
    }
    on(selector, handler) {
      this.handlers.push({ selector, handler });
      return this;
    }
    transform(response) {
      const handlers = this.handlers;
      const stream = new ReadableStream({
        async start(controller) {
          let next = await response.text();
          for (const { selector, handler } of handlers) {
            if (selector === 'title') {
              handler.element({
                setInnerContent(content) {
                  next = next.replace(/<title>[^<]*<\/title>/u, `<title>${content}</title>`);
                },
              });
              continue;
            }
            const metaMatch = /^meta\[(property|name)="([^"]+)"\]$/u.exec(selector);
            if (metaMatch) {
              const [, attr, key] = metaMatch;
              handler.element({
                setAttribute(name, value) {
                  assert.equal(name, 'content');
                  const pattern = new RegExp(`(<meta ${attr}="${key}" content=")[^"]*(")`, 'u');
                  next = next.replace(pattern, `$1${value}$2`);
                },
              });
              continue;
            }
            if (selector === 'link[rel="canonical"]') {
              handler.element({
                setAttribute(name, value) {
                  assert.equal(name, 'href');
                  next = next.replace(
                    /(<link rel="canonical" href=")[^"]*(")/u,
                    `$1${value}$2`,
                  );
                },
              });
            }
          }
          controller.enqueue(new TextEncoder().encode(next));
          controller.close();
        },
      });
      return new Response(stream, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
  }

  const templateHtml = [
    '<!doctype html><html><head>',
    '<title>Explore Apps | Nimi</title>',
    '<meta name="description" content="Default catalog description" />',
    '<meta property="og:title" content="Explore Apps | Nimi" />',
    '<meta property="og:description" content="Default catalog description" />',
    '<meta property="og:url" content="https://nimi.ai/apps" />',
    '<meta property="og:image" content="https://nimi.ai/og-image.png" />',
    '<meta name="twitter:title" content="Explore Apps | Nimi" />',
    '<meta name="twitter:description" content="Default catalog description" />',
    '<meta name="twitter:image" content="https://nimi.ai/og-image.png" />',
    '<link rel="canonical" href="https://nimi.ai/apps" />',
    '</head><body></body></html>',
  ].join('');

  const previousRewriter = globalThis.HTMLRewriter;
  globalThis.HTMLRewriter = MockHTMLRewriter;
  try {
    const makeEnv = (payload) => ({
      ASSETS: {
        fetch: async () =>
          new Response(templateHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      },
      APP_HOST: {
        fetch: async () => Response.json(payload),
      },
    });

    // 1. Single-locale zh app requested in default English falls back via default_locale
    const zhOnlyRes = await worker.fetch(
      new Request('https://nimi.ai/apps/odd-bureau'),
      makeEnv({
        schema_version: 2,
        slug: 'odd-bureau',
        blocked: false,
        display_name: 'Odd Bureau',
        default_locale: 'zh',
        names: { zh: '异调局' },
        summaries: { zh: '超自然案件推演游戏' },
        media: { capsule_wide: { default: { url: validZhCover } } },
      }),
    );
    assertProductionSecurityHeaders(zhOnlyRes, 'detail metadata rewrite');
    const zhOnlyHtml = await zhOnlyRes.text();
    assert.ok(zhOnlyHtml.includes('<title>异调局 | Nimi</title>'));
    assert.ok(zhOnlyHtml.includes('<meta property="og:description" content="超自然案件推演游戏"'));
    assert.ok(zhOnlyHtml.includes(`<meta property="og:image" content="${validZhCover}"`));
    assert.ok(zhOnlyHtml.includes('<link rel="canonical" href="https://nimi.ai/apps/odd-bureau"'));

    // 2. Bilingual app with ?lang=zh-CN picks zh localized name, summary, and localized image
    const zhLangRes = await worker.fetch(
      new Request('https://nimi.ai/apps/odd-bureau?lang=zh-CN'),
      makeEnv({
        schema_version: 2,
        slug: 'odd-bureau',
        blocked: false,
        display_name: 'Odd Bureau',
        default_locale: 'en',
        names: { en: 'Odd Bureau', zh: '异调局' },
        summaries: { en: 'Paranormal case sim', zh: '超自然案件推演' },
        media: {
          capsule_wide: {
            default: { url: validEnCover },
            locales: { zh: { url: validZhCover } },
          },
        },
      }),
    );
    const zhLangHtml = await zhLangRes.text();
    assert.ok(zhLangHtml.includes('<title>异调局 | Nimi</title>'));
    assert.ok(zhLangHtml.includes('<meta name="description" content="超自然案件推演"'));
    assert.ok(zhLangHtml.includes(`<meta name="twitter:image" content="${validZhCover}"`));

    // 3. Invalid media URL & empty summary never clobber defaults
    const invalidMediaRes = await worker.fetch(
      new Request('https://nimi.ai/apps/odd-bureau'),
      makeEnv({
        schema_version: 2,
        slug: 'odd-bureau',
        blocked: false,
        display_name: 'Odd Bureau',
        default_locale: 'en',
        names: { en: 'Odd Bureau' },
        summaries: {},
        media: { capsule_wide: { default: { url: invalidHyphenCover } } },
      }),
    );
    const invalidMediaHtml = await invalidMediaRes.text();
    assert.ok(invalidMediaHtml.includes('<title>Odd Bureau | Nimi</title>'));
    assert.ok(invalidMediaHtml.includes('<meta name="description" content="Default catalog description"'));
    assert.ok(invalidMediaHtml.includes('<meta property="og:image" content="https://nimi.ai/og-image.png"'));
    assert.ok(!invalidMediaHtml.includes(invalidHyphenCover));

    // 4. Reserved slug and blocked product skip metadata rewrite
    let catalogCalled = 0;
    const reservedRes = await worker.fetch(new Request('https://nimi.ai/apps/home'), {
      ASSETS: { fetch: async () => new Response(templateHtml, { headers: { 'Content-Type': 'text/html' } }) },
      APP_HOST: {
        fetch: async () => {
          catalogCalled += 1;
          return Response.json({});
        },
      },
    });
    assert.equal(catalogCalled, 0);
    assert.ok((await reservedRes.text()).includes('<title>Explore Apps | Nimi</title>'));
  } finally {
    if (previousRewriter === undefined) {
      delete globalThis.HTMLRewriter;
    } else {
      globalThis.HTMLRewriter = previousRewriter;
    }
  }
});

test('portal worker forwards If-None-Match and passes 304 through for all /.well-known/nimi-apps* paths', async () => {
  const seen = [];
  const env = {
    APP_HOST: {
      fetch: async (request) => {
        const u = new URL(request.url);
        seen.push({ pathname: u.pathname, ifNoneMatch: request.headers.get('If-None-Match') });
        if (request.headers.get('If-None-Match') === '"etag-match"') {
          return new Response(null, {
            status: 304,
            headers: { ETag: '"etag-match"', 'Cache-Control': 'public, max-age=60, must-revalidate' },
          });
        }
        return Response.json({ ok: true }, { headers: { ETag: '"etag-match"' } });
      },
    },
  };

  for (const pathname of [
    '/.well-known/nimi-apps',
    '/.well-known/nimi-apps/home',
    '/.well-known/nimi-apps/shijing',
    '/.well-known/nimi-apps/media/nimi.shijing/abc.webp',
  ]) {
    const res = await worker.fetch(
      new Request(`https://nimi.ai${pathname}`, { headers: { 'If-None-Match': '"etag-match"' } }),
      env,
    );
    assert.equal(res.status, 304, pathname);
    assert.equal(res.body, null, pathname);
  }
  assert.deepEqual(seen, [
    { pathname: '/.well-known/nimi-apps', ifNoneMatch: '"etag-match"' },
    { pathname: '/.well-known/nimi-apps/home', ifNoneMatch: '"etag-match"' },
    { pathname: '/.well-known/nimi-apps/shijing', ifNoneMatch: '"etag-match"' },
    { pathname: '/.well-known/nimi-apps/media/nimi.shijing/abc.webp', ifNoneMatch: '"etag-match"' },
  ]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { createPortalWorker } from '../public/_worker.js';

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
  for (const pathname of ['/account/runtime?intent=private-intent', '/login', '/account/connectivity']) {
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

test('composed portal mode isolates Account Web, Creative Public Web, /window.html frames, Range/Cookie rules, and live APP_HOST guards', async () => {
  const composedWorker = createPortalWorker({
    mode: 'composed',
    routes: [
      '/zh/',
      '/en/',
      '/zh/home/',
      '/en/home/',
      '/zh/apps/',
      '/en/apps/',
      '/zh/apps/open-notebook/',
      '/en/apps/open-notebook/',
      '/zh/apps/blocked-demo/',
      '/en/apps/blocked-demo/',
      '/zh/examples/zhiyu/',
      '/en/examples/zhiyu/',
      '/zh/philosophy/',
      '/en/philosophy/',
      '/zh/vision/',
      '/en/vision/',
      '/zh/download/',
      '/en/download/',
    ],
    withdrawn: ['/zh/apps/withdrawn-demo/', '/en/apps/withdrawn-demo/'],
    provenance: { creativeVersion: 'w1-test' },
  });

  const assetRequests = [];
  const files = new Map([
    ['/account.html', { body: '<!doctype html><script type="module" src="/account-assets/account-abc12345.js"></script>', type: 'text/html; charset=utf-8' }],
    ['/account-assets/account-abc12345.js', { body: 'console.log("account");', type: 'text/javascript; charset=utf-8' }],
    ['/zh/index.html', { body: '<!doctype html><html lang="zh"><title>Nimi 中文</title></html>', type: 'text/html; charset=utf-8' }],
    ['/en/index.html', { body: '<!doctype html><html lang="en"><title>Nimi English</title></html>', type: 'text/html; charset=utf-8' }],
    ['/en/apps/open-notebook/index.html', { body: '<!doctype html><html><head><title>Open Notebook | Nimi</title></head><body>notebook</body></html>', type: 'text/html; charset=utf-8' }],
    ['/zh/examples/zhiyu/index.html', { body: '<!doctype html><html><body>zhiyu example</body></html>', type: 'text/html; charset=utf-8' }],
    ['/window.html', { body: '<!doctype html><html><body>demo island</body></html>', type: 'text/html; charset=utf-8' }],
    ['/experience-assets/chunk-abcdef12.js', { body: 'export default 1;', type: 'text/javascript; charset=utf-8' }],
    ['/texts/zh/philosophy.md', { body: '# Nimi 哲学\n', type: 'application/octet-stream' }],
    ['/demo/voice.mp3', { body: 'ID3-sample-audio-bytes', type: 'audio/mpeg' }],
    ['/404.html', { body: '<!doctype html><html><body>Custom 404</body></html>', type: 'text/html; charset=utf-8' }],
    [
      '/sitemap.xml',
      {
        body: '<?xml version="1.0" encoding="UTF-8"?><urlset><url><loc>https://nimi.ai/zh/</loc></url><url><loc>https://nimi.ai/zh/apps/open-notebook/</loc></url><url><loc>https://nimi.ai/zh/apps/blocked-demo/</loc></url></urlset>',
        type: 'application/xml; charset=utf-8',
      },
    ],
  ]);

  const env = {
    ASSETS: {
      fetch: async (req) => {
        const u = new URL(req.url);
        assetRequests.push({
          pathname: u.pathname,
          cookie: req.headers.get('Cookie'),
          range: req.headers.get('Range'),
        });
        const entry = files.get(u.pathname);
        if (!entry) return new Response('Not found', { status: 404 });
        if (req.headers.get('Range') === 'bytes=0-3') {
          return new Response(entry.body.slice(0, 4), {
            status: 206,
            headers: {
              'Content-Type': entry.type,
              'Content-Range': `bytes 0-3/${entry.body.length}`,
            },
          });
        }
        return new Response(entry.body, { status: 200, headers: { 'Content-Type': entry.type } });
      },
    },
    APP_HOST: {
      fetch: async (req) => {
        const u = new URL(req.url);
        if (u.pathname === '/.well-known/nimi-apps/blocked-demo') {
          return Response.json({ schema_version: 2, slug: 'blocked-demo', blocked: true });
        }
        if (u.pathname === '/.well-known/nimi-apps/open-notebook') {
          return Response.json({
            schema_version: 2,
            slug: 'open-notebook',
            blocked: false,
            display_name: 'Open Notebook',
            default_locale: 'en',
            names: { en: 'Open Notebook', zh: 'Open Notebook 笔记本' },
            summaries: { en: 'Research notebook', zh: '研究笔记本' },
          });
        }
        if (u.pathname === '/.well-known/nimi-apps') {
          return Response.json({
            schema_version: 2,
            products: [
              { slug: 'open-notebook', blocked: false },
              { slug: 'blocked-demo', blocked: true },
              { slug: 'newly-listed', blocked: false },
              { slug: 'withdrawn-demo', blocked: false },
            ],
            next: null,
          });
        }
        return new Response('Not found', { status: 404 });
      },
    },
  };

  // 1. Account & auth deep links serve /account.html with no-store and strict-origin on /account/connect
  for (const accountUrl of [
    'https://nimi.ai/login?oauth_next=https%3A%2F%2Frealm.nimi.ai',
    'https://nimi.ai/register',
    'https://nimi.ai/account/runtime?intent=bind-pc',
    'https://nimi.ai/account/oauth/callback?code=123',
    'https://nimi.ai/account/connect?state=desktop',
  ]) {
    const res = await composedWorker.fetch(new Request(accountUrl, { headers: { Cookie: 'sid=secret' } }), env);
    assert.equal(res.status, 200, accountUrl);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('permissions-policy'), /microphone=\(self\)/u, accountUrl);
    const expectedRef = new URL(accountUrl).pathname === '/account/connect' ? 'strict-origin' : 'no-referrer';
    assert.equal(res.headers.get('referrer-policy'), expectedRef);
    assert.match(await res.text(), /\/account-assets\/account-abc12345\.js/u);
  }
  const accountHtmlRedirect = await composedWorker.fetch(new Request('https://nimi.ai/account.html?tab=apps'), env);
  assert.equal(accountHtmlRedirect.status, 308);
  assert.equal(accountHtmlRedirect.headers.get('location'), 'https://nimi.ai/account?tab=apps');

  // 2. Language negotiation & legacy URL redirects
  const rootEn = await composedWorker.fetch(
    new Request('https://nimi.ai/', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } }),
    env,
  );
  assert.equal(rootEn.status, 302);
  assert.equal(rootEn.headers.get('location'), 'https://nimi.ai/en/');
  assert.equal(rootEn.headers.get('cache-control'), 'private, no-store');

  const appWithParams = await composedWorker.fetch(
    new Request('https://nimi.ai/apps/open-notebook?lang=en&from=open-notebook'),
    env,
  );
  assert.equal(appWithParams.status, 302);
  assert.equal(appWithParams.headers.get('location'), 'https://nimi.ai/en/apps/open-notebook/?from=open-notebook');

  const legacyExample = await composedWorker.fetch(new Request('https://nimi.ai/apps/zhiyu'), env);
  assert.equal(legacyExample.status, 302);
  assert.equal(legacyExample.headers.get('location'), 'https://nimi.ai/zh/apps/zhiyu/');

  // 3. /window.html SAMEORIGIN exception vs normal public page DENY
  const winRes = await composedWorker.fetch(new Request('https://nimi.ai/window.html'), env);
  assert.equal(winRes.status, 200);
  assert.equal(winRes.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(winRes.headers.get('x-robots-tag'), 'noindex');
  assert.match(winRes.headers.get('content-security-policy') || '', /frame-ancestors 'self'/u);

  const zhHome = await composedWorker.fetch(new Request('https://nimi.ai/zh/'), env);
  assert.equal(zhHome.status, 200);
  assert.equal(zhHome.headers.get('x-frame-options'), 'DENY');
  assert.match(zhHome.headers.get('content-security-policy') || '', /frame-src 'self'; frame-ancestors 'none'/u);

  // 4. Cookie stripping, Range forwarding, immutable cache, and .md Content-Type
  assetRequests.length = 0;
  const rangeRes = await composedWorker.fetch(
    new Request('https://nimi.ai/demo/voice.mp3', {
      headers: { Cookie: 'sid=must-not-leak', Range: 'bytes=0-3' },
    }),
    env,
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(await rangeRes.text(), 'ID3-');
  assert.equal(assetRequests[0].cookie, null);
  assert.equal(assetRequests[0].range, 'bytes=0-3');

  const mdRes = await composedWorker.fetch(new Request('https://nimi.ai/texts/zh/philosophy.md'), env);
  assert.equal(mdRes.status, 200);
  assert.equal(mdRes.headers.get('content-type'), 'text/markdown; charset=utf-8');

  const expChunk = await composedWorker.fetch(new Request('https://nimi.ai/experience-assets/chunk-abcdef12.js'), env);
  assert.equal(expChunk.headers.get('cache-control'), 'public, max-age=31536000, immutable');

  // 5. Withdrawn & live blocked App 410 guards + dynamic localized sitemap
  const withdrawnRes = await composedWorker.fetch(new Request('https://nimi.ai/zh/apps/withdrawn-demo/'), env);
  assert.equal(withdrawnRes.status, 410);
  const liveBlockedRes = await composedWorker.fetch(new Request('https://nimi.ai/zh/apps/blocked-demo/'), env);
  assert.equal(liveBlockedRes.status, 410);

  const sitemapRes = await composedWorker.fetch(new Request('https://nimi.ai/sitemap.xml'), env);
  const sitemapXml = await sitemapRes.text();
  assert.ok(sitemapXml.includes('https://nimi.ai/zh/apps/open-notebook/'));
  assert.ok(sitemapXml.includes('https://nimi.ai/en/apps/open-notebook/'));
  assert.ok(!sitemapXml.includes('blocked-demo'));

  assert.ok(sitemapXml.includes('https://nimi.ai/en/apps/newly-listed/'));
  assert.ok(sitemapXml.includes('https://nimi.ai/zh/apps/newly-listed/'));
  assert.ok(!sitemapXml.includes('withdrawn-demo'));

  // 6. A failed live check cannot expose a stale static action.
  const degradedEnv = {
    ASSETS: env.ASSETS,
    APP_HOST: { fetch: async () => new Response('Unavailable', { status: 503 }) },
  };
  const degradedDetail = await composedWorker.fetch(new Request('https://nimi.ai/en/apps/open-notebook/'), degradedEnv);
  assert.equal(degradedDetail.status, 503);
  assert.equal(degradedDetail.headers.get('cache-control'), 'no-store');
  assert.equal(degradedDetail.headers.get('retry-after'), '30');
  assert.doesNotMatch(await degradedDetail.text(), /Open Notebook/u);
  const absent = await composedWorker.fetch(new Request('https://nimi.ai/en/apps/unlisted/'), env);
  assert.equal(absent.status, 404);
  assert.equal((await composedWorker.fetch(new Request('https://nimi.ai/sitemap.xml'), degradedEnv)).status, 503);

  // 7. Unknown public document path serves /404.html with HTTP 404 (never SPA 200 fallback)
  const unknownPage = await composedWorker.fetch(new Request('https://nimi.ai/unknown-public-route'), env);
  assert.equal(unknownPage.status, 404);
  assert.equal(unknownPage.headers.get('cache-control'), 'no-store');
  assert.match(await unknownPage.text(), /Custom 404/u);

  const unknownJs = await composedWorker.fetch(new Request('https://nimi.ai/missing-script.js'), env);
  assert.equal(unknownJs.status, 404);
  assert.equal(await unknownJs.text(), 'Not found');
});

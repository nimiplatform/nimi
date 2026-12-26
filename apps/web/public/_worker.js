const PORTAL_ORIGIN = 'https://nimi.ai';
const PORTAL_CONFIG = null; // __NIMI_PORTAL_CONFIG_SLOT__

const storeSlug = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const storeReserved = new Set([
  'home',
  'media',
  'taxonomy',
  'publishers',
  'search',
  'genres',
  'new',
  'featured',
  'api',
]);
const storeMediaUrl =
  /^https:\/\/media\.nimi\.ai\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\/[0-9a-f]{64}(?:\.(?:png|webp)|\.w(?:480|960)\.webp)$/u;

function pickStoreText(values, locale, defaultLocale) {
  if (!values || typeof values !== 'object') return '';
  const exact = String(locale || 'en').replace(/_/gu, '-');
  const base = exact.split('-')[0];
  const entries = Object.entries(values);
  for (const candidate of [exact, base, defaultLocale || 'en', 'en']) {
    const match = entries.find(
      ([key, value]) =>
        key.toLowerCase() === candidate.toLowerCase() && typeof value === 'string' && value.length > 0,
    );
    if (match) return match[1];
  }
  return '';
}

function pickStoreImage(slot, locale) {
  if (!slot || typeof slot !== 'object') return null;
  const exact = String(locale || 'en').replace(/_/gu, '-');
  const base = exact.split('-')[0];
  if (slot.locales && typeof slot.locales === 'object') {
    const entries = Object.entries(slot.locales);
    for (const candidate of [exact, base]) {
      const match = entries.find(([key]) => key.toLowerCase() === candidate.toLowerCase());
      if (match?.[1]) return match[1];
    }
  }
  return slot.default ?? null;
}

function applySecurityHeaders(response, url, productionHost, accountPath, options = {}) {
  const sameOriginFrame = !accountPath && options.sameOriginFrame === true;
  const allowSameOriginChildFrames = !accountPath && options.allowSameOriginChildFrames === true;
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', sameOriginFrame ? 'SAMEORIGIN' : 'DENY');
  // The native authorization form must send its real Origin to Realm. With
  // no-referrer, browsers send Origin: null for navigation-mode POSTs.
  // Keep callback documents private and never include a path or query here.
  const runtimeConnectDocument =
    url.origin === PORTAL_ORIGIN &&
    (url.pathname === '/account/connect' || url.pathname === '/account/connect/');
  response.headers.set('Referrer-Policy', runtimeConnectDocument ? 'strict-origin' : 'no-referrer');
  response.headers.set(
    'Permissions-Policy',
    options.includePaymentPolicy
      ? 'camera=(), microphone=(), geolocation=(), payment=()'
      : 'camera=(), microphone=(), geolocation=()',
  );
  response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  const cspParts = [
    "base-uri 'self'",
    "object-src 'none'",
    ...(allowSameOriginChildFrames || sameOriginFrame ? ["frame-src 'self'"] : []),
    `frame-ancestors ${sameOriginFrame ? "'self'" : "'none'"}`,
  ];
  response.headers.set('Content-Security-Policy', cspParts.join('; '));
  if (sameOriginFrame) response.headers.set('X-Robots-Tag', 'noindex');
  if (accountPath) response.headers.set('Cache-Control', 'no-store');
  if (!productionHost) {
    response.headers.set('X-Robots-Tag', 'noindex');
    // Preview HTML can be inspected, but cannot call production Realm or initiate forms there.
    response.headers.append('Content-Security-Policy', "connect-src 'self'; form-action 'self'");
  }
  return response;
}

async function edgeCatalog(env, suffix, signal) {
  const source = env.APP_HOST ?? globalThis;
  const origin = env.APP_HOST ? 'https://catalog.internal' : env.PREVIEW_CATALOG_ORIGIN;
  if (!origin) throw new Error('Catalog service unavailable');
  const response = await source.fetch(
    new Request(new URL('/.well-known/nimi-apps' + suffix, origin), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal,
    }),
  );
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) return null;
    if (response.status === 410) return { slug: suffix.slice(1), blocked: true };
    throw new Error('Catalog unavailable');
  }
  const body = await response.json();
  if (body?.schema_version !== 2) throw new Error('Invalid storefront response');
  return body;
}

async function desktopDeclarations(env, product, signal) {
  // A single detail includes only the selected desktop version. Other targets
  // can run a different release, even under the same storefront revision.
  const versions = new Set(Object.values(product.pc_target_releases ?? {}).map(item => item.version));
  const declarations = new Map();
  for (const version of versions) {
    const detail = product.technical?.version === version ? product :
      await edgeCatalog(env, '/' + product.slug + '?version=' + encodeURIComponent(version), signal);
    if (detail?.blocked) return null;
    if (detail?.slug !== product.slug || detail.app_id !== product.app_id ||
        detail.revision !== product.revision || detail.detail_status !== 'published' ||
        detail.technical?.version !== version) throw new Error('Desktop release not ready');
    declarations.set(version, detail.technical.safety_profile);
  }
  return declarations;
}

function rewriteStoreHtml(response, p, slug, locale, canonicalPath, declarations) {
  const title = (pickStoreText(p.names, locale, p.default_locale) || p.display_name) + ' | Nimi';
  const description = pickStoreText(p.summaries, locale, p.default_locale);
  const cover =
    pickStoreImage(p.media?.capsule_wide, locale) ??
    pickStoreImage(p.media?.hero_banner, locale);
  const canonicalHref = PORTAL_ORIGIN + canonicalPath;
  const attribute = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const builder = new HTMLRewriter().on('title', {
    element(el) {
      el.setInnerContent(title);
    },
  });
  const values = {
    'meta[property="og:title"]': title,
    'meta[name="twitter:title"]': title,
    'meta[property="og:url"]': canonicalHref,
  };
  if (description) {
    values['meta[property="og:description"]'] = description;
    values['meta[name="description"]'] = description;
    values['meta[name="twitter:description"]'] = description;
  }
  if (typeof cover?.url === 'string' && storeMediaUrl.test(cover.url)) {
    values['meta[property="og:image"]'] = cover.url;
    values['meta[name="twitter:image"]'] = cover.url;
  }
  for (const [selector, content] of Object.entries(values)) {
    builder.on(selector, {
      element(el) {
        el.setAttribute('content', attribute(content));
      },
    });
  }
  builder.on('link[rel="canonical"]', {
    element(el) {
      el.setAttribute('href', canonicalHref);
    },
  });
  if (!declarations) return builder.transform(response);
  builder.on('link[rel="alternate"]', {
    element(el) {
      el.setAttribute('href', PORTAL_ORIGIN + (el.getAttribute('hreflang') === 'en' ? '/en/' : '/zh/') + 'apps/' + slug + '/');
    },
  });
  builder.on('[data-language]', { element(el) {
    el.setAttribute('href', (locale === 'zh' ? '/en/' : '/zh/') + 'apps/' + slug + '/');
  } });
  builder.on('body', { element(el) { el.setAttribute('data-page', 'apps/' + slug); } });
  const localized = (values) => pickStoreText(values, locale, p.default_locale);
  const local = p.storefront?.locales?.[locale] ?? p.storefront?.locales?.[p.default_locale];
  const name = localized(p.names) || p.display_name;
  const technical = p.technical;
  const zh = locale === 'zh';
  const platforms = { 'windows-x86_64': 'Windows x64', 'macos-aarch64': 'macOS arm64', 'desktop-universal': 'Windows · macOS' };
  const versions = [], disclosure = [], profiles = [];
  let adult = false;
  function edition(label, version, profile) {
    const sensitive = profile?.intended_audience === 'adult' &&
      profile.content_descriptors.some(key => key === 'sexual-content' || key === 'violence');
    adult ||= sensitive;
    const title = label + ' v' + version + (sensitive ? ' (18+)' : '');
    versions.push(title);
    disclosure.push(title + ' · ' + (profile ? (zh ? '发行方已声明' : 'Declared by the publisher')
      : (zh ? '发行方未提供声明' : 'No publisher declaration')));
    if (profile) profiles.push(title + '\n' + JSON.stringify(profile, null, 2));
  }
  for (const [version, profile] of declarations) {
    const targets = Object.entries(p.pc_target_releases).filter(([, item]) => item.version === version)
      .map(([id]) => platforms[id] || id);
    edition((zh ? '桌面版' : 'Desktop') + ' (' + targets.join(' · ') + ')', version, profile);
  }
  const installers = p.bundled_target?.installers ?? [];
  for (const item of installers) {
    const os = item.target === 'macos-arm64' ? 'macOS arm64' : 'Windows x64';
    versions.push(os + ' · Nimi Home v' + item.version + (zh ? ' 内置' : ' (included)'));
  }
  const webUrl = 'https://' + slug + '.nimi.xyz/';
  const web = p.web?.url === webUrl && p.web.client_id && p.web.version;
  if (web) edition(zh ? '网页版' : 'Web', p.web.version, p.web.safety_profile);
  else builder.on('[data-store="web-note"]', { element(el) { el.remove(); } });
  const introduction = local?.introduction_markdown?.replace(/^#+\s+/gmu, '');
  const text = {
    name, summary: description, tagline: localized(p.taglines),
    publisher: localized(p.publisher?.display_name) || p.publisher_id,
    introduction,
    author: technical?.author,
    upstream: p.upstream?.name,
    guide: technical?.readme_markdown, notes: technical?.release_notes_markdown,
    versions: versions.join(' · '), license: p.license, identifier: p.app_id,
    age: adult && '18+', declaration: disclosure.join('\n'), profiles: profiles.join('\n\n'),
    bundle: installers.length && (zh ? '最低要求为 Nimi Home v' : 'Requires Nimi Home v') +
      p.bundled_target.min_host_version + (zh ? '。' : ' or later.'),
    permissions: technical?.app_access?.join(' · '),
    capabilities: p.capabilities?.join(' · '),
  };
  for (const [slot, value] of Object.entries(text)) {
    builder.on('[data-store="' + slot + '"]', { element(el) {
      if (value) el.setInnerContent(String(value));
      else el.remove();
    } });
  }
  for (const [slot, image] of [['cover', cover], ['icon', pickStoreImage(p.media?.icon, locale)]]) {
    builder.on('img[data-store="' + slot + '"]', { element(el) {
      if (!storeMediaUrl.test(image?.url)) return el.remove();
      el.setAttribute('src', image.url);
      el.setAttribute('alt', slot === 'cover' ? attribute(name) : '');
    } });
  }
  for (const [slot, href] of [
    ['web', web && webUrl],
    ['return', web && '/account/apps/' + slug + '?lang=' + locale],
    ['desktop', declarations.size && '/' + locale + '/download/?app=' + slug],
    ['included', !declarations.size && installers.length && '/' + locale + '/download/?app=' + slug],
    ['source', /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/u.test(p.repository) && p.repository],
  ]) {
    builder.on('a[data-store="' + slot + '"]', { element(el) {
      if (!href) return el.remove();
      el.setAttribute('href', href);
      if (slot === 'return') el.setAttribute('data-home-return', slug);
    } });
  }
  const initial = JSON.stringify({
    revision: p.revision, slug, name, app_id: p.app_id, pc_target_releases: p.pc_target_releases,
    web: web ? { url: webUrl, version: web } : null,
  }).replace(/[<>&\u2028\u2029]/gu, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  builder.on('script#store-product', { element(el) { el.setInnerContent(initial, { html: true }); } });
  return builder.transform(response);
}

async function storeMetadata(response, url, slug, env, explicitLocale = null, canonicalPath = '/apps/' + slug) {
  try {
    const p = await edgeCatalog(env, '/' + slug, AbortSignal.timeout(300));
    if (!p || p.slug !== slug || p.blocked) return response;
    const rawLang = (explicitLocale || url.searchParams.get('lang') || 'en').toLowerCase();
    const locale = rawLang.startsWith('zh') ? 'zh' : 'en';
    if (typeof HTMLRewriter !== 'function') return response;
    return rewriteStoreHtml(response, p, slug, locale, canonicalPath);
  } catch {
    return response;
  }
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const stripWeak = (value) => value.trim().replace(/^W\//u, '');
  const target = stripWeak(etag);
  return ifNoneMatch
    .split(',')
    .some((candidate) => candidate.trim() === '*' || stripWeak(candidate) === target);
}

async function computeEtag(body) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return '"' + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32) + '"';
}

async function readLiveStoreSlugs(env) {
  let after = null;
  const activeSlugs = [];
  const seen = new Set();
  const deadline = AbortSignal.timeout(5000);
  let revision;
  do {
    const page = await edgeCatalog(
      env,
      after ? '?after=' + encodeURIComponent(after) : '',
      deadline,
    );
    if (!page || !Array.isArray(page.products) || (revision && page.revision !== revision)) return null;
    revision = page.revision;
    for (const p of page.products) {
      if (
        !p.blocked &&
        typeof p.slug === 'string' &&
        storeSlug.test(p.slug) &&
        !storeReserved.has(p.slug)
      ) {
        activeSlugs.push(p.slug);
      }
    }
    after = page.next;
    if (after !== null && (typeof after !== 'string' || seen.has(after) || after.length > 2048)) {
      return null;
    }
    seen.add(after);
  } while (after);
  return activeSlugs;
}

async function storeSitemap(request, url, env, productionHost, withdrawn = null, secOpts = {}) {
  const original = await env.ASSETS.fetch(new Request(request.url, { method: 'GET' }));
  const securedOriginal = () =>
    applySecurityHeaders(
      new Response(request.method === 'HEAD' ? null : original.body, original),
      url,
      productionHost,
      false,
      secOpts,
    );
  if (!original.ok) return securedOriginal();
  const unavailable = () => withdrawn ? applySecurityHeaders(
    new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '30' } }),
    url, productionHost, false, secOpts,
  ) : securedOriginal();
  try {
    const activeSlugs = await readLiveStoreSlugs(env);
    if (!activeSlugs) return unavailable();
    const rawXml = await original.text();
    let body;
    if (withdrawn) {
      const filtered = rawXml.replace(/<url>[\s\S]*?<\/url>\s*/gu, (item) =>
        /<loc>https:\/\/nimi\.ai\/(?:(?:zh|en)\/)?apps\/[^/<]+\/?<\/loc>/u.test(item) ? '' : item);
      const additions = [];
      for (const slug of activeSlugs) {
        for (const locale of ['zh', 'en']) {
          const routePath = `/${locale}/apps/${slug}/`;
          const loc = `${PORTAL_ORIGIN}${routePath}`;
          if (!withdrawn.has(routePath)) {
            additions.push(`<url><loc>${loc}</loc></url>`);
          }
        }
      }
      body = additions.length
        ? filtered.replace('</urlset>', additions.join('\n') + '\n</urlset>')
        : filtered;
    } else {
      const urls = activeSlugs.map((slug) => '<url><loc>' + PORTAL_ORIGIN + '/apps/' + slug + '</loc></url>');
      const xml = rawXml.replace(
        /<url>[\s\S]*?<\/url>/gu,
        (item) => (/<loc>https:\/\/nimi\.ai\/apps\/[^<]+<\/loc>/u.test(item) ? '' : item),
      );
      body = xml.replace('</urlset>', urls.join('\n') + '\n</urlset>');
    }
    const etag = await computeEtag(body);
    const headers = {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': withdrawn ? 'public, max-age=0, must-revalidate' : 'public, max-age=60, must-revalidate',
      ETag: etag,
    };
    const ifNoneMatch = request.headers.get('If-None-Match');
    if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
      return applySecurityHeaders(new Response(null, { status: 304, headers }), url, productionHost, false, secOpts);
    }
    return applySecurityHeaders(
      new Response(request.method === 'HEAD' ? null : body, { status: 200, headers }),
      url,
      productionHost,
      false,
      secOpts,
    );
  } catch {
    return unavailable();
  }
}

function isAccountPath(pathname) {
  return /^\/(?:login|register)(?:\/|$)/u.test(pathname)
    || pathname === '/account' || pathname.startsWith('/account/');
}

export function negotiatePreferredLanguage(acceptLanguageHeader, fallback = 'zh') {
  if (!acceptLanguageHeader || typeof acceptLanguageHeader !== 'string') return fallback;
  const candidates = acceptLanguageHeader
    .split(',')
    .map((part, index) => {
      const [tagRaw, ...params] = part.trim().split(';');
      const tag = (tagRaw || '').trim().toLowerCase();
      let q = 1;
      for (const p of params) {
        const [k, v] = p.trim().split('=');
        if (k === 'q') {
          const parsed = Number(v);
          if (Number.isFinite(parsed)) q = parsed;
        }
      }
      return { tag, q, index };
    })
    .filter((item) => item.tag && item.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of candidates) {
    if (tag === 'zh' || tag.startsWith('zh-')) return 'zh';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
  }
  return fallback;
}

// Mirrors Creative's web/tools/public-routing.mjs contract with zero external imports
// so Cloudflare Pages `--no-bundle` deploys a single self-contained _worker.js file.
export function resolveCreativePublicRoute(url, exists, preferred = 'zh') {
  const path = decodeURIComponent(url.pathname);
  if (/^\/(login|register|account|api|\.well-known)(\/|$)/u.test(path)) return { type: 'service' };
  if (/^\/(?:zh\/|en\/)?blueyard(?:\.html)?\/?$/iu.test(path)) return { type: 'gone' };
  const alias = path.match(
    /^\/(?:(zh|en)\/)?([a-z0-9_-]+(?:\/[a-z0-9_-]+)*|)(?:\.html|\/index\.html|\/)?$/iu,
  );
  if (!alias) return { type: 'asset' };
  const search = new URLSearchParams(url.search);
  const language = (value) =>
    value && /^zh(?:-|$)/iu.test(value) ? 'zh' : value && /^en(?:-|$)/iu.test(value) ? 'en' : null;
  const explicit = language(search.get('lang')) || language(search.get('locale'));
  const locale = explicit || (alias[1] ? alias[1].toLowerCase() : null) || language(preferred) || 'zh';
  let key = (path.endsWith('/index.html') ? alias[2].replace(/\/index$/iu, '') : alias[2]).toLowerCase();
  if (key === 'index') key = '';
  if (key === 'zh' || key === 'en') {
    return { type: 'redirect', location: '/' + (explicit || key) + '/' + url.search, status: 308 };
  }
  const [, slug] = key.split('/');
  const product = key === 'apps/' + slug && storeSlug.test(slug) && !storeReserved.has(slug);
  const canonical = '/' + locale + '/' + (key ? key + '/' : '');
  if (!product && !exists(canonical)) return { type: 'asset' };
  search.delete('lang');
  search.delete('locale');
  const next = canonical + (search.size ? '?' + search.toString() : '');
  if (next !== url.pathname + url.search) {
    return { type: 'redirect', location: next, status: !alias[1] || explicit ? 302 : 308 };
  }
  return { type: 'page', path: canonical };
}

function publicCacheControl(assetKey, status) {
  if (status >= 400) return 'no-store';
  if (
    /^\/account-assets\/.+/u.test(assetKey) ||
    /^\/(experience-assets|exhibits)\/.+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/iu.test(assetKey)
  ) {
    return 'public, max-age=31536000, immutable';
  }
  if (/^\/(demo|story|art|media|thumb)\//u.test(assetKey)) {
    return 'public, max-age=300, must-revalidate';
  }
  return 'public, max-age=0, must-revalidate';
}

export function createPortalWorker(embeddedConfig = null) {
  const compileState = (cfg) =>
    cfg && cfg.mode === 'composed' && Array.isArray(cfg.routes)
      ? {
          routes: new Set(cfg.routes),
          withdrawn: new Set(cfg.withdrawn || []),
          provenance: cfg.provenance || null,
        }
      : null;

  const staticState = compileState(embeddedConfig);

  return {
    // Static hosting only. Realm owns sessions; Runtime owns management and AI.
    async fetch(request, env = {}) {
      const state = staticState ?? compileState(env.__PORTAL_CONFIG);
      const composed = state !== null;
      const url = new URL(request.url);
      const productionHost = ['nimi.ai', 'www.nimi.ai', 'web.nimi.ai', 'nimi.xyz', 'www.nimi.xyz'].includes(
        url.hostname,
      );

      if (productionHost && url.origin !== PORTAL_ORIGIN) {
        return new Response(null, {
          status: 308,
          headers: {
            Location: `${PORTAL_ORIGIN}${url.pathname}${url.search}`,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          },
        });
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', {
          status: 405,
          headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
        });
      }

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(url.pathname);
      } catch {
        return new Response('Bad request', { status: 400, headers: { 'Cache-Control': 'no-store' } });
      }

      if (decodedPath === '/.well-known/nimi-apps' || decodedPath.startsWith('/.well-known/nimi-apps/')) {
        const forwardHeaders = new Headers();
        const ifNoneMatch = request.headers.get('If-None-Match');
        if (ifNoneMatch) forwardHeaders.set('If-None-Match', ifNoneMatch);
        if (env.APP_HOST) {
          if (productionHost && url.origin !== PORTAL_ORIGIN) {
            return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
          }
          const target = new URL(url.pathname + url.search, 'https://catalog.internal');
          const result = await env.APP_HOST.fetch(
            new Request(target, { method: request.method, headers: forwardHeaders, redirect: 'manual' }),
          );
          if (result.status >= 300 && result.status < 400 && result.status !== 304) {
            await result.body?.cancel();
            return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
          }
          const upstreamHeaders = new Headers(result.headers);
          upstreamHeaders.delete('content-encoding');
          upstreamHeaders.delete('content-length');
          upstreamHeaders.delete('transfer-encoding');
          return new Response(request.method === 'HEAD' || result.status === 304 ? null : result.body, {
            status: result.status,
            headers: upstreamHeaders,
          });
        }
        if (!productionHost && env.PREVIEW_CATALOG_ORIGIN) {
          const previewUpstream = new URL(url.pathname + url.search, env.PREVIEW_CATALOG_ORIGIN);
          const result = await fetch(previewUpstream, {
            method: request.method,
            headers: forwardHeaders,
            redirect: 'manual',
          });
          if (result.status >= 300 && result.status < 400 && result.status !== 304) {
            await result.body?.cancel();
            return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
          }
          const upstreamHeaders = new Headers(result.headers);
          upstreamHeaders.delete('content-encoding');
          upstreamHeaders.delete('content-length');
          upstreamHeaders.delete('transfer-encoding');
          return new Response(request.method === 'HEAD' || result.status === 304 ? null : result.body, {
            status: result.status,
            headers: upstreamHeaders,
          });
        }
        return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
      }

      if (decodedPath === '/.well-known' || decodedPath.startsWith('/.well-known/')) {
        return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }

      if (decodedPath === '/api' || decodedPath.startsWith('/api/')) {
        return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }

      if (decodedPath === '/account.html') {
        return new Response(null, {
          status: 308,
          headers: {
            Location: `${url.origin}/account${url.search}`,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          },
        });
      }

      const accountPath = isAccountPath(decodedPath);

      if (!composed) {
        // Uncomposed fixture and compatibility path. Production requires a verified route manifest.
        if (/^\/blueyard(?:\.html)?\/?$/u.test(decodedPath)) {
          return new Response(request.method === 'HEAD' ? null : 'Gone', { status: 410 });
        }
        if (productionHost && env.APP_HOST && decodedPath === '/sitemap.xml') {
          return storeSitemap(request, url, env, productionHost, null);
        }
        const asset = await env.ASSETS.fetch(request);
        const response = applySecurityHeaders(
          new Response(request.method === 'HEAD' ? null : asset.body, asset),
          url,
          productionHost,
          accountPath,
        );
        const detail = /^\/apps\/([^/]+)\/?$/u.exec(decodedPath);
        if (
          productionHost &&
          env.APP_HOST &&
          request.method === 'GET' &&
          detail &&
          storeSlug.test(detail[1]) &&
          !storeReserved.has(detail[1])
        ) {
          return storeMetadata(response, url, detail[1], env);
        }
        return response;
      }

      // Composed Production Mode: Nimi Account Web + Creative Public Web + Edge Routing
      if (accountPath) {
        const accountAssetReq = new Request(new URL('/account.html', url.origin), { method: 'GET' });
        const accountAsset = await env.ASSETS.fetch(accountAssetReq);
        if (!accountAsset || !accountAsset.ok) {
          return applySecurityHeaders(
            new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }),
            url,
            productionHost,
            true,
          );
        }
        const headers = new Headers(accountAsset.headers);
        if (!headers.has('Content-Type')) headers.set('Content-Type', 'text/html; charset=utf-8');
        return applySecurityHeaders(
          new Response(request.method === 'HEAD' ? null : accountAsset.body, {
            status: 200,
            headers,
          }),
          url,
          productionHost,
          true,
        );
      }

      const publicSecOpts = {
        allowSameOriginChildFrames: true,
        includePaymentPolicy: true,
      };

      const goneResponse = () =>
        applySecurityHeaders(
          new Response(request.method === 'HEAD' ? null : 'Gone', {
            status: 410,
            headers: { 'Cache-Control': 'no-store' },
          }),
          url,
          productionHost,
          false,
          publicSecOpts,
        );

      if (/^\/(?:zh\/|en\/)?blueyard(?:\.html)?\/?$/iu.test(decodedPath) || state.withdrawn.has(decodedPath)) {
        return goneResponse();
      }

      if (decodedPath.startsWith('/_storefront/')) return new Response(null, { status: 404 });
      const catalogEnv = productionHost ? { ASSETS: env.ASSETS, APP_HOST: env.APP_HOST } : env;
      if (decodedPath === '/sitemap.xml') {
        return storeSitemap(request, url, catalogEnv, productionHost, state.withdrawn, publicSecOpts);
      }

      const preferredLang = negotiatePreferredLanguage(request.headers.get('Accept-Language'), 'zh');
      const action = resolveCreativePublicRoute(url, (p) => state.routes.has(p), preferredLang);

      if (action.type === 'service') {
        return applySecurityHeaders(
          new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }),
          url,
          productionHost,
          false,
          publicSecOpts,
        );
      }

      if (action.type === 'gone') {
        return goneResponse();
      }

      if (action.type === 'redirect') {
        const dest = new URL(action.location, url.origin);
        if (state.withdrawn.has(dest.pathname)) {
          return goneResponse();
        }
        const redirectRes = new Response(null, {
          status: action.status,
          headers: {
            Location: dest.href,
            'Cache-Control': 'private, no-store',
            Vary: 'Accept-Language',
          },
        });
        return applySecurityHeaders(redirectRes, url, productionHost, false, publicSecOpts);
      }

      const detail = action.type === 'page' && /^\/(zh|en)\/apps\/([^/]+)\/$/u.exec(action.path);
      if (detail && storeSlug.test(detail[2]) && !storeReserved.has(detail[2])) {
        const [, locale, slug] = detail;
        const secure = (response) => applySecurityHeaders(response, url, productionHost, false, publicSecOpts);
        const failure = (status) => secure(new Response(request.method === 'HEAD' ? null :
          status === 404 ? 'Not found' : locale === 'zh' ? '暂时无法加载应用，请稍后重试。' : 'App unavailable. Please try again shortly.',
          { status, headers: { 'Cache-Control': 'no-store', ...(status === 503 ? { 'Retry-After': '30' } : {}) } }));
        try {
          const signal = AbortSignal.timeout(3000);
          const product = await edgeCatalog(catalogEnv, '/' + slug, signal);
          if (!product) return failure(404);
          if (product.slug !== slug) return failure(503);
          if (product.blocked) return goneResponse();
          if (product.detail_status === 'pending') return failure(503);
          if (!product.has_storefront || !product.storefront ||
              !['published', 'storefront_only'].includes(product.detail_status)) return failure(404);
          const declarations = await desktopDeclarations(catalogEnv, product, signal);
          if (!declarations) return goneResponse();
          const template = await env.ASSETS.fetch(new Request(new URL('/_storefront/' + locale + '.tpl', url.origin)));
          if (template.status !== 200 || typeof HTMLRewriter !== 'function') return failure(503);
          const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
          if (request.method === 'HEAD') return secure(new Response(null, { headers }));
          return secure(rewriteStoreHtml(new Response(template.body, { headers }), product, slug, locale, action.path, declarations));
        } catch {
          return failure(503);
        }
      }

      const assetKey = action.type === 'page' ? action.path + 'index.html' : url.pathname;
      const forwardHeaders = new Headers();
      for (const name of ['Range', 'If-Range', 'If-None-Match', 'If-Modified-Since']) {
        if (request.headers.has(name)) forwardHeaders.set(name, request.headers.get(name));
      }
      const assetUrl = new URL(assetKey, url.origin);
      let assetRes = await env.ASSETS.fetch(
        new Request(assetUrl, {
          method: request.method === 'HEAD' ? 'GET' : request.method,
          headers: forwardHeaders,
        }),
      );

      if (!assetRes || assetRes.status === 404) {
        const looksLikeDocumentPath =
          !/\.[a-z0-9]{1,8}$/iu.test(decodedPath) || /\.html?$/iu.test(decodedPath);
        const acceptsHtml =
          looksLikeDocumentPath ||
          (request.headers.get('Accept') || '').includes('text/html') ||
          action.type === 'page';
        if (acceptsHtml && assetKey !== '/404.html') {
          const notFoundPage = await env.ASSETS.fetch(new Request(new URL('/404.html', url.origin), { method: 'GET' }));
          if (notFoundPage && notFoundPage.ok) {
            const nfHeaders = new Headers(notFoundPage.headers);
            if (!nfHeaders.has('Content-Type')) nfHeaders.set('Content-Type', 'text/html; charset=utf-8');
            nfHeaders.set('Cache-Control', 'no-store');
            return applySecurityHeaders(
              new Response(request.method === 'HEAD' ? null : notFoundPage.body, {
                status: 404,
                headers: nfHeaders,
              }),
              url,
              productionHost,
              false,
              publicSecOpts,
            );
          }
        }
        return applySecurityHeaders(
          new Response(request.method === 'HEAD' ? null : assetRes?.body ?? 'Not found', {
            status: 404,
            headers: { 'Cache-Control': 'no-store' },
          }),
          url,
          productionHost,
          false,
          publicSecOpts,
        );
      }

      const isWindowFrame = decodedPath === '/window.html';
      const outHeaders = new Headers(assetRes.headers);
      if (assetKey.endsWith('.md')) {
        outHeaders.set('Content-Type', 'text/markdown; charset=utf-8');
      }
      outHeaders.set('Cache-Control', publicCacheControl(assetKey, assetRes.status));
      const outRes = applySecurityHeaders(
        new Response(request.method === 'HEAD' || assetRes.status === 304 ? null : assetRes.body, {
          status: assetRes.status,
          headers: outHeaders,
        }),
        url,
        productionHost,
        false,
        { ...publicSecOpts, sameOriginFrame: isWindowFrame },
      );

      return outRes;
    },
  };
}

export default createPortalWorker(PORTAL_CONFIG);

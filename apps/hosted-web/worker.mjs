import {
  handleNimiWebCoordination,
  isWebCoordinationCleanup,
  isWebCoordinationPath,
} from '../../app-tools/lib/web-coordination.mjs';
import {
  HOSTED_WEB_PREVIEW_SANDBOX_ORIGIN,
  HOSTED_WEB_PREVIEW_SANDBOX_PATH,
  buildPreviewSandboxHeaders,
  buildPreviewSandboxHtml,
} from '../../app-tools/lib/hosted-web-sandbox.mjs';
import { REALM_PROFILES } from '../../app-tools/lib/realm-environments.generated.mjs';
import {
  buildInjectedHeadHtml,
  buildRuntimeShellBootstrap,
  formatSyntheticHtmlEtag,
  isValidShellVersion,
  parseCanarySlugs,
  serializeSafeJsonForScript,
} from './shell-bootstrap.mjs';
import { publicStorefrontResponse } from './storefront-api-v2.mjs';

const json = (data, status = 200, method = 'GET') =>
  new Response(method === 'HEAD' ? null : JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
const error = (status, reason, method = 'GET') => json({ error: reason }, status, method);
const shellUnavailable = (method = 'GET', message = 'Platform shell version is unavailable; refusing to serve uninjected HTML.') =>
  new Response(
    method === 'HEAD'
      ? null
      : JSON.stringify({
          error: 'platform_shell_unavailable',
          message,
        }),
    {
      status: 503,
      statusText: 'Service Unavailable',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
const types = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
  woff: 'font/woff',
  wasm: 'application/wasm',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  txt: 'text/plain; charset=utf-8',
  webmanifest: 'application/manifest+json',
};
const readProduct =
  'SELECT p.* FROM products p CROSS JOIN registry_state s WHERE s.singleton = 1 AND p.slug = ?';
const readPlatformShellStateSql =
  'SELECT active_version, active_shell_digest, active_preload_digest, canary_version, canary_shell_digest, canary_preload_digest, canary_slugs_json FROM platform_shell_state WHERE singleton = ?';

const appIdPattern = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u;
const publicMediaFilenamePattern = /^[0-9a-f]{64}(?:\.(?:png|webp)|\.w(?:480|960)\.webp)$/u;
const platformShellPathPattern = /^__nimi\/shell\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/(shell\.js|shell-preload\.js)$/u;

function webSourceAvailable(row) {
  return Boolean(!row.blocked && row.source_active);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function readPlatformShellState(env) {
  if (!env.DB) return null;
  const row = await env.DB.prepare(readPlatformShellStateSql).bind(1).first();
  if (
    !row ||
    typeof row.active_version !== 'string' ||
    typeof row.active_shell_digest !== 'string' ||
    typeof row.active_preload_digest !== 'string'
  ) {
    return null;
  }
  return row;
}

async function resolveShellForSlug(slug, env) {
  const state = await readPlatformShellState(env);
  if (state) {
    const canarySlugs = parseCanarySlugs(state.canary_slugs_json);
    const isCanarySlug = canarySlugs.includes(slug);
    if (isCanarySlug && isValidShellVersion(state.canary_version)) {
      return {
        version: state.canary_version,
        shellDigest: typeof state.canary_shell_digest === 'string' ? state.canary_shell_digest : null,
        preloadDigest: typeof state.canary_preload_digest === 'string' ? state.canary_preload_digest : null,
      };
    }
    if (isValidShellVersion(state.active_version)) {
      return {
        version: state.active_version,
        shellDigest: state.active_shell_digest,
        preloadDigest: state.active_preload_digest,
      };
    }
    return { version: null, shellDigest: null, preloadDigest: null };
  }
  return { version: null, shellDigest: null, preloadDigest: null };
}

export function injectHtmlStringFallback(html, injectedHtml) {
  const tokenPattern = /<!--[\s\S]*?-->|<head(?:\s[^>]*)?>|<body(?:\s[^>]*)?>/giu;
  let bodyStart = -1;
  let match;
  while ((match = tokenPattern.exec(html)) !== null) {
    const token = match[0];
    if (token.startsWith('<!--')) continue;
    if (/^<head\b/iu.test(token)) {
      const insertAt = match.index + token.length;
      return html.slice(0, insertAt) + injectedHtml + html.slice(insertAt);
    }
    if (bodyStart === -1 && /^<body\b/iu.test(token)) {
      bodyStart = match.index;
    }
  }
  if (bodyStart !== -1) {
    return html.slice(0, bodyStart) + `<head>${injectedHtml}</head>` + html.slice(bodyStart);
  }
  let pos = html.startsWith('\uFEFF') ? 1 : 0;
  const skipTrivia = () => {
    while (pos < html.length) {
      const rest = html.slice(pos);
      const ws = /^\s+/u.exec(rest);
      if (ws) {
        pos += ws[0].length;
        continue;
      }
      const comment = /^<!--[\s\S]*?-->/u.exec(rest);
      if (comment) {
        pos += comment[0].length;
        continue;
      }
      break;
    }
  };
  skipTrivia();
  const doctype = /^<!doctype\b[^>]*>/iu.exec(html.slice(pos));
  if (doctype) {
    pos += doctype[0].length;
    skipTrivia();
  }
  const htmlOpen = /^<html(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\s*>/iu.exec(html.slice(pos));
  if (htmlOpen) {
    pos += htmlOpen[0].length;
  }
  return html.slice(0, pos) + injectedHtml + html.slice(pos);
}

function injectShellIntoHtmlResponse(response, bootstrapJson, shellVersion, remoteAccess) {
  const injectedHtml = buildInjectedHeadHtml(bootstrapJson, shellVersion, remoteAccess);
  if (typeof globalThis.HTMLRewriter === 'function') {
    let injected = false;
    const transformed = new globalThis.HTMLRewriter()
      .on('head', {
        element(el) {
          if (injected) return;
          injected = true;
          el.prepend(injectedHtml, { html: true });
        },
      })
      .on('body', {
        element(el) {
          if (injected) return;
          injected = true;
          el.before(`<head>${injectedHtml}</head>`, { html: true });
        },
      })
      .on('*', {
        element(el) {
          if (injected || el.tagName === 'html' || el.tagName === 'head' || el.tagName === 'body') return;
          injected = true;
          el.before(injectedHtml, { html: true });
        },
      })
      .onDocument({
        end(end) {
          if (injected) return;
          injected = true;
          end.append(injectedHtml, { html: true });
        },
      })
      .transform(response);
    const headers = new Headers(transformed.headers);
    headers.delete('Content-Length');
    return new Response(transformed.body, { status: transformed.status, headers });
  }
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  const stream = new ReadableStream({
    async start(controller) {
      try {
        const html = await response.text();
        controller.enqueue(new TextEncoder().encode(injectHtmlStringFallback(html, injectedHtml)));
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });
  return new Response(stream, { status: response.status, headers });
}

async function servePlatformShellAsset(file, row, url, request, env, context) {
  const match = platformShellPathPattern.exec(file);
  if (!match || !isValidShellVersion(match[1])) {
    return error(404, 'not_found', request.method);
  }
  const [, requestedVersion, assetName] = match;
  const state = await readPlatformShellState(env);
  let admitted = false;
  let expectedDigest = null;
  if (state) {
    const canarySlugs = parseCanarySlugs(state.canary_slugs_json);
    const isCanarySlug = canarySlugs.includes(row.slug);
    if (requestedVersion === state.active_version && isValidShellVersion(state.active_version)) {
      admitted = true;
      expectedDigest = assetName === 'shell.js' ? state.active_shell_digest : state.active_preload_digest;
    } else if (
      isCanarySlug &&
      state.canary_version &&
      requestedVersion === state.canary_version &&
      isValidShellVersion(state.canary_version)
    ) {
      admitted = true;
      expectedDigest = assetName === 'shell.js' ? state.canary_shell_digest : state.canary_preload_digest;
    }
  }
  if (!admitted) {
    return error(404, 'not_found', request.method);
  }

  const ifNoneMatch = request.headers.get('If-None-Match');
  const cache = globalThis.caches?.default ?? null;
  const cacheKey = cache
    ? new Request(
        url.origin +
          '/_cache-shell/' +
          encodeURIComponent(requestedVersion) +
          '/' +
          (expectedDigest ? encodeURIComponent(expectedDigest) + '/' : '') +
          assetName,
      )
    : null;
  if (cache && cacheKey) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      if (ifNoneMatch && etagMatches(ifNoneMatch, headers.get('ETag'))) {
        await hit.body?.cancel();
        return new Response(null, { status: 304, headers });
      }
      if (request.method === 'HEAD') {
        await hit.body?.cancel();
        return new Response(null, { status: 200, headers });
      }
      return new Response(hit.body, { status: 200, headers });
    }
  }

  const r2Key = `platform-shell/${requestedVersion}/${assetName}`;
  const object =
    request.method === 'HEAD'
      ? await env.ASSETS_BUCKET.head(r2Key)
      : await env.ASSETS_BUCKET.get(r2Key);
  if (!object) return error(404, 'not_found', request.method);
  const etag = expectedDigest ? `"${expectedDigest}"` : object.httpEtag ?? undefined;
  const headers = new Headers({
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Nimi-Shell-Version': requestedVersion,
    'Strict-Transport-Security': 'max-age=31536000',
    'Referrer-Policy': 'no-referrer',
    ...(etag ? { ETag: etag } : {}),
  });
  if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
    await object.body?.cancel();
    return new Response(null, { status: 304, headers });
  }
  const response = new Response(request.method === 'HEAD' ? null : object.body, {
    status: 200,
    headers,
  });
  if (cache && cacheKey && request.method === 'GET' && context?.waitUntil) {
    const clone = response.clone();
    context.waitUntil(
      cache.put(cacheKey, new Response(clone.body, { status: 200, headers: new Headers(headers) })),
    );
  }
  return response;
}

function etagMatches(ifNoneMatch, httpEtag) {
  if (!ifNoneMatch || !httpEtag) return false;
  const stripWeak = (value) => value.trim().replace(/^W\//u, '');
  const target = stripWeak(httpEtag);
  return ifNoneMatch
    .split(',')
    .some((candidate) => candidate.trim() === '*' || stripWeak(candidate) === target);
}

async function serveCatalogMedia(suffix, filenamePattern, method, ifNoneMatch, db, bucket, context) {
  const parts = suffix.split('/');
  if (parts.length !== 2) return error(404, 'not_found', method);
  let appId;
  try {
    appId = decodeURIComponent(parts[0]);
  } catch {
    return error(404, 'not_found', method);
  }
  const filename = parts[1];
  if (!appIdPattern.test(appId) || !filenamePattern.test(filename)) {
    return error(404, 'not_found', method);
  }
  const product = await db.prepare('SELECT visible, blocked FROM products WHERE app_id = ?').bind(appId).first();
  if (!product || !product.visible || product.blocked) return error(404, 'not_found', method);

  const cache = globalThis.caches?.default ?? null;
  const cacheKey = cache
    ? new Request(`https://media.nimi.ai/_cache/${encodeURIComponent(appId)}/${filename}`)
    : null;
  if (cache && cacheKey) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set('Cache-Control', 'public, max-age=3600, must-revalidate');
      if (ifNoneMatch && etagMatches(ifNoneMatch, headers.get('ETag'))) {
        await hit.body?.cancel();
        return new Response(null, { status: 304, headers });
      }
      if (method === 'HEAD') {
        await hit.body?.cancel();
        return new Response(null, { status: 200, headers });
      }
      return new Response(hit.body, { status: 200, headers });
    }
  }

  const key = `storefront-media/${appId}/${filename}`;
  const object = method === 'HEAD' || ifNoneMatch ? await bucket.head(key) : await bucket.get(key);
  if (!object) return error(404, 'not_found', method);
  const ext = filename.endsWith('.png') ? 'png' : 'webp';
  const headers = {
    'Content-Type': types[ext],
    'Cache-Control': 'public, max-age=3600, must-revalidate',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    ...(object.httpEtag ? { ETag: object.httpEtag } : {}),
  };
  if (ifNoneMatch && etagMatches(ifNoneMatch, object.httpEtag)) {
    return new Response(null, { status: 304, headers });
  }
  const bodyObject = method === 'HEAD' ? null : object.body ? object : await bucket.get(key);
  if (method !== 'HEAD' && !bodyObject) return error(404, 'not_found', method);
  const response = new Response(method === 'HEAD' ? null : bodyObject.body, {
    status: 200,
    headers,
  });
  if (cache && cacheKey && method === 'GET' && context?.waitUntil) {
    const clone = response.clone();
    const cacheHeaders = new Headers(headers);
    cacheHeaders.set('Cache-Control', 'public, max-age=86400');
    context.waitUntil(cache.put(cacheKey, new Response(clone.body, { status: 200, headers: cacheHeaders })));
  }
  return response;
}

function resourcePath(pathname) {
  let value;
  try {
    value = decodeURIComponent(pathname).slice(1);
  } catch {
    return null;
  }
  if (/[\\\u0000-\u001f\u007f]/u.test(value) || value.split('/').some((x) => x === '.' || x === '..'))
    return null;
  return value;
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.hosted-web-publication
// @nimi-authority: rule.nimi.platform.app-ecosystem.hosted-web-preview-sandbox
export async function serveHostedWeb(request, env, context) {
  const url = new URL(request.url);
  if (url.origin === HOSTED_WEB_PREVIEW_SANDBOX_ORIGIN) {
    const sandboxHeaders = buildPreviewSandboxHeaders({
      frameAncestors: 'https://*.nimi.xyz',
      includeHsts: true,
      cacheControl: 'no-cache',
    });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const response = error(405, 'method_not_allowed', request.method);
      response.headers.set('Allow', 'GET, HEAD');
      for (const [key, value] of Object.entries(sandboxHeaders)) {
        if (key !== 'Content-Type' && key !== 'Cache-Control') response.headers.set(key, value);
      }
      return response;
    }
    if (url.pathname !== HOSTED_WEB_PREVIEW_SANDBOX_PATH || url.search) {
      const response = error(404, 'not_found', request.method);
      for (const [key, value] of Object.entries(sandboxHeaders)) {
        if (key !== 'Content-Type' && key !== 'Cache-Control') response.headers.set(key, value);
      }
      return response;
    }
    return new Response(request.method === 'HEAD' ? null : buildPreviewSandboxHtml(), {
      status: 200,
      headers: sandboxHeaders,
    });
  }
  if (url.origin === 'https://media.nimi.ai') {
    let response;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response = error(405, 'method_not_allowed', request.method);
      response.headers.set('Allow', 'GET, HEAD');
    } else if (url.search) {
      response = error(404, 'not_found', request.method);
    } else {
      response = await serveCatalogMedia(
        url.pathname.slice(1),
        publicMediaFilenamePattern,
        request.method,
        request.headers.get('If-None-Match'),
        env.DB,
        env.ASSETS_BUCKET,
        context,
      );
    }
    response.headers.set('Access-Control-Allow-Origin', '*');
    response.headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    response.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('Strict-Transport-Security', 'max-age=31536000');
    return response;
  }
  if (url.hostname === 'catalog.internal' && (request.method === 'GET' || request.method === 'HEAD')) {
    return publicStorefrontResponse(
      url,
      request.method,
      env.DB,
      env.ASSETS_BUCKET,
      request.headers.get('If-None-Match'),
      context,
    );
  }
  const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.nimi\.xyz$/u.exec(url.hostname);
  if (!match || url.protocol !== 'https:' || url.port) return error(404, 'unknown_host', request.method);
  const row = await env.DB.prepare(readProduct).bind(match[1]).first();
  if (!row?.client_id) return error(404, 'unknown_host', request.method);
  const cleanup = isWebCoordinationCleanup(request.method, url.pathname);
  const available = webSourceAvailable(row);
  if (!available && !cleanup) return error(403, 'hosted_source_unavailable', request.method);
  if (isWebCoordinationPath(request.method, url.pathname)) {
    const response = await handleNimiWebCoordination({
      request,
      env: {
        NIMI_WEB_ORIGIN: url.origin,
        NIMI_WEB_REDIRECT_URI: url.origin + '/',
        NIMI_WEB_APP_ID: row.app_id,
        NIMI_WEB_CLIENT_ID: row.client_id,
        NIMI_REALM_URL: env.NIMI_REALM_URL,
        NIMI_WEB_REALM_ENVIRONMENT_ID: REALM_PROFILES.official.environmentId,
      },
    });
    if (!available && request.method === 'GET' && response.ok) {
      await response.body?.cancel();
      return json({ reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' }, 403);
    }
    return response;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return error(405, 'method_not_allowed');
  if (!row.active_version) return error(404, 'not_published', request.method);
  let file = resourcePath(url.pathname);
  if (file === null) return error(404, 'not_found', request.method);
  if (/^__nimi(?:\/|$)/iu.test(file)) {
    return servePlatformShellAsset(file, row, url, request, env, context);
  }
  if (/^(?:api|\.well-known|__nimi)(?:\/|$)/iu.test(file) || file === 'nimi-web-bundle.json')
    return error(404, 'not_found', request.method);
  const versioned = file.startsWith('_releases/');
  if (versioned && /\.html$/iu.test(file)) {
    return error(404, 'not_found', request.method);
  }
  const version = versioned ? file.split('/')[1] : row.active_version;
  if (!version) return error(404, 'not_found', request.method);
  const release = await env.DB.prepare(
    'SELECT digest, routing_mode, shell_bootstrap_json FROM releases WHERE app_id=? AND version=? AND source_revision=?',
  )
    .bind(row.app_id, version, row.source_revision)
    .first();
  if (!release) return error(404, 'release_unavailable', request.method);
  const key = row.app_id + '/' + release.digest + '/';
  const navigation =
    !versioned &&
    (file === '' ||
      request.headers.get('Sec-Fetch-Mode') === 'navigate' ||
      request.headers.get('Accept')?.includes('text/html')) &&
    !/\.[^/]+$/u.test(file.split('/').at(-1));
  const spa = release.routing_mode === 'spa';
  let page = null;
  if (navigation) {
    if (spa || !file) {
      file = 'index.html';
    } else {
      page = file;
      file = page.endsWith('/') ? page + 'index.html' : page + '.html';
    }
  } else if (!file) {
    file = 'index.html';
  }
  const isHtml = /\.html$/iu.test(file);
  const isolated = Boolean(
    env.NIMI_ISOLATED_WEB_APPS?.split(',').map((id) => id.trim()).includes(row.app_id),
  );
  const ifNoneMatch = request.headers.get('If-None-Match');
  const clientCacheControl = versioned && !isHtml ? 'public, max-age=31536000, immutable' : 'no-cache';

  let shellVersion = null;
  let bootstrap = null;
  let bootstrapJson = null;
  let htmlVariantHash = null;
  if (isHtml) {
    const shellSelection = await resolveShellForSlug(row.slug, env);
    shellVersion = shellSelection.version;
    if (!shellVersion) {
      return shellUnavailable(request.method);
    }
    try {
      bootstrap = buildRuntimeShellBootstrap(row, release, shellVersion, REALM_PROFILES.official);
    } catch {
      return shellUnavailable(
        request.method,
        'Release shell bootstrap metadata is missing or invalid; refusing to serve degraded HTML.',
      );
    }
    bootstrapJson = serializeSafeJsonForScript(bootstrap);
    htmlVariantHash = (await sha256Hex(bootstrapJson + '\n' + shellVersion)).slice(0, 16);
  }

  const cache = globalThis.caches?.default ?? null;
  const makeCacheKey = (name) =>
    new Request(
      url.origin +
        (isolated ? '/_cache-isolated/' : '/_cache/') +
        release.digest +
        '/' +
        (isHtml ? 'html-' + htmlVariantHash + '/' : '') +
        name.split('/').map(encodeURIComponent).join('/'),
    );
  const matchCached = async (name) => {
    if (!cache) return null;
    const hit = await cache.match(makeCacheKey(name));
    if (!hit) return null;
    const headers = new Headers(hit.headers);
    headers.set('Cache-Control', clientCacheControl);
    if (ifNoneMatch && etagMatches(ifNoneMatch, headers.get('ETag'))) {
      await hit.body?.cancel();
      return new Response(null, { status: 304, headers });
    }
    if (request.method === 'HEAD') {
      await hit.body?.cancel();
      return new Response(null, { status: 200, headers });
    }
    return new Response(hit.body, { status: 200, headers });
  };

  const cachedHit = await matchCached(file);
  if (cachedHit) return cachedHit;

  const read = (name) =>
    request.method === 'HEAD'
      ? env.ASSETS_BUCKET.head(key + name)
      : env.ASSETS_BUCKET.get(key + name);
  let object = await read(file);
  if (!object && page) {
    // The canonical slash keeps relative links in directory and flat exports working.
    const directory = page.endsWith('/');
    const alternate = directory ? page.slice(0, -1) + '.html' : page + '/index.html';
    if (await env.ASSETS_BUCKET.head(key + alternate)) {
      url.pathname = directory ? url.pathname.replace(/(?:\/|%2f)$/iu, '') : url.pathname + '/';
      return new Response(null, { status: 307, headers: { Location: url.href, 'Cache-Control': 'no-store' } });
    }
    file = 'index.html';
    const fallbackHit = await matchCached(file);
    if (fallbackHit) return fallbackHit;
    object = await read(file);
  }
  if (!object) return error(404, 'not_found', request.method);
  const responseEtag = isHtml
    ? formatSyntheticHtmlEtag(release.digest, htmlVariantHash, object.httpEtag)
    : object.httpEtag ?? null;
  const ext = file.split('.').at(-1)?.toLowerCase();
  const frameAncestors = isHtml && file !== 'index.html' ? "'self'" : "'none'";
  const clientHeaders = new Headers({
    'Content-Type': types[ext] ?? 'application/octet-stream',
    'Cache-Control': clientCacheControl,
    ...(responseEtag ? { ETag: responseEtag } : {}),
    ...(isolated
      ? {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Cross-Origin-Resource-Policy': 'same-origin',
        }
      : {}),
    'X-Nimi-Web-Version': version,
    'X-Nimi-Web-Digest': release.digest,
    ...(isHtml && shellVersion ? { 'X-Nimi-Shell-Version': shellVersion } : {}),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors " +
      frameAncestors,
    'Strict-Transport-Security': 'max-age=31536000',
  });
  if (ifNoneMatch && etagMatches(ifNoneMatch, responseEtag)) {
    if (!isHtml && cache && request.method === 'GET' && object.body) {
      const cacheHeaders = new Headers(clientHeaders);
      cacheHeaders.set('Cache-Control', 'public, max-age=86400');
      const putPromise = cache.put(
        makeCacheKey(file),
        new Response(object.body, { status: 200, headers: cacheHeaders }),
      );
      if (context?.waitUntil) context.waitUntil(putPromise);
      else await putPromise;
    } else {
      await object.body?.cancel();
    }
    return new Response(null, { status: 304, headers: clientHeaders });
  }
  if (isHtml && !shellVersion) {
    await object.body?.cancel();
    return shellUnavailable(request.method);
  }
  let response = new Response(request.method === 'HEAD' ? null : object.body, {
    status: 200,
    headers: clientHeaders,
  });
  if (isHtml && request.method === 'GET') {
    response = injectShellIntoHtmlResponse(response, bootstrapJson, shellVersion, bootstrap.remoteAccess);
  }
  if (cache && request.method === 'GET' && context?.waitUntil) {
    const clone = response.clone();
    const cacheHeaders = new Headers(response.headers);
    cacheHeaders.set('Cache-Control', 'public, max-age=86400');
    if (isHtml) cacheHeaders.delete('Content-Length');
    context.waitUntil(
      cache.put(makeCacheKey(file), new Response(clone.body, { status: 200, headers: cacheHeaders })),
    );
  }
  return response;
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await serveHostedWeb(request, env, ctx);
    } catch {
      return error(503, 'hosting_unavailable');
    }
  },
};

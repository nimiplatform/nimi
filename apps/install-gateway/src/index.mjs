import {
  cacheMaxAgeSeconds,
  fetchRepositoryReleases,
  isStableRuntimeRelease,
  resolveLatestRuntimeManifest,
} from './release-feed.mjs';
import { resolveProductManifest } from './product-release-feed.mjs';

const PRODUCT_FEED = /^\/nimi\/(?:(v2)\/)?(stable|beta)\/(macos-arm64|windows-amd64)\/latest\.json$/u;

function jsonResponse(payload, maxAgeSeconds, expiresAt) {
  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'cache-control': `public, max-age=${maxAgeSeconds}`,
      'content-type': 'application/json; charset=utf-8',
      ...(expiresAt && { expires: new Date(expiresAt).toUTCString() }),
    },
  });
}

export function productManifestResponse({ envelope, expiresAt }, maxAgeSeconds) {
  const remaining = expiresAt - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) return errorResponse('UPDATE_METADATA_EXPIRED', 502);
  return jsonResponse(envelope, Math.min(cacheMaxAgeSeconds(), maxAgeSeconds, Math.floor(remaining / 1000)), expiresAt);
}

function textResponse(body, maxAgeSeconds) {
  return new Response(body, {
    headers: {
      'cache-control': `public, max-age=${maxAgeSeconds}`,
      'content-type': 'text/x-shellscript; charset=utf-8',
    },
  });
}

// No qualifying Runtime release is an honest unavailable result, distinct
// from failing to read the admitted GitHub source.
function errorStatus(message) {
  if (message === 'UPDATE_RELEASE_NOT_FOUND') return 404;
  if (message === 'UPDATE_TRUST_NOT_CONFIGURED') return 503;
  if (message.startsWith('UPDATE_')) return 502;
  if (message === 'RUNTIME_RELEASE_NOT_FOUND') {
    return 404;
  }
  if (/^(?:GITHUB_RELEASE_FETCH_|RUNTIME_CHECKSUM_FETCH_)/u.test(message)) {
    return 502;
  }
  return 500;
}

function errorResponse(message, status = 500) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
    },
  });
}

async function fetchInstallScriptAsset(request, env, maxAgeSeconds) {
  const installScriptRequest = new Request(new URL('/install.sh', request.url));
  const assetResponse = await env.ASSETS.fetch(installScriptRequest);
  if (!assetResponse.ok) {
    return errorResponse('INSTALL_SCRIPT_NOT_FOUND', 404);
  }
  return textResponse(await assetResponse.text(), maxAgeSeconds);
}

async function buildRouteResponse(request, env, fetchImpl, productFeed) {
  const maxAgeSeconds = cacheMaxAgeSeconds(env);
  const url = new URL(request.url);
  if (url.pathname === '/' || url.pathname === '/install.sh') {
    return fetchInstallScriptAsset(request, env, maxAgeSeconds);
  }

  if (url.pathname === '/healthz') {
    return jsonResponse({ ok: true }, maxAgeSeconds);
  }

  if (productFeed) {
    const releases = await fetchRepositoryReleases(env, fetchImpl, (release) => typeof release?.tag_name === 'string' && release.tag_name.startsWith('nimi/v'));
    const manifest = await resolveProductManifest(releases, productFeed[2], productFeed[3], fetchImpl);
    return productManifestResponse(manifest, maxAgeSeconds);
  }

  if (url.pathname === '/runtime/latest.json') {
    const releases = await fetchRepositoryReleases(env, fetchImpl, isStableRuntimeRelease);
    return jsonResponse(await resolveLatestRuntimeManifest(releases, fetchImpl), maxAgeSeconds);
  }

  return errorResponse('NOT_FOUND', 404);
}

export async function handleInstallGatewayRequest(request, env, ctx, options = {}) {
  if (request.method !== 'GET') {
    return errorResponse('METHOD_NOT_ALLOWED', 405);
  }

  const cache = globalThis.caches?.default;
  const url = new URL(request.url);
  const productFeed = PRODUCT_FEED.exec(url.pathname);
  if (productFeed && !productFeed[1]) return errorResponse('UPDATE_RELEASE_NOT_FOUND', 404);
  // Every supported representation is selected by its path.
  const cacheKey = url.origin + url.pathname;
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      if (!productFeed) return cached;
      const remaining = Date.parse(cached.headers.get('expires') ?? '') - Date.now();
      if (remaining > 0) {
        const response = new Response(cached.body, cached);
        response.headers.set('cache-control', `public, max-age=${Math.min(cacheMaxAgeSeconds(), cacheMaxAgeSeconds(env), Math.floor(remaining / 1000))}`);
        return response;
      }
      const cancelled = cached.body?.cancel();
      if (cancelled) ctx.waitUntil?.(cancelled);
    }
  }

  try {
    const response = await buildRouteResponse(request, env, options.fetchImpl || fetch, productFeed);
    if (cache && response.ok && response.headers.get('cache-control') !== 'public, max-age=0') {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'UNKNOWN_ERROR';
    return errorResponse(message, errorStatus(message));
  }
}

export default {
  fetch(request, env, ctx) {
    return handleInstallGatewayRequest(request, env, ctx);
  },
};

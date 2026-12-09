import reserved from './tunnel-reserved-paths.json' with { type: 'json' };
import type { NimiTunnelRouteRule } from './types.js';

function tunnelPathMatches(pattern: string, actual: string): boolean {
  const trimmed = pattern.trim();
  if (
    !trimmed.startsWith('/')
    || trimmed.includes('*')
    || trimmed.includes('//')
    || /[\s\u0000-\u001f\u007f?#\\]/u.test(trimmed)
    || trimmed.toLowerCase().includes('%5c')
  ) {
    return false;
  }
  const pSegs = trimmed === '/' ? [] : trimmed.slice(1).split('/');
  if (pSegs.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return false;
  }
  if (trimmed === actual) {
    return true;
  }
  const aSegs = actual === '/' ? [] : actual.slice(1).split('/');
  if (pSegs.length !== aSegs.length) {
    return false;
  }
  for (let i = 0; i < pSegs.length; i += 1) {
    const p = pSegs[i]!;
    const a = aSegs[i]!;
    if (p.startsWith(':') && p.length > 1) {
      if (a === '') return false;
      continue;
    }
    if (p !== a) return false;
  }
  return true;
}

export function resolveRequestUrl(input: RequestInfo | URL | string, baseHref: string): URL | null {
  try {
    if (input instanceof URL) return new URL(input.href);
    if (typeof input === 'string') return new URL(input, baseHref);
    if (typeof Request !== 'undefined' && input instanceof Request) return new URL(input.url, baseHref);
    if (input && typeof input === 'object' && 'url' in input && typeof input.url === 'string') {
      return new URL(input.url, baseHref);
    }
    return null;
  } catch {
    return null;
  }
}

export function isSameOriginUrl(url: URL, baseUrl: URL, kind: 'http' | 'websocket'): boolean {
  if (kind === 'websocket') {
    const expectedProtocol = baseUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    const matchingProtocol = url.protocol === expectedProtocol || url.protocol === baseUrl.protocol;
    return matchingProtocol && url.host === baseUrl.host;
  }
  return url.origin === baseUrl.origin;
}

export function matchesTunnelRoute(options: {
  readonly url: URL;
  readonly baseUrl: URL;
  readonly method?: string;
  readonly kind: 'http' | 'websocket';
  readonly routes: readonly NimiTunnelRouteRule[];
}): boolean {
  if (!options.routes.length) return false;
  if (!isSameOriginUrl(options.url, options.baseUrl, options.kind)) return false;
  const rawPath = options.url.pathname;
  const rawSearch = options.url.search ?? '';
  const rawHash = options.url.hash ?? '';
  if (!rawPath || !rawPath.startsWith('/')) return false;
  // Reject `#` anywhere in raw path/query/hash input, and fail closed on path traversal or malformed encodings.
  if (
    rawPath.includes('#')
    || rawSearch.includes('#')
    || rawHash !== ''
    || (typeof options.url.href === 'string' && options.url.href.includes('#'))
  ) {
    return false;
  }
  const lowerPath = rawPath.toLowerCase();
  if (
    lowerPath.includes('%2f')
    || lowerPath.includes('%5c')
    || rawPath.includes('//')
    || rawPath.includes('\\')
    || /[\u0000-\u001f\u007f]/u.test(rawPath)
  ) {
    return false;
  }
  const segments = rawPath.slice(1).split('/');
  let first = '';
  for (const [index, segment] of segments.entries()) {
    if (segment === '.' || segment === '..') return false;
    let decodedSegment: string;
    try {
      decodedSegment = decodeURIComponent(segment);
    } catch {
      return false;
    }
    if (
      decodedSegment === '.'
      || decodedSegment === '..'
      || decodedSegment.includes('%')
      || decodedSegment.includes('/')
      || decodedSegment.includes('\\')
      || /[\u0000-\u001f\u007f]/u.test(decodedSegment)
    ) {
      return false;
    }
    const lower = decodedSegment.toLowerCase();
    if (index === 0) first = lower;
    if (reserved.anySegments.includes(lower)
      || (index === 0 && reserved.firstSegments.includes(lower))
      || (index === 1 && first === 'api' && reserved.apiSecondSegments.includes(lower))) return false;
  }

  const upperMethod = (options.method ?? 'GET').trim().toUpperCase();
  for (const rule of options.routes) {
    if (!rule || typeof rule.path !== 'string') continue;
    if (!tunnelPathMatches(rule.path, rawPath)) continue;
    if (options.kind === 'websocket') {
      if (rule.websocket === true || rule.kind === 'websocket') {
        return true;
      }
      continue;
    }
    // HTTP: evaluate `methods` independently of `websocket`, failing closed if `methods` is empty/omitted.
    if (rule.kind === 'websocket') continue;
    if (!upperMethod || !Array.isArray(rule.methods) || rule.methods.length === 0) {
      continue;
    }
    if (rule.methods.some((entry) => typeof entry === 'string' && entry.trim().toUpperCase() === upperMethod)) {
      return true;
    }
  }
  return false;
}

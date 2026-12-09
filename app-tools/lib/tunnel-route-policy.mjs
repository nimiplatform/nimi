import tunnelReservedPaths from './tunnel-reserved-paths.json' with { type: 'json' };

const FORBIDDEN_TUNNEL_EXACT_OR_PREFIX_SEGMENTS = new Set(tunnelReservedPaths.firstSegments);
const FORBIDDEN_TUNNEL_API_SECOND_SEGMENTS = new Set(tunnelReservedPaths.apiSecondSegments);

export function validateTunnelRoutePath(routePath, prefix) {
  if (
    typeof routePath !== 'string'
    || !routePath.startsWith('/')
    || routePath !== routePath.trim()
    || /[\s\u0000-\u001f\u007f\\?#]/u.test(routePath)
    || routePath.toLowerCase().includes('%5c')
    || routePath.length > 256
  ) {
    throw new Error(`${prefix}.path must be a clean absolute path starting with /`);
  }
  const segments = routePath.split('/').slice(1).map(segment => {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new Error(`${prefix}.path contains an invalid escape`);
    }
    if (/[\/%?#\u0000-\u001f\u007f]/u.test(decoded) || decoded.includes('\\')) {
      throw new Error(`${prefix}.path contains an invalid segment`);
    }
    return decoded;
  });
  if (segments.length === 0 || (segments.length === 1 && segments[0] === '')) {
    throw new Error(`${prefix}.path must not be a broad root wildcard (${routePath})`);
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`${prefix}.path contains invalid path segment: ${routePath}`);
    }
    if (seg.includes('*')) {
      throw new Error(`${prefix}.path wildcard "*" is forbidden; declare explicit path segments or :param placeholders (${routePath})`);
    }
    if (seg.startsWith(':') && !/^:[A-Za-z_][A-Za-z0-9_-]*$/u.test(seg)) {
      throw new Error(`${prefix}.path contains invalid :param segment: ${routePath}`);
    }
  }

  const first = segments[0].toLowerCase();
  const second = segments[1]?.toLowerCase() ?? '';
  if (FORBIDDEN_TUNNEL_EXACT_OR_PREFIX_SEGMENTS.has(first)) {
    throw new Error(`${prefix}.path targets a forbidden privileged/platform prefix (${routePath})`);
  }
  if (first === 'api') {
    if (segments.length === 1 || second.startsWith(':')) {
      throw new Error(`${prefix}.path must not expose a blanket /api wildcard (${routePath}); list explicit resource routes`);
    }
    if (FORBIDDEN_TUNNEL_API_SECOND_SEGMENTS.has(second)) {
      throw new Error(`${prefix}.path targets a forbidden privileged API prefix (${routePath})`);
    }
  }
  if (first === 'v1' && (segments.length === 1 || second.startsWith(':'))) {
    throw new Error(`${prefix}.path must not expose a blanket /v1 wildcard (${routePath})`);
  }
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (tunnelReservedPaths.anySegments.includes(lower)) {
      throw new Error(`${prefix}.path targets a forbidden admin/system/mcp/internal route (${routePath})`);
    }
  }
}

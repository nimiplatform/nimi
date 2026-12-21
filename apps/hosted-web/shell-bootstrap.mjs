import {
  HOSTED_WEB_PREVIEW_SANDBOX_URL,
  RESERVED_HOSTED_WEB_SLUGS,
} from '../../app-tools/lib/hosted-web-sandbox.mjs';

const SHELL_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
export function isValidShellVersion(value) {
  return typeof value === 'string' && SHELL_VERSION_PATTERN.test(value) && !value.includes('..');
}

export function isValidSlug(value) {
  return typeof value === 'string' && SLUG_PATTERN.test(value) && !RESERVED_HOSTED_WEB_SLUGS.has(value);
}

export function isValidSha256(value) {
  return typeof value === 'string' && SHA256_PATTERN.test(value);
}

export function shellRelease(version, shell, preload, agent) {
  if (!isValidShellVersion(version) || ![shell, preload, agent].every(isValidSha256)) return null;
  return { version, digests: { 'shell.js': shell, 'shell-preload.js': preload, 'agent-center.js': agent } };
}

export function isForbiddenBundleEntry(name) {
  if (typeof name !== 'string') return 'Invalid Web archive entry name';
  if (/^__nimi(?:\/|$)/iu.test(name)) {
    return 'Hosted Web bundle must not contain reserved __nimi/ paths: ' + name;
  }
  if (/^_releases\/.*\.html$/iu.test(name)) {
    return 'Hosted Web bundle must not contain HTML files under _releases/: ' + name;
  }
  return null;
}

export function parseCanarySlugs(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) return [];
  try {
    const parsed = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((slug) => isValidSlug(slug));
  } catch {
    return [];
  }
}

export function buildRuntimeShellBootstrap(productRow, releaseRow, shellVersion, officialRealm) {
  if (typeof releaseRow?.shell_bootstrap_json !== 'string' || !releaseRow.shell_bootstrap_json.trim()) {
    throw new Error('Hosted Web release missing shell_bootstrap_json');
  }
  const stored = JSON.parse(releaseRow.shell_bootstrap_json);
  if (!stored || typeof stored.displayName !== 'string' || !Array.isArray(stored.aiSlots) || !stored.remoteAccess) {
    throw new Error('Hosted Web release has invalid shell_bootstrap_json');
  }
  return {
    appId: productRow.app_id,
    slug: productRow.slug,
    displayName: stored.displayName,
    ...(stored.tagline ? { tagline: stored.tagline } : {}),
    ...(stored.description ? { description: stored.description } : {}),
    ...(Array.isArray(stored.highlights) && stored.highlights.length > 0 ? { highlights: stored.highlights } : {}),
    ...(stored.locales ? { locales: stored.locales } : {}),
    ...(stored.iconUrl ? { iconUrl: stored.iconUrl } : {}),
    ...(stored.introductionUrl && productRow.has_storefront ? { introductionUrl: stored.introductionUrl } : {}),
    clientId: productRow.client_id,
    sourceRevision: productRow.source_revision ?? null,
    officialWebBaseUrl: officialRealm.webOrigin,
    realmEnvironmentId: officialRealm.environmentId,
    accessMode: stored.accessMode,
    surfaceTone: stored.surfaceTone,
    aiSlots: stored.aiSlots,
    remoteAccess: stored.remoteAccess,
    ...(releaseRow?.cross_origin_isolation ? {} : { previewSandboxUrl: HOSTED_WEB_PREVIEW_SANDBOX_URL }),
    ...(shellVersion ? { shellVersion } : {}),
  };
}

export function serializeSafeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
}

export function buildInjectedHeadHtml(safeBootstrapJson, shellVersion, remoteAccess) {
  const encodedVersion = encodeURIComponent(shellVersion);
  const parts = [
    `<script type="application/json" id="nimi-shell-bootstrap">${safeBootstrapJson}</script>`,
  ];
  if (remoteAccess?.mode === 'pc-app-tunnel') {
    parts.push(`<script src="/__nimi/shell/${encodedVersion}/shell-preload.js"></script>`);
  }
  parts.push(`<script type="module" src="/__nimi/shell/${encodedVersion}/shell.js"></script>`);
  return parts.join('');
}

export function stripWeakAndQuotes(value) {
  return String(value ?? '')
    .trim()
    .replace(/^W\//u, '')
    .replace(/^"+|"+$/gu, '')
    .replace(/"/gu, '');
}

export function formatSyntheticHtmlEtag(releaseDigest, htmlVariantHash, objectHttpEtag) {
  const base = `${String(releaseDigest ?? '').slice(0, 16)}-${htmlVariantHash}`;
  const rawObjectEtag = stripWeakAndQuotes(objectHttpEtag);
  return rawObjectEtag ? `W/"${base}-${rawObjectEtag}"` : `W/"${base}"`;
}

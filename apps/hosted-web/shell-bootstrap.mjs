import {
  HOSTED_WEB_PREVIEW_SANDBOX_URL,
  RESERVED_HOSTED_WEB_SLUGS,
} from '../../app-tools/lib/hosted-web-sandbox.mjs';

const SHELL_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const ACCESS_MODES = new Set(['auth-required', 'guest-preview']);
const SURFACE_TONES = new Set(['light', 'dark', 'auto']);
const REMOTE_ACCESS_MODES = new Set(['direct', 'pc-app-tunnel']);
const AI_SLOT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
const CAPABILITY_CONTRACT_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u;
const AI_SLOT_ALLOWED_ROUTES = new Set(['local', 'cloud', 'external']);
const AI_SLOT_ALLOWED_KEYS = new Set([
  'slotId',
  'capabilityContract',
  'label',
  'description',
  'required',
  'localOnly',
  'allowedRoutes',
  'requiredFeatures',
]);
const REMOTE_ACCESS_ALLOWED_KEYS = new Set(['mode', 'routes']);
const TUNNEL_ROUTE_ALLOWED_KEYS = new Set(['path', 'methods', 'kind', 'websocket']);
const TUNNEL_ROUTE_KINDS = new Set(['http', 'websocket']);
const TUNNEL_HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const TUNNEL_PARAM_SEGMENT_PATTERN = /^:[A-Za-z0-9_-]+$/u;
const FORBIDDEN_TUNNEL_FIRST_SEGMENTS = new Set(['__nimi', '.well-known']);
const MAX_AI_SLOTS = 32;
const MAX_TUNNEL_ROUTES = 128;
const MAX_SHELL_BOOTSTRAP_BYTES = 64 * 1024;

export function isValidShellVersion(value) {
  return typeof value === 'string' && SHELL_VERSION_PATTERN.test(value) && !value.includes('..');
}

export function isValidSlug(value) {
  return typeof value === 'string' && SLUG_PATTERN.test(value) && !RESERVED_HOSTED_WEB_SLUGS.has(value);
}

export function isValidSha256(value) {
  return typeof value === 'string' && SHA256_PATTERN.test(value);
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

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSingleLineText(value, field, maxLen) {
  if (
    typeof value !== 'string'
    || value.trim().length === 0
    || /^[ \t]|[ \t]$/u.test(value)
    || value.includes('\0')
    || /[\r\n]/u.test(value)
    || [...value].length > maxLen
  ) {
    throw new Error('Invalid hosted Web ' + field);
  }
  return value;
}

function normalizeTunnelRoute(raw, index) {
  const prefix = `shell_bootstrap.remoteAccess.routes[${index}]`;
  if (!isPlainObject(raw)) {
    throw new Error('Invalid hosted Web ' + prefix);
  }
  for (const key of Object.keys(raw)) {
    if (!TUNNEL_ROUTE_ALLOWED_KEYS.has(key)) {
      throw new Error(`Invalid hosted Web ${prefix}: unsupported field ${key}`);
    }
  }
  const routePath = raw.path;
  if (
    typeof routePath !== 'string'
    || !routePath.startsWith('/')
    || routePath !== routePath.trim()
    || routePath.length > 256
    || routePath.includes('*')
    || routePath.includes('//')
    || routePath.toLowerCase().includes('%5c')
    || /[\s\u0000-\u001f\u007f\\?#]/u.test(routePath)
  ) {
    throw new Error(`Invalid hosted Web ${prefix}.path`);
  }
  const segments = routePath.slice(1).split('/');
  if (segments.length === 0 || (segments.length === 1 && segments[0] === '')) {
    throw new Error(`Invalid hosted Web ${prefix}.path`);
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('*')) {
      throw new Error(`Invalid hosted Web ${prefix}.path`);
    }
    if (seg.startsWith(':') && !TUNNEL_PARAM_SEGMENT_PATTERN.test(seg)) {
      throw new Error(`Invalid hosted Web ${prefix}.path`);
    }
  }
  const first = segments[0].toLowerCase();
  const second = segments[1]?.toLowerCase() ?? '';
  if (FORBIDDEN_TUNNEL_FIRST_SEGMENTS.has(first) || (first === 'api' && second === 'runtime-access')) {
    throw new Error(`Invalid hosted Web ${prefix}.path: reserved platform prefix`);
  }

  let kind;
  if (raw.kind !== undefined) {
    if (typeof raw.kind !== 'string' || !TUNNEL_ROUTE_KINDS.has(raw.kind)) {
      throw new Error(`Invalid hosted Web ${prefix}.kind`);
    }
    kind = raw.kind;
  }

  let websocket;
  if (raw.websocket !== undefined) {
    if (typeof raw.websocket !== 'boolean') {
      throw new Error(`Invalid hosted Web ${prefix}.websocket`);
    }
    websocket = raw.websocket;
  }

  let methods;
  if (raw.methods !== undefined) {
    if (kind === 'websocket') {
      throw new Error(`Invalid hosted Web ${prefix}.methods: not allowed for websocket routes`);
    }
    if (!Array.isArray(raw.methods) || raw.methods.length === 0) {
      throw new Error(`Invalid hosted Web ${prefix}.methods`);
    }
    const seenMethods = new Set();
    methods = [];
    for (const rawMethod of raw.methods) {
      if (typeof rawMethod !== 'string' || rawMethod !== rawMethod.trim()) {
        throw new Error(`Invalid hosted Web ${prefix}.methods`);
      }
      const upper = rawMethod.toUpperCase();
      if (!TUNNEL_HTTP_METHODS.has(upper) || seenMethods.has(upper)) {
        throw new Error(`Invalid hosted Web ${prefix}.methods`);
      }
      seenMethods.add(upper);
      methods.push(upper);
    }
  }

  if (kind === 'http' && websocket === true) {
    throw new Error(`Invalid hosted Web ${prefix}: http kind conflicts with websocket: true`);
  }
  const allowsWebsocket = websocket === true || kind === 'websocket';
  if (!allowsWebsocket && (!methods || methods.length === 0)) {
    throw new Error(`Invalid hosted Web ${prefix}: HTTP route must declare non-empty methods`);
  }

  return {
    path: routePath,
    ...(methods ? { methods } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(websocket !== undefined ? { websocket } : {}),
  };
}

function normalizeRemoteAccess(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid hosted Web shell_bootstrap.remoteAccess');
  }
  for (const key of Object.keys(raw)) {
    if (!REMOTE_ACCESS_ALLOWED_KEYS.has(key)) {
      throw new Error('Invalid hosted Web shell_bootstrap.remoteAccess: unsupported field ' + key);
    }
  }
  const mode = raw.mode;
  if (typeof mode !== 'string' || !REMOTE_ACCESS_MODES.has(mode)) {
    throw new Error('Invalid hosted Web shell_bootstrap.remoteAccess.mode');
  }
  if (mode === 'direct') {
    if (raw.routes !== undefined && (!Array.isArray(raw.routes) || raw.routes.length > 0)) {
      throw new Error('Direct hosted Web shell_bootstrap.remoteAccess must not declare tunnel routes');
    }
    return { mode: 'direct' };
  }
  if (!Array.isArray(raw.routes) || raw.routes.length > MAX_TUNNEL_ROUTES) {
    throw new Error('Invalid hosted Web shell_bootstrap.remoteAccess.routes');
  }
  const routes = raw.routes.map((route, index) => normalizeTunnelRoute(route, index));
  return { mode: 'pc-app-tunnel', routes };
}

function normalizeAiSlots(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_AI_SLOTS) {
    throw new Error('Invalid hosted Web shell_bootstrap.aiSlots');
  }
  const seenSlots = new Set();
  return raw.map((item, index) => {
    const prefix = `shell_bootstrap.aiSlots[${index}]`;
    if (!isPlainObject(item)) {
      throw new Error('Invalid hosted Web ' + prefix);
    }
    for (const key of Object.keys(item)) {
      if (!AI_SLOT_ALLOWED_KEYS.has(key)) {
        throw new Error(`Invalid hosted Web ${prefix}: unsupported field ${key}`);
      }
    }
    const slotId = item.slotId;
    if (typeof slotId !== 'string' || !AI_SLOT_ID_PATTERN.test(slotId) || seenSlots.has(slotId)) {
      throw new Error(`Invalid hosted Web ${prefix}.slotId`);
    }
    seenSlots.add(slotId);

    const capabilityContract = item.capabilityContract;
    if (typeof capabilityContract !== 'string' || !CAPABILITY_CONTRACT_PATTERN.test(capabilityContract)) {
      throw new Error(`Invalid hosted Web ${prefix}.capabilityContract`);
    }

    const slot = {
      slotId,
      capabilityContract,
    };
    if (item.label !== undefined) {
      slot.label = normalizeSingleLineText(item.label, `${prefix}.label`, 120);
    }
    if (item.description !== undefined) {
      slot.description = normalizeSingleLineText(item.description, `${prefix}.description`, 280);
    }
    if (item.required !== undefined) {
      if (typeof item.required !== 'boolean') {
        throw new Error(`Invalid hosted Web ${prefix}.required`);
      }
      slot.required = item.required;
    }
    if (item.localOnly !== undefined) {
      if (typeof item.localOnly !== 'boolean') {
        throw new Error(`Invalid hosted Web ${prefix}.localOnly`);
      }
      slot.localOnly = item.localOnly;
    }
    if (item.allowedRoutes !== undefined) {
      if (!Array.isArray(item.allowedRoutes) || item.allowedRoutes.length === 0) {
        throw new Error(`Invalid hosted Web ${prefix}.allowedRoutes`);
      }
      const seenRoutes = new Set();
      const routes = [];
      for (const route of item.allowedRoutes) {
        if (typeof route !== 'string' || !AI_SLOT_ALLOWED_ROUTES.has(route) || seenRoutes.has(route)) {
          throw new Error(`Invalid hosted Web ${prefix}.allowedRoutes`);
        }
        seenRoutes.add(route);
        routes.push(route);
      }
      if (slot.localOnly === true && routes.some((route) => route !== 'local')) {
        throw new Error(`Invalid hosted Web ${prefix}: localOnly conflicts with non-local allowedRoutes`);
      }
      slot.allowedRoutes = routes;
    }
    if (item.requiredFeatures !== undefined) {
      if (!Array.isArray(item.requiredFeatures)) {
        throw new Error(`Invalid hosted Web ${prefix}.requiredFeatures`);
      }
      const seenFeatures = new Set();
      const features = [];
      for (const feature of item.requiredFeatures) {
        const normalizedFeature = normalizeSingleLineText(feature, `${prefix}.requiredFeatures`, 80);
        if (seenFeatures.has(normalizedFeature)) {
          throw new Error(`Invalid hosted Web ${prefix}.requiredFeatures`);
        }
        seenFeatures.add(normalizedFeature);
        features.push(normalizedFeature);
      }
      slot.requiredFeatures = features;
    }
    return slot;
  });
}

export function normalizeReleaseShellBootstrap(bundleInfo, { product, web, officialRealm }) {
  const source = bundleInfo?.shell_bootstrap;
  if (!isPlainObject(source)) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap');
  }

  const declaredAppId = source.appId;
  if (typeof declaredAppId !== 'string' || !declaredAppId.trim()) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.appId');
  }
  if (declaredAppId !== product.app_id) {
    throw new Error('Hosted Web shell_bootstrap.appId mismatch');
  }
  const declaredSlug = source.slug;
  if (typeof declaredSlug !== 'string' || !declaredSlug.trim()) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.slug');
  }
  if (declaredSlug !== product.slug) {
    throw new Error('Hosted Web shell_bootstrap.slug mismatch');
  }
  const declaredClientId = source.clientId;
  if (typeof declaredClientId !== 'string' || !declaredClientId.trim()) {
    throw new Error('Missing or invalid hosted Web shell_bootstrap.clientId');
  }
  if (declaredClientId !== web.client_id) {
    throw new Error('Hosted Web shell_bootstrap.clientId mismatch');
  }
  const declaredSourceRevision = source.sourceRevision;
  if (declaredSourceRevision !== undefined && declaredSourceRevision !== web.source_revision) {
    throw new Error('Hosted Web shell_bootstrap.sourceRevision mismatch');
  }

  const displayName = source.displayName;
  if (typeof displayName !== 'string' || !displayName.trim()) {
    throw new Error('Invalid hosted Web shell_bootstrap.displayName');
  }

  const accessMode = source.accessMode;
  if (typeof accessMode !== 'string' || !ACCESS_MODES.has(accessMode)) {
    throw new Error('Invalid hosted Web shell_bootstrap.accessMode');
  }

  const surfaceTone = source.surfaceTone;
  if (typeof surfaceTone !== 'string' || !SURFACE_TONES.has(surfaceTone)) {
    throw new Error('Invalid hosted Web shell_bootstrap.surfaceTone');
  }

  const aiSlots = normalizeAiSlots(source.aiSlots);
  const remoteAccess = normalizeRemoteAccess(source.remoteAccess);

  const normalized = {
    appId: product.app_id,
    slug: product.slug,
    displayName,
    clientId: web.client_id,
    sourceRevision: web.source_revision,
    officialWebBaseUrl: officialRealm.webOrigin,
    realmEnvironmentId: officialRealm.environmentId,
    accessMode,
    surfaceTone,
    aiSlots,
    remoteAccess,
  };

  const serialized = JSON.stringify(normalized);
  if (new TextEncoder().encode(serialized).byteLength > MAX_SHELL_BOOTSTRAP_BYTES) {
    throw new Error('Hosted Web shell_bootstrap exceeds maximum size');
  }
  return serialized;
}

export function buildRuntimeShellBootstrap(productRow, releaseRow, shellVersion, officialRealm) {
  if (typeof releaseRow?.shell_bootstrap_json !== 'string' || !releaseRow.shell_bootstrap_json.trim()) {
    throw new Error('Hosted Web release missing shell_bootstrap_json');
  }
  let stored;
  try {
    stored = JSON.parse(releaseRow.shell_bootstrap_json);
  } catch {
    throw new Error('Hosted Web release has invalid shell_bootstrap_json');
  }
  if (!isPlainObject(stored)) {
    throw new Error('Hosted Web release has invalid shell_bootstrap_json');
  }

  if (typeof stored.displayName !== 'string' || !stored.displayName.trim()) {
    throw new Error('Hosted Web release has invalid shell_bootstrap.displayName');
  }
  const displayName = stored.displayName;

  if (typeof stored.accessMode !== 'string' || !ACCESS_MODES.has(stored.accessMode)) {
    throw new Error('Hosted Web release has invalid shell_bootstrap.accessMode');
  }
  const accessMode = stored.accessMode;

  if (typeof stored.surfaceTone !== 'string' || !SURFACE_TONES.has(stored.surfaceTone)) {
    throw new Error('Hosted Web release has invalid shell_bootstrap.surfaceTone');
  }
  const surfaceTone = stored.surfaceTone;

  const aiSlots = normalizeAiSlots(stored.aiSlots);
  const remoteAccess = normalizeRemoteAccess(stored.remoteAccess);

  return {
    appId: productRow.app_id,
    slug: productRow.slug,
    displayName,
    clientId: productRow.client_id,
    sourceRevision: productRow.source_revision ?? null,
    officialWebBaseUrl: officialRealm.webOrigin,
    realmEnvironmentId: officialRealm.environmentId,
    accessMode,
    surfaceTone,
    aiSlots,
    remoteAccess,
    previewSandboxUrl: HOSTED_WEB_PREVIEW_SANDBOX_URL,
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

import { validateTunnelRoutePath } from './tunnel-route-policy.mjs';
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
const MAX_AI_SLOTS = 32;
const MAX_TUNNEL_ROUTES = 128;
const MAX_SHELL_BOOTSTRAP_BYTES = 64 * 1024;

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
  validateTunnelRoutePath(routePath, 'Invalid hosted Web ' + prefix);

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

function normalizeBootstrapHighlights(raw, field) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 4) {
    throw new Error('Invalid hosted Web ' + field);
  }
  const allowedKeys = new Set(['title', 'description']);
  return raw.map((item, index) => {
    const prefix = `${field}[${index}]`;
    if (!isPlainObject(item)) {
      throw new Error('Invalid hosted Web ' + prefix);
    }
    for (const key of Object.keys(item)) {
      if (!allowedKeys.has(key)) {
        throw new Error(`Invalid hosted Web ${prefix}: unsupported field ${key}`);
      }
    }
    const title = normalizeSingleLineText(item.title, `${prefix}.title`, 80);
    return {
      title,
      ...(item.description === undefined
        ? {}
        : { description: normalizeSingleLineText(item.description, `${prefix}.description`, 200) }),
    };
  });
}

function normalizeBootstrapDetails(source, prefix) {
  return {
    ...(source.tagline === undefined ? {} : { tagline: normalizeSingleLineText(source.tagline, `${prefix}.tagline`, 120) }),
    ...(source.description === undefined ? {} : { description: normalizeSingleLineText(source.description, `${prefix}.description`, 280) }),
    ...(source.highlights === undefined ? {} : { highlights: normalizeBootstrapHighlights(source.highlights, `${prefix}.highlights`) }),
  };
}

function normalizeBootstrapLocales(raw) {
  if (!isPlainObject(raw) || Object.keys(raw).some((lang) => lang !== 'zh') || !isPlainObject(raw.zh)) {
    throw new Error('Invalid hosted Web shell_bootstrap.locales');
  }
  const allowedKeys = new Set(['displayName', 'tagline', 'description', 'highlights']);
  for (const key of Object.keys(raw.zh)) {
    if (!allowedKeys.has(key)) {
      throw new Error('Invalid hosted Web shell_bootstrap.locales.zh: unsupported field ' + key);
    }
  }
  return {
    zh: {
      displayName: normalizeSingleLineText(raw.zh.displayName, 'shell_bootstrap.locales.zh.displayName', 120),
      ...normalizeBootstrapDetails(raw.zh, 'shell_bootstrap.locales.zh'),
    },
  };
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

  const iconUrl = source.iconUrl;
  if (iconUrl !== undefined && iconUrl !== '/_releases/' + bundleInfo.version + '/app-icon.png') {
    throw new Error('Invalid hosted Web shell_bootstrap.iconUrl');
  }
  const introductionUrl = officialRealm.webOrigin + '/apps/' + product.slug;
  if (source.introductionUrl !== undefined && source.introductionUrl !== introductionUrl) {
    throw new Error('Invalid hosted Web shell_bootstrap.introductionUrl');
  }
  const normalized = {
    appId: product.app_id,
    slug: product.slug,
    displayName,
    ...normalizeBootstrapDetails(source, 'shell_bootstrap'),
    ...(source.locales === undefined ? {} : { locales: normalizeBootstrapLocales(source.locales) }),
    ...(iconUrl ? { iconUrl } : {}),
    ...(source.introductionUrl ? { introductionUrl } : {}),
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

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-004
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-005a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042d
import { validateTunnelRoutePath } from './tunnel-route-policy.mjs';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { normalizeAppAccessItems } from './app-access-declaration.mjs';
import { hostedWebIdentity, isAppId } from './app-identifiers.mjs';
import { SAFETY_PROFILE_FIELD, normalizeSafetyProfile } from './app-safety-profile.mjs';
import { CANONICAL_CAPABILITY_IDS } from './canonical-capability-ids.generated.mjs';
import { validateManifestDesktop } from './desktop-window.mjs';
import { STOREFRONT_LOCALE_PATTERN } from './storefront-media.mjs';

export const MANIFEST_SCHEMA_VERSION = 2;
export const SUPPORTED_CARRIERS = Object.freeze(['managed-web', 'native', 'web', 'mobile']);
export const SUPPORTED_SURFACE_TONES = Object.freeze(['light', 'dark', 'auto']);
export const SUPPORTED_ACCESS_MODES = Object.freeze(['auth-required', 'guest-preview']);
export const SUPPORTED_ROUTING_MODES = Object.freeze(['spa', 'static-pages']);
export const SUPPORTED_AI_SLOT_ROUTES = Object.freeze(['local', 'cloud', 'external']);
export const SUPPORTED_REMOTE_ACCESS_MODES = Object.freeze(['direct', 'pc-app-tunnel']);
export const SUPPORTED_TUNNEL_ROUTE_KINDS = Object.freeze(['http', 'websocket']);
export const SUPPORTED_TUNNEL_HTTP_METHODS = Object.freeze(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
export const DEFAULT_BUILD_OUTPUT_DIR = 'dist/renderer';
export const SLOT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
export const SEMVER_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
export const CURRENT_APP_TARGETS = Object.freeze({
  'windows-x86_64': Object.freeze({ os: 'windows', arch: 'x86_64' }),
  'macos-aarch64': Object.freeze({ os: 'macos', arch: 'arm64' }),
  'desktop-universal': Object.freeze({ os: 'any', arch: 'any' }),
});
const NATIVE_TARGET_IDS = Object.freeze(['windows-x86_64', 'macos-aarch64']);
const CANONICAL_CAPABILITY_SET = new Set(CANONICAL_CAPABILITY_IDS);
const MAX_AI_SLOTS = 32;
const MAX_TUNNEL_ROUTES = 128;

const RETIRED_TOP_LEVEL_FIELD_ERRORS = Object.freeze({
  platform: 'nimi.app.yaml platform is retired in schema_version 2; declare carriers instead',
  storage: 'nimi.app.yaml storage is not supported; use storage_policy',
  version: 'nimi.app.yaml version is retired in schema_version 2; package.json is the sole version source',
  display_name: 'nimi.app.yaml top-level display_name is retired in schema_version 2; use locales.en.display_name',
  summary: 'nimi.app.yaml top-level summary is retired in schema_version 2; use locales.en.summary',
  required_standardized_feature_refs: 'nimi.app.yaml required_standardized_feature_refs is retired in schema_version 2; declare ai_slots instead',
  capability_contract_refs: 'nimi.app.yaml capability_contract_refs is superseded by ai_slots in schema_version 2',
  ai_config_ui: 'nimi.app.yaml ai_config_ui is retired in schema_version 2; declare allowed_routes on ai_slots entries instead',
});

export const APP_AUTHOR_DECLARATION_FIELDS = Object.freeze([
  'locales',
  'surface_tone',
  'access_mode',
  'public_slug',
  'routing_mode',
  'cross_origin_isolation',
  'app_access',
  'accepts_pc_work_handoff',
  'accepts_partner_chat',
  'embodiment_formats',
  'ai_slots',
  'remote_access',
  'storage_policy',
  'build',
  'desktop',
  'metadata',
  SAFETY_PROFILE_FIELD,
]);

const ALLOWED_TOP_LEVEL_FIELDS = new Set([
  'schema_version',
  'app_id',
  'profile',
  'manifest_role',
  'carriers',
  ...APP_AUTHOR_DECLARATION_FIELDS,
  'local_development',
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canonicalText(value, label, maxChars) {
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\0\r\n]/u.test(value)) {
    throw new Error(`${label} must be a non-empty single-line string`);
  }
  if (maxChars !== undefined && [...value].length > maxChars) {
    throw new Error(`${label} exceeds ${maxChars} characters`);
  }
  return value;
}

function canonicalRelativePath(value, label) {
  if (typeof value !== 'string' || !value || value !== value.trim() || value.includes('\\') || value.includes('\0')) {
    throw new Error(`${label} must be a canonical relative path`);
  }
  const parts = value.split('/');
  if (value.startsWith('/') || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`${label} must be a canonical relative path`);
  }
  return value;
}

function canonicalOwnerCommand(value, label) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || /[\r\n\0]/u.test(value)) {
    throw new Error(`${label} must be a non-empty single-line command`);
  }
  if (/\bnimi-app\s+(?:test|build)\b/u.test(value)) {
    throw new Error(`${label} must not recursively invoke nimi-app test or build`);
  }
  return value;
}

export function isForbiddenBundleEntry(name) {
  if (typeof name !== 'string') return 'Invalid archive entry name';
  const stripped = name.startsWith('payload/') ? name.slice('payload/'.length) : name;
  if (/^__nimi(?:\/|$)/iu.test(stripped)) {
    return `Archive must not contain reserved __nimi/ paths: ${name}`;
  }
  if (/^_releases\/.*\.html$/iu.test(stripped)) {
    return `Archive must not contain HTML files under _releases/: ${name}`;
  }
  return null;
}

export function cargoPackageNameFromNpmPackageName(packageName) {
  const normalized = String(packageName || '')
    .trim()
    .toLowerCase()
    .replace(/^@/u, '')
    .replace(/\//gu, '-')
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  if (!normalized) throw new Error('package.json name must produce a canonical cargo_package_name');
  return `${normalized}-shell`;
}

export function nativeBundleIdentifierFromAppId(appId) {
  return `ai.nimi.apps.${appId}`;
}

export function validateCarriers(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('nimi.app.yaml carriers must be a non-empty array (subset of managed-web, native, web, mobile)');
  }
  const seen = new Set();
  const normalized = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !SUPPORTED_CARRIERS.includes(item)) {
      throw new Error(`nimi.app.yaml carriers contains unsupported carrier: ${String(item)}`);
    }
    if (seen.has(item)) {
      throw new Error(`nimi.app.yaml carriers contains duplicate carrier: ${item}`);
    }
    seen.add(item);
    normalized.push(item);
  }
  return Object.freeze(normalized);
}

export function validateLocales(raw, { requireSummary = false } = {}) {
  if (!isPlainObject(raw)) {
    throw new Error('nimi.app.yaml locales is required and must be a language map containing locales.en');
  }
  const keys = Object.keys(raw).sort();
  if (keys.length === 0 || keys.length > 16) {
    throw new Error('nimi.app.yaml locales must contain 1 to 16 locale entries');
  }
  if (!Object.hasOwn(raw, 'en')) {
    throw new Error('nimi.app.yaml locales.en is required as the canonical English display_name and summary source');
  }
  const out = {};
  for (const lang of keys) {
    if (typeof lang !== 'string' || lang.length > 16 || !STOREFRONT_LOCALE_PATTERN.test(lang)) {
      throw new Error(`nimi.app.yaml locales key is invalid: ${lang}`);
    }
    const entry = raw[lang];
    if (!isPlainObject(entry)) {
      throw new Error(`nimi.app.yaml locales.${lang} must be an object`);
    }
    for (const key of Object.keys(entry)) {
      if (key !== 'display_name' && key !== 'summary') {
        throw new Error(`nimi.app.yaml locales.${lang} contains unsupported field: ${key}`);
      }
    }
    const displayName = canonicalText(entry.display_name, `nimi.app.yaml locales.${lang}.display_name`, 120);
    const rawSummary = entry.summary;
    if (typeof rawSummary !== 'string' || rawSummary.includes('\0') || /[\r\n]/u.test(rawSummary) || rawSummary !== rawSummary.trim()) {
      throw new Error(`nimi.app.yaml locales.${lang}.summary must be a single-line string`);
    }
    if (requireSummary && !rawSummary) {
      throw new Error(`nimi.app.yaml locales.${lang}.summary must be non-empty for distribution`);
    }
    if ([...rawSummary].length > 280) {
      throw new Error(`nimi.app.yaml locales.${lang}.summary exceeds 280 characters`);
    }
    out[lang] = Object.freeze({ display_name: displayName, summary: rawSummary });
  }
  return Object.freeze(out);
}

export function validateAiSlots(raw) {
  if (raw === undefined) return Object.freeze([]);
  if (!Array.isArray(raw)) {
    throw new Error('nimi.app.yaml ai_slots must be an array');
  }
  if (raw.length > MAX_AI_SLOTS) {
    throw new Error(`nimi.app.yaml ai_slots exceeds maximum of ${MAX_AI_SLOTS} slots`);
  }
  const seen = new Set();
  const allowedKeys = new Set([
    'slot_id',
    'capability_contract',
    'label',
    'description',
    'required',
    'local_only',
    'allowed_routes',
  ]);
  const out = [];
  for (const [index, item] of raw.entries()) {
    const prefix = `nimi.app.yaml ai_slots[${index}]`;
    if (!isPlainObject(item)) {
      throw new Error(`${prefix} must be an object`);
    }
    for (const key of Object.keys(item)) {
      if (!allowedKeys.has(key)) {
        throw new Error(`${prefix} contains unsupported field: ${key}`);
      }
    }
    const slotId = item.slot_id;
    if (typeof slotId !== 'string' || !SLOT_ID_PATTERN.test(slotId)) {
      throw new Error(`${prefix}.slot_id must match ^[a-z][a-z0-9_-]{0,31}$`);
    }
    if (seen.has(slotId)) {
      throw new Error(`nimi.app.yaml ai_slots contains duplicate slot_id: ${slotId}`);
    }
    seen.add(slotId);
    const capabilityContract = item.capability_contract;
    if (typeof capabilityContract !== 'string' || !CANONICAL_CAPABILITY_SET.has(capabilityContract)) {
      throw new Error(`${prefix}.capability_contract is unknown: ${String(capabilityContract)}`);
    }
    const slot = {
      slot_id: slotId,
      capability_contract: capabilityContract,
    };
    if (item.label !== undefined) {
      slot.label = canonicalText(item.label, `${prefix}.label`, 80);
    }
    if (item.description !== undefined) {
      slot.description = canonicalText(item.description, `${prefix}.description`, 200);
    }
    if (item.required !== undefined) {
      if (typeof item.required !== 'boolean') {
        throw new Error(`${prefix}.required must be a boolean`);
      }
      slot.required = item.required;
    }
    if (item.local_only !== undefined) {
      if (typeof item.local_only !== 'boolean') {
        throw new Error(`${prefix}.local_only must be a boolean`);
      }
      slot.local_only = item.local_only;
    }
    if (item.allowed_routes !== undefined) {
      if (!Array.isArray(item.allowed_routes) || item.allowed_routes.length === 0) {
        throw new Error(`${prefix}.allowed_routes must be a non-empty array`);
      }
      const routeSeen = new Set();
      const routes = [];
      for (const route of item.allowed_routes) {
        if (typeof route !== 'string' || !SUPPORTED_AI_SLOT_ROUTES.includes(route)) {
          throw new Error(`${prefix}.allowed_routes contains unsupported route: ${String(route)}`);
        }
        if (routeSeen.has(route)) {
          throw new Error(`${prefix}.allowed_routes contains duplicate route: ${route}`);
        }
        routeSeen.add(route);
        routes.push(route);
      }
      if (slot.local_only === true && routes.some((route) => route !== 'local')) {
        throw new Error(`${prefix} declares local_only: true and cannot include non-local routes in allowed_routes`);
      }
      slot.allowed_routes = Object.freeze(routes);
    }
    out.push(Object.freeze(slot));
  }
  return Object.freeze(out);
}

export function deriveCapabilityContractRefs(aiSlots) {
  return Object.freeze([...new Set((aiSlots || []).map((slot) => slot.capability_contract))]);
}

export function validateRemoteAccessRoute(route, index) {
  const prefix = `nimi.app.yaml remote_access.routes[${index}]`;
  if (!isPlainObject(route)) {
    throw new Error(`${prefix} must be an object`);
  }
  for (const key of Object.keys(route)) {
    if (!['path', 'methods', 'kind'].includes(key)) {
      throw new Error(`${prefix} contains unsupported field: ${key}`);
    }
  }
  const routePath = route.path;
  validateTunnelRoutePath(routePath, prefix);
  const kind = route.kind ?? 'http';
  if (!SUPPORTED_TUNNEL_ROUTE_KINDS.includes(kind)) {
    throw new Error(`${prefix}.kind must be http or websocket`);
  }

  let methods;
  if (route.methods !== undefined) {
    if (kind === 'websocket') {
      throw new Error(`${prefix}.methods is not allowed for websocket routes`);
    }
    if (!Array.isArray(route.methods) || route.methods.length === 0) {
      throw new Error(`${prefix}.methods must be a non-empty array of HTTP methods`);
    }
    const seenMethods = new Set();
    methods = [];
    for (const method of route.methods) {
      if (typeof method !== 'string' || !SUPPORTED_TUNNEL_HTTP_METHODS.includes(method)) {
        throw new Error(`${prefix}.methods contains unsupported HTTP method: ${String(method)}`);
      }
      if (seenMethods.has(method)) {
        throw new Error(`${prefix}.methods contains duplicate method: ${method}`);
      }
      seenMethods.add(method);
      methods.push(method);
    }
  } else if (kind === 'http') {
    throw new Error(`${prefix}.methods is required and must be a non-empty array for http routes`);
  }

  return Object.freeze({
    path: routePath,
    ...(methods ? { methods: Object.freeze(methods) } : {}),
    kind,
  });
}

export function validateRemoteAccess(raw, appAccess = []) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw new Error('nimi.app.yaml remote_access must be an object');
  }
  if (Object.hasOwn(raw, 'wake_on_demand')) {
    throw new Error('nimi.app.yaml remote_access.wake_on_demand is retired; PC Home owns per-installation remote wake policy');
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'mode' && key !== 'routes') {
      throw new Error(`nimi.app.yaml remote_access contains unsupported field: ${key}`);
    }
  }
  const mode = raw.mode ?? 'direct';
  if (!SUPPORTED_REMOTE_ACCESS_MODES.includes(mode)) {
    throw new Error(`nimi.app.yaml remote_access.mode is unsupported: ${String(mode)}`);
  }
  if (mode === 'direct') {
    if (raw.routes !== undefined && (!Array.isArray(raw.routes) || raw.routes.length > 0)) {
      throw new Error('nimi.app.yaml remote_access with mode direct must not declare tunnel routes');
    }
    return Object.freeze({ mode: 'direct' });
  }
  if (!Array.isArray(appAccess) || !appAccess.includes('remote.tunnel')) {
    throw new Error('nimi.app.yaml remote_access.mode pc-app-tunnel requires remote.tunnel in app_access');
  }
  if (!Array.isArray(raw.routes) || raw.routes.length === 0) {
    throw new Error('nimi.app.yaml remote_access.routes must be a non-empty allowlist when mode is pc-app-tunnel');
  }
  if (raw.routes.length > MAX_TUNNEL_ROUTES) {
    throw new Error(`nimi.app.yaml remote_access.routes exceeds maximum of ${MAX_TUNNEL_ROUTES} routes`);
  }
  const seenKeys = new Set();
  const routes = raw.routes.map((entry, index) => {
    const validated = validateRemoteAccessRoute(entry, index);
    const dedupeKey = `${validated.kind}:${validated.path}`;
    if (seenKeys.has(dedupeKey)) {
      throw new Error(`nimi.app.yaml remote_access.routes contains duplicate route: ${validated.path} (${validated.kind})`);
    }
    seenKeys.add(dedupeKey);
    return validated;
  });
  return Object.freeze({ mode: 'pc-app-tunnel', routes: Object.freeze(routes) });
}

export function validateStoragePolicy(raw, label = 'nimi.app.yaml storage_policy') {
  if (!isPlainObject(raw)) {
    throw new Error(`${label} must be an object`);
  }
  if (raw.kind === 'nimi-mediated-default') {
    for (const key of Object.keys(raw)) {
      if (key !== 'kind') throw new Error(`${label} contains unsupported field: ${key}`);
    }
    return Object.freeze({ kind: 'nimi-mediated-default' });
  }
  if (raw.kind !== 'app-owned-os-storage') {
    throw new Error(`${label}.kind is unsupported: ${String(raw.kind)}`);
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'kind' && key !== 'os_storage_disclosure') {
      throw new Error(`${label} contains unsupported field: ${key}`);
    }
  }
  if (!Array.isArray(raw.os_storage_disclosure) || raw.os_storage_disclosure.length === 0 || raw.os_storage_disclosure.length > 40) {
    throw new Error(`${label}.os_storage_disclosure must be a non-empty array (1..40 entries)`);
  }
  const disclosure = raw.os_storage_disclosure.map((entry, index) => {
    const itemLabel = `${label}.os_storage_disclosure[${index}]`;
    if (!isPlainObject(entry)) throw new Error(`${itemLabel} must be an object`);
    for (const key of Object.keys(entry)) {
      if (!['path_pattern', 'purpose', 'expected_size_band'].includes(key)) {
        throw new Error(`${itemLabel} contains unsupported field: ${key}`);
      }
    }
    return Object.freeze({
      path_pattern: canonicalText(entry.path_pattern, `${itemLabel}.path_pattern`, 500),
      purpose: canonicalText(entry.purpose, `${itemLabel}.purpose`, 500),
      expected_size_band: canonicalText(entry.expected_size_band, `${itemLabel}.expected_size_band`, 500),
    });
  });
  return Object.freeze({
    kind: 'app-owned-os-storage',
    os_storage_disclosure: Object.freeze(disclosure),
  });
}

export function validateEmbodimentFormats(value, appAccess, carriers) {
  if (value === undefined && !appAccess.includes('agent.embodiment')) return;
  if (!Array.isArray(value) || !value.length || value.length !== new Set(value).size
      || value.some(format => !['vrm', 'vrma', 'live2d', 'image', 'self', 'glb'].includes(format))
      || (value.includes('vrma') && !value.includes('vrm'))) {
    throw new Error('embodiment_formats requires distinct supported formats. VRMA requires VRM.');
  }
  if (!appAccess.includes('agent.embodiment') || !carriers.some(c => c === 'native' || c === 'managed-web')) {
    throw new Error('embodiment_formats requires agent.embodiment and a Desktop carrier');
  }
}

export function validatePartnerChatReceiver(value, appAccess, carriers) {
  if (value === undefined) return;
  if (typeof value !== 'boolean') throw new Error('accepts_partner_chat must be a boolean');
  if (value && (!carriers.includes('native') || !['agent.local', 'agent.companion', 'app.activity'].every(domain => appAccess.includes(domain)))) {
    throw new Error('A partner chat receiver requires native, agent.local, agent.companion and app.activity');
  }
}

export function validatePcWorkHandoffReceiver(value, appAccess, carriers) {
  if (value === undefined) return;
  if (typeof value !== 'boolean') throw new Error('accepts_pc_work_handoff must be a boolean');
  if (value && !carriers.some(carrier => carrier === 'native' || carrier === 'managed-web')) {
    throw new Error('A PC work handoff receiver requires an installable Desktop carrier');
  }
  if (value && !appAccess.includes('agent.body.pc')) {
    throw new Error('A PC work handoff receiver must declare agent.body.pc in app_access');
  }
}

export function validateCrossOriginIsolation(value, carriers) {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new Error('nimi.app.yaml cross_origin_isolation must be a boolean');
  }
  if (value && !carriers.some((carrier) => carrier === 'managed-web' || carrier === 'web')) {
    throw new Error('nimi.app.yaml cross_origin_isolation: true requires a managed-web or web carrier');
  }
  return value;
}

export function validateBuildSection(raw, carriers) {
  const hasNative = carriers.includes('native');
  const hasManagedWeb = carriers.includes('managed-web');
  const hasWeb = carriers.includes('web');
  if (raw === undefined) {
    return Object.freeze({
      output_dir: DEFAULT_BUILD_OUTPUT_DIR,
      build_command: undefined,
      test_command: undefined,
      targets: undefined,
    });
  }
  if (!isPlainObject(raw)) {
    throw new Error('nimi.app.yaml build must be an object');
  }
  const allowedKeys = new Set(['output_dir', 'build_command', 'test_command', 'targets']);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`nimi.app.yaml build contains unsupported field: ${key}`);
    }
  }
  const outputDir = raw.output_dir === undefined
    ? DEFAULT_BUILD_OUTPUT_DIR
    : canonicalRelativePath(raw.output_dir, 'nimi.app.yaml build.output_dir');
  const buildCommand = raw.build_command === undefined
    ? undefined
    : canonicalOwnerCommand(raw.build_command, 'nimi.app.yaml build.build_command');
  const testCommand = raw.test_command === undefined
    ? undefined
    : canonicalOwnerCommand(raw.test_command, 'nimi.app.yaml build.test_command');

  let targets;
  if (raw.targets !== undefined) {
    if (!hasNative && !hasManagedWeb && !hasWeb) {
      throw new Error('nimi.app.yaml build.targets is allowed only when carriers includes native, managed-web, or web');
    }
    if (!isPlainObject(raw.targets) || Object.keys(raw.targets).length === 0) {
      throw new Error('nimi.app.yaml build.targets must be a non-empty target map');
    }
    const allowedTargetIds = new Set([
      ...(hasNative ? NATIVE_TARGET_IDS : []),
      ...(hasManagedWeb ? ['desktop-universal'] : []),
      ...(hasWeb ? ['web'] : []),
    ]);
    const normalizedTargets = {};
    for (const [targetId, targetConfig] of Object.entries(raw.targets)) {
      if (!allowedTargetIds.has(targetId)) {
        throw new Error(`nimi.app.yaml build.targets declares unsupported target: ${targetId}`);
      }
      if (!isPlainObject(targetConfig)) {
        throw new Error(`nimi.app.yaml build.targets.${targetId} must be an object`);
      }
      for (const key of Object.keys(targetConfig)) {
        if (!['payload_path', 'runtime_entry', 'build_command'].includes(key)) {
          throw new Error(`nimi.app.yaml build.targets.${targetId} contains unsupported field: ${key}`);
        }
      }
      const isWebLikeTarget = targetId === 'web' || targetId === 'desktop-universal';
      const payloadPath = targetConfig.payload_path !== undefined
        ? canonicalRelativePath(targetConfig.payload_path, `nimi.app.yaml build.targets.${targetId}.payload_path`)
        : (isWebLikeTarget ? outputDir : canonicalRelativePath(targetConfig.payload_path, `nimi.app.yaml build.targets.${targetId}.payload_path`));
      const runtimeEntry = targetConfig.runtime_entry !== undefined
        ? canonicalRelativePath(targetConfig.runtime_entry, `nimi.app.yaml build.targets.${targetId}.runtime_entry`)
        : (isWebLikeTarget ? 'payload/index.html' : canonicalRelativePath(targetConfig.runtime_entry, `nimi.app.yaml build.targets.${targetId}.runtime_entry`));
      if (!runtimeEntry.startsWith('payload/')) {
        throw new Error(`nimi.app.yaml build.targets.${targetId}.runtime_entry must resolve inside payload/`);
      }
      const targetBuildCommand = targetConfig.build_command === undefined
        ? undefined
        : canonicalOwnerCommand(targetConfig.build_command, `nimi.app.yaml build.targets.${targetId}.build_command`);
      normalizedTargets[targetId] = Object.freeze({
        ...(CURRENT_APP_TARGETS[targetId] || {}),
        payload_path: payloadPath,
        runtime_entry: runtimeEntry,
        ...(targetBuildCommand ? { build_command: targetBuildCommand } : {}),
      });
    }
    targets = Object.freeze(normalizedTargets);
  }
  return Object.freeze({
    output_dir: outputDir,
    build_command: buildCommand,
    test_command: testCommand,
    targets,
  });
}

export function validateMetadataSection(raw) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw new Error('nimi.app.yaml metadata must be an object');
  }
  if (Object.hasOwn(raw, 'readme')) {
    throw new Error('metadata.readme is not supported; put the canonical English user introduction in root NIMI_APP.md');
  }
  if (Object.hasOwn(raw, 'summary')) {
    throw new Error('metadata.summary is retired in schema_version 2; declare locales.en.summary instead');
  }
  const allowed = new Set(['icon', 'release_notes', 'author', 'homepage_url', 'support_url', 'storefront']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      throw new Error(`nimi.app.yaml metadata contains unsupported field: ${key}`);
    }
  }
  if (raw.storefront !== undefined && (!isPlainObject(raw.storefront) || raw.storefront.schema_version !== 2)) {
    throw new Error('nimi.app.yaml metadata.storefront requires schema_version: 2 (Storefront v1 is retired)');
  }
  return raw;
}

export function parseAppManifestV2(source, options = {}) {
  let rawText = null;
  let document;
  if (typeof source === 'string') {
    rawText = source;
    try {
      document = parseYaml(source);
    } catch (error) {
      throw new Error(`Submitted manifest YAML cannot be parsed: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    document = source;
  }
  if (!isPlainObject(document)) {
    throw new Error('nimi.app.yaml must contain a YAML mapping');
  }

  for (const [field, errorMessage] of Object.entries(RETIRED_TOP_LEVEL_FIELD_ERRORS)) {
    if (Object.hasOwn(document, field)) {
      throw new Error(errorMessage);
    }
  }
  if (document.schema_version !== MANIFEST_SCHEMA_VERSION) {
    throw new Error(`nimi.app.yaml requires schema_version: 2 (found ${String(document.schema_version ?? 'missing')})`);
  }
  for (const key of Object.keys(document)) {
    if (!ALLOWED_TOP_LEVEL_FIELDS.has(key)) {
      throw new Error(`nimi.app.yaml contains unsupported field: ${key}`);
    }
  }

  const appId = typeof document.app_id === 'string' ? document.app_id : '';
  if (!isAppId(appId)) {
    throw new Error('nimi.app.yaml requires a canonical dotted app_id');
  }
  const profile = document.profile === undefined ? 'standalone' : document.profile;
  if (profile !== 'standalone') {
    throw new Error(`nimi.app.yaml profile must be standalone (found ${String(profile)})`);
  }
  const manifestRole = document.manifest_role === undefined ? 'submitted-input' : document.manifest_role;
  if (manifestRole !== 'submitted-input') {
    throw new Error('nimi.app.yaml manifest_role must be submitted-input');
  }

  const carriers = validateCarriers(document.carriers);
  const locales = validateLocales(document.locales, { requireSummary: options.requireSummary === true });
  const surfaceTone = document.surface_tone === undefined ? 'auto' : document.surface_tone;
  if (!SUPPORTED_SURFACE_TONES.includes(surfaceTone)) {
    throw new Error(`nimi.app.yaml surface_tone must be light, dark, or auto (found ${String(surfaceTone)})`);
  }
  const accessMode = document.access_mode === undefined ? 'auth-required' : document.access_mode;
  if (!SUPPORTED_ACCESS_MODES.includes(accessMode)) {
    throw new Error(`nimi.app.yaml access_mode must be auth-required or guest-preview (found ${String(accessMode)})`);
  }
  const routingMode = document.routing_mode === undefined ? undefined : document.routing_mode;
  if (routingMode !== undefined && !SUPPORTED_ROUTING_MODES.includes(routingMode)) {
    throw new Error(`nimi.app.yaml routing_mode must be spa or static-pages (found ${String(routingMode)})`);
  }
  const crossOriginIsolation = validateCrossOriginIsolation(document.cross_origin_isolation, carriers);
  const hosted = Object.hasOwn(document, 'public_slug') ? hostedWebIdentity(appId, document.public_slug) : null;

  if (!Object.hasOwn(document, 'app_access')) {
    throw new Error('Submitted manifest app_access declaration is required');
  }
  const appAccess = Object.freeze(normalizeAppAccessItems(document.app_access));
  validateEmbodimentFormats(document.embodiment_formats, appAccess, carriers);
  validatePcWorkHandoffReceiver(document.accepts_pc_work_handoff, appAccess, carriers);
  validatePartnerChatReceiver(document.accepts_partner_chat, appAccess, carriers);
  const aiSlots = validateAiSlots(document.ai_slots);
  const capabilityContractRefs = deriveCapabilityContractRefs(aiSlots);
  const remoteAccess = validateRemoteAccess(document.remote_access, appAccess);
  const storagePolicy = validateStoragePolicy(document.storage_policy);
  const build = validateBuildSection(document.build, carriers);
  const desktop = validateManifestDesktop(document.desktop, 'nimi.app.yaml desktop', rawText);
  const metadata = validateMetadataSection(document.metadata);

  let safetyProfile;
  if (document[SAFETY_PROFILE_FIELD] !== undefined) {
    try {
      safetyProfile = normalizeSafetyProfile(document[SAFETY_PROFILE_FIELD]);
    } catch (error) {
      throw new Error(`nimi.app.yaml ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  const hasManagedWeb = carriers.includes('managed-web');
  const hasNative = carriers.includes('native');
  const hasWeb = carriers.includes('web');
  const hasMobile = carriers.includes('mobile');
  if (hasManagedWeb && !hasNative && storagePolicy.kind !== 'nimi-mediated-default') {
    throw new Error('managed-web Apps must declare storage_policy.kind: nimi-mediated-default (use carrier native for app-owned-os-storage)');
  }

  const publishesStorefront = metadata?.storefront?.schema_version === 2 && Boolean(metadata.storefront.media);

  return Object.freeze({
    schema_version: MANIFEST_SCHEMA_VERSION,
    app_id: appId,
    profile,
    manifest_role: manifestRole,
    carriers,
    locales,
    display_name: locales.en.display_name,
    summary: locales.en.summary,
    surface_tone: surfaceTone,
    access_mode: accessMode,
    public_slug: hosted?.slug,
    routing_mode: routingMode,
    cross_origin_isolation: crossOriginIsolation,
    app_access: appAccess,
    ...(document.embodiment_formats ? { embodiment_formats: Object.freeze([...document.embodiment_formats]) } : {}),
    ...(document.accepts_pc_work_handoff === true ? { accepts_pc_work_handoff: true } : {}),
    ...(document.accepts_partner_chat === true ? { accepts_partner_chat: true } : {}),
    ai_slots: aiSlots,
    capability_contract_refs: capabilityContractRefs,
    remote_access: remoteAccess,
    storage_policy: storagePolicy,
    build,
    desktop,
    metadata,
    safety_profile: safetyProfile,
    local_development: document.local_development,
    hasManagedWeb,
    hasNative,
    hasWeb,
    hasMobile,
    hasDesktopCarrier: hasManagedWeb || hasNative,
    isManagedWebOnly: hasManagedWeb && !hasNative,
    publishesStorefront,
  });
}

export function resolveBuildTargetsFromManifest(manifest, packageJson = {}) {
  const targets = {};
  const outputDir = manifest.build?.output_dir || DEFAULT_BUILD_OUTPUT_DIR;
  const declaredTargets = manifest.build?.targets || {};
  if (manifest.hasManagedWeb) {
    const declaredManaged = declaredTargets['desktop-universal'];
    targets['desktop-universal'] = Object.freeze({
      os: 'any',
      arch: 'any',
      build_command: declaredManaged?.build_command || manifest.build?.build_command || 'pnpm run build',
      payload_path: declaredManaged?.payload_path || outputDir,
      runtime_entry: declaredManaged?.runtime_entry || 'payload/index.html',
    });
  }
  if (manifest.hasNative) {
    const declaredNativeEntries = Object.entries(declaredTargets).filter(([targetId]) => NATIVE_TARGET_IDS.includes(targetId));
    if (declaredNativeEntries.length > 0) {
      for (const [targetId, config] of declaredNativeEntries) {
        targets[targetId] = Object.freeze({
          ...config,
          build_command: config.build_command || manifest.build.build_command || 'pnpm run build:electron:production',
        });
      }
    } else {
      const cargoName = cargoPackageNameFromNpmPackageName(packageJson.name || manifest.app_id);
      const defaultNativeBuild = manifest.build?.build_command || 'pnpm run build:electron:production';
      targets['windows-x86_64'] = Object.freeze({
        os: 'windows',
        arch: 'x86_64',
        build_command: defaultNativeBuild,
        payload_path: `dist-electron-package/${cargoName}-win32-x64`,
        runtime_entry: `payload/${cargoName}.exe`,
      });
      targets['macos-aarch64'] = Object.freeze({
        os: 'macos',
        arch: 'arm64',
        build_command: defaultNativeBuild,
        payload_path: `dist-electron-package/${cargoName}-darwin-arm64`,
        runtime_entry: `payload/${cargoName}.app/Contents/MacOS/${cargoName}`,
      });
    }
  }
  if (manifest.hasWeb) {
    const declaredWeb = declaredTargets.web;
    targets.web = Object.freeze({
      build_command: declaredWeb?.build_command || manifest.build?.build_command || 'pnpm run build',
      payload_path: declaredWeb?.payload_path || outputDir,
      runtime_entry: declaredWeb?.runtime_entry || 'payload/index.html',
    });
  }
  return Object.freeze(targets);
}

export function resolveTestCommandFromManifest(manifest, packageJson = {}) {
  if (manifest.build?.test_command) return manifest.build.test_command;
  const scripts = packageJson?.scripts || {};
  if (typeof scripts['test:app'] === 'string' && scripts['test:app'].trim() && !/\bnimi-app\s+test\b/u.test(scripts['test:app'])) {
    return 'pnpm run test:app';
  }
  if (typeof scripts.test === 'string' && scripts.test.trim() && !/\bnimi-app\s+test\b/u.test(scripts.test)) {
    return 'pnpm run test';
  }
  if (manifest.hasNative) {
    return null;
  }
  return 'pnpm run test:app';
}

export function projectShellBootstrapAiSlots(aiSlots = []) {
  return aiSlots.map((slot) => ({
    slotId: slot.slot_id,
    capabilityContract: slot.capability_contract,
    ...(slot.label !== undefined ? { label: slot.label } : {}),
    ...(slot.description !== undefined ? { description: slot.description } : {}),
    ...(slot.required !== undefined ? { required: slot.required } : {}),
    ...(slot.local_only !== undefined ? { localOnly: slot.local_only } : {}),
    ...(slot.allowed_routes !== undefined ? { allowedRoutes: [...slot.allowed_routes] } : {}),
  }));
}

export function projectShellBootstrapRemoteAccess(remoteAccess) {
  if (remoteAccess?.mode === 'pc-app-tunnel') {
    return {
      mode: 'pc-app-tunnel',
      routes: (remoteAccess.routes || []).map((route) => ({
        path: route.path,
        ...(route.methods ? { methods: [...route.methods] } : {}),
        kind: route.kind ?? 'http',
      })),
    };
  }
  return { mode: 'direct' };
}

function extractOptionalBootstrapText(value, maxChars) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value || trimmed.includes('\0') || /[\r\n]/u.test(trimmed) || [...trimmed].length > maxChars) {
    return undefined;
  }
  return trimmed;
}

function extractOptionalBootstrapHighlights(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out = [];
  for (const item of raw) {
    if (out.length >= 4) break;
    if (!isPlainObject(item)) continue;
    const title = extractOptionalBootstrapText(item.title, 80);
    if (!title) continue;
    const description = extractOptionalBootstrapText(item.description, 200);
    out.push(description ? { title, description } : { title });
  }
  return out.length > 0 ? out : undefined;
}

function projectBootstrapDisplay(entry, storefront, extras = {}) {
  const tagline = extractOptionalBootstrapText(extras.tagline ?? storefront?.tagline, 120);
  const description = extras.description
    ?? (typeof entry.summary === 'string' && entry.summary.trim() ? entry.summary : undefined);
  const highlights = extractOptionalBootstrapHighlights(extras.highlights ?? storefront?.highlights);
  return {
    displayName: entry.display_name,
    ...(tagline ? { tagline } : {}),
    ...(description ? { description } : {}),
    ...(highlights ? { highlights } : {}),
  };
}

export function projectShellBootstrapFromManifest(manifest, extras = {}) {
  const storefront = manifest.metadata?.storefront?.locales;
  const zhKey = manifest.locales?.zh ? 'zh' : Object.keys(manifest.locales ?? {}).find((key) => key.toLowerCase() === 'zh-cn');
  return {
    appId: manifest.app_id,
    ...(extras.slug ?? manifest.public_slug ? { slug: extras.slug ?? manifest.public_slug } : {}),
    ...projectBootstrapDisplay(manifest, storefront?.en, extras),
    ...(zhKey ? { locales: { zh: projectBootstrapDisplay(manifest.locales[zhKey], storefront?.[zhKey]) } } : {}),
    ...(extras.iconUrl ? { iconUrl: extras.iconUrl } : {}),
    ...(extras.introductionUrl ? { introductionUrl: extras.introductionUrl } : {}),
    ...(extras.clientId ? { clientId: extras.clientId } : {}),
    ...(extras.sourceRevision !== undefined ? { sourceRevision: extras.sourceRevision } : {}),
    ...(extras.officialWebBaseUrl ? { officialWebBaseUrl: extras.officialWebBaseUrl } : {}),
    ...(extras.realmEnvironmentId ? { realmEnvironmentId: extras.realmEnvironmentId } : {}),
    ...(extras.realmBaseUrl ? { realmBaseUrl: extras.realmBaseUrl } : {}),
    ...(extras.redirectUri ? { redirectUri: extras.redirectUri } : {}),
    ...(extras.credentialMode ? { credentialMode: extras.credentialMode } : {}),
    ...(extras.localDev !== undefined ? { localDev: extras.localDev } : {}),
    accessMode: manifest.access_mode,
    surfaceTone: manifest.surface_tone,
    aiSlots: projectShellBootstrapAiSlots(manifest.ai_slots),
    remoteAccess: projectShellBootstrapRemoteAccess(manifest.remote_access),
    ...(extras.previewSandboxUrl ? { previewSandboxUrl: extras.previewSandboxUrl } : {}),
    ...(extras.carrier ? { carrier: extras.carrier } : {}),
    ...(extras.shellVersion ? { shellVersion: extras.shellVersion } : {}),
  };
}

export function projectPackagedRuntimeDeclaration(manifest, version) {
  return {
    schema_version: MANIFEST_SCHEMA_VERSION,
    app_id: manifest.app_id,
    version,
    carriers: [...manifest.carriers],
    locales: Object.fromEntries(
      Object.entries(manifest.locales).map(([lang, entry]) => [
        lang,
        { display_name: entry.display_name, summary: entry.summary },
      ]),
    ),
    display_name: manifest.display_name,
    surface_tone: manifest.surface_tone,
    access_mode: manifest.access_mode,
    ...(manifest.cross_origin_isolation === true ? { cross_origin_isolation: true } : {}),
    app_access: [...manifest.app_access],
    ...(manifest.embodiment_formats ? { embodiment_formats: [...manifest.embodiment_formats] } : {}),
    ...(manifest.accepts_pc_work_handoff ? { accepts_pc_work_handoff: true } : {}),
    ...(manifest.accepts_partner_chat ? { accepts_partner_chat: true } : {}),
    ai_slots: manifest.ai_slots.map((slot) => ({
      slot_id: slot.slot_id,
      capability_contract: slot.capability_contract,
      ...(slot.label !== undefined ? { label: slot.label } : {}),
      ...(slot.description !== undefined ? { description: slot.description } : {}),
      ...(slot.required !== undefined ? { required: slot.required } : {}),
      ...(slot.local_only !== undefined ? { local_only: slot.local_only } : {}),
      ...(slot.allowed_routes !== undefined ? { allowed_routes: [...slot.allowed_routes] } : {}),
    })),
    capability_contract_refs: [...manifest.capability_contract_refs],
    ...(manifest.remote_access !== undefined ? {
      remote_access: manifest.remote_access.mode === 'pc-app-tunnel'
        ? {
            mode: 'pc-app-tunnel',
            routes: manifest.remote_access.routes.map((route) => ({
              path: route.path,
              ...(route.methods ? { methods: [...route.methods] } : {}),
              kind: route.kind ?? 'http',
            })),
          }
        : { mode: 'direct' },
    } : {}),
    storage_policy: manifest.storage_policy.kind === 'app-owned-os-storage'
      ? {
          kind: 'app-owned-os-storage',
          os_storage_disclosure: manifest.storage_policy.os_storage_disclosure.map((item) => ({ ...item })),
        }
      : { kind: 'nimi-mediated-default' },
    ...(manifest.safety_profile !== undefined ? { [SAFETY_PROFILE_FIELD]: manifest.safety_profile } : {}),
    ...(manifest.desktop !== undefined ? { desktop: manifest.desktop } : {}),
  };
}

export function assertNoForbiddenIntroductionFiles(root) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root)) {
    if (/^nimi_app\.en\.md$/iu.test(entry)) {
      throw new Error('NIMI_APP.en.md is strictly forbidden; root NIMI_APP.md is always the canonical English (en) introduction');
    }
    const peer = /^NIMI_APP\.([^/\\]+)\.md$/u.exec(entry);
    if (peer) {
      const lang = peer[1];
      if (lang.toLowerCase() === 'en') {
        throw new Error('NIMI_APP.en.md is strictly forbidden; root NIMI_APP.md is always the canonical English (en) introduction');
      }
      if (lang.length > 16 || !STOREFRONT_LOCALE_PATTERN.test(lang)) {
        throw new Error(`Invalid localized introduction filename: ${entry}`);
      }
    }
  }
}

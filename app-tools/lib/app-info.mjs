// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-043a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042d
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { normalizeAppAccessItems } from './app-access-declaration.mjs';
import { readAppIcon, validateAppIcon } from './app-icons.mjs';
export { validateAppIcon } from './app-icons.mjs';
import {
  SEMVER_PATTERN,
  SUPPORTED_ACCESS_MODES,
  SUPPORTED_SURFACE_TONES,
  assertNoForbiddenIntroductionFiles,
  deriveCapabilityContractRefs,
  parseAppManifestV2,
  validateAiSlots,
  validateCarriers,
  validateRemoteAccess,
  validateEmbodimentFormats,
  validatePcWorkHandoffReceiver,
  validatePartnerChatReceiver,
} from './app-manifest-v2.mjs';
import { readAppResource as resource } from './app-resources.mjs';
import { SAFETY_PROFILE_FIELD, normalizeSafetyProfile } from './app-safety-profile.mjs';
import { CANONICAL_CAPABILITY_IDS } from './canonical-capability-ids.generated.mjs';
import { STOREFRONT_LOCALE_PATTERN } from './storefront-media.mjs';
import { packageLocalizationFromSource } from './storefront-source.mjs';

export const APP_INFO_MAX_BYTES = 1024 * 1024;
export const APP_INTRODUCTION_FILE = 'NIMI_APP.md';
export const APP_INFO_FIELDS = Object.freeze([
  'format',
  'app_id',
  'version',
  'target_id',
  'display_name',
  'summary',
  'icon',
  'readme_markdown',
  'release_notes_markdown',
  'license',
  'carriers',
  'surface_tone',
  'access_mode',
  'app_access',
  'accepts_pc_work_handoff',
  'accepts_partner_chat',
  'embodiment_formats',
  'ai_slots',
  'capability_contract_refs',
  'remote_access',
  'storage_policy',
  'author',
  'homepage_url',
  'support_url',
  SAFETY_PROFILE_FIELD,
  'localization',
]);

export const APP_INFO_DECLARATION_FIELDS = Object.freeze([
  'app_id',
  'display_name',
  'version',
  'carriers',
  'surface_tone',
  'access_mode',
  'app_access',
  'accepts_pc_work_handoff',
  'accepts_partner_chat',
  'embodiment_formats',
  'ai_slots',
  'capability_contract_refs',
  'remote_access',
  'storage_policy',
  SAFETY_PROFILE_FIELD,
]);

function text(value, label, max, multiline = false) {
  if (
    typeof value !== 'string'
    || !value.trim()
    || value.includes('\0')
    || (!multiline && (value !== value.trim() || /[\r\n]/u.test(value)))
    || (multiline ? Buffer.byteLength(value) : [...value].length) > max
  ) {
    throw new Error(`App info ${label} must be nonempty and at most ${max} ${multiline ? 'bytes' : 'characters'}`);
  }
  return value;
}

function refs(value, label) {
  if (!Array.isArray(value) || new Set(value).size !== value.length) {
    throw new Error(`App info ${label} must be an explicit unique list (empty is allowed)`);
  }
  const entries = value.map((item) => text(item, label, 200));
  if (label === 'capability_contract_refs') {
    for (const entry of entries) {
      if (!CANONICAL_CAPABILITY_IDS.includes(entry)) {
        throw new Error(`App info ${label} contains unknown CapabilityContract: ${entry}`);
      }
    }
  }
  return entries;
}

function storage(value) {
  if (!value || !['nimi-mediated-default', 'app-owned-os-storage'].includes(value.kind)) {
    throw new Error('App info storage_policy must declare its storage kind');
  }
  const disclosure = value.os_storage_disclosure;
  if (value.kind === 'nimi-mediated-default') {
    if (disclosure !== undefined && disclosure !== null) {
      throw new Error('Mediated storage must not declare OS storage');
    }
    return { kind: value.kind, os_storage_disclosure: null };
  }
  if (!Array.isArray(disclosure) || disclosure.length === 0 || disclosure.length > 40) {
    throw new Error('App-owned OS storage needs its path/purpose/size disclosure');
  }
  return {
    kind: value.kind,
    os_storage_disclosure: disclosure.map((item) => ({
      path_pattern: text(item.path_pattern, 'storage path', 500),
      purpose: text(item.purpose, 'storage purpose', 500),
      expected_size_band: text(item.expected_size_band, 'storage size', 500),
    })),
  };
}

function https(value, field) {
  if (value === undefined || value === '') return '';
  text(value, field, 2048);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`App info ${field} must be a valid HTTPS URL without credentials`);
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    throw new Error(`App info ${field} must be HTTPS without credentials`);
  }
  return value;
}

function safetyProfile(value, label) {
  if (value === undefined) return undefined;
  const normalized = normalizeSafetyProfile(value);
  if (JSON.stringify(normalized) !== JSON.stringify(value)) {
    throw new Error(`${label} safety_profile is not canonical`);
  }
  return normalized;
}

function validLocale(value, label) {
  if (typeof value !== 'string' || value.length > 16 || !STOREFRONT_LOCALE_PATTERN.test(value)) {
    throw new Error(`${label} must be a valid locale tag (e.g. en, zh)`);
  }
  return value;
}

function validateAppLocalization(value) {
  if (
    !value
    || typeof value !== 'object'
    || Array.isArray(value)
    || Object.keys(value).some((key) => !['default_locale', 'locales'].includes(key))
  ) {
    throw new Error('App info localization has invalid fields');
  }
  const defaultLocale = validLocale(value.default_locale, 'localization.default_locale');
  if (defaultLocale !== 'en') {
    throw new Error('App info localization.default_locale must be en');
  }
  if (!value.locales || typeof value.locales !== 'object' || Array.isArray(value.locales)) {
    throw new Error('App info localization.locales must be a language map');
  }
  const entries = Object.entries(value.locales);
  if (entries.length < 1 || entries.length > 16) {
    throw new Error('App info localization needs 1–16 locales');
  }
  if (!Object.hasOwn(value.locales, 'en')) {
    throw new Error('App info localization.locales must include en');
  }
  for (const [lang, entry] of entries) {
    validLocale(lang, 'localization.locales key');
    if (
      !entry
      || typeof entry !== 'object'
      || Array.isArray(entry)
      || Object.keys(entry).some((key) => !['display_name', 'summary', 'introduction_markdown'].includes(key))
    ) {
      throw new Error(`App info localization.locales.${lang} has invalid fields`);
    }
    text(entry.display_name, `localization.locales.${lang}.display_name`, 120);
    text(entry.summary, `localization.locales.${lang}.summary`, 280);
    if (lang === 'en' || entry.introduction_markdown !== undefined) {
      text(entry.introduction_markdown, `localization.locales.${lang}.introduction_markdown`, 96 * 1024, true);
    }
  }
}

export function validateAppInfo(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) {
    throw new Error('Unsupported App info format');
  }
  for (const key of Object.keys(info)) {
    if (!APP_INFO_FIELDS.includes(key)) {
      throw new Error(`App info contains unsupported field: ${key}`);
    }
  }
  if (info.format !== 'nimi.app-info/v1') {
    throw new Error('Unsupported App info format');
  }
  for (const key of ['app_id', 'version', 'target_id']) text(info[key], key, 200);
  text(info.display_name, 'display_name', 120);
  text(info.summary, 'summary', 280);
  if (info.icon?.media_type !== 'image/png' || typeof info.icon.data_base64 !== 'string') {
    throw new Error('App info icon must declare PNG bytes');
  }
  const icon = Buffer.from(info.icon.data_base64, 'base64');
  if (icon.toString('base64') !== info.icon.data_base64) {
    throw new Error('App icon base64 is not canonical');
  }
  validateAppIcon(icon);
  text(info.readme_markdown, 'App introduction', 96 * 1024, true);
  if (info.release_notes_markdown !== undefined && info.release_notes_markdown !== '') {
    text(info.release_notes_markdown, 'release notes', 32 * 1024, true);
  }
  text(info.license?.identifier, 'license identifier', 200);
  text(info.license?.text, 'license text', 128 * 1024, true);
  validateCarriers(info.carriers);
  if (!SUPPORTED_SURFACE_TONES.includes(info.surface_tone)) {
    throw new Error(`App info surface_tone is invalid: ${String(info.surface_tone)}`);
  }
  if (!SUPPORTED_ACCESS_MODES.includes(info.access_mode)) {
    throw new Error(`App info access_mode is invalid: ${String(info.access_mode)}`);
  }
  refs(info.app_access, 'app_access');
  normalizeAppAccessItems(info.app_access);
  validateEmbodimentFormats(info.embodiment_formats, info.app_access, info.carriers);
  validatePcWorkHandoffReceiver(info.accepts_pc_work_handoff, info.app_access, info.carriers);
  validatePartnerChatReceiver(info.accepts_partner_chat, info.app_access, info.carriers);
  if (info.ai_slots === undefined) throw new Error('App info requires ai_slots');
  const slots = validateAiSlots(info.ai_slots);
  const derivedCaps = deriveCapabilityContractRefs(slots);
  const capRefs = refs(info.capability_contract_refs, 'capability_contract_refs');
  if (JSON.stringify(capRefs) !== JSON.stringify(derivedCaps)) {
    throw new Error('App info capability_contract_refs must match derived ai_slots capabilities');
  }
  if (info.remote_access !== undefined) {
    validateRemoteAccess(info.remote_access, info.app_access);
    if (info.remote_access.mode == null) throw new Error('App info requires remote_access.mode');
  }
  storage(info.storage_policy);
  if (info.author !== undefined && info.author !== '') text(info.author, 'author', 200);
  https(info.homepage_url, 'homepage_url');
  https(info.support_url, 'support_url');
  safetyProfile(info[SAFETY_PROFILE_FIELD], 'App info');
  if (info.localization !== undefined) validateAppLocalization(info.localization);
  if (Buffer.byteLength(JSON.stringify(info)) > APP_INFO_MAX_BYTES) {
    throw new Error('App info exceeds 1 MiB');
  }
  return info;
}

export function readAppIntroduction(root, manifest) {
  if (manifest?.metadata && Object.hasOwn(manifest.metadata, 'readme')) {
    throw new Error('metadata.readme is not supported; put the canonical English user introduction in root NIMI_APP.md and remove metadata.readme');
  }
  assertNoForbiddenIntroductionFiles(root);
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      resource(root, APP_INTRODUCTION_FILE, 'introduction', 96 * 1024),
    );
  } catch (error) {
    throw new Error(`Invalid ${APP_INTRODUCTION_FILE}: ${error.message}`, { cause: error });
  }
  return text(content, APP_INTRODUCTION_FILE, 96 * 1024, true);
}

export function readAppStorefront(root, manifest, options = {}) {
  const parsed = manifest?.schema_version === 2 && manifest.hasDesktopCarrier !== undefined
    ? manifest
    : parseAppManifestV2(manifest, { requireSummary: options.requireSummary === true });
  const raw = parsed.metadata?.storefront;
  if (raw !== undefined && raw?.schema_version !== 2) {
    throw new Error('metadata.storefront requires schema_version: 2 (Storefront v1 is retired)');
  }
  const localization = packageLocalizationFromSource(root, parsed, { requireSummary: options.requireSummary === true });
  return { localization };
}

export function readAppInfo(root, targetId) {
  const manifest = parseAppManifestV2(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'), { requireSummary: true });
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = typeof pkg.version === 'string' ? pkg.version : '';
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error('package.json version must be an exact semantic version before distribution');
  }
  const metadata = manifest.metadata;
  if (!metadata || typeof metadata !== 'object') {
    throw new Error('nimi.app.yaml metadata.icon is required for distribution');
  }
  const readText = (relative, label, max) =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(resource(root, relative, label, max));
  const { localization } = readAppStorefront(root, manifest, { requireSummary: true });

  const info = validateAppInfo({
    format: 'nimi.app-info/v1',
    app_id: manifest.app_id,
    version,
    target_id: targetId,
    display_name: manifest.display_name,
    summary: manifest.summary,
    icon: { media_type: 'image/png', data_base64: readAppIcon(root).toString('base64') },
    readme_markdown: readAppIntroduction(root, manifest),
    release_notes_markdown: metadata.release_notes === undefined ? '' : readText(metadata.release_notes, 'release_notes', 32 * 1024),
    license: { identifier: pkg.license, text: readText('LICENSE', 'license', 128 * 1024) },
    carriers: [...manifest.carriers],
    surface_tone: manifest.surface_tone,
    access_mode: manifest.access_mode,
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
    storage_policy: storage(manifest.storage_policy),
    author: metadata.author === undefined ? '' : metadata.author,
    homepage_url: https(metadata.homepage_url, 'homepage_url'),
    support_url: https(metadata.support_url, 'support_url'),
    ...(manifest.safety_profile === undefined ? {} : { [SAFETY_PROFILE_FIELD]: manifest.safety_profile }),
    ...(localization === undefined ? {} : { localization }),
  });
  return info;
}

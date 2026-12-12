import { promises as fs } from 'node:fs';

export const canonicalModelCapabilities = new Set([
  'text.generate',
  'text.embed',
  'image.generate',
  'image.upscale',
  'video.upscale',
  'vision.locate',
  'vision.hand_landmarks',
  'image.normal_map',
  'video.generate',
  'video.portrait.animate',
  'video.transform',
  'audio.sound_effect.generate',
  'world.generate',
  'audio.synthesize',
  'audio.transcribe',
  'audio.separate',
  'text.annotate',
  'text.decide',
  'text.rerank',
  'music.generate',
  'music.transcribe',
  'audio.voice.convert',
  'voice.create',
  'realtime.interact',
]);

export const RETIRED_TOP_LEVEL_FIELDS = new Set([
  'inventory_mode',
  'dynamic_inventory',
  'selection_profiles',
  'loadout_recipes',
  'verified_recipes',
  'presets',
]);

export const RETIRED_RUNTIME_FIELDS = new Set([
  'inventory_mode',
  'dynamic_inventory',
  'capabilities',
  'provider_extensions',
]);

export const RETIRED_MODEL_FIELDS = new Set([
  'image_request_options',
  'transcription',
  'voice_request_options',
  'video_generation',
  'embedding',
  'provider_extensions',
  'selection_profiles',
  'loadout_recipes',
  'verified_recipes',
]);

export const RETIRED_LOCAL_SLOT_FIELDS = new Set([
  'driver_id',
  'driver_dialect',
  'implementation_id',
  'default_options',
  'model_contract',
  'custody',
  'revision',
  'supported_features',
  'slot_metadata',
]);

const allowedCloudProfileKeys = new Set([
  'image_sizes',
  'image_aspect_ratios',
  'image_backgrounds',
  'reasoning',
  'supports_native_stream_tts',
  'video_modes',
  'video_resolutions',
  'video_aspect_ratios',
  'video_duration_secs',
  'video_return_last_frame',
]);

const allowedVideoModes = new Set([
  't2v',
  'i2v_first_frame',
  'i2v_first_last',
  'i2v_reference',
]);

export function assertNoRetiredFields(raw, retiredSet, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return;
  }
  for (const key of Object.keys(raw)) {
    if (retiredSet.has(key)) {
      throw new Error(`${label} contains retired schema field: ${key}`);
    }
  }
}

export function normalizeProvider(value) {
  return String(value || '').trim().toLowerCase();
}

export function normalizeString(value) {
  return String(value || '').trim();
}

export function normalizeID(value) {
  return normalizeString(value).toLowerCase();
}

export function normalizeStringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const entry of value) {
    const trimmed = normalizeString(entry);
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function normalizeYAML(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) {
    return '';
  }
  return `${trimmed}\n`;
}

export function fileExists(filePath) {
  return fs.access(filePath).then(
    () => true,
    () => false,
  );
}

export function ensureVoiceSetID(provider, value) {
  const trimmed = normalizeString(value);
  if (!trimmed) {
    return '';
  }
  if (trimmed.includes(':')) {
    return trimmed;
  }
  return `${provider}:${trimmed}`;
}

const catalogSourceKinds = new Set([
  'provider_documentation',
  'authenticated_provider_inventory',
]);

// No provider currently has an admitted authenticated inventory source; the
// retired private Codex endpoint is not a catalog source for any provider.
const authenticatedProviderInventoryEndpointByProvider = new Map();

function isExactCalendarDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function normalizeCatalogSource(entry, label, provider) {
  const sourceKind = normalizeString(entry?.source_kind);
  const url = normalizeString(entry?.url);
  const retrievedAt = normalizeString(entry?.retrieved_at);
  const note = normalizeString(entry?.note);
  if (!url || !retrievedAt) {
    throw new Error(`${label} must include url and retrieved_at`);
  }
  if (!isExactCalendarDate(retrievedAt)) {
    throw new Error(`${label} must include retrieved_at as YYYY-MM-DD`);
  }
  if (sourceKind && !catalogSourceKinds.has(sourceKind)) {
    throw new Error(`${label} has unsupported source_kind: ${sourceKind}`);
  }
  if (sourceKind === 'authenticated_provider_inventory') {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    const normalizedNote = note.toLowerCase();
    if (!parsed
      || parsed.protocol !== 'https:'
      || parsed.pathname === '/'
      || !normalizedNote.includes('authenticated')
      || !normalizedNote.includes('non-public')) {
      throw new Error(`authenticated_provider_inventory ${label} must use an exact HTTPS endpoint and include an observation note`);
    }
    const normalizedProvider = normalizeProvider(provider);
    const expectedEndpoint = authenticatedProviderInventoryEndpointByProvider.get(normalizedProvider);
    if (!expectedEndpoint) {
      throw new Error(`authenticated_provider_inventory ${label} is not admitted for provider ${normalizedProvider || '<missing>'}`);
    }
    if (url !== expectedEndpoint) {
      throw new Error(`authenticated_provider_inventory ${label} must use the exact official inventory endpoint for provider ${normalizedProvider}`);
    }
  }
  return {
    ...(sourceKind ? { source_kind: sourceKind } : {}),
    url,
    retrieved_at: retrievedAt,
    note,
  };
}

export function buildSourceIndex(sourceList, provider, { allowEmpty = true } = {}) {
  if (sourceList === undefined || sourceList === null) {
    if (!allowEmpty) {
      throw new Error(`${provider} sources must include at least one entry`);
    }
    return new Map();
  }
  if (!Array.isArray(sourceList)) {
    throw new Error(`${provider} sources must be an array`);
  }
  if (sourceList.length === 0 && !allowEmpty) {
    throw new Error(`${provider} sources must include at least one entry`);
  }
  const out = new Map();
  for (const entry of sourceList) {
    const sourceID = normalizeString(entry?.source_id);
    if (!sourceID) {
      throw new Error(`${provider} sources entry missing source_id`);
    }
    if (out.has(sourceID)) {
      throw new Error(`${provider} duplicate source_id: ${sourceID}`);
    }
    out.set(sourceID, normalizeCatalogSource(entry, `source ${sourceID}`, provider));
  }
  return out;
}

// @nimi-authority: rule.nimi.runtime.model-catalog.r005
export function resolveOptionalSourceRef(sourceIDs, sourceIndex, label, { required = false } = {}) {
  const ids = normalizeStringArray(sourceIDs);
  if (ids.length === 0) {
    if (required) {
      throw new Error(`${label} requires explicit source_ids`);
    }
    return null;
  }
  for (const sourceID of ids) {
    if (!sourceIndex.has(sourceID)) {
      throw new Error(`${label} references unknown source_id: ${sourceID}`);
    }
  }
  return { ...sourceIndex.get(ids[0]) };
}

export function buildLanguageProfiles(languageProfiles) {
  const out = new Map();
  if (!languageProfiles || typeof languageProfiles !== 'object') {
    return out;
  }
  for (const [name, values] of Object.entries(languageProfiles)) {
    const key = normalizeString(name);
    if (!key) {
      continue;
    }
    out.set(key, normalizeStringArray(values));
  }
  return out;
}

export function resolveLangs(entry, profiles, fallback = []) {
  const direct = normalizeStringArray(entry?.langs);
  if (direct.length > 0) {
    return direct;
  }
  const langsRef = normalizeString(entry?.langs_ref);
  if (langsRef) {
    const mapped = profiles.get(langsRef) || [];
    if (mapped.length > 0) {
      return [...mapped];
    }
  }
  if (fallback.length > 0) {
    return normalizeStringArray(fallback);
  }
  for (const values of profiles.values()) {
    if (values.length > 0) {
      return [...values];
    }
  }
  return [];
}

export function resolveUpdatedAt(entryModelID, modelUpdatedAt) {
  const matched = /(\d{4}-\d{2}-\d{2})$/.exec(normalizeString(entryModelID));
  if (matched) {
    return matched[1];
  }
  const direct = normalizeString(modelUpdatedAt);
  if (direct) {
    return direct;
  }
  return 'unknown';
}

export function resolveCapabilities(defaultCaps, overrideCaps, { allowEmpty = false } = {}) {
  const merged = normalizeStringArray([...(defaultCaps || []), ...(overrideCaps || [])]);
  if (merged.length === 0 && !allowEmpty) {
    throw new Error('capabilities must not be empty');
  }
  for (const capability of merged) {
    if (!canonicalModelCapabilities.has(capability.toLowerCase())) {
      throw new Error(`capabilities must use canonical capability tokens only, got: ${capability}`);
    }
  }
  return merged;
}

const allowedPricingUnits = new Set(['token', 'char', 'second', 'request']);

export function resolveOptionalPricing(defaultPricing, overridePricing) {
  const hasDefault = defaultPricing && typeof defaultPricing === 'object' && Object.keys(defaultPricing).length > 0;
  const hasOverride = overridePricing && typeof overridePricing === 'object' && Object.keys(overridePricing).length > 0;
  if (!hasDefault && !hasOverride) {
    return null;
  }
  const source = {
    ...(hasDefault ? defaultPricing : {}),
    ...(hasOverride ? overridePricing : {}),
  };
  const unit = normalizeString(source.unit);
  const input = normalizeString(source.input);
  const output = normalizeString(source.output);
  const currency = normalizeString(source.currency);
  const asOf = normalizeString(source.as_of);
  const notes = normalizeString(source.notes);
  if (!unit && !input && !output && !currency && !asOf && !notes) {
    return null;
  }
  if (!unit || !input || !output || !currency || !asOf || !notes) {
    throw new Error('pricing must include unit/input/output/currency/as_of/notes');
  }
  if (!allowedPricingUnits.has(unit)) {
    throw new Error(`pricing.unit must be token|char|second|request, got: ${unit}`);
  }
  return {
    unit,
    input,
    output,
    currency,
    as_of: asOf,
    notes,
  };
}

export function makeDynamicVoiceSetID(modelID) {
  const base = normalizeID(modelID).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base || 'model'}-dynamic`;
}

export function parseVoiceDefinition(rawVoice, setLangs) {
  if (typeof rawVoice === 'string') {
    const voiceID = normalizeString(rawVoice);
    if (!voiceID) {
      throw new Error('voice string entry must not be empty');
    }
    return {
      voiceID,
      name: voiceID,
      langs: setLangs,
      sourceIDs: [],
      modelIDs: [],
    };
  }
  if (!rawVoice || typeof rawVoice !== 'object') {
    throw new Error('voice entry must be string or object');
  }

  const voiceID = normalizeString(rawVoice.voice_id || rawVoice.name);
  if (!voiceID) {
    throw new Error('voice object entry must include voice_id or name');
  }
  const name = normalizeString(rawVoice.name || voiceID);
  return {
    voiceID,
    name,
    langs: null,
    sourceIDs: normalizeStringArray(rawVoice.source_ids),
    modelIDs: normalizeStringArray(rawVoice.model_ids),
    raw: rawVoice,
  };
}

export function modelRequiresVoiceSupport(capabilities, discoveryMode, voiceSetRef) {
  const capabilityRequiresVoice = capabilities.some((capability) => {
    const normalized = normalizeString(capability).toLowerCase();
    return normalized === 'audio.synthesize';
  });
  return capabilityRequiresVoice || normalizeString(discoveryMode) !== '' || normalizeString(voiceSetRef) !== '';
}

export function normalizeEmbeddingDimension(rawValue, provider, modelID) {
  if (rawValue === undefined || rawValue === null) {
    return 0;
  }
  if (typeof rawValue !== 'number' || !Number.isSafeInteger(rawValue) || rawValue <= 0) {
    throw new Error(`${provider} model ${modelID} embedding_dimension must be a positive integer`);
  }
  return rawValue;
}

export function normalizeWireDialectOverrides(raw, provider, modelID, normalizedCapabilities) {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${provider} model ${modelID} wire_dialect_overrides must be a mapping`);
  }
  const capSet = new Set(normalizedCapabilities);
  const out = {};
  for (const [rawCap, rawDialect] of Object.entries(raw)) {
    const cap = normalizeString(rawCap).toLowerCase();
    const dialect = normalizeString(rawDialect);
    if (!cap || !canonicalModelCapabilities.has(cap)) {
      throw new Error(`${provider} model ${modelID} wire_dialect_overrides has non-canonical capability: ${rawCap}`);
    }
    if (!capSet.has(cap)) {
      throw new Error(`${provider} model ${modelID} wire_dialect_overrides capability ${cap} is not declared on model`);
    }
    if (!dialect) {
      throw new Error(`${provider} model ${modelID} wire_dialect_overrides[${cap}] must be non-empty`);
    }
    out[cap] = dialect;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function normalizeSilentIgnoreFields(raw) {
  const items = normalizeStringArray(raw);
  return items.length > 0 ? items : null;
}

export function normalizeCloudModelProfile(raw, provider, modelID, normalizedCapabilities, features) {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${provider} model ${modelID} profile must be a mapping`);
  }
  for (const key of Object.keys(raw)) {
    if (!allowedCloudProfileKeys.has(key)) {
      throw new Error(`${provider} model ${modelID} profile contains unsupported key: ${key}`);
    }
  }
  const hasTTS = normalizedCapabilities.includes('audio.synthesize');
  const hasVideo = normalizedCapabilities.includes('video.generate');
  const out = {};

  if (raw.reasoning !== undefined) {
    const label = `${provider} model ${modelID} profile.reasoning`;
    const reasoning = raw.reasoning;
    if (!normalizedCapabilities.includes('text.generate')) throw new Error(`${label} requires text.generate`);
    if (!reasoning || typeof reasoning !== 'object' || Array.isArray(reasoning) || !Object.keys(reasoning).length) {
      throw new Error(`${label} must be a nonempty mapping`);
    }
    const flags = ['supports_disabled', 'supports_required', 'supports_adaptive', 'supports_budget'];
    for (const [key, value] of Object.entries(reasoning)) {
      if (key !== 'efforts' && (!flags.includes(key) || typeof value !== 'boolean')) {
        throw new Error(`${label} has an invalid flag: ${key}`);
      }
    }
    const efforts = reasoning.efforts === undefined ? [] : reasoning.efforts;
    if (!Array.isArray(efforts) || new Set(efforts).size !== efforts.length ||
        efforts.some((value) => !['model_default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'maximum'].includes(value))) {
      throw new Error(`${label}.efforts must contain distinct canonical levels`);
    }
    if (!reasoning.supports_required && !reasoning.supports_adaptive && (efforts.length || reasoning.supports_budget)) {
      throw new Error(`${label} intensity requires an enabled activation`);
    }
    out.reasoning = { ...reasoning };
  }

  for (const key of ['image_sizes', 'image_aspect_ratios', 'image_backgrounds']) {
    const values = raw[key];
    if (values === undefined) continue;
    const label = `${provider} model ${modelID} profile.${key}`;
    if (!Array.isArray(values)) throw new Error(`${label} must be an array`);
    if (values.length === 0) continue;
    if (!normalizedCapabilities.includes('image.generate')) throw new Error(`${label} requires image.generate`);
    for (const value of values) {
      if (typeof value !== 'string' || !value || value !== value.trim()) {
        throw new Error(`${label} requires nonempty, trimmed strings`);
      }
      if (key === 'image_backgrounds' && !['auto', 'transparent', 'opaque'].includes(value)) {
        throw new Error(`${label} contains unsupported background: ${value}`);
      }
    }
    if (new Set(values).size !== values.length) throw new Error(`${label} contains duplicate entries`);
    out[key] = values;
  }

  if (raw.supports_native_stream_tts !== undefined) {
    if (typeof raw.supports_native_stream_tts !== 'boolean') {
      throw new Error(`${provider} model ${modelID} profile.supports_native_stream_tts must be boolean`);
    }
    if (raw.supports_native_stream_tts && !hasTTS) {
      throw new Error(`${provider} model ${modelID} profile.supports_native_stream_tts requires audio.synthesize`);
    }
    if (raw.supports_native_stream_tts) {
      out.supports_native_stream_tts = true;
    }
  }

  if (raw.video_modes !== undefined) {
    if (!hasVideo) {
      throw new Error(`${provider} model ${modelID} profile.video_modes requires video.generate`);
    }
    if (!Array.isArray(raw.video_modes)) {
      throw new Error(`${provider} model ${modelID} profile.video_modes must be an array`);
    }
    const seenModes = new Set();
    const modes = [];
    for (const rawMode of raw.video_modes) {
      const mode = normalizeString(rawMode).toLowerCase();
      if (!mode) {
        continue;
      }
      if (seenModes.has(mode)) {
        throw new Error(`profile.video_modes contains duplicate normalized mode: ${mode}`);
      }
      if (!allowedVideoModes.has(mode)) {
        throw new Error(`${provider} model ${modelID} profile.video_modes contains unsupported mode: ${mode}`);
      }
      seenModes.add(mode);
      modes.push(mode);
    }
    if (modes.length === 0) {
      throw new Error(`${provider} model ${modelID} profile.video_modes must not be empty`);
    }
    if (modes.some((mode) => mode !== 't2v') && !features.includes('input.image')) {
      throw new Error(`${provider} model ${modelID} declares image-conditioned video modes without feature input.image`);
    }
    out.video_modes = modes;
  }

  if (raw.video_resolutions !== undefined) {
    if (!hasVideo && !normalizedCapabilities.includes('video.upscale')) {
      throw new Error(`${provider} model ${modelID} profile.video_resolutions requires video.generate or video.upscale`);
    }
    const resolutions = normalizeStringArray(raw.video_resolutions);
    if (resolutions.length > 0) {
      out.video_resolutions = resolutions;
    }
  }

  if (raw.video_aspect_ratios !== undefined) {
    if (!hasVideo) {
      throw new Error(`${provider} model ${modelID} profile.video_aspect_ratios requires video.generate`);
    }
    const aspectRatios = normalizeStringArray(raw.video_aspect_ratios);
    if (aspectRatios.length > 0) {
      out.video_aspect_ratios = aspectRatios;
    }
  }

  if (raw.video_duration_secs !== undefined) {
    if (!hasVideo) {
      throw new Error(`${provider} model ${modelID} profile.video_duration_secs requires video.generate`);
    }
    if (!Array.isArray(raw.video_duration_secs)) {
      throw new Error(`${provider} model ${modelID} profile.video_duration_secs must be an array`);
    }
    const seenDurations = new Set();
    const durations = [];
    for (const rawDuration of raw.video_duration_secs) {
      const n = Number(rawDuration);
      if (!Number.isSafeInteger(n) || n <= 0) {
        throw new Error(`${provider} model ${modelID} profile.video_duration_secs entries must be positive integers`);
      }
      if (!seenDurations.has(n)) {
        seenDurations.add(n);
        durations.push(n);
      }
    }
    if (durations.length > 0) {
      out.video_duration_secs = durations;
    }
  }

  if (raw.video_return_last_frame !== undefined) {
    if (typeof raw.video_return_last_frame !== 'boolean') {
      throw new Error(`${provider} model ${modelID} profile.video_return_last_frame must be boolean`);
    }
    if (raw.video_return_last_frame && !hasVideo) {
      throw new Error(`${provider} model ${modelID} profile.video_return_last_frame requires video.generate`);
    }
    if (raw.video_return_last_frame) {
      out.video_return_last_frame = true;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

export function normalizeCloudRuntime(rawRuntime, provider) {
  if (!rawRuntime || typeof rawRuntime !== 'object' || Array.isArray(rawRuntime)) {
    throw new Error(`${provider} missing runtime block`);
  }
  assertNoRetiredFields(rawRuntime, RETIRED_RUNTIME_FIELDS, `${provider} runtime`);

  const runtimePlane = normalizeString(rawRuntime.runtime_plane).toLowerCase();
  if (runtimePlane !== 'remote') {
    throw new Error(`${provider} Cloud runtime.runtime_plane must be remote, got: ${runtimePlane}`);
  }
  const managedConnectorSupported = Boolean(rawRuntime.managed_connector_supported);
  if (!managedConnectorSupported) {
    throw new Error(`${provider} remote runtime must set managed_connector_supported=true`);
  }
  const inlineSupported = Boolean(rawRuntime.inline_supported);
  const defaultEndpoint = normalizeString(rawRuntime.default_endpoint);
  const requiresExplicitEndpoint = Boolean(rawRuntime.requires_explicit_endpoint);
  if (defaultEndpoint && requiresExplicitEndpoint) {
    throw new Error(`${provider} must not set both default_endpoint and requires_explicit_endpoint=true`);
  }

  const out = {
    runtime_plane: 'remote',
    managed_connector_supported: managedConnectorSupported,
    inline_supported: inlineSupported,
    default_endpoint: defaultEndpoint,
    requires_explicit_endpoint: requiresExplicitEndpoint,
  };

  if (rawRuntime.auth && typeof rawRuntime.auth === 'object' && !Array.isArray(rawRuntime.auth)) {
    out.auth = {
      api_key_supported: Boolean(rawRuntime.auth.api_key_supported),
      oauth_profiles: normalizeStringArray(rawRuntime.auth.oauth_profiles),
    };
  }

  if (rawRuntime.connector_features && typeof rawRuntime.connector_features === 'object' && !Array.isArray(rawRuntime.connector_features)) {
    out.connector_features = {
      svg_author: Boolean(rawRuntime.connector_features.svg_author),
      azure_deployments: Boolean(rawRuntime.connector_features.azure_deployments),
      bedrock_invocations: Boolean(rawRuntime.connector_features.bedrock_invocations),
    };
  }

  if (rawRuntime.discovery && typeof rawRuntime.discovery === 'object' && !Array.isArray(rawRuntime.discovery)) {
    const transport = normalizeString(rawRuntime.discovery.transport);
    const discoveryPath = normalizeString(rawRuntime.discovery.path);
    const cacheTTL = rawRuntime.discovery.cache_ttl_sec === undefined
      ? 0
      : Number(rawRuntime.discovery.cache_ttl_sec);
    if (!Number.isSafeInteger(cacheTTL) || cacheTTL < 0) {
      throw new Error(`${provider} runtime.discovery.cache_ttl_sec must be a non-negative integer`);
    }
    out.discovery = {
      transport,
      path: discoveryPath,
      cache_ttl_sec: cacheTTL,
    };
  }

  if (rawRuntime.dialects && typeof rawRuntime.dialects === 'object' && !Array.isArray(rawRuntime.dialects)) {
    const dialects = {};
    for (const [rawCap, spec] of Object.entries(rawRuntime.dialects)) {
      const cap = normalizeString(rawCap).toLowerCase();
      if (!canonicalModelCapabilities.has(cap)) {
        throw new Error(`${provider} runtime.dialects has non-canonical capability: ${rawCap}`);
      }
      const defaultDialect = normalizeString(spec?.default);
      const selectable = normalizeStringArray(spec?.selectable);
      if (!defaultDialect) {
        throw new Error(`${provider} runtime.dialects.${cap} missing default`);
      }
      if (selectable.length === 0 || !selectable.includes(defaultDialect)) {
        throw new Error(`${provider} runtime.dialects.${cap}.selectable must include default ${defaultDialect}`);
      }
      dialects[cap] = {
        default: defaultDialect,
        selectable,
      };
    }
    out.dialects = dialects;
  }

  if (rawRuntime.dialect_quirks && typeof rawRuntime.dialect_quirks === 'object' && !Array.isArray(rawRuntime.dialect_quirks)) {
    out.dialect_quirks = structuredClone(rawRuntime.dialect_quirks);
  }

  return out;
}

const localInstallKinds = new Set(['binary', 'weights', 'verified-hf-multi-file', 'verified-release-archive', 'verified-github-commit-files']);
const localReleaseArchiveInstallKind = 'verified-release-archive';
const localPreferredEngines = new Set(['llama', 'media', 'speech', 'sidecar', 'audio-cpp']);
const localAccelerators = new Set(['cpu', 'metal', 'cuda']);

function normalizeInt(value, label) {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${label} must be a non-negative integer, got: ${value}`);
  }
  return parsed;
}

function normalizeLocalHostRequirement(raw, label, { capacityOptional = false } = {}) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${label} requires a host_requirement block`);
  }
  const accelerator = normalizeString(raw.accelerator).toLowerCase();
  if (!localAccelerators.has(accelerator)) {
    throw new Error(`${label} host_requirement.accelerator must be cpu|metal|cuda, got: ${raw.accelerator}`);
  }
  const minRamBytes = normalizeInt(raw.min_ram_bytes, `${label} host_requirement.min_ram_bytes`);
  if (!capacityOptional && minRamBytes === undefined) {
    throw new Error(`${label} host_requirement.min_ram_bytes is required`);
  }
  const out = { accelerator };
  if (minRamBytes !== undefined) {
    out.min_ram_bytes = minRamBytes;
  }
  const minVramBytes = normalizeInt(raw.min_vram_bytes, `${label} host_requirement.min_vram_bytes`);
  if (accelerator !== 'cpu') {
    if (!capacityOptional && minVramBytes === undefined) {
      throw new Error(`${label} host_requirement.min_vram_bytes is required when accelerator != cpu`);
    }
    if (minVramBytes !== undefined) {
      out.min_vram_bytes = minVramBytes;
    }
  } else if (minVramBytes !== undefined) {
    out.min_vram_bytes = minVramBytes;
  }
  return out;
}

function normalizeLocalVariant(raw, modelID, installEntry, options = {}) {
  const variantID = normalizeString(raw?.variant_id);
  if (!variantID) {
    throw new Error(`local model ${modelID} variant entry missing variant_id`);
  }
  const label = `local model ${modelID} variant ${variantID}`;
  const quant = normalizeString(raw?.quant);
  if (!quant) {
    throw new Error(`${label} missing quant`);
  }
  const files = normalizeStringArray(raw?.files);
  if (files.length === 0) {
    throw new Error(`${label} must declare at least one file`);
  }
  let entry = normalizeString(raw?.entry);
  if (!entry) {
    entry = files.length === 1 ? files[0] : installEntry;
  }
  if (!files.includes(entry)) {
    throw new Error(`${label} entry ${entry} is not in the variant files list`);
  }
  const hashesRaw = raw?.hashes && typeof raw.hashes === 'object' ? raw.hashes : {};
  const hashes = {};
  for (const file of files) {
    const hash = normalizeString(hashesRaw[file]);
    if (!hash) {
      throw new Error(`${label} file ${file} is missing a hash`);
    }
    if (!/^sha256:[0-9a-f]{64}$/iu.test(hash)) {
      throw new Error(`${label} file ${file} hash must be sha256:<64-hex>, got: ${hash}`);
    }
    hashes[file] = hash.toLowerCase();
  }
  for (const key of Object.keys(hashesRaw)) {
    if (!files.includes(normalizeString(key))) {
      throw new Error(`${label} hash key ${key} does not match any declared file`);
    }
  }
  const totalSizeBytes = normalizeInt(raw?.total_size_bytes, `${label} total_size_bytes`);
  if (totalSizeBytes === undefined || totalSizeBytes <= 0) {
    throw new Error(`${label} total_size_bytes must be a positive integer`);
  }
  const repo = normalizeString(raw?.repo);
  const revision = normalizeString(raw?.revision);
  if (Boolean(repo) !== Boolean(revision) || revision.toLowerCase() === 'main') {
    throw new Error(`${label} source override requires repo and a pinned revision together`);
  }
  const driverBackend = normalizeString(raw?.driver_backend).toLowerCase();
  if (driverBackend && driverBackend !== 'standard' && driverBackend !== 'mlx') {
    throw new Error(`${label} driver_backend must be standard|mlx, got: ${driverBackend}`);
  }
  const variant = {
    variant_id: variantID,
    quant,
    entry,
    files,
    hashes,
    total_size_bytes: totalSizeBytes,
    host_requirement: normalizeLocalHostRequirement(raw?.host_requirement, label, options),
  };
  if (repo) {
    variant.repo = repo;
    variant.revision = revision;
  }
  if (raw.source_entry !== undefined) {
    if (options.installKind !== 'weights' || typeof raw.source_entry !== 'string'
        || !canonicalLocalArchivePath(raw.source_entry) || !/^[A-Za-z0-9._/-]+$/u.test(raw.source_entry)) {
      throw new Error(`${label} source_entry must be a canonical Hugging Face weights path`);
    }
    variant.source_entry = raw.source_entry;
  }
  if (driverBackend) {
    variant.driver_backend = driverBackend;
  }
  const releaseArchive = options.installKind === localReleaseArchiveInstallKind;
  if (releaseArchive !== (raw?.archive !== undefined)) {
    throw new Error(`${label} archive must be declared exactly for install_kind ${localReleaseArchiveInstallKind}`);
  }
  if (releaseArchive) {
    variant.archive = normalizeLocalReleaseArchive(raw.archive, files, label);
  }
  return variant;
}

const localArchivePathSegment = /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/u;

function canonicalLocalArchivePath(value) {
  if (!value || /[\\:\u0000]/u.test(value) || value.startsWith('/') || value.endsWith('/')) {
    return false;
  }
  return value.split('/').every((segment) => segment && segment !== '.' && segment !== '..' && segment.trim() === segment);
}

function normalizeLocalReleaseArchive(raw, files, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${label} archive must be a mapping`);
  }
  const file = normalizeString(raw.file);
  if (!localArchivePathSegment.test(file) || file.includes('..')) {
    throw new Error(`${label} archive.file must be one asset name, got: ${raw.file}`);
  }
  const format = normalizeString(raw.format);
  if (format !== 'zip' && format !== 'tar.gz') {
    throw new Error(`${label} archive.format must be zip or tar.gz, got: ${raw.format}`);
  }
  const sha256 = normalizeString(raw.sha256).toLowerCase();
  if (!/^sha256:[0-9a-f]{64}$/u.test(sha256)) {
    throw new Error(`${label} archive.sha256 must be sha256:<64-hex>`);
  }
  const sizeBytes = normalizeInt(raw.size_bytes, `${label} archive.size_bytes`);
  if (sizeBytes === undefined || sizeBytes <= 0) {
    throw new Error(`${label} archive.size_bytes must be a positive integer`);
  }
  const root = normalizeString(raw.root);
  if (!(format === 'tar.gz' && root === '.') && !canonicalLocalArchivePath(root)) {
    throw new Error(`${label} archive.root must be a canonical relative path, got: ${raw.root}`);
  }
  for (const item of files) {
    if (!canonicalLocalArchivePath(item)) {
      throw new Error(`${label} archive file path ${item} is not canonical`);
    }
  }
  return { file, format, sha256, size_bytes: sizeBytes, root };
}

const localPassiveModelTypes = new Set(['vae', 'clip', 'lora', 'controlnet', 'auxiliary']);

function normalizeLocalInstall(install, label, { passive = false, privateHost = false } = {}) {
  if (!install || typeof install !== 'object') {
    throw new Error(`${label} requires an install block`);
  }
  const repo = normalizeString(install.repo);
  if (!repo) {
    throw new Error(`${label} install.repo is required`);
  }
  const revision = normalizeString(install.revision);
  if (!revision || revision.toLowerCase() === 'main') {
    throw new Error(`${label} install.revision must be a pinned commit sha, not "main"`);
  }
  const installKind = normalizeString(install.install_kind);
  if (installKind === localReleaseArchiveInstallKind && (
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9_.-]+$/u.test(repo) || repo.includes('..')
    || !localArchivePathSegment.test(revision) || revision.includes('..')
  )) {
    throw new Error(`${label} release archive install requires a GitHub owner/repository and one release tag`);
  }
  if (!localInstallKinds.has(installKind)) {
    throw new Error(`${label} install.install_kind must be binary|weights|verified-hf-multi-file|verified-release-archive|verified-github-commit-files, got: ${installKind}`);
  }
  if (installKind === 'verified-github-commit-files' && (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/u.test(repo) || repo.includes('..') || !/^[0-9a-f]{40}$/u.test(revision))) {
    throw new Error(`${label} GitHub commit files require a canonical owner/repository and full commit`);
  }
  const entry = normalizeString(install.entry);
  if (!entry) {
    throw new Error(`${label} install.entry is required`);
  }
  const artifactRoles = normalizeStringArray(install.artifact_roles);
  if (artifactRoles.length === 0) {
    throw new Error(`${label} install.artifact_roles must not be empty`);
  }
  const hasPreferredEngine = Object.prototype.hasOwnProperty.call(install, 'preferred_engine');
  const preferredEngine = normalizeString(install.preferred_engine).toLowerCase();
  if (passive || privateHost) {
    if (hasPreferredEngine) {
      throw new Error(`${label} must not declare install.preferred_engine`);
    }
  } else if (!localPreferredEngines.has(preferredEngine)) {
    throw new Error(`${label} install.preferred_engine must be llama|media|speech|sidecar|audio-cpp, got: ${preferredEngine}`);
  }
  const out = {
    repo,
    revision,
    install_kind: installKind,
    entry,
    artifact_roles: artifactRoles,
  };
  const license = normalizeString(install.license);
  if (license) {
    out.license = license;
  }
  const provenance = normalizeString(install.provenance);
  if (provenance) {
    out.provenance = provenance;
  }
  if (!passive && !privateHost) {
    out.preferred_engine = preferredEngine;
  }
  return out;
}

function normalizeLocalVariantList(rawVariants, modelID, installEntry, options = {}) {
  const variants = [];
  const seenVariantIDs = new Set();
  for (const rawVariant of rawVariants) {
    const variant = normalizeLocalVariant(rawVariant, modelID, installEntry, options);
    const key = variant.variant_id.toLowerCase();
    if (seenVariantIDs.has(key)) {
      throw new Error(`local model ${modelID} duplicate variant_id: ${variant.variant_id}`);
    }
    seenVariantIDs.add(key);
    variants.push(variant);
  }
  return variants;
}

export function normalizeLocalPlaneRow(model, modelID) {
  const hasInstall = model?.install && typeof model.install === 'object';
  const hasVariants = Array.isArray(model?.variants) && model.variants.length > 0;
  const hasFitness = model?.fitness && typeof model.fitness === 'object';
  if (!hasInstall && !hasVariants && !hasFitness) {
    if (model?.companions !== undefined) {
      throw new Error(`local model ${modelID} must not declare parent-bound companions`);
    }
    return null;
  }
  if (!hasInstall || !hasVariants) {
    throw new Error(`local model ${modelID} local-plane block requires install and variants together`);
  }
  if (model?.companions !== undefined) {
    throw new Error(`local model ${modelID} must not declare parent-bound companions`);
  }
  const passive = localPassiveModelTypes.has(normalizeString(model?.model_type).toLowerCase());
  if (passive && normalizeStringArray(model?.capabilities).length > 0) {
    throw new Error(`local passive ModelAsset offer ${modelID} must not declare capabilities`);
  }
  const privateHost = normalizeString(model?.model_type).toLowerCase() === 'vision';
  const fitnessOptional = ['tts', 'stt', 'vision'].includes(normalizeString(model?.model_type).toLowerCase())
    || normalizeStringArray(model?.capabilities).some((capability) => ['music.transcribe', 'audio.separate'].includes(capability));
  if (!passive && !fitnessOptional && !hasFitness) {
    throw new Error(`local runnable model ${modelID} requires fitness`);
  }
  if (passive && hasFitness) {
    throw new Error(`local passive ModelAsset offer ${modelID} must not declare fitness`);
  }
  const install = normalizeLocalInstall(model.install, `local model ${modelID}`, { passive, privateHost });
  if (passive && (install.artifact_roles.length !== 1 || !/^[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(install.artifact_roles[0]))) {
    throw new Error(`local passive ModelAsset offer ${modelID} requires exactly one canonical artifact role`);
  }
  const capacityOptional = passive || fitnessOptional || normalizeString(model?.model_type).toLowerCase() === 'image';
  const variants = normalizeLocalVariantList(model.variants, modelID, install.entry, { capacityOptional, installKind: install.install_kind });
  const out = { install, variants };
  if (hasFitness) {
    const paramCount = normalizeInt(model.fitness.param_count, `local model ${modelID} fitness.param_count`);
    if (paramCount === undefined || paramCount <= 0) {
      throw new Error(`local model ${modelID} fitness.param_count must be a positive integer`);
    }
    const contextLength = normalizeInt(model.fitness.context_length, `local model ${modelID} fitness.context_length`);
    if (contextLength === undefined) {
      throw new Error(`local model ${modelID} fitness.context_length is required`);
    }
    out.fitness = { param_count: paramCount, context_length: contextLength };
    const authoredContextLength = normalizeInt(model.fitness.authored_context_length, `local model ${modelID} fitness.authored_context_length`);
    const kvCacheBytesPerToken = normalizeInt(model.fitness.kv_cache_bytes_per_token, `local model ${modelID} fitness.kv_cache_bytes_per_token`);
    if ((authoredContextLength === undefined) !== (kvCacheBytesPerToken === undefined)) {
      throw new Error(`local model ${modelID} fitness context evidence requires authored_context_length and kv_cache_bytes_per_token together`);
    }
    if (authoredContextLength !== undefined) {
      if (contextLength <= 0 || authoredContextLength < contextLength) {
        throw new Error(`local model ${modelID} fitness.authored_context_length must be at least the reference context_length`);
      }
      if (kvCacheBytesPerToken <= 0) {
        throw new Error(`local model ${modelID} fitness.kv_cache_bytes_per_token must be a positive integer`);
      }
      out.fitness.authored_context_length = authoredContextLength;
      out.fitness.kv_cache_bytes_per_token = kvCacheBytesPerToken;
    }
  }
  return out;
}

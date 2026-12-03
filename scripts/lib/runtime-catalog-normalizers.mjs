import { promises as fs } from 'node:fs';

const canonicalModelCapabilities = new Set([
  'text.generate',
  'text.embed',
  'image.generate',
  'vision.locate',
  'vision.hand_landmarks',
  'image.normal_map',
  'video.generate',
  'audio.sound_effect.generate',
  'world.generate',
  'audio.synthesize',
  'audio.transcribe',
  'audio.separate',
  'text.annotate',
  'text.decide',
  'music.generate',
  'music.transcribe',
  'audio.voice.convert',
  'voice.create',
]);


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

export function normalizeInventoryMode(value) {
  const normalized = normalizeString(value).toLowerCase();
  if (!normalized) {
    return 'static_source';
  }
  if (normalized !== 'static_source' && normalized !== 'dynamic_endpoint') {
    throw new Error(`runtime.inventory_mode must be static_source or dynamic_endpoint, got: ${value}`);
  }
  return normalized;
}

export function normalizeDynamicInventory(value, provider) {
  if (!value || typeof value !== 'object') {
    throw new Error(`${provider} runtime.dynamic_inventory is required for dynamic_endpoint providers`);
  }
  const discoveryTransport = normalizeString(value.discovery_transport);
  if (discoveryTransport !== 'connector_list_models') {
    throw new Error(`${provider} runtime.dynamic_inventory.discovery_transport must be connector_list_models`);
  }
  const cacheTTLSeconds = Number(value.cache_ttl_sec);
  if (!Number.isInteger(cacheTTLSeconds) || cacheTTLSeconds <= 0) {
    throw new Error(`${provider} runtime.dynamic_inventory.cache_ttl_sec must be a positive integer`);
  }
  const selectionMode = normalizeString(value.selection_mode);
  if (selectionMode !== 'curated_filter' && selectionMode !== 'pass_through') {
    throw new Error(`${provider} runtime.dynamic_inventory.selection_mode must be curated_filter or pass_through`);
  }
  const failurePolicy = normalizeString(value.failure_policy);
  if (failurePolicy !== 'use_cache_then_fail_closed' && failurePolicy !== 'fail_closed') {
    throw new Error(`${provider} runtime.dynamic_inventory.failure_policy must be use_cache_then_fail_closed or fail_closed`);
  }
  return {
    discovery_transport: discoveryTransport,
    cache_ttl_sec: cacheTTLSeconds,
    selection_mode: selectionMode,
    failure_policy: failurePolicy,
    ...(normalizeStringArray(value.allowed_capabilities).length > 0
      ? { allowed_capabilities: normalizeStringArray(value.allowed_capabilities) }
      : {}),
    ...(normalizeStringArray(value.deny_model_patterns).length > 0
      ? { deny_model_patterns: normalizeStringArray(value.deny_model_patterns) }
      : {}),
    ...(normalizeStringArray(value.allow_model_patterns).length > 0
      ? { allow_model_patterns: normalizeStringArray(value.allow_model_patterns) }
      : {}),
    ...(normalizeStringArray(value.preferred_model_patterns).length > 0
      ? { preferred_model_patterns: normalizeStringArray(value.preferred_model_patterns) }
      : {}),
  };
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

export function buildSourceIndex(sourceList, provider) {
  if (!Array.isArray(sourceList) || sourceList.length === 0) {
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
export function resolveSourceRef(sourceIDs, sourceIndex, label) {
  const ids = normalizeStringArray(sourceIDs);
  if (ids.length === 0) {
    throw new Error(`${label} requires explicit source_ids`);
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

export function resolveCapabilities(defaultCaps, overrideCaps) {
  const merged = normalizeStringArray([...(defaultCaps || []), ...(overrideCaps || [])]);
  if (merged.length === 0) {
    throw new Error('capabilities must not be empty');
  }
  for (const capability of merged) {
    if (!canonicalModelCapabilities.has(capability.toLowerCase())) {
      throw new Error(`capabilities must use canonical capability tokens only, got: ${capability}`);
    }
  }
  return merged;
}

export function resolvePricing(defaultPricing, overridePricing) {
  const source = {
    ...(defaultPricing && typeof defaultPricing === 'object' ? defaultPricing : {}),
    ...(overridePricing && typeof overridePricing === 'object' ? overridePricing : {}),
  };
  const unit = normalizeString(source.unit);
  const input = normalizeString(source.input);
  const output = normalizeString(source.output);
  const currency = normalizeString(source.currency);
  const asOf = normalizeString(source.as_of);
  const notes = normalizeString(source.notes);
  if (!unit || !input || !output || !currency || !asOf || !notes) {
    throw new Error('pricing must include unit/input/output/currency/as_of/notes');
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

export function normalizeRoleList(value) {
  return normalizeStringArray(value).map((item) => item.toLowerCase());
}

export function normalizeInputRoles(value) {
  if (!value || typeof value !== 'object') {
    return {};
  }
  const out = {};
  for (const [mode, roles] of Object.entries(value)) {
    const normalizedMode = normalizeString(mode);
    if (!normalizedMode) {
      continue;
    }
    out[normalizedMode] = normalizeRoleList(roles);
  }
  return out;
}

export function normalizeVideoGeneration(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const seenModes = new Set();
  for (const sourceMode of Array.isArray(raw.modes) ? raw.modes : []) {
    const canonicalMode = normalizeString(sourceMode).toLowerCase();
    if (!canonicalMode) continue;
    if (seenModes.has(canonicalMode)) {
      throw new Error(`video_generation.modes contains duplicate normalized mode: ${canonicalMode}`);
    }
    seenModes.add(canonicalMode);
  }
  const modes = normalizeStringArray(raw.modes).map((mode) => mode.toLowerCase());
  if (modes.length === 0) {
    throw new Error('video_generation.modes must not be empty');
  }
  const allowedModes = new Set(['t2v', 'i2v_first_frame', 'i2v_first_last', 'i2v_reference']);
  for (const mode of modes) {
    if (!allowedModes.has(mode)) {
      throw new Error(`video_generation.modes contains unsupported mode: ${mode}`);
    }
  }

  const inputRoles = normalizeInputRoles(raw.input_roles);
  if (Object.keys(inputRoles).length === 0) {
    throw new Error('video_generation.input_roles must not be empty');
  }
  let referenceAnchorRoles;
  if (raw.reference_anchor_roles !== undefined) {
    if (!Array.isArray(raw.reference_anchor_roles) || raw.reference_anchor_roles.length === 0 || !modes.includes('i2v_reference')) throw new Error('video_generation.reference_anchor_roles requires reference mode and a nonempty role set');
    referenceAnchorRoles = raw.reference_anchor_roles.map(normalizeString);
    if (new Set(referenceAnchorRoles).size !== referenceAnchorRoles.length || referenceAnchorRoles.some(role => !['reference_image', 'reference_video', 'reference_audio'].includes(role) || !inputRoles.i2v_reference?.includes(role))) throw new Error('video_generation.reference_anchor_roles must be unique declared reference roles');
  }
  const limits = raw.limits && typeof raw.limits === 'object' ? raw.limits : {};
  if (Object.keys(limits).length === 0) {
    throw new Error('video_generation.limits must not be empty');
  }
  const options = raw.options && typeof raw.options === 'object' ? raw.options : {};
  if (Object.keys(options).length === 0) {
    throw new Error('video_generation.options must not be empty');
  }
  const outputs = raw.outputs && typeof raw.outputs === 'object' ? raw.outputs : {};
  if (Object.keys(outputs).length === 0) {
    throw new Error('video_generation.outputs must not be empty');
  }

  return {
    modes,
    input_roles: inputRoles,
    ...(referenceAnchorRoles ? { reference_anchor_roles: referenceAnchorRoles } : {}),
    limits,
    options,
    outputs,
  };
}

export function normalizeNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function normalizeNumericRange(raw, provider, modelID, field) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const min = normalizeNumber(raw.min);
  const max = normalizeNumber(raw.max);
  if (min === null || max === null) {
    throw new Error(`${provider} model ${modelID} ${field} must include numeric min/max`);
  }
  if (max < min) {
    throw new Error(`${provider} model ${modelID} ${field} max must be >= min`);
  }
  return { min, max };
}

export function normalizeProviderExtensions(raw, provider, modelID, field) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const namespace = normalizeString(raw.namespace);
  const schemaVersion = normalizeString(raw.schema_version);
  if (!namespace || !schemaVersion) {
    throw new Error(`${provider} model ${modelID} ${field}.provider_extensions must include namespace and schema_version`);
  }
  return {
    namespace,
    schema_version: schemaVersion,
  };
}

export function normalizeVoiceRenderHints(raw, provider, modelID) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const out = {};
  const stability = normalizeNumericRange(raw.stability, provider, modelID, 'voice.request_options.voice_render_hints.stability');
  const similarityBoost = normalizeNumericRange(raw.similarity_boost, provider, modelID, 'voice.request_options.voice_render_hints.similarity_boost');
  const style = normalizeNumericRange(raw.style, provider, modelID, 'voice.request_options.voice_render_hints.style');
  const speed = normalizeNumericRange(raw.speed, provider, modelID, 'voice.request_options.voice_render_hints.speed');
  if (stability) {
    out.stability = stability;
  }
  if (similarityBoost) {
    out.similarity_boost = similarityBoost;
  }
  if (style) {
    out.style = style;
  }
  if (speed) {
    out.speed = speed;
  }
  if (Boolean(raw.use_speaker_boost)) {
    out.use_speaker_boost = true;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function normalizeVoiceRequestOptions(raw, provider, modelID) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const timingModes = normalizeStringArray(raw.timing_modes).map((value) => value.toLowerCase());
  const audioFormats = normalizeStringArray(raw.audio_formats).map((value) => value.toLowerCase());
  const allowedTimingModes = new Set(['none', 'word', 'char']);
  if (timingModes.length === 0) {
    throw new Error(`${provider} model ${modelID} voice.request_options.timing_modes must not be empty`);
  }
  if (audioFormats.length === 0) {
    throw new Error(`${provider} model ${modelID} voice.request_options.audio_formats must not be empty`);
  }
  for (const mode of timingModes) {
    if (!allowedTimingModes.has(mode)) {
      throw new Error(`${provider} model ${modelID} voice.request_options.timing_modes contains unsupported value: ${mode}`);
    }
  }
  const out = {
    timing_modes: timingModes,
    audio_formats: audioFormats,
  };
  if (Boolean(raw.supports_language)) {
    out.supports_language = true;
  }
  if (Boolean(raw.supports_emotion)) {
    out.supports_emotion = true;
  }
  if (Boolean(raw.supports_native_stream_tts)) {
    out.supports_native_stream_tts = true;
  }
  const hints = normalizeVoiceRenderHints(raw.voice_render_hints, provider, modelID);
  if (hints) {
    out.voice_render_hints = hints;
  }
  const providerExtensions = normalizeProviderExtensions(raw.provider_extensions, provider, modelID, 'voice.request_options');
  if (providerExtensions) {
    out.provider_extensions = providerExtensions;
  }
  return out;
}

export function normalizeTranscriptionOptions(raw, provider, modelID) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const tiers = normalizeStringArray(raw.tiers).map((value) => value.toLowerCase());
  const responseFormats = normalizeStringArray(raw.response_formats).map((value) => value.toLowerCase());
  const allowedTiers = new Set(['core_transcript', 'timed_transcript', 'speaker_aware_transcript']);
  if (tiers.length === 0) {
    throw new Error(`${provider} model ${modelID} transcription.tiers must not be empty`);
  }
  if (responseFormats.length === 0) {
    throw new Error(`${provider} model ${modelID} transcription.response_formats must not be empty`);
  }
  for (const tier of tiers) {
    if (!allowedTiers.has(tier)) {
      throw new Error(`${provider} model ${modelID} transcription.tiers contains unsupported value: ${tier}`);
    }
  }
  const maxSpeakerCountRaw = raw.max_speaker_count;
  let maxSpeakerCount = null;
  if (typeof maxSpeakerCountRaw !== 'undefined' && maxSpeakerCountRaw !== null && String(maxSpeakerCountRaw).trim() !== '') {
    const numeric = Number(maxSpeakerCountRaw);
    if (!Number.isInteger(numeric) || numeric < 0) {
      throw new Error(`${provider} model ${modelID} transcription.max_speaker_count must be a non-negative integer`);
    }
    maxSpeakerCount = numeric;
  }
  const out = {
    tiers,
    response_formats: responseFormats,
  };
  if (Boolean(raw.supports_language)) {
    out.supports_language = true;
  }
  if (Boolean(raw.supports_prompt)) {
    out.supports_prompt = true;
  }
  if (Boolean(raw.supports_timestamps)) {
    out.supports_timestamps = true;
  }
  if (Boolean(raw.supports_diarization)) {
    out.supports_diarization = true;
  }
  if (maxSpeakerCount !== null) {
    if (!out.supports_diarization) {
      throw new Error(`${provider} model ${modelID} transcription.max_speaker_count requires supports_diarization=true`);
    }
    out.max_speaker_count = maxSpeakerCount;
  }
  const providerExtensions = normalizeProviderExtensions(raw.provider_extensions, provider, modelID, 'transcription');
  if (providerExtensions) {
    out.provider_extensions = providerExtensions;
  }
  return out;
}

export function normalizeImageRequestOptions(raw, provider, modelID) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const responseFormats = normalizeStringArray(raw.response_formats).map((value) => value.toLowerCase());
  const allowedResponseFormats = new Set(['b64_json', 'url']);
  if (responseFormats.length === 0) {
    throw new Error(`${provider} model ${modelID} image_request_options.response_formats must not be empty`);
  }
  for (const format of responseFormats) {
    if (!allowedResponseFormats.has(format)) {
      throw new Error(`${provider} model ${modelID} image_request_options.response_formats contains unsupported value: ${format}`);
    }
  }
  const maxImagesPerRequest = Number(raw.max_images_per_request);
  if (!Number.isInteger(maxImagesPerRequest) || maxImagesPerRequest <= 0 || maxImagesPerRequest > 16) {
    throw new Error(`${provider} model ${modelID} image_request_options.max_images_per_request must be an integer in 1..16`);
  }
  const out = {
    response_formats: responseFormats,
    max_images_per_request: maxImagesPerRequest,
    supports_negative_prompt: Boolean(raw.supports_negative_prompt),
    supports_reference_images: Boolean(raw.supports_reference_images),
    supports_mask: Boolean(raw.supports_mask),
    supports_seed: Boolean(raw.supports_seed),
    supports_size: Boolean(raw.supports_size),
    supports_aspect_ratio: Boolean(raw.supports_aspect_ratio),
    supports_quality: Boolean(raw.supports_quality),
    supports_style: Boolean(raw.supports_style),
  };
  if (raw.complexity_levels !== undefined) {
    const levels = normalizeStringArray(raw.complexity_levels);
    if (levels.length === 0 || levels.some(value => !['low', 'medium', 'high'].includes(value))) throw new Error(`${provider} ${modelID} image complexity levels invalid`);
    out.complexity_levels = levels;
  }
  if (raw.output_formats !== undefined) {
    const formats = normalizeStringArray(raw.output_formats);
    if (formats.length === 0 || formats.some(value => !['png', 'jpeg', 'webp', 'gif', 'svg'].includes(value))) throw new Error(`${provider} ${modelID} image output formats invalid`);
    out.output_formats = formats;
  }
  if (raw.supports_markup !== undefined) {
    if (typeof raw.supports_markup !== 'boolean' || raw.supports_markup && !out.supports_reference_images) throw new Error(`${provider} ${modelID} image markup requires source support`);
    out.supports_markup = raw.supports_markup;
  }
  if (raw.max_animation_frames !== undefined) {
    if (!Number.isInteger(raw.max_animation_frames) || raw.max_animation_frames < 2 || raw.max_animation_frames > 64 || !out.output_formats?.includes('gif')) throw new Error(`${provider} ${modelID} image animation limit invalid`);
    out.max_animation_frames = raw.max_animation_frames;
  }
  const providerExtensions = normalizeProviderExtensions(raw.provider_extensions, provider, modelID, 'image_request_options');
  if (providerExtensions) {
    out.provider_extensions = providerExtensions;
  }
  return out;
}

// normalizeEmbeddingCapability projects the K-MCAT-002 capability-conditional
// `embedding` block for `text.embed` models. It is the catalog authority for the
// model output dimension consumed by the runtime memory embedding profile
// resolver (K-MEM-004, K-AIEXEC-006). `dimension` MUST be a positive integer;
// missing or invalid material fails closed at generation time so the snapshot
// never carries an unusable embedding row.
export function normalizeEmbeddingCapability(raw, provider, modelID) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const dimensionRaw = raw.dimension;
  const dimension = Number(dimensionRaw);
  if (!Number.isInteger(dimension) || dimension <= 0) {
    throw new Error(`${provider} model ${modelID} embedding.dimension must be a positive integer`);
  }
  return { dimension };
}

export function normalizeSelectionProfiles(rawProfiles, provider, modelIndex) {
  if (!Array.isArray(rawProfiles)) {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const raw of rawProfiles) {
    if (!raw || typeof raw !== 'object') {
      throw new Error(`${provider} selection_profiles entries must be objects`);
    }
    const profileID = normalizeString(raw.profile_id);
    const capability = normalizeString(raw.capability).toLowerCase();
    const modelID = normalizeString(raw.model_id);
    const reviewedAt = normalizeString(raw.reviewed_at);
    const rationale = normalizeString(raw.rationale);
    const freshnessSLADays = Number(raw.freshness_sla_days);
    if (!profileID || !capability || !modelID || !reviewedAt) {
      throw new Error(`${provider} selection profile must include profile_id/capability/model_id/reviewed_at`);
    }
    if (!Number.isInteger(freshnessSLADays) || freshnessSLADays <= 0) {
      throw new Error(`${provider} selection profile ${profileID} freshness_sla_days must be a positive integer`);
    }
    if (!canonicalModelCapabilities.has(capability)) {
      throw new Error(`${provider} selection profile ${profileID} uses non-canonical capability token: ${capability}`);
    }
    const dedupeKey = profileID.toLowerCase();
    if (seen.has(dedupeKey)) {
      throw new Error(`${provider} duplicate selection profile id: ${profileID}`);
    }
    seen.add(dedupeKey);
    const model = modelIndex.get(modelID.toLowerCase());
    if (!model) {
      throw new Error(`${provider} selection profile ${profileID} references unknown model ${modelID}`);
    }
    const modelCapabilities = normalizeStringArray(model.capabilities).map((value) => value.toLowerCase());
    if (!modelCapabilities.includes(capability)) {
      throw new Error(`${provider} selection profile ${profileID} references model ${modelID} without capability ${capability}`);
    }
    out.push({
      provider,
      profile_id: profileID,
      capability,
      model_id: modelID,
      reviewed_at: reviewedAt,
      freshness_sla_days: freshnessSLADays,
      ...(rationale ? { rationale } : {}),
    });
  }
  return out;
}

export function selectionProfileModelID(selectionProfiles, profileID) {
  const match = Array.isArray(selectionProfiles)
    ? selectionProfiles.find((entry) => normalizeString(entry?.profile_id).toLowerCase() === String(profileID || '').trim().toLowerCase())
    : null;
  return normalizeString(match?.model_id);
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

// normalizeLocalHostRequirement projects a K-MCAT-032 variant host_requirement
// block. min_vram_bytes is required only when accelerator != cpu.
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

// normalizeLocalVariant projects one K-MCAT-032 variant. Every file MUST carry
// a sha256 hash; missing integrity material fails closed. The variant entry is
// the per-variant engine entry artifact; when omitted it defaults to
// install.entry (multi-file bundles share one canonical entry name, while
// per-quant GGUF variants each carry a distinct entry file).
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

// normalizeLocalReleaseArchive projects the pinned official release archive of
// one verified-release-archive offer. Declared files stay the installed data
// files below root; the archive integrity is separate transfer integrity.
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
  for (const file of files) {
    if (!canonicalLocalArchivePath(file)) {
      throw new Error(`${label} archive file path ${file} is not canonical`);
    }
  }
  return { file, format, sha256, size_bytes: sizeBytes, root };
}

const localPassiveModelTypes = new Set(['vae', 'clip', 'lora', 'controlnet', 'auxiliary']);

// normalizeLocalInstall projects a K-MCAT-032 install block. Runnable model
// rows carry a preferred engine compatibility fact; passive independent
// ModelAsset offer rows do not own execution-engine selection.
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
  if (installKind === "verified-github-commit-files" && (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/u.test(repo) || repo.includes("..") || !/^[0-9a-f]{40}$/u.test(revision))) { throw new Error(`${label} GitHub commit files require a canonical owner/repository and full commit`); }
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

// normalizeLocalVariantList projects a K-MCAT-032 variants array (shared by the
// main model row and by companion blocks), enforcing unique variant_id.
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

// normalizeLocalPlaneRow projects one independent local ModelAsset offer.
// Runnable rows require fitness; passive rows are identified by their closed
// model_type and carry no capability or execution-engine authority.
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
  const fitnessOptional = ['tts', 'stt', 'vision'].includes(normalizeString(model?.model_type).toLowerCase()) || normalizeStringArray(model?.capabilities).some(capability => ['music.transcribe', 'audio.separate'].includes(capability));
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
  // Image memory depends on the complete independently selected model set.
  // R031 forbids turning an unmeasured estimate into catalog fit evidence.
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
    // Context evidence comes from the model's GGUF metadata as one pair:
    // the authored capacity and the per-token KV bytes above the reference
    // context_length at which host requirements are authored.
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

// normalizePresets projects the K-MCAT-033 curated presets section. install
// level keys are fixed to minimal and recommended. Each slot.model_ref must
// resolve to a local-plane row whose capabilities include slot.capability.
export function normalizePresets(rawPresets, localPlaneByModelID, modelCapabilitiesByID) {
  if (rawPresets === undefined || rawPresets === null) {
    return undefined;
  }
  if (typeof rawPresets !== 'object' || Array.isArray(rawPresets)) {
    throw new Error('presets must be a mapping of install-level keys');
  }
  const allowedLevels = ['minimal', 'recommended'];
  for (const level of Object.keys(rawPresets)) {
    if (!allowedLevels.includes(level)) {
      throw new Error(`presets install level must be minimal or recommended, got: ${level}`);
    }
  }
  const out = {};
  for (const level of allowedLevels) {
    const preset = rawPresets[level];
    if (preset === undefined) {
      continue;
    }
    if (!preset || typeof preset !== 'object') {
      throw new Error(`presets.${level} must be an object`);
    }
    const factoryAlias = normalizeString(preset.factory_aiprofile_alias);
    if (!factoryAlias) {
      throw new Error(`presets.${level} missing factory_aiprofile_alias`);
    }
    const slotsRaw = Array.isArray(preset.slots) ? preset.slots : [];
    if (slotsRaw.length === 0) {
      throw new Error(`presets.${level} must declare at least one slot`);
    }
    const slots = [];
    const seenSlots = new Set();
    for (const slotRaw of slotsRaw) {
      const slotID = normalizeString(slotRaw?.slot);
      if (!slotID) {
        throw new Error(`presets.${level} slot entry missing slot id`);
      }
      if (seenSlots.has(slotID.toLowerCase())) {
        throw new Error(`presets.${level} duplicate slot: ${slotID}`);
      }
      seenSlots.add(slotID.toLowerCase());
      const capability = normalizeString(slotRaw?.capability);
      if (!canonicalModelCapabilities.has(capability)) {
        throw new Error(`presets.${level} slot ${slotID} capability is not a canonical token: ${capability}`);
      }
      if (capability === 'text.embed') {
        throw new Error(`presets.${level} slot ${slotID}: text.embed is not allowed as a preset slot`);
      }
      const modelRef = normalizeString(slotRaw?.model_ref);
      if (!modelRef) {
        throw new Error(`presets.${level} slot ${slotID} missing model_ref`);
      }
      const modelKey = modelRef.toLowerCase();
      if (!localPlaneByModelID.has(modelKey)) {
        throw new Error(`presets.${level} slot ${slotID} model_ref ${modelRef} does not resolve to a local-plane catalog row`);
      }
      const caps = modelCapabilitiesByID.get(modelKey) || [];
      if (!caps.map((value) => value.toLowerCase()).includes(capability.toLowerCase())) {
        throw new Error(`presets.${level} slot ${slotID} model_ref ${modelRef} does not declare capability ${capability}`);
      }
      const slot = {
        slot: slotID,
        capability,
        model_ref: modelRef,
        required: Boolean(slotRaw?.required),
      };
      if (slotRaw?.host_conditional !== undefined) {
        slot.host_conditional = Boolean(slotRaw.host_conditional);
      }
      slots.push(slot);
    }
    out[level] = {
      factory_aiprofile_alias: factoryAlias,
      slots,
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

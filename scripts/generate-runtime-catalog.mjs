#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import {
  assertNoRetiredCatalogSourceLayout,
  listProviderSourceDocs,
} from './lib/provider-source.mjs';
import {
  RETIRED_LOCAL_SLOT_FIELDS,
  RETIRED_MODEL_FIELDS,
  RETIRED_RUNTIME_FIELDS,
  RETIRED_TOP_LEVEL_FIELDS,
  assertNoRetiredFields,
  buildLanguageProfiles,
  buildSourceIndex,
  canonicalModelCapabilities,
  ensureVoiceSetID,
  fileExists,
  makeDynamicVoiceSetID,
  modelRequiresVoiceSupport,
  normalizeCloudModelProfile,
  normalizeCloudRuntime,
  normalizeEmbeddingDimension,
  normalizeID,
  normalizeLocalPlaneRow,
  normalizeProvider,
  normalizeSilentIgnoreFields,
  normalizeString,
  normalizeStringArray,
  normalizeWireDialectOverrides,
  normalizeYAML,
  parseVoiceDefinition,
  resolveCapabilities,
  resolveLangs,
  resolveOptionalPricing,
  resolveOptionalSourceRef,
  resolveUpdatedAt,
} from './lib/runtime-catalog-normalizers.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

const args = new Set(process.argv.slice(2));
const checkMode = args.has('--check');
const sourceDir = path.join(repoRoot, 'runtime', 'catalog', 'source');
const retiredSnapshotsDir = path.join(repoRoot, 'runtime', 'catalog', 'providers');
const cloudSnapshotsDir = path.join(repoRoot, 'runtime', 'catalog', 'cloud');
const scopeLabel = 'active';
const generateCommand = 'pnpm generate:runtime-catalog';

const allowedFeaturesByCapability = new Map([
  ['text.decide', new Set(['input.image', 'input.audio', 'input.video', 'input.pdf'])],
  ['text.generate', new Set(['input.image', 'input.audio', 'input.video', 'input.pdf'])],
  ['text.embed', new Set(['input.image'])],
  ['text.rerank', new Set(['input.image'])],
  ['image.generate', new Set(['input.image', 'input.mask'])],
  ['video.generate', new Set(['input.image', 'input.audio', 'input.video'])],
  ['world.generate', new Set(['input.image'])],
  ['music.generate', new Set(['input.audio'])],
  ['voice.create', new Set(['input.text', 'input.audio'])],
]);

function ensureUnderRepoRoot(absPath) {
  const rel = path.relative(repoRoot, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`generated_target must stay under repository root: ${absPath}`);
  }
}

function requirePositiveSafeInteger(value, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value;
}

export function localVariantContentId(variant, label) {
  const files = normalizeStringArray(variant?.files).sort((left, right) => (
    left < right ? -1 : left > right ? 1 : 0
  ));
  if (files.length === 0) throw new Error(`${label} has no files`);
  const digests = files.map((file) => {
    const value = normalizeString(variant?.hashes?.[file]).toLowerCase();
    if (!/^sha256:[0-9a-f]{64}$/u.test(value)) {
      throw new Error(`${label} file ${file} has no exact SHA-256`);
    }
    return value.slice('sha256:'.length);
  });
  if (digests.length === 1) return `sha256:${digests[0]}`;
  const hash = createHash('sha256');
  for (const digest of digests) hash.update(Buffer.from(digest, 'hex'));
  return `sha256:${hash.digest('hex')}`;
}

function normalizeLocalSlotRecommendations(rawRecommendations, models) {
  const recommendations = Array.isArray(rawRecommendations) ? rawRecommendations : [];
  const variants = new Map();
  for (const model of models) {
    for (const variant of Array.isArray(model?.variants) ? model.variants : []) {
      const variantId = normalizeString(variant?.variant_id);
      if (!variantId) continue;
      if (variants.has(variantId)) {
        throw new Error(`duplicate local variant ${variantId}`);
      }
      variants.set(variantId, {
        contentId: localVariantContentId(variant, `local variant ${variantId}`),
      });
    }
  }

  const seenRecipes = new Set();
  return recommendations.map((rec, recIndex) => {
    const label = `slot_recommendations[${recIndex}]`;
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      throw new Error(`${label} must be a mapping`);
    }
    assertNoRetiredFields(rec, RETIRED_LOCAL_SLOT_FIELDS, label);
    const recipeId = normalizeString(rec.recipe_id);
    const capabilityContract = normalizeString(rec.capability_contract);
    const title = normalizeString(rec.title);
    if (!recipeId || !capabilityContract || !title) {
      throw new Error(`${label} must include recipe_id, capability_contract, and title`);
    }
    if (seenRecipes.has(recipeId)) {
      throw new Error(`duplicate slot_recommendations recipe_id: ${recipeId}`);
    }
    seenRecipes.add(recipeId);

    const rawSlots = Array.isArray(rec.slots) ? rec.slots : [];
    if (rawSlots.length === 0) {
      throw new Error(`slot_recommendations ${recipeId} must declare at least one slot`);
    }
    const seenSlots = new Set();
    const slots = rawSlots.map((slot, slotIndex) => {
      const slotLabel = `slot_recommendations ${recipeId} slot[${slotIndex}]`;
      if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
        throw new Error(`${slotLabel} must be a mapping`);
      }
      assertNoRetiredFields(slot, RETIRED_LOCAL_SLOT_FIELDS, slotLabel);
      const slotId = normalizeString(slot.slot_id);
      if (!slotId || seenSlots.has(slotId)) {
        throw new Error(`slot_recommendations ${recipeId} has invalid or duplicate slot_id #${slotIndex}`);
      }
      seenSlots.add(slotId);
      const recommendedVariantIds = normalizeStringArray(slot.recommended_variant_ids);
      const recommendedContentIds = normalizeStringArray(recommendedVariantIds.map((variantId) => {
        const variant = variants.get(variantId);
        if (!variant) {
          throw new Error(`slot_recommendations ${recipeId} slot ${slotId} references unknown variant ${variantId}`);
        }
        return variant.contentId;
      }));
      return {
        slot_id: slotId,
        recommended_variant_ids: recommendedVariantIds,
        recommended_content_ids: recommendedContentIds,
      };
    });

    return {
      recipe_id: recipeId,
      capability_contract: capabilityContract,
      title,
      slots,
    };
  });
}

function normalizeVoiceCreationSource(value) {
  const normalized = normalizeString(value).toLowerCase();
  if (!normalized) {
    return '';
  }
  if (normalized === 'reference_audio' || normalized === 'text_description') {
    return normalized;
  }
  throw new Error(`voice creation source must be reference_audio or text_description, got: ${normalized}`);
}

function normalizeVoiceCreationRequestOptions(raw, provider, modelID, source) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${provider} voice creation model ${modelID} missing request_options`);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'provider_extensions')) {
    throw new Error(`${provider} voice creation model ${modelID} request_options contains retired schema field: provider_extensions`);
  }
  const out = {};
  const readExplicitBoolean = (field) => {
    if (typeof raw[field] !== 'boolean') {
      throw new Error(`${provider} voice creation model ${modelID} request_options.${field} must be explicit boolean`);
    }
    return raw[field];
  };
  const normalizeMode = (field) => {
    const value = normalizeString(raw[field]).toLowerCase();
    if (value !== 'unsupported' && value !== 'optional' && value !== 'required') {
      throw new Error(`${provider} voice creation model ${modelID} request_options.${field} must be unsupported|optional|required`);
    }
    return value;
  };

  if (source === 'reference_audio') {
    out.text_prompt_mode = normalizeMode('text_prompt_mode');
    out.supports_language_hints = readExplicitBoolean('supports_language_hints');
    out.supports_preferred_name = readExplicitBoolean('supports_preferred_name');
    out.reference_audio_uri_input = readExplicitBoolean('reference_audio_uri_input');
    out.reference_audio_bytes_input = readExplicitBoolean('reference_audio_bytes_input');
    if (!out.reference_audio_uri_input && !out.reference_audio_bytes_input) {
      throw new Error(`${provider} voice creation model ${modelID} must admit at least one reference audio input path`);
    }
    out.allowed_reference_audio_mime_types = normalizeStringArray(raw.allowed_reference_audio_mime_types).map((value) => value.toLowerCase());
    if (out.allowed_reference_audio_mime_types.length === 0) {
      throw new Error(`${provider} voice creation model ${modelID} request_options.allowed_reference_audio_mime_types must not be empty`);
    }
  } else if (source === 'text_description') {
    out.instruction_text_mode = normalizeMode('instruction_text_mode');
    out.preview_text_mode = normalizeMode('preview_text_mode');
    out.supports_language = readExplicitBoolean('supports_language');
    out.supports_preferred_name = readExplicitBoolean('supports_preferred_name');
  } else {
    throw new Error(`${provider} voice creation model ${modelID} uses unsupported source ${source}`);
  }

  return out;
}

export function generateProviderCatalog(doc) {
  const provider = normalizeProvider(doc?.provider);
  if (!provider) {
    throw new Error('provider is required');
  }
  const schemaVersion = Number(doc?.schema_version);
  if (schemaVersion !== 4) {
    throw new Error(`unsupported schema_version for ${provider}: ${doc?.schema_version} (expected 4)`);
  }
  assertNoRetiredFields(doc, RETIRED_TOP_LEVEL_FIELDS, provider);

  const catalogVersion = normalizeString(doc?.catalog_version);
  if (!catalogVersion) {
    throw new Error(`${provider} source is missing catalog_version`);
  }

  const runtime = doc?.runtime && typeof doc.runtime === 'object' ? doc.runtime : {};
  assertNoRetiredFields(runtime, RETIRED_RUNTIME_FIELDS, `${provider} runtime`);
  const runtimePlane = normalizeString(runtime.runtime_plane).toLowerCase();
  if (runtimePlane !== 'local' && runtimePlane !== 'remote') {
    throw new Error(`${provider} runtime.runtime_plane must be local or remote, got: ${runtimePlane}`);
  }
  const isLocal = runtimePlane === 'local';
  const cloudRuntime = !isLocal ? normalizeCloudRuntime(runtime, provider) : null;

  if (!isLocal && doc?.slot_recommendations !== undefined) {
    throw new Error(`${provider} Cloud provider must not declare slot_recommendations`);
  }
  if (isLocal && (
    (Array.isArray(doc?.voice_sets) && doc.voice_sets.length > 0)
    || (Array.isArray(doc?.voice_workflow_models) && doc.voice_workflow_models.length > 0)
    || (Array.isArray(doc?.model_workflow_bindings) && doc.model_workflow_bindings.length > 0)
    || (Array.isArray(doc?.voice_handle_policies) && doc.voice_handle_policies.length > 0)
  )) {
    throw new Error('local offers catalog must not declare Cloud voice_sets or voice workflow tables');
  }

  const defaults = doc?.defaults && typeof doc.defaults === 'object' ? doc.defaults : {};
  const defaultTextModel = normalizeString(defaults.default_text_model);
  const defaultModelType = normalizeString(defaults.model_type) || 'tts';
  const defaultCapabilities = normalizeStringArray(defaults.capabilities);
  const defaultContextWindowTokens = defaults.context_window_tokens === undefined
    ? 0
    : requirePositiveSafeInteger(defaults.context_window_tokens, `${provider} defaults.context_window_tokens`);
  const defaultPricing = defaults.pricing || null;

  const sourceIndex = buildSourceIndex(doc?.sources, provider, { allowEmpty: true });
  const languageProfiles = buildLanguageProfiles(doc?.language_profiles);

  const voiceSets = new Map();
  for (const voiceSet of Array.isArray(doc?.voice_sets) ? doc.voice_sets : []) {
    const voiceSetID = normalizeString(voiceSet?.voice_set_id);
    if (!voiceSetID) {
      continue;
    }
    voiceSets.set(voiceSetID, voiceSet);
  }

  const modelsOut = [];
  const voicesOut = [];
  const modelIDsSeen = new Set();
  const modelToVoiceCount = new Map();
  const staticSetToModels = new Map();
  const dynamicSetAggregates = new Map();

  for (const model of Array.isArray(doc?.models) ? doc.models : []) {
    const canonicalModelID = normalizeString(model?.model_id);
    if (!canonicalModelID) {
      throw new Error(`${provider} model entry missing model_id`);
    }
    assertNoRetiredFields(model, RETIRED_MODEL_FIELDS, `${provider} model ${canonicalModelID}`);

    const aliases = normalizeStringArray(model?.aliases);
    const expandedModelIDs = normalizeStringArray([canonicalModelID, ...aliases]);

    const modelType = normalizeString(model?.model_type) || defaultModelType;
    const family = normalizeString(model?.family).toLowerCase();
    const passiveLocalOffer = isLocal && ['vae', 'clip', 'lora', 'controlnet', 'auxiliary'].includes(modelType.toLowerCase());
    const capabilities = resolveCapabilities(defaultCapabilities, model?.capabilities, { allowEmpty: passiveLocalOffer });
    const normalizedCapabilities = capabilities.map((value) => normalizeString(value).toLowerCase());

    const features = normalizeStringArray(model?.features).map((value) => value.toLowerCase());
    if (features.length > 0) {
      const allowedFeatures = new Set();
      for (const capability of normalizedCapabilities) {
        for (const feature of allowedFeaturesByCapability.get(capability) || []) {
          allowedFeatures.add(feature);
        }
      }
      if (allowedFeatures.size === 0) {
        throw new Error(`${provider} model ${canonicalModelID} declares features without a feature-bearing capability contract`);
      }
      for (const feature of features) {
        if (!allowedFeatures.has(feature)) {
          throw new Error(`${provider} model ${canonicalModelID} feature ${feature} is not allowed by its capability contracts`);
        }
      }
    }

    const textGenerateCapable = normalizedCapabilities.includes('text.generate');
    const realtimeCapable = normalizedCapabilities.includes('realtime.interact');
    const declaresContextWindow = model?.context_window_tokens !== undefined;
    if (!isLocal && realtimeCapable && textGenerateCapable && !declaresContextWindow) {
      throw new Error(`${provider} model ${canonicalModelID} with realtime.interact must declare its own context_window_tokens; the text provider default is not a Realtime capacity`);
    }
    if (declaresContextWindow && !textGenerateCapable && !realtimeCapable) {
      throw new Error(`${provider} model ${canonicalModelID} declares context_window_tokens without text.generate or realtime.interact support`);
    }
    const contextWindowTokens = declaresContextWindow
      ? requirePositiveSafeInteger(model.context_window_tokens, `${provider} model ${canonicalModelID} context_window_tokens`)
      : (textGenerateCapable ? defaultContextWindowTokens : 0);

    const embeddingDimension = normalizeEmbeddingDimension(model?.embedding_dimension, provider, canonicalModelID);
    if (embeddingDimension > 0 && !normalizedCapabilities.includes('text.embed')) {
      throw new Error(`${provider} model ${canonicalModelID} declares embedding_dimension without text.embed support`);
    }

    const pricing = resolveOptionalPricing(defaultPricing, model?.pricing);

    const voiceConfig = model?.voice && typeof model.voice === 'object' ? model.voice : {};
    if (Object.prototype.hasOwnProperty.call(voiceConfig, 'request_options')) {
      throw new Error(`${provider} model ${canonicalModelID} voice contains retired schema field: request_options`);
    }
    const discoveryMode = normalizeString(voiceConfig.discovery_mode || model?.voice_discovery_mode);
    const supportsVoiceRefKinds = normalizeStringArray(voiceConfig.supports_voice_ref_kinds || model?.supports_voice_ref_kinds);
    const voiceLangsRef = normalizeString(voiceConfig.langs_ref || model?.langs_ref);
    const staticVoiceSetRef = normalizeString(voiceConfig.voice_set_ref || model?.preset_voice_set_ref || model?.voice_set_id);

    const allowedDiscoveryModes = new Set(['static_catalog', 'dynamic_user_scoped', 'mixed']);
    if (discoveryMode && !allowedDiscoveryModes.has(discoveryMode)) {
      throw new Error(`${provider} model ${canonicalModelID} has unsupported voice discovery_mode: ${discoveryMode}`);
    }

    const requiresVoice = !isLocal && modelRequiresVoiceSupport(capabilities, discoveryMode, staticVoiceSetRef);
    let resolvedVoiceSetID = '';
    let dynamicVoiceSet = false;
    let dynamicVoiceSetMode = '';
    if (requiresVoice) {
      if (!discoveryMode && !staticVoiceSetRef) {
        throw new Error(`${provider} model ${canonicalModelID} requires voice.discovery_mode or voice.voice_set_ref`);
      }
      if (discoveryMode === 'static_catalog' || discoveryMode === 'mixed' || staticVoiceSetRef) {
        if (!staticVoiceSetRef) {
          throw new Error(`${provider} model ${canonicalModelID} requires voice.voice_set_ref`);
        }
        if (discoveryMode && discoveryMode !== 'static_catalog' && discoveryMode !== 'mixed') {
          throw new Error(`${provider} model ${canonicalModelID} uses discovery_mode=${discoveryMode} with static voice_set_ref`);
        }
        if (!voiceSets.has(staticVoiceSetRef)) {
          throw new Error(`${provider} model ${canonicalModelID} references unknown voice_set ${staticVoiceSetRef}`);
        }
        resolvedVoiceSetID = ensureVoiceSetID(provider, staticVoiceSetRef);
      } else {
        dynamicVoiceSet = true;
        dynamicVoiceSetMode = discoveryMode || 'dynamic_user_scoped';
        const dynamicVoiceSetRef = normalizeString(voiceConfig.dynamic_voice_set_ref || model?.dynamic_voice_set_ref)
          || makeDynamicVoiceSetID(canonicalModelID);
        resolvedVoiceSetID = ensureVoiceSetID(provider, dynamicVoiceSetRef);
      }
    }

    const setDef = staticVoiceSetRef ? voiceSets.get(staticVoiceSetRef) : null;
    const modelSourceIDs = normalizeStringArray([
      ...normalizeStringArray(model?.source_ids),
      ...normalizeStringArray(setDef?.source_ids),
    ]);
    const modelLangs = resolveLangs({ ...model, langs_ref: voiceLangsRef || model?.langs_ref }, languageProfiles, []);
    const modelSourceRef = resolveOptionalSourceRef(modelSourceIDs, sourceIndex, `${provider} model ${canonicalModelID}`);

    if (isLocal && model?.profile !== undefined) {
      throw new Error(`local model ${canonicalModelID} must not declare Cloud profile`);
    }
    const profile = !isLocal
      ? normalizeCloudModelProfile(model?.profile, provider, canonicalModelID, normalizedCapabilities, features)
      : null;
    const wireDialectOverrides = !isLocal
      ? normalizeWireDialectOverrides(model?.wire_dialect_overrides, provider, canonicalModelID, normalizedCapabilities)
      : null;
    const silentIgnoreFields = !isLocal
      ? normalizeSilentIgnoreFields(model?.silent_ignore_fields)
      : null;

    const localPlane = isLocal ? normalizeLocalPlaneRow(model, canonicalModelID) : null;

    for (const entryModelID of expandedModelIDs) {
      const normalizedKey = entryModelID.toLowerCase();
      if (modelIDsSeen.has(normalizedKey)) {
        throw new Error(`${provider} duplicate model id after alias expansion: ${entryModelID}`);
      }
      modelIDsSeen.add(normalizedKey);

      const modelEntry = {
        model_id: entryModelID,
        provider,
        model_type: modelType,
        updated_at: resolveUpdatedAt(entryModelID, model?.updated_at),
        capabilities: [...capabilities],
      };

      const sourceApiModelID = normalizeString(model?.api_model_id);
      const apiModelID = sourceApiModelID || (isLocal || entryModelID === canonicalModelID ? '' : canonicalModelID);
      if (apiModelID) {
        modelEntry.api_model_id = apiModelID;
      }
      if (features.length > 0) {
        modelEntry.features = [...features];
      }
      if (isLocal && family) {
        modelEntry.family = family;
      }
      if (!isLocal && contextWindowTokens > 0) {
        modelEntry.context_window_tokens = contextWindowTokens;
      }
      if (embeddingDimension > 0) {
        modelEntry.embedding_dimension = embeddingDimension;
      }
      if (wireDialectOverrides) {
        modelEntry.wire_dialect_overrides = { ...wireDialectOverrides };
      }
      if (resolvedVoiceSetID) {
        modelEntry.voice_set_id = resolvedVoiceSetID;
        modelEntry.voice_discovery_mode = discoveryMode === 'mixed' ? 'mixed' : dynamicVoiceSet ? dynamicVoiceSetMode : 'static_catalog';
      }
      if (supportsVoiceRefKinds.length > 0) {
        modelEntry.voice_ref_kinds = [...supportsVoiceRefKinds];
      }
      if (profile) {
        modelEntry.profile = structuredClone(profile);
      }
      if (silentIgnoreFields) {
        modelEntry.silent_ignore_fields = [...silentIgnoreFields];
      }
      if (localPlane && entryModelID === canonicalModelID) {
        modelEntry.install = localPlane.install;
        modelEntry.variants = localPlane.variants;
        if (localPlane.fitness) {
          modelEntry.fitness = localPlane.fitness;
        }
      }
      if (pricing) {
        modelEntry.pricing = { ...pricing };
      }
      if (modelSourceRef) {
        modelEntry.source_ref = { ...modelSourceRef };
      }

      modelsOut.push(modelEntry);

      if (resolvedVoiceSetID && !dynamicVoiceSet) {
        const current = staticSetToModels.get(resolvedVoiceSetID) || [];
        current.push(entryModelID);
        staticSetToModels.set(resolvedVoiceSetID, current);
      }
      if (resolvedVoiceSetID && dynamicVoiceSet) {
        const aggregate = dynamicSetAggregates.get(resolvedVoiceSetID) || {
          modelIDs: [],
          langs: [],
          sourceIDs: [],
          discoveryMode: dynamicVoiceSetMode,
        };
        if (aggregate.discoveryMode && aggregate.discoveryMode !== dynamicVoiceSetMode) {
          throw new Error(`${provider} dynamic set ${resolvedVoiceSetID} mixes discovery_mode values`);
        }
        aggregate.discoveryMode = dynamicVoiceSetMode;
        aggregate.modelIDs = normalizeStringArray([...aggregate.modelIDs, entryModelID]);
        aggregate.langs = normalizeStringArray([...aggregate.langs, ...modelLangs]);
        aggregate.sourceIDs = normalizeStringArray([...aggregate.sourceIDs, ...modelSourceIDs]);
        dynamicSetAggregates.set(resolvedVoiceSetID, aggregate);
      }
    }
  }

  for (const [setID, modelIDs] of staticSetToModels.entries()) {
    const shortSetID = setID.includes(':') ? setID.slice(setID.indexOf(':') + 1) : setID;
    const setDef = voiceSets.get(shortSetID);
    if (!setDef) {
      throw new Error(`${provider} static set ${setID} not found in voice_sets`);
    }
    const setLangs = resolveLangs(setDef, languageProfiles, []);
    const setSourceIDs = normalizeStringArray(setDef?.source_ids);
    const voices = Array.isArray(setDef?.voices) ? setDef.voices : [];
    if (voices.length === 0) {
      throw new Error(`${provider} static set ${setID} has no voices`);
    }

    for (const rawVoice of voices) {
      const parsed = parseVoiceDefinition(rawVoice, setLangs);
      const voiceLangs = parsed.langs || resolveLangs(parsed.raw, languageProfiles, setLangs);
      if (voiceLangs.length === 0) {
        throw new Error(`${provider} voice ${parsed.voiceID} in ${setID} has no langs`);
      }

      let voiceModelIDs = modelIDs;
      if (parsed.modelIDs.length > 0) {
        const modelLookup = new Map(modelIDs.map((id) => [id.toLowerCase(), id]));
        voiceModelIDs = [];
        for (const requestedModelID of parsed.modelIDs) {
          const mapped = modelLookup.get(requestedModelID.toLowerCase());
          if (!mapped) {
            throw new Error(`${provider} voice ${parsed.voiceID} references model ${requestedModelID} outside set ${setID}`);
          }
          voiceModelIDs.push(mapped);
        }
      }
      voiceModelIDs = normalizeStringArray(voiceModelIDs);
      if (voiceModelIDs.length === 0) {
        throw new Error(`${provider} voice ${parsed.voiceID} in ${setID} has empty model_ids`);
      }

      for (const modelID of voiceModelIDs) {
        modelToVoiceCount.set(modelID.toLowerCase(), (modelToVoiceCount.get(modelID.toLowerCase()) || 0) + 1);
      }

      const voiceSourceRef = resolveOptionalSourceRef(
        [...parsed.sourceIDs, ...setSourceIDs],
        sourceIndex,
        `${provider} voice ${parsed.voiceID} in ${setID}`,
      );
      const voiceEntry = {
        voice_id: parsed.voiceID,
        voice_set_id: setID,
        provider,
        name: parsed.name,
        langs: [...voiceLangs],
        model_ids: [...voiceModelIDs],
      };
      if (voiceSourceRef) {
        voiceEntry.source_ref = voiceSourceRef;
      }
      voicesOut.push(voiceEntry);
    }
  }

  for (const [setID, aggregate] of dynamicSetAggregates.entries()) {
    const langs = normalizeStringArray(aggregate.langs);
    if (langs.length === 0) {
      throw new Error(`${provider} dynamic set ${setID} has empty langs`);
    }
    const modelIDs = normalizeStringArray(aggregate.modelIDs);
    if (modelIDs.length === 0) {
      throw new Error(`${provider} dynamic set ${setID} has empty model_ids`);
    }

    for (const modelID of modelIDs) {
      modelToVoiceCount.set(modelID.toLowerCase(), (modelToVoiceCount.get(modelID.toLowerCase()) || 0) + 1);
    }

    const dynamicSourceRef = resolveOptionalSourceRef(
      aggregate.sourceIDs,
      sourceIndex,
      `${provider} dynamic voice set ${setID}`,
    );
    const voiceEntry = {
      voice_id: 'user-custom',
      voice_set_id: setID,
      provider,
      name: 'User Custom Voice',
      langs: [...langs],
      model_ids: [...modelIDs],
    };
    if (dynamicSourceRef) {
      voiceEntry.source_ref = dynamicSourceRef;
    }
    voicesOut.push(voiceEntry);
  }

  if (!isLocal) {
    for (const model of modelsOut) {
      const capabilities = normalizeStringArray(model.capabilities);
      const requiresVoice = capabilities.some((capability) => normalizeString(capability).toLowerCase() === 'audio.synthesize');
      if (!requiresVoice) {
        continue;
      }
      const key = normalizeID(model.model_id);
      if ((modelToVoiceCount.get(key) || 0) === 0) {
        throw new Error(`${provider} model ${model.model_id} has no generated voice mapping`);
      }
    }
  }

  if (isLocal) {
    const slotRecommendationsOut = normalizeLocalSlotRecommendations(doc?.slot_recommendations, modelsOut);
    const result = {
      schema_version: 4,
      provider,
      catalog_version: catalogVersion,
      models: modelsOut,
    };
    if (slotRecommendationsOut.length > 0) {
      result.slot_recommendations = slotRecommendationsOut;
    }
    return result;
  }

  const workflowModelTypeByID = new Map();
  const workflowModelsOut = [];
  for (const workflowModel of Array.isArray(doc?.voice_workflow_models) ? doc.voice_workflow_models : []) {
    const workflowModelID = normalizeString(workflowModel?.workflow_model_id);
    if (!workflowModelID) {
      throw new Error(`${provider} voice_workflow_models entry missing workflow_model_id`);
    }
    const workflowType = normalizeVoiceCreationSource(workflowModel?.workflow_type);
    if (!workflowType) {
      throw new Error(`${provider} workflow model ${workflowModelID} missing workflow_type`);
    }
    const workflowKey = workflowModelID.toLowerCase();
    if (workflowModelTypeByID.has(workflowKey)) {
      throw new Error(`${provider} duplicate workflow_model_id: ${workflowModelID}`);
    }

    const targetModelRefs = normalizeStringArray(workflowModel?.target_model_refs);
    if (targetModelRefs.length === 0) {
      throw new Error(`${provider} workflow model ${workflowModelID} must include target_model_refs`);
    }
    for (const modelID of targetModelRefs) {
      if (!modelIDsSeen.has(modelID.toLowerCase())) {
        throw new Error(`${provider} workflow model ${workflowModelID} references unknown target model ${modelID}`);
      }
    }

    const workflowFamily = normalizeString(workflowModel?.workflow_family);
    if (!workflowFamily) {
      throw new Error(`${provider} workflow model ${workflowModelID} missing workflow_family`);
    }
    const inputContractRef = normalizeString(workflowModel?.input_contract_ref);
    const outputPersistence = normalizeString(workflowModel?.output_persistence);
    const requestOptions = normalizeVoiceCreationRequestOptions(
      workflowModel?.request_options,
      provider,
      workflowModelID,
      workflowType,
    );
    const langs = resolveLangs(workflowModel, languageProfiles, []);
    const sourceRef = resolveOptionalSourceRef(
      workflowModel?.source_ids,
      sourceIndex,
      `${provider} workflow model ${workflowModelID}`,
    );

    const entry = {
      workflow_model_id: workflowModelID,
      workflow_type: workflowType,
      workflow_family: workflowFamily,
      input_contract_ref: inputContractRef,
      output_persistence: outputPersistence,
      request_options: requestOptions,
      target_model_refs: targetModelRefs,
    };
    if (sourceRef) {
      entry.source_ref = sourceRef;
    }
    if (langs.length > 0) {
      entry.langs = langs;
    }
    workflowModelsOut.push(entry);
    workflowModelTypeByID.set(workflowKey, workflowType);
  }

  const modelWorkflowBindingsOut = [];
  for (const binding of Array.isArray(doc?.model_workflow_bindings) ? doc.model_workflow_bindings : []) {
    const modelID = normalizeString(binding?.model_id);
    if (!modelID) {
      throw new Error(`${provider} model_workflow_bindings entry missing model_id`);
    }
    if (!modelIDsSeen.has(modelID.toLowerCase())) {
      throw new Error(`${provider} model_workflow_bindings references unknown model ${modelID}`);
    }

    const workflowModelRefs = normalizeStringArray(binding?.workflow_model_refs);
    if (workflowModelRefs.length === 0) {
      throw new Error(`${provider} model_workflow_bindings for ${modelID} must include workflow_model_refs`);
    }

    const inferredTypes = [];
    for (const workflowRef of workflowModelRefs) {
      const workflowType = workflowModelTypeByID.get(workflowRef.toLowerCase());
      if (!workflowType) {
        throw new Error(`${provider} model_workflow_bindings for ${modelID} references unknown workflow model ${workflowRef}`);
      }
      inferredTypes.push(workflowType);
    }

    const declaredWorkflowTypes = normalizeStringArray(binding?.workflow_types).map((value) => normalizeVoiceCreationSource(value));
    const workflowTypes = declaredWorkflowTypes.length > 0
      ? normalizeStringArray(declaredWorkflowTypes)
      : normalizeStringArray(inferredTypes);
    if (workflowTypes.length === 0) {
      throw new Error(`${provider} model_workflow_bindings for ${modelID} has empty workflow_types`);
    }
    for (const workflowType of workflowTypes) {
      if (!inferredTypes.includes(workflowType)) {
        throw new Error(`${provider} model_workflow_bindings for ${modelID} declares workflow_type ${workflowType} not covered by workflow_model_refs`);
      }
    }

    modelWorkflowBindingsOut.push({
      model_id: modelID,
      workflow_model_refs: workflowModelRefs,
      workflow_types: workflowTypes,
    });
  }

  const voiceHandlePoliciesOut = [];
  for (const policy of Array.isArray(doc?.voice_handle_policies) ? doc.voice_handle_policies : []) {
    const policyID = normalizeString(policy?.policy_id);
    if (!policyID) {
      throw new Error(`${provider} voice_handle_policies entry missing policy_id`);
    }

    const appliesToWorkflowTypes = normalizeStringArray(policy?.applies_to_workflow_types)
      .map((value) => normalizeVoiceCreationSource(value));
    if (appliesToWorkflowTypes.length === 0) {
      throw new Error(`${provider} voice handle policy ${policyID} must include applies_to_workflow_types`);
    }

    const persistence = normalizeString(policy?.persistence);
    if (!persistence) {
      throw new Error(`${provider} voice handle policy ${policyID} missing persistence`);
    }
    const defaultTTL = normalizeString(policy?.default_ttl);
    if (!defaultTTL) {
      throw new Error(`${provider} voice handle policy ${policyID} missing default_ttl`);
    }
    const scope = normalizeString(policy?.scope);
    if (!scope) {
      throw new Error(`${provider} voice handle policy ${policyID} missing scope`);
    }
    const deleteSemantics = normalizeString(policy?.delete_semantics);
    if (!deleteSemantics) {
      throw new Error(`${provider} voice handle policy ${policyID} missing delete_semantics`);
    }

    const sourceRef = resolveOptionalSourceRef(
      policy?.source_ids,
      sourceIndex,
      `${provider} voice handle policy ${policyID}`,
    );
    const entry = {
      policy_id: policyID,
      applies_to_workflow_types: appliesToWorkflowTypes,
      persistence,
      default_ttl: defaultTTL,
      scope,
      delete_semantics: deleteSemantics,
      runtime_reconciliation_required: Boolean(policy?.runtime_reconciliation_required),
    };
    if (sourceRef) {
      entry.source_ref = sourceRef;
    }
    voiceHandlePoliciesOut.push(entry);
  }

  if (workflowModelsOut.length > 0 && voiceHandlePoliciesOut.length === 0) {
    throw new Error(`${provider} voice_workflow_models require voice_handle_policies`);
  }

  const result = {
    schema_version: 4,
    provider,
    catalog_version: catalogVersion,
    runtime: cloudRuntime,
    ...(defaultTextModel ? { default_text_model: defaultTextModel } : {}),
    models: modelsOut,
    voices: voicesOut,
  };
  if (workflowModelsOut.length > 0) {
    result.voice_workflow_models = workflowModelsOut;
  }
  if (modelWorkflowBindingsOut.length > 0) {
    result.model_workflow_bindings = modelWorkflowBindingsOut;
  }
  if (voiceHandlePoliciesOut.length > 0) {
    result.voice_handle_policies = voiceHandlePoliciesOut;
  }
  return result;
}

function loadSourceDocs() {
  assertNoRetiredCatalogSourceLayout(sourceDir);
  const entries = listProviderSourceDocs(sourceDir);
  if (entries.length === 0) {
    throw new Error(`no source providers found in ${sourceDir}`);
  }
  return entries;
}

async function generateOne(sourceEntry) {
  const doc = sourceEntry.doc;
  if (!doc || typeof doc !== 'object') {
    throw new Error(`invalid YAML object: ${path.relative(repoRoot, sourceEntry.absPath)}`);
  }
  const generatedTarget = normalizeString(doc.generated_target);
  if (!generatedTarget) {
    throw new Error(`${path.relative(repoRoot, sourceEntry.absPath)} missing generated_target`);
  }

  const outputDoc = generateProviderCatalog(doc);
  const rendered = normalizeYAML(YAML.stringify(outputDoc, { lineWidth: 0 }));
  const outputPath = path.resolve(repoRoot, generatedTarget);
  ensureUnderRepoRoot(outputPath);

  if (checkMode) {
    if (!(await fileExists(outputPath))) {
      throw new Error(`runtime catalog file missing: ${path.relative(repoRoot, outputPath)}\nrun \`${generateCommand}\` to regenerate.`);
    }
    const current = normalizeYAML(await fs.readFile(outputPath, 'utf8'));
    if (current !== rendered) {
      throw new Error(`runtime catalog drift detected: ${path.relative(repoRoot, outputPath)}\nrun \`${generateCommand}\` to regenerate.`);
    }
    return {
      provider: outputDoc.provider,
      outputPath,
      modelCount: outputDoc.models.length,
      voiceCount: Array.isArray(outputDoc.voices) ? outputDoc.voices.length : 0,
      changed: false,
    };
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, rendered, 'utf8');
  return {
    provider: outputDoc.provider,
    outputPath,
    modelCount: outputDoc.models.length,
    voiceCount: Array.isArray(outputDoc.voices) ? outputDoc.voices.length : 0,
    changed: true,
  };
}

async function main() {
  if (await fileExists(retiredSnapshotsDir)) {
    throw new Error(`retired snapshot directory must not exist: ${path.relative(repoRoot, retiredSnapshotsDir)}`);
  }

  const sourceFiles = loadSourceDocs();
  const results = [];
  const expectedCloudFiles = new Set();
  for (const sourceEntry of sourceFiles) {
    const res = await generateOne(sourceEntry);
    results.push(res);
    if (path.dirname(res.outputPath) === cloudSnapshotsDir) {
      expectedCloudFiles.add(path.basename(res.outputPath));
    }
  }

  if (await fileExists(cloudSnapshotsDir)) {
    const entries = await fs.readdir(cloudSnapshotsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && /\.ya?ml$/iu.test(entry.name) && !expectedCloudFiles.has(entry.name)) {
        throw new Error(`unexpected stale cloud catalog snapshot: ${path.relative(repoRoot, path.join(cloudSnapshotsDir, entry.name))}`);
      }
    }
  }

  if (checkMode) {
    process.stdout.write(`runtime catalog ${scopeLabel} source snapshots are up-to-date (${results.length} providers)\n`);
    return;
  }
  for (const result of results) {
    process.stdout.write(
      `generated runtime catalog ${scopeLabel}: ${result.provider} models=${result.modelCount} voices=${result.voiceCount} -> ${path.relative(repoRoot, result.outputPath)}\n`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`generate-runtime-catalog failed: ${String(error)}\n`);
    process.exitCode = 1;
  });
}

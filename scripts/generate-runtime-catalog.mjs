#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { listProviderSourceDocs } from './lib/provider-source.mjs';
import { providerCapabilityDeclaration } from './lib/provider-capability-declaration.mjs';
import {
  buildLanguageProfiles,
  buildSourceIndex,
  ensureVoiceSetID,
  fileExists,
  makeDynamicVoiceSetID,
  modelRequiresVoiceSupport,
  normalizeDynamicInventory,
  normalizeImageRequestOptions,
  normalizeID,
  normalizeInventoryMode,
  normalizeProvider,
  normalizeSelectionProfiles,
  normalizeString,
  normalizeStringArray,
  normalizeYAML,
  normalizeTranscriptionOptions,
  normalizeVideoGeneration,
  normalizeVoiceRequestOptions,
  normalizeEmbeddingCapability,
  normalizeLocalPlaneRow,
  normalizePresets,
  normalizeProviderExtensions,
  parseVoiceDefinition,
  resolveLangs,
  resolvePricing,
  resolveSourceRef,
  resolveUpdatedAt,
  selectionProfileModelID,
} from './lib/runtime-catalog-normalizers.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

const args = new Set(process.argv.slice(2));
const checkMode = args.has('--check');
const sourceDir = path.join(
  repoRoot,
  'runtime',
  'catalog',
  'source',
  'providers',
);
const scopeLabel = 'active';
const generateCommand = 'pnpm generate:runtime-catalog';

const canonicalModelCapabilities = new Set([
  'text.generate',
  'text.embed',
  'image.generate',
  'image.upscale',
  'video.upscale',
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
  'text.rerank',
  'music.generate',
  'music.transcribe',
  'audio.voice.convert',
  'voice.create',
  'realtime.interact',
]);

const allowedFeaturesByCapability = new Map([
  ['text.generate', new Set(['input.image', 'input.audio', 'input.video', 'input.pdf'])],
  ['text.embed', new Set(['input.image'])],
  ['text.rerank', new Set(['input.image'])],
  ['image.generate', new Set(['input.image', 'input.mask'])],
  ['video.generate', new Set(['input.image'])],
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

function normalizeLocalLoadoutRecipes(rawRecipes, models) {
  const recipes = Array.isArray(rawRecipes) ? rawRecipes : [];
  const variants = new Map();
  const addVariant = (variant, owner) => {
    const variantId = normalizeString(variant?.variant_id);
    if (!variantId) return;
    if (variants.has(variantId)) throw new Error(`duplicate local variant ${variantId}`);
    const files = normalizeStringArray(variant?.files);
    variants.set(variantId, {
      contentId: localVariantContentId(variant, `${owner} variant ${variantId}`),
      hashes: new Map(files.map((file) => [file, normalizeString(variant?.hashes?.[file]).toLowerCase()])),
    });
  };
  for (const model of models) {
    for (const variant of Array.isArray(model?.variants) ? model.variants : []) {
      addVariant(variant, 'local');
    }
  }
  const seenRecipes = new Set();
  return recipes.map((recipe, recipeIndex) => {
    const label = `loadout recipe #${recipeIndex}`;
    const recipeId = normalizeString(recipe?.recipe_id);
    const revision = normalizeString(recipe?.revision);
    const title = normalizeString(recipe?.title);
    const capabilityContract = normalizeString(recipe?.capability_contract);
    const implementationId = normalizeString(recipe?.implementation_id);
    const driverId = normalizeString(recipe?.driver_id);
    const driverDialect = normalizeString(recipe?.driver_dialect);
    if (!recipeId || !revision || !title || !capabilityContract || !implementationId || !driverId || !driverDialect) {
      throw new Error(`${label} has incomplete identity`);
    }
    if (seenRecipes.has(recipeId)) throw new Error(`duplicate loadout recipe ${recipeId}`);
    seenRecipes.add(recipeId);
    const rawSlots = Array.isArray(recipe?.slot_metadata) ? recipe.slot_metadata : [];
    if (rawSlots.length === 0) throw new Error(`loadout recipe ${recipeId} has no slot_metadata`);
    const seenSlots = new Set();
    const slotMetadata = rawSlots.map((slot, slotIndex) => {
      const slotId = normalizeString(slot?.slot_id);
      const displayLabel = normalizeString(slot?.display_label);
      if (!slotId || !displayLabel || seenSlots.has(slotId)) {
        throw new Error(`loadout recipe ${recipeId} has invalid or duplicate slot_metadata #${slotIndex}`);
      }
      seenSlots.add(slotId);
      const recommendedVariantIds = normalizeStringArray(slot?.recommended_variant_ids);
      const recommendedContentIds = normalizeStringArray(recommendedVariantIds.map((variantId) => {
        const variant = variants.get(variantId);
        if (!variant) throw new Error(`loadout recipe ${recipeId} references unknown variant ${variantId}`);
        return variant.contentId;
      }));
      const modelContract = slot?.model_contract;
      if (!modelContract || typeof modelContract !== 'object' || Array.isArray(modelContract) || Object.keys(modelContract).length === 0) {
        throw new Error(`loadout recipe ${recipeId} slot ${slotId} has no model_contract`);
      }
      return {
        slot_id: slotId,
        display_label: displayLabel,
        recommended_variant_ids: recommendedVariantIds,
        recommended_content_ids: recommendedContentIds,
        model_contract: structuredClone(modelContract),
      };
    });
    const hasCustody = Object.prototype.hasOwnProperty.call(recipe, 'custody');
    let custody;
    if (hasCustody) {
      if (!Array.isArray(recipe.custody)) {
        throw new Error(`loadout recipe ${recipeId} custody must be an array`);
      }
      const recommendedVariants = slotMetadata.flatMap((slot) => (
        slot.recommended_variant_ids.map((variantId) => variants.get(variantId))
      ));
      const seenCustodyFiles = new Set();
      custody = recipe.custody.map((item, custodyIndex) => {
        const file = normalizeString(item?.file);
        const sha256 = normalizeString(item?.sha256).toLowerCase();
        const source = normalizeString(item?.source);
        const role = normalizeString(item?.role);
        if (!file || !source || !role || !/^sha256:[0-9a-f]{64}$/u.test(sha256)) {
          throw new Error(`loadout recipe ${recipeId} has invalid custody #${custodyIndex}`);
        }
        if (seenCustodyFiles.has(file)) {
          throw new Error(`loadout recipe ${recipeId} has duplicate custody file ${file}`);
        }
        seenCustodyFiles.add(file);
        if (source === 'catalog-variant' && !recommendedVariants.some((variant) => variant?.hashes.get(file) === sha256)) {
          throw new Error(`loadout recipe ${recipeId} custody file ${file} is not pinned by a recommended catalog variant`);
        }
        return { file, sha256, source, role };
      });
    }
    return {
      recipe_id: recipeId,
      revision,
      title,
      capability_contract: capabilityContract,
      implementation_id: implementationId,
      driver_id: driverId,
      driver_dialect: driverDialect,
      default_options: recipe?.default_options && typeof recipe.default_options === 'object' && !Array.isArray(recipe.default_options)
        ? structuredClone(recipe.default_options)
        : {},
      supported_features: normalizeStringArray(recipe?.supported_features),
      ...(hasCustody ? { custody } : {}),
      slot_metadata: slotMetadata,
    };
  });
}

function resolveCapabilities(defaultCaps, overrideCaps, { allowEmpty = false } = {}) {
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

  const providerExtensions = normalizeProviderExtensions(raw.provider_extensions, provider, modelID, 'request_options');
  if (providerExtensions) {
    out.provider_extensions = providerExtensions;
  }
  return out;
}

export function generateProviderCatalog(doc) {
  const provider = normalizeProvider(doc?.provider);
  if (!provider) {
    throw new Error('provider is required');
  }
  const schemaVersion = Number(doc?.schema_version);
  if (schemaVersion !== 3) {
    throw new Error(`unsupported schema_version for ${provider}: ${doc?.schema_version}`);
  }

  const defaults = doc?.defaults && typeof doc.defaults === 'object' ? doc.defaults : {};
  const defaultTextModel = normalizeString(defaults.default_text_model);
  const defaultModelType = normalizeString(defaults.model_type) || 'tts';
  const defaultCapabilities = normalizeStringArray(defaults.capabilities);
  const defaultContextWindowTokens = defaults.context_window_tokens === undefined
    ? 0
    : requirePositiveSafeInteger(defaults.context_window_tokens, `${provider} defaults.context_window_tokens`);
  const defaultPricing = defaults.pricing || {};
  const catalogVersion = normalizeString(doc?.catalog_version);
  if (!catalogVersion) {
    throw new Error(`${provider} source is missing catalog_version`);
  }

  const sourceIndex = buildSourceIndex(doc?.sources, provider);
  const languageProfiles = buildLanguageProfiles(doc?.language_profiles);
  const runtime = doc?.runtime && typeof doc.runtime === 'object' ? doc.runtime : {};
  const inventoryMode = normalizeInventoryMode(runtime.inventory_mode);
  const dynamicInventory = inventoryMode === 'dynamic_endpoint'
    ? normalizeDynamicInventory(runtime.dynamic_inventory, provider)
    : null;

  if (inventoryMode === 'dynamic_endpoint') {
    if ((Array.isArray(doc?.models) ? doc.models.length : 0) > 0) {
      throw new Error(`${provider} dynamic_endpoint providers must not declare static models`);
    }
    if ((Array.isArray(doc?.selection_profiles) ? doc.selection_profiles.length : 0) > 0) {
      throw new Error(`${provider} dynamic_endpoint providers must not declare selection_profiles`);
    }
    if (defaultTextModel) {
      throw new Error(`${provider} dynamic_endpoint providers must not declare defaults.default_text_model`);
    }
    if ((Array.isArray(doc?.voice_sets) ? doc.voice_sets.length : 0) > 0
      || (Array.isArray(doc?.voice_workflow_models) ? doc.voice_workflow_models.length : 0) > 0
      || (Array.isArray(doc?.model_workflow_bindings) ? doc.model_workflow_bindings.length : 0) > 0
      || (Array.isArray(doc?.voice_handle_policies) ? doc.voice_handle_policies.length : 0) > 0) {
      throw new Error(`${provider} dynamic_endpoint providers must not declare voice/workflow catalog rows`);
    }
  }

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

  for (const model of inventoryMode === 'static_source' && Array.isArray(doc?.models) ? doc.models : []) {
    const canonicalModelID = normalizeString(model?.model_id);
    if (!canonicalModelID) {
      throw new Error(`${provider} model entry missing model_id`);
    }
    const aliases = normalizeStringArray(model?.aliases);
    const expandedModelIDs = normalizeStringArray([canonicalModelID, ...aliases]);

    const modelType = normalizeString(model?.model_type) || defaultModelType;
    const family = normalizeString(model?.family).toLowerCase();
    const passiveLocalOffer = runtime.runtime_plane === 'local' && ['vae', 'clip', 'lora', 'controlnet', 'auxiliary'].includes(modelType.toLowerCase());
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
    if (runtime.runtime_plane !== 'local' && realtimeCapable && textGenerateCapable && !declaresContextWindow) {
      throw new Error(`${provider} model ${canonicalModelID} with realtime.interact must declare its own context_window_tokens; the text provider default is not a Realtime capacity`);
    }
    if (declaresContextWindow && !textGenerateCapable && !realtimeCapable) {
      throw new Error(`${provider} model ${canonicalModelID} declares context_window_tokens without text.generate or realtime.interact support`);
    }
    const contextWindowTokens = declaresContextWindow
      ? requirePositiveSafeInteger(model.context_window_tokens, `${provider} model ${canonicalModelID} context_window_tokens`)
      : defaultContextWindowTokens;
    if (runtime.runtime_plane !== 'local' && textGenerateCapable && contextWindowTokens === 0) {
      throw new Error(`${provider} model ${canonicalModelID} with text.generate requires model or defaults.context_window_tokens`);
    }
    const pricing = resolvePricing(defaultPricing, model?.pricing);

    const voiceConfig = model?.voice && typeof model.voice === 'object' ? model.voice : {};
    const discoveryMode = normalizeString(voiceConfig.discovery_mode || model?.voice_discovery_mode);
    const supportsVoiceRefKinds = normalizeStringArray(voiceConfig.supports_voice_ref_kinds || model?.supports_voice_ref_kinds);
    const voiceLangsRef = normalizeString(voiceConfig.langs_ref || model?.langs_ref);
    const staticVoiceSetRef = normalizeString(voiceConfig.voice_set_ref || model?.preset_voice_set_ref || model?.voice_set_id);
    const voiceRequestOptions = normalizeVoiceRequestOptions(voiceConfig.request_options, provider, canonicalModelID);
    const transcription = normalizeTranscriptionOptions(model?.transcription, provider, canonicalModelID);
    const imageRequestOptions = normalizeImageRequestOptions(model?.image_request_options, provider, canonicalModelID);
	if (imageRequestOptions?.supports_reference_images && !features.includes('input.image')) {
	  throw new Error(`${provider} model ${canonicalModelID} declares reference-image support without feature input.image`);
	}
	if (imageRequestOptions?.supports_mask && !features.includes('input.mask')) {
	  throw new Error(`${provider} model ${canonicalModelID} declares mask support without feature input.mask`);
	}
    const embedding = normalizeEmbeddingCapability(model?.embedding, provider, canonicalModelID);
    const allowedDiscoveryModes = new Set(['static_catalog', 'dynamic_user_scoped', 'mixed']);
    if (discoveryMode && !allowedDiscoveryModes.has(discoveryMode)) {
      throw new Error(`${provider} model ${canonicalModelID} has unsupported voice discovery_mode: ${discoveryMode}`);
    }

    const requiresVoice = modelRequiresVoiceSupport(capabilities, discoveryMode, staticVoiceSetRef);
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
    const modelSourceRef = resolveSourceRef(modelSourceIDs, sourceIndex, `${provider} model ${canonicalModelID}`);

    const videoGeneration = normalizeVideoGeneration(model?.video_generation);
    if (
      videoGeneration?.modes.some((mode) => mode !== 't2v')
      && !features.includes('input.image')
    ) {
      throw new Error(`${provider} model ${canonicalModelID} declares image-conditioned video modes without feature input.image`);
    }
    const localPlane = runtime.runtime_plane === 'local'
      ? normalizeLocalPlaneRow(model, canonicalModelID)
      : null;
    if (voiceRequestOptions && !requiresVoice) {
      throw new Error(`${provider} model ${canonicalModelID} declares voice.request_options without audio.synthesize support`);
    }
    if (transcription && !capabilities.map((value) => value.toLowerCase()).includes('audio.transcribe')) {
      throw new Error(`${provider} model ${canonicalModelID} declares transcription metadata without audio.transcribe support`);
    }
    if (imageRequestOptions && !capabilities.map((value) => value.toLowerCase()).includes('image.generate')) {
      throw new Error(`${provider} model ${canonicalModelID} declares image_request_options without image.generate support`);
    }
    if (capabilities.map((value) => value.toLowerCase()).includes('image.generate') && !imageRequestOptions) {
      throw new Error(`${provider} model ${canonicalModelID} missing image_request_options`);
    }
    if (embedding && !capabilities.map((value) => value.toLowerCase()).includes('text.embed')) {
      throw new Error(`${provider} model ${canonicalModelID} declares embedding metadata without text.embed support`);
    }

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
        pricing: { ...pricing },
        source_ref: { ...modelSourceRef },
      };
      const sourceApiModelID = normalizeString(model?.api_model_id);
      const apiModelID = sourceApiModelID || (runtime.runtime_plane === 'local' || entryModelID === canonicalModelID ? '' : canonicalModelID);
      if (apiModelID) {
        modelEntry.api_model_id = apiModelID;
      }
      if (features.length > 0) {
        modelEntry.features = [...features];
      }
      if (family) {
        modelEntry.family = family;
      }
      if (runtime.runtime_plane !== 'local' && (textGenerateCapable || realtimeCapable && declaresContextWindow)) {
        modelEntry.context_window_tokens = contextWindowTokens;
      }
      if (resolvedVoiceSetID) {
        modelEntry.voice_set_id = resolvedVoiceSetID;
        modelEntry.voice_discovery_mode = discoveryMode === 'mixed' ? 'mixed' : dynamicVoiceSet ? dynamicVoiceSetMode : 'static_catalog';
      }
      if (voiceRequestOptions) {
        modelEntry.voice_request_options = voiceRequestOptions;
      }
      if (transcription) {
        modelEntry.transcription = transcription;
      }
      if (imageRequestOptions) {
        modelEntry.image_request_options = imageRequestOptions;
      }
      if (embedding) {
        modelEntry.embedding = embedding;
      }
      if (videoGeneration) {
        modelEntry.video_generation = videoGeneration;
      }
      if (supportsVoiceRefKinds.length > 0) {
        modelEntry.voice_ref_kinds = supportsVoiceRefKinds;
      }
      if (localPlane && entryModelID === canonicalModelID) {
        modelEntry.install = localPlane.install;
        modelEntry.variants = localPlane.variants;
        if (localPlane.fitness) {
          modelEntry.fitness = localPlane.fitness;
        }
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

      voicesOut.push({
        voice_id: parsed.voiceID,
        voice_set_id: setID,
        provider,
        name: parsed.name,
        langs: [...voiceLangs],
        model_ids: [...voiceModelIDs],
        source_ref: resolveSourceRef([...parsed.sourceIDs, ...setSourceIDs], sourceIndex, `${provider} voice ${parsed.voiceID} in ${setID}`),
      });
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

    voicesOut.push({
      voice_id: 'user-custom',
      voice_set_id: setID,
      provider,
      name: 'User Custom Voice',
      langs: [...langs],
      model_ids: [...modelIDs],
      source_ref: resolveSourceRef(aggregate.sourceIDs, sourceIndex, `${provider} dynamic voice set ${setID}`),
    });
  }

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

  const modelIndex = new Map(modelsOut.map((model) => [normalizeString(model.model_id).toLowerCase(), model]));

  const localPlaneByModelID = new Map();
  const modelCapabilitiesByID = new Map();
  for (const model of modelsOut) {
    const key = normalizeString(model.model_id).toLowerCase();
    modelCapabilitiesByID.set(key, normalizeStringArray(model.capabilities));
    if (model.install && model.variants) {
      localPlaneByModelID.set(key, model);
    }
  }
  const presetsOut = runtime.runtime_plane === 'local'
    ? normalizePresets(doc?.presets, localPlaneByModelID, modelCapabilitiesByID)
    : undefined;
  const loadoutRecipesOut = runtime.runtime_plane === 'local'
    ? normalizeLocalLoadoutRecipes(doc?.loadout_recipes, modelsOut)
    : [];

  const selectionProfilesOut = inventoryMode === 'static_source'
    ? normalizeSelectionProfiles(doc?.selection_profiles, provider, modelIndex)
    : [];
  const derivedDefaultTextModel = inventoryMode === 'static_source'
    ? selectionProfileModelID(selectionProfilesOut, 'text.general')
    : '';
  if (
    inventoryMode === 'static_source'
    && derivedDefaultTextModel
    && defaultTextModel
    && derivedDefaultTextModel.toLowerCase() !== defaultTextModel.toLowerCase()
  ) {
    throw new Error(`${provider} defaults.default_text_model must match selection_profiles[text.general]`);
  }
  const projectedDefaultTextModel = inventoryMode === 'static_source'
    ? (derivedDefaultTextModel || defaultTextModel)
    : '';

  const workflowModelTypeByID = new Map();
  const workflowModelsOut = [];
  for (const workflowModel of inventoryMode === 'static_source' && Array.isArray(doc?.voice_workflow_models) ? doc.voice_workflow_models : []) {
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
    const sourceRef = resolveSourceRef(workflowModel?.source_ids, sourceIndex, `${provider} workflow model ${workflowModelID}`);

    const entry = {
      workflow_model_id: workflowModelID,
      workflow_type: workflowType,
      workflow_family: workflowFamily,
      input_contract_ref: inputContractRef,
      output_persistence: outputPersistence,
      request_options: requestOptions,
      target_model_refs: targetModelRefs,
      source_ref: sourceRef,
    };
    if (langs.length > 0) {
      entry.langs = langs;
    }
    workflowModelsOut.push(entry);
    workflowModelTypeByID.set(workflowKey, workflowType);
  }

  const modelWorkflowBindingsOut = [];
  for (const binding of inventoryMode === 'static_source' && Array.isArray(doc?.model_workflow_bindings) ? doc.model_workflow_bindings : []) {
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
  for (const policy of inventoryMode === 'static_source' && Array.isArray(doc?.voice_handle_policies) ? doc.voice_handle_policies : []) {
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

    const entry = {
      policy_id: policyID,
      applies_to_workflow_types: appliesToWorkflowTypes,
      persistence,
      default_ttl: defaultTTL,
      scope,
      delete_semantics: deleteSemantics,
      runtime_reconciliation_required: Boolean(policy?.runtime_reconciliation_required),
      source_ref: resolveSourceRef(policy?.source_ids, sourceIndex, `${provider} voice handle policy ${policyID}`),
    };
    voiceHandlePoliciesOut.push(entry);
  }

  if (workflowModelsOut.length > 0 && voiceHandlePoliciesOut.length === 0) {
    throw new Error(`${provider} voice_workflow_models require voice_handle_policies`);
  }

  if (inventoryMode === 'static_source' && modelsOut.length === 0) {
    throw new Error(`${provider} static_source providers must declare models`);
  }
  providerCapabilityDeclaration(runtime, modelsOut.flatMap((model) => model.capabilities), canonicalModelCapabilities, provider);

  const result = {
    version: 1,
    provider,
    catalog_version: catalogVersion,
    inventory_mode: inventoryMode,
    default_text_model: projectedDefaultTextModel || undefined,
    models: modelsOut,
    voices: voicesOut,
  };
  if (dynamicInventory) {
    result.dynamic_inventory = dynamicInventory;
  }
  if (selectionProfilesOut.length > 0) {
    result.selection_profiles = selectionProfilesOut;
  }
  if (workflowModelsOut.length > 0) {
    result.voice_workflow_models = workflowModelsOut;
  }
  if (modelWorkflowBindingsOut.length > 0) {
    result.model_workflow_bindings = modelWorkflowBindingsOut;
  }
  if (voiceHandlePoliciesOut.length > 0) {
    result.voice_handle_policies = voiceHandlePoliciesOut;
  }
  if (presetsOut) {
    result.presets = presetsOut;
  }
  if (loadoutRecipesOut.length > 0) {
    result.loadout_recipes = loadoutRecipesOut;
  }
  return result;
}

function loadSourceDocs() {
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
      voiceCount: outputDoc.voices.length,
      changed: false,
    };
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, rendered, 'utf8');
  return {
    provider: outputDoc.provider,
    outputPath,
    modelCount: outputDoc.models.length,
    voiceCount: outputDoc.voices.length,
    changed: true,
  };
}

async function main() {
  const sourceFiles = loadSourceDocs();
  const results = [];
  for (const sourceEntry of sourceFiles) {
    results.push(await generateOne(sourceEntry));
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

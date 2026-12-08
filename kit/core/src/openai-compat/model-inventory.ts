import { OpenAICompatibleGatewayError } from './errors.js';
import {
  isRecord,
  normalizeCapabilityList,
  normalizeOptionalText,
  normalizeText,
} from './utils.js';

export const IMAGE_GENERATE_CAPABILITY = 'image.generate';
export const TEXT_GENERATE_CAPABILITY = 'text.generate';
export const TEXT_EMBED_CAPABILITY = 'text.embed';
export const AUDIO_SYNTHESIZE_CAPABILITY = 'audio.synthesize';
export const AUDIO_TRANSCRIBE_CAPABILITY = 'audio.transcribe';
export const TEXT_RERANK_CAPABILITY = 'text.rerank';

const OPENAI_GATEWAY_MODEL_CAPABILITIES = new Set([
  IMAGE_GENERATE_CAPABILITY,
  TEXT_GENERATE_CAPABILITY,
  TEXT_EMBED_CAPABILITY,
  AUDIO_SYNTHESIZE_CAPABILITY,
]);

export type OpenAIGatewayModelEntry = {
  readonly id: string;
  readonly capabilities: readonly string[];
};

export type OpenAIModelObject = {
  readonly id: string;
  readonly object: 'model';
  readonly created: number;
  readonly owned_by: string;
  readonly context_window?: number;
  readonly nimi_config_revision?: string;
  readonly nimi?: Readonly<{
    readonly slot_id: string;
    readonly revision: string;
    readonly capabilities: readonly string[];
    readonly context_window?: number;
    readonly embedding_dimensions?: number;
    readonly capability_states: Readonly<Record<string, Readonly<{
      readonly state: string;
      readonly route_kind?: string;
      readonly model_label?: string;
      readonly wire_dialect?: string;
      readonly context_window?: number;
      readonly embedding_dimensions?: number;
    }>>>;
  }>;
};

export type OpenAIModelListResponse = {
  readonly object: 'list';
  readonly data: readonly OpenAIModelObject[];
};

export type RuntimeModelInventorySource = {
  readonly listModels?: () => Promise<unknown> | unknown;
  readonly listImageGenerationModels?: () => Promise<unknown> | unknown;
};

export async function listSupportedImageGenerationModels(config: {
  readonly runtime: RuntimeModelInventorySource;
}): Promise<OpenAIGatewayModelEntry[]> {
  const models = await listSupportedOpenAIModels(config);
  return models.filter((model) => model.capabilities.includes(IMAGE_GENERATE_CAPABILITY));
}

export async function listSupportedOpenAIModels(config: {
  readonly runtime: RuntimeModelInventorySource;
}): Promise<OpenAIGatewayModelEntry[]> {
  if (typeof config.runtime.listModels === 'function') {
    return normalizeRuntimeModelInventory(await config.runtime.listModels());
  }
  if (typeof config.runtime.listImageGenerationModels === 'function') {
    return normalizeRuntimeModelInventory(await config.runtime.listImageGenerationModels());
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_MODEL_CATALOG_UNAVAILABLE',
    'OpenAI-compatible gateway requires a compatibility model catalog for /v1/models.',
    502,
  );
}

export function normalizeRuntimeModelInventory(value: unknown): OpenAIGatewayModelEntry[] {
  if (!Array.isArray(value)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_MODEL_CATALOG_INVALID',
      'Runtime compatibility model projection must return an array.',
      502,
    );
  }
  const seen = new Set<string>();
  const capabilityOwners = new Map<string, string>();
  const supported: OpenAIGatewayModelEntry[] = [];
  for (const [index, model] of value.entries()) {
    if (!isRecord(model)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_MODEL_CATALOG_INVALID',
        `Runtime compatibility model projection at index ${index} must be an object.`,
        502,
      );
    }
    const id = normalizeText(model.id);
    const capabilities = normalizeCapabilityList(model.capabilities);
    if (!id || capabilities.length === 0) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_MODEL_CATALOG_INVALID',
        'Runtime compatibility model projection entries require id and capabilities.',
        502,
      );
    }
    if (seen.has(id)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_MODEL_CATALOG_INVALID',
        `Runtime compatibility model projection contains duplicate id: ${id}`,
        502,
      );
    }
    seen.add(id);
    if (!isRuntimeSupportedOpenAIModel(model, capabilities)) {
      continue;
    }
    for (const capability of capabilities) {
      if (!OPENAI_GATEWAY_MODEL_CAPABILITIES.has(capability)) continue;
      if (capabilityOwners.has(capability)) {
        throw new OpenAICompatibleGatewayError(
          'NIMI_GATEWAY_MODEL_CATALOG_AMBIGUOUS',
          `Runtime compatibility catalog exposes multiple targets for ${capability}; project only the configured execution target.`,
          502,
        );
      }
      capabilityOwners.set(capability, id);
    }
    supported.push({ id, capabilities });
  }
  return supported;
}

export function projectOpenAIModelList(
  models: readonly OpenAIGatewayModelEntry[],
  created: number,
): OpenAIModelListResponse {
  return {
    object: 'list',
    data: models.map((model) => ({
      id: model.id,
      object: 'model',
      created,
      owned_by: 'nimi-runtime',
    })),
  };
}

export type LocalAppAIConfigSlotSnapshotLike = {
  readonly record?: { readonly slotId: string; readonly revision: string };
  readonly revision: string;
  readonly config: {
    readonly capabilities?: readonly {
      readonly capabilityContract?: string;
      readonly defaults?: unknown;
    }[];
  } | null;
  readonly effectiveSelections: readonly {
    readonly capabilityContract: string;
    readonly state: string;
    readonly resource:
      | { readonly oneofKind: 'local'; readonly local: { readonly label?: string; readonly loadoutRef?: string } }
      | {
          readonly oneofKind: 'cloud';
          readonly cloud: {
            readonly target?: { readonly modelId?: string; readonly label?: string; readonly target?: { readonly modelId?: string } };
          };
        }
      | {
          readonly oneofKind: 'external';
          readonly external: {
            readonly target?: {
              readonly displayName?: string;
              readonly modelName?: string;
              readonly contextLength?: number;
              readonly embeddingDimensions?: number;
            };
          };
        }
      | null;
    readonly capabilityProfile?: {
      readonly contextWindowTokens?: number;
      readonly wireDialect?: string;
      readonly detail?: {
        readonly oneofKind?: string;
        readonly embed?: { readonly outputDimension?: number };
      };
    };
  }[];
};

export type LocalAppSlotModelProjectionInput = {
  readonly slotId: string;
  readonly snapshot: LocalAppAIConfigSlotSnapshotLike;
};

export function projectLocalAppSlotModels(
  slots: readonly LocalAppSlotModelProjectionInput[],
  created: number,
): OpenAIModelListResponse {
  const data: OpenAIModelObject[] = [];
  for (const entry of slots) {
    const slotId = normalizeText(entry.slotId || entry.snapshot.record?.slotId || 'main');
    const revision = normalizeText(entry.snapshot.record?.revision || entry.snapshot.revision) || '0';
    const selections = Array.isArray(entry.snapshot.effectiveSelections)
      ? entry.snapshot.effectiveSelections
      : [];
    const configuredCaps = Array.isArray(entry.snapshot.config?.capabilities)
      ? entry.snapshot.config.capabilities
        .map((cap) => normalizeText(cap?.capabilityContract))
        .filter(Boolean)
      : [];
    const capabilityNames = [...new Set([
      ...selections.map((selection) => normalizeText(selection.capabilityContract)).filter(Boolean),
      ...configuredCaps,
    ])];
    if (capabilityNames.length === 0) {
      continue;
    }

    let primaryContextWindow: number | undefined;
    let fallbackContextWindow: number | undefined;
    let embeddingDimensions: number | undefined;
    const capabilityStates: Record<string, Readonly<{
      readonly state: string;
      readonly route_kind?: string;
      readonly model_label?: string;
      readonly wire_dialect?: string;
      readonly context_window?: number;
      readonly embedding_dimensions?: number;
    }>> = {};

    for (const selection of selections) {
      const capability = normalizeText(selection.capabilityContract);
      if (!capability) continue;
      const profile = selection.capabilityProfile;
      const externalTarget = selection.resource?.oneofKind === 'external'
        ? selection.resource.external.target
        : undefined;
      const contextWindow = positiveIntegerOrUndefined(
        profile?.contextWindowTokens ?? externalTarget?.contextLength,
      );
      const embedDim = positiveIntegerOrUndefined(
        profile?.detail?.oneofKind === 'embed'
          ? profile.detail.embed?.outputDimension
          : externalTarget?.embeddingDimensions,
      );
      if (contextWindow !== undefined) {
        if (capability === TEXT_GENERATE_CAPABILITY) {
          primaryContextWindow = contextWindow;
        } else if (fallbackContextWindow === undefined) {
          fallbackContextWindow = contextWindow;
        }
      }
      if (embedDim !== undefined && capability === TEXT_EMBED_CAPABILITY) {
        embeddingDimensions = embedDim;
      }

      const routeKind = selection.resource?.oneofKind;
      const modelLabel = extractSelectionModelLabel(selection.resource);
      const wireDialect = normalizeOptionalText(profile?.wireDialect);
      capabilityStates[capability] = Object.freeze({
        state: normalizeText(selection.state) || 'missing',
        ...(routeKind ? { route_kind: routeKind } : {}),
        ...(modelLabel ? { model_label: modelLabel } : {}),
        ...(wireDialect ? { wire_dialect: wireDialect } : {}),
        ...(contextWindow !== undefined ? { context_window: contextWindow } : {}),
        ...(embedDim !== undefined ? { embedding_dimensions: embedDim } : {}),
      });
    }

    const resolvedContextWindow = primaryContextWindow ?? fallbackContextWindow;
    const nimiMeta = Object.freeze({
      slot_id: slotId,
      revision,
      capabilities: Object.freeze(capabilityNames),
      ...(resolvedContextWindow !== undefined ? { context_window: resolvedContextWindow } : {}),
      ...(embeddingDimensions !== undefined ? { embedding_dimensions: embeddingDimensions } : {}),
      capability_states: Object.freeze(capabilityStates),
    });

    data.push(Object.freeze({
      id: `slot:${slotId}`,
      object: 'model' as const,
      created,
      owned_by: 'nimi-runtime',
      ...(resolvedContextWindow !== undefined ? { context_window: resolvedContextWindow } : {}),
      nimi_config_revision: revision,
      nimi: nimiMeta,
    }));
  }

  return Object.freeze({
    object: 'list' as const,
    data: Object.freeze(data),
  });
}

export type LocalAppResolvedVoiceRef = {
  readonly type: 'preset' | 'voice-asset';
  readonly id: string;
};

export function extractAudioSynthesizeDefaultVoice(
  snapshot: LocalAppAIConfigSlotSnapshotLike | null | undefined,
): LocalAppResolvedVoiceRef | null {
  const capabilities = snapshot?.config?.capabilities;
  if (!Array.isArray(capabilities)) return null;
  const audioCap = capabilities.find(
    (entry) => normalizeText(entry?.capabilityContract) === AUDIO_SYNTHESIZE_CAPABILITY,
  );
  const rawDefaults = unwrapStructLike(audioCap?.defaults);
  if (!isRecord(rawDefaults)) return null;

  const voiceRefObj = unwrapStructLike(rawDefaults.voiceRef ?? rawDefaults.voice_ref);
  if (isRecord(voiceRefObj)) {
    const id = normalizeOptionalText(
      voiceRefObj.id ?? voiceRefObj.presetVoiceId ?? voiceRefObj.preset_voice_id ?? voiceRefObj.voiceAssetId ?? voiceRefObj.voice_asset_id,
    );
    if (id) {
      const kind = normalizeText(voiceRefObj.type ?? voiceRefObj.kind).toLowerCase();
      const isVoiceAsset = kind === 'voice-asset'
        || kind === 'voice_asset'
        || Boolean(voiceRefObj.voiceAssetId ?? voiceRefObj.voice_asset_id);
      return { type: isVoiceAsset ? 'voice-asset' : 'preset', id };
    }
  }

  const assetId = normalizeOptionalText(rawDefaults.voiceAssetId ?? rawDefaults.voice_asset_id);
  if (assetId) {
    return { type: 'voice-asset', id: assetId };
  }

  const presetId = normalizeOptionalText(
    rawDefaults.presetVoiceId
    ?? rawDefaults.preset_voice_id
    ?? rawDefaults.voiceId
    ?? rawDefaults.voice_id
    ?? rawDefaults.voice,
  );
  if (presetId && presetId.toLowerCase() !== 'default') {
    if (presetId.startsWith('voice-asset:')) {
      const stripped = presetId.slice('voice-asset:'.length).trim();
      return stripped ? { type: 'voice-asset', id: stripped } : null;
    }
    return { type: 'preset', id: presetId };
  }
  return null;
}

function extractSelectionModelLabel(
  resource: LocalAppAIConfigSlotSnapshotLike['effectiveSelections'][number]['resource'],
): string | undefined {
  if (!resource) return undefined;
  if (resource.oneofKind === 'local') {
    return normalizeOptionalText(resource.local.label || resource.local.loadoutRef);
  }
  if (resource.oneofKind === 'cloud') {
    const target = resource.cloud.target;
    return normalizeOptionalText(target?.target?.modelId || target?.modelId || target?.label);
  }
  if (resource.oneofKind === 'external') {
    return normalizeOptionalText(resource.external.target?.modelName || resource.external.target?.displayName);
  }
  return undefined;
}

function positiveIntegerOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  return undefined;
}

function unwrapStructLike(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if (isRecord(value.fields) && Object.keys(value).length === 1) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value.fields)) {
      out[k] = unwrapProtobufValue(v);
    }
    return out;
  }
  return value;
}

function unwrapProtobufValue(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const kind = value.kind;
  if (isRecord(kind) && typeof kind.oneofKind === 'string') {
    switch (kind.oneofKind) {
      case 'stringValue': return kind.stringValue;
      case 'numberValue': return kind.numberValue;
      case 'boolValue': return kind.boolValue;
      case 'nullValue': return null;
      case 'structValue': return unwrapStructLike(kind.structValue);
      case 'listValue': {
        const list = isRecord(kind.listValue) && Array.isArray(kind.listValue.values)
          ? kind.listValue.values
          : [];
        return list.map(unwrapProtobufValue);
      }
      default: return undefined;
    }
  }
  return unwrapStructLike(value);
}

function isRuntimeSupportedOpenAIModel(
  model: Record<string, unknown>,
  capabilities: readonly string[],
): boolean {
  const productState = normalizeText(model.productState || model.product_state);
  const supported = model.supported === true || productState === 'supported';
  return supported && capabilities.some((capability) => OPENAI_GATEWAY_MODEL_CAPABILITIES.has(capability));
}

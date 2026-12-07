import {
  CatalogModelSource,
  ModelCatalogProviderSource,
  type CatalogModelDetail,
  type CatalogModelSummary,
  type CatalogModelWorkflowBinding,
  type CatalogPricing,
  type CatalogSourceRef,
  CatalogSourceKind,
  type CatalogVoiceEntry,
  type CatalogWorkflowModel,
  type GetCatalogModelDetailResponse,
  type ListCatalogProviderModelsResponse,
  type ListModelCatalogProvidersResponse,
  type ModelCatalogProviderEntry,
  type RuntimeTypedCallOptions,
  type RuntimeTypedClient,
} from '../core-generated/runtime-typed-client';
import type {
  Struct,
  Value,
} from '../core-generated/runtime-protobuf/google/protobuf/struct';
import {
  projectCapabilityProfile,
  type NimiCapabilityProfile,
} from '../core/ai/capability-profile.js';
import { createNimiError, type JsonObject } from '../types';

export type NimiRuntimeModelCatalogProviderSource =
  | 'builtin'
  | 'unknown';

export type NimiRuntimeCatalogModelSource =
  | 'builtin'
  | 'unknown';

export interface NimiRuntimeCatalogPricing {
  readonly unit: string;
  readonly input: string;
  readonly output: string;
  readonly currency: string;
  readonly asOf: string;
  readonly notes: string;
}

export interface NimiRuntimeCatalogSourceRef {
  readonly sourceKind: 'provider_documentation' | 'authenticated_provider_inventory' | 'unknown';
  readonly url: string;
  readonly retrievedAt: string;
  readonly note: string;
}

export interface NimiRuntimeCatalogVoiceEntry {
  readonly voiceSetId: string;
  readonly provider: string;
  readonly voiceId: string;
  readonly name: string;
  readonly langs: readonly string[];
  readonly modelIds: readonly string[];
  readonly sourceRef: NimiRuntimeCatalogSourceRef;
}

export interface NimiRuntimeCatalogWorkflowModel {
  readonly workflowModelId: string;
  readonly workflowType: string;
  readonly inputContractRef: string;
  readonly outputPersistence: string;
  readonly targetModelRefs: readonly string[];
  readonly langs: readonly string[];
  readonly sourceRef: NimiRuntimeCatalogSourceRef;
}

export interface NimiRuntimeCatalogWorkflowBinding {
  readonly modelId: string;
  readonly workflowModelRefs: readonly string[];
  readonly workflowTypes: readonly string[];
}

export interface NimiRuntimeModelCatalogProvider {
  readonly provider: string;
  readonly version: number;
  readonly catalogVersion: string;
  readonly source: NimiRuntimeModelCatalogProviderSource;
  readonly modelCount: number;
  readonly voiceCount: number;
  readonly defaultTextModel: string;
  readonly capabilities: readonly string[];
  readonly yaml: string;
  readonly defaultEndpoint: string;
  readonly requiresExplicitEndpoint: boolean;
  readonly runtimePlane: string;
  readonly executionModule: string;
  readonly managedSupported: boolean;
}

export interface NimiRuntimeCatalogModelSummary {
  readonly provider: string;
  readonly modelId: string;
  readonly modelType: string;
  readonly updatedAt: string;
  readonly capabilities: readonly string[];
  readonly source: NimiRuntimeCatalogModelSource;
  readonly sourceNote: string;
  readonly hasVoiceCatalog: boolean;
}

export interface NimiRuntimeCatalogModelDetail extends NimiRuntimeCatalogModelSummary {
  readonly pricing: NimiRuntimeCatalogPricing;
  readonly voiceSetId: string;
  readonly voiceDiscoveryMode: string;
  readonly voiceRefKinds: readonly string[];
  readonly sourceRef: NimiRuntimeCatalogSourceRef;
  readonly voices: readonly NimiRuntimeCatalogVoiceEntry[];
  readonly voiceWorkflowModels: readonly NimiRuntimeCatalogWorkflowModel[];
  readonly modelWorkflowBinding: NimiRuntimeCatalogWorkflowBinding | null;
  readonly capabilityProfile?: NimiCapabilityProfile;
}

export interface NimiRuntimeCatalogProviderModelsResponse {
  readonly provider: NimiRuntimeModelCatalogProvider;
  readonly models: readonly NimiRuntimeCatalogModelSummary[];
  readonly nextPageToken: string;
}

export interface NimiRuntimeCatalogModelDetailResponse {
  readonly provider: NimiRuntimeModelCatalogProvider;
  readonly model: NimiRuntimeCatalogModelDetail;
}

export type NimiRuntimeModelCatalogConnectorClient = Pick<
  RuntimeTypedClient,
  | 'listModelCatalogProviders'
  | 'listCatalogProviderModels'
  | 'getCatalogModelDetail'
>;

export interface NimiRuntimeModelCatalogClientOptions {
  readonly connectors: NimiRuntimeModelCatalogConnectorClient;
  readonly callOptions?: RuntimeTypedCallOptions;
}

export interface NimiRuntimeModelCatalogClient {
  listProviders(): Promise<readonly NimiRuntimeModelCatalogProvider[]>;
  listProviderModels(
    provider: string,
    pageSize?: number,
    pageToken?: string,
  ): Promise<NimiRuntimeCatalogProviderModelsResponse>;
  getModelDetail(provider: string, modelId: string): Promise<NimiRuntimeCatalogModelDetailResponse>;
}

export function createNimiRuntimeModelCatalogClient(
  options: NimiRuntimeModelCatalogClientOptions,
): NimiRuntimeModelCatalogClient {
  const connectors = options.connectors;
  const callOptions = options.callOptions;
  return {
    async listProviders() {
      const response: ListModelCatalogProvidersResponse = await connectors.listModelCatalogProviders({}, callOptions);
      return response.providers
        .map(normalizeNimiRuntimeModelCatalogProvider)
        .sort((left, right) => left.provider.localeCompare(right.provider));
    },
    async listProviderModels(provider, pageSize = 500, pageToken = '') {
      const response: ListCatalogProviderModelsResponse = await connectors.listCatalogProviderModels({
        provider: requireCatalogText(provider, 'Runtime model catalog provider is required', 'provide_catalog_provider'),
        pageSize: normalizeCatalogPageSize(pageSize),
        pageToken: normalizeText(pageToken),
      }, callOptions);
      return {
        provider: normalizeNimiRuntimeModelCatalogProvider(response.provider),
        models: response.models.map(normalizeNimiRuntimeCatalogModelSummary),
        nextPageToken: normalizeText(response.nextPageToken),
      };
    },
    async getModelDetail(provider, modelId) {
      const response: GetCatalogModelDetailResponse = await connectors.getCatalogModelDetail({
        provider: requireCatalogText(provider, 'Runtime model catalog provider is required', 'provide_catalog_provider'),
        modelId: requireCatalogText(modelId, 'Runtime catalog model id is required', 'provide_catalog_model_id'),
      }, callOptions);
      return {
        provider: normalizeNimiRuntimeModelCatalogProvider(response.provider),
        model: normalizeNimiRuntimeCatalogModelDetail(response.model),
      };
    },
  };
}

export function modelCatalogProviderSourceToNimiSource(
  source?: ModelCatalogProviderSource,
): NimiRuntimeModelCatalogProviderSource {
  if (source === ModelCatalogProviderSource.BUILTIN) return 'builtin';
  return 'unknown';
}

export function catalogModelSourceToNimiSource(source?: CatalogModelSource): NimiRuntimeCatalogModelSource {
  if (source === CatalogModelSource.BUILTIN) return 'builtin';
  return 'unknown';
}

export function normalizeNimiRuntimeCatalogSourceRef(
  sourceRef?: CatalogSourceRef,
): NimiRuntimeCatalogSourceRef {
  return {
    sourceKind: sourceRef?.sourceKind === CatalogSourceKind.PROVIDER_DOCUMENTATION
      ? 'provider_documentation'
      : sourceRef?.sourceKind === CatalogSourceKind.AUTHENTICATED_PROVIDER_INVENTORY
        ? 'authenticated_provider_inventory'
        : 'unknown',
    url: normalizeText(sourceRef?.url),
    retrievedAt: normalizeText(sourceRef?.retrievedAt),
    note: normalizeText(sourceRef?.note),
  };
}

export function normalizeNimiRuntimeModelCatalogProvider(
  entry: ModelCatalogProviderEntry | undefined,
): NimiRuntimeModelCatalogProvider {
  return {
    provider: normalizeText(entry?.provider),
    version: Number(entry?.version ?? 0),
    catalogVersion: normalizeText(entry?.catalogVersion),
    source: modelCatalogProviderSourceToNimiSource(entry?.source),
    modelCount: Number(entry?.modelCount ?? 0),
    voiceCount: Number(entry?.voiceCount ?? 0),
    defaultTextModel: normalizeText(entry?.defaultTextModel),
    capabilities: normalizeTextList(entry?.capabilities),
    yaml: normalizeText(entry?.yaml),
    defaultEndpoint: normalizeText(entry?.defaultEndpoint),
    requiresExplicitEndpoint: Boolean(entry?.requiresExplicitEndpoint),
    runtimePlane: normalizeText(entry?.runtimePlane),
    executionModule: normalizeText(entry?.executionModule),
    managedSupported: Boolean(entry?.managedSupported),
  };
}

export function normalizeNimiRuntimeCatalogModelSummary(
  entry: CatalogModelSummary,
): NimiRuntimeCatalogModelSummary {
  return {
    provider: normalizeText(entry.provider),
    modelId: normalizeText(entry.modelId),
    modelType: normalizeText(entry.modelType),
    updatedAt: normalizeText(entry.updatedAt),
    capabilities: normalizeTextList(entry.capabilities),
    source: catalogModelSourceToNimiSource(entry.source),
    sourceNote: normalizeText(entry.sourceNote),
    hasVoiceCatalog: Boolean(entry.hasVoiceCatalog),
  };
}

export function normalizeNimiRuntimeCatalogModelDetail(
  entry: CatalogModelDetail | undefined,
): NimiRuntimeCatalogModelDetail {
  const summary = normalizeNimiRuntimeCatalogModelCore(entry);
  const capabilityProfile = projectCapabilityProfile(entry?.capabilityProfile);
  return {
    ...summary,
    pricing: {
      unit: normalizeText(entry?.pricing?.unit),
      input: normalizeText(entry?.pricing?.input),
      output: normalizeText(entry?.pricing?.output),
      currency: normalizeText(entry?.pricing?.currency),
      asOf: normalizeText(entry?.pricing?.asOf),
      notes: normalizeText(entry?.pricing?.notes),
    },
    voiceSetId: normalizeText(entry?.voiceSetId),
    voiceDiscoveryMode: normalizeText(entry?.voiceDiscoveryMode),
    voiceRefKinds: normalizeTextList(entry?.voiceRefKinds),
    sourceRef: normalizeNimiRuntimeCatalogSourceRef(entry?.sourceRef),
    voices: (entry?.voices ?? []).map(nimiRuntimeCatalogVoiceFromRuntime),
    voiceWorkflowModels: (entry?.voiceWorkflowModels ?? []).map(nimiRuntimeCatalogWorkflowFromRuntime),
    modelWorkflowBinding: entry?.modelWorkflowBinding
      ? nimiRuntimeCatalogWorkflowBindingFromRuntime(entry.modelWorkflowBinding)
      : null,
    ...(capabilityProfile ? { capabilityProfile } : {}),
  };
}

export function nimiRuntimeProtoStructToJson(value?: Struct): JsonObject {
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value?.fields ?? {})) {
    output[key] = nimiRuntimeProtoValueToJson(item);
  }
  return output as JsonObject;
}

export function nimiRuntimeJsonToProtoStruct(value: JsonObject): Struct {
  return {
    fields: Object.fromEntries(
      Object.entries(value ?? {}).map(([key, item]) => [key, nimiRuntimeJsonToProtoValue(item)]),
    ),
  };
}

function normalizeNimiRuntimeCatalogModelCore(
  entry?: Partial<CatalogModelSummary & CatalogModelDetail>,
): NimiRuntimeCatalogModelSummary {
  return {
    provider: normalizeText(entry?.provider),
    modelId: normalizeText(entry?.modelId),
    modelType: normalizeText(entry?.modelType),
    updatedAt: normalizeText(entry?.updatedAt),
    capabilities: normalizeTextList(entry?.capabilities),
    source: catalogModelSourceToNimiSource(entry?.source),
    sourceNote: normalizeText(entry?.sourceNote),
    hasVoiceCatalog: Boolean(entry?.hasVoiceCatalog),
  };
}

function nimiRuntimeCatalogVoiceFromRuntime(voice: CatalogVoiceEntry): NimiRuntimeCatalogVoiceEntry {
  return {
    voiceSetId: normalizeText(voice.voiceSetId),
    provider: normalizeText(voice.provider),
    voiceId: normalizeText(voice.voiceId),
    name: normalizeText(voice.name),
    langs: mutableTextList(voice.langs),
    modelIds: mutableTextList(voice.modelIds),
    sourceRef: normalizeNimiRuntimeCatalogSourceRef(voice.sourceRef),
  };
}

function nimiRuntimeCatalogWorkflowFromRuntime(workflow: CatalogWorkflowModel): NimiRuntimeCatalogWorkflowModel {
  return {
    workflowModelId: normalizeText(workflow.workflowModelId),
    workflowType: normalizeText(workflow.workflowType),
    inputContractRef: normalizeText(workflow.inputContractRef),
    outputPersistence: normalizeText(workflow.outputPersistence),
    targetModelRefs: mutableTextList(workflow.targetModelRefs),
    langs: mutableTextList(workflow.langs),
    sourceRef: normalizeNimiRuntimeCatalogSourceRef(workflow.sourceRef),
  };
}

function nimiRuntimeCatalogWorkflowBindingFromRuntime(
  binding: CatalogModelWorkflowBinding,
): NimiRuntimeCatalogWorkflowBinding {
  return {
    modelId: normalizeText(binding.modelId),
    workflowModelRefs: mutableTextList(binding.workflowModelRefs),
    workflowTypes: mutableTextList(binding.workflowTypes),
  };
}

function nimiRuntimeProtoValueToJson(value?: Value): unknown {
  switch (value?.kind.oneofKind) {
    case 'boolValue':
      return value.kind.boolValue;
    case 'numberValue':
      return value.kind.numberValue;
    case 'stringValue':
      return value.kind.stringValue;
    case 'structValue':
      return nimiRuntimeProtoStructToJson(value.kind.structValue);
    case 'listValue':
      return value.kind.listValue.values.map(nimiRuntimeProtoValueToJson);
    default:
      return null;
  }
}

function nimiRuntimeJsonToProtoValue(value: unknown): Value {
  if (value === null || value === undefined) {
    return { kind: { oneofKind: 'nullValue', nullValue: 0 } };
  }
  if (Array.isArray(value)) {
    return {
      kind: {
        oneofKind: 'listValue',
        listValue: { values: value.map(nimiRuntimeJsonToProtoValue) },
      },
    };
  }
  if (typeof value === 'number') {
    return { kind: { oneofKind: 'numberValue', numberValue: value } };
  }
  if (typeof value === 'boolean') {
    return { kind: { oneofKind: 'boolValue', boolValue: value } };
  }
  if (typeof value === 'string') {
    return { kind: { oneofKind: 'stringValue', stringValue: value } };
  }
  return {
    kind: {
      oneofKind: 'structValue',
      structValue: nimiRuntimeJsonToProtoStruct(value as JsonObject),
    },
  };
}

function normalizeCatalogPageSize(pageSize: number): number {
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    return 500;
  }
  return Math.floor(pageSize);
}

function requireCatalogText(value: unknown, message: string, actionHint: string): string {
  const normalized = normalizeText(value);
  if (!normalized) {
    throw createNimiError({
      message,
      reasonCode: 'SDK_RUNTIME_MODEL_CATALOG_INPUT_INVALID',
      actionHint,
      source: 'sdk',
    });
  }
  return normalized;
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeTextList(value: readonly unknown[] | undefined): readonly string[] {
  return (value ?? []).map(normalizeText).filter(Boolean);
}

function mutableTextList(value: readonly unknown[] | undefined): string[] {
  return [...normalizeTextList(value)];
}

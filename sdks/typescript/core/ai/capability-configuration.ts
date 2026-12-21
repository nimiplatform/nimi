import type {
  AIConfig,
  AIConfigCapabilityIntent,
  AIConfigCloudConnectorProjection,
  AIConfigCloudTargetProjection,
  AIConfigExternalExecutorProjection,
  AIConfigExternalTargetProjection,
  AIConfigLocalResourceProjection,
  AIConfigOwner,
  AppAIConfigPresetVoiceOption,
  DeleteAppAIConfigSlotRequest,
  DeleteAppAIConfigSlotResponse,
  GetAppAIConfigRequest,
  GetAppAIConfigResponse,
  ListAppAIConfigOptionsRequest,
  ListAppAIConfigOptionsResponse,
  OverwriteAppAIConfigRequest,
  OverwriteAppAIConfigResponse,
  SeedAppAIConfigFromAccountDefaultRequest,
  SeedAppAIConfigFromAccountDefaultResponse,
} from '../../core-generated/runtime-protobuf/runtime/v1/capability_configuration';
import { AIConfigEffectiveState } from '../../core-generated/runtime-protobuf/runtime/v1/capability_configuration';
import type { AppAIConfigSelection } from '../../core-generated/runtime-protobuf/runtime/v1/ai';
import {
  ExternalExecutorAdapterKind,
  ExternalExecutorLocality,
} from '../../core-generated/runtime-protobuf/runtime/v1/external_executor';
import {
  ReasonCode as RuntimeReasonCode,
  RoutePolicyConstraint,
} from '../../core-generated/runtime-protobuf/runtime/v1/common';
import type { RuntimeTypedCallOptions } from '../../core-generated/runtime-typed-client';
import { withNimiRuntimeIdempotencyMetadata } from '../../runtime/scenario-jobs';
import { createNimiClientId, createNimiError, ReasonCode } from '../../types';
import {
  assertCanonicalCloudAIConfigIntents,
  assertExactExternalAIConfigIntents,
  assertRouteOnlyLocalAIConfigIntents,
} from './capability-configuration-local-intent.js';
import {
  projectCapabilityProfile,
  projectCloudModelTarget,
  projectStructuredOutputCapabilities,
  projectVerificationState,
  type NimiCapabilityProfile,
  type NimiCloudModelTarget,
  type NimiStructuredOutputCapabilities,
  type NimiTextReplayCompatibility,
  type NimiVerificationState,
} from './capability-profile.js';

export {
  projectStructuredOutputCapabilities,
  type NimiStructuredOutputCapabilities,
  type NimiTextReplayCompatibility,
};

const APP_PRESET_VOICE_OPTIONS_LIMIT = 100;
const APP_PRESET_VOICE_ID_MAX_SCALARS = 128;
const APP_PRESET_VOICE_NAME_MAX_SCALARS = 256;
const APP_PRESET_VOICE_LANG_MAX_SCALARS = 64;
const APP_PRESET_VOICE_LANGS_LIMIT = 32;

export type NimiCapabilityAIConfig = AIConfig;
export type NimiCapabilityAIConfigIntent = AIConfigCapabilityIntent;

export type NimiPortableAppAIConfigIntent = AIConfigCapabilityIntent;

export type NimiPortableAppAIConfig = AIConfig;

export type NimiSharedLocalAgentCapabilityParticipation = {
  readonly role:
    | 'conversation.primary'
    | 'memory.embedding'
    | 'conversation.input.voice'
    | 'conversation.output.voice'
    | 'conversation.realtime'
    | 'conversation.action.image';
  readonly capabilityContract:
    | 'text.generate'
    | 'text.embed'
    | 'audio.transcribe'
    | 'audio.synthesize'
    | 'realtime.interact'
    | 'image.generate';
};

export const NIMI_AI_CONFIG_SLOT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;

export type NimiRoutePolicyConstraint = 'unspecified' | 'local-only';

export type NimiAppAIConfigSelection = Readonly<{
  slotId?: string;
  expectedRevision?: string;
  expectedLocalLoadoutRef?: string;
  expectedLocalLoadoutRevision?: string;
}>;

export type NimiAIConfigRecord = Readonly<{ slotId: string; revision: string }>;
export type NimiAIConfigQuery = Readonly<{ slotId?: string; includeRecords?: boolean }>;

export type NimiAIConfigSeedSlotSpec = Readonly<{
  slotId: string;
  capabilityContracts: readonly string[];
  routePolicy?: NimiRoutePolicyConstraint;
}>;

export type NimiAIConfigSeedInput = Readonly<{
  slots: readonly NimiAIConfigSeedSlotSpec[];
}>;

export type NimiAIConfigSeedResult = Readonly<{
  seededSlots: readonly string[];
  missingSlots: readonly string[];
}>;

export type NimiAIConfigDeleteSlotInput = Readonly<{
  slotId: string;
  expectedRevision: string;
}>;

export type NimiAIConfigDeleteSlotResult =
  | { readonly outcome: 'deleted'; readonly revision: string }
  | {
      readonly outcome: 'conflict';
      readonly revision: string;
      readonly reasonCode: 'AI_CONFIG_REVISION_CONFLICT';
    };

export function validateAIConfigSlotId(value: unknown): string {
  if (typeof value !== 'string' || !NIMI_AI_CONFIG_SLOT_ID_PATTERN.test(value)) {
    return invalidConfiguration('Invalid AIConfig slotId.');
  }
  return value;
}

export function validateRoutePolicyConstraint(value: unknown): NimiRoutePolicyConstraint {
  if (value === undefined || value === 'unspecified') return 'unspecified';
  if (value === 'local-only') return 'local-only';
  return invalidConfiguration('Invalid RoutePolicyConstraint.');
}

export function toRuntimeRoutePolicyConstraint(value?: NimiRoutePolicyConstraint): RoutePolicyConstraint {
  const normalized = validateRoutePolicyConstraint(value);
  return normalized === 'local-only'
    ? RoutePolicyConstraint.LOCAL_ONLY
    : RoutePolicyConstraint.UNSPECIFIED;
}

export function validateAppAIConfigSelection(value: unknown): NimiAppAIConfigSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return invalidConfiguration('Invalid AppAIConfigSelection.');
  }
  const r = value as Record<string, unknown>;
  const allowed = new Set(['slotId', 'expectedRevision', 'expectedLocalLoadoutRef', 'expectedLocalLoadoutRevision']);
  for (const key of Object.keys(r)) {
    if (!allowed.has(key)) return invalidConfiguration(`Invalid AppAIConfigSelection field ${key}.`);
  }
  if (r.slotId !== undefined && (typeof r.slotId !== 'string' || !NIMI_AI_CONFIG_SLOT_ID_PATTERN.test(r.slotId))) {
    return invalidConfiguration('Invalid AppAIConfigSelection slotId.');
  }
  if (r.expectedRevision !== undefined && (typeof r.expectedRevision !== 'string' || !/^[1-9][0-9]*$/u.test(r.expectedRevision))) {
    return invalidConfiguration('Invalid AppAIConfigSelection expectedRevision.');
  }
  if ((r.expectedLocalLoadoutRef === undefined) !== (r.expectedLocalLoadoutRevision === undefined)) {
    return invalidConfiguration('AppAIConfigSelection expectedLocalLoadoutRef and expectedLocalLoadoutRevision must be paired.');
  }
  if (r.expectedLocalLoadoutRef !== undefined && (
    typeof r.expectedLocalLoadoutRef !== 'string' || !r.expectedLocalLoadoutRef.trim() || r.expectedLocalLoadoutRef !== r.expectedLocalLoadoutRef.trim()
    || typeof r.expectedLocalLoadoutRevision !== 'string' || !r.expectedLocalLoadoutRevision.trim() || r.expectedLocalLoadoutRevision !== r.expectedLocalLoadoutRevision.trim()
  )) {
    return invalidConfiguration('Invalid AppAIConfigSelection local loadout expectation.');
  }
  return Object.freeze({
    ...(r.slotId !== undefined ? { slotId: r.slotId } : {}),
    ...(r.expectedRevision !== undefined ? { expectedRevision: r.expectedRevision } : {}),
    ...(r.expectedLocalLoadoutRef !== undefined ? { expectedLocalLoadoutRef: r.expectedLocalLoadoutRef as string, expectedLocalLoadoutRevision: r.expectedLocalLoadoutRevision as string } : {}),
  });
}

export function toRuntimeAppAIConfigSelection(selection?: NimiAppAIConfigSelection): AppAIConfigSelection | undefined {
  if (!selection) return undefined;
  const validated = validateAppAIConfigSelection(selection);
  return {
    slotId: validated.slotId ?? '',
    expectedRevision: validated.expectedRevision ?? '',
    expectedLocalLoadoutRef: validated.expectedLocalLoadoutRef ?? '',
    expectedLocalLoadoutRevision: validated.expectedLocalLoadoutRevision ?? '',
  };
}

export function mergeSlotSelection(
  slotId?: string,
  selection?: NimiAppAIConfigSelection,
): NimiAppAIConfigSelection | undefined {
  if (slotId === undefined) {
    return selection ? validateAppAIConfigSelection(selection) : undefined;
  }
  const validatedSlot = validateAIConfigSlotId(slotId);
  if (!selection) {
    return Object.freeze({ slotId: validatedSlot });
  }
  const validatedSelection = validateAppAIConfigSelection(selection);
  if (validatedSelection.slotId !== undefined && validatedSelection.slotId !== validatedSlot) {
    return invalidConfiguration('Conflicting slotId and selection.slotId.');
  }
  return Object.freeze({ ...validatedSelection, slotId: validatedSlot });
}

export function validateAIConfigRecord(value: unknown): NimiAIConfigRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidConfiguration('Invalid AIConfig record.');
  const r = value as Record<string, unknown>;
  if (Object.keys(r).sort().join('|') !== 'revision|slotId' || typeof r.slotId !== 'string'
    || !NIMI_AI_CONFIG_SLOT_ID_PATTERN.test(r.slotId)
    || typeof r.revision !== 'string' || !/^[1-9][0-9]*$/u.test(r.revision)) {
    return invalidConfiguration('Invalid AIConfig record.');
  }
  return Object.freeze({ slotId: r.slotId, revision: r.revision });
}

export type NimiAIConfigSnapshot = {
  readonly record?: NimiAIConfigRecord;
  readonly records?: readonly NimiAIConfigRecord[];
  /** Routes permitted by the current App slot policy, including for an empty
   * slot. An empty list means the declaration could not be verified. */
  readonly allowedRoutes?: readonly ('local' | 'cloud' | 'external')[];
  readonly config: NimiPortableAppAIConfig | null;
  readonly revision: string;
  readonly effectiveSelections: readonly NimiAIConfigEffectiveSelection[];
};

export type NimiSharedLocalAgentAIConfigSnapshot = NimiAIConfigSnapshot & {
  readonly participation: readonly NimiSharedLocalAgentCapabilityParticipation[];
};

export type NimiAIConfigEffectiveState = 'ready' | 'missing' | 'blocked' | 'unavailable';

export type NimiAIConfigEffectiveSelection = {
  readonly localLoadoutRevision?: string;
  readonly capabilityContract: string;
  readonly state: NimiAIConfigEffectiveState;
  readonly resource:
    | { readonly oneofKind: 'local'; readonly local: NimiAIConfigLocalLoadoutOption }
    | { readonly oneofKind: 'cloud'; readonly cloud: NimiAIConfigCloudResource }
    | { readonly oneofKind: 'external'; readonly external: NimiAIConfigExternalResource }
    | null;
  readonly reasons: readonly string[];
  readonly verificationState?: NimiVerificationState;
  readonly capabilityProfile?: NimiCapabilityProfile;
};

export type NimiAIConfigOverwriteInput = {
  readonly slotId?: string;
  readonly expectedRevision: string;
  readonly capabilities: readonly NimiPortableAppAIConfigIntent[];
};

export type NimiAIConfigOverwriteResult =
  | { readonly outcome: 'committed'; readonly record?: NimiAIConfigRecord; readonly config: NimiPortableAppAIConfig; readonly revision: string }
  | {
      readonly outcome: 'conflict';
      readonly record?: NimiAIConfigRecord;
      readonly config: NimiPortableAppAIConfig | null;
      readonly revision: string;
      readonly reasonCode: 'AI_CONFIG_REVISION_CONFLICT' | 'AGENT_AI_CONFIG_REVISION_CONFLICT';
    };

export type NimiSharedLocalAgentAIConfigOverwriteResult =
  | (Extract<NimiAIConfigOverwriteResult, { outcome: 'committed' }> & {
      readonly participation: readonly NimiSharedLocalAgentCapabilityParticipation[];
    })
  | (Extract<NimiAIConfigOverwriteResult, { outcome: 'conflict' }> & {
      readonly participation: readonly NimiSharedLocalAgentCapabilityParticipation[];
    });

export type NimiAIConfigOptionsQuery =
  | { readonly kind: 'local-loadouts'; readonly capabilityContract: string; readonly search?: string }
  | { readonly kind: 'cloud-connectors'; readonly capabilityContract: string; readonly search?: string }
  | { readonly kind: 'cloud-targets'; readonly capabilityContract: string; readonly connectorRef: string; readonly search?: string; readonly refreshLive?: boolean }
  | { readonly kind: 'external-executors'; readonly capabilityContract: string; readonly search?: string }
  | { readonly kind: 'external-targets'; readonly capabilityContract: string; readonly executorRef: string; readonly search?: string }
  | { readonly kind: 'preset-voices'; readonly slotId?: string };

export type NimiSharedLocalAgentAIConfigOptionsQuery =
  | NimiAIConfigOptionsQuery
  | { readonly kind: 'preset-voices' }
  | { readonly kind: 'voice-assets' };

export type NimiAIConfigLocalLoadoutOption = {
  readonly loadoutRef: string;
  readonly label: string;
  readonly capabilityContract: string;
  readonly implementation: {
    readonly implementationId: string;
    readonly driverId: string;
    readonly driverDialect: string;
  };
  readonly implementationSupportedFeatures: readonly string[];
  readonly configuredFeatures: readonly string[];
  readonly state: 'ready' | 'blocked';
  readonly reasons: readonly string[];
  readonly verificationState?: NimiVerificationState;
  readonly capabilityProfile?: NimiCapabilityProfile;
};

export type NimiAIConfigCloudConnectorOption = {
  readonly connectorRef: string;
  readonly label: string;
  readonly provider: string;
  readonly state: 'ready' | 'blocked';
  readonly reasons: readonly string[];
  readonly selectableDialects?: readonly string[];
  readonly supportsLiveDiscovery?: boolean;
};

export type NimiAIConfigCloudTargetOption = {
  readonly connectorRef: string;
  readonly label: string;
  readonly capabilityContract: string;
  readonly target: NimiCloudModelTarget;
  readonly supportedFeatures: readonly string[];
  readonly state: 'ready' | 'blocked';
  readonly reasons: readonly string[];
  readonly capabilityProfile?: NimiCapabilityProfile;
};

export type NimiSharedLocalAgentPresetVoiceOption = {
  readonly voiceId: string;
  readonly name: string;
  readonly supportedLangs: readonly string[];
};

export type NimiAppAIConfigPresetVoiceOption = {
  readonly voiceId: string;
  readonly name: string;
  readonly supportedLangs: readonly string[];
};

export type NimiSharedLocalAgentVoiceAssetOption = {
  readonly voiceAssetId: string;
};

export type NimiAIConfigExternalAdapterKind = 'comfyui_server' | 'comfy_api_v2' | 'ollama';

export type NimiAIConfigExternalLocality = 'same_host' | 'lan' | 'cloud';

export type NimiAIConfigExternalExecutorOption = {
  readonly executorRef: string;
  readonly displayName: string;
  readonly adapterKind: NimiAIConfigExternalAdapterKind;
  readonly locality: NimiAIConfigExternalLocality;
  readonly state: 'ready' | 'blocked';
  readonly reasons: readonly string[];
};

export type NimiAIConfigExternalTargetOption = {
  readonly executorRef: string;
  readonly targetRef: string;
  readonly displayName: string;
  readonly capabilityContract: string;
  readonly adapterKind: NimiAIConfigExternalAdapterKind;
  readonly locality: NimiAIConfigExternalLocality;
  readonly supportedFeatures: readonly string[];
  readonly state: 'ready' | 'blocked';
  readonly reasons: readonly string[];
  readonly contentSha256?: string;
  readonly modelName?: string;
  readonly contextLength?: number;
  readonly embeddingDimensions?: number;
  readonly verificationState?: NimiVerificationState;
  readonly capabilityProfile?: NimiCapabilityProfile;
};

export type NimiAIConfigExternalResource = {
  readonly executor: NimiAIConfigExternalExecutorOption;
  readonly target: NimiAIConfigExternalTargetOption;
};

export type NimiAIConfigCloudResource = {
  readonly connector: NimiAIConfigCloudConnectorOption;
  readonly target: NimiAIConfigCloudTargetOption;
};

export type NimiAIConfigOptionsResult =
  | { readonly kind: 'local-loadouts'; readonly options: readonly NimiAIConfigLocalLoadoutOption[]; readonly truncated: boolean }
  | { readonly kind: 'cloud-connectors'; readonly options: readonly NimiAIConfigCloudConnectorOption[]; readonly truncated: boolean }
  | { readonly kind: 'cloud-targets'; readonly options: readonly NimiAIConfigCloudTargetOption[]; readonly truncated: boolean }
  | { readonly kind: 'external-executors'; readonly options: readonly NimiAIConfigExternalExecutorOption[]; readonly truncated: boolean }
  | { readonly kind: 'external-targets'; readonly options: readonly NimiAIConfigExternalTargetOption[]; readonly truncated: boolean }
  | { readonly kind: 'preset-voices'; readonly options: readonly NimiAppAIConfigPresetVoiceOption[]; readonly truncated: boolean };

export type NimiSharedLocalAgentAIConfigOptionsResult =
  | NimiAIConfigOptionsResult
  | {
      readonly kind: 'preset-voices';
      readonly options: readonly NimiSharedLocalAgentPresetVoiceOption[];
      readonly truncated: boolean;
    }
  | {
      readonly kind: 'voice-assets';
      readonly options: readonly NimiSharedLocalAgentVoiceAssetOption[];
      readonly truncated: boolean;
    };

export interface NimiAppAIConfigRpcClient {
  getAppAIConfig(
    request: GetAppAIConfigRequest,
    options?: RuntimeTypedCallOptions,
  ): Promise<GetAppAIConfigResponse>;
  overwriteAppAIConfig(
    request: OverwriteAppAIConfigRequest,
    options?: RuntimeTypedCallOptions,
  ): Promise<OverwriteAppAIConfigResponse>;
  listAppAIConfigOptions(
    request: ListAppAIConfigOptionsRequest,
    options?: RuntimeTypedCallOptions,
  ): Promise<ListAppAIConfigOptionsResponse>;
  seedAppAIConfigFromAccountDefault?(
    request: SeedAppAIConfigFromAccountDefaultRequest,
    options?: RuntimeTypedCallOptions,
  ): Promise<SeedAppAIConfigFromAccountDefaultResponse>;
  deleteAppAIConfigSlot?(
    request: DeleteAppAIConfigSlotRequest,
    options?: RuntimeTypedCallOptions,
  ): Promise<DeleteAppAIConfigSlotResponse>;
}

export interface NimiAppAIConfigClient {
  readonly appId: string;
  readonly owner: AIConfigOwner;
  get(options?: RuntimeTypedCallOptions & NimiAIConfigQuery): Promise<NimiAIConfigSnapshot>;
  overwrite(
    input: NimiAIConfigOverwriteInput,
    options?: RuntimeTypedCallOptions,
  ): Promise<NimiAIConfigOverwriteResult>;
  listOptions(
    query: NimiAIConfigOptionsQuery,
    options?: RuntimeTypedCallOptions,
  ): Promise<NimiAIConfigOptionsResult>;
  seedFromAccountDefault(
    input: NimiAIConfigSeedInput,
    options?: RuntimeTypedCallOptions,
  ): Promise<NimiAIConfigSeedResult>;
  deleteSlot(
    input: NimiAIConfigDeleteSlotInput,
    options?: RuntimeTypedCallOptions,
  ): Promise<NimiAIConfigDeleteSlotResult>;
}

export interface NimiAccountDefaultAIConfigClient {
  readonly owner: AIConfigOwner;
  get(options?: RuntimeTypedCallOptions & NimiAIConfigQuery): Promise<NimiAIConfigSnapshot>;
  overwrite(
    input: NimiAIConfigOverwriteInput,
    options?: RuntimeTypedCallOptions,
  ): Promise<NimiAIConfigOverwriteResult>;
  listOptions(
    query: NimiAIConfigOptionsQuery,
    options?: RuntimeTypedCallOptions,
  ): Promise<NimiAIConfigOptionsResult>;
}

export type NimiLocalAppAIConfigRuntimeClient = Pick<
  NimiAppAIConfigClient,
  'get' | 'overwrite' | 'listOptions' | 'seedFromAccountDefault' | 'deleteSlot'
>;

export function createNimiAppAIConfigOwner(appId: string): AIConfigOwner {
  return {
    owner: {
      oneofKind: 'app',
      app: { appId: requireText(appId, 'App AIConfig owner requires appId') },
    },
  };
}

export function createNimiAccountDefaultAIConfigOwner(): AIConfigOwner {
  return {
    owner: {
      oneofKind: 'accountDefault',
      accountDefault: {},
    },
  };
}

export function createNimiAccountDefaultAIConfigClient(options: {
  readonly runtime: { readonly ai: NimiAppAIConfigRpcClient } | NimiAppAIConfigRpcClient;
}): NimiAccountDefaultAIConfigClient {
  const owner = createNimiAccountDefaultAIConfigOwner();
  const operations = createAppAIConfigOperations(options.runtime, null, owner);
  return Object.freeze({
    owner,
    get: operations.get,
    overwrite: operations.overwrite,
    listOptions: operations.listOptions,
  });
}

// @nimi-authority: rule.nimi.sdks.feature-clients.r009
// @nimi-authority: rule.nimi.sdks.feature-clients.r014
/**
 * Creates the typed whole-object App AIConfig client. The explicit owner is a
 * consistency assertion only; Runtime still derives account and App identity
 * from its authenticated transport context.
 */
export function createNimiAppAIConfigClient(options: {
  readonly appId: string;
  readonly runtime: { readonly ai: NimiAppAIConfigRpcClient } | NimiAppAIConfigRpcClient;
}): NimiAppAIConfigClient {
  const appId = requireText(options.appId, 'App AIConfig client requires appId');
  const owner = createNimiAppAIConfigOwner(appId);
	const operations = createAppAIConfigOperations(options.runtime, appId, owner);
	return Object.freeze({ appId, owner, ...operations });
}

/**
 * Runtime adapter for one already-admitted formal App session. appId validates
 * the returned owner projection only; no owner selector is sent to Runtime.
 */
// @nimi-authority: rule.nimi.sdks.feature-clients.r014
export function createNimiLocalAppAIConfigRuntimeClient(options: {
  readonly appId: string;
  readonly runtime: { readonly ai: NimiAppAIConfigRpcClient } | NimiAppAIConfigRpcClient;
}): NimiLocalAppAIConfigRuntimeClient {
	const appId = requireText(options.appId, 'Local App AIConfig projection requires appId');
	return createAppAIConfigOperations(options.runtime, appId);
}

function createAppAIConfigOperations(
	runtime: { readonly ai: NimiAppAIConfigRpcClient } | NimiAppAIConfigRpcClient,
	appId: string | null,
	owner?: AIConfigOwner,
): NimiLocalAppAIConfigRuntimeClient {
  const client = 'ai' in runtime ? runtime.ai : runtime;
  return Object.freeze({
    async get(options?: RuntimeTypedCallOptions & NimiAIConfigQuery) {
      const { slotId, includeRecords, ...callOptions } = options ?? {};
      const validatedSlotId = slotId === undefined ? undefined : validateAIConfigSlotId(slotId);
      const response = await client.getAppAIConfig({
        ...(owner ? { owner } : {}),
        ...(validatedSlotId === undefined ? {} : { slotId: validatedSlotId }),
        ...(includeRecords === undefined ? {} : { includeRecords }),
      }, options ? callOptions : undefined);
      return Object.freeze({
        config: response.config ? requireOwnerConfig(response.config, appId, 'GetAppAIConfig') : null,
        revision: requireRevision(response.revision),
        allowedRoutes: Object.freeze(response.routePolicy === RoutePolicyConstraint.UNSPECIFIED
          ? ['local', 'cloud', 'external'] as const
          : response.routePolicy === RoutePolicyConstraint.LOCAL_ONLY ? ['local'] as const : [] as const),
        effectiveSelections: Object.freeze(response.effectiveSelections.map(projectEffectiveSelection)),
        ...(response.record ? { record: validateAIConfigRecord(response.record) } : {}),
        ...(response.directory ? { records: Object.freeze(response.directory.records.map(validateAIConfigRecord)) } : {}),
      });
    },
    async overwrite(
      input: NimiAIConfigOverwriteInput,
      callOptions?: RuntimeTypedCallOptions,
    ) {
      if (!Array.isArray(input?.capabilities)) {
        return invalidConfiguration('App AIConfig capabilities must be an array');
      }
      assertRouteOnlyLocalAIConfigIntents(input.capabilities, invalidConfiguration);
      assertCanonicalCloudAIConfigIntents(input.capabilities, invalidConfiguration);
      assertExactExternalAIConfigIntents(input.capabilities, invalidConfiguration);
      const validatedSlotId = input.slotId === undefined ? undefined : validateAIConfigSlotId(input.slotId);
      const response = await client.overwriteAppAIConfig(
        {
          config: {
			...(owner ? { owner } : {}),
            capabilities: [...input.capabilities],
          },
          expectedRevision: requireRevision(input.expectedRevision),
          ...(validatedSlotId === undefined ? {} : { slotId: validatedSlotId }),
        },
        withNimiRuntimeIdempotencyMetadata(
          callOptions ?? {},
          createNimiClientId('app-ai-config'),
        ),
      );
      const revision = requireRevision(response.revision);
      const config = response.config
        ? requireOwnerConfig(response.config, appId, 'OverwriteAppAIConfig')
        : null;
      if (response.committed) {
        if (!config || response.reasonCode !== RuntimeReasonCode.REASON_CODE_UNSPECIFIED) {
          return invalidConfiguration('OverwriteAppAIConfig returned an invalid commit result');
        }
        return Object.freeze({ outcome: 'committed' as const, config, revision, ...(response.record ? { record: validateAIConfigRecord(response.record) } : {}) });
      }
      if (response.reasonCode !== RuntimeReasonCode.AI_CONFIG_REVISION_CONFLICT) {
        return invalidConfiguration('OverwriteAppAIConfig returned an invalid conflict result');
      }
      return Object.freeze({
        outcome: 'conflict' as const,
        config,
        revision,
        reasonCode: 'AI_CONFIG_REVISION_CONFLICT' as const,
        ...(response.record ? { record: validateAIConfigRecord(response.record) } : {}),
      });
    },
    async listOptions(query: NimiAIConfigOptionsQuery, callOptions?: RuntimeTypedCallOptions) {
      if (!query || !['local-loadouts', 'cloud-connectors', 'cloud-targets', 'external-executors', 'external-targets', 'preset-voices'].includes(query.kind)) {
        return invalidConfiguration('App AIConfig options query is invalid');
      }
      if ('refreshLive' in query && (query.kind !== 'cloud-targets' || (query.refreshLive !== undefined && typeof query.refreshLive !== 'boolean'))) {
        return invalidConfiguration('App AIConfig refreshLive requires a Cloud target query and boolean value');
      }
      let wireQuery: ListAppAIConfigOptionsRequest['query'];
      if (query.kind === 'preset-voices') {
        const validatedSlotId = query.slotId === undefined ? undefined : validateAIConfigSlotId(query.slotId);
        wireQuery = { oneofKind: 'presetVoices', presetVoices: validatedSlotId === undefined ? {} : { slotId: validatedSlotId } };
      } else {
        const capabilityContract = requireText(query.capabilityContract, 'App AIConfig options require capabilityContract');
        const search = query.search === undefined ? '' : String(query.search);
        if (search.trim() !== search) return invalidConfiguration('App AIConfig options search is invalid');
        wireQuery = query.kind === 'local-loadouts'
          ? { oneofKind: 'localLoadouts', localLoadouts: { capabilityContract, search } }
          : query.kind === 'cloud-connectors'
            ? { oneofKind: 'cloudConnectors', cloudConnectors: { capabilityContract, search } }
            : query.kind === 'cloud-targets'
              ? {
                  oneofKind: 'cloudTargets',
                  cloudTargets: {
                    capabilityContract,
                    connectorRef: requireText(query.connectorRef, 'App AIConfig Cloud targets require connectorRef'),
                    refreshLive: query.refreshLive ?? false,
                    search,
                  },
                }
              : query.kind === 'external-executors'
                ? { oneofKind: 'externalExecutors', externalExecutors: { capabilityContract, search } }
                : {
                    oneofKind: 'externalTargets',
                    externalTargets: {
                      capabilityContract,
                      executorRef: requireText(query.executorRef, 'App AIConfig External targets require executorRef'),
                      search,
                    },
                  };
      }
      const response = await client.listAppAIConfigOptions({
        query: wireQuery,
		...(owner ? { owner } : {}),
      }, callOptions);
	  if (query.kind === 'local-loadouts' && response.result.oneofKind === 'localLoadouts') {
	    return Object.freeze({
	      kind: 'local-loadouts' as const,
	      options: Object.freeze(response.result.localLoadouts.options.map(projectLocalResource)),
	      truncated: response.truncated,
	    });
	  }
	  if (query.kind === 'cloud-connectors' && response.result.oneofKind === 'cloudConnectors') {
	    return Object.freeze({
	      kind: 'cloud-connectors' as const,
	      options: Object.freeze(response.result.cloudConnectors.options.map(projectCloudConnectorResource)),
	      truncated: response.truncated,
	    });
	  }
	  if (query.kind === 'cloud-targets' && response.result.oneofKind === 'cloudTargets') {
	    return Object.freeze({
	      kind: 'cloud-targets' as const,
	      options: Object.freeze(response.result.cloudTargets.options.map(projectCloudTargetResource)),
	      truncated: response.truncated,
	    });
      }
	  if (query.kind === 'external-executors' && response.result.oneofKind === 'externalExecutors') {
	    return Object.freeze({
	      kind: 'external-executors' as const,
	      options: Object.freeze(response.result.externalExecutors.options.map(projectExternalExecutorResource)),
	      truncated: response.truncated,
	    });
	  }
	  if (query.kind === 'external-targets' && response.result.oneofKind === 'externalTargets') {
	    return Object.freeze({
	      kind: 'external-targets' as const,
	      options: Object.freeze(response.result.externalTargets.options.map(projectExternalTargetResource)),
	      truncated: response.truncated,
	    });
	  }
	  if (query.kind === 'preset-voices' && response.result.oneofKind === 'presetVoices') {
	    if (response.result.presetVoices.options.length > APP_PRESET_VOICE_OPTIONS_LIMIT) {
	      return invalidConfiguration('App AIConfig preset voice options exceed the row bound');
	    }
	    return Object.freeze({
	      kind: 'preset-voices' as const,
	      options: Object.freeze(response.result.presetVoices.options.map(projectAppPresetVoiceResource)),
	      truncated: response.truncated,
	    });
	  }
	  return invalidConfiguration('ListAppAIConfigOptions returned a mismatched result');
    },
    async seedFromAccountDefault(
      input: NimiAIConfigSeedInput,
      callOptions?: RuntimeTypedCallOptions,
    ): Promise<NimiAIConfigSeedResult> {
      if (typeof client.seedAppAIConfigFromAccountDefault !== 'function') {
        throw createNimiError({
          message: 'SeedAppAIConfigFromAccountDefault is unavailable on this Runtime client.',
          code: ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE,
          reasonCode: ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE,
          actionHint: 'use_admitted_protected_runtime_carrier',
          source: 'sdk',
        });
      }
      if (!input || !Array.isArray(input.slots) || input.slots.length === 0 || input.slots.length > 64) {
        return invalidConfiguration('App AIConfig seed slots must be a non-empty array');
      }
      const slots = input.slots.map((slot) => {
        if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
          return invalidConfiguration('App AIConfig seed slot is invalid');
        }
        const slotId = validateAIConfigSlotId(slot.slotId);
        if (!Array.isArray(slot.capabilityContracts) || slot.capabilityContracts.length === 0) {
          return invalidConfiguration('App AIConfig seed slot capabilityContracts must be a non-empty array');
        }
        const capabilityContracts = slot.capabilityContracts.map((contract: unknown) => requireText(contract, 'App AIConfig seed capabilityContract is invalid'));
        const routePolicy = toRuntimeRoutePolicyConstraint(slot.routePolicy);
        return { slotId, capabilityContracts, routePolicy };
      });
      const response = await client.seedAppAIConfigFromAccountDefault(
        {
          slots,
          ...(owner ? { owner } : {}),
        },
        withNimiRuntimeIdempotencyMetadata(
          callOptions ?? {},
          createNimiClientId('app-ai-config-seed'),
        ),
      );
      return Object.freeze({
        seededSlots: Object.freeze(response.seededSlots.map(validateAIConfigSlotId)),
        missingSlots: Object.freeze(response.missingSlots.map(validateAIConfigSlotId)),
      });
    },
    async deleteSlot(
      input: NimiAIConfigDeleteSlotInput,
      callOptions?: RuntimeTypedCallOptions,
    ): Promise<NimiAIConfigDeleteSlotResult> {
      if (typeof client.deleteAppAIConfigSlot !== 'function') {
        throw createNimiError({
          message: 'DeleteAppAIConfigSlot is unavailable on this Runtime client.',
          code: ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE,
          reasonCode: ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE,
          actionHint: 'use_admitted_protected_runtime_carrier',
          source: 'sdk',
        });
      }
      const slotId = validateAIConfigSlotId(input?.slotId);
      const expectedRevision = requireRevision(input?.expectedRevision);
      const response = await client.deleteAppAIConfigSlot(
        {
          ...(owner ? { owner } : {}),
          slotId,
          expectedRevision,
        },
        withNimiRuntimeIdempotencyMetadata(
          callOptions ?? {},
          createNimiClientId('app-ai-config-delete'),
        ),
      );
      const revision = requireRevision(response.revision);
      if (response.deleted) {
        if (response.reasonCode !== RuntimeReasonCode.REASON_CODE_UNSPECIFIED) {
          return invalidConfiguration('DeleteAppAIConfigSlot returned an invalid delete result');
        }
        return Object.freeze({ outcome: 'deleted' as const, revision });
      }
      if (response.reasonCode !== RuntimeReasonCode.AI_CONFIG_REVISION_CONFLICT) {
        return invalidConfiguration('DeleteAppAIConfigSlot returned an invalid conflict result');
      }
      return Object.freeze({
        outcome: 'conflict' as const,
        revision,
        reasonCode: 'AI_CONFIG_REVISION_CONFLICT' as const,
      });
    },
  });
}

function projectEffectiveSelection(value: GetAppAIConfigResponse['effectiveSelections'][number]): NimiAIConfigEffectiveSelection {
  const state = projectEffectiveState(value.state);
  const verificationState = value.resource.oneofKind === 'cloud' ? undefined : projectVerificationState(value.verificationState);
  const capabilityProfile = projectCapabilityProfile(value.capabilityProfile, invalidConfiguration);
  const resource = value.resource.oneofKind === 'local'
    ? { oneofKind: 'local' as const, local: projectLocalResource(value.resource.local) }
    : value.resource.oneofKind === 'cloud'
      ? {
          oneofKind: 'cloud' as const,
          cloud: Object.freeze({
            connector: projectCloudConnectorResource(value.resource.cloud.connector!),
            target: projectCloudTargetResource(value.resource.cloud.target!),
          }),
        }
      : value.resource.oneofKind === 'external'
        ? (() => {
            if (!value.resource.external.executor || !value.resource.external.target) {
              return invalidConfiguration('AIConfig External effective resource is incomplete');
            }
            return {
              oneofKind: 'external' as const,
              external: Object.freeze({
                executor: projectExternalExecutorResource(value.resource.external.executor),
                target: projectExternalTargetResource(value.resource.external.target),
              }),
            };
          })()
    : null;
  return Object.freeze({
    capabilityContract: requireText(value.capabilityContract, 'AIConfig effective capability is invalid'),
    state,
    resource,
    reasons: Object.freeze([...value.reasons]),
    ...(value.localLoadoutRevision ? { localLoadoutRevision: value.localLoadoutRevision } : {}),
    ...(verificationState ? { verificationState } : {}),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function projectCloudConnectorResource(value: AIConfigCloudConnectorProjection): NimiAIConfigCloudConnectorOption {
  const selectableDialects = (value.selectableDialects ?? []).map((dialect) =>
    requireText(dialect, 'AIConfig Cloud Connector selectableDialects is invalid'),
  );
  return Object.freeze({
    connectorRef: requireText(value.connectorRef, 'AIConfig Cloud connectorRef is invalid'),
    label: requireText(value.label, 'AIConfig Cloud Connector label is invalid'),
    provider: requireText(value.provider, 'AIConfig Cloud Connector provider is invalid'),
    state: value.state === AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY ? 'ready' : 'blocked',
    reasons: Object.freeze([...value.reasons]),
    selectableDialects: Object.freeze(selectableDialects),
    supportsLiveDiscovery: Boolean(value.supportsLiveDiscovery),
  });
}

function projectCloudTargetResource(value: AIConfigCloudTargetProjection): NimiAIConfigCloudTargetOption {
  const target = projectCloudModelTarget(value.target, invalidConfiguration);
  if (!target) {
    return invalidConfiguration('AIConfig Cloud target identity is missing');
  }
  const capabilityProfile = projectCapabilityProfile(value.capabilityProfile, invalidConfiguration);
  return Object.freeze({
    connectorRef: requireText(value.connectorRef, 'AIConfig Cloud target connectorRef is invalid'),
    label: requireText(value.label, 'AIConfig Cloud target label is invalid'),
    capabilityContract: requireText(value.capabilityContract, 'AIConfig Cloud target capability is invalid'),
    target,
    supportedFeatures: Object.freeze([...value.supportedFeatures]),
    state: value.state === AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY ? 'ready' : 'blocked',
    reasons: Object.freeze([...value.reasons]),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function projectExternalAdapterKind(value: ExternalExecutorAdapterKind): NimiAIConfigExternalAdapterKind {
  switch (value) {
    case ExternalExecutorAdapterKind.COMFYUI_SERVER: return 'comfyui_server';
    case ExternalExecutorAdapterKind.COMFY_API_V2: return 'comfy_api_v2';
    case ExternalExecutorAdapterKind.OLLAMA: return 'ollama';
    default: return invalidConfiguration('AIConfig External adapterKind is invalid');
  }
}

function projectExternalLocality(value: ExternalExecutorLocality): NimiAIConfigExternalLocality {
  switch (value) {
    case ExternalExecutorLocality.SAME_HOST: return 'same_host';
    case ExternalExecutorLocality.LAN: return 'lan';
    case ExternalExecutorLocality.CLOUD: return 'cloud';
    default: return invalidConfiguration('AIConfig External locality is invalid');
  }
}

function projectExternalExecutorResource(value: AIConfigExternalExecutorProjection): NimiAIConfigExternalExecutorOption {
  return Object.freeze({
    executorRef: requireText(value.executorRef, 'AIConfig External executorRef is invalid'),
    displayName: requireText(value.displayName, 'AIConfig External executor displayName is invalid'),
    adapterKind: projectExternalAdapterKind(value.adapterKind),
    locality: projectExternalLocality(value.locality),
    state: value.state === AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY ? 'ready' : 'blocked',
    reasons: Object.freeze([...value.reasons]),
  });
}

function projectExternalTargetResource(value: AIConfigExternalTargetProjection): NimiAIConfigExternalTargetOption {
  const capabilityContract = requireText(value.capabilityContract, 'AIConfig External target capability is invalid');
  const contentSha256 = value.contentSha256
    ? requireText(value.contentSha256, 'AIConfig External target contentSha256 is invalid')
    : undefined;
  const modelName = value.modelName
    ? requireText(value.modelName, 'AIConfig External target modelName is invalid')
    : undefined;
  let contextLength: number | undefined;
  if (value.contextLength !== undefined) {
    const parsed = Number(value.contextLength);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      return invalidConfiguration('AIConfig External target contextLength is invalid');
    }
    contextLength = parsed;
  }
  let embeddingDimensions: number | undefined;
  if (value.embeddingDimensions !== undefined) {
    if (!Number.isSafeInteger(value.embeddingDimensions) || value.embeddingDimensions <= 0) {
      return invalidConfiguration('AIConfig External target embeddingDimensions is invalid');
    }
    embeddingDimensions = value.embeddingDimensions;
  }
  const verificationState = projectVerificationState(value.verificationState);
  const capabilityProfile = projectCapabilityProfile(value.capabilityProfile, invalidConfiguration);
  return Object.freeze({
    executorRef: requireText(value.executorRef, 'AIConfig External target executorRef is invalid'),
    targetRef: requireText(value.targetRef, 'AIConfig External target targetRef is invalid'),
    displayName: requireText(value.displayName, 'AIConfig External target displayName is invalid'),
    capabilityContract,
    adapterKind: projectExternalAdapterKind(value.adapterKind),
    locality: projectExternalLocality(value.locality),
    supportedFeatures: Object.freeze([...value.supportedFeatures]),
    state: value.state === AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY ? 'ready' : 'blocked',
    reasons: Object.freeze([...value.reasons]),
    ...(contentSha256 !== undefined ? { contentSha256 } : {}),
    ...(modelName !== undefined ? { modelName } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(embeddingDimensions !== undefined ? { embeddingDimensions } : {}),
    ...(verificationState ? { verificationState } : {}),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function projectLocalResource(value: AIConfigLocalResourceProjection): NimiAIConfigLocalLoadoutOption {
  if (!value.implementation) return invalidConfiguration('AIConfig Local option implementation is missing');
  const verificationState = projectVerificationState(value.verificationState);
  const capabilityProfile = projectCapabilityProfile(value.capabilityProfile, invalidConfiguration);
  return Object.freeze({
    loadoutRef: requireText(value.loadoutRef, 'AIConfig Local option loadoutRef is invalid'),
    label: requireText(value.label, 'AIConfig Local option label is invalid'),
    capabilityContract: requireText(value.capabilityContract, 'AIConfig Local option capability is invalid'),
    implementation: Object.freeze({
      implementationId: requireText(value.implementation.implementationId, 'AIConfig Local option implementation is invalid'),
      driverId: requireText(value.implementation.driverId, 'AIConfig Local option driver is invalid'),
      driverDialect: requireText(value.implementation.driverDialect, 'AIConfig Local option dialect is invalid'),
    }),
    implementationSupportedFeatures: Object.freeze([...value.implementationSupportedFeatures]),
    configuredFeatures: Object.freeze([...value.configuredFeatures]),
    state: value.state === AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY ? 'ready' : 'blocked',
    reasons: Object.freeze([...value.reasons]),
    ...(verificationState ? { verificationState } : {}),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function projectAppPresetVoiceResource(value: AppAIConfigPresetVoiceOption): NimiAppAIConfigPresetVoiceOption {
  if (value.supportedLangs.length > APP_PRESET_VOICE_LANGS_LIMIT) {
    return invalidConfiguration('App AIConfig preset voice languages exceed the row bound');
  }
  return Object.freeze({
    voiceId: requireAppPresetVoiceText(value.voiceId, 'voiceId', APP_PRESET_VOICE_ID_MAX_SCALARS),
    name: requireAppPresetVoiceText(value.name, 'name', APP_PRESET_VOICE_NAME_MAX_SCALARS),
    supportedLangs: Object.freeze(value.supportedLangs.map((lang) => (
      requireAppPresetVoiceText(lang, 'supportedLangs', APP_PRESET_VOICE_LANG_MAX_SCALARS)
    ))),
  });
}

function requireAppPresetVoiceText(value: unknown, field: string, maxScalars: number): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0 || Array.from(value).length > maxScalars
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    return invalidConfiguration(`App AIConfig preset voice ${field} is invalid`);
  }
  return value;
}

function projectEffectiveState(value: AIConfigEffectiveState): NimiAIConfigEffectiveState {
  switch (value) {
    case AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_READY: return 'ready';
    case AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_MISSING: return 'missing';
    case AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_BLOCKED: return 'blocked';
    case AIConfigEffectiveState.AI_CONFIG_EFFECTIVE_STATE_UNAVAILABLE: return 'unavailable';
    default: return invalidConfiguration('AIConfig effective state is invalid');
  }
}

function requireRevision(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    return invalidConfiguration('App AIConfig revision is invalid');
  }
  return value;
}

function requireOwnerConfig(
  config: AIConfig | undefined,
  expectedAppId: string | null,
  operation: string,
): NimiPortableAppAIConfig {
  if (!config) {
    return invalidConfiguration(`${operation} did not return AIConfig`);
  }
  const owner = config.owner?.owner;
  if (expectedAppId === null) {
    if (owner?.oneofKind !== 'accountDefault') {
      return invalidConfiguration(`${operation} returned a mismatched Account Default AIConfig owner`);
    }
    return config as NimiPortableAppAIConfig;
  }
  if (owner?.oneofKind !== 'app' || owner.app.appId !== expectedAppId) {
    return invalidConfiguration(`${operation} returned a mismatched App AIConfig owner`);
  }
  return config as NimiPortableAppAIConfig;
}

function requireText(value: unknown, message: string): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value) {
    return invalidConfiguration(message);
  }
  return normalized;
}

function invalidConfiguration(message: string): never {
  throw createNimiError({
    message,
    code: ReasonCode.SDK_AI_INPUT_INVALID,
    reasonCode: ReasonCode.SDK_AI_INPUT_INVALID,
    actionHint: 'provide_canonical_app_ai_config',
    source: 'sdk',
  });
}

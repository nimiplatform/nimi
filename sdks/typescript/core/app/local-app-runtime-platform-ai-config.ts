import {
  validateAIConfigRecord,
  validateAIConfigSlotId,
  validateRoutePolicyConstraint,
} from '../ai/capability-configuration.js';
import {
  parseNimiVerificationState,
  projectPlainCapabilityProfile,
  projectPlainCloudModelTarget,
} from '../ai/capability-profile.js';
import type {
  NimiAIConfigDeleteSlotInput,
  NimiAIConfigDeleteSlotResult,
  NimiAIConfigQuery,
  NimiAIConfigOptionsQuery,
  NimiAIConfigOptionsResult,
  NimiAIConfigOverwriteInput,
  NimiAIConfigOverwriteResult,
  NimiAIConfigSeedInput,
  NimiAIConfigSeedResult,
  NimiAIConfigSnapshot,
  NimiPortableAppAIConfig,
} from '../ai/capability-configuration.js';
import {
  asRecord,
  assertExactKeys,
  assertExactProjectionKeys,
  assertNoAuthorityMaterial,
  assertSafeProjection,
  localAppError,
  localAppProjectionError,
  projectionText,
  requireText,
} from './local-app-runtime-platform-validation.js';

const APP_AI_CONFIG_OPTIONS_LIMIT = 100;
const APP_PRESET_VOICE_ID_MAX_SCALARS = 128;
const APP_PRESET_VOICE_NAME_MAX_SCALARS = 256;
const APP_PRESET_VOICE_LANG_MAX_SCALARS = 64;
const APP_PRESET_VOICE_LANGS_LIMIT = 32;

export type NimiLocalAppAIConfigIntentInput = {
  readonly capabilityContract: unknown;
  readonly requiredFeatures: unknown;
  readonly defaults?: unknown;
  readonly route: unknown;
};

export type NimiLocalAppAIConfigShell = {
  readonly get: (query?: NimiAIConfigQuery) => Promise<unknown>;
  readonly overwrite: (input: NimiAIConfigOverwriteInput) => Promise<unknown>;
  readonly listOptions: (query: NimiAIConfigOptionsQuery) => Promise<unknown>;
  readonly seedFromAccountDefault?: (input: NimiAIConfigSeedInput) => Promise<unknown>;
  readonly deleteSlot?: (input: NimiAIConfigDeleteSlotInput) => Promise<unknown>;
};

export type NimiLocalAppAIConfigClient = {
  readonly get: (query?: NimiAIConfigQuery) => Promise<NimiAIConfigSnapshot>;
  readonly overwrite: (input: NimiAIConfigOverwriteInput) => Promise<NimiAIConfigOverwriteResult>;
  readonly listOptions: (query: NimiAIConfigOptionsQuery) => Promise<NimiAIConfigOptionsResult>;
  readonly seedFromAccountDefault: (input: NimiAIConfigSeedInput) => Promise<NimiAIConfigSeedResult>;
  readonly deleteSlot: (input: NimiAIConfigDeleteSlotInput) => Promise<NimiAIConfigDeleteSlotResult>;
};

/**
 * Owner-free App AIConfig projection for a protected Local App session. The
 * host and Runtime fix the exact App owner from the authenticated process
 * binding. No owner or account selector enters this client.
 */
// @nimi-authority: rule.nimi.sdks.feature-clients.r014
export function createNimiLocalAppAIConfigClient(
  shell: NimiLocalAppAIConfigShell,
): NimiLocalAppAIConfigClient {
  return Object.freeze({
    get: async (query) => {
      if (query !== undefined) {
        assertExactKeys(query, ['slotId', 'includeRecords'], 'AIConfig query');
        if (query.slotId !== undefined) validateAIConfigSlotId(query.slotId);
        if (query.includeRecords !== undefined && typeof query.includeRecords !== 'boolean') {
          invalidIntent('includeRecords');
        }
      }
      return projectAppAIConfigSnapshot(await shell.get(query));
    },
    overwrite: async (input) => {
      assertExactKeys(input, ['slotId', 'expectedRevision', 'capabilities'], 'AIConfig overwrite');
      if (input.slotId !== undefined) validateAIConfigSlotId(input.slotId);
      const capabilities = validateCapabilityIntents(input.capabilities);
      requireRevision(input.expectedRevision);
      return projectAppAIConfigOverwrite(await shell.overwrite({
        ...(input.slotId !== undefined ? { slotId: input.slotId } : {}),
        expectedRevision: input.expectedRevision,
        capabilities,
      }));
    },
    listOptions: async (query) => {
      validateOptionsQuery(query);
      return projectAppAIConfigOptions(await shell.listOptions(query));
    },
    seedFromAccountDefault: async (input) => {
      if (typeof shell.seedFromAccountDefault !== 'function') {
        return localAppError(
          'App AIConfig seedFromAccountDefault is unavailable on this host shell.',
          'SDK_LOCAL_APP_OPERATION_UNAVAILABLE',
          'upgrade_standard_shell_host',
        );
      }
      const validated = validateSeedInput(input);
      return projectAppAIConfigSeed(await shell.seedFromAccountDefault(validated));
    },
    deleteSlot: async (input) => {
      if (typeof shell.deleteSlot !== 'function') {
        return localAppError(
          'App AIConfig deleteSlot is unavailable on this host shell.',
          'SDK_LOCAL_APP_OPERATION_UNAVAILABLE',
          'upgrade_standard_shell_host',
        );
      }
      const validated = validateDeleteSlotInput(input);
      return projectAppAIConfigDeleteSlot(await shell.deleteSlot(validated));
    },
  });
}

export function validateSeedInput(value: unknown): NimiAIConfigSeedInput {
  assertExactKeys(value, ['slots'], 'AIConfig seed input');
  const input = value as unknown as NimiAIConfigSeedInput;
  if (!Array.isArray(input.slots) || input.slots.length === 0 || input.slots.length > 64) {
    invalidIntent('seed slots');
  }
  assertNoAuthorityMaterial(input.slots);
  return Object.freeze({
    slots: Object.freeze(input.slots.map((slot, index) => {
      assertExactKeys(slot, ['slotId', 'capabilityContracts', 'routePolicy'], `AIConfig seed slot ${index}`);
      const slotId = validateAIConfigSlotId(slot.slotId);
      if (!Array.isArray(slot.capabilityContracts) || slot.capabilityContracts.length === 0) {
        invalidIntent(`seed slot ${index} capabilityContracts`);
      }
      const capabilityContracts = Object.freeze(slot.capabilityContracts.map((contract, cIdx) => requireText(contract, `ai_config_seed_slot_${index}_capability_${cIdx}`)));
      const routePolicy = slot.routePolicy !== undefined ? validateRoutePolicyConstraint(slot.routePolicy) : undefined;
      return Object.freeze({
        slotId,
        capabilityContracts,
        ...(routePolicy !== undefined && routePolicy !== 'unspecified' ? { routePolicy } : {}),
      });
    })),
  });
}

export function validateDeleteSlotInput(value: unknown): NimiAIConfigDeleteSlotInput {
  assertExactKeys(value, ['slotId', 'expectedRevision'], 'AIConfig delete slot input');
  const input = value as unknown as NimiAIConfigDeleteSlotInput;
  return Object.freeze({
    slotId: validateAIConfigSlotId(input.slotId),
    expectedRevision: requireRevision(input.expectedRevision),
  });
}

export function projectAppAIConfigSeed(value: unknown): NimiAIConfigSeedResult {
  const result = asRecord(value);
  assertExactProjectionKeys(result, ['seededSlots', 'missingSlots'], 'App AIConfig seed result');
  assertSafeProjection(result);
  if (!Array.isArray(result.seededSlots) || !Array.isArray(result.missingSlots)) {
    return localAppProjectionError('App AIConfig seed result');
  }
  return Object.freeze({
    seededSlots: Object.freeze(result.seededSlots.map(validateAIConfigSlotId)),
    missingSlots: Object.freeze(result.missingSlots.map(validateAIConfigSlotId)),
  });
}

export function projectAppAIConfigDeleteSlot(value: unknown): NimiAIConfigDeleteSlotResult {
  const result = asRecord(value);
  if (!result) return localAppProjectionError('App AIConfig delete slot');
  assertSafeProjection(result);
  const revision = requireProjectionRevision(result.revision);
  if (result.outcome === 'deleted') {
    assertExactProjectionKeys(result, ['outcome', 'revision'], 'App AIConfig deleted slot');
    return Object.freeze({ outcome: 'deleted', revision });
  }
  if (result.outcome === 'conflict' && result.reasonCode === 'AI_CONFIG_REVISION_CONFLICT') {
    assertExactProjectionKeys(result, ['outcome', 'revision', 'reasonCode'], 'App AIConfig conflict delete slot');
    return Object.freeze({ outcome: 'conflict', revision, reasonCode: 'AI_CONFIG_REVISION_CONFLICT' });
  }
  return localAppProjectionError('App AIConfig delete slot outcome');
}

/** Shared intent validator reused by the separately authorized agent.configure surface. */
export function validateCapabilityIntents<T extends NimiLocalAppAIConfigIntentInput>(
  capabilities: readonly T[],
  options: { readonly requireRuntimeStruct?: boolean } = {},
): readonly T[] {
  const requireRuntimeStruct = options.requireRuntimeStruct ?? true;
  if (!Array.isArray(capabilities)) {
    invalidIntent('capabilities');
  }
  assertNoAuthorityMaterial(capabilities);
  return Object.freeze(capabilities.map((intent, index): T => {
    assertExactKeys(intent, ['capabilityContract', 'requiredFeatures', 'defaults', 'route'], `AIConfig capability ${index}`);
    requireText(intent.capabilityContract, `ai_config_capability_${index}`);
    if (!Array.isArray(intent.requiredFeatures)
      || intent.requiredFeatures.some((feature) => typeof feature !== 'string' || !feature.trim() || feature.trim() !== feature)) {
      invalidIntent(`capability ${index} requiredFeatures`);
    }
    if (intent.defaults !== undefined && (requireRuntimeStruct ? !isRuntimeStruct(intent.defaults) : !isObjectRecord(intent.defaults))) {
      invalidIntent(`capability ${index} defaults`);
    }
    const route = asRecord(intent.route);
    if (!route || (route.oneofKind !== 'local' && route.oneofKind !== 'cloud' && route.oneofKind !== 'external')) invalidIntent(`capability ${index} route`);
    if (route.oneofKind === 'local') {
      assertExactKeys(route, ['oneofKind', 'local'], `AIConfig capability ${index} route`);
      const local = asRecord(route.local);
      assertExactKeys(local, [], `AIConfig capability ${index} local route`);
      return intent as T;
    }
    if (route.oneofKind === 'external') {
      assertExactKeys(route, ['oneofKind', 'external'], `AIConfig capability ${index} route`);
      const external = asRecord(route.external);
      assertExactKeys(external, ['executorRef', 'targetRef'], `AIConfig capability ${index} external route`);
      requireText(external.executorRef, `ai_config_external_executor_ref_${index}`);
      requireText(external.targetRef, `ai_config_external_target_ref_${index}`);
      return intent as T;
    }
    assertExactKeys(route, ['oneofKind', 'cloud'], `AIConfig capability ${index} route`);
    const cloud = asRecord(route.cloud);
    assertExactKeys(cloud, ['connectorRef', 'target'], `AIConfig capability ${index} cloud route`);
    requireText(cloud.connectorRef, `ai_config_connector_ref_${index}`);
    const normalizedTarget = projectPlainCloudModelTarget(cloud.target, () => invalidIntent(`capability ${index} target`));
    return Object.freeze({
      ...intent,
      route: Object.freeze({
        oneofKind: 'cloud' as const,
        cloud: Object.freeze({
          connectorRef: cloud.connectorRef,
          target: normalizedTarget,
        }),
      }),
    }) as unknown as T;
  }));
}

function isObjectRecord(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isRuntimeStruct(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !Object.hasOwn(record, 'fields')) return false;
  const fields = record.fields;
  return Boolean(fields && typeof fields === 'object' && !Array.isArray(fields));
}

function invalidIntent(field: string): never {
  return localAppError(
    `AIConfig ${field} is invalid.`,
    'SDK_LOCAL_APP_INPUT_INVALID',
    'provide_canonical_ai_config_capabilities',
  );
}

function requireRevision(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    invalidIntent('expectedRevision');
  }
  return value;
}

export function validateOptionsQuery(query: NimiAIConfigOptionsQuery): void {
  assertExactKeys(
    query,
    query.kind === 'preset-voices'
      ? ['kind', 'slotId']
      : query.kind === 'cloud-targets'
        ? ['kind', 'capabilityContract', 'connectorRef', 'search', 'refreshLive']
        : query.kind === 'external-targets'
          ? ['kind', 'capabilityContract', 'executorRef', 'search']
          : ['kind', 'capabilityContract', 'search'],
    'AIConfig options query',
  );
  if (!['local-loadouts', 'cloud-connectors', 'cloud-targets', 'external-executors', 'external-targets', 'preset-voices'].includes(query.kind)) invalidIntent('options query kind');
  if (query.kind === 'preset-voices') {
    if (query.slotId !== undefined) validateAIConfigSlotId(query.slotId);
    return;
  }
  requireText(query.capabilityContract, 'ai_config_options_capability_contract');
  if (query.kind === 'cloud-targets') {
    requireText(query.connectorRef, 'ai_config_options_connector_ref');
    if (query.refreshLive !== undefined && typeof query.refreshLive !== 'boolean') invalidIntent('options refreshLive');
  }
  if (query.kind === 'external-targets') requireText(query.executorRef, 'ai_config_options_executor_ref');
  if (query.search !== undefined && (typeof query.search !== 'string' || query.search.trim() !== query.search)) {
    invalidIntent('options search');
  }
}

export function projectAppAIConfigSnapshot(value: unknown): NimiAIConfigSnapshot {
  const snapshot = asRecord(value);
  const optional = ['record', 'records', 'allowedRoutes'].filter(key => snapshot && Object.hasOwn(snapshot, key));
  assertExactProjectionKeys(snapshot, ['config', 'revision', 'effectiveSelections', ...optional], 'App AIConfig snapshot');
  assertSafeProjection(snapshot);
  let allowedRoutes: NimiAIConfigSnapshot['allowedRoutes'];
  if (Object.hasOwn(snapshot, 'allowedRoutes')) {
    const routes = snapshot.allowedRoutes;
    if (!Array.isArray(routes) || !routes.every(route => route === 'local' || route === 'cloud' || route === 'external')) {
      localAppProjectionError('App AIConfig allowed routes');
    }
    allowedRoutes = Object.freeze([...routes]);
  }
  const config = snapshot.config === null ? null : projectAppAIConfig(snapshot.config);
  const revision = requireProjectionRevision(snapshot.revision);
  if (!Array.isArray(snapshot.effectiveSelections) || snapshot.effectiveSelections.length > 128) localAppProjectionError('App AIConfig effective selections');
  const effectiveSelections = snapshot.effectiveSelections.map((selection, index) => projectEffectiveSelection(selection, index));
  return Object.freeze({
    config,
    revision,
    effectiveSelections: Object.freeze(effectiveSelections),
    ...(allowedRoutes === undefined ? {} : { allowedRoutes }),
    ...(snapshot.record===undefined?{}:{record:validateAIConfigRecord(snapshot.record)}),
    ...(snapshot.records===undefined?{}:{records:Array.isArray(snapshot.records)?snapshot.records.map(validateAIConfigRecord):localAppProjectionError('invalid AIConfig records')}),
  }) as NimiAIConfigSnapshot;
}

export function projectAppAIConfigOverwrite(value: unknown): NimiAIConfigOverwriteResult {
  const result = asRecord(value);
  if (!result) return localAppProjectionError('App AIConfig overwrite');
  assertSafeProjection(result);
  const revision = requireProjectionRevision(result.revision);
  const config = result.config === null ? null : projectAppAIConfig(result.config);
  if (result.outcome === 'committed' && config) {
    assertExactProjectionKeys(result, ['outcome', 'config', 'revision', ...(result.record===undefined?[]:['record'])], 'App AIConfig committed overwrite');
    return Object.freeze({ outcome: 'committed', config, revision,...(result.record===undefined?{}:{record:validateAIConfigRecord(result.record)}) });
  }
  if (result.outcome === 'conflict' && result.reasonCode === 'AI_CONFIG_REVISION_CONFLICT') {
    assertExactProjectionKeys(result, ['outcome', 'config', 'revision', 'reasonCode', ...(result.record===undefined?[]:['record'])], 'App AIConfig conflict overwrite');
    return Object.freeze({ outcome: 'conflict', config, revision, reasonCode: result.reasonCode,
      ...(result.record === undefined ? {} : { record: validateAIConfigRecord(result.record) }) });
  }
  return localAppProjectionError('App AIConfig overwrite outcome');
}

export function projectAppAIConfigOptions(value: unknown): NimiAIConfigOptionsResult {
  const result = asRecord(value);
  assertExactProjectionKeys(result, ['kind', 'options', 'truncated'], 'App AIConfig options');
  assertSafeProjection(result);
  if (!['local-loadouts', 'cloud-connectors', 'cloud-targets', 'external-executors', 'external-targets', 'preset-voices'].includes(String(result.kind))
    || !Array.isArray(result.options) || result.options.length > APP_AI_CONFIG_OPTIONS_LIMIT || typeof result.truncated !== 'boolean') {
    return localAppProjectionError('App AIConfig options');
  }
  if (result.kind === 'preset-voices') {
    return Object.freeze({
      kind: 'preset-voices' as const,
      options: Object.freeze(result.options.map(projectAppPresetVoiceOption)),
      truncated: result.truncated,
    });
  }
  let options: readonly unknown[];
  if (result.kind === 'local-loadouts') options = result.options.map((option, index) => projectLocalOption(option, index));
  else if (result.kind === 'cloud-connectors') { result.options.forEach(projectCloudConnectorOption); options = [...result.options]; }
  else if (result.kind === 'cloud-targets') options = result.options.map((option, index) => projectCloudTargetOption(option, index));
  else if (result.kind === 'external-executors') { result.options.forEach(projectExternalExecutorOption); options = [...result.options]; }
  else options = result.options.map((option, index) => projectExternalTargetOption(option, index));
  return Object.freeze({
    kind: result.kind,
    options: Object.freeze(options),
    truncated: result.truncated,
  }) as NimiAIConfigOptionsResult;
}

function projectAppAIConfig(value: unknown): NimiPortableAppAIConfig {
  const config = asRecord(value);
  assertExactProjectionKeys(config, ['owner', 'capabilities'], 'App AIConfig');
  const owner = asRecord(config.owner);
  assertExactProjectionKeys(owner, ['owner'], 'App AIConfig owner');
  const ownerVariant = asRecord(owner.owner);
  assertExactProjectionKeys(ownerVariant, ['oneofKind', 'app'], 'App AIConfig owner variant');
  if (ownerVariant.oneofKind !== 'app') localAppProjectionError('App AIConfig owner variant');
  const app = asRecord(ownerVariant.app);
  assertExactProjectionKeys(app, ['appId'], 'App AIConfig App owner');
  projectionText(app.appId, 'App AIConfig appId');
  if (!Array.isArray(config.capabilities)) localAppProjectionError('App AIConfig capabilities');
  config.capabilities.forEach(projectCapabilityIntent);
  return config as unknown as NimiPortableAppAIConfig;
}

function projectCapabilityIntent(value: unknown, index: number): void {
  const intent = asRecord(value);
  if (!intent
    || Object.keys(intent).some((key) => !['capabilityContract', 'requiredFeatures', 'defaults', 'route'].includes(key))
    || !Object.hasOwn(intent, 'capabilityContract')
    || !Object.hasOwn(intent, 'requiredFeatures')
    || !Object.hasOwn(intent, 'route')) {
    localAppProjectionError(`App AIConfig capability ${index}`);
  }
  projectionText(intent.capabilityContract, `App AIConfig capability ${index} contract`);
  if (!Array.isArray(intent.requiredFeatures)
    || intent.requiredFeatures.some((feature) => typeof feature !== 'string' || !feature || feature.trim() !== feature)) {
    localAppProjectionError(`App AIConfig capability ${index} features`);
  }
  const route = asRecord(intent.route);
  if (!route || (route.oneofKind !== 'local' && route.oneofKind !== 'cloud' && route.oneofKind !== 'external')) {
    localAppProjectionError(`App AIConfig capability ${index} route`);
  }
  if (route.oneofKind === 'local') {
    assertExactProjectionKeys(route, ['oneofKind', 'local'], `App AIConfig capability ${index} Local route`);
    const local = asRecord(route.local);
    assertExactProjectionKeys(local, [], `App AIConfig capability ${index} Local route marker`);
    return;
  }
  if (route.oneofKind === 'external') {
    assertExactProjectionKeys(route, ['oneofKind', 'external'], `App AIConfig capability ${index} External route`);
    const external = asRecord(route.external);
    assertExactProjectionKeys(external, ['executorRef', 'targetRef'], `App AIConfig capability ${index} External resource`);
    projectionText(external.executorRef, `App AIConfig capability ${index} executorRef`);
    projectionText(external.targetRef, `App AIConfig capability ${index} targetRef`);
    return;
  }
  assertExactProjectionKeys(route, ['oneofKind', 'cloud'], `App AIConfig capability ${index} Cloud route`);
  const cloud = asRecord(route.cloud);
  assertExactProjectionKeys(cloud, ['connectorRef', 'target'], `App AIConfig capability ${index} Cloud resource`);
  projectionText(cloud.connectorRef, `App AIConfig capability ${index} connectorRef`);
  projectPlainCloudModelTarget(cloud.target, () => localAppProjectionError(`App AIConfig capability ${index} target`));
}

export function projectEffectiveSelection(
  value: unknown,
  index: number,
): unknown {
  const selection = asRecord(value);
  assertExactProjectionKeys(selection, [
    'capabilityContract',
    'state',
    'resource',
    'reasons',
    ...(selection && Object.hasOwn(selection, 'localLoadoutRevision') ? ['localLoadoutRevision'] : []),
    ...(selection && Object.hasOwn(selection, 'verificationState') ? ['verificationState'] : []),
    ...(selection && Object.hasOwn(selection, 'capabilityProfile') ? ['capabilityProfile'] : []),
  ], `App AIConfig effective selection ${index}`);
  projectionText(selection.capabilityContract, `App AIConfig effective selection ${index} contract`);
  if (!['ready', 'missing', 'blocked', 'unavailable'].includes(String(selection.state))) {
    localAppProjectionError(`App AIConfig effective selection ${index} state`);
  }
  if (!Array.isArray(selection.reasons)
    || selection.reasons.some((reason) => typeof reason !== 'string' || !reason || reason.trim() !== reason)) {
    localAppProjectionError(`App AIConfig effective selection ${index} reasons`);
  }
  const verificationState = Object.hasOwn(selection, 'verificationState') && selection.verificationState !== undefined
    ? (parseNimiVerificationState(selection.verificationState) ?? localAppProjectionError(`App AIConfig effective selection ${index} verificationState`))
    : undefined;
  const capabilityProfile = Object.hasOwn(selection, 'capabilityProfile') && selection.capabilityProfile !== undefined
    ? projectPlainCapabilityProfile(selection.capabilityProfile, localAppProjectionError)
    : undefined;
  let projectedResource: unknown = null;
  if (selection.resource !== null) {
    const resource = asRecord(selection.resource);
    if (!resource) localAppProjectionError(`App AIConfig effective selection ${index} resource`);
    if (resource.oneofKind === 'local') {
      assertExactProjectionKeys(resource, ['oneofKind', 'local'], `App AIConfig effective selection ${index} Local resource`);
      projectedResource = Object.freeze({ oneofKind: 'local' as const, local: projectLocalOption(resource.local, index) });
    } else if (resource.oneofKind === 'cloud') {
      if (verificationState !== undefined) localAppProjectionError('Unexpected Cloud selection verificationState');
      assertExactProjectionKeys(resource, ['oneofKind', 'cloud'], `App AIConfig effective selection ${index} Cloud resource`);
      const cloud = asRecord(resource.cloud);
      assertExactProjectionKeys(cloud, ['connector', 'target'], `App AIConfig effective selection ${index} Cloud resource`);
      projectCloudConnectorOption(cloud.connector, index);
      projectedResource = Object.freeze({
        oneofKind: 'cloud' as const,
        cloud: Object.freeze({ connector: cloud.connector, target: projectCloudTargetOption(cloud.target, index) }),
      });
    } else if (resource.oneofKind === 'external') {
      assertExactProjectionKeys(resource, ['oneofKind', 'external'], `App AIConfig effective selection ${index} External resource`);
      const external = asRecord(resource.external);
      assertExactProjectionKeys(external, ['executor', 'target'], `App AIConfig effective selection ${index} External resource`);
      projectExternalExecutorOption(external.executor, index);
      projectedResource = Object.freeze({
        oneofKind: 'external' as const,
        external: Object.freeze({ executor: external.executor, target: projectExternalTargetOption(external.target, index) }),
      });
    } else {
      localAppProjectionError(`App AIConfig effective selection ${index} resource kind`);
    }
  }
  return Object.freeze({
    capabilityContract: selection.capabilityContract,
    state: selection.state,
    resource: projectedResource,
    reasons: Object.freeze([...selection.reasons]),
    ...(Object.hasOwn(selection, 'localLoadoutRevision') && selection.localLoadoutRevision !== undefined
      ? { localLoadoutRevision: selection.localLoadoutRevision }
      : {}),
    ...(verificationState ? { verificationState } : {}),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function projectCloudConnectorOption(value: unknown, index: number): void {
  const option = asRecord(value);
  assertExactProjectionKeys(option, [
    'connectorRef', 'label', 'provider', 'state', 'reasons',
    ...(option && Object.hasOwn(option, 'selectableDialects') ? ['selectableDialects'] : []),
    ...(option && Object.hasOwn(option, 'supportsLiveDiscovery') ? ['supportsLiveDiscovery'] : []),
  ], `App AIConfig Cloud Connector option ${index}`);
  projectionText(option.connectorRef, `App AIConfig Cloud Connector option ${index} ref`);
  projectionText(option.label, `App AIConfig Cloud Connector option ${index} label`);
  projectionText(option.provider, `App AIConfig Cloud Connector option ${index} provider`);
  if (Object.hasOwn(option, 'selectableDialects') && option.selectableDialects !== undefined) {
    if (!Array.isArray(option.selectableDialects)
      || option.selectableDialects.some((dialect) => typeof dialect !== 'string' || !dialect || dialect.trim() !== dialect)) {
      localAppProjectionError(`App AIConfig Cloud Connector option ${index} selectableDialects`);
    }
  }
  if (Object.hasOwn(option, 'supportsLiveDiscovery') && option.supportsLiveDiscovery !== undefined) {
    if (typeof option.supportsLiveDiscovery !== 'boolean') {
      localAppProjectionError(`App AIConfig Cloud Connector option ${index} supportsLiveDiscovery`);
    }
  }
  if (!Array.isArray(option.reasons) || !['ready', 'blocked'].includes(String(option.state))) {
    localAppProjectionError(`App AIConfig Cloud Connector option ${index}`);
  }
}

function projectCloudTargetOption(
  value: unknown,
  index: number,
): Record<string, unknown> {
  const option = asRecord(value);
  assertExactProjectionKeys(option, [
    'connectorRef', 'label', 'capabilityContract', 'target',
    'supportedFeatures', 'state', 'reasons',
    ...(option && Object.hasOwn(option, 'capabilityProfile') ? ['capabilityProfile'] : []),
  ], `App AIConfig Cloud target option ${index}`);
  projectionText(option.connectorRef, `App AIConfig Cloud target option ${index} connectorRef`);
  projectionText(option.label, `App AIConfig Cloud target option ${index} label`);
  projectionText(option.capabilityContract, `App AIConfig Cloud target option ${index} capability`);
  const target = projectPlainCloudModelTarget(option.target, localAppProjectionError);
  const capabilityProfile = Object.hasOwn(option, 'capabilityProfile') && option.capabilityProfile !== undefined
    ? projectPlainCapabilityProfile(option.capabilityProfile, localAppProjectionError)
    : undefined;
  if (!Array.isArray(option.supportedFeatures)
    || !Array.isArray(option.reasons) || !['ready', 'blocked'].includes(String(option.state))) {
    localAppProjectionError(`App AIConfig Cloud target option ${index}`);
  }
  return Object.freeze({
    connectorRef: option.connectorRef,
    label: option.label,
    capabilityContract: option.capabilityContract,
    target,
    supportedFeatures: Object.freeze([...option.supportedFeatures]),
    state: option.state,
    reasons: Object.freeze([...option.reasons]),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function projectExternalExecutorOption(value: unknown, index: number): void {
  const option = asRecord(value);
  assertExactProjectionKeys(
    option,
    ['executorRef', 'displayName', 'adapterKind', 'locality', 'state', 'reasons'],
    `App AIConfig External executor option ${index}`,
  );
  projectionText(option.executorRef, `App AIConfig External executor option ${index} ref`);
  projectionText(option.displayName, `App AIConfig External executor option ${index} displayName`);
  if (!['comfyui_server', 'comfy_api_v2', 'ollama'].includes(String(option.adapterKind))
    || !['same_host', 'lan', 'cloud'].includes(String(option.locality))
    || !Array.isArray(option.reasons)
    || option.reasons.some((reason) => typeof reason !== 'string' || !reason || reason.trim() !== reason)
    || !['ready', 'blocked'].includes(String(option.state))) {
    localAppProjectionError(`App AIConfig External executor option ${index}`);
  }
}

function projectExternalTargetOption(value: unknown, index: number): Record<string, unknown> {
  const option = asRecord(value);
  assertExactProjectionKeys(option, [
    'executorRef', 'targetRef', 'displayName', 'capabilityContract', 'adapterKind', 'locality',
    'supportedFeatures', 'state', 'reasons',
    ...(option && Object.hasOwn(option, 'contentSha256') ? ['contentSha256'] : []),
    ...(option && Object.hasOwn(option, 'modelName') ? ['modelName'] : []),
    ...(option && Object.hasOwn(option, 'contextLength') ? ['contextLength'] : []),
    ...(option && Object.hasOwn(option, 'embeddingDimensions') ? ['embeddingDimensions'] : []),
    ...(option && Object.hasOwn(option, 'verificationState') ? ['verificationState'] : []),
    ...(option && Object.hasOwn(option, 'capabilityProfile') ? ['capabilityProfile'] : []),
  ], `App AIConfig External target option ${index}`);
  projectionText(option.executorRef, `App AIConfig External target option ${index} executorRef`);
  projectionText(option.targetRef, `App AIConfig External target option ${index} targetRef`);
  projectionText(option.displayName, `App AIConfig External target option ${index} displayName`);
  projectionText(option.capabilityContract, `App AIConfig External target option ${index} capability`);
  if (Object.hasOwn(option, 'contentSha256')) {
    projectionText(option.contentSha256, `App AIConfig External target option ${index} contentSha256`);
  }
  if (Object.hasOwn(option, 'modelName')) {
    projectionText(option.modelName, `App AIConfig External target option ${index} modelName`);
  }
  if (Object.hasOwn(option, 'contextLength')
    && (typeof option.contextLength !== 'number' || !Number.isSafeInteger(option.contextLength) || option.contextLength <= 0)) {
    localAppProjectionError(`App AIConfig External target option ${index} contextLength`);
  }
  if (Object.hasOwn(option, 'embeddingDimensions')
    && (typeof option.embeddingDimensions !== 'number' || !Number.isSafeInteger(option.embeddingDimensions) || option.embeddingDimensions <= 0)) {
    localAppProjectionError(`App AIConfig External target option ${index} embeddingDimensions`);
  }
  const verificationState = Object.hasOwn(option, 'verificationState') && option.verificationState !== undefined
    ? (parseNimiVerificationState(option.verificationState) ?? localAppProjectionError(`App AIConfig External target option ${index} verificationState`))
    : undefined;
  const capabilityProfile = Object.hasOwn(option, 'capabilityProfile') && option.capabilityProfile !== undefined
    ? projectPlainCapabilityProfile(option.capabilityProfile, localAppProjectionError)
    : undefined;
  if (!['comfyui_server', 'comfy_api_v2', 'ollama'].includes(String(option.adapterKind))
    || !['same_host', 'lan', 'cloud'].includes(String(option.locality))
    || !validCanonicalStrings(option.supportedFeatures)
    || !Array.isArray(option.reasons)
    || option.reasons.some((reason) => typeof reason !== 'string' || !reason || reason.trim() !== reason)
    || !['ready', 'blocked'].includes(String(option.state))) {
    localAppProjectionError(`App AIConfig External target option ${index}`);
  }
  return Object.freeze({
    ...option,
    ...(verificationState ? { verificationState } : {}),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function projectLocalOption(
  value: unknown,
  index: number,
): Record<string, unknown> {
  const option = asRecord(value);
  assertExactProjectionKeys(option, [
    'loadoutRef', 'label', 'capabilityContract', 'implementation',
    'implementationSupportedFeatures', 'configuredFeatures', 'state', 'reasons',
    ...(option && Object.hasOwn(option, 'verificationState') ? ['verificationState'] : []),
    ...(option && Object.hasOwn(option, 'capabilityProfile') ? ['capabilityProfile'] : []),
  ], `App AIConfig Local option ${index}`);
  projectionText(option.loadoutRef, `App AIConfig Local option ${index} loadoutRef`);
  projectionText(option.label, `App AIConfig Local option ${index} label`);
  projectionText(option.capabilityContract, `App AIConfig Local option ${index} capability`);
  const implementation = asRecord(option.implementation);
  assertExactProjectionKeys(implementation, ['implementationId', 'driverId', 'driverDialect'], `App AIConfig Local option ${index} implementation`);
  projectionText(implementation.implementationId, `App AIConfig Local option ${index} implementationId`);
  projectionText(implementation.driverId, `App AIConfig Local option ${index} driverId`);
  projectionText(implementation.driverDialect, `App AIConfig Local option ${index} driverDialect`);
  const verificationState = Object.hasOwn(option, 'verificationState') && option.verificationState !== undefined
    ? (parseNimiVerificationState(option.verificationState) ?? localAppProjectionError(`App AIConfig Local option ${index} verificationState`))
    : undefined;
  const capabilityProfile = Object.hasOwn(option, 'capabilityProfile') && option.capabilityProfile !== undefined
    ? projectPlainCapabilityProfile(option.capabilityProfile, localAppProjectionError)
    : undefined;
  if (!validCanonicalStrings(option.implementationSupportedFeatures)
    || !validCanonicalStrings(option.configuredFeatures)
    || !Array.isArray(option.reasons)
    || option.reasons.some((reason) => typeof reason !== 'string' || !reason || reason.trim() !== reason)
    || (option.state !== 'ready' && option.state !== 'blocked')) {
    localAppProjectionError(`App AIConfig Local option ${index}`);
  }
  return Object.freeze({
    ...option,
    ...(verificationState ? { verificationState } : {}),
    ...(capabilityProfile ? { capabilityProfile } : {}),
  });
}

function validCanonicalStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.every((entry) => typeof entry === 'string' && entry.length > 0 && entry.trim() === entry);
}

function projectAppPresetVoiceOption(value: unknown, index: number) {
  const option = asRecord(value);
  assertExactProjectionKeys(option, ['voiceId', 'name', 'supportedLangs'], `App AIConfig preset voice option ${index}`);
  if (!Array.isArray(option.supportedLangs) || option.supportedLangs.length > APP_PRESET_VOICE_LANGS_LIMIT) {
    localAppProjectionError(`App AIConfig preset voice option ${index} languages`);
  }
  const supportedLangs = option.supportedLangs.map((lang, langIndex) => projectionBoundedText(
    lang,
    `App AIConfig preset voice option ${index} language ${langIndex}`,
    APP_PRESET_VOICE_LANG_MAX_SCALARS,
  ));
  return Object.freeze({
    voiceId: projectionBoundedText(option.voiceId, `App AIConfig preset voice option ${index} voiceId`, APP_PRESET_VOICE_ID_MAX_SCALARS),
    name: projectionBoundedText(option.name, `App AIConfig preset voice option ${index} name`, APP_PRESET_VOICE_NAME_MAX_SCALARS),
    supportedLangs: Object.freeze(supportedLangs),
  });
}

function projectionBoundedText(value: unknown, field: string, maxScalars: number): string {
  const text = projectionText(value, field);
  if (Array.from(text).length > maxScalars || /[\u0000-\u001f\u007f]/u.test(text)) localAppProjectionError(field);
  return text;
}

function requireProjectionRevision(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    return localAppProjectionError('App AIConfig revision');
  }
  return value;
}

import { validateAIConfigRecord } from '../ai/capability-configuration.js';
import { projectSpeechInputCapabilities } from '../ai/speech-input.js';
import { projectStructuredOutputCapabilities } from '../ai/capability-configuration.js';
import { projectReasoningInputCapabilities } from '../ai/reasoning.js';
import { projectMusicInputCapabilities, type NimiMusicInputCapabilities } from '../ai/music-input.js';
import { projectVoiceReferenceInput } from '../ai/voice-reference-input.js';
import type {
  NimiAIConfigQuery,
  NimiAIConfigOptionsQuery,
  NimiAIConfigOptionsResult,
  NimiAIConfigOverwriteInput,
  NimiAIConfigOverwriteResult,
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

const APP_PRESET_VOICE_OPTIONS_LIMIT = 100;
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
};

export type NimiLocalAppAIConfigClient = {
  readonly get: (query?: NimiAIConfigQuery) => Promise<NimiAIConfigSnapshot>;
  readonly overwrite: (input: NimiAIConfigOverwriteInput) => Promise<NimiAIConfigOverwriteResult>;
  readonly listOptions: (query: NimiAIConfigOptionsQuery) => Promise<NimiAIConfigOptionsResult>;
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
    get: async (query) => projectAppAIConfigSnapshot(await shell.get(query)),
    overwrite: async (input) => {
      validateCapabilityIntents(input.capabilities);
      requireRevision(input.expectedRevision);
      return projectAppAIConfigOverwrite(await shell.overwrite(input));
    },
    listOptions: async (query) => {
      validateOptionsQuery(query);
      return projectAppAIConfigOptions(await shell.listOptions(query));
    },
  });
}

/** Shared intent validator reused by the separately authorized agent.configure surface. */
export function validateCapabilityIntents(
  capabilities: readonly NimiLocalAppAIConfigIntentInput[],
  options: { readonly requireRuntimeStruct?: boolean } = {},
): void {
  const requireRuntimeStruct = options.requireRuntimeStruct ?? true;
  if (!Array.isArray(capabilities)) {
    invalidIntent('capabilities');
  }
  assertNoAuthorityMaterial(capabilities);
  capabilities.forEach((intent, index) => {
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
      return;
    }
    if (route.oneofKind === 'external') {
      assertExactKeys(route, ['oneofKind', 'external'], `AIConfig capability ${index} route`);
      const external = asRecord(route.external);
      assertExactKeys(external, ['executorRef', 'targetRef'], `AIConfig capability ${index} external route`);
      requireText(external.executorRef, `ai_config_external_executor_ref_${index}`);
      requireText(external.targetRef, `ai_config_external_target_ref_${index}`);
      return;
    }
    assertExactKeys(route, ['oneofKind', 'cloud'], `AIConfig capability ${index} route`);
    const cloud = asRecord(route.cloud);
    assertExactKeys(cloud, ['connectorRef', 'implementation', 'providerModelTarget'], `AIConfig capability ${index} cloud route`);
    requireText(cloud.connectorRef, `ai_config_connector_ref_${index}`);
    const implementation = asRecord(cloud.implementation);
    assertExactKeys(implementation, ['implementationId', 'driverId', 'driverDialect'], `AIConfig capability ${index} implementation`);
    requireText(implementation.implementationId, `ai_config_implementation_${index}`);
    requireText(implementation.driverId, `ai_config_driver_${index}`);
    requireText(implementation.driverDialect, `ai_config_driver_dialect_${index}`);
    if (cloud.providerModelTarget !== undefined
      && (requireRuntimeStruct ? !isRuntimeStruct(cloud.providerModelTarget) : !isObjectRecord(cloud.providerModelTarget))) {
      invalidIntent(`capability ${index} providerModelTarget`);
    }
  });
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
      ? ['kind']
      : query.kind === 'cloud-targets'
        ? ['kind', 'capabilityContract', 'connectorRef', 'search']
        : query.kind === 'external-targets'
          ? ['kind', 'capabilityContract', 'executorRef', 'search']
          : ['kind', 'capabilityContract', 'search'],
    'AIConfig options query',
  );
  if (!['local-loadouts', 'cloud-connectors', 'cloud-targets', 'external-executors', 'external-targets', 'preset-voices'].includes(query.kind)) invalidIntent('options query kind');
  if (query.kind === 'preset-voices') return;
  requireText(query.capabilityContract, 'ai_config_options_capability_contract');
  if (query.kind === 'cloud-targets') requireText(query.connectorRef, 'ai_config_options_connector_ref');
  if (query.kind === 'external-targets') requireText(query.executorRef, 'ai_config_options_executor_ref');
  if (query.search !== undefined && (typeof query.search !== 'string' || query.search.trim() !== query.search)) {
    invalidIntent('options search');
  }
}

export function projectAppAIConfigSnapshot(value: unknown): NimiAIConfigSnapshot {
  const snapshot = asRecord(value);
  assertExactProjectionKeys(snapshot, ['config', 'revision', 'effectiveSelections', ...(['record','records'].filter(k=>snapshot && Object.hasOwn(snapshot,k)))], 'App AIConfig snapshot');
  const musicInputs = new Map<object, NimiMusicInputCapabilities>();
  assertSafeProjection(snapshot, new Set(), false, { musicInputs });
  const config = snapshot.config === null ? null : projectAppAIConfig(snapshot.config);
  const revision = requireProjectionRevision(snapshot.revision);
  if (!Array.isArray(snapshot.effectiveSelections) || snapshot.effectiveSelections.length > 128) localAppProjectionError('App AIConfig effective selections');
  const effectiveSelections = snapshot.effectiveSelections.map((selection, index) => projectEffectiveSelection(selection, index, musicInputs));
  return Object.freeze({
    config,
    revision,
    effectiveSelections: Object.freeze(effectiveSelections),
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
  const musicInputs = new Map<object, NimiMusicInputCapabilities>();
  assertSafeProjection(result, new Set(), false, { musicInputs });
  if (!['local-loadouts', 'cloud-connectors', 'cloud-targets', 'external-executors', 'external-targets', 'preset-voices'].includes(String(result.kind))
    || !Array.isArray(result.options) || result.options.length > APP_PRESET_VOICE_OPTIONS_LIMIT || typeof result.truncated !== 'boolean') {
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
  if (result.kind === 'local-loadouts') options = result.options.map((option, index) => projectLocalOption(option, index, musicInputs));
  else if (result.kind === 'cloud-connectors') { result.options.forEach(projectCloudConnectorOption); options = [...result.options]; }
  else if (result.kind === 'cloud-targets') options = result.options.map((option, index) => projectCloudTargetOption(option, index, musicInputs));
  else if (result.kind === 'external-executors') { result.options.forEach(projectExternalExecutorOption); options = [...result.options]; }
  else { result.options.forEach(projectExternalTargetOption); options = [...result.options]; }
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
  assertExactProjectionKeys(cloud, ['connectorRef', 'implementation', ...(cloud && Object.hasOwn(cloud, 'providerModelTarget') ? ['providerModelTarget'] : [])], `App AIConfig capability ${index} Cloud resource`);
  projectionText(cloud.connectorRef, `App AIConfig capability ${index} connectorRef`);
}

export function projectEffectiveSelection(
  value: unknown,
  index: number,
  validatedMusicInputs?: ReadonlyMap<object, NimiMusicInputCapabilities>,
): unknown {
  const selection = asRecord(value);
  assertExactProjectionKeys(selection, ['capabilityContract', 'state', 'resource', 'reasons', ...(selection && Object.hasOwn(selection,'localLoadoutRevision') ? ['localLoadoutRevision'] : []), ...(selection && Object.hasOwn(selection, 'textReplay') ? ['textReplay'] : []), ...(selection && Object.hasOwn(selection, 'structuredOutput') ? ['structuredOutput'] : []), ...(selection && Object.hasOwn(selection, 'reasoningInput') ? ['reasoningInput'] : []), ...(selection && Object.hasOwn(selection, 'contextWindowTokens') ? ['contextWindowTokens'] : []), ...(selection && Object.hasOwn(selection, 'requestCapacityFloorTokens') ? ['requestCapacityFloorTokens'] : [])], `App AIConfig effective selection ${index}`);
  for (const [key, route] of [['contextWindowTokens', 'local'], ['requestCapacityFloorTokens', 'cloud']] as const) {
    if (selection && Object.hasOwn(selection, key)) {
      const count = selection[key];
      if (selection.capabilityContract !== 'text.generate' || selection.state !== 'ready' || asRecord(selection.resource)?.oneofKind !== route
        || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) localAppProjectionError('text context capacity');
    }
  }
  if (selection && Object.hasOwn(selection, 'structuredOutput')) {
    if (selection.capabilityContract !== 'text.generate' || selection.state !== 'ready') localAppProjectionError('structured output selection');
    projectStructuredOutputCapabilities(selection.structuredOutput, localAppProjectionError);
  }
  if (selection && Object.hasOwn(selection, 'reasoningInput')) {
    if (selection.capabilityContract !== 'text.generate' || selection.state !== 'ready') localAppProjectionError('reasoning input selection');
    projectReasoningInputCapabilities(selection.reasoningInput, localAppProjectionError);
  }
  if (selection && Object.hasOwn(selection, 'textReplay')) validateTextReplayProjection(selection.textReplay, selection.capabilityContract, selection.state);
  projectionText(selection.capabilityContract, `App AIConfig effective selection ${index} contract`);
  if (!['ready', 'missing', 'blocked', 'unavailable'].includes(String(selection.state))) {
    localAppProjectionError(`App AIConfig effective selection ${index} state`);
  }
  if (!Array.isArray(selection.reasons)
    || selection.reasons.some((reason) => typeof reason !== 'string' || !reason || reason.trim() !== reason)) {
    localAppProjectionError(`App AIConfig effective selection ${index} reasons`);
  }
  if (selection.resource !== null) {
    const resource = asRecord(selection.resource);
    if (!resource) localAppProjectionError(`App AIConfig effective selection ${index} resource`);
    if (resource.oneofKind === 'local') {
      assertExactProjectionKeys(resource, ['oneofKind', 'local'], `App AIConfig effective selection ${index} Local resource`);
      const projectedLocal = projectLocalOption(resource.local, index, validatedMusicInputs);
      return projectedLocal === resource.local
        ? selection
        : Object.freeze({ ...selection, resource: Object.freeze({ ...resource, local: projectedLocal }) });
    } else if (resource.oneofKind === 'cloud') {
      assertExactProjectionKeys(resource, ['oneofKind', 'cloud'], `App AIConfig effective selection ${index} Cloud resource`);
      const cloud = asRecord(resource.cloud);
      assertExactProjectionKeys(cloud, ['connector', 'target'], `App AIConfig effective selection ${index} Cloud resource`);
      projectCloudConnectorOption(cloud.connector, index);
      const projectedTarget = projectCloudTargetOption(cloud.target, index, validatedMusicInputs);
      return projectedTarget === cloud.target
        ? selection
        : Object.freeze({ ...selection, resource: Object.freeze({ ...resource, cloud: Object.freeze({ ...cloud, target: projectedTarget }) }) });
    } else if (resource.oneofKind === 'external') {
      assertExactProjectionKeys(resource, ['oneofKind', 'external'], `App AIConfig effective selection ${index} External resource`);
      const external = asRecord(resource.external);
      assertExactProjectionKeys(external, ['executor', 'target'], `App AIConfig effective selection ${index} External resource`);
      projectExternalExecutorOption(external.executor, index);
      projectExternalTargetOption(external.target, index);
    } else {
      localAppProjectionError(`App AIConfig effective selection ${index} resource kind`);
    }
  }
  return selection;
}

function validateTextReplayProjection(value: unknown, contract: unknown, state: unknown): void {
  const replay = asRecord(value);
  assertExactProjectionKeys(replay, ['acceptedCarriers'], 'text replay compatibility');
  if (contract !== 'text.generate' || state !== 'ready' || !Array.isArray(replay.acceptedCarriers) || replay.acceptedCarriers.length > 16) localAppProjectionError('text replay selection');
  const identities = new Set<string>();
  for (const entry of replay.acceptedCarriers) {
    const format = asRecord(entry);
    assertExactProjectionKeys(format, ['kind', 'version', 'executionModes'], 'text replay carrier format');
    const kind = projectionText(format.kind, 'text replay carrier kind');
    if (new TextEncoder().encode(kind).byteLength > 128 || /[\u0000-\u001f\u007f]/u.test(kind) || !Number.isSafeInteger(format.version) || Number(format.version) < 1 || Number(format.version) > 0xffff_ffff
      || !Array.isArray(format.executionModes) || format.executionModes.length === 0 || format.executionModes.length > 2 || new Set(format.executionModes).size !== format.executionModes.length
      || !format.executionModes.every((mode) => mode === 'sync' || mode === 'stream')) localAppProjectionError('text replay carrier format');
    const identity = JSON.stringify([kind, format.version]);
    if (identities.has(identity)) localAppProjectionError('duplicate text replay carrier format');
    identities.add(identity);
  }
}

function projectCloudConnectorOption(value: unknown, index: number): void {
  const option = asRecord(value);
  assertExactProjectionKeys(option, ['connectorRef', 'label', 'provider', 'state', 'reasons'], `App AIConfig Cloud Connector option ${index}`);
  projectionText(option.connectorRef, `App AIConfig Cloud Connector option ${index} ref`);
  projectionText(option.label, `App AIConfig Cloud Connector option ${index} label`);
  projectionText(option.provider, `App AIConfig Cloud Connector option ${index} provider`);
  if (!Array.isArray(option.reasons) || !['ready', 'blocked'].includes(String(option.state))) {
    localAppProjectionError(`App AIConfig Cloud Connector option ${index}`);
  }
}

function projectCloudTargetOption(
  value: unknown,
  index: number,
  validatedMusicInputs?: ReadonlyMap<object, NimiMusicInputCapabilities>,
): Record<string, unknown> {
  const option = asRecord(value);
  let musicInput: NimiMusicInputCapabilities | undefined;
  if (option && Object.hasOwn(option, 'musicInput')) {
    if (!['music.generate', 'music.transcribe', 'audio.voice.convert'].includes(String(option.capabilityContract))) localAppProjectionError('music input capability contract');
    musicInput = option.musicInput && typeof option.musicInput === 'object'
      ? validatedMusicInputs?.get(option.musicInput) ?? projectMusicInputCapabilities(option.musicInput)
      : projectMusicInputCapabilities(option.musicInput);
  }
  if (option && Object.hasOwn(option, 'referenceAudioInput')) projectVoiceReferenceInput(option.referenceAudioInput);
  if (option && Object.hasOwn(option,'speechInput')) { if(option.capabilityContract !== 'audio.synthesize') localAppProjectionError('speech input capability'); projectSpeechInputCapabilities(option.speechInput); }
  if (option && Object.hasOwn(option, 'textBehaviors')) {
    if (option.capabilityContract !== 'text.generate' || !Array.isArray(option.textBehaviors) || !option.textBehaviors.every(validTextBehaviorProjection)) {
      localAppProjectionError(`App AIConfig Cloud target option ${index} textBehaviors`);
    }
  }
  assertExactProjectionKeys(option, [
    'connectorRef', 'label', 'capabilityContract', 'implementation', 'providerModelTarget',
    'supportedFeatures', 'state', 'reasons',
    ...(option && Object.hasOwn(option, 'referenceAudioInput') ? ['referenceAudioInput'] : []),
    ...(option && Object.hasOwn(option, 'musicInput') ? ['musicInput'] : []),
    ...(option && Object.hasOwn(option,'speechInput') ? ['speechInput'] : []),
    ...(option && Object.hasOwn(option, 'textBehaviors') ? ['textBehaviors'] : []),
  ], `App AIConfig Cloud target option ${index}`);
  projectionText(option.connectorRef, `App AIConfig Cloud target option ${index} connectorRef`);
  projectionText(option.label, `App AIConfig Cloud target option ${index} label`);
  projectionText(option.capabilityContract, `App AIConfig Cloud target option ${index} capability`);
  const implementation = asRecord(option.implementation);
  assertExactProjectionKeys(implementation, ['implementationId', 'driverId', 'driverDialect'], `App AIConfig Cloud target option ${index} implementation`);
  projectionText(implementation.implementationId, `App AIConfig Cloud target option ${index} implementationId`);
  projectionText(implementation.driverId, `App AIConfig Cloud target option ${index} driverId`);
  projectionText(implementation.driverDialect, `App AIConfig Cloud target option ${index} dialect`);
  if (!asRecord(option.providerModelTarget) || !Array.isArray(option.supportedFeatures)
    || !Array.isArray(option.reasons) || !['ready', 'blocked'].includes(String(option.state))) {
    localAppProjectionError(`App AIConfig Cloud target option ${index}`);
  }
  return musicInput ? Object.freeze({ ...option, musicInput }) : option;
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

function projectExternalTargetOption(value: unknown, index: number): void {
  const option = asRecord(value);
  if (option && Object.hasOwn(option, 'textBehaviors')) {
    if (option.capabilityContract !== 'text.generate'
      || !Array.isArray(option.textBehaviors)
      || !option.textBehaviors.every(validTextBehaviorProjection)) {
      localAppProjectionError(`App AIConfig External target option ${index} textBehaviors`);
    }
  }
  assertExactProjectionKeys(option, [
    'executorRef', 'targetRef', 'displayName', 'capabilityContract', 'adapterKind', 'locality',
    'supportedFeatures', 'state', 'reasons',
    ...(option && Object.hasOwn(option, 'contentSha256') ? ['contentSha256'] : []),
    ...(option && Object.hasOwn(option, 'modelName') ? ['modelName'] : []),
    ...(option && Object.hasOwn(option, 'contextLength') ? ['contextLength'] : []),
    ...(option && Object.hasOwn(option, 'embeddingDimensions') ? ['embeddingDimensions'] : []),
    ...(option && Object.hasOwn(option, 'textBehaviors') ? ['textBehaviors'] : []),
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
  if (!['comfyui_server', 'comfy_api_v2', 'ollama'].includes(String(option.adapterKind))
    || !['same_host', 'lan', 'cloud'].includes(String(option.locality))
    || !validCanonicalStrings(option.supportedFeatures)
    || !Array.isArray(option.reasons)
    || option.reasons.some((reason) => typeof reason !== 'string' || !reason || reason.trim() !== reason)
    || !['ready', 'blocked'].includes(String(option.state))) {
    localAppProjectionError(`App AIConfig External target option ${index}`);
  }
}

function projectLocalOption(
  value: unknown,
  index: number,
  validatedMusicInputs?: ReadonlyMap<object, NimiMusicInputCapabilities>,
): Record<string, unknown> {
  const option = asRecord(value);
  let musicInput: NimiMusicInputCapabilities | undefined;
  if (option && Object.hasOwn(option, 'musicInput')) {
    if (!['music.generate', 'music.transcribe', 'audio.voice.convert'].includes(String(option.capabilityContract))) localAppProjectionError('music input capability contract');
    musicInput = option.musicInput && typeof option.musicInput === 'object'
      ? validatedMusicInputs?.get(option.musicInput) ?? projectMusicInputCapabilities(option.musicInput)
      : projectMusicInputCapabilities(option.musicInput);
  }
  if (option && Object.hasOwn(option, 'referenceAudioInput')) projectVoiceReferenceInput(option.referenceAudioInput);
  if (option && Object.hasOwn(option,'speechInput')) { if(option.capabilityContract !== 'audio.synthesize') localAppProjectionError('speech input capability'); projectSpeechInputCapabilities(option.speechInput); }
  assertExactProjectionKeys(option, [
    'loadoutRef', 'label', 'capabilityContract', 'implementation',
    'implementationSupportedFeatures', 'configuredFeatures', 'textBehaviors', 'state', 'reasons',
    ...(option && Object.hasOwn(option, 'referenceAudioInput') ? ['referenceAudioInput'] : []),
    ...(option && Object.hasOwn(option, 'musicInput') ? ['musicInput'] : []),
    ...(option && Object.hasOwn(option,'speechInput') ? ['speechInput'] : []),
  ], `App AIConfig Local option ${index}`);
  projectionText(option.loadoutRef, `App AIConfig Local option ${index} loadoutRef`);
  projectionText(option.label, `App AIConfig Local option ${index} label`);
  projectionText(option.capabilityContract, `App AIConfig Local option ${index} capability`);
  const implementation = asRecord(option.implementation);
  assertExactProjectionKeys(implementation, ['implementationId', 'driverId', 'driverDialect'], `App AIConfig Local option ${index} implementation`);
  projectionText(implementation.implementationId, `App AIConfig Local option ${index} implementationId`);
  projectionText(implementation.driverId, `App AIConfig Local option ${index} driverId`);
  projectionText(implementation.driverDialect, `App AIConfig Local option ${index} driverDialect`);
  if (!validCanonicalStrings(option.implementationSupportedFeatures)
    || !validCanonicalStrings(option.configuredFeatures)
    || !Array.isArray(option.textBehaviors)
    || !option.textBehaviors.every(validTextBehaviorProjection)
    || !Array.isArray(option.reasons)
    || option.reasons.some((reason) => typeof reason !== 'string' || !reason || reason.trim() !== reason)
    || (option.state !== 'ready' && option.state !== 'blocked')) {
    localAppProjectionError(`App AIConfig Local option ${index}`);
  }
  return musicInput ? Object.freeze({ ...option, musicInput }) : option;
}

function validCanonicalStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.every((entry) => typeof entry === 'string' && entry.length > 0 && entry.trim() === entry);
}

function validTextBehaviorProjection(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const projection = value as Record<string, unknown>;
  const keys = Object.keys(projection).sort();
  const required = ['configurationState', 'implementationSupported', 'kind', 'reasons'];
  const allowed = new Set([...required, 'configuredToolUse', 'implementationToolUse']);
  const kind = String(projection.kind);
  if (!required.every((key) => keys.includes(key)) || !keys.every((key) => allowed.has(key))
    || !['tool-use', 'reasoning', 'structured-output'].includes(kind)
    || typeof projection.implementationSupported !== 'boolean'
    || !['unavailable', 'configured', 'ambiguous'].includes(String(projection.configurationState))
    || !Array.isArray(projection.reasons)
    || !projection.reasons.every((reason) => typeof reason === 'string' && reason.length > 0 && reason.trim() === reason)) {
    return false;
  }
  if (kind !== 'tool-use') {
    return projection.implementationToolUse == null && projection.configuredToolUse == null;
  }
  return (projection.implementationToolUse == null || validToolUseProjection(projection.implementationToolUse))
    && (projection.configuredToolUse == null || validToolUseProjection(projection.configuredToolUse));
}

function validToolUseProjection(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const projection = value as Record<string, unknown>;
  const expected = [
    'supportedToolSpecKinds', 'supportedToolChoiceModes', 'supportsSingleCall', 'supportsMultipleCalls',
    'supportsParallelCalls', 'supportsSync', 'supportsStream', 'supportsToolOnlyResponse',
    'supportsToolResultRoundTrip', 'supportsMixedTextAndToolCalls',
  ].sort();
  const keys = Object.keys(projection).sort();
  return keys.length === expected.length && keys.every((key, keyIndex) => key === expected[keyIndex])
    && Array.isArray(projection.supportedToolSpecKinds)
    && projection.supportedToolSpecKinds.every((kind) => kind === 'function' || kind === 'provider')
    && Array.isArray(projection.supportedToolChoiceModes)
    && projection.supportedToolChoiceModes.every((mode) => ['auto', 'none', 'required', 'tool'].includes(String(mode)))
    && expected.slice(2).every((key) => typeof projection[key] === 'boolean');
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

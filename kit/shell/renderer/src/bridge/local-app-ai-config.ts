import {
  projectNimiLocalAppAIConfigDeleteSlot,
  projectNimiLocalAppAIConfigOptions,
  projectNimiLocalAppAIConfigOverwrite,
  projectNimiLocalAppAIConfigSeed,
  projectNimiLocalAppAIConfigSnapshot,
  projectNimiLocalAppSharedAgentAIConfigOptions,
  projectNimiLocalAppSharedAgentAIConfigOverwrite,
  projectNimiLocalAppSharedAgentAIConfigSnapshot,
  validateAIConfigSlotId,
  validateNimiLocalAppAIConfigCapabilities,
  validateNimiLocalAppAIConfigDeleteSlotInput,
  validateNimiLocalAppAIConfigSeedInput,
  type NimiAIConfigDeleteSlotInput,
  type NimiAIConfigDeleteSlotResult,
  type NimiAIConfigOptionsQuery,
  type NimiAIConfigOptionsResult,
  type NimiAIConfigOverwriteInput,
  type NimiAIConfigOverwriteResult,
  type NimiAIConfigQuery,
  type NimiAIConfigSeedInput,
  type NimiAIConfigSeedResult,
  type NimiAIConfigSnapshot,
  type NimiLocalAppAIConfigIntentInput,
  type NimiSharedLocalAgentAIConfigOptionsQuery,
  type NimiSharedLocalAgentAIConfigOptionsResult,
  type NimiSharedLocalAgentAIConfigOverwriteResult,
  type NimiSharedLocalAgentAIConfigSnapshot,
} from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { BridgeError, invokeChecked } from './invoke.js';
import {
  FORBIDDEN_AI_CONFIG_INPUT_KEYS,
  FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS,
  MAX_IDENTIFIER_LENGTH,
  invalidInput,
  normalizeFieldName,
  parseSafeProjection,
  requiredText,
} from './local-app-validation.js';
import { assertRecord } from './types.js';
import type { JsonObject, JsonValue } from './types.js';

export function getNimiLocalAppAIConfig(query?: NimiAIConfigQuery): Promise<NimiAIConfigSnapshot> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigGet'];
  return invokeChecked(command, query ?? {}, (value) => {
    const snapshot = parseSafeProjection(value, command);
    rejectPortableAppAIConfigFields(snapshot, command);
    return projectNimiLocalAppAIConfigSnapshot(snapshot);
  });
}

export function overwriteNimiLocalAppAIConfig(
  input: NimiAIConfigOverwriteInput,
): Promise<NimiAIConfigOverwriteResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigOverwrite'];
  let slotId: string | undefined;
  if (input.slotId !== undefined) {
    try {
      slotId = validateAIConfigSlotId(input.slotId);
    } catch {
      throw invalidInput(command, 'slotId is invalid');
    }
  }
  const payload = {
    ...(slotId !== undefined ? { slotId } : {}),
    expectedRevision: requiredText(input.expectedRevision, 'expectedRevision', command, MAX_IDENTIFIER_LENGTH),
    capabilities: canonicalAIConfigCapabilities(input.capabilities, command),
  };
  return invokeChecked(command, payload, (value) => {
    const result = parseSafeProjection(value, command);
    rejectPortableAppAIConfigFields(result, command);
    return projectNimiLocalAppAIConfigOverwrite(result);
  });
}

// @nimi-authority: rule.nimi.runtime.ai-provider.r109
export function listNimiLocalAppAIConfigOptions(
  query: NimiAIConfigOptionsQuery,
): Promise<NimiAIConfigOptionsResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigLocalOptions'];
  let presetSlotId: string | undefined;
  if (query.kind === 'preset-voices' && query.slotId !== undefined) {
    try {
      presetSlotId = validateAIConfigSlotId(query.slotId);
    } catch {
      throw invalidInput(command, 'slotId is invalid');
    }
  }
  const payload = query.kind === 'preset-voices'
    ? { kind: query.kind, capabilityContract: '', search: '', ...(presetSlotId !== undefined ? { slotId: presetSlotId } : {}) }
    : {
        kind: query.kind,
        capabilityContract: requiredText(query.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH),
        ...(query.kind === 'cloud-targets'
          ? {
              connectorRef: requiredText(query.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH),
              ...(query.refreshLive !== undefined ? { refreshLive: query.refreshLive } : {}),
            }
          : {}),
        ...(query.kind === 'external-targets'
          ? { executorRef: requiredText(query.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH) }
          : {}),
        search: query.search ?? '',
      };
  return invokeChecked(command, payload, (value) => {
    const result = parseSafeProjection(value, command);
    rejectPortableAppAIConfigFields(result, command);
    return projectNimiLocalAppAIConfigOptions(result);
  });
}

export function seedNimiLocalAppAIConfigFromAccountDefault(
  input: NimiAIConfigSeedInput,
): Promise<NimiAIConfigSeedResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigSeedFromAccountDefault'];
  let payload: JsonObject;
  try {
    payload = validateNimiLocalAppAIConfigSeedInput(input) as unknown as JsonObject;
  } catch {
    throw invalidInput(command, 'AIConfig seed input is invalid');
  }
  return invokeChecked(command, payload, (value) => {
    const result = parseSafeProjection(value, command);
    return projectNimiLocalAppAIConfigSeed(result);
  });
}

export function deleteNimiLocalAppAIConfigSlot(
  input: NimiAIConfigDeleteSlotInput,
): Promise<NimiAIConfigDeleteSlotResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigDeleteSlot'];
  let payload: JsonObject;
  try {
    payload = validateNimiLocalAppAIConfigDeleteSlotInput(input) as unknown as JsonObject;
  } catch {
    throw invalidInput(command, 'AIConfig delete-slot input is invalid');
  }
  return invokeChecked(command, payload, (value) => {
    const result = parseSafeProjection(value, command);
    return projectNimiLocalAppAIConfigDeleteSlot(result);
  });
}

export function getNimiLocalAppSharedAgentAIConfig(): Promise<NimiSharedLocalAgentAIConfigSnapshot> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigGet'];
  return invokeChecked(command, {}, (value) => {
    const snapshot = parseSafeProjection(value, command);
    return projectNimiLocalAppSharedAgentAIConfigSnapshot(snapshot);
  });
}

// @nimi-authority: definition.nimi.platform.app-ecosystem.agent-configuration-operation-family
export function overwriteNimiLocalAppSharedAgentAIConfig(
  input: NimiAIConfigOverwriteInput,
): Promise<NimiSharedLocalAgentAIConfigOverwriteResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigOverwrite'];
  const payload = canonicalAIConfigCapabilities(input.capabilities, command);
  return invokeChecked(
    command,
    { payload: { expectedRevision: input.expectedRevision, capabilities: payload } },
    (value) => {
      const result = parseSafeProjection(value, command);
      return projectNimiLocalAppSharedAgentAIConfigOverwrite(result);
    },
  );
}

export function listNimiLocalAppSharedAgentAIConfigOptions(
  query: NimiSharedLocalAgentAIConfigOptionsQuery,
): Promise<NimiSharedLocalAgentAIConfigOptionsResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigLocalOptions'];
  const voiceOptionsQuery = query.kind === 'preset-voices' || query.kind === 'voice-assets';
  return invokeChecked(command, {
    kind: query.kind,
    capabilityContract: voiceOptionsQuery
      ? ''
      : requiredText(query.capabilityContract, 'capabilityContract', command, MAX_IDENTIFIER_LENGTH),
    ...(query.kind === 'cloud-targets'
      ? {
          connectorRef: requiredText(query.connectorRef, 'connectorRef', command, MAX_IDENTIFIER_LENGTH),
          ...(query.refreshLive !== undefined ? { refreshLive: query.refreshLive } : {}),
        }
      : {}),
    ...(query.kind === 'external-targets'
      ? { executorRef: requiredText(query.executorRef, 'executorRef', command, MAX_IDENTIFIER_LENGTH) }
      : {}),
    search: voiceOptionsQuery ? '' : query.search ?? '',
  }, (value) => {
    const result = parseSafeProjection(value, command);
    if (result.kind !== 'preset-voices' && result.kind !== 'voice-assets') {
      rejectPortableAppAIConfigFields(result, command);
    }
    return projectNimiLocalAppSharedAgentAIConfigOptions(result);
  });
}

function canonicalAIConfigCapabilities(
  capabilities: readonly NimiLocalAppAIConfigIntentInput[],
  command: string,
): readonly NimiLocalAppAIConfigIntentInput[] {
  if (!Array.isArray(capabilities)) throw invalidInput(command, 'capabilities must be an array');
  try {
    const cloned = capabilities.map((intent, index) => {
      rejectAIConfigAuthorityFields(intent, command);
      const record = assertRecord(intent, `${command}: capabilities[${index}] is invalid`);
      const route = assertRecord(record.route, `${command}: capabilities[${index}].route is invalid`);
      const clonedRoute: JsonObject = route.oneofKind === 'cloud'
        ? (() => {
            const cloud = assertRecord(route.cloud, `${command}: capabilities[${index}].route.cloud is invalid`);
            const nextCloud: JsonObject = { ...cloud };
            if (cloud.target !== undefined) {
              nextCloud.target = canonicalAIConfigJsonValue(cloud.target, command);
            }
            return { ...route, cloud: nextCloud };
          })()
        : { ...route };
      const output: JsonObject = {
        ...record,
        ...(Array.isArray(record.requiredFeatures) ? { requiredFeatures: [...record.requiredFeatures] } : {}),
        route: clonedRoute,
      };
      if (record.defaults !== undefined) {
        output.defaults = canonicalAIConfigJsonValue(record.defaults, command);
      }
      return output;
    });
    return validateNimiLocalAppAIConfigCapabilities(
      cloned as unknown as readonly NimiLocalAppAIConfigIntentInput[],
      { requireRuntimeStruct: false },
    );
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    throw invalidInput(command, 'capabilities are invalid');
  }
}

function canonicalAIConfigJsonValue(value: unknown, command: string): JsonValue {
  const canonical = cloneAIConfigJsonValue(value, command);
  rejectAIConfigAuthorityFields(canonical, command);
  return canonical;
}

function cloneAIConfigJsonValue(
  value: unknown,
  command: string,
  depth = 0,
  nodes = { value: 0 },
): JsonValue {
  nodes.value += 1;
  if (depth > 32 || nodes.value > 100_000) throw invalidInput(command, 'AIConfig value exceeds structural bounds');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    return value.map((entry) => cloneAIConfigJsonValue(entry, command, depth + 1, nodes));
  }
  if (!value || typeof value !== 'object') throw invalidInput(command, 'AIConfig value is not JSON-compatible');
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== 'string')) throw invalidInput(command, 'AIConfig value has symbol fields');
  const output: JsonObject = {};
  for (const key of keys as string[]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw invalidInput(command, 'AIConfig value has non-data fields');
    }
    output[key] = cloneAIConfigJsonValue(descriptor.value, command, depth + 1, nodes);
  }
  return output;
}

function rejectAIConfigAuthorityFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectAIConfigAuthorityFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AI_CONFIG_INPUT_KEYS.has(normalizeFieldName(key))) {
      throw invalidInput(command, `AIConfig authority field ${key} is forbidden`);
    }
    rejectAIConfigAuthorityFields(entry, command);
  }
}

function rejectPortableAppAIConfigFields(value: unknown, command: string): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) rejectPortableAppAIConfigFields(entry, command);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: portable App AIConfig field ${key} is forbidden`);
    }
    rejectPortableAppAIConfigFields(entry, command);
  }
}

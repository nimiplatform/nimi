import {
  isNimiLocalAppAgentAvatarUrl,
  NIMI_PRESENTATION_ASSET_MAX_BYTES,
  isNimiLocalAppByteView,
  validateNimiAppActivityShellListInput,
  validateNimiAppActivityShellPutInput,
  type NimiAIConfigOverwriteInput,
  type NimiAIConfigQuery,
  type NimiLocalAppAgentHandle,
  type NimiSharedLocalAgentAIConfigOptionsQuery,
  type NimiSharedLocalAgentAIConfigOptionsResult,
  type NimiSharedLocalAgentAIConfigOverwriteResult,
  type NimiSharedLocalAgentAIConfigSnapshot,
} from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { invokeChecked } from './invoke.js';
import {
  LocalAppPullSubscription,
  subscribeNimiLocalAppRealtime,
  type NimiLocalAppConversationSubscription,
  type NimiLocalAppRealtimeSubscription,
} from './local-app-streams.js';
import {
  MAX_IDENTIFIER_LENGTH,
  assertAllowedInputKeys,
  assertExactInput,
  assertProjectionKeys,
  decimalRevision,
  decimalUint64,
  identifiers,
  invalidInput,
  invokeLocalAppRecord,
  parseSafeProjection,
  requiredText,
  validateProjectionValue,
} from './local-app-validation.js';
import { assertRecord } from './types.js';
import type { JsonObject, JsonValue } from './types.js';

export type NimiLocalAppAgentReference = {
  readonly agentBinding: string;
  readonly activityAgentRef: string;
  readonly agentHandle: NimiLocalAppAgentHandle;
  readonly displayName: string;
  readonly avatarUrl: string | null;
};

export type NimiLocalAppActivityShellSurface = {
  readonly put: (input: JsonObject) => Promise<JsonObject>;
  readonly list: (input: JsonObject) => Promise<JsonObject>;
  readonly subscribe: (input: { readonly afterChangeSeq: string }) => Promise<NimiLocalAppConversationSubscription>;
  readonly markRead: (input: { readonly activityId: string; readonly displayedRevision: number }) => Promise<JsonObject>;
  readonly open: (input: { readonly activityId: string }) => Promise<JsonObject>;
  readonly openRequests: {
    readonly subscribe: () => Promise<NimiLocalAppConversationSubscription>;
    readonly complete: (input: {
      readonly deliveryId: string;
      readonly completion: 'opened' | 'object-unavailable';
    }) => Promise<JsonObject>;
  };
};

export type NimiLocalAppPresentationMaterialInput = Readonly<{
  fileName: string;
  content: Uint8Array;
  sha256: string;
}> & (
  | Readonly<{ role: 'avatar' | 'motion' | 'background'; mediaType: string }>
  | Readonly<{ role: 'resource-pack'; mediaType: 'application/vnd.nimi.resource-pack+zip' }>
);

export type NimiLocalAppAgentConfigureShellSurface = {
  readonly conversationContext: { readonly update: (input: { readonly agentHandle: string; readonly conversationAnchorId: string; readonly expectedContextRevision: string; readonly firstTurnSequence: string; readonly omitSupplementalContext: boolean }) => Promise<JsonObject> };
  readonly manager: {
    readonly snapshot: (input: {
      readonly agentHandle: string;
      readonly conversationAnchorId?: string;
    }) => Promise<JsonObject>;
  };
  readonly sharedAIConfig: {
    readonly get: (query?: NimiAIConfigQuery) => Promise<NimiSharedLocalAgentAIConfigSnapshot>;
    readonly overwrite: (input: NimiAIConfigOverwriteInput) => Promise<NimiSharedLocalAgentAIConfigOverwriteResult>;
    readonly listOptions: (query: NimiSharedLocalAgentAIConfigOptionsQuery) => Promise<NimiSharedLocalAgentAIConfigOptionsResult>;
  };
  readonly autonomy: {
    readonly snapshot: (input: { readonly agentHandle: string }) => Promise<JsonObject>;
    readonly update: (input: {
      readonly agentHandle: string;
      readonly expectedAutonomyRevision: string;
      readonly intent: unknown;
    }) => Promise<JsonObject>;
  };
  readonly presentation: {
    readonly snapshot: (input: { readonly agentHandle: string }) => Promise<JsonObject>;
    readonly readAsset: (input: { readonly agentHandle: string; readonly assetRef: string }) => Promise<JsonObject>;
    readonly commit: (input: {
      readonly agentHandle: string;
      readonly expectedPresentationRevision: string;
      readonly intent: unknown;
      readonly importedAssets: readonly NimiLocalAppPresentationMaterialInput[];
    }) => Promise<JsonObject>;
  };
  readonly memory: {
    readonly inspect: (input: {
      readonly agentHandle: string;
      readonly limit?: number;
      readonly pageToken?: string;
    }) => Promise<JsonObject>;
    readonly correct: (input: { readonly agentHandle: string; readonly memoryId: string; readonly correctedContent: string }) => Promise<JsonObject>;
    readonly forget: (input: { readonly agentHandle: string; readonly memoryIds: readonly string[]; readonly confirmed: true }) => Promise<JsonObject>;
    readonly setEnabled: (input: { readonly agentHandle: string; readonly enabled: boolean }) => Promise<JsonObject>;
    readonly deleteAll: (input: { readonly agentHandle: string; readonly confirmed: true }) => Promise<JsonObject>;
  };
};

export function listNimiLocalAppAgentReferences(): Promise<readonly NimiLocalAppAgentReference[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentReferenceList'];
  return invokeChecked(command, {}, (value) => {
    if (!Array.isArray(value)) throw new Error(`${command}: result must be an array`);
    const seen = new Set<string>();
    return Object.freeze(value.map((entry) => {
      const record = assertRecord(entry, `${command}: reference must be an object`);
      assertProjectionKeys(record, ['agentHandle', 'agentBinding', 'activityAgentRef', 'displayName', 'avatarUrl'], command, 'Agent reference');
      const activityAgentRef = requiredText(record.activityAgentRef, 'activityAgentRef', command, 64);
      if (!/^agr_[A-Za-z0-9_-]{1,60}$/u.test(activityAgentRef)) throw new Error(`${command}: activityAgentRef is invalid`);
      const agentBinding = requiredText(record.agentBinding, 'agentBinding', command, MAX_IDENTIFIER_LENGTH);
      if (!/^agent_binding_[A-Za-z0-9_-]{43}$/u.test(agentBinding)) throw new Error(`${command}: agentBinding is invalid`);
      const agentHandle = requiredText(record.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH);
      const displayName = requiredText(record.displayName, 'displayName', command, 256);
      if (!/^agent_ref_[A-Za-z0-9_-]{43}$/u.test(agentHandle) || seen.has(agentHandle)) {
        throw new Error(`${command}: agentHandle is invalid`);
      }
      seen.add(agentHandle);
      const avatarUrl = record.avatarUrl;
      if (avatarUrl !== null && !isNimiLocalAppAgentAvatarUrl(avatarUrl)) {
        throw new Error(`${command}: avatarUrl is invalid`);
      }
      return Object.freeze({
        agentHandle: agentHandle as NimiLocalAppAgentHandle,
        agentBinding,
        activityAgentRef,
        displayName,
        avatarUrl: avatarUrl as string | null,
      });
    }));
  });
}

export function getNimiLocalAppAgentManagerSnapshot(input: {
  readonly agentHandle: string;
  readonly conversationAnchorId?: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentManagerSnapshot'];
  assertAllowedInputKeys(input, ['agentHandle', 'conversationAnchorId'], ['agentHandle'], command);
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    ...(input.conversationAnchorId === undefined
      ? {}
      : { conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH) }),
  });
}

export function getNimiLocalAppAgentAutonomySnapshot(
  input: { readonly agentHandle: string },
): Promise<JsonObject> {
  return invokeAgentConfigureHandle('local-app.agentAutonomySnapshot', input);
}

export function updateNimiLocalAppAgentConversationContext(input: {
  readonly agentHandle: string;
  readonly conversationAnchorId: string;
  readonly expectedContextRevision: string;
  readonly firstTurnSequence: string;
  readonly omitSupplementalContext: boolean;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateConversationContext'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'expectedContextRevision', 'firstTurnSequence', 'omitSupplementalContext'], command);
  if (typeof input.omitSupplementalContext !== 'boolean') throw invalidInput(command, 'omitSupplementalContext must be boolean');
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    expectedContextRevision: decimalRevision(input.expectedContextRevision, 'expectedContextRevision', command, false),
    firstTurnSequence: decimalRevision(input.firstTurnSequence, 'firstTurnSequence', command, true),
    omitSupplementalContext: input.omitSupplementalContext,
  });
}

export function updateNimiLocalAppAgentAutonomy(input: {
  readonly agentHandle: string;
  readonly expectedAutonomyRevision: string;
  readonly intent: unknown;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateAutonomy'];
  assertExactInput(input, ['agentHandle', 'expectedAutonomyRevision', 'intent'], command);
  validateProjectionValue(input.intent as JsonValue, command);
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    expectedAutonomyRevision: decimalRevision(input.expectedAutonomyRevision, 'expectedAutonomyRevision', command, false),
    intent: input.intent as JsonValue,
  });
}

export function getNimiLocalAppAgentPresentationSnapshot(
  input: { readonly agentHandle: string },
): Promise<JsonObject> {
  return invokeAgentConfigureHandle('local-app.agentPresentationSnapshot', input);
}

export function readNimiLocalAppAgentPresentationAsset(input: {
  readonly agentHandle: string;
  readonly assetRef: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentPresentationReadAsset'];
  return invokeLocalAppRecord(command, identifiers(input, ['agentHandle', 'assetRef'], command));
}

export async function commitNimiLocalAppAgentPresentation(input: {
  readonly agentHandle: string;
  readonly expectedPresentationRevision: string;
  readonly intent: unknown;
  readonly importedAssets: readonly NimiLocalAppPresentationMaterialInput[];
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentCommitPresentation'];
  assertExactInput(input, ['agentHandle', 'expectedPresentationRevision', 'intent', 'importedAssets'], command);
  if (!Array.isArray(input.importedAssets) || input.importedAssets.length > 3) {
    throw invalidInput(command, 'importedAssets is invalid');
  }
  const seenRoles = new Set<string>();
  const importedAssets = input.importedAssets.map((asset: NimiLocalAppPresentationMaterialInput, index) => {
    assertExactInput(asset, ['role', 'fileName', 'mediaType', 'content', 'sha256'], command);
    if (asset.role !== 'avatar' && asset.role !== 'motion' && asset.role !== 'background' && asset.role !== 'resource-pack') {
      throw invalidInput(command, `importedAssets[${index}].role is invalid`);
    }
    if (seenRoles.has(asset.role)) throw invalidInput(command, `importedAssets[${index}].role is duplicated`);
    seenRoles.add(asset.role);
    const contentLimit = NIMI_PRESENTATION_ASSET_MAX_BYTES[asset.role];
    if (!isNimiLocalAppByteView(asset.content) || asset.content.byteLength === 0 || asset.content.byteLength > contentLimit) {
      throw invalidInput(command, `importedAssets[${index}].content is invalid`);
    }
    if (asset.role === 'resource-pack'
      && (asset.mediaType !== 'application/vnd.nimi.resource-pack+zip' || !asset.fileName.toLowerCase().endsWith('.nimipack'))) {
      throw invalidInput(command, `importedAssets[${index}] is not a Resource Pack archive`);
    }
    return {
      role: asset.role,
      fileName: requiredText(asset.fileName, `importedAssets[${index}].fileName`, command, 512),
      mediaType: requiredText(asset.mediaType, `importedAssets[${index}].mediaType`, command, 512),
      content: Uint8Array.from(asset.content),
      sha256: requiredText(asset.sha256, `importedAssets[${index}].sha256`, command, 512),
    };
  });
  const intent = agentPresentationIntentPayload(input.intent, command, importedAssets.length > 0);
  if (intent.selectImportedResourcePack === true
    && (importedAssets.length !== 1 || importedAssets[0]?.role !== 'resource-pack')) {
    throw invalidInput(command, 'Resource Pack Apply requires exactly one Resource Pack archive');
  }
  if (intent.clearResourcePackSelection === true && importedAssets.length !== 0) {
    throw invalidInput(command, 'Resource Pack Clear cannot import assets');
  }
  if (intent.selectImportedResourcePack !== true
    && intent.clearResourcePackSelection !== true
    && importedAssets.some((asset) => asset.role === 'resource-pack')) {
    throw invalidInput(command, 'Resource Pack material requires Resource Pack Apply intent');
  }
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    expectedPresentationRevision: decimalRevision(input.expectedPresentationRevision, 'expectedPresentationRevision', command, true),
    intent,
    importedAssets: importedAssets as unknown as JsonValue,
  });
}

export function inspectNimiLocalAppAgentMemory(input: {
  readonly agentHandle: string;
  readonly limit?: number;
  readonly pageToken?: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryInspect'];
  assertAllowedInputKeys(input, ['agentHandle', 'limit', 'pageToken'], ['agentHandle'], command);
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw invalidInput(command, 'limit is invalid');
  }
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    limit,
    pageToken: memoryPageToken(input.pageToken ?? '', command),
  });
}

export function correctNimiLocalAppAgentMemory(input: { readonly agentHandle: string; readonly memoryId: string; readonly correctedContent: string }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryCorrect'];
  assertExactInput(input, ['agentHandle', 'memoryId', 'correctedContent'], command);
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    memoryId: requiredText(input.memoryId, 'memoryId', command, MAX_IDENTIFIER_LENGTH),
    correctedContent: requiredText(input.correctedContent, 'correctedContent', command, 16 * 1024),
  });
}

export function forgetNimiLocalAppAgentMemory(input: { readonly agentHandle: string; readonly memoryIds: readonly string[]; readonly confirmed: true }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryForget'];
  assertExactInput(input, ['agentHandle', 'memoryIds', 'confirmed'], command);
  if (input.confirmed !== true || !Array.isArray(input.memoryIds) || input.memoryIds.length === 0 || input.memoryIds.length > 100) {
    throw invalidInput(command, 'confirmed exact Memory targets are required');
  }
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    memoryIds: input.memoryIds.map((id, index) => requiredText(id, `memoryIds[${index}]`, command, MAX_IDENTIFIER_LENGTH)),
    confirmed: true,
  });
}

export function setNimiLocalAppAgentMemoryEnabled(input: { readonly agentHandle: string; readonly enabled: boolean }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemorySwitch'];
  assertExactInput(input, ['agentHandle', 'enabled'], command);
  if (typeof input.enabled !== 'boolean') throw invalidInput(command, 'enabled is invalid');
  return invokeLocalAppRecord(command, { agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH), enabled: input.enabled });
}

export function deleteAllNimiLocalAppAgentMemory(input: { readonly agentHandle: string; readonly confirmed: true }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryDelete'];
  assertExactInput(input, ['agentHandle', 'confirmed'], command);
  if (input.confirmed !== true) throw invalidInput(command, 'confirmation is required');
  return invokeLocalAppRecord(command, { agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH), confirmed: true });
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-kit-044
export function putNimiLocalAppActivity(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityPut'];
  let payload: JsonObject;
  try {
    payload = validateNimiAppActivityShellPutInput(input) as unknown as JsonObject;
  } catch (error) {
    throw invalidInput(command, error instanceof Error ? error.message : 'activity put payload is invalid');
  }
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

export function listNimiLocalAppActivities(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityList'];
  let payload: JsonObject;
  try {
    payload = validateNimiAppActivityShellListInput(input) as unknown as JsonObject;
  } catch (error) {
    throw invalidInput(command, error instanceof Error ? error.message : 'activity list payload is invalid');
  }
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

export function subscribeNimiLocalAppActivityChanges(
  input: { readonly afterChangeSeq: string },
): Promise<NimiLocalAppConversationSubscription> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activitySubscribe'];
  assertExactInput(input, ['afterChangeSeq'], command);
  return invokeChecked(command, { payload: {
    afterChangeSeq: decimalUint64(input.afterChangeSeq, 'afterChangeSeq', command, true),
  } }, (value) => {
    const record = assertRecord(value, `${command}: subscription open is invalid`);
    assertProjectionKeys(record, ['subscriptionId'], command, 'activity subscription');
    return new LocalAppPullSubscription(
      command,
      requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      'activity',
    );
  });
}

export function markNimiLocalAppActivityRead(
  input: { readonly activityId: string; readonly displayedRevision: number },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityMarkRead'];
  assertExactInput(input, ['activityId', 'displayedRevision'], command);
  return invokeChecked(command, { payload: {
    activityId: requiredText(input.activityId, 'activityId', command, MAX_IDENTIFIER_LENGTH),
    displayedRevision: activityRevision(input.displayedRevision, 'displayedRevision', command),
  } }, (value) => parseSafeProjection(value, command));
}

export function openNimiLocalAppActivity(input: { readonly activityId: string }): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpen'];
  return invokeChecked(command, { payload: identifiers(input, ['activityId'], command) }, (value) => {
    const record = parseSafeProjection(value, command);
    assertProjectionKeys(record, ['outcome', 'reason'], command, 'activity open result');
    return record;
  });
}

export function subscribeNimiLocalAppActivityOpenRequests(): Promise<NimiLocalAppConversationSubscription> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpenRequestsSubscribe'];
  return invokeChecked(command, { payload: {} }, (value) => {
    const record = assertRecord(value, `${command}: subscription open is invalid`);
    assertProjectionKeys(record, ['subscriptionId'], command, 'activity open-request subscription');
    return new LocalAppPullSubscription(
      command,
      requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      'activity open-request',
    );
  });
}

export function completeNimiLocalAppActivityOpenRequest(input: {
  readonly deliveryId: string;
  readonly completion: 'opened' | 'object-unavailable';
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpenRequestComplete'];
  assertExactInput(input, ['deliveryId', 'completion'], command);
  if (input.completion !== 'opened' && input.completion !== 'object-unavailable') {
    throw invalidInput(command, 'completion is invalid');
  }
  return invokeChecked(command, { payload: {
    deliveryId: requiredText(input.deliveryId, 'deliveryId', command, MAX_IDENTIFIER_LENGTH),
    completion: input.completion,
  } }, (value) => {
    const record = parseSafeProjection(value, command);
    assertProjectionKeys(record, ['accepted'], command, 'activity open-request completion');
    return record;
  });
}

export function openNimiLocalAppAiRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeOpen'], input);
}

export function openNimiLocalAppRealmRealtime(): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeOpen'], {});
}

export function subscribeNimiLocalAppRealmRealtime(input: JsonObject): Promise<NimiLocalAppRealtimeSubscription> {
  return subscribeNimiLocalAppRealtime(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscribe'], input);
}

export function ackNimiLocalAppRealmRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeAck'], input);
}

export function closeNimiLocalAppRealmRealtimeSubscription(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscriptionClose'], input);
}

export function closeNimiLocalAppRealmRealtimeChannel(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeChannelClose'], input);
}

export function appendNimiLocalAppAiRealtimeInput(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeAppendInput'], input);
}

export function submitNimiLocalAppAiRealtimeOwnerControl(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubmitOwnerControl'], input);
}

export function interruptNimiLocalAppAiRealtimeOutput(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeInterruptOutput'], input);
}

export function closeNimiLocalAppAiRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeClose'], input);
}

export function openNimiLocalAppAgentRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeOpen'], input);
}

export function appendNimiLocalAppAgentRealtimeInput(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeAppendInput'], input);
}

export function getNimiLocalAppAgentRealtimeStatus(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeStatus'], input);
}

export function interruptNimiLocalAppAgentRealtimeOutput(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeInterruptOutput'], input);
}

export function closeNimiLocalAppAgentRealtime(input: JsonObject): Promise<JsonObject> {
  return invokeLocalAppRecord(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeClose'], input);
}

export function subscribeNimiLocalAppAiRealtime(input: JsonObject): Promise<NimiLocalAppRealtimeSubscription> {
  return subscribeNimiLocalAppRealtime(NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeSubscribe'], input);
}

export function subscribeNimiLocalAppAgentRealtime(input: JsonObject): Promise<NimiLocalAppRealtimeSubscription> {
  return subscribeNimiLocalAppRealtime(NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeSubscribe'], input);
}

function invokeAgentConfigureHandle(
  operation: 'local-app.agentAutonomySnapshot' | 'local-app.agentPresentationSnapshot',
  input: { readonly agentHandle: string },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS[operation];
  return invokeLocalAppRecord(command, identifiers(input, ['agentHandle'], command));
}

function agentPresentationIntentPayload(
  value: unknown,
  command: string,
  allowEmptyForImportedAsset = false,
): JsonObject {
  const intent = assertRecord(value, `${command}: intent must be an object`);
  if (Object.prototype.hasOwnProperty.call(intent, 'selectImportedResourcePack')) {
    assertExactInput(intent, ['selectImportedResourcePack'], command);
    if (intent.selectImportedResourcePack !== true) {
      throw invalidInput(command, 'intent.selectImportedResourcePack must be true');
    }
    return { selectImportedResourcePack: true };
  }
  if (Object.prototype.hasOwnProperty.call(intent, 'clearResourcePackSelection')) {
    assertExactInput(intent, ['clearResourcePackSelection'], command);
    if (intent.clearResourcePackSelection !== true) {
      throw invalidInput(command, 'intent.clearResourcePackSelection must be true');
    }
    return { clearResourcePackSelection: true };
  }
  const allowed = [
    'contentFormat', 'avatarAssetRef', 'motionAssetRef', 'expressionProfileRef', 'idlePreset',
    'interactionPolicyRef', 'defaultVoiceReference', 'expectedPresetConfigRevision', 'avatarAutoplay', 'backgroundAssetRef',
  ];
  assertAllowedInputKeys(intent, allowed, [], command);
  if (Object.keys(intent).length === 0 && !allowEmptyForImportedAsset) {
    throw invalidInput(command, 'intent requires a patch field');
  }
  if (intent.contentFormat !== undefined
    && !['vrm', 'live2d', 'image', 'glb'].includes(String(intent.contentFormat))) {
    throw invalidInput(command, 'intent.contentFormat is invalid');
  }
  if (intent.avatarAutoplay !== undefined && typeof intent.avatarAutoplay !== 'boolean') {
    throw invalidInput(command, 'intent.avatarAutoplay is invalid');
  }
  const projected: JsonObject = {};
  if (intent.contentFormat !== undefined) projected.contentFormat = intent.contentFormat as string;
  for (const key of [
    'avatarAssetRef', 'motionAssetRef', 'expressionProfileRef', 'idlePreset', 'interactionPolicyRef',
    'defaultVoiceReference', 'backgroundAssetRef',
  ]) {
    if (intent[key] !== undefined) {
      if (typeof intent[key] !== 'string' || intent[key].trim() !== intent[key]
        || new TextEncoder().encode(intent[key]).byteLength > MAX_IDENTIFIER_LENGTH) {
        throw invalidInput(command, `intent.${key} is invalid`);
      }
      projected[key] = intent[key] as string;
    }
  }
  if (intent.expectedPresetConfigRevision !== undefined) {
    const reference = projected.defaultVoiceReference;
    if (typeof reference !== 'string' || !/^preset_voice_id:[^\s\p{Cc}][^\p{Cc}]*$/u.test(reference)) {
      throw invalidInput(command, 'a cloud preset requires a named preset voice');
    }
    projected.expectedPresetConfigRevision = decimalUint64(
      intent.expectedPresetConfigRevision, 'expectedPresetConfigRevision', command, false,
    );
  }
  if (intent.avatarAutoplay !== undefined) projected.avatarAutoplay = intent.avatarAutoplay;
  return projected;
}

function memoryPageToken(value: unknown, command: string): string {
  if (typeof value !== 'string' || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > 1024
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw invalidInput(command, 'pageToken is invalid');
  }
  return value;
}

function activityRevision(value: unknown, field: string, command: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { BridgeError, invokeChecked } from './invoke.js';
import {
  MAX_IDENTIFIER_LENGTH,
  MAX_WORLD_CORE_REQUEST_BYTES,
  assertAllowedInputKeys,
  assertProjectionKeys,
  boundedSafeInteger,
  invalidInput,
  nonNegativeInteger,
  parseSafeProjection,
  requiredText,
  requiredUtf8Text,
  validateProjectionValue,
  validateStorageJsonValue,
} from './local-app-validation.js';
import { assertRecord } from './types.js';
import type { JsonObject } from './types.js';

export type NimiLocalAppWorldCharacterListInput = {
  readonly visibility?: 'private' | 'unlisted' | 'public' | 'system';
  readonly afterId?: string;
  readonly take?: number;
};

export type NimiLocalAppWorldEntityListInput = {
  readonly kind?: string;
  readonly afterId?: string;
  readonly take?: number;
};

export type NimiLocalAppWorldRelationshipListInput = {
  readonly entityId?: string;
  readonly sourceEntityId?: string;
  readonly targetEntityId?: string;
  readonly type?: string;
  readonly afterId?: string;
  readonly take?: number;
};

export type NimiLocalAppWorldCoreListInput = {
  readonly take?: number;
  readonly visibility?: 'private' | 'unlisted' | 'public' | 'system';
  readonly q?: string;
  readonly afterId?: string;
};

export type NimiLocalAppPersonaCharacterListOwnedInput = {
  readonly worldId?: string;
  readonly visibility?: 'private' | 'unlisted' | 'public';
  readonly afterId?: string;
  readonly take?: number;
};

export function listNimiLocalAppWorldCores(
  input: NimiLocalAppWorldCoreListInput = {},
): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreList'];
  assertAllowedInputKeys(input, ['take', 'visibility', 'q', 'afterId'], [], command);
  const payload: JsonObject = {};
  if (input.take !== undefined) payload.take = nonNegativeInteger(input.take, command, 'take');
  if (input.visibility !== undefined) payload.visibility = worldVisibility(input.visibility, command);
  if (input.q !== undefined) {
    if (typeof input.q !== 'string' || [...input.q].length > 100) throw invalidInput(command, 'q is invalid');
    payload.q = input.q.trim();
  }
  if (input.afterId !== undefined) payload.afterId = requiredUtf8Text(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  return invokeChecked(command, { payload }, (value) => {
    if (!Array.isArray(value)) throw new Error(`${command}: result must be an array`);
    return Object.freeze(value.map((entry) => parseWorldCreatorProjection(entry, command, 'world')));
  });
}

export function createNimiLocalAppWorldCore(input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreCreate'];
  const record = assertRecord(input, `${command}: input must be an object`);
  assertAllowedInputKeys(
    record,
    ['core', 'id', 'lorebookDeclaration', 'origin', 'visibility'],
    ['core', 'lorebookDeclaration', 'origin'],
    command,
  );
  const core = assertRecord(record.core, `${command}: core must be an object`);
  const lorebookDeclaration = assertRecord(
    record.lorebookDeclaration,
    `${command}: lorebookDeclaration must be an object`,
  );
  const origin = assertRecord(record.origin, `${command}: origin must be an object`);
  assertAllowedInputKeys(
    origin,
    ['kind', 'parentCharacterId', 'parentWorldId', 'sourceContentHash', 'sourceId', 'sourceVersion'],
    ['kind'],
    command,
  );
  if (!['manual', 'forge', 'worldCharacterDerivation', 'import', 'system'].includes(String(origin.kind))) {
    throw invalidInput(command, 'origin.kind is invalid');
  }
  for (const key of ['parentCharacterId', 'parentWorldId', 'sourceContentHash', 'sourceId', 'sourceVersion']) {
    if (origin[key] !== undefined) requiredText(origin[key], `origin.${key}`, command, MAX_IDENTIFIER_LENGTH);
  }
  if (record.id !== undefined) requiredText(record.id, 'id', command, MAX_IDENTIFIER_LENGTH);
  if (record.visibility !== undefined) worldVisibility(record.visibility, command);
  validateStorageJsonValue(core, command);
  validateStorageJsonValue(lorebookDeclaration, command);
  const encoded = JSON.stringify(record);
  if (new TextEncoder().encode(encoded).byteLength > MAX_WORLD_CORE_REQUEST_BYTES) {
    throw invalidInput(command, 'world core exceeds the request bound');
  }
  return invokeChecked(command, { payload: record }, (value) => parseWorldCreatorProjection(value, command, 'world'));
}

// @nimi-authority: rule.nimi.platform.core-protocol.world-creator-app-operations
export function getNimiLocalAppWorldCore(worldId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreGet'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command, 'world'));
}

export function replaceNimiLocalAppWorldCore(worldId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreReplace'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-core', true, command);
  payload.body = body;
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command, 'world'));
}

export function listNimiLocalAppWorldCharacters(
  worldId: string,
  input: NimiLocalAppWorldCharacterListInput = {},
): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterList'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  assertAllowedInputKeys(input, ['visibility', 'afterId', 'take'], [], command);
  if (input.visibility !== undefined) payload.visibility = worldVisibility(input.visibility, command);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, (value) => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(`${command}: result must be a bounded array`);
    return Object.freeze(value.map((entry) => parseWorldCreatorProjection(entry, command)));
  });
}

export function getNimiLocalAppWorldCharacter(characterId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterGet'];
  const payload: JsonObject = { characterId: requiredText(characterId, 'characterId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command));
}

export function createNimiLocalAppWorldCharacter(worldId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterCreate'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-character', false, command);
  payload.body = body;
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command));
}

export function replaceNimiLocalAppWorldCharacter(characterId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCharacterReplace'];
  const payload: JsonObject = { characterId: requiredText(characterId, 'characterId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-character', true, command);
  payload.body = body;
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command));
}

export function listNimiLocalAppWorldEntities(
  worldId: string,
  input: NimiLocalAppWorldEntityListInput = {},
): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityList'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  assertAllowedInputKeys(input, ['kind', 'afterId', 'take'], [], command);
  if (input.kind !== undefined) payload.kind = requiredText(input.kind, 'kind', command, MAX_IDENTIFIER_LENGTH);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, (value) => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(`${command}: result must be a bounded array`);
    return Object.freeze(value.map((entry) => parseWorldCreatorProjection(entry, command)));
  });
}

export function getNimiLocalAppWorldEntity(entityId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityGet'];
  const payload: JsonObject = { entityId: requiredText(entityId, 'entityId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command));
}

export function createNimiLocalAppWorldEntity(worldId: string, input: unknown): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldEntityCreate'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  const body = assertRecord(input, 'World creator body must be an object');
  validateWorldCreatorBody(body, 'world-entity', false, command);
  payload.body = body;
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command));
}

export function listNimiLocalAppWorldRelationships(
  worldId: string,
  input: NimiLocalAppWorldRelationshipListInput = {},
): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldRelationshipList'];
  const payload: JsonObject = { worldId: requiredText(worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH) };
  assertAllowedInputKeys(input, ['entityId', 'sourceEntityId', 'targetEntityId', 'type', 'afterId', 'take'], [], command);
  if (input.entityId !== undefined) payload.entityId = requiredText(input.entityId, 'entityId', command, MAX_IDENTIFIER_LENGTH);
  if (input.sourceEntityId !== undefined) payload.sourceEntityId = requiredText(input.sourceEntityId, 'sourceEntityId', command, MAX_IDENTIFIER_LENGTH);
  if (input.targetEntityId !== undefined) payload.targetEntityId = requiredText(input.targetEntityId, 'targetEntityId', command, MAX_IDENTIFIER_LENGTH);
  if (input.type !== undefined) payload.type = requiredText(input.type, 'type', command, MAX_IDENTIFIER_LENGTH);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, (value) => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(`${command}: result must be a bounded array`);
    return Object.freeze(value.map((entry) => parseWorldCreatorProjection(entry, command)));
  });
}

export function getNimiLocalAppWorldRelationship(relationshipId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldRelationshipGet'];
  const payload: JsonObject = { relationshipId: requiredText(relationshipId, 'relationshipId', command, MAX_IDENTIFIER_LENGTH) };
  return invokeChecked(command, { payload }, (value) => parseWorldCreatorProjection(value, command));
}

export function getNimiLocalAppWorldCreationEligibility(): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCreationEligibilityGet'];
  return invokeChecked(command, {}, (value) => {
    const record = assertRecord(value, `${command}: eligibility must be an object`);
    assertProjectionKeys(record, ['canCreateWorld'], command, 'world creation eligibility');
    if (typeof record.canCreateWorld !== 'boolean') throw new Error(`${command}: canCreateWorld must be boolean`);
    return Object.freeze({ canCreateWorld: record.canCreateWorld });
  });
}

export function listNimiLocalAppOwnedPersonaCharacters(
  input: NimiLocalAppPersonaCharacterListOwnedInput = {},
): Promise<readonly JsonObject[]> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterListOwned'];
  assertAllowedInputKeys(input, ['worldId', 'visibility', 'afterId', 'take'], [], command);
  const payload: JsonObject = {};
  if (input.worldId !== undefined) payload.worldId = requiredText(input.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH);
  if (input.visibility !== undefined) payload.visibility = personaWritableVisibility(input.visibility, command);
  if (input.afterId !== undefined) payload.afterId = requiredText(input.afterId, 'afterId', command, MAX_IDENTIFIER_LENGTH);
  if (input.take !== undefined) payload.take = boundedSafeInteger(input.take, 'take', command, 1, 500);
  return invokeChecked(command, { payload }, (value) => {
    if (!Array.isArray(value) || value.length > 500) throw new Error(`${command}: result must be a bounded array`);
    return Object.freeze(value.map((entry) => parseOpaquePersonaProjection(entry, command)));
  });
}

export function getNimiLocalAppOwnedPersonaCharacter(personaCharacterId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterGetOwned'];
  return invokeChecked(
    command,
    { payload: { personaCharacterId: requiredText(personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH) } },
    (value) => parseOpaquePersonaProjection(value, command),
  );
}

export function createNimiLocalAppPersonaCharacter(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterCreate'];
  const payload = personaCharacterWriteInput(input, false, command);
  return invokeChecked(command, { payload }, (value) => parseOpaquePersonaProjection(value, command));
}

export function replaceNimiLocalAppPersonaCharacter(input: JsonObject): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterReplace'];
  const payload = personaCharacterWriteInput(input, true, command);
  return invokeChecked(command, { payload }, (value) => parseOpaquePersonaProjection(value, command));
}

export function deleteNimiLocalAppPersonaCharacter(personaCharacterId: string): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterDelete'];
  const id = requiredText(personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH);
  return invokeChecked(command, { payload: { personaCharacterId: id } }, (value) => {
    const result = assertRecord(value, `${command}: result must be an object`);
    assertAllowedInputKeys(result, ['personaCharacterId', 'deleted'], ['personaCharacterId', 'deleted'], command);
    if (result.personaCharacterId !== id || result.deleted !== true) {
      throw new Error(`${command}: result is invalid`);
    }
    return Object.freeze({ personaCharacterId: id, deleted: true });
  });
}

export function listNimiLocalAppRealmChats(
  input: { readonly cursor?: string; readonly limit?: number } = {},
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.realmChatList'];
  assertAllowedInputKeys(input, ['cursor', 'limit'], [], command);
  const payload: JsonObject = {};
  if (input.cursor !== undefined) payload.cursor = requiredText(input.cursor, 'cursor', command, MAX_IDENTIFIER_LENGTH);
  if (input.limit !== undefined) payload.limit = boundedSafeInteger(input.limit, 'limit', command, 1, 50);
  return invokeChecked(command, { payload }, (value) => Object.freeze(parseSafeProjection(value, command)));
}

export function parseOpaquePersonaProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command}: PersonaCharacter result must be an object`);
  validateStorageJsonValue(record, command);
  return Object.freeze(record);
}

function personaCharacterWriteInput(input: JsonObject, replace: boolean, command: string): JsonObject {
  const record = assertRecord(input, `${command}: input must be an object`);
  const keys = replace
    ? ['personaCharacterId', 'baseContentHash', 'baseContentRevision', 'worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile']
    : ['worldId', 'visibility', 'origin', 'lorebookDeclaration', 'profile'];
  if (replace && (!Number.isSafeInteger(record.baseContentRevision) || Number(record.baseContentRevision) < 0)) {
    throw invalidInput(command, 'baseContentRevision is invalid');
  }
  assertAllowedInputKeys(record, keys, keys, command);
  requiredText(record.worldId, 'worldId', command, MAX_IDENTIFIER_LENGTH);
  personaWritableVisibility(record.visibility, command);
  if (!record.origin || typeof record.origin !== 'object' || Array.isArray(record.origin)
    || !record.lorebookDeclaration || typeof record.lorebookDeclaration !== 'object' || Array.isArray(record.lorebookDeclaration)
    || !record.profile || typeof record.profile !== 'object' || Array.isArray(record.profile)) {
    throw invalidInput(command, 'origin, lorebookDeclaration, and profile must be objects');
  }
  if (replace) {
    requiredText(record.personaCharacterId, 'personaCharacterId', command, MAX_IDENTIFIER_LENGTH);
    if (typeof record.baseContentHash !== 'string' || !/^[a-f0-9]{64}$/u.test(record.baseContentHash)) {
      throw invalidInput(command, 'baseContentHash is invalid');
    }
  }
  validateStorageJsonValue(record, command);
  if (new TextEncoder().encode(JSON.stringify(record)).byteLength > MAX_WORLD_CORE_REQUEST_BYTES) {
    throw new BridgeError('PersonaCharacter request is too large', command, {
      code: 'request-too-large', reasonCode: 'request-too-large', actionHint: 'reduce_persona_character_request', source: 'renderer',
    });
  }
  return { ...record } as JsonObject;
}

function parseWorldCreatorProjection(value: unknown, command: string, family: 'world' | 'related' = 'related'): JsonObject {
  const record = assertRecord(value, `${command}: expected a Realm source record`);
  validateStorageJsonValue(record, command);
  const { core, profile, ...frame } = record;
  const frameKeys = ['id', 'schemaVersion', 'contentRevision', 'contentHash', 'origin', 'createdAt', 'updatedAt',
    'creatorId', 'worldId', 'visibility', 'lorebookDeclaration', 'worldEntityRef', 'validity', 'materializationReadiness', 'sourceHash',
    'kind', 'sourceEntityId', 'targetEntityId', 'type'];
  if (family === 'world') {
    if (typeof frame.canEdit !== 'boolean') throw new Error(`${command}: invalid WorldCore edit access`);
    frameKeys.push('canEdit');
  }
  if (Object.keys(frame).some((key) => !frameKeys.includes(key))) throw new Error(`${command}: invalid Realm source frame`);
  validateProjectionValue(frame, command);
  const source = profile ?? core;
  if (source !== undefined) {
    const assets = assertRecord(source, `${command}: source must be an object`).assets;
    if (assets !== undefined) {
      const refs = assertRecord(assets, `${command}: assets must be an object`).externalRefs;
      if (refs !== undefined) validateProjectionValue(refs, command);
    }
  }
  return Object.freeze(record);
}

function validateWorldCreatorBody(body: JsonObject, family: string, replace: boolean, command: string): void {
  const required = family === 'world-core' ? ['core', 'origin', 'lorebookDeclaration'] : family === 'world-character' ? ['profile', 'origin', 'lorebookDeclaration', 'worldEntityRef'] : ['core', 'origin', 'kind'];
  if (replace) required.push('baseContentHash', 'baseContentRevision');
  const allowed = [...required, 'id', ...(family === 'world-entity' ? [] : ['visibility'])];
  assertAllowedInputKeys(body, allowed, required, command);
  if (replace) {
    if (typeof body.baseContentHash !== 'string' || !/^[a-f0-9]{64}$/u.test(body.baseContentHash)) {
      throw invalidInput(command, 'baseContentHash is invalid');
    }
    if (!Number.isSafeInteger(body.baseContentRevision) || Number(body.baseContentRevision) < 0) {
      throw invalidInput(command, 'baseContentRevision is invalid');
    }
  }
  validateStorageJsonValue(body, command);
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_WORLD_CORE_REQUEST_BYTES) throw invalidInput(command, 'request is too large');
}

function worldVisibility(value: unknown, command: string): 'private' | 'unlisted' | 'public' | 'system' {
  if (value !== 'private' && value !== 'unlisted' && value !== 'public' && value !== 'system') {
    throw invalidInput(command, 'visibility is invalid');
  }
  return value;
}

function personaWritableVisibility(value: unknown, command: string): 'private' | 'unlisted' | 'public' {
  if (value !== 'private' && value !== 'unlisted' && value !== 'public') {
    throw invalidInput(command, 'visibility is invalid');
  }
  return value;
}

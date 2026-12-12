import {
  FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS as SDK_FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS,
  isNimiLocalAppByteView,
  validateNimiLocalAppSpeechAlignment,
} from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { BridgeError, invokeChecked } from './invoke.js';
import { assertRecord, parseRequiredString } from './types.js';
import type { JsonObject, JsonValue } from './types.js';

export const MAX_IDENTIFIER_LENGTH = 512;
export const MAX_TEXT_CANDIDATE_RESULT_BYTES = 256 * 1024;
export const MAX_STORAGE_PATH_BYTES = 240;
export const MAX_ASSET_PATH_BYTES = 1024;
export const MAX_ASSET_PATH_COMPONENTS = 32;
export const MAX_ASSET_COMPONENT_BYTES = 255;
export const MAX_STORAGE_DOCUMENT_BYTES = 256 * 1024;
export const MAX_WORLD_CORE_REQUEST_BYTES = 2 * 1024 * 1024;

export const FORBIDDEN_PROJECTION_KEYS = new Set([
  'endpoint', 'authorization', 'token', 'localappprincipalid', 'localapprecordid',
  'trustclass', 'provenancerevision', 'launchlease', 'bootstrap', 'processid',
  'sessionid', 'sessionproof', 'accountid', 'grantid', 'runtimebootepoch',
]);
export const FORBIDDEN_AI_CONFIG_INPUT_KEYS = new Set([
  ...FORBIDDEN_PROJECTION_KEYS,
  'owner', 'appid',
]);
export const FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS: ReadonlySet<string> = SDK_FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS;

const LOCAL_APP_STATUS_STATES = new Set([
  'authorizing', 'ready', 'denied', 'runtime-unavailable', 'revoked', 'project-changed',
]);

export type NimiLocalAppCurrentUserDisplay = {
  readonly handle: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
};

export type NimiLocalAppCurrentUserStatus = {
  readonly state: 'ready' | 'unavailable';
  readonly value: NimiLocalAppCurrentUserDisplay | null;
  readonly reasonCode: string;
  readonly retryable: boolean;
};

export type NimiLocalAppSessionStatus = {
  readonly state: 'authorizing' | 'ready' | 'denied' | 'runtime-unavailable' | 'revoked' | 'project-changed';
  readonly reasonCode: string;
  readonly retryable: boolean;
  readonly currentUser: NimiLocalAppCurrentUserStatus;
  readonly features: Readonly<{ modelSettings: boolean; localAgents: boolean; agentManagement: boolean }>;
};

export function getNimiLocalAppSessionStatus(): Promise<NimiLocalAppSessionStatus> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.sessionStatus'];
  return invokeChecked(command, {}, (value) => parseSessionStatus(value, command));
}

export function invokeLocalAppRecord(command: string, payload: JsonObject): Promise<JsonObject> {
  return invokeChecked(command, { payload }, (value) => parseSafeProjection(value, command));
}

export function parseSafeProjection(value: unknown, command: string): JsonObject {
  const record = assertRecord(value, `${command} returned invalid payload`);
  validateProjectionValue(record, command);
  return record;
}

export function validateProjectionValue(value: JsonValue, command: string): void {
  if (value === undefined) throw new Error(`${command}: result cannot contain undefined`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateProjectionValue(entry, command);
    return;
  }
  if (!value || typeof value !== 'object') throw new Error(`${command}: result is not JSON-compatible`);
  // Exact byte views are opaque leaves checked at their field; other binary
  // views are never carrier data.
  if (ArrayBuffer.isView(value)) {
    if (isNimiLocalAppByteView(value)) return;
    throw new Error(`${command}: result is not JSON-compatible`);
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'speechAlignment') {
      validateNimiLocalAppSpeechAlignment(entry);
      continue;
    }
    if (FORBIDDEN_PROJECTION_KEYS.has(normalizeFieldName(key))) {
      throw new Error(`${command}: protected field ${key} is forbidden`);
    }
    validateProjectionValue(entry, command);
  }
}

export function validateStorageJsonValue(
  value: unknown,
  command: string,
  depth = 0,
  nodes = { value: 0 },
): void {
  nodes.value += 1;
  if (depth > 32 || nodes.value > 100_000) throw new Error(`${command}: value exceeds structural bounds`);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const entry of value) validateStorageJsonValue(entry, command, depth + 1, nodes);
    return;
  }
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${command}: value is not JSON-compatible`);
  }
  for (const entry of Object.values(value as Record<string, unknown>)) {
    validateStorageJsonValue(entry, command, depth + 1, nodes);
  }
}

export function assertProjectionKeys(
  record: JsonObject,
  keys: readonly string[],
  command: string,
  label: string,
): void {
  if (JSON.stringify(Object.keys(record).sort()) !== JSON.stringify([...keys].sort())) {
    throw new Error(`${command}: ${label} fields are invalid`);
  }
}

export function nonNegativeInteger(value: unknown, command: string, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${command}: ${field} is invalid`);
  }
  return value;
}

export function boundedSafeInteger(
  value: unknown,
  field: string,
  command: string,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

export function normalizeFieldName(value: string): string {
  return value.replace(/[^a-z0-9]/giu, '').toLowerCase();
}

export function identifiers<T extends object>(
  input: T,
  keys: readonly (keyof T & string)[],
  command: string,
  exactKeys: readonly (keyof T & string)[] = keys,
): JsonObject {
  assertExactInput(input, exactKeys, command);
  return Object.fromEntries(keys.map((key) => [
    key,
    requiredText(input[key], key, command, MAX_IDENTIFIER_LENGTH),
  ]));
}

export function decimalRevision(
  value: unknown,
  field: string,
  command: string,
  allowZero: boolean,
): string {
  if (typeof value !== 'string'
    || !/^(?:0|[1-9][0-9]*)$/u.test(value)
    || (!allowZero && value === '0')) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return value;
}

export function decimalUint64(
  value: unknown,
  field: string,
  command: string,
  allowZero: boolean,
): string {
  const normalized = decimalRevision(value, field, command, allowZero);
  if (BigInt(normalized) > 18_446_744_073_709_551_615n) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

export function assertExactInput<T extends object>(
  input: T,
  keys: readonly (keyof T & string)[],
  command: string,
): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidInput(command, 'input must be an object');
  if (JSON.stringify(Object.keys(input).sort()) !== JSON.stringify([...keys].sort())) {
    throw invalidInput(command, `input fields must be exactly ${keys.join(', ')}`);
  }
}

export function assertAllowedInputKeys(
  input: object,
  allowedKeys: readonly string[],
  requiredKeys: readonly string[],
  command: string,
): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidInput(command, 'input must be an object');
  const keys = Object.keys(input);
  if (keys.some((key) => !allowedKeys.includes(key))
    || requiredKeys.some((key) => !Object.hasOwn(input, key))) {
    throw invalidInput(command, `input fields must be limited to ${allowedKeys.join(', ')}`);
  }
}

export function requiredText(value: unknown, field: string, command: string, maxLength: number): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || normalized.length > maxLength) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

export function requiredUtf8Text(value: unknown, field: string, command: string, maxBytes: number): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized !== value || new TextEncoder().encode(normalized).byteLength > maxBytes) {
    throw invalidInput(command, `${field} is invalid`);
  }
  return normalized;
}

export function projectionUtf8Content(
  value: unknown,
  field: string,
  command: string,
  maxBytes: number,
  allowWhitespace = false,
): string {
  if (typeof value !== 'string' || (allowWhitespace ? value.length === 0 : !value.trim())
    || value.includes('\0') || new TextEncoder().encode(value).byteLength > maxBytes) {
    throw new Error(`${command}: ${field} output is invalid`);
  }
  return value;
}

export function invalidInput(command: string, reason: string): BridgeError {
  return new BridgeError(`Local-app operation input is invalid: ${reason}`, command, {
    code: 'invalid-payload',
    reasonCode: 'renderer-local-app-payload-invalid',
    actionHint: 'send_only_declared_local_app_operation_fields',
    source: 'renderer',
  });
}

export function safeAgentAvatarUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:'
      && parsed.username === ''
      && parsed.password === ''
      && parsed.search === ''
      && parsed.hash === ''
      && (parsed.port === '' || parsed.port === '443')
      && parsed.hostname !== 'localhost'
      && !parsed.hostname.endsWith('.localhost')
      && !parsed.hostname.endsWith('.local')
      && !parsed.hostname.endsWith('.internal')
      && !/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(parsed.hostname)
      && !parsed.hostname.includes(':');
  } catch {
    return false;
  }
}

function parseSessionStatus(value: unknown, command: string): NimiLocalAppSessionStatus {
  const record = parseSafeProjection(value, command);
  assertProjectionKeys(record, ['state', 'reasonCode', 'retryable', 'currentUser', 'features'], command, 'session status');
  const state = parseRequiredString(record.state, 'state', command);
  const reasonCode = parseRequiredString(record.reasonCode, 'reasonCode', command);
  if (!LOCAL_APP_STATUS_STATES.has(state) || typeof record.retryable !== 'boolean') {
    throw new Error(`${command}: session status projection is invalid`);
  }
  const features = assertRecord(record.features, `${command}: App features are invalid`);
  assertProjectionKeys(features, ['modelSettings', 'localAgents', 'agentManagement'], command, 'App features');
  const { modelSettings, localAgents, agentManagement } = features;
  if (typeof modelSettings !== 'boolean' || typeof localAgents !== 'boolean' || typeof agentManagement !== 'boolean') {
    throw new Error(`${command}: App features are invalid`);
  }
  return {
    features: { modelSettings, localAgents, agentManagement },
    state: state as NimiLocalAppSessionStatus['state'],
    reasonCode,
    retryable: record.retryable,
    currentUser: parseCurrentUserStatus(record.currentUser, command),
  };
}

function parseCurrentUserStatus(value: unknown, command: string): NimiLocalAppCurrentUserStatus {
  const status = assertRecord(value, `${command}: Current User status is invalid`);
  assertProjectionKeys(status, ['state', 'value', 'reasonCode', 'retryable'], command, 'Current User status');
  const state = parseRequiredString(status.state, 'currentUser.state', command);
  const reasonCode = parseRequiredString(status.reasonCode, 'currentUser.reasonCode', command);
  if (typeof status.retryable !== 'boolean') throw new Error(`${command}: Current User retryable is invalid`);
  if (state === 'unavailable' && status.value === null && reasonCode === 'current-user-display-unavailable') {
    return { state, value: null, reasonCode, retryable: status.retryable };
  }
  if (state !== 'ready' || reasonCode !== 'action-executed' || status.retryable) {
    throw new Error(`${command}: Current User status posture is invalid`);
  }
  const display = assertRecord(status.value, `${command}: Current User display is invalid`);
  assertProjectionKeys(display, ['handle', 'displayName', 'avatarUrl'], command, 'Current User display');
  const handle = boundedCurrentUserText(display.handle, 'handle', 160, command);
  const displayName = boundedCurrentUserText(display.displayName, 'displayName', 256, command);
  if (display.avatarUrl !== null && !safeCurrentUserAvatarUrl(display.avatarUrl)) {
    throw new Error(`${command}: Current User avatarUrl is invalid`);
  }
  return {
    state,
    value: { handle, displayName, avatarUrl: display.avatarUrl as string | null },
    reasonCode,
    retryable: false,
  };
}

function boundedCurrentUserText(value: unknown, field: string, maximum: number, command: string): string {
  if (typeof value !== 'string' || !value || value.trim() !== value
    || new TextEncoder().encode(value).byteLength > maximum || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${command}: Current User ${field} is invalid`);
  }
  return value;
}

function safeCurrentUserAvatarUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 2048) return false;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    if (parsed.protocol === 'https:') return !parsed.port || parsed.port === '443';
    return parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.port === '3002';
  } catch {
    return false;
  }
}

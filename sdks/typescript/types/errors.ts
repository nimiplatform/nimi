import type { JsonObject } from './json';

export type NimiErrorSource = 'realm' | 'runtime' | 'sdk';

export type NimiRejectionLayer =
  | 'config_or_routing'
  | 'custody_or_input'
  | 'dialect_surface'
  | 'upstream_or_engine'
  | 'wire_decode'
  | 'transport';

export interface NimiExecutionDiagnostic {
  readonly layer: NimiRejectionLayer;
  readonly dialect: string;
  readonly field: string;
  readonly upstreamStatus?: number;
  readonly upstreamCode: string;
  readonly upstreamMessage: string;
  readonly retryable: boolean;
}

export interface NimiExecutionInterruption {
  readonly cause: 'runtime-restart' | 'unspecified';
  readonly resubmitDisposition: 'caller-may-resubmit' | 'outcome-uncertain';
}

export type NimiError = Error & {
  code: string;
  reasonCode: string;
  actionHint: string;
  traceId: string;
  retryable: boolean;
  source: NimiErrorSource;
  details?: JsonObject;
  interruption?: NimiExecutionInterruption;
  diagnostic?: NimiExecutionDiagnostic;
};

export interface CreateNimiErrorInput {
  readonly message: string;
  readonly code?: string;
  readonly reasonCode: string;
  readonly actionHint?: string;
  readonly traceId?: string;
  readonly retryable?: boolean;
  readonly source?: NimiErrorSource;
  readonly details?: JsonObject;
  readonly interruption?: NimiExecutionInterruption;
  readonly diagnostic?: NimiExecutionDiagnostic;
  readonly cause?: unknown;
}

type ExtractedNimiErrorFields = {
  code?: string;
  reasonCode?: string;
  actionHint?: string;
  traceId?: string;
  retryable?: boolean;
  message?: string;
  details?: JsonObject;
  interruption?: NimiExecutionInterruption;
  diagnostic?: NimiExecutionDiagnostic;
};

export type NimiErrorFields = Omit<ExtractedNimiErrorFields, 'details'>;

export type CreateOfflineNimiErrorInput = {
  source: NimiErrorSource;
  reasonCode: string;
  message: string;
  actionHint: string;
  retryable?: boolean;
  traceId?: string;
  details?: JsonObject;
  interruption?: NimiExecutionInterruption;
  diagnostic?: NimiExecutionDiagnostic;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function normalizeText(value: unknown): string {
  return String(value || '').trim();
}

function readString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = normalizeText(record[key]);
    if (value) {
      return value;
    }
  }
  return '';
}

function readBoolean(record: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'boolean') {
      return value;
    }
  }
  return undefined;
}

function readExecutionInterruption(value: unknown): NimiExecutionInterruption | undefined {
  const record = asRecord(value);
  if (record.cause === 'runtime-restart'
    && (record.resubmitDisposition === 'caller-may-resubmit' || record.resubmitDisposition === 'outcome-uncertain')) {
    return { cause: 'runtime-restart', resubmitDisposition: record.resubmitDisposition };
  }
  if (record.cause === 'unspecified' && record.resubmitDisposition === 'outcome-uncertain') {
    return { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' };
  }
  return undefined;
}

export function parseNimiRejectionLayer(value: unknown): NimiRejectionLayer | undefined {
  if (typeof value === 'number') {
    switch (value) {
      case 1: return 'config_or_routing';
      case 2: return 'custody_or_input';
      case 3: return 'dialect_surface';
      case 4: return 'upstream_or_engine';
      case 5: return 'wire_decode';
      case 6: return 'transport';
      default: return undefined;
    }
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/^rejection_layer_/, '').replaceAll('-', '_');
  switch (normalized) {
    case 'config_or_routing':
    case 'custody_or_input':
    case 'dialect_surface':
    case 'upstream_or_engine':
    case 'wire_decode':
    case 'transport':
      return normalized;
    default:
      return undefined;
  }
}

const MAX_DIAGNOSTIC_DIALECT_BYTES = 128;
const MAX_DIAGNOSTIC_FIELD_BYTES = 128;
const MAX_DIAGNOSTIC_UPSTREAM_CODE_BYTES = 64;
const MAX_DIAGNOSTIC_UPSTREAM_MESSAGE_BYTES = 256;
const DIAGNOSTIC_ALLOWED_KEYS = new Set([
  'layer',
  'dialect',
  'field',
  'upstreamStatus',
  'upstreamCode',
  'upstreamMessage',
  'retryable',
]);
const DIAGNOSTIC_REQUIRED_KEYS = [
  'layer',
  'dialect',
  'field',
  'upstreamCode',
  'upstreamMessage',
  'retryable',
] as const;
const DIAGNOSTIC_UTF8_ENCODER = new TextEncoder();

function diagnosticUtf8ByteLength(value: string): number {
  return DIAGNOSTIC_UTF8_ENCODER.encode(value).byteLength;
}

function defaultInvalidDiagnosticFail(detail: string): never {
  throw createNimiError({
    message: detail,
    code: 'SDK_AI_RUNTIME_OUTPUT_INVALID',
    reasonCode: 'SDK_AI_RUNTIME_OUTPUT_INVALID',
    actionHint: 'inspect_runtime_execution_diagnostic',
    source: 'sdk',
    retryable: false,
  });
}

function validateDiagnosticToken(
  value: unknown,
  label: string,
  maxBytes: number,
  fail: (detail: string) => never,
): string {
  if (
    typeof value !== 'string'
    || value.trim() !== value
    || /[\u0000-\u001f\u007f]/u.test(value)
    || diagnosticUtf8ByteLength(value) > maxBytes
  ) {
    return fail(`Invalid execution diagnostic ${label}`);
  }
  return value;
}

/**
 * Strictly validates a canonical 7-field NimiExecutionDiagnostic aligned with
 * Go Runtime (aidiagnostic) and Rust protected-local (grpc_status) bounds.
 */
export function validateNimiExecutionDiagnostic(
  value: unknown,
  fail: (detail: string) => never = defaultInvalidDiagnosticFail,
): NimiExecutionDiagnostic {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('Execution diagnostic must be an object');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!DIAGNOSTIC_ALLOWED_KEYS.has(key)) {
      return fail(`Execution diagnostic contains unsupported field "${key}"`);
    }
  }
  for (const key of DIAGNOSTIC_REQUIRED_KEYS) {
    if (!Object.hasOwn(record, key)) {
      return fail(`Execution diagnostic is missing required field "${key}"`);
    }
  }
  const layer = typeof record.layer === 'string' && record.layer === record.layer.trim()
    ? parseNimiRejectionLayer(record.layer)
    : undefined;
  if (!layer || record.layer !== layer) {
    return fail('Invalid execution diagnostic layer');
  }
  if (typeof record.retryable !== 'boolean') {
    return fail('Invalid execution diagnostic retryable');
  }
  const dialect = validateDiagnosticToken(record.dialect, 'dialect', MAX_DIAGNOSTIC_DIALECT_BYTES, fail);
  const field = validateDiagnosticToken(record.field, 'field', MAX_DIAGNOSTIC_FIELD_BYTES, fail);
  const upstreamCode = validateDiagnosticToken(
    record.upstreamCode,
    'upstreamCode',
    MAX_DIAGNOSTIC_UPSTREAM_CODE_BYTES,
    fail,
  );
  if (
    typeof record.upstreamMessage !== 'string'
    || /[\u0000-\u001f\u007f]/u.test(record.upstreamMessage)
    || diagnosticUtf8ByteLength(record.upstreamMessage) > MAX_DIAGNOSTIC_UPSTREAM_MESSAGE_BYTES
  ) {
    return fail('Invalid execution diagnostic upstreamMessage');
  }
  let upstreamStatus: number | undefined;
  if (record.upstreamStatus !== undefined) {
    if (
      typeof record.upstreamStatus !== 'number'
      || !Number.isSafeInteger(record.upstreamStatus)
      || record.upstreamStatus < 100
      || record.upstreamStatus > 599
    ) {
      return fail('Invalid execution diagnostic upstreamStatus');
    }
    upstreamStatus = record.upstreamStatus;
  }
  return Object.freeze({
    layer,
    dialect,
    field,
    ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
    upstreamCode,
    upstreamMessage: record.upstreamMessage,
    retryable: record.retryable,
  });
}

function tryValidateNimiExecutionDiagnostic(value: unknown): NimiExecutionDiagnostic | undefined {
  try {
    return validateNimiExecutionDiagnostic(value);
  } catch {
    return undefined;
  }
}

export function readNimiExecutionDiagnostic(value: unknown): NimiExecutionDiagnostic | undefined {
  const record = asRecord(value);
  if (record.diagnostic !== undefined) {
    return tryValidateNimiExecutionDiagnostic(record.diagnostic);
  }
  if (Object.keys(record).length === 0) {
    return undefined;
  }
  return tryValidateNimiExecutionDiagnostic(record);
}

function cloneExecutionDiagnostic(diagnostic: NimiExecutionDiagnostic): NimiExecutionDiagnostic {
  return {
    layer: diagnostic.layer,
    dialect: normalizeText(diagnostic.dialect),
    field: normalizeText(diagnostic.field),
    ...(diagnostic.upstreamStatus !== undefined && Number.isInteger(diagnostic.upstreamStatus) && diagnostic.upstreamStatus > 0
      ? { upstreamStatus: diagnostic.upstreamStatus }
      : {}),
    upstreamCode: normalizeText(diagnostic.upstreamCode),
    upstreamMessage: normalizeText(diagnostic.upstreamMessage),
    retryable: Boolean(diagnostic.retryable),
  };
}

function parseJsonObject(input: unknown): Record<string, unknown> {
  const text = normalizeText(input);
  if (!text) {
    return {};
  }
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return {};
  }
}

function parseEmbeddedJsonObject(input: unknown): Record<string, unknown> {
  const text = normalizeText(input);
  if (!text) {
    return {};
  }
  const direct = parseJsonObject(text);
  if (Object.keys(direct).length > 0) {
    return direct;
  }
  const firstBraceIndex = text.indexOf('{');
  const lastBraceIndex = text.lastIndexOf('}');
  if (firstBraceIndex >= 0 && lastBraceIndex > firstBraceIndex) {
    return parseJsonObject(text.slice(firstBraceIndex, lastBraceIndex + 1));
  }
  return {};
}

function parseReasonCodePrefix(input: unknown): string {
  return normalizeText(input).match(/^([A-Z0-9_]+):/)?.[1] ?? '';
}

function collectErrorCandidates(error: unknown): Record<string, unknown>[] {
  const candidates: Record<string, unknown>[] = [];
  const direct = asRecord(error);
  if (Object.keys(direct).length > 0) {
    candidates.push(direct);
    const details = asRecord(direct.details);
    if (Object.keys(details).length > 0) {
      candidates.push(details);
    }
    const parsedDetails = parseEmbeddedJsonObject(direct.details);
    if (Object.keys(parsedDetails).length > 0) {
      candidates.push(parsedDetails);
    }
    const nestedError = asRecord(direct.error);
    if (Object.keys(nestedError).length > 0) {
      candidates.push(nestedError);
    }
  }
  const parsedString = parseEmbeddedJsonObject(error);
  if (Object.keys(parsedString).length > 0) {
    candidates.push(parsedString);
  }
  if (error instanceof Error) {
    const cause = asRecord(error.cause);
    if (Object.keys(cause).length > 0) {
      candidates.push(cause);
    }
    const parsedMessage = parseEmbeddedJsonObject(error.message);
    if (Object.keys(parsedMessage).length > 0) {
      candidates.push(parsedMessage);
    }
  }
  return candidates;
}

function extractErrorFields(error: unknown): ExtractedNimiErrorFields {
  const result: ExtractedNimiErrorFields = {};
  const direct = asRecord(error);
  if (error instanceof Error) {
    result.message = normalizeText(error.message) || undefined;
  } else if (Object.keys(direct).length > 0) {
    result.message = readString(direct, ['message']) || undefined;
  } else {
    result.message = normalizeText(error) || undefined;
  }

  for (const candidate of collectErrorCandidates(error)) {
    result.code ||= readString(candidate, ['code']);
    result.reasonCode ||= readString(candidate, ['reasonCode', 'reason_code', 'reason']);
    result.actionHint ||= readString(candidate, ['actionHint', 'action_hint']);
    result.traceId ||= readString(candidate, ['traceId', 'trace_id']);
    result.retryable ??= readBoolean(candidate, ['retryable']);
    result.interruption ??= readExecutionInterruption(candidate.interruption);
    result.diagnostic ??= candidate.diagnostic !== undefined
      ? tryValidateNimiExecutionDiagnostic(candidate.diagnostic)
      : undefined;
    result.message ||= readString(candidate, ['message']);
    const details = asRecord(candidate.details);
    if (!result.details && Object.keys(details).length > 0) {
      result.details = details as JsonObject;
    }
  }

  result.reasonCode ||= parseReasonCodePrefix(result.message);
  return result;
}

// @nimi-authority: definition.nimi.sdks.client-core.error-projection-plane
// @nimi-authority: rule.nimi.sdks.client-core.r021
export function createNimiError(input: CreateNimiErrorInput): NimiError {
  const reasonCode = normalizeText(input.reasonCode) || 'RUNTIME_CALL_FAILED';
  const error = new Error(
    normalizeText(input.message) || reasonCode,
    input.cause !== undefined ? { cause: input.cause } : undefined,
  ) as NimiError;
  error.name = 'NimiError';
  error.code = normalizeText(input.code) || reasonCode;
  error.reasonCode = reasonCode;
  error.actionHint = normalizeText(input.actionHint) || 'check_runtime_logs';
  error.traceId = normalizeText(input.traceId);
  error.retryable = input.interruption?.resubmitDisposition === 'outcome-uncertain' ? false : Boolean(input.retryable);
  error.source = input.source || 'runtime';
  if (input.details && Object.keys(input.details).length > 0) {
    error.details = { ...input.details };
  }
  if (input.interruption) {
    error.interruption = { ...input.interruption };
  }
  if (input.diagnostic) {
    error.diagnostic = cloneExecutionDiagnostic(input.diagnostic);
  }
  return error;
}

export function isNimiError(error: unknown): error is NimiError {
  const record = asRecord(error);
  return typeof record.code === 'string'
    && typeof record.reasonCode === 'string'
    && typeof record.actionHint === 'string'
    && typeof record.traceId === 'string'
    && typeof record.retryable === 'boolean'
    && typeof record.source === 'string';
}

export function extractNimiErrorFields(error: unknown): NimiErrorFields {
  const fields = extractErrorFields(error);
  return {
    code: fields.code,
    reasonCode: fields.reasonCode,
    actionHint: fields.actionHint,
    traceId: fields.traceId,
    retryable: fields.retryable,
    message: fields.message,
    ...(fields.interruption ? { interruption: { ...fields.interruption } } : {}),
    ...(fields.diagnostic ? { diagnostic: cloneExecutionDiagnostic(fields.diagnostic) } : {}),
  };
}

export function asNimiError(error: unknown, defaults: Partial<CreateNimiErrorInput> = {}): NimiError {
  if (isNimiError(error)) {
    return error;
  }
  const fields = extractErrorFields(error);
  return createNimiError({
    message: fields.message || defaults.message || 'Runtime call failed',
    code: fields.code || defaults.code || fields.reasonCode || defaults.reasonCode,
    reasonCode: fields.reasonCode || defaults.reasonCode || 'RUNTIME_CALL_FAILED',
    actionHint: fields.actionHint || defaults.actionHint || 'retry_or_check_runtime_status',
    traceId: fields.traceId || defaults.traceId,
    retryable: fields.retryable ?? defaults.retryable,
    source: defaults.source || 'runtime',
    details: fields.details || defaults.details,
    interruption: fields.interruption || defaults.interruption,
    diagnostic: fields.diagnostic || defaults.diagnostic,
    ...(defaults.cause !== undefined ? { cause: defaults.cause } : (error !== undefined ? { cause: error } : {})),
  });
}

function createOfflineTraceId(): string {
  const cryptoLike = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (typeof cryptoLike?.randomUUID === 'function') {
    return `offline_${cryptoLike.randomUUID()}`;
  }
  const random = Math.random().toString(36).slice(2, 12);
  const timestamp = Date.now().toString(36);
  return `offline_${timestamp}_${random}`;
}

export function createOfflineNimiError(input: CreateOfflineNimiErrorInput): NimiError {
  return createNimiError({
    message: input.message,
    code: input.reasonCode,
    reasonCode: input.reasonCode,
    actionHint: input.actionHint,
    traceId: input.traceId || createOfflineTraceId(),
    retryable: input.retryable !== false,
    source: input.source,
    details: input.details,
    interruption: input.interruption,
    diagnostic: input.diagnostic,
  });
}

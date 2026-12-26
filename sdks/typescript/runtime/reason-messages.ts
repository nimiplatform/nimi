import { ReasonCode as RuntimeGeneratedReasonCode } from '../core-generated/runtime-typed-client';
import { asNimiError, type CreateNimiErrorInput } from '../types';
import {
  ensureOutcomeUncertainMessage,
  isOutcomeUncertainError,
} from './immediate-execution-outcome';

export interface NimiRuntimeReasonCodeMessageProjection {
  readonly reasonCode: string;
  readonly defaultMessage: string;
}

export const NIMI_RUNTIME_REASON_CODES = Object.freeze({
  AI_PROVIDER_TIMEOUT: 'AI_PROVIDER_TIMEOUT',
  AI_PROVIDER_UNAVAILABLE: 'AI_PROVIDER_UNAVAILABLE',
  AI_PROVIDER_RATE_LIMITED: 'AI_PROVIDER_RATE_LIMITED',
  AI_PROVIDER_INTERNAL: 'AI_PROVIDER_INTERNAL',
  AI_PROVIDER_AUTH_FAILED: 'AI_PROVIDER_AUTH_FAILED',
  AI_PROVIDER_ENDPOINT_FORBIDDEN: 'AI_PROVIDER_ENDPOINT_FORBIDDEN',
  AI_INPUT_INVALID: 'AI_INPUT_INVALID',
  AI_STREAM_BROKEN: 'AI_STREAM_BROKEN',
  AI_CONNECTOR_CREDENTIAL_MISSING: 'AI_CONNECTOR_CREDENTIAL_MISSING',
  AI_CONNECTOR_DISABLED: 'AI_CONNECTOR_DISABLED',
  AI_CONNECTOR_NOT_FOUND: 'AI_CONNECTOR_NOT_FOUND',
  AI_REMOTE_MODEL_CATALOG_STALE: 'AI_REMOTE_MODEL_CATALOG_STALE',
  CAPABILITY_CATALOG_MISMATCH: 'CAPABILITY_CATALOG_MISMATCH',
  AI_CONFIG_INVALID: 'AI_CONFIG_INVALID',
  AI_CONFIG_NOT_FOUND: 'AI_CONFIG_NOT_FOUND',
  AI_MODEL_NOT_FOUND: 'AI_MODEL_NOT_FOUND',
  AI_MODEL_NOT_READY: 'AI_MODEL_NOT_READY',
  AI_LOCAL_MODEL_UNAVAILABLE: 'AI_LOCAL_MODEL_UNAVAILABLE',
  AI_LOCAL_SPEECH_PREFLIGHT_BLOCKED: 'AI_LOCAL_SPEECH_PREFLIGHT_BLOCKED',
  AI_LOCAL_SPEECH_DOWNLOAD_CONFIRMATION_REQUIRED: 'AI_LOCAL_SPEECH_DOWNLOAD_CONFIRMATION_REQUIRED',
  AI_LOCAL_SPEECH_ENV_INIT_FAILED: 'AI_LOCAL_SPEECH_ENV_INIT_FAILED',
  AI_LOCAL_SPEECH_HOST_INIT_FAILED: 'AI_LOCAL_SPEECH_HOST_INIT_FAILED',
  AI_LOCAL_SPEECH_CAPABILITY_DOWNLOAD_FAILED: 'AI_LOCAL_SPEECH_CAPABILITY_DOWNLOAD_FAILED',
  AI_LOCAL_SPEECH_BUNDLE_DEGRADED: 'AI_LOCAL_SPEECH_BUNDLE_DEGRADED',
  AI_MODALITY_NOT_SUPPORTED: 'AI_MODALITY_NOT_SUPPORTED',
  AI_MEDIA_IDEMPOTENCY_CONFLICT: 'AI_MEDIA_IDEMPOTENCY_CONFLICT',
  AI_MEDIA_OPTION_UNSUPPORTED: 'AI_MEDIA_OPTION_UNSUPPORTED',
  AI_MEDIA_STORAGE_NOT_CONFIGURED: 'AI_MEDIA_STORAGE_NOT_CONFIGURED',
  AI_MEDIA_STORAGE_AUTH_FAILED: 'AI_MEDIA_STORAGE_AUTH_FAILED',
  AI_MEDIA_STORAGE_UNAVAILABLE: 'AI_MEDIA_STORAGE_UNAVAILABLE',
  AI_MEDIA_STORAGE_OPTION_UNSUPPORTED: 'AI_MEDIA_STORAGE_OPTION_UNSUPPORTED',
  AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED: 'AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED',
  AI_LOCAL_EXECUTION_CANCELED: 'AI_LOCAL_EXECUTION_CANCELED',
  AI_LOCAL_EXECUTION_OUT_OF_MEMORY: 'AI_LOCAL_EXECUTION_OUT_OF_MEMORY',
  RUNTIME_UNAVAILABLE: 'RUNTIME_UNAVAILABLE',
  RUNTIME_CALL_FAILED: 'RUNTIME_CALL_FAILED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  AUTH_TOKEN_INVALID: 'AUTH_TOKEN_INVALID',
  AUTH_TOKEN_EXPIRED: 'AUTH_TOKEN_EXPIRED',
} as const);

export type NimiRuntimeReasonCode =
  (typeof NIMI_RUNTIME_REASON_CODES)[keyof typeof NIMI_RUNTIME_REASON_CODES];

const RUNTIME_REASON_CODE_MESSAGE_ENTRIES = [
  [NIMI_RUNTIME_REASON_CODES.AI_PROVIDER_TIMEOUT, 'AI provider request timed out.'],
  [NIMI_RUNTIME_REASON_CODES.AI_PROVIDER_UNAVAILABLE, 'AI provider is unavailable.'],
  [NIMI_RUNTIME_REASON_CODES.AI_PROVIDER_RATE_LIMITED, 'AI provider rate limit was reached.'],
  [NIMI_RUNTIME_REASON_CODES.AI_PROVIDER_INTERNAL, 'AI provider returned an internal error.'],
  [NIMI_RUNTIME_REASON_CODES.AI_PROVIDER_AUTH_FAILED, 'The provider rejected this connection. Update its credentials or sign in again in Cloud Services.'],
  [NIMI_RUNTIME_REASON_CODES.AI_PROVIDER_ENDPOINT_FORBIDDEN, 'The provider endpoint cannot be accessed. Check the connection endpoint and access permissions.'],
  [NIMI_RUNTIME_REASON_CODES.AI_INPUT_INVALID, 'The model service rejected this request. Check the selected model and request settings, then try again.'],
  [NIMI_RUNTIME_REASON_CODES.AI_STREAM_BROKEN, 'AI streaming response was interrupted.'],
  [NIMI_RUNTIME_REASON_CODES.AI_CONNECTOR_CREDENTIAL_MISSING, 'Runtime cloud credentials are missing.'],
  [NIMI_RUNTIME_REASON_CODES.AI_CONNECTOR_DISABLED, 'Runtime cloud configuration is disabled.'],
  [NIMI_RUNTIME_REASON_CODES.AI_CONNECTOR_NOT_FOUND, 'Runtime cloud configuration was not found.'],
  [NIMI_RUNTIME_REASON_CODES.AI_REMOTE_MODEL_CATALOG_STALE, 'The saved cloud model selection is outdated. Choose a current model and try again.'],
  [NIMI_RUNTIME_REASON_CODES.CAPABILITY_CATALOG_MISMATCH, 'This model lacks verified capability details. Choose a supported model and try again.'],
  [NIMI_RUNTIME_REASON_CODES.AI_CONFIG_INVALID, 'The saved AI configuration cannot run. Choose another model and try again.'],
  [NIMI_RUNTIME_REASON_CODES.AI_CONFIG_NOT_FOUND, 'No AI model is configured yet. Choose a model in AI Capabilities and try again.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MODEL_NOT_FOUND, 'Runtime found no admitted implementation for this capability.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MODEL_NOT_READY, 'Runtime could not prepare an admitted implementation.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_MODEL_UNAVAILABLE, 'Runtime local execution is unavailable.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_SPEECH_PREFLIGHT_BLOCKED, 'Runtime could not start the local speech capability on this host.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_SPEECH_DOWNLOAD_CONFIRMATION_REQUIRED, 'Local Speech requires explicit download confirmation before continuing.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_SPEECH_ENV_INIT_FAILED, 'Runtime local speech environment initialization failed. Inspect Runtime diagnostics.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_SPEECH_HOST_INIT_FAILED, 'Runtime could not start the local speech capability.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_SPEECH_CAPABILITY_DOWNLOAD_FAILED, 'A required Runtime local speech asset is missing.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_SPEECH_BUNDLE_DEGRADED, 'The Runtime local speech bundle is unavailable.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MODALITY_NOT_SUPPORTED, 'AI modality is not supported.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MEDIA_IDEMPOTENCY_CONFLICT, 'Media task idempotency conflict occurred.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MEDIA_OPTION_UNSUPPORTED, 'Media option is not supported.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MEDIA_STORAGE_NOT_CONFIGURED, 'The reference-media relay is not configured.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MEDIA_STORAGE_AUTH_FAILED, 'Your Nimi session could not authorize the reference upload.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MEDIA_STORAGE_UNAVAILABLE, 'Reference media storage is unavailable.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MEDIA_STORAGE_OPTION_UNSUPPORTED, 'This reference file exceeds the size limit or uses an unsupported format.'],
  [NIMI_RUNTIME_REASON_CODES.AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED, 'Reference media cleanup could not be confirmed.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_EXECUTION_CANCELED, 'Local AI execution was canceled.'],
  [NIMI_RUNTIME_REASON_CODES.AI_LOCAL_EXECUTION_OUT_OF_MEMORY, 'Local AI execution ran out of memory.'],
  [NIMI_RUNTIME_REASON_CODES.RUNTIME_UNAVAILABLE, 'Runtime is unavailable.'],
  [NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED, 'Runtime call failed.'],
  [NIMI_RUNTIME_REASON_CODES.SESSION_EXPIRED, 'Session has expired.'],
  [NIMI_RUNTIME_REASON_CODES.AUTH_TOKEN_INVALID, 'Authentication token is invalid.'],
  [NIMI_RUNTIME_REASON_CODES.AUTH_TOKEN_EXPIRED, 'Authentication token has expired.'],
] as const satisfies readonly (readonly [string, string])[];

export const NIMI_RUNTIME_REASON_CODE_MESSAGES: readonly NimiRuntimeReasonCodeMessageProjection[] = Object.freeze(
  RUNTIME_REASON_CODE_MESSAGE_ENTRIES.map(([reasonCode, defaultMessage]) => Object.freeze({
    reasonCode,
    defaultMessage,
  })),
);

export const NIMI_RUNTIME_REASON_CODE_MESSAGE_MAP: Readonly<Record<string, NimiRuntimeReasonCodeMessageProjection>> = Object.freeze(
  Object.fromEntries(NIMI_RUNTIME_REASON_CODE_MESSAGES.map((entry) => [entry.reasonCode, entry])),
);

export function normalizeNimiRuntimeReasonCode(reasonCode: unknown): string {
  if (typeof reasonCode === 'number') {
    const enumName = RuntimeGeneratedReasonCode[reasonCode] || '';
    return enumName === 'REASON_CODE_UNSPECIFIED' ? '' : enumName;
  }
  const normalized = String(reasonCode || '').trim();
  if (/^\d+$/u.test(normalized)) {
    return normalizeNimiRuntimeReasonCode(Number(normalized));
  }
  return normalized;
}

export function getNimiRuntimeReasonCodeMessage(reasonCode: unknown): NimiRuntimeReasonCodeMessageProjection | null {
  const normalized = normalizeNimiRuntimeReasonCode(reasonCode);
  if (!normalized) {
    return null;
  }
  return NIMI_RUNTIME_REASON_CODE_MESSAGE_MAP[normalized] || null;
}

export function getNimiRuntimeReasonCodeDefaultMessage(reasonCode: unknown): string | null {
  return getNimiRuntimeReasonCodeMessage(reasonCode)?.defaultMessage || null;
}

export type NimiRuntimeReasonCodeMessageResolver = (
  reasonCode: string,
  defaultMessage: string,
) => string | null | undefined;

export type NimiRuntimeUserFacingErrorProjection = {
  readonly code: string;
  readonly message: string;
};

export type NimiRuntimeUserFacingErrorOptions = {
  readonly fallbackMessage: string;
  readonly resolveReasonCodeMessage?: NimiRuntimeReasonCodeMessageResolver;
};

function normalizeRuntimeErrorText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asRuntimeReasonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readRuntimeReasonField(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' || typeof value === 'number') {
      return value;
    }
  }
  return undefined;
}

const RUNTIME_REASON_IN_MESSAGE = /\b(?:AI|RUNTIME|AUTH|SESSION|CAPABILITY|AGENT|APP|LOCAL|PROTOCOL)_[A-Z0-9_]+\b/u;

export function extractNimiRuntimeReasonCodeFromError(error: unknown): string | null {
  const record = asRuntimeReasonRecord(error);
  const direct = normalizeNimiRuntimeReasonCode(readRuntimeReasonField(record, [
    'reasonCode',
    'reason_code',
    'reason',
    'code',
  ]));
  if (direct && direct !== NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED) {
    return direct;
  }

  const message = normalizeRuntimeErrorText(typeof error === 'string' ? error : record.message);
  const explicit = message.match(RUNTIME_REASON_IN_MESSAGE);
  if (explicit) return explicit[0];
  if (direct) return direct;
  if (typeof error === 'string') return null;
  const numeric = message.match(/\b(\d{3})\b/u);
  if (numeric?.[1]) {
    const mapped = normalizeNimiRuntimeReasonCode(numeric[1]);
    if (mapped) {
      return mapped;
    }
  }
  return null;
}

function resolveRuntimeErrorReasonCodeMessage(
  reasonCode: string,
  resolveReasonCodeMessage?: NimiRuntimeReasonCodeMessageResolver,
): string | null {
  const entry = getNimiRuntimeReasonCodeMessage(reasonCode);
  if (!entry) {
    return null;
  }
  const resolved = resolveReasonCodeMessage?.(entry.reasonCode, entry.defaultMessage);
  return normalizeRuntimeErrorText(resolved) || entry.defaultMessage;
}

function isRawTransportOrEngineeringErrorMessage(rawMessage: string): boolean {
  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return true;
  }
  return RUNTIME_REASON_IN_MESSAGE.test(trimmed)
    || /\brpc error:\s*code\s*=/iu.test(trimmed)
    || /^\d+\s+[A-Z_]{3,}:\s*/u.test(trimmed)
    || /^[A-Z][A-Z0-9_]{3,}(?::\s*.*)?$/u.test(trimmed)
    || /\b(?:reasonCode|reason_code|traceId|trace_id|statusCode)\s*=/iu.test(trimmed)
    || /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EPIPE|EAI_AGAIN|ERR_NETWORK|GRPC|SQLITE_[A-Z_]+)\b/u.test(trimmed)
    || /\bdial tcp\b|\bfetch failed\b|\bFailed to fetch\b|\bcontext_capacity_exceeded\b/iu.test(trimmed)
    || /^(?:TypeError|ReferenceError|SyntaxError|RangeError|Error):/u.test(trimmed);
}

function shouldUseRuntimeErrorRawMessage(
  rawMessage: string,
  reasonCode: string,
  actionHint: string,
  fallbackMessage: string,
): boolean {
  if (!rawMessage) {
    return false;
  }
  if (isRawTransportOrEngineeringErrorMessage(rawMessage)) {
    return false;
  }
  const normalizedRaw = rawMessage.toLowerCase();
  if (normalizedRaw === reasonCode.toLowerCase()) {
    return false;
  }
  if (actionHint && normalizedRaw === actionHint.toLowerCase()) {
    return false;
  }
  return normalizedRaw !== 'runtime call failed'
    && normalizedRaw !== fallbackMessage.toLowerCase();
}

export function toNimiRuntimeUserFacingError(
  error: unknown,
  options: NimiRuntimeUserFacingErrorOptions,
): NimiRuntimeUserFacingErrorProjection {
  const normalized = asNimiError(error, {
    reasonCode: NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED,
    actionHint: 'retry_or_check_runtime_status',
    source: 'runtime',
  });
  const fallbackMessage = normalizeRuntimeErrorText(options.fallbackMessage) || 'Runtime call failed';
  const normalizedCode = normalizeNimiRuntimeReasonCode(normalized.reasonCode);
  const code = normalizedCode && normalizedCode !== NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED
    ? normalizedCode
    : (extractNimiRuntimeReasonCodeFromError(error) || NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED);
  const rawMessage = normalizeRuntimeErrorText(normalized.message);
  const actionHint = normalizeRuntimeErrorText(normalized.actionHint);
  const reasonCodeMessage = resolveRuntimeErrorReasonCodeMessage(
    code,
    options.resolveReasonCodeMessage,
  );

  const baseMessage = shouldUseRuntimeErrorRawMessage(rawMessage, code, actionHint, fallbackMessage)
    ? rawMessage
    : (reasonCodeMessage || fallbackMessage);
  return {
    code,
    message: isOutcomeUncertainError(normalized)
      ? ensureOutcomeUncertainMessage(baseMessage)
      : baseMessage,
  };
}

export function asNimiRuntimeCallError(
  error: unknown,
  defaults: Partial<CreateNimiErrorInput> = {},
) {
  return asNimiError(error, {
    reasonCode: NIMI_RUNTIME_REASON_CODES.RUNTIME_CALL_FAILED,
    actionHint: 'retry_or_check_runtime_status',
    source: 'runtime',
    ...defaults,
  });
}

export function formatNimiRuntimeErrorDetail(
  error: unknown,
  defaults: Partial<CreateNimiErrorInput> = {},
): string {
  const normalized = asNimiRuntimeCallError(error, defaults);
  const traceSuffix = normalized.traceId
    ? `, traceId=${normalized.traceId}`
    : '';
  return `${normalized.message} (reasonCode=${normalized.reasonCode}${traceSuffix})`;
}

export function formatNimiRuntimeErrorBanner(
  label: string,
  error: unknown,
  defaults: Partial<CreateNimiErrorInput> = {},
): string {
  return `${label}: ${formatNimiRuntimeErrorDetail(error, defaults)}`;
}

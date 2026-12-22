import { createNimiError, extractNimiErrorFields } from '@nimiplatform/sdk/types';

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

export function isRevocationReasonCode(reasonCode: unknown): reasonCode is string {
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODES.has(reasonCode);
}

export function apiErrorBody(error: unknown) {
  const { reasonCode } = extractNimiErrorFields(error);
  return {
    error: error instanceof Error ? error.message : '请求失败。',
    ...(isRevocationReasonCode(reasonCode) ? { reasonCode } : {}),
  };
}

export function apiResponseError(status: number, body: unknown): Error {
  const failure = body && typeof body === 'object' ? body : {};
  const message = 'error' in failure && typeof failure.error === 'string' && failure.error
    ? failure.error : `请求失败（${status}）。`;
  if ('reasonCode' in failure && isRevocationReasonCode(failure.reasonCode)) {
    return createNimiError({ message, reasonCode: failure.reasonCode, source: 'realm' });
  }
  return new Error(message);
}

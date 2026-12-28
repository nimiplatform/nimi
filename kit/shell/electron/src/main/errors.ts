import { ReasonCode, RuntimeReasonCode, readNimiExecutionDiagnostic } from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_ERROR_CODES } from '@nimiplatform/kit/shell/capabilities';
import { NimiElectronShellHostError } from './types.js';

const STANDARD_SHELL_ERROR_CODE_SET: ReadonlySet<string> = new Set(NIMI_STANDARD_SHELL_ERROR_CODES);

export function isRuntimeFailureReason(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const code = RuntimeReasonCode[value as keyof typeof RuntimeReasonCode];
  return typeof code === 'number' && code !== RuntimeReasonCode.REASON_CODE_UNSPECIFIED && code !== RuntimeReasonCode.ACTION_EXECUTED;
}

// Both first-party calls and formal Apps receive Runtime's wire reasons.
// Preserve those reasons separately from the coarse shell error category.
export function protectedRuntimeCode(reason: string): NimiElectronShellHostError['code'] {
  switch (reason) {
    case 'protected-carrier-required':
    case 'runtime-service-unavailable':
    case 'runtime-service-repair-required':
    case 'runtime-service-untrusted':
    case 'runtime-unauthenticated':
    case 'resource-exhausted':
      return reason;
    case 'runtime-stored-data-unsupported':
      return 'runtime-service-unavailable';
    case 'PRINCIPAL_UNAUTHORIZED':
    case 'PROTECTED_ORIGIN_ROLE_MISMATCH':
    case 'LOCAL_APP_ACCESS_DENIED':
    case 'LOCAL_APP_SESSION_REVOKED':
    case 'APP_AUTHORIZATION_DENIED':
    case 'APP_SCOPE_FORBIDDEN':
    case 'APP_SCOPE_REVOKED':
    case 'ARTIFACT_FORBIDDEN':
    case 'principal-unauthorized':
    case 'session-revoked':
    case 'local-development-session-revoked':
    case 'local-development-operation-forbidden':
    case 'local-app-developer-mode-disabled':
    case 'local-app-presence-required':
    case 'local-app-presence-expired':
    case 'local-app-access-denied':
    case 'runtime-access-denied':
    case 'ai-voice-asset-scope-forbidden':
    case 'revoked':
    case 'presence-expired':
      return 'runtime-permission-denied';
    case 'AUTH_TOKEN_INVALID':
    case 'AUTH_TOKEN_EXPIRED':
    case 'PROTECTED_LOCAL_RUNTIME_PRINCIPAL_REQUIRED':
      return 'runtime-unauthenticated';
    case 'LOCAL_APP_OPERATION_UNAVAILABLE':
    case 'LOCAL_APP_OPERATION_UNSUPPORTED':
    case 'local-app-operation-unavailable':
    case 'local-app-operation-unsupported':
      return 'capability-unavailable';
    case 'runtime-request-canceled':
    case 'RUNTIME_GRPC_DEADLINE_EXCEEDED':
    case 'AI_PROVIDER_TIMEOUT':
    case 'AGENT_AI_CONFIG_TARGET_UNAVAILABLE':
    case 'LOCAL_APP_OWNER_UNAVAILABLE':
    case 'APP_STORAGE_UNAVAILABLE':
    case 'APP_STORAGE_ARTIFACT_UNAVAILABLE':
    case 'APP_STORAGE_INTEGRITY_FAILURE':
    case 'APP_ACTIVITY_UNAVAILABLE':
    case 'ARTIFACT_READ_FAILED':
      return 'upstream-failed';
    case 'REALM_CONFLICT':
    case 'APP_STORAGE_CONTENT_CONFLICT':
    case 'APP_STORAGE_ENTRY_ALREADY_EXISTS':
    case 'AGENT_AI_CONFIG_REVISION_CONFLICT':
    case 'AI_CONFIG_REVISION_CONFLICT':
      return 'content-conflict';
    case 'AGENT_AI_CONFIG_INVALID':
    case 'AGENT_AI_CONFIG_TARGET_INVALID':
    case 'AGENT_AI_CONFIG_CAPABILITY_MISMATCH':
    case 'AGENT_AI_CONFIG_MODEL_TARGET_MISMATCH':
    case 'ARTIFACT_UPLOAD_CONTENT_MISMATCH':
    case 'ARTIFACT_UPLOAD_MIME_UNSUPPORTED':
    case 'ARTIFACT_MIME_MISMATCH':
    case 'ARTIFACT_CONTENT_INVALID':
    case 'ARTIFACT_INVALID_INPUT':
    case 'APP_STORAGE_RANGE_INVALID':
    case 'APP_STORAGE_CURSOR_INVALID':
    case 'PROTOCOL_ENVELOPE_INVALID':
      return 'invalid-payload';
    case 'APP_STORAGE_PATH_INVALID':
      return 'invalid-path';
    case 'APP_STORAGE_ENTRY_NOT_FOUND':
    case 'ARTIFACT_NOT_FOUND':
    case 'AGENT_AI_CONFIG_TARGET_REQUIRED':
      return 'not-found';
    case 'RESOURCE_EXHAUSTED':
    case 'ARTIFACT_TOO_LARGE':
    case 'ARTIFACT_UPLOAD_TOO_LARGE':
    case 'APP_STORAGE_OBJECT_TOO_LARGE':
    case 'APP_STORAGE_QUOTA_EXCEEDED':
      return 'resource-exhausted';
    case 'REALM_CONTRACT_INVALID':
      return 'contract-invalid';
    case 'REALM_UNAVAILABLE':
      return 'realm-unavailable';
    default:
      return 'runtime-service-error-unclassified';
  }
}

const RUNTIME_ENDPOINT_UNAVAILABLE_REASON_CODES: ReadonlySet<string> = new Set([
  'RUNTIME_GRPC_UNAVAILABLE',
  'RUNTIME_GRPC_DEADLINE_EXCEEDED',
  'electron-runtime-endpoint-unavailable',
]);
const RUNTIME_TRUSTED_METADATA_INVALID_REASON_CODES: ReadonlySet<string> = new Set([
  ReasonCode.APP_NOT_REGISTERED,
  ReasonCode.PRINCIPAL_UNAUTHORIZED,
  ReasonCode.SESSION_EXPIRED,
]);

function normalizeErrorText(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizeErrorToken(value: unknown, field: string): string {
  const normalized = normalizeErrorText(value);
  if (!normalized) {
    throw new NimiElectronShellHostError({
      code: 'invalid-payload',
      message: field + ' is required',
      reasonCode: 'electron-shell-required-field-missing',
      actionHint: 'provide_required_electron_shell_host_option',
      details: { field },
    });
  }
  return normalized;
}

function normalizeRendererUrlForComparison(value: unknown): string {
  const text = normalizeErrorText(value);
  if (!text) {
    return '';
  }
  try {
    const url = new URL(text);
    url.hash = '';
    if (
      url.protocol === 'nimi-app:'
      || ((url.protocol === 'http:' || url.protocol === 'https:') && url.pathname === '/')
    ) {
      url.search = '';
    }
    return url.toString();
  } catch {
    return '';
  }
}

export function createElectronCapabilityUnavailableError(command: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'capability-unavailable',
    message: `Electron standard shell capability is unavailable for command: ${normalizeErrorToken(command, 'command')}`,
    reasonCode: 'electron-standard-capability-unavailable',
    actionHint: 'provide_electron_standard_shell_capability_handler',
    details: { command },
  });
}
export function createElectronCapabilityNotInHostSetError(
  command: string,
  capabilitySetRef: string,
): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'capability-unavailable',
    message: `Electron standard shell capability set ${normalizeErrorToken(capabilitySetRef, 'capabilitySetRef')} does not admit command: ${normalizeErrorToken(command, 'command')}`,
    reasonCode: 'electron-standard-capability-not-in-host-set',
    actionHint: 'use_command_admitted_by_electron_standard_shell_capability_set',
    details: { command, capabilitySetRef },
  });
}
export function createElectronCapabilityPolicyRequiredError(
  command: string,
  appId: string,
): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'capability-unavailable',
    message: `Electron standard shell command requires an explicit capability policy: ${normalizeErrorToken(command, 'command')}`,
    reasonCode: 'electron-standard-shell-capability-policy-required',
    actionHint: 'declare_standard_shell_capability_policy',
    details: { command, appId },
  });
}
export function createElectronCapabilitySetUnknownError(capabilitySetRef: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'capability-unavailable',
    message: `Electron standard shell capability set is unknown: ${normalizeErrorToken(capabilitySetRef, 'capabilitySetRef')}`,
    reasonCode: 'electron-standard-capability-set-unknown',
    actionHint: 'use_admitted_standard_shell_capability_set',
    details: { capabilitySetRef },
  });
}
export function createElectronRuntimeEndpointUnavailableError(
  command: string,
  runtimeEndpoint: string,
  error: unknown,
): NimiElectronShellHostError {
  const runtimeError = classifyRuntimeEndpointError(command, runtimeEndpoint, error);
  if (runtimeError) {
    return runtimeError;
  }
  return new NimiElectronShellHostError({
    code: 'external-daemon-required',
    message: `Electron Runtime endpoint is unavailable for ${normalizeErrorToken(command, 'command')}: ${errorMessage(error)}`,
    reasonCode: 'electron-runtime-endpoint-unavailable',
    actionHint: 'start_external_runtime_daemon',
    details: {
      command,
      runtimeEndpoint,
      cause: errorMessage(error),
    },
  });
}

function classifyRuntimeEndpointError(
  command: string,
  runtimeEndpoint: string,
  error: unknown,
): NimiElectronShellHostError | null {
  const grpcCode = runtimeGrpcCode(error);
  const message = errorMessage(error);
  const embedded = parseRuntimeErrorPayload(message);
  const record = asOptionalRecord(error) ?? {};
  const reasonCode = normalizeErrorText(
    embedded.reasonCode
    ?? embedded.reason_code
    ?? record.reasonCode
    ?? record.reason_code,
  );
  const actionHint = normalizeErrorText(
    embedded.actionHint
    ?? embedded.action_hint
    ?? record.actionHint
    ?? record.action_hint,
  );
  const normalized = `${grpcCode} ${reasonCode} ${message}`.toLowerCase();

  const canceled = grpcCode === 1 || reasonCode === 'RUNTIME_GRPC_CANCELLED';
  if (canceled || grpcCode === 4 || reasonCode === 'RUNTIME_GRPC_DEADLINE_EXCEEDED') {
    return new NimiElectronShellHostError({
      code: 'upstream-failed',
      message: canceled ? 'Runtime request canceled' : 'Runtime request timed out',
      reasonCode: canceled ? 'runtime-request-canceled' : 'RUNTIME_GRPC_DEADLINE_EXCEEDED',
      actionHint: 'check_request_outcome',
      source: 'runtime',
      details: { command, grpcCode: canceled ? 1 : 4, retryable: false },
    });
  }

  if (
    grpcCode === 7
    || normalized.includes('permission_denied')
    || normalized.includes('permission denied')
    || normalized.includes('app_scope_forbidden')
  ) {
    return new NimiElectronShellHostError({
      code: 'runtime-permission-denied',
      message: `Electron Runtime permission was denied for ${normalizeErrorToken(command, 'command')}: ${message}`,
      reasonCode: reasonCode || 'RUNTIME_GRPC_PERMISSION_DENIED',
      actionHint: actionHint || 'authorize_missing_runtime_permission',
      source: 'runtime',
      details: {
        command,
        runtimeEndpoint,
        cause: message,
        grpcCode: Number.isFinite(grpcCode) ? grpcCode : 7,
      },
    });
  }

  if (
    grpcCode === 16
    || normalized.includes('unauthenticated')
    || normalized.includes('principal_unauthenticated')
  ) {
    return new NimiElectronShellHostError({
      code: 'runtime-unauthenticated',
      message: `Electron Runtime authentication is required for ${normalizeErrorToken(command, 'command')}: ${message}`,
      reasonCode: reasonCode || 'RUNTIME_GRPC_UNAUTHENTICATED',
      actionHint: actionHint || 'authenticate_runtime_account',
      source: 'runtime',
      details: {
        command,
        runtimeEndpoint,
        cause: message,
        grpcCode: Number.isFinite(grpcCode) ? grpcCode : 16,
      },
    });
  }

  return null;
}

export function isRuntimeEndpointUnavailableLike(error: unknown): boolean {
  const grpcCode = runtimeGrpcCode(error);
  const message = errorMessage(error);
  const embedded = parseRuntimeErrorPayload(message);
  const record = asOptionalRecord(error) ?? {};
  const details = asOptionalRecord(record.details);
  const reasonCode = normalizeErrorText(
    embedded.reasonCode
    ?? embedded.reason_code
    ?? record.reasonCode
    ?? record.reason_code
    ?? record.code,
  );
  const detailsGrpcCode = Number(details?.grpcCode ?? details?.grpc_code);
  return grpcCode === 14
    || grpcCode === 4
    || detailsGrpcCode === 14
    || detailsGrpcCode === 4
    || RUNTIME_ENDPOINT_UNAVAILABLE_REASON_CODES.has(reasonCode)
    || message.startsWith('14 UNAVAILABLE:')
    || message.startsWith('4 DEADLINE_EXCEEDED:');
}

export function runtimeTrustedMetadataInvalidationReason(error: unknown): string | null {
  const message = errorMessage(error);
  const embedded = parseRuntimeErrorPayload(message);
  const record = asOptionalRecord(error) ?? {};
  const details = asOptionalRecord(record.details);
  const reasonCode = normalizeErrorText(
    embedded.reasonCode
    ?? embedded.reason_code
    ?? record.reasonCode
    ?? record.reason_code
    ?? details?.reasonCode
    ?? details?.reason_code,
  );
  if (RUNTIME_TRUSTED_METADATA_INVALID_REASON_CODES.has(reasonCode)) {
    return reasonCode;
  }
  for (const candidate of RUNTIME_TRUSTED_METADATA_INVALID_REASON_CODES) {
    if (message.includes(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runtimeGrpcCode(error: unknown): number {
  const record = asOptionalRecord(error);
  const rawCode = record?.code ?? record?.grpcCode ?? record?.grpc_code;
  const direct = typeof rawCode === 'number' ? rawCode : Number(rawCode);
  if (Number.isFinite(direct)) {
    return direct;
  }
  const match = errorMessage(error).match(/^\s*(\d+)\s+(?:[A-Z_]+):/u);
  return match ? Number(match[1]) : NaN;
}

function parseRuntimeErrorPayload(message: string): Record<string, unknown> {
  const start = message.indexOf('{');
  const end = message.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return {};
  }
  try {
    return asOptionalRecord(JSON.parse(message.slice(start, end + 1))) ?? {};
  } catch {
    return {};
  }
}
export function normalizeElectronShellAppId(appId: unknown): string {
  const normalized = normalizeErrorText(appId);
  if (!normalized) {
    throw new NimiElectronShellHostError({
      code: 'host-internal-error',
      message: 'Electron shell host requires an explicit appId',
      reasonCode: 'electron-app-id-required',
      actionHint: 'provide_app_id_when_registering_electron_host',
    });
  }
  return normalized;
}
export function isAllowedElectronRendererOrigin(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  const normalizedOrigin = normalizeErrorText(origin);
  if (!normalizedOrigin) {
    return false;
  }
  return allowedOrigins.some((allowed) => {
    const normalizedAllowed = normalizeErrorText(allowed);
    return normalizedAllowed === normalizedOrigin;
  });
}
export function isAllowedElectronRendererUrl(
  url: string | undefined,
  allowedUrls: readonly string[] | undefined,
): boolean {
  if (!allowedUrls || allowedUrls.length === 0) {
    return true;
  }
  const normalizedUrl = normalizeRendererUrlForComparison(url);
  if (!normalizedUrl) {
    return false;
  }
  const candidate = new URL(normalizedUrl);
  return allowedUrls.some((allowedUrl) => {
    const normalizedAllowed = normalizeRendererUrlForComparison(allowedUrl);
    if (!normalizedAllowed) {
      return false;
    }
    const allowed = new URL(normalizedAllowed);
    if (allowed.protocol === 'http:' || allowed.protocol === 'https:') {
      return candidate.protocol === allowed.protocol && candidate.origin === allowed.origin;
    }
    return normalizedAllowed === normalizedUrl;
  });
}
export function assertAllowedElectronRendererOrigin(input: {
  readonly origin: string | undefined;
  readonly allowedOrigins: readonly string[];
}): string {
  const origin = normalizeErrorText(input.origin);
  if (isAllowedElectronRendererOrigin(origin, input.allowedOrigins)) {
    return origin;
  }
  throw new NimiElectronShellHostError({
    code: 'forbidden-renderer-access',
    message: `Electron renderer origin is not allowed: ${origin || '<missing>'}`,
    reasonCode: 'electron-renderer-origin-not-allowed',
    actionHint: 'add_renderer_origin_to_electron_host_allowlist',
    details: {
      origin,
      allowedOrigins: [...input.allowedOrigins],
    },
  });
}
export function assertAllowedElectronRendererUrl(input: {
  readonly url: string | undefined;
  readonly allowedUrls: readonly string[] | undefined;
}): string {
  const url = normalizeErrorText(input.url);
  if (isAllowedElectronRendererUrl(url, input.allowedUrls)) {
    return url;
  }
  throw new NimiElectronShellHostError({
    code: 'forbidden-renderer-access',
    message: `Electron renderer URL is not allowed: ${url || '<missing>'}`,
    reasonCode: 'electron-renderer-url-not-allowed',
    actionHint: 'add_renderer_url_to_electron_host_allowlist',
    details: {
      url,
      allowedUrls: [...(input.allowedUrls ?? [])],
    },
  });
}
export function createElectronExternalDaemonRequiredError(command: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'external-daemon-required',
    message: `Electron Runtime daemon command ${normalizeErrorToken(command, 'command')} requires an external daemon in Phase 1`,
    reasonCode: 'electron-runtime-daemon-managed-externally',
    actionHint: 'start_runtime_daemon_outside_electron',
    details: { command },
  });
}
export function toElectronRuntimeBridgeError(error: unknown): Record<string, unknown> {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const diagnostic = readNimiExecutionDiagnostic(record.diagnostic)
      ?? readNimiExecutionDiagnostic(asOptionalRecord(record.details)?.diagnostic)
      ?? readNimiExecutionDiagnostic(asOptionalRecord(record.envelope)?.diagnostic);
    return {
      message: normalizeErrorText(record.message) || 'Runtime stream failed',
      code: standardErrorCodeOrHostInternal(record.code),
      reasonCode: normalizeErrorText(record.reasonCode ?? record.code) || 'runtime-stream-failed',
      actionHint: normalizeErrorText(record.actionHint) || 'check_runtime_daemon',
      source: normalizeErrorText(record.source) || 'electron',
      traceId: normalizeErrorText(record.traceId) || undefined,
      retryable: typeof record.retryable === 'boolean' ? record.retryable : undefined,
      ...(diagnostic ? { diagnostic } : {}),
    };
  }
  return {
    message: normalizeErrorText(error) || 'Runtime stream failed',
    code: 'host-internal-error',
    reasonCode: 'runtime-stream-failed',
    actionHint: 'check_runtime_daemon',
    source: 'electron',
  };
}

const SOURCE_LOCAL_DEVELOPMENT_RUNTIME_TRANSPORT_REASONS = new Set([
  'process-replaced',
  'runtime-restarted',
  'runtime-service-repair-required',
  'runtime-service-unavailable',
  'runtime-service-untrusted',
]);

export function toSerializedElectronShellError(
  error: unknown,
  runtimeLifecycleProfile?: 'fixed' | 'source',
): Record<string, unknown> {
  const streamError = toElectronRuntimeBridgeError(error);
  const reasonCode = normalizeErrorText(streamError.reasonCode) || 'runtime-stream-failed';
  const originalDetails = error && typeof error === 'object'
    ? asOptionalRecord((error as Record<string, unknown>).details)
    : undefined;
  const retryable = typeof streamError.retryable === 'boolean'
    ? streamError.retryable
    : typeof originalDetails?.retryable === 'boolean'
      ? originalDetails.retryable
      : undefined;
  const sourceLocalDevelopmentFailure = runtimeLifecycleProfile === 'source'
    && SOURCE_LOCAL_DEVELOPMENT_RUNTIME_TRANSPORT_REASONS.has(reasonCode);
  const message = sourceLocalDevelopmentFailure
    ? `Source-local-development Runtime transport failed (${reasonCode}); do not request privilege elevation or install, update, start, or repair the fixed Runtime service for this topology.`
    : streamError.message;
  const actionHint = sourceLocalDevelopmentFailure
    ? retryable === true
      ? 'retry_source_local_development_runtime_operation'
      : 'restart_source_runtime_from_owner_terminal'
    : streamError.actionHint;
  const details = sourceLocalDevelopmentFailure
    ? {
        ...originalDetails,
        runtimeTopology: 'source-local-development',
        fixedRuntimeServiceInUse: false,
        privilegeElevationRequired: false,
        originalActionHint: streamError.actionHint,
      }
    : originalDetails;
  const diagnostic = readNimiExecutionDiagnostic(streamError.diagnostic)
    ?? readNimiExecutionDiagnostic(originalDetails?.diagnostic);
  return {
    name: error instanceof Error ? error.name : 'NimiElectronShellHostError',
    message,
    code: streamError.code,
    reasonCode,
    actionHint,
    source: streamError.source,
    traceId: streamError.traceId,
    retryable,
    details,
    ...(diagnostic ? { diagnostic } : {}),
    envelope: {
      code: streamError.code,
      reasonCode,
      actionHint,
      source: streamError.source,
      details,
      ...(diagnostic ? { diagnostic } : {}),
    },
  };
}

export function standardErrorCodeOrHostInternal(value: unknown): string {
  const code = normalizeErrorText(value);
  return STANDARD_SHELL_ERROR_CODE_SET.has(code) ? code : 'host-internal-error';
}

export function asOptionalRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : normalizeErrorText(error) || 'unknown error';
}

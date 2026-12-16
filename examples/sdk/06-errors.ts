/**
 * Structured error inspection, ReasonCode branching, offline classification,
 * and interruption resubmit disposition handling in a Nimi App.
 */

import {
  asNimiError,
  classifyOfflineError,
  extractNimiErrorFields,
  isJsonObject,
  isNimiError,
  ReasonCode,
  type NimiError,
  type NimiExecutionDiagnostic,
  type NimiExecutionInterruption,
  type OfflineReasonCodeOwner,
} from '@nimiplatform/sdk/types';

// #region inspect
export type NimiFailureDetails = Pick<
  NimiError,
  'message' | 'reasonCode' | 'actionHint' | 'retryable' | 'traceId' | 'interruption' | 'diagnostic'
>;

export function nimiFailureDetails(error: unknown): NimiFailureDetails | null {
  if (!isNimiError(error)) return null;
  return {
    message: error.message,
    reasonCode: error.reasonCode,
    actionHint: error.actionHint,
    retryable: error.retryable,
    traceId: error.traceId,
    ...(error.interruption ? { interruption: error.interruption } : {}),
    ...(error.diagnostic ? { diagnostic: error.diagnostic } : {}),
  };
}
// #endregion inspect

// #region classify
export type AppFailureRecoveryAction =
  | 'reauthorize'
  | 'configure-model'
  | 'inspect-existing-work'
  | 'retry-later'
  | 'check-offline'
  | 'fix-input'
  | 'report-error';

export type ClassifiedAppFailure = {
  readonly action: AppFailureRecoveryAction;
  readonly reasonCode: string | null;
  readonly integrationReason?: string;
  readonly actionHint: string | null;
  readonly traceId: string | null;
  readonly retryable: boolean;
  readonly offlineOwner: OfflineReasonCodeOwner | null;
  readonly interruption?: NimiExecutionInterruption;
  readonly diagnostic?: NimiExecutionDiagnostic;
  readonly message: string;
};

function readIntegrationReason(error: unknown, reasonCode: string | null): string | undefined {
  if (reasonCode !== 'LOCAL_APP_OPERATION_UNAVAILABLE' && reasonCode !== 'LOCAL_APP_OWNER_UNAVAILABLE') {
    return undefined;
  }
  // extractNimiErrorFields() omits `details`, so inspect `asNimiError(error)`
  // when checking Integration sub-reasons such as INTEGRATION_PERMISSION_REQUIRED.
  const normalized = asNimiError(error);
  const metadata = normalized.details?.reasonMetadata;
  if (
    isJsonObject(metadata)
    && typeof metadata.integration_reason === 'string'
    && metadata.integration_reason.trim()
  ) {
    return metadata.integration_reason.trim();
  }
  // The direct remote transport carries this exact token without reasonMetadata.
  if (reasonCode === 'LOCAL_APP_OPERATION_UNAVAILABLE' && normalized.message === 'INTEGRATION_PERMISSION_REQUIRED') {
    return normalized.message;
  }
  return undefined;
}

export function classifyAppFailure(error: unknown): ClassifiedAppFailure {
  const fields = extractNimiErrorFields(error);
  const offlineOwner = classifyOfflineError(error);
  const reasonCode = fields.reasonCode ?? null;
  const integrationReason = readIntegrationReason(error, reasonCode);
  const actionHint = fields.actionHint ?? null;
  const traceId = fields.traceId ?? null;
  const message = fields.message ?? (error instanceof Error ? error.message : String(error));

  // Never auto-resubmit when execution outcome is uncertain: inspect the
  // original Job or saved state first to avoid duplicate work or double billing.
  if (fields.interruption?.resubmitDisposition === 'outcome-uncertain') {
    return {
      action: 'inspect-existing-work',
      reasonCode,
      actionHint,
      traceId,
      retryable: false,
      offlineOwner,
      interruption: fields.interruption,
      ...(fields.diagnostic ? { diagnostic: fields.diagnostic } : {}),
      message,
    };
  }

  if (fields.interruption?.resubmitDisposition === 'caller-may-resubmit') {
    return {
      action: 'retry-later',
      reasonCode,
      actionHint,
      traceId,
      retryable: true,
      offlineOwner,
      interruption: fields.interruption,
      ...(fields.diagnostic ? { diagnostic: fields.diagnostic } : {}),
      message,
    };
  }

  // classifyOfflineError() returns null for SDK_RUNTIME_REMOTE_UNAVAILABLE, so
  // match remote WebRTC disconnects explicitly alongside offlineOwner.
  if (offlineOwner !== null || reasonCode === 'SDK_RUNTIME_REMOTE_UNAVAILABLE') {
    return {
      action: 'check-offline',
      reasonCode,
      actionHint,
      traceId,
      retryable: fields.retryable ?? true,
      offlineOwner,
      ...(fields.diagnostic ? { diagnostic: fields.diagnostic } : {}),
      message,
    };
  }

  let action: AppFailureRecoveryAction = 'report-error';
  switch (reasonCode) {
    case 'LOCAL_APP_SESSION_REVOKED':
    case 'LOCAL_APP_ACCESS_DENIED':
    case ReasonCode.APP_AUTHORIZATION_DENIED:
    case ReasonCode.APP_SCOPE_REVOKED:
    case ReasonCode.APP_CONSENT_MISSING:
    case ReasonCode.AUTH_CONTEXT_MISSING:
      action = 'reauthorize';
      break;
    case 'LOCAL_APP_OPERATION_UNAVAILABLE':
      // Integration permission failures arrive as LOCAL_APP_OPERATION_UNAVAILABLE
      // with integration_reason / message carrying INTEGRATION_PERMISSION_REQUIRED.
      // Other operation failures need their own diagnosis, not a permission prompt.
      action = integrationReason === 'INTEGRATION_PERMISSION_REQUIRED'
        ? 'reauthorize'
        : 'report-error';
      break;
    case 'AI_CONFIG_NOT_FOUND':
    case ReasonCode.AI_LOADOUT_NOT_CONFIGURED:
    case ReasonCode.AI_MODEL_NOT_READY:
    case ReasonCode.AI_MODEL_NOT_FOUND:
    case ReasonCode.AI_CONNECTOR_CREDENTIAL_MISSING:
      action = 'configure-model';
      break;
    case ReasonCode.AI_PROVIDER_RATE_LIMITED:
    case ReasonCode.AI_PROVIDER_TIMEOUT:
    case ReasonCode.AI_PROVIDER_UNAVAILABLE:
      action = 'retry-later';
      break;
    case ReasonCode.AI_INPUT_INVALID:
    case ReasonCode.AI_INPUT_LIMIT_EXCEEDED:
    case ReasonCode.AI_CONTENT_FILTER_BLOCKED:
      action = 'fix-input';
      break;
    default:
      if (isNimiError(error) && error.retryable) {
        action = 'retry-later';
      }
      break;
  }

  return {
    action,
    reasonCode,
    ...(integrationReason ? { integrationReason } : {}),
    actionHint,
    traceId,
    retryable: Boolean(fields.retryable),
    offlineOwner,
    ...(fields.diagnostic ? { diagnostic: fields.diagnostic } : {}),
    message,
  };
}
// #endregion classify

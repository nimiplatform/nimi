import {
  InputCleanupState,
  ReasonCode as RuntimeReasonCode,
  RejectionLayer,
  type ExecutionDiagnostic,
  type InputCleanupDisposition,
} from '../core-generated/runtime-protobuf/runtime/v1/common.js';
import { validateNimiExecutionDiagnostic, type NimiExecutionDiagnostic, type NimiRejectionLayer } from '../types/index.js';

export type NimiInputCleanupState = 'not_required' | 'deleted' | 'unconfirmed' | 'failed';

export interface NimiRuntimeInputCleanupDisposition {
  readonly scope: string;
  readonly state: NimiInputCleanupState;
  readonly reasonCode?: string;
}

export function projectRejectionLayer(layer: RejectionLayer | undefined): NimiRejectionLayer | undefined {
  switch (layer) {
    case RejectionLayer.CONFIG_OR_ROUTING:
      return 'config_or_routing';
    case RejectionLayer.CUSTODY_OR_INPUT:
      return 'custody_or_input';
    case RejectionLayer.DIALECT_SURFACE:
      return 'dialect_surface';
    case RejectionLayer.UPSTREAM_OR_ENGINE:
      return 'upstream_or_engine';
    case RejectionLayer.WIRE_DECODE:
      return 'wire_decode';
    case RejectionLayer.TRANSPORT:
      return 'transport';
    default:
      return undefined;
  }
}

export function toRuntimeRejectionLayer(layer: NimiRejectionLayer): RejectionLayer {
  switch (layer) {
    case 'config_or_routing':
      return RejectionLayer.CONFIG_OR_ROUTING;
    case 'custody_or_input':
      return RejectionLayer.CUSTODY_OR_INPUT;
    case 'dialect_surface':
      return RejectionLayer.DIALECT_SURFACE;
    case 'upstream_or_engine':
      return RejectionLayer.UPSTREAM_OR_ENGINE;
    case 'wire_decode':
      return RejectionLayer.WIRE_DECODE;
    case 'transport':
      return RejectionLayer.TRANSPORT;
  }
}

export function projectRuntimeExecutionDiagnostic(
  diagnostic: ExecutionDiagnostic | undefined,
): NimiExecutionDiagnostic | undefined {
  if (!diagnostic) {
    return undefined;
  }
  const layer = projectRejectionLayer(diagnostic.layer);
  if (!layer) {
    return undefined;
  }
  try {
    return validateNimiExecutionDiagnostic({
      layer,
      dialect: String(diagnostic.dialect || '').trim(),
      field: String(diagnostic.field || '').trim(),
      ...(diagnostic.upstreamStatus !== undefined ? { upstreamStatus: diagnostic.upstreamStatus } : {}),
      upstreamCode: String(diagnostic.upstreamCode || '').trim(),
      upstreamMessage: String(diagnostic.upstreamMessage || '').trim(),
      retryable: Boolean(diagnostic.retryable),
    });
  } catch {
    return undefined;
  }
}

export function toRuntimeExecutionDiagnostic(
  diagnostic: NimiExecutionDiagnostic | undefined,
): ExecutionDiagnostic | undefined {
  if (!diagnostic) {
    return undefined;
  }
  return {
    layer: toRuntimeRejectionLayer(diagnostic.layer),
    dialect: String(diagnostic.dialect || '').trim(),
    field: String(diagnostic.field || '').trim(),
    ...(diagnostic.upstreamStatus !== undefined ? { upstreamStatus: diagnostic.upstreamStatus } : {}),
    upstreamCode: String(diagnostic.upstreamCode || '').trim(),
    upstreamMessage: String(diagnostic.upstreamMessage || '').trim(),
    retryable: Boolean(diagnostic.retryable),
  };
}

export function projectInputCleanupState(state: InputCleanupState | undefined): NimiInputCleanupState | undefined {
  switch (state) {
    case InputCleanupState.NOT_REQUIRED:
      return 'not_required';
    case InputCleanupState.DELETED:
      return 'deleted';
    case InputCleanupState.UNCONFIRMED:
      return 'unconfirmed';
    case InputCleanupState.FAILED:
      return 'failed';
    default:
      return undefined;
  }
}

function runtimeReasonCodeLabel(code: RuntimeReasonCode | undefined): string | undefined {
  if (code === undefined || code === RuntimeReasonCode.REASON_CODE_UNSPECIFIED) {
    return undefined;
  }
  const name = RuntimeReasonCode[code];
  return typeof name === 'string' && name ? name : undefined;
}

export function projectRuntimeInputCleanup(
  cleanup: InputCleanupDisposition | undefined,
): NimiRuntimeInputCleanupDisposition | undefined {
  if (!cleanup) {
    return undefined;
  }
  const state = projectInputCleanupState(cleanup.state);
  if (!state) {
    return undefined;
  }
  const reasonCode = runtimeReasonCodeLabel(cleanup.reasonCode);
  return Object.freeze({
    scope: String(cleanup.scope || '').trim(),
    state,
    ...(reasonCode ? { reasonCode } : {}),
  });
}

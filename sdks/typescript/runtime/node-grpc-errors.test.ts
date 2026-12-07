import * as grpc from '@grpc/grpc-js';
import { BinaryWriter, WireType } from '@protobuf-ts/runtime';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ExecutionDiagnostic as RuntimeExecutionDiagnostic,
  RejectionLayer,
} from '../core-generated/runtime-protobuf/runtime/v1/common';
import { ReasonCode } from '../types';
import { projectImmediateExecutionFailure } from './immediate-execution-outcome';
import { collectResponseMetadata, normalizeServiceError } from './node-grpc-errors';

type ErrorInfoInput = {
  readonly reason: string;
  readonly domain?: string;
  readonly metadata?: Readonly<Record<string, string>>;
};

function encodeErrorInfo(input: ErrorInfoInput): Uint8Array {
  const writer = new BinaryWriter();
  writer.tag(1, WireType.LengthDelimited).string(input.reason);
  writer.tag(2, WireType.LengthDelimited).string(input.domain ?? 'nimi.runtime.v1');
  for (const [key, value] of Object.entries(input.metadata ?? {})) {
    const entryWriter = new BinaryWriter();
    entryWriter.tag(1, WireType.LengthDelimited).string(key);
    entryWriter.tag(2, WireType.LengthDelimited).string(value);
    writer.tag(3, WireType.LengthDelimited).bytes(entryWriter.finish());
  }
  return writer.finish();
}

function encodeAny(typeUrl: string, value: Uint8Array): Uint8Array {
  const writer = new BinaryWriter();
  writer.tag(1, WireType.LengthDelimited).string(typeUrl);
  writer.tag(2, WireType.LengthDelimited).bytes(value);
  return writer.finish();
}

function encodeStatus(
  code: grpc.status,
  message: string,
  errorInfo: ErrorInfoInput,
  extraDetails: readonly { readonly typeUrl: string; readonly value: Uint8Array }[] = [],
): Uint8Array {
  const writer = new BinaryWriter();
  writer.tag(1, WireType.Varint).int32(code);
  writer.tag(2, WireType.LengthDelimited).string(message);
  writer.tag(3, WireType.LengthDelimited).bytes(encodeAny(
    'type.googleapis.com/google.rpc.ErrorInfo',
    encodeErrorInfo(errorInfo),
  ));
  for (const detail of extraDetails) {
    writer.tag(3, WireType.LengthDelimited).bytes(encodeAny(detail.typeUrl, detail.value));
  }
  return writer.finish();
}

function encodeExecutionInterruption(cause = 1, disposition = 1): Uint8Array {
  const writer = new BinaryWriter();
  if (cause !== 0) {
    writer.tag(1, WireType.Varint).int32(cause);
  }
  if (disposition !== 0) {
    writer.tag(2, WireType.Varint).int32(disposition);
  }
  return writer.finish();
}

function createServiceError(
  code: grpc.status,
  details: string,
  statusDetails?: Uint8Array,
): grpc.ServiceError {
  const metadata = new grpc.Metadata();
  if (statusDetails) {
    metadata.set('grpc-status-details-bin', Buffer.from(statusDetails));
  }
  return Object.assign(new Error(details), {
    code,
    details,
    metadata,
  }) as grpc.ServiceError;
}

test('collectResponseMetadata drops the retired route-describe carrier', () => {
  const metadata = new grpc.Metadata();
  metadata.set('x-nimi-runtime-version', '1.0.0');
  metadata.set('x-nimi-route-describe-result', 'retired-payload');

  assert.deepEqual(collectResponseMetadata(metadata), {
    'x-nimi-runtime-version': '1.0.0',
  });
});

test('normalizeServiceError decodes nimi ErrorInfo fields from grpc-status-details-bin', () => {
  const publicMessage = 'Provider request failed without exposing its payload';
  const error = createServiceError(
    grpc.status.UNAVAILABLE,
    publicMessage,
    encodeStatus(grpc.status.UNAVAILABLE, publicMessage, {
      reason: ReasonCode.AI_PROVIDER_TIMEOUT,
      metadata: {
        action_hint: 'retry_or_check_provider_endpoint',
        trace_id: 'trace-sdk-errorinfo',
        retryable: 'false',
      },
    }),
  );

  const normalized = normalizeServiceError(grpc, error);

  assert.equal(normalized.reasonCode, ReasonCode.AI_PROVIDER_TIMEOUT);
  assert.equal(normalized.code, ReasonCode.AI_PROVIDER_TIMEOUT);
  assert.equal(normalized.actionHint, 'retry_or_check_provider_endpoint');
  assert.equal(normalized.traceId, 'trace-sdk-errorinfo');
  assert.equal(normalized.retryable, false);
  assert.equal(normalized.message, publicMessage);
  assert.deepEqual(normalized.details, {
    grpcCode: grpc.status.UNAVAILABLE,
    grpcDetails: publicMessage,
  });
});

test('immediate execution preserves a Runtime-proven provider connection failure', () => {
  const message = 'The Runtime could not connect to the cloud provider.';
  for (const actionHint of ['resubmit_request', 'check_provider_endpoint_or_local_runtime_health']) {
    const error = createServiceError(
      grpc.status.UNAVAILABLE,
      message,
      encodeStatus(grpc.status.UNAVAILABLE, message, {
        reason: ReasonCode.AI_PROVIDER_UNAVAILABLE,
        metadata: { action_hint: actionHint, retryable: 'true' },
      }),
    );
    const projected = projectImmediateExecutionFailure(normalizeServiceError(grpc, error), {
      methodId: '/nimi.runtime.v1.RuntimeAiService/ExecuteScenario',
      submitted: true,
    });
    assert.equal(projected.reasonCode, ReasonCode.AI_PROVIDER_UNAVAILABLE);
    if (actionHint === 'resubmit_request') {
      assert.equal(projected.message, message);
      assert.equal(projected.actionHint, actionHint);
      assert.equal(projected.retryable, true);
      assert.equal(projected.interruption, undefined);
    } else {
      assert.equal(projected.interruption?.resubmitDisposition, 'outcome-uncertain');
      assert.match(projected.message, /charges/);
    }
  }
});

test('normalizeServiceError maps typed Runtime restart interruption detail', () => {
  const publicMessage = 'Runtime restarted during execution';
  const error = createServiceError(
    grpc.status.ABORTED,
    publicMessage,
    encodeStatus(grpc.status.ABORTED, publicMessage, {
      reason: ReasonCode.AI_EXECUTION_INTERRUPTED,
      metadata: { action_hint: 'resubmit_when_ready' },
    }, [{
      typeUrl: 'type.googleapis.com/nimi.runtime.v1.ExecutionInterruption',
      value: encodeExecutionInterruption(),
    }]),
  );

  const normalized = normalizeServiceError(grpc, error);

  assert.equal(normalized.reasonCode, ReasonCode.AI_EXECUTION_INTERRUPTED);
  assert.equal(normalized.retryable, true);
  assert.deepEqual(normalized.interruption, {
    cause: 'runtime-restart',
    resubmitDisposition: 'caller-may-resubmit',
  });
  assert.deepEqual(normalized.details?.interruption, normalized.interruption);
});

test('normalizeServiceError treats ErrorInfo as canonical over status message text', () => {
  const publicMessage = 'Canonical provider output failure';
  const misleadingMessage = JSON.stringify({
    reasonCode: ReasonCode.AI_INPUT_INVALID,
    actionHint: 'trust_status_message',
    retryable: true,
    message: publicMessage,
  });
  const error = createServiceError(
    grpc.status.INTERNAL,
    misleadingMessage,
    encodeStatus(grpc.status.INTERNAL, misleadingMessage, {
      reason: ReasonCode.AI_OUTPUT_INVALID,
      metadata: {
        action_hint: 'inspect_provider_response',
        retryable: 'false',
      },
    }),
  );

  const normalized = normalizeServiceError(grpc, error);

  assert.equal(normalized.reasonCode, ReasonCode.AI_OUTPUT_INVALID);
  assert.equal(normalized.actionHint, 'inspect_provider_response');
  assert.equal(normalized.retryable, false);
  assert.equal(normalized.message, publicMessage);
});

test('normalizeServiceError does not infer ReasonCode from status text without ErrorInfo', () => {
  const error = createServiceError(
    grpc.status.INTERNAL,
    `${ReasonCode.AI_PROVIDER_TIMEOUT}: provider timed out`,
  );

  const normalized = normalizeServiceError(grpc, error);

  assert.equal(normalized.reasonCode, 'RUNTIME_GRPC_INTERNAL');
  assert.equal(normalized.code, 'RUNTIME_GRPC_INTERNAL');
  assert.equal(normalized.actionHint, 'check_request_and_app_auth');
  assert.equal(normalized.retryable, false);
});

test('normalizeServiceError falls back safely when grpc-status-details-bin is malformed', () => {
  const error = createServiceError(
    grpc.status.INTERNAL,
    JSON.stringify({
      reasonCode: ReasonCode.AI_PROVIDER_TIMEOUT,
      actionHint: 'trust_status_message',
      traceId: 'forged-trace',
      retryable: true,
    }),
    Uint8Array.of(0xff),
  );

  const normalized = normalizeServiceError(grpc, error);

  assert.equal(normalized.reasonCode, 'RUNTIME_GRPC_INTERNAL');
  assert.equal(normalized.actionHint, 'check_request_and_app_auth');
  assert.equal(normalized.traceId, '');
  assert.equal(normalized.retryable, false);
});

test('normalizeServiceError rejects foreign ErrorInfo domains', () => {
  const publicMessage = 'foreign structured error';
  const error = createServiceError(
    grpc.status.RESOURCE_EXHAUSTED,
    publicMessage,
    encodeStatus(grpc.status.RESOURCE_EXHAUSTED, publicMessage, {
      reason: ReasonCode.AI_PROVIDER_TIMEOUT,
      domain: 'foreign.runtime.v1',
      metadata: {
        action_hint: 'trust_foreign_domain',
        retryable: 'false',
      },
    }),
  );

  const normalized = normalizeServiceError(grpc, error);

  assert.equal(normalized.reasonCode, 'RUNTIME_GRPC_RESOURCE_EXHAUSTED');
  assert.equal(normalized.actionHint, 'retry_or_check_runtime_daemon');
  assert.equal(normalized.retryable, true);
});

test('normalizeServiceError rejects over-bounded ErrorInfo recovery metadata', () => {
  const publicMessage = 'bounded error';
  const error = createServiceError(
    grpc.status.INTERNAL,
    publicMessage,
    encodeStatus(grpc.status.INTERNAL, publicMessage, {
      reason: ReasonCode.AI_PROVIDER_TIMEOUT,
      metadata: {
        action_hint: 'a'.repeat(257),
      },
    }),
  );

  const normalized = normalizeServiceError(grpc, error);

  assert.equal(normalized.reasonCode, 'RUNTIME_GRPC_INTERNAL');
  assert.equal(normalized.actionHint, 'check_request_and_app_auth');
});

test('normalizeServiceError decodes OUTCOME_UNCERTAIN on restart and non-restart cloud failures and rejects invalid pairs', () => {
  // 1) Cloud restart after dispatch: AI_EXECUTION_INTERRUPTED + RUNTIME_RESTART + OUTCOME_UNCERTAIN -> retryable=false.
  const restartUncertain = normalizeServiceError(grpc, createServiceError(
    grpc.status.UNAVAILABLE,
    'Runtime restarted after dispatch.',
    encodeStatus(grpc.status.UNAVAILABLE, 'Runtime restarted after dispatch.', {
      reason: ReasonCode.AI_EXECUTION_INTERRUPTED,
      metadata: {
        action_hint: 'confirm_outcome_and_charges_before_new_request',
        retryable: 'true', // outcome-uncertain must override retryable to false
      },
    }, [{
      typeUrl: 'type.googleapis.com/nimi.runtime.v1.ExecutionInterruption',
      value: encodeExecutionInterruption(1, 2),
    }]),
  ));
  assert.equal(restartUncertain.reasonCode, ReasonCode.AI_EXECUTION_INTERRUPTED);
  assert.equal(restartUncertain.retryable, false);
  assert.deepEqual(restartUncertain.interruption, { cause: 'runtime-restart', resubmitDisposition: 'outcome-uncertain' });
  assert.match(restartUncertain.message, /charges/i);

  // 2) Runtime stays running + Cloud timeout: AI_PROVIDER_TIMEOUT + UNSPECIFIED + OUTCOME_UNCERTAIN -> retryable=false.
  const runningTimeout = normalizeServiceError(grpc, createServiceError(
    grpc.status.DEADLINE_EXCEEDED,
    'Cloud provider request timed out.',
    encodeStatus(grpc.status.DEADLINE_EXCEEDED, 'Cloud provider request timed out.', {
      reason: ReasonCode.AI_PROVIDER_TIMEOUT,
      metadata: { action_hint: 'confirm_outcome_and_charges_before_new_request' },
    }, [{
      typeUrl: 'type.googleapis.com/nimi.runtime.v1.ExecutionInterruption',
      value: encodeExecutionInterruption(0, 2),
    }]),
  ));
  assert.equal(runningTimeout.reasonCode, ReasonCode.AI_PROVIDER_TIMEOUT);
  assert.equal(runningTimeout.retryable, false);
  assert.equal(runningTimeout.actionHint, 'confirm_outcome_and_charges_before_new_request');
  assert.deepEqual(runningTimeout.interruption, { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' });
  assert.match(runningTimeout.message, /unknown/i);
  assert.match(runningTimeout.message, /charges/i);

  // 3) Invalid pair: UNSPECIFIED + CALLER_MAY_RESUBMIT is rejected as malformed status details.
  const invalidPair = normalizeServiceError(grpc, createServiceError(
    grpc.status.DEADLINE_EXCEEDED,
    'bad interruption',
    encodeStatus(grpc.status.DEADLINE_EXCEEDED, 'bad interruption', {
      reason: ReasonCode.AI_PROVIDER_TIMEOUT,
    }, [{
      typeUrl: 'type.googleapis.com/nimi.runtime.v1.ExecutionInterruption',
      value: encodeExecutionInterruption(0, 1),
    }]),
  ));
  assert.equal(invalidPair.reasonCode, 'RUNTIME_GRPC_DEADLINE_EXCEEDED');
  assert.equal(invalidPair.interruption, undefined);
});

test('normalizeServiceError parses ExecutionDiagnostic strictly from typed Proto Any and ignores flat ErrorInfo diagnostic_* keys', () => {
  // 1. Flat ErrorInfo diagnostic_* keys without typed Proto Any MUST NOT synthesize ExecutionDiagnostic.
  const flatOnly = normalizeServiceError(grpc, createServiceError(
    grpc.status.INVALID_ARGUMENT,
    'Bad request',
    encodeStatus(grpc.status.INVALID_ARGUMENT, 'Bad request', {
      reason: ReasonCode.AI_INPUT_INVALID,
      metadata: {
        action_hint: 'fix_request',
        trace_id: 'trace-flat-only',
        retryable: 'false',
        diagnostic_layer: 'dialect_surface',
        diagnostic_dialect: 'openai.images',
        diagnostic_field: 'aspectRatio',
        upstream_status: '400',
        upstream_code: 'invalid_aspect',
        upstream_message: 'Bad aspect ratio',
      },
    }),
  ));
  assert.equal(flatOnly.reasonCode, ReasonCode.AI_INPUT_INVALID);
  assert.equal(flatOnly.actionHint, 'fix_request');
  assert.equal(flatOnly.traceId, 'trace-flat-only');
  assert.equal(flatOnly.diagnostic, undefined);

  // 2. Typed Proto Any ExecutionDiagnostic decodes strictly when valid.
  const validAnyBytes = RuntimeExecutionDiagnostic.toBinary({
    layer: RejectionLayer.UPSTREAM_OR_ENGINE,
    dialect: 'openai.images',
    field: 'inputs[0]',
    upstreamStatus: 429,
    upstreamCode: 'rate_limit',
    upstreamMessage: 'Too many requests',
    retryable: true,
  });
  const typedValid = normalizeServiceError(grpc, createServiceError(
    grpc.status.RESOURCE_EXHAUSTED,
    'Rate limited',
    encodeStatus(grpc.status.RESOURCE_EXHAUSTED, 'Rate limited', {
      reason: ReasonCode.AI_PROVIDER_RATE_LIMITED,
      metadata: { retryable: 'true', trace_id: 'trace-typed-valid' },
    }, [{
      typeUrl: 'type.googleapis.com/nimi.runtime.v1.ExecutionDiagnostic',
      value: validAnyBytes,
    }]),
  ));
  assert.equal(typedValid.reasonCode, ReasonCode.AI_PROVIDER_RATE_LIMITED);
  assert.deepEqual(typedValid.diagnostic, {
    layer: 'upstream_or_engine',
    dialect: 'openai.images',
    field: 'inputs[0]',
    upstreamStatus: 429,
    upstreamCode: 'rate_limit',
    upstreamMessage: 'Too many requests',
    retryable: true,
  });

  // 3. Invalid typed Proto Any ExecutionDiagnostic (out-of-range upstreamStatus) fails closed.
  const invalidStatusAnyBytes = RuntimeExecutionDiagnostic.toBinary({
    layer: RejectionLayer.UPSTREAM_OR_ENGINE,
    dialect: 'openai.images',
    field: 'inputs[0]',
    upstreamStatus: 999,
    upstreamCode: 'bogus',
    upstreamMessage: 'Bogus status',
    retryable: false,
  });
  const typedInvalid = normalizeServiceError(grpc, createServiceError(
    grpc.status.INTERNAL,
    'Invalid diagnostic',
    encodeStatus(grpc.status.INTERNAL, 'Invalid diagnostic', {
      reason: ReasonCode.AI_PROVIDER_INTERNAL,
    }, [{
      typeUrl: 'type.googleapis.com/nimi.runtime.v1.ExecutionDiagnostic',
      value: invalidStatusAnyBytes,
    }]),
  ));
  assert.equal(typedInvalid.reasonCode, 'RUNTIME_GRPC_INTERNAL');
  assert.equal(typedInvalid.diagnostic, undefined);
});

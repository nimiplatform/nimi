export type OpenAIErrorEnvelope = {
  readonly error: {
    readonly message: string;
    readonly type: string;
    readonly code: string;
  };
};

export class OpenAICompatibleGatewayError extends Error {
  readonly code: string;
  readonly status: number;
  readonly type: string;

  constructor(
    code: string,
    message: string,
    status = 400,
    type = 'invalid_request_error',
  ) {
    super(message);
    this.name = 'OpenAICompatibleGatewayError';
    this.code = code;
    this.status = status;
    this.type = type;
  }
}

export { OpenAICompatibleGatewayError as OpenAICompatError };

const JSON_HEADERS = Object.freeze({ 'content-type': 'application/json; charset=utf-8' });

export function invalidRequestError(
  message: string,
  code = 'NIMI_GATEWAY_REQUEST_INVALID',
): OpenAICompatibleGatewayError {
  return new OpenAICompatibleGatewayError(code, message, 400, 'invalid_request_error');
}

export function unsupportedFeature(
  feature: string,
  detail?: string,
): OpenAICompatibleGatewayError {
  return new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_UNSUPPORTED_FEATURE',
    detail ? `${feature}: ${detail}` : `${feature} is not supported by this gateway.`,
    400,
    'invalid_request_error',
  );
}

export function modelNotFound(modelId: string): OpenAICompatibleGatewayError {
  return new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_MODEL_NOT_FOUND',
    `OpenAI-compatible model alias is not configured: ${modelId || '<empty>'}`,
    404,
    'invalid_request_error',
  );
}

export function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): Response {
  const headers = extraHeaders ? { ...JSON_HEADERS, ...extraHeaders } : JSON_HEADERS;
  return new Response(JSON.stringify(body), { status, headers });
}

export function openAIErrorEnvelope(error: unknown): {
  readonly status: number;
  readonly body: OpenAIErrorEnvelope;
} {
  if (error instanceof OpenAICompatibleGatewayError) {
    return {
      status: error.status,
      body: {
        error: {
          message: error.message,
          type: error.type,
          code: error.code,
        },
      },
    };
  }
  return {
    status: 500,
    body: {
      error: {
        message: 'OpenAI-compatible gateway request failed.',
        type: 'server_error',
        code: 'NIMI_GATEWAY_INTERNAL_ERROR',
      },
    },
  };
}

export function errorResponse(error: unknown): Response {
  const envelope = openAIErrorEnvelope(error);
  return jsonResponse(envelope.status, envelope.body);
}

const UNCONFIGURED_REASON_CODES = new Set([
  'ai-local-configuration-not-configured',
  'ai-config-not-found',
  'ai-local-selection-not-found',
  'ai-connector-not-found',
  'ai-connector-disabled',
  'ai-connector-credential-missing',
  'ai-local-model-profile-missing',
  'ai-local-asset-slot-missing',
]);

const INVALID_INPUT_REASON_CODES = new Set([
  'ai-input-invalid',
  'ai-input-limit-exceeded',
  'ai-media-spec-invalid',
  'ai-media-option-unsupported',
  'ai-modality-not-supported',
  'ai-voice-input-invalid',
  'ai-tool-call-invalid',
  'ai-text-behavior-unsupported',
  'ai-text-behavior-ambiguous',
  'ai-content-filter-blocked',
  'invalid-input',
  'invalid-payload',
  'sdk-local-app-input-invalid',
  'sdk-ai-input-invalid',
  'sdk-generation-scenario-invalid',
]);

const UNAVAILABLE_REASON_CODES = new Set([
  'session-invalid',
  'runtime-unauthenticated',
  'revoked',
  'account-changed',
  'process-replaced',
  'runtime-restarted',
  'runtime-service-unavailable',
  'runtime-service-untrusted',
  'ai-provider-unavailable',
  'ai-local-service-unavailable',
  'ai-local-driver-unavailable',
  'ai-local-model-unavailable',
  'ai-model-not-ready',
  'local-app-operation-unavailable',
  'local-app-owner-unavailable',
  'capability-unavailable',
]);

const RATE_LIMIT_REASON_CODES = new Set([
  'ai-provider-rate-limited',
  'rate-limited',
  'resource-exhausted',
]);

const TIMEOUT_REASON_CODES = new Set([
  'ai-provider-timeout',
  'timeout',
  'operation-timeout',
]);

function normalizeReasonToken(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replaceAll('_', '-');
}

export function mapRuntimeErrorToOpenAIError(
  error: unknown,
  options?: {
    readonly unconfiguredStatus?: number;
    readonly unconfiguredCode?: string;
    readonly unconfiguredMessage?: string;
  },
): OpenAICompatibleGatewayError {
  if (error instanceof OpenAICompatibleGatewayError) {
    return error;
  }
  const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : undefined;
  const reasonCode = normalizeReasonToken(record?.reasonCode ?? record?.code);
  const rawMessage = error instanceof Error && error.message.trim()
    ? error.message.trim()
    : (typeof record?.message === 'string' && record.message.trim() ? record.message.trim() : '');

  if (UNCONFIGURED_REASON_CODES.has(reasonCode)) {
    return new OpenAICompatibleGatewayError(
      options?.unconfiguredCode ?? 'NIMI_AI_SLOT_NOT_CONFIGURED',
      options?.unconfiguredMessage ?? (rawMessage || 'The requested Nimi AI slot is not configured.'),
      options?.unconfiguredStatus ?? 409,
      'conflict_error',
    );
  }
  if (INVALID_INPUT_REASON_CODES.has(reasonCode)) {
    return new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_REQUEST_INVALID',
      rawMessage || `Request rejected by Runtime (${reasonCode}).`,
      400,
      'invalid_request_error',
    );
  }
  if (reasonCode === 'ai-model-not-found') {
    return new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_MODEL_NOT_FOUND',
      rawMessage || 'The configured model could not be found by Runtime.',
      404,
      'invalid_request_error',
    );
  }
  if (RATE_LIMIT_REASON_CODES.has(reasonCode)) {
    return new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_RATE_LIMITED',
      rawMessage || 'Upstream AI provider rate limit exceeded.',
      429,
      'rate_limit_error',
    );
  }
  if (TIMEOUT_REASON_CODES.has(reasonCode)) {
    return new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_TIMEOUT',
      rawMessage || 'Upstream AI execution timed out.',
      504,
      'timeout_error',
    );
  }
  if (reasonCode === 'canceled' || reasonCode === 'operation-aborted' || (error instanceof Error && error.name === 'AbortError')) {
    return new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_REQUEST_CANCELED',
      rawMessage || 'The AI request was canceled.',
      499,
      'request_canceled_error',
    );
  }
  if (UNAVAILABLE_REASON_CODES.has(reasonCode)) {
    return new OpenAICompatibleGatewayError(
      'NIMI_OPENAI_RUNTIME_UNAVAILABLE',
      rawMessage || `Nimi Runtime AI execution is unavailable (${reasonCode}).`,
      503,
      'service_unavailable_error',
    );
  }
  return new OpenAICompatibleGatewayError(
    'NIMI_OPENAI_RUNTIME_ERROR',
    rawMessage || 'Nimi Runtime AI execution failed.',
    502,
    'server_error',
  );
}

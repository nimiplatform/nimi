import {
  REALM_OPERATIONS,
  type RealmOperationDescriptor,
} from '../core-generated/realm-client';
import type { CoreTransport } from '../core-client';
import {
  createNimiError,
  createOfflineNimiError,
  isRealmOfflineErrorLike,
  ReasonCode,
  type CoreMetadata,
  type CoreStreamRequest,
  type CoreUnaryRequest,
  type JsonObject,
  type JsonValue,
} from '../types';

export interface RealmFetchTransportOptions {
  readonly baseUrl: string;
  readonly fetch?: typeof fetch;
  readonly headers?: CoreMetadata | (() => CoreMetadata | Promise<CoreMetadata>);
  readonly credentials?: RequestCredentials;
}

const REALM_OPERATION_BY_ID = new Map<string, RealmOperationDescriptor>(
  REALM_OPERATIONS.map((operation) => [operation.operationId, operation]),
);

export function createRealmFetchTransport(options: RealmFetchTransportOptions): CoreTransport {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);
  if (typeof fetchImpl !== 'function') {
    throw createNimiError({
      message: 'Realm fetch transport requires a fetch implementation.',
      reasonCode: ReasonCode.SDK_REALM_FETCH_UNAVAILABLE,
      actionHint: 'provide_realm_fetch_transport_fetch',
      source: 'sdk',
    });
  }

  return {
    async unary<Response = unknown, Body = unknown>(request: CoreUnaryRequest<Body>): Promise<Response> {
      const descriptor = describeRealmOperation(request.methodId);
      const requestBody = asRealmFetchRequestBody(request.body);
      const url = createRealmFetchUrl(baseUrl, descriptor, requestBody);
      const headers = await createRealmFetchHeaders(options.headers, request.metadata, requestBody.headers);
      const body = createRealmFetchBody(descriptor, requestBody, headers);
      let response: globalThis.Response;
      try {
        response = await fetchImpl(url, {
          method: descriptor.method,
          headers,
          body,
          credentials: options.credentials,
          signal: request.signal,
        });
      } catch (error) {
        throw normalizeRealmFetchTransportError(error, descriptor.operationId);
      }
      request.responseMetadataObserver?.(readRealmFetchResponseMetadata(response));
      return readRealmFetchResponse<Response>(response, descriptor);
    },
    async *serverStream<Response = unknown, Body = unknown>(
      request: CoreStreamRequest<Body>,
    ): AsyncIterable<Response> {
      throw createNimiError({
        message: `Realm fetch transport does not support server streams: ${request.methodId}`,
        reasonCode: ReasonCode.SDK_REALM_FETCH_STREAM_UNSUPPORTED,
        actionHint: 'use_unary_realm_operation',
        source: 'sdk',
      });
    },
  };
}

function normalizeBaseUrl(value: unknown): string {
  const text = String(value || '').trim().replace(/\/+$/u, '');
  if (!text) {
    throw createNimiError({
      message: 'Realm fetch transport requires a baseUrl.',
      reasonCode: ReasonCode.SDK_REALM_BASE_URL_REQUIRED,
      actionHint: 'provide_realm_base_url',
      source: 'sdk',
    });
  }
  return text;
}

function describeRealmOperation(operationId: string): RealmOperationDescriptor {
  const descriptor = REALM_OPERATION_BY_ID.get(operationId);
  if (!descriptor || !descriptor.path) {
    throw createNimiError({
      message: `Unknown Realm operation: ${operationId}`,
      reasonCode: ReasonCode.SDK_REALM_OPERATION_UNKNOWN,
      actionHint: 'regenerate_realm_sdk',
      source: 'sdk',
      details: { operationId },
    });
  }
  return descriptor;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function asRealmFetchRequestBody(value: unknown): {
  readonly path: JsonObject;
  readonly query: JsonObject;
  readonly headers: JsonObject;
  readonly body: unknown;
} {
  const record = asRecord(value);
  return {
    path: asRecord(record.path) as JsonObject,
    query: asRecord(record.query) as JsonObject,
    headers: asRecord(record.headers) as JsonObject,
    body: record.body,
  };
}

function createRealmFetchUrl(
  baseUrl: string,
  descriptor: RealmOperationDescriptor,
  request: ReturnType<typeof asRealmFetchRequestBody>,
): string {
  const path = descriptor.path!.replace(/\{([^}]+)\}/gu, (_match, key: string) => {
    const value = request.path[key];
    if (value === undefined || value === null || String(value).length === 0) {
      throw createNimiError({
        message: `Realm operation ${descriptor.operationId} missing path parameter ${key}.`,
        reasonCode: ReasonCode.SDK_REALM_PATH_PARAMETER_REQUIRED,
        actionHint: 'provide_realm_operation_path_parameter',
        source: 'sdk',
        details: { operationId: descriptor.operationId, parameter: key },
      });
    }
    return encodeURIComponent(String(value));
  });
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(request.query)) {
    appendQueryValue(url, key, value);
  }
  return url.toString();
}

function appendQueryValue(url: URL, key: string, value: unknown): void {
  if (value === undefined || value === null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      appendQueryValue(url, key, item);
    }
    return;
  }
  url.searchParams.append(key, String(value));
}

async function createRealmFetchHeaders(
  baseHeaders: RealmFetchTransportOptions['headers'],
  metadata: CoreMetadata | undefined,
  requestHeaders: Record<string, unknown>,
): Promise<Headers> {
  const headers = new Headers();
  const resolvedBaseHeaders = typeof baseHeaders === 'function' ? await baseHeaders() : baseHeaders;
  appendHeaders(headers, resolvedBaseHeaders);
  appendHeaders(headers, metadata);
  appendHeaders(headers, requestHeaders);
  return headers;
}

function appendHeaders(headers: Headers, values: Record<string, unknown> | undefined): void {
  for (const [key, value] of Object.entries(values ?? {})) {
    if (value !== undefined && value !== null) {
      headers.set(key, String(value));
    }
  }
}

function createRealmFetchBody(
  descriptor: RealmOperationDescriptor,
  request: ReturnType<typeof asRealmFetchRequestBody>,
  headers: Headers,
): string | undefined {
  if (descriptor.method === 'GET' || descriptor.method === 'HEAD') {
    return undefined;
  }
  if (request.body === undefined) {
    return undefined;
  }
  headers.set('content-type', headers.get('content-type') ?? 'application/json');
  return JSON.stringify(request.body);
}

function readRealmFetchResponseMetadata(response: Response): CoreMetadata {
  const metadata: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    metadata[key] = value;
  });
  metadata.status = String(response.status);
  return metadata;
}

function normalizeRealmFetchTransportError(error: unknown, operationId: string): Error {
  if (isRealmOfflineErrorLike(error, { transportOwner: 'realm' })) {
    return createOfflineNimiError({
      message: readRealmFetchTransportErrorMessage(error)
        || `Realm operation ${operationId} could not reach the Realm API.`,
      reasonCode: ReasonCode.REALM_UNAVAILABLE,
      actionHint: 'check_realm_endpoint_and_network',
      source: 'realm',
      details: {
        operationId,
        cause: readRealmFetchTransportErrorCause(error),
      },
    });
  }
  if (error instanceof Error) {
    return error;
  }
  return createNimiError({
    message: `Realm operation ${operationId} fetch failed with a non-error rejection.`,
    reasonCode: ReasonCode.SDK_REALM_HTTP_REQUEST_FAILED,
    actionHint: 'inspect_realm_fetch_transport',
    source: 'sdk',
    details: {
      operationId,
      cause: readRealmFetchTransportErrorCause(error),
    },
  });
}

function readRealmFetchTransportErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return String(error.message || '').trim();
  }
  return String(error || '').trim();
}

function readRealmFetchTransportErrorCause(error: unknown): string {
  if (error instanceof Error) {
    return error.name
      ? `${error.name}: ${readRealmFetchTransportErrorMessage(error)}`
      : readRealmFetchTransportErrorMessage(error);
  }
  return String(error);
}

async function readRealmFetchResponse<Result>(
  response: Response,
  descriptor: RealmOperationDescriptor,
): Promise<Result> {
  const text = await response.text();
  const jsonContentType = isRealmFetchJsonResponse(response);
  if (!response.ok) {
    const payload = text && jsonContentType
      ? parseRealmFetchJson(text, descriptor.operationId)
      : text
        ? { message: text }
        : {};
    const errorRecord = asRecord(payload);
    const writeConflict = response.status === 409 && (
      (descriptor.operationId === 'applyFriendshipAction' && errorRecord.code === 'FRIENDSHIP_STATE_CHANGED')
      || (descriptor.operationId === 'WorldCoreController_createPersonaCharacter' && errorRecord.code === 'persona_id_conflict')
      || (descriptor.operationId === 'WorldCoreController_replacePersonaCharacter' && errorRecord.code === 'persona_version_conflict')
    ) ? String(errorRecord.code) : '';
    const retryAfterMs = response.status === 429 ? readRetryAfter(response.headers.get('retry-after')) : undefined;
    throw createNimiError({
      message: readErrorMessage(errorRecord) || `Realm operation ${descriptor.operationId} failed with HTTP ${response.status}.`,
      reasonCode: readErrorReasonCode(errorRecord) || writeConflict || ReasonCode.SDK_REALM_HTTP_REQUEST_FAILED,
      actionHint: readErrorActionHint(errorRecord) || 'inspect_realm_http_response',
      traceId: readErrorTraceId(errorRecord),
      source: 'realm',
      retryable: response.status === 408 || response.status === 429 || response.status >= 500,
      details: {
        operationId: descriptor.operationId,
        status: response.status,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        payload: payload as JsonValue,
      },
    });
  }
  if (response.status === 204 || response.status === 205 || descriptor.method === 'HEAD') {
    return {} as Result;
  }
  if (!text) {
    throw realmResponseDecodeError(descriptor.operationId, 'empty_body');
  }
  if (!jsonContentType) {
    throw realmResponseDecodeError(descriptor.operationId, 'non_json_content_type');
  }
  const payload = parseRealmFetchJson(text, descriptor.operationId);
  return payload as Result;
}

function readRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  if (/^\d+$/.test(value)) {
    const milliseconds = Number(value) * 1000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
  }
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(value)) return undefined;
  const retryAt = Date.parse(value);
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : undefined;
}

function isRealmFetchJsonResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  const mime = contentType.split(';', 1)[0]?.trim() ?? '';
  return mime === 'application/json' || mime.endsWith('+json');
}

function realmResponseDecodeError(operationId: string, cause: string): Error {
  return createNimiError({
    message: `Realm operation ${operationId} returned an invalid JSON response.`,
    reasonCode: ReasonCode.SDK_REALM_RESPONSE_DECODE_FAILED,
    actionHint: 'inspect_realm_http_response',
    source: 'realm',
    details: { operationId, cause },
  });
}

function parseRealmFetchJson(text: string, operationId: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw createNimiError({
      message: `Realm operation ${operationId} returned invalid JSON.`,
      reasonCode: ReasonCode.SDK_REALM_RESPONSE_DECODE_FAILED,
      actionHint: 'inspect_realm_http_response',
      source: 'realm',
      details: { operationId },
    });
  }
}

function readErrorMessage(record: Record<string, unknown>): string {
  return readErrorText(record, 'message');
}

function readErrorReasonCode(record: Record<string, unknown>): string {
  return readErrorText(record, 'reasonCode');
}

function readErrorActionHint(record: Record<string, unknown>): string {
  return readErrorText(record, 'actionHint');
}

function readErrorTraceId(record: Record<string, unknown>): string {
  return readErrorText(record, 'traceId');
}

function readErrorText(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : '';
}

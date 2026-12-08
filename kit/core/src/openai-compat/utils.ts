import {
  OpenAICompatibleGatewayError,
  unsupportedFeature,
} from './errors.js';

export const OPENAI_PREFIX = '/v1';

const UTF8_ENCODER = new TextEncoder();
const SUPPORTED_IMAGE_OUTPUT_FORMATS = new Set(['png', 'jpeg', 'webp']);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength;
}

export function encodeBase64Bytes(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i]!;
    const hasB = i + 1 < len;
    const hasC = i + 2 < len;
    const b = hasB ? bytes[i + 1]! : 0;
    const c = hasC ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    parts.push(
      BASE64_ALPHABET[(triple >> 18) & 0x3f]!,
      BASE64_ALPHABET[(triple >> 12) & 0x3f]!,
      hasB ? BASE64_ALPHABET[(triple >> 6) & 0x3f]! : '=',
      hasC ? BASE64_ALPHABET[triple & 0x3f]! : '=',
    );
  }
  return parts.join('');
}

export function decodeBase64Bytes(input: string, label = 'base64 payload'): Uint8Array {
  if (typeof input !== 'string') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a base64 string.`,
      400,
    );
  }
  const cleaned = input.replace(/[\r\n\t ]+/gu, '');
  if (cleaned.length === 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must not be empty.`,
      400,
    );
  }
  if (cleaned.length % 4 !== 0) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} has invalid base64 length.`,
      400,
    );
  }
  let padding = 0;
  if (cleaned.endsWith('==')) padding = 2;
  else if (cleaned.endsWith('=')) padding = 1;
  const outputLen = (cleaned.length / 4) * 3 - padding;
  const out = new Uint8Array(outputLen);
  let outIndex = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);
    const isLast = i + 4 === cleaned.length;
    const v0 = c0 < 128 ? BASE64_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1]! : -1;
    const v2 = c2 === 61 && isLast && padding === 2 ? 0 : (c2 < 128 ? BASE64_LOOKUP[c2]! : -1);
    const v3 = c3 === 61 && isLast && padding >= 1 ? 0 : (c3 < 128 ? BASE64_LOOKUP[c3]! : -1);
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `${label} contains invalid base64 characters.`,
        400,
      );
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIndex < outputLen) out[outIndex++] = (triple >> 16) & 0xff;
    if (outIndex < outputLen) out[outIndex++] = (triple >> 8) & 0xff;
    if (outIndex < outputLen) out[outIndex++] = triple & 0xff;
  }
  return out;
}

export function normalizeMediaMimeType(raw: string): string {
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'image/jpg') return 'image/jpeg';
  if (base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'audio/x-wav' || base === 'audio/wave') return 'audio/wav';
  if (base === 'audio/x-flac') return 'audio/flac';
  return base;
}

export function parseDataUri(
  uri: string,
  label = 'data URI',
): { readonly mimeType: string; readonly bytes: Uint8Array } {
  if (typeof uri !== 'string' || !uri.startsWith('data:')) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a valid data: URI.`,
      400,
    );
  }
  const commaIndex = uri.indexOf(',');
  if (commaIndex < 5) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} is missing base64 payload.`,
      400,
    );
  }
  const header = uri.slice(5, commaIndex);
  const payload = uri.slice(commaIndex + 1);
  const tokens = header.split(';').map((part) => part.trim()).filter(Boolean);
  const isBase64 = tokens.some((token) => token.toLowerCase() === 'base64');
  if (!isBase64) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must use ;base64 encoding.`,
      400,
    );
  }
  const rawMime = tokens[0] && tokens[0].toLowerCase() !== 'base64' ? tokens[0] : '';
  const mimeType = normalizeMediaMimeType(rawMime);
  if (!mimeType || !mimeType.includes('/')) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} requires an explicit MIME type.`,
      400,
    );
  }
  const bytes = decodeBase64Bytes(payload, label);
  return { mimeType, bytes };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeOptionalText(value: unknown): string | undefined {
  const text = normalizeText(value);
  return text || undefined;
}

export function normalizeCapabilityList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => normalizeText(item).toLowerCase()).filter(Boolean))];
}

export function omitUndefined<T extends Record<string, unknown>>(value: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (nestedValue !== undefined) {
      out[key] = nestedValue;
    }
  }
  return out;
}

export function requireBodyText(value: unknown, label: string): string {
  const text = normalizeText(value);
  if (!text) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} is required.`,
    );
  }
  return text;
}

export function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a finite number.`,
    );
  }
  return number;
}

export function optionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a boolean.`,
    );
  }
  return value;
}

export function optionalRecord(value: unknown, label: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be an object.`,
    );
  }
  return value;
}

export function optionalRecordArray(
  value: unknown,
  label: string,
): Record<string, unknown>[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be an array.`,
    );
  }
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `${label}[${index}] must be an object.`,
      );
    }
  }
  return value as Record<string, unknown>[];
}

export function optionalStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be an array.`,
    );
  }
  return value.map((item, index) => {
    const text = normalizeText(item);
    if (!text) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_REQUEST_INVALID',
        `${label}[${index}] must be a non-empty string.`,
      );
    }
    return text;
  });
}

export function unixSeconds(value?: { readonly createdUnixSeconds?: unknown } | null): number {
  return typeof value?.createdUnixSeconds === 'number'
    ? value.createdUnixSeconds
    : Math.floor(Date.now() / 1000);
}

export function normalizeFinishReason(value: unknown): string {
  const text = normalizeText(value);
  if (!text) return 'stop';
  if (text === 'tool-calls') return 'tool_calls';
  if (text === 'content-filter') return 'content_filter';
  return text;
}

export type OpenAIChatUsage = {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
};

export function chatUsage(value: unknown): OpenAIChatUsage | undefined {
  if (!isRecord(value)) return undefined;
  const promptTokens = Number(value.promptTokens ?? value.prompt_tokens ?? 0);
  const completionTokens = Number(value.completionTokens ?? value.completion_tokens ?? 0);
  const totalTokens = Number(value.totalTokens ?? value.total_tokens ?? (promptTokens + completionTokens));
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  };
}

export type OpenAIResponseUsage = {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly total_tokens: number;
};

export function responseUsage(value: unknown): OpenAIResponseUsage | undefined {
  if (!isRecord(value)) return undefined;
  return {
    input_tokens: Number(value.inputTokens ?? value.input_tokens ?? value.promptTokens ?? 0),
    output_tokens: Number(value.outputTokens ?? value.output_tokens ?? value.completionTokens ?? 0),
    total_tokens: Number(value.totalTokens ?? value.total_tokens ?? 0),
  };
}

export type OpenAIEmbeddingUsage = {
  readonly prompt_tokens: number;
  readonly total_tokens: number;
};

export function embeddingUsage(value: unknown): OpenAIEmbeddingUsage | undefined {
  if (!isRecord(value)) return undefined;
  const promptTokens = Number(value.promptTokens ?? value.prompt_tokens ?? 0);
  return {
    prompt_tokens: promptTokens,
    total_tokens: Number(value.totalTokens ?? value.total_tokens ?? promptTokens),
  };
}

export function audioMimeType(format: unknown): string {
  const text = normalizeText(format).toLowerCase();
  if (text === 'wav') return 'audio/wav';
  if (text === 'opus') return 'audio/opus';
  if (text === 'aac') return 'audio/aac';
  if (text === 'flac') return 'audio/flac';
  if (text === 'pcm') return 'audio/pcm';
  return 'audio/mpeg';
}

export function normalizeOpenAIPath(pathname: string): string {
  if (pathname === '/healthz') return pathname;
  if (pathname === OPENAI_PREFIX) return '/';
  if (pathname.startsWith(`${OPENAI_PREFIX}/`)) {
    return pathname.slice(OPENAI_PREFIX.length);
  }
  return pathname;
}

export function validateAllowedKeys(
  value: Record<string, unknown>,
  keys: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!keys.has(key)) {
      throw new OpenAICompatibleGatewayError(
        'NIMI_GATEWAY_UNSUPPORTED_FEATURE',
        `${path}.${key} is not supported by this gateway.`,
      );
    }
  }
}

export function normalizeResponseFormat(
  value: unknown,
  options?: {
    readonly defaultFormat?: 'url' | 'b64_json';
    readonly allowUrl?: boolean;
    readonly label?: string;
  },
): 'url' | 'b64_json' {
  const defaultFormat = options?.defaultFormat ?? 'url';
  const allowUrl = options?.allowUrl ?? true;
  const label = options?.label ?? 'images.generations.response_format';
  const text = normalizeText(value);
  if (!text) return defaultFormat;
  if (text === 'b64_json') return 'b64_json';
  if (text === 'url' && allowUrl) return 'url';
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_UNSUPPORTED_FEATURE',
    `${label} ${text} is not supported by this gateway.`,
    400,
  );
}

export function normalizeOptionalOutputFormat(
  value: unknown,
  label = 'images.generations.output_format',
): 'png' | 'jpeg' | 'webp' | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a string.`,
    );
  }
  const text = value.trim().toLowerCase();
  if (!text) return undefined;
  if (SUPPORTED_IMAGE_OUTPUT_FORMATS.has(text)) {
    return text as 'png' | 'jpeg' | 'webp';
  }
  throw new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_UNSUPPORTED_FEATURE',
    `${label} ${text} is not supported by this gateway.`,
  );
}

export function normalizeOptionalImageSize(
  value: unknown,
  label = 'images.generations.size',
): string | undefined {
  const text = normalizeOptionalText(value);
  if (!text) return undefined;
  if (!/^[1-9]\d{1,4}x[1-9]\d{1,4}$/u.test(text)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must use WIDTHxHEIGHT format.`,
    );
  }
  return text;
}

export function normalizePositiveInteger(value: unknown, label: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_REQUEST_INVALID',
      `${label} must be a positive integer.`,
    );
  }
  return number;
}

export function normalizeOptionalPositiveInteger(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return normalizePositiveInteger(value, label);
}

export function callRequiredRuntimeMethod<TResult = unknown>(
  runtime: Record<string, unknown>,
  method: string,
  feature: string,
  request: unknown,
): TResult {
  const fn = runtime[method];
  if (typeof fn !== 'function') {
    throw unsupportedFeature(feature, `Runtime method ${method} is not wired for this gateway.`);
  }
  return (fn as (req: unknown) => TResult).call(runtime, request);
}

export function assertLoopbackRemoteAddress(context: { readonly remoteAddress?: unknown }): void {
  const remoteAddress = normalizeText(context.remoteAddress);
  if (!isLoopbackRemoteAddress(remoteAddress)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_LOOPBACK_REQUIRED',
      'OpenAI-compatible gateway v1 requires verified loopback client evidence.',
      403,
    );
  }
}

export function assertAuthorized(
  request: Request,
  config: { readonly apiKeys: ReadonlySet<string> },
): void {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  const token = match ? match[1]!.trim() : '';
  if (!token || !config.apiKeys.has(token)) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_AUTH_REQUIRED',
      'OpenAI-compatible gateway requires a valid local API key.',
      401,
    );
  }
}

export function resolveGatewayArtifactOrigin(
  config: { readonly publicBaseUrl?: string },
  requestUrl: string,
  context: { readonly gatewayOrigin?: unknown; readonly publicBaseUrl?: unknown },
): string | undefined {
  if (config.publicBaseUrl) {
    return config.publicBaseUrl;
  }
  const contextOrigin = normalizeOptionalText(context.gatewayOrigin || context.publicBaseUrl);
  if (contextOrigin) {
    return normalizePublicBaseUrl(contextOrigin);
  }
  return normalizePublicBaseUrl(originFromUrl(requestUrl));
}

export function normalizePublicBaseUrl(value: unknown): string | undefined {
  const text = normalizeOptionalText(value);
  if (!text) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalidPublicBaseUrl();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidPublicBaseUrl();
  }
  if (!isLoopbackOriginHostname(url.hostname)) {
    throw invalidPublicBaseUrl();
  }
  return url.origin;
}

export function assertMethod(request: Request, expected: string): void {
  if (request.method.toUpperCase() !== expected) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_METHOD_NOT_ALLOWED',
      `Expected ${expected} for this OpenAI-compatible gateway route.`,
      405,
    );
  }
}

export async function readJsonBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType && !contentType.toLowerCase().includes('application/json')) {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_CONTENT_TYPE_INVALID',
      'OpenAI-compatible gateway requests must use application/json.',
    );
  }
  try {
    return await request.json();
  } catch {
    throw new OpenAICompatibleGatewayError(
      'NIMI_GATEWAY_JSON_INVALID',
      'OpenAI-compatible gateway request body must be valid JSON.',
    );
  }
}

export function isLoopbackRemoteAddress(remoteAddress: string): boolean {
  return remoteAddress === '127.0.0.1'
    || remoteAddress === '::1'
    || remoteAddress === '::ffff:127.0.0.1';
}

function originFromUrl(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    throw invalidPublicBaseUrl();
  }
}

function invalidPublicBaseUrl(): OpenAICompatibleGatewayError {
  return new OpenAICompatibleGatewayError(
    'NIMI_GATEWAY_PUBLIC_BASE_URL_INVALID',
    'OpenAI-compatible gateway v1 artifact URLs require a numeric loopback origin.',
  );
}

function isLoopbackOriginHostname(value: string): boolean {
  const hostname = normalizeText(value).replace(/^\[|\]$/gu, '');
  return hostname === '127.0.0.1' || hostname === '::1';
}

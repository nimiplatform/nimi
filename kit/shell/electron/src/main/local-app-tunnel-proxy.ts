import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http, { type ClientRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import type { Duplex, Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isRuntimeFailureReason } from './errors.js';
import {
  RemoteTunnelFrame as GeneratedRemoteTunnelFrame,
  RemoteTunnelFrameKind as GeneratedRemoteTunnelFrameKind,
  RemoteTunnelResetCode as GeneratedRemoteTunnelResetCode,
  RemoteTunnelStreamKind as GeneratedRemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode as GeneratedRemoteTunnelWebSocketOpcode,
} from '@nimiplatform/sdk/runtime/host';

export const TUNNEL_FLOW_CONTROL_LOW_WATERMARK_BYTES = 64 * 1024;
export const TUNNEL_FLOW_CONTROL_WINDOW_CAP_BYTES = 256 * 1024;
export const TUNNEL_MAX_DATA_CHUNK_BYTES = 64 * 1024;
export const TUNNEL_MAX_FRAME_PAYLOAD_BYTES = 1024 * 1024;
const WS_CONTROL_FRAME_MAX_PAYLOAD_BYTES = 125;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const REMOTE_TUNNEL_STREAM_KIND = Object.freeze({
  UNSPECIFIED: GeneratedRemoteTunnelStreamKind.UNSPECIFIED,
  HTTP: GeneratedRemoteTunnelStreamKind.HTTP,
  WEBSOCKET: GeneratedRemoteTunnelStreamKind.WEBSOCKET,
} as const);
export type RemoteTunnelStreamKind = (typeof REMOTE_TUNNEL_STREAM_KIND)[keyof typeof REMOTE_TUNNEL_STREAM_KIND];

export const REMOTE_TUNNEL_FRAME_KIND = Object.freeze({
  UNSPECIFIED: GeneratedRemoteTunnelFrameKind.UNSPECIFIED,
  OPEN: GeneratedRemoteTunnelFrameKind.OPEN,
  RESPONSE_HEAD: GeneratedRemoteTunnelFrameKind.RESPONSE_HEAD,
  DATA: GeneratedRemoteTunnelFrameKind.DATA,
  CREDIT: GeneratedRemoteTunnelFrameKind.CREDIT,
  RESET: GeneratedRemoteTunnelFrameKind.RESET,
  GOAWAY: GeneratedRemoteTunnelFrameKind.GOAWAY,
} as const);
export type RemoteTunnelFrameKind = (typeof REMOTE_TUNNEL_FRAME_KIND)[keyof typeof REMOTE_TUNNEL_FRAME_KIND];

export const REMOTE_TUNNEL_WS_OPCODE = Object.freeze({
  UNSPECIFIED: GeneratedRemoteTunnelWebSocketOpcode.UNSPECIFIED,
  TEXT: GeneratedRemoteTunnelWebSocketOpcode.TEXT,
  BINARY: GeneratedRemoteTunnelWebSocketOpcode.BINARY,
  PING: GeneratedRemoteTunnelWebSocketOpcode.PING,
  PONG: GeneratedRemoteTunnelWebSocketOpcode.PONG,
  CLOSE: GeneratedRemoteTunnelWebSocketOpcode.CLOSE,
} as const);
export type RemoteTunnelWebSocketOpcode = (typeof REMOTE_TUNNEL_WS_OPCODE)[keyof typeof REMOTE_TUNNEL_WS_OPCODE];

export const REMOTE_TUNNEL_RESET_CODE = Object.freeze({
  UNSPECIFIED: GeneratedRemoteTunnelResetCode.UNSPECIFIED,
  CANCELLED: GeneratedRemoteTunnelResetCode.CANCELLED,
  ROUTE_FORBIDDEN: GeneratedRemoteTunnelResetCode.ROUTE_FORBIDDEN,
  BACKEND_UNAVAILABLE: GeneratedRemoteTunnelResetCode.BACKEND_UNAVAILABLE,
  HOST_DISCONNECTED: GeneratedRemoteTunnelResetCode.HOST_DISCONNECTED,
  SOURCE_PAUSED: GeneratedRemoteTunnelResetCode.SOURCE_PAUSED,
  FLOW_CONTROL_VIOLATION: GeneratedRemoteTunnelResetCode.FLOW_CONTROL_VIOLATION,
  PAYLOAD_TOO_LARGE: GeneratedRemoteTunnelResetCode.PAYLOAD_TOO_LARGE,
  PROTOCOL_ERROR: GeneratedRemoteTunnelResetCode.PROTOCOL_ERROR,
} as const);
export type RemoteTunnelResetCode = (typeof REMOTE_TUNNEL_RESET_CODE)[keyof typeof REMOTE_TUNNEL_RESET_CODE];

/** HTTP headers travel strictly as repeated name/value pairs (never map<string,string>). */
export type RemoteTunnelHeader = Readonly<{
  name: string;
  value: string;
}>;

export type RemoteTunnelRouteRule = Readonly<{
  path: string;
  methods: readonly string[];
  websocket: boolean;
}>;

/** Wire-identical TypeScript representation of `nimi.runtime.v1.RemoteTunnelFrame`. */
export type RemoteTunnelFrame = Readonly<{
  kind: RemoteTunnelFrameKind;
  streamId: number;
  streamKind?: RemoteTunnelStreamKind;
  method?: string;
  pathAndQuery?: string;
  headers?: readonly RemoteTunnelHeader[];
  initialReceiveWindowBytes?: number;
  statusCode?: number;
  payload?: Uint8Array;
  endOfStream?: boolean;
  windowBytes?: number;
  wsOpcode?: RemoteTunnelWebSocketOpcode;
  wsFin?: boolean;
  wsCloseCode?: number;
  wsCloseReason?: string;
  resetCode?: RemoteTunnelResetCode;
  detail?: string;
  lastStreamId?: number;
}>;

/**
 * Abstract `ServeLocalAppTunnel` session returned by a transport adapter
 * (for example, the Rust NAPI carrier in `kit/shell/protected-local-node`).
 */
export type NimiLocalAppTunnelSession = Readonly<{
  /** Effective route allowlist intersected by Runtime against the verified App manifest. */
  activeRoutes: readonly RemoteTunnelRouteRule[];
  /** Sends one `RemoteTunnelFrame` from Host to Runtime. */
  send: (frame: RemoteTunnelFrame) => Promise<void>;
  /** Pulls the next `RemoteTunnelFrame` from Runtime, or `{ completed: true }` at EOF. */
  next: () => Promise<
    | { readonly completed: true }
    | { readonly completed: false; readonly frame: RemoteTunnelFrame }
  >;
  /** Closes the reverse tunnel stream cleanly. */
  close: () => Promise<void>;
}>;

export type NimiLocalAppTunnelTransport = Readonly<{
  open: (input: {
    readonly routes: readonly RemoteTunnelRouteRule[];
    readonly signal?: AbortSignal;
  }) => Promise<NimiLocalAppTunnelSession>;
}>;

/** Binary protobuf-frame transport interface matching Rust NAPI `localAppTunnel*` carriers. */
export type NimiLocalAppBinaryTunnelTransport = Readonly<{
  open: (input: {
    readonly routes: readonly RemoteTunnelRouteRule[];
    readonly signal?: AbortSignal;
  }) => Promise<Readonly<{
    activeRoutes: readonly RemoteTunnelRouteRule[];
    sendBytes: (frameBytes: Uint8Array) => Promise<void>;
    nextBytes: () => Promise<
      | { readonly completed: true }
      | { readonly completed: false; readonly frameBytes: Uint8Array }
    >;
    close: () => Promise<void>;
  }>>;
}>;

export type NimiLocalAppTunnelLocationPolicy = 'strip' | 'rewrite-loopback-only';

export type CreateNimiElectronLocalAppTunnelProxyOptions = Readonly<{
  /** Abstract `ServeLocalAppTunnel` transport adapter. */
  transport: NimiLocalAppTunnelTransport;
  /** Target local loopback backend base URL (`http://127.0.0.1:<port>` or `http://[::1]:<port>`). */
  baseUrl: string;
  /** Verified `remote_access.routes` allowlist proposed on `LocalAppTunnelRegister`. */
  routes: readonly RemoteTunnelRouteRule[];
  /**
   * Controls `Location` response header sanitization on all responses:
   * - `'strip'` (default, fail-closed): strips `Location` on all responses.
   * - `'rewrite-loopback-only'`: strips cross-origin and mismatched-port redirects and rewrites same-port loopback URLs into path+query+hash only.
   */
  locationPolicy?: NimiLocalAppTunnelLocationPolicy;
  /** Byte low-watermark before returning `CREDIT` to peer (default 64 KiB). */
  creditLowWatermarkBytes?: number;
  /** Maximum per-stream byte window cap (default 256 KiB). */
  creditWindowCapBytes?: number;
  /** Max payload size per outbound DATA frame (default 64 KiB). */
  maxChunkBytes?: number;
  /** Optional callback invoked when the tunnel proxy encounters a non-fatal transport error or ends. */
  onClosed?: (reason?: unknown) => void;
}>;

export type NimiElectronLocalAppTunnelProxy = Readonly<{
  /** Registers with Runtime (`ServeLocalAppTunnel`) and begins proxying frames until closed. */
  start: (signal?: AbortSignal) => Promise<{ readonly activeRoutes: readonly RemoteTunnelRouteRule[] }>;
  /** Effective Runtime-intersected route allowlist after `start()`. */
  readonly activeRoutes: readonly RemoteTunnelRouteRule[];
  /** Count of currently active HTTP/SSE/WebSocket proxied streams. */
  readonly activeStreamCount: number;
  /** Whether the tunnel proxy has been closed. */
  readonly closed: boolean;
  /** Sends `GOAWAY`, aborts all active local HTTP/SSE/WS streams, and closes the tunnel session. */
  close: (detail?: string) => Promise<void>;
}>;

const ALLOWED_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
  'accept-encoding',
  'cookie',
  // Strictly per AD-04 / 3A: zero tunnel Authorization exception.
  'authorization',
  'origin',
  'referer',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
]);

const STRIPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'set-cookie',
]);

const HEADER_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const ASCII_CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/u;
const INVALID_PATH_AND_QUERY_CHAR_PATTERN = /[^\x21-\x7e]/u;
const INVALID_HEADER_VALUE_CHAR_PATTERN = /[^\t\x20-\x7e\x80-\xff]/u;

/** Wraps a raw protobuf-bytes NAPI tunnel transport into a typed `NimiLocalAppTunnelTransport`. */
export function createBinaryLocalAppTunnelTransport(
  binaryTransport: NimiLocalAppBinaryTunnelTransport,
): NimiLocalAppTunnelTransport {
  return Object.freeze({
    async open(input) {
      const session = await binaryTransport.open(input);
      return Object.freeze({
        activeRoutes: session.activeRoutes,
        async send(frame) {
          await session.sendBytes(encodeRemoteTunnelFrame(frame));
        },
        async next() {
          const item = await session.nextBytes();
          if (item.completed) return { completed: true as const };
          return { completed: false as const, frame: decodeRemoteTunnelFrame(item.frameBytes) };
        },
        close: () => session.close(),
      });
    },
  });
}

export type NimiProtectedLocalNapiTunnelOutcome<T = unknown> =
  | { readonly status: 'ok'; readonly value?: T; readonly completed?: boolean }
  | {
      readonly status: 'error';
      readonly reasonCode: string;
      readonly runtimeReasonCode?: string;
      readonly retryable?: boolean;
      readonly reasonMetadata?: unknown;
      readonly diagnostic?: unknown;
    };

/**
 * Subset of the `nimi-shell-protected-local-node` NAPI binding exposed for
 * `ServeLocalAppTunnel` (`localAppTunnelOpen/Send/Next/Close`).
 */
export type NimiProtectedLocalNapiTunnelBinding = Readonly<{
  localAppTunnelOpen: (input: {
    readonly routes: readonly {
      readonly path: string;
      readonly methods?: readonly string[];
      readonly websocket?: boolean;
    }[];
  }) => Promise<NimiProtectedLocalNapiTunnelOutcome<{
    readonly tunnelId: string;
    readonly activeRoutes: readonly RemoteTunnelRouteRule[];
  }>>;
  localAppTunnelSend: (input: {
    readonly tunnelId: string;
    readonly frameBytes: Buffer;
  }) => Promise<NimiProtectedLocalNapiTunnelOutcome<{ readonly sent: true }>>;
  localAppTunnelNext: (input: {
    readonly tunnelId: string;
  }) => Promise<NimiProtectedLocalNapiTunnelOutcome<Buffer | Uint8Array | null>>;
  localAppTunnelClose: (input: {
    readonly tunnelId: string;
  }) => Promise<NimiProtectedLocalNapiTunnelOutcome<{ readonly closed: boolean }>>;
}>;

function createNativeTunnelError(
  operation: string,
  outcome: Extract<NimiProtectedLocalNapiTunnelOutcome, { readonly status: 'error' }>,
): Error {
  return Object.assign(
    new Error(`Local app tunnel ${operation} failed (${outcome.reasonCode || 'unknown'})`),
    {
      reasonCode: isRuntimeFailureReason(outcome.runtimeReasonCode) ? outcome.runtimeReasonCode : outcome.reasonCode,
      retryable: Boolean(outcome.retryable),
      ...(outcome.reasonMetadata !== undefined ? { reasonMetadata: outcome.reasonMetadata } : {}),
      ...(outcome.diagnostic !== undefined ? { diagnostic: outcome.diagnostic } : {}),
    },
  );
}

/**
 * Adapts the `nimi-shell-protected-local-node` NAPI tunnel carrier methods
 * (`localAppTunnelOpen`, `localAppTunnelSend`, `localAppTunnelNext`, `localAppTunnelClose`)
 * directly into a typed `NimiLocalAppTunnelTransport` for `createNimiElectronLocalAppTunnelProxy`.
 */
export function createProtectedLocalNapiTunnelTransport(
  binding: NimiProtectedLocalNapiTunnelBinding,
): NimiLocalAppTunnelTransport {
  return createBinaryLocalAppTunnelTransport({
    async open({ routes, signal }) {
      if (signal?.aborted) {
        throw new Error('Local app tunnel open aborted');
      }
      const openOutcome = await binding.localAppTunnelOpen({
        routes: routes.map((route) => ({
          path: route.path,
          methods: [...route.methods],
          websocket: route.websocket,
        })),
      });
      if (openOutcome.status === 'error') {
        throw createNativeTunnelError('open', openOutcome);
      }
      const opened = openOutcome.value;
      if (!opened || typeof opened.tunnelId !== 'string' || !opened.tunnelId || !Array.isArray(opened.activeRoutes)) {
        throw new Error('Local app tunnel open returned an invalid outcome');
      }
      const tunnelId = opened.tunnelId;
      if (signal?.aborted) {
        await binding.localAppTunnelClose({ tunnelId }).catch(() => undefined);
        throw new Error('Local app tunnel open aborted');
      }
      let closed = false;
      const closeTunnel = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await binding.localAppTunnelClose({ tunnelId }).catch(() => undefined);
      };
      return Object.freeze({
        activeRoutes: Object.freeze(opened.activeRoutes.map((route) => Object.freeze({
          path: route.path,
          methods: Object.freeze([...route.methods]),
          websocket: route.websocket === true,
        }))),
        async sendBytes(frameBytes) {
          const buffer = Buffer.isBuffer(frameBytes)
            ? frameBytes
            : Buffer.from(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength);
          const sendOutcome = await binding.localAppTunnelSend({ tunnelId, frameBytes: buffer });
          if (sendOutcome.status === 'error') {
            throw createNativeTunnelError('send', sendOutcome);
          }
        },
        async nextBytes() {
          const nextOutcome = await binding.localAppTunnelNext({ tunnelId });
          if (nextOutcome.status === 'error') {
            throw createNativeTunnelError('next', nextOutcome);
          }
          if (nextOutcome.completed === true || !nextOutcome.value) {
            return { completed: true as const };
          }
          const bytes = nextOutcome.value;
          return {
            completed: false as const,
            frameBytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          };
        },
        close: closeTunnel,
      });
    },
  });
}

export function sanitizeTunnelRouteRule(rule: RemoteTunnelRouteRule): RemoteTunnelRouteRule | null {
  if (!rule || typeof rule !== 'object') return null;
  const routePath = typeof rule.path === 'string' ? rule.path.trim() : '';
  if (
    !routePath.startsWith('/')
    || routePath.includes('*')
    || routePath.includes('//')
    || /[\s?#\\]/u.test(routePath)
  ) {
    return null;
  }
  const segs = routePath === '/' ? [] : routePath.slice(1).split('/');
  if (segs.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null;
  }
  const methods: string[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(rule.methods) ? rule.methods : []) {
    if (typeof raw !== 'string') continue;
    const upper = raw.trim().toUpperCase();
    if (!ALLOWED_HTTP_METHODS.has(upper) || seen.has(upper)) continue;
    seen.add(upper);
    methods.push(upper);
  }
  const websocket = rule.websocket === true;
  if (!websocket && methods.length === 0) return null;
  return Object.freeze({
    path: routePath,
    methods: Object.freeze(methods),
    websocket,
  });
}

export function sanitizeTunnelRouteRules(
  rules: readonly RemoteTunnelRouteRule[],
): readonly RemoteTunnelRouteRule[] {
  const merged = new Map<string, { methods: string[]; methodSet: Set<string>; websocket: boolean }>();
  for (const rule of rules) {
    const clean = sanitizeTunnelRouteRule(rule);
    if (!clean) continue;
    let entry = merged.get(clean.path);
    if (!entry) {
      entry = { methods: [], methodSet: new Set<string>(), websocket: false };
      merged.set(clean.path, entry);
    }
    for (const method of clean.methods) {
      if (!entry.methodSet.has(method)) {
        entry.methodSet.add(method);
        entry.methods.push(method);
      }
    }
    if (clean.websocket) {
      entry.websocket = true;
    }
  }
  const result: RemoteTunnelRouteRule[] = [];
  for (const [routePath, entry] of merged.entries()) {
    if (!entry.websocket && entry.methods.length === 0) continue;
    result.push(Object.freeze({
      path: routePath,
      methods: Object.freeze(entry.methods),
      websocket: entry.websocket,
    }));
  }
  return Object.freeze(result);
}

export function intersectTunnelRoutes(
  proposed: readonly RemoteTunnelRouteRule[],
  allowed: readonly RemoteTunnelRouteRule[],
): readonly RemoteTunnelRouteRule[] {
  const allowedByPath = new Map<string, RemoteTunnelRouteRule>();
  for (const clean of sanitizeTunnelRouteRules(allowed)) {
    allowedByPath.set(clean.path, clean);
  }
  const result: RemoteTunnelRouteRule[] = [];
  for (const clean of sanitizeTunnelRouteRules(proposed)) {
    const match = allowedByPath.get(clean.path);
    if (!match) continue;
    const allowedMethods = new Set(match.methods);
    const methods = clean.methods.filter((method) => allowedMethods.has(method));
    const websocket = clean.websocket && match.websocket;
    if (!websocket && methods.length === 0) continue;
    result.push(Object.freeze({ path: clean.path, methods: Object.freeze(methods), websocket }));
  }
  return Object.freeze(result);
}

export function matchTunnelRoute(
  routes: readonly RemoteTunnelRouteRule[],
  streamKind: RemoteTunnelStreamKind,
  method: string,
  pathAndQuery: string,
): boolean {
  if (
    routes.length === 0
    || !pathAndQuery
    || !pathAndQuery.startsWith('/')
    || INVALID_PATH_AND_QUERY_CHAR_PATTERN.test(pathAndQuery)
    || pathAndQuery.includes('#')
  ) {
    return false;
  }
  const queryIdx = pathAndQuery.indexOf('?');
  const rawPath = queryIdx >= 0 ? pathAndQuery.slice(0, queryIdx) : pathAndQuery;
  if (rawPath !== '/') {
    const rawSegments = rawPath.slice(1).split('/');
    for (const rawSeg of rawSegments) {
      if (!rawSeg || rawSeg === '.' || rawSeg === '..' || rawSeg.includes('\\')) {
        return false;
      }
      let decodedSeg: string;
      try {
        decodedSeg = decodeURIComponent(rawSeg);
      } catch {
        return false;
      }
      if (
        !decodedSeg
        || decodedSeg === '.'
        || decodedSeg === '..'
        || decodedSeg.includes('/')
        || decodedSeg.includes('\\')
        || ASCII_CONTROL_CHAR_PATTERN.test(decodedSeg)
      ) {
        return false;
      }
    }
  }

  const upperMethod = method.trim().toUpperCase();
  for (const rule of routes) {
    if (!matchTunnelPathPattern(rule.path, rawPath)) continue;
    if (streamKind === REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET) {
      if (rule.websocket) return true;
    } else if (streamKind === REMOTE_TUNNEL_STREAM_KIND.HTTP) {
      if (rule.methods.includes(upperMethod)) return true;
    }
  }
  return false;
}

function matchTunnelPathPattern(pattern: string, actual: string): boolean {
  if (pattern === actual) return true;
  const pSegs = pattern.replace(/^\//u, '').split('/');
  const aSegs = actual.replace(/^\//u, '').split('/');
  if (pSegs.length !== aSegs.length) return false;
  for (let i = 0; i < pSegs.length; i += 1) {
    const p = pSegs[i]!;
    const a = aSegs[i]!;
    if (p.startsWith(':') && p.length > 1) {
      if (!a) return false;
      continue;
    }
    if (p !== a) return false;
  }
  return true;
}

function sanitizeWebSocketSubprotocolHeaderValue(rawValue: string): string | null {
  const parts = rawValue.split(',');
  if (parts.length === 0) return null;
  const tokens: string[] = [];
  for (const part of parts) {
    const token = part.trim();
    if (!token || !HEADER_TOKEN_PATTERN.test(token)) {
      return null;
    }
    tokens.push(token);
  }
  return tokens.join(', ');
}

function collectConnectionHopByHopHeaders(
  headers: readonly RemoteTunnelHeader[],
): Set<string> {
  const nominated = new Set<string>();
  for (const entry of headers) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') continue;
    if (entry.name.toLowerCase() !== 'connection') continue;
    for (const part of entry.value.split(',')) {
      const token = part.trim().toLowerCase();
      if (token && HEADER_TOKEN_PATTERN.test(token)) {
        nominated.add(token);
      }
    }
  }
  return nominated;
}

export function sanitizeTunnelRequestHeaders(
  headers: readonly RemoteTunnelHeader[] | undefined,
  streamKind: RemoteTunnelStreamKind = REMOTE_TUNNEL_STREAM_KIND.HTTP,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!headers) return out;
  const validated: Array<{ readonly name: string; readonly value: string }> = [];
  for (const entry of headers) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') {
      throw new Error('Invalid tunnel request header entry');
    }
    if (!entry.name || !HEADER_TOKEN_PATTERN.test(entry.name)) {
      throw new Error(`Invalid tunnel request header name "${entry.name}"`);
    }
    const name = entry.name.toLowerCase();
    if (INVALID_HEADER_VALUE_CHAR_PATTERN.test(entry.value)) {
      throw new Error(`Invalid tunnel request header value for "${name}"`);
    }
    validated.push({ name, value: entry.value });
  }
  const connectionNominated = collectConnectionHopByHopHeaders(validated);
  for (const entry of validated) {
    const { name, value } = entry;
    if (STRIPPED_REQUEST_HEADERS.has(name) || connectionNominated.has(name) || name.startsWith('x-nimi-')) {
      continue;
    }
    if (name.startsWith('sec-')) {
      if (streamKind !== REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET || name !== 'sec-websocket-protocol') {
        continue;
      }
      const normalized = sanitizeWebSocketSubprotocolHeaderValue(value);
      if (normalized === null) {
        throw new Error(`Invalid tunnel request header value for "${name}"`);
      }
      const existing = out[name];
      out[name] = existing === undefined
        ? normalized
        : `${Array.isArray(existing) ? existing.join(', ') : existing}, ${normalized}`;
      continue;
    }
    const existing = out[name];
    if (existing === undefined) {
      out[name] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      out[name] = [existing, value];
    }
  }
  return out;
}

export function sanitizeTunnelResponseHeaders(
  rawHeaders: IncomingHttpHeaders | readonly RemoteTunnelHeader[],
  _statusCode: number,
  locationPolicy: NimiLocalAppTunnelLocationPolicy = 'strip',
  expectedBackendPort?: number | string,
): readonly RemoteTunnelHeader[] {
  const pairs: RemoteTunnelHeader[] = [];
  if (Array.isArray(rawHeaders)) {
    for (const item of rawHeaders) {
      if (item && typeof item.name === 'string' && typeof item.value === 'string') {
        pairs.push({ name: item.name, value: item.value });
      }
    }
  } else {
    for (const [rawName, rawValue] of Object.entries(rawHeaders)) {
      if (rawValue === undefined) continue;
      if (Array.isArray(rawValue)) {
        for (const v of rawValue) {
          pairs.push({ name: rawName, value: String(v) });
        }
      } else {
        pairs.push({ name: rawName, value: String(rawValue) });
      }
    }
  }

  const connectionNominated = collectConnectionHopByHopHeaders(pairs);
  const filtered: RemoteTunnelHeader[] = [];
  for (const pair of pairs) {
    if (!pair.name || !HEADER_TOKEN_PATTERN.test(pair.name)) continue;
    const name = pair.name.toLowerCase();
    if (INVALID_HEADER_VALUE_CHAR_PATTERN.test(pair.value)) continue;
    if (STRIPPED_RESPONSE_HEADERS.has(name) || connectionNominated.has(name)) continue;

    if (name === 'location') {
      const sanitized = sanitizeLocationHeaderValue(pair.value, locationPolicy, expectedBackendPort);
      if (sanitized !== null) {
        filtered.push(Object.freeze({ name, value: sanitized }));
      }
      continue;
    }
    filtered.push(Object.freeze({ name, value: pair.value }));
  }
  return Object.freeze(filtered);
}

function sanitizeLocationHeaderValue(
  rawValue: string,
  locationPolicy: NimiLocalAppTunnelLocationPolicy,
  expectedBackendPort?: number | string,
): string | null {
  if (locationPolicy === 'strip') {
    // Fail-closed: strip Location on all responses (prevents loopback port leak and cross-origin redirects).
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.includes('\\')) return null;
  // Reject scheme-relative URLs like //evil.example/path and validate relative URLs via WHATWG URL resolution.
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return null;
    let resolved: URL;
    try {
      resolved = new URL(trimmed, 'http://loopback.invalid');
    } catch {
      return null;
    }
    if (resolved.origin !== 'http://loopback.invalid') {
      return null;
    }
    const safeRelative = `${resolved.pathname}${resolved.search}${resolved.hash}`;
    return safeRelative.startsWith('/') && !safeRelative.startsWith('//') && !safeRelative.includes('\\')
      ? safeRelative
      : null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password) {
    return null;
  }
  const host = parsed.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    return null;
  }
  const expectedPort = expectedBackendPort !== undefined ? String(expectedBackendPort).trim() : '';
  if (!expectedPort) {
    return null;
  }
  const actualPort = parsed.port || '80';
  if (actualPort !== expectedPort) {
    return null;
  }
  const rewritten = `${parsed.pathname || '/'}${parsed.search}${parsed.hash}`;
  return rewritten.startsWith('/') && !rewritten.startsWith('//') && !rewritten.includes('\\')
    ? rewritten
    : null;
}

type ActiveProxiedStream = {
  readonly streamId: number;
  readonly onData: (frame: RemoteTunnelFrame) => void;
  readonly onCredit: (windowBytes: number) => void;
  readonly abort: (sendResetCode?: RemoteTunnelResetCode, detail?: string) => void;
};

/**
 * Host-side loopback proxy bridging `ServeLocalAppTunnel` (`RemoteTunnelFrame` stream)
 * to a local numeric loopback backend (`http://127.0.0.1:<port>`).
 */
export function createNimiElectronLocalAppTunnelProxy(
  options: CreateNimiElectronLocalAppTunnelProxyOptions,
): NimiElectronLocalAppTunnelProxy {
  const backendUrl = parseLoopbackBaseUrl(options.baseUrl);
  const proposedRoutes = sanitizeTunnelRouteRules(options.routes);
  const locationPolicy: NimiLocalAppTunnelLocationPolicy = options.locationPolicy ?? 'strip';
  const windowCapBytes = validatePositiveBound(
    options.creditWindowCapBytes ?? TUNNEL_FLOW_CONTROL_WINDOW_CAP_BYTES,
    'creditWindowCapBytes',
  );
  const lowWatermarkBytes = validatePositiveBound(
    options.creditLowWatermarkBytes ?? TUNNEL_FLOW_CONTROL_LOW_WATERMARK_BYTES,
    'creditLowWatermarkBytes',
  );
  if (lowWatermarkBytes > windowCapBytes) {
    throw new Error('creditLowWatermarkBytes must not exceed creditWindowCapBytes');
  }
  const maxChunkBytes = Math.min(
    validatePositiveBound(options.maxChunkBytes ?? TUNNEL_MAX_DATA_CHUNK_BYTES, 'maxChunkBytes'),
    TUNNEL_MAX_FRAME_PAYLOAD_BYTES,
  );

  let session: NimiLocalAppTunnelSession | undefined;
  let effectiveRoutes: readonly RemoteTunnelRouteRule[] = [];
  let closed = false;
  let acceptingOpens = true;
  let maxObservedStreamId = 0;
  let recvLoopPromise: Promise<void> | undefined;
  let sendChain: Promise<void> = Promise.resolve();
  const activeStreams = new Map<number, ActiveProxiedStream>();

  const enqueueSend = (frame: RemoteTunnelFrame): Promise<void> => {
    const activeSession = session;
    if (!activeSession) return Promise.resolve();
    sendChain = sendChain
      .then(() => activeSession.send(frame))
      .catch(() => undefined);
    return sendChain;
  };

  const sendReset = (streamId: number, resetCode: RemoteTunnelResetCode, detail?: string): void => {
    void enqueueSend({
      kind: REMOTE_TUNNEL_FRAME_KIND.RESET,
      streamId,
      resetCode,
      ...(detail ? { detail } : {}),
    });
  };

  const handleOpenFrame = (frame: RemoteTunnelFrame): void => {
    const streamId = frame.streamId;
    if (!Number.isInteger(streamId) || streamId <= 0 || activeStreams.has(streamId)) {
      sendReset(streamId, REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, 'invalid or duplicate stream_id');
      return;
    }
    if (closed || !acceptingOpens) {
      sendReset(streamId, REMOTE_TUNNEL_RESET_CODE.HOST_DISCONNECTED, 'tunnel proxy is closing');
      return;
    }
    if (streamId > maxObservedStreamId) {
      maxObservedStreamId = streamId;
    }

    const streamKind = frame.streamKind ?? REMOTE_TUNNEL_STREAM_KIND.UNSPECIFIED;
    const method = (frame.method || (streamKind === REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET ? 'GET' : '')).toUpperCase();
    const pathAndQuery = frame.pathAndQuery ?? '';
    if (!matchTunnelRoute(effectiveRoutes, streamKind, method, pathAndQuery)) {
      sendReset(streamId, REMOTE_TUNNEL_RESET_CODE.ROUTE_FORBIDDEN, 'route is not allowed');
      return;
    }
    if (frame.payload && frame.payload.byteLength > windowCapBytes) {
      sendReset(streamId, REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'OPEN payload exceeds receive window');
      return;
    }

    try {
      if (streamKind === REMOTE_TUNNEL_STREAM_KIND.HTTP) {
        const proxied = startHttpStream({
          frame,
          method,
          pathAndQuery,
          backendUrl,
          locationPolicy,
          windowCapBytes,
          lowWatermarkBytes,
          maxChunkBytes,
          sendFrame: enqueueSend,
          onDone: () => activeStreams.delete(streamId),
        });
        activeStreams.set(streamId, proxied);
        return;
      }

      if (streamKind === REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET) {
        const proxied = startWebSocketStream({
          frame,
          pathAndQuery,
          backendUrl,
          locationPolicy,
          windowCapBytes,
          lowWatermarkBytes,
          maxChunkBytes,
          sendFrame: enqueueSend,
          onDone: () => activeStreams.delete(streamId),
        });
        activeStreams.set(streamId, proxied);
        return;
      }
    } catch (error) {
      activeStreams.delete(streamId);
      sendReset(
        streamId,
        REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR,
        error instanceof Error ? error.message : 'failed to open local tunnel stream',
      );
      return;
    }

    sendReset(streamId, REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, 'unsupported stream_kind');
  };

  const handleIncomingFrame = (frame: RemoteTunnelFrame): void => {
    switch (frame.kind) {
      case REMOTE_TUNNEL_FRAME_KIND.OPEN:
        handleOpenFrame(frame);
        return;
      case REMOTE_TUNNEL_FRAME_KIND.DATA: {
        const stream = activeStreams.get(frame.streamId);
        if (!stream) return;
        stream.onData(frame);
        return;
      }
      case REMOTE_TUNNEL_FRAME_KIND.CREDIT: {
        const stream = activeStreams.get(frame.streamId);
        if (!stream) return;
        stream.onCredit(frame.windowBytes ?? 0);
        return;
      }
      case REMOTE_TUNNEL_FRAME_KIND.RESET: {
        const stream = activeStreams.get(frame.streamId);
        if (!stream) return;
        activeStreams.delete(frame.streamId);
        stream.abort();
        return;
      }
      case REMOTE_TUNNEL_FRAME_KIND.GOAWAY: {
        acceptingOpens = false;
        const lastStreamId = frame.lastStreamId ?? 0;
        for (const [id, stream] of [...activeStreams.entries()]) {
          if (id > lastStreamId) {
            activeStreams.delete(id);
            stream.abort();
          }
        }
        return;
      }
      default:
        if (frame.streamId > 0) {
          sendReset(frame.streamId, REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, 'unexpected frame kind');
        }
    }
  };

  const abortAllStreams = (sendResetCode?: RemoteTunnelResetCode, detail?: string): void => {
    for (const [id, stream] of [...activeStreams.entries()]) {
      activeStreams.delete(id);
      stream.abort(sendResetCode, detail);
    }
  };

  const runReceiveLoop = async (activeSession: NimiLocalAppTunnelSession): Promise<void> => {
    let exitReason: unknown;
    try {
      while (!closed) {
        const item = await activeSession.next();
        if (closed || item.completed) break;
        handleIncomingFrame(item.frame);
      }
    } catch (error) {
      exitReason = error;
    } finally {
      abortAllStreams();
      if (!closed) {
        closed = true;
        acceptingOpens = false;
        await activeSession.close().catch(() => undefined);
      }
      options.onClosed?.(exitReason);
    }
  };

  return Object.freeze({
    async start(signal?: AbortSignal) {
      if (closed) {
        throw new Error('Local app tunnel proxy is already closed');
      }
      if (session) {
        return { activeRoutes: effectiveRoutes };
      }
      const opened = await options.transport.open({
        routes: proposedRoutes,
        signal,
      });
      if (closed) {
        await opened.close().catch(() => undefined);
        throw new Error('Local app tunnel proxy closed while opening');
      }
      session = opened;
      effectiveRoutes = intersectTunnelRoutes(proposedRoutes, opened.activeRoutes);
      recvLoopPromise = runReceiveLoop(opened);
      return { activeRoutes: effectiveRoutes };
    },
    get activeRoutes() {
      return effectiveRoutes;
    },
    get activeStreamCount() {
      return activeStreams.size;
    },
    get closed() {
      return closed;
    },
    async close(detail?: string) {
      if (closed) {
        if (recvLoopPromise) await recvLoopPromise.catch(() => undefined);
        return;
      }
      closed = true;
      acceptingOpens = false;
      const activeSession = session;
      if (activeSession) {
        await enqueueSend({
          kind: REMOTE_TUNNEL_FRAME_KIND.GOAWAY,
          streamId: 0,
          lastStreamId: maxObservedStreamId,
          ...(detail ? { detail } : {}),
        });
      }
      abortAllStreams();
      if (activeSession) {
        await activeSession.close().catch(() => undefined);
      }
      if (recvLoopPromise) {
        await recvLoopPromise.catch(() => undefined);
      }
    },
  });
}

type SupportedContentEncoding = 'gzip' | 'deflate' | 'br';

type ParsedContentEncoding =
  | { readonly kind: 'none' }
  | { readonly kind: 'decode'; readonly encodings: readonly SupportedContentEncoding[] }
  | { readonly kind: 'unsupported'; readonly token: string };

const MAX_STACKED_CONTENT_ENCODINGS = 4;

function parseResponseContentEncoding(
  rawHeader: string | readonly string[] | undefined,
): ParsedContentEncoding {
  if (rawHeader === undefined) {
    return { kind: 'none' };
  }
  const rawValues = Array.isArray(rawHeader) ? rawHeader : [rawHeader];
  const encodings: SupportedContentEncoding[] = [];
  for (const raw of rawValues) {
    for (const part of raw.split(',')) {
      const token = part.trim().toLowerCase();
      if (!token || token === 'identity') {
        continue;
      }
      if (token === 'gzip' || token === 'x-gzip') {
        encodings.push('gzip');
      } else if (token === 'deflate') {
        encodings.push('deflate');
      } else if (token === 'br') {
        encodings.push('br');
      } else {
        return { kind: 'unsupported', token };
      }
      if (encodings.length > MAX_STACKED_CONTENT_ENCODINGS) {
        return {
          kind: 'unsupported',
          token: `excessive stacked encodings (>${MAX_STACKED_CONTENT_ENCODINGS})`,
        };
      }
    }
  }
  if (encodings.length === 0) {
    return { kind: 'none' };
  }
  return { kind: 'decode', encodings };
}

function createContentDecoder(encoding: SupportedContentEncoding): Transform {
  switch (encoding) {
    case 'gzip':
      return createGunzip();
    case 'deflate':
      return createInflate();
    case 'br':
      return createBrotliDecompress();
  }
}

function startHttpStream(input: {
  readonly frame: RemoteTunnelFrame;
  readonly method: string;
  readonly pathAndQuery: string;
  readonly backendUrl: URL;
  readonly locationPolicy: NimiLocalAppTunnelLocationPolicy;
  readonly windowCapBytes: number;
  readonly lowWatermarkBytes: number;
  readonly maxChunkBytes: number;
  readonly sendFrame: (frame: RemoteTunnelFrame) => Promise<void>;
  readonly onDone: () => void;
}): ActiveProxiedStream {
  const { streamId } = input.frame;
  let finished = false;
  let localReq: ClientRequest | undefined;
  let localRes: IncomingMessage | undefined;
  let responseReadStream: Readable | undefined;
  const decoderStreams: Transform[] = [];

  // Host -> Peer response flow control.
  let peerSendWindow = clampWindow(input.frame.initialReceiveWindowBytes, input.windowCapBytes);
  const outboundQueue: Buffer[] = [];
  let responseEnded = false;
  let responseEosSent = false;

  // Peer -> Host request flow control.
  let peerRecvBudget = input.windowCapBytes;
  let consumedRequestBytes = 0;
  let requestEnded = false;

  const destroyDecoders = () => {
    const decoders = decoderStreams.splice(0);
    if (decoders.length > 0) {
      localRes?.unpipe();
    }
    for (const decoder of decoders) {
      decoder.unpipe();
      if (!decoder.destroyed) {
        decoder.destroy();
      }
    }
  };

  const destroyResponseStreams = () => {
    if (localRes) {
      localRes.unpipe();
      localRes.destroy();
    }
    destroyDecoders();
  };

  const cleanup = () => {
    if (finished) return;
    finished = true;
    destroyDecoders();
    if (!requestEnded) {
      localReq?.destroy();
    }
    input.onDone();
  };

  const failStream = (resetCode: RemoteTunnelResetCode, detail?: string) => {
    if (finished) return;
    cleanup();
    destroyResponseStreams();
    localReq?.destroy();
    void input.sendFrame({
      kind: REMOTE_TUNNEL_FRAME_KIND.RESET,
      streamId,
      resetCode,
      ...(detail ? { detail } : {}),
    });
  };

  const maybeSendRequestCredit = () => {
    if (finished || requestEnded) return;
    if (consumedRequestBytes < input.lowWatermarkBytes) return;
    const grant = Math.min(consumedRequestBytes, input.windowCapBytes - peerRecvBudget);
    if (grant <= 0) return;
    peerRecvBudget += grant;
    consumedRequestBytes -= grant;
    void input.sendFrame({
      kind: REMOTE_TUNNEL_FRAME_KIND.CREDIT,
      streamId,
      windowBytes: grant,
    });
  };

  const flushOutboundResponse = () => {
    if (finished || responseEosSent) return;
    while (outboundQueue.length > 0 && peerSendWindow > 0) {
      const next = outboundQueue[0]!;
      const sendLen = Math.min(next.byteLength, peerSendWindow, input.maxChunkBytes);
      let slice: Buffer;
      if (sendLen === next.byteLength) {
        outboundQueue.shift();
        slice = next;
      } else {
        slice = next.subarray(0, sendLen);
        outboundQueue[0] = next.subarray(sendLen);
      }
      peerSendWindow -= slice.byteLength;
      const isFinal = responseEnded && outboundQueue.length === 0;
      if (isFinal) {
        responseEosSent = true;
      }
      void input.sendFrame({
        kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
        streamId,
        payload: new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength),
        endOfStream: isFinal,
      });
      if (isFinal) {
        cleanup();
        return;
      }
    }

    if (responseEnded && outboundQueue.length === 0 && !responseEosSent) {
      responseEosSent = true;
      void input.sendFrame({
        kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
        streamId,
        payload: new Uint8Array(0),
        endOfStream: true,
      });
      cleanup();
      return;
    }

    if (responseReadStream) {
      if (peerSendWindow <= 0 && outboundQueue.length > 0) {
        responseReadStream.pause();
      } else {
        responseReadStream.resume();
      }
    }
  };

  const sanitizedHeaders = sanitizeTunnelRequestHeaders(
    input.frame.headers,
    REMOTE_TUNNEL_STREAM_KIND.HTTP,
  );
  const backendPort = Number(input.backendUrl.port || 80);
  try {
    localReq = http.request(
      {
        hostname: input.backendUrl.hostname.replace(/^\[|\]$/gu, ''),
        port: backendPort,
        method: input.method,
        path: input.pathAndQuery,
        headers: sanitizedHeaders,
        agent: false,
      },
      (res) => {
        if (finished) {
          res.destroy();
          return;
        }
        localRes = res;
        const statusCode = res.statusCode ?? 502;
        const skipDecode =
          input.method.toUpperCase() === 'HEAD'
          || statusCode === 204
          || statusCode === 304
          || (statusCode >= 100 && statusCode < 200);
        const parsedEncoding: ParsedContentEncoding = skipDecode
          ? { kind: 'none' }
          : parseResponseContentEncoding(res.headers['content-encoding']);

        if (parsedEncoding.kind === 'unsupported') {
          failStream(
            REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE,
            `Unsupported backend Content-Encoding: ${parsedEncoding.token}`,
          );
          return;
        }

        const decoding = parsedEncoding.kind === 'decode';
        const sanitizedResponseHeaders = sanitizeTunnelResponseHeaders(
          res.headers,
          statusCode,
          input.locationPolicy,
          backendPort,
        );
        const responseHeaders = decoding
          ? Object.freeze(
              sanitizedResponseHeaders.filter(
                (header) => header.name !== 'content-encoding' && header.name !== 'content-length',
              ),
            )
          : sanitizedResponseHeaders;

        res.on('error', (error) => {
          failStream(REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE, error.message);
        });
        res.on('close', () => {
          if (!finished && !res.complete) {
            failStream(
              REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE,
              'Backend HTTP response terminated prematurely',
            );
          }
        });

        const builtDecoders: Transform[] = [];
        if (decoding) {
          try {
            for (let i = parsedEncoding.encodings.length - 1; i >= 0; i -= 1) {
              const encoding = parsedEncoding.encodings[i]!;
              const decoder = createContentDecoder(encoding);
              decoder.on('error', (error) => {
                failStream(
                  REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE,
                  `Backend ${encoding} decompression failed: ${error.message}`,
                );
              });
              builtDecoders.push(decoder);
              decoderStreams.push(decoder);
            }
          } catch (error) {
            failStream(
              REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE,
              error instanceof Error ? error.message : 'Failed to initialize response decompressor',
            );
            return;
          }
        }

        void input.sendFrame({
          kind: REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD,
          streamId,
          statusCode,
          headers: responseHeaders,
          initialReceiveWindowBytes: input.windowCapBytes,
        });

        let outputStream: Readable = res;
        for (const decoder of builtDecoders) {
          outputStream.pipe(decoder);
          outputStream = decoder;
        }
        responseReadStream = outputStream;

        outputStream.on('data', (chunk: Buffer | string) => {
          if (finished) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (buf.byteLength === 0) return;
          outboundQueue.push(buf);
          flushOutboundResponse();
        });
        outputStream.on('end', () => {
          if (finished) return;
          responseEnded = true;
          flushOutboundResponse();
        });
      },
    );

    localReq.on('error', (error) => {
      failStream(REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE, error.message);
    });

    // Handle inline OPEN payload / endOfStream (e.g. GET with endOfStream=true or small POST).
    if (input.frame.payload && input.frame.payload.byteLength > 0) {
      const initialBytes = input.frame.payload;
      if (initialBytes.byteLength > peerRecvBudget) {
        failStream(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'OPEN payload exceeds receive window');
      } else {
        peerRecvBudget -= initialBytes.byteLength;
        const buf = Buffer.from(initialBytes.buffer, initialBytes.byteOffset, initialBytes.byteLength);
        localReq.write(buf, (error) => {
          if (error || finished) return;
          consumedRequestBytes += buf.byteLength;
          maybeSendRequestCredit();
        });
      }
    }
    if (!finished && input.frame.endOfStream === true) {
      requestEnded = true;
      localReq.end();
    }
  } catch (error) {
    destroyResponseStreams();
    localReq?.destroy();
    throw error;
  }

  return {
    streamId,
    onData(dataFrame) {
      if (finished || requestEnded || !localReq) return;
      const payload = dataFrame.payload ?? new Uint8Array(0);
      if (payload.byteLength > peerRecvBudget) {
        failStream(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'DATA exceeds peer receive window');
        return;
      }
      peerRecvBudget -= payload.byteLength;
      if (payload.byteLength > 0) {
        const buf = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
        localReq.write(buf, (error) => {
          if (error || finished) return;
          consumedRequestBytes += buf.byteLength;
          maybeSendRequestCredit();
        });
      }
      if (dataFrame.endOfStream === true) {
        requestEnded = true;
        localReq.end();
      }
    },
    onCredit(windowBytes) {
      if (finished) return;
      if (!Number.isSafeInteger(windowBytes) || windowBytes <= 0) {
        failStream(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'CREDIT window_bytes must be positive');
        return;
      }
      peerSendWindow = Math.min(input.windowCapBytes, peerSendWindow + windowBytes);
      flushOutboundResponse();
    },
    abort(sendResetCode, detail) {
      if (finished) return;
      cleanup();
      destroyResponseStreams();
      localReq?.destroy();
      if (sendResetCode !== undefined) {
        void input.sendFrame({
          kind: REMOTE_TUNNEL_FRAME_KIND.RESET,
          streamId,
          resetCode: sendResetCode,
          ...(detail ? { detail } : {}),
        });
      }
    },
  };
}

type OutboundWsFrameItem = {
  readonly wsOpcode: RemoteTunnelWebSocketOpcode;
  readonly wsFin: boolean;
  readonly payload: Uint8Array;
  readonly wsCloseCode?: number;
  readonly wsCloseReason?: string;
  readonly endOfStream: boolean;
};

function startWebSocketStream(input: {
  readonly frame: RemoteTunnelFrame;
  readonly pathAndQuery: string;
  readonly backendUrl: URL;
  readonly locationPolicy: NimiLocalAppTunnelLocationPolicy;
  readonly windowCapBytes: number;
  readonly lowWatermarkBytes: number;
  readonly maxChunkBytes: number;
  readonly sendFrame: (frame: RemoteTunnelFrame) => Promise<void>;
  readonly onDone: () => void;
}): ActiveProxiedStream {
  const { streamId } = input.frame;
  let finished = false;
  let upgraded = false;
  let serverCloseReceived = false;
  let clientCloseSent = false;
  let socket: Duplex | undefined;
  let upgradeReq: ClientRequest | undefined;

  let peerSendWindow = clampWindow(input.frame.initialReceiveWindowBytes, input.windowCapBytes);
  const outboundWsQueue: OutboundWsFrameItem[] = [];
  const pendingInboundFrames: RemoteTunnelFrame[] = [];

  let peerRecvBudget = input.windowCapBytes;
  let consumedInboundBytes = 0;
  let activeOutboundClientOpcode: RemoteTunnelWebSocketOpcode | null = null;
  let activeServerDataOpcode: RemoteTunnelWebSocketOpcode = REMOTE_TUNNEL_WS_OPCODE.BINARY;
  let rxBuffer: Buffer = Buffer.alloc(0);

  const cleanup = () => {
    if (finished) return;
    finished = true;
    pendingInboundFrames.length = 0;
    input.onDone();
  };

  const failStream = (resetCode: RemoteTunnelResetCode, detail?: string) => {
    if (finished) return;
    cleanup();
    socket?.destroy();
    upgradeReq?.destroy();
    void input.sendFrame({
      kind: REMOTE_TUNNEL_FRAME_KIND.RESET,
      streamId,
      resetCode,
      ...(detail ? { detail } : {}),
    });
  };

  const maybeSendInboundCredit = () => {
    if (finished || consumedInboundBytes < input.lowWatermarkBytes) return;
    const grant = Math.min(consumedInboundBytes, input.windowCapBytes - peerRecvBudget);
    if (grant <= 0) return;
    peerRecvBudget += grant;
    consumedInboundBytes -= grant;
    void input.sendFrame({
      kind: REMOTE_TUNNEL_FRAME_KIND.CREDIT,
      streamId,
      windowBytes: grant,
    });
  };

  const flushOutboundWsQueue = () => {
    if (finished) return;
    while (outboundWsQueue.length > 0) {
      const next = outboundWsQueue[0]!;
      const cost = next.payload.byteLength;
      // Control frames (PING/PONG/CLOSE) and 0-byte frames never deadlock on 0 window.
      const isControl = next.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PING
        || next.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PONG
        || next.wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE;
      if (!isControl && cost > 0 && peerSendWindow <= 0) {
        socket?.pause();
        return;
      }
      if (!isControl && cost > Math.min(peerSendWindow, input.maxChunkBytes)) {
        const sendLen = Math.min(peerSendWindow, input.maxChunkBytes);
        const slice = next.payload.subarray(0, sendLen);
        outboundWsQueue[0] = {
          ...next,
          payload: next.payload.subarray(sendLen),
        };
        peerSendWindow -= slice.byteLength;
        void input.sendFrame({
          kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
          streamId,
          payload: slice,
          wsOpcode: next.wsOpcode,
          wsFin: false,
          endOfStream: false,
        });
        continue;
      }

      outboundWsQueue.shift();
      if (!isControl && cost > 0) {
        peerSendWindow = Math.max(0, peerSendWindow - cost);
      }
      void input.sendFrame({
        kind: REMOTE_TUNNEL_FRAME_KIND.DATA,
        streamId,
        payload: next.payload,
        wsOpcode: next.wsOpcode,
        wsFin: next.wsFin,
        ...(next.wsCloseCode !== undefined ? { wsCloseCode: next.wsCloseCode } : {}),
        ...(next.wsCloseReason !== undefined ? { wsCloseReason: next.wsCloseReason } : {}),
        endOfStream: next.endOfStream,
      });
      if (next.endOfStream) {
        cleanup();
        socket?.end();
        return;
      }
    }
    if (peerSendWindow > 0) {
      socket?.resume();
    }
  };

  const acceptPeerInboundFrame = (dataFrame: RemoteTunnelFrame): boolean => {
    const payload = dataFrame.payload ?? new Uint8Array(0);
    const wsOpcode = dataFrame.wsOpcode || REMOTE_TUNNEL_WS_OPCODE.BINARY;
    const isControl = wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PING
      || wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PONG
      || wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE;
    if (isControl) {
      if (payload.byteLength > WS_CONTROL_FRAME_MAX_PAYLOAD_BYTES) {
        failStream(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, 'WebSocket control frame payload exceeds 125 bytes');
        return false;
      }
      if (!upgraded && pendingInboundFrames.length >= 128) {
        failStream(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'WebSocket pre-upgrade frame queue limit exceeded');
        return false;
      }
      return true;
    }
    if (payload.byteLength > peerRecvBudget) {
      failStream(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'WebSocket DATA exceeds receive window');
      return false;
    }
    if (!upgraded && pendingInboundFrames.length >= 128) {
      failStream(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'WebSocket pre-upgrade frame queue limit exceeded');
      return false;
    }
    peerRecvBudget -= payload.byteLength;
    return true;
  };

  const writePeerFrameToSocket = (dataFrame: RemoteTunnelFrame) => {
    if (finished || !socket || socket.destroyed) return;
    const payload = dataFrame.payload ?? new Uint8Array(0);
    const wsOpcode = dataFrame.wsOpcode || REMOTE_TUNNEL_WS_OPCODE.BINARY;
    const isControl = wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PING
      || wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PONG
      || wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE;

    const fin = isControl ? true : dataFrame.wsFin === true;
    let rfcOpcode: number;
    let framePayload: Buffer;

    if (wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE) {
      rfcOpcode = 0x8;
      framePayload = encodeWsClosePayload(dataFrame.wsCloseCode, dataFrame.wsCloseReason);
    } else if (wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PING) {
      rfcOpcode = 0x9;
      framePayload = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    } else if (wsOpcode === REMOTE_TUNNEL_WS_OPCODE.PONG) {
      rfcOpcode = 0xa;
      framePayload = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    } else {
      const isText = wsOpcode === REMOTE_TUNNEL_WS_OPCODE.TEXT;
      if (activeOutboundClientOpcode !== null) {
        rfcOpcode = 0x0; // Continuation frame
      } else {
        rfcOpcode = isText ? 0x1 : 0x2;
      }
      activeOutboundClientOpcode = fin ? null : wsOpcode;
      framePayload = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
    }

    const encoded = encodeMaskedClientWsFrame(rfcOpcode, fin, framePayload);
    if (wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE) {
      clientCloseSent = true;
    }
    socket.write(encoded, (error) => {
      if (error || finished || isControl) return;
      consumedInboundBytes += payload.byteLength;
      maybeSendInboundCredit();
    });

    if (wsOpcode === REMOTE_TUNNEL_WS_OPCODE.CLOSE || dataFrame.endOfStream === true) {
      socket.end();
    }
  };

  const consumeServerBytes = (chunk: Buffer) => {
    if (finished) return;
    rxBuffer = rxBuffer.byteLength === 0 ? chunk : Buffer.concat([rxBuffer, chunk]);
    while (!finished && rxBuffer.byteLength >= 2) {
      const parsed = tryParseUnmaskedServerWsFrame(rxBuffer);
      if (parsed.kind === 'incomplete') return;
      if (parsed.kind === 'error') {
        failStream(parsed.resetCode, parsed.detail);
        return;
      }
      rxBuffer = rxBuffer.subarray(parsed.consumedBytes);

      const { opcode, fin, payload } = parsed;
      if (opcode === 0x8) {
        serverCloseReceived = true;
        if (!clientCloseSent && socket && !socket.destroyed && !socket.writableEnded) {
          clientCloseSent = true;
          const echoPayload = payload.byteLength > 0 ? payload : Buffer.alloc(0);
          socket.write(encodeMaskedClientWsFrame(0x8, true, echoPayload));
          socket.end();
        }
        const decodedClose = decodeWsClosePayload(payload);
        outboundWsQueue.push({
          wsOpcode: REMOTE_TUNNEL_WS_OPCODE.CLOSE,
          wsFin: true,
          payload: new Uint8Array(0),
          ...(decodedClose.code !== undefined ? { wsCloseCode: decodedClose.code } : {}),
          ...(decodedClose.reason !== undefined ? { wsCloseReason: decodedClose.reason } : {}),
          endOfStream: true,
        });
        flushOutboundWsQueue();
        return;
      }
      if (opcode === 0x9) {
        outboundWsQueue.push({
          wsOpcode: REMOTE_TUNNEL_WS_OPCODE.PING,
          wsFin: true,
          payload: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
          endOfStream: false,
        });
        flushOutboundWsQueue();
        continue;
      }
      if (opcode === 0xa) {
        outboundWsQueue.push({
          wsOpcode: REMOTE_TUNNEL_WS_OPCODE.PONG,
          wsFin: true,
          payload: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
          endOfStream: false,
        });
        flushOutboundWsQueue();
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        activeServerDataOpcode = opcode === 0x1
          ? REMOTE_TUNNEL_WS_OPCODE.TEXT
          : REMOTE_TUNNEL_WS_OPCODE.BINARY;
        outboundWsQueue.push({
          wsOpcode: activeServerDataOpcode,
          wsFin: fin,
          payload: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
          endOfStream: false,
        });
        flushOutboundWsQueue();
        continue;
      }
      if (opcode === 0x0) {
        outboundWsQueue.push({
          wsOpcode: activeServerDataOpcode,
          wsFin: fin,
          payload: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
          endOfStream: false,
        });
        flushOutboundWsQueue();
        continue;
      }
      failStream(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, `unsupported WebSocket opcode 0x${opcode.toString(16)}`);
      return;
    }
  };

  const wsKey = randomBytes(16).toString('base64');
  const expectedAccept = createHash('sha1').update(wsKey + WS_GUID).digest('base64');
  const sanitizedHeaders = sanitizeTunnelRequestHeaders(
    input.frame.headers,
    REMOTE_TUNNEL_STREAM_KIND.WEBSOCKET,
  );

  const backendPort = Number(input.backendUrl.port || 80);
  try {
    upgradeReq = http.request({
      hostname: input.backendUrl.hostname.replace(/^\[|\]$/gu, ''),
      port: backendPort,
      method: 'GET',
      path: input.pathAndQuery,
      agent: false,
      headers: {
        ...sanitizedHeaders,
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': wsKey,
        'sec-websocket-version': '13',
      },
    });

    upgradeReq.on('response', (res) => {
      res.resume();
      failStream(
        REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE,
        `WebSocket upgrade rejected with HTTP ${res.statusCode ?? 0}`,
      );
    });

    upgradeReq.on('upgrade', (res, upgradedSocket, head) => {
      if (finished) {
        upgradedSocket.destroy();
        return;
      }
      const acceptHeader = typeof res.headers['sec-websocket-accept'] === 'string'
        ? res.headers['sec-websocket-accept'].trim()
        : '';
      const actualBuf = Buffer.from(acceptHeader, 'utf8');
      const expectedBuf = Buffer.from(expectedAccept, 'utf8');
      if (
        res.statusCode !== 101
        || actualBuf.byteLength !== expectedBuf.byteLength
        || !timingSafeEqual(actualBuf, expectedBuf)
      ) {
        upgradedSocket.destroy();
        failStream(REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, 'invalid WebSocket 101 handshake');
        return;
      }

      socket = upgradedSocket;
      upgraded = true;
      const responseHeaders = sanitizeTunnelResponseHeaders(
        res.headers,
        101,
        input.locationPolicy,
        backendPort,
      );
      void input.sendFrame({
        kind: REMOTE_TUNNEL_FRAME_KIND.RESPONSE_HEAD,
        streamId,
        statusCode: 101,
        headers: responseHeaders,
        initialReceiveWindowBytes: input.windowCapBytes,
      });

      while (pendingInboundFrames.length > 0 && !finished) {
        const queued = pendingInboundFrames.shift()!;
        writePeerFrameToSocket(queued);
      }

      upgradedSocket.on('data', (chunk: Buffer) => {
        consumeServerBytes(chunk);
      });
      const handleUpstreamClosedWithoutCloseFrame = () => {
        if (finished || serverCloseReceived) return;
        failStream(
          REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE,
          'upstream WebSocket closed without CLOSE frame',
        );
      };
      upgradedSocket.on('end', handleUpstreamClosedWithoutCloseFrame);
      upgradedSocket.on('close', handleUpstreamClosedWithoutCloseFrame);
      upgradedSocket.on('error', (error) => {
        failStream(REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE, error.message);
      });

      if (head && head.byteLength > 0) {
        consumeServerBytes(head);
      }
    });

    upgradeReq.on('error', (error) => {
      failStream(REMOTE_TUNNEL_RESET_CODE.BACKEND_UNAVAILABLE, error.message);
    });
    upgradeReq.end();
  } catch (error) {
    socket?.destroy();
    upgradeReq?.destroy();
    throw error;
  }

  return {
    streamId,
    onData(dataFrame) {
      if (finished) return;
      if (!acceptPeerInboundFrame(dataFrame)) return;
      if (!upgraded) {
        pendingInboundFrames.push(dataFrame);
        return;
      }
      writePeerFrameToSocket(dataFrame);
    },
    onCredit(windowBytes) {
      if (finished) return;
      if (!Number.isSafeInteger(windowBytes) || windowBytes <= 0) {
        failStream(REMOTE_TUNNEL_RESET_CODE.FLOW_CONTROL_VIOLATION, 'CREDIT window_bytes must be positive');
        return;
      }
      peerSendWindow = Math.min(input.windowCapBytes, peerSendWindow + windowBytes);
      flushOutboundWsQueue();
    },
    abort(sendResetCode, detail) {
      if (finished) return;
      cleanup();
      socket?.destroy();
      upgradeReq?.destroy();
      if (sendResetCode !== undefined) {
        void input.sendFrame({
          kind: REMOTE_TUNNEL_FRAME_KIND.RESET,
          streamId,
          resetCode: sendResetCode,
          ...(detail ? { detail } : {}),
        });
      }
    },
  };
}

function encodeMaskedClientWsFrame(opcode: number, fin: boolean, payload: Buffer): Buffer {
  const len = payload.byteLength;
  let headerLen = 2 + 4;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;

  const out = Buffer.allocUnsafe(headerLen + len);
  out[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  let offset = 2;
  if (len < 126) {
    out[1] = 0x80 | len;
  } else if (len <= 0xffff) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }
  const mask = randomBytes(4);
  mask.copy(out, offset);
  offset += 4;
  for (let i = 0; i < len; i += 1) {
    out[offset + i] = payload[i]! ^ mask[i & 3]!;
  }
  return out;
}

type ParsedServerWsFrame =
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'error'; readonly resetCode: RemoteTunnelResetCode; readonly detail: string }
  | {
      readonly kind: 'frame';
      readonly fin: boolean;
      readonly opcode: number;
      readonly payload: Buffer;
      readonly consumedBytes: number;
    };

function tryParseUnmaskedServerWsFrame(buffer: Buffer): ParsedServerWsFrame {
  if (buffer.byteLength < 2) return { kind: 'incomplete' };
  const b0 = buffer[0]!;
  const b1 = buffer[1]!;
  const fin = (b0 & 0x80) !== 0;
  const rsv = b0 & 0x70;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  if (rsv !== 0) {
    return { kind: 'error', resetCode: REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, detail: 'unexpected WebSocket RSV bits' };
  }
  if (masked) {
    return { kind: 'error', resetCode: REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, detail: 'server WebSocket frame must not be masked' };
  }

  let payloadLen = b1 & 0x7f;
  let offset = 2;
  if (payloadLen === 126) {
    if (buffer.byteLength < 4) return { kind: 'incomplete' };
    payloadLen = buffer.readUInt16BE(2);
    offset = 4;
  } else if (payloadLen === 127) {
    if (buffer.byteLength < 10) return { kind: 'incomplete' };
    const bigLen = buffer.readBigUInt64BE(2);
    if (bigLen > BigInt(TUNNEL_MAX_FRAME_PAYLOAD_BYTES)) {
      return { kind: 'error', resetCode: REMOTE_TUNNEL_RESET_CODE.PAYLOAD_TOO_LARGE, detail: 'WebSocket frame exceeds max payload size' };
    }
    payloadLen = Number(bigLen);
    offset = 10;
  }
  if (payloadLen > TUNNEL_MAX_FRAME_PAYLOAD_BYTES) {
    return { kind: 'error', resetCode: REMOTE_TUNNEL_RESET_CODE.PAYLOAD_TOO_LARGE, detail: 'WebSocket frame exceeds max payload size' };
  }
  if ((opcode & 0x08) !== 0) {
    if (!fin) {
      return { kind: 'error', resetCode: REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, detail: 'WebSocket control frame must not be fragmented' };
    }
    if (payloadLen > WS_CONTROL_FRAME_MAX_PAYLOAD_BYTES) {
      return { kind: 'error', resetCode: REMOTE_TUNNEL_RESET_CODE.PROTOCOL_ERROR, detail: 'WebSocket control frame payload exceeds 125 bytes' };
    }
  }
  if (buffer.byteLength < offset + payloadLen) {
    return { kind: 'incomplete' };
  }
  const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
  return {
    kind: 'frame',
    fin,
    opcode,
    payload,
    consumedBytes: offset + payloadLen,
  };
}

function encodeWsClosePayload(code?: number, reason?: string): Buffer {
  if (code === undefined || code === 0) return Buffer.alloc(0);
  const reasonBuf = reason ? Buffer.from(reason, 'utf8').subarray(0, 123) : Buffer.alloc(0);
  const out = Buffer.allocUnsafe(2 + reasonBuf.byteLength);
  out.writeUInt16BE(code & 0xffff, 0);
  reasonBuf.copy(out, 2);
  return out;
}

function decodeWsClosePayload(payload: Buffer): { readonly code?: number; readonly reason?: string } {
  if (payload.byteLength < 2) return {};
  const code = payload.readUInt16BE(0);
  const reason = payload.byteLength > 2 ? payload.subarray(2).toString('utf8') : undefined;
  return { code, ...(reason ? { reason } : {}) };
}

function parseLoopbackBaseUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid tunnel proxy baseUrl: ${raw}`);
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('Local app tunnel proxy baseUrl must use http://');
  }
  const host = parsed.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error('Local app tunnel proxy baseUrl must target numeric loopback (127.0.0.1 or ::1)');
  }
  return parsed;
}

function clampWindow(requested: number | undefined, cap: number): number {
  if (!Number.isSafeInteger(requested) || !requested || requested <= 0) {
    return cap;
  }
  return Math.min(requested, cap);
}

function validatePositiveBound(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value;
}

// === Generated proto3 wire codec for nimi.runtime.v1.RemoteTunnelFrame ===

export function encodeRemoteTunnelFrame(frame: RemoteTunnelFrame): Uint8Array {
  return GeneratedRemoteTunnelFrame.toBinary(
    GeneratedRemoteTunnelFrame.create({
      kind: frame.kind,
      streamId: frame.streamId,
      ...(frame.streamKind !== undefined ? { streamKind: frame.streamKind } : {}),
      ...(frame.method !== undefined ? { method: frame.method } : {}),
      ...(frame.pathAndQuery !== undefined ? { pathAndQuery: frame.pathAndQuery } : {}),
      ...(frame.headers !== undefined
        ? { headers: frame.headers.map((header) => ({ name: header.name, value: header.value })) }
        : {}),
      ...(frame.initialReceiveWindowBytes !== undefined
        ? { initialReceiveWindowBytes: frame.initialReceiveWindowBytes }
        : {}),
      ...(frame.statusCode !== undefined ? { statusCode: frame.statusCode } : {}),
      ...(frame.payload !== undefined ? { payload: frame.payload } : {}),
      ...(frame.endOfStream !== undefined ? { endOfStream: frame.endOfStream } : {}),
      ...(frame.windowBytes !== undefined ? { windowBytes: frame.windowBytes } : {}),
      ...(frame.wsOpcode !== undefined ? { wsOpcode: frame.wsOpcode } : {}),
      ...(frame.wsFin !== undefined ? { wsFin: frame.wsFin } : {}),
      ...(frame.wsCloseCode !== undefined ? { wsCloseCode: frame.wsCloseCode } : {}),
      ...(frame.wsCloseReason !== undefined ? { wsCloseReason: frame.wsCloseReason } : {}),
      ...(frame.resetCode !== undefined ? { resetCode: frame.resetCode } : {}),
      ...(frame.detail !== undefined ? { detail: frame.detail } : {}),
      ...(frame.lastStreamId !== undefined ? { lastStreamId: frame.lastStreamId } : {}),
    }),
  );
}

export function decodeRemoteTunnelFrame(bytes: Uint8Array): RemoteTunnelFrame {
  return GeneratedRemoteTunnelFrame.fromBinary(bytes, { readUnknownField: false });
}

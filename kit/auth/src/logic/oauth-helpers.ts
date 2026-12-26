import { authMessage } from './auth-copy.js';
import { readBundledEnv } from '@nimiplatform/kit/core/shell-mode';

export const readEnv = readBundledEnv;

// ---------------------------------------------------------------------------
// OAuth helpers — extracted from Desktop auth-helpers.ts (common parts)
// ---------------------------------------------------------------------------

export const DESKTOP_CALLBACK_TIMEOUT_MS = 300_000;
export const DESKTOP_CALLBACK_PATH = '/oauth/callback';
const DESKTOP_CALLBACK_STATE_PREFIX = 'desktop';
const DESKTOP_CALLBACK_STATE_VERSION = 'v1';
const DESKTOP_CALLBACK_PORT_MIN = 1024;
// Keep browser callbacks below the OS dynamic-port range. On Windows, Hyper-V
// and container networking reserve rotating blocks from the default dynamic
// range (49152-65535); selecting there can produce a URL whose listener was
// rejected before the browser follows the Realm redirect.
const DESKTOP_CALLBACK_PORT_MAX = 49151;

function envFlagEnabled(value: string | undefined): boolean {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function shouldIncludeDebugAuthErrorDetails(): boolean {
  return envFlagEnabled(readEnv('VITE_NIMI_DEBUG_BOOT'));
}

function readRawAuthErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const body = (error as { body?: unknown }).body;
    if (body && typeof body === 'object') {
      const bodyMessage = (body as { message?: unknown }).message;
      if (typeof bodyMessage === 'string' && bodyMessage.trim()) {
        return bodyMessage.trim();
      }
    }
  }

  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }

  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }

  return '';
}

function withDebugAuthErrorDetails(message: string, error: unknown): string {
  if (!shouldIncludeDebugAuthErrorDetails()) {
    return message;
  }
  const rawMessage = readRawAuthErrorMessage(error);
  if (!rawMessage) {
    return message;
  }
  if (message.includes(rawMessage)) {
    return message;
  }
  return `${message} [debug: ${rawMessage}]`;
}

// ---------------------------------------------------------------------------
// URL / loopback helpers
// ---------------------------------------------------------------------------

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1';
}

export function normalizeLoopbackCallbackUrl(rawUrl: string): string | null {
  const normalized = String(rawUrl || '').trim();
  if (!normalized) {
    return null;
  }

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' || !isLoopbackHost(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Desktop callback helpers
// ---------------------------------------------------------------------------

function requireSecureCrypto(): Crypto {
  if (typeof globalThis.crypto === 'undefined') {
    throw new Error('Secure random generator is unavailable');
  }
  return globalThis.crypto;
}

function createSecureOpaqueToken(prefix: string): string {
  const secureCrypto = requireSecureCrypto();
  if (typeof secureCrypto.randomUUID === 'function') {
    return `${prefix}-${secureCrypto.randomUUID().replace(/-/g, '')}`;
  }
  const bytes = new Uint8Array(16);
  secureCrypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${suffix}`;
}

function createSecureRandomUint32(): number {
  const secureCrypto = requireSecureCrypto();
  const values = new Uint32Array(1);
  secureCrypto.getRandomValues(values);
  return values[0] ?? 0;
}

function createUniformRandomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error('maxExclusive must be a positive integer');
  }
  const maxUint32 = 0x1_0000_0000;
  const limit = maxUint32 - (maxUint32 % maxExclusive);
  let candidate = createSecureRandomUint32();
  while (candidate >= limit) {
    candidate = createSecureRandomUint32();
  }
  return candidate % maxExclusive;
}

function normalizeFlowKind(flowKind: string | undefined): string {
  const normalized = String(flowKind || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'desktop-callback';
}

type ParsedDesktopCallbackState = {
  flowKind: string;
  issuedAtMs: number;
  nonce: string;
};

function parseDesktopCallbackState(state: string): ParsedDesktopCallbackState | null {
  const normalized = String(state || '').trim();
  const parts = normalized.split(':');
  if (parts.length !== 5) {
    return null;
  }
  const [prefix, version, flowKind, issuedAtRaw, nonce] = parts;
  if (
    prefix !== DESKTOP_CALLBACK_STATE_PREFIX
    || version !== DESKTOP_CALLBACK_STATE_VERSION
    || !flowKind
    || !issuedAtRaw
    || !nonce
  ) {
    return null;
  }
  const issuedAtMs = Number.parseInt(issuedAtRaw, 36);
  if (!Number.isFinite(issuedAtMs) || issuedAtMs <= 0) {
    return null;
  }
  return {
    flowKind,
    issuedAtMs,
    nonce,
  };
}

export function createDesktopCallbackState(flowKind?: string): string {
  const normalizedFlowKind = normalizeFlowKind(flowKind);
  const issuedAt = Date.now().toString(36);
  const nonce = createSecureOpaqueToken('nonce');
  return [
    DESKTOP_CALLBACK_STATE_PREFIX,
    DESKTOP_CALLBACK_STATE_VERSION,
    normalizedFlowKind,
    issuedAt,
    nonce,
  ].join(':');
}

export function validateDesktopCallbackState(input: {
  expectedState: string;
  actualState: string;
  flowKind?: string;
  maxAgeMs?: number;
  nowMs?: number;
}): boolean {
  const expectedState = String(input.expectedState || '').trim();
  const actualState = String(input.actualState || '').trim();
  if (!expectedState || !actualState || !constantTimeEquals(expectedState, actualState)) {
    return false;
  }
  const parsed = parseDesktopCallbackState(actualState);
  if (!parsed) {
    return false;
  }
  if (parsed.flowKind !== normalizeFlowKind(input.flowKind)) {
    return false;
  }
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now();
  const maxAgeMs = Number.isFinite(input.maxAgeMs) ? Number(input.maxAgeMs) : DESKTOP_CALLBACK_TIMEOUT_MS;
  const ageMs = nowMs - parsed.issuedAtMs;
  return ageMs >= 0 && ageMs <= maxAgeMs;
}

function constantTimeEquals(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let diff = leftBytes.length ^ rightBytes.length;
  const maxLength = Math.max(leftBytes.length, rightBytes.length);
  for (let index = 0; index < maxLength; index += 1) {
    diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return diff === 0;
}

export function createDesktopCallbackRedirectUri(): string {
  const span = DESKTOP_CALLBACK_PORT_MAX - DESKTOP_CALLBACK_PORT_MIN + 1;
  const port = DESKTOP_CALLBACK_PORT_MIN + createUniformRandomInt(span);
  return `http://127.0.0.1:${port}${DESKTOP_CALLBACK_PATH}`;
}

// ---------------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------------

export function toErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null) {
    const body = (error as { body?: unknown }).body;
    if (body && typeof body === 'object') {
      const bodyMessage = (body as { message?: unknown }).message;
      if (typeof bodyMessage === 'string' && bodyMessage.trim().length > 0) {
        return withDebugAuthErrorDetails(localizeAuthError(bodyMessage), error);
      }
    }
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    return withDebugAuthErrorDetails(localizeAuthError(error.message), error);
  }

  return fallback;
}

export function toAuthUiErrorMessage(error: unknown, fallback: string): string {
  return matchedAuthError(readRawAuthErrorMessage(error)) ?? fallback;
}

export function localizeAuthError(message: string): string {
  return matchedAuthError(message) ?? authMessage('authFailed');
}

function matchedAuthError(message: string): string | undefined {
  const lowered = message.toLowerCase();

  if (lowered === 'origin is not allowed by cors') return authMessage('signInOriginDenied');
  if (lowered.includes('invalid email or password') || lowered.includes('invalid credentials') || lowered.includes('unauthorized')) {
    return authMessage('invalidCredentials');
  }
  if (lowered.includes('blocked') || lowered.includes('disabled') || lowered.includes('banned')) {
    return authMessage('disabled');
  }
  if (lowered.includes('invalid or expired code') || lowered.includes('invalid code') || lowered.includes('wrong code') || lowered.includes('code expired')) {
    return authMessage('invalidCode');
  }
  if (lowered.includes('this email is not registered') || lowered.includes('not found') || lowered.includes('does not exist') || lowered.includes('no user')) {
    return authMessage('unknownEmail');
  }
  if (lowered.includes('invalid email') || lowered.includes('email format')) {
    return authMessage('invalidEmail');
  }
  if (lowered.includes('api not initialized') || lowered.includes('app is still starting')) {
    return authMessage('starting');
  }
  if (lowered.includes('password is too weak') || lowered.includes('password too weak') || lowered.includes('password strength')) {
    return authMessage('weakPassword');
  }
  if (lowered.includes('rate limit') || lowered.includes('too many requests') || lowered.includes('too many authentication requests')) {
    return authMessage('rateLimited');
  }
  if (lowered.includes('server error') || lowered.includes('500')) {
    return authMessage('serverError');
  }

  if (lowered.includes('failed to load google identity services script')) return authMessage('googleScriptLoadFailed');
  if (lowered.includes('window is undefined')) return authMessage('googleInitFailed');
  return undefined;
}

export function toDesktopBrowserAuthErrorMessage(error: unknown): string {
  const rawMessage = readRawAuthErrorMessage(error).toLowerCase();
  if (
    rawMessage.includes('runtime account login could not start')
    || rawMessage.includes('runtime account service')
    || rawMessage.includes('runtime account bootstrap')
    || rawMessage.includes('electron-runtime-endpoint-unavailable')
    || rawMessage.includes('external-daemon-required')
    || rawMessage.includes('sdk_platform_client_not_ready')
    || rawMessage.includes('configure_desktop_nimi_client_session')
  ) {
    return authMessage('runtimeUnavailable');
  }

  if (rawMessage.includes('timeout') || rawMessage.includes('timed out')) return authMessage('browserTimeout');
  return toErrorMessage(error, authMessage('browserFailed'));
}

export function getUserDisplayLabel(user: Record<string, unknown> | null, fallback: string): string {
  if (!user) {
    return fallback;
  }

  const candidates = ['email', 'username', 'name', 'displayName', 'id'];
  for (const key of candidates) {
    const value = user[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }

  return fallback;
}

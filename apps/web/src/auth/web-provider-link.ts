import i18n from 'i18next';
import {
  NIMI_REALM_OAUTH_PROVIDER,
  linkNimiRealmOAuth,
  loginNimiRealmOAuth,
  type NimiRealmOAuthLoginResult,
} from '@nimiplatform/sdk/realm';
import { getGoogleClientId, type WebAccountAuthAdapter, type WebAccountAuthAlternatives } from '@nimiplatform/kit/auth';
import { ReasonCode, createNimiError } from '@nimiplatform/sdk/types';
import { BROWSER_SESSION_RESPONSE, runWebBrowserSessionLogin, createWebBrowserRealm } from './browser-realm.js';
import { accountReturnTo } from './account-center-model.js';
import { readValidatedOauthNext } from './oauth-continuation.js';

function oauthMessage(key: string, fallback: string, options?: Record<string, string>): string {
  if (i18n.isInitialized) {
    const translated = i18n.t(key, options);
    if (translated && translated !== key) return translated;
  }
  return options?.error ? fallback.replace('{{error}}', options.error) : fallback;
}

export function getWebGoogleClientId(): string {
  return import.meta.env?.VITE_NIMI_GOOGLE_CLIENT_ID?.trim()
    || import.meta.env?.VITE_GOOGLE_CLIENT_ID?.trim()
    || getGoogleClientId();
}

export function getWebTikTokClientId(): string {
  return import.meta.env?.VITE_NIMI_TIKTOK_CLIENT_ID?.trim() || '';
}

export function resolveWebAuthAlternatives(adapter: WebAccountAuthAdapter, comingSoon: string): WebAccountAuthAlternatives {
  return {
    googleDisabledReason: adapter.googleClientId ? undefined : comingSoon,
    tikTokDisabledReason: getWebTikTokClientId() ? undefined : comingSoon,
  };
}

const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TIKTOK_SCOPE = 'user.info.basic';
const PENDING_LINK_KEY = 'nimi.web.account-provider-oauth.v1';
const PENDING_LINK_MAX_AGE_MS = 10 * 60 * 1000;

type PendingProviderLink = {
  expectedAccountId?: string;
  provider: 'TIKTOK';
  mode: 'login' | 'link';
  state: string;
  codeVerifier: string;
  redirectUri: string;
  issuedAt: number;
  oauthNext?: string;
  returnTo?: string;
  lang?: string;
};

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomValue(byteLength: number): string {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error(oauthMessage('Account.cryptoRandomUnavailable', 'Secure random generation is unavailable in this browser.'));
  }
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function codeChallenge(verifier: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error(oauthMessage('Account.pkceUnavailable', 'This browser does not support secure PKCE S256.'));
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

async function beginTikTokAccountOAuth(mode: PendingProviderLink['mode'], search = '', expectedAccountId?: string): Promise<void> {
  const clientId = getWebTikTokClientId();
  if (!clientId) {
    throw new Error(oauthMessage('Account.tiktokNotConfigured', 'TikTok sign-in is not currently configured.'));
  }
  const params = new URLSearchParams(search);
  const oauthNext = readValidatedOauthNext(search);
  const lang = params.get('lang');
  const pending: PendingProviderLink = {
    provider: 'TIKTOK',
    mode,
    ...(expectedAccountId ? { expectedAccountId } : {}),
    state: randomValue(24),
    codeVerifier: randomValue(32),
    redirectUri: new URL('/account/oauth/callback', window.location.origin).toString(),
    issuedAt: Date.now(),
    ...(mode === 'login' && oauthNext ? { oauthNext } : {}),
    ...(mode === 'login' && !oauthNext ? { returnTo: accountReturnTo(search) } : {}),
    ...(lang === 'zh' || lang === 'en' ? { lang } : {}),
  };
  window.sessionStorage.setItem(PENDING_LINK_KEY, JSON.stringify(pending));
  const authorize = new URL(TIKTOK_AUTHORIZE_URL);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_key', clientId);
  authorize.searchParams.set('client_id', clientId);
  authorize.searchParams.set('redirect_uri', pending.redirectUri);
  authorize.searchParams.set('scope', TIKTOK_SCOPE);
  authorize.searchParams.set('state', pending.state);
  authorize.searchParams.set('code_challenge', await codeChallenge(pending.codeVerifier));
  authorize.searchParams.set('code_challenge_method', 'S256');
  window.location.assign(authorize.toString());
}

export function beginTikTokAccountLogin(search: string): Promise<void> {
  return beginTikTokAccountOAuth('login', search);
}

export function beginTikTokAccountLink(expectedAccountId: string): Promise<void> {
  return beginTikTokAccountOAuth('link', '', expectedAccountId);
}

function consumePendingProviderLink(): PendingProviderLink {
  const raw = window.sessionStorage.getItem(PENDING_LINK_KEY);
  window.sessionStorage.removeItem(PENDING_LINK_KEY);
  if (!raw) throw new Error(oauthMessage('Account.oauthStateMissing', 'The OAuth link session is missing or has already been used.'));
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error(oauthMessage('Account.oauthStateInvalid', 'The OAuth link session is invalid.')); }
  if (!parsed || typeof parsed !== 'object') throw new Error(oauthMessage('Account.oauthStateInvalid', 'The OAuth link session is invalid.'));
  const record = parsed as Partial<PendingProviderLink>;
  if (
    record.provider !== 'TIKTOK'
    || (record.mode !== 'login' && record.mode !== 'link')
    || typeof record.state !== 'string'
    || typeof record.codeVerifier !== 'string'
    || record.redirectUri !== new URL('/account/oauth/callback', window.location.origin).toString()
    || typeof record.issuedAt !== 'number'
    || Date.now() - record.issuedAt < 0
    || Date.now() - record.issuedAt > PENDING_LINK_MAX_AGE_MS
  ) throw new Error(oauthMessage('Account.oauthStateExpired', 'The OAuth link session has expired. Please try again.'));
  if (record.oauthNext !== undefined) {
    const validated = typeof record.oauthNext === 'string'
      ? readValidatedOauthNext(`?oauth_next=${encodeURIComponent(record.oauthNext)}`)
      : null;
    if (!validated || validated !== record.oauthNext) {
      throw new Error(oauthMessage('Account.oauthContinuationExpired', 'This authorization request has expired. Please start again.'));
    }
  }
  return record as PendingProviderLink;
}

// This callback consumes only a third-party provider code for Realm account
// linking. Desktop authorization codes remain exclusive to RuntimeAccountService.
export type CompletedTikTokAccountOAuth = {
  mode: PendingProviderLink['mode'];
  oauthNext?: string;
  returnTo?: string;
  lang?: string;
  loginResult?: NimiRealmOAuthLoginResult;
};

function browserSessionContractError(message: string): Error {
  return createNimiError({
    message,
    reasonCode: ReasonCode.SDK_REALM_AUTH_RESPONSE_INVALID,
    actionHint: 'check_realm_auth_response',
    source: 'sdk',
  });
}

export async function completeTikTokAccountOAuth(search: string, invalidAccountMessage = 'Could not confirm the account to link. Please try again.'): Promise<CompletedTikTokAccountOAuth> {
  const pending = consumePendingProviderLink();
  const query = new URLSearchParams(search);
  const error = String(query.get('error') || '').trim();
  if (error) {
    throw new Error(oauthMessage('Account.oauthAuthFailedPrefix', 'TikTok authorization failed: {{error}}', { error }));
  }
  if (String(query.get('state') || '').trim() !== pending.state) {
    throw new Error(oauthMessage('Account.oauthStateMismatch', 'OAuth state mismatch. Please start again.'));
  }
  const code = String(query.get('code') || '').trim();
  if (!code) {
    throw new Error(oauthMessage('Account.oauthCodeMissing', 'TikTok did not return an authorization code.'));
  }
  const input = {
    provider: NIMI_REALM_OAUTH_PROVIDER.TIKTOK,
    code,
    codeVerifier: pending.codeVerifier,
    redirectUri: pending.redirectUri,
  } as const;
  if (pending.mode === 'link') {
    if (typeof pending.expectedAccountId !== 'string' || !pending.expectedAccountId) throw new Error(invalidAccountMessage);
    await linkNimiRealmOAuth(createWebBrowserRealm('', pending.expectedAccountId), { ...input, expectedAccountId: pending.expectedAccountId });
    return { mode: pending.mode };
  }
  const loginResult = await runWebBrowserSessionLogin(async realm => {
    const result = await loginNimiRealmOAuth(realm, input, BROWSER_SESSION_RESPONSE);
    if (result.tokens != null) {
      throw browserSessionContractError(
        oauthMessage('Account.bearerForbidden', 'The sign-in service returned an unexpected response. Please try again later or contact support.'),
      );
    }
    return result;
  }, '');
  return { mode: pending.mode, oauthNext: pending.oauthNext, returnTo: pending.returnTo, lang: pending.lang, loginResult };
}

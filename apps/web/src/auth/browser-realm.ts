import { Realm, createRealmFetchTransport, type NimiRealmOAuthLoginResult } from '@nimiplatform/sdk/realm';
import type { CoreUnaryRequest } from '@nimiplatform/sdk/types';
import { isSecureBrowserSessionOrigin, readValidatedOauthNext } from './oauth-continuation.js';
import { createBrowserSessionReader, createBrowserSessionRenewal } from './browser-session-reader.js';

export const BROWSER_SESSION_RESPONSE = Object.freeze({
  metadata: Object.freeze({ 'x-nimi-auth-response': 'browser-session' }),
});

function realmOrigin(search: string): string {
  const continuation = readValidatedOauthNext(search);
  if (continuation) return new URL(continuation).origin;
  const configured = String(import.meta.env.VITE_NIMI_REALM_BASE_URL || '').trim();
  return accountApiOrigin(window.location.origin, configured, import.meta.env.DEV);
}

export function accountApiOrigin(pageOrigin: string, configured: string, development: boolean): string {
  const target = new URL(configured || pageOrigin);
  if (!isSecureBrowserSessionOrigin(target)) throw new Error('Realm origin is not admitted.');
  // Account Web's loopback dev server already proxies /api. Keep remote HTTPS
  // sessions first-party without changing the origin admitted for OAuth above.
  if (development && target.protocol === 'https:') {
    const page = new URL(pageOrigin);
    if (page.protocol === 'http:' && isSecureBrowserSessionOrigin(page)) return page.origin;
  }
  return target.origin;
}

export function webRealmOrigin(): string {
  return realmOrigin(window.location.search);
}

// A cross-tab notification only requests a fresh Realm account read.
const accountChannel = 'nimi:browser-session';
function announceSessionChange() {
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel(accountChannel);
  channel.postMessage('changed');
  channel.close();
}

export function onBrowserSessionChange(refresh: () => void) {
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(accountChannel) : null;
  if (channel) channel.onmessage = refresh;
  const show = (event: PageTransitionEvent) => {
    if (event.persisted) refresh();
  };
  window.addEventListener('pageshow', show);
  return () => {
    channel?.close();
    window.removeEventListener('pageshow', show);
  };
}

function browserTransport(search: string, expectedAccountId?: string) {
  return createRealmFetchTransport({
    baseUrl: realmOrigin(search),
    credentials: 'include',
    ...(expectedAccountId !== undefined && { headers: { 'x-nimi-expected-account-id': expectedAccountId } }),
  });
}

// @nimi-authority: rule.nimi.sdks.realm-consumer.r046
export function createWebBrowserRealm(search = window.location.search, expectedAccountId?: string): Realm {
  return new Realm({ transport: browserTransport(search, expectedAccountId) });
}

export async function logoutWebBrowserSession(expectedAccountId: string): Promise<void> {
  const search = window.location.search;
  const logout = () => createWebBrowserRealm(search, expectedAccountId).auth.logout({ path: {}, body: {} });
  if (navigator.locks) await navigator.locks.request('nimi:browser-session:' + realmOrigin(search), logout);
  else await logout();
  announceSessionChange();
}

// Only the page showing the account that initiated a request may act on its
// rejection. Never forward a response or a deletion receipt between tabs.
const accountErrors = new Set<(owner: string, reason: unknown) => void>();

export function onWebAccountError(owner: string, observe: (reason: unknown) => void) {
  const handle = (expectedAccountId: string, reason: unknown) => {
    if (owner === expectedAccountId) observe(reason);
  };
  accountErrors.add(handle);
  return () => { accountErrors.delete(handle); };
}

export function createWebAccountRealm(expectedAccountId: string): Realm {
  const transport = browserTransport(window.location.search, expectedAccountId);
  return new Realm({
    transport: {
      ...transport,
      async unary<Response, Body>(request: CoreUnaryRequest<Body>) {
        try {
          return await transport.unary<Response, Body>(request);
        } catch (error) {
          for (const observe of accountErrors) observe(expectedAccountId, error);
          throw error;
        }
      },
    },
  });
}

type BrowserAccount = Awaited<ReturnType<Realm['me']>>;
const accountReaders = new Map<string, () => Promise<BrowserAccount>>();

function browserSessionRenewal(origin: string, realm: Realm, expectedAccountId?: string) {
  return createBrowserSessionRenewal({
    storage: {
      getItem: (key) => window.localStorage.getItem(key),
      setItem: (key, value) => window.localStorage.setItem(key, value),
      removeItem: (key) => window.localStorage.removeItem(key),
    },
    key: `nimi:browser-session-renewal:${origin}`,
    renew: async (attemptId, signal) => {
      await realm.generated.refreshBrowserSession({
        path: {}, headers: {
          ...BROWSER_SESSION_RESPONSE.metadata,
          'idempotency-key': attemptId,
          ...(expectedAccountId && { 'x-nimi-expected-account-id': expectedAccountId }),
        },
      }, { signal });
    },
  });
}

// Keep cookie replacement and marker completion in the same existing lock as
// refresh, so a late confirmation cannot clear another tab's uncertain rotation.
// @nimi-authority: rule.nimi.sdks.realm-consumer.r046
export async function runWebBrowserSessionLogin<T extends NimiRealmOAuthLoginResult | void>(
  authenticate: (realm: Realm) => Promise<T>,
  search = window.location.search,
  onConfirmed?: (account: BrowserAccount) => void,
): Promise<T> {
  const realm = createWebBrowserRealm(search);
  const origin = realmOrigin(search);
  const login = async () => {
    const result = await authenticate(realm);
    if (!result || result.loginState === 'ok' || result.loginState === 'needs_onboarding') {
      const account = await browserSessionRenewal(origin, realm).confirmLogin(() => realm.account.getMe({ path: {} }));
      // A same-tab login may be the last account read before access expires.
      // Keep any pending read for the previous login out of the new session.
      accountReaders.set(origin, createAccountReader(origin, realm, account.id));
      announceSessionChange();
      onConfirmed?.(account);
    }
    return result;
  };
  if (!navigator.locks) return login();
  return navigator.locks.request(`nimi:browser-session:${origin}`, login);
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005c
export function readWebBrowserAccount() {
  const origin = webRealmOrigin();
  let read = accountReaders.get(origin);
  if (!read) {
    read = createAccountReader(origin, createWebBrowserRealm());
    accountReaders.set(origin, read);
  }
  return read();
}

function createAccountReader(origin: string, realm: Realm, currentAccountId?: string) {
  return createBrowserSessionReader<BrowserAccount>({
    read: async () => {
      let hint: string | undefined;
      try {
        const account = await realm.account.getMe({ path: {} }, {
          responseMetadataObserver: (metadata) => { hint = metadata['x-nimi-browser-session']; },
        });
        currentAccountId = account.id;
        return { account };
      } catch (error) {
        return { error, noRefreshCookie: hint === 'no-refresh' };
      }
    },
    renew: () => browserSessionRenewal(origin, realm, currentAccountId).renew(),
    exclusive: (work, originalError) => {
      // Without an origin-wide lock, require ordinary sign-in instead of racing
      // rotation against another tab. No credentials are read into JavaScript.
      if (!navigator.locks) return Promise.reject(originalError);
      return navigator.locks.request(`nimi:browser-session:${origin}`, work);
    },
  });
}

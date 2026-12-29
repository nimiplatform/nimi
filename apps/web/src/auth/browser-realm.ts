import { Realm, createRealmFetchTransport, isNimiRealmExpectedAnonymousSessionError, type NimiRealmOAuthLoginResult } from '@nimiplatform/sdk/realm';
import { asNimiError, type CoreUnaryRequest } from '@nimiplatform/sdk/types';
import { isSecureBrowserSessionOrigin, readValidatedOauthNext } from './oauth-continuation.js';
import { createBrowserSessionReader, createBrowserSessionRenewal, isTransientSessionStatus } from './browser-session-reader.js';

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

export function isWebSessionAnonymous(reason: unknown): boolean {
  if (!isNimiRealmExpectedAnonymousSessionError(reason)) return false;
  return !isTransientSessionStatus(asNimiError(reason).details?.status);
}

// A cross-tab notification only requests a fresh Realm account read.
const accountChannel = 'nimi:browser-session';
let sessionRevision = 0;
export function webBrowserSessionRevision() {
  return sessionRevision;
}

function announceSessionChange() {
  sessionRevision += 1;
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel(accountChannel);
  channel.postMessage('changed');
  channel.close();
}

export function onBrowserSessionChange(refresh: () => void) {
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(accountChannel) : null;
  const changed = () => {
    sessionRevision += 1;
    // The previous login may still have a getMe request in flight.
    accountReaders.delete(webRealmOrigin());
    refresh();
  };
  if (channel) channel.onmessage = changed;
  const show = (event: PageTransitionEvent) => {
    if (event.persisted) changed();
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

function withBrowserSessionLock<T>(origin: string, work: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return work();
  return navigator.locks.request(`nimi:browser-session:${origin}`, work);
}

// Apply the result under the same lock as login and renewal. Only notify
// other tabs if Realm confirmed that this browser's session ended.
export function runWebBrowserSessionChange<T>(owner: string, work: () => Promise<T>, apply: (result: T) => boolean) {
  const origin = webRealmOrigin();
  const { isCurrent } = captureWebAccount(owner);
  return withBrowserSessionLock(origin, async () => {
    if (!isCurrent()) throw new DOMException('The login changed.', 'AbortError');
    const result = await work();
    if (!isCurrent()) throw new DOMException('The login changed.', 'AbortError');
    if (!apply(result)) return;
    accountReaders.delete(origin);
    announceSessionChange();
  });
}

export function logoutWebBrowserSession(expectedAccountId: string, onConfirmed?: () => void): Promise<void> {
  const realm = createWebBrowserRealm(window.location.search, expectedAccountId);
  return runWebBrowserSessionChange(expectedAccountId, () => realm.auth.logout({ path: {}, body: {} }), () => {
    onConfirmed?.();
    return true;
  });
}

// Only the page showing the account that initiated a request may act on its
// rejection. Never forward a response or a deletion receipt between tabs.
const accountErrors = new Set<{ owner: string; observe: (reason: unknown) => void }>();

export function onWebAccountError(owner: string, observe: (reason: unknown) => void) {
  const handle = { owner, observe };
  accountErrors.add(handle);
  return () => { accountErrors.delete(handle); };
}

export function captureWebAccount(owner: string) {
  const revision = sessionRevision;
  const listeners = [...accountErrors].filter(listener => listener.owner === owner);
  const report = (reason: unknown) => {
    if (revision !== sessionRevision) return;
    for (const listener of listeners) {
      if (accountErrors.has(listener)) listener.observe(reason);
    }
  };
  // Fresh account selection runs on the sign-in page with no account listener.
  const isCurrent = () => revision === sessionRevision
    && (!listeners.length || listeners.some(listener => accountErrors.has(listener)));
  return { report, isCurrent };
}

export function createWebAccountRealm(expectedAccountId: string): Realm {
  const transport = browserTransport(window.location.search, expectedAccountId);
  return new Realm({
    transport: {
      ...transport,
      async unary<Response, Body>(request: CoreUnaryRequest<Body>) {
        const { report } = captureWebAccount(expectedAccountId);
        try {
          return await transport.unary<Response, Body>(request);
        } catch (error) {
          report(error);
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
  return withBrowserSessionLock(origin, login);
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
      return withBrowserSessionLock(origin, work);
    },
  });
}

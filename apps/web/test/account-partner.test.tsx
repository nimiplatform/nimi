// @vitest-environment-options {"url":"https://nimi.ai/account"}
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RemoteSourceAccessState } from '@nimiplatform/sdk/runtime/wire-types';
import type { RealmModel } from '@nimiplatform/sdk/realm';
import { createNimiError } from '@nimiplatform/sdk/types';
import { NimiThemeProvider, TooltipProvider } from '@nimiplatform/kit/ui';
import { AccountRoutes } from '../src/account-router.js';
import { AccountManagementPage } from '../src/auth/account-management-page.js';
import { getAccountTerminationIntent } from '../src/auth/account-terminal-state.js';
import { readWebBrowserAccount, runWebBrowserSessionLogin, webRealmOrigin } from '../src/auth/browser-realm.js';
import { initializeWebAccountI18n } from '../src/auth/i18n.js';
import '../src/auth/account-partner.js';

const api = vi.hoisted(() => ({
  authorize: vi.fn(), connect: vi.fn(), close: vi.fn(), end: vi.fn(async () => {}), ask: vi.fn(),
  inventory: vi.fn(),
  currentAccount: vi.fn(),
  accountFetch: vi.fn(),
  getRuntimeClientSource: vi.fn(),
  accountId: 'alice', binding: 'pc-1' as string | null, paused: false, getMyPrimaryRuntime: vi.fn(),
}));

vi.mock('@nimiplatform/sdk/realm/runtime-client', async load => ({
  ...await load<typeof import('@nimiplatform/sdk/realm/runtime-client')>(),
  authorizeRuntimeClientAppInline: api.authorize,
}));
vi.mock('@nimiplatform/sdk/runtime/remote', () => ({ connectRemoteRuntime: api.connect }));
vi.mock('@nimiplatform/sdk/realm', async load => ({
  ...await load<typeof import('@nimiplatform/sdk/realm')>(),
  fetchNimiRealmPendingFriendRequests: async () => ({ total: 0 }),
}));
vi.mock('../src/auth/web-account-adapter.js', () => ({
  createWebAccountAuthAdapter: () => ({}),
  loadWebCurrentAccount: api.currentAccount,
}));
vi.mock('../src/auth/browser-realm.js', async load => ({
  ...await load<typeof import('../src/auth/browser-realm.js')>(),
  createWebBrowserRealm: () => ({ generated: api }),
}));
vi.mock('../src/auth/account-manager-session.js', async load => {
  const real = await load<typeof import('../src/auth/account-manager-session.js')>();
  return { ...real, useAccountManager() {
    const manager = real.useAccountManager();
    return api.paused ? { ...manager, access: { bindingId: api.binding, sources: [{
      appId: 'nimiplatform.runtime-manager', clientId: 'nimiplatform.runtime-manager.home',
      state: RemoteSourceAccessState.PAUSED,
    }] } } : manager;
  } };
});
vi.mock('../src/shared/storefront.js', () => ({
  publicStorefrontDirectory: { home: async () => ({ hero_spotlight: [], shelves: [] }) },
}));

let router: ReturnType<typeof createMemoryRouter>;
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
const question = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask a partner"]')!;
async function typeQuestion(text: string) {
  const input = question();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function click(label: string, scope: ParentNode = host) {
  const button = [...scope.querySelectorAll('button')].find(element => element.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
async function mount() {
  router = createMemoryRouter([{
    element: <AccountRoutes />, children: [
      { path: '/account/*', element: <AccountManagementPage /> },
      { path: '/login', element: <></> },
    ],
  }], { initialEntries: ['/account'] });
  root = createRoot(host);
  await act(async () => root.render(
    <StrictMode>
      <NimiThemeProvider scheme="dark" density="compact">
        <TooltipProvider><RouterProvider router={router} /></TooltipProvider>
      </NimiThemeProvider>
    </StrictMode>,
  ));
}
async function refreshPrimary() {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
  });
}
function unmount() {
  act(() => root.unmount());
  router.dispose();
}

function authorization() {
  const controller = new AbortController();
  const expires = Date.now() + 60_000;
  const identity = {
    accountId: api.accountId, displayName: 'Alice', contextId: 'private-context',
    expiresAt: new Date(expires).toISOString(),
  };
  const initialContext = { ...identity, source: { role: 'app', kind: 'web', sourceRevision: 1 },
    primary: { bindingId: api.binding } };
  return {
    identity, initialContext, read: async () => initialContext,
    get active() { return !controller.signal.aborted && Date.now() < expires; },
    signal: controller.signal, detach: () => controller.abort(), end: api.end,
  };
}

function connection() {
  return {
    role: 'app', sourceRevision: 1, primary: { bindingId: api.binding }, features: {}, close: api.close,
    personal: { inventory: api.inventory, readiness: async () => [], inbox: async () => null, ask: api.ask },
  };
}

function primarySnapshot(accountId: string): RealmModel<'PrimaryRuntimeSnapshotDto'> {
  const serverTime = new Date().toISOString();
  return {
    accountId, serverTime,
    binding: api.binding ? {
      bindingId: api.binding, displayName: api.binding, runtimeId: 'runtime',
      publicKey: 'test-key', validAfter: serverTime, presence: 'unknown',
    } : null,
  };
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (new URL(url).pathname === '/api/auth/primary-runtime') {
      const result = await api.getMyPrimaryRuntime(new Headers(init.headers).get('x-nimi-expected-account-id'));
      return result instanceof Response ? result : Response.json(result);
    }
    return api.accountFetch(url, init);
  });
  api.accountFetch.mockReset();
  vi.stubEnv('VITE_NIMI_REALM_ENVIRONMENT_ID', 'prod');
  vi.stubEnv('VITE_NIMI_RUNTIME_HOME_CLIENT_ID', 'nimiplatform.runtime-manager.home');
  vi.stubEnv('VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID', 'manager');
  await initializeWebAccountI18n();
  api.accountId = 'alice';
  api.currentAccount.mockImplementation(async () => ({ id: api.accountId }));
  api.binding = 'pc-1';
  api.paused = false;
  api.getMyPrimaryRuntime.mockImplementation(async () => primarySnapshot(api.accountId));
  api.authorize.mockImplementation(async () => authorization());
  api.inventory.mockResolvedValue({ partners: [] });
  api.connect.mockImplementation(async () => connection());
  document.body.append(host);
});
afterEach(() => {
  unmount();
  host.remove();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('restores Home after an account rate limit without starting either PC connection', async () => {
  api.currentAccount.mockRejectedValue(createNimiError({
    source: 'realm', reasonCode: 'REALM_REQUEST_FAILED', message: 'Too Many Requests', details: { status: 429 },
  }));
  await mount();
  expect(host.textContent).toContain('Too many requests');
  expect(api.getMyPrimaryRuntime).not.toHaveBeenCalled();
  api.currentAccount.mockResolvedValue({ id: api.accountId });
  await click('Try again');
  expect(question()).not.toBeNull();
  expect(api.getRuntimeClientSource).not.toHaveBeenCalled();
  expect(api.authorize).not.toHaveBeenCalled();
  expect(api.connect).not.toHaveBeenCalled();
});

it.each(['AUTH_ACCOUNT_RESTRICTED', 'ACCOUNT_DELETED', 'AUTH_ACCOUNT_NOT_FOUND', 'AUTH_ACCOUNT_CONTEXT_CHANGED'])(
  'preserves the draft during an outage and removes the old account on %s without a deletion receipt',
  async reasonCode => {
    await mount();
    await typeQuestion('private draft');
    api.currentAccount.mockRejectedValueOnce(createNimiError({
      source: 'realm', reasonCode: 'AUTH_TOKEN_VERIFICATION_UNAVAILABLE', message: 'Unavailable', details: { status: 503 },
    }));
    await refreshPrimary();
    expect(question().value).toBe('private draft');
    api.currentAccount.mockRejectedValueOnce(createNimiError({ source: 'realm', reasonCode, message: 'Rejected' }));
    await refreshPrimary();
    expect(question()).toBeNull();
    expect(host.querySelector('[data-testid="home-shell-account-trigger"]')).toBeNull();
    expect(host.textContent).toContain('Try again');
  },
);

it.each([
  ['profile', 403, 'AUTH_ACCOUNT_RESTRICTED'],
  ['profile', 401, 'ACCOUNT_DELETED'],
  ['profile', 409, 'AUTH_ACCOUNT_CONTEXT_CHANGED'],
  ['profile', 401, 'AUTH_SESSION_REVOKED'],
  ['privacy', 403, 'AUTH_ACCOUNT_RESTRICTED'],
] as const)('keeps the %s draft after a temporary write failure and dismisses it on %i %s', async (page, status, reasonCode) => {
  const writes: string[] = [];
  api.currentAccount.mockResolvedValue({ id: 'alice', handle: 'alice', displayName: 'Alice' });
  api.accountFetch.mockImplementation(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method === 'PATCH') {
      writes.push(path);
      return writes.length === 1
        ? Response.json({ reasonCode: 'AUTH_TOKEN_VERIFICATION_UNAVAILABLE', message: 'Unavailable' }, { status: 503 })
        : Response.json({ reasonCode, message: 'Rejected' }, { status });
    }
    if (path.endsWith('/handle-change-eligibility')) return Response.json({ canChange: false });
    return Response.json({
      profileVisibility: 'PUBLIC', friendRequestVisibility: 'PUBLIC', friendListVisibility: 'FRIENDS',
      onlineStatusVisibility: 'PUBLIC', dmVisibility: 'PUBLIC', socialVisibility: 'PRIVATE',
    });
  });
  await mount();
  await act(async () => router.navigate('/account/' + page));
  const input = () => host.querySelector<HTMLInputElement>('[data-testid="profile-edit-name"]');
  if (page === 'profile') {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'Private draft');
      input()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  } else {
    await click('Strict');
  }
  await click('Save changes');
  if (page === 'profile') expect(input()?.value).toBe('Private draft');
  else expect(host.textContent).toContain('Unavailable');
  if (reasonCode === 'AUTH_ACCOUNT_CONTEXT_CHANGED') {
    await act(async () => router.navigate('/account/privacy'));
    await click('Save and leave', document);
  } else {
    await click('Save changes');
  }
  const path = page === 'profile' ? '/api/human/me' : '/api/human/me/settings';
  expect(writes).toEqual([path, path]);
  expect(host.querySelector('[data-testid="home-shell-account-trigger"]')).toBeNull();
  expect(host.textContent).toContain('Try again');
  expect(input()).toBeNull();
  if (reasonCode === 'AUTH_ACCOUNT_CONTEXT_CHANGED') {
    api.currentAccount.mockResolvedValue({ id: 'bob', handle: 'bob', displayName: 'Bob' });
    await click('Try again');
    expect(router.state.location.pathname).toBe('/account/profile');
    expect(input()?.value).toBe('Bob');
  }
});

it.each(['bob', 'alice'])('does not carry a blocked departure or late rejection into a new login as %s', async next => {
  let rejectSave!: () => void;
  api.currentAccount.mockImplementation(async () => ({ id: api.accountId, handle: api.accountId, displayName: api.accountId }));
  api.accountFetch.mockImplementation(async (_url: string, init: RequestInit) => {
    if (init.method === 'PATCH') return new Promise<Response>(resolve => {
      rejectSave = () => resolve(Response.json({ reasonCode: 'AUTH_ACCOUNT_CONTEXT_CHANGED' }, { status: 409 }));
    });
    return Response.json({});
  });
  await mount();
  await act(async () => router.navigate('/account/profile'));
  const input = () => host.querySelector<HTMLInputElement>('[data-testid="profile-edit-name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'Private draft');
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => router.navigate('/account/privacy'));
  await click('Save and leave', document);
  api.accountId = 'bob';
  await refreshPrimary();
  expect(input().value).toBe('bob');
  if (next === 'alice') {
    api.accountId = 'alice';
    await refreshPrimary();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'New draft');
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  await act(async () => rejectSave());
  expect(router.state.location.pathname).toBe('/account/profile');
  expect(input().value).toBe(next === 'alice' ? 'New draft' : 'bob');
});

function browserSessionChange() {
  const listeners = new Set<() => void>();
  vi.stubGlobal('BroadcastChannel', class {
    listener?: () => void;
    postMessage() {}
    set onmessage(listener: () => void) { this.listener = listener; listeners.add(listener); }
    close() { if (this.listener) listeners.delete(this.listener); }
  });
  return () => act(async () => { for (const refresh of listeners) refresh(); });
}

async function signOut() {
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="home-shell-account-trigger"]')!.click());
  await click('Sign out');
}

it('dismisses the old sign-out confirmation when a different account takes over the profile', async () => {
  const changed = browserSessionChange();
  api.currentAccount.mockImplementation(async () => ({ id: api.accountId, displayName: api.accountId }));
  api.accountFetch.mockImplementation(async (_url: string, init: RequestInit) => init.method === 'PATCH'
    ? Response.json({ message: 'PROFILE_MEDIA_NOT_FOUND' }, { status: 404 })
    : Response.json({}));
  await mount();
  await act(async () => router.navigate('/account/profile'));
  const name = () => host.querySelector<HTMLInputElement>('[data-testid="profile-edit-name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name(), 'Private edit');
    name().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Save changes');
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(name().value).toBe('Private edit');
  await signOut();
  expect(document.body.textContent).toContain('Discard and sign out');
  api.accountId = 'bob';
  await changed();
  expect(name().value).toBe('bob');
  expect(document.body.textContent).not.toContain('Discard and sign out');
  expect(api.accountFetch.mock.calls.some(([url]) => new URL(url).pathname === '/api/auth/logout')).toBe(false);
});

it.each([429, 503])('keeps the active draft and shows a failed logout on HTTP %i', async status => {
  api.accountFetch.mockResolvedValueOnce(Response.json({
    reasonCode: 'AUTH_SESSION_REVOKED', message: 'Please retry later',
  }, { status }));
  await mount();
  await typeQuestion('keep this draft');
  await signOut();
  expect(host.textContent).toContain('Please retry later');
  expect(question().value).toBe('keep this draft');
});

it.each([204, 409])('keeps a new draft after A → B → A when A’s old logout returns %i', async status => {
  vi.stubGlobal('BroadcastChannel', undefined);
  let finish!: () => void;
  api.accountFetch.mockImplementationOnce(() => new Promise<Response>(resolve => {
    finish = () => resolve(status === 204 ? new Response(null, { status })
      : Response.json({ reasonCode: 'AUTH_ACCOUNT_CONTEXT_CHANGED' }, { status }));
  }));
  await mount();
  await signOut();
  expect(new URL(api.accountFetch.mock.calls[0]![0]).pathname).toBe('/api/auth/logout');
  api.accountId = 'bob';
  await refreshPrimary();
  api.accountId = 'alice';
  await refreshPrimary();
  await typeQuestion('new draft');
  await act(async () => finish());
  expect(question().value).toBe('new draft');
  expect(host.textContent).not.toContain('The signed-in account has changed');
  api.accountFetch.mockResolvedValueOnce(Response.json({ message: 'Please retry later' }, { status: 503 }));
  await signOut();
  expect(host.textContent).toContain('Please retry later');
});

it.each(['same-account login', 'route change'])('applies a current-session revocation only to its login after a %s', async change => {
  const changed = browserSessionChange();
  const broadcast = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  let finish!: () => void;
  let newLogin = false;
  api.accountFetch.mockImplementation(async (url: string) => {
    if (new URL(url).pathname.endsWith('/revoke')) return new Promise<Response>(resolve => {
      finish = () => resolve(Response.json({ currentRevoked: true, revokedCount: 1 }));
    });
    return Response.json({ nextCursor: null, recentAuthentication: true, items: newLogin ? [] : [
      { id: 'old', current: true, createdAt: '2026-01-01T00:00:00Z', authenticatedAt: null },
    ] });
  });
  await mount();
  await act(async () => router.navigate('/account/sessions'));
  await click('Sign out of this browser');
  await click('Confirm sign out', document);
  if (change === 'same-account login') {
    newLogin = true;
    await changed();
    expect(document.body.textContent).not.toContain('Confirm sign out');
    expect(host.textContent).not.toContain('This browser session');
  } else {
    await act(async () => router.navigate('/account/data'));
  }
  await act(async () => finish());
  if (change === 'same-account login') {
    expect(host.textContent).toContain('Active sessions');
    expect(broadcast).not.toHaveBeenCalled();
  } else {
    expect(router.state.location.pathname).toBe('/login');
    expect(broadcast).toHaveBeenCalledWith('changed');
  }
});

it.each(['delete', 'data'])('serializes account deletion and shows its receipt on /account/%s before the next login', async route => {
  const changed = browserSessionChange();
  const events: string[] = [];
  let tail = Promise.resolve();
  vi.stubGlobal('navigator', { locks: {
    request(key: string, work: () => Promise<void>) {
      expect(key).toBe('nimi:browser-session:' + webRealmOrigin());
      const next = tail.then(() => work());
      tail = next;
      return next;
    },
  } });
  let finish!: () => void;
  api.accountFetch.mockImplementation(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/account-terminal') {
      const { operation_id } = JSON.parse(String(init.body));
      events.push('deleting');
      return new Promise<Response>(resolve => {
        finish = () => {
          events.push('deleted');
          resolve(Response.json({ terminal: true, reason_code: 'ACCOUNT_DELETED', operation_id, deleted_at: '2026-10-30T00:00:00Z' }));
        };
      });
    }
    if (path === '/api/human/me') return Response.json({
      id: api.accountId, handle: 'bob', displayName: 'Bob', createdAt: '2026-01-01T00:00:00Z', role: 'USER',
    });
    return Response.json({ items: [], recentAuthentication: true, nextCursor: null });
  });
  await mount();
  await act(async () => router.navigate('/account/delete'));
  await click('Review account deletion');
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click('Permanently delete this account');
  if (route === 'data') await act(async () => router.navigate('/account/data'));
  const login = runWebBrowserSessionLogin(async () => {
    events.push('login');
    api.accountId = 'bob';
  });
  await Promise.resolve();
  expect(events).toEqual(['deleting']);
  await act(async () => { finish(); await login; });
  expect(events).toEqual(['deleting', 'deleted', 'login']);
  expect(host.textContent).toContain('Your account has been deleted');
  await changed();
  expect(host.textContent).not.toContain('Your account has been deleted');
  if (route === 'delete') expect(host.textContent).toContain('Review account deletion');
  expect(api.getMyPrimaryRuntime).toHaveBeenLastCalledWith('bob');
});

it.each([
  ['security', 'AUTH_ACCOUNT_RESTRICTED', 'This account is restricted'],
  ['security', 'anonymous', 'Your sign-in has expired'],
  ['data', 'ACCOUNT_DELETED', 'This account is no longer available'],
  ['data', 'different', 'The signed-in account has changed'],
  ['data', 'anonymous', 'Your sign-in has expired'],
  ['data', 'stale', 'Too many requests'],
] as const)('withholds private %s data when its owner check is %s', async (page, reasonCode, message) => {
  const download = vi.fn();
  vi.stubGlobal('URL', class extends URL { static override createObjectURL = download; });
  api.accountFetch.mockImplementation(async (url: string) => {
    switch (new URL(url).pathname) {
      case '/api/human/me/export': return Response.json({
        format: 'nimi-account-text-export/v1', status: 'complete',
        startedAt: '2026-10-31T00:00:00Z', completedAt: '2026-10-31T00:01:00Z',
        profile: { accountId: 'alice', handle: 'alice', displayName: 'Alice', languages: [], tags: [], createdAt: '2026-01-01T00:00:00Z' },
        settings: null, relationships: [], conversations: [], exclusions: [], sections: [],
      });
      case '/api/auth/me/2fa/prepare': return Response.json({ challengeId: 'setup', secret: 'sample', otpauthUri: 'sample' });
      default: return Response.json({ items: [] });
    }
  });
  await mount();
  await act(async () => router.navigate('/account/' + page));
  let finish!: () => void;
  if (reasonCode === 'stale') api.currentAccount.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ id: 'alice' });
  }));
  else if (reasonCode === 'anonymous') api.currentAccount.mockResolvedValueOnce(null);
  else if (reasonCode === 'different') api.currentAccount.mockResolvedValueOnce({ id: 'bob' });
  else api.currentAccount.mockRejectedValueOnce(createNimiError({ source: 'realm', reasonCode, message: 'Unavailable' }));
  await click(page === 'security' ? 'Set up two-factor authentication' : 'Download JSON');
  if (reasonCode === 'stale') {
    api.currentAccount.mockRejectedValueOnce(createNimiError({
      source: 'realm', reasonCode: 'AUTH_RATE_LIMITED', message: 'Please retry', details: { status: 429 },
    }));
    await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await act(async () => finish());
  }
  expect(host.textContent).toContain(message);
  if (reasonCode !== 'stale') expect(host.querySelector('[data-testid="home-shell-account-trigger"]')).toBeNull();
  expect(host.querySelector('.ac-secret')).toBeNull();
  expect(download).not.toHaveBeenCalled();
});

it('ignores a previous login’s pending rejection when another tab signs into the same account', async () => {
  const changed = browserSessionChange();
  await mount();
  let reject!: () => void;
  api.getMyPrimaryRuntime.mockImplementationOnce(() => new Promise(resolve => {
    reject = () => resolve(Response.json({ reasonCode: 'AUTH_SESSION_REVOKED' }, { status: 401 }));
  }));
  await refreshPrimary();
  await changed();
  await typeQuestion('new draft');
  await act(async () => reject());
  expect(question().value).toBe('new draft');
});

it('starts a fresh account read on a login change even while the previous read is pending', async () => {
  const changed = browserSessionChange();
  await mount();
  await typeQuestion('private draft');
  api.currentAccount.mockImplementation(readWebBrowserAccount);
  let reject!: () => void;
  api.accountFetch.mockImplementationOnce(() => new Promise(resolve => {
    reject = () => resolve(Response.json({ reasonCode: 'AUTH_ACCOUNT_RESTRICTED' }, { status: 403 }));
  })).mockResolvedValueOnce(Response.json({ reasonCode: 'AUTH_RATE_LIMITED' }, { status: 429 }));
  await refreshPrimary();
  await changed();
  expect(api.accountFetch).toHaveBeenCalledTimes(2);
  await act(async () => reject());
  expect(question().value).toBe('private draft');
});

async function openManager() {
  await mount();
  await typeQuestion('private draft');
  await act(async () => router.navigate('/account/runtime'));
  await act(async () => vi.dynamicImportSettled());
}

it('leaves the account page on a restriction returned by the primary PC owner recheck', async () => {
  await openManager();
  api.currentAccount.mockRejectedValueOnce(createNimiError({
    source: 'realm', reasonCode: 'AUTH_ACCOUNT_RESTRICTED', message: 'Restricted',
  }));
  await click('Connect to primary PC');
  expect(host.querySelector('[data-manager-mode]')).toBeNull();
  expect(host.textContent).toContain('This account is restricted');
  expect(api.accountFetch).not.toHaveBeenCalled();
});

it.each([
  [403, 'AUTH_ACCOUNT_RESTRICTED', 'This account is restricted'],
  [401, 'AUTH_SESSION_REVOKED', 'Your sign-in has expired'],
  [409, 'AUTH_ACCOUNT_CONTEXT_CHANGED', 'The signed-in account has changed'],
  [401, 'ACCOUNT_DELETED', 'This account is no longer available'],
  [429, 'AUTH_RATE_LIMITED', 'Too many requests'],
  [503, 'RUNTIME_CLIENT_REGISTRY_UNAVAILABLE', 'temporarily unavailable'],
  [503, 'AUTH_ACCOUNT_RESTRICTED', 'temporarily unavailable'],
  [0, '', 'offline'],
] as const)('routes the primary PC owner approval failure %s %s to the active login', async (status, reasonCode, hint) => {
  await openManager();
  api.accountFetch.mockImplementation(async (url: string) => {
    if (new URL(url).pathname.endsWith('/authorize/owner')) {
      if (!status) throw new TypeError('offline');
      return Response.json({ reasonCode }, { status });
    }
    return Response.json({
      clientId: 'manager', role: 'official_manager', kind: 'web', appId: 'nimi.manager',
      appAccess: [], capabilityContractRefs: [], displayName: 'Manager', sourceRevision: 1,
      origin: location.origin, redirectUri: new URL('/account/runtime', location.origin).href,
    });
  });
  await click('Connect to primary PC');
  expect(host.textContent).toContain(hint);
  expect(api.connect).not.toHaveBeenCalled();
  if (status === 503 || status === 429 || !status) {
    await act(async () => router.navigate('/account'));
    expect(question().value).toBe('private draft');
  } else {
    expect(host.querySelector('[data-manager-mode]')).toBeNull();
    expect(host.textContent).toContain('Try again');
  }
});

it.each(['match', 'other operation', 'other owner', 'other owner on focus'])('confirms deletion only for the recorded owner and operation (%s)', async scenario => {
  await mount();
  const owner = scenario.startsWith('other owner') ? 'bob' : 'alice';
  const intent = getAccountTerminationIntent(sessionStorage, webRealmOrigin(), owner, () => 'deletion_operation_001');
  const payload = {
    reasonCode: 'ACCOUNT_DELETED', operation_id: scenario === 'other operation' ? 'deletion_operation_002' : intent.operation_id,
    deleted_at: '2026-10-30T00:00:00Z',
  };
  if (scenario === 'other owner on focus') api.currentAccount.mockRejectedValueOnce(createNimiError({
    source: 'realm', reasonCode: payload.reasonCode, message: 'Account deleted', details: { status: 401, payload },
  }));
  else api.getMyPrimaryRuntime.mockResolvedValueOnce(Response.json(payload, { status: 401 }));
  await refreshPrimary();
  expect(question()).toBeNull();
  expect(host.textContent).toContain(scenario === 'match' ? 'Your account has been deleted' : 'This account is no longer available');
});

it('refreshes the current login before first authorization and ignores late reads after disconnect', async () => {
  await mount();
  let finish!: () => void;
  const read = () => new Promise(resolve => { finish = () => resolve({ id: 'alice' }); });
  api.currentAccount.mockImplementationOnce(read);
  await click('Connect partners');
  expect(api.authorize).not.toHaveBeenCalled();
  await click('Disconnect partners');
  await act(async () => finish());
  expect(api.authorize).not.toHaveBeenCalled();
  api.currentAccount.mockImplementationOnce(read);
  await click('Connect partners');
  expect(api.authorize).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(api.authorize).toHaveBeenCalledOnce();
  expect(api.connect).toHaveBeenCalledOnce();
});

it.each([null, { id: 'bob' }])('does not start a partner connection under a missing or changed browser account %s', async owner => {
  await mount();
  await typeQuestion('private question');
  api.currentAccount.mockResolvedValueOnce(owner);
  await click('Send');
  expect(api.authorize).not.toHaveBeenCalled();
  expect(api.connect).not.toHaveBeenCalled();
  expect(question().value).toBe('');
  expect(host.textContent).toContain('Sign in again');
});

it('keeps the same local draft across approval and account routes, then honors explicit disconnect on reload', async () => {
  await mount();
  expect(api.authorize).not.toHaveBeenCalled();
  const draft = question();
  await typeQuestion('private draft');
  await click('Send');
  expect(api.authorize).toHaveBeenCalledWith(expect.objectContaining({
    appId: 'nimiplatform.runtime-manager', clientId: 'nimiplatform.runtime-manager.home',
    redirectUri: 'https://nimi.ai/account', expectedAccountId: 'alice',
  }));
  expect(api.connect).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ expectedBindingId: 'pc-1' }));
  expect(api.ask).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Partners connected');
  expect(document.querySelector('nimi-shell')).toBeNull();
  expect(customElements.get('nimi-shell')).toBeUndefined();
  expect(JSON.stringify(sessionStorage)).not.toMatch(/private-context|private draft/);
  await act(async () => router.navigate('/account/download'));
  expect(question()).toBeNull();
  const reads = api.inventory.mock.calls.length;
  await refreshPrimary();
  expect(api.inventory).toHaveBeenCalledTimes(reads);
  await act(async () => router.navigate(-1));
  expect(api.inventory.mock.calls.length).toBeGreaterThan(reads);
  expect(question()).toBe(draft);
  expect(question().value).toBe('private draft');
  expect(api.authorize).toHaveBeenCalledTimes(1);
  expect(api.close).not.toHaveBeenCalled();
  unmount();
  await mount();
  expect(api.authorize).toHaveBeenCalledTimes(2);
  expect(question().value).toBe('');
  await typeQuestion('discard this');
  await click('Disconnect partners');
  expect(question().value).toBe('');
  expect(host.textContent).not.toContain('Partners connected');
  unmount();
  await mount();
  expect(api.authorize).toHaveBeenCalledTimes(2);
});

it('connects directly from the picker and shows the inventory without posting a question', async () => {
  let approve!: () => void;
  api.connect.mockImplementationOnce(async (_, { onState }) => {
    onState('awaiting-pc-approval');
    await new Promise<void>(resolve => { approve = resolve; });
    return connection();
  });
  api.inventory.mockResolvedValue({ partners: [{
    agentBinding: 'a', agentHandle: 'admitted', lifecycleStatus: 'active', displayName: 'Ada', avatarUrl: null,
  }], pinnedAgentBinding: 'a' });
  await mount();
  await typeQuestion('choose first');
  await click('Connect partners');
  expect(api.authorize).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('Approve access to personal partners');
  expect(api.inventory).not.toHaveBeenCalled();
  await act(async () => approve());
  expect(document.querySelector('[role="dialog"] button[aria-pressed="true"]')?.textContent).toContain('Ada');
  expect(question().value).toBe('choose first');
  expect(api.ask).not.toHaveBeenCalled();
});

it.each(['VITE_NIMI_REALM_ENVIRONMENT_ID', 'VITE_NIMI_RUNTIME_HOME_CLIENT_ID'])('keeps account navigation available with %s unset', async key => {
  vi.stubEnv(key, '');
  await mount();
  expect(host.textContent).toContain('Partner connections are unavailable on this site');
  expect(question()).toBeNull();
  expect(host.querySelector('[data-testid=home-quick-jump-trigger]')).toBeTruthy();
  expect(api.authorize).not.toHaveBeenCalled();
});

function withConversation(handle: string) {
  const partner = { agentBinding: 'a', agentHandle: handle, displayName: 'Ada', lifecycleStatus: 'active', avatarUrl: null };
  const client = connection();
  const cancel = vi.fn();
  return {
    ...client,
    agents: { listReferences: async () => [partner] },
    personal: { ...client.personal, inventory: async () => ({ partners: [partner], pinnedAgentBinding: 'a' }) },
    conversation: {
      open: vi.fn(async () => ({ conversationAnchorId: 'main' })),
      snapshot: async () => ({
        conversationAnchorId: 'main', throughSequence: '2',
        state: { textTurnId: null, pendingFollowUp: null, freeContactEnabled: false, maxFollowUpTurns: 8 },
        turns: [{ turnId: 't', origin: 'user', status: 'completed', terminalReason: 'stop' }],
        messages: [{ role: 'assistant', messageId: 'm', turnId: 't', parts: [{ kind: 'text', text: 'History ' + handle }], partial: false }],
        actions: [], voices: [], truncatedBefore: false,
      }),
      subscribe: async () => {
        let close!: () => void;
        const done = new Promise<void>(resolve => { close = resolve; });
        return { async *[Symbol.asyncIterator]() { await done; }, cancel: async () => { cancel(); close(); } };
      },
      send: vi.fn(),
    },
    cancel,
  };
}

it('resumes an admitted chat on a new peer without reauthorizing or reusing the old handle', async () => {
  const first = withConversation('first');
  const resumed = withConversation('resumed');
  api.connect.mockResolvedValueOnce(first).mockResolvedValueOnce(resumed);
  await mount();
  await typeQuestion('continue this draft');
  await click('Open chat');
  await click('Open chat');
  await act(async () => vi.dynamicImportSettled());
  expect(host.textContent).toContain('History first');
  await act(async () => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); });
  expect(first.cancel).toHaveBeenCalled();
  await act(async () => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
  expect(api.authorize).toHaveBeenCalledOnce();
  expect(resumed.conversation.open).toHaveBeenCalledWith({ agentHandle: 'resumed' });
  expect(resumed.conversation.open).not.toHaveBeenCalledWith({ agentHandle: 'first' });
  expect(host.textContent).toContain('History resumed');
  expect(host.textContent).not.toContain('History first');
  expect(host.querySelector('textarea')?.value).toBe('continue this draft');
  expect(resumed.conversation.send).not.toHaveBeenCalled();
});

it.each(['expiry', 'failed recovery'])('keeps unsent text only when authorizing again after %s', async cause => {
  const oldClient = withConversation('old');
  const freshClient = withConversation('new');
  api.connect.mockResolvedValueOnce(oldClient);
  await mount();
  await typeQuestion('chat draft');
  await click('Open chat');
  expect(question().value).toBe('chat draft');
  await click('Open chat');
  await act(async () => vi.dynamicImportSettled());
  await click('Back to questions');
  await typeQuestion('separate question');
  await click('Open chat');
  expect(host.textContent).toContain('History old');
  const cancellations = oldClient.cancel.mock.calls.length;
  if (cause === 'expiry') {
    vi.setSystemTime(Date.now() + 60_000);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(host.textContent).toContain('Your partner connection expired');
  } else {
    api.connect.mockRejectedValueOnce(new Error('Could not recover the admitted view'));
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
  }
  expect(oldClient.cancel.mock.calls.length).toBeGreaterThan(cancellations);
  expect(host.textContent).not.toContain('History old');
  expect(question().value).toBe('separate question');
  api.connect.mockResolvedValueOnce(freshClient);
  await click('Send');
  expect(api.end).toHaveBeenCalledOnce();
  expect(api.authorize).toHaveBeenCalledTimes(2);
  expect(api.connect.mock.calls.at(-1)![0]).not.toBe(api.connect.mock.calls[0]![0]);
  expect(question().value).toBe('separate question');
  await click('Open chat');
  expect(freshClient.conversation.open).toHaveBeenCalledWith({ agentHandle: 'new' });
  expect(host.textContent).toContain('History new');
  expect(host.textContent).not.toContain('History old');
  expect(host.querySelector('textarea')?.value).toBe('chat draft');
  expect(api.ask).not.toHaveBeenCalled();
  expect(freshClient.conversation.send).not.toHaveBeenCalled();
  expect(JSON.stringify(sessionStorage)).not.toMatch(/History|private-context|separate question|chat draft/);
});

it('drops drafts after unexpected loss of authorization, even on the same PC', async () => {
  const authorizationForTab = authorization();
  api.authorize.mockResolvedValueOnce(authorizationForTab);
  await mount();
  await typeQuestion('private draft');
  await click('Send');
  await act(async () => authorizationForTab.detach());
  expect(question().value).toBe('');
  expect(host.textContent).toContain('Access ended');
  expect(api.close).toHaveBeenCalledOnce();
  await click('Open chat');
  expect(api.authorize).toHaveBeenCalledTimes(2);
  expect(question().value).toBe('');
});

it('clears a draft when the PC confirms a paused source before the first view opens', async () => {
  api.connect.mockRejectedValueOnce(Object.assign(new Error('Paused'), { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' }));
  await mount();
  await typeQuestion('must not cross a pause');
  await click('Send');
  expect(host.textContent).toContain('Allow partner access');
  expect(question().value).toBe('');
  expect(api.end).toHaveBeenCalledOnce();
  expect(api.ask).not.toHaveBeenCalled();
});

it('does not reuse a connected partner session or draft under another Web client', async () => {
  await mount();
  await typeQuestion('for this client');
  await click('Send');
  vi.stubEnv('VITE_NIMI_RUNTIME_HOME_CLIENT_ID', 'other.home');
  await act(async () => router.navigate('/account?lang=en'));
  expect(question().value).toBe('');
  expect(api.close).toHaveBeenCalledOnce();
  expect(api.end).toHaveBeenCalledOnce();
  expect(api.authorize).toHaveBeenCalledOnce();
});

it('returns to PC settings when the authorization no longer matches the confirmed binding', async () => {
  await mount();
  await typeQuestion('for the original PC');
  const replacement = authorization();
  replacement.initialContext.primary.bindingId = 'pc-2';
  api.authorize.mockResolvedValueOnce(replacement);
  await click('Send');
  expect(host.textContent).toContain('Check your primary PC binding');
  expect(question().value).toBe('');
  await click('Connect partners');
  expect(router.state.location.pathname).toBe('/account/runtime');
  expect(api.authorize).toHaveBeenCalledOnce();
  expect(api.connect).not.toHaveBeenCalled();
});

it('keeps an unbound draft for the first binding and clears a former PC or paused source', async () => {
  api.binding = null;
  await mount();
  await typeQuestion('unbound');
  expect(host.querySelector('a[href^="/account/runtime"]')).toBeTruthy();
  api.binding = 'pc-1';
  await refreshPrimary();
  expect(question().value).toBe('unbound');
  await click('Send');
  api.binding = 'pc-2';
  await refreshPrimary();
  expect(api.close).toHaveBeenCalledOnce();
  expect(question().value).toBe('');
  expect(api.authorize).toHaveBeenCalledOnce();
  await click('Open chat');
  api.paused = true;
  await act(async () => router.navigate('/account?lang=en'));
  expect(api.close).toHaveBeenCalledTimes(2);
  expect(question()).toBeNull();
  expect(host.textContent).toContain('Partner access paused');
});

it('keeps the admitted partner and draft if connecting the manager cannot refresh the primary PC', async () => {
  await mount();
  await typeQuestion('keep this draft');
  await click('Send');
  await act(async () => router.navigate('/account/runtime'));
  await act(async () => vi.dynamicImportSettled());
  api.getMyPrimaryRuntime.mockRejectedValueOnce(new Error('PC lookup failed'));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-manager-mode="standby"] button:not([aria-expanded])')!.click());
  expect(host.textContent).toContain('PC lookup failed');
  await act(async () => router.navigate(-1));
  expect(question().value).toBe('keep this draft');
  expect(host.textContent).toContain('Partners connected');
  expect(api.close).not.toHaveBeenCalled();
  expect(api.authorize).toHaveBeenCalledOnce();
});

it('shows a local recovery link if no PC has been confirmed yet', async () => {
  api.getMyPrimaryRuntime.mockRejectedValueOnce(new Error('PC lookup failed'));
  await mount();
  expect(host.textContent).toContain('Check primary PC access');
  expect(host.querySelector('[data-testid=home-quick-jump-trigger]')).toBeTruthy();
  expect(api.authorize).not.toHaveBeenCalled();
});

it.each(['revoked', 'restricted', 'different owner'])('withdraws partner access when the primary PC read reports %s', async reason => {
  await mount();
  await typeQuestion('private draft');
  await click('Send');
  if (reason === 'revoked') {
    api.getMyPrimaryRuntime.mockResolvedValueOnce(Response.json({ reasonCode: 'AUTH_SESSION_REVOKED' }, { status: 401 }));
  } else if (reason === 'restricted') {
    api.getMyPrimaryRuntime.mockResolvedValueOnce(Response.json({ reasonCode: 'AUTH_ACCOUNT_RESTRICTED' }, { status: 403 }));
  } else {
    api.getMyPrimaryRuntime.mockResolvedValueOnce(primarySnapshot('bob'));
  }
  await refreshPrimary();
  expect(question()).toBeNull();
  expect(api.close).toHaveBeenCalledOnce();
  expect(api.end).toHaveBeenCalledOnce();
  expect(api.getMyPrimaryRuntime).toHaveBeenLastCalledWith('alice');
  if (reason === 'restricted') expect(host.textContent).toContain('This account is restricted');
  await refreshPrimary();
  expect(question().value).toBe('');
  expect(api.authorize).toHaveBeenCalledOnce();
});

it.each([
  ['sessions', '/api/auth/my-sessions'],
  ['security', '/api/auth/runtime-client-disclosures'],
])('closes the old account if the %s read reports an account change', async (page, path) => {
  const owners: string[] = [];
  api.accountFetch.mockImplementation(async (url: string, init: RequestInit) => {
    if (new URL(url).pathname === path) owners.push(new Headers(init.headers).get('x-nimi-expected-account-id')!);
    return Response.json({ reasonCode: 'AUTH_ACCOUNT_CONTEXT_CHANGED' }, { status: 409 });
  });
  await mount();
  await click('Connect partners');
  await act(async () => router.navigate('/account/' + page));
  expect(owners.length).toBeGreaterThan(0);
  expect(new Set(owners)).toEqual(new Set(['alice']));
  expect(host.textContent).toContain('The signed-in account has changed');
  expect(api.close).toHaveBeenCalledOnce();
});

it('does not report a connected PC as partner access without the personal feature', async () => {
  api.connect.mockResolvedValueOnce({
    role: 'app', sourceRevision: 1, primary: { bindingId: api.binding }, features: {}, close: api.close,
  });
  await mount();
  await typeQuestion('unsent question');
  await click('Send');
  expect(host.textContent).toContain('Check partner access');
  expect(host.textContent).not.toContain('Partners connected');
  expect(question().value).toBe('unsent question');
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="Send question"]')?.disabled).toBe(true);
});

it.each([
  ['AUTH_RATE_LIMITED', 'Too many requests'],
  ['RUNTIME_CLIENT_REGISTRY_UNAVAILABLE', 'can’t be confirmed right now'],
])('keeps the unsent draft after %s', async (reasonCode, hint) => {
  api.authorize.mockRejectedValueOnce(Object.assign(new Error('Access pending'), { reasonCode }));
  await mount();
  await typeQuestion('keep this draft');
  await click('Send');
  expect(api.connect).not.toHaveBeenCalled();
  expect(question().value).toBe('keep this draft');
  expect(host.textContent).toContain(hint);
});

it('keeps the question and navigation usable when the source is unavailable', async () => {
  api.authorize.mockRejectedValueOnce(new Error('Source unavailable'));
  await mount();
  await typeQuestion('keep this draft');
  await click('Send');
  expect(api.connect).not.toHaveBeenCalled();
  expect(question().value).toBe('keep this draft');
  expect(host.textContent).toContain('Could not connect to your partners');
  expect(host.querySelector('[data-testid=home-quick-jump-trigger]')).toBeTruthy();
});

it('drops the connected account and its draft when a different login is confirmed in another tab', async () => {
  const changed = browserSessionChange();
  await mount();
  await typeQuestion('alice only');
  await click('Send');
  expect(host.textContent).toContain('Partners connected');
  api.accountId = 'bob';
  await changed();
  expect(api.close).toHaveBeenCalledOnce();
  expect(api.end).toHaveBeenCalledOnce();
  expect(question().value).toBe('');
  expect(host.textContent).not.toContain('Partners connected');
  expect(api.authorize).toHaveBeenCalledOnce();
  await click('Open chat');
  expect(api.authorize).toHaveBeenLastCalledWith(expect.objectContaining({ expectedAccountId: 'bob' }));
});

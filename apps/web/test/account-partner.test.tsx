// @vitest-environment-options {"url":"https://nimi.ai/account"}
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RemoteSourceAccessState } from '@nimiplatform/sdk/runtime/wire-types';
import { createNimiError } from '@nimiplatform/sdk/types';
import { AccountRoutes } from '../src/account-router.js';
import { AccountManagementPage } from '../src/auth/account-management-page.js';
import { initializeWebAccountI18n } from '../src/auth/i18n.js';
import '../src/auth/account-partner.js';

const api = vi.hoisted(() => ({
  authorize: vi.fn(), connect: vi.fn(), close: vi.fn(), end: vi.fn(async () => {}), ask: vi.fn(),
  inventory: vi.fn(),
  currentAccount: vi.fn(),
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
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(element => element.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
async function mount() {
  router = createMemoryRouter([{
    element: <AccountRoutes />, children: [{ path: '/account/*', element: <AccountManagementPage /> }],
  }], { initialEntries: ['/account'] });
  root = createRoot(host);
  await act(async () => root.render(<StrictMode><RouterProvider router={router} /></StrictMode>));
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

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubEnv('VITE_NIMI_REALM_ENVIRONMENT_ID', 'prod');
  vi.stubEnv('VITE_NIMI_RUNTIME_HOME_CLIENT_ID', '');
  vi.stubEnv('VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID', 'manager');
  await initializeWebAccountI18n();
  api.accountId = 'alice';
  api.currentAccount.mockImplementation(async () => ({ id: api.accountId }));
  api.binding = 'pc-1';
  api.paused = false;
  api.getMyPrimaryRuntime.mockImplementation(async () => ({
    accountId: api.accountId, binding: api.binding ? { bindingId: api.binding, displayName: api.binding } : null,
  }));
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

it('reports missing site configuration locally and leaves account navigation available', async () => {
  vi.stubEnv('VITE_NIMI_REALM_ENVIRONMENT_ID', '');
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

it.each(['revoked', 'different owner'])('withdraws partner access after a confirmed %s on refresh', async reason => {
  await mount();
  await typeQuestion('private draft');
  await click('Send');
  if (reason === 'revoked') {
    api.getMyPrimaryRuntime.mockRejectedValueOnce(Object.assign(new Error('Expired'), { reasonCode: 'AUTH_SESSION_REVOKED' }));
  } else {
    api.getMyPrimaryRuntime.mockResolvedValueOnce({ accountId: 'bob', binding: { bindingId: 'pc-1' } });
  }
  await refreshPrimary();
  expect(question()).toBeNull();
  expect(api.close).toHaveBeenCalledOnce();
  expect(api.end).toHaveBeenCalledOnce();
  await refreshPrimary();
  expect(question().value).toBe('');
  expect(api.authorize).toHaveBeenCalledOnce();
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
  const listeners = new Set<() => void>();
  vi.stubGlobal('BroadcastChannel', class {
    listener?: () => void;
    set onmessage(listener: () => void) { this.listener = listener; listeners.add(listener); }
    close() { if (this.listener) listeners.delete(this.listener); }
  });
  await mount();
  await typeQuestion('alice only');
  await click('Send');
  expect(host.textContent).toContain('Partners connected');
  api.accountId = 'bob';
  await act(async () => { for (const refresh of listeners) refresh(); });
  expect(api.close).toHaveBeenCalledOnce();
  expect(api.end).toHaveBeenCalledOnce();
  expect(question().value).toBe('');
  expect(host.textContent).not.toContain('Partners connected');
  expect(api.authorize).toHaveBeenCalledOnce();
  await click('Open chat');
  expect(api.authorize).toHaveBeenLastCalledWith(expect.objectContaining({ expectedAccountId: 'bob' }));
});

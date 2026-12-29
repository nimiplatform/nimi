// @vitest-environment-options {"url":"https://management.example.test/account/runtime"}
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountRuntime } from '../src/auth/account-runtime.js';
import { RemoteSourceAccessState, RuntimeServiceMode } from '@nimiplatform/sdk/runtime/wire-types';
import { AccountManagerProvider, useAccountManager, type AccountManagerValue } from '../src/auth/account-manager-session.js';
// Load the real manager during collection so a cold import cannot outlive an activation test's act() scope.
import '../src/auth/account-runtime-manager.js';

const api = vi.hoisted(() => ({
  language: 'en',
  getMyPrimaryRuntime: vi.fn(),
  getMyPrimaryRuntimeIntent: vi.fn(),
  confirmMyPrimaryRuntime: vi.fn(),
  getRuntimeClientSource: vi.fn(),
  loadAccount: vi.fn(),
  connect: vi.fn(),
}));
vi.mock('../src/auth/browser-realm.js', async load => ({
  ...await load<typeof import('../src/auth/browser-realm.js')>(),
  webRealmOrigin: () => 'https://realm.example.test',
  createWebBrowserRealm: () => ({ generated: api }),
  createWebAccountRealm: (owner: string) => {
    expect(owner).toBe(accountId);
    return { generated: api };
  },
}));
vi.mock('../src/auth/web-account-adapter.js', () => ({ loadWebCurrentAccount: api.loadAccount }));
vi.mock('@nimiplatform/sdk/runtime/remote', () => ({ connectRemoteRuntime: api.connect }));
vi.mock('@nimiplatform/sdk/realm/runtime-client', () => ({
  runtimeClientConfirmationUrl: () => 'https://realm.example.test/confirm',
  prepareRuntimeClientLogin: async () => ({
    authorizationUrl: 'https://realm.example.test/authorize?code_challenge=test&code_challenge_method=S256',
    transaction: { state: 'login' },
  }),
  completeRuntimeClientLogin: async () => ({
    active: true, signal: new AbortController().signal,
    identity: { clientId: 'manager', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    read: async () => ({ accountId, primary: { bindingId: 'Previous PC' } }),
    end: async () => {},
  }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: api.language } }) }));

const accountId = 'account-1';
const expiredSignIn = 'Your sign-in has expired. Sign in again before continuing.';
const changedAccount = 'The account changed. Sign in again.';
const intentId = 'intent-1';
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
let manager: AccountManagerValue;
function ObserveManager() {
  manager = useAccountManager();
  return null;
}
const snapshot = (name: string) => ({ accountId, binding: { bindingId: name, displayName: name, presence: 'offline' } });
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('.ac-host-intent-actions button')];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

async function focusWindow() {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise<void>((done) => window.requestAnimationFrame(() => done()));
  });
}

beforeEach(async () => {
  api.language = 'en';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubEnv('VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID', 'manager');
  vi.stubEnv('VITE_NIMI_REALM_ENVIRONMENT_ID', 'realm');
  vi.resetAllMocks();
  const initial = deferred<ReturnType<typeof snapshot>>();
  api.getMyPrimaryRuntime.mockReturnValueOnce(initial.promise);
  api.getMyPrimaryRuntimeIntent.mockResolvedValue({
    expectedAccountId: accountId, intentId, operation: 'reinitialize', displayName: 'New PC',
  });
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(
    <StrictMode>
      <MemoryRouter initialEntries={['/account/runtime?intent=' + intentId]}>
        <AccountManagerProvider accountId={accountId}>
          <ObserveManager />
          <AccountRuntime accountId={accountId} onVerifyAgain={vi.fn()} />
        </AccountManagerProvider>
      </MemoryRouter>
    </StrictMode>,
  ));
  expect(buttons()).toHaveLength(0);
  await act(async () => initial.resolve(snapshot('Previous PC')));
});

afterEach(() => {
  vi.useRealTimers();
  if (root) {
    act(() => root.unmount());
  }
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('applies the confirm receipt after a focus refresh and fences a later stale read', async () => {
  expect(api.getMyPrimaryRuntime).toHaveBeenCalledTimes(1);
  expect(api.getMyPrimaryRuntimeIntent).toHaveBeenCalledTimes(1);
  const confirmation = deferred<ReturnType<typeof snapshot>>();
  api.confirmMyPrimaryRuntime.mockReturnValue(confirmation.promise);
  act(() => buttons()[0]!.click());
  expect(buttons().every((button) => button.disabled)).toBe(true);
  api.getMyPrimaryRuntime.mockResolvedValueOnce(snapshot('Read while confirming'));
  await focusWindow();
  expect(host.textContent).toContain('Read while confirming');
  expect(api.getMyPrimaryRuntimeIntent).toHaveBeenCalledTimes(1);
  const late = deferred<ReturnType<typeof snapshot>>();
  api.getMyPrimaryRuntime.mockReturnValueOnce(late.promise);
  await focusWindow();
  expect(api.getMyPrimaryRuntime).toHaveBeenCalledTimes(3);
  await act(async () => confirmation.resolve(snapshot('Confirmed PC')));
  await act(async () => late.resolve(snapshot('Stale PC')));
  expect(host.querySelector('.home-device h2')?.textContent).toBe('Confirmed PC');
  expect(host.querySelector<HTMLButtonElement>('header button[aria-label="Refresh status"]')?.disabled).toBe(false);
  expect(api.confirmMyPrimaryRuntime).toHaveBeenCalledTimes(1);
});

it('releases both intent actions after a failed confirm despite foreground changes', async () => {
  const confirmation = deferred<never>();
  api.confirmMyPrimaryRuntime.mockReturnValueOnce(confirmation.promise);
  act(() => buttons()[0]!.click());
  api.getMyPrimaryRuntime.mockResolvedValueOnce(snapshot('Changed PC'));
  await focusWindow();
  await act(async () => confirmation.reject(new Error('confirmation unavailable')));
  expect(buttons()).toHaveLength(2);
  expect(buttons().some((button) => button.disabled)).toBe(false);
});

function accessSnapshot(id: string, paused: boolean, bindingId = 'Previous PC') {
  return {
    bindingId,
    sources: ['manager', 'application'].map(clientId => ({
      appId: clientId, displayName: clientId, officialManager: clientId === 'manager', capabilityContractRefs: [],
      origin: clientId === 'manager' ? location.origin : 'https://notes.example.test',
      sourceRevision: '1',
      clientId, state: id === clientId && paused ? RemoteSourceAccessState.PAUSED : RemoteSourceAccessState.ALLOWED,
    })),
  };
}

async function prepareManager(capabilities: string[] = []) {
  if (buttons().length > 0) {
    api.confirmMyPrimaryRuntime.mockResolvedValueOnce(snapshot('Previous PC'));
    await act(async () => buttons()[0]!.click());
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ state: 'login', code: 'confirmed', expiresAt: 'later' }),
  }));
  api.getMyPrimaryRuntime.mockResolvedValue(snapshot('Previous PC'));
  api.loadAccount.mockResolvedValue({ id: accountId });
  api.getRuntimeClientSource.mockResolvedValue({
    clientId: 'manager', role: 'official_manager', kind: 'web', appId: 'nimi.manager',
    origin: location.origin, redirectUri: new URL('/account/runtime', location.origin).href,
  });
  const access = accessSnapshot('application', false);
  const management = {
    access: vi.fn().mockResolvedValue({
      ...access,
      sources: access.sources.map(source => source.officialManager ? source : { ...source, capabilityContractRefs: capabilities }),
    }),
    appAIConfig: vi.fn(),
    state: vi.fn().mockResolvedValue({ mode: RuntimeServiceMode.ORDINARY }),
    pauseSource: vi.fn(),
  };
  let closed = false;
  let onState!: (state: string) => void;
  const close = () => { closed = true; onState('closed'); };
  api.connect.mockImplementation(async (_session, options) => {
    onState = options.onState;
    return {
      management, close, get closed() { return closed; }, role: 'official_manager',
      primary: { bindingId: 'Previous PC' }, identity: { clientId: 'manager' },
    };
  });
  await act(async () => vi.dynamicImportSettled());
  const connect = host.querySelector<HTMLButtonElement>('[data-manager-mode="standby"] button:not([aria-expanded])');
  expect(connect, host.textContent ?? 'manager missing').toBeTruthy();
  return { connect: connect!, management, close };
}

async function connectManager(capabilities: string[] = []) {
  const { connect, management, close } = await prepareManager(capabilities);
  await act(async () => connect.click());
  expect(manager.connected, manager.error ?? location.href).toBe(true);
  const change = async (id: string, pause: boolean) => {
    const row = host.querySelector(`article[aria-label="${id}"]`)!;
    const button = row.querySelector<HTMLButtonElement>('button')!;
    expect(button.textContent).toBe(pause ? 'Pause access' : 'Resume access');
    await act(async () => button.click());
    if (id === 'manager' && pause) {
      await act(async () => row.querySelector<HTMLButtonElement>('.ac-host-inline-confirm button')!.click());
    }
  };
  return { management, close, change };
}

it('withdraws service readiness after refresh failure without reporting an empty access list', async () => {
  const { management } = await connectManager();
  expect(manager.state).toBe('running');
  management.state.mockRejectedValueOnce(new Error('offline'));
  management.access.mockRejectedValueOnce(new Error('offline'));
  await act(async () => manager.action(() => manager.readState()));
  expect(manager.state).toBe('connected');
  expect(host.textContent).toContain('Access records are unavailable');
  expect(host.textContent).not.toContain('No remote access sources');
  expect(host.querySelector('[aria-label="Filter by access status"]')).toBeNull();
  await act(async () => manager.action(() => manager.readState()));
  expect(manager.state).toBe('running');
  expect(host.querySelector('[aria-label="Filter by access status"] [aria-pressed="true"]')?.textContent).toBe('All2');
});

it('filters access by state and origin without changing the selected app or executing access actions', async () => {
  const { management } = await connectManager();
  const section = host.querySelector('section[aria-label="Application access"]')!;
  const help = section.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  await act(async () => help.click());
  expect(document.getElementById(help.getAttribute('aria-controls')!)?.hidden).toBe(false);
  const search = section.querySelector<HTMLInputElement>('input[aria-label="Search access sources"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'NOTES.EXAMPLE');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(section.querySelectorAll('article')).toHaveLength(1);
  expect(section.querySelector('article')?.getAttribute('aria-label')).toBe('application');
  const paused = [...section.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(item => item.textContent?.startsWith('Paused'))!;
  await act(async () => paused.click());
  expect(section.textContent).toContain('No matching sources');
  const clear = [...section.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Clear filters')!;
  await act(async () => clear.click());
  expect(search.value).toBe('');
  expect(section.querySelectorAll('article')).toHaveLength(2);
  expect(management.pauseSource).not.toHaveBeenCalled();
  expect(management.appAIConfig).not.toHaveBeenCalled();
});

it('groups first-time and changed requests ahead of live access and leaves approval on the PC', async () => {
  const { connect, management } = await prepareManager();
  const initial = accessSnapshot('application', true);
  management.access.mockResolvedValueOnce({
    ...initial,
    sources: [
      ...initial.sources,
      ...[RemoteSourceAccessState.PENDING, RemoteSourceAccessState.CHANGED].map((state, index) => ({
        ...initial.sources[1], state, clientId: `request-${index}`, displayName: `Request ${index}`,
      })),
    ],
    connections: [{ clientId: 'manager', connectionId: 'active' }],
  });
  await act(async () => connect.click());
  const section = host.querySelector('section[aria-label="Application access"]')!;
  const rows = () => [...section.querySelectorAll('article')];
  expect(rows().map(row => row.getAttribute('aria-label'))).toEqual(['Request 0', 'Request 1', 'manager', 'application']);
  async function filter(label: string) {
    const button = [...section.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(item => item.textContent?.startsWith(label))!;
    await act(async () => button.click());
  }
  await filter('Pending');
  expect(rows()).toHaveLength(2);
  for (const row of rows()) {
    expect(row.textContent).toContain('Confirm in PC Home');
    expect(row.querySelector('button')).toBeNull();
  }
  await filter('Connected');
  expect(rows()).toHaveLength(1);
  expect(rows()[0]?.textContent).toContain('This session');
  await filter('Paused');
  expect(rows()).toHaveLength(1);
  expect(rows()[0]?.querySelector('button')?.textContent).toBe('Resume access');
  expect(management.pauseSource).not.toHaveBeenCalled();
});

it('enables a newly bound PC at validAfter without reloading or connecting automatically', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const pc = snapshot('Previous PC');
  api.confirmMyPrimaryRuntime.mockResolvedValueOnce({
    ...pc, binding: { ...pc.binding, validAfter: new Date(Date.now() + 60_000).toISOString() },
  });
  const { connect } = await prepareManager();
  expect(connect.textContent).toContain('Connect after activation');
  expect(connect.disabled).toBe(true);
  await act(async () => connect.click());
  act(() => vi.advanceTimersByTime(59_999));
  expect(connect.disabled).toBe(true);
  act(() => vi.advanceTimersByTime(1));
  expect(host.textContent).toContain('Remote access eligible since');
  expect(connect.disabled).toBe(false);
  expect(api.getRuntimeClientSource).not.toHaveBeenCalled();
  expect(api.connect).not.toHaveBeenCalled();
  await act(async () => connect.click());
  expect(api.connect).toHaveBeenCalledTimes(1);
  expect(manager.connected).toBe(true);
});

it('honors a later validAfter returned by the pre-connection read before requesting authorization', async () => {
  api.language = 'zh';
  const { connect } = await prepareManager();
  const pc = snapshot('Previous PC');
  api.getMyPrimaryRuntime.mockResolvedValueOnce({
    ...pc, binding: { ...pc.binding, validAfter: new Date(Date.now() + 60_000).toISOString() },
  });
  await act(async () => connect.click());
  expect(connect.disabled).toBe(true);
  expect(connect.textContent).toContain('等待生效后连接');
  expect(api.getRuntimeClientSource).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(api.connect).not.toHaveBeenCalled();
});

it.each([
  ['zh', '请稍后重试，无需重新绑定', '连接已断开'],
  ['en', 'Try again shortly', 'Connection closed'],
])('explains activation refusal in %s and allows an explicit retry', async (language, retry, closed) => {
  api.language = language;
  const { connect } = await prepareManager();
  api.connect.mockImplementationOnce(async (_session, options) => {
    options.onState('closed');
    throw Object.assign(new Error('Realm operation createRuntimeConnection failed with HTTP 409.'), {
      reasonCode: 'PRIMARY_RUNTIME_ACTIVATION_PENDING',
    });
  });
  await act(async () => connect.click());
  expect(host.textContent).toContain(retry);
  expect(host.textContent).not.toContain(closed);
  expect(host.textContent).not.toMatch(/HTTP 409|PRIMARY_RUNTIME_ACTIVATION_PENDING/);
  expect(api.connect).toHaveBeenCalledTimes(1);
  expect(manager.connected).toBe(false);
  await act(async () => connect.click());
  expect(api.connect).toHaveBeenCalledTimes(2);
  expect(manager.connected).toBe(true);
  expect(host.textContent).not.toContain(retry);
});

it.each([
  [401, 'AUTH_SESSION_REVOKED', 'sign-in has expired'],
  [403, 'AUTH_ACCOUNT_RESTRICTED', 'account is restricted'],
  [409, 'AUTH_ACCOUNT_CONTEXT_CHANGED', 'account has changed'],
  [429, 'AUTH_RATE_LIMITED', 'Too many requests'],
  [503, 'RUNTIME_CLIENT_REGISTRY_UNAVAILABLE', 'temporarily unavailable'],
] as const)('explains owner authorization %i without replaying approval', async (status, reasonCode, hint) => {
  const { connect } = await prepareManager();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
    reasonCode, message: 'internal detail', traceId: 'test-only',
  }), { status }));
  await act(async () => connect.click());
  expect(host.textContent).toContain(hint);
  expect(host.textContent).not.toContain('internal detail');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(api.connect).not.toHaveBeenCalled();
  expect(manager.connected).toBe(false);
});

it('keeps unrelated connection failures distinct even if they also use HTTP 409', async () => {
  const { connect } = await prepareManager();
  api.connect.mockRejectedValueOnce(Object.assign(new Error('HTTP 409'), { reasonCode: 'PRIMARY_RUNTIME_BINDING_CHANGED' }));
  await act(async () => connect.click());
  expect(manager.error).toContain('PRIMARY_RUNTIME_BINDING_CHANGED');
  expect(manager.connected).toBe(false);
});

async function openModels() {
  const { management, close } = await connectManager(['text.generate']);
  const records = [{ slotId: 'speech', revision: '7' }];
  const get = vi.fn().mockResolvedValue({ config: null, revision: '0', records, effectiveSelections: [] });
  const overwrite = vi.fn();
  const listOptions = vi.fn(async ({ kind, capabilityContract }) => ({
    kind, truncated: false,
    options: kind !== 'local-loadouts' ? [] : [{
      loadoutRef: 'pc-text', label: 'Text model', capabilityContract,
      implementation: { implementationId: 'pc-text', driverId: 'test', driverDialect: 'test/v1' },
      implementationSupportedFeatures: [], configuredFeatures: [], state: 'ready', reasons: [],
    }],
  }));
  management.appAIConfig.mockImplementation(id => {
    expect(id).toBe('application');
    return { get, listOptions, overwrite };
  });
  await act(async () => host.querySelector<HTMLButtonElement>('.ac-host-app-pill')!.click());
  const stage = host.querySelector<HTMLElement>('.ac-host-model-stage')!;
  const choose = async (id: string) => {
    const field = stage.querySelector<HTMLInputElement>('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, id);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => stage.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
  };
  const apply = () => stage.querySelector<HTMLButtonElement>('[data-testid="model-config-current-machine-local-action"]')!;
  return { stage, get, choose, apply, overwrite, records, listOptions, close };
}

it('uses the exact user-provided slot for a first save, rereads conflicts and never initializes main', { timeout: 20_000 }, async () => {
  const { stage, get, choose, apply, overwrite, records } = await openModels();
  expect(get).toHaveBeenCalledWith({ includeRecords: true });
  expect(stage.textContent).toContain('speech');
  expect(apply()).toBeNull();
  await choose('Invalid slot');
  expect(stage.querySelector('[role=alert]')?.textContent).toContain('lowercase');
  expect(get).not.toHaveBeenCalledWith(expect.objectContaining({ slotId: 'Invalid slot' }));
  await choose('embed');
  expect(get).toHaveBeenLastCalledWith({ slotId: 'embed', includeRecords: true });
  expect(overwrite).not.toHaveBeenCalled();
  expect(apply().disabled).toBe(false);
  const current = { slotId: 'embed', revision: '3' };
  get.mockResolvedValue({ config: { capabilities: [] }, revision: '3', record: current, records: [...records, current], effectiveSelections: [] });
  overwrite.mockResolvedValueOnce({ outcome: 'conflict', revision: '3', reasonCode: 'AI_CONFIG_REVISION_CONFLICT', config: { capabilities: [] } });
  await act(async () => apply().click());
  expect(overwrite).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ slotId: 'embed', expectedRevision: '0' }));
  expect(get).toHaveBeenLastCalledWith({ slotId: 'embed', includeRecords: true });
  expect(stage.textContent).toMatch(/changed|conflict/i);
  overwrite.mockResolvedValue({ outcome: 'committed', config: { capabilities: [] }, revision: '4' });
  await act(async () => apply().click());
  expect(overwrite).toHaveBeenLastCalledWith(expect.objectContaining({ slotId: 'embed', expectedRevision: '3' }));
  expect(overwrite).toHaveBeenCalledTimes(2);
});

it('creates a named slot without changing another record and refreshes its revision after a later conflict', async () => {
  const { stage, get, choose, apply, overwrite, records } = await openModels();
  await choose('embed');
  const committed = { slotId: 'embed', revision: '1' };
  const config = { capabilities: [] };
  get.mockResolvedValue({ config, record: committed, records: [...records, committed], revision: '1', effectiveSelections: [] });
  overwrite.mockResolvedValueOnce({ outcome: 'committed', record: committed, config, revision: '1' });
  await act(async () => apply().click());
  expect(overwrite).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ slotId: 'embed', expectedRevision: '0' }));
  expect(stage.textContent).not.toContain('Saving a model will create');
  expect(stage.textContent).toContain('speech');
  const latest = { slotId: 'embed', revision: '2' };
  get.mockResolvedValue({ config, record: latest, records: [...records, latest], revision: '2', effectiveSelections: [] });
  overwrite.mockResolvedValueOnce({ outcome: 'conflict', record: latest, config, revision: '2', reasonCode: 'AI_CONFIG_REVISION_CONFLICT' });
  await act(async () => apply().click());
  expect(overwrite).toHaveBeenLastCalledWith(expect.objectContaining({ slotId: 'embed', expectedRevision: '1' }));
  expect(stage.textContent).toContain('changed elsewhere');
  expect(overwrite).toHaveBeenCalledTimes(2);
});

it.each([
  { account: null, message: expiredSignIn },
  { account: { id: 'other-account' }, message: changedAccount },
])('blocks the model save and keeps the owner error after disconnect: $message', async ({ account, message }) => {
  const { choose, apply, overwrite } = await openModels();
  await choose('embed');
  api.loadAccount.mockResolvedValueOnce(account);
  await act(async () => apply().click());
  expect(overwrite).not.toHaveBeenCalled();
  expect(manager.connected).toBe(false);
  expect(host.querySelector('[data-manager-mode="standby"]')?.textContent).toContain(message);
});

it('discards late slot reads and does not write after a slot switch during owner verification', async () => {
  const { stage, get, choose, apply, overwrite, records } = await openModels();
  const old = deferred<unknown>();
  get.mockReturnValueOnce(old.promise);
  await choose('embed');
  await act(async () => stage.querySelector<HTMLButtonElement>('button.ac-host-app-pill')!.click());
  expect(get).toHaveBeenLastCalledWith({ slotId: 'speech', includeRecords: true });
  await act(async () => old.resolve({ revision: '9', records: [{ slotId: 'stale', revision: '9' }] }));
  expect(stage.textContent).not.toContain('stale');
  const verification = deferred<{ id: string }>();
  api.loadAccount.mockReturnValueOnce(verification.promise);
  await act(async () => apply().click());
  get.mockResolvedValue({ config: null, revision: '0', records, effectiveSelections: [] });
  await choose('embed');
  await act(async () => verification.resolve({ id: accountId }));
  expect(overwrite).not.toHaveBeenCalled();
  expect(stage.querySelector('button[aria-pressed=true]')?.textContent).toBe('embed');
});

it('fences an older selection even when reopening the same slot before an options read completes', async () => {
  const { choose, apply, overwrite, listOptions } = await openModels();
  await choose('embed');
  const options = await listOptions({ kind: 'local-loadouts', capabilityContract: 'text.generate' });
  const late = deferred<typeof options>();
  listOptions.mockReturnValueOnce(late.promise);
  await act(async () => apply().click());
  await choose('speech');
  await choose('embed');
  await act(async () => late.resolve(options));
  expect(overwrite).not.toHaveBeenCalled();
});

it('uses the pause and resume receipt, keeps audit warnings and fences a prior read', async () => {
  const { management, change } = await connectManager();
  const late = deferred<ReturnType<typeof accessSnapshot>>();
  management.access.mockReturnValueOnce(late.promise).mockRejectedValue(new Error('offline'));
  const read = manager.refreshAccess();
  management.state.mockRejectedValue(new Error('service unavailable'));
  const paused = accessSnapshot('application', true);
  management.pauseSource.mockResolvedValueOnce({ state: paused, auditDiagnostic: { message: 'unrecorded' } });
  await change('application', true);
  await act(async () => { late.resolve(accessSnapshot('application', false)); await read; });
  expect(manager.access).toBe(paused);
  expect(manager.error).toMatch(/audit record/);
  const resumed = accessSnapshot('application', false);
  management.access.mockResolvedValueOnce(accessSnapshot('application', true));
  management.pauseSource.mockResolvedValueOnce({ state: resumed });
  await change('application', false);
  expect(manager.access).toBe(resumed);
  expect(manager.error).toBeNull();
  expect(management.state).toHaveBeenCalledTimes(1);
  expect(management.access).toHaveBeenCalledTimes(3);
  expect(management.pauseSource.mock.calls).toEqual([['application', true], ['application', false]]);
});

it.each([
  ['version', { sourceRevision: '2' }],
  ['missing version', { sourceRevision: '' }],
  ['application', { appId: 'different.app' }],
  ['origin', { origin: 'https://different.example.test' }],
  ['manager role', { officialManager: true }],
  ['client', { clientId: 'other' }],
  ['state', { state: RemoteSourceAccessState.ALLOWED }],
] as const)('refreshes the list and cancels resume if the displayed %s changed', async (_field, change) => {
  const { connect, management } = await prepareManager();
  const displayed = accessSnapshot('application', true);
  const latest = accessSnapshot('application', true);
  Object.assign(latest.sources[1]!, change);
  management.access.mockResolvedValueOnce(displayed).mockResolvedValueOnce(latest);
  await act(async () => connect.click());
  const resume = host.querySelector<HTMLButtonElement>('button[aria-label="Resume access · application"]')!;
  await act(async () => resume.click());
  expect(management.pauseSource).not.toHaveBeenCalled();
  expect(manager.access).toBe(latest);
  expect(host.textContent).toContain('Access was not resumed');
  expect(manager.connected).toBe(true);
});

it('does not resume from a delayed check after a newer access read wins', async () => {
  const { connect, management } = await prepareManager();
  const previous = accessSnapshot('application', true);
  const delayed = deferred<typeof previous>();
  const latest = accessSnapshot('application', false);
  management.access.mockResolvedValueOnce(previous).mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(latest);
  await act(async () => connect.click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Resume access · application"]')!.click());
  expect(management.pauseSource).not.toHaveBeenCalled();
  await act(async () => { await manager.refreshAccess(); });
  await act(async () => delayed.resolve(previous));
  expect(manager.access).toBe(latest);
  expect(management.pauseSource).not.toHaveBeenCalled();
  expect(host.querySelector('button[aria-label="Pause access · application"]')).toBeTruthy();
  expect(host.textContent).toContain('Access was not resumed');
});

it('withdraws an unverifiable paused row without resuming or disconnecting the owner', async () => {
  const { connect, management } = await prepareManager();
  management.access.mockResolvedValueOnce(accessSnapshot('application', true)).mockRejectedValueOnce(new Error('unavailable'));
  await act(async () => connect.click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Resume access · application"]')!.click());
  expect(management.pauseSource).not.toHaveBeenCalled();
  expect(manager.access).toBeNull();
  expect(manager.connected).toBe(true);
  expect(host.textContent).toContain('Access was not resumed');
  expect(host.querySelector('button[aria-label="Resume access · application"]')).toBeNull();
});

it('drops a delayed pre-resume check after the owner switches primary PCs', async () => {
  const { connect, management } = await prepareManager();
  const previous = accessSnapshot('application', true);
  const delayed = deferred<typeof previous>();
  management.access.mockResolvedValueOnce(previous).mockReturnValueOnce(delayed.promise);
  await act(async () => connect.click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Resume access · application"]')!.click());
  act(() => manager.applyPrimarySnapshot(snapshot('Replacement') as Parameters<typeof manager.applyPrimarySnapshot>[0]));
  await act(async () => delayed.resolve(previous));
  expect(management.pauseSource).not.toHaveBeenCalled();
  expect(manager.primary?.bindingId).toBe('Replacement');
  expect(manager.access).toBeNull();
  expect(manager.error).toBeNull();
});

it('disconnects and reports an expired sign-in without resuming access when the session is gone', async () => {
  const { management, change } = await connectManager();
  management.pauseSource.mockResolvedValueOnce({ state: accessSnapshot('application', true) });
  await change('application', true);
  api.loadAccount.mockResolvedValueOnce(null);
  await change('application', false);
  expect(management.access).toHaveBeenCalledTimes(1);
  expect(management.pauseSource).toHaveBeenCalledExactlyOnceWith('application', true);
  expect(manager.connected).toBe(false);
  expect(host.textContent).toContain(expiredSignIn);
});

it('distinguishes self-pause without a receipt from confirmed pause and unrelated disconnects', async () => {
  const first = await connectManager();
  act(first.close);
  expect(manager.state).toBe('closed');
  expect(manager.error).toBeNull();
  const second = await connectManager();
  second.management.pauseSource.mockImplementationOnce(async () => { second.close(); throw new Error('closed'); });
  await second.change('manager', true);
  expect(manager.state).toBe('closed');
  expect(host.textContent).toMatch(/could not be confirmed.*Nimi Home/);
  const third = await connectManager();
  third.management.pauseSource.mockImplementationOnce(async () => {
    third.close();
    return { state: accessSnapshot('manager', true) };
  });
  await third.change('manager', true);
  expect(manager.connected).toBe(false);
  expect(manager.state).toBe('self-paused');
  expect(host.textContent).toContain('Access for this manager is paused');
  expect(manager.error).toBeNull();
});

it('checks the owner before pausing and ignores a response after primary replacement', async () => {
  const current = await connectManager();
  const pending = deferred<unknown>();
  current.management.pauseSource.mockReturnValueOnce(pending.promise);
  await current.change('application', true);
  expect(current.management.pauseSource).toHaveBeenCalledTimes(1);
  act(() => manager.applyPrimarySnapshot(snapshot('Replacement') as Parameters<typeof manager.applyPrimarySnapshot>[0]));
  await act(async () => {
    pending.resolve({ state: accessSnapshot('application', true), auditDiagnostic: {} });
  });
  expect(manager.access).toBeNull();
  expect(manager.error).toBeNull();
  expect(manager.primary?.bindingId).toBe('Replacement');
  act(() => manager.applyPrimarySnapshot(snapshot('Previous PC') as Parameters<typeof manager.applyPrimarySnapshot>[0]));
  const next = await connectManager();
  api.loadAccount.mockResolvedValueOnce({ id: 'other-account' });
  await next.change('application', true);
  expect(next.management.pauseSource).not.toHaveBeenCalled();
  expect(manager.connected).toBe(false);
  expect(host.textContent).toContain(changedAccount);
});

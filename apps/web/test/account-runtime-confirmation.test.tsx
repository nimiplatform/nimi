import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountRuntime } from '../src/auth/account-runtime.js';
import { AccountManagerProvider } from '../src/auth/account-manager-session.js';

const api = vi.hoisted(() => ({
  getMyPrimaryRuntime: vi.fn(),
  getMyPrimaryRuntimeIntent: vi.fn(),
  confirmMyPrimaryRuntime: vi.fn(),
}));
vi.mock('../src/auth/browser-realm.js', () => ({
  createWebBrowserRealm: () => ({ generated: api }),
  createWebAccountRealm: (owner: string) => {
    expect(owner).toBe(accountId);
    return { generated: api };
  },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));
vi.mock('../src/auth/account-runtime-manager.js', () => ({ AccountRuntimeManager: () => null }));

const accountId = 'account-1';
const intentId = 'intent-1';
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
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
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
          <AccountRuntime accountId={accountId} onVerifyAgain={vi.fn()} />
        </AccountManagerProvider>
      </MemoryRouter>
    </StrictMode>,
  ));
  expect(buttons()).toHaveLength(0);
  await act(async () => initial.resolve(snapshot('Previous PC')));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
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
  expect(host.querySelector('#ac-host-device-name')?.textContent).toBe('Confirmed PC');
  expect(host.querySelector<HTMLButtonElement>('.ac-host-refresh')?.disabled).toBe(false);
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

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
let root: Root | undefined;
function render(node: React.ReactNode) { const container = document.createElement('div'); document.body.append(container); root = createRoot(container); act(() => root!.render(node)); }
function text(value: string) { return document.body.textContent?.includes(value) ?? false; }
function cleanup() { act(() => root?.unmount()); root = undefined; document.body.replaceChildren(); }
import { afterEach, expect, it, vi } from 'vitest';
import { NimiAppAccessGate, NimiAppSessionProvider, NimiConnectionTrigger } from '../src/app/index.js';
import { createNimiAppSession } from '../../core/src/app-session.js';
import type { NimiAppSession, NimiAppSessionSnapshot } from '../../core/src/app-session.js';

afterEach(cleanup);
it.each([
  ['zh', '先在主电脑登录应用并关联 Nimi。', '无需单独创建应用账号'],
  ['en', 'Link Nimi after signing in to the app on your PC.', 'No separate App account'],
] as const)('preserves the app’s sign-in prerequisite in %s', (language, description, conflictingCopy) => {
  const snapshot: NimiAppSessionSnapshot = {
    identity: { status: 'signed-out' }, runtime: { status: 'disconnected' },
    busy: 'none', issue: null, pendingRevocation: false, webView: null,
  };
  const session = { getSnapshot: () => snapshot, subscribe: () => () => {},
    account: { kind: 'app-session' } } as unknown as NimiAppSession;
  render(<NimiAppSessionProvider session={session}>
    <NimiAppAccessGate language={language} webApp={{ description }}>{() => <p>Workspace</p>}</NimiAppAccessGate>
  </NimiAppSessionProvider>);
  expect(text(description)).toBe(true);
  expect(text(conflictingCopy)).toBe(false);
  expect(text('Workspace')).toBe(false);
});
it('retains the Web draft element only for the same view and disables submission while its scope is absent', () => {
  const identity = { status: 'signed-in' as const, user: null, viewKey: 'Alice', signal: new AbortController().signal };
  const first = { viewKey: 'connection-1', client: {} as never, signal: new AbortController().signal };
  let snapshot: NimiAppSessionSnapshot = { identity, runtime: { status: 'connected', scope: first }, busy: 'none', issue: null,
    pendingRevocation: false, webView: { viewKey: 'Alice-PC1', scope: first } };
  let notify = () => {};
  const session = { getSnapshot: () => snapshot, subscribe(callback: () => void) { notify = callback; return () => {}; },
    account: { kind: 'app-session' } } as unknown as NimiAppSession;
  render(<NimiAppSessionProvider session={session}><NimiAppAccessGate retainWebView externalAccountControl>
    {view => <><textarea aria-label="Draft" /><button disabled={!view.scope}>Send</button></>}
  </NimiAppAccessGate></NimiAppSessionProvider>);
  const draft = document.querySelector('textarea')!;
  draft.value = 'Unsent';
  snapshot = { ...snapshot, runtime: { status: 'recovering' }, webView: { viewKey: 'Alice-PC1', scope: null } };
  act(notify); expect(document.querySelector('textarea')).toBe(draft); expect(document.querySelector('button')!.disabled).toBe(true);
  const next = { ...first, viewKey: 'connection-2' };
  snapshot = { ...snapshot, runtime: { status: 'connected', scope: next }, webView: { viewKey: 'Alice-PC1', scope: next } };
  act(notify); expect(document.querySelector('textarea')!.value).toBe('Unsent'); expect(document.querySelector('button')!.disabled).toBe(false);
  snapshot = { ...snapshot, webView: null, runtime: { status: 'disconnected' }, identity: { status: 'signed-out' } };
  act(notify); expect(document.querySelector('textarea')).toBeNull();
});
it('shows recovering status with retry and cancel on default gate and distinguishes icon trigger states', () => {
  const connectRuntime = vi.fn(async () => {}), disconnectRuntime = vi.fn();
  const identity = { status: 'signed-in' as const, user: { displayName: 'Alice' }, viewKey: 'Alice', signal: new AbortController().signal };
  let snapshot: NimiAppSessionSnapshot = {
    identity, runtime: { status: 'recovering' }, busy: 'none', issue: null, pendingRevocation: false, webView: null,
  };
  const listeners = new Set<() => void>();
  const notify = () => { for (const callback of listeners) callback(); };
  const session = {
    getSnapshot: () => snapshot,
    subscribe(callback: () => void) { listeners.add(callback); return () => { listeners.delete(callback); }; },
    connectRuntime, disconnectRuntime, officialWebBaseUrl: 'https://nimi.ai',
    account: { kind: 'app-session', signOut: vi.fn(async () => {}) },
  } as unknown as NimiAppSession;
  render(<NimiAppSessionProvider session={session}>
    <NimiConnectionTrigger language="zh" variant="icon" />
    <NimiAppAccessGate language="zh">{() => <p>Private view</p>}</NimiAppAccessGate>
  </NimiAppSessionProvider>);
  expect(text('正在重新连接')).toBe(true);
  expect(text('尚未连接主 Runtime')).toBe(false);
  const iconButton = document.querySelector('button[data-connection-status="recovering"]')!;
  expect(iconButton).toBeTruthy();
  expect(iconButton.querySelector('.animate-spin')).toBeTruthy();
  act(() => Array.from(document.querySelectorAll('button')).find(button => button.textContent === '立即重试')!.click());
  expect(connectRuntime).toHaveBeenCalledOnce();
  act(() => Array.from(document.querySelectorAll('button')).find(button => button.textContent === '取消连接')!.click());
  expect(disconnectRuntime).toHaveBeenCalledOnce();
  snapshot = { ...snapshot, runtime: { status: 'disconnected' } };
  act(notify);
  const offlineIcon = document.querySelector('button[data-connection-status="disconnected"]')!;
  expect(offlineIcon).toBeTruthy();
  expect(offlineIcon.querySelector('.animate-spin')).toBeNull();
  expect(offlineIcon.getAttribute('aria-label')).not.toContain('可手动重连');
  snapshot = { ...snapshot, webView: { viewKey: 'Alice-PC1', scope: null } };
  act(notify);
  expect(offlineIcon.getAttribute('aria-label')).toContain('主电脑未连接，可手动重连');
});
it('offers sign-out and binding guidance when the signed-in account has no primary Runtime', () => {
  const signOut = vi.fn(async () => {});
  const snapshot: NimiAppSessionSnapshot = {
    identity: { status: 'signed-in', user: { displayName: 'Other account' }, viewKey: 'fixture', signal: new AbortController().signal },
    runtime: { status: 'unavailable' }, busy: 'none', pendingRevocation: false, webView: null,
    issue: { area: 'runtime', message: 'Unbound', reasonCode: 'PRIMARY_RUNTIME_NOT_BOUND' },
  };
  const session = { getSnapshot: () => snapshot, subscribe: () => () => {}, account: { kind: 'app-session', signOut } } as unknown as NimiAppSession;
  render(<NimiAppSessionProvider session={session}><NimiAppAccessGate language="en">{() => <p>Private view</p>}</NimiAppAccessGate></NimiAppSessionProvider>);
  expect(text('Other account')).toBe(true);
  expect(text('Bind a primary Runtime for this account')).toBe(true);
  expect(text('Private view')).toBe(false);
  act(() => Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Sign out of this App')!.click());
  expect(signOut).toHaveBeenCalledOnce();
});
for (const language of ['zh', 'en'] as const) it(language + ' source admission failure directs users to the developer and keeps the raw error in details', () => {
  const message = 'Realm operation getRuntimeClientSource failed with HTTP 400.';
  const snapshot: NimiAppSessionSnapshot = { identity: { status: 'signed-out' }, runtime: { status: 'disconnected' },
    busy: 'none', pendingRevocation: false, webView: null,
    issue: { area: 'identity', message, reasonCode: 'RUNTIME_CLIENT_NOT_ADMITTED', actionHint: 'inspect_realm_http_response' } };
  const session = { getSnapshot: () => snapshot, subscribe: () => () => {}, account: { kind: 'app-session' } } as unknown as NimiAppSession;
  render(<NimiAppSessionProvider session={session}><NimiAppAccessGate language={language}>{() => <p>Private view</p>}</NimiAppAccessGate></NimiAppSessionProvider>);
  const details = document.querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain(message);
  expect(details.textContent).toContain('RUNTIME_CLIENT_NOT_ADMITTED');
  const visibleCopy = Array.from(document.querySelectorAll('p')).filter(node => !node.closest('details')).map(node => node.textContent).join(' ');
  expect(visibleCopy).toContain(language === 'zh' ? '请联系应用开发者检查接入配置' : 'Contact its developer');
  expect(visibleCopy).not.toContain('HTTP 400');
  expect(text('Private view')).toBe(false);
});
for (const area of ['identity', 'runtime'] as const) it(area + ' failure details preserve the owner hint without mounting private content', () => {
  const snapshot: NimiAppSessionSnapshot = { identity: { status: 'signed-in', user: null, viewKey: 'fixture', signal: new AbortController().signal },
    runtime: { status: 'unavailable' }, busy: 'none', pendingRevocation: false, webView: null,
    issue: { area, message: 'The requested operation is unavailable.', reasonCode: 'APP_SCOPE_FORBIDDEN', actionHint: 'review_app_access_in_home' } };
  const session = { getSnapshot: () => snapshot, subscribe: () => () => {}, account: { kind: 'app-session' } } as unknown as NimiAppSession;
  render(<NimiAppSessionProvider session={session}><NimiAppAccessGate>{() => <p>Private view</p>}</NimiAppAccessGate></NimiAppSessionProvider>);
  const details = document.querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain('APP_SCOPE_FORBIDDEN');
  expect(details.textContent).toContain('review_app_access_in_home');
  expect(text('Private view')).toBe(false);
});
it('a signed-in user with temporarily unavailable display still enters the native product; invalidation unmounts it', async () => {
  let ready = true;
  const session = createNimiAppSession({ kind: 'desktop', openAccountOwner: async () => {}, client: {
    auth: { status: async () => ({ sessionBound: ready, state: ready ? 'session-bound' : 'unavailable' }) },
    currentUser: { get: async () => { throw { reasonCode: 'SDK_LOCAL_APP_CURRENT_USER_UNAVAILABLE' }; } },
  } as never });
  render(<NimiAppSessionProvider session={session}><NimiAppAccessGate>{() => <p>Private partner view</p>}</NimiAppAccessGate></NimiAppSessionProvider>);
  await act(async () => session.start()); expect(text('Private partner view')).toBeTruthy();
  ready = false; await act(async () => session.recheck());
  expect(text('Private partner view')).toBe(false);
  expect(text('在 Nimi Home 管理账号')).toBeTruthy();
  session.dispose();
});
it('identity-only content is removed on identity loss even after Runtime was detached', async () => {
  let ready = true;
  const session = createNimiAppSession({ kind: 'desktop', openAccountOwner: async () => {}, client: {
    auth: { status: async () => ({ sessionBound: ready, state: ready ? 'session-bound' : 'account-changed' }) },
    currentUser: { get: async () => ({ displayName: 'A', handle: 'a', avatarUrl: null }) },
  } as never });
  render(<NimiAppSessionProvider session={session}><NimiAppAccessGate requireRuntime={false}><p>Private identity view</p></NimiAppAccessGate></NimiAppSessionProvider>);
  await act(async () => session.start()); act(() => session.disconnectRuntime());
  expect(text('Private identity view')).toBeTruthy();
  ready = false; await act(async () => session.recheck());
  expect(text('Private identity view')).toBe(false); session.dispose();
});
it.each([
  ['zh', '正在等待主电脑响应。', '连接帮助', '如果电脑上的 Nimi Home 显示此应用的接入请求'],
  ['en', 'Waiting for your primary PC to respond.', 'Need help connecting?', 'If Nimi Home on your PC shows an access request from this App'],
] as const)('%s keeps source approval guidance inside optional help while waiting for the PC', (language, status, label, guidance) => {
  const snapshot: NimiAppSessionSnapshot = {
    identity: { status: 'signed-in', user: null, viewKey: 'fixture', signal: new AbortController().signal },
    runtime: { status: 'connecting', stage: 'waiting-for-pc' },
    busy: 'none', pendingRevocation: false, webView: null, issue: null,
  };
  const session = { getSnapshot: () => snapshot, subscribe: () => () => {}, account: { kind: 'app-session' } } as unknown as NimiAppSession;
  render(<NimiAppSessionProvider session={session}><NimiAppAccessGate language={language} externalAccountControl>
    {() => <p>Private view</p>}
  </NimiAppAccessGate></NimiAppSessionProvider>);
  expect(document.querySelector('[role="status"]')?.textContent).toBe(status);
  const help = document.querySelector('details')!;
  const summary = help.querySelector('summary')!;
  expect(summary.textContent).toBe(label);
  expect(help.open).toBe(false);
  act(() => summary.click());
  expect(help.open).toBe(true);
  expect(help.querySelector('p')?.textContent).toContain(guidance);
});

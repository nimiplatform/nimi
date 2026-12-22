import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
// Register the Shell during module loading, before the website's test clock starts.
import '@nimiplatform/app-shell/runtime';
import type { NimiShellElement } from '@nimiplatform/app-shell';
import { connectRemoteRuntime, type RemoteRuntimeAppConnection } from '@nimiplatform/sdk/runtime/remote';
import { createNimiError } from '@nimiplatform/sdk/types';

vi.mock('@nimiplatform/sdk/runtime/remote', () => ({ connectRemoteRuntime: vi.fn() }));

const html = readFileSync(resolve(import.meta.dirname, '../index.html'), 'utf8');
const connect = vi.mocked(connectRemoteRuntime);

function signedIn() {
  return {
    user: { id: 'writer', username: 'Writer', nimiAccountId: 'alice' },
    context: 'site-1',
    nimi: { accountId: 'alice', contextId: 'link-1', expiresAt: new Date(Date.now() + 60_000).toISOString() },
  };
}

let site: Omit<ReturnType<typeof signedIn>, 'nimi'> & { nimi: ReturnType<typeof signedIn>['nimi'] | null };
let shell: NimiShellElement;
let endContexts: string[];
let endPaths: string[];
let closePeer: () => void;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  // jsdom does not implement the modal methods used by the shell's retry gate.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal('BroadcastChannel', class { postMessage() {} close() {} });
  document.documentElement.innerHTML = html;
  site = { ...signedIn(), context: 'initial', nimi: null };
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (path === '/api/session') return Response.json(site);
    if (!['/api/runtime/end', '/api/logout', '/api/unlink'].includes(path)) {
      throw new Error('Unexpected request: ' + path);
    }
    const expected = new Headers(init.headers).get('x-site-context')!;
    endContexts.push(expected);
    endPaths.push(path);
    if (expected !== site.context) return Response.json({ error: 'Stale context' }, { status: 409 });
    // server.invalidate() rotates the site context before endContexts() settles.
    site = { ...site, context: 'site-' + (endContexts.length + 1), nimi: null };
    return endContexts.length === 1
      ? Response.json({ error: 'Revocation not confirmed' }, { status: 400 })
      : Response.json({ ok: true });
  }));
  await import('./client.ts');
  shell = document.querySelector<NimiShellElement>('nimi-shell')!;
  await shell.session!.recheck();
});

beforeEach(async () => {
  site = signedIn();
  endContexts = [];
  endPaths = [];
  connect.mockImplementation(async (_session, options) => {
    let closed = false;
    closePeer = () => {
      if (closed) return;
      closed = true;
      options?.onState?.('closed');
    };
    return {
      role: 'app', close: closePeer, get closed() { return closed; },
      features: { modelSettings: false, localAgents: false, agentManagement: false },
    } as RemoteRuntimeAppConnection;
  });
  await shell.session!.recheck();
  await shell.session!.connectRuntime();
  expect(shell.scope).not.toBeNull();
});

afterEach(async () => {
  site = { ...signedIn(), context: 'between-tests', nimi: null };
  await shell.session!.recheck();
  connect.mockReset();
});

afterAll(() => {
  shell?.session?.dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('keeps one scope across checks and releases it before reporting a retained disconnect', async ({ onTestFinished }) => {
  const session = shell.session!;
  const view = shell.snapshot.view!;
  const scope = shell.scope!;
  const draft = document.querySelector('textarea')!;
  draft.value = 'unfinished';
  const events: unknown[] = [];
  const observer = new AbortController();
  onTestFinished(() => observer.abort());
  shell.addEventListener('nimi:scope-change', ({ detail }) => {
    events.push([detail.reason, detail.retained, scope.signal.aborted]);
  }, { signal: observer.signal });
  await session.recheck();
  expect(shell.scope).toBe(scope);
  expect(events).toEqual([]);
  closePeer();
  expect(scope.signal.aborted).toBe(true);
  expect(events).toEqual([['transient-disconnect', true, true]]);
  expect(shell.snapshot.view).toEqual({ viewKey: view.viewKey, scope: null });
  expect(shell.snapshot.webView).toBe(shell.snapshot.view);
  expect(shell.requireRuntime({ silent: true }).ok).toBe(false);
  expect(draft.value).toBe('unfinished');
  await session.connectRuntime();
  expect(shell.snapshot.view?.viewKey).toBe(view.viewKey);
  expect(shell.scope).not.toBe(scope);
  expect(shell.scope!.signal.aborted).toBe(false);
  expect(events[1]).toEqual(['connected', true, true]);
  expect(connect).toHaveBeenCalledTimes(2);
  session.disconnectRuntime();
  expect(shell.snapshot.view).toBeNull();
  expect(events.at(-1)).toEqual(['manual-disconnect', false, true]);
});

it('retains a suspended draft but drops the view on a denied reconnection', async () => {
  const scope = shell.scope!;
  shell.session!.suspendRuntime();
  expect(scope.signal.aborted).toBe(true);
  expect(shell.snapshot.view?.scope).toBeNull();
  connect.mockImplementationOnce(async (_session, options) => {
    options?.onState?.('closed');
    throw createNimiError({ source: 'realm', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', message: 'Paused' });
  });
  await shell.session!.connectRuntime();
  expect(shell.snapshot).toMatchObject({ revoked: true, view: null, webView: null });
  expect(document.querySelector('main')!.hasAttribute('inert')).toBe(true);
  await shell.session!.connectRuntime();
  expect(shell.snapshot.revoked).toBe(false);
  expect(document.getElementById('notice')!.hidden).toBe(true);
});

it('retains the view when an outage lasts through the next website poll', async () => {
  const viewKey = shell.snapshot.view!.viewKey;
  closePeer();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
  await vi.advanceTimersByTimeAsync(5000);
  expect(shell.snapshot.view).toEqual({ viewKey, scope: null });
  expect(shell.snapshot.revoked).toBe(false);
  await shell.session!.connectRuntime();
  expect(shell.snapshot.view?.viewKey).toBe(viewKey);
});

it('ends retention and locks the workspace when the verified identity expires', async () => {
  const identity = shell.snapshot.identity;
  if (identity.status !== 'signed-in') throw new Error('Expected a verified identity');
  closePeer();
  expect(identity.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(identity.signal.aborted).toBe(true);
  expect(shell.snapshot).toMatchObject({ revoked: true, view: null, webView: null });
  expect(document.querySelector('main')!.hasAttribute('inert')).toBe(true);
});

it('ignores a poll failure that arrives after reconnection', async () => {
  let finishPoll!: (response: Response) => void;
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { finishPoll = resolve; }));
  await vi.advanceTimersByTimeAsync(5000);
  closePeer();
  await shell.session!.connectRuntime();
  const fresh = shell.scope!;
  finishPoll(new Response(null, { status: 503 }));
  await vi.advanceTimersByTimeAsync(0);
  expect(fresh.signal.aborted).toBe(false);
  expect(shell.scope).toBe(fresh);
});

async function failSignOut() {
  const account = shell.session!.account;
  if (account.kind !== 'app-session') throw new Error('Expected website session');
  await account.signOut();
  expect(shell.snapshot).toMatchObject({ pendingRevocation: true, revoked: true, view: null, busy: 'none' });
  expect(endContexts).toEqual(['site-1']);
  expect(document.querySelector('main')!.hasAttribute('inert')).toBe(true);
  return account;
}

it('uses the rotated site context on the first explicit retry without waiting for the poll', async () => {
  await failSignOut();
  const retry = [...shell.shadowRoot!.querySelectorAll('button')]
    .find(b => /重试退出登录|Retry sign-out/.test(b.textContent));
  expect(retry?.disabled).toBe(false);
  retry!.click();
  await vi.waitFor(() => expect(endContexts).toHaveLength(2));
  expect(endContexts).toEqual(['site-1', 'site-2']);
  expect(shell.snapshot).toMatchObject({ pendingRevocation: false, revoked: false, identity: { status: 'signed-out' } });
  expect(document.querySelector('main')!.hasAttribute('inert')).toBe(false);
  expect(document.getElementById('notice')!.hidden).toBe(true);
});

it('keeps the workspace locked and sends no write if the retry cannot verify the current login', async () => {
  const account = await failSignOut();
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
  await account.signOut();
  expect(endContexts).toEqual(['site-1']);
  expect(shell.snapshot).toMatchObject({ pendingRevocation: true, busy: 'none', revoked: true });
  expect(document.querySelector('main')!.hasAttribute('inert')).toBe(true);
  await account.signOut();
  expect(endContexts).toEqual(['site-1', 'site-2']);
  expect(shell.snapshot.pendingRevocation).toBe(false);
});

it('never applies the previous sign-out to a replacement login', async () => {
  const account = await failSignOut();
  site = { ...signedIn(), context: 'new-site', nimi: { ...signedIn().nimi, contextId: 'new-link' } };
  await account.signOut();
  expect(endContexts).toEqual(['site-1']);
  expect(shell.snapshot.identity.status).toBe('signed-in');
  expect(document.getElementById('notice')!.hidden).toBe(true);
});

it('does not retry unlink after the linked Nimi account changes', async () => {
  document.getElementById('unlink')!.click();
  await vi.waitFor(() => expect(shell.snapshot.pendingRevocation).toBe(true));
  site = { context: 'another-link', user: { ...site.user, nimiAccountId: 'bob' }, nimi: null };
  const account = shell.session!.account;
  if (account.kind !== 'app-session') throw new Error('Expected website session');
  await account.signOut();
  expect(endPaths).toEqual(['/api/unlink']);
  expect(shell.snapshot.pendingRevocation).toBe(false);
});

it.each(['logout', 'unlink'])('retries the requested %s operation only on an explicit click', async (action) => {
  document.getElementById(action)!.click();
  await vi.waitFor(() => expect(shell.snapshot.pendingRevocation).toBe(true));
  await vi.advanceTimersByTimeAsync(5000);
  expect(endPaths).toEqual(['/api/' + action]);
  const account = shell.session!.account;
  if (account.kind !== 'app-session') throw new Error('Expected website session');
  await account.signOut();
  expect(endPaths).toEqual(['/api/' + action, '/api/' + action]);
  expect(endContexts).toEqual(['site-1', 'site-2']);
  expect(shell.snapshot.pendingRevocation).toBe(false);
});

// @vitest-environment-options {"url":"https://editor.example/"}
import { expect, it, vi } from 'vitest';
import { createWebNimiAppSession } from '../src/app/web.js';

function createContext() {
  const origin = 'https://editor.example';
  return {
    origin,
    context: {
      realmEnvironmentId: 'unit', appId: 'test.editor', clientId: 'test.editor.web', accountId: 'A',
      contextId: 'ctx-A', displayName: 'Alice', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      primary: null, stunUrls: [], source: { kind: 'web', role: 'app', appId: 'test.editor', clientId: 'test.editor.web',
        origin, redirectUri: origin + '/', displayName: 'Editor', sourceRevision: 1, capabilityContractRefs: [], appAccess: [] },
    },
  };
}

it('throttles rapid window focus rechecks (15s cooldown), bypasses on online, and works without navigator.locks', async () => {
  const { origin, context } = createContext();
  const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  // Exercise the graceful in-tab mutex fallback when Web Locks API is absent.
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  let now = 1_000_000;
  const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
  context.expiresAt = new Date(now + 60_000).toISOString();
  const revoked = Promise.withResolvers<Response>();
  let holdNext = false;
  const fetch = vi.fn(async () => holdNext ? revoked.promise : Response.json(context));
  const session = createWebNimiAppSession({
    appId: context.appId, clientId: context.clientId, realmEnvironmentId: context.realmEnvironmentId,
    realmBaseUrl: origin, redirectUri: origin + '/', officialWebBaseUrl: 'https://nimi.example',
    credentialMode: 'same-origin-cookie', autoConnect: false, fetch,
  });
  try {
    await session.start();
    expect(session.getSnapshot().identity.status).toBe('signed-in');
    const current = session.getSnapshot().identity;
    if (current.status !== 'signed-in') throw new Error('Expected a verified account');
    // Only 1 /context request during start() — no redundant second read after restore.
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockClear();

    // First foreground focus runs immediately.
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    // Rapid follow-up focus/visibilitychange within 15s cooldown are throttled.
    now += 5_000;
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(fetch).toHaveBeenCalledTimes(1);

    // Online event bypasses the 15s cooldown immediately.
    holdNext = true;
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    // Overlapping focus during in-flight check is coalesced.
    now += 20_000;
    window.dispatchEvent(new Event('focus'));
    revoked.resolve(Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 }));
    await vi.waitFor(() => expect(session.getSnapshot().identity.status).toBe('signed-out'));
    expect(current.signal.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    session.dispose();
    window.dispatchEvent(new Event('online'));
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    nowSpy.mockRestore();
    session.dispose(); localStorage.clear(); sessionStorage.clear();
    if (locks) Object.defineProperty(navigator, 'locks', locks);
    else Reflect.deleteProperty(navigator, 'locks');
  }
});

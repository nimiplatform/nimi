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

it('defers a foreground recheck inside the 15s cooldown to fire once elapsed, and cancels on hide or dispose', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(1_000_000));
  const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  let visibility: DocumentVisibilityState = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  const { origin, context } = createContext();
  context.expiresAt = new Date(1_000_000 + 120_000).toISOString();
  let revoked = false;
  const fetch = vi.fn(async () =>
    revoked
      ? Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 })
      : Response.json(context),
  );
  const session = createWebNimiAppSession({
    appId: context.appId, clientId: context.clientId, realmEnvironmentId: context.realmEnvironmentId,
    realmBaseUrl: origin, redirectUri: origin + '/', officialWebBaseUrl: 'https://nimi.example',
    credentialMode: 'same-origin-cookie', autoConnect: false, fetch,
  });
  try {
    await session.start();
    expect(session.getSnapshot().identity.status).toBe('signed-in');
    fetch.mockClear();

    // First focus executes immediately (T=0).
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    // Focus at T+5s hits cooldown -> schedules ONE trailing check at T+15s (remaining 10s).
    await vi.advanceTimersByTimeAsync(5_000);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(3_000); // T+8s
    // A second focus inside cooldown does not extend or duplicate the trailing timer.
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(6_999); // T+14.999s
    expect(fetch).toHaveBeenCalledTimes(1);

    // At T+15s, the trailing recheck fires automatically while visible.
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);

    // Next focus inside cooldown followed by tab hide cancels the deferred timer cleanly.
    await vi.advanceTimersByTimeAsync(4_000);
    window.dispatchEvent(new Event('focus'));
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetch).toHaveBeenCalledTimes(2);

    // Return visible triggers an immediate check (cooldown already passed), then another
    // cooldown-deferred focus catches cross-origin revocation once elapsed.
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(3);

    revoked = true;
    await vi.advanceTimersByTimeAsync(2_000);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(13_000);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(session.getSnapshot().identity.status).toBe('signed-out');

    // Dispose cancels any pending deferred recheck.
    session.dispose();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally {
    session.dispose();
    localStorage.clear();
    sessionStorage.clear();
    if (visibilityDescriptor) Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
    else Reflect.deleteProperty(document, 'visibilityState');
    vi.useRealTimers();
  }
});

it('schedules a trailing recheck when a foreground return arrives while an earlier recheck is still in flight', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(1_000_000));
  const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  let visibility: DocumentVisibilityState = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  const { origin, context } = createContext();
  context.expiresAt = new Date(1_000_000 + 120_000).toISOString();
  const inFlight = Promise.withResolvers<Response>();
  let call = 0;
  const fetch = vi.fn(async () => {
    call += 1;
    if (call === 1) return Response.json(context); // initial start()
    if (call === 2) return inFlight.promise; // slow first foreground recheck (returns stale 200)
    return Response.json({ reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' }, { status: 401 });
  });
  const session = createWebNimiAppSession({
    appId: context.appId, clientId: context.clientId, realmEnvironmentId: context.realmEnvironmentId,
    realmBaseUrl: origin, redirectUri: origin + '/', officialWebBaseUrl: 'https://nimi.example',
    credentialMode: 'same-origin-cookie', autoConnect: false, fetch,
  });
  try {
    await session.start();
    expect(session.getSnapshot().identity.status).toBe('signed-in');
    expect(fetch).toHaveBeenCalledTimes(1);

    // First foreground return starts an in-flight recheck at T=0.
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);

    // User switches away, revokes cross-origin, and returns at T+2s while first recheck is still in flight.
    await vi.advanceTimersByTimeAsync(2_000);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));

    // First recheck returns stale 200 OK at T+3s -> must schedule a single trailing recheck for T+15s.
    await vi.advanceTimersByTimeAsync(1_000);
    inFlight.resolve(Response.json(context));
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().identity.status).toBe('signed-in');
    expect(fetch).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(11_999);
    expect(fetch).toHaveBeenCalledTimes(2);

    // At T+15s, the trailing recheck observes the cross-origin revocation and clears identity.
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(session.getSnapshot().identity.status).toBe('signed-out');
  } finally {
    session.dispose();
    localStorage.clear();
    sessionStorage.clear();
    if (visibilityDescriptor) Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
    else Reflect.deleteProperty(document, 'visibilityState');
    vi.useRealTimers();
  }
});

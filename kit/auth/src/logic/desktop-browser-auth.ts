import type { ShellOAuthCodeBridge } from '@nimiplatform/kit/core/oauth';
import { DESKTOP_CALLBACK_TIMEOUT_MS } from './oauth-helpers.js';
import { createDesktopCallbackRedirectUri } from './desktop-callback-helpers.js';
import { authMessage } from './auth-copy.js';

/**
 * Result of `performDesktopBrowserAuth`.
 *
 * The runtime account broker is the only admitted path: Realm redirects the user agent directly to
 * the loopback redirect_uri with a raw OAuth `code` and `state`, the runtime
 * exchanges the code with the realm token endpoint, and the desktop receives
 * the projected account material — never the raw access/refresh tokens
 * (rule.nimi.runtime.protected-session.r029).
 */
export type DesktopBrowserAuthResult = {
  user: Record<string, unknown> | null;
};

/**
 * The person stopped waiting on this device. This is not a Runtime login
 * cancellation: an attempt that was never completed expires with its owner,
 * and a completion already submitted is decided by the Runtime account
 * projection.
 */
export class DesktopBrowserAuthWaitEndedError extends Error {
  constructor() {
    super('The local wait for browser sign-in ended.');
    this.name = 'DesktopBrowserAuthWaitEndedError';
  }
}

export function isDesktopBrowserAuthWaitEnded(error: unknown): boolean {
  return error instanceof DesktopBrowserAuthWaitEndedError;
}

function untilWaitEnds<T>(task: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return task;
  if (signal.aborted) {
    void task.catch(() => undefined);
    return Promise.reject(new DesktopBrowserAuthWaitEndedError());
  }
  return new Promise<T>((resolve, reject) => {
    const end = () => reject(new DesktopBrowserAuthWaitEndedError());
    signal.addEventListener('abort', end, { once: true });
    task.then(
      (value) => { signal.removeEventListener('abort', end); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', end); reject(error); },
    );
  });
}

function isSecureOrLoopbackAuthorizationUrl(url: URL): boolean {
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
}

export function validateRuntimeOAuthAuthorizationUrl(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw) {
    throw new Error('Runtime account login did not return an OAuth authorization URL');
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Runtime account login returned an invalid OAuth authorization URL');
  }

  if (!isSecureOrLoopbackAuthorizationUrl(parsed)) {
    throw new Error('Runtime account login returned an insecure OAuth authorization URL');
  }
  if (parsed.hostname === 'auth.nimi.invalid') {
    throw new Error('Runtime account login returned an unavailable OAuth authority');
  }
  if (parsed.hash) {
    throw new Error('Runtime account login returned an OAuth authorization URL with a fragment');
  }
  if (parsed.pathname.replace(/\/+$/, '') !== '/api/auth/oauth/authorize') {
    throw new Error('Runtime account login returned a non-authorize OAuth URL');
  }
  if (parsed.searchParams.has('desktop_callback') || parsed.searchParams.has('desktop_state')) {
    throw new Error('Runtime account login returned a retired desktop relay URL');
  }

  return parsed.toString();
}

/**
 * Drive the desktop web authentication handshake end-to-end:
 *
 * 1. Pick a random loopback redirect_uri.
 * 2. Ask the runtime account broker to begin a login attempt; the runtime
 *    returns a fully-formed realm OAuth authorize URL (with PKCE S256
 *    challenge, client_id, redirect_uri, state). The desktop kit MUST use
 *    that URL verbatim — no fallback URL construction is admitted.
 * 3. Spawn the standard shell loopback listener and open the user agent at the
 *    runtime-supplied authorize URL.
 * 4. Realm authorizes the user and 302-redirects the user agent directly to
 *    the loopback redirect_uri with `code` + `state`.
 * 5. Runtime broker.complete exchanges the code with the realm token
 *    endpoint and persists the account material into runtime custody.
 *
 * The kit/desktop never observes access tokens or refresh tokens at any
 * stage of this flow.
 */
// @nimi-authority: rule.nimi.desktop.bridge-ipc.r021
export async function performDesktopBrowserAuth(
  bridge: ShellOAuthCodeBridge,
  options: {
    timeoutMs?: number;
    onOpened?: () => void;
    /** Receives a way to open the same, still-valid authorization URL again. */
    onBrowserOpened?: (reopen: () => Promise<boolean>) => void;
    /** Ends the local wait; a late callback then never reaches complete. */
    signal?: AbortSignal;
    runtimeAccountBroker: {
      begin: (input: {
        callbackUrl: string;
        timeoutMs: number;
      }) => Promise<{
        loginAttemptId: string;
        authorizationUrl: string;
        state: string;
        nonce: string;
      }>;
      complete: (input: {
        loginAttemptId: string;
        code: string;
        state: string;
        nonce: string;
        callbackUrl: string;
      }) => Promise<{
        user: Record<string, unknown> | null;
      }>;
    };
  },
): Promise<DesktopBrowserAuthResult> {
  if (!bridge.hasShellHostInvoke()) {
    throw new Error(authMessage('desktopBrowserAuthUnsupported'));
  }

  const signal = options.signal;
  if (signal?.aborted) throw new DesktopBrowserAuthWaitEndedError();
  const callbackUrl = createDesktopCallbackRedirectUri();
  const timeoutMs = options.timeoutMs ?? DESKTOP_CALLBACK_TIMEOUT_MS;
  const runtimeBroker = options.runtimeAccountBroker;

  const runtimeAttempt = await untilWaitEnds(runtimeBroker.begin({ callbackUrl, timeoutMs }), signal);
  if (signal?.aborted) throw new DesktopBrowserAuthWaitEndedError();
  const launchUrl = validateRuntimeOAuthAuthorizationUrl(runtimeAttempt.authorizationUrl);
  const expectedState = String(runtimeAttempt.state || '').trim();
  if (!expectedState) {
    throw new Error(authMessage('desktopBrowserStateInvalid'));
  }

  const listener = new AbortController();
  const closeListener = () => listener.abort();
  signal?.addEventListener('abort', closeListener, { once: true });
  let callbackReceived = false;
  try {
    const callbackTask = bridge.oauthListenForCode({ redirectUri: callbackUrl, expectedState, timeoutMs }, listener.signal);
    // If the host fails to listen while the browser open is pending, retire
    // this wait as soon as either operation fails.
    const opened = async () => {
      if (signal?.aborted) throw new DesktopBrowserAuthWaitEndedError();
      try {
        const result = await bridge.openExternalUrl(launchUrl);
        if (!result.opened) throw new Error('Browser did not open');
      } catch (cause) {
        throw Object.assign(new Error(authMessage('desktopBrowserOpenFailed'), { cause }), {
          reasonCode: 'desktop-browser-open-failed',
        });
      }
      if (listener.signal.aborted) return;
      options.onOpened?.();
      options.onBrowserOpened?.(async () => !listener.signal.aborted && (await bridge.openExternalUrl(launchUrl)).opened);
    };
    const [callback] = await untilWaitEnds(Promise.all([callbackTask, opened()]), signal);
    if (signal?.aborted) throw new DesktopBrowserAuthWaitEndedError();
    callbackReceived = true;
    closeListener();
    if (callback.error) {
      throw new Error(callback.error);
    }

    const actualState = String(callback.state || '').trim();
    if (actualState !== expectedState) {
      throw new Error(authMessage('desktopBrowserStateInvalid'));
    }

    const code = String(callback.code || '').trim();
    if (!code) {
      throw new Error(authMessage('desktopBrowserCodeMissing'));
    }

    const completion = await runtimeBroker.complete({
      loginAttemptId: runtimeAttempt.loginAttemptId,
      code,
      state: expectedState,
      nonce: runtimeAttempt.nonce,
      callbackUrl,
    });

    return { user: completion.user };
  } finally {
    closeListener();
    signal?.removeEventListener('abort', closeListener);
    // Return to Desktop after the account result is ready, including a rejected
    // callback. A window activation failure must not replace the account result.
    if (callbackReceived && !signal?.aborted) await bridge.focusMainWindow().catch(() => undefined);
  }
}

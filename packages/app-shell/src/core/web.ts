import {
  completeRuntimeClientLogin,
  prepareRuntimeClientLogin,
  restoreRuntimeClientSession,
} from '@nimiplatform/sdk/realm/runtime-client';
import {
  createNimiAppSession,
  type NimiRemoteAppPlatform,
  type WebAppContextChange,
  type WebAppRevisit,
} from './app-session.js';
import type { NimiAppSession, NimiRemoteAppConfig } from './types.js';

const FOREGROUND_RECHECK_COOLDOWN_MS = 15_000;

async function lazyConnectRemoteRuntime(
  ...args: Parameters<typeof import('@nimiplatform/sdk/runtime/remote').connectRemoteRuntime>
): ReturnType<typeof import('@nimiplatform/sdk/runtime/remote').connectRemoteRuntime> {
  const { connectRemoteRuntime } = await import('@nimiplatform/sdk/runtime/remote');
  return connectRemoteRuntime(...args);
}

function browserCookieSession(
  config: NimiRemoteAppConfig,
  onCrossTabChange: () => void,
): NonNullable<NimiRemoteAppPlatform['web']> {
  const { clientId } = config;
  const channelName = `nimi.app-session:${clientId}`;
  const attemptKey = `${channelName}:attempt`;
  const establishedKey = `${channelName}:context`;
  const revisitKey =
    `${channelName}:revisit:`
    + JSON.stringify([config.realmEnvironmentId, config.realmBaseUrl, config.appId, config.redirectUri]);
  const disconnectKey = `${revisitKey}:disconnected`;
  const revisitStorage = () => (config.accountBinding ? sessionStorage : localStorage);
  const revocationKey = (contextId: string) => `${channelName}:sign-out:${contextId}`;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(channelName) : null;
  let fallbackLock: Promise<unknown> = Promise.resolve();

  function runInTabLock<T>(work: () => Promise<T>): Promise<T> {
    const next = fallbackLock.then(work, work);
    fallbackLock = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function accept(value: unknown, listener: (event: WebAppContextChange) => void) {
    if (typeof value !== 'object' || value === null || !('kind' in value) || !('contextId' in value)) return;
    if (
      (value.kind === 'ended' || value.kind === 'established')
      && typeof value.contextId === 'string'
      && value.contextId
    ) {
      if (value.kind === 'established') {
        try {
          const latest = localStorage.getItem(establishedKey);
          if (latest && latest !== value.contextId) return;
        } catch {
          // Invalidate locally if browser storage cannot confirm the event order.
        }
      }
      onCrossTabChange();
      listener({ kind: value.kind, contextId: value.contextId });
    }
  }

  return {
    restore: restoreRuntimeClientSession,
    exclusive(work) {
      if (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function') {
        return navigator.locks.request(channelName, work);
      }
      return runInTabLock(work);
    },
    rememberAttempt(state) {
      localStorage.setItem(attemptKey, state);
    },
    isCurrentAttempt: (state) => localStorage.getItem(attemptKey) === state,
    forgetAttempt(state) {
      if (localStorage.getItem(attemptKey) === state) localStorage.removeItem(attemptKey);
    },
    isRevocationPending: (contextId) =>
      sessionStorage.getItem(revocationKey(contextId)) === '1'
      || localStorage.getItem(revocationKey(contextId)) === '1',
    confirmRevocation(contextId) {
      try {
        sessionStorage.removeItem(revocationKey(contextId));
        localStorage.removeItem(revocationKey(contextId));
      } catch {
        // A server-confirmed ended context can no longer be restored.
      }
    },
    rememberRevisit(hint) {
      try {
        revisitStorage().setItem(revisitKey, JSON.stringify(hint));
      } catch {
        // A later visit can sign in explicitly.
      }
    },
    isOfficialLaunchHandoff() {
      try {
        return new URLSearchParams(window.location.search).get('nimi_launch') === '1';
      } catch {
        return false;
      }
    },
    isDisconnected(id) {
      try {
        return revisitStorage().getItem(disconnectKey) === id;
      } catch {
        return false;
      }
    },
    setDisconnected(id, value) {
      const storage = revisitStorage();
      if (value) storage.setItem(disconnectKey, id);
      else if (storage.getItem(disconnectKey) === id) storage.removeItem(disconnectKey);
    },
    takeRevisit() {
      try {
        const storage = revisitStorage();
        const value = storage.getItem(revisitKey);
        storage.removeItem(revisitKey);
        if (!value) return null;
        const hint: Partial<WebAppRevisit> | null = JSON.parse(value);
        const established = localStorage.getItem(establishedKey);
        if (
          !hint
          || typeof hint.accountId !== 'string'
          || typeof hint.contextId !== 'string'
          || !hint.contextId
          || (established && established !== hint.contextId)
          || typeof hint.expiresAt !== 'string'
          || !Number.isFinite(Date.parse(hint.expiresAt))
          || typeof hint.sourceRevision !== 'number'
          || !Number.isSafeInteger(hint.sourceRevision)
          || hint.sourceRevision <= 0
          || (hint.localUser !== null && typeof hint.localUser !== 'string')
        ) {
          return null;
        }
        return {
          accountId: hint.accountId,
          contextId: hint.contextId,
          expiresAt: hint.expiresAt,
          sourceRevision: hint.sourceRevision,
          localUser: hint.localUser,
        };
      } catch {
        return null;
      }
    },
    returnPath() {
      const params = new URLSearchParams(window.location.search);
      params.delete('nimi_launch');
      const search = params.toString();
      return window.location.pathname + (search ? `?${search}` : '') + window.location.hash;
    },
    notify(event) {
      if (event.kind === 'ended') {
        try {
          sessionStorage.setItem(revocationKey(event.contextId), '1');
        } catch {
          // Still record the intent in origin storage and revoke on the server.
        }
      }
      try {
        if (event.kind === 'established') {
          const previous = localStorage.getItem(establishedKey);
          localStorage.setItem(establishedKey, event.contextId);
          if (previous && previous !== event.contextId) localStorage.removeItem(revocationKey(previous));
        } else {
          localStorage.setItem(revocationKey(event.contextId), '1');
          try {
            const storage = revisitStorage();
            const saved = storage.getItem(revisitKey);
            if (saved && JSON.parse(saved)?.contextId === event.contextId) storage.removeItem(revisitKey);
          } catch {
            // A corrupt return hint must not interrupt cross-tab sign-out.
          }
        }
        if (!channel) {
          localStorage.setItem(channelName, JSON.stringify(event));
          localStorage.removeItem(channelName);
        }
      } catch {
        // The foreground check uses the verified server context.
      }
      try {
        channel?.postMessage(event);
      } catch {
        // The tab can close during the exchange.
      }
    },
    subscribe(listener) {
      if (channel) {
        channel.onmessage = (event) => accept(event.data, listener);
        return () => channel.close();
      }
      const onStorage = (event: StorageEvent) => {
        if (event.storageArea !== localStorage || event.key !== channelName || !event.newValue) return;
        try {
          accept(JSON.parse(event.newValue), listener);
        } catch {
          // Unrelated site storage is not session evidence.
        }
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    },
  };
}

// @nimi-authority: rule.nimi.platform.ui-design-system.remote-app-session
export function createWebNimiAppSession(
  config: NimiRemoteAppConfig,
  center?: NimiRemoteAppPlatform['center'],
): NimiAppSession {
  const enableTunnel =
    config.enableTunnel !== undefined
      ? config.enableTunnel
      : config.remoteAccess?.mode === 'pc-app-tunnel'
        || Boolean(config.remoteAccess?.routes?.length);
  const resolvedConfig: NimiRemoteAppConfig = enableTunnel
    ? { ...config, enableTunnel: true }
    : config;
  let forceNextForegroundCheck = false;
  const web =
    resolvedConfig.credentialMode === 'same-origin-cookie'
      ? browserCookieSession(resolvedConfig, () => {
          forceNextForegroundCheck = true;
        })
      : undefined;
  const session = createNimiAppSession({
    kind: 'remote',
    sourceKind: 'web',
    config: resolvedConfig,
    center,
    web,
    storage: window.sessionStorage,
    callbackUrl: () => window.location.href,
    navigate: (url) => window.location.assign(url),
    clearCallback(returnPath) {
      const destination = new URL(config.redirectUri);
      if (returnPath?.startsWith('/') && !returnPath.startsWith('//')) {
        const restored = new URL(returnPath, destination);
        if (
          restored.origin === destination.origin
          && !restored.searchParams.has('code')
          && !restored.searchParams.has('state')
          && !restored.searchParams.has('error')
        ) {
          restored.searchParams.delete('nimi_launch');
          window.history.replaceState(null, '', restored.href);
          return;
        }
      }
      window.history.replaceState(null, '', destination.href);
    },
    prepare: prepareRuntimeClientLogin,
    complete: completeRuntimeClientLogin,
    connect: lazyConnectRemoteRuntime,
  });

  let disposed = false;
  let reconnectOnReturn = false;
  let lastForegroundCheckAt = 0;
  let deferredForegroundTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingForegroundRecheck = false;
  let pendingForegroundForce = false;

  const clearDeferredForeground = () => {
    if (deferredForegroundTimer !== null) {
      clearTimeout(deferredForegroundTimer);
      deferredForegroundTimer = null;
    }
  };

  const hide = (event: PageTransitionEvent) => {
    clearDeferredForeground();
    pendingForegroundRecheck = false;
    pendingForegroundForce = false;
    if (!event.persisted) {
      dispose();
      return;
    }
    const status = session.getSnapshot().runtime.status;
    if (status === 'connected' || status === 'connecting' || status === 'recovering') {
      reconnectOnReturn = Boolean(web);
      session.suspendRuntime();
    }
  };

  let checkingForeground = false;
  const resume = async (force = false) => {
    if (disposed || document.visibilityState !== 'visible') {
      clearDeferredForeground();
      pendingForegroundRecheck = false;
      pendingForegroundForce = false;
      return;
    }
    if (checkingForeground) {
      pendingForegroundRecheck = true;
      if (force) pendingForegroundForce = true;
      return;
    }
    const now = Date.now();
    const elapsed = now - lastForegroundCheckAt;
    if (
      !force
      && !forceNextForegroundCheck
      && !reconnectOnReturn
      && lastForegroundCheckAt > 0
      && elapsed >= 0
      && elapsed < FOREGROUND_RECHECK_COOLDOWN_MS
    ) {
      if (deferredForegroundTimer === null) {
        deferredForegroundTimer = setTimeout(() => {
          deferredForegroundTimer = null;
          if (!disposed && document.visibilityState === 'visible') void resume(true);
        }, FOREGROUND_RECHECK_COOLDOWN_MS - elapsed);
      }
      return;
    }
    clearDeferredForeground();
    checkingForeground = true;
    forceNextForegroundCheck = false;
    lastForegroundCheckAt = now;
    try {
      await session.recheck();
      if (
        reconnectOnReturn
        && session.getSnapshot().identity.status === 'signed-in'
        && session.getSnapshot().runtime.status === 'disconnected'
      ) {
        reconnectOnReturn = false;
        await session.connectRuntime();
      }
    } finally {
      checkingForeground = false;
      if (pendingForegroundRecheck) {
        const nextForce = pendingForegroundForce;
        pendingForegroundRecheck = false;
        pendingForegroundForce = false;
        if (!disposed && document.visibilityState === 'visible') void resume(nextForce);
      }
    }
  };

  const onForeground = () => {
    void resume(false);
  };
  const onOnline = () => {
    forceNextForegroundCheck = true;
    void resume(true);
  };
  const show = (event: PageTransitionEvent) => {
    if (event.persisted) session.cancelSignIn();
    void resume(event.persisted);
  };

  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  window.addEventListener('focus', onForeground);
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onForeground);

  function dispose() {
    disposed = true;
    clearDeferredForeground();
    pendingForegroundRecheck = false;
    pendingForegroundForce = false;
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', show);
    window.removeEventListener('focus', onForeground);
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onForeground);
    session.dispose();
  }

  return Object.freeze({ ...session, dispose });
}

export type { NimiRemoteAppConfig } from './types.js';

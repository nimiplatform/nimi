import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  completeRuntimeClientLogin,
  matchesRuntimeClientCallback,
  prepareRuntimeClientLogin,
  type RuntimeClientLoginOptions,
  type RuntimeClientLoginTransaction,
  type RuntimeClientSession,
} from '@nimiplatform/sdk/realm/runtime-client';
import type { RemoteRuntimeConnection, RemoteRuntimeConnectOptions } from '@nimiplatform/sdk/runtime/remote';
import { RuntimeServiceMode, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { createWebBrowserRealm, webRealmOrigin } from './browser-realm.js';
import { loadWebCurrentAccount } from './web-account-adapter.js';
import { onAccountForeground } from './account-foreground.js';
import { admittedDestination } from './account-center-model.js';

export type ManagerConnection = Extract<RemoteRuntimeConnection, { role: 'official_manager' }>;
export type ManagerState =
  | Parameters<NonNullable<RemoteRuntimeConnectOptions['onState']>>[0]
  | 'running'
  | 'maintenance'
  | 'stop'
  | '';
export type PrimarySnapshot = Awaited<
  ReturnType<ReturnType<typeof createWebBrowserRealm>['generated']['getMyPrimaryRuntime']>
>;
export type PrimaryPresence = 'unknown' | 'offline' | 'recently_online';

type Login = {
  accountId: string;
  options: Omit<RuntimeClientLoginOptions, 'currentUserContext' | 'fetch'>;
  transaction: RuntimeClientLoginTransaction;
  returnPath?: string;
};

const storageKey = 'nimi:runtime-manager:login';

function managerReturnPath(path: unknown): string {
  if (typeof path !== 'string') return '/account/runtime';
  const target = admittedDestination(path);
  const [page, search] = target.split('?');
  const query = new URLSearchParams(search);
  return page === '/account/connect'
    || (page === '/account/runtime' && (query.has('code') || query.has('error')))
    ? '/account/runtime'
    : target;
}

function useManagerController(accountId: string) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const location = useLocation();
  const navigate = useNavigate();
  const configuredClientId = String(import.meta.env.VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID || '').trim();
  const environmentId = String(import.meta.env.VITE_NIMI_REALM_ENVIRONMENT_ID || '').trim();
  const ready = Boolean(configuredClientId && environmentId && window.location.protocol === 'https:');

  const [primaryStatus, setPrimaryStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [primarySnapshot, setPrimarySnapshot] = useState<PrimarySnapshot | null>(null);
  const [primaryError, setPrimaryError] = useState<string | null>(null);
  const [presence, setPresence] = useState<PrimaryPresence>('unknown');
  const [connection, setConnection] = useState<ManagerConnection | null>(null);
  const [access, setAccess] = useState<GetRemoteAccessStateResponse | null>(null);
  const [state, setState] = useState<ManagerState>('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mounted = useRef(false);
  const epoch = useRef(0);
  const reading = useRef(0);
  const working = useRef(false);
  const quietRefreshing = useRef(false);
  const owner = useRef<string | null>(null);
  const session = useRef<RuntimeClientSession | null>(null);
  const peer = useRef<ManagerConnection | null>(null);
  const connecting = useRef<AbortController | null>(null);
  const primaryId = useRef<string | null | undefined>(undefined);
  const accessRead = useRef(0);
  const releaseIdentityWatch = useRef<(() => void) | undefined>(undefined);
  const presenceExpires = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const observePresence = useCallback((value: PrimaryPresence) => {
    clearTimeout(presenceExpires.current);
    setPresence(value);
    if (value !== 'unknown') {
      presenceExpires.current = setTimeout(() => {
        if (mounted.current) setPresence('unknown');
      }, 30_000);
    }
  }, []);

  const disconnect = useCallback(() => {
    epoch.current += 1;
    owner.current = null;
    const previous = peer.current;
    releaseIdentityWatch.current?.();
    releaseIdentityWatch.current = undefined;
    peer.current = null;
    connecting.current?.abort();
    connecting.current = null;
    previous?.close();
    const login = session.current;
    session.current = null;
    const endingAt = epoch.current;
    if (login) {
      void login.end().catch((reason) => {
        if (mounted.current && epoch.current === endingAt && !session.current) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    }
    if (mounted.current) {
      setConnection(null);
      setAccess(null);
      setState('');
      setError(null);
    }
  }, []);

  const refreshPrimary = useCallback(
    async (options?: { silent?: boolean }) => {
      const sequence = ++reading.current;
      if (!options?.silent && primaryId.current === undefined) {
        setPrimaryStatus('loading');
      }
      try {
        const snapshot = await createWebBrowserRealm().generated.getMyPrimaryRuntime({ path: {} });
        if (!mounted.current || sequence !== reading.current) return;
        if (snapshot.accountId !== accountId) {
          disconnect();
          primaryId.current = undefined;
          setPrimarySnapshot(null);
          setPrimaryStatus('error');
          const msg = zh ? '账号已变更，请重新登录。' : 'The account changed. Sign in again.';
          setPrimaryError(msg);
          throw new Error(msg);
        }
        const id = snapshot.binding?.bindingId ?? null;
        if (primaryId.current !== undefined && primaryId.current !== id) {
          disconnect();
        }
        primaryId.current = id;
        setPrimarySnapshot(snapshot);
        setPrimaryStatus('ready');
        setPrimaryError(null);
        observePresence(snapshot.binding?.presence ?? 'unknown');
        return snapshot;
      } catch (cause) {
        if (mounted.current && sequence === reading.current) {
          if (!options?.silent) {
            primaryId.current = undefined;
            setPrimarySnapshot(null);
            setPrimaryStatus('error');
            setPrimaryError(cause instanceof Error ? cause.message : String(cause));
            disconnect();
          }
        }
        throw cause;
      }
    },
    [accountId, disconnect, observePresence, zh],
  );

  async function verifyOwner() {
    const current = await loadWebCurrentAccount();
    if (!mounted.current || current?.id !== accountId) {
      disconnect();
      throw new Error(zh ? '账号已变更，请重新登录。' : 'The account changed. Sign in again.');
    }
  }

  async function action(work: () => Promise<void>) {
    if (working.current || !mounted.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      if (mounted.current) {
        const { reasonCode } = extractNimiErrorFields(cause);
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(reasonCode ? `${message} (${reasonCode})` : message);
      }
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function refreshPresence() {
    const verified = session.current;
    const revision = epoch.current;
    if (!verified?.active) return;
    const context = await verified.read();
    if (!mounted.current || revision !== epoch.current || verified !== session.current) return;
    if (context.accountId !== accountId || context.primary?.bindingId !== primaryId.current) {
      disconnect();
      await refreshPrimary({ silent: true });
      return;
    }
    observePresence(context.primary?.presence ?? 'unknown');
  }

  async function refreshAccess(current = peer.current) {
    if (!current || current.closed || current !== peer.current) return;
    const request = ++accessRead.current;
    try {
      const result = await current.management.access();
      if (mounted.current && request === accessRead.current && current === peer.current && !current.closed) {
        if (result.bindingId !== current.primary.bindingId || result.bindingId !== primaryId.current) {
          disconnect();
          await refreshPrimary({ silent: true });
          return;
        }
        setAccess(result);
        return result;
      }
      return undefined;
    } catch (cause) {
      if (request === accessRead.current && current === peer.current && mounted.current) {
        setAccess(null);
      }
      throw cause;
    }
  }

  async function readState(current = peer.current) {
    if (!current || current.closed) return;
    await verifyOwner();
    if (peer.current !== current || current.closed) return;
    const [service, sources] = await Promise.allSettled([current.management.state(), refreshAccess(current)]);
    if (!mounted.current || peer.current !== current || current.closed) return;
    if (service.status === 'fulfilled') {
      setState(
        service.value.mode === RuntimeServiceMode.ORDINARY
          ? 'running'
          : service.value.mode === RuntimeServiceMode.MAINTENANCE
            ? 'maintenance'
            : 'connected',
      );
    } else {
      throw service.reason;
    }
    if (sources.status === 'rejected') throw sources.reason;
  }

  async function connect() {
    if (!ready || peer.current) return;
    const revision = epoch.current;
    const isCurrent = () => mounted.current && epoch.current === revision;
    await verifyOwner();
    if (!isCurrent()) return;
    const primaryResult = await refreshPrimary();
    if (!primaryResult?.binding || !isCurrent()) return;
    const callback = new URL(window.location.href);
    const redirectUri = new URL('/account/runtime', window.location.origin).href;
    const currentUserContext = () => (isCurrent() ? owner.current : null);
    if (callback.pathname === '/account/runtime' && (callback.searchParams.has('code') || callback.searchParams.has('error'))) {
      const stored = sessionStorage.getItem(storageKey);
      navigate('/account/runtime', { replace: true });
      if (!stored) {
        throw new Error(zh ? '管理登录已过期，请重新连接。' : 'Management sign-in expired. Connect again.');
      }
      const saved: Login = JSON.parse(stored);
      if (
        saved.accountId !== accountId
        || saved.options.realmEnvironmentId !== environmentId
        || saved.options.clientId !== configuredClientId
        || saved.options.realmBaseUrl !== webRealmOrigin()
        || saved.options.officialWebBaseUrl !== window.location.origin
        || saved.options.redirectUri !== redirectUri
        || !matchesRuntimeClientCallback(callback.href, redirectUri)
        || callback.searchParams.get('state') !== saved.transaction.state
      ) {
        throw new Error(zh ? '管理登录与本次请求不匹配。' : 'This management sign-in does not match the request.');
      }
      sessionStorage.removeItem(storageKey);
      owner.current = saved.transaction.applicationUserContext;
      const verified = await completeRuntimeClientLogin(
        { ...saved.options, currentUserContext },
        saved.transaction,
        callback.href,
      );
      if (!isCurrent()) {
        await verified.end();
        return;
      }
      session.current = verified;
      const invalidate = () => {
        if (session.current === verified) disconnect();
      };
      verified.signal.addEventListener('abort', invalidate, { once: true });
      const expires = setTimeout(invalidate, Math.max(0, Date.parse(verified.identity.expiresAt) - Date.now()));
      releaseIdentityWatch.current = () => {
        clearTimeout(expires);
        verified.signal.removeEventListener('abort', invalidate);
      };
      navigate(managerReturnPath(saved.returnPath), { replace: true });
    }
    if (!session.current?.active) {
      const source = await createWebBrowserRealm().generated.getRuntimeClientSource({
        path: { clientId: configuredClientId },
      });
      if (!isCurrent()) return;
      if (
        source.clientId !== configuredClientId
        || source.role !== 'official_manager'
        || source.kind !== 'web'
        || source.origin !== window.location.origin
        || source.redirectUri !== redirectUri
      ) {
        throw new Error(
          zh ? '当前网站没有匹配的官方管理端登记。' : 'This origin has no matching official manager registration.',
        );
      }
      owner.current = crypto.randomUUID();
      const options = {
        realmBaseUrl: webRealmOrigin(),
        officialWebBaseUrl: window.location.origin,
        realmEnvironmentId: environmentId,
        appId: source.appId,
        clientId: configuredClientId,
        redirectUri,
      };
      const prepared = await prepareRuntimeClientLogin({ ...options, currentUserContext }, accountId);
      if (!isCurrent()) return;
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          accountId,
          options,
          transaction: prepared.transaction,
          returnPath: managerReturnPath(location.pathname + location.search),
        } satisfies Login),
      );
      window.location.assign(prepared.authorizationUrl);
      return;
    }
    const verified = session.current;
    await refreshPresence();
    if (!isCurrent() || !verified.active) return;
    const controller = new AbortController();
    connecting.current = controller;
    try {
      const { connectRemoteRuntime } = await import('@nimiplatform/sdk/runtime/remote');
      if (!isCurrent() || controller.signal.aborted) return;
      const connected = await connectRemoteRuntime(verified, {
        signal: controller.signal,
        expectedBindingId: primaryResult.binding.bindingId,
        onState(next) {
          if (!isCurrent()) return;
          setState(next);
          if (next === 'closed') {
            peer.current = null;
            setConnection(null);
            setAccess(null);
          }
        },
      });
      if (!isCurrent() || connected.closed || connected.role !== 'official_manager') {
        connected.close();
        return;
      }
      peer.current = connected;
      setConnection(connected);
      await readState(connected);
    } finally {
      if (connecting.current === controller) connecting.current = null;
    }
  }

  /**
   * Quiet background refresh used on tab foregrounding so Alt-Tabbing back from
   * PC Nimi Home never freezes interactive buttons (`busy=true`) or flashes
   * transient errors into persistent alert banners.
   */
  const refreshQuietly = useCallback(async () => {
    if (working.current || quietRefreshing.current || !mounted.current) return;
    quietRefreshing.current = true;
    try {
      await refreshPrimary({ silent: true }).catch(() => undefined);
      await refreshPresence().catch(() => undefined);
      if (peer.current && !peer.current.closed) {
        await refreshAccess(peer.current).catch(() => undefined);
      }
    } finally {
      quietRefreshing.current = false;
    }
  }, [refreshPrimary]);

  const foreground = useEffectEvent(() => {
    void refreshQuietly();
  });
  const finishCallback = useEffectEvent(() => {
    void action(connect);
  });

  useEffect(() => {
    mounted.current = true;
    const stopForeground = onAccountForeground(foreground);
    return () => {
      mounted.current = false;
      reading.current += 1;
      clearTimeout(presenceExpires.current);
      disconnect();
      stopForeground();
    };
  }, [disconnect]);

  useEffect(() => {
    const callback = new URLSearchParams(location.search);
    if (location.pathname === '/account/runtime' && (callback.has('code') || callback.has('error'))) {
      finishCallback();
    } else if (primaryId.current === undefined && !working.current) {
      void refreshPrimary().catch(() => undefined);
    }
  }, [location.pathname, location.search, refreshPrimary]);

  async function pauseSource(current: ManagerConnection, id: string, pause: boolean) {
    await verifyOwner();
    if (peer.current !== current || current.closed) return;
    const result = await current.management.pauseSource(id, pause);
    if (mounted.current && peer.current === current && !current.closed) {
      await readState(current);
      if (result.auditDiagnostic) {
        setError(
          zh
            ? '访问设置已生效，但审计记录未完成。'
            : 'Access changed, but its audit record could not be completed.',
        );
      }
    }
  }

  async function stop() {
    const current = peer.current;
    const revision = epoch.current;
    await verifyOwner();
    if (!current || current !== peer.current || current.closed) return;
    const result = await current.management.stop();
    if (!result.accepted) {
      throw new Error(zh ? '停止请求未被接受。' : 'The stop request was not accepted.');
    }
    if (mounted.current && epoch.current === revision && (!peer.current || peer.current === current)) {
      disconnect();
      setState('stop');
    }
  }

  const primary = primarySnapshot ? primarySnapshot.binding : undefined;
  const connected = Boolean(connection && !connection.closed);

  return {
    accountId,
    primaryStatus,
    primarySnapshot,
    primary,
    primaryError,
    presence,
    connection,
    connected,
    access,
    state,
    ready,
    error,
    busy,
    clientId: connected ? (session.current?.identity.clientId ?? configuredClientId) : null,
    connect: () => action(connect),
    disconnect,
    refreshPrimary,
    refreshPresence,
    refreshAccess,
    refreshQuietly,
    action,
    readState,
    verifyOwner,
    pauseSource,
    stop,
  };
}

export type AccountManagerValue = ReturnType<typeof useManagerController>;

const AccountManagerContext = createContext<AccountManagerValue | null>(null);

// @nimi-authority: rule.nimi.platform.product-lifecycle.remote-runtime-management
export function AccountManagerProvider({
  accountId,
  children,
}: {
  accountId: string;
  children: ReactNode;
}) {
  const controller = useManagerController(accountId);
  return (
    <AccountManagerContext.Provider value={controller}>
      {children}
    </AccountManagerContext.Provider>
  );
}

export function useAccountManager(): AccountManagerValue {
  const context = useContext(AccountManagerContext);
  if (!context) throw new Error('AccountManagerProvider is required.');
  return context;
}

export function useOptionalAccountManager(): AccountManagerValue | null {
  return useContext(AccountManagerContext);
}

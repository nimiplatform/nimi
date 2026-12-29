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
import { useTranslation } from 'react-i18next';
import {
  completeRuntimeClientLogin,
  prepareRuntimeClientLogin,
  runtimeClientConfirmationUrl,
  type RuntimeClientSession,
} from '@nimiplatform/sdk/realm/runtime-client';
import type { RemoteRuntimeConnection, RemoteRuntimeConnectOptions } from '@nimiplatform/sdk/runtime/remote';
import { RemoteSourceAccessState, RuntimeServiceMode, type GetRemoteAccessStateResponse } from '@nimiplatform/sdk/runtime/wire-types';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { captureWebAccount, createWebAccountRealm, webRealmOrigin } from './browser-realm.js';
import { recheckWebAccount } from './account-terminal-state.js';
import { accountCopyForLocale } from './account-center-copy.js';
import { onAccountForeground } from './account-foreground.js';

export type ManagerConnection = Extract<RemoteRuntimeConnection, { role: 'official_manager' }>;
export type ManagerState =
  | Parameters<NonNullable<RemoteRuntimeConnectOptions['onState']>>[0]
  | 'running'
  | 'maintenance'
  | 'stop'
  | 'self-paused'
  | '';
export type PrimarySnapshot = Awaited<
  ReturnType<ReturnType<typeof createWebAccountRealm>['generated']['getMyPrimaryRuntime']>
>;
export type PrimaryPresence = 'unknown' | 'offline' | 'recently_online';

function activationDelay(snapshot: PrimarySnapshot) {
  const validAfter = snapshot.binding?.validAfter;
  return validAfter ? Date.parse(validAfter) - Date.now() : 0;
}

export type OwnerAuthorizationRequest = {
  readonly realmBaseUrl: string;
  readonly expectedAccountId: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: 'S256';
  readonly state: string;
  readonly fetchImpl?: typeof fetch;
  readonly zh?: boolean;
};

export type OwnerAuthorizationResult = {
  readonly code: string;
  readonly state: string;
  readonly expiresAt: string;
};

/**
 * Performs 1-click inline owner authorization against Realm's JSON endpoint
 * (`POST .../runtime-clients/authorize/owner`) using the existing browser confirmation
 * cookie, exact Origin, and zero redirect/callback round-trip.
 */
export async function authorizeRuntimeClientOwnerInline(
  input: OwnerAuthorizationRequest,
): Promise<OwnerAuthorizationResult> {
  const endpoint = `${runtimeClientConfirmationUrl(input.realmBaseUrl)}/owner`;
  const fetchFn = input.fetchImpl ?? fetch;
  const { report } = captureWebAccount(input.expectedAccountId);
  const response = await fetchFn(endpoint, {
    method: 'POST',
    credentials: 'include',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      expectedAccountId: input.expectedAccountId,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: input.codeChallengeMethod,
      state: input.state,
    }),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const copy = accountCopyForLocale(input.zh ? 'zh' : 'en');
    const reason = extractNimiErrorFields(payload).reasonCode;
    report({ reasonCode: reason, details: { status: response.status, payload } });
    if (response.status === 409) throw new Error(copy('changed'));
    if (response.status === 429) throw new Error(copy('tooManyRequests'));
    if (response.status === 401) throw new Error(copy('sessionExpired'));
    if (reason === 'AUTH_ACCOUNT_RESTRICTED') {
      throw new Error(input.zh ? '当前账号受限，无法管理主电脑。' : 'This account is restricted and can’t manage the primary PC.');
    }
    if (response.status === 403) {
      throw new Error(input.zh ? '请从 Nimi 网页端登录后确认。' : 'Sign in on Nimi Web to confirm this connection.');
    }
    if (response.status >= 500) {
      throw new Error(input.zh ? '暂时无法确认连接，请稍后重试。' : 'Connection approval is temporarily unavailable. Try again later.');
    }
    throw new Error(input.zh ? '无法确认本次连接，请重新打开主电脑页面。' : 'Reopen the primary PC page to confirm this connection.');
  }
  const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  const code = typeof record?.code === 'string' ? record.code : '';
  const state = typeof record?.state === 'string' ? record.state : '';
  const expiresAt = typeof record?.expiresAt === 'string' ? record.expiresAt : '';
  if (!code || state !== input.state || !expiresAt) {
    throw new Error(
      input.zh
        ? '服务器返回的授权响应无效，请重试。'
        : 'Received an invalid authorization response. Try again.',
    );
  }
  return { code, state, expiresAt };
}

function useManagerController(accountId: string) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const accountChanged = zh ? '账号已变更，请重新登录。' : 'The account changed. Sign in again.';
  const configuredClientId = String(import.meta.env.VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID || '').trim();
  const environmentId = String(import.meta.env.VITE_NIMI_REALM_ENVIRONMENT_ID || '').trim();
  const ready = Boolean(configuredClientId && environmentId && window.location.protocol === 'https:');

  const [primaryStatus, setPrimaryStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [primarySnapshot, setPrimarySnapshot] = useState<PrimarySnapshot | null>(null);
  const [primaryError, setPrimaryError] = useState<string | null>(null);
  const [activationPending, setActivationPending] = useState(false);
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
  const activationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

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

  const applyPrimarySnapshot = useCallback((snapshot: PrimarySnapshot) => {
    // A confirm receipt supersedes every primary read already in flight.
    reading.current += 1;
    const id = snapshot.binding?.bindingId ?? null;
    if (primaryId.current !== undefined && primaryId.current !== id) {
      disconnect();
    }
    primaryId.current = id;
    setPrimarySnapshot(snapshot);
    setPrimaryStatus('ready');
    setPrimaryError(null);
    // Expiry only enables the user's next connection request. Realm still
    // decides whether that request and the current binding are eligible.
    clearTimeout(activationTimer.current);
    const delay = activationDelay(snapshot);
    setActivationPending(delay > 0);
    if (delay > 0) {
      activationTimer.current = setTimeout(() => setActivationPending(false), delay);
    }
    observePresence(snapshot.binding?.presence ?? 'unknown');
  }, [disconnect, observePresence]);

  const refreshPrimary = useCallback(
    async (options?: { silent?: boolean }) => {
      const sequence = ++reading.current;
      const forgetPrimary = () => {
        disconnect();
        primaryId.current = undefined;
        setPrimarySnapshot(null);
      };
      if (!options?.silent && primaryId.current === undefined) {
        setPrimaryStatus('loading');
      }
      try {
        const snapshot = await createWebAccountRealm(accountId).generated.getMyPrimaryRuntime({ path: {} });
        if (!mounted.current || sequence !== reading.current) return;
        if (snapshot.accountId !== accountId) {
          forgetPrimary();
          throw new Error(accountChanged);
        }
        applyPrimarySnapshot(snapshot);
        return snapshot;
      } catch (cause) {
        // A failed lookup does not replace a confirmed binding. The requesting
        // action still fails, while the independent partner session stays live.
        if (mounted.current && sequence === reading.current) {
          if (primaryId.current === undefined) {
            setPrimaryStatus('error');
            setPrimaryError(cause instanceof Error ? cause.message : String(cause));
          }
        }
        throw cause;
      }
    },
    [accountId, accountChanged, applyPrimarySnapshot, disconnect],
  );

  async function verifyOwner() {
    const current = await recheckWebAccount(accountId);
    if (!mounted.current || current?.id !== accountId) {
      disconnect();
      const message = current === null
        ? accountCopyForLocale(zh ? 'zh' : 'en')('sessionExpired')
        : accountChanged;
      if (mounted.current) setError(message);
      throw new Error(message);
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
        if (reasonCode === 'PRIMARY_RUNTIME_ACTIVATION_PENDING') {
          setError(zh
            ? '上次连接时主电脑的远程接入尚未生效。请稍后重试，无需重新绑定。'
            : 'Remote access was still activating when you tried to connect. Try again shortly. You don’t need to bind this PC again.');
          return;
        }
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
      setState('connected');
      throw service.reason;
    }
    if (sources.status === 'rejected') throw sources.reason;
  }

  async function connect() {
    if (!ready || peer.current || activationPending) return;
    const revision = epoch.current;
    const isCurrent = () => mounted.current && epoch.current === revision;
    await verifyOwner();
    if (!isCurrent()) return;
    const primaryResult = await refreshPrimary();
    if (!primaryResult?.binding || !isCurrent() || activationDelay(primaryResult) > 0) return;
    const redirectUri = new URL('/account/runtime', window.location.origin).href;
    const currentUserContext = () => (isCurrent() ? owner.current : null);
    if (!session.current?.active) {
      const source = await createWebAccountRealm(accountId).generated.getRuntimeClientSource({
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
      const authParams = new URL(prepared.authorizationUrl).searchParams;
      const codeChallenge = authParams.get('code_challenge') || '';
      const codeChallengeMethod = authParams.get('code_challenge_method');
      if (!codeChallenge || codeChallengeMethod !== 'S256') {
        throw new Error(zh ? '无法准备管理连接请求。' : 'Could not prepare the management connection request.');
      }
      const authorized = await authorizeRuntimeClientOwnerInline({
        realmBaseUrl: options.realmBaseUrl,
        expectedAccountId: accountId,
        clientId: configuredClientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod: 'S256',
        state: prepared.transaction.state,
        zh,
      });
      if (!isCurrent()) return;
      const syntheticCallback = new URL(redirectUri);
      syntheticCallback.searchParams.set('code', authorized.code);
      syntheticCallback.searchParams.set('state', authorized.state);
      const verified = await completeRuntimeClientLogin(
        { ...options, currentUserContext },
        prepared.transaction,
        syntheticCallback.href,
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

  useEffect(() => {
    mounted.current = true;
    const stopForeground = onAccountForeground(foreground);
    return () => {
      mounted.current = false;
      reading.current += 1;
      clearTimeout(presenceExpires.current);
      clearTimeout(activationTimer.current);
      disconnect();
      stopForeground();
    };
  }, [disconnect]);

  useEffect(() => {
    const entry = reading.current;
    queueMicrotask(() => {
      if (mounted.current && entry === reading.current && primaryId.current === undefined && !working.current) {
        void refreshPrimary().catch(() => undefined);
      }
    });
  }, [refreshPrimary]);

  async function pauseSource(
    current: ManagerConnection,
    id: string,
    pause: boolean,
    listedSource?: Pick<GetRemoteAccessStateResponse['sources'][number], 'sourceRevision' | 'appId' | 'origin' | 'officialManager'>,
  ) {
    const revision = epoch.current;
    const bindingId = current.primary.bindingId;
    const selfPause = pause && id === current.identity.clientId;
    const sameBinding = () => mounted.current && epoch.current === revision && primaryId.current === bindingId;
    const stillConnected = () => sameBinding() && peer.current === current && !current.closed;
    await verifyOwner();
    if (!stillConnected()) return;
    // The App detail verifies its published source and access together. A list
    // action must instead recheck the exact Runtime source the owner saw.
    if (!pause && listedSource) {
      let latest;
      try {
        latest = await refreshAccess(current);
      } catch {
        if (stillConnected()) {
          setError(zh
            ? '无法核对最新的接入记录，本次未恢复访问。请刷新状态后再试。'
            : 'Unable to verify the latest access records. Access was not resumed. Refresh the status and try again.');
        }
        return;
      }
      if (!stillConnected()) return;
      const live = latest?.sources.find((source) => source.clientId === id);
      if (live?.state !== RemoteSourceAccessState.PAUSED
        || live.appId !== listedSource.appId
        || live.origin !== listedSource.origin
        || live.officialManager !== listedSource.officialManager
        || !live.sourceRevision
        || live.sourceRevision !== listedSource.sourceRevision) {
        setError(zh
          ? '接入记录已变化或暂时无法确认，本次未恢复访问。请核对最新状态后再试。'
          : 'Access records changed or could not be verified. Access was not resumed. Check the latest status and try again.');
        return;
      }
    }
    const unconfirmed = zh
      ? '未能确认访问设置是否生效，请在主电脑的 Nimi Home 中核查。'
      : 'The access change could not be confirmed. Check Nimi Home on your primary PC.';
    let result;
    try {
      result = await current.management.pauseSource(id, pause);
    } catch (cause) {
      if (!sameBinding() || (peer.current && peer.current !== current)) return;
      if (selfPause && (current.closed || !peer.current)) {
        setError(unconfirmed);
        return;
      }
      throw cause;
    }
    if (!sameBinding() || (peer.current && peer.current !== current)) return;
    if (!selfPause && (current.closed || !peer.current)) return;
    const expected = pause ? RemoteSourceAccessState.PAUSED : RemoteSourceAccessState.ALLOWED;
    if (result.state?.bindingId !== bindingId || !result.state.sources.some(source => source.clientId === id && source.state === expected)) {
      if (result.state && result.state.bindingId !== bindingId) disconnect();
      setError(unconfirmed);
      return;
    }
    // The receipt supersedes any access read started before the change.
    accessRead.current += 1;
    if (selfPause) {
      disconnect();
      setState('self-paused');
    } else {
      setAccess(result.state);
    }
    if (result.auditDiagnostic) {
      setError(
        zh
          ? '访问设置已生效，但审计记录未完成。'
          : 'Access changed, but its audit record could not be completed.',
      );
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
    activationPending,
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
    applyPrimarySnapshot,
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

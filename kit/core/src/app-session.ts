import { createNimiError, extractNimiErrorFields, matchesRuntimeClientCallback } from './sdk-contract.js';
import type { prepareRuntimeClientLogin, completeRuntimeClientLogin, connectRemoteRuntime,
  RuntimeClientIdentity, RuntimeClientLoginOptions, RuntimeClientSession, NimiLocalAppClient,
  NimiAppRuntimeClient, RemoteRuntimeAppConnection, RemoteRuntimeConnectOptions } from './sdk-contract.js';

export type NimiAppIdentity = Readonly<{ displayName: string; handle?: string; avatarUrl?: string | null }>;
export type NimiAppScope<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{ client: TClient; signal: AbortSignal; viewKey: string }>;
export type NimiAppWebView<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{ viewKey: string; scope: NimiAppScope<TClient> | null }>;
export type NimiAppSessionSnapshot<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{
  identity: { status: 'checking' | 'signed-out' | 'unavailable' } | {
    status: 'signed-in'; user: NimiAppIdentity | null; viewKey: string; signal: AbortSignal;
  };
  runtime: { status: 'disconnected' | 'unavailable' | 'recovering' } | { status: 'connecting'; stage?: Parameters<NonNullable<RemoteRuntimeConnectOptions['onState']>>[0] }
    | { status: 'connected'; scope: NimiAppScope<TClient>; displayName?: string };
  busy: 'none' | 'sign-in' | 'sign-out';
  issue: { area: 'identity' | 'runtime'; message: string; reasonCode: string; actionHint?: string } | null;
  pendingRevocation: boolean;
  webView: NimiAppWebView<TClient> | null;
}>;
export type NimiAppAccountBinding = {
  current(): { contextKey: string; expectedNimiAccountId?: string } | null;
  subscribe(listener: () => void): () => void;
  /** Verified SDK result for this captured website session, not a server-side
   * credential. A website backend must independently verify its association. */
  onVerifiedIdentity?(identity: Readonly<RuntimeClientIdentity>, contextKey: string): void | Promise<void>;
};
export type NimiRemoteAppConfig = Omit<RuntimeClientLoginOptions, 'currentUserContext'> & {
  accountBinding?: NimiAppAccountBinding;
  autoConnect?: boolean;
};
export type NimiRemoteAppPlatform = {
  kind: 'remote'; config: NimiRemoteAppConfig;
  sourceKind: 'web' | 'android-app-link' | 'android-dev-scheme';
  verifySource?(source: Awaited<ReturnType<RuntimeClientSession['read']>>['source']): Promise<void>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  callbackUrl(): string;
  navigate(url: string): void | Promise<void>;
  clearCallback(returnPath?: string): void;
  web?: {
    restore(options: RuntimeClientLoginOptions, expectedAccountId?: string): Promise<RuntimeClientSession | null>;
    exclusive<T>(work: () => Promise<T>): Promise<T>;
    rememberAttempt(state: string): void;
    isCurrentAttempt(state: string): boolean;
    forgetAttempt(state: string): void;
    isRevocationPending(contextId: string): boolean;
    confirmRevocation(contextId: string): void;
    rememberRevisit?(hint: WebAppRevisit): void;
    takeRevisit?(): WebAppRevisit | null;
    isOfficialLaunchHandoff?(): boolean;
    isDisconnected?(contextId: string): boolean;
    setDisconnected?(contextId: string, value: boolean): void;
    returnPath(): string;
    notify(event: WebAppContextChange): void;
    subscribe(listener: (event: WebAppContextChange) => void): () => void;
  };
  prepare: typeof prepareRuntimeClientLogin;
  complete: typeof completeRuntimeClientLogin;
  connect: typeof connectRemoteRuntime;
};
export type WebAppRevisit = { accountId: string; sourceRevision: number; contextId: string; expiresAt: string; localUser: string | null };
export type WebAppContextChange = Readonly<{ kind: 'established' | 'ended'; contextId: string }>;
export type NimiDesktopAppPlatform = {
  kind: 'desktop'; client: NimiLocalAppClient;
  openAccountOwner(): Promise<void>;
};

export type NimiAppSession<TClient extends NimiAppRuntimeClient = NimiAppRuntimeClient> = Readonly<{
  getSnapshot(): NimiAppSessionSnapshot<TClient>;
  subscribe(listener: () => void): () => void;
  start(): Promise<void>;
  acceptCallback(url: string): Promise<boolean>;
  recheck(): Promise<void>;
  connectRuntime(): Promise<void>;
  cancelSignIn(): void;
  disconnectRuntime(): void;
  /** Release this page's peer during bfcache suspension while preserving the retained view and drafts. */
  suspendRuntime(): void;
  officialWebBaseUrl?: string;
  account: { kind: 'app-session'; signIn(): Promise<void>; signOut(): Promise<void> }
    | { kind: 'home-managed'; openAccountOwner(): Promise<void> };
  dispose(): void;
}>;

// @nimi-authority: rule.nimi.platform.ui-design-system.remote-app-session
/** One consumer lifetime; SDK/Host own identity and permissions. Platform
 * factories supply these ports so ordinary Apps do not implement them. */
export function createNimiAppSession(platform: NimiDesktopAppPlatform): NimiAppSession<NimiLocalAppClient>;
export function createNimiAppSession(platform: NimiRemoteAppPlatform): NimiAppSession;
export function createNimiAppSession(platform: NimiRemoteAppPlatform | NimiDesktopAppPlatform): NimiAppSession;
export function createNimiAppSession(platform: NimiRemoteAppPlatform | NimiDesktopAppPlatform): NimiAppSession {
  let snapshot: NimiAppSessionSnapshot = { identity: { status: 'checking' }, runtime: { status: 'disconnected' }, busy: 'none', issue: null, pendingRevocation: false, webView: null };
  const web = platform.kind === 'remote' ? platform.web : undefined;
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => web ? web.exclusive(work) : work();
  let webAdmission: { bindingId: string; sourceRevision: number; viewKey: string } | null = null;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined, recoveryDeadline: ReturnType<typeof setTimeout> | undefined;
  let recoveryAttempts = 0;
  let session: RuntimeClientSession | null = null;
  let peer: RemoteRuntimeAppConnection | null = null;
  let identityScope: AbortController | null = null, runtimeScope: AbortController | null = null, pending: AbortController | null = null;
  let identityKey = 0, connectionKey = 0, operation = 0, readOperation = 0, disposed = false, generation: string | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let removeInvalidation: (() => void) | undefined;
  let started: Promise<void> | undefined;
  let completingCallback: number | null = null;
  let restoring = false;
  let restoreOnResume = false;
  const listeners = new Set<() => void>();
  const transactionKey = platform.kind === 'remote' ? `nimi.remote-app.${platform.config.clientId}.login` : '';
  const manuallyDisconnected = (id: string | undefined) => Boolean(id && web?.isDisconnected?.(id));
  const currentUser = () => disposed ? null : platform.kind === 'remote' && platform.config.accountBinding
    ? platform.config.accountBinding.current()?.contextKey ?? null : generation;
  const options = () => {
    if (platform.kind !== 'remote') throw new Error('Remote login is unavailable on this Host.');
    return { ...platform.config, currentUserContext: currentUser };
  };
  function publish(next: Partial<NimiAppSessionSnapshot>) {
    if (disposed) return;
    snapshot = Object.freeze({ ...snapshot, ...next });
    for (const listener of listeners) listener();
  }
  function report(error: unknown, area: 'identity' | 'runtime') {
    const fields = extractNimiErrorFields(error);
    publish({ issue: { area, message: error instanceof Error ? error.message : String(error),
      reasonCode: fields.reasonCode || 'KIT_APP_CONNECTION_FAILED', ...(fields.actionHint ? { actionHint: fields.actionHint } : {}) } });
  }
  function releasePeerHandles() {
    clearTimeout(recoveryTimer); clearTimeout(recoveryDeadline);
    recoveryTimer = undefined; recoveryDeadline = undefined; recoveryAttempts = 0;
    operation++; pending?.abort(); pending = null;
    runtimeScope?.abort(); runtimeScope = null;
    const previous = peer; peer = null; previous?.close();
  }
  function clearRuntime() {
    webAdmission = null;
    releasePeerHandles();
    publish({ runtime: { status: 'disconnected' }, webView: null });
  }
  function suspendRuntime() {
    if (!webAdmission) { clearRuntime(); return; }
    releasePeerHandles();
    publish({ runtime: { status: 'disconnected' }, webView: { viewKey: webAdmission.viewKey, scope: null } });
  }
  function clearIdentity(status: 'signed-out' | 'unavailable' = 'signed-out') {
    clearTimeout(expiry); expiry = undefined;
    removeInvalidation?.(); removeInvalidation = undefined;
    identityScope?.abort(); identityScope = null;
    clearRuntime(); publish({ identity: { status }, busy: 'none' });
  }
  function identify(user: NimiAppIdentity | null) {
    identityScope ??= new AbortController();
    if (snapshot.identity.status !== 'signed-in') identityKey++;
    publish({ identity: { status: 'signed-in', user, signal: identityScope.signal, viewKey: `identity-${identityKey}` }, busy: 'none' });
  }
  function connected(client: NimiAppRuntimeClient, displayName?: string) {
    runtimeScope = new AbortController();
    const scope = { client, signal: runtimeScope.signal, viewKey: `connection-${++connectionKey}` };
    publish({ runtime: { status: 'connected', scope, displayName }, webView: webAdmission && { viewKey: webAdmission.viewKey, scope }, issue: null });
  }
  function watchIdentity(verified: RuntimeClientSession) {
    const invalid = () => {
      if (session !== verified) return;
      clearIdentity();
      if (web) session = null;
    };
    verified.signal.addEventListener('abort', invalid, { once: true });
    removeInvalidation = () => verified.signal.removeEventListener('abort', invalid);
    expiry = setTimeout(() => { if (session === verified && !verified.active) { verified.detach(); invalid(); } }, Math.max(0, Date.parse(verified.identity.expiresAt) - Date.now()));
    (expiry as unknown as { unref?: () => void }).unref?.();
  }
  function eligibleRevisit(requireExpired: boolean): WebAppRevisit | undefined {
    if (platform.kind !== 'remote' || !web || snapshot.pendingRevocation) return undefined;
    const binding = platform.config.accountBinding?.current();
    const previous = web.takeRevisit?.();
    if (!previous || previous.localUser !== (binding?.contextKey ?? null)) return undefined;
    if (binding?.expectedNimiAccountId && binding.expectedNimiAccountId !== previous.accountId) return undefined;
    if (requireExpired && Date.parse(previous.expiresAt) > Date.now()) return undefined;
    if (web.isRevocationPending(previous.contextId) || manuallyDisconnected(previous.contextId)) return undefined;
    return previous;
  }
  function beginRecovery(viewKey: string) {
    recoveryDeadline ??= setTimeout(() => {
      // Stop automatic attempts, but let the same admitted view retry with its draft.
      suspendRuntime();
      report(createNimiError({ message: 'Could not reconnect to the primary PC.', reasonCode: 'DIRECT_CONNECTION_UNAVAILABLE', source: 'sdk' }), 'runtime');
    }, 30_000);
    publish({ runtime: { status: 'recovering' }, webView: { viewKey, scope: null }, issue: null });
  }
  function scheduleRecovery() {
    if (!webAdmission || disposed || !session?.active) return;
    beginRecovery(webAdmission.viewKey);
    const delay = Math.min(1000 * 2 ** recoveryAttempts++, 8000);
    recoveryTimer = setTimeout(() => { recoveryTimer = undefined; void connectRuntime(); }, delay);
  }
  async function connectRuntime() {
    if (disposed || pending || snapshot.runtime.status === 'connected') return;
    if (platform.kind === 'desktop') { await recheck(); return; }
    if (!session?.active) { clearIdentity(); return; }
    const verified = session, current = ++operation;
    const controller = new AbortController(); pending = controller;
    const recovering = webAdmission;
    clearTimeout(recoveryTimer); recoveryTimer = undefined;
    if (!recovering) publish({ runtime: { status: 'connecting' }, issue: null });
    else if (recoveryDeadline === undefined) beginRecovery(recovering.viewKey);
    try {
      const connection = await platform.connect(verified, { signal: controller.signal,
        ...(recovering ? { expectedBindingId: recovering.bindingId, expectedSourceRevision: recovering.sourceRevision } : {}), onState(stage) {
        if (disposed || current !== operation) return;
        if (stage === 'closed') {
          if (!peer) return;
          runtimeScope?.abort(); runtimeScope = null; peer = null;
          if (webAdmission && verified.active) scheduleRecovery();
          else publish({ runtime: { status: 'disconnected' }, webView: null });
        } else if (!recovering && stage !== 'connected') publish({ runtime: { status: 'connecting', stage } });
      } });
      if (disposed || current !== operation || !verified.active) { connection.close(); return; }
      if (connection.role !== 'app') { connection.close(); throw createNimiError({ message: 'This entry requires an ordinary App source.', reasonCode: 'KIT_REMOTE_APP_SOURCE_REQUIRED', source: 'sdk' }); }
      if (connection.closed) { if (recovering) scheduleRecovery(); else publish({ runtime: { status: 'disconnected' } }); return; }
      if (web) {
        clearTimeout(recoveryDeadline); recoveryDeadline = undefined; recoveryAttempts = 0;
        webAdmission ??= { bindingId: connection.primary.bindingId, sourceRevision: connection.sourceRevision, viewKey: `web-${identityKey}-${connectionKey + 1}` };
      }
      peer = connection; connected(connection, connection.primary.displayName);
    } catch (error) {
      if (!disposed && current === operation) {
        const { reasonCode, retryable } = extractNimiErrorFields(error);
        const transient = ['SDK_RUNTIME_REMOTE_UNAVAILABLE', 'DIRECT_CONNECTION_UNAVAILABLE', 'RUNTIME_CONNECTION_UNAVAILABLE',
          'PRIMARY_RUNTIME_OFFLINE', 'RUNTIME_COORDINATION_UNAVAILABLE', 'REALM_UNAVAILABLE'].includes(reasonCode ?? '')
          || (reasonCode === 'SDK_REALM_HTTP_REQUEST_FAILED' && retryable);
        if (recovering && verified.active && transient) {
          scheduleRecovery();
        } else {
          clearRuntime(); publish({ runtime: { status: 'unavailable' } }); report(error, 'runtime');
        }
      }
    } finally { if (pending === controller) pending = null; }
  }
  async function signOut() {
    const previous = session;
    clearIdentity(); generation = null;
    const current = operation;
    if (platform.kind !== 'remote') return;
    publish({ busy: 'sign-out', issue: null });
    if (previous) web?.notify({ kind: 'ended', contextId: previous.identity.contextId });
    try {
      try { platform.storage.removeItem(transactionKey); }
      catch (error) { if (!previous) throw error; }
      await exclusive(async () => { await previous?.end(); });
      if (previous) web?.confirmRevocation(previous.identity.contextId);
      if (current !== operation) return;
      if (session === previous) session = null;
      publish({ pendingRevocation: false });
    }
    catch (error) {
      if (current !== operation) return;
      const replaced = extractNimiErrorFields(error).reasonCode === 'RUNTIME_CLIENT_CONTEXT_MISMATCH';
      if (replaced && previous) web?.confirmRevocation(previous.identity.contextId);
      if (replaced && session === previous) session = null;
      publish({ pendingRevocation: !replaced }); report(error, 'identity');
    }
    finally { if (current === operation) publish({ busy: 'none' }); }
  }
  async function signIn() {
    if (disposed || platform.kind !== 'remote' || snapshot.busy !== 'none') return;
    clearIdentity(); const current = ++operation;
    publish({ busy: 'sign-in', issue: null });
    try {
      await exclusive(async () => {
        if (disposed || current !== operation) return;
        generation = null;
        if (session) {
          web?.notify({ kind: 'ended', contextId: session.identity.contextId });
          const previous = session;
          try { await previous.end(); }
          catch (error) { if (extractNimiErrorFields(error).reasonCode !== 'RUNTIME_CLIENT_CONTEXT_MISMATCH') throw error; }
          web?.confirmRevocation(previous.identity.contextId);
          session = null;
        }
        if (disposed || current !== operation) return;
        publish({ pendingRevocation: false });
        const revisit = eligibleRevisit(true);
        await beginLogin(current, revisit);
      });
    } catch (error) {
      if (!disposed && current === operation) { publish({ busy: 'none', pendingRevocation: session !== null }); report(error, 'identity'); }
    }
  }
  async function beginLogin(current: number, revisit?: WebAppRevisit) {
    if (platform.kind !== 'remote') return;
    generation = crypto.randomUUID();
    const prepared = await platform.prepare(options(), platform.config.accountBinding?.current()?.expectedNimiAccountId, revisit);
    if (disposed || current !== operation) return;
    web?.rememberAttempt(prepared.transaction.state);
    platform.storage.setItem(transactionKey, JSON.stringify({ ...prepared.transaction, ...(web ? { returnPath: web.returnPath() } : {}) }));
    await platform.navigate(prepared.authorizationUrl);
  }
  async function recheck() {
    // Initial pageshow/focus can arrive while the official callback exchange is
    // still running. It must not cancel that attempt for having no session yet.
    if (disposed || snapshot.busy !== 'none' || restoring || (web && snapshot.identity.status === 'checking')) return;
    const current = operation, read = ++readOperation;
    if (platform.kind === 'desktop') {
      try {
        const status = await platform.client.auth.status();
        if (disposed || current !== operation || read !== readOperation) return;
        if (!status.sessionBound) {
          clearIdentity(status.state === 'unavailable' ? 'unavailable' : 'signed-out');
          publish({ runtime: { status: 'unavailable' } });
          report(createNimiError({ message: 'Check your Nimi Home account and App access.', reasonCode: status.reasonCode, actionHint: status.actionHint, source: 'runtime' }), 'runtime'); return;
        }
        const user = await platform.client.currentUser.get().catch(error => {
          if (extractNimiErrorFields(error).reasonCode === 'SDK_LOCAL_APP_CURRENT_USER_UNAVAILABLE') return null;
          throw error;
        });
        if (disposed || current !== operation || read !== readOperation) return;
        publish({ issue: null }); identify(user);
        if (snapshot.runtime.status !== 'connected') connected(platform.client);
      } catch (error) { if (!disposed && current === operation && read === readOperation) { clearIdentity('unavailable'); publish({ runtime: { status: 'unavailable' } }); report(error, 'runtime'); } }
      return;
    }
    if (!session?.active) {
      if (web && (restoreOnResume || snapshot.identity.status === 'unavailable') && !snapshot.pendingRevocation) await restore();
      else clearIdentity();
      return;
    }
    const verified = session;
    try {
      const state = await verified.read();
      if (disposed || current !== operation || read !== readOperation || verified !== session) return;
      publish({ issue: null });
      if (state.source.role !== 'app' || state.source.kind !== platform.sourceKind) { await signOut(); throw createNimiError({ message: 'This entry requires an ordinary App source.', reasonCode: 'KIT_REMOTE_APP_SOURCE_REQUIRED', source: 'sdk' }); }
      if (webAdmission && (state.primary?.bindingId !== webAdmission.bindingId || state.source.sourceRevision !== webAdmission.sourceRevision)) {
        const sameBinding = state.primary?.bindingId === webAdmission.bindingId;
        clearRuntime();
        report(createNimiError({ message: 'The Runtime binding or App source changed. Connect again.', reasonCode: sameBinding ? 'RUNTIME_CLIENT_SOURCE_CHANGED' : 'PRIMARY_RUNTIME_BINDING_CHANGED', source: 'realm' }), 'runtime');
      }
    } catch (error) {
      if (disposed || session !== verified || read !== readOperation) return;
      if (!verified.active) clearIdentity();
      if (['RUNTIME_CLIENT_SOURCE_PAUSED', 'RUNTIME_CLIENT_NOT_ADMITTED'].includes(extractNimiErrorFields(error).reasonCode ?? '')) {
        clearRuntime();
        publish({ runtime: { status: 'unavailable' } });
        report(error, 'runtime');
      } else report(error, 'identity');
    }
  }
  async function adopt(verified: RuntimeClientSession, current: number) {
    if (platform.kind !== 'remote') return false;
    const binding = platform.config.accountBinding;
    const isCurrent = () => {
      if (disposed || operation !== current || !verified.active) return false;
      const expectedAccount = binding?.current()?.expectedNimiAccountId;
      if (expectedAccount && expectedAccount !== verified.identity.accountId) {
        throw createNimiError({ message: 'The linked Nimi account changed during sign-in. Sign in again.',
          reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID', source: 'sdk' });
      }
      return true;
    };
    if (!isCurrent()) return false;
    function holdForRevocation() {
      if (!web?.isRevocationPending(verified.identity.contextId)) return false;
      // A reload must not reopen private content after an interrupted sign-out.
      session = verified; verified.detach(); clearIdentity(); publish({ pendingRevocation: true });
      return true;
    }
    if (holdForRevocation()) return false;
    const owner = currentUser();
    const state = verified.initialContext ?? await verified.read();
    if (state.source.role !== 'app' || state.source.kind !== platform.sourceKind) throw createNimiError({
      message: 'This entry requires an ordinary App source.', reasonCode: 'KIT_REMOTE_APP_SOURCE_REQUIRED', source: 'sdk' });
    await platform.verifySource?.(state.source);
    if (!isCurrent() || owner !== currentUser() || holdForRevocation()) return false;
    if (owner) await binding?.onVerifiedIdentity?.(verified.identity, owner);
    if (!isCurrent() || owner !== currentUser() || holdForRevocation()) return false;
    session = verified; watchIdentity(verified);
    web?.rememberRevisit?.({ accountId: verified.identity.accountId, contextId: verified.identity.contextId,
      expiresAt: verified.identity.expiresAt, sourceRevision: state.source.sourceRevision, localUser: binding?.current()?.contextKey ?? null });
    identify({ displayName: verified.identity.displayName });
    return true;
  }
  async function restore(onVisit = false) {
    if (platform.kind !== 'remote' || !web || restoring) return;
    restoring = true;
    restoreOnResume = false;
    const current = ++operation;
    try {
      const adopted = await exclusive(async () => {
        if (disposed || current !== operation) return false;
        if (!platform.config.accountBinding) generation = crypto.randomUUID();
        if (!currentUser()) { clearIdentity(); return false; }
        const verified = await web.restore(options(), platform.config.accountBinding?.current()?.expectedNimiAccountId);
        if (!verified) {
          if (disposed || current !== operation) return false;
          // Never bounce cold unauthenticated visits silently; only an explicit Home Web launch handoff
          // (?nimi_launch=1) may attempt a one-shot prompt=none revisit automatically on page load.
          const previous = onVisit && web.isOfficialLaunchHandoff?.() ? eligibleRevisit(true) : undefined;
          if (previous) {
            publish({ busy: 'sign-in', issue: null });
            await beginLogin(current, previous);
          } else clearIdentity();
          return false;
        }
        try {
          if (await adopt(verified, current)) return true;
        } finally { if (session !== verified) verified.detach(); }
        return false;
      });
      if (adopted && current === operation && platform.config.autoConnect !== false && !manuallyDisconnected(session?.identity.contextId)) await connectRuntime();
    } catch (error) {
      if (!disposed && current === operation) { clearIdentity('unavailable'); publish({ busy: 'none' }); report(error, 'identity'); }
    } finally { restoring = false; }
  }
  async function initialize() {
    if (platform.kind === 'desktop') { await recheck(); return; }
    const url = platform.callbackUrl();
    if (await acceptCallback(url) || disposed || snapshot.identity.status !== 'checking' || completingCallback === operation) return;
    if (web && matchesRuntimeClientCallback(url, platform.config.redirectUri, platform.config.localDev)) {
      const params = new URL(url).searchParams;
      if (params.has('code') || params.has('error')) {
        platform.clearCallback(); clearIdentity();
        report(createNimiError({ message: 'The sign-in callback does not match this attempt.', reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID', source: 'sdk' }), 'identity');
        return;
      }
    }
    if (web) await restore(true); else publish({ identity: { status: 'signed-out' } });
  }
  /** Receives an OS callback without reloading the renderer. A handled URL is
   * not an authenticated identity; consumers observe the verified snapshot. */
  async function acceptCallback(url: string): Promise<boolean> {
    if (disposed || platform.kind !== 'remote' || completingCallback === operation || snapshot.identity.status === 'signed-in') return false;
    let callback: URL;
    try { callback = new URL(url); } catch { return false; }
    if (!matchesRuntimeClientCallback(url, platform.config.redirectUri, platform.config.localDev)
      || (!callback.searchParams.has('code') && !callback.searchParams.has('error'))) return false;
    const saved = platform.storage.getItem(transactionKey);
    // A previous browser attempt can return while a new native preflight is
    // still preparing. There is no current callback to consume yet.
    if (!saved && snapshot.busy === 'sign-in') return false;
    // Unrelated deep links and delayed callbacks must not consume the current attempt.
    let transaction: unknown;
    try { transaction = saved ? JSON.parse(saved) : null; } catch { transaction = null; }
    if (transaction && typeof transaction === 'object' && 'state' in transaction
      && callback.searchParams.get('state') !== transaction.state) return false;
    platform.storage.removeItem(transactionKey);
    platform.clearCallback();
    const current = ++operation;
    completingCallback = current;
    publish({ busy: 'sign-in', issue: null });
    try {
      const adopted = await exclusive(async () => {
        if (disposed || current !== operation) return false;
        if (!saved) throw createNimiError({ message: 'The sign-in attempt expired. Sign in again.', reasonCode: 'KIT_REMOTE_APP_LOGIN_EXPIRED', source: 'sdk' });
        const parsed = JSON.parse(saved);
        if (web && !web.isCurrentAttempt(parsed.state)) throw createNimiError({
          message: 'A more recent sign-in replaced this attempt.', reasonCode: 'KIT_REMOTE_APP_LOGIN_EXPIRED', source: 'sdk' });
        web?.forgetAttempt(parsed.state);
        if (!platform.config.accountBinding) generation = parsed.applicationUserContext;
        const verified = await platform.complete(options(), parsed, url);
        // The successful exchange already replaced the browser cookie, including when this tab's admission fails.
        web?.notify({ kind: 'established', contextId: verified.identity.contextId });
        try {
          if (await adopt(verified, current)) {
            if (web && typeof parsed.returnPath === 'string') platform.clearCallback(parsed.returnPath);
            return true;
          }
        } finally {
          if (session !== verified) {
            if (disposed && web) verified.detach();
            else {
              web?.notify({ kind: 'ended', contextId: verified.identity.contextId });
              try { await verified.end(); web?.confirmRevocation(verified.identity.contextId); }
              catch (error) {
                if (extractNimiErrorFields(error).reasonCode === 'RUNTIME_CLIENT_CONTEXT_MISMATCH') {
                  web?.confirmRevocation(verified.identity.contextId);
                } else if (!disposed && current === operation) {
                  session = verified; publish({ pendingRevocation: true });
                }
                throw error;
              }
            }
          }
        }
        return false;
      });
      if (adopted && current === operation && platform.config.autoConnect !== false) await connectRuntime();
    } catch (error) {
      if (!disposed && current === operation) {
        const reasonCode = extractNimiErrorFields(error).reasonCode;
        clearIdentity(); generation = null;
        if (reasonCode === 'RUNTIME_CLIENT_LOGIN_REQUIRED' || reasonCode === 'RUNTIME_CLIENT_CONSENT_REQUIRED') {
          publish({ issue: null });
        } else {
          report(error, 'identity');
        }
      }
    } finally { if (completingCallback === current) completingCallback = null; }
    return true;
  }
  const binding = platform.kind === 'remote' ? platform.config.accountBinding : undefined;
  let observedBinding = { ...binding?.current() };
  const unsubscribe = binding?.subscribe(() => {
    const next = binding.current();
    const previous = observedBinding;
    observedBinding = { ...next };
    if (previous.contextKey !== next?.contextKey ||
      (previous.expectedNimiAccountId && previous.expectedNimiAccountId !== next?.expectedNimiAccountId) ||
      (session && next?.expectedNimiAccountId && next.expectedNimiAccountId !== session.identity.accountId)) void signOut();
  });
  const unsubscribeWeb = web?.subscribe(event => {
    if (event.kind === 'established' && session?.identity.contextId !== event.contextId) restoreOnResume = true;
    if (!session || (event.kind === 'ended' ? event.contextId !== session.identity.contextId : event.contextId === session.identity.contextId)) return;
    session.detach(); session = null; generation = null;
    clearIdentity(); publish({ pendingRevocation: false, issue: null });
  });
  return Object.freeze({
    ...(platform.kind === 'remote' && !platform.config.localDev ? { officialWebBaseUrl: platform.config.officialWebBaseUrl } : {}),
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start: () => started ??= initialize(), acceptCallback, recheck,
    connectRuntime() {
      if (web && platform.kind === 'remote' && session) {
        try { web.setDisconnected?.(session.identity.contextId, false); } catch { /* Best-effort clear before connect. */ }
      }
      return connectRuntime();
    },
    cancelSignIn() {
      if (platform.kind !== 'remote' || snapshot.busy !== 'sign-in') return;
      clearIdentity(); generation = null; platform.storage.removeItem(transactionKey);
    },
    disconnectRuntime() {
      clearRuntime(); publish({ issue: null });
      if (web && platform.kind === 'remote' && session) {
        try { web.setDisconnected?.(session.identity.contextId, true); }
        catch (error) { report(error, 'runtime'); }
      }
    },
    suspendRuntime,
    account: platform.kind === 'remote' ? { kind: 'app-session' as const, signIn, signOut }
      : { kind: 'home-managed' as const, async openAccountOwner() { try { await platform.openAccountOwner(); } catch (error) { report(error, 'identity'); } } },
    dispose() {
      clearIdentity(); disposed = true; generation = null; unsubscribe?.(); unsubscribeWeb?.(); listeners.clear();
      if (web) session?.detach(); else void session?.end().catch(() => undefined);
    },
  });
}

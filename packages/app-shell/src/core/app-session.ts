import type { NimiAppFeatureAvailability, NimiAppRuntimeClient, NimiLocalAppClient } from '@nimiplatform/sdk/app';
import {
  matchesRuntimeClientCallback,
  type authorizeRuntimeClientAppInline,
  type completeRuntimeClientLogin,
  type prepareRuntimeClientLogin,
  type RuntimeClientLoginOptions,
  type RuntimeClientSession,
} from '@nimiplatform/sdk/realm/runtime-client';
import type {
  connectRemoteRuntime,
  RemoteRuntimeAppConnection,
} from '@nimiplatform/sdk/runtime/remote';
import {
  createNimiError,
  extractNimiErrorFields,
  readNimiExecutionDiagnostic,
} from '@nimiplatform/sdk/types';
import type {
  NimiAppIdentity,
  NimiAppSession,
  NimiAppSessionIssue,
  NimiAppSessionSnapshot,
  NimiAppView,
  NimiAppWebView,
  NimiCenterTarget,
  NimiRemoteAppConfig,
  NimiShellConnectStage,
} from './types.js';

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

export type WebAppRevisit = {
  readonly accountId: string;
  readonly sourceRevision: number;
  readonly contextId: string;
  readonly expiresAt: string;
  readonly localUser: string | null;
};

export type WebAppContextChange = Readonly<{
  kind: 'established' | 'ended';
  contextId: string;
}>;

export type NimiRemoteAppPlatform = {
  kind: 'remote';
  config: NimiRemoteAppConfig;
  sourceKind: 'web' | 'android-app-link' | 'android-dev-scheme';
  verifySource?(source: Awaited<ReturnType<RuntimeClientSession['read']>>['source']): Promise<void>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  callbackUrl(): string;
  navigate(url: string): void | Promise<void>;
  clearCallback(returnPath?: string): void;
  center?: {
    current(): NimiCenterTarget | null;
    restore(target: unknown): void;
  };
  /** A first-party Web page binds its current login. No redirect or shared App cookie. */
  inline?: {
    expectedAccountId: string;
    expectedBindingId: string;
    authorize: typeof authorizeRuntimeClientAppInline;
    currentAccountId(): Promise<string | null>;
  };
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

export type NimiDesktopAppPlatform = {
  kind: 'desktop';
  client: NimiLocalAppClient;
  openAccountOwner(): Promise<void>;
};

// A manual disconnect, identity change or admission failure replaces the
// suspended runtime. Only the latest foreground check may resume that runtime.
export function createRuntimeLifecycle(session: NimiAppSession, reconnect = true) {
  let suspended: NimiAppSessionSnapshot | null = null;
  let check = 0;
  return {
    get pending() {
      return suspended !== null;
    },
    suspend() {
      check++;
      const { status } = session.getSnapshot().runtime;
      if (status === 'connected' || status === 'connecting' || status === 'recovering') {
        session.suspendRuntime();
        const after = session.getSnapshot();
        if (reconnect && !after.revoked) suspended = after;
      }
    },
    async resume() {
      const current = ++check;
      await session.recheck();
      if (current !== check || !suspended) return;
      const previous = suspended;
      suspended = null;
      const next = session.getSnapshot();
      if (
        next.identity === previous.identity && next.runtime === previous.runtime
        && next.identity.status === 'signed-in' && next.runtime.status === 'disconnected'
        && !next.runtime.reason && !next.issue && !next.pendingRevocation && !next.revoked
      ) {
        await session.connectRuntime();
      }
    },
  };
}

// @nimi-authority: rule.nimi.platform.ui-design-system.remote-app-session
/** One consumer lifetime; SDK/Host own identity and permissions. Platform
 * factories supply these ports so ordinary Apps do not implement them. */
export function createNimiAppSession(platform: NimiDesktopAppPlatform): NimiAppSession<NimiLocalAppClient>;
export function createNimiAppSession(platform: NimiRemoteAppPlatform): NimiAppSession;
export function createNimiAppSession(platform: NimiRemoteAppPlatform | NimiDesktopAppPlatform): NimiAppSession;
export function createNimiAppSession(platform: NimiRemoteAppPlatform | NimiDesktopAppPlatform): NimiAppSession {
  let snapshot: NimiAppSessionSnapshot = Object.freeze<NimiAppSessionSnapshot>({
    identity: { status: 'checking' },
    runtime: { status: 'disconnected' },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    revoked: false,
    view: null,
    webView: null,
  });
  let hadAdmittedSession = false;
  let revokedLatch = false;
  const web = platform.kind === 'remote' ? platform.web : undefined;
  const inline = platform.kind === 'remote' ? platform.inline : undefined;
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => (web ? web.exclusive(work) : work());
  let admission: {
    bindingId: string;
    sourceRevision: number;
    viewKey?: string;
    displayName?: string;
  } | null = null;
  let knownTarget: { bindingId: string; sourceRevision: number } | null = null;
  let knownPcDisplayName: string | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryDeadline: ReturnType<typeof setTimeout> | undefined;
  let recoveryAttempts = 0;
  let session: RuntimeClientSession | null = null;
  let peer: RemoteRuntimeAppConnection | null = null;
  let identityScope: AbortController | null = null;
  let runtimeScope: AbortController | null = null;
  let pending: AbortController | null = null;
  let identityKey = 0;
  let connectionKey = 0;
  let operation = 0;
  let readOperation = 0;
  let disposed = false;
  let generation: string | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let removeInvalidation: (() => void) | undefined;
  let started: Promise<void> | undefined;
  let completingCallback: number | null = null;
  let restoring = false;
  let restoreOnResume = false;
  const listeners = new Set<() => void>();
  const transactionKey = platform.kind === 'remote' ? `nimi.remote-app.${platform.config.clientId}.login` : '';
  const manuallyDisconnected = (id: string | undefined) => Boolean(id && web?.isDisconnected?.(id));
  const currentUser = () =>
    disposed
      ? null
      : platform.kind === 'remote' && platform.config.accountBinding
        ? (platform.config.accountBinding.current()?.contextKey ?? null)
        : generation;
  const options = () => {
    if (platform.kind !== 'remote') throw new Error('Remote login is unavailable on this Host.');
    return { ...platform.config, currentUserContext: currentUser };
  };

  function markUnexpectedSessionLoss() {
    if (!hadAdmittedSession) return;
    revokedLatch = true;
    hadAdmittedSession = false;
  }

  function publish(next: Partial<NimiAppSessionSnapshot>) {
    if (disposed) return;
    const nextIdentity = next.identity ?? snapshot.identity;
    const nextRuntime = next.runtime ?? snapshot.runtime;
    const nextBusy = next.busy ?? snapshot.busy;
    const nextIssue = 'issue' in next ? next.issue! : snapshot.issue;
    const nextPendingRevocation = next.pendingRevocation ?? snapshot.pendingRevocation;
    const rawWebView = 'webView' in next ? next.webView! : snapshot.webView;

    if (REVOCATION_REASON_CODES.has(nextIssue?.reasonCode ?? '')) {
      revokedLatch = true;
      hadAdmittedSession = false;
    }

    const revoked =
      revokedLatch
      || nextPendingRevocation
      || REVOCATION_REASON_CODES.has(nextIssue?.reasonCode ?? '');

    let nextWebView: NimiAppWebView | null = null;
    let nextView: NimiAppView | null = null;
    if (!revoked && nextIdentity.status === 'signed-in') {
      nextWebView = rawWebView;
      if (nextWebView !== null) {
        nextView = nextWebView;
      } else if (nextRuntime.status === 'connected') {
        nextView =
          snapshot.view !== null
          && snapshot.view.viewKey === nextRuntime.scope.viewKey
          && snapshot.view.scope === nextRuntime.scope
            ? snapshot.view
            : Object.freeze({ viewKey: nextRuntime.scope.viewKey, scope: nextRuntime.scope });
      }
    }

    snapshot = Object.freeze({
      identity: nextIdentity,
      runtime: nextRuntime,
      busy: nextBusy,
      issue: nextIssue,
      pendingRevocation: nextPendingRevocation,
      revoked,
      view: nextView,
      webView: nextWebView,
    });
    for (const listener of listeners) listener();
  }

  function issueFor(error: unknown, area: 'identity' | 'runtime'): NimiAppSessionIssue {
    const fields = extractNimiErrorFields(error);
    const diagnostic =
      readNimiExecutionDiagnostic((error as { diagnostic?: unknown } | null)?.diagnostic)
      ?? readNimiExecutionDiagnostic((error as { details?: { diagnostic?: unknown } } | null)?.details?.diagnostic);
    return {
      area,
      message: error instanceof Error ? error.message : String(error),
      reasonCode: fields.reasonCode || 'APP_SHELL_CONNECTION_FAILED',
      ...(fields.actionHint ? { actionHint: fields.actionHint } : {}),
      ...(diagnostic ? { diagnostic } : {}),
    };
  }

  function report(error: unknown, area: 'identity' | 'runtime') {
    const issue = issueFor(error, area);
    if (REVOCATION_REASON_CODES.has(issue.reasonCode) && snapshot.runtime.status === 'connected') {
      runtimeUnavailable(error);
      return;
    }
    publish({ issue });
  }

  function releasePeerHandles(): number {
    clearTimeout(recoveryTimer);
    clearTimeout(recoveryDeadline);
    recoveryTimer = undefined;
    recoveryDeadline = undefined;
    recoveryAttempts = 0;
    const gen = ++operation;
    const previousPending = pending;
    pending = null;
    const previousScope = runtimeScope;
    runtimeScope = null;
    const previous = peer;
    peer = null;
    previousPending?.abort();
    previousScope?.abort();
    previous?.close();
    return gen;
  }

  function clearRuntime(next: Partial<NimiAppSessionSnapshot> = {}) {
    admission = null;
    const isRevocation = REVOCATION_REASON_CODES.has(next.issue?.reasonCode ?? '');
    if (isRevocation) {
      revokedLatch = true;
      hadAdmittedSession = false;
    }
    const gen = releasePeerHandles();
    if (disposed) return;
    if (operation !== gen) {
      if (!isRevocation) return;
      if (snapshot.identity.status === 'signed-out' || snapshot.busy === 'sign-out') return;
      publish({
        runtime: next.runtime ?? {
          status: 'unavailable',
          ...(snapshot.runtime.displayName ? { displayName: snapshot.runtime.displayName } : {}),
        },
        webView: null,
        issue: next.issue ?? null,
      });
      return;
    }
    publish({
      runtime: { status: 'disconnected', ...(knownPcDisplayName ? { displayName: knownPcDisplayName } : {}) },
      webView: null,
      issue: null,
      ...next,
    });
  }

  function runtimeUnavailable(error: unknown) {
    clearRuntime({
      runtime: { status: 'unavailable', ...(knownPcDisplayName ? { displayName: knownPcDisplayName } : {}) },
      issue: issueFor(error, 'runtime'),
    });
  }

  function manualDisconnect() {
    clearRuntime({
      runtime: { status: 'disconnected', reason: 'manual-disconnect', displayName: knownPcDisplayName },
    });
  }

  // clearIdentity drops the scope before either abort callback runs. The
  // snapshot can still say "signed-in" then, and end() may still need session.
  function canControlRuntime() {
    return platform.kind === 'desktop' || identityScope !== null;
  }

  function suspendRuntime() {
    if (!canControlRuntime()) return;
    if (revokedLatch || snapshot.pendingRevocation) {
      clearRuntime();
      return;
    }
    // A page can be frozen during the initial connection, before it has a view.
    if (!admission && pending) {
      if (!knownTarget) {
        clearRuntime({ runtime: { status: 'unavailable' } });
        return;
      }
      admission = knownTarget;
    }
    if (!admission) {
      clearRuntime();
      return;
    }
    const displayName = admission.displayName ?? knownPcDisplayName;
    const gen = releasePeerHandles();
    if (disposed || operation !== gen || !admission) return;
    publish({
      runtime: { status: 'disconnected', ...(displayName ? { displayName } : {}) },
      webView: admission.viewKey ? Object.freeze({ viewKey: admission.viewKey, scope: null }) : null,
    });
  }

  function clearIdentity(status: 'signed-out' | 'unavailable' = 'signed-out', next: Partial<NimiAppSessionSnapshot> = {}) {
    clearTimeout(expiry);
    expiry = undefined;
    removeInvalidation?.();
    removeInvalidation = undefined;
    const beforeOp = operation;
    const previousIdentityScope = identityScope;
    identityScope = null;
    previousIdentityScope?.abort();
    if (disposed) return;
    knownPcDisplayName = undefined;
    knownTarget = null;
    if (operation !== beforeOp) {
      if (snapshot.identity.status === 'signed-in') {
        publish({ identity: { status }, busy: 'none', ...next });
      }
      return;
    }
    clearRuntime({ identity: { status }, busy: 'none', ...next });
    if (!disposed && snapshot.identity.status === 'signed-in') {
      publish({ identity: { status }, busy: 'none', ...next });
    }
  }

  function identify(user: NimiAppIdentity | null) {
    identityScope ??= new AbortController();
    const freshSignIn = snapshot.identity.status !== 'signed-in';
    if (freshSignIn) identityKey++;
    if (freshSignIn && !snapshot.pendingRevocation) {
      revokedLatch = false;
    }
    if (!revokedLatch && !snapshot.pendingRevocation) {
      hadAdmittedSession = true;
    }
    publish({
      identity: { status: 'signed-in', user, signal: identityScope.signal, viewKey: `identity-${identityKey}` },
      busy: 'none',
      ...(freshSignIn && !snapshot.pendingRevocation ? { issue: null } : {}),
    });
  }

  function connected(client: NimiAppRuntimeClient, features: NimiAppFeatureAvailability, displayName?: string) {
    if (displayName) knownPcDisplayName = displayName;
    runtimeScope = new AbortController();
    const scope = { client, features, signal: runtimeScope.signal, viewKey: `connection-${++connectionKey}` };
    if (!snapshot.pendingRevocation) {
      revokedLatch = false;
    }
    hadAdmittedSession = true;
    publish({
      runtime: { status: 'connected', scope, ...(displayName ? { displayName } : {}) },
      webView: admission?.viewKey ? Object.freeze({ viewKey: admission.viewKey, scope }) : null,
      issue: null,
    });
  }

  function watchIdentity(verified: RuntimeClientSession) {
    const invalid = () => {
      if (session !== verified) return;
      markUnexpectedSessionLoss();
      clearIdentity();
      if (web) session = null;
    };
    verified.signal.addEventListener('abort', invalid, { once: true });
    removeInvalidation = () => verified.signal.removeEventListener('abort', invalid);
    expiry = setTimeout(() => {
      if (session !== verified) return;
      if (inline) {
        clearInactiveIdentity();
      } else if (!verified.active) {
        verified.detach();
        invalid();
      }
    }, Math.max(0, Date.parse(verified.identity.expiresAt) - Date.now()));
    (expiry as unknown as { unref?: () => void }).unref?.();
  }

  function clearInactiveIdentity() {
    // Only a known expiry allows Home to retain drafts. Clear the scope and
    // remove its abort listener before detaching the expired credential.
    const expired = inline && session && !session.signal.aborted && Date.parse(session.identity.expiresAt) <= Date.now()
      ? session : null;
    markUnexpectedSessionLoss();
    clearIdentity('signed-out', expired ? {
      issue: { area: 'identity', reasonCode: 'APP_SHELL_REMOTE_APP_LOGIN_EXPIRED', message: 'Sign in again to reconnect.' },
    } : {});
    expired?.detach();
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
    const displayName = admission?.displayName ?? knownPcDisplayName;
    recoveryDeadline ??= setTimeout(() => {
      // Stop automatic attempts, but let the same admitted view retry with its draft.
      const expectedOp = operation + 1;
      suspendRuntime();
      if (disposed || operation !== expectedOp) return;
      report(
        createNimiError({
          message: 'Could not reconnect to the primary PC.',
          reasonCode: 'DIRECT_CONNECTION_UNAVAILABLE',
          source: 'sdk',
        }),
        'runtime',
      );
    }, 30_000);
    publish({
      runtime: { status: 'recovering', ...(displayName ? { displayName } : {}) },
      webView: Object.freeze({ viewKey, scope: null }),
      issue: null,
    });
  }

  function scheduleRecovery() {
    if (!admission?.viewKey || disposed || !session?.active || snapshot.revoked) return;
    const gen = operation;
    beginRecovery(admission.viewKey);
    if (disposed || !admission?.viewKey || !session?.active || operation !== gen || snapshot.revoked) return;
    const delay = Math.min(1000 * 2 ** recoveryAttempts++, 8000);
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined;
      if (disposed || !admission?.viewKey || !session?.active || operation !== gen || snapshot.revoked) return;
      void connectRuntime();
    }, delay);
  }

  async function connectRuntime() {
    if (disposed || pending || snapshot.runtime.status === 'connected') return;
    if (platform.kind === 'desktop') {
      await recheck();
      return;
    }
    if (!session?.active) {
      clearInactiveIdentity();
      return;
    }
    const verified = session;
    const current = ++operation;
    const controller = new AbortController();
    pending = controller;
    const target = admission;
    const recovering = target?.viewKey;
    const initialDisplayName = target?.displayName ?? knownPcDisplayName ?? verified.initialContext?.primary?.displayName;
    if (initialDisplayName) knownPcDisplayName = initialDisplayName;
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
    if (!recovering) {
      publish({
        runtime: { status: 'connecting', ...(knownPcDisplayName ? { displayName: knownPcDisplayName } : {}) },
        issue: null,
      });
    } else if (recoveryDeadline === undefined) {
      beginRecovery(recovering);
    }
    try {
      if (disposed || current !== operation) return;
      const shouldEnableTunnel =
        platform.config.enableTunnel !== undefined
          ? platform.config.enableTunnel
          : platform.config.remoteAccess?.mode === 'pc-app-tunnel'
            || Boolean(platform.config.remoteAccess?.routes?.length);
      const connection = await platform.connect(verified, {
        signal: controller.signal,
        ...(inline ? { enableTunnel: false } : shouldEnableTunnel ? { enableTunnel: true } : {}),
        expectedBindingId: inline?.expectedBindingId ?? target?.bindingId,
        ...(target ? { expectedSourceRevision: target.sourceRevision } : {}),
        onState(stage: NimiShellConnectStage) {
          if (disposed || current !== operation) return;
          if (stage === 'closed') {
            if (!peer) return;
            const scopeController = runtimeScope;
            runtimeScope = null;
            peer = null;
            scopeController?.abort();
            if (disposed || current !== operation) return;
            if (admission?.viewKey && verified.active) scheduleRecovery();
            else {
              clearRuntime();
            }
          } else if (!recovering && stage !== 'connected') {
            publish({
              runtime: {
                status: 'connecting',
                stage,
                ...(knownPcDisplayName ? { displayName: knownPcDisplayName } : {}),
              },
            });
          }
        },
      });
      if (disposed || current !== operation || !verified.active) {
        connection.close();
        return;
      }
      if (connection.role !== 'app') {
        connection.close();
        throw createNimiError({
          message: 'This entry requires an ordinary App source.',
          reasonCode: 'APP_SHELL_REMOTE_APP_SOURCE_REQUIRED',
          source: 'sdk',
        });
      }
      if (connection.closed) {
        if (pending === controller) pending = null;
        if (recovering) scheduleRecovery();
        else {
          publish({
            runtime: {
              status: 'disconnected',
              ...(connection.primary.displayName ? { displayName: connection.primary.displayName } : {}),
            },
          });
        }
        return;
      }
      if (web || inline) {
        clearTimeout(recoveryDeadline);
        recoveryDeadline = undefined;
        recoveryAttempts = 0;
      }
      knownTarget = { bindingId: connection.primary.bindingId, sourceRevision: connection.sourceRevision };
      admission = {
        ...knownTarget,
        viewKey: web || inline ? recovering ?? `web-${identityKey}-${connectionKey + 1}` : undefined,
        displayName: connection.primary.displayName,
      };
      peer = connection;
      if (pending === controller) pending = null;
      connected(connection, connection.features, connection.primary.displayName);
    } catch (error) {
      if (pending === controller) pending = null;
      if (!disposed && current === operation) {
        const { reasonCode, retryable } = extractNimiErrorFields(error);
        const transient =
          [
            'SDK_RUNTIME_REMOTE_UNAVAILABLE',
            'DIRECT_CONNECTION_UNAVAILABLE',
            'RUNTIME_CONNECTION_UNAVAILABLE',
            'PRIMARY_RUNTIME_OFFLINE',
            'RUNTIME_COORDINATION_UNAVAILABLE',
            'REALM_UNAVAILABLE',
          ].includes(reasonCode ?? '')
          || (reasonCode === 'SDK_REALM_HTTP_REQUEST_FAILED' && retryable);
        if (inline && (reasonCode === 'PRIMARY_RUNTIME_BINDING_CHANGED' || reasonCode === 'PRIMARY_RUNTIME_NOT_BOUND')) {
          await signOut(false, issueFor(error, 'runtime'));
        } else if (recovering && verified.active && transient) {
          scheduleRecovery();
        } else {
          runtimeUnavailable(error);
        }
      }
    } finally {
      if (pending === controller) pending = null;
    }
  }

  async function signOut(manual = false, issue?: NimiAppSessionIssue) {
    const previous = session;
    if (manual) {
      hadAdmittedSession = false;
    } else {
      markUnexpectedSessionLoss();
    }
    clearIdentity('signed-out', {
      runtime: { status: 'disconnected', ...(manual ? { reason: 'signed-out' } : {}) },
      busy: 'sign-out',
      issue: issue ?? null,
    });
    generation = null;
    const current = operation;
    if (platform.kind !== 'remote') return;
    if (previous) web?.notify({ kind: 'ended', contextId: previous.identity.contextId });
    try {
      try {
        if (!inline) platform.storage.removeItem(transactionKey);
      } catch (error) {
        if (!previous) throw error;
      }
      await exclusive(async () => {
        await previous?.end();
      });
      if (previous) web?.confirmRevocation(previous.identity.contextId);
      if (current !== operation) return;
      if (session === previous) session = null;
      if (manual) revokedLatch = false;
      publish({ pendingRevocation: false });
    } catch (error) {
      if (current !== operation) return;
      const replaced = extractNimiErrorFields(error).reasonCode === 'RUNTIME_CLIENT_CONTEXT_MISMATCH';
      if (replaced && previous) web?.confirmRevocation(previous.identity.contextId);
      if (replaced && session === previous) session = null;
      if (manual && replaced) revokedLatch = false;
      publish({ pendingRevocation: !replaced });
      if (!issue) report(error, 'identity');
    } finally {
      if (current === operation) publish({ busy: 'none' });
    }
  }

  async function signIn() {
    if (disposed || platform.kind !== 'remote' || snapshot.busy !== 'none') return;
    hadAdmittedSession = false;
    clearIdentity('signed-out', { busy: 'sign-in' });
    const current = ++operation;
    try {
      await exclusive(async () => {
        if (disposed || current !== operation) return;
        generation = null;
        if (session) {
          web?.notify({ kind: 'ended', contextId: session.identity.contextId });
          const previous = session;
          try {
            await previous.end();
          } catch (error) {
            if (extractNimiErrorFields(error).reasonCode !== 'RUNTIME_CLIENT_CONTEXT_MISMATCH') throw error;
          }
          web?.confirmRevocation(previous.identity.contextId);
          session = null;
        }
        if (disposed || current !== operation) return;
        publish({ pendingRevocation: false });
        await beginLogin(current, eligibleRevisit(true));
      });
    } catch (error) {
      if (!disposed && current === operation) {
        publish({ busy: 'none', pendingRevocation: session !== null });
        report(error, 'identity');
      }
    }
  }

  async function beginLogin(current: number, revisit?: WebAppRevisit) {
    if (platform.kind !== 'remote') return;
    generation = crypto.randomUUID();
    if (inline) {
      const verified = await inline.authorize({
        ...options(),
        credentialMode: undefined,
        expectedAccountId: inline.expectedAccountId,
      });
      try {
        const adopted = await adopt(verified, current);
        if (disposed || current !== operation) return;
        if (!adopted) {
          throw createNimiError({
            message: 'The App session ended during sign-in. Sign in again.',
            reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID',
            source: 'sdk',
          });
        }
      } finally {
        if (session !== verified) {
          try {
            await verified.end();
          } catch (error) {
            // Preserve the admission error. Only keep the handle for a later
            // end attempt if this authorization still owns the sign-in.
            if (!disposed && current === operation && extractNimiErrorFields(error).reasonCode !== 'RUNTIME_CLIENT_CONTEXT_MISMATCH') {
              session = verified;
            }
          }
        }
      }
      if (platform.config.autoConnect !== false) await connectRuntime();
      return;
    }
    const prepared = await platform.prepare(
      options(),
      platform.config.accountBinding?.current()?.expectedNimiAccountId,
      revisit,
    );
    if (disposed || current !== operation) return;
    web?.rememberAttempt(prepared.transaction.state);
    // A callback creates a new document. Carry only navigation in the existing
    // tab-local transaction, never an Agent handle from a previous session.
    const target = web && platform.center?.current();
    const center = target ? { section: target.section, slotId: target.section === 'models' ? target.slotId : undefined } : undefined;
    platform.storage.setItem(
      transactionKey,
      JSON.stringify({ ...prepared.transaction, ...(web ? { returnPath: web.returnPath(), center } : {}) }),
    );
    await platform.navigate(prepared.authorizationUrl);
  }

  async function recheck() {
    if (disposed || snapshot.busy !== 'none' || restoring || ((web || inline) && snapshot.identity.status === 'checking')) return;
    if (inline && snapshot.identity.status === 'signed-out') return;
    const current = operation;
    const read = ++readOperation;
    if (platform.kind === 'desktop') {
      try {
        const status = await platform.client.auth.status();
        if (disposed || current !== operation || read !== readOperation) return;
        if (!status.sessionBound) {
          if (status.state !== 'unavailable') {
            markUnexpectedSessionLoss();
          }
          clearIdentity(status.state === 'unavailable' ? 'unavailable' : 'signed-out', {
            runtime: { status: 'unavailable' },
            issue: issueFor(createNimiError({
              message: 'Check your Nimi Home account and App access.',
              reasonCode: status.reasonCode,
              actionHint: status.actionHint,
              source: 'runtime',
            }), 'runtime'),
          });
          return;
        }
        const user = await platform.client.currentUser.get().catch((error) => {
          if (extractNimiErrorFields(error).reasonCode === 'SDK_LOCAL_APP_CURRENT_USER_UNAVAILABLE') return null;
          throw error;
        });
        if (disposed || current !== operation || read !== readOperation) return;
        publish({ issue: null });
        identify(user);
        if (snapshot.runtime.status !== 'connected') connected(platform.client, status.features);
      } catch (error) {
        if (!disposed && current === operation && read === readOperation) {
          clearIdentity('unavailable', { runtime: { status: 'unavailable' }, issue: issueFor(error, 'runtime') });
        }
      }
      return;
    }

    if (!session?.active) {
      if (web && (restoreOnResume || snapshot.identity.status === 'unavailable') && !snapshot.pendingRevocation) {
        await restore();
      } else if (snapshot.identity.status !== 'signed-out') {
        clearInactiveIdentity();
      }
      return;
    }

    const verified = session;
    try {
      if (inline) {
        const owner = await inline.currentAccountId();
        if (disposed || current !== operation || read !== readOperation || verified !== session) return;
        if (owner !== verified.identity.accountId) {
          await signOut();
          return;
        }
        if (!verified.active) {
          clearInactiveIdentity();
          return;
        }
      }
      const state = await verified.read();
      if (disposed || current !== operation || read !== readOperation || verified !== session) return;
      if (state.source.role !== 'app' || state.source.kind !== platform.sourceKind) {
        await signOut();
        return;
      }
      if (inline && state.primary?.bindingId !== inline.expectedBindingId) {
        await signOut(false, issueFor(bindingChanged(state), 'runtime'));
        return;
      }
      rememberPrimary(state);
      if (web?.isRevocationPending(verified.identity.contextId)) {
        hadAdmittedSession = false;
        clearIdentity('signed-out', { pendingRevocation: true });
        verified.detach();
      } else if (admission && snapshot.runtime.status === 'disconnected' && manuallyDisconnected(verified.identity.contextId)) {
        manualDisconnect();
      } else if (
        admission
        && (state.primary?.bindingId !== admission.bindingId
          || state.source.sourceRevision !== admission.sourceRevision)
      ) {
        const sameBinding = state.primary?.bindingId === admission.bindingId;
        clearRuntime({
          issue: issueFor(createNimiError({
            message: 'The primary PC binding or App source changed. Connect again.',
            reasonCode: sameBinding ? 'RUNTIME_CLIENT_SOURCE_CHANGED' : 'PRIMARY_RUNTIME_BINDING_CHANGED',
            source: 'realm',
          }), 'runtime'),
        });
      } else {
        publish({ issue: null });
      }
    } catch (error) {
      if (disposed || current !== operation || session !== verified || read !== readOperation) return;
      if (!verified.active) {
        markUnexpectedSessionLoss();
        clearIdentity('signed-out', { issue: issueFor(error, 'identity') });
      } else if (inline && ['PRIMARY_RUNTIME_BINDING_CHANGED', 'PRIMARY_RUNTIME_NOT_BOUND'].includes(extractNimiErrorFields(error).reasonCode ?? '')) {
        await signOut(false, issueFor(error, 'runtime'));
      } else if (REVOCATION_REASON_CODES.has(extractNimiErrorFields(error).reasonCode ?? '')) {
        runtimeUnavailable(error);
      } else {
        report(error, 'identity');
      }
    }
  }

  function rememberPrimary(state: Awaited<ReturnType<RuntimeClientSession['read']>>) {
    knownTarget = state.primary ? { bindingId: state.primary.bindingId, sourceRevision: state.source.sourceRevision } : null;
    if (state.primary?.displayName) knownPcDisplayName = state.primary.displayName;
  }

  function bindingChanged(state: Awaited<ReturnType<RuntimeClientSession['read']>>) {
    return createNimiError({
      message: 'Check your primary PC binding before reconnecting.',
      reasonCode: state.primary ? 'PRIMARY_RUNTIME_BINDING_CHANGED' : 'PRIMARY_RUNTIME_NOT_BOUND',
      source: 'realm',
    });
  }

  async function adopt(verified: RuntimeClientSession, current: number) {
    if (platform.kind !== 'remote') return false;
    const binding = platform.config.accountBinding;
    const isCurrent = () => {
      if (disposed || operation !== current || !verified.active) return false;
      const expectedAccount = inline?.expectedAccountId ?? binding?.current()?.expectedNimiAccountId;
      if (expectedAccount && expectedAccount !== verified.identity.accountId) {
        throw createNimiError({
          message: 'The linked Nimi account changed during sign-in. Sign in again.',
          reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID',
          source: 'sdk',
        });
      }
      return true;
    };
    if (!isCurrent()) return false;

    function holdForRevocation() {
      if (!web?.isRevocationPending(verified.identity.contextId)) return false;
      session = verified;
      verified.detach();
      clearIdentity('signed-out', { pendingRevocation: true });
      return true;
    }

    if (holdForRevocation()) return false;
    const owner = currentUser();
    const state = verified.initialContext ?? (await verified.read());
    if (inline && state.primary?.bindingId !== inline.expectedBindingId) {
      throw bindingChanged(state);
    }
    if (state.source.role !== 'app' || state.source.kind !== platform.sourceKind) {
      throw createNimiError({
        message: 'This entry requires an ordinary App source.',
        reasonCode: 'APP_SHELL_REMOTE_APP_SOURCE_REQUIRED',
        source: 'sdk',
      });
    }
    await platform.verifySource?.(state.source);
    if (!isCurrent() || owner !== currentUser() || holdForRevocation()) return false;
    if (owner) await binding?.onVerifiedIdentity?.(verified.identity, owner);
    if (!isCurrent() || owner !== currentUser() || holdForRevocation()) return false;
    session = verified;
    rememberPrimary(state);
    watchIdentity(verified);
    web?.rememberRevisit?.({
      accountId: verified.identity.accountId,
      contextId: verified.identity.contextId,
      expiresAt: verified.identity.expiresAt,
      sourceRevision: state.source.sourceRevision,
      localUser: binding?.current()?.contextKey ?? null,
    });
    identify({
      displayName: verified.identity.displayName,
      accountId: verified.identity.accountId,
    });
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
        if (!currentUser()) {
          clearIdentity();
          return false;
        }
        const verified = await web.restore(options(), platform.config.accountBinding?.current()?.expectedNimiAccountId);
        if (!verified) {
          if (disposed || current !== operation) return false;
          const previous = onVisit && web.isOfficialLaunchHandoff?.() ? eligibleRevisit(true) : undefined;
          if (previous) {
            publish({ busy: 'sign-in', issue: null });
            await beginLogin(current, previous);
          } else {
            clearIdentity();
          }
          return false;
        }
        try {
          if (await adopt(verified, current)) return true;
        } finally {
          if (session !== verified) verified.detach();
        }
        return false;
      });
      if (
        adopted
        && current === operation
        && platform.config.autoConnect !== false
        && !manuallyDisconnected(session?.identity.contextId)
      ) {
        await connectRuntime();
      }
    } catch (error) {
      if (!disposed && current === operation) {
        clearIdentity('unavailable', { issue: issueFor(error, 'identity') });
      }
    } finally {
      restoring = false;
    }
  }

  async function initialize() {
    if (platform.kind === 'desktop') {
      await recheck();
      return;
    }
    if (inline) return signIn();
    const url = platform.callbackUrl();
    if (
      (await acceptCallback(url))
      || disposed
      || snapshot.identity.status !== 'checking'
      || completingCallback === operation
    ) {
      return;
    }
    if (web && matchesRuntimeClientCallback(url, platform.config.redirectUri, platform.config.localDev)) {
      const params = new URL(url).searchParams;
      if (params.has('code') || params.has('error')) {
        platform.clearCallback();
        clearIdentity();
        report(
          createNimiError({
            message: 'The sign-in callback does not match this attempt.',
            reasonCode: 'RUNTIME_CLIENT_INPUT_INVALID',
            source: 'sdk',
          }),
          'identity',
        );
        return;
      }
    }
    if (web) await restore(true);
    else publish({ identity: { status: 'signed-out' } });
  }

  async function acceptCallback(url: string): Promise<boolean> {
    if (
      disposed
      || inline
      || platform.kind !== 'remote'
      || completingCallback === operation
      || snapshot.identity.status === 'signed-in'
    ) {
      return false;
    }
    let callback: URL;
    try {
      callback = new URL(url);
    } catch {
      return false;
    }
    if (
      !matchesRuntimeClientCallback(url, platform.config.redirectUri, platform.config.localDev)
      || (!callback.searchParams.has('code') && !callback.searchParams.has('error'))
    ) {
      return false;
    }
    const saved = platform.storage.getItem(transactionKey);
    if (!saved && snapshot.busy === 'sign-in') return false;
    let transaction: unknown;
    try {
      transaction = saved ? JSON.parse(saved) : null;
    } catch {
      transaction = null;
    }
    if (
      transaction
      && typeof transaction === 'object'
      && 'state' in transaction
      && callback.searchParams.get('state') !== (transaction as { state?: unknown }).state
    ) {
      return false;
    }
    platform.storage.removeItem(transactionKey);
    platform.clearCallback();
    const current = ++operation;
    completingCallback = current;
    publish({ busy: 'sign-in', issue: null });
    try {
      const adopted = await exclusive(async () => {
        if (disposed || current !== operation) return false;
        if (!saved) {
          throw createNimiError({
            message: 'The sign-in attempt expired. Sign in again.',
            reasonCode: 'APP_SHELL_REMOTE_APP_LOGIN_EXPIRED',
            source: 'sdk',
          });
        }
        const parsed = JSON.parse(saved);
        if (web && !web.isCurrentAttempt(parsed.state)) {
          throw createNimiError({
            message: 'A more recent sign-in replaced this attempt.',
            reasonCode: 'APP_SHELL_REMOTE_APP_LOGIN_EXPIRED',
            source: 'sdk',
          });
        }
        web?.forgetAttempt(parsed.state);
        if (!platform.config.accountBinding) generation = parsed.applicationUserContext;
        const verified = await platform.complete(options(), parsed, url);
        web?.notify({ kind: 'established', contextId: verified.identity.contextId });
        try {
          if (await adopt(verified, current)) {
            if (web && typeof parsed.returnPath === 'string') platform.clearCallback(parsed.returnPath);
            if (web && parsed.center) platform.center?.restore(parsed.center);
            return true;
          }
        } finally {
          if (session !== verified) {
            if (disposed && web) {
              verified.detach();
            } else {
              web?.notify({ kind: 'ended', contextId: verified.identity.contextId });
              try {
                await verified.end();
                web?.confirmRevocation(verified.identity.contextId);
              } catch (error) {
                if (extractNimiErrorFields(error).reasonCode === 'RUNTIME_CLIENT_CONTEXT_MISMATCH') {
                  web?.confirmRevocation(verified.identity.contextId);
                } else if (!disposed && current === operation) {
                  session = verified;
                  publish({ pendingRevocation: true });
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
        clearIdentity();
        generation = null;
        if (reasonCode === 'RUNTIME_CLIENT_LOGIN_REQUIRED' || reasonCode === 'RUNTIME_CLIENT_CONSENT_REQUIRED') {
          publish({ issue: null });
        } else {
          report(error, 'identity');
        }
      }
    } finally {
      if (completingCallback === current) completingCallback = null;
    }
    return true;
  }

  const binding = platform.kind === 'remote' ? platform.config.accountBinding : undefined;
  let observedBinding = { ...binding?.current() };
  const unsubscribe = binding?.subscribe(() => {
    const next = binding.current();
    const previous = observedBinding;
    observedBinding = { ...next };
    if (
      previous.contextKey !== next?.contextKey
      || (previous.expectedNimiAccountId && previous.expectedNimiAccountId !== next?.expectedNimiAccountId)
      || (session && next?.expectedNimiAccountId && next.expectedNimiAccountId !== session.identity.accountId)
    ) {
      void signOut();
    }
  });
  const unsubscribeWeb = web?.subscribe((event) => {
    if (event.kind === 'established' && session?.identity.contextId !== event.contextId) restoreOnResume = true;
    if (
      !session
      || (event.kind === 'ended'
        ? event.contextId !== session.identity.contextId
        : event.contextId === session.identity.contextId)
    ) {
      return;
    }
    const previous = session;
    session = null;
    generation = null;
    markUnexpectedSessionLoss();
    clearIdentity('signed-out', { pendingRevocation: false });
    previous.detach();
  });

  return Object.freeze({
    ...(platform.kind === 'remote' && !platform.config.localDev
      ? { officialWebBaseUrl: platform.config.officialWebBaseUrl }
      : {}),
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: () => (started ??= initialize()),
    acceptCallback,
    recheck,
    connectRuntime() {
      if (!canControlRuntime()) return Promise.resolve();
      if (web && platform.kind === 'remote' && session) {
        try {
          web.setDisconnected?.(session.identity.contextId, false);
        } catch {
          // Best-effort clear before connect.
        }
      }
      return connectRuntime();
    },
    cancelSignIn() {
      if (platform.kind !== 'remote' || snapshot.busy !== 'sign-in') return;
      clearIdentity();
      generation = null;
      if (!inline) platform.storage.removeItem(transactionKey);
    },
    disconnectRuntime() {
      if (!canControlRuntime()) return;
      manualDisconnect();
      if (web && platform.kind === 'remote' && session) {
        try {
          web.setDisconnected?.(session.identity.contextId, true);
        } catch (error) {
          report(error, 'runtime');
        }
      }
    },
    suspendRuntime,
    account:
      platform.kind === 'remote'
        ? { kind: 'app-session' as const, signIn, signOut: () => signOut(true) }
        : {
            kind: 'home-managed' as const,
            async openAccountOwner() {
              try {
                await platform.openAccountOwner();
              } catch (error) {
                report(error, 'identity');
              }
            },
          },
    dispose() {
      hadAdmittedSession = false;
      clearIdentity();
      disposed = true;
      generation = null;
      unsubscribe?.();
      unsubscribeWeb?.();
      listeners.clear();
      if (web) session?.detach();
      else void session?.end().catch(() => undefined);
    },
  });
}

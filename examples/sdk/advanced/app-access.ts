/**
 * App Shell scope/revocation posture (portable across managed-web, web, mobile,
 * and native carriers) plus native-only `client.auth.status()` distinction.
 *
 * Ordinary Apps read session posture and revocation events from `<nimi-shell>`
 * (`waitForNimiShell()`). Only native-host Apps receive `NimiLocalAppClient`
 * with `client.auth.status()`; portable `NimiAppRuntimeClient` intentionally
 * omits `auth`, `currentUser`, and `host`.
 */

import type { NimiAppFeatureAvailability, NimiLocalAppClient } from '@nimiplatform/sdk/app';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';

/** Structural subset of `NimiShellElement` from `@nimiplatform/app-shell`. */
export type NimiAccessShell = {
  readonly snapshot: {
    readonly identity: { readonly status: 'checking' | 'signed-out' | 'unavailable' | 'signed-in' };
    readonly runtime:
      | { readonly status: 'disconnected' | 'unavailable' | 'recovering' | 'connecting' }
      | { readonly status: 'connected'; readonly scope: { readonly features: NimiAppFeatureAvailability } };
    readonly pendingRevocation: boolean;
    readonly issue: { readonly area: 'identity' | 'runtime'; readonly reasonCode: string; readonly message: string; readonly actionHint?: string } | null;
  };
  addEventListener(type: 'nimi:revoked', listener: (event: CustomEvent<{ readonly reasonCode?: string }>) => void): void;
  removeEventListener(type: 'nimi:revoked', listener: (event: CustomEvent<{ readonly reasonCode?: string }>) => void): void;
};

// #region shell-scope
export type ShellAccessPosture =
  | { readonly kind: 'ready'; readonly features: NimiAppFeatureAvailability }
  | { readonly kind: 'revoking' }
  | { readonly kind: 'connecting' }
  | {
      readonly kind: 'unavailable';
      readonly reasonCode: string | null;
      readonly actionHint: string | null;
      readonly message: string;
    };

/** Portable posture check for any App using `@nimiplatform/app-shell`. */
export function readShellAccessPosture(shell: NimiAccessShell): ShellAccessPosture {
  const { snapshot } = shell;
  if (snapshot.pendingRevocation) {
    return { kind: 'revoking' };
  }
  if (snapshot.runtime.status === 'connected') {
    return { kind: 'ready', features: snapshot.runtime.scope.features };
  }
  if (snapshot.identity.status === 'checking' || snapshot.runtime.status === 'connecting' || snapshot.runtime.status === 'recovering') {
    return { kind: 'connecting' };
  }
  return {
    kind: 'unavailable',
    reasonCode: snapshot.issue?.reasonCode ?? null,
    actionHint: snapshot.issue?.actionHint ?? null,
    message: snapshot.issue?.message ?? `Session is ${snapshot.identity.status} / ${snapshot.runtime.status}.`,
  };
}

/** Clear sensitive drafts and abort active work immediately when access is revoked. */
export function onShellRevoked(
  shell: NimiAccessShell,
  cleanup: (reasonCode?: string) => void,
): () => void {
  const listener = (event: CustomEvent<{ readonly reasonCode?: string }>) => {
    cleanup(event.detail?.reasonCode);
  };
  shell.addEventListener('nimi:revoked', listener);
  return () => shell.removeEventListener('nimi:revoked', listener);
}
// #endregion shell-scope

// #region native-status
export type NativeSessionPosture =
  | { readonly kind: 'bound'; readonly features: NimiAppFeatureAvailability }
  | {
      readonly kind: 'unavailable';
      readonly reasonCode: string;
      readonly actionHint: string;
      readonly retryable: boolean;
    };

/**
 * Native-carrier-only session status check.
 * `client.auth` exists only on native `NimiLocalAppClient` and is not present
 * on the portable `NimiAppRuntimeClient` exposed by `shell.scope.client`.
 */
export async function readAppSessionPosture(client: NimiLocalAppClient): Promise<NativeSessionPosture> {
  const session = await client.auth.status();
  if (session.sessionBound) {
    return { kind: 'bound', features: session.features };
  }
  return {
    kind: 'unavailable',
    reasonCode: session.reasonCode,
    actionHint: session.actionHint,
    retryable: session.retryable,
  };
}

export type AppOperationFailure = {
  readonly reasonCode: string | null;
  readonly actionHint: string | null;
  readonly traceId: string | null;
  readonly message: string;
};

export function describeAppOperationFailure(error: unknown): AppOperationFailure {
  const fields = extractNimiErrorFields(error);
  return {
    reasonCode: fields.reasonCode ?? null,
    actionHint: fields.actionHint ?? null,
    traceId: fields.traceId ?? null,
    message: fields.message ?? (error instanceof Error ? error.message : String(error)),
  };
}
// #endregion native-status

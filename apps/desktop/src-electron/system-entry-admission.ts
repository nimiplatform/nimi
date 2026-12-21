import { randomUUID } from 'node:crypto';
import { NimiElectronShellHostError, type NimiElectronLocalAppMaintenanceFailure } from '@nimiplatform/kit/shell/electron/main';
import type { SystemEntryAdmission, SystemEntryAdmissionState, SystemEntryFocusSource } from '../src/shell/shared/system-entry-types.js';

type AccountObservation = Readonly<{
  state: string;
  accountProjection?: Readonly<{ accountId: string; realmEnvironmentId: string }>;
}>;
type ProductObservation = Readonly<{
  state?: string;
  record?: null | Readonly<{ dataRoot?: null | Readonly<{ status?: string; rootActivationId?: string | null }> }>;
  rootHandoff?: null | Readonly<{ disposition?: string; rootActivationId?: string }>;
}>;

export type SystemEntryFocusAuthorization = (generation: string, requestId: string, source: SystemEntryFocusSource) => Promise<() => void>;

// @nimi-authority: rule.nimi.desktop.bridge-ipc.system-entry-isolation
/** The random generation fences views. Only the two owner reads admit work. */
export function createSystemEntryAdmission(input: {
  readAccount(): Promise<AccountObservation>;
  readProduct(): Promise<unknown>;
  normalWorkAllowed(): boolean;
  onInvalidated(cause?: NimiElectronLocalAppMaintenanceFailure): void;
  onScopeChanged?(previous: SystemEntryAdmission, accountChanged: boolean): void;
}) {
  let generation = randomUUID();
  let identity = '';
  let lastAccountIdentity = '';
  let state: SystemEntryAdmissionState = 'unknown';
  let locked = false;
  let invalidation = 0;
  let pending: Promise<SystemEntryAdmission> | undefined;
  const snapshot = (): SystemEntryAdmission => ({ generation, state });
  const invalidate = (cause?: NimiElectronLocalAppMaintenanceFailure) => {
    invalidation += 1;
    generation = randomUUID();
    identity = '';
    state = locked ? 'locked' : 'unknown';
    input.onInvalidated(cause);
  };
  const observeAccount = (account: AccountObservation | null, cause?: NimiElectronLocalAppMaintenanceFailure) => {
    if (!account && cause) {
      // Keep only the comparison key so the same account's replacement
      // snapshot does not turn a transport outage into a second sign-out.
      invalidate(cause);
      return;
    }
    const next = account && (account.state === 'authenticated' || account.state === 'refresh-pending') && account.accountProjection
      ? `${account.accountProjection.realmEnvironmentId}:${account.accountProjection.accountId}` : '';
    if (next !== lastAccountIdentity || !next) {
      lastAccountIdentity = next;
      invalidate();
    }
  };
  const read = (): Promise<SystemEntryAdmission> => {
    if (locked) return Promise.resolve(snapshot());
    if (pending) return pending;
    const version = invalidation;
    // Product Control reports retryability directly, while Account uses the
    // shell error envelope. Keep the source of the error that won the race.
    let productFailure: unknown;
    pending = Promise.all([input.readAccount(), input.readProduct().catch(error => {
      productFailure = error;
      throw error;
    })]).then(([account, raw]) => {
      if (version !== invalidation) return snapshot();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('system-entry-product-observation-invalid');
      const product = raw as ProductObservation;
      const activation = product.record?.dataRoot?.rootActivationId;
      const accountReady = (account.state === 'authenticated' || account.state === 'refresh-pending')
        && Boolean(account.accountProjection?.accountId && account.accountProjection.realmEnvironmentId);
      const productReady = input.normalWorkAllowed()
        && product.state === 'ready_for_use' && product.record?.dataRoot?.status === 'ready'
        && typeof activation === 'string' && activation.length > 0
        && product.rootHandoff?.disposition === 'active_current_process'
        && product.rootHandoff.rootActivationId === activation;
      const nextState: SystemEntryAdmissionState = !accountReady
        ? account.state === 'unavailable' ? 'unknown' : 'login-required'
        : productReady ? 'ready' : 'recovery-required';
      const nextIdentity = `${nextState}:${account.accountProjection?.realmEnvironmentId ?? ''}:${account.accountProjection?.accountId ?? ''}:${activation ?? ''}`;
      const nextAccountIdentity = accountReady ? `${account.accountProjection!.realmEnvironmentId}:${account.accountProjection!.accountId}` : '';
      if (identity !== nextIdentity) {
        const previous = snapshot();
        generation = randomUUID();
        identity = nextIdentity;
        // The host consumes this newly read admission immediately. Calling its
        // external invalidation hook here would invalidate the read itself.
        input.onScopeChanged?.(previous, Boolean(lastAccountIdentity && lastAccountIdentity !== nextAccountIdentity));
      }
      lastAccountIdentity = nextAccountIdentity;
      state = nextState;
      return snapshot();
    }).catch(error => {
      if (version === invalidation) {
        const interruption = error instanceof Error && 'reasonCode' in error && error.reasonCode === 'runtime-service-unavailable'
          && (error === productFailure
            ? 'retryable' in error && error.retryable === true
            : error instanceof NimiElectronShellHostError && error.details?.retryable === true);
        invalidate(interruption ? { reasonCode: 'runtime-service-unavailable', retryable: true } : undefined);
      }
      throw error;
    }).finally(() => { pending = undefined; });
    return pending;
  };
  return {
    read, snapshot, invalidate, observeAccount,
    async authorizeFocus(expectedGeneration: string): Promise<() => void> {
      const fresh = await read();
      const assertCurrent = () => {
        if (fresh.state !== 'ready' || fresh.generation !== expectedGeneration
          || state !== 'ready' || generation !== expectedGeneration || locked || !input.normalWorkAllowed()) {
          throw new Error('system-entry-view-stale');
        }
      };
      assertCurrent();
      return assertCurrent;
    },
    setLocked(value: boolean) { if (locked !== value) { locked = value; invalidate(); } },
  };
}

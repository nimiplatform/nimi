import { asNimiError, createNimiError } from '@nimiplatform/sdk/types';

const rejectedRefreshReasons = new Set(['AUTH_INVALID_REFRESH_TOKEN', 'AUTH_REFRESH_TOKEN_REVOKED',
  'AUTH_REFRESH_TOKEN_REPLAY_DETECTED', 'AUTH_TOKEN_EXPIRED', 'AUTH_SESSION_REVOKED',
  'AUTH_INVALID_CREDENTIALS', 'AUTH_INVALID_TOKEN_TYPE', 'AUTH_ACCOUNT_RESTRICTED', 'AUTH_ACCOUNT_NOT_FOUND']);

const RECOVERY_WINDOW_MS = 60_000;
const NETWORK_MARGIN_MS = 10_000;

export function isTransientSessionStatus(status: unknown) {
  return status === 429 || (typeof status === 'number' && status >= 500);
}

function sessionReason(error: unknown) {
  const { reasonCode, details } = asNimiError(error);
  return isTransientSessionStatus(details?.status) ? undefined : reasonCode;
}

function signInRequired() {
  return createNimiError({ reasonCode: 'AUTH_REQUIRED', source: 'sdk', message: 'Sign in again to continue.' });
}

// With the origin lock held, absence of an attempt permits the first renewal.
// An uncertain rotation must reuse the same id until its deadline.
export function createBrowserSessionRenewal(input: {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  key: string;
  renew: (attemptId: string, signal: AbortSignal) => Promise<void>;
}) {
  function closeAttempt() {
    try { input.storage.setItem(input.key, 'closed'); } catch { /* Storage is unavailable. */ }
  }
  function clearAttempt() {
    try { input.storage.removeItem(input.key); } catch { /* Cookie response is authoritative. */ }
  }
  return {
    async renew(): Promise<void> {
      let attemptId: string;
      let startedHere = false;
      let remaining = RECOVERY_WINDOW_MS - NETWORK_MARGIN_MS;
      try {
        const stored = input.storage.getItem(input.key);
        if (stored === null) {
          startedHere = true;
          attemptId = crypto.randomUUID();
          input.storage.setItem(input.key, JSON.stringify({ attemptId, expiresAt: Date.now() + RECOVERY_WINDOW_MS }));
        } else {
          if (stored === 'closed') throw signInRequired();
          const attempt = JSON.parse(stored);
          if (!attempt || typeof attempt.attemptId !== 'string' || !/^[\w-]{16,128}$/u.test(attempt.attemptId)
              || !Number.isSafeInteger(attempt.expiresAt)) {
            throw signInRequired();
          }
          remaining = attempt.expiresAt - Date.now() - NETWORK_MARGIN_MS;
          if (remaining <= 0 || remaining > RECOVERY_WINDOW_MS - NETWORK_MARGIN_MS) throw signInRequired();
          attemptId = attempt.attemptId;
        }
      } catch {
        closeAttempt();
        throw signInRequired();
      }
      const deadline = AbortSignal.timeout(remaining);
      try {
        await input.renew(attemptId, deadline);
      } catch (error) {
        if (deadline.aborted) {
          closeAttempt();
          throw signInRequired();
        }
        const reasonCode = sessionReason(error);
        if (reasonCode === 'AUTH_ACCOUNT_CONTEXT_CHANGED') {
          // No rotation took place. Don't discard another tab's uncertain attempt.
          if (startedHere) clearAttempt();
        } else if (reasonCode && (rejectedRefreshReasons.has(reasonCode) || reasonCode === 'ACCOUNT_DELETED')) {
          closeAttempt();
        }
        throw error;
      }
      clearAttempt();
    },
    async confirmLogin<T>(readAccount: () => Promise<T>): Promise<T> {
      const account = await readAccount();
      clearAttempt();
      return account;
    },
  };
}

function missingAccess(error: unknown): boolean {
  const code = sessionReason(error);
  return code === 'AUTH_REQUIRED' || code === 'AUTH_TOKEN_EXPIRED';
}

type BrowserAccountRead<T> =
  | { account: T }
  | { error: unknown; noRefreshCookie?: boolean };

/** Renewal is serialized and followed by an authoritative account read. */
export function createBrowserSessionReader<T>(input: {
  read: () => Promise<BrowserAccountRead<T>>;
  renew: () => Promise<void>;
  exclusive: (readOrRenew: () => Promise<T>, originalError: unknown) => Promise<T>;
}): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (pending) return pending;
    const run = async () => {
      const initial = await input.read();
      if ('account' in initial) return initial.account;
      if (initial.noRefreshCookie || !missingAccess(initial.error)) throw initial.error;

      return input.exclusive(async () => {
        // Another tab may have renewed or cleared the shared cookies while this one waited.
        const current = await input.read();
        if ('account' in current) return current.account;
        if (current.noRefreshCookie || !missingAccess(current.error)) throw current.error;

        try {
          await input.renew();
        } catch (error) {
          const code = sessionReason(error);
          if (
            [
              'AUTH_INVALID_REFRESH_TOKEN',
              'AUTH_REFRESH_TOKEN_REVOKED',
              'AUTH_REFRESH_TOKEN_REPLAY_DETECTED',
            ].includes(code || '')
          )
            throw initial.error;
          throw error;
        }
        const renewed = await input.read();
        if ('account' in renewed) return renewed.account;
        throw renewed.error;
      }, initial.error);
    };
    pending = run().finally(() => {
      pending = null;
    });
    return pending;
  };
}

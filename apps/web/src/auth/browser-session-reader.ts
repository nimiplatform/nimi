import { asNimiError, createNimiError, extractNimiErrorFields } from '@nimiplatform/sdk/types';

const rejectedRefreshReasons = new Set(['AUTH_INVALID_REFRESH_TOKEN', 'AUTH_REFRESH_TOKEN_REVOKED',
  'AUTH_REFRESH_TOKEN_REPLAY_DETECTED', 'AUTH_TOKEN_EXPIRED', 'AUTH_SESSION_REVOKED',
  'AUTH_INVALID_CREDENTIALS', 'AUTH_INVALID_TOKEN_TYPE', 'AUTH_ACCOUNT_RESTRICTED', 'AUTH_ACCOUNT_NOT_FOUND']);

const RECOVERY_WINDOW_MS = 60_000;
const NETWORK_MARGIN_MS = 10_000;

function signInRequired() {
  return createNimiError({ reasonCode: 'AUTH_REQUIRED', source: 'sdk', message: 'Sign in again to continue.' });
}

// Under the origin-wide Web Lock, only a confirmed login or renewal arms the next
// rotation. An empty record means sign in: after expiry even a new tab must not
// submit the old HttpOnly cookie with a different attempt ID.
export function createBrowserSessionRenewal(input: {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  key: string;
  renew: (attemptId: string, signal: AbortSignal) => Promise<void>;
}) {
  function clearAttempt() {
    try { input.storage.removeItem(input.key); } catch { /* Storage may be unavailable. */ }
  }
  function ready() {
    try { input.storage.setItem(input.key, 'ready'); } catch {
      // The successful cookie response is authoritative even if storage is unavailable.
    }
  }
  return {
    async renew(): Promise<void> {
      let attemptId: string;
      let remaining = RECOVERY_WINDOW_MS - NETWORK_MARGIN_MS;
      try {
        const stored = input.storage.getItem(input.key);
        if (stored === 'ready') {
          attemptId = crypto.randomUUID();
          input.storage.setItem(input.key, JSON.stringify({ attemptId, expiresAt: Date.now() + RECOVERY_WINDOW_MS }));
        } else {
          if (stored === null) throw signInRequired();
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
        clearAttempt();
        throw signInRequired();
      }
      const deadline = AbortSignal.timeout(remaining);
      try {
        await input.renew(attemptId, deadline);
      } catch (error) {
        if (deadline.aborted) {
          clearAttempt();
          throw signInRequired();
        }
        const { reasonCode } = asNimiError(error);
        if (rejectedRefreshReasons.has(reasonCode) || reasonCode === 'ACCOUNT_DELETED') {
          clearAttempt();
        }
        throw error;
      }
      ready();
    },
    async confirmLogin<T>(readAccount: () => Promise<T>): Promise<T> {
      const account = await readAccount();
      ready();
      return account;
    },
  };
}

function missingAccess(error: unknown): boolean {
  const code = extractNimiErrorFields(error).reasonCode;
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
          const code = extractNimiErrorFields(error).reasonCode;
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

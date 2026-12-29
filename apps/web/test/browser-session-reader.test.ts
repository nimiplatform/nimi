import assert from 'node:assert/strict';
import test from 'node:test';
import { createNimiError } from '@nimiplatform/sdk/types';
import { accountApiOrigin } from '../src/auth/browser-realm.js';
import { createBrowserSessionReader, createBrowserSessionRenewal } from '../src/auth/browser-session-reader.js';
import { loadWebCurrentAccount } from '../src/auth/web-account-adapter.js';

const error = (reasonCode: string) =>
  createNimiError({ reasonCode, source: 'realm', message: reasonCode });
const direct = <T>(work: () => Promise<T>) => work();

test('loopback development routes HTTPS Realm account requests through the Vite API proxy', () => {
  for (const page of ['http://127.0.0.1:3000', 'http://localhost:3000', 'http://[::1]:3000']) {
    assert.equal(accountApiOrigin(page, 'https://realm.nimi.test', true), page);
  }
  assert.equal(accountApiOrigin('https://localhost:3443', '', true), 'https://localhost:3443');
});

test('account routing preserves local Realm and production origins and rejects insecure targets', () => {
  const page = 'http://localhost:3000';
  const remote = 'https://realm.nimi.test';
  assert.equal(accountApiOrigin(page, 'http://localhost:3002', true), 'http://localhost:3002');
  assert.equal(accountApiOrigin(page, remote, false), remote);
  assert.equal(accountApiOrigin('https://nimi.test', remote, false), remote);
  assert.equal(accountApiOrigin('http://other.test', remote, true), remote);
  assert.throws(() => accountApiOrigin(page, 'http://realm.nimi.test', true), /not admitted/);
});

function renewalStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('renews a browser credential with no local marker once for concurrent reads', async () => {
  const ids: string[] = [];
  const storage = renewalStorage();
  const renewal = createBrowserSessionRenewal({
    storage, key: 'origin', renew: async id => { ids.push(id); },
  });
  const read = createBrowserSessionReader({
    read: async () => ids.length ? { account: 'current' } : { error: error('AUTH_TOKEN_EXPIRED') },
    renew: renewal.renew, exclusive: direct,
  });
  assert.deepEqual(await Promise.all([read(),read()]), ['current','current']);
  assert.equal(ids.length, 1);
});

test('a stale owner cannot block renewal by the new account or erase a pending rotation', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const storage = renewalStorage();
  const session = (renew: (id: string) => Promise<void>) => createBrowserSessionRenewal({storage, key: 'session', renew});
  const stale = session(async () => { throw error('AUTH_ACCOUNT_CONTEXT_CHANGED'); });
  await assert.rejects(stale.renew(), {reasonCode: 'AUTH_ACCOUNT_CONTEXT_CHANGED'});
  assert.equal(storage.getItem('session'), null);
  t.mock.timers.tick(51_000);
  await session(async () => {}).renew();
  await assert.rejects(session(async () => { throw new TypeError('reply lost'); }).renew());
  const pending = storage.getItem('session');
  assert.ok(pending);
  await assert.rejects(stale.renew(), {reasonCode: 'AUTH_ACCOUNT_CONTEXT_CHANGED'});
  assert.equal(storage.getItem('session'), pending);
});

for (const lost of ['request', 'response'] as const) {
  test(`a lost refresh ${lost} reuses the attempt after reload until the cookie is recovered`, async () => {
    const storage = renewalStorage();
    const ids: string[] = [];
    let rotatedFor: string | undefined;
    const input = { storage, key: 'origin', renew: async (id: string) => {
      ids.push(id);
      if (ids.length === 1 && lost === 'request') throw new TypeError('offline');
      if (rotatedFor) assert.equal(id, rotatedFor);
      rotatedFor = id;
      if (ids.length === 1) throw new TypeError('response lost');
    } };
    await createBrowserSessionRenewal(input).confirmLogin(async () => 'signed in');
    await assert.rejects(createBrowserSessionRenewal(input).renew(), TypeError);
    await createBrowserSessionRenewal(input).renew();
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
    assert.ok(!storage.getItem('origin')?.includes(ids[0]!));
    rotatedFor = undefined;
    await createBrowserSessionRenewal(input).renew();
    assert.notEqual(ids[2], ids[0]);
  });
}

test('expiry closes the attempt and reload cannot submit an uncertain cookie until fresh login', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  const storage = renewalStorage();
  const ids: string[] = [];
  const input = { storage, key: 'origin', renew: async (id: string) => {
    ids.push(id);
    throw new TypeError('offline');
  } };
  const renewal = createBrowserSessionRenewal(input);
  await renewal.confirmLogin(async () => 'signed in');
  await assert.rejects(renewal.renew(), TypeError);
  t.mock.timers.tick(49_999);
  await assert.rejects(renewal.renew(), TypeError);
  assert.equal(ids[0], ids[1]);
  t.mock.timers.tick(1);
  const signedOut = () => loadWebCurrentAccount(createBrowserSessionReader({
    read: async () => ({ error: error('AUTH_REQUIRED') }),
    renew: createBrowserSessionRenewal(input).renew, exclusive: direct,
  }));
  assert.equal(await signedOut(), null);
  assert.equal(storage.getItem('origin'), 'closed');
  assert.equal(await signedOut(), null);
  assert.equal(ids.length, 2);
  await renewal.confirmLogin(async () => 'new credentials');
  await assert.rejects(renewal.renew(), TypeError);
  assert.notEqual(ids[2], ids[0]);
});

test('definitive rejection closes the attempt, preserves its reason and stops further rotation', async () => {
  const storage = renewalStorage();
  const failure = error('AUTH_ACCOUNT_RESTRICTED');
  let calls = 0;
  const input = { storage, key: 'origin', renew: async () => { calls++; throw failure; } };
  const renewal = createBrowserSessionRenewal(input);
  await renewal.confirmLogin(async () => 'signed in');
  await assert.rejects(renewal.renew(), value => value === failure);
  assert.equal(storage.getItem('origin'), 'closed');
  await assert.rejects(createBrowserSessionRenewal(input).renew(), { reasonCode: 'AUTH_REQUIRED' });
  assert.equal(calls, 1);
});

test('a transient HTTP response cannot trigger renewal or close a recoverable renewal attempt', async () => {
  for (const status of [429, 503]) {
    const failure = (reasonCode: string) => createNimiError({
      reasonCode, source: 'realm', message: 'Unavailable', details: { status },
    });
    const unavailable = failure('AUTH_TOKEN_EXPIRED');
    const failedRead = createBrowserSessionReader({
      read: async () => ({ error: unavailable }),
      renew: async () => assert.fail('No rotation on outage'),
      exclusive: async () => assert.fail('No second read on outage'),
    });
    await assert.rejects(loadWebCurrentAccount(failedRead), reason => reason === unavailable);

    for (const code of ['AUTH_SESSION_REVOKED', 'AUTH_INVALID_REFRESH_TOKEN']) {
      const storage = renewalStorage();
      const outage = failure(code);
      const attempts: string[] = [];
      const renewal = createBrowserSessionRenewal({
        storage, key: 'origin', renew: async id => {
          attempts.push(id);
          if (attempts.length === 1) throw outage;
        },
      });
      const read = createBrowserSessionReader({
        read: async () => attempts.length === 2 ? { account: 'alice' } : { error: error('AUTH_REQUIRED') },
        renew: renewal.renew, exclusive: direct,
      });
      await assert.rejects(read(), reason => reason === outage);
      assert.equal(await read(), 'alice');
      assert.equal(attempts[0], attempts[1]);
    }
  }
});

test('an in-flight retry uses only the remaining recovery time and releases single-flight on expiry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const storage = renewalStorage();
  let calls = 0;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  const renewal = createBrowserSessionRenewal({
    storage, key: 'origin', renew: async (_id, signal) => {
      if (++calls === 1) throw new TypeError('reply lost');
      entered();
      await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    },
  });
  const read = createBrowserSessionReader({
    read: async () => ({ error: error('AUTH_REQUIRED') }), renew: renewal.renew, exclusive: direct,
  });
  await renewal.confirmLogin(async () => undefined);
  await assert.rejects(read(), TypeError);
  t.mock.timers.tick(49_990);
  const pending = read();
  await waiting;
  assert.deepEqual(timeout.mock.calls[1]?.arguments, [10]);
  deadline.abort();
  await assert.rejects(pending, { reasonCode: 'AUTH_REQUIRED' });
  await assert.rejects(read(), { reasonCode: 'AUTH_REQUIRED' });
  assert.equal(calls, 2);
  assert.equal(storage.getItem('origin'), 'closed');
});

test('confirmed login remains available without storage and renewal fails before sending the cookie', async () => {
  const denied = () => { throw new DOMException('Storage denied', 'SecurityError'); };
  const renewal = createBrowserSessionRenewal({
    storage: { getItem: denied, setItem: denied, removeItem: denied },
    key: 'origin', renew: async () => assert.fail('No recoverable attempt was stored'),
  });
  await assert.rejects(renewal.renew(), { reasonCode: 'AUTH_REQUIRED' });
  assert.equal(await renewal.confirmLogin(async () => 'new account'), 'new account');
});

test('missing access cookie renews once and then confirms the actual account', async () => {
  let ready = false;
  let renewals = 0;
  const read = createBrowserSessionReader<{ id: string }>({
    read: async () => ready ? { account: { id: 'account-a' } } : { error: error('AUTH_REQUIRED') },
    renew: async () => {
      renewals += 1;
      ready = true;
    },
    exclusive: direct,
  });
  assert.deepEqual(await read(), { id: 'account-a' });
  assert.equal(renewals, 1);
});

test('concurrent reads in one page share renewal without storing an authenticated projection', async () => {
  let ready = false;
  let renewals = 0;
  let reads = 0;
  const read = createBrowserSessionReader<string>({
    read: async () => {
      reads += 1;
      return ready ? { account: 'account-a' } : { error: error('AUTH_TOKEN_EXPIRED') };
    },
    renew: async () => {
      renewals += 1;
      ready = true;
    },
    exclusive: direct,
  });
  assert.deepEqual(await Promise.all([read(), read(), read()]), [
    'account-a',
    'account-a',
    'account-a',
  ]);
  assert.equal(renewals, 1);
  assert.equal(reads, 3);
  await read();
  assert.equal(reads, 4);
});

test('a tab rechecks after acquiring the lock and uses renewal completed by another tab', async () => {
  let renewedElsewhere = false;
  const read = createBrowserSessionReader<string>({
    read: async () => renewedElsewhere ? { account: 'current-account' } : { error: error('AUTH_REQUIRED') },
    renew: async () => assert.fail('Do not rotate the already-renewed cookie again'),
    exclusive: async (work) => {
      renewedElsewhere = true;
      return work();
    },
  });
  assert.equal(await read(), 'current-account');
});

test('revocation, deletion and outages never trigger renewal or become false authentication', async () => {
  for (const code of ['AUTH_SESSION_REVOKED', 'ACCOUNT_DELETED', 'REALM_UNAVAILABLE']) {
    const failure = error(code);
    const read = createBrowserSessionReader({
      read: async () => ({ error: failure }),
      renew: async () => assert.fail('Renewal not allowed'),
      exclusive: direct,
    });
    await assert.rejects(read(), (value) => value === failure);
  }
});

test('missing refresh credentials stay anonymous; a renewal outage remains an error', async () => {
  for (const code of ['AUTH_INVALID_REFRESH_TOKEN', 'REALM_UNAVAILABLE']) {
    const initial = error('AUTH_REQUIRED');
    const failure = error(code);
    const read = createBrowserSessionReader({
      read: async () => ({ error: initial }),
      renew: async () => {
        throw failure;
      },
      exclusive: direct,
    });
    await assert.rejects(
      read(),
      (value) => value === (code === 'AUTH_INVALID_REFRESH_TOKEN' ? initial : failure),
    );
  }
});

test('Realm confirms an anonymous browser with one read and no refresh', async () => {
  const failure = error('AUTH_REQUIRED');
  let reads = 0;
  const read = createBrowserSessionReader({
    read: async () => {
      reads += 1;
      return { error: failure, noRefreshCookie: true };
    },
    renew: async () => assert.fail('An anonymous browser cannot refresh'),
    exclusive: async () => assert.fail('An anonymous browser does not need the lock'),
  });
  await assert.rejects(read(), (value) => value === failure);
  assert.equal(reads, 1);
});

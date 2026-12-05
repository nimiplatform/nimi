import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeNimiRealmBaseUrl,
  resolveNimiRealmBaseUrl,
} from './endpoint';

test('Realm endpoint helpers normalize HTTPS and loopback base URLs', () => {
  assert.equal(resolveNimiRealmBaseUrl({ realmBaseUrl: 'https://realm.example/api/' }), 'https://realm.example/api');
  assert.equal(resolveNimiRealmBaseUrl({ realmBaseUrl: 'http://127.0.0.1' }), 'http://127.0.0.1:3002');
  assert.equal(resolveNimiRealmBaseUrl({ realmBaseUrl: 'http://[::1]' }), 'http://[::1]:3002');
  assert.equal(normalizeNimiRealmBaseUrl('http://[::1]:4100/'), 'http://[::1]:4100');
  assert.throws(() => normalizeNimiRealmBaseUrl('http://realm.example'), /https unless the host is loopback/);
  for (const badIpv6 of [
    'http://[::]:3002',
    'http://[fe80::1]:3002',
    'http://[fc00::1]:3002',
    'http://[2001:db8::1]:3002',
    'http://[::ffff:127.0.0.1]:3002',
  ]) {
    assert.throws(() => normalizeNimiRealmBaseUrl(badIpv6), /https unless the host is loopback/);
  }
});

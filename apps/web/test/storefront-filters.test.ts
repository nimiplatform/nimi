import test from 'node:test';
import assert from 'node:assert/strict';
import { readStorefrontFilters } from '../src/shared/catalog-query.js';
import { publicStorefrontDirectory } from '../src/shared/storefront.js';

test('invalid URL filters leave independently valid filters intact', () => {
  assert.deepEqual(readStorefrontFilters(new URLSearchParams('os=windows&sort=invalid&limit=12')), { os: 'windows', limit: 12 });
});

test('overlapping directory reads share a request without sharing cancellation', async (t) => {
  const page = { schema_version: 2, revision: 'a'.repeat(64), products: [], next: null };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(page));
  const first = new AbortController();
  const second = new AbortController();
  const leaving = publicStorefrontDirectory.list({}, first.signal);
  const arriving = publicStorefrontDirectory.list({}, second.signal);
  first.abort();
  await assert.rejects(leaving, { name: 'AbortError' });
  assert.deepEqual(await arriving, page);
  assert.equal(fetch.mock.callCount(), 1);
  await publicStorefrontDirectory.list({}, second.signal);
  assert.equal(fetch.mock.callCount(), 2);
});

test('public directory forwards exact versions and distinguishes invalid cursors from a missing detail', async (t) => {
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    paths.push(path);
    assert.equal(options.credentials, 'omit');
    return path.includes('after=')
      ? Response.json({ error: 'invalid_cursor' }, { status: 400 })
      : Response.json({ error: 'blocked' }, { status: 410 });
  });
  const signal = new AbortController().signal;
  await assert.rejects(publicStorefrontDirectory.list({ after: 'obsolete', genre: 'writing' }, signal), /storefront-invalid-cursor/);
  await assert.rejects(publicStorefrontDirectory.detail('example', signal, '1.2.3+win'), /storefront-not-found/);
  assert.deepEqual(paths, [
    '/.well-known/nimi-apps?after=obsolete&genre=writing',
    '/.well-known/nimi-apps/example?version=1.2.3%2Bwin',
  ]);
});

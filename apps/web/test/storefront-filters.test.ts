import test from 'node:test';
import assert from 'node:assert/strict';
import { storefrontFiltersSchema } from '@nimiplatform/storefront-ui/core';
import { appCatalogQuery, readStorefrontFilters } from '../src/shared/catalog-query.js';
import { accountReturnTo } from '../src/auth/account-center-model.js';
import { publicStorefrontDirectory } from '../src/shared/storefront.js';

test('invalid URL filters leave independently valid filters intact', () => {
  assert.deepEqual(readStorefrontFilters(new URLSearchParams('os=windows&sort=invalid&limit=12')), { os: 'windows', limit: 12 });
});

test('login return filters follow the catalog schema for every supported field', () => {
  const values = {
    q: ['字幕 & C++', '', '文'.repeat(160), 'x'.repeat(161)],
    genre: ['design', 'sound-2', '-bad', 'a'.repeat(64)],
    tag: ['a'.repeat(63), 'local-first', 'a/', 'A'],
    carrier: ['hosted-web', 'desktop', 'bundled', 'other'],
    os: ['macos', 'windows', 'unsupported'],
    origin: ['nimi-official', 'community', 'open-source-adapted', 'elsewhere'],
    sort: ['featured', 'updated', 'name', 'unexpected'],
    after: ['cursor_2-Z', 'x'.repeat(2048), 'x'.repeat(2049), '/', ''],
    limit: ['1', '50', '0', '51', '1.5', 'NaN'],
  };
  assert.deepEqual(Object.keys(values), Object.keys(storefrontFiltersSchema.shape));
  for (const [key, candidates] of Object.entries(values)) {
    for (const value of candidates) {
      const expected = storefrontFiltersSchema.safeParse({ [key]: key === 'limit' ? Number(value) : value });
      const parsed = readStorefrontFilters(new URLSearchParams({ [key]: value }));
      assert.deepEqual(parsed, expected.success ? expected.data : {}, key);
    }
  }
  const query = 'shelf=today&q=notes&after=abc&redirect=bad&limit=999';
  const login = new URLSearchParams({ returnTo: '/account/apps?' + query });
  assert.equal(accountReturnTo(login.toString()), '/account/apps?shelf=today&q=notes&after=abc');
  assert.equal(appCatalogQuery('shelf=bad/path&genre=design').toString(), 'genre=design');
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

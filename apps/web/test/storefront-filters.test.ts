import test from 'node:test';
import assert from 'node:assert/strict';
import { readStorefrontFilters } from '../src/shared/storefront.js';

test('invalid URL filters leave independently valid filters intact', () => {
  assert.deepEqual(readStorefrontFilters(new URLSearchParams('os=windows&sort=invalid&limit=12')), { os: 'windows', limit: 12 });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { handleInstallGatewayRequest, productManifestResponse } from '../src/index.mjs';

function installCache(t, cache) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'caches', previous);
    else delete globalThis.caches;
  });
}

test('retired product feeds ignore cached v1 releases before lookup', async (t) => {
  let reads = 0;
  installCache(t, {
    async match() {
      reads++;
      return new Response('cached v1 release', { headers: { expires: new Date(Date.now() + 60_000).toUTCString() } });
    },
  });
  for (const path of ['beta/macos-arm64', 'stable/windows-amd64']) {
    const response = await handleInstallGatewayRequest(
      new Request(`https://install.nimi.ai/nimi/${path}/latest.json`), {}, {},
      { fetchImpl: () => assert.fail('retired clients must not trigger discovery') },
    );
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { error: 'UPDATE_RELEASE_NOT_FOUND' });
  }
  assert.equal(reads, 0);
});

for (const cacheHit of [false, true]) {
  test(`non-GET methods cannot use a ${cacheHit ? 'populated' : 'cold'} cache`, async (t) => {
    let cacheReads = 0;
    installCache(t, {
      async match() {
        cacheReads += 1;
        return cacheHit ? new Response('cached GET response') : undefined;
      },
      put() { assert.fail('a rejected method must not write the cache'); },
    });
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      const response = await handleInstallGatewayRequest(
        new Request('https://install.nimi.ai/runtime/latest.json', { method }),
        {},
        { waitUntil() { assert.fail('a rejected method must not schedule work'); } },
        { fetchImpl() { assert.fail('a rejected method must not query releases'); } },
      );
      assert.equal(response.status, 405, method);
      assert.deepEqual(await response.json(), { error: 'METHOD_NOT_ALLOWED' }, method);
    }
    assert.equal(cacheReads, 0);
  });
}

test('GET returns a cached response without fetching releases', async (t) => {
  const url = 'https://install.nimi.ai/runtime/latest.json';
  installCache(t, {
    async match(key) {
      assert.equal(key, url);
      return new Response('cached GET response');
    },
    put() { assert.fail('a hit must not rewrite the cache'); },
  });
  const response = await handleInstallGatewayRequest(new Request(url + '?campaign=x&unrecognised=y'), {}, {}, {
    fetchImpl() { assert.fail('a hit must not query releases'); },
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'cached GET response');
});

test('a successful GET miss stores a clone and leaves the response readable', async (t) => {
  const url = 'https://install.nimi.ai/healthz';
  const writes = [];
  installCache(t, {
    async match(key) { assert.equal(key, url); },
    async put(key, response) { writes.push([key, await response.json()]); },
  });
  const pending = [];
  const response = await handleInstallGatewayRequest(new Request(url), {}, {
    waitUntil(work) { pending.push(work); },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  await Promise.all(pending);
  assert.deepEqual(writes, [[url, { ok: true }]]);
});

test('missing or nonfinite manifest expiry returns an uncacheable upstream failure', () => {
  for (const expiresAt of [undefined, NaN, Infinity]) {
    const response = productManifestResponse({ envelope: {}, expiresAt }, 300);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});

test('an expired cached response releases its body before refetch', async t => {
  let cancelled = false;
  installCache(t, { match: async () => new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), { headers: { expires: new Date(0).toUTCString() } }) });
  const res = await handleInstallGatewayRequest(new Request('https://install.nimi.ai/nimi/v2/beta/macos-arm64/latest.json'), {}, {}, {
    fetchImpl: async () => { assert.equal(cancelled, true); return new Response('[]'); },
  });
  assert.equal(res.status, 404);
});

test('signed manifests remain fresh for at most their remaining lifetime on both cache paths', async (t) => {
  const now = Date.UTC(2026, 11, 9);
  t.mock.method(Date, 'now', () => now);
  const expiresAt = now + 30_500;
  const envelope = { payload: 'signed payload', signature: 'publisher signature' };
  const response = productManifestResponse({ envelope, expiresAt }, 300);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=30');
  installCache(t, { async match() { return response.clone(); } });
  const route = 'https://install.nimi.ai/nimi/v2/beta/macos-arm64/latest.json';
  Date.now.mock.mockImplementation(() => now + 20_000);
  const hit = await handleInstallGatewayRequest(new Request(route), {}, {});
  assert.equal(hit.headers.get('cache-control'), 'public, max-age=10');
  assert.deepEqual(await hit.json(), envelope);
  Date.now.mock.mockImplementation(() => expiresAt);
  const stale = await handleInstallGatewayRequest(new Request(route), {}, {}, {
    fetchImpl: async () => new Response('[]'),
  });
  assert.equal(stale.status, 404);
  assert.equal(productManifestResponse({ envelope, expiresAt }, 300).status, 502);
});

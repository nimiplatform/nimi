import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveProductManifest } from '../src/product-release-feed.mjs';
import { fetchRepositoryReleases } from '../src/release-feed.mjs';
import { handleInstallGatewayRequest } from '../src/index.mjs';
import { compareProductVersions, verifyProductEnvelope, productAssetUrl, matchesProductAssetUrl } from '../../../config/product-update-contract.mjs';
import { signedProductFixture } from './product-release-fixture.mjs';

test('signed final-asset binding projects only immutable product target and channel', async () => {
  const fixture = signedProductFixture();
  const result = await resolveProductManifest([fixture.release], 'beta', 'macos-arm64', async () => new Response(fixture.manifestBytes), fixture.key);
  assert.deepEqual(await verifyProductEnvelope(result.envelope, fixture.key), fixture.candidate);
  await assert.rejects(resolveProductManifest([{ ...fixture.release, immutable: false }], 'beta', 'macos-arm64', fetch, fixture.key), /UPDATE_RELEASE_NOT_FOUND/);
  await assert.rejects(resolveProductManifest([fixture.release], 'stable', 'macos-arm64', fetch, fixture.key), /UPDATE_RELEASE_NOT_FOUND/);
  assert.equal(compareProductVersions('0.3.0', '0.3.0-rc.2'), 1);
  assert.equal(compareProductVersions('0.3.0-rc.1', '0.3.0-beta.9'), 1);
});

test('product discovery finds its signed channel release behind unrelated component releases', async () => {
  const fixture = signedProductFixture();
  const firstPage = 'https://api.github.com/repos/nimiplatform/nimi/releases?per_page=100';
  const secondPage = `${firstPage}&page=2`;
  const requests = [];
  const releases = await fetchRepositoryReleases({}, async (url) => {
    requests.push(String(url));
    return String(url) === firstPage
      ? new Response(JSON.stringify(Array.from({ length: 50 }, (_, index) => ({ tag_name: `sdk/v0.1.${index}` }))), {
        headers: { link: `<${secondPage}>; rel="next", <${secondPage}>; rel="last"` },
      })
      : new Response(JSON.stringify([fixture.release]));
  });
  const result = await resolveProductManifest(releases, 'beta', 'macos-arm64', async () => new Response(fixture.manifestBytes), fixture.key);
  assert.deepEqual(await verifyProductEnvelope(result.envelope, fixture.key), fixture.candidate);
  assert.deepEqual(requests, [firstPage, secondPage]);
});
test('GitHub slash-tag URLs identify the exact resource from the unchanged signed encoded URL', async () => {
  const f=signedProductFixture();
  const release={...f.release,assets:f.release.assets.map(a=>({...a,browser_download_url:a.browser_download_url.replace(encodeURIComponent(f.candidate.releaseId),f.candidate.releaseId)}))};
  const result=await resolveProductManifest([release],'beta','macos-arm64',async()=>new Response(f.manifestBytes),f.key);
  assert.deepEqual(await verifyProductEnvelope(result.envelope,f.key),f.candidate);
});
test('URI matching never widens the repository, tag, asset, scheme or credential/query scope',()=>{
  const id='nimi/v0.2.0',name='nimi-update-windows-amd64.json',url=productAssetUrl(id,name);
  assert.equal(matchesProductAssetUrl(url,id,name),true);
  assert.equal(matchesProductAssetUrl(url.replace('nimi%2Fv0.2.0','nimi/v0.2.0'),id,name),true);
  for(const wrong of [url.replace('https:','http:'),url.replace('github.com','example.invalid'),url.replace('/nimiplatform/nimi/','/other/nimi/'),url.replace('v0.2.0','v0.3.0'),url.replace(name,'other.json'),url+'?key=x',url+'#fragment',url.replace('https://','https://user@'),url.replace('%2F','%252F')]) {
    assert.equal(matchesProductAssetUrl(wrong,id,name),false,wrong);
  }
});
test('tampered payload, wrong signing key, final asset digest and identity fail closed', async () => {
  const f = signedProductFixture(), other = signedProductFixture();
  await assert.rejects(verifyProductEnvelope({ ...f.envelope, payload: Buffer.from('{}').toString('base64') }, f.key), /UPDATE_SIGNATURE_INVALID/);
  await assert.rejects(verifyProductEnvelope(f.envelope, other.key), /UPDATE_SIGNATURE_INVALID/);
  await assert.rejects(resolveProductManifest([{ ...f.release, assets: f.release.assets.map((asset) => asset.name.endsWith('.pkg') ? { ...asset, digest: `sha256:${'b'.repeat(64)}` } : asset) }], 'beta', 'macos-arm64', async () => new Response(f.manifestBytes), f.key), /UPDATE_ASSET_INVALID/);
  const expired = signedProductFixture({ expiresAt: new Date(Date.now() - 30_000).toISOString() });
  await assert.rejects(verifyProductEnvelope(expired.envelope, expired.key), /UPDATE_METADATA_EXPIRED/);
  const arbitrary = signedProductFixture({ asset: { ...f.candidate.asset, url: 'http://127.0.0.1:1/x' } });
  await assert.rejects(verifyProductEnvelope(arbitrary.envelope, arbitrary.key), /UPDATE_ASSET_INVALID/);
});
test('gateway separates empty product source, unconfigured trust and upstream failure; retired endpoint stays retired', async () => {
  const request = (url, fetchImpl) => handleInstallGatewayRequest(new Request(`https://install.nimi.ai${url}`), {}, { waitUntil() {} }, { fetchImpl });
  const route = '/nimi/v2/beta/macos-arm64/latest.json';
  const empty = await request(route, async () => new Response('[]'));
  assert.equal(empty.status, 404); assert.deepEqual(await empty.json(), { error: 'UPDATE_RELEASE_NOT_FOUND' });
  const fixture = signedProductFixture();
  await assert.rejects(resolveProductManifest([fixture.release], 'beta', 'macos-arm64', async () => { throw new Error('must not fetch without trust'); }, null), /UPDATE_TRUST_NOT_CONFIGURED/);
  const wrongKey = await request(route, async (url) => String(url).endsWith('latest.json') ? new Response(fixture.manifestBytes) : new Response(JSON.stringify([fixture.release])));
  assert.equal(wrongKey.status, 502); assert.deepEqual(await wrongKey.json(), { error: 'UPDATE_SIGNATURE_INVALID' });
  const upstream = await request(route, async () => new Response('', { status: 503 }));
  assert.equal(upstream.status, 502);
  assert.equal((await request('/desktop/latest.json', async () => { throw new Error('must not fetch'); })).status, 404);
  assert.equal((await request('/nimi/v2/other/macos-arm64/latest.json', async () => { throw new Error('must not fetch'); })).status, 404);
});

test('latest target candidate wins in any source order without reading expired or invalid older history', async () => {
  const latest = signedProductFixture({ version: '0.4.0' });
  const expired = signedProductFixture({ version: '0.3.0', expiresAt: new Date(Date.now() - 30_000).toISOString() }, undefined, latest.privateKey);
  const older = signedProductFixture({ version: '0.2.0', components: {} }, undefined, latest.privateKey);
  for (const history of [[latest, expired, older], [older, expired, latest], [expired, latest, older]]) {
    const requested = [];
    const envelope = await resolveProductManifest(history.map((f) => f.release), 'beta', 'macos-arm64', async (url) => {
      requested.push(url);
      const item = history.find((f) => f.release.assets[0].browser_download_url === url);
      return new Response(item.manifestBytes);
    }, latest.key);
    assert.equal((await verifyProductEnvelope(envelope.envelope, latest.key)).version, '0.4.0');
    assert.deepEqual(requested, [latest.release.assets[0].browser_download_url]);
  }
});

test('authenticated other channels and other targets do not select or invalidate this feed', async () => {
  const latest = signedProductFixture({ version: '0.4.0' });
  const stable = signedProductFixture({ version: '0.5.0', channel: 'stable', expiresAt: new Date(Date.now() - 30_000).toISOString() }, undefined, latest.privateKey);
  stable.release.prerelease = false;
  const windows = signedProductFixture({ version: '0.6.0', target: 'windows-amd64', expiresAt: new Date(Date.now() - 30_000).toISOString() }, undefined, latest.privateKey);
  const history = [windows, stable, latest];
  const requested = [];
  const envelope = await resolveProductManifest(history.map((f) => f.release), 'beta', 'macos-arm64', async (url) => {
    requested.push(url);
    return new Response(history.find((f) => f.release.assets[0].browser_download_url === url).manifestBytes);
  }, latest.key);
  assert.equal((await verifyProductEnvelope(envelope.envelope, latest.key)).version, '0.4.0');
  assert.deepEqual(requested, [stable.release.assets[0].browser_download_url, latest.release.assets[0].browser_download_url]);
});

test('selected latest failure stays failure and never falls back to an older valid version', async () => {
  for (const fault of ['expired', 'signature', 'asset', 'target', 'metadata-digest', 'source']) {
    const latest = signedProductFixture({ version: '0.4.0', ...(fault === 'expired' ? { expiresAt: new Date(Date.now() - 30_000).toISOString() } : {}) });
    const older = signedProductFixture({ version: '0.3.0' }, undefined, latest.privateKey);
    if (fault === 'asset') latest.release.assets[1].digest = `sha256:${'b'.repeat(64)}`;
    if (fault === 'metadata-digest') latest.release.assets[0].digest = `sha256:${'b'.repeat(64)}`;
    let bytes = latest.manifestBytes;
    if (fault === 'signature') {
      const other = signedProductFixture({ version: '0.4.0' });
      bytes = other.manifestBytes;
      latest.release.assets[0].digest = other.release.assets[0].digest;
    }
    if (fault === 'target') {
      const wrong = signedProductFixture({ version: '0.4.0', target: 'windows-amd64' }, undefined, latest.privateKey);
      bytes = wrong.manifestBytes;
      latest.release.assets[0].digest = wrong.release.assets[0].digest;
    }
    const requested = [];
    await assert.rejects(resolveProductManifest([older.release, latest.release], 'beta', 'macos-arm64', async (url) => {
      requested.push(url);
      assert.equal(url, latest.release.assets[0].browser_download_url, 'must not fetch the older candidate');
      return fault === 'source' ? new Response('', { status: 503 }) : new Response(bytes);
    }, latest.key), new RegExp({ expired: 'UPDATE_METADATA_EXPIRED', signature: 'UPDATE_SIGNATURE_INVALID', asset: 'UPDATE_ASSET_INVALID', target: 'UPDATE_TARGET_MISMATCH', 'metadata-digest': 'UPDATE_SIGNATURE_INVALID', source: 'UPDATE_UPSTREAM_UNAVAILABLE' }[fault]));
    assert.deepEqual(requested, [latest.release.assets[0].browser_download_url]);
  }
});

test('only authenticated predecessors are excluded from v2 discovery', async () => {
  const components = signedProductFixture().candidate.components;
  const prior = signedProductFixture({
    schema: 'nimi-product-release/v1', version: '0.3.0', components: { ...components, avatar: components.desktop },
    expiresAt: new Date(Date.now() - 30_000).toISOString(),
  });
  const current = signedProductFixture({ version: '0.4.0-beta.1' }, undefined, prior.privateKey);
  const discover = (history, key = prior.key) => resolveProductManifest(history.map(f => f.release), 'beta', 'macos-arm64',
    async (url) => new Response(history.find(f => f.release.assets[0].browser_download_url === url).manifestBytes), key);
  await assert.rejects(discover([prior]), /UPDATE_RELEASE_NOT_FOUND/u);
  await assert.rejects(discover([prior], signedProductFixture().key), /UPDATE_SIGNATURE_INVALID/u);
  await assert.rejects(verifyProductEnvelope(prior.envelope, prior.key), /UPDATE_METADATA_INVALID/u);
  assert.deepEqual((await discover([prior, current])).envelope, current.envelope);
  const otherChannel = signedProductFixture({ version: '0.4.1', channel: 'stable' }, undefined, prior.privateKey);
  await assert.rejects(discover([otherChannel, prior]), /UPDATE_RELEASE_NOT_FOUND/u);
});

test('signed candidates require exactly the current product schema and component set', async () => {
  const { desktop, runtime } = signedProductFixture().candidate.components;
  for (const patch of [
    { schema: 'nimi-product-release/v3' },
    { components: { desktop, runtime, avatar: desktop } },
    { components: { desktop } },
    { components: { runtime } },
    { components: { desktop, runtime: { ...runtime, sha256: 'invalid' } } },
  ]) {
    const f = signedProductFixture(patch);
    await assert.rejects(
      resolveProductManifest([f.release], 'beta', 'macos-arm64', async () => new Response(f.manifestBytes), f.key),
      /UPDATE_(METADATA|COHORT)_INVALID/u,
    );
  }
});

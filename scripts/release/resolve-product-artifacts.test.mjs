import assert from 'node:assert/strict';
import test from 'node:test';
import { PRODUCT_UPDATE_POLICY } from '../../config/product-update-policy.mjs';
import { resolveProductArtifacts } from './resolve-product-artifacts.mjs';

const source = 'a'.repeat(40);
const version = '0.4.0';
const compatibility = { minimumProductVersion: version, dataPolicy: 'owner-approved-forward' };
const prepare = {
  source_sha: source, windows_artifact_id: '101', macos_artifact_id: '102', publish: false,
  release_admission: JSON.stringify({
    releaseId: `nimi/v${version}`, sourceRevision: source, channel: 'beta',
    publishedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
    compatibility: {
      'windows-amd64': { ...compatibility, minimumOsVersion: '10.0.19041' },
      'macos-arm64': { ...compatibility, minimumOsVersion: '26.0' },
    },
  }),
};
const publish = { source_sha: source, ready_artifact_id: '103', publish: true };

function records() {
  const operator = 'b'.repeat(40);
  const metadata = {};
  for (const [id, runId, name, file] of [
    [101, 21, 'nimi-windows-amd64-21-2-production', 'build-windows-production.yml'],
    [102, 22, 'nimi-macos-arm64-22-2-production', 'build-macos-production.yml'],
    [103, 23, 'nimi-product-ready-23-2', 'release-product.yml'],
  ]) {
    metadata[`artifacts/${id}`] = {
      id, name: `${name}-${source}`, expired: false, digest: `sha256:${'c'.repeat(64)}`,
      workflow_run: { id: runId, head_sha: operator },
    };
    metadata[`runs/${runId}/attempts/2`] = {
      head_repository: { full_name: PRODUCT_UPDATE_POLICY.repository }, head_branch: 'main', head_sha: operator,
      path: `.github/workflows/${file}`, event: 'workflow_dispatch', conclusion: 'success',
    };
  }
  return metadata;
}

test('one admission binds two production artifacts from independent successful attempts', () => {
  const data = records();
  const resolve = args => resolveProductArtifacts(args, version, key => data[key]);
  assert.deepEqual(resolve(prepare), { windows: 21, macos: 22 });
  assert.throws(() => resolve({ ...prepare, macos_artifact_id: '' }), /both installer artifacts/);
  assert.throws(() => resolve({ ...prepare, windows_artifact_id: '102' }), /Invalid or expired/);
  assert.throws(() => resolve({ ...prepare, source_sha: 'd'.repeat(40) }), /UPDATE_RELEASE_INPUT_MISMATCH/);
  const mac = data['artifacts/102'];
  for (const name of [mac.name.replace('production', 'local-acceptance'), mac.name.replace(source, 'e'.repeat(40))]) {
    data['artifacts/102'] = { ...mac, name };
    assert.throws(() => resolve(prepare), /Invalid or expired/);
  }
});

test('a matching name cannot authorize an expired artifact or another producer', () => {
  const data = records();
  const run = data['runs/21/attempts/2'];
  const resolve = () => resolveProductArtifacts(prepare, version, key => data[key]);
  for (const patch of [
    { head_branch: 'develop' }, { conclusion: 'failure' }, { event: 'pull_request' },
    { path: '.github/workflows/ci.yml' }, { head_sha: source }, { head_repository: { full_name: 'other/repo' } },
  ]) {
    data['runs/21/attempts/2'] = { ...run, ...patch };
    assert.throws(resolve, /Unexpected windows producer/);
  }
  data['artifacts/101'].expired = true;
  assert.throws(resolve, /Invalid or expired/);
});

test('publishing accepts only an already reviewed set and cannot refresh its window', () => {
  const data = records();
  const resolve = args => resolveProductArtifacts(args, version, key => data[key]);
  assert.deepEqual(resolve(publish), { ready: 23 });
  assert.throws(() => resolve({ ...publish, ready_artifact_id: '101' }), /Invalid or expired/);
  assert.throws(() => resolve({ ...publish, release_admission: prepare.release_admission }), /only the reviewed/);
  assert.throws(() => resolve({ ...prepare, ...publish }), /only the reviewed/);
  assert.throws(() => resolve({ ...prepare, ready_artifact_id: '103' }), /both installer artifacts/);
});

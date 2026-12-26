import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { registryLinkerFlag } from './lib/runtime-registry-key.mjs';
import test from 'node:test';
import {
  createRuntimeBuildRecord,
  validateRuntimeBuildRecord,
} from './lib/runtime-build-record.mjs';

test('runtime build record binds the candidate to its source and binary', () => {
  const source = {
    repositoryId: 'nimi',
    headCommit: '1'.repeat(40),
    branch: 'refactory/third-party',
    dirty: true,
    trackedDiffSha256: '2'.repeat(64),
    untrackedFiles: [{ path: 'runtime/new.go', sha256: '3'.repeat(64) }],
    sourceTreeSha256: '4'.repeat(64),
    dirtyDescriptorSha256: '',
  };
  const descriptor = { ...source };
  delete descriptor.dirtyDescriptorSha256;
  const canonical = (value) => Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
      : JSON.stringify(value);
  source.dirtyDescriptorSha256 = createHash('sha256').update(canonical(descriptor)).digest('hex');
  const record = createRuntimeBuildRecord({
    source,
    runtimeBinarySha256: '5'.repeat(64),
    signerCertificateSha256: '6'.repeat(64),
    generatedAt: '2026-07-13T00:00:00.000Z',
  });
  assert.equal(validateRuntimeBuildRecord(record, { source }), record);
  assert.match(record.candidateId, /^runtime-[0-9a-f]{32}$/u);
  const tampered = structuredClone(record);
  tampered.runtime.binarySha256 = '7'.repeat(64);
  assert.throws(() => validateRuntimeBuildRecord(tampered), /candidate id does not recompute/u);
});

test('Runtime builds accept only canonical 32-byte Registry public keys and require one for production', () => {
  const { publicKey } = generateKeyPairSync('ed25519');
  const key = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  const flag = '-X github.com/nimiplatform/nimi/runtime/internal/publicappregistry.registryPublicKey=' + key;
  assert.equal(registryLinkerFlag({}), '');
  assert.equal(registryLinkerFlag({ NIMI_REGISTRY_PUBLIC_KEY: key }), flag);
  assert.equal(registryLinkerFlag({ NIMI_REGISTRY_PUBLIC_KEY: key }, { required: true }), flag);
  assert.throws(() => registryLinkerFlag({}, { required: true }), /NIMI_REGISTRY_PUBLIC_KEY/u);
  for (const value of [key.slice(0, -1), key + '\n', key + ' -X main.Version=1', Buffer.alloc(31).toString('base64'), Buffer.alloc(33).toString('base64')]) {
    assert.throws(() => registryLinkerFlag({ NIMI_REGISTRY_PUBLIC_KEY: value }), /NIMI_REGISTRY_PUBLIC_KEY/u);
  }
});

test('pre-signing checks reject absent trust, except for local development snapshots', () => {
  const script = fileURLToPath(new URL('./lib/runtime-registry-key.mjs', import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, NIMI_REGISTRY_PUBLIC_KEY: '' }, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(invoke('--development').status, 0);
  const release = invoke();
  assert.equal(release.status, 1);
  assert.match(release.stderr, /NIMI_REGISTRY_PUBLIC_KEY/u);
});

#!/usr/bin/env node
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  requireWindowsDevSigningIdentity,
  signWindowsDevFiles,
} from './lib/windows-dev-signing.mjs';
import {
  captureRuntimeBuildSource,
  fileSha256,
  validateRuntimeBuildRecord,
  WINDOWS_RUNTIME_BUILD_SOURCE_PATHS,
} from './lib/runtime-build-record.mjs';

if (process.platform !== 'win32') {
  throw new Error('Windows Runtime service installer can be built only on Windows');
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const source = path.join(scriptDir, 'install-windows-runtime-service.ps1');
const outputDir = path.join(repoRoot, 'dist', 'windows-runtime-service-installer');
const output = path.join(outputDir, 'install-nimi-runtime.ps1');
const resourceOutputDir = path.join(outputDir, 'resources');
const runtimeCandidateSource = path.join(repoRoot, 'dist', 'nimi.exe');
const runtimeBuildRecordSource = path.join(repoRoot, 'dist', 'nimi-build-record.json');
const formalAppReleases = Object.freeze([
  Object.freeze({
    appId: 'nimi.desktop',
    directory: 'desktop',
    source: path.join(repoRoot, 'apps', 'desktop', 'nimi.app.yaml'),
    placeholder: '__BUILD_FORMAL_APP_DESKTOP_MANIFEST_SHA256__',
  }),
  Object.freeze({
    appId: 'nimi.avatar',
    directory: 'avatar',
    source: path.join(repoRoot, 'apps', 'avatar', 'nimi.app.yaml'),
    placeholder: '__BUILD_FORMAL_APP_AVATAR_MANIFEST_SHA256__',
  }),
]);
const identity = requireWindowsDevSigningIdentity({ cwd: repoRoot });

rmSync(outputDir, { recursive: true, force: true });
mkdirSync(outputDir, { recursive: true });
mkdirSync(resourceOutputDir, { recursive: true });
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const runtimeSha256 = sha256(runtimeCandidateSource);
const runtimeBuildRecord = JSON.parse(readFileSync(runtimeBuildRecordSource, 'utf8'));
validateRuntimeBuildRecord(runtimeBuildRecord, {
  source: captureRuntimeBuildSource(repoRoot, { pathspecs: WINDOWS_RUNTIME_BUILD_SOURCE_PATHS }),
  runtimeBinarySha256: runtimeSha256,
  signerCertificateSha256: identity.certificateSha256,
});
const runtimeBuildRecordSha256 = fileSha256(runtimeBuildRecordSource);
const formalAppReleaseManifestSha256 = Object.fromEntries(
  formalAppReleases.map((release) => [release.appId, sha256(release.source)]),
);

const installerCandidateVersionHash = createHash('sha256')
  .update(runtimeSha256)
  .update('\0')
  .update(runtimeBuildRecordSha256);
for (const release of formalAppReleases) {
  installerCandidateVersionHash
    .update('\0')
    .update(release.appId)
    .update('\0')
    .update(formalAppReleaseManifestSha256[release.appId]);
}
const installerCandidateVersionId = installerCandidateVersionHash.digest('hex');

let installerSource = readFileSync(source, 'utf8')
  .replace('__BUILD_RUNTIME_SHA256__', runtimeSha256)
  .replace('__BUILD_RUNTIME_RECORD_SHA256__', runtimeBuildRecordSha256)
  .replace('__BUILD_INSTALLER_CANDIDATE_VERSION_ID__', installerCandidateVersionId);
for (const release of formalAppReleases) {
  installerSource = installerSource.replace(
    release.placeholder,
    formalAppReleaseManifestSha256[release.appId],
  );
}
if (installerSource.includes('__BUILD_')) {
  throw new Error('Windows Runtime installer resource hash substitution is incomplete');
}
writeFileSync(output, installerSource, 'utf8');
copyFileSync(runtimeBuildRecordSource, path.join(resourceOutputDir, 'runtime-build-record.json'));
for (const release of formalAppReleases) {
  const releaseOutputDir = path.join(resourceOutputDir, 'nimi-apps', release.directory);
  mkdirSync(releaseOutputDir, { recursive: true });
  copyFileSync(release.source, path.join(releaseOutputDir, 'nimi.app.yaml'));
}
const signed = signWindowsDevFiles([output], { cwd: repoRoot });
if (signed.certificateSha256 !== identity.certificateSha256) {
  throw new Error('Windows Runtime installer signer changed during build');
}
const installerSha256 = sha256(output);
process.stdout.write(`${JSON.stringify({
  status: 'signed',
  installerPath: output,
  signerCertificateSha256: identity.certificateSha256,
  runtimeSha256,
  runtimeBuildRecordSha256,
  formalAppReleaseManifestSha256,
  installerCandidateVersionId,
  runtimeCandidateId: runtimeBuildRecord.candidateId,
  sourceDirtyDescriptorSha256: runtimeBuildRecord.source.dirtyDescriptorSha256,
  sourceTreeSha256: runtimeBuildRecord.source.sourceTreeSha256,
  installerSha256,
})}\n`);

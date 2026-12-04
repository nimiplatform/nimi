import { chmod, copyFile, lstat, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { hashProductFile } from '../../../../scripts/lib/product-update-manifest.mjs';
import {
  MACOS_ONNXRUNTIME_WHEEL,
  prepareMacOSONNXRuntimeLibrary,
} from './macos-onnxruntime-library.mjs';
import {
  MACOS_MINIMUM_OS_VERSION,
  runReleaseCommand,
  verifyMacOSMachOMinOS,
} from './macos-release-process.mjs';

export const MACOS_SHERPA_DIRECTORY = 'sherpa-onnx';
export const MACOS_SHERPA_PRIMARY_LIBRARY = 'libsherpa-onnx-c-api.dylib';
export const MACOS_SHERPA_PAIRED_ORT_LIBRARY = 'libonnxruntime.dylib';
export const MACOS_SHERPA_LICENSES = Object.freeze([
  'LICENSE',
  'ORT-LICENSE',
  'ORT-ThirdPartyNotices.txt',
]);
export const MACOS_SHERPA_SIGNING_IDENTIFIER = 'ai.nimi.runtime.sherpa-onnx';
export const MACOS_SHERPA_ORT_SIGNING_IDENTIFIER = 'ai.nimi.runtime.sherpa-onnx.onnxruntime';

// Pinned official Sherpa-ONNX v1.13.8 Apple Silicon shared C API archive and
// paired ONNX Runtime 1.31.0 wheel, matching runtime/internal/engine/sherpa_package_identity.go
// and runtime/internal/sherpaworker/capi_darwin_cgo.go.
export const MACOS_SHERPA_ARCHIVE = Object.freeze({
  assetName: 'sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib.tar.bz2',
  archiveURL: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib.tar.bz2',
  archiveBytes: 8292111,
  archiveSHA256: 'f3e0cbd86cc3f38dad30c97921b40e9a8bcc6f2c943777eb76ad77176993e417', // pragma: allowlist secret -- public Sherpa-ONNX v1.13.8 osx-arm64 archive checksum
  libraryMember: 'sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib/lib/libsherpa-onnx-c-api.dylib',
  rawLibraryBytes: 2999920,
  rawLibrarySHA256: 'ae729669633008692c670d4e4c942db7ea5bdc38abc2f479516062d48849e9d1', // pragma: allowlist secret -- public Sherpa-ONNX v1.13.8 osx-arm64 dylib checksum
  licenseAssetRelativePath: 'runtime/internal/engine/assets/sherpa-onnx-v1.13.8-LICENSE.txt',
  licenseBytes: 11358,
  licenseSHA256: 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30', // pragma: allowlist secret -- public Sherpa-ONNX v1.13.8 Apache-2.0 LICENSE checksum
});

export const MACOS_SHERPA_PAIRED_ORT_WHEEL = MACOS_ONNXRUNTIME_WHEEL;

export function macOSSherpaSigningIdentifierForCandidate(appPath, candidate) {
  const sherpaRoot = path.join(appPath, 'Contents', 'Frameworks', MACOS_SHERPA_DIRECTORY);
  if (candidate === path.join(sherpaRoot, MACOS_SHERPA_PRIMARY_LIBRARY)) {
    return MACOS_SHERPA_SIGNING_IDENTIFIER;
  }
  if (candidate === path.join(sherpaRoot, MACOS_SHERPA_PAIRED_ORT_LIBRARY)) {
    return MACOS_SHERPA_ORT_SIGNING_IDENTIFIER;
  }
  return undefined;
}

function isSafeArchiveMemberPath(member) {
  return typeof member === 'string'
    && member.length > 0
    && !member.startsWith('/')
    && !member.includes('\\')
    && !member.split('/').some((part) => part === '' || part === '.' || part === '..');
}

function assertSingleArchArm64(libraryPath, label, runCommand) {
  const architectures = runCommand('/usr/bin/lipo', ['-archs', libraryPath]).stdout.trim();
  if (architectures !== 'arm64') {
    throw new Error(`${label} is not single-arch arm64: ${architectures}`);
  }
}

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
export async function prepareMacOSSherpaLibrary({
  directory,
  repoRoot,
  archive = MACOS_SHERPA_ARCHIVE,
  ortWheel = MACOS_SHERPA_PAIRED_ORT_WHEEL,
  ortPrepared,
  minimumMacOSVersion = MACOS_MINIMUM_OS_VERSION,
  runCommand = runReleaseCommand,
  hashFile = hashProductFile,
}) {
  const url = new URL(archive.archiveURL);
  if (url.origin !== 'https://github.com'
    || !url.pathname.startsWith('/k2-fsa/sherpa-onnx/releases/download/')
    || !isSafeArchiveMemberPath(archive.libraryMember)
    || !/^[a-f0-9]{64}$/u.test(archive.archiveSHA256)
    || !/^[a-f0-9]{64}$/u.test(archive.rawLibrarySHA256)
    || !/^[a-f0-9]{64}$/u.test(archive.licenseSHA256)) {
    throw new Error('Apple Silicon Sherpa-ONNX archive is missing its pinned source identity');
  }
  if (typeof repoRoot !== 'string' || !path.isAbsolute(repoRoot)) {
    throw new Error('Apple Silicon Sherpa-ONNX staging requires an absolute repository root');
  }

  const licenseSource = path.join(repoRoot, ...archive.licenseAssetRelativePath.split('/'));
  const licenseInfo = await lstat(licenseSource);
  if (licenseInfo.isSymbolicLink() || !licenseInfo.isFile()) {
    throw new Error('Apple Silicon Sherpa-ONNX LICENSE asset is not a regular file');
  }
  if (licenseInfo.size !== archive.licenseBytes) {
    throw new Error(`Apple Silicon Sherpa-ONNX LICENSE size mismatch: expected=${archive.licenseBytes} actual=${licenseInfo.size}`);
  }
  if (await hashFile(licenseSource) !== archive.licenseSHA256) {
    throw new Error('Apple Silicon Sherpa-ONNX LICENSE SHA-256 mismatch');
  }

  await mkdir(directory);
  const archivePath = path.join(directory, archive.assetName);
  runCommand('/usr/bin/curl', [
    '--fail', '--location', '--silent', '--show-error', '--proto', '=https', '--proto-redir', '=https',
    '--retry', '3', '--max-time', '180', '--output', archivePath, url.href,
  ]);
  const archiveInfo = await stat(archivePath);
  if (archiveInfo.size !== archive.archiveBytes) {
    throw new Error(`Apple Silicon Sherpa-ONNX archive size mismatch: expected=${archive.archiveBytes} actual=${archiveInfo.size}`);
  }
  if (await hashFile(archivePath) !== archive.archiveSHA256) {
    throw new Error('Apple Silicon Sherpa-ONNX archive SHA-256 mismatch');
  }

  const extracted = path.join(directory, 'upstream');
  await mkdir(extracted);
  runCommand('/usr/bin/tar', ['-xjf', archivePath, '-C', extracted, archive.libraryMember]);

  const upstreamPrimary = path.join(extracted, ...archive.libraryMember.split('/'));
  const primaryInfo = await lstat(upstreamPrimary);
  if (primaryInfo.isSymbolicLink() || !primaryInfo.isFile()) {
    throw new Error(`Apple Silicon Sherpa-ONNX archive member is not a regular file: ${archive.libraryMember}`);
  }
  if (primaryInfo.size !== archive.rawLibraryBytes) {
    throw new Error(`Apple Silicon Sherpa-ONNX raw dylib size mismatch: expected=${archive.rawLibraryBytes} actual=${primaryInfo.size}`);
  }
  if (await hashFile(upstreamPrimary) !== archive.rawLibrarySHA256) {
    throw new Error('Apple Silicon Sherpa-ONNX raw dylib SHA-256 mismatch');
  }
  assertSingleArchArm64(upstreamPrimary, 'Apple Silicon Sherpa-ONNX dylib', runCommand);
  verifyMacOSMachOMinOS(upstreamPrimary, minimumMacOSVersion, { exact: false, runCommand });

  const pairedORT = ortPrepared ?? await prepareMacOSONNXRuntimeLibrary({
    directory: path.join(directory, 'paired-onnxruntime'),
    wheel: ortWheel,
    runCommand,
    hashFile,
  });
  const pairedORTInfo = await lstat(pairedORT.library);
  if (pairedORTInfo.isSymbolicLink() || !pairedORTInfo.isFile()) {
    throw new Error('Apple Silicon Sherpa-ONNX paired ONNX Runtime dylib is not a regular file');
  }
  if (await hashFile(pairedORT.library) !== ortWheel.rawLibrarySHA256) {
    throw new Error('Apple Silicon Sherpa-ONNX paired ONNX Runtime raw dylib SHA-256 mismatch');
  }
  assertSingleArchArm64(pairedORT.library, 'Apple Silicon Sherpa-ONNX paired ONNX Runtime dylib', runCommand);
  verifyMacOSMachOMinOS(pairedORT.library, minimumMacOSVersion, { exact: false, runCommand });

  const licenseDirectory = path.join(directory, 'licenses');
  await mkdir(licenseDirectory, { recursive: true, mode: 0o755 });
  const stagedLicense = path.join(licenseDirectory, 'LICENSE');
  await copyFile(licenseSource, stagedLicense);
  await chmod(stagedLicense, 0o644);

  for (const [sourceName, targetName] of [
    ['LICENSE', 'ORT-LICENSE'],
    ['ThirdPartyNotices.txt', 'ORT-ThirdPartyNotices.txt'],
  ]) {
    const sourceFile = path.join(pairedORT.licenseDirectory, sourceName);
    const sourceInfo = await lstat(sourceFile);
    if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile()) {
      throw new Error(`Apple Silicon Sherpa-ONNX paired ONNX Runtime notice is not a regular file: ${sourceName}`);
    }
    if (await hashFile(sourceFile) !== ortWheel.licenseSHA256[sourceName]) {
      throw new Error(`Apple Silicon Sherpa-ONNX paired ONNX Runtime notice SHA-256 mismatch: ${sourceName}`);
    }
    const targetFile = path.join(licenseDirectory, targetName);
    await copyFile(sourceFile, targetFile);
    await chmod(targetFile, 0o644);
  }

  const primaryLibrary = path.join(directory, MACOS_SHERPA_PRIMARY_LIBRARY);
  const pairedORTLibrary = path.join(directory, MACOS_SHERPA_PAIRED_ORT_LIBRARY);
  await copyFile(upstreamPrimary, primaryLibrary);
  await chmod(primaryLibrary, 0o755);
  await copyFile(pairedORT.library, pairedORTLibrary);
  await chmod(pairedORTLibrary, 0o755);

  return {
    primaryLibrary,
    pairedORTLibrary,
    licenseDirectory,
  };
}

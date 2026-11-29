import { chmod, copyFile, lstat, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { hashProductFile } from '../../../../scripts/lib/product-update-manifest.mjs';
import { runReleaseCommand, verifySignedMacOSCode } from './macos-release-process.mjs';

export const MACOS_ONNXRUNTIME_LIBRARY = 'libonnxruntime.1.31.0.dylib';
export const MACOS_ONNXRUNTIME_LICENSES = Object.freeze(['LICENSE', 'ThirdPartyNotices.txt']);
export const MACOS_ONNXRUNTIME_SIGNING_IDENTIFIER = 'ai.nimi.runtime.onnxruntime';

// Pinned official PyPI ONNX Runtime 1.31.0 Apple Silicon wheel and raw member
// digests, matching runtime/internal/engine/ort_package_identity.go.
export const MACOS_ONNXRUNTIME_WHEEL = Object.freeze({
  assetName: 'onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl',
  archiveURL: 'https://files.pythonhosted.org/packages/b3/bd/2ac094311163b06ca27ab5e35e3d429c97457ce76cf298af103f687e8b9975c0/onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl',
  archiveBytes: 20882054,
  archiveSHA256: 'aaab9b3af536b06ca27ab5e35e3d429c97457ce76cf298af103f687e8b9975c0', // pragma: allowlist secret -- public PyPI wheel checksum
  libraryMember: 'onnxruntime/capi/libonnxruntime.1.31.0.dylib',
  rawLibrarySHA256: 'ff52828ce7c6dd1aea99a5e9f5da9e2786e3d03e467fbf8b6893a4b624334920', // pragma: allowlist secret -- public ORT 1.31.0 macosx_14_0_arm64 dylib checksum
  licenseMembers: Object.freeze({
    LICENSE: 'onnxruntime/LICENSE',
    'ThirdPartyNotices.txt': 'onnxruntime/ThirdPartyNotices.txt',
  }),
  licenseSHA256: Object.freeze({
    LICENSE: '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c', // pragma: allowlist secret -- public ORT 1.31.0 LICENSE checksum
    'ThirdPartyNotices.txt': '143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3', // pragma: allowlist secret -- public ORT 1.31.0 ThirdPartyNotices checksum
  }),
});

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
export async function prepareMacOSONNXRuntimeLibrary({
  directory,
  release,
  wheel = MACOS_ONNXRUNTIME_WHEEL,
  runCommand = runReleaseCommand,
  hashFile = hashProductFile,
  verifySignedCode = verifySignedMacOSCode,
}) {
  const url = new URL(wheel.archiveURL);
  if (url.origin !== 'https://files.pythonhosted.org'
    || !/^[a-f0-9]{64}$/u.test(wheel.archiveSHA256)
    || !/^[a-f0-9]{64}$/u.test(wheel.rawLibrarySHA256)) {
    throw new Error('Apple Silicon ONNX Runtime wheel is missing its pinned source identity');
  }

  await mkdir(directory);
  const archive = path.join(directory, wheel.assetName);
  runCommand('/usr/bin/curl', [
    '--fail', '--location', '--silent', '--show-error', '--proto', '=https', '--proto-redir', '=https',
    '--retry', '3', '--max-time', '180', '--output', archive, url.href,
  ]);
  const archiveInfo = await stat(archive);
  if (archiveInfo.size !== wheel.archiveBytes) {
    throw new Error(`Apple Silicon ONNX Runtime wheel size mismatch: expected=${wheel.archiveBytes} actual=${archiveInfo.size}`);
  }
  if (await hashFile(archive) !== wheel.archiveSHA256) {
    throw new Error('Apple Silicon ONNX Runtime wheel SHA-256 mismatch');
  }

  const extracted = path.join(directory, 'upstream');
  await mkdir(extracted);
  const members = [wheel.libraryMember, ...MACOS_ONNXRUNTIME_LICENSES.map((name) => wheel.licenseMembers[name])];
  runCommand('/usr/bin/unzip', ['-q', archive, ...members, '-d', extracted]);

  for (const member of members) {
    const extractedMember = path.join(extracted, ...member.split('/'));
    if (!(await lstat(extractedMember)).isFile()) {
      throw new Error(`Apple Silicon ONNX Runtime wheel member is not a regular file: ${member}`);
    }
  }

  const upstreamLibrary = path.join(extracted, ...wheel.libraryMember.split('/'));
  if (await hashFile(upstreamLibrary) !== wheel.rawLibrarySHA256) {
    throw new Error('Apple Silicon ONNX Runtime raw dylib SHA-256 mismatch');
  }
  const architectures = runCommand('/usr/bin/lipo', ['-archs', upstreamLibrary]).stdout.trim();
  if (architectures !== 'arm64') {
    throw new Error(`Apple Silicon ONNX Runtime dylib is not single-arch arm64: ${architectures}`);
  }

  const licenseDirectory = path.join(directory, 'licenses');
  await mkdir(licenseDirectory, { recursive: true, mode: 0o755 });
  for (const name of MACOS_ONNXRUNTIME_LICENSES) {
    const member = wheel.licenseMembers[name];
    const sourceFile = path.join(extracted, ...member.split('/'));
    if (await hashFile(sourceFile) !== wheel.licenseSHA256[name]) {
      throw new Error(`Apple Silicon ONNX Runtime license SHA-256 mismatch: ${name}`);
    }
    const targetFile = path.join(licenseDirectory, name);
    await copyFile(sourceFile, targetFile);
    await chmod(targetFile, 0o644);
  }

  const library = path.join(directory, MACOS_ONNXRUNTIME_LIBRARY);
  await copyFile(upstreamLibrary, library);
  await chmod(library, 0o755);
  runCommand('/usr/bin/codesign', [
    '--force', '--sign', release.applicationIdentity, '--timestamp', '--options', 'runtime',
    '--identifier', MACOS_ONNXRUNTIME_SIGNING_IDENTIFIER, library,
  ]);
  verifySignedCode(library, MACOS_ONNXRUNTIME_SIGNING_IDENTIFIER, release.teamId);

  return {
    archiveSHA256: wheel.archiveSHA256,
    rawLibrarySHA256: wheel.rawLibrarySHA256,
    librarySHA256: await hashFile(library),
    library,
    licenseDirectory,
  };
}

export async function verifyBundledMacOSONNXRuntimeLibrary(
  library,
  identity,
  teamId,
  {
    verifySignedCode = verifySignedMacOSCode,
    hashFile = hashProductFile,
  } = {},
) {
  verifySignedCode(library, MACOS_ONNXRUNTIME_SIGNING_IDENTIFIER, teamId);
  if (await hashFile(library) !== identity.librarySHA256) {
    throw new Error('Bundled ONNX Runtime dylib changed after the Runtime build');
  }
}

export function macOSONNXRuntimeLdflags(ortLibrary) {
  if (!ortLibrary
    || !/^[a-f0-9]{64}$/u.test(ortLibrary.librarySHA256)
    || !/^[a-f0-9]{64}$/u.test(ortLibrary.archiveSHA256)) {
    throw new Error('Apple Silicon ONNX Runtime ldflags require exact signed dylib and archive SHA-256 digests');
  }
  return [
    `-X github.com/nimiplatform/nimi/runtime/internal/ortworker.macOSProductORTLibrarySHA256=${ortLibrary.librarySHA256}`,
    `-X github.com/nimiplatform/nimi/runtime/internal/ortworker.macOSProductORTArchiveSHA256=${ortLibrary.archiveSHA256}`,
  ];
}

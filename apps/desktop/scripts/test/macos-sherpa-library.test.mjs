import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MACOS_SHERPA_ARCHIVE,
  MACOS_SHERPA_DIRECTORY,
  MACOS_SHERPA_LICENSES,
  MACOS_SHERPA_ORT_SIGNING_IDENTIFIER,
  MACOS_SHERPA_PAIRED_ORT_LIBRARY,
  MACOS_SHERPA_PAIRED_ORT_WHEEL,
  MACOS_SHERPA_PRIMARY_LIBRARY,
  MACOS_SHERPA_SIGNING_IDENTIFIER,
  macOSSherpaSigningIdentifierForCandidate,
  prepareMacOSSherpaLibrary,
} from '../lib/macos-sherpa-library.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../../..');

const MOCK_OTOOL_MINOS_14 = `
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform MACOS
    minos 14.0
      sdk 15.0
   ntools 1
`;

const MOCK_OTOOL_MINOS_27 = `
Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform MACOS
    minos 27.2
      sdk 27.2
   ntools 1
`;

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

test('pinned macOS Sherpa-ONNX identity and signing IDs match Runtime Go sources', async () => {
  const sherpaIdentityGo = await readFile(
    path.join(repoRoot, 'runtime', 'internal', 'engine', 'sherpa_package_identity.go'),
    'utf8',
  );
  const capiDarwinGo = await readFile(
    path.join(repoRoot, 'runtime', 'internal', 'sherpaworker', 'capi_darwin.go'),
    'utf8',
  );
  const capiDarwinCgoGo = await readFile(
    path.join(repoRoot, 'runtime', 'internal', 'sherpaworker', 'capi_darwin_cgo.go'),
    'utf8',
  );
  const ortIdentityGo = await readFile(
    path.join(repoRoot, 'runtime', 'internal', 'engine', 'ort_package_identity.go'),
    'utf8',
  );
  const ortWorkerGo = await readFile(
    path.join(repoRoot, 'runtime', 'internal', 'ortworker', 'ort_product.go'),
    'utf8',
  );

  const expectGoConst = (source, name, expected) => {
    const pattern = new RegExp(`${name}\\s*=\\s*"([^"]+)"`, 'u');
    const match = source.match(pattern);
    assert.ok(match, `missing Go constant ${name}`);
    assert.equal(match[1], expected, `mismatch with Go constant ${name}`);
  };

  expectGoConst(sherpaIdentityGo, 'SherpaDarwinPackageAssetName', MACOS_SHERPA_ARCHIVE.assetName);
  expectGoConst(sherpaIdentityGo, 'SherpaDarwinPackageArchiveURL', MACOS_SHERPA_ARCHIVE.archiveURL);
  expectGoConst(sherpaIdentityGo, 'SherpaDarwinPackageArchiveSHA256', MACOS_SHERPA_ARCHIVE.archiveSHA256);
  assert.match(
    sherpaIdentityGo,
    new RegExp(`SherpaDarwinPackageArchiveBytes\\s*=\\s*int64\\(${MACOS_SHERPA_ARCHIVE.archiveBytes}\\)`, 'u'),
  );
  expectGoConst(sherpaIdentityGo, 'SherpaDarwinPrimaryLibraryName', MACOS_SHERPA_PRIMARY_LIBRARY);
  expectGoConst(sherpaIdentityGo, 'SherpaDarwinPairedORTLibraryName', MACOS_SHERPA_PAIRED_ORT_LIBRARY);
  expectGoConst(sherpaIdentityGo, 'SherpaDarwinPrimaryLibrarySHA256', MACOS_SHERPA_ARCHIVE.rawLibrarySHA256);
  assert.match(
    sherpaIdentityGo,
    new RegExp(`SherpaDarwinPrimaryLibraryBytes\\s*=\\s*int64\\(${MACOS_SHERPA_ARCHIVE.rawLibraryBytes}\\)`, 'u'),
  );
  expectGoConst(sherpaIdentityGo, 'SherpaUpstreamLicenseSHA256', MACOS_SHERPA_ARCHIVE.licenseSHA256);
  assert.match(
    sherpaIdentityGo,
    new RegExp(`SherpaUpstreamLicenseBytes\\s*=\\s*int64\\(${MACOS_SHERPA_ARCHIVE.licenseBytes}\\)`, 'u'),
  );
  assert.ok(
    sherpaIdentityGo.includes(`TarPrimaryLibraryEntry: "${MACOS_SHERPA_ARCHIVE.libraryMember}"`),
    'TarPrimaryLibraryEntry mismatch with sherpa_package_identity.go',
  );

  // Paired ORT wheel parity.
  expectGoConst(ortIdentityGo, 'ONNXRuntimeDarwinAssetName', MACOS_SHERPA_PAIRED_ORT_WHEEL.assetName);
  expectGoConst(ortIdentityGo, 'ONNXRuntimeDarwinArchiveURL', MACOS_SHERPA_PAIRED_ORT_WHEEL.archiveURL);
  assert.ok(ortWorkerGo.includes(MACOS_SHERPA_PAIRED_ORT_WHEEL.archiveSHA256));
  assert.ok(ortWorkerGo.includes(MACOS_SHERPA_PAIRED_ORT_WHEEL.rawLibrarySHA256));

  // Darwin C API library names & Developer ID signing identifiers.
  expectGoConst(capiDarwinGo, 'DarwinPrimaryLibraryName', MACOS_SHERPA_PRIMARY_LIBRARY);
  expectGoConst(capiDarwinGo, 'DarwinPairedORTLibraryName', MACOS_SHERPA_PAIRED_ORT_LIBRARY);
  expectGoConst(capiDarwinCgoGo, 'DarwinBundledSherpaSigningIdentifier', MACOS_SHERPA_SIGNING_IDENTIFIER);
  expectGoConst(capiDarwinCgoGo, 'DarwinBundledSherpaORTSigningIdentifier', MACOS_SHERPA_ORT_SIGNING_IDENTIFIER);
  assert.ok(
    capiDarwinCgoGo.includes(`"Contents", "Frameworks", "${MACOS_SHERPA_DIRECTORY}"`),
    'BundledSherpaPackageDir path does not match MACOS_SHERPA_DIRECTORY',
  );

  // Repo-embedded Sherpa Apache 2.0 LICENSE matches pinned size and digest.
  const licenseBytes = await readFile(path.join(repoRoot, ...MACOS_SHERPA_ARCHIVE.licenseAssetRelativePath.split('/')));
  assert.equal(licenseBytes.length, MACOS_SHERPA_ARCHIVE.licenseBytes);
  assert.equal(sha256Hex(licenseBytes), MACOS_SHERPA_ARCHIVE.licenseSHA256);
});

test('prepareMacOSSherpaLibrary verifies archives, raw dylibs, arm64 arch, minos ceiling, and notices', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-sherpa-release-test-'));
  try {
    const fakeRepoRoot = path.join(tmpRoot, 'repo');
    const licenseAssetRel = 'runtime/internal/engine/assets/sherpa-onnx-v1.13.8-LICENSE.txt';
    const sherpaLicenseBytes = Buffer.from('Apache License 2.0 - Sherpa-ONNX');
    mkdirSync(path.join(fakeRepoRoot, path.dirname(licenseAssetRel)), { recursive: true });
    writeFileSync(path.join(fakeRepoRoot, licenseAssetRel), sherpaLicenseBytes);

    const sherpaArchiveBytes = Buffer.from('synthetic-sherpa-tar-bz2-payload');
    const rawSherpaDylibBytes = Buffer.from('raw-upstream-sherpa-arm64-dylib');
    const ortWheelBytes = Buffer.from('synthetic-ort-wheel-payload');
    const rawORTDylibBytes = Buffer.from('raw-upstream-ort-arm64-dylib');
    const ortLicenseBytes = Buffer.from('MIT License - ONNX Runtime');
    const ortNoticesBytes = Buffer.from('Third Party Notices - ONNX Runtime');

    const archive = {
      assetName: 'sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib.tar.bz2',
      archiveURL: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib.tar.bz2',
      archiveBytes: sherpaArchiveBytes.length,
      archiveSHA256: sha256Hex(sherpaArchiveBytes),
      libraryMember: 'sherpa-onnx-v1.13.8-osx-arm64-shared-no-tts-lib/lib/libsherpa-onnx-c-api.dylib',
      rawLibraryBytes: rawSherpaDylibBytes.length,
      rawLibrarySHA256: sha256Hex(rawSherpaDylibBytes),
      licenseAssetRelativePath: licenseAssetRel,
      licenseBytes: sherpaLicenseBytes.length,
      licenseSHA256: sha256Hex(sherpaLicenseBytes),
    };

    const ortWheel = {
      assetName: 'onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl',
      archiveURL: 'https://files.pythonhosted.org/packages/test/onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl',
      archiveBytes: ortWheelBytes.length,
      archiveSHA256: sha256Hex(ortWheelBytes),
      libraryMember: 'onnxruntime/capi/libonnxruntime.1.31.0.dylib',
      rawLibrarySHA256: sha256Hex(rawORTDylibBytes),
      licenseMembers: {
        LICENSE: 'onnxruntime/LICENSE',
        'ThirdPartyNotices.txt': 'onnxruntime/ThirdPartyNotices.txt',
      },
      licenseSHA256: {
        LICENSE: sha256Hex(ortLicenseBytes),
        'ThirdPartyNotices.txt': sha256Hex(ortNoticesBytes),
      },
    };

    const runCommand = (cmd, args) => {
      if (cmd === '/usr/bin/curl') {
        const outPath = args[args.indexOf('--output') + 1];
        const url = args[args.length - 1];
        writeFileSync(outPath, url.includes('sherpa-onnx') ? sherpaArchiveBytes : ortWheelBytes);
        return { stdout: '', stderr: '' };
      }
      if (cmd === '/usr/bin/tar') {
        const dest = args[args.indexOf('-C') + 1];
        const member = args[args.length - 1];
        const out = path.join(dest, ...member.split('/'));
        mkdirSync(path.dirname(out), { recursive: true });
        writeFileSync(out, rawSherpaDylibBytes);
        return { stdout: '', stderr: '' };
      }
      if (cmd === '/usr/bin/unzip') {
        const dest = args[args.indexOf('-d') + 1];
        mkdirSync(path.join(dest, 'onnxruntime', 'capi'), { recursive: true });
        writeFileSync(path.join(dest, 'onnxruntime', 'capi', 'libonnxruntime.1.31.0.dylib'), rawORTDylibBytes);
        writeFileSync(path.join(dest, 'onnxruntime', 'LICENSE'), ortLicenseBytes);
        writeFileSync(path.join(dest, 'onnxruntime', 'ThirdPartyNotices.txt'), ortNoticesBytes);
        return { stdout: '', stderr: '' };
      }
      if (cmd === '/usr/bin/lipo') {
        return { stdout: 'arm64\n', stderr: '' };
      }
      if (cmd === '/usr/bin/otool') {
        return { stdout: MOCK_OTOOL_MINOS_14, stderr: '' };
      }
      throw new Error(`unexpected command in test: ${cmd}`);
    };

    const result = await prepareMacOSSherpaLibrary({
      directory: path.join(tmpRoot, 'sherpa'),
      repoRoot: fakeRepoRoot,
      archive,
      ortWheel,
      runCommand,
    });

    assert.equal(path.basename(result.primaryLibrary), MACOS_SHERPA_PRIMARY_LIBRARY);
    assert.equal(path.basename(result.pairedORTLibrary), MACOS_SHERPA_PAIRED_ORT_LIBRARY);
    assert.deepEqual(await readFile(result.primaryLibrary), rawSherpaDylibBytes);
    assert.deepEqual(await readFile(result.pairedORTLibrary), rawORTDylibBytes);
    for (const name of MACOS_SHERPA_LICENSES) {
      const content = await readFile(path.join(result.licenseDirectory, name));
      assert.ok(content.length > 0, `license ${name} should be non-empty`);
    }
    assert.deepEqual(await readFile(path.join(result.licenseDirectory, 'LICENSE')), sherpaLicenseBytes);
    assert.deepEqual(await readFile(path.join(result.licenseDirectory, 'ORT-LICENSE')), ortLicenseBytes);
    assert.deepEqual(await readFile(path.join(result.licenseDirectory, 'ORT-ThirdPartyNotices.txt')), ortNoticesBytes);

    // Pre-prepared ORT library reuse skips re-fetching the ORT wheel while still verifying digest/arch/minos.
    const ortStage = path.join(tmpRoot, 'pre-ort');
    const ortLicenses = path.join(ortStage, 'licenses');
    mkdirSync(ortLicenses, { recursive: true });
    const ortLibPath = path.join(ortStage, 'libonnxruntime.1.31.0.dylib');
    writeFileSync(ortLibPath, rawORTDylibBytes);
    writeFileSync(path.join(ortLicenses, 'LICENSE'), ortLicenseBytes);
    writeFileSync(path.join(ortLicenses, 'ThirdPartyNotices.txt'), ortNoticesBytes);
    const curlURLs = [];
    const reused = await prepareMacOSSherpaLibrary({
      directory: path.join(tmpRoot, 'sherpa-reuse-ort'),
      repoRoot: fakeRepoRoot,
      archive,
      ortWheel,
      ortPrepared: { library: ortLibPath, licenseDirectory: ortLicenses },
      runCommand: (cmd, args) => {
        if (cmd === '/usr/bin/curl') curlURLs.push(args[args.length - 1]);
        return runCommand(cmd, args);
      },
    });
    assert.equal(curlURLs.length, 1);
    assert.equal(curlURLs[0], archive.archiveURL);
    assert.deepEqual(await readFile(reused.pairedORTLibrary), rawORTDylibBytes);

    // Tampered raw upstream Sherpa dylib must fail closed before signing.
    await assert.rejects(
      () => prepareMacOSSherpaLibrary({
        directory: path.join(tmpRoot, 'sherpa-bad-dylib'),
        repoRoot: fakeRepoRoot,
        archive: { ...archive, rawLibrarySHA256: '0'.repeat(64) },
        ortWheel,
        runCommand,
      }),
      /raw dylib SHA-256 mismatch/u,
    );

    // Non-arm64 architecture must fail closed before signing.
    await assert.rejects(
      () => prepareMacOSSherpaLibrary({
        directory: path.join(tmpRoot, 'sherpa-bad-arch'),
        repoRoot: fakeRepoRoot,
        archive,
        ortWheel,
        runCommand: (cmd, args) => (cmd === '/usr/bin/lipo' ? { stdout: 'x86_64 arm64\n', stderr: '' } : runCommand(cmd, args)),
      }),
      /not single-arch arm64/u,
    );

    // Mach-O minos exceeding macOS 26.0 ceiling must fail closed before signing.
    await assert.rejects(
      () => prepareMacOSSherpaLibrary({
        directory: path.join(tmpRoot, 'sherpa-bad-minos'),
        repoRoot: fakeRepoRoot,
        archive,
        ortWheel,
        runCommand: (cmd, args) => (cmd === '/usr/bin/otool' ? { stdout: MOCK_OTOOL_MINOS_27, stderr: '' } : runCommand(cmd, args)),
      }),
      /minos 27\.2 does not satisfy maximum 26\.0/u,
    );
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test('macOS release script stages, signs, and verifies both bundled Sherpa libraries with exact identifiers', async () => {
  const appPath = '/Applications/Nimi.app';
  assert.equal(
    macOSSherpaSigningIdentifierForCandidate(
      appPath,
      path.join(appPath, 'Contents', 'Frameworks', 'sherpa-onnx', 'libsherpa-onnx-c-api.dylib'),
    ),
    MACOS_SHERPA_SIGNING_IDENTIFIER,
  );
  assert.equal(
    macOSSherpaSigningIdentifierForCandidate(
      appPath,
      path.join(appPath, 'Contents', 'Frameworks', 'sherpa-onnx', 'libonnxruntime.dylib'),
    ),
    MACOS_SHERPA_ORT_SIGNING_IDENTIFIER,
  );
  assert.equal(
    macOSSherpaSigningIdentifierForCandidate(
      appPath,
      path.join(appPath, 'Contents', 'Frameworks', 'libonnxruntime.1.31.0.dylib'),
    ),
    undefined,
  );

  const releaseScript = await readFile(
    path.join(repoRoot, 'apps', 'desktop', 'scripts', 'build-macos-electron-release.mjs'),
    'utf8',
  );
  assert.match(releaseScript, /prepareMacOSSherpaLibrary\(/u);
  assert.match(releaseScript, /'Contents',\s*'Frameworks',\s*MACOS_SHERPA_DIRECTORY/u);
  assert.match(releaseScript, /'Contents',\s*'Resources',\s*'licenses',\s*MACOS_SHERPA_DIRECTORY/u);
  assert.match(releaseScript, /macOSSherpaSigningIdentifierForCandidate\(appPath,\s*candidate\)/u);
  assert.match(releaseScript, /verifySignedMacOSCode\(bundledSherpaPrimaryLibrary,\s*MACOS_SHERPA_SIGNING_IDENTIFIER,\s*release\.teamId\)/u);
  assert.match(releaseScript, /verifySignedMacOSCode\(bundledSherpaPairedORTLibrary,\s*MACOS_SHERPA_ORT_SIGNING_IDENTIFIER,\s*release\.teamId\)/u);
});

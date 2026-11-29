import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MACOS_ONNXRUNTIME_LIBRARY,
  MACOS_ONNXRUNTIME_LICENSES,
  MACOS_ONNXRUNTIME_WHEEL,
  prepareMacOSONNXRuntimeLibrary,
} from '../lib/macos-onnxruntime-library.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../../..');

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

test('pinned macOS ONNX Runtime wheel identity matches Runtime ort_package_identity.go', async () => {
  const goSource = await readFile(
    path.join(repoRoot, 'runtime', 'internal', 'engine', 'ort_package_identity.go'),
    'utf8',
  );
  const expectGoConst = (name, expected) => {
    const pattern = new RegExp(`${name}\\s*=\\s*"([^"]+)"`, 'u');
    const match = goSource.match(pattern);
    assert.ok(match, `missing Go constant ${name}`);
    assert.equal(match[1], expected, `mismatch with Go constant ${name}`);
  };
  expectGoConst('ONNXRuntimeDarwinAssetName', MACOS_ONNXRUNTIME_WHEEL.assetName);
  expectGoConst('ONNXRuntimeDarwinArchiveURL', MACOS_ONNXRUNTIME_WHEEL.archiveURL);
  const workerSource = await readFile(path.join(repoRoot, 'runtime/internal/ortworker/ort_product.go'), 'utf8');
  assert.ok(workerSource.includes(MACOS_ONNXRUNTIME_WHEEL.archiveSHA256));
  expectGoConst('ONNXRuntimeDarwinLibraryName', MACOS_ONNXRUNTIME_LIBRARY);
  assert.ok(workerSource.includes(MACOS_ONNXRUNTIME_WHEEL.rawLibrarySHA256));
  expectGoConst('ONNXRuntimeDarwinLicenseSHA256', MACOS_ONNXRUNTIME_WHEEL.licenseSHA256.LICENSE);
  expectGoConst('ONNXRuntimeDarwinNoticesSHA256', MACOS_ONNXRUNTIME_WHEEL.licenseSHA256['ThirdPartyNotices.txt']);
  assert.match(goSource, new RegExp(`ONNXRuntimeDarwinArchiveBytes\\s*=\\s*int64\\(${MACOS_ONNXRUNTIME_WHEEL.archiveBytes}\\)`, 'u'));
});

test('prepareMacOSONNXRuntimeLibrary verifies wheel, raw dylib, arm64 architecture, and notices', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'nimi-ort-release-test-'));
  try {
    const wheelBytes = Buffer.from('synthetic-wheel-archive-payload');
    const rawDylibBytes = Buffer.from('raw-upstream-arm64-dylib-bytes');
    const licenseBytes = Buffer.from('MIT License');
    const noticesBytes = Buffer.from('Third Party Notices');

    const wheel = {
      assetName: 'onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl',
      archiveURL: 'https://files.pythonhosted.org/packages/test/onnxruntime-1.31.0-cp312-cp312-macosx_14_0_arm64.whl',
      archiveBytes: wheelBytes.length,
      archiveSHA256: sha256Hex(wheelBytes),
      libraryMember: 'onnxruntime/capi/libonnxruntime.1.31.0.dylib',
      rawLibrarySHA256: sha256Hex(rawDylibBytes),
      licenseMembers: {
        LICENSE: 'onnxruntime/LICENSE',
        'ThirdPartyNotices.txt': 'onnxruntime/ThirdPartyNotices.txt',
      },
      licenseSHA256: {
        LICENSE: sha256Hex(licenseBytes),
        'ThirdPartyNotices.txt': sha256Hex(noticesBytes),
      },
    };

    const runCommand = (cmd, args) => {
      if (cmd === '/usr/bin/curl') {
        const outPath = args[args.indexOf('--output') + 1];
        writeFileSync(outPath, wheelBytes);
        return { stdout: '', stderr: '' };
      }
      if (cmd === '/usr/bin/unzip') {
        const dest = args[args.indexOf('-d') + 1];
        mkdirSync(path.join(dest, 'onnxruntime', 'capi'), { recursive: true });
        writeFileSync(path.join(dest, 'onnxruntime', 'capi', 'libonnxruntime.1.31.0.dylib'), rawDylibBytes);
        writeFileSync(path.join(dest, 'onnxruntime', 'LICENSE'), licenseBytes);
        writeFileSync(path.join(dest, 'onnxruntime', 'ThirdPartyNotices.txt'), noticesBytes);
        return { stdout: '', stderr: '' };
      }
      if (cmd === '/usr/bin/lipo') {
        return { stdout: 'arm64\n', stderr: '' };
      }
      throw new Error(`unexpected command in test: ${cmd}`);
    };

    const outDir = path.join(tmpRoot, 'ort');
    const result = await prepareMacOSONNXRuntimeLibrary({
      directory: outDir,
      wheel,
      runCommand,
    });

    assert.deepEqual(await readFile(result.library), rawDylibBytes);
    assert.equal(path.basename(result.library), MACOS_ONNXRUNTIME_LIBRARY);
    for (const name of MACOS_ONNXRUNTIME_LICENSES) {
      const content = await readFile(path.join(result.licenseDirectory, name));
      assert.ok(content.length > 0);
    }
    // Tampered raw upstream dylib must fail closed before signing.
    await assert.rejects(
      () => prepareMacOSONNXRuntimeLibrary({
        directory: path.join(tmpRoot, 'ort-bad-dylib'),
          wheel: { ...wheel, rawLibrarySHA256: '0'.repeat(64) },
        runCommand,
        }),
      /raw dylib SHA-256 mismatch/u,
    );

    // Non-arm64 architecture must fail closed before signing.
    await assert.rejects(
      () => prepareMacOSONNXRuntimeLibrary({
        directory: path.join(tmpRoot, 'ort-bad-arch'),
          wheel,
        runCommand: (cmd, args) => (cmd === '/usr/bin/lipo' ? { stdout: 'x86_64 arm64\n', stderr: '' } : runCommand(cmd, args)),
        }),
      /not single-arch arm64/u,
    );
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

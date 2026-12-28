import { PNG } from 'pngjs';
import { readAppInfo, readAppIntroduction, validateAppIcon, validateAppInfo } from '@nimiplatform/app-tools/app-info';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

import {
  aggregateAppTargetCandidates,
  classifyWindowsNativeTrustObservation,
  packAppTarget,
  readNimiAppArchive,
  writeNimiAppArchive,
} from '../lib/app-pack.mjs';
import { observeWindowsExecutableFacts, windowsPowerShellEnv } from '../lib/windows-powershell.mjs';
import { classifyMacOSNativeTrustObservation, inspectMacOSMachO, observeMacOSExecutableFacts } from '../lib/macos-native.mjs';
import { SYMBOLIC_LINK_MODE, validatePayloadLinks } from '../lib/payload-links.mjs';

const WINDOWS_X86_64 = process.platform === 'win32' && process.arch === 'x64';

test('App introduction has one fixed source and rejects invalid or redirected content', () => {
  const root = fixture();
  try {
    const file = path.join(root, 'NIMI_APP.md');
    const original = readFileSync(file, 'utf8');
    writeFileSync(path.join(root, 'README.md'), 'Developer instructions must never be displayed.');
    assert.equal(readAppInfo(root, 'windows-x86_64').readme_markdown, original);
    assert.throws(() => readAppIntroduction(root, { metadata: { readme: 'README.md' } }), /metadata.readme/);
    rmSync(file);
    assert.throws(() => readAppInfo(root, 'windows-x86_64'), /NIMI_APP.md.*missing/);
    for (const content of ['', ' \n', Buffer.from([0xff]), 'a'.repeat(96 * 1024 + 1)]) {
      writeFileSync(file, content);
      assert.throws(() => readAppInfo(root, 'windows-x86_64'), /NIMI_APP.md/);
    }
    rmSync(file);
    mkdirSync(file);
    assert.throws(() => readAppInfo(root, 'windows-x86_64'), /NIMI_APP.md/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('macOS framework links retain their ZIP type and resolve within the immutable payload', () => {
  const entries = [
    { name: 'payload/App.app/Contents/Frameworks/F.framework/Versions/A/F', bytes: Buffer.from('framework'), mode: 0o755 },
    { name: 'payload/App.app/Contents/Frameworks/F.framework/Versions/Current', bytes: Buffer.from('A'), mode: SYMBOLIC_LINK_MODE },
    { name: 'payload/App.app/Contents/Frameworks/F.framework/F', bytes: Buffer.from('Versions/Current/F'), mode: SYMBOLIC_LINK_MODE },
  ];
  const decoded = readNimiAppArchive(writeNimiAppArchive(entries));
  validatePayloadLinks(decoded, 'macos');
  assert.equal(decoded.get(entries[1].name).mode, SYMBOLIC_LINK_MODE);
  assert.throws(() => validatePayloadLinks(decoded, 'windows'), /not admitted/u);
  decoded.set(entries[1].name, { bytes: Buffer.from('../../../../../../outside'), mode: SYMBOLIC_LINK_MODE });
  assert.throws(() => validatePayloadLinks(decoded, 'macos'), /escapes/u);
  decoded.set(entries[1].name, { bytes: Buffer.from('Current'), mode: SYMBOLIC_LINK_MODE });
  assert.throws(() => validatePayloadLinks(decoded, 'macos'), /Cyclic/u);
});

test('macOS absence never downgrades invalid or contradictory publisher identity', () => {
  const absence = { posture: 'production-unsigned', macos_developer_id: 'absent', macos_notarization: 'absent', certificate_subject: null };
  for (const signature of ['absent', 'ad-hoc']) {
    assert.deepEqual(classifyMacOSNativeTrustObservation({ signature, certificateSubject: null, notarization: 'absent' }), absence);
  }
  assert.throws(() => classifyMacOSNativeTrustObservation({ signature: 'invalid', certificateSubject: null, notarization: 'absent' }), /invalid or unresolved/u);
  assert.throws(() => classifyMacOSNativeTrustObservation({ signature: 'ad-hoc', certificateSubject: 'Publisher', notarization: 'absent' }), /contradictory/u);
  assert.throws(() => inspectMacOSMachO(Buffer.from('not a Mach-O')), /Mach-O/u);
});

test('production macOS pack observes a real ad-hoc bundle and rejects tampering', { skip: process.platform !== 'darwin' || process.arch !== 'arm64' }, async () => {
  const root = fixture();
  try {
    const bundle = path.join(root, 'build', 'macos', 'Example.app');
    const contents = path.join(bundle, 'Contents');
    const binary = path.join(contents, 'MacOS', 'example-app');
    mkdirSync(path.dirname(binary), { recursive: true });
    mkdirSync(path.join(contents, 'Resources'), { recursive: true });
    writeFileSync(path.join(root, 'main.c'), 'int main(void) { return 0; }\n');
    writeFileSync(path.join(contents, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>example.app</string><key>CFBundleExecutable</key><string>example-app</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
    writeFileSync(path.join(contents, 'Resources', 'resource.txt'), 'original');
    for (const [command, args] of [
      ['/usr/bin/xcrun', ['clang', '-arch', 'arm64', path.join(root, 'main.c'), '-o', binary]],
      ['/usr/bin/codesign', ['--force', '--sign', '-', bundle]],
    ]) {
      const result = spawnSync(command, args, { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
    const facts = observeMacOSExecutableFacts(binary);
    assert.equal(facts.nativeTrust.posture, 'production-unsigned');
    assert.deepEqual(facts.executionProfile, { launch_mode: 'current-user' });
    writeFileSync(path.join(root, 'nimi.app.yaml'), [
      'schema_version: 2',
      'app_id: example.app',
      'profile: standalone',
      'manifest_role: submitted-input',
      'carriers: [native]',
      'locales:',
      '  en:',
      '    display_name: Example App',
      '    summary: An example App for package verification.',
      'app_access: []',
      'storage_policy: { kind: nimi-mediated-default }',
      'build:',
      '  targets:',
      '    macos-aarch64:',
      '      payload_path: build/macos',
      '      runtime_entry: payload/Example.app/Contents/MacOS/example-app',
      'metadata:',
      '  icon: icon.png',
      '  release_notes: RELEASE_NOTES.md',
      '',
    ].join('\n'));
    const packed = await packAppTarget(root, { target: 'macos-aarch64', production: true });
    assert.ok(packed);
    const aggregate = await aggregateAppTargetCandidates(root);
    assert.ok(aggregate);
    writeFileSync(path.join(contents, 'Resources', 'resource.txt'), 'tampered');
    assert.throws(() => observeMacOSExecutableFacts(binary), /verification failed/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Windows PowerShell child processes do not inherit PowerShell 7 module paths', () => {
  const env = windowsPowerShellEnv(
    { NIMI_APP_EXECUTABLE_PATH: 'C:\\observed\\app.exe' },
    { PATH: 'C:\\Windows', PSModulePath: 'C:\\Program Files\\PowerShell\\Modules', pSmOdUlEpAtH: 'duplicate' },
  );
  assert.deepEqual(env, {
    PATH: 'C:\\Windows',
    NIMI_APP_EXECUTABLE_PATH: 'C:\\observed\\app.exe',
  });
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nimi-app-pack-'));
  mkdirSync(path.join(root, 'build', 'windows'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'example-app', version: '0.1.0', license: 'LicenseRef-Example', private: true }, null, 2)}\n`);
  writeFileSync(path.join(root, 'LICENSE'), 'Example App License\n');
  writeFileSync(path.join(root, 'icon.png'), PNG.sync.write({ width: 128, height: 128, data: Buffer.alloc(128 * 128 * 4, 255) }));
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Example App\nUse the app.\n');
  writeFileSync(path.join(root, 'RELEASE_NOTES.md'), 'Initial release.\n');
  writeFileSync(path.join(root, 'nimi.app.yaml'), [
    'schema_version: 2',
    'app_id: example.app',
    'profile: standalone',
    'manifest_role: submitted-input',
    'carriers: [native]',
    'locales:',
    '  en:',
    '    display_name: Example App',
    '    summary: An example App for package verification.',
    'app_access: []',
    'ai_slots: []',
    'storage_policy: { kind: nimi-mediated-default }',
    'build:',
    '  build_command: node build.mjs',
    '  test_command: node --test',
    '  targets:',
    '    windows-x86_64:',
    '      payload_path: build/windows',
    '      runtime_entry: payload/example-app.exe',
    'metadata:',
    '  icon: icon.png',
    '  release_notes: RELEASE_NOTES.md',
    '',
  ].join('\n'));
  writeFileSync(path.join(root, 'build', 'windows', 'example-app.exe'), Buffer.from([0, 1, 2, 3, 4]));
  writeFileSync(path.join(root, 'build', 'windows', 'resource.txt'), 'resource\n');
  return root;
}

function runtimeEntryPath(root) {
  return path.join(root, 'build', 'windows', 'example-app.exe');
}

function compileUnsignedWindowsPe(root, options = {}) {
  const windowsRoot = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(windowsRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windowsRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  const compiler = candidates.find((candidate) => existsSync(candidate));
  assert.ok(compiler, 'A real Windows C# compiler is required for the unsigned PE test');
  const supportDir = path.join(root, '.test-pe');
  mkdirSync(supportDir, { recursive: true });
  const sourcePath = path.join(supportDir, 'Program.cs');
  const manifestPath = path.join(supportDir, 'app.manifest');
  writeFileSync(sourcePath, 'internal static class Program { [System.STAThread] private static void Main() {} }\n');
  const target = options.target || 'winexe';
  const args = ['/nologo', `/target:${target}`, `/platform:${options.platform || 'x64'}`, `/out:${runtimeEntryPath(root)}`];
  if (options.manifest === false) {
    args.push('/nowin32manifest');
  } else {
    const level = options.level || 'asInvoker';
    const uiAccess = options.uiAccess === true
      ? 'true'
      : options.uiAccess === 'empty' ? '' : 'false';
    const uiAccessAttribute = options.uiAccess === 'missing' ? '' : ` uiAccess="${uiAccess}"`;
    const assemblyNamespace = options.assemblyNamespace || 'urn:schemas-microsoft-com:asm.v1';
    const mixedNamespaces = options.manifestStyle === 'v2-v3';
    const trustNamespace = options.trustNamespace || (mixedNamespaces
      ? 'urn:schemas-microsoft-com:asm.v2'
      : 'urn:schemas-microsoft-com:asm.v3');
    const privilegesNamespace = mixedNamespaces
      ? ' xmlns="urn:schemas-microsoft-com:asm.v3"'
      : '';
    const executionNamespace = options.executionNamespace
      ? ` xmlns="${options.executionNamespace}"`
      : '';
    const manifestVersionAttribute = options.manifestVersion === 'missing'
      ? ''
      : ` manifestVersion="${options.manifestVersion || '1.0'}"`;
    const additionalExecutionLevel = options.additionalLevel
      ? `      <requestedExecutionLevel level="${options.additionalLevel}" uiAccess="false" />`
      : null;
    writeFileSync(manifestPath, [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      `<assembly xmlns="${assemblyNamespace}"${manifestVersionAttribute}>`,
      `  <trustInfo xmlns="${trustNamespace}">`,
      `    <security><requestedPrivileges${privilegesNamespace}>`,
      `      <requestedExecutionLevel${executionNamespace} level="${level}"${uiAccessAttribute} />`,
      additionalExecutionLevel,
      '    </requestedPrivileges></security>',
      '  </trustInfo>',
      '</assembly>',
      '',
    ].filter((line) => line !== null).join('\n'));
    args.push(`/win32manifest:${manifestPath}`);
  }
  args.push(sourcePath);
  const result = spawnSync(compiler, args, { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n'));
  if (target === 'library' && options.manifest !== false) {
    const kitsRoot = path.join(process.env['ProgramFiles(x86)'] || '', 'Windows Kits', '10', 'bin');
    const mt = existsSync(kitsRoot)
      ? readdirSync(kitsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(kitsRoot, entry.name, 'x64', 'mt.exe'))
        .filter(existsSync)
        .sort()
        .at(-1)
      : null;
    assert.ok(mt, 'A real Windows mt.exe is required for the DLL process-manifest test');
    const manifestResult = spawnSync(mt, [
      '-nologo', '-manifest', manifestPath, `-outputresource:${runtimeEntryPath(root)};#1`,
    ], { encoding: 'utf8', windowsHide: true });
    assert.equal(manifestResult.status, 0, [manifestResult.error?.message, manifestResult.stdout, manifestResult.stderr].filter(Boolean).join('\n'));
  }
  if (options.subsystem !== undefined) {
    const bytes = readFileSync(runtimeEntryPath(root));
    const peOffset = bytes.readUInt32LE(0x3c);
    bytes.writeUInt16LE(options.subsystem, peOffset + 24 + 68);
    writeFileSync(runtimeEntryPath(root), bytes);
  }
  return runtimeEntryPath(root);
}

function copyRealSignedWindowsPe(root) {
  const programFiles = [process.env.ProgramW6432, process.env.ProgramFiles].filter(Boolean);
  const candidates = [
    ...programFiles.map((base) => path.join(base, 'Git', 'cmd', 'git.exe')),
    ...programFiles.map((base) => path.join(base, 'PowerShell', '7', 'pwsh.exe')),
    process.execPath,
  ];
  const failures = [];
  for (const candidate of [...new Set(candidates)]) {
    if (!existsSync(candidate)) continue;
    try {
      const observed = observeWindowsExecutableFacts(candidate);
      if (
        observed.authenticode.status !== 'Valid'
        || observed.authenticode.signature_type !== 'Authenticode'
        || !observed.authenticode.certificate_subject
      ) continue;
      writeFileSync(runtimeEntryPath(root), readFileSync(candidate));
      return { candidate, observed };
    } catch (error) {
      failures.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`No real signed asInvoker/uiAccess=false Windows PE is available${failures.length ? `:\n${failures.join('\n')}` : ''}`);
}

function tamperFirstPeCodeSection(executablePath) {
  const bytes = readFileSync(executablePath);
  const peOffset = bytes.readUInt32LE(0x3c);
  const sectionCount = bytes.readUInt16LE(peOffset + 6);
  const optionalHeaderSize = bytes.readUInt16LE(peOffset + 20);
  const sectionTableOffset = peOffset + 24 + optionalHeaderSize;
  let tamperOffset = -1;
  for (let index = 0; index < sectionCount; index += 1) {
    const sectionOffset = sectionTableOffset + index * 40;
    const sizeOfRawData = bytes.readUInt32LE(sectionOffset + 16);
    const pointerToRawData = bytes.readUInt32LE(sectionOffset + 20);
    const characteristics = bytes.readUInt32LE(sectionOffset + 36);
    if ((characteristics & 0x00000020) !== 0 && sizeOfRawData > 0) {
      tamperOffset = pointerToRawData + Math.min(16, sizeOfRawData - 1);
      break;
    }
  }
  assert.ok(tamperOffset >= 0 && tamperOffset < bytes.length, 'signed PE must contain a bounded code section');
  bytes[tamperOffset] ^= 0x01;
  writeFileSync(executablePath, bytes);
}

test('native trust classifier rejects every unsupported status, type, or signer tuple', () => {
  for (const observation of [
    { status: 'NotTrusted', signature_type: 'Authenticode', certificate_subject: 'CN=Publisher' },
    { status: 'UnknownError', signature_type: 'None', certificate_subject: null },
    { status: 'HashMismatch', signature_type: 'Authenticode', certificate_subject: 'CN=Publisher' },
    { status: 'Valid', signature_type: 'Authenticode', certificate_subject: null },
    { status: 'Valid', signature_type: 'Catalog', certificate_subject: 'CN=Publisher' },
    { status: 'NotSigned', signature_type: 'None', certificate_subject: 'CN=Publisher' },
    { status: 'NotSigned', signature_type: 'Authenticode', certificate_subject: null },
  ]) {
    assert.throws(
      () => classifyWindowsNativeTrustObservation(observation),
      /Windows Authenticode verification failed/u,
    );
  }
});

test('pack emits one deterministic target archive and canonical target metadata', async () => {
  const root = fixture();
  try {
    const first = await packAppTarget(root, { target: 'windows-x86_64' });
    const firstBytes = readFileSync(first.artifactPath);
    const second = await packAppTarget(root, { target: 'windows-x86_64' });
    const secondBytes = readFileSync(second.artifactPath);
    assert.deepEqual(secondBytes, firstBytes);
    assert.equal(second.sha256, first.sha256);
    assert.equal(second.target_id, 'windows-x86_64');
    assert.deepEqual(second.native_trust, { posture: 'development-unsigned' });

    const entries = readNimiAppArchive(firstBytes);
    assert.deepEqual(entries.get('app-info.json').bytes, readFileSync(first.appInfoPath));
    assert.equal(first.app_info.asset_name, 'example.app-0.1.0-windows-x86_64.app-info.json');
    assert.deepEqual([...entries.keys()], [
      'LICENSE',
      'app-info.json',
      'manifest.json',
      'nimi.app.yaml',
      'payload/example-app.exe',
      'payload/resource.txt',
    ]);
    assert.equal(entries.get('payload/example-app.exe').mode, 0o755);
    assert.equal(entries.get('LICENSE').bytes.toString('utf8'), 'Example App License\n');
    const manifest = JSON.parse(entries.get('manifest.json').bytes.toString('utf8'));
    assert.deepEqual({ app: manifest.app_id, version: manifest.version, target: manifest.target_id }, {
      app: 'example.app',
      version: '0.1.0',
      target: 'windows-x86_64',
    });
    assert.equal(manifest.runtime_entry, 'payload/example-app.exe');
    assert.equal(manifest.execution_profile, null);
    assert.ok(entries.has('payload/resource.txt'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('production pack accepts a real unsigned asInvoker Windows PE and preserves exact facts', { skip: !WINDOWS_X86_64 }, async () => {
  const root = fixture();
  try {
    const executablePath = compileUnsignedWindowsPe(root);
    const observed = observeWindowsExecutableFacts(executablePath);
    assert.deepEqual(observed.authenticode, {
      status: 'NotSigned',
      signature_type: 'None',
      certificate_subject: null,
    });
    assert.deepEqual(observed.execution_profile, { requested_execution_level: 'asInvoker', ui_access: false });

    const packed = await packAppTarget(root, { target: 'windows-x86_64', production: true });
    assert.deepEqual(packed.native_trust, {
      posture: 'production-unsigned',
      windows_authenticode: 'unsigned',
      certificate_subject: null,
    });
    assert.deepEqual(packed.execution_profile, { requested_execution_level: 'asInvoker', ui_access: false });
    const manifest = JSON.parse(readNimiAppArchive(readFileSync(packed.artifactPath)).get('manifest.json').bytes.toString('utf8'));
    const metadata = JSON.parse(readFileSync(packed.metadataPath, 'utf8'));
    assert.deepEqual(manifest.native_trust, packed.native_trust);
    assert.deepEqual(manifest.execution_profile, packed.execution_profile);
    assert.deepEqual(metadata.native_trust, packed.native_trust);
    assert.deepEqual(metadata.execution_profile, packed.execution_profile);
    const aggregate = await aggregateAppTargetCandidates(root);
    assert.deepEqual(aggregate.targets[0].native_trust, packed.native_trust);
    assert.deepEqual(aggregate.targets[0].execution_profile, packed.execution_profile);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('production pack binds windows-x86_64 to an AMD64 user-mode executable PE', { skip: !WINDOWS_X86_64 }, async () => {
  for (const [name, options, expected] of [
    ['x86 image', { platform: 'x86' }, /machine must be AMD64/u],
    ['DLL image', { target: 'library' }, /IMAGE_FILE_DLL/u],
    ['native subsystem', { subsystem: 1 }, /subsystem must be WINDOWS_GUI or WINDOWS_CUI/u],
  ]) {
    const root = fixture();
    try {
      const executablePath = compileUnsignedWindowsPe(root, options);
      assert.throws(
        () => observeWindowsExecutableFacts(executablePath),
        expected,
        name,
      );
      await assert.rejects(
        () => packAppTarget(root, { target: 'windows-x86_64', production: true }),
        expected,
        name,
      );
      assert.equal(existsSync(path.join(root, 'dist', 'nimi-app')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('Windows activation context admits documented v2-v3 and default-uiAccess forms', { skip: !WINDOWS_X86_64 }, async () => {
  for (const options of [
    { manifestStyle: 'v2-v3', uiAccess: 'missing' },
    { target: 'exe' },
  ]) {
    const root = fixture();
    try {
      const executablePath = compileUnsignedWindowsPe(root, options);
      assert.deepEqual(observeWindowsExecutableFacts(executablePath).execution_profile, {
        requested_execution_level: 'asInvoker',
        ui_access: false,
      });
      assert.equal((await packAppTarget(root, { target: 'windows-x86_64', production: true })).target_id, 'windows-x86_64');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('Windows activation context rejects malformed or contradictory manifests', { skip: !WINDOWS_X86_64 }, async () => {
  for (const options of [
    { assemblyNamespace: 'urn:nimi:invalid-assembly' },
    { trustNamespace: 'urn:nimi:invalid-trust' },
    { executionNamespace: 'urn:nimi:invalid-execution-level' },
    { manifestVersion: '2.0' },
    { uiAccess: 'empty' },
    { additionalLevel: 'requireAdministrator' },
  ]) {
    const root = fixture();
    try {
      compileUnsignedWindowsPe(root, options);
      await assert.rejects(
        () => packAppTarget(root, { target: 'windows-x86_64', production: true }),
        /Windows executable profile verification failed/u,
      );
      assert.equal(existsSync(path.join(root, 'dist', 'nimi-app')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('production pack preserves a real valid Windows signer', { skip: !WINDOWS_X86_64 }, async () => {
  const root = fixture();
  try {
    const signed = copyRealSignedWindowsPe(root);
    const packed = await packAppTarget(root, { target: 'windows-x86_64', production: true });
    assert.deepEqual(packed.native_trust, {
      posture: 'observed-valid-native-signature',
      windows_authenticode: 'valid',
      certificate_subject: signed.observed.authenticode.certificate_subject,
    });
    assert.deepEqual(packed.execution_profile, { requested_execution_level: 'asInvoker', ui_access: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('production pack rejects a machine-local catalog signature as publisher signing', { skip: !WINDOWS_X86_64 }, async () => {
  const root = fixture();
  try {
    const windowsRoot = process.env.SystemRoot || process.env.WINDIR;
    assert.ok(windowsRoot, 'Windows root is unavailable');
    const catalogSigned = path.join(windowsRoot, 'System32', 'cmd.exe');
    const observed = observeWindowsExecutableFacts(catalogSigned);
    assert.equal(observed.authenticode.status, 'Valid');
    assert.equal(observed.authenticode.signature_type, 'Catalog');
    writeFileSync(runtimeEntryPath(root), readFileSync(catalogSigned));
    await assert.rejects(
      () => packAppTarget(root, { target: 'windows-x86_64', production: true }),
      /status=Valid, type=Catalog/u,
    );
    assert.equal(existsSync(path.join(root, 'dist', 'nimi-app')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('production pack fails closed after a real signed PE is tampered', { skip: !WINDOWS_X86_64 }, async () => {
  const root = fixture();
  try {
    copyRealSignedWindowsPe(root);
    const executablePath = runtimeEntryPath(root);
    tamperFirstPeCodeSection(executablePath);
    const observed = observeWindowsExecutableFacts(executablePath);
    assert.notEqual(observed.authenticode.status, 'Valid');
    assert.notEqual(observed.authenticode.status, 'NotSigned');
    assert.equal(observed.authenticode.signature_type, 'Authenticode');
    await assert.rejects(
      () => packAppTarget(root, { target: 'windows-x86_64', production: true }),
      /Windows Authenticode verification failed/u,
    );
    assert.equal(existsSync(path.join(root, 'dist', 'nimi-app')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('production pack rejects prohibited or absent Windows execution profiles', { skip: !WINDOWS_X86_64 }, async () => {
  for (const profile of [
    { level: 'highestAvailable' },
    { level: 'requireAdministrator' },
    { level: 'asInvoker', uiAccess: true },
    { manifest: false },
  ]) {
    const root = fixture();
    try {
      compileUnsignedWindowsPe(root, profile);
      await assert.rejects(
        () => packAppTarget(root, { target: 'windows-x86_64', production: true }),
        /Windows executable profile verification failed/u,
      );
      assert.equal(existsSync(path.join(root, 'dist', 'nimi-app')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('aggregate reopens the archive and rejects native or execution lineage drift', { skip: !WINDOWS_X86_64 }, async () => {
  const root = fixture();
  try {
    compileUnsignedWindowsPe(root);
    const packed = await packAppTarget(root, { target: 'windows-x86_64', production: true });
    const originalMetadata = JSON.parse(readFileSync(packed.metadataPath, 'utf8'));

    const metadataNativeDrift = structuredClone(originalMetadata);
    metadataNativeDrift.native_trust = {
      posture: 'observed-valid-native-signature',
      windows_authenticode: 'valid',
      certificate_subject: 'CN=Different Publisher',
    };
    writeFileSync(packed.metadataPath, `${JSON.stringify(metadataNativeDrift, null, 2)}\n`);
    await assert.rejects(() => aggregateAppTargetCandidates(root), /does not match archive manifest native_trust/u);

    const metadataProfileDrift = structuredClone(originalMetadata);
    metadataProfileDrift.execution_profile.ui_access = true;
    writeFileSync(packed.metadataPath, `${JSON.stringify(metadataProfileDrift, null, 2)}\n`);
    await assert.rejects(() => aggregateAppTargetCandidates(root), /execution_profile must be exactly/u);

    const archiveEntries = readNimiAppArchive(readFileSync(packed.artifactPath));
    const archiveManifest = JSON.parse(archiveEntries.get('manifest.json').bytes.toString('utf8'));
    archiveManifest.native_trust = {
      posture: 'observed-valid-native-signature',
      windows_authenticode: 'valid',
      certificate_subject: 'CN=Archive Drift',
    };
    const changedArchive = writeNimiAppArchive([...archiveEntries].map(([name, entry]) => ({
      name,
      bytes: name === 'manifest.json' ? Buffer.from(`${JSON.stringify(archiveManifest, null, 2)}\n`) : entry.bytes,
      mode: entry.mode,
    })));
    writeFileSync(packed.artifactPath, changedArchive);
    const metadataForChangedArchive = structuredClone(originalMetadata);
    metadataForChangedArchive.size = changedArchive.length;
    metadataForChangedArchive.sha256 = createHash('sha256').update(changedArchive).digest('hex');
    writeFileSync(packed.metadataPath, `${JSON.stringify(metadataForChangedArchive, null, 2)}\n`);
    await assert.rejects(() => aggregateAppTargetCandidates(root), /does not match archive manifest native_trust/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pack fails when runtime entry is absent and never invents cross-target output', async () => {
  const root = fixture();
  try {
    const manifestPath = path.join(root, 'nimi.app.yaml');
    writeFileSync(manifestPath, readFileSync(manifestPath, 'utf8').replace('payload/example-app.exe', 'payload/missing.exe'));
    await assert.rejects(() => packAppTarget(root, { target: 'windows-x86_64' }), /runtime_entry is missing/u);
    await assert.rejects(() => packAppTarget(root, { target: 'macos-aarch64' }), /does not declare target/u);
    await assert.rejects(() => packAppTarget(root, { target: 'linux-x86_64' }), /Unsupported App package target/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pack requires the App project license in the immutable archive', async () => {
  const root = fixture();
  try {
    rmSync(path.join(root, 'LICENSE'));
    await assert.rejects(() => packAppTarget(root, { target: 'windows-x86_64' }), /LICENSE is missing/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('aggregate verifies final target bytes and creates one version candidate', async () => {
  const root = fixture();
  try {
    const packed = await packAppTarget(root, { target: 'windows-x86_64' });
    const aggregate = await aggregateAppTargetCandidates(root);
    assert.equal(aggregate.targets.length, 1);
    assert.equal(aggregate.targets[0].sha256, packed.sha256);
    const candidate = JSON.parse(readFileSync(aggregate.candidatePath, 'utf8'));
    assert.equal(candidate.format, 'nimi.app-release-candidate/v1');
    assert.deepEqual(candidate.targets.map((entry) => entry.target_id), ['windows-x86_64']);

    writeFileSync(packed.artifactPath, 'changed');
    await assert.rejects(() => aggregateAppTargetCandidates(root), /changed after pack/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pack allows optional build.targets for native carriers and infers default Electron package layout', async () => {
  const root = fixture();
  try {
    const manifestPath = path.join(root, 'nimi.app.yaml');
    writeFileSync(manifestPath, [
      'schema_version: 2',
      'app_id: example.app',
      'profile: standalone',
      'manifest_role: submitted-input',
      'carriers: [native]',
      'locales:',
      '  en:',
      '    display_name: Example App',
      '    summary: Native app with inferred targets.',
      'app_access: []',
      'storage_policy: { kind: nimi-mediated-default }',
      'metadata:',
      '  icon: icon.png',
      '  release_notes: RELEASE_NOTES.md',
      '',
    ].join('\n'));
    mkdirSync(path.join(root, 'dist-electron-package', 'example-app-shell-win32-x64'), { recursive: true });
    writeFileSync(path.join(root, 'dist-electron-package', 'example-app-shell-win32-x64', 'example-app-shell.exe'), Buffer.from([1, 2, 3]));
    const packed = await packAppTarget(root, { target: 'windows-x86_64' });
    assert.equal(packed.target_id, 'windows-x86_64');
    assert.equal(packed.runtime_entry, 'payload/example-app-shell.exe');
    // Local pack --target <t> --production explicitly allows .tgz overrides in pnpm-workspace.yaml
    writeFileSync(path.join(root, 'pnpm-workspace.yaml'), 'overrides:\n  "@nimiplatform/sdk": "file:../sdk.tgz"\n');
    const localWithTgz = await packAppTarget(root, { target: 'windows-x86_64' });
    assert.equal(localWithTgz.target_id, 'windows-x86_64');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('archive reader rejects changed bytes', async () => {
  const root = fixture();
  try {
    const packed = await packAppTarget(root, { target: 'windows-x86_64' });
    const bytes = readFileSync(packed.artifactPath);
    bytes[50] ^= 0xff;
    assert.throws(() => readNimiAppArchive(bytes), /digest mismatch|Invalid/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('distribution info rejects missing author resources and blank or truncated icons', async () => {
  const root = fixture();
  try {
    assert.equal(readAppInfo(root, 'windows-x86_64').display_name, 'Example App');
    for (const size of [1, 128]) {
      const blank = PNG.sync.write({ width: size, height: size, data: Buffer.alloc(size * size * 4) });
      assert.throws(() => validateAppIcon(blank), /square|transparent/u);
    }
    assert.throws(() => validateAppIcon(readFileSync(path.join(root, 'icon.png')).subarray(0, 16)), /PNG/u);
    writeFileSync(path.join(root, 'RELEASE_NOTES.md'), '');
    await assert.rejects(() => packAppTarget(root, { target: 'windows-x86_64' }), /release_notes/u);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('aggregate rejects an information sidecar changed independently of its archive', async () => {
  const root = fixture();
  try {
    const packed = await packAppTarget(root, { target: 'windows-x86_64' });
    writeFileSync(packed.appInfoPath, readFileSync(packed.appInfoPath).toString().replace('An example App', 'A different App'));
    await assert.rejects(() => aggregateAppTargetCandidates(root), /App info changed/u);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing declared resources and malformed URLs identify the author field', () => {
  for (const [file, field] of [['icon.png', 'metadata.icon'], ['RELEASE_NOTES.md', 'metadata.release_notes'], ['LICENSE', 'license']]) {
    const root = fixture();
    try {
      rmSync(path.join(root, file));
      assert.throws(() => readAppInfo(root, 'windows-x86_64'), (error) => error.message.includes(field) && error.message.includes(file) && !error.message.includes('ENOENT'));
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  for (const field of ['homepage_url', 'support_url']) {
    const root = fixture();
    try {
      const manifest = path.join(root, 'nimi.app.yaml');
      writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('  icon: icon.png', `  icon: icon.png\n  ${field}: example.com`));
      assert.throws(() => readAppInfo(root, 'windows-x86_64'), new RegExp(`App info ${field}.*HTTPS`, 'u'));
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('aggregate identifies a missing App info sidecar', async () => {
  const root = fixture();
  try {
    const result = await packAppTarget(root, { target: 'windows-x86_64' });
    rmSync(result.appInfoPath);
    await assert.rejects(() => aggregateAppTargetCandidates(root), /Target App info asset is missing: example.app-0.1.0-windows-x86_64.app-info.json/u);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('local distribution requires the introduction but omits optional release notes and preserves exact UTF-8 license bytes', async () => {
  const root = fixture();
  try {
    const manifest = path.join(root, 'nimi.app.yaml');
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('  release_notes: RELEASE_NOTES.md\n', ''));
    const license = Buffer.from('\uFEFFExample App License\n');
    writeFileSync(path.join(root, 'LICENSE'), license);
    const packed = await packAppTarget(root, { target: 'windows-x86_64' });
    const info = JSON.parse(readFileSync(packed.appInfoPath, 'utf8'));
    assert.equal(info.readme_markdown, readFileSync(path.join(root, 'NIMI_APP.md'), 'utf8'));
    assert.equal(info.release_notes_markdown, '');
    assert.deepEqual(Buffer.from(info.license.text), license);
    const archive = readNimiAppArchive(readFileSync(packed.artifactPath));
    assert.deepEqual(archive.get('LICENSE').bytes, license);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const SAFETY_PROFILE_YAML = [
  'safety_profile:',
  '  intended_audience: general',
  '  content_descriptors: [violence, sexual-content]',
  '  ai:',
  '    direct_interaction: true',
  '    interaction_notice: absent',
  '    risk_features: []',
  '    subject_notice: not-applicable',
  '    outputs:',
  '      - modality: image',
  '        exposure: publishable',
  '        publication_control: user-confirmed',
  '        in_product_notice: present',
  '        export_visible_marking: absent',
  '        machine_readable_marking: absent',
  '      - modality: text',
  '        exposure: exportable',
  '        publication_control: not-applicable',
  '        in_product_notice: absent',
  '        export_visible_marking: absent',
  '        machine_readable_marking: absent',
  '  data_practices:',
  '    publisher_direct_external_network: false',
  '    telemetry: []',
  '    third_party_account: none',
  '    user_content_sharing: none',
  '    commercial_features: []',
  '    sensitive_data_categories: []',
  '  high_impact_decision_uses: []',
  '',
].join('\n');

function declareSafetyProfile(root, yamlBlock = SAFETY_PROFILE_YAML) {
  const manifest = path.join(root, 'nimi.app.yaml');
  writeFileSync(manifest, `${readFileSync(manifest, 'utf8')}${yamlBlock}`);
}

test('chat handoff requires explicit receiver access and survives Native packaging', async t => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'nimi.app.yaml');
  const source = readFileSync(manifest, 'utf8') + '\naccepts_partner_chat: true\n';
  writeFileSync(manifest, source.replace('app_access: []', 'app_access: [agent.local, app.activity]'));
  assert.throws(() => readAppInfo(root, 'windows-x86_64'), /agent\.companion/);
  writeFileSync(manifest, source.replace('app_access: []', 'app_access: [agent.local, agent.companion, app.activity]'));
  const packed = await packAppTarget(root, { target: 'windows-x86_64' });
  const entries = readNimiAppArchive(readFileSync(packed.artifactPath));
  const info = JSON.parse(entries.get('app-info.json').bytes.toString('utf8'));
  assert.equal(parseYaml(entries.get('nimi.app.yaml').bytes.toString('utf8')).accepts_partner_chat, true);
  assert.equal(info.accepts_partner_chat, true);
  assert.equal(info.accepts_pc_work_handoff, undefined);
  assert.throws(() => validateAppInfo({ ...info, ai_slots: undefined }), /ai_slots/);
  for (const author of [null, false, 0]) {
    assert.throws(() => validateAppInfo({ ...info, author }), /author/);
  }
  assert.throws(() => validateAppInfo({ ...info, remote_access: {} }), /remote_access.mode/);
  assert.throws(() => validateAppInfo({ ...info, accepts_partner_chat: 'true' }), /boolean/);
});

test('PC work handoff receivers require PC Body access and ship the same declaration in both package documents', async t => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifestPath = path.join(root, 'nimi.app.yaml');
  const source = readFileSync(manifestPath, 'utf8');
  assert.equal(readAppInfo(root, 'windows-x86_64').accepts_pc_work_handoff, undefined);
  writeFileSync(manifestPath, source + '\naccepts_pc_work_handoff: true\n');
  assert.throws(() => readAppInfo(root, 'windows-x86_64'), /agent\.body\.pc/);
  writeFileSync(manifestPath, source.replace('app_access: []', 'app_access: [agent.body.pc]') + '\naccepts_pc_work_handoff: true\n');
  const packed = await packAppTarget(root, { target: 'windows-x86_64' });
  const entries = readNimiAppArchive(readFileSync(packed.artifactPath));
  const declaration = parseYaml(entries.get('nimi.app.yaml').bytes.toString('utf8'));
  const info = JSON.parse(entries.get('app-info.json').bytes.toString('utf8'));
  assert.equal(declaration.accepts_pc_work_handoff, true);
  assert.equal(info.accepts_pc_work_handoff, true);
  assert.throws(() => validateAppInfo({ ...info, accepts_pc_work_handoff: 'true' }), /must be a boolean/);
  assert.throws(() => validateAppInfo({ ...info, app_access: [] }), /agent\.body\.pc/);
  assert.throws(() => validateAppInfo({ ...info, carriers: ['web'] }), /installable Desktop carrier/);
});

test('an undeclared safety_profile stays absent from info, declaration and sidecar rather than becoming an empty risk list', async () => {
  const root = fixture();
  try {
    const info = readAppInfo(root, 'windows-x86_64');
    assert.equal(Object.hasOwn(info, 'safety_profile'), false);
    const packed = await packAppTarget(root, { target: 'windows-x86_64' });
    const entries = readNimiAppArchive(readFileSync(packed.artifactPath));
    assert.equal(Object.hasOwn(JSON.parse(entries.get('app-info.json').bytes.toString('utf8')), 'safety_profile'), false);
    assert.doesNotMatch(entries.get('nimi.app.yaml').bytes.toString('utf8'), /safety_profile/u);
    assert.equal((await aggregateAppTargetCandidates(root)).targets.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a declared safety_profile is projected one way into info, archive declaration and exact sidecar with tool-owned order', async () => {
  const root = fixture();
  try {
    const before = await packAppTarget(root, { target: 'windows-x86_64' });
    declareSafetyProfile(root);
    const info = readAppInfo(root, 'windows-x86_64');
    assert.deepEqual(info.safety_profile.content_descriptors, ['sexual-content', 'violence'], 'vocabulary order, not author order');
    assert.deepEqual(info.safety_profile.ai.outputs.map((entry) => entry.modality), ['text', 'image']);
    assert.equal(info.safety_profile.ai.outputs[1].export_visible_marking, 'absent', 'absent marking is preserved as a fact');
    const packed = await packAppTarget(root, { target: 'windows-x86_64' });
    assert.notEqual(packed.sha256, before.sha256);
    const entries = readNimiAppArchive(readFileSync(packed.artifactPath));
    const sidecar = JSON.parse(readFileSync(packed.appInfoPath, 'utf8'));
    assert.deepEqual(sidecar.safety_profile, info.safety_profile);
    assert.deepEqual(JSON.parse(entries.get('app-info.json').bytes.toString('utf8')).safety_profile, info.safety_profile);
    const declaration = parseYaml(entries.get('nimi.app.yaml').bytes.toString('utf8'));
    assert.deepEqual(declaration.safety_profile, info.safety_profile);
    assert.deepEqual(Object.keys(declaration).sort(), [
      'access_mode',
      'ai_slots',
      'app_access',
      'app_id',
      'capability_contract_refs',
      'carriers',
      'display_name',
      'locales',
      'safety_profile',
      'schema_version',
      'storage_policy',
      'surface_tone',
      'version',
    ]);
    const aggregate = await aggregateAppTargetCandidates(root);
    assert.equal(aggregate.targets[0].sha256, packed.sha256);
    // The business payload and every other App file are untouched by the declaration.
    assert.deepEqual(entries.get('payload/example-app.exe').bytes, Buffer.from([0, 1, 2, 3, 4]));
    // A hand-edited sidecar with a non-canonical or unknown declaration key is rejected at aggregate.
    const tampered = { ...sidecar, safety_profile: { ...sidecar.safety_profile, intended_audience: 'adult' } };
    writeFileSync(packed.appInfoPath, `${JSON.stringify(tampered, null, 2)}\n`);
    await assert.rejects(() => aggregateAppTargetCandidates(root), /App info changed or differs from archive/u);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an invalid declaration names the field and does not block dev-only inputs, while unknown info keys are rejected', async () => {
  const root = fixture();
  try {
    declareSafetyProfile(root, SAFETY_PROFILE_YAML.replace('intended_audience: general', 'intended_audience: everyone'));
    assert.throws(() => readAppInfo(root, 'windows-x86_64'), /safety_profile\.intended_audience must be one of children, general, teen, adult/u);
    await assert.rejects(() => packAppTarget(root, { target: 'windows-x86_64' }), /safety_profile\.intended_audience/u);
    const manifest = path.join(root, 'nimi.app.yaml');
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('intended_audience: everyone', 'intended_audience: general').replace('  high_impact_decision_uses: []\n', '  high_impact_decision_uses: []\n  certified_safe: true\n'));
    assert.throws(() => readAppInfo(root, 'windows-x86_64'), /safety_profile\.certified_safe is not a supported safety_profile field/u);
    // A voice capability in ai_slots never implies an audio output entry.
    writeFileSync(manifest, readFileSync(manifest, 'utf8')
      .replace('  certified_safe: true\n', '')
      .replace('ai_slots: []', 'ai_slots:\n  - slot_id: voice\n    capability_contract: voice.create'));
    const info = readAppInfo(root, 'windows-x86_64');
    assert.deepEqual(info.capability_contract_refs, ['voice.create']);
    assert.deepEqual(info.safety_profile.ai.outputs.map((entry) => entry.modality), ['text', 'image']);
    assert.deepEqual(info.safety_profile.ai.risk_features, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the info document rejects unsupported top-level keys and a non-canonical declaration copy', () => {
  const root = fixture();
  try {
    declareSafetyProfile(root);
    const info = readAppInfo(root, 'windows-x86_64');
    assert.throws(() => validateAppInfo({ ...info, safety_score: 1 }), /App info contains unsupported field: safety_score/u);
    const reordered = { ...info, safety_profile: { intended_audience: 'general', ...info.safety_profile } };
    assert.throws(() => validateAppInfo(reordered), /safety_profile is not canonical/u);
    assert.deepEqual(validateAppInfo(info), info);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('desktop display declarations are closed, distinct from PC work and bound to both package documents', async t => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'nimi.app.yaml');
  const source = readFileSync(manifest, 'utf8');
  const receiver = source.replace('app_access: []', 'app_access: [agent.embodiment]');
  for (const invalid of [source + '\nembodiment_formats: [self]', receiver, receiver + '\nembodiment_formats: [vrma]',
    receiver + '\nembodiment_formats: [vrm, vrm]', receiver + '\nembodiment_formats: [unknown]']) {
    writeFileSync(manifest, invalid);
    assert.throws(() => readAppInfo(root, 'windows-x86_64'), /embodiment_formats/);
  }
  writeFileSync(manifest, receiver + '\nembodiment_formats: [self, vrm, vrma, glb]\n');
  const packed = await packAppTarget(root, { target: 'windows-x86_64' });
  const entries = readNimiAppArchive(readFileSync(packed.artifactPath));
  const declaration = parseYaml(entries.get('nimi.app.yaml').bytes.toString('utf8'));
  const info = JSON.parse(entries.get('app-info.json').bytes.toString('utf8'));
  assert.deepEqual(info.embodiment_formats, ['self', 'vrm', 'vrma', 'glb']);
  assert.deepEqual(info.embodiment_formats, declaration.embodiment_formats);
  assert.deepEqual(info.app_access, ['agent.embodiment']);
  assert.equal(info.accepts_pc_work_handoff, undefined);
  assert.throws(() => validateAppInfo({ ...info, app_access: ['agent.local'] }), /agent\.embodiment/);
});

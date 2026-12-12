import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { stageReleaseTree } from './release-source-maps.mjs';

export const MACOS_MINIMUM_OS_VERSION = '26.0';
const MACOS_VERSION_PATTERN = /^\d+\.\d+(?:\.\d+)?$/u;

function requireMacOSVersion(value, label = 'macOS version') {
  if (typeof value !== 'string' || !MACOS_VERSION_PATTERN.test(value)) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

function compareMacOSVersions(left, right) {
  const leftParts = requireMacOSVersion(left).split('.').map(Number);
  const rightParts = requireMacOSVersion(right).split('.').map(Number);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function withMacOSMinVersionFlag(existing, minimumMacOSVersion) {
  const filtered = typeof existing === 'string' && existing.trim()
    ? existing.trim().split(/\s+/u).filter((token) => !/^-mmacosx?-version-min=/u.test(token))
    : [];
  const base = filtered.length > 0 ? filtered : ['-O2', '-g'];
  return [...base, `-mmacosx-version-min=${minimumMacOSVersion}`].join(' ');
}

export function macOSReleaseCompileEnvironment({
  release,
  baseEnv = process.env,
  minimumMacOSVersion = MACOS_MINIMUM_OS_VERSION,
} = {}) {
  const deploymentTarget = requireMacOSVersion(minimumMacOSVersion, 'macOS deployment target');
  const env = { ...baseEnv, MACOSX_DEPLOYMENT_TARGET: deploymentTarget };
  delete env.NIMI_MACOS_TEAM_ID;
  if (release) {
    env.NIMI_MACOS_TEAM_ID = release.teamId;
  }
  return env;
}

// Go's build cache does not key on MACOSX_DEPLOYMENT_TARGET alone; passing
// -mmacosx-version-min via CGO_CFLAGS/CGO_CXXFLAGS/CGO_LDFLAGS prevents cached
// host-SDK objects (e.g. macOS 27.2) from leaking into a 26.0 release link.
export function macOSReleaseGoCompileEnvironment({
  release,
  baseEnv = process.env,
  minimumMacOSVersion = MACOS_MINIMUM_OS_VERSION,
} = {}) {
  const deploymentTarget = requireMacOSVersion(minimumMacOSVersion, 'macOS deployment target');
  const env = macOSReleaseCompileEnvironment({ release, baseEnv, minimumMacOSVersion: deploymentTarget });
  return {
    ...env,
    CGO_CFLAGS: withMacOSMinVersionFlag(env.CGO_CFLAGS, deploymentTarget),
    CGO_CXXFLAGS: withMacOSMinVersionFlag(env.CGO_CXXFLAGS, deploymentTarget),
    CGO_ENABLED: '1',
    CGO_LDFLAGS: withMacOSMinVersionFlag(env.CGO_LDFLAGS, deploymentTarget),
    GOARCH: 'arm64',
    GOOS: 'darwin',
  };
}

export function parseMacOSMachOMinOS(otoolOutput) {
  const blocks = String(otoolOutput || '').split(/^Load command \d+\s*$/mu).slice(1);
  const versions = [];
  for (const block of blocks) {
    const command = /^\s*cmd\s+(\S+)\s*$/mu.exec(block)?.[1];
    if (command === 'LC_BUILD_VERSION') {
      const platform = /^\s*platform\s+(\S+)\s*$/mu.exec(block)?.[1];
      const minos = /^\s*minos\s+(\S+)\s*$/mu.exec(block)?.[1];
      if ((platform === '1' || platform === 'MACOS') && minos && MACOS_VERSION_PATTERN.test(minos)) {
        versions.push(minos);
      }
    } else if (command === 'LC_VERSION_MIN_MACOSX') {
      const version = /^\s*version\s+(\S+)\s*$/mu.exec(block)?.[1];
      if (version && MACOS_VERSION_PATTERN.test(version)) {
        versions.push(version);
      }
    }
  }
  if (versions.length !== 1) {
    throw new Error('macOS Mach-O minimum OS version is missing or ambiguous');
  }
  return versions[0];
}

export function verifyMacOSMachOMinOS(
  executable,
  expectedMaxMinOS = MACOS_MINIMUM_OS_VERSION,
  { exact = false, runCommand = runReleaseCommand } = {},
) {
  const limit = requireMacOSVersion(expectedMaxMinOS, 'macOS minimum OS version');
  const output = runCommand('/usr/bin/otool', ['-arch', 'all', '-l', executable]).stdout;
  const actual = parseMacOSMachOMinOS(output);
  const comparison = compareMacOSVersions(actual, limit);
  if (exact ? comparison !== 0 : comparison > 0) {
    throw new Error(
      `macOS Mach-O ${path.basename(executable)} minos ${actual} does not satisfy ${exact ? 'exact' : 'maximum'} ${limit}`,
    );
  }
  return actual;
}

// Called while the existing workspace build lock is held. Packaging and
// signing subsequently read only this transaction's built inputs.
export async function stageMacOSBuiltInputs({ sourceRoot, desktopRoot, avatarRoot, zhiyuRoot, nativeRoot, supervisorPath, debugRoot }) {
  const desktopSource = path.join(sourceRoot, 'desktop-app');
  const nativeSource = path.join(sourceRoot, 'native-carrier');
  const hostBuild = path.join(sourceRoot, 'local-app-host-build');
  await Promise.all(['dist-electron', 'avatar', 'zhiyu'].map(name => mkdir(path.join(desktopSource, name), { recursive: true })));
  await mkdir(nativeSource, { recursive: true });
  await mkdir(hostBuild, { recursive: true });
  await Promise.all([
    cp(supervisorPath, path.join(sourceRoot, 'nimi-app-supervisor')),
    ...['managed-web-carrier-runtime.js', 'managed-web-preload.cjs', 'nimi-app-shell.js', 'nimi-agent-center.js', 'nimi-app-shell.meta.json'].map(name => (
      cp(path.join(desktopRoot, 'dist-electron', name), path.join(hostBuild, name))
    )),
    stageReleaseTree(path.join(desktopRoot, 'dist'), path.join(desktopSource, 'dist'), path.join(debugRoot, 'dist')),
    stageReleaseTree(path.join(avatarRoot, 'dist'), path.join(desktopSource, 'avatar', 'dist'), path.join(debugRoot, 'avatar', 'dist')),
    stageReleaseTree(path.join(zhiyuRoot, 'dist'), path.join(desktopSource, 'zhiyu', 'dist'), path.join(debugRoot, 'zhiyu', 'dist')),
    cp(path.join(avatarRoot, 'NIMI_APP.md'), path.join(desktopSource, 'avatar', 'NIMI_APP.md')),
    cp(path.join(zhiyuRoot, 'NIMI_APP.md'), path.join(desktopSource, 'zhiyu', 'NIMI_APP.md')),
    cp(path.join(desktopRoot, 'assets'), path.join(desktopSource, 'assets'), { recursive: true, force: false }),
    ...['main.js', 'preload.cjs', 'system-entry-preload.cjs', 'zhiyu-preload.cjs'].map((name) => (
      cp(path.join(desktopRoot, 'dist-electron', name), path.join(desktopSource, 'dist-electron', name), { force: false })
    )),
    ...['index.cjs', 'nimi_shell_protected_local.node', 'package.json'].map((name) => (
      cp(path.join(nativeRoot, name), path.join(nativeSource, name), { force: false })
    )),
  ]);
}

const FORBIDDEN_ENTITLEMENTS = new Set([
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.debugger',
  'com.apple.security.cs.disable-library-validation',
  'com.apple.security.get-task-allow',
]);

// @nimi-authority: rule.nimi.runtime.service-operations.r067
// This is a build input, sealed into both Home and Runtime before signing.
// Keep the accepted endpoints to the public service and local acceptance target.
export function macOSReleaseRealmBaseURL(value = 'https://realm.nimi.ai') {
  if (!['https://realm.nimi.ai', 'http://127.0.0.1:3002'].includes(value)) {
    throw new Error('NIMI_MACOS_RELEASE_REALM_URL must be https://realm.nimi.ai or http://127.0.0.1:3002');
  }
  return value;
}

export function macOSPublicProductRelease(realmOrigin) {
  return macOSReleaseRealmBaseURL(realmOrigin)==='https://realm.nimi.ai';
}
export function requireMacOSProductUpdateTrust(realmOrigin, publicKey) {
  if(macOSPublicProductRelease(realmOrigin) && !publicKey) throw new Error('UPDATE_TRUST_NOT_CONFIGURED');
}

// Home initiates microphone capture; Chromium's AudioService runs in the
// ordinary utility Helper. Renderer/GPU/Plugin helpers and Runtime do not
// receive the audio entitlement merely because they are nested code.
export function macOSLocalAppCaptureRole(appPath, candidate) {
  const name = 'Nimi Local App Host';
  const bundle = `${name}.app`;
  const host = path.basename(appPath) === bundle ? appPath : path.join(appPath, 'Contents', 'Frameworks', bundle);
  const relative = path.relative(host, candidate).split(path.sep).join('/');
  return relative === '' || relative === `Contents/MacOS/${name}`
    || relative === `Contents/Frameworks/${name} Helper.app`
    || relative === `Contents/Frameworks/${name} Helper.app/Contents/MacOS/${name} Helper`;
}

export function macOSAudioCaptureRole(appPath, candidate) {
  if (path.basename(appPath) !== 'Nimi.app') return false;
  const relative = path.relative(appPath, candidate).split(path.sep).join('/');
  return relative === '' || relative === 'Contents/MacOS/Nimi'
    || relative === 'Contents/Frameworks/Nimi Helper.app'
    || relative === 'Contents/Frameworks/Nimi Helper.app/Contents/MacOS/Nimi Helper';
}

export function isMacOSMachO(candidate) {
  const descriptor = openSync(candidate, 'r');
  const header = Buffer.alloc(4);
  try {
    return readSync(descriptor, header, 0, 4, 0) === 4
      && ['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(header.toString('hex'));
  } finally { closeSync(descriptor); }
}

export function runReleaseCommand(command, args, options = {}) {
  const ticketRetryDelays = [5000, 15000, 30000];
  for (let attempt = 0; ; attempt += 1) {
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      encoding: 'utf8',
      env: options.env ?? process.env,
      maxBuffer: 16 * 1024 * 1024,
      stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    if (result.error || result.status !== 0) {
      const output = `${result.stderr || ''}\n${result.stdout || ''}`;
      // Both ticket attachment and validation can contact Apple. Retry only
      // their explicit connection-loss result; successful validation remains
      // mandatory, and signature/TLS/policy refusals still fail immediately.
      if (!result.error && command === '/usr/bin/xcrun'
        && args[0] === 'stapler' && ['staple', 'validate'].includes(args[1]) && result.status === 68
        && /Error Domain=NSURLErrorDomain Code=-1005\b/u.test(output)
        && attempt < ticketRetryDelays.length) {
        const delay = ticketRetryDelays[attempt];
        process.stderr.write(`Apple ticket ${args[1]} connection lost; retry ${attempt + 1}/${ticketRetryDelays.length} in ${delay / 1000}s.\n`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
        continue;
      }
      const diagnostic = boundedDiagnostic(output);
      throw new Error(`${path.basename(command)} failed with status ${result.status ?? 'unavailable'}${diagnostic ? `: ${diagnostic}` : ''}`, {
        cause: result.error,
      });
    }
    return Object.freeze({ stdout: String(result.stdout || ''), stderr: String(result.stderr || '') });
  }
}

export function verifySignedMacOSCode(executable, expectedIdentifier, expectedTeamId) {
  runReleaseCommand('/usr/bin/codesign', ['--verify', '--strict', '--verbose=4', executable]);
  const detail = runReleaseCommand('/usr/bin/codesign', [
    '--display', '--verbose=4', executable,
  ]);
  const output = `${detail.stdout}\n${detail.stderr}`;
  const signingIdentifier = exactLine(output, 'Identifier');
  const teamId = exactLine(output, 'TeamIdentifier');
  if (signingIdentifier !== expectedIdentifier || teamId !== expectedTeamId
    || !/flags=0x[0-9a-f]+\([^\n)]*runtime[^\n)]*\)/iu.test(output)
    || !/^Authority=Developer ID Application:/mu.test(output)
    || !/^Timestamp=/mu.test(output)) {
    throw new Error(`signed macOS role ${expectedIdentifier} does not satisfy the production code policy`);
  }
  const architectures = runReleaseCommand('/usr/bin/lipo', ['-archs', executable]).stdout.trim().split(/\s+/u);
  if (architectures.length !== 1 || architectures[0] !== 'arm64') {
    throw new Error(`signed macOS role ${expectedIdentifier} is not exact native arm64`);
  }
  verifyMacOSMachOMinOS(executable, MACOS_MINIMUM_OS_VERSION);
}

export function verifySignedMacOSApplication(appPath, roleExecutables) {
  runReleaseCommand('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=4', appPath]);
  runReleaseCommand('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', appPath]);
  runReleaseCommand('/usr/bin/xcrun', ['stapler', 'validate', appPath]);
  for (const executable of roleExecutables) {
    const architectures = runReleaseCommand('/usr/bin/lipo', ['-archs', executable]).stdout.trim().split(/\s+/u).sort();
    if (architectures.length !== 1 || architectures[0] !== 'arm64') {
      throw new Error(`macOS release role is not native arm64: ${path.basename(executable)}`);
    }
  }
  auditMacOSEntitlements(appPath);
}

export function verifySignedMacOSInstaller(pkgPath) {
  const signature = runReleaseCommand('/usr/sbin/pkgutil', ['--check-signature', pkgPath]);
  if (!/Developer ID Installer:/u.test(`${signature.stdout}\n${signature.stderr}`)) {
    throw new Error('macOS installer is not signed by Developer ID Installer');
  }
  runReleaseCommand('/usr/sbin/spctl', ['--assess', '--type', 'install', '--verbose=4', pkgPath]);
  runReleaseCommand('/usr/bin/xcrun', ['stapler', 'validate', pkgPath]);
}

export function requireMacOSSigningIdentity(identity) {
  const result = runReleaseCommand('/usr/bin/security', ['find-identity', '-v']);
  const matches = `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/u)
    .filter((line) => line.includes(`"${identity}"`));
  if (matches.length !== 1) throw new Error('required macOS application signing identity is unavailable or ambiguous');
}

function auditMacOSEntitlements(appPath) {
  const codeFiles = collectCodeFiles(appPath);
  if (codeFiles.length === 0) throw new Error('signed macOS application contains no inspectable code');
  for (const file of codeFiles) {
    const result = runReleaseCommand('/usr/bin/codesign', ['--display', '--entitlements', ':-', file]);
    const output = `${result.stdout}\n${result.stderr}`;
    const keys = [...output.matchAll(/<key>([^<]+)<\/key>/gu)].map((match) => match[1]);
    if (keys.some((key) => FORBIDDEN_ENTITLEMENTS.has(key))) {
      throw new Error(`forbidden macOS entitlement on ${path.basename(file)}`);
    }
    const unexpected = keys.filter((key) => key !== 'com.apple.security.cs.allow-jit'
      && !(key === 'com.apple.security.device.audio-input' && macOSAudioCaptureRole(appPath, file))
      && !(['com.apple.security.device.camera', 'com.apple.security.device.audio-input'].includes(key)
        && macOSLocalAppCaptureRole(appPath, file)));
    if (unexpected.length > 0) throw new Error(`unadmitted macOS entitlement on ${path.basename(file)}`);
  }
}

function collectCodeFiles(root) {
  const result = [];
  const visit = (candidate) => {
    const metadata = statSync(candidate, { throwIfNoEntry: false });
    if (!metadata) return;
    if (metadata.isDirectory()) {
      for (const entry of readdirSync(candidate).sort()) visit(path.join(candidate, entry));
      return;
    }
    if (!metadata.isFile()) return;
    if ((metadata.mode & 0o111) === 0 && !/\.(?:dylib|node)$/u.test(candidate)) return;
    if (isMacOSMachO(candidate)) result.push(candidate);
  };
  visit(root);
  return result;
}

function exactLine(output, label) {
  const matches = [...output.matchAll(new RegExp(`^${label}=([^\\r\\n]+)$`, 'gmu'))];
  if (matches.length !== 1 || !matches[0][1]) throw new Error(`codesign ${label} is missing or ambiguous`);
  return matches[0][1].trim();
}

function boundedDiagnostic(value) {
  return String(value)
    .replaceAll(/[\r\n\t]+/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .slice(0, 500);
}

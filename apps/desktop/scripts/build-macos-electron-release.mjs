#!/usr/bin/env node
import {
  cp,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { hashProductFile } from '../../../scripts/lib/product-update-manifest.mjs';
import { buildMacOSProductUpdater } from './build-macos-product-updater.mjs';
import { registryLinkerFlag } from '../../../scripts/lib/runtime-registry-key.mjs';
import { PRODUCT_UPDATE_POLICY } from '../../../config/product-update-policy.mjs';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sign } from '@electron/osx-sign';
import { packager } from '@electron/packager';
import { listPackage } from '@electron/asar';
import { build as esbuild } from 'esbuild';
import { assertNoCompilerSourceMaps, assertReleaseDebugSeparation, preserveReleaseSourceMaps, stageReleaseTree } from './lib/release-source-maps.mjs';

import { flipElectronFuses, HOME_MACOS_FUSES, requireElectronFuses } from '../../../scripts/lib/electron-fuses.mjs';
import { withSdkDistLock } from '../../../scripts/lib/sdk-dist-lock.mjs';
import {
  MACOS_MINIMUM_OS_VERSION,
  macOSReleaseCompileEnvironment,
  macOSReleaseGoCompileEnvironment,
  requireMacOSSigningIdentity,
  macOSReleaseRealmBaseURL,
  macOSPublicProductRelease,
  requireMacOSProductUpdateTrust,
  macOSAudioCaptureRole,
  macOSLocalAppCaptureRole,
  isMacOSMachO,
  runReleaseCommand,
  verifyMacOSMachOMinOS,
  verifySignedMacOSCode,
  verifySignedMacOSApplication,
  verifySignedMacOSInstaller,
  stageMacOSBuiltInputs,
} from './lib/macos-release-process.mjs';
import {
  MACOS_SDCPP_VIDEO_LIBRARY,
  MACOS_SDCPP_VIDEO_LICENSES,
  prepareMacOSSDCPPVideoLibrary,
  verifyBundledMacOSSDCPPVideoLibrary,
} from './lib/macos-sdcpp-video-library.mjs';
import {
  MACOS_ONNXRUNTIME_LIBRARY,
  MACOS_ONNXRUNTIME_LICENSES,
  prepareMacOSONNXRuntimeLibrary,
  MACOS_ONNXRUNTIME_SIGNING_IDENTIFIER,
} from './lib/macos-onnxruntime-library.mjs';
import {
  MACOS_SHERPA_DIRECTORY,
  MACOS_SHERPA_LICENSES,
  MACOS_SHERPA_ORT_SIGNING_IDENTIFIER,
  MACOS_SHERPA_PAIRED_ORT_LIBRARY,
  MACOS_SHERPA_PRIMARY_LIBRARY,
  MACOS_SHERPA_SIGNING_IDENTIFIER,
  macOSSherpaSigningIdentifierForCandidate,
  prepareMacOSSherpaLibrary,
} from './lib/macos-sherpa-library.mjs';

const requireFromScript = createRequire(import.meta.url);
const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptRoot, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const minimumMacOSVersion = MACOS_MINIMUM_OS_VERSION;
const localRoot = path.join(repoRoot, '.nimi', 'local');
const layoutOnly = process.argv.includes('--layout-only');
const production = process.argv.includes('--production');
if ([layoutOnly, production].filter(Boolean).length !== 1
  || process.argv.slice(2).some((value) => !['--layout-only', '--production'].includes(value))) {
  throw new Error('select exactly one macOS build mode: --production or --layout-only');
}
const selectedRealm = production ? macOSReleaseRealmBaseURL(process.env.NIMI_MACOS_RELEASE_REALM_URL) : undefined;
if (production) requireMacOSProductUpdateTrust(selectedRealm,PRODUCT_UPDATE_POLICY.publicKey);
const publicProductRelease = production && macOSPublicProductRelease(selectedRealm);
const registryFlag = registryLinkerFlag(process.env, { required: publicProductRelease });
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('macOS Electron release must be built natively on Apple Silicon');
}
// The Installer makes the bundle root-owned. Keep its installed resources
// readable by Home and the Runtime service, independently of the caller's umask.
if (production) process.umask(0o022);
const desktopPackage = JSON.parse(await readFile(path.join(desktopRoot, 'package.json'), 'utf8'));
const electronPackage = JSON.parse(await readFile(path.join(desktopRoot, 'node_modules', 'electron', 'package.json'), 'utf8'));
const version = exactVersion(desktopPackage.version);
const buildVersion = String(Math.floor(Date.now() / 1000));
const electronVersion = exactVersion(electronPackage.version);
const release = layoutOnly ? undefined : readMacOSProductionInputs(process.env);
const sourceRevision = runReleaseCommand('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).stdout.trim();
const dirtyInput = runReleaseCommand('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: repoRoot }).stdout.split('\n').filter(Boolean);
if (publicProductRelease && dirtyInput.length) throw new Error('UPDATE_SOURCE_NOT_RELEASEABLE');
if (production && release.teamId !== PRODUCT_UPDATE_POLICY.macOSTeamId) throw new Error('UPDATE_RELEASE_POLICY_MISMATCH');
const outputName = layoutOnly ? `layout-${Date.now()}` : release.releaseId;
const outputRoot = resolveOutputRoot(process.env.NIMI_MACOS_RELEASE_OUTPUT, outputName);
assertReleaseDebugSeparation(outputRoot, path.join(localRoot, 'debug-symbols'));
await assertAbsent(outputRoot);
await mkdir(localRoot, { recursive: true, mode: 0o700 });
const transactionRoot = await mkdtemp(path.join(localRoot, '.macos-electron-release-'));

let completed = false;
try {
  const sourceRoot = path.join(transactionRoot, 'sources');
  const packageRoot = path.join(transactionRoot, 'packages');
  const electronZipRoot = path.join(transactionRoot, 'electron-zip');
  const candidateRoot = path.join(transactionRoot, 'candidate-output');
  await Promise.all([
    mkdir(sourceRoot, { recursive: true }),
    mkdir(packageRoot, { recursive: true }),
    mkdir(electronZipRoot, { recursive: true }),
    mkdir(candidateRoot, { recursive: true, mode: 0o700 }),
  ]);

  let videoLibrary;
  let ortLibrary;
  let sherpaLibrary;
  let mlxBundle;
  if (release) {
    requireMacOSSigningIdentity(release.applicationIdentity);
    requireMacOSSigningIdentity(release.installerIdentity);
    videoLibrary = await prepareMacOSSDCPPVideoLibrary({
      registryPath: path.join(repoRoot, 'config', 'runtime-managed-image-backend-packages.yaml'),
      directory: path.join(sourceRoot, 'sdcpp-video'),
      release,
    });
    ortLibrary = await prepareMacOSONNXRuntimeLibrary({
      directory: path.join(sourceRoot, 'onnxruntime'),
    });
    sherpaLibrary = await prepareMacOSSherpaLibrary({
      directory: path.join(sourceRoot, 'sherpa-onnx'),
      repoRoot,
      ortPrepared: ortLibrary,
      minimumMacOSVersion,
    });
    const mlxStage = path.join(sourceRoot, 'mlx');
    runReleaseCommand('/bin/bash', [path.join(repoRoot, 'runtime/native/mlx-runner/scripts/build-macos-arm64.sh'), mlxStage], {
      cwd: repoRoot,
      env: macOSReleaseCompileEnvironment({ release, minimumMacOSVersion }),
      inherit: true,
    });
    const runner = path.join(mlxStage, 'nimi-mlx-runner');
    verifyMacOSMachOMinOS(runner, minimumMacOSVersion, { exact: true });
    const metallib = path.join(mlxStage, 'mlx.metallib');
    mlxBundle = { runner, metallib, metallibSHA256: await hashProductFile(metallib) };
  }
  await withSdkDistLock('macOS Electron release inputs', () => (
    buildReleaseInputs({ release, sourceRoot, videoLibrary, mlxBundle })
  ));
  await prepareElectronZip(electronVersion, electronZipRoot);
  const localHostApp = await packageLocalAppHost({ electronVersion, electronZipRoot, packageRoot, sourceRoot, version });
  assertNoCompilerSourceMaps(listPackage(path.join(localHostApp, 'Contents', 'Resources', 'app.asar'), { isPack: false }));
  await stageNativeCarrier(localHostApp, sourceRoot);
  if (release) {
    await signMacOSApplication(localHostApp, release, { ignore: undefined });
  }

  const desktopApp = await packageDesktop({ electronVersion, electronZipRoot, packageRoot, sourceRoot, version });
  assertNoCompilerSourceMaps(listPackage(path.join(desktopApp, 'Contents', 'Resources', 'app.asar'), { isPack: false }));
  const embeddedLocalHost = path.join(desktopApp, 'Contents', 'Frameworks', 'Nimi Local App Host.app');
  await runDittoCopy(localHostApp, embeddedLocalHost);
  await stageDesktopNativeAssets(desktopApp, sourceRoot);
  const supervisorPath = path.join(desktopApp, 'Contents/Helpers/nimi-app-supervisor');
  await mkdir(path.dirname(supervisorPath), {recursive:true});
  await cp(path.join(sourceRoot, 'nimi-app-supervisor'), supervisorPath);
  await chmod(supervisorPath, 0o755);
  const debugPath = await preserveReleaseSourceMaps({ transactionRoot, localRoot, sourceRevision, target: 'macos-arm64' });
  process.stdout.write(`Private source maps (not release assets): ${debugPath}\n`);

  if (!release) {
    const applicationPath = path.join(candidateRoot, 'Nimi.app');
    await runDittoCopy(desktopApp, applicationPath);
    await requireCandidateFuses(applicationPath);
    await chmod(candidateRoot, 0o700);
    await rename(candidateRoot, outputRoot);
    completed = true;
    process.stdout.write(`macOS Electron output: ${outputRoot}\n`);
  } else {
    const bundledVideoLibrary = path.join(desktopApp, 'Contents', 'Frameworks', MACOS_SDCPP_VIDEO_LIBRARY);
    await cp(videoLibrary.library, bundledVideoLibrary, { force: false, errorOnExist: true });
    const videoLicenses = path.join(desktopApp, 'Contents', 'Resources', 'licenses', 'stable-diffusion.cpp');
    await mkdir(videoLicenses, { recursive: true, mode: 0o755 });
    for (const name of MACOS_SDCPP_VIDEO_LICENSES) {
      await cp(path.join(videoLibrary.licenseDirectory, name), path.join(videoLicenses, name), { force: false, errorOnExist: true });
    }
    const bundledORTLibrary = path.join(desktopApp, 'Contents', 'Frameworks', MACOS_ONNXRUNTIME_LIBRARY);
    await cp(ortLibrary.library, bundledORTLibrary, { force: false, errorOnExist: true });
    const ortLicenses = path.join(desktopApp, 'Contents', 'Resources', 'licenses', 'onnxruntime');
    await mkdir(ortLicenses, { recursive: true, mode: 0o755 });
    for (const name of MACOS_ONNXRUNTIME_LICENSES) {
      await cp(path.join(ortLibrary.licenseDirectory, name), path.join(ortLicenses, name), { force: false, errorOnExist: true });
    }
    const bundledSherpaDir = path.join(desktopApp, 'Contents', 'Frameworks', MACOS_SHERPA_DIRECTORY);
    await mkdir(bundledSherpaDir, { recursive: true, mode: 0o755 });
    const bundledSherpaPrimaryLibrary = path.join(bundledSherpaDir, MACOS_SHERPA_PRIMARY_LIBRARY);
    const bundledSherpaPairedORTLibrary = path.join(bundledSherpaDir, MACOS_SHERPA_PAIRED_ORT_LIBRARY);
    await cp(sherpaLibrary.primaryLibrary, bundledSherpaPrimaryLibrary, { force: false, errorOnExist: true });
    await cp(sherpaLibrary.pairedORTLibrary, bundledSherpaPairedORTLibrary, { force: false, errorOnExist: true });
    const sherpaLicenses = path.join(desktopApp, 'Contents', 'Resources', 'licenses', MACOS_SHERPA_DIRECTORY);
    await mkdir(sherpaLicenses, { recursive: true, mode: 0o755 });
    for (const name of MACOS_SHERPA_LICENSES) {
      await cp(path.join(sherpaLibrary.licenseDirectory, name), path.join(sherpaLicenses, name), { force: false, errorOnExist: true });
    }
    await cp(path.join(repoRoot, 'runtime', 'licenses', 'basic-pitch'),
      path.join(desktopApp, 'Contents', 'Resources', 'licenses', 'basic-pitch'), { recursive: true, force: false, errorOnExist: true });
    const bundledRunner = path.join(desktopApp, 'Contents', 'Helpers', 'nimi-mlx-runner');
    const bundledMetallib = path.join(desktopApp, 'Contents', 'Resources', 'mlx', 'mlx.metallib');
    await mkdir(path.dirname(bundledMetallib), { recursive: true, mode: 0o755 });
    await cp(mlxBundle.runner, bundledRunner, { force: false, errorOnExist: true });
    await cp(mlxBundle.metallib, bundledMetallib, { force: false, errorOnExist: true });
    await stageMLXNotices(path.join(sourceRoot, 'mlx', '.derived-data', 'SourcePackages', 'checkouts'),
      path.join(desktopApp, 'Contents', 'Resources', 'licenses', 'mlx'));
    await signMacOSApplication(desktopApp, release, {
      ignore: (candidate) => candidate === bundledVideoLibrary
        || candidate === embeddedLocalHost || candidate.startsWith(`${embeddedLocalHost}${path.sep}`),
    });
    await verifyBundledMacOSSDCPPVideoLibrary(bundledVideoLibrary, videoLibrary, release.teamId);
    verifySignedMacOSCode(bundledORTLibrary, MACOS_ONNXRUNTIME_SIGNING_IDENTIFIER, release.teamId);
    verifySignedMacOSCode(bundledSherpaPrimaryLibrary, MACOS_SHERPA_SIGNING_IDENTIFIER, release.teamId);
    verifySignedMacOSCode(bundledSherpaPairedORTLibrary, MACOS_SHERPA_ORT_SIGNING_IDENTIFIER, release.teamId);
    verifySignedMacOSCode(bundledRunner, 'ai.nimi.runtime.mlx-runner', release.teamId);

    const productIdentity = {
      releaseId: `nimi/v${version}`, version, sourceRevision,
      components: {
        desktop: { version, sha256: await hashProductFile(path.join(desktopApp, 'Contents', 'Resources', 'app.asar')) },
        runtime: { version, sha256: await hashProductFile(path.join(desktopApp, 'Contents', 'Library', 'LaunchServices', 'nimi-runtime')) },
      },
    };
    await writeFile(path.join(desktopApp, 'Contents', 'Resources', 'nimi-product-identity.json'), `${JSON.stringify(productIdentity)}\n`, { flag: 'wx', mode: 0o644 });
    // Seal the identity without changing the already signed nested binaries.
    runReleaseCommand('/usr/bin/codesign', ['--force', '--sign', release.applicationIdentity, '--timestamp', '--options', 'runtime',
      '--entitlements', path.join(desktopRoot, 'macos', 'entitlements', 'electron-audio.plist'), desktopApp]);
    await requireCandidateFuses(desktopApp, false);
    await notarizeAndStaple(desktopApp, release);
    // The Home submission includes the nested Host and creates its ticket.
    // Both are stapled before pkgbuild, because Runtime verifies these bundles
    // locally. Only the final, rebuilt distribution package is then submitted.
    runReleaseCommand('/usr/bin/xcrun', ['stapler', 'staple', embeddedLocalHost]);
    const rolePaths = resolveRolePaths(desktopApp);
    verifySignedMacOSApplication(desktopApp, Object.values(rolePaths));
    verifySignedMacOSApplication(embeddedLocalHost, [rolePaths.nimi_local_app_host]);
    for (const [role, executable] of Object.entries(rolePaths)) {
      verifySignedMacOSCode(executable, productionSigningIdentifier(role), release.teamId);
    }
    runReleaseCommand('go', [
      'test', '-count=1', '-run', '^TestMacOSNotarizedManagedWebCarrierSeal$',
      '-ldflags', `-X github.com/nimiplatform/nimi/runtime/internal/protectedlocal.MacOSTeamID=${release.teamId}`,
      './internal/protectedlocal',
    ], {
      cwd: path.join(repoRoot, 'runtime'),
      env: {
        ...macOSReleaseGoCompileEnvironment({ release, minimumMacOSVersion }),
        NIMI_TEST_NOTARIZED_LOCAL_APP_HOST: embeddedLocalHost,
      },
      inherit: true,
    });
    const pkgPath = await buildSignedInstaller({
      candidateRoot,
      desktopApp,
      release,
      transactionRoot,
      version,
    });
    await notarizeAndStaple(pkgPath, release);
    verifySignedMacOSInstaller(pkgPath);
    if (publicProductRelease && (runReleaseCommand('git', ['rev-parse','HEAD'], { cwd: repoRoot }).stdout.trim() !== sourceRevision
      || runReleaseCommand('git', ['status','--porcelain','--untracked-files=normal'], { cwd: repoRoot }).stdout.trim())) throw new Error('UPDATE_SOURCE_CHANGED_DURING_BUILD');
    // The signed metadata producer consumes this build's exact final bytes.
    // This is a build sidecar, never a second product version ledger.
    await writeFile(path.join(candidateRoot, 'release-build-identity.json'), `${JSON.stringify({
      schema: 'nimi-product-build/v2', version, target: 'macos-arm64', minimumOsVersion: minimumMacOSVersion, realmOrigin: release.realmBaseURL, sourceRevision, dirtyInput,
      components: productIdentity.components,
      asset: { name: path.basename(pkgPath), size: (await stat(pkgPath)).size, sha256: await hashProductFile(pkgPath) },
    }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(candidateRoot, outputRoot);
    completed = true;
    process.stdout.write(`macOS Electron release output: ${outputRoot}\n`);
  }
} finally {
  if (completed) {
    await rm(transactionRoot, { recursive: true, force: true });
  } else {
    process.stderr.write(`Incomplete macOS release preserved for recovery: ${transactionRoot}\n`);
  }
}

async function stageMLXNotices(checkoutsRoot, destination) {
  const packages = (await readdir(checkoutsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const vendored = ['fmt', 'json', 'metal-cpp', 'mlx', 'mlx-c'].map((name) => path.join('mlx-swift', 'Source', 'Cmlx', name));
  for (const relative of [...packages, ...vendored]) {
    const source = path.join(checkoutsRoot, relative);
    const notices = (await readdir(source, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^(?:license|notice|copying)(?:\.|$)/iu.test(entry.name));
    if (!notices.length) throw new Error(`Missing MLX dependency license in ${relative}`);
    const target = path.join(destination, relative);
    await mkdir(target, { recursive: true, mode: 0o755 });
    for (const notice of notices) {
      await cp(path.join(source, notice.name), path.join(target, notice.name), { force: false, errorOnExist: true });
    }
  }
}

async function buildReleaseInputs({
  release: releaseInput,
  sourceRoot,
  videoLibrary,
  mlxBundle,
}) {
  runReleaseCommand('pnpm', ['--filter', '@nimiplatform/sdk', 'build'], { cwd: repoRoot, inherit: true });
  runReleaseCommand('pnpm', ['--filter', '@nimiplatform/kit', 'build'], { cwd: repoRoot, inherit: true });
  runReleaseCommand('pnpm', ['--filter', '@nimiplatform/app-shell', 'build'], { cwd: repoRoot, inherit: true });
  const rendererRoot = path.join(transactionRoot, 'renderer');
  const nativeRoot = path.join(transactionRoot, 'native-carrier');
  runReleaseCommand('pnpm', ['--dir', desktopRoot, 'run', 'build:renderer', '--outDir', rendererRoot], { cwd: repoRoot, inherit: true });
  runReleaseCommand('pnpm', ['--dir', desktopRoot, 'exec', 'tsc', '-p', 'tsconfig.electron.json', '--noEmit'], { cwd: repoRoot, inherit: true });
  const electronBundleRoot = path.join(transactionRoot, 'electron-bundles');
  runReleaseCommand(process.execPath, [
    path.join(scriptRoot, 'bundle-electron-main.mjs'),
    '--release', electronBundleRoot,
  ], {
    cwd: repoRoot,
    env: { ...process.env, NIMI_MACOS_RELEASE_REALM_URL: releaseInput?.realmBaseURL ?? 'https://realm.nimi.ai' },
    inherit: true,
  });
  runReleaseCommand(process.execPath, [
    path.join(scriptRoot, 'bundle-electron-preload.mjs'),
    '--release', electronBundleRoot,
  ], { cwd: repoRoot, inherit: true });

  const nativeBuildEnvironment = macOSReleaseCompileEnvironment({
    release: releaseInput,
    minimumMacOSVersion,
  });
  runReleaseCommand(process.execPath, [
    path.join(repoRoot, 'kit', 'shell', 'protected-local-node', 'scripts', 'build-darwin-arm64-package.mjs'),
    '--output-dir', nativeRoot,
    ...(releaseInput ? [] : ['--layout-only']),
  ], { cwd: repoRoot, env: nativeBuildEnvironment, inherit: true });

  const supervisorPath = path.join(repoRoot, 'kit', 'shell', 'protected-local-node', 'target', 'release', 'nimi-app-supervisor');
  verifyMacOSMachOMinOS(supervisorPath, minimumMacOSVersion, { exact: true });
  verifyMacOSMachOMinOS(path.join(nativeRoot, 'nimi_shell_protected_local.node'), minimumMacOSVersion, { exact: true });

  const runtimeOutput = path.join(sourceRoot, 'nimi-runtime');
  const goArguments = ['build', '-trimpath', '-buildvcs=true', '-o', runtimeOutput];
  const flags = [`-X main.Version=${version}`];
  if (registryFlag) flags.push(registryFlag);
  if (releaseInput) {
    flags.push(
      `-X github.com/nimiplatform/nimi/runtime/internal/protectedlocal.MacOSTeamID=${releaseInput.teamId}`,
      `-X github.com/nimiplatform/nimi/runtime/internal/entrypoint.macOSProtectedRealmBaseURL=${releaseInput.realmBaseURL}`,
      `-X github.com/nimiplatform/nimi/runtime/internal/managedimagebackend.macOSProductVideoLibrarySHA256=${videoLibrary.librarySHA256}`,
      `-X github.com/nimiplatform/nimi/runtime/internal/managedimagebackend.macOSProductVideoArchiveSHA256=${videoLibrary.archiveSHA256}`,
      `-X github.com/nimiplatform/nimi/runtime/internal/engine.macOSProductMLXMetallibSHA256=${mlxBundle.metallibSHA256}`,
    );
  }
  goArguments.push('-ldflags', flags.join(' '), './cmd/nimi');
  runReleaseCommand('go', goArguments, {
    cwd: path.join(repoRoot, 'runtime'),
    env: macOSReleaseGoCompileEnvironment({ release: releaseInput, minimumMacOSVersion }),
    inherit: true,
  });
  await chmod(runtimeOutput, 0o755);
  verifyMacOSMachOMinOS(runtimeOutput, minimumMacOSVersion, { exact: true });
  const directoryHelper = path.join(sourceRoot, 'nimi-runtime-directory');
  runReleaseCommand('/usr/bin/clang', [
    '-target', `arm64-apple-macosx${minimumMacOSVersion}`, '-O2', '-Wall', '-Wextra', '-Werror',
    path.join(desktopRoot, 'macos', 'runtime-directory.c'), '-o', directoryHelper,
  ], { env: nativeBuildEnvironment });
  verifyMacOSMachOMinOS(directoryHelper, minimumMacOSVersion, { exact: true });
  await stageMacOSBuiltInputs({
    sourceRoot,
    desktopRoot,
    rendererRoot,
    electronBundleRoot,
    debugRoot: path.join(transactionRoot, 'source-maps'),
    nativeRoot,
    supervisorPath,
  });
  const desktopSource = path.join(sourceRoot, 'desktop-app');
  const updaterBinary = await buildMacOSProductUpdater(
    path.join(sourceRoot, 'product-updater'),
    releaseInput?.realmBaseURL,
    { deploymentTarget: minimumMacOSVersion, env: nativeBuildEnvironment },
  );
  verifyMacOSMachOMinOS(updaterBinary, minimumMacOSVersion, { exact: true });
  await stageSharpRuntime(sourceRoot);
  await writeManifest(path.join(desktopSource, 'package.json'), {
    main: 'dist-electron/main.js',
    name: 'nimi-desktop',
    type: 'module',
    version,
  });
}

async function prepareElectronZip(electronVersionValue, electronZipRoot) {
  const electronExecutable = requireFromScript('electron');
  const sourceApp = path.resolve(electronExecutable, '..', '..', '..');
  await requireDirectory(sourceApp);
  const zipPath = path.join(electronZipRoot, `electron-v${electronVersionValue}-darwin-arm64.zip`);
  runReleaseCommand('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', sourceApp, zipPath]);
}

async function packageDesktop(input) {
  const source = path.join(input.sourceRoot, 'desktop-app');
  return packageElectronApplication({
    appBundleId: 'ai.nimi.apps.nimi.desktop',
    appCategoryType: 'public.app-category.social-networking',
    dir: source,
    electronVersion: input.electronVersion,
    electronZipDir: input.electronZipRoot,
    executableName: 'Nimi',
    extraResource: path.join(desktopRoot, 'src', 'shell', 'renderer', 'assets', 'favicon-32x32.png'),
    icon: path.join(desktopRoot, 'assets', 'icon.icns'),
    name: 'Nimi',
    out: path.join(input.packageRoot, 'desktop'),
    version: input.version,
  });
}

async function packageLocalAppHost(input) {
  const source = path.join(input.sourceRoot, 'local-app-host');
  const buildStage = path.join(input.sourceRoot, 'local-app-host-build');
  await mkdir(source, { recursive: true });
  const contractSource = await readFile(path.join(desktopRoot, 'macos', 'local-app-host', 'contract.mjs'), 'utf8');
  await writeFile(path.join(buildStage, 'contract.mjs'), contractSource, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  const mainSource = await readFile(path.join(desktopRoot, 'macos', 'local-app-host', 'main.mjs'), 'utf8');
  const rewrittenMain = mainSource.replace(
    "'../../dist-electron/managed-web-carrier-runtime.js'",
    "'./managed-web-carrier-runtime.js'",
  );
  const entryStage = path.join(buildStage, 'main.mjs');
  await writeFile(entryStage, rewrittenMain, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  const packagedMainPath = path.join(source, 'main.mjs');
  await esbuild({
    entryPoints: [entryStage],
    outfile: packagedMainPath,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    external: ['electron', 'original-fs', 'sharp', '@nimiplatform/kit-protected-local-darwin-arm64'],
    logLevel: 'silent',
  });
  await runReleaseCommand(process.execPath, ['--check', packagedMainPath], { cwd: source });
  await Promise.all(
    ['managed-web-preload.cjs', 'nimi-app-shell.js', 'nimi-agent-center.js', 'nimi-app-shell.meta.json'].map((assetName) =>
      cp(
        path.join(buildStage, assetName),
        path.join(source, assetName),
        { errorOnExist: true, force: false },
      ),
    ),
  );
  await writeManifest(path.join(source, 'package.json'), {
    main: 'main.mjs',
    name: 'nimi-local-app-host',
    type: 'module',
    version: input.version,
  });
  return packageElectronApplication({
    appBundleId: 'ai.nimi.apps.nimi.local-app-host',
    appCategoryType: 'public.app-category.developer-tools',
    dir: source,
    electronVersion: input.electronVersion,
    electronZipDir: input.electronZipRoot,
    executableName: 'Nimi Local App Host',
    icon: path.join(desktopRoot, 'assets', 'icon.icns'),
    name: 'Nimi Local App Host',
    out: path.join(input.packageRoot, 'local-host'),
    version: input.version,
  });
}

async function packageElectronApplication(input) {
  const paths = await packager({
    appBundleId: input.appBundleId,
    appCategoryType: input.appCategoryType,
    appVersion: input.version,
    arch: 'arm64',
    asar: { unpack: '**/*.{node,dylib}' },
    // Fuses are part of the binary the signature seals, so they are set on the
    // extracted Electron before anything is signed.
    afterExtract: [async ({ buildPath }) => {
      await flipElectronFuses(path.join(buildPath, 'Electron.app'), HOME_MACOS_FUSES, { resetAdHocDarwinSignature: true });
    }],
    buildVersion,
    dir: input.dir,
    electronVersion: input.electronVersion,
    electronZipDir: input.electronZipDir,
    executableName: input.executableName,
    extraResource: input.extraResource,
    extendInfo: { LSMinimumSystemVersion: minimumMacOSVersion, NSHighResolutionCapable: true },
    icon: input.icon,
    name: input.name,
    out: input.out,
    overwrite: false,
    platform: 'darwin',
    prune: false,
    quiet: true,
  });
  if (!Array.isArray(paths) || paths.length !== 1) throw new Error('Electron packager returned an ambiguous macOS application');
  const appPath = path.join(paths[0], `${input.name}.app`);
  await requireDirectory(appPath);
  await requireElectronFuses(appPath, HOME_MACOS_FUSES);
  hardenElectronInfoPlist(appPath);
  return appPath;
}

async function stageSharpRuntime(sourceRoot) {
  const sharpRoot = await realpath(path.join(desktopRoot, 'node_modules', 'sharp'));
  const sharpNodeModules = path.dirname(sharpRoot);
  const packages = [
    ['sharp', sharpRoot],
    ['detect-libc', await realpath(path.join(sharpNodeModules, 'detect-libc'))],
    ['semver', await realpath(path.join(sharpNodeModules, 'semver'))],
    ['@img/colour', await realpath(path.join(sharpNodeModules, '@img', 'colour'))],
    ['@img/sharp-darwin-arm64', await realpath(path.join(sharpNodeModules, '@img', 'sharp-darwin-arm64'))],
    ['@img/sharp-libvips-darwin-arm64', await realpath(path.join(sharpNodeModules, '@img', 'sharp-libvips-darwin-arm64'))],
  ];
  for (const [packageName, source] of packages) {
    const relative = path.join('node_modules', ...packageName.split('/'));
    const destination = path.join(sourceRoot, 'desktop-app', relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await stageReleaseTree(source, destination, path.join(transactionRoot, 'source-maps', relative), { dereference: true });
    await cp(destination, path.join(sourceRoot, 'local-app-host', relative), { recursive: true });
  }
}

function hardenElectronInfoPlist(appPath) {
  const infoPlist = path.join(appPath, 'Contents', 'Info.plist');
  for (const key of [
    'NSAudioCaptureUsageDescription',
    'NSBluetoothAlwaysUsageDescription',
    'NSBluetoothPeripheralUsageDescription',
    'NSCameraUsageDescription',
  ]) {
    runReleaseCommand('/usr/bin/plutil', ['-remove', key, infoPlist]);
  }
  if (macOSLocalAppCaptureRole(appPath, appPath)) {
    runReleaseCommand('/usr/bin/plutil', [
      '-replace', 'NSCameraUsageDescription', '-string',
      'Nimi uses the camera when you allow the current App to capture video.', infoPlist,
    ]);
  }
  runReleaseCommand('/usr/bin/plutil', [
    '-replace',
    'NSMicrophoneUsageDescription',
    '-string',
    macOSLocalAppCaptureRole(appPath, appPath)
      ? 'Nimi uses the microphone when you allow the current App to capture audio.'
      : 'Nimi uses the microphone when you record audio for speech transcription or voice reference workflows.',
    infoPlist,
  ]);
  runReleaseCommand('/usr/bin/plutil', [
    '-replace', 'NSAppTransportSecurity', '-json',
    '{"NSAllowsArbitraryLoads":false,"NSAllowsLocalNetworking":true}',
    infoPlist,
  ]);
  runReleaseCommand('/usr/bin/plutil', ['-lint', infoPlist]);
}

async function stageNativeCarrier(appPath, sourceRoot) {
  const source = path.join(sourceRoot, 'native-carrier');
  const destination = path.join(appPath, 'Contents', 'Resources', 'nimi-native', 'protected-local');
  await mkdir(destination, { recursive: true, mode: 0o755 });
  for (const name of ['index.cjs', 'nimi_shell_protected_local.node', 'package.json']) {
    await cp(path.join(source, name), path.join(destination, name), { force: false });
    await chmod(path.join(destination, name), 0o644);
  }
}

async function stageDesktopNativeAssets(desktopApp, sourceRoot) {
  await stageNativeCarrier(desktopApp, sourceRoot);
  // @nimi-authority: rule.nimi.platform.app-ecosystem.p-appacc-001
  // Runtime reads Home's declaration from this fixed signed resource root.
  const platformRoot = path.join(desktopApp, 'Contents', 'Resources', 'nimi-apps');
  for (const component of ['desktop', 'harness']) {
    const root = path.join(platformRoot, component);
    await mkdir(root, { recursive: true, mode: 0o755 });
    const manifest = path.join(root, 'nimi.app.yaml');
    await cp(path.join(repoRoot, 'apps', component, 'nimi.app.yaml'), manifest, { force: false });
    await chmod(manifest, 0o644);
  }
  const releaseRoot = path.join(platformRoot, 'desktop');
  // Include the packager's existing build version and ASAR integrity in the
  // release input. An unchanged declaration must not make an updated signed
  // Home executable look like a mutation of the previous immutable release.
  const bundleInfo = path.join(releaseRoot, 'Info.plist');
  await cp(path.join(desktopApp, 'Contents', 'Info.plist'), bundleInfo, { force: false });
  await chmod(bundleInfo, 0o644);
  const updaterDirectory = path.join(desktopApp, 'Contents', 'Helpers');
  await mkdir(updaterDirectory, { recursive: true, mode: 0o755 });
  await cp(path.join(sourceRoot, 'product-updater', 'Nimi Product Updater'), path.join(updaterDirectory, 'Nimi Product Updater'));
  await chmod(path.join(updaterDirectory, 'Nimi Product Updater'), 0o755);
  const uninstaller = path.join(desktopApp, 'Contents', 'Resources', 'Uninstall Nimi.command');
  await cp(path.join(desktopRoot, 'macos', 'Uninstall Nimi.command'), uninstaller, { force: false });
  await chmod(uninstaller, 0o755);
  const launchServices = path.join(desktopApp, 'Contents', 'Library', 'LaunchServices');
  const launchDaemons = path.join(desktopApp, 'Contents', 'Library', 'LaunchDaemons');
  await Promise.all([
    mkdir(launchServices, { recursive: true, mode: 0o755 }),
    mkdir(launchDaemons, { recursive: true, mode: 0o755 }),
  ]);
  for (const [name, plist] of [
    ['nimi-runtime', 'ai.nimi.runtime.plist'],
    ['nimi-runtime-directory', 'ai.nimi.runtime-directory.plist'],
  ]) {
    await cp(path.join(sourceRoot, name), path.join(launchServices, name), { force: false });
    await chmod(path.join(launchServices, name), 0o755);
    await cp(path.join(desktopRoot, 'macos', 'LaunchDaemons', plist), path.join(launchDaemons, plist), { force: false });
    await chmod(path.join(launchDaemons, plist), 0o644);
  }
}

// The final Home and its embedded Local App Host must still carry the fuse
// wire after copying and signing; a mismatch fails the build.
async function requireCandidateFuses(desktopApp) {
  await requireElectronFuses(desktopApp, HOME_MACOS_FUSES);
  await requireElectronFuses(
    path.join(desktopApp, 'Contents', 'Frameworks', 'Nimi Local App Host.app'),
    HOME_MACOS_FUSES,
  );
}

async function signMacOSApplication(appPath, releaseInput, options) {
  const electronEntitlements = path.join(desktopRoot, 'macos', 'entitlements', 'electron.plist');
  const audioEntitlements = path.join(desktopRoot, 'macos', 'entitlements', 'electron-audio.plist');
  const localAppCaptureEntitlements = path.join(desktopRoot, 'macos', 'entitlements', 'electron-local-app-capture.plist');
  const runtimeEntitlements = path.join(desktopRoot, 'macos', 'entitlements', 'runtime.plist');
  const runtimePath = path.join(appPath, 'Contents', 'Library', 'LaunchServices', 'nimi-runtime');
  const directoryPath = path.join(appPath, 'Contents', 'Library', 'LaunchServices', 'nimi-runtime-directory');
  const updaterPath = path.join(appPath, 'Contents', 'Helpers', 'Nimi Product Updater');
  await sign({
    app: appPath,
    identity: releaseInput.applicationIdentity,
    // osx-sign otherwise treats any binary resource (including locale.pak)
    // as code. Resource bytes are sealed by the containing bundle signature.
    ignore: (candidate) => Boolean(options.ignore?.(candidate))
      || (statSync(candidate).isFile() && !isMacOSMachO(candidate)),
    optionsForFile: (candidate) => {
      if (candidate === path.join(appPath, 'Contents/Helpers/nimi-app-supervisor')) return {
        additionalArguments: ['--identifier', 'ai.nimi.app-supervisor'], entitlements: runtimeEntitlements, hardenedRuntime: true, signatureFlags: 'runtime',
      };
      if (candidate === path.join(appPath, 'Contents', 'Helpers', 'nimi-mlx-runner')
          || candidate === path.join(appPath, 'Contents', 'Frameworks', MACOS_ONNXRUNTIME_LIBRARY)) {
        const identifier = path.basename(candidate) === MACOS_ONNXRUNTIME_LIBRARY
          ? MACOS_ONNXRUNTIME_SIGNING_IDENTIFIER : 'ai.nimi.runtime.mlx-runner';
        return { additionalArguments: ['--identifier', identifier], entitlements: runtimeEntitlements,
          hardenedRuntime: true, signatureFlags: 'runtime' };
      }
      const sherpaIdentifier = macOSSherpaSigningIdentifierForCandidate(appPath, candidate);
      if (sherpaIdentifier) {
        return {
          additionalArguments: ['--identifier', sherpaIdentifier],
          entitlements: runtimeEntitlements,
          hardenedRuntime: true,
          signatureFlags: 'runtime',
        };
      }
      if (candidate === updaterPath) return { additionalArguments: ['--identifier', 'ai.nimi.product-update'], entitlements: runtimeEntitlements,
        hardenedRuntime: true, signatureFlags: 'runtime' };
      if (candidate === runtimePath || candidate === directoryPath) {
        return {
          additionalArguments: ['--identifier', candidate === runtimePath ? 'ai.nimi.runtime' : 'ai.nimi.runtime-directory'],
          entitlements: runtimeEntitlements,
          hardenedRuntime: true,
          signatureFlags: 'runtime',
        };
      }
      const isElectronExecutable = candidate === appPath || candidate.endsWith('.app')
        || candidate.includes(`${path.sep}Contents${path.sep}MacOS${path.sep}`);
      return {
        entitlements: macOSLocalAppCaptureRole(appPath, candidate) ? localAppCaptureEntitlements
          : macOSAudioCaptureRole(appPath, candidate) ? audioEntitlements
          : isElectronExecutable ? electronEntitlements : runtimeEntitlements,
        hardenedRuntime: true,
        signatureFlags: 'runtime',
      };
    },
    platform: 'darwin',
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    strictVerify: true,
  });
}

async function notarizeAndStaple(candidate, releaseInput) {
  let submissionPath = candidate;
  if (candidate.endsWith('.app')) {
    submissionPath = `${candidate}.zip`;
    runReleaseCommand('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', candidate, submissionPath]);
  }
  const credentials = ['--keychain-profile', releaseInput.notaryProfile];
  if (releaseInput.notaryKeychain) credentials.push('--keychain', releaseInput.notaryKeychain);
  const submitted = runReleaseCommand('/usr/bin/xcrun', [
    'notarytool', 'submit', submissionPath, ...credentials, '--wait', '--output-format', 'json',
  ]);
  process.stdout.write(submitted.stdout);
  const result = JSON.parse(submitted.stdout);
  if (result.status !== 'Accepted') {
    if (result.id) {
      try {
        const log = runReleaseCommand('/usr/bin/xcrun', ['notarytool', 'log', result.id, ...credentials]);
        process.stdout.write(log.stdout);
      } catch (error) {
        process.stderr.write(`Could not retrieve notarization failure details: ${error.message}\n`);
      }
    }
    throw new Error(`Apple notarization did not accept ${path.basename(candidate)}`);
  }
  runReleaseCommand('/usr/bin/xcrun', ['stapler', 'staple', candidate]);
  runReleaseCommand('/usr/bin/xcrun', ['stapler', 'validate', candidate]);
}

// @nimi-authority: rule.nimi.runtime.protected-session.r006
async function buildSignedInstaller(input) {
  const payloadRoot = path.join(input.transactionRoot, 'installer-payload');
  const applicationTarget = path.join(payloadRoot, 'Applications', 'Nimi.app');
  await mkdir(path.dirname(applicationTarget), { recursive: true });
  await runDittoCopy(input.desktopApp, applicationTarget);
  const component = path.join(input.transactionRoot, 'Nimi.component.pkg');
  const product = path.join(input.candidateRoot, `Nimi-${input.version}-macos-arm64.pkg`);
  runReleaseCommand('/usr/bin/pkgbuild', [
    '--root', payloadRoot,
    '--component-plist', path.join(desktopRoot, 'macos', 'installer-components.plist'),
    '--scripts', path.join(desktopRoot, 'macos', 'installer'),
    '--identifier', 'ai.nimi.installer',
    '--version', input.version,
    '--install-location', '/',
    '--ownership', 'recommended',
    '--min-os-version', minimumMacOSVersion,
    component,
  ]);
  const distribution = path.join(input.transactionRoot, 'Distribution.xml');
  runReleaseCommand('/usr/bin/productbuild', ['--synthesize', '--package', component, distribution]);
  const distributionXML = (await readFile(distribution, 'utf8'))
    .replace(/(<installer-gui-script\b[^>]*>)/u, '$1\n    <title>Nimi</title>')
    .replace(/hostArchitectures="[^"]*"/u, 'hostArchitectures="arm64"');
  await writeFile(distribution, distributionXML);
  const productArguments = [
    '--distribution', distribution, '--package-path', input.transactionRoot,
    '--sign', input.release.installerIdentity,
  ];
  if (input.release.notaryKeychain) productArguments.push('--keychain', input.release.notaryKeychain);
  productArguments.push(product);
  runReleaseCommand('/usr/bin/productbuild', productArguments);
  return product;
}

function resolveRolePaths(desktopApp) {
  return Object.freeze({
    nimi_desktop: path.join(desktopApp, 'Contents', 'MacOS', 'Nimi'),
    nimi_local_app_host: localHostExecutable(path.join(desktopApp, 'Contents', 'Frameworks', 'Nimi Local App Host.app')),
    nimi_runtime_service: path.join(desktopApp, 'Contents', 'Library', 'LaunchServices', 'nimi-runtime'),
    nimi_runtime_directory: path.join(desktopApp, 'Contents', 'Library', 'LaunchServices', 'nimi-runtime-directory'),
    nimi_product_updater: path.join(desktopApp, 'Contents', 'Helpers', 'Nimi Product Updater'),
  });
}

function localHostExecutable(appPath) {
  return path.join(appPath, 'Contents', 'MacOS', 'Nimi Local App Host');
}

async function runDittoCopy(source, destination) {
  await mkdir(path.dirname(destination), { recursive: true });
  runReleaseCommand('/usr/bin/ditto', [source, destination]);
}

function readMacOSProductionInputs(env) {
  const realmBaseURL = macOSReleaseRealmBaseURL(env.NIMI_MACOS_RELEASE_REALM_URL);
  const releaseId = releaseText(requireEnv(env, 'NIMI_MACOS_RELEASE_ID'), 'release id');
  const teamId = requireEnv(env, 'NIMI_MACOS_TEAM_ID');
  if (!/^[A-Z0-9]{10}$/u.test(teamId)) throw new Error('macOS Team ID is invalid');
  const applicationIdentity = signingIdentity(
    requireEnv(env, 'NIMI_MACOS_APPLICATION_SIGNING_IDENTITY'),
    'Developer ID Application:',
  );
  const installerIdentity = signingIdentity(
    requireEnv(env, 'NIMI_MACOS_INSTALLER_SIGNING_IDENTITY'),
    'Developer ID Installer:',
  );
  const notaryProfile = releaseText(
    requireEnv(env, 'NIMI_NOTARYTOOL_KEYCHAIN_PROFILE'),
    'notary keychain profile',
  );
  const notaryKeychain = env.NIMI_NOTARYTOOL_KEYCHAIN
    ? path.resolve(env.NIMI_NOTARYTOOL_KEYCHAIN)
    : undefined;
  if (notaryKeychain && notaryKeychain !== env.NIMI_NOTARYTOOL_KEYCHAIN) {
    throw new Error('notary keychain must be an absolute canonical path');
  }
  return Object.freeze({
    applicationIdentity,
    installerIdentity,
    notaryKeychain,
    notaryProfile,
    realmBaseURL,
    releaseId,
    teamId,
  });
}

function productionSigningIdentifier(role) {
  const identifiers = {
    nimi_desktop: 'ai.nimi.apps.nimi.desktop',
    nimi_local_app_host: 'ai.nimi.apps.nimi.local-app-host',
    nimi_runtime_service: 'ai.nimi.runtime',
    nimi_runtime_directory: 'ai.nimi.runtime-directory',
    nimi_product_updater: 'ai.nimi.product-update',
  };
  const identifier = identifiers[role];
  if (!identifier) throw new Error(`unknown macOS protected-local role: ${role}`);
  return identifier;
}

function requireEnv(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`missing required macOS release input: ${name}`);
  }
  return value;
}

function releaseText(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128
    || value.trim() !== value || !/^[\x21-\x7E]+$/u.test(value) || /[\\/]/u.test(value)) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

function signingIdentity(value, prefix) {
  if (typeof value !== 'string' || value.length > 256 || value.trim() !== value
    || !/^[\x20-\x7E]+$/u.test(value) || !value.startsWith(prefix)
    || !value.includes('(') || !value.endsWith(')')) {
    throw new Error(`signing identity must be an exact ${prefix} identity name`);
  }
  return value;
}

function resolveOutputRoot(value, fallbackName) {
  const candidate = path.resolve(value || path.join(localRoot, 'macos-electron-release', fallbackName));
  const relative = path.relative(localRoot, candidate);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('macOS release output must be a new child of .nimi/local');
  }
  return candidate;
}

async function assertAbsent(candidate) {
  const metadata = await stat(candidate).catch((error) => {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  });
  if (metadata) throw new Error(`refusing to overwrite existing macOS release output: ${candidate}`);
  await mkdir(path.dirname(candidate), { recursive: true, mode: 0o700 });
}

async function requireDirectory(candidate) {
  const metadata = await stat(candidate);
  if (!metadata.isDirectory()) throw new Error(`required release directory is missing: ${candidate}`);
}

async function writeManifest(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
}

function exactVersion(value) {
  if (typeof value !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(value)) {
    throw new Error('release package version is invalid');
  }
  return value;
}

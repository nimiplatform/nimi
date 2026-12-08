import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MANAGED_WEB_PLATFORM_SHELL_FILENAME = 'nimi-app-shell.js';
export const MANAGED_WEB_PLATFORM_SHELL_META_FILENAME = 'nimi-app-shell.meta.json';

const SHELL_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function isValidPlatformShellVersion(value) {
  return typeof value === 'string' && SHELL_VERSION_PATTERN.test(value) && !value.includes('..');
}

export function stageManagedWebPlatformShell({
  appShellRoot,
  outDir,
  allowAutoBuild = false,
}) {
  const resolvedAppShellRoot = path.resolve(appShellRoot);
  const resolvedOutDir = path.resolve(outDir);
  const shellSourcePath = path.join(resolvedAppShellRoot, 'dist', 'browser', 'shell.js');
  const packageJsonPath = path.join(resolvedAppShellRoot, 'package.json');

  if (!existsSync(shellSourcePath) && allowAutoBuild) {
    const buildScript = path.join(resolvedAppShellRoot, 'scripts', 'build.mjs');
    if (!existsSync(buildScript)) {
      throw new Error(`managed-web-platform-shell-build-script-missing:${buildScript}`);
    }
    const result = spawnSync(process.execPath, [buildScript], {
      cwd: resolvedAppShellRoot,
      env: process.env,
      stdio: 'inherit',
    });
    if (result.error) {
      throw new Error(`managed-web-platform-shell-build-failed:${result.error.message}`, { cause: result.error });
    }
    if ((result.status ?? 1) !== 0) {
      throw new Error(`managed-web-platform-shell-build-failed:exit-${result.status ?? 'unknown'}`);
    }
  }

  let stat;
  try {
    stat = lstatSync(shellSourcePath);
  } catch (error) {
    throw new Error(`managed-web-platform-shell-missing:${shellSourcePath}`, { cause: error });
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) {
    throw new Error(`managed-web-platform-shell-invalid:${shellSourcePath}`);
  }

  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  } catch (error) {
    throw new Error(`managed-web-platform-shell-package-invalid:${packageJsonPath}`, { cause: error });
  }
  const version = typeof pkg?.version === 'string' ? pkg.version.trim() : '';
  if (!isValidPlatformShellVersion(version)) {
    throw new Error(`managed-web-platform-shell-version-invalid:${version}`);
  }

  const shellBytes = readFileSync(shellSourcePath);
  if (shellBytes.byteLength <= 0) {
    throw new Error(`managed-web-platform-shell-empty:${shellSourcePath}`);
  }
  const sha256 = createHash('sha256').update(shellBytes).digest('hex');

  mkdirSync(resolvedOutDir, { recursive: true });
  const shellPath = path.join(resolvedOutDir, MANAGED_WEB_PLATFORM_SHELL_FILENAME);
  const metaPath = path.join(resolvedOutDir, MANAGED_WEB_PLATFORM_SHELL_META_FILENAME);
  writeFileSync(shellPath, shellBytes);
  writeFileSync(metaPath, `${JSON.stringify({ version, sha256 }, null, 2)}\n`, 'utf8');

  return Object.freeze({
    version,
    sha256,
    bytes: shellBytes.byteLength,
    shellPath,
    metaPath,
  });
}

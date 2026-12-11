// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018c
import { gt, intersects, minVersion, parse, satisfies, subset, valid, validRange } from 'semver';

export const NIMI_SDK_PACKAGE = '@nimiplatform/sdk';
export const NIMI_APP_SHELL_PACKAGE = '@nimiplatform/app-shell';
export const NIMI_KIT_PACKAGE = '@nimiplatform/kit';
export const NIMI_CODING_PACKAGE = '@nimiplatform/nimi-coding';
export const NIMI_CODING_SUPPORTED_RANGE = '>=0.7.1';

export function isLocalDependencySpec(value) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return /^(?:file|link|patch|path|portal|workspace):/iu.test(normalized)
    || /^(?:\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|\\\\)/u.test(normalized)
    || /\.(?:tar\.gz|tgz)(?:[?#].*)?$/iu.test(normalized);
}

export function validateAppScaffoldNpmRegistryVersion(version, dependencyName) {
  const normalized = typeof version === 'string' ? version.trim() : '';
  if (!normalized || normalized !== version) {
    throw new Error(`Invalid npm dependency version for ${dependencyName}: ${String(version)}`);
  }
  if (
    isLocalDependencySpec(normalized)
    || /^(?:git(?:\+https?|\+ssh)?|github|gitlab|bitbucket|https?|npm):/iu.test(normalized)
    || normalized === '*'
    || normalized.toLowerCase() === 'latest'
    || normalized.toLowerCase() === 'next'
  ) {
    throw new Error(`App scaffold dependency must use an npm registry semver version: ${dependencyName}=${normalized}`);
  }
  if (!validRange(normalized)) {
    throw new Error(`App scaffold dependency is not a valid semver range: ${dependencyName}=${normalized}`);
  }
  return normalized;
}

// The released CLI may be a later patch selected by the project's bounded range.
export function appToolsDeclaration(declared, toolRange) {
  if (declared === toolRange) return declared;
  const minimum = typeof declared === 'string' && validRange(declared) && minVersion(declared);
  const running = minVersion(toolRange);
  if (minimum && running && gt(minimum, running)) {
    throw new Error(`This App requires app-tools ${declared}. Install the selected tool before running init, sync or check.`);
  }
  return minimum && running && (valid(declared) || subset(declared, '^' + minimum.version)) && satisfies(running, declared)
    ? declared
    : toolRange;
}

export function nimicodingDeclaration(declared, fallback) {
  if (declared === undefined) return fallback;
  const range = validateAppScaffoldNpmRegistryVersion(declared, NIMI_CODING_PACKAGE);
  if (!intersects(range, NIMI_CODING_SUPPORTED_RANGE, { includePrerelease: true })) {
    throw new Error(`package.json devDependencies.${NIMI_CODING_PACKAGE} must allow a supported version (${NIMI_CODING_SUPPORTED_RANGE})`);
  }
  return range;
}

export function appPackageManager(declared, recommended) {
  if (declared === undefined) return recommended;
  const match = typeof declared === 'string' && /^pnpm@(\d+\.\d+\.\d+(?:\+[0-9A-Za-z.-]+)?)$/u.exec(declared);
  const version = match && parse(match[1]);
  if (!version) throw new Error('package.json packageManager must declare an exact pnpm version');
  const supportedMajor = parse(recommended.slice('pnpm@'.length)).major;
  if (version.major !== supportedMajor) {
    throw new Error(`package.json packageManager must use pnpm ${supportedMajor}.x. Migrate from ${declared} explicitly before continuing.`);
  }
  return declared;
}

export function resolveDependencyCombination(packageJson, versions, { requireKit = false } = {}) {
  const section = packageJson?.dependencies || {};
  const {
    [NIMI_SDK_PACKAGE]: sdkVersion = versions.sdkVersion,
    [NIMI_APP_SHELL_PACKAGE]: appShellVersion = versions.appShellVersion,
    [NIMI_KIT_PACKAGE]: kitVersion = versions.kitVersion,
  } = section;
  return Object.freeze({
    sdkVersion,
    appShellVersion,
    ...(requireKit || Object.hasOwn(section, NIMI_KIT_PACKAGE) ? { kitVersion } : {}),
  });
}

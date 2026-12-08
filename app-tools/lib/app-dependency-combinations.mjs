// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018c
import { Range, gt, minVersion, satisfies, subset, valid, validRange } from 'semver';

// Single mainline dependency contract (superseding historical
// multi-RC compatibility tables). All pre-v1 Apps target the current mainline
// @nimiplatform/sdk, @nimiplatform/app-shell, and (for native/Kit consumers)
// @nimiplatform/kit combination declared in app-tools nimiScaffoldVersions.

export const NIMI_SDK_PACKAGE = '@nimiplatform/sdk';
export const NIMI_APP_SHELL_PACKAGE = '@nimiplatform/app-shell';
export const NIMI_KIT_PACKAGE = '@nimiplatform/kit';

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

export function defaultMainlineDependencies(versions, { includeKit = false } = {}) {
  return Object.freeze({
    sdkVersion: versions.sdkVersion,
    appShellVersion: versions.appShellVersion,
    ...(includeKit ? { kitVersion: versions.kitVersion } : {}),
    source: 'mainline',
  });
}

// Keep alias for internal clarity while enforcing the single mainline contract.
export function defaultDependencyCombination(versions, options = {}) {
  return defaultMainlineDependencies(versions, options);
}

function isWithinMainlineRange(spec, mainlineRange) {
  const range = typeof spec === 'string' && validRange(spec);
  if (!range || !minVersion(range)) return false;
  const parsed = new Range(range);
  if (parsed.set.length !== 1 || parsed.set[0].some((comparator) => comparator.operator === '>')) {
    return false;
  }
  const pin = valid(range);
  return pin ? satisfies(pin, mainlineRange) : subset(range, mainlineRange);
}

function describeMainline(contract) {
  const parts = [
    `${NIMI_SDK_PACKAGE}@${contract.sdkVersion}`,
    `${NIMI_APP_SHELL_PACKAGE}@${contract.appShellVersion}`,
  ];
  if (contract.kitVersion) parts.push(`${NIMI_KIT_PACKAGE}@${contract.kitVersion}`);
  return parts.join(', ');
}

export function assertCompatibleLockedDependencies(lockedVersions, versions, { requireKit = false } = {}) {
  const mainline = defaultMainlineDependencies(versions, { includeKit: true });
  const sdk = typeof lockedVersions?.sdk === 'string' ? valid(lockedVersions.sdk) : null;
  const appShell = typeof lockedVersions?.appShell === 'string' ? valid(lockedVersions.appShell) : null;
  const kit = typeof lockedVersions?.kit === 'string' ? valid(lockedVersions.kit) : null;

  if (!sdk || !isWithinMainlineRange(sdk, mainline.sdkVersion)) {
    throw new Error(
      `Unsupported locked ${NIMI_SDK_PACKAGE} version: ${String(lockedVersions?.sdk ?? 'missing')}. `
      + `Mainline contract requires ${mainline.sdkVersion}.`,
    );
  }
  if (appShell !== null && !isWithinMainlineRange(appShell, mainline.appShellVersion)) {
    throw new Error(
      `Unsupported locked ${NIMI_APP_SHELL_PACKAGE} version: ${String(lockedVersions?.appShell)}. `
      + `Mainline contract requires ${mainline.appShellVersion}.`,
    );
  }
  if (requireKit && !kit) {
    throw new Error(
      `Missing locked ${NIMI_KIT_PACKAGE} version for native carrier. `
      + `Mainline contract requires ${mainline.kitVersion}.`,
    );
  }
  if (kit !== null && !isWithinMainlineRange(kit, mainline.kitVersion)) {
    throw new Error(
      `Unsupported locked ${NIMI_KIT_PACKAGE} version: ${String(lockedVersions?.kit)}. `
      + `Mainline contract requires ${mainline.kitVersion}.`,
    );
  }
  return Object.freeze({
    sdkVersion: sdk,
    ...(appShell ? { appShellVersion: appShell } : {}),
    ...(kit ? { kitVersion: kit } : {}),
  });
}

export function resolveDependencyCombination(packageJson, versions, { requireKit = false } = {}) {
  const section = packageJson?.dependencies || {};
  const declaredSdk = section[NIMI_SDK_PACKAGE];
  const declaredAppShell = section[NIMI_APP_SHELL_PACKAGE];
  const declaredKit = section[NIMI_KIT_PACKAGE];
  const includeKit = requireKit || declaredKit !== undefined;
  const mainline = defaultMainlineDependencies(versions, { includeKit });

  const sdk = declaredSdk === undefined || isLocalDependencySpec(declaredSdk) ? mainline.sdkVersion : declaredSdk;
  const appShell = declaredAppShell === undefined || isLocalDependencySpec(declaredAppShell)
    ? mainline.appShellVersion
    : declaredAppShell;
  const kit = includeKit
    ? (declaredKit === undefined || isLocalDependencySpec(declaredKit) ? versions.kitVersion : declaredKit)
    : undefined;

  if (!isWithinMainlineRange(sdk, versions.sdkVersion)) {
    throw new Error(
      `Unsupported ${NIMI_SDK_PACKAGE} declaration (${sdk}). `
      + `Nimi App v2 uses a single mainline contract: ${describeMainline(mainline)}.`,
    );
  }
  if (!isWithinMainlineRange(appShell, versions.appShellVersion)) {
    throw new Error(
      `Unsupported ${NIMI_APP_SHELL_PACKAGE} declaration (${appShell}). `
      + `Nimi App v2 uses a single mainline contract: ${describeMainline(mainline)}.`,
    );
  }
  if (includeKit && !isWithinMainlineRange(kit, versions.kitVersion)) {
    throw new Error(
      `Unsupported ${NIMI_KIT_PACKAGE} declaration (${kit}). `
      + `Nimi App v2 uses a single mainline contract: ${describeMainline(mainline)}.`,
    );
  }

  return Object.freeze({
    sdkVersion: sdk,
    appShellVersion: appShell,
    ...(includeKit ? { kitVersion: kit } : {}),
    source: 'mainline',
  });
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018c
import { Range, gt, gte, intersects, lt, minVersion, satisfies, subset, valid, validRange } from 'semver';

// The manifest names the tested candidate/default combination. Explicitly selected
// development pairs use the same current Host, never an older template.
// Their complete tarballs and installed identities are checked separately;
// admitting a source pair here makes no publication or product-acceptance claim.

const SDK = '@nimiplatform/sdk';
const KIT = '@nimiplatform/kit';

export const DEPENDENCY_COMPATIBILITY_RULES = Object.freeze([
  Object.freeze({
    sdkRange: '^0.24.0-rc.2',
    kitRange: '^0.24.0-rc.1',
    sdkFloorsByKit: Object.freeze([
      Object.freeze({ kitAtLeast: '0.24.0-rc.11', minSdk: '0.24.0-rc.7' }),
      Object.freeze({ kitAtLeast: '0.24.0-rc.16', minSdk: '0.24.0-rc.10' }),
      Object.freeze({ kitAtLeast: '0.24.0-rc.18', minSdk: '0.24.0-rc.11' }),
      Object.freeze({ kitAtLeast: '0.24.0-rc.21', minSdk: '0.24.0-rc.13' }),
      Object.freeze({ kitAtLeast: '0.24.0-rc.23', minSdk: '0.24.0-rc.14' }),
      Object.freeze({ kitAtLeast: '0.24.0-rc.28', minSdk: '0.24.0-rc.16' }),
      Object.freeze({ kitAtLeast: '0.24.0-rc.30', minSdk: '0.24.0-rc.17' }),
    ]),
    kitFloorsBySdk: Object.freeze([
      Object.freeze({ sdkAtLeast: '0.24.0-rc.7', minKit: '0.24.0-rc.11' }),
      Object.freeze({ sdkAtLeast: '0.24.0-rc.10', minKit: '0.24.0-rc.16' }),
      Object.freeze({ sdkAtLeast: '0.24.0-rc.11', minKit: '0.24.0-rc.18' }),
      Object.freeze({ sdkAtLeast: '0.24.0-rc.13', minKit: '0.24.0-rc.21' }),
      Object.freeze({ sdkAtLeast: '0.24.0-rc.14', minKit: '0.24.0-rc.23' }),
      Object.freeze({ sdkAtLeast: '0.24.0-rc.16', minKit: '0.24.0-rc.28' }),
      Object.freeze({ sdkAtLeast: '0.24.0-rc.17', minKit: '0.24.0-rc.30' }),
    ]),
  }),
  Object.freeze({
    sdkRange: '^0.22.0',
    kitRange: '^0.22.0',
    sdkFloorsByKit: Object.freeze([
      Object.freeze({ kitAtLeast: '0.22.1', minSdk: '0.22.1' }),
    ]),
    kitFloorsBySdk: Object.freeze([
      Object.freeze({ sdkAtLeast: '0.22.2', minKit: '0.22.1' }),
    ]),
  }),
  Object.freeze({ sdkRange: '^0.21.0', kitRange: '>=0.18.0 <0.22.0' }),
  Object.freeze({ sdkRange: '^0.20.0', kitRange: '^0.17.0' }),
  Object.freeze({ sdkRange: '^0.19.0', kitRange: '^0.16.0' }),
  Object.freeze({ sdkRange: '^0.18.1', kitRange: '^0.15.3' }),
]);

export function isLocalDependencySpec(value) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return /^(?:file|link|patch|path|portal|workspace):/iu.test(normalized)
    || /^(?:\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|\\\\)/u.test(normalized)
    || /\.(?:tar\.gz|tgz)(?:[?#].*)?$/iu.test(normalized);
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
    ? declared : toolRange;
}

export function defaultDependencyCombination(versions) {
  return Object.freeze({
    sdkVersion: versions.sdkVersion,
    kitVersion: versions.kitVersion,
    source: 'default',
  });
}

function describe(combination) {
  return `${SDK}@${combination.sdkVersion} with ${KIT}@${combination.kitVersion}`;
}

// semver's range intersection can reject a prerelease pin that satisfies the range.
function selectionsOverlap(recorded, selected) {
  const selectedPin = valid(validRange(selected));
  if (selectedPin) return satisfies(selectedPin, recorded);
  const recordedPin = valid(validRange(recorded));
  if (recordedPin) return satisfies(recordedPin, selected);
  return intersects(recorded, selected);
}

export function matchesRecordedHostDependencies(npm, combination) {
  return selectionsOverlap(npm[SDK], combination.sdkVersion)
    && selectionsOverlap(npm[KIT], combination.kitVersion);
}

function isWithinRange(spec, domain) {
  const range = typeof spec === 'string' && validRange(spec);
  if (!range || !minVersion(range)) return false;
  const parsed = new Range(range);
  if (parsed.set.length !== 1 || parsed.set[0].some((comparator) => comparator.operator === '>')) return false;
  const pin = valid(range);
  return pin ? satisfies(pin, domain) : subset(range, domain);
}

function satisfiesRuleFloors(sdk, kit, rule, fallback) {
  const sdkMin = minVersion(sdk);
  const kitMin = minVersion(kit);
  const sdkFloors = rule.sdkFloorsByKit ? [...rule.sdkFloorsByKit] : [];
  const kitFloors = rule.kitFloorsBySdk ? [...rule.kitFloorsBySdk] : [];
  if (
    isWithinRange(fallback.sdkVersion, rule.sdkRange)
    && isWithinRange(fallback.kitVersion, rule.kitRange)
  ) {
    const fallbackSdkMin = minVersion(fallback.sdkVersion);
    const fallbackKitMin = minVersion(fallback.kitVersion);
    if (fallbackSdkMin && fallbackKitMin) {
      if (rule.sdkFloorsByKit && !sdkFloors.some((floor) => floor.kitAtLeast === fallbackKitMin.version)) {
        sdkFloors.push({ kitAtLeast: fallbackKitMin.version, minSdk: fallbackSdkMin.version });
      }
      if (rule.kitFloorsBySdk && !kitFloors.some((floor) => floor.sdkAtLeast === fallbackSdkMin.version)) {
        kitFloors.push({ sdkAtLeast: fallbackSdkMin.version, minKit: fallbackKitMin.version });
      }
    }
  }
  for (const { kitAtLeast, minSdk } of sdkFloors) {
    if (gte(kitMin, kitAtLeast) && lt(sdkMin, minSdk)) return false;
  }
  for (const { sdkAtLeast, minKit } of kitFloors) {
    if (gte(sdkMin, sdkAtLeast) && lt(kitMin, minKit)) return false;
  }
  return true;
}

function isCompatibleCombination(sdk, kit, fallback) {
  const rule = DEPENDENCY_COMPATIBILITY_RULES.find(
    (candidate) => isWithinRange(sdk, candidate.sdkRange) && isWithinRange(kit, candidate.kitRange),
  );
  if (rule) {
    return satisfiesRuleFloors(sdk, kit, rule, fallback);
  }
  return isWithinRange(sdk, fallback.sdkVersion) && isWithinRange(kit, fallback.kitVersion);
}

export function assertCompatibleLockedDependencies(lockedSdk, lockedKit, versions) {
  const fallback = defaultDependencyCombination(versions);
  const sdk = typeof lockedSdk === 'string' ? valid(lockedSdk) : null;
  const kit = typeof lockedKit === 'string' ? valid(lockedKit) : null;
  if (sdk && kit && isCompatibleCombination(sdk, kit, fallback)) {
    return { sdkVersion: sdk, kitVersion: kit };
  }
  throw new Error(
    `Unsupported locked SDK/Kit combination: ${describe({ sdkVersion: lockedSdk, kitVersion: lockedKit })}. `
    + `Update pnpm-lock.yaml to a compatible pair. Tool default: ${describe(fallback)}.`,
  );
}

export function resolveDependencyCombination(packageJson, versions) {
  const fallback = defaultDependencyCombination(versions);
  const section = packageJson?.dependencies;
  const declaredSdk = section?.[SDK];
  const declaredKit = section?.[KIT];
  const sdk = declaredSdk === undefined || isLocalDependencySpec(declaredSdk) ? fallback.sdkVersion : declaredSdk;
  const kit = declaredKit === undefined || isLocalDependencySpec(declaredKit) ? fallback.kitVersion : declaredKit;
  if (sdk === fallback.sdkVersion && kit === fallback.kitVersion) return fallback;
  if (isCompatibleCombination(sdk, kit, fallback)) {
    const source = isWithinRange(sdk, fallback.sdkVersion) && isWithinRange(kit, fallback.kitVersion)
      ? 'default'
      : 'existing';
    return { sdkVersion: sdk, kitVersion: kit, source };
  }
  throw new Error(`Unsupported SDK/Kit combination: ${describe({ sdkVersion: sdk, kitVersion: kit })}. Select a verified pair explicitly before sync. Tool default: ${describe(fallback)}.`);
}

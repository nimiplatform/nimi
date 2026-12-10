import { compareSemverDesc, validVersion } from './semver.mjs';

export function bundledInstallers(appId, minimum, assets) {
  if (typeof minimum !== 'string' || !validVersion.test(minimum)) return [];
  return assets.filter(asset =>
    (asset.target === 'windows-amd64' || asset.target === 'macos-arm64') &&
    asset.bundledApps.includes(appId) && validVersion.test(asset.version) &&
    compareSemverDesc(asset.version, minimum) <= 0);
}

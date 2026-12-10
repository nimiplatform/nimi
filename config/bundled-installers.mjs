import { compareProductVersions, ProductUpdateError } from './product-update-contract.mjs';

export function bundledInstallers(appId, minimum, assets) {
  try {
    return assets.filter(asset =>
      (asset.target === 'windows-amd64' || asset.target === 'macos-arm64') &&
      asset.bundledApps.includes(appId) && compareProductVersions(asset.version, minimum) >= 0);
  } catch (error) {
    if (error instanceof ProductUpdateError && error.code === 'UPDATE_VERSION_INVALID') return [];
    throw error;
  }
}

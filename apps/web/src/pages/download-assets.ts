import { useEffect, useState } from 'react';
import { compareProductVersions, ProductUpdateError } from '../../../../config/product-update-contract.mjs';
import publishedAssets from './published-installers.json';

export const NIMI_REPOSITORY_URL = 'https://github.com/nimiplatform/nimi';
export const NIMI_RELEASES_URL = `${NIMI_REPOSITORY_URL}/releases`;

type PublishedInstaller = {
  target: string;
  version: string;
  url: string;
  minimumOsVersion: string;
  sha256: string;
  bundledApps: string[];
};
const installers: PublishedInstaller[] = publishedAssets;

// The published inventory records signed installer metadata and the app IDs
// read from each of those exact packages. A source tag alone is insufficient.
export const windowsInstaller = installers.find((item) => item.target === 'windows-amd64');
export const macosInstaller = installers.find((item) => item.target === 'macos-arm64');

export function bundledInstallers(appId: string, minimum: string, assets = installers) {
  try {
    return assets.filter((item) =>
      item.bundledApps.includes(appId) && compareProductVersions(item.version, minimum) >= 0);
  } catch (error) {
    if (error instanceof ProductUpdateError && error.code === 'UPDATE_VERSION_INVALID') return [];
    throw error;
  }
}

export type DetectedPlatform = 'windows' | 'macos' | 'mobile' | 'linux' | null;

type Architecture = { architecture?: string; bitness?: string };

export function detectVisitorPlatform(userAgent: string, hints: Architecture = {}, touchPoints = 0): DetectedPlatform {
  if (/iphone|ipad|ipod|android/i.test(userAgent) || (/macintosh/i.test(userAgent) && touchPoints > 1)) return 'mobile';
  // Reduced macOS and Windows UAs can look identical on different processors.
  if (/windows/i.test(userAgent)) return hints.architecture === 'x86' && hints.bitness === '64' ? 'windows' : null;
  if (/macintosh/i.test(userAgent)) return hints.architecture === 'arm' && hints.bitness === '64' ? 'macos' : null;
  return /linux/i.test(userAgent) ? 'linux' : null;
}

export function useDownloadPlatform(initialPlatform?: DetectedPlatform): DetectedPlatform {
  const [platform, setPlatform] = useState<DetectedPlatform>(null);
  useEffect(() => {
    if (initialPlatform !== undefined) return;
    const { userAgent, maxTouchPoints } = navigator;
    const data = (navigator as Navigator & {
      userAgentData?: { getHighEntropyValues(keys: string[]): Promise<Architecture> };
    }).userAgentData;
    let active = true;
    const update = (hints: Architecture = {}) => {
      if (active) setPlatform(detectVisitorPlatform(userAgent, hints, maxTouchPoints));
    };
    if (data) void data.getHighEntropyValues(['architecture', 'bitness']).then(update, () => update());
    else update();
    return () => { active = false; };
  }, [initialPlatform]);
  return initialPlatform === undefined ? platform : initialPlatform;
}

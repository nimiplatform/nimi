export function bundledInstallers<T extends { target: string; version: string; bundledApps: readonly string[] }>(
  appId: string, minimum: string, assets: readonly T[],
): T[];

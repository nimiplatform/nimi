import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isLocalDependencySpec } from './app-dependency-combinations.mjs';
import { lockedRegistryVersion } from './app-toolchain-updates.mjs';

const isLocalSpec = (value) =>
  typeof value === 'string' && !/^https?:\/\//iu.test(value.trim()) && isLocalDependencySpec(value);

function findLocalNimiSpec(value, currentPackage = '') {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findLocalNimiSpec(item, currentPackage);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = String(key).replace(/^\/+/, '');
    const packageName = normalizedKey.startsWith('@nimiplatform/')
      ? normalizedKey.split('@').slice(0, 2).join('@')
      : currentPackage;
    if (
      normalizedKey.startsWith('@nimiplatform/') &&
      normalizedKey.length > packageName.length + 1 &&
      isLocalSpec(normalizedKey.slice(packageName.length + 1))
    ) {
      return normalizedKey;
    }
    if (packageName && typeof child === 'string' && isLocalSpec(child)) {
      return `${packageName} (${child})`;
    }
    const found = findLocalNimiSpec(child, packageName);
    if (found) return found;
  }
  return null;
}

export function assertPublishedNimiDependencies(root) {
  const workspacePath = path.join(root, 'pnpm-workspace.yaml');
  if (existsSync(workspacePath)) {
    const workspace = parseYaml(readFileSync(workspacePath, 'utf8'));
    const overrides = workspace?.overrides;
    if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
      for (const [key, value] of Object.entries(overrides)) {
        if (key.startsWith('@nimiplatform/') && isLocalSpec(value)) {
          throw new Error(
            `Production release preflight requires published Nimi dependencies; remove local override ${key} in pnpm-workspace.yaml`,
          );
        }
      }
    }
  }
  const lockPath = path.join(root, 'pnpm-lock.yaml');
  const lock = existsSync(lockPath) && parseYaml(readFileSync(lockPath, 'utf8'));
  if (!lock?.importers?.['.'] || typeof lock.importers['.'] !== 'object' || Array.isArray(lock.importers['.'])) {
    throw new Error('Production release preflight requires pnpm-lock.yaml with a root importer');
  }
  // Importer keys are project directories. Only their dependency names identify packages.
  const local = findLocalNimiSpec({ overrides: lock.overrides, packages: lock.packages, snapshots: lock.snapshots });
  if (local) {
    throw new Error(
      `Production release preflight requires published Nimi dependencies; pnpm-lock.yaml contains local resolution ${local}`,
    );
  }
  for (const [project, importer] of Object.entries(lock.importers)) {
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, entry] of Object.entries(importer[section] ?? {})) {
        const alias = /^(?:workspace|npm):(@nimiplatform\/[^@/]+)@/u.exec(entry?.specifier);
        if (!name.startsWith('@nimiplatform/') && !alias) continue;
        if (isLocalSpec(entry?.specifier) || isLocalSpec(entry?.version)) {
          throw new Error(`Production release preflight requires published Nimi dependencies; pnpm-lock.yaml contains local resolution ${alias?.[1] ?? name} in ${project}`);
        }
        const version = alias && entry.version?.startsWith(alias[1] + '@')
          ? entry.version.slice(alias[1].length + 1) : entry.version;
        if (!lockedRegistryVersion({ version })) {
          throw new Error(`Production release preflight requires a published version for ${name} in ${project}`);
        }
      }
    }
  }
}

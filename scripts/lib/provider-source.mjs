import fs from 'node:fs';
import path from 'node:path';
import { readYamlResource } from './yaml-resource.mjs';

function normalizeProviderName(value) {
  return String(value || '').trim().toLowerCase();
}

function isYamlFile(name) {
  return /\.ya?ml$/iu.test(name);
}

function stripYamlExt(name) {
  return name.replace(/(?:\.source)?\.ya?ml$/iu, '');
}

function dirExists(absPath) {
  try {
    return fs.statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

export function assertNoRetiredCatalogSourceLayout(sourceDir) {
  for (const retired of ['providers', 'reports']) {
    const retiredPath = path.join(sourceDir, retired);
    if (fs.existsSync(retiredPath)) {
      throw new Error(`retired catalog source directory must not exist: ${retiredPath}`);
    }
  }
}

export function listProviderSourceEntries(sourceDir) {
  const cloudDir = path.join(sourceDir, 'cloud');
  const localDir = path.join(sourceDir, 'local');
  if (dirExists(cloudDir)) {
    const entries = fs.readdirSync(cloudDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isYamlFile(entry.name))
      .map((entry) => ({
        provider: normalizeProviderName(stripYamlExt(entry.name)),
        plane: 'cloud',
        absPath: path.join(cloudDir, entry.name),
      }))
      .filter((entry) => entry.provider);
    if (dirExists(localDir)) {
      entries.push({
        provider: 'local',
        plane: 'local',
        absPath: localDir,
      });
    }
    return entries.sort((left, right) => left.provider.localeCompare(right.provider));
  }

  return fs.readdirSync(sourceDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || (entry.isFile() && isYamlFile(entry.name)))
    .map((entry) => {
      const provider = normalizeProviderName(entry.isDirectory() ? entry.name : stripYamlExt(entry.name));
      return {
        provider,
        plane: provider === 'local' ? 'local' : 'cloud',
        absPath: path.join(sourceDir, entry.name),
      };
    })
    .filter((entry) => entry.provider)
    .sort((left, right) => left.provider.localeCompare(right.provider));
}

export function loadProviderSourceDoc(absPath, options = {}) {
  const doc = readYamlResource(absPath, options);
  const provider = normalizeProviderName(doc?.provider || stripYamlExt(path.basename(absPath)));
  return {
    provider,
    doc,
  };
}

export function listProviderSourceDocs(sourceDir) {
  const seen = new Map();
  return listProviderSourceEntries(sourceDir).map((entry) => {
    const loaded = loadProviderSourceDoc(entry.absPath, { merge: entry.provider === 'local' });
    const provider = normalizeProviderName(loaded.provider || entry.provider);
    if (!provider) {
      throw new Error(`provider source entry is missing provider id: ${entry.absPath}`);
    }
    const existing = seen.get(provider);
    if (existing) {
      throw new Error(`duplicate provider source ${provider}: ${existing} and ${entry.absPath}`);
    }
    seen.set(provider, entry.absPath);
    return {
      ...entry,
      provider,
      doc: loaded.doc,
      relPath: path.relative(sourceDir, entry.absPath).replaceAll(path.sep, '/'),
    };
  });
}

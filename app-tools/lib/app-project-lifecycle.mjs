import { writeElectronHostProjection } from './electron-host-projection.mjs';
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018c
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-009b
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-043a

import { existsSync, globSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import path from 'node:path';
import { satisfies, validRange } from 'semver';
import { parse as parseYaml, parseDocument as parseYamlDocument, stringify as stringifyYaml } from 'yaml';
import {
  NIMI_APP_SHELL_PACKAGE,
  NIMI_KIT_PACKAGE,
  NIMI_SDK_PACKAGE,
  appToolsDeclaration,
  assertCompatibleLockedDependencies,
  defaultMainlineDependencies,
  isLocalDependencySpec,
  resolveDependencyCombination,
  validateAppScaffoldNpmRegistryVersion,
} from './app-dependency-combinations.mjs';
import { planManagedAppSync, validateAppProject, validateAppProjectInputs, validateManagedAppFiles } from './app-doctor-update.mjs';
import { readAppInfo } from './app-info.mjs';
import { LIFECYCLE_SKILL_PATH, hasLifecycleGuidanceOwner, lifecycleOwnerSteps, planLifecycleGuidance } from './app-lifecycle-guidance.mjs';
import {
  SEMVER_PATTERN,
  parseAppManifestV2,
  resolveBuildTargetsFromManifest,
  resolveTestCommandFromManifest,
} from './app-manifest-v2.mjs';
import { applyProjectFiles, describeChanges, matchesProjectContent, plannedFile } from './app-project-files.mjs';
import {
  SCAFFOLD_LOCK_PATH,
  SCAFFOLD_RETIRED_INTENT_PATH,
  hashScaffoldContent,
  managedAppReleaseWorkflowSource,
} from './app-scaffold.mjs';
import { lockedRegistryVersion, planToolchainUpdates } from './app-toolchain-updates.mjs';
import { assertPublishedNimiDependencies } from './release-dependencies.mjs';

const RETIRED_SCAFFOLD_FILES = Object.freeze([
  '.nimi/scaffold.lock.json',
  SCAFFOLD_RETIRED_INTENT_PATH,
  '.nimi/config/app-identity.yaml',
  '.nimi/config/build-profile.yaml',
  '.nimi/admission/submission.yaml',
  '.nimi/contracts/scaffold-boundary.yaml',
]);

const NPM_DEPENDENCY_SECTIONS = Object.freeze([
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]);

const KIT_OWNED_NATIVE_CARRIERS = Object.freeze([
  '@nimiplatform/kit-protected-local-darwin-arm64',
  '@nimiplatform/kit-protected-local-win32-x64',
]);

const SYNCHRONIZED_NIMI_PACKAGES = new Set([
  NIMI_SDK_PACKAGE,
  '@nimiplatform/sdk-adapter-vercel-ai',
  NIMI_APP_SHELL_PACKAGE,
  NIMI_KIT_PACKAGE,
  '@nimiplatform/app-tools',
  '@nimiplatform/nimi-coding',
  ...KIT_OWNED_NATIVE_CARRIERS,
]);

const MANAGED_WORKFLOW_PATH = '.github/workflows/nimi-app-release.yml';
const HOSTED_WEB_WORKFLOW_PATH = '.github/workflows/nimi-web-release.yml';
const STOREFRONT_WORKFLOW_PATH = '.github/workflows/nimi-storefront-release.yml';

function storefrontWorkflowSource() {
  return readFileSync(new URL('../templates/storefront-release.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
}

function planStorefrontWorkflow(targetDir) {
  return planReleaseWorkflow(targetDir, STOREFRONT_WORKFLOW_PATH, storefrontWorkflowSource(), [
    '17b0191480087f3fe5cb8bd39764ed13f7085d01d211b678c2119e681d724d8b', // pragma: allowlist secret -- public rc.22 template SHA-256
  ]);
}

function hostedWorkflowSource() {
  return readFileSync(new URL('../templates/hosted-web-release.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
}

function planHostedWorkflow(targetDir) {
  return planReleaseWorkflow(targetDir, HOSTED_WEB_WORKFLOW_PATH, hostedWorkflowSource(), [
    'c80010a26c4ed010807ec67e79083d04f8ed4345753e7d0bb12e3fe333c3f241', // pragma: allowlist secret -- public rc.9 template SHA-256
    'd44b5de10df04bcf645c700525c1b818d49a3bdfbf1146bd103d75b3bf3e4bce', // pragma: allowlist secret -- public rc.22 template SHA-256
  ]);
}

function planReleaseWorkflow(targetDir, name, content, previousHashes) {
  const file = plannedFile(targetDir, name, content);
  const previous = file.previous?.toString('utf8').replaceAll('\r\n', '\n');
  if (previous !== undefined && previous !== content && !previousHashes.includes(hashScaffoldContent(previous))) {
    throw new Error(`Unknown release workflow collision: ${name}`);
  }
  return file;
}

function resolveTargetDir(cwd, options = {}) {
  return path.resolve(cwd, String(options.dir || '').trim() || '.');
}

function readJsonFile(filePath, label) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${label}: ${filePath}: ${message}`);
  }
}

function hasProjectFile(targetDir, relativePath, sources) {
  return sources?.has(relativePath) ? sources.get(relativePath) !== null : existsSync(path.join(targetDir, relativePath));
}

function readProjectText(targetDir, relativePath, sources) {
  return sources?.has(relativePath)
    ? Buffer.from(sources.get(relativePath)).toString('utf8')
    : readFileSync(path.join(targetDir, relativePath), 'utf8');
}

function assertNoRetiredScaffoldState(targetDir) {
  for (const retiredPath of RETIRED_SCAFFOLD_FILES) {
    if (existsSync(path.join(targetDir, retiredPath))) {
      throw new Error(
        `Retired legacy scaffold file is unsupported: ${retiredPath}. Remove retired .nimi scaffold files and use nimi.app.yaml schema_version 2.`,
      );
    }
  }
}

function readProjectManifest(targetDir, sources) {
  if (!hasProjectFile(targetDir, 'nimi.app.yaml', sources)) {
    throw new Error('Existing submitted app requires nimi.app.yaml');
  }
  const source = readProjectText(targetDir, 'nimi.app.yaml', sources);
  return parseAppManifestV2(source);
}

function readProjectPackage(targetDir, sources) {
  const packagePath = path.join(targetDir, 'package.json');
  if (!hasProjectFile(targetDir, 'package.json', sources)) {
    throw new Error('Required App lifecycle file is missing: package.json');
  }
  const packageSource = readProjectText(targetDir, 'package.json', sources);
  let packageJson;
  try {
    packageJson = JSON.parse(packageSource);
  } catch (error) {
    throw new Error(`Invalid package.json: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { packagePath, packageSource, packageJson };
}

function assertPackageVersion(packageJson) {
  const version = packageJson.version;
  if (typeof version !== 'string' || !SEMVER_PATTERN.test(version)) {
    throw new Error('package.json version must be an exact semantic version');
  }
  return version;
}

function expectedNimiDependencies(versions, combination, packageJson, { requireKit = false } = {}) {
  const entries = [
    Object.freeze({ name: NIMI_SDK_PACKAGE, section: 'dependencies', version: combination.sdkVersion }),
    Object.freeze({ name: NIMI_APP_SHELL_PACKAGE, section: 'dependencies', version: combination.appShellVersion }),
  ];
  if (requireKit || combination.kitVersion !== undefined) {
    entries.push(Object.freeze({ name: NIMI_KIT_PACKAGE, section: 'dependencies', version: combination.kitVersion ?? versions.kitVersion }));
  }
  entries.push(
    Object.freeze({ name: '@nimiplatform/app-tools', section: 'devDependencies', version: appToolsDeclaration(packageJson.devDependencies?.['@nimiplatform/app-tools'], versions.appToolsVersion) }),
    Object.freeze({ name: '@nimiplatform/nimi-coding', section: 'devDependencies', version: versions.nimicodingVersion }),
  );
  return Object.freeze(entries);
}

function selectDependencyCombination(packageJson, versions, managed, { requireKit = false } = {}) {
  if (managed) {
    return defaultMainlineDependencies(versions, { includeKit: requireKit || packageJson?.dependencies?.[NIMI_KIT_PACKAGE] !== undefined });
  }
  return resolveDependencyCombination(packageJson, versions, { requireKit });
}

function managedProjectVersions(targetDir, versions, { upgradeToMainline = false } = {}) {
  const packagePath = path.join(targetDir, 'package.json');
  if (!existsSync(packagePath)) return versions;
  const pkg = readJsonFile(packagePath, 'package.json');
  const manifest = existsSync(path.join(targetDir, 'nimi.app.yaml'))
    ? parseAppManifestV2(readFileSync(path.join(targetDir, 'nimi.app.yaml'), 'utf8'))
    : null;
  const requireKit = Boolean(manifest?.hasNative);
  const combination = upgradeToMainline
    ? defaultMainlineDependencies(versions, { includeKit: requireKit || pkg?.dependencies?.[NIMI_KIT_PACKAGE] !== undefined })
    : resolveDependencyCombination(pkg, versions, { requireKit });
  const appToolsVersion = appToolsDeclaration(pkg.devDependencies?.['@nimiplatform/app-tools'], versions.appToolsVersion);
  return Object.freeze({ ...versions, ...combination, appToolsVersion });
}

function describeCombination(combination) {
  return {
    sdk: combination.sdkVersion,
    appShell: combination.appShellVersion,
    ...(combination.kitVersion ? { kit: combination.kitVersion } : {}),
    source: 'mainline',
  };
}

function dependencySection(packageJson, sectionName) {
  const section = packageJson[sectionName];
  if (section === undefined) return null;
  if (!section || typeof section !== 'object' || Array.isArray(section)) {
    throw new Error(`package.json ${sectionName} must be an object`);
  }
  return section;
}

function localPackageArchive(value) {
  return typeof value === 'string' ? value.match(/^(file:[^\r\n]+?\.(?:tgz|tar\.gz))(?:\(.*\))?$/u)?.[1] || '' : '';
}

function archivePath(targetDir, value) {
  const archive = localPackageArchive(value);
  return archive ? path.resolve(targetDir, archive.slice('file:'.length)) : '';
}

function synchronizedNimiPackageName(key) {
  const normalized = String(key || '').replace(/^\/+/, '');
  for (const packageName of SYNCHRONIZED_NIMI_PACKAGES) {
    if (normalized === packageName || normalized.startsWith(`${packageName}@`)) return packageName;
  }
  return '';
}

function installRequiredError(detail) {
  return new Error(`${detail}. Run pnpm install, then rerun nimi-app sync and nimi-app check.`);
}

function assertPublicNimiDependencySpecs(packageJson) {
  for (const sectionName of NPM_DEPENDENCY_SECTIONS) {
    const section = dependencySection(packageJson, sectionName);
    if (!section) continue;
    for (const [name, version] of Object.entries(section)) {
      if (!name.startsWith('@nimiplatform/')) continue;
      if (isLocalDependencySpec(version)) {
        throw new Error(`Nimi dependency must use a public registry version: ${sectionName}.${name}`);
      }
      try {
        validateAppScaffoldNpmRegistryVersion(version, `package.json ${sectionName}.${name}`);
      } catch {
        throw new Error(`Nimi dependency must use a public registry version: ${sectionName}.${name}`);
      }
    }
  }
}

function assertPackageManifestCurrent(packageJson, versions, combination, manifest) {
  if (packageJson.private !== true || Object.hasOwn(packageJson, 'publishConfig')) {
    throw new Error('Nimi App package.json must be private and must not declare npm publishConfig');
  }
  if (packageJson.packageManager !== versions.packageManager) {
    throw new Error(`package.json packageManager must be ${versions.packageManager}`);
  }
  assertPublicNimiDependencySpecs(packageJson);
  for (const expected of expectedNimiDependencies(versions, combination, packageJson, { requireKit: manifest.hasNative })) {
    const section = dependencySection(packageJson, expected.section);
    if (section?.[expected.name] !== expected.version) {
      throw new Error(`package.json ${expected.section}.${expected.name} must be ${expected.version}`);
    }
    for (const otherSectionName of NPM_DEPENDENCY_SECTIONS) {
      if (otherSectionName === expected.section) continue;
      const otherSection = dependencySection(packageJson, otherSectionName);
      if (Object.hasOwn(otherSection || {}, expected.name)) {
        throw new Error(`package.json ${expected.name} must appear only in ${expected.section}`);
      }
    }
  }
  for (const carrier of KIT_OWNED_NATIVE_CARRIERS) {
    for (const sectionName of NPM_DEPENDENCY_SECTIONS) {
      if (Object.hasOwn(dependencySection(packageJson, sectionName) || {}, carrier)) {
        throw new Error(`Direct native carrier dependency is Kit-owned and must be removed: ${sectionName}.${carrier}`);
      }
    }
  }
  const scripts = dependencySection({ scripts: packageJson.scripts }, 'scripts') || {};
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== 'string') throw new Error(`package.json scripts.${name} must be a string`);
    if (/\bnimi-app\s+(?:doctor|update)\b/u.test(command) || /\bpnpm\s+run\s+(?:doctor|update)\b/u.test(command)) {
      throw new Error(`package.json scripts.${name} retains a retired nimi-app command`);
    }
    if (
      /^(?:preinstall|install|postinstall|prepare|prepublishOnly)$/u.test(name)
      && (/\bnimi-app\s+(?:init|sync)\b/u.test(command) || /\bnimicoding\s+sync\s+--apply\b/u.test(command))
    ) {
      throw new Error(`package.json scripts.${name} must not mutate managed App state during dependency installation`);
    }
  }
  if (manifest.hasDesktopCarrier && scripts.pack !== 'nimi-app pack') {
    throw new Error('package.json scripts.pack must use the canonical nimi-app pack owner');
  }
  if (manifest.hasDesktopCarrier && scripts.publish !== undefined) {
    throw new Error('package.json scripts.publish is unavailable until publisher GitHub and registry orchestration is implemented');
  }
  return combination;
}

function normalizePackageManifest(packageJson, manifest, versions, packageSource, combination, toolchainUpdates) {
  if (!packageJson || typeof packageJson !== 'object' || Array.isArray(packageJson)) {
    throw new Error('package.json must contain an object');
  }
  const normalized = JSON.parse(JSON.stringify(packageJson));
  normalized.private = true;
  delete normalized.publishConfig;
  for (const { section, name, to } of toolchainUpdates) normalized[section][name] = to;
  for (const sectionName of NPM_DEPENDENCY_SECTIONS) dependencySection(normalized, sectionName);
  for (const expected of expectedNimiDependencies(versions, combination, packageJson, { requireKit: manifest.hasNative })) {
    for (const sectionName of NPM_DEPENDENCY_SECTIONS) {
      const section = dependencySection(normalized, sectionName);
      if (section) delete section[expected.name];
    }
    normalized[expected.section] ||= {};
    normalized[expected.section][expected.name] = expected.version;
  }
  for (const carrier of KIT_OWNED_NATIVE_CARRIERS) {
    for (const sectionName of NPM_DEPENDENCY_SECTIONS) {
      const section = dependencySection(normalized, sectionName);
      if (section) delete section[carrier];
    }
  }
  normalized.packageManager = versions.packageManager;
  normalized.scripts ||= {};
  if (!normalized.scripts || typeof normalized.scripts !== 'object' || Array.isArray(normalized.scripts)) {
    throw new Error('package.json scripts must be an object');
  }
  if (!manifest.hasDesktopCarrier) {
    normalized.scripts.dev = 'nimi-app dev --platform web';
    normalized.scripts.sync ||= 'nimi-app sync';
    if (normalized.scripts.pack === 'nimi-app pack') delete normalized.scripts.pack;
  } else {
    if (manifest.hasNative && (typeof normalized.scripts['build:electron'] !== 'string' || !normalized.scripts['build:electron'].trim())) {
      throw new Error('package.json build:electron must build the Desktop-supervised Electron host');
    }
    normalized.scripts.dev = 'nimi-app dev --shell electron';
    normalized.scripts['dev:shell'] = 'nimi-app dev';
    if (manifest.hasNative) normalized.scripts['dev:electron'] = 'nimi-app dev --shell electron';
    const rendererOrigin = manifest.local_development?.electron?.renderer_origin;
    if (rendererOrigin && !normalized.scripts['dev:renderer']) {
      const isHybridNative = manifest.hasNative && (manifest.hasWeb || manifest.hasManagedWeb);
      normalized.scripts['dev:renderer'] = isHybridNative
        ? `vite --mode desktop --host 127.0.0.1 --port ${new URL(rendererOrigin).port} --strictPort`
        : `vite --host 127.0.0.1 --port ${new URL(rendererOrigin).port} --strictPort`;
    }
    normalized.scripts.sync ||= 'nimi-app sync';
    normalized.scripts.pack = 'nimi-app pack';
    delete normalized.scripts.publish;
  }
  for (const name of ['doctor', 'update']) {
    if (/^nimi-app\s+(?:doctor|update)$/u.test(String(normalized.scripts[name] || '').trim())) {
      delete normalized.scripts[name];
    }
  }
  for (const [name, command] of Object.entries(normalized.scripts)) {
    if (typeof command !== 'string') continue;
    normalized.scripts[name] = command
      .replace(/\bpnpm\s+run\s+doctor\s*&&\s*/gu, '')
      .replace(/\bnimi-app\s+doctor\s*&&\s*/gu, '');
  }
  assertPackageManifestCurrent(normalized, versions, combination, manifest);
  if (stableInputJson(normalized) === stableInputJson(packageJson)) return packageSource;
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

function parseYamlFile(source, filePath) {
  try {
    return parseYaml(source);
  } catch (error) {
    throw new Error(`Invalid ${path.basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function normalizePnpmWorkspace(targetDir) {
  const workspacePath = path.join(targetDir, 'pnpm-workspace.yaml');
  if (!existsSync(workspacePath)) return null;
  const source = readFileSync(workspacePath, 'utf8');
  const document = parseYamlDocument(source);
  if (document.errors.length > 0) {
    throw new Error(`Invalid pnpm-workspace.yaml: ${document.errors[0].message}`);
  }
  const workspace = document.toJS();
  const overrides = workspace?.overrides;
  if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))) {
    throw new Error('pnpm-workspace.yaml overrides must be an object');
  }
  let removed = false;
  for (const key of Object.keys(overrides || {})) {
    if (synchronizedNimiPackageName(key) && !localPackageArchive(overrides[key])) {
      document.deleteIn(['overrides', key]);
      removed = true;
    }
  }
  const remainingOverrides = document.toJS()?.overrides;
  if (remainingOverrides && Object.keys(remainingOverrides).length === 0) document.deleteIn(['overrides']);
  return {
    path: workspacePath,
    previous: source,
    content: removed ? String(document) : source,
  };
}

function assertPnpmWorkspaceCurrent(targetDir, sources, production = false) {
  const workspacePath = path.join(targetDir, 'pnpm-workspace.yaml');
  const localPackages = new Map();
  if (!hasProjectFile(targetDir, 'pnpm-workspace.yaml', sources)) return localPackages;
  const source = readProjectText(targetDir, 'pnpm-workspace.yaml', sources);
  const workspace = parseYamlFile(source, workspacePath);
  const overrides = workspace?.overrides;
  if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))) {
    throw new Error('pnpm-workspace.yaml overrides must be an object');
  }
  for (const key of Object.keys(overrides || {})) {
    const packageName = synchronizedNimiPackageName(key);
    if (packageName && localPackageArchive(overrides[key])) {
      if (production) {
        throw new Error(
          'Production release preflight requires published registry dependencies. Remove local Nimi tarball overrides only when preparing a public release; use check without --production for local development.',
        );
      }
      if (key !== packageName) throw new Error(`Local Nimi tarball overrides must name the exact package: ${key}`);
      const target = archivePath(targetDir, overrides[key]);
      if (!existsSync(target) || !lstatSync(target).isFile()) {
        throw installRequiredError(`Local Nimi package archive is missing: ${overrides[key]}`);
      }
      localPackages.set(packageName, overrides[key]);
    } else if (packageName) {
      throw installRequiredError(`pnpm-workspace.yaml retains a Nimi dependency override: ${key}`);
    }
  }
  return localPackages;
}

function findLocalNimiResolution(value, currentPackage = '', pathParts = [], allowedArchive = () => false) {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const finding = findLocalNimiResolution(value[index], currentPackage, [...pathParts, String(index)], allowedArchive);
      if (finding) return finding;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    const packageName = synchronizedNimiPackageName(key) || currentPackage;
    const normalizedKey = String(key).replace(/^\/+/, '');
    if (
      packageName
      && normalizedKey.startsWith(`${packageName}@`)
      && isLocalDependencySpec(normalizedKey.slice(packageName.length + 1))
      && !allowedArchive(packageName, normalizedKey.slice(packageName.length + 1), [...pathParts, key])
    ) {
      return [...pathParts, key].join('.');
    }
    if (packageName && typeof child === 'string' && isLocalDependencySpec(child) && !allowedArchive(packageName, child, [...pathParts, key])) {
      return [...pathParts, key].join('.');
    }
    const finding = findLocalNimiResolution(child, packageName, [...pathParts, key], allowedArchive);
    if (finding) return finding;
  }
  return null;
}

function readInstalledPnpmLock(targetDir) {
  const modulesPath = path.join(targetDir, 'node_modules', '.modules.yaml');
  if (!existsSync(modulesPath)) throw installRequiredError('pnpm installation metadata is missing');
  const modules = parseYamlFile(readFileSync(modulesPath, 'utf8'), modulesPath);
  if (typeof modules?.virtualStoreDir !== 'string' || !modules.virtualStoreDir.trim()) {
    throw installRequiredError('pnpm installation has no virtual store');
  }
  const installedLockPath = path.join(path.resolve(targetDir, 'node_modules', modules.virtualStoreDir), 'lock.yaml');
  if (!existsSync(installedLockPath)) throw installRequiredError('pnpm installed dependency lock is missing');
  return parseYamlFile(readFileSync(installedLockPath, 'utf8'), installedLockPath);
}

function selectedLocalPackageRecord(lock, name, selected, targetDir) {
  const matches = Object.entries(lock?.packages || {}).filter(([key, entry]) =>
    key.startsWith(`${name}@`) && archivePath(targetDir, entry?.resolution?.tarball) === archivePath(targetDir, selected));
  if (matches.length !== 1 || typeof matches[0][1]?.version !== 'string'
    || typeof matches[0][1]?.resolution?.integrity !== 'string' || !matches[0][1].resolution.integrity) {
    throw installRequiredError(`Local Nimi package installation is stale or has no complete locked tarball resolution: ${name}`);
  }
  return matches[0][1];
}

function importerDirectory(targetDir, name) {
  const directory = path.resolve(targetDir, name);
  const relative = path.relative(targetDir, directory);
  if (path.isAbsolute(name) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw installRequiredError(`pnpm-lock.yaml importer is outside the App workspace: ${name}`);
  }
  return directory;
}

function resolveInstalledPackageManifest(targetDir, importerDir, packageName) {
  const importerPackagePath = path.join(importerDir, 'package.json');
  let manifestPath = null;
  try {
    manifestPath = findPackageJSON(packageName, importerPackagePath);
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  if (!manifestPath) {
    const direct = path.join(importerDir, 'node_modules', ...packageName.split('/'), 'package.json');
    if (existsSync(direct)) manifestPath = direct;
  }
  if (!manifestPath) return null;
  const relative = path.relative(targetDir, manifestPath);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return manifestPath;
}

function localDependencyConsumers(targetDir, importers, packageJson, name, requiredVersion) {
  const consumers = [];
  for (const [importerName, importer] of Object.entries(importers)) {
    const sections = NPM_DEPENDENCY_SECTIONS.filter((section) => Object.hasOwn(importer?.[section] || {}, name));
    if (!sections.length) continue;
    const directory = importerDirectory(targetDir, importerName);
    const packagePath = path.join(directory, 'package.json');
    const manifest = importerName === '.' ? packageJson : readJsonFile(packagePath, importerName);
    const declared = sections.map((section) => dependencySection(manifest, section)?.[name]);
    const expected = importerName === '.' && requiredVersion ? requiredVersion : declared[0];
    if (!expected || declared.some((version) => version !== expected)) {
      throw installRequiredError(`Local Nimi package has no consistent declared version: ${name} in ${importerName}`);
    }
    const manifestPath = resolveInstalledPackageManifest(targetDir, directory, name);
    if (!manifestPath) {
      throw installRequiredError(`Local Nimi package is not installed: ${name} in ${importerName}`);
    }
    consumers.push({ manifestPath, expected });
  }
  if (!consumers.length) throw installRequiredError(`Local Nimi package has no declaring importer: ${name}`);
  return consumers;
}

function assertPnpmLockCurrent(targetDir, packageJson, localPackages, versions, combination, toolVersions = versions, { requireKit = false } = {}) {
  const lockPath = path.join(targetDir, 'pnpm-lock.yaml');
  if (!existsSync(lockPath)) {
    throw installRequiredError('pnpm-lock.yaml is missing');
  }
  const lock = parseYamlFile(readFileSync(lockPath, 'utf8'), lockPath);
  const allowedArchive = (name, value, location = []) => {
    let base = targetDir;
    if (location.length === 5 && location[0] === 'importers'
      && NPM_DEPENDENCY_SECTIONS.includes(location[2]) && location[4] === 'specifier') {
      if (localPackageArchive(value) !== value) return false;
      base = importerDirectory(targetDir, location[1]);
    }
    return localPackageArchive(value) && localPackages.has(name)
      && archivePath(base, value) === archivePath(targetDir, localPackages.get(name));
  };
  const finding = findLocalNimiResolution(lock, '', [], allowedArchive);
  if (finding) {
    throw installRequiredError(`pnpm-lock.yaml retains a local Nimi resolution at ${finding}`);
  }
  const importer = lock?.importers?.['.'];
  if (!importer || typeof importer !== 'object' || Array.isArray(importer)) {
    throw installRequiredError('pnpm-lock.yaml root importer is missing');
  }
  for (const update of planToolchainUpdates(packageJson, importer, versions)) {
    if (update.lockedAffected) {
      throw installRequiredError(`pnpm-lock.yaml resolves ${update.name}@${update.locked}. Select a patched release (fixed in ${update.fixedVersion})`);
    }
  }

  // Unconditional installed node_modules staleness check for ALL @nimiplatform/*
  // dependencies (both public registry resolutions and local .tgz overrides).
  const installedLock = readInstalledPnpmLock(targetDir);
  const requiredPackages = expectedNimiDependencies(versions, combination, packageJson, { requireKit });
  const lockedNimiVersions = new Map();

  for (const [name, selected] of localPackages) {
    if (lock.overrides?.[name] !== selected) {
      throw installRequiredError(`pnpm-lock.yaml local package override does not match pnpm-workspace.yaml: ${name}`);
    }
    if (archivePath(targetDir, installedLock?.overrides?.[name]) !== archivePath(targetDir, selected)) {
      throw installRequiredError(`Local Nimi package installation is stale: ${name}`);
    }
    const locked = selectedLocalPackageRecord(lock, name, selected, targetDir);
    const installedResolution = selectedLocalPackageRecord(installedLock, name, selected, targetDir);
    if (installedResolution.version !== locked.version || installedResolution.resolution.integrity !== locked.resolution.integrity) {
      throw installRequiredError(`Local Nimi package installation is stale: ${name}`);
    }
    lockedNimiVersions.set(name, locked.version);
    let consumers;
    if (KIT_OWNED_NATIVE_CARRIERS.includes(name)) {
      const kitManifest = path.join(targetDir, 'node_modules', '@nimiplatform', 'kit', 'package.json');
      if (!existsSync(kitManifest)) throw installRequiredError('Kit must be installed to validate its native binding');
      const expected = readJsonFile(kitManifest, '@nimiplatform/kit').optionalDependencies?.[name];
      if (typeof expected !== 'string' || !validRange(expected)) {
        throw installRequiredError(`Installed Kit does not declare a version for its native binding: ${name}`);
      }
      try {
        consumers = [{ manifestPath: createRequire(realpathSync(kitManifest)).resolve(`${name}/package.json`), expected }];
      } catch {
        throw installRequiredError(`Local Nimi native package is not installed for Kit: ${name}`);
      }
    } else {
      const requiredVersion = requiredPackages.find((entry) => entry.name === name)?.version;
      consumers = localDependencyConsumers(targetDir, lock.importers, packageJson, name, requiredVersion);
    }
    for (const { manifestPath, expected } of consumers) {
      const installed = readJsonFile(manifestPath, name);
      if (installed.name !== name || !satisfies(installed.version, expected, { includePrerelease: true })) {
        throw installRequiredError(`Installed local Nimi package must be ${name}@${expected}`);
      }
      if (installed.version !== locked.version) {
        throw installRequiredError(`Local Nimi package installation is stale: ${name}`);
      }
    }
  }

  for (const sectionName of NPM_DEPENDENCY_SECTIONS) {
    const packageSection = dependencySection(packageJson, sectionName) || {};
    const lockSection = importer[sectionName] || {};
    const installedSection = installedLock?.importers?.['.']?.[sectionName] || {};
    for (const [name, specifier] of Object.entries(packageSection)) {
      if ((name === 'vite' || name === 'electron') && sectionName !== 'peerDependencies' && validRange(specifier)) {
        const entry = lockSection[name];
        if (typeof entry?.specifier !== 'string' || (entry.specifier !== specifier && entry.specifier !== lock.overrides?.[name])
          || !satisfies(lockedRegistryVersion(entry), specifier)) {
          throw installRequiredError(`pnpm-lock.yaml ${sectionName}.${name} does not resolve the declared range ${specifier}`);
        }
      }
      if (!name.startsWith('@nimiplatform/')) continue;
      const entry = lockSection[name];
      if (!entry || (!localPackages.has(name) && entry.specifier !== specifier)) {
        throw installRequiredError(`pnpm-lock.yaml ${sectionName}.${name} specifier does not match package.json`);
      }
      if (!localPackages.has(name)) {
        const resolved = lockedRegistryVersion(entry);
        if (!resolved || !satisfies(resolved, specifier)) {
          throw installRequiredError(`pnpm-lock.yaml ${sectionName}.${name} does not resolve the declared range ${specifier}`);
        }
        const installedEntry = installedSection[name];
        if (!installedEntry || installedEntry.specifier !== entry.specifier || installedEntry.version !== entry.version) {
          throw installRequiredError(`Installed Nimi package lock is stale: ${sectionName}.${name}`);
        }
        const manifestPath = resolveInstalledPackageManifest(targetDir, targetDir, name);
        if (!manifestPath) {
          throw installRequiredError(`Nimi package is not installed in node_modules: ${name}`);
        }
        const installedPkg = readJsonFile(manifestPath, name);
        if (installedPkg.name !== name || installedPkg.version !== resolved) {
          throw installRequiredError(
            `Installed Nimi package is stale: ${name} (lock=${resolved}, installed=${String(installedPkg.version || 'missing')})`,
          );
        }
        if (sectionName === 'dependencies') {
          lockedNimiVersions.set(name, resolved);
        }
      }
    }
    for (const name of Object.keys(lockSection || {})) {
      if (name.startsWith('@nimiplatform/') && !Object.hasOwn(packageSection, name)) {
        throw installRequiredError(`pnpm-lock.yaml retains stale Nimi dependency: ${sectionName}.${name}`);
      }
    }
  }

  assertCompatibleLockedDependencies(
    {
      sdk: lockedNimiVersions.get(NIMI_SDK_PACKAGE),
      appShell: lockedNimiVersions.get(NIMI_APP_SHELL_PACKAGE),
      kit: lockedNimiVersions.get(NIMI_KIT_PACKAGE),
    },
    toolVersions,
    { requireKit },
  );

  for (const [importerName, child] of Object.entries(lock.importers)) {
    const dir = importerDirectory(targetDir, importerName);
    for (const sectionName of NPM_DEPENDENCY_SECTIONS) {
      for (const [name, dependency] of Object.entries(child?.[sectionName] || {})) {
        if (!name.startsWith('@nimiplatform/')) continue;
        const installed = installedLock?.importers?.[importerName]?.[sectionName]?.[name];
        if (localPackages.has(name)) {
          const location = ['importers', importerName, sectionName, name, 'specifier'];
          if (!allowedArchive(name, dependency?.version) || installed?.version !== dependency.version
            || !allowedArchive(name, dependency?.specifier, location)
            || !allowedArchive(name, installed?.specifier, location)) {
            throw installRequiredError(`Local Nimi package installation is stale: importers.${importerName}.${sectionName}.${name}`);
          }
        } else if (importerName !== '.') {
          const resolved = lockedRegistryVersion(dependency);
          if (!installed || installed.version !== dependency?.version || installed.specifier !== dependency?.specifier) {
            throw installRequiredError(`Installed Nimi package lock is stale: importers.${importerName}.${sectionName}.${name}`);
          }
          const manifestPath = resolveInstalledPackageManifest(targetDir, dir, name);
          if (!manifestPath) {
            throw installRequiredError(`Nimi package is not installed in node_modules: ${name} in ${importerName}`);
          }
          const installedPkg = readJsonFile(manifestPath, name);
          if (installedPkg.name !== name || (resolved && installedPkg.version !== resolved)) {
            throw installRequiredError(`Installed Nimi package is stale: ${name} in ${importerName}`);
          }
        }
      }
    }
  }
}

function normalizeStandaloneSourceFiles(targetDir, sources) {
  const planned = [];
  for (const name of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']) {
    const filePath = path.join(targetDir, name);
    if (!hasProjectFile(targetDir, name, sources)) continue;
    const previous = readProjectText(targetDir, name, sources);
    let content = previous
      .replace(/^const nimiRepoRoot\s*=.*\r?\n/gmu, '')
      .replace(/^const nimiSdkSourceRoot\s*=.*\r?\n/gmu, '')
      .replace(/^const nimiKitSourceRoot\s*=.*\r?\n/gmu, '')
      .replace(/^\s*\|\|\s*normalizedId\.includes\(['"](?:\/[^/'"]+)*\/nimi\/(?:sdks\/typescript|kit)\/['"]\)\r?\n/gmu, '')
      .replace(/^\s*\{\s*find:\s*\/\^@nimiplatform\\\/(?:sdk|kit).*replacement:\s*path\.resolve\(nimi(?:Sdk|Kit)SourceRoot.*\r?\n/gmu, '')
      .replace(/\n\s*server:\s*\{\s*\n\s*fs:\s*\{\s*\n\s*allow:\s*\[\s*\n\s*appRoot,\s*\n\s*nimiRepoRoot,\s*\n\s*\],\s*\n\s*\},\s*\n\s*\},?/mu, '\n');
    if (!content.includes('appRoot')) content = content.replace(/^const appRoot\s*=.*\r?\n/gmu, '');
    planned.push({ path: filePath, content, previous });
  }
  return planned;
}

function assertNoStandaloneParentSources(targetDir, sources) {
  for (const relativePath of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'src/styles.css']) {
    if (!hasProjectFile(targetDir, relativePath, sources)) continue;
    const source = readProjectText(targetDir, relativePath, sources);
    if (
      /nimiRepoRoot|nimiSdkSourceRoot|nimiKitSourceRoot|(?:\/[^/'"]+)*\/nimi\/(?:sdks|kit)\//u.test(source)
      || /find:\s*\/\^@nimiplatform\\\/(?:sdk|kit)(?:\\\/|\$)/u.test(source)
      || /server\s*:\s*\{[\s\S]*?fs\s*:\s*\{[\s\S]*?allow\s*:/u.test(source)
      || /@source\s+["'][^"']*\/nimi\/kit\//u.test(source)
      || /(?:\.\.[\\/])+(?:nimi[\\/])?(?:sdks|kit)(?:[\\/]|['"])/u.test(source)
    ) {
      throw new Error(`Standalone App retains a parent Nimi source path: ${relativePath}`);
    }
  }
}

function isScopedComponentReleaseWorkflow(source, targetDir) {
  if (/candidate-uploads|\/api\/platform\/apps\/candidates|\.nimiapp\b|\bnimi-app\s+(?:build|pack)\b|\belectron-builder\b|\btauri\s+build\b/iu.test(source)
    || /\bgh\s+release\s+(?:create|upload|edit|delete)\b/iu.test(source)) return false;
  const packageJson = JSON.parse(readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
  const inspectedScripts = new Set();
  const invokesAppBuild = (command) => {
    if (/\bnimi-app\s+(?:build|pack)\b|\belectron-builder\b|\btauri\s+build\b/u.test(command)) return true;
    for (const match of command.matchAll(/\b(?:npm|pnpm)\s+(?:run\s+)?([\w:-]+)/gu)) {
      if (inspectedScripts.has(match[1])) continue;
      inspectedScripts.add(match[1]);
      const script = packageJson.scripts?.[match[1]];
      if (script && invokesAppBuild(script)) return true;
    }
    return false;
  };
  if (invokesAppBuild(source)) return false;
  let workflow;
  try { workflow = parseYaml(source); } catch { return false; }
  const releaseSteps = Object.values(workflow?.jobs ?? {}).flatMap((job) => job?.steps ?? [])
    .filter((step) => /(?:softprops\/action-gh-release|ncipollo\/release-action|actions\/create-release)/iu.test(String(step?.uses ?? '')));
  if (releaseSteps.length === 0) return false;
  return releaseSteps.every((step) => {
    if (!/^softprops\/action-gh-release@/u.test(String(step.uses)) || step.with?.make_latest !== false) return false;
    const tag = String(step.with?.tag_name ?? '');
    const prefix = /^([a-zA-Z0-9][a-zA-Z0-9._-]*)-v?(?=\$\{\{|\d)/u.exec(tag)?.[1];
    if (!prefix || /^(?:v|web-v|storefront-v)(?=\d|\$\{\{)/u.test(tag) || ['v', 'web', 'storefront'].includes(prefix)
      || prefix === packageJson.name || prefix === packageJson.name?.replace(/^@[^/]+\//u, '')) return false;
    const files = typeof step.with?.files === 'string' ? step.with.files.trim().split(/\r?\n/u) : [];
    const archives = files.filter((file) => file !== 'checksums.sha256');
    return archives.length > 0 && archives.every((file) => (
      (file.startsWith(`${prefix}-`) || file.startsWith(`${prefix}.`))
      && !/[\\/]/u.test(file) && !file.includes('..')
      && /\.(?:zip|tar\.gz|exe|dll|node|\*)$/u.test(file)
    ));
  });
}

function assertManagedWorkflowCurrent(targetDir, sources, manifest) {
  const workflowPath = path.join(targetDir, MANAGED_WORKFLOW_PATH);
  if (!hasProjectFile(targetDir, MANAGED_WORKFLOW_PATH, sources)) {
    throw new Error(`Required App lifecycle file is missing: ${MANAGED_WORKFLOW_PATH}`);
  }
  if (!matchesProjectContent(managedAppReleaseWorkflowSource(), readProjectText(targetDir, MANAGED_WORKFLOW_PATH, sources))) {
    throw new Error(`${MANAGED_WORKFLOW_PATH} must match the app-tools managed workflow`);
  }
  const workflowDir = path.dirname(workflowPath);
  for (const name of existsSync(workflowDir) ? readdirSync(workflowDir).sort() : []) {
    const candidatePath = path.join(workflowDir, name);
    if (candidatePath === workflowPath || !/\.ya?ml$/iu.test(name)) continue;
    if (manifest.public_slug && name === path.basename(HOSTED_WEB_WORKFLOW_PATH)) continue;
    if (manifest.publishesStorefront && name === path.basename(STOREFRONT_WORKFLOW_PATH)) continue;
    const source = readFileSync(candidatePath, 'utf8');
    if (!isScopedComponentReleaseWorkflow(source, targetDir) && (
      /\bgh\s+release\s+(?:create|upload|edit|delete)\b/iu.test(source)
      || /(?:softprops\/action-gh-release|ncipollo\/release-action|actions\/create-release)/iu.test(source)
      || /candidate-uploads|\/api\/platform\/apps\/candidates/iu.test(source)
    )) {
      throw new Error(`Parallel App production workflow is forbidden: .github/workflows/${name}`);
    }
  }
  if (existsSync(path.join(targetDir, 'scripts', 'pack.mjs'))) {
    throw new Error('App-local scripts/pack.mjs is forbidden; use nimi-app pack');
  }
}

function currentTargetId() {
  if (process.platform === 'win32' && process.arch === 'x64') return 'windows-x86_64';
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'macos-aarch64';
  throw new Error(`Unsupported App build host: ${process.platform}-${process.arch}`);
}

function selectBuildOwner(manifest, packageJson, requestedTarget) {
  const targets = resolveBuildTargetsFromManifest(manifest, packageJson);
  const targetKeys = Object.keys(targets);
  if (targetKeys.length === 0) {
    throw new Error('nimi.app.yaml declares no buildable target carriers');
  }
  const target = String(requestedTarget || '').trim() || (
    manifest.hasManagedWeb
      ? 'desktop-universal'
      : manifest.hasNative
        ? currentTargetId()
        : 'web'
  );
  const targetConfig = targets[target];
  if (!targetConfig) {
    throw new Error(`Unsupported App build target: ${target}`);
  }
  return {
    target,
    command: targetConfig.build_command,
    payloadPath: targetConfig.payload_path,
    runtimeEntry: targetConfig.runtime_entry,
  };
}

function assertBuiltRuntimeEntry(targetDir, selected) {
  const projectRoot = path.resolve(targetDir);
  const payloadPath = path.resolve(projectRoot, ...selected.payloadPath.split('/'));
  const projectPrefix = `${projectRoot}${path.sep}`;
  if (!payloadPath.startsWith(projectPrefix) || !existsSync(payloadPath)) {
    throw new Error(`Build payload is missing or noncanonical: ${selected.payloadPath}`);
  }
  const payloadStat = lstatSync(payloadPath);
  let runtimeTarget = payloadPath;
  if (payloadStat.isDirectory()) {
    const runtimeRelative = selected.runtimeEntry.slice('payload/'.length);
    runtimeTarget = path.resolve(payloadPath, ...runtimeRelative.split('/'));
  } else if (payloadStat.isFile() && selected.runtimeEntry !== `payload/${path.basename(payloadPath)}`) {
    throw new Error(`Build Runtime entry does not select the direct payload file: ${selected.runtimeEntry}`);
  } else if (!payloadStat.isFile() || payloadStat.isSymbolicLink()) {
    throw new Error(`Build payload is not a direct file or directory: ${selected.payloadPath}`);
  }
  const payloadPrefix = `${payloadPath}${path.sep}`;
  if (!existsSync(runtimeTarget) || (!payloadStat.isFile() && !runtimeTarget.startsWith(payloadPrefix))) {
    throw new Error(`Build Runtime entry is missing or noncanonical: ${selected.runtimeEntry}`);
  }
  const runtimeTargetStat = lstatSync(runtimeTarget);
  if (!runtimeTargetStat.isFile() || runtimeTargetStat.isSymbolicLink()) {
    throw new Error(`Build Runtime entry must be a direct regular file: ${selected.runtimeEntry}`);
  }
}

async function runOwnerCommand(targetDir, kind, command, options, runners, extraEnv = null) {
  if (typeof runners?.runAppCommand !== 'function') throw new Error('Missing App command runner');
  const runOptions = {
    capture: options.json === true,
    ...(extraEnv ? { env: { ...(options.env ?? process.env), ...extraEnv } } : {}),
  };
  const result = await runners.runAppCommand(targetDir, command, runOptions);
  if (!result || result.status !== 0) {
    const detail = [result?.stdout, result?.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${kind} command failed (exit ${result?.status ?? 'unknown'})${detail ? `: ${detail}` : ''}`);
  }
  return result;
}

function assertProjectLifecycleCurrent(targetDir, versions, options = {}) {
  const sources = options.sources;
  const manifest = readProjectManifest(targetDir, sources);
  const files = readProjectPackage(targetDir, sources);
  const combination = selectDependencyCombination(files.packageJson, versions, options.managed === true, { requireKit: manifest.hasNative });
  assertPackageManifestCurrent(files.packageJson, versions, combination, manifest);
  const version = assertPackageVersion(files.packageJson);
  assertNoStandaloneParentSources(targetDir, sources);
  const targets = resolveBuildTargetsFromManifest(manifest, files.packageJson);
  if (manifest.publishesStorefront && (!hasProjectFile(targetDir, STOREFRONT_WORKFLOW_PATH, sources)
    || readProjectText(targetDir, STOREFRONT_WORKFLOW_PATH, sources).replaceAll('\r\n', '\n') !== storefrontWorkflowSource())) {
    throw new Error('Use nimi-app sync to install the reviewed storefront workflow.');
  }
  if (manifest.public_slug && (!hasProjectFile(targetDir, HOSTED_WEB_WORKFLOW_PATH, sources)
    || readProjectText(targetDir, HOSTED_WEB_WORKFLOW_PATH, sources).replaceAll('\r\n', '\n') !== hostedWorkflowSource())) {
    throw new Error('The hosted Web workflow must match App Tools. Use nimi-app sync to install its reviewed template.');
  }
  if (manifest.hasDesktopCarrier) assertManagedWorkflowCurrent(targetDir, sources, manifest);
  const localPackages = assertPnpmWorkspaceCurrent(targetDir, sources, options.production === true);
  if (options.production === true) {
    assertPublishedNimiDependencies(targetDir);
  }
  if (options.requireInstalledLock === true) {
    assertPnpmLockCurrent(targetDir, files.packageJson, localPackages, versions, combination, options.toolVersions ?? versions, { requireKit: manifest.hasNative });
  }
  return { manifest, files, version, targets, combination };
}

function buildExistingSubmittedAppSyncPlan(targetDir, versions, sources, managed = false) {
  const manifest = readProjectManifest(targetDir, sources);
  const files = readProjectPackage(targetDir, sources);
  assertPackageVersion(files.packageJson);
  const combination = selectDependencyCombination(files.packageJson, versions, managed, { requireKit: manifest.hasNative });
  const lockPath = path.join(targetDir, 'pnpm-lock.yaml');
  const importer = existsSync(lockPath) ? parseYamlFile(readFileSync(lockPath, 'utf8'), lockPath)?.importers?.['.'] : null;
  const toolchainUpdates = planToolchainUpdates(files.packageJson, importer, versions);

  const planned = [
    {
      path: files.packagePath,
      content: normalizePackageManifest(files.packageJson, manifest, versions, files.packageSource, combination, toolchainUpdates),
      previous: files.packageSource,
    },
    ...normalizeStandaloneSourceFiles(targetDir, sources),
  ];

  if (manifest.hasDesktopCarrier) {
    const workflowPath = path.join(targetDir, MANAGED_WORKFLOW_PATH);
    planned.push({
      path: workflowPath,
      content: managedAppReleaseWorkflowSource(),
      previous: existsSync(workflowPath) ? readFileSync(workflowPath, 'utf8') : '',
    });
  }
  if (manifest.public_slug) planned.push(planHostedWorkflow(targetDir));
  if (manifest.publishesStorefront) planned.push(planStorefrontWorkflow(targetDir));
  const workspace = normalizePnpmWorkspace(targetDir);
  if (workspace) planned.push(workspace);

  return {
    manifest,
    planned: planned.map((file) => plannedFile(targetDir, path.relative(targetDir, file.path), file.content)),
    combination,
    toolchainUpdates,
    packageJson: files.packageJson,
  };
}

function runNimicodingSync(targetDir, mode, runners) {
  if (!runners?.runNimicodingSync) throw new Error('Missing nimicoding sync runner');
  const result = runners.runNimicodingSync(targetDir, mode);
  if (result && result.ok === false) {
    throw new Error(`nimicoding package-owned projection ${mode} failed`);
  }
  return result;
}

function emitResult(payload, options, message) {
  if (options.json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  else process.stdout.write(`[nimi-app] ${message}\n`);
  return payload;
}

function planSources(targetDir, planned) {
  return new Map(planned.map((file) => [path.relative(targetDir, file.path).split(path.sep).join('/'), file.content]));
}

function validateProjectPlan(targetDir, versions, planned, managed) {
  const sources = planSources(targetDir, planned);
  const current = assertProjectLifecycleCurrent(targetDir, versions, { sources, managed });
  for (const target of Object.keys(current.targets)) selectBuildOwner(current.manifest, current.files.packageJson, target);
  validateAppProjectInputs(targetDir, readProjectText(targetDir, 'nimi.app.yaml', sources), current.files.packageJson, managed, sources);
  return current;
}

export function validateAppInitialization(targetDir, versions) {
  assertNoRetiredScaffoldState(targetDir);
  const effective = managedProjectVersions(targetDir, versions);
  const manifest = readProjectManifest(targetDir);
  const planned = [];
  if (manifest.hasDesktopCarrier) {
    planned.push(plannedFile(targetDir, MANAGED_WORKFLOW_PATH, managedAppReleaseWorkflowSource()));
  }
  if (manifest.public_slug) planned.push(planHostedWorkflow(targetDir));
  if (manifest.publishesStorefront) planned.push(planStorefrontWorkflow(targetDir));
  const current = assertProjectLifecycleCurrent(targetDir, effective, { managed: true, sources: planSources(targetDir, planned) });
  for (const target of Object.keys(current.targets)) selectBuildOwner(current.manifest, current.files.packageJson, target);
  return planned;
}

function ownershipHandoverMessage(handover) {
  if (handover.file === 'missing') {
    return `${handover.path} now belongs to the App and is missing; add the App's own ${handover.path} before packaging.`;
  }
  const kept = `${handover.path} now belongs to the App; sync keeps it unchanged and will not rewrite it.`;
  return handover.earlierScaffoldContent && handover.path === 'LICENSE'
    ? `${kept} It still holds the text the earlier scaffold wrote: replace it with the App's own license and copyright holder.`
    : kept;
}

function emitOwnershipHandovers(handovers, options) {
  if (options.json) return;
  for (const handover of handovers) process.stdout.write(`[nimi-app] ${ownershipHandoverMessage(handover)}\n`);
}

function stableInputJson(value) {
  if (Array.isArray(value)) return JSON.stringify(value.map((item) => JSON.parse(stableInputJson(item))));
  if (value && typeof value === 'object') {
    return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map((key) => [key, JSON.parse(stableInputJson(value[key]))])));
  }
  return JSON.stringify(value);
}

function executeProjectPlan(targetDir, options, versions, runners, plan, scaffold) {
  const uniquePlanned = [...new Map(plan.planned.map((entry) => [entry.path, entry])).values()];
  if (scaffold) validateManagedAppFiles(targetDir, scaffold.snapshot, planSources(targetDir, uniquePlanned));
  validateProjectPlan(targetDir, versions, uniquePlanned, Boolean(scaffold));
  const handovers = scaffold?.handovers ?? [];
  const dependencyChanges = expectedNimiDependencies(versions, plan.combination, plan.packageJson, { requireKit: plan.manifest.hasNative })
    .flatMap(({ name, section, version }) => {
      const declared = plan.packageJson[section]?.[name] ?? null;
      const from = declared === version ? scaffold?.previousDependencies?.[name] ?? declared : declared;
      return from === version ? [] : [{ name, from, to: version, kind: section === 'devDependencies' ? 'tool' : 'mainline' }];
    });
  const manual = plan.toolchainUpdates.filter((update) => update.manual);
  const preview = {
    dependencyChanges,
    toolchainUpdates: plan.toolchainUpdates,
    readyToApply: manual.length === 0,
    ok: true,
    command: options.adopt ? 'init' : 'sync',
    dir: targetDir,
    managed: Boolean(scaffold),
    appId: plan.manifest.app_id,
    carriers: [...plan.manifest.carriers],
    dryRun: options.dryRun === true,
    skillPath: LIFECYCLE_SKILL_PATH,
    changes: describeChanges(targetDir, uniquePlanned),
    ownerSteps: lifecycleOwnerSteps(versions),
    nextSteps: [
      ...plan.toolchainUpdates.filter((dep) => dep.lockedAffected && dep.from === dep.to && !dep.manual).map((dep) => `pnpm update ${dep.name}`),
      'pnpm install',
      'nimi-app sync',
      'nimi-app check',
    ],
    dependencyCombination: describeCombination(plan.combination),
    ...(scaffold ? { ownershipHandover: handovers } : {}),
  };
  if (!options.json) {
    for (const dep of dependencyChanges) process.stdout.write(`[nimi-app] ${dep.kind}: ${dep.name} ${dep.from ?? '(unset)'} -> ${dep.to}\n`);
    for (const dep of plan.toolchainUpdates) {
      const action = dep.manual ? 'select a patched range manually' : `sync target ${dep.to}`;
      process.stdout.write(`[nimi-app] ${dep.name}: declared ${dep.from}, locked ${dep.locked ?? '(unresolved)'}, ${action} (fix ${dep.fixedVersion})\n`);
    }
  }
  if (options.dryRun) {
    emitOwnershipHandovers(handovers, options);
    return emitResult(preview, options, `${preview.command} preview: ${preview.changes.map((file) => `${file.action} ${file.path}`).join(', ') || 'no app-tools changes'}`);
  }
  if (manual.length) {
    throw new Error(`Select a patched dependency in package.json before sync: ${manual.map((dep) => `${dep.name}@${dep.from} (fixed in ${dep.fixedVersion})`).join(', ')}`);
  }
  const nimicoding = runNimicodingSync(targetDir, 'apply', runners);
  const lockPath = path.join(targetDir, SCAFFOLD_LOCK_PATH);
  const lockFile = uniquePlanned.find((file) => file.path === lockPath);
  const synchronizedFiles = applyProjectFiles(targetDir, [
    ...uniquePlanned.filter((file) => file !== lockFile),
    ...planLifecycleGuidance(targetDir),
  ]);
  assertProjectLifecycleCurrent(targetDir, versions, { managed: Boolean(scaffold) });
  if (scaffold && lockFile) {
    validateManagedAppFiles(targetDir, scaffold.snapshot);
    synchronizedFiles.push(...applyProjectFiles(targetDir, [lockFile]));
  }
  validateAppProject(targetDir, { silent: true }, versions, runners);
  emitOwnershipHandovers(handovers, options);
  if (!options.json && (dependencyChanges.length || plan.toolchainUpdates.length)) {
    process.stdout.write(`[nimi-app] Next: ${preview.nextSteps.join(' -> ')}\n`);
  }
  return emitResult({ ...preview, synchronizedFiles, nimicodingSync: nimicoding?.summary || null }, options, `${preview.command} completed for ${targetDir}`);
}

export function syncAppProject(cwd, options = {}, versions, runners = {}) {
  const targetDir = resolveTargetDir(cwd, options);
  assertNoRetiredScaffoldState(targetDir);
  const guidance = planLifecycleGuidance(targetDir);
  const managed = existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH));
  const effective = managed ? managedProjectVersions(targetDir, versions, { upgradeToMainline: true }) : versions;
  const scaffold = managed ? planManagedAppSync(targetDir, {}, effective) : null;
  const base = scaffold?.planned || [];
  const plan = buildExistingSubmittedAppSyncPlan(targetDir, effective, planSources(targetDir, base), managed);
  plan.planned = [...base, ...plan.planned, ...guidance];
  return executeProjectPlan(targetDir, options, effective, runners, plan, scaffold);
}

function adoptionSources(targetDir, options) {
  const input = options.input ? readJsonFile(path.resolve(targetDir, options.input), 'adoption input') : {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('adoption input must contain an object');
  }
  for (const key of Object.keys(input)) {
    if (key !== 'manifest') {
      throw new Error(`adoption input contains unsupported field: ${key} (only manifest is supported)`);
    }
  }
  const sources = new Map();
  if (Object.hasOwn(input, 'manifest')) {
    if (!input.manifest || typeof input.manifest !== 'object' || Array.isArray(input.manifest)) {
      throw new Error('adoption input manifest must contain an object');
    }
    if (existsSync(path.join(targetDir, 'nimi.app.yaml'))) {
      const existing = parseYamlFile(readProjectText(targetDir, 'nimi.app.yaml'), 'nimi.app.yaml');
      if (stableInputJson(existing) !== stableInputJson(input.manifest)) {
        throw new Error('Adoption input conflicts with nimi.app.yaml');
      }
    } else {
      sources.set('nimi.app.yaml', stringifyYaml(input.manifest, { lineWidth: 0 }));
    }
  }
  return sources;
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-008
export function adoptAppProject(cwd, options = {}, versions, runners = {}) {
  const targetDir = resolveTargetDir(cwd, options);
  assertNoRetiredScaffoldState(targetDir);
  if (existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH))) {
    throw new Error('Existing-App adoption cannot replace fresh scaffold lock. Use nimi-app init or sync for this scaffold.');
  }
  const guidance = planLifecycleGuidance(targetDir);
  const sources = adoptionSources(targetDir, options);
  let plan;
  try {
    plan = buildExistingSubmittedAppSyncPlan(targetDir, versions, sources);
  } catch (cause) {
    throw new Error(`${cause.message}. Prepare the real App-owned Host and build/test inputs using ${LIFECYCLE_SKILL_PATH}`, { cause });
  }
  const files = readProjectPackage(targetDir, sources);
  const targets = resolveBuildTargetsFromManifest(plan.manifest, files.packageJson);
  const testCommand = resolveTestCommandFromManifest(plan.manifest, files.packageJson);
  const commands = [
    ...(testCommand ? [testCommand] : []),
    ...Object.values(targets).map((entry) => entry.build_command),
  ];
  for (const command of commands) {
    const script = command.match(/^pnpm\s+run\s+([^\s]+)(?:\s|$)/u)?.[1];
    if (script && (!files.packageJson.scripts?.[script] || /\bnimi-app\s+(?:test|build)\b/u.test(files.packageJson.scripts[script]))) {
      throw new Error(`Adoption requires an actual non-recursive package script: ${script}`);
    }
  }
  const established = hasLifecycleGuidanceOwner(targetDir);
  plan.planned.push(
    ...[...sources].map(([relativePath, content]) => plannedFile(targetDir, relativePath, content)),
    ...guidance,
  );
  if (!established) {
    for (const file of plan.planned.filter((entry) => path.relative(targetDir, entry.path).split(path.sep).join('/') === MANAGED_WORKFLOW_PATH)) {
      if (file.previous !== null && !matchesProjectContent(file.content, file.previous)) {
        throw new Error(`Unknown adoption file collision: ${MANAGED_WORKFLOW_PATH}`);
      }
    }
  }
  return executeProjectPlan(targetDir, { ...options, adopt: true }, versions, runners, plan, null);
}

export function checkAppProject(cwd, options = {}, versions, runners = {}) {
  const targetDir = resolveTargetDir(cwd, options);
  assertNoRetiredScaffoldState(targetDir);
  const managed = existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH));
  const effective = managed ? managedProjectVersions(targetDir, versions) : versions;
  const existingState = managed
    ? null
    : assertProjectLifecycleCurrent(targetDir, effective, { requireInstalledLock: true, production: options.production === true, managed, toolVersions: versions });
  const validation = validateAppProject(cwd, { dir: targetDir, silent: true }, effective, runners);
  let nimicoding = null;
  if (!managed) nimicoding = runNimicodingSync(targetDir, 'check', runners);
  const { manifest, targets, combination } = existingState
    || assertProjectLifecycleCurrent(targetDir, effective, { requireInstalledLock: true, production: options.production === true, managed, toolVersions: versions });

  if (options.production === true) {
    if (!manifest.hasDesktopCarrier && manifest.hasWeb && !manifest.public_slug) {
      throw new Error('Web release preflight requires a hosted public_slug; use development check for other Web sources.');
    }
    for (const target of Object.keys(targets)) {
      if (target !== 'web') readAppInfo(targetDir, target);
    }
  }

  const safetyProfile = manifest.safety_profile ? 'declared' : 'undeclared';
  if (options.production === true && !options.json && safetyProfile === 'undeclared') {
    process.stdout.write('[nimi-app] safety_profile is not declared in nimi.app.yaml; local builds, private packages and local import remain usable. Whether a public submission requires the declaration is determined by the current Registry admission policy.\n');
  }
  const warnings = validation.warnings ?? [];
  if (!options.json) {
    for (const warning of warnings) {
      process.stdout.write(`[nimi-app] warning (${warning.code}): ${warning.message}\n`);
    }
  }
  return emitResult({
    ok: true,
    command: 'check',
    dir: targetDir,
    production: options.production === true,
    managed,
    appId: manifest.app_id,
    profile: manifest.profile,
    carriers: [...manifest.carriers],
    safetyProfile,
    dependencyCombination: describeCombination(combination),
    targets: Object.keys(targets).sort(),
    warnings,
    checkedManagedFiles: validation.checkedManagedFiles,
    checkedExistingFiles: validation.checkedExistingFiles,
    nimicodingSync: nimicoding?.summary || null,
  }, options, `check passed for ${targetDir}`);
}

export async function testAppProject(cwd, options = {}, runners = {}) {
  const targetDir = resolveTargetDir(cwd, options);
  assertNoRetiredScaffoldState(targetDir);
  const manifest = readProjectManifest(targetDir);
  const { packageJson } = readProjectPackage(targetDir);
  const testCommand = resolveTestCommandFromManifest(manifest, packageJson);
  if (!testCommand) {
    return emitResult({
      ok: true,
      command: 'test',
      dir: targetDir,
      skipped: true,
      ownerCommand: null,
      reason: 'build.test_command is optional for native carriers and no test script is configured',
    }, options, `test skipped (no test_command configured for native carrier) for ${targetDir}`);
  }
  if (
    testCommand === 'pnpm run test:app'
    && packageJson.scripts?.['test:app'] === 'node --test test/*.test.mjs'
    && globSync('test/*.test.mjs', { cwd: targetDir }).length === 0
  ) {
    throw new Error('No App tests found. Add a business test under test/*.test.mjs or configure the App-owned test:app script.');
  }
  const result = await runOwnerCommand(targetDir, 'test', testCommand, options, runners);
  return emitResult({
    ok: true,
    command: 'test',
    dir: targetDir,
    ownerCommand: testCommand,
    ...(options.json ? { stdout: result.stdout || '', stderr: result.stderr || '' } : {}),
  }, options, `test passed for ${targetDir}`);
}

export async function buildAppProject(cwd, options = {}, runners = {}) {
  const targetDir = resolveTargetDir(cwd, options);
  assertNoRetiredScaffoldState(targetDir);
  const manifest = readProjectManifest(targetDir);
  const { packageJson } = readProjectPackage(targetDir);
  const selected = selectBuildOwner(manifest, packageJson, options.target);
  if (options.production === true && selected.target === 'web') {
    throw new Error('For a hosted Web release, use nimi-app check --production and your build:release script. Use nimi-app build for ordinary static output.');
  }
  if (options.production === true) {
    assertPublishedNimiDependencies(targetDir);
    readAppInfo(targetDir, selected.target);
  }
  if (manifest.hasNative && selected.target !== 'web' && selected.target !== 'android') writeElectronHostProjection(targetDir, manifest);
  const buildEnv = selected.target === 'web' ? { NIMI_APP_CARRIER: 'web' } : null;
  const result = await runOwnerCommand(targetDir, 'build', selected.command, options, runners, buildEnv);
  assertBuiltRuntimeEntry(targetDir, selected);
  return emitResult({
    ok: true,
    command: 'build',
    dir: targetDir,
    target: selected.target,
    ownerCommand: selected.command,
    ...(options.json ? { stdout: result.stdout || '', stderr: result.stderr || '' } : {}),
  }, options, `build completed for ${selected.target}`);
}

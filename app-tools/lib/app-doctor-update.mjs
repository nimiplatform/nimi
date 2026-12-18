import { hasStaticProviderModelSetting } from './app-ast-checks.mjs';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { assertManifestAppAccessDeclaration } from './app-access-declaration.mjs';
import { runAppAstChecks } from './app-ast-checks.mjs';
import { NIMI_CODING_PACKAGE } from './app-dependency-combinations.mjs';
import { readAppIntroduction, readAppStorefront } from './app-info.mjs';
import { assertLifecycleGuidanceCurrent, LIFECYCLE_SKILL_PATH, lifecycleOwnerSteps, planLifecycleGuidance } from './app-lifecycle-guidance.mjs';
import { parseAppManifestV2 } from './app-manifest-v2.mjs';
import { applyProjectFiles, describeChanges, normalizedProjectText, plannedFile } from './app-project-files.mjs';
import {
  APP_AUTHOR_DECLARATION_FIELDS,
  SCAFFOLD_APP_OWNED_HANDOVER_PATHS,
  SCAFFOLD_LOCK_PATH,
  SCAFFOLD_LOCK_VERSION,
  SCAFFOLD_RETIRED_INTENT_PATH,
  SCAFFOLD_VERSION,
  SUPPORTED_APP_SCAFFOLD_PROFILES,
  buildAppScaffoldSnapshotFromProject,
  hashScaffoldManagedContent,
  managedAppReleaseWorkflowSource,
} from './app-scaffold.mjs';
import { readMobileDevelopment } from './mobile-development.mjs';
import { readLocalWebDevelopment, readWebDevelopment } from './web-development.mjs';

const SCAN_EXCLUDED_ANY_DEPTH_DIRS = new Set(['.git', 'node_modules']);
const SCAN_EXCLUDED_ROOT_DIRS = new Set([
  '.turbo',
  '.vite',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  'build',
  'coverage',
  'dist',
  'dist-electron',
  'dist-electron-package',
  'dist-mobile',
  'dist-mobile-release',
  'dist-web',
  'docs',
  'out',
  'target',
  '.tmp',
]);
const SCAN_EXCLUDED_FILES = new Set(['Cargo.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']);
const TEXT_EXTENSIONS = new Set(['.cjs', '.js', '.json', '.jsx', '.mjs', '.rs', '.toml', '.ts', '.tsx', '.vue', '.yaml', '.yml']);
const PROVIDER_MODEL_SOURCE_PATTERN = /\.(?:[cm]?[jt]sx?|vue)$/iu;
const PROTECTED_RUNTIME_GRPC_SOURCE_PATTERN = /\.(?:[cm]?[jt]sx?|vue|rs)$/iu;
const PROTECTED_RUNTIME_GRPC_CLIENT_PATTERN = /@grpc\/grpc-js|\bgrpc\.credentials\.createInsecure\s*\(/u;
const PROTECTED_RUNTIME_GRPC_TARGET_PATTERN = /\bnimi\.runtime\.v\d+\b|runtime\/v\d+\/|runtime-protobuf|@nimiplatform\/runtime|\bRuntime(?:Ai|Auth|App|Agent|Grant|Model|Workflow|Knowledge|Memory|Local|Connector|Audit|System|Health)Service\b|\b(?:NIMI_RUNTIME|nimiRuntime|nimi[_-]runtime|runtimeEndpoint|protectedRuntime|runtime[_-]?grpc)\b|\b(?:127\.0\.0\.1|localhost|\[::1\]):46371\b|['"`]x-nimi-/iu;
const PROTECTED_RUNTIME_GRPC_USAGE_CALL_PATTERN = /\b(?:createInsecure|makeGenericClientConstructor|loadPackageDefinition|ChannelCredentials|Metadata|Client)\b/u;
const PROVIDER_MODEL_HARDCODING_PROVIDERS = Object.freeze([
  'openai',
  'anthropic',
  'gemini',
  'mistral',
  'llama',
  'deepseek',
  'qwen',
  'cohere',
  'groq',
  'xai',
  'grok',
  'perplexity',
  'ollama',
]);
const PROVIDER_MODEL_HARDCODING_MODEL_FAMILIES = Object.freeze([
  String.raw`claude(?:-[a-z0-9][a-z0-9._-]*)+`,
  String.raw`gemini(?:[/-][a-z0-9][a-z0-9._-]*)+`,
  String.raw`gpt-(?:[a-z0-9][a-z0-9._-]*)?`,
  String.raw`mistral(?:-[a-z0-9][a-z0-9._-]*)*`,
  String.raw`llama(?:[-.][a-z0-9][a-z0-9._-]*|[0-9][a-z0-9._-]*)?`,
  String.raw`deepseek(?:-[a-z0-9][a-z0-9._-]*)*`,
  String.raw`qwen(?:[-.][a-z0-9][a-z0-9._-]*|[0-9][a-z0-9._-]*)?`,
  String.raw`cohere(?:-[a-z0-9][a-z0-9._-]*)*`,
  String.raw`groq(?:-[a-z0-9][a-z0-9._-]*)*`,
  String.raw`xai(?:-[a-z0-9][a-z0-9._-]*)*`,
  String.raw`grok(?:-[a-z0-9][a-z0-9._-]*)*`,
  String.raw`perplexity(?:-[a-z0-9][a-z0-9._-]*)*`,
  String.raw`ollama(?:-[a-z0-9][a-z0-9._-]*)*`,
]);
const LOCAL_DEVELOPMENT_BYPASS_LABELS = new Set([
  'Realm permission grant REST bypass endpoint',
  'Realm raw request bypass',
  'app-owned refresh token provider',
  'app-owned protected Runtime gRPC client',
  'app-owned Runtime endpoint custody',
  'renderer or app storage of protected material',
  'environment custody of protected material',
  'renderer launch binding custody',
  'installed-app developer registration bypass',
  'Desktop private import',
  'Runtime private import',
  'generated private Runtime client',
]);

function resolveTargetDir(cwd, options = {}) {
  return path.resolve(cwd, String(options.dir || '').trim() || '.');
}

function readJsonFile(filePath, label = 'JSON file') {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${label}: ${filePath}: ${message}`);
  }
}

function readLock(targetDir) {
  const lockPath = path.join(targetDir, SCAFFOLD_LOCK_PATH);
  if (!existsSync(lockPath)) {
    throw new Error(`Missing initialized scaffold lock: ${SCAFFOLD_LOCK_PATH}. Run pnpm install, then pnpm run init.`);
  }
  return readJsonFile(lockPath, 'scaffold lock');
}

function assertSupportedLock(lock) {
  if (lock?.lockVersion !== SCAFFOLD_LOCK_VERSION) {
    throw new Error(`Unsupported scaffold lock version: ${String(lock?.lockVersion || 'missing')}. Requires lockVersion ${SCAFFOLD_LOCK_VERSION}.`);
  }
  if (lock?.scaffoldVersion !== SCAFFOLD_VERSION) {
    throw new Error(`Unsupported scaffold version: ${String(lock?.scaffoldVersion || 'missing')}. Migrate to ${SCAFFOLD_VERSION} before sync.`);
  }
  if (!SUPPORTED_APP_SCAFFOLD_PROFILES.includes(lock?.profile)) {
    throw new Error(`Unsupported scaffold profile: ${String(lock?.profile || 'missing')}`);
  }
  if (!lock.appId || !lock.appTitle || !lock.version || !Array.isArray(lock.carriers) || lock.carriers.length === 0) {
    throw new Error('Scaffold lock missing app identity or carriers');
  }
}

function sortedObject(value) {
  if (Array.isArray(value)) return value.map(sortedObject);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort((left, right) => left.localeCompare(right))
      .map((key) => [key, sortedObject(value[key])]),
  );
}

function stableStringify(value) {
  return JSON.stringify(sortedObject(value));
}

function assertSameJson(actual, expected, label) {
  if (stableStringify(actual) !== stableStringify(expected)) {
    throw new Error(`${label} does not match current scaffold generator`);
  }
}

function readCurrentManifestSource(targetDir, plannedSources) {
  if (plannedSources?.has('nimi.app.yaml')) {
    return Buffer.from(plannedSources.get('nimi.app.yaml')).toString('utf8');
  }
  const manifestPath = path.join(targetDir, 'nimi.app.yaml');
  if (!existsSync(manifestPath)) {
    throw new Error('Missing nimi.app.yaml');
  }
  return readFileSync(manifestPath, 'utf8');
}

function expectedSnapshotFromLock(lock, versions, targetDir, { useCurrentDisplayName = false } = {}) {
  assertSupportedLock(lock);
  const manifestSource = readCurrentManifestSource(targetDir);
  const parsedManifest = parseAppManifestV2(manifestSource);
  const packageJson = readJsonFile(path.join(targetDir, 'package.json'), 'package.json');

  const snapshot = buildAppScaffoldSnapshotFromProject({
    manifest: parsedManifest,
    packageJson,
    versions,
    appTitleOverride: useCurrentDisplayName ? parsedManifest.display_name : lock.appTitle,
  });

  for (const [field, label] of [
    ['profile', 'profile'],
    ['carriers', 'carriers'],
    ['appId', 'App ID'],
    ['packageName', 'package name'],
    ['cargoPackageName', 'Cargo package name'],
    ['nativeBundleIdentifier', 'native bundle identifier'],
  ]) {
    if (stableStringify(snapshot[field]) !== stableStringify(lock[field])) {
      throw new Error(`Scaffold ${label} is immutable; create a fresh scaffold to change it`);
    }
  }
  return snapshot;
}

function projectHashClasses(entries) {
  return Object.fromEntries(
    Object.entries(entries || {}).map(([relativePath, entry]) => [
      relativePath,
      { class: entry?.class || '' },
    ]),
  );
}

function ensureLockMatchesCurrentGenerator(lock, snapshot) {
  assertSameJson(lock.scaffoldVersion, snapshot.lock.scaffoldVersion, 'Scaffold version');
  assertSameJson(lock.carriers, snapshot.lock.carriers, 'App carriers');
  assertSameJson(lock.appIdentity, snapshot.lock.appIdentity, 'App identity');
  assertSameJson(lock.version, snapshot.lock.version, 'App version');
  assertSameJson(lock.packageName, snapshot.lock.packageName, 'Package name');
  assertSameJson(lock.packageAuthor, snapshot.lock.packageAuthor, 'Package author');
  assertSameJson(lock.cargoPackageName, snapshot.lock.cargoPackageName, 'Cargo package name');
  assertSameJson(lock.nativeBundleIdentifier, snapshot.lock.nativeBundleIdentifier, 'Native bundle identifier');
  assertSameJson(lock.managedFileTaxonomy, snapshot.lock.managedFileTaxonomy, 'Managed file taxonomy');
  assertSameJson(lock.managedFileHashes, snapshot.lock.managedFileHashes, 'Managed file hashes');
  assertSameJson(
    projectHashClasses(lock.appOwnedInitialHashes),
    projectHashClasses(snapshot.lock.appOwnedInitialHashes),
    'App-owned taxonomy',
  );
  assertSameJson(lock.semantics, snapshot.lock.semantics, 'Scaffold semantics');
}

function isExcludedScanDir(name, depth) {
  if (SCAN_EXCLUDED_ANY_DEPTH_DIRS.has(name)) return true;
  return depth === 0 && (SCAN_EXCLUDED_ROOT_DIRS.has(name) || name.startsWith('dist-') || name.startsWith('.next-'));
}

function isNestedFrameworkBuildDir(name, fullPath) {
  if (name === '.next' || name.startsWith('.next-')) {
    return [fullPath, path.join(fullPath, 'dev')].some((output) => (
      statSync(path.join(output, 'build-manifest.json'), { throwIfNoEntry: false })?.isFile()
      && statSync(path.join(output, 'routes-manifest.json'), { throwIfNoEntry: false })?.isFile()
      && statSync(path.join(output, 'server'), { throwIfNoEntry: false })?.isDirectory()
      && statSync(path.join(output, 'static'), { throwIfNoEntry: false })?.isDirectory()
    ));
  }
  if (name === '.nuxt') {
    const hasNuxtDts = statSync(path.join(fullPath, 'nuxt.d.ts'), { throwIfNoEntry: false })?.isFile();
    const hasNuxtJson = statSync(path.join(fullPath, 'nuxt.json'), { throwIfNoEntry: false })?.isFile();
    const hasNuxtTypesOrTsconfig = statSync(path.join(fullPath, 'types'), { throwIfNoEntry: false })?.isDirectory()
      || statSync(path.join(fullPath, 'tsconfig.json'), { throwIfNoEntry: false })?.isFile();
    return Boolean(hasNuxtDts && (hasNuxtJson || hasNuxtTypesOrTsconfig));
  }
  return false;
}

function isExcludedRelativeScanDir(relativeDir) {
  const normalized = relativeDir.replace(/\\/gu, '/');
  return (
    /(?:^|\/)android\/app\/src\/main\/assets\/public(?:\/|$)/u.test(normalized)
    || /(?:^|\/)android\/(?:.+\/)?build(?:\/|$)/u.test(normalized)
    || /(?:^|\/)apps\/[^/]+\/out(?:\/|$)/u.test(normalized)
    || /(?:^|\/)src\/dist(?:\/|$)/u.test(normalized)
    || /(?:^|\/)\.output(?:\/|$)/u.test(normalized)
  );
}

function isScannedTextPath(relativePath) {
  const parts = relativePath.split('/');
  const relativeDir = parts.slice(0, -1).join('/');
  return !parts.slice(0, -1).some((part, index) => isExcludedScanDir(part, index))
    && !isExcludedRelativeScanDir(relativeDir)
    && !SCAN_EXCLUDED_FILES.has(parts.at(-1))
    && !/^\.nimi\/(?:config|contracts|methodology|spec|local|cache)\//u.test(relativePath)
    && TEXT_EXTENSIONS.has(path.extname(relativePath));
}

function collectTextFiles(rootDir) {
  const results = [];
  const walk = (currentDir, depth = 0) => {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        const relativeDir = path.relative(rootDir, fullPath).split(path.sep).join('/');
        if (isExcludedScanDir(entry.name, depth)) continue;
        if (isExcludedRelativeScanDir(relativeDir)) continue;
        if (depth > 0 && isNestedFrameworkBuildDir(entry.name, fullPath)) continue;
        if (existsSync(path.join(fullPath, '.git'))) continue;
        if (existsSync(path.join(fullPath, 'pyvenv.cfg'))) continue;
        walk(fullPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const relativePath = path.relative(rootDir, fullPath).split(path.sep).join('/');
      if (!isScannedTextPath(relativePath)) continue;
      const stat = statSync(fullPath);
      if (stat.size > 1024 * 1024) continue;
      results.push(fullPath);
    }
  };
  walk(rootDir);
  return results;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildProviderModelHardcodingPattern() {
  const providerAlternation = PROVIDER_MODEL_HARDCODING_PROVIDERS.map(escapeRegExp).join('|');
  const modelAlternation = PROVIDER_MODEL_HARDCODING_MODEL_FAMILIES.join('|');
  const providerOrModelAlternation = `(?:${providerAlternation}|(?:(?:${providerAlternation})\\/)?(?:${modelAlternation}))`;
  return new RegExp(`^${providerOrModelAlternation}$`, 'iu');
}

function buildForbiddenPatterns() {
  return [
    ['first-party helper in third-party scaffold', /createLocalFirstPartyRuntimePlatformClient/],
    ['Realm permission grant REST bypass endpoint', /\/api\/human\/me\/permission-grants/],
    ['Realm raw request bypass', /\b(?:raw|unsafeRaw)\.request(?:<[\s\S]*?>)?\s*\(/],
    ['direct Realm permission grant module access', /\.permissionGrants\./],
    ['direct Realm permission grant method', /\b(?:listMyAppPermissionGrants|getMyAppPermissionGrant(?:Status|Projection)?|requestMyAppPermissionGrant|revokeMyAppPermissionGrant)\s*\(/],
    ['app-owned refresh token provider', /refreshTokenProvider/],
    ['app-owned protected Runtime gRPC client', PROTECTED_RUNTIME_GRPC_CLIENT_PATTERN],
    ['app-owned Runtime endpoint custody', /\b(?:NIMI_RUNTIME_ENDPOINT|runtimeEndpoint)\b/],
    ['renderer or app storage of protected material', /\b(?:localStorage|sessionStorage)\.setItem\s*\([^)]{0,160}(?:nimi[_-]?(?:access|refresh)?[_-]?token|launch[_-]?ticket|protected[_-]?session|(?:nimi|runtime)[^);]{0,80}(?:token|credential)|(?:token|credential)[^);]{0,80}(?:nimi|runtime))/iu],
    ['environment custody of protected material', /\bNIMI_[A-Z0-9_]*(?:TOKEN|TICKET|SESSION|CREDENTIAL)(?:_ID|_SECRET)?\b/],
    ['provider/model hardcoding', buildProviderModelHardcodingPattern()],
    ['external principal installed-app posture', /\bACCOUNT_CALLER_MODE_EXTERNAL_PRINCIPAL\b/],
    ['renderer launch binding custody', /\b(?:launchNonce|releaseDescriptorRef|launchBinding)\b/],
    ['installed-app developer registration bypass', /(?:developerRegistration\s*:\s*true[\s\S]{0,160}third-party-nimi-app|third-party-nimi-app[\s\S]{0,160}developerRegistration\s*:\s*true)/],
    ['Desktop private import', /\bfrom\s+['"`]([^'"`\r\n]*apps\/desktop\/[^'"`\r\n]*)['"`]/u],
    ['Runtime private import', /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"`](?:(?:\.{1,2}\/|@nimiplatform\/|@\/|~\/|#|\/)(?:[^'"`\r\n]*\/)?)?runtime\/internal\//u],
    ['generated private Runtime client', /\bfrom\s+['"`][^'"`]*(?:@nimiplatform\/runtime\/generated\/private-client|runtime\/generated\/private|generated\/private-client)/],
    ['forbidden installed-app shell capability', /\b(?:auth\.session(?:Load|Save|Clear)|local-agent\.runtimeTrustedCaller|platform-projection\.get|tauri-only\.commands)\b/],
  ];
}

function hasProtectedRuntimeGrpcClientUsage(text, relativePath) {
  if (!PROTECTED_RUNTIME_GRPC_SOURCE_PATTERN.test(relativePath)) return false;
  if (PROTECTED_RUNTIME_GRPC_CLIENT_PATTERN.test(text) && PROTECTED_RUNTIME_GRPC_TARGET_PATTERN.test(text)) {
    return true;
  }
  return PROTECTED_RUNTIME_GRPC_TARGET_PATTERN.test(text)
    && PROTECTED_RUNTIME_GRPC_USAGE_CALL_PATTERN.test(text)
    && /\bgrpc\b|ChannelCredentials|makeGenericClientConstructor|loadPackageDefinition/iu.test(text);
}

function importsOnlyAppDesktopSources(root, importer, source, pattern, projectFiles) {
  const projectRoot = realpathSync(root);
  const sourceFile = path.join(projectRoot, importer);
  for (const [, specifier] of source.matchAll(new RegExp(pattern.source, 'gu'))) {
    if (!/^\.{1,2}\//u.test(specifier)) return false;
    const literal = path.resolve(path.dirname(sourceFile), specifier);
    const target = statSync(literal, { throwIfNoEntry: false })?.isFile()
      ? literal
      : ts.resolveModuleName(specifier, sourceFile, { moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true }, ts.sys).resolvedModule?.resolvedFileName;
    if (!target || !projectFiles.has(path.relative(projectRoot, realpathSync(target)).split(path.sep).join('/'))) return false;
  }
  return true;
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-016b
function scanForbiddenPatterns(targetDir, selectedLabels = null, plannedSources) {
  const findings = [];
  const patterns = buildForbiddenPatterns();
  const testFileAllowedLabels = new Set([
    'renderer launch binding custody',
    'installed-app developer registration bypass',
    'forbidden installed-app shell capability',
    'Desktop private import',
    'Runtime private import',
    'generated private Runtime client',
    'external principal installed-app posture',
    'app-owned protected Runtime gRPC client',
    'app-owned Runtime endpoint custody',
    'renderer or app storage of protected material',
    'environment custody of protected material',
  ]);
  const relativePaths = new Set(collectTextFiles(targetDir).map((filePath) => path.relative(targetDir, filePath).split(path.sep).join('/')));
  for (const [relativePath, content] of plannedSources || []) {
    if (content !== null && isScannedTextPath(relativePath) && Buffer.byteLength(content) <= 1024 * 1024) relativePaths.add(relativePath);
  }
  for (const relativePath of relativePaths) {
    if (plannedSources?.has(relativePath) && plannedSources.get(relativePath) === null) continue;
    const content = plannedSources?.has(relativePath)
      ? Buffer.from(plannedSources.get(relativePath))
      : readFileSync(path.join(targetDir, relativePath));
    const text = content.toString('utf8');
    const isManagedReleaseWorkflow = relativePath === '.github/workflows/nimi-app-release.yml'
      && text.replaceAll('\r\n', '\n') === managedAppReleaseWorkflowSource();
    const isTestFile = /^(?:test|tests)\//.test(relativePath) || /(?:^|\/)\w[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(relativePath);
    const isAgentSkillReference = /^(?:\.agents|\.claude)\/skills\//.test(relativePath);
    for (const [label, pattern] of patterns) {
      if (selectedLabels && !selectedLabels.has(label)) continue;
      if (selectedLabels && (isTestFile || isAgentSkillReference)) continue;
      if (label === 'provider/model hardcoding' && (isTestFile || !PROVIDER_MODEL_SOURCE_PATTERN.test(relativePath))) continue;
      if (isTestFile && testFileAllowedLabels.has(label)) continue;
      if (label === 'environment custody of protected material' && isManagedReleaseWorkflow) continue;
      const matched = label === 'provider/model hardcoding'
        ? hasStaticProviderModelSetting(text, relativePath, pattern)
        : label === 'app-owned protected Runtime gRPC client'
          ? hasProtectedRuntimeGrpcClientUsage(text, relativePath)
          : pattern.test(text);
      if (matched) {
        if (label === 'Desktop private import'
          && importsOnlyAppDesktopSources(targetDir, relativePath, text, pattern, relativePaths)) continue;
        findings.push(`${relativePath}: ${label}`);
      }
    }
  }
  return findings;
}

function assertRequiredSupportFiles(targetDir, snapshot) {
  const missing = [];
  for (const file of snapshot.files) {
    if (!snapshot.lock.managedFileHashes[file.path]) continue;
    if (!existsSync(path.join(targetDir, file.path))) missing.push(file.path);
  }
  if (missing.length > 0) {
    throw new Error(`Missing required scaffold support files: ${missing.join(', ')}`);
  }
}

function assertElectronLocalDevelopmentManifest(manifest) {
  const sourceDirectory = manifest?.local_development?.electron?.host_source_directory;
  if (sourceDirectory !== undefined && (typeof sourceDirectory !== 'string'
    || sourceDirectory.trim() !== sourceDirectory || /[\\:\r\n\0]/u.test(sourceDirectory)
    || sourceDirectory.split('/').some((segment) => !segment || segment === '.' || segment === '..'))) {
    throw new Error('nimi.app.yaml local_development.electron.host_source_directory must be a canonical project-relative directory');
  }
  const rendererOrigin = manifest?.local_development?.electron?.renderer_origin;
  if (typeof rendererOrigin !== 'string' || rendererOrigin.trim() !== rendererOrigin) {
    throw new Error('nimi.app.yaml must declare local_development.electron.renderer_origin');
  }
  let parsed;
  try {
    parsed = new URL(rendererOrigin);
  } catch {
    throw new Error('nimi.app.yaml local_development.electron.renderer_origin must be a canonical loopback origin');
  }
  if (
    parsed.protocol !== 'http:'
    || parsed.hostname !== '127.0.0.1'
    || !parsed.port
    || parsed.username
    || parsed.password
    || parsed.pathname !== '/'
    || parsed.search
    || parsed.hash
    || rendererOrigin !== parsed.origin
  ) {
    throw new Error('nimi.app.yaml local_development.electron.renderer_origin must be a canonical 127.0.0.1 origin');
  }
  return parsed.origin;
}

function assertDeclaredHostSourceDirectory(targetDir, manifest) {
  const relative = manifest?.local_development?.electron?.host_source_directory;
  if (relative === undefined) return;
  try {
    const root = realpathSync(targetDir);
    const source = realpathSync(path.join(root, relative));
    const contained = path.relative(root, source);
    if (!contained || contained === '..' || contained.startsWith(`..${path.sep}`)
      || path.isAbsolute(contained) || !statSync(source).isDirectory()) throw new Error('outside project');
  } catch {
    throw new Error('nimi.app.yaml local_development.electron.host_source_directory must exist inside this project');
  }
}

function assertOfficialDevelopmentEntrypoints(rendererOrigin, packageJson, managed = true, hasNative = false, isHybridNative = false) {
  const scripts = packageJson?.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
    throw new Error('package.json scripts are required');
  }
  const rendererPort = new URL(rendererOrigin).port;
  const expectedDevRenderer = isHybridNative
    ? `vite --mode desktop --host 127.0.0.1 --port ${rendererPort} --strictPort`
    : `vite --host 127.0.0.1 --port ${rendererPort} --strictPort`;
  const required = {
    dev: 'nimi-app dev --shell electron',
    'dev:shell': 'nimi-app dev',
    ...(managed ? { 'dev:renderer': expectedDevRenderer } : {}),
  };
  for (const [name, command] of Object.entries(required)) {
    if (scripts[name] !== command) {
      throw new Error(`package.json ${name} must use the official local-development launcher: ${command}`);
    }
  }
  const rendererCommand = scripts['dev:renderer'];
  if (typeof rendererCommand !== 'string' || !rendererCommand || rendererCommand.trim() !== rendererCommand
    || /[\r\n\0]/u.test(rendererCommand)
    || /\b(?:nimi-app\s+dev|(?:pnpm|npm)\s+(?:run\s+)?(?:dev|dev:renderer))(?=\s|$)/u.test(rendererCommand)) {
    throw new Error('package.json dev:renderer must be a non-recursive App-owned renderer command for the declared loopback origin');
  }
  if (hasNative && (
    typeof scripts['build:electron'] !== 'string'
    || scripts['build:electron'].trim() !== scripts['build:electron']
    || scripts['build:electron'].length === 0
  )) {
    throw new Error('package.json build:electron must build the Desktop-supervised Electron host');
  }
  for (const [name, value] of Object.entries(scripts)) {
    const command = typeof value === 'string' ? value.trim() : '';
    if (/--shell\s+tauri(?:\s|$)/i.test(command)) {
      throw new Error(`package.json ${name} selects the retired Tauri local-development carrier`);
    }
    if (/(?:^|\s)(?:(?:pnpm\s+(?:exec\s+)?)|(?:npx\s+))?tauri\s+dev(?:\s|$)/i.test(command)) {
      throw new Error(`package.json ${name} bypasses the Desktop-owned Electron development supervisor`);
    }
    if (/^(?:(?:pnpm\s+(?:exec\s+)?)|(?:npx\s+))?electron(?:\.cmd)?(?:\s|$)/i.test(command)) {
      throw new Error(`package.json ${name} bypasses the Desktop-owned Electron development supervisor`);
    }
  }
}

function assertNimicodingProjectionCurrent(targetDir, range, runners) {
  if (!runners?.runNimicodingSync) throw new Error('Missing nimicoding sync runner');
  const result = runners.runNimicodingSync(targetDir, 'check', range);
  if (result && result.ok === false) {
    throw new Error('nimicoding package-owned projection check failed');
  }
}

function assertCarrierDevelopmentInputs(targetDir, manifest, packageJson, managed) {
  if (manifest.local_development && Object.hasOwn(manifest.local_development, 'mobile')) {
    readMobileDevelopment(manifest, packageJson);
  }
  if (manifest.hasWeb || (manifest.local_development && Object.hasOwn(manifest.local_development, 'web'))) {
    const declaration = manifest.local_development?.web;
    if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
      throw new Error('Declare local_development.web in nimi.app.yaml.');
    }
    const script = /^pnpm run ([A-Za-z0-9][A-Za-z0-9:_.-]*)$/u.exec(declaration?.command || '')?.[1];
    if (!script || !packageJson.scripts?.[script] || /\bnimi-app\s+dev\b/u.test(packageJson.scripts[script])) {
      throw new Error('Web dev requires a non-recursive App-owned renderer script.');
    }
    readLocalWebDevelopment(manifest, { root: targetDir });
    if (declaration.origin || declaration.redirect_uri || declaration.client_id) readWebDevelopment(manifest);
    if (declaration.local) readWebDevelopment(manifest, { realm: 'local' });
  }
  if (manifest.hasDesktopCarrier) {
    const rendererOrigin = assertElectronLocalDevelopmentManifest(manifest);
    assertDeclaredHostSourceDirectory(targetDir, manifest);
    const isHybridNative = manifest.hasNative && (manifest.hasWeb || manifest.hasManagedWeb);
    assertOfficialDevelopmentEntrypoints(rendererOrigin, packageJson, managed, manifest.hasNative, isHybridNative);
  }
}

export function validateAppProjectInputs(targetDir, rawManifest, packageJson, managed = false, plannedSources) {
  const manifestSource = typeof rawManifest === 'string' ? rawManifest : stringifyYaml(rawManifest);
  assertManifestAppAccessDeclaration(manifestSource, 'nimi.app.yaml');
  const manifest = parseAppManifestV2(rawManifest);
  readAppIntroduction(targetDir, manifest);
  readAppStorefront(targetDir, manifest);
  assertCarrierDevelopmentInputs(targetDir, manifest, packageJson, managed);
  const ast = runAppAstChecks(targetDir, manifest, { plannedSources });
  if (!ast.ok) {
    throw new Error(`App AST check failed: ${ast.errors.join('; ')}`);
  }
  const findings = scanForbiddenPatterns(targetDir, managed ? null : LOCAL_DEVELOPMENT_BYPASS_LABELS, plannedSources);
  if (findings.length) {
    throw new Error(`Forbidden App source patterns: ${findings.join('; ')}`);
  }
  return { manifest, warnings: ast.warnings };
}

function assertProjectConfiguration(targetDir, parsedManifest = null, managed = true) {
  const manifestPath = path.join(targetDir, 'nimi.app.yaml');
  const source = readFileSync(manifestPath, 'utf8');
  assertManifestAppAccessDeclaration(source, manifestPath);
  const manifest = parsedManifest ?? parseAppManifestV2(source);
  readAppIntroduction(targetDir, manifest);
  readAppStorefront(targetDir, manifest);
  assertCarrierDevelopmentInputs(targetDir, manifest, readJsonFile(path.join(targetDir, 'package.json'), 'package.json'), managed);
  return manifest;
}

export function matchesManagedHash(relativePath, content, expectedHash, isText) {
  if (hashScaffoldManagedContent(relativePath, content) === expectedHash) return true;
  if (!isText) return false;
  const text = normalizedProjectText(content);
  return text !== null && hashScaffoldManagedContent(relativePath, text) === expectedHash;
}

export function validateManagedAppFiles(targetDir, snapshot, plannedSources, hashes = snapshot.lock.managedFileHashes) {
  const drift = [];
  for (const [relativePath, entry] of Object.entries(hashes)) {
    const absolutePath = path.join(targetDir, relativePath);
    const content = plannedSources?.has(relativePath)
      ? plannedSources.get(relativePath)
      : existsSync(absolutePath) ? readFileSync(absolutePath) : null;
    if (content === null) {
      drift.push(`${relativePath}: missing`);
      continue;
    }
    const isText = typeof snapshot.filesByPath.get(relativePath)?.content === 'string';
    if (!matchesManagedHash(relativePath, content, entry.sha256, isText)) {
      drift.push(`${relativePath}: sha256 drift`);
    }
  }
  if (drift.length > 0) {
    throw new Error(`Managed scaffold drift detected: ${drift.join('; ')}`);
  }
}

function validateExistingSubmittedApp(targetDir) {
  const manifestPath = path.join(targetDir, 'nimi.app.yaml');
  if (!existsSync(manifestPath)) {
    throw new Error('Existing submitted app requires nimi.app.yaml');
  }
  const manifestSource = readFileSync(manifestPath, 'utf8');
  const manifest = parseAppManifestV2(manifestSource);
  assertProjectConfiguration(targetDir, manifest, false);
  const ast = runAppAstChecks(targetDir, manifest);
  if (!ast.ok) {
    throw new Error(`App AST check failed: ${ast.errors.join('; ')}`);
  }
  const forbiddenFindings = scanForbiddenPatterns(targetDir, LOCAL_DEVELOPMENT_BYPASS_LABELS);
  if (forbiddenFindings.length > 0) {
    throw new Error(`Forbidden local-development bypasses detected: ${forbiddenFindings.join('; ')}`);
  }
  return {
    targetDir,
    managed: false,
    appId: manifest.app_id,
    profile: manifest.profile,
    carriers: manifest.carriers,
    warnings: ast.warnings,
    checkedFiles: collectTextFiles(targetDir).length,
  };
}

function validateAppProjectState(targetDir, versions, runners = {}) {
  if (existsSync(path.join(targetDir, SCAFFOLD_RETIRED_INTENT_PATH))) {
    throw new Error(`Retired scaffold intent file is unsupported: ${SCAFFOLD_RETIRED_INTENT_PATH}. Remove it and use nimi.app.yaml schema_version 2.`);
  }
  if (!existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH))) {
    assertLifecycleGuidanceCurrent(targetDir);
    return validateExistingSubmittedApp(targetDir);
  }
  const lock = readLock(targetDir);
  const snapshot = expectedSnapshotFromLock(lock, versions, targetDir);
  assertLifecycleGuidanceCurrent(targetDir);
  assertNoPendingAppOwnedHandover(lock, snapshot);
  ensureLockMatchesCurrentGenerator(lock, snapshot);
  assertRequiredSupportFiles(targetDir, snapshot);
  const manifest = assertProjectConfiguration(targetDir);
  validateManagedAppFiles(targetDir, snapshot);
  const pkg = readJsonFile(path.join(targetDir, 'package.json'), 'package.json');
  assertNimicodingProjectionCurrent(targetDir, pkg.devDependencies?.[NIMI_CODING_PACKAGE], runners);
  const ast = runAppAstChecks(targetDir, manifest);
  if (!ast.ok) {
    throw new Error(`App AST check failed: ${ast.errors.join('; ')}`);
  }
  const forbiddenFindings = scanForbiddenPatterns(targetDir);
  if (forbiddenFindings.length > 0) {
    throw new Error(`Forbidden scaffold remnants detected: ${forbiddenFindings.join('; ')}`);
  }
  return {
    targetDir,
    lock,
    snapshot,
    warnings: ast.warnings,
  };
}

function readCurrentAppManifest(targetDir) {
  const manifestPath = path.join(targetDir, 'nimi.app.yaml');
  if (!existsSync(manifestPath)) return undefined;
  let manifest;
  try {
    manifest = parseYaml(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`nimi.app.yaml is invalid: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('nimi.app.yaml must contain an App declaration mapping before init or sync');
  }
  return manifest;
}

function mergeAuthorManifestFields(generatedYaml, currentManifest) {
  if (!currentManifest) return generatedYaml;
  const next = parseYaml(generatedYaml);
  for (const field of APP_AUTHOR_DECLARATION_FIELDS) {
    if (Object.hasOwn(currentManifest, field)) next[field] = currentManifest[field];
  }
  if (currentManifest.local_development?.web) {
    next.local_development = { ...next.local_development, web: currentManifest.local_development.web };
  }
  if (currentManifest.local_development?.mobile) {
    next.local_development = { ...next.local_development, mobile: currentManifest.local_development.mobile };
  }
  return stringifyYaml(next, { lineWidth: 0 });
}

export function initApp(cwd, options = {}, versions, runners = {}, workflows = []) {
  const targetDir = resolveTargetDir(cwd, options);
  if (existsSync(path.join(targetDir, SCAFFOLD_RETIRED_INTENT_PATH))) {
    throw new Error(`Retired scaffold intent file is unsupported: ${SCAFFOLD_RETIRED_INTENT_PATH}. Remove it and use nimi.app.yaml schema_version 2.`);
  }
  const currentManifest = readCurrentAppManifest(targetDir);
  const parsedManifest = parseAppManifestV2(currentManifest);
  const pkg = readJsonFile(path.join(targetDir, 'package.json'), 'package.json');
  const nimicodingRange = pkg.devDependencies?.[NIMI_CODING_PACKAGE];
  const snapshot = buildAppScaffoldSnapshotFromProject({
    manifest: parsedManifest,
    packageJson: pkg,
    versions,
  });

  validateAppProjectInputs(targetDir, currentManifest, pkg, true);

  const initializedPaths = new Set(snapshot.initFiles.map((file) => file.path));
  const initialManagedHashes = Object.fromEntries(
    Object.entries(snapshot.lock.managedFileHashes).filter(([relativePath]) => !initializedPaths.has(relativePath)),
  );
  validateManagedAppFiles(targetDir, snapshot, undefined, initialManagedHashes);

  const managedFiles = snapshot.filesWithoutLock.filter((file) => snapshot.lock.managedFileHashes[file.path]);
  const planned = [
    ...managedFiles.map((file) => {
      const content = file.path === 'nimi.app.yaml'
        ? mergeAuthorManifestFields(file.content, currentManifest)
        : file.content;
      return plannedFile(targetDir, file.path, content);
    }),
    ...workflows,
    ...planLifecycleGuidance(targetDir),
    ...snapshot.initFiles.map((file) => plannedFile(targetDir, file.path, file.content)),
  ];
  // Deduplicate by absolute path keeping the last planned version
  const uniquePlanned = [...new Map(planned.map((entry) => [entry.path, entry])).values()];

  const preview = {
    ok: true,
    command: 'init',
    dir: targetDir,
    dryRun: options.dryRun === true,
    skillPath: LIFECYCLE_SKILL_PATH,
    changes: describeChanges(targetDir, uniquePlanned),
    ownerSteps: lifecycleOwnerSteps(nimicodingRange),
  };
  if (options.dryRun) {
    process.stdout.write(`${options.json ? JSON.stringify(preview, null, 2) : `[nimi-app] init preview: ${preview.changes.map((file) => `${file.action} ${file.path}`).join(', ')}`}\n`);
    return preview;
  }
  if (!runners?.runNimicodingSync) throw new Error('Missing nimicoding sync runner');
  const nimicoding = runners.runNimicodingSync(targetDir, 'apply', nimicodingRange);
  const lockPath = path.join(targetDir, SCAFFOLD_LOCK_PATH);
  const lockFile = uniquePlanned.find((file) => file.path === lockPath);
  applyProjectFiles(targetDir, [
    ...uniquePlanned.filter((file) => file !== lockFile),
    ...planLifecycleGuidance(targetDir),
  ]);
  assertProjectConfiguration(targetDir);
  validateManagedAppFiles(targetDir, snapshot);
  assertNimicodingProjectionCurrent(targetDir, nimicodingRange, runners);
  applyProjectFiles(targetDir, [lockFile]);
  validateAppProjectState(targetDir, versions, runners);
  const payload = {
    ...preview,
    ok: true,
    command: 'init',
    dir: targetDir,
    scaffoldVersion: snapshot.lock.scaffoldVersion,
    profile: snapshot.lock.profile,
    carriers: snapshot.lock.carriers,
    appId: snapshot.lock.appId,
    initializedFiles: snapshot.initFiles.length,
    nimicodingSync: nimicoding?.summary || null,
  };
  if (options.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`[nimi-app] init completed for ${targetDir}\n`);
  }
  return payload;
}

export function validateAppProject(cwd, options = {}, versions, runners = {}) {
  const targetDir = resolveTargetDir(cwd, options);
  const result = validateAppProjectState(targetDir, versions, runners);
  const payload = {
    ok: true,
    command: 'check',
    dir: targetDir,
    scaffoldVersion: result.lock?.scaffoldVersion ?? null,
    profile: result.lock?.profile ?? result.profile,
    carriers: result.lock?.carriers ?? result.carriers ?? [],
    appId: result.lock?.appId ?? result.appId,
    warnings: result.warnings ?? [],
    checkedManagedFiles: result.lock ? Object.keys(result.lock.managedFileHashes || {}).length : 0,
    checkedExistingFiles: result.managed === false ? result.checkedFiles : 0,
  };
  if (options.silent) return payload;
  if (options.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`[nimi-app] check passed for ${targetDir}\n`);
  }
  return payload;
}

function collectExpectedClasses(snapshot) {
  const entries = new Map();
  for (const [relativePath, entry] of Object.entries(snapshot.lock.managedFileHashes)) {
    entries.set(relativePath, { class: entry.class, owner: 'managed' });
  }
  for (const [relativePath, entry] of Object.entries(snapshot.lock.appOwnedInitialHashes)) {
    entries.set(relativePath, { class: entry.class, owner: 'app-owned' });
  }
  return entries;
}

function isAppOwnedHandover(relativePath, lockedEntry, current) {
  return SCAFFOLD_APP_OWNED_HANDOVER_PATHS.includes(relativePath)
    && lockedEntry?.class === 'scaffold-managed glue'
    && current?.owner === 'app-owned'
    && current.class === 'app-owned product code';
}

function assertNoPendingAppOwnedHandover(lock, snapshot) {
  const currentClasses = collectExpectedClasses(snapshot);
  const pending = Object.entries(lock.managedFileHashes || {})
    .filter(([relativePath, entry]) => isAppOwnedHandover(relativePath, entry, currentClasses.get(relativePath)))
    .map(([relativePath]) => relativePath);
  if (pending.length > 0) {
    throw new Error(`${pending.join(', ')} now belongs to the App and is no longer scaffold-managed. Run nimi-app sync to record the new owner; sync leaves the file unchanged.`);
  }
}

function describeAppOwnedHandover(targetDir, relativePath, lockedEntry) {
  const filePath = path.join(targetDir, relativePath);
  if (!existsSync(filePath)) return { path: relativePath, owner: 'app', file: 'missing' };
  return {
    path: relativePath,
    owner: 'app',
    file: 'kept',
    earlierScaffoldContent: matchesManagedHash(relativePath, readFileSync(filePath), lockedEntry.sha256, !/\.(?:png|ico)$/u.test(relativePath)),
  };
}

function assertNoClassificationConflict(lock, snapshot, targetDir) {
  const currentClasses = collectExpectedClasses(snapshot);
  const handovers = [];
  for (const [relativePath, entry] of Object.entries(lock.managedFileHashes || {})) {
    const current = currentClasses.get(relativePath);
    if (current?.owner === 'managed' && current.class === entry.class) continue;
    if (isAppOwnedHandover(relativePath, entry, current)) {
      handovers.push(describeAppOwnedHandover(targetDir, relativePath, entry));
      continue;
    }
    throw new Error(`Scaffold classification conflict: ${relativePath}. Review its ownership and restore the matching scaffold lock before sync.`);
  }
  for (const [relativePath, entry] of Object.entries(lock.appOwnedInitialHashes || {})) {
    const current = currentClasses.get(relativePath);
    if (current?.owner === 'app-owned' && current.class === entry.class) continue;
    throw new Error(`Scaffold classification conflict: ${relativePath}. Review its ownership and restore the matching scaffold lock before sync.`);
  }
  return handovers;
}

export function planManagedAppSync(cwd, options = {}, versions) {
  const targetDir = resolveTargetDir(cwd, options);
  const lock = readLock(targetDir);
  const currentManifest = readCurrentAppManifest(targetDir);
  const snapshot = expectedSnapshotFromLock(lock, versions, targetDir, { useCurrentDisplayName: true });
  const handovers = assertNoClassificationConflict(lock, snapshot, targetDir);
  const planned = snapshot.filesWithoutLock
    .filter((file) => snapshot.lock.managedFileHashes[file.path])
    .map((file) => {
      const content = file.path === 'nimi.app.yaml'
        ? mergeAuthorManifestFields(file.content, currentManifest)
        : file.content;
      return plannedFile(targetDir, file.path, content);
    });
  planned.push(
    ...planLifecycleGuidance(targetDir),
    plannedFile(targetDir, SCAFFOLD_LOCK_PATH, `${JSON.stringify(snapshot.lock, null, 2)}\n`),
  );
  return {
    targetDir,
    snapshot,
    lockedHashes: lock.managedFileHashes,
    planned,
    handovers,
  };
}

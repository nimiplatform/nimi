import { isAppId } from './app-identifiers.mjs';
import { validateManifestDesktop } from './desktop-window.mjs';
import { readLocalWebDevelopment, readWebDevelopment } from './web-development.mjs';
import { readMobileDevelopment } from './mobile-development.mjs';
import { APP_AUTHOR_DECLARATION_FIELDS, hashScaffoldManagedContent } from './app-scaffold.mjs';
import { readAppIntroduction, readAppStorefront } from './app-info.mjs';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { minVersion } from 'semver';
import ts from 'typescript';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  buildAppScaffoldSnapshotFromIntent,
  assertStandardNavigationKit,
  managedAppReleaseWorkflowSource,
  SCAFFOLD_APP_OWNED_HANDOVER_PATHS,
  SCAFFOLD_INTENT_PATH,
  SCAFFOLD_LOCK_VERSION,
  SCAFFOLD_LOCK_PATH,
  SCAFFOLD_VERSION,
  SUPPORTED_APP_SCAFFOLD_PROFILES,
} from './app-scaffold.mjs';
import { assertManifestAppAccessDeclaration } from './app-access-declaration.mjs';
import { assertLifecycleGuidanceCurrent, LIFECYCLE_SKILL_PATH, lifecycleOwnerSteps, planLifecycleGuidance } from './app-lifecycle-guidance.mjs';
import { applyProjectFiles, assertProjectOutputPath, describeChanges, normalizedProjectText, plannedFile } from './app-project-files.mjs';
import { appToolsDeclaration, matchesRecordedHostDependencies, resolveDependencyCombination } from './app-dependency-combinations.mjs';

const SCAN_EXCLUDED_DIRS = new Set([
  '.git',
  '.turbo',
  '.vite',
  '.next',
  'build',
  'coverage',
  'dist',
  'dist-electron',
  'docs',
  'node_modules',
  'target',
  '.tmp',
]);
const SCAN_EXCLUDED_FILES = new Set([
  'Cargo.lock',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
]);
// Thin (32- and 64-bit) and universal Mach-O headers, in either byte order.
const MACH_O_MAGICS = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca]);
const TEXT_EXTENSIONS = new Set([
  '',
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.json',
  '.md',
  '.mjs',
  '.rs',
  '.toml',
  '.ts',
  '.tsx',
  '.vue',
  '.txt',
  '.yaml',
  '.yml',
]);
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
  'Nimi platform auth helper in adopted App',
  'generic platform auth helper in scaffold',
  'Realm permission grant REST bypass endpoint',
  'Realm raw request bypass',
  // Existing Apps own ordinary HTTP routes and may retain vendor sources.
  // Their login/refresh paths also do not identify Nimi Realm authority.
  // A bare /api or /v1 URL does not identify Nimi Realm/Runtime authority.
  // Those broad patterns remain applicable to our generated scaffold only.
  'app-owned session store',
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

function readIntent(targetDir) {
  const intentPath = path.join(targetDir, SCAFFOLD_INTENT_PATH);
  if (!existsSync(intentPath)) {
    throw new Error(`Missing scaffold init intent: ${SCAFFOLD_INTENT_PATH}`);
  }
  return readJsonFile(intentPath, 'scaffold init intent');
}

function assertSupportedLock(lock) {
  if (lock?.lockVersion !== SCAFFOLD_LOCK_VERSION) {
    throw new Error(`Unsupported scaffold lock version: ${String(lock?.lockVersion || 'missing')}`);
  }
  if (lock?.scaffoldVersion !== SCAFFOLD_VERSION) {
    throw new Error(`Unsupported scaffold version: ${String(lock?.scaffoldVersion || 'missing')}. Complete the manual App-owned navigation, managed Host, Kit and scaffold contract migration together before sync; no files were written.`);
  }
  if (!SUPPORTED_APP_SCAFFOLD_PROFILES.includes(lock?.profile)) {
    throw new Error(`Unsupported scaffold profile: ${String(lock?.profile || 'missing')}`);
  }
  if (!lock.appId || !lock.appTitle || !lock.version) {
    throw new Error('Scaffold lock missing app identity');
  }
}

function sortedObject(value) {
  if (Array.isArray(value)) {
    return value.map(sortedObject);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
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

function expectedSnapshotFromLock(lock, versions, intent, targetDir, options = {}) {
  assertSupportedLock(lock);
  if (!intent) {
    throw new Error(`Missing scaffold init intent: ${SCAFFOLD_INTENT_PATH}`);
  }
  for (const [intentField, lockField, label] of [
    ['profile', 'profile', 'profile'],
    ['carrier', 'carrier', 'carrier'],
    ['appId', 'appId', 'App ID'],
    ['appTitle', 'appTitle', 'display name'],
    ['packageName', 'packageName', 'package name'],
    ['packageAuthor', 'packageAuthor', 'package author'],
    ['cargoPackageName', 'cargoPackageName', 'Cargo package name'],
    ['nativeBundleIdentifier', 'nativeBundleIdentifier', 'native bundle identifier'],
    ['accentPack', 'accentPack', 'accent pack'],
  ]) {
    const expected = lockField.includes('.')
      ? lockField.split('.').reduce((value, key) => value?.[key], lock)
      : lock[lockField];
    if (stableStringify(intent[intentField]) !== stableStringify(expected)) {
      throw new Error(`Scaffold ${label} is immutable; create a fresh scaffold to change it`);
    }
  }
  const snapshot = buildAppScaffoldSnapshotFromIntent({
    intent,
    versions,
    targetDir,
    allowDerivedAppAccessDrift: options.allowDerivedAppAccessDrift === true,
    refreshDerived: options.refreshDerived === true,
  });
  if (stableStringify(intent.directFeatures) !== stableStringify(lock.directFeatures)) {
    throw new Error('Scaffold feature selection is immutable; create a fresh scaffold for a different feature closure');
  }
  if (versions.source === 'existing') retainMatchingHostFiles(targetDir, lock, snapshot, versions);
  return snapshot;
}

// A maintained SDK/Kit pair can predate APIs imported by today's generated
// renderer and Host. Its checked-in wiring also binds the App-owned feature
// modules. Carry it forward only with the original paths, class and digest.
function retainMatchingHostFiles(targetDir, lock, snapshot, versions) {
  const matrix = lock.dependencyMatrix;
  const migration = 'Migrate the App-owned feature modules and matching Host with the selected SDK/Kit before sync.';
  if (!matchesRecordedHostDependencies(matrix.npm, versions)) {
    throw new Error(migration);
  }
  assertSameJson(lock.hostAdapterContracts, snapshot.lock.hostAdapterContracts, 'Scaffold host adapter contracts');
  snapshot.retainedHostFiles = [];
  snapshot.filesWithoutLock = snapshot.filesWithoutLock.map(file => {
    const expected = snapshot.lock.managedFileHashes[file.path];
    if (!expected || !/^(?:src\/|src-electron\/|vite\.config\.ts$)/u.test(file.path)) return file;
    const recorded = lock.managedFileHashes?.[file.path];
    if (!recorded || recorded.class !== expected.class) throw new Error(`${file.path}: ${migration}`);
    const absolute = path.join(targetDir, file.path);
    assertProjectOutputPath(targetDir, absolute);
    const content = existsSync(absolute) ? readFileSync(absolute) : null;
    if (!content || !matchesManagedHash(file.path, content, recorded.sha256, typeof file.content === 'string')) {
      throw new Error(`Managed scaffold drift detected: ${file.path}. Restore its locked source before sync.`);
    }
    if (recorded.sha256 === expected.sha256) return file;
    snapshot.lock.managedFileHashes[file.path] = { ...expected, sha256: recorded.sha256 };
    snapshot.retainedHostFiles.push(file.path);
    return { ...file, content };
  });
}

function ensureLockMatchesCurrentGenerator(lock, snapshot) {
  assertSameJson(lock.scaffoldVersion, snapshot.lock.scaffoldVersion, 'Scaffold version');
  assertSameJson(lock.appIdentity, snapshot.lock.appIdentity, 'App identity');
  assertSameJson(lock.version, snapshot.lock.version, 'App version');
  assertSameJson(lock.packageName, snapshot.lock.packageName, 'Package name');
  assertSameJson(lock.packageAuthor, snapshot.lock.packageAuthor, 'Package author');
  assertSameJson(lock.cargoPackageName, snapshot.lock.cargoPackageName, 'Cargo package name');
  assertSameJson(lock.nativeBundleIdentifier, snapshot.lock.nativeBundleIdentifier, 'Native bundle identifier');
  assertSameJson(lock.accentPack, snapshot.lock.accentPack, 'Accent pack');
  assertSameJson(lock.features, snapshot.lock.features, 'Scaffold features');
  assertSameJson(lock.directFeatures, snapshot.lock.directFeatures, 'Direct scaffold features');
  assertSameJson(lock.resolvedModules, snapshot.lock.resolvedModules, 'Resolved scaffold modules');
  assertSameJson(lock.resolvedViews, snapshot.lock.resolvedViews, 'Resolved scaffold views');
  assertSameJson(lock.resolvedNavigation, snapshot.lock.resolvedNavigation, 'Resolved scaffold navigation');
  assertSameJson(lock.resolvedStyles, snapshot.lock.resolvedStyles, 'Resolved scaffold styles');
  assertSameJson(lock.resolvedAssets, snapshot.lock.resolvedAssets, 'Resolved scaffold assets');
  assertSameJson(lock.hostAdapterContracts, snapshot.lock.hostAdapterContracts, 'Scaffold host adapter contracts');
  assertSameJson(lock.appAccessItems, snapshot.lock.appAccessItems, 'App access items');
  assertSameJson(lock.capabilityContractRefs, snapshot.lock.capabilityContractRefs, 'Capability contract refs');
  assertSameJson(lock.requiredStandardizedFeatureRefs, snapshot.lock.requiredStandardizedFeatureRefs, 'Required standardized feature refs');
  assertSameJson(lock.managedFileTaxonomy, snapshot.lock.managedFileTaxonomy, 'Managed file taxonomy');
  assertSameJson(lock.dependencyMatrix, snapshot.lock.dependencyMatrix, 'Dependency matrix');
  assertSameJson(lock.managedFileHashes, snapshot.lock.managedFileHashes, 'Managed file hashes');
  assertSameJson(
    projectHashClasses(lock.appOwnedInitialHashes),
    projectHashClasses(snapshot.lock.appOwnedInitialHashes),
    'App-owned taxonomy',
  );
  assertSameJson(lock.semantics, snapshot.lock.semantics, 'Scaffold semantics');
}

function projectHashClasses(entries) {
  return Object.fromEntries(
    Object.entries(entries || {}).map(([relativePath, entry]) => [
      relativePath,
      { class: entry?.class || '' },
    ]),
  );
}

function isScannedTextPath(relativePath) {
  const parts = relativePath.split('/');
  return !parts.some((part) => SCAN_EXCLUDED_DIRS.has(part))
    && !SCAN_EXCLUDED_FILES.has(parts.at(-1))
    && !/^\.nimi\/(?:config|contracts|methodology|spec|local|cache)\//u.test(relativePath)
    && TEXT_EXTENSIONS.has(path.extname(relativePath));
}

function isNextBuildOutputDirectory(directory) {
  if (!path.basename(directory).startsWith('.next-')) return false;
  // Next can separate dev and production distDir outputs. Exclude an actual
  // output tree, not every similarly named source directory or ignored file.
  return [directory, path.join(directory, 'dev')].some((output) => (
    statSync(path.join(output, 'build-manifest.json'), { throwIfNoEntry: false })?.isFile()
    && statSync(path.join(output, 'routes-manifest.json'), { throwIfNoEntry: false })?.isFile()
    && statSync(path.join(output, 'server'), { throwIfNoEntry: false })?.isDirectory()
    && statSync(path.join(output, 'static'), { throwIfNoEntry: false })?.isDirectory()
  ));
}

// Nuxt projects Nitro's declarations into its build directory. In particular,
// `nitropack/runtime/internal` is not a Nimi Runtime import. Do not exempt .d.ts
// files in the product, or executable source just because it sits near the output.
function isNuxtTypeProjection(file) {
  if (!file.endsWith('.d.ts')) return false;
  const types = path.dirname(file);
  const output = path.dirname(types);
  return path.basename(types) === 'types' && path.basename(output) === '.nuxt'
    && statSync(path.join(output, 'nuxt.json'), { throwIfNoEntry: false })?.isFile()
    && statSync(path.join(output, 'nuxt.d.ts'), { throwIfNoEntry: false })?.isFile();
}

function isHostedWebReleaseAssets(directory) {
  if (path.basename(directory) !== 'assets') return false;
  const versionDir = path.dirname(directory);
  const releases = path.dirname(versionDir);
  if (path.basename(releases) !== '_releases') return false;
  const output = path.dirname(releases);
  const manifestPath = path.join(output, 'nimi-web-bundle.json');
  if (!statSync(manifestPath, { throwIfNoEntry: false })?.isFile()
      || !statSync(path.join(output, 'index.html'), { throwIfNoEntry: false })?.isFile()) return false;
  const manifest = readJsonFile(manifestPath, 'Hosted Web release manifest');
  return manifest?.format === 'nimi.web-bundle/v1' && manifest.entry === 'index.html'
    && manifest.version === path.basename(versionDir);
}

function nextExportedStaticRoot(rootDir) {
  const detail = path.join(rootDir, '.next', 'export-detail.json');
  if (!statSync(detail, { throwIfNoEntry: false })?.isFile()) return null;
  let record;
  try { record = JSON.parse(readFileSync(detail, 'utf8')); } catch { return null; }
  if (record?.version !== 1 || record.success !== true || typeof record.outDirectory !== 'string' || !path.isAbsolute(record.outDirectory)) return null;
  const relative = path.relative(rootDir, record.outDirectory);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return path.join(rootDir, relative, '_next', 'static');
}

function matchesNextExportedChunk(rootDir, exportRoot, file) {
  if (!exportRoot || !file.endsWith('.js')) return false;
  const relative = path.relative(exportRoot, file);
  if (!relative.startsWith('chunks' + path.sep)) return false;
  const original = path.join(rootDir, '.next', 'static', relative);
  return statSync(original, { throwIfNoEntry: false })?.isFile()
    && readFileSync(original).equals(readFileSync(file));
}

function collectTextFiles(rootDir) {
  const nextExport = nextExportedStaticRoot(rootDir);
  const results = [];
  const walk = (currentDir) => {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      if (SCAN_EXCLUDED_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        // A nested Git checkout is an independently owned repository, including
        // an agent's retained worktree. Its history is not this App's source.
        // Keep checking the current repository's product, Host and declarations.
        if (existsSync(path.join(fullPath, '.git'))) continue;
        if (isNextBuildOutputDirectory(fullPath) || isHostedWebReleaseAssets(fullPath)) continue;
        // Python environments can contain bundled JS applications. Like
        // node_modules, these installed dependencies are not App source.
        // Use the environment marker, not a project-specific directory name.
        if (existsSync(path.join(fullPath, 'pyvenv.cfg'))) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const relativePath = path.relative(rootDir, fullPath).split(path.sep).join('/');
      if (!isScannedTextPath(relativePath) || isNuxtTypeProjection(fullPath)) continue;
      const stat = statSync(fullPath);
      if (stat.size > 1024 * 1024) {
        continue;
      }
      if (!matchesNextExportedChunk(rootDir, nextExport, fullPath)) results.push(fullPath);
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
  const providerOrModelAlternation = `(?:${providerAlternation}|${modelAlternation})`;
  const quote = `['"\`]`;
  const tokenStart = String.raw`(?:^|[^A-Za-z0-9_@./-])`;
  const tokenEnd = String.raw`(?=$|[^A-Za-z0-9_@./-])`;
  const keyedLiteral = String.raw`\b(?:provider|providerId|providerName|model|modelId|modelName|defaultModel|selectedModel)\b\s*[:=]\s*${quote}${providerOrModelAlternation}${quote}`;
  const slashQualifiedLiteral = `${tokenStart}(?:${providerAlternation})/(?:${modelAlternation}|[a-z0-9][a-z0-9._-]*)${tokenEnd}`;
  const bareProviderOrModelLiteral = `${tokenStart}${providerOrModelAlternation}${tokenEnd}`;
  return new RegExp(`(?:${keyedLiteral}|${slashQualifiedLiteral}|${bareProviderOrModelLiteral})`, 'i');
}

function buildForbiddenPatterns() {
  const runtimeBridgeName = ['runtime', 'bridge', 'plugin'].join('_');
  const modelTestImport = ['kit', 'features', 'model-test'].join('/');
  return [
    ['Nimi platform auth helper in adopted App', /(?:import|export)\s*\{[^}]*\bcreatePlatformClient\b[^}]*\}\s*from\s*['"]@nimiplatform\//u],
    ['generic platform auth helper in scaffold', /createPlatformClient\s*\(/],
    ['first-party helper in third-party scaffold', /createLocalFirstPartyRuntimePlatformClient/],
    ['Realm login bypass endpoint', /\/api\/auth\/login/],
    ['Realm refresh bypass endpoint', /\/api\/auth\/refresh/],
    ['Realm permission grant REST bypass endpoint', /\/api\/human\/me\/permission-grants/],
    ['Realm raw request bypass', /\b(?:raw|unsafeRaw)\.request(?:<[\s\S]*?>)?\s*\(/],
    ['Realm API path literal bypass', /\bpath\s*:\s*['"`]\/api\//],
    ['Realm API url literal bypass', /\burl\s*:\s*['"`]\/api\//],
    ['Realm API fetch bypass', /\bfetch\s*\(\s*['"`]\/api\//],
    ['direct Realm permission grant module access', /\.permissionGrants\./],
    ['direct Realm permission grant method', /\b(?:listMyAppPermissionGrants|getMyAppPermissionGrant(?:Status|Projection)?|requestMyAppPermissionGrant|revokeMyAppPermissionGrant)\s*\(/],
    ['OpenAI-compatible Runtime REST endpoint assumption', /\/v1\/(?:chat\/completions|responses|embeddings|audio|images|models)\b/],
    ['app-owned refresh token provider', /refreshTokenProvider/],
    ['app-owned protected Runtime gRPC client', /@grpc\/grpc-js|\bgrpc\.credentials\.createInsecure\s*\(/],
    ['app-owned Runtime endpoint custody', /\b(?:NIMI_RUNTIME_ENDPOINT|runtimeEndpoint)\b/],
    ['renderer or app storage of protected material', /\b(?:localStorage|sessionStorage)\.setItem\s*\([^\n]{0,160}(?:access[_-]?token|refresh[_-]?token|launch[_-]?ticket|protected[_-]?session|credential)/i],
    ['environment custody of protected material', /\bNIMI_[A-Z0-9_]*(?:TOKEN|TICKET|SESSION|CREDENTIAL)(?:_ID|_SECRET)?\b/],
    ['raw bearer token custody wording', /raw JWT/i],
    ['model-test import', new RegExp(modelTestImport.replace('/', '\\/'))],
    ['stale Runtime shell API', new RegExp(runtimeBridgeName)],
    ['provider/model hardcoding', buildProviderModelHardcodingPattern()],
    ['external principal installed-app posture', /\bACCOUNT_CALLER_MODE_EXTERNAL_PRINCIPAL\b/],
    ['renderer launch binding custody', /\b(?:launchNonce|releaseDescriptorRef|launchBinding)\b/],
    ['installed-app developer registration bypass', /(?:developerRegistration\s*:\s*true[\s\S]{0,160}third-party-nimi-app|third-party-nimi-app[\s\S]{0,160}developerRegistration\s*:\s*true)/],
    ['Desktop private import', /\bfrom\s+['"`]([^'"`\r\n]*apps\/desktop\/[^'"`\r\n]*)['"`]/u],
    ['Runtime private import', /\bfrom\s+['"`][^'"`]*runtime\/internal\//],
    ['generated private Runtime client', /\bfrom\s+['"`][^'"`]*(?:@nimiplatform\/runtime\/generated\/private-client|runtime\/generated\/private|generated\/private-client)/],
    ['forbidden installed-app shell capability', /\b(?:auth\.session(?:Load|Save|Clear)|local-agent\.runtimeTrustedCaller|platform-projection\.get|tauri-only\.commands)\b/],
  ];
}

// Existing Apps can use unrelated SDKs with the same factory name. Keep the
// conservative check for unresolved names, local wrappers and Nimi imports.
function importsIndependentPlatformClient(file, source) {
  const module = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  return module.statements.some(node => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return false;
    const name = node.moduleSpecifier.text;
    const clause = node.importClause;
    if (!clause || clause.isTypeOnly || name.startsWith('@nimiplatform/')
      || !/^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/|$)/u.test(name)) return false;
    if (clause.name?.text === 'createPlatformClient') return true;
    const bindings = clause.namedBindings;
    return bindings && ts.isNamedImports(bindings)
      && bindings.elements.some(item => !item.isTypeOnly && item.name.text === 'createPlatformClient');
  });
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

// A submitted App may keep its independent website login. Limit the exception to
// a literal App-owned token slot and a plain business-token variable in code
// without a Nimi credential source. Other writes on the same line still count.
function businessTokenStorageSource(source, namespace) {
  if (!namespace || /@nimiplatform\/|\bnimi(?:[._-]|[A-Z])|\bruntime(?:[._-]|[A-Z])/u.test(source)) return source;
  return source.replace(/\b(?:localStorage|sessionStorage)\.setItem\(\s*(['"])([a-z0-9-]+)[_-](?:access|refresh)[_-]token\1\s*,\s*((?:new|current)?(?:access|refresh)?token(?:value)?)\s*\)/giu,
    (call, _quote, owner) => owner === namespace ? '' : call);
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-016b
function scanForbiddenPatterns(targetDir, profile, selectedLabels = null, plannedSources, appNamespace) {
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
    if (path.extname(relativePath) === '' && content.length >= 4 && MACH_O_MAGICS.has(content.readUInt32BE(0))) continue;
    const text = content.toString('utf8');
    const isManagedReleaseWorkflow = relativePath === '.github/workflows/nimi-app-release.yml'
      && text.replaceAll('\r\n', '\n') === managedAppReleaseWorkflowSource();
    const isTestFile = /^(?:test|tests)\//.test(relativePath) || /(?:^|\/)\w[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(relativePath);
    const isAgentSkillReference = /^(?:\.agents|\.claude)\/skills\//.test(relativePath);
    for (const [label, pattern] of patterns) {
      if (selectedLabels && !selectedLabels.has(label)) {
        continue;
      }
      // Existing repositories may vendor agent skills and their example code.
      // Those examples and test fixtures are not the App's protected callers.
      if (selectedLabels && (isTestFile || isAgentSkillReference)) {
        continue;
      }
      // Test files reference provider/model names to assert behavior (including
      // negative assertions that forbid hardcoding); only product/glue source is
      // product truth, so the hardcoding pattern is scoped out of tests.
      if (label === 'provider/model hardcoding' && isTestFile) {
        continue;
      }
      if (isTestFile && testFileAllowedLabels.has(label)) {
        continue;
      }
      // The exact managed workflow uses a GitHub repository-read credential,
      // not App-owned Runtime protected material.
      if (label === 'environment custody of protected material' && isManagedReleaseWorkflow) {
        continue;
      }
      // Publishing documentation names the GitHub-only repository secret.
      // App/runtime source still cannot read it, and other protected Nimi
      // environment material remains forbidden in documentation as well.
      const scanText = label === 'environment custody of protected material' && relativePath.endsWith('.md')
        ? text.replace(/\bNIMI_REPOSITORY_ADMIN_TOKEN\b/gu, '')
        : text;
      // Business provider settings can include the word credential. During adoption,
      // require evidence of protected material on the storage call itself.
      const detector = selectedLabels && label === 'renderer or app storage of protected material'
        ? /\b(?:localStorage|sessionStorage)\.setItem\s*\([^\n]{0,160}(?:access[_-]?token|refresh[_-]?token|launch[_-]?ticket|protected[_-]?session|(?:nimi|runtime)[^\n,;]{0,50}credential|credential[^\n,;]{0,50}(?:nimi|runtime)|['"`]credentials?['"`])/iu
        : pattern;
      const storageSource = selectedLabels && label === 'renderer or app storage of protected material'
        ? businessTokenStorageSource(scanText, appNamespace) : scanText;
      if (detector.test(storageSource)) {
        if (label === 'Desktop private import'
          && importsOnlyAppDesktopSources(targetDir, relativePath, storageSource, detector, relativePaths)) continue;
        if (selectedLabels && label === 'generic platform auth helper in scaffold'
          && importsIndependentPlatformClient(relativePath, text)) continue;
        findings.push(`${relativePath}: ${label}`);
      }
    }
  }
  return findings;
}

function assertRequiredSupportFiles(targetDir, snapshot) {
  const missing = [];
  for (const file of snapshot.files) {
    if (!snapshot.lock.managedFileHashes[file.path]) {
      continue;
    }
    if (!existsSync(path.join(targetDir, file.path))) {
      missing.push(file.path);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing required scaffold support files: ${missing.join(', ')}`);
  }
}

function readBuildProfileRef(targetDir, plannedSources) {
  const relativePath = '.nimi/config/build-profile.yaml';
  const filePath = path.join(targetDir, relativePath);
  const source = plannedSources?.get(relativePath)
    ?? (existsSync(filePath) ? readFileSync(filePath, 'utf8') : undefined);
  return source !== undefined ? parseYaml(source)?.build_profile_ref : undefined;
}

function usesAppOwnedRenderer(targetDir, plannedSources) {
  return readBuildProfileRef(targetDir, plannedSources) === 'electron-pnpm';
}

function usesManagedWebCarrier(targetDir, plannedSources) {
  return readBuildProfileRef(targetDir, plannedSources) === 'managed-web-pnpm-vite';
}

function assertProjectConfiguration(targetDir, parsedManifest = null, managed = true) {
  const manifestPath = path.join(targetDir, 'nimi.app.yaml');
  const manifest = readFileSync(manifestPath, 'utf8');
  assertManifestAppAccessDeclaration(manifest, manifestPath);
  let document = parsedManifest;
  if (!document) {
    try {
      document = parseYaml(manifest);
    } catch (error) {
      throw new Error(`Submitted manifest YAML cannot be parsed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  validateManifestDesktop(document?.desktop, 'nimi.app.yaml desktop', manifest);
  readAppIntroduction(targetDir, document);
  readAppStorefront(targetDir, document);
  assertCarrierDevelopmentInputs(targetDir, document, readJsonFile(path.join(targetDir, 'package.json')), managed);
}

function assertElectronLocalDevelopmentManifest(document) {
  const sourceDirectory = document?.local_development?.electron?.host_source_directory;
  if (sourceDirectory !== undefined && (typeof sourceDirectory !== 'string'
    || sourceDirectory.trim() !== sourceDirectory || /[\\:\r\n\0]/u.test(sourceDirectory)
    || sourceDirectory.split('/').some((segment) => !segment || segment === '.' || segment === '..'))) {
    throw new Error('nimi.app.yaml local_development.electron.host_source_directory must be a canonical project-relative directory');
  }
  const rendererOrigin = document?.local_development?.electron?.renderer_origin;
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

function assertDeclaredHostSourceDirectory(targetDir, document) {
  const relative = document?.local_development?.electron?.host_source_directory;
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

function assertOfficialDevelopmentEntrypoints(targetDir, rendererOrigin, packageJson = readJsonFile(path.join(targetDir, 'package.json'), 'package.json'), managed = true, managedWeb = false) {
  const scripts = packageJson?.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
    throw new Error('package.json scripts are required');
  }
  const rendererPort = new URL(rendererOrigin).port;
  const required = {
    dev: 'nimi-app dev --shell electron',
    'dev:shell': 'nimi-app dev',
    ...(managed ? { 'dev:renderer': `vite --host 127.0.0.1 --port ${rendererPort} --strictPort` } : {}),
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
  if (!managedWeb && (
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

function assertNimicodingProjectionCurrent(targetDir, runners) {
  if (!runners?.runNimicodingSync) {
    throw new Error('Missing nimicoding sync runner');
  }
  const result = runners.runNimicodingSync(targetDir, 'check');
  if (result && result.ok === false) {
    throw new Error('nimicoding package-owned projection check failed');
  }
}

function assertCarrierDevelopmentInputs(targetDir, manifest, packageJson, managed, plannedSources) {
  if (manifest.local_development && Object.hasOwn(manifest.local_development, 'mobile')) readMobileDevelopment(manifest, packageJson);
  if (manifest.platform === 'web' || (manifest.local_development && Object.hasOwn(manifest.local_development, 'web'))) {
    const declaration = manifest.local_development?.web;
    if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration)) {
      throw new Error('Declare local_development.web in nimi.app.yaml.');
    }
    const script = /^pnpm run ([A-Za-z0-9][A-Za-z0-9:_.-]*)$/u.exec(declaration?.command || '')?.[1];
    if (!script || !packageJson.scripts?.[script] || /\bnimi-app\s+dev\b/u.test(packageJson.scripts[script])) throw new Error('Web dev requires a non-recursive App-owned renderer script.');
    readLocalWebDevelopment(manifest, { root: targetDir });
    if (declaration.origin || declaration.redirect_uri || declaration.client_id) readWebDevelopment(manifest);
    if (declaration.local) readWebDevelopment(manifest, { realm: 'local' });
  }
  if (manifest.platform !== 'web') {
    if (manifest.platform !== undefined && manifest.platform !== 'desktop') throw new Error('Unsupported App platform.');
    const managedWeb = usesManagedWebCarrier(targetDir, plannedSources);
    const rendererOrigin = assertElectronLocalDevelopmentManifest(manifest);
    assertDeclaredHostSourceDirectory(targetDir, manifest);
    assertOfficialDevelopmentEntrypoints(targetDir, rendererOrigin, packageJson, managed || !usesAppOwnedRenderer(targetDir, plannedSources), managedWeb);
  }
}

export function validateAppProjectInputs(targetDir, manifest, packageJson, managed = false, plannedSources) {
  assertManifestAppAccessDeclaration(stringifyYaml(manifest), 'nimi.app.yaml');
  validateManifestDesktop(manifest?.desktop, 'nimi.app.yaml desktop');
  readAppIntroduction(targetDir, manifest);
  readAppStorefront(targetDir, manifest);
  assertCarrierDevelopmentInputs(targetDir, manifest, packageJson, managed, plannedSources);
  const findings = scanForbiddenPatterns(targetDir, manifest.profile, managed ? null : LOCAL_DEVELOPMENT_BYPASS_LABELS, plannedSources, manifest.public_slug ?? manifest.app_id.split('.').at(-1));
  if (findings.length) throw new Error(`Forbidden App source patterns: ${findings.join('; ')}`);
}

function matchesManagedHash(relativePath, content, expectedHash, isText) {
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
    const isText = typeof snapshot.filesByPath.get(relativePath).content === 'string';
    if (!matchesManagedHash(relativePath, content, entry.sha256, isText)) {
      drift.push(`${relativePath}: sha256 drift`);
    }
  }
  if (drift.length > 0) {
    throw new Error(`Managed scaffold drift detected: ${drift.join('; ')}`);
  }
}

function validateAppProjectState(targetDir, versions, runners = {}) {
  if (!existsSync(path.join(targetDir, SCAFFOLD_LOCK_PATH))) {
    if (existsSync(path.join(targetDir, SCAFFOLD_INTENT_PATH))) {
      readLock(targetDir);
    }
    assertLifecycleGuidanceCurrent(targetDir);
    return validateExistingSubmittedApp(targetDir);
  }
  const lock = readLock(targetDir);
  const intent = readIntent(targetDir);
  const snapshot = expectedSnapshotFromLock(lock, versions, intent, targetDir);
  assertLifecycleGuidanceCurrent(targetDir);
  assertNoPendingAppOwnedHandover(lock, snapshot);
  ensureLockMatchesCurrentGenerator(lock, snapshot);
  assertRequiredSupportFiles(targetDir, snapshot);
  assertProjectConfiguration(targetDir);
  validateManagedAppFiles(targetDir, snapshot);
  assertNimicodingProjectionCurrent(targetDir, runners);
  const forbiddenFindings = scanForbiddenPatterns(targetDir, lock.profile);
  if (forbiddenFindings.length > 0) {
    throw new Error(`Forbidden scaffold remnants detected: ${forbiddenFindings.join('; ')}`);
  }
  return {
    targetDir,
    lock,
    snapshot,
  };
}

function validateExistingSubmittedApp(targetDir) {
  const manifestPath = path.join(targetDir, 'nimi.app.yaml');
  if (!existsSync(manifestPath)) {
    throw new Error('Existing submitted app requires nimi.app.yaml');
  }
  const manifest = readFileSync(manifestPath, 'utf8');
  let parsed;
  try {
    parsed = parseYaml(manifest);
  } catch (error) {
    throw new Error(`Submitted manifest YAML cannot be parsed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const appId = typeof parsed?.app_id === 'string' ? parsed.app_id.trim() : '';
  const profile = typeof parsed?.profile === 'string' ? parsed.profile.trim() : '';
  if (!isAppId(appId) || appId !== parsed?.app_id || !SUPPORTED_APP_SCAFFOLD_PROFILES.includes(profile)) {
    throw new Error('Existing submitted app requires canonical app_id and supported profile');
  }
  if (parsed?.manifest_role !== 'submitted-input') {
    throw new Error('Submitted manifest marker missing');
  }
  assertProjectConfiguration(targetDir, parsed, false);
  const forbiddenFindings = scanForbiddenPatterns(targetDir, profile, LOCAL_DEVELOPMENT_BYPASS_LABELS, undefined, parsed.public_slug ?? appId.split('.').at(-1));
  if (forbiddenFindings.length > 0) {
    throw new Error(`Forbidden local-development bypasses detected: ${forbiddenFindings.join('; ')}`);
  }
  return {
    targetDir,
    managed: false,
    appId,
    profile,
    checkedFiles: collectTextFiles(targetDir).length,
  };
}

export function initApp(cwd, options = {}, versions, runners = {}, workflows = []) {
  const targetDir = resolveTargetDir(cwd, options);
  const intent = readIntent(targetDir);
  const currentManifest = readCurrentAppManifest(targetDir);
  // @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018c
  // Create still uses the tool default. An explicit listed selection before
  // first init refreshes derived glue through this owner, just as sync does.
  // Check the original generated files before projecting the selected pair.
  const pkg = readJsonFile(path.join(targetDir, 'package.json'));
  const creatorSpec = intent?.dependencyMatrix?.npm?.['@nimiplatform/app-tools'];
  const compatiblePatch = typeof creatorSpec === 'string' && creatorSpec !== versions.appToolsVersion
    && appToolsDeclaration(creatorSpec, versions.appToolsVersion) === creatorSpec;
  const creatorVersions = compatiblePatch
    ? { ...versions, ...resolveDependencyCombination({ dependencies: intent.dependencyMatrix.npm }, versions) }
    : versions;
  const original = buildAppScaffoldSnapshotFromIntent({ intent, versions: creatorVersions, targetDir, refreshInitialDependencies: compatiblePatch });
  const combination = resolveDependencyCombination(pkg, versions);
  const appToolsVersion = appToolsDeclaration(pkg.devDependencies?.['@nimiplatform/app-tools'], versions.appToolsVersion);
  const effective = { ...versions, ...combination, appToolsVersion };
  const snapshot = buildAppScaffoldSnapshotFromIntent({ intent, versions: effective, targetDir, refreshDerived: true });
  if (combination.source === 'existing'
    && !matchesRecordedHostDependencies(intent.dependencyMatrix.npm, combination)) {
    throw new Error('The selected SDK/Kit requires a different Host. Initialize with the creator combination or migrate the Host and App-owned feature modules together.');
  }
  validateAppProjectInputs(targetDir, currentManifest, readJsonFile(path.join(targetDir, 'package.json')), true);
  const initializedPaths = new Set(snapshot.initFiles.map((file) => file.path));
  const initialFiles = Object.entries(original.lock.managedFileHashes).filter(([relativePath]) =>
    !initializedPaths.has(relativePath) && !(compatiblePatch && relativePath === SCAFFOLD_INTENT_PATH));
  try {
    validateManagedAppFiles(targetDir, original, undefined, Object.fromEntries(initialFiles));
  } catch (cause) {
    if (!compatiblePatch) throw cause;
    throw new Error(`${cause.message}. Review the listed files. For an untouched scaffold from a different generator, run nimi-app init with its exact creator ${minVersion(creatorSpec).version} (published package or original tarball), then sync with the selected tool.`, { cause });
  }
  const managedFiles = snapshot.filesWithoutLock.filter((file) => snapshot.lock.managedFileHashes[file.path]);
  const planned = [...managedFiles.map((file) => {
    let content = file.content;
    if (file.path === 'nimi.app.yaml' && currentManifest) {
      const next = parseYaml(content);
      for (const field of APP_AUTHOR_DECLARATION_FIELDS) if (Object.hasOwn(currentManifest, field)) next[field] = currentManifest[field];
      if (currentManifest.local_development?.web) next.local_development = { ...next.local_development, web: currentManifest.local_development.web };
      if (currentManifest.local_development?.mobile) next.local_development = { ...next.local_development, mobile: currentManifest.local_development.mobile };
      content = stringifyYaml(next, { lineWidth: 0 });
    }
    return plannedFile(targetDir, file.path, content);
  }), ...workflows, ...planLifecycleGuidance(targetDir), ...snapshot.initFiles.map((file) => plannedFile(targetDir, file.path, file.content))];
  const preview = {
    ok: true, command: 'init', dir: targetDir, dryRun: options.dryRun === true,
    skillPath: LIFECYCLE_SKILL_PATH, changes: describeChanges(targetDir, planned), ownerSteps: lifecycleOwnerSteps(versions),
  };
  if (options.dryRun) {
    process.stdout.write(`${options.json ? JSON.stringify(preview, null, 2) : `[nimi-app] init preview: ${preview.changes.map((file) => `${file.action} ${file.path}`).join(', ')}`}\n`);
    return preview;
  }
  if (!runners?.runNimicodingSync) {
    throw new Error('Missing nimicoding sync runner');
  }
  const nimicoding = runners.runNimicodingSync(targetDir, 'apply');
  // The owner may have added its own AGENTS block; compose ours afterward.
  const lockFile = planned.find((file) => file.path === path.join(targetDir, SCAFFOLD_LOCK_PATH));
  applyProjectFiles(targetDir, [...planned.filter((file) => file !== lockFile), ...planLifecycleGuidance(targetDir)]);
  assertProjectConfiguration(targetDir);
  validateManagedAppFiles(targetDir, snapshot);
  assertNimicodingProjectionCurrent(targetDir, runners);
  applyProjectFiles(targetDir, [lockFile]);
  validateAppProjectState(targetDir, effective, runners);
  const payload = {
    ...preview,
    ok: true,
    command: 'init',
    dir: targetDir,
    scaffoldVersion: snapshot.lock.scaffoldVersion,
    profile: snapshot.lock.profile,
    appId: snapshot.lock.appId,
    features: snapshot.lock.features,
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
    appId: result.lock?.appId ?? result.appId,
    features: result.lock?.features ?? [],
    checkedManagedFiles: result.lock ? Object.keys(result.lock.managedFileHashes || {}).length : 0,
    checkedExistingFiles: result.managed === false ? result.checkedFiles : 0,
  };
  if (options.silent) {
    return payload;
  }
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

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018c
// A lock written by an earlier scaffold version can still list a file that the
// current generator creates once for the App to own. Only the declared paths
// may change owner, and only from managed glue to App-owned product code.
const RETIRED_TAURI_GLUE = new Set([
  'src-tauri/Cargo.toml', 'src-tauri/build.rs', 'src-tauri/capabilities/default.json',
  'src-tauri/tauri.conf.json', 'src-tauri/src/main.rs', 'src-tauri/icons/icon.png', 'src-tauri/icons/icon.ico',
]);

function isAppOwnedHandover(relativePath, lockedEntry, current, platform) {
  if (!current && RETIRED_TAURI_GLUE.has(relativePath)) return lockedEntry?.class === 'scaffold-managed glue';
  const knownHandover = SCAFFOLD_APP_OWNED_HANDOVER_PATHS.includes(relativePath)
    || (platform === 'web' && relativePath === 'src/shell/routes/product-area.tsx');
  return knownHandover
    && lockedEntry?.class === 'scaffold-managed glue'
    && current?.owner === 'app-owned'
    && current.class === 'app-owned product code';
}

function assertNoPendingAppOwnedHandover(lock, snapshot) {
  const currentClasses = collectExpectedClasses(snapshot);
  const pending = Object.entries(lock.managedFileHashes || {})
    .filter(([relativePath, entry]) => isAppOwnedHandover(relativePath, entry, currentClasses.get(relativePath), lock.platform))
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
    // The only binary ownership handovers are the retired Tauri icons.
    earlierScaffoldContent: matchesManagedHash(relativePath, readFileSync(filePath), lockedEntry.sha256, !/\.(?:png|ico)$/u.test(relativePath)),
  };
}

function assertNoClassificationConflict(lock, snapshot, targetDir) {
  const currentClasses = collectExpectedClasses(snapshot);
  const handovers = [];
  for (const [relativePath, entry] of Object.entries(lock.managedFileHashes || {})) {
    const current = currentClasses.get(relativePath);
    if (current?.owner === 'managed' && current.class === entry.class) {
      continue;
    }
    if (isAppOwnedHandover(relativePath, entry, current, lock.platform)) {
      handovers.push(describeAppOwnedHandover(targetDir, relativePath, entry));
      continue;
    }
    throw new Error(`Scaffold classification conflict: ${relativePath}. Review its ownership and restore the matching scaffold lock before sync.`);
  }
  for (const [relativePath, entry] of Object.entries(lock.appOwnedInitialHashes || {})) {
    const current = currentClasses.get(relativePath);
    if (current?.owner === 'app-owned' && current.class === entry.class) {
      continue;
    }
    throw new Error(`Scaffold classification conflict: ${relativePath}. Review its ownership and restore the matching scaffold lock before sync.`);
  }
  return handovers;
}

function readCurrentAppManifest(targetDir) {
  const manifestPath = path.join(targetDir, 'nimi.app.yaml');
  if (!existsSync(manifestPath)) return undefined;
  let manifest;
  try { manifest = parseYaml(readFileSync(manifestPath, 'utf8')); }
  catch (error) { throw new Error(`nimi.app.yaml is invalid: ${error.message}`, { cause: error }); }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('nimi.app.yaml must contain an App declaration mapping before init or sync');
  }
  return manifest;
}

export function planManagedAppSync(cwd, options = {}, versions) {
  const targetDir = resolveTargetDir(cwd, options);
  const lock = readLock(targetDir);
  const intent = readIntent(targetDir);
  const currentManifest = readCurrentAppManifest(targetDir);
  const packageJson = readJsonFile(path.join(targetDir, 'package.json'), 'package.json');
  assertStandardNavigationKit(packageJson.dependencies?.['@nimiplatform/kit']);
  const versionedIntent = {
    ...intent,
    version: packageJson.version,
    appIdentity: {
      ...intent.appIdentity,
      version: packageJson.version,
    },
  };
  const snapshot = expectedSnapshotFromLock(lock, versions, versionedIntent, targetDir, { refreshDerived: true });
  // Handed-over files are App-owned now: they are reported, never planned.
  const handovers = assertNoClassificationConflict(lock, snapshot, targetDir);
  const planned = snapshot.filesWithoutLock.filter((file) => snapshot.lock.managedFileHashes[file.path]).map((file) => {
    let content = file.content;
    if (file.path === 'nimi.app.yaml' && currentManifest) {
      const next = parseYaml(content);
      for (const field of APP_AUTHOR_DECLARATION_FIELDS) if (Object.hasOwn(currentManifest, field)) next[field] = currentManifest[field];
      if (currentManifest.local_development?.web) next.local_development = { ...next.local_development, web: currentManifest.local_development.web };
      if (currentManifest.local_development?.mobile) next.local_development = { ...next.local_development, mobile: currentManifest.local_development.mobile };
      content = stringifyYaml(next, { lineWidth: 0 });
    }
    return plannedFile(targetDir, file.path, content);
  });
  planned.push(...planLifecycleGuidance(targetDir), plannedFile(targetDir, SCAFFOLD_LOCK_PATH, `${JSON.stringify(snapshot.lock, null, 2)}\n`));
  return { targetDir, snapshot, planned, handovers, previousDependencies: lock.dependencyMatrix.npm };
}

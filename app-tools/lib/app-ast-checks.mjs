// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-016b
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { validateRemoteAccess } from './app-manifest-v2.mjs';

const CACHE_DIRS = new Set(['.svelte-kit', '.turbo', '.vite', '.tmp']);
const EXCLUDED_TEXT_FILES = new Set(['Cargo.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']);
const EXCLUDED_ROOT_DIRS = new Set([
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
]);

const SCRIPT_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue']);
const HTML_MARKUP_EXTENSIONS = new Set(['.html', '.htm', '.vue']);
const STYLE_EXTENSIONS = new Set(['.css', '.scss', '.less', '.html', '.htm', '.vue']);
const SCANNED_EXTENSIONS = new Set([...SCRIPT_EXTENSIONS, ...HTML_MARKUP_EXTENSIONS, ...STYLE_EXTENSIONS]);
const TEXT_EXTENSIONS = new Set([...SCRIPT_EXTENSIONS, '.json', '.rs', '.toml', '.yaml', '.yml']);
const DIST_WEB_JS_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const DIST_WEB_MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const DIST_WEB_RUNTIME_LEAK_PATTERNS = Object.freeze([
  {
    label: "customElements.define('nimi-shell', ...)",
    pattern: /\bcustomElements\.define\s*\(\s*['"`]nimi-shell['"`]/u,
  },
  {
    label: 'NimiShellCustomElement',
    pattern: /\bNimiShellCustomElement\b/u,
  },
  {
    label: '@nimiplatform/app-shell/runtime',
    pattern: /@nimiplatform\/app-shell\/runtime(?:-loaded)?\b/u,
  },
]);

export const RETIRED_NIMI_MODULE_SPECIFIERS = Object.freeze([
  '@nimiplatform/kit/auth/app',
  '@nimiplatform/kit/core/app-session',
  '@nimiplatform/kit/core/remote-app-session',
  '@nimiplatform/sdk/ai-runner',
  '@nimiplatform/sdk/core/ai-runner',
  '@nimiplatform/sdk/text-runner',
]);

export const RETIRED_NIMI_IMPORT_SYMBOLS = Object.freeze(new Set([
  'AppModelConfigSurface',
  'ModelConfigPanel',
  'AIConfigRecordControls',
  'NimiAppClient',
  'createNimiRuntimePlatformClient',
  'createNimiVercelProvider',
  'NimiAppAccessGate',
  'NimiAppSessionProvider',
  'NimiConnectionDock',
  'NimiStatusPillElement',
  'NimiStatusPillVariant',
  'NimiStatusPillIntrinsicProps',
  'NimiStatusPillCustomElement',
  'WorkbenchRuntimeGate',
  'GeneratedAIConfigPanel',
  'createPlatformClient',
  'generateLocalAppTextCandidate',
  'createLocalAppTextRunner',
]));

function isExcludedRelativeDir(relativeDir) {
  if (!relativeDir || relativeDir === '.') return false;
  const normalized = relativeDir.replace(/\\/gu, '/');
  const segments = normalized.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === '.git' || seg === 'node_modules' || seg === '.output' || CACHE_DIRS.has(seg)) return true;
    if (i === 0 && (seg === '.nuxt' || seg === '.next' || seg.startsWith('.next-'))) return true;
    if (seg === '.nuxt' && segments[i + 1] === 'dist') return true;
    if (i === 0 && (EXCLUDED_ROOT_DIRS.has(seg) || seg.startsWith('dist-'))) return true;
  }
  const projectPath = normalized.replace(/^(?:packages|apps)\/[^/]+\//u, '');
  return (
    /(?:^|\/)android\/app\/src\/main\/assets\/public(?:\/|$)/u.test(normalized)
    || /^android\/(?:.+\/)?build(?:\/|$)/u.test(projectPath)
    || /^apps\/[^/]+\/out(?:\/|$)/u.test(normalized)
    || /^src\/dist(?:\/|$)/u.test(projectPath)
  );
}

function isExplicitDesktopOnlyPath(relativePath) {
  const normalized = relativePath.replace(/\\/gu, '/');
  return (
    /(?:^|\/)(?:[^/]+[._-])?(?:desktop|electron|native)(?:[._-][^/]+)?\.(?:[cm]?[jt]sx?|vue)$/iu.test(normalized)
    || /(?:^|\/)[^/]*(?:Desktop|Electron|Native)[^/]*\.(?:[cm]?[jt]sx?|vue)$/u.test(normalized)
    || /(?:^|\/)(?:[^/]*-)?(?:desktop|electron|src-electron|native)\//iu.test(normalized)
  );
}

function isWebOnlyPath(relativePath) {
  const normalized = relativePath.replace(/\\/gu, '/');
  if (isExplicitDesktopOnlyPath(normalized)) return false;
  return (
    /(?:^|\/)(?:web|src-web)\//iu.test(normalized)
    || /(?:^|\/)[^/]+[._-]web(?:\.[cm]?[jt]sx?|\.vue|\.html?)$/iu.test(normalized)
    || /(?:^|\/)web[._-][^/]+\.(?:[cm]?[jt]sx?|vue|html?)$/iu.test(normalized)
    || /(?:^|\/)web\.html?$/iu.test(normalized)
  );
}

function isMobileOnlyPath(relativePath) {
  const normalized = relativePath.replace(/\\/gu, '/');
  return (
    /(?:^|\/)(?:mobile|src-mobile|android)\//iu.test(normalized)
    || /(?:^|\/)[^/]+[._-]mobile(?:\.[cm]?[jt]sx?|\.vue|\.html?)$/iu.test(normalized)
    || /(?:^|\/)mobile[._-][^/]+\.(?:[cm]?[jt]sx?|vue|html?)$/iu.test(normalized)
    || /(?:^|\/)mobile\.(?:[cm]?[jt]sx?|vue|html?)$/iu.test(normalized)
    || /(?:^|\/)[^/]*Mobile[^/]*\.(?:[cm]?[jt]sx?|vue)$/u.test(normalized)
  );
}

function resolveCandidateInFileSet(basePath, fileSet) {
  const clean = basePath.replace(/\\/gu, '/').replace(/^\/+/u, '');
  if (!clean) return null;
  if (fileSet.has(clean)) return clean;
  const stem = clean.replace(/\.(?:[cm]?js|jsx)$/iu, '');
  const exts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue'];
  for (const ext of exts) {
    if (fileSet.has(`${stem}${ext}`)) return `${stem}${ext}`;
  }
  for (const ext of exts) {
    if (fileSet.has(`${clean}${ext}`)) return `${clean}${ext}`;
  }
  for (const ext of exts) {
    if (fileSet.has(`${clean}/index${ext}`)) return `${clean}/index${ext}`;
  }
  return null;
}

function resolveLocalSpecifier(fromFile, specifier, fileSet, aliasReplacements, authoritativeSubRoot = null) {
  if (!specifier || typeof specifier !== 'string') return null;
  const cleanSpec = specifier.split(/[?#]/u, 1)[0];
  if (!cleanSpec) return null;
  for (const rule of aliasReplacements) {
    if (rule.pattern) {
      if (rule.pattern.test(cleanSpec)) return rule.target;
    } else if (cleanSpec === rule.literal || cleanSpec.startsWith(`${rule.literal}/`)) {
      const replaced = rule.replacement + cleanSpec.slice(rule.literal.length);
      return resolveCandidateInFileSet(path.posix.normalize(replaced), fileSet);
    }
  }
  if (cleanSpec.startsWith('./') || cleanSpec.startsWith('../')) {
    const dir = path.posix.dirname(fromFile);
    const joined = path.posix.normalize(dir === '.' ? cleanSpec : `${dir}/${cleanSpec}`);
    if (joined.startsWith('..')) return null;
    return resolveCandidateInFileSet(joined, fileSet);
  }
  if (cleanSpec.startsWith('@/')) {
    const sub = cleanSpec.slice(2);
    const roots = authoritativeSubRoot
      ? [`${authoritativeSubRoot}/src/`, `${authoritativeSubRoot}/`, 'src/', 'frontend/src/', 'servers/nextjs/', 'app/']
      : ['src/', 'frontend/src/', 'servers/nextjs/', 'app/'];
    for (const rootPrefix of roots) {
      const found = resolveCandidateInFileSet(`${rootPrefix}${sub}`, fileSet);
      if (found) return found;
    }
    return null;
  }
  if (cleanSpec.startsWith('/')) {
    const sub = cleanSpec.slice(1);
    if (authoritativeSubRoot) {
      const underSubRoot = resolveCandidateInFileSet(`${authoritativeSubRoot}/${sub}`, fileSet);
      if (underSubRoot) return underSubRoot;
      return null;
    }
    return resolveCandidateInFileSet(sub, fileSet) ?? resolveCandidateInFileSet(`web/${sub}`, fileSet);
  }
  return null;
}

function isDedicatedWebEntryPath(relativePath) {
  const normalized = relativePath.replace(/\\/gu, '/');
  if (isExplicitDesktopOnlyPath(normalized)) return false;
  return (
    /(?:^|\/)web\.html?$/iu.test(normalized)
    || /(?:^|\/)(?:web|src-web)\/index\.html?$/iu.test(normalized)
    || /(?:^|\/)(?:main|entry|index|app)[._-]web\.[cm]?[jt]sx?$/iu.test(normalized)
    || /(?:^|\/)(?:web|src-web)\/(?:main|entry|index)\.[cm]?[jt]sx?$/iu.test(normalized)
  );
}

function normalizeStaticSubRoot(raw) {
  if (typeof raw !== 'string') return null;
  const slash = raw.replace(/\\/gu, '/').trim();
  if (!slash) return null;
  const normalized = path.posix.normalize(slash).replace(/^\.\//u, '').replace(/^\/+|\/+$/gu, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null;
  }
  return normalized;
}

function isJoinOrResolveCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = unwrapExpr(node.expression);
  if (!callee) return false;
  if (ts.isIdentifier(callee)) {
    return callee.text === 'join' || callee.text === 'resolve';
  }
  if (ts.isPropertyAccessExpression(callee)) {
    return callee.name.text === 'join' || callee.name.text === 'resolve';
  }
  return false;
}

function resolveStaticPathExpression(node, knownBindings) {
  const expr = unwrapExpr(node);
  if (!expr) return null;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  if (ts.isIdentifier(expr)) {
    return knownBindings.has(expr.text) ? knownBindings.get(expr.text) : null;
  }
  if (isJoinOrResolveCall(expr) && expr.arguments.length >= 1) {
    const args = expr.arguments;
    if (args.length === 1) {
      return resolveStaticPathExpression(args[0], knownBindings);
    }
    const segments = [];
    const first = resolveStaticPathExpression(args[0], knownBindings);
    if (first !== null) {
      segments.push(first);
    }
    for (let i = 1; i < args.length; i += 1) {
      const seg = resolveStaticPathExpression(args[i], knownBindings);
      if (seg === null) return null;
      segments.push(seg);
    }
    return segments.length > 0 ? segments.join('/') : null;
  }
  return null;
}

function isNimiPluginOptionsObject(objectNode) {
  const parent = objectNode.parent;
  if (!parent || !ts.isCallExpression(parent)) return false;
  const callee = unwrapExpr(parent.expression);
  if (!callee) return false;
  const calleeName = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : null;
  return calleeName === 'nimiAppVitePlugin';
}

function extractStaticViteConfig(sourceFile, fileSet, aliasReplacements) {
  const reassigned = new Set();
  const declarations = [];
  const objectLiterals = [];

  const collect = (node) => {
    if (
      ts.isBinaryExpression(node)
      && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isIdentifier(node.left)
    ) {
      reassigned.add(node.left.text);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      declarations.push(node);
    } else if (ts.isObjectLiteralExpression(node)) {
      objectLiterals.push(node);
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  const knownBindings = new Map();
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false;
    for (const decl of declarations) {
      const name = decl.name.text;
      if (reassigned.has(name) || knownBindings.has(name)) continue;
      const resolved = resolveStaticPathExpression(decl.initializer, knownBindings);
      if (resolved !== null) {
        knownBindings.set(name, resolved);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Vite alias entries use the same literal and path bindings as root.
  const aliasPath = expr => normalizeStaticSubRoot(resolveStaticPathExpression(expr, knownBindings));
  for (const obj of objectLiterals) {
    const field = name => obj.properties.find(p => ts.isPropertyAssignment(p) && propertyNameText(p.name) === name)?.initializer;
    if (ts.isPropertyAssignment(obj.parent) && propertyNameText(obj.parent.name) === 'resolve') {
      const aliases = unwrapExpr(field('alias'));
      if (aliases && ts.isObjectLiteralExpression(aliases)) {
        for (const entry of aliases.properties) {
          if (!ts.isPropertyAssignment(entry)) continue;
          const literal = propertyNameText(entry.name);
          const replacement = aliasPath(entry.initializer);
          if (literal && replacement) aliasReplacements.push({ literal, replacement });
        }
      }
    }
    const find = unwrapExpr(field('find'));
    if (!find) continue;
    const replacement = aliasPath(field('replacement'));
    if (!replacement) continue;
    const literal = stringLiteralText(find);
    if (literal) {
      aliasReplacements.push({ literal, replacement });
    } else if (ts.isRegularExpressionLiteral(find)) {
      const target = resolveCandidateInFileSet(replacement, fileSet);
      if (!target) continue;
      const end = find.text.lastIndexOf('/');
      try {
        const pattern = new RegExp(find.text.slice(1, end), find.text.slice(end + 1).replace(/[gy]/gu, ''));
        aliasReplacements.push({ pattern, target });
      } catch {
        // Leave unsupported patterns to the build tool.
      }
    }
  }

  for (const obj of objectLiterals) {
    if (isNimiPluginOptionsObject(obj)) continue;
    for (const prop of obj.properties) {
      let rawSubRoot = null;
      if (ts.isPropertyAssignment(prop) && propertyNameText(prop.name) === 'root') {
        rawSubRoot = resolveStaticPathExpression(prop.initializer, knownBindings);
      } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'root') {
        rawSubRoot = knownBindings.has('root') ? knownBindings.get('root') : null;
      }
      const subRoot = normalizeStaticSubRoot(rawSubRoot);
      if (subRoot && fileSet.has(`${subRoot}/index.html`)) {
        return {
          authoritativeRootSeed: `${subRoot}/index.html`,
          authoritativeSubRoot: subRoot,
        };
      }
    }
  }
  return { authoritativeRootSeed: null, authoritativeSubRoot: null };
}

function extractViteWebHints(webConfigs, fileSet) {
  const aliasReplacements = [];
  const extraSeeds = [];
  const htmlReplacements = [];
  let authoritativeRootSeed = null;
  let authoritativeSubRoot = null;
  const config = ['vite.web.config.ts', 'vite.web.config.mts', 'vite.web.config.mjs', 'vite.web.config.js', 'vite-nimi-web.config.ts']
    .map(name => webConfigs.get(name)).find(file => file?.text)
    ?? ['vite.config.ts', 'vite.config.mts', 'vite.config.mjs', 'vite.config.js']
      .map(name => webConfigs.get(name)).find(file => file && /\bweb-release\b|\bnimi-web\b/u.test(file.text));
  if (config) {
    const webConfigText = config.text;
    const staticSubRoot = extractStaticViteConfig(config, fileSet, aliasReplacements);
    authoritativeRootSeed = staticSubRoot.authoritativeRootSeed;
    authoritativeSubRoot = staticSubRoot.authoritativeSubRoot;
    // Detect HTML entry replacement targets like `.replace('/src/main.tsx', '/src/main.web.tsx')` or `.replace('/desktop.tsx', '/web.tsx')`
    for (const m of webConfigText.matchAll(/\.replace\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*['"`]([^'"`]+)['"`]\s*\)/gu)) {
      const fromStr = m[1];
      const toStr = m[2];
      const cleanTo = toStr.replace(/^\.?\//u, '');
      const resolved = (authoritativeSubRoot
        ? resolveCandidateInFileSet(`${authoritativeSubRoot}/${cleanTo}`, fileSet)
        : null) ?? resolveCandidateInFileSet(cleanTo, fileSet);
      if (resolved && !isExplicitDesktopOnlyPath(resolved) && !isMobileOnlyPath(resolved)) {
        extraSeeds.push(resolved);
        htmlReplacements.push([fromStr, toStr]);
      }
    }
  }
  const hasWebHtmlSwap = extraSeeds.length > 0;
  return { aliasReplacements, extraSeeds, htmlReplacements, authoritativeRootSeed, authoritativeSubRoot, hasWebHtmlSwap };
}

function computeHybridWebReachable(files, webConfigs, localSpecifiersByFile) {
  const fileSet = new Set(files);
  const {
    aliasReplacements,
    extraSeeds,
    htmlReplacements,
    authoritativeRootSeed,
    authoritativeSubRoot,
    hasWebHtmlSwap,
  } = extractViteWebHints(webConfigs, fileSet);
  const webSeeds = new Set(extraSeeds);
  if (authoritativeRootSeed) {
    webSeeds.add(authoritativeRootSeed);
  } else {
    let hasDedicatedWebEntry = false;
    for (const relativePath of files) {
      if (isWebOnlyPath(relativePath)) {
        webSeeds.add(relativePath);
      }
      if (isDedicatedWebEntryPath(relativePath)) {
        hasDedicatedWebEntry = true;
      }
    }
    const indexHtmlHasScripts = (localSpecifiersByFile.get('index.html')?.length ?? 0) > 0;
    if (!hasDedicatedWebEntry && !hasWebHtmlSwap && indexHtmlHasScripts) {
      webSeeds.add('index.html');
    }
  }
  const reachable = new Map();
  const queue = [];
  for (const seed of webSeeds) {
    reachable.set(seed, seed);
    queue.push(seed);
  }
  while (queue.length > 0) {
    const current = queue.shift();
    const chain = reachable.get(current);
    const specs = localSpecifiersByFile.get(current) || [];
    const isHtml = current.endsWith('.html') || current.endsWith('.htm');
    for (let spec of specs) {
      if (isHtml && htmlReplacements.length > 0) {
        for (const [fromStr, toStr] of htmlReplacements) {
          if (spec.includes(fromStr)) {
            spec = spec.replace(fromStr, toStr);
          }
        }
      }
      const target = resolveLocalSpecifier(current, spec, fileSet, aliasReplacements, authoritativeSubRoot);
      if (!target || reachable.has(target)) continue;
      reachable.set(target, `${chain} -> ${target}`);
      queue.push(target);
    }
  }
  return { webSeeds, reachable };
}

function isTestOrSkillPath(relativePath) {
  return /^(?:test|tests)\//u.test(relativePath)
    || /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/iu.test(relativePath)
    || /^(?:\.agents|\.claude)\/skills\//u.test(relativePath)
    || /^\.nimi\/(?:config|contracts|methodology|spec|local|cache)\//u.test(relativePath);
}

const CARGO_CACHEDIR_TAG_SIGNATURE = 'Signature: 8a477f597d28d172789f06886806bc55';

function hasCargoBuildOutputArtifacts(dirPath) {
  if (statSync(path.join(dirPath, '.rustc_info.json'), { throwIfNoEntry: false })?.isFile()) {
    return true;
  }
  const hasProfileArtifacts = (candidateDir) => {
    const hasCargoLock = statSync(path.join(candidateDir, '.cargo-lock'), { throwIfNoEntry: false })?.isFile();
    if (!hasCargoLock) return false;
    return ['deps', '.fingerprint', 'build'].some(
      (subdir) => statSync(path.join(candidateDir, subdir), { throwIfNoEntry: false })?.isDirectory(),
    );
  };
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const childDir = path.join(dirPath, entry.name);
    if (hasProfileArtifacts(childDir)) return true;
    let nestedEntries;
    try {
      nestedEntries = readdirSync(childDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const nested of nestedEntries) {
      if (nested.isDirectory() && hasProfileArtifacts(path.join(childDir, nested.name))) {
        return true;
      }
    }
  }
  return false;
}

export function isNestedCargoBuildDir(fullPath) {
  const parentCargoToml = path.join(path.dirname(fullPath), 'Cargo.toml');
  if (!statSync(parentCargoToml, { throwIfNoEntry: false })?.isFile()) return false;
  const cacheTagPath = path.join(fullPath, 'CACHEDIR.TAG');
  const cacheTagStat = statSync(cacheTagPath, { throwIfNoEntry: false });
  if (!cacheTagStat?.isFile() || cacheTagStat.size > 4096) return false;
  let cacheTag = '';
  try {
    cacheTag = readFileSync(cacheTagPath, 'utf8');
  } catch {
    return false;
  }
  if (!cacheTag.startsWith(CARGO_CACHEDIR_TAG_SIGNATURE) || !/\bcargo\b/iu.test(cacheTag)) {
    return false;
  }
  return hasCargoBuildOutputArtifacts(fullPath);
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
  return isNestedCargoBuildDir(fullPath);
}

function isPythonVirtualEnv(directory) {
  const config = path.join(directory, 'pyvenv.cfg');
  const marker = statSync(config, { throwIfNoEntry: false });
  return marker?.isFile() && marker.size <= 1024 * 1024
    && ['bin', 'Scripts'].some(name => statSync(path.join(directory, name), { throwIfNoEntry: false })?.isDirectory())
    && /^home[ \t]*=[ \t]*\S/mu.test(readFileSync(config, 'utf8'));
}

function collectProjectFiles(rootDir, plannedSources, includeText) {
  const astFiles = new Set();
  const textFiles = new Set();
  const add = (relativePath, size) => {
    const ext = path.extname(relativePath).toLowerCase();
    const ast = SCANNED_EXTENSIONS.has(ext) && !isTestOrSkillPath(relativePath);
    const text = includeText && TEXT_EXTENSIONS.has(ext) && !EXCLUDED_TEXT_FILES.has(path.posix.basename(relativePath))
      && !/^\.nimi\/(?:config|contracts|methodology|spec|local|cache)\//u.test(relativePath);
    if ((!ast && !text) || size() > 1024 * 1024) return;
    if (ast) astFiles.add(relativePath);
    if (text) textFiles.add(relativePath);
  };
  const walk = (directory, parent = '') => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      const relative = path.posix.join(parent, entry.name);
      if (entry.isDirectory()) {
        if (isExcludedRelativeDir(relative)) continue;
        if (parent && isNestedFrameworkBuildDir(entry.name, fullPath)) continue;
        if (existsSync(path.join(fullPath, '.git')) || isPythonVirtualEnv(fullPath)) continue;
        walk(fullPath, relative);
      } else if (entry.isFile() && !plannedSources?.has(relative)) {
        add(relative, () => statSync(fullPath).size);
      }
    }
  };
  if (existsSync(rootDir)) walk(rootDir);
  for (const [relativePath, content] of plannedSources || []) {
    if (content === null || isExcludedRelativeDir(path.posix.dirname(relativePath))) continue;
    add(relativePath, () => Buffer.byteLength(content));
  }
  return { astFiles, textFiles };
}

export function scanDirectoryRuntimeLeaks(directory) {
  const root = path.resolve(directory);
  const errors = [];
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return errors;
  }
  const chunkPaths = [];
  const walk = (currentDir) => {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!DIST_WEB_JS_EXTENSIONS.has(ext)) continue;
      const stat = statSync(fullPath);
      if (stat.size > DIST_WEB_MAX_CHUNK_BYTES) continue;
      chunkPaths.push(path.relative(root, fullPath).split(path.sep).join('/'));
    }
  };
  walk(root);
  for (const relativePath of chunkPaths.sort((a, b) => a.localeCompare(b))) {
    const text = readFileSync(path.join(root, relativePath), 'utf8');
    const matched = DIST_WEB_RUNTIME_LEAK_PATTERNS.find(({ pattern }) => pattern.test(text));
    if (matched) {
      errors.push(
        `${relativePath}: web bundle leaks host-injected shell runtime (${matched.label}); keep @nimiplatform/app-shell/runtime out of web builds`,
      );
    }
  }
  return errors;
}

function scanDistWebRuntimeLeaks(targetDir, manifest, plannedSources, errors) {
  const carriers = Array.isArray(manifest?.carriers) ? manifest.carriers : [];
  const hasNative = carriers.includes('native');
  const candidateDirs = new Set(['dist-web']);
  if (!hasNative) {
    const outDir = typeof manifest?.build?.output_dir === 'string' && manifest.build.output_dir.trim()
      ? manifest.build.output_dir.trim().replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
      : 'dist/renderer';
    if (outDir) candidateDirs.add(outDir);
  }
  const targetWebPayload = manifest?.build?.targets?.web?.payload_path
    ?? manifest?.targets?.web?.payload_path;
  const webPayloadDir = typeof targetWebPayload === 'string'
    ? targetWebPayload.trim().replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
    : '';
  if (webPayloadDir && (!hasNative || webPayloadDir !== 'dist/renderer')) {
    candidateDirs.add(webPayloadDir);
  }
  if (!hasNative) {
    const managedTargetPayload = manifest?.build?.targets?.['desktop-universal']?.payload_path
      ?? manifest?.targets?.['desktop-universal']?.payload_path;
    const managedPayloadDir = typeof managedTargetPayload === 'string'
      ? managedTargetPayload.trim().replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
      : '';
    if (managedPayloadDir) {
      candidateDirs.add(managedPayloadDir);
    }
  }

  const prefixes = [...candidateDirs].map((dir) => `${dir}/`);
  const standaloneShellPaths = manifest?.public_slug
    ? new Set()
    : new Set(
        [...candidateDirs].flatMap((dir) => [
          `${dir}/__nimi/shell/standalone/shell.js`,
          `${dir}/__nimi/shell/standalone/shell-preload.js`,
          `${dir}/__nimi/shell/standalone/agent-center.js`,
        ]),
      );
  const chunkPaths = new Set();
  const walk = (currentDir) => {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!DIST_WEB_JS_EXTENSIONS.has(ext)) continue;
      const stat = statSync(fullPath);
      if (stat.size > DIST_WEB_MAX_CHUNK_BYTES) continue;
      chunkPaths.add(path.relative(targetDir, fullPath).split(path.sep).join('/'));
    }
  };
  for (const dir of candidateDirs) {
    const absDir = path.join(targetDir, dir);
    if (existsSync(absDir) && statSync(absDir).isDirectory()) {
      walk(absDir);
    }
  }
  for (const [relativePath, content] of plannedSources || []) {
    const normalized = relativePath.replace(/\\/gu, '/');
    if (!prefixes.some((prefix) => normalized.startsWith(prefix))) continue;
    if (content === null) {
      chunkPaths.delete(normalized);
      continue;
    }
    const ext = path.extname(normalized).toLowerCase();
    if (!DIST_WEB_JS_EXTENSIONS.has(ext)) continue;
    if (Buffer.byteLength(content) <= DIST_WEB_MAX_CHUNK_BYTES) {
      chunkPaths.add(normalized);
    }
  }
  for (const relativePath of [...chunkPaths].sort((a, b) => a.localeCompare(b))) {
    if (standaloneShellPaths.has(relativePath)) continue;
    const raw = plannedSources?.has(relativePath)
      ? Buffer.from(plannedSources.get(relativePath))
      : readFileSync(path.join(targetDir, relativePath));
    const text = raw.toString('utf8');
    const matched = DIST_WEB_RUNTIME_LEAK_PATTERNS.find(({ pattern }) => pattern.test(text));
    if (matched) {
      errors.push(
        `${relativePath}: dist-web bundle leaks host-injected shell runtime (${matched.label}); keep @nimiplatform/app-shell/runtime out of web builds`,
      );
    }
  }
}

function unwrapExpr(node) {
  let current = node;
  while (current && (
    ts.isParenthesizedExpression(current)
    || ts.isAwaitExpression(current)
    || ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isNonNullExpression(current)
    || ts.isTypeAssertionExpression(current)
  )) {
    current = current.expression;
  }
  return current;
}

function stringLiteralText(node) {
  const expr = unwrapExpr(node);
  if (!expr) return null;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  return null;
}

function propertyNameText(node) {
  if (!node) return null;
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isComputedPropertyName(node)) return stringLiteralText(node.expression);
  return stringLiteralText(node);
}

function isRetiredNimiModule(specifier) {
  if (typeof specifier !== 'string') return false;
  return RETIRED_NIMI_MODULE_SPECIFIERS.some((prefix) => (
    specifier === prefix || specifier.startsWith(`${prefix}/`)
  ));
}

function splitAppSource(text, relativePath) {
  const ext = path.extname(relativePath).toLowerCase();
  if (HTML_MARKUP_EXTENSIONS.has(ext)) {
    const blocks = [];
    // Inline JavaScript uses the same checks as standalone files. Leave comments,
    // data scripts and literal text out of both the script and markup scans.
    const markup = text.replace(/<!--[\s\S]*?-->|<(script|style|textarea|title)(?=[\s>])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/\1\s*>/giu, (_, tag, rawAttrs, code) => {
      if (tag?.toLowerCase() !== 'script' || !code) return '';
      const attrs = parseHtmlTagAttributes(rawAttrs);
      if (!attrs || attrs.some(attr => attr.name.toLowerCase() === 'src')) return '';
      const attribute = key => attrs.find(attr => attr.name.toLowerCase() === key)?.value?.trim().toLowerCase();
      const type = attribute('type');
      if (type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/u.test(type)) return '';
      const lang = ext === '.vue' ? attribute('lang') : null;
      const kind = lang === 'tsx' ? ts.ScriptKind.TSX : lang === 'ts' ? ts.ScriptKind.TS
        : ext === '.vue' ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
      blocks.push({ code, kind });
      return '';
    });
    return { blocks, markup };
  }
  if (!SCRIPT_EXTENSIONS.has(ext)) return { blocks: [] };
  const kind = ext === '.ts' || ext === '.mts' || ext === '.cts'
    ? ts.ScriptKind.TS
    : ext === '.tsx'
      ? ts.ScriptKind.TSX
      : ext === '.jsx'
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;
  return { blocks: [{ code: text, kind }] };
}

// Imported records and third-party account settings may contain identical
// field names. Only check arguments that configure a Nimi client or AI call.
function inspectNimiCallOptions(node, sourceFile, sdkCalls, report) {
  const callee = node.expression.getText(sourceFile);
  if (!sdkCalls.has(callee) && !/(?:^|\.)(?:client|runtime)\.ai\.(?:text\.streamTurn|scenario\.execute|scenarioJobs\.submit|generateText|streamText)$/u.test(callee)) return;
  for (const arg of node.arguments ?? []) {
    const options = unwrapExpr(arg);
    if (!ts.isObjectLiteralExpression(options)) continue;
    for (const field of options.properties) {
      const key = propertyNameText(field.name);
      if (key === 'refreshTokenProvider') report('app-owned refresh token provider');
      if (ts.isPropertyAssignment(field) && /^(?:provider|providerId|providerName|model|modelId|modelName|defaultModel|selectedModel)$/iu.test(key)
          && stringLiteralText(field.initializer)) report('provider/model hardcoding');
    }
  }
}

function extractBindingSymbols(pattern) {
  if (!pattern || !ts.isObjectBindingPattern(pattern)) return [];
  const names = [];
  for (const element of pattern.elements) {
    const name = propertyNameText(element.propertyName ?? element.name);
    if (name) names.push(name);
  }
  return names;
}

function templateExpressionText(node) {
  let out = node.head.text;
  for (const span of node.templateSpans) {
    const staticPart = stringLiteralText(span.expression);
    out += staticPart !== null ? staticPart : '${expr}';
    out += span.literal.text;
  }
  return out;
}

// Follow local bindings, including renamed methods. A name like "current" or
// "openModelDrawer" alone says nothing about which component owns the call.
function inspectRetiredDrawerCalls(sourceFile, report) {
  const shellName = /^(?:nimi)?shell(?:Ref|El|Element)?$/iu;
  const isShellGetter = name => name === 'getNimiShell' || name === 'waitForNimiShell';
  const namedBinding = name => isShellGetter(name) ? 'factory' : shellName.test(name) ? 'shell' : null;
  const shellType = type => type && (ts.isUnionTypeNode(type)
    ? type.types.some(shellType)
    : ts.isTypeReferenceNode(type) && type.typeName.getText(sourceFile) === 'NimiShellElement');
  const isDrawer = name => name === 'openModelDrawer' || name === 'closeModelDrawer';
  const member = (base, name) => {
    if (base === 'module' && isShellGetter(name)) return 'factory';
    if (base === 'ref' && name === 'current') return 'shell';
    if (base !== 'shell') return null;
    if (name === 'current' || name === 'value') return 'shell';
    return isDrawer(name) ? name : null;
  };
  const binding = (node, scope, localName) => {
    if (node && (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && shellType(node.type)) return 'shell';
    const expr = unwrapExpr(node);
    if (!expr) return null;
    if (ts.isIdentifier(expr)) return scope.has(expr.text) ? scope.get(expr.text) : namedBinding(expr.text);
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const name = ts.isPropertyAccessExpression(expr) ? expr.name.text : stringLiteralText(expr.argumentExpression);
      return member(binding(expr.expression, scope), name);
    }
    if (ts.isBinaryExpression(expr) && (expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      || expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      return binding(expr.left, scope) ?? binding(expr.right, scope);
    }
    if (ts.isCallExpression(expr)) {
      const callee = unwrapExpr(expr.expression);
      const name = ts.isIdentifier(callee) ? callee.text : callee.name?.text;
      if (binding(callee, scope) === 'factory') return 'shell';
      if (name === 'bind' && ts.isPropertyAccessExpression(callee)) {
        const method = binding(callee.expression, scope);
        return isDrawer(method) ? method : null;
      }
      if (name === 'useRef' || name === 'createRef') {
        const initial = expr.arguments[0];
        if (expr.typeArguments?.some(shellType) || binding(initial, scope) === 'shell'
          || (shellName.test(localName) && !expr.typeArguments && (!initial || initial.kind === ts.SyntaxKind.NullKeyword))) {
          return 'ref';
        }
      }
      if (name === 'querySelector' || name === 'createElement') {
        const selector = stringLiteralText(expr.arguments[0]);
        if (selector && selectorTargetsElement(selector, /(?:^|\|)nimi-shell(?:$|[.#:\[])/iu)) return 'shell';
      }
    }
    return null;
  };
  const visit = (node, scope) => {
    if (ts.isFunctionLike(node) || ts.isBlock(node) || ts.isCatchClause(node)) scope = new Map(scope);
    if (ts.isImportDeclaration(node)) {
      const specifier = stringLiteralText(node.moduleSpecifier);
      const appShell = specifier === '@nimiplatform/app-shell'
        || specifier === '@nimiplatform/app-shell/runtime'
        || specifier === '@nimiplatform/app-shell/mobile';
      if (node.importClause?.name) scope.set(node.importClause.name.text, null);
      const imports = node.importClause?.namedBindings;
      if (imports && ts.isNamespaceImport(imports)) scope.set(imports.name.text, appShell ? 'module' : null);
      if (imports && ts.isNamedImports(imports)) {
        for (const el of imports.elements) {
          const getter = appShell && isShellGetter((el.propertyName ?? el.name).text);
          scope.set(el.name.text, getter ? 'factory' : null);
        }
      }
    } else if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
      const value = shellType(node.type) ? 'shell' : binding(node.initializer, scope, node.name.text);
      if (ts.isIdentifier(node.name)) {
        scope.set(node.name.text, node.initializer || node.type ? value : namedBinding(node.name.text));
      } else if (ts.isObjectBindingPattern(node.name)) {
        for (const el of node.name.elements) {
          if (!ts.isIdentifier(el.name)) continue;
          const name = propertyNameText(el.propertyName ?? el.name);
          scope.set(el.name.text, member(value, name));
        }
      }
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const { left, right } = node;
      if (ts.isIdentifier(left)) scope.set(left.text, binding(right, scope, left.text));
      if (ts.isPropertyAccessExpression(left) && left.name.text === 'current' && ts.isIdentifier(left.expression)) {
        scope.set(left.expression.text, binding(right, scope) === 'shell' ? 'ref' : null);
      }
    } else if (ts.isCallExpression(node)) {
      const method = binding(node.expression, scope);
      if (isDrawer(method)) report(method);
    }
    ts.forEachChild(node, child => visit(child, scope));
  };
  visit(sourceFile, new Map());
}

function retiredStatusPillError(relativePath, subject = '<nimi-status-pill>') {
  return `${relativePath}: retired ${subject}. Remove it and use the default <nimi-shell> edge handle for connection status and Nimi Center.`;
}

function getModuleLoad(node) {
  const expr = unwrapExpr(node);
  if (!expr || !ts.isCallExpression(expr)) return null;
  const callee = expr.expression;
  const isLoad = callee.kind === ts.SyntaxKind.ImportKeyword
    || (ts.isIdentifier(callee) && callee.text === 'require');
  return isLoad ? stringLiteralText(expr.arguments[0]) : null;
}

function startsBindingScope(node) {
  return ts.isFunctionLike(node) || ts.isBlock(node) || ts.isCatchClause(node)
    || ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node);
}

function inspectStatusPillFactories(sourceFile, report) {
  const bindings = new Map([
    ['document', 'document'], ['customElements', 'registry'], ['React', 'react'],
    ['window', 'global'], ['self', 'global'], ['globalThis', 'global'],
  ]);
  const framework = specifier => specifier === 'vue' || specifier === 'react' ? specifier : null;
  const member = (owner, name) => {
    if (owner === 'global' && name === 'document') return 'document';
    if (owner === 'global' && name === 'customElements') return 'registry';
    if (name === 'ownerDocument') return 'document';
    if (owner === 'document' && name === 'createElementNS') return 'factoryNS';
    if ((owner === 'react' || owner === 'document') && name === 'createElement') return 'factory';
    if (owner === 'vue' && name === 'h') return 'factory';
    if (owner === 'registry' && name === 'define') return 'register';
    return null;
  };
  const binding = (node, scope) => {
    const expr = unwrapExpr(node);
    if (!expr) return null;
    if (ts.isIdentifier(expr)) return scope.get(expr.text);
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const name = ts.isPropertyAccessExpression(expr) ? expr.name.text : stringLiteralText(expr.argumentExpression);
      return member(binding(expr.expression, scope), name);
    }
    return framework(getModuleLoad(expr));
  };
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause || statement.importClause.isTypeOnly) continue;
    const owner = framework(stringLiteralText(statement.moduleSpecifier));
    const { name, namedBindings } = statement.importClause;
    if (name) bindings.set(name.text, owner);
    if (namedBindings && ts.isNamespaceImport(namedBindings)) bindings.set(namedBindings.name.text, owner);
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const item of namedBindings.elements) {
        if (item.isTypeOnly) continue;
        const imported = (item.propertyName ?? item.name).text;
        bindings.set(item.name.text, imported === 'default' ? owner : member(owner, imported));
      }
    }
  }

  const visit = (node, scope) => {
    if (startsBindingScope(node)) scope = new Map(scope);
    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      for (const statement of node.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name) scope.delete(statement.name.text);
      }
    }
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) {
      const owner = binding(node.initializer, scope);
      if (ts.isIdentifier(node.name)) scope.set(node.name.text, owner);
      else {
        for (const el of node.name.elements) {
          if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) {
            scope.set(el.name.text, member(owner, propertyNameText(el.propertyName ?? el.name)));
          }
        }
      }
    } else if (ts.isCallExpression(node)) {
      const target = binding(node.expression, scope);
      if (target === 'factory' || target === 'factoryNS' || target === 'register') {
        const tag = stringLiteralText(node.arguments[target === 'factoryNS' ? 1 : 0]);
        if (tag?.toLowerCase() === 'nimi-status-pill') report();
      }
    }
    ts.forEachChild(node, child => visit(child, scope));
  };
  visit(sourceFile, bindings);
}

function inspectScriptAst(relativePath, blocks, { carriers, errors, referencedSlotIds, runtimeImportFiles, localSpecifiers }) {
  const hasNative = carriers.includes('native');
  const hasWeb = carriers.includes('web');
  const hasManagedWeb = carriers.includes('managed-web');
  const hasMobile = carriers.includes('mobile');
  const isHybridNative = hasNative && (hasWeb || hasManagedWeb);
  if (blocks.length === 0) return;

  const checkModuleSpecifier = (specifier, { isTypeOnly = false } = {}) => {
    if (!specifier) return;
    if (!isTypeOnly && localSpecifiers && isHybridNative) {
      localSpecifiers.push(specifier);
    }
    if (specifier === '@nimiplatform/app-shell/runtime') {
      if (!hasNative) {
        errors.push(`${relativePath}: importing @nimiplatform/app-shell/runtime is forbidden for web/managed-web carriers (shell runtime is host-injected; use @nimiplatform/app-shell)`);
      } else if (isMobileOnlyPath(relativePath)) {
        errors.push(`${relativePath}: importing @nimiplatform/app-shell/runtime is forbidden in mobile files (use @nimiplatform/app-shell/mobile)`);
      } else if (isHybridNative && runtimeImportFiles) {
        runtimeImportFiles.add(relativePath);
      }
    }
    if (specifier === '@nimiplatform/app-shell/mobile' && !hasMobile) {
      errors.push(`${relativePath}: importing @nimiplatform/app-shell/mobile is forbidden unless carriers includes mobile`);
    }
    if (isRetiredNimiModule(specifier)) {
      errors.push(`${relativePath}: retired Nimi module import is forbidden: ${specifier}`);
    }
  };

  for (const sourceFile of blocks) {
    const code = sourceFile.text;
    if (/nimi-status-pill|\\[ux]/iu.test(code)) {
      inspectStatusPillFactories(sourceFile, () => errors.push(retiredStatusPillError(relativePath)));
    }
    const sdkCalls = new Set();
    if (/(?:open|close)ModelDrawer/u.test(code)) {
      inspectRetiredDrawerCalls(sourceFile, method => {
        errors.push(`${relativePath}: retired ${method} call. Use openCenter or closeCenter.`);
      });
    }

    const checkSymbolFromNimi = (symbolName, specifier) => {
      if (specifier.startsWith('@nimiplatform/kit/features/agent-center')
        && (symbolName === 'mountEmbeddedAgentCenter' || symbolName === 'AppAgentCenterEntry')) {
        errors.push(`${relativePath}: "${symbolName}" embeds Agent Center. Ordinary Apps open partner management with shell.openCenter({ section: 'agents' }).`);
      }
      if (symbolName === 'ModelConfigAIConfigSurface') {
        errors.push(`${relativePath}: "${symbolName}" is for management views. Ordinary Apps open model settings with shell.openCenter({ section: 'models' }). Add slotId to target a declared slot.`);
      }
      if (RETIRED_NIMI_IMPORT_SYMBOLS.has(symbolName)) {
        if (symbolName.startsWith('NimiStatusPill')) {
          errors.push(retiredStatusPillError(relativePath, symbolName));
          return;
        }
        errors.push(`${relativePath}: retired Nimi symbol import "${symbolName}" from ${specifier} is forbidden`);
      }
    };

    const inspectJsxPill = (node) => {
      const tagName = ts.isIdentifier(node.tagName) ? node.tagName.text : null;
      if (tagName?.toLowerCase() === 'nimi-status-pill') errors.push(retiredStatusPillError(relativePath));
      if (tagName !== 'nimi-model-pill') return;
      let hasSlotAttr = false;
      let hasSlotIdAttr = false;
      for (const prop of node.attributes.properties) {
        if (!ts.isJsxAttribute(prop)) continue;
        const attrName = ts.isIdentifier(prop.name) ? prop.name.text : prop.name.getText(sourceFile);
        if (attrName === 'slot') {
          hasSlotAttr = true;
          errors.push(`${relativePath}: <nimi-model-pill slot=...> is forbidden; use <nimi-model-pill slot-id="...">`);
        } else if (attrName === 'slot-id') {
          hasSlotIdAttr = true;
          let literal = null;
          if (prop.initializer && ts.isStringLiteral(prop.initializer)) {
            literal = prop.initializer.text;
          } else if (prop.initializer && ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
            literal = stringLiteralText(prop.initializer.expression);
          }
          if (literal !== null) {
            if (!literal.trim()) {
              errors.push(`${relativePath}: <nimi-model-pill slot-id=""> must reference a non-empty declared ai_slots slot_id`);
            } else {
              referencedSlotIds.push({ file: relativePath, slotId: literal.trim(), kind: 'pill' });
            }
          }
        }
      }
      if (!hasSlotIdAttr && !hasSlotAttr) {
        errors.push(`${relativePath}: <nimi-model-pill> requires a slot-id attribute matching a declared ai_slots entry`);
      }
    };

    const memberName = node => ts.isPropertyAccessExpression(node) ? node.name.text
      : ts.isElementAccessExpression(node) ? stringLiteralText(node.argumentExpression) : null;
    const realmOwner = expression => {
      const owner = unwrapExpr(expression);
      return ts.isIdentifier(owner) ? ['realm', 'realmClient'].includes(owner.text)
        : memberName(owner) === 'realm';
    };
    const realmRawAccess = expression => {
      const raw = unwrapExpr(expression);
      return ['raw', 'unsafeRaw'].includes(memberName(raw)) && realmOwner(raw.expression);
    };

    const visit = (node, parent, nimiNamespaceBindings, rawBindings) => {
      if (startsBindingScope(node)) {
        nimiNamespaceBindings = new Map(nimiNamespaceBindings);
        rawBindings = new Set(rawBindings);
      }
      if (ts.isFunctionLike(node)) {
        for (const param of node.parameters) {
          if (ts.isIdentifier(param.name)) {
            nimiNamespaceBindings.delete(param.name.text);
            rawBindings.delete(param.name.text);
          }
        }
      }
      if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
        nimiNamespaceBindings.delete(node.name.text);
        rawBindings.delete(node.name.text);
        if (node.initializer && realmRawAccess(node.initializer)) rawBindings.add(node.name.text);
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        inspectNimiCallOptions(node, sourceFile, sdkCalls, label => errors.push(relativePath + ': ' + label));
      }
      if (ts.isImportDeclaration(node)) {
        const specifier = stringLiteralText(node.moduleSpecifier);
        if (specifier) {
          const isTypeOnlyImport = Boolean(node.importClause?.isTypeOnly)
            || (
              Boolean(node.importClause)
              && !node.importClause.name
              && Boolean(node.importClause.namedBindings)
              && ts.isNamedImports(node.importClause.namedBindings)
              && node.importClause.namedBindings.elements.length > 0
              && node.importClause.namedBindings.elements.every((el) => el.isTypeOnly)
            );
          checkModuleSpecifier(specifier, { isTypeOnly: isTypeOnlyImport });
          if (specifier.startsWith('@nimiplatform/') && node.importClause) {
            if (node.importClause.name) {
              nimiNamespaceBindings.set(node.importClause.name.text, specifier);
            }
            const bindings = node.importClause.namedBindings;
            if (bindings && ts.isNamespaceImport(bindings)) {
              nimiNamespaceBindings.set(bindings.name.text, specifier);
            } else if (bindings && ts.isNamedImports(bindings)) {
              for (const el of bindings.elements) {
                const imported = propertyNameText(el.propertyName ?? el.name);
                if (imported) checkSymbolFromNimi(imported, specifier);
                if (specifier.startsWith('@nimiplatform/sdk') && (imported === 'raw' || imported === 'unsafeRaw')) {
                  rawBindings.add(el.name.text);
                }
                if (specifier.startsWith('@nimiplatform/sdk') && /^(?:create|connect|open|generateText|streamText|Runtime$)/u.test(imported)) {
                  sdkCalls.add(el.name.text);
                }
              }
            }
          }
        }
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && node.qualifier && ts.isIdentifier(node.qualifier)) {
        const specifier = stringLiteralText(node.argument.literal);
        if (specifier?.startsWith('@nimiplatform/')) checkSymbolFromNimi(node.qualifier.text, specifier);
      } else if (ts.isInterfaceDeclaration(node) && ['IntrinsicElements', 'HTMLElementTagNameMap'].includes(node.name.text)) {
        if (node.members.some(member => propertyNameText(member.name) === 'nimi-status-pill')) {
          errors.push(retiredStatusPillError(relativePath));
        }
      } else if (ts.isExportDeclaration(node)) {
        const specifier = stringLiteralText(node.moduleSpecifier);
        if (specifier) {
          const isTypeOnlyExport = Boolean(node.isTypeOnly)
            || (
              Boolean(node.exportClause)
              && ts.isNamedExports(node.exportClause)
              && node.exportClause.elements.length > 0
              && node.exportClause.elements.every((el) => el.isTypeOnly)
            );
          checkModuleSpecifier(specifier, { isTypeOnly: isTypeOnlyExport });
          if (specifier.startsWith('@nimiplatform/') && node.exportClause && ts.isNamedExports(node.exportClause)) {
            for (const el of node.exportClause.elements) {
              const exported = propertyNameText(el.propertyName ?? el.name);
              if (exported) checkSymbolFromNimi(exported, specifier);
            }
          }
        }
      } else if (ts.isCallExpression(node)) {
        const dynamicSpecifier = getModuleLoad(node);
        if (dynamicSpecifier) {
          checkModuleSpecifier(dynamicSpecifier);
        }
        const callee = unwrapExpr(node.expression);
        if (memberName(callee) === 'request') {
          const target = unwrapExpr(callee.expression);
          if (realmRawAccess(target) || (ts.isIdentifier(target) && rawBindings.has(target.text))) {
            errors.push(`${relativePath}: Realm raw request bypass`);
          }
        }
        if (ts.isPropertyAccessExpression(node.expression)) {
          const receiver = node.expression.expression.getText(sourceFile);
          const method = node.expression.name.text;
          if (/statusPill|nimi-status-pill/iu.test(receiver) && ['openMenu', 'closeMenu', 'toggleMenu'].includes(method)) {
            errors.push(`${relativePath}: retired status menu. Use shell.openCenter({ section: 'account' }).`);
          }
          if (method === 'openCenter' && node.arguments.length && /shell/iu.test(receiver)) {
            const target = unwrapExpr(node.arguments[0]);
            if (ts.isObjectLiteralExpression(target)) {
              const field = target.properties.find(p => ts.isPropertyAssignment(p) && propertyNameText(p.name) === 'slotId');
              const slotId = field && stringLiteralText(field.initializer);
              if (typeof slotId === 'string') referencedSlotIds.push({ file: relativePath, slotId, kind: 'center' });
            }
          }
        }
        // Check el.setAttribute('slot', ...) on nimi-model-pill creation/selection
        if (
          ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'setAttribute'
          && node.arguments.length >= 2
          && stringLiteralText(node.arguments[0]) === 'slot'
          && isModelPillSetAttributeReceiver(node.expression.expression, sourceFile)
        ) {
          errors.push(`${relativePath}: setting "slot" attribute on <nimi-model-pill> is forbidden; use "slot-id"`);
        }
      } else if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parameters[0]
        && ts.isCallExpression(parent) && parent.arguments[0] === node
        && ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === 'then') {
        // Keep the dynamic import binding inside its own callback.
        const thenSpecifier = getModuleLoad(parent.expression.expression);
        if (thenSpecifier?.startsWith('@nimiplatform/')) {
          const paramName = node.parameters[0].name;
          if (ts.isIdentifier(paramName)) {
            nimiNamespaceBindings.set(paramName.text, thenSpecifier);
          } else {
            for (const sym of extractBindingSymbols(paramName)) checkSymbolFromNimi(sym, thenSpecifier);
          }
        }
      } else if (ts.isVariableDeclaration(node) && node.initializer) {
        const dynamicSpecifier = getModuleLoad(node.initializer);
        if (dynamicSpecifier?.startsWith('@nimiplatform/')) {
          if (ts.isIdentifier(node.name)) {
            nimiNamespaceBindings.set(node.name.text, dynamicSpecifier);
          } else {
            for (const sym of extractBindingSymbols(node.name)) {
              checkSymbolFromNimi(sym, dynamicSpecifier);
            }
          }
        } else if (ts.isObjectBindingPattern(node.name)) {
          const rhs = unwrapExpr(node.initializer);
          const specifier = ts.isIdentifier(rhs) && nimiNamespaceBindings.get(rhs.text);
          if (specifier) {
            for (const sym of extractBindingSymbols(node.name)) {
              checkSymbolFromNimi(sym, specifier);
            }
          }
        }
      } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isQualifiedName(node)) {
        const base = ts.isQualifiedName(node) ? node.left : unwrapExpr(node.expression);
        const specifier = ts.isIdentifier(base) ? nimiNamespaceBindings.get(base.text) : getModuleLoad(base);
        if (specifier?.startsWith('@nimiplatform/')) {
          const prop = ts.isQualifiedName(node) ? node.right.text
            : ts.isElementAccessExpression(node) ? stringLiteralText(node.argumentExpression) : node.name.text;
          if (prop) checkSymbolFromNimi(prop, specifier);
        }
      } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        inspectJsxPill(node);
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
        const text = ts.isTemplateExpression(node) ? templateExpressionText(node) : node.text;
        const writesHtml = ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && parent.right === node && ts.isPropertyAccessExpression(parent.left)
          && ['innerHTML', 'outerHTML'].includes(parent.left.name.text);
        inspectHtmlFragmentPills(relativePath, text, { errors, referencedSlotIds, fromStringLiteral: !writesHtml });
      }

      ts.forEachChild(node, child => visit(child, node, nimiNamespaceBindings, rawBindings));
      // Binding elements have now shadowed any raw names from the outer scope.
      if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && realmOwner(node.initializer)) {
        for (const el of node.name.elements) {
          if (!el.dotDotDotToken && ts.isIdentifier(el.name) && ['raw', 'unsafeRaw'].includes(propertyNameText(el.propertyName ?? el.name))) {
            rawBindings.add(el.name.text);
          }
        }
      }
    };

    visit(sourceFile, null, new Map(), new Set());
  }
}

function selectorTargetsElement(selector, tagPattern) {
  for (const part of selector.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const withoutAttrs = trimmed.replace(/\[[^\]]*\]/gu, '');
    const compoundParts = withoutAttrs.split(/[\s>+~]+/u).filter(Boolean);
    const subject = compoundParts.at(-1) || '';
    if (tagPattern.test(subject)) {
      return true;
    }
  }
  return false;
}

function isModelPillSetAttributeReceiver(expr, sourceFile) {
  const unwrapped = unwrapExpr(expr);
  if (!unwrapped) return false;
  const callNode = ts.isElementAccessExpression(unwrapped)
    ? unwrapExpr(unwrapped.expression)
    : unwrapped;
  if (callNode && ts.isCallExpression(callNode) && callNode.arguments.length >= 1) {
    const firstArg = stringLiteralText(callNode.arguments[0]);
    if (firstArg !== null) {
      return selectorTargetsElement(firstArg, /(?:^|\|)nimi-model-pill(?:$|[.#:\[])/iu);
    }
  }
  const text = unwrapped.getText(sourceFile);
  return /nimi-model-pill(?![\s>+~-])/iu.test(text);
}

function scanPillTags(text) {
  const clean = text.replace(/<!--[\s\S]*?-->/gu, '');
  const tags = [];
  const openPattern = /<nimi-(model|status)-pill(?=[\s/>])/giu;
  let match;
  while ((match = openPattern.exec(clean)) !== null) {
    let i = match.index + match[0].length;
    let quote = null;
    let closed = false;
    while (i < clean.length) {
      const ch = clean[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '<') {
        break;
      } else if (ch === '>') {
        closed = true;
        break;
      }
      i += 1;
    }
    if (!closed) continue;
    const rawInside = clean.slice(match.index + match[0].length, i);
    const selfClosing = /\/\s*$/u.test(rawInside);
    const attrsText = rawInside.replace(/\/\s*$/u, '');
    tags.push({ kind: match[1].toLowerCase(), attrsText, selfClosing });
    openPattern.lastIndex = i + 1;
  }
  return { clean, tags };
}

function parseHtmlTagAttributes(attrsText) {
  const attrs = [];
  let i = 0;
  const len = attrsText.length;
  while (i < len) {
    while (i < len && /\s/u.test(attrsText[i])) i += 1;
    if (i >= len) break;
    if (attrsText[i] === '$' && attrsText[i + 1] === '{') {
      const closeBrace = attrsText.indexOf('}', i + 2);
      if (closeBrace === -1) return null;
      attrs.push({ name: '${expr}', value: '', dynamic: true });
      i = closeBrace + 1;
      continue;
    }
    const nameStart = i;
    while (i < len && !/[\s=/>"'`]/u.test(attrsText[i])) i += 1;
    if (i === nameStart) return null;
    const name = attrsText.slice(nameStart, i);
    if (!/^[:@#]?[A-Za-z_][A-Za-z0-9_.:-]*$/u.test(name)) return null;
    while (i < len && /\s/u.test(attrsText[i])) i += 1;
    let value = null;
    if (i < len && attrsText[i] === '=') {
      i += 1;
      while (i < len && /\s/u.test(attrsText[i])) i += 1;
      if (i < len && (attrsText[i] === '"' || attrsText[i] === "'")) {
        const q = attrsText[i++];
        const valStart = i;
        while (i < len && attrsText[i] !== q) i += 1;
        if (i >= len) return null;
        value = attrsText.slice(valStart, i);
        i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s"'=<>`]/u.test(attrsText[i])) i += 1;
        value = attrsText.slice(valStart, i);
      }
    }
    attrs.push({ name, value, dynamic: false });
  }
  return attrs;
}

function inspectHtmlFragmentPills(relativePath, text, { errors, referencedSlotIds, fromStringLiteral = false }) {
  if (!/<nimi-(?:model|status)-pill/iu.test(text)) return;
  const { clean, tags } = scanPillTags(text);
  const hasModelClose = /<\/nimi-model-pill\s*>/iu.test(clean);
  const hasStatusClose = /<\/nimi-status-pill\s*>/iu.test(clean);
  for (const tag of tags) {
    if (tag.kind === 'status') {
      // An isolated mention in prose is not a rendered tag.
      if (!fromStringLiteral || hasStatusClose || (/>\s*$/u.test(clean) && (tag.selfClosing || /^\s*</u.test(clean)))) {
        errors.push(retiredStatusPillError(relativePath));
      }
      continue;
    }
    const attrs = parseHtmlTagAttributes(tag.attrsText);
    if (attrs === null) continue;
    if (fromStringLiteral && attrs.length === 0 && !tag.selfClosing && !hasModelClose) continue;
    const hasForbiddenSlotAttr = attrs.some((attr) => !attr.dynamic && attr.name.toLowerCase() === 'slot' && attr.value !== null);
    if (hasForbiddenSlotAttr) {
      errors.push(`${relativePath}: <nimi-model-pill slot=...> is forbidden; use <nimi-model-pill slot-id="...">`);
      continue;
    }
    const slotIdAttr = attrs.find(
      (attr) => !attr.dynamic && (attr.name.toLowerCase() === 'slot-id' || attr.name.toLowerCase() === ':slot-id' || attr.name.toLowerCase() === 'v-bind:slot-id') && attr.value !== null,
    );
    if (!slotIdAttr) {
      if (attrs.some((attr) => attr.dynamic)) continue;
      errors.push(`${relativePath}: <nimi-model-pill> requires a slot-id attribute matching a declared ai_slots entry`);
      continue;
    }
    const rawValue = slotIdAttr.value.trim();
    const isDynamicVueExpr = slotIdAttr.name.startsWith(':') || slotIdAttr.name.toLowerCase() === 'v-bind:slot-id' || rawValue.includes('${');
    if (isDynamicVueExpr) continue;
    if (!rawValue) {
      errors.push(`${relativePath}: <nimi-model-pill slot-id=""> must reference a non-empty declared ai_slots slot_id`);
    } else {
      referencedSlotIds.push({ file: relativePath, slotId: rawValue, kind: 'pill' });
    }
  }
}

function inspectSurfaceToneConsistency(relativePath, text, surfaceTone, warnings) {
  const ext = path.extname(relativePath).toLowerCase();
  if (!STYLE_EXTENSIONS.has(ext)) return;
  if (surfaceTone === 'dark') {
    const forcedLightColorScheme = /color-scheme\s*:\s*light\s*(?:;|!important|\})/iu.test(text);
    const forcedLightDataTheme = /<(?:html|body)\b[^>]*\bdata-theme\s*=\s*["']light["']/iu.test(text);
    const forcedLightShellAttr = /<nimi-shell\b[^>]*\bsurface-tone\s*=\s*["']light["']/iu.test(text);
    const forcedLightBodyBg = /(?:^|[\s,}])(?:html|body|:root)\s*\{[^}]*background(?:-color)?\s*:\s*(?:#fff(?:fff)?\b|white\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))/iu.test(text);
    if (forcedLightColorScheme || forcedLightDataTheme || forcedLightShellAttr || forcedLightBodyBg) {
      warnings.push({
        code: 'surface_tone_mismatch',
        file: relativePath,
        message: `${relativePath}: nimi.app.yaml declares surface_tone: dark, but source forces light color-scheme/background`,
      });
    }
  } else if (surfaceTone === 'light') {
    const forcedDarkColorScheme = /color-scheme\s*:\s*dark\s*(?:;|!important|\})/iu.test(text);
    const forcedDarkDataTheme = /<(?:html|body)\b[^>]*\bdata-theme\s*=\s*["']dark["']/iu.test(text);
    const forcedDarkShellAttr = /<nimi-shell\b[^>]*\bsurface-tone\s*=\s*["']dark["']/iu.test(text);
    if (forcedDarkColorScheme || forcedDarkDataTheme || forcedDarkShellAttr) {
      warnings.push({
        code: 'surface_tone_mismatch',
        file: relativePath,
        message: `${relativePath}: nimi.app.yaml declares surface_tone: light, but source forces dark color-scheme/theme`,
      });
    }
  }
}

export function runAppAstChecks(targetDir, manifest, { plannedSources, inspectText } = {}) {
  const errors = [];
  const warnings = [];
  const carriers = Array.isArray(manifest?.carriers) ? manifest.carriers : ['managed-web'];
  const aiSlots = Array.isArray(manifest?.ai_slots) ? manifest.ai_slots : [];
  const surfaceTone = manifest?.surface_tone ?? 'auto';

  // Re-validate remote_access.routes allowlist safety if present
  if (manifest?.remote_access !== undefined) {
    try {
      validateRemoteAccess(manifest.remote_access, manifest.app_access || []);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const { astFiles, textFiles } = collectProjectFiles(targetDir, plannedSources, Boolean(inspectText));
  const files = [...astFiles].sort((a, b) => a.localeCompare(b));
  const referencedSlotIds = [];
  const webConfigs = new Map();
  const localSpecifiersByFile = new Map();
  const runtimeImportFiles = new Set();

  for (const relativePath of new Set([...files, ...textFiles])) {
    const text = plannedSources?.has(relativePath)
      ? Buffer.from(plannedSources.get(relativePath)).toString('utf8')
      : readFileSync(path.join(targetDir, relativePath), 'utf8');
    const { blocks, markup } = splitAppSource(text, relativePath);
    const isViteConfig = /^vite(?:-nimi-web|\.web)?\.config\./u.test(relativePath);
    const scripts = blocks.map(({ code, kind }) => ts.createSourceFile(relativePath, code, ts.ScriptTarget.Latest, isViteConfig, kind));
    if (textFiles.has(relativePath)) {
      inspectText({ relativePath, text, scripts, markup, inspectScript: astFiles.has(relativePath), textFiles });
    }
    if (!astFiles.has(relativePath)) continue;
    if (isViteConfig && scripts.length) webConfigs.set(relativePath, scripts[0]);

    if (/\bnimi-ui-module--lab\b/u.test(text)) {
      errors.push(`${relativePath}: retired Lab CSS scope "nimi-ui-module--lab" is forbidden`);
    }

    const localSpecifiers = [];
    const ext = path.extname(relativePath).toLowerCase();
    if (ext === '.html' || ext === '.htm') {
      for (const m of text.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/giu)) {
        if (m[1]) localSpecifiers.push(m[1]);
      }
    }

    inspectScriptAst(relativePath, scripts, {
      carriers,
      errors,
      referencedSlotIds,
      runtimeImportFiles,
      localSpecifiers,
    });
    if (localSpecifiers.length > 0) {
      localSpecifiersByFile.set(relativePath, localSpecifiers);
    }
    if (markup) inspectHtmlFragmentPills(relativePath, markup, { errors, referencedSlotIds });
    inspectSurfaceToneConsistency(relativePath, text, surfaceTone, warnings);
  }

  const isHybridNative = carriers.includes('native') && (carriers.includes('web') || carriers.includes('managed-web'));
  if (isHybridNative && runtimeImportFiles.size > 0) {
    const { webSeeds, reachable } = computeHybridWebReachable(files, webConfigs, localSpecifiersByFile);
    for (const relativePath of [...runtimeImportFiles].sort((a, b) => a.localeCompare(b))) {
      if (isWebOnlyPath(relativePath) || isMobileOnlyPath(relativePath)) {
        errors.push(
          `${relativePath}: importing @nimiplatform/app-shell/runtime is forbidden in web/mobile files of hybrid native+web apps (use @nimiplatform/app-shell for web or @nimiplatform/app-shell/mobile for mobile)`,
        );
      } else if (reachable.has(relativePath)) {
        errors.push(
          `${relativePath}: importing @nimiplatform/app-shell/runtime is reachable from Web entry (${reachable.get(relativePath)}); keep @nimiplatform/app-shell/runtime out of Web-reachable modules`,
        );
      } else if (webSeeds.size === 0 && !isExplicitDesktopOnlyPath(relativePath)) {
        errors.push(
          `${relativePath}: importing @nimiplatform/app-shell/runtime is forbidden in shared files of hybrid native+web apps without a separate Web entry (keep @nimiplatform/app-shell/runtime in desktop-only files such as src/main.desktop.ts or desktop/electron directories)`,
        );
      }
    }
  }

  if (carriers.includes('web') || carriers.includes('managed-web')) {
    scanDistWebRuntimeLeaks(targetDir, manifest, plannedSources, errors);
  }

  const declaredSlotIds = new Set(aiSlots.map((slot) => slot.slot_id));

  for (const ref of referencedSlotIds) {
    if (!declaredSlotIds.has(ref.slotId)) {
      errors.push(
        `${ref.file}: ${ref.kind === 'center' ? 'openCenter' : '<nimi-model-pill>'} references undeclared ai_slots entry "${ref.slotId}"`,
      );
    }
  }

  return Object.freeze({
    ok: errors.length === 0,
    errors: Object.freeze(errors),
    warnings: Object.freeze(warnings),
    checkedFiles: files.length,
    checkedTextFiles: textFiles.size,
  });
}

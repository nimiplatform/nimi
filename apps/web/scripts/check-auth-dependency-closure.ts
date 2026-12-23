import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const AUTH_ENTRIES = [
  'web-account-page',
  'account-management-page',
  'account-recovery-page',
  'provider-link-callback-page',
] as const;
const RUNTIME_SOURCE = /\/sdks\/typescript\/(?:dist\/)?(?:runtime\/|core-generated\/runtime[^/]*|core\/app\/|core\/ai(?:\/|-runner\/))/u;
// These transport-free projections are used by the static App previews. Their
// directory names do not turn JSON formatting, labels or message shapes into
// Runtime execution. Any newly imported Runtime dependency is still traversed.
const SHARED_PROJECTION_SUFFIXES = [
  '/core/ai/config-profile.js',
  '/runtime/chatgpt-plan.js',
  '/runtime/runtime-agent-message-action.js',
  '/runtime/wire-types/ai-scenario-enums.js',
  '/runtime/wire-types/identity-app-enums.js',
  '/runtime/wire-types/reason-code-enums.js',
];
const RUNTIME_MARKERS = ['RuntimeAiService', 'RuntimeAgentService', 'RuntimeAppService', 'RuntimeLocalService'];

export function localJavaScriptImports(source: string, includeDynamic: boolean): string[] {
  const imports = new Set<string>();
  const ast = ts.createSourceFile('chunk.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const add = (value: ts.Node | undefined) => {
    if (value && ts.isStringLiteralLike(value) && /^\.\.?\//u.test(value.text)) imports.add(value.text);
  };
  for (const statement of ast.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) add(statement.moduleSpecifier);
  }
  if (includeDynamic) {
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0]);
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return [...imports];
}

type SourceMap = { sources: string[] };
type Chunk = { code: string; sources: string[] };
export type ClosureMeasurement = {
  files: string[];
  bytes: number;
  runtimeSources: string[];
  runtimeMarkers: string[];
  realmSources: string[];
};
export type AuthDependencyReport = {
  initial: ClosureMeasurement;
  routes: Array<{ entry: string; static: ClosureMeasurement; withAuthDynamicImports: ClosureMeasurement }>;
};

export async function inspectAuthDependencyClosure(
  dist: string,
  options: { sourcemapsDir?: string } = {},
): Promise<AuthDependencyReport> {
  const root = path.resolve(dist);
  const defaultSiblingAccount = path.join(path.dirname(root), 'dist-account');
  const fallbackMapRoot = options.sourcemapsDir
    ? path.resolve(options.sourcemapsDir)
    : root !== defaultSiblingAccount && existsSync(defaultSiblingAccount)
      ? defaultSiblingAccount
      : null;
  const chunks = new Map<string, Chunk>();
  const load = async (file: string): Promise<Chunk> => {
    const cached = chunks.get(file);
    if (cached) return cached;
    const rawBytes = await readFile(file);
    const code = rawBytes.toString('utf8');
    let sources: string[] = [];
    try {
      sources = (JSON.parse(await readFile(`${file}.map`, 'utf8')) as SourceMap).sources;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (fallbackMapRoot) {
        const rel = path.relative(root, file);
        const fallbackJs = path.join(fallbackMapRoot, rel);
        const fallbackMap = `${fallbackJs}.map`;
        if (existsSync(fallbackJs) && existsSync(fallbackMap)) {
          const fallbackBytes = await readFile(fallbackJs);
          assert.ok(rawBytes.equals(fallbackBytes), `Deployed chunk drifted from sourcemapped build: ${rel}`);
          sources = (JSON.parse(await readFile(fallbackMap, 'utf8')) as SourceMap).sources;
        }
      }
    }
    const chunk = { code, sources: sources.map(source => source.replaceAll('\\', '/')) };
    chunks.set(file, chunk);
    return chunk;
  };
  const closure = async (entry: string, includeDynamic: boolean): Promise<Set<string>> => {
    const files = new Set<string>();
    const visit = async (file: string): Promise<void> => {
      const relative = path.relative(root, file);
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), `Chunk escapes build: ${file}`);
      if (files.has(file)) return;
      files.add(file);
      const chunk = await load(file);
      for (const imported of localJavaScriptImports(chunk.code, includeDynamic)) {
        await visit(path.resolve(path.dirname(file), imported));
      }
    };
    await visit(entry);
    return files;
  };
  const measure = async (files: Set<string>): Promise<ClosureMeasurement> => {
    let bytes = 0;
    const runtimeSources = new Set<string>();
    const runtimeMarkers = new Set<string>();
    const realmSources = new Set<string>();
    for (const file of files) {
      const chunk = await load(file);
      bytes += Buffer.byteLength(chunk.code);
      for (const source of chunk.sources) {
        if (RUNTIME_SOURCE.test(source)
          && !source.includes('/runtime-protobuf/google/protobuf/')
          && !SHARED_PROJECTION_SUFFIXES.some(suffix => source.endsWith(suffix))) runtimeSources.add(source);
        if (/\/sdks\/typescript\/(?:dist\/)?realm\//u.test(source)) realmSources.add(source);
      }
      for (const marker of RUNTIME_MARKERS) if (chunk.code.includes(marker)) runtimeMarkers.add(marker);
    }
    return {
      files: [...files].map(file => path.relative(root, file).replaceAll('\\', '/')).sort(), bytes,
      runtimeSources: [...runtimeSources].sort(), runtimeMarkers: [...runtimeMarkers].sort(), realmSources: [...realmSources].sort(),
    };
  };

  const entryHtmlName = existsSync(path.join(root, 'account.html')) && !existsSync(path.join(root, 'home.html'))
    ? 'account.html'
    : 'index.html';
  const html = await readFile(path.join(root, entryHtmlName), 'utf8');
  const script = /<script\b[^>]*type="module"[^>]*src="([^"]+\.js)"/u.exec(html)?.[1];
  assert.ok(script, `Production ${entryHtmlName} has no module entry`);
  const scriptRelative = script.replace(/^\//u, '');
  const initial = await closure(path.resolve(root, scriptRelative), false);
  const assets = path.join(root, path.posix.dirname(scriptRelative));
  const files = await readdir(assets);
  const routes: AuthDependencyReport['routes'] = [];
  for (const entry of AUTH_ENTRIES) {
    const candidates = files.filter(file => file.startsWith(`${entry}-`) && file.endsWith('.js'));
    assert.equal(candidates.length, 1, `Expected one production ${entry} entry`);
    const file = path.join(assets, candidates[0]!);
    const map = await load(file);
    assert.ok(map.sources.some(source => source.endsWith(`/auth/${entry}.tsx`)), `Missing ${entry} source map`);
    const direct = await closure(file, false);
    const interactive = await closure(file, true);
    routes.push({
      entry,
      static: await measure(new Set([...initial, ...direct])),
      // Follow dynamic imports in the Auth branch, not unrelated lazy routes
      // reachable from the shared HTML router. This includes its visual loader.
      withAuthDynamicImports: await measure(new Set([...initial, ...interactive])),
    });
  }
  return { initial: await measure(initial), routes };
}

export function assertAuthDependencyClosure(report: AuthDependencyReport): void {
  for (const route of report.routes) {
    for (const measurement of [route.static, route.withAuthDynamicImports]) {
      // The authenticated account center now contains the explicit, lazy remote
      // manager. Its initial account/auth path remains Realm-only. Login,
      // recovery and provider handoffs remain Realm-only even after lazy loads.
      if (route.entry !== 'account-management-page' || measurement === route.static) {
        assert.deepEqual(measurement.runtimeSources, [], `${route.entry} retains Runtime/App/AI modules`);
        assert.deepEqual(measurement.runtimeMarkers, [], `${route.entry} retains Runtime service code`);
      }
      for (const module of ['index', 'fetch-transport']) {
        assert.ok(measurement.realmSources.some(source => source.endsWith(`/realm/${module}.js`)), `${route.entry} lost Realm ${module}`);
      }
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let reportOnly = false;
  let distDir = fileURLToPath(new URL('../dist-account', import.meta.url));
  let sourcemapsDir: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--report-only') reportOnly = true;
    else if (args[i] === '--dist' && args[i + 1]) {
      distDir = path.resolve(args[i + 1]!);
      i += 1;
    } else if (args[i] === '--sourcemaps-dir' && args[i + 1]) {
      sourcemapsDir = path.resolve(args[i + 1]!);
      i += 1;
    } else {
      throw new Error('Usage: check-auth-dependency-closure.ts [--report-only] [--dist <dir>] [--sourcemaps-dir <dir>]');
    }
  }
  const report = await inspectAuthDependencyClosure(distDir, { sourcemapsDir });
  const summarize = (value: ClosureMeasurement) => ({
    files: value.files.length, bytes: value.bytes, runtimeSourceCount: value.runtimeSources.length,
    runtimeMarkers: value.runtimeMarkers, realmSources: value.realmSources,
  });
  console.log(JSON.stringify({
    initial: summarize(report.initial),
    routes: report.routes.map(route => ({
      entry: route.entry, static: summarize(route.static),
      withAuthDynamicImports: summarize(route.withAuthDynamicImports),
    })),
  }, null, 2));
  if (!reportOnly) assertAuthDependencyClosure(report);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch(error => { console.error(error); process.exitCode = 1; });
}

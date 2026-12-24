import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { digest, write, run, load, git } from './handoff-docs.mjs';
import { pathToFileURL } from 'node:url';

export function inventory(work, inputs, home) {
  if (!inputs || !home.complete) return { status: 'PENDING', installers: [] };
  // Run the existing writer with its relative destination in a disposable tree.
  const root = path.join(work, 'probe');
  const script = 'apps/web/scripts/refresh-published-installers.mjs';
  for (const file of [
    script,
    'config/product-update-contract.mjs',
    'config/product-update-policy.mjs',
    'config/windows-product-identity.mjs',
    'scripts/lib/product-update-manifest.mjs',
  ]) {
    write(root, file, fs.readFileSync(file));
  }
  fs.symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'dir');
  const tar = '/opt/homebrew/opt/libarchive/bin/bsdtar';
  run(root, process.execPath, script, path.resolve(inputs), '7z', fs.existsSync(tar) ? tar : 'tar');
  const installers = load(path.join(root, 'config/published-installers.json'));
  const selected = home.feeds.filter((f) => f.channel === home.policyChannel);
  assert.equal(installers.length, selected.length);
  for (const { target, release } of selected) {
    const a = installers.find((row) => row.target === target);
    assert(a && a.sha256 === release.asset.sha256 && a.url === release.asset.url && a.version === release.version);
  }
  return { status: 'VERIFIED', installers };
}

export async function collectWorkspaceDeveloperContracts(stage) {
  const skillRoot = 'app-tools/skills/nimi-app-lifecycle/';
  const skillFiles = [];
  for (const file of fs.readdirSync(skillRoot, { recursive: true }).filter((f) => f.endsWith('.md')).sort()) {
    const bytes = fs.readFileSync(path.join(skillRoot, file));
    const relative = file.replaceAll('\\', '/');
    write(stage, `developer/skills/nimi-app-lifecycle/${relative}`, bytes);
    skillFiles.push([relative, digest(bytes)]);
  }
  const appToolsPkg = load('app-tools/package.json');
  const schema = await import(pathToFileURL(path.resolve('app-tools/lib/app-manifest-v2.mjs')).href);
  const manifestContract = {
    source: `app-tools@${appToolsPkg.version}/lib/app-manifest-v2.mjs`,
    scaffoldVersions: appToolsPkg.nimiScaffoldVersions || null,
    ...Object.fromEntries(
      Object.entries(schema).filter(([k]) =>
        /^(?:SUPPORTED_|MANIFEST_SCHEMA|CURRENT_APP_TARGETS|APP_AUTHOR_DECLARATION_FIELDS|DEFAULT_BUILD_OUTPUT_DIR)/u.test(k),
      ),
    ),
    slotId: schema.SLOT_ID_PATTERN.source,
  };
  write(stage, 'developer/manifest-v2.json', manifestContract);
  return { skillFiles: skillFiles.length, skillDigest: digest(JSON.stringify(skillFiles)), appToolsWorkspaceVersion: appToolsPkg.version };
}

function selected(dir, names) {
  return Object.fromEntries(
    names.map((key) => [key, load(path.join(dir, 'node_modules/@nimiplatform', key, 'package.json')).version]),
  );
}

const files = [
  '.gitignore',
  'index.html',
  'nimi.app.yaml',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'LICENSE',
  'NIMI_APP.md',
  'src/main.ts',
];

export async function starter(work, stage, versions) {
  const id = 'hello-nimi';
  const args = [
    'dlx',
    '--package=@nimiplatform/app-tools@' + versions['app-tools'],
    'nimi-app',
    'create',
    '--dir',
    id,
    '--carrier',
    'managed-web,web',
    '--app-id',
    'org.example.hello',
    '--version',
    '0.1.0',
    '--title',
    'Hello Nimi',
    '--package-name',
    id,
    '--author',
    'Example',
    '--json',
  ];
  run(work, 'pnpm', ...args);
  const dir = path.join(work, id);
  const name = 'developer/hello-nimi/';
  for (const file of files) write(stage, name + file, fs.readFileSync(path.join(dir, file)));
  run(dir, 'pnpm', 'install', '--ignore-scripts');
  write(stage, name + 'pnpm-lock.yaml', fs.readFileSync(path.join(dir, 'pnpm-lock.yaml')));
  const commands = ['init', 'sync', 'check', 'test', 'build'];
  const verify = (folder) => {
    for (const cmd of commands) run(folder, 'pnpm', 'exec', 'nimi-app', cmd);
    assert(fs.statSync(path.join(folder, 'dist/renderer/index.html')).size > 0);
    return selected(folder, ['sdk', 'app-shell', 'app-tools', 'nimi-coding']);
  };
  const baseline = verify(dir);
  assert.equal(baseline['app-tools'], versions['app-tools']);
  const block = fs
    .readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
    .match(/<!-- nimi-app:managed:start -->[\s\S]*?<!-- nimi-app:managed:end -->/u);
  assert(block);
  write(stage, 'developer/managed-block.md', block[0] + '\n');
  const tools = path.join(dir, 'node_modules/@nimiplatform/app-tools');
  const skill = 'skills/nimi-app-lifecycle/';
  const guidance = (root) => fs.readdirSync(path.join(root, skill), { recursive: true }).filter((f) => f.endsWith('.md')).sort();
  const published = guidance(tools);
  const exported = path.join(stage, 'developer');
  assert.deepEqual(published, guidance(exported), 'Review packaged vs workspace lifecycle file list');
  const drift = published.filter((file) =>
    !fs.readFileSync(path.join(tools, skill, file)).equals(fs.readFileSync(path.join(exported, skill, file))),
  );
  assert(!drift.length, `Review packaged vs workspace guidance (app-tools@${baseline['app-tools']}): ${drift.join(', ')}`);
  const schema = await import(pathToFileURL(path.join(tools, 'lib/app-manifest-v2.mjs')).href);
  write(stage, 'developer/manifest-v2.json', {
    source: '@nimiplatform/app-tools@' + baseline['app-tools'] + '/lib/app-manifest-v2.mjs',
    ...Object.fromEntries(
      Object.entries(schema).filter(([k]) =>
        /^(?:SUPPORTED_|MANIFEST_SCHEMA|CURRENT_APP_TARGETS|APP_AUTHOR_DECLARATION_FIELDS|DEFAULT_BUILD_OUTPUT_DIR)/u.test(k),
      ),
    ),
    slotId: schema.SLOT_ID_PATTERN.source,
  });
  const other = path.join(work, 'explicit');
  for (const file of files) write(other, file, fs.readFileSync(path.join(stage, name, file)));
  const deps = ['@nimiplatform/app-shell@' + versions['app-shell'], '@nimiplatform/sdk@' + versions.sdk];
  run(other, 'pnpm', 'add', '--ignore-scripts', '--save-exact', ...deps);
  const explicit = verify(other);
  assert.equal(explicit['app-shell'], versions['app-shell']);
  assert.equal(explicit.sdk, versions.sdk);
  write(stage, 'developer/explicit/package.json', fs.readFileSync(path.join(other, 'package.json')));
  write(stage, 'developer/explicit/pnpm-lock.yaml', fs.readFileSync(path.join(other, 'pnpm-lock.yaml')));
  return { command: ['pnpm', ...args], commands, baseline, explicit, tested: 'desktop-universal', journey: 'NOT-VERIFIED' };
}

export function knownProjects(products) {
  // Compare identities, not repository URLs (several Apps share this repository).
  const listed = new Set(products.map(({ detail }) => detail.app_id));
  const files = git('ls-files', '--', ':(glob)apps/*/nimi.app.yaml', ':(glob)examples/apps/*/nimi.app.yaml');
  return files.split('\n').filter(Boolean).map((file) => {
    const { app_id: id, locales } = parse(fs.readFileSync(file, 'utf8'));
    const copy = locales.zh || locales.en;
    assert(id && copy?.display_name && copy.summary, `Missing App identity or description in ${file}`);
    return {
      id,
      name: copy.display_name,
      url: path.posix.dirname(file) + '/',
      description: copy.summary,
      readmeRoles: [], // Keep the v2 shape without inferring roles from a README table.
      directoryMatch: listed.has(id) ? id : null,
    };
  });
}

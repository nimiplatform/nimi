import { copyFileSync, existsSync, mkdirSync, renameSync, realpathSync, readFileSync, unlinkSync } from 'node:fs';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const crateRoot = path.resolve(scriptDir, '..');
const workspaceRoot = path.resolve(crateRoot, '../../..');

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('darwin-arm64 protected-local package must be built natively on Apple Silicon');
}

const { values } = parseArgs({ options: {
  'source-local-development': { type: 'boolean' },
  'layout-only': { type: 'boolean' },
  'output-dir': { type: 'string' },
} });
const sourceLocalDevelopment = values['source-local-development'];
const layoutOnly = values['layout-only'];
if ([sourceLocalDevelopment, layoutOnly].filter(Boolean).length > 1) {
  throw new Error('source-local-development and layout-only builds are mutually exclusive');
}

const exactTeamId = (value) => /^[A-Z0-9]{10}$/.test(value);
if (!layoutOnly && !sourceLocalDevelopment) {
  const teamId = String(process.env.NIMI_MACOS_TEAM_ID || '').trim();
  if (!exactTeamId(teamId)) {
    throw new Error('production macOS build requires exact NIMI_MACOS_TEAM_ID');
  }
}

const cargoArguments = ['build', '--locked', '--release', '--manifest-path', path.join(crateRoot, 'Cargo.toml')];
if (sourceLocalDevelopment) cargoArguments.push('--features', 'macos-source-local-development');
const deploymentTarget = String(process.env.MACOSX_DEPLOYMENT_TARGET || '').trim() || '26.0';
const cargoEnvironment = {
  ...process.env,
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? '1',
  MACOSX_DEPLOYMENT_TARGET: deploymentTarget,
};
if (layoutOnly || sourceLocalDevelopment) {
  delete cargoEnvironment.NIMI_MACOS_TEAM_ID;
}
if (sourceLocalDevelopment) {
  const requireDesktop = createRequire(path.join(workspaceRoot, 'apps/desktop/package.json'));
  cargoEnvironment.NIMI_SUPERVISOR_SOURCE_HOME = realpathSync(requireDesktop('electron'));
}
const supervisorArgs = [...cargoArguments, '--bin', 'nimi-app-supervisor', '--target-dir', path.join(crateRoot, 'target')];
supervisorArgs[supervisorArgs.indexOf('--manifest-path') + 1] = path.resolve(crateRoot, '../protected-local/Cargo.toml');
const supervisor = spawnSync('cargo', supervisorArgs, { cwd: workspaceRoot, env: cargoEnvironment, stdio: 'inherit' });
if (supervisor.status !== 0) throw new Error('macOS App Supervisor build failed');
const cargo = spawnSync('cargo', cargoArguments, {
  cwd: workspaceRoot,
  env: cargoEnvironment,
  stdio: 'inherit',
});
if (cargo.status !== 0) {
  throw new Error(`protected-local macOS native build failed with status ${cargo.status ?? 'unknown'}`);
}

const source = path.join(crateRoot, 'target', 'release', 'libnimi_shell_protected_local_node.dylib');
const template = path.join(crateRoot, 'npm', 'darwin-arm64');
const output = values['output-dir'] ?? template;
const target = path.join(output, 'nimi_shell_protected_local.node');
if (!existsSync(source)) throw new Error(`native Node-API output is missing: ${source}`);
if (output !== template) {
  mkdirSync(output);
  for (const name of ['package.json', 'index.cjs', 'LICENSE', 'README.md']) {
    copyFileSync(path.join(template, name), path.join(output, name));
  }
}
const prepared = target + '.' + process.pid;
copyFileSync(source, prepared);
const installName = spawnSync('/usr/bin/install_name_tool', [
  '-id', '@rpath/nimi_shell_protected_local.node', prepared,
], { cwd: workspaceRoot, encoding: 'utf8' });
if (installName.status !== 0) {
  unlinkSync(prepared);
  throw new Error(`normalizing macOS native module install name failed: ${installName.stderr.trim()}`);
}
if (existsSync(target) && readFileSync(target).equals(readFileSync(prepared))) unlinkSync(prepared);
else renameSync(prepared, target);
const profile = sourceLocalDevelopment ? 'source-local-development' : layoutOnly ? 'layout-only' : 'production';
console.log(`[protected-local] wrote ${path.relative(workspaceRoot, target)} (${profile})`);

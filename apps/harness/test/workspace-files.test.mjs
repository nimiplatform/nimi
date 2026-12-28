import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, mkdir, realpath, rename, writeFile, truncate, symlink, rm } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { copyMaterial, isInsideWorkspace, listWorkspace, previewWorkspaceFile, resultReference, validateWorkspaceDir } from '../dist-electron/workspace-files.js';
import { isControlPlanePath, resolveSafeWorkspacePath } from '../dist-electron/security-policy.js';

test('workspace roots are local project folders, including ordinary projects inside a home directory', async t => {
  for (const raw of ['relative', '//server/share', '\\\\server\\share', '\\\\?\\C:\\project', '\\\\.\\C:\\project',
    'file:///tmp', join(tmpdir(), 'new:stream'), join(tmpdir(), 'name.'), join(tmpdir(), 'bad\u202ename')]) {
    await assert.rejects(validateWorkspaceDir(raw), error => !error.syscall);
  }
  const dataRoots = process.platform === 'win32' ? [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.ProgramData]
    : process.platform === 'darwin' ? [join(homedir(), 'Library')] : [];
  for (const dir of [homedir(), parse(tmpdir()).root, ...dataRoots.filter(Boolean)]) {
    await assert.rejects(validateWorkspaceDir(dir), /home folder|system directory/);
  }
  const temp = await mkdtemp(join(tmpdir(), 'harness-root-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const project = join(temp, 'Scripts', 'reader');
  await mkdir(project, { recursive: true });
  assert.equal(await validateWorkspaceDir(project), await realpath(project));
  assert.equal(isControlPlanePath(join(project, 'notes.txt'), project), false);
  assert.equal(isControlPlanePath(join(project, 'scripts', 'notes.txt'), project), true);
  for (const control of ['.GiT', '.GitHub', '.husky', '.VSCode']) {
    const folder = join(temp, control);
    for (const selected of [folder, join(folder, 'project')]) {
      assert.equal(isControlPlanePath('notes.txt', selected), true);
      assert.equal(isControlPlanePath(join(selected, 'notes.txt'), selected), true);
    }
  }
  await assert.rejects(validateWorkspaceDir(temp, [project]), /internal data/);
  await assert.rejects(validateWorkspaceDir(project, [temp]), /internal data/);
  for (const protectedDir of ['.SSH', '.aws', '.gnupg', '.kube']) {
    const descendant = join(temp, protectedDir, 'reader');
    await mkdir(descendant, { recursive: true });
    await assert.rejects(validateWorkspaceDir(descendant), /protected credential/);
  }
});

test('macOS rejects an unverifiable root spelling without breaking approval classification', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'harness-spelling-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const parent = await realpath(temp);
  const missing = join(parent, 'Gone');
  const variant = join(parent, 'gone');
  t.mock.property(process, 'platform', 'darwin');
  assert.throws(() => resolveSafeWorkspacePath(missing, variant), /Cannot verify/);
  assert.equal(isControlPlanePath(variant, missing), true);
});

test('macOS rejects a mounted volume root but accepts projects immediately inside it', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'harness-volume-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const parent = await realpath(temp);
  const volume = join(parent, 'WorkSSD');
  const project = join(volume, 'reader');
  await mkdir(project, { recursive: true });
  // Simulate only the device boundary. Path resolution and directory reads use the real tree.
  t.mock.property(process, 'platform', 'darwin');
  const stat = fs.stat;
  const stub = t.mock.method(fs, 'stat', async path => {
    const info = await stat(path);
    if (path === parent) info.dev += 1;
    return info;
  });
  syncBuiltinESMExports();
  t.after(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  await assert.rejects(validateWorkspaceDir(volume), /drive root/);
  assert.equal(await validateWorkspaceDir(project), project);
});

test('containment walks existing entries without following links and respects the selected volume', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-link-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, 'Selected');
  await mkdir(project);
  const root = await realpath(project);
  const variant = join(dir, 'selected');
  const same = await realpath(variant).then(actual => actual === root, () => false);
  const candidate = join(variant, 'new', 'readme.txt');
  assert.equal(await isInsideWorkspace(root, candidate), same);
  if (same) assert.equal(resolveSafeWorkspacePath(root, candidate).relativePosix, 'new/readme.txt');
  else assert.throws(() => resolveSafeWorkspacePath(root, candidate));
  assert.equal(await isInsideWorkspace(root, 'new/readme.txt'), true);
  const linked = join(project, 'linked');
  const nested = join(project, 'notes');
  await mkdir(nested);
  await symlink(nested, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(validateWorkspaceDir(linked));
  assert.equal(await isInsideWorkspace(linked, 'new.txt'), false);
  assert.equal(await isInsideWorkspace(root, 'linked/new.txt'), false);
  await rename(nested, join(project, 'moved'));
  assert.equal(await isInsideWorkspace(root, 'linked'), false);
  assert.equal(await isInsideWorkspace(root, 'linked/new.txt'), false);
});

test('image preview returns only the selected original bytes and keeps larger files accessible in their folder', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-picture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ9kAAAAASUVORK5CYII=', 'base64');
  const item = await copyMaterial(dir, 'card.PNG', png, signal);
  const preview = await previewWorkspaceFile(dir, item.ref, signal);
  assert.equal(preview.format, 'image');
  assert.equal(preview.mimeType, 'image/png');
  assert.deepEqual(Buffer.from(preview.bytes), png);
  await truncate(join(dir, item.ref), 32 * 1024 * 1024 + 1);
  const large = await previewWorkspaceFile(dir, item.ref, signal);
  assert.equal(large.format, 'file');
  assert.match(large.message, /32 MiB/);
  assert.ok(!('bytes' in large));
});

test('paged text previews preserve UTF-8 at both boundaries and follow a shortened file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-preview-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const block = 128 * 1024;
  const content = 'a'.repeat(block - 1) + '春' + 'b'.repeat(block - 3) + '🌿' + '核签';
  const path = join(dir, 'report.md');
  await writeFile(path, content);
  const pages = await Promise.all([0, 1, 2].map(page => previewWorkspaceFile(dir, 'report.md', signal, page)));
  assert.ok(pages.every((p, i) => p.pages === 3 && p.page === i && p.format === 'text'));
  assert.equal(pages.map(p => p.content).join(''), content);
  await writeFile(path, 'a'.repeat(block - 1) + '春');
  assert.equal((await previewWorkspaceFile(dir, 'report.md', signal, 1)).content, '春');
  await writeFile(path, '# 已核签');
  const short = await previewWorkspaceFile(dir, 'report.md', signal, 2);
  assert.equal(short.page, 0);
  assert.equal(short.format, 'markdown');
  assert.equal(short.content, '# 已核签');
  await assert.rejects(previewWorkspaceFile(dir, 'report.md', signal, -1), /Invalid preview page/);
});

test('file references resolve to actual session files; separate imports never replace one another', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-material-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspace = join(dir, 'session');
  const signal = new AbortController().signal;
  const [first, second] = await Promise.all(['first', 'second'].map(body => copyMaterial(workspace, 'brief.md', Buffer.from(body), signal)));
  assert.notEqual(first.ref, second.ref);
  assert.equal((await previewWorkspaceFile(workspace, first.ref, signal)).content, 'first');
  assert.equal((await previewWorkspaceFile(workspace, second.ref, signal)).content, 'second');
  await mkdir(join(workspace, 'outputs'));
  const target = join(workspace, 'outputs', '清单.md');
  await writeFile(target, '# draft');
  assert.equal(resultReference(workspace, target), 'outputs/清单.md');
  assert.equal(resultReference(workspace, '../outside'), undefined);
  await writeFile(target, '# revised');
  assert.equal((await previewWorkspaceFile(workspace, 'outputs/清单.md', signal)).content, '# revised');
  assert.ok((await listWorkspace(workspace, 'outputs', 0, signal)).items.some(item => item.ref === 'outputs/清单.md'));
  await assert.rejects(copyMaterial(workspace, '../bad.md', Buffer.from('bad'), signal));
  await assert.rejects(previewWorkspaceFile(workspace, '../other', signal));
  if (process.platform !== 'win32') {
    await symlink(dir, join(workspace, 'shortcut'));
    await assert.rejects(listWorkspace(workspace, 'shortcut', 0, signal));
  }
});

test('Desktop renderer file projection uses the native directory and range-read contracts', { skip: !['win32', 'darwin'].includes(process.platform) }, async t => {
  const { createNimiElectronHarnessSecurityHost } = await import('@nimiplatform/kit/shell/electron/main');
  const library = process.platform === 'darwin' ? 'libnimi_shell_protected_local_node.dylib' : 'nimi_shell_protected_local_node.dll';
  const addon = { exports: {} };
  process.dlopen(addon, fileURLToPath(new URL(`../../../kit/shell/protected-local-node/target/debug/${library}`, import.meta.url)));
  const host = createNimiElectronHarnessSecurityHost({ injectedBinding: addon.exports });
  const root = await mkdtemp(join(tmpdir(), 'nimi-native-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  await writeFile(join(root, 'asset.png'), image);
  await writeFile(join(root, 'secrets.txt'), 'test fixture');
  const listing = await listWorkspace(root, '', 0, signal, host);
  assert.deepEqual(listing.items.map(item => item.ref), ['asset.png']);
  const preview = await previewWorkspaceFile(root, 'asset.png', signal, 0, host);
  assert.equal(preview.format, 'image');
  assert.deepEqual(Buffer.from(preview.bytes), image);
  // A user can save a same-size replacement between selection and preview.
  const replacingHost = {
    ...host,
    async secureReadFile(input) {
      await rename(join(root, 'asset.png'), join(root, 'previous.png'));
      await writeFile(join(root, 'asset.png'), image);
      return host.secureReadFile(input);
    },
  };
  await assert.rejects(previewWorkspaceFile(root, 'asset.png', signal, 0, replacingHost), /file changed/i);
});

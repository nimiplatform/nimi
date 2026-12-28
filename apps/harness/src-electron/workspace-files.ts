import type { NimiElectronHarnessSecurityHost } from '@nimiplatform/kit/shell/electron/main';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rmdir, stat, unlink, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isSensitivePath, resolveSafeWorkspacePath, validateRawWorkspacePathInput } from './security-policy.js';

const importLimit = 32 * 1024 * 1024;
const previewLimit = 128 * 1024;
const textExtensions = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json',
  '.md', '.markdown', '.txt', '.css', '.scss', '.html', '.xml',
  '.yaml', '.yml', '.toml', '.py', '.go', '.rs', '.java',
  '.c', '.cpp', '.h', '.sh', '.zsh', '.sql', '.csv', '.log', '.gitignore',
]);
const textBasenames = new Set(['.gitignore', '.gitattributes', 'dockerfile', 'makefile', 'license', 'readme']);
const imageTypes = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
]);

function isPreviewableText(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  if (ext && textExtensions.has(ext)) return true;
  return textBasenames.has(basename(filePath).toLowerCase());
}

function containsPath(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function isForbiddenSystemWorkspaceRoot(dir: string): boolean {
  const home = homedir();
  if (dirname(dir) === dir || relative(home, dir) === '') return true;
  if (process.platform === 'win32') {
    const { SystemRoot, ProgramFiles, ProgramData, APPDATA, LOCALAPPDATA } = process.env;
    const data = [join(home, 'AppData'), APPDATA, LOCALAPPDATA, ProgramData || 'C:\\ProgramData'];
    if (data.some(root => root && relative(root, dir) === '')) return true;
    return [SystemRoot || 'C:\\Windows', ProgramFiles || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'].some(root => containsPath(root, dir));
  }
  if (process.platform === 'darwin' && dir === join(home, 'Library')) return true;
  return ['/System', '/etc', '/private/etc', '/usr', '/bin', '/sbin', '/dev', '/proc', '/sys', '/Library']
    .some(root => containsPath(root, dir));
}

export async function validateWorkspaceDir(dir: string, forbiddenRoots: readonly string[] = []): Promise<string> {
  validateRawWorkspacePathInput(dir);
  if (!isAbsolute(dir) || dir.split(/[\\/]/).includes('..')) {
    throw new Error('Choose an absolute local directory path for the workspace.');
  }
  const selected = process.platform === 'darwin'
    ? resolve(dir).replace(/^\/(var|tmp|etc)(?=\/|$)/, '/private/$1')
    : resolve(dir);
  if (isSensitivePath(selected)) {
    throw new Error('Choose a project folder outside protected credential directories.');
  }
  const info = await lstat(selected);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Choose a real directory, not a symbolic link.');
  const real = await realpath(selected);
  if (relative(selected, real) !== '' && !(process.platform === 'darwin'
    && selected.normalize().toLowerCase() === real.normalize().toLowerCase())) {
    throw new Error('Choose the workspace directory directly, without a linked parent folder.');
  }
  // A mounted volume can have an ordinary-looking parent, even outside /Volumes.
  if (isForbiddenSystemWorkspaceRoot(real)
    || (process.platform === 'darwin' && info.dev !== (await stat(dirname(real))).dev)) {
    throw new Error('Choose a project folder instead of your home folder, a drive root or a system directory.');
  }
  for (const forbidden of forbiddenRoots) {
    const internal = await realpath(forbidden).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return resolve(forbidden);
      throw error;
    });
    if (containsPath(real, internal) || containsPath(internal, real)) {
      throw new Error('Harness internal data directory cannot be bound as a user workspace.');
    }
  }
  return real;
}

/** Walk from the root so an existing link, including a dangling link, is never treated as a new file. */
export async function isInsideWorkspace(workspace: string, targetPath: string): Promise<boolean> {
  try {
    const root = await validateWorkspaceDir(workspace);
    const { relativePosix } = resolveSafeWorkspacePath(root, targetPath);
    let probe = root;
    for (const segment of relativePosix.split('/')) {
      probe = join(probe, segment);
      const info = await lstat(probe).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!info) return true;
      if (info.isSymbolicLink()) return false;
    }
    return containsPath(root, await realpath(probe));
  } catch {
    return false;
  }
}

async function readRange(file: FileHandle, start: number, size: number, signal: AbortSignal) {
  const data = Buffer.alloc(size);
  let length = 0;
  while (length < size) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(data, length, size - length, start + length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  signal.throwIfAborted();
  return data.subarray(0, length);
}

export function sessionWorkspace(folder: string, session: string) {
  return session === 'main' ? join(folder, 'workspace') : join(folder, 'workspaces', session);
}

/** A tool's path can be opened from history only inside the session workspace. */
export function resultReference(workspace: string, path: unknown): string | undefined {
  if (typeof path !== 'string' || !path) return;
  const rel = relative(workspace, resolve(workspace, path));
  if (!rel || isAbsolute(rel) || rel.split(/[\\/]/).some(part => part === '..')) return;
  return rel.split(/[\\/]/).join('/');
}

async function resolveItem(workspace: string, ref: string) {
  if (typeof ref !== 'string' || isAbsolute(ref) || ref.includes('\\') || /[\x00-\x1f]/u.test(ref)
    || (ref !== '' && ref.split('/').some(part => !part || part === '.' || part === '..' || part.includes(':')))) {
    throw new Error('Invalid session file reference.');
  }
  if (ref !== '') {
    validateRawWorkspacePathInput(ref);
  }
  if (!(await lstat(workspace)).isDirectory()) throw new Error('Session workspace unavailable.');
  const root = await realpath(workspace);
  if (ref !== '' && isSensitivePath(ref, root)) {
    throw new Error(`Access to sensitive file "${ref}" is blocked by Harness security policy.`);
  }
  let probe = root;
  if (ref !== '') {
    for (const seg of ref.split('/')) {
      probe = join(probe, seg);
      const segInfo = await lstat(probe);
      if (segInfo.isSymbolicLink()) throw new Error('Choose a file inside this workspace.');
    }
  }
  const path = await realpath(probe);
  if (!containsPath(root, path) || (process.platform !== 'darwin' && relative(probe, path) !== '')) {
    throw new Error('Choose a file inside this workspace.');
  }
  const relPosix = relative(root, path).split(sep).join('/');
  if (relPosix && isSensitivePath(relPosix, root)) {
    throw new Error(`Access to sensitive file "${relPosix}" is blocked by Harness security policy.`);
  }
  return path;
}

export async function copyMaterial(workspace: string, name: string, bytes: Uint8Array, signal: AbortSignal, createExclusive?: (ref: string, data: Uint8Array) => Promise<void>) {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' || basename(name) !== name || /[/\\:\x00-\x1f]/u.test(name)) {
    throw new Error('Invalid attachment name.');
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > importLimit) throw new Error('Choose a file up to 32 MiB.');
  signal.throwIfAborted();
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  const root = await resolveItem(workspace, '');
  if (createExclusive) {
    const ref = 'material-' + randomUUID() + '/' + name;
    await createExclusive(ref, bytes);
    return { name, ref };
  }
  const folder = await mkdtemp(join(root, 'material-'));
  const target = join(folder, name);
  let file: FileHandle | undefined;
  try {
    file = await open(target, 'wx', 0o600);
    try { await file.writeFile(bytes, { signal }); }
    finally { await file.close(); }
    signal.throwIfAborted();
    return { name, ref: basename(folder) + '/' + name };
  } catch (error) {
    if (file) await unlink(target).catch(() => {});
    await rmdir(folder).catch(() => {}); // Leave unrelated concurrent files alone.
    throw error;
  }
}

export async function listWorkspace(workspace: string, folder: string, offset: number, signal: AbortSignal, host?: NimiElectronHarnessSecurityHost | null) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid file list position.');
  if (host) {
    if (folder) validateRawWorkspacePathInput(folder);
    if (folder && isSensitivePath(folder, workspace)) throw new Error('Sensitive directory.');
    const entries = (await host.listWorkspaceDirectory({ workspaceRoot: workspace, relativePath: folder || '.' }))
      .map(entry => ({ ...entry, ref: folder ? folder + '/' + entry.name : entry.name }))
      .filter(entry => !isSensitivePath(entry.ref, workspace))
      .sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name));
    signal.throwIfAborted();
    return { items: entries.slice(offset, offset + 100), next: offset + 100 < entries.length ? offset + 100 : null };
  }
  const path = await resolveItem(workspace, folder);
  const root = await realpath(workspace);
  const entries = (await readdir(path, { withFileTypes: true })).filter(item => {
    if (item.isSymbolicLink()) return false;
    if (!item.isDirectory() && !item.isFile()) return false;
    const ref = folder ? folder + '/' + item.name : item.name;
    return !isSensitivePath(ref, root);
  });
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  signal.throwIfAborted();
  const slice = entries.slice(offset, offset + 100);
  const items = await Promise.all(slice.map(async item => {
    const ref = folder ? folder + '/' + item.name : item.name;
    const directory = item.isDirectory();
    if (directory) return { name: item.name, ref, directory: true as const };
    let size: number | undefined;
    try {
      const info = await lstat(join(path, item.name));
      if (info.isFile()) size = info.size;
    } catch { /* ignore transient stat failures */ }
    return { name: item.name, ref, directory: false as const, ...(size !== undefined ? { size } : {}) };
  }));
  signal.throwIfAborted();
  return { items, next: offset + items.length < entries.length ? offset + items.length : null };
}

export async function workspaceFile(workspace: string, ref: string, signal: AbortSignal) {
  if (!ref) throw new Error('Choose a file.');
  const path = await resolveItem(workspace, ref);
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Choose a regular workspace file.');
  signal.throwIfAborted();
  return { path, info };
}

export async function previewWorkspaceFile(workspace: string, ref: string, signal: AbortSignal, requestedPage = 0, host?: NimiElectronHarnessSecurityHost | null) {
  if (!Number.isSafeInteger(requestedPage) || requestedPage < 0) throw new Error('Invalid preview page.');
  const extension = extname(ref).toLowerCase();
  const imageType = imageTypes.get(extension);
  const render = async (size: number, read: (start: number, count: number) => Promise<Buffer<ArrayBuffer>>) => {
    const meta = { name: basename(ref), ref, size };
    if (!imageType && !isPreviewableText(ref)) return { ...meta, format: 'file' as const };
    if (imageType) {
      if (size > importLimit) return { ...meta, format: 'file' as const, message: 'Images over 32 MiB can be opened from their folder.' };
      const bytes = await read(0, size);
      if (bytes.length !== size) throw new Error('The image changed. Refresh to read it again.');
      return { ...meta, format: 'image' as const, mimeType: imageType, bytes: bytes.buffer };
    }
    const pages = Math.max(1, Math.ceil(size / previewLimit));
    const page = Math.min(requestedPage, pages - 1);
    const start = page * previewLimit;
    // Move each cut back to the start of a UTF-8 character. Even the last
    // character of a file that just crosses the limit gets a nonempty page.
    const readStart = Math.max(0, start - 3);
    const end = Math.min(size, start + previewLimit);
    const data = await read(readStart, Math.min(size, end + 1) - readStart);
    const length = data.length;
    const boundary = (index: number) => {
      let aligned = index;
      while (aligned > 0 && aligned > index - 3 && (data[aligned] & 0xc0) === 0x80) aligned--;
      return aligned;
    };
    const markdown = pages === 1 && (extension === '.md' || extension === '.markdown');
    return { ...meta, format: markdown ? 'markdown' as const : 'text' as const,
      content: data.toString('utf8', boundary(start - readStart), length <= end - readStart ? length : boundary(end - readStart)), page, pages };
  };
  if (host) {
    validateRawWorkspacePathInput(ref);
    if (isSensitivePath(ref, workspace)) throw new Error('Sensitive file.');
    const input = {workspaceRoot: workspace, relativePath: ref};
    const info = await host.verifyWorkspacePath(input);
    return render(info.sizeBytes, async (offset,maxBytes) => {
      signal.throwIfAborted();
      const part = await host.secureReadFile({...input, offset,maxBytes});
      signal.throwIfAborted();
      if (!info.objectId || part.objectId !== info.objectId || part.sizeBytes !== info.sizeBytes) throw new Error('The file changed. Refresh to read it again.');
      return Buffer.from(Uint8Array.from(Buffer.from(part.contentBase64, 'base64')).buffer);
    });
  }
  const { path, info } = await workspaceFile(workspace, ref, signal);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.dev !== info.dev || stat.ino !== info.ino) throw new Error('The file changed. Open it again.');
    return await render(stat.size, (offset,size) => readRange(file, offset, size, signal));
  } finally { await file.close(); }
}

import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

export function readAppResource(root, relative, label, maxBytes) {
  if (
    typeof relative !== 'string' ||
    path.isAbsolute(relative) ||
    /[\\:\x00]/u.test(relative) ||
    relative.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error('metadata.' + label + ' must name an App-relative resource');
  }
  const field =
    label === 'license' ? 'App license' : label === 'introduction' ? 'NIMI_APP.md' : 'metadata.' + label;
  const file = path.join(root, relative);
  try {
    const stat = lstatSync(file);
    const physical = path.relative(realpathSync(root), realpathSync(file));
    if (
      physical === '..' ||
      physical.startsWith('..' + path.sep) ||
      path.isAbsolute(physical) ||
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size === 0 ||
      stat.size > maxBytes
    ) {
      throw new Error('must be a nonempty regular file inside the App of at most ' + maxBytes + ' bytes');
    }
    return readFileSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR')
      throw new Error(field + ' resource is missing: ' + relative);
    throw new Error(field + ' resource ' + relative + ': ' + error.message, { cause: error });
  }
}

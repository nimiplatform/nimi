import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertPublishedNimiDependencies } from './release-dependencies.mjs';
import { writeNimiAppArchive } from './app-pack.mjs';
import { assertProjectOutputPath } from './app-project-files.mjs';
import { compilePublicStorefront } from './storefront-source.mjs';
import { PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES, PUBLIC_STOREFRONT_MAX_BYTES } from './public-storefront.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function buildStorefront(root, revision, production) {
  if (production) assertPublishedNimiDependencies(root);
  const { manifest, entries, warnings } = compilePublicStorefront(root, revision);
  const json = Buffer.from(JSON.stringify(manifest) + '\n');
  if (json.length > PUBLIC_STOREFRONT_MAX_BYTES) throw new Error('Storefront manifest exceeds 1 MiB');
  const archive = writeNimiAppArchive(
    Array.from(entries, ([name, bytes]) => ({ name, bytes, mode: 0o644 })),
    {
      compress: false,
      maxArchiveBytes: PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
      maxTotalUncompressedBytes: PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
    },
  );
  return { manifest, images: entries.size, warnings, json, archive };
}

export function checkStorefront(cwd, options = {}) {
  const production = options.production === true;
  const { manifest, images, warnings } = buildStorefront(
    path.resolve(cwd, options.dir || '.'),
    1,
    production,
  );
  return {
    ok: true,
    command: 'check',
    storefront: true,
    production,
    app_id: manifest.app_id,
    images,
    warnings,
  };
}

export function packStorefront(cwd, options = {}) {
  const revision = Number(options.rev);
  if (!/^[1-9][0-9]*$/u.test(String(options.rev)) || !Number.isSafeInteger(revision))
    throw new Error('Storefront revision must be a positive integer');
  const production = options.production === true;
  const root = path.resolve(cwd, options.dir || '.');
  const { manifest, images, warnings, json, archive } = buildStorefront(root, revision, production);
  const manifestSha = digest(json),
    archiveSha = digest(archive);
  const parent = path.join(root, 'dist', 'nimi-storefront', String(revision)),
    output = path.join(parent, manifestSha);
  const prefix = manifest.app_id + '-storefront-' + revision,
    manifestName = prefix + '.json',
    archiveName = prefix + '-media.zip';
  assertProjectOutputPath(root, path.join(output, manifestName));
  mkdirSync(parent, { recursive: true });
  const temp = mkdtempSync(path.join(parent, '.pack-'));
  try {
    writeFileSync(path.join(temp, manifestName), json);
    writeFileSync(path.join(temp, archiveName), archive);
    try {
      renameSync(temp, output);
    } catch (err) {
      if (
        !existsSync(output) ||
        !json.equals(readFileSync(path.join(output, manifestName))) ||
        !archive.equals(readFileSync(path.join(output, archiveName)))
      )
        throw err;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return {
    ok: true,
    command: 'pack',
    storefront: true,
    production,
    app_id: manifest.app_id,
    revision,
    images,
    warnings,
    manifest: { path: path.join(output, manifestName), size: json.length, sha256: manifestSha },
    media_archive: { path: path.join(output, archiveName), size: archive.length, sha256: archiveSha },
  };
}

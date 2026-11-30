import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { artwork, sample } from './storefront-fixture.mjs';
import { stringify } from 'yaml';
import { readNimiAppArchive } from '../lib/app-pack.mjs';
import { readPublicStorefront } from '../lib/public-storefront.mjs';
import { packageLocalizationFromSource } from '../lib/storefront-source.mjs';

const cli = fileURLToPath(new URL('../bin/nimi-app.mjs', import.meta.url));
test('independent storefront CLI packages localized, deduplicated, bounded Store-0 assets without a native release', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-poster-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = sample();
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringify(input));
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Garden\n');
  writeFileSync(path.join(root, 'NIMI_APP.zh.md'), '# 花园\n');
  for (const [name, w, h, color] of [
    ['icon.png', 512, 512, [20, 90, 70, 255]],
    ['wide.png', 1280, 720, [255, 255, 255, 255]],
    ['hero.png', 1920, 1080, [30, 68, 59, 255]],
    ['night.png', 1280, 720, [24, 46, 44, 255]],
  ])
    writeFileSync(path.join(root, name), artwork(w, h, color));
  const run = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args, '--storefront', '--dir', root, '--json'], {
        encoding: 'utf8',
      }),
    );
  const checked = run('check');
  assert.equal(checked.images, 4);
  assert.ok(checked.warnings.some((w) => w.reason === 'light-edges'));
  const release = run('pack', '--rev', '3');
  assert.deepEqual(run('pack', '--rev', '3'), release);
  const doc = JSON.parse(readFileSync(release.manifest.path, 'utf8'));
  const { refs } = readPublicStorefront(doc);
  const archive = readFileSync(release.media_archive.path);
  assert.equal(archive.readUInt16LE(8), 0);
  assert.deepEqual([...readNimiAppArchive(archive).keys()].sort(), [...refs.keys()].sort());
  assert.equal(doc.locales.zh.introduction_markdown, '# 花园\n');
  assert.equal(doc.media.icon.default.media_type, 'image/png');
  assert.equal(doc.revision, 3);
  doc.media.showcase[0].default.width = 800;
  assert.throws(() => readPublicStorefront(doc), /dimensions/);
  delete input.metadata.storefront.media;
  assert.equal(packageLocalizationFromSource(root, input).locales.en.introduction_markdown, '# Garden\n');
});

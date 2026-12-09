import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PNG } from 'pngjs';
import { artwork, sample } from './storefront-fixture.mjs';
import { parse, stringify } from 'yaml';
import { validateAppInfo } from '../lib/app-info.mjs';
import { readNimiAppArchive } from '../lib/app-pack.mjs';
import { inspectPublicStorefrontImage, readPublicStorefront } from '../lib/public-storefront.mjs';
import { checkStorefront, packStorefront } from '../lib/storefront-pack.mjs';
import { verifyPublicStorefrontArchive } from '../lib/storefront-release-verification.mjs';
import { compilePublicStorefront, packageLocalizationFromSource } from '../lib/storefront-source.mjs';

const cli = fileURLToPath(new URL('../bin/nimi-app.mjs', import.meta.url));
const templatePath = fileURLToPath(new URL('../templates/storefront-release.yml', import.meta.url));

function transparentLogoMark(w, h, color = [255, 255, 255, 255]) {
  const png = new PNG({ width: w, height: h });
  // Leave borders and corners completely transparent; draw a crisp solid-white centered wordmark band.
  const x0 = Math.floor(w * 0.2);
  const x1 = Math.floor(w * 0.8);
  const y0 = Math.floor(h * 0.3);
  const y1 = Math.floor(h * 0.7);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      png.data.set(color, (y * w + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

function validBaseAppInfo() {
  return {
    format: 'nimi.app-info/v1',
    app_id: 'studio.garden',
    version: '0.1.0',
    target_id: 'windows-x86_64',
    display_name: 'Garden',
    summary: 'A private journal.',
    icon: { media_type: 'image/png', data_base64: artwork(256, 256, [20, 90, 70, 255]).toString('base64') },
    readme_markdown: '# Garden\n',
    release_notes_markdown: '',
    license: { identifier: 'MIT', text: 'MIT License\n' },
    carriers: ['native'],
    surface_tone: 'auto',
    access_mode: 'auth-required',
    app_access: ['runtime.consume'],
    ai_slots: [],
    capability_contract_refs: [],
    storage_policy: { kind: 'nimi-mediated-default', os_storage_disclosure: null },
    author: '',
    homepage_url: '',
    support_url: '',
  };
}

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
  // Pixel-aesthetic heuristics (light-edges, low-luminance-variance, dominant-color) are retired.
  assert.equal(
    checked.warnings.some((w) => ['light-edges', 'low-luminance-variance', 'dominant-color'].includes(w.reason)),
    false,
  );
  const release = run('pack', '--rev', '3');
  assert.deepEqual(run('pack', '--rev', '3'), release);
  const doc = JSON.parse(readFileSync(release.manifest.path, 'utf8'));
  const { refs } = readPublicStorefront(doc);
  const archive = readFileSync(release.media_archive.path);
  assert.equal(archive.readUInt16LE(8), 0);
  assert.deepEqual([...readNimiAppArchive(archive).keys()].sort(), [...refs.keys()].sort());
  const verified = verifyPublicStorefrontArchive(doc, archive);
  assert.ok(verified.warnings.some((w) => w.reason === 'capsule-reused-in-showcase'));
  assert.equal(doc.locales.zh.introduction_markdown, '# 花园\n');
  assert.equal(doc.media.icon.default.media_type, 'image/png');
  assert.equal(doc.revision, 3);
  doc.media.showcase[0].default.width = 800;
  assert.throws(() => readPublicStorefront(doc), /dimensions/);

  // Minimal slim storefront (omitting optional hero_banner, highlights, secondary_genres, tag_ids, with 1 showcase poster) passes!
  const minimal = structuredClone(input);
  delete minimal.metadata.storefront.secondary_genres;
  delete minimal.metadata.storefront.tag_ids;
  delete minimal.metadata.storefront.media.hero_banner;
  minimal.metadata.storefront.media.showcase = [minimal.metadata.storefront.media.showcase[0]];
  delete minimal.metadata.storefront.locales.en.highlights;
  delete minimal.metadata.storefront.locales.zh.highlights;
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringify(minimal));
  const minimalCompiled = compilePublicStorefront(root, 4);
  assert.equal(minimalCompiled.manifest.media.hero_banner, undefined);
  assert.equal(minimalCompiled.manifest.media.showcase.length, 1);
  assert.deepEqual(minimalCompiled.manifest.secondary_genres, []);
  assert.deepEqual(minimalCompiled.manifest.tag_ids, []);
  assert.deepEqual(minimalCompiled.manifest.locales.en.highlights, []);

  delete input.metadata.storefront.media;
  assert.equal(packageLocalizationFromSource(root, input).locales.en.introduction_markdown, '# Garden\n');
});

test('duplicate-SHA256 slots with conflicting metadata fail both manifest reading and archive verification', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-dup-sha-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = sample();
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringify(input));
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Garden\n');
  writeFileSync(path.join(root, 'NIMI_APP.zh.md'), '# 花园\n');
  for (const [name, w, h, color] of [
    ['icon.png', 512, 512, [20, 90, 70, 255]],
    ['wide.png', 1280, 720, [36, 94, 82, 255]],
    ['hero.png', 1920, 1080, [30, 68, 59, 255]],
    ['night.png', 1280, 720, [24, 46, 44, 255]],
  ])
    writeFileSync(path.join(root, name), artwork(w, h, color));

  const packed = packStorefront(root, { rev: 1 });
  const baseDoc = JSON.parse(readFileSync(packed.manifest.path, 'utf8'));
  const archive = readFileSync(packed.media_archive.path);
  // Sanity check: capsule_wide and showcase[0] share wide.png's SHA-256 identically.
  assert.equal(baseDoc.media.capsule_wide.default.sha256, baseDoc.media.showcase[0].default.sha256);
  assert.doesNotThrow(() => verifyPublicStorefrontArchive(baseDoc, archive));

  for (const [label, mutate] of [
    [
      'forged dimensions',
      (doc) => {
        doc.media.showcase[0].default.width = 1920;
        doc.media.showcase[0].default.height = 1080;
      },
    ],
    [
      'forged size',
      (doc) => {
        doc.media.showcase[0].default.size += 1;
      },
    ],
    [
      'forged media_type',
      (doc) => {
        doc.media.showcase[0].default.media_type = 'image/webp';
      },
    ],
  ]) {
    const forged = structuredClone(baseDoc);
    mutate(forged);
    assert.throws(
      () => readPublicStorefront(forged),
      /Conflicting storefront image metadata/,
      `${label} must fail readPublicStorefront`,
    );
    assert.throws(
      () => verifyPublicStorefrontArchive(forged, archive),
      /Conflicting storefront image metadata/,
      `${label} must fail verifyPublicStorefrontArchive`,
    );
  }
});

test('solid-white transparent logo_mark and icon emit zero opaque-artwork advisory warnings', (t) => {
  const logoBytes = transparentLogoMark(640, 200, [255, 255, 255, 255]);
  const logoWarnings = [];
  const logoRef = inspectPublicStorefrontImage(logoBytes, 'logo_mark', 'logo_mark.default', logoWarnings);
  assert.equal(logoRef.width, 640);
  assert.equal(logoRef.height, 200);
  assert.deepEqual(logoWarnings, []);

  const iconWarnings = [];
  inspectPublicStorefrontImage(artwork(512, 512, [255, 255, 255, 255]), 'icon', 'icon.default', iconWarnings);
  assert.deepEqual(iconWarnings, []);

  // End-to-end checkStorefront with a clean solid-white transparent logo_mark still warns only on opaque art.
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-logo-mark-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = sample();
  input.metadata.storefront.media.logo_mark = {
    alt: { zh: '花园字标', en: 'Garden wordmark' },
    default: 'logo.png',
  };
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringify(input));
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Garden\n');
  writeFileSync(path.join(root, 'NIMI_APP.zh.md'), '# 花园\n');
  writeFileSync(path.join(root, 'icon.png'), artwork(512, 512, [255, 255, 255, 255]));
  writeFileSync(path.join(root, 'logo.png'), logoBytes);
  writeFileSync(path.join(root, 'wide.png'), artwork(1280, 720, [30, 80, 60, 255]));
  writeFileSync(path.join(root, 'hero.png'), artwork(1920, 1080, [25, 65, 55, 255]));
  writeFileSync(path.join(root, 'night.png'), artwork(1280, 720, [20, 40, 38, 255]));
  const result = checkStorefront(root);
  assert.equal(
    result.warnings.some((w) => w.field?.startsWith('logo_mark') || w.field?.startsWith('icon')),
    false,
  );
});

test('app-info.localization omits missing non-default introductions, enforces default_locale membership, and distinguishes 80 vs 120 char display_name caps', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-loc-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = sample();
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringify(input));
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Garden\n');
  for (const [name, w, h, color] of [
    ['icon.png', 512, 512, [20, 90, 70, 255]],
    ['wide.png', 1280, 720, [36, 94, 82, 255]],
    ['hero.png', 1920, 1080, [30, 68, 59, 255]],
    ['night.png', 1280, 720, [24, 46, 44, 255]],
  ])
    writeFileSync(path.join(root, name), artwork(w, h, color));

  // Offline package localization omits zh introduction_markdown instead of copying default NIMI_APP.md.
  const loc = packageLocalizationFromSource(root, input);
  assert.equal(loc.default_locale, 'en');
  assert.equal(loc.locales.en.introduction_markdown, '# Garden\n');
  assert.equal(Object.hasOwn(loc.locales.zh, 'introduction_markdown'), false);

  // validateAppInfo accepts optional missing non-default introduction_markdown.
  const base = validBaseAppInfo();
  assert.doesNotThrow(() => validateAppInfo({ ...base, localization: loc }));

  // validateAppInfo enforces canonical default_locale: en and default_locale membership.
  assert.throws(
    () =>
      validateAppInfo({
        ...base,
        localization: {
          default_locale: 'fr',
          locales: {
            en: { display_name: 'Garden', summary: 'A private journal.', introduction_markdown: '# Garden\n' },
          },
        },
      }),
    /localization\.default_locale must be en/,
  );
  assert.throws(
    () =>
      validateAppInfo({
        ...base,
        localization: {
          default_locale: 'en',
          locales: {
            zh: { display_name: '花园', summary: '私人手记。', introduction_markdown: '# 花园\n' },
          },
        },
      }),
    /localization\.locales must include en/,
  );

  // validateAppInfo rejects missing default_locale introduction_markdown and blank non-default introduction_markdown.
  assert.throws(
    () =>
      validateAppInfo({
        ...base,
        localization: {
          default_locale: 'en',
          locales: { en: { display_name: 'Garden', summary: 'A private journal.' } },
        },
      }),
    /localization\.locales\.en\.introduction_markdown/,
  );
  assert.throws(
    () =>
      validateAppInfo({
        ...base,
        localization: {
          default_locale: 'en',
          locales: {
            en: { display_name: 'Garden', summary: 'A private journal.', introduction_markdown: '# Garden\n' },
            zh: { display_name: '花园', summary: '私人手记。', introduction_markdown: '  ' },
          },
        },
      }),
    /localization\.locales\.zh\.introduction_markdown/,
  );

  // Public storefront still requires localized introductions for every public locale.
  assert.throws(() => compilePublicStorefront(root, 1), /Public storefront locale "zh" requires an introduction file/);

  // 85-character display_name passes offline app-info (<= 120) but fails public storefront (<= 80) with clear diagnostic.
  writeFileSync(path.join(root, 'NIMI_APP.zh.md'), '# 花园\n');
  const longName85 = 'G'.repeat(85);
  const input85 = sample();
  input85.locales.en.display_name = longName85;
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringify(input85));
  assert.equal(packageLocalizationFromSource(root, input85).locales.en.display_name, longName85);
  assert.throws(
    () => compilePublicStorefront(root, 1),
    /80-character public storefront limit.*120 characters/,
  );

  // 125-character display_name fails offline app-info with the 120-character diagnostic.
  const input125 = sample();
  input125.locales.en.display_name = 'G'.repeat(125);
  assert.throws(
    () => packageLocalizationFromSource(root, input125),
    /exceeds 120 characters/,
  );

  // NIMI_APP.en.md is strictly forbidden!
  writeFileSync(path.join(root, 'NIMI_APP.en.md'), '# Forbidden\n');
  assert.throws(
    () => compilePublicStorefront(root, 1),
    /NIMI_APP\.en\.md is strictly forbidden/,
  );
  rmSync(path.join(root, 'NIMI_APP.en.md'));
});

test('third-party storefront release workflow template stays generic and --production rejects local Nimi dependencies', (t) => {
  const template = readFileSync(templatePath, 'utf8');
  const checkout = parse(template).jobs.build.steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with.submodules, 'recursive');
  assert.match(template, /tags: \['storefront-\*-v\*'\]/);
  assert.doesNotMatch(template, /nimiplatform\/nimi/);
  assert.doesNotMatch(template, /apps\/zhiyu/);
  assert.doesNotMatch(template, /storefront-zhiyu-v/);

  const root = mkdtempSync(path.join(tmpdir(), 'nimi-storefront-prod-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = sample();
  writeFileSync(path.join(root, 'nimi.app.yaml'), stringify(input));
  writeFileSync(path.join(root, 'NIMI_APP.md'), '# Garden\n');
  writeFileSync(path.join(root, 'NIMI_APP.zh.md'), '# 花园\n');
  for (const [name, w, h, color] of [
    ['icon.png', 512, 512, [20, 90, 70, 255]],
    ['wide.png', 1280, 720, [36, 94, 82, 255]],
    ['hero.png', 1920, 1080, [30, 68, 59, 255]],
    ['night.png', 1280, 720, [24, 46, 44, 255]],
  ])
    writeFileSync(path.join(root, name), artwork(w, h, color));

  // Published lockfile passes --production.
  writeFileSync(
    path.join(root, 'pnpm-lock.yaml'),
    stringify({
      lockfileVersion: '9.0',
      importers: {
        '.': {
          devDependencies: {
            '@nimiplatform/app-tools': { specifier: '^0.16.0-rc.17', version: '0.16.0-rc.17' },
          },
        },
      },
    }),
  );
  const okCheck = checkStorefront(root, { production: true });
  assert.equal(okCheck.production, true);
  assert.equal(packStorefront(root, { rev: 1, production: true }).production, true);

  // Local workspace tarball override fails --production while remaining allowed for local check.
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    stringify({ overrides: { '@nimiplatform/app-tools': 'file:../local-app-tools.tgz' } }),
  );
  assert.equal(checkStorefront(root, { production: false }).ok, true);
  assert.throws(
    () => checkStorefront(root, { production: true }),
    /Production release preflight requires published Nimi dependencies/,
  );
  assert.throws(
    () => packStorefront(root, { rev: 1, production: true }),
    /Production release preflight requires published Nimi dependencies/,
  );
  rmSync(path.join(root, 'pnpm-workspace.yaml'));

  // Local lockfile resolution fails --production.
  writeFileSync(
    path.join(root, 'pnpm-lock.yaml'),
    stringify({
      lockfileVersion: '9.0',
      importers: {
        '.': {
          devDependencies: {
            '@nimiplatform/app-tools': { specifier: 'workspace:*', version: 'link:../app-tools' },
          },
        },
      },
    }),
  );
  assert.throws(
    () => checkStorefront(root, { production: true }),
    /pnpm-lock\.yaml contains local resolution/,
  );
});

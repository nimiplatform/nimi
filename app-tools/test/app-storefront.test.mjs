import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import { Transformer } from '@napi-rs/image';
import { readAppInfo, readAppIntroduction, readAppStorefront } from '../lib/app-info.mjs';
import { inspectStaticStorefrontImage } from '../lib/storefront-media.mjs';

const COVER_BOUNDS = {
  minW: 720,
  minH: 360,
  maxW: 1920,
  maxH: 1200,
  maxBytes: 512 * 1024,
};

function makePng(width, height) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 40;
    png.data[i + 1] = 120;
    png.data[i + 2] = 220;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

function makeApng(width, height) {
  const base = makePng(width, height);
  const actl = Buffer.alloc(20);
  actl.writeUInt32BE(8, 0);
  actl.write('acTL', 4, 'ascii');
  actl.writeUInt32BE(2, 8);
  actl.writeUInt32BE(0, 12);
  return Buffer.concat([base.subarray(0, 33), actl, base.subarray(33)]);
}

function makeVp8LWebp(width, height) {
  return new Transformer(makePng(width, height)).webpLosslessSync();
}

function makeAnimatedWebp(width, height) {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x02;
  const w = width - 1;
  const h = height - 1;
  vp8x[4] = w & 0xff;
  vp8x[5] = (w >> 8) & 0xff;
  vp8x[6] = (w >> 16) & 0xff;
  vp8x[7] = h & 0xff;
  vp8x[8] = (h >> 8) & 0xff;
  vp8x[9] = (h >> 16) & 0xff;
  const h1 = Buffer.alloc(8);
  h1.write('VP8X', 0, 'ascii');
  h1.writeUInt32LE(10, 4);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), h1, vp8x]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

test('inspectStaticStorefrontImage validates PNG and WebP and rejects animation or invalid bounds', () => {
  const validPng = makePng(1280, 720);
  const pngRef = inspectStaticStorefrontImage(validPng, COVER_BOUNDS, 'capsule');
  assert.equal(pngRef.media_type, 'image/png');
  assert.equal(pngRef.width, 1280);
  assert.equal(pngRef.height, 720);

  const validWebp = makeVp8LWebp(1280, 720);
  const webpRef = inspectStaticStorefrontImage(validWebp, COVER_BOUNDS, 'capsule');
  assert.equal(webpRef.media_type, 'image/webp');
  assert.equal(webpRef.width, 1280);
  assert.equal(webpRef.height, 720);

  const lossy = new Transformer(validPng).webpSync();
  assert.equal(inspectStaticStorefrontImage(lossy, COVER_BOUNDS).width, 1280);

  const headerOnly = Buffer.from('5249464612000000574542505650384c060000002fffC4b30000', 'hex');
  assert.throws(() => inspectStaticStorefrontImage(headerOnly, COVER_BOUNDS), /pixels could not be decoded/);

  assert.throws(() => inspectStaticStorefrontImage(makeApng(1280, 720), COVER_BOUNDS, 'capsule'), /APNG/);
  assert.throws(() => inspectStaticStorefrontImage(makeAnimatedWebp(1280, 720), COVER_BOUNDS, 'capsule'), /animated WebP/);
  assert.throws(() => inspectStaticStorefrontImage(Buffer.from('GIF89a0000000000'), COVER_BOUNDS, 'capsule'), /static WebP or PNG/);
  assert.throws(() => inspectStaticStorefrontImage(makeVp8LWebp(708, 357), COVER_BOUNDS, 'capsule'), /outside allowed bounds/);
  const oversizedWebp = Buffer.concat([validWebp, Buffer.alloc(512 * 1024)]);
  assert.throws(() => inspectStaticStorefrontImage(oversizedWebp, COVER_BOUNDS, 'capsule'), /at most 524288 bytes/);
});

test('Storefront v1 metadata is strictly retired in schema v2 and NIMI_APP.en.md is strictly forbidden', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nimi-storefront-v1-retired-'));
  try {
    mkdirSync(path.join(dir, 'assets'), { recursive: true });
    writeFileSync(path.join(dir, 'assets/icon.png'), makePng(256, 256));
    writeFileSync(path.join(dir, 'LICENSE'), 'MIT License\n');
    writeFileSync(path.join(dir, 'NIMI_APP.md'), '# Demo\n\nEnglish canonical introduction.\n');
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '0.2.0', license: 'MIT' }));

    // Retired Storefront v1 without schema_version: 2 fails closed.
    assert.throws(
      () => readAppStorefront(dir, {
        schema_version: 2,
        app_id: 'acme.demo',
        profile: 'standalone',
        manifest_role: 'submitted-input',
        carriers: ['managed-web'],
        locales: { en: { display_name: 'Acme Demo', summary: 'Summary.' } },
        app_access: ['runtime.consume'],
        storage_policy: { kind: 'nimi-mediated-default' },
        metadata: { storefront: { category: 'lifestyle', default_locale: 'zh' } },
      }),
      /Storefront v1 is retired/u,
    );

    // NIMI_APP.en.md fails closed even when NIMI_APP.md exists.
    writeFileSync(path.join(dir, 'NIMI_APP.en.md'), '# Duplicate EN\n');
    assert.throws(() => readAppIntroduction(dir, {}), /NIMI_APP\.en\.md is strictly forbidden/u);
    rmSync(path.join(dir, 'NIMI_APP.en.md'));

    // Canonical v2 manifest without storefront v1 reads cleanly with localization projected from top-level locales.
    writeFileSync(path.join(dir, 'NIMI_APP.zh.md'), '# 示例\n\n中文介绍。\n');
    writeFileSync(path.join(dir, 'nimi.app.yaml'), [
      'schema_version: 2',
      'app_id: acme.demo',
      'profile: standalone',
      'manifest_role: submitted-input',
      'carriers: [managed-web]',
      'locales:',
      '  en:',
      '    display_name: Acme Demo',
      '    summary: English summary.',
      '  zh:',
      '    display_name: 示例应用',
      '    summary: 中文摘要。',
      'surface_tone: dark',
      'app_access: [runtime.consume]',
      'ai_slots:',
      '  - slot_id: main',
      '    capability_contract: text.generate',
      'storage_policy:',
      '  kind: nimi-mediated-default',
      'metadata:',
      '  icon: assets/icon.png',
      '',
    ].join('\n'));

    const info = readAppInfo(dir, 'desktop-universal');
    assert.equal(info.app_id, 'acme.demo');
    assert.equal(info.version, '0.2.0');
    assert.deepEqual(info.carriers, ['managed-web']);
    assert.equal(info.surface_tone, 'dark');
    assert.deepEqual(info.capability_contract_refs, ['text.generate']);
    assert.equal(info.localization.default_locale, 'en');
    assert.equal(info.localization.locales.en.introduction_markdown, '# Demo\n\nEnglish canonical introduction.\n');
    assert.equal(info.localization.locales.zh.introduction_markdown, '# 示例\n\n中文介绍。\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

#!/usr/bin/env node
// Compose App-owned artwork and verified examples into localized storefront posters.
import path from 'node:path';
import { createRequire } from 'node:module';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';

const requireDesktop = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
const sharp = requireDesktop('sharp');
const cfgPath = process.argv[2] && path.resolve(process.argv[2]);
const output = process.argv[3] && path.resolve(process.argv[3]);
if (!cfgPath || !output) {
  console.error('Usage: node scripts/render-storefront-posters.mjs <posters.json> <output-directory>');
  process.exit(2);
}
const root = await realpath(path.dirname(cfgPath));
const recipe = JSON.parse(await readFile(cfgPath, 'utf8'));
const colors = /^#[0-9a-f]{6}$/iu;
const layouts = new Set(['split-left', 'centered-float', 'bento-callout', 'capsule-focal']);
const width = 3200,
  height = 1800;
const escape = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
async function localFile(name) {
  if (typeof name !== 'string' || path.isAbsolute(name))
    throw new Error('Artwork must use a recipe-relative path');
  const file = await realpath(path.resolve(root, name));
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw new Error('Artwork is outside the recipe directory: ' + name);
  return file;
}
const luminance = (color) => {
  const rgb = [1, 3, 5]
    .map((i) => Number.parseInt(color.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
};
async function textLayer(text, unit, color, area, top, left, weight, font, fontfile) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('A poster text field is empty');
  const pango = '<span foreground="' + color + '" weight="' + weight + '">' + escape(text) + '</span>';
  const { data, info } = await sharp({
    text: { text: pango, font: font + ' ' + String(unit), fontfile, width: area.w, dpi: 72, rgba: true },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  if (info.height > area.h) throw new Error('Poster text overflows its selected layout: ' + text);
  return { input: data, top, left };
}
if (!Array.isArray(recipe.posters) || !recipe.posters.length)
  throw new Error('posters.json requires a posters array');
await mkdir(output, { recursive: true });
const sheet = [],
  names = new Set();
for (const poster of recipe.posters) {
  if (
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(poster.id) ||
    names.has(poster.id) ||
    !layouts.has(poster.layout)
  )
    throw new Error('Invalid poster ID or layout');
  names.add(poster.id);
  const bg = poster.background ?? recipe.accent_color;
  if (!colors.test(bg)) throw new Error('A poster must declare a six-digit background color');
  const fg = poster.foreground ?? (luminance(bg) > 0.179 ? '#111111' : '#ffffff');
  if (
    !colors.test(fg) ||
    (Math.max(luminance(fg), luminance(bg)) + 0.05) / (Math.min(luminance(fg), luminance(bg)) + 0.05) < 4.5
  )
    throw new Error('Poster text contrast is below 4.5:1');
  const file = await localFile(poster.artwork);
  const font = poster.font ?? recipe.font ?? 'sans-serif',
    fontfile = recipe.font_file ? await localFile(recipe.font_file) : undefined;
  const all = poster.locales;
  if (!all || !all.en || !all.zh) throw new Error('Supply both en and zh localized text for ' + poster.id);
  for (const [lang, copy] of Object.entries(all)) {
    if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(lang)) throw new Error('Invalid poster language');
    let artRect, textRect;
    if (poster.layout === 'split-left') {
      artRect = [1430, 0, 1770, 1800];
      textRect = [140, 470, 1190, 460];
    } else if (poster.layout === 'centered-float') {
      artRect = [430, 90, 2340, 1010];
      textRect = [430, 1180, 2340, 270];
    } else if (poster.layout === 'bento-callout') {
      artRect = [1280, 120, 1800, 1560];
      textRect = [120, 515, 1080, 440];
    } else {
      artRect = [0, 0, 3200, 1180];
      textRect = [150, 1270, 2900, 215];
    }
    const [ax, ay, aw, ah] = artRect,
      [tx, ty, tw, th] = textRect;
    const art = await sharp(file, { failOn: 'error' })
      .rotate()
      .resize(aw, ah, {
        fit: poster.fit === 'contain' ? 'contain' : 'cover',
        position: poster.position ?? 'centre',
        background: bg,
      })
      .png()
      .toBuffer();
    const title = await textLayer(
      copy.title,
      poster.layout === 'capsule-focal' ? 118 : 132,
      fg,
      { w: tw, h: th },
      ty,
      tx,
      'bold',
      font,
      fontfile,
    );
    const titleHeight = (await sharp(title.input).metadata()).height;
    const subTop = ty + titleHeight + 38;
    const layers = [{ input: art, top: ay, left: ax }, title];
    if (copy.caption)
      layers.push(
        await textLayer(
          copy.caption,
          58,
          fg,
          { w: tw, h: height - subTop - 90 },
          subTop,
          tx,
          'normal',
          font,
          fontfile,
        ),
      );
    const rendered = await sharp({ create: { width, height, channels: 4, background: bg } })
      .composite(layers)
      .png()
      .toBuffer();
    const name = poster.id + '-' + lang + '.webp';
    const encoded = await sharp(rendered).resize(1600, 900).webp({ quality: 86, effort: 6 }).toBuffer();
    if (encoded.length > 2 * 1024 * 1024) throw new Error(name + ' exceeds 2 MiB');
    await writeFile(path.join(output, name), encoded);
    sheet.push(
      '<figure><img alt="' +
        escape(copy.title) +
        '" src="' +
        name +
        '"><figcaption>' +
        escape(copy.title) +
        ' · ' +
        escape(lang) +
        '</figcaption></figure>',
    );
  }
}
const css =
  'body{font:15px system-ui;margin:24px}section{display:flex;gap:16px;flex-wrap:wrap;padding:16px}figure{width:300px;margin:0}img{width:100%;aspect-ratio:16/9;object-fit:cover}figcaption{padding:6px 0}.dark{background:#111;color:#fff}.mobile figure{width:220px}.mobile img{aspect-ratio:4/5}';
const groups = [
  ['Light · 300px', ''],
  ['Dark · 300px', 'dark'],
  ['Narrow crop study', 'mobile'],
]
  .map(
    ([label, cls]) => '<h2>' + label + '</h2><section class="' + cls + '">' + sheet.join('') + '</section>',
  )
  .join('');
await writeFile(
  path.join(output, 'contact-sheet.html'),
  '<!doctype html><meta charset="utf-8"><title>Storefront poster review</title><style>' +
    css +
    '</style>' +
    groups,
);
console.log('Rendered ' + sheet.length + ' localized posters in ' + output);

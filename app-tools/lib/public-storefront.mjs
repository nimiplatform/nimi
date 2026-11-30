// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042e
import { isDeepStrictEqual } from 'node:util';
import { isAppId } from './app-identifiers.mjs';
import {
  inspectStaticStorefrontImage,
  STOREFRONT_LOCALE_PATTERN,
  STOREFRONT_SHA256_PATTERN,
} from './storefront-media.mjs';

const MiB = 1024 * 1024;
export const PUBLIC_STOREFRONT_MAX_BYTES = MiB;
export const PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES = 32 * MiB;
const OPAQUE_ARTWORK_ROLES = new Set(['capsule_wide', 'capsule_portrait', 'hero_banner', 'showcase']);
export const PUBLIC_STOREFRONT_SLOTS = Object.freeze({
  icon: { minW: 512, maxW: 512, minH: 512, maxH: 512, maxBytes: MiB / 2, ratios: [1] },
  capsule_wide: { minW: 1280, maxW: 2560, minH: 720, maxH: 1440, maxBytes: 2 * MiB, ratios: [16 / 9] },
  capsule_portrait: { minW: 600, maxW: 1500, minH: 800, maxH: 2000, maxBytes: 2 * MiB, ratios: [3 / 4] },
  hero_banner: { minW: 1600, maxW: 2560, minH: 680, maxH: 1440, maxBytes: 2 * MiB, ratios: [21 / 9, 16 / 9] },
  logo_mark: { minW: 320, maxW: 1600, minH: 120, maxH: 600, maxBytes: MiB, ratios: [] },
  showcase: { minW: 1280, maxW: 2560, minH: 720, maxH: 1440, maxBytes: 2 * MiB, ratios: [16 / 9] },
});

export function storefrontFields(value, label, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(label + ' must be an object');
  for (const key of required)
    if (!Object.hasOwn(value, key)) throw new Error(label + '.' + key + ' is required');
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key))
      throw new Error(label + ' contains unsupported field ' + key);
  }
  return value;
}
export function storefrontText(value, label, max, document = false) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.includes('\0') ||
    (!document && (value.trim() !== value || /[\r\n]/u.test(value))) ||
    (document ? Buffer.byteLength(value) : [...value].length) > max
  )
    throw new Error(label + ' is invalid or too long');
  return value;
}
export function storefrontLocale(value) {
  if (typeof value !== 'string' || value.length > 16 || !STOREFRONT_LOCALE_PATTERN.test(value))
    throw new Error('Invalid storefront locale: ' + value);
  return value;
}
function slug(value, label) {
  if (typeof value !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(value))
    throw new Error('Invalid ' + label);
  return value;
}
function uniqueIds(value, label, min, max) {
  if (
    !Array.isArray(value) ||
    value.length < min ||
    value.length > max ||
    new Set(value).size !== value.length
  )
    throw new Error('Invalid ' + label);
  return value.map((v) => slug(v, label));
}
function dimensions(ref, role, label) {
  const spec = PUBLIC_STOREFRONT_SLOTS[role];
  const ratio = ref.width / ref.height;
  if (
    !Number.isInteger(ref.width) ||
    !Number.isInteger(ref.height) ||
    ref.width < spec.minW ||
    ref.width > spec.maxW ||
    ref.height < spec.minH ||
    ref.height > spec.maxH ||
    (role === 'logo_mark'
      ? ratio < 1 || ratio > 5
      : !spec.ratios.some((r) => Math.abs(ratio / r - 1) <= 0.02))
  ) {
    throw new Error(label + ' has unsupported dimensions or aspect ratio');
  }
}
function checkedRef(ref, role, label) {
  storefrontFields(ref, label, ['media_type', 'width', 'height', 'size', 'sha256']);
  if (
    !['image/png', 'image/webp'].includes(ref.media_type) ||
    !Number.isSafeInteger(ref.size) ||
    ref.size < 1 ||
    ref.size > PUBLIC_STOREFRONT_SLOTS[role].maxBytes ||
    typeof ref.sha256 !== 'string' ||
    !STOREFRONT_SHA256_PATTERN.test(ref.sha256)
  ) {
    throw new Error('Invalid storefront image reference at ' + label);
  }
  dimensions(ref, role, label);
  return ref;
}

export function inspectPublicStorefrontImage(bytes, role, label, warnings = []) {
  const ref = inspectStaticStorefrontImage(bytes, PUBLIC_STOREFRONT_SLOTS[role], label, (pixels, w, h) => {
    const count = w * h,
      channels = pixels.length / count;
    if (channels !== 3 && channels !== 4) throw new Error(label + ' has an unsupported pixel layout');
    const checkOpaqueWarnings = OPAQUE_ARTWORK_ROLES.has(role);
    const corner = Math.max(1, Math.floor(Math.min(w, h) * 0.04));
    const clearCorners = [0, 0, 0, 0];
    const colors = checkOpaqueWarnings ? new Uint32Array(512) : null;
    let visible = 0,
      edgeWhite = 0,
      brightness = 0,
      squareBrightness = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * channels;
        const alpha = channels === 4 ? pixels[i + 3] : 255;
        if (!alpha) {
          if ((x < corner || x >= w - corner) && (y < corner || y >= h - corner))
            clearCorners[Number(x >= w - corner) + 2 * Number(y >= h - corner)]++;
          continue;
        }
        visible++;
        if (checkOpaqueWarnings) {
          const r = pixels[i],
            g = pixels[i + 1],
            b = pixels[i + 2];
          if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && Math.min(r, g, b) >= 245) edgeWhite++;
          const luminance = (54 * r + 183 * g + 19 * b) / 256;
          brightness += luminance;
          squareBrightness += luminance * luminance;
          colors[((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5)]++;
        }
      }
    if (
      !visible ||
      (role === 'icon' && visible / count < 0.05) ||
      (role === 'logo_mark' &&
        (visible / count < 0.03 || clearCorners.some((n) => n / (corner * corner) < 0.95)))
    ) {
      throw new Error(label + ' does not meet the visible artwork or transparent wordmark requirements');
    }
    if (checkOpaqueWarnings) {
      if (edgeWhite / (2 * (w + h) - 4) >= 0.75) warnings.push({ field: label, reason: 'light-edges' });
      if (squareBrightness / visible - (brightness / visible) ** 2 < 36)
        warnings.push({ field: label, reason: 'low-luminance-variance' });
      if (Math.max(...colors) / visible >= 0.98) warnings.push({ field: label, reason: 'dominant-color' });
    }
  });
  dimensions(ref, role, label);
  return ref;
}

export function readPublicStorefront(doc, readImage = checkedRef) {
  storefrontFields(doc, 'storefront', [
    'format',
    'app_id',
    'revision',
    'default_locale',
    'primary_genre',
    'secondary_genres',
    'tag_ids',
    'brand',
    'locales',
    'media',
  ]);
  if (
    doc.format !== 'nimi.storefront/v2' ||
    !isAppId(doc.app_id) ||
    !Number.isSafeInteger(doc.revision) ||
    doc.revision <= 0
  )
    throw new Error('Invalid storefront format or identity');
  const primary = slug(doc.primary_genre, 'primary_genre');
  if (uniqueIds(doc.secondary_genres, 'secondary_genres', 0, 2).includes(primary))
    throw new Error('Secondary genres must differ from the primary genre');
  uniqueIds(doc.tag_ids, 'tag_ids', 1, 6);
  storefrontFields(doc.brand, 'brand', ['accent_color', 'surface_tone']);
  if (
    !/^#[0-9a-f]{6}$/iu.test(doc.brand.accent_color) ||
    !['light', 'dark', 'vivid'].includes(doc.brand.surface_tone)
  )
    throw new Error('Invalid storefront brand');
  const defaultLocale = storefrontLocale(doc.default_locale);
  const languages = Object.keys(doc.locales ?? {}).sort();
  if (languages.length > 16 || !['en', 'zh', defaultLocale].every((k) => languages.includes(k)))
    throw new Error('Storefront requires zh, en and its default locale');
  for (const lang of languages) storefrontLocale(lang);
  const localized = (values, label, max) => {
    storefrontFields(values, label, [...new Set(['en', 'zh', defaultLocale])], languages);
    for (const [lang, text] of Object.entries(values)) storefrontText(text, label + '.' + lang, max);
    return values;
  };
  const refs = new Map();
  const refsBySha = new Map();
  function image(value, role, label) {
    const ref = readImage(value, role, label);
    const file = ref.sha256 + (ref.media_type === 'image/png' ? '.png' : '.webp');
    const existing = refsBySha.get(ref.sha256);
    if (existing) {
      if (!isDeepStrictEqual(existing.ref, ref)) {
        throw new Error('Conflicting storefront image metadata for ' + ref.sha256 + ' at ' + label);
      }
      existing.roles.add(role);
    } else {
      const item = { ref, roles: new Set([role]) };
      refs.set(file, item);
      refsBySha.set(ref.sha256, item);
    }
    return ref;
  }
  function slot(value, role, label) {
    const poster = role === 'showcase';
    const extra = poster ? ['id', 'kind', 'target_carrier', 'is_fictional_sample', 'title', 'caption'] : [];
    storefrontFields(
      value,
      label,
      ['alt', 'default', ...extra],
      role === 'hero_banner' ? ['locales', 'focal_point'] : ['locales'],
    );
    localized(value.alt, label + '.alt', 200);
    const out = { ...value, default: image(value.default, role, label + '.default') };
    if (value.locales !== undefined) {
      storefrontFields(
        value.locales,
        label + '.locales',
        [],
        languages.filter((k) => k !== defaultLocale),
      );
      out.locales = Object.fromEntries(
        Object.keys(value.locales)
          .sort()
          .map((lang) => [lang, image(value.locales[lang], role, label + '.' + lang)]),
      );
    }
    if (value.focal_point !== undefined) {
      storefrontFields(value.focal_point, label + '.focal_point', ['x', 'y']);
      if (Object.values(value.focal_point).some((x) => !Number.isFinite(x) || x < 0 || x > 1))
        throw new Error(label + ' has an invalid focal point');
    }
    if (poster) {
      slug(value.id, 'poster id');
      if (
        value.kind !== 'poster' ||
        typeof value.is_fictional_sample !== 'boolean' ||
        !['all', 'desktop', 'hosted-web', 'bundled'].includes(value.target_carrier)
      )
        throw new Error('Invalid experience poster at ' + label);
      localized(value.title, label + '.title', 80);
      localized(value.caption, label + '.caption', 280);
    }
    return out;
  }
  storefrontFields(
    doc.media,
    'media',
    ['icon', 'capsule_wide', 'hero_banner', 'showcase'],
    ['capsule_portrait', 'logo_mark'],
  );
  if (!Array.isArray(doc.media.showcase) || doc.media.showcase.length < 2 || doc.media.showcase.length > 6)
    throw new Error('Storefront needs 2–6 experience posters');
  const media = {};
  for (const role of Object.keys(PUBLIC_STOREFRONT_SLOTS)) {
    if (role === 'showcase')
      media.showcase = doc.media.showcase.map((s, i) => slot(s, role, 'showcase[' + i + ']'));
    else if (doc.media[role] !== undefined) media[role] = slot(doc.media[role], role, role);
  }
  const posterIds = new Set(media.showcase.map((x) => x.id));
  if (posterIds.size !== media.showcase.length) throw new Error('Duplicate storefront poster ID');
  for (const lang of languages) {
    const entry = doc.locales[lang],
      label = 'locales.' + lang;
    storefrontFields(entry, label, [
      'display_name',
      'tagline',
      'summary',
      'introduction_markdown',
      'highlights',
    ]);
    if (typeof entry.display_name === 'string' && [...entry.display_name].length > 80) {
      throw new Error(
        label +
          '.display_name exceeds the 80-character public storefront limit (offline app-info allows up to 120 characters)',
      );
    }
    storefrontText(entry.display_name, label + '.display_name', 80);
    storefrontText(entry.tagline, label + '.tagline', 90);
    storefrontText(entry.summary, label + '.summary', 280);
    storefrontText(entry.introduction_markdown, label + '.introduction_markdown', 96 * 1024, true);
    if (!Array.isArray(entry.highlights) || entry.highlights.length < 1 || entry.highlights.length > 4)
      throw new Error(label + ' needs 1–4 highlights');
    const ids = new Set();
    for (const item of entry.highlights) {
      storefrontFields(item, label + '.highlights', ['id', 'title', 'description'], ['showcase_id']);
      slug(item.id, 'highlight id');
      if (ids.has(item.id) || (item.showcase_id !== undefined && !posterIds.has(item.showcase_id)))
        throw new Error('Invalid highlight or poster link at ' + label);
      ids.add(item.id);
      storefrontText(item.title, label + '.highlight.title', 60);
      storefrontText(item.description, label + '.highlight.description', 200);
    }
  }
  const manifest = { ...doc, media };
  if (Buffer.byteLength(JSON.stringify(manifest)) > PUBLIC_STOREFRONT_MAX_BYTES)
    throw new Error('Storefront manifest exceeds 1 MiB');
  return { manifest, refs };
}

export function storefrontSummarySnapshot(manifest) {
  const locales = Object.fromEntries(
    Object.entries(manifest.locales).map(([lang, entry]) => [
      lang,
      {
        display_name: entry.display_name,
        tagline: entry.tagline,
        summary: entry.summary,
        highlights_count: entry.highlights.length,
      },
    ]),
  );
  return {
    default_locale: manifest.default_locale,
    primary_genre: manifest.primary_genre,
    secondary_genres: manifest.secondary_genres,
    tag_ids: manifest.tag_ids,
    brand: manifest.brand,
    locales,
    media_slots: manifest.media,
  };
}

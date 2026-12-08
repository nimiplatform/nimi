// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042e
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042d
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertNoForbiddenIntroductionFiles,
  parseAppManifestV2,
} from './app-manifest-v2.mjs';
import { readAppResource } from './app-resources.mjs';
import {
  inspectPublicStorefrontImage,
  PUBLIC_STOREFRONT_SLOTS,
  PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
  readPublicStorefront,
  storefrontFields,
  storefrontLocale,
  storefrontText,
} from './public-storefront.mjs';

function textFile(root, relative) {
  const bytes = readAppResource(root, relative, 'storefront introduction', 96 * 1024);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return storefrontText(text, relative, 96 * 1024, true);
}

function resolveParsedManifest(manifest, requireSummary) {
  if (manifest && manifest.schema_version === 2 && manifest.hasDesktopCarrier !== undefined) {
    if (requireSummary) {
      for (const [lang, entry] of Object.entries(manifest.locales)) {
        if (!entry.summary) throw new Error(`nimi.app.yaml locales.${lang}.summary must be non-empty for distribution`);
      }
    }
    return manifest;
  }
  return parseAppManifestV2(manifest, { requireSummary });
}

export function packageLocalizationFromSource(root, manifest, { requireSummary = true } = {}) {
  const parsed = resolveParsedManifest(manifest, requireSummary);
  assertNoForbiddenIntroductionFiles(root);

  const source = parsed.metadata?.storefront;
  if (source !== undefined) {
    if (!source || typeof source !== 'object' || Array.isArray(source) || source.schema_version !== 2) {
      throw new Error('metadata.storefront requires schema_version: 2 (v1 storefront is retired)');
    }
    if (source.default_locale !== undefined && source.default_locale !== 'en') {
      throw new Error('metadata.storefront.default_locale must be en; root NIMI_APP.md is always canonical English');
    }
  }

  const localeKeys = Object.keys(parsed.locales).sort();
  if (localeKeys.length === 1 && !source) {
    return undefined;
  }

  const defaultIntro = textFile(root, 'NIMI_APP.md');
  const storefrontLocales = source?.locales ?? {};
  const locales = {};

  for (const lang of localeKeys) {
    storefrontLocale(lang);
    const baseEntry = parsed.locales[lang];
    const sfEntry = storefrontLocales[lang];
    if (sfEntry !== undefined) {
      if (Object.hasOwn(sfEntry || {}, 'display_name') || Object.hasOwn(sfEntry || {}, 'summary')) {
        throw new Error(`metadata.storefront.locales.${lang} must not duplicate display_name or summary; declare them once under top-level locales.${lang}`);
      }
      storefrontFields(
        sfEntry,
        'storefront.locales.' + lang,
        [],
        ['introduction_file', 'tagline', 'highlights'],
      );
      if (sfEntry.introduction_file !== undefined) {
        if (/^nimi_app\.en\.md$/iu.test(sfEntry.introduction_file)) {
          throw new Error('NIMI_APP.en.md is strictly forbidden; root NIMI_APP.md is always canonical English');
        }
        if (lang === 'en' && sfEntry.introduction_file !== 'NIMI_APP.md') {
          throw new Error('The canonical English (en) introduction must be root NIMI_APP.md');
        }
        if (lang !== 'en' && sfEntry.introduction_file === 'NIMI_APP.md') {
          throw new Error(`Non-English locale "${lang}" must not point to root NIMI_APP.md; use NIMI_APP.${lang}.md`);
        }
      }
    }

    const conventional = `NIMI_APP.${lang}.md`;
    const file = lang === 'en'
      ? 'NIMI_APP.md'
      : (sfEntry?.introduction_file ?? (existsSync(path.join(root, conventional)) ? conventional : undefined));

    if ([...baseEntry.display_name].length > 120) {
      throw new Error(
        `locales.${lang}.display_name exceeds the 120-character offline app-info limit (public storefront allows up to 80 characters)`,
      );
    }
    locales[lang] = {
      display_name: storefrontText(baseEntry.display_name, `locales.${lang}.display_name`, 120),
      ...(baseEntry.summary ? { summary: storefrontText(baseEntry.summary, `locales.${lang}.summary`, 280) } : { summary: '' }),
      ...(file === undefined
        ? {}
        : { introduction_markdown: file === 'NIMI_APP.md' ? defaultIntro : textFile(root, file) }),
    };
  }

  for (const sfLang of Object.keys(storefrontLocales)) {
    if (!Object.hasOwn(parsed.locales, sfLang)) {
      throw new Error(`metadata.storefront.locales.${sfLang} requires a matching top-level locales.${sfLang} entry`);
    }
  }

  return { default_locale: 'en', locales };
}

export function compilePublicStorefront(root, revision) {
  const app = parseAppManifestV2(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'), { requireSummary: true });
  const source = app.metadata?.storefront;
  storefrontFields(source, 'metadata.storefront', [
    'schema_version',
    'default_locale',
    'primary_genre',
    'secondary_genres',
    'tag_ids',
    'brand',
    'locales',
    'media',
  ]);
  if (source.schema_version !== 2) {
    throw new Error('Publishing a storefront requires metadata.storefront.schema_version: 2');
  }
  if (source.default_locale !== 'en') {
    throw new Error('metadata.storefront.default_locale must be en; root NIMI_APP.md is always canonical English');
  }
  const localized = packageLocalizationFromSource(root, app, { requireSummary: true });
  const packageTexts = localized.locales;
  const locales = Object.fromEntries(
    Object.entries(packageTexts).map(([lang, entry]) => {
      const sfEntry = source.locales[lang];
      if (!sfEntry) {
        throw new Error(`Public storefront requires metadata.storefront.locales.${lang} with tagline and highlights`);
      }
      if (entry.introduction_markdown === undefined) {
        throw new Error(
          `Public storefront locale "${lang}" requires an introduction file (add NIMI_APP.${lang}.md or set metadata.storefront.locales.${lang}.introduction_file)`,
        );
      }
      if ([...entry.display_name].length > 80) {
        throw new Error(
          `locales.${lang}.display_name exceeds the 80-character public storefront limit (offline app-info allows up to 120 characters)`,
        );
      }
      return [
        lang,
        {
          ...entry,
          tagline: sfEntry.tagline,
          highlights: sfEntry.highlights,
        },
      ];
    }),
  );
  storefrontFields(
    source.media,
    'metadata.storefront.media',
    ['capsule_wide', 'hero_banner', 'showcase'],
    ['icon', 'capsule_portrait', 'logo_mark'],
  );
  const icon = source.media.icon ?? {
    default: app.metadata.icon,
    alt: Object.fromEntries(Object.entries(locales).map(([lang, t]) => [lang, t.display_name])),
  };
  if (icon.default !== app.metadata.icon) {
    throw new Error('Storefront icon and metadata.icon must share the default App artwork');
  }
  const entries = new Map();
  const files = new Map();
  const checkedFiles = new Map();
  const warnings = [];
  let total = 0;
  const doc = {
    format: 'nimi.storefront/v2',
    app_id: app.app_id,
    revision,
    default_locale: 'en',
    primary_genre: source.primary_genre,
    secondary_genres: source.secondary_genres,
    tag_ids: source.tag_ids,
    brand: source.brand,
    locales,
    media: { ...source.media, icon },
  };
  const { manifest, refs } = readPublicStorefront(doc, (relative, role, label) => {
    const slotFile = role + '\0' + relative;
    if (checkedFiles.has(slotFile)) return checkedFiles.get(slotFile);
    const bytes = readAppResource(root, relative, label, PUBLIC_STOREFRONT_SLOTS[role].maxBytes);
    const ref = inspectPublicStorefrontImage(bytes, role, label, warnings);
    if (role === 'icon' && app.hasDesktopCarrier && ref.media_type !== 'image/png') {
      throw new Error('Desktop App icons must use PNG');
    }
    const name = ref.sha256 + (ref.media_type === 'image/png' ? '.png' : '.webp');
    if (!entries.has(name)) {
      total += bytes.length;
      if (total > PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES) throw new Error('Storefront artwork exceeds 32 MiB');
      entries.set(name, bytes);
      files.set(name, relative);
    }
    checkedFiles.set(slotFile, ref);
    return ref;
  });
  for (const { roles, ref } of refs.values()) {
    if (roles.has('capsule_wide') && roles.has('showcase')) {
      warnings.push({ reason: 'capsule-reused-in-showcase', sha256: ref.sha256 });
    }
  }
  return { manifest, entries, files, warnings };
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042e
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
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

export function packageLocalizationFromSource(root, manifest) {
  const source = manifest.metadata?.storefront;
  if (source?.schema_version !== 2) return undefined;
  const defaultLocale = storefrontLocale(source.default_locale);
  const keys = Object.keys(source.locales ?? {}).sort();
  if (!keys.length || keys.length > 16 || !keys.includes(defaultLocale))
    throw new Error('Invalid package localization languages');
  if (Object.hasOwn(manifest.metadata, 'readme'))
    throw new Error('Use root NIMI_APP.md for the default App introduction');
  const defaultIntro = textFile(root, 'NIMI_APP.md');
  const locales = {};
  for (const lang of keys) {
    storefrontLocale(lang);
    const entry = source.locales[lang];
    storefrontFields(
      entry,
      'storefront.locales.' + lang,
      [],
      ['display_name', 'summary', 'introduction_file', 'tagline', 'highlights'],
    );
    if (
      lang === defaultLocale &&
      entry.introduction_file !== undefined &&
      entry.introduction_file !== 'NIMI_APP.md'
    ) {
      throw new Error('The default introduction must be root NIMI_APP.md');
    }
    const conventional = 'NIMI_APP.' + lang + '.md';
    const file =
      lang === defaultLocale
        ? 'NIMI_APP.md'
        : (entry.introduction_file ??
          (existsSync(path.join(root, conventional)) ? conventional : undefined));
    const displayName = entry.display_name ?? manifest.display_name;
    if (typeof displayName === 'string' && [...displayName].length > 120) {
      throw new Error(
        `storefront.locales.${lang}.display_name exceeds the 120-character offline app-info limit (public storefront allows up to 80 characters)`,
      );
    }
    locales[lang] = {
      display_name: storefrontText(displayName, `storefront.locales.${lang}.display_name`, 120),
      summary: storefrontText(entry.summary ?? manifest.metadata.summary, `storefront.locales.${lang}.summary`, 280),
      ...(file === undefined
        ? {}
        : { introduction_markdown: file === 'NIMI_APP.md' ? defaultIntro : textFile(root, file) }),
    };
  }
  return { default_locale: defaultLocale, locales };
}

export function compilePublicStorefront(root, revision) {
  const app = parseYaml(readFileSync(path.join(root, 'nimi.app.yaml'), 'utf8'));
  const source = app?.metadata?.storefront;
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
  if (source.schema_version !== 2)
    throw new Error('Publishing a storefront requires metadata.storefront.schema_version: 2');
  const { locales: packageTexts } = packageLocalizationFromSource(root, app);
  const locales = Object.fromEntries(
    Object.entries(packageTexts).map(([lang, entry]) => {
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
          tagline: source.locales[lang].tagline,
          highlights: source.locales[lang].highlights,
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
  if (icon.default !== app.metadata.icon)
    throw new Error('Storefront icon and metadata.icon must share the default App artwork');
  const entries = new Map(),
    files = new Map(),
    checkedFiles = new Map(),
    warnings = [];
  let total = 0;
  const doc = {
    format: 'nimi.storefront/v2',
    app_id: app.app_id,
    revision,
    default_locale: source.default_locale,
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
    if (role === 'icon' && app.platform !== 'web' && ref.media_type !== 'image/png')
      throw new Error('Desktop App icons must use PNG');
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
    if (roles.has('capsule_wide') && roles.has('showcase'))
      warnings.push({ reason: 'capsule-reused-in-showcase', sha256: ref.sha256 });
  }
  return { manifest, entries, files, warnings };
}

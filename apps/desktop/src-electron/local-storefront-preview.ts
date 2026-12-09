import { z } from 'zod';
import type {
  StorefrontAsset,
  StorefrontPreview,
  StorefrontSlot,
  StorefrontPoster,
} from '@nimiplatform/storefront-ui/core';

const messages = z.record(z.string(), z.string());
const slotFields = {
  default: z.string(),
  alt: messages,
  locales: z.record(z.string(), z.string()).optional(),
};
const slot = z.object(slotFields);
const hero = slot.extend({
  focal_point: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
});
const poster = slot.extend({
  id: z.string(),
  kind: z.literal('poster'),
  target_carrier: z.enum(['desktop', 'hosted-web', 'bundled', 'all']),
  is_fictional_sample: z.boolean(),
  title: messages,
  caption: messages,
});
const topLevelLocale = z.object({
  display_name: z.string().trim().min(1),
  summary: z.string().trim().min(1),
});
const localized = z.object({
  tagline: z.string(),
  introduction_file: z.string().optional(),
  highlights: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        description: z.string(),
        showcase_id: z.string().optional(),
      }),
    )
    .max(4)
    .default([]),
});
const source = z.object({
  schema_version: z.literal(2),
  default_locale: z.string(),
  primary_genre: z.string(),
  secondary_genres: z.array(z.string()).default([]),
  tag_ids: z.array(z.string()).default([]),
  brand: z.object({
    accent_color: z.string().regex(/^#[0-9a-f]{6}$/iu),
    surface_tone: z.enum(['light', 'dark', 'vivid']),
  }),
  locales: z.record(z.string(), localized),
  media: z.object({
    icon: slot.optional(),
    capsule_wide: slot,
    capsule_portrait: slot.optional(),
    hero_banner: hero.optional(),
    logo_mark: slot.optional(),
    showcase: z.array(poster).min(1).max(6),
  }),
});
type Reader = {
  image: (file: string, limit: number) => Promise<StorefrontAsset>;
  introduction: (file: string) => Promise<string | null>;
};

export type MissingStorefrontIntroduction = {
  readonly locale: string;
  readonly file: string;
};

export type LocalStorefrontPreviewResult = StorefrontPreview & {
  readonly missing_introductions?: readonly MissingStorefrontIntroduction[];
};

export async function localStorefrontPreview(
  raw: unknown,
  icon: unknown,
  reader: Reader,
  topLevelLocalesRaw?: unknown,
): Promise<LocalStorefrontPreviewResult> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rawLocales = (raw as { locales?: unknown }).locales;
    if (rawLocales && typeof rawLocales === 'object' && !Array.isArray(rawLocales)) {
      for (const [lang, rawLocale] of Object.entries(rawLocales as Record<string, unknown>)) {
        if (rawLocale && typeof rawLocale === 'object' && !Array.isArray(rawLocale)) {
          if (Object.hasOwn(rawLocale, 'display_name') || Object.hasOwn(rawLocale, 'summary')) {
            throw new Error(
              `metadata.storefront.locales.${lang} must not duplicate display_name or summary; declare them once under top-level locales.${lang}`,
            );
          }
        }
      }
    }
  }
  const s = source.parse(raw);
  if (s.default_locale !== 'en') {
    throw new Error('metadata.storefront.default_locale must be en; root NIMI_APP.md is always canonical English');
  }
  if (typeof icon !== 'string' || (s.media.icon && s.media.icon.default !== icon))
    throw new Error('Invalid default storefront icon');
  const languages = Object.keys(s.locales);
  if (languages.length > 16 || !['zh', 'en', s.default_locale].every((l) => languages.includes(l)))
    throw new Error('A public storefront preview requires the default language, zh and en');
  const manifestLocalesRecord =
    topLevelLocalesRaw && typeof topLevelLocalesRaw === 'object' && !Array.isArray(topLevelLocalesRaw)
      ? (topLevelLocalesRaw as Record<string, unknown>)
      : null;
  if (!manifestLocalesRecord) {
    throw new Error('A v2 storefront preview requires top-level locales.<lang> entries with display_name and summary');
  }
  const englishText = await reader.introduction('NIMI_APP.md');
  if (!englishText) throw new Error('NIMI_APP.md is unavailable');
  const forbiddenEnglishPeer = await reader.introduction('NIMI_APP.en.md');
  if (forbiddenEnglishPeer !== null) {
    throw new Error('NIMI_APP.en.md is forbidden; use root NIMI_APP.md for the canonical English introduction');
  }
  const texts: StorefrontPreview['locales'] = {};
  const missingIntroductions: MissingStorefrontIntroduction[] = [];
  for (const [lang, entry] of Object.entries(s.locales)) {
    if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(lang)) throw new Error('Invalid locale');
    const baseParsed = topLevelLocale.safeParse(manifestLocalesRecord[lang]);
    if (!baseParsed.success) {
      throw new Error(
        `metadata.storefront.locales.${lang} requires a matching top-level locales.${lang} entry with display_name and summary`,
      );
    }
    const baseEntry = baseParsed.data;
    const isEnglish = lang.toLowerCase() === 'en';
    if (entry.introduction_file && entry.introduction_file.toLowerCase() === 'nimi_app.en.md') {
      throw new Error('NIMI_APP.en.md is forbidden; use root NIMI_APP.md for the canonical English introduction');
    }
    if (isEnglish && entry.introduction_file && entry.introduction_file !== 'NIMI_APP.md') {
      throw new Error('Invalid English introduction: canonical English introduction must use NIMI_APP.md');
    }
    if (!isEnglish && entry.introduction_file === 'NIMI_APP.md') {
      throw new Error('Invalid localized introduction: NIMI_APP.md is reserved for English');
    }
    const file = entry.introduction_file ?? (isEnglish ? 'NIMI_APP.md' : 'NIMI_APP.' + lang + '.md');
    const content = isEnglish ? englishText : await reader.introduction(file);
    if (!content && entry.introduction_file)
      throw new Error('Declared storefront introduction is unavailable: ' + file);
    if (!content && !isEnglish) {
      missingIntroductions.push({ locale: lang, file });
    }
    texts[lang] = {
      display_name: baseEntry.display_name,
      tagline: entry.tagline,
      summary: baseEntry.summary,
      highlights: entry.highlights,
      introduction_markdown: content ?? '',
    };
  }
  const cache = new Map<string, StorefrontAsset>();
  async function image(file: string, limit: number) {
    const key = limit + ':' + file;
    const previous = cache.get(key);
    if (previous) return previous;
    const img = await reader.image(file, limit);
    cache.set(key, img);
    return img;
  }
  async function resolve(input: z.infer<typeof hero>, limit = 2 * 1024 * 1024): Promise<StorefrontSlot> {
    const result: StorefrontSlot = { default: await image(input.default, limit), alt: input.alt };
    if (input.focal_point) result.focal_point = input.focal_point;
    if (input.locales) {
      result.locales = {};
      for (const [lang, file] of Object.entries(input.locales))
        result.locales[lang] = await image(file, limit);
    }
    return result;
  }
  const posters: StorefrontPoster[] = [];
  for (const p of s.media.showcase)
    posters.push({
      ...(await resolve(p)),
      id: p.id,
      kind: p.kind,
      target_carrier: p.target_carrier,
      is_fictional_sample: p.is_fictional_sample,
      title: p.title,
      caption: p.caption,
    });
  const iconSlot = s.media.icon ?? {
    default: icon,
    alt: Object.fromEntries(Object.entries(texts).map(([l, v]) => [l, v.display_name])),
  };
  return {
    default_locale: s.default_locale,
    primary_genre: s.primary_genre,
    secondary_genres: s.secondary_genres,
    tag_ids: s.tag_ids,
    ...s.brand,
    locales: texts,
    ...(missingIntroductions.length > 0 ? { missing_introductions: missingIntroductions } : {}),
    media: {
      icon: await resolve(iconSlot, 512 * 1024),
      capsule_wide: await resolve(s.media.capsule_wide),
      ...(s.media.hero_banner ? { hero_banner: await resolve(s.media.hero_banner) } : {}),
      ...(s.media.logo_mark ? { logo_mark: await resolve(s.media.logo_mark, 1024 * 1024) } : {}),
      ...(s.media.capsule_portrait ? { capsule_portrait: await resolve(s.media.capsule_portrait) } : {}),
      showcase: posters,
    },
  };
}

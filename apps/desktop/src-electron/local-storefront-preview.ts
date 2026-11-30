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
const localized = z.object({
  display_name: z.string(),
  tagline: z.string(),
  summary: z.string(),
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
    .max(4),
});
const source = z.object({
  schema_version: z.literal(2),
  default_locale: z.string(),
  primary_genre: z.string(),
  secondary_genres: z.array(z.string()),
  tag_ids: z.array(z.string()),
  brand: z.object({
    accent_color: z.string().regex(/^#[0-9a-f]{6}$/iu),
    surface_tone: z.enum(['light', 'dark', 'vivid']),
  }),
  locales: z.record(z.string(), localized),
  media: z.object({
    icon: slot.optional(),
    capsule_wide: slot,
    capsule_portrait: slot.optional(),
    hero_banner: hero,
    logo_mark: slot.optional(),
    showcase: z.array(poster).min(2).max(6),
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
): Promise<LocalStorefrontPreviewResult> {
  const s = source.parse(raw);
  if (typeof icon !== 'string' || (s.media.icon && s.media.icon.default !== icon))
    throw new Error('Invalid default storefront icon');
  const languages = Object.keys(s.locales);
  if (languages.length > 16 || !['zh', 'en', s.default_locale].every((l) => languages.includes(l)))
    throw new Error('A public storefront preview requires the default language, zh and en');
  const defaultText = await reader.introduction('NIMI_APP.md');
  if (!defaultText) throw new Error('NIMI_APP.md is unavailable');
  const texts: StorefrontPreview['locales'] = {};
  const missingIntroductions: MissingStorefrontIntroduction[] = [];
  for (const [lang, entry] of Object.entries(s.locales)) {
    if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(lang)) throw new Error('Invalid locale');
    if (lang === s.default_locale && entry.introduction_file && entry.introduction_file !== 'NIMI_APP.md')
      throw new Error('Invalid default introduction');
    const file =
      entry.introduction_file ?? (lang === s.default_locale ? 'NIMI_APP.md' : 'NIMI_APP.' + lang + '.md');
    const content = file === 'NIMI_APP.md' ? defaultText : await reader.introduction(file);
    if (!content && entry.introduction_file)
      throw new Error('Declared storefront introduction is unavailable: ' + file);
    if (!content && lang !== s.default_locale) {
      missingIntroductions.push({ locale: lang, file });
    }
    texts[lang] = {
      display_name: entry.display_name,
      tagline: entry.tagline,
      summary: entry.summary,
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
      hero_banner: await resolve(s.media.hero_banner),
      ...(s.media.logo_mark ? { logo_mark: await resolve(s.media.logo_mark, 1024 * 1024) } : {}),
      ...(s.media.capsule_portrait ? { capsule_portrait: await resolve(s.media.capsule_portrait) } : {}),
      showcase: posters,
    },
  };
}

import { z } from 'zod';
import { STOREFRONT_PAGE_LIMIT, STOREFRONT_SEARCH_MAX_LENGTH, storefrontChoices, storefrontCursorPattern, storefrontSlugPattern } from '@nimiplatform/storefront-ui/query';

const id = z.string().regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u);
export const storefrontSlug = z.string().regex(storefrontSlugPattern);
const locale = z
  .string()
  .max(16)
  .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u);
const translations = z.record(locale, z.string());
const carrier = z.enum(storefrontChoices.carrier);
const origin = z.enum(storefrontChoices.origin);
const httpsLink = z.url().refine((s) => {
  const u = new URL(s);
  return u.protocol === 'https:' && !u.username && !u.password;
});
const imageUrl = z
  .string()
  .regex(
    /^https:\/\/media\.nimi\.ai\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\/[a-f0-9]{64}\.(?:webp|png)$/u,
  );
const asset = z
  .object({
    url: imageUrl,
    width: z.int().positive().max(2560),
    height: z.int().positive().max(2000),
    media_type: z.enum(['image/png', 'image/webp']),
    variants: z.object({ w480: z.string().optional(), w960: z.string().optional() }).optional(),
  })
  .refine((v) => {
    const base = v.url.slice(0, v.url.lastIndexOf('.'));
    return Object.entries(v.variants ?? {}).every(
      ([key, url]) => url === undefined || url === base + '.' + key + '.webp',
    );
  }, 'Invalid storefront rendition URL');
const point = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
const slot = z.object({
  alt: translations,
  default: asset,
  locales: z.record(locale, asset).optional(),
  focal_point: point.optional(),
});
const poster = slot.extend({
  id: storefrontSlug,
  kind: z.literal('poster'),
  target_carrier: z.enum(['all', 'desktop', 'hosted-web', 'bundled']),
  is_fictional_sample: z.boolean(),
  title: translations,
  caption: translations,
});
const art = z.object({
  icon: slot,
  capsule_wide: slot,
  hero_banner: slot.optional(),
  capsule_portrait: slot.optional(),
  logo_mark: slot.optional(),
});
const highlight = z.object({
  id: storefrontSlug,
  title: z.string(),
  description: z.string(),
  showcase_id: storefrontSlug.optional(),
});
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/iu);
const surfaceTone = z.enum(['light', 'dark', 'vivid']);
const storefront = z.object({
  app_id: id,
  rev: z.int().positive(),
  default_locale: locale,
  primary_genre: storefrontSlug,
  secondary_genres: z.array(storefrontSlug).default([]),
  tag_ids: z.array(storefrontSlug).default([]),
  accent_color: hexColor,
  surface_tone: surfaceTone,
  locales: z.record(
    locale,
    z.object({
      display_name: z.string(),
      tagline: z.string(),
      summary: z.string(),
      introduction_markdown: z.string(),
      highlights: z.array(highlight).default([]),
    }),
  ),
  media: art.extend({ showcase: z.array(poster).min(1).max(6) }),
});
const nativeRelease = z.object({
  version: z.string(),
  size: z.int().nonnegative().optional(),
  os: z.string().optional(),
  arch: z.string().optional(),
  runtime_kind: z.string().optional(),
});
export const storefrontWebEntrySchema = z.object({
  url: httpsLink,
  version: z.string(),
  client_id: z.string().max(120).regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+$/u).optional(),
});
const sharedProductShape = {
  app_id: id,
  slug: storefrontSlug,
  publisher_id: storefrontSlug.nullable(),
  display_name: z.string(),
  names: translations,
  taglines: translations,
  summaries: translations,
  default_locale: locale.nullable(),
  origin,
  upstream: z.object({ name: z.string(), url: httpsLink }).nullable(),
  distribution_modes: z.array(carrier),
  bundled_target: z
    .object({
      bundled_in: z.literal('nimi-home-desktop'),
      min_host_version: z.string(),
      installers: z
        .array(
          z.object({
            target: z.enum(['macos-arm64', 'windows-amd64']),
            version: z.string().min(1),
            url: httpsLink,
          }),
        )
        .min(1),
    })
    .nullable(),
  pc_targets: z.array(z.string()),
  pc_target_releases: z.record(z.string(), nativeRelease),
  displayed_version: z.string().nullable(),
  web: storefrontWebEntrySchema.nullable(),
  capabilities: z.array(z.string()),
  secondary_genres: z.array(storefrontSlug).default([]),
  tag_ids: z.array(storefrontSlug).default([]),
  active_revision: z.int().positive().nullable(),
  published_at: z.string().nullable().optional(),
  updated_at: z.string().nullable(),
  blocked: z.boolean(),
  sensitive_adult: z.boolean().optional(),
  license: z.string(),
  repository: httpsLink,
  safety_summary: z.object({ version: z.string(), declared: z.boolean() }).nullable(),
};
const cardProductShape = {
  ...sharedProductShape,
  primary_genre: storefrontSlug,
  accent_color: hexColor,
  surface_tone: surfaceTone,
  media: art,
};
const detailProductShape = {
  ...sharedProductShape,
  primary_genre: storefrontSlug.nullable(),
  accent_color: hexColor.nullable(),
  surface_tone: surfaceTone.nullable(),
  media: art.nullable(),
};
const correctLaunch = (p: { slug: string; web: { url: string } | null }) =>
  !p.web || p.web.url === 'https://' + p.slug + '.nimi.xyz/';
export const storefrontCardSchema = z
  .object(cardProductShape)
  .refine(correctLaunch, 'Web entry must match this product');
const safetyProfile = z.object({
  intended_audience: z.string(),
  content_descriptors: z.array(z.string()),
  high_impact_decision_uses: z.array(z.string()),
  ai: z.object({
    direct_interaction: z.boolean(),
    interaction_notice: z.string(),
    subject_notice: z.string(),
    risk_features: z.array(z.string()),
    outputs: z.array(
      z.object({
        modality: z.string(),
        exposure: z.string(),
        in_product_notice: z.string(),
        export_visible_marking: z.string(),
        machine_readable_marking: z.string(),
        publication_control: z.string(),
      }),
    ),
  }),
  data_practices: z.object({
    publisher_direct_external_network: z.boolean(),
    sensitive_data_categories: z.array(z.string()),
    telemetry: z.array(z.string()),
    commercial_features: z.array(z.string()),
    third_party_account: z.string(),
    user_content_sharing: z.string(),
  }),
});
export type StorefrontSafetyProfile = z.infer<typeof safetyProfile>;
const technical = z.object({
  version: z.string(),
  readme_markdown: z.string(),
  release_notes_markdown: z.string().optional(),
  author: z.string().optional(),
  license: z.object({ identifier: z.string(), text: z.string() }).optional(),
  storage_policy: z.object({ kind: z.string(), os_storage_disclosure: z.unknown().optional() }).optional(),
  app_access: z.array(z.string()).optional(),
  capability_contract_refs: z.array(z.string()).optional(),
  required_standardized_feature_refs: z.array(z.string()).optional(),
  safety_profile: safetyProfile.nullable().optional(),
  admission_trust_tier: z.string().nullable().optional(),
  localization: z
    .object({
      default_locale: locale,
      locales: z.record(
        locale,
        z.object({
          display_name: z.string(),
          summary: z.string(),
          introduction_markdown: z.string().optional(),
        }),
      ),
    })
    .optional(),
});
const publisher = z.object({
  publisher_id: storefrontSlug,
  display_name: translations,
  bio: translations.optional(),
  website_url: httpsLink,
  support_url: httpsLink,
  verification_tier: z.enum(['first-party', 'verified-partner', 'community']),
});
const revision = z.string().regex(/^[a-f0-9]{64}$/u);
export const storefrontDetailSchema = z
  .object({
    ...detailProductShape,
    revision,
    schema_version: z.literal(2),
    web: storefrontWebEntrySchema.extend({ safety_profile: safetyProfile.nullable().optional() }).nullable(),
    detail_status: z.enum(['published', 'storefront_only', 'product_only', 'pending', 'blocked']),
    publisher: publisher.nullable(),
    storefront: storefront.nullable(),
    technical: technical.nullable(),
  })
  .refine(correctLaunch, 'Web entry must match this product')
  .refine(
    (p) => !p.storefront || p.storefront.app_id === p.app_id,
    'Storefront belongs to a different product',
  );
const taxonomy = z.object({
  genres: z.array(
    z.object({
      id: storefrontSlug,
      slug: storefrontSlug,
      label: translations,
      description: translations,
      icon_token: z.string(),
      display_order: z.int(),
    }),
  ),
  tags: z.array(
    z.object({
      id: storefrontSlug,
      label: translations,
      group: z.enum(['experience', 'modality', 'privacy', 'workflow']),
    }),
  ),
});
const shelf = z.object({
  id: storefrontSlug,
  kind: z.enum([
    'featured',
    'editorial-collection',
    'genre-spotlight',
    'instant-web-play',
    'new-releases',
    'bundled-core',
  ]),
  layout: z.enum(['capsule-row', 'portrait-row', 'hero-pair', 'grid']),
  title: translations,
  subtitle: translations.optional(),
  genre_id: storefrontSlug.optional(),
  items: z.array(storefrontCardSchema),
});
const spot = z
  .object({
    id: storefrontSlug,
    app_id: id,
    slug: storefrontSlug,
    eyebrow: translations,
    headline: translations,
    subheadline: translations,
    product: storefrontCardSchema,
  })
  .refine(
    (s) => s.app_id === s.product.app_id && s.slug === s.product.slug,
    'Spotlight product identity mismatch',
  );
const cursor = z.string().regex(storefrontCursorPattern);
export const storefrontHomeSchema = z.object({
  schema_version: z.literal(2),
  revision,
  taxonomy,
  // Only positive catalog evidence enables the bundled filter.
  has_bundled_apps: z.boolean().optional(),
  hero_spotlight: z.array(spot),
  shelves: z.array(shelf),
});
export const storefrontPageSchema = z.object({
  schema_version: z.literal(2),
  revision,
  products: z.array(storefrontCardSchema).max(STOREFRONT_PAGE_LIMIT),
  next: cursor.nullable(),
});
export { STOREFRONT_SEARCH_MAX_LENGTH };

// Some input methods deliver the entire paste despite maxLength. Keep the
// search within the URL and navigation limit without splitting a surrogate pair.
export function limitStorefrontSearch(value: string): string {
  return value.slice(0, STOREFRONT_SEARCH_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/u, '');
}

export const storefrontFiltersSchema = z.strictObject({
  q: z.string().max(STOREFRONT_SEARCH_MAX_LENGTH).optional(),
  genre: storefrontSlug.optional(),
  tag: storefrontSlug.optional(),
  carrier: carrier.optional(),
  os: z.enum(storefrontChoices.os).optional(),
  origin: origin.optional(),
  sort: z.enum(storefrontChoices.sort).optional(),
  after: cursor.optional(),
  limit: z.int().min(1).max(STOREFRONT_PAGE_LIMIT).optional(),
});
export type StorefrontFilters = z.infer<typeof storefrontFiltersSchema>;
export type StorefrontCard = z.infer<typeof storefrontCardSchema>;

// A new read inherits time already spent in transit and in upstream caches.
export function publicationDeadline(headers: Headers, requestedAt: number, receivedAt: number) {
  if (!Number.isFinite(requestedAt) || !Number.isFinite(receivedAt) || receivedAt < requestedAt) return 0;
  const policy = headers.get('cache-control') ?? '';
  const maxAge = /(?:^|,)\s*max-age=(\d+)\s*(?:,|$)/i.exec(policy);
  if (!maxAge || /\bno-(?:store|cache)\b/i.test(policy)) return 0;
  const ageHeader = headers.get('age');
  if (ageHeader !== null && !/^\d+$/u.test(ageHeader)) return 0;
  const age = Number(ageHeader);
  if (!Number.isSafeInteger(age)) return 0;
  const dateHeader = headers.get('date');
  const date = dateHeader === null ? undefined : Date.parse(dateHeader);
  if (date !== undefined && !Number.isFinite(date)) return 0;
  const lifetime = Math.min(60, Number(maxAge[1])) * 1000;
  // The directory checks the active revision on every network read. Compare
  // its Date on that clock, without discounting time spent in caches or transit.
  const served = headers.get('X-Storefront-Served-At');
  const observedAt = served === null ? receivedAt : Number(served);
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) return 0;
  const elapsed = Math.max(receivedAt - requestedAt + age * 1000, date === undefined ? 0 : observedAt - date);
  return receivedAt + lifetime - elapsed;
}

export function hasPublishedWebEntry(product: Pick<StorefrontCard, 'web' | 'blocked' | 'active_revision'>): boolean {
  return Boolean(product.web?.client_id && !product.blocked && product.active_revision !== null);
}

export function isDiscoverableProduct(product: StorefrontCard) {
  return !product.blocked && product.active_revision !== null
    && Boolean(product.web || product.pc_targets.length || product.bundled_target?.installers.length);
}

/** Filter the public results and shelf entries with the same query on either host. */
export function matchesDiscoveryProduct(product: StorefrontCard, { q, genre, carrier }: StorefrontFilters) {
  if (genre && product.primary_genre !== genre && !product.secondary_genres.includes(genre)) return false;
  if (carrier === 'hosted-web') {
    if (!product.web) return false;
  } else if (carrier === 'bundled') {
    if (!product.bundled_target?.installers.length) return false;
  } else if (carrier && !product.distribution_modes.includes(carrier)
    && !(carrier === 'desktop' && Object.keys(product.pc_target_releases).length > 0)) return false;
  const query = q?.trim().toLowerCase();
  return !query || [
    product.app_id, product.slug, product.display_name, ...Object.values(product.names),
    ...Object.values(product.taglines), ...Object.values(product.summaries), ...product.tag_ids,
  ].some(text => text.toLowerCase().includes(query));
}

export type StorefrontDetail = z.infer<typeof storefrontDetailSchema>;
export function isStorefrontDetailReady(detail: StorefrontDetail): boolean {
  return !detail.blocked && detail.detail_status !== 'blocked' && detail.detail_status !== 'pending';
}
export type StorefrontPage = z.infer<typeof storefrontPageSchema>;
export type StorefrontHome = z.infer<typeof storefrontHomeSchema>;
export type StorefrontSlot = z.infer<typeof slot>;
export type StorefrontPoster = z.infer<typeof poster>;
type PublishedStorefront = z.infer<typeof storefront>;
type PreviewLocale = Omit<PublishedStorefront['locales'][string], 'introduction_markdown'> & {
  introduction_markdown?: string;
};
export type StorefrontPreview = Omit<PublishedStorefront, 'app_id' | 'rev' | 'locales'> & {
  locales: Record<string, PreviewLocale>;
};
export type StorefrontAsset = z.infer<typeof asset>;
export type StorefrontTranslations = z.infer<typeof translations>;

function selectLanguage<T>(values: Readonly<Record<string, T>> | undefined, keys: string[]): T | undefined {
  const entries = Object.entries(values ?? {});
  for (const key of keys) {
    const match = entries.find(([lang]) => lang.toLowerCase() === key.toLowerCase());
    if (match) return match[1];
  }
  return undefined;
}
export function storefrontText(
  values: StorefrontTranslations | undefined,
  language: string,
  defaultLocale?: string | null,
): string {
  const exact = language.replace(/_/gu, '-'),
    base = exact.split('-')[0]!;
  return selectLanguage(values, [exact, base, defaultLocale ?? 'en', 'en']) ?? '';
}
export function storefrontImage(image: StorefrontSlot, language: string) {
  const exact = language.replace(/_/gu, '-');
  return selectLanguage(image.locales, [exact, exact.split('-')[0]!]) ?? image.default;
}
export function storefrontLanguage<T>(
  values: Readonly<Record<string, T>>,
  language: string,
  defaultLocale: string,
) {
  const exact = language.replace(/_/gu, '-');
  return selectLanguage(values, [exact, exact.split('-')[0]!, defaultLocale, 'en']);
}
export function appendRetryParam(url: string, attempt: number): string {
  if (attempt <= 0 || url.startsWith('https://media.nimi.ai/')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}`;
}

export function isAiRuntimeAccessDomain(domain: string): boolean {
  return domain === 'runtime.consume';
}

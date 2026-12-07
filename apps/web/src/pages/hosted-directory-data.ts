import {
  storefrontCardSchema,
  storefrontText,
} from '@nimiplatform/storefront-ui/core';

export const DIRECTORY_ENDPOINT = '/.well-known/nimi-apps';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readProductSummary(value: unknown) {
  const parsed = storefrontCardSchema.safeParse(value);
  if (!parsed.success) return null;
  const p = parsed.data;
  return {
    storefront: p,
    slug: p.slug,
    display_name: p.display_name,
    summary: {
      en: storefrontText(p.summaries, 'en', p.default_locale),
      zh: storefrontText(p.summaries, 'zh', p.default_locale),
    },
    blocked: p.blocked,
    web: p.web,
    icon_url: p.media?.icon.default.url ?? null,
  };
}

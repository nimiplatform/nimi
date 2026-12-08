// Pure Desktop Storefront projection helpers (zero direct HTTP JSON calls).
// Verified entries may load declared static media by exact content digest via
// <img src>; user_imported packages stay strictly local.
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042c

import type { LocalDevelopmentProjectStorefront } from '../local-development/local-development-bridge.js';
import type { DesktopAppsEntry } from './apps-panel-projection.js';

export const DESKTOP_STOREFRONT_MEDIA_BASE = 'https://media.nimi.ai';

export function storefrontRetryUrl(url: string, attempt: number): string {
  if (!attempt || url.startsWith(DESKTOP_STOREFRONT_MEDIA_BASE + '/')) return url;
  return url + (url.includes('?') ? '&' : '?') + 'retry=' + attempt;
}

export const STOREFRONT_CATEGORIES = Object.freeze([
  'companions-worlds',
  'lifestyle',
  'writing-notes',
  'design-diagrams',
  'audio-music',
  'video-media',
  'research-learning',
  'productivity-automation',
  'developer-tools',
] as const);

export type StorefrontCategoryId = (typeof STOREFRONT_CATEGORIES)[number];
export type ProductOriginId = 'nimi-official' | 'open-source-adapted' | 'community';

export interface ResolvedStorefrontGallerySlide {
  readonly id: string;
  readonly url: string;
  readonly caption: string;
}

export interface ResolvedStorefrontHighlight {
  readonly title: string;
  readonly description: string;
}

export interface ResolvedStorefrontView {
  readonly hasStorefront: boolean;
  readonly category: string | null;
  readonly displayName: string;
  readonly summary: string | null;
  readonly introductionMarkdown: string | null;
  readonly tags: readonly string[];
  readonly highlights: readonly ResolvedStorefrontHighlight[];
  readonly coverUrl: string | null;
  readonly gallery: readonly ResolvedStorefrontGallerySlide[];
}

export function normalizeUiLocale(language: string): string {
  const lower = String(language || 'en').trim().toLowerCase();
  if (lower.startsWith('zh')) return 'zh';
  if (lower.startsWith('en')) return 'en';
  const primary = lower.split(/[-_]/u)[0];
  return primary || 'en';
}

function pickCaption(caption: Readonly<Record<string, string>> | undefined, targetLocale: string, defaultLocale: string): string {
  if (!caption) return '';
  if (caption[targetLocale]) return caption[targetLocale]!;
  const prefixMatch = Object.entries(caption).find(([key]) => key.toLowerCase().startsWith(`${targetLocale}-`))?.[1];
  if (prefixMatch) return prefixMatch;
  if (caption[defaultLocale]) return caption[defaultLocale]!;
  return Object.values(caption)[0] ?? '';
}

function packageText(entry: DesktopAppsEntry, language: string) {
  const info = entry.appInfo;
  if (info?.localization) {
    const { defaultLocale, locales } = info.localization;
    const entries = Object.entries(locales);
    const exact = language.replace(/_/gu, '-').toLowerCase();
    const keys = [exact, exact.split('-')[0]!, defaultLocale.toLowerCase(), 'en'];
    const ordered = keys
      .map((key) => entries.find(([lang]) => lang.toLowerCase() === key)?.[1])
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    const displayName = ordered.map((item) => item.displayName?.trim()).find(Boolean)
      || info.displayName
      || entry.identity.displayName;
    const summary = ordered.map((item) => item.summary?.trim()).find(Boolean)
      || info.summary
      || entry.summary
      || null;
    const introductionMarkdown = ordered.map((item) => item.introductionMarkdown?.trim() ? item.introductionMarkdown : '').find(Boolean)
      || info.readmeMarkdown
      || null;
    return { displayName, summary, introductionMarkdown };
  }
  return {
    displayName: info?.displayName || entry.identity.displayName,
    summary: info?.summary || entry.summary || null,
    introductionMarkdown: info?.readmeMarkdown || null,
  };
}

export function resolvePackageStorefrontView(
  entry: DesktopAppsEntry,
  language: string,
): ResolvedStorefrontView {
  const text = packageText(entry, language);
  return {
    hasStorefront: false,
    category: null,
    ...text,
    tags: [],
    highlights: [],
    coverUrl: null,
    gallery: [],
  };
}

export function resolveLocalDevStorefrontView(
  entry: DesktopAppsEntry,
  language: string,
  devStorefront: LocalDevelopmentProjectStorefront | null,
  fallbackReadme: string | null,
): ResolvedStorefrontView & { readonly introductionErrorField?: string } {
  const locale = normalizeUiLocale(language);
  const baseDisplayName = entry.identity.displayName;
  const baseSummary = entry.summary || null;
  if (!devStorefront) {
    return {
      hasStorefront: false,
      category: null,
      displayName: baseDisplayName,
      summary: baseSummary,
      introductionMarkdown: fallbackReadme,
      tags: [],
      highlights: [],
      coverUrl: null,
      gallery: [],
    };
  }
  const defaultLocale = devStorefront.defaultLocale.toLowerCase();
  const requestedLocale = (language || locale).toLowerCase().replaceAll('_', '-');
  const forLocale = (tag: string) => devStorefront.locales.find((item) => item.locale.toLowerCase() === tag);
  const fallbackDefault = forLocale(defaultLocale);
  const regionalFallback = normalizeUiLocale(defaultLocale) === locale
    ? fallbackDefault
    : devStorefront.locales.find((item) => item.locale.toLowerCase().startsWith(`${locale}-`));
  const localized = requestedLocale === defaultLocale
    ? fallbackDefault
    : forLocale(requestedLocale) ?? forLocale(locale) ?? regionalFallback;
  const displayName = localized?.displayName || baseDisplayName;
  const summary = localized?.summary || baseSummary;
  const translation = localized?.introductionMarkdown;
  const introductionMarkdown = translation === undefined ? fallbackReadme : translation;
  const tags = localized?.tags?.length ? localized.tags : (fallbackDefault?.tags ?? []);
  const highlights = localized?.highlights?.length ? localized.highlights : (fallbackDefault?.highlights ?? []);
  const coverUrl = devStorefront.cover
    ? (devStorefront.cover.localeUrls[locale] ?? devStorefront.cover.defaultUrl ?? null)
    : null;
  const gallery: ResolvedStorefrontGallerySlide[] = [];
  for (const item of devStorefront.gallery) {
    const url = item.localeUrls[locale] ?? item.defaultUrl;
    if (!url) continue;
    gallery.push({
      id: item.id,
      url,
      caption: pickCaption(item.caption, locale, defaultLocale),
    });
  }
  return {
    hasStorefront: true,
    category: devStorefront.category || null,
    displayName,
    summary,
    introductionMarkdown,
    ...(translation === null && localized ? { introductionErrorField: `metadata.storefront.locales.${localized.locale}.introduction` } : {}),
    tags,
    highlights,
    coverUrl,
    gallery,
  };
}

export function resolveEntryLocalizedName(entry: DesktopAppsEntry, language: string): string {
  return packageText(entry, language).displayName;
}

export function resolveEntryLocalizedSummary(entry: DesktopAppsEntry, language: string): string | null {
  return packageText(entry, language).summary;
}

export function resolveEntryOrigin(entry: DesktopAppsEntry): ProductOriginId | null {
  const raw = entry.catalogTarget?.productOrigin;
  if (raw === 'nimi-official' || raw === 'open-source-adapted' || raw === 'community') return raw;
  return null;
}

export function formatPackageByteSize(bytes: bigint | number | string | null | undefined): string | null {
  if (bytes === null || bytes === undefined || bytes === '') return null;
  const value = typeof bytes === 'bigint' ? Number(bytes) : typeof bytes === 'string' ? Number(bytes) : bytes;
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

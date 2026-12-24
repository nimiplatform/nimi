export type WebLocale = 'en' | 'zh';

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

// Preserve language choices saved before Account Web was separated from the public site.
export const LANDING_LOCALE_STORAGE_KEY = 'nimi.landing.locale';

export function normalizeLocale(raw: unknown): WebLocale | null {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'en' || value === 'zh') {
    return value;
  }
  return null;
}

export function detectBrowserLocale(language: unknown): WebLocale | null {
  const value = typeof language === 'string' ? language.trim().toLowerCase() : '';
  if (!value) {
    return null;
  }
  if (value.startsWith('zh')) {
    return 'zh';
  }
  if (value.startsWith('en')) {
    return 'en';
  }
  return null;
}

export function resolveDefaultLocale(rawDefault: unknown): WebLocale {
  return normalizeLocale(rawDefault) ?? 'en';
}

export function resolveLocaleFromUrl(search: unknown): WebLocale | null {
  const value = typeof search === 'string' ? search.trim() : '';
  if (!value) {
    return null;
  }

  const query = value.startsWith('?') ? value.slice(1) : value;
  const params = new URLSearchParams(query);
  return normalizeLocale(params.get('lang')) ?? normalizeLocale(params.get('locale'));
}

export function resolveInitialLocale(input: {
  search?: unknown;
  storage?: StorageLike | null;
  navigatorLanguage?: unknown;
  defaultLocale?: unknown;
}): WebLocale {
  const fallbackLocale = resolveDefaultLocale(input.defaultLocale);
  const urlLocale = resolveLocaleFromUrl(input.search);
  if (urlLocale) {
    return urlLocale;
  }

  const storedLocale = input.storage
    ? normalizeLocale(input.storage.getItem(LANDING_LOCALE_STORAGE_KEY))
    : null;
  if (storedLocale) {
    return storedLocale;
  }

  const browserLocale = detectBrowserLocale(input.navigatorLanguage);
  return browserLocale ?? fallbackLocale;
}

export function persistLocale(locale: WebLocale, storage?: StorageLike | null): void {
  if (!storage) {
    return;
  }
  storage.setItem(LANDING_LOCALE_STORAGE_KEY, locale);
}

/**
 * Return the query string for a locale switch while preserving unrelated
 * parameters, so a shared URL keeps pointing at the language actually shown.
 */
export function buildLocaleSearch(search: string, locale: WebLocale): string {
  const query = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(query);
  params.set('lang', locale);
  return params.toString();
}

/**
 * Build the full path after a locale switch, preserving the current route,
 * other query parameters, and the location hash.
 */
export function applyLocaleToLocation(
  location: { pathname: string; search: string; hash: string },
  locale: WebLocale,
): string {
  const search = buildLocaleSearch(location.search, locale);
  return `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
}

export function browserLocaleStorage(): StorageLike | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function configuredDefaultLocale(): string | undefined {
  return typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_LANDING_DEFAULT_LOCALE
    : undefined;
}

export function initialPublicPageLocale(searchOverride?: string): WebLocale {
  return resolveInitialLocale({
    storage: browserLocaleStorage(),
    search: searchOverride ?? (typeof window === 'undefined' ? '' : window.location.search),
    navigatorLanguage: typeof navigator === 'undefined' ? '' : navigator.language,
    defaultLocale: configuredDefaultLocale(),
  });
}

/**
 * Append the active locale to a same-origin site URL so receiving pages keep
 * the language named by the current URL. Existing query parameters and the
 * hash are preserved.
 */
export function withLocaleQuery(href: string, locale: WebLocale): string {
  const hashIndex = href.indexOf('#');
  const beforeHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const hash = hashIndex >= 0 ? href.slice(hashIndex + 1) : null;
  const queryIndex = beforeHash.indexOf('?');
  const path = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  const params = new URLSearchParams(query);
  params.set('lang', locale);
  const search = params.toString();
  return `${path}${search ? `?${search}` : ''}${hash !== null ? `#${hash}` : ''}`;
}

/**
 * Build an app detail URL from the localized apps base (`/apps?lang=zh`),
 * keeping the query ahead of the path segment.
 */
export function buildAppDetailUrl(appsBase: string, slug: string): string {
  const hashIndex = appsBase.indexOf('#');
  const beforeHash = hashIndex >= 0 ? appsBase.slice(0, hashIndex) : appsBase;
  const hash = hashIndex >= 0 ? appsBase.slice(hashIndex + 1) : null;
  const queryIndex = beforeHash.indexOf('?');
  const path = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  return `${path}/${slug}${query ? `?${query}` : ''}${hash !== null ? `#${hash}` : ''}`;
}

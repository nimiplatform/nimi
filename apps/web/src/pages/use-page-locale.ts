import { useEffect } from 'react';
import i18n from 'i18next';
import { loadWebLocaleFont } from '../fonts.js';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  LANDING_LOCALE_STORAGE_KEY,
  applyLocaleToLocation,
  persistLocale,
  browserLocaleStorage,
  initialPublicPageLocale,
  resolveLocaleFromUrl,
  type LandingLocale,
} from '../landing/i18n/locale.js';

export function usePublicPageLocale(): [LandingLocale, (locale: LandingLocale) => void] {
  const location = useLocation();
  const navigate = useNavigate();
  return [initialPublicPageLocale(location.search), (locale) => {
    void navigate(applyLocaleToLocation(location, locale), { replace: true, preventScrollReset: true, state: location.state });
  }];
}

/** The URL controls the current page. A choice also follows links without a language parameter. */
export function useWebLocaleSync(): void {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const locale = initialPublicPageLocale(location.search);
    const storage = browserLocaleStorage();
    if (resolveLocaleFromUrl(location.search)) {
      persistLocale(locale, storage);
    } else if (storage?.getItem(LANDING_LOCALE_STORAGE_KEY)) {
      void navigate(applyLocaleToLocation(location, locale), { replace: true, preventScrollReset: true, state: location.state });
    }
    document.documentElement.lang = locale;
    loadWebLocaleFont(locale);
    if (i18n.isInitialized && i18n.resolvedLanguage !== locale) void i18n.changeLanguage(locale);
  }, [location, navigate]);
}

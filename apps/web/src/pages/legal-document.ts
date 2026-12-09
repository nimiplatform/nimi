import { applyLocaleToLocation, browserLocaleStorage, initialPublicPageLocale, persistLocale } from '../landing/i18n/locale.js';
import { syncSystemWebColorScheme } from '../theme-scheme.js';

const locale = initialPublicPageLocale();
document.documentElement.lang = locale;
persistLocale(locale, browserLocaleStorage());
syncSystemWebColorScheme();

const heading = document.querySelector(`h1 [lang="${locale}"]`)?.textContent;
if (heading) document.title = `${heading} | Nimi`;
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
  const target = new URL(link.href);
  if (link.hasAttribute('data-switch-locale')) {
    const next = locale === 'zh' ? 'en' : 'zh';
    link.textContent = next === 'zh' ? '中文' : 'English';
    link.lang = link.hreflang = next;
    link.href = applyLocaleToLocation(window.location, next);
  } else if (target.origin === window.location.origin) {
    link.href = applyLocaleToLocation(target, locale);
  }
}

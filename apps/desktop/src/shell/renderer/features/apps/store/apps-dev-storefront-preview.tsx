import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import { InlineAlert } from '@nimiplatform/kit/ui';
import { CapsulePreview, ExperienceGallery, StoreImage } from '@nimiplatform/storefront-ui';
import { storefrontLanguage } from '@nimiplatform/storefront-ui/core';
import { DesktopStageContent } from '../../../components/desktop-unified-stage-shell.js';
import type { LocalDevelopmentStorefrontPreview } from '../../local-development/local-development-bridge.js';
import { AppsReadmeMarkdown } from '../apps-readme-markdown.js';

function resolvePreviewLocaleKey(
  locales: Readonly<Record<string, unknown>>,
  language: string,
  defaultLocale: string,
): string | undefined {
  const exact = language.replace(/_/gu, '-');
  const keys = [exact, exact.split('-')[0]!, defaultLocale, 'en'];
  const localeNames = Object.keys(locales);
  for (const key of keys) {
    const matched = localeNames.find((lang) => lang.toLowerCase() === key.toLowerCase());
    if (matched) return matched;
  }
  return undefined;
}

export function DevelopmentStorefrontPage({
  preview,
  language,
  onBack,
  backLabel,
}: {
  preview: LocalDevelopmentStorefrontPreview;
  language: string;
  onBack: () => void;
  backLabel?: string;
}) {
  const { t } = useTranslation();
  const matchedLocale = resolvePreviewLocaleKey(preview.locales, language, preview.default_locale);
  const entry = storefrontLanguage(preview.locales, language, preview.default_locale);
  const missingIntroductions = preview.missing_introductions ?? [];
  const missingCurrent = matchedLocale
    ? missingIntroductions.find((item) => item.locale.toLowerCase() === matchedLocale.toLowerCase())
    : undefined;
  const currentIntroMissing = Boolean(missingCurrent) || (entry ? entry.introduction_markdown.trim().length === 0 : false);
  return (
    <DesktopStageContent contentClassName="sf py-5">
      <div style={{ '--sf-accent': preview.accent_color } as CSSProperties}>
      <button type="button" className="sf-back" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" />
        {backLabel ?? t('Apps.storefront.devPreviewBack')}
      </button>
      <h1>{t('Apps.storefront.devPreviewTitle')}</h1>
      {missingIntroductions.length > 0 && (
        <InlineAlert
          tone="warning"
          className="my-3"
          data-testid="apps-dev-preview-missing-introductions"
        >
          {t('Apps.storefront.devPreviewMissingIntroductions', {
            files: missingIntroductions.map((item) => `${item.locale}: ${item.file}`).join(', '),
          })}
        </InlineAlert>
      )}
      <section
        aria-label={t('Apps.storefront.devPreviewCapsuleLabel')}
        className="mb-6 mt-3"
        style={{ width: 'min(340px, 100%)' }}
      >
        <CapsulePreview preview={preview} language={language} />
      </section>
      <header className="sf-detail-hero has-art" data-nimi-density="expressive">
        <div className="sf-hero-art">
          <StoreImage
            slot={preview.media.hero_banner ?? preview.media.capsule_wide}
            language={language}
            defaultLocale={preview.default_locale}
            sizes="960px"
            priority
          />
        </div>
        <div className="sf-detail-heading">
          {preview.media.logo_mark && (
            <div className="sf-wordmark">
              <StoreImage
                slot={preview.media.logo_mark}
                language={language}
                defaultLocale={preview.default_locale}
                sizes="220px"
                contain
              />
            </div>
          )}
          <h2>{entry?.display_name}</h2>
          <p className="sf-tagline">{entry?.tagline}</p>
        </div>
      </header>
      <ExperienceGallery
        posters={preview.media.showcase}
        language={language}
        defaultLocale={preview.default_locale}
        highlights={entry?.highlights}
      />
      {entry && (
        <section className="sf-introduction">
          {currentIntroMissing ? (
            <InlineAlert
              tone="warning"
              data-testid="apps-dev-preview-missing-current-introduction"
            >
              {t('Apps.storefront.devPreviewMissingCurrentIntroduction', {
                file: missingCurrent?.file ?? `NIMI_APP.${matchedLocale ?? language}.md`,
              })}
            </InlineAlert>
          ) : (
            <AppsReadmeMarkdown content={entry.introduction_markdown} />
          )}
        </section>
      )}
      </div>
    </DesktopStageContent>
  );
}

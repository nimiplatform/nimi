import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import { InlineAlert } from '@nimiplatform/kit/ui';
import {
  AppIcon,
  appName,
  CapsulePreview,
  ExperienceGallery,
  type GallerySelection,
  previewIdentity,
  StorefrontIntroduction,
  StoreImage,
} from '@nimiplatform/storefront-ui';
import { storefrontLanguage } from '@nimiplatform/storefront-ui/core';
import { DesktopStageContent } from '../../../components/desktop-unified-stage-shell.js';
import type { LocalDevelopmentStorefrontPreview } from '../../local-development/local-development-bridge.js';
import { AppsReadmeMarkdown } from '../apps-readme-markdown.js';

export function DevelopmentStorefrontGallery({
  preview,
  language,
  selection,
  highlights,
  children,
}: {
  preview: LocalDevelopmentStorefrontPreview;
  language: string;
  selection?: GallerySelection;
  highlights?: LocalDevelopmentStorefrontPreview['locales'][string]['highlights'];
  children: ReactNode;
}) {
  return (
    <ExperienceGallery
      posters={preview.media.showcase}
      language={language}
      defaultLocale={preview.default_locale}
      selection={selection}
      highlights={highlights}
      artwork={(
        <StoreImage
          slot={preview.media.hero_banner ?? preview.media.capsule_wide}
          language={language}
          defaultLocale={preview.default_locale}
          sizes="(max-width: 720px) 100vw, 450px"
          contain
          priority
        />
      )}
    >
      {children}
    </ExperienceGallery>
  );
}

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
  selection,
  onBack,
  backLabel,
}: {
  preview: LocalDevelopmentStorefrontPreview;
  language: string;
  selection?: GallerySelection;
  onBack: () => void;
  backLabel?: string;
}) {
  const { t } = useTranslation();
  const matchedLocale = resolvePreviewLocaleKey(preview.locales, language, preview.default_locale);
  const entry = storefrontLanguage(preview.locales, language, preview.default_locale);
  const identity = previewIdentity(preview);
  const missingIntroductions = preview.missing_introductions ?? [];
  const missingCurrent = matchedLocale
    ? missingIntroductions.find((item) => item.locale.toLowerCase() === matchedLocale.toLowerCase())
    : undefined;
  const currentIntroMissing = Boolean(missingCurrent) || !entry?.introduction_markdown?.trim();
  return (
    <DesktopStageContent contentClassName="sf py-5">
      <div style={{ '--sf-accent': preview.accent_color } as CSSProperties}>
        <button type="button" className="sf-back" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          {backLabel ?? t('Apps.storefront.devPreviewBack')}
        </button>
        <h1 className="pb-3 text-sm font-medium text-[var(--sf-muted)]">{t('Apps.storefront.devPreviewTitle')}</h1>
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
        <header className="sf-detail-head">
          <div className="sf-detail-identity">
            <AppIcon product={identity} language={language} />
            <h2>{appName(identity, language)}</h2>
          </div>
        </header>
        <DevelopmentStorefrontGallery preview={preview} language={language} selection={selection} highlights={entry?.highlights}>
          {entry?.tagline && entry.tagline !== entry.summary && <p className="sf-tagline">{entry.tagline}</p>}
          {entry?.summary && <p>{entry.summary}</p>}
        </DevelopmentStorefrontGallery>
        {entry && currentIntroMissing && (
          <InlineAlert
            tone="warning"
            className="mt-6"
            data-testid="apps-dev-preview-missing-current-introduction"
          >
            {t('Apps.storefront.devPreviewMissingCurrentIntroduction', {
              file: missingCurrent?.file ?? `NIMI_APP.${matchedLocale ?? language}.md`,
            })}
          </InlineAlert>
        )}
        <StorefrontIntroduction language={language} highlights={entry?.highlights}>
          {!currentIntroMissing && <AppsReadmeMarkdown content={entry?.introduction_markdown ?? ''} />}
        </StorefrontIntroduction>
        <div className="mt-6 flex flex-wrap items-start gap-5 border-t border-[var(--sf-stroke)] pt-5">
          <section
            aria-label={t('Apps.storefront.devPreviewCapsuleLabel')}
            className="grid w-full max-w-[340px] gap-3"
          >
            <h2 className="text-sm font-semibold">{t('Apps.storefront.devPreviewCapsuleLabel')}</h2>
            <CapsulePreview preview={preview} language={language} />
          </section>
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
        </div>
      </div>
    </DesktopStageContent>
  );
}

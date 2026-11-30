import type { CSSProperties } from 'react';
import { ArrowLeft } from 'lucide-react';
import { CapsulePreview, ExperienceGallery, StoreImage } from '@nimiplatform/kit/features/storefront';
import { storefrontLanguage, type StorefrontPreview } from '@nimiplatform/kit/core/storefront';
import { AppsReadmeMarkdown } from '../apps-readme-markdown.js';

export function DevelopmentStorefrontPage({
  preview,
  language,
  onBack,
}: {
  preview: StorefrontPreview;
  language: string;
  onBack: () => void;
}) {
  const zh = language.toLowerCase().startsWith('zh'),
    entry = storefrontLanguage(preview.locales, language, preview.default_locale);
  return (
    <div
      className="sf h-full overflow-y-auto px-5 py-4"
      style={{ '--sf-accent': preview.accent_color } as CSSProperties}
    >
      <button type="button" className="sf-back" onClick={onBack}>
        <ArrowLeft size={16} />
        {zh ? '返回本地应用' : 'Back to local app'}
      </button>
      <h1>{zh ? '商店预览' : 'Store preview'}</h1>
      <section
        aria-label={zh ? '340 像素卡片预览' : '340 pixel capsule preview'}
        className="mb-6 mt-3"
        style={{ width: 'min(340px, 100%)' }}
      >
        <CapsulePreview preview={preview} language={language} />
      </section>
      <header className="sf-detail-hero has-art" data-nimi-density="expressive">
        <div className="sf-hero-art">
          <StoreImage
            slot={preview.media.hero_banner}
            language={language}
            defaultLocale={preview.default_locale}
            sizes="960px"
            priority
          />
        </div>
        <div className="sf-detail-heading">
          {preview.media.logo_mark && (
            <div className="sf-wordmark">
              <StoreImage slot={preview.media.logo_mark} language={language} sizes="220px" contain />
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
          <AppsReadmeMarkdown content={entry.introduction_markdown} />
        </section>
      )}
    </div>
  );
}

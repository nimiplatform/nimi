import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { StorefrontHighlightList } from '@nimiplatform/storefront-ui';
import type { ResolvedStorefrontHighlight } from './apps-storefront.js';

export function AppsStorefrontNotes({
  highlights,
  tags = [],
}: {
  readonly highlights: readonly ResolvedStorefrontHighlight[];
  readonly tags?: readonly string[];
}): ReactElement | null {
  const { t } = useTranslation();
  if (highlights.length === 0 && tags.length === 0) return null;

  return (
    <section data-testid="apps-highlights-section" className="mb-6 space-y-4">
      {tags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-testid="apps-storefront-tags">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center rounded-full border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-surface-active)_55%,transparent)] px-2.5 py-0.5 text-xs font-medium text-[color:var(--nimi-text-secondary)]"
            >
              {tag}
            </span>
          ))}
        </div>
      ) : null}

      {highlights.length > 0 ? (
        <div className="max-w-[76ch]">
          <h2 className="desktop-module-section-title mb-3">
            {t('Apps.storefront.highlightsTitle')}
          </h2>
          <div className="sf">
            <StorefrontHighlightList items={highlights} />
          </div>
        </div>
      ) : null}
    </section>
  );
}

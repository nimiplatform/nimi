import { Globe, Monitor, Smartphone } from 'lucide-react';
import { ExperienceGallery, StorefrontOverview, StorefrontTags, StoreImage, type GallerySelection } from '@nimiplatform/storefront-ui';
import type { StorefrontSlot } from '@nimiplatform/storefront-ui/core';
import type { HeroDemoAppItem } from '../content/landing-content.js';
import type { LandingLocale } from '../i18n/locale.js';
import { previewArtwork } from '../generated/preview-artwork.js';

type ArtworkProps = {
  item: HeroDemoAppItem;
  locale: LandingLocale;
  launchLabel: string;
  onLaunch: (id: string) => void;
};

function demoScreen(id: string, locale: LandingLocale) {
  return `/story/app-previews/${locale}/${id}.webp`;
}

function demoCover(id: string) {
  return `/story/app-artwork/${id}/cover.webp`;
}

export function discoveryMedia(item: HeroDemoAppItem, locale: LandingLocale) {
  const art = previewArtwork[item.id];
  if (art) return { cover: art.capsule_wide, samples: art.showcase };

  const cover: StorefrontSlot = {
    alt: { [locale]: item.name },
    default: { url: demoCover(item.id), width: 640, height: 360, media_type: 'image/webp' },
  };
  const screen: StorefrontSlot = {
    alt: { [locale]: item.name + (locale === 'zh' ? '应用界面' : ' app screen') },
    default: { url: demoScreen(item.id, locale), width: 768, height: 440, media_type: 'image/webp' },
  };
  return { cover, samples: [screen] };
}

export function DemoAppOverview({ item, locale, launchLabel, onLaunch, versionLabel, selection }: ArtworkProps & {
  versionLabel: string;
  selection: GallerySelection;
}) {
  const art = previewArtwork[item.id];
  const zh = locale === 'zh';
  const platforms = {
    pc: [Monitor, zh ? '桌面版' : 'Desktop'],
    web: [Globe, zh ? '网页版' : 'Web'],
    mobile: [Smartphone, zh ? '移动端' : 'Mobile'],
  } as const;
  const facts = (
    <dl className="sf-facts">
      <div><dt>{zh ? '应用分类' : 'Category'}</dt><dd>{item.tags[0]}</dd></div>
      {item.formats.length ? (
        <div>
          <dt>{zh ? '预览平台' : 'Preview platforms'}</dt>
          <dd>{item.formats.map(format => {
            const [Icon, label] = platforms[format];
            return <span key={format}><Icon size={15} aria-hidden="true" />{label}</span>;
          })}</dd>
        </div>
      ) : null}
      <div><dt>{versionLabel}</dt><dd>{item.version}</dd></div>
    </dl>
  );

  const posters = art?.showcase.filter(poster => poster.target_carrier !== 'bundled');
  if (!art || !posters?.length) {
    return (
      <StorefrontOverview
        gallery={(
          <button type="button" className="demo-screen-preview" onClick={() => onLaunch(item.id)}
            aria-label={`${launchLabel} · ${item.name}`}>
            {art ? <StoreImage slot={art.showcase[0] ?? art.capsule_wide} language={locale} defaultLocale="en" sizes="(max-width: 720px) 100vw, 640px" />
              : <img src={demoScreen(item.id, locale)} alt="" />}
          </button>
        )}
        artwork={<img src={demoCover(item.id)} alt="" width="640" height="360" />}
      >
        {facts}
      </StorefrontOverview>
    );
  }

  return (
    <ExperienceGallery posters={posters} language={locale} defaultLocale="en" selection={selection}
      artwork={<StoreImage slot={art.hero_banner ?? art.capsule_wide} language={locale}
        defaultLocale="en" sizes="(max-width: 720px) 100vw, 450px" priority contain />}>
      {facts}
      <StorefrontTags ids={art.tag_ids} language={locale} />
    </ExperienceGallery>
  );
}

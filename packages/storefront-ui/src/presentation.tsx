import React, { useEffect, useRef, useState, type CSSProperties, type ReactNode, type TouchEvent } from 'react';
import { ChevronLeft, ChevronRight, GalleryHorizontalEnd, ImageOff, Maximize, RefreshCw, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@nimiplatform/kit/ui';
import { useDockIconFrame } from '@nimiplatform/kit/ui/icon-frame';
import { useCardPreview, type CardPreview } from './card-preview.js';
import {
  appendRetryParam,
  storefrontImage,
  storefrontText,
  type StorefrontCard,
  type StorefrontDetail,
  type StorefrontPoster,
  type StorefrontPreview,
  type StorefrontSlot,
} from './core.js';

export const isChinese = (language: string) => language.toLowerCase().startsWith('zh');
// Detail links and local workspaces can open without a catalog taxonomy response.
const genreLabels: Record<string, [string, string]> = {
  'ai-games': ['游戏与世界', 'Games & worlds'],
  'companions-chat': ['伙伴与对话', 'Companions & chat'],
  'creative-studio': ['创作与设计', 'Creative studio'],
  'audio-music': ['声音与音乐', 'Audio & music'],
  'video-media': ['视频与媒体', 'Film & video'],
  'ai-agents': ['智能体', 'AI agents'],
  'research-learning': ['研究与学习', 'Research & learning'],
  lifestyle: ['生活', 'Lifestyle'],
  productivity: ['效率', 'Productivity'],
};

const tagLabels: Record<string, [string, string]> = {
  'interactive-fiction': ['互动叙事', 'Interactive fiction'],
  companions: ['伙伴', 'Companions'],
  conversation: ['对话', 'Conversation'],
  chat: ['聊天', 'Chat'],
  creativity: ['创作', 'Creative work'],
  family: ['家庭', 'Family'],
  'self-reflection': ['自我探索', 'Self-reflection'],
  learning: ['学习', 'Learning'],
  'local-first': ['本地优先', 'Local first'],
  text: ['文字', 'Text'],
  voice: ['语音', 'Voice'],
  audio: ['音频', 'Audio'],
  video: ['视频', 'Video'],
  image: ['图像', 'Images'],
  research: ['研究', 'Research'],
  automation: ['自动化', 'Automation'],
  notes: ['笔记', 'Notes'],
  diagrams: ['制图', 'Diagrams'],
  editing: ['编辑', 'Editing'],
  translation: ['翻译', 'Translation'],
};

export function storefrontGenre(id: string, language: string): string | undefined {
  return genreLabels[id]?.[isChinese(language) ? 0 : 1];
}

export function StorefrontTags({ ids, language }: { ids: readonly string[]; language: string }) {
  const index = isChinese(language) ? 0 : 1;
  const labels = ids.map(id => tagLabels[id]?.[index]).filter(Boolean);
  return labels.length ? (
    <div className="sf-platforms">
      {labels.map(label => <span key={label} className="sf-carrier-pill">{label}</span>)}
    </div>
  ) : null;
}

type Identity = Pick<StorefrontDetail, 'display_name' | 'names' | 'default_locale' | 'media'>;

export type CardStatusBadge = Readonly<{
  id: string;
  label: string;
  tone?: 'ready' | 'muted' | 'web' | 'bundled';
}>;

export function appName(p: Identity, language: string) {
  return storefrontText(p.names, language, p.default_locale) || p.display_name;
}

export function artworkStyle(p: Pick<StorefrontDetail, 'accent_color'>): CSSProperties {
  return { '--sf-accent': p.accent_color ?? 'var(--nimi-action-primary-bg)' } as CSSProperties;
}

export function deriveCarrierBadges(
  product: Pick<StorefrontCard, 'distribution_modes' | 'bundled_target' | 'web' | 'pc_targets'>,
  language: string,
): CardStatusBadge[] {
  const zh = isChinese(language);
  const badges: CardStatusBadge[] = [];
  const bundledTargets = product.bundled_target?.installers.map((item) => item.target) ?? [];
  if (bundledTargets.length) {
    badges.push({
      id: 'bundled',
      label: zh ? '随 Nimi 预装' : 'Included with Nimi',
      tone: 'bundled',
    });
  }
  if (Boolean(product.web?.url)) {
    badges.push({
      id: 'web',
      label: zh ? '网页可用' : 'Web',
      tone: 'web',
    });
  }
  const targets = product.pc_targets;
  const hasUniversal = targets.includes('desktop-universal');
  const hasMac = hasUniversal || targets.includes('macos-aarch64') || bundledTargets.includes('macos-arm64');
  const hasWin = hasUniversal || targets.includes('windows-x86_64') || bundledTargets.includes('windows-amd64');
  if (hasMac && hasWin) {
    badges.push({ id: 'desktop', label: 'macOS · Windows', tone: 'muted' });
  } else if (hasMac) {
    badges.push({ id: 'macos', label: 'macOS', tone: 'muted' });
  } else if (hasWin) {
    badges.push({ id: 'windows', label: 'Windows', tone: 'muted' });
  } else if (product.distribution_modes.includes('desktop')) {
    badges.push({ id: 'desktop', label: zh ? '桌面版' : 'Desktop', tone: 'muted' });
  }
  return badges;
}

export function OriginLabel({ product, language }: { product: Pick<StorefrontDetail, 'origin'>; language: string }) {
  const zh = isChinese(language);
  const labels = {
    'nimi-official': zh ? 'Nimi 原生' : 'Nimi original',
    'open-source-adapted': zh ? '开源适配' : 'Open-source adaptation',
    community: zh ? '社区作品' : 'Community',
  };
  return (
    <span className="sf-origin" data-origin={product.origin}>
      {labels[product.origin]}
    </span>
  );
}

export function AppIcon({ product, language }: { product: Identity; language: string }) {
  const slot = product.media?.icon;
  const url = slot ? storefrontImage(slot, language).url : null;
  const [failed, setFailed] = useState<string | null>(null);
  const visible = url && url !== failed ? url : null;
  const { frame, imgRef, onLoad } = useDockIconFrame(visible);
  const transform = frame?.hasOwnBackground
    ? 'scale(' + frame.scale + ') translate(' + frame.offsetXPercent + '%, ' + frame.offsetYPercent + '%)'
    : undefined;
  return (
    <span className="sf-icon" data-backplate={Boolean(frame && !frame.hasOwnBackground)} aria-hidden="true">
      {visible ? (
        <img
          crossOrigin={visible.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
          ref={imgRef}
          onLoad={onLoad}
          onError={() => setFailed(visible)}
          src={visible}
          alt=""
          style={{ transform }}
        />
      ) : (
        Array.from(appName(product, language))[0]
      )}
    </span>
  );
}

export function StoreImage({
  slot,
  language,
  defaultLocale,
  sizes,
  priority = false,
  contain = false,
  full = false,
  defer,
}: {
  slot: StorefrontSlot;
  language: string;
  defaultLocale?: string | null;
  sizes: string;
  priority?: boolean;
  contain?: boolean;
  full?: boolean;
  defer?: React.Ref<HTMLImageElement>;
}) {
  const img = storefrontImage(slot, language);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const resolvedUrl = appendRetryParam(img.url, attempt);
  const candidates = [
    img.variants?.w480 && appendRetryParam(img.variants.w480, attempt) + ' 480w',
    img.variants?.w960 && appendRetryParam(img.variants.w960, attempt) + ' 960w',
    resolvedUrl + ' ' + img.width + 'w',
  ]
    .filter(Boolean)
    .join(', ');

  if (failure === img.url) {
    return (
      <div
        className="sf-image-error"
        role="group"
        aria-label={isChinese(language) ? '图片暂不可用' : 'Image unavailable'}
      >
        <ImageOff aria-hidden="true" size={24} />
        <button
          type="button"
          onClick={() => {
            setFailure(null);
            setAttempt((a) => a + 1);
          }}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {isChinese(language) ? '重新加载图片' : 'Reload image'}
        </button>
      </div>
    );
  }

  return (
    <img
      key={defer ? resolvedUrl : String(attempt)}
      ref={defer}
      src={defer ? undefined : resolvedUrl}
      srcSet={full || defer ? undefined : candidates}
      data-src={defer ? resolvedUrl : undefined}
      data-srcset={defer && !full ? candidates : undefined}
      sizes={full ? undefined : sizes}
      width={img.width}
      height={img.height}
      alt={storefrontText(slot.alt, language, defaultLocale)}
      crossOrigin={img.url.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={priority ? 'high' : undefined}
      data-loading={loadedUrl && loadedUrl !== resolvedUrl ? 'true' : undefined}
      onLoad={() => setLoadedUrl(resolvedUrl)}
      onError={() => setFailure(img.url)}
      style={{
        objectFit: contain ? 'contain' : 'cover',
        objectPosition: slot.focal_point
          ? slot.focal_point.x * 100 + '% ' + slot.focal_point.y * 100 + '%'
          : undefined,
      }}
    />
  );
}

export type ProductNavigation = {
  hrefFor?: (p: StorefrontCard) => string;
  onOpen: (p: StorefrontCard) => void;
};

export function ProductLink({
  product,
  nav,
  children,
  className,
  label,
}: {
  product: StorefrontCard;
  nav: ProductNavigation;
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  if (nav.hrefFor) {
    return (
      <a
        className={className}
        href={nav.hrefFor(product)}
        aria-label={label}
        onClick={(e) => {
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
            e.preventDefault();
            nav.onOpen(product);
          }
        }}
      >
        {children}
      </a>
    );
  }
  return (
    <button type="button" className={className} aria-label={label} onClick={() => nav.onOpen(product)}>
      {children}
    </button>
  );
}

function CapsuleSurface({
  identity,
  language,
  image,
  preview,
  tagline,
  style,
  link,
  action,
  meta,
  portrait = false,
  muted = false,
}: {
  identity: Identity;
  language: string;
  image?: StorefrontSlot;
  preview?: CardPreview;
  tagline: string;
  style: CSSProperties;
  link?: ReactNode;
  action?: ReactNode;
  meta: ReactNode;
  portrait?: boolean;
  muted?: boolean;
}) {
  const cardPreview = useCardPreview(preview, language);
  return (
    <article
      {...cardPreview.events}
      className={'sf-card' + (portrait ? ' sf-portrait' : '') + (muted ? ' is-muted' : '')}
      style={style}
    >
      {link}
      <div className="sf-card-art">
        {image ? (
          <StoreImage
            slot={image}
            language={language}
            defaultLocale={identity.default_locale}
            sizes="(max-width: 680px) 94vw, (max-width: 960px) 48vw, 360px"
          />
        ) : (
          <div className="sf-art-fallback" aria-hidden="true" />
        )}
        {cardPreview.image}
      </div>
      <div className="sf-card-copy">
        <div className="sf-card-identity">
          <AppIcon product={identity} language={language} />
          <h3>{appName(identity, language)}</h3>
          {action && <div className="sf-card-action">{action}</div>}
        </div>
        <p>{tagline}</p>
        <div className="sf-meta">{meta}</div>
      </div>
    </article>
  );
}

export function CapsuleCard({
  product: p,
  preview,
  language,
  nav,
  genre,
  portrait = false,
  statusBadges,
  action,
  muted = false,
}: {
  product: StorefrontCard;
  preview?: CardPreview;
  language: string;
  nav: ProductNavigation;
  genre?: string;
  portrait?: boolean;
  statusBadges?: readonly CardStatusBadge[];
  action?: ReactNode;
  muted?: boolean;
}) {
  const title = appName(p, language);
  const badges = statusBadges ?? deriveCarrierBadges(p, language);
  return (
    <CapsuleSurface
      identity={p}
      preview={preview}
      language={language}
      image={(portrait ? p.media.capsule_portrait : undefined) ?? p.media.capsule_wide}
      style={artworkStyle(p)}
      portrait={portrait}
      muted={muted}
      tagline={
        storefrontText(p.taglines, language, p.default_locale) ||
        storefrontText(p.summaries, language, p.default_locale)
      }
      link={
        <ProductLink product={p} nav={nav} className="sf-card-link" label={title}>
          <span className="sf-sr">{title}</span>
        </ProductLink>
      }
      action={action}
      meta={
        <>
          {genre && <span className="sf-meta-genre">{genre}</span>}
          {badges.map((badge) => (
            <span key={badge.id} className="sf-carrier-pill" data-tone={badge.tone ?? 'muted'}>
              {badge.label}
            </span>
          ))}
          <OriginLabel product={p} language={language} />
        </>
      }
    />
  );
}

export function previewIdentity(preview: StorefrontPreview): Identity {
  const names = Object.fromEntries(
    Object.entries(preview.locales).map(([lang, entry]) => [lang, entry.display_name]),
  );
  return {
    media: preview.media,
    names,
    display_name: names[preview.default_locale] ?? '',
    default_locale: preview.default_locale,
  };
}

export function CapsulePreview({ preview, language }: { preview: StorefrontPreview; language: string }) {
  const taglines = Object.fromEntries(
    Object.entries(preview.locales).map(([lang, entry]) => [lang, entry.tagline]),
  );
  return (
    <CapsuleSurface
      identity={previewIdentity(preview)}
      preview={{ samples: preview.media.showcase }}
      language={language}
      image={preview.media.capsule_wide}
      style={{ '--sf-accent': preview.accent_color } as CSSProperties}
      tagline={storefrontText(taglines, language, preview.default_locale)}
      meta={isChinese(language) ? '本地预览' : 'Local preview'}
    />
  );
}

export function StorefrontOverview({ gallery, artwork, children }: {
  gallery?: ReactNode;
  artwork?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="sf-overview">
      <div className="sf-overview-grid">
        {gallery && <div className="sf-experience">{gallery}</div>}
        <div className="sf-summary">
          {artwork && <div className="sf-promo">{artwork}</div>}
          <div className="sf-summary-copy">{children}</div>
        </div>
      </div>
    </div>
  );
}

type StorefrontHighlights = StorefrontPreview['locales'][string]['highlights'];

export function StorefrontHighlightList({ items }: {
  items: readonly { id?: string; title: string; description: string }[];
}) {
  if (!items.length) return null;
  return (
    <dl className="sf-highlight-list">
      {items.map((item, index) => (
        <div key={item.id ?? index}>
          <dt>{item.title}</dt>
          <dd>{item.description}</dd>
        </div>
      ))}
    </dl>
  );
}

export function StorefrontIntroduction({ language, highlights = [], children }: {
  language: string;
  highlights?: StorefrontHighlights;
  children?: ReactNode;
}) {
  const notes = highlights.filter((item) => !item.showcase_id);
  if (!children && !notes.length) return null;
  const list = <StorefrontHighlightList items={notes} />;
  return (
    <section className="sf-introduction">
      {children}
      {children && notes.length > 0 ? (
        <details
          className="sf-intro-notes"
          onToggle={({ currentTarget }) => {
            if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' });
          }}
        >
          <summary>
            <ChevronRight size={16} aria-hidden="true" />
            {isChinese(language) ? '补充说明' : 'Additional details'}
          </summary>
          {list}
        </details>
      ) : list}
    </section>
  );
}

export type GallerySelection = [number, React.Dispatch<React.SetStateAction<number>>];

export function ExperienceGallery({
  posters,
  language,
  defaultLocale,
  highlights = [],
  selection,
  artwork,
  children,
}: {
  posters: StorefrontPoster[];
  language: string;
  defaultLocale: string;
  highlights?: StorefrontHighlights;
  selection?: GallerySelection;
  artwork?: ReactNode;
  children?: ReactNode;
}) {
  const zh = isChinese(language);
  const group = React.useId();
  const localSelection = useState(0);
  const [index, setIndex] = selection ?? localSelection;
  const [open, setOpen] = useState(false);
  const [failedThumbs, setFailedThumbs] = useState<Readonly<Record<string, boolean>>>({});
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const count = posters.length;
  const current = count > 0 ? Math.min(index, count - 1) : 0;
  const p = posters[current];

  useEffect(() => {
    if (!open || count <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setIndex((prev) => (Math.min(prev, count - 1) - 1 + count) % count);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setIndex((prev) => (Math.min(prev, count - 1) + 1) % count);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, count, setIndex]);

  if (!p) return null;

  const next = (dir: number, focus = false) => {
    const n = (current + dir + count) % count;
    setIndex(n);
    if (focus) tabs.current[n]?.focus();
  };

  function startSwipe(event: TouchEvent) {
    const finger = event.touches[0];
    touch.current = event.touches.length === 1 && finger ? { x: finger.clientX, y: finger.clientY } : null;
  }

  function endSwipe(event: TouchEvent) {
    const start = touch.current;
    touch.current = null;
    const finger = event.changedTouches[0];
    if (!start || !finger) return;
    const horizontal = finger.clientX - start.x;
    if (Math.abs(horizontal) > 46 && Math.abs(horizontal) > Math.abs(finger.clientY - start.y)) {
      next(horizontal < 0 ? 1 : -1);
    }
  }

  const title = storefrontText(p.title, language, defaultLocale);
  const caption = storefrontText(p.caption, language, defaultLocale);

  const position = `${String(current + 1).padStart(2, '0')} / ${String(count).padStart(2, '0')}`;
  const carrier = {
    desktop: zh ? '桌面版' : 'Desktop',
    'hosted-web': zh ? '网页版' : 'Web',
    bundled: zh ? '随 Nimi 预装' : 'Included with Nimi',
    all: zh ? '各版本' : 'All versions',
  }[p.target_carrier];
  const arrows = count > 1 && (
    <div className="sf-gallery-controls">
      <button type="button" aria-label={zh ? '上一张' : 'Previous image'} onClick={() => next(-1)}>
        <ChevronLeft size={20} aria-hidden="true" />
      </button>
      <button type="button" aria-label={zh ? '下一张' : 'Next image'} onClick={() => next(1)}>
        <ChevronRight size={20} aria-hidden="true" />
      </button>
    </div>
  );

  const gallery = (
    <section className="sf-gallery" aria-label={zh ? '体验展示' : 'Inside the experience'}>
      <div
        role={count > 1 ? 'tabpanel' : undefined}
        id={group + '-panel'}
        aria-labelledby={count > 1 ? group + '-tab-' + current : undefined}
        className="sf-stage"
        onTouchStart={startSwipe}
        onTouchEnd={endSwipe}
        onKeyDown={e => {
          if (count > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault();
            next(e.key === 'ArrowRight' ? 1 : -1);
          }
        }}
      >
        <StoreImage
          slot={p}
          language={language}
          defaultLocale={defaultLocale}
          sizes="(max-width: 680px) 94vw, 960px"
          priority
          contain
        />
        <button
          type="button"
          className="sf-stage-zoom-hit"
          aria-label={zh ? `放大查看：${title}` : `Enlarge: ${title}`}
          onClick={() => setOpen(true)}
        >
          <Maximize size={16} aria-hidden="true" />
        </button>
        {arrows}
      </div>
      {count > 1 && (
        <div role="tablist" aria-label={zh ? '选择图像' : 'Choose an image'} className="sf-thumbs">
          {posters.map((poster, i) => {
            const thumbAsset = storefrontImage(poster, language);
            const thumbUrl = thumbAsset.variants?.w480 ?? thumbAsset.url;
            const thumbFailed = Boolean(failedThumbs[thumbUrl]);
            return (
              <button
                type="button"
                key={poster.id}
                ref={(el) => {
                  tabs.current[i] = el;
                }}
                role="tab"
                id={group + '-tab-' + i}
                aria-selected={i === current}
                aria-controls={group + '-panel'}
                tabIndex={i === current ? 0 : -1}
                onClick={() => setIndex(i)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    next(e.key === 'ArrowRight' ? 1 : -1, true);
                  }
                  if (e.key === 'Home' || e.key === 'End') {
                    e.preventDefault();
                    const n = e.key === 'Home' ? 0 : count - 1;
                    setIndex(n);
                    tabs.current[n]?.focus();
                  }
                }}
              >
                {thumbFailed ? (
                  <span
                    className="sf-thumb-fallback"
                    role="img"
                    aria-label={zh ? '缩略图暂不可用' : 'Thumbnail unavailable'}
                  >
                    <ImageOff size={16} aria-hidden="true" />
                  </span>
                ) : (
                  <img
                    src={thumbUrl}
                    alt=""
                    loading="lazy"
                    crossOrigin={thumbUrl.startsWith('https://media.nimi.ai/') ? 'anonymous' : undefined}
                    onError={() => setFailedThumbs((prev) => ({ ...prev, [thumbUrl]: true }))}
                  />
                )}
                <span className="sf-sr">
                  {i + 1}. {storefrontText(poster.title, language, defaultLocale)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <StorefrontOverview gallery={gallery} artwork={artwork}>
      {children}
      <section className="sf-caption" aria-live="polite" aria-atomic="true">
        <div className="sf-caption-label">
          <GalleryHorizontalEnd size={15} aria-hidden="true" />
          {zh ? '当前画面' : 'Current image'}
          {count > 1 && <span>{position}</span>}
        </div>
        <div className="sf-caption-title">
          <h3>{title}</h3>
          <small>{carrier}{p.is_fictional_sample && (zh ? ' · 虚构示例' : ' · Fictional example')}</small>
        </div>
        <p>{caption}</p>
        <StorefrontHighlightList items={highlights.filter((item) => item.showcase_id === p.id)} />
      </section>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sf sf-lightbox" onClose={() => setOpen(false)}>
          <div className="sf-lightbox-inner">
            <header className="sf-lightbox-head">
              <DialogTitle>{title}</DialogTitle>
              <button
                type="button"
                className="sf-close"
                aria-label={zh ? '关闭大图' : 'Close full-size image'}
                onClick={() => setOpen(false)}
              >
                <X size={21} aria-hidden="true" />
              </button>
            </header>
            <div className="sf-full-image" onTouchStart={startSwipe} onTouchEnd={endSwipe}>
              <StoreImage
                slot={p}
                language={language}
                defaultLocale={defaultLocale}
                sizes="100vw"
                contain
                full
              />
              {arrows}
            </div>
            <div className="sf-lightbox-foot">
              <p>{caption}</p>
              {count > 1 && <span aria-live="polite">{position}</span>}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </StorefrontOverview>
  );
}

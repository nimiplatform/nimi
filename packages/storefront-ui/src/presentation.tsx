import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type TouchEvent } from 'react';
import { ArrowLeft, ArrowRight, Expand, ImageOff, RefreshCw, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@nimiplatform/kit/ui';
import { useDockIconFrame } from '@nimiplatform/kit/ui/icon-frame';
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
}: {
  slot: StorefrontSlot;
  language: string;
  defaultLocale?: string | null;
  sizes: string;
  priority?: boolean;
  contain?: boolean;
  full?: boolean;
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
      key={String(attempt)}
      src={resolvedUrl}
      srcSet={full ? undefined : candidates}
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
  tagline: string;
  style: CSSProperties;
  link?: ReactNode;
  action?: ReactNode;
  meta: ReactNode;
  portrait?: boolean;
  muted?: boolean;
}) {
  return (
    <article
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
  language,
  nav,
  genre,
  portrait = false,
  statusBadges,
  action,
  muted = false,
}: {
  product: StorefrontCard;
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

export function CapsulePreview({ preview, language }: { preview: StorefrontPreview; language: string }) {
  const names = Object.fromEntries(
    Object.entries(preview.locales).map(([lang, entry]) => [lang, entry.display_name]),
  );
  const taglines = Object.fromEntries(
    Object.entries(preview.locales).map(([lang, entry]) => [lang, entry.tagline]),
  );
  return (
    <CapsuleSurface
      identity={{
        media: preview.media,
        names,
        display_name: names[preview.default_locale] ?? '',
        default_locale: preview.default_locale,
      }}
      language={language}
      image={preview.media.capsule_wide}
      style={{ '--sf-accent': preview.accent_color } as CSSProperties}
      tagline={storefrontText(taglines, language, preview.default_locale)}
      meta={isChinese(language) ? '本地预览' : 'Local preview'}
    />
  );
}

export function ExperienceGallery({
  posters,
  language,
  defaultLocale,
  highlights = [],
}: {
  posters: StorefrontPoster[];
  language: string;
  defaultLocale: string;
  highlights?: { id: string; title: string; description: string; showcase_id?: string }[];
}) {
  const zh = isChinese(language);
  const group = useId();
  const [index, setIndex] = useState(0);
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
  }, [open, count]);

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

  const arrows = (full: boolean) => (
    <div className={'sf-gallery-controls' + (full ? ' is-full' : '')}>
      <button type="button" aria-label={zh ? '上一张' : 'Previous image'} onClick={() => next(-1)}>
        <ArrowLeft size={19} aria-hidden="true" />
      </button>
      <span aria-live="polite">
        {current + 1} / {count}
      </span>
      <button type="button" aria-label={zh ? '下一张' : 'Next image'} onClick={() => next(1)}>
        <ArrowRight size={19} aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <section className="sf-gallery" aria-label={zh ? '体验展示' : 'Inside the experience'}>
      <div className="sf-section-head">
        <h2>{zh ? '体验展示' : 'Inside the experience'}</h2>
        {arrows(false)}
      </div>
      <div
        role="tabpanel"
        id={group + '-panel'}
        aria-labelledby={group + '-tab-' + current}
        className="sf-stage"
        onTouchStart={startSwipe}
        onTouchEnd={endSwipe}
      >
        <button
          type="button"
          className="sf-stage-zoom-hit"
          aria-label={zh ? `放大查看：${title}` : `Enlarge: ${title}`}
          onClick={() => setOpen(true)}
        />
        <StoreImage
          slot={p}
          language={language}
          defaultLocale={defaultLocale}
          sizes="(max-width: 680px) 94vw, 960px"
          contain
        />
      </div>
      <div className="sf-caption">
        <div>
          <h3>{title}</h3>
          <p>{caption}</p>
          <small>
            {
              {
                desktop: zh ? '桌面版' : 'Desktop',
                'hosted-web': zh ? '网页版' : 'Web',
                bundled: zh ? '随 Nimi 预装' : 'Included with Nimi',
                all: zh ? '各版本' : 'All versions',
              }[p.target_carrier]
            }
            {p.is_fictional_sample && <span> · {zh ? '虚构示例' : 'Fictional example'}</span>}
          </small>
        </div>
        <button type="button" className="sf-action sf-secondary" onClick={() => setOpen(true)}>
          <Expand size={16} aria-hidden="true" />
          {zh ? '放大查看' : 'Enlarge'}
        </button>
      </div>
      {highlights
        .filter((h) => h.showcase_id === p.id)
        .map((h) => (
          <div className="sf-linked-highlight" key={h.id}>
            <h4>{h.title}</h4>
            <p>{h.description}</p>
          </div>
        ))}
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
              <span>
                {i + 1}. {storefrontText(poster.title, language, defaultLocale)}
              </span>
            </button>
          );
        })}
      </div>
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
            </div>
            <div className="sf-lightbox-foot">
              <p>{caption}</p>
              {arrows(true)}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

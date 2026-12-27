import React, { useCallback, useEffect, useRef, useState } from 'react';
import { sourceCopy } from './source-copy.js';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { DialogDescription, DialogTitle, OverlayShell } from '@nimiplatform/kit/ui';
import { ChevronLeft, ChevronRight, Expand, X } from 'lucide-react';
import type { MediaDeliveryDto } from '@nimiplatform/kit/core/sdk-contract';

export type SourceDetailVisualItem = {
  id: string;
  kind: string;
  purpose: string | null;
  label: string | null;
  delivery: MediaDeliveryDto | null;
  externalUrl: string | null;
  width: number | null;
  height: number | null;
};

const VISUAL_GALLERY_ORDER: Readonly<Record<string, number>> = {
  portrait: 0,
  scene_moment: 1,
  full_body_turnaround: 2,
  face_neutral: 3,
  referenceImage: 4,
};

type VisualAsset = {
  id: string;
  kind: string;
  purpose?: string | null;
  label?: string | null;
  delivery?: MediaDeliveryDto | null;
  externalUrl?: string | null;
  width?: number | null;
  height?: number | null;
};

export function characterGalleryItems(
  portrait: VisualAsset | null | undefined,
  referenceImages: readonly VisualAsset[],
  referenceImageUrls: readonly string[],
): SourceDetailVisualItem[] {
  const seen = new Set<string>();
  const items: SourceDetailVisualItem[] = [];
  for (const asset of [portrait, ...referenceImages]) {
    if (!asset || seen.has(asset.id) || (!asset.delivery && !asset.externalUrl)) continue;
    seen.add(asset.id);
    items.push({
      id: asset.id,
      kind: asset.kind,
      purpose: asset.purpose?.trim() || asset.kind,
      label: asset.label?.trim() || null,
      delivery: asset.delivery ?? null,
      externalUrl: asset.externalUrl ?? null,
      width: asset.width ?? null,
      height: asset.height ?? null,
    });
  }
  const externalReferences = new Set(referenceImageUrls);
  for (const item of items) {
    if (item.externalUrl) externalReferences.delete(item.externalUrl);
  }
  for (const externalUrl of externalReferences) {
    items.push({
      id: `external:${externalUrl}`,
      kind: 'referenceImage',
      purpose: 'referenceImage',
      label: null,
      delivery: null,
      externalUrl,
      width: null,
      height: null,
    });
  }
  return items.sort((left, right) => {
    const leftRank = VISUAL_GALLERY_ORDER[left.purpose ?? left.kind] ?? 10;
    const rightRank = VISUAL_GALLERY_ORDER[right.purpose ?? right.kind] ?? 10;
    return leftRank - rightRank;
  });
}



const SCROLL_EDGE_EPSILON_PX = 2;
const SCROLL_SNAP_REMAINDER_PX = 96;
const SCROLL_MIN_STEP_PX = 240;
const SCROLL_VIEWPORT_RATIO = 0.72;

function resolveVisualLabel(item: SourceDetailVisualItem, roles: Record<string, string>): string {
  const roleKey = item.purpose || item.kind;
  return Object.hasOwn(roles, roleKey) ? roles[roleKey]! : item.label || roleKey;
}

function visualAspectClass(item: SourceDetailVisualItem): string {
  const role = item.purpose || item.kind;
  if (role === 'full_body_turnaround') return 'aspect-[3/2]';
  if (role === 'face_neutral' || role === 'avatar') return 'aspect-square';
  if (item.width && item.height) {
    const ratio = item.width / item.height;
    if (ratio > 1.2) return 'aspect-[3/2]';
    if (ratio >= 0.85) return 'aspect-square';
  }
  return 'aspect-[2/3]';
}

export function CharacterVisualGallery({
  locale,
  characterName,
  items,
}: {
  locale: 'zh' | 'en';
  characterName: string;
  items: readonly SourceDetailVisualItem[];
}) {
  const copy = sourceCopy(locale);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [scrollState, setScrollState] = useState({ canScrollLeft: false, canScrollRight: false });
  const stripRef = useRef<HTMLDivElement | null>(null);
  const lastLightboxRef = useRef<{ item: SourceDetailVisualItem; index: number } | null>(null);
  const itemsKey = items.map((item) => item.id).join('|');

  const updateScrollState = useCallback(() => {
    const el = stripRef.current;
    if (!el) {
      setScrollState((prev) => (
        prev.canScrollLeft || prev.canScrollRight
          ? { canScrollLeft: false, canScrollRight: false }
          : prev
      ));
      return;
    }
    const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
    const canScrollLeft = el.scrollLeft > SCROLL_EDGE_EPSILON_PX;
    const canScrollRight = maxScrollLeft - el.scrollLeft > SCROLL_EDGE_EPSILON_PX;
    setScrollState((prev) => (
      prev.canScrollLeft === canScrollLeft && prev.canScrollRight === canScrollRight
        ? prev
        : { canScrollLeft, canScrollRight }
    ));
  }, []);

  useEffect(() => {
    setActiveIndex(null);
    const el = stripRef.current;
    if (el) {
      el.scrollLeft = 0;
    }
    updateScrollState();
  }, [characterName, itemsKey, updateScrollState]);

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    updateScrollState();
    const ownerWindow = el.ownerDocument?.defaultView;
    ownerWindow?.addEventListener('resize', updateScrollState);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updateScrollState);
      resizeObserver.observe(el);
      for (const child of Array.from(el.children)) {
        resizeObserver.observe(child);
      }
    }
    return () => {
      ownerWindow?.removeEventListener('resize', updateScrollState);
      resizeObserver?.disconnect();
    };
  }, [itemsKey, updateScrollState]);

  if (items.length === 0) return null;

  const activeItem = activeIndex !== null ? items[activeIndex] ?? null : null;
  if (activeItem && activeIndex !== null) {
    lastLightboxRef.current = { item: activeItem, index: activeIndex };
  }
  const renderedItem = activeItem ?? lastLightboxRef.current?.item ?? null;
  const renderedIndex = activeIndex ?? lastLightboxRef.current?.index ?? 0;
  const renderedLabel = renderedItem ? resolveVisualLabel(renderedItem, copy.galleryRole) : null;
  const move = (step: -1 | 1) => {
    setActiveIndex((current) => current === null ? null : (current + step + items.length) % items.length);
  };

  const scrollStrip = (direction: -1 | 1) => {
    const el = stripRef.current;
    if (!el) return;
    const step = Math.max(SCROLL_MIN_STEP_PX, Math.round(el.clientWidth * SCROLL_VIEWPORT_RATIO));
    const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
    let nextLeft: number;
    if (direction === 1) {
      const candidate = el.scrollLeft + step;
      nextLeft = maxScrollLeft - candidate < SCROLL_SNAP_REMAINDER_PX
        ? maxScrollLeft
        : Math.min(maxScrollLeft, candidate);
    } else {
      const candidate = el.scrollLeft - step;
      nextLeft = candidate < SCROLL_SNAP_REMAINDER_PX
        ? 0
        : Math.max(0, candidate);
    }
    const ownerDoc = el.ownerDocument;
    const ownerWin = ownerDoc?.defaultView;
    const reducedMotion =
      ownerDoc?.documentElement?.dataset?.nimiReducedMotion === 'true'
      || Boolean(ownerWin?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    el.scrollTo({ left: nextLeft, behavior: reducedMotion ? 'auto' : 'smooth' });
  };

  return (
    <section
      data-testid="world-character-visual-gallery"
      className="mt-6 border-t border-[var(--nimi-border-subtle)] pt-6"
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-lg font-semibold text-[var(--nimi-text-primary)]">
            {copy.galleryTitle}
          </h2>
          <span className="text-xs font-medium text-[var(--nimi-text-muted)]">
            {copy.galleryCount(items.length)}
          </span>
        </div>
      </div>

      <div className="relative mt-3.5">
        <div
          ref={stripRef}
          data-testid="world-character-gallery-strip"
          onScroll={updateScrollState}
          className="char-gallery-strip flex items-stretch gap-3.5 overflow-x-auto py-1"
        >
          {items.map((item, index) => {
            const label = resolveVisualLabel(item, copy.galleryRole);
            const purpose = item.delivery?.images.some((set) => set.purpose === 'detail')
              ? 'detail'
              : item.delivery?.images.some((set) => set.purpose === 'hero')
                ? 'hero'
                : 'avatar';
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`world-character-gallery-item-${item.purpose ?? item.kind}`}
                aria-label={copy.galleryOpenImage(label)}
                onClick={() => setActiveIndex(index)}
                className={`group relative h-[280px] shrink-0 overflow-hidden rounded-2xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] text-left shadow-xs transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:shadow-md active:scale-[0.985] motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--nimi-focus-ring-color)] sm:h-[310px] ${visualAspectClass(item)}`}
              >
                <MediaImage
                  delivery={item.delivery}
                  externalUrl={item.externalUrl}
                  purpose={purpose}
                  sizes="(min-width: 1024px) 480px, 80vw"
                  alt={`${characterName} · ${label}`}
                  className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02] motion-reduce:transform-none motion-reduce:transition-none"
                />
                <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/72 via-black/28 to-transparent px-3 pb-2.5 pt-8">
                  <span className="truncate text-xs font-semibold text-white [text-shadow:0_1px_6px_rgba(0,0,0,0.65)]">
                    {label}
                  </span>
                  <Expand
                    aria-hidden
                    className="h-3.5 w-3.5 shrink-0 text-white/85 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                  />
                </span>
              </button>
            );
          })}
        </div>

        {scrollState.canScrollLeft ? (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-1 left-0 z-10 w-16 bg-gradient-to-r from-[var(--nimi-surface-card)] via-[color-mix(in_srgb,var(--nimi-surface-card)_55%,transparent)] to-transparent"
            />
            <button
              type="button"
              data-testid="world-character-gallery-scroll-left"
              aria-label={copy.galleryScrollPrev}
              onClick={() => scrollStrip(-1)}
              className="absolute left-3 top-1/2 z-20 inline-flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-[var(--nimi-surface-card)] text-[var(--nimi-text-primary)] ring-1 ring-[var(--nimi-border-subtle)] shadow-[var(--nimi-elevation-floating)] transition-[background-color,transform] duration-150 hover:bg-[var(--nimi-surface-active)] hover:scale-105 active:scale-95 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden />
            </button>
          </>
        ) : null}

        {scrollState.canScrollRight ? (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-1 right-0 z-10 w-16 bg-gradient-to-l from-[var(--nimi-surface-card)] via-[color-mix(in_srgb,var(--nimi-surface-card)_55%,transparent)] to-transparent"
            />
            <button
              type="button"
              data-testid="world-character-gallery-scroll-right"
              aria-label={copy.galleryScrollNext}
              onClick={() => scrollStrip(1)}
              className="absolute right-3 top-1/2 z-20 inline-flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-[var(--nimi-surface-card)] text-[var(--nimi-text-primary)] ring-1 ring-[var(--nimi-border-subtle)] shadow-[var(--nimi-elevation-floating)] transition-[background-color,transform] duration-150 hover:bg-[var(--nimi-surface-active)] hover:scale-105 active:scale-95 motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
            >
              <ChevronRight className="h-5 w-5" aria-hidden />
            </button>
          </>
        ) : null}
      </div>

      <OverlayShell
        open={activeItem !== null}
        onClose={() => setActiveIndex(null)}
        showCloseButton={false}
        data-testid="world-character-gallery-lightbox"
        className="bg-black/88"
        panelClassName="w-max max-w-[calc(100vw-3rem)] border-0 bg-transparent shadow-none"
        contentClassName="p-0"
      >
        {renderedItem ? (
          <div
            onKeyDown={(event) => {
              if (items.length < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
              event.preventDefault();
              move(event.key === 'ArrowLeft' ? -1 : 1);
            }}
            className="flex max-h-[90vh] flex-col items-center gap-3"
          >
            <div className="flex w-full items-center justify-between gap-4 text-white">
              <div className="flex items-baseline gap-2.5">
                <DialogTitle className="flex items-baseline gap-2.5">
                  <span className="text-sm font-semibold">{characterName}</span>
                  <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-medium text-white/90">
                    {renderedLabel}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs text-white/65 tabular-nums">
                  {renderedIndex + 1} / {items.length}
                </DialogDescription>
              </div>
              <button
                type="button"
                data-testid="world-character-gallery-lightbox-close"
                aria-label={copy.galleryClose}
                onClick={() => setActiveIndex(null)}
                className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition-[background-color,transform] hover:bg-white/25 active:scale-[0.95] motion-reduce:transform-none focus-visible:outline-2 focus-visible:outline-white"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            <div className="relative flex items-center justify-center">
              {items.length > 1 ? (
                <button
                  type="button"
                  data-testid="world-character-gallery-lightbox-prev"
                  aria-label={copy.galleryPrev}
                  onClick={() => move(-1)}
                  className="mr-3 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition-[background-color,transform] hover:bg-white/25 active:scale-[0.95] motion-reduce:transform-none focus-visible:outline-2 focus-visible:outline-white"
                >
                  <ChevronLeft className="h-5 w-5" aria-hidden />
                </button>
              ) : null}

              <div className="flex items-center justify-center overflow-hidden rounded-2xl shadow-2xl">
                <MediaImage
                  delivery={renderedItem.delivery}
                  externalUrl={renderedItem.externalUrl}
                  purpose={
                    renderedItem.delivery?.images.some((set) => set.purpose === 'hero')
                      ? 'hero'
                      : renderedItem.delivery?.images.some((set) => set.purpose === 'detail')
                        ? 'detail'
                        : 'avatar'
                  }
                  sizes="85vw"
                  width={renderedItem.width ?? undefined}
                  height={renderedItem.height ?? undefined}
                  loading="eager"
                  alt={`${characterName} · ${renderedLabel}`}
                  className="h-auto max-h-[78vh] w-auto max-w-[82vw] rounded-2xl object-contain"
                />
              </div>

              {items.length > 1 ? (
                <button
                  type="button"
                  data-testid="world-character-gallery-lightbox-next"
                  aria-label={copy.galleryNext}
                  onClick={() => move(1)}
                  className="ml-3 inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition-[background-color,transform] hover:bg-white/25 active:scale-[0.95] motion-reduce:transform-none focus-visible:outline-2 focus-visible:outline-white"
                >
                  <ChevronRight className="h-5 w-5" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </OverlayShell>
    </section>
  );
}

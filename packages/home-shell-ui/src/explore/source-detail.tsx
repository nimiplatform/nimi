import * as React from 'react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CharacterProfileText } from './source-profile.js';
import { useSourceVoice, type SourceVoiceSample } from './source-voice.js';
import { MediaAvatar, MediaImage } from '@nimiplatform/kit/features/media';
import type { MediaDeliveryDto } from '@nimiplatform/kit/core/sdk-contract';
import { ChevronRight, Globe } from 'lucide-react';
import { ExploreLink, type ExploreTarget } from './presentation.js';
import { exploreImagePurpose } from './catalog-model.js';
import { exploreCopy } from './copy.js';

export function ExploreSourceDetail({
  locale, compact, displayName, heroRole, heroTraits, avatarMedia, avatarUrl, bannerMedia, bannerUrl, world,
  actions, stickyActions, voiceSample, gallery, profile, dossier,
}: {
  locale: 'zh' | 'en';
  compact?: boolean;
  displayName: string;
  heroRole?: string | null;
  heroTraits: readonly string[];
  avatarMedia?: MediaDeliveryDto | null;
  avatarUrl?: string | null;
  bannerMedia?: MediaDeliveryDto | null;
  bannerUrl?: string | null;
  world?: { name: string; target: ExploreTarget };
  actions: ReactNode;
  stickyActions?: ReactNode;
  voiceSample?: SourceVoiceSample | null;
  gallery?: ReactNode;
  profile?: ReactNode;
  dossier?: ReactNode;
}) {
  const voice = useSourceVoice(locale, voiceSample);
  // Reveal a compact sticky header once the hero action bar scrolls above the
  // ScrollArea viewport top edge. Comparing directly against the ScrollArea
  // viewport avoids the dead zone created by desktop titlebar chrome above the
  // scroll container when IntersectionObserver defaults to the window viewport.
  const heroHeaderRef = useRef<HTMLDivElement | null>(null);
  const heroSentinelRef = useRef<HTMLDivElement | null>(null);
  const [stickyVisible, setStickyVisible] = useState(false);
  useEffect(() => {
    if (compact) {
      setStickyVisible(false);
      return;
    }
    const sentinel = heroSentinelRef.current;
    const viewport = sentinel?.closest('.home-stage-scroll-viewport');
    if (!viewport || !sentinel) return;

    const updateStickyVisibility = () => {
      const viewportRect = viewport.getBoundingClientRect();
      if (viewportRect.height <= 0) {
        setStickyVisible(false);
        return;
      }
      const sentinelRect = sentinel.getBoundingClientRect();
      const nextVisible = sentinelRect.bottom <= viewportRect.top;
      setStickyVisible((prev) => (prev === nextVisible ? prev : nextVisible));
    };

    updateStickyVisibility();
    viewport.addEventListener('scroll', updateStickyVisibility, { passive: true });
    const ownerWindow = viewport.ownerDocument?.defaultView;
    ownerWindow?.addEventListener('resize', updateStickyVisibility);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updateStickyVisibility);
      resizeObserver.observe(viewport);
      if (heroHeaderRef.current) {
        resizeObserver.observe(heroHeaderRef.current);
      }
    }

    return () => {
      viewport.removeEventListener('scroll', updateStickyVisibility);
      ownerWindow?.removeEventListener('resize', updateStickyVisibility);
      resizeObserver?.disconnect();
    };
  }, [compact, displayName]);

  return (
    <>
      {voice.audio}
      {!compact && stickyVisible ? (
        <div className="sticky top-0 z-20 h-0 overflow-visible">
          <div
            data-testid="world-character-sticky-bar"
            className="-mx-6 border-b border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-surface-card)_96%,transparent)]"
          >
            <div className="flex items-center justify-between gap-4 px-6 py-2.5">
              <div className="flex min-w-0 items-center gap-3">
                <MediaAvatar externalUrl={avatarUrl} delivery={avatarMedia} alt={displayName} seed={displayName}
                  shape="rounded" tone="neutral" className="h-7 w-7 shrink-0 rounded-[var(--nimi-radius-sm)]"
                  fallbackClassName="bg-[var(--nimi-surface-panel)] text-xs font-semibold text-[var(--nimi-text-primary)]" />
                <div className="flex min-w-0 items-baseline gap-2.5">
                  <p className="truncate text-sm font-semibold text-[var(--nimi-text-primary)]">{displayName}</p>
                  {heroRole ? <p className="hidden truncate text-xs text-[var(--nimi-text-muted)] sm:block">{heroRole}</p> : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {voice.control(true)}
                {stickyActions}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <section data-testid="world-character-overview-section" data-nimi-density="expressive" className="min-w-0">
        <div className="w-full">
          <div
            data-testid="world-character-hero-banner"
            className={`relative w-full overflow-hidden rounded-[var(--nimi-radius-lg)] bg-[var(--nimi-surface-panel)] ring-1 ring-inset ring-black/[0.06] ${compact ? 'h-[176px]' : 'h-[240px] max-[720px]:h-[176px]'}`}
          >
            {bannerMedia || bannerUrl ? (
              <>
                <MediaImage
                  delivery={bannerMedia}
                  externalUrl={bannerUrl}
                  purpose={exploreImagePurpose(bannerMedia, 'hero')}
                  sizes="auto, 1040px"
                  loading="eager"
                  fetchPriority="high"
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover object-[center_22%]"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/24 to-transparent"
                />
              </>
            ) : null}
            {world ? (
              <ExploreLink
                data-testid="world-character-world-pill"
                target={world.target}
                className="absolute right-4 top-4 z-10 inline-flex max-w-[min(360px,68%)] items-center gap-1.5 rounded-[10px] bg-black/62 px-3 py-1.5 text-white transition-[background-color,transform] hover:bg-black/78 active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
              >
                <Globe aria-hidden className="h-3.5 w-3.5 shrink-0 text-white/75" />
                <span className="shrink-0 text-xs text-white/75">{exploreCopy(locale).worldPill}</span>
                <span className="min-w-0 truncate text-xs font-medium text-white">{world.name}</span>
                <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-white/75" />
              </ExploreLink>
            ) : null}
          </div>
        </div>

        <div className="pb-10">
          <div ref={heroHeaderRef} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-6 gap-y-4 max-[760px]:grid-cols-[auto_minmax(0,1fr)] ${compact ? 'pl-6 max-[720px]:pl-5' : 'pl-8 max-[720px]:pl-5'}`}>
            <div
              data-testid="world-character-hero-avatar"
              className={`char-hero-avatar relative shrink-0 overflow-hidden rounded-[var(--nimi-radius-lg)] bg-[var(--nimi-surface-card)] ${compact ? '-mt-12 h-24 w-24' : '-mt-16 h-32 w-32 max-[720px]:-mt-10 max-[720px]:h-22 max-[720px]:w-22'}`}
            >
              <MediaAvatar externalUrl={avatarUrl} delivery={avatarMedia} alt={displayName} seed={displayName}
                shape="rounded" tone="neutral" className="h-full w-full rounded-[var(--nimi-radius-lg)]"
                fallbackClassName="char-display-serif bg-[var(--nimi-surface-panel)] text-3xl text-[var(--nimi-text-primary)]" />
            </div>

            <div className="min-w-0 pt-4 max-[760px]:pt-2">
              <div data-testid="world-character-hero-title-row" className="flex flex-wrap items-center gap-3">
                <h1 className={`char-display-serif break-words leading-[1.2] text-[var(--nimi-text-primary)] ${compact ? 'text-[1.75rem]' : 'text-[2.25rem] max-[720px]:text-[1.75rem]'}`}>
                  {displayName}
                </h1>
                {voice.control()}
              </div>

              {heroRole ? (
                <p data-testid="world-character-hero-role" className="mt-1.5 max-w-[58ch] text-[0.9375rem] font-medium leading-6 text-[var(--nimi-text-primary)]">
                  {heroRole}
                </p>
              ) : null}

              {heroTraits.length ? (
                <p data-testid="world-character-hero-traits" className="mt-1 text-[0.8125rem] leading-5 text-[var(--nimi-text-muted)]">
                  {heroTraits.join(' · ')}
                </p>
              ) : null}

              {voice.status}
            </div>

            <div className="pt-4 max-[760px]:col-span-full max-[760px]:pt-1">
              {actions}
            </div>
          </div>

          <div ref={heroSentinelRef} data-testid="world-character-hero-sentinel" aria-hidden="true" className="h-px w-full" />

          {gallery}
          {profile || dossier ? (
            <div
              data-testid="world-character-overview-columns"
              className="mt-10"
            >
              <div
                data-testid="world-character-reading-columns"
                className={`grid items-start gap-10 ${profile && dossier ? '@min-[820px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]' : 'max-w-[680px]'}`}
              >
                {profile ? (
                  <div data-testid="world-character-stage-column" className="grid min-w-0 content-start gap-10">
                    {profile}
                  </div>
                ) : null}

                {dossier ? (
                  <aside
                    data-testid="world-character-dossier-column"
                    className="grid min-w-0 content-start gap-6 rounded-[var(--nimi-radius-lg)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-6 sm:p-7"
                  >
                    {dossier}
                  </aside>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}

export function ExploreSourceAbout({ locale, name, introduction, disposition }: {
  locale: 'en' | 'zh';
  name: string;
  introduction?: string | null;
  disposition?: string | null;
}) {
  if (!introduction && !disposition) return null;
  return (
    <section data-testid="world-character-about-section" className="min-w-0 max-w-[58ch]">
      <h2 className="text-lg font-semibold tracking-[-0.01em] text-[var(--nimi-text-primary)]">
        {locale === 'zh' ? '关于' + name : 'About ' + name}
      </h2>
      <div className="mt-4 grid gap-5">
        {introduction && <CharacterProfileText locale={locale} testId="character-introduction" text={introduction} lines={5} />}
        {disposition ? (
          <div className={introduction ? 'border-t border-[var(--nimi-border-subtle)]/75 pt-4' : ''}>
            <h3 className="text-sm font-semibold tracking-[-0.01em] text-[var(--nimi-text-primary)]">
              {locale === 'zh' ? '性格特点' : 'Personality'}
            </h3>
            <CharacterProfileText locale={locale} testId="character-disposition" text={disposition} className="mt-2" />
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function ExploreSourceLifeEvents({ locale, lifeEvents }: {
  locale: 'en' | 'zh';
  lifeEvents: readonly { id: string; title: string; summary?: string | null; timeLabel?: string | null }[];
}) {
  if (!lifeEvents.length) return null;
  return (
    <section data-testid="character-life-events" className="min-w-0 max-w-[58ch]">
      <h2 className="text-lg font-semibold tracking-[-0.01em] text-[var(--nimi-text-primary)]">
        {locale === 'zh' ? '生平' : 'Life events'}
      </h2>
      <ol role="list" className="relative mt-5 space-y-6 before:absolute before:bottom-2 before:left-[3px] before:top-2.5 before:w-px before:bg-[var(--nimi-border-subtle)]">
        {lifeEvents.map((event) => {
          const title = event.title;
          const summary = event.summary;
          return (
            <li key={event.id} className="relative min-w-0 pl-6">
              <span
                aria-hidden="true"
                className="absolute left-0 top-[8px] h-[7px] w-[7px] rounded-full bg-[color-mix(in_srgb,var(--nimi-text-muted)_65%,transparent)] ring-4 ring-[var(--nimi-surface-card)]"
              />
              <div className="min-w-0">
                {event.timeLabel ? (
                  <p className="mb-0.5 text-xs font-medium tabular-nums text-[var(--nimi-text-muted)]">
                    {event.timeLabel}
                  </p>
                ) : null}
                <p className="break-words text-[0.9375rem] font-semibold leading-snug text-[var(--nimi-text-primary)]">{title}</p>
              </div>
              {summary && summary !== title ? (
                <CharacterProfileText locale={locale} text={summary} className="mt-1.5"
                  textClassName="text-[0.90625rem] leading-[1.78] text-[var(--nimi-text-secondary)]" />
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

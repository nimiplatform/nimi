import * as React from 'react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MediaImage } from '@nimiplatform/kit/features/media';
import type { MediaDeliveryDto } from '@nimiplatform/kit/core/sdk-contract';
import { ArrowRight, Bookmark, BookOpen, MapPin, UsersRound } from 'lucide-react';
import { Button, EmptyState, IconButton, NimiText, Tooltip } from '@nimiplatform/kit/ui';
import { ExploreSearchInput } from './header.js';
import { ExploreLink, type ExploreTarget } from './presentation.js';
import { exploreImagePurpose } from './catalog-model.js';
import { exploreCopy } from './copy.js';
import type { WorldAtlasTopic } from './world-atlas.js';

// Keep authored clauses together when they fit. CSS still wraps a clause
// longer than its container, so arbitrary titles need no inserted line breaks.
export function worldTitlePhrases(text: string): string[] {
  return text.match(/[^，。；：！？、,;:!?\n]*[，。；：！？、,;:!?\n]+[”’」』）】]*|[^，。；：！？、,;:!?\n]+/gu) ?? [];
}

// The homepage lead never cuts mid-paragraph: it shows the first paragraph in
// full and leaves the rest to the reader opened by the continue button.
export function worldSummaryLead(summary: string): string {
  const text = summary.trim();
  const breakIndex = text.search(/\n\s*\n/);
  return breakIndex > 0 ? text.slice(0, breakIndex).trimEnd() : text;
}


const ISO_DATE_TIME_LABEL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function worldTimeDisplay(
  time: { mode: 'static'; label: string | null } | { mode: 'wallClockAnchored'; currentLabel: string },
  locale: 'zh' | 'en',
  era?: string | null,
) {
  const label = (time.mode === 'static' ? time.label : time.currentLabel)?.trim();
  if (!label || label === '进入时刻') return era?.trim() || null;
  if (time.mode === 'static' || !ISO_DATE_TIME_LABEL.test(label)) return label;
  const date = new Date(label);
  if (Number.isNaN(date.getTime())) return label;
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function WorldFollowButton({
  locale,
  followed,
  overlay,
  onToggle,
}: {
  locale: 'zh' | 'en';
  followed: boolean;
  overlay: boolean;
  onToggle: () => void;
}) {
  const prevFollowedRef = useRef(followed);
  const [motionState, setMotionState] = useState<'idle' | 'collect' | 'uncollect'>('idle');

  useEffect(() => {
    if (prevFollowedRef.current === followed) return;
    prevFollowedRef.current = followed;
    setMotionState(followed ? 'collect' : 'uncollect');
    const timer = window.setTimeout(() => setMotionState('idle'), 420);
    return () => window.clearTimeout(timer);
  }, [followed]);

  const label = followed
    ? (locale === 'zh' ? '取消收藏' : 'Remove from favorites')
    : (locale === 'zh' ? '收藏世界' : 'Add to favorites');
  const overlayGlassClass = overlay
    ? 'world-hero-bookmark--overlay nimi-material-glass-thin backdrop-blur-[var(--nimi-backdrop-blur-thin)] backdrop-saturate-[var(--nimi-backdrop-saturate)] absolute top-3 right-3 z-10 h-9 w-9 min-h-9'
    : 'world-hero-bookmark--surface relative h-[38px] w-[38px] min-h-[38px]';

  return (
    <Tooltip content={label} placement={overlay ? 'left' : 'top'}>
      <IconButton
        tone="secondary"
        size="sm"
        className={`world-hero-bookmark rounded-full active:scale-[0.92] motion-reduce:transform-none ${overlayGlassClass}`}
        icon={<Bookmark size={17} strokeWidth={1.85} fill="currentColor" className="world-hero-bookmark__icon" aria-hidden />}
        aria-pressed={followed}
        aria-label={label}
        data-nimi-material={overlay ? 'glass-thin' : undefined}
        data-followed={followed ? 'true' : 'false'}
        data-bookmark-motion={motionState}
        onClick={onToggle}
        data-testid="world-detail-follow-world"
      />
    </Tooltip>
  );
}

type Overview = {
  name: string;
  genre?: string | null;
  topicIds?: readonly string[] | null;
  tagline?: string | null;
  motto?: string | null;
  bannerMedia?: MediaDeliveryDto | null;
  bannerUrl?: string | null;
};

export function ExploreWorldDetail({ world, locale, topics, metaLine, peopleTotal, sceneTotal, summary, onReadWorld, follow, notice, people, children }: {
  world: Overview;
  locale: 'zh' | 'en';
  topics?: readonly WorldAtlasTopic[];
  metaLine?: string | null;
  peopleTotal: number;
  sceneTotal: number;
  summary: string;
  onReadWorld?: () => void;
  follow?: { followed: boolean; onToggle: () => void };
  notice?: ReactNode;
  people: ReactNode;
  children?: ReactNode;
}) {
  const copy = exploreCopy(locale);
  const [bannerFailed, setBannerFailed] = useState(false);
  const category = (world.topicIds ?? []).flatMap(id => {
    const topic = topics?.find(item => item.id === id);
    return topic ? [locale === 'zh' ? topic.title : topic.titleEn] : [];
  }).join(' · ') || world.genre;
  const summaryLead = worldSummaryLead(summary);
  const hasReading = Boolean(onReadWorld);
  const heroCaption = [world.motto, world.tagline]
    .map((value) => value?.trim() ?? '')
    .find((value) => value && value !== summary.trim()) || null;
  const showBanner = Boolean((world.bannerMedia || world.bannerUrl) && !bannerFailed);
  const followButton = follow ? <WorldFollowButton {...follow} locale={locale} overlay={showBanner} /> : null;
  return (
    <article className="world-detail-content @container w-full space-y-10" data-nimi-density="regular" data-testid="world-detail-discovery">
      <section data-testid="world-detail-overview" className={showBanner ? 'grid items-center gap-6 @min-[920px]:grid-cols-[minmax(0,3fr)_minmax(0,7fr)] @min-[920px]:gap-10' : 'max-w-[720px]'}>
        <div className="order-2 space-y-4 @min-[920px]:order-1" data-nimi-density="expressive">
          {category ? <NimiText role="overline" className="tracking-[0.24em]" data-testid="world-detail-category">{category}</NimiText> : null}
          <NimiText role="hero-title" className="world-detail-title" title={world.name}>{worldTitlePhrases(world.name).map((phrase, index) => <span key={index} className="world-title-phrase">{phrase}</span>)}</NimiText>
          {metaLine ? <NimiText role="caption" className="line-clamp-1 text-[var(--nimi-text-secondary)]" data-testid="world-detail-meta-line">{metaLine}</NimiText> : null}
          {summaryLead ? <NimiText role="body" className="whitespace-pre-wrap break-words" data-testid="world-detail-summary">{summaryLead}</NimiText> : null}
          {peopleTotal > 0 || sceneTotal > 0 ? (
            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs font-medium text-[var(--nimi-text-secondary)]" data-testid="world-detail-stats">
              {peopleTotal > 0 ? <span className="inline-flex items-center gap-1.5"><UsersRound size={14} aria-hidden />{copy.peopleCount(peopleTotal)}</span> : null}
              {sceneTotal > 0 ? <span className="inline-flex items-center gap-1.5"><MapPin size={14} aria-hidden />{sceneTotal} {copy.scenes}</span> : null}
            </div>
          ) : null}
          {hasReading ? (
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <Button
                tone="secondary"
                size="sm"
                leadingIcon={<BookOpen size={15} strokeWidth={1.85} className="world-hero-read-cta__book" aria-hidden />}
                trailingIcon={<ArrowRight size={14} strokeWidth={1.9} className="world-hero-read-cta__arrow" aria-hidden />}
                onClick={onReadWorld}
                className="world-hero-read-cta min-h-[38px] rounded-full px-[18px] text-[13.5px] font-medium tracking-[0.01em] active:scale-[0.97] motion-reduce:transform-none"
                data-testid="world-detail-hero-read"
                data-view-key="reader-hero"
              >
                {copy.readWorld}
              </Button>
              {!showBanner && follow ? followButton : null}
            </div>
          ) : !showBanner && follow ? (
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">{followButton}</div>
          ) : null}
        </div>
        {showBanner ? (
          <div className="relative order-1 overflow-hidden rounded-[14px] bg-[color-mix(in_srgb,var(--nimi-surface-panel)_88%,var(--nimi-action-primary-bg)_12%)] @min-[920px]:order-2" data-testid="world-detail-banner-frame">
            <MediaImage delivery={world.bannerMedia} externalUrl={world.bannerUrl} purpose={exploreImagePurpose(world.bannerMedia, 'hero')} sizes="auto, 960px" loading="eager" fetchPriority="high" alt="" className="block h-auto w-full rounded-[14px]" onUnavailable={() => setBannerFailed(true)} data-testid="world-detail-banner" />
            {followButton}
            {heroCaption ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-end bg-gradient-to-t from-black/65 via-black/25 to-transparent px-4 pb-3 pt-10">
                <NimiText as="span" role="caption" className="line-clamp-1 max-w-[75%] text-right text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.65)]" title={heroCaption}>{heroCaption}</NimiText>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
      {notice}
      {people}
      {children}
    </article>
  );
}

type Artwork = { externalUrl?: string | null; delivery?: MediaDeliveryDto | null };
type ExploreWorldPerson = {
  name: string;
  sourceRef: { kind: string; id: string };
  ageDescription?: string | null;
  role?: string | null;
  faction?: string | null;
  bio: string;
  avatarUrl?: string | null;
  avatarMedia?: MediaDeliveryDto | null;
  portraitUrl?: string | null;
  mediaAssets?: { portrait?: Artwork | null; avatar?: Artwork | null } | null;
};

const PEOPLE_GALLERY_GRID = 'grid grid-cols-2 gap-5 @min-[640px]:grid-cols-3 @min-[920px]:grid-cols-4';

export function ExploreWorldPeople<T extends ExploreWorldPerson>({ locale, characters, total, query, onQueryChange, target, voice, notice, empty, footer }: {
  locale: 'zh' | 'en';
  characters: readonly T[];
  total?: number;
  query: string;
  onQueryChange: (query: string) => void;
  target: (character: T) => ExploreTarget;
  voice?: (character: T) => ReactNode;
  notice?: ReactNode;
  empty?: ReactNode;
  footer?: ReactNode;
}) {
  const copy = exploreCopy(locale);
  const emptyTitle = query.trim()
    ? locale === 'zh' ? '没有找到匹配的人物' : 'No characters match this search'
    : locale === 'zh' ? '这个世界还没有公开人物' : 'No public characters in this world yet';
  const showSearch = Boolean(query.trim()) || (total ?? characters.length) > 5;
  return (
    <section id="world-detail-characters" data-testid="world-detail-characters" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <NimiText role="section-title">{copy.people}</NimiText>
          {total !== undefined ? <NimiText role="caption">{copy.peopleCount(total)}</NimiText> : null}
        </div>
        {showSearch ? (
          <ExploreSearchInput value={query} onChange={onQueryChange} label={copy.searchPeople}
            clearLabel={copy.clearSearch} className="w-full sm:w-64" />
        ) : null}
      </div>
      {notice}
      {characters.length ? (
        <div className={PEOPLE_GALLERY_GRID}>
          {characters.map((character) => {
            const hasPortrait = Boolean(character.portraitUrl || character.mediaAssets?.portrait?.externalUrl || character.mediaAssets?.portrait?.delivery);
            const image = hasPortrait
              ? (character.portraitUrl || character.mediaAssets?.portrait?.externalUrl || null)
              : (character.avatarUrl || character.mediaAssets?.avatar?.externalUrl || null);
            const delivery = hasPortrait
              ? (character.mediaAssets?.portrait?.delivery ?? null)
              : (character.avatarMedia ?? null);
            // Gallery artwork needs display-sized renditions, even when authored in the avatar slot.
            const imagePurpose = exploreImagePurpose(delivery, 'detail');
            const age = character.ageDescription?.trim() || '';
            const role = character.role?.trim() || '';
            const faction = character.faction?.trim() || '';
            const identity = [
              age && (age.length <= 10 || (!role && !faction)) ? age : '',
              role,
              faction,
            ].filter((value): value is string => Boolean(value));
            const bio = character.bio.trim();
            const voiceButton = voice?.(character);
            return (
              <article
                key={`${character.sourceRef.kind}:${character.sourceRef.id}`}
                className="group relative flex min-w-0 flex-col items-start text-left"
                data-testid="world-person-card"
              >
                <div className="relative w-full">
                  <ExploreLink
                    data-view-key={`person:${character.sourceRef.kind}:${character.sourceRef.id}`}
                    target={target(character)}
                    aria-label={copy.viewNamedCharacter(character.name)}
                    className="flex w-full min-w-0 flex-col items-start text-left focus-visible:rounded-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
                  >
                    <div className="aspect-[3/4] w-full overflow-hidden rounded-[12px] bg-[color-mix(in_srgb,var(--nimi-surface-panel)_88%,var(--nimi-action-primary-bg)_12%)]">
                      <MediaImage delivery={delivery} externalUrl={image} purpose={imagePurpose} sizes="auto, 220px" alt={character.name} className={`block h-full w-full object-cover text-2xl transition-transform duration-300 group-hover:scale-[1.03] motion-reduce:transform-none motion-reduce:transition-none ${hasPortrait ? 'object-top' : 'object-[center_20%]'}`} />
                    </div>
                    <div className="relative z-10 -mt-2 w-full rounded-[12px] bg-[color-mix(in_srgb,var(--nimi-surface-panel)_97%,transparent)] p-3.5 transition-colors duration-200 group-hover:bg-[var(--nimi-surface-panel)]">
                      <div className="flex w-full items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <NimiText as="span" role="card-title" className="line-clamp-1 break-words text-[17px] font-semibold leading-6 tracking-normal" title={character.name}>{character.name}</NimiText>
                          {identity.length ? <NimiText as="span" role="caption" className="mt-1 line-clamp-1 w-full break-words font-normal leading-5 tracking-[0.01em] text-[var(--nimi-text-secondary)]" title={identity.join(' | ')} data-testid="world-person-meta">{identity.join(' | ')}</NimiText> : null}
                        </div>
                        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center text-[var(--nimi-text-muted)] transition-[transform,color] duration-200 group-hover:translate-x-0.5 group-hover:text-[var(--nimi-text-primary)] group-focus-visible:text-[var(--nimi-text-primary)] motion-reduce:transform-none motion-reduce:transition-none">
                          <ArrowRight size={17} strokeWidth={1.6} />
                        </span>
                      </div>
                      {bio ? <NimiText as="span" role="body" className="mt-2.5 line-clamp-2 min-h-10 w-full text-pretty break-words text-[13px] font-normal leading-5 tracking-[0.01em] text-[var(--nimi-text-secondary)]" title={bio} data-testid="world-person-bio">{bio}</NimiText> : null}
                    </div>
                  </ExploreLink>
                  {voiceButton ? (
                    <div className="absolute right-2.5 top-2.5 z-20">
                      {voiceButton}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      ) : empty === undefined ? <EmptyState title={emptyTitle} /> : empty}
      {footer}
    </section>
  );
}

export function ExploreWorldPeopleMore({ locale, counts, loading, disabled, label, notice, onLoadMore }: {
  locale: 'zh' | 'en';
  counts?: { loaded: string; total: string };
  loading: boolean;
  disabled?: boolean;
  label?: string;
  notice?: ReactNode;
  onLoadMore: () => void;
}) {
  const zh = locale === 'zh';
  const countLabel = counts && (zh
    ? `加载更多人物（已加载 ${counts.loaded} / 共 ${counts.total}）`
    : `Load more people (${counts.loaded} of ${counts.total} loaded)`);
  return (
    <div data-testid="world-detail-people-load-more" className="mt-4 flex flex-col items-center gap-1.5">
      {notice}
      <Button tone="secondary" size="sm" disabled={loading || disabled} onClick={onLoadMore}>
        {loading ? (zh ? '正在加载…' : 'Loading…') : label ?? countLabel}
      </Button>
    </div>
  );
}

import { CharacterVoicePreviewButton, stopCharacterVoicePreview } from './voice-preview.js';
import * as React from 'react';
import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { useExplore } from './presentation.js';
import { exploreCopy } from './copy.js';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { Button, EmptyState, NimiText, InlineAlert, Popover, PopoverContent, PopoverTrigger, ScrollArea, SearchField } from '@nimiplatform/kit/ui';
import { CharacterGallerySkeleton } from './loading.js';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Globe2,
  Shuffle,
  X,
} from 'lucide-react';
import { exploreImagePurpose, exploreCharacterKey, type ExploreCharacterItem, type ExploreWorldItem } from './catalog-model.js';
import { WorldTopicsRail } from './world-topics-rail.js';
import type { WorldAtlasTopic } from './world-atlas.js';
import { ExploreLink, type ExploreTarget } from './presentation.js';

const PORTRAIT_MASONRY_ASPECTS = [3 / 4, 4 / 5, 5 / 7, 5 / 6, 4 / 5, 2 / 3, 3 / 4, 5 / 6];
const AVATAR_MASONRY_ASPECTS = [1, 5 / 6, 1, 4 / 5];

function resolveCardMedia(item: ExploreCharacterItem) {
  const hasPortrait = Boolean(item.portraitMedia || item.portraitUrl);
  const delivery = hasPortrait ? item.portraitMedia : item.avatarMedia;
  const externalUrl = hasPortrait ? item.portraitUrl : item.avatarUrl;
  return { hasPortrait, delivery, externalUrl, imagePurpose: exploreImagePurpose(delivery, 'detail') };
}

function resolveAvatarPreviewMedia(item: ExploreCharacterItem) {
  if (!item.avatarMedia && !item.avatarUrl) return resolveCardMedia(item);
  return {
    hasPortrait: false,
    delivery: item.avatarMedia,
    externalUrl: item.avatarUrl,
    imagePurpose: exploreImagePurpose(item.avatarMedia, 'avatar'),
  };
}

function resolveMasonryColumnCount(width: number): number {
  if (width >= 920) return 4;
  if (width >= 700) return 3;
  if (width >= 460) return 2;
  return 1;
}

export function CharacterWorldFilterPopover({
  worldOptions,
  searchText,
  onSearchChange,
  selectedWorldId,
  selectedWorldName,
  fallbackWorldName,
  loading = false,
  hasNextPage,
  loadingMore,
  offline,
  loadError,
  loadMoreError,
  onSelectWorld,
  onLoadMore,
  onRetry,
}: {
  worldOptions: readonly ExploreWorldItem[];
  searchText: string;
  onSearchChange: (text: string) => void;
  selectedWorldId: string;
  selectedWorldName?: string;
  fallbackWorldName?: string;
  loading?: boolean;
  hasNextPage: boolean;
  loadingMore: boolean;
  offline: boolean;
  loadError: boolean;
  loadMoreError: boolean;
  onSelectWorld: (worldId: string) => void;
  onLoadMore: () => void;
  onRetry: () => void;
}) {
  const { locale } = useExplore();
  const copy = exploreCopy(locale);
  const [open, setOpen] = useState(false);
  const trimmedSearch = searchText.trim().toLowerCase();
  const filteredWorlds = offline && trimmedSearch
    ? worldOptions.filter((world) => world.name.toLowerCase().includes(trimmedSearch))
    : worldOptions;
  const hasFallbackSelection = selectedWorldId && !worldOptions.some((world) => world.id === selectedWorldId);
  const triggerLabel = selectedWorldId
    ? (selectedWorldName || fallbackWorldName || copy.selectedWorld)
    : copy.allTopics;

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) onSearchChange('');
  };

  const handleSelect = (worldId: string) => {
    onSelectWorld(worldId);
    handleOpenChange(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${copy.title} · ${triggerLabel}`}
          data-testid="explore-character-world-filter"
          className={`inline-flex h-9 max-w-[220px] items-center gap-2 rounded-full border px-3.5 text-xs font-medium transition-[background-color,border-color,color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] ${
            selectedWorldId
              ? 'border-[color-mix(in_srgb,var(--nimi-action-primary-bg)_45%,var(--nimi-border-subtle))] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,var(--nimi-surface-card))] text-[var(--nimi-status-info-soft-text)]'
              : 'border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-primary)] hover:border-[var(--nimi-border-strong)]'
          }`}
        >
          <Globe2 size={14} aria-hidden className="shrink-0 opacity-75" />
          <span className="truncate">{triggerLabel}</span>
          <ChevronDown size={13} aria-hidden className={`shrink-0 opacity-70 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
        </button>
      </PopoverTrigger>

      <PopoverContent align="end" aria-label={copy.title} data-testid="explore-character-world-popover" className="w-72 p-2.5">
        <SearchField
          value={searchText}
          maxLength={100}
          onChange={(event) => onSearchChange(event.target.value)}
          onClear={() => onSearchChange('')}
          clearLabel={copy.clear}
          placeholder={copy.searchWorlds}
          aria-label={copy.searchWorlds}
          data-testid="explore-character-world-search"
          className="mb-2"
        />

        <ScrollArea className="max-h-60" viewportClassName="max-h-60" contentClassName="pr-0.5">
          <div role="group" aria-label={copy.title} aria-busy={loading} className="space-y-0.5">
            {!trimmedSearch ? (
              <button
                type="button"
                aria-pressed={!selectedWorldId}
                data-world-option-id=""
                onClick={() => handleSelect('')}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                  !selectedWorldId
                    ? 'bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_12%,transparent)] font-semibold text-[var(--nimi-status-info-soft-text)]'
                    : 'text-[var(--nimi-text-primary)] hover:bg-[var(--nimi-surface-panel)]'
                }`}
              >
                <span className="truncate">{copy.allTopics}</span>
                {!selectedWorldId ? <Check size={13} aria-hidden className="shrink-0" /> : null}
              </button>
            ) : null}

            {hasFallbackSelection && !trimmedSearch ? (
              <button
                type="button"
                aria-pressed
                data-world-option-id={selectedWorldId}
                onClick={() => handleSelect(selectedWorldId)}
                className="flex w-full items-center justify-between gap-2 rounded-xl bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_12%,transparent)] px-2.5 py-2 text-left text-xs font-semibold text-[var(--nimi-status-info-soft-text)]"
              >
                <span className="truncate">{triggerLabel}</span>
                <Check size={13} aria-hidden className="shrink-0" />
              </button>
            ) : null}

            {!loading && filteredWorlds.map((option) => {
              const active = option.id === selectedWorldId;
              const memberCount = option.characterCount + option.personaCharacterCount;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  data-world-option-id={option.id}
                  onClick={() => handleSelect(option.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                    active
                      ? 'bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_12%,transparent)] font-semibold text-[var(--nimi-status-info-soft-text)]'
                      : 'text-[var(--nimi-text-primary)] hover:bg-[var(--nimi-surface-panel)]'
                  }`}
                >
                  <span className="truncate">{option.name}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {memberCount > 0 ? (
                      <span className="text-[11px] tabular-nums text-[var(--nimi-text-muted)]">{memberCount}</span>
                    ) : null}
                    {active ? <Check size={13} aria-hidden /> : null}
                  </span>
                </button>
              );
            })}

            {loading ? (
              <p className="px-2.5 py-3 text-center text-xs text-[var(--nimi-text-muted)]">
                {copy.loading}
              </p>
            ) : trimmedSearch && !loadError && filteredWorlds.length === 0 ? (
              <p className="px-2.5 py-4 text-center text-xs text-[var(--nimi-text-muted)]">
                {offline ? copy.offlineIncomplete : copy.noMatchingWorlds}
              </p>
            ) : null}
          </div>
        </ScrollArea>

        {loadError || loadMoreError ? (
          <div className="mt-2 border-t border-[var(--nimi-border-subtle)] pt-2">
            <InlineAlert
              tone="warning"
              action={offline ? undefined : <Button size="sm" onClick={onRetry}>{copy.retry}</Button>}
            >
              {loadMoreError ? copy.loadMoreError : copy.loadError}
            </InlineAlert>
          </div>
        ) : hasNextPage && !loading ? (
          <div className="mt-2 border-t border-[var(--nimi-border-subtle)] pt-2">
            <Button
              size="sm"
              tone="secondary"
              className="w-full justify-center"
              disabled={offline || loadingMore}
              loading={loadingMore}
              onClick={onLoadMore}
            >
              {copy.loadMore}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export function CharacterTopicsRail({
  topics,
  selectedTopicId,
  topicsFailed,
  offline,
  onTopicChange,
  onRetryTopics,
}: {
  topics: readonly WorldAtlasTopic[];
  selectedTopicId: string;
  topicsFailed: boolean;
  offline: boolean;
  onTopicChange: (topicId: string) => void;
  onRetryTopics: () => void;
}) {
  const { locale } = useExplore();
  const copy = exploreCopy(locale);

  if (topics.length === 0) {
    if (!topicsFailed || offline) return null;
    return (
      <div className="flex items-center">
        <Button tone="secondary" size="sm" onClick={onRetryTopics}>{copy.retryTopics}</Button>
      </div>
    );
  }

  return (
    <WorldTopicsRail
      topics={topics}
      selectedTopicId={selectedTopicId}
      allLabel={copy.anyTopic}
      onTopicChange={onTopicChange}
      testId="explore-character-topic-filters"
    />
  );
}

function CharacterEncounterStrip<T extends ExploreCharacterItem>({ previewItems, characterTarget }: {
  previewItems: readonly T[];
  characterTarget: (item: T) => ExploreTarget;
}) {
  const { locale } = useExplore();
  const copy = exploreCopy(locale);
  const [encounterKey, setEncounterKey] = useState<string | null>(null);
  const encounterItem = previewItems.find(item => exploreCharacterKey(item.sourceRef) === encounterKey);
  const canShuffle = previewItems.length > 1;
  const onPickRandom = () => {
    stopCharacterVoicePreview();
    const candidates = canShuffle && encounterKey
      ? previewItems.filter(item => exploreCharacterKey(item.sourceRef) !== encounterKey)
      : previewItems;
    const chosen = candidates[Math.floor(Math.random() * candidates.length)]!;
    setEncounterKey(exploreCharacterKey(chosen.sourceRef));
  };
  const onDismiss = () => {
    stopCharacterVoicePreview();
    setEncounterKey(null);
  };
  const encounterMedia = encounterItem ? resolveCardMedia(encounterItem) : null;
  const mediaCandidates = previewItems.filter(
    (item) => Boolean(item.avatarMedia || item.avatarUrl || item.portraitMedia || item.portraitUrl),
  );
  const avatarStrip = mediaCandidates.length >= 11
    ? mediaCandidates.slice(8, 11)
    : mediaCandidates.slice(0, 3);
  const encounterWorldName = encounterItem ? formatShortWorldName(encounterItem.worldName) : '';

  return (
    <div data-testid="explore-encounter-strip">
      {encounterItem && encounterMedia ? (
        <section
          aria-label={copy.pickedForYou}
          data-testid="explore-random-encounter-card"
          className="character-encounter-banner flex flex-wrap items-center gap-4 rounded-2xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-3.5 sm:flex-nowrap"
        >
          <button
            type="button"
            onClick={characterTarget(encounterItem).open}
            className="relative h-24 w-[72px] shrink-0 overflow-hidden rounded-xl bg-[var(--cd-tint)] ring-1 ring-inset ring-black/8 dark:ring-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
          >
            <MediaImage
              delivery={encounterMedia.delivery}
              externalUrl={encounterMedia.externalUrl}
              purpose={encounterMedia.imagePurpose}
              sizes="72px"
              alt={encounterItem.name}
              loading="eager"
              className={`h-full w-full object-cover ${encounterMedia.hasPortrait ? 'object-top' : 'object-[center_20%]'}`}
              fallback={encounterItem.name.slice(0, 1)}
            />
          </button>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-[var(--nimi-text-muted)]">
              <span>{copy.pickedForYou}</span>
              {encounterWorldName ? (
                <>
                  <span aria-hidden className="opacity-50">·</span>
                  <span className="truncate" title={encounterItem.worldName}>{encounterWorldName}</span>
                </>
              ) : null}
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-[16px] font-bold tracking-[-0.015em] text-[var(--nimi-text-primary)]">
                {encounterItem.name}
              </span>
              {encounterItem.role ? (
                <span className="truncate text-xs text-[var(--nimi-text-secondary)]">
                  {encounterItem.role}
                </span>
              ) : null}
            </div>
            {encounterItem.summary ? (
              <p className="line-clamp-2 text-xs leading-relaxed text-[var(--nimi-text-secondary)]">
                {encounterItem.summary}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {encounterItem.voiceSampleUrl ? (
              <CharacterVoicePreviewButton locale={locale}
                src={encounterItem.voiceSampleUrl}
                characterName={encounterItem.name}
                variant="surface"
              />
            ) : null}
            {canShuffle ? (
              <button
                type="button"
                data-testid="explore-random-encounter-button"
                onClick={onPickRandom}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3 text-xs font-medium text-[var(--nimi-text-primary)] transition-[background-color,border-color,transform] hover:border-[var(--nimi-border-strong)] hover:bg-[var(--nimi-surface-active)] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
              >
                <Shuffle size={13} aria-hidden className="text-[var(--nimi-text-secondary)]" />
                <span>{copy.anotherEncounter}</span>
              </button>
            ) : null}
            <button
              type="button"
              data-testid="explore-random-encounter-open"
              onClick={characterTarget(encounterItem).open}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--nimi-action-primary-bg)] px-3.5 text-xs font-semibold text-[var(--nimi-action-primary-text)] transition-[background-color,transform] hover:bg-[var(--nimi-action-primary-bg-hover)] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
            >
              <span>{copy.meetCardAction}</span>
              <ArrowRight size={13} aria-hidden />
            </button>
            <button
              type="button"
              aria-label={copy.close}
              title={copy.close}
              onClick={onDismiss}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--nimi-text-muted)] transition-colors hover:bg-[var(--nimi-surface-active)] hover:text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
            >
              <X size={14} aria-hidden />
            </button>
          </div>
        </section>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 py-0.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {avatarStrip.length > 0 ? (
              <span aria-hidden="true" className="flex shrink-0 items-center -space-x-1.5">
                {avatarStrip.map((preview) => {
                  const media = resolveAvatarPreviewMedia(preview);
                  return (
                    <span
                      key={exploreCharacterKey(preview.sourceRef)}
                      className="inline-block h-6 w-6 overflow-hidden rounded-full bg-[var(--cd-tint)] ring-2 ring-[var(--nimi-surface-card)]"
                    >
                      <MediaImage
                        delivery={media.delivery}
                        externalUrl={media.externalUrl}
                        purpose={media.imagePurpose}
                        sizes="24px"
                        alt=""
                        loading="eager"
                        className={`h-full w-full object-cover ${media.hasPortrait ? 'object-top' : 'object-[center_20%]'}`}
                        fallback={preview.name.slice(0, 1)}
                      />
                    </span>
                  );
                })}
              </span>
            ) : null}
            <span className="text-xs leading-relaxed text-[var(--nimi-text-secondary)]">
              {copy.encounterPrompt}
            </span>
          </div>
          <button
            type="button"
            data-testid="explore-random-encounter-button"
            onClick={onPickRandom}
            className="character-encounter-trigger group inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3.5 text-xs font-medium text-[var(--nimi-text-primary)] transition-[background-color,border-color,box-shadow,transform] hover:border-[var(--nimi-border-strong)] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
          >
            <Shuffle
              size={13}
              aria-hidden
              className="text-[var(--nimi-text-secondary)] transition-colors group-hover:text-[var(--nimi-text-primary)]"
            />
            <span>{copy.randomEncounter}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function formatShortWorldName(worldName: string): string {
  const trimmed = worldName.trim();
  if (!trimmed) return '';
  const colonIndex = trimmed.search(/[：:]/);
  if (colonIndex > 0) {
    const lead = trimmed.slice(0, colonIndex).trim();
    if (lead.length >= 2) return lead;
  }
  return trimmed;
}

function CharacterPosterCard<T extends ExploreCharacterItem>({
  item,
  index,
  media,
  aspectRatio,
  style,
  hideWorldBadge = false,
  target,
}: {
  item: T;
  index: number;
  media: ReturnType<typeof resolveCardMedia>;
  aspectRatio: number;
  style: CSSProperties;
  hideWorldBadge?: boolean;
  target: ExploreTarget;
}) {
  const { locale } = useExplore();
  const copy = exploreCopy(locale);
  const { hasPortrait, delivery, externalUrl, imagePurpose } = media;
  const subtitle = (item.role || item.summary).trim();
  const shortWorldName = hideWorldBadge ? '' : formatShortWorldName(item.worldName);

  return (
    <article
      data-visual-slot={hasPortrait ? 'portrait' : 'avatar'}
      style={style}
      className="character-poster-card group relative overflow-hidden rounded-[18px] bg-[var(--cd-tint)] ring-1 ring-inset ring-black/8 dark:ring-white/10"
    >
      <ExploreLink
        data-view-key={exploreCharacterKey(item.sourceRef)}
        target={target}
        className="block w-full text-left focus-visible:rounded-[18px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
      >
        <span className="relative block w-full overflow-hidden" style={{ aspectRatio }}>
          <MediaImage
            delivery={delivery}
            externalUrl={externalUrl}
            purpose={imagePurpose}
            sizes="(min-width: 920px) 250px, (min-width: 700px) 33vw, 50vw"
            alt={item.name}
            loading={index < 8 ? 'eager' : 'lazy'}
            className={`character-poster-art h-full w-full object-cover ${hasPortrait ? 'object-top' : 'object-[center_20%]'}`}
            fallback={item.name.slice(0, 1)}
          />
          <span aria-hidden="true" className="character-poster-scrim pointer-events-none absolute inset-0" />
          <span className="absolute inset-x-0 bottom-0 z-10 flex flex-col gap-1 px-4 pb-3.5 pt-4 text-white">
            <span className="flex items-baseline justify-between gap-2">
              <span className="line-clamp-1 break-words text-[18px] font-bold leading-snug tracking-[-0.015em] text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]">
                {item.name}
              </span>
              <span className="character-poster-cta inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-surface-overlay)_94%,transparent)] px-2.5 py-0.5 text-xs font-medium text-[var(--nimi-text-primary)] shadow-sm">
                <span>{copy.meetCardAction}</span>
                <ArrowRight size={11} aria-hidden />
              </span>
            </span>
            {subtitle ? (
              <span
                data-testid="character-poster-subtitle"
                className="truncate text-xs leading-snug text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
              >
                {subtitle}
              </span>
            ) : null}
          </span>
          {shortWorldName ? (
            <span
              data-testid="character-poster-world-pill"
              title={item.worldName}
              className={`character-poster-reveal pointer-events-none absolute left-3 top-3 z-10 inline-flex h-7 items-center rounded-full border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-surface-overlay)_92%,transparent)] px-2.5 text-[11px] font-medium text-[var(--nimi-text-primary)] shadow-sm ${
                item.voiceSampleUrl ? 'max-w-[calc(100%-5.5rem)]' : 'max-w-[calc(100%-1.5rem)]'
              }`}
            >
              <span className="truncate">{shortWorldName}</span>
            </span>
          ) : null}
        </span>
      </ExploreLink>

      {item.voiceSampleUrl ? (
        <div className="absolute right-3 top-3 z-20">
          <CharacterVoicePreviewButton locale={locale}
            src={item.voiceSampleUrl}
            characterName={item.name}
            variant="overlay"
            iconOnly
          />
        </div>
      ) : null}
    </article>
  );
}

export function CharacterMasonryGallery<T extends ExploreCharacterItem>({
  items,
  hideWorldBadge = false,
  characterTarget,
}: {
  items: readonly T[];
  hideWorldBadge?: boolean;
  characterTarget: (item: T) => ExploreTarget;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [columnCount, setColumnCount] = useState(4);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const sync = () => {
      const width = node.clientWidth;
      if (width > 0) {
        setColumnCount(resolveMasonryColumnCount(width));
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Each offset is a percentage of the column width, plus the gaps above the card.
  // Keeping cards in catalog order lets keyboard users move across each group of posters.
  const columnHeights = Array<number>(columnCount).fill(0);

  return (
    <div
      ref={containerRef}
      data-testid="explore-character-results"
      data-masonry-columns={columnCount}
      className="character-poster-grid grid items-start"
      style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
    >
      {items.map((item, index) => {
        const column = index % columnCount;
        const media = resolveCardMedia(item);
        const aspects = media.hasPortrait ? PORTRAIT_MASONRY_ASPECTS : AVATAR_MASONRY_ASPECTS;
        const aspectRatio = aspects[index % aspects.length]!;
        const offset = columnHeights[column]!;
        columnHeights[column] = offset + 100 / aspectRatio;
        return (
          <CharacterPosterCard
            key={exploreCharacterKey(item.sourceRef)}
            item={item}
            index={index}
            media={media}
            aspectRatio={aspectRatio}
            style={{
              gridColumn: column + 1,
              gridRow: 1,
              marginBlockStart: `calc(${offset}% + ${Math.floor(index / columnCount)} * var(--poster-gap))`,
            }}
            hideWorldBadge={hideWorldBadge}
            target={characterTarget(item)}
          />
        );
      })}
    </div>
  );
}

export function ExploreCharacterResults<T extends ExploreCharacterItem>({ items, totalCount, filtered, selectedWorldId,
  onReset, characterTarget, loading, problem, footer }: {
  items: readonly T[];
  totalCount: number;
  filtered: boolean;
  selectedWorldId: string;
  onReset: () => void;
  characterTarget: (item: T) => ExploreTarget;
  loading: boolean;
  problem?: ReactNode;
  footer?: ReactNode;
}) {
  const copy = exploreCopy(useExplore().locale);
  useEffect(() => stopCharacterVoicePreview, [filtered, loading, selectedWorldId]);
  if (loading) return <CharacterGallerySkeleton locale={copy.locale} />;
  if (problem) return problem;
  return (
    <>
      {filtered ? (
        <div data-testid="explore-character-active-filters" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3.5 py-2 text-xs">
          <NimiText role="caption" className="text-[var(--nimi-text-secondary)]">{copy.peopleCount(totalCount)}</NimiText>
          <Button tone="secondary" size="sm" data-testid="explore-character-reset-filters" onClick={onReset}>
            {copy.resetFilters}
          </Button>
        </div>
      ) : items.length ? <CharacterEncounterStrip previewItems={items} characterTarget={characterTarget} /> : null}
      {items.length ? (
        <CharacterMasonryGallery items={items} hideWorldBadge={Boolean(selectedWorldId)} characterTarget={characterTarget} />
      ) : <EmptyState title={copy.noCharacters} />}
      {footer}
    </>
  );
}

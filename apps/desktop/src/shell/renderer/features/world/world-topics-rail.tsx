import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Compass,
  Flame,
  Grid2X2,
  Heart,
  House,
  Landmark,
  Leaf,
  Orbit,
  Search,
  Smile,
  Sparkles,
} from 'lucide-react';
import type { WorldAtlasTopic } from './world-atlas.js';

export const WORLD_TOPIC_ICONS = {
  history: Landmark,
  everyday: House,
  fantasy: Sparkles,
  future: Orbit,
  ecology: Leaf,
  journey: Compass,
  mystery: Search,
  romance: Heart,
  comedy: Smile,
  arena: Flame,
} as const;

const SCROLL_STEP_PX = 260;
const SCROLL_EDGE_THRESHOLD_PX = 4;

function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.nimiReducedMotion === 'true') {
    return true;
  }
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function WorldTopicsRail({
  topics,
  selectedTopicId,
  allLabel,
  onTopicChange,
  favorites = false,
  onFavoritesSelect,
  testId,
  className,
}: {
  topics: readonly WorldAtlasTopic[];
  selectedTopicId: string;
  allLabel: string;
  onTopicChange: (topicId: string) => void;
  favorites?: boolean;
  onFavoritesSelect?: () => void;
  testId?: string;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const trackRef = useRef<HTMLElement>(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });
  const hasFavorites = Boolean(onFavoritesSelect);
  const topicsKey = topics.map((topic) => topic.id).join(',');

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const sync = () => {
      const maxScroll = track.scrollWidth - track.clientWidth;
      const nextLeft = track.scrollLeft > SCROLL_EDGE_THRESHOLD_PX;
      const nextRight = maxScroll > SCROLL_EDGE_THRESHOLD_PX && track.scrollLeft < maxScroll - SCROLL_EDGE_THRESHOLD_PX;
      setScrollState((current) => (
        current.left === nextLeft && current.right === nextRight
          ? current
          : { left: nextLeft, right: nextRight }
      ));
    };
    sync();
    track.addEventListener('scroll', sync, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(sync);
      observer.observe(track);
    }
    return () => {
      track.removeEventListener('scroll', sync);
      observer?.disconnect();
    };
  }, [topicsKey, hasFavorites, allLabel, i18n.language]);

  const topicTitle = (topic: WorldAtlasTopic) => (i18n.language.startsWith('zh') ? topic.title : topic.titleEn);
  const showArrows = scrollState.left || scrollState.right;

  const scrollTrackBy = (delta: number) => {
    trackRef.current?.scrollBy({ left: delta, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  const pillClassName = (active: boolean) =>
    `world-topics-rail-pill inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition-[background-color,color,transform] active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nimi-focus-ring-color)] ${
      active
        ? 'bg-[var(--nimi-action-primary-bg)] text-[var(--nimi-action-primary-text)] shadow-sm'
        : 'bg-[var(--world-topics-tint)] text-[var(--nimi-text-secondary)] hover:text-[var(--nimi-text-primary)]'
    }`;

  return (
    <div className={`world-topics-rail flex items-center gap-1.5${className ? ` ${className}` : ''}`}>
      <div className="relative min-w-0 flex-1">
        <nav
          ref={trackRef}
          aria-label={t('World.topics')}
          data-testid={testId}
          className="world-topics-track flex flex-nowrap items-center gap-2 overflow-x-auto py-0.5 pr-4"
        >
          <button
            type="button"
            aria-pressed={!selectedTopicId && !favorites}
            onClick={() => onTopicChange('')}
            className={pillClassName(!selectedTopicId && !favorites)}
          >
            <Grid2X2 size={14} aria-hidden />
            <span>{allLabel}</span>
          </button>
          {onFavoritesSelect ? (
            <button
              type="button"
              aria-pressed={favorites}
              onClick={onFavoritesSelect}
              className={pillClassName(favorites)}
            >
              <Bookmark size={14} aria-hidden />
              <span>{t('World.favorites.title')}</span>
            </button>
          ) : null}
          {topics.map((topic) => {
            const Icon = WORLD_TOPIC_ICONS[topic.id as keyof typeof WORLD_TOPIC_ICONS] ?? Compass;
            const active = !favorites && selectedTopicId === topic.id;
            return (
              <button
                key={topic.id}
                type="button"
                data-topic-id={topic.id}
                aria-pressed={active}
                onClick={() => onTopicChange(topic.id)}
                className={pillClassName(active)}
              >
                <Icon size={14} aria-hidden />
                <span>{topicTitle(topic)}</span>
              </button>
            );
          })}
        </nav>

        {scrollState.left ? (
          <div aria-hidden="true" className="world-topics-fade-left pointer-events-none absolute inset-y-0 left-0 w-10" />
        ) : null}
        {scrollState.right ? (
          <div aria-hidden="true" className="world-topics-fade-right pointer-events-none absolute inset-y-0 right-0 w-12" />
        ) : null}
      </div>

      {showArrows ? (
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={!scrollState.left}
            aria-label={t('runtimeConfig.partners.scrollTopicsLeft')}
            onClick={() => scrollTrackBy(-SCROLL_STEP_PX)}
            className="world-topics-rail-arrow inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-secondary)] transition-colors hover:border-[var(--nimi-border-strong)] hover:text-[var(--nimi-text-primary)] disabled:cursor-default disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
          >
            <ChevronLeft size={14} aria-hidden />
          </button>
          <button
            type="button"
            disabled={!scrollState.right}
            aria-label={t('runtimeConfig.partners.scrollTopicsRight')}
            onClick={() => scrollTrackBy(SCROLL_STEP_PX)}
            className="world-topics-rail-arrow inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-secondary)] transition-colors hover:border-[var(--nimi-border-strong)] hover:text-[var(--nimi-text-primary)] disabled:cursor-default disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
          >
            <ChevronRight size={14} aria-hidden />
          </button>
        </div>
      ) : null}
    </div>
  );
}

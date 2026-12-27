import * as React from 'react';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useLayoutEffect, useRef, useState } from 'react';
import { ExploreLink, useExplore } from './presentation.js';
import { exploreCopy } from './copy.js';
import { ArrowRight, ChevronLeft, ChevronRight, Globe2, UsersRound } from 'lucide-react';
import { exploreImagePurpose, type ExploreWorldItem } from './catalog-model.js';
import { observeDiscoveryCover } from './world-cover-viewport.js';

export type WorldAtlasTopic = { id: string; title: string; titleEn: string; description?: string };

function resolveTopicLabels(
  world: Pick<ExploreWorldItem, 'topicIds'>,
  topics: readonly WorldAtlasTopic[],
  isZh: boolean,
  limit = 2,
): string[] {
  if (!world.topicIds?.length || !topics.length) return [];
  const byId = new Map(topics.map((topic) => [topic.id, topic]));
  const labels: string[] = [];
  for (const id of world.topicIds) {
    const topic = byId.get(id);
    if (!topic) continue;
    labels.push(isZh ? topic.title : topic.titleEn);
    if (labels.length >= limit) break;
  }
  return labels;
}

export function WorldAtlasImage({ world, eager = false, prioritizeVisible = false, purpose = eager ? 'hero' : 'card' }: {
  world: ExploreWorldItem; eager?: boolean; prioritizeVisible?: boolean; purpose?: 'card' | 'hero';
}) {
  const cover = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState<boolean | null>(null);
  const delivery = purpose === 'hero' ? world.heroMedia ?? world.bannerMedia : world.bannerMedia ?? world.heroMedia;
  const hasArtwork = Boolean(delivery || world.bannerUrl);
  useLayoutEffect(() => {
    if (!prioritizeVisible || !cover.current) return;
    return observeDiscoveryCover(cover.current, next => {
      setVisible(previous => next === null ? (previous === null ? null : false) : next);
    });
  }, [prioritizeVisible, hasArtwork]);
  const priority = eager || visible ? 'high' : prioritizeVisible ? 'low' : 'auto';
  if (!hasArtwork) return <span className="world-atlas-image world-atlas-empty-art" aria-hidden="true"><Globe2 size={32} strokeWidth={1.25} /></span>;
  return <span ref={cover} className="world-atlas-image" role="img" aria-label={world.name}>
    {(!prioritizeVisible || visible !== null) && <MediaImage delivery={delivery} externalUrl={world.bannerUrl} purpose={exploreImagePurpose(delivery, purpose)} sizes={eager ? 'auto' : 'auto, 320px'} alt=""
      className="h-full w-full object-cover" loading={eager || prioritizeVisible ? 'eager' : 'lazy'} fetchPriority={priority} />}
  </span>;
}

export function WorldAlbumCard({ world, viewKey, topics = [] }: {
  world: ExploreWorldItem; viewKey?: string; topics?: readonly WorldAtlasTopic[];
}) {
  const { locale, worldTarget } = useExplore();
  const copy = exploreCopy(locale);
  const summary = world.tagline || world.description;
  const topicLabels = resolveTopicLabels(world, topics, locale === 'zh', 2);
  const totalSources = world.characterCount + world.personaCharacterCount;
  return <article className="world-album-card" data-testid="world-discovery-card">
    <ExploreLink data-view-key={viewKey ?? `world:${world.id}`} className="world-album-link" aria-label={copy.enterNamedWorld(world.name)} target={worldTarget(world.id)}>
      <WorldAtlasImage world={world} purpose="hero" />
      <div className="world-album-caption">
        {topicLabels.length > 0 || totalSources > 0 ? <div className="world-card-meta">
          {topicLabels.map((label) => <span key={label} className="world-card-topic-pill">{label}</span>)}
          {totalSources > 0 ? <span className="world-card-stat"><UsersRound size={12} aria-hidden />{copy.sourceCount(totalSources)}</span> : null}
        </div> : null}
        <h2 title={world.name}>{world.name}</h2>
        {summary ? <p>{summary}</p> : null}
      </div>
    </ExploreLink>
  </article>;
}

export function WorldDiscoveryCard({ world, topics = [] }: {
  world: ExploreWorldItem; topics?: readonly WorldAtlasTopic[];
}) {
  const { locale, worldTarget } = useExplore();
  const copy = exploreCopy(locale);
  const summary = world.tagline || world.description;
  const topicLabels = resolveTopicLabels(world, topics, locale === 'zh', 2);
  const totalSources = world.characterCount + world.personaCharacterCount;
  return <article className="world-discovery-card" data-testid="world-discovery-card">
    <ExploreLink className="world-discovery-link" data-view-key={`all:${world.id}`} aria-label={copy.enterNamedWorld(world.name)} target={worldTarget(world.id)}>
      <WorldAtlasImage world={world} purpose="hero" prioritizeVisible />
      <div className="world-discovery-caption">
        <div className="world-discovery-copy">
          {topicLabels.length > 0 || totalSources > 0 ? <div className="world-card-meta">
            {topicLabels.map((label) => <span key={label} className="world-card-topic-pill">{label}</span>)}
            {totalSources > 0 ? <span className="world-card-stat"><UsersRound size={12} aria-hidden />{copy.sourceCount(totalSources)}</span> : null}
          </div> : null}
          <h3 title={world.name}>{world.name}</h3>
          {summary ? <p className="world-discovery-summary">{summary}</p> : null}
        </div>
        <span className="world-discovery-arrow" aria-hidden="true"><ArrowRight size={18} /></span>
      </div>
    </ExploreLink>
  </article>;
}

// Keep only explicit selections in the host's in-memory navigation scope. A
// progressive lead batch can briefly omit the selected world on a return visit.
const spotlightPositions = new WeakMap<object, Map<string, string>>();

export function WorldAtlasHero({ worlds, topics = [] }: {
  worlds: ExploreWorldItem[]; topics?: readonly WorldAtlasTopic[];
}) {
  const { locale, worldTarget, reducedMotion: preference, spotlightPosition } = useExplore();
  const copy = exploreCopy(locale);
  const systemMotion = useReducedMotion();
  const reducedMotion = preference ?? systemMotion;
  const [selected, setSelected] = useState(() => spotlightPosition
    ? spotlightPositions.get(spotlightPosition.owner)?.get(spotlightPosition.entry) : undefined);
  function select(id: string) {
    if (spotlightPosition) {
      const { owner, entry } = spotlightPosition;
      const positions = spotlightPositions.get(owner) ?? new Map<string, string>();
      positions.delete(entry);
      positions.set(entry, id);
      if (positions.size > 32) positions.delete(positions.keys().next().value!);
      spotlightPositions.set(owner, positions);
    }
    setSelected(id);
  }
  const position = Math.max(0, worlds.findIndex(world => world.id === selected));
  const world = worlds[position];
  if (!world) return null;
  const target = worldTarget(world.id);
  const openLabel = copy.showWorld(world.name);
  const topicLabels = resolveTopicLabels(world, topics, locale === 'zh', 2);
  const totalSources = world.characterCount + world.personaCharacterCount;
  const artTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.3, ease: [0.22, 1, 0.36, 1] as const };
  const copyTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.2, ease: [0.2, 0, 0, 1] as const };
  return <section className="world-atlas-hero" data-world-id={world.id} aria-label={copy.spotlight} aria-roledescription={copy.carousel}>
    <div className="world-atlas-hero-art">
      <AnimatePresence initial={false}>
        <motion.button
          key={world.id}
          type="button"
          className="world-atlas-hero-open"
          data-view-key={`spotlight-art:${world.id}`}
          aria-label={openLabel}
          onClick={target.open}
          initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reducedMotion ? undefined : { opacity: 0 }}
          transition={artTransition}
        >
          <WorldAtlasImage world={world} eager />
        </motion.button>
      </AnimatePresence>
      <div className="world-atlas-hero-progress z-10"><span>{String(position + 1).padStart(2, '0')} / {String(worlds.length).padStart(2, '0')}</span>
        <div className="world-atlas-hero-dots">{worlds.map((item, itemIndex) => <button key={item.id} type="button" aria-label={copy.showWorld(item.name)} aria-current={position === itemIndex ? 'true' : undefined} onClick={() => select(item.id)}><span /></button>)}</div>
      </div>
    </div>
    <div className="world-atlas-hero-copy" aria-live="polite">
      <AnimatePresence initial={false} mode="wait">
        <motion.button
          key={world.id}
          type="button"
          className="world-atlas-hero-copy-open"
          data-view-key={`spotlight-copy:${world.id}`}
          aria-label={openLabel}
          onClick={target.open}
          initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reducedMotion ? undefined : { opacity: 0 }}
          transition={copyTransition}
        >
          {topicLabels.length > 0 || totalSources > 0 ? <div className="world-atlas-hero-meta">
            {topicLabels.map((label) => <span key={label} className="world-card-topic-pill">{label}</span>)}
            {totalSources > 0 ? <span className="world-card-stat"><UsersRound size={13} aria-hidden />{copy.sourceCount(totalSources)}</span> : null}
          </div> : null}
          <h2 title={world.name}>{world.name}</h2>
          {world.tagline || world.description ? <p className="world-atlas-description">{world.tagline || world.description}</p> : null}
        </motion.button>
      </AnimatePresence>
      <div className="world-atlas-hero-actions">
        <ExploreLink className="world-atlas-hero-cta" data-view-key={`spotlight:${world.id}`} target={target} data-testid="world-atlas-hero-cta">
          <span>{copy.enterWorld}</span>
        </ExploreLink>
        {worlds.length > 1 ? <div className="world-atlas-arrows"><button type="button" aria-label={copy.previous} onClick={() => select(worlds[(position + worlds.length - 1) % worlds.length]!.id)}><ChevronLeft size={20} /></button><button type="button" aria-label={copy.next} onClick={() => select(worlds[(position + 1) % worlds.length]!.id)}><ChevronRight size={20} /></button></div> : null}
      </div>
    </div>
  </section>;
}

import { useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { projectMomentum, rubberband } from '@nimiplatform/kit/ui';
import { getWorldCatalog } from '../../content/explore-demo-data.js';
import { computeGalleryReleaseVelocity, galleryDragSelection, wrapGalleryIndex } from '../../content/story-model.js';
import type { StoryText } from '../../content/story-copy.js';
import { exploreTopics } from '../../content/explore-topics.js';
import { StoryHeading } from './story-shared.js';
import { useVoiceSample } from './use-voice-sample.js';

export function StoryWorlds({ t, onOpenWorld, locale }: { locale: 'zh' | 'en'; t: StoryText; onOpenWorld: (worldId: string) => void }) {
  const [index, setIndex] = useState(0);
  const voice = useVoiceSample();
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const reel = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    active: boolean;
    samples: Array<{ x: number; t: number }>;
  } | null>(null);
  const suppressClick = useRef(false);
  const exploreWorlds = getWorldCatalog(locale);
  const world = exploreWorlds[index]!;
  const selectIndex = (next: number) => {
    voice.stop();
    setIndex(wrapGalleryIndex(next, exploreWorlds.length));
    setOffset(0);
  };
  const openWorld = () => {
    voice.stop();
    onOpenWorld(world.id);
  };
  const finishDrag = (el: HTMLDivElement, pointerId?: number) => {
    if (pointerId !== undefined && el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
    drag.current = null;
    setDragging(false);
    setOffset(0);
  };
  return <section className="story-section story-worlds" id="worlds" aria-labelledby="worlds-heading" data-story-scene>
    <div className="story-container"><StoryHeading t={t} section="worlds" /></div>
    <div className="story-world-reel" id="story-world-reel" ref={reel} data-dragging={dragging || undefined} tabIndex={0} role="region" aria-label={t('worlds.title')}
      onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); selectIndex(index + (e.key === 'ArrowLeft' ? -1 : 1)); reel.current?.focus({ preventScroll: true }); } if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); openWorld(); } }}
      onPointerDown={e => {
        if (e.button !== 0) return;
        drag.current = { x: e.clientX, y: e.clientY, active: false, samples: [{ x: e.clientX, t: performance.now() }] };
      }}
      onPointerMove={e => {
        const current = drag.current; if (!current) return;
        const dx = e.clientX - current.x, dy = e.clientY - current.y;
        const now = performance.now();
        current.samples.push({ x: e.clientX, t: now });
        while (current.samples.length > 2 && now - current.samples[0]!.t > 90) {
          current.samples.shift();
        }
        if (!current.active && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          current.active = true;
          setDragging(true);
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        if (current.active) {
          e.preventDefault();
          const dim = Math.max(280, e.currentTarget.clientWidth * 0.42);
          const nextOffset = Math.abs(dx) <= dim
            ? dx
            : Math.sign(dx) * (dim + rubberband(Math.abs(dx) - dim, dim));
          setOffset(nextOffset);
        }
      }}
      onPointerUp={e => {
        const current = drag.current;
        if (current?.active) {
          suppressClick.current = true;
          const velocityPxPerSec = computeGalleryReleaseVelocity(current.samples, performance.now(), e.clientX);
          const dx = e.clientX - current.x;
          const projectedDx = dx + projectMomentum(velocityPxPerSec, 0.99);
          selectIndex(galleryDragSelection(index, projectedDx, e.currentTarget.clientWidth, exploreWorlds.length));
          window.setTimeout(() => { suppressClick.current = false; }, 0);
        }
        finishDrag(e.currentTarget, e.pointerId);
      }}
      onPointerCancel={e => finishDrag(e.currentTarget, e.pointerId)}
      onClickCapture={e => { if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); } }}>
      {[-2, -1, 0, 1, 2].map(position => {
        const item = exploreWorlds[wrapGalleryIndex(index + position, exploreWorlds.length)]!;
        return <button key={item.id} type="button" className={`story-world-print ${position === 0 ? 'is-front' : ''}`} tabIndex={position === 0 ? 0 : -1}
          aria-label={`${t('worlds.open')} · ${item.name}`} aria-pressed={position === 0}
          style={{ '--reel-position': position, '--reel-distance': Math.abs(position), '--reel-drag': `${offset}px` } as CSSProperties}
          aria-haspopup={position === 0 ? 'dialog' : undefined}
          onClick={() => position === 0 ? openWorld() : selectIndex(index + position)}>
          <img src={item.image} alt="" draggable={false} loading="lazy" />
          <span><small>{item.topics.map(id => { const topic = exploreTopics.find(topic => topic.id === id)!; return locale === 'zh' ? topic.zh : topic.en; }).join(' · ')}</small><strong>{item.name}</strong><ChevronRight size={22} /></span>
        </button>;
      })}
      <button type="button" className="story-app-showcase-arrow story-app-showcase-arrow--previous"
        aria-label={t('common.previous')} aria-controls="story-world-reel" onClick={() => selectIndex(index - 1)}><ChevronLeft size={22} /></button>
      <button type="button" className="story-app-showcase-arrow story-app-showcase-arrow--next"
        aria-label={t('common.next')} aria-controls="story-world-reel" onClick={() => selectIndex(index + 1)}><ChevronRight size={22} /></button>
    </div>
    <div className="story-container">
      <div className="story-world-caption">
        <div className="story-world-intro" aria-live="polite">
          <small>{t('worlds.selectedWorld')} · {String(index + 1).padStart(2, '0')} / {exploreWorlds.length}</small>
          <h3>{world.name}</h3>
          <p>{world.summary}</p>
        </div>
        <button className="story-button" type="button" aria-haspopup="dialog" onClick={openWorld}>
          {t('worlds.open')}<ArrowRight size={16} />
        </button>
        <div className="story-world-preview-people" role="group" aria-label={t('worlds.listen')}>
          {world.people.map(person => {
            const playing = voice.playingUrl === person.voiceUrl;
            const Icon = playing ? Pause : Play;
            return (
              <button type="button" key={person.id} aria-pressed={playing}
                aria-label={`${playing ? t('worlds.pause') : t('worlds.listen')} · ${person.name}`}
                onClick={() => voice.toggle(person.voiceUrl)}>
                <img src={person.avatarUrl} alt="" width={44} height={44} loading="lazy" />
                <span><strong>{person.name}</strong><small>{person.cardRole}</small></span>
                <Icon size={14} fill="currentColor" aria-hidden="true" />
              </button>
            );
          })}
          {world.people.some(person => person.voiceUrl === voice.failedUrl) && <p role="alert">{t('worlds.audioError')}</p>}
        </div>
      </div>
    </div>
  </section>;
}

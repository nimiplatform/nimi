import React, { useState, type CSSProperties, type SyntheticEvent } from 'react';
import { worldCopy } from './world-copy.js';
import { ArrowRight, Maximize2 } from 'lucide-react';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { IconButton, NimiText, Tooltip } from '@nimiplatform/kit/ui';
import { WorldStoryMarkdown } from './world-story-markdown.js';
import type { MediaDeliveryDto } from '@nimiplatform/kit/core/sdk-contract';
import { worldSummaryLead } from '../world-detail.js';
import { WorldIllustrationViewer } from './world-illustration-viewer.js';

export type WorldIllustration = { id: string; delivery?: MediaDeliveryDto | null; url?: string | null; ratio: number | null };

// @nimi-authority: rule.nimi.desktop.shell-ui.r013
export function worldIllustrations(assets: {
  mediaAssets?: readonly {
    kind: string; id: string; delivery?: MediaDeliveryDto | null; externalUrl?: string | null;
    width?: number | null; height?: number | null;
  }[];
  externalRefs: readonly { kind: string; refId: string; uri: string }[];
}): WorldIllustration[] {
  const managed = (assets.mediaAssets ?? []).filter((asset) => asset.kind === 'highlight' && (asset.delivery || asset.externalUrl));
  const seenUrls = new Set(managed.map((asset) => asset.externalUrl).filter(Boolean));
  const seenIds = new Set<string>();
  return [
    ...managed.map((asset) => ({ id: asset.id, delivery: asset.delivery, url: asset.externalUrl, ratio: asset.width && asset.height ? asset.width / asset.height : null })),
    ...assets.externalRefs.filter((ref) => (ref.kind === 'highlight' || ref.kind.startsWith('highlight-')) && !seenUrls.has(ref.uri))
      .map((ref) => ({ id: ref.refId, url: ref.uri, ratio: null })),
  ].filter((item) => {
    if (seenIds.has(item.id)) return false;
    seenIds.add(item.id);
    return true;
  });
}

export function worldStoryPreview(summary: string, setting: string | null | undefined, descriptions: readonly (string | null | undefined)[]) {
  const lead = worldSummaryLead(summary);
  const systemText = descriptions.map(text => text?.trim()).filter(text => text && text !== lead).join('\n\n');
  const story = setting?.trim() || (summary !== lead ? summary : '') || systemText || summary;
  return { story, showExcerpt: Boolean(setting?.trim() || story !== lead) };
}

// @nimi-authority: rule.nimi.desktop.shell-ui.r013
export function ExploreWorldStory({ locale, openLink, worldName, story, showExcerpt, hasReading, illustrations, onReadWorld }: {
  locale: 'zh' | 'en';
  openLink?: (url: string) => void;
  worldName: string;
  story: string;
  showExcerpt: boolean;
  hasReading: boolean;
  illustrations: readonly WorldIllustration[];
  onReadWorld: () => void;
}) {
  const copy = worldCopy(locale);
  const [unavailable, setUnavailable] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [loadedRatios, setLoadedRatios] = useState<Record<string, number>>({});
  const visible = illustrations.filter((item) => !unavailable.has(item.id));
  const selected = visible.find((item) => item.id === selectedId) ?? visible[0];
  const illustrationAlt = (id: string) => copy.illustrationAlt(worldName, illustrations.findIndex(item => item.id === id) + 1);
  const hideIllustration = (id: string) => setUnavailable((previous) => new Set(previous).add(id));
  const recordRatio = (id: string, event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (!naturalHeight) return;
    const ratio = naturalWidth / naturalHeight;
    setLoadedRatios((previous) => previous[id] === ratio ? previous : { ...previous, [id]: ratio });
  };
  // Reserve one column for the whole gallery. Unknown external dimensions are
  // learned from its small thumbnails, rather than changing on every selection.
  const galleryRatio = visible.length ? Math.max(...visible.map((item) => item.ratio ?? loadedRatios[item.id] ?? 1)) : 1;
  const selectedRatio = selected ? selected.ratio ?? loadedRatios[selected.id] ?? 1 : 1;
  const openViewer = () => setViewerOpen(true);

  if (!hasReading && !selected) return null;

  return (
    <section data-testid="world-detail-story" style={{ '--world-illustration-ratio': galleryRatio } as CSSProperties}
      className={'world-detail-story relative overflow-hidden rounded-[14px] bg-[color-mix(in_srgb,var(--nimi-surface-panel)_66%,transparent)] ' + (selected ? 'world-detail-story--illustrated' : '') + (selectedRatio > 1 ? ' world-detail-story--landscape' : '')}>
      {selected ? <div className="relative min-w-0 self-center" data-testid="world-detail-illustrations">
        <div className="world-illustration-stage flex items-center justify-center">
          <div className="relative max-w-full" style={{ width: `calc(var(--world-illustration-height) * ${selectedRatio})`, aspectRatio: selectedRatio }}>
            <button type="button" onClick={openViewer} aria-haspopup="dialog"
              aria-label={copy.enlargeIllustration(illustrationAlt(selected.id))}
              data-testid="world-illustration-open"
              className="block h-full w-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[var(--nimi-action-primary-bg)]">
              <MediaImage key={selected.id} delivery={selected.delivery} externalUrl={selected.url} purpose="detail" sizes="auto, 640px"
                alt={illustrationAlt(selected.id)} className="world-illustration-image h-full w-full object-contain"
                onLoad={(event) => recordRatio(selected.id, event)} onUnavailable={() => hideIllustration(selected.id)} />
            </button>
            <Tooltip content={copy.enlarge} placement="top">
              <IconButton tone="secondary" size="sm" icon={<Maximize2 size={16} />} onClick={openViewer} aria-haspopup="dialog"
                aria-label={copy.enlarge} data-testid="world-illustration-enlarge"
                className="absolute top-3 right-3 z-10 rounded-full border-white/15 bg-black/45 text-white shadow-none hover:border-white/30 hover:bg-black/60 hover:shadow-none" />
            </Tooltip>
          </div>
        </div>
        {visible.length > 1 ? <div className="world-illustration-thumbnails flex gap-2 overflow-x-auto px-3 pt-3 pb-1" data-testid="world-illustration-thumbnails">
          {visible.map((item) => <button key={item.id} type="button" onClick={() => setSelectedId(item.id)}
            aria-label={illustrationAlt(item.id)} aria-pressed={item.id === selected.id}
            className={'h-12 w-[72px] shrink-0 overflow-hidden rounded-md border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-action-primary-bg)] ' + (item.id === selected.id ? 'border-[var(--nimi-action-primary-bg)]' : 'border-[var(--nimi-border-subtle)]')}>
            <MediaImage delivery={item.delivery} externalUrl={item.url} purpose="detail" sizes="72px" loading="eager" alt="" className="h-full w-full object-contain"
              onLoad={(event) => recordRatio(item.id, event)} onUnavailable={() => hideIllustration(item.id)} />
          </button>)}
        </div> : null}
      </div> : null}
      <div className="world-detail-story-copy relative flex min-h-0 min-w-0 flex-col justify-center px-6 py-7 @min-[760px]:py-8 @min-[920px]:pr-12">
        <NimiText as="h2" role="overline" className="mb-4 shrink-0 tracking-[0.24em]">{copy.story}</NimiText>
        {showExcerpt ? <div className="max-w-[720px] shrink-0"><WorldStoryMarkdown content={story} excerpt openLink={openLink} /></div> : null}
        {hasReading ? <button type="button" onClick={onReadWorld} data-testid="world-detail-open-reader" data-view-key="reader-story"
          className="group mt-5 flex w-fit shrink-0 items-center gap-4 border-b border-[var(--nimi-action-primary-bg)] pb-1.5 text-sm font-semibold text-[var(--nimi-status-info-soft-text)] transition-colors hover:text-[var(--nimi-text-primary)] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-action-primary-bg)]">
          {copy.readWorld}<ArrowRight size={17} strokeWidth={1.7} className="transition-transform group-hover:translate-x-1 motion-reduce:transition-none" />
        </button> : null}
      </div>
      {selected ? <WorldIllustrationViewer locale={locale} open={viewerOpen} selected={selected} illustrations={visible} illustrationAlt={illustrationAlt}
        onSelect={setSelectedId} onClose={() => setViewerOpen(false)} onUnavailable={hideIllustration} /> : null}
    </section>
  );
}

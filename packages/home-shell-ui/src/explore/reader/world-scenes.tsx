import React, { useState, type ReactNode } from 'react';
import { ArrowRight, MapPin } from 'lucide-react';
import { NimiText } from '@nimiplatform/kit/ui';
import { MediaImage } from '@nimiplatform/kit/features/media';
import { worldCopy } from './world-copy.js';
import { selectDistinctSceneImageMedia, type SceneCharacter, type WorldScene, type WorldSceneViewerProps } from './world-scene-viewer.js';

export function ExploreWorldScenes<T extends SceneCharacter>({ locale, scenes, sharedMediaKeys, renderViewer }: {
  locale: 'zh' | 'en';
  scenes: readonly WorldScene<T>[];
  sharedMediaKeys?: ReadonlySet<string>;
  renderViewer: (props: WorldSceneViewerProps<T>) => ReactNode;
}) {
  const copy = worldCopy(locale);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [failedCardMediaIds, setFailedCardMediaIds] = useState<Set<string>>(() => new Set());
  if (scenes.length === 0) return null;
  const activeScene = (selectedSceneId ? scenes.find((item) => item.id === selectedSceneId) : null) ?? scenes[0] ?? null;
  const openScene = (id: string) => {
    setSelectedSceneId(id);
    setViewerOpen(true);
  };
  const markCardMediaUnavailable = (assetId: string) => {
    setFailedCardMediaIds((previous) => {
      if (previous.has(assetId)) return previous;
      const next = new Set(previous);
      next.add(assetId);
      return next;
    });
  };
  const scenePrimaryMedia = scenes.map((scene) => (
    selectDistinctSceneImageMedia(scene, scenes, sharedMediaKeys)
      .find((asset) => !failedCardMediaIds.has(asset.id)) ?? null
  ));
  const hasIllustratedScenes = scenePrimaryMedia.some(Boolean);
  return (
    <section id="world-detail-scenes" data-testid="world-detail-scenes" className="space-y-4">
      <div className="flex items-baseline gap-3">
        <NimiText role="section-title">{copy.places}</NimiText>
        <NimiText role="caption">{scenes.length} {copy.scenes}</NimiText>
      </div>
      <div className={hasIllustratedScenes
        ? 'grid grid-cols-1 gap-4 @min-[640px]:grid-cols-2 @min-[920px]:grid-cols-3'
        : 'grid grid-cols-1 gap-3.5 @min-[640px]:grid-cols-2 @min-[920px]:grid-cols-4'}
      >
        {scenes.map((scene, sceneIndex) => {
          const primaryVisual = scenePrimaryMedia[sceneIndex] ?? null;
          const imagePurpose = primaryVisual?.delivery?.images.some((set) => set.purpose === 'detail')
            ? 'detail'
            : primaryVisual?.delivery?.images.some((set) => set.purpose === 'hero')
              ? 'hero'
              : 'card';
          const settingLabel = scene.spatial?.settingType
            ? copy.sceneSettingType[scene.spatial.settingType]
            : null;
          return (
            <button
              key={scene.id}
              type="button"
              data-testid="world-scene-card"
              aria-haspopup="dialog"
              aria-label={copy.openNamedScene(scene.name)}
              onClick={() => openScene(scene.id)}
              className="group flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-[14px] border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-surface-panel)_72%,transparent)] text-left transition-colors duration-200 hover:border-[color-mix(in_srgb,var(--nimi-action-primary-bg)_42%,var(--nimi-border-subtle))] hover:bg-[var(--nimi-surface-panel)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
            >
              {primaryVisual ? (
                <div
                  data-testid="world-scene-card-media"
                  className="aspect-[3/2] w-full overflow-hidden bg-[color-mix(in_srgb,var(--nimi-surface-panel)_88%,var(--nimi-action-primary-bg)_12%)]"
                >
                  <MediaImage
                    delivery={primaryVisual.delivery}
                    externalUrl={primaryVisual.externalUrl}
                    purpose={imagePurpose}
                    sizes="(min-width: 920px) 320px, (min-width: 640px) 46vw, 94vw"
                    alt={scene.name}
                    className="block h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03] motion-reduce:transform-none motion-reduce:transition-none"
                    onUnavailable={() => markCardMediaUnavailable(primaryVisual.id)}
                  />
                </div>
              ) : null}
              <div className="flex flex-1 flex-col gap-2.5 p-4">
                <div className="flex w-full items-start gap-2">
                  <MapPin size={15} className="mt-0.5 shrink-0 text-[var(--nimi-status-info-soft-text)]" aria-hidden />
                  <span className="min-w-0 flex-1 break-words text-[15px] font-semibold leading-snug text-[var(--nimi-text-primary)]">{scene.name}</span>
                </div>
                {scene.description ? (
                  <p className={primaryVisual ? 'line-clamp-2 text-[13px] leading-relaxed text-[var(--nimi-text-secondary)]' : 'line-clamp-3 text-[13px] leading-relaxed text-[var(--nimi-text-secondary)]'}>
                    {scene.description}
                  </p>
                ) : null}
                <div className="mt-auto flex w-full items-center justify-between gap-2 pt-1">
                  <div className="flex min-w-0 items-center gap-2 truncate">
                    {settingLabel ? (
                      <NimiText as="span" role="caption" className="shrink-0">
                        {settingLabel}
                      </NimiText>
                    ) : null}
                    {scene.relatedCharacters.length > 0 ? (
                      <NimiText as="span" role="caption" className="truncate">
                        {copy.peopleCount(scene.relatedCharacters.length)}
                      </NimiText>
                    ) : null}
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[var(--nimi-text-secondary)] transition-colors duration-200 group-hover:text-[var(--nimi-status-info-soft-text)] group-focus-visible:text-[var(--nimi-status-info-soft-text)]">
                    {copy.viewScene}
                    <ArrowRight size={13} strokeWidth={1.8} className="transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transform-none motion-reduce:transition-none" aria-hidden />
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
      {activeScene && renderViewer({
        open: viewerOpen, scene: activeScene, scenes, sharedMediaKeys,
        onSelect: setSelectedSceneId, onClose: () => setViewerOpen(false),
      })}
    </section>
  );
}

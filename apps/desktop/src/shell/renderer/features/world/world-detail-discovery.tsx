import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, LoadingSkeleton } from '@nimiplatform/kit/ui';
import {
  DesktopStageContent,
  DesktopUnifiedStageLayout,
} from '../../components/desktop-unified-stage-shell.js';
import type { WorldDetailPageProps } from './world-detail-template.js';
import type { WorldCharacter, WorldPeopleCatalogState, WorldSceneItem } from './world-detail-types.js';
import { PeopleCatalogFirstPageStatus, PeopleCatalogMoreControl } from './world-detail-people-catalog-status.js';
import { worldSummary } from './world-detail-template-model.js';
import { ExploreWorldScenes, WorldSceneViewer, ExploreWorldStory, worldIllustrations, worldReadingEntries, worldStoryPreview } from '@nimiplatform/home-shell-ui/world-reader';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import { DesktopSceneImage } from './world-scene-viewer.js';
import { ExploreWorldDetail, ExploreWorldPeople, worldTimeDisplay } from '@nimiplatform/home-shell-ui/explore';
import { CharacterVoicePreviewButton, stopCharacterVoicePreview } from '@nimiplatform/home-shell-ui/explore';

function WorldPeopleGallery({ characters, catalog, loading, onView }: {
  characters: readonly WorldCharacter[];
  catalog: WorldPeopleCatalogState;
  loading?: boolean;
  onView: (character: WorldCharacter) => void;
}) {
  const { t, i18n } = useTranslation();
  const available = catalog.status === 'ready' || catalog.status === 'partial';
  return (
    <ExploreWorldPeople
      locale={i18n.language.startsWith('zh') ? 'zh' : 'en'}
      characters={available ? characters : []}
      total={catalog.status === 'ready' ? catalog.totalCount : undefined}
      query={catalog.query} onQueryChange={catalog.onQueryChange}
      target={character => ({ open: () => { stopCharacterVoicePreview(); onView(character); } })}
      voice={character => {
        const src = character.voiceSampleUrl || character.mediaAssets?.voiceSample?.delivery?.previewUrl;
        return src ? <CharacterVoicePreviewButton locale={i18n.language.startsWith('zh') ? 'zh' : 'en'} src={src} characterName={character.name} iconOnly /> : null;
      }}
      notice={catalog.status === 'partial' ? <PeopleCatalogFirstPageStatus catalog={catalog} /> : null}
      empty={loading && catalog.status === 'loading' ? <LoadingSkeleton lines={3} label={t('WorldDetail.charactersLoading')} />
        : !available ? <PeopleCatalogFirstPageStatus catalog={catalog} />
        : catalog.status === 'ready' ? undefined : null}
      footer={<PeopleCatalogMoreControl catalog={catalog} loadedCount={characters.length} />}
    />
  );
}

// @nimi-authority: rule.nimi.desktop.shell-ui.r011
// @nimi-authority: rule.nimi.desktop.shell-ui.r012
// @nimi-authority: rule.nimi.desktop.shell-ui.r013
export function WorldDetailDiscovery({ props, scenes = [], onViewCharacter, onReadWorld }: {
  props: WorldDetailPageProps;
  scenes?: readonly WorldSceneItem[];
  onReadWorld: () => void;
  onViewCharacter: (character: WorldCharacter) => void;
}) {
  const { t, i18n } = useTranslation();
  useEffect(() => () => { stopCharacterVoicePreview(); }, []);
  const world = props.world;
  const summary = worldSummary(world);
  const locale = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const settings = worldReadingEntries(world, props.semantic, props.history).filter((entry) => entry.section !== 'description');
  const metaLine = worldTimeDisplay(world.time, locale, world.era);
  const illustrations = worldIllustrations(props.publicAssets);
  const sharedSceneMediaKeys = new Set<string>(
    [
      world.bannerMedia?.resourceId,
      world.bannerUrl,
      world.iconMedia?.resourceId,
      world.iconUrl,
      ...(props.publicAssets.mediaAssets ?? [])
        .filter((asset) => asset.kind === 'hero' || asset.kind === 'highlight' || asset.kind === 'icon')
        .flatMap((asset) => [asset.id, asset.delivery?.resourceId, asset.externalUrl]),
      ...illustrations.flatMap((item) => [item.id, item.delivery?.resourceId, item.url]),
    ]
      .map((value) => value?.trim() ?? '')
      .filter(Boolean),
  );
  const preview = worldStoryPreview(summary, world.setting, props.semantic.powerSystems.map(system => system.description));
  const hasReading = Boolean(preview.story || settings.length);
  const peopleTotal = props.peopleCatalog.status === 'ready'
    ? props.peopleCatalog.totalCount
    : world.characterCount + (world.personaCharacterCount ?? 0);
  const sceneTotal = scenes.length || (world.sceneCount ?? 0);
  return (
    <DesktopUnifiedStageLayout className="world-detail-surface">
      <DesktopStageContent scrollRef={props.rootScrollViewportRef}>
        <ExploreWorldDetail world={world} locale={locale}
          topics={props.topics} metaLine={metaLine} peopleTotal={peopleTotal} sceneTotal={sceneTotal}
          summary={summary} onReadWorld={hasReading ? onReadWorld : undefined}
          follow={props.onFollowWorld ? {
            followed: Boolean(props.worldFollowed), onToggle: () => props.onFollowWorld?.(world),
          } : undefined}
          people={<WorldPeopleGallery characters={props.peopleCharacters} catalog={props.peopleCatalog} loading={props.charactersLoading} onView={onViewCharacter} />}>
          <ExploreWorldStory key={world.id} locale={locale} worldName={world.name} {...preview} hasReading={hasReading}
            illustrations={illustrations} onReadWorld={onReadWorld} openLink={url => { void openExternalUrl(url); }} />
          <ExploreWorldScenes locale={locale} scenes={scenes} sharedMediaKeys={sharedSceneMediaKeys}
            renderViewer={viewer => <WorldSceneViewer {...viewer} locale={locale}
              characterTarget={character => ({ open: () => onViewCharacter(character) })}
              renderImage={(scene, assetId) => <DesktopSceneImage locale={locale} worldId={world.id}
                sceneId={scene.id} sceneName={scene.name} assetId={assetId} />} />} />
          {props.readingIncomplete ? <EmptyState title={t('WorldDetail.discovery.readingIncomplete')} action={props.onRetryReading ? <Button tone="secondary" size="sm" onClick={props.onRetryReading}>{t('WorldDetail.paper.gallery.retry')}</Button> : undefined} /> : null}
          {props.semanticLoading ? <LoadingSkeleton lines={2} label={t('WorldDetail.loading')} /> : null}
          {props.publicAssetsIncomplete ? <EmptyState title={t('WorldDetail.discovery.placesIncomplete')} action={props.onRetryReading ? <Button tone="secondary" size="sm" onClick={props.onRetryReading}>{t('WorldDetail.paper.gallery.retry')}</Button> : undefined} /> : null}
        </ExploreWorldDetail>
      </DesktopStageContent>
    </DesktopUnifiedStageLayout>
  );
}

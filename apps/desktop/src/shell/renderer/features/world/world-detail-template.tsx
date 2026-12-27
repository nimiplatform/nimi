import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '@nimiplatform/kit/ui';
import { ArrowLeft } from 'lucide-react';
import {
  DesktopStageContent,
  DesktopUnifiedStageLayout,
} from '../../components/desktop-unified-stage-shell.js';
import { WorldCharacterQuickSheet } from './world-detail-quick-sheets.js';
import { WorldRelationshipExplorer } from './world-detail-relationship-explorer.js';
import { WorldDetailDiscovery } from './world-detail-discovery.js';
import { WorldDetailReader } from './world-detail-reader.js';
import type { WorldAtlasTopic } from '@nimiplatform/home-shell-ui/explore';
import type { WorldDetailInitialSubpage } from '../../app-shell/providers/store-types.js';
import { derivedScenes } from './world-detail-template-model.js';
import { WorldDetailPageSkeleton } from './world-detail-skeletons.js';
import type { WorldCharacter, WorldAuditItem, WorldDetailData, WorldHistoryBundle, WorldPeopleCatalogState, WorldPublicAssetsData, WorldSemanticData } from './world-detail-types.js';

export type WorldDetailPageProps = {
  world: WorldDetailData;
  characters: WorldCharacter[];
  peopleCharacters: WorldCharacter[];
  peopleCatalog: WorldPeopleCatalogState;
  history: WorldHistoryBundle;
  semantic: WorldSemanticData;
  audits: WorldAuditItem[];
  publicAssets: WorldPublicAssetsData;
  topics?: readonly WorldAtlasTopic[];
  loading?: boolean;
  error?: boolean;
  charactersLoading?: boolean;
  historyLoading?: boolean;
  semanticLoading?: boolean;
  auditsLoading?: boolean;
  publicAssetsLoading?: boolean;
  readingIncomplete?: boolean;
  publicAssetsIncomplete?: boolean;
  onRetryReading?: () => void;
  onBack?: () => void;
  onReadWorld?: () => void;
  onOpenRelationships?: () => void;
  onBackToWorld?: () => void;
  onViewCharacter?: (character: WorldCharacter) => void;
  onFollowWorld?: (world: WorldDetailData) => Promise<void> | void;
  worldFollowed?: boolean;
  initialSubpage?: WorldDetailInitialSubpage | null;
  rootScrollViewportRef?: RefObject<HTMLDivElement | null>;
};

type Subpage = 'root' | WorldDetailInitialSubpage;

export function worldDetailRootSectionScrollTop(input: {
  placement: 'start' | 'center'; viewportScrollTop: number; viewportTop: number;
  viewportHeight: number; targetTop: number; targetHeight: number;
}): number {
  const top = input.viewportScrollTop + input.targetTop - input.viewportTop;
  return Math.max(0, input.placement === 'center' ? top - ((input.viewportHeight - input.targetHeight) / 2) : top);
}

export function WorldDetailLoadingState() {
  return <WorldDetailPageSkeleton />;
}

function WorldDetailPageBody(props: WorldDetailPageProps) {
  const [subpage, setSubpage] = useState<Subpage>(props.initialSubpage ?? 'root');
  const [selectedCharacter, setSelectedCharacter] = useState<WorldCharacter | null>(null);
  const overviewPosition = useRef<{ top: number; control?: string } | null>(null);
  const scenes = useMemo(() => derivedScenes(props.publicAssets, props.semantic), [props.publicAssets, props.semantic]);

  useEffect(() => { overviewPosition.current = null; }, [props.world.id]);
  useEffect(() => {
    setSubpage(props.initialSubpage ?? 'root');
    setSelectedCharacter(null);
  }, [props.world.id, props.initialSubpage]);
  useEffect(() => {
    // The host restores the list after a character visit. Only a reader opened
    // in this mounted page has its own captured overview offset.
    const position = subpage === 'root' ? overviewPosition.current : { top: 0 };
    if (!position) return;
    const frame = requestAnimationFrame(() => {
      const viewport = props.rootScrollViewportRef?.current;
      if (!viewport) return;
      viewport.scrollTo({ top: position.top, behavior: 'auto' });
      if (position.control) {
        const controls = viewport.querySelectorAll<HTMLButtonElement>('button[data-view-key]');
        Array.from(controls).find(button => button.dataset.viewKey === position.control)?.focus({ preventScroll: true });
      }
      if (subpage === 'root') overviewPosition.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [subpage, props.rootScrollViewportRef, props.world.id]);

  const viewCharacter = (character: WorldCharacter) => {
    if (props.onViewCharacter) props.onViewCharacter(character);
    else setSelectedCharacter(character);
  };
  const selectCharacter = (id: string) => {
    const character = [...props.peopleCharacters, ...props.characters, ...scenes.flatMap((scene) => scene.relatedCharacters)].find((person) => person.id === id);
    if (character) viewCharacter(character);
  };
  const backToWorld = () => {
    if (props.onBackToWorld) props.onBackToWorld();
    else setSubpage('root');
  };
  const readWorld = () => {
    const viewport = props.rootScrollViewportRef?.current;
    overviewPosition.current = {
      top: viewport?.scrollTop ?? 0,
      control: viewport?.querySelector<HTMLElement>('button[data-view-key]:focus')?.dataset.viewKey,
    };
    if (props.onReadWorld) props.onReadWorld();
    else setSubpage('reader');
  };
  let content;
  if (subpage === 'reader') {
    content = <WorldDetailReader key={props.world.id} world={props.world} semantic={props.semantic} history={props.history} loading={props.semanticLoading || props.historyLoading} incomplete={props.readingIncomplete} onRetry={props.onRetryReading} scrollViewportRef={props.rootScrollViewportRef} />;
  } else if (subpage === 'relationship-explorer') {
    content = <WorldRelationshipExplorer world={props.world} characters={props.peopleCharacters} catalog={props.peopleCatalog} onBack={backToWorld} onSelectCharacter={selectCharacter} onViewCharacter={viewCharacter} />;
  } else {
    content = <WorldDetailDiscovery key={props.world.id} props={props} scenes={scenes} onViewCharacter={viewCharacter} onReadWorld={readWorld} />;
  }
  return (
    <>
      {content}
      <WorldCharacterQuickSheet
        open={selectedCharacter !== null}
        character={selectedCharacter}
        onClose={() => setSelectedCharacter(null)}
        onViewCharacter={props.onViewCharacter}
      />
    </>
  );
}

export function WorldDetailPage(props: WorldDetailPageProps) {
  const { t } = useTranslation();
  if (props.loading) return <WorldDetailLoadingState />;
  if (props.error || !props.world) {
    return (
      <DesktopUnifiedStageLayout>
        <DesktopStageContent fillHeight contentClassName="items-center justify-center">
          <EmptyState
            title={t('WorldDetail.error')}
            action={props.onBack ? <Button tone="secondary" leadingIcon={<ArrowLeft size={16} />} onClick={props.onBack}>{t('WorldDetail.backToList')}</Button> : undefined}
          />
        </DesktopStageContent>
      </DesktopUnifiedStageLayout>
    );
  }
  return <WorldDetailPageBody {...props} />;
}

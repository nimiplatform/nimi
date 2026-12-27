import { useMemo, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, LoadingSkeleton } from '@nimiplatform/kit/ui';
import type { WorldDetailData, WorldHistoryBundle, WorldSemanticData } from './world-detail-types.js';
import { ExploreWorldReader, worldArticleContent } from '@nimiplatform/home-shell-ui/world-reader';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';

// @nimi-authority: rule.nimi.desktop.shell-ui.r011
// @nimi-authority: rule.nimi.desktop.shell-ui.r013
export function WorldDetailReader({ world, semantic, history, loading, incomplete, onRetry, scrollViewportRef }: {
  world: WorldDetailData;
  semantic: WorldSemanticData;
  history: WorldHistoryBundle;
  loading?: boolean;
  incomplete?: boolean;
  onRetry?: () => void;
  scrollViewportRef?: RefObject<HTMLDivElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const { story, sections } = useMemo(() => {
    const { causality } = semantic;
    const causalityFacts = causality ? [
      causality.karmaEnabled != null ? { id: 'karma', label: t('WorldDetail.discovery.karma'), value: t(causality.karmaEnabled ? 'WorldDetail.discovery.yes' : 'WorldDetail.discovery.no') } : null,
      causality.fateWeight != null ? { id: 'fateWeight', label: t('WorldDetail.discovery.fateWeight'), value: String(causality.fateWeight) } : null,
    ].filter((fact): fact is { id: string; label: string; value: string } => Boolean(fact)) : [];
    return worldArticleContent(world, semantic, history, causalityFacts);
  }, [world, semantic, history, t]);

  return (
    <ExploreWorldReader as="main" storageKey="nimi.desktop.world-reader.preferences.v1" scrollViewportRef={scrollViewportRef}
      locale={i18n.language.startsWith('zh') ? 'zh' : 'en'} title={world.name} eraLabel={world.era?.trim()}
      story={story} sections={sections}
      openLink={url => { void openExternalUrl(url); }}
      notice={<>
        {loading ? <LoadingSkeleton lines={2} label={t('WorldDetail.loading')} /> : null}
        {incomplete ? <EmptyState title={t('WorldDetail.discovery.readingIncomplete')} action={onRetry ? <Button tone="secondary" size="sm" onClick={onRetry}>{t('WorldDetail.paper.gallery.retry')}</Button> : undefined} /> : null}
      </>} />
  );
}

import { useTranslation } from 'react-i18next';
import { Button } from '@nimiplatform/kit/ui';
import { DesktopRecessedWell, DesktopStageContent } from '../../components/desktop-unified-stage-shell.js';
import type { SourceDetailData } from './source-detail-model.js';
import { SourceDetailSkeleton } from './source-detail-skeleton.js';
import { CharacterSourceDetailPage } from './source-detail-world-character-view.js';

type SourceDetailViewProps = {
  source: SourceDetailData;
  stats?: { friendsCount: number; likesCount: number } | null;
  loading: boolean;
  error: boolean;
  retrying?: boolean;
  onRetry?: () => void;
  primaryActionJoining?: boolean;
  onBack?: () => void;
  onOpenWorld: () => void;
  onPrimaryAction: () => void;
  onStartChat?: (initialComposerText?: string) => void;
};

export function SourceDetailView(props: SourceDetailViewProps) {
  const { t } = useTranslation();

  if (props.loading) {
    return <SourceDetailSkeleton />;
  }

  if (props.error) {
    return (
      <DesktopStageContent fillHeight contentClassName="justify-center">
        <DesktopRecessedWell
          padding="lg"
          className="mx-auto w-full max-w-md border-[color-mix(in_srgb,var(--nimi-status-danger)_28%,transparent)] text-center"
        >
          <p className="text-sm font-medium text-[var(--nimi-status-danger)]">{t('SourceDetail.error')}</p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {props.onRetry ? (
              <Button tone="primary" size="sm" onClick={props.onRetry} disabled={props.retrying}>
                {t('Common.retry')}
              </Button>
            ) : null}
            {props.onBack ? (
              <Button tone="secondary" size="sm" onClick={props.onBack}>
                {t('Common.back')}
              </Button>
            ) : null}
          </div>
        </DesktopRecessedWell>
      </DesktopStageContent>
    );
  }

  const sourceKey = JSON.stringify([props.source.sourceKind, props.source.worldId, props.source.sourceId, props.source.sourceHash]);
  return <CharacterSourceDetailPage key={sourceKey} {...props} source={props.source} />;
}

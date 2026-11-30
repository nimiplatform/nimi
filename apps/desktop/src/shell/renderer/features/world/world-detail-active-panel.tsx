import { useHomeNavigation, useHomeDestination } from '../../app-shell/providers/app-store.js';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@nimiplatform/kit/ui';
import { useAppStore } from '../../app-shell/providers/app-store';
import {
  DesktopStageContent,
  DesktopUnifiedStageLayout,
} from '../../components/desktop-unified-stage-shell.js';
import { WorldDetail } from './world-detail';
import { WorldDetailLoadingState } from './world-detail-template';
import { fetchWorldDisplayDetail, worldDisplayDetailQueryKey } from './world-detail-queries';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { createRealmWorldData } from './data/realm-world-data.js';

export function WorldDetailActivePanel() {
  const navigation = useHomeNavigation();
  const sdk = useDesktopRendererSdk();
  const { t } = useTranslation();
  const authStatus = useAppStore((state) => state.auth.status);
  const selectedWorldId = useHomeDestination().worldId ?? null;
  const selectedWorldInitialSubpage = useHomeDestination().worldSubpage ?? null;

  const realmBaseUrl = useAppStore((state) => String(state.runtimeDefaults?.realm.realmBaseUrl || '').replace(/\/$/, ''));
  const detail = useQuery({
    queryKey: worldDisplayDetailQueryKey(realmBaseUrl, selectedWorldId ?? ''),
    queryFn: () => fetchWorldDisplayDetail(selectedWorldId!, createRealmWorldData(sdk)),
    enabled: authStatus === 'authenticated' && Boolean(selectedWorldId),
    staleTime: 30_000,
  });

  if (!selectedWorldId) {
    return (
      <DesktopUnifiedStageLayout>
        <DesktopStageContent fillHeight contentClassName="items-center justify-center">
          <span className="text-sm text-[var(--nimi-text-muted)]">
            {t('WorldDetail.noWorldSelected', { defaultValue: 'No world selected' })}
          </span>
        </DesktopStageContent>
      </DesktopUnifiedStageLayout>
    );
  }

  if (!detail.data && detail.isPending) {
    return <WorldDetailLoadingState />;
  }

  if (!detail.data && detail.isError) {
    return (
      <DesktopUnifiedStageLayout>
        <DesktopStageContent fillHeight contentClassName="items-center justify-center gap-3">
          <span className="text-sm text-[var(--nimi-status-danger)]">
            {t('WorldDetail.error', { defaultValue: 'Failed to load world details' })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              tone="primary"
              size="sm"
              onClick={() => {
                void detail.refetch();
              }}
            >
              {t('NotificationPanel.refresh', { defaultValue: 'Refresh' })}
            </Button>
            <Button tone="secondary" size="sm" onClick={navigation.back}>
              {t('WorldDetail.backToList', { defaultValue: 'Back to List' })}
            </Button>
          </div>
        </DesktopStageContent>
      </DesktopUnifiedStageLayout>
    );
  }

  if (!detail.data) {
    return (
      <DesktopUnifiedStageLayout>
        <DesktopStageContent fillHeight contentClassName="items-center justify-center gap-3">
          <span className="text-sm text-[var(--nimi-text-muted)]">
            {t('WorldDetail.notFound', { defaultValue: 'World not found' })}
          </span>
          <Button tone="secondary" size="sm" onClick={navigation.back}>
            {t('WorldDetail.backToList', { defaultValue: 'Back to List' })}
          </Button>
        </DesktopStageContent>
      </DesktopUnifiedStageLayout>
    );
  }

  return <WorldDetail key={selectedWorldId} detail={detail.data} onRetry={() => { void detail.refetch(); }} onBack={navigation.back} initialSubpage={selectedWorldInitialSubpage} />;
}

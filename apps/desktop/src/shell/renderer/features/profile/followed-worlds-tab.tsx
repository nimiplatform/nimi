import { InlineAlert } from '@nimiplatform/kit/ui';
import { Heart } from 'lucide-react';
import { useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../app-shell/providers/app-store';
import { CompactWorldCard } from '../world/world-list-compact-card';
import { useFollowedWorlds } from '../world/world-follow-store-context.js';
import { useWorldSummaryBatches, worldSummaryBatches } from '../world/use-world-summary-batches.js';
import { ProfileDetailTabFallback } from '../relationship/profile-detail-view-content-shell.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { createRealmWorldData } from '../world/data/realm-world-data.js';

/**
 * Own-profile tab listing the worlds the signed-in user follows.
 *
 * Followed worlds are an account-scoped local projection (see
 * `world-follow-store`), so this surface only resolves for the current user;
 * it is not rendered on other people's profiles.
 */
export function FollowedWorldsTab() {
  const navigation = useHomeNavigation();
  const sdk = useDesktopRendererSdk();
  const { t } = useTranslation();
  const authStatus = useAppStore((state) => state.auth.status);

  const followed = useFollowedWorlds();

  const realmBaseUrl = useAppStore((state) => String(state.runtimeDefaults?.realm.realmBaseUrl || '').replace(/\/$/, ''));
  const realmWorldData = useMemo(() => createRealmWorldData(sdk), [sdk]);
  // Followed worlds are read by id; they never depend on a full catalog list being loaded.
  const summaries = useWorldSummaryBatches({ data: realmWorldData, realmBaseUrl,
    enabled: authStatus === 'authenticated' && followed.available && !followed.error, offline: false }, worldSummaryBatches(followed.ids));

  if (followed.ids.length === 0) {
    return (
      <div
        data-testid="profile-followed-worlds-empty"
        className="flex flex-col items-center justify-center gap-2 px-4 py-6 text-center"
      >
        <div className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]">
          <Heart size={20} aria-hidden="true" />
        </div>
        <div className="text-[14px] font-semibold text-[var(--nimi-text-primary)]">{t('Profile.followedWorldsEmptyTitle')}</div>
        <div className="max-w-[360px] text-xs leading-relaxed text-[var(--nimi-text-secondary)]">{t('Profile.followedWorldsEmptyBody')}</div>
        {followed.error ? (
          <div className="text-xs font-medium text-[var(--nimi-status-danger)]">{t('World.atlas.followed.error')}</div>
        ) : null}
      </div>
    );
  }

  if (summaries.loading) {
    return <ProfileDetailTabFallback />;
  }

  if (summaries.error && !summaries.worlds.length) {
    return (
      <InlineAlert tone="danger">
        {t('Profile.followedWorldsLoadError')}
      </InlineAlert>
    );
  }

  return (
    <div
      data-testid="profile-followed-worlds-grid"
      className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3"
    >
      {summaries.worlds.map((world) => (
        <CompactWorldCard
          key={world.id}
          world={world}
          view="grid"
          onOpen={() => navigation.push({ id: 'world-detail', worldId: world.id })}
          followed={followed.isFollowed(world.id)}
          followAvailable={followed.available}
          onToggleFollow={() => followed.toggle(world.id)}
        />
      ))}
    </div>
  );
}

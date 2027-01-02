import { useCallback, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Compass } from 'lucide-react';
import type { AgentCenterSession } from '@nimiplatform/kit/features/agent-center';
import type { NimiLifeSpaceSnapshot } from '@nimiplatform/sdk/app';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';

function formatSnapshotObservedTime(
  observedAt: NimiLifeSpaceSnapshot['observedAt'] | undefined,
  locale: string,
): string | null {
  if (!observedAt || typeof observedAt.seconds !== 'string') return null;
  const seconds = Number(observedAt.seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const nanos = typeof observedAt.nanos === 'number' && Number.isFinite(observedAt.nanos)
    ? observedAt.nanos
    : 0;
  const epochMs = seconds * 1_000 + Math.floor(nanos / 1_000_000);
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(epochMs));
  } catch {
    return null;
  }
}

export type PartnerLifeSpacePresenceProjection =
  | Readonly<{
      kind: 'shared';
      habitatTitle: string;
      placeLabel: string;
      activityLabel: string;
      partnerName: string | null;
    }>
  | Readonly<{
      kind: 'interacting';
      habitatTitle: string;
    }>
  | Readonly<{
      kind: 'located';
      habitatTitle: string;
      placeLabel: string;
      activityTitle: string | null;
      solitary: boolean;
    }>
  | Readonly<{
      kind: 'resting';
      habitatTitle: string;
      solitary: boolean;
    }>;

// @nimi-authority: rule.nimi.desktop.product-surfaces.partner-activity-and-use
export function projectPartnerLifeSpacePresence(
  snapshot: NimiLifeSpaceSnapshot,
  agentHandle: string,
): PartnerLifeSpacePresenceProjection | null {
  const resident = snapshot.residents.find(item => item.agentHandle === agentHandle);
  if (!resident) return null;
  const habitatTitle = snapshot.habitat.title;

  const activeShared = snapshot.sharedActivities.find(
    item => item.state === 'active'
      && (item.initiatorHandle === agentHandle || item.recipientHandle === agentHandle),
  );
  if (activeShared) {
    const peerHandle = activeShared.initiatorHandle === agentHandle
      ? activeShared.recipientHandle
      : activeShared.initiatorHandle;
    const peer = snapshot.residents.find(item => item.agentHandle === peerHandle);
    return {
      kind: 'shared',
      habitatTitle,
      placeLabel: activeShared.placeLabel,
      activityLabel: activeShared.activityLabel,
      partnerName: peer?.displayName ?? null,
    };
  }

  if (resident.current?.interaction) {
    return { kind: 'interacting', habitatTitle };
  }

  if (resident.current && (
    resident.current.habitatActivationId === snapshot.habitatActivationId
    || (!resident.current.placeId && !resident.current.habitatActivationId)
  )) {
    const placeLabel = resident.current.placeLabel
      || (resident.current.placeId === 'personal-quarter'
        ? snapshot.habitat.personalQuarter.name
        : snapshot.habitat.places.find(place => place.id === resident.current?.placeId)?.name)
      || resident.current.placeId;
    const rawTitle = resident.current.title?.trim() ?? '';
    const activityTitle = !rawTitle || rawTitle === 'Activity' ? null : rawTitle;
    return {
      kind: 'located',
      habitatTitle,
      placeLabel,
      activityTitle,
      solitary: resident.solitary,
    };
  }

  return {
    kind: 'resting',
    habitatTitle,
    solitary: resident.solitary,
  };
}

export function PartnerLifeSpacePresence(props: {
  readonly session: AgentCenterSession;
  readonly agentHandle: string | null | undefined;
  readonly accountId: string;
  readonly scopeKey: string;
}) {
  const { session, agentHandle, accountId, scopeKey } = props;
  const { t, i18n } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const sessionSnapshot = useSyncExternalStore(
    useCallback(listener => session.subscribe(listener), [session]),
    useCallback(() => session.getSnapshot(), [session]),
  );
  const lifeEnabled = sessionSnapshot.state.autonomy.enabled === true;

  const lifeSpaceQuery = useQuery({
    networkMode: 'always',
    queryKey: ['home-life-space-snapshot', accountId, scopeKey],
    queryFn: () => bindings.sdk.appProduct().lifeSpace.snapshot(),
    enabled: lifeEnabled && Boolean(agentHandle),
    staleTime: 15_000,
    refetchOnWindowFocus: 'always',
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
    retry: false,
  });

  if (!lifeEnabled || !agentHandle || !lifeSpaceQuery.data) {
    return null;
  }

  const presence = projectPartnerLifeSpacePresence(lifeSpaceQuery.data, agentHandle);
  if (!presence) {
    return null;
  }

  const renderDetailText = (): string => {
    switch (presence.kind) {
      case 'shared':
        return presence.partnerName
          ? t('runtimeConfig.partners.lifeSpace.sharedWith', {
              place: presence.placeLabel,
              partner: presence.partnerName,
              activity: presence.activityLabel,
            })
          : t('runtimeConfig.partners.lifeSpace.shared', {
              place: presence.placeLabel,
              activity: presence.activityLabel,
            });
      case 'interacting':
        return t('runtimeConfig.partners.lifeSpace.interacting');
      case 'located': {
        const base = !presence.placeLabel
          ? presence.activityTitle || t('runtimeConfig.partners.lifeSpace.active')
          : presence.activityTitle
            ? t('runtimeConfig.partners.lifeSpace.locatedActivity', {
                place: presence.placeLabel,
                activity: presence.activityTitle,
              })
            : t('runtimeConfig.partners.lifeSpace.located', { place: presence.placeLabel });
        return presence.solitary
          ? t('runtimeConfig.partners.lifeSpace.solitary', { detail: base })
          : base;
      }
      case 'resting': {
        const base = t('runtimeConfig.partners.lifeSpace.resting');
        return presence.solitary
          ? t('runtimeConfig.partners.lifeSpace.solitary', { detail: base })
          : base;
      }
    }
  };

  const observedTime = formatSnapshotObservedTime(lifeSpaceQuery.data.observedAt, i18n.language);

  return (
    <div
      data-testid="partner-life-space-presence"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-4 py-3"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Compass aria-hidden size={18} className="shrink-0 text-[var(--nimi-action-primary-bg)]" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <p className="truncate text-sm font-medium">
              {t('runtimeConfig.partners.lifeSpace.habitat', { habitat: presence.habitatTitle })}
            </p>
            {observedTime && (
              <span className="text-[11px] text-[var(--nimi-text-secondary)]">
                {t('runtimeConfig.partners.lifeSpace.observedAt', { time: observedTime })}
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-[var(--nimi-text-secondary)]">
            {renderDetailText()}
          </p>
          {lifeSpaceQuery.isRefetchError && (
            <p className="mt-1 flex items-center gap-2 text-xs text-[var(--nimi-status-warning)]">
              <span>{t('runtimeConfig.partners.lifeSpace.staleNotice')}</span>
              <button
                type="button"
                className="rounded-sm underline active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
                onClick={() => { void lifeSpaceQuery.refetch(); }}
              >
                {t('runtimeConfig.partners.lifeSpace.retryRefresh')}
              </button>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

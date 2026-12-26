import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery, type QueryStatus } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, InlineAlert, LoadingSkeleton, NimiText, SearchField, Toggle } from '@nimiplatform/kit/ui';
import { Check, ChevronDown, ChevronRight, Globe2, Info, Monitor, Radio, SearchX, ShieldCheck } from 'lucide-react';
import {
  AppPackageSourceClass,
  ReasonCode,
  RemoteAccessConnectionState,
  RemoteSourceAccessState,
  type CommittedAppRelease,
  type GetRemoteAccessStateResponse,
} from '@nimiplatform/sdk/runtime/wire-types';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { InlineFeedback } from '../../ui/feedback/inline-feedback.js';
import {
  listLocalDevelopmentRegistrations,
  localDevelopmentBridgeAvailable,
  resolveLocalDevelopmentTunnelLaunchSelector,
  type LocalDevelopmentRegistration,
} from '../local-development/local-development-bridge.js';
import { useHomeRemoteAccessQuery } from './home-remote-access-query.js';
import {
  confirmRemoteSourceWithBinding,
  decodeInstallationLaunchSelector,
  extractInstalledWakeCapableSelectors,
  extractTunnelInstallationCandidates,
  requiresTunnelInstallationBinding,
  resolveTunnelBindingSelection,
  type TunnelInstallationCandidate,
} from './home-remote-tunnel-binding.js';

type RemoteSource = GetRemoteAccessStateResponse['sources'][number];

const SOURCE_AVATAR_TONES = [
  { bg: 'color-mix(in srgb, var(--nimi-action-primary-bg) 12%, transparent)', fg: 'var(--nimi-action-primary-bg)' },
  { bg: 'color-mix(in srgb, var(--nimi-status-success) 13%, transparent)', fg: 'var(--nimi-status-success)' },
  { bg: 'color-mix(in srgb, var(--nimi-color-indigo) 13%, transparent)', fg: 'var(--nimi-color-indigo)' },
  { bg: 'color-mix(in srgb, var(--nimi-status-info) 13%, transparent)', fg: 'var(--nimi-status-info)' },
] as const;

function pickSourceTone(seed: string, officialManager: boolean, pending: boolean) {
  if (pending) {
    return {
      bg: 'var(--nimi-status-warning-soft-bg)',
      fg: 'var(--nimi-status-warning-soft-text)',
    };
  }
  if (officialManager) {
    return SOURCE_AVATAR_TONES[0];
  }
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return SOURCE_AVATAR_TONES[hash % SOURCE_AVATAR_TONES.length]!;
}

function sourceInitial(displayName: string) {
  const trimmed = displayName.trim();
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : '?';
}

function formatOriginHost(origin: string) {
  return origin.replace(/^https?:\/\//i, '');
}

// @nimi-authority: rule.nimi.runtime.remote-access.source-admission
// @nimi-authority: rule.nimi.runtime.remote-access.connection-management
export function HomeRemoteAccess({
  account,
  realm,
  primaryBindingId,
  primaryDisplayName = '',
  hasOtherBinding = false,
  primarySetupOpen = false,
  primaryAction,
  primaryDrawer,
  primaryError,
  thisRuntime,
  primaryStatus,
  validAfter,
}: {
  account: string;
  realm: string;
  primaryBindingId: string;
  primaryDisplayName?: string;
  hasOtherBinding?: boolean;
  primarySetupOpen?: boolean;
  primaryAction?: ReactNode;
  primaryDrawer?: ReactNode;
  primaryError?: string;
  thisRuntime: boolean;
  primaryStatus: QueryStatus;
  validAfter: string;
}) {
  const sdk = useDesktopRendererSdk();
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; message: string; technicalDetail?: string } | null>(null);
  const [search, setSearch] = useState('');
  const [showAccessHelp, setShowAccessHelp] = useState(false);
  const accessHelpId = useId();
  const [pauseRequest, setPauseRequest] = useState<{
    bindingId: string;
    clientId: string;
    sourceRevision: RemoteSource['sourceRevision'];
  } | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'connected' | 'paused'>('all');
  const [selectedTunnelSelectors, setSelectedTunnelSelectors] = useState<Record<string, string>>({});
  const submitting = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const query = useHomeRemoteAccessQuery();
  const primaryStateKnown = primaryStatus === 'success';
  const statusFailed = query.isError || primaryStatus === 'error';
  const statusPending = query.isPending || primaryStatus === 'pending';
  const destination = useHomeDestination();
  const navigation = useHomeNavigation();

  useEffect(() => {
    setSearch('');
    setFilter('all');
  }, [destination.connectionAppId, destination.connectionSourceId]);

  const sameBinding = Boolean(thisRuntime && primaryBindingId && query.data?.bindingId === primaryBindingId);
  const enabled = Boolean(query.data?.enabled && (sameBinding || !thisRuntime));
  const binding = enabled ? query.data?.bindingId || '' : primaryBindingId;
  const connectionsBySource = new Map<string, GetRemoteAccessStateResponse['connections']>();
  for (const connection of query.data?.connections ?? []) {
    const group = connectionsBySource.get(connection.clientId);
    if (group) group.push(connection);
    else connectionsBySource.set(connection.clientId, [connection]);
  }
  const isPendingSource = (source: RemoteSource) =>
    source.state === RemoteSourceAccessState.PENDING || source.state === RemoteSourceAccessState.CHANGED;
  const sourcePriority = (source: RemoteSource) =>
    isPendingSource(source) ? 2 : connectionsBySource.has(source.clientId) ? 1 : 0;

  const sources = sameBinding
    ? (query.data?.sources || [])
        .filter(
          (source) =>
            (!destination.connectionAppId || source.appId === destination.connectionAppId) &&
            (!destination.connectionSourceId || source.clientId === destination.connectionSourceId),
        )
        .sort((a, b) => sourcePriority(b) - sourcePriority(a))
    : [];

  const hasPendingTunnelSource = sources.some(
    (source) => isPendingSource(source) && requiresTunnelInstallationBinding(source),
  );
  const hasManagedBoundTunnelSource = sources.some(
    (source) => !isPendingSource(source) && Boolean(source.boundWakeLaunchSelector && source.boundWakeLaunchSelector.length > 0),
  );
  const tunnelInstallationsQuery = useQuery({
    queryKey: ['home-remote-tunnel-installations', realm, account],
    enabled: sameBinding && (hasPendingTunnelSource || hasManagedBoundTunnelSource),
    retry: false,
    queryFn: async (): Promise<{
      readonly releases: readonly CommittedAppRelease[];
      readonly localDevRegistrations: readonly LocalDevelopmentRegistration[];
    }> => {
      const apps = typeof sdk.machineProduct === 'function' ? sdk.machineProduct()?.apps : undefined;
      if (!apps || typeof apps.listCommittedAppReleases !== 'function') {
        throw new Error('Committed App releases unavailable');
      }
      const [response, localDevRegistrations] = await Promise.all([
        apps.listCommittedAppReleases({}),
        localDevelopmentBridgeAvailable()
          ? listLocalDevelopmentRegistrations().catch(() => [] as LocalDevelopmentRegistration[])
          : Promise.resolve([] as LocalDevelopmentRegistration[]),
      ]);
      if (response.reasonCode !== ReasonCode.ACTION_EXECUTED) {
        throw new Error(`Committed App releases unavailable: ${String(response.reasonCode)}`);
      }
      return {
        releases: response.releases,
        localDevRegistrations,
      };
    },
  });

  const api = sdk.accountProduct().remoteAccess;
  async function action(work: () => Promise<{ state?: GetRemoteAccessStateResponse; auditDiagnostic?: unknown } | undefined>, successMessage?: string) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await work();
      if (!mounted.current || !result) return;
      if (result.auditDiagnostic) setFeedback({ kind: 'info', message: t('Settings.remoteAccess.audit') });
      await query.refetch();
      if (mounted.current && successMessage && !result.auditDiagnostic) {
        setFeedback({ kind: 'info', message: successMessage });
      }
    } catch (reason) {
      if (mounted.current) {
        setFeedback({
          kind: 'error',
          message: t('Settings.remoteAccess.error'),
          technicalDetail: extractNimiErrorFields(reason).reasonCode || undefined,
        });
      }
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const activationPending = Boolean(validAfter) && Date.parse(validAfter) > Date.now();
  const listening = enabled && !activationPending && query.data?.connectionState === RemoteAccessConnectionState.LISTENING;
  const connectedPeers = sameBinding ? query.data?.connectedPeers ?? 0 : 0;

  const activeStatusSummary = activationPending
    ? t('Settings.remoteAccess.activationPending')
    : listening
      ? connectedPeers > 0
        ? t('Settings.remoteAccess.activePeers')
        : t('Settings.remoteAccess.listening')
      : query.data?.connectionState === RemoteAccessConnectionState.CONNECTING
        ? t('Settings.remoteAccess.connecting')
        : t('Settings.remoteAccess.unavailable');

  const remoteSubtitle = statusFailed
    ? t('Settings.remoteAccess.statusUnavailable')
    : statusPending
      ? t('Settings.remoteAccess.loading')
      : !enabled
        ? t('Settings.remoteAccess.offSummary')
        : activeStatusSummary;

  const switchStatusText = busy
    ? t('Settings.remoteAccess.working')
    : statusFailed
      ? t('Settings.remoteAccess.unavailableShort')
      : statusPending
        ? t('Settings.remoteAccess.loadingShort')
        : !enabled
          ? t('Settings.remoteAccess.offShort')
          : activationPending
            ? t('Settings.remoteAccess.activationPendingShort')
            : listening
              ? connectedPeers > 0
                ? t('Settings.remoteAccess.connectedShort', { count: connectedPeers })
                : t('Settings.remoteAccess.listeningShort')
              : query.data?.connectionState === RemoteAccessConnectionState.CONNECTING
                ? t('Settings.remoteAccess.connectingShort')
                : t('Settings.remoteAccess.unavailableShort');

  const filters = [
    { id: 'all', label: t('Settings.remoteAccess.all'), count: sources.length, pendingAccent: false },
    { id: 'pending', label: t('Settings.remoteAccess.pendingFilter'), count: sources.filter(isPendingSource).length, pendingAccent: true },
    {
      id: 'connected',
      label: t('Settings.remoteAccess.connected'),
      count: sources.filter((source) => connectionsBySource.has(source.clientId)).length,
      pendingAccent: false,
    },
    {
      id: 'paused',
      label: t('Settings.remoteAccess.paused'),
      count: sources.filter((source) => source.state === RemoteSourceAccessState.PAUSED).length,
      pendingAccent: false,
    },
  ] as const;

  const searchText = search.trim().toLocaleLowerCase(i18n.language);
  const visibleSources = sources.filter((source) => {
    const matchesFilter =
      filter === 'all' ||
      (filter === 'pending' && isPendingSource(source)) ||
      (filter === 'connected' && connectionsBySource.has(source.clientId)) ||
      (filter === 'paused' && source.state === RemoteSourceAccessState.PAUSED);
    return (
      matchesFilter &&
      (!searchText ||
        [source.displayName, source.origin, source.appId].some((value) => value.toLocaleLowerCase(i18n.language).includes(searchText)))
    );
  });

  const visiblePending = visibleSources.filter(isPendingSource);
  const visibleManaged = visibleSources.filter((source) => !isPendingSource(source));
  const hasVisibleLiveConnections = visibleManaged.some((source) => connectionsBySource.has(source.clientId));

  const recordsKnown = sameBinding && query.isSuccess;
  const pauseSource = primaryStateKnown && recordsKnown && pauseRequest?.bindingId === primaryBindingId
    ? visibleManaged.find((source) => source.clientId === pauseRequest.clientId
      && source.sourceRevision === pauseRequest.sourceRevision && source.state === RemoteSourceAccessState.ALLOWED)
    : undefined;
  const pauseCount = pauseSource ? connectionsBySource.get(pauseSource.clientId)?.length ?? 0 : 0;

  useEffect(() => {
    if (pauseRequest && !pauseSource) setPauseRequest(null);
  }, [pauseRequest, pauseSource]);

  function changeAccess(source: RemoteSource, confirmed = false) {
    const paused = source.state !== RemoteSourceAccessState.PAUSED;
    const { clientId, sourceRevision, displayName } = source;
    const needsCheck = paused && !confirmed;
    const askToPause = () => setPauseRequest({ bindingId: primaryBindingId, clientId, sourceRevision });
    if (needsCheck && connectionsBySource.has(clientId)) {
      askToPause();
      return;
    }
    setPauseRequest(null);
    void action(async () => {
      if (needsCheck) {
        // A connection may have arrived since the last poll. Never infer idle from a failed read.
        const { data, isSuccess } = await query.refetch();
        if (!mounted.current || !isSuccess || data.bindingId !== primaryBindingId) return;
        const current = data.sources.find((item) => item.clientId === clientId);
        if (current?.state !== RemoteSourceAccessState.ALLOWED || current.sourceRevision !== sourceRevision) return;
        if (data.connections.some((connection) => connection.clientId === clientId)) {
          askToPause();
          return;
        }
      }
      return api.setRemoteSourcePaused({ clientId, paused, expectedBindingId: primaryBindingId });
    }, paused
      ? t('Settings.remoteAccess.pauseSuccess', { name: displayName })
      : t('Settings.remoteAccess.resumeSuccess', { name: displayName }));
  }

  const toggleDisabled = busy || query.isError || !primaryStateKnown || !query.data || !binding || (!enabled && !thisRuntime);

  const heroAmbientStyle: CSSProperties =
    thisRuntime && listening && !query.isError
      ? {
          backgroundImage:
            'radial-gradient(540px 180px at 94% -10%, color-mix(in srgb, var(--nimi-status-success) 10%, transparent), transparent 65%), radial-gradient(420px 150px at 8% -15%, color-mix(in srgb, var(--nimi-action-primary-bg) 8%, transparent), transparent 65%)',
        }
      : thisRuntime
        ? {
            backgroundImage:
              'radial-gradient(500px 160px at 10% -15%, color-mix(in srgb, var(--nimi-action-primary-bg) 8%, transparent), transparent 65%)',
          }
        : {
            backgroundImage:
              'radial-gradient(480px 160px at 92% -15%, color-mix(in srgb, var(--nimi-text-muted) 7%, transparent), transparent 65%)',
          };

  const nonPrimaryTitle =
    primaryStatus === 'pending'
      ? t('Settings.remoteAccess.loadingPrimaryTitle')
      : primaryStatus === 'error'
        ? t('Settings.remoteAccess.errorPrimaryTitle')
        : hasOtherBinding
          ? t('Settings.remoteAccess.otherTitle')
          : t('Settings.remoteAccess.unboundTitle');

  const nonPrimaryDescription =
    primaryStatus === 'pending'
      ? t('Settings.remoteAccess.loading')
      : primaryStatus === 'error'
        ? primaryError || t('Settings.remoteAccess.error')
        : hasOtherBinding
          ? t('Settings.remoteAccess.otherPrimarySummary', { name: primaryDisplayName || t('Settings.connections.anotherPC') })
          : t('Settings.remoteAccess.unboundSummary');

  return (
    <div className="min-w-0 space-y-6">
      {/* Unified Consumer-Grade Device Hero Card */}
      <section
        aria-label={t('Settings.remoteAccess.sectionLabel')}
        style={heroAmbientStyle}
        className="desktop-recessed-well overflow-hidden"
      >
        <div className="space-y-5 p-5">
          {thisRuntime ? (
            <>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-1 items-center gap-4">
                  <div
                    className={`relative flex size-12 shrink-0 items-center justify-center rounded-[var(--nimi-radius-md)] ${
                      listening && !query.isError
                        ? 'bg-[var(--nimi-status-success-soft-bg)] text-[var(--nimi-status-success-soft-text)]'
                        : 'bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_11%,transparent)] text-[var(--nimi-action-primary-bg)]'
                    }`}
                  >
                    <Monitor size={22} aria-hidden="true" />
                    {listening && !query.isError ? (
                      <span
                        className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full bg-[var(--nimi-surface-panel)] shadow-sm"
                        aria-hidden="true"
                      >
                        <span className="size-2 rounded-full bg-[var(--nimi-status-success)]" />
                      </span>
                    ) : null}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <NimiText as="h3" role="section-title" className="truncate text-[1.0625rem]">
                        {primaryDisplayName || t('Settings.remoteAccess.primaryFallbackTitle')}
                      </NimiText>
                      <span className="text-xs font-medium text-[var(--nimi-action-primary-bg)]">{t('Settings.remoteAccess.thisPcTag')}</span>
                    </div>
                    <NimiText role="helper" className="leading-relaxed">
                      {remoteSubtitle}
                    </NimiText>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-3 self-end sm:self-center">
                  <div className="text-right">
                    <div className="text-[0.8125rem] font-medium text-[var(--nimi-text-primary)]">{t('Settings.remoteAccess.remoteLabel')}</div>
                    <div
                      className={`text-xs font-medium tabular-nums ${
                        listening && !query.isError
                          ? 'text-[var(--nimi-status-success)]'
                          : enabled && !query.isError
                            ? 'text-[var(--nimi-status-warning-soft-text)]'
                            : 'text-[var(--nimi-text-muted)]'
                      }`}
                    >
                      {switchStatusText}
                    </div>
                  </div>
                  <Toggle
                    checked={enabled}
                    disabled={toggleDisabled}
                    ariaLabel={enabled ? t('Settings.remoteAccess.disable') : t('Settings.remoteAccess.enable')}
                    className={enabled && listening ? 'data-[state=checked]:bg-[var(--nimi-status-success)]' : undefined}
                    onValueChange={(nextEnabled) =>
                      void action(() => api.setRemoteAccessEnabled({ enabled: nextEnabled, expectedBindingId: binding }))
                    }
                  />
                </div>
              </div>

              {primaryDrawer}

              <div className="border-t border-[var(--nimi-border-subtle)] pt-3.5 text-xs leading-relaxed text-[var(--nimi-text-muted)]">
                {t('Settings.remoteAccess.runtimeHint')}
                {enabled && !query.isError ? ` ${t('Settings.remoteAccess.disableHint')}` : ''}
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-1 items-center gap-4">
                  <div className="flex size-12 shrink-0 items-center justify-center rounded-[var(--nimi-radius-md)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-secondary)]">
                    <Monitor size={22} aria-hidden="true" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <NimiText as="h3" role="section-title" className="text-base">
                      {nonPrimaryTitle}
                    </NimiText>
                    <NimiText role="helper" className="leading-relaxed">
                      {nonPrimaryDescription}
                    </NimiText>
                  </div>
                </div>
                {primaryAction ? <div className="shrink-0 self-start sm:self-center">{primaryAction}</div> : null}
              </div>

              {primaryDrawer}

              {!primarySetupOpen && !statusPending ? (
                <div className="flex items-center justify-between gap-4 border-t border-[var(--nimi-border-subtle)] pt-4">
                  <div className="flex min-w-0 items-center gap-2 text-[0.8125rem] text-[var(--nimi-text-muted)]">
                    <Radio size={15} className="shrink-0 opacity-60" aria-hidden="true" />
                    <span className="shrink-0">{t('Settings.remoteAccess.remoteLabel')}</span>
                    <span className="opacity-45" aria-hidden="true">
                      ·
                    </span>
                    <span className="truncate text-xs">
                      {primaryStatus === 'error' ? t('Settings.remoteAccess.unavailable') : t('Settings.remoteAccess.primaryLocked')}
                    </span>
                  </div>
                  <Toggle
                    checked={enabled}
                    disabled={toggleDisabled}
                    ariaLabel={enabled ? t('Settings.remoteAccess.disable') : t('Settings.remoteAccess.enable')}
                    onValueChange={(nextEnabled) =>
                      void action(() => api.setRemoteAccessEnabled({ enabled: nextEnabled, expectedBindingId: binding }))
                    }
                  />
                </div>
              ) : null}
            </>
          )}

          {query.isError ? (
            <div className="space-y-2 border-t border-[var(--nimi-border-subtle)] pt-4">
              <InlineFeedback
                feedback={{
                  kind: 'error',
                  message: t('Settings.remoteAccess.error'),
                  technicalDetail:
                    extractNimiErrorFields(query.error).reasonCode || (query.error instanceof Error ? query.error.message : undefined),
                }}
              />
              <Button tone="secondary" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
                {t('Settings.remoteAccess.retry')}
              </Button>
            </div>
          ) : null}

          {feedback ? (
            <div className="border-t border-[var(--nimi-border-subtle)] pt-4">
              <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />
            </div>
          ) : null}
        </div>
      </section>

      {/* Floating-Header External Applications & Live Connections Section */}
      <section className="min-w-0 space-y-4" aria-label={t('Settings.remoteAccess.applicationAccess')}>
        <div className="flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3.5">
            <div className="flex items-center gap-1">
              <NimiText as="h3" role="section-title" className="text-[0.9375rem]">
                {t('Settings.remoteAccess.applicationAccess')}
              </NimiText>
              <Button
                tone="ghost"
                size="sm"
                leadingIcon={<Info size={14} aria-hidden="true" />}
                aria-expanded={showAccessHelp}
                aria-controls={accessHelpId}
                onClick={() => setShowAccessHelp((open) => !open)}
                className="px-2 text-xs text-[var(--nimi-text-secondary)]"
              >
                {t('Settings.remoteAccess.accessHelp')}
              </Button>
            </div>

            {sources.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('Settings.remoteAccess.filterByAccessStatus')}>
                {filters.map((item) => {
                  const selected = filter === item.id;
                  const showDot = item.pendingAccent && item.count > 0;
                  return (
                    <Button
                      key={item.id}
                      tone={selected ? 'secondary' : 'ghost'}
                      size="sm"
                      aria-pressed={selected}
                      onClick={() => setFilter(item.id)}
                      className="min-h-7 px-2.5 text-xs font-medium"
                    >
                      {showDot ? <span className="size-1.5 rounded-full bg-[var(--nimi-status-warning)]" aria-hidden="true" /> : null}
                      <span>{item.label}</span>
                      {recordsKnown ? (
                        <span className="text-[0.6875rem] tabular-nums text-[var(--nimi-text-muted)]">{item.count}</span>
                      ) : null}
                    </Button>
                  );
                })}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {destination.connectionAppId || destination.connectionSourceId ? (
              <Button
                tone="ghost"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setFilter('all');
                  void navigation.push({ id: 'connections' });
                }}
              >
                {t('Settings.remoteAccess.showAllAccessSources')}
              </Button>
            ) : null}

            {sources.length > 0 ? (
              <div className="w-full sm:w-52">
                <SearchField
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onClear={() => setSearch('')}
                  clearLabel={t('Settings.remoteAccess.clearSearch')}
                  placeholder={t('Settings.remoteAccess.searchAppsOrOrigins')}
                  aria-label={t('Settings.remoteAccess.searchAccessSources')}
                />
              </div>
            ) : null}
          </div>
        </div>

        <p id={accessHelpId} hidden={!showAccessHelp} className="px-1 text-sm leading-relaxed text-[var(--nimi-text-secondary)]">
          {t('Settings.remoteAccess.once')}
        </p>

        {query.isError && sources.length > 0 ? (
          <InlineAlert tone="warning">
            {t('Settings.remoteAccess.staleRecords')}
          </InlineAlert>
        ) : null}

        {visiblePending.length > 0 ? (
          <div className="space-y-3">
            {visiblePending.map((source) => (
              <PendingSourceCard
                key={source.clientId}
                source={source}
                t={t}
                disabled={busy || query.isError || !primaryStateKnown}
                committedReleases={tunnelInstallationsQuery.data?.releases ?? []}
                localDevRegistrations={tunnelInstallationsQuery.data?.localDevRegistrations ?? []}
                releasesLoading={tunnelInstallationsQuery.isPending}
                releasesError={tunnelInstallationsQuery.isError}
                onRetryReleases={() => void tunnelInstallationsQuery.refetch()}
                selectedTunnelSelector={selectedTunnelSelectors[source.clientId]}
                onSelectTunnelSelector={(launchSelector) =>
                  setSelectedTunnelSelectors((prev) => ({ ...prev, [source.clientId]: launchSelector }))
                }
                onAllow={(boundWakeLaunchSelector) =>
                  void action(async () => {
                    const resolvedSelector = boundWakeLaunchSelector?.startsWith('dev-project-')
                      ? await resolveLocalDevelopmentTunnelLaunchSelector(boundWakeLaunchSelector)
                      : boundWakeLaunchSelector;
                    return confirmRemoteSourceWithBinding(api, {
                      pendingRequestId: source.pendingRequestId,
                      expectedBindingId: primaryBindingId,
                      ...(resolvedSelector ? { boundWakeLaunchSelector: resolvedSelector } : {}),
                    });
                  })
                }
                onReject={() =>
                  void action(() => api.rejectRemoteSource({ pendingRequestId: source.pendingRequestId, expectedBindingId: primaryBindingId }))
                }
              />
            ))}
          </div>
        ) : null}

        {visibleManaged.length > 0 ? (() => {
          const installedWakeSelectors = extractInstalledWakeCapableSelectors(
            tunnelInstallationsQuery.data?.releases ?? [],
          );
          return (
          <div className="desktop-recessed-well divide-y divide-[var(--nimi-border-subtle)] overflow-hidden">
            {visibleManaged.map((source) => {
              const boundWakeSelectorText = decodeInstallationLaunchSelector(source.boundWakeLaunchSelector);
              const wakeSupported = Boolean(boundWakeSelectorText && installedWakeSelectors.has(boundWakeSelectorText));
              return (
              <ManagedSourceRow
                key={source.clientId}
                source={source}
                locale={i18n.language}
                t={t}
                connections={(connectionsBySource.get(source.clientId) ?? [])
                  .sort(
                    (a, b) =>
                      Number(a.connectedAt?.seconds ?? 0) - Number(b.connectedAt?.seconds ?? 0) ||
                      (a.connectedAt?.nanos ?? 0) - (b.connectedAt?.nanos ?? 0) ||
                      a.connectionId.localeCompare(b.connectionId),
                  )}
                disabled={busy || query.isError || !primaryStateKnown}
                onPause={() => changeAccess(source)}
                onEnd={(connectionId) =>
                  void action(() => api.disconnectRemoteConnection({ connectionId, expectedBindingId: primaryBindingId }), t('Settings.remoteAccess.ended'))
                }
                onToggleRemoteWake={
                  wakeSupported && source.boundWakeLaunchSelector && source.boundWakeLaunchSelector.length > 0
                    ? (allowRemoteWake) =>
                        void action(() =>
                          api.setInstalledAppRemoteWakePolicy({
                            launchSelector: source.boundWakeLaunchSelector.slice(),
                            allowRemoteWake,
                            expectedBindingId: primaryBindingId,
                          }),
                        )
                    : undefined
                }
              />
              );
            })}
          </div>
          );
        })() : null}

        {hasVisibleLiveConnections ? (
          <p className="px-1 text-xs leading-relaxed text-[var(--nimi-text-muted)]">{t('Settings.remoteAccess.connectionHint')}</p>
        ) : null}

        {recordsKnown && visibleSources.length === 0 ? (
          <div className="desktop-recessed-well flex flex-col items-center gap-2.5 px-6 py-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-[var(--nimi-radius-md)] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,transparent)] text-[var(--nimi-action-primary-bg)]">
              {sources.length === 0 ? <Globe2 size={18} aria-hidden="true" /> : <SearchX size={18} aria-hidden="true" />}
            </div>
            <NimiText role="label">
              {sources.length === 0
                ? destination.connectionAppId || destination.connectionSourceId
                  ? t('Settings.remoteAccess.noSourceRecord')
                  : t('Settings.remoteAccess.empty')
                : t('Settings.remoteAccess.noMatchingSources')}
            </NimiText>
            <NimiText role="helper" className="max-w-sm">
              {sources.length === 0
                ? t('Settings.remoteAccess.firstRequestHint')
                : t('Settings.remoteAccess.noSearchResultsHint')}
            </NimiText>
            {sources.length > 0 ? (
              <Button
                tone="ghost"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setFilter('all');
                }}
              >
                {t('Settings.remoteAccess.clearFilters')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {!recordsKnown && sources.length === 0 ? (
          statusFailed ? (
            <InlineAlert tone="danger">{t('Settings.remoteAccess.error')}</InlineAlert>
          ) : statusPending ? (
            <div className="desktop-recessed-well p-4">
              <LoadingSkeleton lines={2} label={t('Settings.remoteAccess.loading')} />
            </div>
          ) : (
            <div className="desktop-recessed-well flex flex-col items-center gap-2.5 px-6 py-8 text-center">
              <div className="flex size-10 items-center justify-center rounded-[var(--nimi-radius-md)] bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]">
                <ShieldCheck size={18} aria-hidden="true" />
              </div>
              <NimiText role="label">
                {primaryStateKnown && !thisRuntime
                  ? t('Settings.remoteAccess.bindForAccess')
                  : t('Settings.remoteAccess.enableForAccess')}
              </NimiText>
            </div>
          )
        ) : null}
      </section>
      <ConfirmDialog
        open={Boolean(pauseSource)}
        title={pauseSource && t('Settings.remoteAccess.pauseTitle', { name: pauseSource.displayName })}
        message={(
          <div className="space-y-2 leading-relaxed">
            {pauseCount > 0 ? <p>{t('Settings.remoteAccess.pauseConnections', { count: pauseCount })}</p> : null}
            <p>{t('Settings.remoteAccess.pauseHint')}</p>
          </div>
        )}
        confirmLabel={t('Settings.remoteAccess.pause')}
        confirmTone="primary"
        cancelLabel={t('Common.cancel')}
        onConfirm={() => { if (pauseSource) changeAccess(pauseSource, true); }}
        onClose={() => setPauseRequest(null)}
      />
    </div>
  );
}

function formatTunnelCandidateSummary(
  candidate: TunnelInstallationCandidate,
  t: ReturnType<typeof useTranslation>['t'],
  includeDistinguisher: boolean,
): string {
  const sourceLabel = candidate.isLocalDevelopment
    ? t('Settings.remoteAccess.tunnelSourceDeveloperMode')
    : candidate.sourceClass === AppPackageSourceClass.VERIFIED
      ? t('Settings.remoteAccess.tunnelSourceVerified')
      : t('Settings.remoteAccess.tunnelSourceImported');
  const parts = [candidate.displayName];
  if (candidate.version) parts.push(`v${candidate.version}`);
  parts.push(sourceLabel);
  if (includeDistinguisher) {
    parts.push(candidate.releaseRef || candidate.launchSelector.slice(0, 12));
  }
  return parts.join(' · ');
}

function PendingSourceCard({
  source,
  t,
  disabled,
  committedReleases,
  localDevRegistrations,
  releasesLoading,
  releasesError,
  onRetryReleases,
  selectedTunnelSelector,
  onSelectTunnelSelector,
  onAllow,
  onReject,
}: {
  source: RemoteSource;
  t: ReturnType<typeof useTranslation>['t'];
  disabled: boolean;
  committedReleases: readonly CommittedAppRelease[];
  localDevRegistrations: readonly LocalDevelopmentRegistration[];
  releasesLoading: boolean;
  releasesError: boolean;
  onRetryReleases: () => void;
  selectedTunnelSelector?: string;
  onSelectTunnelSelector: (launchSelector: string) => void;
  onAllow: (boundWakeLaunchSelector?: string) => void;
  onReject: () => void;
}) {
  const tone = pickSourceTone(source.clientId, source.officialManager, true);
  const scopeText = source.officialManager
    ? t('Settings.remoteAccess.managerScope')
    : source.appAccess.includes('runtime.consume')
      ? t('Settings.remoteAccess.appScope')
      : t('Settings.remoteAccess.scopedAppScope');
  const requiresTunnel = requiresTunnelInstallationBinding(source);
  const tunnelCandidates = requiresTunnel
    ? extractTunnelInstallationCandidates(source.appId, committedReleases, localDevRegistrations)
    : [];
  const tunnelBinding = resolveTunnelBindingSelection({
    requiresTunnel,
    loading: releasesLoading,
    error: releasesError,
    candidates: tunnelCandidates,
    selectedLaunchSelector: selectedTunnelSelector,
  });
  const baseLabels = new Set<string>();
  let needsDistinguisher = false;
  for (const candidate of tunnelBinding.candidates) {
    const key = `${candidate.displayName}\0${candidate.version}\0${candidate.sourceClass}`;
    if (baseLabels.has(key)) {
      needsDistinguisher = true;
      break;
    }
    baseLabels.add(key);
  }
  const allowDisabled = disabled || !source.pendingRequestId || !tunnelBinding.canApprove;

  return (
    <article
      style={{
        backgroundImage:
          'radial-gradient(460px 140px at 0% 0%, color-mix(in srgb, var(--nimi-status-warning) 9%, transparent), transparent 70%)',
      }}
      className="space-y-4 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-status-warning-soft-border)] bg-[var(--nimi-surface-panel)] p-4"
      data-testid={`remote-source:${source.clientId}`}
      aria-label={source.displayName}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3.5">
          <div
            style={{ backgroundColor: tone.bg, color: tone.fg }}
            className="flex size-10 shrink-0 items-center justify-center rounded-[var(--nimi-radius-md)] text-[0.9375rem] font-semibold"
          >
            {source.officialManager ? <ShieldCheck size={19} aria-hidden="true" /> : sourceInitial(source.displayName)}
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <NimiText as="h4" role="label" className="break-words text-[var(--nimi-text-primary)]">
                {source.displayName}
              </NimiText>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--nimi-status-warning-soft-text)]">
                <span className="size-1.5 rounded-full bg-[var(--nimi-status-warning)]" aria-hidden="true" />
                {source.state === RemoteSourceAccessState.CHANGED ? t('Settings.remoteAccess.changed') : t('Settings.remoteAccess.pending')}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--nimi-text-muted)]">
              <span className="font-mono break-all select-text">{formatOriginHost(source.origin)}</span>
              <span className="opacity-50" aria-hidden="true">
                ·
              </span>
              <span>{source.officialManager ? t('Settings.remoteAccess.manager') : t('Settings.remoteAccess.app')}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button tone="secondary" size="sm" disabled={disabled || !source.pendingRequestId} onClick={onReject}>
            {t('Settings.remoteAccess.reject')}
          </Button>
          <Button
            tone="primary"
            size="sm"
            disabled={allowDisabled}
            onClick={() => onAllow(tunnelBinding.selectedLaunchSelector)}
          >
            {t('Settings.remoteAccess.allow')}
          </Button>
        </div>
      </div>

      <div className="space-y-2.5 pl-0 sm:pl-[58px]">
        <NimiText role="body" className="text-[0.8125rem] leading-relaxed text-[var(--nimi-text-secondary)]">
          {scopeText}
        </NimiText>

        {!source.officialManager ? (
          source.appAccess.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5" aria-label={t('Settings.remoteAccess.scope')}>
              {source.appAccess.map((domain) => (
                <li
                  key={domain}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-2.5 py-1 text-xs font-medium text-[var(--nimi-text-primary)]"
                >
                  <Check size={12} className="shrink-0 text-[var(--nimi-action-primary-bg)]" aria-hidden="true" />
                  <span>{t(`Settings.remoteAccess.domains.${domain.replaceAll('.', '_')}`, { defaultValue: domain })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <NimiText role="helper">{t('Settings.remoteAccess.noAccessScopeDeclared')}</NimiText>
          )
        ) : null}

        {tunnelBinding.required ? (
          <div
            data-testid={`remote-tunnel-binding:${source.clientId}`}
            className="space-y-2 rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3"
          >
            {tunnelBinding.status === 'loading' ? (
              <NimiText role="helper">{t('Settings.remoteAccess.tunnelBindingLoading')}</NimiText>
            ) : tunnelBinding.status === 'error' ? (
              <InlineAlert
                tone="warning"
                action={(
                  <Button tone="secondary" size="sm" onClick={onRetryReleases}>
                    {t('Settings.remoteAccess.tunnelBindingRetry')}
                  </Button>
                )}
              >
                {t('Settings.remoteAccess.tunnelBindingError')}
              </InlineAlert>
            ) : tunnelBinding.status === 'no-installations' ? (
              <InlineAlert tone="warning" data-testid={`remote-tunnel-binding-empty:${source.clientId}`}>
                {t('Settings.remoteAccess.tunnelInstallRequired')}
              </InlineAlert>
            ) : tunnelBinding.status === 'single-auto-selected' ? (
              <div
                data-testid={`remote-tunnel-binding-single:${source.clientId}`}
                className="flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <span className="font-medium text-[var(--nimi-text-secondary)]">{t('Settings.remoteAccess.tunnelBindingSingleTitle')}</span>
                <span className="font-medium text-[var(--nimi-text-primary)]">
                  {formatTunnelCandidateSummary(tunnelBinding.candidates[0]!, t, false)}
                </span>
              </div>
            ) : (
              <fieldset
                data-testid={`remote-tunnel-binding-picker:${source.clientId}`}
                className="space-y-2 border-0 p-0"
              >
                <legend className="text-xs font-medium text-[var(--nimi-text-primary)]">
                  {t('Settings.remoteAccess.tunnelBindingPickerTitle')}
                </legend>
                {tunnelBinding.status === 'choice-required' ? (
                  <p className="text-xs text-[var(--nimi-text-muted)]">{t('Settings.remoteAccess.tunnelBindingPickerHint')}</p>
                ) : null}
                <div className="space-y-1.5" role="radiogroup" aria-label={t('Settings.remoteAccess.tunnelBindingPickerTitle')}>
                  {tunnelBinding.candidates.map((candidate) => {
                    const checked = tunnelBinding.selectedLaunchSelector === candidate.launchSelector;
                    return (
                      <label
                        key={candidate.launchSelector}
                        className="flex cursor-pointer items-center gap-2 rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-2.5 py-1.5 text-xs text-[var(--nimi-text-primary)]"
                      >
                        <input
                          type="radio"
                          name={`remote-tunnel-binding-${source.clientId}`}
                          value={candidate.launchSelector}
                          checked={checked}
                          disabled={disabled}
                          onChange={() => onSelectTunnelSelector(candidate.launchSelector)}
                        />
                        <span>{formatTunnelCandidateSummary(candidate, t, needsDistinguisher)}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs text-[var(--nimi-text-muted)]">
          <span>
            {t('Settings.remoteAccess.once')} {!source.officialManager ? t('Settings.remoteAccess.unsupported') : ''}
            {!source.officialManager && source.appAccess.includes('remote.tunnel') ? ` ${t('Settings.remoteAccess.remoteTunnelWakeNote')}` : ''}
          </span>
          {source.capabilityContractRefs.length > 0 ? (
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-1 rounded-sm font-medium text-[var(--nimi-text-secondary)] transition-colors hover:text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] [&::-webkit-details-marker]:hidden">
                <ChevronRight size={12} className="shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
                <span>
                  {t('Settings.remoteAccess.capability')} ({source.capabilityContractRefs.length})
                </span>
              </summary>
              <div className="mt-1.5 rounded-lg bg-[var(--nimi-surface-panel)] px-2.5 py-1.5 font-mono text-[0.6875rem] break-all text-[var(--nimi-text-secondary)]">
                {source.capabilityContractRefs.join(', ')}
              </div>
            </details>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function ManagedSourceRow({
  source,
  connections,
  locale,
  t,
  disabled,
  onPause,
  onEnd,
  onToggleRemoteWake,
}: {
  source: RemoteSource;
  connections: GetRemoteAccessStateResponse['connections'];
  locale: string;
  t: ReturnType<typeof useTranslation>['t'];
  disabled: boolean;
  onPause: () => void;
  onEnd: (connectionId: string) => void;
  onToggleRemoteWake?: (allowRemoteWake: boolean) => void;
}) {
  const paused = source.state === RemoteSourceAccessState.PAUSED;
  const accessAction = paused ? t('Settings.remoteAccess.resume') : t('Settings.remoteAccess.pause');
  const [expanded, setExpanded] = useState(false);
  const tone = pickSourceTone(source.clientId, source.officialManager, false);
  const hasBoundWakeSelector = Boolean(source.boundWakeLaunchSelector && source.boundWakeLaunchSelector.length > 0 && onToggleRemoteWake);
  const remoteWakeAllowed = Boolean(source.remoteWakeAllowed);

  return (
    <article
      className="px-4 py-3.5 transition-colors hover:bg-[color-mix(in_srgb,var(--nimi-surface-card)_45%,var(--nimi-surface-panel))]"
      data-testid={`remote-source:${source.clientId}`}
      aria-label={source.displayName}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3.5">
          <div
            style={paused ? undefined : { backgroundColor: tone.bg, color: tone.fg }}
            className={`flex size-10 shrink-0 items-center justify-center rounded-[var(--nimi-radius-md)] text-sm font-semibold ${
              paused ? 'bg-[var(--nimi-surface-card)] text-[var(--nimi-text-muted)]' : ''
            }`}
          >
            {source.officialManager ? <ShieldCheck size={18} aria-hidden="true" /> : sourceInitial(source.displayName)}
          </div>

          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <NimiText
                as="h4"
                role="label"
                className={`break-words ${paused ? 'text-[var(--nimi-text-muted)]' : 'text-[var(--nimi-text-primary)]'}`}
              >
                {source.displayName}
              </NimiText>
              {source.officialManager ? (
                <span className="text-xs font-medium text-[var(--nimi-action-primary-bg)]">{t('Settings.remoteAccess.manager')}</span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono break-all select-text text-[var(--nimi-text-muted)]">{formatOriginHost(source.origin)}</span>
              <span className="text-[var(--nimi-border-subtle)]" aria-hidden="true">
                ·
              </span>
              {paused ? (
                <span className="text-[var(--nimi-text-muted)]">{t('Settings.remoteAccess.paused')}</span>
              ) : connections.length > 0 ? (
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--nimi-status-success)]">
                  <span className="size-1.5 rounded-full bg-[var(--nimi-status-success)]" aria-hidden="true" />
                  {t('Settings.remoteAccess.liveConnections', { count: connections.length })}
                </span>
              ) : (
                <span className="text-[var(--nimi-text-secondary)]">{t('Settings.remoteAccess.allowed')}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            tone="ghost"
            size="sm"
            disabled={disabled}
            onClick={onPause}
            aria-label={`${accessAction} · ${source.displayName}`}
            aria-haspopup={!paused && connections.length > 0 ? 'dialog' : undefined}
            className={paused ? 'text-[var(--nimi-action-primary-bg)]' : 'text-[var(--nimi-text-secondary)]'}
          >
            {accessAction}
          </Button>
          <Button
            tone="ghost"
            size="sm"
            aria-label={`${t('Settings.remoteAccess.viewAccessPermissions')} · ${source.displayName}`}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="text-[var(--nimi-text-secondary)]"
            trailingIcon={<ChevronDown size={12} className={`transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />}
          >
            {t('Settings.remoteAccess.access')}
          </Button>
        </div>
      </div>

      {hasBoundWakeSelector && onToggleRemoteWake ? (
        <div
          data-testid={`remote-source-wake:${source.clientId}`}
          className="mt-3 ml-0 flex flex-wrap items-center justify-between gap-3 rounded-[var(--nimi-radius-sm)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3 py-2.5 sm:ml-[54px]"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium text-[var(--nimi-text-primary)]">{t('Settings.remoteAccess.remoteWakeLabel')}</span>
              <span className="text-[var(--nimi-text-muted)]">
                {remoteWakeAllowed ? t('Settings.remoteAccess.remoteWakeOn') : t('Settings.remoteAccess.remoteWakeOff')}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[var(--nimi-text-muted)]">{t('Settings.remoteAccess.remoteWakeHint')}</p>
          </div>
          <Toggle
            checked={remoteWakeAllowed}
            disabled={disabled}
            ariaLabel={`${t('Settings.remoteAccess.remoteWakeLabel')} · ${source.displayName}`}
            onValueChange={onToggleRemoteWake}
          />
        </div>
      ) : null}

      {connections.length > 0 ? (
        <div className="mt-3 ml-5 space-y-1 border-l-[1.5px] border-[var(--nimi-border-subtle)] pl-5">
          {connections.map((connection) => (
            <div
              key={connection.connectionId}
              data-testid="remote-connection"
              data-connection-id={connection.connectionId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--nimi-radius-sm)] py-1 pl-2 pr-1.5 transition-colors hover:bg-[var(--nimi-surface-card)]"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                <span className="size-1.5 shrink-0 rounded-full bg-[var(--nimi-status-success)]" aria-hidden="true" />
                <span className="text-[var(--nimi-text-secondary)]">{t('Settings.remoteAccess.connection')}</span>
                <span className="font-mono text-xs text-[var(--nimi-text-muted)]">#{connection.connectionId.slice(0, 8)}</span>
                <span className="text-[var(--nimi-border-subtle)]" aria-hidden="true">
                  ·
                </span>
                <span className="tabular-nums text-[var(--nimi-text-muted)]">
                  {connection.connectedAt
                    ? `${t('Settings.remoteAccess.connectedAt')} ${new Date(Number(connection.connectedAt.seconds) * 1000 + connection.connectedAt.nanos / 1_000_000).toLocaleString(locale)}`
                    : t('Settings.remoteAccess.timeUnknown')}
                </span>
              </div>
              <Button
                tone="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => onEnd(connection.connectionId)}
                className="text-xs text-[var(--nimi-text-muted)] hover:bg-[var(--nimi-status-danger-soft-bg)] hover:text-[var(--nimi-status-danger-soft-text)]"
              >
                {t('Settings.remoteAccess.endConnection')}
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      {expanded ? (
        <div className="mt-3 ml-0 space-y-2.5 border-t border-[var(--nimi-border-subtle)] pt-3 text-xs sm:ml-[54px]">
          <p className="leading-relaxed text-[var(--nimi-text-secondary)]">
            {source.officialManager
              ? t('Settings.remoteAccess.managerScope')
              : source.appAccess.includes('runtime.consume')
                ? t('Settings.remoteAccess.appScope')
                : t('Settings.remoteAccess.scopedAppScope')}
          </p>
          {!source.officialManager ? (
            source.appAccess.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5">
                {source.appAccess.map((domain) => (
                  <li
                    key={domain}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-2.5 py-0.5 text-xs font-medium text-[var(--nimi-text-primary)]"
                  >
                    <Check size={11} className="shrink-0 text-[var(--nimi-action-primary-bg)]" aria-hidden="true" />
                    <span>{t(`Settings.remoteAccess.domains.${domain.replaceAll('.', '_')}`, { defaultValue: domain })}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <NimiText role="helper">{t('Settings.remoteAccess.noAccessScopeDeclared')}</NimiText>
            )
          ) : null}
          {source.capabilityContractRefs.length > 0 ? (
            <details className="group text-[var(--nimi-text-secondary)]">
              <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]">
                <ChevronRight size={12} className="transition-transform group-open:rotate-90" aria-hidden="true" />
                {t('Feedback.technicalDetails')}
              </summary>
              <div className="mt-2 space-y-1">
                <p>{t('Settings.remoteAccess.capability')}</p>
                <code className="select-text break-all">{source.capabilityContractRefs.join(' · ')}</code>
              </div>
            </details>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

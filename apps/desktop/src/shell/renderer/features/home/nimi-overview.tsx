import { HomeWorkReceiverPicker } from './home-work-receiver-picker.js';
import { useHomeNavigation, useHomeDestination, useAppStore } from '../../app-shell/providers/app-store.js';
import { openHomeIntegrationPermissions } from '../../app-shell/providers/home-navigation.js';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { lazy, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DesktopStageContent, DesktopUnifiedStageLayout } from '../../components/desktop-unified-stage-shell.js';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import { useDesktopRendererCommands, useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast.js';
import { hasAvailableCatalogUpdate } from '../apps/apps-card-actions.js';
import { appIconUrlsForEntries } from '../apps/apps-entry-groups.js';
import { useAppsOverview } from '../apps/use-apps-overview.js';
import { useGlobalDownloads } from '../runtime-config/global-downloads-context.js';
import { capabilityPreparationState, useCapabilityInventory } from '../runtime-config/runtime-capability-inventory.js';
import { isDownloadTerminal } from '../runtime-config/runtime-config-model-center-utils.js';
import type { RuntimeAdvancedDiagnosticsPane } from '../runtime-config/runtime-config-state-types.js';
import { useSystemResources } from '../runtime-config/runtime-config-system-resources.js';
import { useHomePrimaryRuntimeQuery, useHomeRemoteAccessQuery } from '../settings/home-remote-access-query.js';
import { openHomeSettings } from '../settings/settings-entry.js';
import { useSystemEntry, useSystemEntryAI } from '../system-entry/system-entry-context.js';
import { SystemEntryDetails } from '../system-entry/system-entry-details.js';
import type { ExecutionNoticeAppArtworkResolver } from './execution-notices.js';
import { activeExecutionsFromAI, type HomeActiveDownloadItem } from './home-active-work-card.js';
import { HomeAmbientStatusStrip } from './home-ambient-status-strip.js';
import { HomeAppsWorkbench } from './home-apps-workbench.js';
import type { HomeAttentionStripProps } from './home-attention-strip.js';
import { resolveHomeGreetingName } from './home-greeting-model.js';
import { deriveHomeRemoteSummary } from './home-host-status-card.js';
import { HOME_RESOURCE_WARN_PERCENT, homeRuntimeState } from './home-machine-status.js';
import type { HomeMessageCardContext } from './home-message-card.js';
import { HomeMessageCenter } from './home-message-center.js';
import { useHomeMessages, type HomeMessages, type HomeSystemListing } from './home-messages-controller.js';
import { HomeMessagesDrawer, HomeMessagesDrawerTrigger } from './home-messages-drawer.js';
import {
  setHomeMessagesDrawerOpen,
  useHomeMessagesDrawerFilter,
  useHomeMessagesDrawerOpen,
} from './home-messages-drawer-state.js';
import type { HomeMessageFilter, HomeSystemItemMessage } from './home-messages-model.js';
import { HomeOmniComposer } from './home-omni-composer.js';
import { resolveHomeOmniRouteStatus } from './home-omni-composer-model.js';
import {
  buildHomeDrawerAttention,
  buildHomeSystemMessages,
  selectFailedSetupTasks,
  selectInstalledAppEntries,
} from './home-overview-attention.js';
import { buildHomeQuickJumpItems, HomeQuickJumpModal } from './home-quick-jump-modal.js';
import { BUNDLED_ZHIYU_RECENT_KEY, recordHomeRecentAppOpen } from './home-recent-apps-model.js';
import { useHomeOmniContext } from './use-home-omni-context.js';
import { useHomeSessionOverview } from './use-home-session-overview.js';

const HOME_RESOURCE_POLL_MS = 15_000;
const IntegrationsPanel = lazy(async () => ({
  default: (await import('../integrations/integrations-panel.js')).IntegrationsPanel,
}));

function greetingKey(hour: number): string {
  if (hour < 5) return 'runtimeConfig.overview.greetingNight';
  if (hour < 12) return 'runtimeConfig.overview.greetingMorning';
  if (hour < 18) return 'runtimeConfig.overview.greetingAfternoon';
  return 'runtimeConfig.overview.greetingEvening';
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac/i.test(navigator.platform || navigator.userAgent || '');
}

function percentOf(used: number, total: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

/** The overview, drawer and full center share one timeline per account. */
function HomeMessagesScope({ systemMessages, systemSources, children }: {
  systemMessages: readonly HomeSystemItemMessage[];
  systemSources: readonly HomeSystemListing[];
  children: (messages: HomeMessages) => ReactNode;
}) {
  const messages = useHomeMessages({ systemMessages, systemSources });
  return <>{children(messages)}</>;
}

// @nimi-authority: rule.nimi.desktop.product-surfaces.r015
export function NimiOverview() {
  const navigation = useHomeNavigation();
  const destination = useHomeDestination();
  if (destination.id === 'home' && destination.homeSection === 'ai-activity') {
    return <SystemEntryDetails onBack={() => void navigation.push({ id: 'home', homeSection: 'overview' })} />;
  }
  if (destination.id === 'home' && destination.homeSection === 'integrations') {
    return <HomeIntegrations />;
  }
  if (destination.id !== 'home' && destination.id !== 'notification') return null;
  return <HomeOverviewAndMessages view={destination.id === 'notification' ? 'center' : 'overview'} />;
}

const permissionsIntent = { service: 'all-permissions' } as const;

function HomeIntegrations() {
  const navigation = useHomeNavigation();
  const { integrationView } = useHomeDestination();
  const apps = useAppsOverview();
  const entries = apps.data?.status === 'loaded' ? apps.data.entries : [];
  return (
    <IntegrationsPanel
      appIconUrls={appIconUrlsForEntries(entries)}
      intent={integrationView === 'all-permissions' ? permissionsIntent : null}
      onIntentConsumed={() => void navigation.replace({ id: 'home', homeSection: 'integrations' })}
    />
  );
}

// Pages without a message timeline only need its readers while the drawer is open.
// Let a selected work session finish opening after the drawer closes.
export function GlobalMessagesDrawer() {
  const open = useHomeMessagesDrawerOpen();
  const [handoff, setHandoff] = useState<Promise<void> | null>(null);
  if (!open && !handoff) return null;
  return (
    <HomeOverviewAndMessages view="drawer" onHandoff={(request) => {
      setHandoff(request);
      void request.finally(() => setHandoff(current => current === request ? null : current));
    }} />
  );
}

function HomeOverviewAndMessages({ view, onHandoff }: {
  view: 'overview' | 'center' | 'drawer';
  onHandoff?: (request: Promise<void>) => void;
}) {
  const navigation = useHomeNavigation();
  const { t } = useTranslation();
  const i18n = useDesktopI18nResource();
  const sdk = useDesktopRendererSdk();
  const commands = useDesktopRendererCommands();
  const { hostContext, appActivity } = useSystemEntry();
  const ai = useSystemEntryAI();
  const focusGeneration = hostContext?.state === 'ready' ? hostContext.generation : null;

  const authUser = useAppStore((state) => state.auth.user);
  const authStatus = useAppStore((state) => state.auth.status);
  const destination = useHomeDestination();
  const isOverviewActive = view === 'overview';
  const messagesDrawerOpen = useHomeMessagesDrawerOpen();
  const messagesDrawerFilter = useHomeMessagesDrawerFilter();
  const showAttention = isOverviewActive || messagesDrawerOpen;
  const inventory = useCapabilityInventory({ enabled: showAttention });
  const downloads = useGlobalDownloads();
  const apps = useAppsOverview();
  const resources = useSystemResources(HOME_RESOURCE_POLL_MS);
  const primaryRuntime = useHomePrimaryRuntimeQuery();
  const remoteAccess = useHomeRemoteAccessQuery();

  const ownerUserId = String(authUser?.id || '').trim();
  const realmBaseUrl = String(authUser?.realmEnvironmentId || '').trim();
  const displayName = resolveHomeGreetingName(authUser);
  const messagesAccountKey = (authStatus === 'authenticated' || authStatus === 'refresh-pending') && authUser?.id
    ? JSON.stringify([authUser.realmEnvironmentId, authUser.id])
    : null;
  const now = new Date();

  const entries = apps.data?.status === 'loaded' ? apps.data.entries : [];
  const iconUrls = appIconUrlsForEntries(entries);
  const openApp = (appId: string, entryKey: string) => {
    recordHomeRecentAppOpen(messagesAccountKey, appId);
    void navigation.push({ id: 'apps', appId, appEntryKey: entryKey });
  };
  const openDiagnostics = (pane: RuntimeAdvancedDiagnosticsPane) => {
    commands.runtimeConfigNavigation.openPage('advancedDiagnostics', { pane });
  };

  const { sessionOverview, openWork } = useHomeSessionOverview({
    authStatus,
    isOverviewActive: showAttention,
    ownerUserId,
    sdk,
    entries,
    messagesAccountKey,
    focusGeneration,
    appActivity,
    requestedWorkSessionRef: isOverviewActive ? destination.workSessionRef : undefined,
    inventoryReady: !apps.isPending,
    consumeWorkSessionRequest: (ref) => {
      if (navigation.getSnapshot().current.destination.workSessionRef === ref) {
        void navigation.replace({ id: 'home', homeSection: 'overview' });
      }
    },
    t,
  });

  const {
    agents,
    partnerArtworkByRef,
    omniHumanContacts,
    sharedAgentAIConfigQuery,
    committedTextRoute,
    effectiveTextState,
    textNeedsSetup,
  } = useHomeOmniContext({
    authStatus,
    isOverviewActive,
    showAttention,
    ownerUserId,
    realmBaseUrl,
    sdk,
    inventory,
  });

  const integrationsQuery = useQuery({
    queryKey: ['nimi-overview', 'integration-management'],
    queryFn: () => sdk.appProduct().integration.getManagement(),
    enabled: isOverviewActive && authStatus === 'authenticated',
    staleTime: 30_000,
    retry: false,
  });

  const setView = (homeSection: 'overview' | 'integrations' | 'ai-activity') => void navigation.push({ id: 'home', homeSection });
  const centerFilter = destination.messageFilter ?? 'all';
  const centerSource = destination.messageSource ?? null;
  const setCenterFilter = (messageFilter: HomeMessageFilter) => { void navigation.replace({ id: 'notification', messageFilter, messageSource: centerSource ?? undefined }); };
  const setCenterSource = (messageSource: string | null) => { void navigation.replace({ id: 'notification', messageFilter: centerFilter, messageSource: messageSource ?? undefined }); };
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);

  useEffect(() => {
    if (!isOverviewActive) {
      setQuickJumpOpen(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setQuickJumpOpen((current) => !current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOverviewActive]);

  const health = useQuery({
    queryKey: ['nimi-overview', 'runtime-health'],
    queryFn: () => sdk.machineProduct().audit.getRuntimeHealth({}),
    staleTime: 15_000,
  });

  const unique = selectInstalledAppEntries(entries);
  const updates = unique.filter(hasAvailableCatalogUpdate);
  const prepared = isOverviewActive ? inventory.capabilities.filter((capability) =>
    capabilityPreparationState({
      capability,
      inventory: inventory.data,
      tasks: inventory.tasks,
      unavailable: inventory.isError,
    }).state === 'ready',
  ) : [];
  const failed = selectFailedSetupTasks(inventory);
  const activeTransfers = downloads?.transfers.filter((item) => !isDownloadTerminal(item.state)) ?? [];
  const activeDownloads: HomeActiveDownloadItem[] = activeTransfers.map((item) => ({
    id: item.installSessionId,
    title: item.sourceLabel || item.modelAssetId || item.installSessionId,
    bytesReceived: item.bytesReceived + item.bytesReused,
    bytesTotal: item.bytesTotal ?? null,
    speedBytesPerSec: item.speedBytesPerSec,
  }));
  const activeExecutions = activeExecutionsFromAI(ai);

  const openHumanChatDraft = (contactId: string, draftText: string) => {
    const trimmed = draftText.trim();
    void navigation.push({
      id: 'contacts',
      chat: {
        mode: 'human',
        targetId: contactId,
        contactsSection: 'conversations',
        ...(trimmed ? { draft: { text: trimmed, source: 'home_omni' } } : {}),
      },
    });
  };
  const openPartnerZhiyu = (localAgentRef: string, draftText?: string) => {
    void navigation.push({
      id: 'contacts',
      partnerChat: {
        localAgentRef,
        ...(draftText ? { draft: { text: draftText, source: 'home_omni' } } : {}),
      },
    });
  };
  const openMessageSettings = () => {
    void openHomeSettings(navigation, 'notifications');
  };
  const openZhiyu = () => {
    recordHomeRecentAppOpen(messagesAccountKey, BUNDLED_ZHIYU_RECENT_KEY);
    void invokeChecked('bundled_zhiyu_open', {}, (value) => {
      if (!value || typeof value !== 'object' || !('opened' in value) || value.opened !== true) {
        throw new Error('bundled-zhiyu-open-invalid');
      }
      return value;
    }).catch(() => emitFeedbackToast({ kind: 'error', message: t('Apps.bundled.openFailed') }));
  };

  const quickJumpItems = useMemo(
    () => isOverviewActive ? buildHomeQuickJumpItems({
        t,
        apps: entries,
        iconUrls,
        partners: agents.data ?? [],
        capabilities: inventory.capabilities,
        actions: {
          onOpenZhiyu: openZhiyu,
          onOpenApp: openApp,
          onOpenPartner: (localAgentRef) => void navigation.push({ id: 'contacts', partnerChat: { localAgentRef } }),
          onOpenCapability: (capabilityContract) =>
            void navigation.push({ id: 'runtime', runtime: { page: 'aiSettings', capabilityContract } }),
          onOpenExplore: () => void navigation.push({ id: 'explore', exploreSearchKind: 'characters' }),
          onOpenApps: () => void navigation.push({ id: 'apps' }),
          onOpenModelLibrary: () => void navigation.push({ id: 'runtime', runtime: { page: 'modelLibrary' } }),
          onOpenAIProfiles: () => void navigation.push({ id: 'runtime', runtime: { page: 'aiSettings' } }),
          onOpenCloud: () => void navigation.push({ id: 'cloud' }),
          onOpenExternalExecutors: () => void navigation.push({ id: 'runtime', runtime: { page: 'externalExecutors' } }),
          onOpenConnections: () => void navigation.push({ id: 'connections' }),
          onOpenIntegrations: () => setView('integrations'),
          onOpenDownloads: () => void navigation.push({ id: 'downloads' }),
          onOpenAIActivity: () => setView('ai-activity'),
          onOpenTroubleshooting: () => void openHomeSettings(navigation, 'troubleshooting'),
          onOpenDataStorage: () => void openHomeSettings(navigation, 'data'),
        },
      }) : [],
    [
      isOverviewActive,
      t,
      entries,
      agents.data,
      inventory.capabilities,
      navigation,
      messagesAccountKey,
      appActivity,
      sdk,
      focusGeneration,
    ],
  );

  const systemSources: HomeSystemListing[] = [
    { kind: 'download', status: downloads?.transferStatus ?? 'unavailable', retry: downloads?.refresh },
    { kind: 'update', status: apps.updatesStatus, retry: apps.refreshUpdates },
  ];
  const systemMessages = buildHomeSystemMessages({
    activeTransfers,
    transferStatus: downloads?.transferStatus,
    failedTasks: failed,
    updates,
    iconUrls,
    t,
    onOpenDownloads: () => void navigation.push({ id: 'downloads' }),
    onOpenSetupTask: (taskId) => {
      commands.runtimeConfigNavigation.openSetupTask(taskId);
    },
    onOpenApp: openApp,
  });

  const appArtworkForNotice: ExecutionNoticeAppArtworkResolver = (noticeDisplayName) => {
    const matches = entries.filter((entry) => entry.identity.displayName === noticeDisplayName);
    if (new Set(matches.map((entry) => entry.identity.appId)).size !== 1) return null;
    const entry = matches[0]!;
    return { appId: entry.identity.appId, iconUrl: iconUrls.get(entry.identity.appId) ?? null };
  };
  const cardContext = (messages: HomeMessages): HomeMessageCardContext => ({
    now,
    busy: { ...messages.app.busy, ...messages.realm.busy },
    notices: { ...messages.app.notices, ...Object.fromEntries(Object.entries(messages.realm.errors).map(([id, text]) => [id, { tone: 'warning' as const, text }])) },
    appIconUrl: (appId) => (appId ? iconUrls.get(appId) ?? null : null),
    canHide: messages.preferences.state.status === 'ready' && !messages.preferences.saving,
    onOpen: (message) => {
      setHomeMessagesDrawerOpen(false);
      messages.open(message);
    },
    onMarkRead: messages.markRead,
    onHide: messages.hide,
  });

  // Remote catalog offline does not invalidate installed local apps on this device.
  const localAppsUnavailable = Boolean(
    apps.isError
    || apps.data?.status === 'error'
    || (apps.data?.status === 'loaded' && Boolean(apps.data.runtimeError)),
  );

  const remoteSummary = deriveHomeRemoteSummary({
    primarySuccess: primaryRuntime.isSuccess,
    primaryData: primaryRuntime.data,
    remoteData: remoteAccess.isSuccess ? remoteAccess.data : undefined,
  });
  const activeIntegrationCount = integrationsQuery.data?.targets.length ?? 0;

  const shortcutText = t(
    isMacPlatform()
      ? 'runtimeConfig.overview.quickJump.shortcutMac'
      : 'runtimeConfig.overview.quickJump.shortcutWin',
  );

  const runtimeState = homeRuntimeState(health);

  const resourceSnapshot = resources.snapshot;
  const diskPercent = resourceSnapshot?.diskUsedBytes != null && resourceSnapshot.diskTotalBytes != null
    ? Math.round(percentOf(resourceSnapshot.diskUsedBytes, resourceSnapshot.diskTotalBytes))
    : null;
  const diskCritical = diskPercent !== null && diskPercent >= HOME_RESOURCE_WARN_PERCENT.disk;
  const memoryCritical = resourceSnapshot?.memoryPressure === 'critical';

  const buildDrawerAttention = (messages: HomeMessages | null): HomeAttentionStripProps => buildHomeDrawerAttention({
    messages,
    runtimeState,
    diskCritical,
    diskPercent,
    memoryCritical,
    sessionOverview,
    remoteSummary,
    failedTasks: failed,
    textNeedsSetup,
    effectiveTextState,
    localAppsUnavailable,
    activeExecutions,
    activeDownloads,
    t,
    onCloseDrawer: () => setHomeMessagesDrawerOpen(false),
    onOpenDiagnostics: openDiagnostics,
    onOpenDataStorage: () => void openHomeSettings(navigation, 'data'),
    onOpenWorkReceiver: (ref) => {
      const request = openWork(ref);
      onHandoff?.(request);
    },
    onOpenConnections: () => void navigation.push({ id: 'connections' }),
    onOpenSetupTask: (taskId) => commands.runtimeConfigNavigation.openSetupTask(taskId),
    onOpenTextSettings: () =>
      void navigation.push({ id: 'runtime', runtime: { page: 'aiSettings', capabilityContract: 'text.generate' } }),
    onRetryApps: () => void apps.refreshUpdates(),
    onOpenActivity: () => setView('ai-activity'),
    onOpenDownloads: () => void navigation.push({ id: 'downloads' }),
  });

  const renderOverview = (messages: HomeMessages | null, drawerAttention: HomeAttentionStripProps) => {
    return (
      <div
        className="flex min-h-full w-full min-w-0 flex-1 flex-col justify-between"
        data-testid="home-overview-root"
      >
        {/* Quiet Top Utility Bar */}
        <header
          className="relative z-20 flex w-full flex-wrap items-center justify-end gap-2 pt-0.5"
          data-testid="home-hero-header"
        >
          <span data-testid="home-date" className="mr-auto text-xs text-[var(--nimi-text-secondary)]">
            {i18n.formatDate(now, { month: 'long', day: 'numeric', weekday: 'long' })}
          </span>

          <HomeMessagesDrawerTrigger messages={messages} drawerAttention={drawerAttention} open={messagesDrawerOpen} />

          <button
            type="button"
            onClick={() => setQuickJumpOpen(true)}
            aria-label={t('runtimeConfig.overview.quickJump.title')}
            data-testid="home-quick-jump-trigger"
            className="inline-flex h-[30px] items-center gap-1.5 rounded-full border border-[var(--nimi-home-whisper-border)] bg-[var(--nimi-home-whisper-surface)] px-2.5 text-xs text-[var(--nimi-text-secondary)] shadow-[var(--nimi-elevation-base)] transition-[transform,opacity,background-color,border-color,color,box-shadow] duration-150 hover:bg-[var(--nimi-home-whisper-surface-hover)] hover:text-[var(--nimi-text-primary)] active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-[var(--nimi-focus-ring-color)]"
          >
            <Search size={12.5} aria-hidden="true" />
            <kbd className="font-mono text-[11px]">{shortcutText}</kbd>
          </button>
        </header>

        <div className="mx-auto flex w-full max-w-[720px] min-w-0 flex-1 flex-col items-center justify-center pt-6 pb-8">
          <h1 className="mb-6 min-w-0 text-center text-[1.625rem] font-semibold leading-tight tracking-tight text-[var(--nimi-text-primary)] md:text-[1.75rem]">
            {displayName
              ? t('runtimeConfig.overview.greetingWithName', { greeting: t(greetingKey(now.getHours())), name: displayName })
              : t(greetingKey(now.getHours()))}
          </h1>

          <HomeOmniComposer
            accountKey={messagesAccountKey}
            partners={agents.data ?? []}
            partnersLoaded={!agents.isPending && !agents.isError}
            partnerArtworkByRef={partnerArtworkByRef}
            humanContacts={omniHumanContacts}
            recentSessions={sessionOverview.sessions}
            cloudRouteActive={committedTextRoute.status === 'cloud'}
            cloudRouteStatus={resolveHomeOmniRouteStatus({
              isPending: sharedAgentAIConfigQuery.isPending,
              isFetching: sharedAgentAIConfigQuery.isFetching,
              isError: sharedAgentAIConfigQuery.isError,
              route: committedTextRoute,
            })}
            cloudModelLabel={committedTextRoute.modelLabel}
            onOpenHumanChatDraft={openHumanChatDraft}
            onOpenPartnerZhiyu={openPartnerZhiyu}
            onOpenWorkReceiver={openWork}
            onOpenModelSwitch={() =>
              void navigation.push({ id: 'runtime', runtime: { page: 'aiSettings', capabilityContract: 'text.generate' } })
            }
            onOpenAllPartners={() => void navigation.push({ id: 'contacts', contactView: 'partners' })}
            onExplorePartners={() => void navigation.push({ id: 'explore', exploreSearchKind: 'characters' })}
          />
          <div className="mt-6 flex w-full min-w-0 flex-wrap items-center justify-center gap-x-7 gap-y-3" data-testid="home-shortcuts-row">
            <HomeAppsWorkbench
              focusGeneration={focusGeneration}
              key={`apps-dock:${messagesAccountKey ?? 'device'}`}
              accountKey={messagesAccountKey}
              entries={entries}
              iconUrls={iconUrls}
              loading={apps.isPending}
              unavailable={localAppsUnavailable}
              onOpenAllApps={() => void navigation.push({ id: 'apps' })}
              onOpenApp={openApp}
              onAppsMutated={() => void apps.refetch()}
            />
            {messagesAccountKey && (
              <HomeWorkReceiverPicker
                key={messagesAccountKey}
                accountKey={messagesAccountKey}
                entries={entries}
              />
            )}
          </div>
        </div>

        <HomeAmbientStatusStrip
          runtime={runtimeState}
          capabilitiesLoading={inventory.isPending && !inventory.data}
          capabilitiesFailed={inventory.isError}
          readyCapabilityCount={prepared.length}
          ai={ai}
          remote={remoteSummary}
          activeIntegrationCount={activeIntegrationCount}
          onOpenDiagnostics={openDiagnostics}
          onOpenCapabilities={() => void navigation.push({ id: 'runtime' })}
          onOpenUsageDetails={() => setView('ai-activity')}
          onOpenConnections={() => void navigation.push({ id: 'connections' })}
          onOpenIntegrations={() => setView('integrations')}
        />

        <HomeQuickJumpModal
          open={quickJumpOpen}
          onClose={() => setQuickJumpOpen(false)}
          items={quickJumpItems}
        />
      </div>
    );
  };

  const renderPage = (messages: HomeMessages | null) => {
    const resolvedContext = messages ? cardContext(messages) : null;
    const drawerAttention = buildDrawerAttention(messages);
    const content = view === 'center' && messages ? (
      <HomeMessageCenter
        messages={messages}
        context={resolvedContext!}
        appArtworkForNotice={appArtworkForNotice}
        filter={centerFilter}
        sourceKey={centerSource}
        onFilterChange={setCenterFilter}
        onSourceChange={setCenterSource}
        onBack={() => setView('overview')}
        onOpenSettings={openMessageSettings}
      />
    ) : view !== 'drawer' ? (
      <DesktopUnifiedStageLayout>
        <DesktopStageContent
          fillHeight
          contentClassName="flex min-h-full flex-1 flex-col pt-3 pb-4"
        >
          {renderOverview(messages, drawerAttention)}
        </DesktopStageContent>
      </DesktopUnifiedStageLayout>
    ) : null;

    return (
      <>
        {content}
        <HomeMessagesDrawer
          open={messagesDrawerOpen}
          initialFilter={messagesDrawerFilter}
          messages={messages}
          context={resolvedContext}
          attentionStrip={drawerAttention}
          appArtworkForNotice={appArtworkForNotice}
          onClose={() => setHomeMessagesDrawerOpen(false)}
          onViewAll={() => void navigation.push({ id: 'notification' })}
          onOpenSettings={openMessageSettings}
          onOpenPermissions={() => void openHomeIntegrationPermissions(navigation)}
        />
      </>
    );
  };

  return messagesAccountKey ? (
    <HomeMessagesScope key={messagesAccountKey} systemMessages={systemMessages} systemSources={systemSources}>
      {renderPage}
    </HomeMessagesScope>
  ) : renderPage(null);
}

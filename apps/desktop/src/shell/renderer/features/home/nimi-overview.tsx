import { HomeWorkReceiverPicker, PartnerChatReceiverPicker } from './home-work-receiver-picker.js';
import { useHomeNavigation, useHomeDestination, useAppStore } from '../../app-shell/providers/app-store.js';
import { openHomeIntegrationPermissions } from '../../app-shell/providers/home-navigation.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HomeOverview, homeGreetingPeriod } from '@nimiplatform/home-shell-ui';
import { useHomeWorkOverview, type HomeWorkRequest } from '@nimiplatform/home-shell-ui/partner';
import { lazy, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DesktopStageContent, DesktopUnifiedStageLayout } from '../../components/desktop-unified-stage-shell.js';
import { useDesktopI18nResource } from '../../i18n/i18n-context.js';
import { useDesktopRendererCommands, useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { refreshPartnerInventory } from '../agents/partner-directory-model.js';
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
import type { HomeMessageFilter } from './home-messages-model.js';
import { HomeOmniComposer } from './home-omni-composer.js';
import { useOpenHomeWorkRequest } from './home-omni-memory.js';
import { resolveHomeOmniRouteStatus } from './home-omni-composer-model.js';
import {
  buildHomeDrawerAttention,
  buildHomeSystemMessages,
  selectFailedSetupTasks,
  selectInstalledAppEntries,
} from './home-overview-attention.js';
import { buildHomeQuickJumpItems, homeCatalogSearch } from './home-quick-jump-modal.js';
import { recordHomeRecentAppOpen } from './home-recent-apps-model.js';
import { useHomeOmniContext } from './use-home-omni-context.js';
import { useHomeSessionOverview } from './use-home-session-overview.js';

const HOME_RESOURCE_POLL_MS = 15_000;
const IntegrationsPanel = lazy(async () => ({
  default: (await import('../integrations/integrations-panel.js')).IntegrationsPanel,
}));

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac/i.test(navigator.platform || navigator.userAgent || '');
}

function percentOf(used: number, total: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

/** The overview, drawer and full center share one timeline per account. */
function HomeMessagesScope({ children, ...sources }: Parameters<typeof useHomeMessages>[0] & {
  children: (messages: HomeMessages) => ReactNode;
}) {
  const messages = useHomeMessages(sources);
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
  const queryClient = useQueryClient();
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
  const [workRequest, setWorkRequest] = useState<HomeWorkRequest>();
  const openHomeWork = useOpenHomeWorkRequest();
  const work = useHomeWorkOverview(authStatus === 'authenticated' && sdk.isRuntimeAccountSessionReady()
    ? sdk.accountProduct().personal : null);
  function openPersonalWork(workSessionRef: string) {
    setHomeMessagesDrawerOpen(false);
    if (isOverviewActive) setWorkRequest({ workSessionRef });
    else void openHomeWork({ workSessionRef });
  }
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
    partnerClient,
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
  const openPartnerChat = async (localAgentRef: string, draftText?: string) => {
    const result = await navigation.push({
      id: 'contacts',
      partnerChat: {
        localAgentRef,
        ...(draftText ? { draft: { text: draftText, source: 'home_omni' } } : {}),
      },
    });
    if (result.status === 'failed' || result.status === 'invalid') throw result.error;
  };
  const openMessageSettings = () => {
    void openHomeSettings(navigation, 'notifications');
  };

  const quickJumpItems = useMemo(
    () => isOverviewActive ? buildHomeQuickJumpItems({
        t,
        apps: entries,
        iconUrls,
        partners: agents.data ?? [],
        capabilities: inventory.capabilities,
        actions: {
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
    const greeting = t(`runtimeConfig.overview.greeting${homeGreetingPeriod(now.getHours())}` as const);
    return (
      <HomeOverview
        date={i18n.formatDate(now, { month: 'long', day: 'numeric', weekday: 'long' })}
        greeting={displayName ? t('runtimeConfig.overview.greetingWithName', { greeting, name: displayName }) : greeting}
        attention={<HomeMessagesDrawerTrigger messages={messages} drawerAttention={drawerAttention} open={messagesDrawerOpen} />}
        jump={{
          shortcut: shortcutText,
          items: quickJumpItems,
          search: homeCatalogSearch(t, navigation),
          labels: {
            title: t('runtimeConfig.overview.quickJump.title'),
            description: t('runtimeConfig.overview.quickJump.description'),
            placeholder: t('runtimeConfig.overview.quickJump.placeholder'),
            clear: t('Common.clear'),
            empty: t('runtimeConfig.overview.quickJump.empty'),
            groups: {
              apps: t('runtimeConfig.overview.quickJump.groups.apps'),
              partners: t('runtimeConfig.overview.quickJump.groups.partners'),
              capabilities: t('runtimeConfig.overview.quickJump.groups.capabilities'),
              pages: t('runtimeConfig.overview.quickJump.groups.pages'),
              search: t('runtimeConfig.overview.quickJump.groups.search'),
            },
          },
        }}
        task={(
          <HomeOmniComposer
            key={messagesAccountKey}
            accountKey={messagesAccountKey}
            ownerUserId={ownerUserId}
            partnerClient={partnerClient}
            onPartnerEstablished={() => void refreshPartnerInventory(queryClient, ownerUserId)}
            humanContacts={omniHumanContacts}
            work={work}
            workRequest={workRequest}
            onRequestHandled={() => setWorkRequest(undefined)}
            cloudRouteStatus={resolveHomeOmniRouteStatus({
              isPending: sharedAgentAIConfigQuery.isPending,
              isFetching: sharedAgentAIConfigQuery.isFetching,
              isError: sharedAgentAIConfigQuery.isError,
              route: committedTextRoute,
              localTextState: effectiveTextState,
            })}
            cloudModelLabel={committedTextRoute.modelLabel}
            onOpenHumanChatDraft={openHumanChatDraft}
            onOpenPartnerChat={openPartnerChat}
            onOpenWorkReceiver={openWork}
            onOpenModelSwitch={() =>
              void navigation.push({ id: 'runtime', runtime: { page: 'aiSettings', capabilityContract: 'text.generate' } })
            }
            onOpenAllPartners={() => void navigation.push({ id: 'contacts', contactView: 'partners' })}
            onExplorePartners={() => void navigation.push({ id: 'explore', exploreSearchKind: 'characters' })}
          />
        )}
        dock={(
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
        )}
        receivers={(
          <>
            {messagesAccountKey && (
              <PartnerChatReceiverPicker
                key={`partner-chat:${messagesAccountKey}`}
                accountKey={messagesAccountKey}
                entries={entries}
              />
            )}
            {messagesAccountKey && (
              <HomeWorkReceiverPicker
                key={messagesAccountKey}
                accountKey={messagesAccountKey}
                entries={entries}
                onOpen={receiver => void openWork(undefined, receiver)}
              />
            )}
          </>
        )}
        status={(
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
        )}
      />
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
    <HomeMessagesScope key={messagesAccountKey} systemMessages={systemMessages} systemSources={systemSources}
      work={work} onOpenWork={openPersonalWork}>
      {renderPage}
    </HomeMessagesScope>
  ) : renderPage(null);
}

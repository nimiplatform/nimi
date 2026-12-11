import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNimiNavigationSnapshot } from '@nimiplatform/kit/ui/app-chrome';
import { useLabNavigationOwner, type LabDestination } from '../shell/routes/app-navigation.js';
import { Button, InlineAlert, LoadingSkeleton, StatusBadge, TextField } from '@nimiplatform/kit/ui';
import { requireLabNativeClient } from '../shell/local-app-runtime-platform.js';
import { AudioLines, Bot, BotMessageSquare, Boxes, Cable, Inbox, PanelsTopLeft, ShieldCheck } from 'lucide-react';

import { useAIStudioWorkspaceController } from '../ai-studio-core/index.js';
import { STUDIO_AI_CONFIG_CHANGED_EVENT } from '../ai-studio-core/ai-config.js';
import { useLabRendererHost } from '../renderer/context.js';
import type { LabEcosystemReferenceProjection } from '../renderer/contract.js';
import { NimiLabAccountMenu } from '../shell/account/account-panel.js';
import { useTranslation } from '../shell/i18n/index.js';
import { WorkbenchCore, type WorkbenchNavigationGroup, type WorkbenchNavigationItem } from '../workbench-core/index.js';
import { AppAccessPanel } from './app-access/app-access-panel.js';
import { getLabCapability, labCapabilities, type LabCapabilityId } from './lab-capabilities.js';
import type { LabAIConfigSummary } from './lab-ai-config.js';
import {
  LabAIStudioWorkspace,
  useLabAIStudioHistoryRepository,
} from './lab-ai-studio-workspace.js';
import type { LabPreferences } from './lab-preferences.js';
import { labStudioComposition } from './lab-studio-composition.js';
import { labTestIds } from './lab-test-ids.js';
import {
  workbenchNavGroups,
  type WorkbenchView,
} from './workbench/workbench-context.js';
const initialCapabilityId: LabCapabilityId = 'text.generate';

const SettingsRoute = lazy(async () => ({
  default: (await import('../shell/routes/settings-route.js')).SettingsRoute,
}));
const LabIntegrationsPanel = lazy(async () => ({
  default: (await import('./integrations/integrations-panel.js')).LabIntegrationsPanel,
}));
const LabActivityPanel = lazy(async () => ({
  default: (await import('./activity/lab-activity-panel.js')).LabActivityPanel,
}));
const KitComponentGallery = lazy(async () => ({
  default: (await import('./kit-component-gallery.js')).KitComponentGallery,
}));
const LabAiConfigSettingsPanel = lazy(async () => ({
  default: (await import('./workbench/lab-ai-config-settings-panel.js')).LabAiConfigSettingsPanel,
}));
const AgentCenterCapability = lazy(async () => ({
  default: (await import('../product-modules/agent-center/index.js')).AgentCenterCapability,
}));
const AgentConversationCapability = lazy(async () => ({
  default: (await import('../product-modules/agent-conversation/index.js')).AgentConversationCapability,
}));
const AgentRealtimeCapability = lazy(async () => ({
  default: (await import('../product-modules/agent-realtime/index.js')).AgentRealtimeCapability,
}));
const LabUtopiaPage = lazy(async () => ({ default: (await import('./lab-only/utopia-page.js')).LabUtopiaPage }));
const LabAppFilesPage = lazy(async () => ({ default: (await import('./lab-only/app-files-page.js')).LabAppFilesPage }));
const LabAiRealtimePage = lazy(async () => ({
  default: (await import('./lab-only/ai-realtime-page.js')).LabAiRealtimePage,
}));
const LabTextConversationPage = lazy(async () => ({
  default: (await import('./lab-only/text-conversation-page.js')).LabTextConversationPage,
}));
const LabChatSessionPage = lazy(async () => ({
  default: (await import('./lab-only/chat-session-page.js')).LabChatSessionPage,
}));
const LabVideoFaceSwapSessionLauncher = lazy(async () => ({
  default: (await import('./lab-only/video-face-swap-session-panel.js')).LabVideoFaceSwapSessionLauncher,
}));
const LabVisualSessionLauncher = lazy(async()=>({default:(await import('./lab-only/visual-session-panel.js')).LabVisualSessionLauncher}));

type LabWorkbenchProps = { title: string };
type LabWorkbenchNavigationId = LabCapabilityId
  | 'agent-center'
  | 'agent-conversation'
  | 'agent-realtime'
  | 'agent-utopia'
  | 'app-access'
  | 'activity'
  | 'integrations'
  | 'ui-recipes';

const nativeOnlyNavigation = Object.freeze(['app-access', 'integrations', 'activity', 'agent-realtime', 'agent-utopia', 'realtime.interact', 'world.generate']);

export function LabWorkbench(_props: LabWorkbenchProps) {
  const rendererHost = useLabRendererHost();
  const { t, i18n } = useTranslation();
  const preferences: LabPreferences = rendererHost.app.projection.preferences();
  const owner = useLabNavigationOwner();
  const snapshot = useNimiNavigationSnapshot<LabDestination>();
  const destination = snapshot.current.destination;
  const remoteCarrier = 'role' in rendererHost.sdk.localAppClient;
  const view: WorkbenchView = labCapabilities.some(item => item.id === destination.id)
    ? { kind: 'capability', capabilityId: destination.id as LabCapabilityId }
    : { kind: destination.id as Exclude<WorkbenchView['kind'], 'capability'> };
  const activeCapabilityId: LabCapabilityId = view.kind === 'capability' ? view.capabilityId : initialCapabilityId;
  const [summary, setSummary] = useState<LabAIConfigSummary | null>(null);
  const summaryRequest = useRef(0);
  const [navigationQuery, setNavigationQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Readonly<Record<string, boolean>>>({});
  const [recentViews, setRecentViews] = useState<readonly LabWorkbenchNavigationId[]>([]);
  const [ecosystemReference, setEcosystemReference] = useState<LabEcosystemReferenceProjection | null>(
    () => rendererHost.app.projection.ecosystemReference(),
  );

  const selectCapabilityView = useCallback((capabilityId: LabCapabilityId) => {
    void owner.navigation.push({ id: capabilityId });
  }, [owner.navigation]);

  const historyRepository = useLabAIStudioHistoryRepository();
  const studioController = useAIStudioWorkspaceController({
    historyRepository,
    registrations: labStudioComposition.capabilities,
    onSelectCapability: (capabilityId, runId) => { void owner.navigation.push({ id: capabilityId as LabCapabilityId, ...(runId ? { runId } : {}) }); },
    historyPosition: destination.runId ? { runId: destination.runId, entryKey: snapshot.current.key, capabilityId: destination.id } : undefined,
    translate: t,
  });

  const refreshSummary = useCallback(async () => {
    const request = ++summaryRequest.current;
    try {
      const next = await rendererHost.app.projection.aiConfigSummary();
      if (request === summaryRequest.current) setSummary(next);
    } catch (error) {
      if (request !== summaryRequest.current) return;
      setSummary({
        runtime: {
          status: 'unavailable',
          mode: 'unknown',
          detail: error instanceof Error ? error.message : String(error || 'Runtime inspection failed.'),
        },
      });
    }
  }, [rendererHost]);

  useEffect(() => {
    const refresh = () => { void refreshSummary(); };
    refresh();
    window.addEventListener(STUDIO_AI_CONFIG_CHANGED_EVENT, refresh);
    return () => {
      summaryRequest.current += 1;
      window.removeEventListener(STUDIO_AI_CONFIG_CHANGED_EVENT, refresh);
    };
  }, [refreshSummary]);
  useEffect(() => rendererHost.app.events.subscribe(
    'lab.ecosystem.reference-updated',
    (payload) => {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      const reference = payload as Partial<LabEcosystemReferenceProjection>;
      if (!Number.isSafeInteger(reference.ecosystemRevision)) return;
      setEcosystemReference(reference as LabEcosystemReferenceProjection);
    },
  ), [rendererHost]);

  const navigationGroups = useMemo<readonly WorkbenchNavigationGroup<LabWorkbenchNavigationId>[]>(() => [
    ...workbenchNavGroups.map((group) => ({
      id: group.id,
      label: t(group.labelKey),
      items: group.capabilityIds.map((id) => ({
        id,
        label: t(getLabCapability(id).labelKey),
        icon: labStudioComposition.getCapability(id).icon,
        detail: getLabCapability(id).capabilityContract ?? id,
        semanticId: id === 'text.generate' ? 'lab-primary-action' : undefined,
      })),
    })),
    {
      id: 'agents',
      label: t('Workbench.groups.agents'),
      items: [
        { id: 'agent-center', label: t('Workbench.agentCenter'), icon: Bot },
        { id: 'agent-conversation', label: t('Workbench.agentConversation'), icon: BotMessageSquare },
        { id: 'agent-realtime', label: t('Workbench.agentRealtime'), icon: AudioLines },
        { id: 'agent-utopia', label: t('Workbench.utopia.title'), icon: Boxes },
      ],
    },
  ], [t]);
  const bottomNavigationItems = useMemo<readonly WorkbenchNavigationItem<LabWorkbenchNavigationId>[]>(() => [
    { id: 'integrations', label: t('Integrations.title'), icon: Cable },
    { id: 'activity', label: t('Activity.title'), icon: Inbox },
    { id: 'app-access', label: t('AppAccess.page.title'), icon: ShieldCheck },
    { id: 'ui-recipes', label: t('Workbench.uiRecipes'), icon: PanelsTopLeft },
  ], [t]);

  const capabilityRegistration = useMemo(
    () => labStudioComposition.getCapability(activeCapabilityId),
    [activeCapabilityId],
  );
  const activeNavigationId: LabWorkbenchNavigationId | null = view.kind === 'capability'
    ? view.capabilityId
    : view.kind === 'app-access'
      || view.kind === 'activity'
      || view.kind === 'integrations'
      || view.kind === 'ui-recipes'
      || view.kind === 'agent-center'
      || view.kind === 'agent-conversation'
      || view.kind === 'agent-realtime'
      || view.kind === 'agent-utopia'
      ? view.kind
      : null;
  useEffect(() => {
    if (!activeNavigationId || !navigationGroups.some(group => group.items.some(item => item.id === activeNavigationId))) return;
    setRecentViews((recent) => [activeNavigationId, ...recent.filter(id => id !== activeNavigationId)].slice(0, 4));
  }, [activeNavigationId, navigationGroups]);

  const selectNavigationView = (id: LabWorkbenchNavigationId) => {
    if (id === 'app-access'
      || id === 'activity'
      || id === 'integrations'
      || id === 'ui-recipes'
      || id === 'agent-center'
      || id === 'agent-conversation'
      || id === 'agent-realtime' || id === 'agent-utopia') {
      void owner.navigation.push({ id });
      return;
    }
    selectCapabilityView(id);
  };

  const withCarrierAvailability = (item: WorkbenchNavigationItem<LabWorkbenchNavigationId>) => (
    remoteCarrier && nativeOnlyNavigation.includes(item.id)
      ? { ...item, detail: [item.detail, t('Workbench.nativeOnly')].filter(Boolean).join(' · ') }
      : item
  );
  const query = navigationQuery.trim().toLocaleLowerCase();
  const searchableGroups: readonly WorkbenchNavigationGroup<LabWorkbenchNavigationId>[] = query
    ? [...navigationGroups, { id: 'workspace', label: t('Workbench.groups.workspace'), items: bottomNavigationItems }]
    : navigationGroups;
  const filteredNavigation = searchableGroups.flatMap(group => {
    const items = group.items.filter(item => !query || [item.label, item.id, item.detail, group.label]
      .some(value => value?.toLocaleLowerCase().includes(query)));
    if (items.length === 0) return [];
    return [{
      ...group,
      items: items.map(withCarrierAvailability),
      collapsed: !query && collapsedGroups[group.id] === true,
      onToggle: query ? undefined : () => setCollapsedGroups(current => ({ ...current, [group.id]: !current[group.id] })),
    }];
  });
  const searchMatches = query ? filteredNavigation.flatMap(group => group.items) : [];
  const recentItems = recentViews.flatMap(id => navigationGroups.flatMap(group => group.items).filter(item => item.id === id));

  return (
    <WorkbenchCore
      sidebarVisible={owner.sidebarVisible}
      activeViewId={activeNavigationId}
      navigationLabel={t('Workbench.sideNavAriaLabel')}
      navigationPresentation="catalog"
      navigationTitle={t('Workbench.capabilityNavigationTitle')}
      navigationDescription={t('Workbench.capabilityNavigationDescription')}
      navigationToolbar={(
        <>
          <TextField
            type="search"
            value={navigationQuery}
            aria-label={t('Workbench.searchCapabilities')}
            placeholder={t('Workbench.searchCapabilities')}
            onChange={event => setNavigationQuery(event.currentTarget.value)}
            onKeyDown={event => {
              const [match] = searchMatches;
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && searchMatches.length === 1 && match) {
                event.preventDefault();
                selectNavigationView(match.id);
              }
            }}
          />
          {!query && recentItems.length > 1 ? (
            <details className="lab-navigation-recent">
              <summary>{t('Workbench.recentCapabilities')}</summary>
              <div>
                {recentItems.map(item => (
                  <Button key={item.id} type="button" size="sm" tone="ghost"
                    aria-label={t('Workbench.openRecentCapability', { capability: item.label })}
                    onClick={() => selectNavigationView(item.id)}>
                    {item.label}
                  </Button>
                ))}
              </div>
            </details>
          ) : null}
        </>
      )}
      navigationEmpty={<p className="lab-navigation-empty" role="status">{t('Workbench.noMatchingCapabilities')}</p>}
      navigationGroups={filteredNavigation}
      bottomNavigationItems={query ? [] : bottomNavigationItems.map(withCarrierAvailability)}
      bottomNavigationLabel={t('Workbench.groups.workspace')}
      onSelectView={selectNavigationView}
      accountSlot={<NimiLabAccountMenu onOpenSettings={() => { void owner.navigation.push({ id: 'settings' }); }} />}
      rootTestId={labTestIds.root}
    >
      {remoteCarrier && activeNavigationId && nativeOnlyNavigation.includes(activeNavigationId)
        ? <div className="p-5"><InlineAlert tone="info">{t('Auth.web.nativeSurface')}</InlineAlert></div> : view.kind === 'settings' ? (
        <Suspense fallback={<LoadingFallback />}><SettingsRoute /></Suspense>
      ) : view.kind === 'agent-center' ? (
        <Suspense fallback={<LoadingFallback />}>
          <div className="lab-agent-route"><AgentCenterCapability client={rendererHost.sdk.localAppClient} language={i18n.language} /></div>
        </Suspense>
      ) : view.kind === 'agent-conversation' ? (
        <Suspense fallback={<LoadingFallback />}>
          <div className="lab-agent-route"><AgentConversationCapability client={rendererHost.sdk.localAppClient} language={i18n.language} /></div>
        </Suspense>
      ) : view.kind === 'agent-realtime' ? (
        <Suspense fallback={<LoadingFallback />}>
          <div className="lab-agent-route"><AgentRealtimeCapability client={requireLabNativeClient(rendererHost.sdk.localAppClient)} locale={i18n.language} /></div>
        </Suspense>
      ) : view.kind === 'agent-utopia' ? (
        <Suspense fallback={<LoadingFallback />}><LabUtopiaPage client={requireLabNativeClient(rendererHost.sdk.localAppClient).utopia} /></Suspense>
      ) : view.kind === 'integrations' ? (
        <Suspense fallback={<LoadingFallback />}><LabIntegrationsPanel recordAI={studioController.appendHistoryRecord} /></Suspense>
      ) : view.kind === 'activity' ? (
        <Suspense fallback={<LoadingFallback />}><LabActivityPanel /></Suspense>
      ) : view.kind === 'app-access' ? (
        <AppAccessPanel />
      ) : view.kind === 'capability' && view.capabilityId === 'realtime.interact' ? (
        <Suspense fallback={<LoadingFallback />}>
          <div className="h-full overflow-y-auto p-5">
            <LabAiRealtimePage controller={studioController} runtime={summary?.runtime ?? null} />
            <LabVisualSessionLauncher capability="realtime.interact"/>
          </div>
        </Suspense>
      ) : view.kind === 'capability' && view.capabilityId === 'text.conversation' ? (
        <Suspense fallback={<LoadingFallback />}>
          <div className="h-full overflow-y-auto p-5">
            <LabTextConversationPage runtime={summary?.runtime ?? null} />
          </div>
        </Suspense>
      ) : view.kind === 'capability' && view.capabilityId === 'text.chat-session' ? (
        <Suspense fallback={<LoadingFallback />}>
          <div className="h-full overflow-y-auto p-5">
            <LabChatSessionPage runtime={summary?.runtime ?? null} />
          </div>
        </Suspense>
      ) : view.kind === 'capability' && view.capabilityId === 'app.assets' ? (
          <Suspense fallback={<LoadingFallback />}><LabAppFilesPage /></Suspense>
      ) : view.kind === 'ui-recipes' ? (
        <Suspense fallback={<LoadingFallback />}>
          <KitComponentGallery
            onOpenSection={(target) => {
              const capabilityId = labCapabilities.find((item) => item.id === target)?.id ?? initialCapabilityId;
              selectCapabilityView(capabilityId);
            }}
          />
        </Suspense>
      ) : (
        <LabAIStudioWorkspace
          controller={studioController}
          registration={capabilityRegistration}
          registrations={labStudioComposition.capabilities}
          runtime={summary?.runtime ?? null}
          verboseConsole={preferences.verboseConsole}
          draftPersistence={preferences.draftPersistence}
          rootTestId={labTestIds.sectionAI}
          renderAIConfigPanel={({ runtime, capabilityId, onCommitted }) => (
            <LabAiConfigSettingsPanel runtime={runtime} capabilityId={capabilityId} onCommitted={onCommitted} />
          )}
          headerActions={(
            <>
              {!('role' in rendererHost.sdk.localAppClient) && activeCapabilityId === 'video.face_swap' ? (
                <Suspense fallback={null}>
                  <LabVideoFaceSwapSessionLauncher controller={studioController} runtime={summary?.runtime ?? null} />
                </Suspense>
              ) : null}
              {activeCapabilityId === 'video.portrait.animate' || activeCapabilityId === 'video.transform' ? (
                <Suspense fallback={null}>
                  <LabVisualSessionLauncher key={activeCapabilityId} capability={activeCapabilityId} />
                </Suspense>
              ) : null}
              {ecosystemReference ? (
                <StatusBadge
                  tone="success"
                  shape="dot"
                  data-nimi-semantic-id="lab-ecosystem-reference"
                  data-ecosystem-revision={ecosystemReference.ecosystemRevision}
                >
                  {t('WorkbenchTop.ecosystemRevision', { revision: ecosystemReference.ecosystemRevision })}
                </StatusBadge>
              ) : null}
            </>
          )}
        />
      )}
    </WorkbenchCore>
  );
}

function LoadingFallback() {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center p-6">
      <LoadingSkeleton lines={4} className="w-full max-w-md" label={t('Common.loading')} />
    </div>
  );
}

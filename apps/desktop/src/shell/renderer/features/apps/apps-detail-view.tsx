import { useHomeNavigation, useHomeDestination } from '../../app-shell/providers/app-store.js';
import { registrationTime } from './registration-time.js';
import { DevelopmentStorefrontGallery, DevelopmentStorefrontPage } from './store/apps-dev-storefront-preview.js';
import { StorefrontTags, storefrontGenre } from '@nimiplatform/storefront-ui';
import { AppPackageSourceClass } from '@nimiplatform/sdk/runtime/wire-types';
import { useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { HomeAppSection } from '../../app-shell/providers/home-navigation.js';
import { AppsActionErrorAlert } from './apps-action-error.js';
import { installedLaunchFailureMessage } from './apps-panel-controller.js';
import { buildAppsCatalogReturnDestination } from './apps-catalog-navigation.js';
import type { AppsActionError } from './apps-panel-controller.js';
import type { NimiAIConfigOverwriteResult } from '@nimiplatform/kit/core/sdk-contract';
import {
  Activity,
  AppWindow,
  ArrowLeft,
  BadgeCheck,
  Bell,
  Bot,
  Briefcase,
  Check,
  ChevronRight,
  Code2,
  Compass,
  Copy,
  Database,
  Download,
  FolderOpen,
  Heart,
  Info,
  LoaderCircle,
  MapPin,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  PackageOpen,
  Play,
  Plug,
  Radio,
  RotateCw,
  Settings,
  Share2,
  ShieldCheck,
  ShieldQuestion,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  ActionMenu,
  Button,
  ConfirmDialog,
  IconButton,
  InlineAlert,
  NimiTabs,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Tooltip,
  type NimiMenuItem,
} from '@nimiplatform/kit/ui';
import { DesktopStageContent } from '../../components/desktop-unified-stage-shell.js';
import {
  AppsAIConfigSection,
  CAPABILITY_COPY_KEYS,
  appsAIConfigCapabilityContracts,
} from './apps-ai-config-section.js';
import { AppsPropertiesDialog, type AppsPropertiesRow, type AppsPropertiesSection } from './apps-properties-dialog.js';
import { AppsUpdateSection } from './apps-update-section.js';
import { AppsRemoteWakeSection } from './apps-remote-wake-section.js';
import { AppsSafetyDeclarationSection, resolveSafetyDeclarationState, type AppsSafetyDeclarationSource } from './apps-safety-declaration.js';
import type { DesktopAppsEntry, DesktopAppsProjectionSource } from './apps-panel-projection.js';
import {
  actionPlanForEntry,
  appPolicyDenial,
  appPolicyMessage,
  appsStopDisabled,
  canRequestCatalogInstall,
  canRequestCatalogUpdate, canRequestLocalPackageUpdate,
  hasAvailableCatalogUpdate,
  canRequestUninstall,
  type AppCardActionId,
} from './apps-card-actions.js';
import { appRunTransition, appRunVisualState, appSourceForEntry, installedFocusFailure } from './apps-card-fields.js';
import { AppArtworkIcon, AppPackageStatusLine, AppRunStatusBadge, AppSourceBadge } from './apps-card-visuals.js';
import { AppsReadmeMarkdown, readmeExternalHref } from './apps-readme-markdown.js';
import { AppsDistributionDocuments } from './apps-distribution-info.js';
import { AppsMediaShowcase } from './apps-media-showcase.js';
import { AppsStorefrontNotes } from './apps-storefront-notes.js';
import {
  formatPackageByteSize,
  resolveEntryOrigin,
  resolveLocalDevStorefrontView,
  resolvePackageStorefrontView,
} from './apps-storefront.js';
import type { LocalDevelopmentProjectStorefront } from '../local-development/local-development-bridge.js';
import { createDesktopAppsLiveBridge } from './apps-live-bridge.js';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-appacc-001
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-appacc-002
// @nimi-authority: rule.nimi.desktop.shell-ui.r061

type AppsDetailTab = 'overview' | 'access' | 'ai-models';

function useAppsDetailTabs(t: TFunction, aiModelsAvailable: boolean) {
  const group = useId();
  const item = (value: AppsDetailTab, label: string) => ({
    value,
    label,
    id: `apps-detail-tab-${value}-${group}`,
    ariaControls: `apps-detail-panel-${value}-${group}`,
  });
  const overview = item('overview', t('Apps.detail.overviewTab'));
  const access = item('access', t('Apps.detail.accessTab'));
  const models = aiModelsAvailable ? item('ai-models', t('Apps.detail.aiModelsTab')) : null;
  return { overview, access, models, items: models ? [overview, access, models] : [overview, access] };
}

function AppsDetailPanel({ tab, activeTab, className = '', children }: {
  readonly tab: ReturnType<typeof useAppsDetailTabs>['items'][number] | null;
  readonly activeTab: AppsDetailTab;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement | null {
  if (!tab) return null;
  const active = activeTab === tab.value;
  return (
    <div
      role="tabpanel"
      id={tab.ariaControls}
      aria-labelledby={tab.id}
      hidden={!active}
      tabIndex={0}
      className={active ? `${className} rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]` : 'hidden'}
    >
      {active && children}
    </div>
  );
}

export const APP_ACCESS_COPY_KEYS = Object.freeze({
  'realm.data': 'realmData',
  'runtime.consume': 'runtimeConsume',
  'agent.local': 'agentLocal',
  'agent.embodiment': 'agentEmbodiment',
  'agent.session.manage': 'agentSessionManage',
  'agent.companion': 'agentCompanion',
  'agent.acquire': 'agentAcquire',
  'agent.configure': 'agentConfigure',
  'agent.life.read': 'agentLifeSpaceRead',
  'agent.life.manage': 'agentLifeSpaceManage',
  'app.activity': 'appActivity',
  'agent.work': 'agentWork',
  'agent.body.pc': 'agentBodyPc',
  'agent.body.app': 'agentBodyApp',
  'integration.consume': 'integrationConsume',
  'integration.provide': 'integrationProvide',
  'integration.manage': 'integrationManage',
  'remote.tunnel': 'remoteTunnel',
} as const);

type ProjectReadmeState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly content: string | null; readonly truncated: boolean }
  | { readonly status: 'error'; readonly field?: string };

export const APP_ACCESS_FEATURE_ICON = Object.freeze({
  'realm.data': Database,
  'runtime.consume': Sparkles,
  'agent.local': Bot,
  'agent.embodiment': Monitor,
  'agent.session.manage': MessageSquare,
  'agent.companion': Heart,
  'agent.acquire': Bot,
  'agent.configure': SlidersHorizontal,
  'agent.life.read': Compass,
  'agent.life.manage': MapPin,
  'app.activity': Bell,
  'agent.work': Briefcase,
  'agent.body.pc': Monitor,
  'agent.body.app': AppWindow,
  'integration.consume': Plug,
  'integration.provide': Share2,
  'integration.manage': Wrench,
  'remote.tunnel': Radio,
} as const);

export interface AppsDetailViewProps {
  readonly entry: DesktopAppsEntry;
  readonly catalogUpdatedAtUnixMs?: number | null;
  readonly catalogRefreshInProgress?: boolean;
  /** Shared App artwork, matching the library rail across source versions. */
  readonly iconUrl?: string | null;
  /** Other sources of the same App, for cross-source management. */
  readonly sourceEntries: readonly DesktopAppsEntry[];
  readonly requestedSection: HomeAppSection | null;
  readonly navigationEntryKey: string;
  readonly onBack: () => void;
  readonly onOpenEntry: (entryKey: string) => void;
  readonly onRemoveSource?: (entryKey: string) => void;
  readonly onAction: (action: AppCardActionId) => void;
  readonly activeAction: AppCardActionId | null;
  readonly actionsDisabled: boolean;
  readonly actionError: AppsActionError | null;
  readonly onAIConfigChanged: (result: NimiAIConfigOverwriteResult) => void;
  readonly readPackageInfo?: DesktopAppsProjectionSource['readPackageInfo'];
}

export function AppsDetailView({
  entry,
  ...props
}: AppsDetailViewProps): ReactElement {
  return entry.localDevelopment
    ? <LocalDevelopmentAppsDetailView key={entry.identity.entryKey} entry={entry} {...props} />
    : <InstalledAppsDetailView entry={entry} {...props} />;
}

function LocalDevelopmentAppsDetailView({
  entry,
  iconUrl = entry.iconUrl,
  sourceEntries,
  requestedSection,
  onBack,
  onOpenEntry,
  onRemoveSource,
  onAction,
  activeAction,
  actionsDisabled,
  actionError,
  onAIConfigChanged,
}: AppsDetailViewProps): ReactElement {
  const { t, i18n } = useTranslation();
  const navigation = useHomeNavigation();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [copiedAppId, setCopiedAppId] = useState(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const registration = entry.localDevelopment;
  if (!registration) throw new Error('Local-development App detail requires a registration');
  const { identity } = entry;
  const aiConfigCapabilityContracts = appsAIConfigCapabilityContracts(registration.appAccess);
  const aiModelsAvailable = !registration.sourceUnavailable && aiConfigCapabilityContracts.length > 0;
  const activeTab = requestedSection === 'access' || requestedSection === 'ai-models' && aiModelsAvailable ? requestedSection : 'overview';
  const actionPlan = actionPlanForEntry(entry);
  const runVisual = appRunVisualState(entry.run?.state ?? null);
  const runTransition = appRunTransition(runVisual, activeAction);
  const stopDisabled = appsStopDisabled(actionsDisabled, activeAction);

  const liveBridge = useMemo(() => createDesktopAppsLiveBridge(), []);
  const [readme, setReadme] = useState<ProjectReadmeState>({ status: 'loading' });
  const [devStorefront, setDevStorefront] = useState<LocalDevelopmentProjectStorefront | null>(null);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const gallerySelection = useState(0);
  const destination = useHomeDestination();
  const previewRoute = (show: boolean) => void navigation.replace({
    ...buildAppsCatalogReturnDestination(destination),
    appId: identity.appId,
    appEntryKey: identity.entryKey,
    appSection: activeTab,
    ...(activeTab === 'ai-models' && destination.appConfigRef ? { appConfigRef: destination.appConfigRef } : {}),
    ...(show ? { devPreview: true } : {}),
  });
  const refreshPreview = () => {
    gallerySelection[1](0);
    setPreviewRevision((n) => n + 1);
  };

  useEffect(() => {
    let alive = true;
    setReadme({ status: 'loading' });
    setDevStorefront(null);
    setPreviewError(null);
    if (registration.sourceUnavailable) {
      setReadme({ status: 'loaded', content: '', truncated: false });
      return;
    }
    void Promise.allSettled([
      liveBridge.readProjectReadme(registration.selector),
      liveBridge.readProjectStorefront?.(registration.selector),
    ]).then(([intro, preview]) => {
      if (!alive) return;
      if (preview.status === 'fulfilled') {
        const value = preview.value ?? null;
        setDevStorefront(value);
        setPreviewError(value?.previewError ?? null);
      } else {
        setDevStorefront(null);
        setPreviewError(preview.reason instanceof Error && preview.reason.message.trim()
          ? preview.reason.message.trim()
          : 'preview-unavailable');
      }
      setReadme(intro.status === 'fulfilled'
        ? { status: 'loaded', content: intro.value.content, truncated: intro.value.truncated }
        : { status: 'error' });
    });
    return () => {
      alive = false;
    };
  }, [liveBridge, registration.selector, registration.updatedAtUnixMs, registration.sourceUnavailable, previewRevision]);

  const devStorefrontView = useMemo(
    () => resolveLocalDevStorefrontView(
      entry,
      i18n.language,
      devStorefront,
      readme.status === 'loaded' ? readme.content : null,
    ),
    [entry, i18n.language, devStorefront, readme],
  );
  let effectiveReadme = readme;
  if (readme.status === 'loaded') {
    effectiveReadme = devStorefrontView.introductionErrorField
      ? { status: 'error', field: devStorefrontView.introductionErrorField }
      : { ...readme, content: devStorefrontView.introductionMarkdown };
  }

  useEffect(() => () => {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
    }
  }, []);

  const registeredAt = registrationTime(registration.registeredAtUnixMs, i18n.language);
  const updatedAt = formatTimestamp(registration.updatedAtUnixMs, i18n.language);
  const lastUpdated = formatDate(registration.updatedAtUnixMs, i18n.language);
  const preview = devStorefront?.preview;
  const category = devStorefrontView.category
    ? storefrontGenre(devStorefrontView.category, i18n.language)
      ?? t(`Apps.storefront.category.${devStorefrontView.category}`, { defaultValue: '' })
    : null;
  const shellLabel = t(`LocalDevelopment.shell.${registration.shell}`, { defaultValue: registration.shell });

  const copyAppId = (): void => {
    void navigator.clipboard?.writeText(identity.appId).then(() => {
      setCopiedAppId(true);
      if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = window.setTimeout(() => setCopiedAppId(false), 1_600);
    }).catch(() => {
      // Clipboard is a convenience; a rejected write needs no surface.
    });
  };

  const menuItems: NimiMenuItem[] = [
    ...(preview ? [{
      id: 'dev-preview',
      label: <span data-testid="apps-dev-preview-open">{t('Apps.store.devPreview')}</span>,
      icon: <AppWindow className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => previewRoute(true),
    }] : []),
    {
      id: 'properties',
      label: t('Apps.detail.propertiesTitle'),
      icon: <Settings className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => setPropertiesOpen(true),
    },
    // Keep stopping reachable in the overflow menu while running or while a
    // build/start is underway and the header shows 启动中.
    ...(actionPlan.secondary.some((action) => action.id === 'stop')
      || (actionPlan.primary?.id === 'stop' && runTransition === 'starting') ? [{
      id: 'stop',
      label: t('Apps.action.stop'),
      icon: <Square className="h-4 w-4" aria-hidden="true" />,
      disabled: stopDisabled,
      onSelect: () => onAction('stop'),
    }] : []),
    ...(actionPlan.secondary.some((action) => action.id === 'cancel-job') ? [{
      id: 'cancel-job',
      label: t('Apps.action.cancel'),
      icon: <X className="h-4 w-4" aria-hidden="true" />,
      disabled: actionsDisabled,
      onSelect: () => onAction('cancel-job'),
    }] : []),
    {
      id: 'copy-app-id',
      label: copiedAppId ? t('Apps.detail.appIdCopied') : t('Apps.detail.copyAppId'),
      icon: copiedAppId
        ? <Check className="h-4 w-4" aria-hidden="true" />
        : <Copy className="h-4 w-4" aria-hidden="true" />,
      onSelect: copyAppId,
    },
    {
      id: 'remove',
      label: t('Apps.action.removeDevelopment'),
      icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
      tone: 'danger',
      disabled: actionsDisabled,
      onSelect: () => setConfirmingRemove(true),
    },
  ];

  const tabs = useAppsDetailTabs(t, aiModelsAvailable);

  const propertiesSections: AppsPropertiesSection[] = [
    {
      id: 'developer',
      label: t('Apps.detail.developerInfoTitle'),
      description: t('Apps.detail.developerInfoDescription'),
      rows: [
        { label: t('LocalDevelopment.field.app'), value: identity.appId, mono: true },
        { label: t('LocalDevelopment.field.projectRoot'), value: registration.canonicalProjectRoot, icon: <FolderOpen className="h-4 w-4" />, mono: true },
        { label: t('LocalDevelopment.field.shell'), value: shellLabel },
        { label: t('LocalDevelopment.field.sourceGeneration'), value: String(registration.sourceGeneration), mono: true },
        { label: t('LocalDevelopment.field.declarationGeneration'), value: String(registration.declarationGeneration), mono: true },
        { label: t('Apps.detail.registeredAt'), value: registeredAt },
        { label: t('Apps.detail.lastUpdated'), value: updatedAt },
      ],
    },
    {
      id: 'run',
      label: t('Apps.detail.runCardTitle'),
      description: t('Apps.detail.runDiagnosticsDescription'),
      rows: [
        { label: t('Apps.detail.runState'), value: t(`Apps.runState.${runVisual}`) },
        ...(entry.run?.message ? [{ label: t('Apps.detail.runMessage'), value: entry.run.message }] : []),
        ...(entry.run?.reasonCode ? [{ label: t('Apps.detail.runReasonCode'), value: entry.run.reasonCode, mono: true }] : []),
      ],
    },
  ];

  if (destination.devPreview && preview) {
    return (
      <DevelopmentStorefrontPage
        preview={preview}
        language={i18n.language}
        selection={gallerySelection}
        onBack={() => previewRoute(false)}
      />
    );
  }

  const capabilities = (
    <AppsCapabilitiesCard
      capabilities={registration.capabilityContractRefs}
      onManageCapabilities={() => { void navigation.push({ id: 'runtime' }); }}
    />
  );

  return (
    <div data-testid="apps-detail-body" className="flex min-h-0 flex-1 flex-col">
      <DesktopStageContent contentClassName="desktop-module-stack">
        <header className="min-w-0">
          <Button
            data-testid="apps-detail-back"
            tone="ghost"
            size="sm"
            onClick={onBack}
            className="-ml-2 mb-3"
          >
            <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            {t('Apps.library.backToLibrary')}
          </Button>

          <div className="desktop-module-header">
            <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
              <AppArtworkIcon
                appId={identity.appId}
                displayName={identity.displayName}
                iconUrl={iconUrl}
                size="detail"
                className="desktop-module-header-icon"
              />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                  <h1 data-testid="apps-detail-title" className="desktop-module-title">
                    {devStorefrontView.displayName}
                  </h1>
                  {runVisual !== 'stopped' && runTransition === null ? <AppRunStatusBadge entry={entry} /> : null}
                </div>
                {(devStorefrontView.summary ?? entry.summary) ? (
                  <p data-testid="apps-detail-summary" className="mt-1.5 break-words text-sm leading-6 text-[color:var(--nimi-text-secondary)]">
                    {devStorefrontView.summary ?? entry.summary}
                  </p>
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {runTransition ? (
                <>
                  <Button
                    data-testid={`apps-detail-${runTransition}`}
                    tone={runTransition === 'starting' ? 'primary' : 'secondary'}
                    loading
                  >
                    {t(`Apps.runState.${runTransition}`)}
                  </Button>
                  {runTransition === 'starting' && (actionPlan.primary?.id === 'stop' || actionPlan.secondary.some((action) => action.id === 'stop')) ? (
                    <AppsStartingStopButton testId="apps-detail-stop" disabled={stopDisabled} onStop={() => onAction('stop')} />
                  ) : null}
                </>
              ) : !actionPlan.primary ? (
                <InlineAlert tone="warning">{t('Apps.detail.projectUnavailable')}</InlineAlert>
              ) : actionPlan.primary.id === 'stop' ? (
                <Button
                  data-testid="apps-detail-stop"
                  tone="secondary"
                  disabled={actionsDisabled}
                  onClick={() => onAction('stop')}
                >
                  <Square className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                  {t('Apps.action.stop')}
                </Button>
              ) : (
                <>
                  <Button
                    data-testid="apps-detail-launch"
                    tone="primary"
                    loading={activeAction === 'launch'}
                    disabled={actionsDisabled}
                    onClick={() => onAction('launch')}
                  >
                    <Play className="mr-2 h-4 w-4" aria-hidden="true" />
                    {t(runVisual === 'running'
                      ? 'Apps.action.focus'
                      : runVisual === 'failed' ? 'Apps.action.retry' : 'Apps.action.launch')}
                  </Button>
                  {actionPlan.secondary.some((action) => action.id === 'stop') ? (
                    <Button
                      data-testid="apps-detail-stop"
                      tone="secondary"
                      disabled={stopDisabled}
                      onClick={() => onAction('stop')}
                    >
                      <Square className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                      {t('Apps.action.stop')}
                    </Button>
                  ) : null}
                </>
              )}
              <Popover>
                <Tooltip content={t('Apps.detail.moreActions')} placement="bottom">
                  <PopoverTrigger asChild>
                    <IconButton
                      data-testid="apps-detail-more"
                      icon={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
                      tone="secondary"
                      aria-label={t('Apps.detail.moreActions')}
                    />
                  </PopoverTrigger>
                </Tooltip>
                <PopoverContent align="end" sideOffset={6} className="p-1">
                  <ActionMenu items={menuItems} ariaLabel={t('Apps.detail.moreActions')} />
                </PopoverContent>
              </Popover>
            </div>
          </div>

          <NimiTabs
            className="mt-4"
            items={tabs.items}
            value={activeTab}
            onValueChange={(value) => { void navigation.replace({
              ...buildAppsCatalogReturnDestination(destination),
              appId: identity.appId, appEntryKey: identity.entryKey, appSection: value as AppsDetailTab,
            }); }}
            ariaLabel={t('Apps.detail.tabsLabel')}
          />
        </header>
        <div className="min-w-0">
          {actionError ? <AppsActionErrorAlert error={actionError} className="mb-5" /> : null}

          <AppsDetailPanel tab={tabs.overview} activeTab={activeTab} className="space-y-4">
            {previewError ? (
              <InlineAlert
                tone="warning"
                data-testid="apps-dev-preview-error"
                action={(
                  <Button size="sm" tone="ghost" onClick={refreshPreview}>
                    {t('Common.retry')}
                  </Button>
                )}
              >
                <span>{t('Apps.store.previewError')}</span>
                {previewError !== 'preview-unavailable' ? (
                  <span className="mt-1 block font-mono text-xs opacity-85">{previewError}</span>
                ) : null}
              </InlineAlert>
            ) : null}
            {preview ? (
              <>
                <div className="sf [&>.sf-overview]:mt-0">
                  <DevelopmentStorefrontGallery preview={preview} language={i18n.language} selection={gallerySelection}>
                    <dl className="sf-facts">
                      {category && <div><dt>{t('Apps.storefront.categoryLabel')}</dt><dd>{category}</dd></div>}
                      <div>
                        <dt>{t('Apps.storefront.platformLabel')}</dt>
                        <dd><span><Monitor size={15} aria-hidden="true" />{t('Apps.unified.formatDesktop')}</span></dd>
                      </div>
                      <div><dt>{t('Apps.detail.lastUpdated')}</dt><dd>{lastUpdated}</dd></div>
                    </dl>
                    <StorefrontTags ids={preview.tag_ids} language={i18n.language} />
                  </DevelopmentStorefrontGallery>
                </div>
                <AppSourcesBanner entries={sourceEntries} onOpenEntry={onOpenEntry} onRemoveSource={onRemoveSource} actionsDisabled={actionsDisabled} />
                {effectiveReadme.status === 'error' && <AppsReadmeSection readme={effectiveReadme} />}
                <details data-testid="apps-about-section" className="group border-t border-[var(--nimi-border-subtle)] pt-4">
                  <summary className="desktop-module-section-title flex cursor-pointer list-none items-center gap-2">
                    <ChevronRight className="h-4 w-4 group-open:rotate-90" aria-hidden="true" />
                    {t('Apps.detail.aboutAppTitle', { name: devStorefrontView.displayName })}
                  </summary>
                  <div className="mt-4 space-y-5">
                    <AppsStorefrontNotes highlights={devStorefrontView.highlights} />
                    {capabilities}
                    {effectiveReadme.status !== 'error' && <AppsReadmeSection readme={effectiveReadme} />}
                  </div>
                </details>
              </>
            ) : (
              <AppsOverviewTab
                sourceEntries={sourceEntries}
                onRemoveSource={onRemoveSource}
                actionsDisabled={actionsDisabled}
                onOpenEntry={onOpenEntry}
                readme={effectiveReadme}
                showcase={(
                  <>
                    <AppsMediaShowcase
                      coverUrl={devStorefrontView.coverUrl}
                      gallery={devStorefrontView.gallery}
                      appName={devStorefrontView.displayName}
                    />
                    <AppsStorefrontNotes highlights={devStorefrontView.highlights} tags={devStorefrontView.tags} />
                  </>
                )}
                about={(
                  <>
                    {capabilities}
                    <AppsAboutSection
                      entry={entry}
                      displayName={devStorefrontView.displayName}
                      developer={null}
                      extraFacts={[
                        ...(category ? [{ label: t('Apps.storefront.categoryLabel'), value: category }] : []),
                        { label: t('Apps.detail.lastUpdated'), value: lastUpdated },
                      ]}
                      fallbackSummary={t('Apps.detail.localSummary')}
                      onOpenProperties={() => setPropertiesOpen(true)}
                    />
                  </>
                )}
              />
            )}
            {devStorefrontView.hasStorefront && !previewError ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[color:var(--nimi-text-muted)]" data-testid="apps-dev-storefront-banner">
                <span>{t('Apps.storefront.devPreviewBanner')}</span>
                <Button
                  tone="ghost"
                  size="sm"
                  data-testid="apps-dev-storefront-refresh"
                  leadingIcon={<RotateCw className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={refreshPreview}
                >
                  {t('Apps.storefront.devPreviewRefresh')}
                </Button>
              </div>
            ) : null}
          </AppsDetailPanel>

          <AppsDetailPanel tab={tabs.access} activeTab={activeTab} className="desktop-module-stack">
            <AppsAccessTabSections
              appId={registration.appId}
              appAccess={registration.appAccess}
              aiModelsAvailable={aiModelsAvailable}
              runRequirementsDescription={t('Apps.detail.runRequirementsLocalDescription')}
            />
          </AppsDetailPanel>

          <AppsDetailPanel tab={tabs.models} activeTab={activeTab}>
            <AppsAIConfigSection key={entry.identity.appId}
              appId={identity.appId}
              declaredCapabilityRefs={registration.capabilityContractRefs}
              onAIConfigChanged={onAIConfigChanged}
            />
          </AppsDetailPanel>
        </div>
      </DesktopStageContent>

      <AppsPropertiesDialog
        open={propertiesOpen}
        appName={identity.displayName}
        onClose={() => setPropertiesOpen(false)}
        sections={propertiesSections}
      />

      <ConfirmDialog
        open={confirmingRemove}
        title={t('Apps.confirm.removeDevelopment.title')}
        message={t('Apps.confirm.removeDevelopment.message', { app: identity.displayName })}
        confirmLabel={t('Apps.confirm.removeDevelopment.confirm')}
        cancelLabel={t('Common.cancel')}
        confirmTone="danger"
        loading={activeAction === 'remove'}
        onConfirm={() => {
          setConfirmingRemove(false);
          onAction('remove');
        }}
        onClose={() => setConfirmingRemove(false)}
      />
    </div>
  );
}

function InstalledAppsDetailView({
  entry,
  catalogUpdatedAtUnixMs = null,
  catalogRefreshInProgress = false,
  iconUrl = entry.iconUrl,
  sourceEntries,
  requestedSection,
  onBack,
  onOpenEntry,
  onRemoveSource,
  onAction,
  activeAction,
  actionsDisabled,
  actionError,
  onAIConfigChanged,
  readPackageInfo,
}: AppsDetailViewProps): ReactElement {
  const { t, i18n } = useTranslation();
  const navigation = useHomeNavigation();
  const destination = useHomeDestination();
  const selectTab = (appSection: AppsDetailTab) => void navigation.replace({
    ...buildAppsCatalogReturnDestination(destination),
    appId: entry.identity.appId, appEntryKey: entry.identity.entryKey, appSection,
  });
  const release = entry.committedRelease;
  const catalog = entry.catalogTarget;
  const denial = appPolicyDenial(entry);
  const installedRun = entry.run && 'accessAvailable' in entry.run ? entry.run : null;
  const focusFailure = activeAction === 'launch' ? null : installedFocusFailure(installedRun);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [copiedAppId, setCopiedAppId] = useState(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const aiModelsAvailable = appsAIConfigCapabilityContracts(release?.appAccess ?? []).length > 0;
  const activeTab = requestedSection === 'access' || requestedSection === 'ai-models' && aiModelsAvailable ? requestedSection : 'overview';

  const storefrontView = useMemo(
    () => resolvePackageStorefrontView(entry, i18n.language),
    [entry, i18n.language],
  );
  const productOrigin = resolveEntryOrigin(entry);
  const approved = catalog?.approvedTargetSelector.length ? catalog : null;
  const shownTarget = release ? null : approved;
  const localDownloadSize = formatPackageByteSize(shownTarget?.assetSize);
  const declaredCapabilities = entry.appInfo?.capabilityContractRefs ?? shownTarget?.capabilityContractRefs ?? [];
  const storagePolicyKind = entry.appInfo?.storagePolicyKind ?? shownTarget?.storagePolicyKind ?? null;
  const licenseIdentifier = entry.appInfo?.licenseIdentifier || shownTarget?.sourceLicenseSpdxExpression || null;
  const attribution = appSourceForEntry(entry) === 'verified' ? release ?? approved : null;
  const reviewDepthTier = attribution?.admissionTrustTier || null;
  const upstream = attribution?.productUpstream;

  useEffect(() => () => {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
    }
  }, []);

  const actionPlan = actionPlanForEntry(entry);
  const runVisual = appRunVisualState(entry.run?.state ?? null);
  const runTransition = appRunTransition(runVisual, activeAction);
  // Desktop accepts a stop while Runtime still prepares the launch.
  const installedStartPending = Boolean(release) && runTransition === 'starting';
  const stopDisabled = appsStopDisabled(actionsDisabled, activeAction);

  const declaredAppAccess = release?.appAccess ?? catalog?.appAccess ?? [];
  // A list summary has no safety declaration. Installed versions use their own local snapshot.
  const safetyDeclarationState = resolveSafetyDeclarationState({
    installedVersion: release?.version ?? null,
    installedInfo: entry.appInfo,
    installedInfoError: entry.appInfoError,
    catalog: shownTarget,
  });
  const safetyDeclarationSource: AppsSafetyDeclarationSource = appSourceForEntry(entry) === 'user_imported' ? 'local' : 'registry';
  const safetyDeclarationSection = (compact: boolean): ReactElement => (
    <AppsSafetyDeclarationSection
      declaration={safetyDeclarationState.status === 'loaded' ? safetyDeclarationState.declaration : null}
      source={safetyDeclarationSource}
      version={safetyDeclarationState.status === 'loaded' ? safetyDeclarationState.version : null}
      state={safetyDeclarationState.status}
      compact={compact}
    />
  );
  const readme: ProjectReadmeState = entry.appInfoError
    ? { status: 'error' }
    : entry.appInfo
      ? { status: 'loaded', content: storefrontView.introductionMarkdown || null, truncated: false }
      : !release && !approved
        ? { status: 'loaded', content: null, truncated: false }
        : { status: 'loading' };
  const aboutDeveloper = entry.appInfo?.author?.trim()
    || (shownTarget?.publisherGithubNamespace?.trim() ? `@${shownTarget.publisherGithubNamespace.trim()}` : null);
  const aboutLinks = [
    ...(entry.appInfo?.homepageUrl ? [{ id: 'homepage', label: t('Apps.info.homepage'), url: entry.appInfo.homepageUrl }] : []),
    ...(entry.appInfo?.supportUrl ? [{ id: 'support', label: t('Apps.info.support'), url: entry.appInfo.supportUrl }] : []),
    ...(shownTarget?.sourceRepository ? [{ id: 'repository', label: t('Apps.catalog.sourceRepository'), url: shownTarget.sourceRepository }] : []),
  ];
  const aboutExtraFacts: readonly { readonly label: string; readonly value: string; readonly href?: string }[] = [
    ...(storefrontView.category
      ? [{ label: t('Apps.storefront.categoryLabel'), value: t(`Apps.storefront.category.${storefrontView.category}`) }]
      : []),
    ...(upstream?.name
      ? [{
          label: t('Apps.storefront.upstreamLabel'),
          value: upstream.name,
          href: upstream.url || undefined,
        }]
      : []),
    ...(localDownloadSize ? [{ label: t('Apps.storefront.downloadSizeLabel'), value: localDownloadSize }] : []),
    ...(entry.appInfo?.targetId || shownTarget ? [{ label: t('Apps.storefront.platformLabel'), value: entry.appInfo?.targetId || shownTarget!.targetId }] : []),
    ...(licenseIdentifier ? [{ label: t('Apps.storefront.licenseLabel'), value: licenseIdentifier }] : []),
    ...(storagePolicyKind
      ? [{
          label: t('Apps.storefront.storageLabel'),
          value: t(storagePolicyKind === 'app-owned-os-storage' ? 'Apps.info.osStorage' : 'Apps.info.nimiStorage'),
        }]
      : []),
    ...(reviewDepthTier
      ? [{
          label: t('Apps.storefront.reviewDepthLabel'),
          value: t(`Apps.storefront.reviewDepth.${reviewDepthTier}`, { defaultValue: reviewDepthTier }),
        }]
      : []),
  ];

  const tabs = useAppsDetailTabs(t, aiModelsAvailable);

  const copyAppId = (): void => {
    void navigator.clipboard?.writeText(entry.identity.appId).then(() => {
      setCopiedAppId(true);
      if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = window.setTimeout(() => setCopiedAppId(false), 1_600);
    }).catch(() => {
      // Clipboard is a convenience; a rejected write needs no surface.
    });
  };

  const menuItems: NimiMenuItem[] = [
    {
      id: 'properties',
      label: t('Apps.detail.propertiesTitle'),
      icon: <Settings className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => setPropertiesOpen(true),
    },
    ...(actionPlan.secondary.some((action) => action.id === 'stop') || installedStartPending ? [{
      id: 'stop',
      label: t('Apps.action.stop'),
      icon: <Square className="h-4 w-4" aria-hidden="true" />,
      disabled: stopDisabled,
      onSelect: () => onAction('stop'),
    }] : []),
    ...(hasAvailableCatalogUpdate(entry) ? [{
      id: 'update',
      label: t('Apps.update.toVersion', { version: entry.catalogTarget?.version }),
      icon: <Download className="h-4 w-4" aria-hidden="true" />,
      disabled: actionsDisabled || !canRequestCatalogUpdate(entry),
      onSelect: () => onAction('update'),
    }] : []),
    ...(release?.sourceClass === AppPackageSourceClass.USER_IMPORTED ? [{
      id: 'local-update',
      label: t('Apps.localImport.updateAction'),
      icon: <Download className="h-4 w-4" aria-hidden="true" />,
      disabled: actionsDisabled || !canRequestLocalPackageUpdate(entry),
      onSelect: () => onAction('update'),
    }] : []),
    ...(entry.packageJob?.cancelable ? [{
      id: 'cancel-job',
      label: t('Apps.action.cancel'),
      icon: <X className="h-4 w-4" aria-hidden="true" />,
      disabled: actionsDisabled,
      onSelect: () => onAction('cancel-job'),
    }] : []),
    {
      id: 'copy-app-id',
      label: copiedAppId ? t('Apps.detail.appIdCopied') : t('Apps.detail.copyAppId'),
      icon: copiedAppId
        ? <Check className="h-4 w-4" aria-hidden="true" />
        : <Copy className="h-4 w-4" aria-hidden="true" />,
      onSelect: copyAppId,
    },
    ...(canRequestUninstall(entry) ? [{
      id: 'uninstall',
      label: t('Apps.action.uninstall'),
      icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
      tone: 'danger' as const,
      disabled: actionsDisabled,
      onSelect: () => setConfirmUninstall(true),
    }] : []),
  ];

  const propertiesSections: AppsPropertiesSection[] = [
    {
      id: 'general',
      label: t('Apps.detail.generalSectionTitle'),
      rows: [
        { label: t('LocalDevelopment.field.app'), value: entry.identity.appId, mono: true },
        { label: t('Apps.detail.source'), value: t(appSourceForEntry(entry) === 'user_imported' ? 'Apps.sourceBadge.userImported' : 'Apps.sourceBadge.verified') },
        { label: t('Apps.detail.catalogVersion'), value: release?.version ?? catalog?.version ?? t('Apps.version.notInstalled'), mono: true },
      ],
    },
    ...(release || catalog ? [{
      id: 'technical',
      label: t('Apps.detail.technicalTitle'),
      rows: [
        ...(release ? [{ label: t('Apps.detail.releaseRef'), value: release.releaseRef, mono: true }] : []),
        ...(release?.policyDenial?.revision ? [{ label: t('Apps.catalog.policyRevision'), value: release.policyDenial.revision, mono: true }] : []),
        ...(release
          ? (entry.appInfo ? [
            { label: t('Apps.catalog.capabilities'), value: entry.appInfo.capabilityContractRefs.join(', ') || t('Apps.catalog.none'), mono: true },
            { label: t('Apps.catalog.storage'), value: entry.appInfo.storagePolicyKind, mono: true },
            { label: t('Apps.catalog.storageDisclosures'), value: formatStorageDisclosures(entry.appInfo.osStorageDisclosure, t) || t('Apps.catalog.none'), mono: true },
          ] : [])
          : (catalog ? [
            { label: t('Apps.catalog.capabilities'), value: catalog.capabilityContractRefs.join(', ') || t('Apps.catalog.none'), mono: true },
            { label: t('Apps.catalog.storage'), value: catalog.storagePolicyKind, mono: true },
            { label: t('Apps.catalog.storageDisclosures'), value: formatStorageDisclosures(catalog.osStorageDisclosures, t) || t('Apps.catalog.none'), mono: true },
          ] : [])),
      ],
    }] : []),
    {
      id: 'safety',
      label: t('Apps.safety.sectionTitle'),
      content: safetyDeclarationSection(false),
    },
    ...(approved ? [{
      id: 'registry',
      label: t('Apps.detail.catalogTargetTitle'),
      rows: catalogRegistryFactRows(approved, t),
    }] : []),
    ...(release ? [{
      id: 'update',
      label: t('Apps.detail.updateSectionTitle'),
      content: (
        <AppsUpdateSection
          entry={entry}
          readPackageInfo={readPackageInfo}
          onAction={onAction}
          actionsDisabled={actionsDisabled}
          actionPending={activeAction === 'update'}
        />
      ),
    }] : []),
    // The overview owns the README; installed Apps keep release notes and
    // license with the version facts in the 更新 pane. Without an installed
    // release that pane is absent, so the documents pane covers them here.
    ...(release ? [] : [{
      id: 'documents',
      label: t('Apps.detail.documentsSectionTitle'),
      content: <AppsDistributionDocuments info={entry.appInfo} error={entry.appInfoError} kinds={['releaseNotes', 'license']} />,
    }]),
  ];

  return (
    <div data-testid="apps-detail-body" data-installed-detail className="flex min-h-0 flex-1 flex-col">
      <DesktopStageContent contentClassName="desktop-module-stack">
        <header className="min-w-0">
          <Button
            data-testid="apps-detail-back"
            tone="ghost"
            size="sm"
            onClick={onBack}
            className="-ml-2 mb-3"
          >
            <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            {t('Apps.library.backToLibrary')}
          </Button>

          <div className="desktop-module-header">
            <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
              <AppArtworkIcon
                appId={entry.identity.appId}
                displayName={entry.identity.displayName}
                iconUrl={iconUrl}
                size="detail"
                className="desktop-module-header-icon"
              />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  <h1 data-testid="apps-detail-title" className="desktop-module-title">
                    {storefrontView.displayName}{appSourceForEntry(entry) === 'verified' ? (
                      <AppSourceBadge source="verified" description={t('Apps.sourceBadge.verifiedDescription')} className="ml-1.5 mt-1 align-top" />
                    ) : null}
                  </h1>
                  {productOrigin ? (
                    <span
                      data-testid="apps-detail-origin-badge"
                      className="inline-flex items-center rounded-full border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,transparent)] px-2.5 py-0.5 text-xs font-medium text-[var(--nimi-action-primary-bg)]"
                    >
                      {t(`Apps.storefront.origin.${productOrigin}`)}
                    </span>
                  ) : null}
                  {release && runVisual !== 'stopped' && runTransition === null ? <AppRunStatusBadge entry={entry} /> : null}
                  {release ? (
                    <span className="text-sm text-[color:var(--nimi-text-secondary)]" data-testid="apps-installed-access">
                      {t(installedRun?.accessAvailable ? 'Apps.installedAccess.ready' : 'Apps.installedAccess.unavailable')}
                    </span>
                  ) : null}
                </div>
                {storefrontView.summary ? (
                  <p data-testid="apps-detail-summary" className="mt-1.5 break-words text-sm leading-6 text-[color:var(--nimi-text-secondary)]">
                    {storefrontView.summary}
                  </p>
                ) : null}
                {appSourceForEntry(entry) !== 'verified' ? (
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <AppSourceBadge source={appSourceForEntry(entry)} variant="quiet" />
                  </div>
                ) : null}
                {release || entry.packageJob ? (
                  <AppPackageStatusLine entry={entry} showInstalledVersion={false} className="mt-1.5" />
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {canRequestCatalogInstall(entry) ? (
                <Button
                  data-testid="apps-detail-install"
                  tone="primary"
                  loading={activeAction === 'install'}
                  disabled={actionsDisabled}
                  onClick={() => onAction('install')}
                >
                  <Download className="mr-2 h-4 w-4" aria-hidden="true" />
                  {localDownloadSize
                    ? t('Apps.storefront.installWithSize', { size: localDownloadSize })
                    : t('Apps.action.install')}
                </Button>
              ) : runTransition ? (
                <>
                  <Button
                    data-testid={`apps-installed-${runTransition}`}
                    tone={runTransition === 'starting' ? 'primary' : 'secondary'}
                    loading
                  >
                    {t(`Apps.runState.${runTransition}`)}
                  </Button>
                  {installedStartPending ? (
                    <AppsStartingStopButton testId="apps-installed-stop" disabled={stopDisabled} onStop={() => onAction('stop')} />
                  ) : null}
                </>
              ) : actionPlan.primary?.id === 'repair' ? (
                <Button tone="primary" loading={activeAction === 'repair'} disabled={actionsDisabled} onClick={() => onAction('repair')}>
                  {t('Apps.action.restoreFiles')}
                </Button>
              ) : actionPlan.primary ? (
                <Button
                  data-testid="apps-installed-launch"
                  tone="primary"
                  loading={activeAction === 'launch'}
                  disabled={actionsDisabled}
                  onClick={() => onAction('launch')}
                >
                  <Play className="mr-2 h-4 w-4" aria-hidden="true" />
                  {t(installedRun?.state === 'running'
                    ? 'Apps.action.focus'
                    : runVisual === 'failed' ? 'Apps.action.retry' : 'Apps.action.launch')}
                </Button>
              ) : null}
              <Popover>
                <Tooltip content={t('Apps.detail.moreActions')} placement="bottom">
                  <PopoverTrigger asChild>
                    <IconButton
                      data-testid="apps-detail-more"
                      icon={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
                      tone="secondary"
                      aria-label={t('Apps.detail.moreActions')}
                    />
                  </PopoverTrigger>
                </Tooltip>
                <PopoverContent align="end" sideOffset={6} className="p-1">
                  <ActionMenu items={menuItems} ariaLabel={t('Apps.detail.moreActions')} />
                </PopoverContent>
              </Popover>
            </div>
          </div>
          {entry.catalogStale ? (() => {
            const formattedTime = typeof catalogUpdatedAtUnixMs === 'number'
              && Number.isFinite(catalogUpdatedAtUnixMs)
              && catalogUpdatedAtUnixMs > 0
              ? new Intl.DateTimeFormat(i18n.language || undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(new Date(catalogUpdatedAtUnixMs))
              : null;
            return (
              <InlineAlert
                tone={catalogRefreshInProgress ? 'info' : 'warning'}
                className="mt-3"
                data-testid="apps-detail-catalog-stale"
                data-refreshing={catalogRefreshInProgress ? 'true' : undefined}
              >
                {catalogRefreshInProgress ? (
                  <span className="inline-flex items-center gap-1.5">
                    <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    <span>
                      {formattedTime
                        ? t('Apps.catalog.refreshingWithTime', { updatedAt: formattedTime })
                        : t('Apps.catalog.refreshing')}
                    </span>
                  </span>
                ) : formattedTime ? (
                  t('Apps.catalog.staleWithTime', { updatedAt: formattedTime })
                ) : (
                  t('Apps.catalog.stale')
                )}
              </InlineAlert>
            );
          })() : null}
          {denial ? (
            <InlineAlert tone="danger" className="mt-3" data-testid="apps-catalog-policy-blocked">
              {appPolicyMessage(denial, t)}
            </InlineAlert>
          ) : null}
          {focusFailure ? <AppsActionErrorAlert className="mt-3" testId="apps-focus-failed" error={{ message: t('Apps.focusFailed'), detail: focusFailure }} />
            : release && installedRun?.message ? (() => {
              const userMessage = installedLaunchFailureMessage(installedRun, t);
              return (
                <AppsActionErrorAlert
                  className="mt-3"
                  error={{
                    message: userMessage,
                    detail: installedRun.message !== userMessage ? installedRun.message : null,
                  }}
                />
              );
            })() : null}
          <NimiTabs
            className="mt-4"
            items={tabs.items}
            value={activeTab}
            onValueChange={(value) => selectTab(value as AppsDetailTab)}
            ariaLabel={t('Apps.detail.tabsLabel')}
          />
        </header>
        <div className="min-w-0">
          {actionError ? <AppsActionErrorAlert error={actionError} className="mb-5" /> : null}
          <AppsDetailPanel tab={tabs.overview} activeTab={activeTab} className="desktop-module-stack">
            <AppsOverviewTab
              sourceEntries={sourceEntries}
              onRemoveSource={onRemoveSource}
              actionsDisabled={actionsDisabled}
              onOpenEntry={onOpenEntry}
              readme={readme}
              showcase={(
                <>
                  <AppsMediaShowcase
                    key={entry.identity.entryKey}
                    coverUrl={storefrontView.coverUrl}
                    gallery={storefrontView.gallery}
                    appName={storefrontView.displayName}
                    collapsedByDefault={Boolean(release)}
                  />
                  <AppsStorefrontNotes
                    highlights={storefrontView.highlights}
                    tags={storefrontView.tags}
                  />
                </>
              )}
              footer={entry.appInfo?.releaseNotesMarkdown ? (
                <details
                  data-testid="apps-detail-release-notes"
                  className="mt-6 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4"
                >
                  <summary className="cursor-pointer rounded-sm text-sm font-semibold text-[color:var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]">
                    {t('Apps.storefront.releaseNotesTitle')} · {entry.appInfo.version}
                  </summary>
                  <div className="mt-3">
                    <AppsReadmeMarkdown content={entry.appInfo.releaseNotesMarkdown} />
                  </div>
                </details>
              ) : null}
              about={(
                <>
                  <AppsCapabilitiesCard
                    capabilities={declaredCapabilities}
                    opensAppModels={aiModelsAvailable}
                    onManageCapabilities={() => {
                      if (aiModelsAvailable) {
                        selectTab('ai-models');
                      } else {
                        void navigation.push({ id: 'runtime' });
                      }
                    }}
                  />
                  <AppsAboutSection
                    entry={entry}
                    displayName={storefrontView.displayName}
                    developer={aboutDeveloper}
                    extraFacts={aboutExtraFacts}
                    links={aboutLinks}
                    onOpenProperties={() => setPropertiesOpen(true)}
                  />
                  <div className="mt-4" data-testid="apps-detail-safety-overview">
                    {safetyDeclarationSection(true)}
                  </div>
                </>
              )}
            />
          </AppsDetailPanel>

          <AppsDetailPanel tab={tabs.access} activeTab={activeTab} className="desktop-module-stack">
            <AppsAccessTabSections
              appId={entry.identity.appId}
              appAccess={declaredAppAccess}
              aiModelsAvailable={aiModelsAvailable}
              runRequirementsDescription={t('Apps.detail.runRequirementsInstalledDescription')}
            />
            {release ? (
              <AppsRemoteWakeSection
                appId={entry.identity.appId}
                launchSelector={release.launchSelector}
              />
            ) : null}
          </AppsDetailPanel>

          <AppsDetailPanel tab={tabs.models} activeTab={activeTab}>
            <AppsAIConfigSection key={entry.identity.appId} appId={entry.identity.appId}
              declaredCapabilityRefs={entry.appInfo?.capabilityContractRefs ?? []}
              onAIConfigChanged={onAIConfigChanged} />
          </AppsDetailPanel>
        </div>
      </DesktopStageContent>

      <AppsPropertiesDialog
        open={propertiesOpen}
        appName={entry.identity.displayName}
        onClose={() => setPropertiesOpen(false)}
        sections={propertiesSections}
      />

      <ConfirmDialog
        open={confirmUninstall}
        title={t('Apps.confirm.uninstall.title')}
        message={t(appSourceForEntry(entry) === 'user_imported'
          ? 'Apps.confirm.uninstall.localMessage'
          : 'Apps.confirm.uninstall.message', { app: entry.identity.displayName })}
        confirmLabel={t('Apps.action.uninstall')}
        cancelLabel={t('Common.cancel')}
        confirmTone="danger"
        loading={confirmUninstall && activeAction === 'uninstall'}
        onConfirm={() => {
          onAction('uninstall');
          setConfirmUninstall(false);
        }}
        onClose={() => setConfirmUninstall(false)}
      />
    </div>
  );
}

const SOURCE_TILE_ICON = Object.freeze({
  local_development: Code2,
  user_imported: PackageOpen,
  verified: BadgeCheck,
} as const);

/** Sits beside 启动中 so a slow start can be abandoned without the ⋯ menu. */
function AppsStartingStopButton({ testId, disabled, onStop }: {
  readonly testId: string;
  readonly disabled: boolean;
  readonly onStop: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Button data-testid={testId} tone="secondary" disabled={disabled} onClick={onStop}>
      <Square className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
      {t('Apps.action.stop')}
    </Button>
  );
}

/**
 * Other sources preserve their own actions. Local-development registrations
 * sit in a collapsed, height-bounded list so accumulated registrations do not
 * push the usage guide out of view.
 */
export function AppSourcesBanner({ entries, onOpenEntry, onRemoveSource, actionsDisabled, className = '' }: {
  readonly entries: readonly DesktopAppsEntry[];
  readonly onOpenEntry: (entryKey: string) => void;
  readonly onRemoveSource?: (entryKey: string) => void;
  readonly actionsDisabled: boolean;
  readonly className?: string;
}): ReactElement | null {
  const { t, i18n } = useTranslation();
  const [removingEntryKey, setRemovingEntryKey] = useState<string | null>(null);
  const removingEntry = entries.find((entry) => entry.identity.entryKey === removingEntryKey && entry.localDevelopment);
  if (entries.length === 0) return null;
  const localSources = entries.filter((sourceEntry) => sourceEntry.localDevelopment);
  const packageSources = entries.filter((sourceEntry) => !sourceEntry.localDevelopment);
  const renderSource = (sourceEntry: DesktopAppsEntry) => {
    const source = appSourceForEntry(sourceEntry);
    const downloadable = source === 'verified' && !sourceEntry.committedRelease;
    const Icon = downloadable ? Download : SOURCE_TILE_ICON[source];
    const headlineKey = source === 'verified'
      ? (downloadable ? 'Apps.detail.otherSourcesDownloadTitle' : 'Apps.detail.otherSourcesRegistryInstalledTitle')
      : source === 'local_development'
        ? 'Apps.detail.otherSourcesLocalDevTitle'
        : 'Apps.detail.otherSourcesImportedTitle';
    const statusText = sourceEntry.committedRelease
      ? t('Apps.version.installed', { version: sourceEntry.committedRelease.version })
      : sourceEntry.localDevelopment
        ? sourceEntry.localDevelopment.canonicalProjectRoot
        : t('Apps.version.notInstalled');
    return (
      <li key={sourceEntry.identity.entryKey} className="flex flex-wrap items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_12%,transparent)] text-[var(--nimi-action-primary-bg)]">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-[1_1_12rem]">
          <p className="text-sm font-medium leading-5 text-[color:var(--nimi-text-primary)]">{t(headlineKey)}</p>
          <p className="truncate text-xs leading-4 text-[color:var(--nimi-text-secondary)]">{statusText}</p>
          {sourceEntry.localDevelopment ? (
            <p className="text-xs leading-4 text-[color:var(--nimi-text-secondary)]">
              {t('Apps.detail.registeredAt')} · {registrationTime(sourceEntry.localDevelopment.registeredAtUnixMs, i18n.language)}
            </p>
          ) : null}
        </div>
        <Button
          tone="secondary"
          size="sm"
          className="shrink-0"
          data-testid={`apps-source-entry-${sourceEntry.identity.entryKey}`}
          onClick={() => onOpenEntry(sourceEntry.identity.entryKey)}
        >
          {t('Apps.detail.viewSource')}
          <ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        {sourceEntry.localDevelopment && onRemoveSource ? (
          <Button
            tone="ghost"
            size="sm"
            disabled={actionsDisabled}
            data-testid={`apps-remove-source-${sourceEntry.identity.entryKey}`}
            onClick={() => setRemovingEntryKey(sourceEntry.identity.entryKey)}
          >
            <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            {t('Apps.action.removeDevelopment')}
          </Button>
        ) : null}
      </li>
    );
  };
  return (
    <section
      data-testid="apps-other-sources"
      aria-label={t('Apps.detail.otherSourcesLabel')}
      className={`rounded-xl border border-[color:var(--nimi-status-info-soft-border)] bg-[var(--nimi-status-info-soft-bg)] px-3.5 py-2.5 ${className}`}
    >
      {packageSources.length > 0 ? (
        <ul className="space-y-2">{packageSources.map(renderSource)}</ul>
      ) : null}
      {localSources.length > 0 ? (
        <details data-testid="apps-other-development-sources" className={packageSources.length > 0 ? 'mt-2' : ''}>
          <summary className="cursor-pointer rounded-md text-sm font-medium text-[color:var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-action-primary-bg)]">
            {t('Apps.detail.otherDevelopmentSources', { count: localSources.length })}
          </summary>
          <ScrollArea className="mt-3 max-h-64" viewportClassName="overscroll-contain [&>div]:!block" contentClassName="pr-1">
            <ul className="space-y-2">{localSources.map(renderSource)}</ul>
          </ScrollArea>
        </details>
      ) : null}
      <ConfirmDialog
        open={Boolean(removingEntry)}
        title={t('Apps.confirm.removeDevelopment.title')}
        message={<>
          <p>{t('Apps.confirm.removeDevelopment.message', { app: removingEntry?.identity.displayName ?? '' })}</p>
          {removingEntry?.localDevelopment ? <p className="mt-2 text-xs">
            {t('Apps.detail.registeredAt')} · {registrationTime(removingEntry.localDevelopment.registeredAtUnixMs, i18n.language)}
          </p> : null}
        </>}
        confirmLabel={t('Apps.confirm.removeDevelopment.confirm')}
        cancelLabel={t('Common.cancel')}
        confirmTone="danger"
        loading={actionsDisabled}
        onConfirm={() => {
          if (removingEntry && !actionsDisabled) onRemoveSource?.(removingEntry.identity.entryKey);
          setRemovingEntryKey(null);
        }}
        onClose={() => setRemovingEntryKey(null)}
      />
    </section>
  );
}

/**
 * Overview tab layout shared by every App source: the cross-source banner
 * spans the full width; on wide windows the about band moves into a
 * right-hand rail so the README can use the remaining width instead of
 * leaving the side of the page empty. Below that breakpoint the bands stack
 * in the original order.
 */
function AppsOverviewTab({ sourceEntries, onOpenEntry, onRemoveSource, actionsDisabled, about, readme, showcase = null, footer = null }: {
  readonly sourceEntries: readonly DesktopAppsEntry[];
  readonly onOpenEntry: (entryKey: string) => void;
  readonly onRemoveSource?: (entryKey: string) => void;
  readonly actionsDisabled: boolean;
  readonly about: ReactNode;
  readonly readme: ProjectReadmeState;
  readonly showcase?: ReactNode;
  readonly footer?: ReactNode;
}): ReactElement {
  const hasReadme = readme.status !== 'loaded' || Boolean(readme.content);
  const hasMainContent = hasReadme || Boolean(showcase) || Boolean(footer);
  return (
    <>
      <AppSourcesBanner entries={sourceEntries} onOpenEntry={onOpenEntry} onRemoveSource={onRemoveSource} actionsDisabled={actionsDisabled} />
      {hasMainContent ? (
        <div className="flex flex-col gap-7 @min-[820px]:grid @min-[820px]:grid-cols-[minmax(0,1fr)_minmax(260px,320px)] @min-[820px]:items-start">
          <div className="min-w-0 @min-[820px]:order-2">{about}</div>
          <div className="min-w-0 @min-[820px]:order-1">
            {showcase}
            <AppsReadmeSection readme={readme} />
            {footer}
          </div>
        </div>
      ) : about}
    </>
  );
}

function AppsCapabilitiesCard({ capabilities, opensAppModels = false, onManageCapabilities }: {
  readonly capabilities: readonly string[];
  readonly opensAppModels?: boolean;
  readonly onManageCapabilities: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  if (capabilities.length === 0) return null;
  return (
    <section
      data-testid="apps-capabilities-card"
      aria-label={t('Apps.storefront.capabilitiesCardTitle')}
      className="mb-5 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4"
    >
      <h2 className="text-sm font-semibold text-[color:var(--nimi-text-primary)]">
        {t('Apps.storefront.capabilitiesCardTitle')}
      </h2>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {capabilities.map((cap) => {
          const copyKey = CAPABILITY_COPY_KEYS[cap];
          return (
            <span
              key={cap}
              title={cap}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_8%,transparent)] px-2.5 py-1 text-xs font-medium text-[color:var(--nimi-text-primary)]"
            >
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--nimi-action-primary-bg)]" aria-hidden="true" />
              {copyKey ? t(copyKey.label) : cap}
            </span>
          );
        })}
      </div>
      <Button
        tone="ghost"
        size="sm"
        className="-ml-2 mt-2"
        onClick={onManageCapabilities}
      >
        {t(opensAppModels ? 'Apps.storefront.capabilitiesManageAppModelsAction' : 'Apps.storefront.capabilitiesManageAction')}
        <ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    </section>
  );
}

/**
 * About band shared by every App source: the source story plus a compact
 * facts strip. Deep diagnostics stay in the properties dialog behind
 * "more info".
 */
function AppsAboutSection({ entry, displayName, developer, extraFacts = [], fallbackSummary = null, links = [], onOpenProperties }: {
  readonly entry: DesktopAppsEntry;
  readonly displayName?: string;
  readonly developer: string | null;
  readonly extraFacts?: readonly { readonly label: string; readonly value: string; readonly href?: string }[];
  readonly fallbackSummary?: string | null;
  readonly links?: readonly { readonly id: string; readonly label: string; readonly url: string }[];
  readonly onOpenProperties: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { identity } = entry;
  const resolvedName = displayName?.trim() || identity.displayName;
  const version = entry.localDevelopment
    ? null
    : entry.committedRelease?.version?.trim() || entry.catalogTarget?.version?.trim();
  // Catalog and package info expose no creation or publication dates.
  // A local installation commit is not the App's online update date.
  const facts: readonly { readonly label: string; readonly value: string; readonly href?: string }[] = [
    ...(developer ? [{ label: t('Apps.detail.developer'), value: developer }] : []),
    ...(version ? [{ label: t('Apps.detail.catalogVersion'), value: version }] : []),
    ...extraFacts,
  ];
  return (
    <section
      data-testid="apps-about-section"
      aria-label={t('Apps.detail.aboutAppTitle', { name: resolvedName })}
    >
      <h2 className="desktop-module-section-title">
        {t('Apps.detail.aboutAppTitle', { name: resolvedName })}
      </h2>
      {entry.summary || !fallbackSummary ? null : (
        <p className="mt-2 text-sm leading-6 text-[color:var(--nimi-text-secondary)]">
          {fallbackSummary}
        </p>
      )}
      <div className="mt-4 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4">
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 @min-[820px]:grid-cols-1">
          {facts.map((item) => {
            const safeHref = item.href ? readmeExternalHref(item.href) : null;
            return (
              <div key={item.label} className="min-w-0">
                <dt className="text-xs leading-4 text-[color:var(--nimi-text-muted)]">{item.label}</dt>
                <dd className="mt-1 break-words text-sm font-medium leading-5 text-[color:var(--nimi-text-primary)]">
                  {safeHref ? (
                    <a
                      href={safeHref}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--nimi-action-primary-bg)] underline decoration-[color-mix(in_srgb,var(--nimi-action-primary-bg)_40%,transparent)] underline-offset-2 hover:decoration-current"
                      onClick={(event) => {
                        event.preventDefault();
                        void openExternalUrl(safeHref).catch(() => undefined);
                      }}
                    >
                      {item.value}
                    </a>
                  ) : item.value}
                </dd>
              </div>
            );
          })}
        </dl>
        <div className="mt-4 flex items-center">
          <Button
            tone="ghost"
            size="sm"
            className="-ml-2"
            data-testid="apps-about-more"
            onClick={onOpenProperties}
          >
            {t('Apps.detail.moreInfo')}
            <ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
      {links.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
          {links.map((link, index) => {
            const href = readmeExternalHref(link.url);
            if (!href) return null;
            return (
              <span key={link.id} className="flex items-center gap-2">
                {index > 0 ? <span aria-hidden="true" className="text-[color:var(--nimi-text-muted)]">·</span> : null}
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm font-medium text-[var(--nimi-action-primary-bg)] underline decoration-[color-mix(in_srgb,var(--nimi-action-primary-bg)_40%,transparent)] underline-offset-2 hover:decoration-current"
                  onClick={(event) => {
                    event.preventDefault();
                    void openExternalUrl(href).catch(() => undefined);
                  }}
                >
                  {link.label}
                </a>
              </span>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/**
 * README document band shared by every App source. Local-development Apps
 * read the root NIMI_APP.md through the host bridge; installed and Registry
 * Apps read the portable README from the package info.
 */
function AppsReadmeSection({ readme }: { readonly readme: ProjectReadmeState }): ReactElement | null {
  const { t } = useTranslation();
  if (readme.status === 'loaded' && !readme.content) return null;
  return (
    <section data-testid="apps-documents-section">
      <div>
        {readme.status === 'loading' ? (
          <div data-testid="apps-readme-loading" aria-label={t('Apps.loading')} className="space-y-3">
            <div className="h-6 w-1/3 animate-pulse motion-reduce:animate-none rounded bg-[color-mix(in_srgb,var(--nimi-surface-active)_64%,transparent)]" />
            <div className="h-4 w-full animate-pulse motion-reduce:animate-none rounded bg-[color-mix(in_srgb,var(--nimi-surface-active)_54%,transparent)]" />
            <div className="h-4 w-5/6 animate-pulse motion-reduce:animate-none rounded bg-[color-mix(in_srgb,var(--nimi-surface-active)_54%,transparent)]" />
            <div className="h-4 w-2/3 animate-pulse motion-reduce:animate-none rounded bg-[color-mix(in_srgb,var(--nimi-surface-active)_54%,transparent)]" />
          </div>
        ) : readme.status === 'error' ? (
          <InlineAlert tone="warning" data-testid="apps-readme-error">{t('Apps.detail.readmeError')}{readme.field && <> <code>{readme.field}</code></>}</InlineAlert>
        ) : readme.status === 'loaded' && readme.content ? (
          <div data-testid="apps-readme" className="w-full min-w-0">
            {readme.truncated ? <InlineAlert tone="info" className="mb-3">{t('Apps.detail.readmeTruncated')}</InlineAlert> : null}
            <AppsReadmeMarkdown content={readme.content} />
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Nimi Access tab shared by every App source: the declared App Access
 * domains plus the run-requirements notes. Local-development Apps pass
 * their registration declaration; installed and Registry Apps pass the
 * release or catalog declaration.
 */
function AppsAccessTabSections({ appId, appAccess, aiModelsAvailable, runRequirementsDescription }: {
  readonly appId: string;
  readonly appAccess: readonly string[];
  readonly aiModelsAvailable: boolean;
  readonly runRequirementsDescription: string;
}): ReactElement {
  const { t } = useTranslation();
  const navigation = useHomeNavigation();
  return (
    <>
      <Button tone="secondary" onClick={() => { void navigation.push({ id: 'connections', connectionAppId: appId }); }}>{t('Navigation.connections')}</Button>
      <DetailSection title={t('Apps.detail.accessTitle')} description={t('Apps.detail.accessDescription')}>
        <InlineAlert
          tone="info"
          icon={<Info className="h-4 w-4" aria-hidden="true" />}
          className="mt-4"
        >
          {t('Apps.detail.accessDeclarationNote')}
        </InlineAlert>

        <div data-testid="apps-detail-app-access" className="mt-4">
          {appAccess.length === 0 ? (
            <div className="rounded-[var(--nimi-radius-md)] border border-dashed border-[color:var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-5 py-6 text-center">
              <ShieldCheck className="mx-auto h-7 w-7 text-[var(--nimi-status-success)]" aria-hidden="true" />
              <h3 className="mt-3 text-sm font-semibold text-[color:var(--nimi-text-primary)]">{t('Apps.detail.noAccessTitle')}</h3>
              <p className="mt-1 text-sm leading-6 text-[color:var(--nimi-text-secondary)]">{t('Apps.detail.noAccessDescription')}</p>
            </div>
          ) : (
            <ul className="divide-y divide-[color:var(--nimi-border-subtle)] rounded-[var(--nimi-radius-md)] border border-[color:var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)]">
              {appAccess.map((domain) => {
                const copyKey = APP_ACCESS_COPY_KEYS[domain as keyof typeof APP_ACCESS_COPY_KEYS];
                const Icon = (copyKey
                  ? APP_ACCESS_FEATURE_ICON[domain as keyof typeof APP_ACCESS_FEATURE_ICON]
                  : undefined) ?? ShieldQuestion;
                return (
                  <li key={domain} data-app-access={domain} className="flex items-start gap-3 px-5 py-4">
                    <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_10%,transparent)] text-[var(--nimi-action-primary-bg)]">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                        <h3 className="text-sm font-semibold text-[color:var(--nimi-text-primary)]">
                          {copyKey ? t(`Apps.accessDomain.${copyKey}.label`) : t('Apps.accessDomain.unknown.label')}
                        </h3>
                        <code className="rounded-md bg-[color-mix(in_srgb,var(--nimi-surface-active)_68%,transparent)] px-1.5 py-0.5 font-mono text-[11px] leading-4 text-[color:var(--nimi-text-muted)]">{domain}</code>
                      </div>
                      <p className="mt-1 text-sm leading-6 text-[color:var(--nimi-text-secondary)]">
                        {copyKey ? t(`Apps.accessDomain.${copyKey}.description`) : t('Apps.accessDomain.unknown.description')}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DetailSection>

      <DetailSection title={t('Apps.detail.runRequirementsTitle')}>
        <ul className="mt-4 divide-y divide-[color:var(--nimi-border-subtle)] rounded-[var(--nimi-radius-md)] border border-[color:var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)]">
          <li className="flex items-start gap-3 px-5 py-4">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--nimi-surface-active)_64%,transparent)] text-[color:var(--nimi-text-muted)]">
              <Activity className="h-4 w-4" aria-hidden="true" />
            </span>
            <p className="min-w-0 self-center text-sm leading-6 text-[color:var(--nimi-text-secondary)]">
              {runRequirementsDescription}
            </p>
          </li>
          {aiModelsAvailable ? (
            <li className="flex items-start gap-3 px-5 py-4">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--nimi-surface-active)_64%,transparent)] text-[color:var(--nimi-text-muted)]">
                <Bot className="h-4 w-4" aria-hidden="true" />
              </span>
              <p className="min-w-0 self-center text-sm leading-6 text-[color:var(--nimi-text-secondary)]">
                {t('Apps.detail.runRequirementsAiNote')}
              </p>
            </li>
          ) : null}
        </ul>
      </DetailSection>
    </>
  );
}

function DetailSection({ title, description, children }: {
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <section>
      <h2 className="desktop-module-section-title">{title}</h2>
      {description ? <p className="mt-1 text-sm leading-6 text-[color:var(--nimi-text-secondary)]">{description}</p> : null}
      {children}
    </section>
  );
}

type AppsCatalogTargetFacts = NonNullable<DesktopAppsEntry['catalogTarget']>;

function catalogNativePosture(catalog: AppsCatalogTargetFacts, t: TFunction): string {
  if (
    catalog.os === 'any'
    && catalog.arch === 'any'
    && catalog.targetId === 'desktop-universal'
    && catalog.executionProfileRef === 'nimi-managed-web-v1'
  ) {
    return t('Apps.catalog.managedWebPosture');
  }
  if (catalog.os === 'macos') {
    const subject = catalog.observedSigningSubject || t('Apps.catalog.macosUnsigned');
    const notarization = t(catalog.macosNotarization === 'notarized'
      ? 'Apps.catalog.macosNotarized'
      : catalog.macosNotarization === 'absent'
        ? 'Apps.catalog.macosNotarizationAbsent'
        : 'Apps.catalog.macosNotarizationUnknown');
    return `${subject} · ${notarization}`;
  }
  return catalog.observedSigningSubject
    ? `${catalog.windowsCodeSigning} · ${catalog.observedSigningSubject}`
    : catalog.windowsCodeSigning;
}

/** Publishing and provenance facts of one Registry target, shown as the 线上版本 section of the properties dialog for installed and not-yet-installed Registry Apps alike. */
function catalogRegistryFactRows(catalog: AppsCatalogTargetFacts, t: TFunction): AppsPropertiesRow[] {
  return [
    { label: t('Apps.detail.catalogVersion'), value: catalog.version, mono: true },
    { label: t('Apps.catalog.publisher'), value: `@${catalog.publisherGithubNamespace}`, mono: true },
    { label: t('Apps.catalog.sourceRepository'), value: catalog.sourceRepository, mono: true },
    { label: t('Apps.catalog.license'), value: catalog.sourceLicenseSpdxExpression, mono: true },
    { label: t('Apps.catalog.nativePosture'), value: catalogNativePosture(catalog, t), mono: true },
    { label: t('Apps.catalog.target'), value: `${catalog.targetId} · ${catalog.os}/${catalog.arch}`, mono: true },
    { label: t('Apps.catalog.asset'), value: `${catalog.assetName} · ${catalog.assetSize} bytes`, mono: true },
    { label: t('Apps.catalog.executionProfile'), value: catalog.executionProfileRef, mono: true },
    // Policy revision is a technical fact; the reason stays in the primary message.
    ...(catalog.policyBlocked ? [{ label: t('Apps.catalog.policyRevision'), value: String(catalog.policyRevision), mono: true }] : []),
  ];
}

function formatStorageDisclosures(disclosures: readonly { pathPattern: string; purpose: string; expectedSizeBand: string }[], t: TFunction): string {
  return disclosures.map((disclosure) => (
    `${disclosure.pathPattern}: ${disclosure.purpose}; ${t('Apps.detail.expectedStorageSize')}: ${disclosure.expectedSizeBand}`
  )).join(' · ');
}

function formatTimestamp(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

function formatDate(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
  }).format(new Date(timestamp));
}

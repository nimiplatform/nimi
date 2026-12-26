import {
  MultiModalStarterSection,
  canBuildRecommendedPortableProfile,
  RuntimeProfileQuickStart,
  type RuntimeOverviewCapability,
} from './runtime-profile-quick-start.js';
// @nimi-authority: rule.nimi.desktop.ai-consumption.r023

import { capabilityIcon, ActionMenu, Button, ConfirmDialog, IconButton, InlineAlert, LoadingSkeleton, Popover, PopoverContent, PopoverTrigger, ScrollShell, SelectField, Tooltip, type NimiMenuItem } from '@nimiplatform/kit/ui';
import { deriveNimiAIProfileLocalConfigurationPreview, deriveNimiAIProfileSelectionMismatchPreview } from '@nimiplatform/sdk/ai';
import type {
  NimiDesktopPortableAIProfileCatalogRecord,
  NimiLoadoutRecipe,
  NimiMachineLoadouts,
  NimiRuntimeLocalVerifiedAssetDescriptor,
  NimiRuntimeModelAssetRecord,
} from '@nimiplatform/sdk/runtime';
import { ArrowLeft, ArrowRight, Bot, CircleAlert, CircleCheck, CircleHelp, Compass, FileSliders, FileUp, MoreHorizontal, Plus, Share2, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useHomeDestination, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { homeRuntimeDestination } from '../../app-shell/providers/home-navigation.js';
import { getProfileViewState, trackProfileViewRequest, type RuntimeProfileViewDraft, type RuntimeProfileViewMode } from './runtime-profile-view-state.js';
import { useTranslation } from 'react-i18next';
import { skipToken, useQuery } from '@tanstack/react-query';
import { desktopNimiAppAIConfigQueryKey } from '../chat/chat-nimi-app-ai-config.js';
import { appsAIConfigCapabilityContracts, orderedAIConfigSlotRecords } from '../apps/apps-ai-config-section.js';
import { DEFAULT_AI_CONFIG_SLOT_ID } from './runtime-setup-task-store.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { useAppsOverview } from '../apps/use-apps-overview.js';
import { AppArtworkIcon } from '../apps/apps-card-visuals.js';
import { groupAppsEntries } from '../apps/apps-entry-groups.js';
import { prepareRuntimeConfigAIProfilePreview } from './runtime-config-ai-profile-preview.js';
import type { RuntimeConfigAIProfileTransferPlan } from './runtime-config-ai-profile-transfer.js';
import { displayRuntimeConfigCapabilityLabel } from './runtime-config-capability-labels.js';
import {
  cleanAssetDisplayName,
  resolvePrimaryRecipeSlot,
  resolveUnambiguousCatalogDescriptor,
} from './runtime-config-loadout-model-display.js';
import { useRuntimeConfigLocalEnvironmentClient } from './runtime-config-local-environment-sdk-service.js';
import { AIProfileAuthoringPage } from './runtime-config-page-profile-authoring.js';
import { projectRuntimeConfigAIProfileAuthoringMachine } from './runtime-config-profile-authoring-state.js';
import type {
  RuntimeConfigLoadoutNavigationContext,
  RuntimeConfigProfileUseOwner,
} from './runtime-config-panel-types.js';
import { ProfileExportPanel } from './runtime-config-profile-export-panel.js';
import { ProfileImportWizard } from './runtime-config-profile-import-wizard.js';
import { downloadRuntimeConfigProfileArtifact } from './runtime-config-profile-presentation.js';
import { ProfileRecommendationsPage } from './runtime-config-profile-recommendations.js';
import {
  planRuntimeSetupProfileUse,
} from './runtime-config-profile-use.js';
import { resolveRuntimeSetupReturnTarget } from './runtime-setup-task-open.js';
import { runtimeSetupFailureText } from './runtime-setup-failure-message.js';
import {
  currentDesktopAccountIdForSetup,
} from './runtime-setup-task-ports.js';
import {
  createRuntimeSetupCandidate,
  type RuntimeSetupRunnerPorts,
} from './runtime-setup-task-runner.js';
import type {
  RuntimeSetupTaskSource,
  RuntimeSetupTaskStore,
} from './runtime-setup-task-store.js';

function ProfileOwnerIdentity({ owner, prominent = false }: {
  readonly owner: RuntimeConfigProfileUseOwner;
  readonly prominent?: boolean;
}) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const apps = useAppsOverview({ enabled: owner.kind === 'app' });
  const app = useMemo(() => owner.kind === 'app' && apps.data?.status === 'loaded'
    ? groupAppsEntries(apps.data.entries).find((entry) => entry.appId === owner.ownerAppId)
    : undefined, [apps.data, owner]);
  const name = owner.kind === 'app'
    ? app?.displayName || (owner.ownerAppId === sdk.appId() ? 'Nimi Home' : owner.ownerAppId)
    : t('runtimeConfig.setupTask.sourceLocalAgent');

  return (
    <div className="flex min-w-0 flex-1 items-center gap-4" data-testid="runtime-profile-owner-identity">
      {owner.kind === 'app' ? (
        <AppArtworkIcon appId={owner.ownerAppId} displayName={name} iconUrl={app?.iconUrl} size={prominent ? 'detail' : 'md'} />
      ) : (
        <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-[var(--nimi-surface-panel)] text-[var(--nimi-action-primary-bg)]"><Bot size={26} aria-hidden="true" /></span>
      )}
      <div className="min-w-0 space-y-1">
        <p className={prominent ? 'break-words text-lg font-semibold text-[var(--nimi-text-primary)]' : 'break-words text-sm font-semibold text-[var(--nimi-text-primary)]'}>
          {prominent ? t('runtimeConfig.aiSettings.profileOwnerTitle', { owner: name, defaultValue: 'Configure AI for {{owner}}' }) : name}
        </p>
        {owner.kind === 'app' && owner.configRef ? (
          <p className="break-all text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.aiSettings.profileTargetSlot', { slot: owner.configRef })}</p>
        ) : null}
        {prominent ? <p className="text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.aiSettings.profileOwnerContext')}</p> : null}
        {owner.kind === 'app' && name !== owner.ownerAppId ? <p className="break-all text-xs text-[var(--nimi-text-muted)]">{owner.ownerAppId}</p> : null}
      </div>
    </div>
  );
}

/**
 * The AI settings 配置库 (profile library) section: recommendations, use,
 * create, and export share one in-page home, and import opens as a dialog
 * over the list it adds to. Using a profile never
 * stores it again, and storing/importing never applies it — the two are
 * separate journeys. With an owner context (entered from an app), the use
 * journey retains that owner when entering the shared preparation tasks.
 */
export function RuntimeConfigAiSettingsProfilesSection(props: {
  /** Home heading; hidden while an export, create or use journey owns the page. */
  readonly title: string;
  readonly overviewPending: boolean;
  readonly overviewUnavailable?: boolean;
  readonly capabilities: readonly RuntimeOverviewCapability[];
  readonly recipes: readonly NimiLoadoutRecipe[];
  readonly catalog: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
  readonly libraryLoading?: boolean;
  readonly libraryError?: boolean;
  readonly onRetryOverview: () => void;
  readonly onOpenCapability: (capability: string) => void;
  readonly store: RuntimeSetupTaskStore;
  readonly ports: RuntimeSetupRunnerPorts;
  readonly runtimeWritesDisabled: boolean;
  readonly owner: RuntimeConfigProfileUseOwner | null;
  readonly onCloseOwner: () => void;
  readonly onOpenSetupTask: (taskId: string) => void;
  readonly onOpenSavedConfigs: (context?: RuntimeConfigLoadoutNavigationContext) => void;
  readonly onOpenCloudServices: () => void;
  /** On-device model inventory rendered between the capabilities overview and the portable profile library. */
  readonly localModelsSection?: ReactNode;
}) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const profileCatalog = useMemo(() => sdk.accountProduct().profiles, [sdk]);
  const navigation = useHomeNavigation();
  const position = useHomeDestination().runtime;
  const views = getProfileViewState(navigation);
  const viewId = position?.profileViewId;
  const view = useSyncExternalStore(views.subscribe, () => views.get(viewId), () => views.get(viewId));
  const mode = view?.mode ?? { kind: 'list' as const };
  const setMode = (next: RuntimeProfileViewMode | { kind: 'list' }) => {
    void navigation.push(homeRuntimeDestination('aiSettings', {
      ...(position?.profileOwner ? { profileOwner: position.profileOwner } : {}),
      ...(next.kind !== 'list' ? { profileViewId: views.create(next) } : {}),
    }));
  };
  const [importing, setImporting] = useState(false);
  const [records, setRecords] = useState<readonly NimiDesktopPortableAIProfileCatalogRecord[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const sectionRef = useRef<HTMLDivElement>(null);

  const handleDeleteProfile = useCallback(async (record: NimiDesktopPortableAIProfileCatalogRecord) => {
    try {
      await profileCatalog.delete(record.source.profileId);
      setDeleteError('');
      setRefreshNonce((value) => value + 1);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error || ''));
    }
  }, [profileCatalog]);

  useEffect(() => {
    if (!props.owner) return;
    sectionRef.current?.scrollIntoView({ block: 'start' });
    sectionRef.current?.focus({ preventScroll: true });
  }, [props.owner]);

  useEffect(() => {
    let active = true;
    setLoadError('');
    void profileCatalog.list()
      .then((profiles) => {
        if (active) setRecords(profiles);
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : String(error || ''));
      });
    return () => {
      active = false;
    };
  }, [profileCatalog, refreshNonce]);

  const sortedRecords = useMemo(
    () => [...(records ?? [])].sort((left, right) => Number(right.record.updatedAt?.seconds ?? 0) - Number(left.record.updatedAt?.seconds ?? 0) || left.source.title.localeCompare(right.source.title)),
    [records],
  );

  useEffect(() => {
    if (mode.kind !== 'use') return;
    sectionRef.current?.scrollIntoView({ block: 'start' });
    sectionRef.current?.focus({ preventScroll: true });
  }, [mode.kind]);

  const readyCount = useMemo(
    () => props.capabilities.filter((entry) => entry.state.state === 'ready').length,
    [props.capabilities],
  );
  const profilesEmpty = records !== null && !loadError && sortedRecords.length === 0;
  const appOwner = mode.kind === 'list' && props.owner?.kind === 'app' ? props.owner : null;
  const apps = useAppsOverview({ enabled: !!appOwner });
  const declarations = useMemo(() => {
    if (!appOwner || apps.data?.status !== 'loaded') return [];
    const target = resolveRuntimeSetupReturnTarget(appOwner.returnFocus);
    const key = target?.kind === 'destination' ? target.destination.appEntryKey : undefined;
    const matches = apps.data.entries.filter(entry => entry.identity.appId === appOwner.ownerAppId
      && (!key || entry.identity.entryKey === key));
    if (matches.length !== 1) return [];
    const entry = matches[0]!;
    if (entry.localDevelopment) {
      return entry.localDevelopment.capabilityContractRefs;
    }
    return entry.appInfo?.capabilityContractRefs ?? [];
  }, [appOwner, apps.data]);
  const appCapabilities = props.capabilities.filter(entry => declarations.includes(entry.id));
  const appRecipes = props.recipes.filter(recipe => declarations.includes(recipe.capabilityContract)
    && recipe.applicability === 'supported' && canBuildRecommendedPortableProfile(recipe, props.catalog));

  if (viewId && !view) return (
    <InlineAlert tone="warning">
      <p>{t('runtimeConfig.positionUnavailable')}</p>
      <Button onClick={() => setMode({ kind: 'list' })}>{t('runtimeConfig.aiSettings.profileBack')}</Button>
    </InlineAlert>
  );
  return (
    <div ref={sectionRef} tabIndex={-1} className="min-w-0" data-testid="runtime-ai-settings-profiles">
      <div className="desktop-module-stack">
        {mode.kind === 'list' ? (
          <header className="desktop-module-header">
            <div className="min-w-0 space-y-1">
              <h1 className="desktop-module-title">{props.owner ? t('runtimeConfig.aiSettings.profileSelectionTitle') : props.title}</h1>
              {!props.owner && !props.overviewPending && !props.overviewUnavailable ? (
                <p className="text-sm text-[var(--nimi-text-secondary)]">
                  {readyCount > 0
                    ? t('runtimeConfig.quickStart.overviewSummaryReady', { count: readyCount })
                    : t('runtimeConfig.quickStart.overviewSummaryEmpty')}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2" data-testid="runtime-ai-settings-profile-transfer">
            <Button tone="secondary" size="sm" disabled={props.runtimeWritesDisabled} onClick={() => setImporting(true)} data-testid="runtime-ai-settings-profile-import">
                <FileUp size={14} strokeWidth={1.8} aria-hidden="true" />
                {t('runtimeConfig.aiSettings.profileLibraryImport')}
              </Button>
              <Button tone="ghost" size="sm" onClick={() => setMode({ kind: 'recommended' })} data-testid="runtime-ai-settings-profile-recommended">
                <Compass size={14} strokeWidth={1.8} aria-hidden="true" />
                {t('runtimeConfig.quickStart.compatibility')}
              </Button>
            </div>
          </header>
        ) : null}

        {props.owner ? (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] p-4" data-testid="runtime-ai-settings-profile-owner-banner">
            <ProfileOwnerIdentity owner={props.owner} prominent />
            <Button tone="ghost" size="sm" className="shrink-0" onClick={props.onCloseOwner} data-testid="runtime-ai-settings-profile-owner-close">
              {t('runtimeConfig.aiSettings.profileOwnerClose', { defaultValue: 'Exit app context' })}
            </Button>
          </div>
        ) : null}

        {appOwner && appCapabilities.length > 0 && !props.libraryLoading && !props.overviewPending ? (
          appRecipes.length ? (
            <MultiModalStarterSection
              forApp
              capabilities={appCapabilities.filter(entry => appRecipes.some(recipe => recipe.capabilityContract === entry.id))}
              recipes={appRecipes}
              catalog={props.catalog}
              assets={props.assets}
              disabled={props.runtimeWritesDisabled}
              libraryLoading={false}
              libraryError={Boolean(props.libraryError)}
              onOpenCapability={props.onOpenCapability}
              onRetry={props.onRetryOverview}
              onUse={source => setMode({
                kind: 'use', profile: { source, artifactJson: JSON.stringify(source) }, owner: appOwner,
              })}
            />
          ) : <p className="text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.quickStart.appRecommendationUnavailable')}</p>
        ) : null}

        {!props.owner && mode.kind === 'list' ? (
          <RuntimeProfileQuickStart
            disabled={props.runtimeWritesDisabled}
            pending={props.overviewPending}
            unavailable={props.overviewUnavailable}
            capabilities={props.capabilities}
            recipes={props.recipes}
            catalog={props.catalog}
            assets={props.assets}
            libraryLoading={props.libraryLoading}
            libraryError={props.libraryError}
            onRetry={props.onRetryOverview}
            onOpenCapability={props.onOpenCapability}
            onOpenTask={props.onOpenSetupTask}
            onOpenSavedConfigs={props.onOpenSavedConfigs}
            onOpenCloudServices={props.onOpenCloudServices}
            readyAction={
              <Button
                tone="ghost"
                size="sm"
                className="ml-auto shrink-0"
                onClick={() => setMode({ kind: 'export' })}
                data-testid="runtime-ai-settings-profile-export"
              >
                <Share2 size={14} strokeWidth={1.8} aria-hidden="true" />
                {t('runtimeConfig.quickStart.shareSetup')}
              </Button>
            }
            onUse={(source) =>
              setMode({
                kind: 'use',
                autoReview: true,
                profile: { source, artifactJson: JSON.stringify(source) },
                owner: props.owner ?? undefined,
              })
            }
          />
        ) : null}
        {mode.kind !== 'list' && mode.kind !== 'use' ? (
          <Button tone="ghost" size="sm" className="-ml-3 self-start" onClick={() => setMode({ kind: 'list' })}>
            <ArrowLeft size={15} />
            {t('runtimeConfig.capabilities.backHome')}
          </Button>
        ) : null}

        {mode.kind === 'recommended' ? (
          <div data-testid="runtime-ai-settings-profile-recommendations">
            <ProfileRecommendationsPage
              onOpenLoadouts={(capabilityContract) => props.onOpenSavedConfigs({ capabilityContract })}
              onOpenCloudConnectors={props.onOpenCloudServices}
            />
          </div>
        ) : null}
        {importing ? (
          <ProfileImportWizard
            disabled={props.runtimeWritesDisabled}
            initialSourceText={null}
            onClose={() => setImporting(false)}
            onCatalogChanged={() => setRefreshNonce((value) => value + 1)}
            onUseImported={(profile) => {
              setImporting(false);
              setMode({ kind: 'use', profile, saved: true });
            }}
          />
        ) : null}
        {mode.kind === 'create' ? (
          <div data-testid="runtime-ai-settings-profile-authoring">
            <AIProfileAuthoringPage />
          </div>
        ) : null}
        {mode.kind === 'export' ? (
          <div data-testid="runtime-ai-settings-profile-export-panel">
            <ProfileExportPanel onOpenSavedConfigs={props.onOpenSavedConfigs} />
          </div>
        ) : null}
        {mode.kind === 'use' ? (
          <div>
            <ProfileUsePanel
              key={viewId}
              viewId={viewId!}
              draft={view!}
              profile={mode.profile}
              catalog={props.catalog}
              assets={props.assets}
              store={props.store}
              ports={props.ports}
              runtimeWritesDisabled={props.runtimeWritesDisabled}
              owner={mode.owner ?? props.owner}
              autoReview={mode.autoReview}
              saved={mode.saved}
              onBack={() => setMode({ kind: 'list' })}
              onOpenSetupTask={props.onOpenSetupTask}
            />
          </div>
        ) : null}

        {!props.owner && mode.kind === 'list' && props.localModelsSection ? (
          <div className="border-t border-[var(--nimi-border-subtle)] pt-5">{props.localModelsSection}</div>
        ) : null}

        {mode.kind === 'list' ? (
          <div className={props.owner ? 'space-y-3' : 'space-y-3 border-t border-[var(--nimi-border-subtle)] pt-5'}>
            <header className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="desktop-module-section-title flex items-center gap-2">
                <span>{t('runtimeConfig.aiSettings.profileLibraryTitle')}</span>
                {records !== null && !loadError && sortedRecords.length > 0 ? (
                  <span className="rounded-full bg-[var(--nimi-status-neutral-soft-bg)] px-2 py-0.5 text-xs font-medium text-[var(--nimi-status-neutral-soft-text)]">
                    {sortedRecords.length}
                  </span>
                ) : null}
              </h2>
              <Button tone="ghost" size="sm" onClick={() => setMode({ kind: 'create' })} data-testid="runtime-ai-settings-profile-create">
                <Plus size={14} strokeWidth={1.8} aria-hidden="true" />
                {t('runtimeConfig.aiSettings.profileCreate')}
              </Button>
            </header>

            <section className="space-y-3" aria-label={t('runtimeConfig.aiSettings.profileLibraryTitle')} data-testid={props.owner ? 'runtime-ai-settings-profile-selection' : 'runtime-ai-settings-profile-library'}>
              {loadError ? (
                <InlineAlert tone="danger">
                  <div>{t('runtimeConfig.profiles.libraryLoadFailed', {
                    defaultValue: 'Saved setup files could not be loaded.',
                  })}</div>
                  <Button size="sm" tone="secondary" className="mt-2" onClick={() => setRefreshNonce((value) => value + 1)}>
                    {t('Common.retry', { defaultValue: 'Retry' })}
                  </Button>
                </InlineAlert>
              ) : null}
              {deleteError ? (
                <InlineAlert tone="danger">
                  <div>{t('runtimeConfig.aiSettings.profileDeleteFailed')}</div>
                </InlineAlert>
              ) : null}
              {records === null && !loadError ? <LoadingSkeleton className="h-16 w-full" /> : null}
              {profilesEmpty ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-4 py-3.5">
                  <p className="min-w-0 flex-1 basis-60 text-sm text-[var(--nimi-text-secondary)]" data-testid="runtime-ai-settings-profile-selection-empty">
                    {t(props.owner ? 'runtimeConfig.aiSettings.profileSelectionEmptyOwner' : 'runtimeConfig.aiSettings.profileSelectionEmpty')}
                  </p>
                </div>
              ) : null}
              {sortedRecords.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {(showAll || props.owner ? sortedRecords : sortedRecords.slice(0, 4)).map((record) => (
                    <ProfileLibraryCard
                      key={record.source.profileId}
                      record={record}
                      runtimeWritesDisabled={props.runtimeWritesDisabled}
                      onUse={() => setMode({ kind: 'use', profile: record, saved: true })}
                      onDelete={() => handleDeleteProfile(record)}
                    />
                  ))}
                </div>
              ) : null}
              {sortedRecords.length > 4 && !props.owner ? <Button tone="ghost" size="sm" onClick={() => setShowAll(value => !value)}>{t(showAll ? 'runtimeConfig.product.showLess' : 'runtimeConfig.product.allSaved', { count: sortedRecords.length })}</Button> : null}
            </section>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ProfileLibraryCard(props: {
  readonly record: NimiDesktopPortableAIProfileCatalogRecord;
  readonly runtimeWritesDisabled: boolean;
  readonly onUse: () => void;
  readonly onDelete: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { record } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const menuItems: NimiMenuItem[] = [
    {
      id: 'export',
      label: t('runtimeConfig.aiSettings.profileExportFile'),
      icon: <Share2 className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => {
        setMenuOpen(false);
        downloadRuntimeConfigProfileArtifact(
          record.artifactJson,
          `${record.source.profileId}.ai-profile.json`,
        );
      },
    },
    {
      id: 'delete',
      label: t('runtimeConfig.aiSettings.profileDelete'),
      icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
      tone: 'danger',
      disabled: props.runtimeWritesDisabled || deleting,
      onSelect: () => {
        setMenuOpen(false);
        setConfirmingDelete(true);
      },
    },
  ];
  return (
    <div
      className="flex flex-wrap items-center gap-4 rounded-[var(--nimi-radius-md)] border border-[color-mix(in_srgb,var(--nimi-action-primary-bg)_18%,var(--nimi-border-subtle))] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_4%,var(--nimi-surface-card))] p-4"
      data-testid={`runtime-ai-settings-profile:${record.source.profileId}`}
    >
      <span className="desktop-module-header-icon flex items-center justify-center border border-[var(--nimi-border-subtle)] text-[var(--nimi-action-primary-bg)]">
        <FileSliders size={25} strokeWidth={1.6} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <h3 className="break-words text-sm font-semibold text-[var(--nimi-text-primary)]">{record.source.title}</h3>
        <div className="mt-1 text-xs text-[var(--nimi-text-secondary)]">
          {Object.keys(record.source.capabilities)
            .sort()
            .slice(0, 3)
            .map((contract) => displayRuntimeConfigCapabilityLabel(contract, t))
            .join(' · ')}
          {Object.keys(record.source.capabilities).length > 3
            ? ` · ${t('runtimeConfig.product.moreCapabilities', { count: Object.keys(record.source.capabilities).length - 3 })}`
            : ''}
        </div>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button
          tone="primary"
          className="min-w-28 border-transparent bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_12%,transparent)] text-[var(--nimi-action-primary-bg)] hover:bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_18%,transparent)]"
          disabled={props.runtimeWritesDisabled}
          onClick={props.onUse}
          data-testid={`runtime-ai-settings-profile-use:${record.source.profileId}`}
        >
          {t('runtimeConfig.aiSettings.profileView')}
        </Button>
        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <Tooltip content={t('runtimeConfig.aiSettings.profileMenu')} placement="top">
            <PopoverTrigger asChild>
              <IconButton
                icon={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
                tone="ghost"
                size="sm"
                aria-label={t('runtimeConfig.aiSettings.profileMenu')}
                data-testid={`runtime-ai-settings-profile-menu:${record.source.profileId}`}
              />
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent align="end" sideOffset={6} className="w-44 p-1">
            <ActionMenu items={menuItems} ariaLabel={t('runtimeConfig.aiSettings.profileMenu')} />
          </PopoverContent>
        </Popover>
      </div>
      <ConfirmDialog
        open={confirmingDelete && !props.runtimeWritesDisabled}
        title={t('runtimeConfig.aiSettings.profileDeleteConfirmTitle')}
        message={t('runtimeConfig.aiSettings.profileDeleteConfirmMessage', { name: record.source.title })}
        confirmLabel={t('runtimeConfig.aiSettings.profileDelete')}
        cancelLabel={t('Common.cancel')}
        confirmTone="danger"
        loading={deleting}
        onConfirm={() => {
          setDeleting(true);
          void props.onDelete().finally(() => {
            setDeleting(false);
            setConfirmingDelete(false);
          });
        }}
        onClose={() => { if (!deleting) setConfirmingDelete(false); }}
      />
    </div>
  );
}

function ProfileUsePanel(props: {
  readonly viewId: string;
  readonly draft: RuntimeProfileViewDraft;
  readonly autoReview?: boolean;
  readonly saved?: boolean;
  readonly profile: Pick<NimiDesktopPortableAIProfileCatalogRecord, 'source' | 'artifactJson'>;
  readonly catalog: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
  readonly store: RuntimeSetupTaskStore;
  readonly ports: RuntimeSetupRunnerPorts;
  readonly runtimeWritesDisabled: boolean;
  readonly owner: RuntimeConfigProfileUseOwner | null;
  readonly onBack: () => void;
  readonly onOpenSetupTask: (taskId: string) => void;
}) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const apps = useAppsOverview();
  const navigation = useHomeNavigation();
  const views = getProfileViewState(navigation);
  const { destination, appSlotId, busy, outcomes } = props.draft;
  const failedOutcomes = outcomes.filter((outcome) => outcome.error);
  const subset = props.draft.subset ?? [];
  const setDestination = (value: string) => views.update(props.viewId, () => ({ destination: value, appSlotId: undefined }));
  const { profile } = props;
  const localEnvironment = useRuntimeConfigLocalEnvironmentClient();
  const [transferPlan, setTransferPlan] = useState<RuntimeConfigAIProfileTransferPlan | null>(null);
  const [previewError, setPreviewError] = useState('');

  useEffect(() => {
    let active = true;
    void prepareRuntimeConfigAIProfilePreview({
      profile: profile.artifactJson,
      modelAssets: localEnvironment,
      loadouts: props.ports.loadouts,
    })
      .then(({ plan }) => {
        if (!active) return;
        setTransferPlan(plan);
        // Every declared capability is listed, including cloud intents the
        // local transfer plan skips; only locally preparable ones preselect.
        views.update(props.viewId, (current) => ({ subset: current.subset ?? Object.keys(plan.profile.capabilities) }));
      })
      .catch((error: unknown) => {
        if (!active) return;
        setPreviewError(error instanceof Error ? error.message : String(error || ''));
      });
    return () => {
      active = false;
    };
  }, [localEnvironment, profile.artifactJson, props.ports.loadouts, props.viewId, views]);

  const capabilityPlans = useMemo(() => {
    if (!transferPlan) return [];
    return planRuntimeSetupProfileUse({
      profile: transferPlan.profile,
      subset: Object.keys(transferPlan.profile.capabilities),
      transferPlan,
    });
  }, [transferPlan]);

  const selectedApp = !props.owner && destination.startsWith('app:') ? destination.slice(4) : undefined;
  const targetApp = props.owner?.kind === 'app' ? props.owner.ownerAppId : selectedApp;
  const targetSlot = props.owner?.kind === 'app' ? props.owner.configRef : appSlotId;
  const slotQuery = { includeRecords: true, ...(targetSlot ? { slotId: targetSlot } : {}) };
  const appConfig = useQuery({
    queryKey: targetApp ? desktopNimiAppAIConfigQueryKey(targetApp, slotQuery) : ['profile-slot-picker'],
    queryFn: targetApp ? () => (
      targetApp === sdk.appId() ? sdk.appProduct().aiConfig : sdk.accountProduct().appAIConfig(targetApp)
    ).get(slotQuery) : skipToken,
    retry: false,
  });
  const slots = appConfig.isSuccess ? orderedAIConfigSlotRecords(appConfig.data.records, DEFAULT_AI_CONFIG_SLOT_ID) : [];
  const owner: RuntimeConfigProfileUseOwner | null =
    props.owner ??
    (destination === 'local-agent'
      ? { kind: 'local-agent', returnFocus: 'home:' + encodeURIComponent(JSON.stringify({ id: 'contacts', contactView: 'partners' })) }
      : selectedApp
        ? {
          kind: 'app',
          ownerAppId: selectedApp,
          configRef: appSlotId,
          returnFocus: selectedApp === sdk.appId() ? 'contacts' : 'home:' + encodeURIComponent(JSON.stringify({
            id: 'apps', appId: selectedApp, appSection: 'ai-models', appConfigRef: appSlotId,
          })),
        }
        : null);
  const appEntries = apps.data?.status === 'loaded' ? apps.data.entries : [];
  const destinations = [
    ...new Map(appEntries.map((entry) => [entry.identity.appId, entry.identity.displayName])).entries(),
  ].filter(([id]) => id !== sdk.appId());
  const canCreateSlot = appConfig.isSuccess && appConfig.data.records && appEntries.some(entry =>
    entry.identity.appId === selectedApp && !entry.localDevelopment?.sourceUnavailable
    && appsAIConfigCapabilityContracts(entry.localDevelopment?.appAccess ?? entry.committedRelease?.appAccess ?? []).length > 0);
  const routes = targetApp ? appConfig.data?.allowedRoutes : undefined;
  const needsSlot = Boolean((targetApp && (appConfig.isFetching || appConfig.isError || !routes?.length))
    || (selectedApp && (!appSlotId || !slots.includes(appSlotId)
      || (selectedApp !== sdk.appId() && !destinations.some(([id]) => id === selectedApp)))));
  const selectedPlans = useMemo(
    () => capabilityPlans.filter((plan) => subset.includes(plan.capabilityContract)),
    [capabilityPlans, subset],
  );
  const isStartable = (plan: (typeof capabilityPlans)[number]) => (
    (!targetApp || routes?.includes(plan.route))
    && (plan.state === 'ready' || plan.state === 'needs-acquisition'
      || (owner !== null && plan.state === 'cloud-requires-owner'))
  );
  const startablePlans = selectedPlans.filter(isStartable);
  const canStart = !props.runtimeWritesDisabled && !needsSlot && startablePlans.length > 0;

  const onToggle = useCallback((capabilityContract: string, checked: boolean) => {
    views.update(props.viewId, (current) => ({ subset: checked
      ? [...new Set([...(current.subset ?? []), capabilityContract])]
      : (current.subset ?? []).filter((entry) => entry !== capabilityContract) }));
  }, [props.viewId, views]);

  const onStart = useCallback(() => {
    if (!canStart || views.get(props.viewId)?.busy) return;
    views.update(props.viewId, () => ({ busy: true, error: '' }));
    const request = trackProfileViewRequest(navigation);
    void (async () => {
      const accountId = await currentDesktopAccountIdForSetup(props.store);
      const source: RuntimeSetupTaskSource = owner
        ? {
          kind: owner.kind,
          ...(owner.kind === 'app' ? { ownerAppId: owner.ownerAppId } : {}),
          ...(owner.kind === 'app' && owner.configRef ? { configRef: owner.configRef } : {}),
          accountId,
          ...(owner.returnFocus ? { returnFocus: owner.returnFocus } : {}),
        }
        : { kind: 'runtime', accountId, returnFocus: 'runtime.aiSettings' };
      const profileUseId = `profile-use-${crypto.randomUUID()}`;
      const needsLocalAggregate = startablePlans.some((plan) => plan.state === 'ready' && plan.candidate);
      const [machineAggregate, inventory] = needsLocalAggregate
        ? await Promise.all([props.ports.loadouts.get(), localEnvironment.listModelAssets()])
        : [null, []] as const;
      const machineProjection = machineAggregate ? projectRuntimeConfigAIProfileAuthoringMachine(machineAggregate, inventory) : null;
      const existingByContract = new Map<string, NimiMachineLoadouts['loadouts'][number]>();
      if (machineAggregate && machineProjection && transferPlan) {
        for (const plan of startablePlans) {
          if (plan.state !== 'ready') continue;
          const recipe = transferPlan.capabilities.find(entry => entry.capabilityContract === plan.capabilityContract)?.recipe;
          const capability = transferPlan.profile.capabilities[plan.capabilityContract];
          if (!recipe || capability?.route !== 'local' || !capability.implementation) continue;
          const { decision } = deriveNimiAIProfileLocalConfigurationPreview({
            profile: transferPlan.bindingProfile ?? transferPlan.profile,
            capabilityContract: plan.capabilityContract,
            recipe,
            machine: machineProjection,
            validation: { requireProvenance: false, requireLicense: false },
          });
          if (decision.kind !== 'reuse-equivalent') continue;
          const selectedId = machineAggregate.selections.find(entry => entry.capabilityContract === plan.capabilityContract)?.loadoutId;
          const choices = decision.matches.length === 1
            ? [decision.matches[0]!.loadoutId]
            : deriveNimiAIProfileSelectionMismatchPreview({
              profile: transferPlan.bindingProfile ?? transferPlan.profile,
              capabilityContract: plan.capabilityContract,
              machine: machineProjection,
              validation: { requireProvenance: false, requireLicense: false },
            }).branches[1].loadoutIds;
          const id = selectedId && choices.includes(selectedId) ? selectedId : choices[0];
          existingByContract.set(plan.capabilityContract, machineAggregate.loadouts.find(entry => entry.loadoutId === id)!);
        }
      }
      const nextOutcomes: { capabilityContract: string; taskId?: string; error?: string; }[] = [];
      for (const plan of startablePlans) {
        // One task per capability; each keeps the exact owner/account/configRef context
        // and carries profile requiredFeatures + defaults into the shared preparation flow.
        const task = props.store.createTask({
          capabilityContract: plan.capabilityContract,
          source,
        });
        if (plan.state === 'cloud-requires-owner') {
          // Cloud routes finish in the task view (connector + target choice).
          props.store.updateTask(task.taskId, () => ({
            draft: {
              route: 'cloud',
              profileId: profile.source.profileId,
              profileUseId,
              profileTitle: profile.source.title,
              requiredFeatures: plan.requiredFeatures,
              ...(plan.defaults !== undefined ? { defaults: plan.defaults } : {}),
              cloudRecommendation: plan.cloudRecommendation,
            },
          }));
          nextOutcomes.push({ capabilityContract: plan.capabilityContract, taskId: task.taskId });
          continue;
        }
        if (!plan.candidate) continue;
        props.store.updateTask(task.taskId, () => ({
          draft: {
            profileUseId,
            profileTitle: profile.source.title,
            recipeId: plan.candidate!.recipeId,
            route: 'local',
            requiredFeatures: plan.requiredFeatures,
            ...(plan.defaults !== undefined ? { defaults: plan.defaults } : {}),
            options: plan.candidate!.options,
            ...(plan.candidate!.axes.length > 0 ? { axes: plan.candidate!.axes } : {}),
            ...(plan.candidate!.pendingAxes.length > 0 ? { pendingAxes: plan.candidate!.pendingAxes } : {}),
            profileId: profile.source.profileId,
          },
        }));
        const existing = existingByContract.get(plan.capabilityContract);
        if (existing) {
          props.store.updateTask(task.taskId, () => ({
            candidateLoadoutId: existing.loadoutId,
            candidateRevisionBaseline: existing.revision,
            nextAction: 'review-preparation',
          }));
          nextOutcomes.push({ capabilityContract: plan.capabilityContract, taskId: task.taskId });
          continue;
        }
        const created = await createRuntimeSetupCandidate(props.store, task.taskId, props.ports, {
          recipeId: plan.candidate.recipeId,
          options: plan.candidate.options,
          axes: plan.candidate.axes,
          provenance: plan.candidate.provenance,
        });
        if (created.status === 'ok') {
          nextOutcomes.push({ capabilityContract: plan.capabilityContract, taskId: task.taskId });
        } else {
          nextOutcomes.push({ capabilityContract: plan.capabilityContract, error: runtimeSetupFailureText(created.failure, t) });
        }
      }
      // Owner routes are deliberately NOT saved here: each task saves its
      // owner's route when its own preparation is confirmed and used, chained
      // through the session save lane. Starting a preparation never rewrites
      // the owner's current routes.
      if (!props.store.isCurrent()) return;
      views.update(props.viewId, () => ({ outcomes: nextOutcomes }));
      const firstTaskId = nextOutcomes.find((outcome) => outcome.taskId)?.taskId;
      if (firstTaskId && request.canNavigate()) {
        props.onOpenSetupTask(firstTaskId);
      }
    })().catch((error: unknown) => views.update(props.viewId, () => ({ error: error instanceof Error ? error.message : String(error) }))).finally(() => {
      request.dispose();
      views.update(props.viewId, () => ({ busy: false }));
    });
  }, [localEnvironment, navigation, views, owner, canStart, profile.source.profileId, props, startablePlans, t, transferPlan]);

  useEffect(() => {
    if (!canStart || !props.autoReview || props.draft.autoReviewStarted || !transferPlan || busy || previewError || startablePlans.length !== selectedPlans.length) return;
    views.update(props.viewId, () => ({ autoReviewStarted: true }));
    onStart();
  }, [canStart, props.autoReview, props.draft.autoReviewStarted, props.viewId, views, transferPlan, busy, previewError, startablePlans.length, selectedPlans.length, onStart]);

  return (
    <div
      className="desktop-module-stack"
      data-testid="runtime-ai-settings-profile-use-panel"
    >
      <Button tone="ghost" size="sm" className="-ml-3 self-start" onClick={props.onBack}>
        <ArrowLeft size={16} aria-hidden="true" />
        {t('runtimeConfig.aiSettings.profileBack')}
      </Button>
      <header className="flex flex-wrap items-center gap-4 border-b border-[var(--nimi-border-subtle)] pb-4">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-xl border border-[var(--nimi-border-subtle)] bg-[color-mix(in_srgb,var(--nimi-action-primary-bg)_6%,var(--nimi-surface-card))] text-[var(--nimi-action-primary-bg)]">
          <FileSliders size={28} strokeWidth={1.6} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="desktop-module-title">{profile.source.title}</h1>
            <span className="rounded bg-[var(--nimi-surface-panel)] px-2 py-0.5 text-xs text-[var(--nimi-text-secondary)]">{t('runtimeConfig.aiSettings.profileKind')}</span>
          </div>
          {props.saved ? <p className="mt-1 text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.aiSettings.profileSaved')}</p> : null}
          {profile.source.description ? <p className="mt-1 text-sm text-[var(--nimi-text-secondary)]">{profile.source.description}</p> : null}
        </div>
        <Button tone="secondary" size="sm" onClick={() => downloadRuntimeConfigProfileArtifact(profile.artifactJson, `${profile.source.profileId}.ai-profile.json`)}>
          <Share2 size={15} aria-hidden="true" />
          {t('runtimeConfig.aiSettings.profileExportFile')}
        </Button>
      </header>
      {previewError || props.draft.error ? (
        <InlineAlert tone="danger">
          <div>
            {t('runtimeConfig.profiles.feedbackPreviewFailed', {
              defaultValue: 'This shared setup could not be previewed.',
            })}
          </div>
          <details className="mt-1 text-xs">
            <summary className="cursor-pointer">{t('runtimeConfig.profiles.technicalDetails', { defaultValue: 'Technical details' })}</summary>
            <div className="mt-1 break-all font-mono text-[11px]">{previewError || props.draft.error}</div>
          </details>
        </InlineAlert>
      ) : null}
      <section className="space-y-4" aria-label={t('runtimeConfig.aiSettings.profileContents')}>
        <h2 className="desktop-module-section-title">{t('runtimeConfig.aiSettings.profileContents')}</h2>
        {!transferPlan && !previewError ? <LoadingSkeleton className="h-28 w-full" /> : null}
        {capabilityPlans.length > 0 ? <div className="divide-y divide-[var(--nimi-border-subtle)] overflow-hidden rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)]">
          {capabilityPlans.map((plan) => {
            const selectable = isStartable(plan);
            const Icon = capabilityIcon(plan.capabilityContract);
            const capability = profile.source.capabilities[plan.capabilityContract];
            const transfer = transferPlan?.capabilities.find((entry) => entry.capabilityContract === plan.capabilityContract);
            const localModelTitle = (() => {
              if (capability?.route !== 'local') return '';
              const primarySlot = transfer?.recipe ? resolvePrimaryRecipeSlot(transfer.recipe) : { kind: 'none' as const };
              const targetAxis = primarySlot.kind === 'single'
                ? transfer?.axes.find((axis) => axis.slotId === primarySlot.slot.slotId)
                : transfer?.axes[0];
              if (targetAxis) {
                const installed = targetAxis.modelAssetId
                  ? props.assets.find((asset) => asset.modelAssetId === targetAxis.modelAssetId)
                  : undefined;
                if (installed) {
                  const descriptor = resolveUnambiguousCatalogDescriptor(installed.contentId, props.catalog);
                  if (descriptor?.title) return descriptor.title;
                  const cleaned = cleanAssetDisplayName(installed.displayName);
                  if (cleaned) return cleaned;
                }
                const byTemplate = targetAxis.templateId
                  ? props.catalog.find((item) => item.templateId === targetAxis.templateId)
                  : undefined;
                if (byTemplate?.title) return byTemplate.title;
                const byContent = props.catalog.filter((item) => item.contentId === targetAxis.contentId);
                if (byContent.length === 1 && byContent[0]!.title) return byContent[0]!.title;
                if (targetAxis.source?.file) return cleanAssetDisplayName(targetAxis.source.file);
              }
              return transfer?.recipe?.title || capability.loadout?.recipeId || '';
            })();
            const description = capability?.route === 'local'
              ? localModelTitle
              : capability?.target?.modelId || capability?.target?.provider;
            const cloudRestricted = plan.route === 'cloud' && routes?.length === 1 && !routes.includes('cloud');
            const needsAttention = plan.state !== 'ready' && !(selectable && plan.state === 'cloud-requires-owner');
            const StatusIcon = plan.state === 'ready' ? CircleCheck : needsAttention ? CircleAlert : CircleHelp;
            return (
              <div
                key={plan.capabilityContract}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-5"
                data-testid={`runtime-ai-settings-profile-capability:${plan.capabilityContract}`}
              >
                <label className="flex min-w-0 flex-1 basis-56 items-center gap-4 text-sm text-[var(--nimi-text-primary)]">
                  <input
                    type="checkbox"
                    checked={Boolean(selectable) && subset.includes(plan.capabilityContract)}
                    disabled={!selectable}
                    className="size-4 shrink-0 accent-[var(--nimi-action-primary-bg)]"
                    onChange={(event) => onToggle(plan.capabilityContract, event.currentTarget.checked)}
                  />
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-[var(--nimi-border-subtle)] text-[var(--nimi-action-primary-bg)]">
                    <Icon size={22} strokeWidth={1.6} aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block font-semibold">{displayRuntimeConfigCapabilityLabel(plan.capabilityContract, t)}</span>
                    {description ? <span className="mt-1 block break-words text-sm text-[var(--nimi-text-secondary)]">{description}</span> : null}
                  </span>
                </label>
                <span className={`flex max-w-full items-center gap-2 text-sm ${needsAttention ? 'text-[var(--nimi-status-warning)]' : 'text-[var(--nimi-text-secondary)]'}`}>
                  <StatusIcon size={16} className="shrink-0" aria-hidden="true" />
                  {cloudRestricted ? t('runtimeConfig.aiSettings.profileLocalOnlySlot')
                    : owner && plan.state === 'cloud-requires-owner'
                    ? t('runtimeConfig.aiSettings.profileUseState.cloud-owner-choice', { defaultValue: 'Cloud · choose the connection in the task' })
                    : plan.state === 'ready' ? t('runtimeConfig.aiSettings.profileModelsPresent')
                    : t(`runtimeConfig.aiSettings.profileUseState.${plan.state}`, {
                      defaultValue: plan.state,
                    })}
                </span>
                {plan.state === 'missing-source' ? (
                  <p className="w-full text-sm text-[var(--nimi-text-secondary)]">{t('runtimeConfig.aiSettings.profileMissingSourceHelp', {
                    defaultValue: 'This model is not on your device and the setup has no usable download source. Ask the sender for a complete setup, or return to AI settings to choose another model.',
                  })}</p>
                ) : null}
                {plan.reasonCode && !(owner && plan.state === 'cloud-requires-owner') ? (
                  <details className="w-full text-xs text-[var(--nimi-text-muted)]"><summary>{t('runtimeConfig.profiles.technicalDetails', { defaultValue: 'Technical details' })}</summary>{plan.reasonCode}</details>
                ) : null}
              </div>
            );
          })}
        </div> : null}
        <details className="rounded-lg border border-[var(--nimi-border-subtle)] px-4 py-3 text-sm">
          <summary className="cursor-pointer text-[var(--nimi-text-secondary)]">{t('runtimeConfig.aiSettings.profileFileDetails')}</summary>
          <ScrollShell className="mt-3 max-h-80 rounded-lg bg-[var(--nimi-surface-panel)] p-3">
            <pre className="whitespace-pre-wrap break-all text-xs text-[var(--nimi-text-secondary)]">{JSON.stringify(profile.source, null, 2)}</pre>
          </ScrollShell>
        </details>
      </section>
      <section className="border-t border-[var(--nimi-border-subtle)] pt-6" aria-label={t('runtimeConfig.aiSettings.profileScope')}>
        {!props.owner ? (
          <label className="block max-w-md space-y-3 text-sm">
            <span className="block text-lg font-semibold">{t('runtimeConfig.aiSettings.profileScope')}</span>
            <SelectField
              value={destination}
              disabled={busy}
              data-testid="runtime-ai-settings-profile-destination"
              onValueChange={setDestination}
              options={[
                { value: 'machine', label: t('runtimeConfig.profileRun.machine') },
                { value: `app:${sdk.appId()}`, label: 'Nimi Home' },
                { value: 'local-agent', label: t('runtimeConfig.setupTask.sourceLocalAgent') },
                ...destinations.map(([id, label]) => ({ value: `app:${id}`, label })),
              ]}
            />
          </label>
        ) : (
          <div className="space-y-3">
            <h2 className="desktop-module-section-title">{t('runtimeConfig.aiSettings.profileOwnerScope')}</h2>
            <ProfileOwnerIdentity owner={props.owner} />
          </div>
        )}
        {targetApp && (appConfig.isError || routes?.length === 0) ? (
          <InlineAlert tone="warning">
            {appConfig.isError ? t('Apps.aiConfig.loadFailed') : t('runtimeConfig.aiSettings.profileSlotUnavailable')}
            <Button tone="ghost" size="sm" onClick={() => void appConfig.refetch()}>{t('Common.retry')}</Button>
          </InlineAlert>
        ) : null}
        {selectedApp ? (
          <div className="mt-4 max-w-md space-y-2 text-sm">
            <span className="block font-medium">{t('Apps.aiConfig.slots.label')}</span>
            <SelectField
              aria-label={t('Apps.aiConfig.slots.label')}
              data-testid="runtime-ai-settings-profile-slot"
              value={appSlotId && slots.includes(appSlotId) ? appSlotId : ''}
              disabled={busy || appConfig.isFetching || !slots.length}
              placeholder={t(appConfig.isPending ? 'Common.loading' : 'runtimeConfig.aiSettings.profileChooseSlot')}
              options={slots.map(value => ({
                value, label: value === DEFAULT_AI_CONFIG_SLOT_ID ? t('Apps.aiConfig.slots.mainLabel') : value,
              }))}
              onValueChange={value => views.update(props.viewId, () => ({ appSlotId: value }))}
            />
            {canCreateSlot ? (
              <p className="text-xs text-[var(--nimi-text-secondary)]" data-testid="runtime-ai-settings-profile-slot-help">
                {t('runtimeConfig.aiSettings.profileCreateSlotHint', {
                  section: t('Apps.detail.aiModelsTab'), action: t('Apps.aiConfig.slots.addAction'),
                })}
              </p>
            ) : null}
          </div>
        ) : null}
        {!owner && selectedPlans.some((plan) => plan.state === 'cloud-requires-owner') ? (
          <p className="mt-3 text-xs text-[var(--nimi-text-muted)]">
            {t('runtimeConfig.aiSettings.profileUseCloudNote', {
              defaultValue:
                'Cloud routes are saved from the app that uses them; a machine-wide task never sets a global cloud default.',
            })}
          </p>
        ) : null}
      </section>
      {failedOutcomes.length > 0 ? (
        <div className="space-y-1" data-testid="runtime-ai-settings-profile-outcomes">
          {failedOutcomes.map((outcome) => (
            <div key={outcome.capabilityContract} className="flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--nimi-text-secondary)]">
                {displayRuntimeConfigCapabilityLabel(outcome.capabilityContract, t)}
              </span>
              <span className="text-[var(--nimi-status-danger)]">{outcome.error}</span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex justify-end">
        <Button
          tone="primary"
          loading={busy}
          disabled={!canStart}
          onClick={onStart}
          data-testid="runtime-ai-settings-profile-start"
        >
          {t('runtimeConfig.product.reviewPreparation')}
          <ArrowRight size={16} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

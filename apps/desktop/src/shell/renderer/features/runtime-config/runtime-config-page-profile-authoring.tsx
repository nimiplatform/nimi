import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  projectPlainCloudModelTarget,
  type NimiCapabilityAIConfig,
  type NimiAIProfileApplyPreview,
  type NimiAIProfileFeatureSubsetResult,
  type NimiAIProfileLocalConfigurationDecision,
  type NimiAIProfileSelectionMismatchPreview,
} from '@nimiplatform/sdk/ai';
import type {
  NimiLoadoutRecipe,
  NimiMachineLoadout,
  NimiRuntimeLocalEnvironmentClient,
  NimiRuntimeLocalVerifiedAssetDescriptor,
  NimiRuntimeModelAssetRecord,
} from '@nimiplatform/sdk/runtime';
import type { ProviderCatalogEntry } from '@nimiplatform/sdk/runtime/wire-types';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import { Button, ConfirmDialog, InlineAlert, NimiTabs, ScrollShell, SearchField, SelectField, StatusBadge, TextField, type SelectFieldOption } from '@nimiplatform/kit/ui';
import { FIELD_FOCUS_CLASS_NAME } from '@nimiplatform/kit/ui/a11y';
import { ArrowLeft } from 'lucide-react';
import { useAppStore } from '../../app-shell/providers/app-store.js';
import { DesktopRecessedWell } from '../../components/desktop-unified-stage-shell.js';
import { createRuntimeAgentAIConfigAdapter } from '../../infra/runtime-agent-ai-config.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import {
  loadoutSlotLabelKey,
  type NimiLoadoutRecipeSlotOffer,
} from './runtime-config-loadout-model-display.js';
import { matchPortableModelAsset } from './runtime-config-ai-profile-transfer.js';
import { LoadoutSlotModelPickerBody } from './runtime-config-loadout-model-picker.js';
import { useRuntimeConfigLocalEnvironmentClient } from './runtime-config-local-environment-sdk-service.js';
import { RuntimePageShell } from './runtime-config-page-shell.js';
import { displayRuntimeConfigCapabilityLabel } from './runtime-config-capability-labels.js';
import { isOpenAICompatibleProviderId } from './runtime-config-error-diagnostic.js';
import {
  addRuntimeConfigAIProfileCapability,
  bindRuntimeConfigAIProfileCapabilitySlotAxis,
  buildPortableAxisFromAsset,
  buildPortableAxisFromVerifiedDescriptor,
  changeRuntimeConfigAIProfileCapabilityContract,
  createRuntimeConfigAIProfileAuthoringState,
  exportRuntimeConfigAIProfileAuthoring,
  fillRuntimeConfigAIProfileCapabilityFromLoadout,
  importRuntimeConfigAIProfileAuthoring,
  inspectRuntimeConfigAIProfileAuthoring,
  loadRuntimeConfigAIProfileAuthoringCurrentProjection,
  reduceRuntimeConfigAIProfileAuthoringState,
  runtimeConfigAIProfileCapabilityContracts,
  runtimeConfigAIProfileRecipeCandidates,
  technicalErrorDetail,
  verifiedAssetForOfferInstallPlan,
  type RuntimeConfigAIProfileAuthoringCurrentProjection,
  type RuntimeConfigAIProfileAuthoringDraft,
  type RuntimeConfigAIProfileAuthoringInspection,
  type RuntimeConfigAIProfileAuthoringRequirementView,
  type RuntimeConfigAIProfileAuthoringState,
  type RuntimeConfigAIProfileCapabilityContract,
  type RuntimeConfigAIProfileCapabilityDraft,
} from './runtime-config-profile-authoring-state.js';

type ProjectionStatus = 'loading' | 'ready' | 'failed';

export type AIProfileAuthoringViewProps = {
  readonly state: RuntimeConfigAIProfileAuthoringState;
  readonly inspection: RuntimeConfigAIProfileAuthoringInspection;
  readonly projectionStatus: ProjectionStatus;
  readonly projectionTechnicalError: string;
  readonly recipes: readonly NimiLoadoutRecipe[];
  readonly providerCatalog?: readonly ProviderCatalogEntry[];
  readonly loadouts?: readonly NimiMachineLoadout[];
  readonly assets?: readonly NimiRuntimeModelAssetRecord[];
  readonly verifiedAssets?: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
  readonly resolveOfferInstallPlan?: NimiRuntimeLocalEnvironmentClient['resolveOfferInstallPlan'];
  readonly onDraftChange: (draft: RuntimeConfigAIProfileAuthoringDraft) => void;
  readonly onImportFile: (file: File) => void;
  readonly onExport: () => void;
  readonly onReloadProjection: () => void;
};

export function AIProfileAuthoringPage() {
  const sdk = useDesktopRendererSdk();
  const subjectUserId = useAppStore((state) => String(state.auth.user?.id ?? '').trim());
  const appAIConfig = useMemo(() => sdk.appProduct().aiConfig, [sdk]);
  const connectors = useMemo(() => sdk.machineProduct().connectors, [sdk]);
  const loadouts = useMemo(() => sdk.machineProduct().local.loadouts, [sdk]);
  const localEnvironment = useRuntimeConfigLocalEnvironmentClient();
  const sharedAIConfig = useMemo(() => createRuntimeAgentAIConfigAdapter({
    runtime: {
      get appId() { return sdk.appId(); },
      get auth() { return sdk.accountRuntime().auth; },
      get agent() { return sdk.accountProduct().agents; },
    },
    getSubjectUserId: () => subjectUserId,
    withScopes: sdk.withRuntimeProtectedScopes,
  }), [sdk, subjectUserId]);
  const [state, dispatch] = useReducer(
    reduceRuntimeConfigAIProfileAuthoringState,
    undefined,
    createRuntimeConfigAIProfileAuthoringState,
  );
  const [current, setCurrent] = useState<RuntimeConfigAIProfileAuthoringCurrentProjection | null>(null);
  const [providerCatalog, setProviderCatalog] = useState<readonly ProviderCatalogEntry[]>([]);
  const [assets, setAssets] = useState<readonly NimiRuntimeModelAssetRecord[]>([]);
  const [verifiedAssets, setVerifiedAssets] = useState<readonly NimiRuntimeLocalVerifiedAssetDescriptor[]>([]);
  const [projectionStatus, setProjectionStatus] = useState<ProjectionStatus>('loading');
  const [projectionTechnicalError, setProjectionTechnicalError] = useState('');

  const reloadProjection = useCallback(async () => {
    setProjectionStatus('loading');
    setProjectionTechnicalError('');
    try {
      const [next, nextVerified, nextProviderCatalog] = await Promise.all([
        loadRuntimeConfigAIProfileAuthoringCurrentProjection({
          appId: sdk.appId(),
          getAppAIConfig: () => readOptionalAIConfig(async () => (
            (await appAIConfig.get()).config as unknown as NimiCapabilityAIConfig | null
          )),
          getSharedAIConfig: () => readOptionalAIConfig(async () => (
            await sharedAIConfig.get({ subjectUserId })
          ).config),
          getLoadouts: () => loadouts.get(),
          getRecipes: () => loadouts.listRecipes(),
          getModelAssets: () => localEnvironment.listModelAssets(),
        }),
        localEnvironment.listVerifiedAssets(),
        connectors.listProviderCatalog({}).then((res) => res.providers ?? []).catch(() => [] as ProviderCatalogEntry[]),
      ]);
      setCurrent({ ...next, verifiedAssets: nextVerified });
      setProviderCatalog(nextProviderCatalog);
      setAssets(next.assets ?? []);
      setVerifiedAssets(nextVerified);
      dispatch({ type: 'recipes-loaded', recipes: next.recipes });
      setProjectionStatus('ready');
    } catch (error) {
      setCurrent(null);
      setProjectionStatus('failed');
      setProjectionTechnicalError(technicalErrorDetail(error));
    }
  }, [appAIConfig, connectors, loadouts, localEnvironment, sdk, sharedAIConfig, subjectUserId]);

  useEffect(() => {
    void reloadProjection();
  }, [reloadProjection]);

  const inspection = useMemo(
    () => inspectRuntimeConfigAIProfileAuthoring(state.draft, current),
    [current, state.draft],
  );

  const importFile = useCallback((file: File) => {
    void file.text().then((source) => {
      try {
        dispatch({
          type: 'import-succeeded',
          draft: importRuntimeConfigAIProfileAuthoring(source, current?.recipes ?? []),
        });
      } catch (error) {
        dispatch({
          type: 'operation-failed',
          source: 'import',
          technicalError: technicalErrorDetail(error),
        });
      }
    }, (error) => {
      dispatch({
        type: 'operation-failed',
        source: 'import',
        technicalError: technicalErrorDetail(error),
      });
    });
  }, [current]);

  const exportArtifact = useCallback(() => {
    try {
      const artifact = exportRuntimeConfigAIProfileAuthoring(
        state.draft,
        current?.recipes ?? [],
      );
      downloadPortableProfile(artifact.artifactJson, artifact.fileName);
      dispatch({ type: 'export-started' });
    } catch (error) {
      dispatch({
        type: 'operation-failed',
        source: 'export',
        technicalError: technicalErrorDetail(error),
      });
    }
  }, [current, state.draft]);

  return (
    <AIProfileAuthoringView
      state={state}
      inspection={inspection}
      projectionStatus={projectionStatus}
      projectionTechnicalError={projectionTechnicalError}
      recipes={current?.recipes ?? []}
      providerCatalog={providerCatalog}
      loadouts={current?.rawLoadouts ?? []}
      assets={assets}
      verifiedAssets={verifiedAssets}
      resolveOfferInstallPlan={localEnvironment.resolveOfferInstallPlan}
      onDraftChange={(draft) => dispatch({ type: 'draft-changed', draft })}
      onImportFile={importFile}
      onExport={exportArtifact}
      onReloadProjection={() => { void reloadProjection(); }}
    />
  );
}

export function AIProfileAuthoringView(props: AIProfileAuthoringViewProps) {
  const { t } = useTranslation();
  const editorRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [addSearch, setAddSearch] = useState('');
  const model = props.inspection.status === 'valid' ? props.inspection.model : null;
  const activeCapability = props.state.draft.capabilities.find((item) => item.draftId === selection)
    ?? props.state.draft.capabilities[0];
  const activeView = selection === 'metadata' || selection === 'preview' || selection === 'add'
    ? selection : activeCapability?.draftId ?? 'add';
  const selectEditor = (next: string) => {
    setSelection(next);
    editorRef.current?.scrollIntoView({ block: 'start' });
    editorRef.current?.focus({ preventScroll: true });
  };
  const updateDraft = (next: RuntimeConfigAIProfileAuthoringDraft) => {
    if (activeCapability && !next.capabilities.some((item) => item.draftId === activeCapability.draftId)) {
      const index = props.state.draft.capabilities.indexOf(activeCapability);
      setSelection(next.capabilities[Math.min(index, next.capabilities.length - 1)]?.draftId ?? 'add');
    }
    props.onDraftChange(next);
  };
  useEffect(() => {
    if (props.state.operation === 'imported') {
      setSelection(props.state.draft.capabilities.find((capability) => (
        capability.route === 'local' && capability.local.includeImplementation && !capability.local.recipeId
      ))?.draftId ?? null);
      setSearch('');
      setAddSearch('');
    }
  }, [props.state.operation, props.state.draft]);
  const requirementsByCapability = new Map(
    model?.requirements.map((requirement) => [requirement.capabilityContract, requirement] as const),
  );
  const capabilityContracts = runtimeConfigAIProfileCapabilityContracts(
    props.state.draft,
    props.recipes,
  );
  const usedCapabilities = new Set(
    props.state.draft.capabilities.map((capability) => capability.capabilityContract),
  );
  const canAddCapability = props.recipes.some(
    (recipe) => !usedCapabilities.has(recipe.capabilityContract),
  );
  const exportReady = model?.exportArtifact !== null && model !== null;
  const matchesSearch = (contract: string, query: string) => (
    `${displayRuntimeConfigCapabilityLabel(contract, t)} ${contract}`.toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase())
  );
  const visibleCapabilities = props.state.draft.capabilities.filter((item) => matchesSearch(item.capabilityContract, search));
  const availableContracts = [...new Set(props.recipes.map((recipe) => recipe.capabilityContract))]
    .filter((contract) => matchesSearch(contract, addSearch));

  return (
    <RuntimePageShell>
      <header
        className="space-y-3"
        data-testid="ai-profile-authoring-header"
        data-authoring-output="preview-and-export-only"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="desktop-module-title">
                {t('runtimeConfig.profiles.authoring.title')}
              </h1>
              <span className="rounded-full bg-[color-mix(in_srgb,var(--nimi-status-info)_12%,transparent)] px-2.5 py-1 text-[length:var(--nimi-type-caption-size)] font-semibold text-[var(--nimi-status-info)]">
                {t('runtimeConfig.profiles.authoring.previewOnlyBadge')}
              </span>
            </div>
            <p className="mt-1 text-sm leading-relaxed text-[var(--nimi-text-secondary)]">
              {t('runtimeConfig.profiles.authoring.description')}
            </p>
            <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
              {t('runtimeConfig.profiles.authoring.noCommitNotice')}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <label className="inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-[var(--nimi-border-subtle)] px-3 text-xs font-semibold text-[var(--nimi-text-secondary)] transition-colors hover:bg-[var(--nimi-action-ghost-hover)] active:scale-[var(--nimi-motion-pressed-scale)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--nimi-focus-ring-color)]">
              {t('runtimeConfig.profiles.authoring.importAction')}
              <input
                className="sr-only"
                type="file"
                accept="application/json,.json"
                data-testid="ai-profile-authoring-import"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) props.onImportFile(file);
                }}
              />
            </label>
            <Button
              type="button"
              size="sm"
              tone="primary"
              disabled={!exportReady}
              onClick={props.onExport}
              data-testid="ai-profile-authoring-export"
            >
              {t('runtimeConfig.profiles.authoring.exportAction')}
            </Button>
          </div>
        </div>
        <AuthoringOperationFeedback state={props.state} t={t} />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--nimi-text-secondary)]">
          <span>{t('runtimeConfig.profiles.authoring.draftSummary', { count: props.state.draft.capabilities.length })}</span>
          <Button type="button" size="sm" tone="ghost" onClick={() => selectEditor('preview')}>
            {t(`runtimeConfig.profiles.authoring.${exportReady ? 'checkReady' : 'checkPending'}`)}
          </Button>
        </div>
      </header>

      <div className="min-w-0 space-y-3" data-testid="ai-profile-authoring-navigation">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--nimi-border-subtle)]">
          <NimiTabs
            className="min-w-0 flex-1 flex-wrap border-b-0"
            ariaLabel={t('runtimeConfig.profiles.authoring.profileNavigation')}
            value={activeView}
            onValueChange={selectEditor}
            items={[
              ...visibleCapabilities.map((capability) => ({
                value: capability.draftId,
                dataTestId: `ai-profile-authoring-nav:${capability.capabilityContract}`,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    <span>{displayRuntimeConfigCapabilityLabel(capability.capabilityContract, t)}</span>
                    <span className="text-[length:var(--nimi-type-caption-size)] font-normal text-[var(--nimi-text-muted)]">
                      {t(`runtimeConfig.profiles.authoring.${capability.route === 'local' ? 'routeLocal' : 'routeCloud'}`)}
                    </span>
                  </span>
                ),
              })),
              {
                value: 'metadata',
                dataTestId: 'ai-profile-authoring-nav:metadata',
                label: t('runtimeConfig.profiles.authoring.metadataTitle'),
              },
              {
                value: 'preview',
                dataTestId: 'ai-profile-authoring-nav:preview',
                label: t('runtimeConfig.profiles.authoring.previewTitle'),
              },
            ]}
          />
          <div className="flex shrink-0 items-center gap-2 pb-1.5">
            {props.state.draft.capabilities.length > 3 ? (
              <div className="w-44">
                <SearchField
                  aria-label={t('runtimeConfig.profiles.authoring.searchCapabilities')}
                  placeholder={t('runtimeConfig.profiles.authoring.searchCapabilities')}
                  value={search}
                  onClear={() => setSearch('')}
                  clearLabel={t('Common.clear')}
                  data-testid="ai-profile-authoring-search"
                  onChange={(event) => setSearch(event.currentTarget.value)}
                />
              </div>
            ) : null}
            <Button
              type="button"
              size="sm"
              tone={activeView === 'add' ? 'primary' : 'secondary'}
              disabled={!canAddCapability}
              data-testid="ai-profile-authoring-add"
              onClick={() => { setAddSearch(''); selectEditor('add'); }}
            >
              {t('runtimeConfig.profiles.authoring.addCapability')}
            </Button>
          </div>
        </div>
        {search.trim() && visibleCapabilities.length === 0 ? (
          <p className="text-xs text-[var(--nimi-text-muted)]">
            {t('runtimeConfig.profiles.authoring.noSearchResults')}
          </p>
        ) : null}
      </div>

      <div ref={editorRef} tabIndex={-1} className="min-w-0 space-y-4 outline-none" data-testid="ai-profile-authoring-form">
        {activeView === 'add' ? (
          <DesktopRecessedWell padding="md" className="space-y-4" data-testid="ai-profile-authoring-picker">
            <h2 className="text-sm font-semibold text-[var(--nimi-text-primary)]">{t('runtimeConfig.profiles.authoring.addCapability')}</h2>
            <p className="text-xs text-[var(--nimi-text-secondary)]">{t('runtimeConfig.profiles.authoring.addCapabilityBody')}</p>
            <SearchField aria-label={t('runtimeConfig.profiles.authoring.searchAvailableCapabilities')}
              placeholder={t('runtimeConfig.profiles.authoring.searchAvailableCapabilities')} value={addSearch}
              onClear={() => setAddSearch('')} clearLabel={t('Common.clear')}
              data-testid="ai-profile-authoring-add-search" onChange={(event) => setAddSearch(event.currentTarget.value)} />
            <ScrollShell className="grid max-h-[60vh] gap-2 sm:grid-cols-2">
              {availableContracts.map((contract) => (
                <button key={contract} type="button" disabled={usedCapabilities.has(contract)}
                  data-testid={`ai-profile-authoring-add:${contract}`}
                  className="rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3 text-left hover:bg-[var(--nimi-surface-panel)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] disabled:opacity-50"
                  onClick={() => {
                    const next = addRuntimeConfigAIProfileCapability(props.state.draft, props.recipes.filter((recipe) => recipe.capabilityContract === contract));
                    const added = next.capabilities.at(-1);
                    updateDraft(next);
                    setSearch('');
                    if (added) selectEditor(added.draftId);
                  }}>
                  <span className="block text-sm font-semibold">{displayRuntimeConfigCapabilityLabel(contract, t)}</span>
                  <span className="mt-1 block break-all font-mono text-xs text-[var(--nimi-text-muted)]">{contract}</span>
                  {usedCapabilities.has(contract) ? <span className="mt-2 block text-xs">{t('runtimeConfig.profiles.authoring.alreadyAdded')}</span> : null}
                </button>
              ))}
            </ScrollShell>
            {availableContracts.length === 0 ? <p className="text-sm text-[var(--nimi-text-muted)]">{t('runtimeConfig.profiles.authoring.noSearchResults')}</p> : null}
          </DesktopRecessedWell>
        ) : activeView === 'metadata' ? (
          <ProfileMetadataForm draft={props.state.draft} onChange={updateDraft} t={t} />
        ) : activeView === 'preview' ? (
          <JourneyPreviewPanel
            draft={props.state.draft}
            inspection={props.inspection}
            projectionStatus={props.projectionStatus}
            projectionTechnicalError={props.projectionTechnicalError}
            onReloadProjection={props.onReloadProjection}
            onEditMetadata={() => selectEditor('metadata')}
            t={t}
          />
        ) : activeCapability ? (
          <CapabilityAuthoringCard
            key={activeCapability.draftId}
            capability={activeCapability}
            index={props.state.draft.capabilities.indexOf(activeCapability)}
            draft={props.state.draft}
            recipes={props.recipes}
            providerCatalog={props.providerCatalog ?? []}
            loadouts={props.loadouts ?? []}
            assets={props.assets ?? []}
            verifiedAssets={props.verifiedAssets ?? []}
            resolveOfferInstallPlan={props.resolveOfferInstallPlan}
            capabilityContracts={capabilityContracts}
            requirement={requirementsByCapability.get(activeCapability.capabilityContract)}
            onChange={updateDraft}
            t={t}
          />
        ) : null}
      </div>
    </RuntimePageShell>
  );
}

function ProfileMetadataForm(props: {
  readonly draft: RuntimeConfigAIProfileAuthoringDraft;
  readonly onChange: (draft: RuntimeConfigAIProfileAuthoringDraft) => void;
  readonly t: TFunction;
}) {
  const patch = (next: Partial<RuntimeConfigAIProfileAuthoringDraft>) => {
    props.onChange({ ...props.draft, ...next });
  };
  return (
    <DesktopRecessedWell padding="md" className="space-y-4" data-testid="ai-profile-authoring-metadata">
      <div>
        <h2 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
          {props.t('runtimeConfig.profiles.authoring.metadataTitle')}
        </h2>
        <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
          {props.t('runtimeConfig.profiles.authoring.metadataBody')}
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <AuthoringTextField
          label={props.t('runtimeConfig.profiles.authoring.profileId')}
          value={props.draft.profileId}
          field="profile-id"
          onChange={(profileId) => patch({ profileId })}
        />
        <AuthoringTextField
          label={props.t('runtimeConfig.profiles.authoring.profileTitle')}
          value={props.draft.title}
          field="title"
          onChange={(title) => patch({ title })}
        />
      </div>
      <label className="flex items-start gap-2 text-sm text-[var(--nimi-text-secondary)]">
        <input
          type="checkbox"
          checked={props.draft.descriptionIncluded}
          onChange={(event) => patch({ descriptionIncluded: event.currentTarget.checked })}
          className="mt-0.5"
        />
        <span>{props.t('runtimeConfig.profiles.authoring.includeDescription')}</span>
      </label>
      {props.draft.descriptionIncluded ? (
        <AuthoringTextArea
          label={props.t('runtimeConfig.profiles.authoring.profileDescription')}
          value={props.draft.description}
          field="description"
          rows={3}
          onChange={(description) => patch({ description })}
        />
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <AuthoringTextArea
          label={props.t('runtimeConfig.profiles.authoring.provenance')}
          hint={props.t('runtimeConfig.profiles.authoring.provenanceHint')}
          value={props.draft.provenanceJson}
          field="provenance"
          rows={6}
          placeholder={'{\n  "publisher": "example.org"\n}'}
          onChange={(provenanceJson) => patch({ provenanceJson })}
        />
        <AuthoringTextArea
          label={props.t('runtimeConfig.profiles.authoring.license')}
          hint={props.t('runtimeConfig.profiles.authoring.licenseHint')}
          value={props.draft.licenseJson}
          field="license"
          rows={6}
          placeholder={'"Apache-2.0"'}
          onChange={(licenseJson) => patch({ licenseJson })}
        />
      </div>
      <AuthoringTextArea
        label={props.t('runtimeConfig.profiles.authoring.displayMetadata')}
        hint={props.t('runtimeConfig.profiles.authoring.optionalJsonHint')}
        value={props.draft.displayMetadataJson}
        field="display-metadata"
        rows={4}
        placeholder="{}"
        onChange={(displayMetadataJson) => patch({ displayMetadataJson })}
      />
    </DesktopRecessedWell>
  );
}

function CapabilityAuthoringCard(props: {
  readonly capability: RuntimeConfigAIProfileCapabilityDraft;
  readonly index: number;
  readonly draft: RuntimeConfigAIProfileAuthoringDraft;
  readonly recipes: readonly NimiLoadoutRecipe[];
  readonly providerCatalog: readonly ProviderCatalogEntry[];
  readonly loadouts: readonly NimiMachineLoadout[];
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
  readonly verifiedAssets: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
  readonly resolveOfferInstallPlan?: AIProfileAuthoringViewProps['resolveOfferInstallPlan'];
  readonly capabilityContracts: readonly string[];
  readonly requirement: RuntimeConfigAIProfileAuthoringRequirementView | undefined;
  readonly onChange: (draft: RuntimeConfigAIProfileAuthoringDraft) => void;
  readonly t: TFunction;
}) {
  const { capability } = props;
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const updateCapability = (
    update: (current: RuntimeConfigAIProfileCapabilityDraft) => RuntimeConfigAIProfileCapabilityDraft,
  ) => props.onChange({
    ...props.draft,
    capabilities: props.draft.capabilities.map((item) => (
      item.draftId === capability.draftId ? update(item) : item
    )),
  });
  const patch = (next: Partial<RuntimeConfigAIProfileCapabilityDraft>) => {
    updateCapability((current) => ({ ...current, ...next }));
  };
  const used = new Set(props.draft.capabilities
    .filter((item) => item.draftId !== capability.draftId)
    .map((item) => item.capabilityContract));
  const capabilityLabel = displayRuntimeConfigCapabilityLabel(capability.capabilityContract, props.t);

  return (
    <DesktopRecessedWell
      padding="md"
      className="space-y-4"
      data-testid={`ai-profile-authoring-capability:${capability.capabilityContract}`}
      data-route={capability.route}
    >
      <ConfirmDialog
        open={confirmRemoveOpen}
        title={props.t('runtimeConfig.profiles.authoring.removeCapabilityConfirmTitle')}
        message={props.t('runtimeConfig.profiles.authoring.removeCapabilityConfirmMessage', {
          capability: capabilityLabel,
        })}
        confirmLabel={props.t('runtimeConfig.profiles.authoring.removeCapability')}
        cancelLabel={props.t('Common.cancel')}
        confirmTone="danger"
        onClose={() => setConfirmRemoveOpen(false)}
        onConfirm={() => {
          setConfirmRemoveOpen(false);
          props.onChange({
            ...props.draft,
            capabilities: props.draft.capabilities.filter(
              (item) => item.draftId !== capability.draftId,
            ),
          });
        }}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-[var(--nimi-type-overline-letter-spacing)] text-[var(--nimi-text-muted)]">
            {props.t('runtimeConfig.profiles.authoring.capabilityOrdinal', {
              position: props.index + 1,
            })}
          </div>
          <div className="mt-1 font-mono text-sm font-semibold text-[var(--nimi-text-primary)]">
            {capabilityLabel}
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          tone="danger"
          onClick={() => setConfirmRemoveOpen(true)}
        >
          {props.t('runtimeConfig.profiles.authoring.removeCapability')}
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <AuthoringSelect
          label={props.t('runtimeConfig.profiles.authoring.capabilityContract')}
          value={capability.capabilityContract}
          field="capability-contract"
          onChange={(value) => props.onChange(changeRuntimeConfigAIProfileCapabilityContract(
            props.draft,
            capability.draftId,
            value as RuntimeConfigAIProfileCapabilityContract,
            props.recipes,
          ))}
          options={props.capabilityContracts.map((candidate) => ({
            value: candidate,
            label: displayRuntimeConfigCapabilityLabel(candidate, props.t),
            disabled: used.has(candidate),
          }))}
        />
        <AuthoringSelect
          label={props.t('runtimeConfig.profiles.authoring.recommendationRoute')}
          value={capability.route}
          field="recommendation-route"
          onChange={(route) => patch({ route: route as 'local' | 'cloud' })}
          options={[
            { value: 'local', label: props.t('runtimeConfig.profiles.authoring.routeLocal') },
            { value: 'cloud', label: props.t('runtimeConfig.profiles.authoring.routeCloud') },
          ]}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <AuthoringTextField
          label={props.t('runtimeConfig.profiles.authoring.requiredFeatures')}
          hint={props.t('runtimeConfig.profiles.authoring.featuresHint')}
          value={capability.requiredFeaturesText}
          field="required-features"
          placeholder={props.t('runtimeConfig.profiles.authoring.featuresPlaceholder')}
          onChange={(requiredFeaturesText) => patch({ requiredFeaturesText })}
        />
        <AuthoringTextArea
          label={props.t('runtimeConfig.profiles.authoring.defaults')}
          hint={props.t('runtimeConfig.profiles.authoring.optionalJsonHint')}
          value={capability.defaultsJson}
          field="defaults"
          rows={4}
          placeholder="{}"
          onChange={(defaultsJson) => patch({ defaultsJson })}
        />
      </div>

      {capability.route === 'local' ? (
        <LocalImplementationFields
          draft={props.draft}
          capability={capability}
          recipes={props.recipes}
          loadouts={props.loadouts}
          assets={props.assets}
          verifiedAssets={props.verifiedAssets}
          resolveOfferInstallPlan={props.resolveOfferInstallPlan}
          onChangeDraft={props.onChange}
          updateCapability={updateCapability}
          t={props.t}
        />
      ) : (
        <CloudRecommendationFields
          capability={capability}
          providerCatalog={props.providerCatalog}
          updateCapability={updateCapability}
          t={props.t}
        />
      )}

      {capability.route === 'local' && capability.local.includeImplementation ? (
        <RequirementProjectionSurface requirement={props.requirement} t={props.t} />
      ) : null}
    </DesktopRecessedWell>
  );
}

function LocalImplementationFields(props: {
  readonly draft: RuntimeConfigAIProfileAuthoringDraft;
  readonly capability: RuntimeConfigAIProfileCapabilityDraft;
  readonly recipes: readonly NimiLoadoutRecipe[];
  readonly loadouts: readonly NimiMachineLoadout[];
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
  readonly verifiedAssets: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
  readonly resolveOfferInstallPlan?: AIProfileAuthoringViewProps['resolveOfferInstallPlan'];
  readonly onChangeDraft: (draft: RuntimeConfigAIProfileAuthoringDraft) => void;
  readonly updateCapability: (
    update: (current: RuntimeConfigAIProfileCapabilityDraft) => RuntimeConfigAIProfileCapabilityDraft,
  ) => void;
  readonly t: TFunction;
}) {
  const { capability } = props;
  const [pickingSlotId, setPickingSlotId] = useState<string | null>(null);
  const candidates = runtimeConfigAIProfileRecipeCandidates(capability, props.recipes);
  const unresolvedImport = capability.local.importedIntent?.recipeId === '';
  const selected = candidates.find((recipe) => recipe.recipeId === capability.local.recipeId);
  const savedLoadouts = props.loadouts.filter(
    (loadout) => loadout.capabilityContract === capability.capabilityContract && loadout.validationState === 'configured',
  );
  const updateLocal = (next: Partial<RuntimeConfigAIProfileCapabilityDraft['local']>) => {
    props.updateCapability((current) => ({
      ...current,
      local: { ...current.local, ...next },
    }));
  };
  const [fillError, setFillError] = useState('');
  const pickingSlot = pickingSlotId && selected ? selected.slots.find(slot => slot.slotId === pickingSlotId) : undefined;
  const [resolvedOffers, setResolvedOffers] = useState<{
    slot: NonNullable<typeof pickingSlot>;
    catalog: typeof props.verifiedAssets;
    descriptors: ReadonlyMap<string, NimiRuntimeLocalVerifiedAssetDescriptor>;
  }>();
  useEffect(() => {
    const resolve = props.resolveOfferInstallPlan;
    if (!pickingSlot || !resolve) return;
    let active = true;
    const offers = pickingSlot.offers.filter(offer => !offer.installedModelAssetId && offer.candidate.installable && offer.applicability !== 'unsupported');
    void Promise.all(offers.map(async (offer) => {
      const ref = offer.candidate.offerRef;
      try {
        const descriptor = verifiedAssetForOfferInstallPlan(ref, await resolve(ref), props.verifiedAssets);
        return descriptor ? [ref, descriptor] as const : null;
      } catch { return null; }
    })).then(results => {
      if (active) setResolvedOffers({ slot: pickingSlot, catalog: props.verifiedAssets,
        descriptors: new Map(results.filter(item => item !== null)) });
    });
    return () => { active = false; };
  }, [pickingSlot, props.resolveOfferInstallPlan, props.verifiedAssets]);
  const resolveVerifiedDescriptorForOffer = (offer: NimiLoadoutRecipeSlotOffer) =>
    resolvedOffers?.slot === pickingSlot && resolvedOffers?.catalog === props.verifiedAssets
      ? resolvedOffers.descriptors.get(offer.candidate.offerRef) : undefined;
  if (candidates.length === 0) {
    return <InlineAlert tone="info">{props.t('runtimeConfig.profiles.authoring.localIntentOnly')}</InlineAlert>;
  }
  return (
    <div className="space-y-4 border-t border-[var(--nimi-border-subtle)] pt-4" data-testid="ai-profile-authoring-local-section">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h5 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
            {props.t('runtimeConfig.profiles.authoring.localImplementationTitle')}
          </h5>
          <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
            {props.t('runtimeConfig.profiles.authoring.localImplementationBody')}
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-[var(--nimi-text-secondary)]">
          <input type="checkbox" checked={capability.local.includeImplementation} onChange={(event) => updateLocal({ includeImplementation: event.currentTarget.checked })} />
          {props.t('runtimeConfig.profiles.authoring.packageImplementation')}
        </label>
      </div>
      {capability.local.includeImplementation ? (
        <>
          {fillError ? <InlineAlert tone="warning" role="alert">{props.t('runtimeConfig.profiles.authoring.fillFailed')} {fillError}</InlineAlert> : null}
          {savedLoadouts.length > 0 ? (
            <AuthoringSelect
              label={props.t('runtimeConfig.profiles.authoring.fillFromSaved')}
              placeholder={props.t('runtimeConfig.profiles.authoring.fillFromSavedPlaceholder')}
              value=""
              field="fill-from-saved"
              onChange={(loadoutId) => {
                const chosen = savedLoadouts.find((item) => item.loadoutId === loadoutId);
                if (!chosen) return;
                setFillError('');
                try {
                  const filled = fillRuntimeConfigAIProfileCapabilityFromLoadout({
                    draft: props.draft, draftId: capability.draftId, loadout: chosen, assets: props.assets,
                  });
                  setPickingSlotId(null);
                  props.onChangeDraft(filled);
                } catch (error) {
                  setFillError(technicalErrorDetail(error));
                }
              }}
              options={savedLoadouts.map((loadout) => ({
                value: loadout.loadoutId,
                label: loadout.displayName,
              }))}
            />
          ) : null}
          {unresolvedImport && !capability.local.recipeId ? (
            <InlineAlert tone="info">{props.t('runtimeConfig.profiles.authoring.recipeSelectionRequired')}</InlineAlert>
          ) : null}
          <AuthoringSelect label={props.t('runtimeConfig.loadouts.recipe')} placeholder={props.t('runtimeConfig.profiles.authoring.selectRecipe')} value={capability.local.recipeId} field="local-recipe" onChange={(recipeId) => {
            const recipe = candidates.find((candidate) => candidate.recipeId === recipeId);
            if (!recipe) return;
            setPickingSlotId(null);
            if (unresolvedImport) {
              updateLocal({ recipeId, recipeRefreshBlocked: undefined });
              return;
            }
            updateLocal({
              recipeId,
              portableConfigJson: recipe ? JSON.stringify(recipe.defaultOptions, null, 2) : '',
              portableConfigEdited: true,
              importedPortableConfigOmitted: false,
              resourceOccurrences: undefined,
              loadout: undefined,
            });
          }}
            options={candidates.map((recipe) => ({
              value: recipe.recipeId,
              label: `${recipe.title} (${recipe.revision})`,
            }))}
          />
          {selected ? (
            <>
              {pickingSlot ? (
                <div className="space-y-3 rounded-xl border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-4" data-testid={`ai-profile-authoring-slot-picker:${pickingSlot.slotId}`}>
                  <div className="flex items-center justify-between gap-2">
                    <Button size="sm" tone="ghost" onClick={() => setPickingSlotId(null)}>
                      <ArrowLeft size={14} />
                      {props.t('runtimeConfig.loadouts.picker.backToSettings')}
                    </Button>
                    <span className="text-xs font-semibold text-[var(--nimi-text-primary)]">
                      {pickingSlot.displayLabel}
                    </span>
                  </div>
                  <LoadoutSlotModelPickerBody
                    slot={pickingSlot}
                    assets={props.assets}
                    verifiedAssets={props.verifiedAssets}
                    selectedAssetId={(() => {
                      const boundAxis = capability.local.loadout?.axes.find((axis) => axis.slotId === pickingSlot.slotId);
                      if (!boundAxis) return '';
                      return matchPortableModelAsset(props.assets, boundAxis)?.modelAssetId ?? '';
                    })()}
                    allowClear
                    offerActionMode="select-verified-hash"
                    offerDisabledReason={(offer) => {
                      const descriptor = resolveVerifiedDescriptorForOffer(offer);
                      const axis = descriptor ? buildPortableAxisFromVerifiedDescriptor(pickingSlot.slotId, descriptor) : null;
                      return axis ? null : props.t('runtimeConfig.profiles.authoring.missingVerifiedHash');
                    }}
                    onSelectAsset={(modelAssetId) => {
                      if (!modelAssetId) {
                        props.onChangeDraft(bindRuntimeConfigAIProfileCapabilitySlotAxis({
                          draft: props.draft,
                          draftId: capability.draftId,
                          recipe: selected,
                          slotId: pickingSlot.slotId,
                          axis: null,
                        }));
                        setPickingSlotId(null);
                        return;
                      }
                      const asset = props.assets.find((item) => item.modelAssetId === modelAssetId);
                      const axis = asset ? buildPortableAxisFromAsset(pickingSlot.slotId, asset) : null;
                      if (!axis) return;
                      props.onChangeDraft(bindRuntimeConfigAIProfileCapabilitySlotAxis({
                        draft: props.draft,
                        draftId: capability.draftId,
                        recipe: selected,
                        slotId: pickingSlot.slotId,
                        axis,
                      }));
                      setPickingSlotId(null);
                    }}
                    onSelectOffer={(offer) => {
                      const descriptor = resolveVerifiedDescriptorForOffer(offer);
                      const axis = descriptor ? buildPortableAxisFromVerifiedDescriptor(pickingSlot.slotId, descriptor) : null;
                      if (!axis) return;
                      props.onChangeDraft(bindRuntimeConfigAIProfileCapabilitySlotAxis({
                        draft: props.draft,
                        draftId: capability.draftId,
                        recipe: selected,
                        slotId: pickingSlot.slotId,
                        axis,
                      }));
                      setPickingSlotId(null);
                    }}
                  />
                </div>
              ) : selected.slots.length > 0 ? (
                <div className="space-y-2" data-testid="ai-profile-authoring-slots">
                  <div className="text-xs font-semibold text-[var(--nimi-text-secondary)]">
                    {props.t('runtimeConfig.profiles.authoring.bindSlotsTitle')}
                  </div>
                  {selected.slots.map((slot) => {
                    const boundAxis = capability.local.loadout?.axes.find((axis) => axis.slotId === slot.slotId);
                    const slotKey = loadoutSlotLabelKey(slot.slotId);
                    const slotTitle = slotKey ? props.t(slotKey, { defaultValue: slot.displayLabel }) : slot.displayLabel;
                    return (
                      <div
                        key={slot.slotId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-3 py-2.5 text-xs"
                        data-testid={`ai-profile-authoring-slot:${slot.slotId}`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-[var(--nimi-text-primary)]">{slotTitle}</div>
                          <div className="mt-0.5 truncate font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
                            {boundAxis ? (boundAxis.source?.file || boundAxis.contentId) : props.t('runtimeConfig.loadouts.unresolved')}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          tone="secondary"
                          onClick={() => setPickingSlotId(slot.slotId)}
                          data-testid={`ai-profile-authoring-slot-choose:${slot.slotId}`}
                        >
                          {props.t(boundAxis ? 'runtimeConfig.loadouts.picker.change' : 'runtimeConfig.loadouts.picker.choose')}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
              <details className="rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3 text-xs" data-testid="ai-profile-authoring-technical-ids">
                <summary className="cursor-pointer font-medium text-[var(--nimi-text-secondary)]">
                  {props.t('runtimeConfig.profiles.authoring.advancedTitle')}
                </summary>
                <div className="mt-3 space-y-3">
                  <div className="grid gap-3 md:grid-cols-3" data-testid="ai-profile-authoring-local-identity">
                    <ReadOnlyAuthoringField label={props.t('runtimeConfig.profiles.authoring.implementationId')} value={selected.implementation.implementationId} />
                    <ReadOnlyAuthoringField label={props.t('runtimeConfig.profiles.authoring.driverId')} value={selected.implementation.driverId} />
                    <ReadOnlyAuthoringField label={props.t('runtimeConfig.profiles.authoring.driverDialect')} value={selected.implementation.driverDialect} />
                  </div>
                  <ReadOnlyAuthoringField label={props.t('runtimeConfig.profiles.authoring.supportedFeatures')} value={selected.implementationSupportedFeatures.join(', ') || props.t('runtimeConfig.profiles.authoring.none')} />
                </div>
              </details>
              <AuthoringTextArea
                label={props.t('runtimeConfig.profiles.authoring.driverPortableConfig')}
                hint={props.t('runtimeConfig.profiles.authoring.requirementsRuntimeTruth')}
                value={capability.local.portableConfigJson}
                field="local-portable-config"
                rows={8}
                placeholder="{}"
                onChange={(portableConfigJson) => updateLocal({
                  portableConfigJson,
                  portableConfigEdited: true,
                  importedPortableConfigOmitted: false,
                })}
              />
            </>
          ) : (
            <InlineAlert tone="danger">{props.t('runtimeConfig.profiles.authoring.requirementsPending')}</InlineAlert>
          )}
        </>
      ) : (
        <p className="text-xs text-[var(--nimi-text-muted)]">{props.t('runtimeConfig.profiles.authoring.onlyContractMode')}</p>
      )}
    </div>
  );
}
function normalizeProviderCatalogKey(provider: string | undefined): string {
  return (provider ?? '').trim().toLowerCase().replaceAll('-', '_');
}

export function selectableDialectsFromProviderCatalog(
  providerCatalog: readonly ProviderCatalogEntry[],
  capabilityContract: string,
  provider?: string,
): readonly string[] {
  const normalizedCapability = capabilityContract.trim();
  if (!normalizedCapability || providerCatalog.length === 0) return [];
  const normalizedProvider = normalizeProviderCatalogKey(provider);
  const matchedEntry = normalizedProvider
    ? providerCatalog.find((entry) => normalizeProviderCatalogKey(entry.provider) === normalizedProvider)
    : undefined;
  const entries = matchedEntry ? [matchedEntry] : providerCatalog;
  const ordered = new Set<string>();
  for (const entry of entries) {
    const defaultDialect = entry.defaultWireDialectByCapability?.[normalizedCapability]?.trim();
    if (defaultDialect) ordered.add(defaultDialect);
    for (const selectable of entry.selectableDialects ?? []) {
      if (selectable.capabilityContract !== normalizedCapability) continue;
      for (const dialect of selectable.wireDialects) {
        const trimmed = dialect.trim();
        if (trimmed) ordered.add(trimmed);
      }
    }
  }
  return [...ordered];
}

const PROFILE_CLOUD_WIRE_DIALECT_DEFAULT = '__capability_default__';
const PROFILE_CLOUD_WIRE_DIALECT_CUSTOM = '__custom_dialect__';

function CloudRecommendationFields(props: {
  readonly capability: RuntimeConfigAIProfileCapabilityDraft;
  readonly providerCatalog: readonly ProviderCatalogEntry[];
  readonly updateCapability: (
    update: (current: RuntimeConfigAIProfileCapabilityDraft) => RuntimeConfigAIProfileCapabilityDraft,
  ) => void;
  readonly t: TFunction;
}) {
  const cloud = props.capability.cloud;
  const update = (next: Partial<typeof cloud>) => props.updateCapability((current) => ({
    ...current,
    cloud: { ...current.cloud, ...next },
  }));
  const dialectPresets = useMemo(
    () => selectableDialectsFromProviderCatalog(
      props.providerCatalog,
      props.capability.capabilityContract,
      cloud.provider,
    ),
    [props.providerCatalog, props.capability.capabilityContract, cloud.provider],
  );
  const trimmedDialect = cloud.wireDialect.trim();
  const dialectSelectValue = !trimmedDialect
    ? PROFILE_CLOUD_WIRE_DIALECT_DEFAULT
    : dialectPresets.includes(trimmedDialect)
      ? trimmedDialect
      : PROFILE_CLOUD_WIRE_DIALECT_CUSTOM;
  const targetSourceHintKey = cloud.targetSource === 'catalog'
    ? 'runtimeConfig.profiles.authoring.cloudTargetSourceCatalogHint'
    : cloud.targetSource === 'discovered'
      ? 'runtimeConfig.profiles.authoring.cloudTargetSourceDiscoveredHint'
      : 'runtimeConfig.profiles.authoring.cloudTargetSourceDirectHint';
  const resolvedTarget = (() => {
    if (!cloud.provider.trim() || !cloud.modelId.trim()) return null;
    try {
      return projectPlainCloudModelTarget({
        provider: cloud.provider.trim(),
        modelId: cloud.modelId.trim(),
        wireDialect: trimmedDialect,
        targetSource: cloud.targetSource,
      });
    } catch {
      return null;
    }
  })();
  const isExpandedWireProvider = isOpenAICompatibleProviderId(cloud.provider);
  const [wireAdvancedOpen, setWireAdvancedOpen] = useState(
    () => isExpandedWireProvider || Boolean(trimmedDialect),
  );
  useEffect(() => {
    if (isExpandedWireProvider) {
      setWireAdvancedOpen(true);
    }
  }, [isExpandedWireProvider]);
  return (
    <div
      className="space-y-4 border-t border-[var(--nimi-border-subtle)] pt-4"
      data-testid="ai-profile-authoring-cloud-section"
      data-authoring-account-fields="absent"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h5 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
            {props.t('runtimeConfig.profiles.authoring.cloudRecommendationTitle')}
          </h5>
          <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
            {props.t('runtimeConfig.profiles.authoring.cloudRecommendationBody')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" data-testid="ai-profile-authoring-cloud-target-posture">
          <StatusBadge tone="neutral" shape="soft" data-cloud-target-source={cloud.targetSource}>
            {props.t(cloud.targetSource === 'catalog'
              ? 'runtimeConfig.cloudWorkspace.sourceCatalog'
              : cloud.targetSource === 'discovered'
                ? 'runtimeConfig.cloudWorkspace.sourceDiscovered'
                : 'runtimeConfig.cloudWorkspace.sourceDirect')}
          </StatusBadge>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <AuthoringTextField
          label={props.t('runtimeConfig.profiles.authoring.cloudProvider')}
          value={cloud.provider}
          field="cloud-provider"
          placeholder={props.t('runtimeConfig.profiles.authoring.cloudProviderPlaceholder')}
          onChange={(provider) => update({ provider })}
        />
        <AuthoringTextField
          label={props.t('runtimeConfig.profiles.authoring.cloudModelId')}
          value={cloud.modelId}
          field="cloud-model-id"
          placeholder="gpt-5.4"
          onChange={(modelId) => update({ modelId })}
        />
        <div className="space-y-1.5" data-authoring-field="cloud-target-source">
          <label className="block text-xs font-medium text-[var(--nimi-text-secondary)]">
            {props.t('runtimeConfig.profiles.authoring.cloudTargetSource')}
          </label>
          <SelectField
            aria-label={props.t('runtimeConfig.profiles.authoring.cloudTargetSource')}
            value={cloud.targetSource}
            onValueChange={(value) => {
              if (value === 'catalog' || value === 'discovered' || value === 'direct') {
                update({ targetSource: value });
              }
            }}
            options={[
              { value: 'catalog', label: props.t('runtimeConfig.cloudWorkspace.sourceCatalog') },
              { value: 'discovered', label: props.t('runtimeConfig.cloudWorkspace.sourceDiscovered') },
              { value: 'direct', label: props.t('runtimeConfig.cloudWorkspace.sourceDirect') },
            ]}
          />
          <p className="text-[11px] text-[var(--nimi-text-muted)]">{props.t(targetSourceHintKey)}</p>
        </div>
        <div className="space-y-1.5" data-authoring-field="cloud-wire-dialect-preset">
          <label className="block text-xs font-medium text-[var(--nimi-text-secondary)]">
            {props.t('runtimeConfig.profiles.authoring.cloudWireDialectPresetLabel')}
          </label>
          <SelectField
            aria-label={props.t('runtimeConfig.profiles.authoring.cloudWireDialectPresetLabel')}
            value={dialectSelectValue}
            onValueChange={(value) => {
              if (value === PROFILE_CLOUD_WIRE_DIALECT_DEFAULT) {
                update({ wireDialect: '' });
              } else if (value !== PROFILE_CLOUD_WIRE_DIALECT_CUSTOM) {
                update({ wireDialect: value });
              }
            }}
            options={[
              { value: PROFILE_CLOUD_WIRE_DIALECT_DEFAULT, label: props.t('runtimeConfig.profiles.authoring.cloudWireDialectDefault') },
              ...dialectPresets.map((dialect) => ({ value: dialect, label: dialect })),
              ...(dialectSelectValue === PROFILE_CLOUD_WIRE_DIALECT_CUSTOM
                ? [{ value: PROFILE_CLOUD_WIRE_DIALECT_CUSTOM, label: `${props.t('runtimeConfig.profiles.authoring.cloudWireDialectCustom')}: ${trimmedDialect}` }]
                : []),
            ]}
          />
        </div>
      </div>
      <details
        className="rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3"
        open={wireAdvancedOpen}
        onToggle={(event) => setWireAdvancedOpen(event.currentTarget.open)}
        data-testid="ai-profile-authoring-cloud-wire-advanced"
      >
        <summary className="cursor-pointer text-xs font-medium text-[var(--nimi-text-secondary)]">
          {props.t('runtimeConfig.profiles.authoring.cloudWireDialect')}
        </summary>
        <div className="mt-3 grid gap-3">
          <AuthoringTextField
            label={props.t('runtimeConfig.profiles.authoring.cloudWireDialect')}
            hint={props.t('runtimeConfig.profiles.authoring.cloudWireDialectHint')}
            value={cloud.wireDialect}
            field="cloud-wire-dialect"
            placeholder={dialectPresets[0] ?? ''}
            onChange={(wireDialect) => update({ wireDialect })}
          />
        </div>
      </details>
      {resolvedTarget ? (
        <div
          className="rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-3 py-2 text-xs text-[var(--nimi-text-secondary)]"
          data-testid="ai-profile-authoring-cloud-target-summary"
        >
          <span className="font-medium text-[var(--nimi-text-primary)]">
            {props.t('runtimeConfig.profiles.authoring.cloudTargetSummary')}:
          </span>{' '}
          <code className="font-mono">
            {[
              resolvedTarget.provider,
              resolvedTarget.modelId,
              resolvedTarget.wireDialect || 'default',
              resolvedTarget.targetSource.toUpperCase(),
            ].join(' · ')}
          </code>
        </div>
      ) : (
        <p className="text-xs text-[var(--nimi-text-muted)]" data-testid="ai-profile-authoring-cloud-target-incomplete">
          {props.t('runtimeConfig.profiles.authoring.cloudTargetIncomplete')}
        </p>
      )}
      <AuthoringTextField
        label={props.t('runtimeConfig.profiles.authoring.supportedFeatures')}
        hint={props.t('runtimeConfig.profiles.authoring.featuresHint')}
        value={cloud.supportedFeaturesText}
        field="cloud-supported-features"
        onChange={(supportedFeaturesText) => update({ supportedFeaturesText })}
      />
    </div>
  );
}

function RequirementProjectionSurface(props: {
  readonly requirement: RuntimeConfigAIProfileAuthoringRequirementView | undefined;
  readonly t: TFunction;
}) {
  return (
    <div className="space-y-3 rounded-xl border border-[color-mix(in_srgb,var(--nimi-status-info)_26%,var(--nimi-border-subtle))] bg-[color-mix(in_srgb,var(--nimi-status-info)_6%,var(--nimi-surface-card))] p-4" data-testid="ai-profile-authoring-requirements">
      <div>
        <h5 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
          {props.t('runtimeConfig.profiles.authoring.requirementsTitle')}
        </h5>
        <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
          {props.t('runtimeConfig.profiles.authoring.requirementsRuntimeTruth')}
        </p>
      </div>
      {!props.requirement ? (
        <p className="text-xs text-[var(--nimi-text-muted)]">
          {props.t('runtimeConfig.profiles.authoring.requirementsPending')}
        </p>
      ) : (
        <>
          <div className="text-xs text-[var(--nimi-text-secondary)]">
            <span className="font-semibold">{props.t('runtimeConfig.profiles.authoring.supportedFeatures')}:</span>{' '}
            {props.requirement.supportedFeatures.length > 0
              ? props.requirement.supportedFeatures.join(', ')
              : props.t('runtimeConfig.profiles.authoring.none')}
          </div>
          <div className="space-y-2">
            {props.requirement.projection.requirements.map((requirement) => (
              <div
                key={requirement.slotId}
                className="grid gap-1 rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-3 text-xs sm:grid-cols-2"
                data-recipe-slot={requirement.slotId}
              >
                <div className="min-w-0 font-semibold text-[var(--nimi-text-primary)]">{requirement.displayLabel}</div>
                <div className="min-w-0 break-all font-mono text-[var(--nimi-text-muted)]">{requirement.slotId}</div>
                <div className="min-w-0 break-all text-[var(--nimi-text-secondary)]">
                  {requirement.recommendedContentIds.length > 0
                    ? requirement.recommendedContentIds.join(', ')
                    : props.t('runtimeConfig.profiles.authoring.none')}
                </div>
                <div className="min-w-0 break-all font-mono text-[var(--nimi-text-secondary)]">
                  {JSON.stringify(requirement.modelContract)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function JourneyPreviewPanel(props: {
  readonly draft: RuntimeConfigAIProfileAuthoringDraft;
  readonly inspection: RuntimeConfigAIProfileAuthoringInspection;
  readonly projectionStatus: ProjectionStatus;
  readonly projectionTechnicalError: string;
  readonly onReloadProjection: () => void;
  readonly onEditMetadata: () => void;
  readonly t: TFunction;
}) {
  const missingAuthoredMetadata = !props.draft.provenanceJson.trim() || !props.draft.licenseJson.trim();
  return (
    <DesktopRecessedWell padding="md" className="space-y-4" data-testid="ai-profile-authoring-preview" data-preview-commits="false">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--nimi-text-primary)]">
            {props.t('runtimeConfig.profiles.authoring.previewTitle')}
          </h2>
          <p className="mt-1 text-xs text-[var(--nimi-text-muted)]">
            {props.t('runtimeConfig.profiles.authoring.previewBody')}
          </p>
        </div>
        <span className="rounded-full border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-2.5 py-1 text-[length:var(--nimi-type-caption-size)] font-semibold text-[var(--nimi-text-secondary)]">
          {props.t('runtimeConfig.profiles.authoring.readOnly')}
        </span>
      </div>

      {props.inspection.status === 'invalid' ? (
        <>
          <InlineAlert tone="danger">
            {props.t('runtimeConfig.profiles.authoring.validationFailed')}
          </InlineAlert>
          <TechnicalDetails detail={props.inspection.technicalError} t={props.t} />
        </>
      ) : (
        <>
          {props.inspection.model.exportArtifact ? (
            <InlineAlert tone="success">
              {props.t('runtimeConfig.profiles.authoring.exportReady')}
            </InlineAlert>
          ) : (
            <>
              <InlineAlert tone="info">
                {props.t(missingAuthoredMetadata
                  ? 'runtimeConfig.profiles.authoring.needsMetadataToExport'
                  : 'runtimeConfig.profiles.authoring.exportNeedsMetadata')}
              </InlineAlert>
              <Button type="button" size="sm" onClick={props.onEditMetadata}>
                {props.t('runtimeConfig.profiles.authoring.editMetadata')}
              </Button>
              <TechnicalDetails detail={props.inspection.model.exportTechnicalError} t={props.t} />
            </>
          )}

          {props.projectionStatus === 'loading' ? (
            <InlineAlert tone="info">
              {props.t('runtimeConfig.profiles.authoring.loadingCurrentProjection')}
            </InlineAlert>
          ) : props.projectionStatus === 'failed' ? (
            <div className="space-y-2">
              <InlineAlert tone="danger">
                {props.t('runtimeConfig.profiles.authoring.currentProjectionFailed')}
              </InlineAlert>
              <TechnicalDetails detail={props.projectionTechnicalError} t={props.t} />
              <Button type="button" size="sm" onClick={props.onReloadProjection}>
                {props.t('runtimeConfig.profiles.authoring.retryProjection')}
              </Button>
            </div>
          ) : props.inspection.model.journey ? (
            <JourneySections model={props.inspection.model.journey} t={props.t} />
          ) : null}
        </>
      )}
    </DesktopRecessedWell>
  );
}

function JourneySections(props: {
  readonly model: NonNullable<Extract<RuntimeConfigAIProfileAuthoringInspection, { status: 'valid' }>['model']['journey']>;
  readonly t: TFunction;
}) {
  const [target, setTarget] = useState('app');
  const writes = props.model.importPreview.declaredWrites;
  const preview = target === 'app' ? props.model.appApplyPreview : props.model.sharedApplyPreview;
  return (
    <div className="space-y-4">
      <AuthoringSelect
        label={props.t('runtimeConfig.profiles.authoring.previewTarget')}
        value={target}
        field="preview-target"
        onChange={setTarget}
        options={[
          { value: 'app', label: props.t('runtimeConfig.profiles.authoring.appOwner') },
          { value: 'shared', label: props.t('runtimeConfig.profiles.authoring.sharedOwner') },
        ]}
      />
      <ApplyPreviewSection
        key={target}
        preview={preview}
        ownerLabel={props.t(`runtimeConfig.profiles.authoring.${target === 'app' ? 'appOwner' : 'sharedOwner'}`)}
        t={props.t}
      />

      <PreviewSection collapsible title={props.t('runtimeConfig.profiles.authoring.importPreviewTitle')} testId="ai-profile-authoring-import-preview">
        <p>{props.t('runtimeConfig.profiles.authoring.importPreviewBody')}</p>
        <dl className="mt-2 grid gap-1">
          <PreviewFact label={props.t('runtimeConfig.profiles.authoring.profileArtifact')} value={yesNo(writes.profileArtifact, props.t)} />
          <PreviewFact label={props.t('runtimeConfig.profiles.authoring.aiConfigWrite')} value={yesNo(writes.aiConfig, props.t)} />
          <PreviewFact label={props.t('runtimeConfig.profiles.authoring.localConfigurationWrite')} value={yesNo(writes.localCapabilityConfigurations, props.t)} />
          <PreviewFact label={props.t('runtimeConfig.profiles.authoring.machineSelectionWrite')} value={yesNo(writes.machineSelection, props.t)} />
        </dl>
      </PreviewSection>

      <PreviewSection collapsible title={props.t('runtimeConfig.profiles.authoring.localConfigurationPreviewTitle')} testId="ai-profile-authoring-local-preview">
        {props.model.localConfigurationPreviews.length === 0 ? (
          <p>{props.t('runtimeConfig.profiles.authoring.noLocalImplementation')}</p>
        ) : props.model.localConfigurationPreviews.map((preview) => (
          <div key={preview.proposal.capabilityContract} className="mt-2 space-y-2 rounded-lg border border-[var(--nimi-border-subtle)] p-3">
            <div className="font-mono font-semibold text-[var(--nimi-text-primary)]">{displayRuntimeConfigCapabilityLabel(preview.proposal.capabilityContract, props.t)}</div>
            <div>{localDecisionCopy(preview.decision, props.t)}</div>
            <div>
              {props.t('runtimeConfig.profiles.authoring.expectedResolution', {
                resolution: expectedResolution(preview.decision),
              })}
            </div>
            <div className="font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">{preview.equivalenceDigest}</div>
            <div>{props.t('runtimeConfig.profiles.authoring.doesNotSelect')}</div>
          </div>
        ))}
      </PreviewSection>

      <PreviewSection collapsible title={props.t('runtimeConfig.profiles.authoring.selectionPreviewTitle')} testId="ai-profile-authoring-selection-preview">
        {props.model.selectionPreviews.map((preview) => (
          <SelectionPreview key={preview.capabilityContract} preview={preview} t={props.t} />
        ))}
      </PreviewSection>
    </div>
  );
}

function ApplyPreviewSection(props: {
  readonly preview: NimiAIProfileApplyPreview;
  readonly ownerLabel: string;
  readonly t: TFunction;
}) {
  const { intentDiff } = props.preview;
  const hasChanges = intentDiff.addedCapabilityContracts.length > 0
    || intentDiff.changedCapabilityContracts.length > 0
    || intentDiff.removedCapabilityContracts.length > 0;
  return (
    <PreviewSection title={props.t('runtimeConfig.profiles.authoring.applyPreviewTitle', { owner: props.ownerLabel })} testId={`ai-profile-authoring-apply-preview:${props.preview.target.kind}`}>
      <div>{props.t(`runtimeConfig.profiles.authoring.${hasChanges ? 'applyChanges' : 'applyUnchanged'}`)}</div>
      <dl className="mt-2 grid gap-1">
        <PreviewFact label={props.t('runtimeConfig.profiles.authoring.added')} value={listOrNone(intentDiff.addedCapabilityContracts.map((contract) => displayRuntimeConfigCapabilityLabel(contract, props.t)), props.t)} />
        <PreviewFact label={props.t('runtimeConfig.profiles.authoring.changed')} value={listOrNone(intentDiff.changedCapabilityContracts.map((contract) => displayRuntimeConfigCapabilityLabel(contract, props.t)), props.t)} />
        <PreviewFact label={props.t('runtimeConfig.profiles.authoring.removed')} value={listOrNone(intentDiff.removedCapabilityContracts.map((contract) => displayRuntimeConfigCapabilityLabel(contract, props.t)), props.t)} />
        <PreviewFact label={props.t('runtimeConfig.profiles.authoring.unchanged')} value={listOrNone(intentDiff.unchangedCapabilityContracts.map((contract) => displayRuntimeConfigCapabilityLabel(contract, props.t)), props.t)} />
      </dl>
      {props.preview.cloudConfigurations.length > 0 ? (
        <div className="mt-2 text-[var(--nimi-status-info)]">
          {props.t('runtimeConfig.profiles.authoring.cloudConfigured', {
            capabilities: props.preview.cloudConfigurations
              .map((selection) => displayRuntimeConfigCapabilityLabel(selection.capabilityContract, props.t))
              .join(', '),
          })}
        </div>
      ) : null}
      <details className="mt-2">
        <summary className="cursor-pointer font-semibold text-[var(--nimi-text-secondary)]">
          {props.t('runtimeConfig.profiles.authoring.beforeAfter')}
        </summary>
        <div className="mt-2 grid gap-2">
          <ReadOnlyJson label={props.t('runtimeConfig.profiles.authoring.before')} value={props.preview.before} />
          <ReadOnlyJson label={props.t('runtimeConfig.profiles.authoring.after')} value={props.preview.after} />
        </div>
      </details>
    </PreviewSection>
  );
}

function SelectionPreview(props: {
  readonly preview: NimiAIProfileSelectionMismatchPreview;
  readonly t: TFunction;
}) {
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-[var(--nimi-border-subtle)] p-3" data-selection-mismatch-fails-closed={props.preview.mismatchFailsClosed}>
      <div className="font-mono font-semibold text-[var(--nimi-text-primary)]">{displayRuntimeConfigCapabilityLabel(props.preview.capabilityContract, props.t)}</div>
      {props.preview.branches.map((branch) => (
        <div key={branch.kind} className="rounded-lg bg-[var(--nimi-surface-card)] p-2.5" data-feature-status={branch.featureSubset.status}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[var(--nimi-text-primary)]">
              {props.t(`runtimeConfig.profiles.authoring.branch.${branch.kind}`)}
            </span>
            <FeatureStatusBadge subset={branch.featureSubset} t={props.t} />
          </div>
          <FeatureSubsetFacts subset={branch.featureSubset} t={props.t} />
          <div className="mt-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
            {'prerequisite' in branch
              ? props.t('runtimeConfig.profiles.authoring.prerequisite', { value: branch.prerequisite })
              : props.t('runtimeConfig.profiles.authoring.currentLoadout', {
                value: branch.loadoutId ?? props.t('runtimeConfig.profiles.authoring.none'),
              })}
          </div>
        </div>
      ))}
    </div>
  );
}

function FeatureStatusBadge(props: { readonly subset: NimiAIProfileFeatureSubsetResult; readonly t: TFunction }) {
  const className = props.subset.status === 'compatible'
    ? 'text-[var(--nimi-status-success)]'
    : props.subset.status === 'feature-mismatch'
      ? 'text-[var(--nimi-status-danger)]'
      : 'text-[var(--nimi-text-muted)]';
  return (
    <span className={`text-[length:var(--nimi-type-caption-size)] font-semibold ${className}`}>
      {props.t(`runtimeConfig.profiles.authoring.featureStatus.${props.subset.status}`)}
    </span>
  );
}

function FeatureSubsetFacts(props: { readonly subset: NimiAIProfileFeatureSubsetResult; readonly t: TFunction }) {
  return (
    <div className="mt-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">
      <div>{props.t('runtimeConfig.profiles.authoring.requiredFeatureList', { value: listOrNone(props.subset.requiredFeatures, props.t) })}</div>
      <div>{props.t('runtimeConfig.profiles.authoring.supportedFeatureList', { value: listOrNone(props.subset.supportedFeatures, props.t) })}</div>
      {props.subset.missingFeatures.length > 0 ? (
        <div className="text-[var(--nimi-status-danger)]">
          {props.t('runtimeConfig.profiles.authoring.missingFeatureList', { value: props.subset.missingFeatures.join(', ') })}
        </div>
      ) : null}
    </div>
  );
}

function AuthoringOperationFeedback(props: {
  readonly state: RuntimeConfigAIProfileAuthoringState;
  readonly t: TFunction;
}) {
  if (props.state.operation === 'editing') return null;
  if (props.state.operation === 'imported') {
    return (
      <div data-testid="ai-profile-authoring-import-success">
        <InlineAlert tone="success">{props.t('runtimeConfig.profiles.authoring.importSuccess')}</InlineAlert>
      </div>
    );
  }
  if (props.state.operation === 'export-started') {
    return <InlineAlert tone="info">{props.t('runtimeConfig.profiles.authoring.exportStarted')}</InlineAlert>;
  }
  return (
    <div data-testid="ai-profile-authoring-operation-error">
      <InlineAlert tone="danger">
        {props.t(props.state.operationSource === 'import'
          ? 'runtimeConfig.profiles.authoring.importFailed'
          : 'runtimeConfig.profiles.authoring.exportFailed')}
      </InlineAlert>
      <TechnicalDetails detail={props.state.technicalError} t={props.t} />
    </div>
  );
}

function PreviewSection(props: {
  readonly title: string;
  readonly testId: string;
  readonly collapsible?: boolean;
  readonly children: ReactNode;
}) {
  if (props.collapsible) {
    return (
      <details className="rounded-xl border border-[var(--nimi-border-subtle)] p-3 text-xs leading-relaxed text-[var(--nimi-text-secondary)]" data-testid={props.testId}>
        <summary className="cursor-pointer rounded-sm font-semibold text-[var(--nimi-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]">
          {props.title}
        </summary>
        <div className="mt-3">{props.children}</div>
      </details>
    );
  }
  return (
    <section className="rounded-xl border border-[var(--nimi-border-subtle)] p-3 text-xs leading-relaxed text-[var(--nimi-text-secondary)]" data-testid={props.testId}>
      <h5 className="text-xs font-semibold text-[var(--nimi-text-primary)]">{props.title}</h5>
      <div className="mt-2">{props.children}</div>
    </section>
  );
}

function PreviewFact(props: { readonly label: string; readonly value: string }) {
  return (
    <div className="grid grid-cols-[minmax(7rem,0.7fr)_minmax(0,1fr)] gap-2">
      <dt className="font-medium text-[var(--nimi-text-secondary)]">{props.label}</dt>
      <dd className="m-0 break-words text-[var(--nimi-text-primary)]">{props.value}</dd>
    </div>
  );
}

function ReadOnlyJson(props: { readonly label: string; readonly value: unknown }) {
  return (
    <div>
      <div className="mb-1 text-[length:var(--nimi-type-caption-size)] font-semibold text-[var(--nimi-text-secondary)]">{props.label}</div>
      <ScrollShell className="max-h-48 rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] p-2">
        <pre className="whitespace-pre-wrap break-words font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">
          {JSON.stringify(props.value, null, 2)}
        </pre>
      </ScrollShell>
    </div>
  );
}

function TechnicalDetails(props: { readonly detail: string; readonly t: TFunction }) {
  if (!props.detail) return null;
  return (
    <details className="mt-2 rounded-xl border border-[var(--nimi-border-subtle)] p-3 text-xs text-[var(--nimi-text-secondary)]">
      <summary className="cursor-pointer font-semibold">
        {props.t('runtimeConfig.profiles.technicalDetails')}
      </summary>
      <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-[length:var(--nimi-type-caption-size)]">{props.detail}</pre>
    </details>
  );
}

function AuthoringTextField(props: {
  readonly label: string;
  readonly hint?: string;
  readonly value: string;
  readonly field: string;
  readonly type?: 'text' | 'number';
  readonly placeholder?: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="space-y-1.5 text-xs font-medium text-[var(--nimi-text-secondary)]">
      <span>{props.label}</span>
      <TextField
        type={props.type ?? 'text'}
        value={props.value}
        placeholder={props.placeholder}
        data-authoring-field={props.field}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
      {props.hint ? <span className="block font-normal text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">{props.hint}</span> : null}
    </label>
  );
}

function AuthoringTextArea(props: {
  readonly label: string;
  readonly hint?: string;
  readonly value: string;
  readonly field: string;
  readonly rows: number;
  readonly placeholder?: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="space-y-1.5 text-xs font-medium text-[var(--nimi-text-secondary)]">
      <span>{props.label}</span>
      <textarea
        rows={props.rows}
        value={props.value}
        placeholder={props.placeholder}
        spellCheck={false}
        data-authoring-field={props.field}
        onChange={(event) => props.onChange(event.currentTarget.value)}
        className={`w-full rounded-xl border border-[var(--nimi-field-border)] bg-[var(--nimi-field-bg)] p-3 font-mono text-xs text-[var(--nimi-text-primary)] transition-[border-color,box-shadow] duration-[var(--nimi-motion-fast)] ${FIELD_FOCUS_CLASS_NAME}`}
      />
      {props.hint ? <span className="block font-normal text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-muted)]">{props.hint}</span> : null}
    </label>
  );
}

function AuthoringSelect(props: {
  readonly label: string;
  readonly placeholder?: string;
  readonly value: string;
  readonly field: string;
  readonly onChange: (value: string) => void;
  readonly options: SelectFieldOption[];
}) {
  return (
    <label className="block space-y-1.5 text-xs font-medium text-[var(--nimi-text-secondary)]">
      <span>{props.label}</span>
      <SelectField
        value={props.value}
        placeholder={props.placeholder}
        data-testid={`authoring-field-${props.field}`}
        onValueChange={props.onChange}
        options={props.options}
        selectClassName="min-h-10 rounded-xl px-3 text-sm"
      />
    </label>
  );
}

function ReadOnlyAuthoringField(props: { readonly label: string; readonly value: string }) {
  return (
    <div className="space-y-1 text-xs text-[var(--nimi-text-secondary)]">
      <div className="font-medium">{props.label}</div>
      <div className="break-all rounded-lg border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] px-2.5 py-2 font-mono text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-primary)]">{props.value}</div>
    </div>
  );
}

function expectedResolution(decision: NimiAIProfileLocalConfigurationDecision): string {
  if (decision.kind === 'add-new') return decision.expectedRequirementResolution;
  if (decision.kind === 'reuse-equivalent') return decision.expectedRequirementResolution;
  return decision.updateExpectedRequirementResolution;
}

function localDecisionCopy(
  decision: NimiAIProfileLocalConfigurationDecision,
  t: TFunction,
): string {
  if (decision.kind === 'add-new') {
    return t('runtimeConfig.profiles.authoring.decisionAdd');
  }
  if (decision.kind === 'reuse-equivalent') {
    return t('runtimeConfig.profiles.authoring.decisionReuse', {
      ids: decision.matches.map((match) => match.loadoutId).join(', '),
    });
  }
  return t('runtimeConfig.profiles.authoring.decisionChoose', {
    ids: decision.updateCandidateLoadoutIds.join(', '),
  });
}

function yesNo(value: boolean, t: TFunction): string {
  return t(value ? 'runtimeConfig.profiles.authoring.yes' : 'runtimeConfig.profiles.authoring.no');
}

function listOrNone(values: readonly string[], t: TFunction): string {
  return values.length > 0 ? values.join(', ') : t('runtimeConfig.profiles.authoring.none');
}

async function readOptionalAIConfig<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (extractNimiErrorFields(error).reasonCode === 'AI_CONFIG_NOT_FOUND') return null;
    throw error;
  }
}

function downloadPortableProfile(source: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([source], { type: 'application/json' }));
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

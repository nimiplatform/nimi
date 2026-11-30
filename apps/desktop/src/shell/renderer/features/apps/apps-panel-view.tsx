import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { HomeAppSection, HomeDestination, HomeNavigation } from '../../app-shell/providers/home-navigation.js';
import {
  storefrontImage as sfStorefrontImage,
  type StorefrontCard,
  type StorefrontFilters,
} from '@nimiplatform/storefront-ui/core';
import { appName as sfAppName } from '@nimiplatform/storefront-ui';
import { invokeChecked } from '../../bridge/runtime-bridge/invoke.js';
import { AppsAttentionSection } from './apps-attention-section.js';
import { BundledZhiyuEntry } from './bundled-zhiyu-entry.js';
import { AppsActionErrorAlert } from './apps-action-error.js';
import type { AppsActionError } from './apps-panel-controller.js';
import type { NimiAIConfigOverwriteResult } from '@nimiplatform/kit/core/sdk-contract';
import {
  Box,
  Check,
  Code2,
  Download,
  Info,
  ListFilter,
  LoaderCircle,
  MoreHorizontal,
  PackageCheck,
  Plus,
  SearchX,
} from 'lucide-react';
import {
  ActionMenu,
  Button,
  EmptyState,
  IconButton,
  InlineAlert,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  SearchField,
  Surface,
  Tooltip,
  type NimiMenuItem,
} from '@nimiplatform/kit/ui';
import { DesktopModuleSidebar, type DesktopModuleSidebarHandle } from '../../components/desktop-module-sidebar.js';
import {
  appsActionsLocked,
  hasAvailableCatalogUpdate,
  pendingActionForApp,
  pendingActionForEntry,
  type AppCardActionId,
  type AppsPendingAction,
} from './apps-card-actions.js';
import {
  appRunTransition,
  appRunVisualState,
  entryNeedsAttention,
  sortAppsEntries,
} from './apps-card-fields.js';
import { AppArtworkIcon } from './apps-card-visuals.js';
import { resolveEntryLocalizedName } from './apps-storefront.js';
import { AppListRow } from './apps-list-row.js';
import { AppsDetailView } from './apps-detail-view.js';
import { AppsDiscoveryGrid } from './apps-storefront-cards.js';
import { AppsInstallConfirmationDialog } from './apps-install-confirmation.js';
import type { AppsInstallIntentSnapshot } from './apps-install-intent.js';
import { useAppEntryMenu } from './apps-entry-menu.js';
import {
  appIconUrlsForEntries,
  filterAppGroups,
  filterAppGroupsByState,
  groupAppsEntries,
  hideBlockedDiscoveryEntries,
  isGroupInstalled,
  reconcileAppGroups,
  siblingSourceEntries,
  sortAppGroups,
  splitRailGroups,
  type AppsRailFilterId,
  type DesktopAppGroup,
} from './apps-entry-groups.js';
import type {
  DesktopAppsCatalogProjection,
  DesktopAppsEntry,
  DesktopAppsPanelProjection,
  DesktopAppsProjectionSource,
} from './apps-panel-projection.js';
import {
  markAppUpdateAutoPrompted,
  planAppUpdateAutoPrompt,
  subscribeAppUpdatePreferences,
} from './apps-update-preferences.js';
import type { AppPackageJob } from '@nimiplatform/sdk/runtime/wire-types';
import type { AppsDownloadsContextValue } from './apps-downloads-context.js';
import { AppsDownloadsView, failedDownloadNeedsAttention, isAppDownloadJob } from './apps-downloads-view.js';
import { packageJobIsTerminal } from './apps-downloads-observer.js';
import {
  AppsUnifiedCoverWall,
  AppsUnifiedPublicDetail,
  type UnifiedDirectoryState,
} from './store/apps-store-view.js';
import { AppsUnifiedRail } from './store/apps-unified-rail.js';
import { BUNDLED_ZHIYU_APP_ID } from './apps-unified-model.js';

const zhiyuBundledIcon = new URL('../../../../../../zhiyu/src/shell/assets/app-icon.png', import.meta.url).href;
const UNIFIED_CONTINUE_LIMIT = 4;

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-001a

export interface AppsPanelViewProps {
  readonly unifiedDirectory?: UnifiedDirectoryState;
  readonly recentWeb?: { readonly products: readonly StorefrontCard[]; readonly open: (url: string) => void };
  readonly selectedProductSlug?: string | null;
  readonly destination?: HomeDestination;
  readonly navigation?: HomeNavigation;
  readonly onRefreshInstallCatalog?: () => Promise<void>;
  readonly hostTarget?: string | null;
  readonly onOpenExternal?: (url: string) => Promise<void>;
  readonly onOpenBundledZhiyu?: () => Promise<void>;
  readonly genreFilter?: string;
  readonly carrierFilter?: StorefrontFilters['carrier'];
  readonly onGenreChange?: (genre: string | undefined) => void;
  readonly onCarrierChange?: (carrier: StorefrontFilters['carrier']) => void;
  readonly onResetCatalogFilters?: () => void;
  readonly onSelectProductSlug?: (slug: string) => void;
  readonly downloadsOnly?: boolean;
  readonly downloads?: AppsDownloadsContextValue;
  readonly onViewDownloadApp?: (job: AppPackageJob) => void;
  readonly onRetryDownload?: (job: AppPackageJob) => void;
  readonly projection: DesktopAppsPanelProjection | null;
  readonly searchQuery: string;
  readonly onSearchChange: (query: string) => void;
  readonly selectedEntryKey: string | null;
  readonly requestedDetailSection: HomeAppSection | null;
  readonly navigationEntryKey: string;
  readonly onCardAction: (entryKey: string, action: AppCardActionId) => void;
  readonly onBack: () => void;
  readonly onOpenDeveloperMode: () => void;
  readonly onImportLocal: () => void;
  readonly onRetry: () => void;
  readonly onAIConfigChanged: (entryKey: string, result: NimiAIConfigOverwriteResult) => void;
  readonly actionError: AppsActionError | null;
  readonly sourceChoiceNotice?: string | null;
  readonly pendingActions: readonly AppsPendingAction[];
  readonly installConfirmation: AppsInstallIntentSnapshot | null;
  readonly onConfirmInstall: () => void;
  readonly onCancelInstall: () => void;
  readonly readPackageInfo?: DesktopAppsProjectionSource['readPackageInfo'];
}

const FILTER_IDS: readonly AppsRailFilterId[] = ['all', 'installed', 'running', 'updates', 'attention'];
const FILTER_LABEL_KEYS: Readonly<Record<AppsRailFilterId, string>> = {
  all: 'Apps.library.filterAll',
  installed: 'Apps.library.filterInstalled',
  running: 'Apps.library.filterRunning',
  updates: 'Apps.library.filterUpdates',
  attention: 'Apps.library.filterAttention',
};

/** The home 最近活跃 section stays a quick-launch subset, not a second list. */
const RECENT_GROUPS_LIMIT = 6;

export function AppsPanelView({
  unifiedDirectory,
  recentWeb,
  selectedProductSlug = null,
  destination,
  navigation,
  onRefreshInstallCatalog,
  hostTarget,
  onOpenExternal,
  onOpenBundledZhiyu,
  genreFilter,
  carrierFilter,
  onGenreChange,
  onCarrierChange,
  onResetCatalogFilters,
  onSelectProductSlug,
  downloadsOnly = false,
  downloads,
  onViewDownloadApp,
  onRetryDownload,
  projection,
  searchQuery,
  onSearchChange,
  selectedEntryKey,
  requestedDetailSection,
  navigationEntryKey,
  onCardAction,
  onBack,
  onOpenDeveloperMode,
  onImportLocal,
  onRetry,
  onAIConfigChanged,
  actionError,
  sourceChoiceNotice,
  pendingActions,
  installConfirmation,
  onConfirmInstall,
  onCancelInstall,
  readPackageInfo,
}: AppsPanelViewProps): ReactElement {
  const { t } = useTranslation();
  const [filterId, setFilterId] = useState<AppsRailFilterId>('all');
  const [localGenre, setLocalGenre] = useState<string | undefined>(undefined);
  const [localCarrier, setLocalCarrier] = useState<StorefrontFilters['carrier']>(undefined);
  const railSearchRef = useRef<HTMLInputElement>(null);
  const railRef = useRef<DesktopModuleSidebarHandle>(null);

  const effectiveGenre = onGenreChange ? genreFilter : localGenre;
  const effectiveCarrier = onCarrierChange ? carrierFilter : localCarrier;
  const setGenre = (next: string | undefined) => (onGenreChange ? onGenreChange(next) : setLocalGenre(next));
  const setCarrier = (next: StorefrontFilters['carrier']) => (onCarrierChange ? onCarrierChange(next) : setLocalCarrier(next));
  const openBundledZhiyu = () => {
    if (onOpenBundledZhiyu) {
      void onOpenBundledZhiyu().catch(() => undefined);
      return;
    }
    void invokeChecked('bundled_zhiyu_open', {}, (value) => value).catch(() => undefined);
  };

  const loadedEntries = projection?.status === 'loaded' ? projection.entries : [];
  // Ordinary discovery lists hide Catalog-only rows blocked by current policy;
  // the projection keeps them so detail and installed joins stay exact.
  const discoveryEntries = useMemo(() => hideBlockedDiscoveryEntries(loadedEntries), [loadedEntries]);
  // Group-level structural sharing: quiet polls keep group identity so the
  // memoized rail rows skip re-rendering.
  const reconciledGroupsRef = useRef<readonly DesktopAppGroup[]>([]);
  const groups = useMemo(() => {
    const next = reconcileAppGroups(reconciledGroupsRef.current, groupAppsEntries(discoveryEntries));
    reconciledGroupsRef.current = next;
    return next;
  }, [discoveryEntries]);
  // Stable per-entry dispatchers keep memoized rows referentially quiet even
  // though `onCardAction` itself is re-created around each new projection.
  const onCardActionRef = useRef(onCardAction);
  onCardActionRef.current = onCardAction;
  const actionDispatchersRef = useRef(new Map<string, (action: AppCardActionId) => void>());
  const actionDispatcherFor = (entryKey: string): ((action: AppCardActionId) => void) => {
    let dispatcher = actionDispatchersRef.current.get(entryKey);
    if (!dispatcher) {
      dispatcher = (action) => onCardActionRef.current(entryKey, action);
      actionDispatchersRef.current.set(entryKey, dispatcher);
    }
    return dispatcher;
  };
  const searching = searchQuery.trim() !== '';
  const filtering = filterId !== 'all';
  const sortedGroups = useMemo(
    () => sortAppGroups(filterAppGroupsByState(filterAppGroups(groups, searchQuery), filterId), 'updated'),
    [groups, searchQuery, filterId],
  );
  // Steam-style rail: Running on top, then Installed/local-dev apps bright,
  // then muted uninstalled Catalog apps below; searching or filtering
  // collapses sections into a single flat result set (still installed-first).
  const flatRailMode = searching || filtering;
  const { running: runningGroups, installed: installedGroups, catalog: catalogGroups, flat: flatRestGroups } = useMemo(
    () => (flatRailMode
      ? {
          running: [] as readonly DesktopAppGroup[],
          installed: [] as readonly DesktopAppGroup[],
          catalog: [] as readonly DesktopAppGroup[],
          flat: sortedGroups,
        }
      : { ...splitRailGroups(sortedGroups), flat: [] as readonly DesktopAppGroup[] }),
    [flatRailMode, sortedGroups],
  );
  const attentionEntries = useMemo(
    () => sortAppsEntries(discoveryEntries.filter(entryNeedsAttention), 'updated'),
    [discoveryEntries],
  );
  const updateEntries = useMemo(
    () => sortAppsEntries(discoveryEntries.filter(hasAvailableCatalogUpdate), 'updated'),
    [discoveryEntries],
  );
  const recentGroups = useMemo(
    () => sortAppGroups(groups.filter((group) => isGroupInstalled(group) || group.active), 'activity').slice(0, RECENT_GROUPS_LIMIT),
    [groups],
  );
  const selectedEntry = loadedEntries.find(
    (entry) => entry.identity.entryKey === selectedEntryKey,
  ) ?? null;
  const detailMode = selectedEntry !== null;
  const sourceEntries = useMemo(
    () => (selectedEntry ? siblingSourceEntries(loadedEntries, selectedEntry) : []),
    [loadedEntries, selectedEntry],
  );

  useEffect(() => {
    const focusAppsSearch = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLocaleLowerCase() !== 'f') return;
      if (!railRef.current) return;
      event.preventDefault();
      railRef.current.focusSearch();
    };
    window.addEventListener('keydown', focusAppsSearch);
    return () => window.removeEventListener('keydown', focusAppsSearch);
  }, []);

  // Per-app 自动更新 policy: start the standard update flow once per newly
  // available Registry version; the install confirmation still gates install.
  const [updatePreferenceRevision, setUpdatePreferenceRevision] = useState(0);
  useEffect(
    () => subscribeAppUpdatePreferences(() => setUpdatePreferenceRevision((value) => value + 1)),
    [],
  );
  useEffect(() => {
    if (projection?.status !== 'loaded' || pendingActions.length > 0 || installConfirmation) return;
    const candidate = planAppUpdateAutoPrompt(projection.entries);
    if (!candidate) return;
    try {
      markAppUpdateAutoPrompted(candidate.appId, candidate.version);
    } catch {
      // Without persistence the prompt record cannot be kept; fail closed
      // instead of re-prompting on every poll.
      return;
    }
    onCardActionRef.current(candidate.entryKey, 'update');
  }, [pendingActions, installConfirmation, projection, updatePreferenceRevision]);

  const filterMenuItems: NimiMenuItem[] = FILTER_IDS.map((id) => ({
    id,
    label: unifiedDirectory && id === 'installed' ? t('Apps.unified.readyToOpen') : t(FILTER_LABEL_KEYS[id]),
    trailingIcon: id === filterId ? <Check className="h-4 w-4" aria-hidden="true" /> : undefined,
    onSelect: () => setFilterId(id),
  }));

  const resetAllFilters = () => {
    setFilterId('all');
    if (onResetCatalogFilters) {
      onResetCatalogFilters();
      return;
    }
    onSearchChange('');
    setGenre(undefined);
    setCarrier(undefined);
  };

  const publicDetailMode = Boolean(
    !downloadsOnly
    && selectedProductSlug
    && unifiedDirectory
    && destination
    && navigation
    && onRefreshInstallCatalog,
  );

  return (
    <div className={`desktop-module-workspace${downloadsOnly ? ' px-3 pb-3 pt-2' : ''}`}>
      {!downloadsOnly ? (
        unifiedDirectory ? (
          <AppsUnifiedRail
            directory={unifiedDirectory}
            projection={projection}
            loadedEntries={loadedEntries}
            pendingActions={pendingActions}
            selectedProductSlug={selectedProductSlug}
            selectedEntryKey={selectedEntryKey}
            searchQuery={searchQuery}
            onSearchChange={onSearchChange}
            genreFilter={effectiveGenre}
            onGenreChange={setGenre}
            filterId={filterId}
            onToggleReadyOnly={() => setFilterId((current) => (current === 'installed' ? 'all' : 'installed'))}
            onResetFilters={resetAllFilters}
            filterMenuItems={filterMenuItems}
            searchInputRef={railSearchRef}
            sidebarRef={railRef}
            hostTarget={hostTarget}
            onGoHome={onBack}
            onSelectProductSlug={(slug) => {
              if (onSelectProductSlug) onSelectProductSlug(slug);
              else if (navigation) {
                void navigation.push({
                  id: 'apps',
                  appSlug: slug,
                  ...(destination?.appsGenre ? { appsGenre: destination.appsGenre } : {}),
                  ...(destination?.appsCarrier ? { appsCarrier: destination.appsCarrier } : {}),
                  ...(destination?.appsSearch ? { appsSearch: destination.appsSearch } : {}),
                });
              }
            }}
            onOpenLocalEntry={(entryKey) => onCardAction(entryKey, 'details')}
            onOpenBundledZhiyu={openBundledZhiyu}
            onRetry={onRetry}
            onKeyDown={handleRailKeyDown}
            downloadsFooter={downloads ? <RailDownloadsEntry downloads={downloads} onLeaveDownloads={onBack} /> : null}
          />
        ) : (
          <AppsRail
            projection={projection}
            groupsCount={groups.length}
            flatMode={flatRailMode}
            runningGroups={runningGroups}
            installedGroups={installedGroups}
            catalogGroups={catalogGroups}
            flatRestGroups={flatRestGroups}
            selectedEntryKey={selectedEntryKey}
            searchQuery={searchQuery}
            onSearchChange={onSearchChange}
            onClearSearch={() => onSearchChange('')}
            onResetFilters={() => {
              onSearchChange('');
              setFilterId('all');
            }}
            onToggleInstalledOnly={() => setFilterId((current) => (current === 'installed' ? 'all' : 'installed'))}
            searchInputRef={railSearchRef}
            sidebarRef={railRef}
            filterId={filterId}
            filterMenuItems={filterMenuItems}
            downloads={downloads}
            pendingActions={pendingActions}
            actionDispatcherFor={actionDispatcherFor}
            onLeaveDownloads={onBack}
            onRetry={onRetry}
          />
        )
      ) : null}

      <Surface
        as="main"
        tone="panel"
        material="glass-regular"
        padding="none"
        className="desktop-module-panel flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden border-[var(--nimi-border-subtle)] shadow-[var(--nimi-elevation-base)]"
      >
        {downloadsOnly && downloads && onViewDownloadApp && onRetryDownload ? (
          <AppsDownloadsView downloads={downloads} entries={loadedEntries} onViewApp={onViewDownloadApp} onRetry={onRetryDownload} />
        ) : publicDetailMode && unifiedDirectory && selectedProductSlug && destination && navigation && onRefreshInstallCatalog ? (
          <AppsUnifiedPublicDetail
            api={unifiedDirectory.api}
            slug={selectedProductSlug}
            destination={destination}
            navigation={navigation}
            entries={loadedEntries}
            pending={pendingActions}
            act={onCardAction}
            refresh={onRefreshInstallCatalog}
            actionFeedback={actionError ? <AppsActionErrorAlert error={actionError} /> : null}
            hostTarget={hostTarget}
            onOpenExternal={onOpenExternal}
            onOpenBundledZhiyu={onOpenBundledZhiyu}
            onBack={onBack}
          />
        ) : detailMode ? (
          <>
            {projection?.status === 'loaded' && projection.runtimeError ? (
              <div className="shrink-0 px-5 pt-4 sm:px-7">
                <AppsActionErrorAlert testId="apps-runtime-error" error={{ message: t('Apps.lifecycleReadFailed'), detail: projection.runtimeError }} />
              </div>
            ) : null}
            <AppsDetailView
              entry={selectedEntry}
              catalogUpdatedAtUnixMs={projection?.status === 'loaded' ? projection.catalogUpdatedAtUnixMs ?? null : null}
              catalogRefreshInProgress={projection?.status === 'loaded' ? Boolean(projection.catalogRefreshInProgress) : false}
              iconUrl={groups.find((group) => group.appId === selectedEntry.identity.appId)?.iconUrl ?? selectedEntry.iconUrl}
              sourceEntries={sourceEntries}
              requestedSection={requestedDetailSection}
              navigationEntryKey={navigationEntryKey}
              onBack={onBack}
              onOpenEntry={(entryKey) => onCardAction(entryKey, 'details')}
              onRemoveSource={(entryKey) => onCardAction(entryKey, 'remove')}
              onAction={(action) => onCardAction(selectedEntry.identity.entryKey, action)}
              activeAction={pendingActionForEntry(pendingActions, selectedEntry.identity.entryKey)}
              actionsDisabled={appsActionsLocked(pendingActions, selectedEntry.identity.appId)}
              actionError={actionError}
              onAIConfigChanged={(result) => onAIConfigChanged(selectedEntry.identity.entryKey, result)}
              readPackageInfo={readPackageInfo}
            />
          </>
        ) : (
          <AppsHome
            unifiedDirectory={unifiedDirectory}
            loadedEntries={loadedEntries}
            downloads={downloads}
            searchQuery={searchQuery}
            genreFilter={effectiveGenre}
            carrierFilter={effectiveCarrier}
            readyOnly={filterId === 'installed'}
            hostTarget={hostTarget}
            onGenreChange={setGenre}
            onCarrierChange={setCarrier}
            onClearFilters={resetAllFilters}
            onOpenProduct={(product) => {
              if (onSelectProductSlug) onSelectProductSlug(product.slug);
              else if (navigation) {
                void navigation.push({
                  id: 'apps',
                  appSlug: product.slug,
                  ...(destination?.appsGenre ? { appsGenre: destination.appsGenre } : {}),
                  ...(destination?.appsCarrier ? { appsCarrier: destination.appsCarrier } : {}),
                  ...(destination?.appsSearch ? { appsSearch: destination.appsSearch } : {}),
                });
              }
            }}
            onOpenBundledZhiyu={openBundledZhiyu}
            projection={projection}
            recentWeb={recentWeb}
            groups={groups}
            attentionEntries={attentionEntries}
            updateEntries={updateEntries}
            recentGroups={recentGroups}
            pendingActions={pendingActions}
            actionDispatcherFor={actionDispatcherFor}
            onRetry={onRetry}
            onOpenDeveloperMode={onOpenDeveloperMode}
            onImportLocal={onImportLocal}
            onFocusRailSearch={() => railRef.current?.focusSearch()}
            actionError={actionError}
            sourceChoiceNotice={sourceChoiceNotice}
          />
        )}
      </Surface>
      <AppsInstallConfirmationDialog
        intent={installConfirmation}
        pending={pendingActions.some((item) => item.action === 'install')}
        onConfirm={onConfirmInstall}
        onClose={onCancelInstall}
      />
    </div>
  );
}

function AppsRail({
  projection,
  groupsCount,
  flatMode,
  runningGroups,
  installedGroups,
  catalogGroups,
  flatRestGroups,
  selectedEntryKey,
  searchQuery,
  onSearchChange,
  onClearSearch,
  onResetFilters,
  onToggleInstalledOnly,
  searchInputRef,
  sidebarRef,
  filterId,
  filterMenuItems,
  downloads,
  pendingActions,
  actionDispatcherFor,
  onLeaveDownloads,
  onRetry,
}: {
  readonly projection: DesktopAppsPanelProjection | null;
  readonly groupsCount: number;
  readonly flatMode: boolean;
  readonly runningGroups: readonly DesktopAppGroup[];
  readonly installedGroups: readonly DesktopAppGroup[];
  readonly catalogGroups: readonly DesktopAppGroup[];
  readonly flatRestGroups: readonly DesktopAppGroup[];
  readonly selectedEntryKey: string | null;
  readonly searchQuery: string;
  readonly onSearchChange: (value: string) => void;
  readonly onClearSearch: () => void;
  readonly onResetFilters: () => void;
  readonly onToggleInstalledOnly: () => void;
  readonly searchInputRef: React.RefObject<HTMLInputElement | null>;
  readonly sidebarRef: React.Ref<DesktopModuleSidebarHandle>;
  readonly filterId: AppsRailFilterId;
  readonly filterMenuItems: NimiMenuItem[];
  readonly downloads?: AppsDownloadsContextValue;
  readonly pendingActions: readonly AppsPendingAction[];
  readonly actionDispatcherFor: (entryKey: string) => (action: AppCardActionId) => void;
  readonly onLeaveDownloads: () => void;
  readonly onRetry: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const installedOnly = filterId === 'installed';
  const searching = searchQuery.trim() !== '';
  const flatGroups = useMemo(
    () => (flatMode ? flatRestGroups : [...runningGroups, ...installedGroups, ...catalogGroups]),
    [flatMode, flatRestGroups, runningGroups, installedGroups, catalogGroups],
  );
  const selectedGroupVisible = flatGroups.some((group) => (
    group.entries.some((entry) => entry.identity.entryKey === selectedEntryKey)
  ));
  const tabbableEntryKey = selectedGroupVisible ? selectedEntryKey : flatGroups[0]?.primary.identity.entryKey ?? null;
  const renderRow = (group: DesktopAppGroup) => (
    <RailGroupRow
      key={group.appId}
      group={group}
      active={group.entries.some((entry) => entry.identity.entryKey === selectedEntryKey)}
      tabIndex={group.entries.some((entry) => entry.identity.entryKey === tabbableEntryKey) ? 0 : -1}
      activeAction={pendingActionForApp(pendingActions, group.appId)}
      actionsDisabled={appsActionsLocked(pendingActions, group.appId)}
      onAction={actionDispatcherFor(group.primary.identity.entryKey)}
      onKeyDown={handleRailKeyDown}
    />
  );
  return (
    <DesktopModuleSidebar ref={sidebarRef} searchInputRef={searchInputRef} label={t('Navigation.apps')} selectionKey={selectedEntryKey} data-testid="apps-sidebar">
      <div className="desktop-sidebar__header flex min-w-0 items-center justify-between gap-2">
        <h2 className="desktop-sidebar__title shrink-0 font-semibold text-[var(--nimi-text-primary)]">
          {t('Navigation.apps', { defaultValue: 'Apps' })}
        </h2>
        <p className="min-w-0 text-right text-xs leading-4 text-[var(--nimi-text-secondary)]">
          {projection?.status === 'loaded'
            ? t('Apps.inventoryCount', { count: groupsCount })
            : t('Apps.sidebar.subtitle')}
        </p>
      </div>

      <div className="desktop-sidebar__search flex items-center" data-testid="apps-sidebar-search">
        <SearchField
          ref={searchInputRef}
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClearSearch();
          }}
          onClear={onClearSearch}
          clearLabel={t('Apps.sidebar.clearSearch')}
          clearButtonTestId="apps-search-clear"
          placeholder={t('Apps.sidebar.searchPlaceholder')}
          aria-label={t('Apps.sidebar.searchLabel')}
          className="min-w-0 flex-1"
        />
        <Tooltip content={t('Apps.library.filterInstalledTooltip')} placement="bottom">
          <IconButton
            data-testid="apps-filter-installed-toggle"
            icon={<PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />}
            tone={installedOnly ? 'primary' : 'ghost'}
            active={installedOnly}
            size="sm"
            aria-label={t('Apps.library.filterInstalled')}
            aria-pressed={installedOnly}
            onClick={onToggleInstalledOnly}
            className="desktop-sidebar__icon-action shrink-0"
          />
        </Tooltip>
        <Popover>
          <Tooltip content={`${t('Apps.library.filterLabel')} · ${t(FILTER_LABEL_KEYS[filterId])}`} placement="bottom">
            <PopoverTrigger asChild>
              <IconButton
                data-testid="apps-filter-menu"
                icon={<ListFilter className="h-3.5 w-3.5" aria-hidden="true" />}
                tone="ghost"
                size="sm"
                aria-label={`${t('Apps.library.filterLabel')} · ${t(FILTER_LABEL_KEYS[filterId])}`}
                className="desktop-sidebar__icon-action shrink-0"
              />
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent align="end" sideOffset={6} className="p-1">
            <ActionMenu items={filterMenuItems} ariaLabel={t('Apps.library.filterLabel')} />
          </PopoverContent>
        </Popover>
      </div>

      <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block" contentClassName="desktop-sidebar__body">
        {projection === null ? (
          <div className="space-y-1.5 px-1 py-2" aria-label={t('Apps.loading')}>
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="h-8 animate-pulse motion-reduce:animate-none rounded-lg bg-[color-mix(in_srgb,var(--nimi-surface-active)_64%,transparent)]" />
            ))}
          </div>
        ) : projection.status === 'error' ? (
          <div className="px-2 py-4">
            <p role="alert" className="break-words text-xs leading-5 text-[var(--nimi-status-danger)]">
              {t('Apps.error', { detail: projection.detail })}
            </p>
            <Button data-testid="apps-retry-projection" tone="secondary" size="sm" className="mt-3" onClick={onRetry}>
              {t('Developer.developerModeRetry')}
            </Button>
          </div>
        ) : projection.entries.length === 0 ? (
          <p className="px-2 py-4 text-xs leading-5 text-[color:var(--nimi-text-muted)]">
            {t('Apps.sidebar.emptyHint')}
          </p>
        ) : flatGroups.length === 0 ? (
          <div className="px-2 py-6 text-center">
            <SearchX className="mx-auto h-5 w-5 text-[var(--nimi-text-muted)]" aria-hidden="true" />
            <p className="mt-2 text-xs leading-5 text-[color:var(--nimi-text-muted)]">{t('Apps.sidebar.noResultsDescription')}</p>
            <Button data-testid="apps-rail-reset-filters" tone="ghost" size="sm" className="mt-2" onClick={onResetFilters}>
              {t(searching ? 'Apps.sidebar.clearSearch' : 'Apps.library.clearFilters')}
            </Button>
          </div>
        ) : (
          <div className="desktop-sidebar__groups" data-app-rail-list>
            {flatMode ? (
              <div className="desktop-sidebar__items">
                {flatRestGroups.map(renderRow)}
              </div>
            ) : (
              <>
                {runningGroups.length > 0 ? (
                  <section data-testid="apps-rail-running-section" aria-label={t('Apps.rail.runningSection')} className="desktop-sidebar__items">
                    <h2 className="desktop-sidebar__section-label">
                      {t('Apps.rail.runningSection')}
                    </h2>
                    <div className="desktop-sidebar__items">
                      {runningGroups.map(renderRow)}
                    </div>
                  </section>
                ) : null}
                {installedGroups.length > 0 ? (
                  <section data-testid="apps-rail-installed-section" aria-label={t('Apps.rail.installedSection')} className="desktop-sidebar__items">
                    {catalogGroups.length > 0 || runningGroups.length > 0 ? (
                      <h2 className="desktop-sidebar__section-label">
                        {t('Apps.rail.installedSection')}
                      </h2>
                    ) : null}
                    <div className="desktop-sidebar__items">
                      {installedGroups.map(renderRow)}
                    </div>
                  </section>
                ) : null}
                {catalogGroups.length > 0 ? (
                  <section data-testid="apps-rail-catalog-section" aria-label={t('Apps.rail.catalogSection')} className="desktop-sidebar__items">
                    <h2 className="desktop-sidebar__section-label">
                      {t('Apps.rail.catalogSection')}
                    </h2>
                    <div className="desktop-sidebar__items">
                      {catalogGroups.map(renderRow)}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </div>
        )}
      </ScrollArea>

      {downloads ? <RailDownloadsEntry downloads={downloads} onLeaveDownloads={onLeaveDownloads} /> : null}
    </DesktopModuleSidebar>
  );
}

function RailDownloadsEntry({
  downloads,
  onLeaveDownloads,
}: {
  readonly downloads: AppsDownloadsContextValue;
  readonly onLeaveDownloads: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const appJobs = downloads.jobs.filter(isAppDownloadJob);
  const activeCount = appJobs.filter((job) => !packageJobIsTerminal(job)).length;
  const failedCount = appJobs.filter((job) => failedDownloadNeedsAttention(job, appJobs)).length;
  const active = downloads.view === 'downloads';
  return (
    <div className="desktop-sidebar__footer border-t border-[var(--nimi-border-subtle)]">
      <button
        type="button"
        data-testid="apps-downloads-entry"
        aria-pressed={active}
        onClick={() => {
          if (active) {
            downloads.showLibrary();
            onLeaveDownloads();
          } else {
            downloads.openDownloads();
          }
        }}
        className="desktop-sidebar__row flex w-full min-w-0 items-center text-left"
        data-active={active}
      >
        <Download
          className={
            active || activeCount > 0
              ? 'text-[var(--nimi-action-primary-bg)]'
              : failedCount > 0
                ? 'text-[var(--nimi-status-danger)]'
                : undefined
          }
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate">{t('Apps.downloads.title')}</span>
        {activeCount > 0 ? (
          <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--nimi-action-primary-bg)]">
            {activeCount}
          </span>
        ) : failedCount > 0 ? (
          <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--nimi-status-danger)]">
            {t('Apps.downloads.phase.failed')} {failedCount}
          </span>
        ) : null}
      </button>
    </div>
  );
}

/** Marks a merged rail row that also carries a local-development registration; other source kinds stay silent in the rail. */
function RailSourceGlyph(): ReactElement {
  const { t } = useTranslation();
  return (
    <Tooltip content={t('Apps.sourceBadge.localDevelopment')} placement="top">
      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-[color:var(--nimi-text-muted)]">
        <Code2 className="h-3 w-3" aria-hidden="true" />
        <span className="sr-only">{t('Apps.sourceBadge.localDevelopment')}</span>
      </span>
    </Tooltip>
  );
}

function railGroupRowPropsEqual(
  prev: RailGroupRowProps,
  next: RailGroupRowProps,
): boolean {
  const sameGroup = prev.group === next.group || (
    prev.group.appId === next.group.appId
    && prev.group.primary === next.group.primary
    && prev.group.displayName === next.group.displayName
    && prev.group.iconUrl === next.group.iconUrl
    && prev.group.running === next.group.running
    && prev.group.starting === next.group.starting
    && isGroupInstalled(prev.group) === isGroupInstalled(next.group)
    && prev.group.sourceClasses.length === next.group.sourceClasses.length
    && prev.group.sourceClasses.every((source, index) => source === next.group.sourceClasses[index])
  );
  return sameGroup
    && prev.active === next.active
    && prev.tabIndex === next.tabIndex
    && prev.activeAction === next.activeAction
    && prev.actionsDisabled === next.actionsDisabled
    && prev.onAction === next.onAction
    && prev.onKeyDown === next.onKeyDown;
}

interface RailGroupRowProps {
  readonly group: DesktopAppGroup;
  readonly active: boolean;
  readonly tabIndex?: number;
  readonly activeAction: AppCardActionId | null;
  readonly actionsDisabled: boolean;
  readonly onAction: (action: AppCardActionId) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

const RailGroupRow = memo(function RailGroupRow({
  group,
  active,
  tabIndex,
  activeAction,
  actionsDisabled,
  onAction,
  onKeyDown,
}: RailGroupRowProps): ReactElement {
  const { t, i18n } = useTranslation();
  const primary = group.primary;
  const localizedDisplayName = resolveEntryLocalizedName(primary, i18n.language) || group.displayName;
  const visual = appRunVisualState(primary.run?.state ?? null);
  const transition = appRunTransition(visual, activeAction);
  // A not-yet-installed Catalog row keeps a muted, Steam-like look.
  const notInstalled = !isGroupInstalled(group);
  const { menuItems, confirmElement } = useAppEntryMenu({
    entry: primary,
    actionsDisabled,
    removePending: activeAction === 'remove',
    activeAction,
    onAction,
  });
  const rowButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPoint, setMenuPoint] = useState<{ readonly x: number; readonly y: number } | null>(null);
  // Pointer coordinates are viewport-relative. A fixed DOM anchor inside the
  // rail can acquire a different containing block from an ancestor's effects.
  const menuAnchorRef = useMemo(() => menuPoint ? {
    current: {
      getBoundingClientRect: () => new DOMRect(menuPoint.x, menuPoint.y, 0, 0),
    },
  } : null, [menuPoint]);

  const openContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    let point = { x: event.clientX, y: event.clientY };
    if (point.x === 0 && point.y === 0) {
      // A keyboard-triggered context menu carries no pointer position;
      // anchor it to the row instead of the window corner.
      const rect = event.currentTarget.getBoundingClientRect();
      point = { x: rect.right, y: rect.top };
    }
    setMenuPoint(point);
    setMenuOpen(true);
  };

  return (
    <div className="group/rail-row relative" data-rail-group={group.appId}>
      <Popover
        open={menuOpen}
        onOpenChange={(next) => {
          setMenuOpen(next);
          if (!next) setMenuPoint(null);
        }}
      >
        <div
          className="desktop-sidebar__row-surface flex w-full min-w-0 items-center transition-colors"
          data-active={active}
          onContextMenu={openContextMenu}
        >
          <button
            type="button"
            ref={rowButtonRef}
            data-app-row
            aria-current={active ? 'page' : undefined}
            data-testid={`apps-rail-app-${group.appId}`}
            tabIndex={tabIndex}
            onClick={() => onAction('details')}
            onKeyDown={onKeyDown}
            className="desktop-sidebar__row flex min-w-0 flex-1 items-center text-left"
          >
            <AppArtworkIcon
              appId={group.appId}
              displayName={localizedDisplayName}
              iconUrl={group.iconUrl}
              size="xs"
              className={`desktop-sidebar__icon ${notInstalled ? 'opacity-60' : ''}`}
            />
            <span className={`desktop-sidebar__label min-w-0 flex-1 ${notInstalled
              ? 'text-[color:var(--nimi-text-muted)]'
              : visual === 'running'
                ? 'font-semibold text-[color:var(--nimi-text-primary)]'
                : 'text-[color:var(--nimi-text-primary)]'
            }`}>
              {localizedDisplayName}
            </span>
            {transition ? (
              <span data-rail-transition={transition} className="inline-flex shrink-0 items-center gap-1 text-[var(--nimi-action-primary-bg)]">
                <LoaderCircle className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                <span className="sr-only">{t(`Apps.runState.${transition}`)}</span>
              </span>
            ) : visual === 'running' ? (
              <span className="inline-flex shrink-0 items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--nimi-status-success)]" aria-hidden="true" />
                <span className="sr-only">{t('Apps.runState.running')}</span>
              </span>
            ) : visual === 'failed' ? (
              <span className="inline-flex shrink-0 items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--nimi-status-danger)]" aria-hidden="true" />
                <span className="sr-only">{t('Apps.runState.failed')}</span>
              </span>
            ) : null}
            {group.sourceClasses.length > 1 && group.sourceClasses.includes('local_development') ? (
              <span className="inline-flex shrink-0 items-center justify-end group-focus-within/rail-row:hidden group-has-[[aria-expanded=true]]/rail-row:hidden">
                <RailSourceGlyph />
              </span>
            ) : null}
          </button>
          {/* Actions live in the row's context menu; the ⋯ stays out of the
              mouse flow and only appears for keyboard focus so it never
              competes with the name for the narrow row. */}
          <Tooltip content={t('Apps.library.cardMenuLabel')} placement="top">
            <PopoverTrigger asChild>
              <IconButton
                data-testid={`apps-rail-app-${group.appId}-menu`}
                icon={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                tone="ghost"
                size="sm"
                aria-label={t('Apps.library.cardMenuLabel')}
                className="desktop-sidebar__icon-action mr-1 hidden shrink-0 group-focus-within/rail-row:inline-flex group-has-[[aria-expanded=true]]/rail-row:inline-flex"
              />
            </PopoverTrigger>
          </Tooltip>
        </div>
        {menuAnchorRef ? <PopoverAnchor virtualRef={menuAnchorRef} /> : null}
        <PopoverContent
          align={menuPoint ? 'start' : 'end'}
          sideOffset={menuPoint ? 2 : 6}
          className="p-1"
          onCloseAutoFocus={(event) => {
            // The ⋯ trigger hides again once the menu closes; return focus to
            // the row so keyboard users keep their place.
            event.preventDefault();
            rowButtonRef.current?.focus();
          }}
        >
          <ActionMenu items={menuItems} ariaLabel={t('Apps.library.cardMenuLabel')} />
        </PopoverContent>
      </Popover>
      {confirmElement}
    </div>
  );
}, railGroupRowPropsEqual);

function AppsHome({
  unifiedDirectory,
  recentWeb,
  loadedEntries,
  downloads,
  searchQuery,
  genreFilter,
  carrierFilter,
  readyOnly,
  hostTarget,
  onGenreChange,
  onCarrierChange,
  onClearFilters,
  onOpenProduct,
  onOpenBundledZhiyu,
  projection,
  groups,
  attentionEntries,
  updateEntries,
  recentGroups,
  pendingActions,
  actionDispatcherFor,
  onRetry,
  onOpenDeveloperMode,
  onImportLocal,
  onFocusRailSearch,
  actionError,
  sourceChoiceNotice,
}: {
  readonly unifiedDirectory?: UnifiedDirectoryState;
  readonly loadedEntries: readonly DesktopAppsEntry[];
  readonly downloads?: AppsDownloadsContextValue;
  readonly searchQuery: string;
  readonly genreFilter: string | undefined;
  readonly carrierFilter: StorefrontFilters['carrier'];
  readonly readyOnly: boolean;
  readonly hostTarget?: string | null;
  readonly onGenreChange: (genre: string | undefined) => void;
  readonly onCarrierChange: (carrier: StorefrontFilters['carrier']) => void;
  readonly onClearFilters: () => void;
  readonly recentWeb?: AppsPanelViewProps['recentWeb'];
  readonly onOpenProduct: (product: StorefrontCard) => void;
  readonly onOpenBundledZhiyu: () => void;
  readonly projection: DesktopAppsPanelProjection | null;
  readonly groups: readonly DesktopAppGroup[];
  readonly attentionEntries: readonly DesktopAppsEntry[];
  readonly updateEntries: readonly DesktopAppsEntry[];
  readonly recentGroups: readonly DesktopAppGroup[];
  readonly pendingActions: readonly AppsPendingAction[];
  readonly actionDispatcherFor: (entryKey: string) => (action: AppCardActionId) => void;
  readonly onRetry: () => void;
  readonly onOpenDeveloperMode: () => void;
  readonly onImportLocal: () => void;
  readonly onFocusRailSearch: () => void;
  readonly actionError: AppsActionError | null;
  readonly sourceChoiceNotice?: string | null;
}): ReactElement {
  const { t } = useTranslation();
  const hasPublicCoverWall = Boolean(unifiedDirectory?.status === 'loaded' && unifiedDirectory.products.length > 0);
  const activeDownloadsCount = downloads
    ? downloads.jobs.filter((job) => isAppDownloadJob(job) && !packageJobIsTerminal(job)).length
    : 0;
  return (
    <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block" contentClassName="desktop-module-content desktop-module-stack">
      <header className="desktop-module-header">
        <h1 data-testid="apps-library-title" className="desktop-module-title">
          {t('Apps.library.pageTitle')}
        </h1>
        <div className="flex min-w-0 items-center gap-2">
          {unifiedDirectory && downloads ? (
            <Button
              data-testid="apps-home-downloads"
              tone="secondary"
              size="md"
              leadingIcon={<Download className="h-4 w-4" aria-hidden="true" />}
              onClick={() => downloads.openDownloads()}
            >
              {t('Apps.store.downloads')}
              {activeDownloadsCount > 0 ? ` (${activeDownloadsCount})` : ''}
            </Button>
          ) : null}
          <AppsAddMenu onImport={onImportLocal} onDeveloper={onOpenDeveloperMode} onBrowse={onFocusRailSearch} />
        </div>
      </header>

      {actionError ? (
        <AppsActionErrorAlert error={actionError} />
      ) : null}
      {!hasPublicCoverWall ? <BundledZhiyuEntry /> : null}
      {sourceChoiceNotice ? (
        <InlineAlert tone="info" data-testid="apps-choose-source">{sourceChoiceNotice}</InlineAlert>
      ) : null}

      {projection?.status === 'loaded' && projection.runtimeError ? (
        <AppsActionErrorAlert testId="apps-runtime-error" error={{ message: t('Apps.lifecycleReadFailed'), detail: projection.runtimeError }} />
      ) : null}

      <AppsHomeBody
        unifiedDirectory={unifiedDirectory}
        loadedEntries={loadedEntries}
        searchQuery={searchQuery}
        genreFilter={genreFilter}
        carrierFilter={carrierFilter}
        readyOnly={readyOnly}
        hostTarget={hostTarget}
        onGenreChange={onGenreChange}
        onCarrierChange={onCarrierChange}
        onClearFilters={onClearFilters}
        onOpenProduct={onOpenProduct}
        recentWeb={recentWeb}
        onOpenBundledZhiyu={onOpenBundledZhiyu}
        projection={projection}
        groups={groups}
        attentionEntries={attentionEntries}
        updateEntries={updateEntries}
        recentGroups={recentGroups}
        pendingActions={pendingActions}
        actionDispatcherFor={actionDispatcherFor}
        onRetry={onRetry}
        onOpenDeveloperMode={onOpenDeveloperMode}
        onImportLocal={onImportLocal}
        onFocusRailSearch={onFocusRailSearch}
      />
    </ScrollArea>
  );
}

function AppsHomeBody({
  unifiedDirectory,
  recentWeb,
  loadedEntries,
  searchQuery,
  genreFilter,
  carrierFilter,
  readyOnly,
  hostTarget,
  onGenreChange,
  onCarrierChange,
  onClearFilters,
  onOpenProduct,
  onOpenBundledZhiyu,
  projection,
  groups,
  attentionEntries,
  updateEntries,
  recentGroups,
  pendingActions,
  actionDispatcherFor,
  onRetry,
  onOpenDeveloperMode,
  onImportLocal,
  onFocusRailSearch,
}: {
  readonly unifiedDirectory?: UnifiedDirectoryState;
  readonly loadedEntries: readonly DesktopAppsEntry[];
  readonly searchQuery: string;
  readonly genreFilter: string | undefined;
  readonly carrierFilter: StorefrontFilters['carrier'];
  readonly readyOnly: boolean;
  readonly hostTarget?: string | null;
  readonly onGenreChange: (genre: string | undefined) => void;
  readonly onCarrierChange: (carrier: StorefrontFilters['carrier']) => void;
  readonly onClearFilters: () => void;
  readonly recentWeb?: AppsPanelViewProps['recentWeb'];
  readonly onOpenProduct: (product: StorefrontCard) => void;
  readonly onOpenBundledZhiyu: () => void;
  readonly projection: DesktopAppsPanelProjection | null;
  readonly groups: readonly DesktopAppGroup[];
  readonly attentionEntries: readonly DesktopAppsEntry[];
  readonly updateEntries: readonly DesktopAppsEntry[];
  readonly recentGroups: readonly DesktopAppGroup[];
  readonly pendingActions: readonly AppsPendingAction[];
  readonly actionDispatcherFor: (entryKey: string) => (action: AppCardActionId) => void;
  readonly onRetry: () => void;
  readonly onOpenDeveloperMode: () => void;
  readonly onImportLocal: () => void;
  readonly onFocusRailSearch: () => void;
}): ReactElement {
  const { t, i18n } = useTranslation();
  const hasPublicCoverWall = Boolean(unifiedDirectory?.status === 'loaded' && unifiedDirectory.products.length > 0);

  const unifiedContinueItems = useMemo(() => {
    if (!hasPublicCoverWall || !unifiedDirectory) return null;
    type ContinueItem =
      | { readonly kind: 'group'; readonly appId: string; readonly group: DesktopAppGroup }
      | { readonly kind: 'web'; readonly appId: string; readonly product: StorefrontCard; readonly open: () => void }
      | { readonly kind: 'bundled-zhiyu'; readonly appId: string; readonly product: StorefrontCard | null };

    const items: ContinueItem[] = [];
    const seenAppIds = new Set<string>();
    const pushItem = (item: ContinueItem): void => {
      if (items.length >= UNIFIED_CONTINUE_LIMIT || seenAppIds.has(item.appId)) return;
      seenAppIds.add(item.appId);
      items.push(item);
    };

    for (const group of recentGroups) {
      if (group.active) pushItem({ kind: 'group', appId: group.appId, group });
    }
    if (recentWeb) {
      for (const product of recentWeb.products) {
        const url = product.web?.url;
        if (url) pushItem({ kind: 'web', appId: product.app_id, product, open: () => recentWeb.open(url) });
      }
    }
    for (const group of recentGroups) {
      if (!group.active) pushItem({ kind: 'group', appId: group.appId, group });
    }
    const zhiyuProduct = unifiedDirectory.products.find((product) => product.app_id === BUNDLED_ZHIYU_APP_ID) ?? null;
    if (!seenAppIds.has(BUNDLED_ZHIYU_APP_ID)) {
      pushItem({ kind: 'bundled-zhiyu', appId: BUNDLED_ZHIYU_APP_ID, product: zhiyuProduct });
    }
    return items;
  }, [hasPublicCoverWall, unifiedDirectory, recentGroups, recentWeb]);

  if (projection === null && !hasPublicCoverWall) {
    return (
      <div data-testid="apps-panel-loading" aria-label={t('Apps.loading')} className="space-y-2">
        {Array.from({ length: 6 }).map((_, index) => (
          <div key={index} className="flex animate-pulse motion-reduce:animate-none items-center gap-4 rounded-2xl px-3 py-3">
            <div className="h-16 w-16 shrink-0 rounded-2xl bg-[color-mix(in_srgb,var(--nimi-surface-active)_64%,transparent)]" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-4 w-1/3 rounded bg-[color-mix(in_srgb,var(--nimi-surface-active)_64%,transparent)]" />
              <div className="h-3 w-1/2 rounded bg-[color-mix(in_srgb,var(--nimi-surface-active)_54%,transparent)]" />
            </div>
            <div className="h-8 w-16 shrink-0 rounded-full bg-[color-mix(in_srgb,var(--nimi-surface-active)_54%,transparent)]" />
          </div>
        ))}
      </div>
    );
  }

  if (projection?.status === 'error' && !hasPublicCoverWall) {
    return (
      <div>
        <InlineAlert
          tone="danger"
          data-testid="apps-error"
          action={(
            <Button data-testid="apps-retry-projection" tone="secondary" size="sm" onClick={onRetry}>
              {t('Developer.developerModeRetry')}
            </Button>
          )}
        >
          {t('Apps.error', { detail: projection.detail })}
        </InlineAlert>
      </div>
    );
  }

  if (projection?.status === 'loaded' && projection.entries.length === 0 && !hasPublicCoverWall) {
    return (
      <div>
        <EmptyState
          data-testid="apps-empty-local-development"
          data-state="empty"
          icon={<Box className="h-5 w-5" aria-hidden="true" />}
          title={t('Apps.emptyConnectedTitle')}
          description={t('Apps.emptyConnectedDescription')}
          action={(
            <AppsAddMenu onImport={onImportLocal} onDeveloper={onOpenDeveloperMode} onBrowse={onFocusRailSearch} />
          )}
        />
        <CatalogStatusNote
          status={projection.catalogStatus}
          updatedAtUnixMs={projection.catalogUpdatedAtUnixMs}
          refreshInProgress={Boolean(projection.catalogRefreshInProgress)}
          onRetry={onRetry}
        />
      </div>
    );
  }

  const iconUrls = appIconUrlsForEntries(hideBlockedDiscoveryEntries(loadedEntries));
  const showContinueSection = unifiedContinueItems ? unifiedContinueItems.length > 0 : recentGroups.length > 0;

  return (
    <div className="desktop-module-stack">
      {projection?.status === 'loaded' && projection.catalogStatus === 'stale' ? (
        <CatalogStatusNote
          status={projection.catalogStatus}
          updatedAtUnixMs={projection.catalogUpdatedAtUnixMs}
          refreshInProgress={Boolean(projection.catalogRefreshInProgress)}
          onRetry={onRetry}
        />
      ) : null}

      <AppsAttentionSection entries={attentionEntries} iconUrls={iconUrls} pendingActions={pendingActions}
        actionDispatcherFor={actionDispatcherFor} onRefresh={onRetry} />

      {updateEntries.length > 0 ? (
        <Surface as="section" tone="card" padding="none" className="desktop-module-card" data-testid="apps-home-updates" aria-label={t('Apps.home.updatesTitle')}>
          <h2 className="desktop-module-section-title flex min-w-0 items-baseline gap-2">
            <span className="truncate">{t('Apps.home.updatesTitle')}</span>
            <span className="shrink-0 text-xs font-normal text-[color:var(--nimi-text-muted)]">
              {t('Apps.library.allAppsCount', { count: updateEntries.length })}
            </span>
          </h2>
          <div className="mt-3 grid grid-cols-1 gap-1 xl:grid-cols-2 xl:gap-x-4">
            {updateEntries.map((entry) => (
              <AppListRow
                key={entry.identity.entryKey}
                entry={entry}
                iconUrl={iconUrls.get(entry.identity.appId)}
                showSourceBadge
                presentation="update"
                activeAction={pendingActionForEntry(pendingActions, entry.identity.entryKey)}
                actionsDisabled={appsActionsLocked(pendingActions, entry.identity.appId)}
                onAction={actionDispatcherFor(entry.identity.entryKey)}
              />
            ))}
          </div>
        </Surface>
      ) : null}

      {showContinueSection ? (
        <Surface
          as="section"
          tone="card"
          padding="none"
          className="desktop-module-card"
          data-testid="apps-home-recent"
          aria-label={unifiedDirectory ? t('Apps.unified.continueTitle') : t('Apps.home.recentTitle')}
        >
          <h2 className="desktop-module-section-title">
            {unifiedDirectory ? t('Apps.unified.continueTitle') : t('Apps.home.recentTitle')}
          </h2>
          <div className="mt-3 grid grid-cols-1 gap-1 xl:grid-cols-2 xl:gap-x-4">
            {unifiedContinueItems ? unifiedContinueItems.map((item) => {
              if (item.kind === 'group') {
                return (
                  <AppListRow
                    key={item.group.primary.identity.entryKey}
                    entry={item.group.primary}
                    iconUrl={item.group.iconUrl}
                    showSourceBadge={item.group.entries.length > 1}
                    activeAction={pendingActionForEntry(pendingActions, item.group.primary.identity.entryKey)}
                    actionsDisabled={appsActionsLocked(pendingActions, item.group.appId)}
                    onAction={actionDispatcherFor(item.group.primary.identity.entryKey)}
                  />
                );
              }
              if (item.kind === 'bundled-zhiyu' || item.kind === 'web') {
                const iconUrl = item.product?.media?.icon
                  ? sfStorefrontImage(item.product.media.icon, i18n.language).url
                  : item.kind === 'bundled-zhiyu' ? zhiyuBundledIcon : null;
                const displayName = item.product ? sfAppName(item.product, i18n.language) : t('Apps.bundled.zhiyu');
                return (
                  <div
                    key={item.appId}
                    data-testid={item.kind === 'web' ? 'apps-continue-web-' + item.product.slug : 'apps-continue-bundled-zhiyu'}
                    className="flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-[var(--nimi-surface-active)]"
                  >
                    <button
                      type="button"
                      onClick={() => (item.product ? onOpenProduct(item.product) : onOpenBundledZhiyu())}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)]"
                    >
                      <AppArtworkIcon
                        appId={item.appId}
                        displayName={displayName}
                        iconUrl={iconUrl}
                        size="md"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-[color:var(--nimi-text-primary)]">
                          {displayName}
                        </span>
                        <span className="block truncate text-xs text-[color:var(--nimi-text-secondary)]">
                          {t(item.kind === 'web' ? 'Apps.unified.webBadge' : 'Apps.bundled.zhiyuDescription')}
                        </span>
                      </span>
                    </button>
                    <Button
                      size="sm"
                      tone="secondary"
                      data-testid={item.kind === 'web' ? 'apps-continue-open-' + item.product.slug : 'apps-continue-open-zhiyu'}
                      onClick={item.kind === 'web' ? item.open : onOpenBundledZhiyu}
                    >
                      {t(item.kind === 'web' ? 'Apps.store.web' : 'Apps.store.openZhiyu')}
                    </Button>
                  </div>
                );
              }
              return null;
            }) : recentGroups.map((group) => (
              <AppListRow
                key={group.primary.identity.entryKey}
                entry={group.primary}
                iconUrl={group.iconUrl}
                showSourceBadge={group.entries.length > 1}
                activeAction={pendingActionForEntry(pendingActions, group.primary.identity.entryKey)}
                actionsDisabled={appsActionsLocked(pendingActions, group.appId)}
                onAction={actionDispatcherFor(group.primary.identity.entryKey)}
              />
            ))}
          </div>
        </Surface>
      ) : null}

      {hasPublicCoverWall && unifiedDirectory ? (
        <AppsUnifiedCoverWall
          directory={unifiedDirectory}
          entries={loadedEntries}
          pending={pendingActions}
          searchQuery={searchQuery}
          genreFilter={genreFilter}
          carrierFilter={carrierFilter}
          readyOnly={readyOnly}
          hostTarget={hostTarget}
          onGenreChange={onGenreChange}
          onCarrierChange={onCarrierChange}
          onClearFilters={onClearFilters}
          onOpenProduct={onOpenProduct}
        />
      ) : (
        <AppsDiscoveryGrid groups={groups} actionDispatcherFor={actionDispatcherFor} />
      )}

      {projection?.status === 'loaded' && projection.catalogStatus !== 'stale' && !hasPublicCoverWall ? (
        <CatalogStatusNote
          status={projection.catalogStatus}
          updatedAtUnixMs={projection.catalogUpdatedAtUnixMs}
          refreshInProgress={Boolean(projection.catalogRefreshInProgress)}
          onRetry={onRetry}
        />
      ) : null}
    </div>
  );
}

function CatalogStatusNote({ status, updatedAtUnixMs, refreshInProgress = false, onRetry }: {
  readonly status: DesktopAppsCatalogProjection['status'];
  readonly updatedAtUnixMs?: number | null;
  readonly refreshInProgress?: boolean;
  readonly onRetry?: () => void;
}): ReactElement | null {
  const { t, i18n } = useTranslation();
  if (status === 'stale') {
    const formattedTime = typeof updatedAtUnixMs === 'number' && Number.isFinite(updatedAtUnixMs) && updatedAtUnixMs > 0
      ? new Intl.DateTimeFormat(i18n.language || undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(new Date(updatedAtUnixMs))
      : null;
    if (refreshInProgress) {
      return (
        <InlineAlert
          tone="info"
          data-testid="apps-catalog-stale"
          data-refreshing="true"
          data-updated-at={formattedTime && updatedAtUnixMs ? String(updatedAtUnixMs) : ''}
        >
          <span className="inline-flex items-center gap-1.5">
            <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span>
              {formattedTime
                ? t('Apps.catalog.refreshingWithTime', { updatedAt: formattedTime })
                : t('Apps.catalog.refreshing')}
            </span>
          </span>
        </InlineAlert>
      );
    }
    return (
      <InlineAlert
        tone="warning"
        data-testid="apps-catalog-stale"
        data-updated-at={formattedTime && updatedAtUnixMs ? String(updatedAtUnixMs) : ''}
        action={onRetry ? (
          <Button data-testid="apps-catalog-stale-retry" tone="secondary" size="sm" onClick={onRetry}>
            {t('Apps.action.retry')}
          </Button>
        ) : undefined}
      >
        {formattedTime
          ? t('Apps.catalog.staleWithTime', { updatedAt: formattedTime })
          : t('Apps.catalog.stale')}
      </InlineAlert>
    );
  }
  if (status === 'unavailable') {
    return (
      <p role="status" data-testid="apps-catalog-read-failed" className="mt-4 flex flex-wrap items-center gap-1.5 px-1 text-xs text-[var(--nimi-text-muted)]">
        <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t('Apps.catalog.readFailed')}
        {onRetry ? <Button tone="ghost" size="sm" onClick={onRetry}>{t('Apps.action.retry')}</Button> : null}
      </p>
    );
  }
  if (status === 'loading') {
    return (
      <p role="status" className="mt-4 flex items-center gap-1.5 px-1 text-xs text-[var(--nimi-text-muted)]">
        <LoaderCircle className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {t('Apps.catalog.loading')}
      </p>
    );
  }
  if (status === 'not-implemented') {
    return (
      <p
        data-testid="apps-catalog-unavailable"
        className="mt-4 flex items-center gap-1.5 px-1 text-[11px] leading-4 text-[color:var(--nimi-text-muted)]"
      >
        <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t('Apps.catalogNotImplemented')}
      </p>
    );
  }
  return null;
}

function handleRailKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const list = event.currentTarget.closest<HTMLElement>('[data-app-rail-list]');
  const rows = Array.from(list?.querySelectorAll<HTMLButtonElement>('[data-app-row]') ?? []);
  const currentIndex = rows.indexOf(event.currentTarget);
  if (currentIndex < 0 || rows.length === 0) return;
  event.preventDefault();
  const nextIndex = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? rows.length - 1
      : event.key === 'ArrowDown'
        ? (currentIndex + 1) % rows.length
        : (currentIndex - 1 + rows.length) % rows.length;
  // Arrow keys move focus only; Enter/Space activates the focused row through
  // native button behavior, so browsing no longer hijacks the detail surface.
  rows[nextIndex]?.focus();
}

function AppsAddMenu({ onImport, onDeveloper, onBrowse }: { readonly onImport: () => void; readonly onDeveloper: () => void; readonly onBrowse: () => void }): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const select = (action: () => void) => () => { setOpen(false); action(); };
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button data-testid="apps-connect-local" tone="primary" size="md" leadingIcon={<Plus className="h-4 w-4" aria-hidden="true" />}>{t('Apps.library.connectLocalTitle')}</Button></PopoverTrigger>
    <PopoverContent align="end" sideOffset={6} className="p-1">
      <ActionMenu ariaLabel={t('Apps.library.connectLocalTitle')} items={[
        { id: 'catalog', label: t('Apps.localImport.browseCatalog'), onSelect: select(onBrowse) },
        { id: 'local-import', label: t('Apps.localImport.action'), onSelect: select(onImport) },
        { id: 'development', label: t('Apps.localImport.connectDevelopment'), onSelect: select(onDeveloper) },
      ]} />
    </PopoverContent>
  </Popover>;
}

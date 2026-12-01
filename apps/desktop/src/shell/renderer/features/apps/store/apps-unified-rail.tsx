import {
  useMemo,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Code2,
  Download,
  Globe,
  Home,
  ListFilter,
  LoaderCircle,
  PackageOpen,
  Play,
  SearchX,
  Sparkles,
} from 'lucide-react';
import {
  ActionMenu,
  Button,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  SearchField,
  SelectField,
  Tooltip,
  type NimiMenuItem,
} from '@nimiplatform/kit/ui';
import { appName as sfAppName } from '@nimiplatform/storefront-ui';
import {
  storefrontImage as sfStorefrontImage,
  storefrontText as sfStorefrontText,
  type StorefrontCard as SfCard,
} from '@nimiplatform/storefront-ui/core';
import { DesktopModuleSidebar, type DesktopModuleSidebarHandle } from '../../../components/desktop-module-sidebar.js';
import type { AppsPendingAction } from '../apps-card-actions.js';
import { appRunVisualState, entryNeedsAttention } from '../apps-card-fields.js';
import { AppArtworkIcon } from '../apps-card-visuals.js';
import type { AppsRailFilterId } from '../apps-entry-groups.js';
import type { DesktopAppsEntry, DesktopAppsPanelProjection } from '../apps-panel-projection.js';
import { resolveEntryLocalizedName } from '../apps-storefront.js';
import {
  BUNDLED_ZHIYU_APP_ID,
  BUNDLED_ZHIYU_SLUG,
  resolveUnifiedAppStatus,
  type UnifiedAppStatus,
} from '../apps-unified-model.js';
import type { UnifiedDirectoryState } from './apps-store-view.js';

const zhiyuBundledIcon = new URL('../../../../../../../zhiyu/src/shell/assets/app-icon.png', import.meta.url).href;

interface UnifiedRailRowItem {
  readonly appId: string;
  readonly slug: string | null;
  readonly product: SfCard | null;
  readonly iconUrl: string | null;
  readonly status: UnifiedAppStatus;
  readonly searchableText: string;
  readonly genres: readonly string[];
}

function unifiedTierRank(status: UnifiedAppStatus): number {
  if (status.isRunning || status.runTransition !== null) return 0;
  if (status.activePackageJob) return 1;
  if (status.isBundledZhiyu) return 2;
  if (status.verifiedEntry?.committedRelease && !status.needsRepair) return 3;
  if (status.webOpenable) return 4;
  if (status.needsRepair) return 5;
  return 6;
}

export function AppsUnifiedRail({
  directory,
  projection,
  loadedEntries,
  pendingActions,
  selectedProductSlug,
  selectedEntryKey,
  searchQuery,
  onSearchChange,
  genreFilter,
  onGenreChange,
  filterId,
  onToggleReadyOnly,
  onResetFilters,
  filterMenuItems,
  searchInputRef,
  sidebarRef,
  hostTarget,
  onGoHome,
  onSelectProductSlug,
  onOpenLocalEntry,
  onOpenBundledZhiyu,
  onRetry,
  onKeyDown,
  downloadsFooter,
}: {
  readonly directory: UnifiedDirectoryState;
  readonly projection: DesktopAppsPanelProjection | null;
  readonly loadedEntries: readonly DesktopAppsEntry[];
  readonly pendingActions: readonly AppsPendingAction[];
  readonly selectedProductSlug: string | null;
  readonly selectedEntryKey: string | null;
  readonly searchQuery: string;
  readonly onSearchChange: (value: string) => void;
  readonly genreFilter: string | undefined;
  readonly onGenreChange: (genre: string | undefined) => void;
  readonly filterId: AppsRailFilterId;
  readonly onToggleReadyOnly: () => void;
  readonly onResetFilters: () => void;
  readonly filterMenuItems: NimiMenuItem[];
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly sidebarRef: RefObject<DesktopModuleSidebarHandle | null>;
  readonly hostTarget?: string | null;
  readonly onGoHome: () => void;
  readonly onSelectProductSlug: (slug: string) => void;
  readonly onOpenLocalEntry: (entryKey: string) => void;
  readonly onOpenBundledZhiyu: () => void;
  readonly onRetry: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly downloadsFooter: ReactNode;
}): ReactElement {
  const { t, i18n } = useTranslation();
  const closeSidebar = () => sidebarRef.current?.close();
  const language = i18n.language;
  const inventoryError = projection?.status === 'error' ? projection.detail : projection?.runtimeError;
  const readyOnly = filterId === 'installed';
  const searching = searchQuery.trim() !== '';
  const hasSelection = Boolean(selectedProductSlug || selectedEntryKey);
  const genres = directory.home?.taxonomy.genres ?? [];

  const localDevEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return loadedEntries
      .filter((entry) => entry.identity.sourceClass === 'local_development')
      .filter((entry) => {
        if (filterId === 'running') {
          const visual = appRunVisualState(entry.run?.state ?? null);
          if (visual !== 'running' && visual !== 'starting') return false;
        } else if (filterId === 'updates') {
          return false;
        } else if (filterId === 'attention' && !entryNeedsAttention(entry)) {
          return false;
        }
        if (!q) return true;
        return entry.identity.displayName.toLowerCase().includes(q)
          || entry.identity.appId.toLowerCase().includes(q)
          || (entry.localDevelopment?.selector.toLowerCase().includes(q) ?? false);
      });
  }, [loadedEntries, searchQuery, filterId]);

  const privateImportedEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return loadedEntries
      .filter((entry) => entry.identity.sourceClass === 'user_imported')
      .filter((entry) => {
        if (filterId === 'running') {
          const visual = appRunVisualState(entry.run?.state ?? null);
          if (visual !== 'running' && visual !== 'starting') return false;
        } else if (filterId === 'updates') {
          return false;
        } else if (filterId === 'attention' && !entryNeedsAttention(entry)) {
          return false;
        }
        if (!q) return true;
        const localizedName = resolveEntryLocalizedName(entry, language).toLowerCase();
        return localizedName.includes(q) || entry.identity.appId.toLowerCase().includes(q);
      });
  }, [loadedEntries, searchQuery, filterId, language]);

  const unifiedRows = useMemo<readonly UnifiedRailRowItem[]>(() => {
    const byAppId = new Map<string, UnifiedRailRowItem>();

    const registerItem = (appId: string, product: SfCard | null) => {
      const status = resolveUnifiedAppStatus({
        appId,
        product,
        allEntries: loadedEntries,
        pending: pendingActions,
        language,
        hostTarget,
      });
      if (product?.blocked && !status.verifiedEntry?.committedRelease) return;
      if (status.verifiedEntry?.catalogTarget?.policyBlocked && !status.verifiedEntry.committedRelease && !product) return;

      const productIconUrl = product?.media?.icon
        ? sfStorefrontImage(product.media.icon, language).url
        : null;
      const iconUrl = status.isBundledZhiyu
        ? (productIconUrl ?? status.verifiedEntry?.iconUrl ?? zhiyuBundledIcon)
        : (productIconUrl ?? status.verifiedEntry?.iconUrl ?? null);
      const displayName = product
        ? sfAppName(product, language)
        : status.verifiedEntry
          ? (resolveEntryLocalizedName(status.verifiedEntry, language) || status.displayName)
          : status.displayName;
      const searchableParts = [
        appId,
        product?.slug ?? '',
        displayName,
        ...(product ? Object.values(product.names) : []),
        ...(product ? Object.values(product.summaries) : []),
        ...(product?.tag_ids ?? []),
      ];
      const itemGenres = product
        ? [product.primary_genre, ...product.secondary_genres].filter((g): g is string => Boolean(g))
        : [];
      byAppId.set(appId, {
        appId,
        slug: product?.slug ?? (status.isBundledZhiyu && directory.status === 'loaded' ? BUNDLED_ZHIYU_SLUG : null),
        product,
        iconUrl,
        status: { ...status, displayName },
        searchableText: searchableParts.join(' ').toLowerCase(),
        genres: itemGenres,
      });
    };

    for (const product of directory.products) {
      registerItem(product.app_id, product);
    }
    for (const entry of loadedEntries) {
      if (entry.identity.sourceClass !== 'verified') continue;
      if (!byAppId.has(entry.identity.appId)) {
        registerItem(entry.identity.appId, null);
      }
    }
    if (!byAppId.has(BUNDLED_ZHIYU_APP_ID)) {
      registerItem(BUNDLED_ZHIYU_APP_ID, null);
    }

    const q = searchQuery.trim().toLowerCase();
    return [...byAppId.values()]
      .filter((item) => {
        if (readyOnly && !item.status.readyToOpen) return false;
        if (filterId === 'running' && !item.status.isRunning && item.status.runTransition === null) return false;
        if (filterId === 'updates' && !item.status.hasUpdate) return false;
        if (filterId === 'attention' && !(item.status.needsRepair || (item.status.verifiedEntry && entryNeedsAttention(item.status.verifiedEntry)))) {
          return false;
        }
        if (genreFilter && !item.genres.includes(genreFilter)) return false;
        if (q && !item.searchableText.includes(q)) return false;
        return true;
      })
      .sort((a, b) => (
        unifiedTierRank(a.status) - unifiedTierRank(b.status)
        || a.status.displayName.localeCompare(b.status.displayName, language)
        || a.appId.localeCompare(b.appId)
      ));
  }, [directory.products, directory.status, loadedEntries, pendingActions, language, hostTarget, searchQuery, readyOnly, filterId, genreFilter]);

  const totalCount = unifiedRows.length + localDevEntries.length + privateImportedEntries.length;

  const renderStatusCue = (status: UnifiedAppStatus): ReactElement | null => {
    if (status.runTransition || status.activePackageJob) {
      return (
        <span className="inline-flex shrink-0 items-center text-[var(--nimi-action-primary-bg)]">
          <LoaderCircle className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <span className="sr-only">
            {status.runTransition ? t(`Apps.runState.${status.runTransition}`) : t('Apps.unified.downloading')}
          </span>
        </span>
      );
    }
    if (status.isRunning) {
      return (
        <span className="inline-flex shrink-0 items-center">
          <span className="h-2 w-2 rounded-full bg-[var(--nimi-status-success)]" aria-hidden="true" />
          <span className="sr-only">{t('Apps.runState.running')}</span>
        </span>
      );
    }
    if (status.needsRepair) {
      return (
        <span className="inline-flex shrink-0 items-center gap-1">
          {status.webOpenable ? (
            <Tooltip content={t('Apps.unified.webBadge')} placement="top">
              <span className="inline-flex shrink-0 items-center text-[var(--nimi-action-primary-bg)]">
                <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sr-only">{t('Apps.unified.webBadge')}</span>
              </span>
            </Tooltip>
          ) : null}
          <Tooltip content={t('Apps.unified.repairBadge')} placement="top">
            <span className="inline-flex shrink-0 items-center text-[var(--nimi-status-warning)]">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only">{t('Apps.unified.repairBadge')}</span>
            </span>
          </Tooltip>
        </span>
      );
    }
    if (status.isBundledZhiyu) {
      return (
        <Tooltip content={t('Apps.unified.bundledBadge')} placement="top">
          <span className="inline-flex shrink-0 items-center text-[var(--nimi-action-primary-bg)]">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span className="sr-only">{t('Apps.unified.bundledBadge')}</span>
          </span>
        </Tooltip>
      );
    }
    if (status.stateKind === 'web-ready-desktop-uninstalled' || status.stateKind === 'web-only') {
      const label = status.stateKind === 'web-ready-desktop-uninstalled'
        ? t('Apps.unified.webReadyDesktopUninstalled')
        : t('Apps.unified.webBadge');
      return (
        <Tooltip content={label} placement="top">
          <span className="inline-flex shrink-0 items-center text-[var(--nimi-action-primary-bg)]">
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sr-only">{label}</span>
          </span>
        </Tooltip>
      );
    }
    if (!status.readyToOpen) {
      return (
        <Tooltip content={t('Apps.unified.availableBadge')} placement="top">
          <span className="inline-flex shrink-0 items-center text-[color:var(--nimi-text-muted)]">
            <Download className="h-3 w-3" aria-hidden="true" />
            <span className="sr-only">{t('Apps.unified.availableBadge')}</span>
          </span>
        </Tooltip>
      );
    }
    return null;
  };

  return (
    <DesktopModuleSidebar
      ref={sidebarRef}
      searchInputRef={searchInputRef}
      label={t('Navigation.apps')}
      selectionKey={selectedProductSlug ?? selectedEntryKey}
      collapseQuery="(max-width: 1099px)"
      data-testid="apps-sidebar"
    >
      <div className="desktop-sidebar__header flex min-w-0 items-center justify-between gap-2">
        <button
          type="button"
          data-testid="apps-rail-home"
          aria-current={!hasSelection ? 'page' : undefined}
          aria-label={t('Apps.unified.homeAria')}
          onClick={() => {
            onGoHome();
            closeSidebar();
          }}
          data-active={!hasSelection}
          className="desktop-sidebar__row flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-semibold text-[var(--nimi-text-primary)]"
        >
          <Home className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{t('Apps.unified.homeButton')}</span>
        </button>
        <p className="shrink-0 text-right text-xs leading-4 text-[var(--nimi-text-secondary)]">
          {t('Apps.inventoryCount', { count: totalCount })}
        </p>
      </div>

      <div className="desktop-sidebar__search flex items-center" data-testid="apps-sidebar-search">
        <SearchField
          ref={searchInputRef}
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onSearchChange('');
          }}
          onClear={() => onSearchChange('')}
          clearLabel={t('Apps.sidebar.clearSearch')}
          clearButtonTestId="apps-search-clear"
          placeholder={t('Apps.sidebar.searchPlaceholder')}
          aria-label={t('Apps.sidebar.searchLabel')}
          className="min-w-0 flex-1"
        />
        <Tooltip content={t('Apps.unified.readyToOpenTooltip')} placement="bottom">
          <IconButton
            data-testid="apps-filter-installed-toggle"
            icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
            tone={readyOnly ? 'primary' : 'ghost'}
            active={readyOnly}
            size="sm"
            aria-label={t('Apps.unified.readyToOpen')}
            aria-pressed={readyOnly}
            onClick={onToggleReadyOnly}
            className="desktop-sidebar__icon-action shrink-0"
          />
        </Tooltip>
        <Popover>
          <Tooltip content={t('Apps.library.filterLabel')} placement="bottom">
            <PopoverTrigger asChild>
              <IconButton
                data-testid="apps-filter-menu"
                icon={<ListFilter className="h-3.5 w-3.5" aria-hidden="true" />}
                tone={filterId !== 'all' && filterId !== 'installed' ? 'primary' : 'ghost'}
                active={filterId !== 'all' && filterId !== 'installed'}
                size="sm"
                aria-label={t('Apps.library.filterLabel')}
                className="desktop-sidebar__icon-action shrink-0"
              />
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent align="end" sideOffset={6} className="p-1">
            <ActionMenu items={filterMenuItems} ariaLabel={t('Apps.library.filterLabel')} />
          </PopoverContent>
        </Popover>
      </div>

      {genres.length > 0 && (
        <div className="px-2 pb-1.5">
          <SelectField
            data-testid="apps-rail-genre-filter"
            aria-label={t('Apps.unified.genreFilterLabel')}
            value={genreFilter ?? '__all__'}
            onValueChange={(nextValue) => onGenreChange(nextValue === '__all__' ? undefined : nextValue)}
            className="h-8 min-h-8 w-full text-xs"
            options={[
              { value: '__all__', label: t('Apps.unified.allGenres') },
              ...genres.map((genre) => ({
                value: genre.id,
                label: sfStorefrontText(genre.label, language, 'en'),
              })),
            ]}
          />
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block" contentClassName="desktop-sidebar__body">
        {inventoryError && (
          <div className="px-2 py-4">
            <p role="alert" className="text-xs leading-5 text-[var(--nimi-status-danger)]">
              {t('Apps.inventoryReadFailed')}
            </p>
            <details className="mt-1 break-words text-xs text-[var(--nimi-text-muted)]">
              <summary>{t('Apps.detail.technicalTitle')}</summary>
              {inventoryError}
            </details>
            <Button data-testid="apps-retry-projection" tone="secondary" size="sm" className="mt-3" onClick={onRetry}>
              {t('Developer.developerModeRetry')}
            </Button>
          </div>
        )}
        {projection === null && directory.status === 'loading' ? (
          <div className="space-y-1.5 px-1 py-2" aria-label={t('Apps.loading')}>
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="h-8 animate-pulse motion-reduce:animate-none rounded-lg bg-[color-mix(in_srgb,var(--nimi-surface-active)_64%,transparent)]" />
            ))}
          </div>
        ) : totalCount === 0 ? !inventoryError && (
          <div className="px-2 py-6 text-center">
            <SearchX className="mx-auto h-5 w-5 text-[var(--nimi-text-muted)]" aria-hidden="true" />
            <p className="mt-2 text-xs leading-5 text-[color:var(--nimi-text-muted)]">
              {t('Apps.sidebar.noResultsDescription')}
            </p>
            {(searching || filterId !== 'all' || genreFilter) && (
              <Button data-testid="apps-rail-reset-filters" tone="ghost" size="sm" className="mt-2" onClick={onResetFilters}>
                {t(searching ? 'Apps.sidebar.clearSearch' : 'Apps.library.clearFilters')}
              </Button>
            )}
          </div>
        ) : (
          <div className="desktop-sidebar__groups" data-app-rail-list>
            {unifiedRows.length > 0 && (
              <section data-testid="apps-rail-unified-section" className="desktop-sidebar__items">
                {unifiedRows.map((item) => {
                  const active = Boolean(
                    (selectedProductSlug && item.slug === selectedProductSlug)
                    || (selectedEntryKey && item.status.verifiedEntry?.identity.entryKey === selectedEntryKey),
                  );
                  const muted = !item.status.readyToOpen;
                  return (
                    <div
                      key={item.appId}
                      className="desktop-sidebar__row-surface flex w-full min-w-0 items-center transition-colors"
                      data-active={active}
                      data-ready-to-open={item.status.readyToOpen ? 'true' : 'false'}
                      data-state-kind={item.status.stateKind}
                    >
                      <button
                        type="button"
                        data-app-row
                        data-testid={`apps-rail-app-${item.appId}`}
                        aria-current={active ? 'page' : undefined}
                        onKeyDown={onKeyDown}
                        onClick={() => {
                          if (directory.status === 'loaded' && item.slug) {
                            onSelectProductSlug(item.slug);
                          } else if (item.status.verifiedEntry) {
                            onOpenLocalEntry(item.status.verifiedEntry.identity.entryKey);
                          } else if (item.status.isBundledZhiyu) {
                            onOpenBundledZhiyu();
                          } else {
                            return;
                          }
                          closeSidebar();
                        }}
                        className="desktop-sidebar__row flex min-w-0 flex-1 items-center text-left"
                      >
                        <AppArtworkIcon
                          appId={item.appId}
                          displayName={item.status.displayName}
                          iconUrl={item.iconUrl}
                          size="xs"
                          className={`desktop-sidebar__icon ${muted ? 'opacity-60' : ''}`}
                        />
                        <span className={`desktop-sidebar__label min-w-0 flex-1 ${muted
                          ? 'text-[color:var(--nimi-text-muted)]'
                          : item.status.isRunning
                            ? 'font-semibold text-[color:var(--nimi-text-primary)]'
                            : 'text-[color:var(--nimi-text-primary)]'
                        }`}>
                          {item.status.displayName}
                        </span>
                        {renderStatusCue(item.status)}
                      </button>
                    </div>
                  );
                })}
              </section>
            )}

            {localDevEntries.length > 0 && (
              <section
                data-testid="apps-rail-local-dev-section"
                aria-label={t('Apps.unified.localDevSection')}
                className="desktop-sidebar__items border-t border-[var(--nimi-border-subtle)] pt-2"
              >
                <h2 className="desktop-sidebar__section-label">{t('Apps.unified.localDevSection')}</h2>
                <div className="desktop-sidebar__items">
                  {localDevEntries.map((entry) => {
                    const active = selectedEntryKey === entry.identity.entryKey;
                    const visual = appRunVisualState(entry.run?.state ?? null);
                    return (
                      <div
                        key={entry.identity.entryKey}
                        className="desktop-sidebar__row-surface flex w-full min-w-0 items-center transition-colors"
                        data-active={active}
                      >
                        <button
                          type="button"
                          data-app-row
                          data-testid={`apps-rail-entry-${entry.identity.entryKey}`}
                          aria-current={active ? 'page' : undefined}
                          onKeyDown={onKeyDown}
                          onClick={() => {
                            onOpenLocalEntry(entry.identity.entryKey);
                            closeSidebar();
                          }}
                          className="desktop-sidebar__row flex min-w-0 flex-1 items-center text-left"
                        >
                          <AppArtworkIcon
                            appId={entry.identity.appId}
                            displayName={entry.identity.displayName}
                            iconUrl={entry.iconUrl}
                            size="xs"
                            className="desktop-sidebar__icon"
                          />
                          <span className="desktop-sidebar__label min-w-0 flex-1 text-[color:var(--nimi-text-primary)]">
                            {entry.identity.displayName}
                          </span>
                          {visual === 'running' ? (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--nimi-status-success)]" aria-hidden="true" />
                          ) : (
                            <Code2 className="h-3 w-3 shrink-0 text-[color:var(--nimi-text-muted)]" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {privateImportedEntries.length > 0 && (
              <section
                data-testid="apps-rail-private-imported-section"
                aria-label={t('Apps.unified.privateImportedSection')}
                className="desktop-sidebar__items border-t border-[var(--nimi-border-subtle)] pt-2"
              >
                <h2 className="desktop-sidebar__section-label">{t('Apps.unified.privateImportedSection')}</h2>
                <div className="desktop-sidebar__items">
                  {privateImportedEntries.map((entry) => {
                    const active = selectedEntryKey === entry.identity.entryKey;
                    const displayName = resolveEntryLocalizedName(entry, language) || entry.identity.displayName;
                    return (
                      <div
                        key={entry.identity.entryKey}
                        className="desktop-sidebar__row-surface flex w-full min-w-0 items-center transition-colors"
                        data-active={active}
                      >
                        <button
                          type="button"
                          data-app-row
                          data-testid={`apps-rail-entry-${entry.identity.entryKey}`}
                          aria-current={active ? 'page' : undefined}
                          onKeyDown={onKeyDown}
                          onClick={() => {
                            onOpenLocalEntry(entry.identity.entryKey);
                            closeSidebar();
                          }}
                          className="desktop-sidebar__row flex min-w-0 flex-1 items-center text-left"
                        >
                          <AppArtworkIcon
                            appId={entry.identity.appId}
                            displayName={displayName}
                            iconUrl={entry.iconUrl}
                            size="xs"
                            className="desktop-sidebar__icon"
                          />
                          <span className="desktop-sidebar__label min-w-0 flex-1 text-[color:var(--nimi-text-primary)]">
                            {displayName}
                          </span>
                          <PackageOpen className="h-3 w-3 shrink-0 text-[color:var(--nimi-text-muted)]" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </ScrollArea>

      {downloadsFooter}
    </DesktopModuleSidebar>
  );
}

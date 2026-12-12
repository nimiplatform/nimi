import { zhiyuIcon as zhiyuBundledIcon } from '@nimiplatform/zhiyu/home/icon';
import {
  useId,
  useMemo,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  Code2,
  Download,
  Globe,
  LoaderCircle,
  PackageOpen,
  Play,
  SearchX,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import {
  Button,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Tooltip,
  cn,
} from '@nimiplatform/kit/ui';
import { appName as sfAppName } from '@nimiplatform/storefront-ui';
import {
  storefrontImage as sfStorefrontImage,
  storefrontText as sfStorefrontText,
  type StorefrontCard as SfCard,
} from '@nimiplatform/storefront-ui/core';
import { DesktopModuleSidebar, DesktopSidebarSearch, type DesktopModuleSidebarHandle } from '../../../components/desktop-module-sidebar.js';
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

type RailFilterOption<T> = { readonly id: T; readonly label: string };

function RailFilterGroup<T extends string | undefined>({ label, options, value, onChange }: {
  readonly label: string;
  readonly options: readonly RailFilterOption<T>[];
  readonly value: T;
  readonly onChange: (id: T) => void;
}): ReactElement {
  const name = useId();
  return (
    <div role="radiogroup" aria-labelledby={name} className="grid grid-cols-2 items-center gap-x-1 gap-y-0.5">
      <span id={name} className="px-2 text-xs font-semibold text-[var(--nimi-text-muted)]">{label}</span>
      {options.map((option, index) => (
        <label key={option.id ?? ''} className={cn('cursor-pointer', index === 0 && 'justify-self-end')}>
          <input
            className="peer sr-only"
            type="radio"
            name={name}
            value={option.id ?? ''}
            checked={option.id === value}
            onChange={() => onChange(option.id)}
          />
          <span className={cn(
            'flex min-h-8 items-center justify-between gap-1 rounded-[var(--nimi-radius-sm)] px-2',
            'text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-secondary)] hover:bg-[var(--nimi-action-ghost-hover)]',
            'peer-checked:bg-[var(--nimi-surface-active)] peer-checked:text-[var(--nimi-text-primary)]',
            'peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--nimi-focus-ring-color)]',
          )}>
            {option.label}
            <Check className={cn('h-3.5 w-3.5 shrink-0', option.id !== value && 'invisible')} aria-hidden="true" />
          </span>
        </label>
      ))}
    </div>
  );
}

function RailSectionLabel({ children }: { children: string }): ReactElement {
  return (
    <h2 className="flex h-7 items-center gap-2 px-2 text-xs text-[var(--nimi-text-secondary)] after:h-px after:flex-1 after:bg-[var(--nimi-border-subtle)]">
      {children}
    </h2>
  );
}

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
  filterOptions,
  onFilterChange,
  onResetFilters,
  searchInputRef,
  sidebarRef,
  hostTarget,
  onSelectProductSlug,
  onOpenLocalEntry,
  onOpenBundledZhiyu,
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
  readonly filterOptions: readonly RailFilterOption<AppsRailFilterId>[];
  readonly onFilterChange: (id: AppsRailFilterId) => void;
  readonly onResetFilters: () => void;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly sidebarRef: RefObject<DesktopModuleSidebarHandle | null>;
  readonly hostTarget?: string | null;
  readonly onSelectProductSlug: (slug: string) => void;
  readonly onOpenLocalEntry: (entryKey: string) => void;
  readonly onOpenBundledZhiyu: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly downloadsFooter: ReactNode;
}): ReactElement {
  const { t, i18n } = useTranslation();
  const closeSidebar = () => sidebarRef.current?.close();
  const language = i18n.language;
  const inventoryError = projection?.status === 'error' ? projection.detail : projection?.runtimeError;
  const readyOnly = filterId === 'installed';
  const searching = searchQuery.trim() !== '';
  const filtering = filterId !== 'all' || Boolean(genreFilter);
  const genres = (directory.home?.taxonomy.genres ?? []).map((genre) => ({
    id: genre.id,
    label: sfStorefrontText(genre.label, language, 'en'),
  }));
  const activeFilters = [
    filterId !== 'all' && !readyOnly && filterOptions.find((option) => option.id === filterId)?.label,
    genreFilter && (genres.find((genre) => genre.id === genreFilter)?.label ?? genreFilter),
  ].filter(Boolean);
  const filterLabel = [t('Apps.library.filterLabel'), ...activeFilters].join(' · ');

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
      <DesktopSidebarSearch
        data-testid="apps-sidebar-search"
        ref={searchInputRef}
        value={searchQuery}
        onValueChange={onSearchChange}
        clearLabel={t('Apps.sidebar.clearSearch')}
        clearButtonTestId="apps-search-clear"
        label={t('Apps.sidebar.searchPlaceholder')}
        aria-keyshortcuts="Control+f Meta+f"
        results={{ count: totalCount, label: t('Apps.unified.matchingAppsTitle') }}
      >
        <Tooltip content={t('Apps.unified.readyToOpenTooltip')} placement="bottom">
          <IconButton
            data-testid="apps-filter-installed-toggle"
            icon={<Play className="h-4 w-4" fill={readyOnly ? 'currentColor' : 'none'} aria-hidden="true" />}
            active={readyOnly}
            size="sm"
            aria-label={t('Apps.unified.readyToOpen')}
            aria-pressed={readyOnly}
            onClick={() => onFilterChange(readyOnly ? 'all' : 'installed')}
            className="h-8 w-8 rounded-[var(--nimi-radius-sm)]"
          />
        </Tooltip>
        <Popover>
          <Tooltip content={filterLabel} placement="bottom">
            <PopoverTrigger asChild>
              <IconButton
                data-testid="apps-filter-menu"
                icon={
                  <>
                    <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                    {activeFilters.length > 0 && (
                      <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--nimi-action-primary-bg)] text-[10px] text-[var(--nimi-action-primary-text)]">
                        {activeFilters.length}
                      </span>
                    )}
                  </>
                }
                active={activeFilters.length > 0}
                size="sm"
                aria-label={filterLabel}
                className="relative h-8 w-8 rounded-[var(--nimi-radius-sm)]"
              />
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent side="right" align="start" sideOffset={12} className="max-h-[var(--radix-popover-content-available-height)] w-[22rem] space-y-2 overflow-y-auto p-2">
            <RailFilterGroup
              label={t('Apps.unified.status')}
              options={filterOptions}
              value={filterId}
              onChange={onFilterChange}
            />
            {(genres.length > 0 || genreFilter) && (
              <div data-testid="apps-rail-genre-filter" className="border-t border-[var(--nimi-border-subtle)] pt-2">
                <RailFilterGroup
                  label={t('Apps.unified.catalogGenre')}
                  options={[{ id: undefined, label: t('Apps.unified.allGenres') }, ...genres]}
                  value={genreFilter}
                  onChange={onGenreChange}
                />
              </div>
            )}
          </PopoverContent>
        </Popover>
      </DesktopSidebarSearch>

      <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block" contentClassName="desktop-sidebar__body">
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
              {t(filtering ? 'Apps.unified.emptyMatch' : 'Apps.sidebar.noResultsDescription')}
            </p>
            {(searching || filtering) && (
              <Button data-testid="apps-rail-reset-filters" tone="ghost" size="sm" className="mt-2" onClick={onResetFilters}>
                {t(filtering ? 'Apps.library.clearFilters' : 'Apps.sidebar.clearSearch')}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1" data-app-rail-list>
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
                        data-sidebar-result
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
                className="desktop-sidebar__items"
              >
                <RailSectionLabel>{t('Apps.unified.localDevSection')}</RailSectionLabel>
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
                          data-sidebar-result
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
                className="desktop-sidebar__items"
              >
                <RailSectionLabel>{t('Apps.unified.privateImportedSection')}</RailSectionLabel>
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
                          data-sidebar-result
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

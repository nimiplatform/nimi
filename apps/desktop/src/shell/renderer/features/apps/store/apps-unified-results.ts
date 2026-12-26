import { storefrontImage, type StorefrontCard, type StorefrontFilters } from '@nimiplatform/storefront-ui/core';
import { ReasonCode } from '@nimiplatform/sdk/runtime/wire-types';
import { actionPlanForEntry, appPolicyDenial, appsActionsLocked, type AppsPendingAction } from '../apps-card-actions.js';
import { appRunVisualState, entryNeedsAttention } from '../apps-card-fields.js';
import type { AppsRailFilterId } from '../apps-entry-groups.js';
import type { DesktopAppsEntry } from '../apps-panel-projection.js';
import { resolveEntryLocalizedName } from '../apps-storefront.js';
import { resolveUnifiedAppStatus, type UnifiedAppStatus } from '../apps-unified-model.js';
import type { UnifiedDirectoryState } from './apps-store-view.js';

export type AppsSourceFilter = 'all' | 'installed' | 'local_development' | 'user_imported';

function unifiedTierRank(status: UnifiedAppStatus): number {
  if (status.isRunning || status.runTransition !== null) return 0;
  if (status.activePackageJob) return 1;
  if (status.verifiedEntry?.committedRelease && !status.needsRepair) return 2;
  if (status.webOpenable) return 3;
  if (status.needsRepair) return 4;
  return 5;
}

type RailGroup = 'desktop' | 'progress' | 'web' | 'repair' | 'install' | 'unavailable';

function railGroup(status: UnifiedAppStatus): RailGroup {
  if (status.stateKind === 'blocked' || status.stateKind === 'unsupported') return 'unavailable';
  if (status.runTransition) return 'progress';
  if (status.isRunning || status.actionPlan?.primary?.id === 'launch') return 'desktop';
  // Web stays usable while the desktop copy needs repair or is being installed.
  if (status.webOpenable) return 'web';
  if (status.activePackageJob) return 'progress';
  if (status.needsRepair) return 'repair';
  if (status.stateKind === 'available-to-install' && status.desktopTarget) return 'install';
  return 'unavailable';
}

function supportsCarrier(product: StorefrontCard | null, status: UnifiedAppStatus, carrier: NonNullable<StorefrontFilters['carrier']>) {
  if (carrier === 'hosted-web') return status.webOpenable;
  if (!product) return carrier === 'desktop';
  return product.distribution_modes.includes(carrier)
    || (carrier === 'desktop' && Object.keys(product.pc_target_releases).length > 0);
}

// The rail and center share membership. Public cards keep directory order, while
// local registrations and imports retain their exact entry keys, even for the same App ID.
export function resolveUnifiedAppResults({
  directory, loadedEntries, pendingActions, language, hostTarget, searchQuery, filterId, genreFilter, carrierFilter,
  sourceFilter, shelfId,
}: {
  directory: UnifiedDirectoryState;
  loadedEntries: readonly DesktopAppsEntry[];
  pendingActions: readonly AppsPendingAction[];
  language: string;
  hostTarget?: string | null;
  searchQuery: string;
  filterId: AppsRailFilterId;
  sourceFilter: AppsSourceFilter;
  shelfId?: string | null;
  genreFilter?: string;
  carrierFilter?: StorefrontFilters['carrier'];
}) {
  const query = searchQuery.trim().toLowerCase();
  const matches = (parts: readonly string[]) => !query || parts.some(text => text.toLowerCase().includes(query));
  const shelf = directory.home?.shelves.find(item => item.id === shelfId);
  const scope = shelf && new Set(shelf.items.map(product => product.app_id));
  const hasFilters = Boolean(genreFilter || carrierFilter || filterId !== 'all' || sourceFilter !== 'all');
  const filtered = Boolean(query || hasFilters);
  const localOnly = (directory.status !== 'loading' && !directory.products.length && !genreFilter && !carrierFilter && !shelf)
    || sourceFilter === 'local_development' || sourceFilter === 'user_imported';
  const localEntries = loadedEntries.filter(entry => {
    if (scope || genreFilter || (carrierFilter && carrierFilter !== 'desktop')) return false;
    if (entry.identity.sourceClass === 'verified' || (sourceFilter !== 'all' && entry.identity.sourceClass !== sourceFilter)) return false;
    if (filterId === 'installed' && (actionPlanForEntry(entry).primary?.id !== 'launch'
      || appsActionsLocked(pendingActions, entry.identity.appId))) return false;
    if (filterId === 'running') {
      const visual = appRunVisualState(entry.run?.state ?? null);
      if (visual !== 'running' && visual !== 'starting') return false;
    } else if (filterId === 'updates') return false;
    else if (filterId === 'attention' && !entryNeedsAttention(entry) && actionPlanForEntry(entry).primary?.id !== 'repair') return false;
    return matches([
      entry.identity.displayName, resolveEntryLocalizedName(entry, language),
      entry.identity.appId, entry.localDevelopment?.selector ?? '',
    ]);
  });
  const localDevEntries = localEntries.filter(entry => entry.identity.sourceClass === 'local_development');
  const projectSelector = (entry: DesktopAppsEntry) => entry.localDevelopment && localDevEntries.some(other =>
    other.identity.appId === entry.identity.appId && other.identity.entryKey !== entry.identity.entryKey)
    ? entry.localDevelopment.selector : null;
  const privateImportedEntries = localEntries.filter(entry => entry.identity.sourceClass === 'user_imported');
  const statusByAppId = new Map<string, UnifiedAppStatus>();
  const rows = new Map<string, { appId: string; status: UnifiedAppStatus; iconUrl: string | null }>();
  const resolve = (appId: string, product: StorefrontCard | null) => resolveUnifiedAppStatus({
    appId, product: product && (directory.recentAt || directory.webUnavailable?.has(product.slug)) ? { ...product, web: null } : product,
    catalogTarget: directory.targets?.get(appId), allEntries: loadedEntries, pending: pendingActions, language, hostTarget,
  });
  function register(appId: string, product: StorefrontCard | null) {
    const status = resolve(appId, product);
    const installed = status.verifiedEntry;
    const name = !product && installed ? resolveEntryLocalizedName(installed, language) || status.displayName : status.displayName;
    statusByAppId.set(appId, status);
    if (sourceFilter === 'local_development' || sourceFilter === 'user_imported') return;
    if (sourceFilter === 'installed' && !installed?.committedRelease) return;
    if (scope && (!product || !scope.has(appId))) return;
    if (!product && !installed?.committedRelease && !status.activePackageJob) return;
    if (filterId === 'installed' && !status.readyToOpen) return;
    if (filterId === 'running' && !status.isRunning && !status.runTransition) return;
    if (filterId === 'updates' && !status.hasUpdate) return;
    if (filterId === 'attention' && !status.needsRepair && !(installed && entryNeedsAttention(installed))) return;
    if (genreFilter && product?.primary_genre !== genreFilter && !product?.secondary_genres.includes(genreFilter)) return;
    if (carrierFilter && !supportsCarrier(product, status, carrierFilter)) return;
    if (!matches(product ? [
      appId, product.slug, product.display_name, ...Object.values(product.names), ...Object.values(product.taglines),
      ...Object.values(product.summaries), ...product.tag_ids,
    ] : [appId, name])) return;
    const iconUrl = product ? storefrontImage(product.media.icon, language).url
      : installed?.iconUrl ?? null;
    rows.set(appId, { appId, status: { ...status, displayName: name }, iconUrl });
  }
  const blocked = new Set(loadedEntries.filter(entry => appPolicyDenial(entry)?.reasonCode === ReasonCode.APP_PACKAGE_POLICY_BLOCKED)
    .map(entry => entry.identity.appId));
  const visibleProduct = (product: StorefrontCard) => !product.blocked && product.active_revision !== null
    && !directory.unavailable?.has(product.slug)
    && !blocked.has(product.app_id) && !directory.targets?.get(product.app_id)?.policyBlocked
    && Boolean(product.web || product.pc_targets.length || product.bundled_target?.installers.length);
  const publicProducts = (shelf?.items ?? directory.products).filter(visibleProduct);
  for (const product of publicProducts) register(product.app_id, product);
  for (const entry of loadedEntries) {
    if (entry.identity.sourceClass === 'verified' && !statusByAppId.has(entry.identity.appId)) {
      register(entry.identity.appId, null);
    }
  }

  const unifiedRows = [...rows.values()].sort((a, b) => (
    unifiedTierRank(a.status) - unifiedTierRank(b.status)
    || a.status.displayName.localeCompare(b.status.displayName, language)
    || a.appId.localeCompare(b.appId)
  ));
  const railGroups: Partial<Record<RailGroup, typeof unifiedRows>> = {};
  for (const row of unifiedRows) {
    (railGroups[railGroup(row.status)] ??= []).push(row);
  }
  const productsById = new Map(publicProducts.map(product => [product.app_id, product]));
  const matchingProducts = publicProducts.filter(product => rows.has(product.app_id));
  return {
    resolve, visibleProduct, unifiedRows, railGroups, localDevEntries, privateImportedEntries, matchingProducts, filtered, statusByAppId, productsById,
    shelf, sourceFilter, carrierFilter, localOnly, hasFilters, projectSelector,
    showLocal: !scope && Boolean(query || filterId !== 'all' || sourceFilter !== 'all' || carrierFilter),
  };
}

export type UnifiedAppResults = ReturnType<typeof resolveUnifiedAppResults>;

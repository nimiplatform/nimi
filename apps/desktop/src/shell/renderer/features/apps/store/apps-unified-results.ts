import { zhiyuIcon } from '@nimiplatform/zhiyu/home/icon';
import { storefrontImage, type StorefrontCard, type StorefrontFilters } from '@nimiplatform/storefront-ui/core';
import { actionPlanForEntry, appsActionsLocked, type AppsPendingAction } from '../apps-card-actions.js';
import { appRunVisualState, entryNeedsAttention } from '../apps-card-fields.js';
import type { AppsRailFilterId } from '../apps-entry-groups.js';
import type { DesktopAppsEntry } from '../apps-panel-projection.js';
import { resolveEntryLocalizedName } from '../apps-storefront.js';
import { BUNDLED_ZHIYU_APP_ID, resolveUnifiedAppStatus, type UnifiedAppStatus } from '../apps-unified-model.js';
import type { UnifiedDirectoryState } from './apps-store-view.js';

export type AppsSourceFilter = 'all' | 'installed' | 'local_development' | 'user_imported';

function unifiedTierRank(status: UnifiedAppStatus): number {
  if (status.isRunning || status.runTransition !== null) return 0;
  if (status.activePackageJob) return 1;
  if (status.isBundledZhiyu) return 2;
  if (status.verifiedEntry?.committedRelease && !status.needsRepair) return 3;
  if (status.webOpenable) return 4;
  if (status.needsRepair) return 5;
  return 6;
}

function supportsCarrier(product: StorefrontCard | null, status: UnifiedAppStatus, carrier: NonNullable<StorefrontFilters['carrier']>) {
  if (carrier === 'hosted-web') return status.webOpenable;
  if (!product) return carrier === (status.isBundledZhiyu ? 'bundled' : 'desktop');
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
  const localOnly = !directory.products.length || sourceFilter === 'local_development' || sourceFilter === 'user_imported';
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
    appId, product, allEntries: loadedEntries, pending: pendingActions, language, hostTarget,
  });
  function register(appId: string, product: StorefrontCard | null) {
    const status = resolve(appId, product);
    const installed = status.verifiedEntry;
    const name = !product && installed ? resolveEntryLocalizedName(installed, language) || status.displayName : status.displayName;
    statusByAppId.set(appId, status);
    if (sourceFilter === 'local_development' || sourceFilter === 'user_imported') return;
    if (sourceFilter === 'installed' && !installed?.committedRelease && !status.isBundledZhiyu) return;
    if (scope && (!product || !scope.has(appId))) return;
    if (product?.blocked && !installed?.committedRelease) return;
    if (!product && installed?.catalogTarget?.policyBlocked && !installed.committedRelease) return;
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
      : installed?.iconUrl ?? (status.isBundledZhiyu ? zhiyuIcon : null);
    rows.set(appId, { appId, status: { ...status, displayName: name }, iconUrl });
  }
  for (const product of directory.products) register(product.app_id, product);
  for (const entry of loadedEntries) {
    if (entry.identity.sourceClass === 'verified' && !statusByAppId.has(entry.identity.appId)) {
      register(entry.identity.appId, null);
    }
  }
  if (!statusByAppId.has(BUNDLED_ZHIYU_APP_ID)) register(BUNDLED_ZHIYU_APP_ID, null);

  const unifiedRows = [...rows.values()].sort((a, b) => (
    unifiedTierRank(a.status) - unifiedTierRank(b.status)
    || a.status.displayName.localeCompare(b.status.displayName, language)
    || a.appId.localeCompare(b.appId)
  ));
  const productsById = new Map(directory.products.map(product => [product.app_id, product]));
  const matchingProducts = (shelf?.items ?? directory.products).flatMap(({ app_id }) => {
    const product = productsById.get(app_id);
    return product && rows.has(app_id) ? [product] : [];
  });
  return {
    unifiedRows, localDevEntries, privateImportedEntries, matchingProducts, filtered, statusByAppId, productsById,
    shelf, sourceFilter, localOnly, hasFilters, projectSelector,
    showLocal: !scope && Boolean(query || filterId !== 'all' || sourceFilter !== 'all' || carrierFilter),
  };
}

export type UnifiedAppResults = ReturnType<typeof resolveUnifiedAppResults>;

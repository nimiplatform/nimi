import { useAppsPackageManagement } from './apps-package-management.js';
import { useAppStore, useHomeNavigation, useHomeDestination, useHomeEntryKey } from '../../app-shell/providers/app-store.js';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import { useTranslation } from 'react-i18next';
import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import { buildAppsSearchDestination, isAppsCatalogListingDestination, navigateBackToAppsCatalog } from './apps-catalog-navigation.js';
import { AppsPanelView } from './apps-panel-view.js';
import { homeStorefrontDirectory } from './apps-storefront-directory.js';
import { readHomeRecentAppTimestamps, recordHomeRecentAppOpen } from '../home/home-recent-apps-model.js';
import type { AppsSourceFilter } from './store/apps-unified-results.js';
import { useAppsDirectory } from './use-apps-directory.js';
import { AppsLocalImportFeedback } from './apps-local-import.js';
import { packageJobKey } from './apps-downloads-observer.js';
import { uninstallOutcomeKey } from './apps-downloads-view.js';
import { resolveRequestedAppDetailEntry } from './apps-panel-projection.js';
import { AppPackageJobPhase } from '@nimiplatform/sdk/runtime/wire-types';

export function AppsPanel({
  storefrontDirectory = homeStorefrontDirectory,
  hostTarget,
  onOpenExternal,
}: {
  readonly storefrontDirectory?: StorefrontDirectory;
  readonly hostTarget?: string | null;
  readonly onOpenExternal?: (url: string) => Promise<void>;
} = {}): ReactElement {
  const navigation = useHomeNavigation();
  const { t } = useTranslation();
  const [sourceFilter, setSourceFilter] = useState<AppsSourceFilter>('all');
  const [directoryRefresh, setDirectoryRefresh] = useState(0);
  const accountKey = useAppStore(({ auth }) => (
    (auth.status === 'authenticated' || auth.status === 'refresh-pending') && auth.user?.id
      ? JSON.stringify([auth.user.realmEnvironmentId, auth.user.id])
      : null
  ));
  const savedOpens = useMemo(() => readHomeRecentAppTimestamps(accountKey), [accountKey]);
  const [webHistory, setWebHistory] = useState<{ account: string | null; times: Readonly<Record<string, number>> }>();
  const [webOpenFailed, setWebOpenFailed] = useState(false);
  const destination = useHomeDestination();
  const requestedDetailAppId = destination.appId ?? null;
  const requestedDetailEntryKey = destination.appEntryKey ?? null;
  const requestedDetailSection = destination.appSection ?? null;
  const requestedProductSlug = destination.appSlug ?? null;
  const {
    controller, downloads, localImport, handleCardAction,
    readPackageInfo, listApprovedCatalogTargets, uninstalledJobKey, setUninstalledJobKey,
  } = useAppsPackageManagement({
    selectedEntryKey: requestedDetailEntryKey, selectedAppId: requestedDetailAppId, selectedProductSlug: requestedProductSlug,
  });
  const {
    projection, searchQuery, actionError, pendingActions, installConfirmation,
    setSearchQuery, retryProjection, acknowledgeAIConfigMutation, confirmInstall, cancelInstall,
  } = controller;
  const currentHost = projection?.status === 'loaded' ? projection.hostTarget ?? hostTarget : hostTarget;
  const unifiedDirectory = useAppsDirectory(storefrontDirectory, {
    q: sourceFilter === 'all' ? destination.appsSearch?.trim() : undefined,
    genre: destination.appsGenre, carrier: destination.appsCarrier,
  }, directoryRefresh, currentHost, listApprovedCatalogTargets, requestedProductSlug, controller.runtimeChange);
  const times = webHistory?.account === accountKey ? webHistory.times : savedOpens;
  const recentWebApps = useMemo(
    () => unifiedDirectory.recentAt ? [] : unifiedDirectory.products
      .filter((p) => !p.blocked && !unifiedDirectory.targets?.get(p.app_id)?.policyBlocked
        && !unifiedDirectory.webUnavailable?.has(p.slug) && p.web && times['web:' + p.app_id])
      .sort((a, b) => times['web:' + b.app_id]! - times['web:' + a.app_id]!),
    [unifiedDirectory.products, unifiedDirectory.recentAt, unifiedDirectory.targets, unifiedDirectory.webUnavailable, times],
  );
  const openExternal = async (url: string) => {
    setWebOpenFailed(false);
    await (onOpenExternal ?? openExternalUrl)(url);
    const product = unifiedDirectory.products.find((p) => !p.blocked && p.web?.url === url);
    if (product) setWebHistory({ account: accountKey, times: recordHomeRecentAppOpen(accountKey, 'web:' + product.app_id) });
  };
  const navigationEntryKey = useHomeEntryKey();
  const isCatalogListing = isAppsCatalogListingDestination(destination);
  const currentDetailKey = requestedProductSlug
    ? `slug:${requestedProductSlug}`
    : requestedDetailAppId
      ? `app:${requestedDetailAppId}:${requestedDetailEntryKey ?? ''}`
      : null;
  const prevSelectionRef = useRef<{
    readonly wasCatalog: boolean;
    readonly detailKey: string | null;
  } | null>(null);
  const enteredDetailFromCatalogRef = useRef(false);

  useEffect(() => {
    const prev = prevSelectionRef.current;
    if (isCatalogListing) {
      enteredDetailFromCatalogRef.current = false;
    } else if (prev) {
      if (prev.wasCatalog) {
        enteredDetailFromCatalogRef.current = true;
      } else if (prev.detailKey !== currentDetailKey) {
        enteredDetailFromCatalogRef.current = false;
      }
    }
    prevSelectionRef.current = {
      wasCatalog: isCatalogListing,
      detailKey: currentDetailKey,
    };
  }, [isCatalogListing, currentDetailKey, navigationEntryKey]);

  // A link that names an App with several sources lists those sources for the
  // user to choose; it never guesses one.
  const selectedEntry = requestedDetailAppId && projection?.status === 'loaded'
    ? resolveRequestedAppDetailEntry(projection.entries, requestedDetailAppId, requestedDetailEntryKey) : null;
  const detailEntryKey = selectedEntry?.identity.entryKey ?? null;
  const sources = requestedDetailAppId && projection?.status === 'loaded' ? projection.entries.filter(entry => entry.identity.appId === requestedDetailAppId) : [];
  const sourceChoice = !detailEntryKey && !requestedDetailEntryKey && sources.length > 1 ? sources[0]!.identity.displayName || requestedDetailAppId : null;

  const uninstalledJob = downloads.jobs.find((job) => job.phase === AppPackageJobPhase.COMPLETED && packageJobKey(job) === uninstalledJobKey);

  const prevDestinationSearchRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const next = destination.appsSearch;
    if (prevDestinationSearchRef.current !== next) {
      prevDestinationSearchRef.current = next;
      setSearchQuery(next ?? '');
    }
  }, [destination.appsSearch, setSearchQuery]);

  const effectiveAppsSearch = sourceFilter === 'all' ? searchQuery.trim() || destination.appsSearch : undefined;
  const changeSearch = (value: string, resetFilters = false) => {
    setSearchQuery(value);
    if (sourceFilter !== 'all' && !resetFilters) return;
    void navigation.replace(buildAppsSearchDestination(destination, value, {
      choosingSource: Boolean(sourceChoice), resetFilters,
    }));
  };

  return (
    <div data-testid="apps-panel" className="flex min-h-0 flex-1 flex-col">
      {uninstalledJob ? <InlineAlert tone={uninstalledJob.reasonCode === 'program-cleanup-pending' ? 'warning' : 'info'} className="mx-4 mt-2" role="status">
        <span>{t(uninstallOutcomeKey(uninstalledJob.reasonCode), { app: uninstalledJob.displayName || uninstalledJob.appId })}</span>
        <Button tone="ghost" size="sm" onClick={() => setUninstalledJobKey(null)}>{t('Common.close')}</Button>
      </InlineAlert> : null}
      <AppsLocalImportFeedback state={localImport} entries={projection?.status === 'loaded' ? projection.entries : []} />
      {webOpenFailed && <InlineAlert tone="warning">{t('Apps.store.openFailed')}</InlineAlert>}
      <AppsPanelView
        unifiedDirectory={unifiedDirectory}
        sourceFilter={sourceFilter}
        onSourceChange={(source) => {
          setSourceFilter(source);
          if (source === 'all') changeSearch('');
        }}
        selectedProductSlug={requestedProductSlug}
        destination={destination}
        navigation={navigation}
        hostTarget={currentHost}
        onOpenExternal={openExternal}
        recentWeb={{
          products: recentWebApps,
          open: (url) => { void openExternal(url).catch(() => setWebOpenFailed(true)); },
        }}
        genreFilter={destination.appsGenre}
        carrierFilter={destination.appsCarrier}
        onGenreChange={(appsGenre) => void navigation.replace({
          id: 'apps',
          appsGenre,
          appsCarrier: destination.appsCarrier,
          appsSearch: effectiveAppsSearch,
        })}
        onCarrierChange={(appsCarrier) => void navigation.replace({
          id: 'apps',
          appsGenre: destination.appsGenre,
          appsCarrier,
          appsSearch: effectiveAppsSearch,
        })}
        onResetCatalogFilters={() => changeSearch('', true)}
        onSelectProductSlug={(appSlug) => void navigation.push({
          id: 'apps',
          appSlug,
          appsGenre: destination.appsGenre,
          appsCarrier: destination.appsCarrier,
          appsSearch: effectiveAppsSearch,
        })}
        downloads={downloads}
        projection={projection}
        searchQuery={sourceChoice ? requestedDetailAppId! : searchQuery}
        onSearchChange={changeSearch}
        sourceChoiceNotice={sourceChoice && !detailEntryKey ? t('Apps.chooseSource', { app: sourceChoice }) : null}
        selectedEntryKey={detailEntryKey}
        requestedDetailSection={
          requestedDetailAppId === selectedEntry?.identity.appId ? requestedDetailSection : null
        }
        navigationEntryKey={navigationEntryKey}
        onCardAction={handleCardAction}
        onBack={() => {
          navigateBackToAppsCatalog(navigation, destination, enteredDetailFromCatalogRef.current);
        }}
        onImportLocal={() => void localImport.choose()}
        onOpenDeveloperMode={() => {
          void navigation.push({ id: 'settings', settingsSection: 'developer' });
        }}
        onRefreshInstallCatalog={controller.refreshInstallCatalog}
        onRetry={() => {
          setDirectoryRefresh(value => value + 1);
          void downloads.observer.refresh().then(retryProjection);
        }}
        onAIConfigChanged={acknowledgeAIConfigMutation}
        actionError={actionError}
        pendingActions={pendingActions}
        installConfirmation={installConfirmation}
        onConfirmInstall={confirmInstall}
        onCancelInstall={cancelInstall}
        readPackageInfo={readPackageInfo}
      />
    </div>
  );
}

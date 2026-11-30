import { useAppStore, useHomeNavigation, useHomeDestination, useHomeEntryKey } from '../../app-shell/providers/app-store.js';
import type { GetAppPackageInfoRequest } from '@nimiplatform/sdk/runtime/wire-types';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { openExternalUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import { useTranslation } from 'react-i18next';
import type { StorefrontDirectory } from '@nimiplatform/storefront-ui';
import type { StorefrontCard, StorefrontHome } from '@nimiplatform/storefront-ui/core';
import type { HomeDestination, HomeNavigation } from '../../app-shell/providers/home-navigation.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import type { AppCardActionId } from './apps-card-actions.js';
import { useAppsPanelController } from './apps-panel-controller.js';
import { AppsPanelView } from './apps-panel-view.js';
import { homeStorefrontDirectory } from './apps-storefront-directory.js';
import { readHomeRecentAppTimestamps, recordHomeRecentAppOpen } from '../home/home-recent-apps-model.js';
import type { UnifiedDirectoryState } from './store/apps-store-view.js';
import { startAppsPackageInstall, startAppsPackageUpdate } from './apps-install-runtime.js';
import { finishInstalledAppUninstall } from './apps-installed-bridge.js';
import { AppsLocalImportFeedback, useAppsLocalImport } from './apps-local-import.js';
import { packageJobKey } from './apps-downloads-observer.js';
import { useAppsDownloads } from './apps-downloads-context.js';
import { catalogTargetMatchesJob, uninstallOutcomeKey } from './apps-downloads-view.js';
import { resolveRequestedAppDetailEntry, timestampUnixMs, type DesktopAppsCatalogReadOptions, type DesktopAppsEntry } from './apps-panel-projection.js';
import { AppPackageJobPhase, AppPackageJobKind, AppPackageSourceClass, ReasonCode, type AppPackageJob, type CancelAppPackageJobResponse } from '@nimiplatform/sdk/runtime/wire-types';

export function assertCanceledPackageJobResponse(
  requested: AppPackageJob,
  response: CancelAppPackageJobResponse,
): void {
  const returned = response.job;
  const sameJobId = returned
    && returned.jobId.length === requested.jobId.length
    && returned.jobId.every((value, index) => value === requested.jobId[index]);
  if (
    response.reasonCode !== ReasonCode.ACTION_EXECUTED
    || !returned
    || !sameJobId
    || returned.phase !== AppPackageJobPhase.CANCELED
  ) {
    throw new Error(`Runtime rejected App package job cancellation: ${String(response.reasonCode)}`);
  }
}

export function isAppsCatalogListingDestination(destination: HomeDestination): boolean {
  return destination.id === 'apps'
    && !destination.appSlug
    && !destination.appId
    && !destination.appEntryKey;
}

export function buildAppsCatalogReturnDestination(destination: HomeDestination): HomeDestination {
  return {
    id: 'apps',
    ...(destination.appsGenre ? { appsGenre: destination.appsGenre } : {}),
    ...(destination.appsCarrier ? { appsCarrier: destination.appsCarrier } : {}),
    ...(destination.appsSearch ? { appsSearch: destination.appsSearch } : {}),
  };
}

export function navigateBackToAppsCatalog(
  navigation: HomeNavigation,
  destination: HomeDestination,
  enteredFromAppsCatalog: boolean,
): void {
  if (enteredFromAppsCatalog && navigation.getSnapshot().canGoBack) {
    void navigation.back();
    return;
  }
  void navigation.push(buildAppsCatalogReturnDestination(destination));
}

export function dispatchAppsPanelCardAction(input: {
  readonly entryKey: string;
  readonly appId: string;
  readonly action: AppCardActionId;
  readonly navigation: HomeNavigation;
  readonly runCardAction: (entryKey: string, action: AppCardActionId) => void;
}): void {
  if (input.action === 'details' || input.action === 'open-ai-config') {
    const origin = input.navigation.getSnapshot().current.destination;
    const section = input.action === 'open-ai-config' ? 'ai-models'
      : origin.id === 'apps' && origin.appId === input.appId && !origin.appEntryKey ? origin.appSection : undefined;
    void input.navigation.push({
      id: 'apps',
      appId: input.appId,
      appSection: section,
      appEntryKey: input.entryKey,
      ...(origin.id === 'apps' && origin.appsGenre ? { appsGenre: origin.appsGenre } : {}),
      ...(origin.id === 'apps' && origin.appsCarrier ? { appsCarrier: origin.appsCarrier } : {}),
      ...(origin.id === 'apps' && origin.appsSearch ? { appsSearch: origin.appsSearch } : {}),
    });
    return;
  }
  input.runCardAction(input.entryKey, input.action);
}

export function AppsPanel({
  downloadsOnly = false,
  storefrontDirectory = homeStorefrontDirectory,
  hostTarget,
  onOpenExternal,
  onOpenBundledZhiyu,
}: {
  readonly downloadsOnly?: boolean;
  readonly storefrontDirectory?: StorefrontDirectory;
  readonly hostTarget?: string | null;
  readonly onOpenExternal?: (url: string) => Promise<void>;
  readonly onOpenBundledZhiyu?: () => Promise<void>;
} = {}): ReactElement {
  const navigation = useHomeNavigation();
  const { t } = useTranslation();
  const downloads = useAppsDownloads();
  const [uninstalledJobKey, setUninstalledJobKey] = useState<string | null>(null);
  const [directoryRefresh, setDirectoryRefresh] = useState(0);
  const accountKey = useAppStore(({ auth }) => (
    (auth.status === 'authenticated' || auth.status === 'refresh-pending') && auth.user?.id
      ? JSON.stringify([auth.user.realmEnvironmentId, auth.user.id])
      : null
  ));
  const savedOpens = useMemo(() => readHomeRecentAppTimestamps(accountKey), [accountKey]);
  const [webHistory, setWebHistory] = useState<{ account: string | null; times: Readonly<Record<string, number>> }>();
  const [webOpenFailed, setWebOpenFailed] = useState(false);
  const [unifiedDirectory, setUnifiedDirectory] = useState<UnifiedDirectoryState>(() => ({
    status: 'loading',
    home: null,
    products: [],
    api: storefrontDirectory,
  }));
  if (!downloads) throw new Error('APPS_DOWNLOADS_PROVIDER_MISSING');
  const times = webHistory?.account === accountKey ? webHistory.times : savedOpens;
  const recentWebApps = useMemo(
    () => unifiedDirectory.products
      .filter((p) => !p.blocked && p.web && times['web:' + p.app_id])
      .sort((a, b) => times['web:' + b.app_id]! - times['web:' + a.app_id]!),
    [unifiedDirectory.products, times],
  );
  const openExternal = async (url: string) => {
    setWebOpenFailed(false);
    await (onOpenExternal ?? openExternalUrl)(url);
    const product = unifiedDirectory.products.find((p) => !p.blocked && p.web?.url === url);
    if (product) setWebHistory({ account: accountKey, times: recordHomeRecentAppOpen(accountKey, 'web:' + product.app_id) });
  };
  const sdk = useDesktopRendererSdk();
  const destination = useHomeDestination();
  const requestedDetailAppId = destination.appId ?? null;
  const requestedDetailEntryKey = destination.appEntryKey ?? null;
  const requestedDetailSection = destination.appSection ?? null;
  const requestedProductSlug = destination.appSlug ?? null;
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

  useEffect(() => {
    if (downloadsOnly) return;
    const abort = new AbortController();
    let active = true;
    setUnifiedDirectory((prev) => ({
      ...prev,
      status: prev.products.length > 0 ? 'loaded' : 'loading',
      api: storefrontDirectory,
    }));
    void (async () => {
      try {
        const [homeResult, firstPage] = await Promise.all([
          storefrontDirectory.home(abort.signal).catch(() => null),
          storefrontDirectory.list({ limit: 50 }, abort.signal),
        ]);
        const collected: StorefrontCard[] = [...firstPage.products];
        let cursor = firstPage.next;
        let pages = 1;
        while (cursor && pages < 4 && !abort.signal.aborted) {
          const nextPage = await storefrontDirectory.list({ limit: 50, after: cursor }, abort.signal);
          collected.push(...nextPage.products);
          cursor = nextPage.next;
          pages += 1;
        }
        if (!active || abort.signal.aborted) return;
        const home: StorefrontHome | null = homeResult;
        setUnifiedDirectory({
          status: collected.length > 0 || home ? 'loaded' : 'fallback',
          home,
          products: collected,
          api: storefrontDirectory,
        });
      } catch {
        // Before Phase D cutover (live v1 returns 404) or while offline,
        // degrade seamlessly to Runtime catalog + bundled Zhiyu + installed apps.
        if (!active || abort.signal.aborted) return;
        setUnifiedDirectory({
          status: 'fallback',
          home: null,
          products: [],
          api: storefrontDirectory,
        });
      }
    })();
    return () => {
      active = false;
      abort.abort();
    };
  }, [downloadsOnly, storefrontDirectory, directoryRefresh]);

  const readAppAIConfig = useCallback(
    (appId: string, options: { readonly timeoutMs: number; readonly signal: AbortSignal }) => (
      sdk.accountProduct().appAIConfig(appId).get(options)
    ),
    [sdk],
  );
  const readPackageInfo = useCallback(async (request: GetAppPackageInfoRequest) => {
    const response = await sdk.machineProduct().apps.getAppPackageInfo(request);
    if (response.reasonCode !== ReasonCode.ACTION_EXECUTED || !response.info) throw new Error('App information is unavailable');
    return response.info;
  }, [sdk]);
  const listCommittedReleases = useCallback(async () => {
    const response = await sdk.machineProduct().apps.listCommittedAppReleases({});
    if (response.reasonCode !== ReasonCode.ACTION_EXECUTED) {
      throw new Error(`Runtime rejected committed App releases list: ${String(response.reasonCode)}`);
    }
    return response.releases;
  }, [sdk]);
  const listApprovedCatalogTargets = useCallback(async (options?: DesktopAppsCatalogReadOptions) => {
    const response = await sdk.machineProduct().apps.listApprovedAppCatalogTargets({
      forceRefresh: Boolean(options?.forceRefresh),
      awaitRefresh: Boolean(options?.awaitRefresh),
    });
    if (response.reasonCode !== ReasonCode.ACTION_EXECUTED) {
      throw new Error(`Runtime rejected approved App Catalog: ${String(response.reasonCode)}`);
    }
    return {
      targets: response.targets,
      stale: response.stale,
      updatedAtUnixMs: timestampUnixMs(response.updatedAt) || null,
      refreshInProgress: response.refreshInProgress,
    };
  }, [sdk]);
  const startInstall = useCallback((approvedTargetSelector: Uint8Array) => (
    startAppsPackageInstall(sdk.machineProduct().apps.startAppPackageInstall, approvedTargetSelector)
      .finally(downloads.observer.refreshAfterMutation)
  ), [sdk, downloads.observer]);
  const startUpdate = useCallback((approvedTargetSelector: Uint8Array, launchSelector: Uint8Array, installedVersion: string) => (
    startAppsPackageUpdate(sdk.machineProduct().apps.startAppPackageUpdate, approvedTargetSelector, launchSelector, installedVersion)
      .finally(downloads.observer.refreshAfterMutation)
  ), [sdk, downloads.observer]);
  const cancelPackageJob = useCallback(async (job: AppPackageJob) => {
    const response = await sdk.machineProduct().apps.cancelAppPackageJob({
      jobId: job.jobId,
      expectedPhase: job.phase,
      reasonCode: 'user-canceled',
    }).finally(downloads.observer.refreshAfterMutation);
    assertCanceledPackageJobResponse(job, response);
  }, [sdk, downloads.observer]);
  const uninstall = useCallback(async (entry: DesktopAppsEntry) => {
    const release = entry.committedRelease;
    if (!release) throw new Error('App is not installed');
    const selector = release.launchSelector.slice();
    const response = await sdk.machineProduct().apps.startAppPackageUninstall({ launchSelector: selector });
    const job = response.job;
    if (response.reasonCode !== ReasonCode.ACTION_EXECUTED || !job || job.jobId.length === 0
      || job.appId !== entry.identity.appId || job.targetRef !== release.releaseRef || job.kind !== AppPackageJobKind.UNINSTALL
      || job.sourceClass !== release.sourceClass || job.phase !== AppPackageJobPhase.QUEUED) {
      throw new Error('Runtime did not reserve the exact App uninstall');
    }
    try {
      await finishInstalledAppUninstall(job.jobId.slice(), selector);
      setUninstalledJobKey(packageJobKey(job));
    } catch (error) {
      const current = await sdk.machineProduct().apps.getAppPackageJob({ jobId: job.jobId }).catch(() => null);
      if (current?.job?.phase === AppPackageJobPhase.QUEUED && current.job.cancelable) {
        await sdk.machineProduct().apps.cancelAppPackageJob({ jobId: job.jobId, expectedPhase: AppPackageJobPhase.QUEUED, reasonCode: 'uninstall-not-completed' }).catch(() => undefined);
      }
      throw error;
    } finally {
      await downloads.observer.refreshAfterMutation();
    }
  }, [sdk, downloads.observer]);
  const repairProgram = useCallback(async (entry: DesktopAppsEntry) => {
    const release = entry.committedRelease;
    if (!release) throw new Error('App registration unavailable');
    const client = sdk.machineProduct().apps;
    const request = { launchSelector: release.launchSelector };
    const response = await client.startAppPackageRepair(request);
    const job = response.job;
    if (response.reasonCode !== ReasonCode.ACTION_EXECUTED || !job?.jobId.length || job.kind !== AppPackageJobKind.REPAIR
      || job.appId !== release.appId || job.sourceClass !== release.sourceClass || job.targetRef !== release.releaseRef) {
      throw new Error('Runtime did not start the exact App repair');
    }
    await downloads.observer.refreshAfterMutation();
  }, [sdk, downloads.observer]);
  const controller = useAppsPanelController({
    repairProgram,
    selectedEntryKey: requestedDetailEntryKey,
    cancelPackageJob,
    listApprovedCatalogTargets,
    startInstall,
    startUpdate,
    uninstall,
    listCommittedReleases,
    listPackageJobs: downloads.observer.readJobs,
    readAppAIConfig,
    readPackageInfo,
  });
  const {
    projection,
    searchQuery,
    actionError,
    pendingActions,
    installConfirmation,
    runCardAction,
    setSearchQuery,
    retryProjection,
    refreshInstallCatalog,
    acknowledgeAIConfigMutation,
    confirmInstall,
    cancelInstall,
  } = controller;
  const getLocalImportClient = useCallback(() => sdk.machineProduct().apps, [sdk]);
  const localImportStarted = useCallback((job: AppPackageJob) => {
    void navigation.replace({ id: 'apps' });
    void downloads.observer.refreshAfterMutation();
    downloads.openDownloads(packageJobKey(job));
  }, [navigation, downloads.observer, downloads.openDownloads]);
  const localImport = useAppsLocalImport(getLocalImportClient, localImportStarted, listCommittedReleases);
  const handleCardAction = useCallback((entryKey: string, action: AppCardActionId): void => {
    if (action === 'details' || action === 'open-ai-config') downloads.showLibrary();
    const entry = projection?.status === 'loaded'
      ? projection.entries.find((candidate) => candidate.identity.entryKey === entryKey)
      : null;
    if (!entry) return;
    if ((action === 'update' || action === 'repair') && entry.committedRelease?.sourceClass === AppPackageSourceClass.USER_IMPORTED) {
      void localImport.choose({ release: entry.committedRelease, action });
      return;
    }
    dispatchAppsPanelCardAction({
      entryKey,
      appId: entry.identity.appId,
      action,
      navigation,
      runCardAction,
    });
  }, [downloads.showLibrary, projection, runCardAction, navigation, localImport.choose]);

  // A link that names an App with several sources lists those sources for the
  // user to choose; it never guesses one.
  const selectedEntry = requestedDetailAppId && projection?.status === 'loaded'
    ? resolveRequestedAppDetailEntry(projection.entries, requestedDetailAppId, requestedDetailEntryKey) : null;
  const detailEntryKey = selectedEntry?.identity.entryKey ?? null;
  const sources = requestedDetailAppId && projection?.status === 'loaded' ? projection.entries.filter(entry => entry.identity.appId === requestedDetailAppId) : [];
  const sourceChoice = !detailEntryKey && !requestedDetailEntryKey && sources.length > 1 ? sources[0]!.identity.displayName || requestedDetailAppId : null;

  const viewDownloadApp = (job: AppPackageJob) => {
    downloads.showLibrary();
    const entry = projection?.status === 'loaded' ? projection.entries.find((candidate) => candidate.identity.appId === job.appId && candidate.identity.sourceClass === (job.sourceClass === AppPackageSourceClass.USER_IMPORTED ? 'user_imported' : 'verified')) : null;
    if (entry) handleCardAction(entry.identity.entryKey, 'details');
    else { void navigation.push({ id: 'apps', appId: job.appId }); setSearchQuery(job.appId); }
  };

  const uninstalledJob = downloads.jobs.find((job) => job.phase === AppPackageJobPhase.COMPLETED && packageJobKey(job) === uninstalledJobKey);

  const prevDestinationSearchRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const next = destination.appsSearch;
    if (prevDestinationSearchRef.current !== next) {
      prevDestinationSearchRef.current = next;
      setSearchQuery(next ?? '');
    }
  }, [destination.appsSearch, setSearchQuery]);

  const effectiveAppsSearch = searchQuery.trim() ? searchQuery : destination.appsSearch;

  return (
    <div data-testid="apps-panel" className="flex min-h-0 flex-1 flex-col">
      {uninstalledJob ? <InlineAlert tone="info" className="mx-4 mt-2" role="status">
        <span>{t(uninstallOutcomeKey(uninstalledJob.reasonCode), { app: uninstalledJob.displayName || uninstalledJob.appId })}</span>
        <Button tone="ghost" size="sm" onClick={() => setUninstalledJobKey(null)}>{t('Common.close')}</Button>
      </InlineAlert> : null}
      <AppsLocalImportFeedback state={localImport} entries={projection?.status === 'loaded' ? projection.entries : []} />
      {webOpenFailed && <InlineAlert tone="warning">{t('Apps.store.openFailed')}</InlineAlert>}
      <AppsPanelView
        unifiedDirectory={downloadsOnly ? undefined : unifiedDirectory}
        selectedProductSlug={requestedProductSlug}
        destination={destination}
        navigation={navigation}
        onRefreshInstallCatalog={refreshInstallCatalog}
        hostTarget={hostTarget}
        onOpenExternal={openExternal}
        recentWeb={{
          products: recentWebApps,
          open: (url) => { void openExternal(url).catch(() => setWebOpenFailed(true)); },
        }}
        onOpenBundledZhiyu={onOpenBundledZhiyu}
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
        onResetCatalogFilters={() => {
          setSearchQuery('');
          if (isCatalogListing) {
            void navigation.replace({ id: 'apps' });
          } else {
            const { appsGenre: _genre, appsCarrier: _carrier, appsSearch: _search, ...rest } = destination;
            void navigation.replace(rest);
          }
        }}
        onSelectProductSlug={(appSlug) => void navigation.push({
          id: 'apps',
          appSlug,
          appsGenre: destination.appsGenre,
          appsCarrier: destination.appsCarrier,
          appsSearch: effectiveAppsSearch,
        })}
        downloadsOnly={downloadsOnly}
        downloads={downloads}
        onViewDownloadApp={(job) => {
          viewDownloadApp(job);
        }}
        onRetryDownload={(job) => {
          if (job.kind === AppPackageJobKind.REPAIR) {
            viewDownloadApp(job);
            const entry = projection?.status === 'loaded' ? projection.entries.find(({ committedRelease }) =>
              committedRelease?.appId === job.appId && committedRelease.sourceClass === job.sourceClass
              && committedRelease.releaseRef === job.targetRef && committedRelease.programFilesMissing) : null;
            if (entry) handleCardAction(entry.identity.entryKey, 'repair');
            return;
          }
          if (job.sourceClass === AppPackageSourceClass.USER_IMPORTED) {
            const installed = projection?.status === 'loaded' ? projection.entries.find((entry) => entry.identity.sourceClass === 'user_imported' && entry.identity.appId === job.appId)?.committedRelease ?? null : null;
            void localImport.choose(job.kind === AppPackageJobKind.UPDATE && installed ? { release: installed, action: 'update' } : undefined);
            return;
          }
          const entry = projection?.status === 'loaded' ? projection.entries.find((candidate) => candidate.identity.appId === job.appId && candidate.identity.sourceClass === (job.sourceClass === AppPackageSourceClass.USER_IMPORTED ? 'user_imported' : 'verified')) : null;
          viewDownloadApp(job);
          // Retry the same selected release through the existing confirmation.
          // A changed selection stays in App detail for a new explicit choice.
          if (entry && catalogTargetMatchesJob(entry.catalogTarget, job)) runCardAction(entry.identity.entryKey, job.kind === AppPackageJobKind.UPDATE ? 'update' : 'install');
        }}
        projection={projection}
        searchQuery={sourceChoice ? requestedDetailAppId! : searchQuery}
        onSearchChange={(value) => {
          setSearchQuery(value);
          if (isCatalogListing) {
            void navigation.replace({
              ...buildAppsCatalogReturnDestination(destination),
              appsSearch: value.trim() ? value : undefined,
            });
          }
        }}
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
        onRetry={() => {
          setDirectoryRefresh((count) => count + 1);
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

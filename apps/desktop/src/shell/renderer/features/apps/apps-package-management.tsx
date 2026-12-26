import { useCallback, useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useHomeNavigation } from '../../app-shell/providers/app-store.js';
import type { HomeNavigation } from '../../app-shell/providers/home-navigation.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import type { NimiDesktopMachineProductRuntimeClient } from '@nimiplatform/sdk/runtime';
import { AppPackageJobPhase, AppPackageJobKind, AppPackageSourceClass, ReasonCode, type AppPackageJob, type CancelAppPackageJobRequest, type CancelAppPackageJobResponse, type GetAppPackageInfoRequest } from '@nimiplatform/sdk/runtime/wire-types';
import { AppsLocalImportFeedback, useAppsLocalImport } from './apps-local-import.js';
import { AppsDownloadsView, downloadJobSelection } from './apps-downloads-view.js';
import { AppsActionErrorAlert } from './apps-action-error.js';
import { AppsInstallConfirmationDialog } from './apps-install-confirmation.js';
import { useAppsPanelController, type AppsPanelControllerDeps } from './apps-panel-controller.js';
import { useAppsDownloads } from './apps-downloads-context.js';
import { packageJobKey } from './apps-downloads-observer.js';
import { finishInstalledAppUninstall } from './apps-installed-bridge.js';
import { startAppsPackageInstall, startAppsPackageUpdate } from './apps-install-runtime.js';
import { readApprovedCatalog, resolveApprovedCatalogTarget, type AppTargetSelection } from './apps-catalog.js';
import { type DesktopAppsCatalogReadOptions, type DesktopAppsEntry } from './apps-panel-projection.js';
import type { AppCardActionId } from './apps-card-actions.js';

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

export async function cancelAppDownloadJob(
  job: AppPackageJob,
  cancel: (request: CancelAppPackageJobRequest) => Promise<CancelAppPackageJobResponse>,
) {
  const response = await cancel({ jobId: job.jobId, expectedPhase: job.phase, reasonCode: 'user-canceled' });
  assertCanceledPackageJobResponse(job, response);
}

export async function completeAppUninstall(
  job: AppPackageJob,
  apps: Pick<NimiDesktopMachineProductRuntimeClient['apps'], 'getAppPackageJob' | 'cancelAppPackageJob'>,
  finish: () => Promise<void>,
): Promise<string> {
  const key = packageJobKey(job);
  try {
    await finish();
  } catch (error) {
    const response = await apps.getAppPackageJob({ jobId: job.jobId }).catch(() => null);
    const current = response?.job;
    if (response?.reasonCode !== ReasonCode.ACTION_EXECUTED || !current || packageJobKey(current) !== key
      || current.appId !== job.appId || current.kind !== job.kind || current.targetRef !== job.targetRef
      || current.sourceClass !== job.sourceClass) throw error;
    if (current.phase === AppPackageJobPhase.COMPLETED) return key;
    if (current.phase === AppPackageJobPhase.QUEUED && current.cancelable) {
      await apps.cancelAppPackageJob({ jobId: job.jobId, expectedPhase: AppPackageJobPhase.QUEUED, reasonCode: 'uninstall-not-completed' }).catch(() => undefined);
    }
    throw error;
  }
  return key;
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

export function useAppsPackageManagement(selection: Pick<AppsPanelControllerDeps, 'selectedEntryKey' | 'selectedAppId' | 'selectedProductSlug'> = {}) {
  const navigation = useHomeNavigation();
  const sdk = useDesktopRendererSdk();
  const downloads = useAppsDownloads();
  const [uninstalledJobKey, setUninstalledJobKey] = useState<string | null>(null);
  if (!downloads) throw new Error('APPS_DOWNLOADS_PROVIDER_MISSING');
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
  const listApprovedCatalogTargets = useCallback((options?: DesktopAppsCatalogReadOptions) =>
    readApprovedCatalog(sdk.machineProduct().apps, options), [sdk]);
  const resolveTarget = useCallback((selection: AppTargetSelection) =>
    resolveApprovedCatalogTarget(sdk.machineProduct().apps, selection), [sdk]);
  const startInstall = useCallback((approvedTargetSelector: Uint8Array) => (
    startAppsPackageInstall(sdk.machineProduct().apps.startAppPackageInstall, approvedTargetSelector)
      .finally(downloads.observer.refreshAfterMutation)
  ), [sdk, downloads.observer]);
  const startUpdate = useCallback((approvedTargetSelector: Uint8Array, launchSelector: Uint8Array, installedVersion: string) => (
    startAppsPackageUpdate(sdk.machineProduct().apps.startAppPackageUpdate, approvedTargetSelector, launchSelector, installedVersion)
      .finally(downloads.observer.refreshAfterMutation)
  ), [sdk, downloads.observer]);
  const cancelPackageJob = useCallback((job: AppPackageJob) =>
    cancelAppDownloadJob(job, (request) => sdk.machineProduct().apps.cancelAppPackageJob(request))
      .finally(downloads.observer.refreshAfterMutation), [sdk, downloads.observer]);
  const uninstall = useCallback(async (entry: DesktopAppsEntry) => {
    const release = entry.committedRelease;
    if (!release) throw new Error('App is not installed');
    const selector = release.launchSelector.slice();
    const apps = sdk.machineProduct().apps;
    const response = await apps.startAppPackageUninstall({ launchSelector: selector });
    const job = response.job;
    if (response.reasonCode !== ReasonCode.ACTION_EXECUTED || !job || job.jobId.length === 0
      || job.appId !== entry.identity.appId || job.targetRef !== release.releaseRef || job.kind !== AppPackageJobKind.UNINSTALL
      || job.sourceClass !== release.sourceClass || job.phase !== AppPackageJobPhase.QUEUED) {
      throw new Error('Runtime did not reserve the exact App uninstall');
    }
    try {
      setUninstalledJobKey(await completeAppUninstall(job, apps, () => finishInstalledAppUninstall(job.jobId.slice(), selector)));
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
    ...selection,
    cancelPackageJob,
    listApprovedCatalogTargets,
    resolveTarget,
    startInstall,
    startUpdate,
    uninstall,
    listCommittedReleases,
    listPackageJobs: downloads.observer.readJobs,
    readAppAIConfig,
    readPackageInfo,
  });
  const { projection, runCardAction } = controller;
  const getLocalImportClient = useCallback(() => sdk.machineProduct().apps, [sdk]);
  const localImportStarted = useCallback((job: AppPackageJob) => {
    void navigation.replace({ id: 'apps' });
    void downloads.observer.refreshAfterMutation();
    downloads.openDownloads(packageJobKey(job));
  }, [navigation, downloads.observer, downloads.openDownloads]);
  const localImport = useAppsLocalImport(getLocalImportClient, localImportStarted, listCommittedReleases);
  const handleCardAction = useCallback((entryKey: string, action: AppCardActionId, selection?: AppTargetSelection): void => {
    if (selection) return runCardAction(entryKey, action, selection);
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

  return { controller, downloads, localImport, handleCardAction, listApprovedCatalogTargets, resolveTarget, readPackageInfo, uninstalledJobKey, setUninstalledJobKey };
}

export function AppPackageDownloads() {
  const navigation = useHomeNavigation();
  const { controller, downloads, localImport, handleCardAction, resolveTarget } = useAppsPackageManagement();
  const { projection, runCardAction } = controller;
  const entries = projection?.status === 'loaded' ? projection.entries : [];
  const hostTarget = projection?.status === 'loaded' ? projection.hostTarget : undefined;
  const selected = downloads.jobs.find(job => packageJobKey(job) === downloads.selectedJobId);
  const detail = selected && downloadJobSelection(selected, hostTarget);
  const selectedTarget = useQuery({
    queryKey: ['desktop', 'app-download-detail', downloads.selectedJobId, detail],
    queryFn: detail ? () => resolveTarget(detail) : skipToken,
    staleTime: 60_000, retry: false,
  });
  const entryForJob = (job: AppPackageJob) => {
    const source = job.sourceClass === AppPackageSourceClass.USER_IMPORTED ? 'user_imported' : 'verified';
    return entries.find((entry) => entry.identity.appId === job.appId && entry.identity.sourceClass === source);
  };

  const viewDownloadApp = (job: AppPackageJob) => {
    downloads.showLibrary();
    const entry = entryForJob(job);
    if (entry?.committedRelease) handleCardAction(entry.identity.entryKey, 'details');
    else if (job.sourceClass === AppPackageSourceClass.VERIFIED) void navigation.push({ id: 'apps', appsSearch: job.appId });
    else void navigation.push({ id: 'apps' });
  };

  const retryDownload = (job: AppPackageJob) => {
    const entry = entryForJob(job);
    if (job.kind === AppPackageJobKind.REPAIR) {
      const release = entry?.committedRelease;
      if (entry && release?.programFilesMissing && release.sourceClass === job.sourceClass && release.releaseRef === job.targetRef) {
        handleCardAction(entry.identity.entryKey, 'repair');
      } else {
        viewDownloadApp(job);
      }
      return;
    }
    if (job.sourceClass === AppPackageSourceClass.USER_IMPORTED) {
      const release = entry?.committedRelease;
      void localImport.choose(job.kind === AppPackageJobKind.UPDATE && release ? { release, action: 'update' } : undefined);
      return;
    }
    const selection = downloadJobSelection(job, hostTarget);
    if (entry && selection && (job.kind !== AppPackageJobKind.UPDATE || entry.committedRelease?.version === job.previousVersion)) {
      runCardAction(entry.identity.entryKey, job.kind === AppPackageJobKind.UPDATE ? 'update' : 'install', selection);
    } else {
      viewDownloadApp(job);
    }
  };

  return (
    <>
      {controller.actionError && <AppsActionErrorAlert error={controller.actionError} />}
      <AppsLocalImportFeedback state={localImport} entries={entries} />
      <AppsDownloadsView downloads={downloads} entries={entries} selectedTarget={selectedTarget.data} onViewApp={viewDownloadApp} onRetry={retryDownload} />
      <AppsInstallConfirmationDialog
        intent={controller.installConfirmation}
        pending={controller.pendingActions.some((item) => item.action === 'install')}
        onConfirm={controller.confirmInstall}
        onClose={controller.cancelInstall}
      />
    </>
  );
}

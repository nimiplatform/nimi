import { currentWebEntry } from './apps-publication.js';
import semver from 'semver';
import { isAiRuntimeAccessDomain, isStorefrontDetailReady } from '@nimiplatform/storefront-ui/core';
// Single shared entry readiness, host-target, and CTA decision model for
// the unified Desktop Apps workspace (left rail, continue strip, cover wall,
// and single-column detail view).
// @nimi-authority: rule.nimi.desktop.shell-ui.storefront-composition

import { AppPackageJobPhase, ReasonCode, type AppPackageJob } from '@nimiplatform/sdk/runtime/wire-types';
import {
  appName,
  isChinese,
  type CardStatusBadge,
} from '@nimiplatform/storefront-ui';
import type {
  StorefrontCard,
  StorefrontDetail,
  StorefrontFilters,
} from '@nimiplatform/storefront-ui/core';
import { formatBytes } from '../../components/download-format.js';
import {
  actionPlanForEntry,
  appPolicyDenial,
  appsActionsLocked,
  appsStopDisabled,
  canRequestCatalogInstall,
  canRequestCatalogUpdate,
  isLocalDevelopmentRunActive,
  pendingActionForEntry,
  type AppCardActionId,
  type AppCardActionPlan,
  type AppsPendingAction,
} from './apps-card-actions.js';
import {
  appPackagePhaseLocaleKey,
  appPackageProgressText,
  appRunTransition,
  appRunVisualState,
  type AppRunTransition,
  type AppRunVisualState,
} from './apps-card-fields.js';
import { desktopAppsEntryKey, type DesktopAppsEntry } from './apps-panel-projection.js';
import { formatPackageByteSize } from './apps-storefront.js';

export type UnifiedAppStateKind =
  | 'running'
  | 'starting'
  | 'stopping'
  | 'repair'
  | 'downloading'
  | 'installed'
  | 'web-ready-desktop-uninstalled'
  | 'web-only'
  | 'available-to-install'
  | 'unsupported'
  | 'blocked';

export interface ResolvedProductDesktopTarget {
  readonly targetId: string;
  readonly version: string;
  readonly sizeBytes: number | null;
  readonly sizeLabel: string | null;
}

export interface UnifiedAppStatus {
  readonly appId: string;
  readonly slug: string | null;
  readonly displayName: string;
  readonly verifiedEntryKey: string;
  readonly verifiedEntry: DesktopAppsEntry | null;
  readonly stateKind: UnifiedAppStateKind;
  readonly readyToOpen: boolean;
  readonly isRunning: boolean;
  readonly runVisual: AppRunVisualState;
  readonly runTransition: AppRunTransition | null;
  readonly activeAction: AppCardActionId | null;
  readonly locked: boolean;
  readonly stopDisabled: boolean;
  readonly actionPlan: AppCardActionPlan | null;
  readonly activePackageJob: AppPackageJob | null;
  readonly packageJobPhaseKey: string | null;
  readonly packageJobProgress: string | null;
  readonly needsRepair: boolean;
  readonly canInstallNow: boolean;
  readonly hasUpdate: boolean;
  readonly policyBlocked: boolean;
  readonly desktopTarget: ResolvedProductDesktopTarget | null;
  readonly desktopUnsupported: boolean;
  readonly webOpenable: boolean;
  readonly webUrl: string | null;
  readonly webRequiresAiPc: boolean;
  readonly requiresAiModels: boolean;
  readonly cardBadges: readonly CardStatusBadge[];
  readonly cardMuted: boolean;
}

export function isPackageJobActive(job: AppPackageJob | null | undefined): job is AppPackageJob {
  if (!job) return false;
  return ![
    AppPackageJobPhase.COMPLETED,
    AppPackageJobPhase.FAILED,
    AppPackageJobPhase.CANCELED,
  ].includes(job.phase);
}


// Mirror Runtime's host/universal preference. A directory selection is only a
// version hint until ResolveApprovedAppTarget confirms this exact pair.
export function resolveProductDesktopTarget(
  product: StorefrontCard | StorefrontDetail | null | undefined,
  hostTarget?: string | null,
): { readonly target: ResolvedProductDesktopTarget | null; readonly unsupported: boolean } {
  const releases = product?.pc_target_releases ?? {};
  const native = hostTarget ? releases[hostTarget] : undefined;
  const universal = releases['desktop-universal'];
  const chooseUniversal = universal && (!native || (semver.valid(universal.version)
    && semver.valid(native.version) && semver.gte(universal.version, native.version)));
  const release = chooseUniversal ? universal : native;
  if (!release) return {
    target: null,
    unsupported: Boolean(hostTarget && (product?.distribution_modes.includes('desktop') || Object.keys(releases).length)),
  };
  const sizeBytes = release.size || null;
  return {
    target: {
      targetId: chooseUniversal ? 'desktop-universal' : hostTarget!,
      version: release.version,
      sizeBytes,
      sizeLabel: formatPackageByteSize(sizeBytes),
    },
    unsupported: false,
  };
}

export function formatActivePackageJobProgress(job: AppPackageJob): string | null {
  if ([AppPackageJobPhase.DOWNLOADING, AppPackageJobPhase.PAUSED].includes(job.phase)) {
    const done = formatBytes(Number(job.bytesCompleted));
    return job.bytesTotal && Number(job.bytesTotal) > 0
      ? `${done} / ${formatBytes(Number(job.bytesTotal))}`
      : done;
  }
  return appPackageProgressText(job);
}

// Filters change the information needed on a discovery card, not the entry's
// availability or the source-specific announcements in the sidebar.
export function discoveryCardStatus(
  status: UnifiedAppStatus,
  carrier: StorefrontFilters['carrier'],
  language: string,
): string {
  const zh = isChinese(language);
  const showDesktopStatus = carrier === 'desktop' && (
    status.stateKind === 'web-ready-desktop-uninstalled'
    || (status.stateKind === 'web-only' && status.desktopUnsupported)
  );
  if (status.stateKind === 'unsupported' || showDesktopStatus) {
    return desktopInstallBadge(status, zh).label;
  }
  return status.cardBadges
    .filter(badge => !carrier || badge.id !== 'web')
    .map(badge => badge.id === 'repair' && status.webOpenable
      ? (zh ? '桌面需修复' : 'Desktop needs repair')
      : badge.label)
    .join(' · ');
}

function desktopInstallBadge(
  { policyBlocked, desktopUnsupported, desktopTarget }: Pick<UnifiedAppStatus, 'policyBlocked' | 'desktopUnsupported' | 'desktopTarget'>,
  zh: boolean,
): CardStatusBadge {
  if (policyBlocked) return { id: 'blocked', label: zh ? '已暂停分发' : 'Suspended', tone: 'muted' };
  if (desktopUnsupported) return { id: 'unsupported', label: zh ? '设备不支持' : 'Unsupported device', tone: 'muted' };
  return desktopTarget
    ? { id: 'available', label: zh ? '需安装' : 'Install required', tone: 'muted' }
    : { id: 'unavailable', label: zh ? '暂不可用' : 'Unavailable', tone: 'muted' };
}

/**
 * Shared entry/action decision function used identically across Left Rail,
 * Recently Used strip, Cover Wall cards, and Single-Column App Detail.
 *
 * Strictly joins Runtime state by exact `verified` entryKey so same-ID
 * `user_imported` or `local_development` copies are never conflated.
 */
export function resolveUnifiedAppStatus(input: {
  readonly appId: string;
  readonly product?: StorefrontCard | StorefrontDetail | null;
  readonly catalogTarget?: DesktopAppsEntry['catalogTarget'];
  readonly allEntries: readonly DesktopAppsEntry[];
  readonly pending: readonly AppsPendingAction[];
  readonly language: string;
  readonly hostTarget?: string | null;
}): UnifiedAppStatus {
  const { appId, product, allEntries, pending, language, hostTarget } = input;
  const zh = isChinese(language);
  const verifiedEntryKey = desktopAppsEntryKey(appId, 'verified');
  const verifiedEntry = allEntries.find((entry) => entry.identity.entryKey === verifiedEntryKey) ?? null;

  const displayName = product
    ? appName(product, language)
    : verifiedEntry?.identity.displayName || appId;

  const activeAction = pendingActionForEntry(pending, verifiedEntryKey);
  const locked = appsActionsLocked(pending, appId);
  const stopDisabled = appsStopDisabled(locked, activeAction);
  const runVisual = appRunVisualState(verifiedEntry?.run?.state ?? null);
  const runTransition = appRunTransition(runVisual, activeAction);
  const isRunning = verifiedEntry ? isLocalDevelopmentRunActive(verifiedEntry.run?.state ?? null) : false;
  const actionPlan = verifiedEntry ? actionPlanForEntry(verifiedEntry) : null;
  const activePackageJob = isPackageJobActive(verifiedEntry?.packageJob) ? verifiedEntry!.packageJob : null;
  const packageJobPhaseKey = activePackageJob ? appPackagePhaseLocaleKey(activePackageJob) : null;
  const packageJobProgress = activePackageJob ? formatActivePackageJobProgress(activePackageJob) : null;

  const denial = verifiedEntry && appPolicyDenial(verifiedEntry);
  const absent = denial?.reasonCode === ReasonCode.APP_CATALOG_ROW_ABSENT;
  const suspended = Boolean(product?.blocked || input.catalogTarget?.policyBlocked || (denial && !absent));
  const policyBlocked = suspended || absent;
  const ready = !product || !('detail_status' in product) || isStorefrontDetailReady(product);
  const installed = Boolean(verifiedEntry?.committedRelease);
  const needsRepair = Boolean(
    verifiedEntry?.committedRelease?.programFilesMissing
    && !activePackageJob
    && !isRunning
    && !policyBlocked,
  );

  const { target: desktopTarget, unsupported: rawDesktopUnsupported } = resolveProductDesktopTarget(
    product,
    hostTarget,
  );
  const sameTarget = !product || (desktopTarget && verifiedEntry?.catalogTarget?.targetId === desktopTarget.targetId
    && verifiedEntry.catalogTarget.version === desktopTarget.version);
  const hasUpdate = Boolean(ready && !policyBlocked && sameTarget && verifiedEntry && canRequestCatalogUpdate(verifiedEntry));
  const canInstallNow = Boolean(ready && !policyBlocked && sameTarget && verifiedEntry && canRequestCatalogInstall(verifiedEntry));
  const desktopUnsupported = !installed && !activePackageJob && rawDesktopUnsupported;

  const web = ready && product && !suspended ? currentWebEntry(product) : null;
  const webOpenable = Boolean(web);
  const webUrl = web?.url ?? null;

  const detailAppAccess = product && 'technical' in product ? (product.technical?.app_access ?? []) : [];
  const webRequiresAiPc = Boolean(
    webOpenable && (
      (product?.capabilities.length ?? 0) > 0
      || detailAppAccess.some(isAiRuntimeAccessDomain)
      || (verifiedEntry?.catalogTarget?.appAccess?.some(isAiRuntimeAccessDomain) ?? false)
      || (verifiedEntry?.committedRelease?.appAccess?.some(isAiRuntimeAccessDomain) ?? false)
    ),
  );
  const requiresAiModels = Boolean(
    verifiedEntry?.committedRelease
    && verifiedEntry.committedRelease.appAccess.some(isAiRuntimeAccessDomain),
  );

  const declaresDesktop = Boolean(
    desktopTarget
    || product?.distribution_modes.includes('desktop')
    || (product && Object.keys(product.pc_target_releases).length > 0),
  );

  let stateKind: UnifiedAppStateKind;
  if (product?.blocked) {
    stateKind = 'blocked';
  } else if (runTransition === 'starting') {
    stateKind = 'starting';
  } else if (runTransition === 'stopping') {
    stateKind = 'stopping';
  } else if (isRunning) {
    stateKind = 'running';
  } else if (needsRepair) {
    stateKind = 'repair';
  } else if (activePackageJob) {
    stateKind = 'downloading';
  } else if (policyBlocked && !webOpenable) {
    stateKind = 'blocked';
  } else if (installed) {
    stateKind = 'installed';
  } else if (webOpenable && declaresDesktop && !desktopUnsupported) {
    stateKind = 'web-ready-desktop-uninstalled';
  } else if (webOpenable) {
    stateKind = 'web-only';
  } else if (desktopTarget) {
    stateKind = 'available-to-install';
  } else if (desktopUnsupported) {
    stateKind = 'unsupported';
  } else {
    stateKind = 'available-to-install';
  }

  // "Ready to open" = user has an immediately openable entry right now
  // (running, intact installed desktop app, or openable Web app).
  // Desktop-only apps with missing program files require Repair first and are
  // excluded; dual-carrier apps with an openable Web entry stay ready via Web.
  const readyToOpen = !product?.blocked && (
    isRunning
    || runTransition !== null
    || (!policyBlocked && installed && actionPlan?.primary?.id === 'launch')
    || webOpenable
  );

  const cardBadges: CardStatusBadge[] = [];
  switch (stateKind) {
    case 'running':
      cardBadges.push({ id: 'running', label: zh ? '运行中' : 'Running', tone: 'ready' });
      break;
    case 'starting':
      cardBadges.push({ id: 'starting', label: zh ? '启动中' : 'Starting', tone: 'ready' });
      break;
    case 'stopping':
      cardBadges.push({ id: 'stopping', label: zh ? '停止中' : 'Stopping', tone: 'ready' });
      break;
    case 'repair':
      cardBadges.push({ id: 'repair', label: zh ? '需要修复' : 'Repair needed', tone: 'muted' });
      if (webOpenable) {
        cardBadges.push({ id: 'web', label: zh ? '网页可用' : 'Web ready', tone: 'web' });
      }
      break;
    case 'downloading': {
      const phase = activePackageJob?.phase;
      let label = zh ? '处理中' : 'Processing';
      if (phase === AppPackageJobPhase.DOWNLOADING) label = zh ? '下载中' : 'Downloading';
      else if (phase === AppPackageJobPhase.PAUSED) label = zh ? '已暂停' : 'Paused';
      else if (phase === AppPackageJobPhase.QUEUED) label = zh ? '排队中' : 'Queued';
      else if (packageJobPhaseKey === 'uninstalling') label = zh ? '卸载中' : 'Uninstalling';
      const progress = activePackageJob && appPackageProgressText(activePackageJob);
      cardBadges.push({ id: 'downloading', label: progress ? `${label} ${progress}` : label, tone: 'ready' });
      break;
    }
    case 'installed':
      cardBadges.push({ id: 'installed', label: zh ? '已安装' : 'Installed', tone: 'ready' });
      if (hasUpdate) {
        cardBadges.push({ id: 'update', label: zh ? '有更新' : 'Update', tone: 'web' });
      }
      break;
    case 'web-ready-desktop-uninstalled':
    case 'web-only':
      cardBadges.push({ id: 'web', label: zh ? '网页可用' : 'Web ready', tone: 'web' });
      break;
    case 'unsupported':
      cardBadges.push({
        id: 'unsupported',
        label: zh ? '当前系统暂不支持' : 'Unavailable on this OS',
        tone: 'muted',
      });
      break;
    case 'blocked':
      cardBadges.push({ id: 'blocked', label: absent ? (zh ? '目录已移除' : 'No longer listed') : (zh ? '已暂停分发' : 'Suspended'), tone: 'muted' });
      break;
    case 'available-to-install':
      cardBadges.push(product?.web && !webOpenable
        ? { id: 'check-web', label: zh ? '网页版待核验' : 'Check Web availability', tone: 'muted' }
        : desktopInstallBadge({ policyBlocked, desktopUnsupported, desktopTarget }, zh));
      break;
  }

  const cardMuted = !readyToOpen && !activePackageJob;

  return {
    appId,
    slug: product?.slug ?? null,
    displayName,
    verifiedEntryKey,
    verifiedEntry,
    stateKind,
    readyToOpen,
    isRunning,
    runVisual,
    runTransition,
    activeAction,
    locked,
    stopDisabled,
    actionPlan,
    activePackageJob,
    packageJobPhaseKey,
    packageJobProgress,
    needsRepair,
    canInstallNow,
    hasUpdate,
    policyBlocked,
    desktopTarget,
    desktopUnsupported,
    webOpenable,
    webUrl,
    webRequiresAiPc,
    requiresAiModels,
    cardBadges,
    cardMuted,
  };
}

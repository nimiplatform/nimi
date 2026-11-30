// Single shared entry readiness, host-target, and CTA decision model for
// the unified Desktop Apps workspace (left rail, continue strip, cover wall,
// and single-column detail view).
// @nimi-authority: rule.nimi.desktop.shell-ui.storefront-composition

import { AppPackageJobPhase, type AppPackageJob } from '@nimiplatform/sdk/runtime/wire-types';
import {
  appName,
  isChinese,
  type CardStatusBadge,
} from '@nimiplatform/storefront-ui';
import type {
  StorefrontCard,
  StorefrontDetail,
} from '@nimiplatform/storefront-ui/core';
import { formatBytes } from '../../components/download-format.js';
import { appsAIConfigCapabilityContracts } from './apps-ai-config-section.js';
import {
  actionPlanForEntry,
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

export const BUNDLED_ZHIYU_APP_ID = 'nimi.zhiyu';
export const BUNDLED_ZHIYU_SLUG = 'zhiyu';

export type UnifiedAppStateKind =
  | 'running'
  | 'starting'
  | 'stopping'
  | 'repair'
  | 'downloading'
  | 'installed'
  | 'bundled'
  | 'web-ready-desktop-uninstalled'
  | 'web-only'
  | 'available-to-install'
  | 'unsupported'
  | 'blocked';

export interface ResolvedDesktopHost {
  readonly targetId: string | null;
  readonly os: 'macos' | 'windows' | 'linux' | null;
}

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
  readonly isBundledZhiyu: boolean;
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
  readonly webVersion: string | null;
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

export function isAiRuntimeAccessDomain(domain: string): boolean {
  return domain === 'runtime.consume' || domain.startsWith('runtime.') || appsAIConfigCapabilityContracts([domain]).length > 0;
}

function normalizeHostOs(raw: string | null | undefined): 'macos' | 'windows' | 'linux' | null {
  const lower = (raw ?? '').trim().toLowerCase();
  if (!lower || lower === 'any') return null;
  if (lower.includes('mac') || lower.includes('darwin')) return 'macos';
  if (lower.includes('win')) return 'windows';
  if (lower.includes('linux')) return 'linux';
  return null;
}

function inferOsFromNavigator(): 'macos' | 'windows' | 'linux' | null {
  const nav = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { readonly userAgentData?: { readonly platform?: string } })
    : undefined;
  const uaPlatform = nav?.userAgentData?.platform;
  if (uaPlatform) {
    const detected = normalizeHostOs(uaPlatform);
    if (detected) return detected;
  }
  const ua = nav?.userAgent ?? '';
  if (ua) {
    if (/macintosh|mac os x/iu.test(ua)) return 'macos';
    if (/windows/iu.test(ua)) return 'windows';
    if (/linux/iu.test(ua)) return 'linux';
  }
  return null;
}

/**
 * Resolves the current Desktop host OS and exact target ID from Runtime's
 * approved catalog targets (never assuming arch from `navigator.platform`).
 */
export function inferDesktopHostTarget(
  allEntries: readonly DesktopAppsEntry[],
  explicitHostTarget?: string | null,
): ResolvedDesktopHost {
  const trimmedExplicit = explicitHostTarget?.trim() || '';
  if (trimmedExplicit) {
    return {
      targetId: trimmedExplicit,
      os: normalizeHostOs(trimmedExplicit),
    };
  }
  for (const entry of allEntries) {
    const target = entry.catalogTarget;
    if (!target || target.os === 'any' || target.arch === 'any') continue;
    const os = normalizeHostOs(target.os);
    const targetId = target.targetId?.trim() || (os && target.arch ? `${os}-${target.arch}` : '');
    if (targetId && targetId !== 'desktop-universal') {
      return { targetId, os };
    }
  }
  return {
    targetId: null,
    os: inferOsFromNavigator(),
  };
}

export function resolveProductDesktopTarget(
  product: StorefrontCard | StorefrontDetail | null | undefined,
  verifiedEntry: DesktopAppsEntry | null | undefined,
  allEntries: readonly DesktopAppsEntry[],
  explicitHostTarget?: string | null,
): { readonly target: ResolvedProductDesktopTarget | null; readonly unsupported: boolean } {
  const releases = product?.pc_target_releases ?? {};
  const releaseEntries = Object.entries(releases);

  // 1. Authoritative match from Runtime's host-matched approved catalog target.
  // The install request executes against Runtime's approved target, never an
  // external directory snapshot, so Runtime owns version and size; directory
  // size is used only as a fallback for the exact same version.
  const runtimeTarget = verifiedEntry?.catalogTarget;
  if (runtimeTarget) {
    const matched = releases[runtimeTarget.targetId]
      ?? (runtimeTarget.targetId === 'desktop-universal' ? releases['desktop-universal'] : undefined);
    const runtimeSize = runtimeTarget.assetSize ? Number(runtimeTarget.assetSize) : null;
    const hasRuntimeSize = typeof runtimeSize === 'number' && Number.isFinite(runtimeSize) && runtimeSize > 0;
    const sameVersionDirectorySize = matched
      && matched.version === runtimeTarget.version
      && typeof matched.size === 'number'
      && Number.isFinite(matched.size)
      && matched.size > 0
      ? matched.size
      : null;
    const sizeBytes = hasRuntimeSize ? runtimeSize : sameVersionDirectorySize;
    return {
      target: {
        targetId: runtimeTarget.targetId || 'desktop-universal',
        version: runtimeTarget.version,
        sizeBytes,
        sizeLabel: formatPackageByteSize(sizeBytes),
      },
      unsupported: false,
    };
  }

  // 2. Match against confirmed host targetId (from Runtime or explicit host config).
  const host = inferDesktopHostTarget(allEntries, explicitHostTarget);
  if (host.targetId && releases[host.targetId]) {
    const rel = releases[host.targetId]!;
    const sizeBytes = typeof rel.size === 'number' && rel.size > 0 ? rel.size : null;
    return {
      target: {
        targetId: host.targetId,
        version: rel.version,
        sizeBytes,
        sizeLabel: formatPackageByteSize(sizeBytes),
      },
      unsupported: false,
    };
  }

  // 3. Universal desktop release works across macOS and Windows.
  if (releases['desktop-universal']) {
    const rel = releases['desktop-universal']!;
    const sizeBytes = typeof rel.size === 'number' && rel.size > 0 ? rel.size : null;
    return {
      target: {
        targetId: 'desktop-universal',
        version: rel.version,
        sizeBytes,
        sizeLabel: formatPackageByteSize(sizeBytes),
      },
      unsupported: false,
    };
  }

  // 4. When exact host arch was not yet confirmed by Runtime (e.g. cold/empty
  // catalog), check OS compatibility without guessing an incompatible arch.
  if (releaseEntries.length > 0) {
    if (host.os) {
      const sameOs = releaseEntries.filter(([key, rel]) => {
        const relOs = normalizeHostOs(rel.os) ?? normalizeHostOs(key);
        return relOs === host.os;
      });
      if (sameOs.length === 0) {
        return { target: null, unsupported: true };
      }
      if (!host.targetId && sameOs.length === 1) {
        const [targetId, rel] = sameOs[0]!;
        const sizeBytes = typeof rel.size === 'number' && rel.size > 0 ? rel.size : null;
        return {
          target: {
            targetId,
            version: rel.version,
            sizeBytes,
            sizeLabel: formatPackageByteSize(sizeBytes),
          },
          unsupported: false,
        };
      }
    }
    return { target: null, unsupported: Boolean(host.targetId) };
  }

  const declaresDesktop = Boolean(product?.distribution_modes.includes('desktop'));
  return { target: null, unsupported: declaresDesktop && Boolean(host.os) };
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
  readonly allEntries: readonly DesktopAppsEntry[];
  readonly pending: readonly AppsPendingAction[];
  readonly language: string;
  readonly hostTarget?: string | null;
}): UnifiedAppStatus {
  const { appId, product, allEntries, pending, language, hostTarget } = input;
  const zh = isChinese(language);
  const verifiedEntryKey = desktopAppsEntryKey(appId, 'verified');
  const verifiedEntry = allEntries.find((entry) => entry.identity.entryKey === verifiedEntryKey) ?? null;

  const isBundledZhiyu = appId === BUNDLED_ZHIYU_APP_ID
    && (product ? product.distribution_modes.includes('bundled') : true);
  const displayName = product
    ? appName(product, language)
    : verifiedEntry?.identity.displayName || (isBundledZhiyu ? (zh ? '织羽' : 'Zhiyu') : appId);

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

  const policyBlocked = Boolean(product?.blocked || verifiedEntry?.catalogTarget?.policyBlocked);
  const installed = Boolean(verifiedEntry?.committedRelease);
  const needsRepair = Boolean(
    verifiedEntry?.committedRelease?.programFilesMissing
    && !activePackageJob
    && !isRunning
    && !verifiedEntry.catalogTarget?.policyBlocked,
  );
  const hasUpdate = Boolean(verifiedEntry && canRequestCatalogUpdate(verifiedEntry));
  const canInstallNow = Boolean(verifiedEntry && canRequestCatalogInstall(verifiedEntry));

  const { target: desktopTarget, unsupported: rawDesktopUnsupported } = resolveProductDesktopTarget(
    product,
    verifiedEntry,
    allEntries,
    hostTarget,
  );
  const desktopUnsupported = !installed && !isBundledZhiyu && !activePackageJob && rawDesktopUnsupported;

  const webOpenable = Boolean(product?.web?.url && !product.blocked);
  const webUrl = webOpenable ? product!.web!.url : null;
  const webVersion = webOpenable ? product!.web!.version : null;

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
    && appsAIConfigCapabilityContracts(verifiedEntry.committedRelease.appAccess).length > 0,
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
  } else if (policyBlocked && !webOpenable && !isBundledZhiyu) {
    stateKind = 'blocked';
  } else if (installed) {
    stateKind = 'installed';
  } else if (isBundledZhiyu) {
    stateKind = 'bundled';
  } else if (webOpenable && declaresDesktop) {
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
  // (running, intact installed desktop app, bundled Zhiyu, or openable Web app).
  // Desktop-only apps with missing program files require Repair first and are
  // excluded; dual-carrier apps with an openable Web entry stay ready via Web.
  const readyToOpen = !product?.blocked && (
    isRunning
    || runTransition !== null
    || (installed && actionPlan?.primary?.id === 'launch')
    || isBundledZhiyu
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
    case 'downloading':
      cardBadges.push({ id: 'downloading', label: zh ? '正在准备' : 'Installing', tone: 'ready' });
      break;
    case 'installed':
      cardBadges.push({ id: 'installed', label: zh ? '已安装' : 'Installed', tone: 'ready' });
      if (hasUpdate) {
        cardBadges.push({ id: 'update', label: zh ? '有更新' : 'Update', tone: 'web' });
      }
      break;
    case 'bundled':
      cardBadges.push({ id: 'bundled', label: zh ? '随 Nimi 预装' : 'Included with Nimi', tone: 'bundled' });
      break;
    case 'web-ready-desktop-uninstalled':
      cardBadges.push({
        id: 'web-ready-desktop-uninstalled',
        label: zh ? '网页可打开 · 桌面未安装' : 'Web ready · Desktop not installed',
        tone: 'web',
      });
      break;
    case 'web-only':
      cardBadges.push({ id: 'web', label: zh ? '网页可用' : 'Web', tone: 'web' });
      break;
    case 'unsupported':
      cardBadges.push({
        id: 'unsupported',
        label: zh ? '当前系统暂不支持' : 'Unavailable on this OS',
        tone: 'muted',
      });
      break;
    case 'blocked':
      cardBadges.push({ id: 'blocked', label: zh ? '已暂停分发' : 'Suspended', tone: 'muted' });
      break;
    case 'available-to-install':
      cardBadges.push({
        id: 'available',
        label: desktopTarget?.sizeLabel
          ? (zh ? `未安装 · ${desktopTarget.sizeLabel}` : `Install · ${desktopTarget.sizeLabel}`)
          : (zh ? '未安装' : 'Not installed'),
        tone: 'muted',
      });
      break;
  }

  const cardMuted = !readyToOpen && !activePackageJob;

  return {
    appId,
    slug: product?.slug ?? (isBundledZhiyu ? BUNDLED_ZHIYU_SLUG : null),
    displayName,
    isBundledZhiyu,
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
    webVersion,
    webRequiresAiPc,
    requiresAiModels,
    cardBadges,
    cardMuted,
  };
}

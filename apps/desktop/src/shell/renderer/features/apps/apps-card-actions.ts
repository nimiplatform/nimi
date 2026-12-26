import { AppPackageJobPhase, AppPackageSourceClass, ReasonCode, type AppPackageJob, type CommittedAppRelease } from '@nimiplatform/sdk/runtime/wire-types';
import type { TFunction } from 'i18next';
import semver from 'semver';

// @nimi-authority: rule.nimi.desktop.shell-ui.r053

export type AppCardActionId = 'details' | 'open-ai-config' | 'install' | 'update' | 'launch' | 'stop' | 'remove' | 'uninstall' | 'repair' | 'cancel-job';

export interface AppCardAction {
  readonly id: AppCardActionId;
}

export interface AppCardActionPlan {
  readonly primary: AppCardAction | null;
  readonly secondary: readonly AppCardAction[];
}

type AppsActionEntry = {
  readonly catalogTarget: {
    readonly policyBlocked: boolean;
    readonly policyReason?: string;
    readonly policyRevision?: string;
    readonly version?: string;
    readonly approvedTargetSelector?: Uint8Array;
  } | null;
  readonly catalogStale?: boolean;
  readonly committedRelease: Pick<CommittedAppRelease, 'sourceClass' | 'policyDenial'> & { readonly version?: string; readonly programFilesMissing?: boolean } | null;
  readonly localDevelopment: { readonly sourceUnavailable?: true; readonly selector?: string } | null;
  readonly packageJob: Pick<AppPackageJob, 'cancelable' | 'phase'> | null;
  readonly run: { readonly state: string } | null;
};

const DETAILS: AppCardAction = { id: 'details' };
const LAUNCH: AppCardAction = { id: 'launch' };
const STOP: AppCardAction = { id: 'stop' };
const REMOVE: AppCardAction = { id: 'remove' };
const CANCEL_JOB: AppCardAction = { id: 'cancel-job' };
const TERMINAL_RUN_STATES = Object.freeze([
  'stopped',
  'failed',
  'crashed',
  'project-changed',
  'registration-unavailable',
  'registration-removed',
  'launcher-disconnected',
] as const);

/** One in-flight Apps operation, bound to the exact source entry it acts on. */
export interface AppsPendingAction {
  readonly entryKey: string;
  readonly appId: string;
  readonly action: AppCardActionId;
}

/**
 * An operation locks only its own App, across every source of that App, so
 * other Apps stay usable while one launches or stops. Install and update share
 * the single confirmation intent, so while one is in flight every App waits.
 */
export function appsActionsLocked(pending: readonly AppsPendingAction[], appId: string): boolean {
  return pending.some((item) => item.appId === appId || item.action === 'install' || item.action === 'update');
}

/**
 * Stopping is the one action that may interrupt a launch still in flight on
 * the same App, so a user is never stuck waiting on a slow start.
 */
export function appsStopLocked(pending: readonly AppsPendingAction[], appId: string): boolean {
  return pending.some((item) => item.appId === appId && item.action !== 'launch');
}

/** Whether a stop control stays disabled for this App's current lock. */
export function appsStopDisabled(actionsDisabled: boolean, activeAction: AppCardActionId | null): boolean {
  return actionsDisabled && activeAction !== 'launch';
}

// A stop requested during a launch is the operation the user now waits on.
function preferredPendingAction(items: readonly AppsPendingAction[]): AppCardActionId | null {
  return (items.find((item) => item.action === 'stop') ?? items[0])?.action ?? null;
}

export function pendingActionForEntry(pending: readonly AppsPendingAction[], entryKey: string): AppCardActionId | null {
  return preferredPendingAction(pending.filter((item) => item.entryKey === entryKey));
}

export function pendingActionForApp(pending: readonly AppsPendingAction[], appId: string): AppCardActionId | null {
  return preferredPendingAction(pending.filter((item) => item.appId === appId));
}

export function isLocalDevelopmentRunActive(runState: string | null): boolean {
  return runState !== null && !(TERMINAL_RUN_STATES as readonly string[]).includes(runState);
}

export function actionPlanForLocalDevelopmentEntry(runState: string | null): AppCardActionPlan {
  if (runState === 'running') {
    return {
      primary: LAUNCH,
      secondary: [DETAILS, STOP, REMOVE],
    };
  }
  const active = isLocalDevelopmentRunActive(runState);
  return {
    primary: active ? STOP : LAUNCH,
    secondary: [DETAILS, REMOVE],
  };
}

export function appPolicyDenial(entry: AppsActionEntry) {
  const release = entry.committedRelease;
  if (entry.localDevelopment || release?.sourceClass === AppPackageSourceClass.USER_IMPORTED) return null;
  if (release?.policyDenial) return release.policyDenial;
  // A local recheck can lift a suspension while the old browse snapshot is still on disk.
  if (release && entry.catalogStale) return null;
  const target = entry.catalogTarget;
  return target?.policyBlocked ? {
    reasonCode: ReasonCode.APP_PACKAGE_POLICY_BLOCKED, reason: target.policyReason, revision: target.policyRevision,
  } : null;
}

export function appPolicyMessage(denial: NonNullable<ReturnType<typeof appPolicyDenial>>, t: TFunction): string {
  return denial.reasonCode === ReasonCode.APP_CATALOG_ROW_ABSENT ? t('Apps.catalog.rowAbsent')
    : t('Apps.catalog.policyBlocked', { reason: denial.reason || t('Apps.catalog.policyBlockedFallback') });
}

export function actionPlanForEntry(entry: AppsActionEntry): AppCardActionPlan {
  const denied = appPolicyDenial(entry);
  if (entry.localDevelopment?.sourceUnavailable && !isLocalDevelopmentRunActive(entry.run?.state ?? null)) {
    return { primary: null, secondary: [DETAILS, REMOVE] };
  }
  if (entry.committedRelease?.programFilesMissing && !entry.localDevelopment && !packageJobActive(entry.packageJob) && !isLocalDevelopmentRunActive(entry.run?.state ?? null)) {
    return { primary: denied ? null : { id: 'repair' }, secondary: [DETAILS] };
  }
  const base = entry.localDevelopment
    ? actionPlanForLocalDevelopmentEntry(entry.run?.state ?? null)
    : isInstalledPackage(entry) && (!packageJobActive(entry.packageJob) || isLocalDevelopmentRunActive(entry.run?.state ?? null))
      ? { primary: denied && !isLocalDevelopmentRunActive(entry.run?.state ?? null) ? null : LAUNCH,
          secondary: isLocalDevelopmentRunActive(entry.run?.state ?? null) ? [DETAILS, STOP] : canRequestLocalPackageUpdate(entry) ? [DETAILS, { id: 'update' as const }] : [DETAILS] }
      : { primary: null, secondary: [DETAILS] };
  return entry.packageJob?.cancelable
    ? { ...base, secondary: [...base.secondary, CANCEL_JOB] }
    : base;
}

function hasLiveCatalogAuthority(entry: AppsActionEntry): boolean {
  if (!entry.catalogTarget || entry.catalogStale) return false;
  if (entry.catalogTarget.approvedTargetSelector !== undefined && entry.catalogTarget.approvedTargetSelector.length === 0) {
    return false;
  }
  return true;
}

export function canRequestCatalogInstall(entry: AppsActionEntry): boolean {
  return Boolean(hasLiveCatalogAuthority(entry) && !entry.catalogTarget!.policyBlocked && !entry.committedRelease && !packageJobActive(entry.packageJob));
}

export function hasAvailableCatalogUpdate(entry: AppsActionEntry): boolean {
  if (!entry.catalogTarget || entry.catalogStale || appPolicyDenial(entry)) return false;
  const target = entry.catalogTarget?.version;
  const current = entry.committedRelease?.version;
  return Boolean(!entry.localDevelopment && entry.committedRelease?.sourceClass === AppPackageSourceClass.VERIFIED
    && target && current && semver.valid(target) && semver.valid(current) && semver.gt(target, current));
}

export function canRequestCatalogUpdate(entry: AppsActionEntry): boolean {
  return hasAvailableCatalogUpdate(entry)
    && !packageJobActive(entry.packageJob) && !isLocalDevelopmentRunActive(entry.run?.state ?? null);
}

function packageJobActive(job: AppsActionEntry['packageJob']): boolean {
  return job !== null && ![
    AppPackageJobPhase.COMPLETED,
    AppPackageJobPhase.FAILED,
    AppPackageJobPhase.CANCELED,
  ].includes(job.phase);
}

export function canRequestUninstall(entry: AppsActionEntry): boolean {
  return Boolean(isInstalledPackage(entry) && !entry.localDevelopment && !packageJobActive(entry.packageJob));
}

function isInstalledPackage(entry: AppsActionEntry): boolean {
  return entry.committedRelease?.sourceClass === AppPackageSourceClass.VERIFIED || entry.committedRelease?.sourceClass === AppPackageSourceClass.USER_IMPORTED;
}
export function canRequestLocalPackageUpdate(entry: AppsActionEntry): boolean {
  return entry.committedRelease?.sourceClass === AppPackageSourceClass.USER_IMPORTED && !entry.localDevelopment && !packageJobActive(entry.packageJob) && !isLocalDevelopmentRunActive(entry.run?.state ?? null);
}

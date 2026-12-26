/**
 * Presentation derivations for Apps cards. The renderer never inspects
 * app-local files for artwork or icons: a project's real icon arrives as
 * bounded host-read presentation content projected onto the entry (like the
 * root NIMI_APP.md), and everything else is derived deterministically from
 * Runtime-projected owner data (appId, displayName) as the stable fallback.
 */
import { isLocalDevelopmentRunActive, type AppCardActionId } from './apps-card-actions.js';
import type { InstalledAppRun } from '../../../shared/installed-app-types.js';
import type { DesktopAppsEntry } from './apps-panel-projection.js';
import {
  AppPackageJobKind,
  AppPackageJobPhase,
  AppPackageProgressBasis,
  AppPackageTerminalResult,
  type AppPackageJob,
} from '@nimiplatform/sdk/runtime/wire-types';

/** Host focus failures can coexist with a running App and independent Access. */
export function installedFocusFailure(run: DesktopAppsEntry['run']): string | null {
  if (!run || !('launchSelector' in run) || run.state !== 'running') return null;
  return run.message || run.reasonCode || null;
}

export function mergeInstalledFocusResult(entry: DesktopAppsEntry, result: InstalledAppRun): DesktopAppsEntry {
  const { run, committedRelease } = entry;
  if (result.state !== 'running' || !run || !('launchSelector' in run) || run.state !== 'running'
    || !committedRelease || committedRelease.launchSelector.length !== result.launchSelector.length
    || !committedRelease.launchSelector.every((value, index) => value === result.launchSelector[index])) return entry;
  return { ...entry, run: { ...run, message: result.message, reasonCode: result.reasonCode } };
}

/**
 * Stable identity fallback. The Runtime-projected display name is already
 * owner data, so the glyph never touches app-local files.
 */
export function deriveIconGlyph(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return '?';
  return (Array.from(trimmed)[0] ?? '?').toLocaleUpperCase();
}

export interface AppArtwork {
  /** Saturated gradient for the small identity tile. */
  readonly iconBackground: string;
  /** Wider three-stop gradient for card covers and the detail hero. */
  readonly coverBackground: string;
}

const APP_ARTWORK_PALETTES: readonly AppArtwork[] = Object.freeze([
  {
    iconBackground: 'linear-gradient(135deg, #38bdf8 0%, #2563eb 100%)',
    coverBackground: 'linear-gradient(120deg, #e0f2fe 0%, #dbeafe 58%, #eff6ff 100%)',
  },
  {
    iconBackground: 'linear-gradient(135deg, #2dd4bf 0%, #0d9488 100%)',
    coverBackground: 'linear-gradient(120deg, #ccfbf1 0%, #cffafe 58%, #f0fdfa 100%)',
  },
  {
    iconBackground: 'linear-gradient(135deg, #a78bfa 0%, #7c3aed 100%)',
    coverBackground: 'linear-gradient(120deg, #ede9fe 0%, #f3e8ff 58%, #faf5ff 100%)',
  },
  {
    iconBackground: 'linear-gradient(135deg, #fb7185 0%, #e11d48 100%)',
    coverBackground: 'linear-gradient(120deg, #ffe4e6 0%, #fce7f3 58%, #fff1f2 100%)',
  },
  {
    iconBackground: 'linear-gradient(135deg, #fbbf24 0%, #f97316 100%)',
    coverBackground: 'linear-gradient(120deg, #fef3c7 0%, #ffedd5 58%, #fffbeb 100%)',
  },
  {
    iconBackground: 'linear-gradient(135deg, #818cf8 0%, #4f46e5 100%)',
    coverBackground: 'linear-gradient(120deg, #e0e7ff 0%, #ede9fe 58%, #eef2ff 100%)',
  },
  {
    iconBackground: 'linear-gradient(135deg, #34d399 0%, #059669 100%)',
    coverBackground: 'linear-gradient(120deg, #d1fae5 0%, #dcfce7 58%, #ecfdf5 100%)',
  },
  {
    iconBackground: 'linear-gradient(135deg, #22d3ee 0%, #0891b2 100%)',
    coverBackground: 'linear-gradient(120deg, #cffafe 0%, #e0f2fe 58%, #ecfeff 100%)',
  },
]);

/**
 * Deterministic FNV-1a hash so a given appId always lands on the same
 * palette across sessions and surfaces.
 */
export function appArtworkFor(appId: string): AppArtwork {
  let hash = 2166136261;
  for (let index = 0; index < appId.length; index += 1) {
    hash ^= appId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return APP_ARTWORK_PALETTES[(hash >>> 0) % APP_ARTWORK_PALETTES.length]
    ?? APP_ARTWORK_PALETTES[0]!;
}

export type AppRunVisualState = 'running' | 'starting' | 'stopping' | 'stopped' | 'failed';

/**
 * Run states that mean the last launch, rebuild, or cleanup actually failed.
 * They must stay visually distinct from a clean stop: collapsing them into
 * 'stopped' makes a failed launch look like nothing happened.
 */
const FAILED_RUN_STATES = Object.freeze([
  'failed',
  'crashed',
  'build-failed',
  'cleanup-failed',
  'registration-unavailable',
] as const);

export function appRunVisualState(runState: string | null): AppRunVisualState {
  if (runState === 'running') return 'running';
  if (runState === 'stopping') return 'stopping';
  if (runState !== null && (FAILED_RUN_STATES as readonly string[]).includes(runState)) return 'failed';
  if (isLocalDevelopmentRunActive(runState)) return 'starting';
  return 'stopped';
}

export const APP_RUN_BADGE_TONE = Object.freeze({
  running: 'success',
  starting: 'info',
  stopping: 'info',
  stopped: 'neutral',
  failed: 'danger',
} as const);

export type AppRunTransition = 'starting' | 'stopping';

/**
 * The launch or stop an Apps surface shows as in progress: the owner-projected
 * run state when it reports one, otherwise the request this renderer has in
 * flight. A launch request on a running App only focuses its window, so it is
 * not a transition. Surfaces show a transition once, on the action control,
 * and keep settled run facts off their status line until it ends.
 */
export function appRunTransition(
  visual: AppRunVisualState,
  pendingAction: AppCardActionId | null,
): AppRunTransition | null {
  if (visual === 'starting' || visual === 'stopping') return visual;
  if (pendingAction === 'stop') return 'stopping';
  if (pendingAction === 'launch' && visual !== 'running') return 'starting';
  return null;
}

export function isEntryRunActive(entry: DesktopAppsEntry): boolean {
  return isLocalDevelopmentRunActive(entry.run?.state ?? null);
}

export type AppSourceId = 'local_development' | 'user_imported' | 'verified';

export function appSourceForEntry(entry: DesktopAppsEntry): AppSourceId {
  return entry.identity.sourceClass;
}

export type AppPackagePhaseLocaleKey =
  | 'queued'
  | 'paused'
  | 'resolve_descriptor'
  | 'download'
  | 'verify'
  | 'materialize'
  | 'swap'
  | 'uninstalling'
  | 'installed'
  | 'failed'
  | 'cancelled'
  | 'uninstalled';

export function appPackagePhaseLocaleKey(job: AppPackageJob): AppPackagePhaseLocaleKey | null {
  switch (job.phase) {
    case AppPackageJobPhase.QUEUED: return 'queued';
    case AppPackageJobPhase.PAUSED: return 'paused';
    case AppPackageJobPhase.DOWNLOADING:
    case AppPackageJobPhase.READING_LOCAL:
    case AppPackageJobPhase.ACQUIRING_MISSING: return 'download';
    case AppPackageJobPhase.VERIFYING:
    case AppPackageJobPhase.VERIFYING_INSTALLED: return 'verify';
    case AppPackageJobPhase.STAGING: return 'materialize';
    case AppPackageJobPhase.COMMITTING: return 'swap';
    case AppPackageJobPhase.REMOVING_PACKAGE:
    case AppPackageJobPhase.UNREGISTERING: return 'uninstalling';
    case AppPackageJobPhase.COMPLETED:
      return job.kind === AppPackageJobKind.UNINSTALL ? 'uninstalled' : 'installed';
    case AppPackageJobPhase.FAILED: return 'failed';
    case AppPackageJobPhase.CANCELED: return 'cancelled';
    default: return null;
  }
}

// Runtime retains the transfer counters while verifying and staging the package.
// They cannot measure the progress of those later phases.
export function hasPackageTransferProgress(job: AppPackageJob): boolean {
  return job.progressBasis === AppPackageProgressBasis.BYTES && (
    job.phase === AppPackageJobPhase.DOWNLOADING
    || job.phase === AppPackageJobPhase.PAUSED
    || job.phase === AppPackageJobPhase.READING_LOCAL
    || job.phase === AppPackageJobPhase.ACQUIRING_MISSING
    || (job.phase === AppPackageJobPhase.QUEUED && Number(job.bytesCompleted) > 0)
  );
}

export function appPackageProgressText(job: AppPackageJob): string | null {
  if (hasPackageTransferProgress(job) && job.bytesTotal) {
    const completed = safeUnsignedBigInt(job.bytesCompleted);
    const total = safeUnsignedBigInt(job.bytesTotal);
    if (completed !== null && total !== null && total > 0n) {
      const percent = Number((completed * 100n) / total);
      return `${Math.min(100, percent)}%`;
    }
  }
  if (job.progressBasis === AppPackageProgressBasis.STEPS && job.stepsTotal) {
    const completed = safeUnsignedBigInt(job.stepsCompleted);
    const total = safeUnsignedBigInt(job.stepsTotal);
    if (completed !== null && total !== null && total > 0n) return `${completed}/${total}`;
  }
  return null;
}

export function appPackageFailureReason(job: AppPackageJob): string | null {
  if (
    job.phase !== AppPackageJobPhase.FAILED
    && job.terminalResult !== AppPackageTerminalResult.FAILED
  ) return null;
  return job.reasonCode.trim() || null;
}

function safeUnsignedBigInt(value: string): bigint | null {
  if (!/^\d+$/u.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

export type AppsSortId = 'updated' | 'name' | 'activity';

export function sortAppsEntries(
  entries: readonly DesktopAppsEntry[],
  sort: AppsSortId,
): readonly DesktopAppsEntry[] {
  const copy = [...entries];
  if (sort === 'name') {
    return copy.sort((left, right) => (
      left.identity.displayName.localeCompare(right.identity.displayName)
      || left.identity.appId.localeCompare(right.identity.appId)
    ));
  }
  if (sort === 'activity') {
    return copy.sort((left, right) => (
      Number(isEntryRunActive(right)) - Number(isEntryRunActive(left))
      || right.identity.updatedAtUnixMs - left.identity.updatedAtUnixMs
      || left.identity.appId.localeCompare(right.identity.appId)
    ));
  }
  return copy.sort((left, right) => (
    right.identity.updatedAtUnixMs - left.identity.updatedAtUnixMs
    || left.identity.appId.localeCompare(right.identity.appId)
  ));
}

/**
 * "Needs attention" is a pure presentation derivation from owner data: a
 * failed supervised run, a failed Runtime package job, or an app AIConfig
 * posture that blocks usage. There is no renderer-local health truth.
 */
export function entryNeedsAttention(entry: DesktopAppsEntry): boolean {
  return entryOperationNeedsAttention(entry) || (entry.aiConfigSummary?.issues.length ?? 0) > 0;
}

export function entryOperationNeedsAttention(entry: DesktopAppsEntry): boolean {
  if (appRunVisualState(entry.run?.state ?? null) === 'failed') return true;
  const job = entry.packageJob;
  if (
    job
    && (job.phase === AppPackageJobPhase.FAILED
      || job.terminalResult === AppPackageTerminalResult.FAILED)
  ) return true;
  return false;
}

/**
 * The detail surface only exists while its entry is projected. `null` means
 * the library view; the controller never fabricates a fallback selection.
 */
export function resolveDetailEntryKey(
  entries: readonly DesktopAppsEntry[],
  currentEntryKey: string | null,
): string | null {
  if (currentEntryKey && entries.some((entry) => entry.identity.entryKey === currentEntryKey)) {
    return currentEntryKey;
  }
  return null;
}

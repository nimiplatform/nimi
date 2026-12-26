import { formatBytes } from '../../components/download-format.js';
import type {
  NimiRuntimeLocalTransferSessionSummary,
  NimiRuntimeLocalDownloadState,
  NimiRuntimeLocalTransferProgressEvent,
} from '@nimiplatform/sdk/runtime';
import { isNimiError, ReasonCode } from '@nimiplatform/sdk/types';
import type { TFunction } from 'i18next';
import {
  getNimiRuntimeReasonCodeMessage,
  NIMI_RUNTIME_REASON_CODES,
} from '@nimiplatform/sdk/runtime';
export type ProgressSessionState = {
  event: NimiRuntimeLocalTransferProgressEvent;
  updatedAtMs: number;
  createdAtMs: number;
  installSource?: 'catalog' | 'manual' | 'verified';
};

export const PROGRESS_SESSION_LIMIT = 6;
export const PROGRESS_RETENTION_MS = 15 * 60 * 1000;

export function isDownloadTerminal(state: NimiRuntimeLocalDownloadState): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled';
}

export function deriveDoneSuccessFromState(state: NimiRuntimeLocalDownloadState): { done: boolean; success: boolean } {
  if (state === 'completed') {
    return { done: true, success: true };
  }
  if (state === 'failed' || state === 'cancelled') {
    return { done: true, success: false };
  }
  return { done: false, success: false };
}

export function toProgressEventFromSummary(
  summary: NimiRuntimeLocalTransferSessionSummary,
): NimiRuntimeLocalTransferProgressEvent {
  const terminal = deriveDoneSuccessFromState(summary.state);
  return {
    installSessionId: summary.installSessionId,
    modelAssetId: summary.modelAssetId,
    sourceLabel: summary.sourceLabel,
    sessionKind: summary.sessionKind,
    phase: summary.phase,
    bytesReceived: summary.bytesReceived,
    bytesReused: summary.bytesReused,
    bytesVerified: summary.bytesVerified,
    bytesTotal: summary.bytesTotal,
    speedBytesPerSec: summary.speedBytesPerSec,
    etaSeconds: summary.etaSeconds,
    message: summary.message,
    state: summary.state,
    reasonCode: summary.reasonCode,
    disposition: summary.disposition,
    availableActions: summary.availableActions,
    relatedInstallSessionId: summary.relatedInstallSessionId,
    cleanupPending: summary.cleanupPending,
    planId: summary.planId,
    retryable: summary.retryable,
    done: terminal.done,
    success: terminal.success,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  };
}

/** Display title of a transfer: the Runtime's bounded source label, never an identity guess. */
export function transferDisplayLabel(
  event: Pick<NimiRuntimeLocalTransferProgressEvent, 'sourceLabel' | 'modelAssetId' | 'installSessionId'>,
): string {
  return event.sourceLabel || event.modelAssetId || event.installSessionId;
}

export function downloadStateLabel(state: NimiRuntimeLocalDownloadState, t: TFunction): string {
  if (state === 'queued') return t('runtimeConfig.localModelCenter.downloadState.queued', { defaultValue: 'Queued' });
  if (state === 'running') return t('runtimeConfig.localModelCenter.downloadState.running', { defaultValue: 'Running' });
  if (state === 'paused') return t('runtimeConfig.localModelCenter.downloadState.paused', { defaultValue: 'Paused' });
  if (state === 'failed') return t('runtimeConfig.localModelCenter.downloadState.failed', { defaultValue: 'Failed' });
  if (state === 'completed') return t('runtimeConfig.localModelCenter.downloadState.completed', { defaultValue: 'Completed' });
  return t('runtimeConfig.localModelCenter.downloadState.cancelled', { defaultValue: 'Cancelled' });
}



// Compact stat count for market cards (HuggingFace style): 951 -> "951",
// 1630 -> "1.63k", 12331673 -> "12.3M". Returns '' for absent/invalid input so
// callers can skip the stat entirely.
export function formatCompactCount(value: number | undefined): string {
  const safe = Number(value);
  if (!Number.isFinite(safe) || safe <= 0) return '';
  if (safe < 1000) return String(Math.round(safe));
  const units: ReadonlyArray<readonly [number, string]> = [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']];
  for (const [divisor, suffix] of units) {
    if (safe >= divisor) {
      const scaled = safe / divisor;
      const text = scaled >= 100 ? scaled.toFixed(0) : scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2);
      return `${text}${suffix}`;
    }
  }
  return String(Math.round(safe));
}

export function formatKnownDownloadSize(value: number | undefined, unknownLabel: string): string {
  const safe = Number(value);
  return Number.isFinite(safe) && safe > 0 ? formatBytes(safe) : unknownLabel;
}

export function isRuntimeInstallCancellation(error: unknown): boolean {
  return isNimiError(error)
    && error.reasonCode === NIMI_RUNTIME_REASON_CODES.AI_LOCAL_EXECUTION_CANCELED;
}





export function formatDownloadPhaseLabel(phase: string | undefined, t: TFunction): string {
  const normalized = String(phase || '').trim().toLowerCase();
  if (normalized === 'verify') return t('runtimeConfig.localModelCenter.downloadPhase.verify', { defaultValue: 'Verifying' });
  if (normalized === 'upsert') return t('runtimeConfig.localModelCenter.downloadPhase.upsert', { defaultValue: 'Finalizing' });
  if (normalized === 'download') return t('runtimeConfig.localModelCenter.downloadPhase.download', { defaultValue: 'Downloading' });
  return normalized || t('runtimeConfig.localModelCenter.downloadPhase.preparing', { defaultValue: 'Preparing' });
}

export function formatImportPhaseLabel(phase: string | undefined, t: TFunction): string {
  const normalized = String(phase || '').trim().toLowerCase();
  if (normalized === 'copy') return t('runtimeConfig.localModelCenter.importPhase.copy', { defaultValue: 'Copying' });
  if (normalized === 'move') return t('runtimeConfig.localModelCenter.importPhase.move', { defaultValue: 'Moving' });
  if (normalized === 'manifest') return t('runtimeConfig.localModelCenter.importPhase.manifest', { defaultValue: 'Writing manifest' });
  if (normalized === 'register' || normalized === 'upsert') return t('runtimeConfig.localModelCenter.importPhase.register', { defaultValue: 'Registering' });
  return normalized || t('runtimeConfig.localModelCenter.importPhase.preparing', { defaultValue: 'Preparing' });
}

export function basenameFromRuntimePath(value: string | undefined): string {
  const normalized = String(value || '').trim().replace(/\\/g, '/');
  if (!normalized) {
    return '';
  }
  const parts = normalized.split('/').filter(Boolean);
  return String(parts[parts.length - 1] || '').trim();
}

export function localSpeechReasonSummary(reasonCode: string | undefined): string {
  switch (String(reasonCode || '').trim()) {
    case ReasonCode.AI_LOCAL_SPEECH_PREFLIGHT_BLOCKED:
      return 'Could not start local speech on this device.';
    case ReasonCode.AI_LOCAL_SPEECH_DOWNLOAD_CONFIRMATION_REQUIRED:
      return 'Explicit download confirmation is required before local speech setup can continue.';
    case ReasonCode.AI_LOCAL_SPEECH_ENV_INIT_FAILED:
      return 'Could not prepare the local speech environment on this device.';
    case ReasonCode.AI_LOCAL_SPEECH_HOST_INIT_FAILED:
      return 'Could not start local speech on this device.';
    case ReasonCode.AI_LOCAL_SPEECH_CAPABILITY_DOWNLOAD_FAILED:
      return 'A required local speech file is missing or failed to download.';
    case ReasonCode.AI_LOCAL_SPEECH_BUNDLE_DEGRADED:
      return 'Local speech files on this device are incomplete or unavailable.';
    default:
      return '';
  }
}

// Human-readable summary for an unhealthy asset's reason code. Prefers the
// speech-specific copy, then falls back to the canonical Runtime reason-code
// message catalog. Returns ''
// for an unmapped code so callers render a generic message instead of leaking
// the raw machine identifier to the user.
export function assetUnhealthyReasonSummary(reasonCode: string | undefined): string {
  const speechSummary = localSpeechReasonSummary(reasonCode);
  if (speechSummary) {
    return speechSummary;
  }
  return getNimiRuntimeReasonCodeMessage(reasonCode)?.defaultMessage || '';
}

export function parseTimestamp(value: string | undefined): number {
  const raw = String(value || '').trim();
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

export function pruneProgressSessions(
  sessions: Record<string, ProgressSessionState>,
  nowMs: number,
): Record<string, ProgressSessionState> {
  let changed = false;
  const next: Record<string, ProgressSessionState> = {};
  for (const [sessionId, state] of Object.entries(sessions)) {
    const expired = state.event.done && (nowMs - state.updatedAtMs > PROGRESS_RETENTION_MS);
    if (expired) {
      changed = true;
      continue;
    }
    next[sessionId] = state;
  }
  return changed ? next : sessions;
}

function isInteractiveDownloadState(state: NimiRuntimeLocalDownloadState): boolean {
  return state === 'queued' || state === 'running' || state === 'paused' || state === 'failed';
}

export function sortProgressSessions(
  sessions: Record<string, ProgressSessionState>,
): ProgressSessionState[] {
  return Object.values(sessions).sort((left, right) => {
    const leftInteractive = isInteractiveDownloadState(left.event.state);
    const rightInteractive = isInteractiveDownloadState(right.event.state);
    if (leftInteractive !== rightInteractive) {
      return leftInteractive ? -1 : 1;
    }
    if (leftInteractive) {
      if (left.createdAtMs !== right.createdAtMs) {
        return left.createdAtMs - right.createdAtMs;
      }
      return left.event.installSessionId.localeCompare(right.event.installSessionId);
    }
    if (left.updatedAtMs !== right.updatedAtMs) {
      return right.updatedAtMs - left.updatedAtMs;
    }
    if (left.createdAtMs !== right.createdAtMs) {
      return right.createdAtMs - left.createdAtMs;
    }
    return right.event.installSessionId.localeCompare(left.event.installSessionId);
  });
}

// Split one transfer kind into the active list (queued/running/paused, capped
// at PROGRESS_SESSION_LIMIT) and the terminal history (failed/cancelled, most
// recent first). The cap applies to active entries only so terminal history can
// never squeeze live cards out of the list. Completed sessions are not
// displayed in either bucket.
export function partitionTransferSessionsByDisplayState(
  sessions: Record<string, ProgressSessionState>,
  sessionKind: NimiRuntimeLocalTransferProgressEvent['sessionKind'],
): { active: NimiRuntimeLocalTransferProgressEvent[]; terminal: NimiRuntimeLocalTransferProgressEvent[] } {
  const activeSessions: ProgressSessionState[] = [];
  const terminalSessions: ProgressSessionState[] = [];
  for (const item of sortProgressSessions(sessions)) {
    if (item.event.sessionKind !== sessionKind) {
      continue;
    }
    const state = item.event.state;
    if (state === 'queued' || state === 'running' || state === 'paused') {
      activeSessions.push(item);
    } else if (state === 'failed' || state === 'cancelled') {
      terminalSessions.push(item);
    }
  }
  terminalSessions.sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  return {
    active: activeSessions.slice(0, PROGRESS_SESSION_LIMIT).map((item) => item.event),
    terminal: terminalSessions.map((item) => item.event),
  };
}

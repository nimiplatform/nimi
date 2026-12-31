import type { PendingAttentionRecord, WorkSessionRecord } from '@nimiplatform/sdk/runtime/generated';
import type { NimiRuntimeAgentAIConfigSnapshot } from '../../infra/runtime-agent-ai-config.js';
import type { CapabilityPreparationState } from '../runtime-config/runtime-capability-inventory.js';

export type HomeOmniExternalLocality = 'same_host' | 'lan' | 'cloud';

type CommittedTextRoute =
  | 'cloud'
  | 'external-same-host'
  | 'external-lan'
  | 'external-cloud'
  | 'local'
  | 'unknown';

export type HomeOmniRouteStatus = CommittedTextRoute | 'loading' | 'local-setup' | 'local-preparing';

export type ProjectedHomeCommittedTextRoute = Readonly<{
  /** True when a ready Cloud or External route is committed for text.generate. */
  readyNonLocal: boolean;
  /** Route status derived from the snapshot alone (before query loading/error state). */
  status: CommittedTextRoute;
  /** Display label for the active cloud model or external target/executor. */
  modelLabel: string | null;
  /** External executor locality when status is an external variant. */
  externalLocality: HomeOmniExternalLocality | null;
}>;

export type ProjectedSessionAttention = Readonly<{
  id: string;
  workSessionRef: string;
  kind: 'pending_approval' | 'body_offline' | 'alarm' | 'interrupted';
  tone: 'warning' | 'danger' | 'info';
  title: string;
  remainingLabel: string | null;
  receiverName?: string;
}>;

export function formatRemainingApprovalTtl(expiresAtIso: string, nowMs: number): string | null {
  if (!expiresAtIso) return null;
  const expiresMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expiresMs)) return null;
  const diffMs = expiresMs - nowMs;
  if (diffMs <= 0) return null;
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours >= 1) return `${hours}h`;
  const minutes = Math.max(1, Math.ceil(diffMs / 60_000));
  return `${minutes}m`;
}

/**
 * Projects reader-authorized Runtime WatchSessionOverview records into Home attention entries.
 * Expired approvals are automatically hidden (anti-entropy, 02 §2.3).
 * Home NEVER duplicates PC approval submit buttons — every item routes to open the committed work receiver.
 */
export function projectSessionOverviewAttention(input: {
  readonly attentionItems: readonly PendingAttentionRecord[];
  readonly sessions: readonly WorkSessionRecord[];
  readonly nowMs?: number;
}): ProjectedSessionAttention[] {
  const nowMs = input.nowMs ?? Date.now();
  const sessionsByRef = new Map(input.sessions.map((item) => [item.workSessionRef, item]));
  const result: ProjectedSessionAttention[] = [];

  for (const item of input.attentionItems) {
    // Drop expired approvals automatically (02 §2.3 anti-entropy).
    if (item.expiresAt) {
      const expiresMs = Date.parse(item.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
        continue;
      }
    }
    let summaryText = '';
    if (item.summaryJson) {
      try {
        const parsed = JSON.parse(item.summaryJson) as Record<string, unknown>;
        if (typeof parsed.title === 'string' && parsed.title.trim()) {
          summaryText = parsed.title.trim();
        } else if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
          summaryText = parsed.summary.trim();
        }
      } catch {
        summaryText = '';
      }
    }
    const session = sessionsByRef.get(item.workSessionRef);
    const title = summaryText || session?.title || item.workSessionRef;
    const kindRaw = String(item.attentionKind || '').toLowerCase();
    const isAlarm = kindRaw.includes('alarm') || kindRaw.includes('reminder');
    const isInterrupted = kindRaw.includes('interrupt') || kindRaw.includes('uncertain');
    result.push({
      id: `session-attention:${item.attentionId}`,
      workSessionRef: item.workSessionRef,
      receiverName: session?.handoffReceiver?.displayName,
      kind: isAlarm ? 'alarm' : isInterrupted ? 'interrupted' : 'pending_approval',
      tone: isInterrupted ? 'danger' : isAlarm ? 'info' : 'warning',
      title,
      remainingLabel: formatRemainingApprovalTtl(item.expiresAt, nowMs),
    });
  }

  for (const session of input.sessions) {
    const isPcBody = session.sessionKind === 'pc_work'
      || session.ownerBodyKind === 'os.pc.workspace';
    // Only flag sessions that actually have offline queued work waiting for the PC body carrier.
    const isPendingOffline = session.status === 'queued_body_offline';
    if (isPcBody && isPendingOffline) {
      result.push({
        id: `session-offline:${session.workSessionRef}`,
        workSessionRef: session.workSessionRef,
        kind: 'body_offline',
        receiverName: session.handoffReceiver?.displayName,
        tone: 'info',
        title: session.title || session.workSessionRef,
        remainingLabel: null,
      });
    }
  }

  return result;
}

function normalizeExternalLocality(value: unknown): HomeOmniExternalLocality | null {
  return value === 'same_host' || value === 'lan' || value === 'cloud' ? value : null;
}

export function projectHomeCommittedTextRoute(
  snapshot: Pick<NimiRuntimeAgentAIConfigSnapshot, 'config' | 'effectiveSelections'> | undefined,
): ProjectedHomeCommittedTextRoute {
  const selection = snapshot?.effectiveSelections.find((item) => item.capabilityContract === 'text.generate');
  const capabilities = snapshot?.config?.capabilities ?? [];
  const textIntent = capabilities.find((entry) => entry.capabilityContract === 'text.generate');
  if (snapshot && !snapshot.config && snapshot.effectiveSelections.length === 0) {
    return { readyNonLocal: false, status: 'local', modelLabel: null, externalLocality: null };
  }
  if (!selection || selection.state !== 'ready') {
    return { readyNonLocal: false, status: 'unknown', modelLabel: null, externalLocality: null };
  }
  if (textIntent?.route?.oneofKind === 'cloud') {
    const cloud = textIntent.route.cloud;
    let modelLabel: string | null = cloud.target?.modelId?.trim() || null;
    if (!modelLabel && selection.resource?.oneofKind === 'cloud') {
      modelLabel = selection.resource.cloud.target.label.trim() || null;
    }
    if (!modelLabel && cloud.target?.provider?.trim()) {
      modelLabel = cloud.target.provider.trim();
    }
    return { readyNonLocal: true, status: 'cloud', modelLabel, externalLocality: null };
  }
  if (textIntent?.route?.oneofKind === 'external') {
    const effectiveExternal = selection.resource?.oneofKind === 'external' ? selection.resource.external : null;
    const externalLocality = normalizeExternalLocality(effectiveExternal?.target.locality)
      ?? normalizeExternalLocality(effectiveExternal?.executor.locality);
    if (!effectiveExternal || !externalLocality) {
      return { readyNonLocal: false, status: 'unknown', modelLabel: null, externalLocality: null };
    }
    const targetLabel = effectiveExternal.target.displayName.trim() || textIntent.route.external.targetRef.trim();
    const executorLabel = effectiveExternal.executor.displayName.trim() || textIntent.route.external.executorRef.trim();
    const modelLabel = targetLabel && executorLabel && targetLabel !== executorLabel
      ? `${targetLabel} · ${executorLabel}`
      : targetLabel || executorLabel || null;
    const status: CommittedTextRoute = externalLocality === 'same_host'
      ? 'external-same-host'
      : externalLocality === 'lan'
        ? 'external-lan'
        : 'external-cloud';
    return { readyNonLocal: true, status, modelLabel, externalLocality };
  }
  if (textIntent?.route?.oneofKind === 'local' || (!textIntent && selection.resource?.oneofKind === 'local')) {
    return { readyNonLocal: false, status: 'local', modelLabel: null, externalLocality: null };
  }
  return { readyNonLocal: false, status: 'unknown', modelLabel: null, externalLocality: null };
}

export function resolveHomeOmniRouteStatus(input: {
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly route: ProjectedHomeCommittedTextRoute;
  readonly localTextState: CapabilityPreparationState;
}): HomeOmniRouteStatus {
  if (input.isPending || input.isFetching) return 'loading';
  if (input.isError) return 'unknown';
  if (input.route.status !== 'local') return input.route.status;
  // An empty shared configuration defaults to local routing, even on a new PC with no model.
  switch (input.localTextState) {
    case 'ready': return 'local';
    case 'preparing': return 'local-preparing';
    case 'attention':
    case 'unset': return 'local-setup';
    case 'unknown': return 'unknown';
  }
}

export function isHomeTextSetupNeeded(input: {
  readonly inventoryPending: boolean;
  readonly preparationPending: boolean;
  readonly inventoryError: boolean;
  readonly sharedAIConfigLoading: boolean;
  readonly committedTextRoute: ProjectedHomeCommittedTextRoute;
  readonly effectiveTextState: string;
}): boolean {
  return !input.inventoryPending
    && !input.preparationPending
    && !input.inventoryError
    && !input.sharedAIConfigLoading
    && !input.committedTextRoute.readyNonLocal
    && (input.effectiveTextState === 'unset' || input.effectiveTextState === 'attention');
}

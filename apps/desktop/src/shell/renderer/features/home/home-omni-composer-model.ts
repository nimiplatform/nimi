import {
  RouteAndSubmitOutcome,
  type BrainSessionEventEnvelope,
  type PendingAttentionRecord,
  type RouteAndSubmitInputRequest,
  type RouteAndSubmitInputResponse,
  type SessionRouteCandidate,
  type WorkSessionRecord,
} from '@nimiplatform/sdk/runtime/generated';
import type { NimiRuntimeAgentAIConfigSnapshot } from '../../infra/runtime-agent-ai-config.js';

export type HomeOmniExternalLocality = 'same_host' | 'lan' | 'cloud';

export type HomeOmniRouteStatus =
  | 'cloud'
  | 'external-same-host'
  | 'external-lan'
  | 'external-cloud'
  | 'local'
  | 'loading'
  | 'unknown';

export type ProjectedHomeCommittedTextRoute = Readonly<{
  /** True when a ready Cloud or External route is committed for text.generate. */
  readyNonLocal: boolean;
  /** Route status derived from the snapshot alone (before query loading/error state). */
  status: Exclude<HomeOmniRouteStatus, 'loading'>;
  /** Display label for the active cloud model or external target/executor. */
  modelLabel: string | null;
  /** External executor locality when status is an external variant. */
  externalLocality: HomeOmniExternalLocality | null;
}>;

export type OmniTriggerKind = 'human' | 'partner' | 'session';

export type OmniTriggerMatch = Readonly<{
  kind: OmniTriggerKind;
  triggerStart: number;
  triggerEnd: number;
  query: string;
}>;

export type OmniPartnerMode = 'work' | 'companion';

export type OmniTargetSelection =
  | Readonly<{ kind: 'auto' }>
  | Readonly<{
      kind: 'human';
      contactId: string;
      displayName: string;
      handle?: string | null;
    }>
  | Readonly<{
      kind: 'partner';
      agentHandle: string;
      displayName: string;
      mode: OmniPartnerMode;
    }>
  | Readonly<{
      kind: 'session';
      workSessionRef: string;
      sessionKind: string;
      title: string;
      archived?: boolean;
      agentHandle?: string;
    }>;

export type OmniAttachmentState = Readonly<{
  /** Read-only reference files (default for drag-drop and "+ Attach reference file"). Never grants write access. */
  attachmentPaths: readonly string[];
  /** Explicitly authorized writable workspace root directory. */
  workspaceRoot: string | null;
  workspaceWritable: boolean;
}>;

export type OmniLightQaMessage = Readonly<{
  id: string;
  role: 'user' | 'assistant';
  text: string;
  seq: number;
  streaming?: boolean;
}>;

export type OmniLightQaCardState = Readonly<{
  workSessionRef: string;
  agentHandle: string;
  agentDisplayName: string;
  messages: readonly OmniLightQaMessage[];
  lastSeq: number;
  streaming: boolean;
  turnCount: number;
  promotedToSessionRef: string | null;
  promotedHandoffTurns: number;
  errorMessage: string | null;
  errorNeedsConfig?: boolean;
}>;

export type OmniDisambiguationState = Readonly<{
  /** Preserved exact pre-session request_id so re-submitting after picking 1/2/3 is atomic & conflict-free (FT-02). */
  requestId: string;
  draftText: string;
  candidates: readonly SessionRouteCandidate[];
}>;

export const EMPTY_OMNI_ATTACHMENTS: OmniAttachmentState = Object.freeze({
  attachmentPaths: [],
  workspaceRoot: null,
  workspaceWritable: false,
});

const TRIGGER_CHAR_TO_KIND: Readonly<Record<string, OmniTriggerKind>> = {
  '@': 'human',
  '＠': 'human',
  '~': 'partner',
  '～': 'partner',
  '#': 'session',
  '＃': 'session',
};

const CODE_DIRECTIVE_PATTERN = /^#(?:include|define|ifdef|ifndef|endif|pragma|undef|elif|else|error|warning|line|region|endregion|import)\b/i;

/**
 * Strict v2.1 symbol trigger parser (02 §2.2).
 * - Only triggers when `@`/`＠`, `~`/`～`, `#`/`＃` sits at index 0 or immediately after whitespace.
 * - Never triggers inside emails (`a@b.com`), numeric ranges (`3~5天`), home paths (`~/docs`),
 *   URL fragments (`https://a.com#top`), or code directives (`#include`).
 */
export function parseOmniTriggerToken(text: string, caretIndex: number): OmniTriggerMatch | null {
  if (!text || caretIndex <= 0) return null;
  const clampedCaret = Math.min(caretIndex, text.length);
  const beforeCaret = text.slice(0, clampedCaret);

  // Walk backward from caret until whitespace or start of string.
  let tokenStart = clampedCaret;
  while (tokenStart > 0 && !/\s/u.test(beforeCaret[tokenStart - 1] ?? '')) {
    tokenStart -= 1;
  }
  const token = beforeCaret.slice(tokenStart, clampedCaret);
  if (!token) return null;

  const firstChar = token[0] ?? '';
  const kind = TRIGGER_CHAR_TO_KIND[firstChar];
  if (!kind) return null;

  // Guard: trigger symbol MUST be at start-of-string or preceded by whitespace (already guaranteed by tokenStart walk).
  // Guard: reject home directory path prefixes (`~/docs`, `~\docs`).
  if (kind === 'partner' && (token.startsWith('~/') || token.startsWith('~\\') || token.startsWith('～/'))) {
    return null;
  }

  // Guard: reject C/C++/C# preprocessor directives (`#include`, `#define`, etc.).
  if (kind === 'session' && CODE_DIRECTIVE_PATTERN.test(token)) {
    return null;
  }

  const query = token.slice(1);
  // Guard: reject if query contains path separators or protocol punctuation (e.g. accidental paste).
  if (query.includes('://')) return null;

  return {
    kind,
    triggerStart: tokenStart,
    triggerEnd: clampedCaret,
    query,
  };
}

export function stripOmniTriggerToken(text: string, match: OmniTriggerMatch): string {
  const before = text.slice(0, match.triggerStart);
  const after = text.slice(match.triggerEnd);
  return `${before}${after}`.replace(/^\s+/u, '');
}

export function hasOmniFileContext(attachments: OmniAttachmentState): boolean {
  return attachments.attachmentPaths.length > 0 || Boolean(attachments.workspaceRoot);
}

/**
 * Enforces v2.1 §2.1 rule: when files or a workspace are attached, partner mode is locked to
 * `harness` (work) and cannot toggle back to `companion` (pure companion).
 */
export function resolveEffectivePartnerMode(
  mode: OmniPartnerMode,
  attachments: OmniAttachmentState,
): OmniPartnerMode {
  return hasOmniFileContext(attachments) ? 'work' : mode;
}

export function toggleOmniPartnerMode(
  target: OmniTargetSelection,
  attachments: OmniAttachmentState,
): OmniTargetSelection {
  if (target.kind !== 'partner') return target;
  if (hasOmniFileContext(attachments)) {
    return target.mode === 'work' ? target : { ...target, mode: 'work' };
  }
  return {
    ...target,
    mode: target.mode === 'work' ? 'companion' : 'work',
  };
}

export function addReadOnlyAttachmentPaths(
  current: OmniAttachmentState,
  paths: readonly string[],
): OmniAttachmentState {
  const seen = new Set(current.attachmentPaths);
  const merged = [...current.attachmentPaths];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    merged.push(trimmed);
  }
  return {
    ...current,
    attachmentPaths: merged,
  };
}

export function removeReadOnlyAttachmentPath(
  current: OmniAttachmentState,
  pathToRemove: string,
): OmniAttachmentState {
  return {
    ...current,
    attachmentPaths: current.attachmentPaths.filter((item) => item !== pathToRemove),
  };
}

export function bindWritableWorkspaceRoot(
  current: OmniAttachmentState,
  workspaceRoot: string,
): OmniAttachmentState {
  const trimmed = workspaceRoot.trim();
  if (!trimmed) return current;
  return {
    ...current,
    workspaceRoot: trimmed,
    workspaceWritable: true,
  };
}

export function clearWritableWorkspaceRoot(current: OmniAttachmentState): OmniAttachmentState {
  return {
    ...current,
    workspaceRoot: null,
    workspaceWritable: false,
  };
}

const PINNED_PARTNER_STORAGE_PREFIX = 'nimi.home.omni.pinnedPartner:';

export function readPinnedPartnerHandle(accountKey: string | null): string | null {
  if (!accountKey || typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(`${PINNED_PARTNER_STORAGE_PREFIX}${accountKey}`);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

export function writePinnedPartnerHandle(accountKey: string | null, agentHandle: string | null): void {
  if (!accountKey || typeof window === 'undefined') return;
  try {
    const key = `${PINNED_PARTNER_STORAGE_PREFIX}${accountKey}`;
    if (!agentHandle || !agentHandle.trim()) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, agentHandle.trim());
    }
  } catch {
    // Ignore storage quota/privacy failures.
  }
}

export function buildRouteAndSubmitRequest(input: {
  readonly requestId: string;
  readonly text: string;
  readonly agentHandle: string;
  readonly target: OmniTargetSelection;
  readonly attachments: OmniAttachmentState;
  readonly activeLightQa: OmniLightQaCardState | null;
  readonly selectedCandidateRef?: string;
  readonly promoteToPcWork?: boolean;
}): RouteAndSubmitInputRequest {
  const explicitWorkSessionRef = input.target.kind === 'session'
    ? input.target.workSessionRef
    : '';
  // Only set cardSourceSessionRef when explicitly promoting a light Q&A card to pc_work
  // (e.g., attaching files/workspace or explicit promotion). Normal turns 2-3 must leave it empty
  // so Runtime continues general_inbox and auto-promotes on turn 4 with <= 6 turns of handoff history.
  const shouldPromoteCard = input.promoteToPcWork === true || hasOmniFileContext(input.attachments);
  const cardSourceSessionRef = input.activeLightQa && !explicitWorkSessionRef && !input.selectedCandidateRef && shouldPromoteCard
    ? input.activeLightQa.workSessionRef
    : '';
  const cardSourceMaxSeq = cardSourceSessionRef && input.activeLightQa
    ? String(input.activeLightQa.lastSeq)
    : '0';

  return {
    agentHandle: input.agentHandle,
    requestId: input.requestId,
    text: input.text,
    explicitWorkSessionRef,
    entrySurface: 'home_omni',
    workspaceRoot: input.attachments.workspaceRoot ?? '',
    workspaceWritable: input.attachments.workspaceWritable,
    attachmentPaths: [...input.attachments.attachmentPaths],
    cardSourceSessionRef,
    cardSourceMaxSeq,
    handoffBriefText: '',
    replyToMessageRef: '',
    delegationObjectId: '',
    selectedCandidateRef: input.selectedCandidateRef ?? '',
    trustTierHint: 'trusted',
  };
}

export function isAmbiguousRouteOutcome(response: RouteAndSubmitInputResponse): boolean {
  return response.outcome === RouteAndSubmitOutcome.AMBIGUOUS_CANDIDATES;
}

export function isLightQaRouteResponse(response: RouteAndSubmitInputResponse): boolean {
  return (
    response.outcome === RouteAndSubmitOutcome.ACCEPTED
    && (
      response.sessionKind === 'general_inbox'
      || response.ownerBodyKind === 'brain'
    )
  );
}

export function isPcWorkRouteResponse(response: RouteAndSubmitInputResponse): boolean {
  return (
    (response.outcome === RouteAndSubmitOutcome.ACCEPTED || response.outcome === RouteAndSubmitOutcome.DEFERRED_BODY_OFFLINE)
    && (response.sessionKind === 'pc_work' || response.ownerBodyKind === 'os.pc.workspace')
  );
}

export type ParsedBrainSessionEvent =
  | Readonly<{ kind: 'assistant_delta'; text: string; seq: number }>
  | Readonly<{ kind: 'assistant_done'; text: string; seq: number }>
  | Readonly<{ kind: 'error'; message: string; reasonCode?: string; seq: number }>
  | Readonly<{ kind: 'other'; seq: number }>;

export function parseBrainSessionEvent(envelope: BrainSessionEventEnvelope): ParsedBrainSessionEvent {
  const seq = Number(envelope.seq || 0);
  let payload: Record<string, unknown> = {};
  if (envelope.payloadJson) {
    try {
      const parsed = JSON.parse(envelope.payloadJson) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      payload = {};
    }
  }
  const eventType = String(envelope.eventType || '').toLowerCase();
  if (eventType.includes('delta') || eventType === 'assistant_chunk' || eventType === 'text_delta') {
    const text = typeof payload.delta === 'string'
      ? payload.delta
      : typeof payload.text === 'string'
        ? payload.text
        : '';
    return { kind: 'assistant_delta', text, seq };
  }
  if (eventType === 'assistant_message' || eventType === 'turn_completed' || eventType === 'completed') {
    const text = typeof payload.text === 'string'
      ? payload.text
      : typeof payload.content === 'string'
        ? payload.content
        : '';
    return { kind: 'assistant_done', text, seq };
  }
  if (eventType.includes('error') || eventType.includes('failed')) {
    const message = typeof payload.message === 'string'
      ? payload.message
      : typeof payload.error === 'string'
        ? payload.error
        : '';
    const reasonCode = typeof payload.reasonCode === 'string' && payload.reasonCode.trim()
      ? payload.reasonCode.trim()
      : typeof payload.reason_code === 'string' && payload.reason_code.trim()
        ? payload.reason_code.trim()
        : typeof payload.code === 'string' && payload.code.trim()
          ? payload.code.trim()
          : undefined;
    return { kind: 'error', message, ...(reasonCode ? { reasonCode } : {}), seq };
  }
  return { kind: 'other', seq };
}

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
    const status: Exclude<HomeOmniRouteStatus, 'loading'> = externalLocality === 'same_host'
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
}): HomeOmniRouteStatus {
  if (input.isPending || input.isFetching) return 'loading';
  if (input.isError) return 'unknown';
  return input.route.status;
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

import type {
  NimiAppActivityRecord,
  NimiAppActivitySubscription,
  NimiLocalAppActivityClient,
} from '@nimiplatform/sdk/app';
import type { DesktopAppsEntry } from '../apps/apps-panel-projection.js';

export const DEFAULT_HARNESS_HANDOFF_WAIT_MS = 5_000;
const TARGETED_ACTIVITY_PAGE_SIZE = 50;
export const MAX_ACTIVITY_LOOKUP_PAGES = 20;

export function matchesHarnessWorkSessionActivity(
  record: NimiAppActivityRecord,
  workSessionRef: string,
  carrierAppId: string,
): boolean {
  if (!record.source.available || record.source.appId !== carrierAppId) return false;
  return record.objectRef === `work-session:${workSessionRef}` || record.objectRef === workSessionRef;
}

export type OpenHarnessWorkSessionInput = Readonly<{
  workSessionRef: string;
  carrierEntry: DesktopAppsEntry;
  cachedRecords: readonly NimiAppActivityRecord[];
  activity: Pick<NimiLocalAppActivityClient, 'list' | 'subscribe' | 'open'>;
  launchOrFocusCarrier: (entry: DesktopAppsEntry) => Promise<void>;
  onOpened: () => void;
  signal: AbortSignal;
  waitTimeoutMs?: number;
}>;

export type OpenHarnessWorkSessionResult =
  | { readonly status: 'opened' }
  | { readonly status: 'not-located' }
  | { readonly status: 'open-failed' };

/**
 * Opens a Harness work session via zero-privilege App Activity deep-link without
 * blind retry polling timers:
 *   1. Check the live in-memory Home activity projection first (0 RPCs).
 *   2. Query page 1 (filtered to `kind: 'activity'` and the carrier's `sourceRef`
 *      when known) to check newest items and capture the authoritative
 *      `baselineChangeSeq`. If page 1 misses and `nextPageToken` is present,
 *      follow cursors across the existing snapshot (bounded to
 *      `MAX_ACTIVITY_LOOKUP_PAGES`, honoring `signal.aborted`) to locate older
 *      quiescent sessions beyond the first 50 records.
 *   3. Subscribe once to live `activity.subscribe({ afterChangeSeq })` changes,
 *      launch the carrier if not running, and wake up immediately on the matching
 *      upsert event (with a bounded abortable timeout and clean focus fallback).
 */
export async function openHarnessWorkSession(
  input: OpenHarnessWorkSessionInput,
): Promise<OpenHarnessWorkSessionResult> {
  const {
    workSessionRef,
    carrierEntry,
    cachedRecords,
    activity,
    launchOrFocusCarrier,
    onOpened,
    signal,
    waitTimeoutMs = DEFAULT_HARNESS_HANDOFF_WAIT_MS,
  } = input;
  const carrierAppId = carrierEntry.identity.appId;

  const tryOpenRecord = async (record: NimiAppActivityRecord): Promise<'opened' | 'missing' | 'failed'> => {
    const result = await activity.open({ activityId: record.activityId });
    signal.throwIfAborted();
    if (result.outcome === 'opened') {
      onOpened();
      return 'opened';
    }
    if (result.reason === 'activity-unavailable' || result.reason === 'source-unavailable') {
      return 'missing';
    }
    return 'failed';
  };

  signal.throwIfAborted();

  // 1. Instant in-memory lookup against Home's live subscribed activity records.
  const cachedMatch = cachedRecords.find((item) =>
    matchesHarnessWorkSessionActivity(item, workSessionRef, carrierAppId),
  );
  if (cachedMatch) {
    const outcome = await tryOpenRecord(cachedMatch);
    if (outcome === 'opened') return { status: 'opened' };
    if (outcome === 'failed') return { status: 'open-failed' };
  }

  // 2. Targeted snapshot lookup: fetch page 1 to inspect newest records and establish
  // baselineChangeSeq, then follow nextPageToken (bounded to MAX_ACTIVITY_LOOKUP_PAGES)
  // to locate existing quiescent sessions beyond the first 50 records.
  // Only scope filter.sourceRef when cachedRecords identify exactly one available registration
  // for this carrierAppId (avoids hiding an active local-dev/installed sourceRef behind another).
  const availableSourceRefs = new Set(
    cachedRecords
      .filter((item) => item.source.available && item.source.appId === carrierAppId && Boolean(item.source.sourceRef))
      .map((item) => item.source.sourceRef),
  );
  const knownSourceRef = availableSourceRefs.size === 1 ? [...availableSourceRefs][0] : undefined;
  const listFilter = knownSourceRef
    ? { kind: 'activity' as const, sourceRef: knownSourceRef }
    : { kind: 'activity' as const };

  let baselineChangeSeq = '0';
  let pageToken: string | undefined;
  const seenPageTokens = new Set<string>();

  for (let pageIndex = 0; pageIndex < MAX_ACTIVITY_LOOKUP_PAGES; pageIndex += 1) {
    signal.throwIfAborted();
    const page = await activity.list(
      pageToken
        ? { filter: listFilter, pageSize: TARGETED_ACTIVITY_PAGE_SIZE, pageToken }
        : { filter: listFilter, pageSize: TARGETED_ACTIVITY_PAGE_SIZE },
    );
    signal.throwIfAborted();
    if (pageIndex === 0) {
      baselineChangeSeq = page.baselineChangeSeq;
    }

    const pageMatch = page.records.find((item) =>
      matchesHarnessWorkSessionActivity(item, workSessionRef, carrierAppId),
    );
    if (pageMatch) {
      const outcome = await tryOpenRecord(pageMatch);
      if (outcome === 'opened') return { status: 'opened' };
      if (outcome === 'failed') return { status: 'open-failed' };
    }

    const nextPageToken = typeof page.nextPageToken === 'string' && page.nextPageToken.length > 0
      ? page.nextPageToken
      : null;
    if (!nextPageToken || seenPageTokens.has(nextPageToken)) {
      break;
    }
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  }

  // 3. Event-driven live handoff: subscribe BEFORE launching so no publication event is missed.
  let subscription: NimiAppActivitySubscription | null = null;
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const cancelSubscription = () => {
    const active = subscription;
    subscription = null;
    if (active) {
      void active.cancel().catch(() => undefined);
    }
  };
  const onAbort = () => {
    cancelSubscription();
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    try {
      subscription = await activity.subscribe({ afterChangeSeq: baselineChangeSeq });
    } catch {
      subscription = null;
    }
    signal.throwIfAborted();

    const wasRunning = carrierEntry.run?.state === 'running';
    if (!wasRunning) {
      await launchOrFocusCarrier(carrierEntry);
      signal.throwIfAborted();
    }

    if (subscription) {
      const activeStream = subscription;
      timeoutId = setTimeout(() => {
        timedOut = true;
        cancelSubscription();
      }, waitTimeoutMs);

      try {
        for await (const change of activeStream) {
          if (signal.aborted || timedOut) break;
          if (
            change.kind === 'upsert'
            && matchesHarnessWorkSessionActivity(change.record, workSessionRef, carrierAppId)
          ) {
            if (timeoutId !== undefined) {
              clearTimeout(timeoutId);
              timeoutId = undefined;
            }
            cancelSubscription();
            const outcome = await tryOpenRecord(change.record);
            if (outcome === 'opened') return { status: 'opened' };
            if (outcome === 'failed') return { status: 'open-failed' };
            break;
          }
        }
      } catch (streamError) {
        if (signal.aborted) throw streamError;
        // Stream cancellation on timeout or transient disconnect falls through cleanly.
      }
    }

    signal.throwIfAborted();
    if (wasRunning) {
      await launchOrFocusCarrier(carrierEntry).catch(() => undefined);
    }
    return { status: 'not-located' };
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
    signal.removeEventListener('abort', onAbort);
    cancelSubscription();
  }
}

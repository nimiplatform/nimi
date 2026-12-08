import {
  RemoteAppWakeOutcome,
  type SubscribeRemoteAppWakeRequestsResponse,
} from '@nimiplatform/sdk/runtime/wire-types';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type { InstalledAppRun } from '../../../shared/installed-app-types.js';
import type { DesktopRendererSdkPort } from '../../renderer/sdk-port.js';

const DEFAULT_RETRY_BASE_MS = 1_000;
const DEFAULT_RETRY_MAX_MS = 15_000;
const MAX_LAUNCH_SELECTOR_BYTES = 160;
const MAX_WAKE_ERROR_MESSAGE_LENGTH = 240;
const REPORT_TIMEOUT_MS = 10_000;

export type DesktopRemoteWakeRpcPort = Pick<
  ReturnType<DesktopRendererSdkPort['accountProduct']>['remoteAccess'],
  'subscribeRemoteAppWakeRequests' | 'reportRemoteAppWakeResult'
>;

export type HomeRemoteWakeSubscriber = {
  start(): void;
  stop(): void;
};

export function selectorsEqual(
  left: Uint8Array | readonly number[] | null | undefined,
  right: Uint8Array | readonly number[] | null | undefined,
): boolean {
  if (!left || !right || left.length === 0 || left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function parseDeadlineUnixMs(raw: string | number | bigint | undefined): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function boundErrorMessage(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) return '';
  return trimmed.length > MAX_WAKE_ERROR_MESSAGE_LENGTH
    ? trimmed.slice(0, MAX_WAKE_ERROR_MESSAGE_LENGTH)
    : trimmed;
}

function formatWakeLaunchError(error: unknown): string {
  const reasonCode = extractNimiErrorFields(error).reasonCode;
  if (reasonCode) return boundErrorMessage(reasonCode);
  if (error instanceof Error && error.message.trim()) {
    return boundErrorMessage(error.message);
  }
  return 'Installed app failed to launch.';
}

/**
 * Subscribes to Runtime's Home-only remote wake request stream while signed in,
 * checks or launches the exact installed app identified by `launchSelector`,
 * and reports the terminal outcome via `ReportRemoteAppWakeResult`.
 */
export function createHomeRemoteWakeSubscriber(input: {
  readonly remoteAccess: DesktopRemoteWakeRpcPort;
  readonly listInstalledAppRuns?: () => Promise<readonly InstalledAppRun[]>;
  readonly launchInstalledApp: (selector: Uint8Array) => Promise<InstalledAppRun>;
  readonly now?: () => number;
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
  readonly onError?: (stage: 'stream' | 'report', error: unknown) => void;
}): HomeRemoteWakeSubscriber {
  const now = input.now ?? Date.now;
  const retryBaseMs = Math.max(10, input.retryBaseMs ?? DEFAULT_RETRY_BASE_MS);
  const retryMaxMs = Math.max(retryBaseMs, input.retryMaxMs ?? DEFAULT_RETRY_MAX_MS);

  let active = false;
  let epoch = 0;
  let controller: AbortController | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const inFlightWakeIds = new Set<string>();

  const reportOutcome = async (
    capturedEpoch: number,
    wakeId: string,
    outcome: RemoteAppWakeOutcome,
    errorMessage: string,
  ): Promise<void> => {
    if (!active || capturedEpoch !== epoch) return;
    try {
      await input.remoteAccess.reportRemoteAppWakeResult(
        {
          wakeId,
          outcome,
          errorMessage: boundErrorMessage(errorMessage),
        },
        {
          signal: controller?.signal,
          timeoutMs: REPORT_TIMEOUT_MS,
        },
      );
    } catch (error) {
      if (active && capturedEpoch === epoch) {
        input.onError?.('report', error);
      }
    }
  };

  const handleWakeRequest = async (
    request: SubscribeRemoteAppWakeRequestsResponse,
    capturedEpoch: number,
  ): Promise<void> => {
    const wakeId = typeof request.wakeId === 'string' ? request.wakeId.trim() : '';
    if (!wakeId || inFlightWakeIds.has(wakeId)) return;
    inFlightWakeIds.add(wakeId);
    try {
      const selector = request.launchSelector instanceof Uint8Array
        ? request.launchSelector
        : Uint8Array.from(request.launchSelector ?? []);
      if (selector.length === 0 || selector.length > MAX_LAUNCH_SELECTOR_BYTES) {
        await reportOutcome(
          capturedEpoch,
          wakeId,
          RemoteAppWakeOutcome.REJECTED,
          'Invalid launch selector.',
        );
        return;
      }

      const deadlineMs = parseDeadlineUnixMs(request.deadlineUnixMs);
      if (deadlineMs !== null && now() >= deadlineMs) {
        await reportOutcome(
          capturedEpoch,
          wakeId,
          RemoteAppWakeOutcome.REJECTED,
          'Remote wake request expired before launch.',
        );
        return;
      }

      if (input.listInstalledAppRuns) {
        try {
          const runs = await input.listInstalledAppRuns();
          if (!active || capturedEpoch !== epoch) return;
          const existing = runs.find((run) => selectorsEqual(run.launchSelector, selector));
          if (existing?.state === 'running') {
            await reportOutcome(capturedEpoch, wakeId, RemoteAppWakeOutcome.ALREADY_RUNNING, '');
            return;
          }
        } catch {
          // Fall through to launchInstalledApp when run inspection is transiently unavailable.
        }
      }

      if (deadlineMs !== null && now() >= deadlineMs) {
        await reportOutcome(
          capturedEpoch,
          wakeId,
          RemoteAppWakeOutcome.REJECTED,
          'Remote wake request expired before launch.',
        );
        return;
      }

      try {
        const run = await input.launchInstalledApp(selector.slice());
        if (!active || capturedEpoch !== epoch) return;
        if (run.state === 'running' || run.state === 'launching') {
          await reportOutcome(capturedEpoch, wakeId, RemoteAppWakeOutcome.LAUNCHED, '');
          return;
        }
        const detail = (run.message || run.reasonCode || 'Installed app failed to launch.').trim();
        await reportOutcome(capturedEpoch, wakeId, RemoteAppWakeOutcome.LAUNCH_FAILED, detail);
      } catch (error) {
        if (!active || capturedEpoch !== epoch) return;
        await reportOutcome(
          capturedEpoch,
          wakeId,
          RemoteAppWakeOutcome.LAUNCH_FAILED,
          formatWakeLaunchError(error),
        );
      }
    } finally {
      inFlightWakeIds.delete(wakeId);
    }
  };

  const scheduleReconnect = (capturedEpoch: number, backoffMs: number): void => {
    if (!active || capturedEpoch !== epoch) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void observe(capturedEpoch, Math.min(backoffMs * 2, retryMaxMs));
    }, backoffMs);
  };

  const observe = async (capturedEpoch: number, backoffMs: number): Promise<void> => {
    try {
      for await (const request of input.remoteAccess.subscribeRemoteAppWakeRequests(
        {},
        { signal: controller?.signal },
      )) {
        if (!active || capturedEpoch !== epoch) return;
        backoffMs = retryBaseMs;
        void handleWakeRequest(request, capturedEpoch);
      }
      if (active && capturedEpoch === epoch) {
        scheduleReconnect(capturedEpoch, backoffMs);
      }
    } catch (error) {
      if (!active || capturedEpoch !== epoch) return;
      input.onError?.('stream', error);
      scheduleReconnect(capturedEpoch, backoffMs);
    }
  };

  const start = (): void => {
    if (active) return;
    active = true;
    epoch += 1;
    controller = new AbortController();
    void observe(epoch, retryBaseMs);
  };

  const stop = (): void => {
    active = false;
    epoch += 1;
    controller?.abort();
    controller = undefined;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    inFlightWakeIds.clear();
  };

  return { start, stop };
}

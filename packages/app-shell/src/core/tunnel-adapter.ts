import type {
  RemoteAppTunnelStatus,
  RemoteAppWakeResult,
  RemoteTunnelClient,
} from '@nimiplatform/sdk/runtime/remote';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type {
  NimiShellTunnelStatus,
  NimiShellTunnelTransport,
  NimiShellTunnelWebSocketChannel,
} from './types.js';

const TUNNEL_UNAVAILABLE_REASON_CODES = new Set([
  'REMOTE_TUNNEL_RESET_BACKEND_UNAVAILABLE',
  'REMOTE_TUNNEL_RESET_HOST_DISCONNECTED',
  'REMOTE_TUNNEL_RESET_SOURCE_PAUSED',
  'REMOTE_TUNNEL_GOAWAY',
  'SDK_RUNTIME_REMOTE_UNAVAILABLE',
]);

export function isSdkRemoteTunnelClient(value: unknown): value is RemoteTunnelClient {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.fetch === 'function'
    && typeof candidate.openWebSocket === 'function'
    && typeof candidate.getStatus === 'function'
    && typeof candidate.requestWake === 'function'
  );
}

export function extractSdkRemoteTunnelClient(client: unknown): RemoteTunnelClient | null {
  if (!client || typeof client !== 'object') return null;
  const tunnel = (client as { readonly tunnel?: unknown }).tunnel;
  return isSdkRemoteTunnelClient(tunnel) ? tunnel : null;
}

export function mapRemoteTunnelStatus(
  status: RemoteAppTunnelStatus,
  pcDisplayName?: string,
): NimiShellTunnelStatus {
  const ready = Boolean(status.tunnelReady && status.appRunning);
  return Object.freeze({
    state: ready ? 'ready' : 'app-not-running',
    wakeEnabled: Boolean(status.wakePolicyEnabled),
    desktopHomeAvailable: Boolean(status.desktopHomeAvailable),
    ...(pcDisplayName ? { pcDisplayName } : {}),
  });
}

export function mapRemoteWakeResult(
  result: RemoteAppWakeResult,
  previous: NimiShellTunnelStatus | null,
  pcDisplayName?: string,
): NimiShellTunnelStatus {
  const pc = pcDisplayName ?? previous?.pcDisplayName;
  switch (result.status) {
    case 'READY':
      return Object.freeze({
        state: 'ready',
        wakeEnabled: true,
        desktopHomeAvailable: true,
        ...(pc ? { pcDisplayName: pc } : {}),
      });
    case 'DESKTOP_HOME_UNAVAILABLE':
      return Object.freeze({
        state: 'app-not-running',
        wakeEnabled: previous?.wakeEnabled ?? true,
        desktopHomeAvailable: false,
        ...(pc ? { pcDisplayName: pc } : {}),
        reasonCode: 'DESKTOP_HOME_UNAVAILABLE',
        ...(result.detail ? { message: result.detail } : {}),
      });
    case 'WAKE_DISABLED':
      return Object.freeze({
        state: 'app-not-running',
        wakeEnabled: false,
        desktopHomeAvailable: previous?.desktopHomeAvailable ?? true,
        ...(pc ? { pcDisplayName: pc } : {}),
        reasonCode: result.reasonCode || 'WAKE_DISABLED',
        ...(result.detail ? { message: result.detail } : {}),
      });
    case 'TIMED_OUT':
      return Object.freeze({
        state: 'wake-failed',
        wakeEnabled: previous?.wakeEnabled ?? true,
        desktopHomeAvailable: previous?.desktopHomeAvailable ?? true,
        ...(pc ? { pcDisplayName: pc } : {}),
        reasonCode: 'WAKE_TIMED_OUT',
        ...(result.detail ? { message: result.detail } : {}),
      });
    case 'LAUNCH_FAILED':
    default:
      return Object.freeze({
        state: 'wake-failed',
        wakeEnabled: previous?.wakeEnabled ?? true,
        desktopHomeAvailable: previous?.desktopHomeAvailable ?? true,
        ...(pc ? { pcDisplayName: pc } : {}),
        reasonCode: result.reasonCode || 'WAKE_LAUNCH_FAILED',
        ...(result.detail ? { message: result.detail } : {}),
      });
  }
}

export function createFailClosedTunnelResponse(
  status: number,
  reasonCode: string,
  message: string,
): Response {
  const statusText =
    status === 403
      ? 'Forbidden'
      : status === 413
        ? 'Payload Too Large'
        : status === 502
          ? 'Bad Gateway'
          : 'Service Unavailable';
  return new Response(
    JSON.stringify({
      error: status === 403 ? 'tunnel_route_forbidden' : 'tunnel_unavailable',
      reasonCode,
      message,
    }),
    {
      status,
      statusText,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      },
    },
  );
}

function isAbortError(error: unknown, signal?: AbortSignal | null): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError';
}

export interface ShellTunnelAdapterOptions {
  readonly pcDisplayName?: string;
  readonly getCurrentStatus?: () => NimiShellTunnelStatus | null;
  readonly onUnavailable?: (reasonCode: string) => void;
}

export function createShellTunnelTransportAdapter(
  remoteTunnel: RemoteTunnelClient,
  options: ShellTunnelAdapterOptions = {},
): NimiShellTunnelTransport {
  return {
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const signal =
        init?.signal
        ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
      }
      try {
        return await remoteTunnel.fetch(input, init);
      } catch (error) {
        if (isAbortError(error, signal)) {
          throw error;
        }
        const fields = extractNimiErrorFields(error);
        const reasonCode = fields.reasonCode || 'TUNNEL_UNAVAILABLE';
        const message = error instanceof Error ? error.message : String(error);
        if (reasonCode === 'REMOTE_TUNNEL_RESET_ROUTE_FORBIDDEN') {
          return createFailClosedTunnelResponse(403, reasonCode, message);
        }
        if (reasonCode === 'REMOTE_TUNNEL_RESET_PAYLOAD_TOO_LARGE') {
          return createFailClosedTunnelResponse(413, reasonCode, message);
        }
        if (TUNNEL_UNAVAILABLE_REASON_CODES.has(reasonCode)) {
          options.onUnavailable?.(reasonCode);
          return createFailClosedTunnelResponse(503, reasonCode, message);
        }
        return createFailClosedTunnelResponse(503, reasonCode, message);
      }
    },

    async openWebSocket(wsOptions): Promise<NimiShellTunnelWebSocketChannel> {
      try {
        const sdkChannel = await remoteTunnel.openWebSocket(
          wsOptions.url,
          wsOptions.protocols,
          { signal: wsOptions.signal },
        );
        return {
          get protocol() {
            return sdkChannel.protocol;
          },
          get extensions() {
            return sdkChannel.extensions;
          },
          get readyState() {
            return sdkChannel.readyState;
          },
          get bufferedAmount() {
            return sdkChannel.bufferedAmount;
          },
          send: (data) => sdkChannel.send(data),
          close: (code, reason) => sdkChannel.close(code, reason),
          onOpen: (listener) => sdkChannel.onOpen(listener),
          onMessage: (listener) => sdkChannel.onMessage(listener),
          onError: (listener) =>
            sdkChannel.onError((error) => {
              const reasonCode = extractNimiErrorFields(error).reasonCode || '';
              if (TUNNEL_UNAVAILABLE_REASON_CODES.has(reasonCode)) {
                options.onUnavailable?.(reasonCode);
              }
              listener(error);
            }),
          onClose: (listener) => sdkChannel.onClose(listener),
        };
      } catch (error) {
        if (!isAbortError(error, wsOptions.signal)) {
          const reasonCode = extractNimiErrorFields(error).reasonCode || 'TUNNEL_UNAVAILABLE';
          if (TUNNEL_UNAVAILABLE_REASON_CODES.has(reasonCode)) {
            options.onUnavailable?.(reasonCode);
          }
        }
        throw error;
      }
    },

    async getStatus(): Promise<NimiShellTunnelStatus> {
      try {
        const status = await remoteTunnel.getStatus();
        return mapRemoteTunnelStatus(status, options.pcDisplayName);
      } catch (error) {
        const fields = extractNimiErrorFields(error);
        return Object.freeze({
          state: 'unavailable',
          ...(options.pcDisplayName ? { pcDisplayName: options.pcDisplayName } : {}),
          reasonCode: fields.reasonCode || 'TUNNEL_STATUS_UNAVAILABLE',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },

    async requestWake(): Promise<NimiShellTunnelStatus> {
      const result = await remoteTunnel.requestWake();
      return mapRemoteWakeResult(
        result,
        options.getCurrentStatus?.() ?? null,
        options.pcDisplayName,
      );
    },
  };
}

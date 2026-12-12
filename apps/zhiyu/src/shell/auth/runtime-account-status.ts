import { hasElectronRuntime } from '@nimiplatform/kit/shell/renderer/bridge';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import type { ZhiyuEvidence } from '../app/evidence';
import { normalizeZhiyuElectronRuntimeUnavailableError } from '../runtime/electron-runtime-unavailable';
import {
  getZhiyuNativeAppClient,
  getZhiyuRemoteRuntime,
  isNativeLocalAppClient,
  isZhiyuRemoteCarrier,
} from './runtime-platform';

export type ZhiyuAuthStatus = ZhiyuEvidence['auth'];

export async function probeZhiyuRuntimeAccountStatus(
  explicitClient?: NimiAppRuntimeClient,
): Promise<ZhiyuAuthStatus> {
  if (explicitClient && !isNativeLocalAppClient(explicitClient)) {
    return {
      transport: 'webrtc',
      ready: true,
      reasonCode: 'RUNTIME_CLIENT_CONNECTED',
      actionHint: '',
      source: 'sdk',
      message: '织羽已连接到当前账号的主 Runtime。',
      state: 'authenticated',
      accountReasonCode: 'RUNTIME_CLIENT_CONTEXT',
      displayName: null,
      productionInert: false,
    };
  }
  if (!explicitClient && isZhiyuRemoteCarrier()) {
    const peer = getZhiyuRemoteRuntime();
    const ready = !!peer && !peer.signal.aborted;
    return { transport: 'webrtc', ready, reasonCode: ready ? 'RUNTIME_CLIENT_CONNECTED' : 'SDK_RUNTIME_REMOTE_UNAVAILABLE',
      actionHint: ready ? '' : 'reconnect_primary_runtime', source: 'sdk',
      message: ready ? '织羽已连接到当前账号的主 Runtime。' : '与主 Runtime 的连接已断开。',
      state: ready ? 'authenticated' : 'unavailable', accountReasonCode: 'RUNTIME_CLIENT_CONTEXT',
      displayName: ready ? peer.user?.displayName ?? null : null, productionInert: false,
    };
  }
  if (typeof window === 'undefined' || !hasElectronRuntime()) {
    return authUnavailable({
      reasonCode: 'electron-runtime-bridge-unavailable',
      actionHint: 'restart_zhiyu_electron_shell',
      source: 'renderer',
      message: 'Electron Runtime bridge is not available.',
    });
  }

  try {
    const nativeClient = explicitClient && isNativeLocalAppClient(explicitClient)
      ? explicitClient
      : getZhiyuNativeAppClient();
    const session = await nativeClient.auth.status();
    return {
      transport: 'electron-ipc',
      ready: session.sessionBound,
      state: session.state,
      reasonCode: session.reasonCode,
      accountReasonCode: 'LOCAL_APP_SESSION',
      actionHint: session.actionHint,
      source: 'runtime',
      message: `Local-app Runtime session state: ${session.state}.`,
      displayName: null,
      productionInert: false,
    };
  } catch (error) {
    return normalizeAccountStatusError(error);
  }
}

export function normalizeAccountStatusError(error: unknown): ZhiyuAuthStatus {
  const record = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const unavailable = normalizeZhiyuElectronRuntimeUnavailableError(error);
  return authUnavailable({
    reasonCode: unavailable?.reasonCode ?? stringOr(record.reasonCode, 'runtime-account-status-unavailable'),
    actionHint: unavailable?.actionHint ?? stringOr(record.actionHint, 'check_local_app_session_status'),
    source: unavailable?.source ?? stringOr(record.source, 'sdk'),
    message: error instanceof Error && error.message.trim()
      ? error.message.trim()
      : 'Local-app Runtime session status is unavailable.',
  });
}

function authUnavailable(input: {
  readonly reasonCode: string;
  readonly actionHint: string;
  readonly source: string;
  readonly message: string;
}): ZhiyuAuthStatus {
  return {
    transport: 'electron-ipc',
    ready: false,
    state: 'unavailable',
    reasonCode: input.reasonCode,
    accountReasonCode: 'LOCAL_APP_SESSION',
    actionHint: input.actionHint,
    source: input.source,
    message: input.message,
    displayName: null,
    productionInert: false,
  };
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

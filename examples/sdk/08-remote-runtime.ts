/**
 * Remote Runtime login and one-shot text generation over a direct WebRTC
 * connection to the user's primary PC.
 *
 * Uses `prepareRuntimeClientLogin` / `completeRuntimeClientLogin` for official
 * sign-in, then `connectRemoteRuntime` to execute a text scenario on the
 * primary PC and close the connection when finished.
 */

import { connectRemoteRuntime, type RemoteRuntimeConnectState } from '@nimiplatform/sdk/runtime/remote';
import {
  completeRuntimeClientLogin,
  prepareRuntimeClientLogin,
  type RuntimeClientLoginOptions,
  type RuntimeClientLoginTransaction,
  type RuntimeClientSession,
} from '@nimiplatform/sdk/realm/runtime-client';

// #region login
export async function beginRemoteLogin(
  options: RuntimeClientLoginOptions,
): Promise<{ readonly authorizationUrl: string; readonly transaction: RuntimeClientLoginTransaction }> {
  return prepareRuntimeClientLogin(options);
}

export async function finishRemoteLogin(
  options: RuntimeClientLoginOptions,
  transaction: RuntimeClientLoginTransaction,
  callbackUrl: string,
): Promise<RuntimeClientSession> {
  return completeRuntimeClientLogin(options, transaction, callbackUrl);
}
// #endregion login

// #region connect
export type RemoteGenerateOptions = {
  readonly slotId?: string;
  readonly enableTunnel?: boolean;
  readonly onState?: (state: RemoteRuntimeConnectState) => void;
};

/**
 * Receives a current session established by official Runtime-client login.
 * The App owns UI lifetime; this one-shot example closes only its connection.
 */
export async function generateThroughPrimaryRuntime(
  session: RuntimeClientSession,
  prompt: string,
  signal: AbortSignal,
  options?: string | RemoteGenerateOptions,
): Promise<string> {
  const resolved: RemoteGenerateOptions = typeof options === 'string' ? { slotId: options } : (options ?? {});
  const connection = await connectRemoteRuntime(session, {
    signal,
    ...(resolved.onState ? { onState: resolved.onState } : {}),
    ...(resolved.enableTunnel !== undefined ? { enableTunnel: resolved.enableTunnel } : {}),
  });
  try {
    if (connection.role !== 'app') throw new Error('An ordinary App session is required.');
    const response = await connection.ai.scenario.execute(
      {
        type: 'text-generate',
        messages: [{ role: 'user', text: prompt }],
      },
      {
        signal,
        ...(resolved.slotId ? { selection: { slotId: resolved.slotId } } : {}),
      },
    );
    signal.throwIfAborted();
    if (response.output.type !== 'text-generate') {
      throw new Error('Unexpected non-text scenario response.');
    }
    return response.output.items
      .filter((item): item is Extract<typeof item, { readonly type: 'text' }> => item.type === 'text')
      .map((item) => item.text)
      .join('');
  } finally {
    connection.close();
  }
}
// #endregion connect

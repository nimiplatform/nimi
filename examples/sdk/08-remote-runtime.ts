import { connectRemoteRuntime } from '@nimiplatform/sdk/runtime/remote';
import type { RuntimeClientSession } from '@nimiplatform/sdk/realm/runtime-client';

/** Receives a current session established by official Runtime-client login.
 * The App owns UI lifetime; this one-shot example closes only its connection. */
export async function generateThroughPrimaryRuntime(
  session: RuntimeClientSession,
  prompt: string,
  signal: AbortSignal,
  slotId?: string,
): Promise<string> {
  const connection = await connectRemoteRuntime(session, { signal });
  try {
    if (connection.role !== 'app') throw new Error('An ordinary App session is required.');
    const response = await connection.ai.scenario.execute(
      {
        type: 'text-generate',
        messages: [{ role: 'user', text: prompt }],
      },
      {
        signal,
        ...(slotId ? { selection: { slotId } } : {}),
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

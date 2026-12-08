/**
 * One text answer through the App's host-bound client.
 *
 * Pass the client from the App's generated `getNimiLocalAppClient()`. The App
 * declares `runtime.consume` and configures a `text.generate` AI slot (default
 * `"main"` or an explicit `slotId`); Runtime resolves that slot and executes
 * on the selected Local, Local Service, or Cloud target.
 */

import type { NimiLocalAppClient } from '@nimiplatform/sdk';

export async function answer(
  client: NimiLocalAppClient,
  question: string,
  slotId?: string,
): Promise<string> {
  const response = await client.ai.scenario.execute(
    {
      type: 'text-generate',
      messages: [{ role: 'user', text: question }],
    },
    slotId ? { selection: { slotId } } : undefined,
  );
  if (response.output.type !== 'text-generate') {
    throw new Error('Unexpected non-text scenario response.');
  }
  return response.output.items
    .filter((item): item is Extract<typeof item, { readonly type: 'text' }> => item.type === 'text')
    .map((item) => item.text)
    .join('');
}

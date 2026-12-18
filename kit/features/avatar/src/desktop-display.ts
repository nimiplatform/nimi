import type { NimiDisplaySelection, NimiLocalAppAgentHandle, NimiLocalAppEmbodimentClient } from '@nimiplatform/kit/core/sdk-contract';

// A recall never prepares a replacement. Ask only the bound window, then
// check that it is still this partner's receiver and it reported visibility.
export async function recallDesktopDisplay(
  client: Pick<NimiLocalAppEmbodimentClient, 'request'>,
  target: Readonly<{ agentHandle: NimiLocalAppAgentHandle; conversationAnchorId?: string; receiverRef: string }>,
): Promise<NimiDisplaySelection> {
  const { receiverRef, ...scope } = target;
  const deadline = Date.now() + 5000;
  let result = await client.request({ ...target, action: 'recall' });
  while (result.state === 'recalling') {
    await new Promise(resolve => setTimeout(resolve, 250));
    result = await client.request({ ...scope, action: 'list' });
    if (result.currentReceiver !== receiverRef) return { ...result, state: 'released' };
    if (Date.now() >= deadline) return { ...result, state: 'timeout' };
  }
  return result;
}

// Only the receiving window can acknowledge visibility. A successful process
// launch or a consumed request isn't enough to report an opened companion.
export async function requestDesktopDisplay(
  client: Pick<NimiLocalAppEmbodimentClient, 'request'>,
  target: Readonly<{ agentHandle: NimiLocalAppAgentHandle; conversationAnchorId?: string } & (
    { here: true; receiverRef?: never } | { here?: never; receiverRef?: string }
  )>,
  confirm: (selection: NimiDisplaySelection) => Promise<boolean>,
): Promise<NimiDisplaySelection> {
  const { here, ...selection } = target;
  const prepared = await client.request({ ...selection, action: here ? 'prepare-here' : 'prepare' });
  if (prepared.state !== 'confirmation') return prepared;
  const scope = { agentHandle: target.agentHandle, requestId: prepared.requestId };
  if (!await confirm(prepared)) return client.request({ ...scope, action: 'cancel' });
  let result = await client.request({ ...scope, action: 'confirm' });
  const deadline = Date.now() + 45_000;
  while (['pending', 'prepare', 'active'].includes(result.state)) {
    if (Date.now() >= deadline) {
      if (result.state !== 'active') await client.request({ ...scope, action: 'cancel' });
      return { ...result, state: 'timeout' };
    }
    await new Promise(resolve => setTimeout(resolve, 200));
    result = await client.request({ ...scope, action: 'status' });
  }
  return result;
}

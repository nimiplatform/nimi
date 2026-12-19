import type { NimiDisplaySelection, NimiLocalAppAgentHandle, NimiLocalAppEmbodimentClient } from '@nimiplatform/kit/core/sdk-contract';

export type DisplayReceiver = NimiDisplaySelection['receivers'][number];

export function supportsDisplayAppearance(
  selection: Pick<NimiDisplaySelection, 'format' | 'hasMotion'>,
  receiver: Pick<DisplayReceiver, 'formats'>,
): boolean {
  return receiver.formats.includes(selection.format) && (!selection.hasMotion || receiver.formats.includes('vrma'));
}

// A label helps tell sources apart. Only Runtime's opaque receiverRef can be used to open one.
export function formatDisplayReceiverName(
  selection: Pick<NimiDisplaySelection, 'receivers'>,
  receiver: DisplayReceiver,
): string {
  const duplicates = selection.receivers.filter(other => other.receiverRef !== receiver.receiverRef
    && other.displayName === receiver.displayName && other.source === receiver.source);
  if (!duplicates.length) return receiver.displayName;
  const detail = duplicates.some(other => other.appId === receiver.appId)
    ? receiver.receiverRef.slice(-8) : receiver.appId;
  return `${receiver.displayName} · ${detail}`;
}

export function preferredDisplayReceiverRef(selection: NimiDisplaySelection): string {
  const preferred = selection.currentReceiver || selection.agentReceiver || selection.defaultReceiver;
  const selected = selection.receivers.find(item => item.receiverRef === preferred);
  if (selected && supportsDisplayAppearance(selection, selected)) return selected.receiverRef;
  return '';
}

export function partitionDisplayReceivers(selection: NimiDisplaySelection): {
  readonly preferred: string;
  readonly primary: readonly DisplayReceiver[];
  readonly development: readonly DisplayReceiver[];
} {
  const preferred = preferredDisplayReceiverRef(selection);
  const sorted = [...selection.receivers]
    .sort((a, b) => Number(b.receiverRef === preferred) - Number(a.receiverRef === preferred));
  const pinned = [selection.currentReceiver, selection.agentReceiver, selection.defaultReceiver];
  const primary = sorted.filter(item => item.source !== 'local_development' || pinned.includes(item.receiverRef));
  const development = sorted.filter(item => !primary.includes(item));
  return { preferred, primary, development };
}

function waitPoll(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

// A recall never prepares a replacement. Ask only the bound window, then
// check that it is still this partner's receiver and it reported visibility.
export async function recallDesktopDisplay(
  client: Pick<NimiLocalAppEmbodimentClient, 'request'>,
  target: Readonly<{ agentHandle: NimiLocalAppAgentHandle; conversationAnchorId?: string; receiverRef: string }>,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<NimiDisplaySelection> {
  const signal = options?.signal;
  const { receiverRef, ...scope } = target;
  const deadline = Date.now() + 5000;
  let result = await client.request({ ...target, action: 'recall' });
  while (result.state === 'recalling') {
    if (signal?.aborted) return { ...result, state: 'aborted' };
    await waitPoll(250, signal);
    if (signal?.aborted) return { ...result, state: 'aborted' };
    result = await client.request({ ...scope, action: 'list' });
    if (result.currentReceiver !== receiverRef) return { ...result, state: 'released' };
    if (Date.now() >= deadline) return { ...result, state: 'timeout' };
  }
  return result;
}

const DISPLAY_CONFIRM_WAIT_BUDGET_MS = 43_000;

// Only the receiving window can acknowledge visibility. A successful process
// launch or a consumed request isn't enough to report an opened companion.
export async function requestDesktopDisplay(
  client: Pick<NimiLocalAppEmbodimentClient, 'request'>,
  target: Readonly<{ agentHandle: NimiLocalAppAgentHandle; conversationAnchorId?: string } & (
    { here: true; receiverRef?: never } | { here?: never; receiverRef?: string }
  )>,
  confirm: (selection: NimiDisplaySelection) => Promise<boolean>,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<NimiDisplaySelection> {
  const signal = options?.signal;
  const { here, ...selection } = target;
  const prepared = await client.request({ ...selection, action: here ? 'prepare-here' : 'prepare' });
  if (prepared.state !== 'confirmation') return prepared;
  const scope = { agentHandle: target.agentHandle, requestId: prepared.requestId };
  if (signal?.aborted || !await confirm(prepared) || signal?.aborted) {
    return client.request({ ...scope, action: 'cancel' });
  }
  // Start the client wait budget BEFORE confirm so cold-launch wait stays
  // strictly inside Runtime's 45s pending lease and cannot race past expiry.
  // Launch-failure reconciliation belongs solely to the Host launching the target.
  const deadline = Date.now() + DISPLAY_CONFIRM_WAIT_BUDGET_MS;
  let result = await client.request({ ...scope, action: 'confirm' });
  // Once confirmed, aborting the caller only stops observation and never
  // revokes an already-confirmed handoff.
  while (['pending', 'prepare', 'active'].includes(result.state)) {
    if (signal?.aborted) return { ...result, state: 'aborted' };
    if (Date.now() >= deadline) {
      if (result.state !== 'active') {
        try {
          await client.request({ ...scope, action: 'cancel' });
        } catch {
          // If the receiver activated just as our deadline elapsed, check the
          // current terminal visibility state before reporting a timeout.
          try {
            const latest = await client.request({ ...scope, action: 'status' });
            if (!['pending', 'prepare', 'active'].includes(latest.state)) return latest;
          } catch {
            // Fall through to timeout when Runtime already expired the request.
          }
        }
      }
      return { ...result, state: 'timeout' };
    }
    await waitPoll(200, signal);
    if (signal?.aborted) return { ...result, state: 'aborted' };
    try {
      result = await client.request({ ...scope, action: 'status' });
    } catch (error) {
      if (signal?.aborted) return { ...result, state: 'aborted' };
      if (Date.now() >= deadline - 1_000) return { ...result, state: 'timeout' };
      throw error;
    }
  }
  return result;
}

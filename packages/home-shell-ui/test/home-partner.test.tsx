import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HomePartnerPanel, useHomeWorkOverview } from '../src/partner/index.js';

const sourceRef = {
  kind: 'worldCharacter', worldId: 'OASIS', id: 'OASIS:nimi',
  worldEntityRef: { kind: 'worldEntity', worldId: 'OASIS', entityId: 'OASIS:nimi' },
  sourceHash: 'a'.repeat(64),
};
const ada = { displayName: 'Ada', agentBinding: 'a', agentHandle: 'handle-a', lifecycleStatus: 'active', avatarUrl: null };
const nimi = { ...ada, displayName: 'Nimi', agentBinding: 'n', agentHandle: 'handle-n' };
function connection() {
  const primary = {
    agents: {
      connectCharacter: vi.fn(async () => ({ partner: nimi, created: true })),
      listCharacters: vi.fn(async () => ({ items: [{ sourceRef, displayName: 'Nimi', worldName: 'OASIS', existingPartner: null, connectable: true }] })),
      listReferences: async () => [ada, nimi],
    },
    personal: {
      inventory: vi.fn(async (): Promise<{ partners: typeof ada[]; pinnedAgentBinding?: string; preparation?: 'preparing' | 'unavailable' }> => ({ partners: [nimi], pinnedAgentBinding: nimi.agentBinding })),
      inbox: vi.fn(async () => null),
      readiness: async () => [],
      ask: vi.fn(async () => ({ workSessionRef: 'inbox', turnRef: 'turn', afterSeq: '2', lastSeq: '3' })),
      async *watchInbox() {
        yield { type: 'assistant_message', turnRef: 'turn', text: 'done', seq: '4' };
      },
    },
  };
  return primary;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function show(client: unknown) {
  await act(async () => root.render(<HomePartnerPanel client={client as never} scopeKey="account:host" locale="en"
    onConnect={vi.fn()} connecting={false} />));
}
async function write(value: string) {
  const input = host.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
async function choose(label: string) {
  const button = [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent?.includes(label));
  expect(button, label).toBeDefined();
  await act(async () => (button as HTMLButtonElement).click());
}
async function resume() {
  await act(async () => { window.dispatchEvent(new Event('focus')); });
}

it('keeps the request ID for an unanswered submission across reconnection, without sending on reconnect', async () => {
  const first = connection();
  first.personal.inventory.mockResolvedValue({ partners: [ada], pinnedAgentBinding: ada.agentBinding });
  const pending = Promise.withResolvers<never>();
  const ask = vi.fn((_input: { requestId: string }) => pending.promise);
  await show({ ...first, personal: { ...first.personal, ask } });
  await write('Keep this question');
  await click('Send');
  await show(null);
  const next = connection();
  next.personal.inventory.mockResolvedValue({ partners: [{ ...ada, agentHandle: 'new-handle' }], pinnedAgentBinding: '' });
  await show(next);
  await act(async () => pending.reject({ reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' }));
  expect(next.personal.ask).not.toHaveBeenCalled();
  await click('Send');
  expect(next.personal.ask).toHaveBeenCalledExactlyOnceWith({
    requestId: ask.mock.calls[0]![0].requestId, agentHandle: 'new-handle', text: 'Keep this question',
  });
});

it('issues a new request when the picker changes the recipient of an unconfirmed question', async () => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [ada, nimi], pinnedAgentBinding: ada.agentBinding });
  const ask = vi.fn(async (_input: { requestId: string; agentHandle: string }) => c.personal.ask());
  ask.mockRejectedValueOnce({ reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' });
  await show({ ...c, personal: { ...c.personal, ask } });
  await write('Same text');
  await click('Send');
  await click('~Ada');
  const button = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(item => item.textContent?.includes('Nimi'));
  await act(async () => button!.click());
  await click('Send');
  expect(ask.mock.calls[1]![0].agentHandle).toBe(nimi.agentHandle);
  expect(ask.mock.calls[1]![0].requestId).not.toBe(ask.mock.calls[0]![0].requestId);
});

it('refreshes the text model notice on return and ignores superseded host settings', async () => {
  const c = connection();
  const local = [{ capabilityContract: 'text.generate', route: 'local' }];
  const stale = Promise.withResolvers<typeof local>();
  const readiness = vi.fn().mockResolvedValueOnce(local).mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce([{ ...local[0], route: 'cloud' }]).mockRejectedValueOnce(new Error('offline'));
  await show({ ...c, personal: { ...c.personal, readiness } });
  expect(host.textContent).toContain('on your PC');
  await resume();
  await resume();
  await act(async () => stale.resolve(local));
  expect(host.textContent).toContain('Charges may apply');
  await resume();
  expect(host.textContent).toContain('may use a paid external service');
});

it('uses the installed partner without acquiring and applies new host pins only to future drafts', async () => {
  const c = connection();
  await show(c);
  expect(host.textContent).toContain('~Nimi');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  await write('Plan a trip');
  await click('Send');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  expect(c.agents.listCharacters).not.toHaveBeenCalled();
  expect(c.personal.ask).toHaveBeenCalledWith({ agentHandle: nimi.agentHandle, requestId: expect.any(String), text: 'Plan a trip' });
  expect(host.textContent).toContain('done');
  await write('Keep this with nimi');
  c.personal.inventory.mockResolvedValue({ partners: [ada, nimi], pinnedAgentBinding: ada.agentBinding });
  await resume();
  expect(host.textContent).toContain('~Nimi');
  c.personal.ask.mockResolvedValueOnce({ workSessionRef: 'inbox', turnRef: 'next', afterSeq: '4', lastSeq: '5' });
  c.personal.watchInbox = async function* () {
    yield { type: 'assistant_message', turnRef: 'next', text: 'follow-up', seq: '6' };
  };
  await click('Send');
  expect(c.personal.ask).toHaveBeenLastCalledWith(expect.objectContaining({ agentHandle: nimi.agentHandle }));
  expect(host.textContent).toContain('Plan a trip');
  expect(host.textContent).toContain('follow-up');
  expect(host.textContent).toContain('~Ada');
  c.personal.inventory.mockResolvedValue({ partners: [ada, nimi], pinnedAgentBinding: '' });
  await resume();
  expect(host.textContent).toContain('Choose a partner');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
});

it('keeps the draft through a slow baseline, ordinary work updates and inventory-only changes', async () => {
  const c = connection();
  const first = Promise.withResolvers<{ partners: typeof ada[] }>();
  c.personal.inventory.mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ partners: [], preparation: 'preparing' });
  const baseline = Promise.withResolvers<void>();
  const progress = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const delta = { upsertedSessions: [], attentionItems: [], removedWorkSessionRefs: [], carrierOnline: false };
  const feed = { async *watch() {
    await baseline.promise;
    yield { ...delta, overviewSeq: '1', fullBaseline: true };
    await progress.promise;
    yield { ...delta, overviewSeq: '2' };
    await ready.promise;
    yield { ...delta, overviewSeq: '3', inventoryChanged: true };
    await end.promise;
  } };
  function Connected() {
    const work = useHomeWorkOverview(feed as never);
    return <HomePartnerPanel client={c as never} scopeKey="account:host" locale="en"
      work={work} onConnect={vi.fn()} connecting={false} />;
  }
  await act(async () => root.render(<Connected />));
  await act(async () => baseline.resolve());
  expect(host.textContent).toContain('Preparing Nimi');
  await write('Hello');
  await act(async () => progress.resolve());
  expect(c.personal.inventory).toHaveBeenCalledTimes(2);
  await act(async () => ready.resolve());
  await act(async () => first.resolve({ partners: [] }));
  expect(c.personal.inventory).toHaveBeenCalledTimes(3);
  expect(host.textContent).toContain('~Nimi');
  expect(host.querySelector('textarea')!.value).toBe('Hello');
  expect(c.personal.ask).not.toHaveBeenCalled();
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
});

it('shows first-use unavailability and allows explicit selection without sending', async () => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [], preparation: 'unavailable' });
  await show(c);
  await write('Hello');
  expect(host.textContent).toContain('Nimi unavailable');
  await click('Send');
  expect(host.querySelector('textarea')!.value).toBe('Hello');
  expect(document.body.textContent).toContain('Choose a new character');
  expect(c.personal.ask).not.toHaveBeenCalled();
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
});

it('keeps a newer draft with its chosen partner when the first connection finishes late', async () => {
  const c = connection();
  const connected = Promise.withResolvers<{ partner: typeof nimi; created: boolean }>();
  c.agents.connectCharacter.mockReturnValueOnce(connected.promise);
  c.personal.inventory.mockResolvedValue({ partners: [ada] });
  await show(c);
  await click('Choose a partner');
  await choose('Choose a new character');
  await choose('NimiOASIS');
  await write('For Nimi');
  await click('Send');
  expect(c.agents.connectCharacter).toHaveBeenCalledOnce();
  await click('~Nimi');
  await choose('Ada');
  await write('For Ada');
  await act(async () => connected.resolve({ partner: nimi, created: true }));
  expect(c.personal.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentHandle: nimi.agentHandle, text: 'For Nimi' }));
  expect(host.querySelector('textarea')!.value).toBe('For Ada');
  expect(host.textContent).toContain('~Ada');
  await click('Send');
  expect(c.personal.ask).toHaveBeenLastCalledWith(expect.objectContaining({ agentHandle: ada.agentHandle, text: 'For Ada' }));
});

it.each(['active', 'suspended', 'terminating'])('does not substitute an unconfirmed or %s namesake for the official character', async lifecycleStatus => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [{ ...nimi, lifecycleStatus }], pinnedAgentBinding: undefined });
  await show(c);
  expect(host.textContent).toContain('Choose a partner');
  expect(host.textContent).not.toContain('~Nimi');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  expect(c.personal.inbox).not.toHaveBeenCalled();
});

it('no pin in a nonempty inventory requires selection, even if the official source can be acquired', async () => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [ada], pinnedAgentBinding: undefined });
  await show(c);
  await write('Hold this');
  await click('Send');
  expect(host.querySelector('textarea')!.value).toBe('Hold this');
  expect(c.personal.ask).not.toHaveBeenCalled();
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
});

it('does not revive an earlier local choice when the other terminal pins and unpins', async () => {
  const c = connection();
  const partners = [ada, nimi];
  c.personal.inventory.mockResolvedValue({ partners, pinnedAgentBinding: '' });
  await show(c);
  await click('Choose a partner');
  const option = [...document.querySelectorAll('button[aria-pressed]')].find(button => button.textContent?.includes('Ada'));
  expect(option).toBeDefined();
  await act(async () => (option as HTMLButtonElement).click());
  expect(host.textContent).toContain('~Ada');
  c.personal.inventory.mockResolvedValue({ partners, pinnedAgentBinding: nimi.agentBinding });
  await resume();
  expect(host.textContent).toContain('~Nimi');
  c.personal.inventory.mockResolvedValue({ partners, pinnedAgentBinding: '' });
  await resume();
  expect(host.textContent).toContain('Choose a partner');
});

it('uses the latest host choice when a pin reply arrives after another terminal unpins', async () => {
  const c = connection();
  const partners = [ada, nimi];
  c.personal.inventory.mockResolvedValue({ partners, pinnedAgentBinding: nimi.agentBinding });
  const reply = Promise.withResolvers<string>();
  const pin = vi.fn(() => reply.promise);
  await show({ ...c, personal: { ...c.personal, pin } });
  await click('~Nimi');
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Pin for new messages Ada"]')!.click());
  expect(pin).toHaveBeenCalledWith(ada.agentHandle);
  c.personal.inventory.mockResolvedValue({ partners, pinnedAgentBinding: '' });
  await resume();
  await act(async () => reply.resolve(ada.agentBinding));
  expect(host.textContent).toContain('Choose a partner');
  expect(c.personal.ask).not.toHaveBeenCalled();
});

it('losing the transport before React disconnects resumes the same turn and ignores late events without resubmitting', async () => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [ada], pinnedAgentBinding: ada.agentBinding });
  const interrupted = { ...c, personal: { ...c.personal, async *watchInbox() {
    yield { type: 'user_message', turnRef: 'turn', text: 'Question', seq: '3' };
    yield { type: 'text_delta', turnRef: 'turn', delta: 'Part', seq: '0' };
    throw Object.assign(new Error(), { reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' });
  } } };
  await show(interrupted);
  await write('Question');
  await click('Send');
  expect(host.textContent).toContain('Part');
  await show(null);
  const watchInbox = vi.fn(async function* () {
    yield { type: 'assistant_message', turnRef: 'older', text: 'wrong turn', seq: '4' };
    yield { type: 'assistant_message', turnRef: 'turn', text: 'Complete', seq: '5' };
  });
  await show({ ...c, personal: { ...c.personal, watchInbox } });
  expect(watchInbox).toHaveBeenCalledWith({ workSessionRef: 'inbox', afterSeq: '3' }, expect.anything());
  expect(host.textContent).toContain('Complete');
  expect(host.textContent).not.toContain('wrong turn');
  expect(c.personal.ask).toHaveBeenCalledTimes(1);
});

it('restores an unfinished question from the host and stops only that turn after changing pages', async () => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [ada], pinnedAgentBinding: ada.agentBinding });
  const events = [
    { type: 'user_message', turnRef: 'first', seq: '1', text: 'First' },
    { type: 'assistant_message', turnRef: 'first', seq: '2', text: 'Earlier answer' },
    { type: 'user_message', turnRef: 'second', seq: '3', text: 'Second' },
  ];
  let end!: () => void;
  const stopped = new Promise<void>(resolve => { end = resolve; });
  const inbox = vi.fn(async () => ({ workSessionRef: 'original', afterSeq: '3', events }));
  const stopAnswer = vi.fn(async () => { end(); return true; });
  const watchInbox = vi.fn(async function* () {
    yield { type: 'text_delta', turnRef: 'second', seq: '0', delta: 'Live' };
    await stopped;
    yield { type: 'turn_stopped', turnRef: 'second', seq: '4' };
  });
  const client = { ...c, personal: { ...c.personal, inbox, stopAnswer, watchInbox } };
  await show(client);
  expect(inbox).toHaveBeenCalledWith(ada.agentHandle, expect.anything());
  expect(host.textContent).toContain('Earlier answer');
  expect(host.textContent).toContain('Live');
  expect(watchInbox).toHaveBeenCalledWith({ workSessionRef: 'original', afterSeq: '3' }, expect.anything());
  await click('Stop');
  expect(stopAnswer).toHaveBeenCalledWith({ workSessionRef: 'original', turnRef: 'second' });
  expect(host.textContent).toContain('Reply stopped');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Dismiss answer"]')!.click());
  await act(async () => root.render(null));
  await show(client);
  expect(host.textContent).not.toContain('Earlier answer');
  expect(c.personal.ask).not.toHaveBeenCalled();
});

it('recovers a manually selected partner’s question even without a pin, keeping the next input unassigned', async () => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [ada], pinnedAgentBinding: '' });
  await show(c);
  await click('Choose a partner');
  const button = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(item => item.textContent?.includes('Ada'));
  await act(async () => button!.click());
  await write('For Ada');
  await click('Send');
  await act(async () => root.render(null));
  const read = vi.fn(async () => ({ workSessionRef: 'inbox', afterSeq: '4', events: [
    { type: 'user_message', turnRef: 'turn', text: 'For Ada', seq: '3' },
    { type: 'assistant_message', turnRef: 'turn', text: 'Recovered', seq: '4' },
  ] }));
  Object.assign(c.personal, { inbox: read });
  await show(c);
  expect(read).toHaveBeenCalledWith(ada.agentHandle, expect.anything());
  expect(host.textContent).toContain('Recovered');
  expect(host.textContent).toContain('Choose a partner');
  expect(c.personal.ask).toHaveBeenCalledTimes(1);
});

function conversationClient() {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [ada, nimi], pinnedAgentBinding: nimi.agentBinding });
  const open = vi.fn(async () => ({ conversationAnchorId: 'main' }));
  const subscribe = async () => {
    let close!: () => void;
    const done = new Promise<void>(resolve => { close = resolve; });
    return { async *[Symbol.asyncIterator]() { await done; }, cancel: async () => close() };
  };
  const snapshot = vi.fn(async () => ({
    conversationAnchorId: 'main', throughSequence: '2', state: { textTurnId: null, pendingFollowUp: null, freeContactEnabled: false, maxFollowUpTurns: 8 },
    turns: [{ turnId: 't', origin: 'user', status: 'completed', terminalReason: 'stop' }],
    messages: [{ role: 'assistant', messageId: 'm', turnId: 't', parts: [{ kind: 'text', text: 'From Desktop' }], partial: false }],
    actions: [], voices: [], truncatedBefore: false,
  }));
  const send = vi.fn(async () => ({ turnId: 'follow-up' }));
  return { ...c, conversation: { open, subscribe, snapshot, send } };
}

it('keeps a pending chat draft when the partner is established by a question', async () => {
  const c = conversationClient();
  c.personal.inventory.mockResolvedValue({ partners: [], pinnedAgentBinding: undefined });
  await show(c);
  await click('Choose a partner');
  await choose('Choose a new character');
  await choose('NimiOASIS');
  await click('Open chat');
  await act(async () => { await vi.dynamicImportSettled(); });
  await write('For our conversation');
  await click('Back to questions');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  await write('A question');
  await click('Send');
  await click('Open chat');
  expect(c.agents.connectCharacter).toHaveBeenCalledExactlyOnceWith({ sourceRef, requestId: expect.any(String) });
  expect(c.conversation.send).not.toHaveBeenCalled();
  expect(host.querySelector('textarea')?.value).toBe('For our conversation');
});

it('opens the exact existing main conversation before sending, preserving a prior chat draft', async () => {
  const c = conversationClient();
  const { open, send } = c.conversation;
  await show(c);
  await write('Prior draft');
  await click('Open chat');
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(open).toHaveBeenCalledWith({ agentHandle: nimi.agentHandle });
  expect(host.textContent).toContain('From Desktop');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  await click('Back to questions');
  await write('New question');
  await click('Open chat');
  expect(host.querySelector('textarea')?.value).toBe('Prior draft');
  await click('Send message');
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ conversationAnchorId: 'main', parts: [{ kind: 'text', text: 'Prior draft' }] }));
  await click('Back to questions');
  expect(host.querySelector('textarea')?.value).toBe('New question');
  expect(c.personal.ask).not.toHaveBeenCalled();
});

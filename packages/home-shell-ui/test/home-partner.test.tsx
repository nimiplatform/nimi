import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HomePartnerPanel } from '../src/partner/index.js';

const sourceRef = {
  kind: 'worldCharacter', worldId: 'world', id: 'official',
  worldEntityRef: { kind: 'worldEntity', worldId: 'world', entityId: 'entity' },
  sourceHash: 'a'.repeat(64),
};
const ada = { displayName: 'Ada', agentBinding: 'a', agentHandle: 'handle-a', lifecycleStatus: 'active', avatarUrl: null };
const nimi = { ...ada, displayName: 'nimi', agentBinding: 'n', agentHandle: 'handle-n' };
function connection() {
  const primary = {
    agents: {
      connectCharacter: vi.fn(async () => ({ partner: nimi, created: true })),
      listCharacters: vi.fn(async () => ({ items: [{ sourceRef, existingPartner: null }] })),
      listReferences: async () => [ada, nimi],
    },
    personal: {
      inventory: vi.fn(async () => ({ partners: [] as typeof ada[], pinnedAgentBinding: undefined as string | undefined })),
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
  vi.stubEnv('VITE_NIMI_HOME_CHARACTER_SOURCE', JSON.stringify(sourceRef));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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
  const button = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(item => item.textContent?.includes('nimi'));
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

it('acquires only on send and applies a new host pin to the next draft, including an explicit clear', async () => {
  const c = connection();
  await show(c);
  expect(host.textContent).toContain('~nimi');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  await write('Plan a trip');
  await click('Send');
  expect(c.agents.connectCharacter).toHaveBeenCalledWith({ sourceRef, requestId: expect.any(String) });
  expect(c.personal.ask).toHaveBeenCalledWith({ agentHandle: nimi.agentHandle, requestId: expect.any(String), text: 'Plan a trip' });
  expect(host.textContent).toContain('done');
  await write('Keep this with nimi');
  c.personal.inventory.mockResolvedValue({ partners: [ada, nimi], pinnedAgentBinding: ada.agentBinding });
  await resume();
  expect(host.textContent).toContain('~nimi');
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
  expect(c.agents.connectCharacter).toHaveBeenCalledTimes(1);
});

it('missing official source keeps a new user’s draft without sending', async () => {
  vi.stubEnv('VITE_NIMI_HOME_CHARACTER_SOURCE', '');
  const c = connection();
  await show(c);
  await write('Hello');
  await click('Send');
  expect(host.querySelector('textarea')!.value).toBe('Hello');
  expect(host.textContent).toContain('nimi is unavailable');
  expect(c.personal.ask).not.toHaveBeenCalled();
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
});

it.each(['active', 'suspended', 'terminating'])('does not substitute an unconfirmed or %s namesake for the official character', async lifecycleStatus => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [{ ...nimi, lifecycleStatus }], pinnedAgentBinding: undefined });
  c.agents.listCharacters.mockResolvedValue({ items: [{ sourceRef, existingPartner: null, connectable: false }] });
  await show(c);
  expect(host.textContent).toContain('Choose a partner');
  expect(host.textContent).not.toContain('~nimi');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  expect(c.personal.inbox).not.toHaveBeenCalled();
});

it('no pin in a nonempty inventory requires selection, even if the official source can be acquired', async () => {
  const c = connection();
  c.personal.inventory.mockResolvedValue({ partners: [ada], pinnedAgentBinding: undefined });
  c.agents.listCharacters.mockResolvedValue({ items: [{ sourceRef, existingPartner: null, connectable: true }] });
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
  expect(host.textContent).toContain('~nimi');
  c.personal.inventory.mockResolvedValue({ partners, pinnedAgentBinding: '' });
  await resume();
  expect(host.textContent).toContain('Choose a partner');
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
  c.personal.inventory.mockResolvedValue({ partners: [ada, nimi], pinnedAgentBinding: undefined });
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
  await click('Open chat');
  await act(async () => { await vi.dynamicImportSettled(); });
  await write('For our conversation');
  await click('Back to questions');
  expect(c.agents.connectCharacter).not.toHaveBeenCalled();
  await write('A question');
  await click('Send');
  await click('Open chat');
  expect(c.agents.connectCharacter).toHaveBeenCalledOnce();
  expect(c.conversation.send).not.toHaveBeenCalled();
  expect(host.querySelector('textarea')?.value).toBe('For our conversation');
});

it('opens the exact existing main conversation before sending, preserving a prior chat draft', async () => {
  const c = conversationClient();
  const { open, send } = c.conversation;
  await show({ ...c, agents: { ...c.agents, listCharacters: async () => ({ items: [{ sourceRef, existingPartner: nimi }] }) } });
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

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PartnerConversation from '../src/partner/partner-conversation.js';
import { HomePartnerPanel } from '../src/partner/home-partner-panel.js';
import type { HomeChatRequest } from '../src/partner/omni-draft.js';

const ada = { displayName: 'Ada', agentHandle: 'handle-a', agentBinding: 'a', avatarUrl: null, lifecycleStatus: 'active' };
const scope = { agentHandle: 'handle-a', conversationAnchorId: 'chat-a' };
const message = (role: string, text: string, messageId: string, turnId = 'one') => ({
  role, messageId, turnId, partial: false, parts: [{ kind: 'text', text }],
});
const question = message('user', 'Question', 'request');
const answer = message('assistant', '去上海', 'reply');

function connection() {
  const snapshot = {
    conversationAnchorId: scope.conversationAnchorId, throughSequence: '2',
    state: { textTurnId: null as string | null }, truncatedBefore: false,
    turns: [{ turnId: 'one', requestId: 'initial', origin: 'user', status: 'completed' }],
    messages: [question, answer], actions: [], voices: [] as unknown[],
  };
  const conversation = {
    open: vi.fn(async () => ({ conversationAnchorId: scope.conversationAnchorId })),
    subscribe: vi.fn(async () => {
      const done = Promise.withResolvers<void>();
      return { async *[Symbol.asyncIterator]() { await done.promise; }, cancel: async () => done.resolve() };
    }),
    snapshot: vi.fn(async () => snapshot),
    readMessage: vi.fn(async (_input: { messageId: string }) => ({
      message: answer, conversationAnchorId: scope.conversationAnchorId,
      quoteText: '去上海', quoteFormat: 'nimi.quote-text.v1', readWatermark: '2', window: snapshot,
    })),
    send: vi.fn(async (_input: { requestId: string }) => ({ turnId: 'two' })),
    interruptTurn: vi.fn(async () => ({})),
    transcribeVoice: vi.fn(async () => ({ text: 'spoken' })),
    uploadAttachment: vi.fn(async () => ({ artifactId: 'uploaded' })),
    renderVoice: vi.fn(async () => ({ status: 'ready', artifactId: 'sound' })),
    readArtifact: vi.fn(async () => ({ artifactId: 'sound', mimeType: 'audio/webm', bytes: new Uint8Array([1]) })),
  };
  return {
    snapshot, conversation, client: { conversation }, onCreateWork: vi.fn(),
    resolve: vi.fn(async () => ada),
  };
}

let host: HTMLDivElement;
let root: Root;
let c: ReturnType<typeof connection>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:preview'; }
    static revokeObjectURL() {}
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  c = connection();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Options = { visible?: boolean; first?: boolean; locale?: 'zh' | 'en' };
function Chat({ visible = true, first, locale = 'en' }: Options) {
  const [draft, setDraft] = useState('My draft');
  const [partner, setPartner] = useState(first ? character('a') : ada);
  return <PartnerConversation client={c.client as never} partners={{
    partners: [ada], target: null, status: 'ready', resolve: c.resolve,
  } as never} partner={partner as never} locale={locale} draft={draft} onDraft={setDraft}
    back={vi.fn()} onEstablished={setPartner as never} visible={visible} onCreateWork={c.onCreateWork} />;
}
async function show(props: Options = {}) {
  await act(async () => root.render(<Chat {...props} />));
}
function button(label: string, container: ParentNode = document) {
  const node = [...container.querySelectorAll<HTMLButtonElement>('button,[role=menuitem]')].find(
    item => item.textContent === label || item.getAttribute('aria-label') === label,
  );
  expect(node, label).toBeDefined();
  return node!;
}
async function click(label: string, container?: ParentNode) {
  await act(async () => button(label, container).click());
}
const row = (id: string) => host.querySelector<HTMLElement>('[data-canonical-message-id="' + id + '"]')!;
const input = () => host.querySelector('textarea')!;
function edit(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('hands off only selected, saved messages in conversation order to the original partner without submitting', async () => {
  c.snapshot.messages.push({ ...message('assistant', 'Partial', 'partial'), partial: true }, message('app', 'Private', 'app'));
  await show();
  await click('Select for work');
  const checks = [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  expect(checks).toHaveLength(2);
  await act(async () => checks[1]!.click());
  await act(async () => checks[0]!.click());
  expect(c.onCreateWork).not.toHaveBeenCalled();
  await click('Use in work draft (2)');
  expect(c.onCreateWork).toHaveBeenCalledWith(ada, 'Me: Question\n\nAda: 去上海');
  expect(c.conversation.send).not.toHaveBeenCalled();
  expect(input().value).toBe('My draft');
});

function chooseMap() {
  return vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    const file = new File(['img'], 'map.png', { type: 'image/png' });
    Object.defineProperty(this, 'files', { value: [file] });
    this.dispatchEvent(new Event('change'));
  });
}

it('maps selected Unicode text to a checked source range and keeps the quote on a failed upload', async () => {
  const chooseFile = chooseMap();
  await show();
  const node = row('reply').querySelector('[data-canonical-message-content] p')!.firstChild!;
  document.getSelection()!.setBaseAndExtent(node, 1, node, 3);
  await click('Reply with quote', row('reply'));
  expect(c.conversation.readMessage).toHaveBeenCalledWith({ ...scope, messageId: 'reply' });
  expect(host.querySelector('[data-canonical-quote-draft]')?.textContent).toContain('上海');
  await click('Attach image');
  expect(chooseFile).toHaveBeenCalledOnce();
  expect(c.conversation.uploadAttachment).not.toHaveBeenCalled();
  c.conversation.uploadAttachment.mockRejectedValueOnce(new Error());
  await click('Send message');
  expect(c.conversation.send).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Image upload failed');
  expect(input().value).toBe('My draft');
  await click('Send message');
  expect(c.conversation.uploadAttachment).toHaveBeenCalledWith({
    ...scope, displayName: 'map.png', mimeType: 'image/png', bytes: new Uint8Array([105, 109, 103]),
  });
  expect(c.conversation.send).toHaveBeenCalledWith({
    ...scope, requestId: expect.any(String),
    parts: [{ kind: 'text', text: 'My draft' }, { kind: 'artifact-ref', artifactId: 'uploaded' }],
    quote: { sourceMessageId: 'reply', format: 'nimi.quote-text.v1', startByte: 3, endByte: 9 },
  });
  expect(input().value).toBe('');
  expect(host.querySelector('[data-canonical-quote-draft]')).toBeNull();
});

it('blocks submission on an unavailable source until the quotation is removed', async () => {
  c.conversation.readMessage.mockRejectedValueOnce(new Error());
  await show();
  await click('Reply with quote', row('reply'));
  expect(button('Send message').disabled).toBe(true);
  expect(input().value).toBe('My draft');
  await click('Cancel quote');
  await click('Send message');
  expect(c.conversation.send).toHaveBeenCalledOnce();
});

it('opens a quoted message outside the live snapshot and returns without replacing the live stream', async () => {
  c.snapshot.messages[0] = { ...question, ...{ quote: {
    sourceMessageId: 'history', text: 'Original', sourceRole: 'assistant',
    format: 'nimi.quote-text.v1', startByte: 0, endByte: 8, sourcePartial: false,
  } } };
  const historic = message('assistant', 'Original message', 'history');
  c.conversation.readMessage.mockResolvedValue({
    message: historic, conversationAnchorId: scope.conversationAnchorId, quoteText: 'Original message',
    quoteFormat: 'nimi.quote-text.v1', readWatermark: '2', window: { ...c.snapshot, messages: [historic] },
  });
  await show();
  await click('Go to quoted message');
  expect(c.conversation.readMessage).toHaveBeenCalledWith({ ...scope, messageId: 'history' });
  expect(row('history').textContent).toContain('Original message');
  await click(host.textContent!.includes('Back to latest messages') ? 'Back to latest messages' : 'Return to previous position');
  expect(row('reply').textContent).toContain('去上海');
  expect(c.conversation.subscribe).toHaveBeenCalledOnce();
});

it('establishes an unbound partner only on first submit and keeps the original observation', async () => {
  await show({ first: true });
  expect(c.resolve).not.toHaveBeenCalled();
  expect(c.conversation.open).not.toHaveBeenCalled();
  expect(host.textContent).toContain('after your first message');
  await click('Send message');
  expect(c.resolve).toHaveBeenCalledOnce();
  expect(c.conversation.subscribe).toHaveBeenCalledOnce();
  expect(c.conversation.send).toHaveBeenCalledWith({
    ...scope, requestId: expect.any(String), parts: [{ kind: 'text', text: 'My draft' }],
  });
  expect(button('Record voice').disabled).toBe(false);
});

function microphone() {
  const track = Object.assign(new EventTarget(), { readyState: 'live', stop: vi.fn() });
  const getUserMedia = vi.fn(async () => Object.assign(new EventTarget(), {
    active: true, getTracks: () => [track], getAudioTracks: () => [track],
  }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('MediaRecorder', class {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['voice'], { type: this.mimeType }) });
      this.onstop?.();
    }
  });
  return { getUserMedia, track };
}

it('requests the microphone only by user gesture, retries after denial and leaves transcription unsent', async () => {
  const { getUserMedia, track } = microphone();
  getUserMedia.mockRejectedValueOnce(Object.assign(new Error('Denied'), { name: 'NotAllowedError' }));
  await show({ locale: 'zh' });
  expect(getUserMedia).not.toHaveBeenCalled();
  await click('录制语音');
  expect(host.textContent).toContain('请允许此页面使用麦克风');
  await click('录制语音');
  await click('停止并转写');
  expect(track.stop).toHaveBeenCalledOnce();
  expect(c.conversation.transcribeVoice).toHaveBeenCalledWith({
    ...scope, requestId: expect.any(String), mimeType: 'audio/webm', audioBytes: new Uint8Array([118, 111, 105, 99, 101]),
  }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(input().value).toBe('My draft\nspoken');
  expect(c.conversation.send).not.toHaveBeenCalled();
});

it('discards a late transcript after editing and cancels capture on navigation', async () => {
  const { track } = microphone();
  const late = Promise.withResolvers<{ text: string }>();
  c.conversation.transcribeVoice.mockReturnValueOnce(late.promise);
  await show();
  await click('Record voice');
  await click('Stop and transcribe');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), 'Newer draft');
    input().dispatchEvent(new Event('input', { bubbles: true }));
    late.resolve({ text: 'old' });
  });
  expect(input().value).toBe('Newer draft');
  await click('Record voice');
  await show({ visible: false });
  expect(track.stop).toHaveBeenCalledTimes(2);
  expect(c.conversation.transcribeVoice).toHaveBeenCalledOnce();
});

it('keeps playback, the old media tail and the current text turn independently stoppable', async () => {
  c.snapshot.turns[0]!.status = 'active';
  c.snapshot.turns.push({ turnId: 'two', requestId: 'second', origin: 'user', status: 'active' });
  c.snapshot.state.textTurnId = 'two';
  c.snapshot.voices.push({ messageId: answer.messageId, state: 'ready', artifactId: 'sound' });
  const pause = vi.fn();
  vi.stubGlobal('Audio', class { pause = pause; onplay?: () => void; async play() { this.onplay?.(); } });
  await show();
  await click('Play voice', row('reply'));
  expect(c.conversation.readArtifact).toHaveBeenCalledWith({ ...scope, artifactId: 'sound' });
  expect(c.conversation.renderVoice).not.toHaveBeenCalled();
  await click('Stop playback');
  expect(pause).toHaveBeenCalledOnce();
  expect(c.conversation.interruptTurn).not.toHaveBeenCalled();
  await click('Play voice', row('reply'));
  expect(c.conversation.readArtifact).toHaveBeenCalledTimes(2);
  expect(c.conversation.renderVoice).not.toHaveBeenCalled();
  await click('Stop image generation');
  await click('Stop current turn');
  expect(c.conversation.interruptTurn.mock.calls).toEqual([
    [{ ...scope, expectedTurnId: 'one' }], [{ ...scope, expectedTurnId: 'two' }],
  ]);
});

it('stops waiting without playing a late voice render or interrupting a turn', async () => {
  const deferred = Promise.withResolvers<{ status: string; artifactId: string }>();
  c.conversation.renderVoice.mockReturnValueOnce(deferred.promise);
  await show();
  await click('More actions', row('reply'));
  await click('Read aloud');
  expect(c.conversation.renderVoice).toHaveBeenCalledWith({ ...scope, messageId: 'reply', requestId: expect.any(String) });
  await click('Stop waiting');
  await act(async () => deferred.resolve({ status: 'ready', artifactId: 'sound' }));
  expect(c.conversation.readArtifact).not.toHaveBeenCalled();
  expect(c.conversation.interruptTurn).not.toHaveBeenCalled();
});

it('retries just the failed image read and retains the caption and conversation', async () => {
  c.snapshot.messages.push({
    ...message('assistant', 'Map of Shanghai', 'picture'),
    parts: [{ kind: 'text', text: 'Map of Shanghai' }, { kind: 'artifact-ref', artifactId: 'map' } as never],
  });
  c.conversation.readArtifact.mockRejectedValueOnce(new Error()).mockResolvedValue({
    artifactId: 'map', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]),
  });
  await show();
  expect(row('picture').textContent).toContain('Map of Shanghai');
  expect(row('reply').textContent).toContain('去上海');
  await click('Reload images');
  expect(c.conversation.readArtifact).toHaveBeenCalledTimes(2);
  expect(c.conversation.readArtifact).toHaveBeenLastCalledWith({ ...scope, artifactId: 'map' });
  expect(row('picture').querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png/);
  expect(c.conversation.send).not.toHaveBeenCalled();
  expect(c.conversation.snapshot).toHaveBeenCalledOnce();
});

it('revoked access clears private messages, abandons capture and closes the old subscription', async () => {
  const { track } = microphone();
  const cancel = vi.fn(async () => {});
  c.conversation.subscribe.mockResolvedValueOnce({
    async *[Symbol.asyncIterator]() { await new Promise(() => {}); },
    cancel,
  });
  c.conversation.readMessage.mockRejectedValueOnce(Object.assign(new Error(), { reasonCode: 'LOCAL_APP_SESSION_REVOKED' }));
  await show();
  await click('Record voice');
  await click('Reply with quote', row('reply'));
  expect(cancel).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(row('reply')).toBeNull();
  expect(button('Send message').disabled).toBe(true);
  expect(c.conversation.transcribeVoice).not.toHaveBeenCalled();
});

it('does not apply a transcript returned after the user canceled it', async () => {
  microphone();
  const late = Promise.withResolvers<{ text: string }>();
  c.conversation.transcribeVoice.mockReturnValueOnce(late.promise);
  await show();
  await click('Record voice');
  await click('Stop and transcribe');
  await click('Cancel transcription');
  await act(async () => late.resolve({ text: 'stale' }));
  expect(input().value).toBe('My draft');
  expect(c.conversation.send).not.toHaveBeenCalled();
});

it('rechecks a draft quote after a short interruption and never resends on recovery', async () => {
  const interrupted = Promise.withResolvers<void>();
  c.conversation.subscribe.mockResolvedValueOnce({
    async *[Symbol.asyncIterator]() {
      await interrupted.promise;
      throw Object.assign(new Error('temporarily offline'), { retryable: true });
    },
    cancel: async () => {},
  });
  await show();
  await click('Reply with quote', row('reply'));
  expect(c.conversation.readMessage).toHaveBeenCalledOnce();
  await act(async () => interrupted.resolve());
  expect(row('reply')).toBeNull();
  expect(host.textContent).not.toContain('去上海');
  await act(async () => {
    await vi.waitFor(() => expect(c.conversation.subscribe).toHaveBeenCalledTimes(2));
  });
  expect(input().value).toBe('My draft');
  expect(c.conversation.readMessage).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-canonical-quote-draft]')?.textContent).toContain('去上海');
  expect(c.conversation.send).not.toHaveBeenCalled();
});

function portalClient(peer: ReturnType<typeof connection>, agentHandle = ada.agentHandle) {
  return {
    ...peer.client,
    personal: {
      inventory: async () => ({ partners: [{ ...ada, agentHandle }], pinnedAgentBinding: ada.agentBinding }),
      readiness: async () => [],
      inbox: async () => null,
    },
    agents: {
      listCharacters: async () => ({ items: [{ connectable: true, existingPartner: null }] }),
      connectCharacter: vi.fn(async () => ({ partner: ada, created: true })),
    },
  };
}
async function portal(client: ReturnType<typeof portalClient> | null, chatRequest?: HomeChatRequest, connectionKey = 'same-view') {
  await act(async () => root.render(<HomePartnerPanel client={client as never} scopeKey="account:pc"
    connectionKey={connectionKey} locale="en" onConnect={vi.fn()} connecting={!client} chatRequest={chatRequest} />));
  await act(async () => vi.dynamicImportSettled());
}
const character = (hash: string): HomeChatRequest => ({
  displayName: 'Same name', agentHandle: null, agentBinding: null, avatarUrl: null, lifecycleStatus: 'available',
  sourceRef: {
    kind: 'worldCharacter', id: 'id', worldId: 'world', sourceHash: hash.repeat(64),
    worldEntityRef: { kind: 'worldEntity', worldId: 'world', entityId: 'entity' },
  },
});

it.each([true, false])('checks a missing chat binding once without connecting a character (found: %s)', async found => {
  const client = portalClient(c, 'fresh-handle');
  const inventory = vi.fn(client.personal.inventory);
  const empty = { partners: [], pinnedAgentBinding: '' };
  inventory.mockResolvedValueOnce(empty);
  if (!found) inventory.mockResolvedValueOnce(empty);
  client.personal.inventory = inventory;
  await portal(client, 'a');
  expect(inventory).toHaveBeenCalledTimes(2);
  if (found) {
    expect(c.conversation.open).toHaveBeenCalledExactlyOnceWith({ agentHandle: 'fresh-handle' });
  } else {
    expect(c.conversation.open).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Check the original partner');
  }
  expect(client.agents.connectCharacter).not.toHaveBeenCalled();
  expect(c.conversation.send).not.toHaveBeenCalled();
});

it('keeps the one-time chat request when focus refreshes the same inventory', async () => {
  const client = portalClient(c, 'fresh-handle');
  const read = Promise.withResolvers<Awaited<ReturnType<typeof client.personal.inventory>>>();
  const inventory = vi.fn(client.personal.inventory).mockResolvedValueOnce({ partners: [], pinnedAgentBinding: '' })
    .mockReturnValueOnce(read.promise);
  client.personal.inventory = inventory;
  const handled = vi.fn();
  await act(async () => root.render(<HomePartnerPanel client={client as never} scopeKey="account:pc"
    locale="en" onConnect={vi.fn()} connecting={false} chatRequest="a" onRequestHandled={handled} />));
  expect(inventory).toHaveBeenCalledTimes(2);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(handled).not.toHaveBeenCalled();
  await act(async () => read.resolve({ partners: [{ ...ada, agentHandle: 'fresh-handle' }], pinnedAgentBinding: 'a' }));
  await act(async () => vi.dynamicImportSettled());
  expect(c.conversation.open).toHaveBeenCalledExactlyOnceWith({ agentHandle: 'fresh-handle' });
  expect(inventory).toHaveBeenCalledTimes(2);
  expect(handled).toHaveBeenCalledOnce();
  expect(c.conversation.send).not.toHaveBeenCalled();
});

it('opens the newly reported partner even when an older inventory lookup finishes late', async () => {
  const client = portalClient(c, 'current-handle');
  const old = Promise.withResolvers<Awaited<ReturnType<typeof client.personal.inventory>>>();
  const empty = { partners: [], pinnedAgentBinding: '' };
  const inventory = vi.fn(client.personal.inventory).mockResolvedValueOnce(empty).mockReturnValueOnce(old.promise);
  client.personal.inventory = inventory;
  const handled = vi.fn();
  const render = (inventoryRevision: number) => act(async () => root.render(
    <HomePartnerPanel client={client as never} scopeKey="account:pc" locale="en" onConnect={vi.fn()}
      work={{ inventoryRevision, sessions: [], attentionItems: [], carrierOnline: true }}
      connecting={false} chatRequest="a" onRequestHandled={handled} />,
  ));
  await render(1);
  expect(inventory).toHaveBeenCalledTimes(2);
  await render(2);
  await act(async () => vi.dynamicImportSettled());
  await act(async () => old.resolve(empty));
  expect(c.conversation.open).toHaveBeenCalledExactlyOnceWith({ agentHandle: 'current-handle' });
  expect(handled).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain('Check the original partner');
});

it('does not share a pending chat lookup across connections', async () => {
  const client = portalClient(c);
  const read = Promise.withResolvers<Awaited<ReturnType<typeof client.personal.inventory>>>();
  client.personal.inventory = vi.fn(client.personal.inventory)
    .mockResolvedValueOnce({ partners: [], pinnedAgentBinding: '' }).mockReturnValueOnce(read.promise);
  await portal(client, 'a');
  await portal(null);
  const next = connection();
  await portal(portalClient(next, 'replacement-handle'), 'a');
  await act(async () => read.resolve({ partners: [ada], pinnedAgentBinding: 'a' }));
  expect(c.conversation.open).not.toHaveBeenCalled();
  expect(next.conversation.open).toHaveBeenCalledExactlyOnceWith({ agentHandle: 'replacement-handle' });
});

it.each(['existing', 'new'])('recognizes a lost receipt for a %s partner on the replacement peer', async kind => {
  const lost = Promise.withResolvers<{ turnId: string }>();
  c.conversation.send.mockReturnValueOnce(lost.promise);
  const client = portalClient(c);
  await portal(client, kind === 'new' ? character('a') : 'a');
  await portal(client);
  edit('Already sent');
  await click('Send message');
  const { requestId } = c.conversation.send.mock.calls[0]![0];
  await portal(null);
  const next = connection();
  next.snapshot.turns.push({ turnId: 'two', requestId, origin: 'user', status: 'completed' });
  const renewed = portalClient(next, 'new-handle');
  await portal(renewed);
  await act(async () => lost.reject(new Error('offline')));
  await click('Send message');
  expect(renewed.agents.connectCharacter).not.toHaveBeenCalled();
  expect(next.conversation.open).toHaveBeenCalledWith({ agentHandle: 'new-handle' });
  expect(next.conversation.send).not.toHaveBeenCalled();
  expect(input().value).toBe('');
  expect(next.conversation.snapshot).toHaveBeenCalledOnce();
});

it.each(['existing', 'new'])('retains an unconfirmed %s partner message after going back and reopening chat', async kind => {
  chooseMap();
  const client = portalClient(c);
  const upload = Promise.withResolvers<{ artifactId: string }>();
  if (kind === 'new') c.conversation.uploadAttachment.mockReturnValueOnce(upload.promise);
  const lost = Promise.withResolvers<{ turnId: string }>();
  c.conversation.send.mockReturnValueOnce(lost.promise);
  await portal(client, kind === 'new' ? character('a') : 'a');
  await portal(client);
  edit('Question with map');
  await click('Attach image');
  if (kind === 'existing') await click('Reply with quote', row('reply'));
  await click('Send message');
  if (kind === 'new') {
    expect(c.conversation.uploadAttachment).toHaveBeenCalledOnce();
    await click('Back to questions');
    expect(input().value).toBe('Question with map');
    expect(host.textContent).toContain('map.png');
    await act(async () => upload.resolve({ artifactId: 'uploaded' }));
  }
  const sent = c.conversation.send.mock.calls[0]![0];
  if (kind === 'existing') await act(async () => lost.reject(new Error('lost reply')));
  await click('Back to questions');
  await click('Open chat');
  if (kind === 'new') await act(async () => lost.reject(new Error('lost reply')));
  expect(input().value).toBe('Question with map');
  expect(host.textContent).toContain('map.png');
  expect(host.textContent).toContain('could duplicate');
  if (kind === 'existing') {
    expect(c.conversation.readMessage).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-canonical-quote-draft]')?.textContent).toContain('去上海');
  }
  expect(c.conversation.send).toHaveBeenCalledOnce();
  await click('Retry same request');
  expect(c.conversation.send.mock.calls).toEqual([[sent], [sent]]);
  expect(c.conversation.uploadAttachment).toHaveBeenCalledOnce();
  expect(client.agents.connectCharacter).toHaveBeenCalledTimes(kind === 'new' ? 1 : 0);
});

it('recognizes an admitted image on return without consuming a new question', async () => {
  chooseMap();
  c.conversation.send.mockRejectedValueOnce(new Error('lost reply'));
  await portal(portalClient(c), 'a');
  await click('Attach image');
  await click('Send message');
  await click('Back to questions');
  edit('Save this question');
  const { requestId } = c.conversation.send.mock.calls[0]![0];
  c.snapshot.turns.push({ turnId: 'two', requestId, origin: 'user', status: 'completed' });
  await click('Open chat');
  expect(host.textContent).not.toContain('map.png');
  expect(host.textContent).not.toContain('could duplicate');
  expect(input().value).toBe('');
  expect(c.conversation.send).toHaveBeenCalledOnce();
  await click('Back to questions');
  expect(input().value).toBe('Save this question');
});

it.each([
  ['AGENT_BUSY', 'Your partner is busy'],
  ['AI_CONFIG_NOT_FOUND', 'Set up your partner’s model'],
])('retains the earlier delivery warning when the next message is refused with %s', async (reasonCode, explanation) => {
  c.conversation.send.mockRejectedValueOnce(new Error('lost reply'))
    .mockRejectedValueOnce({ reasonCode });
  await show();
  await click('Send message');
  expect(host.textContent).toContain('could duplicate');
  edit('A different question');
  await click('Send message');
  expect(c.conversation.send).toHaveBeenCalledTimes(2);
  expect(input().value).toBe('A different question');
  expect(host.textContent).toContain(explanation);
  expect(host.textContent).toContain('could duplicate');
  expect(button('Send message').disabled).toBe(false);
});

it.each(['edit', 'quote'])('checks the existing observation without consuming a new %s during the read', async change => {
  const check = Promise.withResolvers<typeof c.snapshot>();
  const preparing = Promise.withResolvers<void>();
  await show();
  c.conversation.send.mockRejectedValueOnce(new Error('lost reply'));
  c.conversation.snapshot.mockReturnValueOnce(check.promise);
  await click('Send message');
  const { requestId } = c.conversation.send.mock.calls[0]![0];
  expect(c.conversation.snapshot).toHaveBeenCalledTimes(2);
  expect(c.conversation.subscribe).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('could duplicate');
  if (change === 'edit') edit('Another question');
  else {
    const read = c.conversation.readMessage.getMockImplementation()!;
    c.conversation.readMessage.mockImplementationOnce(async input => { await preparing.promise; return read(input); });
    await click('Reply with quote', row('reply'));
  }
  c.snapshot.turns.push({ turnId: 'two', requestId, origin: 'user', status: 'completed' });
  await act(async () => check.resolve(c.snapshot));
  await act(async () => preparing.resolve());
  expect(input().value).toBe(change === 'edit' ? 'Another question' : 'My draft');
  if (change === 'quote') expect(host.querySelector('[data-canonical-quote-draft]')?.textContent).toContain('去上海');
  expect(host.textContent).not.toContain('could duplicate');
  expect(c.conversation.send).toHaveBeenCalledOnce();
  await click('Send message');
  expect(c.conversation.send.mock.calls[1]![0].requestId).not.toBe(requestId);
});

it('continues the same request only on explicit retry with the renewed handle, original upload and verified quote', async () => {
  chooseMap();
  c.conversation.send.mockRejectedValueOnce(new Error('lost reply'));
  await portal(portalClient(c), 'a');
  edit('Question with map');
  await click('Attach image');
  await click('Reply with quote', row('reply'));
  await click('Send message');
  const sent = c.conversation.send.mock.calls[0]![0];
  await portal(null);
  const next = connection();
  await portal(portalClient(next, 'new-handle'));
  expect(next.conversation.readMessage).toHaveBeenCalledWith({ ...scope, agentHandle: 'new-handle', messageId: 'reply' });
  expect(host.textContent).toContain('could duplicate');
  await act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(next.conversation.send).not.toHaveBeenCalled();
  await click('Retry same request');
  expect(next.conversation.send.mock.calls).toEqual([[{ ...sent, agentHandle: 'new-handle' }]]);
  expect(next.conversation.uploadAttachment).not.toHaveBeenCalled();
  expect(input().value).toBe('');
  expect(host.textContent).not.toContain('map.png');
  expect(host.querySelector('[data-canonical-quote-draft]')).toBeNull();
});

it.each(['image', 'quote'])('starts a new request if the %s changed but the text did not', async change => {
  chooseMap();
  c.conversation.send.mockRejectedValueOnce(new Error('lost reply'));
  await show();
  await click('Attach image');
  await click('Reply with quote', row('reply'));
  await click('Send message');
  if (change === 'image') {
    await click('Remove attachment');
    await click('Attach image');
  } else await click('Cancel quote');
  expect(host.textContent).toContain('could duplicate');
  await click('Send message');
  expect(c.conversation.send.mock.calls[1]![0].requestId).not.toBe(c.conversation.send.mock.calls[0]![0].requestId);
  expect(c.conversation.uploadAttachment).toHaveBeenCalledTimes(2);
});

it('discards the unconfirmed request on revocation without refreshing or resending', async () => {
  c.conversation.send.mockRejectedValueOnce(Object.assign(new Error(), { reasonCode: 'LOCAL_APP_SESSION_REVOKED' }));
  await show();
  await click('Send message');
  expect(c.conversation.subscribe).toHaveBeenCalledOnce();
  expect(c.conversation.snapshot).toHaveBeenCalledOnce();
  expect(c.conversation.send).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain('could duplicate');
  expect(button('Send message').disabled).toBe(true);
  expect(row('reply')).toBeNull();
});

it('isolates the image and pending first send when a different character edition opens in place', async () => {
  chooseMap();
  const client = portalClient(c);
  const establishing = Promise.withResolvers<{ partner: typeof ada; created: boolean }>();
  client.agents.connectCharacter.mockReturnValueOnce(establishing.promise);
  await portal(client, character('a'));
  await click('Attach image');
  expect(host.textContent).toContain('map.png');
  await click('Send message');
  expect(client.agents.connectCharacter).toHaveBeenCalledOnce();
  expect(button('Back to questions').disabled).toBe(true);
  await portal(client, character('b'));
  expect(host.textContent).not.toContain('map.png');
  expect(button('Attach image').disabled).toBe(false);
  await act(async () => establishing.resolve({ partner: ada, created: true }));
  expect(c.conversation.open).not.toHaveBeenCalled();
  expect(c.conversation.uploadAttachment).not.toHaveBeenCalled();
  expect(c.conversation.send).not.toHaveBeenCalled();
});

it('keeps the selected image when establishing the same character succeeds but its first upload fails', async () => {
  chooseMap();
  c.conversation.uploadAttachment.mockRejectedValueOnce(new Error('offline'));
  await show({ first: true });
  await click('Attach image');
  await click('Send message');
  expect(host.textContent).toContain('Image upload failed');
  expect(host.textContent).toContain('map.png');
  expect(button('Back to questions').disabled).toBe(false);
  expect(c.conversation.send).not.toHaveBeenCalled();
  await click('Send message');
  expect(c.resolve).toHaveBeenCalledOnce();
  expect(c.conversation.open).toHaveBeenCalledOnce();
  expect(c.conversation.send).toHaveBeenCalledOnce();
});

it('restores local image, verified quote and reading position on a replacement client for the same view', async () => {
  chooseMap();
  const first = portalClient(c);
  const upload = Promise.withResolvers<{ artifactId: string }>();
  c.conversation.uploadAttachment.mockReturnValueOnce(upload.promise);
  await portal(first, 'a');
  await click('Attach image');
  await click('Reply with quote', row('reply'));
  const viewport = host.querySelector<HTMLElement>('[data-canonical-transcript-root]')!;
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 200));
  vi.spyOn(row('request'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -11, 160, 30));
  await act(async () => { viewport.dispatchEvent(new Event('scroll')); });
  await click('Send message');
  expect(c.conversation.uploadAttachment).toHaveBeenCalledOnce();
  await portal(null);
  expect(host.textContent).not.toContain('去上海');
  expect(row('request')).toBeNull();
  const next = connection();
  next.snapshot.messages = [message('assistant', 'Latest', 'new')];
  next.conversation.readMessage.mockImplementation(async ({ messageId }) => ({
    message: messageId === 'request' ? question : answer, conversationAnchorId: 'chat-a',
    quoteText: '去上海', quoteFormat: 'nimi.quote-text.v1', readWatermark: '2',
    window: { ...next.snapshot, messages: [question, answer] },
  }));
  await portal(portalClient(next, 'new-handle'));
  await act(async () => upload.resolve({ artifactId: 'old-upload' }));
  expect(host.textContent).toContain('map.png');
  expect(next.conversation.open.mock.calls).toEqual([[{ agentHandle: 'new-handle' }]]);
  const renewed = { agentHandle: 'new-handle', conversationAnchorId: 'chat-a' };
  expect(next.conversation.readMessage).toHaveBeenCalledWith({ ...renewed, messageId: 'reply' });
  expect(next.conversation.readMessage).toHaveBeenCalledWith({ ...renewed, messageId: 'request' });
  expect(host.querySelector('[data-canonical-quote-draft]')?.textContent).toContain('去上海');
  expect(row('request')?.textContent).toContain('Question');
  expect(c.conversation.send).not.toHaveBeenCalled();
  expect(next.conversation.send).not.toHaveBeenCalled();
  await click('Send message');
  expect(next.conversation.send).toHaveBeenCalledWith({
    ...renewed, requestId: expect.any(String), parts: [{ kind: 'artifact-ref', artifactId: 'uploaded' }],
    quote: { sourceMessageId: 'reply', format: 'nimi.quote-text.v1', startByte: 0, endByte: 9 },
  });
});

it('ignores an unfinished old quote read after the new peer checked the same message', async () => {
  const late = Promise.withResolvers<Awaited<ReturnType<typeof c.conversation.readMessage>>>();
  c.conversation.readMessage.mockReturnValueOnce(late.promise);
  await portal(portalClient(c), 'a');
  await click('Reply with quote', row('reply'));
  await portal(null);
  const next = connection();
  await portal(portalClient(next, 'new-handle'));
  expect(next.conversation.readMessage).toHaveBeenCalledWith({ ...scope, agentHandle: 'new-handle', messageId: 'reply' });
  await act(async () => late.resolve({
    message: answer, conversationAnchorId: 'chat-a', quoteFormat: 'nimi.quote-text.v1',
    quoteText: 'Removed text', readWatermark: '2', window: c.snapshot,
  }));
  expect(host.querySelector('[data-canonical-quote-draft]')?.textContent).toContain('去上海');
  expect(host.textContent).not.toContain('Removed text');
});

it('drops image, quote and unconfirmed request when a new authorization replaces the view on the same PC', async () => {
  chooseMap();
  c.conversation.send.mockRejectedValueOnce(new Error('lost reply'));
  await portal(portalClient(c), 'a');
  await click('Attach image');
  await click('Reply with quote', row('reply'));
  await click('Send message');
  expect(host.textContent).toContain('could duplicate');
  await portal(null);
  const next = connection();
  await portal(portalClient(next, 'new-handle'), 'a', 'new-view');
  expect(next.conversation.readMessage).not.toHaveBeenCalled();
  expect(host.querySelector('[data-canonical-quote-draft]')).toBeNull();
  expect(host.textContent).not.toContain('map.png');
  expect(host.textContent).not.toContain('could duplicate');
});

it('does not offer a render for an incomplete saved voice receipt', async () => {
  c.snapshot.voices.push({ messageId: answer.messageId, state: 'ready', artifactId: null });
  await show();
  await click('More actions', row('reply'));
  expect(document.body.textContent).not.toContain('Play voice');
  expect(document.body.textContent).not.toContain('Read aloud');
  expect(c.conversation.renderVoice).not.toHaveBeenCalled();
});

it('explains the changed speech model without requesting another render', async () => {
  c.conversation.renderVoice.mockResolvedValueOnce({ status: 'unavailable', message: 'VOICE_PRESET_TARGET_CHANGED' } as never);
  await show();
  await click('More actions', row('reply'));
  await click('Read aloud');
  expect(host.textContent).toContain('The speech model changed.');
  expect(c.conversation.renderVoice).toHaveBeenCalledOnce();
  expect(c.conversation.readArtifact).not.toHaveBeenCalled();
});

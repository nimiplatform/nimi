import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HomePartnerPanel, useHomeWorkOverview, type HomeWorkRequest, type HomeWorkOverview, type HomeDraftMemory } from '../src/partner/index.js';

const ada = { displayName: 'Ada', agentBinding: 'a', agentHandle: 'new-a', lifecycleStatus: 'active', avatarUrl: null };
const bo = { ...ada, displayName: 'Bo', agentBinding: 'b', agentHandle: 'new-b' };
const original = { displayName: 'Original receiver', appId: 'worker', activitySourceRef: 'old' };
const changed = { ...original, displayName: 'Current receiver', activitySourceRef: 'current' };
const task = { workSessionRef: 'trip', sessionKind: 'pc_work', agentBinding: 'a', title: 'Trip review', handoffReceiver: original,
  status: 'active', archivedAt: '', receiverOnline: false, createdAt: '', updatedAt: '' };
const detail = { ...task, attentionItems: [] as HomeWorkOverview['attentionItems'], instructions: [
  { outboxId: 'one', text: 'Review a trip', status: 'completed', resultText: 'Trip checked', attachments: [] },
  { outboxId: 'two', text: 'Change date', status: 'waiting_approval', resultText: '', attachments: [] },
  { outboxId: 'three', text: 'Save the itinerary', status: 'completed', resultText: '',
    attachments: [{ artifactId: 'itinerary', displayName: 'trip.pdf' }] },
] };
const receipt = { kind: 'submitted', workSessionRef: 'trip', outboxId: 'one' };
function connection() {
  return {
    agents: { listCharacters: vi.fn() },
    personal: {
      inventory: vi.fn(async () => ({ partners: [ada, bo], pinnedAgentBinding: 'b' })),
      inbox: vi.fn(async () => null),
      readiness: async () => [],
      selectedReceiver: vi.fn(async () => changed),
      uploadAttachment: vi.fn(async () => ({ artifactId: 'uploaded' })),
      readAttachment: vi.fn(async () => new Uint8Array([1, 2])),
      submitWork: vi.fn(async (_input: any): Promise<any> => receipt),
      get: vi.fn(async () => detail),
      list: vi.fn(async () => ({ items: [{ ...task, archivedAt: '2026-12-01' }] })),
      lookup: vi.fn(async (_id: string, _opts: unknown): Promise<unknown> => null),
      ask: vi.fn(async () => ({ workSessionRef: 'inbox', turnRef: 't', afterSeq: '7', lastSeq: '8' })),
      async *watchInbox() { yield { type: 'assistant_message', turnRef: 't', seq: '9', text: 'Latest answer' }; },
    },
  };
}

let host: HTMLDivElement;
let root: Root;
let memory: { current: HomeDraftMemory | null };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  memory = { current: null };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show(client: ReturnType<typeof connection> | null, options: {
  connectionKey?: string; workRequest?: HomeWorkRequest; work?: HomeWorkOverview; connecting?: boolean; locale?: 'en' | 'zh';
  desktop?: React.ComponentProps<typeof HomePartnerPanel>['desktop'];
} = {}) {
  await act(async () => root.render(<HomePartnerPanel scopeKey="account-host" locale="en" onConnect={vi.fn()}
    client={client as never} memory={memory} connecting={false} {...options} />));
  await act(async () => { await vi.dynamicImportSettled(); });
}
function input() { return host.querySelector('textarea')!; }
async function write(text: string, node: HTMLInputElement | HTMLTextAreaElement = input()) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, text);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function key(key: string, isComposing = false, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key, isComposing, shiftKey, bubbles: true, cancelable: true });
  await act(async () => { input().dispatchEvent(event); });
  await act(async () => { await vi.dynamicImportSettled(); });
  return event.defaultPrevented;
}
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(node => node.textContent?.includes(label) || node.ariaLabel === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
  await act(async () => { await vi.dynamicImportSettled(); });
}
async function drop(files = [new File(['brief'], 'notes.txt', { type: 'text/plain' })]) {
  const event = Object.assign(new Event('drop', { bubbles: true }), { dataTransfer: { files } });
  await act(async () => { host.querySelector('form')!.dispatchEvent(event); });
}

it('keeps IME and mode changes local, then asks for the current receiver before a plain-text task', async () => {
  const c = connection();
  await show(c);
  await write('Count tickets');
  await key('Tab', true);
  await key('Enter', true);
  expect(c.personal.ask).not.toHaveBeenCalled();
  expect(input().ariaLabel).toBe('Ask a partner');
  expect(await key('Tab')).toBe(false);
  expect(input().ariaLabel).toBe('Ask a partner');
  await write('Count tickets ~Bo');
  await key('Enter');
  expect(await key('Tab', false, true)).toBe(false);
  expect(await key('Tab')).toBe(true);
  expect(input().ariaLabel).toBe('Task instructions');
  await key('Tab');
  expect(input().ariaLabel).toBe('Chat with a partner');
  await key('Tab');
  await key('Escape');
  expect(await key('Tab')).toBe(false);
  await click('Switch to Work');
  expect(await key('Tab')).toBe(false);
  await click('Review task');
  expect(host.textContent).toContain('Current receiver');
  expect(host.textContent).toContain('Count tickets');
  expect(c.personal.submitWork).not.toHaveBeenCalled();
  await click('Confirm task');
  expect(c.personal.submitWork).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: 'Count tickets', agentHandle: 'new-b', confirmedHandoffReceiverRef: 'current', workArtifactIds: [],
  }));
  expect(host.textContent).toContain('Trip checked');
  expect(host.textContent).toContain('Awaiting approval on PC');
  expect(host.textContent).toContain('Original receiver');
});

it('lets an explicit picker selection enable Tab cycling and a visible exit restore native navigation', async () => {
  await show(connection());
  await click('~Bo');
  const option = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(item => item.textContent?.includes('Ada'));
  await act(async () => option!.click());
  expect(await key('Tab')).toBe(true);
  await click('Exit Tab mode');
  expect(input().ariaLabel).toBe('Task instructions');
  expect(await key('Tab')).toBe(false);
  await write('Discuss ~Bo');
  await key('Enter');
  await click('Switch to Chat');
  expect(input().ariaLabel).toBe('Chat with a partner');
  expect(await key('Tab')).toBe(false);
});

it('points only completed instructions without text to the PC and keeps downloads alive for 30 seconds', async () => {
  const c = connection();
  await show(c, { workRequest: { workSessionRef: 'trip' } });
  const articles = [...host.querySelectorAll('article')];
  expect(articles.map(item => item.textContent?.includes('View the result in the receiving app'))).toEqual([false, false, true]);
  await show(c, { locale: 'zh' });
  expect(host.textContent).toContain('请在主电脑的接收应用中查看结果。');
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:trip'; }
    static revokeObjectURL = vi.fn();
  });
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  await act(async () => articles[2]!.querySelector('button')!.click());
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.instances[0]?.download).toBe('trip.pdf');
  vi.advanceTimersByTime(29_999);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:trip');
});

it('keeps literal paths, ranges, links and directives in the draft and accepts a fullwidth selection', async () => {
  const c = connection();
  await show(c);
  for (const text of ['~/docs', '3~5', 'a@b.com', 'https://example.org/#trip', '#include']) {
    await write(text);
    expect(host.querySelector('[data-testid^="home-omni-trigger"]')).toBeNull();
  }
  expect(c.personal.list).not.toHaveBeenCalled();
  await write('Hello ～Ada');
  await key('Enter');
  expect(host.textContent).toContain('~Ada');
  expect(input().value.trim()).toBe('Hello');
  expect(c.personal.ask).not.toHaveBeenCalled();
});

it('waits for the committed input before opening suggestions or looking up a task', async () => {
  const c = connection();
  await show(c);
  const compose = (type: string) => act(() => { input().dispatchEvent(new CompositionEvent(type, { bubbles: true })); });
  compose('compositionstart');
  await write('#lvxing');
  expect(c.personal.list).not.toHaveBeenCalled();
  expect(host.querySelector('input[type=search]')).toBeNull();
  await write('#旅行');
  compose('compositionend');
  await act(async () => {});
  expect(c.personal.list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ searchQuery: '旅行' }), expect.anything());
});

it('searches active and archived work, keeps the original partner and reuses the original receiver for follow-up', async () => {
  const c = connection();
  await show(c);
  await write('Add return #trip');
  await write('trip review', host.querySelector('input[type=search]')!);
  expect(c.personal.list).toHaveBeenLastCalledWith(expect.objectContaining({
    workOnly: true, includeArchived: true, searchQuery: 'trip review',
  }), expect.anything());
  await click('Archived');
  expect(input().value.trim()).toBe('Add return');
  expect(host.textContent).toContain('~Ada');
  await click('Review task');
  expect(host.textContent).toContain('Original receiver');
  expect(c.personal.selectedReceiver).not.toHaveBeenCalled();
  await click('Confirm task');
  expect(c.personal.submitWork).toHaveBeenCalledWith(expect.objectContaining({
    text: 'Add return', agentHandle: 'new-a', workSessionRef: 'trip', confirmedHandoffReceiverRef: 'old',
  }));
  await click('Start a task from this instruction');
  await click('Review task');
  expect(host.textContent).toContain('Current receiver');
  await click('Confirm task');
  expect(c.personal.submitWork).toHaveBeenLastCalledWith(expect.objectContaining({
    split: { workSessionRef: 'trip', outboxId: 'one' }, confirmedHandoffReceiverRef: 'current', agentHandle: 'new-a',
  }));
});

it('uploads only after review, keeps a candidate read-only and reconfirms an existing destination', async () => {
  const c = connection();
  c.personal.submitWork.mockResolvedValueOnce({ kind: 'candidates', candidates: [{ ...task, updatedAt: '2026-12-01' }] });
  await show(c);
  await write('Trip review');
  await drop();
  await key('Tab');
  await click('Review task');
  expect(c.personal.uploadAttachment).not.toHaveBeenCalled();
  expect(host.textContent).toContain('notes.txt');
  await click('Confirm task');
  expect(c.personal.uploadAttachment).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'notes.txt', mimeType: 'text/plain' }));
  expect(host.textContent).toContain('Continue an existing task');
  await click('Trip review');
  expect(c.personal.submitWork).toHaveBeenCalledOnce();
  await click('Review task');
  expect(host.textContent).toContain('Original receiver');
  await click('Confirm task');
  expect(c.personal.uploadAttachment).toHaveBeenCalledOnce();
  expect(c.personal.submitWork).toHaveBeenLastCalledWith(expect.objectContaining({ workArtifactIds: ['uploaded'], workSessionRef: 'trip' }));
});

it('limits the whole selection to eight non-empty files of at most 32 MiB before upload', async () => {
  const c = connection();
  await show(c);
  const files = Array.from({ length: 8 }, (_, n) => new File(['example'], n + '.txt'));
  Object.defineProperty(files[0]!, 'size', { value: 32 * 1024 * 1024 });
  await drop([new File([], 'empty.txt')]);
  expect(host.textContent).toContain('non-empty');
  const large = new File(['example'], 'large.txt');
  Object.defineProperty(large, 'size', { value: 32 * 1024 * 1024 + 1 });
  await drop([large]);
  expect(host.textContent).toContain('32 MiB');
  expect(host.textContent).not.toContain('large.txt');
  await drop(files.slice(0, 4));
  await drop(files.slice(4));
  expect(host.querySelectorAll('button[aria-label^="Remove "]')).toHaveLength(8);
  await drop();
  expect(host.textContent).toContain('up to 8');
  expect(host.textContent).not.toContain('notes.txt');
  expect(c.personal.uploadAttachment).not.toHaveBeenCalled();
});

it('keeps the draft when temporary file storage is full', async () => {
  const c = connection();
  c.personal.uploadAttachment.mockRejectedValueOnce({ reasonCode: 'APP_STORAGE_QUOTA_EXCEEDED' });
  await show(c);
  await write('Review notes');
  await drop();
  await click('Review task');
  await click('Confirm task');
  expect(host.textContent).toContain('Temporary file storage on your PC is full');
  expect(host.textContent).toContain('notes.txt');
  expect(input().value).toBe('Review notes');
  expect(c.personal.submitWork).not.toHaveBeenCalled();
});

it('keeps the selected file but requires confirmation before replacing an expired upload', async () => {
  const c = connection();
  c.personal.submitWork.mockRejectedValueOnce({ reasonCode: 'ARTIFACT_NOT_FOUND' });
  await show(c);
  await write('Review notes');
  await drop();
  await click('Review task');
  await click('Confirm task');
  expect(host.textContent).toContain('notes.txt');
  expect(input().value).toBe('Review notes');
  c.personal.uploadAttachment.mockResolvedValueOnce({ artifactId: 'fresh' });
  await click('Review task');
  expect(c.personal.uploadAttachment).toHaveBeenCalledOnce();
  expect(c.personal.submitWork).toHaveBeenCalledOnce();
  await click('Confirm task');
  expect(c.personal.submitWork).toHaveBeenLastCalledWith(expect.objectContaining({ workArtifactIds: ['fresh'] }));
});

it('allows editable recovery after a lost receipt, rechecking with a read rather than resubmitting', async () => {
  const c = connection();
  let release!: (value: typeof receipt) => void;
  c.personal.submitWork.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await show(c);
  await write('Prepare outline');
  await click('Switch to Work');
  await click('Review task');
  await click('Confirm task');
  const id = c.personal.submitWork.mock.calls[0]![0].requestId;
  await show(null, { connecting: true });
  expect(input().value).toBe('Prepare outline');
  const recovered = connection();
  const lookup = Promise.withResolvers<typeof receipt>();
  recovered.personal.lookup.mockReturnValue(lookup.promise);
  await show(recovered, { connectionKey: 'new' });
  expect(host.textContent).toContain('Checking receipt');
  await key('Enter');
  expect(recovered.personal.selectedReceiver).not.toHaveBeenCalled();
  await write('An edited requirement');
  expect(host.querySelector<HTMLButtonElement>('[data-testid=home-quick-start-submit]')!.disabled).toBe(true);
  await act(async () => lookup.resolve(receipt));
  await act(async () => release(receipt));
  expect(recovered.personal.lookup).toHaveBeenCalledExactlyOnceWith(id, expect.anything());
  expect(recovered.personal.submitWork).not.toHaveBeenCalled();
  expect(input().value).toBe('An edited requirement');
  expect(host.querySelector<HTMLButtonElement>('[data-testid=home-quick-start-submit]')!.disabled).toBe(false);
  expect(host.textContent).not.toContain('Last task unconfirmed');
});

it.each(['SDK_RUNTIME_REMOTE_UNAVAILABLE', 'runtime-service-unavailable', 'runtime-request-canceled'])(
  'retains the original task request after %s until the user retries', async reasonCode => {
    const c = connection();
    const openReceiver = vi.fn();
    const workbench = { ...original, includedWithHome: true };
    c.personal.selectedReceiver.mockResolvedValueOnce(workbench);
    c.personal.submitWork.mockRejectedValueOnce({ reasonCode });
    await show(c, { desktop: { openReceiver, humanContacts: [] } as never });
    await write('Prepare outline');
    await click('Switch to Work');
    await click('Review task');
    await click('Confirm task');
    expect(c.personal.submitWork).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('could run twice');
    expect(input().value).toBe('Prepare outline');
    await click('Review task');
    expect(c.personal.lookup).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('could run twice');
    expect(openReceiver).not.toHaveBeenCalled();
    await click('Edit');
    await click('Retry same request');
    expect(c.personal.submitWork.mock.calls[1]![0]).toEqual(c.personal.submitWork.mock.calls[0]![0]);
    expect(openReceiver).toHaveBeenCalledExactlyOnceWith('trip');
  },
);

it('keeps the original receipt check and retry when a new handoff is rejected', async () => {
  const c = connection();
  c.personal.submitWork
    .mockRejectedValueOnce({ reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' })
    .mockRejectedValueOnce({ reasonCode: 'AGENT_SESSION_CONFLICT' });
  await show(c);
  await write('Prepare outline');
  await click('Switch to Work');
  await click('Review task');
  await click('Confirm task');
  const original = c.personal.submitWork.mock.calls[0]![0];
  await click('Review task');
  await click('Confirm task');
  expect(c.personal.submitWork.mock.calls[1]![0].requestId).not.toBe(original.requestId);
  expect(host.textContent).toContain('could run twice');
  expect(c.personal.lookup).toHaveBeenLastCalledWith(original.requestId, expect.anything());
  await click('Retry same request');
  expect(c.personal.submitWork).toHaveBeenLastCalledWith(original);
});

it('offers same-request recovery only while the displayed partner is still the original recipient', async () => {
  const c = connection();
  c.personal.submitWork.mockRejectedValueOnce({ reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE' });
  await show(c);
  await write('Review the list');
  await click('Switch to Work');
  await click('Review task');
  await click('Confirm task');
  await click('~Bo');
  const option = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(item => item.textContent?.includes('Ada'));
  await act(async () => option!.click());
  expect(host.textContent).toContain('~Ada');
  expect(host.textContent).not.toContain('Retry same request');
  expect(c.personal.submitWork).toHaveBeenCalledOnce();
});

it.each(['gap', 'end', 'RUNTIME_GRPC_UNAVAILABLE', 'runtime-service-unavailable', 'AGENT_SESSION_CONFLICT',
  'APP_SCOPE_FORBIDDEN', 'LOCAL_APP_SESSION_REVOKED', 'RUNTIME_GRPC_CANCELLED'])('retires stale work on %s and accepts a fresh baseline on retry', async reason => {
  const temporary = reason === 'RUNTIME_GRPC_UNAVAILABLE' || reason === 'runtime-service-unavailable';
  const terminal = ['APP_SCOPE_FORBIDDEN', 'LOCAL_APP_SESSION_REVOKED', 'RUNTIME_GRPC_CANCELLED'].includes(reason);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const stop = Promise.withResolvers<void>();
  const data = { upsertedSessions: [task], removedWorkSessionRefs: [], attentionItems: [], carrierOnline: true };
  let attempt = 0;
  const client = {
    async *watch(_input: object, { signal }: { signal: AbortSignal }) {
      attempt++;
      if (attempt === 1) {
        yield { ...data, fullBaseline: true, overviewSeq: '9007199254740993' };
        yield { ...data, fullBaseline: false, overviewSeq: '9007199254740994' };
        await stop.promise;
        if (reason !== 'gap' && reason !== 'end') throw Object.assign(new Error(reason), { reasonCode: reason });
        if (reason === 'gap') yield { ...data, fullBaseline: false, overviewSeq: '9007199254740996' };
        return;
      }
      if (!terminal && attempt === 2) return;
      yield { ...data, fullBaseline: true, overviewSeq: '1', upsertedSessions: [{ ...task, title: 'Updated' }] };
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    },
  };
  function Timeline({ visible }: { visible: boolean }) {
    const work = useHomeWorkOverview(client as never, visible);
    return work?.retry ? <button onClick={work.retry}>Retry</button>
      : <span>{work?.carrierOnline && work.sessions[0]?.title}</span>;
  }
  await act(async () => root.render(<Timeline visible />));
  expect(attempt).toBe(1);
  expect(host.textContent).toBe('Trip review');
  await act(async () => stop.resolve());
  if (temporary) {
    expect(attempt).toBe(1);
    expect(host.textContent).toBe('');
  }
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(attempt).toBe(terminal ? 1 : 2);
  expect(host.textContent).toBe('Retry');
  await click('Retry');
  expect(host.textContent).toBe('Updated');
  await act(async () => root.render(<Timeline visible={false} />));
  expect(host.textContent).toBe('');
});

it.each(['quiet', 'closed', 'overflow', 'revoked', 'unmounted', 'before baseline'])('bounds overview recovery when the next watch is %s', async mode => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const stop = Promise.withResolvers<void>();
  const baseline = { fullBaseline: true, overviewSeq: '1', upsertedSessions: [task],
    removedWorkSessionRefs: [], attentionItems: [], carrierOnline: true };
  let attempts = 0;
  const client = {
    async *watch(_input: object, { signal }: { signal: AbortSignal }) {
      const attempt = ++attempts;
      if (mode === 'before baseline') throw { reasonCode: 'AGENT_SESSION_CONFLICT' };
      yield { ...baseline, upsertedSessions: [{ ...task, title: 'Watch ' + attempt }] };
      if (attempt === 1) throw { reasonCode: 'AGENT_SESSION_CONFLICT', details: { grpcCode: 8 } };
      if (attempt === 2) {
        await stop.promise;
        if (mode === 'overflow') {
          yield { ...baseline, fullBaseline: false, overviewSeq: '2' };
          throw { reasonCode: 'AGENT_SESSION_CONFLICT' };
        }
        if (mode === 'revoked') throw { reasonCode: 'LOCAL_APP_SESSION_REVOKED' };
        throw { reasonCode: 'RUNTIME_GRPC_UNAVAILABLE' };
      }
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    },
  };
  function Timeline({ visible }: { visible: boolean }) {
    const work = useHomeWorkOverview(client as never, visible);
    return work?.retry ? 'Retry' : work?.sessions[0]?.title;
  }
  await act(async () => root.render(<Timeline visible />));
  if (mode === 'before baseline') {
    expect(host.textContent).toBe('Retry');
    expect(attempts).toBe(1);
    return;
  }
  expect(host.textContent).toBe('Watch 2');
  if (mode !== 'closed' && mode !== 'overflow') await act(async () => vi.advanceTimersByTimeAsync(60_000));
  await act(async () => stop.resolve());
  if (mode === 'unmounted') await act(async () => root.render(null));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(attempts).toBe(mode === 'quiet' ? 3 : 2);
  expect(host.textContent).toBe(mode === 'quiet' ? 'Watch 3' : mode === 'unmounted' ? '' : 'Retry');
});

it('refreshes an open task when only the pending actions change', async () => {
  const c = connection();
  const work = { sessions: [task], carrierOnline: true, attentionItems: [] };
  c.personal.get.mockResolvedValue({ ...detail, instructions: [] });
  await show(c, { workRequest: { workSessionRef: 'trip' }, work });
  expect(host.textContent).not.toContain('Action needed in the receiving app');
  const attentionItems = [{ attentionId: 'pending', attentionKind: 'tool_approval', workSessionRef: 'trip', updatedAt: '', expiresAt: '' }];
  c.personal.get.mockResolvedValue({ ...detail, instructions: [], attentionItems });
  await show(c, { work: { ...work, attentionItems } });
  expect(host.textContent).toContain('Action needed in the receiving app');
});

it('uses the visible committed inbox position only when the user chooses to include recent turns', async () => {
  const c = connection();
  await show(c);
  await write('Which tickets?');
  await key('Enter');
  await click('Use in task');
  await write('Review options');
  await click('Review task');
  expect(host.textContent).toContain('Latest answer');
  await click('Confirm task');
  expect(c.personal.submitWork).toHaveBeenCalledWith(expect.objectContaining({
    inbox: { workSessionRef: 'inbox', maxSeq: '9', turnRefs: ['t'] }, text: 'Review options', agentHandle: 'new-b',
  }));
});

it('keeps an older draft separate from chosen conversation messages and an incoming task link', async () => {
  const c = connection();
  await show(c);
  await write('Keep for Bo');
  await show(c, { workRequest: { agentBinding: 'a', text: 'Selected messages for Ada' } });
  expect(c.personal.submitWork).not.toHaveBeenCalled();
  await click('Review task');
  expect(host.textContent).toContain('Selected messages for Ada');
  expect(host.textContent).not.toContain('Keep for Bo');
  await click('Edit');
  await click('Return to previous draft');
  expect(input().value).toBe('Keep for Bo');
  await show(c, { workRequest: { workSessionRef: 'trip' } });
  expect(host.textContent).toContain('Trip checked');
  expect(input().value).toBe('');
  expect(c.personal.submitWork).not.toHaveBeenCalled();
});

it('renders receiver tables without loading embedded media or interpreting instructions as Markdown', async () => {
  const c = connection();
  c.personal.get.mockResolvedValue({
    ...detail,
    instructions: [{
      ...detail.instructions[0]!,
      text: 'Keep **these** quantities',
      resultText: '| Item | Count |\n| --- | ---: |\n| Books | **9** |\n\n![cover](https://example.test/private.png)',
    }],
  });
  await show(c, { workRequest: { workSessionRef: 'trip' } });
  const result = host.querySelector('article')!;
  expect(result.textContent).toContain('Keep **these** quantities');
  expect(result.querySelector('th')?.textContent).toBe('Item');
  expect(result.querySelector('td strong')?.textContent).toBe('9');
  expect(result.querySelector('img')).toBeNull();
});

it('returns to the original recipient even after clearing a task and changing the default', async () => {
  const c = connection();
  await show(c);
  await write('Only for Bo');
  await show(c, { workRequest: { workSessionRef: 'trip' } });
  await click('Clear target');
  c.personal.inventory.mockResolvedValue({ partners: [ada, bo], pinnedAgentBinding: 'a' });
  await act(async () => root.render(null));
  await show(c);
  expect(host.textContent).toContain('~Ada');
  await click('Return to previous draft');
  expect(input().value).toBe('Only for Bo');
  expect(host.textContent).toContain('~Bo');
  await key('Enter');
  expect(c.personal.ask).toHaveBeenCalledWith(expect.objectContaining({ agentHandle: 'new-b' }));
});

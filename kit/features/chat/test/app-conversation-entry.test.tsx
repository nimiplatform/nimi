import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  NimiLocalAppAgentHandle,
  NimiLocalAppClient,
  NimiLocalAppConversationEvent,
} from '@nimiplatform/kit/core/sdk-contract';
import { AppConversationEntry } from '../src/components/app-conversation-entry.js';
import type { AppConversationHostPort } from '../src/headless/app-conversation-entry-session.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HANDLE_A = `agent_ref_${'A'.repeat(43)}` as NimiLocalAppAgentHandle;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function entryHarness() {
  const calls: Array<{ method: string; input?: unknown }> = [];
  let closeStream: (() => void) | null = null;
  let emitEvent: ((event: NimiLocalAppConversationEvent) => void) | null = null;
  const events: AsyncIterable<NimiLocalAppConversationEvent> = {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<NimiLocalAppConversationEvent>>((resolve) => {
          closeStream = () => resolve({ done: true, value: undefined });
          emitEvent = event => resolve({ done: false, value: event });
        }),
      };
    },
  };
  const client = {
    agents: {
      listReferences: vi.fn(async () => [{
        agentHandle: HANDLE_A,
        displayName: 'Agent A',
        avatarUrl: null,
      }]),
    },
    conversation: {
      open: vi.fn(async (input) => {
        calls.push({ method: 'open', input });
        return { conversationAnchorId: 'anchor-a', activeTurnId: null };
      }),
      subscribe: vi.fn(async (input) => {
        calls.push({ method: 'subscribe', input });
        return {
          [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
          cancel: vi.fn(async () => {
            calls.push({ method: 'cancel' });
            closeStream?.();
          }),
        };
      }),
      snapshot: vi.fn(async (input) => {
        calls.push({ method: 'snapshot', input });
        return {
          conversationAnchorId: 'anchor-a',
          state: { textTurnId: null, freeContactEnabled: false, maxFollowUpTurns: 8, pendingFollowUp: null },
          throughSequence: '1',
          turns: [{
            turnId: 'turn-1',
            origin: 'user' as const, requestId: null, retryOfTurnId: null, inputTurnId: null, canRegenerate: false,
            status: 'completed' as const,
            phase: 'started' as const,
            terminalReason: 'stop',
            reasonCode: null,
            message: null,
          }],
          messages: [{
            messageId: 'message-1',
            partial: false,
            turnId: 'turn-1',
            role: 'assistant' as const,
            parts: [{ kind: 'text' as const, text: '已提交消息' }],
          }],
          actions: [],
          voices: [],
          truncatedBefore: false,
        };
      }),
      send: vi.fn(async () => ({ turnId: 'turn-2' })),
      uploadAttachment: vi.fn(async () => ({ artifactId: 'artifact-upload-1', expiresAt: '2026-08-30T00:00:00.000Z' })),
      transcribeVoice: vi.fn(async () => ({ text: '转写文本' })),
      interruptTurn: vi.fn(async () => ({ turnId: 'turn-2' })),
      renderVoice: vi.fn(async (input) => {
        calls.push({ method: 'renderVoice', input });
        return {
          status: 'ready' as const,
          voiceId: 'voice-1',
          turnId: 'turn-1',
          messageId: 'message-1',
          artifactId: 'artifact-audio-1',
        };
      }),
      readArtifact: vi.fn(async (input) => {
        calls.push({ method: 'readArtifact', input });
        return {
          artifactId: 'artifact-audio-1',
          mimeType: 'audio/ogg',
          byteLength: 2,
          bytes: Uint8Array.from([1, 2]),
        };
      }),
    },
  } as unknown as NimiLocalAppClient;
  const hostPort: AppConversationHostPort = {
    playback: {
      play: vi.fn(async (input) => {
        calls.push({ method: 'play', input });
        return { status: 'playing' as const };
      }),
      stop: vi.fn(async () => { calls.push({ method: 'stop' }); }),
    },
    preview: {
      materialize: vi.fn(async () => ({ status: 'ready' as const, previewHandle: 'preview-1', mediaUrl: 'blob:host-preview-1' })),
      release: vi.fn(async () => {}),
    },
    attachments: {
      pickImage: vi.fn(async () => ({
        status: 'unavailable' as const,
        reasonCode: 'PICKER_UNAVAILABLE',
        message: '图片选择器不可用',
      })),
    },
    voiceInput: {
      finish: vi.fn(async () => ({ status: 'unavailable' as const, reasonCode: 'NO_RECORDING', message: null })),
      start: vi.fn(async () => ({
        status: 'unavailable' as const,
        reasonCode: 'RECORDER_UNAVAILABLE',
        message: '录音不可用',
      })),
      cancel: vi.fn(async () => {}),
    },
  };
  return { calls, client, hostPort, emit: (event: NimiLocalAppConversationEvent) => emitEvent?.(event) };
}

describe('AppConversationEntry', () => {
  it('offers the existing Home handoff as a regular conversation action and fences late failure feedback', async () => {
    let rejectOpen!: (error: Error) => void;
    const invoke = vi.fn((_command: string, _input: unknown) => new Promise((_resolve, reject) => { rejectOpen = reject; }));
    vi.stubGlobal('__NIMI_ELECTRON_RUNTIME__', { invoke });
    const harness = entryHarness(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
    await act(async () => root!.render(<AppConversationEntry client={harness.client} hostPort={harness.hostPort} language="en" />));
    await flush();
    const select = () => (container!.querySelector(`[data-nimi-app-conversation-agent-handle="${HANDLE_A}"]`) as HTMLButtonElement).click();
    await act(async () => select()); await flush();
    const settings = () => [...container!.querySelectorAll('button')].find(b => b.textContent === 'Review conversation settings in Nimi')!;
    expect(settings()).toBeTruthy();
    expect(harness.client.conversation.send).not.toHaveBeenCalled();
    await act(async () => settings().click());
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ payload: { intent: { kind: 'open-agent-center', conversationAnchorId: 'anchor-a' } } });
    await act(async () => rejectOpen(new Error('Home unavailable')));
    expect(container.textContent).toContain('Could not open Nimi.');
    await act(async () => settings().click());
    const back = [...container!.querySelectorAll('button')].find(b => b.textContent === 'All partners')!;
    await act(async () => back.click());
    await act(async () => select()); await flush();
    await act(async () => rejectOpen(new Error('Late Home failure')));
    expect(settings()).toBeTruthy();
    expect(container.textContent).not.toContain('Could not open Nimi.');
  });
  it('keeps the author’s changes while an explicitly finished recording is transcribed', async () => {
    const harness = entryHarness();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<AppConversationEntry client={harness.client} hostPort={harness.hostPort} language="en" />));
    await flush();
    await act(async () => container!.querySelector<HTMLButtonElement>('[data-nimi-app-conversation-agent-handle]')!.click());
    await flush();
    const voice = harness.hostPort.voiceInput;
    vi.mocked(voice.start).mockResolvedValue({ status: 'recording' });
    vi.mocked(voice.finish).mockResolvedValue({ status: 'recorded', mimeType: 'audio/webm', bytes: Uint8Array.of(1, 2, 3) });
    let complete!: () => void;
    vi.mocked(harness.client.conversation.transcribeVoice).mockImplementationOnce(() => new Promise(resolve => {
      complete = () => resolve({ text: 'Older speech' });
    }));
    const button = [...container.querySelectorAll('button')].find(b => b.textContent === 'Record voice')!;
    await act(async () => button.click());
    expect(button.textContent).toBe('Stop and transcribe');
    await act(async () => button.click());
    expect(button.disabled).toBe(true);
    const textarea = container.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Keep this');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => complete());
    expect(textarea.value).toBe('Keep this');
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    await act(async () => button.click());
    expect(textarea.value).toBe('Keep this\n转写文本');
    expect(harness.client.conversation.send).not.toHaveBeenCalled();
  });

  it('offers explicit failed-input recovery without replacing a newer draft', async () => {
    const harness = entryHarness(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
    await act(async () => root!.render(<AppConversationEntry client={harness.client} hostPort={harness.hostPort} language="en" />));
    await flush();
    await act(async () => (container!.querySelector(`[data-nimi-app-conversation-agent-handle="${HANDLE_A}"]`) as HTMLButtonElement).click());
    await flush();
    const write = async (text: string) => act(async () => {
      const textarea = container!.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await write('Earlier failed input');
    await act(async () => (container!.querySelector('[data-chat-composer-send]') as HTMLButtonElement).click());
    await flush();
    await act(async () => harness.emit({ type: 'turn-accepted', requestId: null, origin: 'user', sequence: '3', conversationAnchorId: 'anchor-a', turnId: 'turn-2' }));
    await write('Keep this new draft');
    await act(async () => harness.emit({ type: 'turn-failed', sequence: '4', conversationAnchorId: 'anchor-a', turnId: 'turn-2', reasonCode: 'AI_CONTENT_FILTER_BLOCKED', message: null }));
    await flush();
    const recover = () => [...container!.querySelectorAll('button')].find(b => b.textContent === 'Edit the failed input')!;
    expect((container!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Keep this new draft');
    expect(recover().disabled).toBe(true);
    await write(''); await act(async () => recover().click());
    expect((container!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Earlier failed input');
    expect(harness.client.conversation.send).toHaveBeenCalledTimes(1);
  });
  it('uses Kit-owned Chinese copy, requires explicit partner selection, and shows the canonical transcript', async () => {
    const harness = entryHarness();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <AppConversationEntry
          client={harness.client}
          hostPort={harness.hostPort}
          language="zh-CN"
        />,
      );
      await Promise.resolve();
    });
    await flush();

    expect(container.textContent).toContain('选择一位伙伴，接着之前的话题聊，或发一条消息开始。');
    expect(container.querySelector('button[aria-label$="打开对话"]')).toBeTruthy();
    expect(harness.calls.some((call) => call.method === 'open')).toBe(false);

    const select = container.querySelector(`[data-nimi-app-conversation-agent-handle="${HANDLE_A}"]`) as HTMLButtonElement;
    await act(async () => {
      select.click();
    });
    expect(container?.querySelector('[data-canonical-transcript-root="true"]')).toBeTruthy();
    expect(harness.calls.map((call) => call.method).filter((method) => (
      method === 'open' || method === 'subscribe' || method === 'snapshot'
    ))).toEqual(['open', 'subscribe', 'snapshot']);
    expect(container.textContent).toContain('已提交消息');
    expect(container.textContent).toContain('播放语音');
    expect(container.textContent).toContain('添加图片');
    expect(container.textContent).toContain('录制语音');

    const attach = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('添加图片')) as HTMLButtonElement;
    await act(async () => { attach.click(); await Promise.resolve(); });
    await vi.waitFor(() => expect(harness.hostPort.attachments.pickImage).toHaveBeenCalledTimes(1));
    expect(container.textContent).toContain('图片选择器不可用');
    expect(container.textContent).toContain('添加图片');

    const record = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('录制语音')) as HTMLButtonElement;
    await act(async () => { record.click(); await Promise.resolve(); });
    await vi.waitFor(() => expect(harness.hostPort.voiceInput.start).toHaveBeenCalledTimes(1));
    expect(container.textContent).toContain('录音不可用');
    expect(container.textContent).toContain('录制语音');

    const voice = harness.hostPort.voiceInput;
    vi.mocked(voice.start).mockResolvedValueOnce({ status: 'recording' });
    await act(async () => { record.click(); });
    expect(record.textContent).toContain('停止并转写');
    expect(container.textContent).not.toContain('录音不可用');
    await act(async () => {
      vi.mocked(voice.start).mock.calls[1]![0]({
        status: 'unavailable', reasonCode: 'MICROPHONE_UNAVAILABLE', message: '录音设备已断开',
      });
    });
    expect(container.textContent).toContain('录音设备已断开');
    expect(record.textContent).toContain('录制语音');
    expect(voice.finish).not.toHaveBeenCalled();
    expect(harness.client.conversation.transcribeVoice).not.toHaveBeenCalled();

    const back = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '全部伙伴')!;
    await act(async () => { back.click(); });
    expect(container.querySelector('[data-nimi-app-conversation-selector="true"]')).toBeTruthy();
  });

  it.each([
    ['interrupted', 'user_cancel', 'Generation stopped.'],
    ['failed', null, 'Reply incomplete.'],
  ] as const)('labels the %s text without offering the earlier voice', async (status, terminalReason, label) => {
    const harness = entryHarness();
    const read = vi.mocked(harness.client.conversation.snapshot);
    const original = read.getMockImplementation()!;
    read.mockImplementation(async input => {
      const snapshot = await original(input);
      return {
        ...snapshot,
        turns: [...snapshot.turns, { ...snapshot.turns[0]!, turnId: 'turn-2', status, terminalReason }],
        messages: [...snapshot.messages, {
          ...snapshot.messages[0]!, messageId: 'message-2', turnId: 'turn-2', partial: true,
          parts: [{ kind: 'text', text: 'Only the beginning' }],
        }],
      };
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<AppConversationEntry client={harness.client} hostPort={harness.hostPort} language="en" />));
    await flush();
    await act(async () => (container!.querySelector(`[data-nimi-app-conversation-agent-handle="${HANDLE_A}"]`) as HTMLButtonElement).click());
    await flush();
    expect(container.textContent).toContain('Only the beginning');
    expect(container.textContent).toContain(label);
    expect(container.querySelector('[data-nimi-app-conversation-play-voice]')).toBeNull();
    expect(harness.calls.some(call => call.method === 'renderVoice')).toBe(false);
  });

  it('keeps voice mechanics behind render/read and the supplied Host playback port', async () => {
    const harness = entryHarness();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <AppConversationEntry
          client={harness.client}
          hostPort={harness.hostPort}
          language="zh-CN"
        />,
      );
      await Promise.resolve();
    });
    await flush();
    const select = container.querySelector(`[data-nimi-app-conversation-agent-handle="${HANDLE_A}"]`) as HTMLButtonElement;
    await act(async () => { select.click(); await Promise.resolve(); });
    await vi.waitFor(() => expect(container?.textContent).toContain('播放语音'));
    const play = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('播放语音')) as HTMLButtonElement;
    await act(async () => { play.click(); await Promise.resolve(); });
    await vi.waitFor(() => expect(harness.calls.some((call) => call.method === 'play')).toBe(true));
    expect(harness.calls.map((call) => call.method).filter((method) => (
      method === 'renderVoice' || method === 'readArtifact' || method === 'play'
    ))).toEqual(['renderVoice', 'readArtifact', 'play']);
  });

  it('disables submit while recording/transcribing, cancels recording cleanly, and aborts in-flight transcription', async () => {
    const harness = entryHarness();
    vi.mocked(harness.hostPort.voiceInput.start).mockResolvedValue({ status: 'recording' });
    vi.mocked(harness.hostPort.voiceInput.finish).mockResolvedValue({
      status: 'recorded',
      mimeType: 'audio/webm',
      bytes: Uint8Array.from([1, 2, 3]),
    });
    let transcribeSignal: AbortSignal | undefined;
    let resolveTranscribe!: (value: { text: string }) => void;
    vi.mocked(harness.client.conversation.transcribeVoice).mockImplementation(async (_input, options) => {
      transcribeSignal = options?.signal;
      return new Promise<{ text: string }>((resolve) => { resolveTranscribe = resolve; });
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<AppConversationEntry client={harness.client} hostPort={harness.hostPort} language="en" />));
    await flush();
    await act(async () => (container!.querySelector(`[data-nimi-app-conversation-agent-handle="${HANDLE_A}"]`) as HTMLButtonElement).click());
    await flush();

    // Type draft text so Send would normally be enabled
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'draft text');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const sendButton = () => container!.querySelector('[data-chat-composer-send="true"]') as HTMLButtonElement;
    expect(sendButton().disabled).toBe(false);

    // Start recording -> Send becomes disabled and Cancel recording appears
    const findButton = (label: string) => Array.from(container!.querySelectorAll('button')).find((b) => b.textContent?.includes(label));
    await act(async () => { findButton('Record voice')!.click(); await Promise.resolve(); });
    await flush();
    expect(sendButton().disabled).toBe(true);
    const cancelBtn = findButton('Cancel recording');
    expect(cancelBtn).toBeTruthy();

    // Canceling recording discards audio without transcribing and re-enables send
    await act(async () => { cancelBtn!.click(); await Promise.resolve(); });
    await flush();
    expect(harness.hostPort.voiceInput.cancel).toHaveBeenCalled();
    expect(harness.hostPort.voiceInput.finish).not.toHaveBeenCalled();
    expect(harness.client.conversation.transcribeVoice).not.toHaveBeenCalled();
    expect(sendButton().disabled).toBe(false);

    // Start -> Stop -> Cancel during transcription aborts AbortSignal passed to transcribeVoice
    await act(async () => { findButton('Record voice')!.click(); await Promise.resolve(); });
    await flush();
    await act(async () => { findButton('Stop and transcribe')!.click(); await Promise.resolve(); });
    await flush();
    expect(transcribeSignal?.aborted).toBe(false);
    expect(sendButton().disabled).toBe(true);
    await act(async () => { findButton('Cancel recording')!.click(); await Promise.resolve(); });
    await flush();
    expect(transcribeSignal?.aborted).toBe(true);
    resolveTranscribe({ text: 'late transcript' });
    await flush();
    expect(textarea.value).toBe('draft text');

    // Counterexample (M-23): cancelling transcription A then immediately starting B ->
    // A's late settlement must NOT clear B's pending state.
    let resolveA!: (value: { text: string }) => void;
    let resolveB!: (value: { status: 'recording' }) => void;
    vi.mocked(harness.hostPort.voiceInput.start).mockResolvedValueOnce({ status: 'recording' });
    await act(async () => { findButton('Record voice')!.click(); await Promise.resolve(); });
    await flush();
    vi.mocked(harness.client.conversation.transcribeVoice).mockImplementationOnce(
      () => new Promise<{ text: string }>((resolve) => { resolveA = resolve; }),
    );
    await act(async () => { findButton('Stop and transcribe')!.click(); await Promise.resolve(); });
    await flush();
    await act(async () => { findButton('Cancel recording')!.click(); await Promise.resolve(); });
    await flush();
    // Immediately start B (stays pending while waiting for getUserMedia/permission)
    vi.mocked(harness.hostPort.voiceInput.start).mockImplementationOnce(
      () => new Promise<{ status: 'recording' }>((resolve) => { resolveB = resolve; }),
    );
    await act(async () => { findButton('Record voice')!.click(); await Promise.resolve(); });
    await flush();
    expect(sendButton().disabled).toBe(true);
    // Late settlement of A must NOT clear B's pending state!
    resolveA({ text: 'stale A' });
    await flush();
    expect(sendButton().disabled).toBe(true);
    // Settling B transitions cleanly into recording.
    resolveB({ status: 'recording' });
    await flush();
    expect(findButton('Stop and transcribe')).toBeTruthy();
  });
});

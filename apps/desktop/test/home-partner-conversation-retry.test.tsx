import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import type { NimiDisplayRequest, NimiDisplaySelection, NimiLocalAppConversationSnapshot } from '@nimiplatform/sdk/app';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { createNimiError } from '@nimiplatform/sdk/types';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', shortCircuit: true, source: 'export default {};' };
    }
    if (/\.(png|svg|webp|jpg|jpeg)$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    return nextLoad(url, context);
  },
});

async function flushUi(cycles = 6) {
  for (let index = 0; index < cycles; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

type Transcription = { signal?: AbortSignal; finish: (text: string) => void };

async function withHomePartnerConversation(
  t: TestContext,
  transcript: Pick<NimiLocalAppConversationSnapshot, 'messages' | 'turns'>,
  inspect: (view: {
    dom: JSDOM;
    doc: Document;
    sentCalls: Array<Record<string, unknown>>;
    transcriptions: Transcription[];
    changeAccess: () => void;
    switchPartner: () => Promise<void>;
    reopen: () => Promise<void>;
    failNextSend: (reason: unknown) => void;
  }) => Promise<void>,
  displayRequest?: (input: NimiDisplayRequest) => Promise<NimiDisplaySelection>,
) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  class ObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: ObserverStub,
    IntersectionObserver: ObserverStub,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of Object.getOwnPropertyNames(dom.window)) {
    if (/^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in globals)) {
      globals[name] = (dom.window as unknown as Record<string, unknown>)[name];
    }
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => (previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key)));
  }

  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { initI18n, changeLocale } = await import('../src/shell/renderer/i18n/index.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { SystemEntryProviderContext } = await import('../src/shell/renderer/features/system-entry/system-entry-context.js');
  const { HomePartnerConversation } = await import('../src/shell/renderer/features/chat/home-partner-conversation.js');
  await initI18n();
  await changeLocale('en');

  const accountId = 'account-retry-test';
  let localAgentRef = 'local-agent:11111111-1111-4111-8111-111111111111';
  let agentBinding = `agent_binding_${'a'.repeat(43)}`;
  let anchorId = 'anchor-retry-1';
  const store = createAppStore();
  store.setState({
    auth: {
      status: 'authenticated',
      sequence: '1',
      reasonCode: 0,
      accountReasonCode: 0,
      authorizationRevision: 'rev-1',
      user: { id: accountId },
    },
  });

  const storageMap = new Map<string, unknown>();
  const sentCalls: Array<Record<string, unknown>> = [];
  const transcriptions: Transcription[] = [];
  let failSendWith: unknown = null;

  const conversation = {
    transcribeVoice: (_input: unknown, options?: { signal?: AbortSignal }) =>
      new Promise(resolve => transcriptions.push({ signal: options?.signal, finish: text => resolve({ text }) })),
    open: async () => ({ conversationAnchorId: anchorId }),
    subscribe: async () => {
      let release!: () => void;
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              await done;
              return { done: true, value: undefined };
            },
          };
        },
        cancel: async () => {
          release();
        },
      };
    },
    snapshot: async () => ({
      conversationAnchorId: anchorId,
      throughSequence: '1',
      truncatedBefore: false,
      ...transcript,
      actions: [],
      voices: [],
      state: {
        freeContactEnabled: false, maxFollowUpTurns: 8, pendingFollowUp: null,
        textTurnId: transcript.turns.find(turn => turn.status === 'active')?.turnId ?? null,
      },
    }),
    send: async (request: Record<string, unknown>) => {
      sentCalls.push(request);
      if (failSendWith) {
        const error = failSendWith;
        failSendWith = null;
        throw error;
      }
      return { turnId: `turn-${sentCalls.length}` };
    },
    readArtifact: async () => ({ mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }),
  };

  const bindings = {
    app: { commands: {} },
    sdk: {
      withRuntimeProtectedScopes: async <T,>(_scopes: readonly string[], fn: (options: Record<string, unknown>) => Promise<T>) => fn({}),
      machineProduct: () => ({ apps: {} }),
      accountProduct: () => ({
        agents: {
          getAgent: async () => ({
            agent: {
              localAgentRef,
              ownerUserId: accountId,
              runtimeSourceRef: 'source-lin',
              displayName: 'Lin',
              lifecycleStatus: AgentLifecycleStatus.ACTIVE,
            },
          }),
        },
      }),
      resolveDesktopAgentReference: async () => ({
        reference: {
          agentHandle: 'agent.lin',
          agentBinding,
          displayName: 'Lin',
          avatarUrl: null,
          activityAgentRef: 'agent.lin',
        },
      }),
      appProduct: () => ({
        embodiment: { request: displayRequest },
        agents: {
          getIntroduction: async () => ({ introduction: null }),
          listReferences: async () => [{ agentHandle: 'agent.lin', agentBinding }],
        },
        storage: {
          readJson: async (path: string) => {
            if (!storageMap.has(path)) {
              throw createNimiError({
                reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND',
                message: 'not found',
                source: 'runtime',
              });
            }
            return { value: storageMap.get(path) };
          },
          writeJson: async (path: string, value: unknown) => {
            storageMap.set(path, value);
          },
        },
      }),
      conversation: () => conversation,
    },
  } as unknown as DesktopCanonicalRendererBindings;

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const activityValue = {
    hostContext: null,
    homeVisible: true,
    projection: null,
    ai: null,
    refresh: async () => {},
    openAIActivity: async () => {},
    appActivity: {
      pending: { status: 'ready' as const, records: [], error: null, hasMore: false, loadingMore: false },
      recent: { status: 'ready' as const, records: [], error: null, hasMore: false, loadingMore: false },
      busy: {},
      notices: {},
      open: () => {},
      markRead: () => {},
      retry: () => {},
      loadMore: () => {},
    },
  };
  const doc = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);

  let visit = 0;
  const reopen = async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <AppStoreProvider store={store}>
              <DesktopMotionProvider>
                <DesktopRendererBindingProvider bindings={bindings}>
                  <SystemEntryProviderContext.Provider value={activityValue as never}>
                    <HomePartnerConversation key={++visit} target={{ localAgentRef }} />
                  </SystemEntryProviderContext.Provider>
                </DesktopRendererBindingProvider>
              </DesktopMotionProvider>
            </AppStoreProvider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
    });
    await flushUi(12);
  };
  try {
    await reopen();
    await inspect({
      dom, doc, sentCalls, transcriptions, reopen,
      changeAccess: () => store.setState({ auth: { ...store.getState().auth, authorizationRevision: 'rev-2' } }),
      switchPartner: async () => {
        localAgentRef = 'local-agent:22222222-2222-4222-8222-222222222222';
        agentBinding = `agent_binding_${'b'.repeat(43)}`;
        anchorId = 'anchor-retry-2';
        await reopen();
      },
      failNextSend: reason => { failSendWith = reason; },
    });
  } finally {
    queryClient.clear();
    await act(async () => root.unmount());
    dom.window.close();
  }
}

function microphoneControls(t: TestContext, dom: JSDOM) {
  const doc = dom.window.document;
  const tracks: Array<EventTarget & { readyState: string }> = [];
  let stops = 0;
  let finish: 'error' | 'empty' | 'recorded' = 'recorded';
  Object.defineProperty(dom.window.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      async getUserMedia() {
        const track = Object.assign(new dom.window.EventTarget(), {
          readyState: 'live', stop() { stops++; },
        });
        tracks.push(track);
        return Object.assign(new dom.window.EventTarget(), {
          active: true, getAudioTracks: () => [track], getTracks: () => [track],
        });
      },
    },
  });
  class Recorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    onerror?: () => void;
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      if (finish === 'error') this.onerror?.();
      else {
        if (finish === 'recorded') this.ondataavailable?.({ data: new Blob(['audio']) });
        this.onstop?.();
      }
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: Recorder });
  t.after(() => original ? Object.defineProperty(globalThis, 'MediaRecorder', original) : Reflect.deleteProperty(globalThis, 'MediaRecorder'));
  const textarea = () => doc.querySelector('textarea')!;
  const click = async (label: string) => {
    const button = doc.querySelector<HTMLButtonElement>(`[data-chat-composer-voice] button[aria-label="${label}"]`);
    assert.ok(button && !button.disabled, label);
    await act(async () => button.click());
  };
  return {
    tracks,
    get stops() { return stops; },
    get draft() { return textarea().value; },
    type: async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), value);
      textarea().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    }),
    click,
    start: () => click('Record a voice message'),
    finish: () => click('Stop recording and transcribe into draft'),
    failFinish: (mode: 'error' | 'empty') => { finish = mode; },
    unplug: () => {
      const track = tracks.at(-1)!;
      track.readyState = 'ended';
      track.dispatchEvent(new dom.window.Event('ended'));
    },
  };
}

test('the chat shortcut recalls the current app or asks consent before a one-time switch', async t => {
  const calls: NimiDisplayRequest[] = [];
  const selection: NimiDisplaySelection = {
    receivers: ['Window', 'Other', 'Image only'].map((displayName, index) => ({
      receiverRef: 'receiver-' + index, appId: 'test.' + index, displayName, source: 'user_imported',
      formats: index === 2 ? ['image'] : ['vrm', 'vrma'], interactive: index === 0,
    })),
    state: 'idle', currentReceiver: 'receiver-0', receiverRef: 'receiver-1', defaultReceiver: 'receiver-1',
    agentReceiver: '', format: 'vrm', hasMotion: true, requestId: '', quiet: true,
    canPlay: false, replacesOther: false, needsLaunch: false,
  };
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc, switchPartner }) => {
    const open = async () => {
      const button = doc.querySelector<HTMLButtonElement>('[aria-label="Show on desktop"]');
      assert.ok(button);
      act(() => button.click());
      await flushUi(36);
    };
    const choice = (name: string) => {
      const button = [...doc.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
        .find(item => item.textContent?.includes(name));
      assert.ok(button, `${name}: ${doc.querySelector('[role=dialog]')?.textContent}`);
      return button;
    };
    await open();
    assert.ok(choice('Image only').disabled);
    act(() => choice('Other').click());
    await flushUi();
    const confirm = doc.querySelector('[role=dialog]');
    assert.match(confirm?.textContent ?? '', /Lin.*Other/u);
    assert.match(confirm?.textContent ?? '', /VRM \+ VRMA/u);
    assert.deepEqual(calls.filter(call => call.action !== 'list').map(call => call.action), ['prepare']);
    act(() => choice('Change app').click());
    await flushUi();
    act(() => choice('Window').click());
    await flushUi(45);
    assert.equal(doc.querySelector('[role=dialog]'), null);
    assert.equal(calls.find(call => call.action === 'recall')?.receiverRef, 'receiver-0');
    await open();
    act(() => choice('Other').click());
    await flushUi();
    await switchPartner();
    assert.equal(doc.querySelector('[role=dialog]'), null);
    assert.deepEqual(calls.filter(call => call.action !== 'list').map(call => call.action), ['prepare', 'cancel', 'recall', 'prepare', 'cancel']);
  }, async input => {
    calls.push(input);
    if (input.action === 'prepare') return { ...selection, state: 'confirmation', requestId: 'consent' };
    if (input.action === 'cancel') return { ...selection, state: 'cancelled' };
    if (input.action === 'recall') return { ...selection, state: 'recalling' };
    return { ...selection, state: calls.some(call => call.action === 'recall') ? 'visible' : 'idle' };
  });
});

test('Home returns to idle on microphone loss or a failed finish without reopening or transcribing', async t => {
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ dom, doc, transcriptions }) => {
    const mic = microphoneControls(t, dom);
    await mic.type('My draft');
    await mic.start();
    assert.ok(doc.querySelector('[aria-label="Cancel recording"]'));
    const finish = doc.querySelector<HTMLButtonElement>('[aria-label="Stop recording and transcribe into draft"]')!;
    await act(async () => {
      mic.unplug();
      finish.click();
    });
    assert.match(doc.body.textContent!, /Recording stopped unexpectedly/);
    assert.equal(doc.querySelector('[aria-label="Cancel recording"]'), null);
    assert.equal(mic.tracks.length, 1);
    assert.equal(mic.stops, 1);
    await mic.start();
    mic.failFinish('error');
    await mic.finish();
    assert.match(doc.body.textContent!, /Recording stopped unexpectedly/);
    assert.equal(mic.stops, 2);
    assert.equal(mic.tracks.length, 2);
    await mic.start();
    mic.failFinish('empty');
    await mic.finish();
    assert.match(doc.body.textContent!, /Could not read the recording/);
    assert.equal(mic.stops, 3);
    assert.equal(mic.draft, 'My draft');
    assert.equal(transcriptions.length, 0);
  });
});

test('Home cancels the original transcription and protects later edits and recording actions', async t => {
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ dom, doc, transcriptions, sentCalls }) => {
    const mic = microphoneControls(t, dom);
    await mic.type('Typed');
    await mic.start();
    await mic.finish();
    await mic.click('Cancel transcription');
    assert.equal(transcriptions[0]?.signal?.aborted, true);
    await mic.start();
    await mic.finish();
    await act(async () => transcriptions[0]!.finish('Cancelled'));
    assert.ok(doc.querySelector('[aria-label="Cancel transcription"]'));
    assert.equal(mic.draft, 'Typed');
    await mic.type('New edit');
    await act(async () => transcriptions[1]!.finish('Older result'));
    assert.equal(mic.draft, 'New edit');
    await mic.start();
    await mic.finish();
    await act(async () => transcriptions[2]!.finish('Keep this'));
    assert.equal(mic.draft, 'New edit\nKeep this');
    assert.equal(sentCalls.length, 0);
    assert.equal(mic.stops, 3);
  });
});

test('Home retires transcription on authorization change and partner switch', async t => {
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ dom, transcriptions, changeAccess, switchPartner }) => {
    const mic = microphoneControls(t, dom);
    await mic.start();
    await mic.finish();
    await act(async () => changeAccess());
    await flushUi();
    assert.equal(transcriptions[0]?.signal?.aborted, true);
    await mic.start();
    await mic.finish();
    await switchPartner();
    assert.equal(transcriptions[1]?.signal?.aborted, true);
    await mic.type('Other conversation');
    await act(async () => {
      transcriptions[0]!.finish('Previous account');
      transcriptions[1]!.finish('Previous partner');
    });
    assert.equal(mic.draft, 'Other conversation');
    assert.equal(mic.tracks.length, 2);
  });
});

test('Home keeps the original request across restart when busy is only diagnostic or the outcome is uncertain', async t => {
  for (const failure of [
    new Error('AGENT_BUSY: transport ended before admission was confirmed'),
    createNimiError({ reasonCode: 'AGENT_BUSY', source: 'runtime',
      interruption: { cause: 'runtime-restart', resubmitDisposition: 'outcome-uncertain' } }),
  ]) {
    await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc, dom, sentCalls, failNextSend, reopen }) => {
      const field = doc.querySelector('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Keep my request');
        field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      failNextSend(failure);
      await act(async () => doc.querySelector<HTMLButtonElement>('[data-chat-composer-send]')!.click());
      await flushUi();
      assert.equal(sentCalls.length, 1);
      assert.ok(!doc.querySelector('[data-testid="home-partner-retry"]'), 'uncertain sends must not offer a fresh request');
      await reopen();
      const click = async (label: string) => {
        const button = [...doc.querySelectorAll('button')].find(item => item.textContent === label);
        assert.ok(button, label);
        await act(async () => button.click());
        await flushUi();
      };
      await click('Check status');
      assert.equal(sentCalls.length, 1);
      await click('Details');
      await click('Continue last send');
      assert.equal(sentCalls.length, 2);
      assert.deepEqual(sentCalls[1], sentCalls[0]);
    });
  }
});

test('resolving a lost receipt never resends from the draft or drops a later edit', async t => {
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc, dom, sentCalls, failNextSend, reopen }) => {
    const field = () => doc.querySelector('textarea')!;
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), value);
        field().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    };
    const loseReceipt = async () => {
      await type('Submitted text');
      failNextSend(new Error('Disconnected'));
      await act(async () => doc.querySelector<HTMLButtonElement>('[data-chat-composer-send]')!.click());
      await flushUi();
    };
    const click = async (label: string) => {
      const button = [...doc.querySelectorAll('button')].find(item => item.textContent === label);
      assert.ok(button, label);
      await act(async () => button.click());
      await flushUi();
    };
    await loseReceipt();
    await click('Details');
    await click('Continue last send');
    assert.deepEqual(sentCalls[1], sentCalls[0]);
    assert.equal(field().value, '');
    await loseReceipt();
    await type('Later edit');
    await click('Details');
    await click('Return text to the input box');
    assert.equal(field().value, 'Later edit\n\nSubmitted text');
    await reopen();
    assert.equal(field().value, 'Later edit\n\nSubmitted text');
    assert.equal(sentCalls.length, 3);
  });
});

test('HomePartnerConversation binds manual retry to the exact failed send payload and clears it on unrelated actions', async (t) => {
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ dom, doc, sentCalls, failNextSend }) => {
    const textarea = doc.querySelector('textarea')!;
    assert.ok(textarea, 'expected partner conversation composer textarea');
    const typeText = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
        textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    };
    const sendButton = () => doc.querySelector<HTMLButtonElement>('[data-chat-composer-send="true"]')!;

    // 1. Failed send (AGENT_BUSY) captures payload and renders explicit Retry button.
    await typeText('First message to retry');
    await flushUi(3);
    assert.equal(sendButton().disabled, false, `send button disabled; alerts=${[...doc.querySelectorAll('[role="alert"]')].map((n) => n.textContent).join(' | ')}; body=${doc.body.textContent}`);
    failNextSend(createNimiError({ reasonCode: 'AGENT_BUSY', message: 'busy', source: 'runtime' }));
    await act(async () => sendButton().click());
    await flushUi();
    assert.equal(sentCalls.length, 1);
    const retryBtn = doc.querySelector<HTMLButtonElement>('[data-testid="home-partner-retry"]');
    assert.ok(retryBtn, 'AGENT_BUSY send failure should render manual retry button');

    // 2. Clicking Retry replays the exact captured failed submission payload.
    await act(async () => retryBtn.click());
    await flushUi();
    assert.equal(sentCalls.length, 2);
    assert.deepEqual(sentCalls[1]?.parts, [{ kind: 'text', text: 'First message to retry' }]);
    assert.equal(doc.querySelector('[data-testid="home-partner-retry"]'), null);

    // 3. Another failed send -> editing draft clears lastFailedSend immediately so stale retry disappears.
    await typeText('Second failed message');
    failNextSend(createNimiError({ reasonCode: 'agent-busy', message: 'busy again', source: 'runtime' }));
    await act(async () => sendButton().click());
    await flushUi();
    assert.ok(doc.querySelector('[data-testid="home-partner-retry"]'));

    await typeText('Completely different message');
    await flushUi(3);
    assert.equal(
      doc.querySelector('[data-testid="home-partner-retry"]'),
      null,
      'editing draft must clear lastFailedSend so retry cannot replay a stale submission',
    );
  });
});

const turn = (turnId: string, status: NimiLocalAppConversationSnapshot['turns'][number]['status'], terminalReason: string | null = null) => ({
  turnId, status, terminalReason, inputTurnId: turnId, origin: 'user' as const, phase: null,
  requestId: null, retryOfTurnId: null, canRegenerate: false, message: null, reasonCode: null,
});
const text = (id: string, value: string, partial = true) => ({
  turnId: id, messageId: id, partial, role: 'assistant' as const, quote: null,
  parts: [{ kind: 'text' as const, text: value }],
});

test('Home restores a reader in history but keeps following the latest reply across partner settings', async t => {
  await withHomePartnerConversation(t, {
    turns: [turn('old', 'completed', 'stop')], messages: [text('old', 'Earlier reply', false)],
  }, async ({ doc, dom, reopen }) => {
    const restored: string[] = [];
    dom.window.HTMLElement.prototype.scrollIntoView = function () {
      if (this.dataset.canonicalMessageId) restored.push(this.dataset.canonicalMessageId);
    };
    const move = async (top: number) => {
      const root = doc.querySelector<HTMLElement>('[data-canonical-transcript-root]')!;
      const row = doc.querySelector<HTMLElement>('[data-canonical-message-id="old"]')!;
      Object.defineProperties(root, { scrollHeight: { value: 1800 }, clientHeight: { value: 400 } });
      root.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 700, 400);
      row.getBoundingClientRect = () => new dom.window.DOMRect(0, -10, 700, 120);
      await act(async () => {
        root.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: top < 1400 ? -120 : 120, bubbles: true }));
        root.scrollTop = top;
        root.dispatchEvent(new dom.window.Event('scroll'));
        root.dispatchEvent(new dom.window.Event('scroll'));
      });
    };
    await move(300);
    await reopen();
    assert.ok(restored.includes('old'), 'keep a deliberate reading position');
    restored.length = 0;
    await move(1400);
    await reopen();
    assert.deepEqual(restored, [], 'a pinned viewport must not restore the old top row');
  });
});

test('Home returns to live messages on an admitted send even before the stream projects the outgoing row', async t => {
  await withHomePartnerConversation(t, {
    turns: [turn('old', 'completed', 'stop')], messages: [text('old', 'Earlier reply', false)],
  }, async ({ doc, dom, failNextSend, sentCalls }) => {
    const scroll = doc.querySelector<HTMLElement>('[data-canonical-transcript-root]')!;
    const field = doc.querySelector('textarea')!;
    Object.defineProperties(scroll, { scrollHeight: { value: 1800 }, clientHeight: { value: 400 } });
    scroll.scrollTop = 220;
    await act(async () => {
      scroll.dispatchEvent(new dom.window.WheelEvent('wheel', { deltaY: -300, bubbles: true }));
      scroll.dispatchEvent(new dom.window.Event('scroll'));
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'New question');
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    failNextSend(createNimiError({ reasonCode: 'AGENT_BUSY', message: 'busy', source: 'runtime' }));
    await act(async () => doc.querySelector<HTMLButtonElement>('[data-chat-composer-send="true"]')!.click());
    await flushUi();
    assert.equal(scroll.scrollTop, 220, 'rejected sends keep the reading position');
    await act(async () => doc.querySelector<HTMLButtonElement>('[data-testid="home-partner-retry"]')!.click());
    await flushUi();
    assert.equal(sentCalls.length, 2);
    assert.ok(scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight, 'the admitted turn resumes tail follow');
  });
});

test('Home shows an interrupted prefix separately from its status and leaves ongoing and complete replies unmarked', async t => {
  await withHomePartnerConversation(t, {
    turns: [
      turn('empty', 'interrupted', 'user_cancel'), turn('prefix', 'interrupted', 'user_cancel'),
      turn('failed', 'failed'), turn('complete', 'completed', 'stop'), turn('active', 'active'),
    ],
    messages: [text('prefix', 'Along the shore'), text('failed', 'Failed prefix'),
      text('complete', 'Generation stopped.', false), text('active', 'Still writing')],
  }, async ({ doc, sentCalls }) => {
    const row = (id: string) => {
      const node = doc.querySelector(`[data-canonical-message-id="${id}"]`);
      assert.ok(node, `missing message ${id}`);
      return node;
    };
    const content = (id: string) => row(id).querySelector('[data-canonical-message-content]')?.textContent;
    const status = (id: string) => row(id).querySelector('[role="status"]')?.textContent;
    assert.equal(content('prefix'), 'Along the shore');
    assert.equal(status('prefix'), 'Generation stopped.');
    assert.equal(row('prefix').querySelector<HTMLButtonElement>('[data-message-toolbar] button')?.disabled, true);
    assert.equal(row('canonical-turn:empty').textContent, 'Generation stopped.');
    assert.equal(row('canonical-turn:empty').querySelector('[data-message-toolbar]'), null);
    assert.equal(content('failed'), 'Failed prefix');
    assert.equal(status('failed'), 'The reply did not complete.');
    assert.equal(content('complete'), 'Generation stopped.');
    assert.equal(status('complete'), undefined);
    assert.equal(content('active'), 'Still writing');
    assert.equal(status('active'), undefined);
    const { changeLocale } = await import('../src/shell/renderer/i18n/index.js');
    await act(async () => changeLocale('zh'));
    assert.equal(status('prefix'), '已停止生成。');
    assert.equal(status('failed'), '回复未完成。');
    assert.equal(content('prefix'), 'Along the shore');
    assert.equal(content('complete'), 'Generation stopped.');
    assert.equal(sentCalls.length, 0);
  });
});

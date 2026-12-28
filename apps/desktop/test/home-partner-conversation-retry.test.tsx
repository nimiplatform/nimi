import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import type { NimiDisplayRequest, NimiDisplaySelection, NimiLocalAppConversationSnapshot } from '@nimiplatform/sdk/app';
import { AgentLifecycleStatus } from '@nimiplatform/sdk/runtime/wire-types';
import { createNimiError } from '@nimiplatform/sdk/types';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { AppStoreApi } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';
import type { DesktopAppsEntry } from '../src/shell/renderer/features/apps/apps-panel-projection.js';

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
type SendGates = { save?: () => Promise<void>; receipt?: () => Promise<void> };

async function withHomePartnerConversation(
  t: TestContext,
  transcript: Pick<NimiLocalAppConversationSnapshot, 'messages' | 'turns'> & Partial<Pick<NimiLocalAppConversationSnapshot, 'voices'>>,
  inspect: (view: {
    dom: JSDOM;
    doc: Document;
    sentCalls: Array<Record<string, unknown>>;
    gates: SendGates;
    transcriptions: Transcription[];
    changeAccess: () => void;
    switchPartner: () => Promise<void>;
    showApps: (entries: DesktopAppsEntry[]) => Promise<void>;
    reopen: (view?: React.ReactElement, prefill?: string) => Promise<void>;
    store: AppStoreApi;
    storageMap: Map<string, unknown>;
    voiceReads: string[];
    voiceRenders: string[];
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
    DOMRect: dom.window.DOMRect,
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
  const gates: SendGates = {};
  const transcriptions: Transcription[] = [];
  const voiceReads: string[] = [];
  const voiceRenders: string[] = [];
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
      voices: transcript.voices ?? [],
      state: {
        freeContactEnabled: false, maxFollowUpTurns: 8, pendingFollowUp: null,
        textTurnId: transcript.turns.find(turn => turn.status === 'active')?.turnId ?? null,
      },
    }),
    send: async (request: Record<string, unknown>) => {
      sentCalls.push(request);
      if (gates.receipt) await gates.receipt();
      if (failSendWith) {
        const error = failSendWith;
        failSendWith = null;
        throw error;
      }
      return { turnId: `turn-${sentCalls.length}` };
    },
    readArtifact: async ({ artifactId }: { artifactId: string }) => {
      voiceReads.push(artifactId);
      return { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) };
    },
    renderVoice: async ({ messageId }: { messageId: string }) => {
      voiceRenders.push(messageId);
      return { status: 'unavailable', message: 'VOICE_PRESET_TARGET_CHANGED' };
    },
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
          writeJson: async (path: string, value: { submission?: unknown }) => {
            if (gates.save && value.submission) await gates.save();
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
  const reopen = async (view?: React.ReactElement, prefill?: string) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <AppStoreProvider store={store}>
              <DesktopMotionProvider>
                <DesktopRendererBindingProvider bindings={bindings}>
                  <SystemEntryProviderContext.Provider value={activityValue as never}>
                    {view ?? <HomePartnerConversation key={++visit} target={{
                      localAgentRef, draft: prefill ? { text: prefill, source: 'home_omni' } : undefined,
                    }} />}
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
      dom, doc, sentCalls, gates, transcriptions, reopen, store, storageMap, voiceReads, voiceRenders,
      showApps: async entries => {
        act(() => { queryClient.setQueryData(['desktop', 'apps-overview'], { status: 'loaded', entries }); });
        await flushUi();
      },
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

function displaySelection(): NimiDisplaySelection {
  return {
    receivers: ['Window', 'Other', 'Image only'].map((displayName, index) => ({
      receiverRef: 'receiver-' + index, appId: 'test.' + index, displayName, source: 'user_imported',
      formats: index === 2 ? ['image'] : ['vrm', 'vrma'], interactive: index === 0,
    })),
    state: 'idle', currentReceiver: 'receiver-0', receiverRef: 'receiver-1', defaultReceiver: 'receiver-1',
    agentReceiver: '', format: 'vrm', hasMotion: true, requestId: '', quiet: true,
    canPlay: false, replacesOther: false, needsLaunch: false,
  };
}

function displayShortcut(doc: Document) {
  const open = async () => {
    const button = doc.querySelector<HTMLButtonElement>('[aria-label="Show on desktop"]');
    assert.ok(button);
    act(() => button.click());
    await flushUi(36);
  };
  const choice = (name: string) => {
    const button = [...doc.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find(item => item.textContent?.includes(name) || item.getAttribute('aria-label') === name);
    assert.ok(button, `${name}: ${doc.querySelector('[role=dialog]')?.textContent}`);
    return button;
  };
  return { open, choice };
}

test('the chat shortcut recalls the current app or asks consent before a one-time switch', async t => {
  const calls: NimiDisplayRequest[] = [];
  const selection = displaySelection();
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc, switchPartner }) => {
    const { open, choice } = displayShortcut(doc);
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

test('a window hidden during handoff can be recalled without a timeout or a second transfer', async t => {
  const selection = displaySelection();
  const calls: NimiDisplayRequest[] = [];
  let activated = false;
  let visible = false;
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc }) => {
    const { open, choice } = displayShortcut(doc);
    await open();
    act(() => choice('Other').click());
    await flushUi();
    act(() => choice('Show on desktop').click());
    await flushUi(95);
    assert.match(choice('Other').textContent!, /Window hidden.*Bring to front/);
    assert.equal(choice('Other').disabled, false);
    assert.equal(doc.querySelector('[role=dialog] [role=alert]'), null);
    act(() => choice('Other').click());
    await flushUi(35);
    assert.equal(doc.querySelector('[role=dialog]'), null);
    assert.deepEqual(calls.filter(c => !['list', 'status'].includes(c.action)).map(c => c.action),
      ['prepare', 'confirm', 'recall']);
    assert.equal(calls.find(c => c.action === 'recall')?.receiverRef, 'receiver-1');
  }, async input => {
    calls.push(input);
    if (input.action === 'prepare') return { ...selection, state: 'confirmation', requestId: 'opening' };
    if (input.action === 'confirm') return { ...selection, state: 'pending', requestId: 'opening' };
    if (input.action === 'status') activated = true;
    if (input.action === 'recall') visible = true;
    return {
      ...selection, currentReceiver: activated ? 'receiver-1' : 'receiver-0',
      state: input.action === 'status' ? 'active' : visible ? 'visible' : 'idle',
    };
  });
});

test('a hide that supersedes recall leaves the window available without an error or a second recall', async t => {
  const selection = displaySelection();
  const calls: NimiDisplayRequest[] = [];
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc }) => {
    const { open, choice } = displayShortcut(doc);
    await open();
    act(() => choice('Window hidden').click());
    await flushUi(42);
    assert.equal(choice('Window hidden').disabled, false);
    assert.equal(doc.querySelector('[role=dialog] [role=alert]'), null);
    assert.deepEqual(calls.filter(c => c.action !== 'list').map(c => c.action), ['recall']);
  }, async input => {
    calls.push(input);
    return { ...selection, state: input.action === 'recall' ? 'recalling' : 'idle' };
  });
});

test('Appearance can clear incompatible preferences without switching the one-time display', async t => {
  const initial = displaySelection();
  let selection: NimiDisplaySelection = {
    ...initial, state: 'visible', agentReceiver: 'receiver-2', receiverRef: 'receiver-2',
    receivers: initial.receivers.map(r => r.receiverRef === 'receiver-1' ? { ...r, formats: ['vrm'] } : r),
  };
  const changes: NimiDisplayRequest[] = [];
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc, reopen }) => {
    const { open, choice } = displayShortcut(doc);
    await open();
    assert.ok(choice('Image only').disabled);
    assert.ok(choice('Other').disabled);
    act(() => choice('Cancel').click());
    const [{ PartnerDisplay }, { sessionFor, TEST_AGENT_HANDLE }] = await Promise.all([
      import('../src/shell/renderer/features/agents/partner-display.js'),
      import('../../../kit/features/agent-center/test/session-fixture.js'),
    ]);
    const session = await sessionFor();
    t.after(() => session.dispose());
    await reopen(<PartnerDisplay handle={TEST_AGENT_HANDLE} name="Lin" session={session} />);
    const button = (label: string) => {
      const control = Array.from(doc.querySelectorAll('button')).find(el => el.textContent?.includes(label));
      assert.ok(control, label);
      return control;
    };
    for (const [name, clear, blocked] of [
      ['Image only', 'Use the computer default', 'Set as default on this computer'],
      ['Other', 'Remove computer default', 'Pin for Lin'],
    ] as const) {
      assert.equal(button('Window').getAttribute('aria-pressed'), 'true');
      const card = button(name);
      assert.match(card.textContent!, /Cannot display this appearance/);
      assert.equal(card.disabled, false, name);
      act(() => card.click());
      assert.equal(card.getAttribute('aria-pressed'), 'true');
      assert.ok(button('Switch app').disabled && button(blocked).disabled);
      act(() => button(clear).click());
      await flushUi();
      assert.ok(button(name).disabled);
    }
    assert.deepEqual(changes, ['override', 'default'].map(action => ({
      action, agentHandle: TEST_AGENT_HANDLE, receiverRef: '',
    })));
  }, async input => {
    if (input.action !== 'list') changes.push(input);
    if (input.action === 'override') selection = { ...selection, agentReceiver: '', receiverRef: selection.defaultReceiver };
    if (input.action === 'default') selection = { ...selection, defaultReceiver: '', receiverRef: '' };
    return selection;
  });
});

test('closing and reopening the shortcut cancels only the late first confirmation', async t => {
  const selection = { ...displaySelection(), currentReceiver: '' };
  const first = Promise.withResolvers<void>();
  const calls: NimiDisplayRequest[] = [];
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc }) => {
    const { open, choice } = displayShortcut(doc);
    await open();
    act(() => choice('Window').click());
    await flushUi();
    assert.match(doc.querySelector('[role=dialog]')!.textContent!, /Opening Window/);
    act(() => choice('Cancel').click());
    await open();
    act(() => choice('Other').click());
    await flushUi();
    assert.match(doc.querySelector('[role=dialog]')!.textContent!, /Show Lin in Other/);
    first.resolve();
    await flushUi();
    assert.match(doc.querySelector('[role=dialog]')!.textContent!, /Show Lin in Other/);
    act(() => choice('Show on desktop').click());
    await flushUi();
    assert.equal(doc.querySelector('[role=dialog]'), null);
    assert.deepEqual(calls.map(c => [c.action, c.receiverRef ?? c.requestId]), [
      ['prepare', 'receiver-0'], ['prepare', 'receiver-1'], ['cancel', 'request-0'], ['confirm', 'request-1'],
    ]);
  }, async input => {
    if (input.action === 'list') return selection;
    calls.push(input);
    if (input.action === 'prepare') {
      const delayed = input.receiverRef === 'receiver-0';
      if (delayed) await first.promise;
      return { ...selection, state: 'confirmation', receiverRef: input.receiverRef!, requestId: delayed ? 'request-0' : 'request-1' };
    }
    return { ...selection, state: input.action === 'cancel' ? 'cancelled' : 'visible' };
  });
});

test('the only compatible development app is visible without saving or choosing it', async t => {
  const app = { displayName: 'Studio', appId: 'example.studio', interactive: false };
  const installed = { ...app, source: 'user_imported', formats: ['vrm'], receiverRef: 'installed' };
  const development = { ...app, source: 'local_development', formats: ['vrm', 'vrma'], receiverRef: 'source' };
  const selection = { ...displaySelection(), currentReceiver: '', receiverRef: '', defaultReceiver: '',
    receivers: [installed, development] };
  const changes: NimiDisplayRequest[] = [];
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc }) => {
    const { open, choice } = displayShortcut(doc);
    await open();
    assert.ok(choice('Local import').disabled);
    assert.equal(choice('Display only').disabled, false);
    assert.doesNotMatch(doc.querySelector('[role=dialog]')!.textContent!, /Hide development apps/);
    assert.equal(changes.length, 0);
    act(() => choice('Display only').click());
    await flushUi();
    assert.deepEqual(changes.map(c => [c.action, c.receiverRef]), [['prepare', 'source']]);
  }, async input => {
    if (input.action !== 'list') changes.push(input);
    if (input.action === 'prepare') return { ...selection, state: 'confirmation', receiverRef: 'source', requestId: 'pending' };
    return selection;
  });
});

test('the shortcut explains a missing effective default without offering to clear settings', async t => {
  let selection = { ...displaySelection(), currentReceiver: '', defaultReceiver: 'gone', receiverRef: 'gone' };
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc }) => {
    const { open, choice } = displayShortcut(doc);
    const dialog = () => doc.querySelector('[role=dialog]')?.textContent ?? '';
    await open();
    assert.match(dialog(), /The default app is unavailable/);
    assert.doesNotMatch(dialog(), /Remove computer default/);
    selection = { ...selection, agentReceiver: 'receiver-0', receiverRef: 'receiver-0' };
    act(() => choice('Refresh apps').click());
    await flushUi();
    assert.match(dialog(), /Pinned for Lin/);
    assert.doesNotMatch(dialog(), /The default app is unavailable/);
    selection = { ...selection, agentReceiver: '', receiverRef: 'gone', currentReceiver: 'receiver-0' };
    act(() => choice('Refresh apps').click());
    await flushUi();
    assert.ok(choice('Bring to front'));
    assert.doesNotMatch(dialog(), /The default app is unavailable/);
  }, async input => {
    assert.equal(input.action, 'list');
    return selection;
  });
});

test('only matching development artwork is shared across registrations of one project', async t => {
  const app = { appId: 'example.viewer', displayName: 'Viewer' };
  const selection: NimiDisplaySelection = {
    ...displaySelection(), currentReceiver: '', defaultReceiver: '', receiverRef: '',
    receivers: ['abcd0123', 'efgh4567'].map(id => ({ ...app, source: 'local_development', receiverRef: 'dev-' + id,
      interactive: true, formats: ['vrm', 'vrma'] })),
  };
  const iconUrl = 'data:image/png;base64,dmlld2Vy';
  const project = { ...app, canonicalProjectRoot: '/viewer', shell: 'electron' as const, sourceGeneration: 1,
    declarationGeneration: 1, registeredAtUnixMs: 1, updatedAtUnixMs: 1, capabilityContractRefs: [], appAccess: [] };
  const row = (selector: string): DesktopAppsEntry => ({
    identity: { ...app, sourceClass: 'local_development', entryKey: selector, updatedAtUnixMs: 1 },
    localDevelopment: { ...project, selector }, iconUrl, catalogTarget: null, committedRelease: null,
    packageJob: null, run: null, aiConfigSummary: null, summary: null,
  });
  const one = row('one'), two = row('two');
  const installed = { ...one, identity: { ...one.identity, entryKey: 'release', sourceClass: 'user_imported' as const },
    localDevelopment: null, iconUrl: 'data:image/png;base64,b3RoZXI=' };
  const requests: NimiDisplayRequest[] = [];
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc, showApps }) => {
    const { open, choice } = displayShortcut(doc);
    await showApps([one, two, installed]);
    await open();
    const image = (ref: string) => choice(ref).querySelector('img')?.getAttribute('src');
    assert.equal(image('abcd0123'), iconUrl);
    assert.equal(image('efgh4567'), iconUrl);
    for (const differing of [
      { ...two, iconUrl: installed.iconUrl }, { ...two, iconUrl: null },
      ...[{ canonicalProjectRoot: '/other' }, { sourceGeneration: 2 }, { declarationGeneration: 2 }]
        .map(change => ({ ...two, localDevelopment: { ...two.localDevelopment!, ...change } })),
    ]) {
      await showApps([one, differing, installed]);
      assert.equal(image('abcd0123'), undefined);
      assert.equal(image('efgh4567'), undefined);
    }
    await showApps([installed]);
    assert.equal(image('abcd0123'), undefined);
    await showApps([one, two]);
    assert.equal(image('efgh4567'), iconUrl);
    act(() => choice('efgh4567').click());
    await flushUi();
    assert.deepEqual(requests.map(c => [c.action, c.receiverRef]), [['prepare', 'dev-efgh4567']]);
  }, async input => {
    if (input.action !== 'list') requests.push(input);
    if (input.action === 'prepare') return { ...selection, state: 'confirmation', receiverRef: input.receiverRef!, requestId: 'pending' };
    return selection;
  });
});

test('a failed switch identifies both development registrations and retries only the chosen one', async t => {
  const app = { displayName: 'Viewer', appId: 'example.viewer', formats: ['glb', 'self'], interactive: true };
  const current = { ...app, source: 'local_development', receiverRef: 'src_private_first_abcd0123' };
  const other = { ...app, source: 'local_development', receiverRef: 'src_private_second_efgh4567' };
  const installed = { ...app, source: 'user_imported', receiverRef: 'src_private_release' };
  let selection: NimiDisplaySelection = {
    receivers: [installed, current, other], currentReceiver: current.receiverRef,
    state: 'visible', receiverRef: installed.receiverRef, defaultReceiver: installed.receiverRef,
    agentReceiver: '', format: 'glb', hasMotion: false, requestId: '', quiet: true,
    canPlay: false, replacesOther: false, needsLaunch: false,
  };
  const calls: NimiDisplayRequest[] = [];
  const launch = Promise.withResolvers<void>();
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ doc }) => {
    const dialog = () => doc.querySelector('[role=dialog]')?.textContent ?? '';
    const button = (name: string) => [...doc.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
      .find(el => el.textContent?.includes(name) || el.getAttribute('aria-label')?.includes(name));
    const click = async (name: string) => {
      const target = button(name);
      assert.ok(target && !target.disabled, name + ' / ' + dialog());
      act(() => target.click());
      await flushUi();
    };
    act(() => doc.querySelector<HTMLButtonElement>('[aria-label="Show on desktop"]')!.click());
    await flushUi(36);
    await click('Development (');
    await click('efgh4567');
    assert.match(dialog(), /Viewer · efgh4567/);
    assert.match(dialog(), /Viewer · abcd0123 · Development/);
    await click('Show on desktop');
    assert.match(dialog(), /Opening Viewer · efgh4567 · Development/);
    launch.resolve();
    await flushUi();
    assert.ok(button('Hide development apps'));
    assert.match(doc.querySelector('[role=dialog] [role=alert]')?.textContent ?? '', /Viewer · efgh4567 · Development/);
    assert.match(dialog(), /App Center.*same port/);
    assert.doesNotMatch(dialog(), /src_private|private error/);
    await click('Retry Viewer · efgh4567');
    assert.deepEqual(calls.filter(c => c.action === 'prepare').map(c => c.receiverRef), [other.receiverRef, other.receiverRef]);
    assert.equal(calls.filter(c => c.action === 'confirm').length, 1);
    await click('Change app');
    assert.ok(button('efgh4567'));

    // The same name on another registration cannot inherit a retry.
    await click('efgh4567');
    selection = { ...selection, receivers: [installed, current] };
    await click('Show on desktop');
    assert.match(dialog(), /Viewer · efgh4567 · Development/);
    assert.equal(button('Retry'), undefined);
    assert.doesNotMatch(dialog(), /same port|private error/);
    selection = { ...selection, receivers: [installed], currentReceiver: '', format: 'self' };
    await click('Refresh apps');
    await click('Local import');
    assert.equal(dialog().match(/Viewer/g)?.length, 1);
    assert.match(dialog(), /Local import/);
    assert.doesNotMatch(dialog(), /src_private|abcd0123|efgh4567/);
    await click('Change app');
    assert.ok(calls.every(c => ['prepare', 'confirm', 'cancel'].includes(c.action)));
    await click('Cancel');
    assert.equal(doc.querySelector('[role=dialog]'), null);
  }, async input => {
    if (input.action === 'list') return selection;
    calls.push(input);
    if (input.action === 'prepare') return { ...selection, state: 'confirmation', receiverRef: input.receiverRef!, requestId: 'consent-' + calls.length };
    if (input.action === 'confirm') {
      await launch.promise;
      if (calls.filter(c => c.action === 'confirm').length === 1) {
        throw Object.assign(Error('private error'), { reasonCode: 'local-app-owner-unavailable' });
      }
      throw Error('private error');
    }
    return { ...selection, state: 'cancelled' };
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

for (const phase of ['save', 'receipt'] as const) {
  test('Home keeps recovery actions out of an in-flight ' + phase, async t => {
    const turns: Array<NimiLocalAppConversationSnapshot['turns'][number]> = [];
    await withHomePartnerConversation(t, { messages: [], turns }, async ({ dom, doc, sentCalls, gates, reopen }) => {
      let fail!: (error: Error) => void;
      const pending = new Promise<void>((_, reject) => { fail = reject; });
      const blocked = t.mock.fn(() => pending);
      gates[phase] = blocked;
      const button = (name: string) => [...doc.querySelectorAll('button')].find(b => b.textContent === name);
      const type = async (value: string) => act(async () => {
        const field = doc.querySelector('textarea')!;
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await type('你好');
      await act(async () => doc.querySelector<HTMLButtonElement>('[data-chat-composer-send]')!.click());
      assert.equal(blocked.mock.callCount(), 1);
      await type('');
      await type('你好');
      const actions = ['Check status', 'Details', 'Continue last send', 'Return text to the input box'];
      const offered = actions.filter(button);
      if (button('Details')) {
        await act(async () => button('Details')!.click());
        await act(async () => button('Continue last send')!.click());
      }
      delete gates[phase];
      await act(async () => fail(new Error(phase === 'save' ? 'Disk full' : 'Disconnected')));
      await flushUi();
      assert.equal(sentCalls.length, phase === 'save' ? 0 : 1);
      assert.deepEqual(offered, []);
      assert.equal(doc.querySelector('textarea')!.value, '你好');
      if (phase === 'save') {
        assert.equal(button('Check status'), undefined);
        return;
      }
      assert.ok(button('Check status'));
      await reopen();
      turns.push({ ...turn('accepted', 'completed', 'stop'), requestId: sentCalls[0]!.requestId as string });
      await act(async () => button('Check status')!.click());
      await flushUi();
      assert.equal(button('Check status'), undefined);
      assert.equal(sentCalls.length, 1);
      await reopen();
      assert.equal(doc.querySelector('textarea')!.value, '你好');
    });
  });
}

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

test('Home replays only a saved voice and links model changes to the original partner voice settings', async t => {
  const saved = { voiceId: 'voice', turnId: 'saved', messageId: 'saved', state: 'ready' as const, artifactId: 'recording', reasonCode: null, message: null };
  await withHomePartnerConversation(t, {
    turns: [turn('saved', 'completed'), turn('missing', 'completed'), turn('fresh', 'completed')],
    messages: [text('saved', 'Saved', false), text('missing', 'No file', false), text('fresh', 'Read aloud', false)],
    voices: [saved, { ...saved, voiceId: 'incomplete', turnId: 'missing', messageId: 'missing', artifactId: null }],
  }, async ({ doc, store, voiceReads, voiceRenders }) => {
    const row = (id: string) => doc.querySelector('[data-canonical-message-id="' + id + '"]')!;
    const replay = (id: string) => [...row(id).querySelectorAll('button')].find(el => el.textContent?.trim() === 'Play voice');
    assert.equal(replay('missing'), undefined);
    await act(async () => replay('saved')!.click());
    assert.deepEqual(voiceReads, ['recording']);
    assert.deepEqual(voiceRenders, []);
    assert.equal(row('saved').querySelectorAll('[data-canonical-message-player]').length, 1);
    await act(async () => row('fresh').querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    await flushUi();
    const read = [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('Read aloud'));
    assert.ok(read);
    await act(async () => read.click());
    assert.deepEqual(voiceRenders, ['fresh']);
    assert.match(row('fresh').textContent!, /speech model changed/);
    const settings = [...row('fresh').querySelectorAll('button')].find(el => el.textContent === 'Voice settings');
    assert.ok(settings);
    await act(async () => settings.click());
    assert.deepEqual(store.navigation.getSnapshot().current.destination.partner, {
      localAgentRef: 'local-agent:11111111-1111-4111-8111-111111111111', settingsSection: 'appearance',
    });
  });
});

test('Home uses only selected committed messages and the original partner in a private, unsent work draft', async t => {
  await withHomePartnerConversation(t, {
    turns: [turn('first', 'completed'), turn('other', 'completed'), turn('next', 'completed'), turn('live', 'active')],
    messages: [
      { ...text('first', 'My question', false), role: 'user' },
      text('other', 'Unselected answer', false), text('next', 'A < B & C', false), text('live', 'Partial reply'),
    ],
  }, async ({ doc, store, storageMap, sentCalls, reopen }) => {
    await store.navigation.push({ id: 'contacts' });
    const button = (label: string) => [...doc.querySelectorAll('button')].find(item => item.textContent?.includes(label))!;
    await act(async () => button('Select for work').click());
    const pick = (id: string) => doc.querySelector<HTMLInputElement>('[data-canonical-message-id="' + id + '"] input[type="checkbox"]');
    assert.equal(pick('live'), null);
    assert.equal(button('Use in work draft').disabled, true);
    await act(async () => pick('next')!.click());
    await act(async () => pick('first')!.click());
    await act(async () => button('Use in work draft').click());
    assert.deepEqual(store.navigation.getSnapshot().current.destination, { id: 'home', homeSection: 'overview' });
    assert.doesNotMatch(JSON.stringify([...storageMap]), /My question|Unselected answer|A < B/);

    const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');
    const lin = { agentHandle: 'agent.lin', agentBinding: 'agent_binding_' + 'a'.repeat(43), lifecycleStatus: 'active', displayName: 'Lin' };
    const other = { ...lin, agentHandle: 'other', agentBinding: 'other-binding', displayName: 'Other partner' };
    const personal = {
      inventory: async () => ({ partners: [other, lin], pinnedAgentBinding: other.agentBinding }),
      inbox: async () => null,
      selectedReceiver: async () => ({ displayName: 'Writer', activitySourceRef: 'writer' }),
      submitWork: t.mock.fn(),
    };
    await reopen(<HomeOmniComposer accountKey="account-retry-test" ownerUserId="account-retry-test"
      partnerClient={{ personal, agents: {} } as never} work={null} cloudRouteStatus="local"
      onOpenWorkReceiver={() => {}} onOpenModelSwitch={() => {}} onPartnerEstablished={() => {}}
      onOpenPartnerChat={() => {}} onOpenHumanChatDraft={() => {}} />);
    assert.equal(doc.querySelector('textarea')!.value, '');
    await act(async () => button('Review task').click());
    await flushUi();
    const review = doc.querySelector('section[aria-label="Review task"]')?.textContent ?? '';
    assert.match(review, /Writer · Lin/);
    assert.match(review, /Me: My question\n\nLin: A < B & C/);
    assert.doesNotMatch(review, /Unselected answer|Partial reply|Other partner/);
    assert.equal(personal.submitWork.mock.callCount(), 0);
    assert.equal(sentCalls.length, 0);
  });
});

test('Home restores the partner draft first and appends incoming text only by explicit choice', async t => {
  await withHomePartnerConversation(t, { turns: [], messages: [] }, async ({ dom, doc, sentCalls, reopen }) => {
    const { HomeOmniComposer } = await import('../src/shell/renderer/features/home/home-omni-composer.js');
    const lin = { agentHandle: 'agent.lin', agentBinding: 'agent_binding_' + 'a'.repeat(43), displayName: 'Lin', lifecycleStatus: 'active' };
    const personal = { inventory: async () => ({ partners: [lin], pinnedAgentBinding: lin.agentBinding }), inbox: async () => null };
    const home = () => reopen(<HomeOmniComposer accountKey="account-retry-test" ownerUserId="account-retry-test"
      partnerClient={{ personal, agents: {} } as never} work={null} cloudRouteStatus="local"
      onOpenWorkReceiver={() => {}} onOpenModelSwitch={() => {}} onPartnerEstablished={() => {}}
      onOpenPartnerChat={() => {}} onOpenHumanChatDraft={() => {}} />);
    const field = () => doc.querySelector('textarea')!;
    const type = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), value);
      field().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await type('Original draft');
    await flushUi();
    const button = (label: string) => [...doc.querySelectorAll('button')].find(item => item.textContent === label)!;
    await home();
    await type('From Home');
    await reopen(undefined, 'From Home');
    assert.equal(field().value, 'Original draft');
    await act(async () => button('Keep draft').click());
    await home();
    assert.equal(field().value, 'From Home');
    await type('  Another idea  ');
    await reopen(undefined, 'Another idea');
    assert.equal(field().value, 'Original draft');
    await act(async () => button('Append text').click());
    await flushUi();
    await home();
    assert.equal(field().value, '');
    await reopen();
    assert.equal(field().value, 'Original draft\nAnother idea');
    assert.equal(sentCalls.length, 0);
  });
});

test('Home follows the current language while waiting for the first reply and offering to stop it', async t => {
  await withHomePartnerConversation(t, {
    turns: [turn('waiting', 'active')], messages: [],
  }, async ({ doc, sentCalls }) => {
    const { changeLocale } = await import('../src/shell/renderer/i18n/index.js');
    const checkPending = (label: string, text: string, action: string) => {
      const status = doc.querySelector(`[role="status"][aria-label="${label}"]`);
      assert.ok(status, label);
      assert.equal(status.textContent?.trim(), text);
      assert.ok(status.querySelector(`button[aria-label="${action}"]`), action);
    };
    checkPending('Assistant pending', 'Thinking…', 'Stop generating');
    await act(async () => changeLocale('zh'));
    checkPending('助手正在回复', '正在思考…', '停止生成');
    assert.equal(sentCalls.length, 0);
  });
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

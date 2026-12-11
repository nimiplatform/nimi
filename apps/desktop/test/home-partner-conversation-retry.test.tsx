import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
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

test('HomePartnerConversation binds manual retry to the exact failed send payload and clears it on unrelated actions', async (t) => {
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
  const localAgentRef = 'local-agent:11111111-1111-4111-8111-111111111111';
  const agentBinding = `agent_binding_${'a'.repeat(43)}`;
  const anchorId = 'anchor-retry-1';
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
  let failSendWith: unknown = null;

  const conversation = {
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
      turns: [],
      messages: [],
      actions: [],
      voices: [],
      state: {
        followUp: null,
        textTurnId: null,
        mediaTurnIds: [],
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

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <AppStoreProvider store={store}>
              <DesktopMotionProvider>
                <DesktopRendererBindingProvider bindings={bindings}>
                  <SystemEntryProviderContext.Provider value={activityValue as never}>
                    <HomePartnerConversation target={{ localAgentRef }} />
                  </SystemEntryProviderContext.Provider>
                </DesktopRendererBindingProvider>
              </DesktopMotionProvider>
            </AppStoreProvider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
    });
    await flushUi(12);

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
    failSendWith = createNimiError({ reasonCode: 'AGENT_BUSY', message: 'busy', source: 'runtime' });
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
    failSendWith = createNimiError({ reasonCode: 'AGENT_BUSY', message: 'busy again', source: 'runtime' });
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
  } finally {
    queryClient.clear();
    await act(async () => root.unmount());
    dom.window.close();
  }
});

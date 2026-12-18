import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.png') || specifier.endsWith('.css')) {
      const asset = new URL(specifier, context.parentURL).href;
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(`export default ${JSON.stringify(asset)};`)}`,
      };
    }
    return nextResolve(specifier, context);
  },
});

const appRoot = path.resolve(import.meta.dirname, '..');
const AGENT_A = `agent_ref_${'A'.repeat(43)}`;
const AGENT_B = `agent_ref_${'B'.repeat(43)}`;
const PARTICIPATION = [
  { role: 'conversation.primary', capabilityContract: 'text.generate' },
  { role: 'memory.embedding', capabilityContract: 'text.embed' },
  { role: 'conversation.input.voice', capabilityContract: 'audio.transcribe' },
  { role: 'conversation.output.voice', capabilityContract: 'audio.synthesize' },
  { role: 'conversation.realtime', capabilityContract: 'realtime.interact' },
  { role: 'conversation.action.image', capabilityContract: 'image.generate' },
];

test('single-track Nimi Center audit guards hold across Zhiyu source files', async () => {
  const [mainSrc, webSrc, mobileSrc, hostSrc, remoteShellSrc, remoteEntrySrc, stylesSrc, electronMainSrc] = await Promise.all([
    readFile(path.join(appRoot, 'src/main.tsx'), 'utf8'),
    readFile(path.join(appRoot, 'src/web/main.tsx'), 'utf8'),
    readFile(path.join(appRoot, 'src/mobile/main.tsx'), 'utf8'),
    readFile(path.join(appRoot, 'src/production/app-shell-host.tsx'), 'utf8'),
    readFile(path.join(appRoot, 'src/production/remote-shell.tsx'), 'utf8'),
    readFile(path.join(appRoot, 'src/production/remote-entry.tsx'), 'utf8'),
    readFile(path.join(appRoot, 'src/renderer/styles.css'), 'utf8'),
    readFile(path.join(appRoot, 'src-electron/main.ts'), 'utf8'),
  ]);

  // 1. No legacy NimiShellContainer, Web dual-track branch, or dead gate CSS.
  for (const source of [mainSrc, webSrc, mobileSrc, hostSrc, remoteShellSrc, remoteEntrySrc]) {
    assert.doesNotMatch(source, /NimiShellContainer|openModelDrawer|openStatusMenu|ModelConfigAIConfigSurface|AppModelConfigSurface|AIConfigRecordControls|kit\/auth\/app|accentPack/u);
  }
  assert.doesNotMatch(remoteShellSrc, /与 Nimi 伙伴继续交流|\/apps\/zhiyu\?from=zhiyu/u);
  assert.doesNotMatch(stylesSrc, /\.zhiyu-remote-gate-header/u);

  // 2. Production entries do not maintain a global remote runtime client.
  assert.doesNotMatch(webSrc, /setZhiyuRemoteRuntime/u);
  assert.doesNotMatch(remoteEntrySrc, /setZhiyuRemoteRuntime/u);

  // 3. Desktop keeps a direct account command alongside the shell's side entry.
  assert.match(mainSrc, /openCenter\(\{ section: 'account' \}\)/u);
  assert.match(mainSrc, /mountBodyNimiShell\(appSession,\s*__NIMI_APP_SHELL_BOOTSTRAP__\)/u);
  assert.match(electronMainSrc, /id:\s*'zhiyu\.account\.manage'[\s\S]*labels:\s*\{\s*en:\s*'Nimi Center',\s*zh:\s*'Nimi Center'\s*\}/u);
});

test('Nimi Center in-place handoff, async shell mount, discover preservation, unsaved-edit guard, locale sync, and remote bindings', async (t) => {
  const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  dom.window.HTMLElement.prototype.scrollTo = function () {};
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    customElements: dom.window.customElements,
    CSSStyleSheet: dom.window.CSSStyleSheet,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLFormElement: dom.window.HTMLFormElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    KeyboardEvent: dom.window.KeyboardEvent,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { registerNimiShellElements } = await import('@nimiplatform/app-shell/runtime');
  registerNimiShellElements();
  const { NimiMotionProvider } = await import('@nimiplatform/kit/ui/motion');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { createNimiRendererHostBinding, createNimiRendererThemeController } = await import('@nimiplatform/kit/shell/renderer/host');
  const { mountBodyNimiShell } = await import('../src/production/app-shell-host.tsx');
  const { createZhiyuProductionBindings } = await import('../src/production/renderer-bindings.ts');
  const { ZhiyuRuntimeClientContext, ZhiyuTransportConnectedContext } = await import('../src/production/transport-context.ts');
  const { ZhiyuCanonicalApp } = await import('../src/shell/app/App.tsx');
  const { ZhiyuNavigationOwner, useZhiyuNavigationOwner } = await import('../src/shell/app/navigation.tsx');
  const { createInitialZhiyuEvidence } = await import('../src/shell/app/evidence.ts');

  const settle = async (predicate, label = 'expected UI state did not settle') => {
    for (let i = 0; i < 80 && !predicate(); i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    assert.ok(predicate(), label);
  };

  function createAgentConfigureClient() {
    const sharedProjection = {
      owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } },
      capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
    };
    const memory = {
      outcome: 'ready', enabled: true, adoptionRequired: false, items: [],
      currentCount: 0, supersededCount: 0, forgottenCount: 0, nextPageToken: null,
    };
    return {
      sharedAIConfig: {
        async get() { return { config: sharedProjection, revision: '1', effectiveSelections: [], participation: PARTICIPATION }; },
        async overwrite(input) { return { outcome: 'committed', config: { ...sharedProjection, capabilities: [...input.capabilities] }, revision: '2', participation: PARTICIPATION }; },
        async listOptions(query) { return { kind: query.kind, options: [], truncated: false }; },
      },
      autonomy: {
        async snapshot() {
          return {
            enabled: true,
            config: { freeContactEnabled: false, quietHours: null, maxFreeContactsPerDay: 3, mode: 'low', dailyTokenBudget: 1000, maxBackgroundOutputTokens: 128 },
            usedTokensInWindow: 0,
            windowStartedAt: { seconds: '1750000000', nanos: 0 },
            budgetExhausted: false,
            suspendedUntil: null,
            autonomyRevision: '5',
          };
        },
        async update(input) {
          return {
            enabled: input.intent.enabled ?? true,
            config: input.intent.config,
            usedTokensInWindow: 0,
            windowStartedAt: { seconds: '1750000000', nanos: 0 },
            budgetExhausted: false,
            suspendedUntil: null,
            autonomyRevision: '6',
          };
        },
      },
      presentation: {
        async snapshot() {
          return { profile: null, previousProfile: null, defaultVoiceReference: '', avatarAutoplay: false, presentationRevision: '1', resourcePackSelection: null };
        },
        async commit() {
          return { profile: null, previousProfile: null, defaultVoiceReference: '', avatarAutoplay: false, presentationRevision: '2', resourcePackSelection: null };
        },
      },
      memory: {
        async inspect() { return memory; },
        async correct() { return { outcome: 'committed', affectedMemoryIds: [], projection: memory }; },
        async forget() { return { outcome: 'forgotten', affectedMemoryIds: [], projection: memory }; },
        async setEnabled() { return { outcome: 'committed', affectedMemoryIds: [], projection: memory }; },
        async deleteAll() { return { outcome: 'deleted', affectedMemoryIds: [], projection: memory }; },
      },
      manager: {
        async snapshot() {
          return {
            life: { revision: '1', current: null, recent: [], future: [], activities: [], nextCheckAt: null, waitReason: '' },
            lifecycleStatus: 'active',
            executionState: 'idle',
            statusText: 'Ready',
            currentEmotion: 'calm',
            source: null,
            context: null,
            actionAvailability: Object.fromEntries([
              'getSharedAIConfig', 'overwriteSharedAIConfig', 'readAutonomy', 'updateAutonomy',
              'inspectMemory', 'correctMemory', 'forgetMemory', 'switchMemory', 'deleteAllMemory',
              'replaceAppearance', 'restorePreviousAppearance',
            ].map((action) => [action, { state: 'available', reason: null }])),
          };
        },
      },
    };
  }

  try {
    await t.test('the side entry opens account, hands off to the current partner in place, guards unsaved behavior edits, and syncs locale', async () => {
      const agents = [
        { agentHandle: AGENT_A, agentBinding: 'binding-a', displayName: '伙伴甲', avatarUrl: null },
        { agentHandle: AGENT_B, agentBinding: 'binding-b', displayName: '伙伴乙', avatarUrl: null },
      ];
      const agentConfigure = createAgentConfigureClient();
      const fakeClient = {
        agents: {
          async listReferences() { return agents; },
          async getIntroduction() { return null; },
          async listCharacters() { return { items: [], nextCursor: '' }; },
        },
        activity: {
          async list() { return { records: [], nextPageToken: null, baselineChangeSeq: '1' }; },
          async subscribe() { return { cancel: async () => {}, async *[Symbol.asyncIterator]() {} }; },
          async markRead() {},
        },
        conversation: {
          async open({ agentHandle }) { return { conversationAnchorId: agentHandle === AGENT_B ? 'anchor-b' : 'anchor-a' }; },
          async snapshot() { return { turns: [] }; },
          async send() { return { turnId: 'turn-1' }; },
          async uploadAttachment() { return { artifactId: 'art-1' }; },
          async interruptTurn() {},
        },
        storage: {
          async readJson() { throw Object.assign(new Error('not-found'), { code: 'not-found' }); },
          async writeJson() {},
        },
        agentConfigure,
      };
      const initial = createInitialZhiyuEvidence();
      const inventory = { ...initial.inventory, ready: true, count: agents.length, localAgents: agents };
      const bindings = {
        clock: { now: Date.now },
        app: {
          projection: {
            agentCenterBinding: (handle) => (handle ? { agentHandle: handle, client: agentConfigure, hostMechanics: null } : null),
            async loadHome({ selectedAgentHandle }) {
              const handle = selectedAgentHandle ?? AGENT_A;
              const anchorId = handle === AGENT_B ? 'anchor-b' : 'anchor-a';
              return {
                ...initial,
                runtime: { ...initial.runtime, ready: true },
                auth: { ...initial.auth, ready: true },
                source: { ...initial.source, ready: true },
                inventory,
                localAgent: { ...initial.localAgent, ready: true, agentHandle: handle },
                conversation: { ...initial.conversation, ready: true, agentHandle: handle, conversationAnchorId: anchorId, threadId: anchorId },
              };
            },
            async loadAgentInventory() { return inventory; },
            projectTurnReadiness(conversation) { return { ...initial.turn, ...conversation, ready: true }; },
          },
          commands: {
            characters: () => fakeClient.agents,
            async allocateTurnRequestId() { return 'req-1'; },
            conversation: () => fakeClient.conversation,
            draftClient: () => fakeClient,
            async openDesktopSelectPartner() { return { state: 'accepted', actionId: 'desktop_open_select_partner', reasonCode: 'ok', actionHint: '', message: '' }; },
            async launchAvatar() { return { state: 'blocked', reasonCode: 'unconfigured', actionHint: '', message: '' }; },
          },
          events: {
            subscribeConversation({ agentHandle, conversationAnchorId, onChat, onStatus }) {
              onChat({ ...initial.chat, agentHandle, conversationAnchorId, state: 'idle', ready: true });
              onStatus('ready');
              return { async refresh() {}, retryMedia() {}, invalidateAccess() {}, close() {} };
            },
          },
        },
      };

      const runtimeAbort = new AbortController();
      let navigation;
      function Harness() {
        navigation = useZhiyuNavigationOwner().navigation;
        return React.createElement(
          NimiMotionProvider,
          { reducedMotion: 'always' },
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(
              ZhiyuRuntimeClientContext.Provider,
              { value: fakeClient },
              React.createElement(
                ZhiyuTransportConnectedContext.Provider,
                { value: true },
                React.createElement(ZhiyuCanonicalApp, { bindings }),
              ),
            ),
          ),
        );
      }

      const rootEl = document.getElementById('root');
      const reactRoot = createRoot(rootEl);

      // 1. Mount App BEFORE <nimi-shell> exists -> proves waitForNimiShell binds asynchronously.
      await act(async () => {
        reactRoot.render(
          React.createElement(
            ZhiyuNavigationOwner,
            { viewKey: 'view-1', runtimeSignal: runtimeAbort.signal },
            React.createElement(Harness),
          ),
        );
      });
      await settle(() => navigation.getSnapshot().current.destination.agentHandle === AGENT_A, 'partner A selected');

      const sessionSnapshot = {
        identity: { status: 'signed-in', user: { displayName: 'Tester', accountId: 'acc-1' }, viewKey: 'id-1', signal: runtimeAbort.signal },
        runtime: {
          status: 'connected',
          scope: {
            client: fakeClient,
            features: { localAgents: true, agentManagement: true, modelSettings: false },
            signal: runtimeAbort.signal,
            viewKey: 'rt-1',
          },
          displayName: 'My PC',
        },
        busy: 'none',
        pendingRevocation: false,
        issue: null,
        webView: null,
      };
      const mockSession = {
        account: { kind: 'home-managed', openAccountOwner: async () => {} },
        start: async () => {},
        dispose: () => {},
        recheck: async () => {},
        connectRuntime: async () => {},
        disconnectRuntime: () => {},
        suspendRuntime: () => {},
        cancelSignIn: () => {},
        acceptCallback: async () => false,
        subscribe: () => () => {},
        getSnapshot: () => sessionSnapshot,
      };

      const unmountShell = mountBodyNimiShell(mockSession, {
        appId: 'nimi.zhiyu',
        displayName: 'Zhiyu',
        surfaceTone: 'auto',
        accessMode: 'auth-required',
        aiSlots: [],
        remoteAccess: { mode: 'direct' },
        carrier: 'native',
      });

      const shellEl = document.querySelector('nimi-shell');
      try {
        assert.ok(shellEl, '<nimi-shell> mounted asynchronously after App');
        await act(async () => { await Promise.resolve(); });

        // 2. The side entry keeps Connection & access reachable in a partner-only App.
        const dock = shellEl.shadowRoot.querySelector('[data-shell-part="dock-trigger"]');
        assert.equal(dock?.dataset.status, 'connected');
        await act(async () => { dock.click(); });
        const dialog = shellEl.shadowRoot?.querySelector('dialog.center');
        assert.ok(dialog?.open, 'account section opens Nimi Center dialog');
        assert.equal(dialog.dataset.section, 'account');
        assert.equal(shellEl.shadowRoot?.querySelector('.center-tabs'), null, 'partner-only App renders no Overview tablist');

        // 3. Clicking "本地伙伴" inside account dispatches nimi:open-agent-center -> intercepted in-place without mounting .center-agents.
        const partnersBtn = shellEl.shadowRoot?.querySelector('.account-action[data-section="agents"]');
        assert.ok(partnersBtn, 'account section exposes Local agents action');
        await act(async () => {
          partnersBtn.click();
        });
        await settle(() => Boolean(document.querySelector('[data-zhiyu-region="agent-panel"]')), 'in-place RightAgentPanel opened');
        assert.equal(shellEl.shadowRoot?.querySelector('dialog.center'), null, 'Nimi Center dialog dismissed on in-place takeover');
        assert.equal(shellEl.shadowRoot?.querySelector('.center-agents'), null, 'never mounts second embedded AgentCenter');
        assert.equal(navigation.getSnapshot().current.destination.agentHandle, AGENT_A);

        // 4. Explicit partner requests refocus the open panel after the dismissCenter microtask.
        document.body.focus();
        await act(async () => {
          shellEl.openCenter({ section: 'agents' });
          await Promise.resolve();
        });
        const panelEl = document.querySelector('[data-zhiyu-region="agent-panel"]');
        assert.ok(panelEl && (document.activeElement === panelEl || panelEl.contains(document.activeElement)), 're-trigger focuses open RightAgentPanel');

        // 5. The default command still returns to the current partner from discover.
        await act(async () => {
          await navigation.push({ id: 'discover', agentHandle: AGENT_A, conversationAnchorId: 'anchor-a', query: '' });
        });
        await settle(() => navigation.getSnapshot().current.destination.id === 'discover', 'entered discover');
        await act(async () => {
          shellEl.openCenter();
        });
        await settle(() => navigation.getSnapshot().current.destination.id === 'partner' && navigation.getSnapshot().current.destination.panel === 'overview', 'returned to partner panel');
        assert.equal(navigation.getSnapshot().current.destination.agentHandle, AGENT_A, 'discover -> partner takeover preserves current agentHandle');
        assert.equal(navigation.getSnapshot().current.destination.conversationAnchorId, 'anchor-a', 'discover -> partner takeover preserves conversationAnchorId');

        // 6. Unsaved behavior edit triggers AgentCenter requestLeave confirmation on Escape (stopping propagation even when <nimi-shell> had focus without an open dialog), closes cleanly in one pass on discard, and guards cross-partner openCenter.
        await act(async () => {
          await navigation.push({ id: 'partner', agentHandle: AGENT_A, conversationAnchorId: 'anchor-a', panel: 'behavior' });
        });
        await settle(() => Boolean(document.querySelector('[data-zhiyu-agent-panel-tab="behavior"] input, [data-zhiyu-agent-panel-tab="behavior"] button[role="switch"]')), 'behavior controls loaded');
        const behaviorSwitch = document.querySelector('[data-zhiyu-agent-panel-tab="behavior"] button[role="switch"]');
        assert.ok(behaviorSwitch, 'behavior autonomy switch present');
        await act(async () => {
          behaviorSwitch.click();
        });
        // Escape should prompt unsaved-edit confirmation, stop propagation before document listeners, and work even if <nimi-shell> had focus without an open modal dialog.
        shellEl.setAttribute('tabindex', '-1');
        shellEl.focus();
        let leakedToDocument = false;
        const onDocKeydown = (ev) => { if (ev.key === 'Escape') leakedToDocument = true; };
        document.addEventListener('keydown', onDocKeydown);
        try {
          await act(async () => {
            window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          });
        } finally {
          document.removeEventListener('keydown', onDocKeydown);
        }
        assert.equal(leakedToDocument, false, 'RightAgentPanel Escape stops propagation before document-level dialog listeners');
        await settle(() => Boolean(document.querySelector('[role="dialog"][data-state="open"]')), 'unsaved leave dialog opens on Escape');
        assert.equal(navigation.getSnapshot().current.destination.panel, 'behavior', 'panel stays open while unsaved dialog is shown');
        // Cancel leaving -> stay on behavior with partner A.
        const cancelLeave = [...document.querySelectorAll('[role="dialog"][data-state="open"] button')].find((btn) => /继续编辑|Keep editing/u.test(btn.textContent || ''));
        assert.ok(cancelLeave, 'unsaved dialog has cancel button');
        await act(async () => { cancelLeave.click(); });
        await settle(() => !document.querySelector('[role="dialog"][data-state="open"]'), 'unsaved dialog dismissed');
        assert.equal(navigation.getSnapshot().current.destination.panel, 'behavior');

        // Cross-partner nimi:open-agent-center also goes through requestLeave guard.
        await act(async () => {
          shellEl.openCenter({ section: 'agents', agentHandle: AGENT_B });
        });
        await settle(() => Boolean(document.querySelector('[role="dialog"][data-state="open"]')), 'cross-partner takeover prompts unsaved leave dialog');
        assert.equal(navigation.getSnapshot().current.destination.agentHandle, AGENT_A, 'partner stays A until user confirms leaving');
        const confirmLeave = [...document.querySelectorAll('[role="dialog"][data-state="open"] button')].find((btn) => /放弃并离开|Discard and leave/u.test(btn.textContent || ''));
        assert.ok(confirmLeave, 'unsaved dialog has confirm leave button');
        await act(async () => { confirmLeave.click(); });
        await settle(() => navigation.getSnapshot().current.destination.agentHandle === AGENT_B, 'confirming leave switches to partner B');

        // 7. Locale change on <html lang="en"> updates <nimi-shell> and in-place RightAgentPanel AgentCenter to English.
        await act(async () => {
          document.documentElement.setAttribute('lang', 'en');
        });
        await settle(() => shellEl.locale === 'en' && !document.querySelector('[data-zhiyu-region="agent-panel"]')?.textContent?.includes('织羽伙伴中心'), 'RightAgentPanel adopts English locale when shell switches to en');

        // 8. Confirming discard on Escape closes RightAgentPanel in a single pass (no double requestLeave loop).
        await act(async () => {
          await navigation.push({ id: 'partner', agentHandle: AGENT_B, conversationAnchorId: 'anchor-b', panel: 'behavior' });
        });
        await settle(() => Boolean(document.querySelector('[data-zhiyu-agent-panel-tab="behavior"] button[role="switch"]')), 'behavior tab loaded on partner B');
        await act(async () => {
          document.querySelector('[data-zhiyu-agent-panel-tab="behavior"] button[role="switch"]')?.click();
        });
        await act(async () => {
          window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        await settle(() => Boolean(document.querySelector('[role="dialog"][data-state="open"]')), 'unsaved leave dialog opens on Escape for partner B');
        const confirmCloseLeave = [...document.querySelectorAll('[role="dialog"][data-state="open"] button')].find((btn) => /放弃并离开|Discard and leave/u.test(btn.textContent || ''));
        assert.ok(confirmCloseLeave, 'unsaved dialog has confirm leave button for panel close');
        await act(async () => { confirmCloseLeave.click(); });
        await settle(() => navigation.getSnapshot().current.destination.panel === undefined, 'confirming Escape leave closes panel cleanly without re-prompting');
        assert.equal(document.querySelector('[role="dialog"][data-state="open"]'), null, 'no duplicate leave confirmation dialog re-opens');
      } finally {
        await act(async () => {
          reactRoot.unmount();
        });
        // Radix restores focus on the next task and still needs the DOM globals.
        await new Promise(resolve => setTimeout(resolve, 0));
        unmountShell();
      }
      assert.equal(shellEl.hasAttribute('handle-section'), false, 'unmount releases the account preference');
    });

    await t.test('createZhiyuProductionBindings uses single auth.status() on native and omits native-only commands on remote carriers', async () => {
      const overlay = document.createElement('div');
      const rendererHost = createNimiRendererHostBinding({
        opaqueScopePrefix: 'zhiyu-bindings-test',
        declaredMethods: [],
        capabilities: [],
        localization: { locale: 'zh-CN', language: 'zh', direction: 'ltr' },
        targets: { renderer: document.createElement('div'), overlay },
        theme: createNimiRendererThemeController({ scheme: 'light', density: 'regular' }),
        operations: { invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
        overlays: { target: overlay, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
        surfaceLifecycle: { reportReadyCandidate() {} },
      });

      // Remote client (no `auth` namespace, no Electron invoke)
      const remoteClient = {
        agents: { async listReferences() { return []; } },
        conversation: { async open() { throw new Error('unused'); } },
        agentConfigure: { manager: { async snapshot() { throw new Error('unused'); } } },
        embodiment: { async snapshot() { throw new Error('unused'); } },
      };
      const remoteBindings = createZhiyuProductionBindings(rendererHost.facade, { client: remoteClient });
      assert.equal(remoteBindings.app.commands.openDesktopRuntimeSettings, undefined, 'remote carrier omits unavailable Desktop runtime settings action');
      assert.equal(remoteBindings.app.projection.resolveResourcePackPlacementTarget, undefined, 'remote carrier omits native Resource Pack placement target');
      const remoteHome = await remoteBindings.app.projection.loadHome({
        selectedAgentHandle: null,
        previousConversationAnchorId: null,
        isCurrent: () => true,
      });
      assert.equal(remoteHome.runtime.transport, 'webrtc');
      assert.equal(remoteHome.runtime.ready, true);
      assert.equal(remoteHome.auth.ready, true);

      // Native client: single auth.status() call per loadHome on the passed scope client
      let authCalls = 0;
      const previousHook = globalThis.__NIMI_ELECTRON_TEST__;
      globalThis.__NIMI_ELECTRON_TEST__ = { invoke: async () => ({}), listen: () => () => {} };
      try {
        const nativeClient = {
          auth: {
            async status() {
              authCalls += 1;
              return { sessionBound: true, state: 'ready', reasonCode: 'session-bound', actionHint: '' };
            },
          },
          agents: { async listReferences() { return []; } },
          conversation: { async open() { throw new Error('unused'); } },
          agentConfigure: { manager: { async snapshot() { throw new Error('unused'); } } },
          embodiment: { async snapshot() { throw new Error('unused'); } },
        };
        const nativeBindings = createZhiyuProductionBindings(rendererHost.facade, { client: nativeClient });
        assert.equal(typeof nativeBindings.app.commands.openDesktopRuntimeSettings, 'function', 'native carrier exposes Desktop runtime settings action');
        assert.equal(typeof nativeBindings.app.projection.resolveResourcePackPlacementTarget, 'function', 'native carrier exposes Resource Pack placement target');
        const nativeHome = await nativeBindings.app.projection.loadHome({
          selectedAgentHandle: null,
          previousConversationAnchorId: null,
          isCurrent: () => true,
        });
        assert.equal(authCalls, 1, 'native loadHome probes auth.status() exactly once on the bound scope client');
        assert.equal(nativeHome.runtime.ready, true);
        assert.equal(nativeHome.auth.ready, true);
      } finally {
        if (previousHook === undefined) delete globalThis.__NIMI_ELECTRON_TEST__;
        else globalThis.__NIMI_ELECTRON_TEST__ = previousHook;
      }
    });
  } finally {
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

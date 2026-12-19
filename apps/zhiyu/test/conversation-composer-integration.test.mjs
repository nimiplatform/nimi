// Scripted public bindings exercise the real App, Surface and Composer. This is
// deterministic UI regression coverage, not a Runtime/model acceptance run.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React, { act } from 'react';

import { JSDOM } from 'jsdom';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.png')) {
      const asset = new URL(specifier, context.parentURL).href;
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(`export default ${JSON.stringify(asset)};`)}` };
    }
    return nextResolve(specifier, context);
  },
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('Zhiyu keeps original input and scopes its shared conversation controls', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  dom.window.HTMLElement.prototype.scrollTo = function () {};
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const globals = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
    HTMLBRElement: dom.window.HTMLBRElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement, Element: dom.window.Element,
    Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent,
    File: dom.window.File, FileReader: dom.window.FileReader,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { ZhiyuCanonicalApp } = await import('../src/shell/app/App.tsx');
  const { ZhiyuTransportConnectedContext } = await import('../src/production/transport-context.ts');
  const { ZhiyuNavigationOwner, useZhiyuNavigationOwner } = await import('../src/shell/app/navigation.tsx');
  const { createInitialZhiyuEvidence } = await import('../src/shell/app/evidence.ts');
  const { seedCanonicalConversationProjection } = await import('@nimiplatform/kit/features/chat/headless');
  const { projectZhiyuConversation } = await import('../src/shell/agent-chat/agent-conversation-state.ts');
  const { createZhiyuProductionBindings } = await import('../src/production/renderer-bindings.ts');
  const { createNimiRendererHostBinding, createNimiRendererThemeController } = await import('@nimiplatform/kit/shell/renderer/host');
  const productionLaunch = request => {
    const overlay = document.createElement('div');
    const rendererHost = createNimiRendererHostBinding({
      opaqueScopePrefix: 'zhiyu-confirmation-regression', declaredMethods: [], capabilities: [],
      localization: { locale: 'zh-CN', language: 'zh', direction: 'ltr' },
      targets: { renderer: document.createElement('div'), overlay },
      theme: createNimiRendererThemeController({ scheme: 'light', density: 'regular' }),
      operations: { invoke: async () => { throw new Error('Source confirmation must not invoke a native shell capability'); } },
      overlays: { target: overlay, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
      surfaceLifecycle: { reportReadyCandidate() {} },
    });
    return createZhiyuProductionBindings(rendererHost.facade, { client: { auth: { status() {} }, embodiment: { request } } }).app.commands.launchAvatar;
  };
  const agents = ['A', 'B'].map(value => ({ agentHandle: `agent_ref_${value.repeat(43)}`, agentBinding: `agent_binding_${value.repeat(43)}`, displayName: `伙伴 ${value}`, avatarUrl: null }));
  const anchor = handle => handle === agents[1].agentHandle ? 'anchor-B' : 'anchor-A';
  const draftPath = agent => `agent-chat/drafts/${agent.agentBinding}.json`;
  const settle = async predicate => {
    for (let i = 0; i < 50 && !predicate(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    assert.ok(predicate(), 'expected UI state did not settle');
  };
  const clickText = async (node, text) => {
    const button = [...node.querySelectorAll('button')].find(value => value.textContent === text);
    assert.ok(button, `missing button: ${text}`);
    await act(async () => button.click());
  };
  const type = async (node, text) => {
    const field = node.querySelector('textarea');
    assert.ok(field);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set.call(field, text);
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const attachImage = async (node, name = 'original.png') => {
    await act(async () => node.querySelector('[data-chat-composer-attach]').click());
    const picker = document.querySelector('input[type=file]');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new dom.window.File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })] });
    await act(async () => picker.dispatchEvent(new dom.window.Event('change', { bubbles: true })));
    await settle(() => node.textContent.includes(name));
  };
  const mount = async (options = {}) => {
    const initial = createInitialZhiyuEvidence();
    const inventory = { ...initial.inventory, ready: true, count: agents.length, localAgents: agents };
    const records = new Map([[draftPath(agents[0]), { version: 1, draft: options.draft ?? '原来的问题', submission: options.pending ?? null }]]);
    const calls = { send: [], interrupt: [], avatar: [], accessInvalidations: [], openSettings: 0, homePartners: [], inventoryReads: 0, uploads: 0 };
    const currentAnchor = options.anchor ?? anchor;
    const conversation = {
      async send(request) { calls.send.push(request); return options.send ? options.send(request) : { turnId: 'accepted-turn' }; },
      async uploadAttachment() { calls.uploads++; return { artifactId: 'original-image' }; },
      async interruptTurn(request) { calls.interrupt.push(request); },
      async snapshot() { return { turns: [] }; },
      async readMessage(request) { if (!options.readMessage) throw new Error('unused message read'); return options.readMessage(request); },
      async readArtifact(request) { if (!options.readArtifact) throw new Error('unused artifact read'); return options.readArtifact(request); },
    };
    const unavailableSettings = async () => { throw new Error('Unrelated settings are unavailable in this test'); };
    const configurationClient = options.presentation ? {
      presentation: { snapshot: options.presentation },
      sharedAIConfig: { get: unavailableSettings, listOptions: unavailableSettings },
      autonomy: { snapshot: unavailableSettings },
      memory: { inspect: unavailableSettings },
      manager: { snapshot: unavailableSettings },
    } : null;
    const bindings = { clock: { now: Date.now }, app: {
      projection: {
        agentCenterBinding: agentHandle => agentHandle && configurationClient
          ? { agentHandle, client: configurationClient, hostMechanics: null } : null,
        async loadHome({ selectedAgentHandle }) {
          const agentHandle = selectedAgentHandle ?? agents[0].agentHandle;
          return { ...initial, runtime: { ...initial.runtime, ready: true, transport: options.avatarReady ? 'electron-ipc' : 'webrtc' }, auth: { ...initial.auth, ready: true },
            source: { ...initial.source, ready: true }, inventory, localAgent: { ...initial.localAgent, ready: true, agentHandle },
            conversation: { ...initial.conversation, ready: true, agentHandle, conversationAnchorId: currentAnchor(agentHandle), threadId: currentAnchor(agentHandle) } };
        },
        async loadAgentInventory() { calls.inventoryReads++; return inventory; },
        projectTurnReadiness(conversation) { return { ...initial.turn, ...conversation, ready: true }; },
      },
      commands: {
        ...(options.homePartner ? { openDesktopPartner: async anchor => { calls.homePartners.push(anchor); } } : {}),
        async allocateTurnRequestId() { if (options.allocateError) throw options.allocateError; return options.allocate?.() ?? 'request-test'; },
        ...(options.transcribeVoice ? { transcribeVoice: options.transcribeVoice } : {}),
        characters: () => ({ listCharacters: async () => ({ items: [], nextCursor: '' }) }),
        conversation: () => conversation,
        draftClient: () => ({ agents: { async listReferences() { return agents; } }, storage: {
          async readJson(path) { if (!records.has(path)) throw Object.assign(new Error('No draft'), { code: 'not-found' }); return { value: records.get(path) }; },
          async writeJson(path, value) { if (options.write) await options.write(value); records.set(path, structuredClone(value)); },
        } }),
        async openDesktopRuntimeSettings() { calls.openSettings++; }, async openDesktopSelectPartner() {},
        async launchAvatar(input) { calls.avatar.push(input); return options.launchAvatar?.(input); },
      },
      events: {
        subscribeConversation({ agentHandle, conversationAnchorId, onChat, onStatus }) {
          const chat = { ...initial.chat, agentHandle, conversationAnchorId, state: 'completed', ready: true, textTurnId: null, ...options.chat };
          onChat(chat); onStatus('ready');
          return { async refresh() { options.onRefresh?.(); onChat(chat); onStatus('ready'); }, retryMedia() { options.onRetryMedia?.(); },
            invalidateAccess(error) { calls.accessInvalidations.push(error); }, close() {} };
        },
      },
    } };
    let navigation;
    let currentBindings = bindings;
    let transportConnected = options.transportConnected ?? true;
    function App() {
      navigation = useZhiyuNavigationOwner().navigation;
      return React.createElement(
        ZhiyuTransportConnectedContext.Provider,
        { value: transportConnected },
        React.createElement(ZhiyuCanonicalApp, { bindings: currentBindings }),
      );
    }
    const node = document.createElement('div'); document.body.appendChild(node);
    const root = createRoot(node);
    let runtimeScope = new AbortController();
    const render = () => {
      const viewKey = options.viewKey?.() ?? 'view-A';
      root.render(React.createElement(ZhiyuNavigationOwner, { key: viewKey, viewKey, runtimeSignal: runtimeScope.signal }, React.createElement(App)));
    };
    await act(async () => render());
    await settle(() => node.querySelector('textarea') && (options.pending || !node.querySelector('textarea').disabled));
    return { node, calls, records, navigation,
      async setTransportConnected(next) {
        transportConnected = next;
        await act(async () => render());
      },
      async changeView() {
        runtimeScope.abort();
        runtimeScope = new AbortController();
        await act(async () => render());
        await settle(() => node.querySelector('[data-zhiyu-composer-tool="avatar"]'));
      },
      async replaceBindings() { currentBindings = { ...bindings }; await act(async () => render()); },
      async close() { await act(async () => root.unmount()); node.remove(); } };
  };
  try {
    const avatarFailure = (reasonCode = 'zhiyu-display-invalid-work') => ({ state: 'blocked', reasonCode,
      actionHint: 'review_work', message: 'Avatar candidate did not complete.' });
    const avatarOpened = { state: 'opened', reasonCode: 'zhiyu-display-visible', actionHint: '', message: '' };
    const clickAvatar = async view => act(async () => view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').click());
    const productionDisplay = (requests, many = false) => productionLaunch(async request => {
      requests.push(request);
      const receivers = [{ receiverRef: 'local', displayName: '桌面接收者', appId: 'app.sample', source: 'user_imported', formats:['vrm','vrma'] }];
      if (many) receivers.push(
        { receiverRef: 'dev', displayName: '桌面接收者', appId: 'app.sample', source: 'local_development', interactive: true, formats:['vrm','vrma'] },
        { receiverRef: 'other', displayName: '图片应用', appId: 'app.poster', source: 'verified', formats:['image'] },
      );
      return { receivers, requestId: 'display-request', currentReceiver: many ? 'local' : '', agentReceiver: many ? 'dev' : '',
        receiverRef: request.receiverRef || requests.findLast(item => item.action === 'prepare')?.receiverRef || 'dev',
        replacesOther: true, format: 'vrm', hasMotion: true, canPlay: false,
        state: { list: requests.some(item => item.action === 'recall') ? 'visible' : 'idle',
          prepare:'confirmation', confirm:'visible', cancel:'cancelled', recall:'recalling' }[request.action] };
    });
    const activeSwitchDialog = () => document.querySelector('[role="dialog"][data-state="open"]');

    await t.test('inventory refreshes on focus and stays idle while the window is resting', async () => {
      const view = await mount();
      try {
        const before = view.calls.inventoryReads;
        await act(async () => dom.window.dispatchEvent(new dom.window.Event('focus')));
        assert.equal(view.calls.inventoryReads, before + 1);
        await act(async () => new Promise(resolve => setTimeout(resolve, 2100)));
        assert.equal(view.calls.inventoryReads, before + 1);
      } finally { await view.close(); }
    });

    await t.test('revoking a view during submission prevents a late attachment upload or send', async () => {
      const allocation = deferred();
      let viewKey = 'opaque-first', allocating = false;
      const view = await mount({ viewKey: () => viewKey, allocate: () => {
        allocating = true;
        return allocation.promise;
      } });
      try {
        await attachImage(view.node);
        await act(async () => view.node.querySelector('[data-chat-composer-send]').click());
        await settle(() => allocating);
        viewKey = 'opaque-second';
        await view.changeView();
        await act(async () => allocation.resolve('old-request'));
        assert.equal(view.calls.uploads, 0);
        assert.equal(view.calls.send.length, 0);
      } finally { await view.close(); }
    });

    await t.test('Home partner management stays in the partner panel and follows the current conversation', async () => {
      const view = await mount({ homePartner: true });
      try {
        assert.equal([...view.node.querySelectorAll('button')].some(button => button.textContent === '在 Home 管理'), false);
        await act(async () => view.node.querySelector('[data-zhiyu-composer-tool="agent"]').click());
        await settle(() => view.node.querySelector('[data-zhiyu-region="agent-panel"]'));
        await clickText(view.node.querySelector('[data-zhiyu-region="agent-panel"]'), '在 Home 管理');
        assert.deepEqual(view.calls.homePartners, ['anchor-A']);
        await act(async () => view.navigation.push({ id: 'partner', agentHandle: agents[1].agentHandle, panel: 'overview' }));
        await settle(() => view.node.querySelector('[data-zhiyu-agent-handle="' + agents[1].agentHandle + '"][data-zhiyu-local-agent-candidate-active="true"]'));
        await clickText(view.node.querySelector('[data-zhiyu-region="agent-panel"]'), '在 Home 管理');
        assert.deepEqual(view.calls.homePartners, ['anchor-A', 'anchor-B']);
      } finally { await view.close(); }
    });

    await t.test('an app drawing its own character can display a partner without a selected body', async () => {
      const view = await mount({ avatarReady: true, presentation: async () => ({
        presentationRevision: '0', profile: null, previousProfile: null, resourcePackSelection: null,
        defaultVoiceReference: null, avatarAutoplay: false,
      }), launchAvatar: () => avatarOpened });
      try {
        await clickAvatar(view);
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="opened"]'));
        assert.equal(view.calls.avatar.length, 1);
        assert.equal(view.node.querySelector('textarea').value, '原来的问题');
      } finally { await view.close(); }
    });

    for (const configured of [true, false]) {
      await t.test(`${configured ? 'a configured appearance' : 'a failed presentation read'} retains the display result instead of claiming missing setup`, async () => {
        const view = await mount({ avatarReady: true, presentation: async () => {
          if (!configured) throw new Error('Presentation read unavailable');
          return { presentationRevision: '1', profile: { contentFormat: 'vrm', avatarAssetRef: 'asset:configured' },
            previousProfile: null, resourcePackSelection: null, avatarAutoplay: false };
        }, launchAvatar: () => configured ? avatarOpened : avatarFailure() });
        try {
          await clickAvatar(view);
          await settle(() => view.node.querySelector(`[data-zhiyu-avatar-feedback="${configured ? 'opened' : 'failed'}"]`));
          assert.equal(view.calls.avatar.length, 1);
          assert.equal(activeSwitchDialog(), null);
          assert.doesNotMatch(view.node.textContent, /请先设置伙伴形象/u);
        } finally { await view.close(); }
      });
    }

    await t.test('choosing the hidden window recalls it without another grant, even on a double click', async () => {
      const requests = [];
      const view = await mount({ avatarReady: true, launchAvatar: productionDisplay(requests, true) });
      try {
        await clickAvatar(view);
        await settle(() => activeSwitchDialog());
        const button = [...activeSwitchDialog().querySelectorAll('button')].find(item => item.textContent.includes('唤回窗口'));
        assert.match(button.textContent, /桌面接收者.*窗口已隐藏.*本地安装.*仅展示/u);
        await act(async () => { button.click(); button.click(); });
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="opened"]'));
        assert.deepEqual(requests.map(item => item.action), ['list', 'recall', 'list']);
        assert.equal(requests[1].receiverRef, 'local');
        assert.equal(requests[1].agentHandle, agents[0].agentHandle);
        assert.equal(requests[1].conversationAnchorId, requests[0].conversationAnchorId);
        assert.equal(view.node.querySelector('textarea').value, '原来的问题');
        assert.equal(activeSwitchDialog(), null);
      } finally { await view.close(); }
    });

    await t.test('display selection and disclosure are separate, explicit steps for the current partner', async () => {
      const requests = [];
      const view = await mount({ avatarReady: true, launchAvatar: productionDisplay(requests, true) });
      try {
        await clickAvatar(view);
        await settle(() => activeSwitchDialog());
        const picker = activeSwitchDialog();
        assert.match(picker.textContent, /仅本次选择/u);
        assert.doesNotMatch(picker.textContent, /app\.sample|app\.poster/u);
        const options = [...picker.querySelectorAll('button')];
        const dev = options.find(item => item.textContent.includes('开发版'));
        const unsupported = options.find(item => item.textContent.includes('图片应用'));
        assert.match(dev.textContent, /为这位伙伴固定.*可聊天/u);
        assert.equal(unsupported.disabled, true);
        await act(async () => unsupported.click());
        assert.deepEqual(requests.map(item => item.action), ['list']);
        await act(async () => dev.click());
        await settle(() => activeSwitchDialog()?.textContent.includes('确认展示'));
        const content = activeSwitchDialog().textContent;
        for (const term of ['桌面接收者','开发版','伙伴 A','VRM','配套动作','无法收回','停止显示','另一位伙伴']) assert.ok(content.includes(term),term);
        const identity = activeSwitchDialog().querySelector('details');
        assert.equal(identity.open, false);
        assert.match(identity.textContent, /app\.sample/u);
        assert.deepEqual(requests.map(r=>r.action), ['list','prepare']);
        assert.equal(requests[1].receiverRef,'dev');
        assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, true);
        await clickAvatar(view);
        assert.equal(view.calls.avatar.length, 1);
        await clickText(activeSwitchDialog(), '确认展示');
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="opened"]'));
        assert.equal(requests[2].requestId,'display-request');
        assert.equal(requests[2].action,'confirm');
        assert.equal(view.node.querySelector('textarea').value, '原来的问题');
      } finally { await view.close(); }
    });

    await t.test('declining disclosure cancels just this request and permits retry', async () => {
      const requests = [];
      const view = await mount({ avatarReady: true, launchAvatar: productionDisplay(requests) });
      try {
        await clickAvatar(view);
        await settle(() => activeSwitchDialog());
        await clickText(activeSwitchDialog(), '取消');
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="cancelled"]'));
        assert.deepEqual(requests.map(r=>r.action),['list','prepare','cancel']);
        assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, false);
        await clickAvatar(view);
        await settle(() => activeSwitchDialog());
        assert.deepEqual(requests.map(r=>r.action),['list','prepare','cancel','list','prepare']);
      } finally { await view.close(); }
    });

    for (const change of ['partner', 'conversation', 'account', 'bindings', 'unmount']) {
      await t.test(`a pending source confirmation is cancelled on ${change} change without switching`, async () => {
        const requests = [];
        let anchorId = 'anchor-A', viewKey = 'opaque-view-A', settled = false;
        const launch = productionDisplay(requests);
        const view = await mount({ avatarReady: true, anchor: () => anchorId, viewKey: () => viewKey,
          launchAvatar: async input => { const result = await launch(input); settled = true; return result; } });
        let closed = false;
        try {
          await clickAvatar(view);
          await settle(() => activeSwitchDialog());
          if (change === 'unmount') { await view.close(); closed = true; }
          else if (change === 'bindings') await view.replaceBindings();
          else if (change === 'account') { viewKey = 'opaque-view-B'; await view.changeView(); }
          else {
            if (change === 'conversation') anchorId = 'anchor-new';
            await act(async () => view.navigation.push({ id: 'partner',
              agentHandle: change === 'partner' ? agents[1].agentHandle : agents[0].agentHandle,
              conversationAnchorId: anchorId, panel: 'appearance' }));
          }
          await settle(() => settled);
          assert.deepEqual(requests.map(r=>r.action),['list','prepare','cancel']);
          assert.equal(view.node.querySelector('[data-zhiyu-avatar-feedback="cancelled"]'), null, 'old cancellation must not enter the new scope');
          if (!closed) assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, false);
        } finally { if (!closed) await view.close(); }
      });
    }

    await t.test('Avatar pending suppresses repeat launch, then shows a retryable failure without losing input or partner', async () => {
      const first = deferred();
      let attempts = 0;
      const view = await mount({ avatarReady: true, launchAvatar: () => ++attempts === 1 ? first.promise : avatarOpened });
      try {
        await act(async () => { const button = view.node.querySelector('[data-zhiyu-composer-tool="avatar"]'); button.click(); button.click(); });
        assert.equal(view.calls.avatar.length, 1);
        assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, true);
        assert.match(view.node.querySelector('[data-zhiyu-avatar-feedback] [role="status"]').textContent, /正在打开伙伴形象/u);
        assert.equal(view.node.querySelector('textarea').disabled, false);
        await type(view.node, '等待形象时写下的草稿');
        await act(async () => first.resolve(avatarFailure()));
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="failed"]'));
        assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, false);
        assert.equal(view.node.querySelector('[role="alert"]').textContent, '未能打开伙伴形象');
        assert.doesNotMatch(view.node.textContent, /Runtime 未启动|旧形象已保留|检查 Nimi/u);
        assert.match(view.node.querySelector('details').textContent, /zhiyu-display-invalid-work/u);
        assert.equal(view.node.querySelector('textarea').value, '等待形象时写下的草稿');
        assert.equal(view.navigation.getSnapshot().current.destination.agentHandle, agents[0].agentHandle);
        await clickText(view.node, '形象设置');
        assert.equal(view.navigation.getSnapshot().current.destination.panel, 'appearance');
        assert.ok(view.node.querySelector('[data-zhiyu-avatar-feedback="failed"]'), 'opening the current partner panel retains feedback');
        await clickText(view.node, '重试打开');
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="opened"]'));
        assert.equal(view.calls.avatar.length, 2);
        assert.equal(view.node.querySelector('textarea').value, '等待形象时写下的草稿');
        assert.equal(view.node.querySelector('[data-zhiyu-avatar-feedback="failed"]'), null);
      } finally { await view.close(); }
    });

    await t.test('Avatar connection failure offers the existing Nimi settings action and catches a rejected command', async () => {
      const view = await mount({ avatarReady: true, launchAvatar: () => { throw Object.assign(new Error('Caller bridge authorization failed'),
        { reasonCode: 'session-unavailable', actionHint: 'restart_desktop_supervised_app' }); } });
      try {
        await clickAvatar(view);
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="failed"]'));
        await clickText(view.node, '检查 Nimi');
        assert.equal(view.calls.openSettings, 1);
        assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, false);
        await act(async () => view.node.querySelector('[aria-label="关闭形象提示"]').click());
        assert.equal(view.node.querySelector('[data-zhiyu-avatar-feedback]'), null);
      } finally { await view.close(); }
    });

    await t.test('late Avatar failure from another partner cannot replace the current pending result', async () => {
      const first = deferred(), second = deferred();
      const view = await mount({ avatarReady: true, launchAvatar: input => input.evidence.conversation.agentHandle === agents[0].agentHandle ? first.promise : second.promise });
      try {
        await clickAvatar(view);
        await act(async () => view.navigation.push({ id: 'partner', agentHandle: agents[1].agentHandle }));
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-launch-entry="ready"]'));
        await clickAvatar(view);
        assert.equal(view.calls.avatar.length, 2);
        await act(async () => first.resolve(avatarFailure('old-partner-failure')));
        assert.ok(view.node.querySelector('[data-zhiyu-avatar-feedback="pending"]'));
        assert.doesNotMatch(view.node.textContent, /old-partner-failure/u);
        assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, true);
        await act(async () => second.resolve(avatarOpened));
        await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="opened"]'));
        assert.equal(view.navigation.getSnapshot().current.destination.agentHandle, agents[1].agentHandle);
      } finally { await view.close(); }
    });

    await t.test('changing conversation or unmounting fences an old Avatar response', async () => {
      const old = deferred(), current = deferred();
      let anchorId = 'anchor-A';
      const view = await mount({ avatarReady: true, anchor: () => anchorId, launchAvatar: input => input.evidence.conversation.conversationAnchorId === 'anchor-A' ? old.promise : current.promise });
      await clickAvatar(view);
      anchorId = 'anchor-new';
      await act(async () => view.navigation.push({ id: 'partner', agentHandle: agents[0].agentHandle, conversationAnchorId: anchorId }));
      await settle(() => view.node.querySelector('[data-zhiyu-avatar-launch-entry="ready"]') && !view.node.querySelector('[data-zhiyu-avatar-feedback]'));
      await clickAvatar(view);
      assert.equal(view.calls.avatar[1].evidence.conversation.conversationAnchorId, anchorId);
      await act(async () => old.resolve(avatarOpened));
      assert.ok(view.node.querySelector('[data-zhiyu-avatar-feedback="pending"]'));
      await view.close();
      await act(async () => current.reject(new Error('Late after unmount')));
      const fresh = await mount({ avatarReady: true, launchAvatar: () => avatarOpened });
      try { assert.equal(fresh.node.querySelector('[data-zhiyu-avatar-feedback]'), null); }
      finally { await fresh.close(); }
    });

    for (const change of ['account', 'bindings']) {
      await t.test(`changing ${change} invalidates a pending Avatar result even for the same partner`, async () => {
        const old = deferred(), current = deferred();
        let attempt = 0, viewKey = 'opaque-view-A';
        const view = await mount({ avatarReady: true, viewKey: () => viewKey,
          launchAvatar: () => ++attempt === 1 ? old.promise : current.promise });
        try {
          await clickAvatar(view);
          if (change === 'bindings') await view.replaceBindings();
          else {
            viewKey = 'opaque-view-B';
            await view.changeView();
          }
          await settle(() => !view.node.querySelector('[data-zhiyu-avatar-feedback]'));
          await clickAvatar(view);
          assert.equal(view.calls.avatar.length, 2);
          await act(async () => old.resolve(avatarFailure('old-session-failure')));
          assert.ok(view.node.querySelector('[data-zhiyu-avatar-feedback="pending"]'));
          assert.doesNotMatch(view.node.textContent, /old-session-failure/u);
          await act(async () => current.resolve(avatarOpened));
          await settle(() => view.node.querySelector('[data-zhiyu-avatar-feedback="opened"]'));
        } finally { await view.close(); }
      });
    }

    await t.test('declining an Avatar switch is a completed cancellation, not an error or a claim of existing presentation', async () => {
      const view = await mount({ avatarReady: true, launchAvatar: () => ({ state: 'blocked', reasonCode: 'zhiyu-display-cancelled',
        actionHint: 'keep_current_companion', message: 'Kept the current desktop companion.' }) });
      try {
        await clickAvatar(view);
        assert.ok(view.node.querySelector('[data-zhiyu-avatar-feedback="cancelled"]'));
        assert.equal(view.node.querySelector('[role="alert"]'), null);
        assert.match(view.node.textContent, /已取消这次展示/u);
        assert.doesNotMatch(view.node.textContent, /已保留|Kept the current/u);
        assert.equal(view.node.querySelector('[data-zhiyu-composer-tool="avatar"]').disabled, false);
        assert.equal(view.node.querySelector('textarea').value, '原来的问题');
      } finally { await view.close(); }
    });

    await t.test('reloading failed images is a read action, separate from conversation refresh or send', async () => {
      let retries = 0;
      let refreshes = 0;
      const view = await mount({ chat: { mediaReadError: 'failed' },
        onRetryMedia: () => { retries++; }, onRefresh: () => { refreshes++; } });
      try {
        await clickText(view.node, '重新加载图片');
        assert.equal(retries, 1);
        assert.equal(refreshes, 0);
        assert.equal(view.calls.send.length, 0);
        assert.equal(view.node.querySelector('textarea').disabled, false);
      } finally { await view.close(); }
    });

    await t.test('a busy rejection preserves text and image, and prepare never exposes recovery actions', async () => {
      const save = deferred();
      const view = await mount({ write: async value => { if (value.submission) await save.promise; },
        send: async () => { throw Object.assign(new Error('Busy'), { reasonCode: 'AGENT_BUSY' }); } });
      try {
        await attachImage(view.node);
        await act(async () => view.node.querySelector('[data-chat-composer-send]').click());
        await settle(() => view.node.querySelector('[data-zhiyu-composer-state="submitting"]'));
        assert.equal(view.calls.send.length, 0);
        assert.doesNotMatch(view.node.textContent, /上条消息尚未确认送达/u);
        await act(async () => save.resolve());
        await settle(() => view.calls.send.length === 1 && !view.node.querySelector('textarea').disabled);
        assert.equal(view.node.querySelector('textarea').value, '原来的问题');
        assert.match(view.node.textContent, /original\.png/u);
        assert.match(view.node.textContent, /伙伴正在处理另一条消息，输入已保留/u);
        assert.doesNotMatch(view.node.textContent, /消息尚未发送：暂时无法保存/u);
        assert.equal(view.records.get(draftPath(agents[0])).submission, null);
      } finally { await view.close(); }
    });

    for (const [reasonCode, expectedSetup] of [
      ['AI_CONFIG_NOT_FOUND', '在「伙伴中心」的「模型」中设置文本生成'],
      ['AI_CONFIG_INVALID', '检查伙伴模型'],
      ['ai-local-configuration-not-configured', '「AI 能力」'],
    ]) await t.test(`${reasonCode} explains setup and recovers the original request`, async () => {
      let configured = false;
      const view = await mount({ send: async () => {
        if (!configured) throw Object.assign(new Error(reasonCode), { reasonCode });
        return { turnId: 'accepted-after-setup' };
      } });
      try {
        await act(async () => view.node.querySelector('[data-chat-composer-send]').click());
        await settle(() => view.node.textContent.includes('原消息已保留，完成设置后可继续发送。'));
        assert.ok(view.node.textContent.includes(expectedSetup));
        assert.doesNotMatch(view.node.textContent, /暂未确认消息是否已受理/u);
        const original = view.records.get(draftPath(agents[0])).submission;
        assert.equal(original.text, '原来的问题');
        await clickText(view.node, '继续这条消息');
        await settle(() => view.node.textContent.includes('检查伙伴模型'));
        await clickText(view.node, '检查伙伴模型');
        assert.ok(view.node.querySelector('[data-zhiyu-agent-panel-tab="ai-config"]'));
        assert.equal(view.calls.openSettings, 0, 'configuration recovery stays in the partner model settings');
        assert.equal(view.calls.send.length, 2, 'opening setup must not send again');
        assert.deepEqual(view.records.get(draftPath(agents[0])).submission, original);
        configured = true;
        await clickText(view.node, '继续这条消息');
        await settle(() => view.records.get(draftPath(agents[0])).submission === null);
        assert.doesNotMatch(view.node.textContent, /原消息已保留，完成设置后可继续发送/u);
        assert.deepEqual(view.calls.send.map(request => request.requestId), [original.requestId, original.requestId, original.requestId]);
      } finally { await view.close(); }
    });

    await t.test('an in-flight send stays separate from unknown-admission recovery', async () => {
      const admission = deferred();
      const view = await mount({ send: () => admission.promise });
      try {
        await attachImage(view.node);
        await act(async () => view.node.querySelector('[data-chat-composer-send]').click());
        await settle(() => view.calls.send.length === 1);
        assert.doesNotMatch(view.node.textContent, /上条消息尚未确认送达/u);
        await act(async () => admission.reject(new Error('Transport unavailable')));
        await settle(() => view.node.textContent.includes('上条消息尚未确认送达'));
        const details = [...view.node.querySelectorAll('button')].find(button => button.textContent === '详情');
        await act(async () => details.click());
        assert.match(view.node.querySelector('blockquote').textContent, /原来的问题/u);
      } finally { await view.close(); }
    });

    for (const [label, reason] of [
      ['a diagnostic prefix', new Error('AGENT_BUSY: send result unavailable')],
      ['an uncertain interruption', Object.assign(new Error('Restarted'), { reasonCode: 'agent-busy',
        interruption: { cause: 'runtime-restart', resubmitDisposition: 'outcome-uncertain' } })],
    ]) await t.test(`Zhiyu keeps the same request for ${label}`, async () => {
      let first = true;
      const view = await mount({ send: async () => {
        if (first) { first = false; throw reason; }
        return { turnId: 'original-turn' };
      } });
      try {
        await act(async () => view.node.querySelector('[data-chat-composer-send]').click());
        await settle(() => view.calls.send.length === 1 && !view.node.querySelector('[data-zhiyu-composer-state="submitting"]'));
        assert.match(view.node.textContent, /上条消息尚未确认送达/u);
        assert.equal(view.records.get(draftPath(agents[0])).submission?.requestId, view.calls.send[0].requestId);
        await clickText(view.node, '继续这条消息');
        await settle(() => view.records.get(draftPath(agents[0])).submission === null);
        assert.equal(view.calls.send.length, 2);
        assert.deepEqual(view.calls.send[1], view.calls.send[0]);
      } finally { await view.close(); }
    });

    await t.test('taking back a pending message retains a separate newer draft', async () => {
      const view = await mount({ draft: '新的草稿', pending: { requestId: 'old-request', conversationAnchorId: 'anchor-A', text: '尚未确认的问题', artifactIds: [] } });
      try {
        await clickText(view.node, '取回文字作为草稿');
        assert.equal(view.node.querySelector('textarea').value, '新的草稿\n\n尚未确认的问题');
      } finally { await view.close(); }
    });

    await t.test('denied historical image reads clear the conversation while preserving the unsent draft', async () => {
      const artifactRead = deferred();
      let artifactRequested = false;
      const historicalText = 'Earlier private history';
      const original = { messageId: 'old-answer', turnId: 'old-turn', role: 'assistant', partial: false, quote: null,
        parts: [{ kind: 'text', text: historicalText }] };
      const image = { messageId: 'old-image', turnId: 'old-turn', role: 'assistant', partial: false, quote: null,
        parts: [{ kind: 'artifact-ref', artifactId: 'old-artifact', mediaKind: 'image', mimeType: 'image/png', displayName: null }] };
      const quote = { sourceMessageId: original.messageId, sourceRole: 'assistant', sourcePartial: false,
        format: 'nimi.quote-text.v1', startByte: 0, endByte: historicalText.length, text: historicalText };
      const turn = turnId => ({ turnId, status: 'completed', phase: 'completed', terminalReason: null, reasonCode: null,
        message: null, requestId: null, retryOfTurnId: null, inputTurnId: turnId, canRegenerate: false, origin: 'user' });
      const live = seedCanonicalConversationProjection({ conversationAnchorId: 'anchor-A', throughSequence: '20', truncatedBefore: true,
        state: { textTurnId: null, freeContactEnabled: false, maxFollowUpTurns: 8, pendingFollowUp: null },
        messages: [{ messageId: 'later-input', turnId: 'later-turn', role: 'user', partial: false, quote,
          parts: [{ kind: 'text', text: 'A later question' }] }], turns: [turn('later-turn')], actions: [], voices: [] });
      const view = await mount({ draft: '保留这条未发送的草稿',
        chat: projectZhiyuConversation({ agentHandle: agents[0].agentHandle, conversationAnchorId: 'anchor-A', projection: live }),
        readMessage: ({ messageId }) => {
          assert.equal(messageId, original.messageId);
          return { conversationAnchorId: 'anchor-A', readWatermark: '20', message: original,
            quoteText: historicalText, quoteFormat: 'nimi.quote-text.v1',
            window: { messages: [original, image], turns: [turn('old-turn')], actions: [], voices: [], truncatedBefore: false, truncatedAfter: true } };
        },
        readArtifact: ({ artifactId }) => {
          assert.equal(artifactId, 'old-artifact'); artifactRequested = true; return artifactRead.promise;
        },
      });
      try {
        await act(async () => view.node.querySelector('button[aria-label="定位被引用的消息"]').click());
        await settle(() => artifactRequested && view.node.querySelector('[data-canonical-message-id="old-answer"]'));
        const denial = Object.assign(new Error('access revoked'), { reasonCode: 'LOCAL_APP_ACCESS_DENIED' });
        await act(async () => { artifactRead.reject(denial); await new Promise(resolve => setImmediate(resolve)); });
        await settle(() => view.calls.accessInvalidations.length === 1);
        assert.equal(view.calls.accessInvalidations[0], denial);
        assert.equal(view.node.querySelector('[data-canonical-message-id]'), null);
        assert.doesNotMatch(view.node.textContent, /Earlier private history/u);
        assert.match(view.node.textContent, /当前无法访问这段对话/u);
        assert.equal(view.node.querySelector('textarea').disabled, true);
        assert.equal(view.node.querySelector('textarea').value, '保留这条未发送的草稿');
        assert.equal(view.calls.send.length, 0);
      } finally { await view.close(); }
    });

    for (const busy of [false, true]) await t.test(`attachment decoding protects newer text and quote on ${busy ? 'busy rejection' : 'admission'}`, async () => {
      const decoding = deferred();
      const admission = deferred();
      const originalFetch = globalThis.fetch;
      let decodingStarted = false;
      globalThis.fetch = async (resource, ...rest) => {
        if (String(resource).startsWith('data:image/') && !decodingStarted) {
          decodingStarted = true;
          return decoding.promise;
        }
        return originalFetch(resource, ...rest);
      };
      const messages = ['A', 'B'].map(suffix => ({ id: `source-${suffix}`, sessionId: 'anchor-A', targetId: agents[0].agentHandle,
        source: 'agent', role: 'agent', kind: 'text', text: `引用 ${suffix}`, status: 'complete', createdAt: '',
        metadata: { canonicalTurnId: `turn-${suffix}`, canonicalConversationAnchorId: 'anchor-A', canonicalPartial: false, canonicalMessageCommitted: true } }));
      const view = await mount({ send: () => admission.promise, chat: { messageCount: 2, messages }, readMessage: ({ messageId }) => {
        const source = messages.find(message => message.id === messageId);
        assert.ok(source);
        const message = { messageId, turnId: source.metadata.canonicalTurnId, role: 'assistant', partial: false, quote: null,
          parts: [{ kind: 'text', text: source.text }] };
        return { conversationAnchorId: 'anchor-A', readWatermark: '1', message, quoteText: source.text, quoteFormat: 'nimi.quote-text.v1',
          window: { messages: [message], turns: [], actions: [], voices: [], truncatedBefore: false, truncatedAfter: false } };
      } });
      const chooseQuote = async index => {
        const buttons = view.node.querySelectorAll('[data-message-toolbar] button[aria-label="引用回复"]');
        assert.ok(buttons[index]);
        assert.equal(buttons[index].disabled, false);
        await act(async () => buttons[index].click());
        await settle(() => view.node.querySelector('[data-canonical-quote-draft] summary')?.textContent === messages[index].text);
      };
      try {
        await attachImage(view.node);
        await chooseQuote(0);
        await act(async () => view.node.querySelector('[data-chat-composer-send]').click());
        await settle(() => decodingStarted);
        assert.equal(view.calls.send.length, 0);
        await type(view.node, '后写的新正文');
        await chooseQuote(1);
        await chooseQuote(0);
        await act(async () => decoding.resolve({ arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer }));
        await settle(() => view.calls.send.length === 1);
        assert.equal(view.calls.send[0].parts.find(part => part.kind === 'text').text, '原来的问题');
        assert.equal(view.calls.send[0].quote.sourceMessageId, 'source-A');
        assert.equal(view.node.querySelector('textarea').value, '后写的新正文');
        await act(async () => {
          if (busy) admission.reject(Object.assign(new Error('Busy'), { reasonCode: 'agent-busy' }));
          else admission.resolve({ turnId: 'accepted-turn' });
        });
        await settle(() => !view.node.querySelector('textarea').disabled);
        assert.equal(view.node.querySelector('textarea').value, '后写的新正文');
        assert.equal(view.node.querySelector('[data-canonical-quote-draft] summary')?.textContent, '引用 A');
        await settle(() => view.records.get(draftPath(agents[0])).quoteDraft?.input.sourceMessageId === 'source-A');
        assert.equal(view.records.get(draftPath(agents[0])).draft, '后写的新正文');
      } finally { globalThis.fetch = originalFetch; await view.close(); }
    });

    await t.test('late completion from a different partner cannot clear the current draft', async () => {
      const admission = deferred();
      const view = await mount({ send: () => admission.promise });
      try {
        await attachImage(view.node);
        await act(async () => view.node.querySelector('[data-chat-composer-send]').click());
        await settle(() => view.calls.send.length === 1);
        await act(async () => { await view.navigation.push({ id: 'partner', agentHandle: agents[1].agentHandle }); });
        await settle(() => !view.node.querySelector('textarea').disabled);
        assert.doesNotMatch(view.node.textContent, /original\.png/u, 'the previous partner image must not enter the new composer');
        await type(view.node, '留给第二位伙伴的草稿');
        await act(async () => admission.resolve({ turnId: 'accepted-turn' }));
        assert.equal(view.node.querySelector('textarea').value, '留给第二位伙伴的草稿');
        assert.equal(view.records.get(draftPath(agents[1])).draft, '留给第二位伙伴的草稿');
      } finally { await view.close(); }
    });

    await t.test('unsent images remain with their original partner when switching back', async () => {
      const view = await mount();
      try {
        await attachImage(view.node);
        await act(async () => { await view.navigation.push({ id: 'partner', agentHandle: agents[1].agentHandle }); });
        await settle(() => !view.node.querySelector('textarea').disabled);
        assert.doesNotMatch(view.node.textContent, /original\.png/u);
        await attachImage(view.node, 'second.png');
        await act(async () => { await view.navigation.push({ id: 'partner', agentHandle: agents[0].agentHandle }); });
        await settle(() => !view.node.querySelector('textarea').disabled);
        assert.match(view.node.textContent, /original\.png/u);
        assert.doesNotMatch(view.node.textContent, /second\.png/u);
      } finally { await view.close(); }
    });

    await t.test('draft save and regeneration failures remain visible', async () => {
      let unavailable = true;
      const view = await mount({ write: async () => { if (unavailable) throw new Error('Storage unavailable'); },
        allocateError: new Error('Request unavailable'), chat: { regenerateTurnId: 'earlier-turn' } });
      try {
        await type(view.node, '需要保存的草稿');
        assert.match(view.node.textContent, /草稿尚未保存/u);
        unavailable = false;
        await clickText(view.node, '重试保存');
        assert.doesNotMatch(view.node.textContent, /草稿尚未保存/u);
        await clickText(view.node, '重新回答原问题');
        assert.match(view.node.textContent, /消息尚未发送，原输入已保留/u);
        assert.equal(view.node.querySelector('textarea').value, '需要保存的草稿');
      } finally { await view.close(); }
    });

    await t.test('media can be stopped by its owner turn while the composer stays available', async () => {
      const view = await mount({ chat: { state: 'media-pending', messageCount: 1, messages: [{
        id: 'answer', sessionId: 'anchor-A', targetId: agents[0].agentHandle, source: 'agent', role: 'agent', kind: 'text',
        text: '文字已完成', status: 'complete', createdAt: '', metadata: { canonicalMediaRunning: true, canonicalTurnId: 'media-turn' },
      }] } });
      try {
        await clickText(view.node, '停止生成媒体');
        assert.deepEqual(view.calls.interrupt, [{ agentHandle: agents[0].agentHandle, conversationAnchorId: 'anchor-A', expectedTurnId: 'media-turn' }]);
        assert.equal(view.node.querySelector('textarea').disabled, false);
      } finally { await view.close(); }
    });

    await t.test('P1-01: cancelling voice transcription during delayed persistence suppresses send and preserves text draft', async () => {
      const prevMediaDevices = Object.getOwnPropertyDescriptor(dom.window.navigator, 'mediaDevices');
      const prevMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
      const makeRecorderEnv = () => {
        const track = Object.assign(new dom.window.EventTarget(), {
          readyState: 'live',
          stop() { this.readyState = 'ended'; },
        });
        const stream = Object.assign(new dom.window.EventTarget(), {
          active: true,
          getTracks() { return [track]; },
          getAudioTracks() { return [track]; },
        });
        Object.defineProperty(dom.window.navigator, 'mediaDevices', {
          configurable: true,
          value: { getUserMedia: async () => stream },
        });
        Object.defineProperty(globalThis, 'MediaRecorder', {
          configurable: true,
          writable: true,
          value: class {
            state = 'inactive';
            mimeType = 'audio/webm';
            ondataavailable = null;
            onerror = null;
            onstop = null;
            start() { this.state = 'recording'; }
            stop() {
              this.state = 'inactive';
              this.ondataavailable?.({ data: new dom.window.Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
              this.onstop?.();
            }
          },
        });
      };
      makeRecorderEnv();
      let persistGate = null;
      let persistBlocked = false;
      const view = await mount({
        draft: '未提交的文字草稿',
        transcribeVoice: async () => ({ text: '语音转写内容' }),
        write: async (value) => {
          if (persistGate && value?.submission) {
            persistBlocked = true;
            await persistGate.promise;
          }
        },
      });
      try {
        // 1. Cancel during delayed persistence -> 0 sends, UI draft & persisted draft both preserved!
        persistGate = deferred();
        const voiceBtn = () => view.node.querySelector('[data-chat-composer-voice="true"] button');
        await act(async () => voiceBtn().click());
        await settle(() => voiceBtn()?.getAttribute('aria-pressed') === 'true');
        await act(async () => voiceBtn().click());
        await settle(() => persistBlocked);
        assert.equal(view.calls.send.length, 0);
        const cancelBtn = view.node.querySelector('button[aria-label="取消转写"]');
        assert.ok(cancelBtn, 'expected 取消转写 button while transcribing/persisting');
        await act(async () => cancelBtn.click());
        await act(async () => persistGate.resolve());
        await settle(() => view.records.get(draftPath(agents[0])).submission === null);
        assert.equal(view.calls.send.length, 0);
        assert.equal(view.node.querySelector('textarea').value, '未提交的文字草稿');
        assert.equal(view.records.get(draftPath(agents[0])).draft, '未提交的文字草稿');

        // 2. Normal voice submit (not canceled) sends spoken text while still keeping unrelated text draft intact!
        persistGate = null;
        makeRecorderEnv();
        await act(async () => voiceBtn().click());
        await settle(() => voiceBtn()?.getAttribute('aria-pressed') === 'true');
        await act(async () => voiceBtn().click());
        await settle(() => view.calls.send.length === 1);
        assert.equal(view.calls.send[0].parts.find(part => part.kind === 'text').text, '语音转写内容');
        assert.equal(view.node.querySelector('textarea').value, '未提交的文字草稿');
        assert.equal(view.records.get(draftPath(agents[0])).draft, '未提交的文字草稿');
      } finally {
        await view.close();
        if (prevMediaDevices) Object.defineProperty(dom.window.navigator, 'mediaDevices', prevMediaDevices);
        else Reflect.deleteProperty(dom.window.navigator, 'mediaDevices');
        if (prevMediaRecorder) Object.defineProperty(globalThis, 'MediaRecorder', prevMediaRecorder);
        else Reflect.deleteProperty(globalThis, 'MediaRecorder');
      }
    });

    await t.test('P1-02: disconnecting transport while recording immediately stops microphone tracks before unmount', async () => {
      const prevMediaDevices = Object.getOwnPropertyDescriptor(dom.window.navigator, 'mediaDevices');
      const prevMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
      let trackStops = 0;
      const track = Object.assign(new dom.window.EventTarget(), {
        readyState: 'live',
        stop() { trackStops += 1; this.readyState = 'ended'; },
      });
      const stream = Object.assign(new dom.window.EventTarget(), {
        active: true,
        getTracks() { return [track]; },
        getAudioTracks() { return [track]; },
      });
      Object.defineProperty(dom.window.navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => stream },
      });
      Object.defineProperty(globalThis, 'MediaRecorder', {
        configurable: true,
        writable: true,
        value: class {
          state = 'inactive';
          mimeType = 'audio/webm';
          ondataavailable = null;
          onerror = null;
          onstop = null;
          start() { this.state = 'recording'; }
          stop() { this.state = 'inactive'; }
        },
      });
      const view = await mount({
        transcribeVoice: async () => ({ text: '不应发送' }),
      });
      try {
        const voiceBtn = () => view.node.querySelector('[data-chat-composer-voice="true"] button');
        await act(async () => voiceBtn().click());
        await settle(() => voiceBtn()?.getAttribute('aria-pressed') === 'true');
        assert.equal(trackStops, 0);

        // Disconnect main PC while component stays mounted -> microphone tracks must stop immediately!
        await view.setTransportConnected(false);
        assert.equal(view.node.querySelector('[data-chat-composer-voice="true"]'), null);
        assert.ok(trackStops >= 1, `expected microphone tracks to stop on disconnect, got ${trackStops}`);
        assert.equal(view.calls.send.length, 0);
      } finally {
        await view.close();
        if (prevMediaDevices) Object.defineProperty(dom.window.navigator, 'mediaDevices', prevMediaDevices);
        else Reflect.deleteProperty(dom.window.navigator, 'mediaDevices');
        if (prevMediaRecorder) Object.defineProperty(globalThis, 'MediaRecorder', prevMediaRecorder);
        else Reflect.deleteProperty(globalThis, 'MediaRecorder');
      }
    });

    await t.test('P1-02b: entering character discovery while recording immediately stops microphone tracks', async () => {
      const prevMediaDevices = Object.getOwnPropertyDescriptor(dom.window.navigator, 'mediaDevices');
      const prevMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
      let trackStops = 0;
      const track = Object.assign(new dom.window.EventTarget(), {
        readyState: 'live',
        stop() { trackStops += 1; this.readyState = 'ended'; },
      });
      const stream = Object.assign(new dom.window.EventTarget(), {
        active: true,
        getTracks() { return [track]; },
        getAudioTracks() { return [track]; },
      });
      Object.defineProperty(dom.window.navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => stream },
      });
      Object.defineProperty(globalThis, 'MediaRecorder', {
        configurable: true,
        writable: true,
        value: class {
          state = 'inactive';
          mimeType = 'audio/webm';
          ondataavailable = null;
          onerror = null;
          onstop = null;
          start() { this.state = 'recording'; }
          stop() { this.state = 'inactive'; }
        },
      });
      const view = await mount({
        transcribeVoice: async () => ({ text: '不应发送' }),
      });
      try {
        const voiceBtn = () => view.node.querySelector('[data-chat-composer-voice="true"] button');
        await act(async () => voiceBtn().click());
        await settle(() => voiceBtn()?.getAttribute('aria-pressed') === 'true');
        assert.equal(trackStops, 0);

        const discoverBtn = view.node.querySelector('button[aria-label="发现角色"]');
        assert.ok(discoverBtn, 'expected 发现角色 button on rail');
        await act(async () => discoverBtn.click());
        await settle(() => view.node.querySelector('[data-chat-composer-voice="true"]') === null);
        assert.ok(trackStops >= 1, `expected microphone tracks to stop on entering discovery, got ${trackStops}`);
        assert.equal(view.calls.send.length, 0);
      } finally {
        await view.close();
        if (prevMediaDevices) Object.defineProperty(dom.window.navigator, 'mediaDevices', prevMediaDevices);
        else Reflect.deleteProperty(dom.window.navigator, 'mediaDevices');
        if (prevMediaRecorder) Object.defineProperty(globalThis, 'MediaRecorder', prevMediaRecorder);
        else Reflect.deleteProperty(globalThis, 'MediaRecorder');
      }
    });

    await t.test('P1-01b: cancelling voice transcription during delayed persistence then switching partners cleans Partner A storage', async () => {
      const prevMediaDevices = Object.getOwnPropertyDescriptor(dom.window.navigator, 'mediaDevices');
      const prevMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
      const track = Object.assign(new dom.window.EventTarget(), {
        readyState: 'live',
        stop() { this.readyState = 'ended'; },
      });
      const stream = Object.assign(new dom.window.EventTarget(), {
        active: true,
        getTracks() { return [track]; },
        getAudioTracks() { return [track]; },
      });
      Object.defineProperty(dom.window.navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => stream },
      });
      Object.defineProperty(globalThis, 'MediaRecorder', {
        configurable: true,
        writable: true,
        value: class {
          state = 'inactive';
          mimeType = 'audio/webm';
          ondataavailable = null;
          onerror = null;
          onstop = null;
          start() { this.state = 'recording'; }
          stop() {
            this.state = 'inactive';
            this.ondataavailable?.({ data: new dom.window.Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }) });
            this.onstop?.();
          }
        },
      });
      const persistGate = deferred();
      let persistBlocked = false;
      const quotedMsg = {
        id: 'source-quote', sessionId: 'anchor-A', targetId: agents[0].agentHandle,
        source: 'agent', role: 'agent', kind: 'text', text: '保留的引用', status: 'complete', createdAt: '',
        metadata: { canonicalTurnId: 'turn-quote', canonicalConversationAnchorId: 'anchor-A', canonicalPartial: false, canonicalMessageCommitted: true },
      };
      const view = await mount({
        draft: '原伙伴文字草稿',
        chat: { messageCount: 1, messages: [quotedMsg] },
        readMessage: ({ messageId }) => {
          const message = { messageId, turnId: 'turn-quote', role: 'assistant', partial: false, quote: null, parts: [{ kind: 'text', text: quotedMsg.text }] };
          return {
            conversationAnchorId: 'anchor-A', readWatermark: '1', message, quoteText: quotedMsg.text, quoteFormat: 'nimi.quote-text.v1',
            window: { messages: [message], turns: [], actions: [], voices: [], truncatedBefore: false, truncatedAfter: false },
          };
        },
        transcribeVoice: async () => ({ text: '已取消的语音转写' }),
        write: async (value) => {
          if (value?.submission && !persistBlocked) {
            persistBlocked = true;
            await persistGate.promise;
          }
        },
      });
      try {
        const quoteBtn = view.node.querySelector('[data-message-toolbar] button[aria-label="引用回复"]');
        assert.ok(quoteBtn, 'expected 引用回复 button');
        await act(async () => quoteBtn.click());
        await settle(() => view.node.querySelector('[data-canonical-quote-draft] summary')?.textContent === '保留的引用');

        const voiceBtn = () => view.node.querySelector('[data-chat-composer-voice="true"] button');
        await act(async () => voiceBtn().click());
        await settle(() => voiceBtn()?.getAttribute('aria-pressed') === 'true');
        await act(async () => voiceBtn().click());
        await settle(() => persistBlocked);
        const cancelBtn = view.node.querySelector('button[aria-label="取消转写"]');
        assert.ok(cancelBtn, 'expected 取消转写 button');
        await act(async () => cancelBtn.click());
        // Switch immediately to Partner B BEFORE Partner A's delayed write resolves.
        await act(async () => { await view.navigation.push({ id: 'partner', agentHandle: agents[1].agentHandle }); });
        await settle(() => !view.node.querySelector('textarea').disabled);
        await act(async () => persistGate.resolve());
        await settle(() => view.records.get(draftPath(agents[0]))?.submission === null);
        assert.equal(view.calls.send.length, 0);
        assert.equal(view.records.get(draftPath(agents[0]))?.quoteDraft?.input.sourceMessageId, 'source-quote');
        // Switch back to Partner A: original draft AND quote preserved, no recovery prompt, composer enabled!
        await act(async () => { await view.navigation.push({ id: 'partner', agentHandle: agents[0].agentHandle }); });
        await settle(() => view.node.querySelector('textarea')?.value === '原伙伴文字草稿');
        await settle(() => view.node.querySelector('[data-canonical-quote-draft] summary')?.textContent === '保留的引用');
        assert.equal(view.calls.send.length, 0);
        assert.doesNotMatch(view.node.textContent, /继续这条消息/u);
        assert.equal(view.node.querySelector('textarea').disabled, false);
        assert.equal(view.records.get(draftPath(agents[0]))?.draft, '原伙伴文字草稿');
        assert.equal(view.records.get(draftPath(agents[0]))?.quoteDraft?.input.sourceMessageId, 'source-quote');
        assert.equal(view.records.get(draftPath(agents[0]))?.submission, null);
      } finally {
        await view.close();
        if (prevMediaDevices) Object.defineProperty(dom.window.navigator, 'mediaDevices', prevMediaDevices);
        else Reflect.deleteProperty(dom.window.navigator, 'mediaDevices');
        if (prevMediaRecorder) Object.defineProperty(globalThis, 'MediaRecorder', prevMediaRecorder);
        else Reflect.deleteProperty(globalThis, 'MediaRecorder');
      }
    });
  } finally {
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});

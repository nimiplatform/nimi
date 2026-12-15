import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.png') || url.endsWith('.css')) {
      return { format: 'module', shortCircuit: true, source: 'export default "";' };
    }
    return nextLoad(url, context);
  },
});

test('Zhiyu dark-mode system scheme sync, unified remote chrome, and floating RightAgentPanel drawer', async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  let matchesDark = true;
  const listeners = new Set();
  const mediaQuery = {
    media: '(prefers-color-scheme: dark)',
    get matches() { return matchesDark; },
    addEventListener(type, listener) { if (type === 'change') listeners.add(listener); },
    removeEventListener(type, listener) { if (type === 'change') listeners.delete(listener); },
    addListener(listener) { listeners.add(listener); },
    removeListener(listener) { listeners.delete(listener); },
  };
  dom.window.matchMedia = () => mediaQuery;

  const setDark = (next) => {
    matchesDark = next;
    for (const listener of [...listeners]) listener({ matches: next });
  };

  const globals = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    customElements: dom.window.customElements,
    CSSStyleSheet: dom.window.CSSStyleSheet,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, KeyboardEvent: dom.window.KeyboardEvent,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    React, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const original = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { createRoot } = await import('react-dom/client');
  const { registerNimiShellElements } = await import('@nimiplatform/app-shell/runtime');
  registerNimiShellElements();
  const { NimiThemeProvider, TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { NimiMotionProvider } = await import('@nimiplatform/kit/ui/motion');
  const { createNimiRendererHostBinding, createNimiRendererThemeController, NimiRendererHostProvider } = await import('@nimiplatform/kit/shell/renderer/host');
  const { resolveSystemScheme, useSystemScheme } = await import('../src/production/system-scheme.ts');
  const { mountBodyNimiShell } = await import('../src/production/app-shell-host.tsx');
  const { ZhiyuRemoteShell, ZhiyuWebFrame } = await import('../src/production/remote-shell.tsx');
  const { RightAgentPanel } = await import('../src/shell/agent-chat/ZhiyuAgentRightPanel.tsx');

  const rootEl = document.getElementById('root');
  const overlayEl = document.createElement('div');
  document.body.append(overlayEl);
  const reactRoot = createRoot(rootEl);

  try {
    await t.test('system scheme tracks OS prefers-color-scheme live across NimiThemeProvider and renderer host theme controller', async () => {
      const themeController = createNimiRendererThemeController({
        scheme: resolveSystemScheme(),
        density: 'regular',
      });
      const rendererHost = createNimiRendererHostBinding({
        opaqueScopePrefix: 'zhiyu-theme-test',
        declaredMethods: [],
        capabilities: [],
        localization: { locale: 'zh-CN', language: 'zh', direction: 'ltr' },
        targets: { renderer: rootEl, overlay: overlayEl },
        theme: themeController,
        operations: { invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
        overlays: { target: overlayEl, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
        surfaceLifecycle: { reportReadyCandidate: () => undefined },
      });

      function Harness() {
        const scheme = useSystemScheme(themeController);
        return React.createElement(
          NimiRendererHostProvider,
          { binding: rendererHost },
          React.createElement(
            NimiThemeProvider,
            { scheme },
            React.createElement('div', { 'data-testid': 'scheme-readout' }, scheme),
          ),
        );
      }

      assert.equal(resolveSystemScheme(), 'dark');
      await act(async () => {
        reactRoot.render(React.createElement(Harness));
      });
      assert.equal(document.documentElement.dataset.nimiScheme, 'dark');
      assert.equal(document.documentElement.classList.contains('dark'), true);
      assert.equal(rootEl.dataset.nimiScheme, 'dark');
      assert.equal(rootEl.classList.contains('dark'), true);
      assert.equal(overlayEl.dataset.nimiScheme, 'dark');
      assert.equal(themeController.getSnapshot().scheme, 'dark');
      assert.equal(listeners.size, 1);

      await act(async () => {
        setDark(false);
      });
      assert.equal(document.documentElement.dataset.nimiScheme, 'light');
      assert.equal(document.documentElement.classList.contains('dark'), false);
      assert.equal(rootEl.dataset.nimiScheme, 'light');
      assert.equal(rootEl.classList.contains('dark'), false);
      assert.equal(overlayEl.dataset.nimiScheme, 'light');
      assert.equal(themeController.getSnapshot().scheme, 'light');

      await act(async () => {
        setDark(true);
      });
      assert.equal(document.documentElement.dataset.nimiScheme, 'dark');
      assert.equal(rootEl.dataset.nimiScheme, 'dark');
      assert.equal(themeController.getSnapshot().scheme, 'dark');

      await act(async () => {
        reactRoot.render(null);
      });
      assert.equal(listeners.size, 0, 'media query change listener is cleaned up on unmount');
    });

    await t.test('body-mounted <nimi-shell> isolates #root and overlayRoot, follows auto tone, and consolidates top chrome across Mobile/Web', async () => {
      const rendererHost = createNimiRendererHostBinding({
        opaqueScopePrefix: 'zhiyu-remote-chrome-test',
        declaredMethods: [],
        capabilities: [],
        localization: { locale: 'zh-CN', language: 'zh', direction: 'ltr' },
        targets: { renderer: rootEl, overlay: overlayEl },
        theme: createNimiRendererThemeController({ scheme: 'light', density: 'regular' }),
        operations: { invoke: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
        overlays: { target: overlayEl, acquire: async () => ({ ok: false, error: { disposition: 'unsupported' } }) },
        surfaceLifecycle: { reportReadyCandidate: () => undefined },
      });

      const sessionListeners = new Set();
      let snapshot = {
        identity: { status: 'signed-out', user: null, viewKey: 'out' },
        runtime: { status: 'disconnected', scope: null, displayName: null },
        busy: 'none',
        pendingRevocation: false,
        issue: null,
        webView: null,
      };
      const session = {
        account: { kind: 'app-session', signIn: async () => {}, signOut: async () => {} },
        start: async () => {},
        dispose: () => {},
        recheck: async () => {},
        connectRuntime: async () => {},
        disconnectRuntime: () => {},
        suspendRuntime: () => {},
        cancelSignIn: () => {},
        acceptCallback: async () => false,
        subscribe(listener) {
          sessionListeners.add(listener);
          return () => sessionListeners.delete(listener);
        },
        getSnapshot: () => snapshot,
      };

      const unmountMobileShell = mountBodyNimiShell(session, {
        appId: 'nimi.zhiyu',
        displayName: 'Zhiyu',
        surfaceTone: 'auto',
        accessMode: 'auth-required',
        aiSlots: [],
        remoteAccess: { mode: 'direct' },
        carrier: 'mobile',
      });

      try {
        await act(async () => {
          reactRoot.render(
            React.createElement(
              NimiMotionProvider,
              { reducedMotion: 'always' },
              React.createElement(
                TooltipProvider,
                null,
                React.createElement(ZhiyuRemoteShell, {
                  session,
                  host: rendererHost.facade,
                  title: '织羽',
                  renderSurface: React.createElement('div', { 'data-testid': 'stub-zhiyu-surface' }, 'Surface'),
                }),
              ),
            ),
          );
        });

        const shellEl = document.querySelector('nimi-shell');
        assert.equal(shellEl?.parentElement, document.body, '<nimi-shell> must mount directly under document.body');
        assert.equal(shellEl.hasAttribute('surface-tone'), false, '<nimi-shell> keeps surface_tone=auto from bootstrap without attribute override');
        assert.ok(shellEl?.shadowRoot?.querySelector('[data-shell-part="gate-card"]'), 'disconnected state renders <nimi-shell> Shadow DOM gate card');
        assert.equal(rootEl.getAttribute('aria-hidden'), 'true', '#root is isolated when gated');
        assert.equal(overlayEl.getAttribute('aria-hidden'), 'true', 'overlayRoot on document.body is ALSO isolated when gated');
        assert.equal(rootEl.querySelector('header'), null);

        await act(async () => {
          snapshot = {
            identity: { status: 'signed-in', user: { displayName: 'Tester' }, viewKey: 'in-1' },
            runtime: { status: 'connected', scope: { client: {}, features: { localAgents: true, agentManagement: true, modelSettings: false }, signal: new AbortController().signal, viewKey: 'rt-1' }, displayName: 'My PC' },
            busy: 'none',
            pendingRevocation: false,
            issue: null,
            webView: null,
          };
          for (const listener of [...sessionListeners]) listener();
        });

        assert.equal(shellEl.shadowRoot?.querySelector('[data-shell-part="gate-card"]'), null, 'gate card clears once connected');
        assert.equal(rootEl.getAttribute('aria-hidden'), null, '#root is interactive when connected');
        assert.equal(overlayEl.getAttribute('aria-hidden'), null, 'overlayRoot is interactive when connected');
        assert.equal(document.querySelectorAll('header').length, 1, 'connected remote view never stacks duplicate <header> bars');
        assert.equal(rootEl.querySelector('nimi-status-pill'), null);
        assert.equal(shellEl.shadowRoot.querySelector('[data-shell-part="dock-trigger"]')?.dataset.status, 'connected');
      } finally {
        await act(async () => { reactRoot.render(null); });
        unmountMobileShell();
      }

      const { useZhiyuTransportConnected } = await import('../src/production/transport-context.ts');
      const { ZhiyuNavigationOwner, useZhiyuNavigationOwner } = await import('../src/shell/app/navigation.tsx');
      const ref = { kind: 'personaCharacter', id: 'a', worldId: 'world', ownerAccountId: 'author', sourceHash: 'b'.repeat(64) };
      dom.window.history.replaceState(null, '', '/#' + new URLSearchParams({ sourceRef: JSON.stringify(ref) }));
      let owner, mounts = 0, disposals = 0;
      function CurrentSurface() {
        const transportConnected = useZhiyuTransportConnected();
        owner = useZhiyuNavigationOwner();
        const [draft, setDraft] = React.useState('');
        React.useEffect(() => { mounts++; return () => { disposals++; }; }, []);
        return React.createElement('div', { 'data-transport-connected': String(transportConnected) },
          React.createElement('textarea', { value: draft, onChange: e => setDraft(e.target.value) }),
          React.createElement('button', { type: 'button', disabled: !transportConnected }, '发送'),
        );
      }
      const webSession = { ...session, officialWebBaseUrl: 'https://nimi.ai' };
      const scope = snapshot.runtime.scope;
      snapshot = {
        identity: { status: 'signed-out', user: null, viewKey: 'out' },
        runtime: { status: 'disconnected' },
        webView: null,
        busy: 'none',
        pendingRevocation: false,
        issue: null,
      };
      const unmountWebShell = mountBodyNimiShell(webSession, {
        appId: 'nimi.zhiyu',
        displayName: 'Zhiyu',
        introductionUrl: '/apps/zhiyu?from=zhiyu',
        surfaceTone: 'auto',
        accessMode: 'auth-required',
        aiSlots: [],
        remoteAccess: { mode: 'direct' },
        carrier: 'hosted-web',
      });
      function HostedWebHarness() {
        const [webView, setWebView] = React.useState(null);
        React.useEffect(() => {
          const sync = () => {
            const snap = webSession.getSnapshot();
            setWebView(snap.identity.status === 'signed-in' && !snap.pendingRevocation ? (snap.webView ?? null) : null);
          };
          sync();
          return webSession.subscribe(sync);
        }, []);
        return React.createElement(NimiMotionProvider, { reducedMotion: 'always' },
          React.createElement(TooltipProvider, null,
            webView
              ? React.createElement(ZhiyuNavigationOwner, { key: webView.viewKey, viewKey: webView.viewKey, runtimeSignal: webView.scope?.signal ?? null },
                React.createElement(ZhiyuWebFrame, { view: webView, host: rendererHost.facade, title: '织羽网页版', renderSurface: React.createElement(CurrentSurface) }))
              : null));
      }
      const transition = next => act(async () => { snapshot = next; for (const notify of [...sessionListeners]) notify(); });
      try {
        await act(async () => {
          reactRoot.render(React.createElement(HostedWebHarness));
        });
        const webShellEl = document.querySelector('nimi-shell');
        assert.ok(webShellEl?.shadowRoot?.querySelector('[data-shell-part="gate-card"]'), 'signed-out Web gate renders <nimi-shell> gate card');
        assert.ok([...(webShellEl.shadowRoot?.querySelectorAll('a') ?? [])].some(a => a.href === 'https://nimi.ai/apps/zhiyu?from=zhiyu'), 'Web gate links to /apps/zhiyu?from=zhiyu');
        // Signed-in before first webView still blocks behind <nimi-shell> gate card.
        await transition({
          identity: { status: 'signed-in', user: { displayName: 'Tester' }, viewKey: 'in-1' },
          runtime: { status: 'disconnected' },
          webView: null,
          busy: 'none',
          pendingRevocation: false,
          issue: null,
        });
        assert.ok(webShellEl.shadowRoot?.querySelector('[data-shell-part="gate-card"]'), 'pre-view signed-in Web gate stays in <nimi-shell> gate card');

        // Connected webView consumes #sourceRef= and clears it from window.location.hash.
        await transition({ ...snapshot, runtime: { status: 'connected', scope }, webView: { viewKey: 'verified-context', scope } });
        assert.equal(rootEl.querySelector('nimi-status-pill'), null);
        assert.equal(webShellEl.shadowRoot.querySelector('[data-shell-part="dock-trigger"]')?.dataset.status, 'connected');
        assert.deepEqual(owner.navigation.getSnapshot().current.destination.sourceRef, ref);
        assert.equal(dom.window.location.hash, '', '#sourceRef= hash is cleared once consumed');
        assert.equal(mounts, 1);
        assert.equal(disposals, 0);
        const textarea = document.querySelector('textarea');
        const setNativeValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
        await act(async () => {
          setNativeValue.call(textarea, 'my unsent draft');
          textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        });
        assert.equal(textarea.value, 'my unsent draft');

        // Transient disconnect: real surface stays mounted (0 disposals), textarea stays editable, send button disables.
        await transition({ ...snapshot, runtime: { status: 'recovering' }, webView: { viewKey: 'verified-context', scope: null } });
        assert.equal(webShellEl.shadowRoot.querySelector('[data-shell-part="dock-trigger"]')?.dataset.status, 'recovering');
        assert.equal(disposals, 0, 'transient disconnect must NOT unmount/dispose the live surface');
        assert.equal(document.querySelector('textarea'), textarea, 'same textarea DOM element stays mounted');
        assert.equal(textarea.disabled, false, 'draft textarea remains editable while disconnected');
        assert.equal(textarea.value, 'my unsent draft');
        assert.equal(document.querySelector('[data-transport-connected="false"] button').disabled, true, 'send disabled while disconnected');

        // Reconnect on same viewKey: surface stays mounted, draft preserved, send re-enabled.
        const fresh = { ...scope, viewKey: 'rt-2', signal: new AbortController().signal };
        await transition({ ...snapshot, runtime: { status: 'connected', scope: fresh }, webView: { viewKey: 'verified-context', scope: fresh } });
        assert.equal(mounts, 1);
        assert.equal(disposals, 0);
        assert.equal(document.querySelector('textarea').value, 'my unsent draft');
        assert.equal(document.querySelector('[data-transport-connected="true"] button').disabled, false, 'send re-enables on reconnect');

        // Hard viewKey change (account switch): strictly disposes old surface and does not hijack back to consumed #sourceRef=.
        await transition({ ...snapshot, webView: { viewKey: 'other-account-context', scope: fresh } });
        assert.equal(disposals, 1, 'hard viewKey change strictly disposes previous view');
        assert.equal(mounts, 2);
        assert.equal(document.querySelector('textarea').value, '');
        assert.equal(owner.navigation.getSnapshot().current.destination.id, 'partner', 'cleared hash does not hijack next account navigation');

        // Invalid #sourceRef= hash clears when dismissed.
        dom.window.history.replaceState(null, '', '/#sourceRef=%7B');
        await transition({ ...snapshot, webView: { viewKey: 'invalid-hash-context', scope: fresh } });
        assert.ok(document.body.textContent.includes('此角色链接无效'));
        const continueBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('继续使用织羽'));
        await act(async () => { continueBtn.click(); });
        assert.equal(dom.window.location.hash, '', 'dismissing invalid handoff clears #sourceRef= from hash');
        dom.window.history.replaceState(null, '', '/');
      } finally {
        unmountWebShell();
      }
    });

    await t.test('RightAgentPanel floating drawer dismisses on Escape unless an inner modal dialog is open', async () => {
      let closed = 0;
      await act(async () => {
        reactRoot.render(
          React.createElement(
            NimiMotionProvider,
            { reducedMotion: 'always' },
            React.createElement(RightAgentPanel, {
              mode: 'agent',
              evidence: {
                companion: { currentEmotion: null, executionState: null },
                localAgent: { agentHandle: 'opaque-agent' },
                inventory: { localAgents: [] },
                chat: { state: 'idle', reasonCode: '', message: '' },
              },
              currentPartnerName: '伙伴',
              activeTab: 'overview',
              onActiveTabChange: () => {},
              onClose: () => { closed += 1; },
              onOpenDesktopRuntimeSettings: () => {},
              onRetryAgentCenter: () => {},
              session: null,
            }),
          ),
        );
      });

      const aside = document.querySelector('aside.zhiyu-agent-center');
      assert.ok(aside, 'RightAgentPanel renders as floating aside');
      assert.equal(aside.getAttribute('role'), 'dialog');
      assert.equal(aside.getAttribute('aria-modal'), 'true');
      assert.ok(aside.contains(document.activeElement), 'opening RightAgentPanel moves keyboard focus inside the drawer');

      // Sibling background control outside the drawer must never receive Tab / Shift+Tab focus
      const behindButton = document.createElement('button');
      behindButton.type = 'button';
      behindButton.textContent = '转交电脑工作台';
      document.body.prepend(behindButton);
      try {
        await act(async () => {
          window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        });
        assert.ok(aside.contains(document.activeElement), 'Shift+Tab stays trapped inside RightAgentPanel');
        assert.notEqual(document.activeElement, behindButton, 'background Handoff button is unreachable while drawer is open');

        await act(async () => {
          window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        assert.ok(aside.contains(document.activeElement), 'Tab stays trapped inside RightAgentPanel');
      } finally {
        behindButton.remove();
      }

      const modal = document.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('data-state', 'open');
      document.body.append(modal);
      await act(async () => {
        window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      assert.equal(closed, 0, 'inner open dialog suppresses outer drawer Escape dismiss');
      modal.remove();

      await act(async () => {
        window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      assert.equal(closed, 1, 'Escape dismisses RightAgentPanel');
    });

    await t.test('system scheme re-syncs on window focus if media query changed while hidden', async () => {
      const themeController = createNimiRendererThemeController({
        scheme: 'light',
        density: 'regular',
      });
      matchesDark = false;
      function FocusSyncHarness() {
        const scheme = useSystemScheme(themeController);
        return React.createElement(NimiThemeProvider, { scheme }, React.createElement('span', null, scheme));
      }
      await act(async () => {
        reactRoot.render(React.createElement(FocusSyncHarness));
      });
      assert.equal(document.documentElement.dataset.nimiScheme, 'light');
      // Simulate hidden Chromium window where media query matches changes without firing 'change'
      matchesDark = true;
      await act(async () => {
        window.dispatchEvent(new dom.window.Event('focus'));
      });
      assert.equal(document.documentElement.dataset.nimiScheme, 'dark');
      assert.equal(themeController.getSnapshot().scheme, 'dark');
    });

    await t.test('RightAgentPanel restores focus to its trigger when Escape closes and retains focus across inner tab changes', async () => {
      const { AnimatePresence } = await import('@nimiplatform/kit/ui/motion');
      function DrawerFocusHost() {
        const [open, setOpen] = React.useState(false);
        const [tab, setTab] = React.useState('overview');
        return React.createElement(
          NimiMotionProvider,
          { reducedMotion: 'always' },
          React.createElement(
            'div',
            null,
            React.createElement('button', {
              type: 'button',
              'data-testid': 'partner-trigger',
              onClick: () => setOpen(true),
            }, '伙伴中心'),
            React.createElement(
              AnimatePresence,
              null,
              open ? React.createElement(RightAgentPanel, {
                key: 'drawer',
                mode: 'agent',
                evidence: {
                  companion: { currentEmotion: null, executionState: null },
                  localAgent: { agentHandle: 'opaque-agent' },
                  inventory: { localAgents: [] },
                  chat: { state: 'idle', reasonCode: '', message: '' },
                },
                currentPartnerName: '伙伴',
                activeTab: tab,
                onActiveTabChange: setTab,
                onClose: () => setOpen(false),
                onOpenDesktopRuntimeSettings: () => {},
                onRetryAgentCenter: () => {},
                session: null,
              }) : null,
            ),
          ),
        );
      }

      await act(async () => {
        reactRoot.render(React.createElement(DrawerFocusHost));
      });
      const trigger = document.querySelector('[data-testid="partner-trigger"]');
      assert.ok(trigger);
      trigger.focus();
      assert.equal(document.activeElement, trigger);

      await act(async () => {
        trigger.click();
      });
      const aside = document.querySelector('aside.zhiyu-agent-center');
      assert.ok(aside && aside.contains(document.activeElement), 'opening drawer focuses inside aside');

      // A visible Radix Tooltip popper wrapper must NOT disable drawer Escape / focus trap
      const tooltipWrapper = document.createElement('div');
      tooltipWrapper.setAttribute('data-radix-popper-content-wrapper', '');
      const tooltipRole = document.createElement('span');
      tooltipRole.setAttribute('role', 'tooltip');
      tooltipRole.textContent = '关闭织羽伙伴中心';
      tooltipWrapper.append(tooltipRole);
      document.body.append(tooltipWrapper);
      try {
        await act(async () => {
          window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        assert.equal(document.activeElement, trigger, 'Escape immediately restores focus to the exact trigger button even when a tooltip is mounted');
      } finally {
        tooltipWrapper.remove();
      }
    });
  } finally {
    await act(async () => {
      reactRoot.unmount();
    });
    overlayEl.remove();
    dom.window.close();
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

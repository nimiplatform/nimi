import * as bridge from '../src/core/renderer-bridge.js';
import * as agentLoader from '../src/browser/center-loader.js';
import { FORBIDDEN_PRIMARY_UI_JARGON } from '../src/core/i18n.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import {
  NimiShellCustomElement,
  registerNimiShellElements,
  type NimiAppSession,
  type NimiAppSessionSnapshot,
  type NimiShellBootstrap,
  type NimiShellTunnelStatus,
  type NimiShellTunnelTransport,
} from '../src/runtime.js';
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  requireNimiRuntime,
  waitForNimiShell,
} from '../src/index.js';

interface MockSessionController {
  readonly session: NimiAppSession;
  readonly signIn: ReturnType<typeof vi.fn>;
  readonly signOut: ReturnType<typeof vi.fn>;
  readonly connectRuntime: ReturnType<typeof vi.fn>;
  readonly disconnectRuntime: ReturnType<typeof vi.fn>;
  readonly recheck: ReturnType<typeof vi.fn>;
  setSnapshot(next: NimiAppSessionSnapshot): void;
}

function createMockSession(initial: NimiAppSessionSnapshot): MockSessionController {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const signIn = vi.fn(async () => {});
  const signOut = vi.fn(async () => {
    setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
  });
  const connectRuntime = vi.fn(async () => {});
  const disconnectRuntime = vi.fn(() => {
    setSnapshot({
      ...snapshot,
      runtime: { status: 'disconnected', reason: 'manual-disconnect', displayName: snapshot.runtime.displayName },
      view: null,
      webView: null,
      issue: null,
    });
  });
  const recheck = vi.fn(async () => {});

  function setSnapshot(next: NimiAppSessionSnapshot) {
    snapshot = Object.freeze(next);
    for (const listener of listeners) listener();
  }

  const session: NimiAppSession = Object.freeze({
    officialWebBaseUrl: 'https://nimi.ai',
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: async () => {},
    acceptCallback: async () => false,
    recheck,
    connectRuntime,
    cancelSignIn: () => {},
    disconnectRuntime,
    suspendRuntime: () => {},
    account: { kind: 'app-session' as const, signIn, signOut },
    dispose: () => {
      listeners.clear();
    },
  });

  return { session, signIn, signOut, connectRuntime, disconnectRuntime, recheck, setSnapshot };
}

function mountBootstrap(bootstrap: NimiShellBootstrap): void {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'nimi-shell-bootstrap';
  script.textContent = JSON.stringify(bootstrap);
  document.head.appendChild(script);
}

/** Collects all primary visible text inside a ShadowRoot, excluding `<details data-shell-part="technical-details">`. */
function getPrimaryVisibleText(shadowRoot: ShadowRoot): string {
  const chunks: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      for (const child of Array.from(node.childNodes)) walk(child);
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (el.tagName === 'DETAILS' && el.getAttribute('data-shell-part') === 'technical-details') {
        // Summary title itself ("Technical details" / "技术详情") IS visible; exclude the folded body!
        const summary = el.querySelector('summary');
        if (summary?.textContent) chunks.push(summary.textContent);
        return;
      }
      if (el.classList.contains('hidden')) return;
      for (const child of Array.from(el.childNodes)) walk(child);
      return;
    }
    if (node.nodeType === Node.TEXT_NODE && node.textContent) {
      chunks.push(node.textContent);
    }
  };
  walk(shadowRoot);
  return chunks.join(' ');
}

function assertNoForbiddenJargon(shadowRoot: ShadowRoot, context: string): void {
  const primaryText = getPrimaryVisibleText(shadowRoot);
  for (const term of FORBIDDEN_PRIMARY_UI_JARGON) {
    const regex = new RegExp(`\\b${term.replace(/\s+/gu, '\\s+')}\\b`, 'i');
    expect(primaryText, `Forbidden jargon "${term}" leaked in primary UI (${context}): "${primaryText}"`).not.toMatch(regex);
  }
}

function assertNoInlineStylesOrStyleTags(shadowRoot: ShadowRoot): void {
  expect(shadowRoot.querySelectorAll('style').length).toBe(0);
  expect(shadowRoot.querySelectorAll('[style]').length).toBe(0);
  expect(shadowRoot.adoptedStyleSheets.length).toBeGreaterThanOrEqual(2);
}

const dummyClient = {} as unknown as NimiAppRuntimeClient;

describe('<nimi-shell> lifecycle, states, i18n, and isolation', () => {
  beforeEach(() => {
    registerNimiShellElements();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.setAttribute('lang', 'en');
    document.documentElement.style.removeProperty('--nimi-shell-tone');
    document.documentElement.style.removeProperty('--nimi-shell-accent');
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  function mountWithFeatures(
    features: { modelSettings: boolean; localAgents: boolean; agentManagement: boolean },
    desktop = false,
    aiSlots: NimiShellBootstrap['aiSlots'] = [{ slotId: 'main', capabilityContract: 'text.generate' }],
  ) {
    const get = vi.fn(async () => ({ revision: '0', config: null, effectiveSelections: [] }));
    const listOptions = vi.fn(async ({ kind }) => ({ kind, options: [], truncated: false }));
    const listReferences = vi.fn(async () => [{ displayName: 'River', agentHandle: 'session-a' }]);
    const open = vi.fn(async () => ({ conversationAnchorId: 'partner_context' }));
    const getIntroduction = vi.fn(async () => ({ voiceSampleUrl: null }));
    const submit = vi.fn();
    const managerSnapshot = vi.fn(async () => { throw new Error('Manager unavailable'); });
    const client = {
      conversation: { open }, agents: { listReferences, getIntroduction }, aiConfig: { get, listOptions },
      ai: { scenarioJobs: { submit } }, agentConfigure: { manager: { snapshot: managerSnapshot } },
    } as unknown as NimiAppRuntimeClient;
    const scope = { client, features, signal: new AbortController().signal, viewKey: 'conn-1' };
    mountBootstrap({ appId: 'test.center', aiSlots });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'A' }, viewKey: 'id', signal: new AbortController().signal },
      runtime: { status: 'connected', scope }, view: { viewKey: 'view', scope }, webView: { viewKey: 'view', scope },
      busy: 'none', issue: null, pendingRevocation: false, revoked: false,
    });
    shell.attachSession(desktop ? { ...mock.session, account: { kind: 'home-managed', openAccountOwner: vi.fn() } } : mock.session, { autoStart: false });
    document.body.append(shell);
    return { shell, mock, get, listOptions, listReferences, open, shadow: shell.shadowRoot!, getIntroduction, submit, managerSnapshot };
  }

  it('does not probe namespaces without coverage or assume a slot declaration grants access', async () => {
    const load = vi.spyOn(agentLoader, 'loadAgentCenter');
    const { shell, get, listOptions, listReferences, shadow } = mountWithFeatures({
      modelSettings: false, localAgents: false, agentManagement: true,
    });
    shell.openCenter({ section: 'models', slotId: 'main' });
    await shell.refreshSlots();
    expect(get).not.toHaveBeenCalled();
    expect(listOptions).not.toHaveBeenCalled();
    expect(shadow.querySelector('.center-models')).toBeNull();
    shell.openCenter({ section: 'agents' });
    expect(shadow.textContent).toContain('Partner selection is unavailable');
    expect(listReferences).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it('reads lightweight partners only on demand and never loads Kit for a local-only viewer', async () => {
    const load = vi.spyOn(agentLoader, 'loadAgentCenter');
    const { shell, shadow, listReferences } = mountWithFeatures({
      modelSettings: true, localAgents: true, agentManagement: false,
    });
    shell.openCenter();
    expect(listReferences).not.toHaveBeenCalled();
    shadow.querySelector<HTMLButtonElement>('.center-tab[data-section="agents"]')!.click();
    await vi.waitFor(() => expect(shadow.textContent).toContain('River'));
    expect(shadow.querySelector('dialog')?.dataset.wide).toBe('false');
    expect(shadow.querySelector('.partner-avatar')?.textContent).toBe('R');
    expect(shadow.querySelector('.center-agents h2')).toBeNull();
    expect(load).not.toHaveBeenCalled();
    shell.setAttribute('hide-agents', '');
    expect(shadow.querySelector('.center-agents')).toBeNull();
  });

  it('opens Home for a lightweight partner only on activation, using the current conversation anchor', async () => {
    const send = vi.spyOn(bridge, 'openDesktopIntent').mockResolvedValue({
      status: 'accepted', confirmation: 'desktop-accepted', bridgeId: 'home', requestId: 'test', appliedTarget: 'open-agent-center',
    });
    const { shell, shadow, open } = mountWithFeatures({
      modelSettings: false, localAgents: true, agentManagement: false,
    }, true);
    shell.openCenter({ section: 'agents' });
    await vi.waitFor(() => expect(shadow.querySelector('.partner-row button')).not.toBeNull());
    expect(open).not.toHaveBeenCalled();
    shadow.querySelector<HTMLButtonElement>('.partner-row button')!.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({
      intent: { kind: 'open-agent-center', conversationAnchorId: 'partner_context' },
    }));
    expect(open).toHaveBeenCalledWith({ agentHandle: 'session-a' });
  });

  it.each([
    ['connection-menu', 'connection-popover'],
    ['access-scope', 'access-popover'],
  ])('opens Connections & access from the desktop %s without choosing a source', async (action, panel) => {
    const send = vi.spyOn(bridge, 'openDesktopIntent').mockResolvedValue({
      status: 'accepted', confirmation: 'desktop-accepted', bridgeId: 'home', requestId: 'test', appliedTarget: 'open-connections',
    });
    const { shell, shadow } = mountWithFeatures({ modelSettings: true, localAgents: false, agentManagement: false }, true);
    shell.openCenter();
    shadow.querySelector<HTMLButtonElement>(`[data-shell-action="${action}"]`)!.click();
    const popover = shadow.querySelector<HTMLElement>(`[data-shell-part="${panel}"]`)!;
    Array.from(popover.querySelectorAll('button')).find(button => button.textContent?.includes('Manage access in Nimi Home'))!.click();
    expect(send).toHaveBeenCalledExactlyOnceWith({ intent: { kind: 'open-connections' } });
    await vi.waitFor(() => expect(shadow.querySelector(`[data-shell-part="${panel}"]`)).toBeNull());
  });

  it('gives the manual destination when Home cannot open Connections & access', async () => {
    vi.spyOn(bridge, 'openDesktopIntent').mockRejectedValue(new Error('Home unavailable'));
    const { shell, shadow } = mountWithFeatures({ modelSettings: true, localAgents: false, agentManagement: false }, true);
    shell.openCenter();
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="access-scope"]')!.click();
    shadow.querySelector<HTMLButtonElement>('[data-shell-part="access-popover"] button.summary-action')!.click();
    await vi.waitFor(() => expect(shadow.querySelector('[role="alert"]')?.textContent).toContain('Connections & access'));
  });

  it('keeps connection and access scope popovers actionable without a redundant Overview tab in a single-slot AI-only view', () => {
    const { shell, shadow } = mountWithFeatures({ modelSettings: true, localAgents: false, agentManagement: false });
    shell.openCenter();
    // Single-slot AI-only App opens directly in models with a quiet header title (no redundant Overview tab).
    expect(shadow.querySelector('dialog')?.dataset.section).toBe('models');
    expect(shadow.querySelector('.center-tabs, .center-nav, .card-header, .details-box')).toBeNull();
    expect(shadow.querySelector('.center-head-title')?.textContent).toBe('AI Models');
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="connection-menu"]')!.click();
    expect(shadow.querySelector('[data-shell-part="connection-popover"]')).not.toBeNull();
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="access-scope"]')!.click();
    expect(shadow.querySelector('[data-shell-part="access-popover"]')).not.toBeNull();
    expect(shadow.querySelector('[data-shell-part="connection-popover"]')).toBeNull();
  });

  it('preserves the current section and filter when a model tab is activated twice', async () => {
    const { shell, shadow, listOptions } = mountWithFeatures({ modelSettings: true, localAgents: true, agentManagement: false });
    shell.openCenter({ section: 'models' });
    const search = shadow.querySelector<HTMLInputElement>('.search-input')!;
    search.value = 'partially typed';
    search.dispatchEvent(new Event('input'));
    const calls = listOptions.mock.calls.length;
    shadow.querySelector<HTMLButtonElement>('.center-tab[data-section="models"]')!.click();
    expect(shadow.querySelector('.search-input')).toBe(search);
    expect(search.value).toBe('partially typed');
    expect(listOptions.mock.calls).toHaveLength(calls);
  });

  async function useBuiltAgentCenter() {
    const asset = '../dist/browser/agent-center.js';
    const module = await import(/* @vite-ignore */ asset);
    return vi.spyOn(agentLoader, 'loadAgentCenter').mockResolvedValue(module);
  }

  it('keeps a transcription-only App on its declared record and translates the open partner asset in place', async () => {
    const load = await useBuiltAgentCenter();
    const { shell, get, listReferences, shadow, getIntroduction, submit, managerSnapshot } = mountWithFeatures(
      { modelSettings: true, localAgents: true, agentManagement: true }, false,
      [{ slotId: 'transcription', capabilityContract: 'audio.transcribe' }],
    );
    shell.openCenter({ section: 'agents' });
    const host = shadow.querySelector<HTMLElement>('.center-agents')!;
    await vi.waitFor(() => expect(host.shadowRoot?.textContent).toContain('Proactive behavior'));
    const manager = host.shadowRoot!.querySelector('[data-chat-agent-center]')!;
    document.documentElement.lang = 'zh-CN';
    document.documentElement.dataset.nimiScheme = 'dark';
    try {
      await vi.waitFor(() => expect(manager.textContent).toContain('主动陪伴'));
      expect(host.lang).toBe('zh');
      expect(host.dataset.nimiScheme).toBe('dark');
      document.documentElement.lang = 'en-US';
      document.documentElement.dataset.nimiScheme = 'light';
      await vi.waitFor(() => expect(manager.textContent).toContain('Proactive behavior'));
      expect(host.lang).toBe('en');
      expect(host.dataset.nimiScheme).toBe('light');
      expect(host.shadowRoot!.querySelector('[data-chat-agent-center]')).toBe(manager);
      expect(load).toHaveBeenCalledOnce();
      expect(listReferences).toHaveBeenCalledOnce();
      expect(managerSnapshot).toHaveBeenCalledOnce();
      expect(get.mock.calls).toEqual([[{ slotId: 'transcription' }]]);
      expect(getIntroduction).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.nimiScheme;
      shell.closeCenter();
    }
  });

  it.each([
    { modelSettings: true, records: ['partner-voice'], expected: 'partner-voice' },
    { modelSettings: true, records: ['other', 'main'], expected: 'main' },
    { modelSettings: true, records: ['first', 'second'], expected: null },
    { modelSettings: false, records: ['main'], expected: null },
  ])('resolves voice.create records $records with modelSettings=$modelSettings for the embedded Kit asset', async ({
    modelSettings, records, expected,
  }) => {
    await useBuiltAgentCenter();
    const { shell, get, getIntroduction, submit, managerSnapshot } = mountWithFeatures(
      { modelSettings, localAgents: true, agentManagement: true }, false,
      records.map((recordSlotId, index) => ({ slotId: 'voice-' + index, recordSlotId, capabilityContract: 'voice.create' })),
    );
    get.mockClear();
    shell.openCenter({ section: 'agents' });
    await vi.waitFor(() => expect(managerSnapshot).toHaveBeenCalledOnce());
    expect(getIntroduction).toHaveBeenCalledTimes(expected ? 1 : 0);
    expect(get.mock.calls).toEqual(expected ? [[{ slotId: expected }]] : []);
    expect(submit).not.toHaveBeenCalled();
    shell.closeCenter();
  });

  it('mounts the full partner view once, respects the edit guard and forces disposal on revocation', async () => {
    let allow: (() => void) | undefined;
    const dispose = vi.fn();
    const requestLeave = vi.fn((next: () => void) => { allow = next; });
    const mount = vi.fn(() => ({ dispose, requestLeave, setLanguage: vi.fn(), selectedAgentHandle: 'current' as never }));
    const load = vi.spyOn(agentLoader, 'loadAgentCenter').mockResolvedValue({ mount });
    const { shell, mock, shadow } = mountWithFeatures({ modelSettings: true, localAgents: true, agentManagement: true });
    shell.openCenter();
    const dialog = shadow.querySelector('dialog')!;
    expect(dialog.dataset.wide).toBe('false');
    expect(load).not.toHaveBeenCalled();
    shell.openCenter({ section: 'agents' });
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
    expect(shadow.querySelector('dialog')).toBe(dialog);
    expect(dialog.dataset.wide).toBe('true');
    shadow.querySelector<HTMLButtonElement>('.center-tab[data-section="agents"]')!.click();
    shell.openCenter({ section: 'agents', agentHandle: 'current' as never });
    expect(requestLeave).not.toHaveBeenCalled();
    shell.openCenter({ section: 'agents', agentHandle: 'another' as never });
    expect(requestLeave).toHaveBeenCalledOnce();
    shell.closeCenter();
    expect(dispose).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);
    allow!();
    expect(dispose).toHaveBeenCalledTimes(1);
    shell.openCenter({ section: 'agents' });
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
    mock.setSnapshot({ ...mock.session.getSnapshot(), issue: { area: 'runtime', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', message: 'Paused' },
      runtime: { status: 'unavailable' }, revoked: true, view: null, webView: null });
    expect(dispose).toHaveBeenCalledTimes(2);
    const gate = shadow.querySelector('dialog')!;
    gate.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(gate.open).toBe(true);
    expect(shadow.querySelector('.center-agents')).toBeNull();
  });

  it('opens partner-only Apps directly in partners without a redundant Overview tab, while letting an in-place manager intercept cleanly', () => {
    const load = vi.spyOn(agentLoader, 'loadAgentCenter');
    const { shell, shadow } = mountWithFeatures({ modelSettings: false, localAgents: true, agentManagement: true });
    // 1. Host registers in-place manager before user opens Center -> 1-click interception without mounting dialog or loading Kit.
    const navigate = vi.fn((event: Event) => {
      event.preventDefault();
    });
    shell.addEventListener('nimi:open-agent-center', navigate);
    shell.openCenter();
    expect(navigate).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
    expect(shadow.querySelector('dialog')).toBeNull();

    // 2. The handle can keep Connection & access reachable even with an in-place manager.
    shell.setAttribute('handle-section', 'account');
    const trigger = shadow.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!;
    trigger.click();
    expect(navigate).toHaveBeenCalledOnce();
    const dialog = shadow.querySelector('dialog')!;
    expect(dialog.dataset.section).toBe('account');
    expect(dialog.dataset.wide).toBe('false');
    expect(shadow.querySelector('.center-tabs, .center-nav, .details-box')).toBeNull();
    shadow.querySelector<HTMLButtonElement>('.account-action[data-section="agents"]')!.click();
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(load).not.toHaveBeenCalled();
    expect(shadow.querySelector('dialog')).toBeNull();

    shell.removeAttribute('handle-section');
    trigger.click();
    expect(navigate).toHaveBeenCalledTimes(3);
    expect(shadow.querySelector('dialog')).toBeNull();

    // 3. Without an in-place manager, a read-only partner-only App lands directly on Local agents (no Overview tab).
    shell.removeEventListener('nimi:open-agent-center', navigate);
    document.body.replaceChildren();
    document.head.replaceChildren();
    const ro = mountWithFeatures({ modelSettings: false, localAgents: true, agentManagement: false });
    ro.shell.openCenter();
    expect(ro.shadow.querySelector('dialog')?.dataset.section).toBe('agents');
    expect(ro.shadow.querySelector('.center-tabs')).toBeNull();
    expect(ro.shadow.querySelector('.center-head-title')?.textContent).toBe('Local agents');
  });

  it.each([
    ['en', 'save your work', 'Back to App', 'Reload App'],
    ['zh-CN', '保存当前工作', '返回应用', '重新加载应用'],
  ])('offers explicit recovery after a partner module load failure in %s', async (locale, warning, back, reload) => {
    document.documentElement.lang = locale;
    const draft = document.createElement('textarea');
    draft.value = 'Unsaved work';
    document.body.append(draft);
    const reloadPage = vi.fn();
    const view = Object.create(window, { location: { value: { search: '', reload: reloadPage } } });
    vi.spyOn(document, 'defaultView', 'get').mockReturnValue(view);
    const load = vi.spyOn(agentLoader, 'loadAgentCenter')
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
      .mockRejectedValueOnce(new TypeError('NetworkError'));
    const { shell, shadow } = mountWithFeatures({ modelSettings: false, localAgents: true, agentManagement: true });
    shell.openCenter({ section: 'agents' });
    const panel = () => shadow.querySelector<HTMLElement>('.center-agents')!;
    const action = (label: string) => [...panel().querySelectorAll('button')].find(btn => btn.textContent === label)!;
    await vi.waitFor(() => expect(panel().textContent).toContain(warning));
    expect(panel().textContent).not.toMatch(/404|410|retired|退役/u);
    const staleReload = action(reload);
    action(back).click();
    expect(panel()).toBeNull();
    staleReload.click();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(draft.value).toBe('Unsaved work');
    expect(draft.isConnected).toBe(true);
    shell.openCenter({ section: 'agents' });
    await vi.waitFor(() => expect(panel().textContent).toContain(warning));
    expect(load).toHaveBeenCalledTimes(2);
    expect(reloadPage).not.toHaveBeenCalled();
    action(reload).click();
    expect(reloadPage).toHaveBeenCalledOnce();
  });

  it('discards the result of a module load after the user leaves the section', async () => {
    const mount = vi.fn();
    let resolve!: (module: { mount: typeof mount }) => void;
    vi.spyOn(agentLoader, 'loadAgentCenter').mockReturnValue(new Promise(done => { resolve = done; }));
    const { shell } = mountWithFeatures({ modelSettings: true, localAgents: true, agentManagement: true });
    shell.openCenter({ section: 'agents' });
    shell.openCenter({ section: 'models' });
    resolve({ mount });
    await Promise.resolve();
    expect(mount).not.toHaveBeenCalled();
  });

  it('State 1 (signed-out & guest-preview): renders 3-step onboarding card, blocks Light DOM when auth-required, stays non-blocking in guest-preview', async () => {
    mountBootstrap({
      appId: 'app.demo.notes',
      displayName: 'Studio Notes',
      accessMode: 'auth-required',
      surfaceTone: 'light',
    });

    const appMain = document.createElement('main');
    appMain.id = 'app-root';
    appMain.innerHTML = '<textarea id="draft">Hello</textarea>';
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    expect(getNimiShell()).toBe(shell);
    await expect(waitForNimiShell()).resolves.toBe(shell);

    const shadow = shell.shadowRoot!;
    assertNoInlineStylesOrStyleTags(shadow);
    assertNoForbiddenJargon(shadow, 'signed-out EN');

    const text = getPrimaryVisibleText(shadow);
    expect(text).toContain('Studio Notes');
    expect(text).toContain('1. Sign in with Nimi');
    expect(text).toContain('2. Connect your Nimi PC');
    expect(text).toContain('3. Use Studio Notes');
    expect(text).toContain('Sign in with Nimi');

    // Sibling Light DOM is inert while required sign-in gate is active
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');

    // Clicking primary CTA triggers signIn
    const primaryBtn = shadow.querySelector('button.btn-primary') as HTMLButtonElement;
    primaryBtn.click();
    expect(mock.signIn).toHaveBeenCalledTimes(1);

    // Switch to guest-preview: Light DOM unlocks and floating non-blocking pill appears
    shell.setAttribute('access-mode', 'guest-preview');
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect(appMain.getAttribute('aria-hidden')).toBeNull();
    const guestPill = shadow.querySelector('[data-shell-part="floating-dock"] button') as HTMLButtonElement;
    expect(guestPill.getAttribute('aria-label')).toContain('Sign in with Nimi');
  });

  it('distinguishes an invalid native connection from a sign-in failure and rechecks only on request', () => {
    mountBootstrap({ appId: 'app.demo.native', displayName: 'Studio' });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'unavailable' }, runtime: { status: 'unavailable' },
      busy: 'none', pendingRevocation: false, revoked: false, view: null, webView: null,
      issue: { area: 'runtime', reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID', message: 'Invalid session details.' },
    });
    shell.attachSession({ ...mock.session, account: { kind: 'home-managed', openAccountOwner: vi.fn() } }, { autoStart: false });
    document.body.appendChild(shell);
    const shadow = shell.shadowRoot!;
    expect(getPrimaryVisibleText(shadow)).toContain('Check for updates');
    expect(mock.recheck).not.toHaveBeenCalled();
    shadow.querySelector<HTMLButtonElement>('button.btn-primary')!.click();
    expect(mock.recheck).toHaveBeenCalledTimes(1);
    mock.setSnapshot({ ...mock.session.getSnapshot(), issue: null });
    expect(getPrimaryVisibleText(shadow)).toContain('Could not verify your Nimi account');
  });

  it('State 2 (pre-connection): renders distinct cards for unbound PC, awaiting-pc-approval, offline PC, and PC app not running (wake on/off/no-Home)', () => {
    mountBootstrap({
      appId: 'app.demo.anything',
      displayName: 'AnythingLLM',
      officialWebBaseUrl: 'https://nimi.ai',
    });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const identitySignal = new AbortController().signal;
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'unavailable' },
      busy: 'none',
      issue: {
        area: 'runtime',
        message: 'Bind your primary Runtime in PC Home first.',
        reasonCode: 'PRIMARY_RUNTIME_NOT_BOUND',
      },
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);
    const shadow = shell.shadowRoot!;

    // 2a. Unbound PC
    assertNoForbiddenJargon(shadow, 'unbound PC');
    expect(getPrimaryVisibleText(shadow)).toContain('Connect your Nimi PC first');
    const setupLink = shadow.querySelector('a.btn-primary') as HTMLAnchorElement;
    expect(setupLink.href).toBe('https://nimi.ai/account/runtime');
    // Technical details folds raw Runtime error cleanly
    const diagPre = shadow.querySelector('[data-shell-part="technical-details"] pre');
    expect(diagPre?.textContent).toContain('PRIMARY_RUNTIME_NOT_BOUND');

    // 2b. Tier-1 waiting-for-pc vs Tier-2 awaiting-pc-approval copy separation!
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connecting', stage: 'waiting-for-pc', displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    assertNoForbiddenJargon(shadow, 'waiting-for-pc Tier-1');
    const waitingText = getPrimaryVisibleText(shadow);
    expect(waitingText).toContain('Connecting to Studio PC');
    expect(waitingText).not.toContain('Confirm on Studio PC in Nimi Home');

    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connecting', stage: 'awaiting-pc-approval', displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    assertNoForbiddenJargon(shadow, 'awaiting-pc-approval');
    expect(getPrimaryVisibleText(shadow)).toContain('Confirm on Studio PC in Nimi Home');

    // 2c. PC offline / asleep (aligned with manual Check again control)
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'unavailable', displayName: 'Studio PC' },
      busy: 'none',
      issue: {
        area: 'runtime',
        message: 'The primary PC has not contacted Realm recently.',
        reasonCode: 'PRIMARY_RUNTIME_OFFLINE',
      },
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    assertNoForbiddenJargon(shadow, 'PC offline');
    const offlineText = getPrimaryVisibleText(shadow);
    expect(offlineText).toContain('Studio PC is offline or asleep');
    expect(offlineText).toContain('select Check again');
    expect(offlineText).not.toContain('will connect as soon as it is ready');

    mock.setSnapshot({
      ...mock.session.getSnapshot(),
      runtime: { status: 'disconnected', displayName: 'Studio PC' },
      issue: null,
    });
    const disconnected = getPrimaryVisibleText(shadow);
    expect(disconnected).toContain('select Connect to my Nimi PC');
    expect(disconnected).not.toContain('Check again');

    mock.setSnapshot({
      ...mock.session.getSnapshot(),
      issue: { area: 'runtime', message: 'Missing App connection details.',
        reasonCode: 'SDK_RUNTIME_REMOTE_PROTOCOL_INVALID', actionHint: 'upgrade_sdk_or_runtime' },
    });
    const incompatible = getPrimaryVisibleText(shadow);
    expect(incompatible).toContain('Nimi Home');
    expect(incompatible).toContain('update');
    expect(incompatible).not.toContain('offline or asleep');
    expect(incompatible).not.toContain('Make sure Studio PC is awake');
    assertNoForbiddenJargon(shadow, 'missing connection details');

    // 2d. PC app not running (GetRemoteAppTunnelStatus)
    const scopeCtrl = new AbortController();
    const tunnelScope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: scopeCtrl.signal, viewKey: 'conn-1' };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope: tunnelScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: tunnelScope },
      webView: { viewKey: 'web-1', scope: tunnelScope },
    });

    const requestWake = vi.fn(async (): Promise<NimiShellTunnelStatus> => ({ state: 'ready', pcDisplayName: 'Studio PC' }));
    const transport: NimiShellTunnelTransport = {
      fetch: async () => new Response('ok'),
      requestWake,
    };
    shell.attachTunnelTransport(transport);

    // Wake policy enabled -> explicit Start button
    shell.setTunnelStatus({
      state: 'app-not-running',
      wakeEnabled: true,
      desktopHomeAvailable: true,
      pcDisplayName: 'Studio PC',
    });
    assertNoForbiddenJargon(shadow, 'app-not-running wake enabled');
    const wakeBtn = shadow.querySelector('button.btn-primary') as HTMLButtonElement;
    expect(wakeBtn.textContent).toBe('Start AnythingLLM on my PC');
    wakeBtn.click();
    expect(requestWake).toHaveBeenCalledTimes(1);

    // Wake policy disabled -> clear notice, no wake button
    shell.setTunnelStatus({
      state: 'app-not-running',
      wakeEnabled: false,
      desktopHomeAvailable: true,
      pcDisplayName: 'Studio PC',
    });
    assertNoForbiddenJargon(shadow, 'app-not-running wake disabled');
    expect(getPrimaryVisibleText(shadow)).toContain('Remote start is turned off');
    expect(shadow.querySelector('button.btn-primary')).toBeNull();

    // Desktop Home unavailable -> clear notice
    shell.setTunnelStatus({
      state: 'app-not-running',
      wakeEnabled: true,
      desktopHomeAvailable: false,
      pcDisplayName: 'Studio PC',
    });
    assertNoForbiddenJargon(shadow, 'app-not-running home unavailable');
    expect(getPrimaryVisibleText(shadow)).toContain('Nimi Home is not currently open');
  });

  it('State 3 & 4 (connected light/dark, always-on draft retention, revocation inert, account switch reload)', () => {
    mountBootstrap({
      appId: 'app.demo.chat',
      displayName: 'Nimi Chat',
      surfaceTone: 'light',
    });

    const appMain = document.createElement('main');
    const textarea = document.createElement('textarea');
    textarea.value = 'Unsent important draft message';
    appMain.appendChild(textarea);
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const reloadSpy = vi.fn();
    shell.onAccountSwitchReload = reloadSpy;
    const identitySignal = new AbortController().signal;
    const firstScopeCtrl = new AbortController();
    const firstScope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: firstScopeCtrl.signal, viewKey: 'conn-1' };

    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope: firstScope, displayName: 'Workstation' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: firstScope },
      webView: { viewKey: 'web-1', scope: firstScope },
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    const shadow = shell.shadowRoot!;
    expect(shell.resolvedTone).toBe('light');
    expect(appMain.hasAttribute('inert')).toBe(false);
    assertNoInlineStylesOrStyleTags(shadow);

    // Switch to dark tone dynamically via attribute -> constructable stylesheet updates without <style> tag
    shell.setAttribute('surface-tone', 'dark');
    expect(shell.resolvedTone).toBe('dark');
    assertNoInlineStylesOrStyleTags(shadow);

    // Transient WebRTC drop -> recovering with retained webView!
    firstScopeCtrl.abort();
    const scopeEvents: Array<{ scope: unknown; viewKey: string | null }> = [];
    shell.addEventListener('nimi:scope-change', (ev) => scopeEvents.push(ev.detail));

    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'recovering', displayName: 'Workstation' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: null },
      webView: { viewKey: 'web-1', scope: null },
    });

    // Draft textarea MUST remain mounted, intact, and NOT inert!
    expect(document.body.contains(textarea)).toBe(true);
    expect(textarea.value).toBe('Unsent important draft message');
    expect(appMain.hasAttribute('inert')).toBe(false);
    const bar = shadow.querySelector('[data-shell-part="recovery-bar"]');
    expect(bar?.textContent).toContain('Reconnecting to Workstation… Your draft is safe; sending is paused.');
    assertNoForbiddenJargon(shadow, 'recovering banner');
    expect(scopeEvents.at(-1)?.scope).toBeNull();

    // Reconnect binds fresh scope cleanly
    const secondScope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-2' };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope: secondScope, displayName: 'Workstation' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: secondScope },
      webView: { viewKey: 'web-1', scope: secondScope },
    });
    expect(shell.scope).toBe(secondScope);
    expect(textarea.value).toBe('Unsent important draft message');
    expect(shadow.querySelector('[data-shell-part="recovery-bar"]')).toBeNull();

    // State 4a: Revocation / Pause -> immediately marks sibling Light DOM inert + aria-hidden
    const revokedSpy = vi.fn();
    shell.addEventListener('nimi:revoked', revokedSpy);
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'unavailable', displayName: 'Workstation' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Source paused by owner', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(revokedSpy).toHaveBeenCalledTimes(1);
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');
    assertNoForbiddenJargon(shadow, 'paused revocation');

    // State 4b: Account switch -> triggers full page reload
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope: secondScope, displayName: 'Workstation' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: secondScope },
      webView: { viewKey: 'web-1', scope: secondScope },
    });
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Bob', accountId: 'acc-2' }, viewKey: 'id-2', signal: identitySignal },
      runtime: { status: 'connected', scope: secondScope, displayName: 'Bob PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-2', scope: secondScope },
      webView: { viewKey: 'web-2', scope: secondScope },
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('reacts live to <html lang> changes between EN and ZH with zero forbidden jargon', async () => {
    mountBootstrap({ appId: 'app.demo.i18n', displayName: 'Canvas' });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    const shadow = shell.shadowRoot!;
    expect(shell.locale).toBe('en');
    expect(getPrimaryVisibleText(shadow)).toContain('Sign in with Nimi');
    assertNoForbiddenJargon(shadow, 'i18n EN');

    document.documentElement.setAttribute('lang', 'zh-CN');
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(shell.locale).toBe('zh');
    expect(getPrimaryVisibleText(shadow)).toContain('使用 Nimi 账号登录');
    expect(getPrimaryVisibleText(shadow)).toContain('1. 登录 Nimi 账号');
    assertNoForbiddenJargon(shadow, 'i18n ZH');

    document.documentElement.setAttribute('lang', 'en-US');
    await new Promise((r) => setTimeout(r, 0));
    expect(shell.locale).toBe('en');
    expect(getPrimaryVisibleText(shadow)).toContain('Sign in with Nimi');
  });

  it('keeps connection details on the handle and in Center, including with an alternate entry', () => {
    mountBootstrap({ appId: 'app.demo.dock', displayName: 'Studio' });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const scope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-1' };
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope, displayName: 'Alice Mac' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope },
      webView: { viewKey: 'web-1', scope },
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    expect(customElements.get('nimi-status-pill')).toBeUndefined();
    const trigger = shell.shadowRoot!.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!;
    expect(trigger.title).toContain('PC Connected · Alice Mac');
    expect(trigger.getAttribute('aria-label')).toContain('PC Connected · Alice Mac');
    expect(trigger.textContent).not.toContain('PC Connected');
    trigger.click();
    const center = shell.shadowRoot!.querySelector('dialog.center')!;
    expect(center.textContent).toContain('Alice');
    expect(center.textContent).toContain('Alice Mac');
    expect(center.textContent).toContain('Disconnect');
    expect(center.textContent).toContain('Sign out');
    shell.closeCenter();
    shell.setAttribute('hide-handle', '');
    expect(shell.shadowRoot!.querySelector('[data-shell-part="floating-dock"]')).toBeNull();
    shell.openCenter({ section: 'account' });
    expect(shell.shadowRoot!.querySelector('dialog.center')?.textContent).toContain('Alice Mac');
    shell.closeCenter();
    shell.removeAttribute('hide-handle');
    expect(shell.shadowRoot!.querySelector('[data-shell-part="floating-dock"]')).not.toBeNull();
  });

  it('keeps _admittedAccountId monotonic across revocation/sign-out so cross-tab account switch always reloads, and unifies revocation across guest-preview', () => {
    mountBootstrap({
      appId: 'app.demo.isolation',
      displayName: 'Isolation App',
      accessMode: 'guest-preview',
    });

    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const reloadSpy = vi.fn();
    shell.onAccountSwitchReload = reloadSpy;
    const identitySignal = new AbortController().signal;
    const scope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-1' };
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope },
      webView: { viewKey: 'web-1', scope },
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);
    expect(appMain.hasAttribute('inert')).toBe(false);

    // Revocation with RUNTIME_CLIENT_CONTEXT_INVALID in guest-preview MUST still block Light DOM!
    const revokedSpy = vi.fn();
    shell.addEventListener('nimi:revoked', revokedSpy);
    mock.setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: {
        area: 'identity',
        message: 'Context invalidated in another tab.',
        reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID',
      },
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(revokedSpy).toHaveBeenCalledTimes(1);
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(getPrimaryVisibleText(shell.shadowRoot!)).toContain('Session ended');

    // Now Account B signs in after revocation + sign-out -> MUST STILL reload!
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Bob', accountId: 'acc-B' }, viewKey: 'id-2', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Bob PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-2', scope },
      webView: { viewKey: 'web-2', scope },
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('derives runtime setup URL from officialWebBaseUrl and never falls back to hardcoded nimi.ai when invalid', () => {
    mountBootstrap({
      appId: 'app.demo.staging',
      displayName: 'Staging App',
      officialWebBaseUrl: 'https://staging.nimi.ai',
    });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: new AbortController().signal },
      runtime: { status: 'unavailable' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Not bound', reasonCode: 'PRIMARY_RUNTIME_NOT_BOUND' },
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    // Override session without officialWebBaseUrl so bootstrap's staging URL is used
    const stagingSession: NimiAppSession = Object.freeze({ ...mock.session, officialWebBaseUrl: undefined });
    shell.attachSession(stagingSession, { autoStart: false });
    document.body.appendChild(shell);

    const setupLink = shell.shadowRoot!.querySelector('a.btn-primary') as HTMLAnchorElement;
    expect(setupLink?.href).toBe('https://staging.nimi.ai/account/runtime');

    // Unsafe officialWebBaseUrl must omit link instead of falling back to hardcoded https://nimi.ai/account/runtime
    shell.remove();
    const unsafeShell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const unsafeSession: NimiAppSession = Object.freeze({ ...mock.session, officialWebBaseUrl: 'http://evil.example' });
    unsafeShell.attachSession(unsafeSession, { autoStart: false });
    document.body.appendChild(unsafeShell);
    expect(unsafeShell.shadowRoot!.querySelector('a.btn-primary')).toBeNull();
  });

  it('marks preload bridge unavailable fail-fast whenever runtime is not connected (signed-out, connect failed, sign-out, disconnect, non-ready tunnelStatus)', async () => {
    const { installNimiShellPreload } = await import('../src/browser/preload-bridge.js');
    const origFetch = window.fetch;
    const bridge = installNimiShellPreload(window as unknown as Parameters<typeof installNimiShellPreload>[0], {
      routes: [{ path: '/api/workspaces', methods: ['GET'], kind: 'http' }],
    });
    try {
      mountBootstrap({
        appId: 'app.demo.tunnel',
        displayName: 'Tunnel Failfast',
        remoteAccess: { mode: 'pc-app-tunnel', routes: [{ path: '/api/workspaces', methods: ['GET'], kind: 'http' }] },
      });
      const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
      const mock = createMockSession({
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected' },
        busy: 'none',
        issue: null,
        pendingRevocation: false,
        revoked: false,
        view: null,
        webView: null,
      });
      shell.attachSession(mock.session, { autoStart: false });
      document.body.appendChild(shell);

      // 1. Initial signed-out -> fail-fast 503 (never hangs!)
      expect(bridge.getUnavailable()).not.toBeNull();
      const signedOutRes = await window.fetch('/api/workspaces');
      expect(signedOutRes.status).toBe(503);

      // 2. Connect failed (`unavailable`) -> fail-fast 503
      const idSig = new AbortController().signal;
      mock.setSnapshot({
        identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
        runtime: { status: 'unavailable' },
        busy: 'none',
        issue: { area: 'runtime', message: 'Offline', reasonCode: 'PRIMARY_RUNTIME_OFFLINE' },
        pendingRevocation: false,
        revoked: false,
        view: null,
        webView: null,
      });
      expect(bridge.getUnavailable()?.reasonCode).toBe('PRIMARY_RUNTIME_OFFLINE');
      expect((await window.fetch('/api/workspaces')).status).toBe(503);

      // 3. Connected + transport attached -> clears unavailable and succeeds!
      const scope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-1' };
      shell.attachTunnelTransport({ fetch: async () => new Response('live-ok', { status: 200 }) });
      mock.setSnapshot({
        identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
        runtime: { status: 'connected', scope, displayName: 'PC' },
        busy: 'none',
        issue: null,
        pendingRevocation: false,
        revoked: false,
        view: { viewKey: 'web-1', scope },
        webView: { viewKey: 'web-1', scope },
      });
      expect(bridge.getUnavailable()).toBeNull();
      expect(await (await window.fetch('/api/workspaces')).text()).toBe('live-ok');

      // 4. setTunnelStatus non-ready sets unavailable; ready clears it!
      shell.setTunnelStatus({ state: 'app-not-running', reasonCode: 'APP_STOPPED' });
      expect(bridge.getUnavailable()?.reasonCode).toBe('APP_STOPPED');
      shell.setTunnelStatus({ state: 'ready' });
      expect(bridge.getUnavailable()).toBeNull();

      // 5. triggerDisconnect detaches transport + sets unavailable fail-fast!
      shell.triggerDisconnect();
      expect(bridge.getTransport()).toBeNull();
      expect(bridge.getUnavailable()?.reasonCode).toBe('TUNNEL_DISCONNECTED');
      expect((await window.fetch('/api/workspaces')).status).toBe(503);

      // 6. triggerSignOut sets unavailable fail-fast!
      shell.attachTunnelTransport({ fetch: async () => new Response('ok') });
      shell.triggerSignOut();
      expect(bridge.getTransport()).toBeNull();
      expect(bridge.getUnavailable()?.reasonCode).toBe('TUNNEL_SIGNED_OUT');
      expect((await window.fetch('/api/workspaces')).status).toBe(503);
    } finally {
      bridge.uninstall();
      window.fetch = origFetch;
    }
  });

  it('restores sibling Light DOM inert and aria-hidden attributes even after <nimi-shell> is removed from parent', () => {
    mountBootstrap({
      appId: 'app.demo.disconnect',
      displayName: 'Disconnect Restore',
      accessMode: 'auth-required',
    });

    const appMain = document.createElement('main');
    appMain.id = 'business-main';
    document.body.appendChild(appMain);

    const aside = document.createElement('aside');
    aside.setAttribute('aria-hidden', 'false');
    document.body.appendChild(aside);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    // Blocking gate marked siblings inert + aria-hidden="true"
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');
    expect(aside.hasAttribute('inert')).toBe(true);
    expect(aside.getAttribute('aria-hidden')).toBe('true');

    // Removing <nimi-shell> triggers disconnectedCallback() with parentElement === null;
    // tracked siblings must still be restored cleanly!
    shell.remove();
    expect(shell.parentElement).toBeNull();
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect((appMain as HTMLElement & { inert?: boolean }).inert).toBe(false);
    expect(appMain.getAttribute('aria-hidden')).toBeNull();
    expect(aside.hasAttribute('inert')).toBe(false);
    expect(aside.getAttribute('aria-hidden')).toBe('false');
  });

  it('re-inserting an externally attached <nimi-shell> restores subscription, syncs snapshot changes, and clears inert', () => {
    mountBootstrap({
      appId: 'app.demo.reattach',
      displayName: 'Reattach App',
      accessMode: 'auth-required',
    });

    const appMain = document.createElement('main');
    appMain.id = 'reattach-main';
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    // Initially signed-out -> sibling Light DOM is inert
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(shell.snapshot.identity.status).toBe('signed-out');

    // Remove <nimi-shell> from DOM -> unsubscribes and restores sibling inert
    shell.remove();
    expect(appMain.hasAttribute('inert')).toBe(false);

    // While detached, external session transitions to signed-in + connected
    const identitySignal = new AbortController().signal;
    const scope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-reattach-1' };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope },
      webView: { viewKey: 'web-1', scope },
    });

    // Re-insert the same <nimi-shell> element -> must sync current snapshot, clear inert, and re-subscribe!
    document.body.appendChild(shell);
    expect(shell.snapshot.runtime.status).toBe('connected');
    expect(shell.scope).toBe(scope);
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect(appMain.getAttribute('aria-hidden')).toBeNull();

    // Subsequent external session snapshot updates must still reach the re-attached shell!
    mock.setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    expect(shell.snapshot.identity.status).toBe('signed-out');
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');

    // Transition back to connected -> clears inert again!
    const scope2 = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-reattach-2' };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope: scope2, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-2', scope: scope2 },
      webView: { viewKey: 'web-2', scope: scope2 },
    });
    expect(shell.snapshot.runtime.status).toBe('connected');
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect(appMain.getAttribute('aria-hidden')).toBeNull();
  });

  it('shell-entry.ts top-frame guard skips custom element registration and mounting inside iframes', async () => {
    const originalTopDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    const defineSpy = vi.spyOn(customElements, 'define');
    const errorSpy = vi.spyOn(console, 'error');
    try {
      // 1. Same-origin iframe: window.self !== window.top -> must NOT register or mount <nimi-shell>
      Object.defineProperty(window, 'top', {
        configurable: true,
        get: () => ({}) as Window,
      });
      vi.resetModules();
      await import('../src/browser/shell-entry.js');
      expect(document.querySelector('nimi-shell')).toBeNull();
      expect(defineSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();

      // 2. Cross-origin iframe where accessing window.top throws -> must NOT register or mount <nimi-shell>
      Object.defineProperty(window, 'top', {
        configurable: true,
        get: () => {
          throw new DOMException('Blocked a frame from accessing a cross-origin frame.', 'SecurityError');
        },
      });
      vi.resetModules();
      await import('../src/browser/shell-entry.js');
      expect(document.querySelector('nimi-shell')).toBeNull();
      expect(defineSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      if (originalTopDescriptor) {
        Object.defineProperty(window, 'top', originalTopDescriptor);
      }
      vi.resetModules();
    }
  });

  it('observes dynamically appended sibling portals while blocked and restores them when unblocked or disconnected', async () => {
    mountBootstrap({
      appId: 'app.demo.dynamic-inert',
      displayName: 'Dynamic Inert App',
      accessMode: 'auth-required',
    });

    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');

    // Dynamically mount a late portal and toast while gate is blocking
    const portal = document.createElement('div');
    portal.id = 'react-portal';
    const toast = document.createElement('aside');
    toast.setAttribute('aria-hidden', 'false');
    document.body.appendChild(portal);
    document.body.appendChild(toast);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(portal.hasAttribute('inert')).toBe(true);
    expect(portal.getAttribute('aria-hidden')).toBe('true');
    expect(toast.hasAttribute('inert')).toBe(true);
    expect(toast.getAttribute('aria-hidden')).toBe('true');

    // Unblock via sign-in + connect -> both original and dynamically appended siblings are cleanly restored!
    const identitySignal = new AbortController().signal;
    const scope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-1' };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope },
      webView: { viewKey: 'web-1', scope },
    });

    expect(portal.hasAttribute('inert')).toBe(false);
    expect(portal.getAttribute('aria-hidden')).toBeNull();
    expect(toast.hasAttribute('inert')).toBe(false);
    expect(toast.getAttribute('aria-hidden')).toBe('false');

    // Siblings appended AFTER unblocking must NOT be marked inert
    const afterPortal = document.createElement('div');
    document.body.appendChild(afterPortal);
    await new Promise((r) => setTimeout(r, 0));
    expect(afterPortal.hasAttribute('inert')).toBe(false);
    expect(afterPortal.getAttribute('aria-hidden')).toBeNull();
  });

  it('closes guest Center on native cancel and restores the trigger without changing app inert attributes', () => {
    mountBootstrap({
      appId: 'app.demo.guest-escape',
      displayName: 'Guest Escape App',
      accessMode: 'guest-preview',
    });

    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    const trigger = shell.shadowRoot!.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!;
    trigger.focus();
    trigger.click();
    const center = shell.shadowRoot!.querySelector<HTMLDialogElement>('dialog')!;
    expect(center.open).toBe(true);
    expect(center.dataset.locked).toBe('false');
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect(mock.signIn).not.toHaveBeenCalled();
    center.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(shell.shadowRoot!.querySelector('dialog')).toBeNull();
    expect(shell.shadowRoot!.activeElement).toBe(trigger);
  });

  it('preserves validated previewSandboxUrl values and strips untrusted previewSandboxUrl values from #nimi-shell-bootstrap', () => {
    for (const allowedUrl of ['https://sandbox.nimi.xyz/frame', '/__nimi/sandbox/frame']) {
      document.head.replaceChildren();
      document.body.replaceChildren();
      mountBootstrap({
        appId: 'acme.preview',
        displayName: 'Preview App',
        previewSandboxUrl: allowedUrl,
      });
      const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
      document.body.appendChild(shell);
      expect(shell.bootstrap.previewSandboxUrl).toBe(allowedUrl);
    }

    for (const invalidUrl of [
      'https://evil.example/frame',
      'https://sandbox.nimi.xyz/frame?x=1',
      'https://sandbox.nimi.xyz/other',
      'javascript:alert(1)',
      '/__nimi/sandbox/other',
    ]) {
      document.head.replaceChildren();
      document.body.replaceChildren();
      mountBootstrap({
        appId: 'acme.preview',
        displayName: 'Preview App',
        previewSandboxUrl: invalidUrl,
      });
      const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
      document.body.appendChild(shell);
      expect(shell.bootstrap.previewSandboxUrl).toBeUndefined();
    }
  });

  it('settles captured dock drags across async session updates and persists the released position', async () => {
    window.localStorage.removeItem('nimi:shell:dock-pos:v1');
    mountBootstrap({
      appId: 'app.demo.dock.drag',
      displayName: 'Canvas Studio',
      officialWebBaseUrl: 'https://nimi.ai',
      aiSlots: [
        { slotId: 'chat', capabilityContract: 'text.generate', label: 'Chat' },
      ],
    });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const identitySignal = new AbortController().signal;
    const scope = { client: dummyClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-drag-1' };
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope },
      webView: { viewKey: 'web-1', scope },
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    const shadow = shell.shadowRoot!;
    assertNoInlineStylesOrStyleTags(shadow);
    expect(shadow.adoptedStyleSheets.length).toBe(3);

    const dock = shadow.querySelector('[data-shell-part="floating-dock"]') as HTMLElement;
    const trigger = shadow.querySelector('[data-shell-part="dock-trigger"]') as HTMLButtonElement;
    expect(dock.getAttribute('data-side')).toBe('right');
    expect(trigger.getAttribute('data-status')).toBe('connected');
    expect(trigger.querySelector('svg.dock-nimi-svg')).not.toBeNull();
    // Flush side-edge docking (0px gap to right viewport edge) and tucked resting ridge (<=10px, icon hidden until hover/open)
    const initialLayout = (shadow.adoptedStyleSheets.at(-1)!.cssRules[0] as CSSStyleRule).style;
    expect(initialLayout.getPropertyValue('--_dock-right').trim()).toBe('0px');
    expect(initialLayout.getPropertyValue('--_dock-left').trim()).toBe('auto');
    const baseRules = Array.from(shadow.adoptedStyleSheets[0]!.cssRules).filter(
      (rule): rule is CSSStyleRule => rule instanceof CSSStyleRule,
    );
    const restingTriggerRule = baseRules.find((rule) => rule.selectorText === '.dock-icon-btn')!;
    const restingIconRule = baseRules.find((rule) => rule.selectorText === '.dock-nimi-svg')!;
    expect(Number.parseFloat(restingTriggerRule.style.width)).toBeLessThanOrEqual(10);
    expect(restingIconRule.style.opacity).toBe('0');
    // Unset declared slot displays corner count badge (non-color indicator)
    expect(trigger.querySelector('.dock-corner-badge')?.textContent).toBe('1');
    expect(trigger.getAttribute('aria-label')).toContain('PC Connected · Studio PC');

    // Drag across midpoint to the left edge -> snaps flush to left (0px), persists, does not open hub
    const pointer = (type: string, x: number, y: number) => new PointerEvent(type, {
      bubbles: true, composed: true, pointerId: 1, button: 0, clientX: x, clientY: y,
    });
    for (const endEvent of ['pointercancel', 'pointerup']) {
      trigger.dispatchEvent(pointer('pointerdown', 1000, 600));
      const move = pointer('pointermove', 120, 220);
      let reads = 0;
      Object.defineProperty(move, 'clientX', {get: () => { reads++; return 120; }});
      trigger.dispatchEvent(move);
      expect(reads).toBe(1);
      expect(dock.getAttribute('data-dragging')).toBe('true');
      await Promise.resolve().then(() => mock.setSnapshot({
        ...mock.session.getSnapshot(),
        runtime: { status: 'connected', scope, displayName: `PC during ${endEvent}` },
      }));
      expect(shadow.querySelector('[data-shell-part="dock-trigger"]')).toBe(trigger);
      trigger.dispatchEvent(pointer(endEvent, 120, 220));
      expect(dock.hasAttribute('data-dragging')).toBe(false);
      expect(trigger.getAttribute('aria-label')).toContain(`PC during ${endEvent}`);
    }
    expect(dock.getAttribute('data-side')).toBe('left');
    const snappedLeftLayout = (shadow.adoptedStyleSheets.at(-1)!.cssRules[0] as CSSStyleRule).style;
    expect(snappedLeftLayout.getPropertyValue('--_dock-left').trim()).toBe('0px');
    expect(shadow.querySelector('[data-shell-part="center"]')).toBeNull();
    assertNoInlineStylesOrStyleTags(shadow);

    const stored = JSON.parse(window.localStorage.getItem('nimi:shell:dock-pos:v1') ?? '{}') as { side?: string };
    expect(stored.side).toBe('left');

    // Drag back past midpoint to right side -> animates leftPx smoothly during snap, then locks flush to right: 0px
    vi.useFakeTimers();
    try {
      trigger.dispatchEvent(pointer('pointerdown', 20, 220));
      trigger.dispatchEvent(pointer('pointermove', 900, 360));
      expect(dock.getAttribute('data-dragging')).toBe('true');
      window.dispatchEvent(pointer('pointerup', 900, 360));
      expect(dock.getAttribute('data-side')).toBe('right');
      expect(dock.getAttribute('data-snapping')).toBe('true');
      const snappingLayout = (shadow.adoptedStyleSheets.at(-1)!.cssRules[0] as CSSStyleRule).style;
      expect(Number.parseFloat(snappingLayout.getPropertyValue('--_dock-left'))).toBeGreaterThan(0);
      vi.advanceTimersByTime(260);
      expect(dock.hasAttribute('data-snapping')).toBe(false);
      const settledRightLayout = (shadow.adoptedStyleSheets.at(-1)!.cssRules[0] as CSSStyleRule).style;
      expect(settledRightLayout.getPropertyValue('--_dock-right').trim()).toBe('0px');
      expect(settledRightLayout.getPropertyValue('--_dock-left').trim()).toBe('auto');
    } finally {
      vi.useRealTimers();
    }

    // Transient disconnect switches border status ring to disconnected + '!' corner badge
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'disconnected', displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: null },
      webView: { viewKey: 'web-1', scope: null },
    });
    const disconnectedTrigger = shadow.querySelector('[data-shell-part="dock-trigger"]') as HTMLButtonElement;
    expect(disconnectedTrigger.getAttribute('data-status')).toBe('disconnected');
    expect(disconnectedTrigger.querySelector('.dock-corner-badge')?.textContent).toBe('!');
    assertNoInlineStylesOrStyleTags(shadow);
    window.localStorage.removeItem('nimi:shell:dock-pos:v1');
  });

  it.each(['left', 'right'])('opens from the saved %s edge and keeps the same modal across resize', (side) => {
    const key = 'nimi:shell:dock-pos:v1';
    window.localStorage.setItem(key, JSON.stringify({ side, yRatio: 0.5 }));
    try {
      mountBootstrap({ appId: 'app.center.layout', accessMode: 'guest-preview' });
      const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
      shell.attachSession(createMockSession({
        identity: { status: 'signed-out' }, runtime: { status: 'disconnected' },
        busy: 'none', issue: null, pendingRevocation: false, revoked: false, view: null, webView: null,
      }).session, { autoStart: false });
      document.body.append(shell);
      shell.openCenter();
      const dialog = shell.shadowRoot!.querySelector('dialog')!;
      expect(dialog.dataset.side).toBe(side);
      window.dispatchEvent(new Event('resize'));
      expect(shell.shadowRoot!.querySelector('dialog')).toBe(dialog);
      shell.shadowRoot!.querySelector<HTMLButtonElement>('.center-grip')!.click();
      expect(dialog.open).toBe(false);
    } finally {
      window.localStorage.removeItem(key);
    }
  });

  it('supports single-row tablist keyboard navigation, Desktop vs Remote connection popovers, confirmation dialogs, and truthful Access Scope popover in EN & ZH', async () => {
    // 1. Remote carrier (app-session): Overview + AI Models + Partners, confirmation dialogs for Disconnect & Sign Out
    const remote = mountWithFeatures({ modelSettings: true, localAgents: true, agentManagement: false }, false);
    remote.shell.openCenter();
    const shadow = remote.shadow;
    expect(shadow.querySelector('dialog')?.dataset.section).toBe('overview');
    assertNoInlineStylesOrStyleTags(shadow);
    assertNoForbiddenJargon(shadow, 'v2 remote overview EN');

    // Keyboard tablist navigation: ArrowRight -> models, ArrowRight -> agents, Home -> overview, End -> agents
    const overviewTab = shadow.querySelector<HTMLButtonElement>('.center-tab[data-section="overview"]')!;
    overviewTab.focus();
    overviewTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    expect(shadow.querySelector('dialog')?.dataset.section).toBe('models');
    shadow.querySelector<HTMLButtonElement>('.center-tab[data-section="models"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect(shadow.querySelector('dialog')?.dataset.section).toBe('agents');
    shadow.querySelector<HTMLButtonElement>('.center-tab[data-section="agents"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    expect(shadow.querySelector('dialog')?.dataset.section).toBe('overview');

    // Connection popover on Remote shows Check PC status, Check connection, and Disconnect this App (with confirm sheet)
    const connBtn = shadow.querySelector<HTMLButtonElement>('[data-shell-action="connection-menu"]')!;
    expect(connBtn.dataset.healthy).toBe('true');
    connBtn.click();
    const connPopover = shadow.querySelector<HTMLElement>('[data-shell-part="connection-popover"]')!;
    expect(connPopover).not.toBeNull();
    expect(connPopover.textContent).toContain('your Nimi PC');
    expect(connPopover.textContent).toContain('Check PC status');
    expect(connPopover.textContent).toContain('Check connection');
    expect(connPopover.textContent).toContain('Disconnect this App');
    assertNoForbiddenJargon(shadow, 'v2 remote connection popover');
    assertNoInlineStylesOrStyleTags(shadow);

    // Clicking Disconnect opens confirmation alertdialog and does NOT disconnect immediately
    connPopover.querySelector<HTMLButtonElement>('[data-shell-action="connection"]')!.click();
    expect(remote.mock.disconnectRuntime).not.toHaveBeenCalled();
    expect(shadow.querySelector('[role="alertdialog"]')).not.toBeNull();
    assertNoForbiddenJargon(shadow, 'v2 disconnect confirm');
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="confirm-cancel"]')!.click();
    expect(shadow.querySelector('[role="alertdialog"]')).toBeNull();
    expect(remote.mock.disconnectRuntime).not.toHaveBeenCalled();

    // Footer Access Scope popover truthfully reflects ONLY granted features + API key isolation pledge
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="access-scope"]')!.click();
    const accessPopover = shadow.querySelector<HTMLElement>('[data-shell-part="access-popover"]')!;
    expect(accessPopover).not.toBeNull();
    expect(accessPopover.textContent).toContain('AI model execution');
    expect(accessPopover.textContent).toContain('Local partner access');
    expect(accessPopover.textContent).toContain('Isolated App storage');
    expect(accessPopover.textContent).not.toContain('Partner management');
    expect(accessPopover.textContent).not.toContain('Local App service tunnel');
    expect(accessPopover.textContent).toContain('API keys');
    assertNoForbiddenJargon(shadow, 'v2 access scope EN');
    assertNoInlineStylesOrStyleTags(shadow);

    // Switch to ZH and confirm clean Chinese copy with zero forbidden jargon
    document.documentElement.setAttribute('lang', 'zh-CN');
    await Promise.resolve();
    expect(shadow.textContent).toContain('概览');
    expect(shadow.textContent).toContain('权限范围');
    assertNoForbiddenJargon(shadow, 'v2 access scope ZH');
    document.documentElement.setAttribute('lang', 'en');
    await Promise.resolve();

    // Footer Sign Out opens confirmation dialog; Confirm calls signOut()
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="footer-sign-out"]')!.click();
    expect(remote.mock.signOut).not.toHaveBeenCalled();
    expect(shadow.querySelector('[role="alertdialog"]')).not.toBeNull();
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="confirm-sign-out"]')!.click();
    expect(remote.mock.signOut).toHaveBeenCalledOnce();

    // 2. Desktop Native (home-managed): NO local Disconnect or Sign Out; delegates to Nimi Home
    document.body.replaceChildren();
    document.head.replaceChildren();
    const desktop = mountWithFeatures({ modelSettings: true, localAgents: false, agentManagement: false }, true);
    desktop.shell.openCenter();
    const dShadow = desktop.shadow;
    expect(dShadow.querySelector('[data-shell-action="footer-sign-out"]')).toBeNull();
    expect(dShadow.querySelector('[data-shell-part="center-footer"]')?.textContent).toContain('Current account');
    dShadow.querySelector<HTMLButtonElement>('[data-shell-action="connection-menu"]')!.click();
    const dConnPopover = dShadow.querySelector<HTMLElement>('[data-shell-part="connection-popover"]')!;
    expect(dConnPopover.textContent).toContain('Manage access in Nimi Home');
    expect(dConnPopover.textContent).toContain('Check connection');
    expect(dConnPopover.querySelector('[data-shell-action="connection"]')).toBeNull();
    assertNoForbiddenJargon(dShadow, 'v2 desktop connection popover');

    // Explicit Close (×) button dismisses the Center
    dShadow.querySelector<HTMLButtonElement>('.center-close')!.click();
    expect(dShadow.querySelector('dialog')).toBeNull();
  });

  it('shows unhealthy connection status pill in header and avoids pseudo-success toast on recheck when offline', async () => {
    const { shell, shadow, mock } = mountWithFeatures({ modelSettings: true, localAgents: true, agentManagement: false }, false);
    shell.openCenter();
    // Simulate recheck returning healthy -> flashes toast
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="connection-menu"]')!.click();
    const buttons = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.center-conn-action'));
    const checkBtn = buttons.find((b) => b.textContent?.includes('Check connection'))!;
    checkBtn.click();
    await vi.waitFor(() => expect(mock.recheck).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(shadow.querySelector('.center-toast-pill')?.textContent).toContain('Connection is active.'));

    // Transient recovering state with retained webView renders readable unhealthy pill in header
    const snap = mock.session.getSnapshot();
    mock.setSnapshot({
      ...snap,
      runtime: { status: 'recovering', displayName: 'Studio PC' },
      view: { viewKey: 'web-1', scope: null },
      webView: { viewKey: 'web-1', scope: null },
    });
    const connBtn = shadow.querySelector<HTMLButtonElement>('[data-shell-action="connection-menu"]')!;
    expect(connBtn.dataset.healthy).toBe('false');
    expect(connBtn.textContent).toContain('Reconnecting');
  });

  it('promotes a sole local partner into the single-row header when no top-level tabs exist, and keeps tabs when multi-domain', async () => {
    let reportSolePartner: ((partner: { readonly displayName: string; readonly avatarUrl: string | null } | null) => void) | undefined;
    const mount = vi.fn((_host: HTMLElement, _client: unknown, options: {
      hostDisplaysSolePartner?: boolean;
      onSolePartnerChange?: typeof reportSolePartner;
    }) => {
      reportSolePartner = options.onSolePartnerChange;
      return { dispose: vi.fn(), setLanguage: vi.fn(), requestLeave: (next: () => void) => next(), selectedAgentHandle: 'sole' as never };
    });
    vi.spyOn(agentLoader, 'loadAgentCenter').mockResolvedValue({ mount });

    // 1. Partner-only App (no tablist) -> promotes sole partner avatar & name into header
    const solo = mountWithFeatures({ modelSettings: false, localAgents: true, agentManagement: true });
    solo.shell.openCenter();
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
    expect(mount.mock.calls[0]![2].hostDisplaysSolePartner).toBe(true);
    expect(solo.shadow.querySelector('.center-head-title')?.textContent).toBe('Local agents');

    reportSolePartner?.({ displayName: '玉兔阿铃', avatarUrl: 'https://example.com/rabbit.png' });
    const headPartner = solo.shadow.querySelector('.center-head-partner');
    expect(headPartner).not.toBeNull();
    expect(headPartner?.textContent).toContain('玉兔阿铃');
    expect(headPartner?.querySelector('img')?.getAttribute('src')).toBe('https://example.com/rabbit.png');
    assertNoInlineStylesOrStyleTags(solo.shadow);

    // Reporting null (e.g. multiple partners) restores the generic title
    reportSolePartner?.(null);
    expect(solo.shadow.querySelector('.center-head-partner')).toBeNull();
    expect(solo.shadow.querySelector('.center-head-title')?.textContent).toBe('Local agents');

    // 2. Multi-domain App (AI Models + Partners -> has tablist) -> hostDisplaysSolePartner is false
    document.body.replaceChildren();
    document.head.replaceChildren();
    const multi = mountWithFeatures({ modelSettings: true, localAgents: true, agentManagement: true });
    multi.shell.openCenter({ section: 'agents' });
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
    expect(mount.mock.calls[1]![2].hostDisplaysSolePartner).toBe(false);
    expect(mount.mock.calls[1]![2].onSolePartnerChange).toBeUndefined();
    expect(multi.shadow.querySelector('.center-tabs')).not.toBeNull();
  });

  it('requireNimiRuntime / shell.requireRuntime guards connection, slot readiness, silent checks, and one-shot contextual prompts in EN & ZH', async () => {
    // 1. Missing <nimi-shell> -> shell-unavailable without throwing; aborted signal rejects cleanly
    const missingRes = await requireNimiRuntime({ timeoutMs: 20, feature: 'AI Draft', action: 'ai', slotId: 'writing' });
    expect(missingRes).toEqual({
      ok: false,
      reason: 'shell-unavailable',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: false,
      slotId: 'writing',
    });
    expect(isNimiConnectionRequiredResult(missingRes)).toBe(true);
    expect(isNimiConnectionRequiredResult({ ok: true, scope: {} })).toBe(false);

    const abortedCtrl = new AbortController();
    abortedCtrl.abort(new DOMException('Cancelled', 'AbortError'));
    await expect(requireNimiRuntime({ signal: abortedCtrl.signal })).rejects.toMatchObject({ name: 'AbortError' });

    // 2. guest-preview signed-out: silent check NEVER opens Center; interactive check opens non-locked contextual drawer
    mountBootstrap({
      appId: 'app.demo.fiction',
      displayName: 'Fiction Studio',
      accessMode: 'guest-preview',
      aiSlots: [
        { slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing Model', required: true },
        { slotId: 'review', capabilityContract: 'text.generate', label: 'Review Model', required: false },
      ],
    });
    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);
    const shadow = shell.shadowRoot!;

    // Passive silent check must NEVER open Nimi Center
    const silentOut = await requireNimiRuntime({ feature: 'AI Draft', action: 'ai', slotId: 'writing', silent: true });
    expect(silentOut).toEqual({
      ok: false,
      reason: 'signed-out',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: false,
      slotId: 'writing',
    });
    expect(shadow.querySelector('dialog')).toBeNull();
    expect(appMain.hasAttribute('inert')).toBe(false);

    // Interactive check opens non-locked dismissible drawer with EN contextual banner
    const promptedOut = await requireNimiRuntime({ feature: 'AI Draft', action: 'ai', slotId: 'writing' });
    expect(promptedOut).toEqual({
      ok: false,
      reason: 'signed-out',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: 'writing',
    });
    const dialog = shadow.querySelector<HTMLDialogElement>('dialog.center')!;
    expect(dialog.open).toBe(true);
    expect(dialog.dataset.locked).toBe('false');
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')?.textContent).toContain('Sign in and connect your Nimi PC to use "AI Draft".');
    assertNoForbiddenJargon(shadow, 'requireRuntime signed-out EN');
    assertNoInlineStylesOrStyleTags(shadow);

    // Updating prompt while Center is already open refreshes the prompt cleanly in ZH too
    document.documentElement.setAttribute('lang', 'zh-CN');
    await Promise.resolve();
    const zhPrompted = shell.requireRuntime({ feature: 'AI 续写', action: 'ai', slotId: 'writing' });
    expect(zhPrompted.ok).toBe(false);
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')?.textContent).toContain('使用「AI 续写」需要先登录并连接你的 Nimi 电脑。');
    assertNoForbiddenJargon(shadow, 'requireRuntime signed-out ZH');

    // Closing Center clears one-shot prompt so manual dock open has no stale prompt
    shell.closeCenter();
    expect(shadow.querySelector('dialog')).toBeNull();
    shell.openCenter({ section: 'account' });
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')).toBeNull();
    shell.closeCenter();
    document.documentElement.setAttribute('lang', 'en');
    await Promise.resolve();

    // Intermediate states map accurately (`checking` -> `connecting`, signed-in `connecting`/`recovering` -> `connecting`, `disconnected` -> `disconnected`, `unavailable` -> `unavailable`)
    const idSig = new AbortController().signal;
    mock.setSnapshot({ ...mock.session.getSnapshot(), identity: { status: 'checking' } });
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'connecting', prompted: false });

    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'disconnected', displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    const discPrompted = shell.requireRuntime({ feature: 'PC Sync', action: 'storage' });
    expect(discPrompted).toMatchObject({ ok: false, reason: 'disconnected', prompted: true });
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')?.textContent).toContain('Connect your Nimi PC to use "PC Sync".');
    expect(appMain.hasAttribute('inert')).toBe(false);

    mock.setSnapshot({
      ...mock.session.getSnapshot(),
      runtime: { status: 'recovering', displayName: 'Studio PC' },
    });
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'connecting', prompted: false });

    mock.setSnapshot({
      ...mock.session.getSnapshot(),
      runtime: { status: 'unavailable', displayName: 'Studio PC' },
    });
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'unavailable', prompted: false });

    // 3. Connect with real aiConfig mock: auth prompt clears automatically on connect!
    let writingMode: 'unset' | 'blocked' | 'ready' = 'unset';
    const aiClient = {
      aiConfig: {
        get: vi.fn(async ({ slotId }: { slotId?: string } = {}) => {
          if (slotId === 'writing' && writingMode === 'ready') {
            return {
              revision: '2',
              config: {
                owner: { owner: { oneofKind: 'app', app: { appId: 'app.demo.fiction' } } },
                capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
              },
              effectiveSelections: [{
                capabilityContract: 'text.generate',
                state: 'ready',
                reasons: [],
                resource: {
                  oneofKind: 'local',
                  local: {
                    loadoutRef: 'qwen-local',
                    label: 'Qwen Local',
                    capabilityContract: 'text.generate',
                    implementation: { implementationId: 'llama', driverId: 'llama', driverDialect: 'openai' },
                    implementationSupportedFeatures: [],
                    configuredFeatures: [],
                    state: 'ready',
                    reasons: [],
                  },
                },
              }],
            };
          }
          if (slotId === 'writing' && writingMode === 'blocked') {
            return {
              revision: '1',
              config: {
                owner: { owner: { oneofKind: 'app', app: { appId: 'app.demo.fiction' } } },
                capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
              },
              effectiveSelections: [{
                capabilityContract: 'text.generate',
                state: 'unavailable',
                reasons: ['LOCAL_MODEL_MISSING'],
              }],
            };
          }
          return { revision: '0', config: null, effectiveSelections: [] };
        }),
        listOptions: vi.fn(async ({ kind }: { kind: string }) => ({ kind, options: [], truncated: false })),
      },
    } as unknown as NimiAppRuntimeClient;

    const scopeCtrl = new AbortController();
    const scope = { client: aiClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: scopeCtrl.signal, viewKey: 'conn-1' };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope },
      webView: { viewKey: 'web-1', scope },
    });
    await shell.refreshSlots();
    // Auth prompt cleared automatically when connected!
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')).toBeNull();
    shell.closeCenter();

    // Without slotId -> returns ok: true, scope
    expect(await requireNimiRuntime({ feature: 'PC Sync', action: 'storage' })).toEqual({ ok: true, scope });

    expect(shell.requireRuntime({ slotId: 'undeclared' })).toMatchObject({ ok: false, reason: 'unavailable', prompted: false });

    // With declared slot in unset posture: silent -> no drawer; interactive -> opens models/writing with warning prompt
    const silentUnset = shell.requireRuntime({ feature: 'AI Draft', action: 'ai', slotId: 'writing', silent: true });
    expect(silentUnset).toEqual({
      ok: false,
      reason: 'slot-unconfigured',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: false,
      slotId: 'writing',
    });
    expect(shadow.querySelector('dialog')).toBeNull();

    const promptedUnset = shell.requireRuntime({ feature: 'AI Draft', action: 'ai', slotId: 'writing' });
    expect(promptedUnset).toEqual({
      ok: false,
      reason: 'slot-unconfigured',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: 'writing',
    });
    expect(shadow.querySelector('dialog')?.dataset.section).toBe('models');
    const unsetBanner = shadow.querySelector<HTMLElement>('[data-shell-part="center-prompt"]')!;
    expect(unsetBanner.dataset.tone).toBe('warning');
    expect(unsetBanner.textContent).toContain('Choose a model below before using "AI Draft".');
    assertNoForbiddenJargon(shadow, 'slot-unconfigured EN');
    assertNoInlineStylesOrStyleTags(shadow);

    // Blocked slot posture -> slot-blocked with danger prompt
    writingMode = 'blocked';
    await shell.refreshSlot('writing');
    const promptedBlocked = shell.requireRuntime({ feature: 'AI Draft', action: 'ai', slotId: 'writing' });
    expect(promptedBlocked).toEqual({
      ok: false,
      reason: 'slot-blocked',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: 'writing',
    });
    expect(shadow.querySelector<HTMLElement>('[data-shell-part="center-prompt"]')?.dataset.tone).toBe('danger');
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')?.textContent).toContain('currently unavailable');

    // Once slot becomes ready -> prompt clears automatically and requireRuntime returns { ok: true, scope }!
    writingMode = 'ready';
    await shell.refreshSlot('writing');
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')).toBeNull();
    expect(await requireNimiRuntime({ feature: 'AI Draft', action: 'ai', slotId: 'writing' })).toEqual({ ok: true, scope });

    // Aborted scope fails closed as disconnected
    scopeCtrl.abort();
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'disconnected', prompted: false });
  });

  it('<nimi-model-pill> passes contextual slot prompt when clicked while disconnected and clears it on connect', () => {
    mountBootstrap({
      appId: 'app.demo.pill-guest',
      displayName: 'Pill Guest App',
      accessMode: 'guest-preview',
      aiSlots: [{ slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing Model' }],
    });
    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    const pill = document.createElement('nimi-model-pill');
    pill.setAttribute('slot-id', 'writing');
    document.body.appendChild(pill);

    const pillBtn = pill.shadowRoot!.querySelector<HTMLButtonElement>('button.pill-trigger')!;
    pillBtn.click();

    const shadow = shell.shadowRoot!;
    const dialog = shadow.querySelector<HTMLDialogElement>('dialog.center')!;
    expect(dialog.open).toBe(true);
    expect(dialog.dataset.locked).toBe('false');
    expect(dialog.dataset.section).toBe('account');
    expect(appMain.hasAttribute('inert')).toBe(false);
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')?.textContent).toContain('choose a model for "Writing Model"');
    assertNoForbiddenJargon(shadow, 'model-pill disconnected EN');

    // Connect -> transitions cleanly to models/writing and clears the auth prompt
    const scope = {
      client: {
        aiConfig: {
          get: vi.fn(async () => ({ revision: '0', config: null, effectiveSelections: [] })),
          listOptions: vi.fn(async ({ kind }: { kind: string }) => ({ kind, options: [], truncated: false })),
        },
      } as unknown as NimiAppRuntimeClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'conn-pill-1',
    };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope },
      webView: { viewKey: 'web-1', scope },
    });
    expect(dialog.dataset.section).toBe('models');
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')).toBeNull();
  });

  it('enforces guest-preview security boundaries across manual sign-out, unexpected session loss, and account switch', async () => {
    mountBootstrap({
      appId: 'app.demo.guest-sec',
      displayName: 'Guest Sec App',
      accessMode: 'guest-preview',
      aiSlots: [{ slotId: 'main', capabilityContract: 'text.generate', label: 'Main' }],
    });
    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const reloadSpy = vi.fn();
    shell.onAccountSwitchReload = reloadSpy;
    const idSig = new AbortController().signal;
    const aiClient = {
      aiConfig: {
        get: vi.fn(async () => ({
          revision: '5',
          config: {
            owner: { owner: { oneofKind: 'app', app: { appId: 'app.demo.guest-sec' } } },
            capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
          },
          effectiveSelections: [{
            capabilityContract: 'text.generate',
            state: 'ready',
            reasons: [],
            resource: {
              oneofKind: 'local',
              local: {
                loadoutRef: 'local-1',
                label: 'Secret Private Model',
                capabilityContract: 'text.generate',
                implementation: { implementationId: 'llama', driverId: 'llama', driverDialect: 'openai' },
                implementationSupportedFeatures: [],
                configuredFeatures: [],
                state: 'ready',
                reasons: [],
              },
            },
          }],
        })),
        listOptions: vi.fn(async ({ kind }: { kind: string }) => ({ kind, options: [], truncated: false })),
      },
    } as unknown as NimiAppRuntimeClient;

    const scope1 = { client: aiClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-1' };
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: scope1, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: scope1 },
      webView: { viewKey: 'web-1', scope: scope1 },
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    await shell.refreshSlots();
    expect(shell.getSlotState('main')?.modelName).toBe('Secret Private Model');

    const scopeChanges: Array<unknown> = [];
    const revokedSpy = vi.fn();
    shell.addEventListener('nimi:scope-change', (ev) => scopeChanges.push(ev.detail.scope));
    shell.addEventListener('nimi:revoked', revokedSpy);

    // 1. Manual sign-out in guest-preview clears private caches, emits null scope, keeps guest mode interactive
    shell.triggerSignOut();
    expect(shell.getSlotState('main')?.modelName).toBe('');
    expect(shell.getSlotState('main')?.source).toBe('unset');
    expect(scopeChanges.at(-1)).toBeNull();
    expect(revokedSpy).not.toHaveBeenCalled();
    expect(appMain.hasAttribute('inert')).toBe(false);

    // 2. Re-connect as same Account A, then lose session unexpectedly WITHOUT an issue reasonCode -> locks Light DOM & emits nimi:revoked!
    const scope2 = { client: aiClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-2' };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-2', signal: idSig },
      runtime: { status: 'connected', scope: scope2, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-2', scope: scope2 },
      webView: { viewKey: 'web-2', scope: scope2 },
    });
    await shell.refreshSlots();
    expect(shell.getSlotState('main')?.modelName).toBe('Secret Private Model');
    expect(reloadSpy).not.toHaveBeenCalled();

    mock.setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(revokedSpy).toHaveBeenCalledTimes(1);
    expect(shell.getSlotState('main')?.modelName).toBe('');
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');
    expect(getPrimaryVisibleText(shell.shadowRoot!)).toContain('Session ended');
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'revoked', prompted: false });

    // 3. Subsequent sign-in as Account B triggers full document reload even after guest-preview sign-out/revocation
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Bob', accountId: 'acc-B' }, viewKey: 'id-3', signal: idSig },
      runtime: { status: 'connected', scope: scope2, displayName: 'Bob PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-3', scope: scope2 },
      webView: { viewKey: 'web-3', scope: scope2 },
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('uses one language for a sign-in card without letting display copy change access', () => {
    document.documentElement.lang = 'zh-CN';
    const zh = { displayName: '写作台', accessMode: 'guest-preview', description: 'first\nsecond' };
    mountBootstrap({
      appId: 'app.demo.writer', accessMode: 'auth-required',
      displayName: 'Writer', tagline: 'English tagline', description: 'English description',
      highlights: [{ title: 'English highlight' }], locales: { zh },
    });
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const { session } = createMockSession({
      identity: { status: 'signed-out' }, runtime: { status: 'disconnected' },
      busy: 'none', issue: null, pendingRevocation: false, revoked: false, view: null, webView: null,
    });
    shell.attachSession(session, { autoStart: false });
    document.body.appendChild(shell);
    const gate = shell.shadowRoot!.querySelector('[data-shell-part="gate-card"]')!;
    expect(gate.querySelector('h1')?.textContent).toBe('写作台');
    expect(gate.textContent).not.toMatch(/English|first/);
    expect(gate.querySelector('.gate-highlights, .gate-tagline')).toBeNull();
  });

  it('renders enhanced auth-required landing Gate Card with tagline, highlights, tunnel badge, value prop, and XSS-safe escaping in EN & ZH', async () => {
    const xssTitle = '</script><img src=x onerror=alert(1)>';
    mountBootstrap({
      appId: 'app.demo.tunnel-landing',
      displayName: 'Local Studio',
      locales: {
        zh: {
          displayName: '本地工作室',
          tagline: '用自己的电脑工作',
          description: '连接到电脑上的工作室。',
          highlights: [{ title: '私人工作区', description: xssTitle }],
        },
      },
      tagline: 'Private AI workspace on your own machine',
      description: 'Connect to your running desktop studio from anywhere.',
      highlights: [
        { title: 'Zero cloud lock-in', description: 'Run local and cloud models through your own PC.' },
        { title: xssTitle, description: '<script>window.__xss=1</script>Safe text' },
      ],
      iconUrl: '/_releases/1.0.0/app-icon.png',
      introductionUrl: 'https://nimi.ai/apps/local-studio',
      officialWebBaseUrl: 'https://nimi.ai',
      accessMode: 'auth-required',
      remoteAccess: {
        mode: 'pc-app-tunnel',
        routes: [{ path: '/api/health', methods: ['GET'], kind: 'http' }],
      },
    });

    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    const shadow = shell.shadowRoot!;
    assertNoInlineStylesOrStyleTags(shadow);
    assertNoForbiddenJargon(shadow, 'landing gate EN');

    const card = shadow.querySelector<HTMLElement>('[data-shell-part="gate-card"]')!;
    expect(card.dataset.layout).toBe('landing');
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(shadow.querySelector('img.app-icon')?.getAttribute('src')).toBe('/_releases/1.0.0/app-icon.png');
    expect(shadow.querySelector('.gate-carrier-badge')?.textContent).toBe('Runs on your Nimi PC');
    expect(shadow.querySelector('[data-shell-part="gate-tagline"]')?.textContent).toBe('Private AI workspace on your own machine');
    expect(shadow.querySelector('[data-shell-part="gate-highlights"]')?.textContent).toContain('Zero cloud lock-in');
    expect(shadow.querySelector('[data-shell-part="gate-value-prop"]')?.textContent).toContain('encrypted channel');
    expect(shadow.querySelector('a[href="https://nimi.ai/apps/local-studio"]')).not.toBeNull();
    expect(shadow.querySelector('a[href="https://nimi.ai/"]')).not.toBeNull();

    // XSS payload must be rendered purely as text (no injected <img> or <script> inside highlights!)
    const highlightsEl = shadow.querySelector('[data-shell-part="gate-highlights"]')!;
    expect(highlightsEl.querySelectorAll('img, script').length).toBe(0);
    expect(highlightsEl.textContent).toContain(xssTitle);

    // Live ZH locale switch keeps landing copy localized & jargon-free
    document.documentElement.setAttribute('lang', 'zh-CN');
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(shadow.querySelector('.gate-carrier-badge')?.textContent).toBe('运行在你的 Nimi 电脑');
    expect(shadow.querySelector('h1.title')?.textContent).toBe('本地工作室');
    expect(shadow.querySelector('.gate-tagline')?.textContent).toBe('用自己的电脑工作');
    expect(shadow.querySelector('.subtitle')?.textContent).toBe('连接到电脑上的工作室。');
    expect(shadow.querySelector('.gate-highlights')?.textContent).toContain('私人工作区');
    expect(shadow.querySelector('.gate-highlights')?.textContent).toContain(xssTitle);
    expect(shadow.querySelector('.gate-highlights img')).toBeNull();
    expect(shadow.textContent).not.toContain('Zero cloud lock-in');
    expect(shadow.querySelector('[data-shell-part="gate-highlights"]')?.textContent).toContain('核心能力');
    expect(shadow.querySelector('[data-shell-part="gate-value-prop"]')?.textContent).toContain('加密通道直连你的电脑');
    assertNoForbiddenJargon(shadow, 'landing gate ZH');
    document.documentElement.lang = 'en';
    await Promise.resolve();
    expect(shadow.querySelector('h1.title')?.textContent).toBe('Local Studio');
    expect(shadow.querySelector('.gate-highlights')?.textContent).toContain('Zero cloud lock-in');
    expect(shell.session).toBe(mock.session);
    expect(appMain.hasAttribute('inert')).toBe(true);
  });

  it('handles verifier regression cases: pendingRevocation/tunnelUnready prompts with live scope, unawaited initial slot refresh, and unexpected sign-out after manual disconnect', async () => {
    // 1. Prompt banner renders for tunnelUnready (waking) and pendingRevocation even while scope is still alive
    mountBootstrap({
      appId: 'app.demo.regressions',
      displayName: 'Regression App',
      accessMode: 'guest-preview',
      aiSlots: [{ slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing Model' }],
    });
    const appMain = document.createElement('main');
    document.body.appendChild(appMain);

    let resolveGet!: (val: { revision: string; config: null; effectiveSelections: [] }) => void;
    const pendingGet = vi.fn(
      () => new Promise<{ revision: string; config: null; effectiveSelections: [] }>((resolve) => { resolveGet = resolve; }),
    );
    const aiClient = {
      aiConfig: {
        get: pendingGet,
        listOptions: vi.fn(async ({ kind }: { kind: string }) => ({ kind, options: [], truncated: false })),
      },
    } as unknown as NimiAppRuntimeClient;

    const idSig = new AbortController().signal;
    const liveScope = {
      client: aiClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'conn-reg-1',
    };
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: liveScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: liveScope },
      webView: { viewKey: 'web-1', scope: liveScope },
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);
    const shadow = shell.shadowRoot!;

    // 2. Before initial refreshSlots() resolves (slot snapshot not yet observed), requireRuntime must NOT falsely block as slot-unconfigured
    expect(pendingGet).toHaveBeenCalledTimes(1);
    expect(shell.requireRuntime({ feature: 'AI Draft', slotId: 'writing' })).toMatchObject({ ok: false, reason: 'connecting', prompted: false });
    expect(shadow.querySelector('dialog')).toBeNull();

    // Once initial refresh resolves with an observed empty snapshot, requireRuntime DOES gate as slot-unconfigured
    resolveGet({ revision: '0', config: null, effectiveSelections: [] });
    await vi.waitFor(() => {
      expect(shell.requireRuntime({ feature: 'AI Draft', slotId: 'writing', silent: true })).toMatchObject({
        ok: false,
        reason: 'slot-unconfigured',
        slotId: 'writing',
      });
    });

    // 1a. tunnelUnready ('waking') while scope is still alive renders contextual auth prompt banner and clears when tunnel becomes ready
    shell.setTunnelStatus({ state: 'waking', pcDisplayName: 'Studio PC' });
    const wakingRes = shell.requireRuntime({ feature: 'PC Search', action: 'ai' });
    expect(wakingRes).toMatchObject({ ok: false, reason: 'connecting', prompted: true });
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')?.textContent).toContain('Connecting your Nimi PC to use "PC Search"');
    shell.setTunnelStatus({ state: 'ready', pcDisplayName: 'Studio PC' });
    expect(shadow.querySelector('[data-shell-part="center-prompt"]')).toBeNull();
    shell.closeCenter();

    // 1b. pendingRevocation while scope is still alive renders danger contextual auth prompt banner
    mock.setSnapshot({ ...mock.session.getSnapshot(), pendingRevocation: true, revoked: true, view: null, webView: null });
    const pendingRevRes = shell.requireRuntime({ feature: 'Cloud Save', action: 'storage' });
    expect(pendingRevRes).toMatchObject({ ok: false, reason: 'revoked', prompted: true });
    const revPrompt = shadow.querySelector<HTMLElement>('[data-shell-part="center-prompt"]')!;
    expect(revPrompt).not.toBeNull();
    expect(revPrompt.dataset.tone).toBe('danger');
    expect(revPrompt.textContent).toContain('Restore access for this App to use "Cloud Save".');

    // Restore clean connected state for regression #3
    mock.setSnapshot({
      ...mock.session.getSnapshot(),
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: liveScope },
      webView: { viewKey: 'web-1', scope: liveScope },
    });
    shell.closeCenter();

    // 3. triggerDisconnect() in guest-preview MUST NOT mask a subsequent unexpected identity loss
    const revokedSpy = vi.fn();
    shell.addEventListener('nimi:revoked', revokedSpy);
    shell.triggerDisconnect();
    expect(revokedSpy).not.toHaveBeenCalled();
    expect(appMain.hasAttribute('inert')).toBe(false);

    // Now identity unexpectedly drops to signed-out (issue: null) -> MUST emit nimi:revoked and lock sibling Light DOM!
    mock.setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(revokedSpy).toHaveBeenCalledTimes(1);
    expect(appMain.hasAttribute('inert')).toBe(true);
    expect(appMain.getAttribute('aria-hidden')).toBe('true');
    expect(shell.requireRuntime({ silent: true })).toMatchObject({ ok: false, reason: 'revoked', prompted: false });
  });

  it('emits explicit retained/reason on nimi:scope-change, exposes slot.ready + isNimiSlotReady, and awaits initial slot refresh in requireNimiRuntime', async () => {
    mountBootstrap({
      appId: 'app.demo.scope-reasons',
      displayName: 'Scope Reasons App',
      accessMode: 'guest-preview',
      aiSlots: [{ slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing Model' }],
    });

    let resolveGet!: (val: { revision: string; config: null; effectiveSelections: [] }) => void;
    const pendingGet = vi.fn(
      () => new Promise<{ revision: string; config: null; effectiveSelections: [] }>((resolve) => { resolveGet = resolve; }),
    );
    const aiClient = {
      aiConfig: {
        get: pendingGet,
        listOptions: vi.fn(async ({ kind }: { kind: string }) => ({ kind, options: [], truncated: false })),
      },
    } as unknown as NimiAppRuntimeClient;

    const idSig = new AbortController().signal;
    const scope1 = {
      client: aiClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'view-1',
    };
    const scope2 = {
      client: aiClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'view-1',
    };

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const scopeEvents: Array<{ scope: unknown; viewKey: string | null; retained: boolean; reason: string }> = [];
    shell.addEventListener('nimi:scope-change', (ev) => {
      scopeEvents.push({
        scope: ev.detail.scope,
        viewKey: ev.detail.viewKey,
        retained: ev.detail.retained,
        reason: ev.detail.reason,
      });
    });

    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    // 1. Connect -> reason: 'connected', retained: false
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: scope1, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'view-1', scope: scope1 },
      webView: { viewKey: 'view-1', scope: scope1 },
    });
    expect(scopeEvents.at(-1)).toEqual({ scope: scope1, viewKey: 'view-1', retained: false, reason: 'connected' });

    // Async requireNimiRuntime({ slotId }) awaits initial refreshSlot() instead of racing past unconfigured slot!
    const guardedPromise = requireNimiRuntime({ feature: 'AI Draft', action: 'ai', slotId: 'writing' });
    resolveGet({ revision: '0', config: null, effectiveSelections: [] });
    const guarded = await guardedPromise;
    expect(guarded).toMatchObject({ ok: false, reason: 'slot-unconfigured', prompted: true, slotId: 'writing' });
    expect(shell.getSlotState('writing')?.ready).toBe(false);
    expect(isNimiSlotReady(shell.getSlotState('writing'))).toBe(false);
    expect(isNimiSlotReady({
      slotId: 'writing',
      capabilityContract: 'text.generate',
      label: 'Writing',
      modelName: 'deepseek',
      source: 'cloud',
      posture: 'cloud-configured',
      ready: true,
    })).toBe(true);
    expect(isNimiSlotReady(null)).toBe(false);
    shell.closeCenter();

    // 2. Transient disconnect (retained webView) -> reason: 'transient-disconnect', retained: true
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'recovering', displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'view-1', scope: null },
      webView: { viewKey: 'view-1', scope: null },
    });
    expect(scopeEvents.at(-1)).toEqual({ scope: null, viewKey: 'view-1', retained: true, reason: 'transient-disconnect' });

    // 3. Reconnect same webView -> reason: 'connected', retained: true
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: scope2, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'view-1', scope: scope2 },
      webView: { viewKey: 'view-1', scope: scope2 },
    });
    expect(scopeEvents.at(-1)).toEqual({ scope: scope2, viewKey: 'view-1', retained: true, reason: 'connected' });

    // 4. Manual disconnect -> reason: 'manual-disconnect', retained: false
    shell.triggerDisconnect();
    expect(scopeEvents.at(-1)).toEqual({ scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' });

    // 5. Reconnect then manual sign-out -> reason: 'signed-out', retained: false
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: scope2, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'view-1', scope: scope2 },
      webView: { viewKey: 'view-1', scope: scope2 },
    });
    shell.triggerSignOut();
    await vi.waitFor(() => {
      expect(scopeEvents.at(-1)).toEqual({ scope: null, viewKey: null, retained: false, reason: 'signed-out' });
    });

    // 6. Reconnect then revocation -> reason: 'revoked', retained: false
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: scope2, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'view-1', scope: scope2 },
      webView: { viewKey: 'view-1', scope: scope2 },
    });
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'disconnected', displayName: 'Studio PC' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Access paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(scopeEvents.at(-1)).toEqual({ scope: null, viewKey: null, retained: false, reason: 'revoked' });
  });

  it('guest-preview revocation and unexpected session loss stay locked across sign-in start, failure, cancel, and unlock on same-account recovery', async () => {
    const appRoot = document.createElement('div');
    appRoot.id = 'app';
    appRoot.textContent = 'Private view';
    document.body.appendChild(appRoot);

    const bootstrap = document.createElement('script');
    bootstrap.id = 'nimi-shell-bootstrap';
    bootstrap.type = 'application/json';
    bootstrap.textContent = JSON.stringify({
      appId: 'nimi.guest.lock.test',
      displayName: 'Guest Lock Test',
      accessMode: 'guest-preview',
    });
    document.head.appendChild(bootstrap);

    const idSig = new AbortController().signal;
    const liveScope = {
      client: dummyClient,
      features: { modelSettings: false, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'acc-1-scope',
    };
    let signInCalls = 0;
    const mock = createMockSession({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    if (mock.session.account.kind === 'app-session') {
      mock.session.account.signIn = async () => {
        signInCalls += 1;
        // Mirrors app-session.ts synchronous busy + issue:null publish while preserving revoked latch before auth completes
        mock.setSnapshot({
          identity: { status: 'signed-out' },
          runtime: { status: 'disconnected' },
          busy: 'sign-in',
          issue: null,
          pendingRevocation: false,
          revoked: mock.session.getSnapshot().revoked,
          view: null,
          webView: null,
        });
      };
    }

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);
    const shadow = shell.shadowRoot!;

    // 1. Cold guest-preview visit is NOT blocked
    expect(appRoot.hasAttribute('inert')).toBe(false);
    expect(shadow.querySelector('dialog')).toBeNull();

    // 2. Sign in and connect private session
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: liveScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: liveScope },
      webView: { viewKey: 'web-1', scope: liveScope },
    });
    expect(appRoot.hasAttribute('inert')).toBe(false);

    // 3. Unexpected session loss locks sibling Light DOM and opens locked Gate Card
    mock.setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: { area: 'identity', message: 'Session revoked', reasonCode: 'AUTH_SESSION_REVOKED' },
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(appRoot.hasAttribute('inert')).toBe(true);
    expect(appRoot.getAttribute('aria-hidden')).toBe('true');
    expect(shadow.querySelector('dialog')).not.toBeNull();

    // 4. Clicking "Sign in with Nimi" starts sign-in (clearing issue: null), MUST stay locked
    const signInBtn = shadow.querySelector('button.btn-primary') as HTMLButtonElement | null;
    expect(signInBtn).not.toBeNull();
    signInBtn!.click();
    expect(signInCalls).toBe(1);
    expect(appRoot.hasAttribute('inert')).toBe(true);
    expect(appRoot.getAttribute('aria-hidden')).toBe('true');
    expect(shadow.querySelector('dialog')).not.toBeNull();
    expect((shadow.querySelector('button.btn-primary') as HTMLButtonElement | null)?.disabled).toBe(true);

    // 5. Sign-in fails or is cancelled -> MUST remain locked with button re-enabled
    mock.setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: { area: 'identity', message: 'Network failed', reasonCode: 'REALM_UNAVAILABLE' },
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(appRoot.hasAttribute('inert')).toBe(true);
    expect(shadow.querySelector('dialog')).not.toBeNull();
    expect((shadow.querySelector('button.btn-primary') as HTMLButtonElement | null)?.disabled).toBe(false);

    // 6. Same-account sign-in succeeds -> cleanly unlocks sibling Light DOM and closes Gate Card
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-2', signal: idSig },
      runtime: { status: 'connected', scope: liveScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-2', scope: liveScope },
      webView: { viewKey: 'web-2', scope: liveScope },
    });
    expect(appRoot.hasAttribute('inert')).toBe(false);
    expect(appRoot.getAttribute('aria-hidden')).toBeNull();
    expect(shadow.querySelector('dialog')).toBeNull();

    // 7. Runtime pause (signed-in) stays locked across Recheck start (issue: null) & failure until reconnected
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-2', signal: idSig },
      runtime: { status: 'disconnected', displayName: 'Studio PC' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(appRoot.hasAttribute('inert')).toBe(true);
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-2', signal: idSig },
      runtime: { status: 'connecting', displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(appRoot.hasAttribute('inert')).toBe(true);
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-2', signal: idSig },
      runtime: { status: 'disconnected', displayName: 'Studio PC' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Offline', reasonCode: 'RUNTIME_UNAVAILABLE' },
      pendingRevocation: false,
      revoked: true,
      view: null,
      webView: null,
    });
    expect(appRoot.hasAttribute('inert')).toBe(true);
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-2', signal: idSig },
      runtime: { status: 'connected', scope: liveScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-3', scope: liveScope },
      webView: { viewKey: 'web-3', scope: liveScope },
    });
    expect(appRoot.hasAttribute('inert')).toBe(false);

    // 8. Intentional sign-out returns cleanly to unlocked guest-preview
    shell.triggerSignOut();
    mock.setSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: null,
      webView: null,
    });
    expect(appRoot.hasAttribute('inert')).toBe(false);
    expect(shadow.querySelector('dialog')).toBeNull();

    // 9. Cross-account sign-in still triggers full reload
    const reloadSpy = vi.fn();
    shell.onAccountSwitchReload = reloadSpy;
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Bob', accountId: 'acc-2' }, viewKey: 'id-3', signal: idSig },
      runtime: { status: 'connected', scope: liveScope, displayName: 'Bob PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-4', scope: liveScope },
      webView: { viewKey: 'web-4', scope: liveScope },
    });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('requireNimiRuntime awaits superseding concurrent slot refreshes and fails closed when aiConfig.get throws', async () => {
    mountBootstrap({
      appId: 'nimi.slot.guard.test',
      displayName: 'Slot Guard Test',
      accessMode: 'guest-preview',
      aiSlots: [{ slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing' }],
    });

    const idSig = new AbortController().signal;
    const resolvers: Array<(value: unknown) => void> = [];
    let mode: 'pending' | 'throw' | 'configured' = 'pending';
    const aiClient = {
      aiConfig: {
        get: vi.fn(() => {
          if (mode === 'pending') {
            return new Promise((resolve) => {
              resolvers.push(resolve);
            });
          }
          if (mode === 'throw') {
            return Promise.reject(new Error('transient aiConfig read failure'));
          }
          return Promise.resolve({
            revision: '2',
            config: {
              owner: { owner: { oneofKind: 'app', app: { appId: 'nimi.slot.guard.test' } } },
              capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
            },
            effectiveSelections: [{
              capabilityContract: 'text.generate',
              state: 'ready',
              reasons: [],
              resource: {
                oneofKind: 'local',
                local: {
                  loadoutRef: 'local-1',
                  label: 'Local Model',
                  capabilityContract: 'text.generate',
                  implementation: { implementationId: 'llama', driverId: 'llama', driverDialect: 'openai' },
                  implementationSupportedFeatures: [],
                  configuredFeatures: [],
                  state: 'ready',
                  reasons: [],
                },
              },
            }],
          });
        }),
        listOptions: vi.fn().mockResolvedValue({ kind: 'candidates', options: [] }),
      },
    } as unknown as NimiAppRuntimeClient;

    const liveScope = {
      client: aiClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'slot-guard-scope',
    };

    const mock = createMockSession({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: liveScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-1', scope: liveScope },
      webView: { viewKey: 'web-1', scope: liveScope },
    });

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(mock.session, { autoStart: false });
    document.body.appendChild(shell);

    // Both guards join the initial read for the same record and scope.
    const p1 = requireNimiRuntime({ slotId: 'writing', silent: true });
    const p2 = requireNimiRuntime({ slotId: 'writing', silent: true });
    expect(resolvers).toHaveLength(1);
    resolvers[0]!({ revision: '0', config: null, effectiveSelections: [] });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toMatchObject({ ok: false, reason: 'slot-unconfigured', slotId: 'writing' });
    expect(r2).toMatchObject({ ok: false, reason: 'slot-unconfigured', slotId: 'writing' });

    // Counterexample (P1-07): first concurrent read REJECTS before the second read resolves empty ->
    // first caller must wait for the superseding read instead of failing open with { ok: true }.
    const raceResolvers: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
    const raceAiClient = {
      aiConfig: {
        get: vi.fn(() => new Promise((resolve, reject) => {
          raceResolvers.push({ resolve, reject });
        })),
        listOptions: vi.fn().mockResolvedValue({ kind: 'candidates', options: [] }),
      },
    } as unknown as NimiAppRuntimeClient;
    const raceScope = {
      client: raceAiClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'slot-guard-race-scope',
    };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: raceScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-race', scope: raceScope },
      webView: { viewKey: 'web-race', scope: raceScope },
    });
    const race1 = requireNimiRuntime({ slotId: 'writing', silent: true });
    const superseding = shell.refreshSlots();
    const race2 = requireNimiRuntime({ slotId: 'writing', silent: true });
    await vi.waitFor(() => expect(raceResolvers.length).toBeGreaterThanOrEqual(2));
    // Reject all superseded reads BEFORE the latest superseding read resolves empty.
    for (let i = 0; i < raceResolvers.length - 1; i += 1) {
      raceResolvers[i]!.reject(new Error('earlier concurrent read failed'));
    }
    await Promise.resolve();
    raceResolvers[raceResolvers.length - 1]!.resolve({ revision: '0', config: null, effectiveSelections: [] });
    const [raceRes1, raceRes2] = await Promise.all([race1, race2, superseding]);
    expect(raceRes1).toMatchObject({ ok: false, reason: 'slot-unconfigured', slotId: 'writing' });
    expect(raceRes2).toMatchObject({ ok: false, reason: 'slot-unconfigured', slotId: 'writing' });

    // Reconnect with a fresh scope whose aiConfig.get throws -> requireNimiRuntime must fail closed (unavailable)
    mode = 'throw';
    const failScope = {
      client: aiClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'slot-guard-scope-2',
    };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: failScope, displayName: 'Studio PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-2', scope: failScope },
      webView: { viewKey: 'web-2', scope: failScope },
    });
    const failed = await requireNimiRuntime({ slotId: 'writing', silent: true });
    expect(failed).toMatchObject({ ok: false, reason: 'unavailable', slotId: 'writing' });

    // Subsequent successful read recovers and admits the slot
    mode = 'configured';
    const recovered = await requireNimiRuntime({ slotId: 'writing', silent: true });
    expect(recovered).toEqual({ ok: true, scope: failScope });

    // Counterexample (cross-connection A -> B race): an operation initiated on scope A
    // must NOT be handed over to newly connected scope B with { ok: true } when A drops
    // before B's slot config finishes loading.
    let resolveScopeAGet!: (value: unknown) => void;
    const scopeAController = new AbortController();
    const scopeA = {
      client: {
        aiConfig: {
          get: vi.fn(() => new Promise((resolve) => { resolveScopeAGet = resolve; })),
          listOptions: vi.fn().mockResolvedValue({ kind: 'candidates', options: [] }),
        },
      } as unknown as NimiAppRuntimeClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: scopeAController.signal,
      viewKey: 'cross-conn-a',
    };
    let resolveScopeBGet!: (value: unknown) => void;
    const scopeB = {
      client: {
        aiConfig: {
          get: vi.fn(() => new Promise((resolve) => { resolveScopeBGet = resolve; })),
          listOptions: vi.fn().mockResolvedValue({ kind: 'candidates', options: [] }),
        },
      } as unknown as NimiAppRuntimeClient,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      signal: new AbortController().signal,
      viewKey: 'cross-conn-b',
    };
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: scopeA, displayName: 'PC A' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-a', scope: scopeA },
      webView: { viewKey: 'web-a', scope: scopeA },
    });
    const pendingFromA = requireNimiRuntime({ slotId: 'writing', silent: true });
    await vi.waitFor(() => expect(resolveScopeAGet).toBeTypeOf('function'));
    // Connection A drops and connection B connects while B's slot read is still pending.
    scopeAController.abort('disconnected');
    mock.setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: idSig },
      runtime: { status: 'connected', scope: scopeB, displayName: 'PC B' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      revoked: false,
      view: { viewKey: 'web-b', scope: scopeB },
      webView: { viewKey: 'web-b', scope: scopeB },
    });
    resolveScopeAGet({ revision: '0', config: null, effectiveSelections: [] });
    const crossResult = await pendingFromA;
    expect(crossResult).toMatchObject({ ok: false, reason: 'disconnected', slotId: 'writing' });
    // And once B's own unconfigured snapshot resolves, a fresh check on B also refuses cleanly.
    const pendingFromB = requireNimiRuntime({ slotId: 'writing', silent: true });
    await vi.waitFor(() => expect(resolveScopeBGet).toBeTypeOf('function'));
    resolveScopeBGet({ revision: '0', config: null, effectiveSelections: [] });
    expect(await pendingFromB).toMatchObject({ ok: false, reason: 'slot-unconfigured', slotId: 'writing' });
  });
});

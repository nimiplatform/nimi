import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runtimeAIConfigStructToJson } from '@nimiplatform/kit/core/sdk-contract';
import { AgentCenter } from '../src/components/AgentCenter.js';
import { AgentCenterBehaviorSection } from '../src/components/AgentCenterBehaviorSection.js';
import { AgentCenterAppearanceSection } from '../src/components/AgentCenterAppearanceSection.js';
import type { AgentCenterHostMechanics } from '../src/types.js';
import { sessionFor } from './session-fixture.js';
import { TestResourcePackTargetController } from './resource-pack-target-fixture.js';
import { createAgentCenterShellHostMechanics } from '../src/shell-appearance-adapter.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

if (!window.HTMLElement.prototype.scrollIntoView) {
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function render(element: ReactNode): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(element));
  return container;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function openTextCapability(node: HTMLElement): Promise<void> {
  const capability = node.querySelector(
    '[data-nimi-model-config-capability="text.generate"]',
  ) as HTMLButtonElement;
  expect(capability).toBeTruthy();
  await act(async () => { capability.click(); await Promise.resolve(); });
  await flush();
}

async function chooseLocalIntent(node: HTMLElement): Promise<void> {
  const trigger = node.querySelector(
    '[data-testid="model-config-model-trigger:text.generate"]',
  ) as HTMLButtonElement;
  expect(trigger).toBeTruthy();
  await act(async () => { trigger.click(); await Promise.resolve(); });
  await flush();
  const local = document.body.querySelector(
    '[data-nimi-model-picker-source="local"]',
  ) as HTMLButtonElement;
  expect(local).toBeTruthy();
  act(() => { local.click(); });
  const confirm = Array.from(document.body.querySelectorAll('button'))
    .find((button) => button.textContent?.trim() === 'Use this target') as HTMLButtonElement;
  expect(confirm).toBeTruthy();
  await act(async () => { confirm.click(); await Promise.resolve(); });
  await flush();
}

async function selectField(node: HTMLElement, ariaLabel: string, optionLabel: string): Promise<void> {
  const trigger = node.querySelector(`button[aria-label="${ariaLabel}"]`) as HTMLButtonElement;
  expect(trigger).toBeTruthy();
  await act(async () => { trigger.click(); await Promise.resolve(); });
  await flush();
  const option = Array.from(document.body.querySelectorAll('[role="option"]'))
    .find((entry) => entry.textContent?.includes(optionLabel)) as HTMLElement;
  expect(option).toBeTruthy();
  await act(async () => { option.click(); await Promise.resolve(); });
  await flush();
}

function behaviorField(node: HTMLElement, label: string): HTMLInputElement {
  const field = node.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(field).toBeTruthy();
  return field!;
}

function textButton(scope: ParentNode, label: string): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
    .find((item) => item.textContent?.trim() === label);
  expect(button).toBeTruthy();
  return button!;
}

function switchControl(node: HTMLElement, label: string): HTMLButtonElement {
  const control = node.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`);
  expect(control).toBeTruthy();
  return control!;
}

function changeBehaviorField(field: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
}

describe('AgentCenter UI session contract', () => {
  it('keeps the mounted editor and its unsaved draft across an unchanged-owner refresh', async () => {
    const session = await sessionFor();
    try {
      const node = render(<AgentCenter session={session} defaultSection="behavior" />);
      await flush();
      expect(node.textContent).not.toContain('Choose how your companion reaches out. You can keep chatting whether these options are on or off.');
      act(() => { switchControl(node, 'Reach out to me').click(); });
      const input = behaviorField(node, 'Maximum contacts per 24 hours');
      changeBehaviorField(input, '4');
      expect(input.value).toBe('4');
      await act(async () => { await session.refresh(); });
      expect(behaviorField(node, 'Maximum contacts per 24 hours')).toBe(input);
      expect(input.value).toBe('4');
      expect(node.querySelector('[data-agent-center-loading]')).toBeNull();
      expect(session.getSnapshot().state.autonomy.maxFreeContactsPerDay).toBe(3);
    } finally {
      act(() => { session.dispose(); });
    }
  });
  it('allows discarding a local edit when another window saved the same value', async () => {
    const session = await sessionFor({ autonomy: { freeContactEnabled:true, quietHours:null, maxFreeContactsPerDay:3,
      revision:'a1', enabled:true, mode:'low', budgetExhausted:false, usedTokensInWindow:0, dailyTokenBudget:100,
      maxBackgroundOutputTokens:10, windowStartedAt:null, suspendedUntil:null } });
    const snapshot = session.getSnapshot();
    const node = render(<AgentCenterBehaviorSection session={session} snapshot={snapshot} />);
    changeBehaviorField(behaviorField(node, 'Maximum contacts per 24 hours'), '4');
    act(() => { root!.render(<AgentCenterBehaviorSection session={session} snapshot={{ ...snapshot, state: { ...snapshot.state,
      autonomy: { ...snapshot.state.autonomy, revision:'a2', maxFreeContactsPerDay:4 } } }} />); });
    expect(node.textContent).toContain('Settings were updated elsewhere.');
    const discard = textButton(node, 'Discard changes');
    expect(discard.disabled).toBe(false);
    act(() => discard.click());
    expect(node.textContent).not.toContain('Settings were updated elsewhere.');
  });

  it('preserves off mode and quiet hours on contact edits until life is explicitly enabled', async () => {
    const quietHours = { timezone: 'Asia/Shanghai', startMinute: 1321, endMinute: 17 };
    const session = await sessionFor({ autonomy: {
      revision: '1', enabled: false, mode: 'off', freeContactEnabled: true, quietHours,
      maxFreeContactsPerDay: 3, budgetExhausted: false, usedTokensInWindow: 0,
      dailyTokenBudget: 100, maxBackgroundOutputTokens: 10, windowStartedAt: null, suspendedUntil: null,
    } });
    const node = render(<AgentCenter defaultSection="behavior" session={session} />);
    await flush();
    act(() => { switchControl(node, 'Reach out to me').click(); });
    await act(async () => { textButton(node, 'Save changes').click(); });
    await flush();
    expect(session.getSnapshot().state.autonomy).toMatchObject({
      enabled: false, mode: 'off', freeContactEnabled: false, quietHours,
    });
    act(() => { switchControl(node, 'Autonomous life').click(); });
    await act(async () => { textButton(node, 'Save changes').click(); });
    await flush();
    expect(session.getSnapshot().state.autonomy).toMatchObject({
      enabled: true, mode: 'low', freeContactEnabled: false, quietHours,
    });
    act(() => { session.dispose(); });
  });

  it('distinguishes committed state from drafts and saves independent companionship settings', async () => {
    const session = await sessionFor({ autonomy: { freeContactEnabled:false, quietHours:null, maxFreeContactsPerDay:3,
      revision:'a1', enabled:true, mode:'low', budgetExhausted:false, usedTokensInWindow:0, dailyTokenBudget:100,
      maxBackgroundOutputTokens:10, windowStartedAt:null, suspendedUntil:null } });
    const update = vi.spyOn(session, 'updateAutonomy');
    const node = render(<AgentCenter defaultSection="behavior" session={session} />);
    await flush();
    const contact = switchControl(node, 'Reach out to me');
    expect(contact.getAttribute('aria-checked')).toBe('false');
    expect(switchControl(node, 'Autonomous life').getAttribute('aria-checked')).toBe('true');
    expect(node.textContent).not.toContain('Current: Off');
    expect(node.textContent).not.toContain('Current: On');

    await selectField(node, 'Life planning frequency', 'Frequent');
    expect(update).not.toHaveBeenCalled();
    expect(session.getSnapshot().state.autonomy.mode).toBe('low');

    act(() => { contact.click(); });
    expect(contact.getAttribute('aria-checked')).toBe('true');
    expect(node.textContent).not.toContain('Current: Off');
    expect(node.textContent).toContain('Save to allow proactive contact');
    changeBehaviorField(behaviorField(node, 'Maximum contacts per 24 hours'), '4');
    await act(async () => { textButton(node, 'Save changes').click(); await Promise.resolve(); });
    await flush();

    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      mode: 'high',
      freeContactEnabled: true,
      maxFreeContactsPerDay: 4,
    }));
    expect(session.getSnapshot().state.autonomy).toMatchObject({ enabled: true, mode: 'high', freeContactEnabled: true, maxFreeContactsPerDay: 4 });
    expect(node.textContent).toContain('Changes applied.');
    expect(node.textContent).not.toContain('Save to allow proactive contact');
    act(() => { session.dispose(); });
  });

  it('guards keyboard and pointer navigation plus close while a behavior draft is dirty', async () => {
    const session = await sessionFor();
    const close = vi.fn();
    const node = render(<AgentCenter defaultSection="behavior" placementActions={{ close }} session={session} />);
    await flush();
    act(() => { switchControl(node, 'Reach out to me').click(); });
    await flush();
    const behaviorTab = node.querySelector<HTMLButtonElement>('#agent-center-tab-behavior')!;
    act(() => {
      behaviorTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(document.body.textContent).toContain('Discard unsaved changes?');
    expect(node.querySelector('#agent-center-panel-behavior')).not.toBeNull();
    act(() => { textButton(document.body, 'Keep editing').click(); });
    expect(switchControl(node, 'Reach out to me').getAttribute('aria-checked')).toBe('true');

    act(() => { node.querySelector<HTMLButtonElement>('#agent-center-tab-cognition')!.click(); });
    expect(document.body.textContent).toContain('Discard unsaved changes?');
    act(() => { textButton(document.body, 'Discard and leave').click(); });
    expect(node.querySelector('#agent-center-panel-cognition')).not.toBeNull();
    act(() => { node.querySelector<HTMLButtonElement>('#agent-center-tab-behavior')!.click(); });
    expect(switchControl(node, 'Reach out to me').getAttribute('aria-checked')).toBe('false');

    act(() => { switchControl(node, 'Reach out to me').click(); });
    await flush();
    act(() => { node.querySelector<HTMLButtonElement>('button[aria-label="Close Agent Center"]')!.click(); });
    expect(close).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Discard unsaved changes?');
    act(() => { textButton(document.body, 'Discard and leave').click(); });
    expect(close).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().state.autonomy.freeContactEnabled).toBe(false);
    act(() => { session.dispose(); });
  });

  it('blocks navigation while saving and restores close after a confirmed save', async () => {
    const session = await sessionFor();
    const close = vi.fn();
    const updateAutonomy = session.updateAutonomy.bind(session);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(session, 'updateAutonomy').mockImplementation(async (input) => { await gate; return updateAutonomy(input); });
    const node = render(<AgentCenter defaultSection="behavior" placementActions={{ close }} session={session} />);
    await flush();
    act(() => { switchControl(node, 'Reach out to me').click(); });
    await flush();
    await act(async () => { textButton(node, 'Save changes').click(); await Promise.resolve(); });
    expect(textButton(node, 'Saving…').disabled).toBe(true);
    act(() => { node.querySelector<HTMLButtonElement>('button[aria-label="Close Agent Center"]')!.click(); });
    act(() => { node.querySelector<HTMLButtonElement>('#agent-center-tab-cognition')!.click(); });
    expect(close).not.toHaveBeenCalled();
    expect(node.querySelector('#agent-center-panel-behavior')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Discard unsaved changes?');

    await act(async () => { release(); await Promise.resolve(); });
    await flush();
    expect(node.textContent).toContain('Changes applied.');
    act(() => { node.querySelector<HTMLButtonElement>('button[aria-label="Close Agent Center"]')!.click(); });
    expect(close).toHaveBeenCalledTimes(1);
    act(() => { session.dispose(); });
  });

  it('explains invalid contact limits and quiet hours without sending a mutation', async () => {
    const session = await sessionFor({ autonomy: { freeContactEnabled:true, quietHours:{ timezone:'UTC', startMinute:1320, endMinute:480 }, maxFreeContactsPerDay:3,
      revision:'a1', enabled:true, mode:'low', budgetExhausted:false, usedTokensInWindow:0, dailyTokenBudget:100,
      maxBackgroundOutputTokens:10, windowStartedAt:null, suspendedUntil:null } });
    const update = vi.spyOn(session, 'updateAutonomy');
    const node = render(<AgentCenterBehaviorSection session={session} snapshot={session.getSnapshot()} />);
    const limit = behaviorField(node, 'Maximum contacts per 24 hours');
    changeBehaviorField(limit, '0');
    await act(async () => { textButton(node, 'Save changes').click(); await Promise.resolve(); });
    expect(update).not.toHaveBeenCalled();
    expect(limit.getAttribute('aria-invalid')).toBe('true');
    expect(limit.value).toBe('0');
    expect(node.textContent).toContain('Proactive contact requires at least 1 when enabled.');

    changeBehaviorField(limit, '2');
    const quietEnd = behaviorField(node, 'Until');
    changeBehaviorField(quietEnd, '22:00');
    await act(async () => { textButton(node, 'Save changes').click(); await Promise.resolve(); });
    expect(update).not.toHaveBeenCalled();
    expect(quietEnd.getAttribute('aria-invalid')).toBe('true');
    expect(node.textContent).toContain('Quiet hours cannot start and end at the same time.');
    for (const label of ['From', 'Until']) {
      changeBehaviorField(behaviorField(node, 'From'), '22:00');
      changeBehaviorField(quietEnd, '08:00');
      const emptyTime = behaviorField(node, label);
      changeBehaviorField(emptyTime, '');
      await act(async () => { textButton(node, 'Save changes').click(); await Promise.resolve(); });
      expect(update).not.toHaveBeenCalled();
      expect(emptyTime.getAttribute('aria-invalid')).toBe('true');
      expect(node.textContent).toContain('Enter both a start and end time for quiet hours.');
    }
    act(() => { session.dispose(); });
  });
  it('renders from the Manager Session and exposes only UI composition props', async () => {
    const intent = {
      capabilityContract: 'text.generate',
      route: { oneofKind: 'local' as const, local: {} },
      requiredFeatures: [] as string[],
    };
    const session = await sessionFor({
      sharedAIConfig: {
        aiConfig: {
          owner: {
            owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} },
          },
          capabilities: [intent],
        },
        revision: '1',
        intents: [{ capability: 'text.generate', route: 'local', requiredFeatures: [] }],
      },
    });
    const node = render(
      <AgentCenter
        chrome="standalone"
        identity={{ displayName: 'Nimi', avatarFallback: 'N' }}
        session={session}
      />,
    );
    await flush();
    const surface = node.querySelector('[data-chat-agent-center="true"]') as HTMLElement;
    expect(surface).not.toBeNull();
    expect(surface.className).toContain('h-full');
    expect(surface.className).toContain('flex-col');
    expect(surface.className).not.toContain('shadow-[var(--nimi-elevation-raised)]');
    const panel = node.querySelector('[role="tabpanel"]') as HTMLElement;
    expect(panel.className).toContain('flex-1');
    expect(panel.className).not.toContain('overflow-y-auto');
    expect(panel.querySelector('[data-radix-scroll-area-viewport]')).not.toBeNull();
    expect(node.textContent).toContain('Nimi');
    // Text already works. The outstanding model in this account is the embedding model.
    expect(panel.textContent).not.toContain('Set up the conversation and memory models.');
    expect(panel.textContent).toContain('Memory embedding');
    act(() => { root!.render(<AgentCenter session={session} i18n={{ language: 'zh-CN', t: (key) => key }} />); });
    await flush();
    const translated = node.querySelector('#agent-center-panel-overview')!;
    expect(translated.textContent).toContain('记忆向量');
    expect(translated.textContent).not.toContain('请设置对话和记忆模型');
  });

  it('uses controlled active-section and placement callbacks', async () => {
    const session = await sessionFor();
    let closed = 0;
    const node = render(
      <AgentCenter
        activeSection="cognition"
        placementActions={{ close: () => { closed += 1; } }}
        session={session}
      />,
    );
    await flush();
    expect(node.querySelector('#agent-center-panel-cognition')).not.toBeNull();
    const close = node.querySelector('button[aria-label="Close Agent Center"]');
    act(() => (close as HTMLButtonElement).click());
    expect(closed).toBe(1);
  });

  it('exposes bounded Memory pagination with localized pending and error states', async () => {
    const session = await sessionFor({
      cognitionMemory: {
        outcome: 'ready',
        enabled: true,
        adoptionRequired: false,
        items: [{
          memoryId: 'memory-page-1',
          content: 'First bounded page',
          epistemicStatus: 'explicit',
          lifecycle: 'current',
          occurredAt: '2026-08-27T10:00:00Z',
          updatedAt: '2026-08-27T10:00:00Z',
          sourceExplanation: 'Committed user message',
        }],
        currentCount: 2,
        supersededCount: 0,
        forgottenCount: 0,
        nextPageToken: 'opaque-page-2',
      },
    });
    let rejectPage: ((reason?: unknown) => void) | undefined;
    const pendingPage = new Promise<never>((_resolve, reject) => { rejectPage = reject; });
    const loadMore = vi.spyOn(session, 'loadMoreMemory').mockReturnValue(pendingPage);
    const node = render(<AgentCenter activeSection="cognition" session={session} />);
    await flush();

    const button = node.querySelector('[data-agent-center-memory-load-more="true"]') as HTMLButtonElement;
    expect(button.textContent).toContain('Load more');
    act(() => button.click());
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Loading more');

    rejectPage?.(new Error('page owner unavailable'));
    await flush();
    expect(loadMore).toHaveBeenCalledTimes(1);
    expect(node.textContent).toContain('Could not load more Memory.');
    expect(node.querySelector('details')?.textContent).toContain('page owner unavailable');
  });

  it('keeps delete-all reachable when the bounded page is empty but owner counts remain', async () => {
    const session = await sessionFor({
      cognitionMemory: {
        outcome: 'ready', enabled: true, adoptionRequired: false, items: [],
        currentCount: 0, supersededCount: 0, forgottenCount: 1, nextPageToken: null,
      },
    });
    const node = render(<AgentCenter activeSection="cognition" session={session} />);
    await flush();
    const deleteAll = Array.from(node.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Delete all Memory') as HTMLButtonElement;
    expect(deleteAll).toBeTruthy();
    expect(deleteAll.disabled).toBe(false);
  });

  it('keeps Behavior state visible but routes unavailable owner actions to the Runtime surface', async () => {
    const session = await sessionFor({ runtimeError: 'LOCAL_APP_ACCESS_DENIED' });
    let opened = 0;
    const node = render(
      <AgentCenter
        activeSection="behavior"
        placementActions={{ openRuntimeSettings: () => { opened += 1; } }}
        session={session}
      />,
    );
    await flush();

    const handoff = node.querySelector(
      '[data-agent-center-next-step-action="openRuntimeSettings"]',
    ) as HTMLButtonElement;
    expect(handoff).toBeTruthy();
    act(() => handoff.click());
    expect(opened).toBe(1);
    expect(session.getSnapshot()).toMatchObject({
      phase: 'degraded',
      state: { autonomy: { revision: '1', enabled: false } },
      availability: { updateAutonomy: { state: 'unavailable', reason: 'owner-rejected' } },
    });
  });

  it('uses the canonical i18n seam without copy-object props', async () => {
    const session = await sessionFor();
    const node = render(
      <AgentCenter
        i18n={{
          language: 'en',
          t(key) { return key === 'AgentCenter.cognition.title' ? 'Mind projection' : key; },
        }}
        activeSection="cognition"
        session={session}
      />,
    );
    await flush();
    expect(node.textContent).toContain('Mind projection');
  });

  it('routes section changes without exposing a carrier distinction', async () => {
    const session = await sessionFor();
    const changes: string[] = [];
    const node = render(<AgentCenter onSectionChange={(section) => changes.push(section)} session={session} />);
    await flush();
    const behavior = node.querySelector('[data-testid="chat-agent-center-section:behavior"]') as HTMLButtonElement;
    act(() => behavior.click());
    expect(changes).toEqual(['behavior']);
    expect(node.querySelector('#agent-center-panel-behavior')).not.toBeNull();
    expect(node.innerHTML).not.toMatch(/carrier|permission-posture|posture-group/u);
  });

  it('roams section tabs with arrow keys using roving tabindex', async () => {
    const session = await sessionFor();
    const node = render(<AgentCenter session={session} />);
    await flush();
    const overview = node.querySelector('#agent-center-tab-overview') as HTMLButtonElement;
    expect(overview).toBeTruthy();
    act(() => { overview.focus(); });
    act(() => {
      overview.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    const appearance = node.querySelector('#agent-center-tab-appearance') as HTMLButtonElement;
    expect(document.activeElement).toBe(appearance);
    expect(appearance.tabIndex).toBe(0);
    expect(overview.tabIndex).toBe(-1);
    expect(node.querySelector('#agent-center-panel-appearance')).not.toBeNull();
    act(() => {
      appearance.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(overview);
    expect(node.querySelector('#agent-center-panel-overview')).not.toBeNull();
  });

  it('renders AIConfig, behavior, and appearance sections through session-owned state', async () => {
    const session = await sessionFor({
      autonomy: { freeContactEnabled:false,quietHours:null,maxFreeContactsPerDay:3,
        revision: 'a1', enabled: true, mode: 'low', budgetExhausted: false,
        usedTokensInWindow: 1, dailyTokenBudget: 100, maxBackgroundOutputTokens: 10,
        windowStartedAt: null, suspendedUntil: null,
      },
      appearance: { status: 'not_configured', presentationRevision: 'p1' },
    });
    for (const section of ['ai-config', 'behavior', 'appearance'] as const) {
      const node = render(<AgentCenter activeSection={section} chrome="embedded" session={session} />);
      await flush();
      expect(node.querySelector(`#agent-center-panel-${section}`)).not.toBeNull();
      act(() => root?.unmount());
      root = null;
      container?.remove();
      container = null;
    }
  });

  it('explicit activity refresh also refreshes canonical usage without a duplicate initial Manager read', async () => {
    const session = await sessionFor();
    const refresh = vi.spyOn(session, 'refresh').mockResolvedValue(undefined);
    const node = render(<AgentCenter activeSection="behavior" session={session} />);
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1); // AgentCenter owns the initial Manager read.
    await act(async () => {
      const button = Array.from(node.querySelectorAll('button')).find(item => item.textContent === 'Refresh');
      expect(button).toBeTruthy();
      button?.click();
      await flush();
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('routes the background picker through the existing canonical appearance action', async () => {
    let backgroundSelections = 0;
    const session = await sessionFor({}, {
      async selectBackground() {
        backgroundSelections += 1;
        return {
          intent: { backgroundAssetReference: 'asset://background/selected' },
          importedAssets: [{
            role: 'background',
            fileName: 'selected.png',
            mediaType: 'image/png',
            content: Uint8Array.from([1, 2, 3]),
            sha256: 'b'.repeat(64),
          }],
        };
      },
    });
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();

    const chooseBackground = Array.from(node.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Choose image') as HTMLButtonElement;
    expect(chooseBackground).toBeTruthy();
    act(() => chooseBackground.click());
    const confirm = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Choose file and replace') as HTMLButtonElement;
    expect(confirm).toBeTruthy();
    await act(async () => { confirm.click(); await Promise.resolve(); });
    await flush();

    expect(backgroundSelections).toBe(1);
    expect(session.getSnapshot().state.appearance.backgroundRef).toBe('asset://background/selected');

    const clear = () => Array.from(node.querySelectorAll('button')).find(button => button.textContent === 'Use default background');
    const action = vi.spyOn(session, 'replaceAppearance');
    const expectedRevision = session.getSnapshot().state.appearance.presentationRevision;
    expect(clear()).toBeDefined();
    act(() => clear()!.click());
    const dialogButton = (label: string) => Array.from(document.querySelectorAll('[role="dialog"] button'))
      .find(button => button.textContent === label) as HTMLButtonElement;
    act(() => dialogButton('Cancel').click());
    await flush();
    expect(action).not.toHaveBeenCalled();
    expect(session.getSnapshot().state.appearance.backgroundRef).toBe('asset://background/selected');
    act(() => clear()!.click());
    await act(async () => { dialogButton('Use default').click(); await Promise.resolve(); });
    await flush();
    expect(action).toHaveBeenCalledExactlyOnceWith({
      expectedRevision,
      intent: { backgroundAssetReference: null },
      importedAssets: [],
    });
    expect(session.getSnapshot().state.appearance.backgroundRef).toBeNull();
    expect(node.textContent).toContain('Using default background');
    expect(clear()).toBeUndefined();
    expect(backgroundSelections).toBe(1);
  });

  it.each([
    ['agent-presentation-asset-structure-invalid', 'incomplete or damaged'],
    ['agent-presentation-asset-dependency-missing', 'required files'],
    ['agent-presentation-backend-incompatible', 'matching body'],
    ['agent-presentation-asset-integrity-mismatch', 'incomplete or damaged'],
    ['agent-presentation-asset-type-invalid', 'expected format'],
  ])('lets the user choose another work after %s', async (reasonCode, hint) => {
    const selectAvatar = vi.fn<NonNullable<AgentCenterHostMechanics['selectAvatar']>>()
      .mockRejectedValueOnce(Object.assign(new Error(reasonCode), { reasonCode }))
      .mockRejectedValueOnce(Object.assign(new Error('selection canceled'), { reasonCode: 'selection-canceled' }));
    const session = await sessionFor({
      appearance: { status: 'ready', presentationRevision: '7', contentFormat: 'glb', avatarAssetRef: 'glb_original', avatarAssetValid: true },
    }, { selectAvatar });
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();
    const pick = async () => {
      const button = Array.from(node.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Import animated GLB')!;
      expect(button.disabled).toBe(false);
      act(() => button.click());
      const confirm = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Choose file and replace')!;
      act(() => confirm.click());
      await flush();
    };
    await pick();
    expect(session.getSnapshot().availability.replaceAppearance.state).toBe('available');
    expect(node.textContent).toContain(hint);
    expect(node.textContent).not.toContain(reasonCode);
    expect(node.querySelector('[data-agent-center-load-error]')).toBeNull();
    expect(session.getSnapshot().state.appearance).toMatchObject({ presentationRevision: '7', avatarAssetRef: 'glb_original' });
    await pick();
    expect(selectAvatar).toHaveBeenCalledTimes(2);
    expect(node.querySelector('[data-agent-center-validation-reason]')).toBeNull();
  });

  it('does not claim the work stayed unchanged after losing a commit receipt', async () => {
    const selectAvatar = vi.fn<NonNullable<AgentCenterHostMechanics['selectAvatar']>>()
      .mockRejectedValueOnce(Object.assign(new Error('Offline'), { reasonCode: 'runtime-service-unavailable' }));
    const session = await sessionFor({}, { selectAvatar });
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();
    act(() => Array.from(node.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Import VRM')!.click());
    act(() => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Choose file')!.click());
    await flush();
    expect(node.textContent).toContain('could not confirm');
    expect(node.textContent).not.toContain('was not changed');
    expect(session.getSnapshot().availability.replaceAppearance.state).toBe('unavailable');
    expect(selectAvatar).toHaveBeenCalledTimes(1);
  });

  it('restores a saved appearance and fences concurrent writes', async () => {
    let releaseSelection: (() => void) | undefined;
    const selectionGate = new Promise<void>((resolve) => { releaseSelection = resolve; });
    const selectAvatar = vi.fn<NonNullable<AgentCenterHostMechanics['selectAvatar']>>(async (kind) => {
      await selectionGate;
      return {
        intent: { contentFormat: kind === 'live2d' ? 'live2d' : 'vrm', avatarAssetReference: 'avatar:replacement' },
        importedAssets: [{
          role: 'avatar', fileName: 'replacement.zip', mediaType: 'application/zip',
          content: Uint8Array.from([1, 2, 3]), sha256: 'a'.repeat(64),
        }],
      };
    });
    const selectBackground = vi.fn<NonNullable<AgentCenterHostMechanics['selectBackground']>>(async () => ({
      intent: { backgroundAssetReference: 'background:replacement' },
      importedAssets: [{
        role: 'background', fileName: 'replacement.png', mediaType: 'image/png',
        content: Uint8Array.from([4, 5, 6]), sha256: 'b'.repeat(64),
      }],
    }));
    const hostMechanics: AgentCenterHostMechanics = {
      selectAvatar,
      selectBackground,
    };
    const session = await sessionFor({
      appearance: {
        status: 'ready', presentationRevision: '3', contentFormat: 'vrm',
        avatarAssetRef: 'avatar:original', avatarAssetValid: true,
        defaultVoiceReference: 'preset_voice_id:original',
        previousSelection: { contentFormat: 'live2d', avatarAssetReference: 'avatar:older' },
      },
    }, hostMechanics);
    const restoreCalls = vi.spyOn(session, 'restorePreviousAppearance');
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();
    const button = (label: string): HTMLButtonElement => {
      const found = Array.from(node.querySelectorAll('button'))
        .find((entry) => entry.textContent?.trim() === label);
      expect(found, label).toBeTruthy();
      return found!;
    };
    const assertWritesDisabled = () => {
      for (const label of [
        'Import Live2D', 'Import VRM', 'Choose image',
        'Restore previous appearance', 'Clear selection',
      ]) {
        expect(button(label).disabled, label).toBe(true);
      }
      expect((node.querySelector('[role="switch"]') as HTMLButtonElement).disabled).toBe(true);
    };
    try {
      expect(button('Restore previous appearance').disabled).toBe(false);
      expect(button('Clear selection').disabled).toBe(false);
      act(() => { button('Import Live2D').click(); });
      const confirm = Array.from(document.body.querySelectorAll('button'))
        .find((entry) => entry.textContent?.trim() === 'Choose file and replace')!;
      act(() => { confirm.click(); confirm.click(); });
      await flush();
      expect(selectAvatar).toHaveBeenCalledTimes(1);
      assertWritesDisabled();
      act(() => { button('Restore previous appearance').click(); });
      expect(restoreCalls).not.toHaveBeenCalled();

      await act(async () => { releaseSelection?.(); });
      await flush();
      expect(session.getSnapshot().state.appearance).toMatchObject({
        avatarAssetRef: 'avatar:replacement', contentFormat: 'live2d', presentationRevision: '4',
        previousSelection: { avatarAssetReference: 'avatar:original', contentFormat: 'vrm' },
      });
      expect(node.querySelector('[data-agent-center-appearance-operation="saved"]')).toBeTruthy();
      expect(node.textContent).toContain('View this work in a compatible desktop app.');
      const restore = button('Restore previous appearance');
      expect(restore.disabled).toBe(false);
      act(() => { restore.click(); restore.click(); });
      expect(restoreCalls).toHaveBeenCalledTimes(1);
      assertWritesDisabled();
      act(() => {
        button('Import VRM').click();
        button('Choose image').click();
        button('Clear selection').click();
        (node.querySelector('[role="switch"]') as HTMLButtonElement).click();
      });
      expect(selectAvatar).toHaveBeenCalledTimes(1);
      expect(selectBackground).not.toHaveBeenCalled();
      await flush();
      expect(session.getSnapshot().state.appearance).toMatchObject({
        avatarAssetRef: 'avatar:original', contentFormat: 'vrm', presentationRevision: '5',
        defaultVoiceReference: 'preset_voice_id:original', avatarAutoplay: false,
      });
      expect(node.querySelector('[data-agent-center-appearance-operation="restored"]')).toBeTruthy();
      expect(button('Import VRM').disabled).toBe(false);
    } finally {
      releaseSelection?.();
      restoreCalls.mockRestore();
    }
  });

  it('identifies a body and its current motion, with a direct motion-only choice', async () => {
    const selectAvatar = vi.fn().mockRejectedValue({ reasonCode: 'selection-canceled' });
    const session = await sessionFor({
      appearance: { status: 'ready', presentationRevision: '4', contentFormat: 'vrm',
        avatarAssetRef: 'vrm_current', motionAssetRef: 'motion_current' },
    }, { selectAvatar });
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();
    expect(node.textContent).toContain('figure.vrm');
    expect(node.textContent).toContain('listening.vrma');
    const motion = Array.from(node.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Change VRMA motion')!;
    expect(motion.closest('[hidden]')).toBeNull();
    act(() => motion.click());
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('only the listening motion changes');
    act(() => Array.from(dialog.querySelectorAll('button')).find(b => b.textContent === 'Choose file and replace')!.click());
    await flush();
    expect(selectAvatar).toHaveBeenCalledWith('vrma');
    expect(session.getSnapshot().state.appearance.motionAssetRef).toBe('motion_current');
  });

  it('presents desktop choice inside Appearance and discloses the supported imports on demand', async () => {
    const session = await sessionFor({
      appearance: { status: 'ready', presentationRevision: '4', contentFormat: 'vrm', avatarAssetRef: 'vrm_current', avatarAssetValid: true },
    }, { selectAvatar: vi.fn() });
    const node = render(<AgentCenter activeSection="appearance" session={session} desktopDisplay={<section aria-label="Desktop companion" />} />);
    await flush();
    const choice = node.querySelector('[aria-label="Desktop companion"]');
    expect(choice?.closest('[role="tabpanel"]')?.id).toBe('agent-center-panel-appearance');
    const formats = node.querySelector<HTMLElement>('#appearance-file-options')!;
    expect(formats.hidden).toBe(true);
    const reveal = node.querySelector<HTMLButtonElement>('[aria-controls="appearance-file-options"]')!;
    act(() => reveal.click());
    expect(formats.hidden).toBe(false);
    expect(formats.textContent).toContain('Import VRM');
    expect(reveal.getAttribute('aria-expanded')).toBe('true');
    act(() => reveal.click());
    expect(formats.hidden).toBe(true);
  });

  it('allows explicit restore from a saved work with no running display', async () => {
    const session = await sessionFor({
      appearance: {
        status: 'ready', presentationRevision: '4', contentFormat: 'live2d',
        avatarAssetRef: 'avatar:replacement', avatarAssetValid: true,
        previousSelection: { contentFormat: 'vrm', avatarAssetReference: 'avatar:original' },
      },
    });
    const snapshot = session.getSnapshot();
    const node = render(<AgentCenterAppearanceSection session={session} snapshot={snapshot} />);
    expect(node.textContent).toContain('View this work in a compatible desktop app.');
    const restore = Array.from(node.querySelectorAll('button'))
      .find((entry) => entry.textContent?.trim() === 'Restore previous appearance')!;
    expect(restore).toBeTruthy();
    expect(restore.disabled).toBe(false);
    await act(async () => { restore.click(); });
    await flush();
    expect(session.getSnapshot().state.appearance).toMatchObject({
      contentFormat: 'vrm', avatarAssetRef: 'avatar:original', presentationRevision: '5',
    });
    expect(node.querySelector('[data-agent-center-appearance-operation="restored"]')).toBeTruthy();
  });

  it('keeps the current appearance and shows no failure or success when the file picker is canceled', async () => {
    const session = await sessionFor({}, createAgentCenterShellHostMechanics({
      async pickAvatarAssetMaterial() { return null; },
      async pickBackgroundAssetMaterial() { return null; },
    }));
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();
    const before = session.getSnapshot().state.appearance;
    for (const label of ['Import VRM', 'Choose image']) {
      const trigger = Array.from(node.querySelectorAll('button')).find(button => button.textContent?.trim() === label)!;
      act(() => trigger.click());
      const confirm = Array.from(document.body.querySelectorAll('button')).find(button => button.textContent?.trim()
        === (label === 'Import VRM' ? 'Choose file' : 'Choose file and replace'))!;
      await act(async () => { confirm.click(); await Promise.resolve(); });
      await flush();
      expect(node.querySelector('[data-agent-center-appearance-operation]')).toBeNull();
      expect(session.getSnapshot().state.appearance).toEqual(before);
    }
  });

  it('opens the shared memory model without treating navigation as consent to enable or configure it', async () => {
    const session = await sessionFor({
      cognitionMemory: { outcome: 'unconfigured', enabled: true, adoptionRequired: false, items: [],
        currentCount: 0, supersededCount: 0, forgottenCount: 0, nextPageToken: null },
    });
    const node = render(<AgentCenter defaultSection="cognition" session={session} />);
    await flush();
    const before = session.getSnapshot().state.sharedAIConfig;
    const setup = Array.from(node.querySelectorAll('button')).find(button => button.textContent?.trim() === 'View model settings')!;
    act(() => setup.click());
    await flush();
    expect(node.querySelector('[data-nimi-model-config-capability="text.embed"]')).toBeTruthy();
    expect(session.getSnapshot().state.sharedAIConfig).toEqual(before);
  });

  it('explains sample playback and takes an unconfigured companion to shared models without changing any voice', async () => {
    const session = await sessionFor({});
    const node = render(<AgentCenter defaultSection="appearance" session={session} />);
    await flush();
    expect(node.textContent).toContain('A profile sample is for listening only');
    const setup = Array.from(node.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Configure speech')!;
    const before = session.getSnapshot().state.appearance;
    act(() => setup.click());
    await flush();
    expect(node.querySelector('[data-nimi-model-config-capability="audio.synthesize"]')).toBeTruthy();
    expect(session.getSnapshot().state.appearance).toEqual(before);
  });

  it('offers speech setup directly when no voices are available', async () => {
    const session = await sessionFor({});
    const openSetup = vi.fn();
    const node = render(<AgentCenter activeSection="appearance" session={session} placementActions={{ openReferenceVoiceSetup: openSetup }} />);
    await flush();
    expect(node.querySelector('[role="combobox"]')).toBeNull();
    const setup = Array.from(node.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Configure speech')!;
    act(() => setup.click());
    expect(openSetup).toHaveBeenCalledWith('synthesis');
    expect(node.textContent).toContain('Choose a voice to turn on automatic reading.');
    expect(node.querySelector('[data-agent-center-avatar-autoplay] [role="switch"]')?.getAttribute('aria-label'))
      .toBe('Read new replies aloud on the desktop');
  });

  it.each([undefined, false])('hides the entire Resource Pack card when showResourcePack=%s without clearing its selection', async (showResourcePack) => {
    const session = await sessionFor({
      appearance: {
        status: 'not_configured',
        presentationRevision: '4',
        resourcePackSelection: {
          assetRef: 'pack_0123456789ab',
          targetId: 'zhiyu-experience-surface',
          targetVersion: 1,
        },
      },
    });
    const node = render(<AgentCenter activeSection="appearance" session={session} showResourcePack={showResourcePack} />);
    await flush();

    expect(node.querySelector('[data-agent-center-resource-pack-card="true"]')).toBeNull();
    expect(node.querySelector('[data-agent-center-background-import="true"]')).toBeTruthy();
    expect(session.getSnapshot().state.appearance.resourcePackSelection?.assetRef).toBe('pack_0123456789ab');

    act(() => { root?.render(<AgentCenter activeSection="appearance" session={session} showResourcePack />); });
    await flush();
    expect(node.querySelector('[data-agent-center-resource-pack-selected="pack_0123456789ab"]')).toBeTruthy();
  });

  it('renders an explicitly enabled Resource Pack card on a non-Zhiyu mount and routes only its placement entry', async () => {
    let placements = 0;
    const session = await sessionFor({}, undefined, undefined, undefined, {
      availability: { state: 'available', reasonCode: null, actionHint: null },
      async open() {
        placements += 1;
        return {
          status: 'unavailable',
          reasonCode: 'target-app-unavailable',
          actionHint: 'open_conversation_app_and_retry',
        };
      },
    });
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();

    const card = node.querySelector('[data-agent-center-resource-pack-card="true"]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('Using default appearance');
    expect(card.querySelector('[data-agent-center-resource-pack-action="select"]')).toBeNull();
    expect(card.querySelector('[data-agent-center-resource-pack-action="apply"]')).toBeNull();
    const place = card.querySelector('[data-agent-center-resource-pack-action="place"]') as HTMLButtonElement;
    await act(async () => { place.click(); await Promise.resolve(); });
    await flush();
    expect(placements).toBe(1);
    const feedback = [...card.querySelectorAll('[role="status"]')];
    expect(feedback.some((notice) => /conversation app/i.test(notice.textContent ?? ''))).toBe(true);
  });

  it('keeps an unsupported style out of preview and makes the diagnostic optional', async () => {
    const controller = new TestResourcePackTargetController();
    const session = await sessionFor({}, {
      async selectResourcePack() {
        throw Object.assign(new Error('style.css: Property position is not allowed.'), { category: 'style' });
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session}
      i18n={{ language: 'zh', t: key => key }} />);
    await flush();
    const card = node.querySelector<HTMLElement>('[data-agent-center-resource-pack-card]')!;
    await act(async () => { card.querySelector<HTMLButtonElement>('[data-agent-center-resource-pack-action="select"]')!.click(); });
    await flush();
    expect(card.textContent).toContain('不支持的样式');
    expect(card.querySelector('details')?.textContent).toContain('style.css');
    expect(card.querySelector('[data-agent-center-resource-pack-action="apply"]')).toBeNull();
  });

  it('shows Apply only for a current target preview and cancels that review when Appearance unmounts', async () => {
    const controller = new TestResourcePackTargetController();
    const session = await sessionFor({}, {
      async selectResourcePack() {
        return {
          role: 'resource-pack',
          fileName: 'technical-pack-a.nimipack',
          mediaType: 'application/vnd.nimi.resource-pack+zip',
          content: Uint8Array.from([7, 8, 9]),
          sha256: 'c'.repeat(64),
        };
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();
    const select = node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement;
    expect(select).toBeTruthy();
    expect(node.querySelector('[data-agent-center-resource-pack-action="apply"]')).toBeNull();

    await act(async () => { select.click(); await Promise.resolve(); });
    await flush();
    expect(node.querySelector('[data-agent-center-resource-pack-phase="preview"]')).toBeTruthy();
    expect(node.querySelector('[data-agent-center-resource-pack-action="apply"]')).toBeTruthy();
    expect(node.querySelector('[data-agent-center-resource-pack-action="cancel"]')).toBeTruthy();

    act(() => root?.unmount());
    root = null;
    expect(controller.calls).toContainEqual(['cancelPreview']);
  });

  it('fences a preview that finishes after the Appearance card unmounts', async () => {
    const controller = new TestResourcePackTargetController();
    let releasePreview: (() => void) | undefined;
    controller.beginPreviewGate = new Promise<void>((resolve) => { releasePreview = resolve; });
    const session = await sessionFor({}, {
      async selectResourcePack() {
        return {
          role: 'resource-pack',
          fileName: 'late-preview.nimipack',
          mediaType: 'application/vnd.nimi.resource-pack+zip',
          content: Uint8Array.from([7, 8, 9]),
          sha256: 'c'.repeat(64),
        };
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();

    act(() => {
      (node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).click();
    });
    while (!controller.calls.some((entry) => Array.isArray(entry) && entry[0] === 'beginPreview')) {
      await act(async () => { await Promise.resolve(); });
    }
    act(() => root?.unmount());
    root = null;
    await act(async () => {
      releasePreview?.();
      await Promise.resolve();
    });

    expect(controller.getSnapshot()).toMatchObject({ phase: 'default', reviewFileName: null });
  });

  it('returns keyboard focus to the persistent Resource Pack status after Cancel and Apply', async () => {
    const controller = new TestResourcePackTargetController();
    const session = await sessionFor({}, {
      async selectResourcePack() {
        return {
          role: 'resource-pack',
          fileName: 'technical-pack-a.nimipack',
          mediaType: 'application/vnd.nimi.resource-pack+zip',
          content: Uint8Array.from([7, 8, 9]),
          sha256: 'c'.repeat(64),
        };
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();
    const status = node.querySelector('[data-agent-center-resource-pack-card="true"] [role="status"]') as HTMLElement;

    await act(async () => {
      (node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();
    act(() => (node.querySelector('[data-agent-center-resource-pack-action="cancel"]') as HTMLButtonElement).click());
    expect(document.activeElement).toBe(status);

    await act(async () => {
      (node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();
    await act(async () => {
      (node.querySelector('[data-agent-center-resource-pack-action="apply"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();
    expect(document.activeElement).toBe(status);
  });

  it('disables sibling Appearance mutations while Resource Pack Apply is pending', async () => {
    const controller = new TestResourcePackTargetController();
    const session = await sessionFor({}, {
      async selectResourcePack() {
        return {
          role: 'resource-pack', fileName: 'pending.nimipack',
          mediaType: 'application/vnd.nimi.resource-pack+zip',
          content: Uint8Array.from([7, 8, 9]), sha256: 'c'.repeat(64),
        };
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();
    await act(async () => {
      (node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();
    act(() => { controller.prepareApply(); });
    await flush();

    for (const label of ['Import Live2D', 'Import VRM']) {
      const button = Array.from(node.querySelectorAll('button'))
        .find((entry) => entry.textContent?.trim() === label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
    }
    expect((node.querySelector('[data-agent-center-background-import="true"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables sibling Appearance mutations while Resource Pack Clear is in flight', async () => {
    const controller = new TestResourcePackTargetController();
    const session = await sessionFor({
      appearance: {
        status: 'not_configured',
        presentationRevision: '4',
        resourcePackSelection: {
          assetRef: 'pack_0123456789ab',
          targetId: 'zhiyu-experience-surface',
          targetVersion: 1,
        },
      },
    }, undefined, undefined, controller);
    let releaseClear: (() => void) | undefined;
    const clearGate = new Promise<void>((resolve) => { releaseClear = resolve; });
    const pendingSession = {
      ...session,
      appearance: {
        ...session.appearance,
        clearResourcePack: async () => { await clearGate; },
      },
    } as typeof session;
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={pendingSession} />);
    await flush();

    act(() => {
      (node.querySelector('[data-agent-center-resource-pack-action="clear"]') as HTMLButtonElement).click();
    });
    await flush();

    for (const label of ['Import Live2D', 'Import VRM']) {
      const button = Array.from(node.querySelectorAll('button'))
        .find((entry) => entry.textContent?.trim() === label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
    }
    expect((node.querySelector('[data-agent-center-background-import="true"]') as HTMLButtonElement).disabled).toBe(true);

    releaseClear?.();
    await flush();
  });

  it('disables Resource Pack mutations while another Appearance save is in flight', async () => {
    const controller = new TestResourcePackTargetController();
    let releaseBackground: (() => void) | undefined;
    const backgroundGate = new Promise<void>((resolve) => { releaseBackground = resolve; });
    const session = await sessionFor({
      appearance: {
        status: 'not_configured',
        presentationRevision: '4',
        resourcePackSelection: {
          assetRef: 'pack_0123456789ab',
          targetId: 'zhiyu-experience-surface',
          targetVersion: 1,
        },
      },
    }, {
      async selectBackground() {
        await backgroundGate;
        return {
          intent: { backgroundAssetReference: 'asset://background/selected' },
          importedAssets: [{
            role: 'background', fileName: 'selected.png', mediaType: 'image/png',
            content: Uint8Array.from([1, 2, 3]), sha256: 'b'.repeat(64),
          }],
        };
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();

    act(() => {
      (node.querySelector('[data-agent-center-background-import="true"]') as HTMLButtonElement).click();
    });
    const confirm = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Choose file and replace') as HTMLButtonElement;
    act(() => { confirm.click(); });
    await flush();

    expect((node.querySelector('[data-agent-center-resource-pack-action="clear"]') as HTMLButtonElement).disabled).toBe(true);

    releaseBackground?.();
    await flush();
  });

  it('clears Resource Pack busy and ignores late errors when the Agent session changes', async () => {
    const controllerA = new TestResourcePackTargetController();
    let rejectSelectionA: ((reason?: unknown) => void) | undefined;
    const selectionA = new Promise<never>((_resolve, reject) => { rejectSelectionA = reject; });
    const sessionA = await sessionFor({}, {
      selectResourcePack: () => selectionA,
      async selectBackground() {
        return {
          intent: { backgroundAssetReference: 'asset://background/a' },
          importedAssets: [{
            role: 'background', fileName: 'a.png', mediaType: 'image/png',
            content: Uint8Array.from([1]), sha256: 'a'.repeat(64),
          }],
        };
      },
    }, undefined, controllerA);
    const sessionB = await sessionFor({}, {
      async selectResourcePack() { return null; },
      async selectBackground() {
        return {
          intent: { backgroundAssetReference: 'asset://background/b' },
          importedAssets: [{
            role: 'background', fileName: 'b.png', mediaType: 'image/png',
            content: Uint8Array.from([2]), sha256: 'b'.repeat(64),
          }],
        };
      },
    }, undefined, new TestResourcePackTargetController());
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={sessionA} />);
    await flush();

    act(() => {
      (node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).click();
    });
    await flush();
    expect((node.querySelector('[data-agent-center-background-import="true"]') as HTMLButtonElement).disabled).toBe(true);

    act(() => { root?.render(<AgentCenter showResourcePack activeSection="appearance" session={sessionB} />); });
    await flush();
    expect((node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).disabled).toBe(false);
    expect((node.querySelector('[data-agent-center-background-import="true"]') as HTMLButtonElement).disabled).toBe(false);

    rejectSelectionA?.(new Error('Agent A picker failed late'));
    await flush();
    expect(node.textContent).not.toContain('Agent A picker failed late');
  });

  it('shows the current Resource Pack operation error alongside an existing fallback mismatch', async () => {
    const controller = new TestResourcePackTargetController();
    controller.renderFailure = new Error('Selected A cannot render.');
    const session = await sessionFor({
      appearance: {
        status: 'not_configured',
        presentationRevision: '4',
        resourcePackSelection: {
          assetRef: 'pack_0123456789ab',
          targetId: 'zhiyu-experience-surface',
          targetVersion: 1,
        },
      },
    }, {
      async selectResourcePack() {
        return {
          role: 'resource-pack', fileName: 'invalid-b.nimipack',
          mediaType: 'application/vnd.nimi.resource-pack+zip',
          content: Uint8Array.from([1, 2, 3]), sha256: 'invalid',
        };
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();

    await act(async () => {
      (node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();

    expect(node.textContent).toContain('selected Resource Pack is not rendering');
    expect(node.textContent).toContain('Agent Center Host returned invalid Resource Pack material.');
  });

  it('keeps an established Preview mounted across a background refresh', async () => {
    const controller = new TestResourcePackTargetController();
    const session = await sessionFor({}, {
      async selectResourcePack() {
        return {
          role: 'resource-pack', fileName: 'refresh-safe.nimipack',
          mediaType: 'application/vnd.nimi.resource-pack+zip',
          content: Uint8Array.from([7, 8, 9]), sha256: 'c'.repeat(64),
        };
      },
    }, undefined, controller);
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();
    await act(async () => {
      (node.querySelector('[data-agent-center-resource-pack-action="select"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    await flush();
    const cancels = controller.calls.filter((entry) => Array.isArray(entry) && entry[0] === 'cancelPreview').length;
    await act(async () => { await session.refresh(); });
    expect(node.querySelector('[data-agent-center-loading="true"]')).toBeNull();
    expect(node.querySelector('[data-agent-center-resource-pack-phase="preview"]')).toBeTruthy();
    expect(controller.calls.filter((entry) => Array.isArray(entry) && entry[0] === 'cancelPreview')).toHaveLength(cancels);
  });

  it('keeps canonical selected state and Clear on the shared non-rendering card', async () => {
    const session = await sessionFor({
      appearance: {
        status: 'not_configured',
        presentationRevision: '4',
        resourcePackSelection: {
          assetRef: 'pack_0123456789ab',
          targetId: 'zhiyu-experience-surface',
          targetVersion: 1,
        },
      },
    });
    const node = render(<AgentCenter showResourcePack activeSection="appearance" session={session} />);
    await flush();
    expect(node.querySelector('[data-agent-center-resource-pack-selected="pack_0123456789ab"]')).toBeTruthy();
    const clear = node.querySelector('[data-agent-center-resource-pack-action="clear"]') as HTMLButtonElement;
    expect(clear).toBeTruthy();
    await act(async () => { clear.click(); await Promise.resolve(); });
    await flush();
    expect(session.getSnapshot().state.appearance.resourcePackSelection).toBeNull();
    const status = node.querySelector('[data-agent-center-resource-pack-card="true"] [role="status"]') as HTMLElement;
    expect(status.textContent).toContain('Using default appearance');
    expect(document.activeElement).toBe(status);
  });

  it.each([
    { budget: null, enabled: true, progress: false },
    { budget: 0, enabled: true, progress: false },
    { budget: 100, enabled: false, progress: false },
    { budget: 100, enabled: true, progress: false },
  ])('does not invent a budget ratio for $budget tokens when enabled=$enabled', async ({ budget, enabled, progress }) => {
    const session = await sessionFor({ autonomy: { freeContactEnabled:false,quietHours:null,maxFreeContactsPerDay:3,
      revision: 'a1', enabled, mode: enabled ? 'low' : 'off', budgetExhausted: false,
      usedTokensInWindow: 25, dailyTokenBudget: 100, maxBackgroundOutputTokens: 10,
      windowStartedAt: null, suspendedUntil: null,
    } });
    const snapshot = session.getSnapshot();
    const node = render(<AgentCenterBehaviorSection session={session} snapshot={{
      ...snapshot, state: { ...snapshot.state, autonomy: { ...snapshot.state.autonomy, dailyTokenBudget: budget } },
    }} />);
    expect(Boolean(node.querySelector('[data-agent-center-budget-progress="true"]'))).toBe(progress);
    expect(node.textContent).not.toContain('/ 0 tokens');
    if (budget === null) expect(node.textContent).toContain('25 / —');
    if (budget === 100) expect(node.textContent).toContain('25 / 100');
  });

  it('rejects invalid budget numbers without sending a mutation', async () => {
    const session = await sessionFor({
      autonomy: { freeContactEnabled:false,quietHours:null,maxFreeContactsPerDay:3,
        revision: 'a1', enabled: true, mode: 'low', budgetExhausted: false,
        usedTokensInWindow: 1, dailyTokenBudget: 100, maxBackgroundOutputTokens: 10,
        windowStartedAt: null, suspendedUntil: null,
      },
    });
    const update = vi.spyOn(session, 'updateAutonomy').mockRejectedValue(new Error('invalid budget'));
    const node = render(<AgentCenter activeSection="behavior" session={session} />);
    await flush();

    const daily = behaviorField(node, 'Tokens per 24-hour window');
    const perGeneration = behaviorField(node, 'Output limit per background generation');
    changeBehaviorField(daily, '-1');
    changeBehaviorField(perGeneration, '1.5');
    await act(async () => { textButton(node, 'Save changes').click(); await Promise.resolve(); });

    expect(update).not.toHaveBeenCalled();
    expect(daily.getAttribute('aria-invalid')).toBe('true');
    expect(daily.closest('details')?.open).toBe(true);
    expect(node.textContent).toContain('The 24-hour token allowance must be a non-negative whole number.');
    expect(node.querySelector('[role="alert"]')).toBeTruthy();
  });

  it('allows first-time configuration after Runtime reports canonical AIConfig absence', async () => {
    const session = await sessionFor({ sharedAIConfig: null });

    const node = render(<AgentCenter activeSection="ai-config" session={session} />);
    await flush();
    expect(node.querySelector('[data-nimi-agent-center-shared-scope="true"]')?.textContent)
      .toContain('Shared across all Local Partners');
    await openTextCapability(node);
    await chooseLocalIntent(node);
    const configure = node.querySelector(
      '[data-testid="model-config-save:text.generate"]',
    ) as HTMLButtonElement;
    expect(configure).toBeTruthy();
    expect(configure.disabled).toBe(false);
    expect(node.textContent).not.toContain('Runtime is offline');

    await act(async () => { configure.click(); await Promise.resolve(); });
    await flush();
    expect(session.getSnapshot().state.sharedAIConfig?.aiConfig.capabilities)
      .toEqual([expect.objectContaining({ capabilityContract: 'text.generate' })]);
  });

  it('writes a Local text.generate intent without exposing model targets', async () => {
    const session = await sessionFor();
    const node = render(<AgentCenter activeSection="ai-config" session={session} />);
    await flush();
    expect(node.querySelector('[data-nimi-agent-center-shared-scope="true"]')?.textContent)
      .toContain('Shared across all Local Partners');
    await openTextCapability(node);
    expect(node.querySelector('[data-nimi-model-config-defaults="text.generate"]')).not.toBeNull();
    expect(node.textContent).toContain('Default parameters');
    await chooseLocalIntent(node);
    const configure = node.querySelector(
      '[data-testid="model-config-save:text.generate"]',
    ) as HTMLButtonElement;
    expect(configure).toBeTruthy();
    await act(async () => { configure.click(); await Promise.resolve(); });
    await flush();

    const config = session.getSnapshot().state.sharedAIConfig?.aiConfig;
    expect(config?.owner?.owner.oneofKind).toBe('runtimeLocalAgentSubsystem');
    expect(config?.capabilities).toEqual([expect.objectContaining({
      capabilityContract: 'text.generate',
      route: { oneofKind: 'local', local: {} },
    })]);
    expect(JSON.stringify(config)).not.toContain('targetRef');
  });

  it('saves an exact Cloud Connector and target without a second confirmation gate', async () => {
    const connector = {
      connectorRef: 'connector-1', label: 'Work account', provider: 'openai',
      state: 'ready' as const, reasons: [],
    };
    const target = {
      connectorRef: 'connector-1',
      label: 'gpt-test',
      capabilityContract: 'text.generate',
      target: {
        provider: 'openai',
        modelId: 'gpt-test',
        wireDialect: 'openai.responses',
        targetSource: 'catalog' as const,
      },
      supportedFeatures: [], state: 'ready' as const, reasons: [],
    };
    const session = await sessionFor({}, null, {
      connectors: [connector],
      targets: [target],
    });
    const node = render(<AgentCenter activeSection="ai-config" session={session} />);
    await flush();
    expect(node.querySelector('[data-nimi-agent-center-shared-scope="true"]')?.textContent)
      .toContain('Shared across all Local Partners');
    await openTextCapability(node);
    const modelTrigger = node.querySelector(
      '[data-testid="model-config-model-trigger:text.generate"]',
    ) as HTMLButtonElement;
    await act(async () => { modelTrigger.click(); await Promise.resolve(); });
    await flush();
    const cloudTab = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Cloud') as HTMLButtonElement;
    expect(cloudTab).toBeTruthy();
    act(() => { cloudTab.click(); });
    await flush();
    expect(document.body.querySelector(
      '[data-nimi-model-picker-source="cloud"]',
    )).toBeNull();
    await selectField(document.body, 'Cloud Connector', 'Work account');
    const targetButton = document.body.querySelector(
      '[data-nimi-model-picker-source="cloud"]',
    ) as HTMLButtonElement;
    expect(targetButton).toBeTruthy();
    act(() => { targetButton.click(); });
    const confirmTarget = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Use this target') as HTMLButtonElement;
    await act(async () => { confirmTarget.click(); await Promise.resolve(); });
    await flush();
    expect(node.textContent).toContain('Cloud execution');
    const confirmations = Array.from(node.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(confirmations).toHaveLength(0);
    let save = node.querySelector('[data-testid="model-config-save:text.generate"]') as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await act(async () => { save.click(); await Promise.resolve(); });
    await flush();
    let savedIntent = session.getSnapshot().state.sharedAIConfig?.aiConfig.capabilities[0];
    expect(savedIntent?.route.oneofKind).toBe('cloud');
    if (savedIntent?.route.oneofKind !== 'cloud') throw new Error('expected Cloud intent');
    const intent = session.getSnapshot().state.sharedAIConfig?.aiConfig.capabilities[0];
    expect(intent?.route.oneofKind).toBe('cloud');
    if (intent?.route.oneofKind !== 'cloud') throw new Error('expected Cloud intent');
    expect(intent.route.cloud.connectorRef).toBe('connector-1');
    expect(intent.route.cloud.target).toMatchObject({
      provider: 'openai',
      modelId: 'gpt-test',
      wireDialect: 'openai.responses',
    });
  });

  it('confirms both owner revisions before locking a personal preset and retains manual playback', async () => {
    const target = { provider: 'vendor', wireDialect: 'vendor.tts', modelId: 'speech-one' };
    const session = await sessionFor({
      sharedAIConfig: {
        revision: '56', intents: [{ capability: 'audio.synthesize', requiredFeatures: [], route: 'cloud' }],
        aiConfig: { owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } },
          capabilities: [{ capabilityContract: 'audio.synthesize', requiredFeatures: [],
            route: { oneofKind: 'cloud', cloud: { connectorRef: 'speech', target: { ...target, targetSource: 1, providerBindingId: '' } } } }] },
      },
      appearance: { status: 'ready', presentationRevision: '9', defaultVoiceReference: 'preset_voice_id:station', avatarAutoplay: false },
    });
    const write = vi.spyOn(session, 'replaceAppearance');
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();
    const button = (label: string) => [...document.querySelectorAll('button')].find(el => el.textContent?.trim() === label)!;
    expect(node.textContent).toContain('speech-one');
    await act(async () => button('Lock to this model').click());
    expect(document.body.textContent).toContain('vendor.tts');
    expect(write).not.toHaveBeenCalled();
    await act(async () => button('Cancel').click());
    await flush();
    expect(write).not.toHaveBeenCalled();
    await act(async () => button('Lock to this model').click());
    await act(async () => button('Use this voice').click());
    await flush();
    expect(write).toHaveBeenCalledExactlyOnceWith({ expectedRevision: '9', importedAssets: [],
      intent: { defaultVoiceReference: 'preset_voice_id:station', expectedPresetConfigRevision: '56' } });
    expect(session.getSnapshot().state.appearance).toMatchObject({ avatarAutoplay: false, presetVoiceTarget: target });
    expect(node.textContent).toContain('Locked to vendor / speech-one');
    expect(node.textContent).not.toContain('Lock to this model');
  });

  it('shows an incompatible saved cloud voice without inventing a replacement or enabling autoplay', async () => {
    const session = await sessionFor({ appearance: {
      status: 'ready', presentationRevision: '7', defaultVoiceReference: 'preset_voice_id:station', avatarAutoplay: false,
      presetVoiceTarget: { provider: 'vendor', wireDialect: 'vendor.tts', modelId: 'prior-speech' },
    } });
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();
    expect(node.textContent).toContain('New speech is paused');
    expect(node.textContent).toContain('prior-speech');
    expect(node.querySelector<HTMLButtonElement>('[aria-label="Read new replies aloud on the desktop"]')?.disabled).toBe(true);
    expect(session.getSnapshot().state.appearance.defaultVoiceReference).toBe('preset_voice_id:station');
  });

  it('commits custom preset_voice_id via input even when catalog is empty and rejects voice_asset_id smuggling', async () => {
    const session = await sessionFor({
      appearance: {
        status: 'ready',
        presentationRevision: '7',
        defaultVoiceReference: null,
        voiceCatalog: {
          state: 'ready',
          sourceLabel: 'Preset + Custom',
          message: null,
          truncated: false,
          options: [
            { reference: 'voice_asset_id:owned-voice-1', kind: 'voice_asset_id', name: 'Owned voice', supportedLangs: [] },
          ],
          sources: {
            preset: { state: 'ready', reason: null, message: null, truncated: false },
            custom: { state: 'ready', reason: null, message: null, truncated: false },
          },
        },
      },
    });
    const node = render(<AgentCenter activeSection="appearance" session={session} />);
    await flush();

    const input = node.querySelector('[data-agent-center-custom-preset-voice-input="true"]') as HTMLInputElement;
    const apply = node.querySelector('[data-agent-center-custom-preset-voice-apply="true"]') as HTMLButtonElement;
    expect(input).toBeTruthy();
    expect(apply).toBeTruthy();
    expect(input.disabled).toBe(false);

    // Reject voice_asset_id: smuggling through the custom preset input.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(input, 'voice_asset_id:foreign-voice');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { apply.click(); await Promise.resolve(); });
    await flush();
    expect(session.getSnapshot().state.appearance.defaultVoiceReference).toBeNull();
    expect(node.textContent).toContain('Enter a valid preset voice ID');

    // Commit valid custom preset_voice_id:.
    act(() => {
      setValue.call(input, 'alloy-day0');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { apply.click(); await Promise.resolve(); });
    await flush();
    expect(session.getSnapshot().state.appearance.defaultVoiceReference).toBe('preset_voice_id:alloy-day0');

    // Session rejects unowned voice_asset_id: asynchronously (never throwing synchronously) when custom catalog is complete.
    const invalidCommitPromise = session.appearance.setDefaultVoice!('voice_asset_id:foreign-voice');
    await expect(invalidCommitPromise).rejects.toThrow(/owned voice catalog/i);

    // Session accepts owned voice_asset_id:.
    await act(async () => {
      await session.appearance.setDefaultVoice?.('voice_asset_id:owned-voice-1');
    });
    await flush();
    expect(session.getSnapshot().state.appearance.defaultVoiceReference).toBe('voice_asset_id:owned-voice-1');
  });
});

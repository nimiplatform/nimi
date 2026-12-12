import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  NimiLocalAppAgentConfigureClient,
  NimiLocalAppAgentHandle,
  NimiLocalAppClient,
} from '@nimiplatform/kit/core/sdk-contract';
import { AppAgentCenterEntry, type AgentCenterEntryNavigation } from '../src/components/AppAgentCenterEntry.js';
import { mountEmbeddedAgentCenter } from '../src/embedded.js';
import { testManagerActionAvailability } from './session-fixture.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HANDLE_A = `agent_ref_${'A'.repeat(43)}` as NimiLocalAppAgentHandle;
const HANDLE_B = `agent_ref_${'B'.repeat(43)}` as NimiLocalAppAgentHandle;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function ownerUnavailable(): never {
  throw Object.assign(new Error('Owner unavailable'), {
    reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
    actionHint: 'refresh_local_app_session',
  });
}

function configureClient(managerCalls: unknown[]): NimiLocalAppAgentConfigureClient {
  return {
    conversationContext: { update: async () => { throw new Error('No Conversation in this fixture'); } },
    sharedAIConfig: {
      get: async () => ownerUnavailable(),
      overwrite: async () => ownerUnavailable(),
      listOptions: async () => ownerUnavailable(),
    },
    autonomy: {
      snapshot: async () => ownerUnavailable(),
      update: async () => ownerUnavailable(),
    },
    presentation: {
      snapshot: async () => ownerUnavailable(),
      readAsset: async () => ownerUnavailable(),
      commit: async () => ownerUnavailable(),
    },
    memory: {
      inspect: async () => ownerUnavailable(),
      correct: async () => ownerUnavailable(),
      forget: async () => ownerUnavailable(),
      setEnabled: async () => ownerUnavailable(),
      deleteAll: async () => ownerUnavailable(),
    },
    manager: {
      snapshot: async (input) => {
        managerCalls.push(input);
        return ownerUnavailable();
      },
    },
  };
}

function entryClient(input: {
  readonly references: Pick<NimiLocalAppClient, 'agents'>['agents']['listReferences'];
  readonly managerCalls: unknown[];
}): Pick<NimiLocalAppClient, 'agents' | 'agentConfigure'> {
  return {
    agents: {
      listReferences: input.references,
      getIntroduction: async () => ownerUnavailable(),
      listCharacters: async () => ownerUnavailable(),
      connectCharacter: async () => ownerUnavailable(),
    },
    agentConfigure: configureClient(input.managerCalls),
  };
}

async function renderEntry(
  props: ComponentProps<typeof AppAgentCenterEntry>,
): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<AppAgentCenterEntry {...props} />);
    await Promise.resolve();
  });
  await flush();
  return container;
}

describe('App Agent Center entry', () => {
  it('translates an embedded editor in place, retaining its session and unsaved changes', async () => {
    const references = vi.fn(async () => [
      { agentHandle: HANDLE_A, agentBinding: 'binding-a', activityAgentRef: 'agr_A', displayName: 'Ada', avatarUrl: null },
    ]);
    const client = entryClient({ managerCalls: [], references });
    const manager = vi.spyOn(client.agentConfigure.manager, 'snapshot').mockResolvedValue({
      life: { activities: [], revision: '1', current: null, recent: [], future: [], nextCheckAt: null, waitReason: '' },
      conversationContext: null, lifecycleStatus: 'active', executionState: 'idle', statusText: '', currentEmotion: '',
      source: null, context: null, actionAvailability: testManagerActionAvailability(),
    });
    vi.spyOn(client.agentConfigure.autonomy, 'snapshot').mockResolvedValue({
      enabled: true,
      config: { freeContactEnabled: false, quietHours: null, maxFreeContactsPerDay: 3, mode: 'low', dailyTokenBudget: 100, maxBackgroundOutputTokens: 10 },
      usedTokensInWindow: 1, budgetExhausted: false, autonomyRevision: '1',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    let mounted!: ReturnType<typeof mountEmbeddedAgentCenter>;
    await act(async () => { mounted = mountEmbeddedAgentCenter(container!, { client, language: 'en' }); });
    try {
      const behavior = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find(tab => tab.textContent?.includes('Proactive behavior'))!;
      await act(async () => { behavior.click(); });
      const budget = container.querySelector<HTMLInputElement>('input[aria-label="Tokens per 24-hour window"]')!;
      expect(budget.matches(':disabled')).toBe(false);
      await act(async () => {
        budget.closest('details')!.querySelector('summary')!.click();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(budget, '4321');
        budget.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(container.textContent).toContain('You have unsaved changes');
      await act(async () => { mounted.setLanguage('zh'); });
      expect(container.querySelector('input[aria-label="每 24 小时 token 额度"]')).toBe(budget);
      expect(budget.value).toBe('4321');
      expect(container.textContent).toContain('有未保存的更改');
      expect(mounted.selectedAgentHandle).toBe(HANDLE_A);
      expect(references).toHaveBeenCalledOnce();
      expect(manager).toHaveBeenCalledOnce();
    } finally {
      act(() => mounted.dispose());
    }
  });

  it('restores the supplied anchor on A -> B -> A and binds placement to each selected handle', async () => {
    const managerCalls: unknown[] = [];
    const client = entryClient({ managerCalls, references: async () => [
      { agentHandle: HANDLE_A, agentBinding: 'binding-a', activityAgentRef: 'agr_A', displayName: 'A', avatarUrl: null },
      { agentHandle: HANDLE_B, agentBinding: 'binding-b', activityAgentRef: 'agr_B', displayName: 'B', avatarUrl: null },
    ] });
    const placement = vi.fn((_handle: NimiLocalAppAgentHandle) => null);
    const selected = vi.fn();
    const navigationRef: { current: AgentCenterEntryNavigation | null } = { current: null };
    const node = await renderEntry({ client, initialAgentHandle: HANDLE_A, conversationAnchorId: 'anchor-a', resourcePackPlacementForAgent: placement, onSelectedAgentChange: selected, navigationRef });
    expect(navigationRef.current?.selectedAgentHandle).toBe(HANDLE_A);
    for (const handle of [HANDLE_B, HANDLE_A]) {
      await act(async () => { (node.querySelector(`[data-nimi-app-agent-center-agent-handle="${handle}"]`) as HTMLButtonElement).click(); });
      await flush();
      expect(navigationRef.current?.selectedAgentHandle).toBe(handle);
    }
    expect(managerCalls.at(-1)).toEqual({ agentHandle: HANDLE_A, conversationAnchorId: 'anchor-a' });
    expect(managerCalls).toContainEqual({ agentHandle: HANDLE_B });
    expect(placement.mock.calls.map(call => call[0])).toEqual([HANDLE_A, HANDLE_B, HANDLE_A]);
    expect(selected.mock.calls.map(call => call[0])).toEqual([HANDLE_B, HANDLE_A]);
  });
  it('uses one formal client and carries an exact supplied Conversation anchor into its single Manager Session', async () => {
    const managerCalls: unknown[] = [];
    const client = entryClient({
      managerCalls,
      references: vi.fn(async () => [{ agentHandle: HANDLE_A, agentBinding: `agent_binding_${'A'.repeat(43)}`, activityAgentRef: 'agr_A', displayName: 'Agent A', avatarUrl: null }]),
    });
    const node = await renderEntry({
      client,
      initialAgentHandle: HANDLE_A,
      conversationAnchorId: 'anchor-1',
      language: 'en',
    });
    expect(node.querySelector('[data-chat-agent-center="true"]')).toBeTruthy();
    expect(managerCalls).toContainEqual({ agentHandle: HANDLE_A, conversationAnchorId: 'anchor-1' });
  });

  it('embeds one partner and the six sections without a second page header', async () => {
    const client = entryClient({ managerCalls: [], references: async () => [
      { agentHandle: HANDLE_A, agentBinding: 'binding-a', activityAgentRef: 'agr_A', displayName: 'Ada', avatarUrl: null },
    ] });
    const node = await renderEntry({ client, chrome: 'embedded' });
    expect(node.querySelector('h1')).toBeNull();
    expect(node.querySelector('[role="status"]')?.textContent).toContain('Ada');
    expect(node.querySelectorAll('[role="tab"]')).toHaveLength(6);
  });

  it('rejects a stale initial handle before creating a manager session', async () => {
    const managerCalls: unknown[] = [];
    const client = entryClient({ managerCalls, references: async () => [
      { agentHandle: HANDLE_B, agentBinding: 'binding-b', activityAgentRef: 'agr_B', displayName: 'B', avatarUrl: null },
    ] });
    const node = await renderEntry({ client, initialAgentHandle: HANDLE_A });
    expect(node.querySelector('[data-chat-agent-center]')).toBeNull();
    expect(managerCalls).toEqual([]);
  });

  it('requires explicit choice for multiple current references and does not associate by display name or order', async () => {
    const managerCalls: unknown[] = [];
    const client = entryClient({
      managerCalls,
      references: vi.fn(async () => [
        { agentHandle: HANDLE_A, agentBinding: `agent_binding_${'A'.repeat(43)}`, activityAgentRef: 'agr_A', displayName: 'Same name', avatarUrl: null },
        { agentHandle: HANDLE_B, agentBinding: `agent_binding_${'B'.repeat(43)}`, activityAgentRef: 'agr_B', displayName: 'Same name', avatarUrl: null },
      ]),
    });
    const node = await renderEntry({ client, conversationAnchorId: 'must-not-reuse', language: 'en' });
    expect(node.querySelector('[data-nimi-app-agent-center-selector="true"]')).toBeTruthy();
    expect(node.querySelector('[data-chat-agent-center="true"]')).toBeNull();
    expect(managerCalls).toEqual([]);

    const target = node.querySelector(`[data-nimi-app-agent-center-agent-handle="${HANDLE_B}"]`) as HTMLButtonElement;
    await act(async () => { target.click(); await Promise.resolve(); });
    await flush();
    expect(node.querySelector('[data-chat-agent-center="true"]')).toBeTruthy();
    expect(managerCalls).toContainEqual({ agentHandle: HANDLE_B });
    expect(JSON.stringify(managerCalls)).not.toContain('must-not-reuse');
  });

  it('keeps list failure retryable with Kit-owned Chinese copy', async () => {
    const managerCalls: unknown[] = [];
    let attempts = 0;
    const listReferences = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Runtime unavailable');
      return [{ agentHandle: HANDLE_A, agentBinding: `agent_binding_${'A'.repeat(43)}`, activityAgentRef: 'agr_A', displayName: 'Agent A', avatarUrl: null }];
    });
    const node = await renderEntry({
      client: entryClient({ managerCalls, references: listReferences }),
      language: 'zh-CN',
    });
    expect(node.textContent).toContain('Runtime unavailable');
    const retry = Array.from(node.querySelectorAll('button')).find((button) => button.textContent?.includes('重试')) as HTMLButtonElement;
    await act(async () => { retry.click(); await Promise.resolve(); });
    await flush();
    expect(listReferences).toHaveBeenCalledTimes(2);
    expect(node.querySelector('[data-chat-agent-center="true"]')).toBeTruthy();
  });

  it('uses a compact searchable partner switcher dropdown and back button in embedded multi-partner mode', async () => {
    const handles = ['A', 'B', 'C', 'D', 'E'].map((ch) => `agent_ref_${ch.repeat(43)}` as NimiLocalAppAgentHandle);
    const names = ['Lin Xiao', 'Mina Chen', 'Atlas', 'Kira', 'Sora'];
    const managerCalls: unknown[] = [];
    const onSelectedAgentChange = vi.fn();
    const navigationRef: { current: AgentCenterEntryNavigation | null } = { current: null };
    const client = entryClient({
      managerCalls,
      references: async () => handles.map((agentHandle, idx) => ({
        agentHandle,
        agentBinding: `binding-${idx}`,
        activityAgentRef: `agr_${idx}`,
        displayName: names[idx]!,
        avatarUrl: null,
      })),
    });

    const node = await renderEntry({
      client,
      chrome: 'embedded',
      language: 'zh-CN',
      onSelectedAgentChange,
      navigationRef,
    });

    // Initial embedded picker for 5 partners shows search input + 5 cards
    const pickerSearch = node.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(pickerSearch).not.toBeNull();
    expect(node.querySelectorAll('[data-nimi-app-agent-center-agent-handle]')).toHaveLength(5);

    // Selecting Lin Xiao opens compact switcher bar instead of multi-row button grid
    await act(async () => {
      (node.querySelector(`[data-nimi-app-agent-center-agent-handle="${handles[0]}"]`) as HTMLButtonElement).click();
    });
    await flush();
    expect(navigationRef.current?.selectedAgentHandle).toBe(handles[0]);
    expect(node.querySelector('[data-chat-agent-center="true"]')).toBeTruthy();
    const switcher = node.querySelector<HTMLButtonElement>('[data-nimi-app-agent-center-switcher="true"]')!;
    expect(switcher).not.toBeNull();
    expect(switcher.textContent).toContain('Lin Xiao');
    expect(switcher.textContent).toContain('(5)');
    // Grid selector is collapsed into the popover until switcher is clicked
    expect(node.querySelector('[data-nimi-app-agent-center-selector="true"]')).toBeNull();

    // Open dropdown switcher, search for Sora, and switch
    await act(async () => { switcher.click(); });
    const menu = node.querySelector('[data-nimi-app-agent-center-selector="true"]')!;
    expect(menu).not.toBeNull();
    const menuSearch = menu.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(menuSearch).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(menuSearch, 'Sora');
      menuSearch.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(menu.querySelectorAll('[data-nimi-app-agent-center-agent-handle]')).toHaveLength(1);
    await act(async () => {
      (menu.querySelector(`[data-nimi-app-agent-center-agent-handle="${handles[4]}"]`) as HTMLButtonElement).click();
    });
    await flush();
    expect(navigationRef.current?.selectedAgentHandle).toBe(handles[4]);
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(handles[4]);
    expect(node.querySelector('[data-nimi-app-agent-center-selector="true"]')).toBeNull();
    expect(node.querySelector('[data-nimi-app-agent-center-switcher="true"]')?.textContent).toContain('Sora');

    // Back button returns to full partner picker grid
    await act(async () => {
      (node.querySelector('[data-nimi-app-agent-center-back="true"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(navigationRef.current?.selectedAgentHandle).toBeUndefined();
    expect(node.querySelector('[data-chat-agent-center="true"]')).toBeNull();
    expect(node.querySelectorAll('[data-nimi-app-agent-center-agent-handle]')).toHaveLength(5);
  });

  it('supports promoting a sole embedded partner identity into the host header without duplicating the title row', async () => {
    const onSolePartnerChange = vi.fn();
    const singleClient = entryClient({
      managerCalls: [],
      references: async () => [
        { agentHandle: HANDLE_A, agentBinding: 'binding-a', activityAgentRef: 'agr_A', displayName: '玉兔阿铃', avatarUrl: 'https://example.com/rabbit.png' },
      ],
    });
    const node = await renderEntry({
      client: singleClient,
      chrome: 'embedded',
      hideSinglePartnerHeader: true,
      onSolePartnerChange,
    });
    expect(node.querySelector('[role="status"]')).toBeNull();
    expect(onSolePartnerChange).toHaveBeenLastCalledWith({
      displayName: '玉兔阿铃',
      avatarUrl: 'https://example.com/rabbit.png',
    });

    // Multi-partner mode must report null so the host header keeps the generic title
    onSolePartnerChange.mockClear();
    act(() => { root?.unmount(); });
    container?.remove();
    root = null;
    container = null;
    const multiClient = entryClient({
      managerCalls: [],
      references: async () => [
        { agentHandle: HANDLE_A, agentBinding: 'binding-a', activityAgentRef: 'agr_A', displayName: 'Ada', avatarUrl: null },
        { agentHandle: HANDLE_B, agentBinding: 'binding-b', activityAgentRef: 'agr_B', displayName: 'Bea', avatarUrl: null },
      ],
    });
    await renderEntry({
      client: multiClient,
      chrome: 'embedded',
      hideSinglePartnerHeader: true,
      onSolePartnerChange,
    });
    expect(onSolePartnerChange).toHaveBeenLastCalledWith(null);
  });
});

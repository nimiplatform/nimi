import { FORBIDDEN_PRIMARY_UI_JARGON } from '../src/core/i18n.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createNimiLocalAppAIConfigClient,
  validateNimiLocalAppAIConfigCapabilities,
} from '@nimiplatform/sdk/app';
import {
  createNimiCloudAIConfigCapabilityIntent,
  modelConfigCapabilityPosture,
  runtimeAIConfigStructToJson,
  modelConfigMissingRequiredFeatures,
  type NimiAIConfigOptionsQuery,
  type NimiAIConfigOptionsResult,
  type NimiAIConfigOverwriteInput,
  type NimiAIConfigQuery,
  type NimiAIConfigSeedInput,
  type NimiAIConfigSnapshot,
} from '@nimiplatform/sdk/ai';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import {
  NimiModelPillCustomElement,
  NimiShellCustomElement,
  registerNimiShellElements,
  type NimiAppSession,
  type NimiAppSessionSnapshot,
} from '../src/runtime.js';

interface SlotRecordState {
  revision: string;
  capabilities: NimiAIConfigOverwriteInput['capabilities'];
  effectiveSelections: NimiAIConfigSnapshot['effectiveSelections'];
}

function makeLocalSelection(capabilityContract: string, label: string, verificationState: 'verified' | 'unverified' = 'verified') {
  return {
    capabilityContract,
    state: 'ready' as const,
    reasons: [],
    verificationState,
    resource: {
      oneofKind: 'local' as const,
      local: {
        loadoutRef: `local-${capabilityContract}`,
        label,
        capabilityContract,
        implementation: { implementationId: 'llama', driverId: 'llama', driverDialect: 'openai' },
        implementationSupportedFeatures: [],
        configuredFeatures: [],
        state: 'ready' as const,
        reasons: [],
        verificationState,
      },
    },
  };
}

function makeCloudSelection(capabilityContract: string, modelId: string, label: string) {
  return {
    capabilityContract,
    state: 'ready' as const,
    reasons: [],
    resource: {
      oneofKind: 'cloud' as const,
      cloud: {
        connector: {
          connectorRef: 'conn-openai',
          label: 'OpenAI',
          provider: 'openai',
          state: 'ready' as const,
          reasons: [],
        },
        target: {
          connectorRef: 'conn-openai',
          label,
          capabilityContract,
          target: { provider: 'openai', modelId, wireDialect: 'openai_chat', targetSource: 'catalog' as const },
          supportedFeatures: [],
          state: 'ready' as const,
          reasons: [],
        },
      },
    },
  };
}

function makeExternalSelection(capabilityContract: string) {
  return {
    capabilityContract,
    state: 'ready' as const,
    reasons: [],
    verificationState: 'unverified' as const,
    resource: {
      oneofKind: 'external' as const,
      external: {
        executor: {
          executorRef: 'ollama-1',
          displayName: 'Ollama',
          adapterKind: 'ollama' as const,
          locality: 'same_host' as const,
          state: 'ready' as const,
          reasons: [],
        },
        target: {
          executorRef: 'ollama-1',
          targetRef: 'llama3.2',
          displayName: 'Llama 3.2',
          capabilityContract,
          adapterKind: 'ollama' as const,
          locality: 'same_host' as const,
          supportedFeatures: [],
          state: 'ready' as const,
          reasons: [],
          verificationState: 'unverified' as const,
        },
      },
    },
  };
}

/**
 * Anti-mock host backed by the REAL SDK `createNimiLocalAppAIConfigClient`
 * (which enforces strict `validateCapabilityIntents(..., { requireRuntimeStruct: true })`,
 * exact keys, slotId regex, revision validation, and seed input validation).
 */
function createRealValidatedAiConfigHost(initialSlots: Record<string, SlotRecordState>) {
  const slotStore = new Map<string, SlotRecordState>(Object.entries(initialSlots));
  const getQueries: Array<NimiAIConfigQuery | undefined> = [];
  const overwriteCalls: NimiAIConfigOverwriteInput[] = [];
  const listOptionQueries: NimiAIConfigOptionsQuery[] = [];
  const seedCalls: NimiAIConfigSeedInput[] = [];
  const nextConflictSlots = new Set<string>();

  const aiConfig = createNimiLocalAppAIConfigClient({
    get: async (query?: NimiAIConfigQuery) => {
      getQueries.push(query);
      const slotId = query?.slotId ?? 'main';
      const entry = slotStore.get(slotId);
      if (!entry) {
        return {
          config: null,
          revision: '0',
          effectiveSelections: [],
        };
      }
      return {
        record: { slotId, revision: entry.revision },
        config: {
          owner: { owner: { oneofKind: 'app', app: { appId: 'app.demo.models' } } },
          capabilities: entry.capabilities,
        },
        revision: entry.revision,
        effectiveSelections: entry.effectiveSelections,
      };
    },
    overwrite: async (input: NimiAIConfigOverwriteInput) => {
      // Double-check against the exported SDK validator with requireRuntimeStruct: true
      validateNimiLocalAppAIConfigCapabilities(input.capabilities, { requireRuntimeStruct: true });
      overwriteCalls.push(input);
      const slotId = input.slotId ?? 'main';
      const existing = slotStore.get(slotId);
      const currentRev = existing?.revision ?? '0';

      if (nextConflictSlots.has(slotId) || input.expectedRevision !== currentRev) {
        nextConflictSlots.delete(slotId);
        const bumpedRev = String(Number(currentRev) + 1);
        const updated: SlotRecordState = existing
          ? { ...existing, revision: bumpedRev }
          : {
              revision: bumpedRev,
              capabilities: [],
              effectiveSelections: [],
            };
        slotStore.set(slotId, updated);
        return {
          outcome: 'conflict' as const,
          record: { slotId, revision: bumpedRev },
          config: {
            owner: { owner: { oneofKind: 'app', app: { appId: 'app.demo.models' } } },
            capabilities: updated.capabilities,
          },
          revision: bumpedRev,
          reasonCode: 'AI_CONFIG_REVISION_CONFLICT' as const,
        };
      }

      const nextRev = String(Number(currentRev) + 1);
      const nextSelections = input.capabilities.map((cap) => {
        if (cap.route.oneofKind === 'local') {
          return makeLocalSelection(
            cap.capabilityContract,
            cap.capabilityContract === 'audio.synthesize' ? 'Kokoro 82M' : 'Qwen3-8B Local',
          );
        }
        if (cap.route.oneofKind === 'external') {
          return makeExternalSelection(cap.capabilityContract);
        }
        const modelId =
          cap.route.oneofKind === 'cloud'
            ? ((cap.route.cloud.target as { modelId?: string }).modelId || 'gpt-4.1')
            : 'gpt-4.1';
        return makeCloudSelection(
          cap.capabilityContract,
          modelId,
          modelId === 'gpt-4.1-mini' ? 'GPT-4.1 Mini' : 'GPT-4.1',
        );
      });

      const nextState: SlotRecordState = {
        revision: nextRev,
        capabilities: [...input.capabilities],
        effectiveSelections: nextSelections,
      };
      slotStore.set(slotId, nextState);
      return {
        outcome: 'committed' as const,
        record: { slotId, revision: nextRev },
        config: {
          owner: { owner: { oneofKind: 'app', app: { appId: 'app.demo.models' } } },
          capabilities: nextState.capabilities,
        },
        revision: nextRev,
      };
    },
    listOptions: async (query: NimiAIConfigOptionsQuery): Promise<NimiAIConfigOptionsResult> => {
      listOptionQueries.push(query);
      switch (query.kind) {
        case 'local-loadouts':
          return {
            kind: 'local-loadouts',
            truncated: false,
            options: [
              {
                loadoutRef: 'local-qwen',
                label: query.capabilityContract === 'audio.synthesize' ? 'Kokoro 82M' : 'Qwen3-8B Local',
                capabilityContract: query.capabilityContract,
                implementation: { implementationId: 'llama', driverId: 'llama', driverDialect: 'openai' },
                implementationSupportedFeatures: [],
                configuredFeatures: [],
                state: 'ready',
                reasons: [],
                verificationState: 'verified',
              },
            ],
          };
        case 'external-executors':
          return {
            kind: 'external-executors',
            truncated: false,
            options: [
              {
                executorRef: 'ollama-1',
                displayName: 'Ollama',
                adapterKind: 'ollama',
                locality: 'same_host',
                state: 'ready',
                reasons: [],
              },
            ],
          };
        case 'external-targets':
          return {
            kind: 'external-targets',
            truncated: false,
            options: [
              {
                executorRef: 'ollama-1',
                targetRef: 'llama3.2',
                displayName: 'Llama 3.2',
                capabilityContract: query.capabilityContract,
                adapterKind: 'ollama',
                locality: 'same_host',
                supportedFeatures: [],
                state: 'ready',
                reasons: [],
                verificationState: 'unverified',
              },
            ],
          };
        case 'cloud-connectors':
          return {
            kind: 'cloud-connectors',
            truncated: false,
            options: [
              {
                connectorRef: 'conn-openai',
                label: 'OpenAI',
                provider: 'openai',
                state: 'ready',
                reasons: [],
              },
            ],
          };
        case 'cloud-targets':
          return {
            kind: 'cloud-targets',
            truncated: false,
            options: [
              {
                connectorRef: 'conn-openai',
                label: 'GPT-4.1',
                capabilityContract: query.capabilityContract,
                target: { provider: 'openai', modelId: 'gpt-4.1', wireDialect: 'openai_chat', targetSource: 'catalog' },
                supportedFeatures: [],
                state: 'ready',
                reasons: [],
              },
              {
                connectorRef: 'conn-openai',
                label: 'GPT-4.1 Mini',
                capabilityContract: query.capabilityContract,
                target: { provider: 'openai', modelId: 'gpt-4.1-mini', wireDialect: 'openai_chat', targetSource: 'catalog' },
                supportedFeatures: [],
                state: 'ready',
                reasons: [],
              },
            ],
          };
        case 'preset-voices':
          return {
            kind: 'preset-voices',
            truncated: false,
            options: [
              { voiceId: 'voice-aria', name: 'Aria', supportedLangs: ['en'] },
              { voiceId: 'voice-xiaoxiao', name: 'Xiaoxiao', supportedLangs: ['zh'] },
            ],
          };
      }
    },
    seedFromAccountDefault: async (input: NimiAIConfigSeedInput) => {
      seedCalls.push(input);
      const seededSlots: string[] = [];
      const missingSlots: string[] = [];
      for (const spec of input.slots) {
        // Non-overwriting empty-slot semantics (P-MODEL-CONFIG-001)
        if (slotStore.has(spec.slotId)) {
          continue;
        }
        const contract = spec.capabilityContracts[0]!;
        if (spec.routePolicy === 'local-only') {
          slotStore.set(spec.slotId, {
            revision: '1',
            capabilities: [
              {
                capabilityContract: contract,
                requiredFeatures: [],
                route: { oneofKind: 'local', local: {} },
              },
            ],
            effectiveSelections: [makeLocalSelection(contract, 'Qwen3-8B Local')],
          });
        } else {
          slotStore.set(spec.slotId, {
            revision: '1',
            capabilities: [
              {
                capabilityContract: contract,
                requiredFeatures: [],
                route: {
                  oneofKind: 'cloud',
                  cloud: {
                    connectorRef: 'conn-openai',
                    target: {
                      provider: 'openai',
                      modelId: 'gpt-4.1-mini',
                      wireDialect: 'openai_chat',
                      targetSource: 'catalog',
                    } as never,
                  },
                },
              },
            ],
            effectiveSelections: [makeCloudSelection(contract, 'gpt-4.1-mini', 'GPT-4.1 Mini')],
          });
        }
        seededSlots.push(spec.slotId);
      }
      return { seededSlots, missingSlots };
    },
  });

  const client = { aiConfig } as unknown as NimiAppRuntimeClient;
  return {
    client,
    slotStore,
    getQueries,
    overwriteCalls,
    listOptionQueries,
    seedCalls,
    forceNextConflict(slotId: string) {
      nextConflictSlots.add(slotId);
    },
  };
}

function createConnectedSession(client: NimiAppRuntimeClient): NimiAppSession {
  const scope = { client, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-1' };
  const snapshot: NimiAppSessionSnapshot = {
    identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: new AbortController().signal },
    runtime: { status: 'connected', scope, displayName: 'Studio PC' },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    webView: { viewKey: 'web-1', scope },
  };
  return Object.freeze({
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    start: async () => {},
    acceptCallback: async () => false,
    recheck: async () => {},
    connectRuntime: async () => {},
    cancelSignIn: () => {},
    disconnectRuntime: () => {},
    suspendRuntime: () => {},
    account: { kind: 'app-session' as const, signIn: async () => {}, signOut: async () => {} },
    dispose: () => {},
  });
}

function mountChatPicker(client: NimiAppRuntimeClient, listOptions: NimiAppRuntimeClient['aiConfig']['listOptions']) {
  const script = document.createElement('script');
  script.type = 'application/json';
  script.id = 'nimi-shell-bootstrap';
  script.textContent = JSON.stringify({
    appId: 'app.demo.models',
    aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', allowedRoutes: ['local', 'cloud'] }],
  });
  document.head.appendChild(script);
  const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
  const session = createConnectedSession({ ...client, aiConfig: { ...client.aiConfig, listOptions } });
  shell.attachSession(session, { autoStart: false });
  document.body.appendChild(shell);
  return shell;
}

describe('<nimi-model-pill slot-id="...">, multi-slot real-SDK aiConfig, Struct defaults, and drawer UX', () => {
  beforeEach(() => {
    registerNimiShellElements();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.setAttribute('lang', 'en');
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('uses the write receipt if reading runtime selection fails or an older read finishes late', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({ appId: 'app.demo.models', aiSlots: [
      { slotId: 'main', capabilityContract: 'text.generate', allowedRoutes: ['cloud'] },
    ] });
    document.head.append(script);
    const ai = createRealValidatedAiConfigHost({});
    const get = vi.fn(ai.client.aiConfig.get);
    const client = { ...ai.client, aiConfig: { ...ai.client.aiConfig, get } };
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(createConnectedSession(client), { autoStart: false });
    document.body.append(shell);
    await shell.refreshSlots();
    const old = await ai.client.aiConfig.get({ slotId: 'main' });
    let finishRead!: (snapshot: NimiAIConfigSnapshot) => void;
    get.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const pending = shell.refreshSlot('main');
    get.mockRejectedValueOnce(new Error('Disconnected'));
    await shell.selectSlotCandidate('main', 'cloud:conn-openai:gpt-4.1');
    expect(shell.getSlotState('main')).toMatchObject({ source: 'cloud', modelName: 'gpt-4.1' });
    expect(shell.getSlotState('main')?.verificationState).toBeUndefined();
    finishRead(old);
    await pending;
    expect(shell.getSlotState('main')?.source).toBe('cloud');
    await shell.selectSlotCandidate('main', 'cloud:conn-openai:gpt-4.1-mini');
    expect(ai.overwriteCalls.map((call) => call.expectedRevision)).toEqual(['0', '1']);
  });

  it('tracks independent per-slot snapshots/revisions, validates Struct overwrite payloads through real SDK client, preserves all default types, and handles conflict + allowedRoutes + seedFromAccountDefault', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({
      appId: 'app.demo.models',
      displayName: 'Studio',
      aiSlots: [
        { slotId: 'chat', capabilityContract: 'text.generate', label: 'Chat', allowedRoutes: ['local', 'cloud'] },
        { slotId: 'summarizer', capabilityContract: 'text.generate', label: 'Summarizer', allowedRoutes: ['cloud'] },
        { slotId: 'tts', capabilityContract: 'audio.synthesize', label: 'Voice', localOnly: true },
        { slotId: 'empty_slot', capabilityContract: 'text.generate', label: 'Empty Slot' },
      ],
    });
    document.head.appendChild(script);

    const ai = createRealValidatedAiConfigHost({
      chat: {
        revision: '3',
        capabilities: [
          {
            capabilityContract: 'text.generate',
            requiredFeatures: [],
            defaults: {
              fields: {
                temperature: { kind: { oneofKind: 'numberValue', numberValue: 0.7 } },
                streaming: { kind: { oneofKind: 'boolValue', boolValue: true } },
                tags: {
                  kind: {
                    oneofKind: 'listValue',
                    listValue: { values: [{ kind: { oneofKind: 'stringValue', stringValue: 'concise' } }] },
                  },
                },
              },
            },
            route: {
              oneofKind: 'cloud',
              cloud: {
                connectorRef: 'conn-openai',
                target: {
                  provider: 'openai',
                  modelId: 'gpt-4.1',
                  wireDialect: 'openai_chat',
                  targetSource: 'catalog',
                } as never,
              },
            },
          },
        ],
        effectiveSelections: [makeCloudSelection('text.generate', 'gpt-4.1', 'GPT-4.1')],
      },
      summarizer: {
        revision: '7',
        capabilities: [
          {
            capabilityContract: 'text.generate',
            requiredFeatures: [],
            route: {
              oneofKind: 'cloud',
              cloud: {
                connectorRef: 'conn-openai',
                target: {
                  provider: 'openai',
                  modelId: 'gpt-4.1-mini',
                  wireDialect: 'openai_chat',
                  targetSource: 'catalog',
                } as never,
              },
            },
          },
        ],
        effectiveSelections: [makeCloudSelection('text.generate', 'gpt-4.1-mini', 'GPT-4.1 Mini')],
      },
      tts: {
        revision: '2',
        capabilities: [
          {
            capabilityContract: 'audio.synthesize',
            requiredFeatures: [],
            defaults: {
              fields: {
                speed: { kind: { oneofKind: 'numberValue', numberValue: 1.25 } },
                expressive: { kind: { oneofKind: 'boolValue', boolValue: true } },
                tags: {
                  kind: {
                    oneofKind: 'listValue',
                    listValue: { values: [{ kind: { oneofKind: 'stringValue', stringValue: 'warm' } }] },
                  },
                },
                tuning: {
                  kind: {
                    oneofKind: 'structValue',
                    structValue: {
                      fields: { pitch: { kind: { oneofKind: 'numberValue', numberValue: 0.5 } } },
                    },
                  },
                },
              },
            },
            route: { oneofKind: 'local', local: {} },
          },
        ],
        effectiveSelections: [makeLocalSelection('audio.synthesize', 'Kokoro 82M', 'unverified')],
      },
    });

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(createConnectedSession(ai.client), { autoStart: false });
    document.body.appendChild(shell);

    const chatPill = document.createElement('nimi-model-pill') as NimiModelPillCustomElement;
    chatPill.setAttribute('slot', 'toolbar-right');
    chatPill.setAttribute('slot-id', 'chat');
    document.body.appendChild(chatPill);

    const summarizerPill = document.createElement('nimi-model-pill') as NimiModelPillCustomElement;
    summarizerPill.setAttribute('slot-id', 'summarizer');
    document.body.appendChild(summarizerPill);

    await shell.refreshSlots();

    // Verify per-slot get({ slotId }) queried ALL 4 declared slots independently!
    const queriedSlotIds = new Set(ai.getQueries.map((q) => q?.slotId));
    expect(queriedSlotIds).toEqual(new Set(['chat', 'summarizer', 'tts', 'empty_slot']));

    // Verify `preset-voices` passed `slotId: 'tts'`!
    expect(ai.listOptionQueries).toContainEqual({ kind: 'preset-voices', slotId: 'tts' });

    // Same capabilityContract (`text.generate`) slots stay 100% independent!
    expect(chatPill.getAttribute('slot')).toBe('toolbar-right');
    expect(chatPill.slotId).toBe('chat');
    expect(shell.getSlotState('chat')?.modelName).toBe('GPT-4.1');
    expect(shell.getSlotState('summarizer')?.modelName).toBe('GPT-4.1 Mini');
    expect(shell.getSlotState('empty_slot')?.source).toBe('unset');

    const trigger = chatPill.shadowRoot!.querySelector('button.pill-trigger') as HTMLButtonElement;
    expect(trigger.textContent).toContain('GPT-4.1');
    expect(trigger.textContent).toContain('Cloud');
    expect(trigger.querySelector('[data-verify]')).toBeNull();
    expect(shell.getSlotState('chat')?.verificationState).toBeUndefined();
    expect(chatPill.shadowRoot!.querySelectorAll('style').length).toBe(0);
    expect(chatPill.shadowRoot!.querySelectorAll('[style]').length).toBe(0);

    // Clicking opens drawer on `chat` (`allowedRoutes: ['local', 'cloud']` -> NO external candidates!)
    trigger.click();
    await new Promise((r) => setTimeout(r, 25));

    const drawer = shell.shadowRoot!.querySelector('[data-shell-part="models"]')!;
    expect(drawer).not.toBeNull();
    const drawerText = drawer.textContent ?? '';
    expect(drawerText).toContain('Qwen3-8B Local');
    expect(drawerText).toContain('GPT-4.1');
    expect(drawerText).toContain('Use account defaults');
    expect(drawer.querySelector('.model-summary .model-current')?.textContent).toBe('GPT-4.1');
    expect(drawer.querySelector('.model-summary [data-source="cloud"]')).toBeTruthy();
    expect(drawer.querySelector('[data-candidate-id^="external:"]')).toBeNull();
    for (const term of FORBIDDEN_PRIMARY_UI_JARGON) {
      expect(drawerText).not.toMatch(new RegExp(`\\b${term}\\b`, 'i'));
    }

    // Search input preserves exact DOM node, focus, and Chinese IME composition!
    const searchInput = drawer.querySelector('input.search-input') as HTMLInputElement;
    searchInput.focus();
    searchInput.value = 'Mini';
    searchInput.dispatchEvent(new Event('input'));
    expect(shell.shadowRoot!.querySelector('input.search-input')).toBe(searchInput);
    expect(shell.shadowRoot!.activeElement).toBe(searchInput);
    expect(drawer.querySelectorAll('.option-card').length).toBe(1);
    expect(drawer.querySelector('.option-card')?.textContent).toContain('GPT-4.1 Mini');

    drawer.querySelector<HTMLButtonElement>('.slot-tab[aria-selected="true"]')!.click();
    expect(shell.shadowRoot!.querySelector('.search-input')).toBe(searchInput);
    expect(searchInput.value).toBe('Mini');
    expect(drawer.querySelectorAll('.option-card')).toHaveLength(1);

    // During IME composition (`compositionstart` -> `input`), list doesn't thrash until `compositionend`
    searchInput.dispatchEvent(new Event('compositionstart'));
    searchInput.value = 'qwen';
    searchInput.dispatchEvent(new Event('input'));
    expect(drawer.querySelector('.option-card')?.textContent).toContain('GPT-4.1 Mini');
    searchInput.dispatchEvent(new Event('compositionend'));
    expect(shell.shadowRoot!.querySelector('input.search-input')).toBe(searchInput);
    expect(drawer.querySelector('.option-card')?.textContent).toContain('Qwen3-8B Local');

    // Clear search
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input'));

    // Conflict handling on selectSlotCandidate: refreshes slot & surfaces error without firing nimi:slot-change
    ai.forceNextConflict('chat');
    const slotChanges: Array<{ slotId: string; source: string }> = [];
    shell.addEventListener('nimi:slot-change', (ev) => {
      slotChanges.push({ slotId: ev.detail.slotId, source: ev.detail.slot.source });
    });

    const localCard = drawer.querySelector('[data-candidate-id="local:text.generate"]') as HTMLButtonElement;
    localCard.click();
    await new Promise((r) => setTimeout(r, 25));

    expect(ai.overwriteCalls[0]?.slotId).toBe('chat');
    expect(ai.overwriteCalls[0]?.expectedRevision).toBe('3');
    expect(slotChanges.length).toBe(0);
    expect(shell.shadowRoot!.querySelector('[role="alert"]')?.textContent).toContain('Refreshed to latest');

    // Retrying now uses the refreshed revision `'4'` and preserves ALL existing Struct defaults!
    const retryLocalCard = shell.shadowRoot!.querySelector('[data-candidate-id="local:text.generate"]') as HTMLButtonElement;
    retryLocalCard.click();
    await new Promise((r) => setTimeout(r, 25));

    const committedChatWrite = ai.overwriteCalls.at(-1)!;
    expect(committedChatWrite.slotId).toBe('chat');
    expect(committedChatWrite.expectedRevision).toBe('4');
    const writtenChatCap = committedChatWrite.capabilities[0]!;
    expect(writtenChatCap.route.oneofKind).toBe('local');
    // Defaults MUST be canonical Protobuf Struct `{ fields: ... }` with preserved number/bool/list!
    expect(writtenChatCap.defaults).toMatchObject({
      fields: {
        temperature: { kind: { oneofKind: 'numberValue', numberValue: 0.7 } },
        streaming: { kind: { oneofKind: 'boolValue', boolValue: true } },
        tags: {
          kind: {
            oneofKind: 'listValue',
            listValue: { values: [{ kind: { oneofKind: 'stringValue', stringValue: 'concise' } }] },
          },
        },
      },
    });
    expect(slotChanges).toEqual([{ slotId: 'chat', source: 'local' }]);
    // Summarizer slot MUST remain untouched!
    expect(shell.getSlotState('summarizer')?.modelName).toBe('GPT-4.1 Mini');

    // Switch drawer to `summarizer` (`allowedRoutes: ['cloud']` -> ONLY cloud candidates, NO local/external!)
    const sumTab = shell.shadowRoot!.querySelector('[data-slot-id="summarizer"]') as HTMLButtonElement;
    sumTab.click();
    await new Promise((r) => setTimeout(r, 25));
    expect(shell.shadowRoot!.querySelector('[data-candidate-id^="local:"]')).toBeNull();
    expect(shell.shadowRoot!.querySelector('[data-candidate-id^="external:"]')).toBeNull();
    expect(shell.shadowRoot!.querySelector('[data-candidate-id^="cloud:"]')).not.toBeNull();

    // Switch to ZH -> source badge becomes 本地, VERIFIED becomes 已验证, button becomes 补齐默认模型
    document.documentElement.setAttribute('lang', 'zh');
    await new Promise((r) => setTimeout(r, 15));
    expect(chatPill.shadowRoot!.querySelector('button.pill-trigger')?.textContent).toContain('本地');
    expect(chatPill.shadowRoot!.querySelector('button.pill-trigger')?.textContent).toContain('已验证');
    expect(
      shell.shadowRoot!.querySelector('[data-shell-action="seed-account-default"]')?.textContent,
    ).toBe('补齐默认模型');

    // Click "Use account defaults" -> seeds ONLY empty_slot (non-overwriting) and refreshes all slots!
    const seedBtn = shell.shadowRoot!.querySelector('[data-shell-action="seed-account-default"]') as HTMLButtonElement;
    seedBtn.click();
    await new Promise((r) => setTimeout(r, 25));

    expect(ai.seedCalls.length).toBe(1);
    expect(ai.seedCalls[0]!.slots).toContainEqual({
      slotId: 'tts',
      capabilityContracts: ['audio.synthesize'],
      routePolicy: 'local-only',
    });
    expect(shell.getSlotState('empty_slot')?.modelName).toBe('GPT-4.1 Mini');
    expect(shell.shadowRoot!.querySelector('[data-shell-action="seed-account-default"]')).toBeNull();
    expect(shell.getSlotState('chat')?.source).toBe('local'); // Existing slot preserved!

    // Switch drawer to `tts` (`audio.synthesize` + `localOnly: true`), test voice selection conflict + real Protobuf Struct!
    const ttsTab = shell.shadowRoot!.querySelector('[data-slot-id="tts"]') as HTMLButtonElement;
    ttsTab.click();
    await new Promise((r) => setTimeout(r, 25));

    const ttsDrawer = shell.shadowRoot!.querySelector('[data-shell-part="models"]')!;
    expect(ttsDrawer.querySelector('[data-candidate-id^="cloud:"]')).toBeNull();
    expect(ttsDrawer.querySelector('[data-candidate-id^="external:"]')).toBeNull();
    expect(ttsDrawer.textContent).not.toContain('UNVERIFIED');

    // Force conflict on voice overwrite first -> refreshes tts revision from '2' to '3'
    ai.forceNextConflict('tts');
    const voiceSelect = ttsDrawer.querySelector('.model-summary .voice-section select.select-input') as HTMLSelectElement;
    voiceSelect.value = 'voice-xiaoxiao';
    voiceSelect.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 25));
    expect(ai.overwriteCalls.at(-1)?.slotId).toBe('tts');
    expect(ai.overwriteCalls.at(-1)?.expectedRevision).toBe('2');
    expect(shell.shadowRoot!.querySelector('[role="alert"]')).not.toBeNull();

    // Retry voice selection -> succeeds with revision '3' and canonical Protobuf Struct preserving speed/expressive/tags/tuning!
    const retryVoiceSelect = shell.shadowRoot!.querySelector('select.select-input') as HTMLSelectElement;
    retryVoiceSelect.value = 'voice-xiaoxiao';
    retryVoiceSelect.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 25));

    const voiceWrite = ai.overwriteCalls.at(-1)!;
    expect(voiceWrite.slotId).toBe('tts');
    expect(voiceWrite.expectedRevision).toBe('3');
    const ttsCap = voiceWrite.capabilities[0]!;
    expect(ttsCap.defaults).toEqual({
      fields: {
        speed: { kind: { oneofKind: 'numberValue', numberValue: 1.25 } },
        expressive: { kind: { oneofKind: 'boolValue', boolValue: true } },
        tags: {
          kind: {
            oneofKind: 'listValue',
            listValue: { values: [{ kind: { oneofKind: 'stringValue', stringValue: 'warm' } }] },
          },
        },
        tuning: {
          kind: {
            oneofKind: 'structValue',
            structValue: {
              fields: { pitch: { kind: { oneofKind: 'numberValue', numberValue: 0.5 } } },
            },
          },
        },
        voiceId: { kind: { oneofKind: 'stringValue', stringValue: 'voice-xiaoxiao' } },
      },
    });
    expect(shell.getSlotState('tts')?.voiceId).toBe('voice-xiaoxiao');
    expect(shell.getSlotState('tts')?.voiceName).toBe('Xiaoxiao');

    // A voice change from another client must reach the already-open picker on refresh.
    await ai.client.aiConfig.overwrite({
      slotId: 'tts', expectedRevision: '4',
      capabilities: [{
        ...ttsCap,
        defaults: {
          fields: {
            ...ttsCap.defaults!.fields,
            voiceId: { kind: { oneofKind: 'stringValue', stringValue: 'voice-aria' } },
          },
        },
      }],
    });
    await shell.refreshSlots();
    expect(shell.shadowRoot!.querySelector<HTMLSelectElement>('select.select-input')!.value).toBe('voice-aria');
  });

  it('reads feature mismatches from the shared AIConfig projection', () => {
    const localIntent = {
      capabilityContract: 'text.generate',
      requiredFeatures: ['tools', 'vision'],
      route: { oneofKind: 'local' as const, local: {} },
    };
    const selection = {
      capabilityContract: 'text.generate',
      state: 'ready' as const,
      reasons: [],
      resource: {
        oneofKind: 'local' as const,
        local: {
          loadoutRef: 'm1',
          label: 'Local',
          capabilityContract: 'text.generate',
          implementation: { implementationId: 'i', driverId: 'd', driverDialect: 'o' },
          implementationSupportedFeatures: ['tools'],
          configuredFeatures: ['tools'],
          state: 'ready' as const,
          reasons: [],
        },
      },
    };
    expect(modelConfigMissingRequiredFeatures(localIntent, selection)).toEqual(['vision']);
    expect(modelConfigCapabilityPosture(localIntent, selection)).toBe('local-feature-mismatch');
  });

  it('clears slot/drawer caches on sign-out & revocation in guest-preview, fences stale async fetches, keeps _admittedAccountId monotonic, and preserves transient disconnect', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({
      appId: 'app.demo.guest',
      displayName: 'Guest Preview Studio',
      accessMode: 'guest-preview',
      aiSlots: [
        { slotId: 'chat', capabilityContract: 'text.generate', label: 'Primary Chat' },
      ],
    });
    document.head.appendChild(script);

    const deferredResolvers: Array<(snap: NimiAIConfigSnapshot) => void> = [];
    let blockNextGet = false;
    const baseHost = createRealValidatedAiConfigHost({
      chat: {
        revision: '5',
        capabilities: [
          {
            capabilityContract: 'text.generate',
            requiredFeatures: [],
            route: {
              oneofKind: 'cloud',
              cloud: {
                connectorRef: 'conn-openai',
                target: {
                  provider: 'openai',
                  modelId: 'gpt-4.1',
                  wireDialect: 'openai_chat',
                  targetSource: 'catalog',
                } as never,
              },
            },
          },
        ],
        effectiveSelections: [makeCloudSelection('text.generate', 'gpt-4.1', 'GPT-4.1')],
      },
    });
    const gatedClient = {
      aiConfig: {
        ...baseHost.client.aiConfig,
        get: async (query?: NimiAIConfigQuery) => {
          if (blockNextGet) {
            blockNextGet = false;
            return new Promise<NimiAIConfigSnapshot>((resolve) => {
              deferredResolvers.push(resolve);
            });
          }
          return baseHost.client.aiConfig.get(query);
        },
      },
    } as unknown as NimiAppRuntimeClient;

    const identitySignal = new AbortController().signal;
    const scope = { client: gatedClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-1' };
    let currentSnapshot: NimiAppSessionSnapshot = {
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-1', scope },
    };
    const listeners = new Set<() => void>();
    const setSnapshot = (next: NimiAppSessionSnapshot) => {
      currentSnapshot = Object.freeze(next);
      for (const listener of listeners) listener();
    };
    const session: NimiAppSession = Object.freeze({
      getSnapshot: () => currentSnapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      start: async () => {},
      acceptCallback: async () => false,
      recheck: async () => {},
      connectRuntime: async () => {},
      cancelSignIn: () => {},
      disconnectRuntime: () => {},
      suspendRuntime: () => {},
      account: {
        kind: 'app-session' as const,
        signIn: async () => {},
        signOut: async () => {
          setSnapshot({
            identity: { status: 'signed-out' },
            runtime: { status: 'disconnected' },
            busy: 'none',
            issue: null,
            pendingRevocation: false,
            webView: null,
          });
        },
      },
      dispose: () => listeners.clear(),
    });

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    let accountSwitchReloads = 0;
    shell.onAccountSwitchReload = () => {
      accountSwitchReloads += 1;
    };
    shell.attachSession(session, { autoStart: false });
    document.body.appendChild(shell);

    const pill = document.createElement('nimi-model-pill') as NimiModelPillCustomElement;
    pill.setAttribute('slot-id', 'chat');
    document.body.appendChild(pill);

    await shell.refreshSlots();
    expect(shell.getSlotState('chat')?.modelName).toBe('GPT-4.1');
    expect(shell.getSlotState('chat')?.source).toBe('cloud');
    expect(pill.shadowRoot!.querySelector('button.pill-trigger')?.textContent).toContain('GPT-4.1');

    // Open drawer so drawer state is active
    shell.openCenter({ section: 'models', slotId: 'chat' });
    await new Promise((r) => setTimeout(r, 20));
    expect(shell.shadowRoot!.querySelector('[data-shell-part="models"]')).not.toBeNull();

    // Transient disconnect with retained webView MUST preserve slot state (not wipe!)
    setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'recovering', displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-1', scope: null },
    });
    expect(shell.getSlotState('chat')?.modelName).toBe('GPT-4.1');

    // Reconnect and start an in-flight slow refreshSlots() BEFORE sign-out
    setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-1', scope },
    });
    await shell.refreshSlots();
    blockNextGet = true;
    const staleRefreshPromise = shell.refreshSlots();

    // Sign out -> immediately clears slots, closes drawer, reverts pill to clean default (no prior model leak!)
    shell.triggerSignOut();
    expect(shell.shadowRoot!.querySelector('[data-shell-part="models"]')).toBeNull();
    expect(shell.getSlotState('chat')?.source).toBe('unset');
    expect(shell.getSlotState('chat')?.modelName).toBe('');
    expect(pill.shadowRoot!.querySelector('button.pill-trigger')?.textContent).not.toContain('GPT-4.1');

    // Resolve the stale in-flight get() from prior scope -> MUST be dropped and NOT repopulate cache!
    const staleSnap = await baseHost.client.aiConfig.get({ slotId: 'chat' });
    for (const resolve of deferredResolvers.splice(0)) {
      resolve(staleSnap);
    }
    await staleRefreshPromise;
    expect(shell.getSlotState('chat')?.source).toBe('unset');
    expect(shell.getSlotState('chat')?.modelName).toBe('');

    // Re-authenticate same Account A -> populate slot again -> trigger revocation -> slot clears cleanly too!
    setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-2', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-2', scope },
    });
    await shell.refreshSlots();
    expect(shell.getSlotState('chat')?.modelName).toBe('GPT-4.1');

    setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-A' }, viewKey: 'id-2', signal: identitySignal },
      runtime: { status: 'unavailable', displayName: 'Alice PC' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Source paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      pendingRevocation: false,
      webView: null,
    });
    expect(shell.getSlotState('chat')?.source).toBe('unset');
    expect(shell.getSlotState('chat')?.modelName).toBe('');

    // _admittedAccountId remained monotonic across sign-out & revocation -> distinct Account B MUST reload!
    setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Bob', accountId: 'acc-B' }, viewKey: 'id-3', signal: identitySignal },
      runtime: { status: 'connected', scope, displayName: 'Bob PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-3', scope },
    });
    expect(accountSwitchReloads).toBe(1);
  });

  it('refreshSlots() and refreshSlot() dispatch nimi:slot-change only for slots whose projected state changed', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({
      appId: 'app.demo.events',
      displayName: 'Events Studio',
      aiSlots: [
        { slotId: 'chat', capabilityContract: 'text.generate', label: 'Chat' },
        { slotId: 'empty_slot', capabilityContract: 'text.generate', label: 'Empty' },
      ],
    });
    document.head.appendChild(script);

    const ai = createRealValidatedAiConfigHost({
      chat: {
        revision: '1',
        capabilities: [
          {
            capabilityContract: 'text.generate',
            requiredFeatures: [],
            route: {
              oneofKind: 'cloud',
              cloud: {
                connectorRef: 'conn-openai',
                target: {
                  provider: 'openai',
                  modelId: 'gpt-4.1',
                  wireDialect: 'openai_chat',
                  targetSource: 'catalog',
                } as never,
              },
            },
          },
        ],
        effectiveSelections: [makeCloudSelection('text.generate', 'gpt-4.1', 'GPT-4.1')],
      },
    });

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    const events: Array<{ slotId: string; source: string; modelName: string }> = [];
    shell.addEventListener('nimi:slot-change', (ev) => {
      events.push({
        slotId: ev.detail.slotId,
        source: ev.detail.slot.source,
        modelName: ev.detail.slot.modelName,
      });
    });

    document.body.appendChild(shell);
    shell.attachSession(createConnectedSession(ai.client), { autoStart: false });
    await shell.refreshSlots();

    // Only `chat` changed from initial `unset` -> fires ONCE; `empty_slot` stayed `unset` -> 0 events!
    expect(events).toEqual([{ slotId: 'chat', source: 'cloud', modelName: 'GPT-4.1' }]);

    // Re-running refreshSlots() with unchanged backend emits ZERO duplicate events.
    await shell.refreshSlots();
    expect(events).toHaveLength(1);

    // External update on `chat` picked up by refreshSlot('chat') dispatches nimi:slot-change once.
    ai.slotStore.set('chat', {
      revision: '2',
      capabilities: [
        {
          capabilityContract: 'text.generate',
          requiredFeatures: [],
          route: { oneofKind: 'local', local: {} },
        },
      ],
      effectiveSelections: [makeLocalSelection('text.generate', 'Qwen3-8B Local', 'verified')],
    });
    await shell.refreshSlot('chat');
    expect(events).toEqual([
      { slotId: 'chat', source: 'cloud', modelName: 'GPT-4.1' },
      { slotId: 'chat', source: 'local', modelName: 'Qwen3-8B Local' },
    ]);
  });

  it('re-enables model drawer buttons when seedSlotsFromAccountDefault is interrupted by transient disconnect and reconnect with the same viewKey', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({
      appId: 'app.demo.drawer-reconnect',
      displayName: 'Drawer Reconnect Studio',
      aiSlots: [
        { slotId: 'chat', capabilityContract: 'text.generate', label: 'Primary Chat' },
      ],
    });
    document.head.appendChild(script);

    const baseHost = createRealValidatedAiConfigHost({});
    let resolveStaleSeed!: (result: { seededSlots: string[]; missingSlots: string[] }) => void;
    let interceptNextSeed = true;
    const gatedClient = {
      aiConfig: {
        ...baseHost.client.aiConfig,
        seedFromAccountDefault: async (input: NimiAIConfigSeedInput) => {
          if (interceptNextSeed) {
            interceptNextSeed = false;
            return new Promise<{ seededSlots: string[]; missingSlots: string[] }>((resolve) => {
              resolveStaleSeed = resolve;
            });
          }
          return baseHost.client.aiConfig.seedFromAccountDefault!(input);
        },
      },
    } as unknown as NimiAppRuntimeClient;

    const identitySignal = new AbortController().signal;
    const scope1Ctrl = new AbortController();
    const scope1 = { client: gatedClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: scope1Ctrl.signal, viewKey: 'conn-1' };
    let currentSnapshot: NimiAppSessionSnapshot = {
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope: scope1, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-1', scope: scope1 },
    };
    const listeners = new Set<() => void>();
    const setSnapshot = (next: NimiAppSessionSnapshot) => {
      currentSnapshot = Object.freeze(next);
      for (const listener of listeners) listener();
    };
    const session: NimiAppSession = Object.freeze({
      getSnapshot: () => currentSnapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      start: async () => {},
      acceptCallback: async () => false,
      recheck: async () => {},
      connectRuntime: async () => {},
      cancelSignIn: () => {},
      disconnectRuntime: () => {},
      suspendRuntime: () => {},
      account: { kind: 'app-session' as const, signIn: async () => {}, signOut: async () => {} },
      dispose: () => listeners.clear(),
    });

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(session, { autoStart: false });
    document.body.appendChild(shell);

    shell.openCenter({ section: 'models', slotId: 'chat' });
    await new Promise((r) => setTimeout(r, 20));

    const seedBtnBefore = shell.shadowRoot!.querySelector(
      'button[data-shell-action="seed-account-default"]',
    ) as HTMLButtonElement;
    expect(seedBtnBefore).not.toBeNull();
    expect(seedBtnBefore.disabled).toBe(false);

    // Start seedFromAccountDefault while connected on scope1 -> drawer buttons become disabled
    const staleSeedPromise = shell.seedSlotsFromAccountDefault();
    const seedBtnBusy = shell.shadowRoot!.querySelector(
      'button[data-shell-action="seed-account-default"]',
    ) as HTMLButtonElement;
    expect(seedBtnBusy.disabled).toBe(true);
    const optionBtnBusy = shell.shadowRoot!.querySelector('button.option-card') as HTMLButtonElement;
    expect(optionBtnBusy.disabled).toBe(true);

    // Transient disconnect keeping the same webView.viewKey ('web-1') with scope: null
    scope1Ctrl.abort();
    setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'recovering', displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-1', scope: null },
    });

    // Reconnect with a fresh scope2 while preserving the same webView.viewKey ('web-1')
    const scope2 = { client: gatedClient, features: { modelSettings: true, localAgents: false, agentManagement: false }, signal: new AbortController().signal, viewKey: 'conn-2' };
    setSnapshot({
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acc-1' }, viewKey: 'id-1', signal: identitySignal },
      runtime: { status: 'connected', scope: scope2, displayName: 'Alice PC' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-1', scope: scope2 },
    });

    // Buttons must be immediately re-enabled and usable after reconnect!
    const seedBtnRecovered = shell.shadowRoot!.querySelector(
      'button[data-shell-action="seed-account-default"]',
    ) as HTMLButtonElement;
    expect(seedBtnRecovered.disabled).toBe(false);
    const optionBtnRecovered = shell.shadowRoot!.querySelector('button.option-card') as HTMLButtonElement;
    expect(optionBtnRecovered.disabled).toBe(false);

    // Late resolution of the stale scope1 seedFromAccountDefault must NOT write a stale notice
    resolveStaleSeed({ seededSlots: ['chat'], missingSlots: [] });
    await staleSeedPromise;
    expect(shell.shadowRoot!.querySelector('[role="status"]')).toBeNull();
    expect(shell.getSlotState('chat')?.source).toBe('unset');

    // Clicking seed on the recovered connection works cleanly end-to-end
    await shell.seedSlotsFromAccountDefault();
    expect(baseHost.seedCalls).toHaveLength(1);
    expect(shell.getSlotState('chat')?.source).toBe('cloud');
    expect(shell.shadowRoot!.querySelector('[role="status"]')).not.toBeNull();
  });

  it('does not fabricate a fake main slot for zero-slot Apps (empty aiSlots: [] or omitted aiSlots)', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({
      appId: 'app.demo.zero-slot',
      displayName: 'Zero Slot App',
      aiSlots: [],
    });
    document.head.appendChild(script);

    const ai = createRealValidatedAiConfigHost({});
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(createConnectedSession(ai.client), { autoStart: false });
    document.body.appendChild(shell);

    await shell.refreshSlots();
    expect(shell.listSlotStates()).toEqual([]);
    expect(shell.getSlotState('main')).toBeNull();
    expect(ai.getQueries).toHaveLength(0);

    shell.openCenter();
    expect(shell.shadowRoot!.querySelector('[data-shell-part="models"]')).toBeNull();
    expect(shell.shadowRoot!.querySelector('.account-settings')?.getAttribute('aria-label')).toBe('Account & connection');
    expect(shell.shadowRoot!.querySelector('.center-account, .center-nav, .details-box')).toBeNull();
    expect(() => shell.openCenter({ section: 'models', slotId: 'missing' })).toThrow(RangeError);
    shell.closeCenter();

    // Also verify omitted aiSlots (undefined) with no snapshots does not fabricate 'main'
    shell.remove();
    document.head.replaceChildren();
    const scriptOmitted = document.createElement('script');
    scriptOmitted.type = 'application/json';
    scriptOmitted.id = 'nimi-shell-bootstrap';
    scriptOmitted.textContent = JSON.stringify({
      appId: 'app.demo.omitted-slot',
      displayName: 'Omitted Slot App',
    });
    document.head.appendChild(scriptOmitted);

    const shell2 = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell2.attachSession(createConnectedSession(ai.client), { autoStart: false });
    document.body.appendChild(shell2);
    await shell2.refreshSlots();
    expect(shell2.listSlotStates()).toEqual([]);
    expect(shell2.getSlotState('main')).toBeNull();
    expect(ai.getQueries).toHaveLength(0);
  });

  it('handles native cancel and restores the light or shadow trigger', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({
      appId: 'app.demo.drawer-escape',
      displayName: 'Drawer Escape Studio',
      aiSlots: [{ slotId: 'chat', capabilityContract: 'text.generate', label: 'Chat' }],
    });
    document.head.appendChild(script);

    const ai = createRealValidatedAiConfigHost({});
    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(createConnectedSession(ai.client), { autoStart: false });
    document.body.appendChild(shell);

    const hostTrigger = document.createElement('button');
    hostTrigger.type = 'button';
    hostTrigger.textContent = 'Host Open Models';
    document.body.appendChild(hostTrigger);

    const pill = document.createElement('nimi-model-pill') as NimiModelPillCustomElement;
    pill.setAttribute('slot-id', 'chat');
    document.body.appendChild(pill);

    hostTrigger.focus();
    shell.openCenter({ section: 'models', slotId: 'chat' });
    await vi.waitFor(() => expect(shell.shadowRoot!.querySelector('.search-input')).not.toBeNull());
    const search = shell.shadowRoot!.querySelector<HTMLInputElement>('.search-input')!;
    expect(shell.shadowRoot!.activeElement).toBe(search);
    search.value = 'previous filter';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const cancel = new Event('cancel', { cancelable: true });
    shell.shadowRoot!.querySelector('dialog')!.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(shell.shadowRoot!.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(hostTrigger);

    const pillBtn = pill.shadowRoot!.querySelector('button')!;
    pillBtn.focus();
    pillBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(shell.shadowRoot!.querySelector<HTMLInputElement>('.search-input')!.value).toBe('');
    shell.shadowRoot!.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(document.activeElement).toBe(pill);
    expect(pill.shadowRoot!.activeElement).toBe(pill.shadowRoot!.querySelector('button'));
  });

  it('keeps Center keyboard focus and the composing input through candidate arrival and resize', async () => {
    const ai = createRealValidatedAiConfigHost({});
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const listOptions = vi.fn(async (query: NimiAIConfigOptionsQuery) => {
      await pending;
      const result = await ai.client.aiConfig.listOptions(query);
      if (result.kind !== 'local-loadouts') return result;
      return { ...result, options: [{ ...result.options[0]!, label: '本地模型' }] };
    });
    const shell = mountChatPicker(ai.client, listOptions);
    const shadow = shell.shadowRoot!;
    const trigger = shadow.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!;
    trigger.focus();
    trigger.click(); // Native button activation with detail 0 (keyboard).
    const hub = shadow.querySelector<HTMLElement>('[data-shell-part="center"]')!;
    expect(hub.contains(shadow.activeElement)).toBe(true);
    expect(hub.querySelector('.center-nav')).toBeNull();
    const search = shadow.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(shadow.activeElement).toBe(search);
    await vi.waitFor(() => expect(listOptions).toHaveBeenCalled());

    search.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    search.value = '模型';
    search.dispatchEvent(new InputEvent('input', { bubbles: true, data: '模型', isComposing: true }));
    window.dispatchEvent(new Event('resize'));
    release();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(shadow.querySelector('[data-shell-part="dock-trigger"]')).toBe(trigger);
    expect(shadow.querySelector('input[type="search"]')).toBe(search);
    expect(shadow.activeElement).toBe(search);
    expect(search.value).toBe('模型');

    const escape = (isComposing = false) => new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, composed: true, cancelable: true, isComposing,
    });
    search.dispatchEvent(escape(true));
    expect(search.isConnected).toBe(true);
    search.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '模型' }));
    const results = shadow.querySelectorAll<HTMLButtonElement>('[data-candidate-id]');
    expect(results).toHaveLength(1);
    const result = results[0]!;
    expect(result.textContent).toContain('本地模型');
    expect(result.disabled).toBe(false);
    expect(result.tabIndex).toBe(0);
    expect(search.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    result.focus();
    await shell.refreshSlots();
    expect((shadow.activeElement as HTMLElement | null)?.dataset.candidateId).toBe(result.dataset.candidateId);
    shadow.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(shadow.querySelector('dialog')).toBeNull();
    expect(shadow.activeElement).toBe(trigger);
  });

  it('does not offer seeding for a saved local route with no machine selection', async () => {
    const ai = createRealValidatedAiConfigHost({
      chat: {
        revision: '3',
        capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
        effectiveSelections: [{ capabilityContract: 'text.generate', state: 'missing', reasons: [], resource: null }],
      },
    });
    const shell = mountChatPicker(ai.client, ai.client.aiConfig.listOptions);
    shell.openCenter();
    const summary = shell.shadowRoot!.querySelector('.model-summary')!;
    await vi.waitFor(() => expect(summary.querySelector('[data-source="local"]')).toBeTruthy());
    expect(summary.querySelector('[data-shell-action="seed-account-default"]')).toBeNull();
    expect(ai.seedCalls).toHaveLength(0);
  });

  it.each([
    { loadoutRef: 'local-secondary', expected: 'Secondary' },
    { loadoutRef: 'local-absent', expected: null },
  ])('marks only a candidate matching the effective machine loadout $loadoutRef', async ({ loadoutRef, expected }) => {
    const selection = makeLocalSelection('text.generate', 'Secondary');
    selection.resource.local.loadoutRef = loadoutRef;
    const ai = createRealValidatedAiConfigHost({
      chat: {
        revision: '1',
        capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
        effectiveSelections: [selection],
      },
    });
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      if (result.kind !== 'local-loadouts') return result;
      const secondary = { ...result.options[0]!, loadoutRef: 'local-secondary', label: 'Secondary' };
      return { ...result, options: [...result.options, secondary] };
    });
    const shadow = shell.shadowRoot!;
    const pill = document.createElement('nimi-model-pill') as NimiModelPillCustomElement;
    pill.setAttribute('slot-id', 'chat');
    document.body.appendChild(pill);
    pill.shadowRoot!.querySelector('button')!.click();
    await vi.waitFor(() => expect(shadow.querySelector('[data-candidate-id^="local:"]')).not.toBeNull());
    const selected = shadow.querySelectorAll('[data-candidate-id][data-selected="true"]');
    expect(selected).toHaveLength(expected ? 1 : 0);
    if (expected) expect(selected[0]!.textContent).toContain(expected);
  });

  it('searches the cloud catalog and preserves blocked results and their reasons', async () => {
    const ai = createRealValidatedAiConfigHost({});
    const queries: string[] = [];
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      if (query.kind !== 'cloud-targets' || result.kind !== 'cloud-targets') return result;
      queries.push(query.search ?? '');
      if (!query.search) return { ...result, truncated: true };
      const target = result.options[0]!;
      return { ...result, truncated: false, options: [{
        ...target, label: 'Special target', state: 'blocked', reasons: ['FEATURE_UNAVAILABLE'],
      }] };
    });
    const shadow = shell.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!.click();
    await vi.waitFor(() => expect(shadow.querySelectorAll('[data-candidate-id^="cloud:"]').length).toBeGreaterThan(0));
    const search = shadow.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'Special';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(shadow.querySelector<HTMLButtonElement>('[data-candidate-id^="cloud:"]')?.disabled).toBe(true));
    expect(queries).toContain('Special');
    expect(shadow.querySelector('.candidate-list-container details')?.textContent).toContain('FEATURE_UNAVAILABLE');
    await shell.selectSlotCandidate('chat', 'cloud:conn-openai:gpt-4.1');
    expect(ai.overwriteCalls).toEqual([]);
  });

  it('retires direct entry and refresh actions when a connection is removed between visits', async () => {
    const ai = createRealValidatedAiConfigHost({});
    let removed = false;
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      if (result.kind !== 'cloud-connectors') return result;
      return { ...result, options: removed ? [] : [{ ...result.options[0]!, supportsLiveDiscovery: true }] };
    });
    const shadow = shell.shadowRoot!;
    shell.openCenter({ section: 'models' });
    await vi.waitFor(() => expect(shadow.querySelector('[data-shell-action="refresh-cloud-models"]')).toBeTruthy());
    shell.closeCenter();
    removed = true;
    shell.openCenter({ section: 'models' });
    await vi.waitFor(() => {
      expect(shadow.querySelector('[data-candidate-id^="local:"]')).toBeTruthy();
      expect(shadow.querySelector('[data-candidate-id^="cloud:"]')).toBeNull();
    });
    expect(shadow.querySelector('.cloud-actions')).toBeNull();
  });

  it('does not mix a pending search with older results when refreshing a second connection', async () => {
    const ai = createRealValidatedAiConfigHost({});
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let searches = 0;
    const live: string[] = [];
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      if (result.kind === 'cloud-connectors') {
        const first = result.options[0]!;
        return { ...result, options: [first, { ...first, connectorRef: 'second', label: 'Second', supportsLiveDiscovery: true }] };
      }
      if (query.kind !== 'cloud-targets' || result.kind !== 'cloud-targets') return result;
      if (query.refreshLive) live.push(query.connectorRef);
      if (query.connectorRef === 'second') return { ...result, options: [] };
      if (!query.search) return result;
      if (++searches === 1) await pending;
      return { ...result, options: [{ ...result.options[0]!, label: 'Filtered result' }] };
    });
    const shadow = shell.shadowRoot!;
    shell.openCenter({ section: 'models' });
    await vi.waitFor(() => expect(shadow.querySelector('.cloud-actions')).toBeTruthy());
    const search = shadow.querySelector<HTMLInputElement>('.search-input')!;
    search.value = 'filtered';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(searches).toBe(1));
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="refresh-cloud-models"]')!.click();
    shadow.querySelector<HTMLButtonElement>('.refresh-choices button')!.click();
    await vi.waitFor(() => expect(live).toEqual(['second']));
    release();
    await vi.waitFor(() => expect(shadow.querySelector('[data-candidate-id^="cloud:"]')?.textContent).toContain('Filtered result'));
    expect(ai.overwriteCalls).toHaveLength(0);
  });

  it('refreshes one connection, retains results on failure and commits its exact manual protocol', async () => {
    const ai = createRealValidatedAiConfigHost({});
    const live: string[] = [];
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      if (result.kind === 'cloud-connectors') {
        const first = result.options[0]!;
        return { ...result, options: [first, {
          ...first, connectorRef: 'second', label: 'Second', supportsLiveDiscovery: true,
          selectableDialects: ['openai.responses', 'openai.chat_completions'],
        }] };
      }
      if (query.kind !== 'cloud-targets' || result.kind !== 'cloud-targets' || query.connectorRef !== 'second') return result;
      if (!query.refreshLive) return { ...result, options: [] };
      live.push(query.connectorRef);
      if (live.length > 1) throw new Error('rate limited');
      return { ...result, options: [{
        ...result.options[0]!, connectorRef: query.connectorRef, label: 'New release',
        target: { provider: 'openai', modelId: 'new-release', wireDialect: 'openai.responses', targetSource: 'discovered' },
      }] };
    });
    const shadow = shell.shadowRoot!;
    shell.openCenter({ section: 'models', slotId: 'chat' });
    await vi.waitFor(() => expect(shadow.querySelector('.cloud-actions select')).not.toBeNull());
    const selector = shadow.querySelector<HTMLSelectElement>('.cloud-actions select')!;
    const select = (ref: string) => {
      selector.value = ref;
      selector.dispatchEvent(new Event('change'));
    };
    const refresh = shadow.querySelector<HTMLButtonElement>('[data-shell-action="refresh-cloud-models"]')!;
    expect(selector.closest('form')?.hidden).toBe(true);
    refresh.click();
    const connection = shadow.querySelector<HTMLButtonElement>('.refresh-choices button')!;
    expect(shadow.querySelectorAll('.refresh-choices button')).toHaveLength(1);
    expect(connection.textContent).toBe('Second');
    expect(live).toEqual([]);
    connection.click();
    const discovered = '[data-candidate-id="cloud:second:new-release"]';
    await vi.waitFor(() => expect(shadow.querySelector(discovered)?.textContent).toContain('Live'));
    expect(shadow.querySelector('[data-candidate-id="cloud:conn-openai:gpt-4.1"]')).not.toBeNull();
    refresh.click();
    connection.click();
    await vi.waitFor(() => expect(shadow.querySelector('[role="alert"]')?.textContent).toMatch(/refresh/i));
    expect(shadow.querySelector(discovered)).not.toBeNull();
    expect(live).toEqual(['second', 'second']);
    expect(ai.overwriteCalls).toHaveLength(0);
    shadow.querySelector<HTMLButtonElement>(discovered)!.click();
    await vi.waitFor(() => expect(ai.overwriteCalls).toHaveLength(1));
    const discoveredRoute = ai.overwriteCalls[0]!.capabilities[0]!.route;
    expect(discoveredRoute.oneofKind === 'cloud' && discoveredRoute.cloud.target?.modelId).toBe('new-release');
    await vi.waitFor(() => expect(refresh.matches(':disabled')).toBe(false));
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="enter-model-id"]')!.click();
    expect(selector.closest('form')?.hidden).toBe(false);
    select('conn-openai');
    expect(shadow.querySelector('details .cloud-select')).toBeNull();
    select('second');
    const model = shadow.querySelector<HTMLInputElement>('.model-id-input')!;
    expect(shadow.querySelector('.cloud-actions button[type="submit"]')?.matches(':disabled')).toBe(true);
    const protocol = shadow.querySelector<HTMLSelectElement>('details .cloud-select')!;
    expect(protocol.closest('details')?.open).toBe(false);
    expect(protocol.value).toBe('');
    protocol.value = 'openai.chat_completions';
    model.value = ' custom-text ';
    model.dispatchEvent(new Event('input'));
    shadow.querySelector<HTMLButtonElement>('.cloud-actions button[type="submit"]')!.click();
    await vi.waitFor(() => expect(ai.overwriteCalls).toHaveLength(2));
    const manual = ai.overwriteCalls[1]!;
    expect(manual.slotId).toBe('chat');
    expect(manual.expectedRevision).toBe('1');
    expect(manual.capabilities[0]?.route).toEqual({
      oneofKind: 'cloud',
      cloud: {
        connectorRef: 'second',
        target: { provider: 'openai', modelId: 'custom-text', targetSource: 'direct', wireDialect: 'openai.chat_completions' },
      },
    });
    expect(live).toHaveLength(2);
  });

  it('offers direct entry in the dock with a single empty, non-discoverable connection', async () => {
    const ai = createRealValidatedAiConfigHost({});
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      return result.kind === 'cloud-targets' ? { ...result, options: [] } : result;
    });
    const shadow = shell.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!.click();
    const entry = '[data-shell-action="enter-model-id"]';
    await vi.waitFor(() => expect(shadow.querySelector(entry)).not.toBeNull());
    expect(shadow.querySelector('.cloud-actions select')).toBeNull();
    expect(shadow.querySelector('[data-shell-action="refresh-cloud-models"]')).toBeNull();
    shadow.querySelector<HTMLButtonElement>(entry)!.click();
    const model = shadow.querySelector<HTMLInputElement>('.model-id-input')!;
    model.value = 'custom';
    model.dispatchEvent(new Event('input'));
    shadow.querySelector<HTMLButtonElement>('.cloud-actions button[type="submit"]')!.click();
    await vi.waitFor(() => expect(ai.overwriteCalls).toHaveLength(1));
    const route = ai.overwriteCalls[0]!.capabilities[0]!.route;
    expect(route.oneofKind === 'cloud' && route.cloud.target?.wireDialect).toBe('');
    expect(route.oneofKind === 'cloud' && route.cloud.connectorRef).toBe('conn-openai');
  });

  it('keeps the manual draft and directs missing deployment setup to Home', async () => {
    const ai = createRealValidatedAiConfigHost({});
    const client = {
      ...ai.client,
      aiConfig: {
        ...ai.client.aiConfig,
        overwrite: async () => {
          throw { reasonCode: 'ai-config-invalid', actionHint: 'configure_azure_model_deployment' };
        },
      },
    };
    const shell = mountChatPicker(client, ai.client.aiConfig.listOptions);
    shell.openCenter({ section: 'models', slotId: 'chat' });
    const shadow = shell.shadowRoot!;
    await vi.waitFor(() => expect(shadow.querySelector('.cloud-actions')).not.toBeNull());
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="enter-model-id"]')!.click();
    const model = shadow.querySelector<HTMLInputElement>('.model-id-input')!;
    model.value = 'new-deployment';
    model.dispatchEvent(new Event('input'));
    shadow.querySelector<HTMLButtonElement>('.cloud-actions button[type="submit"]')!.click();
    await vi.waitFor(() => expect(shadow.querySelector('[role="alert"]')?.textContent).toContain('deployment or invocation ID in Nimi Home'));
    expect(model.isConnected).toBe(true);
    expect(model.value).toBe('new-deployment');
    expect(model.closest('form')?.hidden).toBe(false);
    expect(shell.getSlotState('chat')?.source).toBe('unset');
  });

  it('keeps a custom binding visible without selecting another protocol for the same ID', async () => {
    const selection = makeCloudSelection('text.generate', 'gpt-4.1', 'GPT-4.1');
    const target = { ...selection.resource.cloud.target.target, wireDialect: 'openai.responses', targetSource: 'direct' as const };
    const ai = createRealValidatedAiConfigHost({
      chat: {
        revision: '3',
        capabilities: [createNimiCloudAIConfigCapabilityIntent({
          capabilityContract: 'text.generate', connectorRef: 'conn-openai', target,
        })],
        effectiveSelections: [{ ...selection, resource: { oneofKind: 'cloud', cloud: {
          ...selection.resource.cloud, target: { ...selection.resource.cloud.target, target },
        } } }],
      },
    });
    const shell = mountChatPicker(ai.client, ai.client.aiConfig.listOptions);
    shell.openCenter({ section: 'models', slotId: 'chat' });
    const shadow = shell.shadowRoot!;
    await vi.waitFor(() => expect(shadow.querySelector('.current-cloud')?.textContent).toContain('openai.responses'));
    expect(shadow.querySelector('.current-cloud')?.textContent).toContain('Custom');
    expect(shadow.querySelector('[data-candidate-id="cloud:conn-openai:gpt-4.1"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(ai.overwriteCalls).toHaveLength(0);
  });

  // The native channel delivers plain Struct fields, not protobuf class instances.
  function reasoningIntent(defaults: Parameters<typeof createNimiCloudAIConfigCapabilityIntent>[0]['defaults']) {
    return JSON.parse(JSON.stringify(createNimiCloudAIConfigCapabilityIntent({
      capabilityContract: 'text.generate', connectorRef: 'conn-openai',
      target: makeCloudSelection('text.generate', 'gpt-4.1', 'Active').resource.cloud.target.target,
      defaults,
    }))) as ReturnType<typeof createNimiCloudAIConfigCapabilityIntent>;
  }

  it('updates active reasoning on live refresh even when search excludes the selected model', async () => {
    const selected = makeCloudSelection('text.generate', 'gpt-4.1', 'Active');
    const current = (efforts: ('low' | 'high')[]): SlotRecordState => ({
      revision: '7',
      capabilities: [reasoningIntent({ reasoning: { activation: 'required', effort: 'high' } })],
      effectiveSelections: [{ ...selected, capabilityProfile: {
        wireDialect: 'openai_chat', inputRoles: [], silentIgnoreFields: [],
        detail: { oneofKind: 'text', text: {
          supportsStreaming: true, acceptedAttachmentMimes: [],
          reasoning: { followsModelDefault: true, supportsDisabled: false, supportsRequired: true, supportsAdaptive: false,
            supportsBudget: false, presentations: ['hidden'], efforts },
        } },
      } }],
    });
    const ai = createRealValidatedAiConfigHost({ chat: current(['low', 'high']) });
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      if (result.kind === 'cloud-connectors') {
        return { ...result, options: [{ ...result.options[0]!, supportsLiveDiscovery: true }] };
      }
      if (query.kind === 'cloud-targets' && query.refreshLive) {
        ai.slotStore.set('chat', current(['low']));
        return { kind: 'cloud-targets', options: [], truncated: false };
      }
      return result;
    });
    shell.openCenter({ section: 'models', slotId: 'chat' });
    const shadow = shell.shadowRoot!;
    await vi.waitFor(() => expect(shadow.querySelector('.reasoning-control select:enabled')).toBeTruthy());
    const field = () => shadow.querySelector<HTMLSelectElement>('.reasoning-control select')!;
    expect(field().value).toBe('high');
    const search = shadow.querySelector<HTMLInputElement>('.search-input')!;
    search.value = 'another-model';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(ai.listOptionQueries.some((query) =>
      query.kind === 'cloud-targets' && query.search === 'another-model')).toBe(true));
    shadow.querySelector<HTMLButtonElement>('[data-shell-action="refresh-cloud-models"]')!.click();
    await vi.waitFor(() => expect(field().value).toBe('saved'));
    expect(field().selectedOptions[0]?.textContent).toBe('High');
    expect(ai.overwriteCalls).toHaveLength(0);
  });

  it('keeps incompatible reasoning until reset and omits the last cleared defaults field', async () => {
    const selected = makeCloudSelection('text.generate', 'gpt-4.1', 'Active');
    const intent = reasoningIntent({ reasoning: { activation: 'required', effort: 'xhigh' } });
    const ai = createRealValidatedAiConfigHost({ chat: {
      revision: '7', capabilities: [intent],
      effectiveSelections: [{ ...selected, capabilityProfile: {
        wireDialect: 'openai_chat', inputRoles: [], silentIgnoreFields: [],
        detail: { oneofKind: 'text', text: {
          supportsStreaming: true, acceptedAttachmentMimes: [],
          reasoning: { followsModelDefault: true, supportsDisabled: false, supportsRequired: true, supportsAdaptive: false,
            supportsBudget: false, presentations: ['hidden'], efforts: ['low', 'high'] },
        } },
      } }],
    } });
    await ai.client.aiConfig.get({ slotId: 'chat' });
    const shell = mountChatPicker(ai.client, ai.client.aiConfig.listOptions);
    shell.openCenter({ section: 'models', slotId: 'chat' });
    const shadow = shell.shadowRoot!;
    await vi.waitFor(() => expect(shadow.querySelector('.reasoning-control select:enabled')).toBeTruthy());
    const select = shadow.querySelector<HTMLSelectElement>('.reasoning-control select')!;
    expect(select.selectedOptions[0]?.textContent).toBe('Extra high');
    expect(shadow.querySelector('.reasoning-control [role="status"]')?.textContent).toContain('can’t use');
    expect(ai.overwriteCalls).toHaveLength(0);
    select.value = 'default';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(ai.overwriteCalls).toHaveLength(1));
    const written = ai.overwriteCalls[0]!;
    expect(written.expectedRevision).toBe('7');
    expect(written.slotId).toBe('chat');
    expect(Object.hasOwn(written.capabilities[0]!, 'defaults')).toBe(false);
    expect(written.capabilities[0]!.route.oneofKind).toBe('cloud');
  });

  it('stores a switch as an explicit native intensity without changing other slot defaults', async () => {
    const selected = makeCloudSelection('text.generate', 'gpt-4.1', 'Active');
    const ai = createRealValidatedAiConfigHost({ chat: {
      revision: '1', capabilities: [reasoningIntent({ temperature: 0.25 })],
      effectiveSelections: [{ ...selected, capabilityProfile: {
        wireDialect: 'test', inputRoles: [], silentIgnoreFields: [],
        detail: { oneofKind: 'text', text: {
          supportsStreaming: true, acceptedAttachmentMimes: [],
          reasoning: { followsModelDefault: true, supportsDisabled: true, supportsRequired: false, supportsAdaptive: true,
            supportsBudget: false, presentations: ['hidden'], efforts: ['model-default'] },
        } },
      } }],
    } });
    await ai.client.aiConfig.get({ slotId: 'chat' });
    const shell = mountChatPicker(ai.client, ai.client.aiConfig.listOptions);
    shell.openCenter({ section: 'models', slotId: 'chat' });
    await vi.waitFor(() => expect(shell.shadowRoot!.querySelector('.reasoning-control select:enabled')).toBeTruthy());
    const select = shell.shadowRoot!.querySelector<HTMLSelectElement>('.reasoning-control select')!;
    expect([...select.options].map((item) => item.textContent)).toEqual(['Model default', 'Off', 'On']);
    select.value = 'model-default';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(ai.overwriteCalls).toHaveLength(1));
    expect(runtimeAIConfigStructToJson(ai.overwriteCalls[0]!.capabilities[0]!.defaults)).toEqual({
      temperature: 0.25, reasoning: { activation: 'adaptive', effort: 'model_default' },
    });
  });

  it('highlights only the active connector when two cloud candidates share the same model and label', async () => {
    const selection = makeCloudSelection('text.generate', 'gpt-4.1', 'GPT-4.1');
    selection.resource.cloud.connector.connectorRef = 'conn-secondary';
    selection.resource.cloud.target.connectorRef = 'conn-secondary';
    const ai = createRealValidatedAiConfigHost({
      chat: {
        revision: '1',
        capabilities: [createNimiCloudAIConfigCapabilityIntent({
          capabilityContract: 'text.generate',
          connectorRef: 'conn-secondary',
          target: selection.resource.cloud.target.target,
        })],
        effectiveSelections: [selection],
      },
    });
    const shell = mountChatPicker(ai.client, async (query) => {
      const result = await ai.client.aiConfig.listOptions(query);
      if (result.kind === 'cloud-connectors') {
        return { ...result, options: [...result.options, { ...result.options[0]!, connectorRef: 'conn-secondary', label: 'Secondary' }] };
      }
      if (query.kind === 'cloud-targets' && result.kind === 'cloud-targets') {
        return { ...result, options: [{ ...result.options[0]!, connectorRef: query.connectorRef }] };
      }
      return result;
    });
    const shadow = shell.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!.click();
    await vi.waitFor(() => expect(shadow.querySelectorAll('[data-candidate-id^="cloud:"]')).toHaveLength(2));
    const selected = shadow.querySelectorAll('[data-candidate-id][data-selected="true"]');
    expect(selected).toHaveLength(1);
    expect(selected[0]!.textContent).toContain('Secondary');
  });

  it('exposes all declared ai_slots directly inside the Nimi Center with inline slot switching and shows slot label on unset <nimi-model-pill>', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify({
      appId: 'app.demo.models',
      displayName: 'Studio',
      officialWebBaseUrl: 'https://nimi.ai',
      aiSlots: [
        { slotId: 'chat', capabilityContract: 'text.generate', label: 'Dialogue', allowedRoutes: ['local', 'cloud'] },
        { slotId: 'image', capabilityContract: 'image.generate', label: 'Illustration', allowedRoutes: ['cloud'] },
      ],
    });
    document.head.appendChild(script);

    const ai = createRealValidatedAiConfigHost({
      chat: {
        revision: '1',
        capabilities: [
          {
            capabilityContract: 'text.generate',
            requiredFeatures: [],
            route: { oneofKind: 'local', local: {} },
          },
        ],
        effectiveSelections: [makeLocalSelection('text.generate', 'Qwen3-8B Local', 'verified')],
      },
    });

    const shell = document.createElement('nimi-shell') as NimiShellCustomElement;
    shell.attachSession(createConnectedSession(ai.client), { autoStart: false });
    document.body.appendChild(shell);
    await shell.refreshSlots();

    // Optional unset <nimi-model-pill> displays slot label alongside Choose model (never ambiguous bare "Choose model")
    const unsetPill = document.createElement('nimi-model-pill') as NimiModelPillCustomElement;
    unsetPill.setAttribute('slot-id', 'image');
    document.body.appendChild(unsetPill);
    expect(unsetPill.shadowRoot!.querySelector('button.pill-trigger')?.textContent).toBe('Illustration · Choose model');

    // Click pure Nimi icon trigger -> opens Nimi Center showing both slots in 1 click!
    const dockTrigger = shell.shadowRoot!.querySelector('[data-shell-part="dock-trigger"]') as HTMLButtonElement;
    dockTrigger.click();
    await new Promise((r) => setTimeout(r, 15));

    const hub = shell.shadowRoot!.querySelector('[data-shell-part="center"]')!;
    expect(hub).not.toBeNull();
    expect(hub.textContent).toContain('Alice');
    expect(hub.textContent).toContain('Studio PC');
    expect(hub.textContent).toContain('Dialogue');
    expect(hub.textContent).toContain('Qwen3-8B Local');
    expect(hub.textContent).toContain('Illustration');
    for (const term of FORBIDDEN_PRIMARY_UI_JARGON) {
      expect(hub.textContent ?? '').not.toMatch(new RegExp(`\\b${term}\\b`, 'i'));
    }

    // Click Illustration slot row -> enters inline slot picker inside the Hub and commits model via real SDK
    const imageRow = hub.querySelector('.slot-tab[data-slot-id="image"]') as HTMLButtonElement;
    imageRow.click();
    await new Promise((r) => setTimeout(r, 25));

    const cloudCard = shell.shadowRoot!.querySelector('[data-candidate-id="cloud:conn-openai:gpt-4.1"]') as HTMLButtonElement;
    expect(cloudCard).not.toBeNull();
    cloudCard.click();
    await new Promise((r) => setTimeout(r, 25));

    expect(shell.getSlotState('image')?.modelName).toBe('GPT-4.1');
    expect(ai.overwriteCalls.at(-1)?.slotId).toBe('image');

    hub.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(shell.shadowRoot!.querySelector('dialog')).toBeNull();
  });
});

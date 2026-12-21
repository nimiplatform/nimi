import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { NimiAIConfigCloudTargetOption } from '@nimiplatform/sdk/ai';
import { createNimiError } from '@nimiplatform/sdk/types';
import {
  formatNimiErrorTechnicalDetail,
  formatNimiExecutionDiagnosticSummary,
} from '../src/shell/renderer/features/runtime-config/runtime-config-error-diagnostic.js';
import type { RuntimeSetupRunnerPorts } from '../src/shell/renderer/features/runtime-config/runtime-setup-task-runner.js';
import {
  createRuntimeSetupTaskStore,
  useRuntimeSetupTasks,
} from '../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js';
import type { RuntimeConfigConnectorSdkService } from '../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-service.js';

async function withDom<T>(run: (dom: JSDOM, rootEl: HTMLElement) => Promise<T>): Promise<T> {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false;
  dom.window.HTMLElement.prototype.setPointerCapture = () => {};
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {};
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  const values: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: ResizeObserverStub,
    getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of Object.getOwnPropertyNames(dom.window)) {
    if (/^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in values)) {
      values[name] = (dom.window as unknown as Record<string, unknown>)[name];
    }
  }
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try {
    return await run(dom, dom.window.document.getElementById('root')!);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('RuntimeSetupTaskCloudPanel: official wire dialect collapsed by default, openai_compatible expanded, explicit live refresh, direct custom model, and optional contextWindowTokens', async () => {
  await withDom(async (dom, rootEl) => {
    const { createRoot } = await import('react-dom/client');
    const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
    const { RuntimeSetupTaskCloudPanel } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-cloud.js');
    const i18n = createInstance();
    await i18n.init({
      lng: 'en',
      resources: {
        en: {
          translation: {
            runtimeConfig: {
              setupTask: { cloud: { ignoredFields: 'Ignored fields: {{fields}}' } },
              cloudWorkspace: {
                sourceCatalog: 'Catalog',
                sourceDiscovered: 'Live',
                sourceDirect: 'Custom',
                contextWindow: 'Context {{count}} tokens',
              },
            },
          },
        },
      },
    });
    const { createSetupAccountStore, setupAccount } = await import('./helpers/setup-task-account.js');
    const store = createRuntimeSetupTaskStore({ storage: null, accountStore: createSetupAccountStore(setupAccount('acct-1')) });
    const task = store.createTask({
      capabilityContract: 'text.generate',
      source: { kind: 'app', ownerAppId: 'nimi.desktop', accountId: 'acct-1' },
    });
    store.updateTask(task.taskId, () => ({ draft: { route: 'cloud' } }));

    let liveRefreshCalls = 0;
    const savedIntents: unknown[] = [];
    const catalogTargets: NimiAIConfigCloudTargetOption[] = [
      {
        connectorRef: 'conn-openai',
        label: 'GPT-5.4',
        capabilityContract: 'text.generate',
        supportedFeatures: [],
        state: 'ready',
        reasons: [],
        target: {
          provider: 'openai',
          modelId: 'gpt-5.4',
          wireDialect: 'openai.responses',
          targetSource: 'catalog',
        },
        capabilityProfile: {
          wireDialect: 'openai.responses',
          inputRoles: [],
          silentIgnoreFields: ['temperature', 'top_p'],
          contextWindowTokens: 200000,
        },
      },
      {
        connectorRef: 'conn-openai',
        label: 'Second Snapshot Model',
        capabilityContract: 'text.generate',
        supportedFeatures: [],
        state: 'ready',
        reasons: [],
        target: {
          provider: 'openai',
          modelId: 'second-model',
          wireDialect: 'openai.chat_completions',
          targetSource: 'discovered',
        },
      },
    ];
    const ports: RuntimeSetupRunnerPorts = {
      aiConfigForSource: () => ({
        get: async () => ({ revision: '1', config: { capabilities: [] }, effectiveSelections: [] }),
        overwrite: async (input) => {
          savedIntents.push(input);
          return { outcome: 'committed', revision: '2', config: { capabilities: [...input.capabilities] }, effectiveSelections: [] };
        },
        listOptions: async (query) => {
          if (query.kind === 'cloud-connectors') {
            return {
              kind: 'cloud-connectors',
              truncated: false,
              options: [
                { connectorRef: 'conn-openai', label: 'OpenAI', provider: 'openai', state: 'ready', reasons: [], supportsLiveDiscovery: true },
                { connectorRef: 'conn-compat', label: 'Custom Endpoint', provider: 'openai_compatible', state: 'ready', reasons: [], supportsLiveDiscovery: true },
                { connectorRef: 'conn-nolive', label: 'Static Catalog Provider', provider: 'bedrock', state: 'ready', reasons: [], supportsLiveDiscovery: false },
              ],
            };
          }
          if (query.kind === 'cloud-targets') {
            if (query.refreshLive) {
              const { connectorRef, capabilityContract } = query;
              liveRefreshCalls += 1;
              return { kind: query.kind, truncated: false, options: [...catalogTargets, {
                connectorRef,
                label: 'Live Discovered Model',
                capabilityContract,
                supportedFeatures: [],
                state: 'ready',
                reasons: [],
                target: {
                  provider: connectorRef === 'conn-openai' ? 'openai' : 'openai_compatible',
                  modelId: 'live-model-v2',
                  wireDialect: 'openai.chat_completions',
                  targetSource: 'discovered',
                },
              }] };
            }
            return {
              kind: 'cloud-targets',
              truncated: false,
              options: query.connectorRef === 'conn-openai' ? catalogTargets : [],
            };
          }
          return { kind: 'local-loadouts', truncated: false, options: [] };
        },
      }),
      account: { current: async () => setupAccount('acct-1') },
      now: () => '2026-12-05T00:00:00Z',
    } as unknown as RuntimeSetupRunnerPorts;

    function Panel({ disabled }: { disabled: boolean }) {
      const snapshot = useRuntimeSetupTasks(store);
      return <RuntimeSetupTaskCloudPanel disabled={disabled} task={snapshot.tasks[0]!} store={store} ports={ports} onBusyChange={() => {}} />;
    }

    const root = createRoot(rootEl);
    const render = (disabled: boolean) => act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <DesktopMotionProvider>
            <Panel disabled={disabled} />
          </DesktopMotionProvider>
        </I18nextProvider>,
      );
    });
    try {
      await render(false);

      assert.equal(liveRefreshCalls, 0, 'passive open never triggers LIVE discovery');

      await act(async () => {
        dom.window.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-connector:conn-openai"] input')!.click();
      });

      const body = dom.window.document.body.textContent ?? '';
      assert.doesNotMatch(body, /verified|verification/i);
      assert.match(body, /Second Snapshot Model/);
      assert.match(body, /Context 200000 tokens/);
      assert.doesNotMatch(body, /32768/, 'never fabricate 32768 for models without contextWindowTokens');
      const select = async (name: string) => act(async () => {
        dom.window.document.querySelector<HTMLInputElement>(`[data-testid="runtime-setup-cloud-target:${name}"] input`)!.click();
      });
      await select('GPT-5.4');
      assert.match(rootEl.textContent ?? '', /Ignored fields: temperature, top_p/);
      await select('Second Snapshot Model');
      assert.equal(rootEl.querySelector('[data-testid="runtime-setup-cloud-ignored-fields"]'), null);
      assert.equal(savedIntents.length, 0);

      const officialDetails = dom.window.document.querySelector<HTMLDetailsElement>('[data-testid="runtime-setup-cloud-wire-dialect-advanced"]')!;
      assert.equal(officialDetails.open, false, 'official connector collapses Wire Dialect advanced options by default');

      assert.equal(liveRefreshCalls, 0);
      await act(async () => {
        dom.window.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-refresh-live"]')!.click();
      });
      assert.equal(liveRefreshCalls, 1, 'explicit click triggers LIVE refresh');
      assert.match(dom.window.document.body.textContent ?? '', /Live Discovered Model/);

      // Non-discovery provider never renders the live refresh button.
      await act(async () => {
        dom.window.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-connector:conn-nolive"] input')!.click();
      });
      assert.equal(dom.window.document.querySelector('[data-testid="runtime-setup-cloud-refresh-live"]'), null);

      await act(async () => {
        dom.window.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-connector:conn-compat"] input')!.click();
      });
      const compatDetails = dom.window.document.querySelector<HTMLDetailsElement>('[data-testid="runtime-setup-cloud-wire-dialect-advanced"]')!;
      assert.equal(compatDetails.open, true, 'openai_compatible connector expands Wire Dialect advanced options by default');

      const customInput = dom.window.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-custom-model-id"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(customInput, 'my-custom-vllm-model');
        customInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await act(async () => {
        dom.window.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-custom-apply"]')!.click();
      });
      await render(true);
      const save = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-save"]')!;
      assert.ok(save.matches(':disabled'));
      await act(async () => save.click());
      assert.equal(savedIntents.length, 0, 'a ready selection cannot be committed after switching to read-only');
      await render(false);
      await act(async () => {
        dom.window.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-save"]')!.click();
      });
      assert.equal(savedIntents.length, 1);
      const committed = savedIntents[0] as { capabilities: { route: { oneofKind: string; cloud?: { target?: { modelId: string; targetSource: number } } } }[] };
      assert.equal(committed.capabilities[0]?.route.oneofKind, 'cloud');
      assert.equal(committed.capabilities[0]?.route.cloud?.target?.modelId, 'my-custom-vllm-model');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('CloudSVGAuthor uses passive snapshot descriptors and saves providerModelId + wireDialect without remoteModelCatalogId', async () => {
  await withDom(async (dom, rootEl) => {
    const { createRoot } = await import('react-dom/client');
    const { RuntimeConfigConnectorSdkProvider } = await import('../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-context.js');
    const { normalizeConnectorDraft } = await import('../src/shell/renderer/features/runtime-config/runtime-config-state-types.js');
    const { CloudSVGAuthor } = await import('../src/shell/renderer/features/runtime-config/runtime-config-svg-author.js');
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: {} } } });

    const listCalls: unknown[] = [];
    const updateCalls: unknown[] = [];
    const savedConnector = normalizeConnectorDraft({
      id: 'conn-svg',
      provider: 'openai',
      hasCredential: true,
      svgAuthor: { providerModelId: 'gpt-5.4', wireDialect: 'openai.responses' },
    });
    const service = {
      sdkListConnectorModelDescriptors: async (_id: string, options?: unknown) => {
        listCalls.push(options);
        return [{
          modelLabel: 'GPT-5.4',
          provider: 'openai',
          providerModelId: 'gpt-5.4',
          capabilities: ['text.generate'],
          defaultWireDialectByCapability: { 'text.generate': 'openai.responses' },
          selectableDialects: [],
        }];
      },
      sdkUpdateConnector: async (input: unknown) => {
        updateCalls.push(input);
        return savedConnector;
      },
    } as unknown as RuntimeConfigConnectorSdkService;

    const root = createRoot(rootEl);
    try {
      await act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <RuntimeConfigConnectorSdkProvider service={service}>
              <CloudSVGAuthor
                connector={normalizeConnectorDraft({
                  id: 'conn-svg',
                  provider: 'openai',
                  hasCredential: true,
                  svgAuthor: { providerModelId: 'gpt-5.4', wireDialect: 'openai.responses' },
                })}
                disabled={false}
                onSaved={() => {}}
                t={i18n.t.bind(i18n)}
              />
            </RuntimeConfigConnectorSdkProvider>
          </I18nextProvider>,
        );
      });

      const configureBtn = [...dom.window.document.querySelectorAll<HTMLButtonElement>('button')].find((btn) => btn.textContent === 'runtimeConfig.svgAuthor.configure')!;
      await act(async () => configureBtn.click());
      assert.deepEqual(listCalls, [{ mode: 'snapshot' }]);

      const saveBtn = [...dom.window.document.querySelectorAll<HTMLButtonElement>('button')].find((btn) => btn.textContent === 'runtimeConfig.svgAuthor.save')!;
      await act(async () => saveBtn.click());
      assert.deepEqual(updateCalls, [{
        connectorId: 'conn-svg',
        svgAuthor: {
          change: {
            oneofKind: 'author',
            author: { providerModelId: 'gpt-5.4', wireDialect: 'openai.responses' },
          },
        },
      }]);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('NimiError.diagnostic formats cleanly into technical detail and RuntimeSetupFailureMessage', async () => {
  const err = createNimiError({
    message: 'Upstream request failed',
    reasonCode: 'AI_PROVIDER_UNAVAILABLE',
    source: 'runtime',
    diagnostic: {
      layer: 'upstream_or_engine',
      dialect: 'openai.responses',
      field: 'reasoning.effort',
      upstreamStatus: 400,
      upstreamCode: 'unsupported_parameter',
      upstreamMessage: 'reasoning.effort is not supported for this model',
      retryable: false,
    },
  });
  const detail = formatNimiErrorTechnicalDetail(err);
  assert.match(detail, /layer=upstream_or_engine/);
  assert.match(detail, /dialect=openai\.responses/);
  assert.match(detail, /field=reasoning\.effort/);
  assert.match(detail, /status=400/);
  assert.match(detail, /code=unsupported_parameter/);
  assert.match(detail, /upstream=reasoning\.effort is not supported/);

  const redacted = formatNimiExecutionDiagnosticSummary(err.diagnostic, { includeUpstreamMessage: false });
  assert.match(redacted, /dialect=openai\.responses/);
  assert.doesNotMatch(redacted, /is not supported/);

  await withDom(async (dom, rootEl) => {
    const { createRoot } = await import('react-dom/client');
    const { RuntimeSetupFailureMessage } = await import('../src/shell/renderer/features/runtime-config/runtime-setup-failure-message.js');
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: {} } } });
    const root = createRoot(rootEl);
    try {
      await act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <RuntimeSetupFailureMessage
              failure={{
                message: 'Upstream request failed',
                reasonCode: 'AI_PROVIDER_UNAVAILABLE',
                diagnostic: err.diagnostic,
              }}
            />
          </I18nextProvider>,
        );
      });
      const text = dom.window.document.body.textContent ?? '';
      assert.match(text, /Upstream request failed/);
      assert.match(text, /dialect=openai\.responses/);
      assert.match(text, /status=400/);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('CloudSVGAuthor supports explicit live refresh, direct custom providerModelId, wireDialect override, nimillm expansion, and controlled details toggle', async () => {
  await withDom(async (dom, rootEl) => {
    const { createRoot } = await import('react-dom/client');
    const { RuntimeConfigConnectorSdkProvider } = await import('../src/shell/renderer/features/runtime-config/runtime-config-connector-sdk-context.js');
    const { normalizeConnectorDraft } = await import('../src/shell/renderer/features/runtime-config/runtime-config-state-types.js');
    const { CloudSVGAuthor } = await import('../src/shell/renderer/features/runtime-config/runtime-config-svg-author.js');
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: {} } } });

    const listCalls: unknown[] = [];
    const updateCalls: unknown[] = [];
    const savedConnector = normalizeConnectorDraft({
      id: 'conn-compat-svg',
      provider: 'openai_compatible',
      hasCredential: true,
      svgAuthor: { providerModelId: 'day0-svg-model', wireDialect: 'openai.chat_completions' },
    });
    const service = {
      sdkListConnectorModelDescriptors: async (_id: string, options?: unknown) => {
        listCalls.push(options);
        if ((options as { mode?: string })?.mode === 'live') {
          return [{
            modelLabel: 'Discovered SVG Model',
            provider: 'openai_compatible',
            providerModelId: 'live-svg-model',
            capabilities: ['text.generate'],
            defaultWireDialectByCapability: { 'text.generate': 'openai.chat_completions' },
            selectableDialects: [{
              capabilityContract: 'text.generate',
              wireDialects: ['openai.chat_completions', 'openai.responses'],
            }],
          }];
        }
        return [];
      },
      sdkUpdateConnector: async (input: unknown) => {
        updateCalls.push(input);
        return savedConnector;
      },
    } as unknown as RuntimeConfigConnectorSdkService;

    const root = createRoot(rootEl);
    try {
      await act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <RuntimeConfigConnectorSdkProvider service={service}>
              <CloudSVGAuthor
                connector={normalizeConnectorDraft({
                  id: 'conn-compat-svg',
                  provider: 'openai_compatible',
                  hasCredential: true,
                })}
                disabled={false}
                onSaved={() => {}}
                t={i18n.t.bind(i18n)}
              />
            </RuntimeConfigConnectorSdkProvider>
          </I18nextProvider>,
        );
      });

      const configureBtn = [...dom.window.document.querySelectorAll<HTMLButtonElement>('button')]
        .find((btn) => btn.textContent === 'runtimeConfig.svgAuthor.configure')!;
      await act(async () => configureBtn.click());
      assert.deepEqual(listCalls, [{ mode: 'snapshot' }]);
      const details = dom.window.document.querySelector<HTMLDetailsElement>('[data-testid="cloud-svg-author-wire-dialect-advanced"]')!;
      assert.equal(details.open, true, 'openai_compatible expands wire dialect options by default');

      const refreshBtn = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="cloud-svg-author-refresh-live"]')!;
      await act(async () => refreshBtn.click());
      assert.deepEqual(listCalls, [{ mode: 'snapshot' }, { mode: 'live', forceRefresh: true }]);

      const modelInput = dom.window.document.querySelector<HTMLInputElement>('[data-testid="cloud-svg-author-model-id"]')!;
      const dialectInput = dom.window.document.querySelector<HTMLInputElement>('[data-testid="cloud-svg-author-wire-dialect"]')!;
      const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setVal.call(modelInput, 'day0-svg-model');
        modelInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        setVal.call(dialectInput, 'openai.chat_completions');
        dialectInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      const saveBtn = [...dom.window.document.querySelectorAll<HTMLButtonElement>('button')]
        .find((btn) => btn.textContent === 'runtimeConfig.svgAuthor.save')!;
      await act(async () => saveBtn.click());
      assert.deepEqual(updateCalls, [{
        connectorId: 'conn-compat-svg',
        svgAuthor: {
          change: {
            oneofKind: 'author',
            author: { providerModelId: 'day0-svg-model', wireDialect: 'openai.chat_completions' },
          },
        },
      }]);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('RuntimeConfigLoadoutCapabilityProfile displays full capability profile details without fabricating context windows', async () => {
  await withDom(async (dom, rootEl) => {
    const { createRoot } = await import('react-dom/client');
    const { RuntimeConfigLoadoutCapabilityProfile } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-loadouts.js');
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: {} } } });
    const root = createRoot(rootEl);
    try {
      await act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <RuntimeConfigLoadoutCapabilityProfile
              loadout={{
                loadoutId: 'loadout-speech-1',
                implementation: { implementationId: 'local.whisper', driverId: 'audiocpp', driverDialect: 'audiocpp.asr' },
                configuredFeatures: ['local_only'],
                implementationSupportedFeatures: ['local_only'],
              }}
              verificationState="verified"
              capabilityProfile={{
                wireDialect: 'audiocpp.asr',
                inputRoles: [
                  { role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, carrierMode: 'artifact_only', acceptedMimeTypes: ['audio/wav'] },
                ],
                silentIgnoreFields: [],
                detail: {
                  oneofKind: 'speech',
                  speech: {
                    supportedAudioFormats: ['wav', 'mp3'],
                    supportedLanguages: ['en', 'zh'],
                    supportsNativeStreaming: false,
                    supportsLanguageSelection: true,
                    supportsTimestamps: true,
                    supportsDiarization: true,
                    supportsVoiceCloning: false,
                    supportsSemitoneShift: false,
                    supportsRange: false,
                    supportedVoiceRefKinds: [],
                  },
                },
              }}
            />
          </I18nextProvider>,
        );
      });
      const card = dom.window.document.querySelector('[data-testid="loadout-capability-profile:loadout-speech-1"]');
      assert.ok(card);
      const text = card.textContent ?? '';
      assert.match(text, /audiocpp\.asr/);
      assert.match(text, /source:audio/);
      assert.match(text, /timestamps/);
      assert.match(text, /diarization/);
      assert.doesNotMatch(text, /32768/);
    } finally {
      await act(async () => root.unmount());
    }
  });
});

test('P1-C06 setup cloud panel: discards stale live refresh responses after switching connectors and scopes wire dialects to selectedConnector.selectableDialects', async () => {
  await withDom(async (dom, rootEl) => {
    const { createRoot } = await import('react-dom/client');
    const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
    const { RuntimeSetupTaskCloudPanel } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-cloud.js');
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: {} } } });
    const { createSetupAccountStore, setupAccount } = await import('./helpers/setup-task-account.js');
    const store = createRuntimeSetupTaskStore({ storage: null, accountStore: createSetupAccountStore(setupAccount('acct-1')) });
    const task = store.createTask({
      capabilityContract: 'text.generate',
      source: { kind: 'app', ownerAppId: 'nimi.desktop', accountId: 'acct-1' },
    });
    store.updateTask(task.taskId, () => ({ draft: { route: 'cloud' } }));

    let resolveConnALive!: (rows: readonly NimiAIConfigCloudTargetOption[]) => void;
    const savedIntents: unknown[] = [];
    const ports: RuntimeSetupRunnerPorts = {
      aiConfigForSource: () => ({
        get: async () => ({ revision: '1', config: { capabilities: [] }, effectiveSelections: [] }),
        overwrite: async (input) => {
          savedIntents.push(input);
          return { outcome: 'committed', revision: '2', config: { capabilities: [...input.capabilities] }, effectiveSelections: [] };
        },
        listOptions: async (query) => {
          if (query.kind === 'cloud-connectors') {
            return {
              kind: 'cloud-connectors',
              truncated: false,
              options: [
                {
                  connectorRef: 'conn-a',
                  label: 'Connector A',
                  provider: 'openai',
                  state: 'ready',
                  reasons: [],
                  supportsLiveDiscovery: true,
                  selectableDialects: ['openai.responses'],
                },
                {
                  connectorRef: 'conn-b',
                  label: 'Connector B',
                  provider: 'nimillm',
                  state: 'ready',
                  reasons: [],
                  supportsLiveDiscovery: true,
                  selectableDialects: ['anthropic.messages'],
                },
              ],
            };
          }
          if (query.kind === 'cloud-targets') {
            if (query.refreshLive) {
              const { connectorRef, capabilityContract } = query;
              if (connectorRef === 'conn-a') {
                return new Promise((resolve) => {
                  resolveConnALive = (options) => resolve({ kind: query.kind, truncated: false, options });
                });
              }
              return { kind: query.kind, truncated: false, options: [{
                connectorRef,
                label: 'Connector B Live Model',
                capabilityContract,
                supportedFeatures: [],
                state: 'ready',
                reasons: [],
                target: {
                  provider: 'nimillm',
                  modelId: 'claude-live-b',
                  wireDialect: 'anthropic.messages',
                  targetSource: 'discovered',
                },
              }] };
            }
            return { kind: 'cloud-targets', truncated: false, options: [] };
          }
          return { kind: 'local-loadouts', truncated: false, options: [] };
        },
      }),
      account: { current: async () => setupAccount('acct-1') },
      now: () => '2026-12-06T00:00:00Z',
    } as unknown as RuntimeSetupRunnerPorts;

    function Panel() {
      const snapshot = useRuntimeSetupTasks(store);
      return <RuntimeSetupTaskCloudPanel task={snapshot.tasks[0]!} store={store} ports={ports} onBusyChange={() => {}} />;
    }

    const root = createRoot(rootEl);
    try {
      await act(async () => {
        root.render(
          <I18nextProvider i18n={i18n}>
            <DesktopMotionProvider>
              <Panel />
            </DesktopMotionProvider>
          </I18nextProvider>,
        );
      });

      // 1. Select Connector A and start a live refresh that remains in flight.
      await act(async () => {
        dom.window.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-connector:conn-a"] input')!.click();
      });
      await act(async () => {
        dom.window.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-refresh-live"]')!.click();
      });

      // 2. Switch to Connector B while Connector A's live refresh is still pending.
      await act(async () => {
        dom.window.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-connector:conn-b"] input')!.click();
      });

      // nimillm connector expands Wire Dialect options by default.
      const details = dom.window.document.querySelector<HTMLDetailsElement>('[data-testid="runtime-setup-cloud-wire-dialect-advanced"]')!;
      assert.equal(details.open, true);

      // 3. Resolve Connector A's stale refresh AFTER switching to Connector B.
      await act(async () => {
        resolveConnALive([{
          connectorRef: 'conn-a',
          label: 'Stale Connector A Model',
          capabilityContract: 'text.generate',
          supportedFeatures: [],
          state: 'ready',
          reasons: [],
          target: {
            provider: 'openai',
            modelId: 'stale-a-model',
            wireDialect: 'openai.responses',
            targetSource: 'discovered',
          },
        }]);
      });

      // Stale Connector A target MUST NOT appear under Connector B.
      assert.doesNotMatch(dom.window.document.body.textContent ?? '', /Stale Connector A Model/);
      const refreshButton = dom.window.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-refresh-live"]')!;
      assert.equal(refreshButton.disabled, false, 'switching connectors clears previous liveRefreshBusy');

      // 4. Verify Wire Dialect choices come from selectedConnector.selectableDialects only.
      const dialectTrigger = dom.window.document.querySelector<HTMLButtonElement>('[aria-label="Wire Dialect"]')!;
      await act(async () => { dialectTrigger.click(); });
      const listboxId = dialectTrigger.getAttribute('aria-controls');
      const listbox = listboxId ? dom.window.document.getElementById(listboxId) : null;
      assert.ok(listbox);
      const optionLabels = Array.from(listbox.querySelectorAll('[role="option"]')).map((node) => node.textContent?.trim() ?? '');
      assert.deepEqual(optionLabels, ['Capability default', 'anthropic.messages']);
      assert.ok(!optionLabels.includes('openai.chat_completions'));
      assert.ok(!optionLabels.includes('gemini.generate_content'));

      // 5. Refresh live on Connector B and save.
      await act(async () => { refreshButton.click(); });
      assert.match(dom.window.document.body.textContent ?? '', /Connector B Live Model/);
      await act(async () => {
        dom.window.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-target:Connector B Live Model"] input')!.click();
      });
      await act(async () => {
        dom.window.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-save"]')!.click();
      });
      assert.equal(savedIntents.length, 1);
      const committed = savedIntents[0] as { capabilities: { route: { oneofKind: string; cloud?: { connectorRef?: string; target?: { modelId: string } } } }[] };
      assert.equal(committed.capabilities[0]?.route.cloud?.connectorRef, 'conn-b');
      assert.equal(committed.capabilities[0]?.route.cloud?.target?.modelId, 'claude-live-b');
    } finally {
      await act(async () => root.unmount());
    }
  });
});

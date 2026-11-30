import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import {
  ExternalComfyValueType,
  ExternalExecutorAdapterKind,
  ExternalExecutorAuthKind,
  ExternalExecutorLocality,
  ExternalExecutorStatus,
  ReasonCode,
  type CreateExternalExecutorRequest,
  type DiscoverExternalTargetsResponse,
  type ExternalExecutor,
  type ExternalTarget,
  type SaveExternalTargetRequest,
  type TestExternalExecutorResponse,
  type UpdateExternalExecutorRequest,
} from '@nimiplatform/sdk/runtime/wire-types';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { RuntimeConfigPanelControllerModel } from '../src/shell/renderer/features/runtime-config/runtime-config-panel-types.js';
import enRuntimeConfig from '../src/shell/renderer/locales/en/46-runtimeConfig.json' with { type: 'json' };
import enCommon from '../src/shell/renderer/locales/en/04-Common.json' with { type: 'json' };

async function withExternalExecutorsPage(
  mockExternalExecutors: Record<string, unknown>,
  run: (ui: {
    document: Document;
    settle(): Promise<void>;
    click(selector: string): Promise<void>;
  }) => Promise<void>,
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
  const values: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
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
    if (/^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in values)) {
      values[name] = (dom.window as unknown as Record<string, unknown>)[name];
    }
  }
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
  const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { DesktopI18nResourceProvider } = await import('../src/shell/renderer/i18n/i18n-context.js');
  const { DesktopMotionProvider } = await import('../src/shell/renderer/ui/motion/desktop-motion-context.js');
  const { ExternalExecutorsPage } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-external-executors.js');
  const { homeRuntimeDestination } = await import('../src/shell/renderer/app-shell/providers/home-navigation.js');

  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createAppStore({ initialChatThinkingPreference: 'off', persistChatThinkingPreference() {} });
  store.navigation.reset(homeRuntimeDestination('externalExecutors'));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const i18n = createInstance();
  await i18n.init({
    lng: 'en',
    interpolation: { escapeValue: false },
    resources: {
      en: {
        translation: {
          Common: enCommon,
          runtimeConfig: enRuntimeConfig,
        },
      },
    },
  });
  const bindings = {
    sdk: {
      accountProduct: () => ({
        externalExecutors: mockExternalExecutors,
      }),
    },
    app: { commands: {} },
  } as unknown as DesktopCanonicalRendererBindings;
  const model = {
    runtimeWritesDisabled: false,
  } as unknown as RuntimeConfigPanelControllerModel;

  const settle = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <AppStoreProvider store={store}>
            <DesktopI18nResourceProvider resource={{ instance: i18n } as never}>
              <I18nextProvider i18n={i18n}>
                <DesktopMotionProvider>
                  <DesktopRendererBindingProvider bindings={bindings}>
                    <ExternalExecutorsPage model={model} />
                  </DesktopRendererBindingProvider>
                </DesktopMotionProvider>
              </I18nextProvider>
            </DesktopI18nResourceProvider>
          </AppStoreProvider>
        </QueryClientProvider>,
      );
    });
    await settle();

    await run({
      document: dom.window.document,
      settle,
      click: async (selector: string) => {
        const element = dom.window.document.querySelector(selector) as HTMLElement | null;
        assert.ok(element, `Expected element matching ${selector}`);
        await act(async () => {
          element.click();
        });
        await settle();
      },
    });
  } finally {
    await act(async () => {
      root.unmount();
    });
    // Flush macrotasks (e.g. Radix FocusScope close-autofocus timers) before tearing down JSDOM globals.
    await new Promise((resolve) => setTimeout(resolve, 25));
    client.clear();
    store.navigation.dispose();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('ExternalExecutorsPage displays honest privacy notice, supports test/toggle, ComfyUI targets, and Ollama capability intersection', async () => {
  const comfyExecutor: ExternalExecutor = {
    executorId: 'ext-comfy-1',
    displayName: 'Studio ComfyUI',
    adapterKind: ExternalExecutorAdapterKind.COMFYUI_SERVER,
    locality: ExternalExecutorLocality.SAME_HOST,
    baseUrl: 'http://127.0.0.1:8188',
    authKind: ExternalExecutorAuthKind.NONE,
    hasCredential: false,
    status: ExternalExecutorStatus.ACTIVE,
    generation: '1',
  };
  const ollamaExecutor: ExternalExecutor = {
    executorId: 'ext-ollama-1',
    displayName: 'LAN Ollama Box',
    adapterKind: ExternalExecutorAdapterKind.OLLAMA,
    locality: ExternalExecutorLocality.LAN,
    baseUrl: 'http://192.168.1.40:11434',
    authKind: ExternalExecutorAuthKind.BEARER_TOKEN,
    hasCredential: true,
    status: ExternalExecutorStatus.ACTIVE,
    generation: '3',
  };
  const savedComfyTarget: ExternalTarget = {
    targetId: 'target-sdxl-1',
    executorId: 'ext-comfy-1',
    displayName: 'SDXL Img2Img Workflow',
    capabilityContract: 'image.generate',
    supportedFeatures: ['input.image'],
    contentSha256: 'a'.repeat(64),
    spec: {
      oneofKind: 'comfyWorkflow',
      comfyWorkflow: {
        apiPromptJson: JSON.stringify({
          '6': { class_type: 'CLIPTextEncode', inputs: { text: 'cat' } },
          '9': { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
        }),
        inputBindings: [
          { logicalField: 'prompt', nodeId: '6', inputKey: 'text', valueType: ExternalComfyValueType.STRING, required: true, randomizeWhenOmitted: false },
        ],
        outputBindings: [
          { outputSlot: 'result_image', nodeId: '9', outputKey: 'images', expectedMimeType: 'image/png', required: true },
        ],
        requiredNodeClasses: ['CLIPTextEncode', 'SaveImage'],
      },
    },
  };
  const discoveredOllama: DiscoverExternalTargetsResponse = {
    targets: [
      {
        targetId: 'qwen3:8b',
        executorId: 'ext-ollama-1',
        displayName: 'qwen3:8b',
        capabilityContract: 'text.generate',
        supportedFeatures: [],
        contentSha256: 'sha256:fedcba9876543210fedcba9876543210',
        spec: {
          oneofKind: 'ollamaModel',
          ollamaModel: {
            modelName: 'qwen3:8b',
            digest: 'sha256:fedcba9876543210fedcba9876543210',
            declaredCapabilities: ['completion', 'tools', 'thinking'],
            supportedCapabilities: ['text.generate'],
            contextLength: '32768',
            family: 'qwen3',
            parameterSize: '8B',
            quantizationLevel: 'Q4_K_M',
            sizeBytes: '5368709120',
          },
        },
      },
    ],
    warnings: [],
  };

  let testCalledFor = '';
  let lastUpdateRequest: UpdateExternalExecutorRequest | null = null;
  let discoverCalls = 0;

  await withExternalExecutorsPage({
    listExternalExecutors: async () => ({ executors: [comfyExecutor, ollamaExecutor], nextPageToken: '' }),
    listExternalTargets: async () => ({ targets: [savedComfyTarget], nextPageToken: '' }),
    testExternalExecutor: async (req: { executorId: string }): Promise<TestExternalExecutorResponse> => {
      testCalledFor = req.executorId;
      const health = {
        ok: true,
        reasonCode: ReasonCode.ACTION_EXECUTED,
        detail: 'ComfyUI reachable',
        serverVersion: 'v0.46.0',
        latencyMs: '18',
      };
      return { health, executor: { ...comfyExecutor, lastHealth: health } };
    },
    updateExternalExecutor: async (req: UpdateExternalExecutorRequest) => {
      lastUpdateRequest = req;
      return { executor: { ...comfyExecutor, status: req.status } };
    },
    discoverExternalTargets: async () => {
      discoverCalls += 1;
      return discoveredOllama;
    },
  }, async ({ document, click }) => {
    // V00.3: Persistent honest privacy notice must be visible without hover.
    const privacyNotice = document.querySelector('[data-testid="external-executors-privacy-notice"]');
    assert.ok(privacyNotice, 'privacy notice must render');
    assert.match(privacyNotice.textContent ?? '', /does not inherit Nimi's strict Local privacy promise/i);
    assert.match(privacyNotice.textContent ?? '', /billing/i);

    // ComfyUI executor selected initially, showing its saved target and destination reminder.
    const comfyTargetRow = document.querySelector('[data-testid="external-comfy-target:target-sdxl-1"]');
    assert.ok(comfyTargetRow, 'saved ComfyUI target must render');
    assert.match(comfyTargetRow.textContent ?? '', /SDXL Img2Img Workflow/);
    assert.match(comfyTargetRow.textContent ?? '', /input\.image/);

    // Test connection updates health card.
    await click('[data-testid="external-executor-test-button"]');
    assert.equal(testCalledFor, 'ext-comfy-1');
    const healthCard = document.querySelector('[data-testid="external-executor-health-card"]');
    assert.ok(healthCard);
    assert.match(healthCard.textContent ?? '', /v0\.46\.0/);
    assert.match(healthCard.textContent ?? '', /18 ms/);

    // Toggle Active -> Disabled uses updateMask ['status'].
    await click('[data-testid="external-executor-toggle-status-button"]');
    assert.ok(lastUpdateRequest);
    assert.equal(lastUpdateRequest.status, ExternalExecutorStatus.DISABLED);
    assert.deepEqual(lastUpdateRequest.updateMask?.paths, ['status']);

    // Switch to Ollama executor: auto-discovers models and renders digest + declared vs supported capabilities.
    await click('[data-testid="external-executor-row:ext-ollama-1"]');
    assert.ok(discoverCalls >= 1);
    const ollamaModel = document.querySelector('[data-testid="external-ollama-model:qwen3:8b"]');
    assert.ok(ollamaModel, 'discovered Ollama model must render');
    const modelText = ollamaModel.textContent ?? '';
    assert.match(modelText, /qwen3:8b/);
    assert.match(modelText, /fedcba987654/);
    assert.match(modelText, /text\.generate/);
    assert.match(modelText, /tools/);
    assert.match(modelText, /thinking/);

    // Destination notice clearly states LAN destination; bearer token is never shown in plaintext.
    const destinationNotice = document.querySelector('[data-testid="external-executor-destination-notice"]');
    assert.match(destinationNotice?.textContent ?? '', /http:\/\/192\.168\.1\.40:11434/);
    assert.match(document.body.textContent ?? '', /Token stored/);
  });
});

test('ExternalExecutorsPage supports registering an executor and importing a ComfyUI workflow_api.json with input.image', async () => {
  let createdRequest: CreateExternalExecutorRequest | null = null;
  let savedTargetRequest: SaveExternalTargetRequest | null = null;
  const createdExecutor: ExternalExecutor = {
    executorId: 'ext-new-1',
    displayName: 'Local ComfyUI',
    adapterKind: ExternalExecutorAdapterKind.COMFYUI_SERVER,
    locality: ExternalExecutorLocality.SAME_HOST,
    baseUrl: 'http://127.0.0.1:8188',
    authKind: ExternalExecutorAuthKind.NONE,
    hasCredential: false,
    status: ExternalExecutorStatus.ACTIVE,
    generation: '1',
  };

  await withExternalExecutorsPage({
    listExternalExecutors: async () => ({ executors: [], nextPageToken: '' }),
    listExternalTargets: async () => ({ targets: [], nextPageToken: '' }),
    createExternalExecutor: async (req: CreateExternalExecutorRequest) => {
      createdRequest = req;
      return { executor: createdExecutor };
    },
    saveExternalTarget: async (req: SaveExternalTargetRequest) => {
      savedTargetRequest = req;
      return {
        target: {
          targetId: 'target-imported-1',
          executorId: req.executorId,
          displayName: req.displayName,
          capabilityContract: req.capabilityContract,
          supportedFeatures: req.supportedFeatures,
          contentSha256: 'b'.repeat(64),
          spec: req.spec,
        },
      };
    },
  }, async ({ document, click, settle }) => {
    // Open Register Executor dialog and verify its V00.3 privacy notice and single-layer empty state.
    const emptyState = document.querySelector<HTMLElement>('.nimi-empty-state');
    assert.ok(emptyState, 'empty state should render directly when no executors exist');
    assert.equal(emptyState.parentElement?.closest('.desktop-recessed-well'), null, 'empty state must not be double-nested inside an outer card');
    await click('[data-testid="external-executors-empty-add-button"]');
    const formPrivacy = document.querySelector('[data-testid="external-executor-form-privacy-notice"]');
    assert.ok(formPrivacy, 'form dialog must show V00.3 destination & privacy notice');
    assert.match(formPrivacy.textContent ?? '', /http:\/\/127\.0\.0\.1:8188/);

    const nameInput = document.querySelector('[data-testid="external-executor-display-name-input"]') as HTMLInputElement | null;
    assert.ok(nameInput);
    const nativeInputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    assert.ok(nativeInputSetter);
    await act(async () => {
      nativeInputSetter.call(nameInput, 'Local ComfyUI');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    await click('[data-testid="external-executor-form-submit"]');

    assert.ok(createdRequest);
    assert.equal(createdRequest.displayName, 'Local ComfyUI');
    assert.equal(createdRequest.adapterKind, ExternalExecutorAdapterKind.COMFYUI_SERVER);
    assert.equal(createdRequest.locality, ExternalExecutorLocality.SAME_HOST);
    assert.equal(createdRequest.baseUrl, 'http://127.0.0.1:8188');

    // Open Import Workflow dialog, verify no double-nested EmptyState card, paste img2img workflow_api.json, verify auto-detection + input.image, and save.
    const comfySection = document.querySelector<HTMLElement>('[data-testid="external-comfy-targets-section"]');
    assert.ok(comfySection);
    assert.equal(comfySection.querySelector('.nimi-empty-state'), null, 'ComfyUI empty targets must not double-nest EmptyState inside the section card');
    await click('[data-testid="external-comfy-import-button"]');
    const targetNameInput = document.querySelector('[data-testid="external-comfy-display-name-input"]') as HTMLInputElement | null;
    const jsonTextarea = document.querySelector('[data-testid="external-comfy-json-textarea"]') as HTMLTextAreaElement | null;
    assert.ok(targetNameInput && jsonTextarea);
    const nativeTextareaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    assert.ok(nativeTextareaSetter);

    const img2imgJson = JSON.stringify({
      '1': { class_type: 'LoadImage', inputs: { image: 'ref.png' } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: 'portrait', clip: ['4', 1] } },
      '3': { class_type: 'KSampler', inputs: { seed: 42, positive: ['6', 0] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
    });

    await act(async () => {
      nativeInputSetter.call(targetNameInput, 'Ref Portrait Workflow');
      targetNameInput.dispatchEvent(new Event('input', { bubbles: true }));
      nativeTextareaSetter.call(jsonTextarea, img2imgJson);
      jsonTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();

    assert.ok(document.querySelector('[data-testid="external-comfy-parsed-summary"]'));
    assert.ok(document.querySelector('[data-testid="comfy-feature-input-image-badge"]'));

    await click('[data-testid="external-comfy-target-submit"]');
    assert.ok(savedTargetRequest);
    assert.equal(savedTargetRequest.executorId, 'ext-new-1');
    assert.equal(savedTargetRequest.displayName, 'Ref Portrait Workflow');
    assert.deepEqual(savedTargetRequest.supportedFeatures, ['input.image']);
    assert.equal(savedTargetRequest.spec.oneofKind, 'comfyWorkflow');
  });
});

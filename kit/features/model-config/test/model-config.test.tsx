import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNimiCloudAIConfigCapabilityIntent,
  createNimiExternalAIConfigCapabilityIntent,
  createNimiLocalAIConfigCapabilityIntent,
  runtimeAIConfigStructToJson,
  type NimiAIConfigEffectiveSelection,
  type NimiCapabilityAIConfigIntent,
} from '@nimiplatform/kit/core/sdk-contract';
import { CAPABILITY_DEFAULT_FIELDS } from '../src/capability-defaults.js';
import { ModelConfigAIConfigSurface } from '../src/components/model-config-ai-config-surface.js';
import type {
  ModelConfigCapabilitySection,
  ModelConfigAIConfigOwnerContext,
  ModelConfigListOptions,
  ModelConfigOverwrite,
} from '../src/types.js';
import {
  modelConfigCapabilityPosture,
  modelConfigMissingRequiredFeatures,
} from '../src/headless.js';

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

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderSurface(
  onOverwrite: ModelConfigOverwrite,
  onOpenMachineLoadout = vi.fn(),
  options: {
    readonly context?: ModelConfigAIConfigOwnerContext;
    readonly listOptions?: ModelConfigListOptions;
    readonly language?: string | null;
    readonly initialCapabilityContract?: string;
    readonly onOpenOwnerConfiguration?: () => void;
    readonly capabilityContracts?: readonly string[];
    readonly capabilitySections?: readonly ModelConfigCapabilitySection[];
    readonly allowedRoutes?: readonly ('local' | 'cloud' | 'external')[];
    readonly capabilities?: readonly NimiCapabilityAIConfigIntent[];
    readonly effectiveSelections?: readonly NimiAIConfigEffectiveSelection[] | null;
    readonly loading?: boolean;
    readonly loadError?: string | null;
    readonly capabilitiesUnavailable?: boolean;
    readonly showTitle?: boolean;
  } = {},
) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <ModelConfigAIConfigSurface
        context={options.context ?? { owner: 'app-ai-config', appId: 'test.app' }}
        capabilityContracts={options.capabilityContracts || ['text.generate']}
        capabilitySections={options.capabilitySections}
        allowedRoutes={options.allowedRoutes}
        initialCapabilityContract={options.initialCapabilityContract}
        capabilities={options.capabilitiesUnavailable ? undefined : options.capabilities || [{
          capabilityContract: 'text.generate',
          requiredFeatures: [],
          defaults: undefined,
          route: { oneofKind: 'local', local: {} },
        }]}
        revision="1"
        listOptions={options.listOptions || (async (query) => {
          if (query.kind === 'local-loadouts') return {
            kind: query.kind, options: [{
              loadoutRef: 'machine-text',
              label: 'Machine text model',
              capabilityContract: 'text.generate',
              implementation: { implementationId: 'local-text', driverId: 'local', driverDialect: 'test/local/v1' },
              state: 'ready' as const,
              implementationSupportedFeatures: [],
              configuredFeatures: [],
              reasons: [],
            }], truncated: false,
          };
          if (query.kind === 'cloud-connectors') return {
            kind: query.kind,
            options: [{ connectorRef: 'connector-test', label: 'Test account', provider: 'provider-test', state: 'ready' as const, reasons: [] }],
            truncated: false,
          };
          if (query.kind === 'preset-voices') return {
            kind: query.kind,
            options: [],
            truncated: false,
          };
          if (query.kind === 'external-executors') return {
            kind: query.kind,
            options: [],
            truncated: false,
          };
          if (query.kind === 'external-targets') return {
            kind: query.kind,
            options: [],
            truncated: false,
          };
          return {
            kind: query.kind,
            options: [{
              connectorRef: query.connectorRef, label: 'Cloud Model', capabilityContract: query.capabilityContract,
              target: { provider: 'provider-test', modelId: 'cloud-model', wireDialect: 'openai.responses', targetSource: 'catalog' as const },

              supportedFeatures: [], state: 'ready' as const, reasons: [],
            }],
            truncated: false,
          };
        })}
        language={options.language}
        effectiveSelections={options.effectiveSelections === null ? undefined : options.effectiveSelections || [{
          capabilityContract: 'text.generate',
          state: 'ready',
          resource: {
            oneofKind: 'local',
            local: {
              loadoutRef: 'machine-text',
              label: 'Machine text model',
              capabilityContract: 'text.generate',
              implementation: { implementationId: 'local-text', driverId: 'local', driverDialect: 'test/local/v1' },
              implementationSupportedFeatures: [],
              configuredFeatures: [],
              state: 'ready',
              reasons: [],
            },
          },
          reasons: [],
        }]}
        loading={options.loading}
        loadError={options.loadError}
        onOpenMachineLoadout={onOpenMachineLoadout}
        onOpenOwnerConfiguration={options.onOpenOwnerConfiguration}
        onOverwrite={onOverwrite}
        showTitle={options.showTitle}
      />,
    );
    await Promise.resolve();
  });
  return container;
}

function committedOverwrite() {
  return vi.fn(async (input: Parameters<ModelConfigOverwrite>[0]) => ({
    outcome: 'committed' as const,
    config: { capabilities: [...input.capabilities] },
    revision: '2',
  }));
}

async function setTemperature(node: HTMLElement, value: string): Promise<void> {
  const temperature = node.querySelector('[data-nimi-default-parameter="temperature"] input') as HTMLInputElement;
  expect(temperature).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(temperature, value);
    temperature.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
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

describe('public Model Config contract', () => {
  it('matches the Runtime defaults allowlist for every editable capability', () => {
    const paths = (capability: string): string[] => {
      const walk = (fields: typeof CAPABILITY_DEFAULT_FIELDS[string], prefix = ''): string[] => fields.flatMap((field) => {
        const path = prefix ? `${prefix}.${field.key}` : field.key;
        return field.kind === 'object' ? walk(field.fields || [], path) : [path];
      });
      return walk(CAPABILITY_DEFAULT_FIELDS[capability] || []);
    };

    expect(paths('text.generate')).toEqual([
      'temperature', 'topP', 'topK', 'maxTokens', 'presencePenalty',
      'frequencyPenalty', 'seed', 'stop', 'reasoning.activation', 'reasoning.effort',
    ]);
    expect(paths('image.generate')).toEqual([
      'negative_prompt', 'n', 'size', 'aspect_ratio', 'quality', 'style', 'seed',
      'background', 'output_format',
    ]);
    expect(paths('video.generate')).toEqual([
      'negative_prompt', 'options.resolution', 'options.ratio', 'options.durationSeconds',
      'options.frames', 'options.fps', 'options.seed', 'options.cameraFixed',
      'options.watermark', 'options.generateAudio', 'options.draft', 'options.serviceTier',
      'options.executionExpiresAfterSeconds', 'options.returnLastFrame',
    ]);
    expect(paths('audio.synthesize')).toEqual([
      'voiceId', 'language', 'audio_format', 'sample_rate_hz', 'speed', 'pitch', 'volume', 'emotion',
      'timing_mode', 'voice_render_hints.stability', 'voice_render_hints.similarity_boost',
      'voice_render_hints.style', 'voice_render_hints.use_speaker_boost', 'voice_render_hints.speed',
    ]);
    expect(paths('audio.transcribe')).toEqual([
      'mime_type', 'language', 'timestamps', 'diarization', 'speaker_count', 'prompt', 'response_format',
    ]);
    expect(CAPABILITY_DEFAULT_FIELDS['text.embed']).toBeUndefined();
    expect(CAPABILITY_DEFAULT_FIELDS['voice_workflow.voice_clone']).toBeUndefined();
    expect(CAPABILITY_DEFAULT_FIELDS['voice_workflow.voice_design']).toBeUndefined();
  });

  it('preserves the App preset when editing speech speed without exposing a raw voice field', async () => {
    const overwrite = committedOverwrite();
    const capabilityContract = 'audio.synthesize';
    const node = await renderSurface(overwrite, vi.fn(), {
      initialCapabilityContract: capabilityContract,
      capabilityContracts: [capabilityContract],
      capabilities: [createNimiLocalAIConfigCapabilityIntent({
        capabilityContract, defaults: { voiceId: 'Vivian', speed: 1 },
      })],
    });
    const save = node.querySelector('[data-testid="model-config-save:audio.synthesize"]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(node.querySelector('[data-nimi-default-parameter="voiceId"]')).toBeNull();
    const speed = node.querySelector('[data-nimi-default-parameter="speed"] input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(speed, '1.2');
      speed.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { save.click(); });
    expect(runtimeAIConfigStructToJson(overwrite.mock.calls[0]?.[0].capabilities[0]?.defaults))
      .toEqual({ voiceId: 'Vivian', speed: 1.2 });
  });

  it.each([
    'text.embed',
    'voice_workflow.voice_clone',
    'voice_workflow.voice_design',
  ])('does not render defaults for Runtime-rejected %s intents', async (capabilityContract) => {
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      capabilityContracts: [capabilityContract],
      capabilities: [createNimiLocalAIConfigCapabilityIntent({
        capabilityContract,
      })],
      initialCapabilityContract: capabilityContract,
    });

    expect(node.querySelector('[data-nimi-model-config-defaults]')).toBeNull();
    expect(node.textContent).not.toContain('Default parameters');
  });

  it('derives feature mismatch from the host-supplied bounded selection projection', () => {
    const selection: NimiAIConfigEffectiveSelection = {
      capabilityContract: 'text.generate',
      state: 'ready',
      resource: {
        oneofKind: 'local',
        local: {
          loadoutRef: 'text-local',
          label: 'Local text',
          capabilityContract: 'text.generate',
          implementation: { implementationId: 'text-local', driverId: 'local', driverDialect: 'test/local/v1' },
          implementationSupportedFeatures: ['json.output'],
          configuredFeatures: ['json.output'],
          state: 'ready',
          reasons: [],
        },
      },
      reasons: [],
    };
    const intent = {
      capabilityContract: 'text.generate',
      requiredFeatures: ['json.output', 'tool.use'],
      defaults: undefined,
      route: { oneofKind: 'local' as const, local: {} },
    };
    expect(modelConfigMissingRequiredFeatures(intent, selection)).toEqual(['tool.use']);
    expect(modelConfigCapabilityPosture(intent, selection)).toBe('local-feature-mismatch');
  });

  it('keeps a shared local intent configured when machine Loadouts are not observable', () => {
    const intent = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      requiredFeatures: [],
    });

    expect(modelConfigCapabilityPosture(intent, undefined)).toBe('local-configured');
    expect(modelConfigCapabilityPosture(intent, null)).toBe('local-configuration-unavailable');
  });

  it.each([
    ['missing', 'cloud-selection-missing'],
    ['blocked', 'cloud-configuration-blocked'],
    ['unavailable', 'cloud-configuration-unavailable'],
  ] as const)('projects an observed Cloud %s state without reporting it configured', (state, posture) => {
    const intent = createNimiCloudAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      connectorRef: 'connector-test',
      target: {
        provider: 'provider-test',
        modelId: 'cloud-model',
        wireDialect: 'openai.responses',
        targetSource: 'catalog',
      },
    });
    expect(modelConfigCapabilityPosture(intent, {
      capabilityContract: 'text.generate',
      state,
      resource: null,
      reasons: ['test-reason'],
    })).toBe(posture);
  });

  it('fails closed when a reloaded Cloud intent lacks exact targetSource or carries retired remoteModelCatalogId', () => {
    const incomplete = createNimiCloudAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      connectorRef: 'connector-test',
      target: {
        provider: 'provider-test',
        modelId: 'cloud-model',
        wireDialect: 'openai.responses',
        targetSource: 'catalog',
      },
    });
    if (incomplete.route.oneofKind !== 'cloud') throw new Error('expected Cloud intent fixture');
    (incomplete.route.cloud.target as unknown as Record<string, unknown>).targetSource = 0;
    expect(modelConfigCapabilityPosture(incomplete, null)).toBe('not-configured');
    (incomplete.route.cloud.target as unknown as Record<string, unknown>).targetSource = 1;
    (incomplete.route.cloud.target as unknown as Record<string, unknown>).remoteModelCatalogId = 'rmc-retired';
    expect(modelConfigCapabilityPosture(incomplete, null)).toBe('not-configured');
  });

  it('retains a changed model’s unsupported effort until the user resets it and preserves sampling defaults', async () => {
    const onOverwrite = committedOverwrite();
    const capabilityContract = 'text.generate';
    const intent = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract,
      defaults: { temperature: 0.65, top_p: 0.75, max_tokens: 128, reasoning: { activation: 'required', effort: 'xhigh' } },
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      initialCapabilityContract: capabilityContract,
      capabilities: [intent],
      effectiveSelections: [{
        capabilityContract, state: 'ready', reasons: [],
        capabilityProfile: {
          wireDialect: 'llama.openai_chat', inputRoles: [], silentIgnoreFields: [],
          detail: { oneofKind: 'text', text: {
            supportsStreaming: true, acceptedAttachmentMimes: [],
            reasoning: {
              followsModelDefault: true, supportsDisabled: true, supportsRequired: true, supportsAdaptive: true,
              supportsBudget: true, efforts: ['model-default'], presentations: ['hidden'],
            },
          } },
        },
        resource: { oneofKind: 'local', local: {
          loadoutRef: 'machine', label: 'Local', capabilityContract, implementationSupportedFeatures: [], configuredFeatures: [],
          implementation: { implementationId: 'local-text', driverId: 'local', driverDialect: 'test/local' },
          state: 'ready', reasons: [],
        } },
      }],
    });
    const field = node.querySelector('[data-nimi-default-parameter="reasoning"]')!;
    expect(field.textContent).toContain('Extra high');
    expect(field.textContent).toContain('can’t use the saved setting');
    expect(onOverwrite).not.toHaveBeenCalled();
    await selectField(node, 'Thinking effort', 'Model default');
    expect(field.textContent).not.toContain('can’t use');
    act(() => { node.querySelector<HTMLButtonElement>('[data-testid="model-config-save:text.generate"]')!.click(); });
    await flush();
    const saved = onOverwrite.mock.calls[0]?.[0].capabilities[0];
    expect(runtimeAIConfigStructToJson(saved?.defaults)).toEqual({ temperature: 0.65, topP: 0.75, maxTokens: 128 });
  });

  it.each([
    { agent: true, modes: ['continuous'], blocked: true },
    { agent: true, modes: ['owner_controlled', 'continuous'], blocked: false },
    { agent: true, modes: [], blocked: false },
    { agent: false, modes: ['continuous'], blocked: false },
  ])('checks turn control for shared partner calls only ($agent, $modes)', async ({ agent, modes, blocked }) => {
    const onOverwrite = committedOverwrite();
    const contract = 'realtime.interact';
    const node = await renderSurface(onOverwrite, vi.fn(), {
      context: agent ? { owner: 'shared-local-agent-ai-config' } : { owner: 'app-ai-config', appId: 'test.app' },
      capabilityContracts: [contract], initialCapabilityContract: contract, capabilities: [], effectiveSelections: [],
      allowedRoutes: ['cloud'],
      listOptions: async (query) => {
        if (query.kind === 'cloud-connectors') return {
          kind: query.kind, truncated: false, options: [{
            connectorRef: 'voice', label: 'Work account', provider: 'test', state: 'ready', reasons: [],
          }],
        };
        if (query.kind !== 'cloud-targets') throw new Error('Unexpected query');
        return {
          kind: query.kind, truncated: false, options: [{
            connectorRef: query.connectorRef, capabilityContract: contract, label: 'Test voice',
            target: { provider: 'test', modelId: 'voice-model', wireDialect: 'test.voice', targetSource: 'catalog' },
            supportedFeatures: [], state: 'ready', reasons: [],
            capabilityProfile: {
              wireDialect: 'test.voice', inputRoles: [], silentIgnoreFields: [],
              detail: { oneofKind: 'realtime', realtime: {
                supportedInteractionModes: modes, supportedInputCodecs: [], supportedOutputCodecs: [],
                supportedTurnDetections: [], supportsAudioOutput: true, supportsTextInput: true,
                supportsOwnerContextInput: true,
              } },
            },
          }],
        };
      },
    });
    act(() => node.querySelector<HTMLButtonElement>('[data-testid="model-config-model-trigger:realtime.interact"]')!.click());
    await flush();
    await selectField(document.body, 'Cloud Connector', 'Work account');
    act(() => document.body.querySelector<HTMLButtonElement>('[data-nimi-model-picker-source="cloud"]')!.click());
    await flush();
    const confirm = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Use selection');
    act(() => confirm!.click());
    await flush();
    const save = node.querySelector<HTMLButtonElement>('[data-testid="model-config-save:realtime.interact"]')!;
    expect(save.disabled).toBe(blocked);
    expect(node.textContent?.includes('continuous mode only')).toBe(blocked);
    act(() => save.click());
    await flush();
    expect(onOverwrite).toHaveBeenCalledTimes(blocked ? 0 : 1);
  });

  it('updates the active cloud profile after live refresh without saving or replacing the draft', async () => {
    const onOverwrite = committedOverwrite();
    const capabilityContract = 'text.generate';
    const connector = {
      connectorRef: 'conn-cloud', label: 'Cloud', provider: 'anthropic',
      state: 'ready' as const, reasons: [], supportsLiveDiscovery: true,
    };
    const target = {
      provider: connector.provider, modelId: 'test-model', wireDialect: 'anthropic.messages', targetSource: 'discovered' as const,
    };
    const option = (efforts: ('low' | 'high')[]) => ({
      connectorRef: connector.connectorRef, label: 'Test model', capabilityContract, target,
      state: 'ready' as const, reasons: [], supportedFeatures: [],
      capabilityProfile: {
        wireDialect: target.wireDialect, inputRoles: [], silentIgnoreFields: [],
        detail: { oneofKind: 'text' as const, text: {
          supportsStreaming: true, acceptedAttachmentMimes: [],
          reasoning: {
            followsModelDefault: true as const, supportsDisabled: false, supportsRequired: false, supportsAdaptive: true,
            supportsBudget: false, efforts, presentations: ['hidden' as const],
          },
        } },
      },
    });
    let refreshed = false;
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'cloud-connectors') return { kind: query.kind, options: [connector], truncated: false };
      if (query.kind !== 'cloud-targets') throw new Error('Unexpected query');
      if (query.refreshLive) refreshed = true;
      return { kind: query.kind, options: [option(refreshed ? ['low'] : ['low', 'high'])], truncated: false };
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      initialCapabilityContract: capabilityContract, allowedRoutes: ['cloud'], listOptions,
      capabilities: [createNimiCloudAIConfigCapabilityIntent({
        capabilityContract, connectorRef: connector.connectorRef, target,
        defaults: { reasoning: { activation: 'adaptive', effort: 'high' } },
      })],
      effectiveSelections: [{
        capabilityContract, state: 'ready', reasons: [],
        resource: { oneofKind: 'cloud', cloud: { connector, target: option(['low', 'high']) } },
      }],
    });
    const field = () => node.querySelector('[data-nimi-default-parameter="reasoning"]')!;
    expect(field().textContent).not.toContain('can’t use');
    await setTemperature(node, '0.7');
    act(() => { node.querySelector<HTMLButtonElement>('[data-testid="model-config-model-trigger:text.generate"]')!.click(); });
    await flush();
    act(() => { document.body.querySelector<HTMLButtonElement>('[data-nimi-model-config-refresh-live-models]')!.click(); });
    await flush();
    expect(field().textContent).toContain('High');
    expect(field().textContent).toContain('can’t use');
    expect(node.querySelector<HTMLInputElement>('[data-nimi-default-parameter="temperature"] input')?.value).toBe('0.7');
    expect(onOverwrite).not.toHaveBeenCalled();
  });

  it('opens an explicitly requested capability detail on first mount', async () => {
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
    });

    expect(node.querySelector('[data-nimi-model-config-detail="text.generate"]')).toBeTruthy();
    expect(node.querySelector('[data-testid="model-config-model-trigger:text.generate"]')).toBeTruthy();
  });

  it('lets a covered third-party App edit through the same manager and keeps Desktop handoff optional', async () => {
    const onOpenOwnerConfiguration = vi.fn();
    const onOverwrite = committedOverwrite();
    const node = await renderSurface(onOverwrite, vi.fn(), {
      initialCapabilityContract: 'text.generate',
      onOpenOwnerConfiguration,
    });

    expect(node.querySelector('[data-nimi-model-config-read-only="true"]')).toBeNull();
    expect(node.querySelector('[data-testid="model-config-model-trigger:text.generate"]')).toBeTruthy();
    expect(node.querySelector('[data-testid="model-config-save:text.generate"]')).toBeTruthy();
    expect(node.querySelector('[data-nimi-model-config-owner-handoff="true"]')).toBeNull();
    expect(onOpenOwnerConfiguration).not.toHaveBeenCalled();
    expect(onOverwrite).not.toHaveBeenCalled();
  });

  it('lets an App product narrow the editor to Local without querying or exposing Cloud choices', async () => {
    const listOptions = vi.fn(async () => ({
      kind: 'local-loadouts',
      options: [],
      truncated: false,
    })) as unknown as ModelConfigListOptions;
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      allowedRoutes: ['local'],
      listOptions,
    });

    const trigger = node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement;
    await act(async () => { trigger.click(); await Promise.resolve(); });
    await flush();

    expect(document.body.textContent).not.toContain('Cloud');
    expect(listOptions).toHaveBeenCalledTimes(2);
    expect(listOptions).toHaveBeenCalledWith({ kind: 'local-loadouts', capabilityContract: 'text.generate' });
    expect(node.querySelector('[data-testid="model-config-current-machine-local-action"]')).toBeTruthy();
  });

  it('owns the current-machine Local action and withholds it from a Cloud-only surface', async () => {
    const local = await renderSurface(committedOverwrite(), vi.fn(), {
      allowedRoutes: ['local'],
    });
    expect(local.querySelector('[data-testid="model-config-current-machine-local-action"]')).toBeTruthy();

    if (root) act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    const cloud = await renderSurface(committedOverwrite(), vi.fn(), {
      allowedRoutes: ['cloud'],
    });
    expect(cloud.querySelector('[data-testid="model-config-current-machine-local-action"]')).toBeNull();
  });

  it('previews the current Local resource without committing a new route', async () => {
    const onOverwrite = committedOverwrite();
    const node = await renderSurface(onOverwrite, vi.fn(), {
      initialCapabilityContract: 'text.generate',
      allowedRoutes: ['local'],
      capabilities: [],
      effectiveSelections: [],
    });

    const trigger = node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement;
    await act(async () => { trigger.click(); await Promise.resolve(); });
    await flush();

    const picker = document.body.querySelector(
      '[data-nimi-model-picker-presentation="route"]',
    ) as HTMLElement;
    expect(picker.textContent).toContain('Machine text model');
    expect(picker.textContent).not.toContain('The on-device model selection could not be loaded.');

    const local = picker.querySelector('[data-nimi-model-picker-source="local"]') as HTMLButtonElement;
    await act(async () => { local.click(); await Promise.resolve(); });
    await flush();
    const confirm = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Use selection',
    ) as HTMLButtonElement;
    await act(async () => { confirm.click(); await Promise.resolve(); });
    await flush();

    expect(node.textContent).toContain('Machine text model');
    expect(node.textContent).not.toContain('The on-device model selection could not be loaded.');
    expect(onOverwrite).not.toHaveBeenCalled();
  });

  it('commits canonical App AIConfig intent through the owner callback', async () => {
    const onOverwrite = committedOverwrite();
    const node = await renderSurface(onOverwrite);
    const boundary = node.querySelector('[data-nimi-model-config-owner]') as HTMLElement;
    expect(boundary.getAttribute('data-nimi-model-config-owner')).toBe('app-ai-config');
    expect(boundary.getAttribute('data-nimi-model-config-app-id')).toBe('test.app');

    const capability = node.querySelector(
      '[data-nimi-model-config-capability="text.generate"]',
    ) as HTMLButtonElement;
    act(() => { capability.click(); });

    const save = node.querySelector(
      '[data-testid="model-config-save:text.generate"]',
    ) as HTMLButtonElement;
    await setTemperature(node, '0.7');
    await act(async () => { save.click(); await Promise.resolve(); });

    expect(onOverwrite).toHaveBeenCalledTimes(1);
    const { capabilities: [saved], ...rest } = onOverwrite.mock.calls[0]![0];
    expect(rest).toEqual({ expectedRevision: '1' });
    expect(onOverwrite.mock.calls[0]?.[0].capabilities).toHaveLength(1);
    expect(saved).toMatchObject({
      capabilityContract: 'text.generate',
      requiredFeatures: [],
      route: { oneofKind: 'local', local: {} },
    });
    expect(runtimeAIConfigStructToJson(saved?.defaults)).toEqual({ temperature: 0.7 });
    expect(JSON.stringify(onOverwrite.mock.calls[0]?.[0])).not.toMatch(/modelId|targetRef|loadoutId/u);
  });

  it('clears one capability by omitting it from the same whole-object CAS Save', async () => {
    const onOverwrite = committedOverwrite();
    const sibling = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'audio.transcribe',
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      capabilityContracts: ['text.generate', 'audio.transcribe'],
      capabilities: [
        createNimiLocalAIConfigCapabilityIntent({
          capabilityContract: 'text.generate',
        }),
        sibling,
      ],
      initialCapabilityContract: 'text.generate',
    });

    const clear = node.querySelector('[data-testid="model-config-clear:text.generate"]') as HTMLButtonElement;
    await act(async () => { clear.click(); await Promise.resolve(); });

    expect(onOverwrite).toHaveBeenCalledTimes(1);
    expect(onOverwrite.mock.calls[0]?.[0]).toEqual({
      expectedRevision: '1',
      capabilities: [sibling],
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps the last-known edit base visible during a failed background refresh', async () => {
    const onOverwrite = committedOverwrite();
    const sibling = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'audio.transcribe',
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      capabilityContracts: ['text.generate', 'audio.transcribe'],
      capabilities: [
        createNimiLocalAIConfigCapabilityIntent({
          capabilityContract: 'text.generate',
        }),
        sibling,
      ],
      initialCapabilityContract: 'text.generate',
      loading: true,
      loadError: 'Refresh failed',
    });

    expect(node.textContent).toContain('Refresh failed');
    expect(node.querySelector('[data-nimi-model-config-detail="text.generate"]')).toBeTruthy();
    expect(node.querySelector('.nimi-skeleton')).toBeNull();

    const clear = node.querySelector('[data-testid="model-config-clear:text.generate"]') as HTMLButtonElement;
    await act(async () => { clear.click(); await Promise.resolve(); });
    expect(onOverwrite.mock.calls[0]?.[0].capabilities).toEqual([sibling]);
  });

  it('does not project an unavailable initial read as not configured', async () => {
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilitiesUnavailable: true,
      loadError: 'Initial read failed',
    });

    expect(node.textContent).toContain('Initial read failed');
    expect(node.textContent).not.toContain('Not configured');
    expect(node.querySelector('[data-nimi-model-config-detail="text.generate"]')).toBeNull();
    expect(node.querySelector('[data-nimi-model-config-capability-grid]')).toBeNull();
    expect(node.querySelector('[data-testid="model-config-save:text.generate"]')).toBeNull();
  });

  it('does not present an absent or non-Local effective projection as a missing machine selection', async () => {
    const absent = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      effectiveSelections: [],
    });
    expect(absent.textContent).toContain('The on-device model selection could not be loaded.');
    expect(absent.textContent).not.toContain('No on-device model is selected for this capability.');

    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;

    const nonLocal = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      effectiveSelections: [{
        capabilityContract: 'text.generate',
        state: 'ready',
        resource: {
          oneofKind: 'cloud',
          cloud: {
            connector: {
              connectorRef: 'connector-test', label: 'Test account', provider: 'provider-test', state: 'ready', reasons: [],
            },
            target: {
              connectorRef: 'connector-test', label: 'Cloud Model', capabilityContract: 'text.generate',
              target: { provider: 'provider-test', modelId: 'cloud-model', wireDialect: 'openai.responses', targetSource: 'catalog' },

              supportedFeatures: [], state: 'ready', reasons: [],
            },
          },
        },
        reasons: [],
      }],
    });
    expect(nonLocal.textContent).toContain('The on-device model selection could not be loaded.');
    expect(nonLocal.textContent).not.toContain('No on-device model is selected for this capability.');
  });

  it('preserves the local draft after CAS conflict and retries with the returned revision', async () => {
    const calls: Parameters<ModelConfigOverwrite>[0][] = [];
    const initialIntent = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      defaults: { temperature: 0.2 },
    });
    const concurrentIntent = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      defaults: { temperature: 0.4 },
    });

    function ConflictHarness() {
      const [snapshot, setSnapshot] = useState({
        capabilities: [initialIntent],
        revision: '1',
      });
      const overwrite: ModelConfigOverwrite = async (input) => {
        calls.push(input);
        if (calls.length === 1) {
          setSnapshot({ capabilities: [concurrentIntent], revision: '2' });
          return {
            outcome: 'conflict',
            config: { capabilities: [concurrentIntent] },
            revision: '2',
            reasonCode: 'AI_CONFIG_REVISION_CONFLICT',
          };
        }
        setSnapshot({ capabilities: [...input.capabilities], revision: '3' });
        return {
          outcome: 'committed',
          config: { capabilities: [...input.capabilities] },
          revision: '3',
        };
      };
      return (
        <ModelConfigAIConfigSurface
          context={{ owner: 'app-ai-config', appId: 'test.app' }}
          capabilityContracts={['text.generate']}
          initialCapabilityContract="text.generate"
          capabilities={snapshot.capabilities}
          revision={snapshot.revision}
          effectiveSelections={[]}
          listOptions={async (query) => ({ kind: query.kind, options: [], truncated: false }) as never}
          onOverwrite={overwrite}
        />
      );
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root?.render(<ConflictHarness />); await Promise.resolve(); });

    const temperature = container.querySelector(
      '[data-nimi-default-parameter="temperature"] input',
    ) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(temperature, '0.7');
      temperature.dispatchEvent(new Event('input', { bubbles: true }));
      await Promise.resolve();
    });
    expect(temperature.value).toBe('0.7');

    const save = container.querySelector('[data-testid="model-config-save:text.generate"]') as HTMLButtonElement;
    await act(async () => { save.click(); await Promise.resolve(); });
    await flush();
    expect(container.textContent).toContain('Configuration changed elsewhere');
    expect(container.textContent).toContain('Current revision 2: On-device');
    expect(temperature.value).toBe('0.7');

    await act(async () => { save.click(); await Promise.resolve(); });
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.expectedRevision).toBe('2');
    expect(runtimeAIConfigStructToJson(calls[1]?.capabilities[0]?.defaults)).toEqual({ temperature: 0.7 });
  });

  it('keeps unset defaults route-neutral without inventing effective values', async () => {
    const local = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
    });
    const localTemperature = local.querySelector('[data-nimi-default-parameter="temperature"] input') as HTMLInputElement;
    const localSeed = local.querySelector('[data-nimi-default-parameter="seed"] input') as HTMLInputElement;
    expect(localTemperature.placeholder).toBe('Not set');
    expect(localSeed.placeholder).toBe('Not set');
    expect(localTemperature.value).toBe('');

    if (root) act(() => root?.unmount());
    local.remove();
    root = null;
    container = null;
    const cloud = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [createNimiCloudAIConfigCapabilityIntent({
        capabilityContract: 'text.generate',
        connectorRef: 'connector-test',
        target: {
          provider: 'provider-test',
          modelId: 'cloud-model',
          wireDialect: 'openai.responses',
          targetSource: 'catalog',
        },
      })],
    });
    const cloudTemperature = cloud.querySelector('[data-nimi-default-parameter="temperature"] input') as HTMLInputElement;
    expect(cloudTemperature.placeholder).toBe('Not set · Provider decides');
    expect(cloudTemperature.value).toBe('');
    const limit = cloud.querySelector('[data-nimi-default-parameter="maxTokens"] input') as HTMLInputElement;
    expect(limit.placeholder).toBe('Not set');
    expect(limit.value).toBe('');
  });

  it('reads Save as done while the draft matches the committed intent', async () => {
    const onOverwrite = vi.fn();
    function SavedHarness() {
      const [snapshot, setSnapshot] = useState<{
        readonly capabilities: readonly NimiCapabilityAIConfigIntent[];
        readonly revision: string;
      }>({
        capabilities: [createNimiLocalAIConfigCapabilityIntent({ capabilityContract: 'text.generate' })],
        revision: '1',
      });
      const overwrite: ModelConfigOverwrite = async (input) => {
        onOverwrite(input);
        setSnapshot({ capabilities: [...input.capabilities], revision: '2' });
        return { outcome: 'committed', config: { capabilities: [...input.capabilities] }, revision: '2' };
      };
      return (
        <ModelConfigAIConfigSurface
          context={{ owner: 'app-ai-config', appId: 'test.app' }}
          capabilityContracts={['text.generate']}
          initialCapabilityContract="text.generate"
          capabilities={snapshot.capabilities}
          revision={snapshot.revision}
          effectiveSelections={[]}
          listOptions={async (query) => ({ kind: query.kind, options: [], truncated: false }) as never}
          onOverwrite={overwrite}
        />
      );
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root?.render(<SavedHarness />); await Promise.resolve(); });

    const save = container.querySelector('[data-testid="model-config-save:text.generate"]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.textContent).toBe('Saved');

    await setTemperature(container, '0.7');
    expect(save.disabled).toBe(false);
    expect(save.textContent).toBe('Save settings');

    await act(async () => { save.click(); await Promise.resolve(); });
    await flush();
    expect(onOverwrite).toHaveBeenCalledTimes(1);
    expect(save.disabled).toBe(true);
    expect(save.textContent).toBe('Saved');

    await setTemperature(container, '');
    expect(save.disabled).toBe(false);
    expect(save.textContent).toBe('Save settings');
  });

  it('removes an obsolete image delivery setting on explicit save without guessing a codec', async () => {
    const onOverwrite = committedOverwrite();
    const capabilityContract = 'image.generate';
    const audio = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'audio.transcribe', defaults: { response_format: 'verbose_json' },
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      capabilityContracts: [capabilityContract, 'audio.transcribe'], initialCapabilityContract: capabilityContract,
      capabilities: [audio, {
        ...createNimiLocalAIConfigCapabilityIntent({ capabilityContract }),
        defaults: { fields: {
          response_format: { kind: { oneofKind: 'stringValue', stringValue: 'b64_json' } },
          seed: { kind: { oneofKind: 'numberValue', numberValue: 0 } },
        } },
      }],
    });
    expect(node.querySelector('[data-nimi-default-parameter="response_format"]')).toBeNull();
    expect(onOverwrite).not.toHaveBeenCalled();
    const save = node.querySelector<HTMLButtonElement>('[data-testid="model-config-save:image.generate"]')!;
    await act(async () => save.click());
    const saved = onOverwrite.mock.calls[0]![0].capabilities;
    expect(saved.find((entry) => entry.capabilityContract === 'audio.transcribe')).toEqual(audio);
    expect(runtimeAIConfigStructToJson(saved.find((entry) => entry.capabilityContract === capabilityContract)?.defaults))
      .toEqual({ seed: 0 });
  });

  it.each(['output_format', 'outputFormat'])('preserves an image background and %s when changing another default', async (formatKey) => {
    const onOverwrite = committedOverwrite();
    const capabilityContract = 'image.generate';
    const target = { provider: 'example', modelId: 'image', wireDialect: 'openai.images', targetSource: 'catalog' as const };
    const connectorRef = 'image-service';
    const node = await renderSurface(onOverwrite, vi.fn(), {
      capabilityContracts: [capabilityContract], initialCapabilityContract: capabilityContract,
      capabilities: [createNimiCloudAIConfigCapabilityIntent({
        capabilityContract, connectorRef, target, defaults: { background: 'transparent', [formatKey]: 'png' },
      })],
      effectiveSelections: [{
        capabilityContract, state: 'ready', reasons: [],
        resource: { oneofKind: 'cloud', cloud: {
          connector: { connectorRef, label: 'Images', provider: target.provider, state: 'ready', reasons: [] },
          target: { capabilityContract, connectorRef, label: 'Image', target, state: 'ready', reasons: [], supportedFeatures: [] },
        } },
        capabilityProfile: {
          wireDialect: target.wireDialect, inputRoles: [], silentIgnoreFields: [],
          detail: { oneofKind: 'image', image: {
            supportedBackgrounds: ['transparent', 'opaque'], supportedOutputFormats: ['png', 'webp', 'jpeg', 'gif', 'svg'],
            supportedControlTypes: [], supportedSizes: [], supportedAspectRatios: [], supportedScales: [],
            supportsNegativePrompt: false, supportsSeed: true, supportsStrength: false,
          } },
        },
      }],
    });
    const save = node.querySelector<HTMLButtonElement>('[data-testid="model-config-save:image.generate"]')!;
    expect(save.disabled).toBe(true);
    const seed = node.querySelector<HTMLInputElement>('input[aria-label="seed"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(seed, '42');
      seed.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => save.click());
    expect(runtimeAIConfigStructToJson(onOverwrite.mock.calls[0]?.[0].capabilities[0]?.defaults))
      .toEqual({ background: 'transparent', output_format: 'png', seed: 42 });
    await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="output_format"]')!.click());
    const formats = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(formats.filter((option) => option.hasAttribute('data-disabled')).map((option) => option.textContent))
      .toEqual(['jpeg', 'gif', 'svg']);
    await act(async () => formats.find((option) => option.textContent === 'png')!.click());
    await selectField(node, 'background', 'opaque');
    await selectField(node, 'output_format', 'jpeg');
    await act(async () => save.click());
    expect(runtimeAIConfigStructToJson(onOverwrite.mock.calls[1]?.[0].capabilities[0]?.defaults))
      .toEqual({ background: 'opaque', output_format: 'jpeg', seed: 42 });
  });

  it('saves typed defaults with explicit zero and false while dropping unknown keys', async () => {
    const onOverwrite = committedOverwrite();
    const intent = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'video.generate',
      defaults: {
        negative_prompt: 'blur',
        unknown: 'drop-me',
        options: { seed: 0, generateAudio: false, unknown: true },
      },
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      capabilityContracts: ['video.generate'],
      capabilities: [intent],
      initialCapabilityContract: 'video.generate',
    });

    const defaults = node.querySelector('[data-nimi-model-config-defaults="video.generate"]') as HTMLDetailsElement;
    expect(defaults).toBeTruthy();
    act(() => { defaults.open = true; defaults.dispatchEvent(new Event('toggle', { bubbles: true })); });
    const seed = node.querySelector('[data-nimi-default-parameter="options.seed"] input') as HTMLInputElement;
    const generateAudio = node.querySelector('button[aria-label="options.generateAudio"]') as HTMLButtonElement;
    expect(seed.value).toBe('0');
    expect(generateAudio.textContent).toContain('False');

    const save = node.querySelector('[data-testid="model-config-save:video.generate"]') as HTMLButtonElement;
    await act(async () => { save.click(); await Promise.resolve(); });

    const saved = onOverwrite.mock.calls[0]?.[0].capabilities[0];
    expect(saved).toBeTruthy();
    expect(runtimeAIConfigStructToJson(saved?.defaults)).toEqual({
      negative_prompt: 'blur',
      options: { seed: 0, generateAudio: false },
    });
  });

  it('restores the model hub and delegates Local model changes to machine Loadouts', async () => {
    const onOverwrite = committedOverwrite();
    const onOpenMachineLoadout = vi.fn();
    const node = await renderSurface(onOverwrite, onOpenMachineLoadout);

    expect(node.textContent).toContain('Models');
    expect(node.textContent).toContain('Machine text model');
    expect(node.textContent).not.toContain('Default parameters');
    expect(node.textContent).not.toContain('Required features');

    const capability = node.querySelector(
      '[data-nimi-model-config-capability="text.generate"]',
    ) as HTMLButtonElement;
    act(() => { capability.click(); });
    expect(node.textContent).toContain('Default parameters');
    expect(node.textContent).not.toContain('Required features');
    const trigger = node.querySelector(
      '[data-testid="model-config-model-trigger:text.generate"]',
    ) as HTMLButtonElement;
    expect(trigger.textContent).toContain('Machine text model');
    act(() => { trigger.click(); });
    await flush();

    const routePicker = document.body.querySelector(
      '[data-nimi-model-picker-presentation="route"]',
    ) as HTMLElement;
    expect(routePicker.textContent).toContain('On-device');
    expect(routePicker.textContent).toContain('Cloud');
    const openMachine = Array.from(routePicker.querySelectorAll('button')).find((button) => (
      button.textContent?.trim() === 'Open on-device models'
    )) as HTMLButtonElement;
    act(() => { openMachine.click(); });

    expect(onOpenMachineLoadout).toHaveBeenCalledTimes(1);
    expect(onOverwrite).not.toHaveBeenCalled();
  });

  it.each([
    ['en', 'Blocked', 'setup needed', 'Open on-device models', 'allow this app to use an on-device model', 'Check the app’s source'],
    ['zh-CN', '受阻', '需要设置', '打开本机模型设置', '是否允许此应用使用本地模型', '请检查应用来源'],
  ])('explains an unconfirmed App route without suggesting machine repairs (%s)', async (
    language, status, setup, openMachine, explanation, guidance,
  ) => {
    const onOverwrite = committedOverwrite();
    const node = await renderSurface(onOverwrite, vi.fn(), {
      language,
      initialCapabilityContract: 'text.generate',
      effectiveSelections: [{ capabilityContract: 'text.generate', state: 'blocked', resource: null, reasons: ['AI_ROUTE_UNSUPPORTED'] }],
    });
    const trigger = node.querySelector<HTMLButtonElement>('[data-testid="model-config-model-trigger:text.generate"]')!;
    expect(trigger.textContent).toContain(status);
    expect(trigger.textContent).not.toContain(setup);
    expect(node.textContent).toContain(explanation);
    expect(node.textContent).toContain(guidance);
    expect(node.textContent).not.toContain(openMachine);
    expect(node.querySelector<HTMLButtonElement>('[data-testid="model-config-clear:text.generate"]')?.disabled).toBe(false);
    const details = node.querySelector<HTMLDetailsElement>('details:has(code)')!;
    act(() => details.querySelector('summary')!.click());
    expect(details.open).toBe(true);
    expect(details.querySelector('code')?.textContent).toBe('AI_ROUTE_UNSUPPORTED');

    act(() => trigger.click());
    await flush();
    const picker = document.body.querySelector('[data-testid="nimi-model-picker-dialog"]')!;
    expect(picker.textContent).toContain('Machine text model');
    expect(picker.textContent).toContain(explanation);
    expect(picker.textContent).not.toContain(openMachine);
    expect(onOverwrite).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', ['AI_LOCAL_SELECTION_NOT_FOUND'], 'No on-device model is selected'],
    ['blocked', ['AI_LOADOUT_BLOCKED'], 'The selected on-device model is unavailable'],
    ['blocked', ['AI_LOADOUT_BLOCKED', 'AI_ROUTE_UNSUPPORTED'], 'The selected on-device model is unavailable'],
  ] as const)('keeps the machine repair action for a %s on-device selection (%j)', async (state, reasons, message) => {
    const onOpenMachineLoadout = vi.fn();
    const node = await renderSurface(committedOverwrite(), onOpenMachineLoadout, {
      initialCapabilityContract: 'text.generate',
      effectiveSelections: [{ capabilityContract: 'text.generate', state, resource: null, reasons }],
    });
    expect(node.textContent).toContain(message);
    const openMachine = Array.from(node.querySelectorAll('button')).find(button => button.textContent === 'Open on-device models')!;
    act(() => openMachine.click());
    expect(onOpenMachineLoadout).toHaveBeenCalledWith('text.generate');
  });

  it.each(['cloud', 'external'])('only attributes the App restriction to the saved %s choice', async (route) => {
    const onOverwrite = committedOverwrite();
    const capabilityContract = 'text.generate';
    const intent = route === 'cloud'
      ? createNimiCloudAIConfigCapabilityIntent({
          capabilityContract, connectorRef: 'connector-test',
          target: { provider: 'provider-test', modelId: 'cloud-model', wireDialect: 'openai.responses', targetSource: 'catalog' },
        })
      : createNimiExternalAIConfigCapabilityIntent({ capabilityContract, executorRef: 'exec-test', targetRef: 'target-test' });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      initialCapabilityContract: capabilityContract,
      allowedRoutes: ['local'],
      capabilities: [intent],
      effectiveSelections: [{ capabilityContract, state: 'blocked', resource: null, reasons: ['AI_ROUTE_UNSUPPORTED'] }],
    });
    const trigger = node.querySelector<HTMLButtonElement>('[data-testid="model-config-model-trigger:text.generate"]')!;
    expect(trigger.textContent).toContain('Blocked');
    expect(node.textContent).toContain('allow this app to use the selected run mode');
    expect(node.querySelector('details pre')?.textContent).toBe('AI_ROUTE_UNSUPPORTED');
    act(() => trigger.click());
    await flush();
    const picker = document.body.querySelector('[data-testid="nimi-model-picker-dialog"]')!;
    act(() => picker.querySelector<HTMLButtonElement>('[data-nimi-model-picker-source="local"]')!.click());
    await flush();
    act(() => Array.from(picker.querySelectorAll('button')).find(button => button.textContent === 'Use selection')!.click());
    await flush();
    expect(trigger.textContent).toContain('Machine text model');
    expect(node.textContent).not.toContain('Check the app’s source');
    expect(node.textContent).toContain('Open on-device models');
    expect(onOverwrite).not.toHaveBeenCalled();
  });

  it('reads current Local options when switching from a committed Cloud route', async () => {
    const onOverwrite = committedOverwrite();
    const intent = createNimiCloudAIConfigCapabilityIntent({ capabilityContract:'text.generate', connectorRef:'connector-test', target:{provider:'provider-test',modelId:'cloud-model',wireDialect:'openai.responses',targetSource:'catalog'} });
    const node = await renderSurface(onOverwrite, vi.fn(), { initialCapabilityContract:'text.generate', capabilities:[intent], effectiveSelections:[{capabilityContract:'text.generate',state:'ready',resource:{oneofKind:'cloud',cloud:{connector:{connectorRef:'connector-test',label:'Test account',provider:'provider-test',state:'ready',reasons:[]},target:{connectorRef:'connector-test',label:'Cloud Model',capabilityContract:'text.generate',target:{provider:'provider-test',modelId:'cloud-model',wireDialect:'openai.responses',targetSource:'catalog'},supportedFeatures:[],state:'ready',reasons:[]}}},reasons:[]}] });
    act(()=>{ (node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement).click(); });
    await flush();
    const dialog = document.body.querySelector('[data-testid="nimi-model-picker-dialog"]') as HTMLElement;
    const localTab = Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent?.trim()==='On-device') as HTMLButtonElement;
    act(()=>localTab.click()); await flush();
    expect(dialog.querySelector('[data-nimi-model-picker-source="cloud"]')).toBeNull();
    const local = dialog.querySelector('[data-nimi-model-picker-source="local"]') as HTMLButtonElement;
    expect(local.textContent).toContain('Machine text model');
    expect(local.textContent).not.toContain('could not be loaded');
    act(()=>local.click()); await flush();
    const confirm = Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent?.trim()==='Use selection') as HTMLButtonElement;
    act(()=>confirm.click()); await flush();
    expect(node.querySelector('[data-testid="model-config-model-trigger:text.generate"]')?.textContent).toContain('Machine text model');
    expect(node.textContent).not.toContain('could not be loaded');
    expect(onOverwrite).not.toHaveBeenCalled();
    await act(async()=>{ (node.querySelector('[data-testid="model-config-save:text.generate"]') as HTMLButtonElement).click(); await Promise.resolve(); });
    expect(onOverwrite).toHaveBeenCalledTimes(1);
    expect(onOverwrite.mock.calls[0]?.[0].capabilities[0]?.route).toEqual({oneofKind:'local',local:{}});
    expect(JSON.stringify(onOverwrite.mock.calls[0])).not.toContain('machine-text');
  });

  it('explains a committed Cloud target blocked by a catalog change without changing it', async () => {
    const onOverwrite = committedOverwrite();
    const intent = createNimiCloudAIConfigCapabilityIntent({ capabilityContract: 'text.generate', connectorRef: 'connector-test', target: { provider: 'provider-test', modelId: 'cloud-model', wireDialect: 'openai.responses', targetSource: 'catalog' } });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [intent],
      effectiveSelections: [{ capabilityContract: 'text.generate', state: 'blocked', resource: null, reasons: ['AI_REMOTE_MODEL_CATALOG_STALE'] }],
    });
    const blocked = node.querySelector('[data-nimi-model-config-cloud-blocked="true"]');
    expect(blocked?.textContent).toContain('The Cloud model list changed after this model was selected.');
    expect(blocked?.querySelector('pre')?.textContent).toBe('AI_REMOTE_MODEL_CATALOG_STALE');
    expect(onOverwrite).not.toHaveBeenCalled();
  });

  it('keeps other Cloud blocking reasons generic and hides the notice once the target is ready', async () => {
    const intent = createNimiCloudAIConfigCapabilityIntent({ capabilityContract: 'text.generate', connectorRef: 'connector-test', target: { provider: 'provider-test', modelId: 'cloud-model', wireDialect: 'openai.responses', targetSource: 'catalog' } });
    const disabled = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [intent],
      effectiveSelections: [{ capabilityContract: 'text.generate', state: 'blocked', resource: null, reasons: ['AI_CONNECTOR_DISABLED'] }],
    });
    const blocked = disabled.querySelector('[data-nimi-model-config-cloud-blocked="true"]');
    expect(blocked?.textContent).toContain('This Cloud selection cannot run right now.');
    expect(blocked?.querySelector('pre')?.textContent).toBe('AI_CONNECTOR_DISABLED');
    act(() => root?.unmount());
    container?.remove();

    const ready = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [intent],
      effectiveSelections: [{capabilityContract:'text.generate',state:'ready',resource:{oneofKind:'cloud',cloud:{connector:{connectorRef:'connector-test',label:'Test account',provider:'provider-test',state:'ready',reasons:[]},target:{connectorRef:'connector-test',label:'Cloud Model',capabilityContract:'text.generate',target:{provider:'provider-test',modelId:'cloud-model',wireDialect:'openai.responses',targetSource:'catalog'},supportedFeatures:[],state:'ready',reasons:[]}}},reasons:[]}],
    });
    expect(ready.querySelector('[data-nimi-model-config-cloud]')).toBeTruthy();
    expect(ready.querySelector('[data-nimi-model-config-cloud-blocked]')).toBeNull();
    expect(ready.querySelector('[data-nimi-model-config-chatgpt-plan]')).toBeNull();
  });

  it('says a ChatGPT plan Connector selection uses the signed-in plan', async () => {
    const target = { provider: 'openai_chatgpt_plan', modelId: 'gpt-6-luna', wireDialect: 'openai.responses', targetSource: 'catalog' as const };
    const intent = createNimiCloudAIConfigCapabilityIntent({ capabilityContract: 'text.generate', connectorRef: 'connector-plan', target });
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [intent],
      effectiveSelections: [{ capabilityContract: 'text.generate', state: 'ready', resource: { oneofKind: 'cloud', cloud: {
        connector: { connectorRef: 'connector-plan', label: 'ChatGPT', provider: 'openai_chatgpt_plan', state: 'ready', reasons: [] },
        target: { connectorRef: 'connector-plan', label: 'GPT-6 Luna', capabilityContract: 'text.generate', target, supportedFeatures: [], state: 'ready', reasons: [] },
      } }, reasons: [] }],
    });
    const note = node.querySelector('[data-nimi-model-config-cloud] [data-nimi-model-config-chatgpt-plan="true"]');
    expect(note?.textContent).toContain('Using ChatGPT plan');
    expect(note?.textContent).toContain('signed-in ChatGPT plan limits');
  });

  it('asks for another Connector when the committed Connector is no longer offered', async () => {
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'local-loadouts') return { kind: query.kind, options: [], truncated: false };
      if (query.kind === 'cloud-connectors') return {
        kind: query.kind,
        options: [{ connectorRef: 'connector-test', label: 'Work account', provider: 'provider-test', state: 'ready', reasons: [] }],
        truncated: false,
      };
      if (query.kind === 'preset-voices') return { kind: query.kind, options: [], truncated: false };
      if (query.kind === 'external-executors' || query.kind === 'external-targets') return { kind: query.kind, options: [], truncated: false } as never;
      return {
        kind: query.kind,
        options: [{
          connectorRef: query.connectorRef, label: 'Cloud Model', capabilityContract: query.capabilityContract,
          target: { provider: 'provider-test', modelId: 'cloud-model', wireDialect: 'openai.responses', targetSource: 'catalog' as const },

          supportedFeatures: [], state: 'ready', reasons: [],
        }],
        truncated: false,
      };
    });
    const retired = createNimiCloudAIConfigCapabilityIntent({ capabilityContract: 'text.generate', connectorRef: 'connector-retired', target: { provider: 'retired-provider', modelId: 'retired-model', wireDialect: 'retired-provider', targetSource: 'catalog' } });
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      listOptions,
      initialCapabilityContract: 'text.generate',
      capabilities: [retired],
      effectiveSelections: [{ capabilityContract: 'text.generate', state: 'blocked', resource: null, reasons: ['AI_REMOTE_MODEL_CATALOG_STALE'] }],
    });
    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement).click();
    });
    await flush();
    const dialog = document.body.querySelector('[data-testid="nimi-model-picker-dialog"]') as HTMLElement;
    expect(dialog.textContent?.match(/Select a configured Connector before choosing a model\./g)).toHaveLength(1);
    expect(dialog.textContent).not.toContain('No models are available for this capability.');
    expect(listOptions.mock.calls.some(([query]) => query.kind === 'cloud-targets')).toBe(false);

    await selectField(document.body, 'Cloud Connector', 'Work account');
    expect(document.body.querySelector('[data-nimi-model-picker-source="cloud"]')?.textContent).toContain('Cloud Model');
  });

  it('loads Cloud targets only after choosing a configured Connector', async () => {
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'local-loadouts') return { kind: query.kind, options: [], truncated: false };
      if (query.kind === 'cloud-connectors') return {
        kind: query.kind,
        options: [{ connectorRef: 'connector-test', label: 'Work account', provider: 'provider-test', state: 'ready', reasons: [] }],
        truncated: false,
      };
      if (query.kind === 'preset-voices') return {
        kind: query.kind,
        options: [],
        truncated: false,
      };
      if (query.kind === 'external-executors' || query.kind === 'external-targets') return {
        kind: query.kind,
        options: [],
        truncated: false,
      } as never;
      return {
        kind: query.kind,
        options: [{
          connectorRef: query.connectorRef, label: 'Cloud Model', capabilityContract: query.capabilityContract,
          target: { provider: 'provider-test', modelId: 'cloud-model', wireDialect: 'openai.responses', targetSource: 'catalog' as const },

          supportedFeatures: [], state: 'ready', reasons: [],
        }],
        truncated: false,
      };
    });
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      listOptions,
    });

    act(() => {
      (node.querySelector('[data-nimi-model-config-capability="text.generate"]') as HTMLButtonElement).click();
    });
    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement).click();
    });
    await flush();
    const cloud = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Cloud') as HTMLButtonElement;
    act(() => { cloud.click(); });
    await flush();

    expect(document.body.querySelector('[data-nimi-model-picker-source="cloud"]')).toBeNull();
    expect(listOptions.mock.calls.some(([query]) => query.kind === 'cloud-targets')).toBe(false);

    await selectField(document.body, 'Cloud Connector', 'Work account');
    expect(listOptions).toHaveBeenCalledWith({
      kind: 'cloud-targets', capabilityContract: 'text.generate', connectorRef: 'connector-test',
    });
    expect(document.body.querySelector('[data-nimi-model-picker-source="cloud"]')?.textContent).toContain('Cloud Model');
  });

  it('keeps Connector-scoped Cloud targets distinct when they share one provider and dialect', async () => {
    const onOverwrite = committedOverwrite();
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'local-loadouts') return { kind: query.kind, options: [], truncated: false };
      if (query.kind === 'cloud-connectors') return {
        kind: query.kind,
        options: [{ connectorRef: 'connector-dashscope', label: 'DashScope', provider: 'dashscope', state: 'ready', reasons: [] }],
        truncated: false,
      };
      if (query.kind === 'preset-voices') return {
        kind: query.kind,
        options: [],
        truncated: false,
      };
      if (query.kind !== 'cloud-targets') return {
        kind: query.kind,
        options: [],
        truncated: false,
      } as never;
      const target = (modelId: string) => ({
        connectorRef: query.connectorRef,
        label: modelId,
        capabilityContract: query.capabilityContract,
        target: {
          provider: 'dashscope',
          modelId,
          wireDialect: 'dashscope.tts',
          targetSource: 'catalog' as const,
        },

        supportedFeatures: [],
        state: 'ready' as const,
        reasons: [],
      });
      return {
        kind: query.kind,
        options: [target('qwen3-tts-flash'), target('qwen3-tts-flash-2025-11-27'), target('qwen3-tts-next')],
        truncated: false,
      };
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      listOptions,
      initialCapabilityContract: 'audio.synthesize',
      capabilityContracts: ['audio.synthesize'],
      capabilities: [],
      effectiveSelections: null,
      allowedRoutes: ['cloud'],
    });

    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:audio.synthesize"]') as HTMLButtonElement).click();
    });
    await flush();
    await selectField(document.body, 'Cloud Connector', 'DashScope');

    const selectedTarget = Array.from(document.body.querySelectorAll(
      '[data-nimi-model-picker-source="cloud"]',
    )).find((entry) => entry.textContent?.includes('qwen3-tts-flash-2025-11-27')) as HTMLButtonElement;
    expect(selectedTarget).toBeTruthy();
    act(() => { selectedTarget.click(); });
    expect(document.body.querySelectorAll('[data-nimi-model-picker-source="cloud"][aria-pressed="true"]')).toHaveLength(1);
    const confirm = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Use selection') as HTMLButtonElement;
    expect(confirm).toBeTruthy();
    act(() => { confirm.click(); });
    await flush();

    act(() => {
      (node.querySelector('[data-testid="model-config-save:audio.synthesize"]') as HTMLButtonElement).click();
    });
    await flush();

    expect(onOverwrite).toHaveBeenCalledTimes(1);
    const saved = onOverwrite.mock.calls[0]?.[0].capabilities.find(
      (intent) => intent.capabilityContract === 'audio.synthesize',
    );
    expect(saved?.route.oneofKind).toBe('cloud');
    expect(saved?.route.oneofKind === 'cloud' ? saved.route.cloud.target : undefined).toMatchObject({
      provider: 'dashscope',
      modelId: 'qwen3-tts-flash-2025-11-27',
      wireDialect: 'dashscope.tts',
    });
  });

  it('keeps an open picker stable across host snapshot and callback updates', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'cloud-connectors') return {
        kind: query.kind, options: [{ connectorRef: 'connector-test', label: 'Test account', provider: 'test', state: 'ready', reasons: [] }], truncated: false,
      };
      if (query.kind === 'cloud-targets') return {
        kind: query.kind, options: ['model-a', 'model-b', 'model-c'].map((model) => ({
          connectorRef: query.connectorRef, label: model, capabilityContract: query.capabilityContract,
          target: { provider: 'test', modelId: model, wireDialect: 'test', targetSource: 'catalog' as const },

          supportedFeatures: [], state: 'ready' as const, reasons: [],
        })), truncated: false,
      };
      throw new Error('Unexpected query');
    });
    const render = async () => {
      await act(async () => root?.render(<ModelConfigAIConfigSurface
        context={{ owner: 'shared-local-agent-ai-config' }}
        capabilityContracts={['text.generate']}
        initialCapabilityContract="text.generate"
        allowedRoutes={['cloud']}
        capabilities={[]}
        effectiveSelections={[]}
        revision="1"
        listOptions={(query) => listOptions(query)}
        onOverwrite={committedOverwrite()}
      />));
      await flush();
    };
    await render();
    act(() => (container!.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement).click());
    await flush();
    await selectField(document.body, 'Cloud Connector', 'Test account');
    const row = document.body.querySelectorAll<HTMLButtonElement>('[data-nimi-model-picker-source="cloud"]')[1]!;
    act(() => row.click());
    const callsBeforeRefresh = listOptions.mock.calls.length;
    await render();
    await render();
    expect(listOptions).toHaveBeenCalledTimes(callsBeforeRefresh);
    expect(row.isConnected).toBe(true);
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(document.body.querySelectorAll('[data-nimi-model-picker-source="cloud"][aria-pressed="true"]')).toHaveLength(1);
  });

  it('keeps a persisted Cloud intent configured without inventing Connector ownership', async () => {
    const listOptions = vi.fn<ModelConfigListOptions>(async () => ({ kind: 'local-loadouts', options: [], truncated: false }));
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [createNimiCloudAIConfigCapabilityIntent({
        capabilityContract: 'text.generate',
        connectorRef: 'connector-test',
        target: {
          provider: 'provider-test',
          modelId: 'cloud-model',
          wireDialect: 'openai.responses',
          targetSource: 'catalog',
        },
      })],
      effectiveSelections: null,
      listOptions,
    });
    await flush();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

    expect(listOptions).toHaveBeenCalledExactlyOnceWith({ kind: 'local-loadouts', capabilityContract: 'text.generate' });
    const trigger = node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement;
    expect(trigger.textContent).toContain('set up');
    expect(trigger.textContent).not.toContain('setup needed');
    expect(node.textContent).toContain('connector-test');
  });

  it('fails closed with no configured Connector without adding a permission handoff', async () => {
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => ({
      kind: query.kind,
      options: [],
      truncated: false,
    }) as never);
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      listOptions,
    });

    act(() => {
      (node.querySelector('[data-nimi-model-config-capability="text.generate"]') as HTMLButtonElement).click();
    });
    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement).click();
    });
    await flush();
    const cloud = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Cloud') as HTMLButtonElement;
    act(() => { cloud.click(); });
    await flush();

    expect(document.body.textContent).toContain('No configured Cloud Connector is available.');
    expect(document.body.querySelector('[data-nimi-model-picker-source="cloud"]')).toBeNull();
    expect(document.body.textContent).not.toContain('permission');
  });

  it('applies the kit focus ring to capability grid and machine loadout link buttons', async () => {
    const node = await renderSurface(committedOverwrite());
    const capability = node.querySelector(
      '[data-nimi-model-config-capability="text.generate"]',
    ) as HTMLButtonElement;
    expect(capability.className).toContain('focus-visible:ring');

    act(() => { capability.click(); });
    await flush();

    const openMachine = Array.from(node.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Open on-device models') as HTMLButtonElement;
    expect(openMachine).toBeTruthy();
    expect(openMachine.className).toContain('focus-visible:ring');
  });
});

describe('Model Config capability sections', () => {
  const sectionContracts = ['text.generate', 'image.generate'] as const;
  const sectionIntents: NimiCapabilityAIConfigIntent[] = [{
    capabilityContract: 'text.generate',
    requiredFeatures: [],
    defaults: undefined,
    route: { oneofKind: 'local', local: {} },
  }];

  it('renders declared sections with their rows and keeps uncovered contracts flat', async () => {
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      capabilityContracts: sectionContracts,
      capabilities: [...sectionIntents],
      capabilitySections: [{
        id: 'declared',
        title: 'Required by this app (1)',
        contracts: ['text.generate'],
      }],
    });

    const section = node.querySelector('[data-nimi-model-config-section="declared"]');
    expect(section).toBeTruthy();
    expect(section?.textContent).toContain('Required by this app (1)');
    expect(section?.querySelector('[data-nimi-model-config-capability="text.generate"]')).toBeTruthy();
    expect(section?.querySelector('[data-nimi-model-config-capability="image.generate"]')).toBeNull();
    // Uncovered contracts render unsectioned and stay reachable.
    expect(node.querySelector('[data-nimi-model-config-capability="image.generate"]')).toBeTruthy();
    // The flat-mode aggregate count is not presented in sectioned mode.
    expect(node.textContent).not.toContain('1/2');
  });

  it('collapses a section by default when defaultExpanded is false and expands on toggle', async () => {
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      capabilityContracts: sectionContracts,
      capabilities: [...sectionIntents],
      capabilitySections: [
        { id: 'declared', title: 'Required by this app (1)', contracts: ['text.generate'] },
        { id: 'rest', title: 'All capabilities (1)', contracts: ['image.generate'], defaultExpanded: false },
      ],
    });

    const toggle = node.querySelector('[data-nimi-model-config-section-toggle="rest"]') as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(node.querySelector('[data-nimi-model-config-capability="image.generate"]')).toBeNull();
    expect(node.querySelector('[data-nimi-model-config-capability="text.generate"]')).toBeTruthy();

    act(() => { toggle.click(); });
    await flush();

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const revealed = node.querySelector('[data-nimi-model-config-capability="image.generate"]') as HTMLButtonElement;
    expect(revealed).toBeTruthy();

    act(() => { revealed.click(); });
    await flush();
    expect(node.querySelector('[data-nimi-model-config-detail="image.generate"]')).toBeTruthy();
  });

  it('keeps section rows interactive through the same editor pipeline', async () => {
    const onOverwrite = committedOverwrite();
    const node = await renderSurface(onOverwrite, vi.fn(), {
      capabilityContracts: sectionContracts,
      capabilities: [...sectionIntents],
      capabilitySections: [{
        id: 'declared',
        title: 'Required by this app (1)',
        contracts: ['text.generate'],
      }],
    });

    const row = node.querySelector('[data-nimi-model-config-capability="text.generate"]') as HTMLButtonElement;
    act(() => { row.click(); });
    await flush();
    expect(node.querySelector('[data-nimi-model-config-detail="text.generate"]')).toBeTruthy();

    const save = node.querySelector('[data-testid="model-config-save:text.generate"]') as HTMLButtonElement;
    await setTemperature(node, '0.7');
    act(() => { save.click(); });
    await flush();
    expect(onOverwrite).toHaveBeenCalled();
  });

  it('renders a non-collapsible section always expanded without a toggle', async () => {
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      capabilityContracts: sectionContracts,
      capabilitySections: [
        { id: 'declared', title: 'Required by this app (1)', contracts: ['text.generate'], collapsible: false, defaultExpanded: false },
        { id: 'rest', title: 'All capabilities (1)', contracts: ['image.generate'], defaultExpanded: false },
      ],
    });

    expect(node.querySelector('[data-nimi-model-config-section="declared"]')?.textContent).toContain('Required by this app (1)');
    expect(node.querySelector('[data-nimi-model-config-section-toggle="declared"]')).toBeNull();
    expect(node.querySelector('[data-nimi-model-config-capability="text.generate"]')).toBeTruthy();
    expect(node.querySelector('[data-nimi-model-config-section-toggle="rest"]')).toBeTruthy();
    expect(node.querySelector('[data-nimi-model-config-capability="image.generate"]')).toBeNull();
  });

  it('hides the surface heading when the host already labels it', async () => {
    const node = await renderSurface(committedOverwrite(), vi.fn(), { showTitle: false });

    expect(node.querySelector('h2')).toBeNull();
  });

  it('uses configuredFeatures for ready and blocked AI_LOCAL_CAPABILITY_MISMATCH across badge, summary, and picker', async () => {
    const localResource = {
      loadoutRef: 'text-local',
      label: 'Gemma 4 2B',
      capabilityContract: 'text.generate',
      implementation: { implementationId: 'local.text.generate.llama-cpp', driverId: 'nimi.runtime.driver.llama-cpp', driverDialect: 'llama.cpp/text-generate/v3' },
      implementationSupportedFeatures: ['input.image'],
      configuredFeatures: [] as string[],
      state: 'blocked' as const,
      reasons: ['AI_LOCAL_CAPABILITY_MISMATCH'],
    };
    const intent = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      requiredFeatures: ['input.image'],
    });
    const readyUnbound: NimiAIConfigEffectiveSelection = {
      capabilityContract: 'text.generate',
      state: 'ready',
      resource: { oneofKind: 'local', local: { ...localResource, state: 'ready', reasons: [] } },
      reasons: [],
    };
    expect(modelConfigMissingRequiredFeatures(intent, readyUnbound)).toEqual(['input.image']);
    expect(modelConfigCapabilityPosture(intent, readyUnbound)).toBe('local-feature-mismatch');

    const blockedMismatch: NimiAIConfigEffectiveSelection = {
      capabilityContract: 'text.generate',
      state: 'blocked',
      resource: { oneofKind: 'local', local: localResource },
      reasons: ['AI_LOCAL_CAPABILITY_MISMATCH'],
    };
    expect(modelConfigMissingRequiredFeatures(intent, blockedMismatch)).toEqual(['input.image']);
    expect(modelConfigCapabilityPosture(intent, blockedMismatch)).toBe('local-feature-mismatch');

    // Empty reasons on blocked must stay generic blocked (guard [].every() vacuous truth).
    expect(modelConfigCapabilityPosture(intent, { ...blockedMismatch, reasons: [] })).toBe('local-configuration-blocked');
    // Mixed blocking reasons stay local-configuration-blocked while still exposing missing features.
    const mixedBlocked: NimiAIConfigEffectiveSelection = {
      ...blockedMismatch,
      reasons: ['AI_LOADOUT_BLOCKED', 'AI_LOCAL_CAPABILITY_MISMATCH'],
    };
    expect(modelConfigCapabilityPosture(intent, mixedBlocked)).toBe('local-configuration-blocked');
    expect(modelConfigMissingRequiredFeatures(intent, mixedBlocked)).toEqual(['input.image']);

    // Component-level rendering check: badge and detail summary agree on missing input.image (not unavailable).
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [intent],
      effectiveSelections: [blockedMismatch],
    });
    expect(node.textContent).toContain('Feature mismatch · input.image');
    expect(node.textContent).toContain('The selected on-device model does not support: input.image');
    expect(node.textContent).not.toContain('The selected on-device model is unavailable.');
    expect(node.textContent).not.toContain('Required features');
  });

  it.each([
    ['missing', 'external-selection-missing'],
    ['blocked', 'external-configuration-blocked'],
    ['unavailable', 'external-configuration-unavailable'],
  ] as const)('projects an observed External %s state without reporting it configured', (state, posture) => {
    const intent = createNimiExternalAIConfigCapabilityIntent({
      capabilityContract: 'image.generate',
      executorRef: 'exec-comfy-local',
      targetRef: 'target-sdxl',
    });
    expect(modelConfigCapabilityPosture(intent, {
      capabilityContract: 'image.generate',
      state,
      resource: null,
      reasons: ['AI_EXTERNAL_EXECUTOR_DISABLED'],
    })).toBe(posture);
  });

  it('supports switching to External, displays non-local privacy boundary notice, and saves only executorRef + targetRef', async () => {
    const onOverwrite = committedOverwrite();
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'local-loadouts') return { kind: query.kind, options: [], truncated: false };
      if (query.kind === 'cloud-connectors') return { kind: query.kind, options: [], truncated: false };
      if (query.kind === 'external-executors') return {
        kind: query.kind,
        options: [{
          executorRef: 'exec-comfy-local',
          displayName: 'Studio ComfyUI',
          adapterKind: 'comfyui_server',
          locality: 'same_host',
          state: 'ready',
          reasons: [],
        }],
        truncated: false,
      };
      if (query.kind === 'external-targets') return {
        kind: query.kind,
        options: [{
          executorRef: query.executorRef,
          targetRef: 'target-sdxl',
          displayName: 'SDXL Portrait',
          capabilityContract: query.capabilityContract,
          adapterKind: 'comfyui_server',
          locality: 'same_host',
          supportedFeatures: ['input.image'],
          state: 'ready',
          reasons: [],
          contentSha256: 'b'.repeat(64),
        }],
        truncated: false,
      };
      return { kind: query.kind, options: [], truncated: false } as never;
    });

    const node = await renderSurface(onOverwrite, vi.fn(), {
      listOptions,
      capabilityContracts: ['image.generate'],
      initialCapabilityContract: 'image.generate',
      capabilities: [],
      effectiveSelections: [],
    });

    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:image.generate"]') as HTMLButtonElement).click();
    });
    await flush();

    const externalTab = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'External') as HTMLButtonElement;
    expect(externalTab).toBeTruthy();
    act(() => { externalTab.click(); });
    await flush();

    expect(document.body.querySelector('[data-nimi-model-config-external-picker-notice="true"]')?.textContent)
      .toContain('do not inherit Nimi on-device local privacy guarantees');

    await selectField(document.body, 'External executor', 'Studio ComfyUI');
    expect(listOptions).toHaveBeenCalledWith({
      kind: 'external-targets',
      capabilityContract: 'image.generate',
      executorRef: 'exec-comfy-local',
    });

    const candidate = document.body.querySelector('[data-nimi-model-picker-source="external"]') as HTMLButtonElement;
    expect(candidate?.textContent).toContain('SDXL Portrait');
    act(() => { candidate.click(); });
    const confirm = Array.from(document.body.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Use selection') as HTMLButtonElement;
    act(() => { confirm.click(); });
    await flush();

    const externalCard = node.querySelector('[data-nimi-model-config-external="true"]');
    expect(externalCard?.textContent).toContain('do not inherit Nimi on-device local privacy guarantees');
    expect(externalCard?.textContent).toContain('Studio ComfyUI');
    expect(externalCard?.textContent).toContain('ComfyUI Server');
    expect(externalCard?.textContent).toContain('Same host');

    act(() => {
      (node.querySelector('[data-testid="model-config-save:image.generate"]') as HTMLButtonElement).click();
    });
    await flush();

    expect(onOverwrite).toHaveBeenCalledTimes(1);
    const saved = onOverwrite.mock.calls[0]?.[0].capabilities.find(
      (intent) => intent.capabilityContract === 'image.generate',
    );
    expect(saved?.route).toEqual({
      oneofKind: 'external',
      external: {
        executorRef: 'exec-comfy-local',
        targetRef: 'target-sdxl',
      },
    });
  });

  it('displays blocked status and technical reasons when an External executor becomes disabled', async () => {
    const intent = createNimiExternalAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      executorRef: 'exec-ollama-1',
      targetRef: 'qwen3:8b',
    });
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      initialCapabilityContract: 'text.generate',
      capabilities: [intent],
      effectiveSelections: [{
        capabilityContract: 'text.generate',
        state: 'blocked',
        resource: null,
        reasons: ['AI_EXTERNAL_EXECUTOR_DISABLED'],
      }],
    });

    const blocked = node.querySelector('[data-nimi-model-config-external-blocked="true"]');
    expect(blocked?.textContent).toContain('This External selection cannot run right now');
    expect(blocked?.textContent).toContain('AI_EXTERNAL_EXECUTOR_DISABLED');
  });

  it('keeps an already-committed External route visible, clearable, and changeable when allowedRoutes is local and cloud', async () => {
    const onOverwrite = committedOverwrite();
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'external-executors' || query.kind === 'external-targets') {
        throw new Error(`Unexpected external query: ${query.kind}`);
      }
      if (query.kind === 'local-loadouts') {
        return {
          kind: query.kind,
          options: [{
            loadoutRef: 'machine-image',
            label: 'Machine image model',
            capabilityContract: query.capabilityContract,
            implementation: { implementationId: 'local-image', driverId: 'local', driverDialect: 'test/local/v1' },
            implementationSupportedFeatures: [],
            configuredFeatures: [],
            state: 'ready' as const,
            reasons: [],
          }],
          truncated: false,
        };
      }
      return { kind: query.kind, options: [], truncated: false } as never;
    });
    const externalIntent = createNimiExternalAIConfigCapabilityIntent({
      capabilityContract: 'image.generate',
      executorRef: 'exec-comfy-local',
      targetRef: 'target-sdxl',
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      listOptions,
      allowedRoutes: ['local', 'cloud'],
      capabilityContracts: ['image.generate'],
      initialCapabilityContract: 'image.generate',
      capabilities: [externalIntent],
      effectiveSelections: [{
        capabilityContract: 'image.generate',
        state: 'ready',
        resource: {
          oneofKind: 'external',
          external: {
            executor: {
              executorRef: 'exec-comfy-local',
              displayName: 'Studio ComfyUI',
              adapterKind: 'comfyui_server',
              locality: 'same_host',
              state: 'ready',
              reasons: [],
            },
            target: {
              executorRef: 'exec-comfy-local',
              targetRef: 'target-sdxl',
              displayName: 'SDXL Portrait',
              capabilityContract: 'image.generate',
              adapterKind: 'comfyui_server',
              locality: 'same_host',
              supportedFeatures: [],
              state: 'ready',
              reasons: [],
            },
          },
        },
        reasons: [],
      }],
    });

    const trigger = node.querySelector('[data-testid="model-config-model-trigger:image.generate"]') as HTMLButtonElement;
    expect(trigger.textContent).toContain('SDXL Portrait');
    expect(trigger.textContent).toContain('External · ComfyUI Server');
    expect(trigger.textContent).not.toContain('Not configured');

    const externalCard = node.querySelector('[data-nimi-model-config-external="true"]');
    expect(externalCard?.textContent).toContain('Studio ComfyUI');
    expect(externalCard?.textContent).toContain('Same host');

    const save = node.querySelector('[data-testid="model-config-save:image.generate"]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const clear = node.querySelector('[data-testid="model-config-clear:image.generate"]') as HTMLButtonElement;
    expect(clear.disabled).toBe(false);

    // Picker remains restricted to allowedRoutes (local & cloud) without querying external options.
    act(() => { trigger.click(); });
    await flush();
    const dialog = document.body.querySelector('[data-testid="nimi-model-picker-dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('On-device');
    expect(dialog.textContent).toContain('Cloud');
    expect(dialog.textContent).not.toContain('External');
    expect(listOptions.mock.calls.some(([q]) => q.kind === 'external-executors' || q.kind === 'external-targets')).toBe(false);

    // User can change the committed external route to an allowed local route and save.
    const localOption = dialog.querySelector('[data-nimi-model-picker-source="local"]') as HTMLButtonElement;
    expect(localOption).toBeTruthy();
    act(() => { localOption.click(); });
    const confirm = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Use selection',
    ) as HTMLButtonElement;
    act(() => { confirm.click(); });
    await flush();

    expect(save.disabled).toBe(false);
    await act(async () => { save.click(); await Promise.resolve(); });
    expect(onOverwrite).toHaveBeenCalledTimes(1);
    expect(onOverwrite.mock.calls[0]?.[0].capabilities[0]?.route).toEqual({ oneofKind: 'local', local: {} });
  });

  it('allows clearing an already-committed External route when allowedRoutes excludes external', async () => {
    const onOverwrite = committedOverwrite();
    const externalIntent = createNimiExternalAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      executorRef: 'exec-ollama-1',
      targetRef: 'qwen3:8b',
    });
    const sibling = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'audio.transcribe',
    });
    const node = await renderSurface(onOverwrite, vi.fn(), {
      allowedRoutes: ['local', 'cloud'],
      capabilityContracts: ['text.generate', 'audio.transcribe'],
      initialCapabilityContract: 'text.generate',
      capabilities: [externalIntent, sibling],
      effectiveSelections: [{
        capabilityContract: 'text.generate',
        state: 'ready',
        resource: {
          oneofKind: 'external',
          external: {
            executor: {
              executorRef: 'exec-ollama-1',
              displayName: 'Studio Ollama',
              adapterKind: 'ollama',
              locality: 'lan',
              state: 'ready',
              reasons: [],
            },
            target: {
              executorRef: 'exec-ollama-1',
              targetRef: 'qwen3:8b',
              displayName: 'qwen3:8b',
              capabilityContract: 'text.generate',
              adapterKind: 'ollama',
              locality: 'lan',
              supportedFeatures: [],
              state: 'ready',
              reasons: [],
            },
          },
        },
        reasons: [],
      }],
    });

    expect(node.querySelector('[data-nimi-model-config-external="true"]')?.textContent).toContain('Studio Ollama');
    const clear = node.querySelector('[data-testid="model-config-clear:text.generate"]') as HTMLButtonElement;
    await act(async () => { clear.click(); await Promise.resolve(); });
    expect(onOverwrite).toHaveBeenCalledTimes(1);
    expect(onOverwrite.mock.calls[0]?.[0]).toEqual({
      expectedRevision: '1',
      capabilities: [sibling],
    });
  });

  it('renders 3-source Cloud Picker with zero auto-network, explicit live refresh, official Wire Dialect collapsed by default, and openai_compatible expanded by default', async () => {
    const onOverwrite = committedOverwrite();
    const refresh = vi.fn();
    let refreshed = '';
    const discovered = (connectorRef: string, capabilityContract: string) => [{
      connectorRef,
      label: 'GPT Preview',
      capabilityContract,
      target: {
        provider: connectorRef === 'conn-openai' ? 'openai' : 'openai_compatible',
        modelId: 'gpt-5.4-preview',
        wireDialect: 'openai.responses',
        targetSource: 'discovered' as const,
      },

      supportedFeatures: [],
      state: 'ready' as const,
      reasons: [],
    }];
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'cloud-connectors') {
        return {
          kind: query.kind,
          options: [
            {
              connectorRef: 'conn-openai',
              label: 'OpenAI Official',
              provider: 'openai',
              state: 'ready',
              reasons: [],
              selectableDialects: ['openai.responses', 'openai.chat_completions'],
              supportsLiveDiscovery: true,
            },
            {
              connectorRef: 'conn-compat',
              label: 'Custom Proxy',
              provider: 'openai_compatible',
              state: 'ready',
              reasons: [],
              selectableDialects: ['openai.chat_completions', 'openai.responses', 'anthropic.messages', 'gemini.generate_content'],
              supportsLiveDiscovery: true,
            },
          ],
          truncated: false,
        };
      }
      if (query.kind === 'cloud-targets') {
        if (query.refreshLive) {
          refresh(query);
          refreshed = query.connectorRef;
        }
        if (query.search) {
          return {
            kind: query.kind, truncated: false,
            options: query.search === 'last' ? discovered(query.connectorRef, query.capabilityContract) : [],
          };
        }
        return {
          kind: query.kind,
          options: [{
            connectorRef: query.connectorRef,
            label: 'gpt-5.4',
            capabilityContract: query.capabilityContract,
            target: {
              provider: query.connectorRef === 'conn-openai' ? 'openai' : 'openai_compatible',
              modelId: 'gpt-5.4',
              wireDialect: 'openai.responses',
              targetSource: 'catalog' as const,
            },

            capabilityProfile: {
              wireDialect: 'openai.responses',
              inputRoles: [],
              silentIgnoreFields: ['temperature', 'top_p'],
            },
            supportedFeatures: [],
            state: 'ready' as const,
            reasons: [],
          }, ...(refreshed === query.connectorRef ? discovered(query.connectorRef, query.capabilityContract) : [])],
          truncated: true,
        };
      }
      return { kind: query.kind, options: [], truncated: false } as never;
    });

    const node = await renderSurface(onOverwrite, vi.fn(), {
      listOptions,
      allowedRoutes: ['cloud'],
      capabilityContracts: ['text.generate'],
      initialCapabilityContract: 'text.generate',
      capabilities: [],
      effectiveSelections: [],
    });

    // Open Picker -> zero auto-network live discovery call!
    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement).click();
    });
    await flush();
    expect(refresh).not.toHaveBeenCalled();

    // Select Official OpenAI Connector -> Wire Dialect advanced options COLLAPSED by default
    await selectField(document.body, 'Cloud Connector', 'OpenAI Official');
    expect(refresh).not.toHaveBeenCalled();
    const officialToggle = document.body.querySelector('[data-nimi-model-config-wire-dialect-toggle="true"]') as HTMLButtonElement;
    expect(officialToggle).toBeTruthy();
    expect(officialToggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.body.querySelector('[data-nimi-model-config-wire-dialect-select="true"]')).toBeNull();
    const catalogRow = document.body.querySelector('[data-nimi-model-picker-source="cloud"]') as HTMLButtonElement;
    expect(catalogRow?.textContent).toContain('gpt-5.4');
    expect(catalogRow?.textContent).not.toMatch(/verified/i);
    expect(document.body.textContent).not.toContain('32768');
    expect(document.body.textContent).not.toContain('32,768');

    // Expandable on demand on official Connector
    act(() => { officialToggle.click(); });
    await flush();
    expect(officialToggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.querySelector('[data-nimi-model-config-wire-dialect-select="true"]')).toBeTruthy();

    // Explicit refresh goes through the same bounded query.
    const refreshBtn = document.body.querySelector('[data-nimi-model-config-refresh-live-models="true"]') as HTMLButtonElement;
    expect(refreshBtn).toBeTruthy();
    await act(async () => { refreshBtn.click(); await Promise.resolve(); });
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({
      connectorRef: 'conn-openai',
      capabilityContract: 'text.generate',
      kind: 'cloud-targets', refreshLive: true,
    });
    const cloudRows = Array.from(document.body.querySelectorAll('[data-nimi-model-picker-source="cloud"]'));
    expect(cloudRows).toHaveLength(2);
    expect(cloudRows[1]?.textContent).toContain('GPT Preview');
    expect(cloudRows[1]?.textContent).toContain(' · gpt-5.4-preview');
    expect(cloudRows[1]?.textContent).toContain('Live');
    expect(cloudRows[1]?.textContent).not.toMatch(/verified/i);

    refresh.mockImplementationOnce(() => { throw new Error('Rate limited'); });
    await act(async () => { refreshBtn.click(); });
    await flush();
    expect(document.body.querySelectorAll('[data-nimi-model-picker-source="cloud"]')).toHaveLength(2);
    expect(document.body.textContent).toMatch(/could not be refreshed|failed to refresh/i);
    const search = document.body.querySelector<HTMLInputElement>('[data-nimi-model-picker] input[placeholder*="Search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, 'last');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    expect(listOptions).toHaveBeenCalledWith({
      kind: 'cloud-targets', capabilityContract: 'text.generate', connectorRef: 'conn-openai', search: 'last',
    });
    expect(document.body.querySelectorAll('[data-nimi-model-picker-source="cloud"]')).toHaveLength(1);
    expect(document.body.textContent).toContain('gpt-5.4-preview');
    expect(refresh).toHaveBeenCalledTimes(2);
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, '');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();

    // Confirm the existing selection, close, then observe an inventory change from another surface.
    act(() => { document.body.querySelector<HTMLButtonElement>('[data-nimi-model-picker-source="cloud"]')!.click(); });
    await flush();
    const confirmChoice = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-testid="nimi-model-picker-dialog"] button'))
      .find((button) => button.textContent?.trim() === 'Use selection');
    expect(confirmChoice).toBeTruthy();
    act(() => { confirmChoice!.click(); });
    await flush();
    expect(node.textContent).toContain('temperature, top_p');
    refreshed = '';
    act(() => { node.querySelector<HTMLButtonElement>('[data-testid="model-config-model-trigger:text.generate"]')!.click(); });
    await flush();
    expect(document.body.querySelectorAll('[data-nimi-model-picker-source="cloud"]')).toHaveLength(1);
    expect(refresh).toHaveBeenCalledTimes(2);

    // Switch to openai_compatible Connector -> Wire Dialect advanced options EXPANDED by default!
    await selectField(document.body, 'Cloud Connector', 'Custom Proxy');
    const compatToggle = document.body.querySelector('[data-nimi-model-config-wire-dialect-toggle="true"]') as HTMLButtonElement;
    expect(compatToggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.querySelector('[data-nimi-model-config-wire-dialect-select="true"]')).toBeTruthy();

    // Inline Custom Model ID (`direct`) entry saves CloudModelTarget with targetSource=DIRECT and a neutral source label
    const customInput = document.body.querySelector('[data-nimi-model-config-custom-model-id="true"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(customInput, 'deepseek-r2-custom');
      customInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await selectField(document.body, 'Wire Dialect', 'anthropic.messages');
    const applyCustomBtn = document.body.querySelector('[data-nimi-model-config-custom-model-apply="true"]') as HTMLButtonElement;
    act(() => { applyCustomBtn.click(); });
    await flush();

    expect(node.querySelector('[data-nimi-model-config-target-source="direct"]')?.textContent).toBe('Custom');
    expect(node.querySelector('[data-nimi-model-config-ignored-fields]')).toBeNull();
    expect(node.querySelector('[data-nimi-model-config-capability-profile="true"]')?.textContent).toContain('anthropic.messages');

    await act(async () => {
      (node.querySelector('[data-testid="model-config-save:text.generate"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(onOverwrite).toHaveBeenCalledTimes(1);
    const saved = onOverwrite.mock.calls[0]?.[0].capabilities[0];
    expect(saved?.route.oneofKind).toBe('cloud');
    if (saved?.route.oneofKind !== 'cloud') throw new Error('expected cloud intent');
    expect(saved.route.cloud.connectorRef).toBe('conn-compat');
    expect(saved.route.cloud.target).toMatchObject({
      provider: 'openai_compatible',
      modelId: 'deepseek-r2-custom',
      wireDialect: 'anthropic.messages',
      targetSource: 3,
    });
  });

  it('omits Cloud verification badges and unknown contextWindowTokens in Chinese', async () => {
    const intent = createNimiCloudAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      connectorRef: 'conn-openai',
      target: {
        provider: 'openai',
        modelId: 'gpt-5.4',
        wireDialect: 'openai.responses',
        targetSource: 'catalog',
      },
    });
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      language: 'zh-CN',
      initialCapabilityContract: 'text.generate',
      capabilities: [intent],
      effectiveSelections: [{
        capabilityContract: 'text.generate',
        state: 'ready',

        resource: {
          oneofKind: 'cloud',
          cloud: {
            connector: { connectorRef: 'conn-openai', label: 'OpenAI', provider: 'openai', state: 'ready', reasons: [] },
            target: {
              connectorRef: 'conn-openai',
              label: 'gpt-5.4',
              capabilityContract: 'text.generate',
              target: { provider: 'openai', modelId: 'gpt-5.4', wireDialect: 'openai.responses', targetSource: 'catalog' },

              capabilityProfile: { wireDialect: 'openai.responses', inputRoles: [], silentIgnoreFields: ['top_p'] },
              supportedFeatures: [],
              state: 'ready',
              reasons: [],
            },
          },
        },
        reasons: [],
      }],
    });
    expect(node.textContent).not.toMatch(/审校|已验证|未验证/);
    expect(node.textContent).toMatch(/忽略.*top_p/u);
    expect(node.querySelector('[data-nimi-model-config-target-source]')).toBeNull();
    expect(node.textContent).not.toContain('32768');
    expect(node.textContent).not.toContain('上下文窗口');
  });

  it('renders CapabilityProfile detail.{video,embed,speech,realtime} and inputRoles in summary', async () => {
    const intent = createNimiCloudAIConfigCapabilityIntent({
      capabilityContract: 'video.generate',
      connectorRef: 'conn-kling',
      target: {
        provider: 'kling',
        modelId: 'kling-v2',
        wireDialect: 'kling.async',
        targetSource: 'catalog',
      },
    });
    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      language: 'en',
      initialCapabilityContract: 'video.generate',
      capabilities: [intent],
      effectiveSelections: [{
        capabilityContract: 'video.generate',
        state: 'ready',

        resource: {
          oneofKind: 'cloud',
          cloud: {
            connector: { connectorRef: 'conn-kling', label: 'Kling', provider: 'kling', state: 'ready', reasons: [] },
            target: {
              connectorRef: 'conn-kling',
              label: 'kling-v2',
              capabilityContract: 'video.generate',
              target: { provider: 'kling', modelId: 'kling-v2', wireDialect: 'kling.async', targetSource: 'catalog' },

              capabilityProfile: {
                wireDialect: 'kling.async',
                inputRoles: [
                  { role: 'first_frame', mediaKind: 'image', minItems: 0, maxItems: 1, carrierMode: 'artifact_or_https_url', acceptedMimeTypes: ['image/png'] },
                ],
                silentIgnoreFields: [],
                detail: {
                  oneofKind: 'video',
                  video: {
                    supportedModes: ['t2v', 'i2v-first-frame'],
                    supportedResolutions: ['1080p'],
                    supportedAspectRatios: ['16:9'],
                    supportedDurationSeconds: [5, 10],
                    supportedScales: [],
                    supportsGenerateAudio: true,
                    supportsReturnLastFrame: false,
                    supportsNegativePrompt: false,
                    supportsSeed: false,
                  },
                },
              },
              supportedFeatures: [],
              state: 'ready',
              reasons: [],
            },
          },
        },
        reasons: [],
      }],
    });
    const summary = node.querySelector('[data-nimi-model-config-capability-profile="true"]')?.textContent ?? '';
    expect(summary).toContain('kling.async');
    expect(summary).toContain('first_frame:image');
    expect(summary).toContain('t2v/i2v-first-frame');
    expect(summary).toContain('1080p');
    expect(summary).toContain('5/10s');
    expect(summary).toContain('audio');
  });

  it('scopes advanced Wire Dialect picker to Runtime selectableDialects without cross-provider defaults and hides Refresh live models when callback is omitted', async () => {
    const onOverwrite = committedOverwrite();
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'cloud-connectors') {
        return {
          kind: query.kind,
          options: [
            {
              connectorRef: 'conn-openai-img',
              label: 'OpenAI Official',
              provider: 'openai',
              state: 'ready',
              reasons: [],
              selectableDialects: ['openai.images', 'openai.images_json'],
            },
          ],
          truncated: false,
        };
      }
      if (query.kind === 'cloud-targets') {
        return { kind: query.kind, options: [], truncated: false };
      }
      return { kind: query.kind, options: [], truncated: false } as never;
    });

    const node = await renderSurface(onOverwrite, vi.fn(), {
      listOptions,
      allowedRoutes: ['cloud'],
      capabilityContracts: ['image.generate'],
      initialCapabilityContract: 'image.generate',
      capabilities: [],
      effectiveSelections: [],
    });

    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:image.generate"]') as HTMLButtonElement).click();
    });
    await flush();

    await selectField(document.body, 'Cloud Connector', 'OpenAI Official');

    // An unsupported Connector has no live refresh action.
    expect(document.body.querySelector('[data-nimi-model-config-refresh-live-models="true"]')).toBeNull();

    // Expand advanced Wire Dialect dropdown and verify ONLY Runtime selectableDialects are offered.
    const toggle = document.body.querySelector('[data-nimi-model-config-wire-dialect-toggle="true"]') as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    act(() => { toggle.click(); });
    await flush();

    const trigger = document.body.querySelector('[aria-label="Wire Dialect"]') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    act(() => { trigger.click(); });
    await flush();

    const listboxId = trigger.getAttribute('aria-controls');
    const listbox = listboxId ? document.getElementById(listboxId) : null;
    expect(listbox).toBeTruthy();
    const optionLabels = Array.from(listbox!.querySelectorAll('[role="option"]'))
      .map((entry) => entry.textContent?.trim() || '');
    expect(optionLabels).toEqual([
      'Capability default',
      'openai.images',
      'openai.images_json',
    ]);
    expect(optionLabels).not.toContain('gemini.images');
    expect(optionLabels).not.toContain('dashscope.images');
  });

  it('gates Refresh live models by supportsLiveDiscovery, expands wire dialect for nimillm, and keeps catalog details neutral', async () => {
    const listOptions = vi.fn<ModelConfigListOptions>(async (query) => {
      if (query.kind === 'cloud-connectors') {
        return {
          kind: query.kind,
          options: [
            {
              connectorRef: 'conn-nimillm',
              supportsLiveDiscovery: true,
              label: 'Nimi Gateway',
              provider: 'nimillm',
              state: 'ready',
              reasons: [],
              selectableDialects: ['openai.chat_completions', 'openai.responses'],
            },
            {
              connectorRef: 'conn-no-live',
              label: 'Static Provider',
              provider: 'anthropic',
              state: 'ready',
              reasons: [],
              selectableDialects: ['anthropic.messages'],
            },
          ],
          truncated: false,
        };
      }
      if (query.kind === 'cloud-targets') {
        return {
          kind: query.kind,
          options: [
            {
              connectorRef: query.connectorRef,
              label: 'Catalog model',
              capabilityContract: query.capabilityContract,
              target: {
                provider: query.connectorRef === 'conn-nimillm' ? 'nimillm' : 'anthropic',
                modelId: 'catalog-model-1',
                wireDialect: query.connectorRef === 'conn-nimillm' ? 'openai.responses' : 'anthropic.messages',
                targetSource: 'catalog' as const,
              },
              supportedFeatures: [],
              state: 'ready' as const,
              reasons: [],
            },
          ],
          truncated: false,
        };
      }
      return { kind: query.kind, options: [], truncated: false } as never;
    });

    const node = await renderSurface(committedOverwrite(), vi.fn(), {
      listOptions,
      allowedRoutes: ['cloud'],
      capabilityContracts: ['text.generate'],
      initialCapabilityContract: 'text.generate',
      capabilities: [],
      effectiveSelections: [],
    });

    act(() => {
      (node.querySelector('[data-testid="model-config-model-trigger:text.generate"]') as HTMLButtonElement).click();
    });
    await flush();

    // 1. Select nimillm connector: Refresh live models IS shown and Wire Dialect IS expanded by default.
    await selectField(document.body, 'Cloud Connector', 'Nimi Gateway');
    expect(document.body.querySelector('[data-nimi-model-config-refresh-live-models="true"]')).toBeTruthy();
    expect(document.body.querySelector('[aria-label="Wire Dialect"]')).toBeTruthy();

    // 2. Source describes how the model was selected.
    const row = document.body.querySelector('[data-nimi-model-picker-source="cloud"]') as HTMLButtonElement;
    expect(row).toBeTruthy();
    act(() => { row.click(); });
    await flush();
    const dialogText = document.body.querySelector('[data-testid="nimi-model-picker-dialog"]')?.textContent ?? '';
    expect(dialogText).toContain('Catalog');
    expect(dialogText).not.toMatch(/verified|verification/i);

    // 3. Switch to connector where supportsLiveDiscovery returns false: Refresh live models MUST be hidden.
    await selectField(document.body, 'Cloud Connector', 'Static Provider');
    expect(document.body.querySelector('[data-nimi-model-config-refresh-live-models="true"]')).toBeNull();
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { NimiAIConfigCloudTargetOption } from '@nimiplatform/sdk/ai';
import type { NimiDesktopPortableAIProfileCatalogRecord } from '@nimiplatform/sdk/runtime';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import type { RuntimeSetupRunnerPorts } from '../src/shell/renderer/features/runtime-config/runtime-setup-task-runner.js';
import { createRuntimeSetupTaskStore, useRuntimeSetupTasks } from '../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js';

async function withRenderer(run: (ui: {
  document: Document;
  render: (element: React.ReactElement, sdk?: unknown, clock?: Pick<DesktopCanonicalRendererBindings['clock'], 'schedule'>) => Promise<void>;
  click: (selector: string) => Promise<void>;
}) => Promise<void>) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  const values = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLFormElement: dom.window.HTMLFormElement, HTMLSelectElement: dom.window.HTMLSelectElement,
    Element: dom.window.Element, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter,
    DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const testI18n = createInstance();
  await testI18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {
    runtimeConfig: { product: {
      downloadSize: 'runtimeConfig.product.downloadSize {{size}}',
      customization: { applyHintDownload: 'customization.applyHintDownload {{size}}' },
    } },
  } } } });
  const root = createRoot(dom.window.document.getElementById('root')!);
  try {
    await run({
      document: dom.window.document,
      render: async (element, sdk = {}, clock) => {
        const bindings = { app: { commands: {} }, sdk, clock } as DesktopCanonicalRendererBindings;
        await act(async () => root.render(<I18nextProvider i18n={testI18n}><DesktopRendererBindingProvider bindings={bindings}>{element}</DesktopRendererBindingProvider></I18nextProvider>));
      },
      click: async (selector) => {
        const element = dom.window.document.querySelector<HTMLElement>(selector);
        assert.ok(element, `missing ${selector}`);
        await act(async () => element.click());
      },
    });
  } finally {
    await act(async () => root.unmount());
    // Overlay focus restoration is scheduled for the next task by Radix.
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('local audit polling finishes slow pages and discards results for superseded filters', async () => {
  await withRenderer(async ui => {
    const { useAuditPageData } = await import('../src/shell/renderer/features/runtime-config/runtime-config-use-audit-page-data.js');
    const calls: string[] = [];
    let tick!: () => void;
    let finishPage!: () => void;
    const clock: Pick<DesktopCanonicalRendererBindings['clock'], 'schedule'> = {
      schedule(_delay, listener) {
        tick = () => listener({ ok: true });
        return () => {};
      },
    };
    const sdk = { localAudit: () => ({
      async listLocalAudits({ source, pageToken }: { source: string; pageToken: string }) {
        calls.push(source || pageToken || 'first');
        if (source) return { events: [{ id: source }], nextPageToken: '' };
        if (!pageToken) return { events: [{ id: 'one' }], nextPageToken: 'second' };
        await new Promise<void>(resolve => { finishPage = resolve; });
        return { events: [{ id: 'two' }], nextPageToken: '' };
      },
    }) };
    function AuditList() {
      const data = useAuditPageData(true);
      return <>
        <button onClick={() => data.setAuditSource('cloud')}>Cloud</button>
        <output>{data.loadingAudits ? 'loading' : data.auditEvents.map(event => event.id).join(',')}</output>
      </>;
    }
    const rendered = () => ui.document.querySelector('output')?.textContent;
    await ui.render(<AuditList />, sdk, clock);
    await act(async () => { tick(); tick(); });
    assert.deepEqual(calls, ['first', 'second']);
    await act(async () => { finishPage(); });
    assert.equal(rendered(), 'one,two');

    await act(async () => { tick(); });
    assert.equal(rendered(), 'loading');
    await ui.click('button');
    assert.equal(rendered(), 'cloud');
    await act(async () => { finishPage(); });
    assert.equal(rendered(), 'cloud');
    assert.deepEqual(calls, ['first', 'second', 'first', 'second', 'cloud']);
  });
});

test('transfer recovery exposes only advertised actions and reports rejected commands', async () => {
  await withRenderer(async (ui) => {
    const { TransferRecoveryControls } = await import('../src/shell/renderer/features/runtime-config/model-transfer-recovery-actions.js');
    const calls: string[] = [];
    const event = { availableActions: ['check_sync', 'view_related_transfer', 'reimport'] as const, relatedInstallSessionId: 'specific-owner' };
    const onAction = async (action: string) => { calls.push(action); if (action === 'check_sync') throw Error('owner unavailable'); };
    await ui.render(<TransferRecoveryControls event={{ ...event, availableActions: [...event.availableActions] }} onAction={onAction} />);
    await ui.click('[data-transfer-recovery="check_sync"]');
    assert.match(ui.document.body.textContent ?? '', /owner unavailable/);
    await ui.click('[data-transfer-recovery="view_related_transfer"]');
    await ui.click('[data-transfer-recovery="import_file"]');
    await ui.click('[data-transfer-recovery="import_directory"]');
    assert.deepEqual(calls, ['check_sync', 'view_related_transfer', 'import_file', 'import_directory']);
    await ui.render(<TransferRecoveryControls event={{ availableActions: ['check_sync'] }} disabled onAction={onAction} />);
    assert.equal(ui.document.querySelector('[data-transfer-recovery="view_related_transfer"]'), null);
    assert.equal(ui.document.querySelector('[data-transfer-recovery="import_file"]'), null);
    await ui.click('[data-transfer-recovery="check_sync"]');
    assert.equal(calls.length, 4);
  });
});

test('inline customization edits without writes, discards changes, and preserves edits after an apply failure', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeCapabilityCustomize } = await import('../src/shell/renderer/features/runtime-config/runtime-capability-customize.js');
    const selected = {
      loadoutId: 'current', recipeId: 'recipe', revision: 'r1', options: { useMmap: true, contextSize: 4096 },
      modelAxes: [{ slotId: 'main.text', modelAssetId: 'asset-1', expectedContentId: 'content-1', displayLabel: 'Current' }],
    } as unknown as import('@nimiplatform/sdk/runtime').NimiMachineLoadout;
    const recipe = {
      recipeId: 'recipe', defaultOptions: { useMmap: false, contextSize: 2048 },
      slots: [
        { slotId: 'main.text', displayLabel: 'Main', presence: 'required', offers: [], recommendedContentIds: ['content-1'] },
        { slotId: 'companion.mmproj', displayLabel: 'Vision', presence: 'optional-conditional', offers: [], recommendedContentIds: [] },
      ],
    } as unknown as import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe;
    const submitted: import('../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js').RuntimeSetupTaskDraft[] = [];
    const render = (disabled = false) => ui.render(<RuntimeCapabilityCustomize
      selected={selected} recipe={recipe} assets={[]} catalog={[]} disabled={disabled}
      onApply={async (draft) => { submitted.push(draft); throw new Error('Runtime is unavailable'); }}
    />);
    await render();
    const apply = () => ui.document.querySelector<HTMLButtonElement>('[data-testid="capability-customize-apply"]');
    assert.ok(ui.document.querySelector('[data-testid="loadout-model-card:main.text"]'), 'model slot card is already visible');
    assert.ok(ui.document.querySelector('input[aria-label="contextSize"]'), 'typed parameters are already visible');
    assert.equal(ui.document.querySelector<HTMLDetailsElement>('[data-testid="capability-customize-options-json"]')?.open, false);
    assert.equal(apply(), null, 'nothing is offered for applying before an edit');
    assert.equal(submitted.length, 0);
    await ui.click('input[aria-label="useMmap"]');
    assert.equal(apply()?.disabled, false);
    assert.equal(submitted.length, 0, 'editing is not an apply');
    await ui.click('[data-testid="capability-customize-discard"]');
    assert.equal(ui.document.querySelector<HTMLInputElement>('input[aria-label="useMmap"]')?.checked, true);
    assert.equal(apply(), null, 'discarding returns to the applied configuration');
    await ui.click('input[aria-label="useMmap"]');
    await ui.click('[data-testid="capability-customize-apply"]');
    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0]!.options, { useMmap: false, contextSize: 4096 });
    assert.deepEqual(submitted[0]!.axes, [{ slotId: 'main.text', modelAssetId: 'asset-1', expectedContentId: 'content-1' }]);
    assert.deepEqual(submitted[0]!.disabledOptionalSlots, ['companion.mmproj']);
    assert.match(ui.document.body.textContent ?? '', /Runtime is unavailable/);
    assert.equal(ui.document.querySelector<HTMLInputElement>('input[aria-label="useMmap"]')?.checked, false);
    assert.equal(apply()?.disabled, false, 'failed applies remain retryable');
    assert.match(
      ui.document.querySelector('[data-testid="loadout-model-card:companion.mmproj"]')?.textContent ?? '',
      /customization\.notUsed/,
      'an optional model is chosen or left unused from its own model slot card',
    );
    await render(true);
    assert.equal(apply()?.disabled, true);
    assert.equal(ui.document.querySelector('fieldset')?.disabled, true);
  });
});

test('customization enables an optional model from its version selector and explains the download before applying', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeCapabilityCustomize } = await import('../src/shell/renderer/features/runtime-config/runtime-capability-customize.js');
    // jsdom has no layout or scrolling implementation.
    ui.document.defaultView!.HTMLElement.prototype.scrollIntoView = () => {};
    const selected = {
      loadoutId: 'current', recipeId: 'recipe', revision: 'r1', options: {},
      modelAxes: [{ slotId: 'main.gguf', modelAssetId: 'asset-1', expectedContentId: 'content-1', displayLabel: 'Current' }],
    } as unknown as import('@nimiplatform/sdk/runtime').NimiMachineLoadout;
    const recipe = {
      recipeId: 'recipe', capabilityContract: 'text.generate', defaultOptions: {},
      slots: [
        { slotId: 'main.gguf', displayLabel: 'Main', presence: 'required', offers: [], recommendedContentIds: ['content-1'], conditionalFeatures: [] },
        {
          slotId: 'companion.mmproj', displayLabel: 'Vision', presence: 'optional-conditional', recommendedContentIds: [], conditionalFeatures: ['input.image'],
          offers: [{ candidate: { offerRef: 'mmproj-f16', title: 'Example 2B (F16)', variantLabel: 'mmproj-F16.gguf', installable: true, totalSizeBytes: 985654080, downloadSizeBytes: 524288000 }, applicability: 'supported' }],
        },
      ],
    } as unknown as import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe;
    const submitted: import('../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js').RuntimeSetupTaskDraft[] = [];
    await ui.render(<RuntimeCapabilityCustomize
      selected={selected} recipe={recipe} assets={[]} catalog={[]} disabled={false}
      onApply={async (draft) => { submitted.push(draft); }}
    />);
    const text = () => ui.document.body.textContent ?? '';
    assert.match(text(), /customization\.slotHelp\.inputMedia/, 'the optional model says what it adds');
    assert.match(text(), /customization\.optionsDefault/);
    const statusSlot = () => ui.document.querySelector('[data-testid="capability-customize-slot-status:companion.mmproj"]');
    assert.equal(statusSlot()?.textContent, '', 'an unused optional model shows no state but keeps its line');
    await ui.click('[data-testid="loadout-model-card:companion.mmproj"] button');
    const offerRow = ui.document.querySelector<HTMLElement>('[data-testid="loadout-model-picker:install:mmproj-f16"]');
    assert.ok(offerRow, 'inline picker exposes installable offers without nested dialog');
    assert.match(offerRow.textContent ?? '', /F16/, 'versions show exact quantization');
    assert.match(offerRow.textContent ?? '', /downloadSize 500\.0 MB/, 'transfer size is distinct from installed disk usage');
    await ui.click('[data-testid="loadout-model-picker:install:mmproj-f16"] button');
    // The state appears inside the reserved line, so the field stays put.
    assert.match(statusSlot()?.textContent ?? '', /downloadSize 500\.0 MB/, 'the chosen version states its download in the reserved line');
    assert.match(ui.document.querySelector('[data-testid="capability-customize-apply-bar"]')?.textContent ?? '', /customization\.applyHintDownload 500\.0 MB/);
    assert.equal(submitted.length, 0, 'choosing a download is not an apply');

    const unknownSizeRecipe = {
      ...recipe,
      slots: recipe.slots.map((slot) => ({
        ...slot,
        offers: slot.offers.map((offer) => ({ ...offer, candidate: { ...offer.candidate, downloadSizeBytes: undefined } })),
      })),
    };
    await ui.render(<RuntimeCapabilityCustomize
      selected={selected} recipe={unknownSizeRecipe} assets={[]} catalog={[]} disabled={false}
      onApply={async (draft) => { submitted.push(draft); }}
    />);
    assert.match(ui.document.querySelector('[data-testid="capability-customize-slot:companion.mmproj"]')?.textContent ?? '', /downloadSizeUnknown/);
    assert.match(ui.document.querySelector('[data-testid="capability-customize-apply-bar"]')?.textContent ?? '', /customization\.applyHintDownloadUnknown/);

    const textarea = ui.document.querySelector<HTMLTextAreaElement>('[data-testid="capability-customize-options-json"] textarea')!;
    const type = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(ui.document.defaultView!.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
      textarea.dispatchEvent(new ui.document.defaultView!.Event('input', { bubbles: true }));
    });
    await type('{ "contextSize": ');
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="capability-customize-apply"]')?.disabled, true, 'invalid options cannot be applied');
    assert.match(text(), /customization\.applyInvalid/);
    await type('{ "contextSize": 8192 }');
    assert.match(text(), /customization\.optionsCustomized/);
    await ui.click('[data-testid="capability-customize-apply"]');
    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0]!.preferredOffers, { 'companion.mmproj': 'mmproj-f16' });
    assert.deepEqual(submitted[0]!.disabledOptionalSlots, []);
    assert.deepEqual(submitted[0]!.options, { contextSize: 8192 });
    assert.deepEqual(submitted[0]!.axes, [{ slotId: 'main.gguf', modelAssetId: 'asset-1', expectedContentId: 'content-1' }]);
  });
});

test('customization keeps exact variant names and refuses offers that Runtime cannot install', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeLoadoutOptionsEditor } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-advanced.js');
    const offer = (variant: string, installable = true, applicability = 'supported') => ({
      candidate: { offerRef: variant, title: `Example 2B (${variant})`, variantLabel: `example-${variant}.gguf`, installable },
      applicability,
    });
    const recipe = {
      recipeId: 'recipe', defaultOptions: {}, slots: [{
        slotId: 'main.text', displayLabel: 'Main', presence: 'required', recommendedContentIds: [],
        offers: [offer('Q4_K_M'), offer('Q4_0'), offer('F16', false), offer('Q8_0', true, 'unsupported')],
      }],
    } as unknown as import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe;
    const patches: Partial<import('../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js').RuntimeSetupTaskDraft>[] = [];
    // jsdom has no layout or scrolling implementation.
    ui.document.defaultView!.HTMLElement.prototype.scrollIntoView = () => {};
    await ui.render(<RuntimeLoadoutOptionsEditor recipe={recipe} candidate={null} assets={[]} verifiedAssets={[]} onChange={(patch) => patches.push(patch)} />);
    await ui.click('[data-testid="loadout-model-card:main.text"] button');
    assert.ok(ui.document.querySelector('[data-testid="loadout-model-picker:install:Q4_K_M"]'), 'the picker must distinguish exact Q4_K_M');
    assert.ok(ui.document.querySelector('[data-testid="loadout-model-picker:install:Q4_0"]'), 'the picker must distinguish exact Q4_0');
    assert.match(ui.document.querySelector('[data-testid="loadout-model-picker:install:Q4_K_M"]')?.textContent ?? '', /Q4_K_M/);
    assert.match(ui.document.querySelector('[data-testid="loadout-model-picker:install:Q4_0"]')?.textContent ?? '', /Q4_0/);
    assert.equal(ui.document.querySelector('[data-testid="loadout-model-picker:install:F16"]'), null, 'host support does not imply installability');
    assert.equal(ui.document.querySelector('[data-testid="loadout-model-picker:install:Q8_0"]'), null, 'unsupported offers cannot be queued');
    await ui.click('[data-testid="loadout-model-picker:incompatible-toggle"]');
    assert.ok(ui.document.querySelector('[data-testid="loadout-model-picker:incompatible:F16"]'));
    assert.ok(ui.document.querySelector('[data-testid="loadout-model-picker:incompatible:Q8_0"]'));
    assert.equal(ui.document.querySelector('[data-testid="loadout-model-picker:incompatible:F16"] button'), null);
    assert.equal(patches.length, 0);
    await ui.click('[data-testid="loadout-model-picker:install:Q4_K_M"] button');
    assert.equal(patches.length, 1);
    assert.deepEqual(patches[0]?.preferredOffers, { 'main.text': 'Q4_K_M' });
  });
});

test('import previews and retries library save without any machine operation, then offers use', async () => {
  await withRenderer(async (ui) => {
    const { ProfileImportWizard } = await import('../src/shell/renderer/features/runtime-config/runtime-config-profile-import-wizard.js');
    const source = { profileId: 'shared.example', title: 'Shared example', capabilities: { 'text.generate': { route: 'local', requiredFeatures: [] } } };
    const record = { source, artifactJson: JSON.stringify(source), record: {} } as NimiDesktopPortableAIProfileCatalogRecord;
    let attempts = 0;
    let changed = 0;
    let used: NimiDesktopPortableAIProfileCatalogRecord | undefined;
    const sdk = new Proxy({}, {
      get: (_target, key) => {
        assert.equal(key, 'accountProduct', 'import must not access machine APIs');
        return () => ({ profiles: { import: async (profile: unknown) => {
          attempts += 1;
          assert.deepEqual(profile, source);
          if (attempts === 1) throw new Error('library unavailable');
          return record;
        } } });
      },
    });
    await ui.render(<ProfileImportWizard initialSourceText={JSON.stringify(source)} onClose={() => {}} onCatalogChanged={() => { changed += 1; }} onUseImported={(value) => { used = value; }} />, sdk);
    assert.ok(ui.document.querySelector('[data-testid="runtime-profile-import-summary"]'));
    assert.equal(attempts, 0);
    await ui.click('[data-testid="runtime-profile-import-save"]');
    assert.match(ui.document.body.textContent ?? '', /could not be imported/);
    assert.equal(changed, 0);
    assert.equal(used, undefined);
    await ui.click('[data-testid="runtime-profile-import-save"]');
    assert.ok(ui.document.querySelector('[data-testid="runtime-profile-import-success"]'));
    assert.equal(ui.document.activeElement?.getAttribute('data-testid'), 'runtime-profile-import-use');
    assert.equal(changed, 1);
    assert.equal(used, undefined);
    await ui.click('[data-testid="runtime-profile-import-use"]');
    assert.equal(used, record);
  });
});

test('import reads a dropped, chosen or pasted setup into a preview and changes the source without saving', async () => {
  await withRenderer(async (ui) => {
    const { ProfileImportWizard } = await import('../src/shell/renderer/features/runtime-config/runtime-config-profile-import-wizard.js');
    const win = ui.document.defaultView!;
    const source = {
      profileId: 'shared.office',
      title: 'Office setup',
      capabilities: {
        'audio.synthesize': {
          route: 'cloud', requiredFeatures: [],
          target: { provider: 'openai', modelId: 'gpt-4o-mini-tts', wireDialect: 'openai.audio_speech', targetSource: 'catalog' },
        },
        'text.generate': { route: 'local', requiredFeatures: [] },
      },
    };
    const sdk = new Proxy({}, {
      get: (_target, key) => {
        assert.equal(key, 'accountProduct', 'import must not access machine APIs');
        return () => ({ profiles: { import: async () => assert.fail('previewing never saves') } });
      },
    });
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    const summaryText = () => ui.document.querySelector('[data-testid="runtime-profile-import-summary"]')?.textContent ?? '';
    const type = async (value: string) => {
      const textarea = ui.document.querySelector('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
        textarea.dispatchEvent(new win.Event('input', { bubbles: true }));
      });
    };
    await ui.render(<ProfileImportWizard initialSourceText={null} onClose={() => {}} onCatalogChanged={() => {}} />, sdk);
    assert.ok(ui.document.querySelector('[data-testid="runtime-profile-import-file"]'), 'choosing a file is the main action');
    assert.equal(ui.document.querySelector('textarea'), null, 'pasting waits behind its own entry');

    const drop = new win.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'], files: [new win.File([JSON.stringify(source)], 'office.ai-profile.json')] } });
    await act(async () => { ui.document.querySelector('[data-testid="runtime-profile-import-drop"]')!.dispatchEvent(drop); });
    await settle();
    assert.match(summaryText(), /office\.ai-profile\.json/);
    assert.match(summaryText(), /Includes 2/);
    const rows = [...ui.document.querySelectorAll('[data-testid="runtime-profile-import-summary"] li')].map((row) => row.textContent ?? '');
    assert.equal(rows.length, 2);
    assert.match(rows[0]!, /textGenerate.*On this device/, 'uses follow the capability rail order, not file key order');
    assert.match(rows[1]!, /audioSynthesize.*Cloud service/);
    const focused = () => ui.document.activeElement?.getAttribute('data-testid') ?? ui.document.activeElement?.tagName;
    assert.equal(focused(), 'runtime-profile-import-save', 'each step hands focus to its next action');

    await ui.click('[data-testid="runtime-profile-import-change"]');
    assert.ok(ui.document.querySelector('[data-testid="runtime-profile-import-drop"]'), 'a file source returns to choosing a file');
    assert.equal(focused(), 'runtime-profile-import-file');
    const input = ui.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new win.File([JSON.stringify({ ...source, title: 'Chosen' })], 'chosen.json')] });
    await act(async () => { input.dispatchEvent(new win.Event('change', { bubbles: true })); });
    await settle();
    assert.match(summaryText(), /chosen\.json/);
    assert.equal(ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-profile-import-summary"] input')?.value, 'Chosen');

    await ui.click('[data-testid="runtime-profile-import-change"]');
    await ui.click('[data-testid="runtime-profile-import-paste-toggle"]');
    assert.equal(focused(), 'TEXTAREA');
    await type('not a setup');
    await ui.click('[data-testid="runtime-profile-import-preview"]');
    assert.match(ui.document.body.textContent ?? '', /could not be imported/);
    assert.equal(summaryText(), '');
    await type(JSON.stringify(source));
    await ui.click('[data-testid="runtime-profile-import-preview"]');
    assert.match(summaryText(), /Pasted setup/);
    await ui.click('[data-testid="runtime-profile-import-change"]');
    assert.equal(ui.document.querySelector('textarea')?.value, JSON.stringify(source), 'pasted text stays editable');
  });
});

test('cloud recommendation waits for a connection, prefills exact identity and preserves a manual replacement', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeSetupTaskCloudPanel, matchesRuntimeSetupCloudRecommendation } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-cloud.js');
    const { createSetupAccountStore, setupAccount } = await import('./helpers/setup-task-account.js');
    const store = createRuntimeSetupTaskStore({ storage: null, accountStore: createSetupAccountStore(setupAccount('acct')) });
    const recommendation = {
      target: {
        provider: 'openai',
        modelId: 'shared-model',
        wireDialect: 'openai.responses',
        targetSource: 'catalog' as const,
      },
    };
    const task = store.createTask({ capabilityContract: 'text.generate', source: { kind: 'app', ownerAppId: 'chat', accountId: 'acct' } });
    store.updateTask(task.taskId, () => ({ draft: { route: 'cloud', cloudRecommendation: recommendation } }));
    const targets = [
      {
        connectorRef: 'connection-1',
        label: 'Recommended model',
        capabilityContract: 'text.generate',
        supportedFeatures: [],
        state: 'ready',
        reasons: [],
        target: { provider: 'openai', modelId: 'shared-model', wireDialect: 'openai.responses', targetSource: 'catalog' },
      },
      {
        connectorRef: 'connection-1',
        label: 'Another model',
        capabilityContract: 'text.generate',
        supportedFeatures: [],
        state: 'ready',
        reasons: [],
        target: { provider: 'openai', modelId: 'alternative', wireDialect: 'openai.responses', targetSource: 'discovered' },
      },
    ] as NimiAIConfigCloudTargetOption[];
    assert.equal(matchesRuntimeSetupCloudRecommendation(targets[0]!, recommendation), true);
    assert.equal(
      matchesRuntimeSetupCloudRecommendation(
        { ...targets[0]!, target: { ...recommendation.target, wireDialect: 'openai.chat_completions' } },
        recommendation,
      ),
      false,
    );
    let targetQueries = 0;
    const owner = {
      listOptions: async (query: { kind: string; search?: string }) => {
        if (query.kind === 'cloud-connectors') return { kind: 'cloud-connectors', options: [{ connectorRef: 'connection-1', label: 'My connection', provider: 'example', state: 'ready', reasons: [] }] };
        targetQueries += 1;
        return { kind: 'cloud-targets', options: query.search === 'no-such-model' ? [] : [...targets, targets[1]!] };
      },
    };
    const ports = { aiConfigForSource: () => owner } as unknown as RuntimeSetupRunnerPorts;
    function Panel() {
      const snapshot = useRuntimeSetupTasks(store);
      return <RuntimeSetupTaskCloudPanel task={snapshot.tasks[0]!} store={store} ports={ports} onBusyChange={() => {}} />;
    }
    await ui.render(<Panel />);
    assert.equal(targetQueries, 0);
    assert.equal(store.getTask(task.taskId)?.draft?.cloudConnectorRef, undefined);
    await ui.click('[data-testid="runtime-setup-cloud-connector:connection-1"] input');
    assert.equal(targetQueries, 1);
    assert.equal(ui.document.querySelectorAll('[data-testid^="runtime-setup-cloud-target:"]').length, 2, 'duplicate exact targets must not create duplicate React keys');
    assert.equal(ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-target:Recommended model"] input')?.checked, true);
    await ui.click('[data-testid="runtime-setup-cloud-target:Another model"] input');
    assert.equal(ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-target:Another model"] input')?.checked, true);
    assert.match(ui.document.body.textContent ?? '', /instead of the shared recommendation/);
    // An unrelated task update re-renders the panel without replacing the choice.
    await act(async () => { store.updateTask(task.taskId, () => ({ nextAction: 'choose-model' })); });
    assert.equal(ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-target:Another model"] input')?.checked, true);
    assert.equal(store.getTask(task.taskId)?.draft?.cloudTargetLabel, 'Another model');
    const search = ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(ui.document.defaultView!.HTMLInputElement.prototype, 'value')!.set!.call(search, 'no-such-model');
      search.dispatchEvent(new ui.document.defaultView!.Event('input', { bubbles: true }));
    });
    assert.equal(ui.document.querySelectorAll('[data-testid^="runtime-setup-cloud-target:"]').length, 0);
    assert.match(ui.document.body.textContent ?? '', /No matching models/);
    assert.match(ui.document.querySelector('[data-testid="runtime-setup-cloud-selected"]')?.textContent ?? '', /Another model/);
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-cloud-save"]')?.disabled, false,
      'filtering other models must not disable saving the selected exact target');
    targets[1] = {
      ...targets[1]!,
      target: { provider: 'openai', modelId: 'alternative', wireDialect: 'openai.responses', targetSource: 'discovered' },
    };
    await ui.render(<Panel key="reopen" />);
    assert.equal(ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-target:Another model"] input')?.checked, true, 'reopening preserves the selected target');
  });
});

test('a reopened Profile uses exactly the displayed cloud target, never a stale stored key', async () => {
  await withRenderer(async (ui) => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
    const { RuntimeProfileTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-profile-task-view.js');
    const { createSetupAccountStore, setupAccount } = await import('./helpers/setup-task-account.js');
    const accountStore = createSetupAccountStore(setupAccount('acct'));
    const store = createRuntimeSetupTaskStore({ storage: null, accountStore });
    const task = store.createTask({ capabilityContract: 'text.generate', source: { kind: 'app', ownerAppId: 'chat', accountId: 'acct' } });
    store.updateTask(task.taskId, () => ({ draft: { route: 'cloud', profileUseId: 'setup' } }));
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
    const commits: string[] = [];
    const connector = { connectorRef: 'first', label: 'My connection', provider: 'openai', state: 'ready', reasons: [] };
    const target = {
      connectorRef: 'first', label: 'Catalog model', capabilityContract: 'text.generate', state: 'ready', reasons: [], supportedFeatures: [],
      target: { provider: 'openai', modelId: 'standard', targetSource: 'catalog', wireDialect: 'openai.responses' },
    };
    const owner = {
      listOptions: async ({ kind }: { kind: string }) => ({
        kind, options: kind === 'cloud-connectors' ? [connector, { ...connector, connectorRef: 'second' }] : [target],
      }),
      get: async () => ({ revision: '0', config: null, effectiveSelections: [] }),
      overwrite: async (input: { capabilities: { route: { cloud: { target: { modelId: string } } } }[] }) => {
        commits.push(input.capabilities[0]!.route.cloud.target.modelId);
        return { outcome: 'committed', config: { capabilities: input.capabilities }, revision: '1' };
      },
    };
    const ports = { aiConfigForSource: () => owner, account: { current: async () => setupAccount('acct') } } as unknown as RuntimeSetupRunnerPorts;
    const render = (key: number) => ui.render(<QueryClientProvider client={client}><AppStoreProvider store={accountStore}>
      <RuntimeProfileTaskView key={key} inventoryEnabled={false} useId="setup" disabled={false} store={store} ports={ports}
        onOpenDetail={() => {}} onCloseDetail={() => {}} onClose={() => {}} onReturn={() => {}} />
    </AppStoreProvider></QueryClientProvider>, {});
    const confirm = () => ui.document.querySelector<HTMLButtonElement>('[data-testid="ai-profile-confirm-use"]')!;
    await render(0);
    await ui.click('[data-testid="runtime-setup-cloud-connector:first"] input');
    await ui.click('[data-testid="runtime-setup-cloud-target:Catalog model"] input');
    assert.equal(confirm().disabled, false);
    target.state = 'blocked';
    await render(1);
    assert.equal(confirm().disabled, true);
    await ui.click('[data-testid="runtime-setup-cloud-connector:second"] input');
    assert.equal(confirm().disabled, true);
    const input = ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-cloud-custom-model-id"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'custom-model');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await ui.click('[data-testid="runtime-setup-cloud-custom-apply"]');
    await render(2);
    assert.match(ui.document.querySelector('[data-testid="runtime-setup-cloud-selected"]')?.textContent ?? '', /custom-model/);
    assert.equal(confirm().disabled, false);
    await act(async () => confirm().click());
    assert.deepEqual(commits, ['custom-model']);
    client.clear();
  });
});

test('model loading failure has an in-place retry and is distinct from an empty catalog', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { createSetupAccountStore, setupAccount } = await import('./helpers/setup-task-account.js');
    const store = createRuntimeSetupTaskStore({ storage: null, accountStore: createSetupAccountStore(setupAccount('acct')) });
    const task = store.createTask({ capabilityContract: 'text.generate', source: { kind: 'runtime', accountId: 'acct' } });
    let attempts = 0;
    const ports = { loadouts: { listRecipes: async () => { attempts += 1; if (attempts === 1) throw new Error('Runtime disconnected'); return []; } } } as unknown as RuntimeSetupRunnerPorts;
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={ports} onClose={() => {}} />);
    assert.match(ui.document.body.textContent ?? '', /Models could not be loaded/);
    assert.doesNotMatch(ui.document.body.textContent ?? '', /No models are available/);
    const retry = Array.from(ui.document.querySelectorAll('button')).find((button) => button.textContent === 'Retry');
    assert.ok(retry);
    await act(async () => retry.click());
    assert.equal(attempts, 2);
    assert.match(ui.document.body.textContent ?? '', /No models are available/);
    assert.doesNotMatch(ui.document.body.textContent ?? '', /Models could not be loaded/);
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-review"]'), null);
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-prepare-and-use"]'), null);
  });
});

async function setupReviewFixture(recipeCount = 1) {
  const { createSetupAccountStore, setupAccount } = await import('./helpers/setup-task-account.js');
  const store = createRuntimeSetupTaskStore({ storage: null, accountStore: createSetupAccountStore(setupAccount('acct')) });
  const task = store.createTask({ capabilityContract: 'text.generate', source: { kind: 'runtime', accountId: 'acct' } });
  const recipes = Array.from({ length: recipeCount }, (_, index) => ({
    recipeId: `recipe-${index}`, title: `Model ${index}`, capabilityContract: 'text.generate',
    defaultOptions: { contextSize: 4096 }, applicability: 'supported', slots: [],
  }));
  let candidate: unknown;
  let proposed: Record<string, unknown>;
  const writes: string[] = [];
  const ports = {
    loadouts: {
      listRecipes: async () => recipes,
      get: async () => ({ loadouts: candidate ? [candidate] : [], selections: [], selectionRevisions: {} }),
      prepare: async (input: Record<string, unknown>) => { writes.push('prepare'); proposed = input; return { prepareId: 'proposal' }; },
      commit: async () => { writes.push('commit-candidate'); candidate = { ...proposed, loadoutId: 'candidate', revision: 'r1' }; return { loadoutId: 'candidate', revision: 'r1' }; },
      select: async () => { writes.push('select'); throw new Error('Unexpected selection before confirmation'); },
    },
    environment: { resolveEnvironmentPlan: async () => ({ planId: 'environment', dependencies: [] }) },
    install: { install: async () => { writes.push('download'); throw new Error('Unexpected download before confirmation'); } },
    aiConfigForSource: () => null,
    account: { current: () => setupAccount('acct') },
    now: () => '2026-09-24T00:00:00Z',
  } as unknown as RuntimeSetupRunnerPorts;
  return { store, task, ports, writes };
}

test('returning from the model market refreshes an automatic loadout name and preserves a typed name', async () => {
  await withRenderer(async ui => {
    const { SavedConfigsView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-loadouts.js');
    const { LOADOUT_DISPLAY_NAME_SOURCE_PROVENANCE_KEY } = await import('../src/shell/renderer/features/runtime-config/runtime-config-loadout-model-display.js');
    const { TooltipProvider } = await import('@nimiplatform/kit/ui');
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    type Props = React.ComponentProps<typeof SavedConfigsView>;
    const queryClient = new QueryClient();
    let installed = false;
    const recipe = (): import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe => ({
      recipeId: 'text', title: 'Text recipe', capabilityContract: 'text.generate', revision: 'r1',
      implementation: { implementationId: 'local.text', driverId: 'text', driverDialect: 'text/v1' },
      defaultOptions: {}, recommendedOptions: {}, implementationSupportedFeatures: [], applicability: 'supported', reasons: [],
      slots: [{ slotId: 'main.gguf', displayLabel: 'Model', presence: 'required',
        applicability: 'supported', reasons: [], modelContract: {}, conditionalFeatures: [],
        recommendedContentIds: [], recommendedVariantIds: [], offers: [{
          applicability: 'supported', reasons: [], installedModelAssetId: installed ? 'asset-q6' : undefined,
          candidate: { offerRef: 'offer-q6', title: 'gemma-4-e2b-it-local (Q6_K)', variantLabel: 'gemma-4-E2B-it-Q6_K.gguf',
            description: '', installable: true, installed, sourceLabel: 'Catalog', verified: true, tags: [], categories: [] },
        }] }],
    });
    const prepared: import('@nimiplatform/sdk/runtime').NimiPrepareLoadoutInput[] = [];
    const loadouts = {
      get: async () => ({ loadouts: [], selections: [], selectionRevisions: {} }),
      listRecipes: async () => [recipe()],
      prepare: async (input: typeof prepared[number]) => { prepared.push(input); return { prepareId: 'proposal' }; },
      commit: async () => ({ loadoutId: 'saved' }),
    };
    const sdk = {
      machineProduct: () => ({ local: { loadouts } }),
      localEnvironmentRpc: () => ({
        listModelAssets: async () => ({ assets: installed ? [{
          modelAssetId: 'asset-q6', contentId: 'sha256:' + 'a'.repeat(64), contentVerified: true, files: [],
          displayName: 'gemma-4-e2b-it-local (Q6_K)', entry: 'gemma-4-E2B-it-Q6_K.gguf',
        }] : [] }),
        listVerifiedAssets: async () => ({ assets: [] }),
      }),
    };
    const nameField = () => ui.document.querySelector<HTMLInputElement>('[role="dialog"] label input')!;
    const win = ui.document.defaultView!;
    win.HTMLElement.prototype.scrollIntoView = () => {};
    for (const typedName of [undefined, 'My setup']) {
      let market: Parameters<Props['onOpenModelMarket']>[0] | undefined;
      const render = (navigationContext: Props['navigationContext']) => ui.render(
        <QueryClientProvider client={queryClient}><TooltipProvider>
          <SavedConfigsView initialCreate capabilityContract="text.generate" navigationContext={navigationContext}
            onPrepareLoadout={() => { throw new Error('The selected file is already installed.'); }}
            onBack={() => {}} onOpenModelMarket={context => { market = context; }} />
        </TooltipProvider></QueryClientProvider>, sdk);
      installed = false;
      await render(null);
      await ui.click('[data-testid="create-recipe:text"]');
      assert.equal(nameField().value, 'Text recipe');
      if (typedName !== undefined) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(nameField(), typedName);
          nameField().dispatchEvent(new win.Event('input', { bubbles: true }));
        });
      }
      await ui.click('[data-testid="loadout-model-card:main.gguf"] button');
      await ui.click('[data-testid="loadout-model-picker:inspect:offer-q6"]');
      assert.ok(market?.kind === 'slot');
      await ui.render(<></>);
      installed = true;
      await render({ ...market, autoSelectOfferRef: market.candidate.offerRef });
      assert.equal(nameField().value, typedName ?? 'Gemma 4 2B · Q6');
      const save = [...ui.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
        .find(button => button.textContent === 'runtimeConfig.loadouts.commit');
      assert.ok(save);
      await act(async () => save.click());
      const input = prepared.pop();
      assert.equal(input?.displayName, typedName ?? 'Gemma 4 2B · Q6');
      assert.equal(input?.provenance?.[LOADOUT_DISPLAY_NAME_SOURCE_PROVENANCE_KEY], typedName === undefined ? 'auto' : 'user');
      await ui.render(<></>);
    }
  });
});

test('saved setup actions open review for the exact loadout and chosen variant without direct installation', async () => {
  await withRenderer(async ui => {
    const { SavedConfigsView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-loadouts.js');
    const { TooltipProvider } = await import('@nimiplatform/kit/ui');
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const queryClient = new QueryClient();
    const model = {
      slotId: 'main.gguf', displayLabel: 'Model', presence: 'required', conditionalFeatures: [],
      applicability: 'supported', reasons: [], modelContract: {}, recommendedContentIds: [], recommendedVariantIds: [],
      offers: ['first', 'picked'].map(offerRef => ({
        applicability: 'supported', reasons: [], candidate: { offerRef, title: offerRef, variantLabel: offerRef,
          installable: true, installed: false, verified: true, sourceLabel: 'Catalog', tags: [], categories: [] },
      })),
    };
    const recipe = { recipeId: 'text', title: 'Text recipe', capabilityContract: 'text.generate', revision: 'r1',
      implementation: { implementationId: 'local.text', driverId: 'text', driverDialect: 'text/v1' },
      applicability: 'supported', defaultOptions: {}, recommendedOptions: {}, slots: [model], reasons: [] };
    const saved = {
      loadoutId: 'saved', capabilityContract: recipe.capabilityContract, recipeId: 'text', recipeRevision: 'r1',
      revision: 'saved-r4', displayName: 'Custom setup', options: { contextSize: 8192 }, provenance: {},
      modelAxes: [{ ...model, resolution: 'unresolved', modelAssetId: '', expectedContentId: '' }],
      validationState: 'unresolved', implementation: recipe.implementation, textBehaviors: [],
      configuredFeatures: [], implementationSupportedFeatures: [], recipeCustody: [], reasons: [],
    };
    const writes: string[] = [];
    const sdk = {
      machineProduct: () => ({ local: { loadouts: {
        get: async () => ({ loadouts: [saved], selections: [], selectionRevisions: {} }),
        listRecipes: async () => [recipe],
        update: async () => { writes.push('update'); },
      } } }),
      localEnvironmentRpc: () => ({
        listModelAssets: async () => ({ assets: [] }), listVerifiedAssets: async () => ({ assets: [] }),
        install: async () => { writes.push('install'); },
      }),
    };
    const reviews: unknown[] = [];
    ui.document.defaultView!.HTMLElement.prototype.scrollIntoView = () => {};
    const show = (id?: string) => ui.render(<QueryClientProvider client={queryClient}><TooltipProvider>
      <SavedConfigsView key={id ?? 'list'} initialLoadoutId={id} navigationContext={null}
        onBack={() => {}} onOpenModelMarket={() => {}} onPrepareLoadout={(loadout, choices) => reviews.push([loadout, choices])} />
    </TooltipProvider></QueryClientProvider>, sdk);
    await show();
    await ui.click('[data-testid="loadout-install-recommended:saved"]');
    await show('saved');
    await ui.click('[data-testid="loadout-model-card:main.gguf"] button');
    await ui.click('[data-testid="loadout-model-picker:install:picked"] button');
    assert.deepEqual(reviews, [[saved, undefined], [saved, { 'main.gguf': 'picked' }]]);
    assert.deepEqual(writes, []);
  });
});

test('one supported recipe opens a review in place without selecting or downloading, even when ready', async () => {
  await withRenderer(async ui => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { store, task, ports, writes } = await setupReviewFixture();
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={ports} embedded onClose={() => {}} />);
    assert.equal(store.getTask(task.taskId)?.status, 'review');
    assert.deepEqual(writes, ['prepare', 'commit-candidate']);
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-recipes"]'), null);
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-hero-title"]'), null);
    assert.ok(ui.document.querySelector('[data-testid="runtime-setup-review-impact"]'));
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-task-prepare-and-use"]')?.disabled, false);
    await ui.click('button[data-testid="runtime-setup-task-advanced"]');
    assert.equal(store.getTask(task.taskId)?.status, 'review');
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-task-prepare-and-use"]')?.disabled, true);
    await ui.click('button[data-testid="runtime-setup-task-advanced"]');
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-task-prepare-and-use"]')?.disabled, false);
    assert.deepEqual(writes, ['prepare', 'commit-candidate']);
  });
});

test('an unavailable managed environment keeps the embedded confirmation disabled', async () => {
  await withRenderer(async ui => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { createNimiError } = await import('@nimiplatform/sdk/types');
    const { store, task, ports, writes } = await setupReviewFixture();
    const unavailablePorts = {
      ...ports,
      environment: { ...ports.environment, resolveEnvironmentPlan: async () => {
        throw createNimiError({ message: 'No managed environment', reasonCode: 'AI_LOADOUT_DRIVER_UNAVAILABLE', source: 'runtime' });
      } },
    };
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={unavailablePorts} embedded onClose={() => {}} />);
    assert.equal(store.getTask(task.taskId)?.status, 'review');
    assert.ok(ui.document.querySelector('[data-testid="runtime-setup-environment-unavailable"]'));
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-task-prepare-and-use"]')?.disabled, true);
    await ui.click('[data-testid="runtime-setup-task-prepare-and-use"]');
    assert.deepEqual(writes, ['prepare', 'commit-candidate']);
  });
});

test('a recipe without a download keeps imported-file choices in the draft until review', async () => {
  await withRenderer(async ui => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { store, task, ports, writes } = await setupReviewFixture();
    const recipe = (await ports.loadouts.listRecipes('text.generate'))[0]!;
    const importPorts = {
      ...ports,
      loadouts: { ...ports.loadouts, listRecipes: async () => [{ ...recipe, slots: [{
        slotId: 'main.gguf', displayLabel: 'Main model', presence: 'required', offers: [], reasons: [],
        recommendedContentIds: [], recommendedVariantIds: [],
      }] }] },
    } as unknown as RuntimeSetupRunnerPorts;
    const sdk = { localEnvironmentRpc: () => ({
      listModelAssets: async () => ({ assets: [], nextPageToken: '' }),
      listVerifiedAssets: async () => ({ assets: [], nextPageToken: '' }),
    }) };
    let imports = 0;
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={importPorts} embedded onClose={() => {}} onImportModelFiles={() => { imports += 1; }} />, sdk);
    assert.equal(store.getTask(task.taskId)?.status, 'draft');
    assert.equal(store.getTask(task.taskId)?.candidateLoadoutId, undefined);
    assert.deepEqual(writes, []);
    const panel = ui.document.querySelector('[data-testid="runtime-setup-imported-files"]')!;
    assert.ok(panel.querySelector('[data-testid="runtime-setup-task-advanced"]'));
    const importButton = Array.from(panel.querySelectorAll('button')).find(button => button.textContent === 'Import model files');
    assert.ok(importButton);
    await act(async () => importButton.click());
    assert.equal(imports, 1);
    assert.deepEqual(writes, []);
    await ui.click('[data-testid="runtime-setup-task-review"]');
    assert.equal(store.getTask(task.taskId)?.status, 'review');
    assert.deepEqual(writes, ['prepare', 'commit-candidate']);
    assert.ok(ui.document.querySelector('[data-testid="runtime-setup-unavailable"]'));
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-task-prepare-and-use"]')?.disabled, true);
  });
});

test('several recipes remain an explicit choice and each choice goes straight to review', async () => {
  await withRenderer(async ui => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { store, task, ports, writes } = await setupReviewFixture(2);
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={ports} onClose={() => {}} />);
    assert.deepEqual(writes, []);
    assert.equal(ui.document.querySelectorAll('input[type="radio"]').length, 0);
    await ui.click('[data-testid="runtime-setup-task-recipe:recipe-1"] button');
    assert.equal(store.getTask(task.taskId)?.draft?.recipeId, 'recipe-1');
    assert.equal(store.getTask(task.taskId)?.status, 'review');
    assert.deepEqual(writes, ['prepare', 'commit-candidate']);
  });
});

test('missing-file recovery offers import and an explicit replacement review without automatic use', async () => {
  await withRenderer(async ui => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { store, task, ports, writes } = await setupReviewFixture();
    store.updateTask(task.taskId, () => ({
      status: 'failed', draft: { recipeId: 'recipe-0', axes: [{ slotId: 'main', modelAssetId: 'missing', expectedContentId: 'original' }] },
      failure: { stage: 'create-candidate', reasonCode: 'AI_LOADOUT_MODEL_ASSET_NOT_FOUND', message: 'missing' },
    }));
    let imports = 0;
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={ports} embedded onImportModelFiles={() => { imports += 1; }} onClose={() => {}} />);
    assert.deepEqual(writes, []);
    assert.match(ui.document.body.textContent ?? '', /Choose a model to repair setup/);
    await ui.click('[data-testid="runtime-setup-import-files"]');
    assert.equal(imports, 1);
    await ui.click('[data-testid="runtime-setup-task-retry"]');
    assert.equal(store.getTask(task.taskId)?.status, 'review');
    assert.equal(store.getTask(task.taskId)?.draft?.axes, undefined);
    assert.deepEqual(writes, ['prepare', 'commit-candidate']);
  });
});

test('retrying a saved setup with a missing file keeps the current configuration and reviews its impact', async () => {
  await withRenderer(async ui => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { store, task, ports, writes } = await setupReviewFixture();
    const original = { loadoutId: 'original', capabilityContract: task.capabilityContract, recipeId: 'recipe-0',
      displayName: 'Original setup', revision: 'rev-2', modelAxes: [], options: { contextSize: 8192 } };
    store.updateTask(task.taskId, () => ({
      candidateLoadoutId: original.loadoutId, candidateRevisionBaseline: original.revision,
      status: 'failed', draft: { recipeId: original.recipeId, route: 'local', options: original.options },
      failure: { stage: 'prepare', reasonCode: 'AI_LOADOUT_MODEL_ASSET_NOT_FOUND', message: 'missing' },
    }));
    const current: RuntimeSetupRunnerPorts = { ...ports, loadouts: { ...ports.loadouts,
      get: async () => ({
        loadouts: [original as never],
        selections: [{ capabilityContract: task.capabilityContract, loadoutId: original.loadoutId, effectiveDefaults: {} }],
        selectionRevisions: { [task.capabilityContract]: 'selection-1' },
      }),
    } };
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={current} embedded onClose={() => {}} />);
    await ui.click('[data-testid="runtime-setup-task-retry"]');
    assert.equal(store.getTask(task.taskId)?.status, 'review');
    assert.equal(store.getTask(task.taskId)?.candidateLoadoutId, original.loadoutId);
    assert.deepEqual(store.getTask(task.taskId)?.draft?.options, original.options);
    assert.match(ui.document.querySelector('[data-testid="runtime-setup-review-impact"]')!.textContent!, /reviewCurrentImpact/);
    assert.deepEqual(writes, []);
  });
});

test('read-only setup never auto-creates a candidate', async () => {
  await withRenderer(async ui => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { store, task, ports, writes } = await setupReviewFixture();
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={ports} disabled onClose={() => {}} />);
    assert.equal(store.getTask(task.taskId)?.status, 'draft');
    assert.deepEqual(writes, []);
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-task-recipe:recipe-0"] button')?.disabled, true);
  });
});

test('model settings stay scoped to the chosen configuration and protect unapplied changes', async () => {
  await withRenderer(async ui => {
    const { RuntimeCapabilityDetail } = await import('../src/shell/renderer/features/runtime-config/runtime-capability-detail.js');
    const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
    const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
    const { TooltipProvider } = await import('@nimiplatform/kit/ui');
    const appStore = createAppStore();
    const current = { loadoutId: 'current', recipeId: 'recipe-a', capabilityContract: 'text.generate', displayName: 'Current model', modelAxes: [], options: { useMmap: true }, validationState: 'configured' } as unknown as import('@nimiplatform/sdk/runtime').NimiMachineLoadout;
    const saved = { ...current, loadoutId: 'saved-version', recipeId: 'recipe-b', displayName: 'My saved version', options: { useMmap: true, contextSize: 4096 } };
    const recipe = (recipeId: string, applicability = 'supported') => ({ recipeId, title: recipeId, capabilityContract: 'text.generate', implementationSupportedFeatures: [], slots: [], applicability, defaultOptions: { useMmap: true } }) as unknown as import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe;
    const uses: unknown[][] = [];
    const applies: unknown[][] = [];
    let failApply = true;
    const props: React.ComponentProps<typeof RuntimeCapabilityDetail> = {
      capability: 'text.generate', selected: current, loadouts: [current, saved],
      recipes: [recipe('recipe-b'), recipe('recipe-a'), recipe('new'), recipe('unsupported', 'unsupported')], catalog: [], assets: [],
      libraryLoading: false, libraryError: false, status: { state: 'ready', replacement: false }, taskModel: '',
      section: 'models', onSection: () => {}, busy: false, disabled: false, navigationContext: null,
      onTask: () => {}, onDiagnostics: () => {}, onModelMarket: () => {},
      onStart: async () => { throw Error('Opening settings must not create a task'); },
      onSelectLoadout: async (loadout) => { uses.push([loadout]); },
      onEnable: async (...args) => { uses.push(args); },
      onApplyCustomization: async (...args) => { applies.push(args); if (failApply) throw Error('Runtime is unavailable'); },
    };
    const render = async (overrides: Partial<typeof props> = {}) => ui.render(<AppStoreProvider store={appStore}><TooltipProvider><RuntimeCapabilityDetail {...props} {...overrides} /></TooltipProvider></AppStoreProvider>);
    await render();
    assert.equal(ui.document.querySelector('[role="tablist"]'), null);
    assert.equal(ui.document.querySelector('[data-testid="capability-saved-loadout-list"] > article')?.getAttribute('data-testid'), 'capability-loadout:current');
    assert.equal(ui.document.querySelectorAll('[data-testid="capability-loadout:current"]').length, 1);
    assert.equal(ui.document.querySelectorAll('[data-testid="capability-loadout:saved-version"]').length, 1);
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="capability-model-settings:unsupported"]')?.disabled, true);
    const trigger = ui.document.querySelector<HTMLButtonElement>('[data-testid="capability-config-settings:saved-version"]')!;
    trigger.focus();
    await ui.click('[data-testid="capability-config-settings:saved-version"]');
    const dialog = () => ui.document.querySelector('[data-testid="capability-model-settings"]');
    assert.equal(dialog()?.querySelector('[data-testid="capability-settings-content"]')?.getAttribute('data-loadout-id'), 'saved-version');
    assert.match(dialog()?.textContent ?? '', /My saved version/);
    assert.match(dialog()?.textContent ?? '', /settings.otherScope/);
    assert.deepEqual(applies, []);
    assert.deepEqual(uses, []);
    await ui.click('[data-testid="capability-model-settings"] [data-testid="nimi-overlay-close"]');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.equal(dialog(), null);
    assert.equal(ui.document.activeElement, trigger);

    await ui.click('[data-testid="capability-config-settings:saved-version"]');
    await ui.click('input[aria-label="useMmap"]');
    await ui.click('[data-testid="capability-model-settings"] [data-testid="nimi-overlay-close"]');
    assert.match(ui.document.body.textContent ?? '', /settings.discardTitle/, 'dismissal protects the draft');
    await act(async () => [...ui.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent?.includes('keepEditing'))!.click());
    assert.equal(ui.document.querySelector<HTMLInputElement>('input[aria-label="useMmap"]')?.checked, false);
    await ui.click('[data-testid="capability-customize-apply"]');
    assert.equal(applies[0]?.[1], saved, 'the exact non-default configuration is submitted');
    assert.equal((applies[0]?.[0] as { recipeId: string }).recipeId, 'recipe-b');
    assert.match(dialog()?.textContent ?? '', /Runtime is unavailable/);
    assert.equal(ui.document.querySelector<HTMLInputElement>('input[aria-label="useMmap"]')?.checked, false);
    failApply = false;
    await ui.click('[data-testid="capability-customize-apply"]');
    assert.equal(dialog(), null);

    await ui.click('[data-testid="capability-model-settings:new"]');
    assert.equal(dialog()?.querySelector('[data-testid="capability-settings-content"]')?.getAttribute('data-loadout-id'), null);
    await ui.click('input[aria-label="useMmap"]');
    await ui.click('[data-testid="capability-customize-apply"]');
    assert.equal((applies.at(-1)?.[0] as { recipeId: string }).recipeId, 'new');
    assert.equal(applies.at(-1)?.[1], undefined, 'a new recipe never borrows the current configuration');

    await ui.click('[data-testid="capability-config-settings:current"]');
    await ui.click('input[aria-label="useMmap"]');
    const count = applies.length;
    await ui.click('[data-testid="capability-customize-discard"]');
    assert.match(ui.document.body.textContent ?? '', /settings.discardTitle/, 'cancel protects unsaved edits');
    await act(async () => [...ui.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent?.includes('customization.discard'))!.click());
    assert.equal(dialog(), null);
    assert.equal(applies.length, count, 'cancel never applies');
    assert.deepEqual(uses, []);
    const second = { ...saved, loadoutId: 'second-version' };
    await render({ loadouts: [current, saved, second] });
    // Each saved Loadout is its own first-class card with a direct Customize entry (no card-in-card chooser).
    assert.ok(ui.document.querySelector('[data-testid="capability-loadout:second-version"]'));
    await ui.click('[data-testid="capability-config-settings:second-version"]');
    assert.match(dialog()?.textContent ?? '', /My saved version/);
    await ui.click('input[aria-label="useMmap"]');
    await ui.click('[data-testid="capability-customize-apply"]');
    assert.equal(applies.at(-1)?.[1], second);
    await render({ disabled: true });
    assert.equal(ui.document.querySelector<HTMLButtonElement>('[data-testid="capability-config-settings:saved-version"]')?.disabled, true);
  });
});

test('the model workspace offers import above a long model list without starting a setup', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeCapabilityDetail } = await import('../src/shell/renderer/features/runtime-config/runtime-capability-detail.js');
    const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
    const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
    const { TooltipProvider } = await import('@nimiplatform/kit/ui');
    const appStore = createAppStore();
    const recipes = Array.from({ length: 8 }, (_, index) => ({
      recipeId: `recipe-${index}`, title: `recipe-${index}`, capabilityContract: 'audio.transcribe',
      implementationSupportedFeatures: [], slots: [], applicability: 'supported',
    }) as unknown as import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe);
    const opened: string[] = [];
    const props: React.ComponentProps<typeof RuntimeCapabilityDetail> = {
      capability: 'audio.transcribe', loadouts: [], recipes, catalog: [], assets: [],
      libraryLoading: false, libraryError: false, status: { state: 'unset', replacement: false }, taskModel: '',
      section: 'models', onSection: () => {}, busy: false, disabled: false, navigationContext: null,
      onTask: () => {}, onDiagnostics: () => {}, onModelMarket: () => {},
      onStart: async () => { throw new Error('Importing must not start a setup'); },
      onEnable: async () => { throw new Error('Importing must not enable a model'); },
      onApplyCustomization: async () => {},
      onModelFiles: () => { opened.push('files'); },
      onImportModelFiles: () => { opened.push('import'); },
    };
    const render = (overrides: Partial<typeof props> = {}) => ui.render(
      <AppStoreProvider store={appStore}><TooltipProvider><RuntimeCapabilityDetail {...props} {...overrides} /></TooltipProvider></AppStoreProvider>,
    );
    await render();
    const importButton = ui.document.querySelector('[data-testid="capability-models-import"]');
    const firstModel = ui.document.querySelector('[data-testid="capability-model:recipe-0"]');
    assert.ok(importButton && firstModel);
    assert.ok(importButton.compareDocumentPosition(firstModel) & Node.DOCUMENT_POSITION_FOLLOWING, 'import comes before the model list');
    assert.ok(ui.document.querySelector('input[aria-label="runtimeConfig.product.searchModels"]'), 'search and import share the header');
    const detailText = ui.document.querySelector('[data-testid="ai-capability-detail:audio.transcribe"]')?.textContent ?? '';
    assert.equal(detailText.match(/product\.importModel/g)?.length, 1, 'no second import entry below the list');
    await ui.click('[data-testid="capability-models-import"]');
    assert.deepEqual(opened, ['import'], 'the direct import entry opens the import menu');

    await render({ onImportModelFiles: undefined });
    await ui.click('[data-testid="capability-models-import"]');
    assert.deepEqual(opened, ['import', 'files']);

    await render({ onImportModelFiles: undefined, onModelFiles: undefined });
    assert.equal(ui.document.querySelector('[data-testid="capability-models-import"]'), null, 'no dead import button without a destination');
  });
});

test('a version choice opens on request, follows the picked version, and returns to the device recommendation', async () => {
  await withRenderer(async (ui) => {
    const { SetupTaskPlanReview } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const option = (quant: string, sizeBytes: number, recommended = false) => ({
      offerRef: `offer:${quant}`, title: `gemma-4-e2b-it-local (${quant})`, variantLabel: '', sizeBytes, recommended,
    });
    const plan = {
      reuse: [], acquire: [], unavailable: [], components: [], options: [],
      awaitingChoice: [{ slotId: 'main.gguf', label: 'Main model', options: [option('Q8_0', 5_048_350_848, true), option('Q4_K_M', 3_106_736_256)] }],
      environmentPlanId: 'env-1', candidateRevision: 'r1', selectionRevisionPresent: false,
    };
    function Review() {
      const [choices, setChoices] = React.useState<Record<string, string>>({ 'main.gguf': 'offer:Q8_0' });
      return <SetupTaskPlanReview plan={plan} choices={choices} onChoiceChange={(slot, ref) => setChoices((previous) => ({ ...previous, [slot]: ref }))} />;
    }
    await ui.render(<Review />);
    const line = () => ui.document.querySelector('[data-testid="runtime-setup-task-choice:main.gguf"]')?.textContent ?? '';
    const restore = '[data-testid="runtime-setup-restore-recommendation:main.gguf"]';
    assert.match(line(), /Gemma 4 2B · Q8/);
    assert.match(line(), /Recommended for this device/);
    assert.equal(ui.document.querySelectorAll('input[type="radio"]').length, 0, 'the versions stay closed while the recommendation is selected');

    await ui.click('[data-testid="runtime-setup-task-choice-toggle:main.gguf"]');
    const radios = Array.from(ui.document.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    assert.equal(radios.length, 2);
    assert.equal(ui.document.querySelector(restore), null);
    await act(async () => radios[0]!.click());
    assert.match(line(), /Gemma 4 2B · Q4/);
    assert.doesNotMatch(line(), /Recommended for this device/);

    await ui.click(restore);
    assert.match(line(), /Gemma 4 2B · Q8/);
    assert.equal(ui.document.querySelector(restore), null);
  });
});

test('inside the capability card the review leads with the model and keeps both confirmations in view', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeConfigSetupTaskView } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-view.js');
    const { createSetupAccountStore, setupAccount } = await import('./helpers/setup-task-account.js');
    const store = createRuntimeSetupTaskStore({ storage: null, accountStore: createSetupAccountStore(setupAccount('acct')) });
    const task = store.createTask({ capabilityContract: 'text.generate', source: { kind: 'runtime', accountId: 'acct' } });
    const offer = (quant: string, totalSizeBytes: number) => ({
      candidate: { offerRef: `offer:${quant}`, title: `gemma-4-e2b-it-local (${quant})`, variantLabel: '', installable: true, totalSizeBytes, downloadSizeBytes: totalSizeBytes, author: 'model-publisher', license: 'Apache-2.0' },
      applicability: 'supported', installedModelAssetId: '',
    });
    const recipe = {
      recipeId: 'gemma', title: 'Gemma 4 text generation', capabilityContract: 'text.generate', defaultOptions: {}, applicability: 'supported',
      slots: [{ slotId: 'main.gguf', displayLabel: 'Main model', presence: 'required', recommendedVariantIds: ['template:q8'], recommendedContentIds: [], offers: [offer('Q8_0', 5_048_350_848), offer('Q4_K_M', 3_106_736_256)] }],
    };
    let candidate: unknown;
    let proposed: Record<string, unknown>;
    let components: 'none' | 'optional' | 'required' = 'none';
    const writes: string[] = [];
    const ports = {
      loadouts: {
        listRecipes: async () => [recipe],
        get: async () => ({ loadouts: candidate ? [candidate] : [], selections: [], selectionRevisions: {} }),
        prepare: async (input: Record<string, unknown>) => { writes.push('prepare'); proposed = input; return { prepareId: 'proposal' }; },
        commit: async () => { writes.push('commit-candidate'); candidate = { ...proposed, loadoutId: 'candidate', revision: 'r1' }; return { loadoutId: 'candidate', revision: 'r1' }; },
      },
      environment: { resolveEnvironmentPlan: async () => ({
        planId: 'environment',
        dependencies: components === 'required'
          ? [{ dependencyFamily: 'engine', dependencyId: 'llama', required: true, state: 'needs_confirmation' }]
          : components === 'optional'
            ? [{ dependencyFamily: 'accelerator.cuda.runtime', dependencyId: 'cuda', required: false, state: 'unsupported' }]
            : [],
      }) },
      install: {
        resolveOfferInstallPlan: async (offerRef: string) => ({ templateId: offerRef === 'offer:Q8_0' ? 'template:q8' : 'template:other', installAvailable: true }),
        install: async () => { writes.push('download'); throw new Error('Unexpected download before confirmation'); },
      },
      aiConfigForSource: () => null,
      account: { current: () => setupAccount('acct') },
      now: () => '2026-09-24T00:00:00Z',
    } as unknown as RuntimeSetupRunnerPorts;
    let closed = 0;
    await ui.render(<RuntimeConfigSetupTaskView taskId={task.taskId} store={store} ports={ports} embedded onClose={() => { closed += 1; }} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(store.getTask(task.taskId)?.status, 'review');

    // The recommended version names the card, with its size and the version choice beside it.
    const plan = ui.document.querySelector('[data-testid="runtime-setup-task-plan"]')!;
    assert.equal(plan.querySelector('h2')?.textContent, 'Gemma 4 2B · Q8');
    assert.match(plan.textContent ?? '', /Recommended for this device[\s\S]*4\.70 GB[\s\S]*Change version/);
    assert.match(plan.querySelector('[data-testid="runtime-setup-offer-terms:main.gguf"]')?.textContent ?? '', /model-publisher.*Apache-2\.0/);
    assert.ok(plan.querySelector('[data-testid="runtime-setup-download-scope"]'));
    assert.equal(ui.document.querySelector('dl'), null, 'a single model file needs no summary rows');
    assert.doesNotMatch(plan.innerHTML, /--nimi-surface-card/, 'no second card inside the capability card');

    // Both confirmations are in view; nothing hides behind a "More actions" disclosure.
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-prepare-and-use"]')?.textContent, 'Download and use · 4.70 GB');
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-prepare-only"]')?.textContent, 'Download only, don’t switch');
    assert.equal(ui.document.querySelector('details'), null);

    components = 'optional';
    await ui.render(<RuntimeConfigSetupTaskView key="optional-component" taskId={task.taskId} store={store} ports={ports} embedded onClose={() => { closed += 1; }} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const downloads = ui.document.querySelector('[data-testid="runtime-setup-download-scope"]');
    assert.match(downloads?.textContent ?? '', /directly from their publisher/);
    assert.doesNotMatch(downloads?.textContent ?? '', /Runtime component/);
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-prepare-only"]')?.textContent, 'Download only, don’t switch');

    components = 'required';
    await ui.render(<RuntimeConfigSetupTaskView key="needs-engine" taskId={task.taskId} store={store} ports={ports} embedded onClose={() => { closed += 1; }} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.match(ui.document.querySelector('[data-testid="runtime-setup-task-plan"]')?.textContent ?? '', /4\.70 GB/);
    assert.match(ui.document.querySelector('[data-testid="runtime-setup-download-scope"]')?.textContent ?? '', /Runtime components need to be downloaded\. Their download size is unknown/);
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-prepare-and-use"]')?.textContent, 'runtimeConfig.setupTask.prepareAndUse');

    // Closing is an icon control with its name, and leaving the unconfirmed setup writes nothing more.
    const close = ui.document.querySelector<HTMLButtonElement>('[data-testid="runtime-setup-task-close"]')!;
    assert.equal(close.getAttribute('aria-label'), 'Close setup');
    await ui.click('[data-testid="runtime-setup-task-close"]');
    assert.equal(closed, 1);
    assert.deepEqual(writes, ['prepare', 'commit-candidate']);
  });
});

test('model cards read Runtime offers and the main Select reuses a single saved configuration', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeCapabilityDetail } = await import('../src/shell/renderer/features/runtime-config/runtime-capability-detail.js');
    const { AppStoreProvider } = await import('../src/shell/renderer/app-shell/providers/app-store.js');
    const { createAppStore } = await import('../src/shell/renderer/app-shell/providers/app-store-factory.js');
    const { TooltipProvider } = await import('@nimiplatform/kit/ui');
    type Recipe = import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe;
    type Loadout = import('@nimiplatform/sdk/runtime').NimiMachineLoadout;
    const appStore = createAppStore();
    const offer = (offerRef: string, extra: Record<string, unknown> = {}) => ({
      applicability: 'supported', reasons: [],
      candidate: { offerRef, title: offerRef, installable: true, totalSizeBytes: 56524490, downloadSizeBytes: 33480380, ...extra },
    });
    const recipe = (recipeId: string, offers: unknown[]) => ({
      recipeId, title: recipeId, capabilityContract: 'text.annotate', implementationSupportedFeatures: [], applicability: 'supported',
      slots: [{ slotId: 'text.model', presence: 'required', recommendedContentIds: [], recommendedVariantIds: [], offers }],
    }) as unknown as Recipe;
    const saved = (loadoutId: string, recipeId: string) => ({
      loadoutId, recipeId, capabilityContract: 'text.annotate', displayName: loadoutId, options: {}, validationState: 'configured',
      modelAxes: [{ slotId: 'text.model', modelAssetId: `${loadoutId}-asset`, expectedContentId: 'content' }],
    }) as unknown as Loadout;
    const english = saved('english-saved', 'spacy-md-en');
    const itA = saved('it-a', 'spacy-md-it');
    const itB = saved('it-b', 'spacy-md-it');
    const starts: unknown[][] = [];
    const selectedLoadouts: Loadout[] = [];
    const chosenImports: string[] = [];
    let imports = 0;
    const props: React.ComponentProps<typeof RuntimeCapabilityDetail> = {
      capability: 'text.annotate', loadouts: [english, itA, itB],
      recipes: [
        recipe('spacy-md-en', [offer('offer-en')]),
        recipe('spacy-md-de', [offer('offer-de')]),
        recipe('spacy-md-it', [offer('offer-it')]),
        recipe('two-versions', [offer('small'), offer('large', { downloadSizeBytes: 113248256 })]),
        recipe('unreported-size', [offer('unreported', { downloadSizeBytes: undefined })]),
        recipe('cached-version', [{ ...offer('cached'), installedModelAssetId: 'asset' }, offer('alternative')]),
        recipe('face.swap', []),
      ],
      catalog: [], assets: [], libraryLoading: false, libraryError: false, status: { state: 'unset', replacement: false }, taskModel: '',
      section: 'models', onSection: () => {}, busy: false, disabled: false, navigationContext: null,
      onTask: () => {}, onDiagnostics: () => {}, onModelMarket: () => {},
      onStart: async () => {},
      onSelectLoadout: async (loadout) => { selectedLoadouts.push(loadout); },
      onEnable: async (...args) => { starts.push(args); }, onApplyCustomization: async () => {},
      onImportModelFiles: () => { imports += 1; },
      onChooseImportedFiles: (recipeId) => { chosenImports.push(recipeId); },
    };
    const render = async (overrides: Partial<typeof props> = {}) => ui.render(
      <AppStoreProvider store={appStore}><TooltipProvider><RuntimeCapabilityDetail {...props} {...overrides} /></TooltipProvider></AppStoreProvider>,
    );
    const card = (recipeId: string) => ui.document.querySelector<HTMLElement>(`[data-testid="capability-model:${recipeId}"]`)!;
    const button = (recipeId: string, label: string) => [...card(recipeId).querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.includes(label))!;
    await render();

    // The downloadable offer names its source transfer size and a device-fit
    // statement about the recommended model only.
    assert.match(card('spacy-md-de').textContent ?? '', /runtimeConfig\.product\.downloadSize 31\.9 MB/);
    assert.match(card('spacy-md-de').textContent ?? '', /runtimeConfig\.product\.modelFit\.supported/);
    assert.doesNotMatch(card('spacy-md-de').textContent ?? '', /hostFit|downloadSizeUnknown/);
    assert.match(card('two-versions').textContent ?? '', /runtimeConfig\.product\.downloadSizeInReview/);
    assert.doesNotMatch(card('two-versions').textContent ?? '', /\d (?:MB|GB)/);
    assert.ok(button('two-versions', 'runtimeConfig.product.selectModel'));
    assert.match(card('unreported-size').textContent ?? '', /runtimeConfig\.product\.downloadSizeUnknown/);
    assert.match(card('cached-version').textContent ?? '', /runtimeConfig\.product\.modelsOnDevice/);
    await act(async () => button('spacy-md-de', 'runtimeConfig.product.selectModel').click());
    assert.deepEqual(starts.at(-1), ['spacy-md-de']);

    // Saved configurations are independent top-level Loadout cards with direct selection.
    assert.ok(ui.document.querySelector('[data-testid="capability-loadout:english-saved"]'));
    await ui.click('[data-testid="capability-loadout-select:english-saved"]');
    assert.deepEqual(selectedLoadouts, [english]);

    // Multiple saved configurations under the same Recipe each have their own top-level card (no card-in-card switcher).
    assert.ok(ui.document.querySelector('[data-testid="capability-loadout:it-a"]'));
    assert.ok(ui.document.querySelector('[data-testid="capability-loadout:it-b"]'));
    await ui.click('[data-testid="capability-loadout-select:it-b"]');
    assert.deepEqual(selectedLoadouts, [english, itB]);
    assert.equal(starts.length, 1);

    // A saved binding remains usable when only the catalog offer is a poor fit.
    // A Driver platform refusal still disables both entry points.
    const recommendedEnglish = props.recipes.find(item => item.recipeId === english.recipeId)!;
    const unavailable = { ...recommendedEnglish, applicability: 'unsupported' as const };
    await render({ recipes: [{ ...unavailable, reasons: ['AI_LOCAL_MODEL_UNAVAILABLE'] }] });
    await ui.click('[data-testid="capability-loadout-select:english-saved"]');
    assert.equal(selectedLoadouts.at(-1), english);
    await ui.click('[data-testid="capability-config-settings:english-saved"]');
    assert.ok(ui.document.querySelector('[data-testid="capability-settings-content"][data-loadout-id="english-saved"]'));
    await ui.click('[data-testid="capability-model-settings"] [data-testid="nimi-overlay-close"]');
    await render({ recipes: [{ ...unavailable, reasons: ['AI_LOADOUT_DRIVER_UNAVAILABLE'] }] });
    for (const action of ['capability-loadout-select', 'capability-config-settings']) {
      assert.equal(ui.document.querySelector<HTMLButtonElement>(`[data-testid="${action}:english-saved"]`)!.disabled, true);
    }
    await render();

    // No offer and nothing imported: lead to import instead of a doomed task.
    assert.match(card('face.swap').textContent ?? '', /runtimeConfig\.product\.noDirectDownload/);
    await act(async () => button('face.swap', 'runtimeConfig.product.importModel').click());
    assert.equal(imports, 1);
    assert.equal(button('face.swap', 'runtimeConfig.product.selectModel'), undefined);

    // Imported files no saved configuration uses lead to choosing them.
    await render({ assets: [{ modelAssetId: 'imported', catalogVerified: false }] as never });
    await act(async () => button('face.swap', 'runtimeConfig.product.chooseImportedFiles').click());
    assert.deepEqual(chosenImports, ['face.swap']);
    assert.equal(starts.length, 1);
  });
});

test('RuntimeLoadoutOptionsEditor shows installed badge when preferredOffer already maps to an installed asset', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeLoadoutOptionsEditor } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-advanced.js');
    const recipe = {
      recipeId: 'llama.text-generate.gguf.v1',
      defaultOptions: {},
      implementation: { implementationId: 'local.text.generate.llama-cpp', driverId: 'nimi.runtime.driver.llama-cpp', driverDialect: 'llama.cpp/text-generate/v3' },
      slots: [{
        slotId: 'main.gguf',
        displayLabel: 'Main model',
        presence: 'required',
        recommendedContentIds: ['sha256:gemma-q8'],
        offers: [{
          installedModelAssetId: 'asset-gemma-q8',
          applicability: 'supported',
          candidate: { offerRef: 'offer-gemma-q8', title: 'gemma-4-e2b-it-local (Q8_0)', variantLabel: 'gemma-4-E2B-it-Q8_0.gguf', installable: true, downloadSizeBytes: 5_000_000_000 },
        }],
      }],
    } as unknown as import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe;
    const assets = [{
      modelAssetId: 'asset-gemma-q8',
      contentId: 'sha256:gemma-q8',
      entry: 'gemma-4-E2B-it-Q8_0.gguf',
      totalSizeBytes: 5_000_000_000,
    }] as unknown as import('@nimiplatform/sdk/runtime').NimiRuntimeModelAssetRecord[];
    await ui.render(
      <RuntimeLoadoutOptionsEditor
        recipe={recipe}
        candidate={null}
        draft={{ preferredOffers: { 'main.gguf': 'offer-gemma-q8' } }}
        assets={assets}
        verifiedAssets={[]}
        onChange={() => {}}
      />,
    );
    const card = ui.document.querySelector('[data-testid="loadout-model-card:main.gguf"]');
    assert.equal(card?.getAttribute('data-state'), 'selected');
    assert.doesNotMatch(card?.textContent ?? '', /queuedForDownload/);
  });
});

test('Setup Advanced retains pending JSON options when clearing the context field', async () => {
  await withRenderer(async (ui) => {
    const { RuntimeLoadoutOptionsEditor } = await import('../src/shell/renderer/features/runtime-config/runtime-config-setup-task-advanced.js');
    const recipe = {
      capabilityContract: 'text.generate', implementation: { driverId: 'nimi.runtime.driver.llama-cpp' },
      slots: [], defaultOptions: {},
    } as unknown as import('@nimiplatform/sdk/runtime').NimiLoadoutRecipe;
    const candidate = { modelAxes: [], options: {} } as unknown as import('@nimiplatform/sdk/runtime').NimiMachineLoadout;
    const patches: unknown[] = [];
    await ui.render(<RuntimeLoadoutOptionsEditor recipe={recipe} candidate={candidate} assets={[]} verifiedAssets={[]}
      onChange={patch => patches.push(patch)} />);
    const win = ui.document.defaultView!;
    const json = ui.document.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')!.set!.call(json, '{"gpuLayers":99,"contextSize":2048}');
      json.dispatchEvent(new win.Event('input', { bubbles: true }));
    });
    const field = ui.document.querySelector<HTMLInputElement>('[data-testid="runtime-setup-advanced-context-size"] input')!;
    assert.equal(field.value, '2048');
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(field, '');
      field.dispatchEvent(new win.Event('input', { bubbles: true }));
    });
    assert.deepEqual(patches.at(-1), { options: { gpuLayers: 99 } });
  });
});

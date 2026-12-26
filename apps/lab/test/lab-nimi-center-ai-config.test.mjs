import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { CANONICAL_CAPABILITY_IDS } from '@nimiplatform/kit/core/runtime-capabilities';
import { createNimiLocalAppAIConfigClient } from '@nimiplatform/sdk/app';

const root = path.resolve(import.meta.dirname, '..');
const kitRequire = createRequire(path.resolve(root, '../../kit/package.json'));
const { JSDOM } = kitRequire('jsdom');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: dom.window[key],
    });
  }
}
for (const key of [
  'window', 'document', 'navigator', 'customElements', 'CSSStyleSheet',
  'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node',
  'Event', 'CustomEvent', 'DocumentFragment', 'MutationObserver', 'getComputedStyle',
]) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key] });
}
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { createElement, act } = await import('react');
const { createRoot } = await import('react-dom/client');

const tempRoot = path.resolve(root, '.tmp');
mkdirSync(tempRoot, { recursive: true });
const buildDir = mkdtempSync(path.join(tempRoot, 'lab-nimi-center-'));
await build({
  stdin: {
    contents: `
      export { AuthGate } from './src/shell/auth/auth-gate.tsx';
      export { LabNavigationOwner } from './src/shell/routes/app-navigation.tsx';
      export { LabThemeProvider } from './src/shell/theme.tsx';
      export { buildLabShellAiSlots, openLabModelSettings, LAB_AI_CONFIG_RECORD_SLOT_ID } from './src/lab/lab-ai-slots.ts';
      export { labModelConfigCapabilityContracts } from './src/lab/lab-capabilities.ts';
      export { STUDIO_AI_CONFIG_CHANGED_EVENT } from './src/ai-studio-core/ai-config.ts';
      export { i18n, t } from './src/shell/i18n/index.ts';
    `,
    resolveDir: root,
    loader: 'ts',
  },
  outfile: path.join(buildDir, 'lab-center.mjs'),
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  logLevel: 'silent',
});

const {
  AuthGate,
  LabNavigationOwner,
  LabThemeProvider,
  buildLabShellAiSlots,
  openLabModelSettings,
  LAB_AI_CONFIG_RECORD_SLOT_ID,
  labModelConfigCapabilityContracts,
  STUDIO_AI_CONFIG_CHANGED_EVENT,
  i18n: labI18n,
  t,
} = await import(pathToFileURL(path.join(buildDir, 'lab-center.mjs')).href);

test.after(async () => {
  dom.window.close();
  const resolved = path.resolve(buildDir);
  assert.ok(resolved.startsWith(`${tempRoot}${path.sep}`));
  await rm(resolved, { recursive: true, force: true });
});

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function makeLocalSelection(capabilityContract, label) {
  return {
    capabilityContract,
    state: 'ready',
    reasons: [],
    verificationState: 'verified',
    resource: {
      oneofKind: 'local',
      local: {
        loadoutRef: `local-${capabilityContract}`,
        label,
        capabilityContract,
        implementation: { implementationId: 'llama', driverId: 'llama', driverDialect: 'openai' },
        implementationSupportedFeatures: [],
        configuredFeatures: [],
        state: 'ready',
        reasons: [],
        verificationState: 'verified',
      },
    },
  };
}

function createLabAiConfigHost() {
  const store = new Map([
    [
      'main',
      {
        revision: '1',
        capabilities: [
          { capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } },
        ],
        effectiveSelections: [makeLocalSelection('text.generate', 'Qwen3-8B Local')],
      },
    ],
  ]);
  const getCalls = [];
  const overwriteCalls = [];
  const deleteCalls = [];
  let rev = 1;

  const aiConfig = createNimiLocalAppAIConfigClient({
    get: async (query) => {
      getCalls.push(query);
      const slotId = query?.slotId ?? 'main';
      const entry = store.get(slotId);
      if (!entry) return { config: null, revision: '0', effectiveSelections: [] };
      return {
        record: { slotId, revision: entry.revision },
        config: {
          owner: { owner: { oneofKind: 'app', app: { appId: 'nimi.lab' } } },
          capabilities: entry.capabilities,
        },
        revision: entry.revision,
        effectiveSelections: entry.effectiveSelections,
      };
    },
    overwrite: async (input) => {
      overwriteCalls.push(input);
      const slotId = input.slotId ?? 'main';
      rev += 1;
      const nextRev = String(rev);
      const nextSelections = input.capabilities.map((cap) =>
        makeLocalSelection(cap.capabilityContract, `Local ${cap.capabilityContract}`),
      );
      store.set(slotId, {
        revision: nextRev,
        capabilities: [...input.capabilities],
        effectiveSelections: nextSelections,
      });
      return {
        outcome: 'committed',
        record: { slotId, revision: nextRev },
        config: {
          owner: { owner: { oneofKind: 'app', app: { appId: 'nimi.lab' } } },
          capabilities: [...input.capabilities],
        },
        revision: nextRev,
      };
    },
    deleteSlot: async (input) => {
      deleteCalls.push(input);
      store.delete(input.slotId);
      return { outcome: 'deleted', revision: '0' };
    },
    listOptions: async (query) => {
      if (query.kind === 'local-loadouts') {
        return {
          kind: 'local-loadouts',
          truncated: false,
          options: [
            {
              loadoutRef: `local-${query.capabilityContract}`,
              label: `Local ${query.capabilityContract}`,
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
      }
      if (query.kind === 'external-executors') return { kind: 'external-executors', truncated: false, options: [] };
      if (query.kind === 'cloud-connectors') return { kind: 'cloud-connectors', truncated: false, options: [] };
      return { kind: 'preset-voices', truncated: false, options: [] };
    },
  });

  return { aiConfig, store, getCalls, overwriteCalls, deleteCalls };
}

test('buildLabShellAiSlots maps every canonical contract onto main with localized labels and local-only flags', async () => {
  await labI18n.changeLanguage('en');
  const enSlots = buildLabShellAiSlots(t);
  assert.equal(enSlots.length, labModelConfigCapabilityContracts.length);
  assert.deepEqual(enSlots.map(slot => slot.slotId).sort(), [...CANONICAL_CAPABILITY_IDS].sort());
  for (const slot of enSlots) {
    assert.equal(slot.recordSlotId, LAB_AI_CONFIG_RECORD_SLOT_ID);
    assert.equal(slot.slotId, slot.capabilityContract);
    assert.equal(slot.required, false);
    assert.ok(slot.label && slot.label.length > 0);
  }
  assert.equal(enSlots.find((s) => s.slotId === 'text.generate')?.localOnly, undefined);
  assert.equal(enSlots.find((s) => s.slotId === 'document.ocr')?.localOnly, true);

  await labI18n.changeLanguage('zh');
  const zhSlots = buildLabShellAiSlots(t);
  for (const id of ['text.generate', 'vision.face_track', 'vision.head_reconstruct']) {
    assert.notEqual(zhSlots.find(s => s.slotId === id)?.label, enSlots.find(s => s.slotId === id)?.label);
  }
  await labI18n.changeLanguage('en');
});

test('AuthGate registers all Lab slots on main, routes openLabModelSettings into Nimi Center, preserves sibling intents, and notifies Lab consumers', async () => {
  await labI18n.changeLanguage('en');
  const host = createLabAiConfigHost();
  const ac = new AbortController();
  const scope = {
    viewKey: 'lab-desktop-view-1',
    client: {
      aiConfig: host.aiConfig,
      agents: { listReferences: async () => [] },
    },
    features: { modelSettings: true, localAgents: true, agentManagement: true },
    signal: ac.signal,
  };
  const snapshot = {
    identity: { status: 'signed-in', user: { displayName: 'Halliday' }, viewKey: 'id-1', signal: ac.signal },
    runtime: { status: 'connected', scope, displayName: 'My Nimi PC' },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    revoked: false,
    view: { viewKey: scope.viewKey, scope },
    webView: null,
  };
  const session = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    start: async () => {},
    acceptCallback: async () => false,
    recheck: async () => {},
    connectRuntime: async () => {},
    cancelSignIn() {},
    disconnectRuntime() {},
    suspendRuntime() {},
    dispose() {},
    account: { kind: 'home-managed', openAccountOwner: async () => {} },
  };

  let aiConfigChangedEvents = 0;
  const onChanged = () => { aiConfigChangedEvents += 1; };
  window.addEventListener(STUDIO_AI_CONFIG_CHANGED_EVENT, onChanged);

  const container = document.getElementById('root');
  const reactRoot = createRoot(container);
  try {
    await act(async () => {
      reactRoot.render(
        createElement(
          LabThemeProvider,
          null,
          createElement(
            LabNavigationOwner,
            null,
            createElement(AuthGate, { session }, createElement('div', { 'data-testid': 'lab-child' }, 'Lab')),
          ),
        ),
      );
    });
    await act(async () => { await flush(); });

    const shell = document.querySelector('nimi-shell');
    assert.ok(shell, '<nimi-shell> must be mounted by AuthGate');
    // A single read of main serves the entire Lab inventory.
    assert.equal(host.getCalls.length, 1);
    assert.deepEqual(host.getCalls[0], { slotId: 'main' });
    assert.equal(shell.getSlotState('text.generate')?.source, 'local');
    assert.equal(shell.getSlotState('image.generate')?.source, 'unset');

    // openLabModelSettings jumps straight into Nimi Center AI Models on the requested capability
    assert.equal(openLabModelSettings('image.generate'), true);
    await act(async () => { await flush(); });
    const shadow = shell.shadowRoot;
    assert.equal(shadow.querySelector('dialog')?.dataset.section, 'models');
    assert.equal(shadow.querySelector('.center-models')?.getAttribute('data-slot-id'), 'image.generate');
    const slotSelect = shadow.querySelector('[data-shell-part="slot-select"]');
    assert.ok(slotSelect, 'Lab catalog renders compact <select> switcher');
    assert.equal(slotSelect.value, 'image.generate');

    // Committing image.generate writes to 'main', preserves text.generate, and dispatches STUDIO_AI_CONFIG_CHANGED_EVENT
    const eventsBeforeWrite = aiConfigChangedEvents;
    const localBtn = shadow.querySelector('[data-candidate-id="local:image.generate"]');
    assert.ok(localBtn, 'local option must render for image.generate');
    await act(async () => {
      localBtn.click();
      await flush();
    });
    assert.equal(host.overwriteCalls.length, 1);
    assert.equal(host.overwriteCalls[0].slotId, 'main');
    assert.deepEqual(
      host.overwriteCalls[0].capabilities.map((cap) => cap.capabilityContract),
      ['text.generate', 'image.generate'],
    );
    assert.ok(aiConfigChangedEvents > eventsBeforeWrite, 'nimi:slot-change must notify Lab consumers via STUDIO_AI_CONFIG_CHANGED_EVENT');

    // Clearing image.generate keeps text.generate intact (never calls deleteSlot)
    const clearBtn = shadow.querySelector('[data-shell-action="clear-slot"]');
    assert.ok(clearBtn);
    await act(async () => {
      clearBtn.click();
      await flush();
    });
    assert.equal(host.deleteCalls.length, 0);
    assert.deepEqual(
      host.store.get('main')?.capabilities.map((cap) => cap.capabilityContract),
      ['text.generate'],
    );

    for (const id of ['vision.face_track', 'vision.head_reconstruct']) {
      assert.equal(openLabModelSettings(id), true);
      await act(async () => { await flush(); });
      assert.equal(shadow.querySelector('[data-shell-part="slot-select"]').value, id);
      await act(async () => {
        shadow.querySelector(`[data-candidate-id="local:${id}"]`).click();
        await flush();
      });
      assert.equal(shell.getSlotState(id)?.source, 'local');
      assert.deepEqual(host.store.get('main').capabilities.map(cap => cap.capabilityContract), ['text.generate', id]);
      await act(async () => {
        shadow.querySelector('[data-shell-action="clear-slot"]').click();
        await flush();
      });
    }

    // Unknown contract falls back to opening models cleanly without throwing
    assert.equal(openLabModelSettings('unknown.contract'), true);

    // Switching language updates slot labels in place
    await act(async () => {
      await labI18n.changeLanguage('zh');
      await flush();
    });
    const zhSelect = shadow.querySelector('[data-shell-part="slot-select"]');
    assert.ok(zhSelect.options[0].textContent.includes('文本'));
  } finally {
    window.removeEventListener(STUDIO_AI_CONFIG_CHANGED_EVENT, onChanged);
    await act(async () => { reactRoot.unmount(); });
    await labI18n.changeLanguage('en');
  }
});

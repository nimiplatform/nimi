import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', shortCircuit: true, source: 'export default "";' };
    }
    return nextLoad(url, context);
  },
});

import type { NimiShellBootstrap } from '@nimiplatform/app-shell';
import { parseAppManifestV2, projectShellBootstrapFromManifest } from '@nimiplatform/app-tools/vite';
import type { NimiUtopiaSnapshot, NimiUtopiaTime } from '@nimiplatform/sdk/app';

const { JSDOM } = createRequire(new URL('../../../kit/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>', {
  url: 'https://utopia.invalid',
  pretendToBeVisual: true,
});

// jsdom does not implement native dialog methods.
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };

for (const name of [
  'window',
  'document',
  'customElements',
  'CSSStyleSheet',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLButtonElement',
  'HTMLTextAreaElement',
  'HTMLCanvasElement',
  'SVGElement',
  'Element',
  'Node',
  'NodeFilter',
  'Event',
  'CustomEvent',
  'KeyboardEvent',
  'MouseEvent',
  'FocusEvent',
  'MutationObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'localStorage',
]) {
  if (name in dom.window) {
    Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] });
  }
}
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
if (!('PointerEvent' in globalThis)) {
  Object.defineProperty(globalThis, 'PointerEvent', { configurable: true, value: dom.window.MouseEvent });
}
if (!('ResizeObserver' in globalThis)) {
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: StubResizeObserver });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
dom.window.HTMLCanvasElement.prototype.getContext = () => null;
if (!dom.window.HTMLElement.prototype.scrollIntoView) {
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
}

const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');

const { NimiMotionProvider, NimiThemeProvider, TooltipProvider } = await import('@nimiplatform/kit/ui');

const { validateUtopiaBundleParts } = await import('../src/domain/bundle-validator.js');
const { UTOPIA_MAIN_AI_SLOT_ID } = await import('../src/domain/nl-tuner-compiler.js');
const { RelocationAndPackDrawer } = await import('../src/panels/RelocationAndPackDrawer.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UTOPIA_ROOT = path.resolve(__dirname, '..');
const PUBLIC_PACKS_ROOT = path.resolve(UTOPIA_ROOT, 'public/builtin-packs');

function toUtopiaTime(iso: string): NimiUtopiaTime {
  const ms = Date.parse(iso);
  return {
    seconds: String(Math.floor(ms / 1000)),
    nanos: (ms % 1000) * 1_000_000,
  };
}

async function loadBuiltinPack(slug: string) {
  const dir = path.join(PUBLIC_PACKS_ROOT, slug);
  const rawManifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
  const rawHabitat = JSON.parse(await fs.readFile(path.join(dir, 'habitat.json'), 'utf8'));
  const rawStage = JSON.parse(await fs.readFile(path.join(dir, 'stage.json'), 'utf8'));
  const assetEntries = await fs.readdir(path.join(dir, 'assets'));
  const rawAssets = new Map<string, Uint8Array>();
  for (const name of assetEntries) {
    rawAssets.set(`assets/${name}`, new Uint8Array(await fs.readFile(path.join(dir, 'assets', name))));
  }
  const validated = await validateUtopiaBundleParts({
    rawManifest,
    rawHabitat,
    rawStage,
    rawAssets,
    allowBuiltinNamespace: true,
  });
  return {
    source: 'builtin' as const,
    slug,
    manifest: validated.manifest,
    habitat: validated.habitat,
    stage: validated.stage,
    contentDigest: validated.contentDigest,
    installedAt: 'builtin',
    assetRoot: null,
    assetPaths: Array.from(validated.assets.keys()),
  };
}

function createZeroModelSnapshot(pack: Awaited<ReturnType<typeof loadBuiltinPack>>): NimiUtopiaSnapshot {
  return {
    revision: 'rev-1',
    observedAt: toUtopiaTime('2026-11-28T10:00:00Z'),
    habitatActivationId: 'act-seaside-1',
    contentDigest: pack.contentDigest,
    timezone: 'Asia/Shanghai',
    publicParticipation: false,
    habitat: pack.habitat,
    parameterValues: Object.fromEntries(pack.habitat.parameters.map((p) => [p.key, p.defaultValue])),
    openPlaceIds: pack.habitat.places.map((p) => p.id),
    activeEvents: [],
    lastRelocation: null,
    residents: [],
    occupancy: [],
    sharedActivities: [],
  };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 800): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

function dispatchEscape(target: EventTarget = document.activeElement ?? document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  target.dispatchEvent(event);
  return event;
}

test('Utopia has no parallel AI editor, desktop model handoff or manual session fallback', async () => {
  const paths = await fs.readdir(path.join(UTOPIA_ROOT, 'src'), { recursive: true });
  for (const file of paths.filter(name => /\.tsx?$/u.test(name))) {
    const source = await fs.readFile(path.join(UTOPIA_ROOT, 'src', file), 'utf8');
    assert.doesNotMatch(source, /AppModelConfigSurface|ModelConfigAIConfigSurface|AIConfigRecordControls|\.aiConfig\b/u, file);
    assert.doesNotMatch(source, /['"]ai-models['"]|openModelDrawer|openStatusMenu|attachSession\(|agent-center\.js/u, file);
    assert.doesNotMatch(source, /<nimi-model-pill\b[^>]*\sslot\s*=/u, file);
  }
});

test('OBS-028(d): RelocationAndPackDrawer renders visible close button, opaque surface, dimmed backdrop, and preserves relocation confirm flow', async () => {
  const seaside = await loadBuiltinPack('seaside-island');
  const starfield = await loadBuiltinPack('starfield-town');
  const snapshot = createZeroModelSnapshot(seaside);

  const storagePort = {
    json: {
      get: async () => null,
      set: async () => undefined,
      delete: async () => undefined,
    },
    assets: {
      list: async () => [],
      read: async () => new Uint8Array(),
      write: async () => undefined,
      delete: async () => undefined,
    },
  } as unknown as Parameters<typeof RelocationAndPackDrawer>[0]['storagePort'];

  let closeCount = 0;
  const container = document.getElementById('root')!;
  container.innerHTML = '';
  const root = createRoot(container);

  const renderDrawer = async (open: boolean) => {
    await act(async () => {
      root.render(
        <NimiThemeProvider>
          <NimiMotionProvider>
            <TooltipProvider>
              <RelocationAndPackDrawer
                open={open}
                onClose={() => {
                  closeCount += 1;
                }}
                snapshot={snapshot}
                packs={[seaside, starfield]}
                previewUrls={{}}
                storagePort={storagePort}
                busy={false}
                onPacksChanged={async () => undefined}
                onExecuteRelocation={async () => true}
              />
            </TooltipProvider>
          </NimiMotionProvider>
        </NimiThemeProvider>,
      );
    });
    await flushMicrotasks();
  };

  try {
    await renderDrawer(true);

    const modal = document.querySelector('[data-testid="utopia-pack-library-modal"]') as HTMLElement | null;
    assert.ok(modal, 'expected Pack Library modal');
    assert.match(modal.textContent ?? '', /洞天画卷库与 \.utopia 包导入/);
    assert.match(modal.className, /bg-\[var\(--nimi-surface-card\)\]/);
    assert.equal(modal.style.backgroundColor, 'var(--nimi-surface-card, #ffffff)');

    const backdrop = document.querySelector('.nimi-overlay-backdrop') as HTMLElement | null;
    assert.ok(backdrop, 'expected dimmed backdrop for Pack Library modal');
    assert.match(backdrop.className, /bg-\[var\(--nimi-scrim-modal\)\]/);

    const closeBtn = modal.querySelector('[data-testid="nimi-overlay-close"]') as HTMLButtonElement | null;
    assert.ok(closeBtn, 'expected visible × close button in Pack Library header');
    assert.equal(closeBtn.getAttribute('aria-label'), '关闭');

    // Click "展卷迁居" on 星原晴风镇 -> relocation confirm state retains opaque cards, 返回画卷库, and × close button
    const relocateBtn = Array.from(modal.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '展卷迁居',
    );
    assert.ok(relocateBtn, 'expected 展卷迁居 button for non-active pack');
    await act(async () => {
      relocateBtn.click();
    });
    await flushMicrotasks();

    assert.match(modal.textContent ?? '', /展卷迁居至「星原晴风镇」/);
    assert.ok(modal.querySelector('.utopia-relocate-summary-card'), 'relocation summary card must remain intact');
    assert.ok(modal.querySelector('.utopia-relocate-impact-box'), 'relocation impact box must remain intact');
    assert.ok(modal.querySelector('[data-testid="nimi-overlay-close"]'), '× close button remains visible in confirm view');

    const backToLibraryBtn = Array.from(modal.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '返回画卷库',
    );
    assert.ok(backToLibraryBtn, 'expected 返回画卷库 button in relocation confirm view');
    await act(async () => {
      backToLibraryBtn.click();
    });
    await flushMicrotasks();

    assert.match(modal.textContent ?? '', /洞天画卷库与 \.utopia 包导入/);
    assert.equal(closeCount, 0, 'returning to pack library must not close modal');

    // Clicking × invokes onClose
    const libraryCloseBtn = modal.querySelector('[data-testid="nimi-overlay-close"]') as HTMLButtonElement | null;
    assert.ok(libraryCloseBtn);
    await act(async () => {
      libraryCloseBtn.click();
    });
    await flushMicrotasks();
    assert.equal(closeCount, 1);

    // Pressing Escape invokes onClose cleanly
    await act(async () => {
      dispatchEscape(modal);
    });
    await flushMicrotasks();
    assert.equal(closeCount, 2);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

test('Native Utopia opens one Center, binds configuration and execution to the manifest slot, and keeps its draft', async () => {
  const seaside = await loadBuiltinPack('seaside-island');
  const snapshot: NimiUtopiaSnapshot = {
    ...createZeroModelSnapshot(seaside),
    revision: '1',
  };

  const prevElectronTest = (globalThis as Record<string, unknown>).__NIMI_ELECTRON_TEST__;
  const prevFetch = globalThis.fetch;
  const origSetInterval = window.setInterval.bind(window);
  const origClearInterval = window.clearInterval.bind(window);
  const trackedIntervals = new Set<number>();

  window.setInterval = ((...args: Parameters<typeof window.setInterval>) => {
    const id = origSetInterval(...args);
    trackedIntervals.add(id);
    return id;
  }) as typeof window.setInterval;
  window.clearInterval = ((id?: number) => {
    if (id !== undefined) trackedIntervals.delete(id);
    origClearInterval(id);
  }) as typeof window.clearInterval;

  const reads: unknown[] = [];
  const writes: unknown[] = [];
  const scenarios: Array<Record<string, unknown>> = [];
  const desktopOpens: unknown[] = [];
  let revoked = false;
  let finishScenario!: (result: unknown) => void;
  const pending = new Promise<unknown>((resolve) => { finishScenario = resolve; });
  const local = {
    loadoutRef: 'local-text', label: '本机文本模型', capabilityContract: 'text.generate',
    implementation: { implementationId: 'local', driverId: 'local', driverDialect: 'text' },
    implementationSupportedFeatures: [], configuredFeatures: [], state: 'ready', reasons: [],
  };
  const selection = {
    capabilityContract: 'text.generate', state: 'ready', reasons: [], resource: { oneofKind: 'local', local },
  };
  let currentAiConfig: Record<string, unknown> = {
    revision: '0',
    config: null,
    effectiveSelections: [],
  };

  Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', {
    configurable: true,
    value: {
      invoke: async (command: string, payload?: Record<string, unknown>) => {
        if (command === 'nimi.shell.localApp.sessionStatus') {
          if (revoked) {
            return {
              state: 'revoked', reasonCode: 'revoked', retryable: false,
              features: { modelSettings: false, localAgents: false, agentManagement: false },
              currentUser: { state: 'unavailable', value: null, reasonCode: 'current-user-display-unavailable', retryable: false },
            };
          }
          return {
            state: 'ready', reasonCode: 'action-executed', retryable: false,
            features: { modelSettings: true, localAgents: true, agentManagement: false },
            currentUser: {
              state: 'ready', reasonCode: 'action-executed', retryable: false,
              value: { handle: 'reader', displayName: 'Reader', avatarUrl: null },
            },
          };
        }
        if (command === 'nimi.shell.localApp.agentUtopiaSnapshot') {
          return snapshot;
        }
        if (command === 'nimi.shell.localApp.aiConfigGet') {
          reads.push(payload);
          return currentAiConfig;
        }
        if (command === 'nimi.shell.localApp.aiConfigOverwrite') {
          writes.push(payload);
          const config = {
            owner: { owner: { oneofKind: 'app', app: { appId: expectedBootstrap.appId } } },
            capabilities: payload?.capabilities,
          };
          currentAiConfig = { revision: '1', config, effectiveSelections: [selection] };
          return { outcome: 'committed', config, revision: '1' };
        }
        if (command === 'nimi.shell.localApp.scenarioExecute') {
          const request = payload!.payload as Record<string, unknown>;
          scenarios.push(request);
          if (request.action === 'cancel') return {};
          if (scenarios.length === 1) return pending;
          return {
            traceId: 'new',
            output: {
              type: 'text-generate', finishReason: 'stop',
              items: [{ type: 'text', text: JSON.stringify({
                parameterChanges: [{ key: 'weather', value: 'rain' }], eventMutation: null, unsupportedNote: null,
              }) }],
            },
          };
        }
        if (command === 'nimi.shell.desktopOpen.openIntent') {
          desktopOpens.push(payload);
          throw new Error('Model selection must remain in this window');
        }
        if (command === 'nimi.shell.localApp.aiConfigLocalOptions') {
          const kind = typeof payload?.kind === 'string' ? payload.kind : 'local-loadouts';
          return { kind, options: kind === 'local-loadouts' ? [local] : [], truncated: false };
        }
        if (command === 'nimi.shell.storage.readJson') {
          throw Object.assign(new Error('not found'), { reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' });
        }
        if (command === 'nimi.shell.storage.assetList') {
          return { assets: [], nextCursor: '' };
        }
        return {};
      },
    },
  });

  globalThis.fetch = (async (input: string | URL | Request) => {
    const rawUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
    const match = /builtin-packs\/(.+)$/u.exec(rawUrl);
    if (!match) {
      return new Response('Not found', { status: 404 });
    }
    const targetPath = path.join(PUBLIC_PACKS_ROOT, match[1]!);
    const bytes = await fs.readFile(targetPath);
    return new Response(bytes, { status: 200 });
  }) as typeof fetch;

  const container = document.getElementById('root')!;
  container.innerHTML = '';
  let mountedRoot: { unmount(): void } | null = null;
  const prevProjectedBootstrap = globalThis.__NIMI_APP_SHELL_BOOTSTRAP__;
  const utopiaManifestYaml = await fs.readFile(path.join(UTOPIA_ROOT, 'nimi.app.yaml'), 'utf8');
  const expectedBootstrap = projectShellBootstrapFromManifest(
    parseAppManifestV2(utopiaManifestYaml), { carrier: 'native' },
  ) as NimiShellBootstrap;
  globalThis.__NIMI_APP_SHELL_BOOTSTRAP__ = expectedBootstrap;

  try {
    await act(async () => {
      const mainModule = await import('../src/main.js');
      mountedRoot = mainModule.mountedUtopiaRoot;
    });
    await waitForCondition(
      () => Boolean(container.querySelector('header.nimi-app-chrome'))
        && Boolean(container.querySelector('.utopia-world-canvas-main')),
      2000,
    );

    // 0. Verify src/main.tsx projects #nimi-shell-bootstrap from nimi.app.yaml with zero hand-written manifest copy
    const bootstrapScript = document.getElementById('nimi-shell-bootstrap');
    assert.ok(bootstrapScript?.textContent, 'expected src/main.tsx to inject #nimi-shell-bootstrap');
    assert.deepEqual(JSON.parse(bootstrapScript.textContent), expectedBootstrap);

    // 1. Real top-level main.tsx renders persistent NimiAppChrome without sidebar toggle button/tooltip
    const chromeHeader = container.querySelector('header.nimi-app-chrome') as HTMLElement | null;
    assert.ok(chromeHeader, 'persistent NimiAppChrome header must remain rendered (W0-06 Option A)');
    assert.equal(chromeHeader.getAttribute('aria-label'), 'NimiUtopia');
    assert.equal(container.querySelector('button[aria-label="隐藏侧栏"]'), null);
    assert.equal(container.querySelector('button[aria-label="显示侧栏"]'), null);
    assert.equal(container.querySelector('[data-nimi-icon="panel-left-collapsed"]'), null);

    // 2. Open the real floating parchment drawer on the "营造" (tuner) tab
    const tunerNavBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '营造',
    ) as HTMLButtonElement | undefined;
    assert.ok(tunerNavBtn, 'expected 营造 toolbar button in HorizonTopBar');
    await act(async () => {
      tunerNavBtn.click();
    });
    await waitForCondition(
      () => Boolean(container.querySelector('aside.utopia-floating-drawer'))
        && Boolean(container.querySelector('nimi-model-pill')),
      2000,
    );

    // 3. Open real Pack Library modal (packDrawerOpen) -> Escape closes modal, keeps drawer open, returns focus to trigger
    const packLibraryTrigger = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === '展卷迁居',
    ) as HTMLButtonElement | undefined;
    assert.ok(packLibraryTrigger, 'expected 展卷迁居 trigger button in HorizonTopBar');
    await act(async () => {
      packLibraryTrigger.focus();
      packLibraryTrigger.click();
    });
    await waitForCondition(() => Boolean(document.querySelector('[data-testid="utopia-pack-library-modal"]')), 2000);

    const packModal = document.querySelector('[data-testid="utopia-pack-library-modal"]') as HTMLElement;
    await act(async () => {
      dispatchEscape(packModal);
    });
    await waitForCondition(() => document.querySelector('[data-testid="utopia-pack-library-modal"]') === null, 2000);
    await flushMicrotasks();

    assert.ok(
      container.querySelector('aside.utopia-floating-drawer'),
      'Escape closing Pack Library modal must NOT collapse the underlying Utopia floating drawer',
    );
    // Radix restores focus after unmount, on its own task.
    await waitForCondition(() => document.activeElement === packLibraryTrigger);
    assert.ok(
      document.activeElement === packLibraryTrigger,
      'Escape closing Pack Library modal must return focus to its trigger button',
    );

    const mountedShell = document.querySelector('nimi-shell')!;
    const center = mountedShell.shadowRoot!;
    const dialog = () => center.querySelector<HTMLDialogElement>('dialog[open]');
    const slotId = expectedBootstrap.aiSlots![0]!.slotId;
    assert.equal(document.querySelectorAll('nimi-shell').length, 1);
    assert.equal(mountedShell.bootstrap.appId, 'nimi.utopia');
    assert.equal(mountedShell.resolvedTone, 'light');
    assert.equal(mountedShell.locale, 'zh');
    assert.equal(slotId, UTOPIA_MAIN_AI_SLOT_ID);
    assert.equal(mountedShell.scope?.features.agentManagement, false);
    const dock = center.querySelector<HTMLButtonElement>('[data-shell-part="dock-trigger"]')!;
    assert.equal(dock.dataset.status, 'connected');
    const pill = container.querySelector('nimi-model-pill')!;
    assert.equal(pill.getAttribute('slot-id'), slotId);
    assert.equal(pill.hasAttribute('slot'), false);
    const generate = container.querySelector<HTMLButtonElement>('.utopia-nl-active-box .utopia-draft-actions button')!;
    const currentDraft = () => container.querySelector<HTMLTextAreaElement>('.utopia-nl-active-box textarea')?.value;
    await act(async () => { container.querySelector<HTMLButtonElement>('.utopia-icebreaker-chip')!.click(); });
    const savedDraft = currentDraft();
    assert.ok(savedDraft);
    assert.equal(generate.disabled, true);

    await act(async () => { dock.click(); });
    assert.equal(dialog()?.dataset.section, 'overview');
    await act(async () => { center.querySelector<HTMLButtonElement>('[data-shell-action="connection-menu"]')!.click(); });
    assert.match(center.querySelector('[data-shell-part="connection-popover"]')?.textContent ?? '', /在 Home 管理连接与访问/u);
    await act(async () => { mountedShell.closeCenter(); });
    await act(async () => { pill.shadowRoot!.querySelector('button')!.click(); });
    assert.equal(dialog()?.dataset.section, 'models');
    assert.equal(center.querySelector<HTMLElement>('.center-models')?.dataset.slotId, slotId);
    const localChoice = () => center.querySelector<HTMLButtonElement>('[data-candidate-id="local:text.generate"]');
    await waitForCondition(() => !!localChoice());
    await act(async () => { localChoice()!.click(); });
    await waitForCondition(() => !generate.disabled);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0], {
      slotId, expectedRevision: '0',
      capabilities: [{ capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }],
    });
    assert.match(pill.shadowRoot!.textContent!, /本机文本模型/u);
    assert.deepEqual(desktopOpens, []);
    assert.equal(currentDraft(), savedDraft);

    // After a model control is replaced, Escape may target the body with the native
    // Center dialog still open. jsdom needs the browser's cancel event separately.
    await act(async () => {
      dispatchEscape(document.body);
      dialog()!.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    assert.equal(dialog(), null);
    assert.equal(tunerNavBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(container.querySelector('aside.utopia-floating-drawer'));
    assert.equal(currentDraft(), savedDraft);

    await act(async () => { generate.click(); });
    await waitForCondition(() => scenarios.length === 1);
    assert.deepEqual(scenarios[0]!.selection, { slotId });
    assert.equal(scenarios[0]!.timeoutMs, 30_000);
    const readsBefore = reads.length;
    await act(async () => {
      mountedShell.dispatchEvent(new CustomEvent('nimi:slot-change', {
        detail: { slotId: 'other', slot: { ...mountedShell.getSlotState(slotId), slotId: 'other' } },
        bubbles: true,
      }));
    });
    assert.equal(reads.length, readsBefore);
    assert.equal(scenarios.length, 1);

    // A newly blocked route must cancel the old preview without clearing the input.
    const configured = currentAiConfig;
    currentAiConfig = { ...configured, effectiveSelections: [{ ...selection, state: 'blocked', resource: null }] };
    await act(async () => { await mountedShell.refreshSlots(); });
    assert.deepEqual(scenarios[1], { action: 'cancel', callId: scenarios[0]!.callId });
    assert.equal(generate.disabled, true);
    await act(async () => {
      finishScenario({ traceId: 'old', output: {
        type: 'text-generate', finishReason: 'stop',
        items: [{ type: 'text', text: JSON.stringify({ parameterChanges: [], eventMutation: null, unsupportedNote: 'stale' }) }],
      } });
    });
    assert.equal(container.querySelector('.utopia-nl-preview-card'), null);
    assert.equal(currentDraft(), savedDraft);
    currentAiConfig = { revision: '0', config: null, effectiveSelections: [] };
    await act(async () => { await mountedShell.refreshSlots(); });
    assert.equal(generate.disabled, true);
    assert.equal(currentDraft(), savedDraft);
    currentAiConfig = configured;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitForCondition(() => !generate.disabled);
    assert.equal(currentDraft(), savedDraft);
    assert.ok(reads.length > readsBefore);
    for (const query of reads) assert.deepEqual(query, { slotId });

    // An unrelated App dialog must also consume Escape before the floating drawer.
    const externalModal = document.createElement('div');
    externalModal.setAttribute('role', 'dialog');
    externalModal.setAttribute('aria-modal', 'true');
    document.body.appendChild(externalModal);
    try {
      await act(async () => {
        dispatchEscape(externalModal);
      });
      await flushMicrotasks();
      assert.ok(
        container.querySelector('aside.utopia-floating-drawer'),
        'Escape with active aria-modal dialog must NOT collapse Utopia floating drawer',
      );
      assert.equal(
        (container.querySelector('textarea[aria-label="自然语言洞天风物描述"]') as HTMLTextAreaElement | null)?.value,
        savedDraft,
        'Escape with active aria-modal dialog must NOT discard in-progress draft text',
      );
    } finally {
      externalModal.remove();
    }

    await act(async () => { generate.click(); });
    await waitForCondition(() => Boolean(container.querySelector('.utopia-nl-preview-card')));
    assert.match(container.querySelector('.utopia-nl-preview-card')!.textContent!, /确认生效/u);
    await act(async () => { container.querySelectorAll<HTMLButtonElement>('.utopia-icebreaker-chip')[1]!.click(); });
    assert.notEqual(currentDraft(), savedDraft);
    assert.equal(container.querySelector('.utopia-nl-preview-card'), null);

    // Unhandled Escape dismisses the drawer. Losing the scope retires the whole private view.
    await act(async () => {
      dispatchEscape(document.body);
    });
    await waitForCondition(() => container.querySelector('aside.utopia-floating-drawer') === null, 2000);
    await act(async () => { tunerNavBtn.click(); });
    await waitForCondition(() => Boolean(container.querySelector('nimi-model-pill')));
    await act(async () => { container.querySelector<HTMLButtonElement>('.utopia-icebreaker-chip')!.click(); });
    assert.ok(currentDraft());
    const previousScope = mountedShell.scope!;
    revoked = true;
    await act(async () => { await mountedShell.session!.recheck(); });
    assert.equal(previousScope.signal.aborted, true);
    assert.equal(mountedShell.scope, null);
    assert.equal(dialog()?.dataset.section, 'account');
    assert.equal(container.getAttribute('aria-hidden'), 'true');
    assert.equal(container.querySelector('.utopia-world-canvas-main, nimi-model-pill, textarea'), null);
  } finally {
    if (mountedRoot) {
      await act(async () => {
        mountedRoot?.unmount();
      });
    }
    // The platform shell lives outside the React root. Disconnect it so its
    // session listeners and the cross-window slot channel are released too.
    document.querySelector('nimi-shell')?.remove();
    document.getElementById('nimi-shell-bootstrap')?.remove();
    container.innerHTML = '';
    for (const id of trackedIntervals) {
      origClearInterval(id);
    }
    trackedIntervals.clear();
    window.setInterval = origSetInterval;
    window.clearInterval = origClearInterval;
    globalThis.fetch = prevFetch;
    Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', {
      configurable: true,
      value: prevElectronTest,
    });
    globalThis.__NIMI_APP_SHELL_BOOTSTRAP__ = prevProjectedBootstrap;
  }
  assert.equal(container.querySelector('header.nimi-app-chrome'), null);
  assert.equal(container.querySelector('.utopia-world-canvas-main'), null);
});

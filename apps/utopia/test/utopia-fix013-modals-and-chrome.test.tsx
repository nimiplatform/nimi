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
import type { NimiLocalAppClient } from '@nimiplatform/sdk';
import type { NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai';
import type { NimiUtopiaSnapshot, NimiUtopiaTime } from '@nimiplatform/sdk/app';

const { JSDOM } = createRequire(new URL('../../../kit/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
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
const {
  NaturalLanguageTunerSection,
  UTOPIA_APP_ID,
  UTOPIA_MAIN_AI_SLOT_ID,
} = await import('../src/panels/NaturalLanguageTunerSection.js');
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

function createReadOnlyAiConfigClient(initialSnapshot?: NimiAIConfigSnapshot): {
  readonly client: NimiLocalAppClient;
  setSnapshot: (next: NimiAIConfigSnapshot) => void;
} {
  let current: NimiAIConfigSnapshot = initialSnapshot ?? {
    revision: 'rev-ai-0',
    config: null,
    effectiveSelections: [],
  };
  const client = {
    aiConfig: {
      get: async () => current,
      listOptions: async () => {
        throw new Error('Utopia must not call client.aiConfig.listOptions directly');
      },
      overwrite: async () => {
        throw new Error('Utopia must not call client.aiConfig.overwrite directly');
      },
    },
  } as unknown as NimiLocalAppClient;
  return {
    client,
    setSnapshot(next) {
      current = next;
    },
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
  });
  target.dispatchEvent(event);
  return event;
}

test('NaturalLanguageTunerSection delegates model selection 100% to platform shell (<nimi-model-pill> + openCenter) with zero direct AI config writes', async () => {
  const sectionSource = await fs.readFile(path.join(UTOPIA_ROOT, 'src/panels/NaturalLanguageTunerSection.tsx'), 'utf8');
  assert.doesNotMatch(sectionSource, /ModelConfigAIConfigSurface/u);
  assert.doesNotMatch(sectionSource, /cloneCapabilitiesForSurface/u);
  assert.doesNotMatch(sectionSource, /\.aiConfig\.overwrite/u);
  assert.doesNotMatch(sectionSource, /\.aiConfig\.listOptions/u);

  const pack = await loadBuiltinPack('seaside-island');
  const snapshot = createZeroModelSnapshot(pack);
  const { client, setSnapshot } = createReadOnlyAiConfigClient();

  const shellInvocations: { command: string; payload: unknown }[] = [];
  const prevElectronTest = (globalThis as Record<string, unknown>).__NIMI_ELECTRON_TEST__;
  let nextOpenIntentStatus: 'accepted' | 'rejected' = 'accepted';
  Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', {
    configurable: true,
    value: {
      invoke: async (command: string, payload: unknown) => {
        shellInvocations.push({ command, payload });
        if (nextOpenIntentStatus === 'rejected') {
          return {
            status: 'rejected',
            reasonCode: 'desktop-open-desktop-not-running',
            actionHint: 'open_desktop_first',
          };
        }
        return {
          status: 'accepted',
          confirmation: 'desktop-accepted',
          bridgeId: 'desktop-open-bridge-1',
          requestId: 'desktop-open-req-utopia',
          appliedTarget: 'open-apps',
        };
      },
    },
  });

  const container = document.getElementById('root')!;
  container.innerHTML = '';
  const root = createRoot(container);

  const drawerOpenedSlots: Array<string | undefined> = [];
  const fakeShell = document.createElement('nimi-shell') as HTMLElement & {
    openCenter: (target: { section: 'models'; slotId: string }) => void;
  };
  fakeShell.openCenter = ({ section, slotId }) => {
    assert.equal(section, 'models');
    drawerOpenedSlots.push(slotId);
  };
  document.body.appendChild(fakeShell);

  try {
    await act(async () => {
      root.render(
        <NimiThemeProvider>
          <NimiMotionProvider>
            <TooltipProvider>
              <NaturalLanguageTunerSection
                client={client}
                snapshot={snapshot}
                busy={false}
                onCommitTuning={async () => true}
              />
            </TooltipProvider>
          </NimiMotionProvider>
        </NimiThemeProvider>,
      );
    });
    await flushMicrotasks();

    assert.ok(!container.querySelector('nimi-model-pill'));
    // While unconfigured the setup action is the single model trigger.
    const configureBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('配置模型路由'),
    );
    assert.ok(configureBtn, 'expected 配置模型路由 button');
    await act(async () => {
      configureBtn.click();
    });
    await flushMicrotasks();
    assert.deepEqual(drawerOpenedSlots, ['main']);
    assert.equal(shellInvocations.length, 0);
    assert.equal(document.querySelector('[data-testid="utopia-model-config-modal"]'), null);

    // When platform shell emits nimi:slot-change after configuring text.generate, Utopia updates to 模型已就绪.
    setSnapshot({
      revision: 'rev-ai-1',
      config: {
        capabilities: [
          {
            capabilityContract: 'text.generate',
            requiredFeatures: [],
            route: { oneofKind: 'local', local: {} },
          },
        ],
      },
      effectiveSelections: [
        {
          capabilityContract: 'text.generate',
          state: 'ready',
          source: 'local',
        },
      ],
    } as unknown as NimiAIConfigSnapshot);
    await act(async () => {
      fakeShell.dispatchEvent(new CustomEvent('nimi:slot-change', { detail: { slotId: 'main' }, bubbles: true }));
    });
    await waitForCondition(() => Boolean(container.textContent?.includes('模型已就绪')));

    assert.equal(container.querySelector('nimi-model-pill')?.getAttribute('slot-id'), UTOPIA_MAIN_AI_SLOT_ID);
    assert.equal(container.textContent?.includes('配置模型路由'), false);
    setSnapshot({ revision: 'rev-ai-2', config: null, effectiveSelections: [] });
    await act(async () => { fakeShell.dispatchEvent(new CustomEvent('nimi:slot-change', { bubbles: true })); });
    await waitForCondition(() => Boolean(container.textContent?.includes('配置模型路由')));
    const headerRouteBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('配置模型路由'))!;

    // Without <nimi-shell> mounted, falls back cleanly to Nimi Home openDesktopIntent (still zero local writes).
    fakeShell.remove();
    await act(async () => {
      headerRouteBtn.click();
    });
    await flushMicrotasks();
    assert.equal(shellInvocations.length, 1);
    assert.equal(shellInvocations[0]!.command, 'nimi.shell.desktopOpen.openIntent');
    assert.deepEqual(shellInvocations[0]!.payload, {
      payload: {
        intent: {
          kind: 'open-apps',
          appId: UTOPIA_APP_ID,
          section: 'ai-models',
        },
      },
    });

    // Rejected Home handoff surfaces friendly Chinese inline warning.
    nextOpenIntentStatus = 'rejected';
    await act(async () => {
      headerRouteBtn.click();
    });
    await flushMicrotasks();
    assert.match(container.textContent ?? '', /请先启动 Nimi Home/);
  } finally {
    fakeShell.remove();
    await act(async () => {
      root.unmount();
    });
    Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', {
      configurable: true,
      value: prevElectronTest,
    });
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

test('OBS-028(b-tooltip) & W0-06 Option A + real UtopiaApp top-level chrome, Escape guard, and focus return', async () => {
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
          return currentAiConfig;
        }
        if (command === 'nimi.shell.localApp.aiConfigLocalOptions') {
          const kind = typeof payload?.kind === 'string' ? payload.kind : 'local-loadouts';
          return { kind, options: [], truncated: false };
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
    parseAppManifestV2(utopiaManifestYaml),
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
    const mainSource = await fs.readFile(path.join(UTOPIA_ROOT, 'src/main.tsx'), 'utf8');
    assert.doesNotMatch(mainSource, /Environment Tuner/u, 'src/main.tsx must not hardcode aiSlots from nimi.app.yaml');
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
        && Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('配置模型路由')),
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

    // 4. Tuner panel delegates model selection via <nimi-model-pill slot-id="main"> + real mounted <nimi-shell> without a second AI config modal
    assert.ok(!container.querySelector('nimi-model-pill'));
    assert.ok(document.getElementById('nimi-shell-bootstrap'), 'expected src/main.tsx to inject #nimi-shell-bootstrap');
    const mountedShell = document.querySelector('nimi-shell') as (HTMLElement & {
      openCenter?: (target: { section: 'models'; slotId: string }) => void;
      closeCenter?: () => void;
    }) | null;
    assert.ok(mountedShell, 'expected src/main.tsx to mount real <nimi-shell>');
    assert.equal(typeof mountedShell.openCenter, 'function', 'expected <nimi-shell> custom element to be upgraded');
    const drawerCalls: Array<string | undefined> = [];
    const origOpenDrawer = mountedShell.openCenter!.bind(mountedShell);
    mountedShell.openCenter = (target) => {
      drawerCalls.push(target.slotId);
      origOpenDrawer(target);
    };
    try {
      const configTrigger = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('配置模型路由'),
      ) as HTMLButtonElement | undefined;
      assert.ok(configTrigger, 'expected 配置模型路由 button inside lazy tuner panel');
      await act(async () => {
        configTrigger.click();
      });
      await flushMicrotasks();
      assert.deepEqual(drawerCalls, ['main']);
      assert.equal(document.querySelector('[data-testid="utopia-model-config-modal"]'), null);
    } finally {
      mountedShell.openCenter = origOpenDrawer;
    }

    // 4b. Populate an in-progress draft in the floating drawer and verify Escape does NOT collapse the drawer
    //     or discard draft state when consumed (defaultPrevented, e.g. by <nimi-shell>) or when an aria-modal dialog is open.
    currentAiConfig = {
      revision: '1',
      config: {
        owner: { owner: { oneofKind: 'app', app: { appId: UTOPIA_APP_ID } } },
        capabilities: [
          {
            capabilityContract: 'text.generate',
            requiredFeatures: [],
            route: { oneofKind: 'local', local: {} },
          },
        ],
      },
      effectiveSelections: [
        {
          capabilityContract: 'text.generate',
          state: 'ready',
          resource: null,
          reasons: [],
        },
      ],
    };
    await act(async () => {
      mountedShell.dispatchEvent(new CustomEvent('nimi:slot-change', { detail: { slotId: 'main' }, bubbles: true }));
    });
    await waitForCondition(
      () => Boolean(container.querySelector('textarea[aria-label="自然语言洞天风物描述"]')),
      2000,
    );
    const chipBtn = container.querySelector('.utopia-icebreaker-chip') as HTMLButtonElement | null;
    assert.ok(chipBtn, 'expected inspiration chip button in ready tuner panel');
    await act(async () => {
      chipBtn.click();
    });
    await flushMicrotasks();
    const tunerTextarea = container.querySelector('textarea[aria-label="自然语言洞天风物描述"]') as HTMLTextAreaElement;
    const savedDraft = tunerTextarea.value;
    assert.ok(savedDraft.trim().length > 0, 'expected non-empty draft in tuner textarea');

    // (a) defaultPrevented Escape (as consumed by <nimi-shell> model drawer) must keep drawer open and preserve draft
    const consumeEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', consumeEscape, true);
    try {
      await act(async () => {
        dispatchEscape(document.body);
      });
      await flushMicrotasks();
    } finally {
      window.removeEventListener('keydown', consumeEscape, true);
    }
    assert.ok(
      container.querySelector('aside.utopia-floating-drawer'),
      'defaultPrevented Escape must NOT collapse Utopia floating drawer',
    );
    assert.equal(
      (container.querySelector('textarea[aria-label="自然语言洞天风物描述"]') as HTMLTextAreaElement | null)?.value,
      savedDraft,
      'defaultPrevented Escape must NOT discard in-progress draft text',
    );

    // (b) Escape while an active aria-modal="true" dialog is mounted must keep drawer open and preserve draft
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

    // Ensure <nimi-shell> model drawer is closed before testing unguarded Escape dismissal
    await act(async () => {
      mountedShell.closeCenter?.();
    });
    await flushMicrotasks();

    // 5. Escape with no modal open now dismisses the real floating drawer
    await act(async () => {
      dispatchEscape(document.body);
    });
    await waitForCondition(() => container.querySelector('aside.utopia-floating-drawer') === null, 2000);
  } finally {
    if (mountedRoot) {
      await act(async () => {
        mountedRoot?.unmount();
      });
    }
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

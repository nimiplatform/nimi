import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import { AppStoreProvider, useHomeDestination } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { homeRuntimeDestination, type HomeDestination } from '../src/shell/renderer/app-shell/providers/home-navigation.js';
import { CAPABILITY_INVENTORY_KEY } from '../src/shell/renderer/features/runtime-config/runtime-capability-inventory.js';
import runtimeConfigEn from '../src/shell/renderer/locales/en/46-runtimeConfig.json';
import { createDesktopI18n } from '../src/shell/renderer/i18n/desktop-i18n.js';
import { DesktopI18nResourceProvider } from '../src/shell/renderer/i18n/i18n-context.js';
import { getRuntimeSetupTaskStore, type RuntimeSetupTask } from '../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js';
import { parseNimiPortableAIProfile } from '@nimiplatform/sdk/ai';

// Renders the real AI Capabilities home against a fake SDK that records every
// Runtime call. The list must render, expand and refresh through reads only:
// no Loadout prepare / commit / select / delete and no environment apply.

const LOADOUT_WRITES = ['prepare', 'commit', 'select', 'delete'];

function wireAsset(id: string, contentId: string, entry: string) {
  return {
    modelAssetId: id, contentId, displayName: entry, entry,
    files: [{ relativePath: entry, sha256: 'x', sizeBytes: 10, nonExecutableContent: false }],
    totalSizeBytes: 10, contentVerified: true, catalogVerification: 0, unclassified: false,
    createdAt: '', updatedAt: '', latestIntegrityCheckedAt: '', duplicateContent: false, containsNonExecutableCode: false,
  };
}

function wirePlan(candidateLoadoutId: string, dependencyState: string) {
  return {
    planId: 'p', packId: '', productLabel: '', hostProfileId: '', platformTuple: '', runtimeDataRoot: '', consumerScope: '',
    cloudOnlyImpact: '', state: 'ready', reasonCode: '',
    dependencies: [dependencyState, 'ready_managed'].map((state, index) => ({ dependencyFamily: 'llama', dependencyId: index ? 'driver' : 'llama.cpp', consumerScope: '', required: true, state, sourceKind: '', confirmationRequired: false, environmentKey: 'k', selectedSourceRecordId: '', canonicalRoot: '', reasonCode: '', detail: '' })),
    requiredDependencyFamilies: [], aggregateSizeKnown: true, aggregateSizeBytes: 0, storageCategories: [], sourceOwners: [], noSystemMutation: true,
    candidateLoadoutId, candidateRevision: '1',
  };
}

function loadout(loadoutId: string, displayName: string, modelAssetId = 'gemma-q4') {
  return {
    loadoutId, capabilityContract: 'text.generate', displayName, validationState: 'configured', recipeId: 'r-text', recipeRevision: '1',
    implementation: { implementationId: 'impl', driverId: 'd', driverDialect: 'x' }, options: {},
    modelAxes: [{ slotId: 'main.gguf', displayLabel: 'Model', modelAssetId, expectedContentId: 'c1', recipeCompatible: true, reasons: [] as string[], presence: 'required', conditionalFeatures: [], resolution: 'configured' }],
    recipeCustody: [], implementationSupportedFeatures: [], configuredFeatures: [], textBehaviors: [], reasons: [] as string[], provenance: {},
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', revision: '1',
  };
}

const recipe = {
  recipeId: 'r-text', revision: '1', title: 'Gemma 4 text generation', capabilityContract: 'text.generate',
  implementation: { implementationId: 'impl', driverId: 'd', driverDialect: 'x' }, defaultOptions: {}, implementationSupportedFeatures: [],
  applicability: 'supported', reasons: [],
  slots: [{
    slotId: 'main.gguf', displayLabel: 'Model', recommendedContentIds: ['c1'], recommendedVariantIds: ['v1'], applicability: 'supported', reasons: [],
    modelContract: {}, presence: 'required', conditionalFeatures: [],
    offers: [{ candidate: { offerRef: 'o', title: 'Gemma', variantLabel: 'Q4', tags: [], categories: [], verified: true, installed: true, installable: false }, applicability: 'supported', reasons: [], installedModelAssetId: 'gemma-q4' }],
  }],
};

function createFakeSdk(incompleteExamples = false, multipleVersions = false, savedProfile = false, onlyImageSaved = false, initialInventory = Promise.resolve(), appRecommendation = false) {
  const calls: { loadoutWrites: string[]; rpc: string[]; environmentPlans: string[]; profileDeletes: string[]; inventorySignals: AbortSignal[] } = { loadoutWrites: [], rpc: [], environmentPlans: [], profileDeletes: [], inventorySignals: [] };
  let inventoryGate = initialInventory;
  const failedChecks = new Set(['L-failing']);
  const dependencyStates = new Map([['L-custom', 'needs_confirmation']]);
  const imageLoadout = {
    ...loadout('L-image', 'Image setup', 'image-model'),
    capabilityContract: 'image.generate', recipeId: 'r-image',
    modelAxes: [
      { ...loadout('unused', '').modelAxes[0]!, modelAssetId: 'image-model', expectedContentId: 'c-image' },
      { ...loadout('unused', '').modelAxes[0]!, slotId: 'text_encoder', modelAssetId: 'encoder', expectedContentId: 'c-encoder' },
    ],
  };
  const imageRecipe = { ...recipe, recipeId: 'r-image', title: 'Image model', capabilityContract: 'image.generate' };
  const aggregate = onlyImageSaved
    ? {
      loadouts: [imageLoadout],
      selections: [],
      selectionRevisions: {},
    }
    : {
      loadouts: [loadout('L-default', 'Default'), loadout('L-custom', 'Custom'), loadout('L-failing', 'Failing'), imageLoadout],
      selections: [{ capabilityContract: 'text.generate', loadoutId: 'L-default', effectiveDefaults: {} }],
      selectionRevisions: {},
    };
  const contentId = 'sha256:' + 'a'.repeat(64);
  const choiceRecipe = appRecommendation ? {
    ...recipe, recommendedOptions: {}, slots: [{ ...recipe.slots[0]!, recommendedContentIds: [contentId] }],
  } : multipleVersions ? { ...recipe, slots: [{ ...recipe.slots[0]!, offers: [
    { ...recipe.slots[0]!.offers[0]!, candidate: { ...recipe.slots[0]!.offers[0]!.candidate, title: 'Gemma 4 2B', variantLabel: 'Q4' } },
    { ...recipe.slots[0]!.offers[0]!, installedModelAssetId: 'gemma-q8', candidate: { ...recipe.slots[0]!.offers[0]!.candidate, offerRef: 'o2', title: 'Gemma 4 2B', variantLabel: 'Q8' } },
  ] }] } : recipe;
  if (multipleVersions) aggregate.loadouts[0]!.modelAxes = [];
  if (incompleteExamples) {
    failedChecks.clear();
    for (const id of ['L-custom', 'L-failing']) {
      const configuration = aggregate.loadouts.find((item) => item.loadoutId === id)!;
      configuration.displayName = 'Same name';
      configuration.validationState = id === 'L-custom' ? 'unresolved' : 'blocked';
      configuration.reasons = ['UNKNOWN_VALIDATION_REASON'];
      configuration.modelAxes[0]!.recipeCompatible = false;
      configuration.modelAxes[0]!.resolution = 'unresolved';
      configuration.modelAxes[0]!.reasons = ['AI_LOADOUT_MODEL_CONTRACT_FAILED'];
      dependencyStates.set(id, 'missing');
    }
  }
  const loadouts = new Proxy({
    get: async (options?: { signal?: AbortSignal }) => {
      if (options?.signal) { calls.inventorySignals.push(options.signal); await inventoryGate; }
      return aggregate;
    },
    listRecipes: async (capability?: string) => [choiceRecipe, imageRecipe].filter((item) => !capability || item.capabilityContract === capability),
  }, {
    get(target, key) {
      if (typeof key === 'string' && LOADOUT_WRITES.includes(key)) {
        return async () => { calls.loadoutWrites.push(key); throw new Error(`unexpected Loadout write ${key}`); };
      }
      return Reflect.get(target, key);
    },
  });
  const rpc = new Proxy({
    listModelAssets: async () => ({ assets: [wireAsset('gemma-q4', 'c1', 'gemma-4-e2b-it-Q4_K_M.gguf'), wireAsset('mystery', 'c-mystery', 'mystery.safetensors'), wireAsset('image-model', 'c-image', 'image.gguf'), wireAsset('encoder', 'c-encoder', 'encoder.gguf')], nextPageToken: '' }),
    listVerifiedAssets: async () => ({ assets: appRecommendation ? [{
      templateId: 'v1', title: 'Portable text model', kind: 'LOCAL_ASSET_KIND_CHAT', contentId,
      entry: 'text.gguf', files: ['text.gguf'], repo: 'example/text', revision: 'main',
      hashes: { 'text.gguf': 'b'.repeat(64) }, totalSizeBytes: 1024, tags: [], capabilities: ['text.generate'],
    }] : [], nextPageToken: '' }),
    listLocalEnvironmentDependencyJobs: async () => ({ jobs: [] }),
    collectDeviceProfile: async () => ({ profile: {
      os: 'windows', arch: 'amd64', totalRamBytes: '0', availableRamBytes: '0', diskFreeBytes: '0', ports: [],
      gpu: { available: false, vendor: '', model: '', totalVramBytes: '0', availableVramBytes: '0', memoryModel: 0 },
      python: { available: false, version: '' }, npu: { available: false, ready: false, vendor: '', runtime: '', detail: '' },
    } }),
    resolveLocalEnvironmentPlan: async (request: { capabilityContract: string; candidateLoadoutId: string }) => {
      calls.environmentPlans.push(request.candidateLoadoutId);
      if (failedChecks.has(request.candidateLoadoutId)) throw new Error('runtime unavailable');
      return { plan: wirePlan(request.candidateLoadoutId, dependencyStates.get(request.candidateLoadoutId) ?? 'ready_managed') };
    },
  }, {
    get(target, key) {
      if (typeof key === 'string') calls.rpc.push(key);
      const value = Reflect.get(target, key);
      if (value === undefined && typeof key === 'string') {
        return async () => { throw new Error(`unexpected local RPC ${key}`); };
      }
      return value;
    },
  });
  const sdk = {
    appId: () => 'nimi.chat',
    machineProduct: () => ({ local: { loadouts }, apps: { listApprovedAppCatalogTargets: async () => ({ reasonCode: 'ACTION_EXECUTED', targets: [] }) } }),
    localEnvironmentRpc: () => rpc,
    accountProduct: () => ({ profiles: { list: async () => {
      if (!savedProfile) return [];
      const cloud = { route: 'cloud', requiredFeatures: [],
        target: { provider: 'openai', modelId: 'test-model', wireDialect: 'openai.chat_completions', targetSource: 'catalog' } };
      const source = parseNimiPortableAIProfile({ profileId: 'saved-profile', title: 'Saved profile', capabilities: {
        'text.generate': cloud,
        'image.generate': cloud,
      } });
      return [{ source, artifactJson: JSON.stringify(source), record: { updatedAt: { seconds: 1 } } }];
    }, delete: async (profileId: string) => {
      calls.profileDeletes.push(profileId);
      savedProfile = false;
    } } }),
    accountRuntime: () => ({ auth: {} }),
    withRuntimeProtectedScopes: async (_scopes: unknown, run: () => unknown) => run(),
  };
  return { sdk, calls, failedChecks, dependencyStates,
    holdInventoryReads() { let release!: () => void; inventoryGate = new Promise(resolve => { release = resolve; }); return release; },
  };
}

async function withHome(run: (ui: {
  document: Document;
  calls: ReturnType<typeof createFakeSdk>['calls'];
  failCheck: (loadoutId: string) => void;
  passCheck: (loadoutId: string) => void;
  setDependencyState: (loadoutId: string, state: string) => void;
  recheck: (loadoutId: string) => Promise<void>;
  focusedTask: () => RuntimeSetupTask | undefined;
  tasks: () => readonly RuntimeSetupTask[];
  switchAccount: (accountId: string) => Promise<void>;
  navigate: (destination: HomeDestination) => Promise<void>;
  inventoryState: () => { active: boolean; observers: number };
  holdInventoryReads: () => () => void;
  refreshInventory: () => Promise<void>;
  back: () => Promise<void>;
  forward: () => Promise<void>;
  click: (selector: string) => Promise<void>;
  waitFor: (selector: string, predicate?: (element: HTMLElement) => boolean) => Promise<HTMLElement>;
}) => Promise<void>, options: {
  incompleteExamples?: boolean;
  diagnosticsInitiallyOpen?: boolean;
  profileOwnerAppId?: string;
  appRecommendation?: boolean;
  profileSlots?: boolean;
  setupTask?: 'profile' | 'standalone';
  multipleVersions?: boolean;
  savedProfile?: boolean;
  onlyImageSaved?: boolean;
  initialInventory?: Promise<void>;
} = {}) {
  const { incompleteExamples = false, diagnosticsInitiallyOpen = false, profileOwnerAppId } = options;
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost', pretendToBeVisual: true });
  dom.window.HTMLElement.prototype.scrollTo = function(options?: ScrollToOptions | number, y?: number) {
    this.scrollTop = typeof options === 'number' ? y ?? 0 : options?.top ?? 0;
    this.scrollLeft = typeof options === 'number' ? options : options?.left ?? 0;
  };
  class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false;
  const values = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator, localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement, HTMLButtonElement: dom.window.HTMLButtonElement, HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLSelectElement: dom.window.HTMLSelectElement, Element: dom.window.Element, Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter, DocumentFragment: dom.window.DocumentFragment, MutationObserver: dom.window.MutationObserver,
    ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver ?? ResizeObserverStub,
    CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, getComputedStyle: dom.window.getComputedStyle,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true,
    ...(options.multipleVersions || options.profileSlots ? { __NIMI_ELECTRON_TEST__: { invoke: async (command: string) => {
      assert.equal(command, 'runtime_account_session_status');
      return { sequence: '1', state: 'authenticated', reasonCode: 1, accountReasonCode: 1, authorizationRevision: 'authorization-test',
        accountProjection: { accountId: 'test-account', displayName: 'Test', realmEnvironmentId: 'test' } };
    } } } : {}),
  };
  const domClasses = Object.getOwnPropertyNames(dom.window).filter((name) => /^(?:HTML|SVG)\w*Element$|Event$/u.test(name) && !(name in values));
  for (const name of domClasses) (values as Record<string, unknown>)[name] = (dom.window as unknown as Record<string, unknown>)[name];
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { TooltipProvider } = await import('@nimiplatform/kit/ui');
  const { DesktopRendererBindingProvider } = await import('../src/shell/renderer/renderer/binding-context.js');
  const { AiSettingsPage } = await import('../src/shell/renderer/features/runtime-config/runtime-config-page-ai-settings.js');
  const testI18n = createInstance();
  const i18nResource = createDesktopI18n({ initialLocale: 'en', development: false, now: Date.now });
  await i18nResource.init();
  await testI18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: incompleteExamples ? { runtimeConfig: runtimeConfigEn } : {} } } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { createSetupAccountStore, projectSetupAccount, setupAccount } = await import('./helpers/setup-task-account.js');
  const store = createSetupAccountStore(setupAccount('test-account', 'test', 'authorization-test'));
  const taskStore = getRuntimeSetupTaskStore(store);
  const setupTask = options.setupTask ? taskStore.createTask({
    capabilityContract: 'text.generate',
    source: { kind: 'runtime', accountId: 'test-account' },
  }) : undefined;
  if (setupTask) taskStore.updateTask(setupTask.taskId, () => ({
    status: 'review',
    candidateLoadoutId: 'L-default',
    candidateRevisionBaseline: '1',
    draft: {
      route: 'local', recipeId: 'r-text', reviewChoices: { 'main.gguf': 'o' },
      ...(options.setupTask === 'profile' ? { profileUseId: 'profile-review', profileTitle: 'My profile' } : {}),
    },
  }));
  store.navigation.reset(homeRuntimeDestination(diagnosticsInitiallyOpen ? 'advancedDiagnostics' : 'aiSettings', {
    ...(setupTask ? { setupTaskId: setupTask.taskId } : {}),
  }));
  if (options.appRecommendation) {
    queryClient.setQueryData(['desktop', 'apps-overview'], {
      status: 'loaded', entries: [
        { identity: { appId: profileOwnerAppId, entryKey: 'selected', sourceClass: 'development', displayName: 'Reader' },
          localDevelopment: { capabilityContractRefs: ['text.generate'] },
          committedRelease: null, iconUrl: null },
        { identity: { appId: profileOwnerAppId, entryKey: 'another', sourceClass: 'verified', displayName: 'Reader' },
          appInfo: { capabilityContractRefs: ['image.generate'] }, committedRelease: {}, localDevelopment: null, iconUrl: null },
      ],
    });
  }
  const { sdk, calls, failedChecks, dependencyStates, holdInventoryReads } = createFakeSdk(incompleteExamples, options.multipleVersions, options.savedProfile, options.onlyImageSaved, options.initialInventory, options.appRecommendation);
  if (options.profileSlots) {
    queryClient.setQueryData(['desktop', 'apps-overview'], {
      status: 'loaded', entries: ['Reader', 'Notes', 'Empty'].map(name => ({
        identity: { appId: 'example.' + name.toLowerCase(), sourceClass: 'verified', displayName: name },
        appInfo: { capabilityContractRefs: ['text.generate'] },
        committedRelease: { appAccess: name === 'Notes' ? [] : ['runtime.consume'] }, localDevelopment: null, iconUrl: null,
      })),
    });
  }
  if (options.profileSlots || profileOwnerAppId) {
    const product = sdk.accountProduct();
    sdk.accountProduct = () => ({ ...product, appAIConfig: (appId: string) => ({
      get: async (query: { includeRecords: boolean; slotId?: string }) => {
        assert.equal(query.includeRecords, true);
        return {
          records: appId === 'example.empty' ? [] : [{ slotId: appId === 'example.reader' ? 'search' : 'notes' }],
          allowedRoutes: query.slotId === 'notes' ? ['local'] : ['local', 'cloud', 'external'],
          config: null, revision: '0',
        };
      },
    }) });
  }
  const bindings = { app: { commands: {} }, sdk } as unknown as DesktopCanonicalRendererBindings;
  const root = createRoot(dom.window.document.getElementById('root')!);
  const noop = () => undefined;
  function WorkspaceHarness() {
    const destination = useHomeDestination();
    const diagnostics = destination.id === 'diagnostics';
    const modelFiles = destination.id === 'runtime' && destination.runtime?.page === 'modelLibrary'
      && destination.runtime.section === 'downloaded';
    return <AiSettingsPage
      modelFiles={modelFiles ? <div data-testid="model-files-test-content" /> : undefined}
      advancedDiagnostics={diagnostics ? {
        content: <div data-testid="diagnostics-test-content" />,
        onClose: () => { void store.navigation.push(homeRuntimeDestination('aiSettings')); },
      } : undefined}
      runtimeWritesDisabled={false}
      focusedTaskId={destination.runtime?.setupTaskId ?? null}
      actionFocus={undefined}
      savedConfigsContext={null}
      profileUseOwner={profileOwnerAppId ? {
        kind: 'app', ownerAppId: profileOwnerAppId,
        returnFocus: options.appRecommendation
          ? 'home:' + encodeURIComponent(JSON.stringify({ id: 'apps', appSection: 'ai-models', appId: profileOwnerAppId, appEntryKey: 'selected', appConfigRef: 'notes' }))
          : `apps:${profileOwnerAppId}`,
        ...(options.appRecommendation && { configRef: 'notes' }),
      } : null}
      onOpenSetupTask={noop}
      onCloseSetupTask={() => { void store.navigation.push(homeRuntimeDestination('aiSettings')); }}
      onOpenModelFiles={() => { void store.navigation.push(homeRuntimeDestination('modelLibrary', { section: 'downloaded' })); }}
      onOpenSavedConfigs={noop}
      onOpenModelMarket={noop}
      onOpenAdvancedDiagnostics={() => { void store.navigation.push(homeRuntimeDestination('advancedDiagnostics')); }}
      onOpenCloudServices={noop}
      onClearActionFocus={noop}
      onCloseProfileUseOwner={noop}
      onCloseSavedConfigs={noop}
    />;
  }
  const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
  const waitFor = async (selector: string, predicate: (element: HTMLElement) => boolean = () => true) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const element = dom.window.document.querySelector<HTMLElement>(selector);
      if (element && predicate(element)) return element;
      await tick();
    }
    throw new Error(`timed out waiting for ${selector}: ${dom.window.document.body.textContent}`);
  };
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={testI18n}>
          <DesktopI18nResourceProvider resource={i18nResource}>
          <QueryClientProvider client={queryClient}>
            <AppStoreProvider store={store}>
              <DesktopRendererBindingProvider bindings={bindings}>
                <TooltipProvider>
                <WorkspaceHarness />
                </TooltipProvider>
              </DesktopRendererBindingProvider>
            </AppStoreProvider>
          </QueryClientProvider>
          </DesktopI18nResourceProvider>
        </I18nextProvider>,
      ),
    );
    await run({
      document: dom.window.document,
      calls,
      navigate: async destination => { await act(async () => { await store.navigation.push(destination); }); },
      inventoryState: () => {
        const query = queryClient.getQueryCache().find({ queryKey: CAPABILITY_INVENTORY_KEY, exact: true });
        return { active: query?.isActive() ?? false, observers: query?.getObserversCount() ?? 0 };
      },
      holdInventoryReads,
      refreshInventory: async () => { await act(async () => { void queryClient.invalidateQueries({ queryKey: CAPABILITY_INVENTORY_KEY, exact: true }); }); },
      tasks: () => taskStore.getSnapshot().tasks,
      focusedTask: () => setupTask ? getRuntimeSetupTaskStore(store).getTask(setupTask.taskId) : undefined,
      switchAccount: async accountId => {
        await act(async () => projectSetupAccount(store, setupAccount(accountId, 'test', 'authorization-test')));
      },
      back: async () => { await act(async () => { await store.navigation.back(); }); },
      forward: async () => { await act(async () => { await store.navigation.forward(); }); },
      failCheck: (loadoutId) => { failedChecks.add(loadoutId); },
      passCheck: (loadoutId) => { failedChecks.delete(loadoutId); },
      setDependencyState: (loadoutId, state) => { dependencyStates.set(loadoutId, state); },
      recheck: async (loadoutId) => {
        await act(async () => {
          await queryClient.refetchQueries({ queryKey: ['runtime', 'loadout-environment', loadoutId] });
        });
      },
      waitFor,
      click: async (selector) => {
        const element = dom.window.document.querySelector<HTMLElement>(selector);
        assert.ok(element, `missing ${selector}`);
        await act(async () => element.click());
      },
    });
  } finally {
    await act(async () => root.unmount());
    if (setupTask) {
      taskStore.stopTask(setupTask.taskId);
      taskStore.dismissTask(setupTask.taskId);
    }
    queryClient.clear();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('installed resources appear before saved configurations finish checking', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  await withHome(async ui => {
    const row = await ui.waitFor('[data-testid="local-model-variant:c1"]');
    assert.equal(row.querySelector('[data-testid="local-model-not-configured"]'), null);
    assert.equal(row.querySelector('[data-testid="local-model-use-not-identified"]'), null);
    assert.equal(row.querySelector('[data-testid^="local-model-configure:"]'), null);
    await act(async () => resolve());
    await ui.waitFor('[data-testid="local-model-configuration-badge:L-default"]');
  }, { initialInventory: promise });
});

test('the retained AI workspace stops inventory reads on Cloud and Apps while diagnostics keeps its visible capability rail', async () => {
  await withHome(async ui => {
    await ui.waitFor('[data-testid="ai-capability:text.generate"]');
    assert.equal(ui.inventoryState().active, true);
    const before = ui.calls.inventorySignals.length;
    const release = ui.holdInventoryReads();
    try {
      await ui.refreshInventory();
      await ui.waitFor('[data-testid="ai-capabilities-workspace"]', () => ui.calls.inventorySignals.length > before);
      const pending = ui.calls.inventorySignals.at(-1)!;
      await ui.navigate({ id: 'cloud' });
      assert.ok(ui.document.querySelector('[data-testid="ai-capabilities-workspace"]'), 'the existing workspace remains mounted');
      assert.equal(ui.inventoryState().active, false);
      assert.equal(ui.inventoryState().observers, 1);
      assert.equal(pending.aborted, true);
      await ui.navigate({ id: 'apps' });
      assert.equal(ui.inventoryState().active, false);
      await act(async () => release());
      await ui.navigate({ id: 'runtime' });
      await ui.waitFor('[data-testid="ai-capability:text.generate"]', () => ui.calls.inventorySignals.length > before + 1);
      assert.equal(ui.inventoryState().active, true, 'the default runtime page is AI Capabilities');
      await ui.navigate({ id: 'diagnostics' });
      await ui.waitFor('[data-testid="diagnostics-test-content"]');
      assert.equal(ui.inventoryState().active, true, 'diagnostics still renders the live capability rail');
      await ui.navigate(homeRuntimeDestination('modelLibrary'));
      assert.equal(ui.inventoryState().active, false);
      assert.deepEqual(ui.calls.loadoutWrites, []);
    } finally { release(); }
  });
});

test('Profile inventory follows its AI workspace without discarding the setup task or its choices', async () => {
  await withHome(async ui => {
    await ui.waitFor('[data-testid="ai-profile-use-review"]');
    assert.equal(ui.inventoryState().observers, 2);
    const task = ui.focusedTask()!;
    const choices = task.draft?.reviewChoices;
    await ui.navigate({ id: 'cloud' });
    assert.equal(ui.inventoryState().active, false);
    assert.equal(ui.focusedTask()?.taskId, task.taskId);
    assert.deepEqual(ui.focusedTask()?.draft?.reviewChoices, choices);
    await ui.back();
    await ui.waitFor('[data-testid="ai-profile-use-review"]');
    assert.equal(ui.inventoryState().active, true);
    assert.equal(ui.inventoryState().observers, 2);
    assert.equal(ui.focusedTask()?.status, task.status);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { setupTask: 'profile' });
});

test('returning from a profile item keeps its task and choices in the enclosing review', async () => {
  await withHome(async (ui) => {
    const review = await ui.waitFor('[data-testid="ai-profile-use-review"]');
    const inspect = Array.from(review.querySelectorAll('button')).find((button) => button.textContent === 'runtimeConfig.profileRun.inspect');
    assert.ok(inspect);
    await act(async () => inspect.click());
    const back = await ui.waitFor('[data-testid="runtime-setup-task-close"]');
    assert.equal(back.textContent, 'runtimeConfig.profileRun.back');
    await ui.click('[data-testid="runtime-setup-task-close"]');
    await ui.waitFor('[data-testid="ai-profile-use-review"]');
    assert.equal(ui.focusedTask()?.status, 'review');
    assert.deepEqual(ui.focusedTask()?.draft?.reviewChoices, { 'main.gguf': 'o' });
    assert.equal(ui.document.querySelector('[data-testid="ai-setup-task-unavailable"]'), null);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { setupTask: 'profile' });
});

test('profile detail history restores the same capability subset after leaving and returning', async () => {
  await withHome(async (ui) => {
    await ui.waitFor('[data-testid="runtime-ai-settings-profile-use:saved-profile"]');
    await ui.click('[data-testid="runtime-ai-settings-profile-use:saved-profile"]');
    await ui.waitFor('[data-testid="runtime-ai-settings-profile-use-panel"]', (element) => element.querySelectorAll('input[type="checkbox"]').length === 2);
    const check = '[data-testid="runtime-ai-settings-profile-use-panel"] input[type="checkbox"]';
    await ui.click(check);
    await ui.click('[data-testid="ai-capability:text.generate"]');
    await ui.back();
    await ui.waitFor(check);
    assert.equal(ui.document.querySelector<HTMLInputElement>(check)?.checked, false);
    await ui.forward();
    await ui.waitFor('[data-testid="ai-capability-detail:text.generate"]');
    await ui.back();
    await ui.waitFor(check);
    assert.equal(ui.document.querySelector<HTMLInputElement>(check)?.checked, false);
    await ui.back();
    await ui.waitFor('[data-testid="runtime-ai-settings-profile-selection"]');
    await ui.forward();
    await ui.waitFor(check);
    assert.equal(ui.document.querySelector<HTMLInputElement>(check)?.checked, false);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { savedProfile: true, profileOwnerAppId: 'test.app' });
});

test('profile overview and nested details share version choices across close and history restoration', async () => {
  await withHome(async (ui) => {
    const choice = '[data-testid="runtime-setup-task-choice:main.gguf"]';
    const toggle = '[data-testid="runtime-setup-task-choice-toggle:main.gguf"]';
    await ui.waitFor(choice);
    await ui.click(toggle);
    await ui.click('input[type="radio"]:not(:checked)');
    assert.equal(ui.focusedTask()?.draft?.reviewChoices?.['main.gguf'], 'o2');
    const inspect = Array.from(ui.document.querySelectorAll('button')).find((button) => button.textContent === 'runtimeConfig.profileRun.inspect');
    assert.ok(inspect);
    await act(async () => inspect.click());
    await ui.waitFor(choice, (element) => element.textContent?.includes('Q8') === true);
    await ui.click(toggle);
    await ui.click('input[type="radio"]:not(:checked)');
    assert.equal(ui.focusedTask()?.draft?.reviewChoices?.['main.gguf'], 'o');
    await ui.click('[data-testid="runtime-setup-task-close"]');
    await ui.waitFor('[data-testid="ai-profile-use-review"]');
    await ui.waitFor(choice, (element) => element.textContent?.includes('Q4') === true);
    const close = Array.from(ui.document.querySelectorAll('[data-testid="ai-profile-use-review"] button')).find((button) => button.textContent === 'Common.close') as HTMLButtonElement;
    assert.ok(close);
    await act(async () => close.click());
    await ui.back();
    await ui.waitFor(choice, (element) => element.textContent?.includes('Q4') === true);
    assert.equal(ui.focusedTask()?.draft?.reviewChoices?.['main.gguf'], 'o');
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { setupTask: 'profile', multipleVersions: true });
});

test('the AI workspace hides an old setup link after switching accounts and restores it for the owner', async () => {
  await withHome(async ui => {
    await ui.waitFor('[data-testid="runtime-setup-task-close"]');
    const task = ui.focusedTask()!;
    const link = homeRuntimeDestination('aiSettings', { setupTaskId: task.taskId });
    await ui.switchAccount('other-account');
    await ui.navigate(link);
    await ui.waitFor('[data-testid="ai-setup-task-unavailable"]');
    assert.equal(ui.focusedTask(), undefined);
    assert.equal(ui.document.querySelector('[data-testid="runtime-setup-task-close"]'), null);
    await ui.switchAccount('test-account');
    await ui.navigate(link);
    await ui.waitFor('[data-testid="runtime-setup-task-close"]');
    assert.equal(ui.focusedTask()?.taskId, task.taskId);
    assert.deepEqual(ui.focusedTask()?.draft?.reviewChoices, task.draft?.reviewChoices);
    assert.equal(ui.focusedTask()?.authorization, undefined);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { setupTask: 'standalone' });
});

test('standalone drafts still discard on close, and their historical page offers an explicit return', async () => {
  await withHome(async (ui) => {
    await ui.waitFor('[data-testid="runtime-setup-task-close"]');
    await ui.click('[data-testid="runtime-setup-task-close"]');
    await ui.waitFor('[data-testid="ai-capability-detail:text.generate"]');
    assert.equal(ui.focusedTask(), undefined);
    await ui.back();
    const unavailable = await ui.waitFor('[data-testid="ai-setup-task-unavailable"]');
    assert.ok(unavailable.textContent?.includes('runtimeConfig.setupTaskUnavailable'));
    await ui.click('[data-testid="ai-setup-task-unavailable-return"]');
    await ui.waitFor('[data-testid="ai-profile-quick-start"]');
    assert.equal(ui.document.querySelector('[data-testid="ai-setup-task-unavailable"]'), null);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { setupTask: 'standalone' });
});

test('diagnostics shares the right pane, preserves the capability rail and returns directly to details or home', async () => {
  await withHome(async (ui) => {
    await ui.waitFor('[data-testid="diagnostics-test-content"]');
    const row = await ui.waitFor('[data-testid="ai-capability:text.generate"]');
    const detailPane = ui.document.querySelector('[data-testid="ai-capabilities-detail-pane"]')!;
    assert.ok(detailPane.contains(ui.document.querySelector('[data-testid="diagnostics-test-content"]')));
    assert.equal(ui.document.querySelector('[data-testid="ai-capabilities-advanced-diagnostics"]')?.getAttribute('aria-current'), 'page');
    assert.equal(row.getAttribute('aria-current'), null);
    await ui.click('[data-testid="ai-capability:text.generate"]');
    await ui.waitFor('[data-testid="ai-capability-detail:text.generate"]');
    assert.equal(ui.document.querySelector('[data-testid="diagnostics-test-content"]'), null);
    assert.strictEqual(ui.document.querySelector('[data-testid="ai-capability:text.generate"]'), row);
    assert.equal(row.getAttribute('aria-current'), 'page');
    await ui.click('[data-testid="ai-capabilities-advanced-diagnostics"]');
    await ui.waitFor('[data-testid="diagnostics-test-content"]');
    await ui.click('[data-testid="ai-capabilities-overview"]');
    await ui.waitFor('[data-testid="ai-profile-quick-start"]');
    assert.equal(ui.document.querySelector('[data-testid="diagnostics-test-content"]'), null);
    assert.strictEqual(ui.document.querySelector('[data-testid="ai-capability:text.generate"]'), row);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { diagnosticsInitiallyOpen: true });
});

test('capability search filters the rail by label, group, ID or selected model while preserving the current detail', async () => {
  await withHome(async (ui) => {
    const text = '[data-testid="ai-capability:text.generate"]';
    const image = '[data-testid="ai-capability:image.generate"]';
    const rail = await ui.waitFor('.desktop-module-sidebar');
    const search = rail.querySelector<HTMLInputElement>('[data-testid="ai-capabilities-search"] input')!;
    const enter = async (query: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    const count = () => rail.querySelector('[data-testid="ai-capabilities-search"] [role="status"]')?.textContent;
    await ui.waitFor(text, row => row.textContent!.includes('Gemma'));
    assert.match(count()!, /2$/);
    await enter('geMMA');
    assert.equal(rail.querySelector(image), null);
    assert.ok(rail.querySelector(`${text} [data-rail-state="ready"]`));
    assert.match(count()!, /1$/);
    assert.ok(ui.document.querySelector('[data-testid="ai-profile-quick-start"]'));
    await ui.click(text);
    const detail = await ui.waitFor('[data-testid="ai-capability-detail:text.generate"]');
    await enter('  IMAGE GENERATION  ');
    assert.equal(rail.querySelector(text), null);
    assert.ok(rail.querySelector(image));
    await act(async () => {
      search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    assert.equal(ui.document.activeElement, rail.querySelector(image), 'Down skips Overview and focuses the matching capability');
    assert.strictEqual(ui.document.querySelector('[data-testid="ai-capability-detail:text.generate"]'), detail);
    assert.equal(rail.querySelectorAll('.desktop-sidebar__section-label').length, 1);
    await enter('conversation');
    assert.equal(rail.querySelector(text)?.getAttribute('aria-current'), 'page');
    assert.equal(rail.querySelector(image), null);
    await enter('IMAGE.GENERATE');
    assert.ok(rail.querySelector(image));
    assert.equal(rail.querySelector(text), null);
    await enter('Same name'); // Unselected configuration names do not appear on the rail.
    assert.match(count()!, /0$/);
    assert.ok(rail.textContent?.includes('No matching capabilities.'));
    assert.equal(rail.querySelectorAll('.desktop-sidebar__section-label').length, 0);
    for (const id of ['overview', 'account-defaults', 'external-executors', 'model-files', 'advanced-diagnostics']) {
      assert.ok(rail.querySelector(`[data-testid="ai-capabilities-${id}"]`));
    }
    assert.strictEqual(ui.document.querySelector('[data-testid="ai-capability-detail:text.generate"]'), detail);
    await ui.click('[data-testid="ai-capabilities-search"] button');
    assert.equal(search.value, '');
    assert.match(count()!, /2$/);
    assert.equal(rail.querySelector(text)?.getAttribute('aria-current'), 'page');
    assert.ok(rail.querySelector(image));
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { incompleteExamples: true });
});

test('capabilities and bottom tools keep one selection through navigation and history', async () => {
  await withHome(async (ui) => {
    const capability = '[data-testid="ai-capability:text.generate"]';
    const modelFiles = '[data-testid="ai-capabilities-model-files"]';
    const diagnostics = '[data-testid="ai-capabilities-advanced-diagnostics"]';
    const railRow = await ui.waitFor(capability);
    const assertSelection = (selector: string) => {
      const active = ui.document.querySelectorAll('.desktop-module-sidebar [data-active="true"]');
      const current = ui.document.querySelectorAll('.desktop-module-sidebar [aria-current="page"]');
      assert.equal(active.length, 1);
      assert.equal(current.length, 1);
      assert.strictEqual(active[0], ui.document.querySelector(selector));
      assert.strictEqual(current[0], active[0]);
    };
    await ui.click(capability);
    await ui.waitFor('[data-testid="ai-capability-detail:text.generate"]');
    assertSelection(capability);
    await ui.click(modelFiles);
    const files = await ui.waitFor('[data-testid="model-files-test-content"]');
    assert.ok(ui.document.querySelector('[data-testid="ai-capabilities-detail-pane"]')?.contains(files));
    assert.equal(ui.document.querySelector('[data-testid="ai-capability-detail:text.generate"]'), null);
    assert.equal(ui.inventoryState().active, true, 'model files keeps the live capability rail');
    assertSelection(modelFiles);
    await ui.click(diagnostics);
    await ui.waitFor('[data-testid="diagnostics-test-content"]');
    assertSelection(diagnostics);
    await ui.back();
    await ui.waitFor('[data-testid="model-files-test-content"]');
    assertSelection(modelFiles);
    await ui.back();
    await ui.waitFor('[data-testid="ai-capability-detail:text.generate"]');
    assertSelection(capability);
    await ui.forward();
    await ui.waitFor('[data-testid="model-files-test-content"]');
    assertSelection(modelFiles);
    assert.strictEqual(ui.document.querySelector(capability), railRow);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  });
});

test('an App profile entry opens the setup chooser with its owner instead of the capabilities overview', async () => {
  await withHome(async (ui) => {
    await ui.waitFor('[data-testid="runtime-ai-settings-profile-selection-empty"]');
    assert.ok(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-selection"]'));
    assert.equal(ui.document.querySelector('h1')?.textContent, 'runtimeConfig.aiSettings.profileSelectionTitle');
    assert.ok(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-owner-banner"]')?.textContent?.includes('test.persona'));
    assert.ok(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-import"]'));
    assert.equal(ui.document.querySelector('[data-testid="ai-profile-quick-start"]'), null);
    assert.equal(ui.document.querySelector('[data-testid="local-model-list"]'), null);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { profileOwnerAppId: 'test.persona' });
});

test('profile library card menu offers export and delete, and delete removes the saved setup after confirmation', async () => {
  await withHome(async (ui) => {
    await ui.waitFor('[data-testid="runtime-ai-settings-profile:saved-profile"]');
    await ui.click('[data-testid="runtime-ai-settings-profile-menu:saved-profile"]');
    const menuItems = [...ui.document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    assert.ok(menuItems.some((item) => item.textContent === 'runtimeConfig.aiSettings.profileExportFile'));
    const deleteItem = menuItems.find((item) => item.textContent === 'runtimeConfig.aiSettings.profileDelete');
    assert.ok(deleteItem);
    await act(async () => deleteItem.click());
    await ui.waitFor('[role="dialog"][aria-modal="true"]');
    await act(async () => {
      const dialog = ui.document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
      const confirm = [...(dialog?.querySelectorAll('button') ?? [])]
        .find((button) => button.textContent === 'runtimeConfig.aiSettings.profileDelete');
      assert.ok(confirm);
      confirm.click();
    });
    await ui.waitFor('[data-testid="runtime-ai-settings-profile-selection-empty"]');
    assert.deepEqual(ui.calls.profileDeletes, ['saved-profile']);
    assert.equal(ui.document.querySelector('[data-testid="runtime-ai-settings-profile:saved-profile"]'), null);
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { savedProfile: true });
});

test('the home lists on-device models, expands with read-only candidate checks, refreshes and opens setup without any Loadout write', async () => {
  await withHome(async (ui) => {
    // Render: the default configuration reuses the inventory plan; the unidentified file says so.
    const defaultBadge = await ui.waitFor('[data-testid="local-model-configuration-badge:L-default"]',
      element => !element.querySelector('[data-state]'));
    assert.equal(defaultBadge.querySelector('[data-state]'), null, 'ready status stays out of the collapsed summary');
    assert.ok(!defaultBadge.textContent?.includes('runtimeConfig.localModels.defaultLabel'));
    assert.ok(ui.document.querySelector('[data-testid="local-model-variant:c-mystery"] [data-testid="local-model-use-not-identified"]'));
    // A known model family shows its brand mark; an unrecognized file keeps its monogram.
    assert.ok(await ui.waitFor('[data-testid="local-model:content:c1"] [data-model-family-logo="google-color"]'));
    assert.ok(!ui.document.querySelector('[data-testid="local-model:content:c-mystery"] [data-model-family-logo]'));
    assert.deepEqual(ui.calls.environmentPlans.filter(Boolean), ['L-default'], 'only the selected configuration resolves before a row is expanded');
    assert.ok(!ui.document.querySelector('[data-testid="local-model-configuration:L-custom"]'), 'non-default configurations stay collapsed');

    // Expand: the non-default configurations resolve their own candidate plans; a failed check stays unknown.
    await ui.click('[data-testid="local-model-variant-toggle:c1"]');
    const defaultDetail = await ui.waitFor('[data-testid="local-model-configuration:L-default"]');
    assert.equal(defaultDetail.getAttribute('data-state'), 'ready');
    assert.ok(defaultDetail.textContent?.includes('runtimeConfig.localModels.defaultLabel'));
    assert.ok(defaultDetail.textContent?.includes('runtimeConfig.localModels.reason.ready'));
    const custom = await ui.waitFor('[data-testid="local-model-configuration:L-custom"]', (element) => element.getAttribute('data-state') !== 'unknown');
    assert.equal(custom.getAttribute('data-state'), 'attention');
    assert.equal(custom.getAttribute('data-reason'), 'environment-missing');
    assert.equal(custom.getAttribute('data-missing'), 'llama.cpp');
    const failing = await ui.waitFor('[data-testid="local-model-configuration:L-failing"]', (element) => element.getAttribute('data-reason') === 'check-failed');
    assert.equal(failing.getAttribute('data-state'), 'unknown');
    assert.ok(ui.document.querySelector('[data-testid="local-model-configuration-check:L-failing"]'), 'a failed check offers a retry');
    assert.deepEqual([...new Set(ui.calls.environmentPlans.filter(Boolean))].sort(), ['L-custom', 'L-default', 'L-failing']);

    // Reopening Overview refreshes the list without a write.
    const reads = ui.calls.inventorySignals.length;
    await ui.click('[data-testid="ai-capabilities-overview"]');
    assert.ok(ui.calls.inventorySignals.length > reads);
    await ui.waitFor('[data-testid="local-model-configuration-badge:L-default"]');

    // Multiple configurations offer a choice in place, then open the exact non-default one.
    await ui.click('[data-testid="local-model-view:c1"]');
    await ui.waitFor('[data-testid="local-model-open-configuration:L-custom"]');
    assert.ok(ui.document.querySelector('[data-testid="local-model-list"]'));
    await ui.click('[data-testid="local-model-open-configuration:L-custom"]');
    await ui.waitFor('[data-testid="loadout-manage:L-custom"]');
    assert.equal(ui.document.querySelector('[data-testid="loadout-manage:L-default"]'), null);
    const rail = await ui.waitFor('[data-testid="ai-capability:text.generate"]', (element) => element.getAttribute('aria-current') === 'page');
    assert.ok(rail);

    assert.deepEqual(ui.calls.loadoutWrites, []);
    const rpcMethods = [...new Set(ui.calls.rpc)].sort();
    assert.deepEqual(rpcMethods.filter((name) => !['listModelAssets', 'listVerifiedAssets', 'collectDeviceProfile', 'resolveLocalEnvironmentPlan', 'listLocalEnvironmentDependencyJobs', 'then'].includes(name)), [], `only read RPCs are allowed, saw ${rpcMethods.join(', ')}`);
  });
});

for (const [contentId, buttonKey] of [
  ['c-image', 'viewConfiguration'],
  ['c-encoder', 'viewOwningConfiguration'],
] as const) {
  test(`${contentId} opens its exact linked configuration without changing the default`, async () => {
    await withHome(async (ui) => {
      const button = await ui.waitFor(`[data-testid="local-model-view:${contentId}"]`);
      assert.ok(button.textContent?.includes(`runtimeConfig.localModels.${buttonKey}`));
      if (contentId === 'c-encoder') {
        const row = ui.document.querySelector('[data-testid="local-model-variant:c-encoder"]');
        assert.ok(row?.textContent?.includes('runtimeConfig.localModels.companionFor'));
        assert.ok(row?.textContent?.includes('runtimeConfig.localModels.usedBy'));
      }
      await ui.click(`[data-testid="local-model-view:${contentId}"]`);
      await ui.waitFor('[data-testid="loadout-manage:L-image"]');
      await ui.click('[data-testid="model-configuration-back"]');
      await ui.waitFor('[data-testid="local-model-list"]');
      assert.deepEqual(ui.calls.loadoutWrites, []);
    });
  });
}

test('a failed environment recheck replaces the cached preparation status with check failed', async () => {
  await withHome(async (ui) => {
    await ui.waitFor('[data-testid="local-model-configuration-badge:L-default"]');
    await ui.click('[data-testid="local-model-variant-toggle:c1"]');
    await ui.waitFor('[data-testid="local-model-configuration:L-custom"]', (element) => element.getAttribute('data-reason') === 'environment-missing');

    ui.failCheck('L-custom');
    await ui.recheck('L-custom');
    const failed = await ui.waitFor('[data-testid="local-model-configuration:L-custom"]', (element) => element.getAttribute('data-reason') === 'check-failed');
    assert.equal(failed.getAttribute('data-state'), 'unknown');
    assert.equal(failed.getAttribute('data-missing'), '');
    assert.deepEqual(ui.calls.loadoutWrites, []);
  });
});

test('same-name incomplete configurations show distinct identities, real counts and actionable validation', async () => {
  await withHome(async (ui) => {
    await ui.waitFor('[data-testid="local-model-view:c1"]');
    await ui.click('[data-testid="local-model-view:c1"]');
    for (const id of ['L-custom', 'L-failing']) {
      const summary = await ui.waitFor(`[data-testid="local-model-environment-summary:${id}"]`, (element) => /1\s*\/\s*2/.test(element.textContent ?? ''));
      assert.doesNotMatch(summary.textContent ?? '', /2\s*\/\s*2/);
      const row = ui.document.querySelector(`[data-testid="local-model-configuration:${id}"]`)!;
      assert.match(row.textContent ?? '', /Same name/);
      assert.match(row.textContent ?? '', /Configuration /);
      assert.match(row.textContent ?? '', /incompatible with this configuration/);
      const reason = [...row.querySelectorAll('p')].find((element) => element.textContent?.includes('UNKNOWN_VALIDATION_REASON'));
      assert.ok(reason?.closest('details'), 'raw reasons belong to technical details');
    }
    const first = ui.document.querySelector('[data-testid="local-model-open-configuration:L-custom"]')!;
    const second = ui.document.querySelector('[data-testid="local-model-open-configuration:L-failing"]')!;
    assert.notEqual(first.getAttribute('aria-label'), second.getAttribute('aria-label'));
    assert.equal(ui.document.querySelector('[data-testid="local-model-configuration:L-failing"]')?.getAttribute('data-reason'), 'configuration-blocked');

    // The global refresh must resolve expanded non-default plans, even while
    // their Loadout revision stays unchanged and the cached check is fresh.
    const before = ui.calls.environmentPlans.filter((id) => id === 'L-custom').length;
    ui.setDependencyState('L-custom', 'ready_managed');
    await ui.click('[data-testid="local-model-refresh"]');
    await ui.waitFor('[data-testid="local-model-environment-summary:L-custom"]', (element) => /2\s*\/\s*2/.test(element.textContent ?? ''));
    assert.ok(ui.calls.environmentPlans.filter((id) => id === 'L-custom').length > before);
    assert.equal(ui.document.querySelector('[data-testid="local-model-configuration:L-custom"]')?.getAttribute('data-reason'), 'configuration-incomplete');
    await ui.click('[data-testid="local-model-open-configuration:L-failing"]');
    const drawer = await ui.waitFor('[data-testid="loadout-manage:L-failing"]');
    assert.match(drawer.textContent ?? '', /incompatible with this configuration/);
    await ui.click('[data-testid="model-configuration-back"]');
    await ui.waitFor('[data-testid="local-model-list"]');
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { incompleteExamples: true });
});

test('current configuration checks its own dependencies, fails visibly and recovers without a write', async () => {
  await withHome(async ui => {
    await ui.waitFor('[data-testid="ai-capability:text.generate"]');
    await ui.click('[data-testid="ai-capability:text.generate"]');
    await ui.waitFor('[data-testid="capability-current-model"]', element => element.getAttribute('data-loadout-id') === 'L-default');
    await ui.click('[data-testid="capability-technical-details"] > summary');
    await ui.waitFor('[data-testid="configuration-environment-refresh"]', element => !element.hasAttribute('disabled'));
    assert.ok(ui.calls.environmentPlans.includes('L-default'), 'the selected configuration is checked explicitly');
    assert.equal(ui.document.querySelector('[data-testid="runtime-local-capability-environment"]'), null);
    ui.failCheck('L-default');
    await ui.click('[data-testid="configuration-environment-refresh"]');
    await ui.waitFor('[data-testid="capability-state-badge"]', element => element.textContent?.includes('state.unknown') === true);
    assert.match(ui.document.body.textContent ?? '', /configurationCheckFailed/);
    ui.passCheck('L-default');
    await ui.click('[data-testid="configuration-environment-refresh"]');
    await ui.waitFor('[data-testid="capability-state-badge"]', element => element.textContent?.includes('state.ready') === true);
    assert.doesNotMatch(ui.document.body.textContent ?? '', /configurationCheckFailed/);
    const previousChecks = ui.calls.environmentPlans.length;
    ui.setDependencyState('L-default', 'needs_confirmation');
    await ui.refreshInventory();
    await ui.waitFor('[data-testid="capability-state-badge"]', element => element.textContent?.includes('state.attention') === true);
    assert.deepEqual(ui.calls.environmentPlans.slice(previousChecks), ['L-default'], 'the inventory invalidation refreshes only this exact configuration');
    assert.deepEqual(ui.calls.loadoutWrites, []);
  });
});

test('saved configurations focus an existing setup when unspecified and render an explicit empty state when a capability has none', async () => {
  await withHome(async ui => {
    await ui.waitFor('[data-testid="ai-capability:text.generate"]');
    await ui.navigate(homeRuntimeDestination('aiSettings', { section: 'saved' }));
    await ui.waitFor('[data-testid="loadout-capability-tabs-scroll"]');
    await ui.waitFor('[data-testid="loadout-capability:image.generate"]');
    assert.ok(ui.document.querySelector('[data-testid="machine-loadout:L-image"]'));

    await ui.navigate(homeRuntimeDestination('aiSettings', { capabilityContract: 'text.generate', section: 'saved' }));
    const empty = await ui.waitFor('[data-testid="loadout-capability-empty:text.generate"]');
    assert.ok(empty.textContent && empty.textContent.trim().length > 0);
    await ui.click('[data-testid="saved-configs-back"]');
    await ui.waitFor('[data-testid="capability-model-list"]');
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { onlyImageSaved: true });
});

test('overview has an explicit active sidebar item, orders local models before portable profiles, and surfaces inline profile actions when empty', async () => {
  await withHome(async ui => {
    const overviewRow = await ui.waitFor('[data-testid="ai-capabilities-overview"]');
    const localModels = await ui.waitFor('[data-testid="local-model-list"]');
    const profileLibrary = await ui.waitFor('[data-testid="runtime-ai-settings-profile-library"]');
    await ui.waitFor('[data-testid="runtime-ai-settings-profile-selection-empty"]');

    // Explicit Overview item is the sole active sidebar item on home.
    assert.equal(overviewRow.getAttribute('aria-current'), 'page');
    assert.equal(overviewRow.getAttribute('data-active'), 'true');
    assert.equal(ui.document.querySelectorAll('.desktop-module-sidebar [aria-current="page"]').length, 1);

    // Local models appear before portable AI Profiles in DOM order.
    assert.ok(Boolean(localModels.compareDocumentPosition(profileLibrary) & ui.document.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING));

    // Empty profile library renders inline actions once with no duplicate import trigger.
    assert.equal(ui.document.querySelectorAll('[data-testid="runtime-ai-settings-profile-import"]').length, 1);
    assert.ok(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-recommended"]'));
    assert.ok(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-create"]'));

    // Navigating to a capability switches active state; clicking Overview returns home.
    await ui.click('[data-testid="ai-capability:text.generate"]');
    await ui.waitFor('[data-testid="ai-capability-detail:text.generate"]');
    assert.equal(overviewRow.getAttribute('aria-current'), null);
    assert.equal(ui.document.querySelectorAll('.desktop-module-sidebar [aria-current="page"]').length, 1);
    await ui.click('[data-testid="ai-capabilities-overview"]');
    await ui.waitFor('[data-testid="ai-profile-quick-start"]');
    assert.equal(overviewRow.getAttribute('aria-current'), 'page');
    assert.deepEqual(ui.calls.loadoutWrites, []);
  });
});

test('an app can preview the device recommendation for its own declaration without starting setup', async () => {
  await withHome(async ui => {
    await ui.waitFor('[data-testid="ai-starter-use:text.generate"]');
    assert.equal(ui.document.querySelector('[data-testid="ai-starter-use:image.generate"]'), null);
    assert.match(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-owner-banner"]')!.textContent!, /notes/);
    await ui.click('[data-testid="ai-starter-use:text.generate"]');
    await ui.waitFor('[data-testid="runtime-ai-settings-profile-capability:text.generate"]');
    assert.ok(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-start"]'));
    assert.match(ui.document.querySelector('[data-testid="runtime-ai-settings-profile-owner-banner"]')!.textContent!, /notes/);
    await ui.back();
    await ui.waitFor('[data-testid="ai-starter-use:text.generate"]');
    assert.deepEqual(ui.calls.loadoutWrites, []);
  }, { profileOwnerAppId: 'example.reader', appRecommendation: true, incompleteExamples: true });
});

for (const slot of ['main', 'search']) {
  test('global profile review requires an explicit app slot and keeps ' + slot + ' on each task', async () => {
    await withHome(async ui => {
      const choose = async (control: string, text: string) => {
        const trigger = await ui.waitFor('[data-testid="runtime-ai-settings-profile-' + control + '"]',
          el => !(el as HTMLButtonElement).disabled);
        await act(async () => { trigger.dispatchEvent(new window.KeyboardEvent('keydown', {key:'ArrowDown', bubbles:true})); });
        const option = [...ui.document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent === text);
        assert.ok(option, text);
        await act(async () => option.click());
      };
      const start = '[data-testid="runtime-ai-settings-profile-start"]';
      await ui.waitFor('[data-testid="runtime-ai-settings-profile-use:saved-profile"]');
      await ui.click('[data-testid="runtime-ai-settings-profile-use:saved-profile"]');
      await ui.waitFor('[data-testid="runtime-ai-settings-profile-capability:text.generate"]');
      await choose('destination', 'Notes');
      await choose('slot', 'notes');
      await ui.waitFor('[data-testid="runtime-ai-settings-profile-capability:text.generate"]',
        el => el.textContent?.includes('profileLocalOnlySlot') === true);
      assert.equal(ui.document.querySelector<HTMLButtonElement>(start)!.disabled, true);
      assert.deepEqual(ui.tasks(), []);
      const help = '[data-testid="runtime-ai-settings-profile-slot-help"]';
      assert.equal(ui.document.querySelector(help), null);
      const appId = slot === 'main' ? 'example.empty' : 'example.reader';
      await choose('destination', slot === 'main' ? 'Empty' : 'Reader');
      await ui.waitFor(help);
      assert.equal(ui.document.querySelector<HTMLButtonElement>(start)!.disabled, true);
      assert.deepEqual(ui.tasks(), []);
      await choose('slot', slot === 'main' ? 'Apps.aiConfig.slots.mainLabel' : slot);
      await ui.waitFor(start, el => !(el as HTMLButtonElement).disabled);
      await ui.click(start);
      assert.equal(ui.tasks().length, 2);
      for (const task of ui.tasks()) {
        assert.equal(task.source.ownerAppId, appId);
        assert.equal(task.source.configRef, slot);
      }
      assert.deepEqual(ui.calls.loadoutWrites, []);
    }, { savedProfile: true, profileSlots: true });
  });
}

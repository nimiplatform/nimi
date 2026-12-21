import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CANONICAL_CAPABILITY_IDS } from '@nimiplatform/kit/core/runtime-capabilities';
import {
  APPS_AI_CONFIG_APP_ACCESS_DOMAIN,
  AppAIConfigSlotControls,
  CAPABILITY_COPY_KEYS,
  AppsAIConfigSection,
  appsAIConfigCapabilityContracts,
  orderedAIConfigSlotRecords,
  partitionAppsAIConfigCapabilities,
} from '../src/shell/renderer/features/apps/apps-ai-config-section.js';
import {
  ACCOUNT_DEFAULT_AI_CONFIG_QUERY_KEY,
  RuntimeAccountDefaultModelsSection,
} from '../src/shell/renderer/features/runtime-config/runtime-account-default-models-section.js';
import { readDesktopLocale } from './helpers/read-desktop-locale.js';
import { DesktopRendererBindingProvider } from '../src/shell/renderer/renderer/binding-context.js';
import type { DesktopCanonicalRendererBindings } from '../src/shell/renderer/renderer/contract.js';
import { desktopNimiAppAIConfigQueryKey } from '../src/shell/renderer/features/chat/chat-nimi-app-ai-config.js';
import { i18n, initI18n } from '../src/shell/renderer/i18n/index.js';
import { AppStoreProvider } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';
import { getRuntimeSetupTaskStore } from '../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js';
import { resolveRuntimeSetupReturnTarget } from '../src/shell/renderer/features/runtime-config/runtime-setup-task-open.js';
import { installDomGlobals } from './helpers/desktop-layout-dom.mjs';
import { createSetupAccountStore, projectSetupAccount, setupAccount } from './helpers/setup-task-account.js';

(globalThis as { React?: typeof React }).React = React;

test('an observed empty AIConfig still shows declared capabilities before the collapsed catalog', async () => {
  await initI18n();
  const queryClient = new QueryClient();
  const store = createAppStore();
  const appId = 'example.unconfigured';
  queryClient.setQueryData(desktopNimiAppAIConfigQueryKey(appId, {includeRecords: true}), {
    config: null, revision: 'revision-1', effectiveSelections: [],
  });
  // Static rendering reads cached owner data; no SDK mutation or effect runs.
  const bindings = { app: { commands: {} }, sdk: {} } as DesktopCanonicalRendererBindings;
  try {
    const html = renderToStaticMarkup(React.createElement(QueryClientProvider, { client: queryClient },
      React.createElement(AppStoreProvider, { store }, React.createElement(DesktopRendererBindingProvider, { bindings },
        React.createElement(AppsAIConfigSection, {
          appId,
          declaredCapabilityRefs: ['text.generate'], onAIConfigChanged: () => undefined,
        })))));
    assert.match(html, /data-nimi-model-config-section="declared"/u);
    assert.match(html, /data-nimi-model-config-capability="text.generate"/u);
    assert.doesNotMatch(html, /data-nimi-model-config-capability="image.generate"/u);
    assert.doesNotMatch(html, /data-nimi-model-config-section-toggle="declared"/u);
    assert.match(html, /data-nimi-model-config-section-toggle="rest"/u);
    assert.doesNotMatch(html, /AI 模型/u);
  } finally {
    queryClient.clear();
  }
});

test('switching App slots while setup reads the account abandons the old entry and opens only the current slot', async () => {
  const { cleanup } = installDomGlobals();
  const { createRoot } = await import('react-dom/client');
  await initI18n();
  const appId = 'example.reader';
  const store = createSetupAccountStore();
  const tasks = getRuntimeSetupTaskStore(store);
  await store.navigation.push({ id: 'apps', appId, appSection: 'ai-models', appConfigRef: 'embed' });
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const records = ['embed', 'speech'].map(slotId => ({ slotId, revision: '1' }));
  const snapshot = (slotId: string) => ({
    records, record: { slotId, revision: '1' }, revision: '1', effectiveSelections: [],
    config: { capabilities: [{ capabilityContract: 'text.embed', requiredFeatures: [], route: { oneofKind: 'local', local: {} } }] },
  });
  for (const { slotId } of records) {
    queryClient.setQueryData(desktopNimiAppAIConfigQueryKey(appId, { slotId, includeRecords: true }), snapshot(slotId));
  }
  const opened: string[] = [];
  const bindings = {
    sdk: { appId: () => 'nimi.desktop', accountProduct: () => ({ appAIConfig: () => ({
      get: async ({ slotId }: { slotId: string }) => snapshot(slotId),
      listOptions: async ({ kind }: { kind: string }) => ({ kind, options: [], truncated: false }),
    }) }) },
    app: { commands: { runtimeConfigNavigation: { openSetupTask: (taskId: string) => opened.push(taskId) } } },
  } as unknown as DesktopCanonicalRendererBindings;
  const root = createRoot(document.getElementById('root')!);
  const prior = Object.getOwnPropertyDescriptor(globalThis, '__NIMI_ELECTRON_TEST__');
  const reads: (() => void)[] = [];
  Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', { configurable: true, value: {
    invoke(command: string) {
      assert.equal(command, 'runtime_account_session_status');
      return new Promise(resolve => reads.push(() => resolve({
        sequence: '1', state: 'authenticated', authorizationRevision: 'revision-1', reasonCode: 1, accountReasonCode: 1,
        accountProjection: { accountId: 'acct-1', displayName: 'Test account', realmEnvironmentId: 'realm-test' },
      })));
    },
  } });
  const startSetup = async () => {
    await React.act(async () => document.querySelector<HTMLButtonElement>('button[data-nimi-model-config-capability="text.embed"]')!.click());
    const button = [...document.querySelectorAll('button')].find(item => item.textContent === i18n.t('Chat.settingsOpenLocalConfigurations'));
    assert.ok(button, document.body.textContent ?? '');
    await React.act(async () => button.click());
    assert.equal(reads.length, 1);
  };
  try {
    await React.act(async () => root.render(React.createElement(QueryClientProvider, { client: queryClient },
      React.createElement(AppStoreProvider, { store }, React.createElement(DesktopRendererBindingProvider, { bindings },
        React.createElement(AppsAIConfigSection, {
          appId, declaredCapabilityRefs: ['text.embed'], onAIConfigChanged: () => undefined,
        }))))));
    await startSetup();
    await React.act(async () => document.querySelector<HTMLButtonElement>('[data-testid="apps-ai-config-slot:speech"]')!.click());
    await React.act(async () => reads.shift()!());
    assert.deepEqual(opened, []);
    assert.deepEqual(tasks.getSnapshot().tasks, []);
    await startSetup();
    await React.act(async () => reads.shift()!());
    assert.equal(opened.length, 1);
    const source = tasks.getTask(opened[0]!)!.source;
    assert.equal(source.configRef, 'speech');
    assert.deepEqual(resolveRuntimeSetupReturnTarget(source.returnFocus), {
      kind: 'destination', destination: { id: 'apps', appId, appSection: 'ai-models', appConfigRef: 'speech' },
    });
  } finally {
    await React.act(async () => root.unmount());
    if (prior) Object.defineProperty(globalThis, '__NIMI_ELECTRON_TEST__', prior);
    else Reflect.deleteProperty(globalThis, '__NIMI_ELECTRON_TEST__');
    queryClient.clear();
    store.navigation.dispose();
    cleanup();
  }
});

test('Apps AIConfig composes exact canonical capabilities only for runtime consumers', () => {
  assert.deepEqual(appsAIConfigCapabilityContracts(['realm.data']), []);
  assert.deepEqual(
    appsAIConfigCapabilityContracts(['realm.data', APPS_AI_CONFIG_APP_ACCESS_DOMAIN]),
    CANONICAL_CAPABILITY_IDS,
  );
  assert.ok(CANONICAL_CAPABILITY_IDS.includes('voice.create'));
  assert.ok(CANONICAL_CAPABILITY_IDS.includes('audio.synthesize'));
});

test('Apps AIConfig capability grouping keeps declared, configured, and rest apart in canonical order', () => {
  const plan = partitionAppsAIConfigCapabilities({
    declaredRefs: ['audio.synthesize', 'text.generate'],
    configuredContracts: ['text.generate', 'image.generate', 'legacy.unknown'],
  });
  assert.deepEqual(plan.declared, ['audio.synthesize', 'text.generate']);
  assert.deepEqual(plan.configuredOthers, ['image.generate', 'legacy.unknown']);
  assert.equal(plan.rest.length, CANONICAL_CAPABILITY_IDS.length - 3);
  const canonicalIndex = (contract: string) => CANONICAL_CAPABILITY_IDS.indexOf(contract);
  assert.deepEqual(
    [...plan.rest].sort((left, right) => canonicalIndex(left) - canonicalIndex(right)),
    [...plan.rest],
  );
  assert.ok(plan.rest.every((contract) => canonicalIndex(contract) >= 0));
  assert.deepEqual(
    new Set([...plan.declared, ...plan.configuredOthers, ...plan.rest].filter((contract) => contract !== 'legacy.unknown')),
    new Set(CANONICAL_CAPABILITY_IDS),
  );
});

test('Apps AIConfig capability grouping tolerates empty declaration and configuration', () => {
  const plan = partitionAppsAIConfigCapabilities({ declaredRefs: [], configuredContracts: [] });
  assert.deepEqual(plan.declared, []);
  assert.deepEqual(plan.configuredOthers, []);
  assert.deepEqual(plan.rest, CANONICAL_CAPABILITY_IDS);
});

test('Apps detail mounts the Nimi-owned first-party surface with the exact app identity', async () => {
  const [detailSource, sectionSource] = await Promise.all([
    readFile(new URL(
      '../src/shell/renderer/features/apps/apps-detail-view.tsx',
      import.meta.url,
    ), 'utf8'),
    readFile(new URL(
      '../src/shell/renderer/features/apps/apps-ai-config-section.tsx',
      import.meta.url,
    ), 'utf8'),
  ]);

  assert.match(detailSource, /appsAIConfigCapabilityContracts\(registration\.appAccess\)/u);
  assert.match(detailSource, /aiModelsAvailable \? item\('ai-models',/u);
  assert.match(detailSource, /requestedSection === 'ai-models' && aiModelsAvailable/u);
  const accessPanels = [...detailSource.matchAll(/<AppsDetailPanel tab=\{tabs\.access\}[^>]*>([\s\S]*?)<\/AppsDetailPanel>/gu)];
  const modelPanels = [...detailSource.matchAll(/<AppsDetailPanel tab=\{tabs\.models\}[^>]*>([\s\S]*?)<\/AppsDetailPanel>/gu)];
  assert.equal(accessPanels.length, 2);
  assert.equal(modelPanels.length, 2);
  for (const panel of accessPanels) assert.doesNotMatch(panel[1]!, /AppsAIConfigSection/u);
  for (const panel of modelPanels) assert.match(panel[1]!, /AppsAIConfigSection/u);
  assert.match(detailSource, /appId=\{identity\.appId\}/u);
  assert.match(detailSource, /declaredCapabilityRefs=\{registration\.capabilityContractRefs\}/u);
  assert.match(detailSource, /declaredCapabilityRefs=\{entry\.appInfo\?\.capabilityContractRefs/u);
  assert.doesNotMatch(sectionSource, /consumer:\s*'nimi-first-party'/u);
  assert.match(sectionSource, /capabilityContracts=\{CANONICAL_CAPABILITY_IDS\}/u);
  assert.doesNotMatch(sectionSource, /parentos/iu);
  assert.doesNotMatch(sectionSource, /projectDesktopAIConfigEffectiveSelections/u);
  assert.doesNotMatch(sectionSource, /createDesktopCloudAIConfigModule/u);
  assert.doesNotMatch(sectionSource, /buildAppsOneClickLocalAIConfig|machineSelections|oneClickFailure/u);
});

test('Apps AIConfig mutations refresh the canonical card summary lane', async () => {
  const sources = await Promise.all([
    'apps-ai-config-section.tsx',
    'apps-detail-view.tsx',
    'apps-panel-view.tsx',
    'apps-panel.tsx',
    'apps-panel-controller.ts',
  ].map((fileName) => readFile(new URL(
    `../src/shell/renderer/features/apps/${fileName}`,
    import.meta.url,
  ), 'utf8')));
  const sectionSource = sources[0]!;
  const detailSource = sources[1]!;
  const viewSource = sources[2]!;
  const panelSource = sources[3]!;
  const controllerSource = sources[4]!;

  assert.match(sectionSource, /onAIConfigChanged\(result\)/u);
  assert.match(detailSource, /onAIConfigChanged=\{onAIConfigChanged\}/u);
  assert.match(viewSource, /onAIConfigChanged=\{\(result\) => onAIConfigChanged\(selectedEntry\.identity\.entryKey, result\)\}/u);
  assert.match(panelSource, /onAIConfigChanged=\{acknowledgeAIConfigMutation\}/u);
  assert.match(controllerSource, /applyAppsPanelAIConfigAcknowledgement\(projectionRef\.current, entryKey, result\)/u);
  // A committed mutation supersedes an in-flight read, so an older result
  // cannot replace the acknowledged card summary (behavior covered in apps-panel-cache).
  assert.match(controllerSource, /setProjection\(acknowledged\)[\s\S]*void reload\(true, true\)/u);
});

test('Apps AIConfig owner copy covers every canonical capability in both locales', () => {
  const enApps = readDesktopLocale('en').Apps;
  const zhApps = readDesktopLocale('zh').Apps;
  const en = enApps.aiConfig;
  const zh = zhApps.aiConfig;
  assert.equal(typeof enApps.detail.aiModelsTab, 'string');
  assert.equal(typeof zhApps.detail.aiModelsTab, 'string');
  for (const locale of [en, zh]) {
    assert.equal(typeof locale.title, 'string');
    assert.equal(typeof locale.description, 'string');
    assert.equal(typeof locale.sections.declared, 'string');
    assert.equal(typeof locale.sections.configuredOthers, 'string');
    assert.equal(typeof locale.sections.rest, 'string');
    for (const id of CANONICAL_CAPABILITY_IDS) {
      const keys = CAPABILITY_COPY_KEYS[id];
      assert.ok(keys, `Missing App capability copy for ${id}`);
      for (const path of [keys.label, keys.description]) {
        const [, , , capability, field] = path.split('.');
        assert.equal(typeof locale.capability[capability!]?.[field!], 'string', path);
      }
    }
  }
});

test('Apps AIConfig slot controls render main plus named slots and allow deleting non-main slots only', async () => {
  await initI18n();
  assert.deepEqual(
    orderedAIConfigSlotRecords([
      { slotId: 'vision', revision: '2' },
      { slotId: 'main', revision: '4' },
      { slotId: 'fast', revision: '1' },
    ], 'main'),
    ['main', 'fast', 'vision'],
  );

  const mainHtml = renderToStaticMarkup(React.createElement(AppAIConfigSlotControls, {
    snapshot: {
      record: { slotId: 'main', revision: '4' },
      records: [
        { slotId: 'main', revision: '4' },
        { slotId: 'fast', revision: '1' },
      ],
      config: null,
      revision: '4',
      effectiveSelections: [],
    },
    busy: false,
    readPending: false,
    onSelect: () => undefined,
    onCreateSlot: async () => true,
    onDeleteSlot: async () => true,
  }));
  assert.match(mainHtml, /data-testid="apps-ai-config-slot:main"/u);
  assert.match(mainHtml, /data-testid="apps-ai-config-slot:fast"/u);
  assert.match(mainHtml, /data-testid="apps-ai-config-slot-add"/u);
  assert.doesNotMatch(mainHtml, /data-testid="apps-ai-config-slot-delete"/u);

  const namedHtml = renderToStaticMarkup(React.createElement(AppAIConfigSlotControls, {
    snapshot: {
      record: { slotId: 'fast', revision: '1' },
      records: [
        { slotId: 'main', revision: '4' },
        { slotId: 'fast', revision: '1' },
      ],
      config: null,
      revision: '1',
      effectiveSelections: [],
    },
    selectedSlotId: 'fast',
    busy: false,
    readPending: false,
    onSelect: () => undefined,
    onCreateSlot: async () => true,
    onDeleteSlot: async () => true,
  }));
  assert.match(namedHtml, /data-testid="apps-ai-config-slot-delete"/u);
});

test('Account Default Models section renders configured defaults first and preserves Machine Local separation', async () => {
  await initI18n();
  const queryClient = new QueryClient();
  queryClient.setQueryData(ACCOUNT_DEFAULT_AI_CONFIG_QUERY_KEY, {
    config: {
      capabilities: [
        {
          capabilityContract: 'text.generate',
          route: { oneofKind: 'local', local: {} },
          requiredFeatures: [],
        },
      ],
    },
    revision: '3',
    effectiveSelections: [],
  });
  const bindings = { app: { commands: {} }, sdk: {} } as DesktopCanonicalRendererBindings;
  try {
    const html = renderToStaticMarkup(React.createElement(QueryClientProvider, { client: queryClient },
      React.createElement(DesktopRendererBindingProvider, { bindings },
        React.createElement(RuntimeAccountDefaultModelsSection, {
          onOpenCapability: () => undefined,
        }))));
    assert.match(html, /data-testid="runtime-account-default-models-section"/u);
    assert.match(html, /data-nimi-model-config-section="configured-defaults"/u);
    assert.match(html, /data-nimi-model-config-capability="text.generate"/u);
    assert.match(html, /data-nimi-model-config-section-toggle="rest"/u);
  } finally {
    queryClient.clear();
  }
});

for (const change of ['slot', 'app', 'leave', 'account', 'authorization', 'none']) {
  test('App shortcut only saves an unchanged target after local model reads · ' + change, async () => {
    const { cleanup } = installDomGlobals();
    const { createRoot } = await import('react-dom/client');
    await initI18n();
    const appId = 'example.notes';
    const store = createSetupAccountStore();
    const destination = { id: 'apps', appId, appSection: 'ai-models' } as const;
    await store.navigation.push(destination);
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const snapshot = (slotId = 'main') => ({
      record: { slotId, revision: '0' }, records: [{ slotId: 'main' }, { slotId: 'embed' }],
      config: null, revision: '0', effectiveSelections: [],
    });
    queryClient.setQueryData(desktopNimiAppAIConfigQueryKey(appId, { includeRecords: true }), snapshot());
    let release: (() => void) | undefined;
    const writes: unknown[] = [];
    const aiConfig = {
      get: async ({slotId}: {slotId?: string}) => snapshot(slotId),
      async listOptions({kind, capabilityContract}: {kind: string, capabilityContract: string}) {
        if (kind !== 'local-loadouts' || capabilityContract !== 'text.generate') return {kind, options: [], truncated: false};
        if (hold) await new Promise<void>(resolve => { release = resolve; });
        return {kind, truncated: false, options: [{
          label: 'Local', capabilityContract, loadoutRef: 'selected',
          implementation: {implementationId:'test', driverId:'local', driverDialect:'local/v1'},
          implementationSupportedFeatures: [], configuredFeatures: [], state:'ready', reasons:[],
        }]};
      },
      async overwrite(input: unknown) {
        writes.push(input);
        return { outcome: 'committed', config: null, revision: '1' };
      },
    };
    let hold = false;
    const bindings = {
      app: { commands: {} }, sdk: {appId: () => 'nimi.desktop', accountProduct: () => ({ appAIConfig: () => aiConfig })},
    } as unknown as DesktopCanonicalRendererBindings;
    const root = createRoot(document.getElementById('root')!);
    try {
      await React.act(async () => root.render(React.createElement(QueryClientProvider, { client: queryClient },
        React.createElement(AppStoreProvider, { store }, React.createElement(DesktopRendererBindingProvider, { bindings },
          React.createElement(AppsAIConfigSection, {
            appId, declaredCapabilityRefs: ['text.generate'], onAIConfigChanged: () => {},
          }))))));
      hold = true;
      await React.act(async () => document.querySelector<HTMLButtonElement>('[data-testid="model-config-current-machine-local-action"]')!.click());
      assert.ok(release);
      hold = false;
      await React.act(async () => {
        if (change === 'slot') await store.navigation.replace({...destination, appConfigRef: 'embed'});
        if (change === 'app') await store.navigation.replace({...destination, appId: 'example.other'});
        if (change === 'leave') await store.navigation.push({ id: 'contacts' });
        if (change === 'account') projectSetupAccount(store, setupAccount('acct-2'));
        if (change === 'authorization') projectSetupAccount(store, setupAccount('acct-1', 'realm-test', 'revision-2'));
      });
      await React.act(async () => { release!(); });
      assert.equal(writes.length, change === 'none' ? 1 : 0);
      if (change === 'none') assert.deepEqual(writes[0], {
        slotId: 'main', expectedRevision: '0', capabilities: [
          { capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } },
        ],
      });
    } finally {
      await React.act(async () => root.unmount());
      queryClient.clear();
      store.navigation.dispose();
      cleanup();
    }
  });
}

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
import { initI18n } from '../src/shell/renderer/i18n/index.js';
import { AppStoreProvider } from '../src/shell/renderer/app-shell/providers/app-store.js';
import { createAppStore } from '../src/shell/renderer/app-shell/providers/app-store-factory.js';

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
          appId, allowedRoutes: ['local', 'cloud', 'external'],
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
  assert.match(detailSource, /if \(!tab\) return null/u);
  const accessPanels = [...detailSource.matchAll(/<AppsDetailPanel tab=\{tabs\.access\}[^>]*>([\s\S]*?)<\/AppsDetailPanel>/gu)];
  const modelPanels = [...detailSource.matchAll(/<AppsDetailPanel tab=\{tabs\.models\}[^>]*>([\s\S]*?)<\/AppsDetailPanel>/gu)];
  assert.equal(accessPanels.length, 2);
  assert.equal(modelPanels.length, 2);
  for (const panel of accessPanels) assert.doesNotMatch(panel[1]!, /AppsAIConfigSection/u);
  for (const panel of modelPanels) assert.match(panel[1]!, /AppsAIConfigSection/u);
  assert.match(detailSource, /appId=\{identity\.appId\}/u);
  assert.match(detailSource, /allowedRoutes=\{registration\.aiConfigAllowedRoutes\}/u);
  assert.match(detailSource, /allowedRoutes=\{\['local', 'cloud', 'external'\]\}/u);
  assert.match(detailSource, /declaredCapabilityRefs=\{registration\.capabilityContractRefs\}/u);
  assert.match(detailSource, /declaredCapabilityRefs=\{entry\.appInfo\?\.capabilityContractRefs/u);
  assert.doesNotMatch(sectionSource, /consumer:\s*'nimi-first-party'/u);
  assert.match(sectionSource, /capabilityContracts=\{CANONICAL_CAPABILITY_IDS\}/u);
  assert.match(sectionSource, /capabilitySections=\{capabilitySections\}/u);
  assert.match(sectionSource, /<AppAIConfigSlotControls[\s\S]*selectedSlotId=\{recordRef\}/u);
  assert.match(sectionSource, /<ModelConfigAIConfigSurface[\s\S]*allowedRoutes=\{allowedRoutes\}/u);
  assert.doesNotMatch(sectionSource, /AIConfigRecordControls/u);
  assert.doesNotMatch(sectionSource, /headerSlot=/u);
  assert.doesNotMatch(sectionSource, /parentos/iu);
  assert.match(sectionSource, /useDesktopNimiAppAIConfig\(appId,\s*\{\s*includeRecords:\s*true,\s*\.\.\.\(recordRef \? \{ slotId: recordRef \} : \{\}\)\s*\}\)/u);
  assert.match(sectionSource, /useOverwriteDesktopNimiAppAIConfig\(appId\)/u);
  assert.match(sectionSource, /useDeleteDesktopNimiAppAIConfigSlot\(appId\)/u);
  assert.match(sectionSource, /effectiveSelections=\{appAIConfig\.data\?\.effectiveSelections\}/u);
  assert.doesNotMatch(sectionSource, /projectDesktopAIConfigEffectiveSelections/u);
  assert.match(sectionSource, /\.listOptions\(/u);
  assert.doesNotMatch(sectionSource, /createDesktopCloudAIConfigModule/u);
  assert.doesNotMatch(sectionSource, /buildAppsOneClickLocalAIConfig|machineSelections|oneClickFailure/u);
  assert.match(sectionSource, /overwriteAppAIConfig\.mutateAsync\(\{[\s\S]*slotId: targetSlotId[\s\S]*onAIConfigChanged\(result\)/u);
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

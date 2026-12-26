import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  cleanupBehaviorModules,
  importBehaviorModule,
  root,
} from './helpers.mjs';

test.after(cleanupBehaviorModules);

const owner = { owner: { oneofKind: 'app', app: { appId: 'nimi.lab' } } };
const localIntent = (capabilityContract) => ({
  capabilityContract,
  requiredFeatures: [],
  route: { oneofKind: 'local', local: {} },
});
const config = (...capabilities) => ({ owner, capabilities });

test('lab loads the canonical unconfigured snapshot and propagates transport failures', async () => {
  const { loadLabAIConfig } = await importBehaviorModule('lab/lab-ai-config-store.js');
  const unconfigured = { config: null, revision: '0', effectiveSelections: [] };
  assert.deepEqual(await loadLabAIConfig({
    async get() {
      return unconfigured;
    },
  }), unconfigured);
  await assert.rejects(() => loadLabAIConfig({
    async get() {
      throw { reasonCode: 'AI_CONFIG_PERSISTENCE_UNAVAILABLE' };
    },
  }));
});

test('lab refreshes the canonical AIConfig projection when another manager returns focus or the in-app drawer writes', async () => {
  const { subscribeLabAIConfigOwnerRefresh } = await importBehaviorModule('lab/lab-ai-config-store.js');
  const { STUDIO_AI_CONFIG_CHANGED_EVENT } = await importBehaviorModule('ai-studio-core/ai-config.js');
  const createTarget = () => {
    const listeners = new Map();
    return {
      addEventListener(type, listener) {
        const current = listeners.get(type) ?? new Set();
        current.add(listener);
        listeners.set(type, current);
      },
      removeEventListener(type, listener) {
        listeners.get(type)?.delete(listener);
      },
      dispatch(type) {
        for (const listener of listeners.get(type) ?? []) listener({ type });
      },
    };
  };
  const focusTarget = createTarget();
  const visibilityTarget = createTarget();
  visibilityTarget.visibilityState = 'hidden';
  let refreshes = 0;
  const unsubscribe = subscribeLabAIConfigOwnerRefresh(
    () => { refreshes += 1; },
    focusTarget,
    visibilityTarget,
  );

  focusTarget.dispatch('focus');
  visibilityTarget.dispatch('visibilitychange');
  visibilityTarget.visibilityState = 'visible';
  visibilityTarget.dispatch('visibilitychange');
  focusTarget.dispatch(STUDIO_AI_CONFIG_CHANGED_EVENT);
  assert.equal(refreshes, 3);

  unsubscribe();
  focusTarget.dispatch('focus');
  visibilityTarget.dispatch('visibilitychange');
  focusTarget.dispatch(STUDIO_AI_CONFIG_CHANGED_EVENT);
  assert.equal(refreshes, 3);
});

test('lab clones the immutable AIConfig projection for the Kit editor', async () => {
  const { projectLabAIConfigCapabilities } = await importBehaviorModule('lab/lab-ai-config-store.js');
  const intent = localIntent('text.generate');
  const externalIntent = {
    capabilityContract: 'image.generate',
    requiredFeatures: ['seed'],
    route: {
      oneofKind: 'external',
      external: { executorRef: 'ext_comfy_lan', targetRef: 'wf_flux_dev' },
    },
  };
  const projected = projectLabAIConfigCapabilities([intent, externalIntent]);
  assert.deepEqual(projected, [intent, externalIntent]);
  assert.notEqual(projected[0], intent);
  assert.notEqual(projected[0].requiredFeatures, intent.requiredFeatures);
  assert.notEqual(projected[1], externalIntent);
  assert.notEqual(projected[1].route.external, externalIntent.route.external);
});

test('lab shared Model Config inventory covers every Lab entry and deduplicates studio aliases', async () => {
  const {
    labCapabilities,
    labModelConfigCapabilityContracts,
  } = await importBehaviorModule('lab/lab-capabilities.js');
  assert.deepEqual(labModelConfigCapabilityContracts, [
    'text.generate',
    'text.embed',
    'music.transcribe',
    'audio.voice.convert',
    'audio.separate',
    'vision.locate',
    'image.generate',
    'video.generate',
    'music.generate',
    'audio.synthesize',
    'audio.transcribe',
    'voice.create',
    'world.generate',
    'image.upscale',
    'video.upscale',
    'vision.hand_landmarks',
    'vision.face_track',
    'vision.head_reconstruct',
    'image.normal_map',
    'audio.speaker.embed',
    'text.annotate',
    'text.decide',
    'image.face_swap',
    'video.face_swap',
    'video.portrait.animate',
    'video.transform',
    'realtime.interact',
    'audio.sound_effect.generate',
    'document.layout',
    'document.ocr',
    'text.rerank',
  ]);
  for (const capability of labCapabilities.filter((entry) => entry.execution === 'runtime-sdk')) {
    assert.doesNotMatch(capability.summary, /currently unavailable/iu);
    assert.doesNotMatch(capability.surface, /typed unavailable/iu);
  }
});

// A new canonical contract lands in Lab together with a formal entry, its
// focused regression and its real acceptance path (see apps/lab/README.md).
test('every canonical capability has a formal Lab entry through the existing inventory', async () => {
  const { CANONICAL_CAPABILITY_IDS } = await import('@nimiplatform/kit/core/runtime-capabilities');
  const { labModelConfigCapabilityContracts } = await importBehaviorModule('lab/lab-capabilities.js');
  assert.deepEqual(
    CANONICAL_CAPABILITY_IDS.filter((id) => !labModelConfigCapabilityContracts.includes(id)),
    [],
  );
});

test('lab-only capability tests join the existing section-based navigation without public scaffold admission', async () => {
  const { workbenchNavGroups } = await importBehaviorModule('lab/workbench/workbench-context.js');
  const groupOf = (id) => workbenchNavGroups.find((group) => group.capabilityIds.includes(id))?.id;
  assert.equal(groupOf('app.assets'), 'image-video');
  assert.equal(groupOf('text.annotate'), 'text');
  assert.equal(groupOf('text.tools'), 'text');
  assert.equal(groupOf('text.decide'), 'text');
  assert.equal(groupOf('text.conversation'), 'text');
  assert.equal(groupOf('text.chat-session'), 'text');
  assert.equal(groupOf('image.face_swap'), 'image-video');
  assert.equal(groupOf('video.face_swap'), 'image-video');
  assert.equal(groupOf('image.upscale'), 'image-video');
  assert.equal(groupOf('video.upscale'), 'image-video');
  assert.equal(groupOf('video.portrait.animate'), 'image-video');
  assert.equal(groupOf('video.transform'), 'image-video');
  assert.equal(groupOf('vision.hand_landmarks'), 'image-video');
  assert.equal(groupOf('vision.face_track'), 'image-video');
  assert.equal(groupOf('vision.head_reconstruct'), 'image-video');
  assert.equal(groupOf('image.normal_map'), 'image-video');
  assert.equal(groupOf('realtime.interact'), 'voice-music');
  const scaffold = [
    readFileSync(path.join(root, '../../app-tools/lib/app-scaffold.mjs'), 'utf8'),
    readFileSync(path.join(root, '../../app-tools/lib/app-scaffold-profiles.mjs'), 'utf8'),
  ].join('\n');
  for (const id of ['app.assets', 'text.annotate', 'text.tools', 'text.decide', 'text.conversation', 'text.chat-session', 'image.face_swap', 'video.face_swap', 'image.upscale', 'video.upscale', 'vision.hand_landmarks', 'vision.face_track', 'vision.head_reconstruct', 'image.normal_map', 'realtime.interact']) {
    assert.equal(scaffold.includes(`'${id}'`), false, `${id} stays out of public scaffold admission`);
  }
  for (const relative of ['src/ai-studio-core', 'src/studio-modules']) {
    for (const file of readdirSync(path.join(root, relative), { recursive: true })) {
      if (!/\.(ts|tsx|json)$/u.test(String(file))) continue;
      assert.doesNotMatch(readFileSync(path.join(root, relative, String(file)), 'utf8'), /lab-only|Nimi Lab|nimi\.lab/u, `${relative}/${file}`);
    }
  }
});

test('lab routes every AI Model configuration surface through single-track Nimi Center on the main slot', async () => {
  assert.equal(
    existsSync(path.join(root, 'src/lab/workbench/lab-ai-config-settings-panel.tsx')),
    false,
    'retired dual-track LabAiConfigSettingsPanel must be deleted',
  );
  for (const file of readdirSync(path.join(root, 'src'), { recursive: true })) {
    if (!/\.(ts|tsx)$/u.test(String(file))) continue;
    const source = readFileSync(path.join(root, 'src', String(file)), 'utf8');
    assert.doesNotMatch(source, /LabAiConfigSettingsPanel|ModelConfigAIConfigSurface/u, `src/${file}`);
    assert.doesNotMatch(source, /sdk\.modelConfig|open-runtime-config/u, `src/${file}`);
  }
  const { buildLabShellAiSlots, LAB_AI_CONFIG_RECORD_SLOT_ID } = await importBehaviorModule('lab/lab-ai-slots.js');
  const { labModelConfigCapabilityContracts } = await importBehaviorModule('lab/lab-capabilities.js');
  const { isLabLocalRouteOnlyCapability } = await importBehaviorModule('lab/lab-only/capability-test-descriptors.js');
  const slots = buildLabShellAiSlots((key) => key);
  assert.equal(LAB_AI_CONFIG_RECORD_SLOT_ID, 'main');
  assert.deepEqual(slots.map((slot) => slot.slotId), labModelConfigCapabilityContracts);
  for (const slot of slots) {
    assert.equal(slot.recordSlotId, 'main');
    assert.equal(slot.capabilityContract, slot.slotId);
    assert.equal(slot.required, false);
    assert.equal(Boolean(slot.localOnly), isLabLocalRouteOnlyCapability(slot.capabilityContract));
  }
  const workbench = readFileSync(path.join(root, 'src/lab/lab-workbench.tsx'), 'utf8');
  assert.match(workbench, /onOpenAIConfig=\{\(capabilityContract\) => \{\s*openLabModelSettings\(capabilityContract\);\s*\}\}/u);
  assert.doesNotMatch(workbench, /renderAIConfigPanel/u);
  for (const page of [
    'src/lab/lab-only/text-conversation-page.tsx',
    'src/lab/lab-only/chat-session-page.tsx',
    'src/lab/lab-only/ai-realtime-page.tsx',
  ]) {
    const source = readFileSync(path.join(root, page), 'utf8');
    assert.match(source, /openLabModelSettings\(/u, page);
    assert.doesNotMatch(source, /OverlayShell/u, page);
  }
  const authGate = readFileSync(path.join(root, 'src/shell/auth/auth-gate.tsx'), 'utf8');
  assert.match(authGate, /buildLabShellAiSlots/u);
  assert.match(authGate, /nimi:slot-change/u);
  const webApp = readFileSync(path.join(root, 'src/web/app.tsx'), 'utf8');
  assert.match(webApp, /buildLabShellAiSlots/u);
  assert.match(webApp, /nimi:slot-change/u);
});

test('lab renderer exposes the canonical self-owner App AIConfig manager', () => {
  const sources = [
    'src/renderer/contract.ts',
    'src/renderer/production-bindings.ts',
    'src/lab/lab-ai-config-store.ts',
  ].map((relative) => readFileSync(path.join(root, relative), 'utf8')).join('\n');
  assert.match(sources, /NimiLocalAppAIConfigClient/u);
  assert.doesNotMatch(sources, /lab\.ai-config\.update|overwriteLabAIConfig|toLabPortableAIConfigCapabilities/u);
});

test('lab rejects any AIConfig projection not owned by the exact nimi.lab App', async () => {
  const { requireLabAIConfigOwner } = await importBehaviorModule('lab/lab-ai-config-store.js');
  assert.throws(() => requireLabAIConfigOwner({
    owner: { owner: { oneofKind: 'app', app: { appId: 'other.app' } } },
    capabilities: [],
  }), /exact nimi\.lab App/u);
});

test('lab keeps an unconfigured capability blocked even when Runtime is connected', async () => {
  const { createLabRunTargetSummary } = await importBehaviorModule('lab/lab-run-target.js');
  const target = createLabRunTargetSummary({
    capability: {
      id: 'text.generate', label: 'Text Studio', group: 'text', section: 'chat', summary: '', surface: '', execution: 'runtime-sdk', capabilityContract: 'text.generate',
    },
    runtime: { status: 'connected', mode: 'electron-local-app', detail: 'connected' },
    config: null,
  });
  assert.equal(target.status, 'blocked');
  assert.equal(target.intentLabel, 'Not configured');
  assert.equal(target.canDispatch, false);
});

test('lab never presents an App AIConfig transport failure as unconfigured', async () => {
  const { createLabRunTargetSummary } = await importBehaviorModule('lab/lab-run-target.js');
  const target = createLabRunTargetSummary({
    capability: {
      id: 'text.generate', label: 'Text Studio', group: 'text', section: 'chat', summary: '', surface: '', execution: 'runtime-sdk', capabilityContract: 'text.generate',
    },
    runtime: { status: 'connected', mode: 'electron-local-app', detail: 'connected' },
    config: null,
    configState: 'failed',
    configError: 'AIConfig store unavailable',
  });
  assert.equal(target.status, 'blocked');
  assert.equal(target.intentLabel, 'AIConfig unavailable');
  assert.match(target.detail, /store unavailable/u);
  assert.notEqual(target.intentLabel, 'Not configured');
});

test('lab presents Local intent while leaving implementation selection to Runtime', async () => {
  const { createLabRunTargetSummary } = await importBehaviorModule('lab/lab-run-target.js');
  const target = createLabRunTargetSummary({
    capability: {
      id: 'text.generate', label: 'Text Studio', group: 'text', section: 'chat', summary: '', surface: '', execution: 'runtime-sdk', capabilityContract: 'text.generate',
    },
    runtime: { status: 'connected', mode: 'electron-local-app', detail: 'connected' },
    config: config(localIntent('text.generate')),
  });
  assert.equal(target.status, 'configured');
  assert.equal(target.source, 'local');
  assert.equal(target.intentLabel, 'Local');
  assert.equal(target.capabilityContract, 'text.generate');
  assert.equal(target.canDispatch, true);
  assert.match(target.detail, /committed the Local route/u);
  assert.match(target.detail, /current machine-selected Loadout/u);

  const imageTarget = createLabRunTargetSummary({
    capability: {
      id: 'image.generate', label: 'Image Generate', group: 'media', section: 'image', summary: '', surface: '', execution: 'runtime-sdk', capabilityContract: 'image.generate',
    },
    runtime: { status: 'connected', mode: 'electron-local-app', detail: 'connected' },
    config: config(localIntent('image.generate')),
  });
  assert.equal(imageTarget.status, 'configured');
  assert.equal(imageTarget.source, 'local');
  assert.equal(imageTarget.canDispatch, true);
});

test('lab never presents a saved Cloud or External intent as runnable for Local-only Lab entries', async () => {
  const { createLabRunTargetSummary } = await importBehaviorModule('lab/lab-run-target.js');
  const { t } = await importBehaviorModule('shell/i18n/index.js');
  const runtime = { status: 'connected', mode: 'electron-local-app', detail: 'connected' };
  const cloudIntent = (capabilityContract) => ({
    capabilityContract,
    requiredFeatures: [],
    route: {
      oneofKind: 'cloud',
      cloud: {
        connectorRef: 'connector-cloud-test',
        target: {
          provider: 'openai',
          modelId: 'model-test',
          wireDialect: 'openai.chat_completions',
          targetSource: 'catalog',
        },
      },
    },
  });
  const capability = (id, capabilityContract) => ({
    id, label: id, group: 'media', section: 'image', summary: '', surface: '', execution: 'runtime-sdk', capabilityContract,
  });
  for (const id of ['text.annotate', 'image.face_swap', 'video.face_swap', 'vision.hand_landmarks', 'vision.face_track', 'vision.head_reconstruct', 'image.normal_map']) {
    const cloud = createLabRunTargetSummary({ capability: capability(id, id), runtime, config: config(cloudIntent(id)) });
    assert.equal(cloud.status, 'blocked', id);
    assert.equal(cloud.source, 'cloud');
    assert.equal(cloud.canDispatch, false);
    assert.equal(cloud.detail, t('CapabilityTests.common.localRouteBlocked'));
    assert.match(cloud.detail, /AI_ROUTE_UNSUPPORTED/u);
    const external = createLabRunTargetSummary({ capability: capability(id, id), runtime, config: config({
      capabilityContract: id, requiredFeatures: [],
      route: { oneofKind: 'external', external: { executorRef: 'ext_test', targetRef: 'test_target' } },
    }) });
    assert.equal(external.source, 'external');
    assert.equal(external.canDispatch, false, id);
    const local = createLabRunTargetSummary({ capability: capability(id, id), runtime, config: config(localIntent(id)) });
    assert.equal(local.status, 'configured', id);
    assert.equal(local.canDispatch, true);
  }
  // A contract Runtime runs on both routes keeps a configured Cloud intent runnable.
  const tools = createLabRunTargetSummary({ capability: capability('text.tools', 'text.generate'), runtime, config: config(cloudIntent('text.generate')) });
  assert.equal(tools.status, 'configured');
  assert.equal(tools.canDispatch, true);
  for (const intent of [cloudIntent('text.decide'), localIntent('text.decide')]) {
    const decide = createLabRunTargetSummary({ capability: capability('text.decide', 'text.decide'), runtime, config: config(intent) });
    assert.equal(decide.status, 'configured', intent.route.oneofKind);
    assert.equal(decide.canDispatch, true, intent.route.oneofKind);
  }
});

test('lab requires an exact Connector and provider-model target for Cloud execution', async () => {
  const { createLabRunTargetSummary } = await importBehaviorModule('lab/lab-run-target.js');
  const capability = {
    id: 'image.generate', label: 'Image Generate', group: 'media', section: 'image', summary: '', surface: '', execution: 'runtime-sdk', capabilityContract: 'image.generate',
  };
  const runtime = { status: 'connected', mode: 'electron-local-app', detail: 'connected' };
  const cloudIntent = {
    capabilityContract: 'image.generate',
    requiredFeatures: [],
    route: {
      oneofKind: 'cloud',
      cloud: {
        connectorRef: 'connector-cloud-image-test',
        target: {
          provider: 'openai',
          modelId: 'gpt-image-1',
          wireDialect: 'openai.images',
          targetSource: 'catalog',
        },
      },
    },
  };

  const configured = createLabRunTargetSummary({ capability, runtime, config: config(cloudIntent) });
  assert.equal(configured.status, 'configured');
  assert.equal(configured.source, 'cloud');
  assert.equal(configured.canDispatch, true);
  assert.match(configured.detail, /exact Cloud Connector and provider-model target/u);
  assert.doesNotMatch(JSON.stringify(cloudIntent), /custody|binding/iu);

  const directIntent = structuredClone(cloudIntent);
  directIntent.route.cloud.target.targetSource = 'direct';
  directIntent.route.cloud.target.modelId = 'day0-custom-image-model';
  const directConfigured = createLabRunTargetSummary({ capability, runtime, config: config(directIntent) });
  assert.equal(directConfigured.status, 'configured');
  assert.equal(directConfigured.source, 'cloud');
  assert.equal(directConfigured.canDispatch, true);

  const missingConnector = structuredClone(cloudIntent);
  delete missingConnector.route.cloud.connectorRef;
  const missingConnectorResult = createLabRunTargetSummary({
    capability,
    runtime,
    config: config(missingConnector),
  });
  assert.equal(missingConnectorResult.status, 'blocked');
  assert.equal(missingConnectorResult.canDispatch, false);

  const missingExactTarget = structuredClone(cloudIntent);
  delete missingExactTarget.route.cloud.target.modelId;
  const blocked = createLabRunTargetSummary({
    capability,
    runtime,
    config: config(missingExactTarget),
  });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.canDispatch, false);
  assert.equal(blocked.intentLabel, 'Invalid configuration');

  const retiredTarget = structuredClone(cloudIntent);
  retiredTarget.route.cloud.target.remoteModelCatalogId = 'retired-catalog-id';
  const retiredBlocked = createLabRunTargetSummary({
    capability,
    runtime,
    config: config(retiredTarget),
  });
  assert.equal(retiredBlocked.status, 'blocked');
  assert.equal(retiredBlocked.canDispatch, false);
  assert.equal(retiredBlocked.intentLabel, 'Invalid configuration');
});

test('lab dispatches World Tour generation through the App AIConfig like every Runtime capability', async () => {
  const { getLabCapability } = await importBehaviorModule('lab/lab-capabilities.js');
  const { createLabRunTargetSummary } = await importBehaviorModule('lab/lab-run-target.js');
  const capability = getLabCapability('world.generate');
  assert.equal(capability.execution, 'runtime-sdk');
  assert.equal(capability.capabilityContract, 'world.generate');
  const runtime = { status: 'connected', mode: 'electron-local-app', detail: 'connected' };
  const unconfigured = createLabRunTargetSummary({ capability, runtime, config: null, standaloneViewerAvailable: true });
  assert.equal(unconfigured.status, 'blocked');
  assert.equal(unconfigured.canDispatch, false);
  assert.notEqual(unconfigured.intentLabel, 'Local fixture');
  const configured = createLabRunTargetSummary({ capability, runtime, config: config(localIntent('world.generate')) });
  assert.equal(configured.status, 'configured');
  assert.equal(configured.canDispatch, true);
  assert.equal(configured.source, 'local');
  const workspace = readFileSync(path.join(root, 'src/lab/lab-ai-studio-workspace.tsx'), 'utf8');
  assert.doesNotMatch(workspace, /'local-fixture'/u, 'a real World Tour generation is not recorded as a fixture');
});

test('lab run history presents only the configured capability intent', async () => {
  const { getStudioRunIntentLabel, getStudioRunIntentSource } = await importBehaviorModule('ai-studio-core/history.js');
  const record = {
    id: 'run-local-intent',
    capabilityId: 'text.generate',
    prompt: 'Write a note',
    status: 'failed',
    message: 'Runtime call failed.',
    createdAt: '2026-06-15T09:00:00.000Z',
    runConfig: {
      target: {
        capabilityId: 'text.generate',
        capabilityContract: 'text.generate',
        section: 'text',
        status: 'configured',
        source: 'local',
        intentLabel: 'Local',
        detail: 'Runtime-owned implementation selection',
        params: {},
        paramsSummary: [],
        profileOrigin: null,
      },
      promptControls: { contextAttached: false, attachmentCount: 0 },
    },
  };
  assert.equal(getStudioRunIntentSource(record), 'local');
  assert.equal(getStudioRunIntentLabel(record), 'Local');

  const externalRecord = {
    ...record,
    id: 'run-external-intent',
    runConfig: {
      ...record.runConfig,
      target: {
        ...record.runConfig.target,
        source: 'external',
        intentLabel: 'External',
      },
    },
  };
  assert.equal(getStudioRunIntentSource(externalRecord), 'external');
  assert.equal(getStudioRunIntentLabel(externalRecord), 'External');
});

test('lab admits an exact External executor and target with explicit non-local notice and blocks incomplete External intent', async () => {
  const { createLabRunTargetSummary } = await importBehaviorModule('lab/lab-run-target.js');
  const capability = {
    id: 'image.generate', label: 'Image Generate', group: 'media', section: 'image', summary: '', surface: '', execution: 'runtime-sdk', capabilityContract: 'image.generate',
  };
  const runtime = { status: 'connected', mode: 'electron-local-app', detail: 'connected' };
  const externalIntent = {
    capabilityContract: 'image.generate',
    requiredFeatures: [],
    route: {
      oneofKind: 'external',
      external: {
        executorRef: 'ext_comfy_lan',
        targetRef: 'wf_flux_dev',
      },
    },
  };

  const configured = createLabRunTargetSummary({ capability, runtime, config: config(externalIntent) });
  assert.equal(configured.status, 'configured');
  assert.equal(configured.source, 'external');
  assert.equal(configured.intentLabel, 'External');
  assert.equal(configured.canDispatch, true);
  assert.match(configured.detail, /External executor/u);
  assert.match(configured.detail, /do not inherit Nimi on-device local privacy guarantees/u);

  const missingTarget = {
    capabilityContract: 'image.generate',
    requiredFeatures: [],
    route: {
      oneofKind: 'external',
      external: {
        executorRef: 'ext_comfy_lan',
        targetRef: '   ',
      },
    },
  };
  const blocked = createLabRunTargetSummary({ capability, runtime, config: config(missingTarget) });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.source, 'unknown');
  assert.equal(blocked.canDispatch, false);
  assert.equal(blocked.intentLabel, 'Invalid configuration');
});

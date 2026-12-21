import assert from 'node:assert/strict';
import test from 'node:test';
import { createSetupAccountStore } from './helpers/setup-task-account.js';

import {
  createRuntimeSetupTaskStore,
  type RuntimeSetupTaskStore,
} from '../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js';
import {
  findReusableRuntimeSetupTask,
  openOrCreateRuntimeSetupTask,
  openRuntimeSetupTaskFromEntry,
  resolveRuntimeSetupReturnTarget,
  returnFromRuntimeSetup,
} from '../src/shell/renderer/features/runtime-config/runtime-setup-task-open.js';

function makeStore(): RuntimeSetupTaskStore {
  let counter = 0;
  return createRuntimeSetupTaskStore({
    accountStore: createSetupAccountStore(),
    storage: null,
    now: () => '2026-09-18T00:00:00.000Z',
    createId: (prefix) => `${prefix}-${counter++}`,
  });
}

const APP_SOURCE = {
  kind: 'app' as const,
  ownerAppId: 'app.chat',
  accountId: 'acct-1',
  returnFocus: 'apps:app.chat',
};

test('a reused setup task returns to the latest exact partner management position', () => {
  const store = makeStore();
  const first = openOrCreateRuntimeSetupTask(store, { capabilityContract: 'text.generate', source: { kind: 'local-agent', accountId: 'acct-1', returnFocus: 'chat:agent' }, openTask() {} });
  const destination = { id: 'contacts', contactView: 'partners', partnerManagerAnchorId: 'anchor-current', partnerManagerSection: 'ai-config' };
  const returnFocus = 'home:' + encodeURIComponent(JSON.stringify(destination));
  const second = openOrCreateRuntimeSetupTask(store, { capabilityContract: 'text.generate', source: { kind: 'local-agent', accountId: 'acct-1', returnFocus }, openTask() {} });
  assert.equal(first.taskId, second.taskId);
  assert.deepEqual(resolveRuntimeSetupReturnTarget(store.getSnapshot().tasks[0]?.source.returnFocus), { kind: 'destination', destination });
  assert.equal(resolveRuntimeSetupReturnTarget('home:%broken'), null);
});

test('a consumer entry reuses the live task for the same owner and capability', () => {
  const store = makeStore();
  const opened: string[] = [];
  const first = openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'image.generate',
    source: APP_SOURCE,
    openTask: (taskId) => opened.push(taskId),
  });
  assert.equal(first.reused, false);

  const second = openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'image.generate',
    source: APP_SOURCE,
    openTask: (taskId) => opened.push(taskId),
  });
  assert.equal(second.reused, true);
  assert.equal(second.taskId, first.taskId);
  assert.deepEqual(opened, [first.taskId, first.taskId]);
  assert.equal(store.getSnapshot().tasks.length, 1);
});

test('a different owner, account snapshot, or capability never reuses the task', () => {
  const store = makeStore();
  const base = openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'image.generate',
    source: APP_SOURCE,
    openTask: () => {},
  });
  for (const source of [
    { ...APP_SOURCE, ownerAppId: 'app.other' },
    { kind: 'local-agent' as const, accountId: 'acct-1' },
  ]) {
    const result = openOrCreateRuntimeSetupTask(store, {
      capabilityContract: 'image.generate',
      source,
      openTask: () => {},
    });
    assert.equal(result.reused, false);
    assert.notEqual(result.taskId, base.taskId);
  }
  const otherCapability = openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'text.generate',
    source: APP_SOURCE,
    openTask: () => {},
  });
  assert.equal(otherCapability.reused, false);
  assert.throws(() => openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'image.generate', source: { ...APP_SOURCE, accountId: 'acct-2' },
    openTask: () => assert.fail('a foreign account cannot open a task'),
  }), /account changed/u);
});

test('an App reopens only the selected slot for a capability, including implicit and explicit main', () => {
  const store = makeStore();
  const open = (configRef?: string, returnFocus = 'apps') => openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'text.embed',
    source: { ...APP_SOURCE, configRef, returnFocus },
    openTask() {},
  });
  const embed = open('embed');
  store.updateTask(embed.taskId, () => ({ draft: { route: 'local', recipeId: 'embed-draft' } }));
  const speech = open('speech');
  const main = open();
  assert.equal(speech.reused, false);
  assert.equal(main.reused, false);
  assert.deepEqual(open('main'), { taskId: main.taskId, reused: true });
  assert.deepEqual(open('speech'), { taskId: speech.taskId, reused: true });
  assert.deepEqual(open('embed', 'apps:latest'), { taskId: embed.taskId, reused: true });
  assert.equal(store.getTask(embed.taskId)?.source.configRef, 'embed');
  assert.equal(store.getTask(embed.taskId)?.source.returnFocus, 'apps:latest');
  assert.equal(store.getTask(embed.taskId)?.draft?.recipeId, 'embed-draft');
  assert.equal(store.getTask(speech.taskId)?.draft, undefined);
  assert.equal(store.getTask(speech.taskId)?.source.returnFocus, 'apps');
});

test('a cloud catalog choice preserves local and Profile-use drafts and opens its own cloud setup', () => {
  for (const draft of [
    { route: 'local' as const, recipeId: 'local-recipe' },
    { route: 'local' as const, profileUseId: 'profile-use', profileId: 'profile', recipeId: 'local-recipe' },
    { route: 'cloud' as const, profileUseId: 'profile-use', cloudConnectorRef: 'connection', cloudTargetSearch: 'model' },
  ]) {
    const store = makeStore();
    const prior = store.createTask({ capabilityContract: 'text.generate', source: APP_SOURCE });
    store.updateTask(prior.taskId, () => ({ draft, status: 'review' }));
    const before = store.getTask(prior.taskId);
    let opened: string | undefined;
    const result = openOrCreateRuntimeSetupTask(store, {
      capabilityContract: 'text.generate',
      source: { ...APP_SOURCE, returnFocus: 'home:cloud' },
      cloudCatalogEntry: { connectorId: 'connection', providerModelId: 'model' },
      openTask(taskId) {
        opened = taskId;
        assert.equal(store.getTask(taskId)?.draft?.route, 'cloud', 'cloud intent exists before navigation');
      },
    });
    assert.equal(result.reused, false);
    assert.equal(opened, result.taskId);
    assert.notEqual(result.taskId, prior.taskId);
    assert.deepEqual(store.getTask(prior.taskId), before, 'the prior task and return destination remain intact');
    assert.deepEqual(store.getTask(result.taskId)?.draft, {
      route: 'cloud', cloudConnectorRef: 'connection', cloudTargetSearch: 'model',
    });
  }
});

test('cloud catalog reuse matches the connection and model without replacing edits in that draft', () => {
  const store = makeStore();
  const open = (connectorId: string, providerModelId: string) => openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'text.generate', source: APP_SOURCE,
    cloudCatalogEntry: { connectorId, providerModelId }, openTask() {},
  });
  const first = open('connection', 'model');
  store.updateTask(first.taskId, task => ({ draft: {
    ...task.draft, cloudTargetKey: 'owner-resolved-target', cloudTargetLabel: 'Chosen variant',
  } }));
  const edited = store.getTask(first.taskId)?.draft;
  const anotherModel = open('connection', 'another-model');
  const anotherConnection = open('another-connection', 'model');
  assert.notEqual(anotherModel.taskId, first.taskId);
  assert.notEqual(anotherConnection.taskId, first.taskId);
  const repeated = open('connection', 'model');
  assert.equal(repeated.reused, true);
  assert.equal(repeated.taskId, first.taskId);
  assert.deepEqual(store.getTask(first.taskId)?.draft, edited);
});

test('terminal and superseded tasks are never reused', () => {
  const store = makeStore();
  const first = openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'image.generate',
    source: APP_SOURCE,
    openTask: () => {},
  });
  store.updateTask(first.taskId, () => ({ status: 'done' }));
  const second = openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'image.generate',
    source: APP_SOURCE,
    openTask: () => {},
  });
  assert.equal(second.reused, false);

  const third = openOrCreateRuntimeSetupTask(store, {
    capabilityContract: 'image.generate',
    source: APP_SOURCE,
    openTask: () => {},
  });
  store.claimCapabilityUse(third.taskId, 'image.generate');
  const fourth = store.createTask({ capabilityContract: 'image.generate', source: APP_SOURCE });
  store.claimCapabilityUse(fourth.taskId, 'image.generate');
  // The superseded task is skipped even though it is still live.
  assert.equal(store.getTask(third.taskId)?.supersededBy, fourth.taskId);
  assert.equal(
    findReusableRuntimeSetupTask(store, { capabilityContract: 'image.generate', source: APP_SOURCE })?.taskId,
    fourth.taskId,
  );
});

test('return handles resolve to existing tabs and never invent a destination', () => {
  assert.deepEqual(resolveRuntimeSetupReturnTarget('apps:app.chat'), { kind: 'tab', tab: 'apps' });
  assert.deepEqual(resolveRuntimeSetupReturnTarget('apps'), { kind: 'tab', tab: 'apps' });
  assert.deepEqual(resolveRuntimeSetupReturnTarget('contacts'), { kind: 'tab', tab: 'contacts' });
  assert.equal(resolveRuntimeSetupReturnTarget('chat'), null);
  assert.equal(resolveRuntimeSetupReturnTarget('chat:agent'), null);
  assert.deepEqual(resolveRuntimeSetupReturnTarget('runtime.aiSettings'), { kind: 'runtime' });
  assert.deepEqual(resolveRuntimeSetupReturnTarget(undefined), null);
  assert.deepEqual(resolveRuntimeSetupReturnTarget('unknown-place'), null);
});


test('setup return persists only the original anchor and section for the current-account resolver', async () => {
  const destination = { id: 'contacts', contactView: 'partners', partnerManagerAnchorId: 'anchor-a', partnerManagerSection: 'ai-config' } as const;
  const returnFocus = 'home:' + encodeURIComponent(JSON.stringify(destination));
  assert.ok(!returnFocus.includes('expired-a'));
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); }, removeItem: (key: string) => { saved.delete(key); } };
  const original = createRuntimeSetupTaskStore({ storage, accountStore: createSetupAccountStore() });
  const opened = openOrCreateRuntimeSetupTask(original, { capabilityContract: 'text.generate', source: { kind: 'local-agent', accountId: 'acct-1', returnFocus }, openTask() {} });
  const restored = createRuntimeSetupTaskStore({ storage, accountStore: createSetupAccountStore() }).getTask(opened.taskId)!;
  const target = resolveRuntimeSetupReturnTarget(restored.source.returnFocus);
  assert.equal(target?.kind, 'destination');
  if (target?.kind !== 'destination') throw new Error('Saved return position missing');
  assert.deepEqual(target.destination, destination);
  const stale = resolveRuntimeSetupReturnTarget('home:' + encodeURIComponent(JSON.stringify({ id: 'chat', chat: { mode: 'agent', agentHandle: 'expired', conversationAnchorId: 'anchor-a' } })));
  assert.equal(stale, null);
  assert.equal(resolveRuntimeSetupReturnTarget('home:' + encodeURIComponent(JSON.stringify({ id: 'agent-center' }))), null);
});

test('returning from a setup detour preserves Back to the original partner', async () => {
  const { createHomeNavigation, homeRuntimeDestination } = await import('../src/shell/renderer/app-shell/providers/home-navigation.js');
  const navigation = createHomeNavigation();
  const chat = { id: 'contacts', contactView: 'partners', partner: { localAgentRef: 'local-agent:a' } } as const;
  const manager = { ...chat, partner: { ...chat.partner, settingsSection: 'ai-config' } } as const;
  await navigation.push(chat);
  await navigation.push(manager);
  await navigation.push(homeRuntimeDestination('aiSettings'));
  await navigation.push(homeRuntimeDestination('aiSettings', { capabilityContract: 'text.generate' }));
  await returnFromRuntimeSetup(navigation, manager);
  assert.deepEqual(navigation.getSnapshot().current.destination, manager);
  await navigation.back();
  assert.deepEqual(navigation.getSnapshot().current.destination, chat);
});

test('setup returns to the recorded conversation', async () => {
  const { createHomeNavigation, homeRuntimeDestination } = await import('../src/shell/renderer/app-shell/providers/home-navigation.js');
  const navigation = createHomeNavigation();
  const origin = { id: 'contacts', chat: { mode: 'human', threadId: 'existing-human-thread' } } as const;
  await navigation.push(origin);
  const store = makeStore();
  const opened = await openRuntimeSetupTaskFromEntry(store, {
    navigation, capabilityContract: 'text.generate',
    loadSource: async destination => ({ ...APP_SOURCE, returnFocus: 'home:' + encodeURIComponent(JSON.stringify(destination)) }),
    openTask: taskId => { void navigation.push(homeRuntimeDestination('aiSettings', { setupTaskId: taskId })); },
  });
  const target = resolveRuntimeSetupReturnTarget(store.getTask(opened!.taskId)?.source.returnFocus);
  assert.equal(target?.kind, 'destination');
  if (target?.kind !== 'destination') return;
  await returnFromRuntimeSetup(navigation, target.destination);
  assert.deepEqual(navigation.getSnapshot().current.destination, origin);
  await navigation.back();
  assert.equal(navigation.getSnapshot().current.destination.id, 'home');
  navigation.dispose();
});


test('a delayed configuration source cannot create or rewrite a task after leaving its entry', async () => {
  const { createHomeNavigation } = await import('../src/shell/renderer/app-shell/providers/home-navigation.js');
  const navigation = createHomeNavigation();
  const manager = { id: 'contacts', contactView: 'partners', partner: { localAgentRef: 'local-agent:current', settingsSection: 'ai-config' } } as const;
  await navigation.push(manager);
  const store = makeStore();
  const opened: string[] = [];
  for (const existing of [false, true]) {
    if (existing) openOrCreateRuntimeSetupTask(store, { capabilityContract: 'text.generate', source: APP_SOURCE, openTask() {} });
    let finish!: (source: typeof APP_SOURCE) => void;
    const read = new Promise<typeof APP_SOURCE>(resolve => { finish = resolve; });
    const pending = openRuntimeSetupTaskFromEntry(store, { navigation, capabilityContract: 'text.generate', loadSource: () => read, openTask: id => opened.push(id) });
    await navigation.push({ id: 'apps' });
    // Returning to the same history entry does not revive its old request.
    await navigation.back();
    finish({ ...APP_SOURCE, returnFocus: 'stale' });
    assert.equal(await pending, null);
    assert.equal(opened.length, 0);
    assert.equal(store.getSnapshot().tasks.length, existing ? 1 : 0);
    if (existing) assert.equal(store.getSnapshot().tasks[0]?.source.returnFocus, APP_SOURCE.returnFocus);
  }
  const active = await openRuntimeSetupTaskFromEntry(store, { navigation, capabilityContract: 'text.generate', loadSource: async () => APP_SOURCE, openTask: id => opened.push(id) });
  assert.ok(active?.reused);
  assert.deepEqual(opened, [active.taskId]);
});

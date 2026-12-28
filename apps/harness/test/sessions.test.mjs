import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NimiElectronLocalAppHostError } from '@nimiplatform/kit/shell/electron/main';
import { openHarness, purgeSessionStorage, resumeUploadCleanup } from '../dist-electron/harness.js';
import { openSession } from '../dist-electron/harness-session.js';
import { serveSessions } from '../dist-electron/session-provider.js';
import { done, latestBodyInput, openBodyHarness, toolCall } from './body-session-fixture.mjs';
import { createInMemoryStorage, waitFor } from './worker-fixture.mjs';

test('restart collects abandoned sends without deleting returned reports, tasks or input attachments', async () => {
  const paths = ['sending/', 'in/', 'out/', 'receipts/'].map(k=>'sessions/main/'+k+randomUUID());
  paths.push(paths[0]+'.png');
  const removed = [];
  await resumeUploadCleanup({
    list:async()=>({assets:paths.map(relativePath=>({relativePath,updatedAt:'2026-01-01T00:00:00Z'})),nextCursor:''}),
    remove:async path=>removed.push(path),
  },new AbortController().signal);
  assert.deepEqual(removed,paths.slice(0,1));
});

test('purge only clears the deleted session, including offline reports, tasks and projects', async () => {
  const storage = createInMemoryStorage(), id = randomUUID(), root = 'sessions/' + id + '/';
  const docs = ['desktop-draft-'+id+'.json'];
  for (const path of [...docs,'desktop-draft-main.json']) await storage.writeJson(path, {});
  const paths=['receipts','sending','in','out'].map(k=>root+k+'/file');
  const removed=[];
  storage.assets.list=async ({prefix,cursor})=>{
    assert.equal(prefix,root);
    return {assets: (cursor?paths.slice(2):paths.slice(0,2)).map(relativePath=>({relativePath})),nextCursor:cursor?'':'next'};
  };
  storage.assets.remove=async path=>removed.push(path);
  await purgeSessionStorage({storage},id);
  assert.deepEqual(removed,paths);
  for(const p of docs) await assert.rejects(storage.readJson(p));
  assert.deepEqual((await storage.readJson('desktop-draft-main.json')).value,{});
});

test('opening a new bound session notifies its first view before another input', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'harness-first-view-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let viewChanges = 0;
  const session = await openSession({
    folder,
    sessionId: 'main',
    agentBinding: 'test-partner',
    services: { storage: {} },
    signal: new AbortController().signal,
    symbiosis: { getEffectiveContextBudgetTokens: () => 8192 },
    permissionMode: 'strict',
    allowInsecureTestFallback: true,
    onProgress: () => { viewChanges++; },
  });
  try {
    assert.ok(viewChanges > 0, 'binding the first partner must notify the view');
    const view = await session.snapshot();
    assert.equal(view.hasPartner, true);
    assert.equal('model' in view, false);
    assert.equal(view.partnerName, undefined);
  } finally {
    await session.close();
  }
});

test('a Home task reopens and continues with its own partner even if only the default reference remains', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harness-partner-'));
  const alpha = { agentBinding: 'binding-alpha', agentHandle: 'handle-alpha', displayName: 'Alpha' };
  const beta = { agentBinding: 'binding-beta', agentHandle: 'handle-beta', displayName: 'Beta' };
  const betaRuntimeBinding = 'private-runtime-beta';
  let refs = [alpha, beta];
  let lookups = 0;
  let sessionLookupFailed = false;
  const queriedHandles = [];
  const services = {
    storage: createInMemoryStorage(),
    agents: {
      async listReferences() {
        lookups++;
        if (!refs) throw new Error('Discovery failed');
        return refs;
      },
    },
    agentSession: {
      async listSessions({ agentHandle }) {
        queriedHandles.push(agentHandle);
        if (sessionLookupFailed) throw new Error('Cannot read session list');
        if (agentHandle === alpha.agentHandle) return { items: [] };
        if (agentHandle !== refs[1]?.agentHandle) throw new Error('Handle expired');
        return { items: [{ workSessionRef: 'another-beta-session', agentBinding: betaRuntimeBinding }] };
      },
    },
  };
  const routes = [];
  const steps = [];
  let reconciled = false;
  const symbiosis = {
    isRunning: () => true,
    isReadyForProjections: () => reconciled,
    getEffectiveContextBudgetTokens: () => 8192,
    getAgentSessionClient: () => ({
      async routeAndSubmitInput(input) {
        routes.push(input);
        return { resolvedWorkSessionRef: 'ws-beta', outboxId: randomUUID() };
      },
    }),
    async *streamInferenceStep(input) {
      steps.push(input);
      yield { kind: 'textDelta', textDelta: 'Finished.' };
      yield done();
    },
  };
  const open = () => openHarness(services, new AbortController().signal, undefined, {
    symbiosis, dataRoot: root, allowInsecureTestFallback: true,
  });
  const betaSession = randomUUID();
  await services.storage.writeJson('harness-sessions.json', {
    selected: 'main',
    sessions: [
      { id: 'main', title: 'New session' },
      { id: betaSession, title: 'Home task', workSessionRef: 'ws-beta' },
    ],
  });
  let harness = await open();
  t.after(async () => {
    await harness.close();
    await rm(root, { recursive: true, force: true });
  });
  assert.equal((await harness.snapshot()).partnerName, 'Alpha');
  assert.deepEqual((await harness.snapshot()).availablePartners.map(p=>p.displayName), ['Alpha','Beta']);
  await assert.rejects(harness.create(undefined, 'wrong-partner'), /no longer available/);
  await harness.create(undefined,beta.agentBinding);
  assert.equal((await harness.snapshot()).partnerName,'Beta');
  await harness.select(betaSession);
  const beforeBinding = await harness.snapshot();
  assert.equal(beforeBinding.hasPartner, false);
  assert.equal(beforeBinding.partnerName, undefined);
  await harness.handleBodyNewIntent({
    workSessionRef: 'ws-beta', agentBinding: betaRuntimeBinding, outboxId: randomUUID(),
    payloadJson: JSON.stringify({ text: 'Review the notes' }),
  });
  const completed = count => waitFor(async () => {
    const view = await harness.snapshot();
    return steps.length === count && !view.running && view;
  });
  const first = await completed(1);
  assert.equal(first.partnerName, 'Beta');
  assert.equal(steps[0].agentHandle, betaRuntimeBinding);
  assert.deepEqual(queriedHandles, [alpha.agentHandle, beta.agentHandle]);
  assert.equal(JSON.stringify(first).includes(betaRuntimeBinding), false);
  const initialLookups = lookups;
  refs = [alpha, { ...beta, displayName: 'Renamed Beta', agentHandle: 'rotated-handle' }];
  assert.equal((await harness.snapshot()).partnerName, 'Beta');
  assert.equal(lookups, initialLookups);
  const refreshed = await harness.snapshot({ refreshPartners: true });
  assert.equal(lookups, initialLookups + 1);
  assert.equal(refreshed.partnerName, 'Renamed Beta');
  assert.equal(refreshed.sessions.find(row => row.id === first.sessionId).partnerName, 'Renamed Beta');
  assert.equal(queriedHandles.length, 2);
  await harness.close();

  harness = await open();
  sessionLookupFailed = true;
  const unresolved = await harness.snapshot();
  assert.equal(unresolved.partnerName, undefined);
  assert.equal(unresolved.partnerDiscoveryFailed, true);
  assert.equal(unresolved.hasPartner, true);
  assert.equal(JSON.stringify(unresolved).includes(betaRuntimeBinding), false);
  sessionLookupFailed = false;
  await harness.snapshot({ refreshPartners: true });
  const reopened = await harness.snapshot();
  assert.equal(queriedHandles.at(-1), 'rotated-handle');
  assert.equal(reopened.sessionId, first.sessionId);
  assert.equal(reopened.partnerName, 'Renamed Beta');
  assert.equal(reopened.sessions.find(row => row.id === first.sessionId).agentBinding, beta.agentBinding);
  refs = [alpha];
  const missing = await harness.snapshot({ refreshPartners: true });
  assert.equal(missing.partnerName, undefined);
  assert.equal(missing.sessions.find(row => row.id === first.sessionId).partnerName, undefined);
  const missingKey = missing.sessions.find(row => row.id === first.sessionId).agentBinding;
  assert.ok(missingKey);
  assert.equal(JSON.stringify(missing).includes(betaRuntimeBinding), false);
  assert.equal(missing.hasPartner, true);
  assert.equal(missing.partnerDiscoveryFailed, false);
  const requestId = randomUUID();
  await assert.rejects(harness.submit(first.sessionId, 'Continue the review', requestId), /workbench is not ready/i);
  assert.equal(routes.length, 0);
  reconciled = true;
  await harness.submit(first.sessionId, 'Continue the review', requestId);
  const continued = await completed(2);
  assert.equal(continued.partnerName, undefined);
  assert.equal(continued.sessions.find(row => row.id === first.sessionId).agentBinding, missingKey);
  assert.equal(routes[0].agentHandle, betaRuntimeBinding);
  assert.equal(routes[0].explicitWorkSessionRef, 'ws-beta');
  assert.equal(routes[0].entrySurface, 'pc_work');
  assert.equal(steps[1].agentHandle, betaRuntimeBinding);
  assert.equal(steps[1].workSessionRef, 'ws-beta');

  refs = undefined;
  await harness.select('main');
  const failed = await harness.snapshot({ refreshPartners: true });
  assert.equal(failed.hasPartner, false);
  assert.equal(failed.partnerName, undefined);
  assert.equal(failed.partnerDiscoveryFailed, true);
  await assert.rejects(harness.submit('main', 'New task', randomUUID()), /Could not load Nimi partners/);
  assert.equal(routes.length, 1);
  refs = [];
  const empty = await harness.snapshot({ refreshPartners: true });
  assert.equal(empty.hasPartner, false);
  assert.equal(empty.partnerDiscoveryFailed, false);
});

test('reopening and running another session preserves a parked write', async () => {
  const namespace = randomUUID();
  const folder = join(homedir(), '.nimi-harness', namespace);
  const documents = new Map([['harness-namespace.json', namespace]]);
  const services = {
    storage: {
      async readJson(key) {
        if (!documents.has(key)) throw new NimiElectronLocalAppHostError('not-found', false);
        return { value: structuredClone(documents.get(key)) };
      },
      async writeJson(key, value) {
        documents.set(key, structuredClone(value));
        return { value };
      },
    },
    ai: {},
    async *streamInferenceStep(input) {
      assert.ok(input.tools.length > 0, 'a short task in a small window must not trigger a summary request');
      const { prompt, results } = latestBodyInput(input);
      if (results.length) {
        yield { kind: 'textDelta', textDelta: 'Written.' };
        yield done();
      } else {
        yield toolCall('write', { path: prompt, content: prompt === 'large.txt' ? '文'.repeat(12000) : prompt }, randomUUID());
        yield done('tool-calls');
      }
    },
  };
  let harness;
  const waitFor = async predicate => {
    let last;
    for (let attempt = 0; attempt < 200; attempt++) {
      const view = await harness.snapshot();
      last = view;
      if (predicate(view)) return view;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`Session did not reach the expected state: ${JSON.stringify(last)}`);
  };
  try {
    let viewChanges = 0;
    let observeFirstInput = () => {};
    harness = await openBodyHarness(services, new AbortController().signal, () => { viewChanges++; observeFirstInput(); });
    await harness.create();
    const first = await harness.snapshot();
    const beforeRename = viewChanges;
    await harness.rename(first.sessionId, 'Handoff');
    assert.ok(viewChanges > beforeRename, 'a catalogue-only change must update the desktop view');
    const afterRename = viewChanges;
    await harness.snapshot();
    assert.equal(viewChanges, afterRename, 'reading an idle snapshot must not invalidate it again');
    await harness.setInstructions(first.sessionId, 'Keep unknown dates pending.');
    const firstRequest = randomUUID();
    const visible = Promise.withResolvers();
    observeFirstInput = () => {
      void harness.snapshot().then(view => {
        if (view.entries.some(entry => entry.role === 'user' && entry.text === 'first.txt')) visible.resolve();
      }, visible.reject);
    };
    await harness.submit(first.sessionId, 'first.txt', firstRequest);
    const timer = setTimeout(() => visible.reject(new Error('First input never reached a view notification')), 5_000);
    try {
      await visible.promise;
    } finally {
      clearTimeout(timer);
      observeFirstInput = () => {};
    }
    const pending = await waitFor(view => view.decisions.length === 1);
    const followup = randomUUID();
    await assert.rejects(harness.submit(first.sessionId, 'remote.txt', randomUUID()), /current task/);
    await harness.submit(first.sessionId, 'follow-up.txt', followup, true);
    await harness.submit(first.sessionId, 'follow-up.txt', followup, true);
    await assert.rejects(harness.submit(first.sessionId, 'changed.txt', followup, true), /already identifies/);
    assert.deepEqual((await harness.snapshot()).queued.map(item => item.text), ['follow-up.txt']);
    const readProgress = (id, cursor = '', signal = new AbortController().signal) => harness.readProgress(id, cursor, signal);
    const waitingSnapshot = await readProgress(first.sessionId);
    assert.equal(JSON.parse(waitingSnapshot).stage, 'waiting');
    assert.equal(waitingSnapshot.includes('first.txt'), false); // Pending tool arguments are private.
    const observation = new AbortController();
    const cursor = createHash('sha256').update(waitingSnapshot).digest('hex');
    const observing = readProgress(first.sessionId, cursor, observation.signal);
    observation.abort();
    await assert.rejects(observing, { name: 'AbortError' });
    await harness.create();
    const second = await harness.snapshot();
    assert.equal(second.instructions, '');
    assert.deepEqual(harness.list(0).sessions.find(row => row.id === second.sessionId), { id: second.sessionId, title: 'New session' });
    const requestId = randomUUID();
    assert.equal(await harness.inputStatus(second.sessionId, requestId), 'not-found');
    await Promise.all([
      harness.submit(second.sessionId, 'second.txt', requestId),
      harness.submit(second.sessionId, 'second.txt', requestId),
    ]);
    await assert.rejects(harness.submit(second.sessionId, 'other.txt', requestId), { code: 'HARNESS_REQUEST_CONFLICT' });
    await assert.rejects(harness.submit(second.sessionId, 'busy.txt', randomUUID()), { code: 'HARNESS_SESSION_BUSY' });
    await waitFor(view => view.decisions.length === 1);
    await harness.close();

    harness = await openBodyHarness(services, new AbortController().signal);
    // Lookup after restart precedes any open session or model access.
    assert.equal(await harness.inputStatus(second.sessionId, requestId), 'placed');
    const restored = await harness.snapshot();
    assert.equal(restored.sessionId, second.sessionId);
    assert.equal(restored.decisions.length, 1);
    assert.equal(await harness.inputStatus(second.sessionId, requestId), 'placed');
    assert.equal(await harness.inputStatus(first.sessionId, requestId), 'not-found');
    await harness.submit(second.sessionId, 'second.txt', requestId);
    const repeated = await harness.snapshot();
    assert.deepEqual(repeated.decisions, restored.decisions);
    assert.equal(repeated.entries.filter(entry => entry.role === 'user' && entry.text === 'second.txt').length, 1);
    await assert.rejects(readFile(join(second.workspace, 'second.txt')), { code: 'ENOENT' });
    const preview = await harness.pendingDecision(second.sessionId);
    assert.equal(preview.state, 'review');
    assert.equal(preview.tool, 'write');
    assert.equal(JSON.parse(preview.argumentsJson).path, 'second.txt');
    assert.equal(await harness.resolveDecision(second.sessionId, preview.taskId, '0'.repeat(64), true), 'stale');
    assert.equal(await harness.resolveDecision(first.sessionId, preview.taskId, preview.revision, true), 'stale');
    await harness.close();
    harness = await openBodyHarness(services, new AbortController().signal);
    assert.deepEqual(await harness.pendingDecision(second.sessionId), preview);
    const cold = await readProgress(second.sessionId);
    assert.equal(JSON.parse(cold).stage, 'waiting');
    await assert.rejects(readFile(join(second.workspace, 'second.txt')), { code: 'ENOENT' });
    const nextSnapshot = readProgress(second.sessionId, createHash('sha256').update(cold).digest('hex'));
    assert.equal(await harness.resolveDecision(second.sessionId, preview.taskId, preview.revision, true), 'recorded');
    assert.notEqual(await nextSnapshot, cold);
    assert.equal(await harness.resolveDecision(second.sessionId, preview.taskId, preview.revision, false), 'stale');
    await harness.resume(second.sessionId);
    await waitFor(view => !view.running);
    await harness.submit(second.sessionId, 'second.txt', requestId);
    assert.equal((await harness.snapshot()).running, false);
    assert.equal(await harness.inputStatus(second.sessionId, requestId), 'done');
    assert.deepEqual(JSON.parse(await readProgress(second.sessionId)), { stage: 'done', turn: 0, text: 'Written.', truncated: false });
    assert.deepEqual(await harness.readAnswer(second.sessionId, requestId), { status: 'done', text: 'Written.', truncated: false });
    assert.deepEqual(await harness.readAnswer(first.sessionId, requestId), { status: 'not-found' });
    assert.equal(await readFile(join(second.workspace, 'second.txt'), 'utf8'), 'second.txt');
    await assert.rejects(readFile(join(first.workspace, 'first.txt')), { code: 'ENOENT' });

    await harness.select(first.sessionId);
    const stillPending = await harness.snapshot();
    assert.equal(stillPending.needsResume, true);
    assert.equal(stillPending.instructions, 'Keep unknown dates pending.');
    assert.equal(stillPending.sessions.find(item => item.id === first.sessionId).title, 'Handoff');
    assert.deepEqual(stillPending.queued.map(item => item.text), ['follow-up.txt']);
    assert.deepEqual(stillPending.decisions, pending.decisions);
    assert.equal(await harness.stopInput(first.sessionId, requestId), 'not-found');
    await harness.close();
    harness = await openBodyHarness(services, new AbortController().signal);
    assert.equal(await harness.stopInput(first.sessionId, firstRequest), 'requested');
    await waitFor(view => !view.running);
    assert.equal(await harness.inputStatus(first.sessionId, firstRequest), 'unanswered');
    assert.equal(await harness.inputStatus(first.sessionId, followup), 'queued'); // The remote stop targeted a different request.
    await harness.withdraw(first.sessionId, stillPending.queued[0].id);
    assert.equal(await harness.inputStatus(first.sessionId, followup), 'unanswered');
    assert.deepEqual((await harness.snapshot()).queued, []);
    await harness.setInstructions(first.sessionId, '');
    assert.equal((await harness.snapshot()).instructions, '');
    const nextRequest = randomUUID();
    await harness.submit(first.sessionId, 'later.txt', nextRequest);
    await waitFor(view => view.decisions.length === 1);
    assert.equal(await harness.stopInput(first.sessionId, firstRequest), 'settled');
    assert.equal((await harness.snapshot()).decisions.length, 1);
    await harness.stop(first.sessionId);
    await assert.rejects(readFile(join(first.workspace, 'first.txt')), { code: 'ENOENT' });
    await harness.select(second.sessionId);
    assert.equal((await harness.snapshot()).running, false);
    const largeRequest = randomUUID();
    await harness.submit(second.sessionId, 'large.txt', largeRequest);
    const large = await waitFor(view => view.decisions.length === 1);
    assert.deepEqual(await harness.pendingDecision(second.sessionId), { state: 'open-on-pc', tool: 'write', reason: 'payload_exceeds_32kib' });
    assert.equal(await harness.resolveDecision(second.sessionId, large.decisions[0].id, preview.revision, true), 'stale');
    const correction = 'Use the smaller export instead.';
    await assert.rejects(harness.decide(second.sessionId, large.decisions[0].id, false, correction), /revision is required/i);
    await harness.decide(second.sessionId, large.decisions[0].id, false, correction, false, large.decisions[0].revision);
    const declined = await waitFor(view => !view.running);
    assert.ok(declined.entries.some(entry => entry.toolFailure === 'blocked' && entry.text.includes(correction)));
    await assert.rejects(harness.decide(second.sessionId, large.decisions[0].id, true, undefined, false, large.decisions[0].revision), /no longer waiting/);
    await assert.rejects(readFile(join(second.workspace, 'large.txt')), { code: 'ENOENT' });
    const creationId = randomUUID();
    const [created, duplicate] = await Promise.all([harness.createRemote('consumer-a', creationId), harness.createRemote('consumer-a', creationId)]);
    assert.deepEqual(duplicate, created);
    assert.equal((await harness.snapshot()).sessionId, second.sessionId);
    await harness.close();
    harness = await openBodyHarness(services, new AbortController().signal);
    assert.deepEqual(await harness.createRemote('consumer-a', creationId), created);
    assert.notEqual((await harness.createRemote('consumer-b', creationId)).id, created.id);
    assert.deepEqual(await harness.pendingDecision(created.id), { state: 'none' });
    assert.equal(JSON.parse(await readProgress(created.id)).stage, 'idle');
    assert.equal(await harness.stopInput(created.id, randomUUID()), 'not-found');
    await assert.rejects(readFile(join(folder, 'session-' + created.id + '.sqlite')), { code: 'ENOENT' });
    await assert.rejects(harness.select(randomUUID()), /Unknown Harness session/);
  } finally {
    await harness?.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('named brief stays in its original session across stop, provider reads and restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harness-brief-'));
  const storage = createInMemoryStorage();
  const activities = [], projections = [];
  const controller = new AbortController();
  const marker = 'private-brief';
  const old = randomUUID(), normal = randomUUID();
  await storage.writeJson('harness-sessions.json', {
    selected: 'main',
    sessions: [
      { id: 'main', title: 'New session' },
      { id: old, title: marker + '-old', workSessionRef: 'ws-old' },
      { id: normal, title: 'Home task', workSessionRef: 'ws-home' },
    ],
  });
  const services = {
    storage,
    activity: { async put(record) { activities.push(record); } },
    agents: { async listReferences() { return [{agentBinding: 'partner', agentHandle: 'partner'}]; } },
    agentSession: {
      async getSession({workSessionRef}) {
        assert.notEqual(workSessionRef, 'ws-brief');
        return { workSessionRecord: { workSessionRef, title: 'Visible to partner',
          ...(workSessionRef === 'ws-old' && { handoffReceiver: {appId: 'nimi.harness'} }) } };
      },
    },
  };
  const symbiosis = {
    isRunning: () => true,
    isReadyForProjections: () => true,
    getEffectiveContextBudgetTokens: () => 8192,
    reportProjection: async projection => { projections.push(projection); },
    async *streamInferenceStep(input, signal) {
      assert.match(latestBodyInput(input).prompt, /private-brief/);
      yield { kind: 'textDelta', textDelta: marker + '-response' };
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    },
  };
  const open = () => openHarness(services, controller.signal, undefined, {
    symbiosis, dataRoot: root, allowInsecureTestFallback: true,
  });
  let harness = await open();
  t.after(async () => {
    controller.abort();
    await harness.close();
    await rm(root, { recursive: true, force: true });
  });
  await harness.handleBodyNewIntent({
    agentBinding: 'partner', workSessionRef: 'ws-brief', outboxId: randomUUID(),
    payloadJson: JSON.stringify({ text: marker + '-goal', handoffBriefText: marker + '-notes', bodyInputText: marker + '-body' }),
  });
  await waitFor(() => activities.some(a => a.summary === 'Task in progress'));
  const {sessionId} = await harness.snapshot();
  await harness.stop(sessionId);
  await waitFor(() => activities.some(a => a.summary === 'Task stopped'));
  assert.ok(activities.every(a => a.title === 'Nimi Harness' && a.type === 'nimi.harness.status.v1'
    && a.objectRef === 'work-session:ws-brief' && a.summary !== 'Reply ready'));
  assert.doesNotMatch(JSON.stringify(activities), /private-brief/);
  assert.equal(projections.some(p => p.milestoneRef), false);
  assert.equal((await harness.listBodyProjectionsForReconcile()).some(p => p.milestoneRef), false);
  assert.ok((await storage.readJson('harness-sessions.json')).value.sessions.find(s => s.id === sessionId).contentRestricted);
  await harness.close();
  harness = await open();
  assert.equal(await harness.selectByWorkSessionRef('ws-brief'), true);
  assert.match(JSON.stringify(await harness.getHistory(sessionId)), /private-brief-body/);
  await harness.setPermissionMode('main', 'plan-readonly');
  const completed = [];
  const input = [
    ['session.list', {}], ['session.downloadResult', {sessionId:'main',ref:'test.txt'}],
    ['session.getHistory', {sessionId}], ['session.getHistory', {sessionId: old}],
    ['session.listFiles', {sessionId}], ['session.reviewDecision', {sessionId}],
    ['session.observeProgress', {sessionId}], ['session.submit', {sessionId, requestId: randomUUID(), text: 'no'}],
  ];
  let polled = false;
  await serveSessions({
    async registerProvider() { return { targetRef: 'provider' }; },
    async pollProvider() {
      if (polled) {
        await waitFor(() => completed.length === input.length);
        throw Object.assign(Error('closed'), {reasonCode: 'session-invalid'});
      }
      polled = true;
      return { canceledCallIds: [], calls: input.map(([operation, args], i) => ({
        callId: String(i), operation, inputJson: JSON.stringify(args), targetRef: 'provider', afterSnapshot: '',
      })) };
    },
    async completeProvider(result) { completed.push(result); return {accepted: true}; },
  }, async () => harness, controller.signal);
  assert.deepEqual(JSON.parse(completed[0].resultJson).sessions.map(s => s.id), ['main', normal]);
  assert.ok(completed.slice(1).every(r => r.errorCode && !r.resultJson));
  assert.doesNotMatch(JSON.stringify(completed), /private-brief/);
});

test('open_attachment cannot create a file when its body lease changes during the read', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harness-attachment-'));
  const storage = createInMemoryStorage();
  const attachment = randomUUID();
  const controller = new AbortController();
  const readStarted = Promise.withResolvers();
  const finishRead = Promise.withResolvers();
  const authorized = [];
  let epoch = 1;
  storage.assets.read = async ({ relativePath }) => {
    assert.ok(relativePath.endsWith('/in/' + attachment));
    readStarted.resolve();
    await finishRead.promise;
    return { asset: {mediaType: 'text/plain'}, body: [Buffer.from('test file')] };
  };
  const symbiosis = {
    isRunning: () => true,
    isReadyForProjections: () => true,
    getLeaseEpoch: () => epoch,
    authorizeSideEffect: async request => { authorized.push(request); },
    getEffectiveContextBudgetTokens: () => 8192,
    async reportProjection() {},
    async *streamInferenceStep(input) {
      const { results } = latestBodyInput(input);
      if (!results.length) {
        yield toolCall('open_attachment', {id:attachment}, 'open-test');
        yield done('tool-calls');
      } else {
        yield { kind: 'textDelta', textDelta: 'Read complete.' };
        yield done();
      }
    },
  };
  const harness = await openHarness({
    storage, agents: { async listReferences() { return [{agentBinding:'partner',agentHandle:'partner'}]; } },
  }, controller.signal, undefined, {symbiosis, dataRoot:root, allowInsecureTestFallback:true});
  t.after(async () => {
    finishRead.resolve();
    controller.abort();
    await harness.close();
    await rm(root, {recursive:true,force:true});
  });
  await harness.handleBodyNewIntent({
    agentBinding:'partner', workSessionRef:'ws-attachment', outboxId: randomUUID(),
    payloadJson:JSON.stringify({text: 'copy my attachment', permissionMode:'strict'}),
  });
  const {sessionId, decisions} = await waitFor(async () => {
    const view = await harness.snapshot();
    return view.decisions.length && view;
  });
  const decision = decisions[0];
  await harness.decide(sessionId, decision.id, true, undefined, false, decision.revision);
  await readStarted.promise;
  epoch++;
  finishRead.resolve();
  await waitFor(async () => !(await harness.snapshot()).running);
  assert.equal(authorized.length, 1);
  assert.equal(authorized[0].toolName, 'open_attachment');
  const snapshot = await harness.snapshot();
  assert.match(JSON.stringify(snapshot.entries), /authorization is no longer valid/);
  const { items } = await harness.listFiles(sessionId, '', 0);
  assert.equal(items.some(file => file.name.startsWith('attachment-')), false);
});

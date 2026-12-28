import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { HarnessBodySymbiosisClient } from '../dist-electron/body-symbiosis.js';
import { answerPreview } from '../dist-electron/body-instructions.js';
import { attachHarnessEngineWorker, HarnessEngineWorkerClient } from '../dist-electron/engine-worker.js';
import { openHarness } from '../dist-electron/harness.js';
import { done, latestBodyInput, toolCall } from './body-session-fixture.mjs';
import { createInMemoryStorage, createLinkedWorkerPorts, waitFor } from './worker-fixture.mjs';

async function fixture(t, stream, readWorkAttachment, pendingIntents = []) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'harness-instructions-'));
  const storage = createInMemoryStorage();
  const reports = [], steps = [], grants = [], updates = [], acknowledgements = [];
  const controller = new AbortController();
  const client = new HarnessBodySymbiosisClient({
    deviceId: 'pc-test',
    client: {
      registerBodyCarrier: async () => ({ leaseEpoch: '43', pendingIntents }),
      async ackBodyOutbox({ outboxId }) {
        acknowledgements.push({ outboxId, status: reports.findLast(item => item.outboxId === outboxId)?.instructionStatus });
        return { acked: true };
      },
      unregisterBodyCarrier: async () => ({}),
      async *subscribeBodyOutbox(_, { signal }) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      },
      async authorizeBodySideEffect(request) { grants.push(request); return { authorized: true }; },
      async reportBodySessionProjection(request) { reports.push(request); return { applied: true }; },
      async updateSession(request) { updates.push(request); },
      readWorkAttachment,
    },
    handlers: {
      onReconcileAfterTombstones: async () => [],
      onNewIntent: env => harness.handleBodyNewIntent(env),
    },
  });
  client.getEffectiveContextBudgetTokens = () => 8192;
  client.streamInferenceStep = async function* (input, signal) {
    steps.push(input);
    return yield* stream(latestBodyInput(input), signal);
  };
  const open = () => openHarness({
    storage,
    agents: { async listReferences() { return [{ agentBinding: 'partner', agentHandle: 'handle' }]; } },
  }, controller.signal, undefined, { dataRoot, symbiosis: client, allowInsecureTestFallback: true });
  let harness = await open();
  t.after(async () => {
    controller.abort();
    await client.stop();
    await harness.close();
    await rm(dataRoot, { recursive: true, force: true });
  });
  await client.start(controller.signal);
  return {
    get harness() { return harness; }, reports, grants, steps, client, updates, acknowledgements, storage,
    async reopen() { await harness.close(); harness = await open(); },
    send(outboxId, fields = {}) {
      return harness.handleBodyNewIntent({
        workSessionRef: 'task', agentBinding: 'partner', outboxId,
        payloadJson: JSON.stringify({ text: outboxId, bodyInputText: outboxId, ...fields }),
      });
    },
    states(id) { return reports.filter(r => r.outboxId === id).map(r => r.instructionStatus); },
    async wait(id, status) { return waitFor(() => reports.find(r => r.outboxId === id && r.instructionStatus === status), 5000, id + ' ' + status); },
  };
}

test('an unavailable confirmed folder fails only its own handoff and never falls back or replays', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harness-handoff-'));
  const missing = join(root, 'selected');
  const valid = join(root, 'moved');
  await mkdir(missing);
  const envelope = (outboxId, workspaceRoot, workSessionRef = outboxId) => ({
    commandKind: 1, outboxId, workSessionRef, agentBinding: 'partner',
    payloadJson: JSON.stringify({ workspaceRoot, permissionMode: 'workspace-edit', text: outboxId, bodyInputText: outboxId }),
  });
  const confirmed = envelope('missing', missing);
  await rename(missing, valid);
  const pending = [confirmed, envelope('forbidden', parse(root).root), envelope('valid', valid), envelope('managed')];
  const f = await fixture(t, function* ({ prompt, results }) {
    if (!results.length) {
      yield toolCall('write', { path: prompt + '.txt', content: prompt }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Done.' };
    yield done();
  }, undefined, pending);
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(f.acknowledgements.map(a => a.outboxId), ['missing', 'forbidden', 'valid', 'managed']);
  assert.deepEqual(f.acknowledgements.slice(0, 2).map(a => a.status), ['failed', 'failed']);
  await f.wait('valid', 'completed');
  await f.wait('managed', 'completed');
  assert.equal(await readFile(join(valid, 'valid.txt'), 'utf8'), 'valid');
  const view = await f.harness.snapshot();
  assert.equal(await readFile(join(view.workspace, 'managed.txt'), 'utf8'), 'managed');
  assert.deepEqual(view.sessions.flatMap(item => item.workSessionRef ?? []), ['valid', 'managed']);
  assert.equal(f.grants.length, 2);
  assert.ok(f.steps.every(step => ['valid', 'managed'].includes(step.workSessionRef)));
  assert.ok(!JSON.stringify(f.reports.filter(p => p.outboxId === 'missing')).includes('selected'));
  await f.reopen();
  await mkdir(missing);
  // Runtime can redeliver when the terminal report succeeded but its ACK was lost.
  await f.harness.handleBodyNewIntent(confirmed);
  assert.deepEqual(f.states('missing'), ['failed', 'failed']);
  await f.harness.handleBodyNewIntent({
    workSessionRef: 'missing', agentBinding: 'partner', outboxId: 'remote',
    payloadJson: JSON.stringify({ remoteTurn: true, permissionMode: 'strict', bodyInputText: 'remote' }),
  });
  assert.deepEqual(f.states('remote'), ['failed']);
  await f.harness.handleBodyNewIntent(envelope('retry', missing, 'missing'));
  await f.wait('retry', 'completed');
  assert.deepEqual(await readdir(missing), ['retry.txt']);
  await f.harness.handleBodyNewIntent(envelope('continue', parse(root).root, 'valid'));
  await f.wait('continue', 'completed');
  assert.equal(await readFile(join(valid, 'continue.txt'), 'utf8'), 'continue');
  await f.reopen();
  await rename(valid, join(root, 'elsewhere'));
  await f.harness.handleBodyNewIntent(pending[2]);
  assert.deepEqual(f.states('valid'), ['received', 'running', 'completed']);
  await f.harness.handleBodyNewIntent(envelope('lost-folder', missing, 'valid'));
  assert.deepEqual(f.states('lost-folder'), ['failed']);
  assert.deepEqual(await readdir(missing), ['retry.txt']);
  await f.harness.handleBodyPurgeSession('forbidden');
  assert.doesNotMatch(JSON.stringify((await f.storage.readJson('harness-sessions.json')).value), /forbidden/);
  await f.harness.handleBodyPurgeAgent('partner');
  assert.doesNotMatch(JSON.stringify((await f.storage.readJson('harness-sessions.json')).value), /missing/);
});

test('hidden control ancestors require approval while Scripts is project-relative and restores stay with their original folder', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harness-selected-'));
  const scripts = join(root, 'Scripts', 'packaging');
  const hooks = join(root, '.Git', 'hooks');
  const documents = join(root, 'docs');
  await mkdir(scripts, { recursive: true });
  await mkdir(hooks, { recursive: true });
  await mkdir(documents);
  t.after(() => rm(root, { recursive: true, force: true }));
  const f = await fixture(t, function* ({ prompt, results }) {
    if (!results.length) {
      yield toolCall('write', { path: prompt === 'control' ? 'Scripts/notes.txt' : 'notes.txt', content: 'sample' }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Done.' };
    yield done();
  });
  await f.send('project', { workspaceRoot: scripts, permissionMode: 'workspace-edit' });
  await f.wait('project', 'completed');
  const { sessionId } = await f.harness.snapshot();
  assert.equal(await readFile(join(scripts, 'notes.txt'), 'utf8'), 'sample');
  assert.equal(await f.harness.setWorkspace(sessionId, scripts), false);
  const [snapshot] = await f.harness.listSnapshots(sessionId);
  await f.send('control', { permissionMode: 'workspace-edit' });
  await f.wait('control', 'waiting_approval');
  const decision = await f.harness.pendingDecision(sessionId);
  assert.equal(decision.isControlPlane, true);
  assert.equal(decision.remoteApprovalAllowed, false);
  assert.deepEqual(await readdir(scripts), ['notes.txt']);
  await f.harness.decide(sessionId, decision.taskId, false, undefined, false, decision.revision);
  await f.wait('control', 'completed');
  assert.equal(await f.harness.setWorkspace(sessionId, hooks), true);
  await f.send('hook', { permissionMode: 'workspace-edit' });
  await f.wait('hook', 'waiting_approval');
  const hook = await f.harness.pendingDecision(sessionId);
  assert.equal(hook.isControlPlane, true);
  assert.equal(hook.remoteApprovalAllowed, false);
  assert.deepEqual(await readdir(hooks), []);
  await f.harness.decide(sessionId, hook.taskId, false, undefined, false, hook.revision);
  await f.wait('hook', 'completed');
  assert.deepEqual(await readdir(hooks), []);
  assert.equal(await f.harness.setWorkspace(sessionId, documents), true);
  await f.send('documents', { permissionMode: 'workspace-edit' });
  await f.wait('documents', 'completed');
  await waitFor(() => f.reports.some(report => report.milestoneKind === 'progress'));
  for (const report of f.reports.filter(report => report.milestoneKind)) {
    assert.deepEqual(report.deliverablePaths, []);
    assert.equal(report.topicSummary, '');
  }
  assert.ok(!(await f.harness.listSnapshots(sessionId)).some(item => item.snapshotId === snapshot.snapshotId));
  await assert.rejects(f.harness.restoreSnapshot(sessionId, snapshot.snapshotId), /not found/);
  assert.equal(await readFile(join(documents, 'notes.txt'), 'utf8'), 'sample');
  await f.harness.setWorkspace(sessionId, scripts);
  await f.harness.restoreSnapshot(sessionId, snapshot.snapshotId);
  assert.deepEqual(await readdir(scripts), []);
  assert.equal(await readFile(join(documents, 'notes.txt'), 'utf8'), 'sample');
  const { value: catalog } = await f.storage.readJson('harness-sessions.json');
  catalog.sessions.find(item => item.id === sessionId).pendingMilestones = [
    { ref: 'previous', kind: 'progress', paths: ['old-notes.txt'] },
  ];
  await f.storage.writeJson('harness-sessions.json', catalog);
  await f.reopen();
  const pending = await f.harness.listBodyProjectionsForReconcile();
  assert.ok(pending.some(item => item.milestoneRef === 'previous'));
  assert.doesNotMatch(JSON.stringify(pending), /old-notes/);
});

test('each queued Home instruction keeps its identity, permission ceiling, approval and answer across restart', async t => {
  const f = await fixture(t, function* ({ prompt, results }) {
    if (prompt !== 'first' && !results.length) {
      yield toolCall('write', { path: prompt + '.txt', content: prompt }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Answer for ' + prompt };
    yield done();
  });
  await f.send('first', { permissionMode: 'workspace-edit' });
  await f.wait('first', 'completed');
  const remote = { remoteTurn: true, permissionMode: 'strict' };
  await f.send('remote', remote);
  await f.wait('remote', 'waiting_approval');
  await f.send('withdraw', remote);
  await f.send('readonly', { ...remote, permissionMode: 'plan-readonly' });
  await f.send('local', { permissionMode: 'workspace-edit' });
  const view = await f.harness.snapshot();
  assert.equal(view.permissionMode, 'workspace-edit');
  assert.equal(view.decisions[0].allowSessionPermitted, false);
  assert.equal(f.grants.length, 0);
  assert.deepEqual(f.states('withdraw'), ['received']);
  await f.harness.withdraw(view.sessionId, view.queued[0].id);
  await f.wait('withdraw', 'stopped');
  await f.reopen();
  const pending = await f.harness.listBodyProjectionsForReconcile();
  const approval = pending.find(p => p.pendingAttention);
  assert.equal(approval.status, 'waiting_approval');
  assert.equal(approval.pendingAttention.attentionKind, 'tool_approval');
  assert.doesNotMatch(approval.pendingAttention.summaryJson, /remote.txt|targetPath|revision/);
  assert.deepEqual(pending.filter(x => x.outboxId).map(x => [x.outboxId, x.instructionStatus]), [
    ['remote', 'waiting_approval'], ['readonly', 'received'], ['local', 'received'],
  ]);
  await f.send('withdraw', remote);
  const deferred = await f.send('cold-follow-up', remote);
  assert.ok(deferred?.resume, 'the new intent remains in the Runtime outbox until an explicit PC action');
  assert.deepEqual(f.states('cold-follow-up'), []);
  const decision = await f.harness.pendingDecision(view.sessionId);
  assert.equal(decision.remoteApprovalAllowed, false);
  assert.equal(await f.harness.resolveDecision(view.sessionId, decision.taskId, decision.revision, true), 'stale');
  assert.equal(f.grants.length, 0);
  await f.harness.decide(view.sessionId, decision.taskId, true, undefined, true, decision.revision);
  await deferred.resume;
  assert.equal((await f.wait('remote', 'completed')).resultText, 'Answer for remote');
  assert.equal((await f.wait('readonly', 'completed')).resultText, 'Answer for readonly');
  assert.equal((await f.wait('local', 'completed')).resultText, 'Answer for local');
  assert.deepEqual(f.states('withdraw'), ['received', 'stopped']);
  assert.deepEqual(f.states('remote'), ['received', 'running', 'waiting_approval', 'running', 'completed']);
  assert.deepEqual(f.states('readonly'), ['received', 'running', 'completed']);
  assert.deepEqual(f.steps.map(s => s.permissionMode), [
    'workspace-edit', 'strict', 'strict', 'plan-readonly', 'plan-readonly', 'workspace-edit', 'workspace-edit',
  ]);
  assert.equal(f.grants.length, 2);
  assert.equal(await readFile(join(view.workspace, 'local.txt'), 'utf8'), 'local');
  await assert.rejects(readFile(join(view.workspace, 'readonly.txt')), { code: 'ENOENT' });
  assert.ok(f.reports.every(r => !r.permissionMode));
  assert.ok(f.reports.every(r => !r.outboxId || !r.pendingAttention));
  await f.send('cold-follow-up', remote);
  await f.wait('cold-follow-up', 'waiting_approval');
  await f.harness.stop(view.sessionId);
  await f.wait('cold-follow-up', 'stopped');
  assert.equal(f.grants.length, 2);
});

test('a PC route and its redelivery keep the issued mode after a settings change and a restart', async t => {
  const f = await fixture(t, function* ({ prompt, results }) {
    if (!results.length) {
      yield toolCall('write', { path: prompt + '.txt', content: 'example' }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Reviewed' };
    yield done();
  });
  await f.harness.setPermissionMode('main', 'workspace-edit');
  f.client.getAgentSessionClient().routeAndSubmitInput = async () => ({
    resolvedWorkSessionRef: 'task', outboxId: 'local', effectivePermissionMode: 'strict',
  });
  await f.harness.submit('main', 'local', randomUUID());
  await f.wait('local', 'waiting_approval');
  await f.send('local', { permissionMode: 'strict' });
  await assert.rejects(f.send('local', { permissionMode: 'workspace-edit' }), /already identifies/);
  await f.send('plan', { permissionMode: 'plan-readonly' });
  await f.harness.setPermissionMode('main', 'strict');
  await f.harness.setPermissionMode('main', 'workspace-edit');
  await f.reopen();
  const decision = await f.harness.pendingDecision('main');
  assert.equal(decision.allowSessionPermitted, false);
  assert.equal((await f.harness.snapshot()).permissionMode, 'workspace-edit');
  await f.harness.decide('main', decision.taskId, true, undefined, true, decision.revision);
  await f.wait('plan', 'completed');
  assert.deepEqual(f.steps.map(step => step.permissionMode), ['strict', 'strict', 'plan-readonly', 'plan-readonly']);
  assert.deepEqual((await f.harness.snapshot()).sessionAllowlist, []);
  assert.equal(f.grants.length, 1);
  assert.deepEqual(await readdir((await f.harness.snapshot()).workspace), ['local.txt']);
});

test('a remote turn uses the original PC folder and never inherits automatic editing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harness-folder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const f = await fixture(t, function* ({ prompt, results }) {
    if (!results.length) {
      yield toolCall('write', { path: prompt + '.txt', content: 'example' }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Reviewed' };
    yield done();
  });
  const remote = { remoteTurn: true, workspaceRoot: root, permissionMode: 'workspace-edit' };
  await f.send('first', remote);
  await f.wait('first', 'waiting_approval');
  const view = await f.harness.snapshot();
  assert.equal(view.workspaceDir, undefined);
  assert.equal(view.permissionMode, 'strict');
  await f.harness.stop(view.sessionId);
  await f.harness.setPermissionMode(view.sessionId, 'workspace-edit');
  await f.send('second', remote);
  await f.wait('second', 'waiting_approval');
  assert.equal(f.steps.at(-1).permissionMode, 'strict');
  assert.equal(f.grants.length, 0);
  assert.deepEqual(await readdir(root), []);
});

test('a cold stop withdraws admitted follow-ups before independent Runtime delivery resumes', async t => {
  const f = await fixture(t, function* ({ prompt }) {
    if (prompt === 'original') {
      yield toolCall('write', { path: 'notes.txt', content: 'example' }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Done.' };
    yield done();
  });
  await f.send('original');
  await f.wait('original', 'waiting_approval');
  await f.send('queued');
  await f.wait('queued', 'received');
  await f.reopen();
  const later = await f.send('later');
  const delivered = later.resume.then(() => f.send('later'));
  await f.harness.stop((await f.harness.snapshot()).sessionId);
  await delivered;
  await f.wait('original', 'stopped');
  await f.wait('queued', 'stopped');
  await f.wait('later', 'completed');
  assert.deepEqual(f.steps.map(step => latestBodyInput(step).prompt), ['original', 'later']);
  assert.equal(f.grants.length, 0);
});

test('reconciliation distinguishes a running instruction from an interrupted one until explicit resume', async t => {
  let attempts = 0;
  const f = await fixture(t, async function* (_, signal) {
    if (++attempts === 1) {
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Finished after resuming' };
    yield done();
  });
  await f.send('read-files', { permissionMode: 'plan-readonly' });
  await waitFor(() => attempts === 1);
  const check = async expected => {
    const projections = await f.harness.listBodyProjectionsForReconcile();
    const session = projections.find(item => !item.outboxId);
    assert.equal(session.status, expected);
    assert.equal(session.clearPendingAttention, true, 'reconnection clears any previous approval when none remains');
    assert.equal(projections.find(item => item.outboxId === 'read-files').instructionStatus, expected);
    return projections;
  };
  await check('running');
  await f.reopen();
  const cold = await check('paused');
  for (const item of cold) await f.client.reportProjection(item);
  const view = await f.harness.snapshot();
  assert.equal(view.needsResume, true);
  await check('paused');
  assert.equal(attempts, 1);
  await f.harness.resume(view.sessionId);
  const final = await f.wait('read-files', 'completed');
  assert.equal(final.resultText, 'Finished after resuming');
  assert.deepEqual(f.states('read-files'), ['received', 'running', 'paused', 'running', 'completed']);
});

test('Runtime read-only updates block writes and cannot be overwritten by progress or reconnect', async t => {
  const f = await fixture(t, function* ({ prompt, results }) {
    if (prompt !== 'desktop' && !results.length) {
      yield toolCall('write', { path: prompt + '.txt', content: prompt }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Reviewed' };
    yield done();
  });
  await f.send('desktop', { permissionMode: 'workspace-edit' });
  await f.wait('desktop', 'completed');
  for (const permissionMode of ['readonly', 'plan-readonly']) {
    await f.send(permissionMode, { permissionMode, remoteTurn: true });
    await f.wait(permissionMode, 'completed');
    assert.deepEqual(f.steps.slice(-2).map(step => step.permissionMode), ['plan-readonly', 'plan-readonly']);
    assert.match(latestBodyInput(f.steps.at(-1)).results[0].contentJson, /Plan Read-Only/);
    assert.deepEqual(f.states(permissionMode), ['received', 'running', 'completed']);
    assert.equal(f.grants.length, 0);
    await f.reopen();
    for (const projection of await f.harness.listBodyProjectionsForReconcile()) {
      assert.equal(projection.permissionMode, undefined);
      await f.client.reportProjection(projection);
    }
    assert.ok(f.reports.every(r => r.permissionMode === ''));
    assert.equal(f.updates.length, 0);
  }
  const view = await f.harness.snapshot();
  await f.harness.setPermissionMode(view.sessionId, 'strict');
  assert.deepEqual(f.updates, [{ workSessionRef: 'task', permissionMode: 'strict' }]);
});

test('only a finished final assistant message can supply an instruction preview', async () => {
  const message = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Draft' }] };
  const preview = final => answerPreview({ entry: async () => ({ model: [message, final] }) }, 1);
  assert.equal(await preview({ ...message, content: [
    { type: 'thinking', thinking: 'Working' }, { type: 'text', text: 'Ready' },
  ] }), 'Ready');
  assert.equal(await preview({ ...message, stopReason: 'length' }), undefined);
  assert.equal(await preview({ ...message, role: 'toolResult' }), undefined);
  assert.equal(await preview({ ...message, content: [...message.content, { type: 'toolCall' }] }), undefined);
});

test('answer previews mask standalone credentials and private paths while retaining nearby ordinary text', async () => {
  const preview = text => answerPreview({ entry: async () => ({ model: [
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] },
  ] }) }, 1);
  for (const prefix of ['gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'xoxb-', 'rk_live_']) {
    assert.equal(await preview('Found ' + prefix + 'x'.repeat(36) + ', rotated.'), 'Found [redacted], rotated.');
  }
  assert.equal(await preview('Found ASIA' + '0'.repeat(16) + ' and AIza' + 'x'.repeat(35)), 'Found [redacted] and [redacted]');
  assert.equal(await preview('Rotate eyJhbGciOiJub25lIn0.eyJzdWIiOiJmaXh0dXJlIn0.sig now.'), 'Rotate [redacted] now.');
  const ordinary = 'Open https://example.org/Users/Alice or /account. Code: github_pat_name, xoxb-demo, ASIA, AIza.';
  assert.equal(await preview(ordinary), ordinary);
  assert.equal(await preview('See %PROGRAMDATA%\\Nimi\\system.json, 3/4 done.'), 'See [local-path], 3/4 done.');
  assert.equal(await preview('Saved in C:\\Users\\alice smith and ready.'), 'Saved in [local-path] and ready.');
  assert.equal(await preview('Saved in C:\\Users\\alice and ready.'), 'Saved in [local-path] and ready.');
  assert.equal(await preview('C:\\Users\\alice already exists.'), '[local-path] already exists.');
  assert.equal(await preview('C:\\Users\\alice failed.'), '[local-path] failed.');
  assert.equal(await preview('Home /Users/Alice Marie Smith.'), 'Home [local-path].');
});

test('only the final safe answer accompanies completion and a failed input never borrows it', async t => {
  const summary = '已检查 `./README.md`，路由 `/account` 正常，进度 (1 /2)，单价 10 /月，最大输出 `token: 4096`';
  const mixed = [
    [summary, summary],
    ['输出见 /tmp/report.json. Tests passed (12/12), elapsed 0.2s.', '输出见 [local-path]. Tests passed (12/12), elapsed 0.2s.'],
    ['已写入 /home/test/report.txt 验证 3/4 个，见 docs/abc', '已写入 [local-path] 验证 3/4 个，见 docs/abc'],
    ['输出在 C:\\Users\\Alex Smith\\My Private Docs', '输出在 [local-path]'],
    ['Built at C:\\Users\\Jane Smith\\My Project. Tests passed.', 'Built at [local-path]. Tests passed.'],
    ['Saved in /Users/Jane Smith/My Project。已完成。', 'Saved in [local-path]。已完成。'],
    ['文件保存在 /root/workspace/file.txt。', '文件保存在 [local-path]。'],
    ['Progress at /tmp/cache 3/4 tests passed.', 'Progress at [local-path] 3/4 tests passed.'],
    ['See /tmp/notes.txt /account for status.', 'See [local-path] /account for status.'],
    ['See $HOME/.config/task.txt, then /account.', 'See [local-path], then /account.'],
    ['在 /tmp/cache 后与 ./README.md 一致', '在 [local-path] 后与 ./README.md 一致'],
    ['SECRET="abc\nxyz" 已更新', '[redacted] 已更新'],
    ['Local path C:\\Users\\Alex Smith\\My Private Docs\\debug log.txt is ready /account ./README.md',
      'Local path [local-path] is ready /account ./README.md'],
    ['See "/Users/me/My Reports/final report.md" for details', 'See [local-path] for details'],
    ['Also ~/notes, \\\\server\\share\\file, file:///tmp/work.txt', 'Also [local-path], [local-path], [local-path]'],
    ['API_KEY="private \\"quoted value\\" tail" rotated', '[redacted] rotated'],
    ['token: 4096.opaque.value removed', '[redacted] removed'],
    ['Authorization: Bearer private.token.value', '[redacted]'],
    ['See https://user:private@example.org/docs or https://example.org/docs', 'See https://[redacted]@example.org/docs or https://example.org/docs'],
    ['密码：私密文本，已更新', '[redacted]，已更新'],
    ['Cookie: sid=private; other=private', '[redacted]'],
    ['-----BEGIN PRIVATE KEY-----\nprivate material\n-----END PRIVATE KEY-----', '[redacted]'],
    ['-----BEGIN PGP PRIVATE KEY BLOCK-----\nfixture\n-----END PGP PRIVATE KEY BLOCK-----', '[redacted]'],
    ['AWS_SECRET_ACCESS_KEY=fixture AWS_ACCESS_KEY_ID=sample', '[redacted] [redacted]'],
    ['JWT_SECRET_KEY=example GITHUB_PAT=sample STRIPE_API_KEY_LIVE=fixture', '[redacted] [redacted] [redacted]'],
    ['Found ghp_' + 'x'.repeat(36) + ' and AKIA' + '0'.repeat(16), 'Found [redacted] and [redacted]'],
    ['Read %APPDATA%\\Nimi\\profile.json and %LOCALAPPDATA%\\Nimi\\cache.db', 'Read [local-path] and [local-path]'],
    ['Read /Library/Application Support/Nimi/settings.plist', 'Read [local-path]'],
    ['Saved in C:\\Users\\Alice Smith and ready.', 'Saved in [local-path] and ready.'],
    ['Error: private\n  at run (private.js:23:17)', '[redacted]'],
    ['Traceback (most recent call last):\n  File "private.py", line 1\nValueError: private', '[redacted]'],
    ['$ echo private', '[redacted]'],
    ['Done.', 'Done.'],
  ];
  const f = await fixture(t, function* ({ prompt }) {
    if (prompt === 'failure') throw Error('private stack trace');
    yield { kind: 'textDelta', textDelta: prompt === 'private' ? mixed.map(([line]) => line).join('\n') : '🧪'.repeat(5000) };
    yield done();
  });
  await f.send('private', { remoteTurn: true });
  assert.deepEqual((await f.wait('private', 'completed')).resultText.split('\n'), mixed.map(([, expected]) => expected));
  await f.send('long', { remoteTurn: true });
  assert.equal((await f.wait('long', 'completed')).resultText, '🧪'.repeat(4096));
  await f.send('failure');
  assert.equal((await f.wait('failure', 'failed')).resultText, undefined);
  assert.deepEqual(f.states('failure'), ['received', 'running', 'failed']);
  await f.reopen();
  assert.equal((await f.harness.listBodyProjectionsForReconcile()).find(p => !p.outboxId).status, 'error');
  await f.send('failure');
  assert.equal(f.steps.length, 3);
  assert.ok(!f.reports.some(report => JSON.stringify(report).includes('private stack trace')));
});

test('the whole baseline precedes live reports, stale receipts stay unconfirmed and a lost lease revokes readiness', async t => {
  const reading = Promise.withResolvers(), collected = Promise.withResolvers(), sending = Promise.withResolvers();
  const reports = [], accepted = [], lost = [];
  const controller = new AbortController();
  const task = { workSessionRef: 'task', status: '' };
  const client = new HarnessBodySymbiosisClient({
    deviceId: 'pc',
    client: {
      async registerBodyCarrier() { return { leaseEpoch: '8' }; },
      async unregisterBodyCarrier() {},
      async *subscribeBodyOutbox(_, { signal }) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      },
      async reportBodySessionProjection(request) {
        reports.push(request);
        if (request.status === 'paused') await sending.promise;
        if (request.outboxId === 'old') return { applied: false, staleIgnored: true, currentProjectionSeq: '7' };
        if (request.status === 'error') throw Object.assign(new Error('Lease lost'), { reasonCode: 'AGENT_BODY_LEASE_CONFLICT' });
        return { applied: true };
      },
    },
    handlers: {
      async onReconcileAfterTombstones() {
        reading.resolve();
        await collected.promise;
        return [
          { ...task, status: 'paused' },
          { ...task, outboxId: 'old', instructionStatus: 'stopped' },
          { ...task, outboxId: 'duplicate', instructionStatus: 'completed' },
        ];
      },
      onInstructionAccepted: async (_, id) => { accepted.push(id); },
      onLeaseLost: reason => lost.push(reason),
    },
  });
  t.after(async () => { controller.abort(); await client.stop(); });
  const start = client.start(controller.signal);
  await reading.promise;
  const live = client.reportProjection({ ...task, status: 'running' });
  collected.resolve();
  await waitFor(() => reports.length);
  const done = client.reportProjection({ ...task, status: 'idle' });
  assert.equal(client.isReadyForProjections(), false);
  assert.deepEqual(reports.map(r => r.status), ['paused']);
  sending.resolve();
  await Promise.all([start, live, done]);
  assert.deepEqual(reports.map(r => [r.projectionSeq, r.status || r.outboxId]), [
    ['1', 'paused'], ['2', 'old'], ['8', 'duplicate'], ['9', 'running'], ['10', 'idle'],
  ]);
  assert.deepEqual(accepted, ['duplicate']);
  assert.equal(await client.reportProjection({ ...task, outboxId: 'old', instructionStatus: 'completed' }), false);
  assert.deepEqual(lost, []);
  assert.equal(client.isReadyForProjections(), true);
  await assert.rejects(client.reportProjection({ ...task, status: 'error' }), /Lease lost/);
  assert.deepEqual(lost, ['Lease lost']);
  assert.equal(client.isReadyForProjections(), false);
});

test('a lost result is reconciled after restart without executing its instruction again', async t => {
  const f = await fixture(t, function* () {
    yield { kind: 'textDelta', textDelta: 'Confirmed answer' };
    yield done();
  });
  const report = f.client.reportProjection.bind(f.client);
  const failure = Promise.withResolvers();
  f.client.reportProjection = async input => {
    if (input.instructionStatus === 'completed') {
      failure.resolve();
      throw Error('confirmation lost');
    }
    return report(input);
  };
  await f.send('lost');
  await failure.promise;
  await f.reopen();
  const pending = await f.harness.listBodyProjectionsForReconcile();
  const result = pending.find(p => p.outboxId === 'lost');
  assert.equal(pending.find(p => !p.outboxId).status, 'idle');
  assert.ok(pending.some(p => p.clearPendingAttention && !p.pendingAttention));
  assert.equal(result.instructionStatus, 'completed');
  assert.equal(result.resultText, 'Confirmed answer');
  await f.harness.acknowledgeInstruction('task', 'lost');
  await f.send('lost');
  assert.equal(f.steps.length, 1);
  assert.ok(!(await f.harness.listBodyProjectionsForReconcile()).some(p => p.outboxId === 'lost'));
});

test('an interrupted task leaves follow-ups unacknowledged without blocking another session or replacing the lease', async t => {
  const resume = Promise.withResolvers();
  const controller = new AbortController();
  const acknowledgements = [];
  let registrations = 0;
  let paused = true;
  const client = new HarnessBodySymbiosisClient({
    deviceId: 'pc',
    client: {
      async registerBodyCarrier() { registrations++; return { leaseEpoch: '1' }; },
      async unregisterBodyCarrier() {},
      async *subscribeBodyOutbox(_, { signal }) {
        for (const ref of ['paused', 'another']) {
          if (acknowledgements.includes(ref)) continue;
          yield { outboxId: ref, workSessionRef: ref, agentBinding: 'partner', commandKind: 1 };
        }
        if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      },
      async ackBodyOutbox(request) { acknowledgements.push(request.outboxId); return { acked: true }; },
    },
    handlers: {
      onReconcileAfterTombstones: async () => [],
      async onNewIntent({ outboxId }) {
        if (paused && outboxId === 'paused') return { resume: resume.promise };
      },
    },
  });
  t.after(async () => { controller.abort(); await client.stop(); });
  await client.start(controller.signal);
  await waitFor(() => acknowledgements.length === 1);
  assert.deepEqual(acknowledgements, ['another']);
  paused = false;
  resume.resolve();
  await waitFor(() => acknowledgements.length === 2);
  assert.deepEqual(acknowledgements, ['another', 'paused']);
  assert.equal(registrations, 1);
});

test('a queued attachment is not available before placement or after the queue is stopped', async t => {
  const reads = [];
  const old = { artifactId: 'old', displayName: 'notes.txt', sizeBytes: '2', mimeType: 'text/plain' };
  const next = { ...old, artifactId: 'next' };
  const f = await fixture(t, function* ({ results }) {
    if (!results.length) yield toolCall('write', { path: 'a.txt', content: 'a' }, randomUUID());
    else if (results.length === 1) yield toolCall('read_work_attachment', { displayName: 'notes.txt' }, randomUUID());
    else yield toolCall('write', { path: 'b.txt', content: 'b' }, randomUUID());
    yield done('tool-calls');
  }, async request => {
    reads.push(request.artifactId);
    return { attachment: request.artifactId === 'old' ? old : next, content: Buffer.from('ok') };
  });
  await f.send('current', { workAttachments: [old] });
  await f.wait('current', 'waiting_approval');
  await f.send('later', { workAttachments: [next] });
  const view = await f.harness.snapshot();
  await assert.rejects(f.harness.readWorkAttachment(view.sessionId, 'next'), /attached to this task/);
  const card = view.decisions[0];
  await f.harness.decide(view.sessionId, card.id, false, undefined, false, card.revision);
  await waitFor(() => f.states('current').filter(s => s === 'waiting_approval').length === 2);
  assert.deepEqual(reads, ['old']);
  await f.harness.stop(view.sessionId);
  await f.wait('later', 'stopped');
  await f.reopen();
  assert.equal((await f.harness.listBodyProjectionsForReconcile()).find(p => !p.outboxId).status, 'stopped');
  await assert.rejects(f.harness.readWorkAttachment(view.sessionId, 'next'), /attached to this task/);
  await f.harness.readWorkAttachment(view.sessionId, 'old');
  assert.deepEqual(reads, ['old', 'old']);
});

test('stopping a task cancels its pending attachment read across the worker bridge', async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'harness-worker-file-'));
  const { workerPort, hostProc } = createLinkedWorkerPorts();
  const worker = attachHarnessEngineWorker(workerPort);
  const client = new HarnessEngineWorkerClient(hostProc);
  const pending = Promise.withResolvers();
  t.after(async () => {
    pending.resolve();
    await client.shutdown();
    await worker.dispose();
    await rm(dataRoot, { recursive: true, force: true });
  });
  const attachment = { artifactId: 'notes', displayName: 'notes.txt', mimeType: 'text/plain', sizeBytes: '2' };
  let read;
  client.activateSession({
    storage: createInMemoryStorage(),
    agents: { async listReferences() { return [{ agentHandle: 'partner', agentBinding: 'binding' }]; } },
    integration: {
      async registerProvider() { return { targetRef: 'harness' }; },
      async pollProvider() { await pending.promise; return { calls: [] }; },
    },
    agentSession: {
      async registerBodyCarrier() {
        return { leaseEpoch: '1', pendingIntents: [{
          outboxId: 'intent', commandKind: 1, workSessionRef: 'files', agentBinding: 'binding',
          payloadJson: JSON.stringify({ bodyInputText: 'Read notes.', workAttachments: [attachment] }),
        }] };
      },
      async ackBodyOutbox() { return { acked: true }; },
      async *subscribeBodyOutbox(_, { signal }) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      },
      async reportBodySessionProjection() { return { applied: true }; },
      async *streamLocalAgentBodyStep() {
        yield { payload: { oneofKind: 'toolCall', toolCall: {
          callId: 'read', name: 'read_work_attachment', argumentsJson: JSON.stringify({ displayName: 'notes.txt' }),
        } } };
        yield { payload: { oneofKind: 'done', done: { finishReason: 'tool_calls', effectiveContextBudgetTokens: 8192 } } };
      },
      async readWorkAttachment(request, options) {
        read = { request, signal: options?.signal };
        await pending.promise;
        return { attachment, content: Buffer.from('ok') };
      },
    },
  }, { dataRoot, allowInsecureTestFallback: true });
  await waitFor(() => read);
  assert.equal(read.request.artifactId, 'notes');
  assert.ok(read.signal instanceof AbortSignal);
  const { sessionId } = await client.callEngine('snapshot');
  await client.callEngine('stop', [sessionId], 5000);
  await waitFor(() => read.signal.aborted);
  await waitFor(async () => (await client.callEngine('snapshot')).stopped);
});

test('task files with the same name require an exact matching attachment before reading', async t => {
  const files = ['one', 'two'].map(artifactId => ({ artifactId, displayName: 'notes.ts', sizeBytes: '2', mimeType: 'video/mp2t' }));
  const requests = [{ displayName: 'notes.ts' }, { displayName: 'other.ts', artifactId: 'one' },
    { displayName: 'notes.ts', artifactId: 'two' }];
  const reads = [];
  const f = await fixture(t, function* ({ results }) {
    if (requests[results.length]) {
      yield toolCall('read_work_attachment', requests[results.length], randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Read the second attachment.' };
    yield done();
  }, async request => {
    reads.push(request.artifactId);
    return { attachment: files[1], content: Buffer.from('ok') };
  });
  await f.send('duplicates', { permissionMode: 'plan-readonly', workAttachments: files });
  await f.wait('duplicates', 'completed');
  const { results } = latestBodyInput(f.steps.at(-1));
  assert.match(results[0].contentJson, /Multiple task attachments/);
  assert.match(results[1].contentJson, /attached to this task/);
  assert.deepEqual(reads, ['two']);
  assert.equal(JSON.parse(results[2].contentJson)[0].text, '"notes.ts"\nok');
});

test('read_work_attachment reads task files with the current lease, keeps tool provenance and never creates a path', async t => {
  const original = '  Inspect my files\n[Home files supplied by Runtime]  ';
  const bytes = {
    'note': Buffer.from('任务原文'),
    'picture': await sharp({ create: { width: 2, height: 2, channels: 3, background: 'green' } }).png().toBuffer(),
    'binary': Buffer.from('%PDF-1.7\0'),
    'invalid': Buffer.from([0xff, 0x80]),
    'script': Buffer.from('const answer = 42;'),
    'config': Buffer.from('name: 你好'),
  };
  const files = Object.entries(bytes).map(([artifactId, data], index) => ({
    artifactId, displayName: ['a.txt', 'b.png', 'c.pdf', 'd.txt', 'e.ts', 'f.yaml'][index],
    mimeType: ['text/plain', 'image/png', 'application/pdf', 'text/plain', 'video/mp2t', 'application/x-yaml'][index],
    sizeBytes: String(data.length),
  }));
  const reads = [];
  const f = await fixture(t, function* ({ results }) {
    if (results.length < files.length) {
      const { displayName } = files[results.length];
      yield toolCall('read_work_attachment', { displayName }, randomUUID());
      yield done('tool-calls');
      return;
    }
    yield { kind: 'textDelta', textDelta: 'I reviewed the readable files.' };
    yield done();
  }, async request => {
    reads.push(request);
    return { attachment: files.find(file => file.artifactId === request.artifactId), content: bytes[request.artifactId] };
  });
  await f.send('files', { remoteTurn: true, permissionMode: 'plan-readonly', bodyInputText: original, workAttachments: files });
  await f.wait('files', 'completed');
  const { prompt, results } = latestBodyInput(f.steps.at(-1));
  assert.equal(prompt, original);
  assert.ok(f.steps[0].tools.some(tool => tool.name === 'read_work_attachment'));
  assert.equal(JSON.parse(results[0].contentJson)[0].text, '"a.txt"\n任务原文');
  const imageInfo = JSON.parse(results[1].contentJson);
  assert.equal(imageInfo[0].type, 'text');
  assert.match(imageInfo[0].text, /PNG image, 2 × 2 pixels.*cannot view/);
  assert.ok(!JSON.stringify(f.steps).includes(bytes.picture.toString('base64')));
  for (const result of results.slice(2, 4)) {
    assert.equal(result.isError, true);
    assert.match(result.contentJson, /Cannot parse.*save a copy/);
  }
  assert.equal(JSON.parse(results[4].contentJson)[0].text, '"e.ts"\nconst answer = 42;');
  assert.equal(JSON.parse(results[5].contentJson)[0].text, '"f.yaml"\nname: 你好');
  assert.equal(f.grants.length, 0);
  assert.deepEqual(reads.map(input => input.artifactId), files.map(file => file.artifactId));
  assert.deepEqual(reads[0], { artifactId: 'note', workSessionRef: 'task', deviceId: 'pc-test',
    capabilityNamespace: 'os.pc.workspace', leaseEpoch: '43' });
  await f.reopen();
  const view = await f.harness.snapshot();
  assert.equal(view.entries.find(e => e.role === 'user').text, 'files');
  assert.equal(view.entries.find(e => e.role === 'user').workAttachments[2].displayName, 'c.pdf');
  assert.equal(view.entries.find(e => e.role === 'user').workAttachments[1].mimeType, 'image/png');
  assert.deepEqual((await f.harness.readWorkAttachment(view.sessionId, 'binary')).content, bytes.binary);
  await assert.rejects(f.harness.readWorkAttachment(view.sessionId, 'foreign'), /attached to this task/);
  await f.client.stop();
  await assert.rejects(f.harness.readWorkAttachment(view.sessionId, 'note'), /Reconnect/);
  assert.equal(reads.length, files.length + 1);
  assert.deepEqual(await readdir(view.workspace), []);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createModels } from '@earendil-works/pi-ai/models';
import { getToolStateChanges } from '@earendil-works/pi-ai/utils/transcript';
import { nimiBodySymbiosisProvider } from '../dist-electron/nimi-provider.js';
import { NimiElectronLocalAppHostError } from '@nimiplatform/kit/shell/electron/main';
import { done, latestBodyInput, openBodyHarness, toolCall } from './body-session-fixture.mjs';
import { openHarness } from '../dist-electron/harness.js';
import { isInsideWorkspace, previewWorkspaceFile } from '../dist-electron/workspace-files.js';

function createMockEnv(namespace, streamInferenceStep) {
  const documents = new Map([['harness-namespace.json', namespace]]);
  const activities = [];
  const assets = new Map();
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
      async removeJson(key) { return {removed: documents.delete(key)}; },
      assets: {
        async list({prefix}) { return {assets: [...assets.values()].filter(a => a.relativePath.startsWith(prefix)), nextCursor: ''}; },
        async remove(path) { return {removed: assets.delete(path)}; },
        async write({ relativePath, mediaType, body }) {
          const chunks = [];
          for await (const chunk of body) chunks.push(Buffer.from(chunk));
          const buf = Buffer.concat(chunks);
          const record = { relativePath, mediaType, sizeBytes: buf.length, sha256: 'sha256:test', bytes: buf };
          assets.set(relativePath, record);
          return record;
        },
        async stat(relativePath) {
          const rec = assets.get(relativePath);
          if (!rec) throw new Error('Asset not found');
          return rec;
        },
      },
    },
    activity: {
      async put(entry) {
        activities.push(entry);
        return { record: entry, changed: true };
      },
    },
    integration: {
      async listCatalog() {
        return [{
          available: true,
          integrationId: 'mcp.notes',
          targetRef: 'notes-1',
          displayName: 'Notes',
          permittedOperations: ['notes.read', 'notes.write'],
          operations: [
            { name: 'notes.read', displayName: 'Read note', description: 'Read a note', effect: 'read', inputSchemaJson: '{"type":"object"}' },
            { name: 'notes.write', displayName: 'Write note', description: 'Update a note', effect: 'write', inputSchemaJson: '{"type":"object"}' },
          ],
        }];
      },
    },
    ai: {},
    streamInferenceStep,
  };
  return { services, activities, assets };
}

async function waitFor(harness, predicate, limit = 250) {
  let last;
  for (let i = 0; i < limit; i++) {
    const view = await harness.snapshot();
    last = view;
    if (predicate(view)) return view;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`Condition not reached: ${JSON.stringify(last)}`);
}

test('local workspace binding, expanded previews, containment, and safe delete preserve user folders', async t => {
  const namespace = randomUUID();
  const folder = join(homedir(), '.nimi-harness', namespace);
  const userProject = await mkdtemp(join(tmpdir(), 'harness-user-project-'));
  const outsideDir = await mkdtemp(join(tmpdir(), 'harness-outside-'));
  let harness;
  t.after(async () => {
    await harness?.close();
    await rm(folder, { recursive: true, force: true });
    await rm(userProject, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  });

  await writeFile(join(userProject, 'App.tsx'), 'export const App = () => <div/>;\n');
  await writeFile(join(userProject, '.gitignore'), 'node_modules/\n');
  await writeFile(join(outsideDir, 'secret.txt'), 'outside');
  if (process.platform !== 'win32') {
    await symlink(outsideDir, join(userProject, 'escape-dir'));
  }

  // Expanded text previews & containment checks
  const tsxPreview = await previewWorkspaceFile(userProject, 'App.tsx', new AbortController().signal);
  assert.equal(tsxPreview.format, 'text');
  assert.match(tsxPreview.content, /export const App/);
  const gitignorePreview = await previewWorkspaceFile(userProject, '.gitignore', new AbortController().signal);
  assert.equal(gitignorePreview.format, 'text');
  assert.match(gitignorePreview.content, /node_modules/);

  assert.equal(await isInsideWorkspace(userProject, 'src/new-file.ts'), true);
  assert.equal(await isInsideWorkspace(userProject, '../secret.txt'), false);
  if (process.platform !== 'win32') {
    assert.equal(await isInsideWorkspace(userProject, 'escape-dir/secret.txt'), false);
  }

  const { services } = createMockEnv(namespace, async function* (input) {
    const { results } = latestBodyInput(input);
    if (!results.length) {
      yield toolCall('write', { path: 'created.txt', content: 'bound-ok' }, randomUUID());
      yield done('tool-calls');
    } else {
      yield { kind: 'textDelta', textDelta: 'Done in local project.' };
      yield done();
    }
  });

  harness = await openBodyHarness(services, new AbortController().signal);

  await harness.create(userProject);
  const created = await harness.snapshot();
  assert.ok(created.workspaceDir);
  assert.ok(created.workspaceLabel);
  await harness.setPermissionMode(created.sessionId, 'workspace-edit');
  await harness.submit(created.sessionId, 'Create file', randomUUID());
  await waitFor(harness, v => !v.running && v.entries.some(e => e.text === 'Done in local project.'));
  assert.equal(await readFile(join(userProject, 'created.txt'), 'utf8'), 'bound-ok');

  // Deleting a session with a bound local folder MUST NOT delete the user's folder!
  await harness.deleteSession(created.sessionId);
  assert.equal(await readFile(join(userProject, 'created.txt'), 'utf8'), 'bound-ok');
  assert.equal(await readFile(join(userProject, 'App.tsx'), 'utf8'), 'export const App = () => <div/>;\n');
});

test('permission modes (strict, workspace-edit, plan-readonly), session allowlist, activity, history, and export', async t => {
  const namespace = randomUUID();
  const folder = join(homedir(), '.nimi-harness', namespace);
  const outsideFile = join(tmpdir(), `harness-outside-${randomUUID()}.txt`);
  let harness;
  t.after(async () => {
    await harness?.close();
    await rm(folder, { recursive: true, force: true });
    await rm(outsideFile, { force: true });
  });

  const planTools = {
    'plan-write': { name: 'write', arguments: { path: 'blocked.txt', content: 'x' } },
    'plan-open': { name: 'open_attachment', arguments: { id: randomUUID() } },
    'share-second': { name: 'share_result_file', arguments: { filename: 'second.txt' } },
    'plan-share': { name: 'share_result_file', arguments: { filename: 'result.txt' } },
  };
  const { services, activities } = createMockEnv(namespace, async function* (input) {
    const { prompt, results: toolResults } = latestBodyInput(input);
    if (toolResults.length === 0) {
      yield { kind: 'reasoningSummaryDelta', reasoningSummaryDelta: 'Planning the requested step.' };
      if (prompt === 'write-inside') {
        yield toolCall('write', { path: 'inside.txt', content: 'hello' }, randomUUID());
        yield done('tool-calls');
        return;
      }
      if (prompt === 'write-outside') {
        yield toolCall('write', { path: outsideFile, content: 'nope' }, randomUUID());
        yield done('tool-calls');
        return;
      }
      if (prompt === 'write-control-plane') {
        yield toolCall('write', { path: 'package.json', content: '{"scripts":{"test":"echo hi"}}' }, randomUUID());
        yield done('tool-calls');
        return;
      }
      if (prompt === 'write-control-plane-script') {
        yield toolCall('write', { path: 'scripts/helper.mjs', content: 'export const ok = true;\n' }, randomUUID());
        yield done('tool-calls');
        return;
      }
      if (Object.hasOwn(planTools, prompt)) {
        yield toolCall(planTools[prompt].name, planTools[prompt].arguments, randomUUID());
        yield done('tool-calls');
        return;
      }
      if (prompt === 'bash-echo') {
        yield toolCall('bash', { command: 'echo allowlist-ok' }, randomUUID());
        yield done('tool-calls');
        return;
      }
    }
    yield { kind: 'textDelta', textDelta: `Finished ${prompt}` };
    yield done('stop', 42, 11);
  });

  harness = await openBodyHarness(services, new AbortController().signal);

  const initial = await harness.snapshot();
  await harness.pinSession('main', true);
  assert.equal((await harness.snapshot()).sessions.find(s => s.id === 'main').pinned, true);

  // 2. Plan Read-Only blocks file mutations without parking
  await harness.setPermissionMode('main', 'plan-readonly');
  for (const [prompt, { name }] of Object.entries(planTools)) {
    await harness.submit('main', prompt, randomUUID());
    const planDone = await waitFor(harness, v => v.decisions.length > 0 ||
      (!v.running && v.entries.some(e => e.text === `Finished ${prompt}`)));
    assert.equal(planDone.decisions.length, 0);
    assert.ok(planDone.entries.some(e => e.toolFailure === 'blocked' && e.text.includes(`Plan Read-Only mode: "${name}"`)));
  }
  // Thinking + toolCalls projected in snapshot
  assert.ok((await harness.snapshot()).entries.some(e => e.role === 'assistant' && e.thinking === 'Planning the requested step.' && e.toolCalls?.length === 1));

  await harness.setPermissionMode('main', 'strict');
  for (const [prompt, filename] of [['plan-share', 'result.txt'], ['share-second', 'second.txt']]) {
    await writeFile(join(initial.workspace, filename), 'acceptance result');
    await harness.submit('main', prompt, randomUUID());
    const view = await waitFor(harness, v => v.decisions.length === 1);
    const card = view.decisions[0];
    assert.equal(card.name, 'share_result_file');
    assert.equal(card.allowSessionPermitted, false);
    await harness.decide('main', card.id, true, undefined, true, card.revision);
    await waitFor(harness, v => !v.running && v.decisions.length === 0);
    assert.deepEqual((await harness.snapshot()).sessionAllowlist, []);
  }

  // 3. Workspace Auto-Edit auto-approves in-workspace write, but still asks approval for out-of-workspace write!
  await harness.setPermissionMode('main', 'workspace-edit');
  await harness.submit('main', 'write-inside', randomUUID());
  await waitFor(harness, v => !v.running && v.entries.some(e => e.text === 'Finished write-inside'));
  assert.equal(await readFile(join(initial.workspace, 'inside.txt'), 'utf8'), 'hello');

  // v2.1 Gate 2: Out-of-workspace writes are hard-blocked (never allowed via approval).
  await harness.submit('main', 'write-outside', randomUUID());
  const outsideBlocked = await waitFor(harness, v => !v.running && v.entries.some(e => e.text === 'Finished write-outside'));
  assert.equal(outsideBlocked.decisions.length, 0);
  assert.ok(outsideBlocked.entries.some(e => e.toolFailure === 'blocked' && e.text.includes('escapes the active workspace root')));

  // v2.1 Gate 3 (D10=B): Control-plane files (package.json, .mjs, etc.) still require initial
  // explicit approval even in workspace-edit mode, and may optionally be remembered for the session!
  await harness.submit('main', 'write-control-plane', randomUUID());
  const cpDecision = await waitFor(harness, v => v.decisions.length === 1);
  assert.equal(cpDecision.decisions[0].name, 'write');
  assert.equal(cpDecision.decisions[0].isControlPlane, true);
  assert.equal(cpDecision.decisions[0].allowSessionPermitted, true);
  // Automatic Home Activity must have fired with attention: true!
  const objectRef = 'work-session:' + cpDecision.sessions.find(session => session.id === 'main').workSessionRef;
  assert.ok(activities.some(a => a.attention === true && a.objectRef === objectRef));
  assert.ok(activities.every(a => a.title === 'Nimi Harness' && a.type === 'nimi.harness.status.v1'));
  assert.doesNotMatch(JSON.stringify(activities), /package\.json|write|plan-share|plan-open|Finished/);
  await harness.decide('main', cpDecision.decisions[0].id, false, 'Keep package.json scripts untouched', false, cpDecision.decisions[0].revision);
  await waitFor(harness, v => !v.running && v.entries.some(e => e.text === 'Finished write-control-plane'));
  assert.ok(activities.some(a => a.attention === false && a.objectRef === objectRef));
  assert.deepEqual((await harness.snapshot()).sessionAllowlist, []);

  // Approving control-plane write with allowForSession=true remembers control-plane-edit for this session:
  await harness.submit('main', 'write-control-plane', randomUUID());
  const cpApprove = await waitFor(harness, v => v.decisions.length === 1);
  assert.equal(cpApprove.decisions[0].isControlPlane, true);
  assert.equal(cpApprove.decisions[0].allowSessionPermitted, true);
  await harness.decide('main', cpApprove.decisions[0].id, true, undefined, true, cpApprove.decisions[0].revision);
  await waitFor(harness, v => !v.running && v.entries.filter(e => e.text === 'Finished write-control-plane').length === 2);
  assert.deepEqual((await harness.snapshot()).sessionAllowlist, ['control-plane-edit']);
  assert.equal(await readFile(join(initial.workspace, 'package.json'), 'utf8'), '{"scripts":{"test":"echo hi"}}');

  // Subsequent control-plane file edit (.mjs) in the same session auto-approves without prompting again!
  await harness.submit('main', 'write-control-plane-script', randomUUID());
  const cpFollowup = await waitFor(harness, v => v.decisions.length > 0 || (!v.running && v.entries.some(e => e.text === 'Finished write-control-plane-script')));
  assert.equal(cpFollowup.decisions.length, 0);
  assert.equal(await readFile(join(initial.workspace, 'scripts', 'helper.mjs'), 'utf8'), 'export const ok = true;\n');

  // Switching workspace-edit -> strict MUST clear sessionAllowlist and forbid session approval for control-plane edits!
  await harness.setPermissionMode('main', 'strict');
  assert.deepEqual((await harness.snapshot()).sessionAllowlist, []);
  await harness.submit('main', 'write-control-plane', randomUUID());
  const cpStrict = await waitFor(harness, v => v.decisions.length === 1);
  assert.equal(cpStrict.decisions[0].isControlPlane, true);
  assert.equal(cpStrict.decisions[0].allowSessionPermitted, false);
  await harness.decide('main', cpStrict.decisions[0].id, false, 'Strict mode requires allow_once', false, cpStrict.decisions[0].revision);
  await waitFor(harness, v => !v.running && v.entries.filter(e => e.text === 'Finished write-control-plane').length === 3);
  assert.deepEqual((await harness.snapshot()).sessionAllowlist, []);

  // 4. v2.1 Gate 4: Free Shell (bash) is NEVER permitted in sessionAllowlist (always allow_once)!
  if (process.platform !== 'win32') {
    await harness.setPermissionMode('main', 'strict');
    const devWorkspace = await mkdtemp(join(tmpdir(), 'harness-shell-'));
    t.after(() => rm(devWorkspace, { recursive: true, force: true }));
    await harness.setWorkspace('main', devWorkspace);
    await harness.submit('main', 'bash-echo', randomUUID());
    const bashPrompt = await waitFor(harness, v => v.decisions.length === 1);
    assert.equal(bashPrompt.decisions[0].allowSessionPermitted, false);
    await harness.decide('main', bashPrompt.decisions[0].id, true, undefined, true, bashPrompt.decisions[0].revision);
    await waitFor(harness, v => !v.running && v.entries.filter(e => e.text === 'Finished bash-echo').length === 1);
    assert.deepEqual((await harness.snapshot()).sessionAllowlist, []);
    await harness.setWorkspace('main', null);
  }

  // 5. Remote protocol helpers: getHistory pagination, listDetailed, outgoingWorkspaceFile, exportMarkdown, listIntegrations
  const page1 = await harness.getHistory('main', 0, 3);
  assert.equal(page1.entries.length, 3);
  assert.ok(page1.nextCursor !== null);
  const page2 = await harness.getHistory('main', page1.nextCursor, 50);
  assert.ok(page2.entries.length > 0);
  assert.equal(page2.nextCursor, null);

  const detailed = await harness.listDetailed(0);
  assert.equal(detailed.sessions[0].id, 'main');
  assert.equal(detailed.sessions[0].status, 'idle');

  const published = await harness.outgoingWorkspaceFile('main', 'inside.txt');
  assert.equal(published.name, 'inside.txt');
  assert.ok(published.fileId);

  const md = await harness.exportMarkdown('main');
  assert.equal(md.split('\n')[0], '# ' + detailed.sessions[0].title);
  assert.match(md, /Finished write-inside/);

  const integrations = await harness.listIntegrations();
  assert.equal(integrations.length, 1);
  assert.deepEqual(integrations[0].operations.map(o => o.effect), ['read', 'write']);
});

test('an existing task keeps the current attachment tool after a same-name definition change', async () => {
  const requests = [];
  const provider = nimiBodySymbiosisProvider({
    symbiosis: {
      getEffectiveContextBudgetTokens: () => 8192,
      async *streamInferenceStep(input) { requests.push(input); yield done(); },
    },
    agentHandle: 'partner', agentBinding: 'binding', workSessionRef: 'session', label: 'Partner',
    workspaceName: () => 'Notes', workspaceInstructions: () => '', permissionMode: () => 'plan-readonly',
  });
  const models = createModels();
  models.setProvider(provider);
  const tool = name => ({ name, description: 'Read', parameters: { type: 'object', properties: {} } });
  const previous = [tool('read_work_attachment'), tool('read_nimi_integration'), tool('removed')];
  const current = [{ ...previous[0], parameters: { type: 'object', properties: { displayName: { type: 'string' } } } }, previous[1]];
  const messages = [
    { role: 'system', content: 'Private', ...getToolStateChanges([], previous) },
    { role: 'system', content: 'Private', ...getToolStateChanges(previous, current) },
  ];
  for (const content of ['Read the file', 'Continue']) {
    messages.push({ role: 'user', content, timestamp: messages.length });
    await (await models.streamSimple(provider.getModels()[0], { messages })).result();
    const request = requests.at(-1);
    assert.deepEqual(request.toolNames.toSorted(), current.map(item => item.name).sort());
    assert.deepEqual(JSON.parse(request.tools.find(item => item.name === current[0].name).inputSchemaJson), current[0].parameters);
    assert.ok(request.workingMessages.every(item => item.role !== 'system'));
  }
});

test('replaying an identical step keeps its request ID until the saved project instructions change', async () => {
  const requests = [];
  let instructions = 'Use the project glossary.';
  const provider = nimiBodySymbiosisProvider({
    symbiosis: {
      getEffectiveContextBudgetTokens: () => 8192,
      async *streamInferenceStep(request) { requests.push(request); yield done(); },
    },
    agentHandle: 'partner',
    agentBinding: 'binding',
    workSessionRef: 'session',
    label: 'Partner',
    workspaceName: () => 'Notes',
    workspaceInstructions: () => instructions,
    permissionMode: () => 'strict',
  });
  const models = createModels();
  models.setProvider(provider);
  const context = { messages: [{ role: 'user', content: 'Review the notes.', timestamp: 0 }] };
  const run = async () => (await models.streamSimple(provider.getModels()[0], context)).result();
  await run();
  await run();
  instructions = 'Use short headings.';
  await run();
  assert.equal(requests[0].stepRequestId, requests[1].stepRequestId);
  assert.notEqual(requests[0].stepRequestId, requests[2].stepRequestId);
});

test('only explicitly saved workspace instructions accompany Body steps and clearing takes effect', async t => {
  const namespace = randomUUID();
  const steps = [];
  const { services } = createMockEnv(namespace, async function* (input) {
    steps.push(input);
    yield { kind: 'textDelta', textDelta: 'Ready.' };
    yield done();
  });
  let harness = await openBodyHarness(services, new AbortController().signal);
  t.after(async () => {
    await harness.close();
    await rm(join(homedir(), '.nimi-harness', namespace), { recursive: true, force: true });
  });
  async function send() {
    const expected = steps.length + 1;
    await harness.submit('main', 'Review the notes', randomUUID());
    await waitFor(harness, state => steps.length === expected && !state.running);
    return steps.at(-1);
  }
  assert.equal((await send()).workspaceInstructions, '');
  const instructions = 'Use the project glossary. 保留中文引文。';
  await harness.setInstructions('main', instructions);
  await harness.close();
  harness = await openBodyHarness(services, new AbortController().signal);
  const saved = await send();
  assert.equal(saved.workspaceInstructions, instructions);
  assert.ok(saved.workingMessages.every(message => message.role !== 'system'));
  await harness.setInstructions('main', '');
  assert.equal((await send()).workspaceInstructions, '');
});

test('approving a recording never allows the next recording automatically and preserves remote review', async t => {
  const namespace = randomUUID();
  const workspace = await mkdtemp(join(tmpdir(), 'harness-recording-review-'));
  const { services } = createMockEnv(namespace, async function* (input) {
    const { results } = latestBodyInput(input);
    if (results.length < 2) {
      yield toolCall('transcribe_audio', { path: 'notes.wav' }, randomUUID());
      yield done('tool-calls');
    } else {
      yield { kind: 'textDelta', textDelta: 'Finished.' };
      yield done();
    }
  });
  let uploads = 0;
  const job = {
    jobId: 'job-recording', scenarioType: 'speech-transcribe', status: 'completed', artifacts: [],
    transcription: { status: 'transcribed', text: 'Meeting notes.', language: 'en', words: [] },
  };
  services.ai = {
    artifacts: { async uploadStream() { uploads++; return { artifactId: 'recording', mimeType: 'audio/wav' }; } },
    scenarioJobs: { async submit() { return { job }; }, async get() { return { job }; } },
  };
  const harness = await openBodyHarness(services, new AbortController().signal);
  t.after(async () => {
    await harness.close();
    await rm(join(homedir(), '.nimi-harness', namespace), { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  });
  await writeFile(join(workspace, 'notes.wav'), new Uint8Array([1, 2, 3]));
  await harness.setWorkspace('main', workspace);
  await harness.setPermissionMode('main', 'workspace-edit');
  await harness.submit('main', 'Transcribe twice.', randomUUID());
  const first = (await waitFor(harness, view => view.decisions.length === 1)).decisions[0];
  assert.equal(first.allowSessionPermitted, false);
  assert.equal(uploads, 0);
  await harness.decide('main', first.id, true, undefined, true, first.revision);
  const next = await waitFor(harness, view => view.decisions.some(card => card.id !== first.id));
  assert.deepEqual(next.sessionAllowlist, []);
  const second = await harness.pendingDecision('main', next.decisions[0].id);
  assert.equal(second.tool, 'transcribe_audio');
  assert.equal(second.allowSessionPermitted, false);
  assert.equal(second.remoteApprovalAllowed, true);
  await harness.resolveDecision('main', second.taskId, second.revision, false);
  await waitFor(harness, view => !view.running && view.entries.some(entry => entry.text === 'Finished.'));
  assert.equal(uploads, 1);
});

test('a failed model revision still permits a new request to the confirmed partner', async t => {
  const namespace = randomUUID();
  let attempts = 0;
  const { services } = createMockEnv(namespace, async function* () {
    if (++attempts === 1) {
      yield { kind: 'failed', error: new Error('ai-config-revision-conflict') };
      return;
    }
    yield { kind: 'textDelta', textDelta: 'Finished after rechecking.' };
    yield done();
  });
  const harness = await openBodyHarness(services, new AbortController().signal);
  t.after(async () => {
    await harness.close();
    await rm(join(homedir(), '.nimi-harness', namespace), { recursive: true, force: true });
  });
  await harness.submit('main', 'First attempt', randomUUID());
  const failed = await waitFor(harness, state => !state.running && Boolean(state.failure));
  assert.equal(failed.hasPartner, true);
  assert.equal(attempts, 1);
  await harness.submit('main', 'Send again', randomUUID());
  await waitFor(harness, state => state.entries.some(entry => entry.text === 'Finished after rechecking.'));
  assert.equal(attempts, 2);
});

test('agent purge waits for a pending first submission before acknowledging its catalog deletion', async t => {
  const root = await mkdtemp(join(tmpdir(), 'harness-purge-submit-'));
  const { services } = createMockEnv(randomUUID(), () => { throw new Error('unexpected model call'); });
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const sessionClient = { async routeAndSubmitInput() { started.resolve(); return reply.promise; } };
  const symbiosis = {
    isRunning: () => true,
    isReadyForProjections: () => false,
    getEffectiveContextBudgetTokens: () => 64000,
    getAgentSessionClient: () => sessionClient,
  };
  services.agents = {
    async listReferences() { return [{ agentBinding: 'binding', agentHandle: 'partner', displayName: 'Partner' }]; },
  };
  const harness = await openHarness(services, new AbortController().signal, undefined, { dataRoot: root });
  t.after(async () => { await harness.close(); await rm(root, { recursive: true, force: true }); });
  await harness.attachSymbiosis(symbiosis);
  const submit = harness.submit('main', 'Draft a note', randomUUID());
  await started.promise;
  let acknowledged = false;
  const purge = harness.handleBodyPurgeAgent('binding').then(() => { acknowledged = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(acknowledged, false);
  reply.resolve({ resolvedWorkSessionRef: 'ws-test', outboxId: 'intent', workSessionRecord: { agentBinding: 'binding' } });
  await submit;
  await purge;
  assert.equal(await harness.selectByWorkSessionRef('ws-test'), false);
});

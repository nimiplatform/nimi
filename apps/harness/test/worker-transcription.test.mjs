import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { attachHarnessEngineWorker, HarnessEngineWorkerClient } from '../dist-electron/engine-worker.js';
import { createInMemoryStorage, createLinkedWorkerPorts, waitFor } from './worker-fixture.mjs';

const bytes = new Uint8Array([1, 2, 3]);
const recording = { artifactId: 'recording', mimeType: 'audio/wav' };
const running = { jobId: 'speech-job', scenarioType: 'speech-transcribe', status: 'running', artifacts: [] };

async function approveRecording(t, ai) {
  const root = await mkdtemp(join(tmpdir(), 'harness-worker-recording-'));
  const workspaceRoot = join(root, 'workspace');
  const { workerPort, hostProc } = createLinkedWorkerPorts();
  const worker = attachHarnessEngineWorker(workerPort);
  const client = new HarnessEngineWorkerClient(hostProc);
  t.after(async () => {
    await client.shutdown();
    await worker.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(workspaceRoot);
  await writeFile(join(workspaceRoot, 'notes.wav'), bytes);
  const results = [];
  client.activateSession({
    ai,
    storage: createInMemoryStorage(),
    agents: { async listReferences() { return [{ agentHandle: 'partner', agentBinding: 'binding', displayName: 'Partner' }]; } },
    agentSession: {
      async registerBodyCarrier() {
        return {
          leaseEpoch: '1',
          pendingIntents: [{
            outboxId: 'intent', commandKind: 1, workSessionRef: 'speech-session', agentBinding: 'binding',
            payloadJson: JSON.stringify({ text: 'Transcribe notes.', workspaceRoot, permissionMode: 'workspace-edit' }),
          }],
        };
      },
      async ackBodyOutbox() { return { acked: true }; },
      async *subscribeBodyOutbox(_request, { signal }) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      },
      async reportBodySessionProjection() { return { applied: true }; },
      async *streamLocalAgentBodyStep({ workingMessages }) {
        const result = workingMessages.find(message => message.role === 'tool');
        if (result) {
          results.push(result);
          yield { payload: { oneofKind: 'textDelta', textDelta: 'Done.' } };
        } else {
          yield { payload: { oneofKind: 'toolCall', toolCall: {
            callId: 'call-recording', name: 'transcribe_audio', argumentsJson: JSON.stringify({ path: 'notes.wav' }),
          } } };
        }
        yield { payload: { oneofKind: 'done', done: { finishReason: result ? 'stop' : 'tool_calls', effectiveContextBudgetTokens: 8192 } } };
      },
    },
    activity: { async put() { return {}; } },
    integration: {
      async registerProvider() { return {}; },
      async pollProvider() {
        await new Promise(resolve => setTimeout(resolve, 50));
        return { calls: [] };
      },
    },
  }, { dataRoot: join(root, 'data') });
  const view = await waitFor(async () => {
    const snapshot = await client.callEngine('snapshot');
    return snapshot.decisions.length && snapshot;
  }, 8000, 'recording approval');
  const [card] = view.decisions;
  assert.equal(card.name, 'transcribe_audio');
  assert.deepEqual(card.args, { path: 'notes.wav' });
  assert.equal(card.allowSessionPermitted, false);
  await client.callEngine('decide', [view.sessionId, card.id, true, undefined, false, card.revision]);
  return { client, sessionId: view.sessionId, results };
}

test('worker forwards the recording and slot, observes a running Job and returns its terminal transcript', async t => {
  const uploads = [];
  const submissions = [];
  const closed = Promise.withResolvers();
  const completed = {
    ...running, status: 'completed',
    transcription: { status: 'transcribed', text: 'Meeting notes.', language: 'en', words: [] },
  };
  let gets = 0;
  let closedAfterTerminal;
  const { results } = await approveRecording(t, {
    artifacts: { async uploadStream(input) { uploads.push(input); return recording; } },
    scenarioJobs: {
      async submit(spec, options) { submissions.push({ spec, options }); return { job: running }; },
      async get() { return { job: ++gets === 1 ? running : completed }; },
      async subscribe() {
        return {
          async *[Symbol.asyncIterator]() {
            yield { eventType: 'running', job: running, sequence: '1' };
            yield { eventType: 'completed', job: completed, sequence: '2' };
            await closed.promise;
          },
          async cancel() { closedAfterTerminal = gets > 1; closed.resolve(); },
        };
      },
    },
  });
  await waitFor(() => results.length, 8000, 'tool result');
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].signal instanceof AbortSignal);
  assert.deepEqual(uploads[0].body, bytes);
  assert.equal(uploads[0].mimeType, recording.mimeType);
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0].options.selection, { slotId: 'transcription' });
  assert.match(submissions[0].options.clientSubmissionId, /^nimi-harness_/);
  assert.deepEqual(submissions[0].spec.inputs, [{ role: 'source', mediaKind: 'audio', ref: { artifactId: recording.artifactId } }]);
  assert.equal(closedAfterTerminal, true, 'subscription must stay open until the terminal Get');
  assert.match(results[0].contentJson, /Meeting notes\./);
});

test('Stop cancels a running Job once and releases a subscription that finishes opening afterwards', async t => {
  const opening = Promise.withResolvers();
  const cancellations = [];
  let subscribing = false;
  let releases = 0;
  let iterations = 0;
  let job = running;
  const { client, sessionId, results } = await approveRecording(t, {
    artifacts: { async uploadStream() { return recording; } },
    scenarioJobs: {
      async submit() { return { job }; },
      async get() { return { job }; },
      async subscribe() {
        subscribing = true;
        await opening.promise;
        return {
          async *[Symbol.asyncIterator]() { iterations++; },
          async cancel() { releases++; },
        };
      },
      async cancel(jobId, reason) {
        cancellations.push({ jobId, reason });
        job = { ...running, status: 'canceled' };
        return { job };
      },
    },
  });
  await waitFor(() => subscribing, 8000, 'Job subscription');
  await client.callEngine('stop', [sessionId], 5000);
  await waitFor(async () => !(await client.callEngine('snapshot')).running);
  opening.resolve();
  await waitFor(() => releases, 3000, 'late subscription release');
  assert.deepEqual(cancellations, [{ jobId: running.jobId, reason: 'Harness transcription stopped.' }]);
  assert.equal(releases, 1);
  assert.equal(iterations, 0);
  assert.deepEqual(results, []);
});

for (const action of ['stop', 'invalidate', 'shutdown']) {
  test(`worker ${action} aborts an in-flight upload without submitting a transcription`, async t => {
    let uploadSignal;
    let submissions = 0;
    const { client, sessionId, results } = await approveRecording(t, {
      artifacts: {
        async uploadStream({ signal }) {
          uploadSignal = signal;
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          return recording;
        },
      },
      scenarioJobs: { async submit() { submissions++; throw new Error('Unexpected transcription'); } },
    });
    await waitFor(() => uploadSignal, 8000, 'upload');
    assert.ok(uploadSignal instanceof AbortSignal);
    assert.equal(uploadSignal.aborted, false);
    if (action === 'stop') await client.callEngine('stop', [sessionId], 5000);
    else if (action === 'invalidate') client.invalidateSession();
    else await client.shutdown();
    await waitFor(() => uploadSignal.aborted, 3000, 'upload cancellation');
    if (action === 'stop') await waitFor(async () => !(await client.callEngine('snapshot')).running);
    assert.equal(submissions, 0);
    assert.deepEqual(results, []);
  });
}

test('upload cancellation is scoped to the call and account, even if an old upload finishes late', async t => {
  const { workerPort, hostProc } = createLinkedWorkerPorts();
  const client = new HarnessEngineWorkerClient(hostProc);
  t.after(() => client.close());
  const uploads = [];
  const responses = [];
  workerPort.on('message', ({ data }) => {
    if (data.type === 'runtime-response') responses.push(data);
  });
  const activate = () => client.activateSession({ ai: { artifacts: {
    async uploadStream({ signal }) {
      const pending = Promise.withResolvers();
      uploads.push({ signal, finish: () => pending.resolve(recording) });
      return pending.promise;
    },
  } } }, { dataRoot: 'unused' });
  const start = (id, generation) => workerPort.postMessage({
    type: 'runtime-call', path: 'ai.artifacts.uploadStream', id, generation, args: [{ body: bytes, mimeType: recording.mimeType }],
  });
  const cancel = (id, generation) => workerPort.postMessage({ type: 'runtime-call-abort', id, generation });
  activate();
  start('a', 1);
  start('b', 1);
  cancel('a', 1);
  await waitFor(() => uploads.length === 2);
  assert.equal(uploads[0].signal.aborted, true);
  assert.equal(uploads[1].signal.aborted, false);
  activate();
  assert.equal(uploads[1].signal.aborted, true);
  start('b', 2);
  cancel('b', 1);
  await waitFor(() => uploads.length === 3);
  uploads[0].finish();
  uploads[1].finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(responses, []);
  assert.equal(uploads[2].signal.aborted, false);
  hostProc.simulateCrash();
  await waitFor(() => uploads[2].signal.aborted);
  uploads[2].finish();
});

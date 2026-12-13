import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cancelMediaJob,
  configureLocalMedia,
  retainMediaResult,
  submitCannyImage,
  submitReferenceImageEdit,
  submitSpeechSynthesize,
  submitSpeechTranscribe,
  submitTextToImage,
  submitUpscale,
} from '../sdk/09-media-jobs.ts';

test('configureLocalMedia passes slotId and preserves existing capabilities', async () => {
  const calls = [];
  const client = {
    aiConfig: {
      get: async (query) => {
        calls.push({ op: 'get', query });
        return {
          revision: '3',
          config: {
            capabilities: [
              { capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } },
            ],
          },
        };
      },
      overwrite: async (input) => {
        calls.push({ op: 'overwrite', input });
        return { outcome: 'committed', revision: '4', config: { capabilities: input.capabilities } };
      },
    },
  };
  const result = await configureLocalMedia(client, 'image.generate', 'studio');
  assert.equal(result.outcome, 'committed');
  assert.deepEqual(calls[0], { op: 'get', query: { slotId: 'studio' } });
  assert.equal(calls[1].input.slotId, 'studio');
  assert.equal(calls[1].input.expectedRevision, '3');
  assert.equal(calls[1].input.capabilities.length, 2);
});

test('media submission examples preserve an explicit zero and omit absent optional values', async () => {
  const requests = [];
  const uploads = [];
  const client = { ai: {
    artifacts: { uploadStream: async (input) => {
      uploads.push(input);
      return { artifactId: 'owned-source' };
    } },
    scenarioJobs: { submit: async (spec, options) => { requests.push({ spec, options }); } },
  } };
  await submitUpscale(client, 'saved-submission-1', {
    type: 'image-upscale', mimeType: 'image/png', bytes: new Uint8Array([1]), scale: 2, seed: 0,
  });
  await submitUpscale(client, 'saved-submission-2', {
    type: 'video-upscale', mimeType: 'video/mp4', bytes: new Uint8Array([2]), scale: 4,
  });
  await submitCannyImage(client, 'saved-submission-3', new Uint8Array([3]), 'A yellow mug', 0);
  await submitCannyImage(client, 'saved-submission-4', new Uint8Array([4]), 'A yellow mug');
  await submitReferenceImageEdit(client, 'saved-submission-5', new Uint8Array([5]), 'Warm afternoon light');
  await submitTextToImage(client, 'saved-submission-6', 'A lighthouse at dawn', { seed: 0, slotId: 'image' });
  await submitSpeechSynthesize(client, 'saved-submission-7', 'Hello Nimi', { slotId: 'tts' });
  await submitSpeechTranscribe(client, 'saved-submission-8', new Uint8Array([6]), 'audio/wav', { slotId: 'stt' });

  assert.deepEqual(uploads, [
    { body: new Uint8Array([1]), mimeType: 'image/png' },
    { body: new Uint8Array([2]), mimeType: 'video/mp4' },
    { body: new Uint8Array([3]), mimeType: 'image/png' },
    { body: new Uint8Array([4]), mimeType: 'image/png' },
    { body: new Uint8Array([5]), mimeType: 'image/png' },
    { body: new Uint8Array([6]), mimeType: 'audio/wav' },
  ]);
  assert.equal(requests[0].spec.seed, 0);
  assert.deepEqual(requests[0].spec.inputs, [{
    role: 'source', mediaKind: 'image', ref: { artifactId: 'owned-source' },
  }]);
  assert.deepEqual(requests[1].spec.inputs, [{
    role: 'source', mediaKind: 'video', ref: { artifactId: 'owned-source' },
  }]);
  assert.equal(Object.hasOwn(requests[1].spec, 'seed'), false);
  assert.equal(Object.hasOwn(requests[2].spec, 'controlImage'), false);
  assert.deepEqual(requests[2].spec.inputs, [{
    role: 'control',
    mediaKind: 'image',
    ref: { artifactId: 'owned-source' },
    attributes: { controlType: 'canny', strength: 0 },
  }]);
  assert.deepEqual(requests[3].spec.inputs, [{
    role: 'control',
    mediaKind: 'image',
    ref: { artifactId: 'owned-source' },
    attributes: { controlType: 'canny' },
  }]);
  assert.equal(Object.hasOwn(requests[3].spec.inputs[0].attributes, 'strength'), false);
  assert.equal(requests[3].options.clientSubmissionId, 'saved-submission-4');
  assert.deepEqual(requests[4].spec.inputs, [{
    role: 'reference',
    mediaKind: 'image',
    ref: { artifactId: 'owned-source' },
  }]);
  assert.equal(requests[4].options.clientSubmissionId, 'saved-submission-5');
  assert.equal(requests[5].spec.type, 'image-generate');
  assert.equal(requests[5].spec.seed, 0);
  assert.deepEqual(requests[5].options.selection, { slotId: 'image' });
  assert.equal(requests[6].spec.type, 'speech-synthesize');
  assert.equal(requests[6].spec.timingMode, 'word');
  assert.deepEqual(requests[6].options.selection, { slotId: 'tts' });
  assert.equal(requests[7].spec.type, 'speech-transcribe');
  assert.deepEqual(requests[7].spec.inputs, [{
    role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-source' },
  }]);
  assert.deepEqual(requests[7].options.selection, { slotId: 'stt' });
});

test('an observation problem never adopts a cached completed output', async () => {
  let adopted = false;
  const issue = { reasonCode: 'observation-unavailable' };
  const client = {
    ai: { scenarioJobs: { get: async () => ({
      observationIssue: issue,
      job: { status: 'completed', artifacts: [{ artifactId: 'cached-output' }] },
    }) } },
    storage: { assets: { adoptArtifact: async () => { adopted = true; } } },
  };
  await assert.rejects(retainMediaResult(client, 'original-job', 'project/result.png'), error =>
    error.jobId === 'original-job' && error.observationIssue === issue);
  assert.equal(adopted, false);
});

test('failed, canceled and timed-out Jobs never save partial artifacts', async () => {
  for (const status of ['failed', 'canceled', 'timeout']) {
    let adopted = false;
    const client = {
      ai: { scenarioJobs: { get: async () => ({ job: {
        status, artifacts: [{ artifactId: 'partial' }], reasonCode: 'terminal-reason', reasonDetail: status,
      } }) } },
      storage: { assets: { adoptArtifact: async () => { adopted = true; } } },
    };
    await assert.rejects(retainMediaResult(client, 'original-job', 'project/result.png'), error =>
      error.jobId === 'original-job' && error.reasonCode === 'terminal-reason');
    assert.equal(adopted, false);
  }
});

test('stopping observation while Get is pending cannot adopt or cancel the Job', async () => {
  const controller = new AbortController();
  let finishGet;
  const pendingGet = new Promise(resolve => { finishGet = resolve; });
  let canceled = false;
  let adopted = false;
  const client = {
    ai: { scenarioJobs: {
      get: () => pendingGet,
      cancel: async () => { canceled = true; },
    } },
    storage: { assets: { adoptArtifact: async () => { adopted = true; } } },
  };
  const result = retainMediaResult(client, 'original-job', 'project/result.png', controller.signal);
  const stopped = new Error('view closed');
  controller.abort(stopped);
  finishGet({ job: { status: 'completed', artifacts: [{ artifactId: 'output' }] } });
  await assert.rejects(result, error => error === stopped);
  assert.equal(adopted, false);
  assert.equal(canceled, false);
});

test('stopping observation during polling delay aborts immediately without leaking a timer', async () => {
  const controller = new AbortController();
  const reason = new Error('closed during poll delay');
  let calls = 0;
  const client = {
    ai: {
      scenarioJobs: {
        get: async () => {
          calls += 1;
          setTimeout(() => controller.abort(reason), 10);
          return { job: { status: 'running', artifacts: [] } };
        },
        cancel: async (jobId, cancelReason) => ({ job: { jobId, status: 'canceled', reasonDetail: cancelReason } }),
      },
    },
    storage: { assets: { adoptArtifact: async () => ({ relativePath: 'unused.png' }) } },
  };

  const startedAt = Date.now();
  await assert.rejects(
    retainMediaResult(client, 'running-job', 'out.png', controller.signal, 60_000),
    (error) => error === reason,
  );
  assert.equal(calls, 1);
  assert.ok(Date.now() - startedAt < 2_000, 'polling delay must abort promptly');

  const cancelResult = await cancelMediaJob(client, 'running-job');
  assert.equal(cancelResult.job.status, 'canceled');
});

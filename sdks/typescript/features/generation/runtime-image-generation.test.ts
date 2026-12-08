import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ExecutionMode,
  MediaInputRole,
  MediaKind,
  ScenarioJobEventType,
  ScenarioJobStatus,
  ScenarioType,
} from '../../core-generated/runtime-typed-client';
import { runNimiRuntimeImageGeneration, runNimiRuntimeVideoGeneration } from './index';

test('runNimiRuntimeImageGeneration submits an image scenario job and returns image artifacts', async () => {
  const submitted: any[] = [];
  let terminalGets = 0;
  const artifact = {
    artifactId: 'artifact-image-1',
    mimeType: 'image/png',
    bytes: new Uint8Array([137, 80, 78, 71]),
  };
  const runtime = {
    async submitScenarioJob(request: any, options: any) {
      submitted.push({ request, options });
      return {
        job: {
          jobId: 'job-image-1',
          status: ScenarioJobStatus.SUBMITTED,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          artifacts: [],
        },
      };
    },
    async getScenarioJob() {
      terminalGets += 1;
      return {
        job: {
          jobId: 'job-image-1', status: ScenarioJobStatus.COMPLETED,
          scenarioType: ScenarioType.IMAGE_GENERATE, artifacts: [artifact], traceId: 'trace-image-1',
        },
      };
    },
    async cancelScenarioJob() {
      throw new Error('cancel should not be called');
    },
    async *subscribeScenarioJobEvents() {
      yield {
        eventType: ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED,
        sequence: '1',
        traceId: 'trace-image-1',
        job: {
          jobId: 'job-image-1',
          status: ScenarioJobStatus.COMPLETED,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          artifacts: [artifact],
          traceId: 'trace-image-1',
        },
      };
    },
    async getScenarioArtifacts() {
      return {
        traceId: 'trace-artifacts-1',
        artifacts: [artifact],
        output: {
          output: {
            oneofKind: 'imageGenerate',
            imageGenerate: {
              artifacts: [artifact],
            },
          },
        },
      };
    },
  };

  const result = await runNimiRuntimeImageGeneration({
    runtime,
    head: {
      appId: 'nimi.local-gateway.openai-compatible',
      subjectUserId: 'local-user',
    },
    prompt: 'Song dynasty scholar portrait',
    negativePrompt: 'low quality',
    size: '1024x1024',
    seed: 42,
    inputs: [
      { role: 'reference', ref: { artifactId: 'artifact-image-source-1' }, mediaKind: 'image' },
      { role: 'mask', ref: { artifactId: 'artifact-image-mask-1' }, mediaKind: 'image' },
    ],
    strength: 0.7,
    requestId: 'request-image-1',
    idempotencyKey: 'idem-image-1',
    labels: { gateway: 'openai-compatible' },
  });

  assert.equal(result.job.jobId, 'job-image-1');
  assert.equal(result.traceId, 'trace-artifacts-1');
  assert.deepEqual(result.artifacts, [artifact]);
  assert.equal(submitted.length, 1);
  assert.equal(terminalGets, 1);
  assert.equal(submitted[0].request.scenarioType, ScenarioType.IMAGE_GENERATE);
  assert.equal(submitted[0].request.executionMode, ExecutionMode.ASYNC_JOB);
  assert.deepEqual(submitted[0].request.head, {
    appId: 'nimi.local-gateway.openai-compatible',
    subjectUserId: 'local-user',
    timeoutMs: 0,
    routePolicy: 0,
  });
  assert.equal(submitted[0].request.spec.spec.oneofKind, 'imageGenerate');
  assert.equal(submitted[0].request.spec.spec.imageGenerate.prompt, 'Song dynasty scholar portrait');
  assert.equal(submitted[0].request.spec.spec.imageGenerate.negativePrompt, 'low quality');
  assert.equal(submitted[0].request.spec.spec.imageGenerate.size, '1024x1024');
  assert.equal(submitted[0].request.spec.spec.imageGenerate.n, undefined);
  assert.equal(submitted[0].request.spec.spec.imageGenerate.seed, '42');
  assert.equal(submitted[0].request.spec.spec.imageGenerate.inputs.length, 2);
  assert.equal(submitted[0].request.spec.spec.imageGenerate.inputs[0].role, MediaInputRole.REFERENCE);
  assert.equal(submitted[0].request.spec.spec.imageGenerate.inputs[0].ref.source.artifactId, 'artifact-image-source-1');
  assert.equal(submitted[0].request.spec.spec.imageGenerate.inputs[1].role, MediaInputRole.MASK);
  assert.equal(submitted[0].request.spec.spec.imageGenerate.inputs[1].ref.source.artifactId, 'artifact-image-mask-1');
  assert.equal(submitted[0].request.spec.spec.imageGenerate.strength, 0.7);
  assert.equal(submitted[0].request.labels.gateway, 'openai-compatible');
  assert.equal(submitted[0].options.metadata['x-nimi-idempotency-key'], 'idem-image-1');
});

test('runNimiRuntimeImageGeneration rejects MediaInputRef specifying both httpsUrl and artifactId', async () => {
  let submitCalls = 0;
  await assert.rejects(
    () => runNimiRuntimeImageGeneration({
      runtime: {
        async submitScenarioJob() {
          submitCalls += 1;
          throw new Error('submit must not be reached');
        },
      } as any,
      head: { appId: 'app.test' },
      prompt: 'edit this image',
      inputs: [{
        role: 'reference',
        ref: { httpsUrl: 'https://example.test/reference.png', artifactId: 'artifact-image-source-1' } as any,
      }],
      requestId: 'request-image-xor',
      idempotencyKey: 'idem-image-xor',
    }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_GENERATION_SCENARIO_INVALID',
  );
  assert.equal(submitCalls, 0);
});

test('runNimiRuntimeImageGeneration rejects a non-canonical artifact custody identifier', async () => {
  await assert.rejects(
    () => runNimiRuntimeImageGeneration({
      runtime: {} as any,
      head: { appId: 'app.test' },
      prompt: 'edit this image',
      inputs: [{ role: 'reference', ref: { artifactId: ' artifact-image-source-1 ' } }],
      requestId: 'request-image-artifact-invalid',
      idempotencyKey: 'idem-image-artifact-invalid',
    }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_GENERATION_SCENARIO_INVALID',
  );
});

test('runNimiRuntimeImageGeneration rejects invalid MediaInputItem carriers', async () => {
  for (const input of [
    { inputs: [{ role: 'mask', ref: { httpsUrl: 'http://insecure.example/mask.png' } }] },
    { inputs: [{ role: 'reference', ref: {} as any }] },
    { inputs: [{ role: 'invalid-role' as any, ref: { artifactId: 'artifact-1' } }] },
  ]) {
    await assert.rejects(
      () => runNimiRuntimeImageGeneration({
        runtime: {} as any,
        head: { appId: 'app.test' },
        prompt: 'edit this image',
        ...input,
        requestId: 'request-image-mask-invalid',
        idempotencyKey: 'idem-image-mask-invalid',
      }),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_GENERATION_SCENARIO_INVALID',
    );
  }
});

test('runNimiRuntimeVideoGeneration submits a video scenario job and returns video artifacts', async () => {
  const submitted: any[] = [];
  let terminalGets = 0;
  const artifact = {
    artifactId: 'artifact-video-1',
    mimeType: 'video/mp4',
    uri: 'runtime-artifact://artifact-video-1',
    bytes: new Uint8Array(),
  };
  const runtime = {
    async submitScenarioJob(request: any, options: any) {
      submitted.push({ request, options });
      return {
        job: {
          jobId: 'job-video-1',
          status: ScenarioJobStatus.SUBMITTED,
          scenarioType: ScenarioType.VIDEO_GENERATE,
          artifacts: [],
        },
      };
    },
    async getScenarioJob() {
      terminalGets += 1;
      return {
        job: {
          jobId: 'job-video-1', status: ScenarioJobStatus.COMPLETED,
          scenarioType: ScenarioType.VIDEO_GENERATE, artifacts: [artifact], traceId: 'trace-video-1',
        },
      };
    },
    async cancelScenarioJob() {
      throw new Error('cancel should not be called');
    },
    async *subscribeScenarioJobEvents() {
      yield {
        eventType: ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED,
        sequence: '1',
        traceId: 'trace-video-1',
        job: {
          jobId: 'job-video-1',
          status: ScenarioJobStatus.COMPLETED,
          scenarioType: ScenarioType.VIDEO_GENERATE,
          artifacts: [artifact],
          traceId: 'trace-video-1',
        },
      };
    },
    async getScenarioArtifacts() {
      return {
        traceId: 'trace-artifacts-video-1',
        artifacts: [artifact],
        output: {
          output: {
            oneofKind: 'videoGenerate',
            videoGenerate: {
              artifacts: [artifact],
            },
          },
        },
      };
    },
  };

  const result = await runNimiRuntimeVideoGeneration({
    runtime,
    head: {
      appId: 'nimi.local-gateway.openai-compatible',
      subjectUserId: 'local-user',
    },
    mode: 't2v',
    prompt: 'Generate a moving product shot',
    negativePrompt: 'blur',
    inputs: [
      { role: 'first_frame', ref: { artifactId: 'artifact-image-source-1' }, mediaKind: 'image' },
    ],
    options: {
      ratio: '9:16',
      durationSeconds: 6,
      resolution: '720p',
      fps: 24,
      seed: '42',
      cameraFixed: true,
      generateAudio: true,
    },
    requestId: 'request-video-1',
    idempotencyKey: 'idem-video-1',
    labels: { gateway: 'openai-compatible' },
  });

  assert.equal(result.job.jobId, 'job-video-1');
  assert.equal(result.traceId, 'trace-artifacts-video-1');
  assert.deepEqual(result.artifacts, [artifact]);
  assert.equal(submitted.length, 1);
  assert.equal(terminalGets, 1);
  assert.equal(submitted[0].request.scenarioType, ScenarioType.VIDEO_GENERATE);
  assert.equal(submitted[0].request.executionMode, ExecutionMode.ASYNC_JOB);
  assert.deepEqual(submitted[0].request.head, {
    appId: 'nimi.local-gateway.openai-compatible',
    subjectUserId: 'local-user',
    timeoutMs: 0,
    routePolicy: 0,
  });
  assert.equal(submitted[0].request.spec.spec.oneofKind, 'videoGenerate');
  assert.equal(submitted[0].request.spec.spec.videoGenerate.prompt, 'Generate a moving product shot');
  assert.equal(submitted[0].request.spec.spec.videoGenerate.negativePrompt, 'blur');
  assert.equal(submitted[0].request.spec.spec.videoGenerate.mode, 1);
  assert.equal(submitted[0].request.spec.spec.videoGenerate.inputs[0].role, MediaInputRole.FIRST_FRAME);
  assert.equal(submitted[0].request.spec.spec.videoGenerate.inputs[0].mediaKind, MediaKind.IMAGE);
  assert.equal(submitted[0].request.spec.spec.videoGenerate.inputs[0].ref.source.artifactId, 'artifact-image-source-1');
  assert.equal(submitted[0].request.spec.spec.videoGenerate.options.ratio, '9:16');
  assert.equal(submitted[0].request.spec.spec.videoGenerate.options.durationSeconds, 6);
  assert.equal(submitted[0].request.spec.spec.videoGenerate.options.resolution, '720p');
  assert.equal(submitted[0].request.spec.spec.videoGenerate.options.fps, 24);
  assert.equal(submitted[0].request.spec.spec.videoGenerate.options.seed, '42');
  assert.equal(submitted[0].request.spec.spec.videoGenerate.options.cameraFixed, true);
  assert.equal(submitted[0].request.spec.spec.videoGenerate.options.generateAudio, true);
  assert.equal(submitted[0].options.metadata['x-nimi-idempotency-key'], 'idem-video-1');
});

test('runNimiRuntimeImageGeneration enforces the 2..16 GIF frameCount authority bound', async () => {
  const submitted: any[] = [];
  const artifact = {
    artifactId: 'artifact-gif-1',
    mimeType: 'image/gif',
    bytes: new Uint8Array([71, 73, 70, 56]),
  };
  const runtime = {
    async submitScenarioJob(request: any) {
      submitted.push(request);
      return {
        job: {
          jobId: 'job-gif-1',
          status: ScenarioJobStatus.COMPLETED,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          artifacts: [artifact],
          traceId: 'trace-gif-1',
        },
      };
    },
    async getScenarioJob() {
      return {
        job: {
          jobId: 'job-gif-1',
          status: ScenarioJobStatus.COMPLETED,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          artifacts: [artifact],
          traceId: 'trace-gif-1',
        },
      };
    },
    async cancelScenarioJob() {
      throw new Error('cancel should not be called');
    },
    async *subscribeScenarioJobEvents() {
      yield {
        eventType: ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED,
        sequence: '1',
        traceId: 'trace-gif-1',
        job: {
          jobId: 'job-gif-1',
          status: ScenarioJobStatus.COMPLETED,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          artifacts: [artifact],
          traceId: 'trace-gif-1',
        },
      };
    },
    async getScenarioArtifacts() {
      return {
        traceId: 'trace-gif-1',
        artifacts: [artifact],
        output: {
          output: {
            oneofKind: 'imageGenerate',
            imageGenerate: { artifacts: [artifact] },
          },
        },
      };
    },
  };

  const result = await runNimiRuntimeImageGeneration({
    runtime,
    head: { appId: 'nimi.test', subjectUserId: 'local-user' },
    prompt: 'looping lantern animation',
    outputFormat: 'gif',
    frameCount: 16,
    frameDurationMs: 200,
    requestId: 'request-gif-1',
    idempotencyKey: 'idem-gif-1',
  });
  assert.equal(result.job.jobId, 'job-gif-1');
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].spec.spec.imageGenerate.frameCount, 16);

  await assert.rejects(
    () => runNimiRuntimeImageGeneration({
      runtime,
      head: { appId: 'nimi.test', subjectUserId: 'local-user' },
      prompt: 'looping lantern animation',
      outputFormat: 'gif',
      frameCount: 17,
      frameDurationMs: 200,
      requestId: 'request-gif-2',
      idempotencyKey: 'idem-gif-2',
    }),
    /SDK_GENERATION_SCENARIO_INVALID|Image render controls are invalid/u,
  );
  assert.equal(submitted.length, 1);
});

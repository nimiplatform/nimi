import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createOpenAICompatibleGateway,
  createOpenAICompatibleRuntimeAdapter,
} from '../src/index.mjs';

const IMAGE_MODELS = [{
  id: 'image-compatible',
  supported: true,
  capabilities: ['image.generate'],
}];

function fetchLoopback(gateway, request, context = {}) {
  return gateway.fetch(request, {
    remoteAddress: '127.0.0.1',
    ...context,
  });
}

test('runtime adapter runs the public SDK image helper with request identity and scenario content', async () => {
  const sdkRuns = [];
  const runtimeClient = { ai: { kind: 'runtime-ai-client' } };
  const adapter = createOpenAICompatibleRuntimeAdapter({
    runtime: runtimeClient,
    listImageGenerationModels: () => IMAGE_MODELS,
    async runNimiRuntimeImageGeneration(input) {
      sdkRuns.push(input);
      return {
        job: { jobId: 'job-image-1' },
        artifacts: [{
          artifactId: 'artifact-image-1',
          mimeType: 'image/png',
          bytes: Uint8Array.from([137, 80, 78, 71]),
        }],
      };
    },
    createdUnixSeconds: () => 999,
  });
  const gateway = createOpenAICompatibleGateway({
    apiKeys: ['nimi_local_test'],
    appId: 'nimi.gateway.openai-compatible',
    subjectUserId: 'local-user',
    runtime: adapter,
    idGenerator: () => 'request-image-1',
    createdUnixSeconds: () => 456,
  });

  const modelsResponse = await fetchLoopback(
    gateway,
    new Request('http://127.0.0.1:43181/v1/models', {
      headers: { authorization: 'Bearer nimi_local_test' },
    }),
  );
  assert.equal(modelsResponse.status, 200);
  assert.deepEqual(await modelsResponse.json(), {
    object: 'list',
    data: [{
      id: 'image-compatible',
      object: 'model',
      created: 456,
      owned_by: 'nimi-runtime',
    }],
  });

  const generationResponse = await fetchLoopback(
    gateway,
    new Request('http://127.0.0.1:43181/v1/images/generations', {
      method: 'POST',
      headers: {
        authorization: 'Bearer nimi_local_test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'image-compatible',
        prompt: 'Song dynasty scholar portrait',
        size: '1024x1024',
        response_format: 'b64_json',
      }),
    }),
  );

  assert.equal(generationResponse.status, 200);
  assert.deepEqual(await generationResponse.json(), {
    created: 999,
    data: [{ b64_json: Buffer.from([137, 80, 78, 71]).toString('base64') }],
  });
  assert.ok(sdkRuns[0].signal instanceof AbortSignal);
  assert.deepEqual(sdkRuns, [{
    signal: sdkRuns[0].signal,
    runtime: runtimeClient,
    head: {
      appId: 'nimi.gateway.openai-compatible',
      subjectUserId: 'local-user',
    },
    prompt: 'Song dynasty scholar portrait',
    count: 1,
    size: '1024x1024',
    requestId: 'request-image-1',
    idempotencyKey: 'openai-compatible:request-image-1',
    labels: {
      gateway: 'openai-compatible',
      openaiEndpoint: 'images.generations',
    },
  }]);
});

test('runtime adapter delegates artifact byte reads to the injected public Runtime artifact client', async () => {
  const reads = [];
  const adapter = createOpenAICompatibleRuntimeAdapter({
    runtime: { ai: { kind: 'runtime-ai-client' } },
    listImageGenerationModels: () => IMAGE_MODELS,
    async runNimiRuntimeImageGeneration() {
      throw new Error('image generation should not run');
    },
    artifacts: {
      async readArtifactBytes(request, options) {
        reads.push({ request, options });
        return {
          mimeType: 'image/png',
          bytes: Uint8Array.from([1, 2, 3, 4]),
        };
      },
    },
    callOptions: { metadata: { 'x-test': 'adapter' } },
  });

  assert.deepEqual(
    await adapter.readArtifactBytes({ artifactId: 'artifact-image-1' }),
    {
      mimeType: 'image/png',
      bytes: Uint8Array.from([1, 2, 3, 4]),
    },
  );
  assert.deepEqual(reads, [{
    request: { artifactId: 'artifact-image-1' },
    options: { metadata: { 'x-test': 'adapter' } },
  }]);
});

test('runtime adapter fails closed rather than dropping unsupported SDK image fields', async () => {
  const sdkRuns = [];
  const adapter = createOpenAICompatibleRuntimeAdapter({
    runtime: { ai: { kind: 'runtime-ai-client' } },
    listImageGenerationModels: () => IMAGE_MODELS,
    async runNimiRuntimeImageGeneration(input) {
      sdkRuns.push(input);
      return { job: { jobId: 'job-image-1' }, artifacts: [] };
    },
  });
  const gateway = createOpenAICompatibleGateway({
    apiKeys: ['nimi_local_test'],
    appId: 'nimi.gateway.openai-compatible',
    runtime: adapter,
    idGenerator: () => 'request-image-unsupported',
  });

  const response = await fetchLoopback(
    gateway,
    new Request('http://127.0.0.1:43181/v1/images/generations', {
      method: 'POST',
      headers: {
        authorization: 'Bearer nimi_local_test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'image-compatible',
        prompt: 'portrait',
        background: 'transparent',
      }),
    }),
  );

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'NIMI_GATEWAY_UNSUPPORTED_FEATURE');
  assert.equal(sdkRuns.length, 0);
});

test('runtime adapter passes through admitted output_format and rejects invalid output_format at ingress', async () => {
  const sdkRuns = [];
  const adapter = createOpenAICompatibleRuntimeAdapter({
    runtime: { ai: { kind: 'runtime-ai-client' } },
    listImageGenerationModels: () => IMAGE_MODELS,
    async runNimiRuntimeImageGeneration(input) {
      sdkRuns.push(input);
      return {
        job: { jobId: 'job-image-png' },
        artifacts: [{
          artifactId: 'artifact-image-png',
          mimeType: 'image/png',
          bytes: Uint8Array.from([137, 80, 78, 71]),
        }],
      };
    },
    createdUnixSeconds: () => 999,
  });
  const gateway = createOpenAICompatibleGateway({
    apiKeys: ['nimi_local_test'],
    appId: 'nimi.gateway.openai-compatible',
    runtime: adapter,
    idGenerator: () => 'request-image-png',
  });

  const okResponse = await fetchLoopback(
    gateway,
    new Request('http://127.0.0.1:43181/v1/images/generations', {
      method: 'POST',
      headers: {
        authorization: 'Bearer nimi_local_test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'image-compatible',
        prompt: 'portrait',
        output_format: 'png',
        response_format: 'b64_json',
      }),
    }),
  );
  assert.equal(okResponse.status, 200);
  assert.equal(sdkRuns.length, 1);
  assert.equal(sdkRuns[0].outputFormat, 'png');

  for (const invalidFormat of ['svg', 'gif']) {
    const rejected = await fetchLoopback(
      gateway,
      new Request('http://127.0.0.1:43181/v1/images/generations', {
        method: 'POST',
        headers: {
          authorization: 'Bearer nimi_local_test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: 'image-compatible',
          prompt: 'portrait',
          output_format: invalidFormat,
        }),
      }),
    );
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error.code, 'NIMI_GATEWAY_UNSUPPORTED_FEATURE');
  }
  assert.equal(sdkRuns.length, 1);
});

test('runtime adapter forwards canonical inputs: NimiMediaInputItem[] and fails closed on retired image spec fields', async () => {
  const sdkRuns = [];
  const runtimeClient = { ai: { kind: 'runtime-ai-client' } };
  const adapter = createOpenAICompatibleRuntimeAdapter({
    runtime: runtimeClient,
    listImageGenerationModels: () => IMAGE_MODELS,
    async runNimiRuntimeImageGeneration(input) {
      sdkRuns.push(input);
      return {
        job: { jobId: 'job-image-inputs' },
        artifacts: [{
          artifactId: 'artifact-image-inputs',
          mimeType: 'image/png',
          bytes: Uint8Array.from([137, 80, 78, 71]),
        }],
      };
    },
  });

  const canonicalInputs = [{
    role: 'reference',
    mediaKind: 'image',
    ref: { artifactId: 'artifact-ref-1' },
  }];
  await adapter.runImageGenerationJob({
    appId: 'nimi.gateway.openai-compatible',
    subjectUserId: 'local-user',
    requestId: 'request-image-inputs',
    idempotencyKey: 'openai-compatible:request-image-inputs',
    scenario: {
      kind: 'image',
      prompt: 'edit portrait',
      inputs: canonicalInputs,
      strength: 0.65,
      complexity: 'medium',
      outputFormat: 'png',
    },
  });
  assert.equal(sdkRuns.length, 1);
  assert.deepEqual(sdkRuns[0].inputs, canonicalInputs);
  assert.equal(sdkRuns[0].strength, 0.65);
  assert.equal(sdkRuns[0].complexity, 'medium');
  assert.equal(sdkRuns[0].outputFormat, 'png');
  assert.equal(Object.hasOwn(sdkRuns[0], 'referenceImages'), false);
  assert.equal(Object.hasOwn(sdkRuns[0], 'mask'), false);
  assert.equal(Object.hasOwn(sdkRuns[0], 'responseFormat'), false);

  for (const retiredScenario of [
    { kind: 'image', prompt: 'portrait', referenceImages: ['https://example.test/ref.png'] },
    { kind: 'image', prompt: 'portrait', mask: 'https://example.test/mask.png' },
    { kind: 'image', prompt: 'portrait', maskImage: 'https://example.test/mask.png' },
    { kind: 'image', prompt: 'portrait', controlImage: { artifactId: 'art-1' } },
    { kind: 'image', prompt: 'portrait', renderOptions: { mode: 'fast' } },
  ]) {
    await assert.rejects(
      adapter.runImageGenerationJob({
        appId: 'nimi.gateway.openai-compatible',
        requestId: 'request-retired',
        idempotencyKey: 'openai-compatible:request-retired',
        scenario: retiredScenario,
      }),
      (error) => error?.code === 'NIMI_GATEWAY_REQUEST_INVALID' && error?.status === 400,
    );
  }
  assert.equal(sdkRuns.length, 1);
});

test('runtime adapter rejects deprecated timeoutMs option at construction', () => {
  assert.throws(
    () => createOpenAICompatibleRuntimeAdapter({
      runtime: { ai: { kind: 'runtime-ai-client' } },
      listImageGenerationModels: () => IMAGE_MODELS,
      async runNimiRuntimeImageGeneration() {
        return { job: { jobId: 'job-1' }, artifacts: [] };
      },
      timeoutMs: 5000,
    }),
    (error) => error?.code === 'NIMI_GATEWAY_RUNTIME_ADAPTER_OPTIONS_INVALID',
  );
});

test('runtime adapter translates only unambiguously caller-attributable SDK errors to HTTP 400', async () => {
  const cases = [
    {
      name: 'SDK scenario invalid maps to 400 request invalid',
      body: { model: 'image-compatible', prompt: 'portrait' },
      thrown: Object.assign(new Error('invalid scenario'), {
        source: 'sdk',
        code: 'SDK_GENERATION_SCENARIO_INVALID',
        reasonCode: 'SDK_GENERATION_SCENARIO_INVALID',
      }),
      wantStatus: 400,
      wantCode: 'NIMI_GATEWAY_REQUEST_INVALID',
    },
    {
      name: 'unattributed AI_MEDIA_OPTION_UNSUPPORTED stays 500 when caller omits output_format',
      body: { model: 'image-compatible', prompt: 'portrait' },
      thrown: Object.assign(new Error('host default quality=high unsupported'), {
        source: 'runtime',
        reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED',
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
    {
      name: 'unattributed AI_MEDIA_OPTION_UNSUPPORTED stays 500 even when caller supplies valid png',
      body: { model: 'image-compatible', prompt: 'portrait', output_format: 'png' },
      thrown: Object.assign(new Error('host default quality=high unsupported'), {
        source: 'runtime',
        reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED',
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
    {
      name: 'post-job observation failure with only jobId stays 500 even when caller supplies valid png',
      body: { model: 'image-compatible', prompt: 'portrait', output_format: 'png' },
      thrown: Object.assign(new Error('artifact read rejected after submit'), {
        source: 'runtime',
        reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED',
        details: { jobId: 'job-accepted-1' },
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
    {
      name: 'AI_MODALITY_NOT_SUPPORTED from runtime stays 500 without blaming caller',
      body: { model: 'image-compatible', prompt: 'portrait', output_format: 'png' },
      thrown: Object.assign(new Error('modality option unsupported'), {
        source: 'runtime',
        reasonCode: 'AI_MODALITY_NOT_SUPPORTED',
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
    {
      name: 'post-job terminal FAILED with AI_MEDIA_OPTION_UNSUPPORTED stays 500',
      body: { model: 'image-compatible', prompt: 'portrait', output_format: 'png' },
      thrown: Object.assign(new Error('job failed asynchronously'), {
        source: 'runtime',
        reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED',
        details: { scenarioJobStatus: 'FAILED' },
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
    {
      name: 'AI_INPUT_INVALID from runtime stays 500',
      body: { model: 'image-compatible', prompt: 'portrait', output_format: 'png' },
      thrown: Object.assign(new Error('host input invalid'), {
        source: 'runtime',
        reasonCode: 'AI_INPUT_INVALID',
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
    {
      name: 'AI_CONFIG_INVALID stays 500',
      body: { model: 'image-compatible', prompt: 'portrait', output_format: 'png' },
      thrown: Object.assign(new Error('invalid host defaults'), {
        source: 'runtime',
        reasonCode: 'AI_CONFIG_INVALID',
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
    {
      name: 'removed timeout actionHint stays 500',
      body: { model: 'image-compatible', prompt: 'portrait', output_format: 'png' },
      thrown: Object.assign(new Error('Job business timeout is no longer supported'), {
        source: 'sdk',
        reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED',
        actionHint: 'remove_job_business_timeout',
      }),
      wantStatus: 500,
      wantCode: 'NIMI_GATEWAY_INTERNAL_ERROR',
    },
  ];

  for (const tc of cases) {
    const adapter = createOpenAICompatibleRuntimeAdapter({
      runtime: { ai: { kind: 'runtime-ai-client' } },
      listImageGenerationModels: () => IMAGE_MODELS,
      async runNimiRuntimeImageGeneration() {
        throw tc.thrown;
      },
    });
    const gateway = createOpenAICompatibleGateway({
      apiKeys: ['nimi_local_test'],
      appId: 'nimi.gateway.openai-compatible',
      runtime: adapter,
      idGenerator: () => 'request-image-error',
    });
    const response = await fetchLoopback(
      gateway,
      new Request('http://127.0.0.1:43181/v1/images/generations', {
        method: 'POST',
        headers: {
          authorization: 'Bearer nimi_local_test',
          'content-type': 'application/json',
        },
        body: JSON.stringify(tc.body),
      }),
    );
    const payload = await response.json();
    assert.equal(response.status, tc.wantStatus, tc.name);
    assert.equal(payload.error.code, tc.wantCode, tc.name);
  }
});

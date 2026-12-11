import { describe, expect, it, vi } from 'vitest';
import {
  ExecutionMode,
  MediaInputRole,
  ReasonCode,
  ScenarioJobEventType,
  ScenarioJobStatus,
  ScenarioType,
  createNimiError,
  isNimiError,
  type NimiRuntimeScenarioArtifact,
  type NimiRuntimeScenarioJobClient,
  type ScenarioJob,
} from '@nimiplatform/kit/core/sdk-contract';
import { describeRuntimeGenerationError, executionDiagnosticFromError } from '../src/runtime-diagnostics.js';
import {
  runRuntimeImageGenerate,
  observeRuntimeImageGenerate,
  type RuntimeImageGenerateInput,
} from '../src/runtime-image-generate.js';

function imageJob(status: ScenarioJobStatus, overrides: Partial<ScenarioJob> = {}): ScenarioJob {
  return {
    submissionOutcome: 0, stopOutcome: 0,
    jobId: 'job-image-1', scenarioType: ScenarioType.IMAGE_GENERATE,
    executionMode: ExecutionMode.ASYNC_JOB, routeDecision: 1, modelResolved: 'image-runtime',
    status, providerJobId: '', reasonCode: 0, reasonDetail: '', retryCount: 0, artifacts: [],
    traceId: 'trace-image-1', ignoredExtensions: [], progressPercent: 0, progressCurrentStep: 0,
    progressTotalSteps: 0, ...overrides,
  };
}

function imageArtifact(overrides: Partial<NimiRuntimeScenarioArtifact> = {}): NimiRuntimeScenarioArtifact {
  return {
    artifactId: 'artifact-image-1', artifactRole: 0, mimeType: 'image/png', bytes: new Uint8Array(), uri: '',
    sha256: '', sizeBytes: '0', durationMs: '0', fps: 0, width: 512, height: 512,
    sampleRateHz: 0, channels: 0, frameCount: '0', ...overrides,
  };
}

it('preserves animated image MIME, preview bytes and measured duration', async () => {
  const { client } = fakeClient({ artifacts: [imageArtifact({ mimeType: 'image/gif', durationMs: '1800', bytes: new Uint8Array([71, 73, 70]) })] });
  const result = await runRuntimeImageGenerate(input(client, { outputFormat: 'gif', frameCount: 9, frameDurationMs: 200 }));
  expect(result.ok).toBe(true);
  if (!result.ok) throw result.error;
  expect(result.output.firstArtifact).toMatchObject({ mimeType: 'image/gif', durationMs: 1800, previewUrl: 'data:image/gif;base64,R0lG' });
});

function imageEventType(status: ScenarioJobStatus): ScenarioJobEventType {
  switch (status) {
    case ScenarioJobStatus.SUBMITTED: return ScenarioJobEventType.SCENARIO_JOB_EVENT_SUBMITTED;
    case ScenarioJobStatus.QUEUED: return ScenarioJobEventType.SCENARIO_JOB_EVENT_QUEUED;
    case ScenarioJobStatus.RUNNING: return ScenarioJobEventType.SCENARIO_JOB_EVENT_RUNNING;
    case ScenarioJobStatus.COMPLETED: return ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED;
    case ScenarioJobStatus.FAILED: return ScenarioJobEventType.SCENARIO_JOB_EVENT_FAILED;
    case ScenarioJobStatus.CANCELED: return ScenarioJobEventType.SCENARIO_JOB_EVENT_CANCELED;
    case ScenarioJobStatus.TIMEOUT: return ScenarioJobEventType.SCENARIO_JOB_EVENT_TIMEOUT;
    default: return ScenarioJobEventType.SCENARIO_JOB_EVENT_TYPE_UNSPECIFIED;
  }
}

function fakeClient(config: {
  events?: readonly ScenarioJob[];
  artifacts?: readonly NimiRuntimeScenarioArtifact[];
  submitError?: unknown;
  neverEndingEvents?: boolean;
  lookupJob?: ScenarioJob;
  cancelJob?: ScenarioJob;
}) {
  const submitScenarioJob = vi.fn<NimiRuntimeScenarioJobClient['submitScenarioJob']>(async () => {
    if (config.submitError) throw config.submitError;
    return { job: imageJob(ScenarioJobStatus.RUNNING) };
  });
  const getScenarioJob = vi.fn<NimiRuntimeScenarioJobClient['getScenarioJob']>(async () => ({
    job: (cancelScenarioJob.mock.calls.length ? config.cancelJob : undefined) ?? config.lookupJob ?? config.events?.at(-1) ?? imageJob(ScenarioJobStatus.COMPLETED),
    result: { oneofKind: undefined },
  }));
  const cancelScenarioJob = vi.fn<NimiRuntimeScenarioJobClient['cancelScenarioJob']>(async () => ({
    ...(config.cancelJob ? { job: config.cancelJob } : {}),
  }));
  const subscribeScenarioJobEvents = vi.fn<NimiRuntimeScenarioJobClient['subscribeScenarioJobEvents']>(() => ({
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        async next() {
          if (config.neverEndingEvents) return new Promise<never>(() => {});
          const job = config.events?.[index++];
          return job
            ? { done: false as const, value: { eventType: imageEventType(job.status), sequence: String(index), traceId: '', job } }
            : { done: true as const, value: undefined };
        },
      };
    },
  }));
  const artifacts = [...(config.artifacts ?? [imageArtifact()])];
  const getScenarioArtifacts = vi.fn<NimiRuntimeScenarioJobClient['getScenarioArtifacts']>(async () => ({
    jobId: 'job-image-1', artifacts, traceId: 'trace-image-1',
    output: { output: { oneofKind: 'imageGenerate' as const, imageGenerate: { artifacts } } },
  }));
  return {
    client: { submitScenarioJob, getScenarioJob, cancelScenarioJob, subscribeScenarioJobEvents, getScenarioArtifacts },
    submitScenarioJob, cancelScenarioJob,
  };
}

function input(client: NimiRuntimeScenarioJobClient, overrides: Partial<RuntimeImageGenerateInput> = {}): RuntimeImageGenerateInput {
  return {
    runtime: { ai: client }, appId: 'app.test', prompt: 'a blue sphere', scenarioId: 'image-1',
    subjectUserId: 'user.test', surfaceId: 'test', ...overrides,
  };
}

describe('runRuntimeImageGenerate', () => {
  it('retains the selected order of owned reference images via canonical MediaInputItem[]', async () => {
    const fake = fakeClient({ events: [imageJob(ScenarioJobStatus.COMPLETED)] });
    const result = await runRuntimeImageGenerate(input(fake.client, {
      inputs: [
        { role: 'reference', mediaKind: 'image', ref: { artifactId: 'foreground' } },
        { role: 'reference', mediaKind: 'image', ref: { artifactId: 'background' } },
      ],
    }));
    expect(result.ok).toBe(true);
    expect(fake.submitScenarioJob.mock.calls[0]![0].spec?.spec).toMatchObject({
      oneofKind: 'imageGenerate',
      imageGenerate: {
        inputs: [
          { role: MediaInputRole.REFERENCE, ref: { source: { oneofKind: 'artifactId', artifactId: 'foreground' } } },
          { role: MediaInputRole.REFERENCE, ref: { source: { oneofKind: 'artifactId', artifactId: 'background' } } },
        ],
      },
    });
  });

  it('submits an owner-driven image job and projects a hosted artifact', async () => {
    const hosted = imageArtifact({
      uri: 'https://cdn.example.test/image.png',
      sizeBytes: '1024',
      seed: 41,
    });
    const fake = fakeClient({ events: [imageJob(ScenarioJobStatus.COMPLETED)], artifacts: [hosted] });
    const onJobUpdate = vi.fn();
    const request = input(fake.client, {
      count: 1,
      aspectRatio: '1:1',
      inputs: [{ role: 'source', mediaKind: 'image', ref: { artifactId: 'artifact-image-source-1' } }],
      metadata: { source: 'tester' },
      onJobUpdate,
    });

    const result = await runRuntimeImageGenerate(request);

    expect(Object.keys(request)).not.toEqual(expect.arrayContaining(['config', 'binding', 'model', 'route', 'targetRef']));
    const [runtimeRequest] = fake.submitScenarioJob.mock.calls[0]!;
    expect(runtimeRequest).toMatchObject({ scenarioType: ScenarioType.IMAGE_GENERATE, executionMode: ExecutionMode.ASYNC_JOB });
    expect(runtimeRequest.spec?.spec.oneofKind).toBe('imageGenerate');
    if (runtimeRequest.spec?.spec.oneofKind !== 'imageGenerate') throw new Error('image scenario missing');
    expect(runtimeRequest.spec.spec.imageGenerate.inputs[0]?.ref?.source).toEqual({
      oneofKind: 'artifactId',
      artifactId: 'artifact-image-source-1',
    });
    expect(runtimeRequest.labels).toEqual({ scenarioId: 'image-1', surfaceId: 'test', source: 'tester' });
    expect(onJobUpdate).toHaveBeenCalled();
    if (!result.ok) throw new Error(result.message);
    expect(result.output).toMatchObject({ kind: 'image-artifacts', jobId: 'job-image-1', jobStatus: 'COMPLETED', artifactCount: 1 });
    expect(result.output.firstArtifact).toEqual({
      artifactId: 'artifact-image-1', mimeType: 'image/png', uri: hosted.uri,
      previewUrl: hosted.uri, previewSource: 'hosted-uri', sizeBytes: 1024, width: 512, height: 512, seed: 41,
    });
    expect(result.trace).toEqual({ traceId: 'trace-image-1', modelResolved: 'image-runtime', routeDecision: 'LOCAL' });
  });

  it('projects inline bytes and metadata-only artifacts without out-of-band reads', async () => {
    const inline = imageArtifact({ artifactId: '', bytes: new Uint8Array([1, 2, 3]) });
    const metadata = imageArtifact({ width: 0, height: 0 });
    const fake = fakeClient({ events: [imageJob(ScenarioJobStatus.COMPLETED)], artifacts: [inline, metadata] });

    const result = await runRuntimeImageGenerate(input(fake.client));

    if (!result.ok) throw new Error(result.message);
    expect(result.output.artifacts[0]).toMatchObject({ previewSource: 'inline-bytes', sizeBytes: 3 });
    expect(result.output.artifacts[0]?.previewUrl).toBe(`data:image/png;base64,${btoa(String.fromCharCode(1, 2, 3))}`);
    expect(result.output.artifacts[1]).toMatchObject({ artifactId: 'artifact-image-1', previewSource: 'metadata-only' });
    expect(result.output.artifacts[1]?.previewUrl).toBeUndefined();
  });

  it('maps typed principal failures', async () => {
    const fake = fakeClient({ submitError: createNimiError({
      message: 'principal rejected', reasonCode: ReasonCode.PRINCIPAL_UNAUTHORIZED,
      actionHint: 'reauthenticate', source: 'runtime',
    }) });

    const result = await runRuntimeImageGenerate(input(fake.client));

    expect(result).toMatchObject({ ok: false, capabilityId: 'image.generate', reason: 'principal-unauthorized' });
    if (result.ok) throw new Error('expected failure');
    expect(isNimiError(result.error)).toBe(true);
  });

  it('maps invalid image input before submit', async () => {
    const fake = fakeClient({});
    const result = await runRuntimeImageGenerate(input(fake.client, { prompt: ' ' }));
    expect(result).toMatchObject({ ok: false, reason: 'input-invalid' });
    expect(fake.submitScenarioJob).not.toHaveBeenCalled();
  });

  it('aborts, cancels the job, and fails closed', async () => {
    const fake = fakeClient({
      neverEndingEvents: true,
      lookupJob: imageJob(ScenarioJobStatus.RUNNING),
      cancelJob: imageJob(ScenarioJobStatus.CANCELED),
    });
    const controller = new AbortController();
    const pending = runRuntimeImageGenerate(input(fake.client, { signal: controller.signal, abortReason: 'tester abort' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ ok: false, reason: 'runtime-canceled' });
    expect(fake.cancelScenarioJob).toHaveBeenCalledTimes(1);
    expect(fake.cancelScenarioJob.mock.calls[0]?.[0]).toMatchObject({ jobId: 'job-image-1', reason: 'tester abort' });
  });

  it('surfaces structured error.diagnostic through runtime diagnostics', () => {
    const error = createNimiError({
      message: 'Provider rejected image request',
      reasonCode: ReasonCode.AI_PROVIDER_UNAVAILABLE,
      actionHint: 'retry_later',
      source: 'runtime',
      diagnostic: {
        layer: 'upstream_or_engine',
        dialect: 'openai.images',
        field: '',
        upstreamStatus: 429,
        upstreamCode: 'rate_limit_exceeded',
        upstreamMessage: 'Too many requests',
        retryable: true,
      },
    });
    expect(executionDiagnosticFromError(error)).toMatchObject({
      layer: 'upstream_or_engine',
      dialect: 'openai.images',
      upstreamStatus: 429,
    });
    const described = describeRuntimeGenerationError(error);
    expect(described).toContain('Too many requests');
    expect(described).toContain('layer=upstream_or_engine');
    expect(described).toContain('dialect=openai.images');
  });
});


it('the image observer polls a silent subscription and its view signal never cancels', async () => {
  const fake = fakeClient({ neverEndingEvents: true, lookupJob: imageJob(ScenarioJobStatus.RUNNING) });
  const view = new AbortController(); let observations = 0;
  const work = observeRuntimeImageGenerate({ runtime: { ai: fake.client }, jobId: 'job-image-1',
    signal: view.signal, getIntervalMs: 1, onObservation: () => { if (++observations === 3) view.abort(); } });
  const result = await work;
  expect(result).toMatchObject({ ok: false, reason: 'operation-aborted' });
  expect(observations).toBe(3); expect(fake.cancelScenarioJob).not.toHaveBeenCalled();
  expect(fake.submitScenarioJob).not.toHaveBeenCalled();
});

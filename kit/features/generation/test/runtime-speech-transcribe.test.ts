import { describe, expect, it, vi } from 'vitest';
import {
  ExecutionMode,
  ReasonCode,
  ScenarioJobEventType,
  ScenarioJobStatus,
  ScenarioType,
  SpeechTranscriptStatus,
  createNimiError,
  type NimiRuntimeScenarioArtifact,
  type NimiRuntimeScenarioJobClient,
  type ScenarioJob,
} from '@nimiplatform/kit/core/sdk-contract';
import { runRuntimeSpeechTranscribe, type RuntimeSpeechTranscribeInput } from '../src/runtime-speech-transcribe.js';

function transcriptionJob(status: ScenarioJobStatus): ScenarioJob {
  return {
    submissionOutcome: 0, stopOutcome: 0,
    jobId: 'job-transcribe-1', scenarioType: ScenarioType.SPEECH_TRANSCRIBE,
    executionMode: ExecutionMode.ASYNC_JOB, routeDecision: 2, modelResolved: 'stt-runtime', status,
    providerJobId: '', reasonCode: 0, reasonDetail: '', retryCount: 0, artifacts: [], traceId: 'trace-stt-1',
    ignoredExtensions: [], progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
  };
}

const transcriptArtifact: NimiRuntimeScenarioArtifact = {
  artifactId: 'artifact-transcript-1', artifactRole: 0, mimeType: 'text/plain', bytes: new Uint8Array(), uri: '', sha256: '',
  sizeBytes: '12', durationMs: '0', fps: 0, width: 0, height: 0, sampleRateHz: 0, channels: 0, frameCount: '0',
};

function fakeClient(config: {
  submitError?: unknown;
  neverEndingEvents?: boolean;
  lookupJob?: ScenarioJob;
  cancelJob?: ScenarioJob;
} = {}) {
  const submitScenarioJob = vi.fn<NimiRuntimeScenarioJobClient['submitScenarioJob']>(async () => {
    if (config.submitError) throw config.submitError;
    return { job: transcriptionJob(ScenarioJobStatus.RUNNING) };
  });
  const getScenarioJob = vi.fn<NimiRuntimeScenarioJobClient['getScenarioJob']>(async () => ({
    job: (cancelScenarioJob.mock.calls.length ? config.cancelJob : undefined) ?? config.lookupJob ?? transcriptionJob(ScenarioJobStatus.COMPLETED),
    result: { oneofKind: undefined },
  }));
  const cancelScenarioJob = vi.fn<NimiRuntimeScenarioJobClient['cancelScenarioJob']>(async () => ({
    ...(config.cancelJob ? { job: config.cancelJob } : {}),
  }));
  const subscribeScenarioJobEvents = vi.fn<NimiRuntimeScenarioJobClient['subscribeScenarioJobEvents']>(() => ({
    [Symbol.asyncIterator]() {
      let emitted = false;
      return { async next() {
        if (config.neverEndingEvents) return new Promise<never>(() => {});
        if (emitted) return { done: true as const, value: undefined };
        emitted = true;
        return { done: false as const, value: {
          eventType: ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED, sequence: '1', traceId: '',
          job: transcriptionJob(ScenarioJobStatus.COMPLETED),
        } };
      } };
    },
  }));
  const getScenarioArtifacts = vi.fn<NimiRuntimeScenarioJobClient['getScenarioArtifacts']>(async () => ({
    jobId: 'job-transcribe-1', artifacts: [transcriptArtifact], traceId: 'trace-stt-1',
    output: { output: { oneofKind: 'speechTranscribe' as const, speechTranscribe: {
      text: 'hello transcript', artifacts: [transcriptArtifact], transcription: { status: SpeechTranscriptStatus.TRANSCRIBED, text: 'hello transcript', language: 'en', words: [{ text: 'hello', startSeconds: 0.1, endSeconds: 0.4 }, { text: 'transcript', startSeconds: 0.6, endSeconds: 1.2 }] },
    } } },
  }));
  return {
    client: { submitScenarioJob, getScenarioJob, cancelScenarioJob, subscribeScenarioJobEvents, getScenarioArtifacts },
    submitScenarioJob, cancelScenarioJob,
  };
}

function input(client: NimiRuntimeScenarioJobClient, overrides: Partial<RuntimeSpeechTranscribeInput> = {}): RuntimeSpeechTranscribeInput {
  return {
    runtime: { ai: client }, appId: 'app.test',
    inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'artifact-audio-input-1' } }],
    mimeType: 'audio/wav',
    scenarioId: 'transcribe-1', subjectUserId: 'user.test', surfaceId: 'test', ...overrides,
  };
}

describe('runRuntimeSpeechTranscribe', () => {
  it('retains actual typed word timing in the feature result', async () => {
    const result = await runRuntimeSpeechTranscribe(input(fakeClient().client, { timestamps: true }));
    expect(result.ok && result.output.transcription?.words[1].startSeconds).toBe(0.6);
    expect(result.ok && result.output.transcription?.language).toBe('en');
  });
  it('submits owner-driven transcription and projects transcript text', async () => {
    const fake = fakeClient();
    const onJobUpdate = vi.fn();
    const request = input(fake.client, { language: 'en', timestamps: true, onJobUpdate });

    const result = await runRuntimeSpeechTranscribe(request);

    expect(Object.keys(request)).not.toEqual(expect.arrayContaining(['config', 'binding', 'model', 'route', 'targetRef']));
    const [runtimeRequest] = fake.submitScenarioJob.mock.calls[0]!;
    expect(runtimeRequest).toMatchObject({ scenarioType: ScenarioType.SPEECH_TRANSCRIBE, executionMode: ExecutionMode.ASYNC_JOB });
    const spec = runtimeRequest.spec?.spec;
    if (spec?.oneofKind !== 'speechTranscribe') throw new Error('expected speechTranscribe spec');
    expect(spec.speechTranscribe.mimeType).toBe('audio/wav');
    expect(spec.speechTranscribe.inputs).toEqual([
      expect.objectContaining({ ref: { source: { oneofKind: 'artifactId', artifactId: 'artifact-audio-input-1' }, displayName: '' } }),
    ]);
    expect(onJobUpdate).toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true, capabilityId: 'audio.transcribe', message: 'hello transcript',
      output: { kind: 'transcript', text: 'hello transcript', jobId: 'job-transcribe-1', jobStatus: 'COMPLETED', artifactCount: 1 },
      trace: { traceId: 'trace-stt-1', modelResolved: 'stt-runtime', routeDecision: 'CLOUD' },
    });
  });

  it('passes URL audio to Runtime without fetching it in Kit', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const fake = fakeClient();
    const result = await runRuntimeSpeechTranscribe(input(fake.client, {
      inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://cdn.example.test/audio.wav' } }],
      mimeType: 'audio/wav',
    }));
    expect(result.ok).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('maps typed principal and invalid-input failures', async () => {
    const principal = fakeClient({ submitError: createNimiError({
      message: 'denied', reasonCode: ReasonCode.PRINCIPAL_UNAUTHORIZED, actionHint: 'reauthenticate', source: 'runtime',
    }) });
    expect(await runRuntimeSpeechTranscribe(input(principal.client))).toMatchObject({ ok: false, reason: 'principal-unauthorized' });

    const invalid = fakeClient();
    expect(await runRuntimeSpeechTranscribe(input(invalid.client, { inputs: [] }))).toMatchObject({
      ok: false, reason: 'input-invalid',
    });
    expect(invalid.submitScenarioJob).not.toHaveBeenCalled();
  });

  it('aborts and cancels the runtime job', async () => {
    const fake = fakeClient({
      neverEndingEvents: true,
      lookupJob: transcriptionJob(ScenarioJobStatus.RUNNING),
      cancelJob: transcriptionJob(ScenarioJobStatus.CANCELED),
    });
    const controller = new AbortController();
    const pending = runRuntimeSpeechTranscribe(input(fake.client, {
      signal: controller.signal, abortReason: 'stop transcription',
    }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, reason: 'runtime-canceled' });
    expect(fake.cancelScenarioJob).toHaveBeenCalledTimes(1);
    expect(fake.cancelScenarioJob.mock.calls[0]?.[0]).toMatchObject({ jobId: 'job-transcribe-1', reason: 'stop transcription' });
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  ExecutionMode,
  MediaInputRole,
  MediaKind,
  ScenarioJobEventType,
  ScenarioJobStatus,
  ScenarioType,
  type NimiProtectedLocalScenarioJobClient,
  type ScenarioJob,
} from '@nimiplatform/kit/core/sdk-contract';
import { runRuntimeMusicGenerate } from '../src/runtime-music-generate.js';

const generation = { mixArtifactId: 'artifact-music-1', termination: 3, audioInfo: { sampleRateHz: 48000, channels: 2, frameCount: '960000', durationMs: '20000' }, generatedScore: { artifactId: 'artifact-score-1', format: 1, origin: 1, truncated: false } };

function musicJob(status: ScenarioJobStatus): ScenarioJob {
  return { ...(status === ScenarioJobStatus.COMPLETED ? { musicGeneration: generation } : {}), submissionOutcome: 0, stopOutcome: 0,
    jobId: 'job-music-1', scenarioType: ScenarioType.MUSIC_GENERATE, executionMode: ExecutionMode.ASYNC_JOB, routeDecision: 1, modelResolved: 'MiniMax-Music3', status, providerJobId: '', reasonCode: 0, reasonDetail: '', retryCount: 0, artifacts: [], traceId: 'trace-music-1', ignoredExtensions: [], progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0 };
}

function protectedMusicClient() {
  const submitScenarioJob = vi.fn<NimiProtectedLocalScenarioJobClient['submitScenarioJob']>(async () => ({ job: musicJob(ScenarioJobStatus.SUBMITTED) }));
  const getScenarioJob = vi.fn<NimiProtectedLocalScenarioJobClient['getScenarioJob']>(async () => ({ job: musicJob(ScenarioJobStatus.COMPLETED), result: { oneofKind: undefined } }));
  const cancelScenarioJob = vi.fn<NimiProtectedLocalScenarioJobClient['cancelScenarioJob']>(async () => ({}));
  const subscribeScenarioJobEvents = vi.fn<NimiProtectedLocalScenarioJobClient['subscribeScenarioJobEvents']>(() => ({ async *[Symbol.asyncIterator]() { yield { eventType: ScenarioJobEventType.SCENARIO_JOB_EVENT_COMPLETED, sequence: '1', traceId: 'trace-music-1', job: musicJob(ScenarioJobStatus.COMPLETED) }; } }));
  const artifact = { artifactId: 'artifact-music-1', artifactRole: 0, mimeType: 'audio/wav', bytes: new Uint8Array(), uri: '', sha256: 'abc', sizeBytes: '7680058', durationMs: '20000', frameCount: '960000', fps: 0, width: 0, height: 0, sampleRateHz: 48000, channels: 2 };
  const score = { ...artifact, artifactId: 'artifact-score-1', mimeType: 'text/vnd.abc', sizeBytes: '659', durationMs: '0', frameCount: '0', sampleRateHz: 0, channels: 0 };
  const getScenarioArtifacts = vi.fn<NimiProtectedLocalScenarioJobClient['getScenarioArtifacts']>(async () => ({ jobId: 'job-music-1', artifacts: [artifact, score], traceId: 'trace-music-1', output: { output: { oneofKind: 'musicGenerate', musicGenerate: { artifacts: [artifact, score] } } } }));
  const client: NimiProtectedLocalScenarioJobClient = { terminalVoiceAssetProjection: 'protected-local', submitScenarioJob, getScenarioJob, cancelScenarioJob, subscribeScenarioJobEvents, getScenarioArtifacts };
  return { client, submitScenarioJob };
}

describe('runRuntimeMusicGenerate', () => {
  it('preserves the owned video condition in the actual submitted request', async () => {
    const { client, submitScenarioJob } = protectedMusicClient();
    submitScenarioJob.mockRejectedValueOnce(new Error('transport boundary reached'));
    const videoReference = { artifactId: 'owned-video' };
    await runRuntimeMusicGenerate({ runtime: { ai: client }, appId: 'app.test', prompt: 'Quiet soundtrack', lyrics: '',
      videoReference, scenarioId: 'video-music', surfaceId: 'lab' });
    const spec = submitScenarioJob.mock.calls[0]?.[0].spec?.spec;
    expect(spec?.oneofKind).toBe('musicGenerate');
    if (spec?.oneofKind === 'musicGenerate') {
      expect(spec.musicGenerate.inputs).toMatchObject([{
        role: MediaInputRole.REFERENCE,
        mediaKind: MediaKind.VIDEO,
        ref: { source: { oneofKind: 'artifactId', artifactId: 'owned-video' } },
      }]);
    }
    expect(videoReference).toEqual({ artifactId: 'owned-video' });
    submitScenarioJob.mockClear();
    const invalid = await runRuntimeMusicGenerate({ runtime: { ai: client }, appId: 'app.test', prompt: 'Quiet soundtrack', lyrics: '',
      videoReference: { artifactId: '' }, scenarioId: 'video-music', surfaceId: 'lab' });
    expect(invalid.ok).toBe(false);
    expect(submitScenarioJob).not.toHaveBeenCalled();
  });

  it('keeps both artifacts and the typed termination through the protected async carrier', async () => {
    const { client, submitScenarioJob } = protectedMusicClient();
    const result = await runRuntimeMusicGenerate({ runtime: { ai: client }, appId: 'app.test', subjectUserId: 'user.test', prompt: 'bright synth-pop', lyrics: '[Verse]\nCity lights are waking.', durationSeconds: 120, scenarioId: 'music-1', surfaceId: 'lab' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output.firstArtifact).toMatchObject({ artifactId: 'artifact-music-1', mimeType: 'audio/wav', sampleRateHz: 48000, channels: 2 });
    expect(result.output.artifactCount).toBe(2);
    expect(result.output.generation.termination).toBe('budget-limit');
    expect(result.output.generation.generatedScore?.artifactId).toBe('artifact-score-1');
    expect(result.output.jobStatus).toBe('COMPLETED');
    const request = submitScenarioJob.mock.calls[0]?.[0];
    expect(request?.scenarioType).toBe(ScenarioType.MUSIC_GENERATE);
    expect(request?.executionMode).toBe(ExecutionMode.ASYNC_JOB);
    expect(request?.extensions).toEqual([]);
    expect(request?.spec?.spec).toEqual({ oneofKind: 'musicGenerate', musicGenerate: { prompt: 'bright synth-pop', negativePrompt: '', lyrics: '[Verse]\nCity lights are waking.', style: '', title: '', durationSeconds: 120, instrumental: false, scoreConditioning: 0, returnGeneratedScore: false, seed: undefined, inputs: [] } });
  });

  it('returns typed input-invalid before contacting Runtime for empty music input', async () => {
    const { client, submitScenarioJob } = protectedMusicClient();
    const result = await runRuntimeMusicGenerate({ runtime: { ai: client }, appId: 'app.test', prompt: '', lyrics: '[Verse]\nLyrics', scenarioId: 'music-invalid', surfaceId: 'lab' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('input-invalid');
    expect(result.error.reasonCode).toBe('SDK_LOCAL_APP_INPUT_INVALID');
    expect(submitScenarioJob).not.toHaveBeenCalled();
  });
});

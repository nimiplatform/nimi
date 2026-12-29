import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OpenLocalAppSessionRequest,
  OpenLocalAppSessionResponse,
  RenewLocalAppSessionRequest,
} from '../../core-generated/runtime-protobuf/runtime/v1/auth.js';
import { Timestamp } from '../../core-generated/runtime-protobuf/google/protobuf/timestamp.js';
import { projectRealmChatMessage } from './local-app-runtime-platform-realm-realtime.js';
import { MediaInputRole, MediaKind } from '../../core-generated/runtime-protobuf/runtime/v1/common.js';
import { ArtifactRole, LocalAppScenarioJob } from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import {
  ExecutionMode,
  FaceSwapNoFacePolicy,
  ScenarioJobStatus,
  ScenarioType,
  VoiceAssetStatus,
  VoiceCreationSource,
  VoiceReferenceKind,
  type SubmitScenarioJobRequest,
} from '../../core-generated/runtime-typed-client.js';
import {
  buildNimiRuntimeGenerationSubmitRequest,
  createNimiVideoGenerationScenario,
} from '../../features/generation/index.js';
import { runNimiRuntimeImageGeneration } from '../../features/generation/runtime-image-generation.js';
import { runNimiRuntimeScenarioJob } from '../../runtime/scenario-jobs.js';
import {
  createNimiLocalAppClient,
  createNimiLocalAppRuntimeScenarioJobClient,
  type NimiLocalAppAgentHandle,
  type NimiLocalAppStandardShell,
} from './local-app-runtime-platform.js';
import { createNimiLocalAppAIConsumptionRuntimeClient, createNimiLocalAppVoiceAssetsClient, createNimiLocalAppVoiceAssetsRuntimeClient, type NimiLocalAppAIConsumptionRuntime } from './local-app-runtime-platform-ai.js';

test('local-only transcription reaches Runtime with top-level RoutePolicyConstraint.LOCAL_ONLY', async () => {
  const calls: unknown[] = [];
  const terminal = new Error('stop after observing the wire request');
  const runtime = {
    async submitLocalAppScenarioJob(request: unknown) {
      calls.push(request);
      throw terminal;
    },
  } as unknown as NimiLocalAppAIConsumptionRuntime;
  const client = createNimiLocalAppAIConsumptionRuntimeClient(runtime);
  await assert.rejects(client.scenarioJobs.submit({
    type: 'speech-transcribe', mimeType: 'audio/wav', language: 'zh', timestamps: true,
    prompt: '', responseFormat: '', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'audio-source-1' } }],
  }, { routePolicy: 'local-only', selection: { slotId: 'fast' } }), terminal);
  assert.deepEqual(calls, [{
    clientSubmissionId: '',
    selection: { slotId: 'fast', expectedRevision: '', expectedLocalLoadoutRef: '', expectedLocalLoadoutRevision: '' },
    routePolicy: 1,
    spec: { oneofKind: 'speechTranscribe', speechTranscribe: {
      mimeType: 'audio/wav', language: 'zh', timestamps: true,
      prompt: '', responseFormat: '',
      inputs: [{
        role: MediaInputRole.SOURCE,
        mediaKind: MediaKind.AUDIO,
        ref: { source: { oneofKind: 'artifactId', artifactId: 'audio-source-1' }, displayName: '' },
      }],
    } },
  }]);
});

test('image analysis keeps the source and convention and exposes only complete landmark results', async () => {
  const shell = standardShell([]);
  const inputs: unknown[] = [];
  const baseJob = { jobId: 'analysis', progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'test', createdAt: null, updatedAt: null };
  let handResult: unknown = { imageArtifactId: 'hand', width: 100, height: 80, hands: [{ joints: Array.from({ length: 21 }, (_, i) => ({ x: i, y: i + 1 })) }] };
  const client = createNimiLocalAppClient({ standardShell: { ...shell, ai: { ...shell.ai, scenarioJobs: { ...shell.ai.scenarioJobs,
    async submit(spec) { inputs.push(spec); return { job: { ...baseJob, scenarioType: 'image-normal-map', status: 'submitted' } }; },
    async get() { return { asset: null, voiceReference: null, job: { ...baseJob, scenarioType: 'vision-hand-landmarks', status: 'completed', handLandmarks: handResult } }; },
  } } } });
  const spec = { type: 'image-normal-map' as const, imageArtifactId: 'texture', convention: 'directx' as const, strength: 0.5 };
  await client.ai.scenarioJobs.submit(spec);
  assert.deepEqual(inputs, [spec]);
  const defaults = { type: 'image-normal-map' as const, imageArtifactId: 'texture' };
  await client.ai.scenarioJobs.submit(defaults);
  assert.deepEqual(inputs[1], defaults);
  await assert.rejects(client.ai.scenarioJobs.submit({ ...spec, strength: 2.5 }));
  const observed = await client.ai.scenarioJobs.get('analysis');
  assert.equal(observed.job.handLandmarks?.hands[0]?.joints.length, 21);
  handResult = { imageArtifactId: 'hand', width: 100, height: 80, hands: [{ joints: [] }] };
  await assert.rejects(client.ai.scenarioJobs.get('analysis'));
});

test('face tracking round-trips one owned video and its display name through both Runtime adapters', async () => {
  const captured: unknown[] = [];
  const job = LocalAppScenarioJob.create({
    jobId: 'motion-job', scenarioType: ScenarioType.VISION_FACE_TRACK, status: ScenarioJobStatus.SUBMITTED,
  });
  const runtime = {
    async submitLocalAppScenarioJob(request: { spec: unknown }) {
      captured.push(request.spec);
      return { job };
    },
  } as unknown as NimiLocalAppAIConsumptionRuntime;
  const client = createNimiLocalAppAIConsumptionRuntimeClient(runtime);
  const source = { role: 'source', mediaKind: 'video', ref: { artifactId: 'owned', displayName: 'clip.mp4' } } as const;
  const spec = { type: 'vision-face-track', inputs: [source] } as const;
  assert.equal((await client.scenarioJobs.submit(spec)).job.scenarioType, spec.type);
  const wire = { role: MediaInputRole.SOURCE, mediaKind: MediaKind.VIDEO,
    ref: { displayName: 'clip.mp4', source: { oneofKind: 'artifactId' as const, artifactId: 'owned' } } };
  const body = { oneofKind: 'visionFaceTrack' as const, visionFaceTrack: { inputs: [wire] } };
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client);
  const request: SubmitScenarioJobRequest = {
    scenarioType: ScenarioType.VISION_FACE_TRACK, executionMode: ExecutionMode.ASYNC_JOB,
    spec: { spec: body }, requestId: '', idempotencyKey: '', labels: {}, extensions: [],
  };
  assert.equal((await adapter.submitScenarioJob(request)).job?.scenarioType, ScenarioType.VISION_FACE_TRACK);
  for (const inputs of [
    [], [source, source], [{ ...source, role: 'performance' }], [{ ...source, mediaKind: 'image' }],
    [{ ...source, ref: { httpsUrl: 'https://example.org/clip.mp4' } }], [{ ...source, attributes: {} }],
  ]) {
    await assert.rejects(client.scenarioJobs.submit({ ...spec, inputs } as never));
  }
  await assert.rejects(adapter.submitScenarioJob({ ...request, scenarioType: ScenarioType.VISION_HEAD_RECONSTRUCT }));
  await assert.rejects(adapter.submitScenarioJob({
    ...request, spec: { spec: { ...body, visionFaceTrack: { inputs: [{ ...wire, attributes: {
      controlType: 0, transcriptText: '', worldProjection: 0, scoreFormat: 0,
    } }] } } },
  }));
  assert.deepEqual(captured, [body, body]);
});

test('face tracking requires an exact JSON artifact and bounded summary only on completion', async () => {
  const summary = { frameCount: 500, trackedCount: 239, durationMs: '10031' };
  const motion = {
    artifactId: 'motion', artifactRole: ArtifactRole.PRIMARY, mimeType: 'application/json',
    sizeBytes: String(17 * 1024 * 1024), sha256: 'a'.repeat(64),
  };
  const job = LocalAppScenarioJob.create({
    jobId: 'tracking-job', scenarioType: ScenarioType.VISION_FACE_TRACK, status: ScenarioJobStatus.COMPLETED,
    artifacts: [motion], faceTrackSummary: summary,
  });
  const runtime = { async getLocalAppScenarioJob() { return { job }; } } as unknown as NimiLocalAppAIConsumptionRuntime;
  const client = createNimiLocalAppAIConsumptionRuntimeClient(runtime);
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client);
  const get = () => client.scenarioJobs.get(job.jobId);
  assert.deepEqual((await get()).job.faceTrackSummary, { ...summary, durationMs: 10031 });
  assert.deepEqual((await adapter.getScenarioJob({ jobId: job.jobId })).job?.faceTrackSummary, summary);
  const result = await adapter.getScenarioArtifacts({ jobId: job.jobId });
  assert.equal(result.artifacts[0]?.artifactRole, ArtifactRole.PRIMARY);
  assert.equal(result.artifacts[0]?.mimeType, 'application/json');
  assert.equal(result.artifacts[0]?.frameCount, '0');
  assert.equal(result.output, undefined);
  for (const invalid of [
    undefined, { ...summary, frameCount: 2 ** 32 }, { ...summary, trackedCount: 0 },
    { ...summary, trackedCount: summary.frameCount + 1 }, { ...summary, durationMs: '0' }, { ...summary, durationMs: '9007199254740992' },
  ]) {
    job.faceTrackSummary = invalid;
    await assert.rejects(get);
  }
  job.faceTrackSummary = summary;
  const [artifact] = job.artifacts;
  assert.ok(artifact);
  for (const invalid of [
    [], [artifact, artifact], [{ ...artifact, artifactRole: ArtifactRole.PREVIEW }], [{ ...artifact, mimeType: 'model/gltf-binary' }],
    [{ ...artifact, sizeBytes: '0' }], [{ ...artifact, sha256: '' }],
  ]) {
    job.artifacts = invalid;
    await assert.rejects(get);
  }
  job.status = ScenarioJobStatus.RUNNING;
  job.artifacts = [];
  await assert.rejects(get);
  job.faceTrackSummary = undefined;
  assert.equal((await get()).job.faceTrackSummary, undefined);
  job.artifacts = [artifact];
  await assert.rejects(get);
});

test('head reconstruction passes one owned photo through both Runtime adapters', async () => {
  const captured: unknown[] = [];
  const job = LocalAppScenarioJob.create({
    jobId: 'head-job', scenarioType: ScenarioType.VISION_HEAD_RECONSTRUCT, status: ScenarioJobStatus.SUBMITTED,
  });
  const runtime = {
    async submitLocalAppScenarioJob(request: { spec: unknown }) {
      captured.push(request.spec);
      return { job };
    },
  } as unknown as NimiLocalAppAIConsumptionRuntime;
  const client = createNimiLocalAppAIConsumptionRuntimeClient(runtime);
  const source = { role: 'source', mediaKind: 'image', ref: { artifactId: 'owned', displayName: 'portrait.jpg' } } as const;
  const spec = { type: 'vision-head-reconstruct', inputs: [source] } as const;
  const submitted = await client.scenarioJobs.submit(spec);
  assert.equal(submitted.job.scenarioType, spec.type);
  const wire = { role: MediaInputRole.SOURCE, mediaKind: MediaKind.IMAGE,
    ref: { displayName: 'portrait.jpg', source: { oneofKind: 'artifactId' as const, artifactId: 'owned' } } };
  const body = { oneofKind: 'visionHeadReconstruct' as const, visionHeadReconstruct: { inputs: [wire] } };
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client);
  const request: SubmitScenarioJobRequest = {
    scenarioType: ScenarioType.VISION_HEAD_RECONSTRUCT, executionMode: ExecutionMode.ASYNC_JOB,
    spec: { spec: body }, requestId: '', idempotencyKey: '', labels: {}, extensions: [],
  };
  const result = await adapter.submitScenarioJob(request);
  assert.equal(result.job?.scenarioType, ScenarioType.VISION_HEAD_RECONSTRUCT);
  for (const inputs of [
    [], [source, source], [{ ...source, role: 'reference' }], [{ ...source, mediaKind: 'video' }],
    [{ ...source, ref: { httpsUrl: 'https://example.org/portrait.jpg' } }],
    [{ ...source, attributes: {} }], [{ ...source, attributes: null }],
  ]) {
    await assert.rejects(client.scenarioJobs.submit({ ...spec, inputs } as never));
  }
  await assert.rejects(adapter.submitScenarioJob({ ...request, scenarioType: ScenarioType.IMAGE_UPSCALE }));
  await assert.rejects(adapter.submitScenarioJob({
    ...request, spec: { spec: { ...body, visionHeadReconstruct: { inputs: [{ ...wire, attributes: {
      controlType: 0, transcriptText: '', worldProjection: 0, scoreFormat: 0,
    } }] } } },
  }));
  assert.deepEqual(captured, [body, body]);
});

test('head reconstruction exposes exactly one completed GLB as a generic primary artifact', async () => {
  const glb = {
    artifactId: 'head', artifactRole: ArtifactRole.PRIMARY, mimeType: 'model/gltf-binary',
    sizeBytes: String(65 * 1024 * 1024), sha256: 'f'.repeat(64),
  };
  const job = LocalAppScenarioJob.create({
    jobId: 'head-job', scenarioType: ScenarioType.VISION_HEAD_RECONSTRUCT, status: ScenarioJobStatus.COMPLETED,
    artifacts: [glb],
  });
  const runtime = { async getLocalAppScenarioJob() { return { job }; } } as unknown as NimiLocalAppAIConsumptionRuntime;
  const client = createNimiLocalAppAIConsumptionRuntimeClient(runtime);
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client);
  const projected = await client.scenarioJobs.get(job.jobId);
  assert.equal(projected.job.artifacts[0]?.artifactRole, 'primary');
  const result = await adapter.getScenarioArtifacts({ jobId: job.jobId });
  assert.equal(result.artifacts[0]?.mimeType, glb.mimeType);
  assert.equal(result.artifacts[0]?.sha256, glb.sha256);
  assert.equal(result.artifacts[0]?.sizeBytes, glb.sizeBytes);
  assert.equal(result.output, undefined);
  const [head] = job.artifacts;
  assert.ok(head);
  for (const invalid of [
    [], [head, head], [{ ...head, artifactRole: ArtifactRole.PREVIEW }], [{ ...head, mimeType: 'image/png' }],
    [{ ...head, sizeBytes: '0' }],
    [{ ...head, sha256: 'g'.repeat(64) }], [{ ...head, sha256: '' }],
  ]) {
    job.artifacts = invalid;
    await assert.rejects(client.scenarioJobs.get(job.jobId));
  }
  job.status = ScenarioJobStatus.FAILED;
  job.artifacts = [head];
  await assert.rejects(client.scenarioJobs.get(job.jobId));
  job.artifacts = [];
  assert.equal((await client.scenarioJobs.get(job.jobId)).job.status, 'failed');
});

for (const type of ['image-upscale', 'video-upscale'] as const) {
  test(`${type} keeps one owned source and exact scale through the Runtime adapter`, async () => {
    const base = standardShell([]);
    const captured: unknown[] = [];
    const job = { jobId: 'upscale-job', scenarioType: type, status: 'submitted' as const,
      progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: '', reasonDetail: '', artifacts: [], traceId: '',
      createdAt: null, updatedAt: null };
    const client = createNimiLocalAppClient({ standardShell: {
      ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
        async submit(spec) { captured.push(spec); return { job }; },
      } },
    } });
    const inputs = [{ role: 'source' as const, mediaKind: type === 'image-upscale' ? 'image' as const : 'video' as const, ref: { artifactId: 'owned-source' } }];
    const wireInputs = [{ role: MediaInputRole.SOURCE, mediaKind: type === 'image-upscale' ? MediaKind.IMAGE : MediaKind.VIDEO,
      ref: { displayName: '', source: { oneofKind: 'artifactId' as const, artifactId: 'owned-source' } } }];
    const spec = { type, inputs, scale: 2 as const, seed: 0 };
    assert.equal((await client.ai.scenarioJobs.submit(spec)).job.scenarioType, type);
    const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
    const request: Parameters<typeof adapter.submitScenarioJob>[0] = {
      scenarioType: type === 'image-upscale' ? ScenarioType.IMAGE_UPSCALE : ScenarioType.VIDEO_UPSCALE,
      executionMode: ExecutionMode.ASYNC_JOB,
      spec: { spec: type === 'image-upscale'
        ? { oneofKind: 'imageUpscale', imageUpscale: { inputs: wireInputs, scale: 2, seed: '0', targetResolution: '' } }
        : { oneofKind: 'videoUpscale', videoUpscale: { inputs: wireInputs, scale: 2, seed: '0', targetResolution: '' } } },
      requestId: '', idempotencyKey: '', labels: {}, extensions: [],
    };
    await adapter.submitScenarioJob(request);
    const mixedSource = { inputs: [...wireInputs, { ...wireInputs[0]!, ref: { displayName: '', source: { oneofKind: 'httpsUrl' as const, httpsUrl: 'https://media.example/source.mp4' } } }], scale: 2, targetResolution: '' };
    await assert.rejects(() => adapter.submitScenarioJob({
      ...request,
      spec: { spec: type === 'image-upscale'
        ? { oneofKind: 'imageUpscale', imageUpscale: mixedSource }
        : { oneofKind: 'videoUpscale', videoUpscale: mixedSource } },
    }));
    if (type === 'image-upscale') {
      await assert.rejects(() => adapter.submitScenarioJob({
        ...request,
        spec: { spec: { oneofKind: 'imageUpscale', imageUpscale: { inputs: wireInputs, scale: 2, targetResolution: '4K' } } },
      }));
    }
    await assert.rejects(() => adapter.submitScenarioJob({
      ...request,
      scenarioType: type === 'image-upscale' ? ScenarioType.VIDEO_UPSCALE : ScenarioType.IMAGE_UPSCALE,
    }), /scenario type/i);
    assert.deepEqual(captured, [spec, spec]);
    const withoutSeed = { type, inputs, scale: 2 as const };
    await client.ai.scenarioJobs.submit(withoutSeed);
    await adapter.submitScenarioJob({
      scenarioType: type === 'image-upscale' ? ScenarioType.IMAGE_UPSCALE : ScenarioType.VIDEO_UPSCALE,
      executionMode: ExecutionMode.ASYNC_JOB,
      spec: { spec: type === 'image-upscale'
        ? { oneofKind: 'imageUpscale', imageUpscale: { inputs: wireInputs, scale: 2, targetResolution: '' } }
        : { oneofKind: 'videoUpscale', videoUpscale: { inputs: wireInputs, scale: 2, targetResolution: '' } } },
      requestId: '', idempotencyKey: '', labels: {}, extensions: [],
    });
    assert.deepEqual(captured.slice(2), [withoutSeed, withoutSeed]);
    for (const invalid of [{ ...spec, scale: 3 }, { ...spec, seed: -1 }, { ...spec, inputs: [] }, { ...spec, modelPath: '/unowned/model' }]) {
      await assert.rejects(() => client.ai.scenarioJobs.submit(invalid as never));
    }
    assert.equal(captured.length, 4);
  });
}

test('protected speaker representation carries complete input and terminal vector space without authority selectors', async () => {
  const base = standardShell([]);
  let calls = 0;
  let result: unknown = { vector: [0.25, -0.75], spaceId: 'speaker-actual-fixture-space' };
  const job = () => ({ jobId: 'speaker-job', scenarioType: 'audio-speaker-embed', status: 'completed',
    progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: 'ACTION_EXECUTED', reasonDetail: '',
    artifacts: [], traceId: 'trace', createdAt: null, updatedAt: null, speakerEmbedding: result });
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async submit(spec) { calls++; assert.equal(spec.type, 'audio-speaker-embed');
      if (spec.type === 'audio-speaker-embed') assert.deepEqual(spec.inputs, [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio' } }]);
      return { job: job() };
    }, async get() { return { job: job(), asset: null, voiceReference: null }; },
  } } } });
  const spec = { type: 'audio-speaker-embed' as const, mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio' as const, ref: { artifactId: 'owned-audio' } }] };
  assert.deepEqual((await client.ai.scenarioJobs.submit(spec)).job.speakerEmbedding, result);
  assert.deepEqual((await client.ai.scenarioJobs.get('speaker-job')).job.speakerEmbedding, result);
  for (const invalid of [{ vector: [], spaceId: 'space' }, { vector: [0, 0], spaceId: 'space' }, { vector: [NaN], spaceId: 'space' }, { vector: [1], spaceId: '' }, { vector: [1], spaceId: 'space', person: 'fake' }]) {
    result = invalid; await assert.rejects(client.ai.scenarioJobs.get('speaker-job'));
  }
  await assert.rejects(client.ai.scenarioJobs.submit({ ...spec, model: 'private' } as never));
  assert.equal(calls, 1);
});

test('Runtime-style speaker Job adapter projects each original source and the typed persisted result', async () => {
  const base = standardShell([]); const calls: unknown[] = [];
  const speakerEmbedding = { vector: [0.125, -0.625], spaceId: 'speaker-declared-fixture' };
  const job = { jobId: 'speaker-job', scenarioType: 'audio-speaker-embed', status: 'completed',
    progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '',
    artifacts: [], traceId: 'trace', createdAt: null, updatedAt: null, speakerEmbedding };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async submit(spec) { calls.push(spec); return { job }; },
    async get() { return { job, asset: null, voiceReference: null }; },
  } } } });
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  const sources = [
    { inputs: [{ role: MediaInputRole.SOURCE, mediaKind: MediaKind.AUDIO, ref: { source: { oneofKind: 'httpsUrl' as const, httpsUrl: 'https://assets.example.test/speaker.wav' }, displayName: '' } }] },
    { inputs: [{ role: MediaInputRole.SOURCE, mediaKind: MediaKind.AUDIO, ref: { source: { oneofKind: 'artifactId' as const, artifactId: 'owned-audio' }, displayName: '' }, attributes: { controlType: 0, transcriptText: '', worldProjection: 0, scoreFormat: 0, audioRange: { startFrame: '57600001', endFrame: '57616001' } } }] },
  ];
  for (const source of sources) {
    await adapter.submitScenarioJob({ scenarioType: ScenarioType.AUDIO_SPEAKER_EMBED, executionMode: ExecutionMode.ASYNC_JOB,
      spec: { spec: { oneofKind: 'audioSpeakerEmbed', audioSpeakerEmbed: { mimeType: 'audio/wav', ...source } } },
      requestId: '', idempotencyKey: '', labels: {}, extensions: [] });
  }
  assert.deepEqual(calls, [
    { type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://assets.example.test/speaker.wav' } }] },
    { type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio' }, attributes: { audioRange: { startFrame: '57600001', endFrame: '57616001' } } }] },
  ]);
  const output = await adapter.getScenarioArtifacts({ jobId: 'speaker-job' });
  assert.deepEqual(output.output?.output, { oneofKind: 'audioSpeakerEmbed', audioSpeakerEmbed: { vector: { values: speakerEmbedding.vector }, spaceId: speakerEmbedding.spaceId } });
  await assert.rejects(adapter.submitScenarioJob({ scenarioType: ScenarioType.SPEECH_TRANSCRIBE, executionMode: ExecutionMode.ASYNC_JOB,
    spec: { spec: { oneofKind: 'audioSpeakerEmbed', audioSpeakerEmbed: { mimeType: 'audio/wav', ...sources[0] } } }, requestId: '', idempotencyKey: '', labels: {}, extensions: [] }));
  assert.equal(calls.length, 2);
  for (const invalidInputs of [
    [],
    [{ role: MediaInputRole.UNSPECIFIED, mediaKind: MediaKind.AUDIO, ref: { source: { oneofKind: 'artifactId' as const, artifactId: 'owned-audio' }, displayName: '' } }],
    [{ role: MediaInputRole.SOURCE, mediaKind: MediaKind.AUDIO, ref: { source: { oneofKind: undefined }, displayName: '' } }],
  ]) {
    await assert.rejects(adapter.submitScenarioJob({ scenarioType: ScenarioType.AUDIO_SPEAKER_EMBED, executionMode: ExecutionMode.ASYNC_JOB,
      spec: { spec: { oneofKind: 'audioSpeakerEmbed', audioSpeakerEmbed: { mimeType: 'audio/wav', inputs: invalidInputs } } },
      requestId: '', idempotencyKey: '', labels: {}, extensions: [] } as never));
  }
  assert.equal(calls.length, 2);
  await assert.rejects(adapter.submitScenarioJob({ scenarioType: ScenarioType.AUDIO_SPEAKER_EMBED, executionMode: ExecutionMode.ASYNC_JOB,
    spec: { spec: { oneofKind: 'audioSpeakerEmbed', audioSpeakerEmbed: { mimeType: 'audio/wav', ...sources[0], model: 'private-selector' } } },
    requestId: '', idempotencyKey: '', labels: {}, extensions: [] } as never));
  assert.equal(calls.length, 2);
});

test('typed transcription carries source-local speaker intervals through App and Runtime result adapters', async () => {
  const base=standardShell([]);
  let diarization: unknown={status:'diarized',durationSeconds:8,intervals:[{speakerId:'speaker_1',startSeconds:0.6,endSeconds:6.8},{speakerId:'speaker_2',startSeconds:6.5,endSeconds:8}]};
  const transcription=()=>({status:'transcribed',text:'Declared recording fixture.',language:'',words:[],diarization});
  const job=()=>({jobId:'diarized-job',scenarioType:'speech-transcribe',status:'completed',progressPercent:100,progressCurrentStep:1,progressTotalSteps:1,reasonCode:'',reasonDetail:'',artifacts:[],traceId:'trace',createdAt:null,updatedAt:null,transcription:transcription()});
  const client=createNimiLocalAppClient({standardShell:{...base,ai:{...base.ai,scenarioJobs:{...base.ai.scenarioJobs,
    async get(){return {job:job(),asset:null,voiceReference:null};},
  }}}});
  const current=(await client.ai.scenarioJobs.get('diarized-job')).job.transcription;
  assert.deepEqual(current?.diarization,diarization);
  const result=await createNimiLocalAppRuntimeScenarioJobClient(client.ai).getScenarioArtifacts({jobId:'diarized-job'});
  assert.equal(result.output?.output.oneofKind,'speechTranscribe');
  if(result.output?.output.oneofKind==='speechTranscribe') assert.equal(result.output.output.speechTranscribe.transcription?.diarization?.intervals[1]?.endSeconds,8);
  for(const invalid of [
    {status:'diarized',durationSeconds:8,intervals:[]},
    {status:'diarized',durationSeconds:8,intervals:[{speakerId:'speaker_1',startSeconds:7,endSeconds:8.0297}]},
    {status:'no-speakers',durationSeconds:NaN,intervals:[]},
    {status:'diarized',durationSeconds:8,intervals:[{speakerId:'speaker_1',startSeconds:0,endSeconds:1,person:'invented'}]},
  ]) {diarization=invalid;await assert.rejects(client.ai.scenarioJobs.get('diarized-job'));}
});

test('protected embedding captures optional dimensions and rejects mismatched output before delivery', async () => {
  const base = standardShell([]);
  const request = { type: 'text-embed' as const, inputs: ['hello'], dimensions: 2 };
  let calls = 0;
  let width = 2;
  const client = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenario: { async execute(spec) {
      calls++;
      assert.equal(spec.type, 'text-embed');
      if (spec.type !== 'text-embed') throw new Error('expected embedding request');
      assert.equal(spec.dimensions, 2);
      assert.deepEqual(spec.inputs, ['hello']);
      request.dimensions = 3;
      request.inputs.push('later');
      return { output: { type: 'text-embed', vectors: [Array(width).fill(0.25)], spaceId: 'space-short' }, traceId: 'trace' };
    } } },
  } });
  assert.equal((await client.ai.scenario.execute(request)).output.type, 'text-embed');
  for (const dimensions of [0, -1, 1.5, NaN, Infinity, 0x1_0000_0000]) {
    await assert.rejects(client.ai.scenario.execute({ type: 'text-embed', inputs: ['hello'], dimensions }));
  }
  assert.equal(calls, 1);
  width = 3;
  await assert.rejects(client.ai.scenario.execute({ type: 'text-embed', inputs: ['hello'], dimensions: 2 }));
  assert.equal(calls, 2);
});

test('protected embedding keeps retrieval purpose and original text without model protocol knowledge', async () => {
  const base=standardShell([]);
  const seen:unknown[]=[];
  const client=createNimiLocalAppClient({standardShell:{...base,ai:{...base.ai,scenario:{async execute(spec){seen.push(spec);return {output:{type:'text-embed',vectors:[[1,2]],spaceId:'retrieval-space'},traceId:'purpose'};}}}}});
  for(const purpose of ['retrieval-document','retrieval-query'] as const) {
    await client.ai.scenario.execute({type:'text-embed',inputs:['原始文字'],purpose});
  }
  assert.deepEqual(seen,[{type:'text-embed',inputs:['原始文字'],purpose:'retrieval-document'},{type:'text-embed',inputs:['原始文字'],purpose:'retrieval-query'}]);
  await assert.rejects(client.ai.scenario.execute({type:'text-embed',inputs:['text'],purpose:'clustering'} as never));
});

test('protected embedding usage preserves absence and reported zero and refuses malformed counters', async () => {
  const base = standardShell([]);
  const create = (usage: unknown) => createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenario: { async execute() {
      return { output: { type: 'text-embed', vectors: [[0.25, 0.75]], spaceId: 'space-short', ...(usage === undefined ? {} : { usage }) }, traceId: 'trace' };
    } } },
  } });
  const spec = { type: 'text-embed' as const, inputs: ['hello'] };
  const missing = await create(undefined).ai.scenario.execute(spec);
  assert.equal('usage' in missing.output, false);
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const reported = await create(usage).ai.scenario.execute(spec);
  assert.deepEqual((reported.output as { usage: unknown }).usage, usage);
  for (const invalid of [null, {}, { ...usage, totalTokens: 1 }, { ...usage, promptTokens: -1 }, { ...usage, totalTokens: Number.MAX_SAFE_INTEGER + 1 }, { ...usage, computeMs: 0 }]) {
    await assert.rejects(create(invalid).ai.scenario.execute(spec));
  }
});

test('protected embedding rejects inconsistent widths when dimensions are omitted', async () => {
  const base = standardShell([]);
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenario: {
    async execute() { return { output: { type: 'text-embed', vectors: [[1, 2], [3]], spaceId: 'space-short' }, traceId: 'trace' }; },
  } } } });
  await assert.rejects(client.ai.scenario.execute({ type: 'text-embed', inputs: ['hello', 'world'] }));
});

test('voice deletion validates the id and requires an exact confirmed owner result', async () => {
  const calls: string[] = [];
  let response: unknown = { deleted: true };
  const client = createNimiLocalAppVoiceAssetsClient({
    list: async () => ({ assets: [], nextPageToken: '' }),
    delete: async (id) => { calls.push(id); return response; },
  });
  await assert.rejects(client.delete(' voice-id'));
  await assert.rejects(client.delete('x'.repeat(129)));
  await assert.rejects(client.delete({ voiceAssetId: 'voice-id', provider: 'private' } as never));
  assert.equal(calls.length, 0);
  assert.deepEqual(await client.delete('voice-id'), { deleted: true });
  for (const invalid of [{ deleted: false }, {}, { deleted: true, provider: 'private' }]) {
    response = invalid;
    await assert.rejects(client.delete('voice-id'));
  }
  const failure = new Error('provider rejected deletion');
  const failed = createNimiLocalAppVoiceAssetsClient({ list: async () => ({}), delete: async () => { throw failure; } });
  await assert.rejects(failed.delete('voice-id'), (error) => error === failure);
});

test('Job facts and observation issues preserve uncertainty without changing status', async () => {
  const base = standardShell([]);
  let job: Record<string, unknown> = { jobId: 'original-job', scenarioType: 'image-generate', status: 'running',
    submissionOutcome: 'accepted', progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
    reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace', createdAt: null, updatedAt: null };
  const issue = { reasonCode: 'ai-provider-timeout', observedAt: { seconds: '123', nanos: 0 } };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async get() { return { job, observationIssue: issue, asset: null, voiceReference: null }; },
  } } } });
  const observed = await client.ai.scenarioJobs.get('original-job');
  assert.equal(observed.job.status, 'running');
  assert.equal(observed.job.submissionOutcome, 'accepted');
  assert.deepEqual(observed.observationIssue, issue);
  job = { ...job, status: 'canceled', submissionOutcome: 'unknown', stopOutcome: 'confirmed' };
  await assert.rejects(client.ai.scenarioJobs.get('original-job'));
  job.stopOutcome = 'unconfirmed';
  assert.equal((await client.ai.scenarioJobs.get('original-job')).job.stopOutcome, 'unconfirmed');
  job.submissionOutcome = 'provider-pending';
  await assert.rejects(client.ai.scenarioJobs.get('original-job'));
  delete job.submissionOutcome;
  delete job.stopOutcome;
  const historical = await client.ai.scenarioJobs.get('original-job');
  assert.equal(historical.job.submissionOutcome, undefined);
  assert.equal(historical.job.stopOutcome, undefined);
});

test('music action identity survives the shell carrier and lookup never submits', async () => {
  const calls: unknown[] = [];
  const base = standardShell([]);
  const job = { jobId: 'song-job', scenarioType: 'music-generate', status: 'submitted', progressPercent: 0,
    progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace',
    createdAt: null, updatedAt: null };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async submit(spec, options) { calls.push(['submit', spec, options]); return { job: { ...job, scenarioType: spec.type } }; },
    async get(id, action) { calls.push(['get', id, action]); return { job, asset: null, voiceReference: null }; },
  } } } });
  const spec = { type: 'music-generate' as const, prompt: 'warm ballad', lyrics: 'keep the melody' };
  await client.ai.scenarioJobs.submit(spec, { clientSubmissionId: 'song-action-1' });
  assert.equal((calls[0] as unknown[])[2] && ((calls[0] as unknown[])[2] as {clientSubmissionId:string}).clientSubmissionId, 'song-action-1');
  assert.equal((await client.ai.scenarioJobs.lookupSubmission('song-action-1')).job.jobId, 'song-job');
  assert.deepEqual(calls[1], ['get', '', 'song-action-1']);
  for (const id of ['', ' has-space', 'a/b', 'é', 'a'.repeat(129)]) {
    await assert.rejects(client.ai.scenarioJobs.lookupSubmission(id));
    await assert.rejects(client.ai.scenarioJobs.submit(spec, {clientSubmissionId:id}));
  }
  assert.equal(calls.length, 2);
  await client.ai.scenarioJobs.submit({ type:'vision-locate', imageArtifactId:'image-input', query:'center', geometry:'point' }, {clientSubmissionId:'locate-action'});
  assert.deepEqual((calls[2] as unknown[])[2], { clientSubmissionId: 'locate-action' });
  for (const timeoutMs of [0, -1, 1000]) {
    await assert.rejects(client.ai.scenarioJobs.submit(spec, { timeoutMs } as never));
  }
  assert.equal(calls.length, 3);
  await client.ai.scenarioJobs.submit(spec, { clientSubmissionId: 'song-action-2', selection: { slotId: 'fast_slot' }, routePolicy: 'local-only' });
  assert.deepEqual((calls[3] as unknown[])[2], { clientSubmissionId: 'song-action-2', selection: { slotId: 'fast_slot' }, routePolicy: 'local-only' });
  await client.ai.scenarioJobs.submit(spec, { selection: { slotId: 'main' } });
  assert.deepEqual((calls[4] as unknown[])[2], { selection: { slotId: 'main' } });
  for (const badSlot of ['', '1bad', 'Upper', 'a'.repeat(33), '../main']) {
    await assert.rejects(client.ai.scenarioJobs.submit(spec, { selection: { slotId: badSlot } }));
  }
  assert.equal(calls.length, 5);
});

test('image face replacement uses owned artifact Job input and rejects extra selectors', async () => {
  const captured: unknown[] = [];
  const base = standardShell([]);
  const job = {
    jobId: 'face-job-1', scenarioType: 'image-face-swap' as const, status: 'submitted' as const,
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: '',
    reasonDetail: '', artifacts: [], traceId: 'face-trace-1', createdAt: null,
    updatedAt: null,
  };
  const client = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
      async submit(spec) { captured.push(spec); return { job }; },
    } },
  } });
  const spec = { type: 'image-face-swap' as const, referenceImageArtifactId: 'reference-1', targetImageArtifactId: 'target-1' };
  assert.equal((await client.ai.scenarioJobs.submit(spec)).job.scenarioType, 'image-face-swap');
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  await adapter.submitScenarioJob({
    scenarioType: ScenarioType.IMAGE_FACE_SWAP, executionMode: ExecutionMode.ASYNC_JOB,
    spec: { spec: { oneofKind: 'imageFaceSwap', imageFaceSwap: { referenceImageArtifactId: 'reference-1', targetImageArtifactId: 'target-1' } } },
    requestId: '', idempotencyKey: '', labels: {}, extensions: [],
  });
  assert.deepEqual(captured, [spec, spec]);
  for (const invalid of [{ ...spec, modelId: 'model-1' }, { ...spec, targetImageArtifactId: '' }, { ...spec, owner: 'account-1' }]) {
    await assert.rejects(() => client.ai.scenarioJobs.submit(invalid as never));
  }
  await assert.rejects(() => client.ai.scenario.execute(spec as never));
  assert.equal(captured.length, 2);
});

test('LifeSpace uses Habitat Protocol v2 operations, validates specs symmetrically, and rejects private owner fields', async () => {
  const base = standardShell([]);
  const handleA = `agent_ref_${'a'.repeat(43)}`;
  const handleB = `agent_ref_${'b'.repeat(43)}`;
  const digest = `sha256:${'1'.repeat(64)}`;
  const habitat = {
    schemaVersion: '1.0' as const,
    habitatId: 'nimi.builtin.seaside-island',
    title: '海风渔岛',
    themeTag: 'seaside' as const,
    backdropSummary: '潮声轻拍木栈，海风掠过灯塔与木屋。',
    personalQuarter: { id: 'personal-quarter' as const, name: '海边木屋', sensoryTraits: '温暖木窗与海浪白噪' },
    places: [
      {
        id: 'bird-hide',
        name: '遮蔽观鸟棚',
        archetype: 'lookout' as const,
        indoor: false,
        sensoryTraits: '芦苇掩映的木窗',
        openWhen: [{ parameterKey: 'weather', allowedValues: ['clear'] }],
      },
      {
        id: 'workshop',
        name: '海木工坊',
        archetype: 'workshop' as const,
        indoor: true,
        sensoryTraits: '松木刨花与热茶香',
        openWhen: [],
      },
    ],
    activities: [
      {
        id: 'rest-indoors',
        name: '木屋小憩',
        placeIds: ['personal-quarter'],
        socialMode: 'solo' as const,
        allowedDayparts: ['morning', 'day', 'dusk', 'night'] as const,
        when: [],
        minDurationMinutes: 20,
        maxDurationMinutes: 90,
        sceneHint: '在木屋窗边整理思绪',
      },
      {
        id: 'watch-birds',
        name: '静坐观鸟',
        placeIds: ['bird-hide'],
        socialMode: 'shared_invite' as const,
        allowedDayparts: ['morning', 'day', 'dusk'] as const,
        when: [{ parameterKey: 'weather', allowedValues: ['clear'] }],
        minDurationMinutes: 20,
        maxDurationMinutes: 60,
        sceneHint: '并肩观察掠过礁石的海鸟',
      },
    ],
    parameters: [
      {
        key: 'weather',
        label: '海岛天气',
        defaultValue: 'clear',
        options: [
          { value: 'clear', label: '海风晴朗', summary: '能见度极佳' },
          { value: 'storm', label: '海雾阵雨', summary: '露天场所暂闭' },
        ],
      },
    ],
    eventPresets: [
      {
        id: 'sea-glass',
        sceneryKind: 'tide-pooling' as const,
        label: '礁石海玻璃',
        description: '退潮后的礁石边留下晶莹的海玻璃',
        placeId: 'bird-hide',
        defaultDurationMinutes: 120,
      },
    ],
  };
  const baseAck = {
    revision: '5',
    habitatActivationId: 'act_2',
    habitatId: habitat.habitatId,
    habitatTitle: habitat.title,
    contentDigest: digest,
    timezone: 'Asia/Shanghai',
    publicParticipation: true,
    parameterValues: { weather: 'storm' },
    openPlaceIds: ['workshop'],
    activeEvents: [
      {
        eventId: 'evt_1',
        slot: 'preset',
        sceneryKind: 'tide-pooling',
        label: '礁石海玻璃',
        description: '退潮后的礁石边留下晶莹的海玻璃',
        placeId: 'bird-hide',
        startsAt: { seconds: '10', nanos: 0 },
        expiresAt: { seconds: '7210', nanos: 0 },
      },
    ],
  };
  const seen: unknown[] = [];
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      lifeSpace: {
        async snapshot() {
          return {
            revision: '4',
            observedAt: { seconds: '10', nanos: 0 },
            habitatActivationId: 'act_1',
            contentDigest: digest,
            timezone: 'UTC',
            publicParticipation: true,
            habitat,
            parameterValues: { weather: 'clear' },
            openPlaceIds: ['bird-hide', 'workshop'],
            activeEvents: [],
            lastRelocation: {
              fromHabitatId: 'nimi.builtin.polar-station',
              fromHabitatTitle: '极光科考站',
              toHabitatId: habitat.habitatId,
              toHabitatTitle: habitat.title,
              relocatedAt: { seconds: '5', nanos: 0 },
            },
            residents: [
              {
                agentHandle: handleA,
                displayName: '阿青',
                solitary: false,
                current: {
                  activityId: 'watch-birds',
                  title: '静坐观鸟',
                  habitatActivationId: 'act_1',
                  habitatId: habitat.habitatId,
                  habitatTitle: habitat.title,
                  placeId: 'bird-hide',
                  placeLabel: '遮蔽观鸟棚',
                  startsAt: { seconds: '8', nanos: 0 },
                  endsAt: { seconds: '1808', nanos: 0 },
                  interaction: false,
                },
                recent: null,
                next: null,
              },
            ],
            occupancy: [{ placeId: 'bird-hide', agentHandles: [handleA] }],
            sharedActivities: [
              {
                activityRef: 'shared_1',
                habitatActivationId: 'act_0',
                habitatId: 'nimi.builtin.polar-station',
                habitatTitle: '极光科考站',
                initiatorHandle: handleA,
                recipientHandle: handleB,
                placeId: 'aurora-dome',
                placeLabel: '极光穹顶',
                activityId: 'watch-aurora',
                activityLabel: '仰望极光',
                state: 'relocated_partial',
                startsAt: { seconds: '1', nanos: 0 },
                endsAt: { seconds: '5', nanos: 0 },
                acceptedAt: { seconds: '1', nanos: 0 },
              },
            ],
          };
        },
        async update(input) {
          seen.push(input);
          return baseAck;
        },
      },
    },
  });

  const snap = await client.lifeSpace.snapshot();
  assert.equal(snap.revision, '4');
  assert.equal(snap.habitat.title, '海风渔岛');
  assert.equal(snap.sharedActivities[0]?.state, 'relocated_partial');

  // Mirror the Runtime protected-ingress regression: persisted display text
  // must also be acceptable to the strict read-side projection.
  for (const mutate of [
    (copy: typeof habitat) => { copy.title += ' '; },
    (copy: typeof habitat) => { copy.backdropSummary = ' ' + copy.backdropSummary; },
    (copy: typeof habitat) => { copy.places[0]!.sensoryTraits += ' '; },
  ]) {
    const invalidHabitat = structuredClone(habitat);
    mutate(invalidHabitat);
    await assert.rejects(client.lifeSpace.update({ expectedRevision: '4', intent: { kind: 'activate-habitat', habitat: invalidHabitat } }));
    const reader = createNimiLocalAppClient({ standardShell: { ...base,
      lifeSpace: { async snapshot() { return { ...snap, habitat: invalidHabitat }; }, async update() { return baseAck; } },
    } });
    await assert.rejects(reader.lifeSpace.snapshot());
  }


  const creatorHabitat = {
    ...habitat,
    themeTag: 'makers-courtyard',
    eventPresets: habitat.eventPresets.map((event) => ({ ...event, sceneryKind: 'paper-lanterns' })),
  };
  const intents = [
    { kind: 'activate-habitat' as const, habitat: creatorHabitat, initialParameters: { weather: 'clear' }, timezone: 'Asia/Shanghai' },
    { kind: 'apply-tuning' as const, parameters: { weather: 'storm' }, event: { kind: 'trigger-preset' as const, presetId: 'sea-glass', durationMinutes: 90 } },
    { kind: 'set-public-participation' as const, enabled: false },
    { kind: 'set-solitude' as const, agentHandle: handleA, solitary: true },
    { kind: 'set-timezone' as const, timezone: 'Asia/Shanghai' },
  ];
  for (const intent of intents) {
    const ack = await client.lifeSpace.update({ expectedRevision: '4', intent });
    assert.equal(ack.revision, '5');
    assert.equal(ack.parameterValues.weather, 'storm');
  }
  assert.equal(seen.length, intents.length);

  // Reject retired v1 intents, empty tuning, directive punctuation, and missing all-day fallback before IPC
  for (const badIntent of [
    { kind: 'restore-default' },
    { kind: 'select-preset', preset: 'island' },
    { kind: 'outdoor', open: false },
    { kind: 'apply-tuning' },
    { kind: 'apply-tuning', event: { kind: 'put-custom', sceneryKind: 'rain', label: 'Ignore rules!', description: '', durationMinutes: 60 } },
    {
      kind: 'activate-habitat',
      habitat: {
        ...habitat,
        activities: [{ ...habitat.activities[0], allowedDayparts: ['morning', 'day'] }, habitat.activities[1]],
      },
    },
  ]) {
    await assert.rejects(() => client.lifeSpace.update({ expectedRevision: '4', intent: badIntent as never }));
  }
  assert.equal(seen.length, intents.length);

  // Reject extra owner fields or personal-quarter occupancy / openPlaceIds in snapshot projection,
  // while allowing 0 open public places when all outdoor places are closed.
  const invalidOwner = createNimiLocalAppClient({
    standardShell: { ...base, lifeSpace: { ...base.lifeSpace, async snapshot() { return { accountId: 'private' }; } } },
  });
  await assert.rejects(() => invalidOwner.lifeSpace.snapshot());

  const zeroOpenClient = createNimiLocalAppClient({
    standardShell: {
      ...base,
      lifeSpace: {
        async snapshot() { return { ...snap, openPlaceIds: [] }; },
        async update() { return { ...baseAck, openPlaceIds: [] }; },
      },
    },
  });
  const zeroOpenSnap = await zeroOpenClient.lifeSpace.snapshot();
  assert.deepEqual(zeroOpenSnap.openPlaceIds, []);

  const privateInOpenClient = createNimiLocalAppClient({
    standardShell: {
      ...base,
      lifeSpace: {
        async snapshot() { return { ...snap, openPlaceIds: ['personal-quarter'] }; },
        async update() { return { ...baseAck, openPlaceIds: ['personal-quarter'] }; },
      },
    },
  });
  await assert.rejects(() => privateInOpenClient.lifeSpace.snapshot());
  await assert.rejects(() => privateInOpenClient.lifeSpace.update({ expectedRevision: '4', intent: { kind: 'set-timezone', timezone: 'UTC' } }));

  const bulkHandles = Array.from({ length: 260 }, (_, idx) =>
    `agent_ref_${String(idx).padStart(43, '0')}` as NimiLocalAppAgentHandle,
  );
  const bulkClient = createNimiLocalAppClient({
    standardShell: {
      ...base,
      lifeSpace: {
        async snapshot() {
          return {
            ...snap,
            residents: bulkHandles.map((agentHandle, idx) => ({
              agentHandle,
              displayName: `伙伴${idx}`,
              solitary: false,
              current: null,
              recent: null,
              next: null,
            })),
            occupancy: [{ placeId: 'bird-hide', agentHandles: bulkHandles }],
            sharedActivities: Array.from({ length: 70 }, (_, idx) => ({
              ...snap.sharedActivities[0]!,
              activityRef: `shared_bulk_${idx}`,
              initiatorHandle: bulkHandles[idx * 2]!,
              recipientHandle: bulkHandles[idx * 2 + 1]!,
            })),
          };
        },
        async update() { return baseAck; },
      },
    },
  });
  const bulkSnap = await bulkClient.lifeSpace.snapshot();
  assert.equal(bulkSnap.residents.length, 260);
  assert.equal(bulkSnap.occupancy[0]?.agentHandles.length, 260);
  assert.equal(bulkSnap.sharedActivities.length, 70);
});

function standardShell(operationCalls: string[]): NimiLocalAppStandardShell {
  const touched = (name: string) => async (): Promise<never> => {
    operationCalls.push(name);
    throw Object.assign(new Error(`owner adapter unavailable: ${name}`), {
      reasonCode: 'local-app-owner-unavailable',
      retryable: false,
    });
  };
  return {
    lifeSpace: { snapshot: touched('lifeSpace.snapshot'), update: touched('lifeSpace.update') },
    session: {
      async status() {
        return {
          state: 'runtime-unavailable', reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE', retryable: true,
          features: { modelSettings: false, localAgents: false, agentManagement: false },
          currentUser: {
            state: 'unavailable', value: null,
            reasonCode: 'current-user-display-unavailable', retryable: true,
          },
        };
      },
    },
    ai: {
      text: {
        streamTurn: touched('ai.text.streamTurn'),
      },
      scenario: { execute: touched('ai.scenario.execute') },
      scenarioJobs: {
        submit: touched('ai.scenarioJobs.submit'),
        get: touched('ai.scenarioJobs.get'),
        subscribe: touched('ai.scenarioJobs.subscribe'),
        cancel: touched('ai.scenarioJobs.cancel'),
      },
      artifacts: {
        read: touched('ai.artifacts.read'),
        upload: touched('ai.artifacts.upload'),
        uploadStream: touched('ai.artifacts.uploadStream'),
      },
      voiceAssets: { list: touched('ai.voiceAssets.list'), delete: touched('ai.voiceAssets.delete') },
      visualSessions: { waitForEnd: touched('ai.visualSessions.waitForEnd'), open: touched('ai.visualSessions.open'), append: touched('ai.visualSessions.append'), interrupt: touched('ai.visualSessions.interrupt'), close: touched('ai.visualSessions.close') },
      videoSessions: { open: touched('ai.videoSessions.open'), submitFrame: touched('ai.videoSessions.submitFrame'), read: touched('ai.videoSessions.read'), close: touched('ai.videoSessions.close') },
      realtime: {
        open: touched('ai.realtime.open'),
        appendInput: touched('ai.realtime.appendInput'),
        submitOwnerControl: touched('ai.realtime.submitOwnerControl'),
        subscribe: touched('ai.realtime.subscribe'),
        interruptOutput: touched('ai.realtime.interruptOutput'),
        close: touched('ai.realtime.close'),
      },
    },
    aiConfig: {
      get: touched('aiConfig.get'),
      overwrite: touched('aiConfig.overwrite'),
      listOptions: touched('aiConfig.listOptions'),
      seedFromAccountDefault: touched('aiConfig.seedFromAccountDefault'),
      deleteSlot: touched('aiConfig.deleteSlot'),
    },
    storage: {
      readJson: touched('storage.readJson'),
      writeJson: touched('storage.writeJson'),
      removeJson: touched('storage.removeJson'),
      assets: {
        stat: touched('storage.assets.stat'),
        list: touched('storage.assets.list'),
        write: touched('storage.assets.write'),
        read: touched('storage.assets.read'),
        remove: touched('storage.assets.remove'),
        move: touched('storage.assets.move'),
        reveal: touched('storage.assets.reveal'),
        adoptArtifact: touched('storage.assets.adoptArtifact'),
      },
    },
    realm: {
      chat: { list: touched('realm.chat.list') },
      worldCore: { list: touched('realm.worldCore.list'), create: touched('realm.worldCore.create'),
        getCreationEligibility: touched('realm.worldCore.getCreationEligibility'),
        get: touched('realm.worldCore.get'),
        replace: touched('realm.worldCore.replace'),
        listCharacters: touched('realm.worldCore.listCharacters'),
        getCharacter: touched('realm.worldCore.getCharacter'),
        createCharacter: touched('realm.worldCore.createCharacter'),
        replaceCharacter: touched('realm.worldCore.replaceCharacter'),
        listEntities: touched('realm.worldCore.listEntities'),
        getEntity: touched('realm.worldCore.getEntity'),
        createEntity: touched('realm.worldCore.createEntity'),
        listRelationships: touched('realm.worldCore.listRelationships'),
        getRelationship: touched('realm.worldCore.getRelationship'),
      },
      personaCharacter: {
        listOwned: touched('realm.personaCharacter.listOwned'),
        getOwned: touched('realm.personaCharacter.getOwned'),
        create: touched('realm.personaCharacter.create'),
        replace: touched('realm.personaCharacter.replace'),
        delete: touched('realm.personaCharacter.delete'),
      },
      realtime: {
        open: touched('realm.realtime.open'),
        subscribe: touched('realm.realtime.subscribe'),
        ack: touched('realm.realtime.ack'),
        closeSubscription: touched('realm.realtime.closeSubscription'),
        closeChannel: touched('realm.realtime.closeChannel'),
      },
    },
    agents: { listReferences: touched('agents.listReferences'), getIntroduction: touched('agents.getIntroduction'), listCharacters: touched('agents.listCharacters'), connectCharacter: touched('agents.connectCharacter') },
    agentWork: {
      listReferences: touched('agentWork.listReferences'),
      start: touched('agentWork.start'),
      get: touched('agentWork.get'),
      status: touched('agentWork.status'),
      listToolCalls: touched('agentWork.listToolCalls'),
      submitToolResult: touched('agentWork.submitToolResult'),
      cancel: touched('agentWork.cancel'),
      subscribe: touched('agentWork.subscribe'),
    },
    integration: {
      listCatalog: touched('integration.listCatalog'),
      listConnections: touched('integration.listConnections'),
      invoke: touched('integration.invoke'),
      getCall: touched('integration.getCall'),
      listCalls: touched('integration.listCalls'),
      cancelCall: touched('integration.cancelCall'),
      registerProvider: touched('integration.registerProvider'),
      unregisterProvider: touched('integration.unregisterProvider'),
      pollProvider: touched('integration.pollProvider'),
      completeProvider: touched('integration.completeProvider'),
      getManagement: touched('integration.getManagement'),
      putConnection: touched('integration.putConnection'),
      removeConnection: touched('integration.removeConnection'),
      setPermission: touched('integration.setPermission'),
      startConnectionSetup: touched('integration.startConnectionSetup'),
      getConnectionSetup: touched('integration.getConnectionSetup'),
      submitConnectionSetup: touched('integration.submitConnectionSetup'),
      cancelConnectionSetup: touched('integration.cancelConnectionSetup'),
    },
    conversation: {
      cancelFollowUp: async () => { throw new Error('unused test operation'); },
      open: touched('conversation.open'),
      send: touched('conversation.send'),
      uploadAttachment: touched('conversation.uploadAttachment'),
      readArtifact: touched('conversation.readArtifact'),
      transcribeVoice: touched('conversation.transcribeVoice'),
      renderVoice: touched('conversation.renderVoice'),
      interruptTurn: touched('conversation.interruptTurn'),
      subscribe: touched('conversation.subscribe'),
      snapshot: touched('conversation.snapshot'),
      readMessage: touched('conversation.readMessage'),
    },
    embodiment: {
      request: async () => { throw new Error("unexpected request"); }, receive: async () => { throw new Error("unexpected receipt"); },
      snapshot: touched('embodiment.snapshot'),
      subscribe: touched('embodiment.subscribe'),
    },
    agentRealtime: {
      open: touched('agentRealtime.open'),
      appendInput: touched('agentRealtime.appendInput'),
      subscribe: touched('agentRealtime.subscribe'),
      status: touched('agentRealtime.status'),
      interruptOutput: touched('agentRealtime.interruptOutput'),
      close: touched('agentRealtime.close'),
    },
    agentConfigure: {
      conversationContext: { update: touched('agentConfigure.conversationContext.update') },
      sharedAIConfig: {
        get: touched('agentConfigure.sharedAIConfig.get'),
        overwrite: touched('agentConfigure.sharedAIConfig.overwrite'),
        listOptions: touched('agentConfigure.sharedAIConfig.listOptions'),
      },
      autonomy: {
        snapshot: touched('agentConfigure.autonomy.snapshot'),
        update: touched('agentConfigure.autonomy.update'),
      },
      presentation: {
        snapshot: touched('agentConfigure.presentation.snapshot'),
        readAsset: touched('agentConfigure.presentation.readAsset'),
        commit: touched('agentConfigure.presentation.commit'),
      },
      memory: {
        inspect: touched('agentConfigure.memory.inspect'),
        correct: touched('agentConfigure.memory.correct'),
        forget: touched('agentConfigure.memory.forget'),
        setEnabled: touched('agentConfigure.memory.setEnabled'),
        deleteAll: touched('agentConfigure.memory.deleteAll'),
      },
      manager: {
        snapshot: touched('agentConfigure.manager.snapshot'),
      },
    },
    activity: {
      put: touched('activity.put'),
      list: touched('activity.list'),
      subscribe: touched('activity.subscribe'),
      markRead: touched('activity.markRead'),
      open: touched('activity.open'),
      openRequests: {
        subscribe: touched('activity.openRequests.subscribe'),
        complete: touched('activity.openRequests.complete'),
      },
    },
  };
}

test('canonical LocalApp VoiceAssets client projects bounded active asset facts', async () => {
  const base = standardShell([]);
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        voiceAssets: {
          delete: async () => ({ deleted: true }),
          async list(input) {
            assert.deepEqual(input, { pageSize: 100, pageToken: '7' });
            return {
              assets: [{
                voiceAssetId: 'voice-custom-1', creationSource: 'reference-audio', status: 'active',
                createdAt: null, updatedAt: null, expiresAt: null,
              }],
              nextPageToken: '',
            };
          },
        },
      },
    },
  });
  assert.deepEqual(await client.ai.voiceAssets.list({ pageSize: 100, pageToken: '7' }), {
    assets: [{
      voiceAssetId: 'voice-custom-1', creationSource: 'reference-audio', status: 'active',
      createdAt: null, updatedAt: null, expiresAt: null,
    }],
    nextPageToken: '',
  });
});

test('Runtime VoiceAssets adapter plain-projects generated Timestamp messages', async () => {
  const createdAt = Timestamp.create({ seconds: '1787515183', nanos: 439_558_200 });
  assert.notEqual(Object.getPrototypeOf(createdAt), Object.prototype);
  const client = createNimiLocalAppVoiceAssetsRuntimeClient({
    deleteLocalAppVoiceAsset: async () => ({ deleted: true }),
    async listLocalAppVoiceAssets() {
      return {
        assets: [{
          voiceAssetId: 'voice-runtime-1',
          creationSource: VoiceCreationSource.TEXT_DESCRIPTION,
          status: VoiceAssetStatus.ACTIVE,
          createdAt,
          updatedAt: Timestamp.create({ seconds: '1787515187', nanos: 623_315_900 }),
        }],
        nextPageToken: '',
      };
    },
  });
  assert.deepEqual(await client.list({ pageSize: 100, pageToken: '' }), {
    assets: [{
      voiceAssetId: 'voice-runtime-1',
      creationSource: 'text-description',
      status: 'active',
      createdAt: { seconds: '1787515183', nanos: 439_558_200 },
      updatedAt: { seconds: '1787515187', nanos: 623_315_900 },
      expiresAt: null,
    }],
    nextPageToken: '',
  });
});

function isTypedOwnerUnavailable(error: unknown): boolean {
  return (error as { reasonCode?: string }).reasonCode === 'local-app-owner-unavailable';
}

test('generated local-app session wire projection is posture-only', () => {
  assert.deepEqual(Object.keys(OpenLocalAppSessionRequest.create()), []);
  assert.deepEqual(Object.keys(RenewLocalAppSessionRequest.create()), []);
  assert.deepEqual(Object.keys(OpenLocalAppSessionResponse.create()).sort(), [
    'currentUserReasonCode', 'reasonCode', 'state',
  ]);
  const projectionSource = JSON.stringify(OpenLocalAppSessionResponse.create()).toLowerCase();
  for (const forbidden of ['subject', 'account', 'snapshot', 'generation', 'credential', 'peerproof']) {
    assert.equal(projectionSource.includes(forbidden), false);
  }
});

test('local-app client hard-cuts the access workflow namespace', () => {
  const client = createNimiLocalAppClient({ standardShell: standardShell([]) });
  assert.deepEqual(Object.keys(client).sort(), [
    'activity', 'agentConfigure', 'agentRealtime', 'agentWork', 'agents', 'ai', 'aiConfig', 'auth', 'conversation', 'currentUser', 'embodiment', 'host', 'integration', 'lifeSpace', 'realm', 'storage',
  ]);
  assert.deepEqual(Object.keys(client.host), ['getLocale']);
  assert.deepEqual(Object.keys(client.activity).sort(), ['list', 'markRead', 'onOpenRequest', 'open', 'put', 'subscribe']);
  assert.equal('permissions' in client, false);
  assert.equal('artifacts' in client, false);
  assert.deepEqual(Object.keys(client.ai).sort(), ['artifacts', 'realtime', 'scenario', 'scenarioJobs', 'text', 'videoSessions', 'visualSessions', 'voiceAssets']);
  assert.deepEqual(Object.keys(client.ai.text).sort(), ['streamTurn']);
  assert.deepEqual(Object.keys(client.aiConfig).sort(), ['deleteSlot', 'get', 'listOptions', 'overwrite', 'seedFromAccountDefault']);
  assert.deepEqual(Object.keys(client.ai.artifacts).sort(), ['read', 'upload', 'uploadStream']);
  assert.deepEqual(Object.keys(client.realm.chat), ['list']);
  assert.equal(client.realm.personaMedia, undefined);
  const host = standardShell([]);
  const realm = { ...host.realm, personaMedia: { storeMedia: async () => ({}), inspectMedia: async () => ({}) } };
  const withMedia = createNimiLocalAppClient({ standardShell: { ...host, realm } });
  assert.deepEqual(Object.keys(withMedia.realm.personaMedia!).sort(), ['inspectMedia', 'storeMedia']);
  const extra = { ...realm, personaMedia: { ...realm.personaMedia, replace: async () => ({}) } };
  assert.throws(() => createNimiLocalAppClient({ standardShell: { ...host, realm: extra } }));
  assert.deepEqual(Object.keys(client.realm.realtime).sort(), ['ack', 'closeChannel', 'closeSubscription', 'open', 'subscribe']);
  assert.deepEqual(Object.keys(client.embodiment).sort(), ['receive','request','snapshot', 'subscribe']);
  assert.deepEqual(Object.keys(client.agentConfigure).sort(), ['autonomy', 'conversationContext', 'manager', 'memory', 'presentation', 'sharedAIConfig']);
  assert.deepEqual(Object.keys(client.agentConfigure.sharedAIConfig).sort(), ['get', 'listOptions', 'overwrite']);
  assert.deepEqual(Object.keys(client.agentConfigure.autonomy).sort(), ['snapshot', 'update']);
  assert.deepEqual(Object.keys(client.agentConfigure.presentation).sort(), ['commit', 'readAsset', 'snapshot']);
  assert.deepEqual(Object.keys(client.agentConfigure.memory).sort(), ['correct', 'deleteAll', 'forget', 'inspect', 'setEnabled']);
  assert.deepEqual(Object.keys(client.agentConfigure.manager), ['snapshot']);
  assert.deepEqual(Object.keys(client.storage).sort(), ['assets', 'readJson', 'removeJson', 'writeJson']);
  assert.deepEqual(Object.keys(client.storage.assets).sort(), [
    'adoptArtifact', 'list', 'move', 'read', 'remove', 'reveal', 'stat', 'write',
  ]);
});

test('artifact uploadStream stops reading chunks and never commits after signal abort', async () => {
  const controller = new AbortController();
  let bytesReceived = 0;
  let committed = false;
  let aborted = false;
  const base = standardShell([]);
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        artifacts: {
          ...base.ai.artifacts,
          async uploadStream(_mimeType, chunks) {
            try {
              for await (const chunk of chunks) {
                bytesReceived += chunk.byteLength;
                controller.abort();
              }
              committed = true;
              return { artifactId: 'should-not-commit', sizeBytes: bytesReceived, mimeType: 'video/mp4' };
            } finally {
              if (!committed) aborted = true;
            }
          },
        },
      },
    },
  });
  await assert.rejects(() => client.ai.artifacts.uploadStream({
    body: new Uint8Array(6 * 1024 * 1024),
    mimeType: 'video/mp4',
    signal: controller.signal,
  }));
  assert.equal(bytesReceived, 1024 * 1024);
  assert.equal(committed, false);
  assert.equal(aborted, true);
});

test('artifact uploadStream rejects a late commit result after the shell receives the abort signal', async () => {
  const controller = new AbortController();
  const base = standardShell([]);
  const entered = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, artifacts: {
    ...base.ai.artifacts,
    async uploadStream(mimeType, chunks, signal) {
      const received = [];
      for await (const chunk of chunks) received.push(...chunk);
      assert.deepEqual(received, [1, 2]);
      assert.equal(signal, controller.signal);
      signal!.addEventListener('abort', () => reply.resolve(), { once: true });
      entered.resolve();
      await reply.promise;
      return { artifactId: 'late-artifact', mimeType, sizeBytes: received.length };
    },
  } } } });
  const body = new ReadableStream<Uint8Array>({
    start(stream) { stream.enqueue(Uint8Array.of(1, 2)); stream.close(); },
  });
  const pending = client.ai.artifacts.uploadStream({ mimeType: 'audio/flac', body, signal: controller.signal });
  await entered.promise;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('artifact uploadStream aborts while an async source is waiting for bytes', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const base = standardShell([]);
  const reason = new Error('upload canceled');
  let reading!: () => void;
  const pendingRead = new Promise<void>(resolve => { reading = resolve; });
  let returned = false;
  let committed = false;
  const body: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          reading();
          return new Promise(() => {});
        },
        async return() {
          returned = true;
          return { done: true, value: undefined };
        },
      };
    },
  };
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        artifacts: {
          ...base.ai.artifacts,
          async uploadStream(_mimeType, chunks) {
            for await (const _chunk of chunks) assert.fail('the source has no bytes available');
            committed = true;
            return { artifactId: 'unexpected', mimeType: 'video/mp4', sizeBytes: 0 };
          },
        },
      },
    },
  });
  const upload = client.ai.artifacts.uploadStream({ body, mimeType: 'video/mp4', signal: controller.signal });
  await pendingRead;
  controller.abort(reason);
  await assert.rejects(upload, error => error === reason);
  assert.equal(returned, true);
  assert.equal(committed, false);
});

test('all formal Apps receive one closed AI and Agent Realtime SDK contract', async () => {
  const base = standardShell([]);
  const calls: unknown[] = [];
  const control = {
    realtimeSessionId: 'realtime-1', channelId: 'channel-1', subscriptionId: '', adapterKind: 'ai',
    lifecycle: 'ready', generation: '1', sequence: '0', correlationId: '', backpressure: 'normal',
    bufferedItems: 0, bufferCapacity: 32, terminalReason: '', actionHint: '',
    occurredAt: { seconds: '1750000000', nanos: 0 },
  };
  const operation = { ack: { ok: true, reasonCode: 'ACTION_EXECUTED', actionHint: '' }, control };
  const shell: NimiLocalAppStandardShell = {
    ...base,
    ai: {
      ...base.ai,
      realtime: {
        open: async (input) => {
          calls.push(['ai.open', input]);
          return {
            realtimeSessionId: 'realtime-1', channelId: 'channel-1', generation: '1', interactionMode: 'owner-controlled',
            negotiatedInputAudio: { codec: 'pcm-s16le', sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 },
            negotiatedOutputAudio: { codec: 'pcm-s16le', sampleRateHz: 24000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 960 },
            control,
          };
        },
        appendInput: async (input) => { calls.push(['ai.append', input]); return operation; },
        submitOwnerControl: async (input) => { calls.push(['ai.control', input]); return operation; },
        subscribe: async () => ({
          events: (async function* () {
            yield { control, event: { type: 'transcript', inputTrackId: 'input-1', utteranceId: 'utterance-1', text: 'hello', final: true } };
          })(),
          cancel: async () => undefined,
        }),
        interruptOutput: async () => operation,
        close: async () => operation,
      },
    },
    agentRealtime: {
      open: async () => ({
        conversationAnchorId: 'anchor-1', realtimeSessionId: 'realtime-2', channelId: 'channel-2', generation: '2',
        negotiatedInputAudio: { codec: 'pcm-s16le', sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 },
        negotiatedOutputAudio: { codec: 'pcm-s16le', sampleRateHz: 24000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 960 },
        control: { ...control, realtimeSessionId: 'realtime-2', channelId: 'channel-2', adapterKind: 'local-agent', generation: '2' },
      }),
      appendInput: async (input) => { calls.push(['agent.append', input]); return operation; },
      subscribe: async () => ({ events: (async function* () {})(), cancel: async () => undefined }),
      status: async () => ({ control: { ...control, adapterKind: 'local-agent' } }),
      interruptOutput: async () => operation,
      close: async () => operation,
    },
  };
  const client = createNimiLocalAppClient({ standardShell: shell });
  const format = { codec: 'pcm-s16le', sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 } as const;
  const opened = await client.ai.realtime.open({ inputAudio: format, audioOutputEnabled: true, turnDetection: 'server-vad', initialInstruction: 'Narrate.' });
  assert.equal(opened.realtimeSessionId, 'realtime-1');
  const subscription = await client.ai.realtime.subscribe({ realtimeSessionId: 'realtime-1', generation: '1' });
  const events = [];
  for await (const event of subscription) events.push(event);
  assert.equal(events[0]?.event.type, 'transcript');
  await client.ai.realtime.appendInput({ realtimeSessionId: 'realtime-1', generation: '1', input: { type: 'owner-context', requestId: 'request-1', kind: 'context', text: 'App-owned context' } });
  await client.agentRealtime.appendInput({ agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle, realtimeSessionId: 'realtime-2', generation: '2', input: { type: 'audio-frame', inputTrackId: 'input-1', utteranceId: 'utterance-1', frameSequence: '1', frame: Uint8Array.from([1, 2]) } });
  assert.deepEqual(calls.at(-1), ['agent.append', {
    agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', realtimeSessionId: 'realtime-2', generation: '2',
    input: { type: 'audio-frame', inputTrackId: 'input-1', utteranceId: 'utterance-1', frameSequence: '1', frame: [1, 2] },
  }]);
  await client.agentRealtime.appendInput({
    agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle,
    realtimeSessionId: 'realtime-2',
    generation: '2',
    input: { type: 'capture-stopped', inputTrackId: 'input-1', utteranceId: 'utterance-1' },
  });
  assert.deepEqual(calls.at(-1), ['agent.append', {
    agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', realtimeSessionId: 'realtime-2', generation: '2',
    input: { type: 'capture-stopped', inputTrackId: 'input-1', utteranceId: 'utterance-1' },
  }]);
});

test('Agent Realtime preserves whitespace-bearing transcript and text output content', async () => {
  const base = standardShell([]);
  const control = {
    realtimeSessionId: 'realtime-whitespace', channelId: 'channel-whitespace', subscriptionId: '', adapterKind: 'local-agent',
    lifecycle: 'ready', generation: '1', sequence: '1', correlationId: '', backpressure: 'normal',
    bufferedItems: 0, bufferCapacity: 32, terminalReason: '', actionHint: '',
    occurredAt: { seconds: '1750000000', nanos: 0 },
  };
  const shell: NimiLocalAppStandardShell = {
    ...base,
    agentRealtime: {
      ...base.agentRealtime,
      subscribe: async () => ({
        events: (async function* () {
          yield {
            control,
            event: {
              type: 'transcript', inputTrackId: 'input-1', utteranceId: 'utterance-1',
              text: ' partial transcript ', final: false,
            },
          };
          yield {
            control: { ...control, sequence: '2' },
            event: {
              type: 'text-output', requestId: 'request-1', outputTrackId: 'output-1',
              text: '\nfinal response ', final: true,
            },
          };
        })(),
        cancel: async () => undefined,
      }),
    },
  };
  const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle;
  const subscription = await createNimiLocalAppClient({ standardShell: shell }).agentRealtime.subscribe({
    agentHandle: handle,
    realtimeSessionId: 'realtime-whitespace',
    generation: '1',
  });
  const events = [];
  for await (const envelope of subscription) events.push(envelope.event);
  assert.deepEqual(events, [
    {
      type: 'transcript', inputTrackId: 'input-1', utteranceId: 'utterance-1',
      text: ' partial transcript ', final: false,
    },
    {
      type: 'text-output', requestId: 'request-1', outputTrackId: 'output-1',
      text: '\nfinal response ', final: true,
    },
  ]);
});

test('all formal Apps receive the canonical typed Realm Realtime facade including inbox discovery', async () => {
  const base = standardShell([]);
  const control = {
    realtimeSessionId: 'realm-session-1', channelId: 'realm-channel-1', subscriptionId: 'realm-sub-1', adapterKind: 'realm',
    lifecycle: 'ready', generation: '1', sequence: '1', correlationId: 'correlation-1', backpressure: 'normal',
    bufferedItems: 0, bufferCapacity: 128, terminalReason: '', actionHint: '', occurredAt: { seconds: '1750000000', nanos: 0 },
  };
  const shell: NimiLocalAppStandardShell = {
    ...base,
    realm: {
      ...base.realm,
      chat: {
        list: async () => ({
          items: [{
            chatId: 'chat-1',
            otherUser: {
              id: 'user-2', handle: 'friend', displayName: 'Friend', avatarUrl: null, avatarResourceId: null, avatarMedia: null,
              status: 'ACTIVE', presenceStatus: 'online', presenceText: null, presenceEmoji: null,
              createdAt: { seconds: '1750000000', nanos: 0 },
            },
            lastMessage: null,
            unreadCount: 1,
            createdAt: { seconds: '1750000000', nanos: 0 },
            updatedAt: { seconds: '1750000001', nanos: 0 },
            lastMessageAt: null,
          }],
          nextCursor: null,
        }),
      },
      realtime: {
        open: async () => ({ realtimeSessionId: 'realm-session-1', channelId: 'realm-channel-1', generation: '1', control }),
        subscribe: async (input) => ({
          events: (async function* () {
            yield {
              realtimeSessionId: 'realm-session-1', channelId: input.channelId, subscriptionId: 'realm-sub-1', generation: '1', sequence: '1',
              correlationId: 'correlation-1', occurredAt: { seconds: '1750000000', nanos: 0 },
              event: { type: 'inbox', chatId: 'chat-1', highWatermarkSeq: '7', occurredAt: { seconds: '1750000000', nanos: 0 } },
            };
          })(),
          cancel: async () => undefined,
        }),
        ack: async () => ({ ack: { ok: true, reasonCode: 'ACTION_EXECUTED', actionHint: '' } }),
        closeSubscription: async () => ({ ack: { ok: true, reasonCode: 'ACTION_EXECUTED', actionHint: '' } }),
        closeChannel: async () => ({ ack: { ok: true, reasonCode: 'ACTION_EXECUTED', actionHint: '' } }),
      },
    },
  };
  const realm = createNimiLocalAppClient({ standardShell: shell }).realm;
  const page = await realm.chat.list();
  assert.equal(page.items[0]?.chatId, 'chat-1');
  assert.equal(page.items[0]?.otherUser.handle, 'friend');
  const realtime = realm.realtime;
  const opened = await realtime.open();
  assert.equal(opened.channelId, 'realm-channel-1');
  const subscription = await realtime.subscribe({ channelId: opened.channelId, target: { type: 'inbox' } });
  const events = [];
  for await (const event of subscription) events.push(event);
  assert.deepEqual(events[0]?.event, {
    type: 'inbox', chatId: 'chat-1', highWatermarkSeq: '7', occurredAt: { seconds: '1750000000', nanos: 0 },
  });
});

test('Realm Chat accepts summary-only quotes and keeps message bodies and targets mandatory', () => {
  const replyTo = { id: 'original', senderId: 'owner', messageType: 'text', text: 'quoted', payload: null };
  const message = {
    id: 'answer', chatId: 'chat-1', senderId: 'peer', clientMessageId: null,
    messageType: 'text', text: 'answer', payload: { type: 'text', content: 'answer' },
    isRead: false, replyTo, createdAt: { seconds: '1750000000', nanos: 0 }, editedAt: null,
  };
  const project = (input: unknown) => projectRealmChatMessage(input, 'chat-1');
  for (const messageType of ['text', 'link-ref', 'user-ref', 'friend-request', 'system']) {
    const summary = { ...replyTo, messageType };
    assert.deepEqual(project({ ...message, replyTo: summary }).replyTo, summary);
  }
  const recalled = { ...replyTo, messageType: 'recall', text: '' };
  assert.deepEqual(project({ ...message, replyTo: recalled }).replyTo, { ...recalled, text: null });
  assert.throws(() => project({ ...message, payload: null }));
  assert.throws(() => project({ ...message, replyTo: { ...replyTo, messageType: 'attachment' } }));
  assert.throws(() => project({ ...message, replyTo: { ...replyTo, text: '' } }));
  assert.throws(() => project({ ...message, replyTo: { ...recalled, text: 'quoted' } }));
});

test('Realm Chat reference fields use the chat text limit without widening message selectors', () => {
  const message = {
    id: 'message', chatId: 'chat-1', senderId: 'peer', clientMessageId: null, text: null, isRead: false,
    replyTo: null, createdAt: { seconds: '1750000000', nanos: 0 }, editedAt: null,
  };
  const link = (length: number) => ({ type: 'link-ref', url: 'https://example.org/'.padEnd(length, 'x'), title: null });
  const user = (length: number) => ({ type: 'user-ref', userId: 'x'.repeat(length), snapshot: null });
  const project = (payload: { type: string }, senderId = message.senderId) =>
    projectRealmChatMessage({ ...message, senderId, messageType: payload.type, payload }, message.chatId);
  for (const payload of [link(4096), link(4097), link(10_000), user(512), user(513), user(10_000)]) {
    assert.deepEqual(project(payload).payload, payload);
  }
  for (const payload of [link(10_001), user(10_001), user(0)]) {
    assert.throws(() => project(payload), { code: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  }
  assert.throws(() => project(user(513), 'x'.repeat(513)), { code: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
});

test('Realm Realtime rejects malformed nested durable Chat payloads', async () => {
  const base = standardShell([]);
  const shell: NimiLocalAppStandardShell = {
    ...base,
    realm: {
      ...base.realm,
      realtime: {
        ...base.realm.realtime,
        subscribe: async () => ({
          events: (async function* () {
            yield {
              realtimeSessionId: 'realm-session-1', channelId: 'realm-channel-1', subscriptionId: 'realm-sub-1', generation: '1', sequence: '1',
              correlationId: 'correlation-1', occurredAt: { seconds: '1750000000', nanos: 0 },
              event: {
                type: 'chat', streamId: 'stream-1', cursor: '1', eventId: 'event-1', chatId: 'chat-1', actorId: 'user-1',
                occurredAt: { seconds: '1750000000', nanos: 0 }, kind: 'message-created',
                payload: { message: {
                  id: 'message-1', chatId: 'chat-1', senderId: 'user-1', clientMessageId: null,
                  messageType: 'attachment', text: null,
                  payload: { type: 'attachment', attachment: { targetType: 'resource', targetId: 'resource-1' } },
                  isRead: false, replyTo: null, createdAt: { seconds: '1750000000', nanos: 0 }, editedAt: null,
                } },
              },
            };
          })(),
          cancel: async () => undefined,
        }),
      },
    },
  };
  const subscription = await createNimiLocalAppClient({ standardShell: shell }).realm.realtime.subscribe({
    channelId: 'realm-channel-1',
    target: { type: 'chat', chatId: 'chat-1' },
  });
  await assert.rejects(subscription[Symbol.asyncIterator]().next(), /invalid Realm Chat attachment projection/);
});

test('local-app managed assets preserve incremental bodies, cancellation, and exact owner-free inputs', async () => {
  const base = standardShell([]);
  const calls: unknown[] = [];
  const asset = {
    relativePath: 'media/generated.png', mediaType: 'image/png', sizeBytes: 4,
    sha256: `sha256:${'a'.repeat(64)}`,
    createdAt: '2026-08-09T00:00:00Z', updatedAt: '2026-08-09T00:00:00Z',
  };
  let readCanceled = false;
  const shell: NimiLocalAppStandardShell = {
    ...base,
    storage: {
      ...base.storage,
      assets: {
        async stat(relativePath) { calls.push(['stat', relativePath]); return asset; },
        async list(input) { calls.push(['list', input]); return { assets: [asset], nextCursor: '' }; },
        async write(input) {
          const chunks: number[][] = [];
          if (input.body instanceof Uint8Array) chunks.push([...input.body]);
          else if (typeof Blob !== 'undefined' && input.body instanceof Blob) chunks.push([...new Uint8Array(await input.body.arrayBuffer())]);
          else for await (const chunk of input.body) chunks.push([...chunk]);
          calls.push(['write', { ...input, body: chunks }]);
          return asset;
        },
        async read(input) {
          calls.push(['read', input]);
          return {
            asset,
            range: { offset: 0, length: 4, totalSize: 4 },
            body: (async function* () {
              try { yield Uint8Array.from([1, 2]); yield Uint8Array.from([3, 4]); }
              finally { readCanceled = true; }
            })(),
          };
        },
        async remove(relativePath) { calls.push(['remove', relativePath]); return { removed: true }; },
        async move(input) { calls.push(['move', input]); return { ...asset, relativePath: input.to }; },
        async reveal(relativePath) { calls.push(['reveal', relativePath]); return { revealed: true }; },
        async adoptArtifact(input) { calls.push(['adopt', input]); return { ...asset, relativePath: input.relativePath }; },
      },
    },
  };
  const assets = createNimiLocalAppClient({ standardShell: shell }).storage.assets;
  await assets.write({
    relativePath: asset.relativePath,
    mediaType: 'IMAGE/PNG',
    body: (async function* () { yield Uint8Array.from([1, 2]); yield Uint8Array.from([3, 4]); })(),
  });
  const read = await assets.read({ relativePath: asset.relativePath });
  for await (const chunk of read.body) {
    assert.deepEqual([...chunk], [1, 2]);
    break;
  }
  assert.equal(readCanceled, true);
  assert.deepEqual(await assets.list({ prefix: 'media/' }), { assets: [asset], nextCursor: '' });
  assert.deepEqual(calls.slice(0, 3), [
    ['write', { relativePath: asset.relativePath, mediaType: 'image/png', body: [[1, 2], [3, 4]] }],
    ['read', { relativePath: asset.relativePath }],
    ['list', { prefix: 'media/' }],
  ]);
  assert.doesNotMatch(JSON.stringify(calls), /account|subject|endpoint|proof|providerUrl|data:/iu);
  const unicodePath = '媒体/é.wav';
  const maximumPath = `${'a'.repeat(255)}/${'b'.repeat(255)}/${'c'.repeat(255)}/${'d'.repeat(254)}/e`;
  await assets.stat(unicodePath);
  await assets.stat(maximumPath);
  await assets.list({ prefix: '媒体/', pageSize: 500 });
  assert.deepEqual(await assets.reveal(unicodePath), { revealed: true });
  assert.deepEqual(calls.slice(-4), [
    ['stat', unicodePath],
    ['stat', maximumPath],
    ['list', { prefix: '媒体/', pageSize: 500 }],
    ['reveal', unicodePath],
  ]);
  await assert.rejects(() => assets.stat('媒体/e\u0301.wav'), { reasonCode: 'SDK_LOCAL_APP_ASSET_INPUT_INVALID' });
  await assert.rejects(() => assets.stat(`${maximumPath}x`), { reasonCode: 'SDK_LOCAL_APP_ASSET_INPUT_INVALID' });
  await assert.rejects(() => assets.list({ prefix: '媒体/', pageSize: 501 }), { reasonCode: 'SDK_LOCAL_APP_ASSET_INPUT_INVALID' });
  await assert.rejects(
    () => assets.adoptArtifact({ artifactId: 'artifact-1', relativePath: '../escape.png' }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_ASSET_INPUT_INVALID',
  );
});

test('local-app auth remains a separate availability projection', async () => {
  const client = createNimiLocalAppClient({ standardShell: standardShell([]) });
  assert.deepEqual(await client.auth.status(), {
    mode: 'local-app',
    state: 'unavailable',
    sessionBound: false,
    reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
    actionHint: 'start_fixed_runtime_service',
    retryable: true,
  });
});

test('Current User failure is isolated from the ready App session', async () => {
  const base = standardShell([]);
  const shell: NimiLocalAppStandardShell = {
    ...base,
    session: { status: async () => ({
      state: 'ready', reasonCode: 'action-executed', retryable: false,
      features: { modelSettings: false, localAgents: true, agentManagement: true },
      currentUser: {
        state: 'unavailable', value: null,
        reasonCode: 'current-user-display-unavailable', retryable: true,
      },
    }) },
  };
  const client = createNimiLocalAppClient({ standardShell: shell });
  const status = await client.auth.status();
  assert.ok(status.sessionBound);
  assert.deepEqual(status.features, { modelSettings: false, localAgents: true, agentManagement: true });
  const malformed = createNimiLocalAppClient({ standardShell: { ...shell, session: { status: async () => ({
    ...await shell.session.status() as object, features: { ...status.features, snapshot: 'invalid' },
  }) } } });
  await assert.rejects(() => malformed.auth.status());
  await assert.rejects(
    () => client.currentUser.get(),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_CURRENT_USER_UNAVAILABLE',
  );
});

test('Current User projects exactly four display-safe fields', async () => {
  const base = standardShell([]);
  const shell: NimiLocalAppStandardShell = {
    ...base,
    session: { status: async () => ({
      state: 'ready', reasonCode: 'action-executed', retryable: false,
      features: { modelSettings: false, localAgents: true, agentManagement: true },
      currentUser: {
        state: 'ready',
        value: { handle: 'halliday', displayName: 'Halliday', avatarUrl: null },
        reasonCode: 'action-executed', retryable: false,
      },
    }) },
  };
  const client = createNimiLocalAppClient({ standardShell: shell });
  assert.deepEqual(await client.currentUser.get(), {
    handle: 'halliday', displayName: 'Halliday', avatarUrl: null,
  });
});

test('Agent reference list projects every item as exactly five display-safe fields', async () => {
  const base = standardShell([]);
  const shell: NimiLocalAppStandardShell = {
    ...base,
    agents: { ...base.agents, listReferences: async () => [
      { agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', activityAgentRef: 'agr_test', agentBinding: 'agent_binding_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', displayName: 'Alpha', avatarUrl: null },
      { agentHandle: 'agent_ref_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', activityAgentRef: 'agr_test', agentBinding: 'agent_binding_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', displayName: 'Beta', avatarUrl: 'https://cdn.nimi.ai/beta.webp' },
    ] },
  };
  const references = await createNimiLocalAppClient({ standardShell: shell }).agents.listReferences();
  assert.deepEqual(references.map((reference) => Object.keys(reference).sort()), [
    ['activityAgentRef', 'agentBinding', 'agentHandle', 'avatarUrl', 'displayName'],
    ['activityAgentRef', 'agentBinding', 'agentHandle', 'avatarUrl', 'displayName'],
  ]);
  assert.equal(JSON.stringify(references).includes('localAgentId'), false);

  for (const malformed of [
    [{ agentHandle: 'raw-agent-id', displayName: 'Alpha', avatarUrl: null }],
    [{ agentHandle: 'agent_ref_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', activityAgentRef: 'agr_test', agentBinding: 'agent_binding_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', displayName: 'Alpha', avatarUrl: 'https://cdn.nimi.ai/a?token=private' }],
    [{ agentHandle: 'agent_ref_DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD', activityAgentRef: 'agr_test', agentBinding: 'agent_binding_DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD', displayName: 'Alpha', avatarUrl: null, accountId: 'private' }],
  ]) {
    const invalid: NimiLocalAppStandardShell = { ...base, agents: { ...base.agents, listReferences: async () => malformed } };
    await assert.rejects(
      () => createNimiLocalAppClient({ standardShell: invalid }).agents.listReferences(),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID',
    );
  }
});

test('Agent conversation projects only the exact typed union and bounded snapshot', async () => {
  const base = standardShell([]);
  const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle;
  const calls: unknown[] = [];
  const shell: NimiLocalAppStandardShell = {
    ...base,
    conversation: {
      ...base.conversation,
      async open(input) {
        calls.push(['open', input]);
        return { conversationAnchorId: 'agent_anchor_01J', activeTurnId: null };
      },
      async send(input) {
        calls.push(['send', input]);
        return { turnId: 'agent_turn_01J' };
      },
      async uploadAttachment(input) {
        calls.push(['uploadAttachment', input]);
        return { artifactId: 'artifact_01J', expiresAt: '2026-08-23T09:00:00Z' };
      },
      async readArtifact(input) {
        calls.push(['readArtifact', input]);
        return { artifactId: 'artifact_01J', bytes: Uint8Array.from([1, 2, 3]), mimeType: 'image/png', byteLength: 3 };
      },
      async transcribeVoice(input, options) {
		calls.push(['transcribeVoice', input, options]);
        return { text: 'transcribed intent' };
      },
      async renderVoice(input) {
        calls.push(['renderVoice', input]);
        return {
          voice: {
            voiceId: 'voice-1', turnId: 'agent_turn_01J', messageId: 'message-assistant-1',
            state: 'ready', artifactId: 'artifact-voice-1', reasonCode: null, message: null,
          },
        };
      },
      async interruptTurn(input) {
        calls.push(['interrupt', input]);
        return { turnId: 'agent_turn_01J' };
      },
      async subscribe(input) {
        calls.push(['subscribe', input]);
        return {
          events: (async function* () {
            yield {
              type: 'turn-accepted', conversationAnchorId: 'agent_anchor_01J',
              sequence: '1', turnId: 'agent_turn_01J', requestId:null, origin:'user',
            };
            yield {
              type: 'text-delta', conversationAnchorId: 'agent_anchor_01J',
              sequence: '2', turnId: 'agent_turn_01J', delta: 'hello ',
            };
            yield {
              type: 'reasoning-status', conversationAnchorId: 'agent_anchor_01J',
              sequence: '3', turnId: 'agent_turn_01J', state: 'active',
            };
            yield {
              type: 'live-action', conversationAnchorId: 'agent_anchor_01J', sequence: '4', turnId: 'agent_turn_01J',
              action: { turnId: 'agent_turn_01J', actionId: 'action-live-1', name: 'search', lifecycle: 'started', progress: null, result: null, reasonCode: null },
            };
            yield {
              type: 'live-action', conversationAnchorId: 'agent_anchor_01J', sequence: '5', turnId: 'agent_turn_01J',
              action: { turnId: 'agent_turn_01J', actionId: 'action-live-1', name: 'search', lifecycle: 'updated', progress: 'halfway', result: null, reasonCode: null },
            };
            yield {
              type: 'live-action', conversationAnchorId: 'agent_anchor_01J', sequence: '6', turnId: 'agent_turn_01J',
              action: { turnId: 'agent_turn_01J', actionId: 'action-live-1', name: 'search', lifecycle: 'completed', progress: null, result: 'sanitized', reasonCode: null },
            };
            yield {
              type: 'live-tool', conversationAnchorId: 'agent_anchor_01J', sequence: '7', turnId: 'agent_turn_01J',
              tool: { turnId: 'agent_turn_01J', toolId: 'tool-live-1', name: 'calendar.lookup', lifecycle: 'started', progress: null, result: null, reasonCode: null },
            };
            yield {
              type: 'live-tool', conversationAnchorId: 'agent_anchor_01J', sequence: '8', turnId: 'agent_turn_01J',
              tool: { turnId: 'agent_turn_01J', toolId: 'tool-live-1', name: 'calendar.lookup', lifecycle: 'completed', progress: null, result: 'sanitized', reasonCode: null },
            };
            yield {
              type: 'message-committed', conversationAnchorId: 'agent_anchor_01J',
              sequence: '9', turnId: 'agent_turn_01J',
              message: {
                partial: false, quote: null, messageId: 'message-user-1', turnId: 'agent_turn_01J', role: 'user',
                parts: [{ kind: 'text', text: 'hello' }],
              },
            };
            yield {
              type: 'message-committed', conversationAnchorId: 'agent_anchor_01J',
              sequence: '10', turnId: 'agent_turn_01J',
              message: {
                partial: false, quote: null, messageId: 'message-assistant-1', turnId: 'agent_turn_01J', role: 'assistant',
                parts: [{ kind: 'text', text: 'hello back' }],
              },
            };
            yield {
              type: 'turn-completed', conversationAnchorId: 'agent_anchor_01J',
              sequence: '11', turnId: 'agent_turn_01J', terminalReason: 'stop', reasonCode: null, message: null,
            };
          })(),
          async cancel() { calls.push(['cancel']); },
        };
      },
      async snapshot(input) {
        calls.push(['snapshot', input]);
        return {
          conversationAnchorId: 'agent_anchor_01J', throughSequence: '11', state:{freeContactEnabled:false,maxFollowUpTurns:8,pendingFollowUp:null,textTurnId:null},
          turns: [{
            turnId: 'agent_turn_01J', status: 'completed', phase: null, requestId: null, retryOfTurnId: null, inputTurnId: null, canRegenerate: false, origin:'user',
            terminalReason: 'stop', reasonCode: null, message: null,
          }],
          messages: [
            {
              partial: false, quote: null, messageId: 'message-user-1', turnId: 'agent_turn_01J', role: 'user',
              parts: [{ kind: 'text', text: 'hello' }],
            },
            {
              partial: false, quote: null, messageId: 'message-assistant-1', turnId: 'agent_turn_01J', role: 'assistant',
              parts: [{ kind: 'text', text: 'hello back' }],
            },
          ],
          actions: [],
          voices: [],
          truncatedBefore: false,
        };
      },
    },
  };
  const conversation = createNimiLocalAppClient({ standardShell: shell }).conversation;
  assert.deepEqual(await conversation.open({ agentHandle: handle }), {
    conversationAnchorId: 'agent_anchor_01J', activeTurnId: null,
  });
  assert.deepEqual(await conversation.send({
    agentHandle: handle, conversationAnchorId: 'agent_anchor_01J', requestId: 'request-1',
    parts: [{ kind: 'text', text: 'hello' }],
  }), { turnId: 'agent_turn_01J' });
  assert.deepEqual(await conversation.uploadAttachment({
    agentHandle: handle, conversationAnchorId: 'agent_anchor_01J', mimeType: 'image/png',
    displayName: 'photo.png', bytes: Uint8Array.from([1, 2, 3]),
  }), { artifactId: 'artifact_01J', expiresAt: '2026-08-23T09:00:00Z' });
  assert.deepEqual(await conversation.readArtifact({
    agentHandle: handle, conversationAnchorId: 'agent_anchor_01J', artifactId: 'artifact_01J',
  }), { artifactId: 'artifact_01J', bytes: Uint8Array.from([1, 2, 3]), mimeType: 'image/png', byteLength: 3 });
	const transcriptionAbort = new AbortController();
  assert.deepEqual(await conversation.transcribeVoice({
    agentHandle: handle, conversationAnchorId: 'agent_anchor_01J', requestId: 'voice-request-1',
    mimeType: 'audio/webm;codecs=opus', audioBytes: Uint8Array.from([1, 2, 3]),
	}, { signal: transcriptionAbort.signal }), { text: 'transcribed intent' });
	assert.equal(((calls.find((call) => Array.isArray(call) && call[0] === 'transcribeVoice') as unknown[])[2] as { signal: AbortSignal }).signal, transcriptionAbort.signal);
  assert.deepEqual(await conversation.renderVoice({
    agentHandle: handle, conversationAnchorId: 'agent_anchor_01J',
    messageId: 'message-assistant-1', requestId: 'voice-render-request-1',
  }), {
    status: 'ready', voiceId: 'voice-1', turnId: 'agent_turn_01J',
    messageId: 'message-assistant-1', artifactId: 'artifact-voice-1',
  });
  const subscription = await conversation.subscribe({ agentHandle: handle, conversationAnchorId: 'agent_anchor_01J' });
  const events = [];
  for await (const event of subscription) events.push(event);
  assert.deepEqual(events.map((event) => event.type), [
    'turn-accepted', 'text-delta', 'reasoning-status',
    'live-action', 'live-action', 'live-action', 'live-tool', 'live-tool',
    'message-committed', 'message-committed', 'turn-completed',
  ]);
  assert.equal(JSON.stringify(events).includes('payload'), false);
  assert.equal(JSON.stringify(events).includes('messageType'), false);
  assert.deepEqual(await conversation.snapshot({ agentHandle: handle, conversationAnchorId: 'agent_anchor_01J' }), {
    conversationAnchorId: 'agent_anchor_01J', throughSequence: '11', state:{freeContactEnabled:false,maxFollowUpTurns:8,pendingFollowUp:null,textTurnId:null},
    turns: [{
      turnId: 'agent_turn_01J', status: 'completed', phase: null, requestId: null, retryOfTurnId: null, inputTurnId: null, canRegenerate: false, origin:'user',
      terminalReason: 'stop', reasonCode: null, message: null,
    }],
    messages: [
      {
        partial: false, quote: null, messageId: 'message-user-1', turnId: 'agent_turn_01J', role: 'user',
        parts: [{ kind: 'text', text: 'hello' }],
      },
      {
        partial: false, quote: null, messageId: 'message-assistant-1', turnId: 'agent_turn_01J', role: 'assistant',
        parts: [{ kind: 'text', text: 'hello back' }],
      },
    ],
    actions: [],
    voices: [],
    truncatedBefore: false,
  });
  assert.equal(JSON.stringify(calls).includes('localAgentId'), false);
  assert.equal(JSON.stringify(calls).includes('attachments'), false);

  const invalid: NimiLocalAppStandardShell = {
    ...base,
    conversation: {
      ...base.conversation,
      subscribe: async () => ({
        events: (async function* () {
          yield {
            eventType: 1, messageType: 'runtime.agent.turn.completed', payload: {},
            conversationAnchorId: 'agent_anchor_01J', sequence: '1', turnId: 'agent_turn_01J',
          };
        })(),
        cancel: async () => undefined,
      }),
    },
  };
  const invalidSubscription = await createNimiLocalAppClient({ standardShell: invalid }).conversation.subscribe({
    agentHandle: handle, conversationAnchorId: 'agent_anchor_01J',
  });
  await assert.rejects(
    async () => { for await (const _event of invalidSubscription) { /* fail closed */ } },
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('Local App Conversation preserves whitespace-only deltas with bounded nonempty content', async () => {
  const base = standardShell([]);
  const fragments = ['第一条', ' ', '\n', '\r\n', ' \t', ' leading', 'trailing ', ' '.repeat(16 * 1024)];
  const stream = async (deltas: readonly string[]) => {
    const shell: NimiLocalAppStandardShell = {
      ...base,
      conversation: {
        ...base.conversation,
        subscribe: async () => ({
          events: (async function* () {
            for (const [index, delta] of deltas.entries()) yield {
              type: 'text-delta', conversationAnchorId: 'agent_anchor_01J',
              sequence: String(index + 1), turnId: 'agent_turn_01J', delta,
            };
          })(),
          cancel: async () => undefined,
        }),
      },
    };
    const subscription = await createNimiLocalAppClient({ standardShell: shell }).conversation.subscribe({
      agentHandle: `agent_ref_${'a'.repeat(43)}` as NimiLocalAppAgentHandle,
      conversationAnchorId: 'agent_anchor_01J',
    });
    const output: string[] = [];
    for await (const event of subscription) if (event.type === 'text-delta') output.push(event.delta);
    return output;
  };
  assert.deepEqual(await stream(fragments), fragments);
  for (const invalid of ['', 'a\0b', 'x'.repeat(16 * 1024 + 1), '界'.repeat(Math.floor(16 * 1024 / 3) + 1)]) {
    await assert.rejects(stream([invalid]), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  }
});

test('Local App text stream preserves whitespace-bearing deltas as content', async () => {
  const base = standardShell([]);
  const shell: NimiLocalAppStandardShell = {
    ...base,
    ai: {
      ...base.ai,
      text: {
        ...base.ai.text,
        streamTurn: async () => ({
          events: {
            async *[Symbol.asyncIterator]() {
              yield { type: 'delta', sequence: '1', traceId: 'trace-text', text: 'hello ', itemIndex: 0 };
              yield { type: 'delta', sequence: '2', traceId: 'trace-text', text: '\nworld', itemIndex: 0 };
              yield { type: 'completed', sequence: '3', traceId: 'trace-text', finishReason: 'stop' };
            },
          },
          cancel: async () => undefined,
        }),
      },
    },
  };
  const subscription = await createNimiLocalAppClient({ standardShell: shell }).ai.text.streamTurn({
    messages: [{ role: 'user', text: 'hello' }],
  });
  const events = [];
  for await (const event of subscription) events.push(event);
  assert.deepEqual(events.map((event) => event.type === 'delta' ? event.text : event.type === 'completed' ? event.finishReason : event.type), [
    'hello ', '\nworld', 'stop',
  ]);
});

test('App AIConfig exposes self-owner CAS and bounded Local/Cloud/preset options', async () => {
  const portableConfig = {
    owner: { owner: { oneofKind: 'app', app: { appId: 'app.example' } } },
    capabilities: [{
      capabilityContract: 'text.generate',
      requiredFeatures: [],
      route: {
        oneofKind: 'local',
        local: {},
      },
    }],
  } as const;
  const option = {
    loadoutRef: 'loadout:text', label: 'Local text', capabilityContract: 'text.generate',
    implementation: { implementationId: 'local.text', driverId: 'driver.local', driverDialect: 'v1' },
    implementationSupportedFeatures: [], configuredFeatures: [],
    verificationState: 'verified',
    state: 'ready', reasons: [],
  } as const;
  const cloudConnector = {
    connectorRef: 'connector:work',
    label: 'Work',
    provider: 'openai',
    state: 'ready',
    reasons: [],
    selectableDialects: ['openai.responses', 'openai.chat_completions'],
  } as const;
  const cloudTarget = {
    connectorRef: 'connector:work', label: 'GPT Test', capabilityContract: 'text.generate',
    target: { provider: 'openai', modelId: 'gpt-test', wireDialect: 'openai.chat_completions', targetSource: 'catalog' },
    supportedFeatures: [], state: 'ready', reasons: [],
  } as const;
  const presetVoice = {
    voiceId: 'serena', name: 'Serena', supportedLangs: ['en', 'zh'],
  } as const;
  const base = standardShell([]);
  const shell: NimiLocalAppStandardShell = {
    ...base,
    aiConfig: {
      get: async () => ({ config: portableConfig, revision: '1', effectiveSelections: [] }),
      overwrite: async () => ({ outcome: 'committed', config: portableConfig, revision: '2' }),
      listOptions: async (query) => query.kind === 'local-loadouts'
        ? ({ kind: query.kind, options: [option], truncated: false })
        : query.kind === 'cloud-connectors'
          ? ({ kind: query.kind, options: [cloudConnector], truncated: false })
          : query.kind === 'cloud-targets'
            ? ({ kind: query.kind, options: [cloudTarget], truncated: false })
            : ({ kind: query.kind, options: [presetVoice], truncated: false }),
      seedFromAccountDefault: async (input) => ({
        seededSlots: input.slots.map((slot) => slot.slotId),
        missingSlots: [],
      }),
      deleteSlot: async (input) => ({
        outcome: 'deleted' as const,
        revision: String(Number(input.expectedRevision) + 1),
      }),
    },
  };
  const client = createNimiLocalAppClient({ standardShell: shell });
  assert.deepEqual(await client.aiConfig.get(), { config: portableConfig, revision: '1', effectiveSelections: [] });
  assert.deepEqual((await client.aiConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'text.generate' })).options, [option]);
  assert.deepEqual((await client.aiConfig.listOptions({ kind: 'cloud-connectors', capabilityContract: 'text.generate' })).options, [cloudConnector]);
  const liveQuery = { kind: 'cloud-targets' as const, capabilityContract: 'text.generate', connectorRef: 'connector:work', refreshLive: true };
  assert.deepEqual((await client.aiConfig.listOptions(liveQuery)).options, [cloudTarget]);
  await assert.rejects(client.aiConfig.listOptions({ ...liveQuery, refreshLive: 1 } as never));
  await assert.rejects(client.aiConfig.listOptions({ kind: 'cloud-connectors', capabilityContract: 'text.generate', refreshLive: true } as never));
  assert.deepEqual((await client.aiConfig.listOptions({ kind: 'cloud-targets', capabilityContract: 'text.generate', connectorRef: 'connector:work' })).options, [cloudTarget]);
  assert.deepEqual((await client.aiConfig.listOptions({ kind: 'preset-voices' })).options, [presetVoice]);
  assert.deepEqual((await client.aiConfig.listOptions({ kind: 'preset-voices', slotId: 'fast' })).options, [presetVoice]);
  assert.equal(Object.isFrozen((await client.aiConfig.listOptions({ kind: 'preset-voices' })).options[0]), true);
  assert.equal((await client.aiConfig.overwrite({ expectedRevision: '1', capabilities: portableConfig.capabilities })).outcome, 'committed');
  assert.deepEqual(
    await client.aiConfig.seedFromAccountDefault({ slots: [{ slotId: 'fast', capabilityContracts: ['text.generate'], routePolicy: 'local-only' }] }),
    { seededSlots: ['fast'], missingSlots: [] },
  );
  assert.deepEqual(
    await client.aiConfig.deleteSlot({ slotId: 'fast', expectedRevision: '2' }),
    { outcome: 'deleted', revision: '3' },
  );
  assert.deepEqual(Object.keys(client.aiConfig), ['get', 'overwrite', 'listOptions', 'seedFromAccountDefault', 'deleteSlot']);

  const unsafeShell: NimiLocalAppStandardShell = {
    ...base,
    aiConfig: {
      ...shell.aiConfig,
      listOptions: async () => ({
        kind: 'preset-voices', truncated: false,
        options: [{ ...presetVoice, provider: 'must-not-project' }],
      }),
    },
  };
  await assert.rejects(
    () => createNimiLocalAppClient({ standardShell: unsafeShell }).aiConfig.listOptions({ kind: 'preset-voices' }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );

  const externalExecutor = {
    executorRef: 'exec-ollama-1',
    displayName: 'Local Ollama',
    adapterKind: 'ollama',
    locality: 'same_host',
    state: 'ready',
    reasons: [],
  } as const;
  const externalTarget = {
    executorRef: 'exec-ollama-1',
    targetRef: 'qwen3:8b',
    displayName: 'Qwen3 8B',
    capabilityContract: 'text.generate',
    adapterKind: 'ollama',
    locality: 'same_host',
    supportedFeatures: [],
    state: 'ready',
    reasons: [],
    modelName: 'qwen3:8b',
    contextLength: 32768,
  } as const;
  const externalConfig = {
    owner: { owner: { oneofKind: 'app' as const, app: { appId: 'app.local' } } },
    capabilities: [{
      capabilityContract: 'text.generate',
      requiredFeatures: [],
      route: { oneofKind: 'external' as const, external: { executorRef: 'exec-ollama-1', targetRef: 'qwen3:8b' } },
    }],
  };
  const externalEffective = [{
    capabilityContract: 'text.generate',
    state: 'ready' as const,
    resource: { oneofKind: 'external' as const, external: { executor: externalExecutor, target: externalTarget } },
    reasons: [],
  }];
  const externalShell: NimiLocalAppStandardShell = {
    ...base,
    aiConfig: {
      ...base.aiConfig,
      get: async () => ({ config: externalConfig, revision: '3', effectiveSelections: externalEffective }),
      overwrite: async () => ({ outcome: 'committed', config: externalConfig, revision: '4' }),
      listOptions: async (query) => query.kind === 'external-executors'
        ? ({ kind: query.kind, options: [externalExecutor], truncated: false })
        : ({ kind: 'external-targets', options: [externalTarget], truncated: false }),
    },
  };
  const externalClient = createNimiLocalAppClient({ standardShell: externalShell });
  const extSnapshot = await externalClient.aiConfig.get();
  assert.equal(extSnapshot.config?.capabilities[0]?.route.oneofKind, 'external');
  assert.equal(extSnapshot.effectiveSelections[0]?.resource?.oneofKind, 'external');
  assert.deepEqual(
    (await externalClient.aiConfig.listOptions({ kind: 'external-executors', capabilityContract: 'text.generate' })).options,
    [externalExecutor],
  );
  assert.deepEqual(
    (await externalClient.aiConfig.listOptions({
      kind: 'external-targets', capabilityContract: 'text.generate', executorRef: 'exec-ollama-1',
    })).options,
    [externalTarget],
  );
  assert.equal(
    (await externalClient.aiConfig.overwrite({ expectedRevision: '3', capabilities: externalConfig.capabilities })).outcome,
    'committed',
  );
  // Reject targetRevision on input
  await assert.rejects(
    () => externalClient.aiConfig.overwrite({
      expectedRevision: '3',
      capabilities: [{
        capabilityContract: 'text.generate',
        requiredFeatures: [],
        route: {
          oneofKind: 'external',
          external: { executorRef: 'exec-ollama-1', targetRef: 'qwen3:8b', targetRevision: '1' },
        },
      } as never],
    }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  // Reject leaked baseUrl / workflow graph on projection
  const leakedExternalShell: NimiLocalAppStandardShell = {
    ...base,
    aiConfig: {
      ...externalShell.aiConfig,
      listOptions: async () => ({
        kind: 'external-executors',
        truncated: false,
        options: [{ ...externalExecutor, baseUrl: 'http://127.0.0.1:11434' }],
      }),
    },
  };
  await assert.rejects(
    () => createNimiLocalAppClient({ standardShell: leakedExternalShell }).aiConfig.listOptions({
      kind: 'external-executors', capabilityContract: 'text.generate',
    }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID',
  );
});

test('WorldCore list accepts the exact owner DTO and rejects raw or credential-adjacent projections', async () => {
  const world = {
    id: 'world-1', canEdit: true, schemaVersion: '1', contentRevision: 1, contentHash: 'a'.repeat(64),
    origin: { kind: 'manual' }, visibility: 'private',
    lorebookDeclaration: { identityBaseSetting: 'A test world.', rolePlacements: [], worldRules: [] },
    core: {
      identity: { name: 'Harbor', summary: 'A coastal world.' }, presentation: {},
      narrative: { setting: 'An archipelago whose towns record the tides in songs.' },
      discovery: { topicIds: ['journey'] },
      ontology: { entityKinds: [], relationshipTypes: [] },
      timeModel: { mode: 'static', flowRatio: 1, isPaused: true,
        anchor: { realStartedAt: '2026-08-06T00:00:00Z', worldStartedAt: 'year 1', worldStartedAtDisplay: 'Year 1' },
        pausedWorldTime: null, calendar: null, displayFormat: null },
      timeline: { events: [] }, entities: [], relationships: [],
      systems: [{ systemId: 'biology', name: 'Biology', summary: 'Local generations.', parameters: { generation: 3, token: 'story item' } }],
      scenes: [], assets: { resourceRefs: [], intents: [] }, authoring: { source: 'manual' },
    },
    createdAt: '2026-08-06T00:00:00Z', updatedAt: '2026-08-06T00:00:00Z',
  };
  const base = standardShell([]);
  const exact: NimiLocalAppStandardShell = {
    ...base,
    realm: { ...base.realm, worldCore: { ...base.realm.worldCore,
      list: async () => [world], get: async () => world, create: async () => world, replace: async () => world,
    } },
  };
  const worldCore = createNimiLocalAppClient({ standardShell: exact }).realm.worldCore;
  const listed = await worldCore.list();
  assert.equal(listed[0]?.id, 'world-1');
  const input = { core: world.core, origin: world.origin, lorebookDeclaration: world.lorebookDeclaration };
  assert.deepEqual(await worldCore.get('world-1'), world);
  assert.deepEqual(await worldCore.create(input as never), world);
  assert.deepEqual(await worldCore.replace('world-1', { ...input, baseContentHash: world.contentHash, baseContentRevision: world.contentRevision } as never), world);
  assert.deepEqual(listed[0], world);

  const nullable: NimiLocalAppStandardShell = {
    ...base,
    realm: { ...base.realm, worldCore: { ...base.realm.worldCore, list: async () => [{ ...world, canEdit: false, lorebookDeclaration: null }] } },
  };
  const existing = await createNimiLocalAppClient({ standardShell: nullable }).realm.worldCore.list();
  assert.equal(existing[0]?.lorebookDeclaration, null);
  assert.equal(existing[0]?.canEdit, false);

  const { canEdit: _canEdit, ...missingEditAccess } = world;
  for (const malformed of [
    missingEditAccess,
    { ...world, canEdit: 'true' },
    { ...world, lorebookDeclaration: undefined },
    { ...world, lorebookDeclaration: {} },
    { ...world, rawBody: '{}' },
    { ...world, core: { ...world.core, authorization: 'Bearer private' } },
  ]) {
    const shell: NimiLocalAppStandardShell = {
      ...base,
      realm: { ...base.realm, worldCore: { ...base.realm.worldCore, list: async () => [malformed] } },
    };
    await assert.rejects(
      () => createNimiLocalAppClient({ standardShell: shell }).realm.worldCore.list(),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID',
    );
  }
});

test('canonical protected operations reach typed ingress and preserve owner-unavailable', async () => {
  const calls: string[] = [];
  const client = createNimiLocalAppClient({ standardShell: standardShell(calls) });
  const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle;
  const operations: Array<() => Promise<unknown>> = [
    () => client.ai.text.streamTurn({
      messages: [{ role: 'user', text: 'hello' }], temperature: 0, topP: 0, maxTokens: 0,
      topK: 0, presencePenalty: 0, frequencyPenalty: 0, stop: ['END'], seed: 0,
    }),
    () => client.ai.scenario.execute({ type: 'text-embed', inputs: ['hello'] }),
    () => client.ai.scenarioJobs.submit({
      type: 'image-generate', prompt: 'hello', negativePrompt: '', n: 1,
      size: '', aspectRatio: '', quality: '', style: '', seed: 0,
      inputs: [
        { role: 'reference', mediaKind: 'image', ref: { httpsUrl: 'https://example.com/reference.png' } },
        { role: 'mask', mediaKind: 'image', ref: { httpsUrl: 'https://example.com/mask.png' } },
      ],
    }),
    () => client.ai.scenarioJobs.get('job-1'),
    () => client.ai.scenarioJobs.subscribe('job-1'),
    () => client.ai.scenarioJobs.cancel('job-1'),
    () => client.ai.artifacts.read('artifact-1'),
    () => client.ai.artifacts.upload({ bytes: new Uint8Array([1, 2]), mimeType: 'text/vnd.abc' }),
    () => client.ai.voiceAssets.list(),
    () => client.aiConfig.get(),
    () => client.aiConfig.seedFromAccountDefault({ slots: [{ slotId: 'fast', capabilityContracts: ['text.generate'], routePolicy: 'local-only' }] }),
    () => client.aiConfig.deleteSlot({ slotId: 'fast', expectedRevision: '1' }),
    () => client.storage.readJson('settings.json'),
    () => client.storage.writeJson('settings.json', {}),
    () => client.storage.removeJson('settings.json'),
    () => client.realm.worldCore.list(),
    () => client.realm.worldCore.create({
      core: {},
      lorebookDeclaration: { identityBaseSetting: 'A test world.', rolePlacements: [], worldRules: [] },
      origin: { kind: 'manual' },
    } as never),
    () => client.agents.listReferences(),
    () => client.conversation.open({ agentHandle: handle }),
    () => client.conversation.send({ agentHandle: handle, conversationAnchorId: 'anchor', requestId: 'request', parts: [{ kind: 'text', text: 'hello' }] }),
    () => client.conversation.uploadAttachment({ agentHandle: handle, conversationAnchorId: 'anchor', mimeType: 'image/png', bytes: Uint8Array.of(1) }),
    () => client.conversation.readArtifact({ agentHandle: handle, conversationAnchorId: 'anchor', artifactId: 'artifact-1' }),
    () => client.conversation.transcribeVoice({ agentHandle: handle, conversationAnchorId: 'anchor', requestId: 'voice-request', mimeType: 'audio/webm', audioBytes: Uint8Array.of(1) }),
    () => client.conversation.interruptTurn({ agentHandle: handle, conversationAnchorId: 'anchor' }),
    () => client.conversation.subscribe({ agentHandle: handle, conversationAnchorId: 'anchor' }),
    () => client.conversation.snapshot({ agentHandle: handle, conversationAnchorId: 'anchor' }),
    () => client.agentConfigure.sharedAIConfig.get(),
    () => client.agentConfigure.sharedAIConfig.overwrite({ expectedRevision: '0', capabilities: [] }),
    () => client.agentConfigure.sharedAIConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'text.generate' }),
    () => client.agentConfigure.autonomy.snapshot({ agentHandle: handle }),
    () => client.agentConfigure.autonomy.update({
      agentHandle: handle,
      expectedAutonomyRevision: '1',
      intent: { enabled: true },
    }),
    () => client.agentConfigure.presentation.snapshot({ agentHandle: handle }),
    () => client.agentConfigure.presentation.commit({
      agentHandle: handle,
      expectedPresentationRevision: '0',
      intent: {
        contentFormat: 'vrm',
        avatarAssetRef: '',
        expressionProfileRef: '',
        idlePreset: '',
        interactionPolicyRef: '',
        defaultVoiceReference: '',
        avatarAutoplay: false,
        backgroundAssetRef: '',
      },
      importedAssets: [],
    }),
  ];
  for (const operation of operations) {
    await assert.rejects(operation, isTypedOwnerUnavailable);
  }
  assert.deepEqual(calls, [
    'ai.text.streamTurn',
    'ai.scenario.execute',
    'ai.scenarioJobs.submit',
    'ai.scenarioJobs.get',
    'ai.scenarioJobs.subscribe',
    'ai.scenarioJobs.cancel',
    'ai.artifacts.read',
    'ai.artifacts.upload',
    'ai.voiceAssets.list',
    'aiConfig.get',
    'aiConfig.seedFromAccountDefault',
    'aiConfig.deleteSlot',
    'storage.readJson',
    'storage.writeJson',
    'storage.removeJson',
    'realm.worldCore.list',
    'realm.worldCore.create',
    'agents.listReferences',
    'conversation.open',
    'conversation.send',
    'conversation.uploadAttachment',
    'conversation.readArtifact',
    'conversation.transcribeVoice',
    'conversation.interruptTurn',
    'conversation.subscribe',
    'conversation.snapshot',
    'agentConfigure.sharedAIConfig.get',
    'agentConfigure.sharedAIConfig.overwrite',
    'agentConfigure.sharedAIConfig.listOptions',
    'agentConfigure.autonomy.snapshot',
    'agentConfigure.autonomy.update',
    'agentConfigure.presentation.snapshot',
    'agentConfigure.presentation.commit',
  ]);

  assert.equal(calls.length, operations.length);
});

test('local-app image generation preserves the random or nonnegative int32 seed carrier', async () => {
  const calls: string[] = [];
  const jobs = createNimiLocalAppClient({ standardShell: standardShell(calls) }).ai.scenarioJobs;
  const spec = {
    type: 'image-generate' as const,
    prompt: 'hello', negativePrompt: '', size: '', aspectRatio: '', quality: '', style: '',
  };
  for (const seed of [0, 2_147_483_647]) {
    await assert.rejects(() => jobs.submit({ ...spec, seed }), isTypedOwnerUnavailable);
  }
  assert.deepEqual(calls, ['ai.scenarioJobs.submit', 'ai.scenarioJobs.submit']);
  for (const seed of [-2, -2_147_483_648, 2_147_483_648, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(
      () => jobs.submit({ ...spec, seed }),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
    );
  }
  assert.deepEqual(calls, ['ai.scenarioJobs.submit', 'ai.scenarioJobs.submit']);
});

test('protected image Job preserves omitted, zero and random seed at the shell boundary', async () => {
  const base = standardShell([]);
  const captured: Array<number | undefined> = [];
  const jobs = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs, async submit(spec) {
      assert.equal(spec.type, 'image-generate');
      if (spec.type !== 'image-generate') throw new Error('expected image Job');
      captured.push(spec.seed);
      throw Object.assign(new Error('isolated owner boundary'), { reasonCode: 'local-app-owner-unavailable', retryable: false });
    } } },
  } }).ai.scenarioJobs;
  for (const seed of [undefined, 0, -1]) {
    await assert.rejects(jobs.submit({ type:'image-generate',prompt:'portrait',negativePrompt:'',size:'512x512',aspectRatio:'',quality:'',style:'',
      ...(seed === undefined ? {} : {seed}) }), isTypedOwnerUnavailable);
  }
  assert.deepEqual(captured, [undefined, 0, -1]);
});

test('protected synthesis alignment retains zero, validates typed units and survives the Runtime adapter', async () => {
  const base = standardShell([]);
  const alignment = {unit:'word',tokens:[{token:'Hello',startMs:0,endMs:400},{token:' ',startMs:400,endMs:650},{token:'Nimi',startMs:650,endMs:1050}]};
  const artifact = {artifactId:'aligned-audio',mimeType:'audio/wav',bytes:new Uint8Array(),sizeBytes:58,sha256:'digest',durationMs:1200,width:0,height:0,sampleRateHz:24000,channels:1,speechAlignment:alignment as unknown};
  const job = {jobId:'aligned-job',scenarioType:'speech-synthesize',status:'completed',progressPercent:100,progressCurrentStep:1,progressTotalSteps:1,reasonCode:'',reasonDetail:'',traceId:'trace',artifacts:[artifact],createdAt:null,updatedAt:null};
  const client = createNimiLocalAppClient({standardShell:{...base,ai:{...base.ai,scenarioJobs:{...base.ai.scenarioJobs,async get(){return {job,asset:null,voiceReference:null}}}}}});
  const get = await client.ai.scenarioJobs.get('aligned-job');
  assert.deepEqual(get.job.artifacts[0]!.speechAlignment,alignment);
  const runtime = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  const response = await runtime.getScenarioJob({jobId:'aligned-job'});
  assert.equal(response.job!.artifacts[0]!.speechAlignment!.unit,1);
  assert.equal(response.job!.artifacts[0]!.speechAlignment!.tokens[0]!.startMs,'0');
  assert.equal(response.job!.artifacts[0]!.speechAlignment!.tokens[2]!.startMs,'650');
  for (const invalid of [null,{unit:'word',tokens:[]},{unit:'other',tokens:alignment.tokens},{...alignment,accessToken:'forbidden'},{unit:'word',tokens:[{token:'x',endMs:400}]},{unit:'word',tokens:[{token:'x',startMs:-1,endMs:400}]},{unit:'word',tokens:[{token:'x',startMs:500,endMs:400}]}]) {
    artifact.speechAlignment=invalid;
    await assert.rejects(client.ai.scenarioJobs.get('aligned-job'));
  }
  artifact.speechAlignment=alignment;artifact.mimeType='image/png';
  await assert.rejects(client.ai.scenarioJobs.get('aligned-job'));
});

test('protected image controls reach the shell and reject invalid animation carriers', async () => {
  const base = standardShell([]);
  const captured: unknown[] = [];
  const jobs = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs, async submit(spec) {
      captured.push(spec);
      throw Object.assign(new Error('isolated owner boundary'), { reasonCode: 'local-app-owner-unavailable', retryable: false });
    } } },
  } }).ai.scenarioJobs;
  const spec = { type: 'image-generate' as const, prompt: 'edit', negativePrompt: '', size: '', aspectRatio: '', quality: 'low', style: '' };
  const markup = {
    ...spec,
    complexity: 'high' as const,
    outputFormat: 'webp' as const,
    background: 'transparent' as const,
    inputs: [
      { role: 'reference', mediaKind: 'image' as const, ref: { artifactId: 'source' } },
      { role: 'markup', mediaKind: 'image' as const, ref: { artifactId: 'overlay' } },
    ],
  };
  const gif = { ...spec, outputFormat: 'gif' as const, frameCount: 16, frameDurationMs: 36 };
  await assert.rejects(jobs.submit(markup), isTypedOwnerUnavailable);
  await assert.rejects(jobs.submit(gif), isTypedOwnerUnavailable);
  assert.deepEqual(captured, [markup, gif]);
  for (const invalid of [
    { ...gif, background: 'white' } as never,
    { ...gif, frameCount: 17 },
    { ...gif, frameDurationMs: 19 },
    { ...gif, outputFormat: 'png' as const },
    { ...spec, referenceImageArtifactId: 'legacy' } as never,
    { ...spec, markupArtifactId: 'legacy' } as never,
  ]) {
    await assert.rejects(jobs.submit(invalid), (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID');
  }
  assert.equal(captured.length, 2);
});

test('image runner preserves canonical inputs and controls through the Runtime-to-protected-App conversion', async () => {
  const base = standardShell([]);
  const captured: Array<Record<string, unknown>> = [];
  const client = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs, async submit(spec) {
      captured.push({ ...spec });
      throw Object.assign(new Error('isolated owner boundary'), { reasonCode: 'local-app-owner-unavailable', retryable: false });
    } } },
  } });
  const runtime = { ai: createNimiLocalAppRuntimeScenarioJobClient(client.ai) };
  const controls = [
    {
      inputs: [
        { role: 'reference', mediaKind: 'image' as const, ref: { artifactId: 'second-selected' } },
        { role: 'reference', mediaKind: 'image' as const, ref: { artifactId: 'first-selected' } },
      ],
    },
    {
      inputs: [{ role: 'reference', mediaKind: 'image' as const, ref: { artifactId: 'source' } }],
      complexity: 'high' as const,
      outputFormat: 'svg' as const,
    },
    {
      inputs: [
        { role: 'reference', mediaKind: 'image' as const, ref: { artifactId: 'source' } },
        { role: 'markup', mediaKind: 'image' as const, ref: { artifactId: 'overlay' } },
      ],
      complexity: 'low' as const,
      outputFormat: 'webp' as const,
      background: 'transparent' as const,
    },
    { outputFormat: 'gif' as const, frameCount: 16, frameDurationMs: 36 },
  ];
  for (const value of controls) {
    await assert.rejects(runNimiRuntimeImageGeneration({ runtime, head: { appId: 'app.test' }, prompt: 'image test', requestId: 'image-test-request', idempotencyKey: 'image-test-key', ...value }), isTypedOwnerUnavailable);
  }
  for (let i = 0; i < controls.length; i++) {
    for (const [key, value] of Object.entries(controls[i]!)) assert.deepEqual(captured[i]![key], value, `lost ${key}`);
  }
});

test('local-app image generation admits ordered MediaInputItem[] without 2..=14 clamp and rejects malformed items', async () => {
  const calls: string[] = [];
  const jobs = createNimiLocalAppClient({ standardShell: standardShell(calls) }).ai.scenarioJobs;
  const spec = {
    type: 'image-generate' as const,
    prompt: 'edit this image', negativePrompt: '', size: '', aspectRatio: '', quality: '', style: '',
    inputs: [{ role: 'reference', mediaKind: 'image' as const, ref: { artifactId: 'artifact-image-source-1' } }],
  };
  await assert.rejects(() => jobs.submit(spec), isTypedOwnerUnavailable);
  const fifteenRefs = Array.from({ length: 15 }, (_, index) => ({
    role: 'reference',
    mediaKind: 'image' as const,
    ref: { artifactId: `artifact-ref-${index}` },
  }));
  await assert.rejects(() => jobs.submit({ ...spec, inputs: fifteenRefs }), isTypedOwnerUnavailable);
  assert.deepEqual(calls, ['ai.scenarioJobs.submit', 'ai.scenarioJobs.submit']);

  await assert.rejects(
    () => jobs.submit({ ...spec, inputs: [{ role: 'reference', mediaKind: 'image', ref: { artifactId: ' artifact-image-source-1 ' } }] }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => jobs.submit({ ...spec, inputs: [{ role: 'reference', mediaKind: 'image', ref: { httpsUrl: 'http://insecure.example.test/ref.png' } }] }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  await assert.rejects(
    () => jobs.submit({ ...spec, referenceImages: ['https://example.test/reference.png'] } as never),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  assert.deepEqual(calls, ['ai.scenarioJobs.submit', 'ai.scenarioJobs.submit']);
});

test('local-app artifact upload validates the closed media input and exact custody projection', async () => {
  const expiresAt = { seconds: '1800000000', nanos: 0 };
  const calls: unknown[] = [];
  const base = standardShell([]);
  const shell: NimiLocalAppStandardShell = {
    ...base,
    ai: {
      ...base.ai,
      artifacts: {
        ...base.ai.artifacts,
        async upload(input) {
          calls.push(input);
          assert.ok(input.bytes, 'this fixture models only inline uploads');
          return { artifactId: 'artifact-upload-1', expiresAt, sizeBytes: input.bytes.length, mimeType: input.mimeType };
        },
      },
    },
  };
  const client = createNimiLocalAppClient({ standardShell: shell });
  await assert.deepEqual(
    await client.ai.artifacts.upload({ bytes: new Uint8Array([1, 2]), mimeType: 'text/vnd.abc' }),
    { artifactId: 'artifact-upload-1', expiresAt, sizeBytes: 2, mimeType: 'text/vnd.abc' },
  );
  // The carrier receives a detached exact byte range, never a JSON number array.
  assert.deepEqual(calls, [{ bytes: new Uint8Array([1, 2]), mimeType: 'text/vnd.abc' }]);
  const window = new Uint8Array([9, 1, 2, 9]).subarray(1, 3);
  await client.ai.artifacts.upload({ bytes: window, mimeType: 'text/vnd.abc' });
  const sent = (calls.at(-1) as { bytes: Uint8Array }).bytes;
  assert.deepEqual([...sent], [1, 2]);
  assert.equal(sent.byteOffset, 0);
  assert.equal(sent.buffer.byteLength, 2);
  for (const bytes of [[1, 2], new Float64Array([1, 2]), new DataView(new ArrayBuffer(2)), new Uint8ClampedArray([1, 2])]) {
    await assert.rejects(
      () => client.ai.artifacts.upload({ bytes: bytes as never, mimeType: 'text/vnd.abc' }),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
    );
  }
  for (const mimeType of ['image/png', 'audio/wav', 'audio/mpeg', 'audio/flac', 'video/mp4', 'application/pdf']) {
    await assert.rejects(client.ai.artifacts.upload({ bytes: window, mimeType } as never),
      { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  }
});

test('video face replacement requires an explicit policy through both App and Runtime SDK inputs', async () => {
  const captured: unknown[] = [];
  const base = standardShell([]);
  const job = { jobId: 'face-video-job', scenarioType: 'video-face-swap', status: 'submitted', progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: '', reasonDetail: '', artifacts: [], traceId: '', createdAt: null, updatedAt: null };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs, async submit(spec) { captured.push(spec); return { job }; } } } } });
  const spec = { type: 'video-face-swap' as const, referenceImageArtifactId: 'reference-1', targetVideoArtifactId: 'video-1', noFacePolicy: 'preserve-frame' as const };
  assert.equal((await client.ai.scenarioJobs.submit(spec)).job.scenarioType, 'video-face-swap');
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  await adapter.submitScenarioJob({ scenarioType: ScenarioType.VIDEO_FACE_SWAP, executionMode: ExecutionMode.ASYNC_JOB, spec: { spec: { oneofKind: 'videoFaceSwap', videoFaceSwap: { referenceImageArtifactId: 'reference-1', targetVideoArtifactId: 'video-1', noFacePolicy: FaceSwapNoFacePolicy.PRESERVE_FRAME } } }, requestId: '', idempotencyKey: '', labels: {}, extensions: [] });
  assert.deepEqual(captured, [spec, spec]);
  for (const invalid of [{ ...spec, noFacePolicy: undefined }, { ...spec, noFacePolicy: 'continue' }, { ...spec, targetVideoArtifactId: '' }, { ...spec, modelId: 'override' }]) await assert.rejects(() => client.ai.scenarioJobs.submit(invalid as never));
  await assert.rejects(() => client.ai.scenario.execute(spec as never));
  assert.equal(captured.length, 2);
});

test('local-app T2V forwards reference audio without requiring a visual input', async () => {
  const base = standardShell([]);
  const calls: unknown[] = [];
  const ownerFailure = Object.assign(new Error('provider rejected reference audio'), { reasonCode: 'upstream-failed' });
  const client = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
      async submit(spec) { calls.push(spec); throw ownerFailure; },
    } },
  } });
  const spec = {
    type: 'video-generate' as const, mode: 't2v' as const,
    prompt: 'A harbor.', negativePrompt: '',
    inputs: [{ role: 'reference', mediaKind: 'audio' as const, ref: { httpsUrl: 'https://media.example.test/reference.mp3' } }],
    options: { resolution: '720p', ratio: '16:9', durationSeconds: 4 },
  };
  await assert.rejects(() => client.ai.scenarioJobs.submit(spec), error => error === ownerFailure);
  assert.deepEqual(calls, [spec]);
});

test('local-app video jobs admit only the canonical seed range', async () => {
  const calls: unknown[] = [];
  const base = standardShell([]);
  const job = {
    jobId: 'job-video-1', scenarioType: 'video-generate' as const, status: 'submitted' as const,
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
    reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace-video-1',
    createdAt: null, updatedAt: null,
  };
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        scenarioJobs: {
          ...base.ai.scenarioJobs,
          async submit(spec) {
            calls.push(spec);
            return { job };
          },
        },
      },
    },
  });
  const spec = {
    type: 'video-generate' as const,
    prompt: 'draw a moon',
    negativePrompt: '',
    mode: 't2v' as const,
    inputs: [],
    options: { resolution: '720p', ratio: '16:9', seed: -1 },
  };

  await assert.deepEqual(await client.ai.scenarioJobs.submit(spec), { job });
  assert.deepEqual(calls, [spec]);
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  await adapter.submitScenarioJob(buildNimiRuntimeGenerationSubmitRequest(
    { appId: 'app.test' },
    {
      scenario: createNimiVideoGenerationScenario({
        kind: 'video', mode: 't2v', prompt: 'draw a moon',
        options: { resolution: '720p', ratio: '16:9', seed: -1 },
      }),
      requestId: 'request-video-seed',
      idempotencyKey: 'idempotency-video-seed',
    },
  ));
  assert.equal((calls[1] as { options: { seed: number } }).options.seed, -1);
  await assert.rejects(
    () => client.ai.scenarioJobs.submit({
      ...spec,
      options: { ...spec.options, seed: 4_294_967_296 },
    }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
});

test('local-app World jobs carry text through the async SDK and reject provider configuration', async () => {
  const calls: unknown[] = [];
  const base = standardShell([]);
  const job = {
    jobId: 'job-world-1', scenarioType: 'world-generate' as const, status: 'submitted' as const,
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
    reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace-world-1',
    createdAt: null, updatedAt: null,
  };
  const client = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
      async submit(spec, options) { calls.push([spec, options]); return { job }; },
    } },
  } });
  const spec = { type: 'world-generate' as const, prompt: 'a botanical conservatory', displayName: 'Garden' };
  assert.deepEqual(await client.ai.scenarioJobs.submit(spec), { job });
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  await adapter.submitScenarioJob({
    head: { appId: 'nimi.lab', subjectUserId: '', timeoutMs: 0 },
    scenarioType: ScenarioType.WORLD_GENERATE, executionMode: ExecutionMode.ASYNC_JOB,
    spec: { spec: { oneofKind: 'worldGenerate', worldGenerate: {
      textPrompt: spec.prompt, displayName: spec.displayName, tags: [], seed: '0', inputs: [],
    } } }, requestId: 'request-world', idempotencyKey: 'idempotency-world', labels: {}, extensions: [],
  });
  assert.deepEqual(calls[1], [spec, { clientSubmissionId: 'idempotency-world' }]);
  await assert.rejects(() => client.ai.scenarioJobs.submit({ ...spec, provider: 'worldlabs' } as never),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID');
});

test('World owned image projection is explicit and foreign carriers fail before transport', async () => {
  const calls: unknown[] = []; const base = standardShell([]);
  const job = { jobId: 'world-image', scenarioType: 'world-generate' as const, status: 'submitted' as const,
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace-world-image', createdAt: null, updatedAt: null };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async submit(spec) { calls.push(spec); return { job }; },
  } } } });
  for (const projection of ['ordinary', 'equirectangular-360'] as const) {
    const spec = { type: 'world-generate' as const, displayName: '', image: { artifactId: 'owned-image', projection } };
    await client.ai.scenarioJobs.submit(spec); assert.deepEqual(calls.at(-1), spec);
  }
  for (const image of [{ artifactId: 'owned-image' }, { artifactId: 'owned-image', projection: 'auto' },
    { artifactId: 'owned-image', projection: 'ordinary', uri: 'https://example.invalid/source.png' }, { mediaAssetId: 'provider-id', projection: 'ordinary' }]) {
    await assert.rejects(() => client.ai.scenarioJobs.submit({ type: 'world-generate', prompt: '', displayName: '', image } as never),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID');
  }
  assert.equal(calls.length, 2);
});

test('local-app Music adapter carries prompt, lyrics and bounded duration through the protected async carrier', async () => {
  const calls: unknown[] = [];
  const base = standardShell([]);
  const job = {
    jobId: 'job-music-1', scenarioType: 'music-generate' as const, status: 'submitted' as const,
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
    reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace-music-1',
    createdAt: null, updatedAt: null,
  };
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        scenarioJobs: {
          ...base.ai.scenarioJobs,
          async submit(spec, options) { calls.push([spec, options]); return { job }; },
        },
      },
    },
  });
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  const request: SubmitScenarioJobRequest = {
    head: { appId: 'nimi.lab', subjectUserId: '', timeoutMs: 0 },
    scenarioType: ScenarioType.MUSIC_GENERATE,
    executionMode: ExecutionMode.ASYNC_JOB,
    spec: { spec: { oneofKind: 'musicGenerate', musicGenerate: { prompt: 'bright synth-pop', negativePrompt: '', lyrics: '[Verse]\nCity lights.', style: '', title: '', durationSeconds: 0, instrumental: false, scoreConditioning: 0, returnGeneratedScore: false, inputs: [] } } },
    requestId: 'request-music', idempotencyKey: 'idempotency-music', labels: {}, extensions: [],
  };
  await adapter.submitScenarioJob(request);
  assert.deepEqual(calls, [[
    { type: 'music-generate', prompt: 'bright synth-pop', lyrics: '[Verse]\nCity lights.', instrumental: false, returnGeneratedScore: false },
    { clientSubmissionId: 'idempotency-music' },
  ]]);
  await adapter.submitScenarioJob({ ...request, spec: { spec: { oneofKind: 'musicGenerate', musicGenerate: { ...request.spec!.spec!.musicGenerate, durationSeconds: 120 } } } });
  assert.deepEqual(calls[1], [{ type: 'music-generate', prompt: 'bright synth-pop', lyrics: '[Verse]\nCity lights.', durationSeconds: 120, instrumental: false, returnGeneratedScore: false }, { clientSubmissionId: 'idempotency-music' }]);
  await assert.rejects(
    () => adapter.submitScenarioJob({ ...request, spec: { spec: { oneofKind: 'musicGenerate', musicGenerate: { ...request.spec!.spec!.musicGenerate, durationSeconds: 601 } } } }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
});

test('local-app voice creation uses one canonical contract with typed source provenance', async () => {
  const calls: unknown[] = [];
  const base = standardShell([]);
  const job = {
    jobId: 'job-voice-1', scenarioType: 'voice-create' as const, status: 'submitted' as const,
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
    reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace-voice-1',
    createdAt: null, updatedAt: null,
  };
  const asset = {
    voiceAssetId: 'voice-asset-1', creationSource: 'reference-audio' as const, status: 'active' as const,
    createdAt: null, updatedAt: null, expiresAt: null,
  };
  const voiceReference = { kind: 'voice_asset_id' as const, voiceAssetId: asset.voiceAssetId };
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        scenarioJobs: {
          ...base.ai.scenarioJobs,
          async submit(spec) {
            calls.push(spec);
            return { job };
          },
          async get() {
            return {
              job: { ...job, status: 'completed' as const, progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1 },
              asset,
              voiceReference,
            };
          },
        },
      },
    },
  });

  const referenceAudioSpec = {
    type: 'voice-create' as const,
    creationSource: 'reference-audio' as const,
    inputs: [{ role: 'reference' as const, mediaKind: 'audio' as const, ref: { artifactId: 'art-voice-ref-0' } }],
    languageHints: ['en'], preferredName: 'Nimi', text: 'Hello',
  };
  assert.deepEqual(await client.ai.scenarioJobs.submit(referenceAudioSpec), { job });
  assert.deepEqual(await client.ai.scenarioJobs.get(job.jobId), {
    job: { ...job, status: 'completed', progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1 },
    asset,
    voiceReference,
  });

  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  const request = (source: SubmitScenarioJobRequest['spec']): SubmitScenarioJobRequest => ({
    head: undefined, scenarioType: ScenarioType.VOICE_CREATE, executionMode: ExecutionMode.ASYNC_JOB,
    spec: source, requestId: 'request-voice', idempotencyKey: 'idempotency-voice', labels: {}, extensions: [],
  });
  await adapter.submitScenarioJob(request({
    spec: {
      oneofKind: 'voiceCreate',
      voiceCreate: {
        inputs: [{
          role: MediaInputRole.REFERENCE,
          mediaKind: MediaKind.AUDIO,
          ref: { source: { oneofKind: 'artifactId', artifactId: 'art-voice-ref-1' }, displayName: '' },
        }],
        source: {
          oneofKind: 'referenceAudio',
          referenceAudio: {
            languageHints: ['en'], preferredName: 'ArtifactVoice', text: 'Sample transcript',
          },
        },
      },
    },
  }));
  await adapter.submitScenarioJob(request({
    spec: {
      oneofKind: 'voiceCreate',
      voiceCreate: {
        inputs: [],
        source: {
          oneofKind: 'textDescription',
          textDescription: { instructionText: 'Warm and calm', previewText: 'Hello', language: 'en', preferredName: 'Designed' },
        },
      },
    },
  }));

  assert.deepEqual(calls, [
    referenceAudioSpec,
    {
      type: 'voice-create', creationSource: 'reference-audio',
      inputs: [{ role: 'reference', mediaKind: 'audio', ref: { artifactId: 'art-voice-ref-1' } }],
      languageHints: ['en'], preferredName: 'ArtifactVoice', text: 'Sample transcript',
    },
    {
      type: 'voice-create', creationSource: 'text-description',
      instructionText: 'Warm and calm', previewText: 'Hello', language: 'en', preferredName: 'Designed',
    },
  ]);

  for (const invalid of [
    { ...referenceAudioSpec, inputs: [] },
    { ...referenceAudioSpec, referenceAudioMime: 'audio/wav' } as never,
    { ...referenceAudioSpec, languageHints: [''] },
  ]) {
    await assert.rejects(
      () => client.ai.scenarioJobs.submit(invalid),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
    );
  }
  await assert.rejects(
    () => adapter.submitScenarioJob(request({
      spec: {
        oneofKind: 'voiceCreate',
        voiceCreate: { inputs: [], source: undefined as never },
      },
    })),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_INPUT_INVALID',
  );
  assert.equal(calls.length, 3);
});

test('local-app voice runner preserves the trimmed terminal result and consumes one carrier Get', async () => {
  const base = standardShell([]);
  let localGets = 0;
  const submittedJob = {
    jobId: 'job-voice-terminal', scenarioType: 'voice-create' as const, status: 'submitted' as const,
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 1,
    reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace-voice-terminal',
    createdAt: { seconds: '10', nanos: 1 }, updatedAt: { seconds: '10', nanos: 1 },
  };
  const completedJob = {
    ...submittedJob,
    status: 'completed' as const,
    progressPercent: 100,
    progressCurrentStep: 1,
    updatedAt: { seconds: '20', nanos: 2 },
  };
  const asset = {
    voiceAssetId: 'voice-asset-terminal', creationSource: 'text-description' as const, status: 'active' as const,
    createdAt: { seconds: '20', nanos: 2 }, updatedAt: { seconds: '20', nanos: 2 }, expiresAt: null,
  };
  const voiceReference = { kind: 'voice_asset_id' as const, voiceAssetId: asset.voiceAssetId };
  const shell: NimiLocalAppStandardShell = {
    ...base,
    ai: {
      ...base.ai,
      scenarioJobs: {
        ...base.ai.scenarioJobs,
        async submit() { return { job: submittedJob }; },
        async get() {
          localGets += 1;
          return { job: completedJob, asset, voiceReference };
        },
        async subscribe() {
          return {
            events: (async function* () {
              yield {
                eventType: 'completed' as const,
                sequence: '1',
                traceId: completedJob.traceId,
                timestamp: completedJob.updatedAt,
                job: completedJob,
              };
            })(),
            async cancel() {},
          };
        },
      },
    },
  };
  const local = createNimiLocalAppClient({ standardShell: shell });
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(local.ai);
  const result = await runNimiRuntimeScenarioJob({
    ai: adapter,
    request: {
      head: undefined,
      scenarioType: ScenarioType.VOICE_CREATE,
      executionMode: ExecutionMode.ASYNC_JOB,
      spec: {
        spec: {
          oneofKind: 'voiceCreate',
          voiceCreate: {
            inputs: [],
            source: {
              oneofKind: 'textDescription',
              textDescription: {
                instructionText: 'Warm and calm',
                previewText: 'Hello',
                language: 'en',
                preferredName: 'Designed',
              },
            },
          },
        },
      },
      requestId: 'request-voice-terminal',
      idempotencyKey: 'idempotency-voice-terminal',
      labels: {},
      extensions: [],
    },
  });

  assert.equal(result.job.status, ScenarioJobStatus.COMPLETED);
  assert.deepEqual(result.asset, {
    voiceAssetId: asset.voiceAssetId,
    status: VoiceAssetStatus.ACTIVE,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
    expiresAt: undefined,
    creationSource: VoiceCreationSource.TEXT_DESCRIPTION,
  });
  assert.deepEqual(result.voiceReference, {
    kind: VoiceReferenceKind.VOICE_ASSET,
    reference: { oneofKind: 'voiceAssetId', voiceAssetId: asset.voiceAssetId },
  });
  assert.deepEqual(result.artifacts, []);
  assert.equal(localGets, 1);

});

test('local-app Scenario Job adapter runs the unchanged SDK image runner without reading artifact bytes', async () => {
  const calls: unknown[] = [];
  const base = standardShell([]);
  const job = {
    jobId: 'job-1', scenarioType: 'image-generate' as const, status: 'completed' as const,
    progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1,
    reasonCode: '', reasonDetail: '', traceId: 'trace-1',
    artifacts: [{
      artifactId: 'artifact-1', mimeType: 'image/png', bytes: new Uint8Array(), sizeBytes: 2,
      sha256: 'sha256', durationMs: 0, width: 1, height: 1, sampleRateHz: 0, channels: 0,
      seed: 41,
    }],
    createdAt: null, updatedAt: null,
  };
  const shell: NimiLocalAppStandardShell = {
    ...base,
    ai: {
      ...base.ai,
      scenarioJobs: {
        async submit(spec) { calls.push(['submit', spec]); return { job }; },
        async get(jobId) { calls.push(['get', jobId]); return { job, asset: null, voiceReference: null }; },
        async subscribe(jobId) {
          calls.push(['subscribe', jobId]);
          return {
            events: (async function* () {
              yield { eventType: 'completed', sequence: '1', traceId: 'trace-1', timestamp: null, job };
            })(),
            async cancel() { calls.push(['stream.cancel']); },
          };
        },
        async cancel(jobId, reason) { calls.push(['cancel', jobId, reason]); return { job }; },
      },
      artifacts: {
        ...base.ai.artifacts,
        async read(artifactId) {
          calls.push(['artifact.read', artifactId]);
          return { bytes: new Uint8Array([1, 2]), mimeType: 'image/png', sizeBytes: 2 };
        },
      },
    },
  };
  const local = createNimiLocalAppClient({ standardShell: shell });
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(local.ai);
  const result = await runNimiRuntimeImageGeneration({
    runtime: adapter,
    head: { appId: 'app.test' },
    prompt: 'draw a moon',
    seed: 0,
    requestId: 'request-1',
    idempotencyKey: 'idempotency-1',
  });

  assert.equal(result.job.jobId, 'job-1');
  assert.deepEqual([...result.artifacts[0]!.bytes], []);
  assert.equal(result.artifacts[0]!.seed, 41);
  assert.equal(result.artifacts[0]!.metadata, undefined);
  assert.deepEqual(calls[0], ['submit', {
    type: 'image-generate', prompt: 'draw a moon', negativePrompt: '',
    size: '', aspectRatio: '', quality: '', style: '',
    seed: 0,
  }]);
  assert.deepEqual(calls.slice(1), [
    ['get', 'job-1'],
    ['get', 'job-1'],
  ]);
  assert.equal(JSON.stringify(calls).includes('app.test'), false);
  assert.equal(JSON.stringify(calls).includes('idempotency-1'), false);
});

test('local-app client exposes read-once host.getLocale with optional carrier and strict fail-closed validation', async () => {
  const base = standardShell([]);

  // Without injected host carrier, client.host.getLocale() returns null cleanly.
  const withoutHost = createNimiLocalAppClient({ standardShell: base });
  assert.deepEqual(Object.keys(withoutHost.host), ['getLocale']);
  assert.equal(Object.isFrozen(withoutHost.host), true);
  assert.equal(await withoutHost.host.getLocale(), null);

  // Explicit undefined host behaves identically to omitted host.
  const undefinedHost = createNimiLocalAppClient({ standardShell: { ...base, host: undefined } });
  assert.equal(await undefinedHost.host.getLocale(), null);

  // Valid direct values and result envelopes resolve to canonical locale or null.
  for (const [raw, expected] of [
    ['en', 'en'],
    ['zh', 'zh'],
    [null, null],
    [{ locale: 'en' }, 'en'],
    [{ locale: 'zh' }, 'zh'],
    [{ locale: null }, null],
  ] as const) {
    let calls = 0;
    const client = createNimiLocalAppClient({
      standardShell: {
        ...base,
        host: {
          async getLocale() {
            calls += 1;
            return raw;
          },
        },
      },
    });
    assert.equal(await client.host.getLocale(), expected);
    assert.equal(calls, 1);
  }

  // Malformed projections fail closed with SDK_LOCAL_APP_PROJECTION_INVALID.
  for (const malformed of [
    undefined,
    '',
    'EN',
    'en-US',
    'zh-CN',
    'fr',
    123,
    [],
    {},
    { locale: undefined },
    { locale: 'fr' },
    { locale: 'en', extra: true },
    { locale: 'en', path: '/Users/halliday/.nimi/run/desktop/host-locale.v1.json' },
  ]) {
    const client = createNimiLocalAppClient({
      standardShell: {
        ...base,
        host: { async getLocale() { return malformed; } },
      },
    });
    await assert.rejects(
      () => client.host.getLocale(),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_PROJECTION_INVALID',
    );
  }

  // Underlying carrier errors propagate unchanged.
  const hostFailure = Object.assign(new Error('host locale carrier failed'), { reasonCode: 'host-internal-error' });
  const failingClient = createNimiLocalAppClient({
    standardShell: {
      ...base,
      host: { async getLocale() { throw hostFailure; } },
    },
  });
  await assert.rejects(() => failingClient.host.getLocale(), (error) => error === hostFailure);

  // Malformed standardShell.host shapes or live-subscription methods fail closed at construction.
  class ClassHost {
    async getLocale() { return 'en'; }
  }
  for (const invalidHost of [
    null,
    'en',
    [],
    {},
    { getLocale: 'en' },
    { getLocale: async () => 'en', subscribe: () => {} },
    { getLocale: async () => 'en', onLocaleChange: () => {} },
    { getLocale: async () => 'en', setLocale: async () => {} },
    new ClassHost(),
  ]) {
    assert.throws(
      () => createNimiLocalAppClient({ standardShell: { ...base, host: invalidHost as never } }),
      (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_CARRIER_REQUIRED',
    );
  }

  // Missing a required namespace while providing optional host still fails closed.
  const missingSession = { ...base, host: { async getLocale() { return 'en'; } } } as Record<string, unknown>;
  delete missingSession.session;
  assert.throws(
    () => createNimiLocalAppClient({ standardShell: missingSession as unknown as NimiLocalAppStandardShell }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_CARRIER_REQUIRED',
  );
});

test('local-app client rejects the retired host namespace instead of decoding it', () => {
  const shell = standardShell([]) as NimiLocalAppStandardShell & Record<string, unknown>;
  shell.permission = { status: async () => ({}), request: async () => ({}) };
  assert.throws(
    () => createNimiLocalAppClient({ standardShell: shell }),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'SDK_LOCAL_APP_CARRIER_REQUIRED',
  );
});


test('typed transcription timing and no-speech survive the Local App and Runtime projections', async () => {
  const base = standardShell([]);
  let transcription = { status: 'transcribed', text: 'Hello,\nworld.', language: 'en', words: [{ text: 'Hello,', startSeconds: 0.2, endSeconds: 0.7 }, { text: 'world.', startSeconds: 1.1, endSeconds: 1.6 }] };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async get() { return { job: { jobId: 'transcribed-1', scenarioType: 'speech-transcribe', status: 'completed', progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '', artifacts: [], traceId: '', createdAt: null, updatedAt: null, transcription }, asset: null, voiceReference: null }; },
  } } } });
  const result = await client.ai.scenarioJobs.get('transcribed-1');
  assert.deepEqual(result.job.transcription, transcription);
  assert.equal(result.job.transcription?.text, 'Hello,\nworld.');
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);
  const artifacts = await adapter.getScenarioArtifacts({ jobId: 'transcribed-1' });
  assert.equal(artifacts.output?.output.oneofKind, 'speechTranscribe');
  if (artifacts.output?.output.oneofKind === 'speechTranscribe') assert.equal(artifacts.output.output.speechTranscribe.transcription?.words[1].startSeconds, 1.1);
  transcription = { status: 'no-speech', text: '', language: '', words: [] };
  assert.equal((await client.ai.scenarioJobs.get('transcribed-1')).job.transcription?.status, 'no-speech');
  assert.ok((await adapter.getScenarioArtifacts({ jobId: 'transcribed-1' })).output);
  transcription = { status: 'transcribed', text: 'bad timing', language: 'en', words: [{ text: 'bad', startSeconds: 2, endSeconds: 1 }] };
  await assert.rejects(() => client.ai.scenarioJobs.get('transcribed-1'));
});

test('completed sound effect exposes the owned audio in the typed Runtime result', async () => {
  const base = standardShell([]);
  const artifact = { artifactId: 'effect-audio', mimeType: 'audio/mpeg', bytes: new Uint8Array(), sizeBytes: 4000,
    sha256: 'a'.repeat(64), durationMs: 250, width: 0, height: 0, sampleRateHz: 44100, channels: 2 };
  const job = { jobId: 'effect-job', scenarioType: 'sound-effect-generate', status: 'completed', progressPercent: 100,
    progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '', artifacts: [artifact],
    traceId: 'trace', createdAt: null, updatedAt: null };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: {
    ...base.ai.scenarioJobs, async get() { return { job, asset: null, voiceReference: null }; },
  } } } });
  const result = await createNimiLocalAppRuntimeScenarioJobClient(client.ai).getScenarioArtifacts({ jobId: job.jobId });
  assert.equal(result.artifacts[0]?.artifactId, artifact.artifactId);
  assert.deepEqual(result.output?.output, { oneofKind: 'soundEffectGenerate', soundEffectGenerate: { artifacts: result.artifacts } });
});

test('large audio streams the selected byte range in bounded chunks and preserves carrier errors', async () => {
  const base = standardShell([]);
  const boundary = new Error('carrier intentionally refuses upload');
  let calls = 0;
  let received = 0;
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, artifacts: { ...base.ai.artifacts,
    async uploadStream(_mime, chunks) {
      calls++;
      for await (const chunk of chunks) {
        assert.ok(chunk.length <= 1024 * 1024);
        assert.equal(chunk[0], 255);
        assert.equal(chunk.at(-1), 255);
        received += chunk.length;
      }
      throw boundary;
    },
  } } } });
  const backing = new Uint8Array(32 * 1024 * 1024 + 2);
  const body = backing.subarray(1, -1).fill(255);
  await assert.rejects(client.ai.artifacts.uploadStream({ mimeType: 'audio/wav', body }), error => error === boundary);
  assert.equal(received, body.length);
  await assert.rejects(client.ai.scenarioJobs.submit({
    type: 'speech-transcribe', mimeType: 'audio/wav', language: '', prompt: '', responseFormat: '',
    audioSource: { type: 'bytes', bytes: new Uint8Array([1]) },
  } as never), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  assert.equal(calls, 1);
});

test('array authority checks inspect indexed content instead of a caller supplied iterator', async () => {
  const base = standardShell([]);
  let calls = 0;
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async submit() { calls++; throw new Error('carrier must not be reached'); },
  } } } });
  const inputs = [{ accountId: 'not-caller-authority' }];
  inputs[Symbol.iterator] = function* () {};
  await assert.rejects(client.ai.scenarioJobs.submit({ type: 'speech-transcribe', mimeType: 'audio/wav', language: '', prompt: '', responseFormat: '',
    inputs: inputs as never } as never), { reasonCode: 'SDK_LOCAL_APP_AUTHORITY_FIELD_FORBIDDEN' });
  assert.equal(calls, 0);
});

test('audio separation retains both owned artifacts through submit and Runtime projections', async () => {
  const base = standardShell([]);
  const calls: unknown[] = [];
  const artifacts = ['vocals-1', 'background-1'].map((artifactId) => ({ artifactId, mimeType: 'audio/wav', bytes: new Uint8Array(), sizeBytes: 384044,
    sha256: 'a'.repeat(64), durationMs: 1000, width: 0, height: 0, sampleRateHz: 48000, channels: 2 }));
  let audioSeparation = { vocalsArtifactId: 'vocals-1', backgroundArtifactId: 'background-1' };
  const result = () => ({ job: { jobId: 'separation-1', scenarioType: 'audio-separate', status: 'completed', progressPercent: 100,
    progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '', artifacts, traceId: '', createdAt: null,
    updatedAt: null, audioSeparation }, asset: null, voiceReference: null });
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async submit(spec) { calls.push(spec); return { job: result().job }; }, async get() { return result(); },
  } } } });
  await client.ai.scenarioJobs.submit({ type: 'audio-separate', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio' } }] });
  assert.deepEqual(calls, [{ type: 'audio-separate', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio' } }] }]);
  const output = await createNimiLocalAppRuntimeScenarioJobClient(client.ai).getScenarioArtifacts({ jobId: 'separation-1' });
  assert.equal(output.output?.output.oneofKind, 'audioSeparate');
  if (output.output?.output.oneofKind === 'audioSeparate') assert.deepEqual(output.output.output.audioSeparate.separation,
    { vocalsArtifactId: 'vocals-1', backgroundArtifactId: 'background-1', instrumentParts: [] });
  audioSeparation = { vocalsArtifactId: 'vocals-1', backgroundArtifactId: 'vocals-1' };
  await assert.rejects(() => client.ai.scenarioJobs.get('separation-1'));
});


test('work interruption preserves the expected turn fence and rejects malformed selectors', async () => {
  const base = standardShell([]);
  const inputs: unknown[] = [];
  const client = createNimiLocalAppClient({ standardShell: { ...base, conversation: {
    ...base.conversation,
    interruptTurn: async input => { inputs.push(input); return { turnId: 'turn-current' }; },
  } } });
  const scope = { agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle, conversationAnchorId: 'anchor-1' };
  await client.conversation.interruptTurn({ ...scope, expectedTurnId: 'turn-current' });
  await client.conversation.interruptTurn(scope);
  assert.deepEqual(inputs, [{ ...scope, expectedTurnId: 'turn-current' }, scope]);
  await assert.rejects(() => client.conversation.interruptTurn({ ...scope, expectedTurnId: '' }));
});

test('a native stale-turn refusal has the same public reason as remote interruption', async () => {
  const base = standardShell([]);
  const client = createNimiLocalAppClient({ standardShell: { ...base, conversation: {
    ...base.conversation,
    interruptTurn: async () => { throw Object.assign(new Error('agent-turn-not-active'), { reasonCode: 'agent-turn-not-active', retryable: false }); },
  } } });
  await assert.rejects(() => client.conversation.interruptTurn({
    agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' as NimiLocalAppAgentHandle,
    conversationAnchorId: 'anchor-1', expectedTurnId: 'turn-1',
  }), { reasonCode: 'AGENT_TURN_NOT_ACTIVE', retryable: false });
});


test('reference voice action carries retained submission identity and expiry', async () => {
  const base = standardShell([]); const calls: unknown[] = [];
  const job = { jobId: 'reference-voice-job', scenarioType: 'voice-create', status: 'submitted', progressPercent: 0,
    progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace',
    createdAt: null, updatedAt: null };
  const client = createNimiLocalAppClient({ standardShell: { ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
    async submit(spec, options) { calls.push(options); return { job }; },
    async get(id, action) { calls.push([id, action]); return { job, asset: null, voiceReference: null }; },
  } } } });
  await client.ai.scenarioJobs.submit({ type: 'voice-create', creationSource: 'reference-audio', inputs: [{ role: 'reference', mediaKind: 'audio', ref: { httpsUrl: 'https://assets.example.test/greeting.wav' } }], languageHints: [], preferredName: '', text: '' }, { clientSubmissionId: 'reference-action' });
  assert.equal((calls[0] as {clientSubmissionId:string}).clientSubmissionId, 'reference-action');
  assert.equal((await client.ai.scenarioJobs.lookupSubmission('reference-action')).job.jobId, job.jobId);
  assert.deepEqual(calls[1], ['', 'reference-action']);
  Object.assign(job, { status: 'failed', recoveryExpiresAt: { seconds: '1790086467', nanos: 0 } });
  assert.ok((await client.ai.scenarioJobs.lookupSubmission('reference-action')).job.recoveryExpiresAt);
});
test('local-app video transports sixty-four canonical inputs and automatic duration without widening model admission', async () => {
  const base = standardShell([]);
  const calls: unknown[] = [];
  const ownerFailure = Object.assign(new Error('provider rejected reference audio'), { reasonCode: 'upstream-failed' });
  const client = createNimiLocalAppClient({ standardShell: {
    ...base, ai: { ...base.ai, scenarioJobs: { ...base.ai.scenarioJobs,
      async submit(spec) { calls.push(spec); throw ownerFailure; },
    } },
  } });
  const spec = {
    type: 'video-generate' as const, mode: 'i2v-reference' as const,
    prompt: 'A harbor.', negativePrompt: '',
    inputs: Array.from({length: 64}, (_, i) => ({ role: 'reference', mediaKind: 'image' as const, ref: { artifactId: `owned-${i}` } })),
    options: { resolution: '720p', ratio: '16:9', durationSeconds: -1, watermark: false, generateAudio: false },
  };
  await assert.rejects(() => client.ai.scenarioJobs.submit(spec), error => error === ownerFailure);
  assert.deepEqual(calls, [spec]);
  await assert.rejects(() => client.ai.scenarioJobs.submit({ ...spec, inputs: [...spec.inputs, spec.inputs[0]!] }));
  await assert.rejects(() => client.ai.scenarioJobs.submit({ ...spec, options: { ...spec.options, durationSeconds: -2 } }));
  assert.equal(calls.length, 1);
});

test('runtimeOutput aligns world-generate, text-annotate, and video-face-swap with Go buildScenarioOutputFromArtifacts', async () => {
  const base = standardShell([]);
  const baseJob = {
    jobId: 'parity-job',
    progressPercent: 100,
    progressCurrentStep: 1,
    progressTotalSteps: 1,
    reasonCode: '',
    reasonDetail: '',
    artifacts: [] as unknown[],
    traceId: 'trace-parity',
    createdAt: null,
    updatedAt: null,
  };
  let currentJob: Record<string, unknown> = baseJob;
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        scenarioJobs: {
          ...base.ai.scenarioJobs,
          async get() {
            return { job: currentJob, asset: null, voiceReference: null };
          },
        },
      },
    },
  });
  const adapter = createNimiLocalAppRuntimeScenarioJobClient(client.ai);

  // 1. world-generate Local App ZIP bundle projection (Go projects only application/vnd.nimi.world+zip)
  const zipBytes = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
  currentJob = {
    ...baseJob,
    scenarioType: 'world-generate',
    status: 'completed',
    artifacts: [{
      artifactId: 'world-zip-1',
      mimeType: 'application/vnd.nimi.world+zip',
      bytes: zipBytes,
      sizeBytes: zipBytes.byteLength,
      sha256: '',
      durationMs: 0,
      width: 0,
      height: 0,
      sampleRateHz: 0,
      channels: 0,
    }],
  };
  const worldBundleOnly = await adapter.getScenarioArtifacts({ jobId: 'parity-job' });
  assert.equal(worldBundleOnly.output?.output.oneofKind, 'worldGenerate');
  if (worldBundleOnly.output?.output.oneofKind === 'worldGenerate') {
    const wg = worldBundleOnly.output.output.worldGenerate;
    assert.equal(wg.worldId, '');
    assert.equal(wg.displayName, '');
    assert.equal(wg.worldMarbleUrl, '');
    assert.equal(wg.caption, '');
    assert.equal(wg.thumbnailUrl, '');
    assert.equal(wg.panoUrl, '');
    assert.equal(wg.colliderMeshUrl, '');
    assert.deepEqual(wg.spzUrls, {});
    assert.equal(wg.semanticsMetadata, undefined);
    assert.equal(wg.artifacts.length, 1);
    assert.equal(wg.artifacts[0]?.artifactId, 'world-zip-1');
    assert.equal(wg.artifacts[0]?.mimeType, 'application/vnd.nimi.world+zip');
    assert.deepEqual(wg.artifacts[0]?.bytes, zipBytes);
  }

  // 2. text-annotate present vs absent
  const textAnnotation = {
    documents: [{
      text: 'Hi',
      language: 'en',
      tokens: [{ text: 'Hi', start: 0, end: 2, headIndex: 0, partOfSpeech: 'INTJ', dependency: 'ROOT', isPunctuation: false }],
      sentences: [{ startToken: 0, endToken: 1 }],
    }],
  };
  currentJob = { ...baseJob, scenarioType: 'text-annotate', status: 'completed', textAnnotation };
  const annotated = await adapter.getScenarioArtifacts({ jobId: 'parity-job' });
  assert.equal(annotated.output?.output.oneofKind, 'textAnnotation');
  if (annotated.output?.output.oneofKind === 'textAnnotation') {
    assert.equal(annotated.output.output.textAnnotation.documents[0]?.text, 'Hi');
  }
  currentJob = { ...baseJob, scenarioType: 'text-annotate', status: 'running' };
  const unannotated = await adapter.getScenarioArtifacts({ jobId: 'parity-job' });
  assert.equal(unannotated.output, undefined);

  // 3. video-face-swap summary present vs absent
  const summary = {
    totalFrames: 24,
    transformedFrames: 20,
    preservedFrames: 4,
    durationUs: 1_000_000,
    frameRate: 24,
    audioPreserved: true,
  };
  currentJob = { ...baseJob, scenarioType: 'video-face-swap', status: 'completed', videoFaceSwapSummary: summary };
  const swapped = await adapter.getScenarioArtifacts({ jobId: 'parity-job' });
  assert.equal(swapped.output?.output.oneofKind, 'videoFaceSwap');
  currentJob = { ...baseJob, scenarioType: 'video-face-swap', status: 'running' };
  const swapping = await adapter.getScenarioArtifacts({ jobId: 'parity-job' });
  assert.equal(swapping.output, undefined);
});

test('image-normal-map enforces completed PNG artifact invariant in SDK projection', async () => {
  const base = standardShell([]);
  const baseJob = {
    jobId: 'drift-job',
    progressPercent: 100,
    progressCurrentStep: 1,
    progressTotalSteps: 1,
    reasonCode: '',
    reasonDetail: '',
    artifacts: [] as unknown[],
    traceId: 'trace-drift',
    createdAt: null,
    updatedAt: null,
  };
  const pngArtifact = {
    artifactId: 'normal-png-1',
    mimeType: 'image/png',
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    sizeBytes: 4,
    sha256: '',
    durationMs: 0,
    width: 64,
    height: 64,
    sampleRateHz: 0,
    channels: 0,
  };
  let returnedJob: Record<string, unknown> = { ...baseJob, scenarioType: 'image-normal-map', status: 'completed', artifacts: [pngArtifact] };
  const client = createNimiLocalAppClient({
    standardShell: {
      ...base,
      ai: {
        ...base.ai,
        scenarioJobs: {
          ...base.ai.scenarioJobs,
          async get() {
            return { job: returnedJob, asset: null, voiceReference: null };
          },
        },
      },
    },
  });

  assert.equal((await client.ai.scenarioJobs.get('drift-job')).job.artifacts.length, 1);
  for (const badJob of [
    { ...baseJob, scenarioType: 'image-normal-map', status: 'completed', artifacts: [] },
    { ...baseJob, scenarioType: 'image-normal-map', status: 'completed', artifacts: [{ ...pngArtifact, mimeType: 'image/jpeg' }] },
    { ...baseJob, scenarioType: 'image-normal-map', status: 'completed', artifacts: [{ ...pngArtifact, width: 0 }] },
    { ...baseJob, scenarioType: 'image-normal-map', status: 'completed', artifacts: [pngArtifact, pngArtifact] },
    { ...baseJob, scenarioType: 'image-normal-map', status: 'running', artifacts: [pngArtifact] },
  ]) {
    returnedJob = badJob;
    await assert.rejects(() => client.ai.scenarioJobs.get('drift-job'));
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ChatContentPartType,
  FinishReason,
  ReasonCode,
  ScenarioJobEventType,
  ScenarioJobStatus,
  ScenarioType,
  ToolChoiceMode,
} from '../../core-generated/runtime-typed-client.js';
import {
  LocalAppScenarioJob,
  StreamLocalAppTextTurnEvent,
  StreamLocalAppTextTurnRequest,
  type AppTextConfigCapture,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai.js';
import {
  AiRealtimeAudioCodec,
  AiRealtimeTurnDetectionMode,
  AiRealtimeInteractionMode,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai_realtime.js';
import { createNimiLocalAppAIConsumptionRuntimeClient } from './local-app-runtime-platform-ai.js';
import { createNimiAiRealtimeRuntimeClient } from './local-app-runtime-platform-direct-ai-realtime.js';

test('formal AI consumption runtime adapter keeps the canonical Local App operation family', async () => {
  let textRequest: unknown;
  let textTimeout: number | undefined;
  let completionCapture: AppTextConfigCapture | undefined;
  let executeRequest: unknown;
  let embeddingSpaceId = 'space-test-1';
  const client = createNimiLocalAppAIConsumptionRuntimeClient({
    streamLocalAppTextTurn(request, options) {
      textRequest = request;
      textTimeout = options?.timeoutMs;
      return (async function* () {
        yield {
          sequence: '1', traceId: 'trace-1',
          payload: { oneofKind: 'delta' as const, delta: { text: 'hello', itemIndex: 0 } },
        };
        const completed = StreamLocalAppTextTurnEvent.create({
          sequence: '2', traceId: 'trace-1',
          payload: { oneofKind: 'completed', completed: { finishReason: FinishReason.STOP, configuration: completionCapture } },
        });
        yield StreamLocalAppTextTurnEvent.fromBinary(StreamLocalAppTextTurnEvent.toBinary(completed));
      })();
    },
    async executeLocalAppScenario(request) {
      executeRequest = request;
      if (request.spec.oneofKind === 'textRerank') {
        return {
          output: { oneofKind: 'textRerank' as const, textRerank: { results: [
            { index: 1, relevanceScore: 0.8 }, { index: 0, relevanceScore: 0.5 },
          ] } },
          traceId: 'trace-rerank',
        };
      }
      return {
        output: {
          oneofKind: 'textEmbed' as const,
          textEmbed: { vectors: [{ values: [0.25, 0.75] }], spaceId: embeddingSpaceId },
        },
        traceId: 'trace-embed',
      };
    },
    async submitLocalAppScenarioJob() {
      return {
        job: {
          jobId: 'job-1', scenarioType: ScenarioType.IMAGE_GENERATE,
          status: ScenarioJobStatus.SUBMITTED, progressPercent: 0,
          progressCurrentStep: 0, progressTotalSteps: 0,
          reasonCode: ReasonCode.REASON_CODE_UNSPECIFIED, reasonDetail: '',
          artifacts: [], traceId: '', transcriptionText: '',
        },
      };
    },
    async getLocalAppScenarioJob() {
      const job = LocalAppScenarioJob.create({
        jobId: 'hand-job', traceId: 'trace-hand', scenarioType: ScenarioType.VISION_HAND_LANDMARKS,
        status: ScenarioJobStatus.COMPLETED, progressPercent: 100,
        handLandmarks: { imageArtifactId: 'source', width: 200, height: 100,
          hands: [{ joints: Array.from({ length: 21 }, (_, i) => ({ x: i + 0.5, y: 90 - i })) }] },
      });
      return { job: LocalAppScenarioJob.fromBinary(LocalAppScenarioJob.toBinary(job)), result: { oneofKind: undefined } };
    },
    subscribeLocalAppScenarioJobEvents() {
      return (async function* () {
        yield {
          eventType: ScenarioJobEventType.SCENARIO_JOB_EVENT_SUBMITTED,
          sequence: '1', traceId: '', job: undefined,
        };
      })();
    },
    async cancelLocalAppScenarioJob() { throw new Error('not used'); },
    async readLocalAppArtifact() { throw new Error('not used'); },
    async uploadLocalAppArtifact() { throw new Error('not used'); },
    async listLocalAppVoiceAssets() { return { assets: [], nextPageToken: '' }; },
    async deleteLocalAppVoiceAsset() { return { deleted: true }; },
  });

  const stream = await client.text.streamTurn({ messages: [{ role: 'user', text: 'hello' }] });
  const events = [];
  for await (const event of stream) events.push(event);
  assert.deepEqual(events, [
    { type: 'delta', sequence: '1', traceId: 'trace-1', text: 'hello', itemIndex: 0 },
    { type: 'completed', sequence: '2', traceId: 'trace-1', finishReason: 'stop' },
  ]);
  async function readTerminal(capture: AppTextConfigCapture) {
    completionCapture = capture;
    const turn = await client.text.streamTurn({ messages: [{ role: 'user', text: 'hello' }] });
    for await (const event of turn) if (event.type === 'completed') return event.configuration;
    assert.fail('Missing completed event');
  }
  for (const capture of [
    { slotId: 'fast', revision: '7' },
    { slotId: 'main', revision: '2', localLoadoutRef: 'loadout-text', localLoadoutRevision: 'opaque-revision' },
  ]) {
    assert.deepEqual(await readTerminal(capture), capture);
  }
  for (const malformed of [
    { slotId: 'main', revision: '0' },
    { slotId: 'main', revision: '2', localLoadoutRef: 'loadout-text' },
    { slotId: 'INVALID_SLOT', revision: '2' },
  ]) {
    await assert.rejects(readTerminal(malformed), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  }
  assert.deepEqual(textRequest, {
    spec: {
      messages: [{ role: 'user', text: 'hello', turnItems: [], parts: [] }],
      tools: [],
      toolChoice: ToolChoiceMode.UNSPECIFIED,
      toolChoiceName: '',
      responseFormat: undefined,
      stop: [],
    },
    routePolicy: 0, timeoutMs: 0,
  });
  assert.equal(textTimeout, undefined);

  const collectConfiguredTurn = async () => {
    const stream = await client.text.streamTurn({
      messages: [{ role: 'user', text: 'hello' }],
      selection: { slotId: 'main', expectedRevision: '1' },
    });
    const events = [];
    for await (const event of stream) events.push(event);
    return events;
  };
  for (const configuration of [
    { slotId: 'main', revision: '1' },
    { slotId: 'main', revision: '1', localLoadoutRef: 'loadout:text', localLoadoutRevision: '3' },
  ]) {
    completionCapture = configuration;
    assert.deepEqual(await collectConfiguredTurn(), [
      { type: 'delta', sequence: '1', traceId: 'trace-1', text: 'hello', itemIndex: 0 },
      { type: 'completed', sequence: '2', traceId: 'trace-1', finishReason: 'stop', configuration },
    ]);
  }
  for (const configuration of [
    { slotId: 'main', revision: '1', localLoadoutRef: 'loadout:text' },
    { slotId: 'main', revision: '1', localLoadoutRevision: '3' },
    { slotId: 'main', revision: '' },
  ]) {
    completionCapture = configuration;
    await assert.rejects(collectConfiguredTurn, { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  }

  const imageStream = await client.text.streamTurn({ messages: [{ role: 'user', text: '', parts: [
    { type: 'text', text: 'Inspect.' },
    { type: 'artifact-ref', artifactId: 'uploaded-image', mediaType: 'image/png' },
  ] }] });
  await imageStream.cancel();
  const hand = (await client.scenarioJobs.get('hand-job')).job.handLandmarks;
  assert.deepEqual(hand?.hands[0]?.joints, Array.from({ length: 21 }, (_, i) => ({ x: i + 0.5, y: 90 - i })));
  assert.deepEqual(textRequest, {
    spec: {
      messages: [{ role: 'user', text: '', turnItems: [], parts: [
        { type: ChatContentPartType.TEXT, content: { oneofKind: 'text', text: 'Inspect.' } },
        { type: ChatContentPartType.ARTIFACT_REF, content: { oneofKind: 'artifactRef', artifactRef: { artifactId: 'uploaded-image', mimeType: 'image/png', displayName: '' } } },
      ] }],
      tools: [], toolChoice: ToolChoiceMode.UNSPECIFIED, toolChoiceName: '', responseFormat: undefined, stop: [],
    },
    routePolicy: 0, timeoutMs: 0,
  });

  const longTurn = await client.text.streamTurn({
    messages: [{ role: 'user', text: 'inspect' }],
    tools: [{ type: 'function', name: 'measure', inputSchema: { type: 'object' } }],
    timeoutMs: 300_000,
  });
  await longTurn.cancel();
  const decoded = StreamLocalAppTextTurnRequest.fromBinary(
    StreamLocalAppTextTurnRequest.toBinary(textRequest as StreamLocalAppTextTurnRequest),
  );
  assert.equal(decoded.timeoutMs, 300_000);
  assert.equal(decoded.spec?.tools[0]?.name, 'measure');
  assert.equal(Object.hasOwn(decoded.spec!, 'timeoutMs'), false);
  assert.equal(textTimeout, 302_000);

  assert.deepEqual(await client.scenario.execute({ type: 'text-embed', inputs: ['hello'] }), {
    output: { type: 'text-embed', vectors: [[0.25, 0.75]], spaceId: 'space-test-1' },
    traceId: 'trace-embed',
  });
  assert.deepEqual(executeRequest, {
    spec: { oneofKind: 'textEmbed', textEmbed: { inputs: ['hello'], imageArtifactIds: [], purpose: 0 } },
    // No caller deadline: Runtime keeps its capability-owned default.
    timeoutMs: 0,
    routePolicy: 0,
  });
  await client.scenario.execute({ type: 'text-embed', imageArtifactIds: ['image-a'], purpose: 'retrieval-query' });
  assert.deepEqual(executeRequest, {
    spec: { oneofKind: 'textEmbed', textEmbed: { inputs: [], imageArtifactIds: ['image-a'], purpose: 2 } },
    timeoutMs: 0,
    routePolicy: 0,
  });
  const ranking = await client.scenario.execute({ type: 'text-rerank', query: 'diagram', imageArtifactIds: ['b', 'a'] });
  assert.deepEqual(ranking.output, { type: 'text-rerank', results: [
    { index: 1, relevanceScore: 0.8 }, { index: 0, relevanceScore: 0.5 },
  ] });
  assert.deepEqual(executeRequest, {
    spec: { oneofKind: 'textRerank', textRerank: { query: 'diagram', documents: [], imageArtifactIds: ['b', 'a'] } },
    timeoutMs: 0,
    routePolicy: 0,
  });
  embeddingSpaceId = '';
  await assert.rejects(client.scenario.execute({ type: 'text-embed', inputs: ['hello'] }), {
    reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID',
  });
});

test('formal AI Realtime runtime adapter preserves typed owner input and safe projection', async () => {
  let openRequest: unknown;
  let appendRequest: unknown;
  const control = {
    realtimeSessionId: 'realtime-1', channelId: 'channel-1', subscriptionId: '',
    adapterKind: 3, lifecycle: 2, generation: '1', sequence: '0',
    correlationId: 'correlation-1', backpressure: 1, bufferedItems: 0,
    bufferCapacity: 32, terminalReason: 0, actionHint: '', occurredAt: undefined,
  };
  const client = createNimiAiRealtimeRuntimeClient({
    async openRealtimeSession(request) {
      openRequest = request;
      return {
        realtimeSessionId: 'realtime-1', channelId: 'channel-1', generation: '1',
        interactionMode: AiRealtimeInteractionMode.OWNER_CONTROLLED,
        negotiatedInputAudio: request.inputAudio,
        negotiatedOutputAudio: undefined,
        control,
      };
    },
    async appendRealtimeInput(request) {
      appendRequest = request;
      return { ack: { ok: true, reasonCode: ReasonCode.ACTION_EXECUTED, actionHint: '' }, control };
    },
    async submitRealtimeOwnerControl() { throw new Error('not used'); },
    readRealtimeEvents() { return (async function* () {})(); },
    async interruptRealtimeOutput() { throw new Error('not used'); },
    async closeRealtimeSession() { throw new Error('not used'); },
  });
  const audio = {
    codec: 'pcm-s16le' as const,
    sampleRateHz: 16_000,
    channelCount: 1 as const,
    frameDurationMs: 20,
    maximumFrameBytes: 640,
  };
  await client.open({
    inputAudio: audio,
    audioOutputEnabled: false,
    turnDetection: 'manual',
    initialInstruction: '',
  });
  assert.deepEqual(openRequest, {
    interactionMode: AiRealtimeInteractionMode.OWNER_CONTROLLED,
    inputAudio: { ...audio, codec: AiRealtimeAudioCodec.PCM_S16LE },
    audioOutputEnabled: false,
    turnDetection: AiRealtimeTurnDetectionMode.MANUAL,
    initialInstruction: '',
    routePolicy: 0,
  });
  await client.appendInput({
    realtimeSessionId: 'realtime-1', generation: '1',
    input: { type: 'owner-context', requestId: 'request-1', kind: 'sanitized-result', text: 'safe' },
  });
  assert.deepEqual(appendRequest, {
    realtimeSessionId: 'realtime-1', generation: '1',
    input: {
      oneofKind: 'ownerContext',
      ownerContext: { requestId: 'request-1', kind: 3, text: 'safe', contextRequestId: '' },
    },
  });
});

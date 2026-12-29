import { afterEach, describe, expect, it } from 'vitest';
import {
  createNimiClient,
  createNimiCloudAIConfigCapabilityIntent,
  createNimiExternalAIConfigCapabilityIntent,
  createNimiLocalAIConfigCapabilityIntent,
  createNimiLocalAppAgentConfigureRuntimeShell,
  RuntimeReasonCode,
} from '@nimiplatform/kit/core/sdk-contract';
import { ReasoningContinuityCarrier, ToolCall } from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/ai.js';
import { LocalAgentCapabilityParticipationRole } from '../../../../sdks/typescript/core-generated/runtime-typed-client.js';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';

import {
  createNimiLocalAppStandardShellSurface,
  openNimiLocalAppAssetMediaUrl,
  toShellBridgeNimiError,
} from '../src/bridge/index.js';
import { createNimiElectronLocalAppHostForBinding } from '../../electron/src/main/local-app-host.js';
import { dispatchElectronLocalAppCommand } from '../../electron/src/main/local-app-commands.js';
import { registerNimiElectronRuntimeBridge } from '../../electron/src/main/index.js';
import { FakeIpcMain, createInvokeEvent, invokeBridge } from '../../electron/test/electron-shell-test-utils.js';
import { NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID } from '@nimiplatform/kit/shell/capabilities';
import { getNimiLocalAppScenarioJob, submitNimiLocalAppScenarioJob, type NimiLocalAppScenarioJobSpec } from '../src/bridge/local-app-ai.js';

afterEach(() => {
  delete (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__;
});

it('passes the selected connector and refresh intent through both cloud option commands', async () => {
  const calls: unknown[] = [];
  const query = { kind: 'cloud-targets' as const, capabilityContract: 'text.generate', connectorRef: 'chosen', search: 'new', refreshLive: true };
  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: async (command: string, payload: unknown) => {
      calls.push([command, payload]);
      return { kind: 'cloud-targets', options: [], truncated: false };
    },
    listen: () => () => {},
  };
  const surface = createNimiLocalAppStandardShellSurface();
  await surface.aiConfig.listOptions(query);
  await surface.agentConfigure.sharedAIConfig.listOptions(query);
  expect(calls).toEqual([
    [NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigLocalOptions'], query],
    [NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigLocalOptions'], query],
  ]);
});

it('carries message reads and quote intent through the exact renderer commands', async () => {
  const calls: unknown[] = [];
  const message = { messageId: 'source', turnId: 'turn', role: 'assistant', parts: [{ kind: 'text', text: '中文' }], partial: false, quote: null };
  const read = { conversationAnchorId: 'anchor', readWatermark: '7', message, quoteText: '中文', quoteFormat: 'nimi.quote-text.v1',
    window: { messages: [message], turns: [{ turnId: 'turn', status: 'completed', phase: null, terminalReason: 'completed', reasonCode: null, message: null,
      requestId: 'request', retryOfTurnId: null, inputTurnId: 'turn', canRegenerate: false, origin: 'user' }], actions: [], voices: [], truncatedBefore: false, truncatedAfter: false } };
  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: async (command: string, payload: unknown) => { calls.push({ command, payload }); return command.endsWith('conversationMessageRead') ? read : { turnId: 'accepted' }; },
    listen: () => () => {},
  };
  const client = createNimiLocalAppStandardShellSurface().conversation;
  const scope = { agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', conversationAnchorId: 'anchor' };
  const quote = { sourceMessageId: 'source', format: 'nimi.quote-text.v1' as const, startByte: 3, endByte: 6 };
  await client.send({ ...scope, requestId: 'request', parts: [{ kind: 'text', text: '解释这句' }], quote });
  await client.readMessage({ ...scope, messageId: 'source' });
  expect(calls).toEqual([
    { command: 'nimi.shell.localApp.conversationSendTurn', payload: { payload: { ...scope, requestId: 'request', parts: [{ kind: 'text', text: '解释这句' }], quote } } },
    { command: 'nimi.shell.localApp.conversationMessageRead', payload: { payload: { ...scope, messageId: 'source' } } },
  ]);
  expect(() => client.send({ ...scope, requestId: 'retry', retryOfTurnId: 'turn', quote } as never)).toThrow();
  expect(() => client.readMessage({ ...scope, messageId: 'source', afterId: 'foreign' } as never)).toThrow();
  expect(calls).toHaveLength(2);
});

function managerActionAvailability() {
  return {
    getSharedAIConfig: { state: 'available', reason: null },
    overwriteSharedAIConfig: { state: 'available', reason: null },
    readAutonomy: { state: 'available', reason: null },
    updateAutonomy: { state: 'available', reason: null },
    inspectMemory: { state: 'available', reason: null },
    correctMemory: { state: 'unavailable', reason: 'memory-disabled' },
    forgetMemory: { state: 'available', reason: null },
    switchMemory: { state: 'available', reason: null },
    deleteAllMemory: { state: 'available', reason: null },
    replaceAppearance: { state: 'available', reason: null },
    restorePreviousAppearance: {
      state: 'unavailable', reason: 'previous-presentation-unavailable',
    },
  };
}

describe('renderer local-app standard-shell surface', () => {
  it('carries the speaker representation through SDK construction, renderer submit/Get and terminal events', async () => {
    let emit: ((event: { payload: unknown }) => void) | undefined;
    const calls: unknown[] = [];
    const speakerEmbedding = { vector: [0.123456789012345, -0.5, 0.75], spaceId: 'declared-renderer-space' };
    const job = { jobId: 'speaker-job', scenarioType: 'audio-speaker-embed', status: 'completed', progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace', createdAt: null, updatedAt: null, speakerEmbedding };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, input: unknown) => {
        calls.push(input);
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubscribe']) return (input as { payload?: { action?: string } }).payload?.action === 'cancel' ? { subscriptionId: 'speaker-sub', closed: true } : { subscriptionId: 'speaker-sub', eventName: 'speaker-events' };
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobGet']) return { job, asset: null, voiceReference: null };
        return { job };
      },
      listen: (_name: string, handler: typeof emit) => { emit = handler; return () => { emit = undefined; }; },
    };
    const shell = createNimiLocalAppStandardShellSurface();
    const client = createNimiClient({ localApp: { standardShell: shell } });
    const inputs = [{ role: 'source' as const, mediaKind: 'audio' as const, ref: { artifactId: 'owned-speaker-audio' } }];
    await expect(shell.ai.scenarioJobs.submit({ type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs })).resolves.toMatchObject({ job: { speakerEmbedding } });
    expect(calls[0]).toMatchObject({ payload: { spec: { type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs } } });
    await expect(client.ai.scenarioJobs.get(job.jobId)).resolves.toMatchObject({ job: { speakerEmbedding } });
    const subscription = await client.ai.scenarioJobs.subscribe(job.jobId);
    const iterator = subscription[Symbol.asyncIterator]();
    const pending = iterator.next();
    emit?.({ payload: { subscriptionId: 'speaker-sub', eventType: 'next', event: { eventType: 'completed', sequence: '1', traceId: 'trace', timestamp: null, job } } });
    await expect(pending).resolves.toMatchObject({ value: { job: { speakerEmbedding } } });
    await subscription.cancel();
  });

  it('rejects speaker result state/field violations and invalid audio before protected dispatch', async () => {
    let invoked = 0;
    let returned: unknown;
    const base = { jobId: 'speaker-job', scenarioType: 'audio-speaker-embed', status: 'completed', progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '', artifacts: [], traceId: '', createdAt: null, updatedAt: null };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = { invoke: async () => { invoked++; return { job: returned, asset: null, voiceReference: null }; } };
    const shell = createNimiLocalAppStandardShellSurface();
    for (const result of [undefined, { vector: [], spaceId: 'space' }, { vector: [0, 0], spaceId: 'space' }, { vector: [1], spaceId: 'space', model: 'private' }]) {
      returned = { ...base, ...(result ? { speakerEmbedding: result } : {}) };
      await expect(shell.ai.scenarioJobs.get(base.jobId)).rejects.toBeDefined();
    }
    returned = { ...base, status: 'running', speakerEmbedding: { vector: [1], spaceId: 'space' } };
    await expect(shell.ai.scenarioJobs.get(base.jobId)).rejects.toBeDefined();
    returned = { ...base, scenarioType: 'speech-transcribe', speakerEmbedding: { vector: [1], spaceId: 'space' } };
    await expect(shell.ai.scenarioJobs.get(base.jobId)).rejects.toBeDefined();
    const count = invoked;
    for (const input of [
      { type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs: [] },
      { type: 'audio-speaker-embed', mimeType: 'audio/wav', audioSource: { type: 'bytes', bytes: new Uint8Array([1]) } },
      { type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'file:///private.wav' } }] },
    ]) expect(() => shell.ai.scenarioJobs.submit(input as never)).toThrow();
    expect(invoked).toBe(count);
    expect(() => shell.ai.scenario.execute({ type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned' } }] } as never)).toThrow();
  });

  it('carries a closed synthesis alignment through Job Get and rejects authority inside it', async () => {
    let alignment: unknown={unit:'word',tokens:[{token:'Hello',startMs:0,endMs:480},{token:' ',startMs:480,endMs:500}]};
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__={invoke:async()=>({job:{jobId:'aligned-job',scenarioType:'speech-synthesize',status:'completed',progressPercent:100,progressCurrentStep:1,progressTotalSteps:1,reasonCode:'action-executed',reasonDetail:'',traceId:'trace',createdAt:null,updatedAt:null,artifacts:[{artifactId:'aligned-audio',mimeType:'audio/wav',bytes:new Uint8Array(),sizeBytes:58,sha256:'digest',durationMs:1200,width:0,height:0,sampleRateHz:24000,channels:1,speechAlignment:alignment}]},asset:null,voiceReference:null}),listen:()=>()=>{}};
    const surface=createNimiLocalAppStandardShellSurface().ai;
    await expect(surface.scenarioJobs.get('aligned-job')).resolves.toMatchObject({job:{artifacts:[{speechAlignment:alignment}]}});
    for(const invalid of [null,{unit:'word',tokens:[]},{unit:'word',tokens:[{token:'word',startMs:-1,endMs:480}]},{unit:'word',tokens:[{token:'word',startMs:0,endMs:480,accessToken:'forbidden'}]}]){
      alignment=invalid;await expect(surface.scenarioJobs.get('aligned-job')).rejects.toBeDefined();
    }
  });
  it('preserves voice conversion capability profiles when the App selects its Local configuration', async () => {
    const option = {
      loadoutRef: 'loadout-convert-1',
      label: 'Voice conversion',
      capabilityContract: 'audio.voice.convert',
      implementation: { implementationId: 'convert.impl', driverId: 'convert.driver', driverDialect: 'convert/v1' },
      implementationSupportedFeatures: [],
      configuredFeatures: [],
      state: 'ready',
      reasons: [],
      verificationState: 'verified' as const,
      capabilityProfile: {
        wireDialect: 'convert/v1',
        inputRoles: [{
          role: 'source' as const,
          mediaKind: 'audio' as const,
          minItems: 1,
          maxItems: 1,
          maxItemBytes: 536870912,
          acceptedMimeTypes: ['audio/wav'],
          carrierMode: 'artifact_only' as const,
        }],
        silentIgnoreFields: [],
      },
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = { invoke: async () => ({ kind: 'local-loadouts', options: [option], truncated: false }) };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    await expect(client.aiConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'audio.voice.convert' })).resolves.toEqual({ kind: 'local-loadouts', options: [option], truncated: false });
    (option.capabilityProfile as Record<string, unknown>).contextWindowTokens = 0;
    await expect(client.aiConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'audio.voice.convert' })).rejects.toBeDefined();
  });
  it('preserves transcription-only music capability profiles when the App selects its Local configuration', async () => {
    const option = {
      loadoutRef: 'loadout-transcribe-1',
      label: 'Music transcription',
      capabilityContract: 'music.transcribe',
      implementation: { implementationId: 'transcription.impl', driverId: 'transcription.driver', driverDialect: 'transcription/v1' },
      implementationSupportedFeatures: [],
      configuredFeatures: [],
      state: 'ready',
      reasons: [],
      verificationState: 'verified' as const,
      capabilityProfile: {
        wireDialect: 'transcription/v1',
        inputRoles: [{
          role: 'source' as const,
          mediaKind: 'audio' as const,
          minItems: 1,
          maxItems: 1,
          maxItemBytes: 536870912,
          acceptedMimeTypes: ['audio/wav'],
          carrierMode: 'artifact_only' as const,
        }],
        silentIgnoreFields: [],
      },
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = { invoke: async () => ({ kind: 'local-loadouts', options: [option], truncated: false }) };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    await expect(client.aiConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'music.transcribe' })).resolves.toEqual({ kind: 'local-loadouts', options: [option], truncated: false });
    (option.capabilityProfile.inputRoles[0] as Record<string, unknown>).maxItemBytes = 0;
    await expect(client.aiConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'music.transcribe' })).rejects.toBeDefined();
  });
  it('preserves the Runtime embedding space through the public App client and rejects invalid projections', async () => {
    let output: Record<string, unknown> = {
      type: 'text-embed', vectors: [[0.25, 0.75]], spaceId: 'space-runtime-1', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    };
    const requests: unknown[] = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, input: unknown) => {
        expect(command).toBe(NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute']);
        requests.push(input);
        return { output, traceId: 'trace-embedding-1' };
      },
    };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    const spec = { type: 'text-embed' as const, inputs: ['学习资料中的引用帮助读者核对论据。'], dimensions: 2 };
    const first = await client.ai.scenario.execute(spec);
    expect(first).toEqual({ output, traceId: 'trace-embedding-1' });
    output = { ...output, spaceId: 'space-runtime-2' };
    expect((await client.ai.scenario.execute(spec)).output).toEqual(output);
    expect(requests).toHaveLength(2);
    expect((requests[0] as { payload: { spec: unknown } }).payload.spec).toEqual(spec);
    for (const invalid of [
      { type: 'text-embed', vectors: [[0.25, 0.75]] },
      ...['', ' padded ', 'x'.repeat(129), '学'.repeat(43), 'space\0id', 123].map((spaceId) => ({ ...output, spaceId })),
      { ...output, model: 'private-model' },
      { ...output, usage: {} },
      { ...output, usage: { promptTokens: 1, completionTokens: 0, totalTokens: 0 } },
    ]) {
      output = invalid;
      await expect(client.ai.scenario.execute(spec)).rejects.toMatchObject({
        reasonCode: 'renderer-standard-shell-result-invalid', source: 'renderer',
      });
    }
  });

  it('enforces single inputs[] rail on speech-transcribe and rejects oversized specs or retired audioSource before transport', async () => {
    let calls = 0;
    const boundary = new Error('reached host transport');
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (_command: string, input: { payload: { spec: { inputs: readonly unknown[] } } }) => {
        calls++;
        expect(input.payload.spec.inputs).toEqual([{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio-1' } }]);
        throw boundary;
      },
    };
    const spec = {
      type: 'speech-transcribe' as const,
      mimeType: 'audio/wav',
      language: 'en',
      prompt: '',
      responseFormat: '',
      inputs: [{ role: 'source' as const, mediaKind: 'audio' as const, ref: { artifactId: 'owned-audio-1' } }],
    };
    await expect(submitNimiLocalAppScenarioJob(spec)).rejects.toThrow('reached host transport');
    expect(calls).toBe(1);
    expect(() => submitNimiLocalAppScenarioJob({ ...spec, audioSource: { type: 'bytes', bytes: new Uint8Array([1, 2]) } } as never)).toThrow();
    expect(() => submitNimiLocalAppScenarioJob(spec, { timeoutMs: 0 } as never)).toThrow();
    expect(() => submitNimiLocalAppScenarioJob({ type: 'text-annotate', language: 'en', texts: ['x'.repeat(40 * 1024 * 1024)] })).toThrow('scenario spec exceeds');
    expect(calls).toBe(1);
  }, 15_000);

  it('preserves multiline transcription content on job.transcription while rejecting retired transcriptionText and invalid metadata', async () => {
    const job: Record<string, unknown> = { jobId: 'transcript-1', scenarioType: 'speech-transcribe', status: 'completed',
      progressPercent: 100, progressCurrentStep: 1, progressTotalSteps: 1, reasonCode: '', reasonDetail: '',
      artifacts: [], traceId: '', createdAt: null, updatedAt: null,
      transcription: { status: 'transcribed', text: 'Hello.\r\nWorld.', language: 'en', words: [] } };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => ({ job, asset: null, voiceReference: null }),
    };
    expect((await getNimiLocalAppScenarioJob('transcript-1')).job.transcription?.text).toBe('Hello.\r\nWorld.');
    job.transcriptionText = 'legacy';
    await expect(getNimiLocalAppScenarioJob('transcript-1')).rejects.toThrow();
    delete job.transcriptionText;
    job.reasonDetail = 'invalid\nmetadata';
    await expect(getNimiLocalAppScenarioJob('transcript-1')).rejects.toThrow('text projection');
  });

  it.each([78_269, 131_072, 131_073])('handles %i continuity bytes in sync, stream and replay', async (size) => {
    let emit: ((event: { payload: unknown }) => void) | undefined;
    const carrier = { kind: 'gemini.generate_content.thought', version: 1, payload: Array<number>(size).fill(255) };
    const item = { type: 'reasoning-continuity', carrier } as const;
    const answer = { type: 'text', text: 'answer' } as const;
    const prompt = { messages: [{ role: 'user' as const, text: 'go' }] };
    const replay = { messages: [{ role: 'assistant' as const, text: '', turnItems: [
      { type: 'output' as const, output: item }, { type: 'output' as const, output: answer },
    ] }] };
    let dispatches = 0;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, input: { payload: { action?: string } }) => {
        if (input.payload.action === 'cancel') return { subscriptionId: 'text-1', closed: true };
        dispatches++;
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute']) {
          return { output: { type: 'text-generate', items: [item, answer], finishReason: 'stop' }, traceId: 'trace' };
        }
        return { subscriptionId: 'text-1', eventName: 'text-events-1' };
      },
      listen: (_name: string, listener: typeof emit) => { emit = listener; return () => {}; },
    };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    const sync = client.ai.scenario.execute({ type: 'text-generate', ...prompt });
    if (size > 131_072) await expect(sync).rejects.toThrow();
    else {
      const { output } = await sync;
      if (output.type !== 'text-generate') throw new Error('wrong output');
      expect(JSON.stringify(output.items[0])).toBe(JSON.stringify(item));
    }
    const stream = await client.ai.text.streamTurn(prompt);
    const next = stream[Symbol.asyncIterator]().next();
    const event = { ...item, sequence: '1', itemIndex: 0, traceId: 'trace' };
    emit!({ payload: { subscriptionId: 'text-1', eventType: 'next', event } });
    if (size > 131_072) await expect(next).rejects.toThrow();
    else expect(JSON.stringify((await next).value.carrier)).toBe(JSON.stringify(carrier));
    await stream.cancel();
    if (size > 131_072) {
      await expect(client.ai.text.streamTurn(replay)).rejects.toThrow();
      await expect(client.ai.scenario.execute({ type: 'text-generate', ...replay })).rejects.toThrow();
      expect(dispatches).toBe(2);
    } else {
      await (await client.ai.text.streamTurn(replay)).cancel();
      await client.ai.scenario.execute({ type: 'text-generate', ...replay });
      expect(dispatches).toBe(4);
    }
  });

  it.each(['numeric', 'text', 'oversized'])('checks the %s tool stream without measuring re-encoded numbers', async (kind) => {
    const payload = Array<number>(128 * 1024).fill(255);
    const carrier = { kind: 'test', version: 1, payload };
    const argumentsJson = kind === 'numeric'
      ? `{"values":[${Array(6000).fill('1e20').join(',')}],"label":"海"}`
      : JSON.stringify({ label: '海'.repeat(kind === 'text' ? 24000 : 45000) });
    const toolCall = { id: 'c1', name: 'move', arguments: JSON.parse(argumentsJson) };
    const remaining = 256 * 1024
      - ReasoningContinuityCarrier.toBinary(ReasoningContinuityCarrier.create({ ...carrier, payload: Uint8Array.from(payload) })).length
      - ToolCall.toBinary(ToolCall.create({ id: toolCall.id, name: toolCall.name, argumentsJson })).length;
    let emit: ((event: { payload: unknown }) => void) | undefined;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (_: string, input: { payload: { action?: string } }) => input.payload.action === 'cancel'
        ? { subscriptionId: 'budget', closed: true }
        : { subscriptionId: 'budget', eventName: 'output' },
      listen: (_: string, fn: typeof emit) => { emit = fn; return () => {}; },
    };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    const stream = await client.ai.text.streamTurn({
      messages: [{ role: 'user', text: 'go' }], tools: [{ name: 'move', inputSchema: { type: 'object' } }],
    });
    const reader = stream[Symbol.asyncIterator]();
    let sequence = 0;
    function receive(value: object) {
      const next = reader.next();
      const event = { ...value, sequence: String(++sequence), traceId: 'trace' };
      emit!({ payload: { subscriptionId: 'budget', eventType: 'next', event } });
      return next;
    }
    try {
      await receive({ type: 'reasoning-continuity', itemIndex: 0, carrier });
      const call = receive({ type: 'tool-call', itemIndex: 1, toolCall });
      if (kind === 'oversized') {
        expect(remaining).toBeLessThan(0);
        await expect(call).rejects.toThrow('text-turn output is too large');
        return;
      }
      expect((await call).value.toolCall).toEqual(toolCall);
      expect(remaining).toBeGreaterThan(0);
      for (let left = remaining; left > 0; left -= 65536) {
        await receive({ type: 'delta', itemIndex: 2, text: 'x'.repeat(Math.min(left, 65536)) });
      }
      expect((await receive({ type: 'completed', finishReason: 'tool-calls' })).value.type).toBe('completed');
      emit!({ payload: { subscriptionId: 'budget', eventType: 'completed' } });
      expect((await reader.next()).done).toBe(true);
    } finally {
      await stream.cancel();
    }
  });

  it.each([undefined, 300_000])('round trips tools and terminal output with deadline %s through the public App client', async (timeoutMs) => {
    let emit: ((event: { payload: unknown }) => void) | undefined;
    const requests: unknown[] = [];
    let unlistenCalls = 0;
    const call = { id: 'call-1', name: 'search', arguments: { subject: 'trees', token: 'business data' } };
    const carrier = { kind: 'test.encrypted', version: 1, payload: [0, 127, 255] };
    const output = { type: 'text-generate', usage: { promptTokens: 7, completionTokens: 2, totalTokens: 9 }, items: [{ type:'reasoning-summary', text:'Find relevant sources' }, { type: 'reasoning-continuity', carrier }, { type: 'text', text: 'Looking up sources.' }, { type: 'tool-call', toolCall: call }], finishReason: 'tool-calls' };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, input: { payload: { action?: string } }) => {
        requests.push([command, input.payload]);
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute']) return { output, traceId: 'trace-1' };
        return input.payload.action === 'cancel'
          ? { subscriptionId: 'text-1', closed: true }
          : { subscriptionId: 'text-1', eventName: 'text-events-1' };
      },
      listen: (_name: string, listener: typeof emit) => { emit = listener; return () => { unlistenCalls++; }; },
    };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    const input = {
      messages: [{ role: 'user' as const, text: 'Find sources.' }],
      reasoning:{ activation:'required' as const, effort:'low' as const, presentation:'summary' as const },
      tools: [{ type: 'function' as const, name: 'search', inputSchema: { type: 'object', properties: { subject: { type: 'string' } } } }],
      toolChoice: 'required' as const,
    };
    const deadline = timeoutMs === undefined ? {} : { timeoutMs };
    await expect(client.ai.scenario.execute({ type: 'text-generate', ...input }, deadline)).resolves.toEqual({ output, traceId: 'trace-1' });
    const stream = await client.ai.text.streamTurn({ ...input, ...deadline });
    const iterator = stream[Symbol.asyncIterator]();
    for (const event of [
      { type:'reasoning-summary',sequence:'1',traceId:'trace-1',itemIndex:0,text:'Find relevant sources',itemCompleted:false },
      { type:'reasoning-summary',sequence:'2',traceId:'trace-1',itemIndex:0,text:'',itemCompleted:true },
      { type: 'reasoning-continuity', sequence: '3', traceId: 'trace-1', itemIndex: 1, carrier },
      { type: 'delta', sequence: '4', traceId: 'trace-1', itemIndex: 2, text: 'Looking up' },
      { type: 'delta', sequence: '5', traceId: 'trace-1', itemIndex: 2, text: ' ' },
      { type: 'delta', sequence: '6', traceId: 'trace-1', itemIndex: 2, text: '\n' },
      { type: 'delta', sequence: '7', traceId: 'trace-1', itemIndex: 2, text: 'sources.' },
      { type: 'tool-call', sequence: '8', traceId: 'trace-1', itemIndex: 3, toolCall: call },
      { type: 'completed', sequence: '9', traceId: 'trace-1', finishReason: 'tool-calls',
        usage: { promptTokens: 7, completionTokens: 2, totalTokens: 9 }, configuration: { slotId: 'main', revision: '2' } },
    ]) {
      const next = iterator.next();
      emit!({ payload: { subscriptionId: 'text-1', eventType: 'next', event } });
      await expect(next).resolves.toEqual({ done: false, value: event });
    }
    emit!({ payload: { subscriptionId: 'text-1', eventType: 'completed' } });
    await expect(iterator.next()).resolves.toMatchObject({ done: true });
    expect(requests.slice(0, 2)).toEqual([
      [NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'], {
        spec: { type: 'text-generate', ...input },
        ...deadline,
        ...(timeoutMs === undefined ? {} : { callId: expect.stringMatching(/^scenario-execute-/u) }),
      }],
      [NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'], { ...input, ...deadline }],
    ]);
    expect(requests).toHaveLength(2);
    expect(unlistenCalls).toBe(1);
  });

  it.each([{ text: '' }, { itemIndex: -1 }])('classifies malformed model events as output errors: %j', async (invalid) => {
    let emit: ((event: { payload: unknown }) => void) | undefined;
    let canceled = false;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (_command: string, input: { payload: { action?: string } }) => {
        if (input.payload.action === 'cancel') { canceled = true; return { subscriptionId: 'text-1', closed: true }; }
        return { subscriptionId: 'text-1', eventName: 'text-events-1' };
      },
      listen: (_name: string, listener: typeof emit) => { emit = listener; return () => {}; },
    };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    const stream = await client.ai.text.streamTurn({ messages: [{ role: 'user', text: 'Draw a diagram.' }] });
    const next = stream[Symbol.asyncIterator]().next();
    emit!({ payload: { subscriptionId: 'text-1', eventType: 'next', event: {
      type: 'delta', sequence: '1', traceId: 'trace-1', itemIndex: 0, text: 'Result', ...invalid,
    } } });
    await expect(next).rejects.toMatchObject({ reasonCode: 'renderer-standard-shell-result-invalid', source: 'renderer' });
    expect(canceled).toBe(true);
  });

  it.each([false, true])('validates Realm event envelopes without losing their session fields (extra field: %s)', async (extraField) => {
    let emit: ((event: { payload: unknown }) => void) | undefined;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (_command: string, input: { payload: { action?: string } }) => (
        input.payload.action === 'cancel'
          ? { subscriptionId: 'realm-bridge-1', closed: true }
          : { subscriptionId: 'realm-bridge-1', eventName: 'realm-events-1' }
      ),
      listen: (_name: string, listener: typeof emit) => { emit = listener; return () => {}; },
    };
    const subscription = await createNimiLocalAppStandardShellSurface().realm.realtime.subscribe({
      channelId: 'realm-channel-1', target: { type: 'presence' },
    });
    const event = {
      realtimeSessionId: 'realm-session-1', channelId: 'realm-channel-1',
      subscriptionId: 'realm-subscription-1', generation: '1', sequence: '1',
      correlationId: '', occurredAt: { seconds: '1788777600', nanos: 0 },
      event: {
        type: 'presence', userId: 'user-1', isOnline: true, presenceRevision: '1',
        occurredAt: { seconds: '1788777600', nanos: 0 },
      },
      ...(extraField ? { unexpected: true } : {}),
    };
    const next = subscription.events[Symbol.asyncIterator]().next();
    emit!({ payload: { subscriptionId: 'realm-bridge-1', eventType: 'next', event } });
    if (extraField) {
      await expect(next).rejects.toThrow(/Realtime event payload fields are invalid/u);
    } else {
      await expect(next).resolves.toEqual({ done: false, value: event });
    }
    await subscription.cancel();
  });

  it('admits asset-only Background commits while rejecting an empty mutation', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return { profile: null, previousProfile: null, defaultVoiceReference: '', avatarAutoplay: false, presentationRevision: '1' };
      },
      listen: () => () => {},
    };
    const presentation = createNimiLocalAppStandardShellSurface().agentConfigure.presentation;
    await expect(presentation.commit({
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      expectedPresentationRevision: '0',
      intent: {},
      importedAssets: [{
        role: 'background', fileName: 'background.png', mediaType: 'image/png',
        content: new Uint8Array([1, 2, 3]), sha256: 'a'.repeat(64),
      }],
    })).resolves.toMatchObject({ presentationRevision: '1' });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.agentCommitPresentation',
      payload: { payload: {
        agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        expectedPresentationRevision: '0',
        intent: {},
        importedAssets: [{
          role: 'background', fileName: 'background.png', mediaType: 'image/png',
          content: new Uint8Array([1, 2, 3]), sha256: 'a'.repeat(64),
        }],
      } },
    }]);
    await expect(presentation.commit({
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      expectedPresentationRevision: '1',
      intent: {},
      importedAssets: [],
    })).rejects.toThrow(/intent requires a patch field/u);
    expect(invocations).toHaveLength(1);
  });

  it('rejects avatars above the 64 MiB role limit', async () => {
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => {
        throw new Error('oversized presentation input reached the Host');
      },
      listen: () => () => {},
    };
    const presentation = createNimiLocalAppStandardShellSurface().agentConfigure.presentation;
    await expect(presentation.commit({
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      expectedPresentationRevision: '0',
      intent: {},
      importedAssets: [{
        role: 'avatar',
        fileName: 'oversized.vrm',
        mediaType: 'model/gltf-binary',
        content: new Uint8Array((64 * 1024 * 1024) + 1),
        sha256: 'a'.repeat(64),
      }],
    })).rejects.toThrow(/importedAssets\[0\]\.content is invalid/u);
  });

  it('carries one exact Resource Pack Apply and selection-only Clear', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return {
          profile: null,
          previousProfile: null,
          defaultVoiceReference: '',
          avatarAutoplay: false,
          presentationRevision: '2',
          resourcePackSelection: null,
        };
      },
      listen: () => () => {},
    };
    const presentation = createNimiLocalAppStandardShellSurface().agentConfigure.presentation;
    const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    await presentation.commit({
      agentHandle: handle,
      expectedPresentationRevision: '0',
      intent: { selectImportedResourcePack: true },
      importedAssets: [{
        role: 'resource-pack',
        fileName: 'room.nimipack',
        mediaType: 'application/vnd.nimi.resource-pack+zip',
        content: new Uint8Array([80, 75, 3, 4]),
        sha256: 'b'.repeat(64),
      }],
    });
    await presentation.commit({
      agentHandle: handle,
      expectedPresentationRevision: '1',
      intent: { clearResourcePackSelection: true },
      importedAssets: [],
    });
    expect(invocations).toEqual([
      {
        command: 'nimi.shell.localApp.agentCommitPresentation',
        payload: { payload: {
          agentHandle: handle,
          expectedPresentationRevision: '0',
          intent: { selectImportedResourcePack: true },
          importedAssets: [{
            role: 'resource-pack',
            fileName: 'room.nimipack',
            mediaType: 'application/vnd.nimi.resource-pack+zip',
            content: new Uint8Array([80, 75, 3, 4]),
            sha256: 'b'.repeat(64),
          }],
        } },
      },
      {
        command: 'nimi.shell.localApp.agentCommitPresentation',
        payload: { payload: {
          agentHandle: handle,
          expectedPresentationRevision: '1',
          intent: { clearResourcePackSelection: true },
          importedAssets: [],
        } },
      },
    ]);
    await expect(presentation.commit({
      agentHandle: handle,
      expectedPresentationRevision: '2',
      intent: { selectImportedResourcePack: true },
      importedAssets: [],
    })).rejects.toThrow(/exactly one Resource Pack archive/u);
  });

  it('maps the canonical App AIConfig manager to exact host commands', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const generatedIntent = createNimiLocalAIConfigCapabilityIntent({
      capabilityContract: 'text.generate',
      loadoutRef: 'loadout-text',
      defaults: { temperature: 0.3 },
    });
    expect(Object.getPrototypeOf(generatedIntent.defaults)).not.toBe(Object.prototype);
    const config = {
      owner: { owner: { oneofKind: 'app', app: { appId: 'app.example' } } },
      capabilities: structuredClone([generatedIntent]),
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command === 'nimi.shell.localApp.aiConfigOverwrite') {
          return { outcome: 'committed', config, revision: '2' };
        }
        return { config, revision: '1', effectiveSelections: [] };
      },
      listen: () => () => {},
    };
    const aiConfig = createNimiLocalAppStandardShellSurface().aiConfig;
    await expect(aiConfig.get()).resolves.toEqual({ config, revision: '1', effectiveSelections: [] });
    await expect(aiConfig.overwrite({ expectedRevision: '1', capabilities: [generatedIntent] }))
      .resolves.toEqual({ outcome: 'committed', config, revision: '2' });
    expect(invocations).toEqual([
      { command: 'nimi.shell.localApp.aiConfigGet', payload: {} },
      {
        command: 'nimi.shell.localApp.aiConfigOverwrite',
        payload: {
          expectedRevision: '1',
          capabilities: structuredClone([generatedIntent]),
        },
      },
    ]);
    expect(JSON.stringify(invocations)).not.toContain('app.example');
  });

  it('preserves native plain-JSON Cloud targets in options and committed snapshots', async () => {
    const capabilityProfile = {
      contextWindowTokens: 65536,
      wireDialect: 'openai.chat_completions',
      inputRoles: [],
      silentIgnoreFields: [],
      detail: {
        oneofKind: 'text' as const,
        text: {
          reasoning: {
            followsModelDefault: true,
            supportsDisabled: true,
            supportsRequired: true,
            supportsAdaptive: false,
            efforts: ['low', 'xhigh'],
            supportsBudget: false,
            presentations: ['hidden', 'summary'],
          },
          supportsStreaming: true,
          acceptedAttachmentMimes: [],
        },
      },
    };
    const target = {
      connectorRef: 'connector-deepseek',
      label: 'deepseek-v4-flash',
      capabilityContract: 'text.generate',
      target: {
        provider: 'deepseek',
        modelId: 'deepseek-v4-flash',
        wireDialect: 'openai.chat_completions',
        targetSource: 'catalog' as const,
      },
      supportedFeatures: [],
      state: 'ready',
      reasons: [],
      capabilityProfile,
    };
    const config = {
      owner: { owner: { oneofKind: 'app', app: { appId: 'app.example' } } },
      capabilities: [createNimiCloudAIConfigCapabilityIntent(target)],
    };
    const snapshot = {
      config,
      revision: '2',
      effectiveSelections: [{
        capabilityContract: 'text.generate',
        state: 'ready',
        reasons: [],
        capabilityProfile,
        resource: { oneofKind: 'cloud', cloud: {
          connector: { connectorRef: target.connectorRef, label: 'DeepSeek', provider: 'deepseek', state: 'ready', reasons: [] },
          target,
        } },
      }],
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string) => structuredClone(command === 'nimi.shell.localApp.aiConfigGet'
        ? snapshot
        : { kind: 'cloud-targets', options: [target], truncated: false }),
      listen: () => () => {},
    };

    const result = await createNimiLocalAppStandardShellSurface().aiConfig.listOptions({
      kind: 'cloud-targets',
      capabilityContract: 'text.generate',
      connectorRef: 'connector-deepseek',
    });

    expect(result.options[0]?.target).toEqual({
      provider: 'deepseek',
      modelId: 'deepseek-v4-flash',
      wireDialect: 'openai.chat_completions',
      targetSource: 'catalog',
    });
    expect(result.options[0]).not.toHaveProperty('verificationState');
    await expect(createNimiLocalAppStandardShellSurface().aiConfig.get()).resolves.toEqual(snapshot);
  });

  it('preserves reference input capability profiles without model-name inference', async () => {
    const capabilityProfile = {
      wireDialect: 'media-v1',
      inputRoles: [{
        role: 'reference' as const,
        mediaKind: 'audio' as const,
        minItems: 1,
        maxItems: 1,
        acceptedMimeTypes: ['audio/wav'],
        carrierMode: 'https_url_only' as const,
      }],
      silentIgnoreFields: [],
      detail: {
        oneofKind: 'speech' as const,
        speech: {
          supportedAudioFormats: ['wav'],
          supportedLanguages: [],
          supportsNativeStreaming: false,
          supportsLanguageSelection: false,
          supportsTimestamps: false,
          supportsDiarization: false,
          supportsVoiceCloning: true,
          supportedVoiceRefKinds: [],
          supportsSemitoneShift: false,
          supportsRange: false,
          referenceTextMode: 'unsupported' as const,
        },
      },
    };
    const target = {
      connectorRef: 'connector',
      label: 'Voice',
      capabilityContract: 'voice.create',
      target: {
        provider: 'voice',
        modelId: 'voice',
        wireDialect: 'media-v1',
        targetSource: 'catalog' as const,
      },
      supportedFeatures: ['input.audio'],
      state: 'ready',
      reasons: [],
      capabilityProfile,
    };
    let result: unknown = { kind: 'cloud-targets', options: [target], truncated: false };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = { invoke: async () => structuredClone(result), listen: () => () => {} };
    const query = { kind: 'cloud-targets' as const, capabilityContract: 'voice.create', connectorRef: 'connector' };
    const client = createNimiLocalAppStandardShellSurface().aiConfig;
    await expect(client.listOptions(query)).resolves.toEqual(result);
    result = { kind: 'cloud-targets', options: [{ ...target, capabilityProfile: { ...capabilityProfile, inputRoles: [{ role: 'bogus', mediaKind: 'audio', minItems: 1, acceptedMimeTypes: [], carrierMode: 'artifact_only' }] } }], truncated: false };
    await expect(client.listOptions(query)).rejects.toThrow();
  });

  it('carries safe External AIConfig options, selections, and intents while rejecting private endpoint or workflow fields', async () => {
    const executor = {
      executorRef: 'exec-comfy-local',
      displayName: 'Studio ComfyUI',
      adapterKind: 'comfyui_server',
      locality: 'same_host',
      state: 'ready',
      reasons: [],
    };
    const target = {
      executorRef: 'exec-comfy-local',
      targetRef: 'target-sdxl',
      displayName: 'SDXL Base',
      capabilityContract: 'image.generate',
      adapterKind: 'comfyui_server',
      locality: 'same_host',
      supportedFeatures: ['input.image'],
      state: 'ready',
      reasons: [],
      contentSha256: 'c'.repeat(64),
    };
    const intent = createNimiExternalAIConfigCapabilityIntent({
      capabilityContract: 'image.generate',
      executorRef: 'exec-comfy-local',
      targetRef: 'target-sdxl',
      requiredFeatures: ['input.image'],
    });
    const config = {
      owner: { owner: { oneofKind: 'app', app: { appId: 'app.example' } } },
      capabilities: [intent],
    };
    const snapshot = {
      config,
      revision: '3',
      effectiveSelections: [{
        capabilityContract: 'image.generate',
        state: 'ready',
        reasons: [],
        resource: { oneofKind: 'external', external: { executor, target } },
      }],
    };
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command === 'nimi.shell.localApp.aiConfigGet') return structuredClone(snapshot);
        if (command === 'nimi.shell.localApp.aiConfigOverwrite') return { outcome: 'committed', config: structuredClone(config), revision: '4' };
        const q = payload as { kind: string };
        return q.kind === 'external-executors'
          ? { kind: 'external-executors', options: [structuredClone(executor)], truncated: false }
          : { kind: 'external-targets', options: [structuredClone(target)], truncated: false };
      },
      listen: () => () => {},
    };

    const aiConfig = createNimiLocalAppStandardShellSurface().aiConfig;
    await expect(aiConfig.get()).resolves.toEqual(snapshot);
    await expect(aiConfig.listOptions({ kind: 'external-executors', capabilityContract: 'image.generate' }))
      .resolves.toEqual({ kind: 'external-executors', options: [executor], truncated: false });
    await expect(aiConfig.listOptions({ kind: 'external-targets', capabilityContract: 'image.generate', executorRef: 'exec-comfy-local' }))
      .resolves.toEqual({ kind: 'external-targets', options: [target], truncated: false });
    await expect(aiConfig.overwrite({ expectedRevision: '3', capabilities: [intent] }))
      .resolves.toEqual({ outcome: 'committed', config, revision: '4' });

    // Preserve record (slotId + revision) on AI_CONFIG_REVISION_CONFLICT
    const conflictRecord = { slotId: 'studio', revision: '5' };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => ({
        outcome: 'conflict',
        config: structuredClone(config),
        revision: '5',
        reasonCode: 'AI_CONFIG_REVISION_CONFLICT',
        record: structuredClone(conflictRecord),
      }),
      listen: () => () => {},
    };
    await expect(aiConfig.overwrite({ expectedRevision: '4', capabilities: [intent] }))
      .resolves.toEqual({
        outcome: 'conflict',
        config,
        revision: '5',
        reasonCode: 'AI_CONFIG_REVISION_CONFLICT',
        record: conflictRecord,
      });

    // Reject baseUrl leak from host
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => ({
        kind: 'external-executors',
        options: [{ ...executor, baseUrl: 'http://127.0.0.1:8188' }],
        truncated: false,
      }),
      listen: () => () => {},
    };
    await expect(aiConfig.listOptions({ kind: 'external-executors', capabilityContract: 'image.generate' })).rejects.toThrow();

    // Reject targetRevision on overwrite input
    expect(() => aiConfig.overwrite({
      expectedRevision: '3',
      capabilities: [{
        capabilityContract: 'image.generate',
        requiredFeatures: [],
        route: { oneofKind: 'external', external: { executorRef: 'exec-comfy-local', targetRef: 'target-sdxl', targetRevision: '1' } },
      } as never],
    })).toThrow();
  });

  it('carries bounded speech capability profiles through Local and Cloud AIConfig projections', async () => {
    const capabilityProfile = {
      wireDialect: 'speech/v1',
      inputRoles: [
        { role: 'identity' as const, mediaKind: 'audio' as const, minItems: 0, maxItems: 1, maxItemBytes: 33554432, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' as const },
        { role: 'performance' as const, mediaKind: 'audio' as const, minItems: 0, maxItems: 1, maxItemBytes: 33554432, acceptedMimeTypes: ['audio/wav'], carrierMode: 'artifact_only' as const },
      ],
      silentIgnoreFields: [],
    };
    const local = {
      loadoutRef: 'loadout-voice',
      label: 'Speech',
      capabilityContract: 'audio.synthesize',
      implementation: { implementationId: 'local.speech', driverId: 'speech', driverDialect: 'speech/v1' },
      implementationSupportedFeatures: [],
      configuredFeatures: [],
      state: 'ready',
      reasons: [],
      verificationState: 'verified' as const,
      capabilityProfile,
    };
    const cloud = {
      connectorRef: 'connector',
      label: 'Speech',
      capabilityContract: 'audio.synthesize',
      target: { provider: 'speech', modelId: 'speech', wireDialect: 'speech/v1', targetSource: 'catalog' as const },
      supportedFeatures: [],
      state: 'ready',
      reasons: [],
      capabilityProfile,
    };
    let result: unknown;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => structuredClone(result), listen: () => () => {},
    };
    const client = createNimiLocalAppStandardShellSurface().aiConfig;
    const localQuery = { kind: 'local-loadouts' as const, capabilityContract: 'audio.synthesize' };
    result = { kind: 'local-loadouts', options: [local], truncated: false };
    await expect(client.listOptions(localQuery)).resolves.toEqual(result);
    result = { config: null, revision: '1', effectiveSelections: [{ capabilityContract: 'audio.synthesize',
      state: 'ready', reasons: [], verificationState: 'verified', capabilityProfile, resource: { oneofKind: 'local', local } }] };
    await expect(client.get()).resolves.toEqual(result);
    result = { kind: 'cloud-targets', options: [cloud], truncated: false };
    await expect(client.listOptions({ kind: 'cloud-targets', capabilityContract: 'audio.synthesize', connectorRef: 'connector' })).resolves.toEqual(result);
    for (const invalid of [
      { ...local, speechInput: { supportsIdentityAudio: true } },
      { ...local, capabilityProfile: { ...capabilityProfile, inputRoles: [{ ...capabilityProfile.inputRoles[0], maxItemBytes: 0 }] } },
      { ...local, capabilityProfile: { ...capabilityProfile, endpoint: 'private' } },
    ]) {
      result = { kind: 'local-loadouts', options: [invalid], truncated: false };
      await expect(client.listOptions(localQuery)).rejects.toThrow();
    }
  });

  it('accepts canonical Local Loadout capabilityProfile with text detail omitted or populated', async () => {
    const option = {
      loadoutRef: 'loadout-gemma',
      label: 'Gemma',
      capabilityContract: 'text.generate',
      implementation: {
        implementationId: 'local.text.generate.llama-cpp',
        driverId: 'nimi.runtime.driver.llama-cpp',
        driverDialect: 'llama.cpp/text-generate/v1',
      },
      implementationSupportedFeatures: [],
      configuredFeatures: [],
      state: 'ready',
      reasons: [],
      verificationState: 'verified' as const,
      capabilityProfile: {
        contextWindowTokens: 131072,
        wireDialect: 'llama.cpp/text-generate/v1',
        inputRoles: [],
        silentIgnoreFields: [],
        detail: {
          oneofKind: 'text' as const,
          text: {
            supportsStreaming: true,
            acceptedAttachmentMimes: [],
          },
        },
      },
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => ({ kind: 'local-loadouts', options: [option], truncated: false }),
      listen: () => () => {},
    };

    await expect(createNimiLocalAppStandardShellSurface().aiConfig.listOptions({
      kind: 'local-loadouts',
      capabilityContract: 'text.generate',
    })).resolves.toEqual({ kind: 'local-loadouts', options: [option], truncated: false });
  });

  it('accepts canonical Cloud Target capabilityProfile text detail on options and effective selections and rejects invalid projections', async () => {
    const toolUse = {
      supportedToolSpecKinds: ['function'],
      supportedToolChoiceModes: ['auto', 'none', 'required', 'tool'],
      supportsSingleCall: true,
      supportsMultipleCalls: true,
      supportsParallelCalls: true,
      supportsSync: true,
      supportsStream: true,
      supportsToolOnlyResponse: true,
      supportsToolResultRoundTrip: true,
      supportsMixedTextAndToolCalls: true,
    };
    const capabilityProfile = {
      contextWindowTokens: 128000,
      wireDialect: 'openai.chat_completions',
      inputRoles: [],
      silentIgnoreFields: [],
      detail: {
        oneofKind: 'text' as const,
        text: {
          toolUse: structuredClone(toolUse),
          structuredOutput: {
            jsonObjectSync: true,
            jsonObjectStream: true,
            strictJsonSchemaSync: true,
            strictJsonSchemaStream: false,
          },
          supportsStreaming: true,
          acceptedAttachmentMimes: ['image/png'],
        },
      },
    };
    const target = {
      connectorRef: 'connector-deepseek',
      label: 'deepseek-flash',
      capabilityContract: 'text.generate',
      target: {
        provider: 'deepseek',
        modelId: 'deepseek-flash',
        wireDialect: 'openai.chat_completions',
        targetSource: 'catalog' as const,
      },
      supportedFeatures: [],
      capabilityProfile,
      state: 'ready',
      reasons: [],
    };
    let result: unknown = { kind: 'cloud-targets', options: [target], truncated: false };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => structuredClone(result),
      listen: () => () => {},
    };

    const client = createNimiLocalAppStandardShellSurface().aiConfig;
    await expect(client.listOptions({
      kind: 'cloud-targets',
      capabilityContract: 'text.generate',
      connectorRef: 'connector-deepseek',
    })).resolves.toEqual(result);

    result = {
      config: null,
      revision: '1',
      effectiveSelections: [{
        capabilityContract: 'text.generate',
        state: 'ready',
        reasons: [],
        capabilityProfile,
        resource: {
          oneofKind: 'cloud',
          cloud: {
            connector: { connectorRef: 'connector-deepseek', label: 'deepseek', provider: 'deepseek', state: 'ready', reasons: [] },
            target,
          },
        },
      }],
    };
    await expect(client.get()).resolves.toEqual(result);

    result = {
      kind: 'cloud-targets',
      options: [{ ...target, textBehaviors: [{ kind: 'bogus' }] }],
      truncated: false,
    };
    await expect(client.listOptions({
      kind: 'cloud-targets',
      capabilityContract: 'text.generate',
      connectorRef: 'connector-deepseek',
    })).rejects.toMatchObject({
      reasonCode: 'renderer-standard-shell-result-invalid',
    });
  });

  it('accepts valid Cloud Connector selectableDialects and rejects malformed entries on options and effectiveSelections', async () => {
    const connector = {
      connectorRef: 'connector-openai',
      label: 'OpenAI Official',
      provider: 'openai',
      state: 'ready' as const,
      reasons: [],
      selectableDialects: ['openai.images', 'openai.images_json'],
    };
    const target = {
      connectorRef: 'connector-openai',
      label: 'gpt-image-1.5',
      capabilityContract: 'image.generate',
      target: {
        provider: 'openai',
        modelId: 'gpt-image-1.5',
        wireDialect: 'openai.images',
        targetSource: 'catalog' as const,
      },
      supportedFeatures: [],
      state: 'ready' as const,
      reasons: [],
    };
    let result: unknown = { kind: 'cloud-connectors', options: [connector], truncated: false };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async () => structuredClone(result),
      listen: () => () => {},
    };

    const client = createNimiLocalAppStandardShellSurface().aiConfig;
    await expect(client.listOptions({
      kind: 'cloud-connectors',
      capabilityContract: 'image.generate',
    })).resolves.toEqual(result);

    result = {
      config: null,
      revision: '1',
      effectiveSelections: [{
        capabilityContract: 'image.generate',
        state: 'ready',
        reasons: [],
        resource: {
          oneofKind: 'cloud',
          cloud: { connector, target },
        },
      }],
    };
    await expect(client.get()).resolves.toEqual(result);

    for (const badDialects of [[''], [' openai.images'], ['openai.images '], 'openai.images', null]) {
      result = {
        kind: 'cloud-connectors',
        options: [{ ...connector, selectableDialects: badDialects }],
        truncated: false,
      };
      await expect(client.listOptions({
        kind: 'cloud-connectors',
        capabilityContract: 'image.generate',
      })).rejects.toMatchObject({
        reasonCode: 'renderer-standard-shell-result-invalid',
        message: expect.stringMatching(/selectableDialects/u),
      });

      result = {
        config: null,
        revision: '1',
        effectiveSelections: [{
          capabilityContract: 'image.generate',
          state: 'ready',
          reasons: [],
          resource: {
            oneofKind: 'cloud',
            cloud: { connector: { ...connector, selectableDialects: badDialects }, target },
          },
        }],
      };
      await expect(client.get()).rejects.toMatchObject({
        reasonCode: 'renderer-standard-shell-result-invalid',
        message: expect.stringMatching(/selectableDialects/u),
      });
    }
  });

  it('carries App preset voice options without a capability or owner selector', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return {
          kind: 'preset-voices',
          options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['en', 'zh'] }],
          truncated: false,
        };
      },
      listen: () => () => {},
    };

    const result = await createNimiLocalAppStandardShellSurface().aiConfig.listOptions({
      kind: 'preset-voices',
    });

    expect(result).toEqual({
      kind: 'preset-voices',
      options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['en', 'zh'] }],
      truncated: false,
    });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.aiConfigLocalOptions',
      payload: { kind: 'preset-voices', capabilityContract: '', search: '' },
    }]);
    expect(JSON.stringify(invocations)).not.toContain('appId');
  });

  it('exposes typed scenario execution and rejects untrusted projection expansion', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return { output: { type: 'text-embed', vectors: [[0.1, 0.2]], spaceId: 'space-test-1' }, traceId: 'trace-1' };
      },
      listen: () => () => {},
    };
    await expect(createNimiLocalAppStandardShellSurface().ai.scenario.execute({
      type: 'text-embed', inputs: ['hello'],
    })).resolves.toEqual({ output: { type: 'text-embed', vectors: [[0.1, 0.2]], spaceId: 'space-test-1' }, traceId: 'trace-1' });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.scenarioExecute',
      payload: { payload: { spec: { type: 'text-embed', inputs: ['hello'] } } },
    }]);
  });

  describe('text decisions and per-call control', () => {
    const command = 'nimi.shell.localApp.scenarioExecute';
    const publicSpec = {
      type: 'text-decide' as const,
      state: { json: { turn: 7, token: 'rook', board: ['a1', null] } },
      questions: [
        { id: 'move', instructions: { text: 'Pick the move.' }, kind: 'choice' as const, candidates: [{ id: 'a1' }, { id: 'h8', description: { json: { corner: true } } }] },
        { id: 'resign', instructions: { text: 'Resign?' }, kind: 'boolean' as const, falseCriterion: { text: 'Play on.' } },
      ],
    };
    const shellSpec = {
      type: 'text-decide',
      state: { json: '{"turn":7,"token":"rook","board":["a1",null]}' },
      questions: [
        { id: 'move', instructions: { text: 'Pick the move.' }, kind: 'choice', candidates: [{ id: 'a1' }, { id: 'h8', description: { json: '{"corner":true}' } }] },
        { id: 'resign', instructions: { text: 'Resign?' }, kind: 'boolean', falseCriterion: { text: 'Play on.' } },
      ],
    };
    const result = {
      output: { type: 'text-decide', answers: [
        { questionId: 'move', kind: 'choice', selectedCandidateId: 'h8',
          probabilities: [{ candidateId: 'a1', probability: 0.3 }, { candidateId: 'h8', probability: 0.7 }] },
        { questionId: 'resign', kind: 'boolean', trueProbability: 0.02 },
      ] },
      traceId: 'trace-decide',
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('carries the canonical decision text with a Host-scoped call correlation and validates the answers', async () => {
      const invocations: Array<{ command: string; payload: unknown }> = [];
      (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
        invoke: async (invoked: string, payload: unknown) => { invocations.push({ command: invoked, payload }); return result; },
        listen: () => () => {},
      };
      const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
      await expect(client.ai.scenario.execute(publicSpec, { timeoutMs: 5_000 })).resolves.toEqual(result);
      await expect(client.ai.scenario.execute(publicSpec)).resolves.toEqual(result);
      expect(invocations).toEqual([
        { command, payload: { payload: { spec: shellSpec, callId: expect.stringMatching(/^scenario-execute-/u), timeoutMs: 5_000 } } },
        { command, payload: { payload: { spec: shellSpec } } },
      ]);
    });

    it('settles an abort at once, cancels the same correlation and drops the late result', async () => {
      const invocations: Array<{ command: string; payload: { payload: Record<string, unknown> } }> = [];
      let finish: ((value: unknown) => void) | undefined;
      (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
        invoke: async (invoked: string, payload: { payload: Record<string, unknown> }) => {
          invocations.push({ command: invoked, payload });
          if (payload.payload.action === 'cancel') return { callId: payload.payload.callId, canceled: true };
          return new Promise((resolve) => { finish = resolve; });
        },
        listen: () => () => {},
      };
      const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
      const controller = new AbortController();
      const pending = client.ai.scenario.execute(publicSpec, { signal: controller.signal });
      await settle();
      controller.abort();
      await expect(pending).rejects.toMatchObject({ reasonCode: 'OPERATION_ABORTED', source: 'sdk' });
      await settle();
      const callId = invocations[0]?.payload.payload.callId;
      expect(typeof callId).toBe('string');
      expect(invocations.slice(1)).toEqual([{ command, payload: { payload: { action: 'cancel', callId } } }]);
      finish?.(result);
      await settle();
      expect(invocations).toHaveLength(2);
    });

    it('rejects non-canonical carrier decisions, invalid options and inconsistent answers', async () => {
      const invocations: unknown[] = [];
      let answer: unknown = result;
      (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
        invoke: async (_invoked: string, payload: unknown) => { invocations.push(payload); return answer; },
        listen: () => () => {},
      };
      const surface = createNimiLocalAppStandardShellSurface().ai.scenario;
      expect(() => surface.execute({ ...shellSpec, state: { json: '{"turn": 7}' } } as never)).toThrow();
      expect(() => surface.execute({ ...shellSpec, questions: [] } as never)).toThrow();
      expect(() => surface.execute(shellSpec as never, { timeoutMs: 0 })).toThrow();
      expect(() => surface.execute(shellSpec as never, { deadline: 1 } as never)).toThrow();
      expect(() => createNimiLocalAppStandardShellSurface().ai.scenarioJobs.submit(shellSpec as never)).toThrow();
      expect(invocations).toEqual([]);
      answer = { output: { type: 'text-decide', answers: [...result.output.answers].reverse() }, traceId: 'trace-decide' };
      await expect(surface.execute(shellSpec as never)).rejects.toMatchObject({ reasonCode: 'renderer-standard-shell-result-invalid' });
      answer = { output: { type: 'text-embed', vectors: [[1]], spaceId: 'space-1' }, traceId: 'trace-embed' };
      await expect(surface.execute(shellSpec as never)).rejects.toMatchObject({ reasonCode: 'renderer-standard-shell-result-invalid' });
    });
  });

  it('forwards the typed artifact-owned image reference through scenarioJobs.submit and rejects dead sync image-generate', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const job = {
      jobId: 'job-image-1',
      scenarioType: 'image-generate',
      status: 'submitted',
      progressPercent: 0,
      progressCurrentStep: 0,
      progressTotalSteps: 1,
      reasonCode: 'action-executed',
      reasonDetail: '',
      artifacts: [],
      traceId: 'trace-image-1',
      createdAt: null,
      updatedAt: null,
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return { job };
      },
      listen: () => () => {},
    };
    const spec = {
      type: 'image-generate' as const,
      prompt: 'edit the portrait',
      negativePrompt: '',
      size: '',
      aspectRatio: '',
      quality: '',
      style: '',
      inputs: [{ role: 'reference' as const, mediaKind: 'image' as const, ref: { artifactId: 'artifact-image-source-1' } }],
    };

    const surface = createNimiLocalAppStandardShellSurface().ai;
    expect(() => surface.scenario.execute(spec as never)).toThrow();
    await expect(surface.scenarioJobs.submit(spec)).resolves.toEqual({ job });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.scenarioJobSubmit',
      payload: { payload: { spec } },
    }]);
  });

  it('aborts the native stream during commit and rejects a late artifact ID', async () => {
    const controller = new AbortController();
    const actions: string[] = [];
    const committing = Promise.withResolvers<void>();
    const response = Promise.withResolvers<{ artifactId: string }>();
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (_command: string, { payload }: { payload: { action: string } }) => {
        actions.push(payload.action);
        switch (payload.action) {
          case 'open': return { streamId: 'write-1' };
          case 'chunk': return { accepted: true };
          case 'commit': committing.resolve(); return response.promise;
          case 'abort': response.resolve({ artifactId: 'late-artifact' }); return { closed: true };
        }
      },
      listen: () => () => {},
    };
    const upload = createNimiLocalAppStandardShellSurface().ai.artifacts.uploadStream(
      'audio/flac', (async function* () { yield Uint8Array.of(1); })(), controller.signal,
    );
    await committing.promise;
    controller.abort();
    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(actions).toEqual(['open', 'chunk', 'commit', 'abort']);
  });

  it('uploads ABC bytes through the typed unary artifact surface', async () => {
    const mimeType = 'text/vnd.abc';
    const expiresAt = { seconds: '1800000000', nanos: 0 };
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return { artifactId: 'artifact-upload-1', sizeBytes: 2, mimeType, expiresAt };
      },
      listen: () => () => {},
    };
    await expect(createNimiLocalAppStandardShellSurface().ai.artifacts.upload({
      bytes: new Uint8Array([1, 2]), mimeType,
    })).resolves.toEqual({ artifactId: 'artifact-upload-1', sizeBytes: 2, mimeType, expiresAt });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.artifactUpload',
      payload: { payload: { bytes: new Uint8Array([1, 2]), mimeType } },
    }]);
  });

  it('carries an owned audio reference and large canonical metadata without inline audio', async () => {
    const invocations: unknown[] = [];
    const metadata = { artifactId: 'canonical-1', sizeBytes: 73588090, mimeType: 'audio/wav',
      expiresAt: { seconds: '2000000000', nanos: 0 },
      audioInfo: { sampleRateHz: 48000, channels: 2, frameCount: 9198504, durationMs: 191635 } };
    // Carrier projection fixture only; real codec/body evidence lives in the Runtime integration test.
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => { invocations.push({ command, payload }); return metadata; },
      listen: () => () => {},
    };
    const input = { source: { kind: 'app-asset' as const, relativePath: 'sources/原曲.mp3' },
      mimeType: 'audio/mpeg' as const, audioPreparation: { profile: 'canonical-pcm-v1' as const } };
    await expect(createNimiLocalAppStandardShellSurface().ai.artifacts.upload(input)).resolves.toEqual(metadata);
    expect(invocations).toEqual([{ command: 'nimi.shell.localApp.artifactUpload', payload: { payload: input } }]);
  });

  it('projects canonical voice-create requests, Jobs, and VoiceAsset creation sources', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const asset = {
      voiceAssetId: 'voice-asset-1', creationSource: 'text-description', status: 'active',
      createdAt: null, updatedAt: null, expiresAt: null,
    } as const;
    const voiceReference = { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId } as const;
    const job = {
      jobId: 'job-voice-1', scenarioType: 'voice-create', status: 'submitted',
      progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 1,
      reasonCode: '', reasonDetail: '', artifacts: [], traceId: 'trace-voice-1',
      createdAt: null, updatedAt: null,
    } as const;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit']) return { job };
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobGet']) return {
          job: { ...job, status: 'completed', progressPercent: 100, progressCurrentStep: 1 },
          asset,
          voiceReference,
        };
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsList']) return { assets: [asset], nextPageToken: '' };
        throw new Error(`unexpected command ${command}`);
      },
      listen: () => () => {},
    };
    const surface = createNimiLocalAppStandardShellSurface().ai;
    const spec = {
      type: 'voice-create', creationSource: 'text-description',
      instructionText: 'A clear, calm voice.', previewText: 'Hello.',
      language: 'en', preferredName: 'Calm Voice',
    } as const;
    await expect(surface.scenarioJobs.submit(spec)).resolves.toEqual({ job });
    await expect(surface.scenarioJobs.get(job.jobId)).resolves.toEqual({
      job: { ...job, status: 'completed', progressPercent: 100, progressCurrentStep: 1 },
      asset,
      voiceReference,
    });
    await expect(surface.voiceAssets.list()).resolves.toEqual({ assets: [asset], nextPageToken: '' });
    expect(invocations).toEqual([
      {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
        payload: { payload: { spec } },
      },
      {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobGet'],
        payload: { payload: { jobId: job.jobId } },
      },
      {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.voiceAssetsList'],
        payload: { payload: { pageSize: 0, pageToken: '' } },
      },
    ]);
  });

  it('is consumed directly by the SDK without an app-local adapter', async () => {
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string) => {
        if (command.endsWith('sessionStatus')) {
          return {
            state: 'ready', reasonCode: 'action-executed', retryable: false,
            features: { modelSettings: true, localAgents: false, agentManagement: false },
            currentUser: {
              state: 'ready',
              value: { handle: 'halliday', displayName: 'Halliday', avatarUrl: null },
              reasonCode: 'action-executed', retryable: false,
            },
          };
        }
        throw new Error(`unexpected command ${command}`);
      },
      listen: () => () => {},
    };
    const client = createNimiClient({
      localApp: {
        standardShell: createNimiLocalAppStandardShellSurface(),
      },
    });
    await expect(client.auth.status()).resolves.toMatchObject({
      mode: 'local-app',
      state: 'session-bound',
      reasonCode: 'action-executed',
      retryable: false,
    });
    await expect(client.currentUser.get()).resolves.toEqual({
      handle: 'halliday', displayName: 'Halliday', avatarUrl: null,
    });
  });

  it('projects every legal carrier Job event variant through the renderer and SDK', async () => {
    let emit: ((event: { payload: unknown }) => void) | undefined;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string) => {
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubscribe']) {
          return { subscriptionId: 'scenario-job-1', eventName: 'local-app-ai.scenario-job-1' };
        }
        throw new Error(`unexpected command ${command}`);
      },
      listen: (_eventName: string, handler: (event: { payload: unknown }) => void) => {
        emit = handler;
        return () => { emit = undefined; };
      },
    };
    const client = createNimiClient({
      localApp: { standardShell: createNimiLocalAppStandardShellSurface() },
    });
    const subscription = await client.ai.scenarioJobs.subscribe('job-1');
    expect(emit).toBeTypeOf('function');

    const baseJob = {
      jobId: 'job-1', scenarioType: 'video-generate', status: 'submitted',
      progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 4,
      reasonCode: 'unspecified', reasonDetail: '', artifacts: [], traceId: 'trace-1',
      createdAt: null, updatedAt: null,
    };
    const events = [
      { eventType: 'submitted', sequence: '1', traceId: 'trace-1', timestamp: null, job: baseJob },
      { eventType: 'running', sequence: '2', traceId: 'trace-1', timestamp: { seconds: '1786170000', nanos: 1 }, job: {
        ...baseJob, status: 'running', progressPercent: 50, progressCurrentStep: 2,
      } },
      { eventType: 'completed', sequence: '3', traceId: 'trace-1', timestamp: null, job: {
        ...baseJob, status: 'completed', progressPercent: 100, progressCurrentStep: 4,
        artifacts: [{
          artifactId: 'artifact-1', mimeType: 'video/mp4', bytes: new Uint8Array(), sizeBytes: 1024,
          sha256: 'abc123', durationMs: 3000, width: 1280, height: 720,
          sampleRateHz: 0, channels: 0,
        }],
      } },
      { eventType: 'failed', sequence: '4', traceId: 'trace-1', timestamp: null, job: {
        ...baseJob, status: 'failed', reasonCode: 'runtime-call-failed',
        reasonDetail: 'provider execution failed',
      } },
    ];
    for (const event of events) {
      emit!({ payload: { subscriptionId: 'scenario-job-1', eventType: 'next', event } });
    }
    emit!({ payload: { subscriptionId: 'scenario-job-1', eventType: 'completed' } });

    const received = [];
    for await (const event of subscription) received.push(event);
    expect(received).toEqual(events);
  });

  it('projects the protected Music Job case through the renderer bridge', async () => {
    const job = {
      jobId: 'job-music-1', scenarioType: 'music-generate', status: 'submitted',
      progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0,
      reasonCode: 'ACTION_EXECUTED', reasonDetail: '', artifacts: [], traceId: 'trace-music-1',
      createdAt: null, updatedAt: null,
    } as const;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string) => {
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit']) return { job };
        throw new Error(`unexpected command ${command}`);
      },
      listen: () => () => {},
    };
    const surface = createNimiLocalAppStandardShellSurface().ai;
    await expect(surface.scenarioJobs.submit({
      type: 'music-generate', prompt: 'bright synth-pop', lyrics: '[Verse]\nCity lights.',
    })).resolves.toEqual({ job });
  });

  it('projects the exact minimal Agent reference catalog', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return [{
          agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          activityAgentRef: 'agr_test', agentBinding: 'agent_binding_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', displayName: 'Agent One',
          avatarUrl: null,
        }];
      },
      listen: () => () => {},
    };
    await expect(createNimiLocalAppStandardShellSurface().agents.listReferences()).resolves.toEqual([{
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      activityAgentRef: 'agr_test', agentBinding: 'agent_binding_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', displayName: 'Agent One',
      avatarUrl: null,
    }]);
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.agentReferenceList',
      payload: {},
    }]);
  });

  it.each([true, false])('accepts the formal host shared AIConfig result (committed: %s)', async (committed) => {
    const config = {
      owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } },
      capabilities: [],
    };
    const participation = [
      [LocalAgentCapabilityParticipationRole.CONVERSATION_PRIMARY, 'text.generate'],
      [LocalAgentCapabilityParticipationRole.MEMORY_EMBEDDING, 'text.embed'],
      [LocalAgentCapabilityParticipationRole.CONVERSATION_INPUT_VOICE, 'audio.transcribe'],
      [LocalAgentCapabilityParticipationRole.CONVERSATION_OUTPUT_VOICE, 'audio.synthesize'],
      [LocalAgentCapabilityParticipationRole.CONVERSATION_REALTIME, 'realtime.interact'],
      [LocalAgentCapabilityParticipationRole.CONVERSATION_ACTION_IMAGE, 'image.generate'],
    ].map(([role, capabilityContract]) => ({ role, capabilityContract }));
    const host = createNimiLocalAppAgentConfigureRuntimeShell({
      overwriteLocalAppSharedLocalAgentAIConfig: async () => ({
        projection: { config, revision: '2', effectiveSelections: [], participation },
        committed,
        reasonCode: committed
          ? RuntimeReasonCode.REASON_CODE_UNSPECIFIED
          : RuntimeReasonCode.AGENT_AI_CONFIG_REVISION_CONFLICT,
      }),
    } as never);
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: (_command: string, input: { payload: { expectedRevision: string; capabilities: [] } }) => (
        host.sharedAIConfig.overwrite(input.payload)
      ),
      listen: () => () => {},
    };
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    const result = await client.agentConfigure.sharedAIConfig.overwrite({ expectedRevision: '1', capabilities: [] });
    expect(result).toMatchObject({ outcome: committed ? 'committed' : 'conflict', config, revision: '2' });
    expect(result.participation).toHaveLength(6);
    if (!committed) expect(result).toHaveProperty('reasonCode', 'AGENT_AI_CONFIG_REVISION_CONFLICT');
  });

  it('forwards the canonical Agent configuration operations without authority input', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const sharedConfig = {
      owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } },
      capabilities: [],
    };
    const participation = [
      { role: 'conversation.primary', capabilityContract: 'text.generate' },
      { role: 'memory.embedding', capabilityContract: 'text.embed' },
      { role: 'conversation.input.voice', capabilityContract: 'audio.transcribe' },
      { role: 'conversation.output.voice', capabilityContract: 'audio.synthesize' },
      { role: 'conversation.realtime', capabilityContract: 'realtime.interact' },
      { role: 'conversation.action.image', capabilityContract: 'image.generate' },
    ];
    const managerProjection = { life: {activities:[],revision:'1',current:null,recent:[],future:[],nextCheckAt:null,waitReason:''},
      lifecycleStatus: 'active', executionState: 'idle', statusText: '', currentEmotion: '',
      source: null, context: null, actionAvailability: managerActionAvailability(),
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command.endsWith('sharedAgentAIConfigGet')) {
          return { config: sharedConfig, revision: '1', effectiveSelections: [], participation };
        }
        if (command.endsWith('sharedAgentAIConfigOverwrite')) {
          return {
            outcome: 'committed', config: sharedConfig, revision: '1',
            participation,
          };
        }
        if (command.endsWith('sharedAgentAIConfigLocalOptions')) {
          const query = payload as { kind?: string };
          if (query.kind === 'preset-voices') {
            return {
              kind: 'preset-voices', truncated: false,
              options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['zh', 'en'] }],
            };
          }
          if (query.kind === 'voice-assets') {
            return {
              kind: 'voice-assets', truncated: true,
              options: [{ voiceAssetId: 'voice-asset-1' }],
            };
          }
          return { kind: 'local-loadouts', options: [], truncated: false };
        }
        if (command.endsWith('agentManagerSnapshot')) return managerProjection;
        if (command.endsWith('agentPresentationSnapshot') || command.endsWith('agentCommitPresentation')) {
          return { autonomyRevision: '2', presentationRevision: '3', resourcePackSelection: null };
        }
        return { autonomyRevision: '2', presentationRevision: '3' };
      },
      listen: () => () => {},
    };
    const configure = createNimiLocalAppStandardShellSurface().agentConfigure;
    await expect(configure.sharedAIConfig.get()).resolves.toEqual({ config: sharedConfig, revision: '1', effectiveSelections: [], participation });
    await expect(configure.sharedAIConfig.overwrite({ expectedRevision: '0', capabilities: [] }))
      .resolves.toEqual({ outcome: 'committed', config: sharedConfig, revision: '1', participation });
    await expect(configure.sharedAIConfig.listOptions({ kind: 'local-loadouts', capabilityContract: 'text.generate' }))
      .resolves.toEqual({ kind: 'local-loadouts', options: [], truncated: false });
    await expect(configure.sharedAIConfig.listOptions({ kind: 'preset-voices' }))
      .resolves.toEqual({
        kind: 'preset-voices', truncated: false,
        options: [{ voiceId: 'serena', name: 'Serena', supportedLangs: ['zh', 'en'] }],
      });
    await expect(configure.sharedAIConfig.listOptions({ kind: 'voice-assets' }))
      .resolves.toEqual({
        kind: 'voice-assets', truncated: true,
        options: [{ voiceAssetId: 'voice-asset-1' }],
      });
    await expect(configure.manager.snapshot({ agentHandle: handle, conversationAnchorId: 'anchor-1' }))
      .resolves.toEqual(managerProjection);
    await expect(configure.autonomy.snapshot({ agentHandle: handle }))
      .resolves.toEqual({ autonomyRevision: '2', presentationRevision: '3' });
    await expect(configure.autonomy.update({
      agentHandle: handle,
      expectedAutonomyRevision: '2',
      intent: { enabled: true },
    })).resolves.toEqual({ autonomyRevision: '2', presentationRevision: '3' });
    await expect(configure.presentation.snapshot({ agentHandle: handle }))
      .resolves.toEqual({ autonomyRevision: '2', presentationRevision: '3', resourcePackSelection: null });
    for (const intent of [
      { expectedPresetConfigRevision: '1' },
      { defaultVoiceReference: 'voice_asset_id:other', expectedPresetConfigRevision: '32' },
      { defaultVoiceReference: 'preset_voice_id:serena', expectedPresetConfigRevision: '0' },
      { defaultVoiceReference: 'preset_voice_id:serena', presetVoiceTarget: { modelId: 'injected' } },
    ]) await expect(configure.presentation.commit({
      agentHandle: handle, expectedPresentationRevision: '0', intent, importedAssets: [],
    })).rejects.toThrow();
    await expect(configure.presentation.commit({
      agentHandle: handle,
      expectedPresentationRevision: '0',
      intent: { defaultVoiceReference: 'preset_voice_id:serena', expectedPresetConfigRevision: '32' },
      importedAssets: [],
    })).resolves.toEqual({ autonomyRevision: '2', presentationRevision: '3', resourcePackSelection: null });
    expect(invocations).toEqual([
      { command: 'nimi.shell.localApp.sharedAgentAIConfigGet', payload: {} },
      { command: 'nimi.shell.localApp.sharedAgentAIConfigOverwrite', payload: { payload: { expectedRevision: '0', capabilities: [] } } },
      { command: 'nimi.shell.localApp.sharedAgentAIConfigLocalOptions', payload: { kind: 'local-loadouts', capabilityContract: 'text.generate', search: '' } },
      { command: 'nimi.shell.localApp.sharedAgentAIConfigLocalOptions', payload: { kind: 'preset-voices', capabilityContract: '', search: '' } },
      { command: 'nimi.shell.localApp.sharedAgentAIConfigLocalOptions', payload: { kind: 'voice-assets', capabilityContract: '', search: '' } },
      { command: 'nimi.shell.localApp.agentManagerSnapshot', payload: { payload: { agentHandle: handle, conversationAnchorId: 'anchor-1' } } },
      { command: 'nimi.shell.localApp.agentAutonomySnapshot', payload: { payload: { agentHandle: handle } } },
      {
        command: 'nimi.shell.localApp.agentUpdateAutonomy',
        payload: { payload: { agentHandle: handle, expectedAutonomyRevision: '2', intent: { enabled: true } } },
      },
      { command: 'nimi.shell.localApp.agentPresentationSnapshot', payload: { payload: { agentHandle: handle } } },
      {
        command: 'nimi.shell.localApp.agentCommitPresentation',
        payload: { payload: {
          agentHandle: handle,
          expectedPresentationRevision: '0',
          intent: { defaultVoiceReference: 'preset_voice_id:serena', expectedPresetConfigRevision: '32' },
          importedAssets: [],
        } },
      },
    ]);
    expect(JSON.stringify(invocations)).not.toMatch(/sessionId|appId|agentId/u);
  });

  it('delivers owner Manager action availability through the canonical SDK client', async () => {
    const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const actionAvailability = managerActionAvailability();
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string) => {
        if (command.endsWith('agentManagerSnapshot')) {
          return { life: {activities:[],revision:'1',current:null,recent:[],future:[],nextCheckAt:null,waitReason:''},
            lifecycleStatus: 'active', executionState: 'idle', statusText: '', currentEmotion: '',
            source: null, context: null, actionAvailability,
          };
        }
        throw new Error(`unexpected command ${command}`);
      },
      listen: () => () => {},
    };
    const client = createNimiClient({
      localApp: { standardShell: createNimiLocalAppStandardShellSurface() },
    });

    await expect(client.agentConfigure.manager.snapshot({ agentHandle: handle }))
      .resolves.toMatchObject({ actionAvailability });
  });

  it('keeps Persona media limited to the Realm receipt operation', () => {
    const surface = createNimiLocalAppStandardShellSurface();
    expect(Object.keys(surface.realm.personaMedia).sort()).toEqual(['inspectMedia','setAccess','storeMedia']);
    expect(typeof surface.realm.personaCharacter.getReadiness).toBe('function');
    expect(Object.keys(surface.agents).sort()).toEqual(['connectCharacter', 'getIntroduction', 'listCharacters', 'listReferences']);
  });

  it('physically omits the retired access-workflow namespace', () => {
    const surface = createNimiLocalAppStandardShellSurface() as unknown as Record<string, unknown>;
    expect(Object.keys(surface).sort()).toEqual([
      'session', 'host', 'ai', 'aiConfig', 'storage', 'realm', 'agents', 'agentConfigure', 'conversation', 'embodiment', 'agentRealtime',
      'activity', 'agentWork', 'integration', 'lifeSpace',
    ].sort());
    expect(Object.keys(surface.agentConfigure as Record<string, unknown>).sort()).toEqual([
      'sharedAIConfig', 'manager', 'autonomy', 'presentation', 'memory', 'conversationContext',
    ].sort());
  });

  it('projects embodiment snapshot and ordered pull subscription through exact commands', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const snapshot = {
      sequence: '7', observedAt: { seconds: '1', nanos: 2 }, provenance: 'runtime_agent_owner',
      activity: null, emotion: null, posture: null, voiceTiming: null,
    };
    const event = {
      sequence: '8', observedAt: { seconds: '2', nanos: 3 }, provenance: 'runtime_agent_owner',
      kind: 'posture', payload: { actionFamily: 'idle', interruptMode: 'replace' },
    };
    let nextCount = 0;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSnapshot']) return snapshot;
        const body = (payload as { payload: Record<string, unknown> }).payload;
        if (!body.action) return { subscriptionId: 'embodiment-1' };
        if (body.action === 'next') {
          nextCount += 1;
          return nextCount === 1
            ? { subscriptionId: 'embodiment-1', completed: false, event }
            : { subscriptionId: 'embodiment-1', completed: true };
        }
        return { subscriptionId: 'embodiment-1', closed: true };
      },
      listen: () => () => {},
    };
    const embodiment = createNimiLocalAppStandardShellSurface().embodiment;
    const scope = {
      agentHandle: `agent_ref_${'A'.repeat(43)}`,
      conversationAnchorId: 'anchor-1',
    };
    await expect(embodiment.snapshot(scope)).resolves.toEqual(snapshot);
    const subscription = await embodiment.subscribe({ ...scope, afterSequence: '7' });
    const iterator = subscription.events[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual({ done: false, value: event });
    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
    expect(invocations.map(({ command }) => command)).toEqual([
      NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSnapshot'],
      NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
      NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
      NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
    ]);
    expect(() => embodiment.subscribe({ ...scope, afterSequence: '18446744073709551616' }))
      .toThrow(/afterSequence is invalid/u);
  });

  it('forwards only bounded opaque Memory pagination selectors', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return { outcome: 'ready', items: [], nextPageToken: null };
      },
      listen: () => () => {},
    };
    const inspect = createNimiLocalAppStandardShellSurface().agentConfigure.memory.inspect;

    await expect(inspect({ agentHandle: handle, limit: 2, pageToken: 'opaque-page-2' }))
      .resolves.toMatchObject({ outcome: 'ready' });
    await expect(inspect({ agentHandle: handle })).resolves.toMatchObject({ outcome: 'ready' });
    expect(invocations).toEqual([
      {
        command: 'nimi.shell.localApp.agentMemoryInspect',
        payload: { payload: { agentHandle: handle, limit: 2, pageToken: 'opaque-page-2' } },
      },
      {
        command: 'nimi.shell.localApp.agentMemoryInspect',
        payload: { payload: { agentHandle: handle, limit: 100, pageToken: '' } },
      },
    ]);
    expect(() => inspect({ agentHandle: handle, limit: 0 })).toThrow(/limit is invalid/u);
    expect(() => inspect({ agentHandle: handle, limit: 101 })).toThrow(/limit is invalid/u);
    expect(() => inspect({ agentHandle: handle, pageToken: ' bad ' })).toThrow(/pageToken is invalid/u);
    expect(() => inspect({ agentHandle: handle, pageToken: 'x'.repeat(1025) })).toThrow(/pageToken is invalid/u);
    expect(() => inspect({ agentHandle: handle, limit: 1, pageToken: '', ownerUserId: 'forbidden' } as never))
      .toThrow(/input fields/u);
    expect(invocations).toHaveLength(2);
  });

  it('forwards bounded slot seed and deleteSlot commands and omits retired text.generateCandidate', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigSeedFromAccountDefault']) {
          return { seededSlots: ['default'], missingSlots: ['fast'] };
        }
        return { outcome: 'deleted', revision: '4' };
      },
      listen: () => () => {},
    };
    const surface = createNimiLocalAppStandardShellSurface();
    expect(Object.hasOwn(surface.ai.text, 'generateCandidate')).toBe(false);
    await expect(surface.aiConfig.seedFromAccountDefault({
      slots: [
        { slotId: 'default', capabilityContracts: ['text.generate'], routePolicy: 'local-only' },
        { slotId: 'fast', capabilityContracts: ['text.generate'] },
      ],
    })).resolves.toEqual({ seededSlots: ['default'], missingSlots: ['fast'] });
    await expect(surface.aiConfig.deleteSlot({
      slotId: 'fast',
      expectedRevision: '3',
    })).resolves.toEqual({ outcome: 'deleted', revision: '4' });
    expect(invocations).toEqual([
      {
        command: 'nimi.shell.localApp.aiConfigSeedFromAccountDefault',
        payload: {
          slots: [
            { slotId: 'default', capabilityContracts: ['text.generate'], routePolicy: 'local-only' },
            { slotId: 'fast', capabilityContracts: ['text.generate'] },
          ],
        },
      },
      {
        command: 'nimi.shell.localApp.aiConfigDeleteSlot',
        payload: { slotId: 'fast', expectedRevision: '3' },
      },
    ]);
    expect(() => surface.aiConfig.deleteSlot({
      slotId: 'INVALID SLOT',
      expectedRevision: '3',
    })).toThrow();
    expect(invocations).toHaveLength(2);
  });

  it('projects exact WorldCore list/create commands without transport authority fields', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return command.endsWith('realmWorldCoreList')
          ? [{ id: 'world-1', visibility: 'private' }]
          : { id: 'world-2', visibility: 'private' };
      },
      listen: () => () => {},
    };
    const worldCore = createNimiLocalAppStandardShellSurface().realm.worldCore;
    await expect(worldCore.list({ take: 20, visibility: 'private' }))
      .resolves.toEqual([{ id: 'world-1', visibility: 'private' }]);
    await expect(worldCore.create({
      core: {},
      lorebookDeclaration: { identityBaseSetting: 'A test world.', rolePlacements: [], worldRules: [] },
      origin: { kind: 'manual' },
      visibility: 'private',
    })).resolves.toEqual({ id: 'world-2', visibility: 'private' });
    expect(invocations).toEqual([
      {
        command: 'nimi.shell.localApp.realmWorldCoreList',
        payload: { payload: { take: 20, visibility: 'private' } },
      },
      {
        command: 'nimi.shell.localApp.realmWorldCoreCreate',
        payload: { payload: {
          core: {},
          lorebookDeclaration: { identityBaseSetting: 'A test world.', rolePlacements: [], worldRules: [] },
          origin: { kind: 'manual' },
          visibility: 'private',
        } },
      },
    ]);
    expect(JSON.stringify(invocations)).not.toMatch(/methodId|realmBaseUrl|caller|authorization/u);
  });

  it('projects exact owner PersonaCharacter commands and rejects caller authority fields', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const profileInput = {
      profileSchemaVersion: 'realm.character-profile-core/v1',
      identity: { name: 'Persona', summary: 'line one\nline two' },
      presentation: { displayName: 'Persona' },
      narrative: { summary: 'Narrative' },
      interactionProfile: { interactionModes: [] },
      assets: {
        resourceRefs: [], intents: [],
        externalRefs: [{ refId: 'avatar', kind: 'image', uri: 'https://cdn.example/avatar.png?size=large' }],
      },
      authoring: {
        source: 'test',
        extensions: {
          'works.nimi.role-setting': {
            extensionSchemaVersion: 'role-setting/v1', namespace: 'works.nimi.role-setting', productSemantic: true,
            fields: { endpoint: 'story-chapter', route: 'east-road' },
          },
        },
      },
    };
    const lorebookDeclaration = {
      identity: 'Owner PersonaCharacter acceptance',
      behavior: ['Stay practical.'],
      speaking: ['Speak clearly.'],
      immutableBoundaries: ['Do not invent source facts.'],
      relationshipPostures: [],
    };
    const persona = {
      id: 'persona-1', worldId: 'world-1', schemaVersion: 'realm.persona-character-core/v1',
      contentHash: 'a'.repeat(64), contentRevision: 1, sourceHash: 'b'.repeat(64), visibility: 'private',
      origin: { kind: 'manual' },
      lorebookDeclaration,
      profile: {
        ...profileInput,
        profileHash: 'c'.repeat(64),
        profileCoverage: {
          manifestSchemaVersion: 'realm.character-profile-coverage/v1',
          requiredSections: [], optionalSections: [], requiredRefs: [], optionalRefs: [], diagnostics: [],
          aggregateStatus: 'complete', profileCoverageHash: 'd'.repeat(64),
        },
      },
      validity: { status: 'valid', issues: [] }, materializationReadiness: { status: 'ready', blockers: [] },
      createdAt: '2026-08-21T00:00:00.000Z', updatedAt: '2026-08-21T00:00:00.000Z',
    };
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return command.endsWith('ListOwned') ? [persona] : persona;
      },
      listen: () => () => {},
    };
    const owner = createNimiLocalAppStandardShellSurface().realm.personaCharacter;
    await expect(owner.listOwned({ worldId: 'world-1', visibility: 'private', afterId: 'persona-0', take: 50 })).resolves.toEqual([persona]);
    await expect(owner.getOwned('persona-1')).resolves.toEqual(persona);
    await expect(owner.create({ worldId: 'world-1', visibility: 'private', origin: { kind: 'manual' }, lorebookDeclaration, profile: profileInput })).resolves.toEqual(persona);
    await expect(owner.replace({ personaCharacterId: 'persona-1', baseContentHash: 'a'.repeat(64), baseContentRevision: persona.contentRevision, worldId: 'world-1', visibility: 'private', origin: { kind: 'manual' }, lorebookDeclaration, profile: profileInput })).resolves.toEqual(persona);
    expect(() => owner.listOwned({ scope: 'owned' } as never)).toThrow();
    expect(() => owner.create({ worldId: 'world-1', visibility: 'private', origin: { kind: 'manual' }, lorebookDeclaration, profile: profileInput, ownerAccountId: 'acct-1' } as never)).toThrow();
    await expect(owner.create({ worldId: 'world-1', visibility: 'private', origin: { kind: 'forge' }, lorebookDeclaration, profile: { token: 'product-token' } } as never)).resolves.toEqual(persona);
    expect(JSON.stringify(invocations)).not.toMatch(/ownerAccountId|methodId|realmBaseUrl|authorization/u);

    expect(invocations[0]).toEqual({
      command: 'nimi.shell.localApp.realmPersonaCharacterListOwned',
      payload: { payload: { worldId: 'world-1', visibility: 'private', afterId: 'persona-0', take: 50 } },
    });
  });

  it('sends turn interrupt with only the opaque handle and conversation anchor', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return { turnId: 'agent-turn-1' };
      },
      listen: () => () => {},
    };
    await expect(createNimiLocalAppStandardShellSurface().conversation.interruptTurn({
      agentHandle: 'lash_owner_issued',
      conversationAnchorId: 'anchor-1',
    })).resolves.toEqual({ turnId: 'agent-turn-1' });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.conversationInterruptTurn',
      payload: { payload: { agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1' } },
    }]);
    await createNimiLocalAppStandardShellSurface().conversation.interruptTurn({
      agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1', expectedTurnId: 'agent-turn-1',
    });
    expect(invocations[1]).toEqual({
      command: 'nimi.shell.localApp.conversationInterruptTurn',
      payload: { payload: { agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1', expectedTurnId: 'agent-turn-1' } },
    });

  });

  it('cancels an in-flight conversation transcription with the same host command', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    let resolveTranscription: ((value: unknown) => void) | undefined;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if ((payload as { payload?: { action?: string } })?.payload?.action === 'cancel') {
          return { canceled: true };
        }
        return new Promise((resolve) => { resolveTranscription = resolve; });
      },
      listen: () => () => {},
    };
    const controller = new AbortController();
    const transcription = createNimiLocalAppStandardShellSurface().conversation.transcribeVoice({
      agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1', requestId: 'voice-request-1',
      mimeType: 'audio/webm', audioBytes: new Uint8Array([1, 2, 3]),
    }, { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(transcription).rejects.toMatchObject({ name: 'AbortError' });
    resolveTranscription?.({ text: 'late transcript' });
    expect(invocations).toEqual([
      {
        command: 'nimi.shell.localApp.conversationVoiceTranscribe',
        payload: { payload: {
          agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1', requestId: 'voice-request-1',
          mimeType: 'audio/webm', audioBytes: new Uint8Array([1, 2, 3]),
        } },
      },
      {
        command: 'nimi.shell.localApp.conversationVoiceTranscribe',
        payload: { payload: { action: 'cancel', requestId: 'voice-request-1' } },
      },
    ]);
  });

  it('renders committed conversation voice with only handle and committed message selectors', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return {
          voice: {
            voiceId: 'voice-1', turnId: 'turn-1', messageId: 'message-1', state: 'ready',
            artifactId: 'artifact-voice-1', reasonCode: null, message: null,
          },
        };
      },
      listen: () => () => {},
    };
    await expect(createNimiLocalAppStandardShellSurface().conversation.renderVoice({
      agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1',
      messageId: 'message-1', requestId: 'voice-render-request-1',
    })).resolves.toEqual({
      voice: {
        voiceId: 'voice-1', turnId: 'turn-1', messageId: 'message-1', state: 'ready',
        artifactId: 'artifact-voice-1', reasonCode: null, message: null,
      },
    });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.conversationVoiceRender',
      payload: { payload: {
        agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1',
        messageId: 'message-1', requestId: 'voice-render-request-1',
      } },
    }]);
  });

  it('projects conversation events through a cancellable bounded async subscription', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    let eventHandler: ((event: { payload: unknown }) => void) | undefined;
    let unlistenCount = 0;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if ((payload as { payload?: { action?: string } })?.payload?.action === 'cancel') {
          return { subscriptionId: 'conversation-1', closed: true };
        }
        return { subscriptionId: 'conversation-1', eventName: 'local-app-conversation.conversation-1' };
      },
      listen: (_eventName: string, handler: (event: { payload: unknown }) => void) => {
        eventHandler = handler;
        return () => { unlistenCount += 1; };
      },
    };
    const subscription = await createNimiLocalAppStandardShellSurface().conversation.subscribe({
      agentHandle: 'lash_owner_issued',
      conversationAnchorId: 'anchor-1',
    });
    const iterator = subscription.events[Symbol.asyncIterator]();
    const next = iterator.next();
    eventHandler?.({
      payload: {
        subscriptionId: 'conversation-1',
        eventType: 'next',
        event: {
          type: 'message-committed',
          conversationAnchorId: 'anchor-1',
          sequence: '1',
          turnId: 'agent-turn-1',
          message: {
            messageId: 'message-1',
            partial:false, quote:null,
            turnId: 'agent-turn-1',
            role: 'assistant',
            parts: [{ kind: 'text', text: '  hello\n' }],
          },
        },
      },
    });
    await expect(next).resolves.toMatchObject({ done: false, value: { sequence: '1', message: { parts: [{ kind: 'text', text: '  hello\n' }] } } });
    await subscription.cancel();
    await subscription.cancel();
    expect(unlistenCount).toBe(1);
    expect(invocations).toEqual([
      {
        command: 'nimi.shell.localApp.conversationSubscribe',
        payload: { payload: { agentHandle: 'lash_owner_issued', conversationAnchorId: 'anchor-1' } },
      },
      {
        command: 'nimi.shell.localApp.conversationSubscribe',
        payload: { payload: { action: 'cancel', subscriptionId: 'conversation-1' } },
      },
    ]);
  });

  it('sends one exact content-part conversation turn and rejects legacy attachment residue', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        return { turnId: 'agent-turn-1' };
      },
      listen: () => () => {},
    };
    const conversation = createNimiLocalAppStandardShellSurface().conversation;
    await expect(conversation.send({
      agentHandle: 'lash_owner_issued',
      conversationAnchorId: 'anchor-1',
      requestId: 'request-1',
      parts: [{ kind: 'text', text: 'hello' }],
    })).resolves.toEqual({ turnId: 'agent-turn-1' });
    expect(invocations).toEqual([{
      command: 'nimi.shell.localApp.conversationSendTurn',
      payload: {
        payload: {
          agentHandle: 'lash_owner_issued',
          conversationAnchorId: 'anchor-1',
          requestId: 'request-1',
          parts: [{ kind: 'text', text: 'hello' }],
        },
      },
    }]);
    expect(() => conversation.send({
      agentHandle: 'lash_owner_issued',
      conversationAnchorId: 'anchor-1',
      requestId: 'request-1',
      parts: [{ kind: 'text', text: 'hello' }],
      attachments: [{ artifactId: 'artifact_01J' }],
    } as never)).toThrow(/input fields must be exactly/u);
    expect(() => conversation.send({
      agentHandle: 'lash_owner_issued',
      conversationAnchorId: 'anchor-1',
      requestId: 'request-1',
      parts: [{ kind: 'text', text: '' }],
    })).toThrow(/text is invalid/u);
    expect(invocations).toHaveLength(1);
  });

  it('carries bounded app-private storage documents without exposing a path or root', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command.endsWith('removeJson')) return { removed: false };
        return { value: { token: 'app-content' }, sizeBytes: 23 };
      },
      listen: () => () => {},
    };
    const storage = createNimiLocalAppStandardShellSurface().storage;
    await expect(storage.writeJson('agent-chat/state.json', { token: 'app-content' })).resolves.toEqual({
      value: { token: 'app-content' },
      sizeBytes: 23,
    });
    await expect(storage.removeJson('agent-chat/state.json')).resolves.toEqual({ removed: false });
    expect(invocations).toEqual([
      {
        command: 'nimi.shell.storage.writeJson',
        payload: { payload: { relativePath: 'agent-chat/state.json', value: { token: 'app-content' } } },
      },
      {
        command: 'nimi.shell.storage.removeJson',
        payload: { payload: { relativePath: 'agent-chat/state.json' } },
      },
    ]);
    expect(() => storage.readJson('../escape.json')).toThrow(/relativePath is invalid/u);
  });

  it('closes a native asset stream while its next chunk is still pending', async () => {
    let rejectRead: ((error: Error) => void) | undefined; let closed = 0;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string) => {
        if (command.endsWith('assetReadOpen')) return { streamId: 'pending-read',
          asset: { relativePath: 'media/audio.wav', mediaType: 'audio/wav', sizeBytes: 4, sha256: `sha256:${'a'.repeat(64)}`,
            createdAt: '2026-09-22T00:00:00Z', updatedAt: '2026-09-22T00:00:00Z' }, range: { offset: 0, length: 4, totalSize: 4 } };
        if (command.endsWith('assetReadNext')) return new Promise((_, reject) => { rejectRead = reject; markStarted?.(); });
        if (command.endsWith('assetReadClose')) { closed++; rejectRead?.(new Error('stream closed')); return { closed: true }; }
        throw new Error(`unexpected command: ${command}`);
      }, listen: () => () => {},
    };
    const read = await createNimiLocalAppStandardShellSurface().storage.assets.read({ relativePath: 'media/audio.wav' });
    const iterator = read.body[Symbol.asyncIterator](); const next = iterator.next();
    const rejected = expect(next).rejects.toThrow('stream closed');
    await started; await iterator.return?.(); await rejected; expect(closed).toBe(1);
  });

  it('streams managed asset writes and reads with bounded chunks and cancellation', async () => {
    const invocations: Array<{ command: string; payload: unknown }> = [];
    const asset = {
      relativePath: 'media/generated.png', mediaType: 'image/png', sizeBytes: 1_048_579,
      sha256: `sha256:${'a'.repeat(64)}`,
      createdAt: '2026-08-09T00:00:00Z', updatedAt: '2026-08-09T00:00:00Z',
    };
    let readNext = 0;
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string, payload: unknown) => {
        invocations.push({ command, payload });
        if (command.endsWith('assetWriteOpen')) return { streamId: 'write-1' };
        if (command.endsWith('assetWriteChunk')) return { accepted: true };
        if (command.endsWith('assetWriteCommit')) return asset;
        if (command.endsWith('assetWriteAbort')) return { aborted: true };
        if (command.endsWith('assetStat')) return asset;
        if (command.endsWith('assetReveal')) return { revealed: true };
        if (command.endsWith('assetList')) return { assets: [asset], nextCursor: '' };
        if (command.endsWith('assetReadOpen')) return {
          streamId: 'read-1', asset: { ...asset, sizeBytes: 4 }, range: { offset: 0, length: 4, totalSize: 4 },
        };
        if (command.endsWith('assetReadNext')) {
          readNext += 1;
          return readNext === 1
            ? { completed: false, bodyChunk: Uint8Array.from([1, 2]) }
            : { completed: false, bodyChunk: Uint8Array.from([3, 4]) };
        }
        if (command.endsWith('assetReadClose')) return { closed: true };
        throw new Error(`unexpected command: ${command}`);
      },
      listen: () => () => {},
    };
    const assets = createNimiLocalAppStandardShellSurface().storage.assets;
    const body = new Uint8Array(1_048_579);
    await expect(assets.write({ relativePath: asset.relativePath, mediaType: 'image/png', body })).resolves.toEqual(asset);
    const chunkCalls = invocations.filter(({ command }) => command.endsWith('assetWriteChunk'));
    expect(chunkCalls.map(({ payload }) => (
      payload as { payload: { bodyChunk: Uint8Array } }
    ).payload.bodyChunk.byteLength)).toEqual([1_048_576, 3]);

    const read = await assets.read({ relativePath: asset.relativePath });
    for await (const chunk of read.body) {
      expect(chunk).toEqual(Uint8Array.from([1, 2]));
      break;
    }
    expect(invocations.some(({ command }) => command.endsWith('assetReadClose'))).toBe(true);
    const beforeRead = readNext;
    const beforeClose = invocations.filter(({ command }) => command.endsWith('assetReadClose')).length;
    const unopened = await assets.read({ relativePath: asset.relativePath });
    const unopenedIterator = unopened.body[Symbol.asyncIterator]();
    await unopenedIterator.return?.(); await unopenedIterator.return?.();
    expect(readNext).toBe(beforeRead);
    expect(invocations.filter(({ command }) => command.endsWith('assetReadClose')).length).toBe(beforeClose + 1);
    expect(() => unopened.body[Symbol.asyncIterator]()).toThrow(/already consumed/);
    const unicodePath = '媒体/é.wav';
    const maximumPath = `${'a'.repeat(255)}/${'b'.repeat(255)}/${'c'.repeat(255)}/${'d'.repeat(254)}/e`;
    await expect(assets.stat(unicodePath)).resolves.toEqual(asset);
    await expect(assets.stat(maximumPath)).resolves.toEqual(asset);
    await expect(assets.reveal(unicodePath)).resolves.toEqual({ revealed: true });
    await expect(assets.list({ prefix: '媒体/', pageSize: 500 })).resolves.toEqual({ assets: [asset], nextCursor: '' });
    expect(() => assets.stat('媒体/e\u0301.wav')).toThrow(/relativePath is invalid/u);
    expect(() => assets.stat(`${maximumPath}x`)).toThrow(/relativePath is invalid/u);
    expect(() => assets.list({ prefix: '媒体/', pageSize: 501 })).toThrow(/page is invalid/u);
    const visibleKeys = invocations.flatMap(({ payload }) => {
      const outer = payload && typeof payload === 'object' ? Object.keys(payload) : [];
      const nested = (payload as { payload?: unknown })?.payload;
      return [...outer, ...(nested && typeof nested === 'object' ? Object.keys(nested) : [])];
    });
    expect(visibleKeys.join('|')).not.toMatch(/account|subject|endpoint|proof|base64/iu);
  });

  it('aborts failed asset writes and returns only an opaque revocable playback URL', async () => {
    const invocations: string[] = [];
    const handle = 'A'.repeat(43);
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
      invoke: async (command: string) => {
        invocations.push(command);
        if (command.endsWith('assetWriteOpen')) return { streamId: 'write-2' };
        if (command.endsWith('assetWriteChunk')) throw new Error('stream canceled');
        if (command.endsWith('assetWriteAbort')) return { aborted: true };
        if (command.endsWith('assetMediaOpen')) return { handle, url: `nimi-app-asset://media/${handle}` };
        if (command.endsWith('assetMediaRevoke')) return { revoked: true };
        throw new Error(`unexpected command: ${command}`);
      },
      listen: () => () => {},
    };
    const assets = createNimiLocalAppStandardShellSurface().storage.assets;
    await expect(assets.write({ relativePath: 'media/fail.png', body: Uint8Array.from([1]) })).rejects.toThrow('stream canceled');
    expect(invocations.slice(0, 3)).toEqual([
      'nimi.shell.storage.assetWriteOpen',
      'nimi.shell.storage.assetWriteChunk',
      'nimi.shell.storage.assetWriteAbort',
    ]);

    const media = await openNimiLocalAppAssetMediaUrl('media/generated.png');
    expect(media.url).toBe(`nimi-app-asset://media/${handle}`);
    expect(media.url).not.toContain('nimi-shell-file');
    await media.revoke();
    await media.revoke();
    expect(invocations.filter((command) => command.endsWith('assetMediaRevoke'))).toHaveLength(1);
  });
});


// Exercise the actual public SDK -> renderer bridge -> Electron command gates.
// Only native binding responses are fixtures; the real Host decoder also runs. No Runtime/provider executes.
const retainedJobSpecs: readonly NimiLocalAppScenarioJobSpec[] = [
  { type: 'vision-locate', imageArtifactId: 'owned-image', query: 'red ceramic mug', geometry: 'box' },
  { type: 'image-generate', prompt: 'a mug', negativePrompt: '', size: '', aspectRatio: '', quality: '', style: '', inputs: [] },
  { type: 'image-face-swap', referenceImageArtifactId: 'reference', targetImageArtifactId: 'target' },
  { type: 'video-face-swap', referenceImageArtifactId: 'reference', targetVideoArtifactId: 'target', noFacePolicy: 'fail' },
  { type: 'video-generate', prompt: 'a scene', negativePrompt: '', mode: 't2v', inputs: [], options: { resolution: '', ratio: '' } },
  { type: 'speech-synthesize', text: 'hello', language: 'en', audioFormat: 'wav', emotion: '', voiceRef: { type: 'preset', id: 'voice' }, timingMode: 'none', voiceRenderHints: null },
  { type: 'speech-transcribe', mimeType: 'audio/wav', language: 'en', prompt: '', responseFormat: '', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio' } }] },
  { type: 'text-annotate', language: 'en', texts: ['hello'] },
  { type: 'audio-separate', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio' } }] },
  { type: 'voice-create', creationSource: 'text-description', instructionText: 'a clear voice', previewText: 'hello', language: 'en', preferredName: '' },
  { type: 'music-generate', prompt: 'a song', lyrics: '' },
  { type: 'music-transcribe', sourceAudio: { artifactId: 'owned-audio' }, requestedFormats: ['midi'], requestedParts: ['note-events'] },
  { type: 'audio-voice-convert', sourceVocal: { artifactId: 'owned-audio' }, sourceKind: 'singing', targetVoice: { kind: 'preset', presetVoiceId: 'voice' } },
  { type: 'world-generate', prompt: 'a forest', displayName: '' },
];

it.each(retainedJobSpecs)('carries the original bounded action ID through both gates for $type', async spec => {
  const calls: unknown[] = [];
  const job = { jobId: 'original-job', scenarioType: spec.type, status: 'submitted', submissionOutcome: 'not-dispatched',
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 0, reasonCode: 'action-executed', reasonDetail: '',
    artifacts: [], traceId: 'original-trace', createdAt: null, updatedAt: null };
  const host = fixtureNativeJobHost((method, input) => { expect(method).toBe('localAppScenarioJobSubmit'); calls.push(input); return { job }; });
  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: (command: string, input: { payload: Record<string, unknown> }) => dispatchElectronLocalAppCommand({ host, command, payload: input.payload }),
  };
  const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
  const clientSubmissionId = 'A'.repeat(126) + '_9';
  await expect(client.ai.scenarioJobs.submit(spec, { clientSubmissionId })).resolves.toMatchObject({ job: { jobId: 'original-job' } });
  expect(calls).toEqual([{ spec, clientSubmissionId }]);
});

it('keeps illegal identities, non-Job modes and malformed specs outside the protected Host', async () => {
  let hostCalls = 0, invokes = 0;
  const host = { async scenarioJobSubmit() { hostCalls++; throw new Error('invalid input reached Host'); } } as unknown as NonNullable<Parameters<typeof dispatchElectronLocalAppCommand>[0]['host']>;
  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: (command: string, input: { payload: Record<string, unknown> }) => { invokes++; return dispatchElectronLocalAppCommand({ host, command, payload: input.payload }); },
  };
  const surface = createNimiLocalAppStandardShellSurface().ai;
  for (const clientSubmissionId of ['', 'a/b', 'contains space', 'A'.repeat(129), '动作', 42]) {
    expect(() => submitNimiLocalAppScenarioJob(retainedJobSpecs[0]!, { clientSubmissionId: clientSubmissionId as string })).toThrow('bounded Job action id');
  }
  expect(invokes).toBe(0);
  const rejectedSpecs = [
    { type: 'text-generate', input: 'hello' },
    { type: 'text-embed', inputs: ['hello'] },
    { type: 'text-decide' },
    { type: 'text-turn-stream' },
    { type: 'realtime-session' },
    { ...retainedJobSpecs[0], geometry: 'unknown' },
    { ...retainedJobSpecs[0], extra: true },
  ];
  for (const spec of rejectedSpecs) {
    await expect(Promise.resolve().then(() => surface.scenarioJobs.submit(spec as NimiLocalAppScenarioJobSpec, { clientSubmissionId: 'valid-action' }))).rejects.toBeDefined();
  }
  expect(hostCalls).toBe(0);
});


function fixtureNativeJobHost(response: (method: string, input: unknown) => unknown) {
  // Implement every required binding method as a local callback. Unexpected
  // calls fail locally, so this fixture cannot open a real native session.
  const binding = new Proxy({}, { get: (_target, method) => async (input: unknown) => ({ status: 'ok', value: response(String(method), input) }) });
  return createNimiElectronLocalAppHostForBinding(binding as Parameters<typeof createNimiElectronLocalAppHostForBinding>[0]);
}

function nativeLocateJob(overrides: Record<string, unknown> = {}) {
  return { jobId: 'original-job', scenarioType: 'vision-locate', status: 'running', submissionOutcome: 'accepted',
    progressPercent: 0, progressCurrentStep: 0, progressTotalSteps: 1, reasonCode: 'action-executed', reasonDetail: '',
    artifacts: [], traceId: 'original-trace', createdAt: null, updatedAt: null, ...overrides };
}

function nativeJobGet(job: ReturnType<typeof nativeLocateJob>, outer: Record<string, unknown> = {}) {
  return { job,
    ...(job.status === 'completed' ? { visionLocate: { imageArtifactId: 'owned-image', width: 20, height: 10, locations: [] } } : {}), ...outer };
}

function wireNativeResponse(response: () => unknown) {
  const calls: string[] = [];
  const host = fixtureNativeJobHost((method) => {
    calls.push(method);
    expect(['localAppScenarioJobGet', 'localAppScenarioJobCancel']).toContain(method);
    return response();
  });
  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: (command: string, input: { payload: Record<string, unknown> }) => dispatchElectronLocalAppCommand({ host, command, payload: input.payload }),
  };
  const surface = createNimiLocalAppStandardShellSurface();
  return { calls, surface, client: createNimiClient({ localApp: { standardShell: surface } }) };
}

it('preserves native Job facts through Host decoder, command, renderer and SDK for valid status combinations', async () => {
  const cases = [
    { status: 'submitted', submissionOutcome: 'not-dispatched' },
    { status: 'queued', submissionOutcome: 'not-dispatched' },
    { status: 'running', submissionOutcome: 'unknown' },
    { status: 'running', submissionOutcome: 'accepted' },
    { status: 'completed', submissionOutcome: 'accepted' },
    { status: 'failed', submissionOutcome: 'not-dispatched' },
    { status: 'failed', submissionOutcome: 'unknown' },
    { status: 'failed', submissionOutcome: 'rejected' },
    { status: 'timeout', submissionOutcome: 'unknown' },
    { status: 'timeout', submissionOutcome: 'accepted', reasonCode: 'ai-provider-task-expired' },
    { status: 'canceled', submissionOutcome: 'not-dispatched', stopOutcome: 'not-dispatched' },
    { status: 'canceled', submissionOutcome: 'unknown', stopOutcome: 'unconfirmed' },
    { status: 'canceled', submissionOutcome: 'accepted', stopOutcome: 'confirmed', reasonCode: 'ai-provider-task-canceled' },
    { status: 'canceled', submissionOutcome: 'accepted', stopOutcome: 'unconfirmed' },
    { status: 'canceled', submissionOutcome: 'rejected', stopOutcome: 'confirmed' },
  ];
  for (const facts of cases) {
    const job = nativeLocateJob(facts);
    const { client, calls } = wireNativeResponse(() => nativeJobGet(job));
    const result = await client.ai.scenarioJobs.get(job.jobId);
    expect(result.job).toMatchObject(facts);
    if (facts.status === 'completed') expect(result.visionLocate?.locations).toEqual([]);
    expect(calls).toEqual(['localAppScenarioJobGet']);
  }
  const job = nativeLocateJob({ status: 'canceled', submissionOutcome: 'accepted', stopOutcome: 'unconfirmed' });
  const { client } = wireNativeResponse(() => ({ job }));
  await expect(client.ai.scenarioJobs.cancel(job.jobId, 'user cancel')).resolves.toMatchObject({ job: { stopOutcome: 'unconfirmed' } });
});

it('preserves a response-local observation issue without changing Job status, and clears it when absent', async () => {
  const job = nativeLocateJob({ submissionOutcome: 'unknown' });
  const issue = { reasonCode: 'ai-provider-unavailable', observedAt: { seconds: '1', nanos: 0 } };
  let response: unknown = nativeJobGet(job, { observationIssue: issue });
  const { client } = wireNativeResponse(() => response);
  await expect(client.ai.scenarioJobs.get(job.jobId)).resolves.toMatchObject({ job: { status: 'running', submissionOutcome: 'unknown' }, observationIssue: issue });
  response = nativeJobGet(job);
  expect((await client.ai.scenarioJobs.get(job.jobId)).observationIssue).toBeUndefined();
});

it('rejects illegal Job facts and observation shapes independently at Host decoder and renderer', async () => {
  const invalidFacts = [
    { submissionOutcome: 'unsupported' }, { submissionOutcome: null }, { submissionOutcome: 3 },
    { stopOutcome: 'unsupported' }, { stopOutcome: null }, { stopOutcome: 1 },
    { status: 'submitted', submissionOutcome: 'accepted' }, { status: 'queued', submissionOutcome: 'unknown' },
    { status: 'running', submissionOutcome: 'not-dispatched' }, { status: 'completed', submissionOutcome: 'unknown' },
    { status: 'timeout', submissionOutcome: 'rejected' }, { stopOutcome: 'confirmed' },
    { status: 'canceled', submissionOutcome: 'not-dispatched', stopOutcome: 'confirmed' },
    { status: 'canceled', submissionOutcome: 'unknown', stopOutcome: 'confirmed' },
    { status: 'canceled', submissionOutcome: 'accepted' },
    { status: 'canceled', submissionOutcome: 'rejected', stopOutcome: 'not-dispatched' },
    { status: 'canceled', stopOutcome: 'unconfirmed', reasonCode: 'ai-provider-task-canceled' },
    { status: 'timeout', submissionOutcome: 'unknown', reasonCode: 'ai-provider-task-expired' },
    { unexpected: true }, { recoveryExpiresAt: { seconds: '1', nanos: 0 } },
    { status: 'completed', submissionOutcome: 'accepted', recoveryExpiresAt: { seconds: '1', nanos: 0 } },
  ];
  const invalidIssues = [null, {}, { reasonCode: '', observedAt: { seconds: '1', nanos: 0 } },
    { reasonCode: 'not-a-runtime-reason', observedAt: { seconds: '1', nanos: 0 } },
    { reasonCode: 'REASON_CODE_UNSPECIFIED', observedAt: { seconds: '1', nanos: 0 } },
    { reasonCode: 'ai-provider-unavailable', observedAt: null },
    { reasonCode: 'ai-provider-unavailable', observedAt: { seconds: '1', nanos: 1_000_000_000 } },
    { reasonCode: 'ai-provider-unavailable', observedAt: { seconds: '1', nanos: 0 }, unexpected: true }];
  const responses = [
    ...invalidFacts.map(facts => nativeJobGet(nativeLocateJob(facts))),
    ...invalidIssues.map(observationIssue => nativeJobGet(nativeLocateJob(), { observationIssue })),
    nativeJobGet(nativeLocateJob(), { unexpected: true }),
  ];
  for (const response of responses) {
    const { surface } = wireNativeResponse(() => response);
    await expect(surface.ai.scenarioJobs.get('original-job')).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = { invoke: async () => ({ ...response, asset: null, voiceReference: null }) };
    await expect(surface.ai.scenarioJobs.get('original-job')).rejects.toMatchObject({ reasonCode: 'renderer-standard-shell-result-invalid' });
  }
});


it('preserves owner-reported retained voice-create expiry without adding it to other voice results', async () => {
  const recoveryExpiresAt = { seconds: '1791705600', nanos: 0 };
  const asset = { voiceAssetId: 'retained-provider-voice', creationSource: 'text-description', status: 'active',
    createdAt: null, updatedAt: null, expiresAt: { seconds: '1791792000', nanos: 0 } };
  const job = { ...nativeLocateJob({ scenarioType: 'voice-create', status: 'completed', submissionOutcome: 'accepted' }), recoveryExpiresAt };
  let response: unknown = { job, voiceCreate: { asset, voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId } } };
  const { client, surface } = wireNativeResponse(() => response);
  const result = await client.ai.scenarioJobs.get(job.jobId);
  expect(result.job.recoveryExpiresAt).toEqual(recoveryExpiresAt);
  expect(result.asset?.expiresAt).toEqual(asset.expiresAt);
  expect(result.voiceReference?.voiceAssetId).toBe(asset.voiceAssetId);
  const { recoveryExpiresAt: _expiry, ...withoutRetention } = job;
  response = { job: withoutRetention, voiceCreate: { asset, voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId } } };
  expect((await client.ai.scenarioJobs.get(job.jobId)).job.recoveryExpiresAt).toBeUndefined();
  for (const invalid of [
    { ...job, status: 'running' },
    { ...job, recoveryExpiresAt: { seconds: '1791705600', nanos: -1 } },
  ]) {
    response = { job: invalid, voiceCreate: { asset, voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId } } };
    await expect(surface.ai.scenarioJobs.get(job.jobId)).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  }
});

it('preserves uncertain restart outcomes through the real Host decoder without turning them into resubmit permission', async () => {
  for (const [submissionOutcome, resubmitDisposition] of [['unknown', 'outcome-uncertain'], ['not-dispatched', 'caller-may-resubmit']]) {
    const interruption = { cause: 'runtime-restart', resubmitDisposition };
    const job = nativeLocateJob({ status: 'failed', submissionOutcome, reasonCode: 'ai-execution-interrupted', interruption });
    const { client, calls } = wireNativeResponse(() => nativeJobGet(job));
    await expect(client.ai.scenarioJobs.get(job.jobId)).resolves.toMatchObject({ job: { status: 'failed', submissionOutcome, interruption } });
    expect(calls).toEqual(['localAppScenarioJobGet']);
  }
  const valid = { cause: 'runtime-restart', resubmitDisposition: 'outcome-uncertain' };
  for (const invalid of [
    { interruption: { ...valid, resubmitDisposition: 'retry-now' } },
    { interruption: { ...valid, cause: 'connection-lost' } },
    { interruption: { ...valid, extra: true } },
    { interruption: null }, { interruption: undefined },
    { interruption: valid, status: 'running' },
    { interruption: valid, reasonCode: 'ai-provider-internal' },
  ]) {
    const response = nativeJobGet(nativeLocateJob({ status: 'failed', submissionOutcome: 'unknown', reasonCode: 'ai-execution-interrupted', ...invalid }));
    const { surface } = wireNativeResponse(() => response);
    await expect(surface.ai.scenarioJobs.get('original-job')).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = { invoke: async () => ({ ...response, asset: null, voiceReference: null }) };
    await expect(surface.ai.scenarioJobs.get('original-job')).rejects.toMatchObject({ reasonCode: 'renderer-standard-shell-result-invalid' });
  }
});

it('passes NimiError.diagnostic cleanly through Electron host, IPC bridge, and renderer bridge with secret scrubbing', async () => {
  const diagnostic = {
    layer: 'upstream_or_engine' as const,
    dialect: 'openai.images',
    field: 'inputs[0]',
    upstreamStatus: 422,
    upstreamCode: 'invalid_image_input',
    upstreamMessage: 'Rejected bearer sk-secret-token-value-1234567890 on input 0',
    retryable: false,
  };
  const binding = new Proxy({}, {
    get: (_target, method) => {
      if (method === 'localAppObserveSessionEnd') {
        return () => ({ wait: () => new Promise<never>(() => {}), close() {} });
      }
      return async () => {
        if (method === 'localAppSessionStatus') {
          return {
            status: 'ok',
            value: {
              state: 'ready',
              reasonCode: 'action-executed',
              retryable: false,
              features: { modelSettings: true, localAgents: false, agentManagement: false },
              currentUser: {
                state: 'ready',
                value: { handle: 'tester', displayName: 'Tester', avatarUrl: null },
                reasonCode: 'action-executed',
                retryable: false,
              },
            },
          };
        }
        return {
          status: 'error',
          reasonCode: 'ai-media-spec-invalid',
          retryable: false,
          diagnostic,
        };
      };
    },
  });
  const localAppHost = createNimiElectronLocalAppHostForBinding(
    binding as Parameters<typeof createNimiElectronLocalAppHostForBinding>[0],
  );
  const ipcMain = new FakeIpcMain();
  registerNimiElectronRuntimeBridge({
    appId: 'nimi.thirdparty.fixture',
    runtimeEndpoint: 'local-app-protected-carrier-only',
    allowedOrigins: ['http://localhost:1430'],
    ipcMain,
    createGrpcClient: () => { throw new Error('ordinary gRPC must not be constructed'); },
    standardShellHost: {
      capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
      localAppHost,
    },
  });

  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: (command: string, payload: unknown) => invokeBridge(ipcMain, createInvokeEvent().event, { command, payload }),
    listen: () => () => {},
  };

  const surface = createNimiLocalAppStandardShellSurface();
  let caught: unknown;
  try {
    await surface.ai.scenarioJobs.submit({
      type: 'image-generate',
      prompt: 'compose portrait',
      negativePrompt: '',
      size: '',
      aspectRatio: '',
      quality: '',
      style: '',
      inputs: [{ role: 'reference', mediaKind: 'image', ref: { artifactId: 'ref-1' } }],
    });
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeDefined();
  const nimiError = toShellBridgeNimiError(caught, {
    fallbackReasonCode: RuntimeReasonCode.AI_PROVIDER_INTERNAL,
    fallbackMessage: 'fallback',
    source: 'runtime',
  });
  expect(nimiError.diagnostic).toEqual({
    layer: 'upstream_or_engine',
    dialect: 'openai.images',
    field: 'inputs[0]',
    upstreamStatus: 422,
    upstreamCode: 'invalid_image_input',
    upstreamMessage: 'Rejected Bearer [REDACTED] on input 0',
    retryable: false,
  });
  expect(nimiError.diagnostic?.upstreamMessage).not.toContain('sk-secret-token-value');
});

it('enforces rerank result count for multimodal imageArtifactIds at the renderer bridge boundary', async () => {
  let results: Array<{ index: number; relevanceScore: number }> = [
    { index: 1, relevanceScore: 0.9 },
    { index: 0, relevanceScore: 0.4 },
  ];
  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: async () => ({
      output: { type: 'text-rerank', results },
      traceId: 'trace-rerank-images',
    }),
  };
  const surface = createNimiLocalAppStandardShellSurface();
  const spec = { type: 'text-rerank' as const, query: 'find cat', imageArtifactIds: ['art-1', 'art-2'] };
  await expect(surface.ai.scenario.execute(spec)).resolves.toEqual({
    output: { type: 'text-rerank', results },
    traceId: 'trace-rerank-images',
  });
  results = [{ index: 0, relevanceScore: 0.9 }];
  await expect(surface.ai.scenario.execute(spec)).rejects.toMatchObject({
    reasonCode: 'renderer-standard-shell-result-invalid',
    source: 'renderer',
  });
});

it('carries an exact Persona check, private upload, permission and viewer detail across the protected Electron bridge', async () => {
  const version = { personaCharacterId: 'persona-1', baseContentHash: 'a'.repeat(64), baseContentRevision: 3 };
  const target = { ...version, resourceId: 'voice-1', role: 'voiceSample' as const };
  const sha256 = 'sha256:' + 'f'.repeat(64);
  const receipt = { resourceId: target.resourceId, role: target.role, publicationGeneration: 5, sha256, mediaType: 'audio/wav', sizeBytes: 128 * 1024 * 1024,
    ready: true, deliveryAccess: 'SIGNED', deliveryState: 'READY', uploadState: 'COMMITTED', expiresAt: '2026-08-21T00:00:00Z',
    failureCode: '', revocationNotBefore: '', putConfirmed: false };
  const source = { kind: 'personaCharacter' as const, worldId: 'world-1', id: version.personaCharacterId, ownerAccountId: 'author', sourceHash: 'b'.repeat(64) };
  const readiness = { personaCharacterId: version.personaCharacterId, worldId: source.worldId, sourceHash: source.sourceHash,
    contentRevision: 3, contentHash: version.baseContentHash, validityStatus: 'valid', coverageStatus: 'ready',
    publicMediaIssues: [{ path: 'assets.resourceRefs.0', refId: target.resourceId, code: 'resource_not_public' }],
    discoveryBlockers: ['source_not_public'], packetBlockers: [] };
  const publicMedia = { profileCoverUrl: 'https://assets.example.test/cover.webp', portraitUrl: null, referenceImageUrls: [],
    voicePreviewUrl: 'https://assets.example.test/audio-preview.mp3', hasUnavailableMedia: false };
  const calls: unknown[] = [];
  const fixture = new Proxy({}, {
    get: (_target, method) => {
      if (method === 'localAppObserveSessionEnd') return () => ({ wait: () => new Promise<never>(() => {}), close() {} });
      return async (input: unknown) => {
        if (method === 'localAppSessionStatus') return { status: 'ok', value: {
          state: 'ready', reasonCode: 'action-executed', retryable: false,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUser: { state: 'ready', value: { handle: 'tester', displayName: 'Tester', avatarUrl: null }, reasonCode: 'action-executed', retryable: false },
        } };
        calls.push([method, input]);
        switch (method) {
          case 'localAppPersonaReadiness': return { status: 'ok', value: readiness };
          case 'localAppPersonaMediaStore': return { status: 'ok', value: { ...receipt, resourceId: 'local-voice', sizeBytes: 32 * 1024 * 1024, publicationGeneration: null, ready: false, deliveryState: 'PROCESSING', uploadState: 'PREPARED' } };
          case 'localAppPersonaMediaInspect': return { status: 'ok', value: receipt };
          case 'localAppPersonaMediaAccess': return { status: 'ok', value: { ...receipt, publicationGeneration: 6, deliveryAccess: 'PUBLIC' } };
          case 'localAppCharacterSourceList': return { status: 'ok', value: { nextCursor: '', items: [{
            sourceRef: source, publicMedia, displayName: 'Persona', summary: 'A sample.', worldName: 'World', avatarUrl: null,
            disposition: '', traits: [], topics: [], connectable: true, existingPartner: null,
          }] } };
          default: throw new Error('Unexpected operation.');
        }
      };
    },
  });
  const localAppHost = createNimiElectronLocalAppHostForBinding(fixture as Parameters<typeof createNimiElectronLocalAppHostForBinding>[0]);
  const ipcMain = new FakeIpcMain();
  registerNimiElectronRuntimeBridge({
    appId: 'nimi.thirdparty.fixture', runtimeEndpoint: 'local-app-protected-carrier-only',
    allowedOrigins: ['http://localhost:1430'], ipcMain, createGrpcClient: () => { throw new Error('No ordinary gRPC'); },
    standardShellHost: { capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID, localAppHost },
  });
  (globalThis as { __NIMI_ELECTRON_TEST__?: unknown }).__NIMI_ELECTRON_TEST__ = {
    invoke: (command: string, payload: unknown) => invokeBridge(ipcMain, createInvokeEvent().event, { command, payload }),
    listen: () => () => {},
  };
  const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
  const media = client.realm.personaMedia!;
  const transfer = { ...version, role: target.role, relativePath: 'art/voice.wav', mediaType: 'audio/wav', sizeBytes: 32 * 1024 * 1024,
    action: 'prepare' as const, requestId: 'request-1', sha256 };
  const permission = { ...target, expectedPublicationGeneration: receipt.publicationGeneration, expectedAccess: 'SIGNED' as const, deliveryAccess: 'PUBLIC' as const, confirmed: true as const, sha256 };
  expect(await client.realm.personaCharacter.getReadiness!(source.id)).toEqual(readiness);
  expect((await media.storeMedia(transfer)).uploadState).toBe('PREPARED');
  await expect(media.storeMedia({ ...transfer, sizeBytes: transfer.sizeBytes + 1 })).rejects.toBeDefined();
  expect(await media.inspectMedia(target)).toEqual(receipt);
  await expect(media.setAccess({ ...permission, confirmed: false } as never)).rejects.toBeDefined();
  const { expectedPublicationGeneration: _missing, ...withoutGeneration } = permission;
  await expect(media.setAccess(withoutGeneration as never)).rejects.toBeDefined();
  await expect(media.setAccess({ ...permission, expectedPublicationGeneration: 0 })).rejects.toBeDefined();
  expect(await media.setAccess(permission)).toMatchObject({ deliveryAccess: 'PUBLIC', sizeBytes: receipt.sizeBytes });
  const viewer = await client.agents.listCharacters({ sourceRef: source });
  expect(viewer.items[0]?.publicMedia).toEqual(publicMedia);
  expect(calls).toEqual([['localAppPersonaReadiness', { personaCharacterId: source.id }],
    ['localAppPersonaMediaStore', transfer], ['localAppPersonaMediaInspect', target],
    ['localAppPersonaMediaAccess', permission], ['localAppCharacterSourceList', { sourceRef: source }]]);
});

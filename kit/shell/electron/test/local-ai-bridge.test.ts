// @vitest-environment node
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNimiElectronLocalAiBridge,
  type NimiElectronLocalAiBridge,
  type NimiElectronLocalAiBridgeServices,
} from '../src/main/local-ai-bridge.js';
import { registerNimiElectronAppBridge } from '../src/main/app-bridge.js';
import { FakeIpcMain } from './electron-shell-test-utils.js';
import type { NimiElectronLocalAppHost } from '../src/main/local-app-host.js';

const lifecycle = vi.hoisted(() => ({
  invalidate: () => {},
  ready: () => {},
  host: undefined as NimiElectronLocalAppHost | undefined,
}));

vi.mock('../src/main/local-app-host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/local-app-host.js')>();
  return {
    ...actual,
    createNimiElectronLocalAppHost: (invalidate: () => void, ready: () => void) => {
      lifecycle.invalidate = invalidate;
      lifecycle.ready = ready;
      lifecycle.host = {
        sessionStatus: async () => ({ state: 'ready' }),
        aiConfigGet: async () => ({
          record: { slotId: 'main', revision: '1' },
          records: [{ slotId: 'main', revision: '1' }],
          revision: '1',
          config: {
            owner: { owner: { oneofKind: 'app', app: { appId: 'app-test' } } },
            capabilities: [
              {
                capabilityContract: 'text.generate',
                requiredFeatures: [],
                route: { oneofKind: 'local', local: {} },
              },
            ],
          },
          effectiveSelections: [
            {
              capabilityContract: 'text.generate',
              state: 'ready',
              resource: {
                oneofKind: 'local',
                local: {
                  loadoutRef: 'loadout-1',
                  label: 'local-llm',
                  capabilityContract: 'text.generate',
                  implementation: {
                    implementationId: 'llama-cpp',
                    driverId: 'llama',
                    driverDialect: 'openai_chat',
                  },
                  implementationSupportedFeatures: [],
                  configuredFeatures: [],
                  state: 'ready',
                  reasons: [],
                },
              },
              reasons: [],
              capabilityProfile: {
                contextWindowTokens: 32_768,
                wireDialect: 'openai_chat',
                inputRoles: [],
                silentIgnoreFields: [],
              },
            },
          ],
        }),
      } as unknown as NimiElectronLocalAppHost;
      return lifecycle.host;
    },
    startNimiElectronLocalAppHostMaintenance: () => ({ ready: Promise.resolve(), close: () => {} }),
  };
});

function createFakeServices(overrides: Partial<{
  aiConfigGet: (query?: { readonly slotId?: string; readonly includeRecords?: boolean }) => Promise<unknown>;
  streamTurn: (input: unknown) => Promise<{ [Symbol.asyncIterator]: () => AsyncIterator<unknown>; cancel: () => Promise<void> }>;
  execute: (spec: unknown, options?: unknown) => Promise<unknown>;
  jobSubmit: (spec: unknown, options?: unknown) => Promise<unknown>;
  jobSubscribe: (jobId: string) => Promise<{ [Symbol.asyncIterator]: () => AsyncIterator<unknown>; cancel: () => Promise<void> }>;
  jobGet: (jobId: string) => Promise<unknown>;
  jobCancel: (jobId: string, reason?: string) => Promise<unknown>;
  artifactUpload: (input: unknown) => Promise<unknown>;
  artifactRead: (artifactId: string) => Promise<unknown>;
}> = {}): NimiElectronLocalAiBridgeServices {
  const services = {
    aiConfig: {
      get: overrides.aiConfigGet ?? (async () => ({
        record: { slotId: 'main', revision: '3' },
        records: [
          { slotId: 'main', revision: '3' },
          { slotId: 'embedding', revision: '5' },
        ],
        revision: '3',
        config: {
          capabilities: [
            { capabilityContract: 'text.generate' },
            { capabilityContract: 'audio.synthesize', defaults: { voiceId: 'serena-slot-default' } },
          ],
        },
        effectiveSelections: [
          {
            capabilityContract: 'text.generate',
            state: 'ready',
            resource: { oneofKind: 'cloud', cloud: { target: { modelId: 'gpt-4o' } } },
            reasons: [],
            capabilityProfile: { contextWindowTokens: 128_000, wireDialect: 'openai_chat', inputRoles: [], silentIgnoreFields: [] },
          },
        ],
      })),
    },
    ai: {
      text: {
        streamTurn: overrides.streamTurn ?? (async () => ({
          async *[Symbol.asyncIterator]() {
            yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Hel' };
            yield { type: 'delta', sequence: '2', traceId: 't1', itemIndex: 0, text: 'lo' };
            yield {
              type: 'completed',
              sequence: '3',
              traceId: 't1',
              finishReason: 'stop',
              usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
            };
          },
          cancel: async () => {},
        })),
      },
      scenario: {
        execute: overrides.execute ?? (async (spec: Record<string, unknown>) => {
          if (spec.type === 'text-generate') {
            return {
              traceId: 'trace-chat',
              output: {
                type: 'text-generate',
                items: [{ type: 'text', text: 'pong' }],
                finishReason: 'stop',
                usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
              },
            };
          }
          if (spec.type === 'text-embed') {
            const inputs = spec.inputs as string[];
            return {
              traceId: 'trace-embed',
              output: {
                type: 'text-embed',
                vectors: inputs.map((_, idx) => [idx + 0.1, idx + 0.2]),
                spaceId: 'embed-space-v1',
                usage: { promptTokens: inputs.length, totalTokens: inputs.length },
              },
            };
          }
          if (spec.type === 'text-rerank') {
            return {
              traceId: 'trace-rerank',
              output: {
                type: 'text-rerank',
                results: [
                  { index: 1, relevanceScore: 0.95 },
                  { index: 0, relevanceScore: 0.25 },
                ],
              },
            };
          }
          throw new Error(`unexpected execute type ${String(spec.type)}`);
        }),
      },
      scenarioJobs: {
        submit: overrides.jobSubmit ?? (async (spec: Record<string, unknown>) => ({
          job: {
            jobId: `job-${String(spec.type)}`,
            scenarioType: spec.type,
            status: 'completed',
            progressPercent: 100,
            progressCurrentStep: 1,
            progressTotalSteps: 1,
            reasonCode: '',
            reasonDetail: '',
            traceId: 'trace-job',
            createdAt: null,
            updatedAt: null,
            artifacts: spec.type === 'speech-synthesize'
              ? [{ artifactId: 'art-audio-1', mimeType: 'audio/mpeg', bytes: Uint8Array.from([1, 2, 3, 4]), sizeBytes: 4, sha256: '', durationMs: 100, width: 0, height: 0, sampleRateHz: 24000, channels: 1 }]
              : spec.type === 'image-generate'
                ? [{ artifactId: 'art-img-out', mimeType: 'image/png', bytes: Uint8Array.from([137, 80, 78, 71]), sizeBytes: 4, sha256: '', durationMs: 0, width: 64, height: 64, sampleRateHz: 0, channels: 0 }]
                : [],
            ...(spec.type === 'speech-transcribe'
              ? {
                  transcription: {
                    status: 'transcribed',
                    text: 'hello from nimi',
                    language: 'en',
                    words: [{ text: 'hello', startSeconds: 0, endSeconds: 0.5 }],
                  },
                }
              : {}),
          },
        })),
        subscribe: overrides.jobSubscribe ?? (async () => ({
          async *[Symbol.asyncIterator]() {},
          cancel: async () => {},
        })),
        get: overrides.jobGet ?? (async () => { throw new Error('not needed'); }),
        cancel: overrides.jobCancel ?? (async () => ({ job: {} })),
      },
      artifacts: {
        upload: overrides.artifactUpload ?? (async (input: { bytes: Uint8Array; mimeType: string }) => ({
          artifactId: `uploaded-${input.mimeType.replace('/', '-')}`,
          sizeBytes: input.bytes.byteLength,
          mimeType: input.mimeType,
        })),
        read: overrides.artifactRead ?? (async () => ({
          bytes: Uint8Array.from([9, 8, 7]),
          mimeType: 'image/png',
          sizeBytes: 3,
        })),
      },
    },
  };
  return services as unknown as NimiElectronLocalAiBridgeServices;
}

describe('Electron in-process loopback OpenAI bridge', () => {
  const bridgesToClose: NimiElectronLocalAiBridge[] = [];

  afterEach(async () => {
    while (bridgesToClose.length > 0) {
      await bridgesToClose.pop()!.close();
    }
  });

  it('binds 127.0.0.1:0 with 256-bit nonce verified via constant-time Bearer check and rejects 401/404', async () => {
    const services = createFakeServices();
    const bridge = createNimiElectronLocalAiBridge({ getServices: () => services });
    bridgesToClose.push(bridge);

    const env = await bridge.ready;
    expect(env.NIMI_AI_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/u);
    expect(env.NIMI_AI_API_KEY).toMatch(/^[0-9a-f]{64}$/u);
    expect(bridge.getLocalAiBridgeEnv()).toEqual(env);

    // Missing token -> 401
    const noAuth = await fetch(`${env.NIMI_AI_BASE_URL}/models`);
    expect(noAuth.status).toBe(401);
    expect((await noAuth.json()).error.code).toBe('NIMI_OPENAI_AUTH_REQUIRED');

    // Wrong same-length token -> 401
    const wrongSameLen = await fetch(`${env.NIMI_AI_BASE_URL}/models`, {
      headers: { authorization: `Bearer ${'0'.repeat(64)}` },
    });
    expect(wrongSameLen.status).toBe(401);

    // Wrong shorter token -> 401
    const wrongShort = await fetch(`${env.NIMI_AI_BASE_URL}/models`, {
      headers: { authorization: 'Bearer short' },
    });
    expect(wrongShort.status).toBe(401);

    // Zero Host ArtifactCache / no /v1/artifacts/* endpoint -> 404
    const artifactsRoute = await fetch(`${env.NIMI_AI_BASE_URL}/artifacts/art-1`, {
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
    });
    expect(artifactsRoute.status).toBe(404);
  });

  it('serves GET /v1/models with context_window and nimi_config_revision across configured slots', async () => {
    const services = createFakeServices({
      aiConfigGet: async (query) => {
        if (query?.slotId === 'embedding') {
          return {
            record: { slotId: 'embedding', revision: '5' },
            revision: '5',
            config: { capabilities: [{ capabilityContract: 'text.embed' }] },
            effectiveSelections: [
              {
                capabilityContract: 'text.embed',
                state: 'ready',
                resource: { oneofKind: 'cloud', cloud: { target: { modelId: 'text-embedding-3-small' } } },
                reasons: [],
                capabilityProfile: {
                  wireDialect: 'openai_embeddings',
                  inputRoles: [],
                  silentIgnoreFields: [],
                  detail: { oneofKind: 'embed', embed: { outputDimension: 1536, supportsCustomDimensions: true, supportedPurposes: [] } },
                },
              },
            ],
          };
        }
        return {
          record: { slotId: 'main', revision: '3' },
          records: [
            { slotId: 'main', revision: '3' },
            { slotId: 'embedding', revision: '5' },
          ],
          revision: '3',
          config: { capabilities: [{ capabilityContract: 'text.generate' }] },
          effectiveSelections: [
            {
              capabilityContract: 'text.generate',
              state: 'ready',
              resource: { oneofKind: 'cloud', cloud: { target: { modelId: 'gpt-4o' } } },
              reasons: [],
              capabilityProfile: { contextWindowTokens: 128_000, wireDialect: 'openai_chat', inputRoles: [], silentIgnoreFields: [] },
            },
          ],
        };
      },
    });
    const bridge = createNimiElectronLocalAiBridge({
      getServices: () => services,
      options: { createdUnixSeconds: () => 1_700_000_000 },
    });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    const res = await fetch(`${env.NIMI_AI_BASE_URL}/models`, {
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-nimi-config-revision')).toBe('3');
    const json = await res.json();
    expect(json.object).toBe('list');
    expect(json.data).toHaveLength(2);
    expect(json.data[0]).toMatchObject({
      id: 'slot:main',
      context_window: 128_000,
      nimi_config_revision: '3',
      nimi: { slot_id: 'main', revision: '3', context_window: 128_000 },
    });
    expect(json.data[1]).toMatchObject({
      id: 'slot:embedding',
      nimi_config_revision: '5',
      nimi: { slot_id: 'embedding', revision: '5', embedding_dimensions: 1536 },
    });
  });

  it('serves POST /v1/chat/completions non-streaming (tool folding, data:/input_audio upload, unknown field strip) and SSE with include_usage on finish_reason frame', async () => {
    const uploaded: unknown[] = [];
    const executed: Array<{ spec: unknown; options: unknown }> = [];
    const streamed: unknown[] = [];
    const services = createFakeServices({
      artifactUpload: async (input) => {
        uploaded.push(input);
        return { artifactId: `art-${uploaded.length}`, sizeBytes: (input as { bytes: Uint8Array }).bytes.byteLength, mimeType: (input as { mimeType: string }).mimeType };
      },
      execute: async (spec, options) => {
        executed.push({ spec, options });
        return {
          traceId: 'trace-nonstream',
          output: {
            type: 'text-generate',
            items: [
              { type: 'text', text: 'Done!' },
              { type: 'tool-call', toolCall: { id: 'tc-2', name: 'finish', arguments: { ok: true } } },
            ],
            finishReason: 'tool-calls',
            usage: { promptTokens: 12, completionTokens: 5, totalTokens: 17 },
          },
        };
      },
      streamTurn: async (input) => {
        streamed.push(input);
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'delta', sequence: '1', traceId: 't-sse', itemIndex: 0, text: 'Hi ' };
            yield { type: 'tool-call', sequence: '2', traceId: 't-sse', itemIndex: 1, toolCall: { id: 'tc-s', name: 'ping', arguments: { v: 1 } } };
            yield {
              type: 'completed',
              sequence: '3',
              traceId: 't-sse',
              finishReason: 'tool-calls',
              usage: { promptTokens: 8, completionTokens: 3, totalTokens: 11 },
            };
          },
          cancel: async () => {},
        };
      },
    });
    const bridge = createNimiElectronLocalAiBridge({
      getServices: () => services,
      options: { createdUnixSeconds: () => 500 },
    });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    // 1) Non-streaming with attachments, tool folding, empty system drop, X-Nimi-Slot-Id header
    const pngDataUri = `data:image/png;base64,${Buffer.from([137, 80, 78, 71]).toString('base64')}`;
    const wavB64 = Buffer.from([82, 73, 70, 70]).toString('base64');
    const nonStreamRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
        'x-nimi-slot-id': 'chat_fast',
      },
      body: JSON.stringify({
        model: 'main',
        extra_content: { strip: true },
        messages: [
          { role: 'system', content: '' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Look and listen' },
              { type: 'image_url', image_url: { url: pngDataUri, detail: 'auto' } },
              { type: 'input_audio', input_audio: { data: wavB64, format: 'wav' } },
            ],
          },
          {
            role: 'assistant',
            content: 'Calling tool',
            tool_calls: [{ id: 'tc-1', type: 'function', function: { name: 'search', arguments: '{"q":"docs"}' } }],
          },
          { role: 'tool', tool_call_id: 'tc-1', content: '{"hits":2}' },
        ],
      }),
    });
    expect(nonStreamRes.status).toBe(200);
    const nonStreamJson = await nonStreamRes.json();
    expect(nonStreamJson.choices[0].finish_reason).toBe('tool_calls');
    expect(nonStreamJson.choices[0].message.content).toBe('Done!');
    expect(nonStreamJson.choices[0].message.tool_calls).toEqual([
      { id: 'tc-2', type: 'function', function: { name: 'finish', arguments: '{"ok":true}' } },
    ]);
    expect(uploaded).toHaveLength(2);
    expect((executed[0]!.options as { selection?: { slotId?: string } }).selection).toEqual({ slotId: 'chat_fast' });
    const sentMessages = (executed[0]!.spec as { messages: unknown[] }).messages;
    expect(sentMessages).toHaveLength(2); // empty system dropped, role:"tool" folded into assistant

    // 2) Streaming SSE with stream_options.include_usage = true
    const streamRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'slot:chat_stream',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'stream please' }],
      }),
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect((streamed[0] as { selection?: { slotId?: string } }).selection).toEqual({ slotId: 'chat_stream' });

    const sseText = await streamRes.text();
    const dataLines = sseText
      .split('\n\n')
      .map((block) => block.trim())
      .filter((block) => block.startsWith('data: '))
      .map((block) => block.slice(6));
    expect(dataLines[dataLines.length - 1]).toBe('[DONE]');
    const parsedChunks = dataLines.slice(0, -1).map((line) => JSON.parse(line));
    const finishChunk = parsedChunks.find((chunk) => chunk.choices[0].finish_reason !== null);
    expect(finishChunk).toBeDefined();
    expect(finishChunk.choices[0].finish_reason).toBe('tool_calls');
    // Usage MUST be attached on the SAME frame as finish_reason (matches AnythingLLM break behavior).
    expect(finishChunk.usage).toEqual({ prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 });
  });

  it('serves POST /v1/embeddings with UTF-8 byte-budget batching, fail-closed >32KiB item, purpose header, spaceId drift detection, and 409 on unconfigured slot', async () => {
    const batchesExecuted: Array<{ inputs: string[]; purpose?: string; slotId?: string }> = [];
    let simulateDrift = false;
    let simulateUnconfigured = false;
    let callCount = 0;

    const services = createFakeServices({
      execute: async (spec, options) => {
        if (simulateUnconfigured) {
          throw Object.assign(new Error('embedding slot not configured'), { reasonCode: 'ai-local-configuration-not-configured' });
        }
        callCount += 1;
        const s = spec as { inputs: string[]; purpose?: string };
        const o = options as { selection?: { slotId?: string } } | undefined;
        batchesExecuted.push({ inputs: [...s.inputs], purpose: s.purpose, slotId: o?.selection?.slotId });
        return {
          traceId: `emb-${callCount}`,
          output: {
            type: 'text-embed',
            vectors: s.inputs.map((_, idx) => [callCount, idx]),
            spaceId: simulateDrift && callCount > 1 ? 'space-drifted-v2' : 'space-stable-v1',
            usage: { promptTokens: s.inputs.length * 2, totalTokens: s.inputs.length * 2 },
          },
        };
      },
    });
    const bridge = createNimiElectronLocalAiBridge({ getServices: () => services });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    // 1) Multi-batch CJK (>64 KiB total) + purpose header
    const chunk24k = '文'.repeat(8_192); // 24,576 UTF-8 bytes
    const okRes = await fetch(`${env.NIMI_AI_BASE_URL}/embeddings`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
        'x-nimi-embedding-purpose': 'query',
      },
      body: JSON.stringify({
        model: 'embedding',
        input: [chunk24k, chunk24k, chunk24k],
      }),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('x-nimi-embedding-space-id')).toBe('space-stable-v1');
    const okJson = await okRes.json();
    expect(okJson.nimi_embedding_space_id).toBe('space-stable-v1');
    expect(okJson.data).toHaveLength(3);
    expect(okJson.data.map((d: { index: number }) => d.index)).toEqual([0, 1, 2]);
    expect(okJson.usage).toEqual({ prompt_tokens: 6, total_tokens: 6 });
    expect(batchesExecuted).toHaveLength(2);
    expect(batchesExecuted[0]!.purpose).toBe('retrieval-query');
    expect(batchesExecuted[0]!.slotId).toBe('embedding');

    // 2) Single item >32 KiB UTF-8 fails closed 400 with ZERO calls to Runtime
    const beforeCalls = batchesExecuted.length;
    const tooLargeRes = await fetch(`${env.NIMI_AI_BASE_URL}/embeddings`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'embedding', input: ['small', '字'.repeat(11_000)] }),
    });
    expect(tooLargeRes.status).toBe(400);
    expect((await tooLargeRes.json()).error.code).toBe('NIMI_GATEWAY_EMBEDDING_ITEM_TOO_LARGE');
    expect(batchesExecuted.length).toBe(beforeCalls);

    // 3) Mid-batch spaceId drift -> 409
    simulateDrift = true;
    callCount = 0;
    const driftRes = await fetch(`${env.NIMI_AI_BASE_URL}/embeddings`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'embedding', input: [chunk24k, chunk24k, chunk24k] }),
    });
    expect(driftRes.status).toBe(409);
    expect((await driftRes.json()).error.code).toBe('NIMI_EMBEDDING_SPACE_DRIFT');

    // 4) Unconfigured embedding slot -> 409
    simulateDrift = false;
    simulateUnconfigured = true;
    const unconfRes = await fetch(`${env.NIMI_AI_BASE_URL}/embeddings`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'embedding', input: 'hello' }),
    });
    expect(unconfRes.status).toBe(409);
    expect((await unconfRes.json()).error.code).toBe('NIMI_EMBEDDING_SLOT_NOT_CONFIGURED');
  });

  it('serves POST /v1/images/generations & /v1/images/edits locked to b64_json, /v1/audio/speech, /v1/audio/transcriptions, and /v1/rerank', async () => {
    const submittedSpecs: unknown[] = [];
    const services = createFakeServices({
      jobSubmit: async (spec) => {
        submittedSpecs.push(spec);
        const s = spec as Record<string, unknown>;
        return {
          job: {
            jobId: `job-${String(s.type)}`,
            scenarioType: s.type,
            status: 'completed',
            progressPercent: 100,
            progressCurrentStep: 1,
            progressTotalSteps: 1,
            reasonCode: '',
            reasonDetail: '',
            traceId: 'trace-j',
            createdAt: null,
            updatedAt: null,
            artifacts: s.type === 'speech-synthesize'
              ? [{ artifactId: 'aud-1', mimeType: 'audio/mpeg', bytes: Uint8Array.from([10, 20, 30]), sizeBytes: 3, sha256: '', durationMs: 100, width: 0, height: 0, sampleRateHz: 24000, channels: 1 }]
              : s.type === 'image-generate'
                ? [{ artifactId: 'img-1', mimeType: 'image/png', bytes: Uint8Array.from([137, 80, 78, 71]), sizeBytes: 4, sha256: '', durationMs: 0, width: 64, height: 64, sampleRateHz: 0, channels: 0 }]
                : [],
            ...(s.type === 'speech-transcribe'
              ? { transcription: { status: 'transcribed', text: 'transcribed text', language: 'en', words: [] } }
              : {}),
          },
        };
      },
    });
    const bridge = createNimiElectronLocalAiBridge({
      getServices: () => services,
      options: { createdUnixSeconds: () => 999 },
    });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    // 1) /v1/images/generations default -> b64_json; explicit url -> 400
    const genOk = await fetch(`${env.NIMI_AI_BASE_URL}/images/generations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'image', prompt: 'sunset' }),
    });
    expect(genOk.status).toBe(200);
    expect(await genOk.json()).toEqual({
      created: 999,
      data: [{ b64_json: Buffer.from([137, 80, 78, 71]).toString('base64') }],
    });

    const genUrlRejected = await fetch(`${env.NIMI_AI_BASE_URL}/images/generations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'image', prompt: 'sunset', response_format: 'url' }),
    });
    expect(genUrlRejected.status).toBe(400);

    // 2) /v1/images/edits multipart with image + mask (url rejected with 400, default b64_json succeeds)
    const editForm = new FormData();
    editForm.append('prompt', 'add clouds');
    editForm.append('image', new File([Uint8Array.from([137, 80, 78, 71])], 'src.png', { type: 'image/png' }));
    editForm.append('mask', new File([Uint8Array.from([137, 80, 78, 71])], 'mask.png', { type: 'image/png' }));
    const editOk = await fetch(`${env.NIMI_AI_BASE_URL}/images/edits`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: editForm,
    });
    expect(editOk.status).toBe(200);
    expect((await editOk.json()).data[0].b64_json).toBe(Buffer.from([137, 80, 78, 71]).toString('base64'));
    const editSpec = submittedSpecs[submittedSpecs.length - 1] as { inputs: Array<{ role: string }> };
    expect(editSpec.inputs.map((i) => i.role)).toEqual(['source', 'mask']);

    const badEditForm = new FormData();
    badEditForm.append('prompt', 'add clouds');
    badEditForm.append('response_format', 'url');
    badEditForm.append('image', new File([Uint8Array.from([137, 80, 78, 71])], 'src.png', { type: 'image/png' }));
    const editUrlRejected = await fetch(`${env.NIMI_AI_BASE_URL}/images/edits`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: badEditForm,
    });
    expect(editUrlRejected.status).toBe(400);

    // 3) /v1/audio/speech resolves slot default voice for "default"/omitted, preserves explicit voice
    const ttsDefault = await fetch(`${env.NIMI_AI_BASE_URL}/audio/speech`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'main', input: 'hello', voice: 'default' }),
    });
    expect(ttsDefault.status).toBe(200);
    expect(ttsDefault.headers.get('content-type')).toBe('audio/mpeg');
    expect(new Uint8Array(await ttsDefault.arrayBuffer())).toEqual(Uint8Array.from([10, 20, 30]));
    expect((submittedSpecs[submittedSpecs.length - 1] as { voiceRef: unknown }).voiceRef).toEqual({
      type: 'preset',
      id: 'serena-slot-default',
    });

    const ttsExplicit = await fetch(`${env.NIMI_AI_BASE_URL}/audio/speech`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'main', input: 'hello', voice: 'alloy' }),
    });
    expect(ttsExplicit.status).toBe(200);
    expect((submittedSpecs[submittedSpecs.length - 1] as { voiceRef: unknown }).voiceRef).toEqual({
      type: 'preset',
      id: 'alloy',
    });

    // 4) /v1/audio/transcriptions multipart
    const sttForm = new FormData();
    sttForm.append('file', new File([Uint8Array.from([82, 73, 70, 70])], 'clip.wav', { type: 'audio/wav' }));
    sttForm.append('language', 'en');
    const sttRes = await fetch(`${env.NIMI_AI_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: sttForm,
    });
    expect(sttRes.status).toBe(200);
    expect(await sttRes.json()).toEqual({ text: 'transcribed text' });

    // 5) /v1/rerank
    const rerankRes = await fetch(`${env.NIMI_AI_BASE_URL}/rerank`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'rerank',
        query: 'what is nimi?',
        documents: ['unrelated', 'nimi is a local AI runtime'],
        top_n: 1,
        return_documents: true,
      }),
    });
    expect(rerankRes.status).toBe(200);
    expect(await rerankRes.json()).toEqual({
      id: 'rerank-trace-rerank',
      model: 'rerank',
      results: [{ index: 1, relevance_score: 0.95, document: { text: 'nimi is a local AI runtime' } }],
    });
  });

  it('wires localAiBridge into registerNimiElectronAppBridge and closes keep-alive/SSE sockets + rotates nonce across invalidate/ready/unregister', async () => {
    let streamCanceled = false;
    let streamEntered!: () => void;
    const streamStarted = new Promise<void>((resolve) => { streamEntered = resolve; });

    const bridge = registerNimiElectronAppBridge({
      appId: 'fixture.local-ai-bridge',
      allowedRendererUrls: ['app://fixture/index.html'],
      ipcMain: new FakeIpcMain(),
      assetMediaPlatform: {
        protocol: { handle: () => undefined, unhandle: () => undefined },
        webRequest: { onBeforeRequest: () => undefined },
        webContents: { fromId: () => undefined },
      },
      localAiBridge: { enabled: true },
    });

    try {
      const host = lifecycle.host!;
      Object.assign(host, {
        textTurnSubscribe: async () => ({ streamId: 'sse-1' }),
        textTurnStreamNext: () => {
          streamEntered();
          return new Promise(() => {}); // Hang open to verify invalidate aborts and closes socket.
        },
        textTurnStreamClose: async () => {
          streamCanceled = true;
          return { closed: true };
        },
      });

      const env1 = await bridge.localAiBridge!.ready;
      expect(bridge.getLocalAiBridgeEnv()).toEqual(env1);

      // Verify GET /v1/models works on initial session.
      const modelsRes = await fetch(`${env1.NIMI_AI_BASE_URL}/models`, {
        headers: { authorization: `Bearer ${env1.NIMI_AI_API_KEY}` },
      });
      expect(modelsRes.status).toBe(200);

      // Open a real raw HTTP keep-alive SSE request that blocks on the backend stream.
      const parsed1 = new URL(`${env1.NIMI_AI_BASE_URL}/chat/completions`);
      let socketClosed = false;
      const socketClosedPromise = new Promise<void>((resolve) => {
        const req = http.request({
          hostname: parsed1.hostname,
          port: Number(parsed1.port),
          path: parsed1.pathname,
          method: 'POST',
          headers: {
            authorization: `Bearer ${env1.NIMI_AI_API_KEY}`,
            'content-type': 'application/json',
            connection: 'keep-alive',
          },
        });
        req.on('close', () => { socketClosed = true; resolve(); });
        req.on('error', () => { socketClosed = true; resolve(); });
        req.end(JSON.stringify({ model: 'main', stream: true, messages: [{ role: 'user', content: 'hang' }] }));
      });

      await streamStarted;

      // Invalidate synchronously clears env, aborts SSE stream, and closes all keep-alive sockets.
      lifecycle.invalidate();
      expect(bridge.getLocalAiBridgeEnv()).toBeUndefined();
      await socketClosedPromise;
      expect(socketClosed).toBe(true);
      await vi.waitFor(() => expect(streamCanceled).toBe(true));

      // Rebind via ready() starts a fresh listener with a brand-new 256-bit nonce.
      lifecycle.ready();
      const env2 = await bridge.localAiBridge!.waitForLocalAiBridgeEnv();
      expect(env2.NIMI_AI_API_KEY).not.toBe(env1.NIMI_AI_API_KEY);
      expect(bridge.getLocalAiBridgeEnv()).toEqual(env2);

      // Old nonce MUST be rejected on the new listener.
      const oldNonceRes = await fetch(`${env2.NIMI_AI_BASE_URL}/models`, {
        headers: { authorization: `Bearer ${env1.NIMI_AI_API_KEY}` },
      });
      expect(oldNonceRes.status).toBe(401);
    } finally {
      bridge.unregister();
    }

    expect(bridge.getLocalAiBridgeEnv()).toBeUndefined();
  });

  it('cancels the submitted scenario job once when the loopback HTTP client aborts while submit() or subscribe() is in flight', async () => {
    let submitEntered!: () => void;
    const submitStarted = new Promise<void>((resolve) => { submitEntered = resolve; });
    let resolveSubmit!: (value: unknown) => void;
    const submitGate = new Promise<unknown>((resolve) => { resolveSubmit = resolve; });
    const cancelCalls: Array<{ jobId: string; reason?: string }> = [];
    let subscribeCalls = 0;

    const services = createFakeServices({
      jobSubmit: async () => {
        submitEntered();
        return submitGate;
      },
      jobSubscribe: async () => {
        subscribeCalls += 1;
        return {
          async *[Symbol.asyncIterator]() {},
          cancel: async () => {},
        };
      },
      jobCancel: async (jobId, reason) => {
        cancelCalls.push({ jobId, reason });
        return { job: { jobId, status: 'canceled' } };
      },
    });

    const bridge = createNimiElectronLocalAiBridge({ getServices: () => services });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    // 1) Client aborts real loopback HTTP request while scenarioJobs.submit() is still in flight.
    const parsed = new URL(`${env.NIMI_AI_BASE_URL}/images/generations`);
    const clientClosed = new Promise<void>((resolve) => {
      const req = http.request({
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname,
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
          'content-type': 'application/json',
        },
      });
      req.on('error', () => resolve());
      req.on('close', () => resolve());
      req.end(JSON.stringify({ model: 'image', prompt: 'abort while submitting' }));

      void submitStarted.then(() => {
        req.destroy();
      });
    });

    await clientClosed;
    // Allow the server's loopback socket close/aborted event to fire before submit resolves.
    await new Promise((resolve) => setTimeout(resolve, 40));

    resolveSubmit({
      job: {
        jobId: 'job-in-flight-submit',
        scenarioType: 'image-generate',
        status: 'running',
        progressPercent: 10,
        progressCurrentStep: 0,
        progressTotalSteps: 1,
        reasonCode: '',
        reasonDetail: '',
        traceId: 'trace-abort-submit',
        createdAt: null,
        updatedAt: null,
        artifacts: [],
      },
    });

    await vi.waitFor(() => {
      expect(cancelCalls).toEqual([{ jobId: 'job-in-flight-submit', reason: 'client-aborted' }]);
    });
    expect(subscribeCalls).toBe(0);

    // 2) Client aborts real loopback HTTP request while scenarioJobs.subscribe() is in flight.
    let subEntered!: () => void;
    const subStarted = new Promise<void>((resolve) => { subEntered = resolve; });
    let resolveSub!: (value: { [Symbol.asyncIterator]: () => AsyncIterator<unknown>; cancel: () => Promise<void> }) => void;
    const subGate = new Promise<{ [Symbol.asyncIterator]: () => AsyncIterator<unknown>; cancel: () => Promise<void> }>((resolve) => {
      resolveSub = resolve;
    });
    const subCancelCalls: Array<{ jobId: string; reason?: string }> = [];
    let subStreamCanceled = false;

    const services2 = createFakeServices({
      jobSubmit: async () => ({
        job: {
          jobId: 'job-in-flight-subscribe',
          scenarioType: 'image-generate',
          status: 'running',
          progressPercent: 10,
          progressCurrentStep: 0,
          progressTotalSteps: 1,
          reasonCode: '',
          reasonDetail: '',
          traceId: 'trace-abort-sub',
          createdAt: null,
          updatedAt: null,
          artifacts: [],
        },
      }),
      jobSubscribe: async () => {
        subEntered();
        return subGate;
      },
      jobCancel: async (jobId, reason) => {
        subCancelCalls.push({ jobId, reason });
        return { job: { jobId, status: 'canceled' } };
      },
    });

    const bridge2 = createNimiElectronLocalAiBridge({ getServices: () => services2 });
    bridgesToClose.push(bridge2);
    const env2 = await bridge2.ready;
    const parsed2 = new URL(`${env2.NIMI_AI_BASE_URL}/images/generations`);

    const clientClosed2 = new Promise<void>((resolve) => {
      const req = http.request({
        hostname: parsed2.hostname,
        port: Number(parsed2.port),
        path: parsed2.pathname,
        method: 'POST',
        headers: {
          authorization: `Bearer ${env2.NIMI_AI_API_KEY}`,
          'content-type': 'application/json',
        },
      });
      req.on('error', () => resolve());
      req.on('close', () => resolve());
      req.end(JSON.stringify({ model: 'image', prompt: 'abort while subscribing' }));

      void subStarted.then(() => {
        req.destroy();
      });
    });

    await clientClosed2;
    await new Promise((resolve) => setTimeout(resolve, 40));

    resolveSub({
      async *[Symbol.asyncIterator]() {},
      cancel: async () => {
        subStreamCanceled = true;
      },
    });

    await vi.waitFor(() => {
      expect(subCancelCalls).toEqual([{ jobId: 'job-in-flight-subscribe', reason: 'client-aborted' }]);
      expect(subStreamCanceled).toBe(true);
    });
  });

  it('cancels streaming chat subscription immediately when client disconnects during streamTurn startup', async () => {
    let streamEntered!: () => void;
    const streamStarted = new Promise<void>((resolve) => {
      streamEntered = resolve;
    });
    let resolveTurn!: (sub: { [Symbol.asyncIterator]: () => AsyncIterator<unknown>; cancel: () => Promise<void> }) => void;
    const turnGate = new Promise<{ [Symbol.asyncIterator]: () => AsyncIterator<unknown>; cancel: () => Promise<void> }>((resolve) => {
      resolveTurn = resolve;
    });
    let cancelCount = 0;

    const services = createFakeServices({
      streamTurn: async () => {
        streamEntered();
        return turnGate;
      },
    });
    const bridge = createNimiElectronLocalAiBridge({ getServices: () => services });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;
    const parsed = new URL(`${env.NIMI_AI_BASE_URL}/chat/completions`);

    const clientClosed = new Promise<void>((resolve) => {
      const req = http.request({
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname,
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
          'content-type': 'application/json',
        },
      });
      req.on('error', () => resolve());
      req.on('close', () => resolve());
      req.end(JSON.stringify({
        model: 'main',
        stream: true,
        messages: [{ role: 'user', content: 'abort before first token' }],
      }));

      void streamStarted.then(() => {
        req.destroy();
      });
    });

    await clientClosed;
    await new Promise((resolve) => setTimeout(resolve, 40));

    resolveTurn({
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise(() => {}),
        };
      },
      cancel: async () => {
        cancelCount += 1;
      },
    });

    await vi.waitFor(() => {
      expect(cancelCount).toBeGreaterThanOrEqual(1);
    });
  });

  it('handles audio.transcriptions srt/vtt raw subtitle responses, omits default responseFormat toward Runtime, and rejects unsupported formats with 400', async () => {
    const submittedSpecs: Array<Record<string, unknown>> = [];
    const srtContent = '1\n00:00:00,000 --> 00:00:01,000\nsrt line\n';
    const vttContent = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nvtt line\n';

    const services = createFakeServices({
      jobSubmit: async (spec) => {
        const s = spec as Record<string, unknown>;
        submittedSpecs.push(s);
        const rf = String(s.responseFormat ?? '');
        const text = rf === 'srt' ? srtContent : rf === 'vtt' ? vttContent : 'plain json transcript';
        return {
          job: {
            jobId: `job-stt-${submittedSpecs.length}`,
            scenarioType: 'speech-transcribe',
            status: 'completed',
            progressPercent: 100,
            progressCurrentStep: 1,
            progressTotalSteps: 1,
            reasonCode: '',
            reasonDetail: '',
            traceId: 'trace-stt',
            createdAt: null,
            updatedAt: null,
            artifacts: [],
            transcription: {
              status: 'transcribed',
              text,
              language: 'en',
              words: [{ text: 'plain', startSeconds: 0, endSeconds: 0.3 }],
            },
          },
        };
      },
    });

    const bridge = createNimiElectronLocalAiBridge({ getServices: () => services });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    // 1) Omitted response_format (+ timestamp_granularities) sends '' into Runtime spec and returns JSON default.
    const omittedForm = new FormData();
    omittedForm.append('file', new File([Uint8Array.from([82, 73, 70, 70])], 'clip.wav', { type: 'audio/wav' }));
    omittedForm.append('timestamp_granularities[]', 'word');
    const omittedRes = await fetch(`${env.NIMI_AI_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: omittedForm,
    });
    expect(omittedRes.status).toBe(200);
    expect(omittedRes.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await omittedRes.json()).toEqual({ text: 'plain json transcript' });
    expect(submittedSpecs[0]!.responseFormat).toBe('');
    expect(submittedSpecs[0]!.timestamps).toBe(true);

    // 2) response_format=SRT (case-normalized) returns raw SRT text, NOT JSON-wrapped!
    const srtForm = new FormData();
    srtForm.append('file', new File([Uint8Array.from([82, 73, 70, 70])], 'clip.wav', { type: 'audio/wav' }));
    srtForm.append('response_format', 'SRT');
    const srtRes = await fetch(`${env.NIMI_AI_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: srtForm,
    });
    expect(srtRes.status).toBe(200);
    expect(srtRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await srtRes.text()).toBe(srtContent);
    expect(submittedSpecs[1]!.responseFormat).toBe('srt');

    // 3) response_format=vtt returns raw WebVTT text, NOT JSON-wrapped!
    const vttForm = new FormData();
    vttForm.append('file', new File([Uint8Array.from([82, 73, 70, 70])], 'clip.wav', { type: 'audio/wav' }));
    vttForm.append('response_format', 'vtt');
    const vttRes = await fetch(`${env.NIMI_AI_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: vttForm,
    });
    expect(vttRes.status).toBe(200);
    expect(vttRes.headers.get('content-type')).toBe('text/vtt; charset=utf-8');
    expect(await vttRes.text()).toBe(vttContent);
    expect(submittedSpecs[2]!.responseFormat).toBe('vtt');

    // 4) Unsupported response_format fails closed with 400 before submitting to Runtime.
    const countBeforeInvalid = submittedSpecs.length;
    const badForm = new FormData();
    badForm.append('file', new File([Uint8Array.from([82, 73, 70, 70])], 'clip.wav', { type: 'audio/wav' }));
    badForm.append('response_format', 'xml');
    const badRes = await fetch(`${env.NIMI_AI_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: badForm,
    });
    expect(badRes.status).toBe(400);
    expect((await badRes.json()).error.code).toBe('NIMI_GATEWAY_UNSUPPORTED_FEATURE');
    expect(submittedSpecs.length).toBe(countBeforeInvalid);
  });

  it('routes declared/recorded slots including a legitimate "default" slot while falling back unknown OpenAI model names like gpt-4o and whisper-1 to main', async () => {
    const executedSelections: Array<{ type: string; slotId: string | undefined }> = [];
    const jobSelections: Array<{ type: string; slotId: string | undefined }> = [];
    const recordsList = [
      { slotId: 'main', revision: '1' },
      { slotId: 'default', revision: '2' },
    ];
    const services = createFakeServices({
      aiConfigGet: async () => ({
        record: { slotId: 'main', revision: '1' },
        records: recordsList,
        revision: '1',
        config: { capabilities: [{ capabilityContract: 'text.generate' }] },
        effectiveSelections: [],
      }),
      execute: async (spec, options) => {
        const s = spec as { type: string };
        const o = options as { selection?: { slotId?: string } } | undefined;
        executedSelections.push({ type: s.type, slotId: o?.selection?.slotId });
        return {
          traceId: 'trace-slot-test',
          output: {
            type: 'text-generate',
            items: [{ type: 'text', text: 'ok' }],
            finishReason: 'stop',
            usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          },
        };
      },
      jobSubmit: async (spec, options) => {
        const s = spec as { type: string };
        const o = options as { selection?: { slotId?: string } } | undefined;
        jobSelections.push({ type: s.type, slotId: o?.selection?.slotId });
        return {
          job: {
            jobId: 'job-stt-slot',
            scenarioType: s.type,
            status: 'completed',
            progressPercent: 100,
            progressCurrentStep: 1,
            progressTotalSteps: 1,
            reasonCode: '',
            reasonDetail: '',
            traceId: 'trace-stt-slot',
            createdAt: null,
            updatedAt: null,
            artifacts: [],
            transcription: { status: 'transcribed', text: 'ok', language: 'en', words: [] },
          },
        };
      },
    });

    const bridge = createNimiElectronLocalAiBridge({
      getServices: () => services,
      options: { slotIds: ['fast_chat'] },
    });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    // 1) Legitimately recorded slot named "default" MUST select { slotId: 'default' }
    const defaultSlotRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'default', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(defaultSlotRes.status).toBe(200);

    // 2) Explicitly declared slotId in bridge options ("fast_chat") selects { slotId: 'fast_chat' }
    const declaredSlotRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'fast_chat', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(declaredSlotRes.status).toBe(200);

    // 3) Unknown OpenAI model name "gpt-4o" falls back to undefined (default main slot)
    const openAiModelRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(openAiModelRes.status).toBe(200);
    expect((await openAiModelRes.json()).model).toBe('gpt-4o');

    // 4) Unknown OpenAI transcription model "whisper-1" falls back to undefined (main)
    const sttForm = new FormData();
    sttForm.append('file', new File([Uint8Array.from([82, 73, 70, 70])], 'clip.wav', { type: 'audio/wav' }));
    sttForm.append('model', 'whisper-1');
    const sttRes = await fetch(`${env.NIMI_AI_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
      body: sttForm,
    });
    expect(sttRes.status).toBe(200);

    // 5) When "default" is NOT in records/options, model: "default" falls back to undefined (main)
    recordsList.splice(1, 1);
    const undeclaredDefaultRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'default', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(undeclaredDefaultRes.status).toBe(200);

    expect(executedSelections).toEqual([
      { type: 'text-generate', slotId: 'default' },
      { type: 'text-generate', slotId: 'fast_chat' },
      { type: 'text-generate', slotId: undefined },
      { type: 'text-generate', slotId: undefined },
    ]);
    expect(jobSelections).toEqual([
      { type: 'speech-transcribe', slotId: undefined },
    ]);
  });

  it('publishes explicit slot:<id> model IDs in /v1/models and fails closed when a selected slot is deleted instead of falling back to main', async () => {
    const activeSlots = new Map<string, { revision: string; modelId: string }>([
      ['main', { revision: '1', modelId: 'gpt-main' }],
      ['secondary', { revision: '2', modelId: 'gpt-secondary' }],
    ]);
    const dispatchedSlots: Array<string | undefined> = [];

    const services = createFakeServices({
      aiConfigGet: async (query) => {
        const requestedSlot = query?.slotId ?? 'main';
        const entry = activeSlots.get(requestedSlot);
        if (!entry) {
          throw Object.assign(new Error(`slot "${requestedSlot}" not found`), {
            reasonCode: 'ai-config-not-found',
          });
        }
        return {
          record: { slotId: requestedSlot, revision: entry.revision },
          ...(query?.includeRecords
            ? {
                records: [...activeSlots.entries()].map(([slotId, meta]) => ({
                  slotId,
                  revision: meta.revision,
                })),
              }
            : {}),
          revision: entry.revision,
          config: { capabilities: [{ capabilityContract: 'text.generate' }] },
          effectiveSelections: [
            {
              capabilityContract: 'text.generate',
              state: 'ready',
              resource: { oneofKind: 'cloud', cloud: { target: { modelId: entry.modelId } } },
              reasons: [],
              capabilityProfile: {
                contextWindowTokens: 64_000,
                wireDialect: 'openai_chat',
                inputRoles: [],
                silentIgnoreFields: [],
              },
            },
          ],
        };
      },
      execute: async (_spec, options) => {
        const o = options as { selection?: { slotId?: string } } | undefined;
        const selectedSlot = o?.selection?.slotId;
        dispatchedSlots.push(selectedSlot);
        const resolvedSlot = selectedSlot ?? 'main';
        if (!activeSlots.has(resolvedSlot)) {
          throw Object.assign(new Error(`slot "${resolvedSlot}" is not configured`), {
            reasonCode: 'ai-config-not-found',
          });
        }
        return {
          traceId: `trace-${resolvedSlot}`,
          output: {
            type: 'text-generate',
            items: [{ type: 'text', text: `reply-from-${resolvedSlot}` }],
            finishReason: 'stop',
            usage: { promptTokens: 2, completionTokens: 2, totalTokens: 4 },
          },
        };
      },
    });

    const bridge = createNimiElectronLocalAiBridge({
      getServices: () => services,
      options: { createdUnixSeconds: () => 1_700_000_000 },
    });
    bridgesToClose.push(bridge);
    const env = await bridge.ready;

    // 1) /v1/models advertises explicit slot:<id> model IDs while preserving nimi.slot_id
    const modelsBeforeRes = await fetch(`${env.NIMI_AI_BASE_URL}/models`, {
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
    });
    expect(modelsBeforeRes.status).toBe(200);
    const modelsBefore = await modelsBeforeRes.json();
    expect(modelsBefore.data.map((m: { id: string; nimi?: { slot_id: string } }) => ({
      id: m.id,
      slotId: m.nimi?.slot_id,
    }))).toEqual([
      { id: 'slot:main', slotId: 'main' },
      { id: 'slot:secondary', slotId: 'secondary' },
    ]);

    const secondaryModelId = modelsBefore.data[1].id as string;
    expect(secondaryModelId).toBe('slot:secondary');

    // 2) Chat request using the advertised model ID routes explicitly to secondary
    const okRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: secondaryModelId,
        messages: [{ role: 'user', content: 'hello secondary' }],
      }),
    });
    expect(okRes.status).toBe(200);
    const okJson = await okRes.json();
    expect(okJson.model).toBe('slot:secondary');
    expect(okJson.choices[0].message.content).toBe('reply-from-secondary');

    // 3) Delete secondary slot -> /v1/models drops slot:secondary, and reusing slot:secondary FAILS CLOSED
    activeSlots.delete('secondary');

    const modelsAfterRes = await fetch(`${env.NIMI_AI_BASE_URL}/models`, {
      headers: { authorization: `Bearer ${env.NIMI_AI_API_KEY}` },
    });
    expect(modelsAfterRes.status).toBe(200);
    const modelsAfter = await modelsAfterRes.json();
    expect(modelsAfter.data.map((m: { id: string }) => m.id)).toEqual(['slot:main']);

    const failClosedRes = await fetch(`${env.NIMI_AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.NIMI_AI_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: secondaryModelId,
        messages: [{ role: 'user', content: 'must not silently route to main' }],
      }),
    });
    expect(failClosedRes.status).toBe(409);
    const failClosedJson = await failClosedRes.json();
    expect(failClosedJson.error.code).toBe('NIMI_AI_SLOT_NOT_CONFIGURED');

    // Both calls explicitly requested slotId='secondary'; main was NEVER invoked!
    expect(dispatchedSlots).toEqual(['secondary', 'secondary']);
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { convertToModelMessages, generateText, readUIMessageStream, isStepCount, streamText, tool } from 'ai';
import { z } from 'zod/v4';
import { createNimiLocalAppAIConsumptionClient, type NimiLocalAppScenarioExecuteOptions, type NimiLocalAppTextTurnInput, type NimiLocalAppTextTurnSpecInput } from '@nimiplatform/sdk/app';
import { createNimiLocalAppVercelLanguageModel, type NimiLocalAppVercelLanguageModelOptions } from './index';
import { canonicalVercelContent, withContinuity } from './transcript';

const schema = z.object({ query: z.string() });
const carrier = { kind: 'test.continuity', version: 1, payload: [0, 127, 255] };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(
  events: (step: number) => AsyncIterable<unknown>,
  modelOptions?: Omit<NimiLocalAppVercelLanguageModelOptions, 'ai'>,
) {
  const inputs: NimiLocalAppTextTurnInput[] = [];
  const uploads: unknown[] = [];
  const unused = async (): Promise<never> => { throw new Error('unused operation'); };
  const ai = createNimiLocalAppAIConsumptionClient({
    text: { streamTurn: async (input) => { inputs.push(input); return { events: events(inputs.length), cancel: async () => {} }; } },
    scenario: { execute: unused }, scenarioJobs: { submit: unused, get: unused, subscribe: unused, cancel: unused },
    artifacts: {
      read: unused,
      upload: unused,
      async uploadStream(mimeType, chunks) {
        const received = [];
        for await (const chunk of chunks) received.push(chunk);
        const bytes = new Uint8Array(Buffer.concat(received));
        uploads.push({ mimeType, bytes });
        return { artifactId: `uploaded-${uploads.length}`, mimeType, sizeBytes: bytes.length };
      },
    },
    voiceAssets: { list: unused, delete: unused },
  });
  return { model: createNimiLocalAppVercelLanguageModel({ ai, ...modelOptions }), inputs, uploads };
}

async function* toolThenText(step: number, replay = carrier) {
  if (step === 1) {
    yield { type: 'reasoning-continuity', sequence: '1', traceId: 'trace', itemIndex: 0, carrier: replay };
    yield { type: 'tool-call', sequence: '2', traceId: 'trace', itemIndex: 1, toolCall: { id: 'lookup-1', name: 'lookup', arguments: { query: 'diagram' } } };
    yield { type: 'completed', sequence: '3', traceId: 'trace', finishReason: 'tool-calls' };
  } else {
    yield { type: 'delta', sequence: '1', traceId: 'trace', itemIndex: 0, text: 'Done.' };
    yield { type: 'completed', sequence: '2', traceId: 'trace', finishReason: 'stop' };
  }
}

test('real Vercel generateText tool loop preserves Local App continuity, slotId selection, and result association', async () => {
  const selection = { slotId: 'fast', expectedRevision: '2' };
  const f = fixture(toolThenText, { selection, routePolicy: 'local-only' });
  const result = await generateText({ model: f.model, prompt: 'Draw.', tools: { lookup: tool({ inputSchema: schema, execute: async () => 'shape documentation' }) }, stopWhen: isStepCount(2) });
  assert.equal(result.text, 'Done.');
  assert.deepEqual(f.inputs.map(input => input.selection), [selection, selection]);
  assert.deepEqual(f.inputs.map(input => input.routePolicy), ['local-only', 'local-only']);
  assert.deepEqual(f.inputs[1].messages[1].turnItems?.[0], { type: 'output', output: { type: 'reasoning-continuity', carrier } });
  assert.equal(f.inputs[1].messages[2].turnItems?.[0].type, 'tool-result');
});

test('Vercel replays full-size signed tool turns without exposing the bytes as text', async () => {
  for (const length of [78_269, 131_072]) {
    const signed = { ...carrier, payload: Array.from({ length }, (_, i) => i % 256) };
    const f = fixture(step => toolThenText(step, signed));
    const result = await generateText({
      model: f.model, prompt: 'Draw.', maxRetries: 0, stopWhen: isStepCount(2),
      tools: { lookup: tool({ inputSchema: schema, execute: async () => 'diagram' }) },
    });
    assert.equal(result.text, 'Done.');
    assert.deepEqual(f.inputs[1].messages[1].turnItems?.[0], {
      type: 'output', output: { type: 'reasoning-continuity', carrier: signed },
    });
  }
});

test('Vercel rejects oversized bytes even when their base64 length matches the limit', () => {
  const payload = new Uint8Array(131_073);
  const text = { type: 'text', text: 'answer' } as const;
  const invalid = { reasonCode: 'SDK_ADAPTER_TRANSCRIPT_INVALID' };
  assert.throws(() => canonicalVercelContent([{ type: 'reasoning-continuity', carrier: { ...carrier, payload } }, text]), invalid);
  const encoded = Buffer.from(payload).toString('base64');
  assert.equal(encoded.length, Buffer.from(payload.subarray(1)).toString('base64').length);
  for (const value of [encoded, encoded + 'AAAA']) {
    assert.throws(() => withContinuity(text, {
      nimi: { transcriptVersion: 1, before: [{ ...carrier, payload: value }], after: [] },
    }), invalid);
  }
});

test('explicit SYNC Vercel tool steps wait for complete Scenario output and forward slotId', async () => {
  const entered = deferred();
  const release = deferred();
  const inputs: NimiLocalAppTextTurnSpecInput[] = [];
  const executeOptions: Array<NimiLocalAppScenarioExecuteOptions | undefined> = [];
  let executed = 0;
  const unused = async (): Promise<never> => { throw new Error('unexpected operation'); };
  const ai = createNimiLocalAppAIConsumptionClient({
    text: { streamTurn: unused },
    scenario: { execute: async (spec, options) => {
      assert.equal(spec.type, 'text-generate');
      inputs.push(spec as NimiLocalAppTextTurnSpecInput);
      executeOptions.push(options);
      if (inputs.length === 1) {
        entered.resolve();
        await release.promise;
        return { output: { type: 'text-generate', items: [
          { type: 'reasoning-continuity', carrier },
          { type: 'tool-call', toolCall: { id: 'lookup-1', name: 'lookup', arguments: { query: 'diagram' } } },
        ], finishReason: 'tool-calls' }, traceId: 'sync-tool' };
      }
      return { output: { type: 'text-generate', items: [{ type: 'text', text: 'Done.' }], finishReason: 'stop' }, traceId: 'sync-final' };
    } },
    scenarioJobs: { submit: unused, get: unused, subscribe: unused, cancel: unused },
    artifacts: { read: unused, upload: unused, uploadStream: unused },
    voiceAssets: { list: unused, delete: unused },
  });
  const model = createNimiLocalAppVercelLanguageModel({ ai, executionMode: 'sync', slotId: 'fast', timeoutMs: 180_000 });
  const pending = generateText({ model, prompt: 'Draw.', tools: { lookup: tool({ inputSchema: schema, execute: async () => { executed++; return 'shapes'; } }) }, stopWhen: isStepCount(2) });
  await entered.promise;
  assert.equal(executed, 0);
  release.resolve();
  const result = await pending;
  assert.deepEqual(executeOptions.map(options => options?.timeoutMs), [180_000, 180_000]);
  assert.equal(result.text, 'Done.');
  assert.equal(executed, 1);
  assert.deepEqual(executeOptions.map(opt => opt?.selection), [{ slotId: 'fast' }, { slotId: 'fast' }]);
  assert.deepEqual(inputs[1].messages[1].turnItems?.[0], { type: 'output', output: { type: 'reasoning-continuity', carrier } });
  assert.equal(inputs[1].messages[2].turnItems?.[0].type, 'tool-result');
});

test('UI message JSON storage and convertToModelMessages retain opaque continuity', async () => {
  const f = fixture(toolThenText);
  const result = streamText({ model: f.model, prompt: 'Draw.', tools: { lookup: tool({ inputSchema: schema, execute: async () => 'shapes' }) }, stopWhen: isStepCount(1) });
  let final;
  for await (const message of readUIMessageStream({ stream: result.toUIMessageStream() })) final = message;
  assert.ok(final);
  const restored = JSON.parse(JSON.stringify(final));
  assert.ok(restored.parts.some((part: { callProviderMetadata?: unknown }) => part.callProviderMetadata));
  const messages = await convertToModelMessages([{ id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Draw.' }] }, restored]);
  await generateText({ model: f.model, messages, tools: { lookup: tool({ inputSchema: schema }) } });
  assert.deepEqual(f.inputs[1].messages[1].turnItems?.[0], { type: 'output', output: { type: 'reasoning-continuity', carrier } });
  assert.doesNotMatch(restored.parts.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join(''), /AH\/\//);
});

test('framework tool callbacks wait for successful Nimi terminal evidence', async () => {
  const entered = deferred();
  const release = deferred();
  let executed = 0;
  const f = fixture(async function* () {
    yield { type: 'tool-call', sequence: '1', traceId: 'trace', itemIndex: 0, toolCall: { id: 'lookup-1', name: 'lookup', arguments: { query: 'diagram' } } };
    entered.resolve();
    await release.promise;
    throw new Error('model failed before terminal');
  });
  const result = streamText({ model: f.model, prompt: 'Draw.', maxRetries: 0, tools: { lookup: tool({ inputSchema: schema, execute: async () => { executed++; return 'shapes'; } }) } });
  const drain = (async () => { for await (const _ of result.fullStream) { /* consume errors as framework events */ } })();
  const failed = assert.rejects(drain, /model failed before terminal/);
  await entered.promise;
  assert.equal(executed, 0);
  release.resolve();
  await failed;
  assert.equal(executed, 0);
});

test('Vercel binary images use the existing protected App upload before text generation', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace', itemIndex: 0, text: 'Image received.' };
    yield { type: 'completed', sequence: '2', traceId: 'trace', finishReason: 'stop' };
  });
  await generateText({ model: f.model, messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect.' }, { type: 'image', image: new Uint8Array([137, 80, 78, 71]), mediaType: 'image/png' }] }] });
  assert.equal(f.uploads.length, 1);
  assert.deepEqual(f.inputs[0].messages[0].parts?.[1], { type: 'artifact-ref', artifactId: 'uploaded-1', mediaType: 'image/png' });
});

for (const mime of ['audio/wav', 'audio/mpeg', 'video/mp4'] as const) {
  test(`uploads a user ${mime} attachment before dispatching its protected turn`, async () => {
    const f = fixture(async function* () {
      yield { type: 'delta', sequence: '1', traceId: 'trace', itemIndex: 0, text: 'Received.' };
      yield { type: 'completed', sequence: '2', traceId: 'trace', finishReason: 'stop' };
    });
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await generateText({ model: f.model, messages: [{ role: 'user', content: [
      { type: 'file', data: bytes, mediaType: mime, filename: 'practice' },
    ] }] });
    assert.deepEqual(f.uploads, [{ bytes, mimeType: mime }]);
    assert.deepEqual(f.inputs[0].messages[0].parts, [
      { type: 'artifact-ref', artifactId: 'uploaded-1', mediaType: mime, displayName: 'practice' },
    ]);
  });
}

test('uploads multiple user attachments in order on a single turn', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace', itemIndex: 0, text: 'All received.' };
    yield { type: 'completed', sequence: '2', traceId: 'trace', finishReason: 'stop' };
  });
  const imageBytes = new Uint8Array([137, 80, 78, 71]);
  const videoBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  await generateText({
    model: f.model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Compare these.' },
        { type: 'image', image: imageBytes, mediaType: 'image/png' },
        { type: 'file', data: videoBytes, mediaType: 'video/mp4', filename: 'clip.mp4' },
      ],
    }],
  });
  assert.equal(f.uploads.length, 2);
  assert.deepEqual(f.inputs[0].messages[0].parts, [
    { type: 'text', text: 'Compare these.' },
    { type: 'artifact-ref', artifactId: 'uploaded-1', mediaType: 'image/png' },
    { type: 'artifact-ref', artifactId: 'uploaded-2', mediaType: 'video/mp4', displayName: 'clip.mp4' },
  ]);
});

test('rejects other file formats before upload or inference', async () => {
  const f = fixture(async function* () { throw new Error('unexpected dispatch'); });
  await assert.rejects(generateText({ model: f.model, maxRetries: 0, messages: [{ role: 'user', content: [
    { type: 'file', data: new Uint8Array([1]), mediaType: 'application/zip' },
  ] }] }), /user image, WAV, MP3, MP4 or PDF/);
  assert.equal(f.uploads.length, 0);
  assert.equal(f.inputs.length, 0);
});

test('Vercel original PDF files use the existing protected App upload before text generation', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace', itemIndex: 0, text: 'PDF received.' };
    yield { type: 'completed', sequence: '2', traceId: 'trace', finishReason: 'stop' };
  });
  const bytes = new Uint8Array(65_537);
  bytes.set(new TextEncoder().encode('%PDF-1.7\n'));
  for (let index = 9; index < bytes.length - 5; index++) bytes[index] = index % 256;
  bytes.set(new TextEncoder().encode('%%EOF'), bytes.length - 5);
  await generateText({ model: f.model, messages: [{ role: 'user', content: [{ type: 'file', data: bytes, mediaType: 'application/pdf', filename: '设计.pdf' }] }] });
  assert.deepEqual(f.uploads, [{ bytes, mimeType: 'application/pdf' }]);
  assert.deepEqual(f.inputs[0].messages[0].parts?.[0], { type: 'artifact-ref', artifactId: 'uploaded-1', mediaType: 'application/pdf', displayName: '设计.pdf' });
  for (const mediaType of ['application/pdf', 'application/*']) {
    const data = new URL('https://example.invalid/document');
    await assert.rejects(generateText({
      model: f.model,
      maxRetries: 0,
      messages: [{ role: 'user', content: [{ type: 'file', data, mediaType }] }],
      experimental_download: async (files) => files.map((file) => {
        assert.equal(file.isUrlSupportedByModel, true, 'framework would fetch the document');
        return null;
      }),
    }), mediaType === 'application/pdf' ? /PDF input requires original document bytes/ : /image file metadata/);
  }
  assert.equal(f.inputs.length, 1);
  assert.equal(f.uploads.length, 1);
});

test('Local App Vercel adapter accepts slotId shorthand and rejects plaintext http:// URLs without client download', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace', itemIndex: 0, text: 'ok' };
    yield { type: 'completed', sequence: '2', traceId: 'trace', finishReason: 'stop' };
  }, { slotId: 'fast' });
  await generateText({ model: f.model, prompt: 'ping' });
  assert.deepEqual(f.inputs[0]?.selection, { slotId: 'fast' });

  await assert.rejects(generateText({
    model: f.model,
    maxRetries: 0,
    messages: [{ role: 'user', content: [{ type: 'file', data: new URL('http://example.invalid/pic.png'), mediaType: 'image/png' }] }],
    experimental_download: async (files) => files.map((file) => {
      assert.equal(file.isUrlSupportedByModel, true, 'framework must NOT download plaintext http:// URLs client-side');
      return null;
    }),
  }), /plaintext http:\/\/ URLs are rejected/u);
  assert.equal(f.inputs.length, 1);
  assert.equal(f.uploads.length, 0);
});

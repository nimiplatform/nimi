import assert from 'node:assert/strict';
import test from 'node:test';
import { createNimiLocalAppTextModel } from './local-app-model';
import { createNimiLocalAppAIConsumptionClient, type NimiLocalAppScenarioExecuteShellSpec, type NimiLocalAppScenarioExecuteOptions } from '../app/local-app-runtime-platform-ai';
import type { NimiLocalAppTextTurnInput } from '../app/local-app-text';
import { filePart, textPart } from '../contracts';
import { createNimiError, isNimiError } from '../../types';

function fixture(events: () => AsyncIterable<unknown>, onCancel: () => void = () => {}, executeOutput?: unknown) {
  const inputs: NimiLocalAppTextTurnInput[] = [];
  const executions: { spec: NimiLocalAppScenarioExecuteShellSpec; options?: NimiLocalAppScenarioExecuteOptions }[] = [];
  let canceled = 0;
  const unused = async (): Promise<never> => { throw new Error('unused fixture operation'); };
  const ai = createNimiLocalAppAIConsumptionClient({
    text: { streamTurn: async (input) => {
      inputs.push(input);
      return { events: events(), cancel: async () => { canceled++; onCancel(); } };
    } },
    scenario: { execute: executeOutput === undefined ? unused : async (spec, options) => { executions.push({ spec, options }); return executeOutput; } },
    scenarioJobs: { submit: unused, get: unused, subscribe: unused, cancel: unused },
    artifacts: { read: unused, upload: unused },
    voiceAssets: { list: unused, delete: unused },
  });
  return { ai, model: createNimiLocalAppTextModel(ai), inputs, executions, canceled: () => canceled };
}

const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Search.' }] };
const tool = { name: 'search', inputSchema: { type: 'object' } };
const call = { id: 'call-1', name: 'search', arguments: { query: 'Nimi', token: 'business data' } };

test('model deadlines follow the current tool declaration on both carriers', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'stream', itemIndex: 0, text: 'Answer.' };
    yield { type: 'completed', sequence: '2', traceId: 'stream', finishReason: 'stop' };
  }, undefined, { output: { type: 'text-generate', items: [{ type: 'text', text: 'Answer.' }], finishReason: 'stop' }, traceId: 'sync' });
  for (const executionMode of ['stream', 'sync'] as const) {
    const model = createNimiLocalAppTextModel(f.ai, { executionMode, timeoutMs: 300_000 });
    await assert.rejects(model.generateText({ messages: [user] }), /timeoutMs/);
    await model.generateText({ messages: [user], tools: [tool] });
  }
  assert.deepEqual(f.inputs.map(input => input.timeoutMs), [300_000]);
  assert.deepEqual(f.executions.map(call => call.options?.timeoutMs), [300_000]);
  assert.ok(!Object.hasOwn(f.executions[0]!.spec, 'timeoutMs'));
});

test('Local App text usage stays absent or reported through stream and sync model bindings', async () => {
  for (const usage of [undefined, { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, { promptTokens: 7, completionTokens: 2, totalTokens: 9 }]) {
    const f = fixture(async function* () {
      yield { type: 'delta', sequence: '1', traceId: 'usage', itemIndex: 0, text: 'Answer.' };
      yield { type: 'completed', sequence: '2', traceId: 'usage', finishReason: 'stop', ...(usage ? { usage } : {}) };
    }, undefined, { output: { type: 'text-generate', items: [{ type: 'text', text: 'Answer.' }], finishReason: 'stop', ...(usage ? { usage } : {}) }, traceId: 'usage' });
    for (const executionMode of ['stream', 'sync'] as const) {
      const result = await createNimiLocalAppTextModel(f.ai, { executionMode }).generateText({ messages: [user] });
      assert.deepEqual(result.usage, usage);
    }
  }
  for (const usage of [{ promptTokens: -1, completionTokens: 2, totalTokens: 1 }, { promptTokens: 7, completionTokens: 2, totalTokens: 0 }]) {
    const f = fixture(async function* () {
      yield { type: 'delta', sequence: '1', traceId: 'usage', itemIndex: 0, text: 'Answer.' };
      yield { type: 'completed', sequence: '2', traceId: 'usage', finishReason: 'stop', usage };
    });
    await assert.rejects(f.model.generateText({ messages: [user] }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  }
});

test('Local App preserves resolved tool history after the tool is removed', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'replay', itemIndex: 0, text: 'Understood.' };
    yield { type: 'completed', sequence: '2', traceId: 'replay', finishReason: 'stop' };
  });
  const output = { type: 'output' as const, output: { type: 'tool-call' as const, toolCall: call } };
  const result = { type: 'tool-result' as const, toolResult: {
    toolCallId: call.id, toolName: call.name, isError: true, result: 'Invalid arguments.',
  } };
  const history = { role: 'assistant' as const, content: [] };
  await f.model.generateText({ messages: [user, { ...history, turnItems: [output, result] }] });
  assert.deepEqual(f.inputs[0]?.messages[1]?.turnItems, [output, result]);
  for (const turnItems of [[output], [output, result, result]]) {
    await assert.rejects(f.model.generateText({ messages: [user, { ...history, turnItems }] }), {
      reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID',
    });
  }
  assert.equal(f.inputs.length, 1);
});

test('Local App reasoning omission, explicit controls and ordered summaries use the formal model contract', async () => {
  const carrier = { kind: 'openai.responses.encrypted-reasoning', version: 1, payload: [1, 2, 3] };
  const f = fixture(async function* () {
    yield { type: 'reasoning-summary', sequence: '1', traceId: 'summary', itemIndex: 0, text: 'Part one', itemCompleted: false };
    yield { type: 'reasoning-summary', sequence: '2', traceId: 'summary', itemIndex: 0, text: '', itemCompleted: true };
    yield { type: 'reasoning-summary', sequence: '3', traceId: 'summary', itemIndex: 1, text: 'Part two', itemCompleted: true };
    yield { type: 'reasoning-continuity', sequence: '4', traceId: 'summary', itemIndex: 2, carrier };
    yield { type: 'delta', sequence: '5', traceId: 'summary', itemIndex: 3, text: 'Final answer' };
    yield { type: 'completed', sequence: '6', traceId: 'summary', finishReason: 'stop' };
  });
  const reasoning = { activation: 'required' as const, effort: 'xhigh' as const, presentation: 'summary' as const };
  const result = await f.model.generateText({ messages: [user], parameters: { reasoning } });
  assert.equal(result.text, 'Final answer');
  assert.equal(result.reasoningSummary, 'Part onePart two');
  assert.deepEqual(result.outputItems?.map((item) => item.type), ['reasoning-summary', 'reasoning-summary', 'reasoning-continuity', 'text']);
  assert.deepEqual(f.inputs[0]?.reasoning, reasoning);
  await assert.rejects(f.model.generateText({ messages: [user] }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  assert.equal(f.inputs[1]?.reasoning, undefined);
  const off = fixture(async function* () {
    yield { type: 'failed', sequence: '1', traceId: 'off', reasonCode: 'AI_TEXT_BEHAVIOR_UNSUPPORTED', actionHint: '' };
  });
  await assert.rejects(off.model.generateText({ messages: [user], parameters: { reasoning: { activation: 'disabled' } } }), { reasonCode: 'AI_TEXT_BEHAVIOR_UNSUPPORTED' });
  assert.deepEqual(off.inputs[0]?.reasoning, { activation: 'disabled' });
});

test('App initiation keeps system and assistant context without inventing a user turn', async () => {
  for (const executionMode of ['stream', 'sync'] as const) {
    const f = fixture(async function* () {
      yield { type: 'delta', sequence: '1', traceId: 'initiation', itemIndex: 0, text: '继续。' };
      yield { type: 'completed', sequence: '2', traceId: 'initiation', finishReason: 'stop' };
    }, undefined, { output: { type: 'text-generate', items: [{ type: 'text', text: '继续。' }], finishReason: 'stop' }, traceId: 'initiation' });
    const model = createNimiLocalAppTextModel(f.ai, { executionMode });
    const system = { role: 'system' as const, content: [textPart('角色和场景规则')] };
    const assistant = { role: 'assistant' as const, content: [], turnItems: [{ type: 'output' as const, output: { type: 'text' as const, text: '  我在邮局等你。\n' } }] };
    for (const messages of [[system], [assistant], [system, assistant]]) await model.generateText({ messages });
    const inputs = executionMode === 'sync' ? f.executions.map(value => value.spec as NimiLocalAppTextTurnInput) : f.inputs;
    assert.deepEqual(inputs.map(input => input.messages.map(message => message.role)), [['system'], ['assistant'], ['system', 'assistant']]);
    assert.equal(inputs[2].messages[1].turnItems?.[0].type, 'output');
    assert.deepEqual(inputs[2].messages[1].turnItems, assistant.turnItems);
    await assert.rejects(model.generateText({ messages: [] }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
    await assert.rejects(model.generateText({ messages: [{ role: 'assistant', content: [], turnItems: [{ type: 'output', output: { type: 'reasoning-continuity', carrier: { kind: 'test.encrypted', version: 1, payload: new Uint8Array([1]) } } }] }] }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
    assert.equal(executionMode === 'sync' ? f.executions.length : f.inputs.length, 3);
  }
});

test('explicit SYNC uses Scenario execution and preserves ordered tool continuity and request controls', async () => {
  const carrier = { kind: 'test.encrypted', version: 1, payload: [0, 127, 255] };
  const f = fixture(async function* () { throw new Error('SYNC must not open a text stream'); }, undefined, {
    output: { type: 'text-generate', items: [{ type: 'reasoning-continuity', carrier }, { type: 'text', text: 'Searching. ' }, { type: 'tool-call', toolCall: call }], finishReason: 'tool-calls' },
    traceId: 'sync-step',
  });
  const signal = new AbortController().signal;
  const model = createNimiLocalAppTextModel(f.ai, { executionMode: 'sync' });
  const result = await model.generateText({ messages: [user], tools: [tool], toolChoice: 'required', parameters: { maxTokens: 100 }, signal });
  assert.equal(f.inputs.length, 0);
  assert.equal(f.executions.length, 1);
  assert.equal(f.executions[0].spec.type, 'text-generate');
  assert.ok(f.executions[0].options?.signal instanceof AbortSignal);
  assert.equal(f.executions[0].options?.signal?.aborted, false);
  assert.equal((f.executions[0].spec as NimiLocalAppTextTurnInput).maxTokens, 100);
  assert.equal(result.text, 'Searching. ');
  assert.deepEqual(result.toolCalls, [call]);
  assert.deepEqual(result.outputItems?.[0], { type: 'reasoning-continuity', carrier: { ...carrier, payload: new Uint8Array(carrier.payload) } });
  const format = { type: 'json-schema' as const, strict: true, schema: { type: 'object' } };
  await model.generateText({ messages: [user], responseFormat: format });
  assert.deepEqual((f.executions[1].spec as NimiLocalAppTextTurnInput).responseFormat, format);
});

test('explicit SYNC carries reasoning and preserves summary before continuity and final text', async () => {
  const carrier = { kind:'openai.responses.encrypted-reasoning',version:1,payload:[1,2,3] };
  const reasoning = { activation:'required' as const,effort:'xhigh' as const,presentation:'summary' as const };
  const f = fixture(async function* () { throw new Error('SYNC must not open a stream'); },undefined,{
    output:{type:'text-generate',items:[{type:'reasoning-summary',text:'Part one'},{type:'reasoning-summary',text:'Part two'},{type:'reasoning-continuity',carrier},{type:'text',text:'Final'}],finishReason:'stop'},traceId:'sync-reasoning',
  });
  const model=createNimiLocalAppTextModel(f.ai,{executionMode:'sync'});
  const result=await model.generateText({messages:[user],parameters:{reasoning}});
  assert.equal(result.text,'Final');
  assert.equal(result.reasoningSummary,'Part onePart two');
  assert.deepEqual(result.outputItems?.map(i=>i.type),['reasoning-summary','reasoning-summary','reasoning-continuity','text']);
  assert.deepEqual((f.executions[0].spec as NimiLocalAppTextTurnInput).reasoning,reasoning);
  const events=[];
  for await(const event of await model.streamText!({messages:[user],parameters:{reasoning}})) events.push(event);
  assert.deepEqual(events.filter(e=>'itemIndex' in e).map(e=>e.itemIndex),[0,1,2,3]);
  assert.equal(events[0].type,'reasoning-summary-delta');
  assert.equal('itemCompleted' in events[0] && events[0].itemCompleted,true);
  assert.equal(f.inputs.length,0);
});

test('SYNC abort settles before a late Scenario result and emits no partial tool batch', async () => {
  let release!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => { release = resolve; });
  const f = fixture(async function* () { throw new Error('must not fall back to STREAM'); }, undefined, pending);
  const controller = new AbortController();
  const model = createNimiLocalAppTextModel(f.ai, { executionMode: 'sync' });
  const observed: unknown[] = [];
  const drain = (async () => { for await (const event of await model.streamText!({ messages: [user], tools: [tool], signal: controller.signal })) observed.push(event); })();
  await Promise.resolve();
  assert.equal(f.executions.length, 1);
  controller.abort();
  await assert.rejects(drain, { reasonCode: 'OPERATION_ABORTED' });
  assert.equal(f.executions[0].options?.signal?.aborted, true);
  release({ output: { type: 'text-generate', items: [{ type: 'tool-call', toolCall: call }], finishReason: 'tool-calls' }, traceId: 'late-sync' });
  await Promise.resolve();
  assert.deepEqual(observed, []);
  assert.equal(f.inputs.length, 0);
});

test('a SYNC refusal is preserved without retrying a streamed transport', async () => {
  const f = fixture(async function* () { throw new Error('unexpected STREAM'); }, undefined, Promise.reject(Object.assign(new Error('mode refused'), { reasonCode: 'ai-text-behavior-unsupported' })));
  const model = createNimiLocalAppTextModel(f.ai, { executionMode: 'sync' });
  await assert.rejects(model.generateText({ messages: [user] }), { reasonCode: 'ai-text-behavior-unsupported' });
  assert.equal(f.executions.length, 1);
  assert.equal(f.inputs.length, 0);
});

test('Local App owned audio, video and PDF references preserve ordered content without inline or URI bypass', async () => {
  for (const mediaType of ['audio/wav', 'audio/mpeg', 'video/mp4', 'application/pdf']) {
    const f = fixture(async function* () {
      yield { type: 'delta', sequence: '1', traceId: 'owned-media', itemIndex: 0, text: 'Observed.' };
      yield { type: 'completed', sequence: '2', traceId: 'owned-media', finishReason: 'stop' };
    });
    await f.model.generateText({ messages: [{ role: 'user', content: [textPart('Inspect '), { type: 'artifact-ref', artifactId: 'owned-media', mediaType }, textPart(' briefly.')] }] });
    assert.deepEqual(f.inputs[0]?.messages[0]?.parts, [{ type: 'text', text: 'Inspect ' }, { type: 'artifact-ref', artifactId: 'owned-media', mediaType }, { type: 'text', text: ' briefly.' }]);
  }
});

test('Local App model preserves positioned system instructions and keeps the other input bounds', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'positioned-system', itemIndex: 0, text: 'Reply' };
    yield { type: 'completed', sequence: '2', traceId: 'positioned-system', finishReason: 'stop' };
  });
  await f.model.generateText({ messages: [
    { role: 'system', content: [textPart('Character rules')] },
    { role: 'system', content: [textPart('World information')] },
    user,
    { role: 'assistant', content: [], turnItems: [{ type: 'output', output: { type: 'text', text: 'The door opened.' } }] },
    { role: 'system', content: [textPart('  作者注：保持场景。\n')] },
  ] });
  assert.deepEqual(f.inputs[0].messages.map(m => [m.role, m.text]), [
    ['system', 'Character rules'], ['system', 'World information'], ['user', 'Search.'],
    ['assistant', ''], ['system', '  作者注：保持场景。\n'],
  ]);
  await assert.rejects(f.model.generateText({ messages: [{ role: 'system', content: [textPart('   ')] }] }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  await assert.rejects(f.model.generateText({ messages: Array.from({ length: 129 }, () => user) }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  assert.equal(f.inputs.length, 1);
});

test('Local App image input preserves user part order alongside tools and schema controls', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'image-input', itemIndex: 0, text: '{"valid":true}' };
    yield { type: 'completed', sequence: '2', traceId: 'image-input', finishReason: 'stop' };
  });
  const responseFormat = { type: 'json-schema' as const, schema: { type: 'object', properties: { valid: { type: 'boolean' } }, required: ['valid'], additionalProperties: false } };
  await f.model.generateText({
    messages: [{ role: 'user', content: [
      textPart('Compare '), filePart('image/png', 'https://example.com/first.png'),
      textPart(' with '), { type: 'artifact-ref', artifactId: 'uploaded-second', mediaType: 'image/png', displayName: 'Second diagram' },
    ] }],
    responseFormat,
  });
  assert.deepEqual(f.inputs[0].messages, [{ role: 'user', text: '', parts: [
    { type: 'text', text: 'Compare ' }, { type: 'image-url', url: 'https://example.com/first.png' },
    { type: 'text', text: ' with ' }, { type: 'artifact-ref', artifactId: 'uploaded-second', mediaType: 'image/png', displayName: 'Second diagram' },
  ] }]);
  assert.deepEqual(f.inputs[0].responseFormat, responseFormat);
});

test('Local App image input rejects inline media, non-image files and non-user media before transport', async () => {
  for (const content of [
    [filePart('image/png', 'data:image/png;base64,AAAA')],
    [filePart('image/png', '/tmp/image.png')],
    [filePart('audio/wav', 'https://example.com/audio.wav')],
    [{ type: 'artifact-ref' as const, localArtifactId: 'private-local-id', mediaType: 'image/png' }],
  ]) {
    const f = fixture(async function* () { throw new Error('must not open'); });
    await assert.rejects(f.model.generateText({ messages: [{ role: 'user', content }] }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
    assert.equal(f.inputs.length, 0);
  }
  const f = fixture(async function* () { throw new Error('must not open'); });
  await assert.rejects(f.model.generateText({ messages: [{ role: 'system', content: [filePart('image/png', 'https://example.com/image.png')] }] }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  assert.equal(f.inputs.length, 0);
});

for (const carrier of [
  { kind: 'test.encrypted', version: 1, payload: [0, 127, 255] },
  { kind: 'glm.chat.native-reasoning-replay.glm-5.3', version: 1, payload: Array.from(new TextEncoder().encode('  native 原文\r\n😀 ')) },
  ...[78_269, 131_072].map(length => ({
    kind: 'test.opaque.' + length, version: 1, payload: Array.from({ length }, (_, i) => i % 256),
  })),
]) test(`native continuity ${carrier.kind} survives JSON and the next turn without becoming visible text`, async () => {
  const f = fixture(async function* () {
    yield { type: 'reasoning-continuity', sequence: '1', traceId: 'trace-continuity', itemIndex: 0, carrier };
    yield { type: 'tool-call', sequence: '2', traceId: 'trace-continuity', itemIndex: 1, toolCall: call };
    yield { type: 'completed', sequence: '3', traceId: 'trace-continuity', finishReason: 'tool-calls' };
  });
  const first = await f.model.generateText({ messages: [user], tools: [tool] });
  assert.deepEqual(first.outputItems?.[0], { type: 'reasoning-continuity', carrier: { ...carrier, payload: new Uint8Array(carrier.payload) } });
  assert.equal(first.text, '');
  await f.model.generateText({ messages: [user, { role: 'assistant', content: [], turnItems: [
    ...first.outputItems!.map((output) => ({ type: 'output' as const, output })),
    { type: 'tool-result', toolResult: { toolCallId: call.id, toolName: call.name, result: 'found' } },
  ] }], tools: [tool] });
  assert.deepEqual(f.inputs[1].messages[1].turnItems?.[0], { type: 'output', output: { type: 'reasoning-continuity', carrier } });
});

test('invalid or carrier-only output cannot complete a Local App step', async () => {
  for (const payload of [[1], [], [256]]) {
    const f = fixture(async function* () {
      yield { type: 'reasoning-continuity', sequence: '1', traceId: 'trace-continuity', itemIndex: 0, carrier: { kind: 'test', version: 1, payload } };
      yield { type: 'completed', sequence: '2', traceId: 'trace-continuity', finishReason: 'stop' };
    });
    await assert.rejects(f.model.generateText({ messages: [user] }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  }
});

test('a larger continuity budget does not raise text delta or serialized request limits', async () => {
  const carrier = { kind: 'native', version: 1, payload: Array(131_073).fill(255) };
  const f = fixture(async function* () {
    yield { type: 'reasoning-continuity', sequence: '1', traceId: 'over', itemIndex: 0, carrier };
    yield { type: 'delta', sequence: '2', traceId: 'over', itemIndex: 1, text: 'answer' };
    yield { type: 'completed', sequence: '3', traceId: 'over', finishReason: 'stop' };
  });
  await assert.rejects(f.model.generateText({ messages: [user] }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
  const item = { type: 'output', output: { type: 'reasoning-continuity', carrier } } as const;
  const answer = { type: 'output', output: { type: 'text', text: 'answer' } } as const;
  const replay = () => f.ai.text.streamTurn({ messages: [{ role: 'assistant', text: '', turnItems: [item, answer] }] });
  await assert.rejects(replay(), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  carrier.payload.pop();
  await (await replay()).cancel();
  await assert.rejects(f.ai.text.streamTurn({ messages: [{
    role: 'assistant', text: '', turnItems: [item, item, answer],
  }] }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  assert.equal(f.inputs.length, 2);
  const largeText = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'limit', itemIndex: 0, text: 'x'.repeat(65_537) };
    yield { type: 'completed', sequence: '2', traceId: 'limit', finishReason: 'stop' };
  });
  await assert.rejects(largeText.model.generateText({ messages: [user] }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
});

test('sync and streamed output preserve native content after JSON representation expands', async () => {
  const payload = new TextEncoder().encode(JSON.stringify({
    type: 'reasoning', id: 'rs_budget', encrypted_content: 'A'.repeat(60 * 1024), summary: [],
  }));
  const carrier = { kind: 'openai_chatgpt_plan.responses.encrypted-reasoning', version: 1, payload: Array.from(payload) };
  // Runtime/native retain this compact numeric spelling. The JSON projection
  // carries the same values, whose JS serialization uses much longer decimals.
  const rawArguments = `{"values":[${Array(16 * 1024).fill('1e20').join(',')}]}`;
  const text = 'x'.repeat(100 * 1024);
  for (const toolCall of [call, { ...call, arguments: JSON.parse(rawArguments) }]) {
    const items = [{ type: 'reasoning-continuity', carrier }, { type: 'tool-call', toolCall }, { type: 'text', text }];
    const f = fixture(async function* () {
      let sequence = 0;
      yield { type: 'reasoning-continuity', sequence: String(++sequence), traceId: 'trace-budget', itemIndex: 0, carrier };
      yield { type: 'tool-call', sequence: String(++sequence), traceId: 'trace-budget', itemIndex: 1, toolCall };
      for (let offset = 0; offset < text.length; offset += 64 * 1024) {
        yield { type: 'delta', sequence: String(++sequence), traceId: 'trace-budget', itemIndex: 2, text: text.slice(offset, offset + 64 * 1024) };
      }
      yield { type: 'completed', sequence: String(++sequence), traceId: 'trace-budget', finishReason: 'tool-calls' };
    }, undefined, { output: { type: 'text-generate', items, finishReason: 'tool-calls' }, traceId: 'trace-budget' });
    const sync = await f.ai.scenario.execute({ type: 'text-generate', messages: [{ role: 'user', text: 'Answer.' }], tools: [tool] });
    assert.equal(sync.output.type, 'text-generate');
    assert.deepEqual(sync.output.type === 'text-generate' && sync.output.items, items);
    const streamed = await f.model.generateText({ messages: [user], tools: [tool] });
    assert.equal(streamed.text, text);
    assert.deepEqual(streamed.toolCalls, [toolCall]);
  }
});

test('sync output rejects an individually oversized text item', async () => {
  const f = fixture(async function* () {}, undefined, { output: {
    type: 'text-generate', items: [{ type: 'text', text: 'x'.repeat(256 * 1024 + 1) }], finishReason: 'stop',
  }, traceId: 'trace-size' });
  await assert.rejects(f.ai.scenario.execute({ type: 'text-generate', messages: [{ role: 'user', text: 'Answer.' }] }), { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' });
});

test('Local App model preserves common tool values without executing callbacks', async () => {
  const f = fixture(async function* () {
    yield { type: 'tool-call', sequence: '1', traceId: 'trace-1', itemIndex: 0, toolCall: call };
    yield { type: 'completed', sequence: '2', traceId: 'trace-1', finishReason: 'tool-calls' };
  });
  let executions = 0;
  const result = await f.model.generateText({ messages: [user], tools: [{ ...tool, execute: () => { executions++; return null; } }] });
  assert.equal(f.model.model.modelId, 'text.generate');
  assert.deepEqual(result.toolCalls, [call]);
  assert.deepEqual(result.outputItems, [{ type: 'tool-call', toolCall: call }]);
  assert.equal(result.finishReason, 'tool-calls');
  assert.equal(executions, 0);
  assert.deepEqual(f.inputs[0].tools, [{ type: 'function', ...tool }]);
  assert.equal(f.canceled(), 1);
});

test('later explicit ordered results remain paired to the original tool call', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace-2', itemIndex: 0, text: 'Answer.' };
    yield { type: 'completed', sequence: '2', traceId: 'trace-2', finishReason: 'stop' };
  });
  const turnItems = [
    { type: 'output' as const, output: { type: 'tool-call' as const, toolCall: call } },
    { type: 'tool-result' as const, toolResult: { toolCallId: call.id, toolName: call.name, result: { items: ['source'] } } },
  ];
  const result = await f.model.generateText({ messages: [user, { role: 'assistant', content: [], turnItems }], tools: [tool], toolChoice: 'none' });
  assert.equal(result.text, 'Answer.');
  assert.deepEqual(f.inputs[0].messages[1].turnItems, turnItems);
  assert.equal(f.inputs[0].toolChoice, 'none');
});

test('structured response constraints reach the formal text carrier', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace-json', itemIndex: 0, text: '{"answer":1}' };
    yield { type: 'completed', sequence: '2', traceId: 'trace-json', finishReason: 'stop' };
  });
  const responseFormat = { type: 'json-schema' as const, schema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] }, strict: true };
  await f.model.generateText({ messages: [user], responseFormat });
  assert.deepEqual(f.inputs[0].responseFormat, responseFormat);
});

test('Local App model preserves a structured configuration conflict before dispatch', async () => {
  const reason = 'ai-config-revision-conflict';
  for (const structured of [true, false]) {
    const failure = new Error(reason);
    if (structured) Object.assign(failure, { reasonCode: reason, retryable: false });
    const model = createNimiLocalAppTextModel({ text: { async streamTurn() { throw failure; } } });
    await assert.rejects(model.generateText({ messages: [user] }), (error: unknown) => {
      assert.ok(isNimiError(error));
      if (structured) {
        assert.equal(error.reasonCode, reason);
        assert.equal(error.message, reason);
        assert.equal(error.interruption, undefined);
      } else {
        assert.equal(error.interruption?.resubmitDisposition, 'outcome-uncertain');
        assert.match(error.message, /charges/);
      }
      return true;
    });
  }
});

test('abort closes the active carrier and projects OUTCOME_UNCERTAIN alongside cancel cause', async () => {
  const waiting = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace-cancel', itemIndex: 0, text: 'Partial' };
    waiting.resolve();
    await closed.promise;
  }, () => closed.resolve());
  const controller = new AbortController();
  const pending = f.model.generateText({ messages: [user], signal: controller.signal });
  await waiting.promise;
  controller.abort();
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'OPERATION_ABORTED');
    assert.equal(error.retryable, false);
    assert.equal(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
    assert.deepEqual(error.interruption, { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' });
    assert.match(error.message, /charges/i);
    assert.equal((error.cause as { name?: string })?.name, 'AbortError');
    return true;
  });
  assert.equal(f.inputs.length, 1);
  assert.equal(f.canceled(), 1);
});

test('pre-dispatch abort rejects cleanly without transport call or cloud billing notice in stream and sync modes', async () => {
  for (const executionMode of ['stream', 'sync'] as const) {
    const f = fixture(async function* () { throw new Error('must not open stream'); }, undefined, {
      output: { type: 'text-generate', items: [{ type: 'text', text: 'never' }], finishReason: 'stop' },
      traceId: 'never',
    });
    const model = createNimiLocalAppTextModel(f.ai, { executionMode });
    const controller = new AbortController();
    const reason = new Error('User canceled before submit');
    controller.abort(reason);
    await assert.rejects(model.generateText({ messages: [user], signal: controller.signal }), (error: unknown) => {
      assert.ok(isNimiError(error));
      assert.equal(error.reasonCode, 'OPERATION_ABORTED');
      assert.equal(error.retryable, false);
      assert.equal(error.interruption, undefined);
      assert.notEqual(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
      assert.doesNotMatch(error.message, /charges|cloud/i);
      assert.equal(error.cause, reason);
      return true;
    });
    assert.equal(f.inputs.length, 0);
    assert.equal(f.executions.length, 0);
  }
});

test('post-first-chunk abort preserves underlying outcome-uncertain instead of downgrading to plain AbortError', async () => {
  const waiting = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const interruption = { cause: 'unspecified' as const, resubmitDisposition: 'outcome-uncertain' as const };
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace-post-delta', itemIndex: 0, text: 'First chunk' };
    waiting.resolve();
    await closed.promise;
    throw createNimiError({
      message: 'Upstream cloud stream disconnected',
      reasonCode: 'AI_STREAM_BROKEN',
      actionHint: 'confirm_outcome_and_charges_before_new_request',
      traceId: 'trace-post-delta',
      source: 'runtime',
      interruption,
      retryable: false,
    });
  }, () => closed.resolve());
  const controller = new AbortController();
  const reason = new Error('User pressed stop');
  const pending = f.model.generateText({ messages: [user], signal: controller.signal });
  await waiting.promise;
  controller.abort(reason);
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'AI_STREAM_BROKEN');
    assert.equal(error.traceId, 'trace-post-delta');
    assert.equal(error.retryable, false);
    assert.equal(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
    assert.deepEqual(error.interruption, interruption);
    assert.equal(error.details?.canceled, true);
    assert.equal(error.details?.cancelReason, 'User pressed stop');
    assert.equal(error.cause, reason);
    assert.match(error.message, /charges/i);
    return true;
  });
  assert.equal(f.inputs.length, 1);
  assert.equal(f.canceled(), 1);
});

test('SYNC post-dispatch abort projects OUTCOME_UNCERTAIN with cancel cause and zero auto-replay', async () => {
  const pendingExec = new Promise<unknown>(() => undefined);
  const f = fixture(async function* () { throw new Error('unused'); }, undefined, pendingExec);
  const model = createNimiLocalAppTextModel(f.ai, { executionMode: 'sync' });
  const controller = new AbortController();
  const reason = new Error('Stop sync generation');
  const pending = model.generateText({ messages: [user], signal: controller.signal });
  await Promise.resolve();
  assert.equal(f.executions.length, 1);
  controller.abort(reason);
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'OPERATION_ABORTED');
    assert.equal(error.retryable, false);
    assert.equal(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
    assert.deepEqual(error.interruption, { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' });
    assert.equal(error.cause, reason);
    assert.match(error.message, /charges/i);
    return true;
  });
  assert.equal(f.executions.length, 1);
});

test('failed Local App text generation preserves its Runtime trace', async () => {
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace-failed-json', itemIndex: 0, text: '{"partial":' };
    yield { type: 'failed', sequence: '2', traceId: 'trace-failed-json', reasonCode: 'ai-output-invalid', actionHint: 'inspect_reason_code_and_retry_with_corrected_request' };
  });
  await assert.rejects(f.model.generateText({ messages: [user], responseFormat: { type: 'json-object' } }), {
    reasonCode: 'ai-output-invalid', traceId: 'trace-failed-json', retryable: false,
  });
  assert.equal(f.canceled(), 1);
});

test('content refusal preserves the original input error and rejects a tool batch after open text', async () => {
  const f = fixture(async function* () {
    yield { type: 'tool-call', sequence: '1', traceId: 'risk-trace', itemIndex: 0, toolCall: call };
    yield { type: 'delta', sequence: '2', traceId: 'risk-trace', itemIndex: 1, text: 'partial' };
    yield { type: 'failed', sequence: '3', traceId: 'risk-trace', reasonCode: 'ai-content-filter-blocked', actionHint: 'provide_redacted_content_or_change_context' };
  });
  await assert.rejects(f.model.generateText({ messages: [user], tools: [tool] }), {
    reasonCode: 'ai-content-filter-blocked', traceId: 'risk-trace', retryable: false,
  });
  assert.equal(f.inputs.length, 1);
  assert.equal(f.canceled(), 1);
  const refusal = createNimiError({ reasonCode: 'ai-content-filter-blocked', message: 'content filtering blocked this request or response', retryable: false });
  let opens = 0;
  const inputModel = createNimiLocalAppTextModel({ ...f.ai, text: { ...f.ai.text, streamTurn: async () => { opens++; throw refusal; } } });
  await assert.rejects(inputModel.generateText({ messages: [user] }), error => error === refusal);
  assert.equal(opens, 1);
});

test('failed text keeps interruption and trace when closing the carrier also fails', async () => {
  const cleanup = new Error('Host unavailable during close');
  const interruption = { cause: 'runtime-restart', resubmitDisposition: 'outcome-uncertain' };
  const f = fixture(async function* () {
    yield { type: 'failed', sequence: '1', traceId: 'trace-interrupted', reasonCode: 'ai-execution-interrupted', actionHint: 'inspect original work', interruption };
  }, () => { throw cleanup; });
  await assert.rejects(f.model.generateText({ messages: [user] }), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'ai-execution-interrupted');
    assert.equal(error.traceId, 'trace-interrupted');
    assert.deepEqual(error.interruption, interruption);
    assert.equal(error.retryable, false);
    assert.equal(error.cause, error.errors[0]);
    assert.equal(error.errors[1], cleanup);
    assert.equal(error.errors.length, 2);
    return true;
  });
  assert.equal(f.canceled(), 1);
});

for (const kind of ['transport', 'projection'] as const) {
  test(`text ${kind} failure survives both SDK cleanup layers`, async () => {
    const primary = createNimiError({ message: 'Transport lost', reasonCode: 'TEST_TRANSPORT_LOST', traceId: 'original-trace', source: 'sdk' });
    const cleanup = new Error('Host close rejected');
    const f = fixture(async function* () {
      if (kind === 'transport') throw primary;
      yield { type: 'delta', sequence: '2', traceId: 'trace-invalid', text: 'out of order', itemIndex: 0 };
    }, () => { throw cleanup; });
    await assert.rejects(f.model.generateText({ messages: [user] }), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.ok(isNimiError(error));
      assert.equal(error.reasonCode, kind === 'transport' ? primary.reasonCode : 'SDK_LOCAL_APP_PROJECTION_INVALID');
      if (kind === 'transport') {
        assert.equal(error.traceId, primary.traceId);
        assert.equal(error.retryable, false);
        assert.equal(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
        assert.deepEqual(error.interruption, { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' });
        assert.equal((error.cause as { cause?: unknown })?.cause, primary);
      } else assert.match(error.message, /sequence/);
      assert.equal(error.errors.length, 2);
      assert.equal(error.errors[1], cleanup);
      return true;
    });
    assert.equal(f.canceled(), 1);
  });
}

test('abort retains its original cause and OUTCOME_UNCERTAIN together with a rejected close', async () => {
  const waiting = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const reason = new Error('User stopped the request');
  const cleanup = new Error('Host close rejected');
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace-abort', itemIndex: 0, text: 'Partial' };
    waiting.resolve();
    await closed.promise;
  }, () => { closed.resolve(); throw cleanup; });
  const controller = new AbortController();
  const result = f.model.generateText({ messages: [user], signal: controller.signal });
  await waiting.promise;
  controller.abort(reason);
  await assert.rejects(result, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'OPERATION_ABORTED');
    assert.equal(error.retryable, false);
    assert.equal(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
    assert.deepEqual(error.interruption, { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' });
    assert.match(error.message, /charges/i);
    assert.equal((error.cause as { cause?: unknown })?.cause, reason);
    assert.equal(error.errors.length, 2);
    assert.equal(error.errors[0], error.cause);
    assert.equal(error.errors[1], cleanup);
    return true;
  });
  assert.equal(f.canceled(), 1);
});

test('cleanup failure remains an error when generation has no primary failure', async () => {
  const cleanup = new Error('Host close rejected');
  const f = fixture(async function* () {
    yield { type: 'delta', sequence: '1', traceId: 'trace-success', itemIndex: 0, text: 'Complete' };
    yield { type: 'completed', sequence: '2', traceId: 'trace-success', finishReason: 'stop' };
  }, () => { throw cleanup; });
  await assert.rejects(f.model.generateText({ messages: [user] }), error => error === cleanup);
  assert.equal(f.canceled(), 1);
});

for (const scenario of ['sequence', 'terminal'] as const) {
  test(`Local App text stream rejects an invalid ${scenario}`, async () => {
    const f = fixture(async function* () {
      yield { type: 'delta', sequence: '1', traceId: 'trace-invalid', itemIndex: 0, text: 'Partial' };
      if (scenario === 'sequence') yield { type: 'completed', sequence: '3', traceId: 'trace-invalid', finishReason: 'stop' };
    });
    await assert.rejects(f.model.generateText({ messages: [user] }), (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'SDK_LOCAL_APP_PROJECTION_INVALID');
      assert.match((error as Error).message, new RegExp(scenario));
      return true;
    });
    assert.equal(f.canceled(), 1);
  });
}

test('unrepresentable provider tools fail before transport', async () => {
  const f = fixture(async function* () { throw new Error('must not open'); });
  await assert.rejects(f.model.generateText({ messages: [user], tools: [{ type: 'provider', id: 'remote-tool', name: 'remote', args: {} }] }), { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' });
  assert.equal(f.inputs.length, 0);
});

test('SYNC presentation cancel after owner returned complete result preserves cancel cause, known finishReason, and usage without OUTCOME_UNCERTAIN', async () => {
  const usage = { promptTokens: 14, completionTokens: 6, totalTokens: 20 };
  const f = fixture(
    async function* () { throw new Error('SYNC must not open a stream'); },
    undefined,
    {
      output: {
        type: 'text-generate',
        items: [
          { type: 'text', text: 'First projected segment. ' },
          { type: 'text', text: 'Second projected segment.' },
        ],
        finishReason: 'stop',
        usage,
      },
      traceId: 'trace-sync-known-terminal',
    },
  );
  const model = createNimiLocalAppTextModel(f.ai, { executionMode: 'sync' });
  const controller = new AbortController();
  const cancelReason = new Error('User closed reader after first projected chunk');
  const observed: unknown[] = [];

  await assert.rejects(async () => {
    for await (const event of await model.streamText!({ messages: [user], signal: controller.signal })) {
      observed.push(event);
      if (event.type === 'text-delta') {
        controller.abort(cancelReason);
      }
    }
  }, (error: unknown) => {
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'OPERATION_ABORTED');
    assert.equal(error.retryable, false);
    assert.equal(error.traceId, 'trace-sync-known-terminal');
    assert.equal(error.actionHint, 'presentation_canceled_after_owner_completion');
    assert.notEqual(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
    assert.equal(error.interruption, undefined);
    assert.equal(error.cause, cancelReason);
    assert.doesNotMatch(error.message, /unknown|charges|bill/i);
    assert.equal(error.details?.canceled, true);
    assert.equal(error.details?.cancelStage, 'presentation');
    assert.equal(error.details?.cancelReason, 'User closed reader after first projected chunk');
    assert.equal(error.details?.outcomeStatus, 'completed');
    assert.equal(error.details?.terminalObserved, true);
    assert.equal(error.details?.finishReason, 'stop');
    assert.deepEqual(error.details?.usage, usage);
    return true;
  });

  assert.equal(f.executions.length, 1);
  assert.equal(f.inputs.length, 0);
  assert.deepEqual(observed, [{ type: 'text-delta', text: 'First projected segment. ', itemIndex: 0 }]);
});

test('SYNC confirmed AI_TEXT_OUTPUT_INCOMPLETE (MAX_TOKENS / review_text_output_budget) stays terminal instead of outcome-uncertain', async () => {
  const confirmedError = createNimiError({
    message: 'Output budget exhausted before a final answer or tool call.',
    code: 'AI_TEXT_OUTPUT_INCOMPLETE',
    reasonCode: 'AI_TEXT_OUTPUT_INCOMPLETE',
    actionHint: 'review_text_output_budget',
    traceId: 'trace-sync-budget',
    retryable: false,
    source: 'runtime',
    diagnostic: {
      layer: 'wire_decode',
      dialect: 'gemini.generate_content',
      field: 'finishReason',
      upstreamCode: 'MAX_TOKENS',
      upstreamMessage: '',
      retryable: false,
    },
  });
  const f = fixture(
    async function* () { throw new Error('SYNC must not open a stream'); },
    undefined,
    undefined,
  );
  const ai = {
    ...f.ai,
    scenario: {
      ...f.ai.scenario!,
      execute: async () => { throw confirmedError; },
    },
  };
  const model = createNimiLocalAppTextModel(ai, { executionMode: 'sync' });
  await assert.rejects(model.generateText({ messages: [user] }), (error: unknown) => {
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'AI_TEXT_OUTPUT_INCOMPLETE');
    assert.equal(error.actionHint, 'review_text_output_budget');
    assert.equal(error.interruption, undefined);
    assert.doesNotMatch(error.message, /unknown|charges|bill/i);
    return true;
  });

  // Ambiguous AI_TEXT_OUTPUT_INCOMPLETE without review_text_output_budget/MAX_TOKENS remains outcome-uncertain.
  const ambiguousError = createNimiError({
    message: 'Output ended unexpectedly.',
    code: 'AI_TEXT_OUTPUT_INCOMPLETE',
    reasonCode: 'AI_TEXT_OUTPUT_INCOMPLETE',
    actionHint: 'retry_later',
    traceId: 'trace-sync-ambiguous',
    retryable: false,
    source: 'runtime',
  });
  const ambiguousModel = createNimiLocalAppTextModel({
    ...f.ai,
    scenario: { ...f.ai.scenario!, execute: async () => { throw ambiguousError; } },
  }, { executionMode: 'sync' });
  await assert.rejects(ambiguousModel.generateText({ messages: [user] }), (error: unknown) => {
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'AI_TEXT_OUTPUT_INCOMPLETE');
    assert.equal(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
    assert.equal(error.interruption?.resubmitDisposition, 'outcome-uncertain');
    return true;
  });

  // Confirmed sync AI_TOOL_CALL_INVALID without partial-output interruption stays terminal.
  const toolError = createNimiError({
    message: 'Tool call was not declared for this request.',
    code: 'AI_TOOL_CALL_INVALID',
    reasonCode: 'AI_TOOL_CALL_INVALID',
    actionHint: 'fix_request',
    traceId: 'trace-sync-tool',
    retryable: false,
    source: 'runtime',
  });
  const toolModel = createNimiLocalAppTextModel({
    ...f.ai,
    scenario: { ...f.ai.scenario!, execute: async () => { throw toolError; } },
  }, { executionMode: 'sync' });
  await assert.rejects(toolModel.generateText({ messages: [user] }), (error: unknown) => {
    assert.ok(isNimiError(error));
    assert.equal(error.reasonCode, 'AI_TOOL_CALL_INVALID');
    assert.equal(error.interruption, undefined);
    assert.notEqual(error.actionHint, 'confirm_outcome_and_charges_before_new_request');
    return true;
  });
});

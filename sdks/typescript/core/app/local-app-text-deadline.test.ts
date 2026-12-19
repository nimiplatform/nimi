import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { projectImmediateExecutionFailure } from '../../runtime/immediate-execution-outcome.js';
import { createNimiError } from '../../types/index.js';
import {
  createNimiLocalAppAIConsumptionClient,
  type NimiLocalAppAIConsumptionShell,
  type NimiLocalAppShellStream,
} from './local-app-runtime-platform-ai.js';

const messages = [{ role: 'user', text: 'inspect' }] as const;
const tools = [{ type: 'function', name: 'measure', inputSchema: { type: 'object' } }] as const;
const input = { messages, tools, timeoutMs: 300_000, selection: { slotId: 'director', expectedRevision: '1' } };
const spec = { type: 'text-generate', messages, tools } as const;
const delta = { type: 'delta', itemIndex: 0, text: 'part', sequence: '1', traceId: 'trace' };
const completed = { type: 'completed', sequence: '2', traceId: 'trace', finishReason: 'stop',
  usage: { promptTokens: 9, completionTokens: 2, totalTokens: 11 } };
const uncertain = { cause: 'unspecified', resubmitDisposition: 'outcome-uncertain' } as const;
const expired = { reasonCode: 'OPERATION_TIMEOUT', retryable: false, interruption: uncertain, message: /charges/ };
const invalid = { reasonCode: 'SDK_LOCAL_APP_INPUT_INVALID' };
async function unused(): Promise<never> { throw new Error('unexpected shell call'); }

function client(streamTurn: NimiLocalAppAIConsumptionShell['text']['streamTurn'] = unused,
  execute: NimiLocalAppAIConsumptionShell['scenario']['execute'] = unused) {
  return createNimiLocalAppAIConsumptionClient({
    text: { streamTurn }, scenario: { execute },
    scenarioJobs: { submit: unused, get: unused, subscribe: unused, cancel: unused },
    artifacts: { read: unused, upload: unused, uploadStream: unused }, voiceAssets: { list: unused, delete: unused },
  });
}

test('only declared tools extend either text deadline, outside the business spec', async () => {
  const calls: number[] = [];
  const ai = client(async ({ timeoutMs }) => {
    calls.push(timeoutMs!);
    return { events: (async function* () { yield delta; yield completed; })(), cancel: async () => {} };
  }, async (request, options) => {
    assert.deepEqual(request, spec);
    calls.push(options!.timeoutMs!);
    return { output: { type: 'text-generate', items: [{ type: 'text', text: 'done' }], finishReason: 'stop' }, traceId: 'done' };
  });
  for (const timeoutMs of [1, 120_000, 120_001, 300_000]) {
    await ai.scenario.execute(spec, { timeoutMs });
    await (await ai.text.streamTurn({ ...input, timeoutMs })).cancel();
  }
  for (const timeoutMs of [0, -1, 3.5, NaN, 300_001, '10' as never]) {
    await assert.rejects(ai.scenario.execute(spec, { timeoutMs }), invalid);
    await assert.rejects(ai.text.streamTurn({ ...input, timeoutMs }), invalid);
  }
  for (const declarations of [undefined, [], [{ ...tools[0], type: 'invalid' as never }]]) {
    await assert.rejects(ai.scenario.execute({ ...spec, tools: declarations }, { timeoutMs: 120_001 }), invalid);
    await assert.rejects(ai.text.streamTurn({ messages, tools: declarations, timeoutMs: 120_001 }), invalid);
  }
  await assert.rejects(ai.scenario.execute({ type: 'text-embed', inputs: ['test'] }, { timeoutMs: 120_001 }), invalid);
  await assert.rejects(ai.scenario.execute({ ...spec, timeoutMs: 300_000 } as never), invalid);
  assert.deepEqual(calls, [1, 1, 120_000, 120_000, 120_001, 120_001, 300_000, 300_000]);
});

test('an elapsed execute cannot erase a prior owner disposition or make a late answer usable', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers<unknown>();
  let calls = 0;
  const ai = client(unused, async () => { calls++; return pending.promise; });
  const result = ai.scenario.execute(spec, { timeoutMs: 300_000 });
  const check = assert.rejects(result, expired);
  t.mock.timers.tick(300_000);
  await check;
  pending.resolve({ get output() { calls++; return {}; } });
  await flush();
  assert.equal(calls, 1);

  const failure = createNimiError({ message: 'deadline', reasonCode: 'timeout', interruption: uncertain, traceId: 'owner' });
  const failed = client(unused, async () => { throw failure; });
  await assert.rejects(failed.scenario.execute(spec, { timeoutMs: 300_000 }), { ...expired, traceId: 'owner' });
  const local = client(unused, async () => { throw Object.assign(Error('timeout'), { reasonCode: 'timeout' }); });
  await assert.rejects(local.scenario.execute(spec, { timeoutMs: 123, routePolicy: 'local-only' }), {
    reasonCode: 'OPERATION_TIMEOUT', retryable: false, actionHint: 'confirm_local_execution_before_new_request',
  });
  const unsent = projectImmediateExecutionFailure(createNimiError({ message: 'not sent', reasonCode: 'OPERATION_TIMEOUT' }), {
    methodId: '/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario', submitted: false,
  });
  await assert.rejects(client(unused, async () => { throw unsent; }).scenario.execute(spec, { timeoutMs: 900 }), e => e === unsent);
});

test('the stream deadline covers opening and cancels a late subscription once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let closes = 0;
  const opening = Promise.withResolvers<NimiLocalAppShellStream<unknown>>();
  const ai = client(() => opening.promise);
  const check = assert.rejects(ai.text.streamTurn(input), expired);
  t.mock.timers.tick(input.timeoutMs);
  await check;
  opening.resolve({ events: (async function* () { yield delta; })(), cancel: async () => { closes++; } });
  await flush();
  assert.equal(closes, 1);
});

test('no terminal after a tool call is an unknown outcome; a proven rejection stays a rejection', async () => {
  const call = { type: 'tool-call', itemIndex: 0, sequence: '1', traceId: 'partial',
    toolCall: { name: 'measure', id: 'step', arguments: {} } };
  const stream = await client(async () => ({
    events: (async function* () { yield call; })(), cancel: async () => {},
  })).text.streamTurn(input);
  const reader = stream[Symbol.asyncIterator]();
  assert.deepEqual((await reader.next()).value, call);
  await assert.rejects(reader.next(), {
    reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID', interruption: uncertain, retryable: false,
  });
  const rejected = createNimiError({
    message: 'connection refused', source: 'runtime', reasonCode: 'ai-provider-timeout',
    actionHint: 'resubmit_request', retryable: true,
  });
  const ai = client(async () => { throw rejected; }, async () => { throw rejected; });
  await assert.rejects(ai.text.streamTurn(input), e => e === rejected);
  await assert.rejects(ai.scenario.execute(spec, { timeoutMs: input.timeoutMs }), e => e === rejected);
});

test('neither opening nor a partial response resets the total deadline, even when close stalls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let closes = 0;
  const next = Promise.withResolvers<void>();
  const opening = Promise.withResolvers<NimiLocalAppShellStream<unknown>>();
  const pending = client(() => opening.promise).text.streamTurn(input);
  t.mock.timers.tick(50_000);
  opening.resolve({
    events: (async function* () { yield delta; await next.promise; yield completed; })(),
    cancel: async () => { closes++; await next.promise; },
  });
  const stream = await pending;
  t.mock.timers.tick(230_000);
  const reader = stream[Symbol.asyncIterator]();
  assert.deepEqual((await reader.next()).value, delta);
  const check = assert.rejects(reader.next(), expired);
  t.mock.timers.tick(20_000);
  await check;
  next.resolve();
  await stream.cancel();
  assert.equal(closes, 1);
  assert.ok((await reader.next()).done);
});

test('terminal success, explicit failure and manual cancel retire the stream clock', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failed = { type: 'failed', sequence: '2', traceId: 'trace', reasonCode: 'ai-execution-interrupted',
    actionHint: 'resubmit_request', interruption: { cause: 'runtime-restart', resubmitDisposition: 'caller-may-resubmit' } };
  for (const terminal of [completed, failed, undefined]) {
    let closes = 0;
    const stream = await client(async () => ({
      events: (async function* () { yield delta; yield terminal ?? completed; })(),
      cancel: async () => { closes++; },
    })).text.streamTurn(input);
    const reader = stream[Symbol.asyncIterator]();
    await reader.next();
    if (terminal) assert.deepEqual((await reader.next()).value, terminal);
    else await stream.cancel();
    t.mock.timers.tick(300_001);
    await flush();
    assert.equal(closes, terminal ? 0 : 1);
    assert.ok((await reader.next()).done);
    assert.equal(closes, 1);
  }
});

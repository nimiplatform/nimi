import assert from 'node:assert/strict';
import test from 'node:test';
import { GetIntegrationManagementResponse, PollIntegrationProviderResponse } from '../../core-generated/runtime-protobuf/runtime/v1/integration.js';
import { getLocalIntegrationProvider, type NimiAppRuntimeClient } from './portable-client.js';
import { createNimiLocalAppAgentWorkClient, type NimiLocalAppAgentWorkShell } from './local-app-runtime-platform-agent-work.js';
import { createNimiLocalAppConversationClient } from './local-app-runtime-platform-conversation.js';
import { createNimiLocalAppIntegrationClient, createNimiLocalAppIntegrationRuntimeClient, validateNimiLocalAppIntegrationInput, type NimiLocalAppIntegrationRuntime, type NimiLocalAppIntegrationShell } from './local-app-runtime-platform-integration.js';
import type { NimiLocalAppAgentHandle } from './local-app-agent-selector.js';
import { validateAgentWork } from './local-app-agent-work-input.js';

test('Integration setup carries one closed adapter configuration and excludes credentials from projections', async () => {
  let dispatched=0;
  let view:unknown={setupId:'iset_1',adapter:'feishu',targetRef:'',status:'awaiting-input',expiresAt:'2026-10-05T12:00:00.000Z',qrCodeUrl:'',verificationUrl:'',accountLabel:'',errorCode:''};
  const client=createNimiLocalAppIntegrationClient({startConnectionSetup:async()=>{dispatched++;return {setup:view};}} as unknown as NimiLocalAppIntegrationShell);
  const input={targetRef:'',adapter:'feishu',displayName:'Bot',accountLabel:'',config:{feishu:{setupMode:'manual' as const,appId:'cli_123'}}};
  const setup=await client.startConnectionSetup(input);assert.equal(setup.status,'awaiting-input');assert.equal(Object.hasOwn(setup,'secret'),false);
  for(const config of [{qqOfficial:{appId:'123'}},{feishu:{appId:'cli_123',secret:'must-not-pass'}},{feishu:{appId:'cli_123'},weixin:{}}])await assert.rejects(client.startConnectionSetup({...input,config} as never));
  await client.startConnectionSetup({...input,config:{feishu:{setupMode:'create'}}});
  await assert.rejects(client.startConnectionSetup({...input,config:{feishu:{setupMode:'create',appId:'must-not-pass'}}} as never));
  await assert.rejects(client.startConnectionSetup({...input,endpoint:'https://legacy.invalid'} as never));assert.equal(dispatched,2);
  view={...(view as object),secret:'private'};await assert.rejects(client.startConnectionSetup(input));
});

const agentHandle = `agent_ref_${'a'.repeat(43)}` as NimiLocalAppAgentHandle;

test('Work prompt has a 16,384 UTF-8 byte boundary before dispatch without truncation', async () => {
  const received: string[] = [];
  const client = createNimiLocalAppAgentWorkClient({ start: async input => { received.push(input.prompt); return { executionId: 'accepted' }; } } as NimiLocalAppAgentWorkShell);
  const work = { workId: 'work', instructions: '', sources: [], tools: [] };
  for (const unit of ['a', '中', '😀']) {
    const size = new TextEncoder().encode(unit).length;
    for (const bytes of [16383, 16384, 16385]) {
      const prompt = unit.repeat(Math.floor(bytes / size)) + 'x'.repeat(bytes % size);
      const count = received.length;
      if (bytes > 16384) {
        await assert.rejects(client.start({ agentHandle, requestId: 'request', prompt, work }), /16,384 UTF-8 bytes/u);
        assert.equal(received.length, count);
      } else {
        await client.start({ agentHandle, requestId: 'request', prompt, work });
        assert.equal(received.at(-1), prompt);
      }
    }
  }
});

test('Weixin new-target confirmation is a closed explicit action through shell and Runtime', async () => {
  const pending = {setupId:'iset_pending',adapter:'weixin',targetRef:'icon_original',status:'awaiting-new-target',expiresAt:{seconds:'1791288000',nanos:0},qrCodeUrl:'',verificationUrl:'',accountLabel:'candidate@im.bot',errorCode:''};
  const requests: unknown[] = [];
  const runtime = createNimiLocalAppIntegrationRuntimeClient({
    getIntegrationConnectionSetup:async()=>({setup:pending}),
    submitIntegrationConnectionSetup:async request=>{requests.push(request);return {setup:{...pending,status:'verifying'}};},
  } as NimiLocalAppIntegrationRuntime);
  const value = await runtime.getConnectionSetup({setupId:pending.setupId});
  assert.equal(value.status,'awaiting-new-target');
  const input = {setupId:pending.setupId,secret:'',verificationCode:''};
  await runtime.submitConnectionSetup(input);
  await runtime.submitConnectionSetup({...input,action:'create-new-target'});
  assert.deepEqual(requests,[{...input,action:0},{...input,action:1}]);
  let projected:unknown=value;
  const carrierInputs:unknown[]=[];
  const shell = createNimiLocalAppIntegrationClient({
    getConnectionSetup:async()=>({setup:projected}),
    submitConnectionSetup:async request=>{carrierInputs.push(request);return {setup:{...value,status:'verifying'}};},
  } as unknown as NimiLocalAppIntegrationShell);
  assert.deepEqual(await shell.getConnectionSetup({setupId:pending.setupId}),value);
  await shell.submitConnectionSetup(input);
  await shell.submitConnectionSetup({...input,action:'create-new-target'});
  assert.deepEqual(carrierInputs,[{...input,action:''},{...input,action:'create-new-target'}]);
  for(const invalid of [{action:'replace'},{action:1},{action:null},{action:'create-new-target',secret:'private'},{action:'create-new-target',verificationCode:'123456'},{action:'create-new-target',confirm:true}]) {
    await assert.rejects(runtime.submitConnectionSetup({...input,...invalid} as never));
    await assert.rejects(shell.submitConnectionSetup({...input,...invalid} as never));
  }
  assert.equal(requests.length,2);assert.equal(carrierInputs.length,2);
  for(const invalid of [{targetRef:''},{adapter:'feishu'},{accountLabel:''},{errorCode:'FAILED'},{qrCodeUrl:'private'},{verificationUrl:'https://liteapp.weixin.qq.com/private'},{secret:'private'}]) {
    projected={...value,...invalid};await assert.rejects(shell.getConnectionSetup({setupId:pending.setupId}));
  }
});

test('Weixin already-bound stays a distinct terminal result through Runtime and shell SDK projections', async () => {
  const bound = {setupId:'iset_exact',adapter:'weixin',targetRef:'icon_exact',status:'already-bound',expiresAt:{seconds:'1791288000',nanos:0},qrCodeUrl:'',verificationUrl:'',accountLabel:'bot@im.bot',errorCode:''};
  const runtimeClient = createNimiLocalAppIntegrationRuntimeClient({getIntegrationConnectionSetup:async()=>({setup:bound})} as unknown as NimiLocalAppIntegrationRuntime);
  const value = await runtimeClient.getConnectionSetup({setupId:bound.setupId});
  assert.equal(value.status,'already-bound'); assert.equal(value.targetRef,bound.targetRef);
  let projected:unknown=value;
  const shellClient=createNimiLocalAppIntegrationClient({getConnectionSetup:async()=>({setup:projected})} as unknown as NimiLocalAppIntegrationShell);
  assert.deepEqual(await shellClient.getConnectionSetup({setupId:bound.setupId}),value);
  for (const invalid of [{targetRef:''},{adapter:'feishu'},{accountLabel:''},{errorCode:'FAILED'},{verificationUrl:'https://liteapp.weixin.qq.com/private'},{secret:'private'}]) {
    projected={...value,...invalid}; await assert.rejects(shellClient.getConnectionSetup({setupId:bound.setupId}));
  }
});

test('Weixin may omit a name through the formal SDK Runtime carrier while other adapters keep required names', async()=>{
  const requests: unknown[]=[];
  const client=createNimiLocalAppIntegrationRuntimeClient({startIntegrationConnectionSetup:async request=>{
    requests.push(request);
    return {setup:{setupId:'iset_actual',adapter:'weixin',targetRef:'',status:'verifying',expiresAt:{seconds:'1791288000',nanos:0},qrCodeUrl:'',verificationUrl:'',accountLabel:'',errorCode:''}};
  }} as NimiLocalAppIntegrationRuntime);
  const input={targetRef:'',adapter:'weixin',accountLabel:'',config:{weixin:{}}};
  for(const name of [undefined,''])await client.startConnectionSetup({...input,...(name===undefined?{}:{displayName:name})});
  assert.deepEqual(requests,[{...input,displayName:''},{...input,displayName:''}]);
  assert.equal(validateNimiLocalAppIntegrationInput('putConnection',{...input,secret:''}).displayName,'');
  for(const name of [null,1,'x'.repeat(257),'invalid\0name'])assert.throws(()=>validateNimiLocalAppIntegrationInput('startConnectionSetup',{...input,displayName:name}));
  for(const [adapter,config] of [['mcp',{mcp:{endpoint:'https://example.com/mcp'}}],['feishu',{feishu:{setupMode:'create'}}],['qq-official',{qqOfficial:{appId:'actual'}}],['telegram',{telegram:{}}],['onebot-v11',{onebotV11:{listener:'127.0.0.1:46373',selfId:'123'}}]] as const){
    await assert.rejects(client.startConnectionSetup({...input,adapter,config,displayName:''}));
    assert.throws(()=>validateNimiLocalAppIntegrationInput('putConnection',{...input,adapter,config,displayName:'',secret:''}));
  }
  assert.equal(requests.length,2,'invalid names never reach Runtime');
});
const scope = { agentHandle, executionId: 'execution-1' };
const execution = { executionId: 'execution-1', workId: 'work-1', state: 'succeeded', outputText: 'A complete result.', reasonCode: '', message: '', sequence: '4' };
const call = { callId: 'call-1', targetRef: 'target-1', operation: 'save', status: 'accepted', resultJson: '', errorCode: '', consumerDisplayName: 'Consumer', createdAt: null, updatedAt: null, targetDisplayName: 'Documents', accountLabel: 'Workspace' };

test('business execution works without invoking any Conversation method and rejects partial success', async () => {
  let output: unknown = execution;
  const client = createNimiLocalAppAgentWorkClient({
    get: async () => ({ execution: output }),
    status: async () => ({ busy: true, ownExecutionId: null }),
  } as unknown as NimiLocalAppAgentWorkShell);
  assert.deepEqual(await client.get(scope), execution);
  assert.deepEqual(await client.status({ agentHandle }), { busy: true, ownExecutionId: null });
  output = { ...execution, state: 'failed' };
  await assert.rejects(client.get(scope));
  output = { ...execution, executionId: 'another-execution' };
  await assert.rejects(client.get(scope));
});

test('Conversation rejects the retired work carrier before sending', async () => {
  let sends = 0;
  const client = createNimiLocalAppConversationClient({ send: async () => { sends++; return { turnId: 'turn-1' }; } } as never);
  await assert.rejects(client.send({ agentHandle, conversationAnchorId: 'anchor-1', requestId: 'request-1', parts: [{ kind: 'text', text: 'work' }], work: {} } as never));
  assert.equal(sends, 0);
  assert.equal('listToolCalls' in client, false);
  assert.equal('submitToolResult' in client, false);
});

test('business tool result validates correlation and ordered execution event scope', async () => {
  let cancellations = 0;
  const client = createNimiLocalAppAgentWorkClient({
    submitToolResult: async () => ({ callId: 'foreign-call' }),
    subscribe: async () => ({
      events: (async function* () {
        yield { executionId: 'execution-1', sequence: '2', type: 'text-delta', delta: 'progress' };
        yield { executionId: 'execution-1', sequence: '2', type: 'text-delta', delta: 'duplicate' };
      })(), cancel: async () => { cancellations++; },
    }),
  } as unknown as NimiLocalAppAgentWorkShell);
  await assert.rejects(client.submitToolResult({ ...scope, callId: 'call-1', resultJson: '{}', isError: false }));
  const stream = await client.subscribe({ ...scope, afterSequence: '1' });
  const received: unknown[] = [];
  await assert.rejects(async () => { for await (const event of stream) received.push(event); });
  assert.equal(received.length, 1);
  assert.equal(cancellations, 1);
});

test('Integration separates accepted and uncertain effects and never resends an invocation', async () => {
  let invokes = 0;
  const client = createNimiLocalAppIntegrationClient({
    invoke: async () => { invokes++; return { call }; },
    getCall: async () => ({ call: { ...call, status: 'unconfirmed', errorCode: 'connection-lost' } }),
  } as unknown as NimiLocalAppIntegrationShell);
  assert.equal((await client.invoke({ targetRef: 'target-1', operation: 'save', inputJson: '{"token":"ordinary business content"}' })).status, 'accepted');
  assert.equal((await client.getCall({ callId: 'call-1' })).status, 'unconfirmed');
  assert.equal(invokes, 1);
  await assert.rejects(client.invoke({ targetRef: 'target-1', operation: 'save', inputJson: '{}', accountId: 'forged' } as never));
  assert.equal(invokes, 1);
});

test('Agent work EOF does not close an already retired Host stream', async () => {
  let closes = 0;
  const client = createNimiLocalAppAgentWorkClient({ subscribe: async () => ({
    events: (async function* () {})(),
    cancel: async () => { closes++; throw new Error('already retired'); },
  }) } as unknown as NimiLocalAppAgentWorkShell);
  const subscription = await client.subscribe(scope);
  for await (const _event of subscription) assert.fail('empty stream');
  await subscription.cancel();
  assert.equal(closes, 0);
});

test('Integration exposes provider bounded polls and rejects authority or unknown result fields', async () => {
  let polls = 0;
  const client = createNimiLocalAppIntegrationClient({
    pollProvider: async () => { polls++; return { calls: [], canceledCallIds: ['call-1'] }; },
    completeProvider: async () => ({ accepted: true, sessionId: 'forbidden' }),
  } as unknown as NimiLocalAppIntegrationShell);
  await assert.rejects(client.pollProvider({ waitMs: 25001 }));
  assert.equal(polls, 0);
  assert.deepEqual(await client.pollProvider({ waitMs: 25000 }), { calls: [], canceledCallIds: ['call-1'] });
  await assert.rejects(client.completeProvider({ callId: 'call-1', resultJson: '{}', errorCode: '' }));
});

test('Integration preserves expired-result facts and accepts the owner one-MiB result bound', async () => {
  const resultJson = JSON.stringify({ text: 'x'.repeat(300 * 1024) });
  const client = createNimiLocalAppIntegrationClient({
    getCall: async () => ({ call: { ...call, status: 'completed', errorCode: 'INTEGRATION_RESULT_EXPIRED' } }),
    completeProvider: async input => { assert.equal(input.resultJson, resultJson); return { accepted: true }; },
  } as unknown as NimiLocalAppIntegrationShell);
  assert.deepEqual(await client.getCall({ callId: 'call-1' }), { ...call, status: 'completed', errorCode: 'INTEGRATION_RESULT_EXPIRED' });
  assert.deepEqual(await client.completeProvider({ callId: 'call-1', resultJson, errorCode: '' }), { accepted: true });
});

test('Integration accepts full bounded schemas and aggregate descriptors, including boolean schemas', async () => {
  const inputSchemaJson = JSON.stringify({ type: 'object', description: 'x'.repeat(48 * 1024) });
  const operations = Array.from({ length: 30 }, (_, index) => ({ name: `read_${index}`, description: '', inputSchemaJson, outputSchemaJson: 'true', effect: 'read', supportsCancel: false as const, retryPolicy: 'none' as const }));
  const catalogOperations = operations.map(entry => ({ ...entry, retryPolicy: 'safe' }));
  const target = { targetRef: 'target-1', integrationId: 'example', displayName: 'Example', accountLabel: '', kind: 'app', available: true, operations, skill: '', permittedOperations: [] };
  const catalogTarget = { ...target, kind: 'mcp', operations: catalogOperations };
  let registrations = 0;
  const client = createNimiLocalAppIntegrationClient({
    registerProvider: async input => { registrations++; assert.deepEqual(input.operations, operations); return { target }; },
    listCatalog: async () => ({ targets: [catalogTarget] }),
  } as unknown as NimiLocalAppIntegrationShell);
  const registration = { integrationId: 'example', displayName: 'Example', operations, skill: '' } as Parameters<typeof client.registerProvider>[0];
  assert.deepEqual(await client.registerProvider(registration), target);
  assert.deepEqual(await client.listCatalog(), [catalogTarget]);
  for (const inputSchemaJson of ['x'.repeat(65537), '[]', 'null']) {
    await assert.rejects(client.registerProvider({ ...registration, operations: [{ ...operations[0]!, inputSchemaJson }] } as typeof registration));
  }
  await assert.rejects(
    client.registerProvider({ ...registration, operations: [{ ...operations[0]!, retryPolicy: 'safe' }] } as never),
    (error: { reasonCode?: string }) => error.reasonCode === 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED',
  );
  await assert.rejects(
    client.registerProvider({ ...registration, operations: [{ ...operations[0]!, supportsCancel: true }] } as never),
    (error: { reasonCode?: string }) => error.reasonCode === 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED',
  );
  assert.equal(registrations, 1);
});

test('Integration registerProvider surfaces INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED instead of opaque LOCAL_APP_OPERATION_UNAVAILABLE', async () => {
  const op = { name: 'doc.export', description: '', inputSchemaJson: '{}', outputSchemaJson: '{}', effect: 'read', supportsCancel: false as const, retryPolicy: 'none' as const };
  for (const wrapperCode of ['LOCAL_APP_OPERATION_UNAVAILABLE', 'local-app-operation-unavailable']) {
    const client = createNimiLocalAppIntegrationClient({
      registerProvider: async () => {
        throw {
          reasonCode: wrapperCode,
          message: 'provider behavior unsupported',
          details: { reasonMetadata: { integration_reason: 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED' } },
        };
      },
    } as unknown as NimiLocalAppIntegrationShell);
    await assert.rejects(
      client.registerProvider({ integrationId: 'example', displayName: 'Example', operations: [op], skill: '' }),
      (error: { reasonCode?: string; details?: { reasonMetadata?: { integration_reason?: string } } }) =>
        error.reasonCode === 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED'
        && error.details?.reasonMetadata?.integration_reason === 'INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED',
    );
  }
});

test('Integration carries optional source display names through registration and discovery without changing IDs', async () => {
  const operations = [
    { name: 'warehouse.lookupSKU', displayName: '查询库存', description: 'Source explanation', inputSchemaJson: '{}', outputSchemaJson: '{}', effect: 'read', supportsCancel: false as const, retryPolicy: 'none' as const },
    { name: 'warehouse.getHTTPStatus', description: 'Original status explanation', inputSchemaJson: '{}', outputSchemaJson: '{}', effect: 'read', supportsCancel: false as const, retryPolicy: 'none' as const },
  ];
  const target = { targetRef: 'target-1', integrationId: 'unseen.provider', displayName: 'Warehouse', accountLabel: '', kind: 'app', available: false, operations, skill: '', permittedOperations: [] };
  let projected: unknown = target;
  const requests: unknown[] = [];
  const client = createNimiLocalAppIntegrationRuntimeClient({
    registerIntegrationProvider: async input => { requests.push(input); return { target }; },
    listIntegrationCatalog: async () => ({ targets: [projected] }),
    getIntegrationManagement: async () => ({ targets: [projected], permissions: [], consumers: [], calls: [] }),
  } as unknown as NimiLocalAppIntegrationRuntime);
  const registration = { integrationId: target.integrationId, displayName: target.displayName, operations, skill: '' };
  assert.deepEqual(await client.registerProvider(registration), target);
  assert.deepEqual(requests, [registration]);
  assert.deepEqual((await client.listCatalog())[0]!.operations, operations);
  assert.deepEqual((await client.getManagement()).targets[0]!.operations, operations);
  for (const displayName of [null, 1, '', ' ', ' trailing ', 'bad\0name', '中'.repeat(171)]) {
    const invalid = { ...operations[0], displayName };
    await assert.rejects(client.registerProvider({ ...registration, operations: [invalid] } as never));
    projected = { ...target, operations: [invalid] };
    await assert.rejects(client.listCatalog());
  }
  assert.equal(requests.length, 1, 'invalid titles never reach Runtime');
  const limit = { ...operations[0]!, displayName: '中'.repeat(170) + 'ab' };
  projected = { ...target, operations: [limit] };
  assert.equal((await client.listCatalog())[0]!.operations[0]!.displayName, limit.displayName);
});

test('Agent work allows an optional empty tool description without weakening schema validation', () => {
  const work = { workId: 'work-1', instructions: '', sources: [], tools: [{ name: 'read', description: '', inputSchemaJson: '{"type":"object"}' }] };
  assert.deepEqual(validateAgentWork(work), work);
  assert.throws(() => validateAgentWork({ ...work, tools: [{ ...work.tools[0], inputSchemaJson: 'true' }] }));
});

test('Integration preserves unavailable permission source metadata without turning it into grant input', async () => {
  const development = { consumerRef: 'consumer-dev', appId: 'nimi.go', displayName: 'NimiGo', sourceKind: 'development' };
  const installed = { consumerRef: 'consumer-installed', appId: 'nimi.go', displayName: 'NimiGo', sourceKind: 'installed' };
  const permission = { consumerRef: installed.consumerRef, targetRef: 'target-1', operations: ['read'], consumer: installed };
  let projected = permission;
  let writes = 0;
  const client = createNimiLocalAppIntegrationClient({
    getManagement: async () => ({ targets: [], consumers: [development], permissions: [projected], calls: [] }),
    setPermission: async input => { writes++; return { permission: { ...input, consumer: null } }; },
  } as unknown as NimiLocalAppIntegrationShell);
  const result = await client.getManagement();
  assert.equal(Object.hasOwn(result, 'developmentConsumerShells'), false);
  assert.equal(Object.hasOwn(result, 'appRegistrations'), false);
  assert.deepEqual(result.consumers, [development]);
  assert.deepEqual(result.permissions[0]?.consumer, installed);
  await assert.rejects(client.setPermission({ ...permission, operations: [] } as never));
  assert.equal(writes, 0);
  await client.setPermission({ consumerRef: installed.consumerRef, targetRef: 'target-1', operations: [] });
  assert.equal(writes, 1);
  projected = { ...permission, consumer: { ...installed, consumerRef: development.consumerRef } };
  await assert.rejects(client.getManagement());
});

test('management shell labels use exact development references and keep ordinary consumer records unchanged', async () => {
  const base = { appId: 'same.app', displayName: 'Same app', sourceKind: 'development' };
  const consumers = ['native-ref', 'web-ref', 'future-ref'].map(consumerRef => ({ ...base, consumerRef }));
  const installed = { ...base, sourceKind: 'installed', consumerRef: 'installed-ref' };
  const response = GetIntegrationManagementResponse.create({
      targets: [], permissions: [], calls: [], consumers: [...consumers, installed],
      appRegistrations: Object.fromEntries(['web-ref','native-ref','foreign'].map((ref,index) => [ref,{
        appId:base.appId,sourceKind:base.sourceKind,registeredAt:{seconds:'1700000000',nanos:index*1000000},
      }])),
      developmentConsumerShells: { 'web-ref': 'web', 'native-ref': 'electron', 'installed-ref': 'web',
        'future-ref': 'other', 'unrelated-ref': 'electron' },
  });
  const result = await createNimiLocalAppIntegrationRuntimeClient({
    getIntegrationManagement: async () => GetIntegrationManagementResponse.fromBinary(GetIntegrationManagementResponse.toBinary(response)),
  } as unknown as NimiLocalAppIntegrationRuntime).getManagement();
  assert.deepEqual({ ...result.developmentConsumerShells }, { 'web-ref': 'web', 'native-ref': 'electron' });
  assert.deepEqual(Object.keys(result.appRegistrations!).sort(), ['native-ref','web-ref']);
  assert.equal(result.appRegistrations!['native-ref']!.registeredAt,'2023-11-14T22:13:20.001Z');
  assert.deepEqual(result.consumers, [...consumers, installed]);
  response.appRegistrations['native-ref']!.appId='wrong.app';
  await assert.rejects(createNimiLocalAppIntegrationRuntimeClient({
    getIntegrationManagement: async () => response,
  } as unknown as NimiLocalAppIntegrationRuntime).getManagement());
});

test('integration asset endpoints preserve each participant’s fields and bound offered metadata', async () => {
  const source = { sha256: 'sha256:' + 'a'.repeat(64), sizeBytes: 1472000, mediaType: 'application/pdf' };
  const asset = { relativePath: 'outgoing/report', source };
  const input = { targetRef: 'target-1', operation: 'session.import', inputJson: '{}', files: { inputs: [asset, asset], outputPath: 'results/combined' } };
  assert.deepEqual(validateNimiLocalAppIntegrationInput('invoke', input).files, input.files);
  assert.throws(() => validateNimiLocalAppIntegrationInput('invoke', { ...input, asset }));
  assert.throws(() => validateNimiLocalAppIntegrationInput('invoke', { ...input, files: { ...input.files, inputs: Array(9).fill(asset) } }));
  for (const bad of [{ ...source, sizeBytes: 0 }, { ...source, sizeBytes: 32 * 1024 * 1024 + 1 },
    { ...source, sha256: 'short' }, { ...source, relativePath: 'some-other-source' }]) {
    assert.throws(() => validateNimiLocalAppIntegrationInput('invoke', { ...input, files: { ...input.files, inputs: [{ ...asset, source: bad }] } }));
  }
  const delivered = { callId: 'c1', targetRef: 'target-1', operation: 'session.import', inputJson: '{}',
    consumerDisplayName: 'Phone', consumerRef: 'source-1', inputAssets: [source] };
  const received: unknown[] = [];
  const client = createNimiLocalAppIntegrationClient({
    pollProvider: async () => ({ calls: [delivered], canceledCallIds: [] }),
    completeProvider: async request => { received.push(request); return { accepted: true }; },
  } as NimiLocalAppIntegrationShell);
  assert.deepEqual((await client.pollProvider({ waitMs: 0 })).calls, [delivered]);
  const completion = { callId: 'c1', resultJson: '', errorCode: '', receiveInputs: { destinations: ['incoming/receipt'] } };
  assert.deepEqual(await client.completeProvider(completion), { accepted: true });
  assert.deepEqual(received, [completion]);
  await assert.rejects(client.completeProvider({ ...completion, output: asset }));
  await assert.rejects(client.completeProvider({ ...completion, resultJson: '{}' }));
  await assert.rejects(client.completeProvider({ ...completion, receiveInputs: { destinations: ['a', 'a'] } }));
  await client.completeProvider({ callId: 'c1', resultJson: '{}', errorCode: '', output: asset });
  assert.equal(received.length, 2);
});

test('only a complete local provider is exposed, including binary poll asset projections', async () => {
  const offeredAsset = { sha256: 'sha256:' + 'f'.repeat(64), sizeBytes: 42, mediaType: 'application/zip' };
  const call = { callId: 'c', targetRef: 't', operation: 'stage', inputJson: '{}',
    consumerDisplayName: 'Sender', consumerRef: 's', inputAssets: [offeredAsset] };
  const poll = async () => PollIntegrationProviderResponse.fromBinary(
    PollIntegrationProviderResponse.toBinary(PollIntegrationProviderResponse.create({ calls: [call] })));
  const integration = createNimiLocalAppIntegrationRuntimeClient({
    pollIntegrationProvider: poll,
  } as unknown as NimiLocalAppIntegrationRuntime);
  const local = { auth: {}, integration } as unknown as NimiAppRuntimeClient;
  assert.equal(getLocalIntegrationProvider({ integration } as NimiAppRuntimeClient), null);
  const incomplete = { ...local, integration: { ...integration, pollProvider: undefined } };
  assert.equal(getLocalIntegrationProvider(incomplete), null);
  const provider = getLocalIntegrationProvider(local);
  assert.ok(provider);
  assert.equal('setPermission' in provider, false);
  assert.deepEqual((await provider.pollProvider({ waitMs: 0 })).calls[0], call);
  offeredAsset.sizeBytes = 0;
  await assert.rejects(provider.pollProvider({ waitMs: 0 }));
});

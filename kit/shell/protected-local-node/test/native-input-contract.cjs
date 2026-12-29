'use strict';

const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');

const crateRoot = path.resolve(__dirname, '..');
const targetRoot = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(crateRoot, 'target');
const artifactName = process.platform === 'win32'
  ? 'nimi_shell_protected_local_node.dll'
  : process.platform === 'darwin'
    ? 'libnimi_shell_protected_local_node.dylib'
    : 'libnimi_shell_protected_local_node.so';
const buildProfile = process.argv[2] || 'debug';
assert.ok(['debug', 'release'].includes(buildProfile), 'native contract profile must be debug or release');
assert.ok(process.argv.length <= 3, 'native contract accepts only one build profile');
const addonPath = path.join(targetRoot, buildProfile, artifactName);

assert.ok(existsSync(addonPath), `protected-local Node addon is missing: ${addonPath}`);

const nativeModule = { exports: {} };
process.dlopen(nativeModule, addonPath);
const addon = nativeModule.exports;
assert.equal(typeof addon.localAppSessionRebind, 'function', 'Host-private rebind ABI is present');
assert.equal(typeof addon.desktopLocalDevelopmentRunAccess, 'function', 'Host-private execution access ABI is present');
const agentHandle = 'lah_contract_nonexistent';
const embodimentAgentHandle = `agent_ref_${'A'.repeat(43)}`;
const activityPutInput = {
  key: 'contract-key',
  revision: 1,
  kind: 'todo',
  todoState: 'open',
  attention: false,
  title: 'Contract',
  objectRef: 'contract-object',
  activityType: 'com.example.contract.recorded.v1',
  dataJson: '{"contract":true}',
  occurredAtSeconds: '1790000000',
  occurredAtNanos: 0,
};

const calls = [
  ['localAppAgentUpdateConversationContext', { agentHandle, conversationAnchorId: 'contract-anchor', expectedContextRevision: '1', firstTurnSequence: '0', omitSupplementalContext: false }],
  ['desktopLocalDevelopmentRunAccess', {}],
  ['localAppAgentWorkReferenceList', {}],
  ['localAppAgentWorkStart', {}],
  ['localAppAgentWorkGet', {}],
  ['localAppAgentWorkStatus', {}],
  ['localAppAgentWorkToolCallsList', {}],
  ['localAppAgentWorkToolResultSubmit', {}],
  ['localAppAgentWorkCancel', {}],
  ['localAppAgentWorkSubscribe', {}],
  ['localAppIntegrationListCatalog', {}],
  ['localAppIntegrationListConnections', {}],
  ['localAppIntegrationInvoke', {}],
  ['localAppIntegrationGetCall', {}],
  ['localAppIntegrationListCalls', {}],
  ['localAppIntegrationCancelCall', {}],
  ['localAppIntegrationRegisterProvider', {}],
  ['localAppIntegrationUnregisterProvider', {}],
  ['localAppIntegrationPollProvider', {}],
  ['localAppIntegrationCompleteProvider', {}],
  ['localAppIntegrationGetManagement', {}],
  ['localAppIntegrationPutConnection', {}],
  ['localAppIntegrationRemoveConnection', {}],
  ['localAppIntegrationSetPermission', {}],

  ['localAppRealmWorldCreationEligibilityGet'],
  ['localAppRealmWorldCoreGet', { worldId: 'world-1' }],
  ['localAppRealmWorldCoreReplace', { worldId: 'world-1', body: { baseContentHash: 'a'.repeat(64), baseContentRevision: 0, core: {}, lorebookDeclaration: {}, origin: { kind: 'manual' } } }],
  ['localAppRealmWorldCharacterList', { worldId: 'world-1', take: 10 }],
  ['localAppRealmWorldCharacterGet', { characterId: 'character-1' }],
  ['localAppRealmWorldCharacterCreate', { worldId: 'world-1', body: { profile: {}, lorebookDeclaration: {}, origin: { kind: 'manual' }, worldEntityRef: { kind: 'worldEntity', worldId: 'world-1', entityId: 'entity-1' } } }],
  ['localAppRealmWorldCharacterReplace', { characterId: 'character-1', body: { baseContentHash: 'a'.repeat(64), baseContentRevision: 0, profile: {}, lorebookDeclaration: {}, origin: { kind: 'manual' }, worldEntityRef: { kind: 'worldEntity', worldId: 'world-1', entityId: 'entity-1' } } }],
  ['localAppRealmWorldEntityList', { worldId: 'world-1', kind: 'person' }],
  ['localAppRealmWorldEntityGet', { entityId: 'entity-1' }],
  ['localAppRealmWorldEntityCreate', { worldId: 'world-1', body: { core: {}, kind: 'person', origin: { kind: 'manual' } } }],
  ['localAppRealmWorldRelationshipList', { worldId: 'world-1', type: 'knows' }],
  ['localAppRealmWorldRelationshipGet', { relationshipId: 'relationship-1' }],
  ['localAppRealmWorldCoreList', { take: 1, visibility: 'private', q: '海 & 风', afterId: '界+A/%' }],
  ['localAppRealmWorldCoreCreate', {
    body: { core: {}, origin: { kind: 'manual' }, visibility: 'private' },
  }],
  ['localAppConversationOpen', { agentHandle }],
  ['localAppConversationSendTurn', {
    agentHandle,
    conversationAnchorId: 'contract-anchor',
    requestId: 'contract-request',
    parts: [{ kind: 'text', text: 'contract' }],
  }],
  ['localAppConversationAttachmentUpload', {
    agentHandle, conversationAnchorId: 'contract-anchor', mimeType: 'image/png',
    displayName: 'contract.png', bytes: Buffer.from([1]),
  }],
  ['localAppConversationArtifactRead', {
    agentHandle, conversationAnchorId: 'contract-anchor', artifactId: 'artifact-contract',
  }],
  ['localAppConversationVoiceTranscribe', {
    agentHandle, conversationAnchorId: 'contract-anchor', requestId: 'voice-contract',
    mimeType: 'audio/webm', audioBytes: Buffer.from([1]),
  }],
  ['localAppConversationVoiceRender', {
    agentHandle, conversationAnchorId: 'contract-anchor', messageId: 'message-contract',
    requestId: 'voice-render-contract',
  }],
  ['localAppConversationInterruptTurn', { agentHandle, conversationAnchorId: 'contract-anchor' }],
  ['localAppConversationSnapshot', { agentHandle, conversationAnchorId: 'contract-anchor' }],
  ['localAppConversationSubscribe', { agentHandle, conversationAnchorId: 'contract-anchor' }],
  ['localAppDisplayRequest', {
    action: 'list', agentHandle: embodimentAgentHandle, conversationAnchorId: '', receiverRef: '', requestId: '',
  }],
  ['localAppDisplayReceive', {
    action: 'poll', displayId: '', material: '', offset: 0, voiceId: '',
  }],
  ['localAppEmbodimentSnapshot', {
    agentHandle: embodimentAgentHandle, conversationAnchorId: 'contract-anchor',
  }],
  ['localAppEmbodimentSubscribe', {
    agentHandle: embodimentAgentHandle, conversationAnchorId: 'contract-anchor', afterSequence: '0',
  }],
  ['localAppActivityPut', activityPutInput],
  ['localAppActivityList', {
    kind: 'todo', todoStates: ['open'], occurredAfterSeconds: '1790000000', occurredAfterNanos: 0, pageSize: 50,
  }],
  ['localAppActivitySubscribe', { afterChangeSeq: '0' }],
  ['localAppActivityMarkRead', { activityId: 'act_contract', displayedRevision: 1 }],
  ['localAppActivityOpen', { activityId: 'act_contract' }],
  ['localAppActivityOpenRequestsSubscribe'],
  ['localAppActivityOpenRequestComplete', { deliveryId: 'aod_contract', completion: 'opened' }],
  ['localAppAgentManagerSnapshot', { agentHandle, conversationAnchorId: 'contract-anchor' }],
  ['localAppAgentMemoryInspect', { agentHandle, limit: 2, pageToken: 'opaque-page-2' }],
  ['localAppAgentMemoryCorrect', { agentHandle, memoryId: 'memory-contract', correctedContent: 'corrected' }],
  ['localAppAgentMemoryForget', { agentHandle, memoryIds: ['memory-contract'], confirmed: true }],
  ['localAppAgentMemorySwitch', { agentHandle, enabled: false }],
  ['localAppAgentMemoryDelete', { agentHandle, confirmed: true }],
  ['localAppAgentLifeSpaceSnapshot'],
  ['localAppAgentLifeSpaceUpdate', { expectedRevision: '1', intent: { kind: 'apply-tuning', parameters: { weather: 'clear' } } }],
  ['localAppAgentLifeSpaceUpdate', { expectedRevision: '1', intent: { kind: 'set-public-participation', enabled: true } }],
];

async function main() {
  for (const name of ['desktopBundledAppUnary', 'desktopBundledAppStreamOpen', 'desktopBundledAppStreamNext', 'desktopBundledAppStreamClose', 'desktopBundledAppClientStream']) {
    assert.equal(addon[name], undefined, `retired bundled ABI ${name} must not remain`);
  }
  assert.equal(addon.desktopBundledAvatarUnary, undefined, 'removed Avatar-only ABI must not remain as an alias');
  for (const retiredName of ['desktopBundledAvatarStreamOpen', 'desktopBundledAvatarClientStream']) {
    assert.equal(addon[retiredName], undefined, `removed Avatar-only ABI ${retiredName} must not remain`);
  }
  for (const badOffset of [-1, 1.5, 67_108_865]) {
    const outcome = await addon.localAppDisplayReceive({
      action: 'read',
      displayId: 'disp-contract',
      material: 'body',
      offset: badOffset,
      voiceId: '',
    });
    assert.equal(outcome?.status, 'error');
    assert.equal(outcome?.reasonCode, 'invalid-payload', `invalid display offset ${badOffset} must fail before transport`);
  }
  for (const appId of ['nimi.zhiyu', 'nimi.other', '']) {
    await assert.rejects(addon.desktopAssetWriteOpen(appId, Buffer.from([1])), /runtime-service-untrusted/u);
  }
  for (const key of ['q', 'afterId']) {
    assert.throws(() => addon.localAppRealmWorldCoreList({ [key]: 123 }), /String|string/u,
      `localAppRealmWorldCoreList must read the JavaScript ${key} field`);
  }
  assert.throws(
    () => addon.localAppRealmWorldRelationshipList({ worldId: 'world-1', type: 123 }),
    /String|string/u,
    'the Rust raw identifier r#type must expose the declared JavaScript type field',
  );
  assert.equal(
    typeof addon.desktopFirstPartyProductUnaryCancel,
    'function',
    'desktopFirstPartyProductUnaryCancel export is missing',
  );
  const invalidUnaryCancellation = await addon.desktopFirstPartyProductUnaryCancel({
    requestId: '',
  });
  assert.equal(invalidUnaryCancellation?.status, 'error');
  assert.equal(invalidUnaryCancellation?.reasonCode, 'runtime-service-untrusted');
  assert.equal(
    typeof addon.desktopFirstPartyProductUnaryRelease,
    'function',
    'desktopFirstPartyProductUnaryRelease export is missing',
  );
  const invalidUnaryRelease = await addon.desktopFirstPartyProductUnaryRelease({ requestId: '' });
  assert.equal(invalidUnaryRelease?.status, 'error');
  assert.equal(invalidUnaryRelease?.reasonCode, 'runtime-service-untrusted');
  assert.equal(
    typeof addon.localAppConversationVoiceTranscribeCancel,
    'function',
    'localAppConversationVoiceTranscribeCancel export is missing',
  );
  const voiceCancellation = await addon.localAppConversationVoiceTranscribeCancel({
    requestId: 'voice-cancel-contract',
  });
  assert.equal(voiceCancellation?.status, 'ok');
  assert.equal(voiceCancellation?.value?.canceled, true);
  for (const name of ['localAppScenarioExecuteCancel', 'localAppScenarioExecuteRelease']) {
    assert.equal(typeof addon[name], 'function', `${name} export is missing`);
  }
  assert.throws(
    () => addon.localAppScenarioExecute({ spec: { type: 'text-embed', inputs: ['x'] } }),
    /Missing field `requestId`/u,
    'localAppScenarioExecute must take the Host-generated requestId',
  );
  for (const input of [
    { spec: {}, requestId: '' },
    { spec: {}, requestId: 'contract-execute', timeoutMs: 0 },
    { spec: {}, requestId: 'contract-execute', timeoutMs: 120001 },
    { spec: {}, requestId: 'contract-execute', timeoutMs: 1.5 },
  ]) {
    const outcome = await addon.localAppScenarioExecute(input);
    assert.equal(outcome?.status, 'error');
    assert.equal(outcome?.reasonCode, 'invalid-payload', 'an invalid call identity or deadline must fail before transport');
  }
  const executeCancellation = await addon.localAppScenarioExecuteCancel({ requestId: 'contract-execute-cancel' });
  assert.equal(executeCancellation?.status, 'ok');
  assert.equal(executeCancellation?.value?.canceled, true);
  const executeRelease = await addon.localAppScenarioExecuteRelease({ requestId: 'contract-execute-cancel' });
  assert.equal(executeRelease?.status, 'ok');
  assert.equal(executeRelease?.value?.released, true);
  const invalidExecuteCancellation = await addon.localAppScenarioExecuteCancel({ requestId: 'has space' });
  assert.equal(invalidExecuteCancellation?.reasonCode, 'invalid-payload');

  for (const retired of [
    'localAppAgentConfigurationSnapshot',
    'localAppAgentUpdateConfiguration',
    'localAppAgentReadinessSnapshot',
    'localAppAgentAIProfilePreview',
    'localAppAgentAIProfileApply',
    'localAppArtifactPut',
    'localAppArtifactReadBytes',
    'localAppSharedAgentAIProfilePreview',
    'localAppSharedAgentAIProfileApply',
    'localAppTextGenerateCandidate',
  ]) {
    assert.equal(addon[retired], undefined, `${retired} must remain hard-cut`);
  }
  for (const name of [
    'desktopFocusLocalDevelopmentHost',
    'desktopConnectLocalDevelopmentWebPeer',
    'desktopDisconnectLocalDevelopmentWebPeers',
    'localAppScenarioExecute',
    'localAppScenarioExecuteCancel',
    'localAppScenarioExecuteRelease',
    'localAppScenarioJobSubmit',
    'localAppScenarioJobGet',
    'localAppScenarioJobCancel',
    'localAppArtifactRead',
    'localAppArtifactUpload',
    'localAppVoiceAssetsList',
    'localAppTextTurnSubscribe',
    'localAppTextTurnStreamNext',
    'localAppTextTurnStreamClose',
    'localAppScenarioJobSubscribe',
    'localAppScenarioJobStreamNext',
    'localAppScenarioJobStreamClose',
    'localAppAssetReveal',
    'localAppAIConfigOverwrite',
    'localAppAIConfigLocalOptions',
    'localAppAiConfigSeedFromAccountDefault',
    'localAppAiConfigDeleteSlot',
    'localAppSharedAgentAIConfigGet',
    'localAppSharedAgentAIConfigOverwrite',
    'localAppSharedAgentAIConfigLocalOptions',
    'localAppEmbodimentSnapshot',
    'localAppEmbodimentSubscribe',
    'localAppActivityPut',
    'localAppActivityList',
    'localAppActivitySubscribe',
    'localAppActivityMarkRead',
    'localAppActivityOpen',
    'localAppActivityOpenRequestsSubscribe',
    'localAppActivityOpenRequestComplete',
    'localAppRealtimeStreamNext',
    'localAppRealtimeStreamClose',
  ]) {
    assert.equal(typeof addon[name], 'function', `${name} export is missing`);
  }
  const { occurredAtSeconds: _occurredAtSeconds, ...putWithoutSeconds } = activityPutInput;
  const focus = await addon.desktopFocusLocalDevelopmentHost({ supervisorRunId: 'invalid' });
  assert.equal(focus.status, 'error');
  assert.equal(focus.reasonCode, 'runtime-service-untrusted', 'an invalid focus selector must fail before transport');
  const connectWeb = await addon.desktopConnectLocalDevelopmentWebPeer({
    registrationHandle: 'invalid',
    supervisorRunId: 'invalid',
    origin: 'http://shijing.localhost:4401',
    offerSdp: 'v=0\r\n',
  });
  assert.equal(connectWeb.status, 'error');
  assert.equal(connectWeb.reasonCode, 'runtime-service-untrusted', 'an invalid web peer connect selector must fail before transport');
  const disconnectWeb = await addon.desktopDisconnectLocalDevelopmentWebPeers({
    registrationHandle: 'invalid',
    supervisorRunId: 'invalid',
    connectionIds: [],
  });
  assert.equal(disconnectWeb.status, 'error');
  assert.equal(disconnectWeb.reasonCode, 'runtime-service-untrusted', 'an invalid web peer disconnect selector must fail before transport');
  assert.throws(
    () => addon.localAppActivityPut(putWithoutSeconds),
    /Missing field `occurredAtSeconds`/u,
    'localAppActivityPut must take the decimal occurredAtSeconds field',
  );
  const { activityType, ...putWithRendererTypeName } = activityPutInput;
  assert.throws(
    () => addon.localAppActivityPut({ ...putWithRendererTypeName, type: activityType }),
    /Missing field `activityType`/u,
    'localAppActivityPut must take activityType rather than the renderer type field',
  );
  for (const [name, input] of [
    ['localAppActivityPut', { ...activityPutInput, revision: 1.5 }],
    ['localAppActivityPut', { ...activityPutInput, revision: 2 ** 53 }],
    ['localAppActivityPut', { ...activityPutInput, occurredAtSeconds: '01' }],
    ['localAppActivityPut', { ...activityPutInput, occurredAtNanos: 1_000_000_000 }],
    ['localAppActivityList', { todoStates: [], occurredBeforeSeconds: '1', pageSize: 1 }],
    ['localAppActivitySubscribe', { afterChangeSeq: '01' }],
    ['localAppActivityMarkRead', { activityId: 'act_contract', displayedRevision: 0 }],
    ['localAppAgentLifeSpaceUpdate', { expectedRevision: '1', intent: { kind: 'select-preset', preset: 'island' } }],
    ['localAppAgentLifeSpaceUpdate', { expectedRevision: '1', intent: { kind: 'outdoor', open: false } }],
    ['localAppAgentLifeSpaceUpdate', { expectedRevision: '01', intent: { kind: 'restore-default' } }],
    ['localAppAgentLifeSpaceUpdate', { expectedRevision: '1', intent: { kind: 'apply-tuning' } }],
  ]) {
    const outcome = await addon[name](input);
    assert.equal(outcome?.status, 'error', `${name} must reject a malformed numeric input`);
    assert.equal(outcome?.reasonCode, 'invalid-payload', `${name} must reject before transport`);
  }
  assert.equal(typeof addon.localAppAIConfigGet, 'function', 'localAppAIConfigGet export is missing');
  const aiConfigGet = addon.localAppAIConfigGet({ slotId: 'main', includeRecords: true });
  assert.equal(typeof aiConfigGet?.then, 'function', 'localAppAIConfigGet must return a Promise');
  assert.throws(
    () => addon.localAppAiConfigSeedFromAccountDefault({}),
    /Missing field `slots`/u,
    'localAppAiConfigSeedFromAccountDefault must require slots',
  );
  assert.throws(
    () => addon.localAppAiConfigDeleteSlot({ slotId: 'draft_slot' }),
    /Missing field `expectedRevision`/u,
    'localAppAiConfigDeleteSlot must require expectedRevision',
  );
  for (const [name, input] of [
    ['localAppSharedAgentAIConfigOverwrite', { slotId: 'main', expectedRevision: '0', capabilities: [] }],
    ['localAppSharedAgentAIConfigLocalOptions', { kind: 'preset-voices', capabilityContract: '', slotId: 'main' }],
  ]) {
    const outcome = await addon[name](input);
    assert.equal(outcome?.status, 'error', `${name} must reject slotId`);
    assert.equal(outcome?.reasonCode, 'invalid-payload', `${name} must fail closed before transport`);
  }
  const aiConfigOutcomes = [
    addon.localAppAIConfigOverwrite({ slotId: 'main', expectedRevision: '0', capabilities: [] }),
    addon.localAppAIConfigLocalOptions({
      kind: 'local-loadouts', capabilityContract: 'text.generate', search: '',
    }),
    addon.localAppAIConfigLocalOptions({
      kind: 'preset-voices', capabilityContract: '', slotId: 'main',
    }),
    addon.localAppAiConfigSeedFromAccountDefault({
      slots: [{ slotId: 'main', capabilityContracts: ['text.generate'], routePolicy: 'local-only' }],
    }),
    addon.localAppAiConfigDeleteSlot({ slotId: 'draft_slot', expectedRevision: '1' }),
    addon.localAppScenarioExecute({
      spec: { type: 'text-embed', inputs: ['x'] },
      requestId: 'contract-execute-selection',
      selection: { slotId: 'main', expectedRevision: '1' },
      routePolicy: 'local-only',
    }),
    addon.localAppScenarioJobSubmit({
      spec: { type: 'speech-transcribe', mimeType: 'audio/wav', inputs: [{ role: 'source', ref: { artifactId: 'audio-1' }, mediaKind: 'audio' }] },
      selection: { slotId: 'main' },
      routePolicy: 'local-only',
    }),
    addon.localAppTextTurnSubscribe({
      messages: [{ role: 'user', text: 'hello' }],
      selection: { slotId: 'main', expectedRevision: '1' },
      routePolicy: 'local-only',
    }),
    addon.localAppAiRealtimeOpen({
      inputAudio: { codec: 'pcm_s16le', sampleRateHz: 16000, channels: 1 },
      audioOutputEnabled: true,
      initialInstruction: '',
      selection: { slotId: 'main' },
      routePolicy: 'local-only',
    }),
    addon.localAppVideoSessionOpen({
      referenceImageArtifactId: 'img-1',
      width: 1280,
      height: 720,
      pixelFormat: 'rgb8',
      selection: { slotId: 'main' },
      routePolicy: 'local-only',
    }),
    addon.localAppSharedAgentAIConfigGet(),
    addon.localAppSharedAgentAIConfigOverwrite({ expectedRevision: '0', capabilities: [] }),
    addon.localAppSharedAgentAIConfigLocalOptions({
      kind: 'cloud-connectors', capabilityContract: 'text.generate', search: '',
    }),
  ];
  for (const outcome of aiConfigOutcomes) {
    assert.equal(typeof outcome?.then, 'function', 'AIConfig native operation must return a Promise');
  }
  const outcomes = [aiConfigGet, ...aiConfigOutcomes, ...calls.map(([name, input]) => {
    assert.equal(typeof addon[name], 'function', `${name} export is missing`);
    let operation;
    assert.doesNotThrow(() => {
      operation = addon[name](input);
    }, `${name} must accept the canonical JS agentHandle field`);
    assert.equal(typeof operation?.then, 'function', `${name} must return a Promise`);
    return operation;
  })];

  for (const outcome of await Promise.all(outcomes)) {
    assert.equal(outcome?.status, 'error', 'unavailable protected operations must fail closed');
    assert.equal(typeof outcome.reasonCode, 'string');
    assert.ok(outcome.reasonCode.length > 0);
  }

  assert.equal(typeof addon.localAppConversationToolCallsList, 'undefined');
  assert.equal(typeof addon.localAppConversationToolResultSubmit, 'undefined');
  assert.equal((await addon.localAppConversationSendTurn({ agentHandle, conversationAnchorId: 'anchor', requestId: 'req', parts: [{ kind: 'text', text: 'business' }], work: {} })).reasonCode, 'invalid-payload');

  const removedInputs = [
    ['localAppConversationOpen', { selectedAgentHandle: agentHandle }],
    ['localAppConversationSendTurn', {
      selectedAgentHandle: agentHandle,
      conversationAnchorId: 'contract-anchor',
      requestId: 'contract-request',
      text: 'contract',
    }],
    ['localAppConversationInterruptTurn', {
      selectedAgentHandle: agentHandle,
      conversationAnchorId: 'contract-anchor',
    }],
    ['localAppConversationSnapshot', {
      selectedAgentHandle: agentHandle,
      conversationAnchorId: 'contract-anchor',
    }],
    ['localAppConversationSubscribe', {
      selectedAgentHandle: agentHandle,
      conversationAnchorId: 'contract-anchor',
    }],
  ];
  for (const [name, input] of removedInputs) {
    if (name === 'localAppConversationSendTurn') {
      assert.equal((await addon[name](input)).reasonCode, 'invalid-payload');
      continue;
    }
    assert.throws(
      () => addon[name](input),
      /Missing field `agentHandle`/u,
      `${name} must not retain selectedAgentHandle as a compatibility alias`,
    );
  }

  for (const name of [
    'localAppAgentSessionUnary',
    'localAppAgentSessionStreamOpen',
    'localAppAgentSessionStreamNext',
    'localAppAgentSessionStreamClose',
    'localAppTunnelOpen',
    'localAppTunnelSend',
    'localAppTunnelNext',
    'localAppTunnelClose',
    'harnessRunJobProcess',
    'harnessSpawnJobProcess',
    'harnessWaitJobProcess',
    'harnessKillJobProcess',
    'harnessReadJobOutput',
    'harnessPollJobProcess',
    'harnessVerifyWorkspacePath',
    'harnessSecureReadFile',
    'harnessSecureWriteFile',
    'harnessSecureDeleteFile',
  ]) {
    assert.equal(typeof addon[name], 'function', `${name} export is missing`);
  }
  for (const [name, input] of [
    ['harnessKillJobProcess', { jobId: 'nonexistent-job-id' }],
    ['harnessPollJobProcess', { jobId: 'nonexistent-job-id', releaseIfExited: true }],
    ['harnessReadJobOutput', { jobId: 'nonexistent-job-id', timeoutMs: 10 }],
    ['harnessWaitJobProcess', { jobId: 'nonexistent-job-id', timeoutMs: 10 }],
  ]) {
    const missing = await addon[name](input);
    assert.equal(missing?.status, 'error', `${name} must fail closed for missing jobId`);
    assert.equal(missing?.reasonCode, 'not-found', `${name} must return not-found for missing jobId`);
  }
  const badAgentSessionClose = await addon.localAppAgentSessionStreamClose({ streamId: 'nonexistent-stream' });
  assert.equal(badAgentSessionClose?.status, 'ok');
  assert.equal(badAgentSessionClose?.value?.closed, false);

  assert.throws(
    () => addon.localAppTunnelOpen({}),
    /Missing field `routes`/u,
    'localAppTunnelOpen must require routes',
  );
  assert.throws(
    () => addon.localAppTunnelSend({ tunnelId: 'local-app-tunnel-1' }),
    /Missing field `frameBytes`/u,
    'localAppTunnelSend must require frameBytes',
  );
  assert.throws(
    () => addon.localAppTunnelNext({}),
    /Missing field `tunnelId`/u,
    'localAppTunnelNext must require tunnelId',
  );
  assert.throws(
    () => addon.localAppTunnelClose({}),
    /Missing field `tunnelId`/u,
    'localAppTunnelClose must require tunnelId',
  );
  for (const badRoutes of [
    [{ path: 'no-slash', methods: ['GET'] }],
    [{ path: '/api/*', methods: ['GET'] }],
    [{ path: '/api/../escape', methods: ['GET'] }],
    [{ path: '/api/reports/..', methods: ['GET'] }],
    [{ path: '/api/reports/.', methods: ['GET'] }],
    [{ path: '/api/empty' }],
    [{ path: '/api/bad-method', methods: ['TRACE'] }],
    [{ path: '/api/events', methods: ['GET'] }, { path: '/api/events' }],
  ]) {
    const res = await addon.localAppTunnelOpen({ routes: badRoutes });
    assert.equal(res?.status, 'error', 'localAppTunnelOpen must reject malformed routes');
    assert.equal(res?.reasonCode, 'invalid-payload', 'malformed tunnel routes must fail before transport');
  }
  const tunnelOpenUnavailable = await addon.localAppTunnelOpen({
    routes: [
      { path: '/api/workspaces', methods: ['GET', 'POST'] },
      { path: '/api/reports/v1..v2.pdf', methods: ['GET'] },
      { path: '/api/ws/agent', websocket: true },
      { path: '/api/events', methods: ['GET'] },
      { path: '/api/events', websocket: true },
    ],
  });
  assert.equal(tunnelOpenUnavailable?.status, 'error', 'localAppTunnelOpen without runtime must fail closed');
  assert.equal(typeof tunnelOpenUnavailable?.reasonCode, 'string');
  assert.ok(tunnelOpenUnavailable.reasonCode.length > 0);
  assert.notEqual(tunnelOpenUnavailable.reasonCode, 'invalid-payload');

  // Minimal valid protobuf RemoteTunnelFrame: field 1 (kind) = 6 (GOAWAY) => 0x08 0x06.
  const validGoawayFrame = Buffer.from([0x08, 0x06]);
  // Invalid RemoteTunnelFrame: field 1 (kind) = 0 (UNSPECIFIED), field 2 (stream_id) = 1 => 0x10 0x01.
  const unspecifiedKindFrame = Buffer.from([0x10, 0x01]);
  for (const input of [
    { tunnelId: '', frameBytes: validGoawayFrame },
    { tunnelId: 'has space', frameBytes: validGoawayFrame },
    { tunnelId: 'local-app-tunnel-1', frameBytes: Buffer.alloc(0) },
    { tunnelId: 'local-app-tunnel-1', frameBytes: Buffer.alloc(1024 * 1024 + 1) },
    { tunnelId: 'local-app-tunnel-1', frameBytes: Buffer.from([0xff, 0xff, 0xff]) },
    { tunnelId: 'local-app-tunnel-1', frameBytes: unspecifiedKindFrame },
  ]) {
    const res = await addon.localAppTunnelSend(input);
    assert.equal(res?.status, 'error');
    assert.equal(res?.reasonCode, 'invalid-payload', 'invalid tunnel send input must fail before lookup');
  }
  const missingTunnelSend = await addon.localAppTunnelSend({
    tunnelId: 'nonexistent-tunnel',
    frameBytes: validGoawayFrame,
  });
  assert.equal(missingTunnelSend?.status, 'error');
  assert.equal(missingTunnelSend?.reasonCode, 'not-found');

  const badTunnelNext = await addon.localAppTunnelNext({ tunnelId: '' });
  assert.equal(badTunnelNext?.status, 'error');
  assert.equal(badTunnelNext?.reasonCode, 'invalid-payload');
  const missingTunnelNext = await addon.localAppTunnelNext({ tunnelId: 'nonexistent-tunnel' });
  assert.equal(missingTunnelNext?.status, 'error');
  assert.equal(missingTunnelNext?.reasonCode, 'not-found');

  const badTunnelClose = await addon.localAppTunnelClose({ tunnelId: '' });
  assert.equal(badTunnelClose?.status, 'error');
  assert.equal(badTunnelClose?.reasonCode, 'invalid-payload');
  const missingTunnelClose = await addon.localAppTunnelClose({ tunnelId: 'nonexistent-tunnel' });
  assert.equal(missingTunnelClose?.status, 'ok');
  assert.equal(missingTunnelClose?.value?.closed, false);

  for (const badPath of ['@src/index.ts', 'file:///C:/Windows/win.ini', 'foo.txt:Zone.Identifier', '../escape.env', 'trailing.']) {
    const res = await addon.harnessVerifyWorkspacePath({
      workspaceRoot: crateRoot,
      relativePath: badPath,
      expectDirectory: false,
    });
    assert.equal(res?.status, 'error', `harnessVerifyWorkspacePath must reject ${badPath}`);
  }
  const goodPath = await addon.harnessVerifyWorkspacePath({
    workspaceRoot: crateRoot,
    relativePath: 'Cargo.toml',
    expectDirectory: false,
  });
  assert.equal(goodPath?.status, 'ok', 'harnessVerifyWorkspacePath must accept workspace Cargo.toml');
  assert.equal(goodPath?.value?.nNumberOfLinks, 1);
  if (process.platform === 'darwin') {
    await require('./darwin-workspace.cjs').checkDarwinWorkspace(addon);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

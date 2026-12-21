import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { modelConfigCapabilityPosture } from '@nimiplatform/sdk/ai';
import { createNimiError, isNimiError, ReasonCode } from '@nimiplatform/sdk/types';
import { answer, answerWithMetadata } from '../sdk/01-first-call.ts';
import {
  ensureSlotReady,
  listSlotModelOptions,
  seedTextSlotFromAccountDefault,
  useLocalTextGeneration,
} from '../sdk/03-ai-config.ts';
import { answerWithCallerTools, streamSummary, summarize } from '../sdk/04-vercel-ai-sdk.ts';
import {
  annotateEnglish,
  cancelScenarioJob,
  readEnglishAnnotation,
  recoverSubmittedJob,
  subscribeJobProgress,
  waitWithAbort,
} from '../sdk/05-scenario-job.ts';
import { classifyAppFailure, nimiFailureDetails } from '../sdk/06-errors.ts';
import {
  deleteVoiceAsset,
  listVoiceAssets,
  submitVoiceDescription,
  waitForCreatedVoice,
} from '../sdk/07-voice-create.ts';
import { beginRemoteLogin, generateThroughPrimaryRuntime } from '../sdk/08-remote-runtime.ts';
import { extractStructuredSummary, runCallerToolLoop } from '../sdk/10-tools-and-structured.ts';
import {
  classifySupportTicket,
  embedDocuments,
  rerankDocuments,
} from '../sdk/11-embeddings-rerank-decide.ts';
import {
  listAuthorizedAgents,
  readAppAssetBytes,
  readJsonDocumentOrDefault,
  removeJsonDocument,
  runRealtimeTextTurn,
  saveJsonDocument,
  sendAgentMessage,
  writeAppAsset,
} from '../sdk/12-storage-and-agents.ts';
import {
  createHarnessBackedTextModel,
  verifyMockStreamAndToolCall,
} from '../sdk/13-testing-with-sdk.ts';
import {
  describeAppOperationFailure,
  onShellRevoked,
  readAppSessionPosture,
  readShellAccessPosture,
} from '../sdk/advanced/app-access.ts';
import {
  checkDesktopProtectedHealth,
  createStandaloneRealm,
  createStandaloneRuntime,
  generateWithStandaloneRuntime,
  readRealmCurrentAccount,
} from '../integrations/standalone-runtime-realm.ts';

test('01-first-call: answer and answerWithMetadata forward slotId, timeoutMs, and signal', async () => {
  const recorded = [];
  const client = {
    ai: {
      scenario: {
        execute: async (spec, options) => {
          recorded.push({ spec, options });
          return {
            traceId: 'trace-01',
            output: {
              type: 'text-generate',
              finishReason: 'stop',
              usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
              items: [
                { type: 'reasoning-summary', text: 'internal' },
                { type: 'text', text: 'Hello ' },
                { type: 'text', text: 'world' },
              ],
            },
          };
        },
      },
    },
  };

  assert.equal(await answer(client, 'Say hi', 'main'), 'Hello world');
  const controller = new AbortController();
  const meta = await answerWithMetadata(client, 'Say hi', {
    slotId: 'fast',
    timeoutMs: 10_000,
    signal: controller.signal,
  });
  assert.equal(meta.text, 'Hello world');
  assert.equal(meta.finishReason, 'stop');
  assert.equal(meta.traceId, 'trace-01');
  assert.equal(recorded[1].options.timeoutMs, 10_000);
  assert.equal(recorded[1].options.signal, controller.signal);
  assert.deepEqual(recorded[1].options.selection, { slotId: 'fast' });
});

test('03-ai-config: Nimi Center handoff uses real ModelConfigCapabilityPosture values, plus seeding, options, and overwrite', async () => {
  const opened = [];
  const checkShell = (slot) => ({
    getSlotState: () => slot,
    openCenter: (target) => opened.push(target),
  });

  // Real SDK-computed postures for local, cloud, external, and not-configured intents
  const localPosture = modelConfigCapabilityPosture(
    { capabilityContract: 'text.generate', requiredFeatures: [], route: { oneofKind: 'local', local: {} } },
    undefined,
  );
  const cloudPosture = modelConfigCapabilityPosture(
    {
      capabilityContract: 'text.generate',
      requiredFeatures: [],
      route: {
        oneofKind: 'cloud',
        cloud: {
          connectorRef: 'conn-1',
          target: { provider: 'openai', modelId: 'gpt-4.1-mini', targetSource: 'catalog' },
        },
      },
    },
    undefined,
  );
  const externalPosture = modelConfigCapabilityPosture(
    {
      capabilityContract: 'text.generate',
      requiredFeatures: [],
      route: {
        oneofKind: 'external',
        external: { executorRef: 'ollama-1', targetRef: 'qwen3:8b' },
      },
    },
    undefined,
  );
  const notConfiguredPosture = modelConfigCapabilityPosture(undefined, undefined);

  assert.equal(localPosture, 'local-configured');
  assert.equal(cloudPosture, 'cloud-configured');
  assert.equal(externalPosture, 'external-configured');
  assert.equal(notConfiguredPosture, 'not-configured');

  // Unconfigured, blocked, missing, unset source, and bogus 'ready' posture must open Nimi Center
  for (const rejectedSlot of [
    null,
    { slotId: 'main', source: 'unset', posture: notConfiguredPosture },
    { slotId: 'main', source: 'local', posture: 'local-selection-missing' },
    { slotId: 'main', source: 'local', posture: 'local-configuration-blocked' },
    { slotId: 'main', source: 'cloud', posture: 'cloud-configuration-unavailable' },
    { slotId: 'main', source: 'local-service', posture: 'external-selection-missing' },
    { slotId: 'main', source: 'unset', posture: localPosture },
    { slotId: 'main', source: 'local', posture: 'ready' },
  ]) {
    opened.length = 0;
    assert.equal(ensureSlotReady(checkShell(rejectedSlot), 'main'), false);
    assert.deepEqual(opened, [{ section: 'models', slotId: 'main' }]);
  }

  // Real configured postures allow proceeding without opening Nimi Center
  for (const configuredSlot of [
    { slotId: 'main', source: 'local', posture: localPosture },
    { slotId: 'main', source: 'cloud', posture: cloudPosture },
    { slotId: 'main', source: 'local-service', posture: externalPosture },
  ]) {
    const shell = {
      getSlotState: () => configuredSlot,
      openCenter: () => { throw new Error(`must not open center for ${configuredSlot.posture}`); },
    };
    assert.equal(ensureSlotReady(shell, 'main'), true);
  }

  let overwriteArg;
  const client = {
    aiConfig: {
      seedFromAccountDefault: async (input) => ({ seededSlots: input.slots.map((s) => s.slotId), missingSlots: [] }),
      listOptions: async (query) => ({ kind: query.kind, options: [], truncated: false }),
      get: async () => ({
        revision: '7',
        config: {
          capabilities: [
            { capabilityContract: 'text.embed', requiredFeatures: [], route: { oneofKind: 'local', local: {} } },
          ],
        },
      }),
      overwrite: async (input) => {
        overwriteArg = input;
        return { outcome: 'committed', revision: '8', config: { capabilities: input.capabilities } };
      },
    },
  };

  const seeded = await seedTextSlotFromAccountDefault(client, 'writer');
  assert.deepEqual(seeded.seededSlots, ['writer']);

  const options = await listSlotModelOptions(client, 'text.generate');
  assert.equal(options.localLoadouts.kind, 'local-loadouts');
  assert.equal(options.cloudConnectors.kind, 'cloud-connectors');

  const saved = await useLocalTextGeneration(client, 'writer');
  assert.equal(saved.outcome, 'committed');
  assert.equal(overwriteArg.slotId, 'writer');
  assert.equal(overwriteArg.expectedRevision, '7');
  assert.equal(overwriteArg.capabilities.length, 2);
});

test('04-vercel-ai-sdk: AI SDK 7 generateText, streamText, and caller-owned tools', async () => {
  const simpleClient = {
    ai: {
      text: {
        streamTurn: async () => ({
          cancel: async () => {},
          async *[Symbol.asyncIterator]() {
            yield { type: 'delta', sequence: '1', traceId: 'v1', itemIndex: 0, text: '- Bullet 1\n' };
            yield { type: 'delta', sequence: '2', traceId: 'v1', itemIndex: 0, text: '- Bullet 2' };
            yield { type: 'completed', sequence: '3', traceId: 'v1', finishReason: 'stop' };
          },
        }),
      },
    },
  };

  const summary = await summarize(simpleClient, 'Raw note', 'main');
  assert.equal(summary, '- Bullet 1\n- Bullet 2');

  const streamed = [];
  const fullStream = await streamSummary(simpleClient, 'Raw note', (d) => streamed.push(d), { slotId: 'main' });
  assert.equal(fullStream, '- Bullet 1\n- Bullet 2');
  assert.deepEqual(streamed, ['- Bullet 1\n', '- Bullet 2']);

  let step = 0;
  const lookedUp = [];
  const toolClient = {
    ai: {
      text: {
        streamTurn: async () => {
          step += 1;
          if (step === 1) {
            return {
              cancel: async () => {},
              async *[Symbol.asyncIterator]() {
                yield {
                  type: 'tool-call',
                  sequence: '1',
                  traceId: 'v2',
                  itemIndex: 0,
                  toolCall: { id: 'call_1', name: 'lookupNote', arguments: { topic: 'roadmap' } },
                };
                yield { type: 'completed', sequence: '2', traceId: 'v2', finishReason: 'tool-calls' };
              },
            };
          }
          return {
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { type: 'delta', sequence: '1', traceId: 'v3', itemIndex: 0, text: 'Roadmap ships Friday.' };
              yield { type: 'completed', sequence: '2', traceId: 'v3', finishReason: 'stop' };
            },
          };
        },
      },
    },
  };

  const answerText = await answerWithCallerTools(
    toolClient,
    'When does roadmap ship?',
    async (topic) => {
      lookedUp.push(topic);
      return 'Launch target: Friday';
    },
    { slotId: 'main', maxSteps: 4 },
  );
  assert.deepEqual(lookedUp, ['roadmap']);
  assert.equal(answerText, 'Roadmap ships Friday.');
  assert.equal(step, 2);
});

test('05-scenario-job: clientSubmissionId, lookupSubmission, subscribe, abort-safe delay, and cancel', async () => {
  const controller = new AbortController();
  const abortReason = new Error('stopped waiting');
  const pendingDelay = waitWithAbort(60_000, controller.signal);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  controller.abort(abortReason);
  await assert.rejects(pendingDelay, (err) => err === abortReason);

  const preparedIds = [];
  const submittedIds = [];
  let pollCount = 0;
  let subCanceled = 0;
  const client = {
    ai: {
      scenarioJobs: {
        submit: async (_spec, options) => ({ job: { jobId: `job_for_${options.clientSubmissionId}`, status: 'queued' } }),
        lookupSubmission: async (clientSubmissionId) => ({ job: { jobId: `job_for_${clientSubmissionId}`, status: 'running' } }),
        get: async (jobId) => {
          pollCount += 1;
          if (pollCount === 1) return { job: { jobId, status: 'running', scenarioType: 'text-annotate' } };
          return {
            job: {
              jobId,
              status: 'completed',
              scenarioType: 'text-annotate',
              textAnnotation: { documents: [{ language: 'en', tokens: [] }] },
            },
          };
        },
        subscribe: async (jobId) => ({
          cancel: async () => { subCanceled += 1; },
          async *[Symbol.asyncIterator]() {
            yield { eventType: 'running', sequence: '1', traceId: 't1', timestamp: null, job: { jobId, status: 'running' } };
            yield { eventType: 'completed', sequence: '2', traceId: 't1', timestamp: null, job: { jobId, status: 'completed' } };
          },
        }),
        cancel: async (jobId, reason) => ({ job: { jobId, status: 'canceled', reasonDetail: reason } }),
      },
    },
  };

  const docs = await annotateEnglish(client, ['Hello world'], (jobId) => submittedIds.push(jobId), {
    clientSubmissionId: 'sub-123',
    pollIntervalMs: 1,
    onPrepared: (id) => preparedIds.push(id),
  });
  assert.deepEqual(preparedIds, ['sub-123']);
  assert.deepEqual(submittedIds, ['job_for_sub-123']);
  assert.equal(docs.length, 1);

  const recovered = await recoverSubmittedJob(client, 'sub-123');
  assert.equal(recovered.job.jobId, 'job_for_sub-123');

  const events = [];
  const finalGet = await subscribeJobProgress(client, 'job_for_sub-123', (ev) => events.push(ev.eventType));
  assert.deepEqual(events, ['running', 'completed']);
  assert.equal(subCanceled, 1);
  assert.equal(finalGet.job.status, 'completed');

  const canceled = await cancelScenarioJob(client, 'job_for_sub-123');
  assert.equal(canceled.status, 'canceled');

  const readDocs = await readEnglishAnnotation(client, 'job_for_sub-123', undefined, 1);
  assert.equal(readDocs.length, 1);
});

test('05-scenario-job: an abort during subscribe does not start waiting or cancel twice', async () => {
  const controller = new AbortController();
  let pulls = 0;
  let cancels = 0;
  const client = { ai: { scenarioJobs: {
    subscribe: async () => {
      controller.abort(new Error('left the view'));
      return {
        cancel: async () => { cancels += 1; },
        async *[Symbol.asyncIterator]() { pulls += 1; },
      };
    },
  } } };
  await assert.rejects(subscribeJobProgress(client, 'job', assert.fail, controller.signal), /left the view/);
  assert.equal(pulls, 0);
  assert.equal(cancels, 1);
});

test('06-errors: inspects NimiError and classifies interruptions, offline, and ReasonCodes', () => {
  assert.equal(nimiFailureDetails(new Error('plain')), null);

  const uncertain = createNimiError({
    message: 'Runtime restarted during submit',
    reasonCode: ReasonCode.AI_EXECUTION_INTERRUPTED,
    actionHint: 'lookup_submission',
    traceId: 'trace-uncertain',
    interruption: { cause: 'runtime-restart', resubmitDisposition: 'outcome-uncertain' },
  });
  assert.equal(nimiFailureDetails(uncertain)?.traceId, 'trace-uncertain');
  const uncertainPlan = classifyAppFailure(uncertain);
  assert.equal(uncertainPlan.action, 'inspect-existing-work');
  assert.equal(uncertainPlan.retryable, false);

  const safeRetry = createNimiError({
    message: 'Restarted before dispatch',
    reasonCode: ReasonCode.AI_EXECUTION_INTERRUPTED,
    traceId: 'trace-retry',
    interruption: { cause: 'runtime-restart', resubmitDisposition: 'caller-may-resubmit' },
  });
  assert.equal(classifyAppFailure(safeRetry).action, 'retry-later');

  const revoked = createNimiError({
    message: 'Access revoked',
    reasonCode: ReasonCode.APP_SCOPE_REVOKED,
    traceId: 'trace-revoked',
  });
  assert.equal(classifyAppFailure(revoked).action, 'reauthorize');

  const notConfigured = createNimiError({
    message: 'No model configured',
    reasonCode: ReasonCode.AI_LOADOUT_NOT_CONFIGURED,
    traceId: 'trace-cfg',
  });
  assert.equal(classifyAppFailure(notConfigured).action, 'configure-model');

  const rateLimited = createNimiError({
    message: 'Too many requests',
    reasonCode: ReasonCode.AI_PROVIDER_RATE_LIMITED,
    retryable: true,
    traceId: 'trace-429',
  });
  assert.equal(classifyAppFailure(rateLimited).action, 'retry-later');

  const offline = createNimiError({
    message: 'Runtime unreachable',
    reasonCode: 'RUNTIME_UNAVAILABLE',
    traceId: 'trace-off',
  });
  const offlinePlan = classifyAppFailure(offline);
  assert.equal(offlinePlan.action, 'check-offline');
  assert.equal(offlinePlan.offlineOwner, 'runtime');

  const remoteDisconnected = createNimiError({
    message: 'Remote WebRTC channel closed',
    reasonCode: 'SDK_RUNTIME_REMOTE_UNAVAILABLE',
    traceId: 'trace-remote',
  });
  const remotePlan = classifyAppFailure(remoteDisconnected);
  assert.equal(remotePlan.action, 'check-offline');
  assert.equal(remotePlan.offlineOwner, null);

  const missingConfig = createNimiError({
    message: 'No active AI config for slot',
    reasonCode: 'AI_CONFIG_NOT_FOUND',
    traceId: 'trace-ai-cfg',
  });
  assert.equal(classifyAppFailure(missingConfig).action, 'configure-model');

  const sessionRevoked = createNimiError({
    message: 'Local app session revoked',
    reasonCode: 'LOCAL_APP_SESSION_REVOKED',
    traceId: 'trace-local-revoked',
  });
  assert.equal(classifyAppFailure(sessionRevoked).action, 'reauthorize');

  const integrationDenied = createNimiError({
    message: 'Operation not permitted',
    reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
    traceId: 'trace-int-denied',
    details: { reasonMetadata: { integration_reason: 'INTEGRATION_PERMISSION_REQUIRED' } },
  });
  const integrationPlan = classifyAppFailure(integrationDenied);
  assert.equal(integrationPlan.action, 'reauthorize');
  assert.equal(integrationPlan.integrationReason, 'INTEGRATION_PERMISSION_REQUIRED');

  const remoteDenied = createNimiError({
    message: 'INTEGRATION_PERMISSION_REQUIRED',
    reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
  });
  assert.equal(classifyAppFailure(remoteDenied).action, 'reauthorize');

  const otherFailure = createNimiError({
    message: 'INTEGRATION_PERMISSION_REQUIRED',
    reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
    details: { reasonMetadata: { integration_reason: 'INTEGRATION_INPUT_INVALID' } },
  });
  assert.equal(classifyAppFailure(otherFailure).action, 'report-error');

  const mentionedInText = createNimiError({
    message: 'Unexpected response while checking INTEGRATION_PERMISSION_REQUIRED',
    reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
  });
  assert.equal(classifyAppFailure(mentionedInText).action, 'report-error');
  assert.equal(classifyAppFailure(new Error('INTEGRATION_PERMISSION_REQUIRED')).integrationReason, undefined);

  const undeclaredDomain = createNimiError({
    message: 'app_access domain not declared',
    reasonCode: 'LOCAL_APP_OPERATION_UNAVAILABLE',
    traceId: 'trace-domain',
  });
  assert.equal(classifyAppFailure(undeclaredDomain).action, 'report-error');
});

test('07-voice-create: full lifecycle submit -> poll -> list -> delete', async () => {
  let getCalls = 0;
  const deletedIds = [];
  const client = {
    ai: {
      scenarioJobs: {
        submit: async (spec, options) => {
          assert.equal(spec.type, 'voice-create');
          assert.equal(spec.language, 'ja');
          assert.equal(options.clientSubmissionId, 'voice-sub-1');
          return { job: { jobId: 'voice-job-1', status: 'queued' } };
        },
        get: async (jobId) => {
          getCalls += 1;
          if (getCalls === 1) return { job: { jobId, status: 'running' }, asset: null, voiceReference: null };
          return {
            job: { jobId, status: 'completed' },
            asset: { voiceAssetId: 'va_123', creationSource: 'text-description', status: 'active', createdAt: null, updatedAt: null, expiresAt: null },
            voiceReference: { kind: 'voice_asset_id', voiceAssetId: 'va_123' },
          };
        },
      },
      voiceAssets: {
        list: async () => ({
          assets: [{ voiceAssetId: 'va_123', creationSource: 'text-description', status: 'active', createdAt: null, updatedAt: null, expiresAt: null }],
          nextPageToken: '',
        }),
        delete: async (voiceAssetId) => {
          deletedIds.push(voiceAssetId);
          return { deleted: true };
        },
      },
    },
  };

  const submitted = await submitVoiceDescription(client, 'voice-sub-1', 'Calm narrator', 'Hello', {
    language: 'ja',
    preferredName: 'Narrator',
  });
  const created = await waitForCreatedVoice(client, submitted.job.jobId, undefined, 1);
  assert.equal(created.voiceAssetId, 'va_123');

  const listed = await listVoiceAssets(client, 10);
  assert.equal(listed.assets.length, 1);

  const deleted = await deleteVoiceAsset(client, created.voiceAssetId);
  assert.equal(deleted.deleted, true);
  assert.deepEqual(deletedIds, ['va_123']);
});

test('08-remote-runtime: beginRemoteLogin generates PKCE challenge and rejects inactive session on connect', async () => {
  const { authorizationUrl, transaction } = await beginRemoteLogin({
    realmBaseUrl: 'https://realm.nimi.ai',
    officialWebBaseUrl: 'https://nimi.ai',
    realmEnvironmentId: 'production',
    appId: 'dev.nimi.examples.remote',
    clientId: 'client_123',
    redirectUri: 'https://app.example.com/callback',
    currentUserContext: () => 'user-session-1',
  });
  const parsed = new URL(authorizationUrl);
  assert.equal(parsed.pathname, '/account/connect');
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsed.searchParams.get('state'), transaction.state);

  const inactiveSession = { active: false, closed: true, signal: AbortSignal.abort() };
  await assert.rejects(
    generateThroughPrimaryRuntime(inactiveSession, 'Hello', new AbortController().signal),
  );
});

test('10-tools-and-structured: only declared, own handlers can execute and cancellation stops the batch', async () => {
  const controller = new AbortController();
  const executed = [];
  const handlers = Object.create({ inherited: () => executed.push('inherited') });
  handlers.undeclared = () => executed.push('undeclared');
  handlers.stop = () => { executed.push('stop'); controller.abort(new Error('stop batch')); };
  handlers.later = () => executed.push('later');
  const names = ['inherited', 'undeclared', 'stop', 'later'];
  const tools = names.filter(name => name !== 'undeclared').map(name => ({
    type: 'function', name, description: name, inputSchema: { type: 'object', properties: {} },
  }));
  const client = { ai: { text: { streamTurn: async () => ({
    cancel: async () => {},
    async *[Symbol.asyncIterator]() {
      for (const [i, name] of names.entries()) {
        yield { type: 'tool-call', sequence: String(i + 1), traceId: 't', itemIndex: i,
          toolCall: { id: 'call_' + i, name, arguments: {} } };
      }
      yield { type: 'completed', sequence: '5', traceId: 't', finishReason: 'tool-calls' };
    },
  }) } } };
  await assert.rejects(runCallerToolLoop(client, 'test', tools, handlers, { signal: controller.signal }), /stop batch/);
  assert.deepEqual(executed, ['stop']);
});

test('10-tools-and-structured: structured JSON Schema extraction and caller tool loop with continuity', async () => {
  const jsonClient = {
    ai: {
      text: {
        streamTurn: async (input) => {
          assert.equal(input.responseFormat?.type, 'json-schema');
          return {
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield {
                type: 'delta',
                sequence: '1',
                traceId: 't1',
                itemIndex: 0,
                text: JSON.stringify({ title: 'Release', keyPoints: ['Ship Friday'], actionRequired: true }),
              };
              yield { type: 'completed', sequence: '2', traceId: 't1', finishReason: 'stop' };
            },
          };
        },
      },
    },
  };
  const parsed = await extractStructuredSummary(jsonClient, 'Ship Friday!');
  assert.equal(parsed.title, 'Release');
  assert.equal(parsed.actionRequired, true);

  const seenMessages = [];
  let turn = 0;
  const loopClient = {
    ai: {
      text: {
        streamTurn: async (input) => {
          seenMessages.push(input.messages);
          turn += 1;
          if (turn === 1) {
            return {
              cancel: async () => {},
              async *[Symbol.asyncIterator]() {
                yield {
                  type: 'reasoning-continuity',
                  sequence: '1',
                  traceId: 't1',
                  itemIndex: 0,
                  carrier: { kind: 'test-carrier', version: 1, payload: [1, 2, 3] },
                };
                yield {
                  type: 'tool-call',
                  sequence: '2',
                  traceId: 't1',
                  itemIndex: 1,
                  toolCall: { id: 'tc_1', name: 'double', arguments: { value: 21 } },
                };
                yield { type: 'completed', sequence: '3', traceId: 't1', finishReason: 'tool-calls' };
              },
            };
          }
          return {
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { type: 'delta', sequence: '1', traceId: 't2', itemIndex: 0, text: 'The answer is 42.' };
              yield { type: 'completed', sequence: '2', traceId: 't2', finishReason: 'stop' };
            },
          };
        },
      },
    },
  };

  const final = await runCallerToolLoop(
    loopClient,
    'Double 21',
    [{
      type: 'function',
      name: 'double',
      description: 'Double a number',
      inputSchema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] },
    }],
    { double: (args) => ({ doubled: args.value * 2 }) },
  );
  assert.equal(final, 'The answer is 42.');
  assert.equal(seenMessages.length, 2);
  // Step 2 replays the reasoning-continuity carrier + tool-call + tool-result
  assert.equal(seenMessages[1][1].turnItems[0].output.type, 'reasoning-continuity');
  assert.equal(seenMessages[1][2].turnItems[0].toolResult.result.doubled, 42);
});

test('11-embeddings-rerank-decide: embed, rerank, and text-decide execute cleanly', async () => {
  const client = {
    ai: {
      scenario: {
        execute: async (spec) => {
          if (spec.type === 'text-embed') {
            return { traceId: 'e1', output: { type: 'text-embed', vectors: [[0.1, 0.2], [0.3, 0.4]], spaceId: 'space-1' } };
          }
          if (spec.type === 'text-rerank') {
            return {
              traceId: 'r1',
              output: {
                type: 'text-rerank',
                results: [
                  { index: 1, relevanceScore: 0.92 },
                  { index: 0, relevanceScore: 0.21 },
                ],
              },
            };
          }
          return {
            traceId: 'd1',
            output: {
              type: 'text-decide',
              answers: [
                {
                  questionId: 'priority',
                  kind: 'choice',
                  selectedCandidateId: 'urgent',
                  probabilities: [
                    { candidateId: 'urgent', probability: 0.85 },
                    { candidateId: 'normal', probability: 0.1 },
                    { candidateId: 'low', probability: 0.05 },
                  ],
                },
                { questionId: 'needs_human', kind: 'boolean', trueProbability: 0.9 },
              ],
            },
          };
        },
      },
    },
  };

  const embedded = await embedDocuments(client, ['a', 'b'], { purpose: 'retrieval-document' });
  assert.equal(embedded.spaceId, 'space-1');
  assert.equal(embedded.vectors.length, 2);

  const ranked = await rerankDocuments(client, 'local runtime', ['unrelated', 'Nimi local runtime']);
  assert.equal(ranked[0].document, 'Nimi local runtime');
  assert.equal(ranked[0].relevanceScore, 0.92);

  const decision = await classifySupportTicket(client, 'Production outage');
  assert.equal(decision.answers[0].kind, 'choice');
  assert.equal(decision.answers[0].selectedCandidateId, 'urgent');
  assert.equal(decision.answers[1].kind, 'boolean');
  assert.equal(decision.answers[1].trueProbability, 0.9);
});

test('12-storage-and-agents: JSON storage, assets, LocalAgent conversation, and AI realtime', async () => {
  const jsonStore = new Map();
  let convCanceled = 0;
  let realtimeClosed = 0;
  const client = {
    storage: {
      writeJson: async (p, v) => {
        const bytes = Buffer.byteLength(JSON.stringify(v));
        jsonStore.set(p, { value: v, sizeBytes: bytes });
        return { value: v, sizeBytes: bytes };
      },
      readJson: async (p) => {
        if (!jsonStore.has(p)) {
          throw createNimiError({
            message: 'Entry not found',
            reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND',
            source: 'runtime',
          });
        }
        return jsonStore.get(p);
      },
      removeJson: async (p) => ({ removed: jsonStore.delete(p) }),
      assets: {
        write: async ({ relativePath, body, mediaType }) => ({
          relativePath,
          mediaType,
          sizeBytes: body.byteLength,
          sha256: `sha256:${'0'.repeat(64)}`,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        }),
        read: async ({ relativePath }) => ({
          asset: { relativePath, sizeBytes: 4, sha256: `sha256:${'0'.repeat(64)}`, createdAt: '', updatedAt: '' },
          range: { offset: 0, length: 4, totalSize: 4 },
          body: (async function* () {
            yield new Uint8Array([1, 2]);
            yield new Uint8Array([3, 4]);
          })(),
        }),
      },
    },
    agents: {
      listReferences: async () => [{
        agentHandle: 'agent_ref_' + 'a'.repeat(43),
        agentBinding: 'agent_binding_' + 'b'.repeat(43),
        activityAgentRef: 'agr_1',
        displayName: 'Helper',
        avatarUrl: null,
      }],
    },
    conversation: {
      open: async () => ({ conversationAnchorId: 'anchor_1', activeTurnId: null }),
      send: async () => ({ turnId: 'turn_1' }),
      subscribe: async () => ({
        cancel: async () => { convCanceled += 1; },
        async *[Symbol.asyncIterator]() {
          yield { type: 'text-delta', conversationAnchorId: 'anchor_1', sequence: '1', turnId: 'turn_1', delta: 'Hi ' };
          yield { type: 'text-delta', conversationAnchorId: 'anchor_1', sequence: '2', turnId: 'turn_1', delta: 'there' };
          yield { type: 'turn-completed', conversationAnchorId: 'anchor_1', sequence: '3', turnId: 'turn_1', reasonCode: null, message: null, terminalReason: 'stop' };
        },
      }),
    },
    ai: {
      realtime: {
        open: async () => ({ realtimeSessionId: 'rt_1', generation: '1', interactionMode: 'owner-controlled' }),
        subscribe: async () => ({
          cancel: async () => {},
          async *[Symbol.asyncIterator]() {
            yield { control: {}, event: { type: 'text-output', requestId: lastRequestId, outputTrackId: 'out_1', text: 'Hi ', final: false } };
            yield { control: {}, event: { type: 'text-output', requestId: lastRequestId, outputTrackId: 'out_1', text: 'Hi all', final: true } };
            yield { control: {}, event: { type: 'request-terminal', requestId: lastRequestId, finishReason: 'stop', usage: null, reasonCode: '' } };
          },
        }),
        appendInput: async ({ input }) => {
          lastRequestId = input.requestId;
          return { ack: { ok: true, reasonCode: '', actionHint: '' } };
        },
        submitOwnerControl: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' } }),
        close: async () => {
          realtimeClosed += 1;
          return { ack: { ok: true, reasonCode: '', actionHint: '' }, closure: { localResourcesReleased: true, providerSessionClosed: true } };
        },
      },
    },
  };
  let lastRequestId = '';

  assert.deepEqual(await readJsonDocumentOrDefault(client, 'notes/missing.json', []), []);
  const size = await saveJsonDocument(client, 'notes/saved.json', [{ id: '1' }]);
  assert.ok(size > 0);
  assert.deepEqual(await readJsonDocumentOrDefault(client, 'notes/saved.json', []), [{ id: '1' }]);
  assert.equal(await removeJsonDocument(client, 'notes/saved.json'), true);

  const assetRecord = await writeAppAsset(client, 'assets/demo.bin', new Uint8Array([1, 2, 3, 4]), 'application/octet-stream');
  assert.equal(assetRecord.sizeBytes, 4);
  assert.deepEqual(await readAppAssetBytes(client, 'assets/demo.bin'), new Uint8Array([1, 2, 3, 4]));

  const agents = await listAuthorizedAgents(client);
  assert.equal(agents[0].displayName, 'Helper');
  const deltas = [];
  const convResult = await sendAgentMessage(client, agents[0].agentHandle, 'Hello', (d) => deltas.push(d));
  assert.equal(convResult.reply, 'Hi there');
  assert.equal(convCanceled, 1);

  const rtDeltas = [];
  const rtText = await runRealtimeTextTurn(client, 'Ping', (d) => rtDeltas.push(d));
  assert.equal(rtText, 'Hi all');
  assert.deepEqual(rtDeltas, ['Hi ', 'all']);
  assert.equal(realtimeClosed, 1);
});

test('12-storage-and-agents: readJsonDocumentOrDefault handles bridge not-found and rethrows real errors', async () => {
  const bridgeNotFoundClient = {
    storage: {
      readJson: async () => {
        throw Object.assign(new Error('not-found'), { code: 'not-found', reasonCode: 'not-found' });
      },
    },
  };
  assert.deepEqual(await readJsonDocumentOrDefault(bridgeNotFoundClient, 'notes/missing.json', []), []);

  const electronNotFoundClient = {
    storage: {
      readJson: async () => {
        throw Object.assign(new Error('missing'), {
          code: 'not-found',
          reasonCode: 'electron-standard-storage-json-not-found',
        });
      },
    },
  };
  assert.deepEqual(await readJsonDocumentOrDefault(electronNotFoundClient, 'notes/missing.json', []), []);
  const missingByStatus = { storage: { async readJson() { throw { details: { grpcCode: 5 } }; } } };
  assert.deepEqual(await readJsonDocumentOrDefault(missingByStatus, 'notes/missing.json', []), []);

  for (const error of [
    createNimiError({ message: 'Bogus legacy code', reasonCode: 'STORAGE_NOT_FOUND', source: 'runtime' }),
    createNimiError({ message: 'Denied', reasonCode: 'PRINCIPAL_UNAUTHORIZED', source: 'runtime' }),
    Object.assign(new Error('Denied'), { code: 'not-found', reasonCode: 'ACCESS_DENIED', details: { grpcCode: 5 } }),
    Object.assign(new Error('Denied'), { code: 'runtime-permission-denied', reasonCode: 'runtime-permission-denied' }),
    createNimiError({ message: 'Corrupt', reasonCode: 'PROTOCOL_ENVELOPE_INVALID', source: 'runtime' }),
    createNimiError({ message: 'Unavailable', reasonCode: 'APP_STORAGE_UNAVAILABLE', source: 'runtime' }),
  ]) {
    const failingClient = {
      storage: {
        readJson: async () => {
          throw error;
        },
      },
    };
    await assert.rejects(
      readJsonDocumentOrDefault(failingClient, 'notes/saved.json', []),
      (caught) => caught === error,
    );
  }
});

test('12-storage-and-agents: sendAgentMessage never calls send() when aborted during open() or subscribe()', async () => {
  const agentHandle = 'agent_ref_' + 'a'.repeat(43);

  // Case A: aborted while open() is awaiting
  {
    const controller = new AbortController();
    const abortReason = new Error('cancelled during open');
    let subscribeCalls = 0;
    let sendCalls = 0;
    const client = {
      conversation: {
        open: async () => {
          controller.abort(abortReason);
          return { conversationAnchorId: 'anchor_open', activeTurnId: null };
        },
        subscribe: async () => {
          subscribeCalls += 1;
          return { cancel: async () => {}, async *[Symbol.asyncIterator]() {} };
        },
        send: async () => {
          sendCalls += 1;
          return { turnId: 'turn_never' };
        },
      },
    };

    await assert.rejects(
      sendAgentMessage(client, agentHandle, 'Hello', () => {}, { signal: controller.signal }),
      (err) => err === abortReason,
    );
    assert.equal(subscribeCalls, 0);
    assert.equal(sendCalls, 0);
  }

  // Case B: aborted while subscribe() is awaiting — cancels subscription and never sends
  {
    const controller = new AbortController();
    const abortReason = new Error('cancelled during subscribe');
    let cancelCalls = 0;
    let sendCalls = 0;
    const client = {
      conversation: {
        open: async () => ({ conversationAnchorId: 'anchor_sub', activeTurnId: null }),
        subscribe: async () => {
          controller.abort(abortReason);
          return {
            cancel: async () => { cancelCalls += 1; },
            async *[Symbol.asyncIterator]() {},
          };
        },
        send: async () => {
          sendCalls += 1;
          return { turnId: 'turn_never' };
        },
      },
    };

    await assert.rejects(
      sendAgentMessage(client, agentHandle, 'Hello', () => {}, { signal: controller.signal }),
      (err) => err === abortReason,
    );
    assert.equal(cancelCalls, 1);
    assert.equal(sendCalls, 0);
  }
});

test('12-storage-and-agents: abort during snapshot never publishes a stale reply', async () => {
  const controller = new AbortController();
  const closed = Promise.withResolvers();
  const deltas = [];
  const client = { conversation: {
    open: async () => ({ conversationAnchorId: 'chat' }),
    subscribe: async () => ({
      cancel: async () => closed.resolve(),
      async *[Symbol.asyncIterator]() { await closed.promise; },
    }),
    send: async () => ({ turnId: 'turn' }),
    snapshot: async () => {
      controller.abort(new Error('scope expired'));
      return {
        turns: [{ turnId: 'turn', status: 'completed' }],
        messages: [{ turnId: 'turn', role: 'assistant', parts: [{ kind: 'text', text: 'old reply' }] }],
      };
    },
  } };
  await assert.rejects(sendAgentMessage(client, 'agent', 'Hi', d => deltas.push(d), {
    signal: controller.signal,
  }), /scope expired/);
  assert.deepEqual(deltas, []);
});

test('12-storage-and-agents: sendAgentMessage pulls lazy subscribe before send and reconciles committed snapshot', async () => {
  const agentHandle = 'agent_ref_' + 'b'.repeat(43);

  // 1. Lazy async iterable (matching forwardCoreServerStream) opens on wire BEFORE send()
  {
    const wireOrder = [];
    let releaseEvents;
    const eventsGate = new Promise((resolve) => { releaseEvents = resolve; });
    let cancelCalls = 0;

    const client = {
      conversation: {
        open: async () => {
          wireOrder.push('open');
          return { conversationAnchorId: 'anchor_lazy', activeTurnId: null };
        },
        subscribe: async () => ({
          cancel: async () => { cancelCalls += 1; },
          // Mirrors forwardCoreServerStream: opens the underlying wire stream only on first .next()
          [Symbol.asyncIterator]() {
            let step = 0;
            return {
              async next() {
                if (step === 0) {
                  step = 1;
                  await Promise.resolve(); // simulates async metadata/open in CoreClient.serverStream
                  wireOrder.push('subscribe-pull');
                  await eventsGate;
                  return {
                    done: false,
                    value: {
                      type: 'text-delta',
                      conversationAnchorId: 'anchor_lazy',
                      sequence: '1',
                      turnId: 'turn_lazy',
                      delta: 'Hello ',
                    },
                  };
                }
                if (step === 1) {
                  step = 2;
                  return {
                    done: false,
                    value: {
                      type: 'text-delta',
                      conversationAnchorId: 'anchor_lazy',
                      sequence: '2',
                      turnId: 'turn_lazy',
                      delta: 'ordered',
                    },
                  };
                }
                if (step === 2) {
                  step = 3;
                  return {
                    done: false,
                    value: {
                      type: 'turn-completed',
                      conversationAnchorId: 'anchor_lazy',
                      sequence: '3',
                      turnId: 'turn_lazy',
                      reasonCode: null,
                      message: null,
                      terminalReason: 'stop',
                    },
                  };
                }
                return { done: true, value: undefined };
              },
            };
          },
        }),
        send: async () => {
          wireOrder.push('send');
          releaseEvents();
          return { turnId: 'turn_lazy' };
        },
        snapshot: async () => ({
          conversationAnchorId: 'anchor_lazy',
          throughSequence: '0',
          state: { activeTurnId: 'turn_lazy', followUp: null },
          turns: [{
            origin: 'user',
            requestId: 'req-1',
            retryOfTurnId: null,
            inputTurnId: null,
            canRegenerate: false,
            turnId: 'turn_lazy',
            status: 'active',
            phase: 'started',
            terminalReason: null,
            reasonCode: null,
            message: null,
          }],
          messages: [],
          actions: [],
          voices: [],
          truncatedBefore: false,
        }),
      },
    };

    const deltas = [];
    const result = await sendAgentMessage(client, agentHandle, 'Hi', (d) => deltas.push(d));
    assert.deepEqual(wireOrder, ['open', 'subscribe-pull', 'send']);
    assert.equal(result.reply, 'Hello ordered');
    assert.deepEqual(deltas, ['Hello ', 'ordered']);
    assert.equal(cancelCalls, 1);
  }

  // 2. Fast reply completed before idle subscribe receives events -> reconciles via snapshot without re-sending
  {
    let sendCalls = 0;
    let cancelCalls = 0;
    let releaseIdle;
    const idleGate = new Promise((resolve) => { releaseIdle = resolve; });

    const client = {
      conversation: {
        open: async () => ({ conversationAnchorId: 'anchor_fast', activeTurnId: null }),
        subscribe: async () => ({
          cancel: async () => {
            cancelCalls += 1;
            releaseIdle();
          },
          async *[Symbol.asyncIterator]() {
            await idleGate;
          },
        }),
        send: async () => {
          sendCalls += 1;
          return { turnId: 'turn_fast' };
        },
        snapshot: async () => ({
          conversationAnchorId: 'anchor_fast',
          throughSequence: '4',
          state: { activeTurnId: null, followUp: null },
          turns: [{
            origin: 'user',
            requestId: 'req-fast',
            retryOfTurnId: null,
            inputTurnId: null,
            canRegenerate: true,
            turnId: 'turn_fast',
            status: 'completed',
            phase: null,
            terminalReason: 'stop',
            reasonCode: null,
            message: null,
          }],
          messages: [{
            partial: false,
            messageId: 'msg_fast',
            turnId: 'turn_fast',
            role: 'assistant',
            parts: [{ kind: 'text', text: 'Fast committed reply' }],
            quote: null,
          }],
          actions: [],
          voices: [],
          truncatedBefore: false,
        }),
      },
    };

    const deltas = [];
    const result = await sendAgentMessage(client, agentHandle, 'Quick question', (d) => deltas.push(d));
    assert.equal(result.turnId, 'turn_fast');
    assert.equal(result.reply, 'Fast committed reply');
    assert.deepEqual(deltas, ['Fast committed reply']);
    assert.equal(sendCalls, 1);
    assert.equal(cancelCalls, 1);
  }

  // 3. Stream ends without turn-completed (and zero deltas) -> reconciles committed message from snapshot without re-sending
  {
    let sendCalls = 0;
    let snapshotCalls = 0;
    const client = {
      conversation: {
        open: async () => ({ conversationAnchorId: 'anchor_drop', activeTurnId: null }),
        subscribe: async () => ({
          cancel: async () => {},
          async *[Symbol.asyncIterator]() {
            // Stream closes before emitting turn-completed
          },
        }),
        send: async () => {
          sendCalls += 1;
          return { turnId: 'turn_drop' };
        },
        snapshot: async () => {
          snapshotCalls += 1;
          return {
            conversationAnchorId: 'anchor_drop',
            throughSequence: '6',
            state: { activeTurnId: null, followUp: null },
            turns: [{
              origin: 'user',
              requestId: 'req-drop',
              retryOfTurnId: null,
              inputTurnId: null,
              canRegenerate: true,
              turnId: 'turn_drop',
              status: 'completed',
              phase: null,
              terminalReason: 'stop',
              reasonCode: null,
              message: null,
            }],
            messages: [{
              partial: false,
              messageId: 'msg_drop',
              turnId: 'turn_drop',
              role: 'assistant',
              parts: [{ kind: 'text', text: 'Recovered from snapshot' }],
              quote: null,
            }],
            actions: [],
            voices: [],
            truncatedBefore: false,
          };
        },
      },
    };

    const deltas = [];
    const result = await sendAgentMessage(client, agentHandle, 'Recover me', (d) => deltas.push(d));
    assert.equal(result.reply, 'Recovered from snapshot');
    assert.deepEqual(deltas, ['Recovered from snapshot']);
    assert.equal(sendCalls, 1);
    assert.equal(snapshotCalls, 1);
  }

  // 4. Stream emits message-committed + turn-completed with zero text-deltas -> returns committed message
  {
    const client = {
      conversation: {
        open: async () => ({ conversationAnchorId: 'anchor_committed', activeTurnId: null }),
        subscribe: async () => ({
          cancel: async () => {},
          async *[Symbol.asyncIterator]() {
            yield {
              type: 'message-committed',
              conversationAnchorId: 'anchor_committed',
              sequence: '1',
              turnId: 'turn_committed',
              message: {
                partial: false,
                messageId: 'msg_committed',
                turnId: 'turn_committed',
                role: 'assistant',
                parts: [{ kind: 'text', text: 'Committed without deltas' }],
                quote: null,
              },
            };
            yield {
              type: 'turn-completed',
              conversationAnchorId: 'anchor_committed',
              sequence: '2',
              turnId: 'turn_committed',
              reasonCode: null,
              message: null,
              terminalReason: 'stop',
            };
          },
        }),
        send: async () => ({ turnId: 'turn_committed' }),
      },
    };

    const deltas = [];
    const result = await sendAgentMessage(client, agentHandle, 'Committed', (d) => deltas.push(d));
    assert.equal(result.reply, 'Committed without deltas');
    assert.deepEqual(deltas, ['Committed without deltas']);
  }
});

test('12-storage-and-agents: runRealtimeTextTurn preserves subscribe/failure error over close failure and handles rewritten final text', async () => {
  // 1. subscribe() throws AND close() ALSO throws in finally -> original subscribe error is preserved
  {
    let closeCalls = 0;
    const subscribeError = new Error('original subscribe failure');
    const closeError = new Error('secondary close failure');
    const client = {
      ai: {
        realtime: {
          open: async () => ({ realtimeSessionId: 'rt_mask_sub', generation: '1', interactionMode: 'owner-controlled' }),
          subscribe: async () => { throw subscribeError; },
          appendInput: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' } }),
          submitOwnerControl: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' } }),
          close: async () => {
            closeCalls += 1;
            throw closeError;
          },
        },
      },
    };

    await assert.rejects(
      runRealtimeTextTurn(client, 'Hello', () => {}),
      (err) => err === subscribeError,
    );
    assert.equal(closeCalls, 1);
  }

  // 2. stream failure event throws AND close() ALSO throws -> original failure error is preserved
  {
    let closeCalls = 0;
    let lastRequestId = '';
    const client = {
      ai: {
        realtime: {
          open: async () => ({ realtimeSessionId: 'rt_mask_fail', generation: '1', interactionMode: 'owner-controlled' }),
          subscribe: async () => ({
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { control: {}, event: { type: 'failure', requestId: lastRequestId, outputTrackId: 'out_1', reasonCode: 'PROVIDER_OVERLOADED' } };
            },
          }),
          appendInput: async ({ input }) => {
            lastRequestId = input.requestId;
            return { ack: { ok: true, reasonCode: '', actionHint: '' } };
          },
          submitOwnerControl: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' } }),
          close: async () => {
            closeCalls += 1;
            throw new Error('close failed after stream failure');
          },
        },
      },
    };

    await assert.rejects(
      runRealtimeTextTurn(client, 'Hello', () => {}),
      (err) => err.reasonCode === 'PROVIDER_OVERLOADED',
    );
    assert.equal(closeCalls, 1);
  }

  // 3. Rewritten final text-output replaces displayed text via onFinalText without duplicating into onDelta
  {
    let lastRequestId = '';
    const client = {
      ai: {
        realtime: {
          open: async () => ({ realtimeSessionId: 'rt_rewrite', generation: '1', interactionMode: 'owner-controlled' }),
          subscribe: async () => ({
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { control: {}, event: { type: 'text-output', requestId: lastRequestId, outputTrackId: 'out_1', text: 'Helo ', final: false } };
              yield { control: {}, event: { type: 'text-output', requestId: lastRequestId, outputTrackId: 'out_1', text: 'Hello world', final: true } };
              yield { control: {}, event: { type: 'request-terminal', requestId: lastRequestId, finishReason: 'stop', usage: null, reasonCode: '' } };
            },
          }),
          appendInput: async ({ input }) => {
            lastRequestId = input.requestId;
            return { ack: { ok: true, reasonCode: '', actionHint: '' } };
          },
          submitOwnerControl: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' } }),
          close: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' }, closure: { localResourcesReleased: true, providerSessionClosed: true } }),
        },
      },
    };

    const deltas = [];
    const finalTexts = [];
    let displayed = '';
    const returned = await runRealtimeTextTurn(
      client,
      'Rewrite test',
      (delta) => {
        deltas.push(delta);
        displayed += delta;
      },
      {
        onFinalText: (fullText) => {
          finalTexts.push(fullText);
          displayed = fullText;
        },
      },
    );

    assert.equal(returned, 'Hello world');
    assert.deepEqual(deltas, ['Helo ']);
    assert.deepEqual(finalTexts, ['Hello world']);
    assert.equal(displayed, returned);
  }
});

test('12-storage-and-agents: runRealtimeTextTurn closes on subscribe error, enforces ack.ok, and throws on finishReason error', async () => {
  // 1. subscribe() throws -> close() still runs
  {
    let closeCalls = 0;
    const subscribeError = new Error('subscribe boom');
    const client = {
      ai: {
        realtime: {
          open: async () => ({ realtimeSessionId: 'rt_sub_err', generation: '1', interactionMode: 'owner-controlled' }),
          subscribe: async () => { throw subscribeError; },
          appendInput: async () => { throw new Error('must not append after subscribe failure'); },
          submitOwnerControl: async () => { throw new Error('must not start after subscribe failure'); },
          close: async () => {
            closeCalls += 1;
            return { ack: { ok: true, reasonCode: '', actionHint: '' }, closure: { localResourcesReleased: true, providerSessionClosed: true } };
          },
        },
      },
    };
    await assert.rejects(
      runRealtimeTextTurn(client, 'Hello', () => {}),
      (err) => err === subscribeError,
    );
    assert.equal(closeCalls, 1);
  }

  // 2. appendInput ack.ok === false -> throws without calling submitOwnerControl, still closes
  {
    let closeCalls = 0;
    let controlCalls = 0;
    let subCancelCalls = 0;
    const client = {
      ai: {
        realtime: {
          open: async () => ({ realtimeSessionId: 'rt_ack_append', generation: '1', interactionMode: 'owner-controlled' }),
          subscribe: async () => ({
            cancel: async () => { subCancelCalls += 1; },
            async *[Symbol.asyncIterator]() {},
          }),
          appendInput: async () => ({ ack: { ok: false, reasonCode: 'invalid-payload', actionHint: 'check_input' } }),
          submitOwnerControl: async () => {
            controlCalls += 1;
            return { ack: { ok: true, reasonCode: '', actionHint: '' } };
          },
          close: async () => {
            closeCalls += 1;
            return { ack: { ok: true, reasonCode: '', actionHint: '' }, closure: { localResourcesReleased: true, providerSessionClosed: true } };
          },
        },
      },
    };
    await assert.rejects(
      runRealtimeTextTurn(client, 'Hello', () => {}),
      (err) => err.reasonCode === 'invalid-payload',
    );
    assert.equal(controlCalls, 0);
    assert.equal(subCancelCalls, 1);
    assert.equal(closeCalls, 1);
  }

  // 3. submitOwnerControl ack.ok === false -> throws and closes
  {
    let closeCalls = 0;
    const client = {
      ai: {
        realtime: {
          open: async () => ({ realtimeSessionId: 'rt_ack_ctrl', generation: '1', interactionMode: 'owner-controlled' }),
          subscribe: async () => ({
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {},
          }),
          appendInput: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' } }),
          submitOwnerControl: async () => ({ ack: { ok: false, reasonCode: 'rate-limited', actionHint: 'retry_later' } }),
          close: async () => {
            closeCalls += 1;
            return { ack: { ok: true, reasonCode: '', actionHint: '' }, closure: { localResourcesReleased: true, providerSessionClosed: true } };
          },
        },
      },
    };
    await assert.rejects(
      runRealtimeTextTurn(client, 'Hello', () => {}),
      (err) => err.reasonCode === 'rate-limited',
    );
    assert.equal(closeCalls, 1);
  }

  // 4. request-terminal with finishReason: 'error' throws instead of returning partial output
  {
    let closeCalls = 0;
    let lastRequestId = '';
    const client = {
      ai: {
        realtime: {
          open: async () => ({ realtimeSessionId: 'rt_term_err', generation: '1', interactionMode: 'owner-controlled' }),
          subscribe: async () => ({
            cancel: async () => {},
            async *[Symbol.asyncIterator]() {
              yield { control: {}, event: { type: 'text-output', requestId: lastRequestId, outputTrackId: 'out_1', text: 'Partial ', final: false } };
              yield { control: {}, event: { type: 'request-terminal', requestId: lastRequestId, finishReason: 'error', usage: null, reasonCode: 'UPSTREAM_FAILED' } };
            },
          }),
          appendInput: async ({ input }) => {
            lastRequestId = input.requestId;
            return { ack: { ok: true, reasonCode: '', actionHint: '' } };
          },
          submitOwnerControl: async () => ({ ack: { ok: true, reasonCode: '', actionHint: '' } }),
          close: async () => {
            closeCalls += 1;
            return { ack: { ok: true, reasonCode: '', actionHint: '' }, closure: { localResourcesReleased: true, providerSessionClosed: true } };
          },
        },
      },
    };
    await assert.rejects(
      runRealtimeTextTurn(client, 'Hello', () => {}),
      (err) => err.finishReason === 'error' && err.reasonCode === 'UPSTREAM_FAILED',
    );
    assert.equal(closeCalls, 1);
  }
});

test('13-testing-with-sdk: mock model and deterministic testing harness', async () => {
  const mockResult = await verifyMockStreamAndToolCall();
  assert.equal(mockResult.streamedText, 'First lesson.');
  assert.equal(mockResult.toolCallName, 'lookupNote');

  const okModel = createHarnessBackedTextModel({ responseText: 'Harness OK' });
  const okResult = await okModel.generateText({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
  assert.equal(okResult.text, 'Harness OK');

  const failingModel = createHarnessBackedTextModel({ failUnavailable: true });
  await assert.rejects(
    failingModel.generateText({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
    (error) => isNimiError(error),
  );
});

test('advanced/app-access: App Shell scope/revocation posture and native status distinction', async () => {
  const listeners = new Set();
  const shell = {
    snapshot: {
      identity: { status: 'signed-in' },
      runtime: { status: 'connected', scope: { features: { modelSettings: true, localAgents: false, agentManagement: false } } },
      pendingRevocation: false,
      issue: null,
    },
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
  };

  assert.equal(readShellAccessPosture(shell).kind, 'ready');
  const revokedReasons = [];
  const off = onShellRevoked(shell, (reason) => revokedReasons.push(reason));
  for (const fn of listeners) fn({ detail: { reasonCode: 'APP_SCOPE_REVOKED' } });
  assert.deepEqual(revokedReasons, ['APP_SCOPE_REVOKED']);
  off();
  assert.equal(listeners.size, 0);

  const nativeClient = {
    auth: {
      status: async () => ({
        mode: 'local-app',
        state: 'session-bound',
        sessionBound: true,
        reasonCode: 'OK',
        actionHint: '',
        retryable: false,
        features: { modelSettings: true, localAgents: true, agentManagement: false },
      }),
    },
  };
  assert.equal((await readAppSessionPosture(nativeClient)).kind, 'bound');

  const err = createNimiError({ message: 'Denied', reasonCode: 'APP_AUTHORIZATION_DENIED', actionHint: 'reconnect', traceId: 'tr-1' });
  const described = describeAppOperationFailure(err);
  assert.equal(described.reasonCode, 'APP_AUTHORIZATION_DENIED');
  assert.equal(described.traceId, 'tr-1');
});

test('integrations/standalone-runtime-realm: runtime model, protected health boundary, and realm client', async () => {
  const runtime = createStandaloneRuntime({
    appId: 'dev.nimi.examples.standalone',
    transport: {
      unary: async () => ({
        traceId: 'rt-trace-1',
        modelResolved: 'local/demo',
        routeDecision: 1,
        ignoredExtensions: [],
        output: {
          output: {
            oneofKind: 'textGenerate',
            textGenerate: {
              items: [{ item: { oneofKind: 'text', text: { text: 'Standalone response' } } }],
              sources: [],
              rawChunks: [],
            },
          },
        },
        finishReason: 1,
      }),
      serverStream: async function* () {},
    },
  });

  // Non-host createRuntime() fails closed on Desktop-protected health()
  const health = await checkDesktopProtectedHealth(runtime);
  assert.equal(health.available, false);
  assert.equal(health.reasonCode, ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE);

  const generated = await generateWithStandaloneRuntime(runtime, 'dev.nimi.examples.standalone', 'Hello');
  assert.equal(generated, 'Standalone response');

  const realm = createStandaloneRealm({
    transport: {
      unary: async () => ({
        id: 'acct_1',
        handle: 'demo',
        displayName: 'Demo User',
        createdAt: '2026-01-01T00:00:00.000Z',
        role: 'USER',
      }),
      serverStream: async function* () {},
    },
  });
  const me = await readRealmCurrentAccount(realm);
  assert.equal(me.handle, 'demo');
});

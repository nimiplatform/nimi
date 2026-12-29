import { describe, expect, it, vi } from 'vitest';
import { createNimiClient } from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID } from '@nimiplatform/kit/shell/capabilities';

import { createNimiLocalAppStandardShellSurface } from '../../renderer/src/bridge/local-app.js';
import { registerNimiElectronRuntimeBridge } from '../src/main/host.js';
import { dispatchElectronLocalAppCommand } from '../src/main/local-app-commands.js';
import {
  createNimiElectronLocalAppHost,
  createNimiElectronLocalAppHostForBinding,
  primeNimiElectronLocalAppHost,
  resolveNimiElectronProtectedLocalBindingPackage,
  startNimiElectronLocalAppHostMaintenance,
} from '../src/main/local-app-host.js';
import * as protectedLocalBindingLoader from '../src/main/protected-local-binding-loader.js';
import { FakeIpcMain, createInvokeEvent, invokeBridge } from './electron-shell-test-utils.js';

describe('Electron protected local-app host', () => {
  it.each([
    ['not-found', 'APP_STORAGE_ENTRY_NOT_FOUND', 'not-found'],
    ['local-app-access-denied', 'LOCAL_APP_ACCESS_DENIED', 'runtime-permission-denied'],
    ['revoked', 'LOCAL_APP_SESSION_REVOKED', 'runtime-permission-denied'],
    ['content-conflict', 'APP_STORAGE_CONTENT_CONFLICT', 'content-conflict'],
    ['upstream-failed', 'APP_STORAGE_UNAVAILABLE', 'upstream-failed'],
    ['artifact-read-failed', 'ARTIFACT_READ_FAILED', 'upstream-failed'],
    ['ai-config-invalid', 'AGENT_AI_CONFIG_CAPABILITY_MISMATCH', 'invalid-payload'],
    ['local-app-operation-unavailable', 'LOCAL_APP_OPERATION_UNAVAILABLE', 'capability-unavailable'],
    ['local-app-owner-unavailable', 'LOCAL_APP_OWNER_UNAVAILABLE', 'upstream-failed'],
  ])('keeps the Runtime reason for %s while retaining the native disposition', async (reasonCode, runtimeReasonCode, code) => {
    const read = vi.fn(async () => ({ status: 'error' as const, reasonCode, runtimeReasonCode, retryable: false }));
    const invalidated = vi.fn();
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]), localAppStorageReadJson: read }, invalidated);
    await expect(dispatchElectronLocalAppCommand({
      host, command: 'nimi.shell.storage.readJson', payload: { relativePath: 'note.json' },
    })).rejects.toMatchObject({
      envelope: { code, reasonCode: runtimeReasonCode, source: 'runtime', details: { retryable: false } },
    });
    expect(read).toHaveBeenCalledOnce();
    expect(invalidated).toHaveBeenCalledTimes(reasonCode === 'revoked' ? 1 : 0);
  });

  it.each(['ACTION_EXECUTED', 'REASON_CODE_UNSPECIFIED', 'NOT_A_RUNTIME_REASON', '567'])(
    'rejects an invalid native Runtime reason %s before publishing the error envelope', async runtimeReasonCode => {
      const host = createNimiElectronLocalAppHostForBinding({ ...binding([]), localAppStorageReadJson: async () => ({
        status: 'error', reasonCode: 'not-found', runtimeReasonCode, retryable: false,
      }) });
      await expect(host.storageReadJson({ relativePath: 'note.json' })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    },
  );

  it('keeps an autonomy revision conflict in the active App session without replaying the update', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const invalidated = vi.fn();
    const update = vi.fn(async () => ({
      status: 'error' as const, reasonCode: 'agent-autonomy-revision-conflict',
      runtimeReasonCode: 'AGENT_AUTONOMY_REVISION_CONFLICT', retryable: false,
    }));
    const host = createNimiElectronLocalAppHostForBinding({ ...binding(calls), localAppAgentUpdateAutonomy: update }, invalidated);
    await expect(dispatchElectronLocalAppCommand({
      host, command: 'nimi.shell.localApp.agentUpdateAutonomy',
      payload: { agentHandle: 'agent_ref_' + 'A'.repeat(43), expectedAutonomyRevision: '2', intent: { enabled: true } },
    })).rejects.toMatchObject({
      code: 'content-conflict', reasonCode: 'AGENT_AUTONOMY_REVISION_CONFLICT',
      actionHint: 'refresh_autonomy_snapshot', details: { retryable: false },
    });
    expect(update).toHaveBeenCalledOnce();
    expect(invalidated).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('keeps revision conflicts separate from storage conflicts and preserves the provider timeout warning', async () => {
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppAIConfigOverwrite: async () => ({
        status: 'error', reasonCode: 'ai-config-revision-conflict', runtimeReasonCode: 'AI_CONFIG_REVISION_CONFLICT', retryable: false,
      }),
      localAppTextTurnSubscribe: async () => ({
        status: 'error', reasonCode: 'timeout', runtimeReasonCode: 'AI_PROVIDER_TIMEOUT', retryable: true,
      }),
    });
    await expect(dispatchElectronLocalAppCommand({
      host, command: 'nimi.shell.localApp.aiConfigOverwrite', payload: { expectedRevision: '1', capabilities: [] },
    })).rejects.toMatchObject({
      code: 'content-conflict', reasonCode: 'AI_CONFIG_REVISION_CONFLICT', actionHint: 'reselect_app_ai_config_target',
    });
    await expect(dispatchElectronLocalAppCommand({
      host, command: 'nimi.shell.localApp.textTurnStream', sendEvent: vi.fn(),
      payload: { messages: [{ role: 'user', text: 'Test' }] },
    })).rejects.toMatchObject({
      code: 'upstream-failed', reasonCode: 'AI_PROVIDER_TIMEOUT', details: { retryable: false },
      actionHint: 'confirm_outcome_and_charges_before_new_request',
    });
  });

  it('retains the artifact MIME rejection for a valid ordered image job', async () => {
    const submit = vi.fn(async () => ({ status: 'error' as const, reasonCode: 'artifact-mime-mismatch', retryable: false }));
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]), localAppScenarioJobSubmit: submit });
    const spec = {
      type: 'image-generate',
      prompt: '根据人像和姿势生成角色。',
      inputs: [
        { role: 'reference', mediaKind: 'image', ref: { artifactId: 'artifact_portrait' } },
        { role: 'reference', mediaKind: 'image', ref: { artifactId: 'artifact_pose' } },
      ],
    };
    const payload = { spec, clientSubmissionId: 'gallery_character-composition_action' };
    await expect(dispatchElectronLocalAppCommand({ host, command: 'nimi.shell.localApp.scenarioJobSubmit', payload })).rejects.toMatchObject({
      code: 'invalid-payload', reasonCode: 'artifact-mime-mismatch', actionHint: 'use_artifact_media_type_supported_by_operation',
    });
    expect(submit).toHaveBeenCalledWith({
      spec: { negativePrompt: '', size: '', aspectRatio: '', quality: '', style: '', ...spec },
      clientSubmissionId: 'gallery_character-composition_action',
    });
  });
  it('retires an idle account view before another request and cancels the wait when the Host closes', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const waiters: Array<{ end(): void; close: ReturnType<typeof vi.fn> }> = [];
    const changed = vi.fn();
    const lifetime = new AbortController();
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding(calls),
      localAppObserveSessionEnd: () => {
        let end!: () => void;
        const pending = new Promise<{ status: 'ok'; value: object }>(resolve => { end = () => resolve({ status: 'ok', value: {} }); });
        const close = vi.fn(end);
        waiters.push({ end, close });
        return { wait: () => pending, close };
      },
    }, changed, undefined, lifetime.signal);
    await host.sessionStatus();
    await host.renewTechnicalSession();
    expect(waiters).toHaveLength(1);
    waiters[0]!.end();
    await Promise.resolve();
    expect(changed).toHaveBeenCalledExactlyOnceWith({ reasonCode: 'revoked', retryable: false });
    await expect(host.storageReadJson({ relativePath: 'note.json' })).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
    expect(calls.some(call => call.method === 'localAppStorageReadJson')).toBe(false);
    await host.sessionStatus();
    expect(waiters).toHaveLength(2);
    lifetime.abort();
    await Promise.resolve();
    expect(waiters[1]!.close).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])('distinguishes typed transport loss from a rejected observation (typed=%s)', async typed => {
    const changed = vi.fn();
    const lifetime = new AbortController();
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppObserveSessionEnd: () => ({
        async wait() {
          if (!typed) throw new Error('unknown');
          return { status: 'error' as const, reasonCode: 'runtime-service-unavailable', retryable: true };
        },
        close() {},
      }),
    }, changed, undefined, lifetime.signal);
    await host.sessionStatus();
    expect(changed).toHaveBeenCalledExactlyOnceWith(typed
      ? { reasonCode: 'runtime-service-unavailable', retryable: true }
      : { reasonCode: 'runtime-service-untrusted', retryable: false });
    lifetime.abort();
  });
  it('omits the continuous turn detector at the native boundary and preserves typed mode rejection', async () => {
    let invalidations = 0;
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppAiRealtimeOpen: async (input) => {
        // N-API optional String properties accept omission, not an explicit null.
        expect(Object.hasOwn(input, 'turnDetection')).toBe(false);
        expect(input.interactionMode).toBe('continuous');
        return { status: 'error' as const, reasonCode: 'ai-media-option-unsupported', retryable: false };
      },
    }, () => { invalidations++; });
    await expect(host.aiRealtimeOpen({ interactionMode: 'continuous', turnDetection: null,
      inputAudio: { codec: 'pcm-s16le', sampleRateHz: 24000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 960 },
      audioOutputEnabled: true, initialInstruction: 'A concise conversation.',
    })).rejects.toMatchObject({ reasonCode: 'ai-media-option-unsupported' });
    expect(invalidations).toBe(0);
    await expect(host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
  });
  it('carries explicit context selection and preserves conflicts without session reset or retry', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls));
    const input = { agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', conversationAnchorId: 'anchor-1', expectedContextRevision: '1', firstTurnSequence: '1', omitSupplementalContext: true };
    await expect(host.agentUpdateConversationContext(input)).resolves.toMatchObject({ conversationAnchorId: 'anchor-1', contextRevision: '2' });
    expect(calls).toContainEqual({ method: 'localAppAgentUpdateConversationContext', input });
    let attempts = 0, invalidations = 0;
    const stale = createNimiElectronLocalAppHostForBinding({ ...binding([]), localAppAgentUpdateConversationContext: async () => {
      attempts++; return { status: 'error' as const, reasonCode: 'agent-conversation-context-revision-conflict', retryable: false };
    } }, () => { invalidations++; });
    await expect(stale.agentUpdateConversationContext(input)).rejects.toMatchObject({ reasonCode: 'agent-conversation-context-revision-conflict' });
    await expect(stale.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
    expect(attempts).toBe(1); expect(invalidations).toBe(0);
  });
  it.each(['local-app-operation-unavailable','local-app-owner-unavailable'])('keeps rejected optional activity control %s in its healthy session', async reasonCode => {
    let invalidations=0;
    const host=createNimiElectronLocalAppHostForBinding({...binding([]),localAppConversationFollowUpCancel:async()=>({status:'error' as const,reasonCode,retryable:false})},()=>{invalidations++;});
    await expect(host.conversationFollowUpCancel({agentHandle:'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',conversationAnchorId:'anchor',taskId:'task',expectedRevision:'1'})).rejects.toMatchObject({reasonCode});
    await expect(host.sessionStatus()).resolves.toMatchObject({state:'ready'});
    expect(invalidations).toBe(0);
  });
  it('keeps safe content-check constants and rejects dynamic metadata', async () => {
    let metadata: Record<string, string> = { rule_id: 'github-classic-pat', failure_stage: 'input', content_part: 'history' };
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]), localAppTextTurnSubscribe: async () => ({ status: 'error' as const, reasonCode: 'ai-content-filter-blocked', retryable: false, reasonMetadata: metadata }) });
    await expect(host.textTurnSubscribe({ messages: [{ role: 'user', text: 'ordinary' }] })).rejects.toMatchObject({ reasonCode: 'ai-content-filter-blocked', reasonMetadata: metadata });
    metadata = { ...metadata, matched_text: 'private-marker' };
    await expect(host.textTurnSubscribe({ messages: [{ role: 'user', text: 'ordinary' }] })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });
  it.each(['ai-media-job-not-found', 'ai-media-job-not-cancellable'])(
    'keeps Scenario cancellation rejection %s in the current healthy session', async (reasonCode) => {
      let invalidations = 0; let rebinds = 0;
      const host = createNimiElectronLocalAppHostForBinding({
        ...binding([]),
        localAppScenarioJobCancel: async () => ({ status: 'error' as const, reasonCode, retryable: false }),
        localAppSessionRebind: async () => { rebinds++; return { status: 'error' as const, reasonCode: 'runtime-unauthenticated', retryable: false }; },
      }, () => { invalidations++; });
      await expect(host.scenarioJobCancel({ jobId: 'terminal-job', reason: 'user canceled' }))
        .rejects.toMatchObject({ reasonCode, retryable: false });
      await expect(host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
      expect(invalidations).toBe(0);
      expect(rebinds).toBe(0);
    },
  );
  it('admits only closed typed alignment product tokens through native Job Get', async () => {
    let alignment: unknown = {unit:'word',tokens:[{token:'Hello',startMs:0,endMs:480},{token:' ',startMs:480,endMs:500}]};
    const job=()=>({jobId:'aligned-job',scenarioType:'speech-synthesize',status:'completed',progressPercent:100,progressCurrentStep:1,progressTotalSteps:1,reasonCode:'action-executed',reasonDetail:'',traceId:'trace',createdAt:null,updatedAt:null,artifacts:[{artifactId:'aligned-audio',mimeType:'audio/wav',bytes:'',sizeBytes:58,sha256:'digest',durationMs:1200,width:0,height:0,sampleRateHz:24000,channels:1,speechAlignment:alignment}]});
    const host=createNimiElectronLocalAppHostForBinding({...binding([]),localAppScenarioJobGet:async()=>({status:'ok' as const,value:{job:job()}})});
    await expect(host.scenarioJobGet({jobId:'aligned-job'})).resolves.toMatchObject({job:{artifacts:[{speechAlignment:alignment}]}});
    for (const invalid of [null,{unit:'word',tokens:[]},{unit:'word',tokens:[{token:'word',startMs:-1,endMs:500}]},{unit:'word',tokens:[{token:'word',startMs:0,endMs:500,accessToken:'forbidden'}]}]) {
      alignment=invalid;
      await expect(host.scenarioJobGet({jobId:'aligned-job'})).rejects.toMatchObject({reasonCode:'runtime-service-untrusted'});
    }
    const raw=createNimiElectronLocalAppHostForBinding({...binding([]),localAppScenarioJobGet:async()=>({status:'ok' as const,value:{token:'raw-authority'}})});
    await expect(raw.scenarioJobGet({jobId:'aligned-job'})).rejects.toMatchObject({reasonCode:'runtime-service-untrusted'});
  });
  it('projects separate summary deltas and an empty seal through the native stream and sync output', async () => {
    const events = [
      { type:'reasoning-summary',sequence:'1',traceId:'summary',itemIndex:0,text:'Permitted summary',itemCompleted:false },
      { type:'reasoning-summary',sequence:'2',traceId:'summary',itemIndex:0,text:'',itemCompleted:true },
      { type:'delta',sequence:'3',traceId:'summary',itemIndex:1,text:'Final answer' },
    ];
    let index=0;
    const host=createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppTextTurnStreamNext:async()=>({status:'ok' as const,value:{completed:false,event:events[index++]}}),
      localAppScenarioExecute:async()=>({status:'ok' as const,value:{output:{type:'text-generate',items:[{type:'reasoning-summary',text:'Permitted summary'},{type:'text',text:'Final answer'}],finishReason:'stop'},traceId:'summary'}}),
    });
    await host.textTurnSubscribe({messages:[{role:'user',text:'Answer'}],reasoning:{activation:'required',effort:'low',presentation:'summary'}});
    for(const event of events) await expect(host.textTurnStreamNext({streamId:'text-turn-1'})).resolves.toEqual({completed:false,event});
    await expect(host.scenarioExecute({spec:{}})).resolves.toMatchObject({output:{items:[{type:'reasoning-summary',text:'Permitted summary'},{type:'text',text:'Final answer'}]}});
  });
  it('applies extended deadlines to declared function tools at the direct Host boundary', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding(calls),
      localAppScenarioExecute: async (input: unknown) => {
        calls.push({ method: 'localAppScenarioExecute', input });
        return { status: 'ok' as const, value: {
          output: { type: 'text-generate', items: [{ type: 'text', text: 'Answer.' }], finishReason: 'stop' },
          traceId: 'trace-test',
        } };
      },
    });
    const messages = [{ role: 'user', text: 'Look up sources' }];
    const tools = [{ type: 'function', name: 'search', inputSchema: { type: 'object' } }];
    const input = { messages, tools };
    const spec = { type: 'text-generate', ...input };
    for (const timeoutMs of [0, 300_001, 125_000.5]) {
      await expect(host.textTurnSubscribe({ ...input, timeoutMs })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
      await expect(host.scenarioExecute({ spec, timeoutMs })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    await expect(host.textTurnSubscribe({ messages, timeoutMs: 120_001 })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(host.scenarioExecute({ spec: undefined, timeoutMs: 3_000 } as never)).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(host.scenarioExecute({ spec: { ...spec, timeoutMs: 300_000 } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(host.scenarioExecute({ spec: { ...spec, tools: [] }, timeoutMs: 120_001 })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(0);
    const stream = await host.textTurnSubscribe({ ...input, timeoutMs: 300_000 });
    await host.textTurnStreamClose(stream);
    await host.scenarioExecute({ spec, timeoutMs: 300_000 });
    expect(calls[0]).toEqual({ method: 'localAppTextTurnSubscribe', input: { ...input, timeoutMs: 300_000 } });
    expect(calls.filter(call => call.method === 'localAppScenarioExecute')).toEqual([{
      method: 'localAppScenarioExecute', input: { spec, timeoutMs: 300_000, requestId: expect.any(String) },
    }]);
  });

  it.each(['timeout', 'completed', 'failed'] as const)('preserves the first %s and does not submit a second turn', async (ending) => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const events: unknown[] = [];
    const delta = { type: 'delta', traceId: 'turn', sequence: '1', itemIndex: 0, text: 'Partial' };
    const terminal = ending === 'completed'
      ? { type: ending, sequence: '2', traceId: 'turn', finishReason: 'stop' }
      : { type: 'failed', sequence: '2', traceId: 'turn', reasonCode: 'ai-execution-interrupted',
          actionHint: 'review_result', interruption: { cause: 'runtime-restart', resubmitDisposition: 'outcome-uncertain' } };
    let reads = 0;
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding(calls),
      localAppTextTurnStreamNext: async () => {
        reads++;
        if (reads === 1) return { status: 'ok' as const, value: { completed: false, event: delta } };
        if (ending !== 'timeout' && reads === 2) return { status: 'ok' as const, value: { completed: false, event: terminal } };
        return { status: 'error' as const, reasonCode: 'timeout', retryable: true };
      },
    });
    await dispatchElectronLocalAppCommand({
      host, command: 'nimi.shell.localApp.textTurnStream',
      payload: { messages: [{ role: 'user', text: 'Answer' }], timeoutMs: 300_000, tools: [{ name: 'read', inputSchema: {} }] },
      sendEvent: (_, message) => { events.push(message); },
    });
    await vi.waitFor(() => expect(calls.some(call => call.method === 'localAppTextTurnStreamClose')).toBe(true));
    const first = { eventType: 'next', event: delta };
    if (ending === 'timeout') {
      expect(events).toMatchObject([first, { eventType: 'error', error: {
        code: 'upstream-failed', reasonCode: 'timeout', details: { retryable: false },
        actionHint: 'confirm_outcome_and_charges_before_new_request',
      } }]);
    } else {
      expect(events).toMatchObject([first, { eventType: 'next', event: terminal }, { eventType: 'completed' }]);
    }
    expect(reads).toBe(2);
    expect(calls.map(call => call.method)).toEqual(['localAppTextTurnSubscribe', 'localAppTextTurnStreamClose']);
  });

  it('ends only the broken text stream after a partial response and preserves the uncertain outcome', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const changed = vi.fn();
    const hint = 'confirm_outcome_and_charges_before_new_request';
    const delta = { type: 'delta', traceId: 'trace-broken', sequence: '1', itemIndex: 0, text: 'Partial' };
    let reads = 0;
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding(calls),
      localAppTextTurnStreamNext: async () => ++reads === 1
        ? { status: 'ok' as const, value: { completed: false, event: delta } }
        : { status: 'error' as const, reasonCode: 'ai-stream-broken', retryable: false, reasonMetadata: { action_hint: hint } },
    }, changed);
    const events: unknown[] = [];
    await dispatchElectronLocalAppCommand({
      host, command: 'nimi.shell.localApp.textTurnStream',
      payload: { messages: [{ role: 'user', text: 'Answer.' }] },
      sendEvent: (_, message) => { events.push(message); },
    });
    await vi.waitFor(() => expect(calls.some(call => call.method === 'localAppTextTurnStreamClose')).toBe(true));
    expect(events).toMatchObject([
      { eventType: 'next', event: delta },
      { eventType: 'error', error: {
        code: 'upstream-failed', reasonCode: 'ai-stream-broken', actionHint: hint, details: { retryable: false },
      } },
    ]);
    expect(reads).toBe(2);
    expect(changed).not.toHaveBeenCalled();
    expect(calls.map(call => call.method)).toEqual(['localAppTextTurnSubscribe', 'localAppTextTurnStreamClose']);
    await expect(host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
  });

  it.each(['ai-provider-timeout', 'ai-provider-unavailable'] as const)(
    'preserves the r122 uncertain-outcome action_hint for %s instead of falling back to retry_later',
    async (reasonCode) => {
      const hint = 'confirm_outcome_and_charges_before_new_request';
      const host = createNimiElectronLocalAppHostForBinding({
        ...binding([]),
        localAppScenarioExecute: async () => ({
          status: 'error' as const,
          reasonCode,
          retryable: false,
          reasonMetadata: { action_hint: hint },
        }),
      });
      await expect(dispatchElectronLocalAppCommand({
        host,
        command: 'nimi.shell.localApp.scenarioExecute',
        payload: { spec: { type: 'text-embed', inputs: ['hello'] } },
      })).rejects.toMatchObject({
        reasonCode,
        actionHint: hint,
        details: { retryable: false },
      });
    },
  );

  it('rejects confirm_outcome_and_charges_before_new_request metadata on unrelated reason codes', async () => {
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioExecute: async () => ({
        status: 'error' as const,
        reasonCode: 'ai-provider-auth-failed',
        retryable: false,
        reasonMetadata: { action_hint: 'confirm_outcome_and_charges_before_new_request' },
      }),
    });
    await expect(host.scenarioExecute({ spec: { type: 'text-embed', inputs: ['hello'] } }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
  });

  it.each([
    ['ai-stream-broken', false], ['canceled', false], ['ai-local-execution-canceled', false],
    ['timeout', false], ['content-conflict', false], ['contract-invalid', false],
    ['realm-unavailable', false], ['ai-config-revision-conflict', false],
    ['ai-tool-call-invalid', false], ['ai-output-invalid', false], ['ai-provider-endpoint-forbidden', false],
    ['revoked', true], ['account-changed', true], ['process-replaced', true],
    ['runtime-restarted', true], ['runtime-service-unavailable', true], ['runtime-service-error-unclassified', false],
  ] as const)('separates %s from the lifetime of a protected text turn', async (reasonCode, invalidates) => {
    const calls: Array<{ method: string }> = [];
    const changed = vi.fn();
    const next = vi.fn(async () => ({ status: 'error' as const, reasonCode, retryable: false }));
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding(calls), localAppTextTurnStreamNext: next,
    }, changed);
    const { streamId } = await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Answer.' }] });
    await expect(host.textTurnStreamNext({ streamId })).rejects.toMatchObject({ reasonCode });
    expect(changed).toHaveBeenCalledTimes(invalidates ? 1 : 0);
    if (invalidates) expect(changed).toHaveBeenCalledWith({ reasonCode, retryable: false });
    expect(calls.filter(call => call.method === 'localAppSessionRebind')).toHaveLength(invalidates ? 1 : 0);
    expect(next).toHaveBeenCalledTimes(1);
    await expect(host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
  });

  it('keeps a missing Connector error in the existing session so configuration can be corrected', async () => {
    let invalidations = 0; let rebinds = 0;
    const candidate = { ...binding([]),
      localAppTextTurnStreamNext: async () => ({ status: 'error' as const, reasonCode: 'ai-connector-not-found', retryable: false }),
      localAppSessionRebind: async () => { rebinds++; return { status: 'error' as const, reasonCode: 'runtime-unauthenticated', retryable: false }; },
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { invalidations++; });
    const opened = await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'hello' }] });
    await expect(host.textTurnStreamNext({ streamId: opened.streamId })).rejects.toMatchObject({ reasonCode: 'ai-connector-not-found', retryable: false });
    await expect(host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
    expect(invalidations).toBe(0);
    expect(rebinds).toBe(0);
  });

  it.each(['ai-config-revision-conflict', 'ai-remote-model-catalog-stale', 'capability-catalog-mismatch', 'ai-connector-disabled', 'ai-connector-credential-missing'])(
    'keeps %s from a committed Cloud target in the existing session so the owner can reselect',
    async (reasonCode) => {
      let invalidations = 0; let rebinds = 0;
      const candidate = { ...binding([]),
        localAppTextTurnStreamNext: async () => ({ status: 'error' as const, reasonCode, retryable: false }),
        localAppSessionRebind: async () => { rebinds++; return { status: 'error' as const, reasonCode: 'runtime-unauthenticated', retryable: false }; },
      };
      const host = createNimiElectronLocalAppHostForBinding(candidate, () => { invalidations++; });
      const opened = await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'hello' }] });
      await expect(host.textTurnStreamNext({ streamId: opened.streamId })).rejects.toMatchObject({ reasonCode, retryable: false });
      await expect(host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
      expect(invalidations).toBe(0);
      expect(rebinds).toBe(0);
    },
  );

  it('keeps provider quota guidance distinct from temporary throttling during realtime open', async () => {
    const hint = 'replenish_provider_balance_or_adjust_quota';
    const open = (reasonCode: string, action?: string) => {
      const host = createNimiElectronLocalAppHostForBinding({
        ...binding([]),
        localAppAgentRealtimeOpen: async () => ({
          status: 'error' as const, reasonCode, retryable: !action,
          ...(action ? { reasonMetadata: { action_hint: action } } : {}),
        }),
      });
      return dispatchElectronLocalAppCommand({
        host,
        command: 'nimi.shell.localApp.agentRealtimeOpen',
        payload: {
          agentHandle: `agent_ref_${'A'.repeat(43)}`,
          inputAudio: { codec: 'pcm-s16le', sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 },
          turnDetection: 'manual',
        },
      });
    };
    await expect(open('ai-provider-rate-limited', hint)).rejects.toMatchObject({
      code: 'resource-exhausted', reasonCode: 'ai-provider-rate-limited', actionHint: hint, details: { retryable: false },
    });
    await expect(open('ai-provider-rate-limited')).rejects.toMatchObject({
      reasonCode: 'ai-provider-rate-limited', actionHint: 'retry_later', details: { retryable: true },
    });
    await expect(open('ai-provider-rate-limited', 'private')).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    await expect(open('ai-provider-auth-failed', hint)).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });

  it('admits only deployment setup guidance for invalid cloud bindings', async () => {
    const create = (hint: string) => createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppAIConfigOverwrite: async () => ({
        status: 'error' as const, reasonCode: 'ai-config-invalid', retryable: false,
        reasonMetadata: { action_hint: hint },
      }),
    });
    const hint = 'configure_azure_model_deployment';
    await expect(create(hint).aiConfigOverwrite({})).rejects.toMatchObject({
      reasonCode: 'ai-config-invalid', reasonMetadata: { action_hint: hint },
    });
    await expect(create('private').aiConfigOverwrite({})).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });

    const budgetHost = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioExecute: async () => ({
        status: 'error' as const,
        reasonCode: 'ai-text-output-incomplete',
        retryable: false,
        reasonMetadata: { action_hint: 'review_text_output_budget' },
      }),
    });
    await expect(budgetHost.scenarioExecute({ spec: {} })).rejects.toMatchObject({
      reasonCode: 'ai-text-output-incomplete',
      reasonMetadata: { action_hint: 'review_text_output_budget' },
    });
  });

  it.each([
    ['local-app-operation-unavailable', 'INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED'],
    ['local-app-owner-unavailable', 'INTEGRATION_TELEGRAM_BOT_ALREADY_CONNECTED'],
    ['local-app-operation-unavailable', 'INTEGRATION_CONFIGURATION_INVALID'],
    ['local-app-operation-unavailable', 'INTEGRATION_IDENTITY_ALREADY_CONNECTED'],
    ['local-app-owner-unavailable', 'INTEGRATION_FEISHU_REGISTRATION_DENIED'],
    ['local-app-operation-unavailable', 'INTEGRATION_MEDIA_INVALID'],
    ['local-app-operation-unavailable', 'INTEGRATION_MEDIA_UNAVAILABLE'],
    ['local-app-operation-unavailable', 'INTEGRATION_MEDIA_INTEGRITY_INVALID'],
    ['local-app-owner-unavailable', 'INTEGRATION_RESULT_RECORD_UNAVAILABLE'],
    ['local-app-operation-unavailable', 'INTEGRATION_SUBSCRIPTION_REQUIRED'],
  ])('preserves bounded Integration metadata on %s: %s', async (reasonCode, integrationReason) => {
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppIntegrationPutConnection: async () => ({ status: 'error' as const, reasonCode, retryable: false,
        reasonMetadata: { integration_reason: integrationReason } }),
    });
    await expect(host.integrationPutConnection({})).rejects.toMatchObject({ reasonCode,
      reasonMetadata: { integration_reason: integrationReason } });
  });

  it.each([
    ['ai-provider-unavailable', 'INTEGRATION_PROVIDER_UNAVAILABLE'],
    ['local-app-operation-unavailable', 'INTEGRATION_FUTURE_REASON'],
    ['local-app-operation-unavailable', 'INTEGRATION_invalid'],
    ['local-app-operation-unavailable', 'INTEGRATION_ERROR: private detail'],
    ['local-app-operation-unavailable', `INTEGRATION_${'A'.repeat(81)}`],
  ])('refuses Integration metadata outside its reason/code boundary: %s %s', async (reasonCode, value) => {
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppIntegrationPutConnection: async () => ({ status: 'error' as const, reasonCode, retryable: false,
        reasonMetadata: { integration_reason: value } }),
    });
    await expect(host.integrationPutConnection({})).rejects.toMatchObject({ reasonCode, reasonMetadata: {} });
  });

  it('preserves the native stale-turn refusal for a fenced work interruption', async () => {
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppConversationInterruptTurn: async () => ({ status: 'error' as const, reasonCode: 'agent-turn-not-active', retryable: false }),
    });
    await expect(host.conversationInterruptTurn({ agentHandle: 'handle', conversationAnchorId: 'anchor', expectedTurnId: 'old-turn' }))
      .rejects.toMatchObject({ reasonCode: 'agent-turn-not-active', retryable: false });
  });

  it('preserves voice conversion source facts and the reported tail delta on Get and events', async () => {
    const artifacts = [{ artifactId: 'vocal-1', mimeType: 'audio/wav', sizeBytes: 963400 }]
      .map(value => ({ ...value, bytes: new Uint8Array(), sha256: 'a'.repeat(64), durationMs: 10034, width: 0, height: 0, sampleRateHz: 24000, channels: 1, frameCount: 240828 }));
    const voiceConversion = { vocalArtifactId: 'vocal-1', sourceArtifactId: 'source-1',
      sourceInfo: { sampleRateHz: 48000, channels: 2, frameCount: 480000, durationMs: 10000 },
      inputRange: { startFrame: 0, endFrame: 480000 },
      vocalInfo: { sampleRateHz: 24000, channels: 1, frameCount: 240828, durationMs: 10034 },
      lengthRelation: 'MODEL_FRAME_ROUNDING', durationDeltaMs: 34 };
    const job = scenarioJobProjection({ scenarioType: 'audio-voice-convert', status: 'completed', artifacts, voiceConversion,
      recoveryExpiresAt: { seconds: '1790086467', nanos: 0 } });
    const event = { eventType: 'completed', sequence: '3', traceId: 'trace-convert', timestamp: null, job };
    const candidate = { ...binding([]),
      localAppScenarioJobGet: async () => ({ status: 'ok' as const, value: { job: nativeJob(job) } }),
      localAppScenarioJobStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event: { ...event, job: nativeJob(job) } } }),
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.scenarioJobGet({ jobId: job.jobId })).resolves.toEqual({ job, asset: null, voiceReference: null });
    await expect(host.scenarioJobStreamNext({ streamId: 'convert-stream' })).resolves.toEqual({ completed: false, event });
    candidate.localAppScenarioJobGet = async () => ({ status: 'ok', value: { job: nativeJob({ ...job, voiceConversion: { ...voiceConversion, durationDeltaMs: 0 } }) } });
    await expect(host.scenarioJobGet({ jobId: job.jobId })).rejects.toBeDefined();
  });
  it('preserves music transcription source facts and both output files on Get and events', async () => {
    const artifacts = [{ artifactId: 'score-1', mimeType: 'text/vnd.abc', sizeBytes: 512 },
      { artifactId: 'events-1', mimeType: 'application/vnd.nimi.music-timeline+json', sizeBytes: 1024 }]
      .map(value => ({ ...value, bytes: new Uint8Array(), sha256: 'a'.repeat(64), durationMs: 0, width: 0, height: 0, sampleRateHz: 0, channels: 0 }));
    const musicTranscription = { sourceArtifactId: 'source-1', sourceInfo: { sampleRateHz: 48000, channels: 2, frameCount: 960000, durationMs: 20000 },
      inputRange: { startFrame: 48000, endFrame: 480000 }, origin: 'transcribed-estimate', completeness: 'unknown',
      scores: [{ artifactId: 'score-1', format: 'abc', part: 'lead-sheet' }], timelineArtifactId: 'events-1' };
    const job = scenarioJobProjection({ scenarioType: 'music-transcribe', status: 'completed', artifacts, musicTranscription,
      recoveryExpiresAt: { seconds: '1790086467', nanos: 0 } });
    const event = { eventType: 'completed', sequence: '3', traceId: 'trace-music', timestamp: null, job };
    const candidate = { ...binding([]),
      localAppScenarioJobGet: async () => ({ status: 'ok' as const, value: { job: nativeJob(job) } }),
      localAppScenarioJobStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event: { ...event, job: nativeJob(job) } } }),
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.scenarioJobGet({ jobId: job.jobId })).resolves.toEqual({ job, asset: null, voiceReference: null });
    await expect(host.scenarioJobStreamNext({ streamId: 'music-stream' })).resolves.toEqual({ completed: false, event });
    candidate.localAppScenarioJobGet = async () => ({ status: 'ok', value: { job: nativeJob({ ...job, artifacts: artifacts.slice(0, 1) }) } });
    await expect(host.scenarioJobGet({ jobId: job.jobId })).rejects.toBeDefined();
  });
  it('preserves complete real-format music results through Get and terminal events', async () => {
    const artifact = { artifactId: '01M31XPDSR0XFQJVY8NSBQRVED', mimeType: 'audio/wav', bytes: new Uint8Array(),
      sizeBytes: 7049274, sha256: '4e848edd82bf57a886b92f566020703b9252fb5e583c4751326394e4f120a8ed', // pragma: allowlist secret -- audio fixture SHA-256
      durationMs: 19980, width: 0, height: 0, sampleRateHz: 44100, channels: 2, frameCount: 881152 };
    const musicGeneration = { mixArtifactId: artifact.artifactId, actualSeed: 42, termination: 'unknown',
      audioInfo: { sampleRateHz: 44100, channels: 2, frameCount: 881152, durationMs: 19980 } };
    const job = scenarioJobProjection({ scenarioType: 'music-generate', status: 'completed', artifacts: [artifact], musicGeneration,
      recoveryExpiresAt: { seconds: '1790086467', nanos: 838649200 } });
    const event = { eventType: 'completed', sequence: '3', traceId: 'trace-music', timestamp: null, job };
    const candidate = { ...binding([]),
      localAppScenarioJobGet: async () => ({ status: 'ok' as const, value: { job: nativeJob(job) } }),
      localAppScenarioJobStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event: { ...event, job: nativeJob(job) } } }),
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.scenarioJobGet({ jobId: job.jobId })).resolves.toEqual({ job, asset: null, voiceReference: null });
    await expect(host.scenarioJobStreamNext({ streamId: 'music-stream' })).resolves.toEqual({ completed: false, event });
    const malformed = { ...job, musicGeneration: undefined };
    candidate.localAppScenarioJobGet = async () => ({ status: 'ok', value: { job: nativeJob(malformed) } });
    await expect(host.scenarioJobGet({ jobId: job.jobId })).rejects.toBeDefined();
  });
  it('projects submitted and completed image analysis Jobs across the native host boundary', async () => {
    const handLandmarks = { imageArtifactId: 'input', width: 720, height: 382,
      hands: [{ joints: Array.from({ length: 21 }, (_, i) => ({ x: 7.5 + i, y: 3.25 - i })) }] };
    const png = { artifactId: 'normal-map', mimeType: 'image/png', bytes: new Uint8Array(), sizeBytes: 55862,
      sha256: 'a'.repeat(64), width: 320, height: 256, durationMs: 0, channels: 0, sampleRateHz: 0 };
    let job = scenarioJobProjection();
    const event = () => ({ eventType: 'completed', sequence: '4', traceId: 'trace-1', timestamp: null, job });
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppScenarioJobSubmit: async () => ({ status: 'ok', value: { job: nativeJob(job) } }),
      localAppScenarioJobGet: async () => ({ status: 'ok', value: { job: nativeJob(job) } }),
      localAppScenarioJobStreamNext: async () => ({ status: 'ok', value: { completed: false, event: { ...event(), job: nativeJob(job) } } }),
    });
    const get = () => host.scenarioJobGet({ jobId: 'job-1' });
    for (const type of ['vision-hand-landmarks', 'image-normal-map']) {
      job = scenarioJobProjection({ scenarioType: type, status: 'submitted', submissionOutcome: 'not-dispatched' });
      await expect(host.scenarioJobSubmit({ spec: { type, imageArtifactId: 'input' } })).resolves.toEqual({ job });
      job = scenarioJobProjection({ scenarioType: type, status: 'completed', submissionOutcome: 'accepted',
        ...(type === 'vision-hand-landmarks' ? { handLandmarks } : { artifacts: [png] }) });
      await expect(get()).resolves.toEqual({ job, asset: null, voiceReference: null });
      await expect(host.scenarioJobStreamNext({ streamId: 'image-stream' })).resolves.toEqual({ completed: false, event: event() });
    }
    for (const invalid of [
      { scenarioType: 'vision-hand-landmarks' },
      { scenarioType: 'vision-hand-landmarks', handLandmarks: { ...handLandmarks, hands: [{ joints: [] }] } },
      { scenarioType: 'vision-hand-landmarks', handLandmarks, artifacts: [png] },
      { scenarioType: 'vision-hand-landmarks', handLandmarks, status: 'failed' },
      { scenarioType: 'image-normal-map', artifacts: [png], handLandmarks },
      { scenarioType: 'image-normal-map' },
      { scenarioType: 'image-normal-map', artifacts: [{ ...png, mimeType: 'image/jpeg' }] },
      { scenarioType: 'image-normal-map', artifacts: [{ ...png, width: 0 }] },
      { scenarioType: 'image-normal-map', artifacts: [png, png] },
      { scenarioType: 'image-normal-map', artifacts: [png], status: 'running' },
      { scenarioType: 'vision-hand-landmarks', handLandmarks: { ...handLandmarks, unrecognized: true } },
    ]) {
      job = scenarioJobProjection({ status: 'completed', ...invalid });
      await expect(get()).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    }
  });
  it('carries speaker Job states and the sole terminal representation through submit, Get and events', async () => {
    const speakerEmbedding = { vector: [0.25, -0.5], spaceId: 'speaker-declared-fixture' };
    let job = scenarioJobProjection({ scenarioType: 'audio-speaker-embed', status: 'completed', speakerEmbedding });
    const event = () => ({ eventType: 'completed', sequence: '3', traceId: 'trace', timestamp: null, job });
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppScenarioJobSubmit: async () => ({ status: 'ok', value: { job: nativeJob(job) } }),
      localAppScenarioJobGet: async () => ({ status: 'ok', value: { job: nativeJob(job) } }),
      localAppScenarioJobStreamNext: async () => ({ status: 'ok', value: { completed: false, event: { ...event(), job: nativeJob(job) } } }),
    });
    const spec = { type: 'audio-speaker-embed', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://assets.example.test/speaker.wav' } }] };
    await expect(host.scenarioJobSubmit({ spec })).resolves.toEqual({ job });
    await expect(host.scenarioJobGet({ jobId: 'job-1' })).resolves.toEqual({ job, asset: null, voiceReference: null });
    await expect(host.scenarioJobStreamNext({ streamId: 'speaker-stream' })).resolves.toEqual({ completed: false, event: event() });
    for (const status of ['submitted', 'queued', 'running', 'failed', 'canceled', 'timeout']) {
      job = scenarioJobProjection({ scenarioType: 'audio-speaker-embed', status });
      await expect(host.scenarioJobGet({ jobId: 'job-1' })).resolves.toEqual({ job, asset: null, voiceReference: null });
      job = { ...job, speakerEmbedding };
      await expect(host.scenarioJobGet({ jobId: 'job-1' })).rejects.toBeDefined();
      await expect(host.scenarioJobStreamNext({ streamId: 'speaker-stream' })).rejects.toBeDefined();
    }
    for (const result of [undefined, { vector: [0, 0], spaceId: 'space' }, { vector: [NaN], spaceId: 'space' }, { vector: [1], spaceId: '' }, { ...speakerEmbedding, person: 'invented' }]) {
      job = scenarioJobProjection({ scenarioType: 'audio-speaker-embed', status: 'completed', ...(result ? { speakerEmbedding: result } : {}) });
      await expect(host.scenarioJobGet({ jobId: 'job-1' })).rejects.toBeDefined();
    }
    job = scenarioJobProjection({ scenarioType: 'speech-transcribe', status: 'completed', speakerEmbedding });
    await expect(host.scenarioJobGet({ jobId: 'job-1' })).rejects.toBeDefined();
  });

  it('preserves typed transcription through the native Host boundary', async () => {
    const transcription = { status: 'transcribed', text: 'hello', language: 'en', words: [{ text: 'hello', startSeconds: 0.2, endSeconds: 0.8 }] };
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]), localAppScenarioJobGet: async () => ({ status: 'ok', value: { job: scenarioJobProjection({ scenarioType: 'speech-transcribe', status: 'completed', transcription }) } }) });
    const result = await host.scenarioJobGet({ jobId: 'job-1' });
    expect((result.job as Record<string, unknown>).transcription).toEqual(transcription);
  });

  it('preserves real source-local diarization through Host Get/events and rejects leaked padding', async () => {
    let transcription={status:'transcribed',text:'Declared fixture.',language:'',words:[],diarization:{status:'diarized',durationSeconds:8,intervals:[{speakerId:'speaker_1',startSeconds:0.6,endSeconds:6.8},{speakerId:'speaker_2',startSeconds:6.5,endSeconds:8}]}};
    const job=()=>scenarioJobProjection({scenarioType:'speech-transcribe',status:'completed',transcription});
    const host=createNimiElectronLocalAppHostForBinding({...binding([]),
      localAppScenarioJobGet:async()=>({status:'ok',value:{job:nativeJob(job())}}),
      localAppScenarioJobStreamNext:async()=>({status:'ok',value:{completed:false,event:{eventType:'completed',sequence:'1',traceId:'trace',timestamp:null,job:nativeJob(job())}}}),
    });
    expect((await host.scenarioJobGet({jobId:'job-1'})).job).toEqual(job());
    expect((await host.scenarioJobStreamNext({streamId:'diarization-stream'})).event).toMatchObject({job:job()});
    transcription.diarization.intervals[1]!.endSeconds=8.0297;
    await expect(host.scenarioJobGet({jobId:'job-1'})).rejects.toBeDefined();
    await expect(host.scenarioJobStreamNext({streamId:'diarization-stream'})).rejects.toBeDefined();
  });

  it('preserves the embedding space through the Host projection and rejects an absent identity', async () => {
    const candidate = binding([]);
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.scenarioExecute({ spec: { type: 'text-embed', inputs: ['document'] } })).resolves.toEqual({
      output: { type: 'text-embed', vectors: [[0.1, 0.2]], spaceId: 'space-test-1' }, traceId: 'trace-1',
    });
    const usage = { promptTokens: 7, completionTokens: 0, totalTokens: 7 };
    candidate.localAppScenarioExecute = async () => ({ status: 'ok', value: {
      output: { type: 'text-embed', vectors: [[0.1, 0.2]], spaceId: 'space-test-1', usage }, traceId: 'trace-1',
    } });
    await expect(host.scenarioExecute({ spec: { type: 'text-embed', inputs: ['document'], dimensions: 2 } })).resolves.toMatchObject({ output: { usage } });
    for (const invalid of [{}, { promptTokens: 7, completionTokens: 0, totalTokens: 0 }, { promptTokens: -1, completionTokens: 0, totalTokens: -1 }]) {
      candidate.localAppScenarioExecute = async () => ({ status: 'ok', value: {
        output: { type: 'text-embed', vectors: [[0.1, 0.2]], spaceId: 'space-test-1', usage: invalid }, traceId: 'trace-1',
      } });
      await expect(host.scenarioExecute({ spec: { type: 'text-embed', inputs: ['document'] } })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    }
    candidate.localAppScenarioExecute = async () => ({ status: 'ok', value: {
      output: { type: 'text-embed', vectors: [[0.1, 0.2]] }, traceId: 'trace-1',
    } });
    await expect(host.scenarioExecute({ spec: { type: 'text-embed', inputs: ['document'] } })).rejects.toMatchObject({
      reasonCode: 'runtime-service-untrusted',
    });
  });
  it('rejects business reads and writes during rebind and rejects late old-scope responses', async () => {
    let account = 'A'; let invalidations = 0; let renewals = 0; let reads = 0;
    let releaseRenew!: () => void; let releaseOld!: () => void;
    const renewing = new Promise<void>(resolve => { releaseRenew = resolve; });
    const oldPending = new Promise<void>(resolve => { releaseOld = resolve; });
    let enteredOld!: () => void; const oldEntered = new Promise<void>(resolve => { enteredOld = resolve; });
    let enteredRenew!: () => void; const renewEntered = new Promise<void>(resolve => { enteredRenew = resolve; });
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppStorageReadJson: async () => { reads++; if (reads === 1) { enteredOld(); await oldPending; return { status: 'ok' as const, value: { value: { owner: 'A' }, sizeBytes: 13 } }; } return { status: 'ok' as const, value: { value: { owner: account }, sizeBytes: 13 } }; },
      localAppStorageWriteJson: async () => ({ status: 'error' as const, reasonCode: 'account-changed', retryable: false }),
      localAppSessionRebind: async () => { renewals++; enteredRenew(); await renewing; account = 'B'; return { status: 'ok' as const, value: statusProjection() }; },
    }, () => { invalidations++; });
    const oldRead = host.storageReadJson({ relativePath: 'state.json' });
    const oldRejected = expect(oldRead).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
    await oldEntered;
    const write = host.storageWriteJson({ relativePath: 'state.json', value: { owner: 'A' } });
    const writeRejected = expect(write).rejects.toMatchObject({ reasonCode: 'account-changed' });
    await vi.waitFor(() => expect(invalidations).toBe(1));
    expect(renewals).toBe(0);
    const duringRebind = host.storageReadJson({ relativePath: 'state.json' });
    await expect(duringRebind).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
    await expect(host.storageWriteJson({ relativePath: 'state.json', value: { owner: 'old-callback' } })).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
    expect(reads).toBe(1); expect(invalidations).toBe(1);
    releaseOld(); await oldRejected;
    await renewEntered;
    releaseRenew(); await writeRejected;
    await expect(host.storageReadJson({ relativePath: 'state.json' })).resolves.toMatchObject({ value: { owner: 'B' } });
    expect(invalidations).toBe(1); expect(renewals).toBe(1);
  });

  it('settles a native Promise that has not read its session yet before allowing rebind', async () => {
    let account = 'A'; let rebinds = 0; let invalidations = 0;
    const effects: string[] = [];
    let release!: () => void;
    const nativeQueue = new Promise<void>(resolve => { release = resolve; });
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppStorageWriteJson: async () => { await nativeQueue; effects.push(account); return { status: 'ok', value: { value: {}, sizeBytes: 2 } }; },
      localAppStorageReadJson: async () => ({ status: 'error', reasonCode: 'account-changed', retryable: false }),
      localAppSessionRebind: async () => { rebinds++; account = 'B'; return { status: 'ok', value: statusProjection() }; },
    }, () => { invalidations++; });
    const pendingWrite = host.storageWriteJson({ relativePath: 'old.json', value: {} });
    const rejectedWrite = expect(pendingWrite).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
    const pendingRead = host.storageReadJson({ relativePath: 'old.json' });
    const rejectedRead = expect(pendingRead).rejects.toMatchObject({ reasonCode: 'account-changed' });
    await vi.waitFor(() => expect(invalidations).toBe(1));
    expect(rebinds).toBe(0);
    release(); await Promise.all([rejectedWrite, rejectedRead]);
    expect(effects).toEqual(['A']); expect(rebinds).toBe(1); expect(account).toBe('B');
  });

  it('does not issue a late rebind after an unconfirmed native drain times out', async () => {
    vi.useFakeTimers();
    let release!: () => void; let rebinds = 0;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppStorageWriteJson: async () => { await pending; return { status: 'ok', value: { value: {}, sizeBytes: 2 } }; },
      localAppStorageReadJson: async () => ({ status: 'error', reasonCode: 'account-changed', retryable: false }),
      localAppSessionRebind: async () => { rebinds++; return { status: 'ok', value: statusProjection() }; },
    });
    try {
      const oldWrite = host.storageWriteJson({ relativePath: 'old.json', value: {} });
      const rejectedWrite = expect(oldWrite).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
      const trigger = host.storageReadJson({ relativePath: 'old.json' });
      const rejectedTrigger = expect(trigger).rejects.toMatchObject({ reasonCode: 'account-changed' });
      await vi.advanceTimersByTimeAsync(2001); await rejectedTrigger;
      expect(rebinds).toBe(0);
      release(); await rejectedWrite; await Promise.resolve();
      expect(rebinds).toBe(0, 'settlement after timeout must not start an abandoned rebind');
      await expect(host.storageReadJson({ relativePath: 'new.json' })).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
      await host.sessionStatus(); expect(rebinds).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('invalidates a lost native transport once and waits for a ready scope before a fresh read', async () => {
    let renewals = 0; let invalidations = 0; let reads = 0; let ready = false;
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppStorageReadJson: async () => { reads++; return ready ? { status: 'ok' as const, value: { value: { owner: 'B' }, sizeBytes: 13 } } : { status: 'error' as const, reasonCode: 'runtime-service-unavailable', retryable: true }; },
      localAppSessionRebind: async () => { renewals++; return ready ? { status: 'ok' as const, value: statusProjection() } : { status: 'error' as const, reasonCode: 'runtime-service-unavailable', retryable: true }; },
    }, () => { invalidations++; });
    await expect(host.storageReadJson({ relativePath: 'state.json' })).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
    await expect(host.sessionStatus()).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
    expect(invalidations).toBe(1); expect(reads).toBe(1);
    ready = true;
    await host.sessionStatus();
    await expect(host.storageReadJson({ relativePath: 'state.json' })).resolves.toMatchObject({ value: { owner: 'B' } });
    expect(invalidations).toBe(1); expect(renewals).toBe(3); expect(reads).toBe(2);
  });

  it('preserves App-owned work on a successful routine renewal', async () => {
    let invalidated = 0;
    const host = createNimiElectronLocalAppHostForBinding(binding([]), () => { invalidated++; });
    await expect(host.renewTechnicalSession()).resolves.toEqual(statusProjection());
    expect(invalidated).toBe(0);
  });

  it('does not invalidate newly ready services again when an old maintenance renewal reports its refusal', async () => {
    vi.useFakeTimers();
    let renewals = 0; let invalidations = 0;
    const candidate = binding([]);
    candidate.localAppSessionRenew = async () => ++renewals === 1
      ? { status: 'error', reasonCode: 'revoked', retryable: false }
      : { status: 'ok', value: statusProjection() };
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { invalidations++; });
    const onFailure = vi.fn();
    const maintenance = startNimiElectronLocalAppHostMaintenance(host, 1000, onFailure);
    try {
      await maintenance.ready;
      await vi.advanceTimersByTimeAsync(1000);
      expect(invalidations).toBe(1);
      expect(onFailure).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(renewals).toBe(2);
      expect(invalidations).toBe(1);
    } finally { maintenance.close(); vi.useRealTimers(); }
  });

  it('invalidates App-owned work before an unsuccessful technical rebind', async () => {
    let invalidated = false;
    const candidate = binding([]);
    candidate.localAppStorageReadJson = async () => ({ status: 'error', reasonCode: 'account-changed', retryable: false });
    candidate.localAppSessionRebind = async () => {
      expect(invalidated).toBe(true);
      return { status: 'error', reasonCode: 'runtime-service-unavailable', retryable: true };
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { invalidated = true; });
    await expect(host.storageReadJson({ relativePath: 'config.json' })).rejects.toMatchObject({ reasonCode: 'account-changed' });
    expect(invalidated).toBe(true);
  });

  it.each(['ai-text-behavior-unsupported', 'ai-text-output-incomplete', 'ai-tool-call-invalid', 'ai-media-idempotency-conflict'])('preserves the typed AI failure %s', async (reasonCode) => {
    const candidate = binding([]);
    candidate.localAppScenarioExecute = async () => ({ status: 'error', reasonCode, retryable: false });
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.scenarioExecute({ spec: { type: 'text-generate', messages: [{ role: 'user', text: 'Hello' }] } })).rejects.toMatchObject({ reasonCode });
  });

  it('preserves world content across list/create/get/replace while rejecting frame authority', async () => {
    const world = { id: 'world-1', canEdit: true, core: { systems: [{ systemId: 'trade', name: 'Trade', summary: 'Markets.', parameters: { token: 'coin', generation: 3 } }] } };
    let value: Record<string, unknown> = world;
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppRealmWorldCoreList: async () => ({ status: 'ok' as const, value: [value] }),
      localAppRealmWorldCoreCreate: async () => ({ status: 'ok' as const, value }),
      localAppRealmWorldCoreGet: async () => ({ status: 'ok' as const, value }),
      localAppRealmWorldCoreReplace: async () => ({ status: 'ok' as const, value }),
      localAppRealmWorldCharacterGet: async () => ({ status: 'ok' as const, value }),
      localAppRealmWorldEntityList: async () => ({ status: 'ok' as const, value: [value] }),
      localAppRealmWorldRelationshipGet: async () => ({ status: 'ok' as const, value }),
    });
    const body = { core: world.core, lorebookDeclaration: {}, origin: { kind: 'manual' } };
    const calls = [() => host.realmWorldCoreList(), () => host.realmWorldCoreGet({ worldId: 'world-1' }),
      () => host.realmWorldCoreCreate(body), () => host.realmWorldCoreReplace({ worldId: 'world-1', body: { ...body, baseContentHash: 'a'.repeat(64), baseContentRevision: 0 } })];
    for (const call of calls) {
      const result = await call();
      expect(Array.isArray(result) ? result[0] : result).toEqual(world);
    }
    value = { ...world, canEdit: false };
    await expect(host.realmWorldCoreList({})).resolves.toEqual([value]);
    await expect(host.realmWorldCoreGet({ worldId: 'world-1' })).resolves.toEqual(value);
    const untrusted = { reasonCode: 'runtime-service-untrusted' };
    await expect(host.realmWorldCharacterGet({ characterId: 'a' })).rejects.toMatchObject(untrusted);
    await expect(host.realmWorldEntityList({ worldId: 'world-1' })).rejects.toMatchObject(untrusted);
    await expect(host.realmWorldRelationshipGet({ relationshipId: 'b' })).rejects.toMatchObject(untrusted);
    for (value of [{ ...world, accessToken: 'unexpected' }, { ...world, canEdit: 'true' }, { id: world.id }]) {
      for (const call of calls) await expect(call()).rejects.toMatchObject(untrusted);
    }
  });

  it('bootstraps and rotates only the request-empty technical session', async () => {
    vi.useFakeTimers();
    try {
      const calls: Array<{ method: string; input?: unknown }> = [];
      const host = createNimiElectronLocalAppHostForBinding(binding(calls));
      await expect(primeNimiElectronLocalAppHost(host)).resolves.toBeUndefined();
      const maintenance = startNimiElectronLocalAppHostMaintenance(host, 1_000);
      await maintenance.ready;
      await vi.advanceTimersByTimeAsync(1_000);
      maintenance.close();
      expect(calls.map(({ method }) => method)).toEqual([
        'localAppSessionStatus',
        'localAppSessionStatus',
        'localAppSessionStatus',
        'localAppSessionRenew',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a session the Runtime invalidated before a rotation can renew it for another account', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      let sessionChanges = 0;
      let invalidated = false;
      const candidate = {
        ...binding([]),
        localAppSessionRebind: async () => { calls.push('localAppSessionRebind'); return { status: 'ok' as const, value: statusProjection() }; },
        localAppSessionStatus: async () => {
          calls.push('localAppSessionStatus');
          if (invalidated) {
            invalidated = false;
            return { status: 'error' as const, reasonCode: 'account-changed', retryable: false };
          }
          return { status: 'ok' as const, value: statusProjection() };
        },
        localAppSessionRenew: async () => {
          calls.push('localAppSessionRenew');
          return { status: 'ok' as const, value: statusProjection() };
        },
      };
      const host = createNimiElectronLocalAppHostForBinding(candidate, () => { sessionChanges += 1; });
      const maintenance = startNimiElectronLocalAppHostMaintenance(host, 1_000);
      await maintenance.ready;
      calls.length = 0;
      // The account changed while the App made no call of its own.
      invalidated = true;
      await vi.advanceTimersByTimeAsync(1_000);
      maintenance.close();
      expect(sessionChanges).toBe(1);
      expect(calls).toEqual([
        'localAppSessionStatus',
        'localAppSessionRebind',
        'localAppSessionStatus',
        'localAppSessionRenew',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['status', 'read'] as const)('resumes maintenance after explicit %s recovery without retrying a failed session in the background', async (recovery) => {
    vi.useFakeTimers();
    const candidate = binding([]);
    let available = false;
    let renewals = 0;
    candidate.localAppSessionRenew = async () => {
      renewals++;
      return available
        ? { status: 'ok', value: statusProjection() }
        : { status: 'error', reasonCode: 'runtime-service-unavailable', retryable: true };
    };
    candidate.localAppSessionRebind = async () => available
      ? { status: 'ok', value: statusProjection() }
      : { status: 'error', reasonCode: 'runtime-service-unavailable', retryable: true };
    let reads = 0;
    candidate.localAppStorageReadJson = async () => ++reads === 1
      ? { status: 'error', reasonCode: 'revoked', retryable: false }
      : { status: 'ok', value: { value: { version: 1 }, sizeBytes: 13 } };
    const onFailure = vi.fn();
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    const maintenance = startNimiElectronLocalAppHostMaintenance(host, 1_000, onFailure);
    try {
      await maintenance.ready;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(onFailure).toHaveBeenCalledWith({ reasonCode: 'runtime-service-unavailable', retryable: true });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(renewals).toBe(1);

      available = true;
      if (recovery === 'status') await host.sessionStatus();
      else {
        await expect(host.storageReadJson({ relativePath: 'config.json' })).rejects.toMatchObject({ reasonCode: 'runtime-unauthenticated' });
        await host.sessionStatus();
        await expect(host.storageReadJson({ relativePath: 'config.json' })).rejects.toMatchObject({ reasonCode: 'revoked' });
      }
      const afterRecovery = renewals;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(renewals).toBe(afterRecovery + 1);
      expect(onFailure).toHaveBeenCalledTimes(1);

      maintenance.close();
      await host.sessionStatus();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(renewals).toBe(afterRecovery + 1);
    } finally {
      maintenance.close();
      vi.useRealTimers();
    }
  });

  it('exposes only configuration methods alongside the protected session surface', () => {
    const host = createNimiElectronLocalAppHostForBinding(binding([])) as unknown as Record<string, unknown>;
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(host));
    expect(methods).not.toContain('permission');
    expect(methods.some((key) => key !== 'displayRequest' && /request|grant|revoke/iu.test(key))).toBe(false);
    expect(methods).toContain('artifactRead');
    expect(methods).toContain('artifactUpload');
    expect(methods).toEqual(expect.arrayContaining([
      'sharedAgentAIConfigGet',
      'sharedAgentAIConfigOverwrite',
      'sharedAgentAIConfigLocalOptions',
      'agentManagerSnapshot',
      'agentAutonomySnapshot',
      'agentUpdateAutonomy',
      'agentUpdateConversationContext',
      'agentPresentationSnapshot',
      'agentCommitPresentation',
      'agentMemoryInspect',
      'agentMemoryCorrect',
      'agentMemoryForget',
      'agentMemorySwitch',
      'agentMemoryDelete',
    ]));
  });

  it('can request this running display without a browser-selected registration', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding(calls),
      localAppDisplayRequest: async input => {
        calls.push({ method: 'localAppDisplayRequest', input });
        return { status: 'ok' as const, value: { state: 'confirmation', needsLaunch: false } };
      },
    });
    const command = 'nimi.shell.localApp.displayRequest';
    const payload = { action: 'prepare-here', agentHandle: 'agent_ref_' + 'A'.repeat(43),
      receiverRef: '', conversationAnchorId: '', requestId: '' };
    await expect(dispatchElectronLocalAppCommand({ host, command, payload })).resolves.toMatchObject({ state: 'confirmation' });
    await expect(dispatchElectronLocalAppCommand({ host, command, payload: { ...payload, receiverRef: 'other' } })).rejects.toBeDefined();
    expect(calls).toEqual([{ method: 'localAppDisplayRequest', input: payload }]);
  });

  it('uses only the confirmed display request to launch, and decodes exact motion chunks', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const launches: string[] = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls), () => undefined, async id => {
      launches.push(id);
      return { status: 'requested' };
    });
    const requestId = 'dpr_' + 'D'.repeat(32);
    const payload = { action: 'confirm', requestId, agentHandle: 'agent_ref_' + 'A'.repeat(43), receiverRef: '', conversationAnchorId: '' };
    const command = 'nimi.shell.localApp.displayRequest';
    await expect(dispatchElectronLocalAppCommand({ host, command, payload })).resolves.toMatchObject({ state: 'pending' });
    expect(launches).toEqual([requestId]);
    await expect(dispatchElectronLocalAppCommand({ host, command, payload: { ...payload, requestId: 'another' } })).rejects.toBeDefined();
    await expect(dispatchElectronLocalAppCommand({ host, command, payload: { ...payload, registrationHandle: 'private' } })).rejects.toBeDefined();
    expect(launches).toEqual([requestId]);
    const read = { host, command: 'nimi.shell.localApp.displayReceive', payload: {
      action: 'read', displayId: 'display', material: 'motion', offset: 1, voiceId: '',
    } };
    await expect(dispatchElectronLocalAppCommand(read)).resolves.toMatchObject({ data: Uint8Array.of(251, 255), signals: null });
    for (const offset of [-1, 0.5, 64 * 1024 * 1024 + 1]) {
      await expect(dispatchElectronLocalAppCommand({ ...read, payload: { ...read.payload, offset } })).rejects.toBeDefined();
    }
    expect(calls.filter(c => c.method === 'localAppDisplayReceive')).toEqual([{ method: 'localAppDisplayReceive', input: read.payload }]);
  });

  it.each([true, false])('requires a matching cancellation before reporting an unavailable display source (match %s)', async matches => {
    const command = 'nimi.shell.localApp.displayRequest';
    const requestId = 'dpr_' + 'D'.repeat(32);
    const payload = { action: 'confirm', requestId, agentHandle: 'agent_ref_' + 'A'.repeat(43), receiverRef: '', conversationAnchorId: '' };
    const calls: unknown[] = [];
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppDisplayRequest: async input => {
        calls.push(input);
        const pending = calls.length === 1;
        return { status: 'ok' as const, value: {
          requestId: pending || matches ? requestId : 'another', state: pending ? 'pending' : 'cancelled', needsLaunch: pending,
        } };
      },
    }, () => undefined, async () => ({ status: 'unavailable', reason: 'source-unavailable' }));
    await expect(dispatchElectronLocalAppCommand({ host, command, payload })).rejects.toMatchObject({
      reasonCode: matches ? 'local-app-owner-unavailable' : 'runtime-service-untrusted',
    });
    expect(calls).toEqual([payload, { ...payload, action: 'cancel-pending' }]);
  });

  it('forwards public SDK cancel-pending through Electron IPC displayRequest command validation', async () => {
    const { createNimiLocalAppEmbodimentClient } = await import('@nimiplatform/sdk/app');
    const requestId = 'dpr_' + 'E'.repeat(32);
    const agentHandle = 'agent_ref_' + 'A'.repeat(43);
    const calls: unknown[] = [];
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppDisplayRequest: async input => {
        calls.push(input);
        return {
          status: 'ok' as const,
          value: {
            receivers: [], defaultReceiver: '', agentReceiver: '', currentReceiver: '',
            receiverRef: 'r1', requestId, state: 'prepare', format: 'vrm',
            hasMotion: false, replacesOther: false, quiet: false, canPlay: false, needsLaunch: false,
          },
        };
      },
    });
    const client = createNimiLocalAppEmbodimentClient({
      request: async input => dispatchElectronLocalAppCommand({
        host,
        command: 'nimi.shell.localApp.displayRequest',
        payload: {
          action: input.action,
          agentHandle: input.agentHandle,
          conversationAnchorId: input.conversationAnchorId,
          receiverRef: input.receiverRef,
          requestId: input.requestId,
        },
      }),
      receive: async () => { throw new Error('unused'); },
      snapshot: async () => { throw new Error('unused'); },
      subscribe: async () => { throw new Error('unused'); },
    });
    const res = await client.request({ action: 'cancel-pending', agentHandle, requestId });
    expect(res).toMatchObject({ requestId, state: 'prepare' });
    expect(calls).toEqual([{
      action: 'cancel-pending',
      agentHandle,
      conversationAnchorId: '',
      receiverRef: '',
      requestId,
    }]);
  });

  it('never treats a failed display launch as a confirmation or retries a business request', async () => {
    const calls: Array<{ method:string; input?:unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls), () => undefined, async () => ({ status: 'failed', reason: 'launch-failed' }));
    await expect(host.displayRequest({ action: 'confirm', requestId: 'dpr_' + 'D'.repeat(32) }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable', retryable: false });
    expect(calls.map(call => call.method)).toEqual(['localAppDisplayRequest']);
  });

  it('forwards exact WorldCore, app-private storage, and typed conversation operations', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls));

    await expect(host.sessionStatus()).resolves.toEqual(statusProjection());
    await expect(host.realmWorldCoreList({ take: 20, visibility: 'private' }))
      .resolves.toEqual([{ id: 'world-1', visibility: 'private', canEdit: true }]);
    await expect(host.storageReadJson({ relativePath: 'agent-chat/state.json' }))
      .resolves.toEqual({ value: { version: 1 }, sizeBytes: 13 });
    await expect(host.agentReferenceList()).resolves.toEqual([{
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      activityAgentRef: 'agr_test', agentBinding: 'agent_binding_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', displayName: 'Agent One',
      avatarUrl: null,
    }]);
    await expect(host.conversationOpen({ agentHandle: 'lash_one' }))
      .resolves.toEqual({ conversationAnchorId: 'anchor-1', activeTurnId: null });
    await expect(host.conversationAttachmentUpload({
      agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', mimeType: 'image/png',
      displayName: 'attachment.png', bytes: new Uint8Array([1, 2, 3]),
    })).resolves.toEqual({ artifactId: 'artifact-1', expiresAt: '2026-08-23T09:00:00Z' });
    await expect(host.conversationVoiceTranscribe({
      agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', requestId: 'voice-request-1',
      mimeType: 'audio/webm', audioBytes: new Uint8Array([1, 2, 3]),
    })).resolves.toEqual({ text: 'transcribed intent' });
    await expect(host.conversationVoiceTranscribe({ action: 'cancel', requestId: 'voice-request-1' }))
      .resolves.toEqual({ canceled: true });
    await expect(host.conversationVoiceRender({
      agentHandle: 'lash_one', conversationAnchorId: 'anchor-1',
      messageId: 'message-1', requestId: 'voice-render-request-1',
    })).resolves.toEqual({
      voice: {
        voiceId: 'voice-1', turnId: 'turn-1', messageId: 'message-1', state: 'ready',
        artifactId: 'artifact-voice-1', reasonCode: null, message: null,
      },
    });

    expect(calls.map(({ method }) => method)).toEqual([
      'localAppSessionStatus',
      'localAppRealmWorldCoreList',
      'localAppStorageReadJson',
      'localAppAgentReferenceList',
      'localAppConversationOpen',
      'localAppConversationAttachmentUpload',
      'localAppConversationVoiceTranscribe',
      'localAppConversationVoiceTranscribeCancel',
      'localAppConversationVoiceRender',
    ]);
  });

  it('forwards exact owner PersonaCharacter envelopes without duplicating the SDK projection', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls));
    await expect(host.realmPersonaCharacterListOwned({ worldId: 'world-1', visibility: 'private', afterId: 'persona-0', take: 50 }))
      .resolves.toEqual([personaProjection()]);
    await expect(host.realmPersonaCharacterGetOwned({ personaCharacterId: 'persona-1' }))
      .resolves.toEqual(personaProjection());
    await expect(host.realmPersonaCharacterCreate({ worldId: 'world-1', visibility: 'private', origin: { kind: 'manual' }, lorebookDeclaration: personaLorebookDeclaration(), profile: personaProfileInput() }))
      .resolves.toEqual(personaProjection());
    await expect(host.realmPersonaCharacterReplace({ personaCharacterId: 'persona-1', body: { baseContentHash: 'a'.repeat(64), baseContentRevision: 1, worldId: 'world-1', visibility: 'private', origin: { kind: 'manual' }, lorebookDeclaration: personaLorebookDeclaration(), profile: personaProfileInput() } }))
      .resolves.toEqual(personaProjection());
    await expect(host.realmPersonaCharacterDelete({ personaCharacterId: 'persona-1' }))
      .resolves.toEqual({ personaCharacterId: 'persona-1', deleted: true });
    expect(calls.map(({ method }) => method)).toEqual([
      'localAppRealmPersonaCharacterListOwned',
      'localAppRealmPersonaCharacterGetOwned',
      'localAppRealmPersonaCharacterCreate',
      'localAppRealmPersonaCharacterReplace',
      'localAppRealmPersonaCharacterDelete',
    ]);

    const opaque = binding([]);
    opaque.localAppRealmPersonaCharacterGetOwned = async () => ({
      status: 'ok', value: { ...personaProjection(), profile: { token: 'product-token', narrative: 'opaque.jwt.value' } },
    });
    await expect(createNimiElectronLocalAppHostForBinding(opaque).realmPersonaCharacterGetOwned({ personaCharacterId: 'persona-1' }))
      .resolves.toMatchObject({ profile: { token: 'product-token' } });
    await expect(host.realmPersonaCharacterCreate({
      worldId: 'world-1', visibility: 'private', origin: { kind: 'forge' },
      lorebookDeclaration: personaLorebookDeclaration(),
      profile: { token: 'product-token', authoring: { extensions: { future: { fields: { secret: 'story' } } } } },
    })).resolves.toEqual(personaProjection());
    expect(() => host.realmPersonaCharacterCreate({ worldId: 'world-1', visibility: 'system', origin: {}, lorebookDeclaration: {}, profile: {} }))
      .toThrow(expect.objectContaining({ reasonCode: 'runtime-service-untrusted' }));
  });

  it('forwards the exact Agent configuration payloads and restore projection', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls));
    const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const autonomyUpdate = {
      agentHandle: handle, expectedAutonomyRevision: '1', intent: { enabled: true },
    };
    const presentationCommit = {
      agentHandle: handle,
      expectedPresentationRevision: '0',
      intent: {
        contentFormat: 'vrm', avatarAssetRef: '', expressionProfileRef: '', idlePreset: '',
        interactionPolicyRef: '', defaultVoiceReference: '', avatarAutoplay: false,
        backgroundAssetRef: '',
      },
      importedAssets: [{
        role: 'avatar', fileName: 'avatar.vrm', mediaType: 'model/gltf-binary',
        content: [1, 2, 255], sha256: 'abc123',
      }],
    };

    await expect(host.sharedAgentAIConfigGet()).resolves.toMatchObject({ config: { capabilities: [] }, revision: '0' });
    await expect(host.sharedAgentAIConfigOverwrite({ expectedRevision: '0', capabilities: [] }))
      .resolves.toMatchObject({ outcome: 'committed', config: { capabilities: [] }, revision: '1' });
    await expect(host.sharedAgentAIConfigLocalOptions({ kind: 'local-loadouts', capabilityContract: 'text.generate', search: '' }))
      .resolves.toEqual({ kind: 'local-loadouts', options: [], truncated: false });
    await expect(host.agentManagerSnapshot({ agentHandle: handle, conversationAnchorId: 'anchor-1' }))
      .resolves.toMatchObject({ life: {revision:'1',current:null,recent:[],future:[],nextCheckAt:null,waitReason:''},
        lifecycleStatus: 'active', executionState: 'idle',
        actionAvailability: managerActionAvailability(),
      });
    await expect(host.agentAutonomySnapshot({ agentHandle: handle }))
      .resolves.toMatchObject({ autonomyRevision: '1' });
    await expect(host.agentUpdateAutonomy(autonomyUpdate))
      .resolves.toMatchObject({ autonomyRevision: '2' });
    await expect(host.agentPresentationSnapshot({ agentHandle: handle }))
      .resolves.toMatchObject({ presentationRevision: '1' });
    await expect(host.agentPresentationReadAsset({ agentHandle: handle, assetRef: 'vrm_0123456789ab' }))
      .resolves.toMatchObject({ assetRef: 'vrm_0123456789ab', role: 'avatar', contentFormat: 'vrm', content: new Uint8Array([1, 2, 3]) });
    await expect(host.agentCommitPresentation(presentationCommit)).resolves.toMatchObject({
      presentationRevision: '2',
      previousProfile: { contentFormat: 'image', workRevision: '1', motionAssetRef: '', revision: '1' },
    });

    expect(calls).toEqual([
      { method: 'localAppSharedAgentAIConfigGet' },
      { method: 'localAppSharedAgentAIConfigOverwrite', input: { expectedRevision: '0', capabilities: [] } },
      { method: 'localAppSharedAgentAIConfigLocalOptions', input: { kind: 'local-loadouts', capabilityContract: 'text.generate', search: '' } },
      { method: 'localAppAgentManagerSnapshot', input: { agentHandle: handle, conversationAnchorId: 'anchor-1' } },
      { method: 'localAppAgentAutonomySnapshot', input: { agentHandle: handle } },
      { method: 'localAppAgentUpdateAutonomy', input: autonomyUpdate },
      { method: 'localAppAgentPresentationSnapshot', input: { agentHandle: handle } },
      { method: 'localAppAgentPresentationReadAsset', input: { agentHandle: handle, assetRef: 'vrm_0123456789ab' } },
      { method: 'localAppAgentCommitPresentation', input: presentationCommit },
    ]);
  });

  it('forwards External AIConfig option projections and rejects leaked endpoint or secret fields', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const executorOption = {
      executorRef: 'exec-comfy-local',
      displayName: 'Local ComfyUI',
      adapterKind: 'comfyui_server',
      locality: 'same_host',
      state: 'ready',
      reasons: [],
    };
    const targetOption = {
      executorRef: 'exec-comfy-local',
      targetRef: 'target-sdxl',
      displayName: 'SDXL Portrait',
      capabilityContract: 'image.generate',
      adapterKind: 'comfyui_server',
      locality: 'same_host',
      supportedFeatures: [],
      state: 'ready',
      reasons: [],
      contentSha256: 'a'.repeat(64),
    };
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding(calls),
      localAppAIConfigLocalOptions: async (input: Record<string, unknown>) => {
        calls.push({ method: 'localAppAIConfigLocalOptions', input });
        if (input.kind === 'external-executors') {
          return { status: 'ok' as const, value: { kind: 'external-executors', options: [executorOption], truncated: false } };
        }
        return { status: 'ok' as const, value: { kind: 'external-targets', options: [targetOption], truncated: false } };
      },
    });
    await expect(host.aiConfigLocalOptions({ kind: 'external-executors', capabilityContract: 'image.generate', search: '' }))
      .resolves.toEqual({ kind: 'external-executors', options: [executorOption], truncated: false });
    await expect(host.aiConfigLocalOptions({ kind: 'external-targets', capabilityContract: 'image.generate', executorRef: 'exec-comfy-local', search: '' }))
      .resolves.toEqual({ kind: 'external-targets', options: [targetOption], truncated: false });

    for (const leaked of [
      { ...executorOption, baseUrl: 'http://127.0.0.1:8188' },
      { ...targetOption, apiPromptJson: '{"1":{}}' },
      { ...executorOption, bearerToken: 'secret' },
      { ...targetOption, targetRevision: '1' },
    ]) {
      const leakyHost = createNimiElectronLocalAppHostForBinding({
        ...binding([]),
        localAppAIConfigLocalOptions: async () => ({
          status: 'ok' as const,
          value: { kind: 'external-executors', options: [leaked], truncated: false },
        }),
      });
      await expect(leakyHost.aiConfigLocalOptions({ kind: 'external-executors', capabilityContract: 'image.generate', search: '' }))
        .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
    }
  });

  it('rebinds after invalidation but never supplies new-account data to the old business read', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    let sessionChanges = 0;
    let attempts = 0;
    const candidate = {
      ...binding(calls),
      localAppSessionRebind: async () => {
        calls.push({ method: 'localAppSessionRebind' });
        return { status: 'ok' as const, value: statusProjection() };
      },
      localAppStorageReadJson: async (input: unknown) => {
        calls.push({ method: 'localAppStorageReadJson', input });
        attempts++;
        return attempts === 1
          ? { status: 'error' as const, reasonCode: 'account-changed', retryable: false }
          : { status: 'ok' as const, value: { value: { owner: 'new-account' }, sizeBytes: 23 } };
      },
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { sessionChanges += 1; });
    await expect(host.storageReadJson({ relativePath: 'state.json' })).rejects.toMatchObject({
      reasonCode: 'account-changed', retryable: false,
    });
    expect(calls).toEqual([
      { method: 'localAppStorageReadJson', input: { relativePath: 'state.json' } },
      { method: 'localAppSessionRebind' },
    ]);
    expect(sessionChanges).toBe(1);
    expect(attempts).toBe(1);
    await expect(host.storageReadJson({ relativePath: 'state.json' })).resolves.toEqual({ value: { owner: 'new-account' }, sizeBytes: 23 });
    expect(attempts).toBe(2);
  });

  it('repairs the native session without replaying a mutation after uncertain invalidation', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const candidate = {
      ...binding(calls),
      localAppSessionRebind: async () => {
        calls.push({ method: 'localAppSessionRebind' });
        return { status: 'ok' as const, value: statusProjection() };
      },
      localAppConversationOpen: async (input: unknown) => {
        calls.push({ method: 'localAppConversationOpen', input });
        return { status: 'error' as const, reasonCode: 'revoked', retryable: false };
      },
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.conversationOpen({ agentHandle: `agent_ref_${'a'.repeat(43)}` }))
      .rejects.toMatchObject({ reasonCode: 'revoked' });
    expect(calls).toEqual([
      { method: 'localAppConversationOpen', input: { agentHandle: `agent_ref_${'a'.repeat(43)}` } },
      { method: 'localAppSessionRebind' },
    ]);
  });

  it('never replays an activity publication or read mark into the next account after a rebind', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    let sessionChanges = 0;
    const candidate = {
      ...binding(calls),
      localAppSessionRebind: async () => {
        calls.push({ method: 'localAppSessionRebind' });
        return { status: 'ok' as const, value: statusProjection() };
      },
      localAppActivityPut: async (input: unknown) => {
        calls.push({ method: 'localAppActivityPut', input });
        return { status: 'error' as const, reasonCode: 'account-changed', retryable: false };
      },
      localAppActivityMarkRead: async (input: unknown) => {
        calls.push({ method: 'localAppActivityMarkRead', input });
        return { status: 'error' as const, reasonCode: 'account-changed', retryable: false };
      },
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate as never, () => { sessionChanges += 1; });
    await expect(host.activityPut({
      key: 'draft:1', revision: 1, kind: 'todo', todoState: 'open', attention: true, title: 'Review',
      summary: null, objectRef: 'draft:1', type: 'com.example.studio.review-requested.v1',
      dataJson: null, occurredAt: '2026-09-20T09:00:00.000Z', agentHandle: null,
    })).rejects.toMatchObject({ reasonCode: 'account-changed' });
    await expect(host.activityMarkRead({ activityId: `act_${'0'.repeat(26)}`, displayedRevision: 1 }))
      .rejects.toMatchObject({ reasonCode: 'account-changed' });
    // The session is repaired for later explicit calls, but neither mutation
    // reaches the next account.
    expect(calls.map((call) => call.method)).toEqual([
      'localAppActivityPut', 'localAppSessionRebind', 'localAppActivityMarkRead', 'localAppSessionRebind',
    ]);
    expect(sessionChanges).toBe(2);
  });

  it('renews once when the formal session status itself is revoked', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    let sessionChanges = 0;
    let statusAttempts = 0;
    const candidate = {
      ...binding(calls),
      localAppSessionStatus: async () => {
        calls.push({ method: 'localAppSessionStatus' });
        statusAttempts += 1;
        return statusAttempts === 1
          ? { status: 'error' as const, reasonCode: 'revoked', retryable: false }
          : { status: 'ok' as const, value: statusProjection() };
      },
      localAppSessionRebind: async () => {
        calls.push({ method: 'localAppSessionRebind' });
        return { status: 'ok' as const, value: statusProjection() };
      },
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { sessionChanges += 1; });

    await expect(host.sessionStatus()).resolves.toEqual(statusProjection());
    expect(calls).toEqual([
      { method: 'localAppSessionStatus' },
      { method: 'localAppSessionRebind' },
      { method: 'localAppSessionStatus' },
    ]);
    expect(sessionChanges).toBe(1);
  });

  it('does not disguise access denial as rebind or owner unavailability', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const candidate = {
      ...binding(calls),
      localAppStorageReadJson: async (input: unknown) => {
        calls.push({ method: 'localAppStorageReadJson', input });
        return { status: 'error' as const, reasonCode: 'local-app-access-denied', retryable: false };
      },
    };
    await expect(createNimiElectronLocalAppHostForBinding(candidate).storageReadJson({
      relativePath: 'state.json',
    })).rejects.toMatchObject({ reasonCode: 'local-app-access-denied', retryable: false });
    expect(calls).toEqual([
      { method: 'localAppStorageReadJson', input: { relativePath: 'state.json' } },
    ]);
  });

  it('preserves typed unavailable errors without leaking native detail', async () => {
    const candidate = {
      ...binding([]),
      localAppConversationSendTurn: async () => ({
        status: 'error' as const,
        reasonCode: 'local-app-operation-unavailable',
        retryable: false,
      }),
    };
    await expect(createNimiElectronLocalAppHostForBinding(candidate).conversationSendTurn({
      agentHandle: 'lash_one',
      conversationAnchorId: 'anchor-1',
      requestId: 'request-1',
      parts: [{ kind: 'text', text: 'hello' }],
    })).rejects.toMatchObject({ reasonCode: 'local-app-operation-unavailable', retryable: false });
  });

  it.each(['local-app-owner-unavailable', 'local-app-operation-unavailable'])('keeps the consumer session on Integration business failure %s without replay', async (reasonCode) => {
    let invalidations = 0; let invocations = 0; let rebinds = 0;
    const candidate = {
      ...binding([]),
      localAppIntegrationInvoke: async () => { invocations++; return { status: 'error' as const, reasonCode, retryable: true }; },
      localAppSessionRebind: async () => { rebinds++; return { status: 'ok' as const, value: statusProjection() }; },
      localAppStorageReadJson: async () => ({ status: 'ok' as const, value: { value: { current: true }, sizeBytes: 16 } }),
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { invalidations++; });
    await expect(host.integrationInvoke({ targetRef: 'provider-offline', operation: 'deliverable.read', inputJson: '{}' })).rejects.toMatchObject({ reasonCode });
    await expect(host.storageReadJson({ relativePath: 'state.json' })).resolves.toEqual({ value: { current: true }, sizeBytes: 16 });
    expect(invocations).toBe(1); expect(rebinds).toBe(0); expect(invalidations).toBe(0);
  });

  it('preserves exact Local owner composition failures', async () => {
    const candidate = {
      ...binding([]),
      localAppScenarioExecute: async () => ({
        status: 'error' as const,
        reasonCode: 'ai-local-selection-not-found',
        retryable: false,
      }),
    };
    await expect(createNimiElectronLocalAppHostForBinding(candidate).scenarioExecute({
      spec: { type: 'text-generate', messages: [{ role: 'user', text: 'hello' }], temperature: 0, topP: 1, maxTokens: 1 },
    })).rejects.toMatchObject({
      reasonCode: 'ai-local-selection-not-found', retryable: false,
    });
  });

  it('preserves exact Local asset incompatibility failures', async () => {
    const candidate = {
      ...binding([]),
      localAppScenarioJobSubmit: async () => ({
        status: 'error' as const,
        reasonCode: 'ai-local-asset-incompatible',
        retryable: false,
      }),
    };
    await expect(createNimiElectronLocalAppHostForBinding(candidate).scenarioJobSubmit({
      capabilityContract: 'audio.transcribe',
    })).rejects.toMatchObject({
      reasonCode: 'ai-local-asset-incompatible', retryable: false,
    });
  });

  it('preserves typed media validation failures', async () => {
    for (const reasonCode of [
      'ai-modality-not-supported',
      'ai-local-asset-slot-missing',
      'ai-media-spec-invalid', 'ai-media-option-unsupported',
      'ai-face-reference-missing',
      'ai-face-reference-ambiguous',
      'ai-face-target-missing',
      'ai-face-target-ambiguous',
      'ai-video-decode-failed',
      'ai-video-encode-failed',
      'ai-video-session-overloaded',
      'ai-video-session-generation-invalid',
      'ai-media-codec-unavailable',
      'ai-local-execution-load-failed',
      'ai-local-execution-inference-failed',
      'ai-local-execution-canceled',
      'ai-local-execution-process-crashed',
      'ai-local-execution-content-mismatch',
      'ai-loadout-model-asset-content-mismatch',
      'ai-local-execution-out-of-memory',
    ]) {
      const candidate = {
        ...binding([]),
        localAppScenarioJobSubmit: async () => ({
          status: 'error' as const,
          reasonCode,
          retryable: false,
        }),
      };
      await expect(createNimiElectronLocalAppHostForBinding(candidate).scenarioJobSubmit({
        capabilityContract: 'video.generate',
      })).rejects.toMatchObject({ reasonCode, retryable: false });
    }
  });

  it('preserves exact presentation conflict and validation failures', async () => {
    for (const reasonCode of [
      'agent-presentation-revision-conflict',
      'agent-presentation-asset-structure-invalid',
      'agent-presentation-asset-too-large',
      'agent-presentation-asset-integrity-mismatch',
      'agent-presentation-backend-incompatible',
    ]) {
      const candidate = {
        ...binding([]),
        localAppAgentCommitPresentation: async () => ({
          status: 'error' as const,
          reasonCode,
          retryable: false,
        }),
      };
      await expect(createNimiElectronLocalAppHostForBinding(candidate).agentCommitPresentation({
        agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        expectedPresentationRevision: '1',
        intent: { clearResourcePackSelection: true },
        importedAssets: [],
      })).rejects.toMatchObject({ reasonCode, retryable: false });
    }
  });

  it('preserves exact typed voice failures', async () => {
    for (const reasonCode of [
      'ai-voice-input-invalid',
      'ai-voice-workflow-unsupported',
      'ai-voice-asset-not-found',
      'ai-voice-asset-expired',
      'ai-voice-asset-scope-forbidden',
      'ai-voice-target-model-mismatch',
      'ai-voice-job-not-found',
      'ai-voice-job-not-cancellable',
    ]) {
      const candidate = {
        ...binding([]),
        localAppScenarioJobSubmit: async () => ({
          status: 'error' as const,
          reasonCode,
          retryable: false,
        }),
      };
      await expect(createNimiElectronLocalAppHostForBinding(candidate).scenarioJobSubmit({
        spec: { type: 'voice-create' },
      })).rejects.toMatchObject({ reasonCode, retryable: false });
    }
  });

  it('rejects protected carrier material returned by the native binding', async () => {
    const candidate = {
      ...binding([]),
      localAppSessionStatus: async () => ({
        status: 'ok' as const,
        value: { ...statusProjection(), sessionId: 'forbidden' },
      }),
    };
    await expect(createNimiElectronLocalAppHostForBinding(candidate).sessionStatus()).rejects.toMatchObject({
      reasonCode: 'runtime-service-untrusted', retryable: false,
    });
  });

  it('carries the native Realm Realtime envelope and rejects unknown envelope fields', async () => {
    const event = {
      realtimeSessionId: 'session-1', channelId: 'channel-1', subscriptionId: 'subscription-1',
      generation: '1', sequence: '1', correlationId: 'correlation-1',
      occurredAt: { seconds: '1', nanos: 0 },
      event: {
        type: 'presence', userId: 'user-1', isOnline: true,
        presenceRevision: '1', occurredAt: { seconds: '1', nanos: 0 },
      },
    };
    const hostFor = (value: unknown) => createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppRealtimeStreamNext: async () => ({ status: 'ok' as const, value }),
    });
    await expect(hostFor({ completed: false, event }).realtimeStreamNext({ streamId: 'realm-realtime-1' }))
      .resolves.toEqual({ completed: false, event });
    await expect(hostFor({ completed: false, event: { ...event, endpoint: 'http://localhost/private' } })
      .realtimeStreamNext({ streamId: 'realm-realtime-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
    await expect(hostFor({ completed: false, event: { event: event.event } })
      .realtimeStreamNext({ streamId: 'realm-realtime-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
  });

  it('delivers bounded embodiment signals from the native stream without accepting unrelated fields', async () => {
    const pull = (event: unknown) => createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppRealtimeStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event } }),
    }).realtimeStreamNext({ streamId: 'embodiment-1' });
    const base = { sequence: '9', observedAt: { seconds: '1', nanos: 0 }, provenance: 'runtime_agent_owner' };
    const activity = { ...base, kind: 'activity', payload: {
      name: 'listening', category: 'interaction', intensity: '', source: 'runtime', turnRef: 'turn-1',
    } };
    for (const event of [
      activity,
      { ...base, kind: 'emotion', payload: { name: 'happy', source: 'runtime' } },
      { ...base, kind: 'posture', payload: { actionFamily: 'engage', interruptMode: 'welcome' } },
      { ...base, kind: 'voice-timing', payload: {
        phase: 'active', durationMillis: 1200, deadlineOffsetMillis: 0, turnRef: 'turn-1', correlationRef: 'voice-1',
      } },
    ]) {
      await expect(pull(event)).resolves.toEqual({ completed: false, event });
    }
    for (const event of [
      { ...activity, kind: 'emotion' },
      { ...activity, kind: 'unknown' },
      { ...activity, provenance: 'app' },
      { ...activity, extra: true },
      { ...activity, payload: { ...activity.payload, conversation: 'private' } },
      { ...activity, observedAt: { ...activity.observedAt, extra: true } },
    ]) {
      await expect(pull(event)).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
    }
  });

  it('carries exact Agent work events through the shared native pull stream', async () => {
    const hostFor = (value: unknown) => createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppRealtimeStreamNext: async () => ({ status: 'ok' as const, value }),
    });
    const events = [
      { executionId: 'agent_work_1', sequence: '1', type: 'snapshot', execution: {
        executionId: 'agent_work_1', workId: 'day-1', state: 'running', outputText: '',
        reasonCode: '', message: '', sequence: '1',
      } },
      { executionId: 'agent_work_1', sequence: '2', type: 'text-delta', delta: '你好' },
      { executionId: 'agent_work_1', sequence: '3', type: 'tool-call', call: {
        callId: 'call-1', executionId: 'agent_work_1', name: 'save_deliverable', argumentsJson: '{}',
      } },
    ];
    for (const event of events) {
      await expect(hostFor({ completed: false, event }).realtimeStreamNext({ streamId: 'realtime-agent-work-1' }))
        .resolves.toEqual({ completed: false, event });
    }
    await expect(hostFor({ completed: false, event: { ...events[0], endpoint: 'http://localhost/private' } })
      .realtimeStreamNext({ streamId: 'realtime-agent-work-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
    await expect(hostFor({ completed: false, event: { executionId: 'agent_work_1', sequence: '4', type: 'unknown' } })
      .realtimeStreamNext({ streamId: 'realtime-agent-work-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
  });

  it.each(['audio/wav', 'audio/mpeg'])('projects imported %s without expanding the owner request', async (mimeType) => {
    const calls: unknown[] = [];
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppArtifactUpload: async (input) => {
        calls.push(input);
        return { status: 'ok' as const, value: { artifactId: 'audio-import-1', mimeType, sizeBytes: 2 } };
      },
    });
    await expect(host.artifactUpload({ source: { kind: 'app-asset', relativePath: 'recording' }, mimeType })).resolves.toEqual({
      artifactId: 'audio-import-1', mimeType, sizeBytes: 2,
    });
    expect(calls).toEqual([{ source: { kind: 'app-asset', relativePath: 'recording' }, mimeType }]);
  });

  it('passes canonical audio references and validates the native sample facts', async () => {
    const calls: unknown[] = [];
    const metadata = { artifactId: 'canonical-1', sizeBytes: 73588090, mimeType: 'audio/wav',
      expiresAt: { seconds: '2000000000', nanos: 0 },
      audioInfo: { sampleRateHz: 48000, channels: 2, frameCount: 9198504, durationMs: 191635 } };
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppArtifactUpload: async (input) => { calls.push(input); return { status: 'ok' as const, value: metadata }; },
    });
    const input = { source: { kind: 'app-asset', relativePath: 'sources/原曲.mp3' }, mimeType: 'audio/mpeg',
      audioPreparation: { profile: 'canonical-pcm-v1' } };
    await expect(host.artifactUpload(input)).resolves.toEqual(metadata);
    expect(calls).toEqual([input]);
    const invalid = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppArtifactUpload: async () => ({ status: 'ok' as const, value: { ...metadata, audioInfo: { ...metadata.audioInfo, frameCount: 1 } } }),
    });
    await expect(invalid.artifactUpload(input)).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });

  it('decodes a supported-bound native artifact read byte for byte', async () => {
    const maximum = 32 * 1024 * 1024;
    const bytes = new Uint8Array(maximum);
    for (let index = 0; index < maximum; index += 4093) bytes[index] = index % 251;
    const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
      localAppArtifactRead: async () => ({ status: 'ok' as const, value: { bytes: Buffer.from(bytes).toString('base64'), mimeType: 'audio/wav', sizeBytes: maximum } }) });
    const started = Date.now();
    const read = await host.artifactRead({ artifactId: 'artifact-large' }) as { bytes: Uint8Array; sizeBytes: number };
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(read.sizeBytes).toBe(maximum);
    expect(Buffer.compare(Buffer.from(read.bytes.buffer, read.bytes.byteOffset, read.bytes.byteLength), Buffer.from(bytes))).toBe(0);
    expect(read.bytes.byteOffset).toBe(0);
    expect(read.bytes.buffer.byteLength).toBe(maximum);
  }, 20_000);

  it('forwards canonical inputs[] transcription spec directly to the native boundary', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls));
    const spec = {
      type: 'speech-transcribe',
      mimeType: 'audio/wav',
      language: '',
      prompt: '',
      responseFormat: '',
      inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio-1' } }],
    };
    await host.scenarioJobSubmit({ spec });
    expect(calls.find(({ method }) => method === 'localAppScenarioJobSubmit')?.input).toEqual({ spec });
  });

  it('strictly validates scenario Job and artifact projections', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const host = createNimiElectronLocalAppHostForBinding(binding(calls));
    await expect(host.scenarioJobGet({ jobId: 'job-1' })).resolves.toEqual({
      job: scenarioJobProjection(), asset: null, voiceReference: null,
    });
    await expect(host.artifactRead({ artifactId: 'artifact-1' })).resolves.toEqual({
      bytes: new Uint8Array([1, 2]), mimeType: 'image/png', sizeBytes: 2,
    });
    for (const bytes of [[1, 2], 'AQI', 'AQI==', 'AQ I=']) {
      const strict = createNimiElectronLocalAppHostForBinding({ ...binding([]),
        localAppArtifactRead: async () => ({ status: 'ok' as const, value: { bytes, mimeType: 'image/png', sizeBytes: 2 } }) });
      await expect(strict.artifactRead({ artifactId: 'artifact-1' })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    }
    await expect(host.artifactUpload({ source: { kind: 'app-asset', relativePath: 'picture.png' }, mimeType: 'image/png' })).resolves.toEqual({
      artifactId: 'artifact-upload-1', mimeType: 'image/png', sizeBytes: 2,
    });
    await expect(host.assetReveal({ relativePath: 'media/run.wav' })).resolves.toEqual({ revealed: true });
    expect(calls.find(({ method }) => method === 'localAppArtifactUpload')?.input).toEqual({
      source: { kind: 'app-asset', relativePath: 'picture.png' }, mimeType: 'image/png',
    });

    const untrusted = {
      ...binding([]),
      localAppScenarioJobGet: async () => ({
        status: 'ok' as const,
        value: { job: { ...scenarioJobProjection(), provider: 'private' } },
      }),
    };
    await expect(createNimiElectronLocalAppHostForBinding(untrusted).scenarioJobGet({ jobId: 'job-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
  });

  it('projects canonical voice-create Jobs and VoiceAsset creation sources only', async () => {
    const asset = {
      voiceAssetId: 'voice-asset-1', creationSource: 'reference-audio', status: 'active',
      createdAt: null, updatedAt: null, expiresAt: null,
    };
    const candidate = {
      ...binding([]),
      localAppScenarioJobSubmit: async () => ({
        status: 'ok' as const,
        value: { job: scenarioJobProjection({ scenarioType: 'voice-create', status: 'submitted' }) },
      }),
      localAppScenarioJobGet: async () => ({
        status: 'ok' as const,
        value: {
          job: scenarioJobProjection({ scenarioType: 'voice-create', status: 'completed' }),
          voiceCreate: {
            asset,
            voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
          },
        },
      }),
      localAppVoiceAssetsList: async () => ({
        status: 'ok' as const,
        value: { assets: [asset, { ...asset, voiceAssetId: 'voice-asset-2', creationSource: 'text-description' }], nextPageToken: '' },
      }),
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.scenarioJobSubmit({ spec: { type: 'voice-create' } })).resolves.toEqual({
      job: scenarioJobProjection({ scenarioType: 'voice-create', status: 'submitted' }),
    });
    await expect(host.scenarioJobGet({ jobId: 'job-1' })).resolves.toEqual({
      job: scenarioJobProjection({ scenarioType: 'voice-create', status: 'completed' }),
      asset,
      voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
    });
    await expect(host.voiceAssetsList({ pageSize: 0, pageToken: '' })).resolves.toEqual({
      assets: [asset, { ...asset, voiceAssetId: 'voice-asset-2', creationSource: 'text-description' }],
      nextPageToken: '',
    });

    const legacy = {
      ...binding([]),
      localAppScenarioJobSubmit: async () => ({
        status: 'ok' as const,
        value: {
          job: scenarioJobProjection({ scenarioType: 'voice-clone' }),
          asset: { voiceAssetId: 'voice-asset-old', workflowType: 'voice-clone', status: 'active', createdAt: null, updatedAt: null, expiresAt: null },
        },
      }),
    };
    await expect(createNimiElectronLocalAppHostForBinding(legacy).scenarioJobSubmit({ spec: {} }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });

    // Preserve observationIssue independent of voiceCreate and reject retired top-level asset/voiceReference.
    const observationIssue = { reasonCode: 'ai-provider-unavailable', observedAt: { seconds: '1791705600', nanos: 0 } };
    const withObservation = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioJobGet: async () => ({
        status: 'ok' as const,
        value: {
          job: scenarioJobProjection({ scenarioType: 'voice-create', status: 'completed' }),
          voiceCreate: {
            asset,
            voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
          },
          observationIssue,
        },
      }),
    });
    await expect(withObservation.scenarioJobGet({ jobId: 'job-1' })).resolves.toEqual({
      job: scenarioJobProjection({ scenarioType: 'voice-create', status: 'completed' }),
      asset,
      voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
      observationIssue,
    });

    const retiredFlatVoice = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioJobGet: async () => ({
        status: 'ok' as const,
        value: {
          job: scenarioJobProjection({ scenarioType: 'voice-create', status: 'completed' }),
          asset,
          voiceReference: { kind: 'voice_asset_id', voiceAssetId: asset.voiceAssetId },
        },
      }),
    });
    await expect(retiredFlatVoice.scenarioJobGet({ jobId: 'job-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });

    // Forward structured execution diagnostic from native errors and fail closed on malformed diagnostic.
    const diagnostic = {
      layer: 'dialect_surface' as const,
      dialect: 'openai.images',
      field: 'renderOptions.sampler',
      upstreamStatus: 400,
      upstreamCode: 'unsupported_parameter',
      upstreamMessage: 'sampler is unsupported on this dialect',
      retryable: false,
    };
    const withDiagnostic = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioJobSubmit: async () => ({
        status: 'error' as const,
        reasonCode: 'ai-media-option-unsupported',
        retryable: false,
        diagnostic,
      }),
    });
    await expect(withDiagnostic.scenarioJobSubmit({ spec: {} })).rejects.toMatchObject({
      reasonCode: 'ai-media-option-unsupported',
      retryable: false,
      diagnostic,
    });

    const badDiagnostic = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioJobSubmit: async () => ({
        status: 'error' as const,
        reasonCode: 'ai-media-option-unsupported',
        retryable: false,
        diagnostic: { layer: 'not-a-layer', dialect: '', field: '', upstreamCode: '', upstreamMessage: '', retryable: false },
      }),
    });
    await expect(badDiagnostic.scenarioJobSubmit({ spec: {} }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted', retryable: false });
  });

  it('accepts every legal Rust carrier Job stream projection', async () => {
    const baseJob = scenarioJobProjection({
      scenarioType: 'video-generate', status: 'submitted', progressPercent: 0,
      progressCurrentStep: 0, progressTotalSteps: 4,
    });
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
    let index = 0;
    const candidate = {
      ...binding([]),
      localAppScenarioJobStreamNext: async () => {
        const event = events[index++]!;
        return { status: 'ok' as const, value: { completed: false, event: { ...event, job: nativeJob(event.job) } } };
      },
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    for (const event of events) {
      await expect(host.scenarioJobStreamNext({ streamId: 'scenario-job-1' }))
        .resolves.toEqual({ completed: false, event });
    }
  });

  it.each(['music-generate', 'world-generate'])('accepts the protected %s Job and stream projection', async (scenarioType) => {
    const event = {
      eventType: 'running',
      sequence: '1',
      traceId: 'trace-music-1',
      timestamp: { seconds: '1786170000', nanos: 1 },
      job: scenarioJobProjection({
        scenarioType,
        status: 'running',
        progressPercent: 0,
        progressCurrentStep: 0,
        progressTotalSteps: 0,
      }),
    };
    const candidate = {
      ...binding([]),
      localAppScenarioJobSubmit: async () => ({ status: 'ok' as const, value: { job: event.job } }),
      localAppScenarioJobStreamNext: async () => ({
        status: 'ok' as const,
        value: { completed: false, event },
      }),
    };

    await expect(createNimiElectronLocalAppHostForBinding(candidate).scenarioJobSubmit({ spec: {} }))
      .resolves.toEqual({ job: event.job });
    await expect(createNimiElectronLocalAppHostForBinding(candidate)
      .scenarioJobStreamNext({ streamId: 'scenario-job-music-1' }))
      .resolves.toEqual({ completed: false, event });
  });

  it('preserves the captured configuration and missing or reported usage through native Host validation', async () => {
    for (const usage of [undefined, { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, { promptTokens: 7, completionTokens: 2, totalTokens: 9 }]) {
      const output = { type: 'text-generate', items: [{ type: 'text', text: 'Answer.' }], finishReason: 'stop', ...(usage ? { usage } : {}) };
      const event = { type: 'completed', sequence: '1', traceId: 'trace-usage', finishReason: 'stop',
        configuration: { slotId: 'main', revision: '2' }, ...(usage ? { usage } : {}) };
      const host = createNimiElectronLocalAppHostForBinding({
        ...binding([]),
        localAppScenarioExecute: async () => ({ status: 'ok' as const, value: { output, traceId: 'trace-usage' } }),
        localAppTextTurnStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event } }),
      });
      await expect(host.scenarioExecute({ spec: {} })).resolves.toEqual({ output, traceId: 'trace-usage' });
      await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Answer.' }] });
      await expect(host.textTurnStreamNext({ streamId: 'text-turn-1' })).resolves.toEqual({ completed: false, event });
    }
  });

  it('rejects invalid aggregate counts at the native Host boundary', async () => {
    for (const usage of [{ promptTokens: -1, completionTokens: 2, totalTokens: 1 }, { promptTokens: 7, completionTokens: 2, totalTokens: 0 }]) {
      const event = { type: 'completed', sequence: '1', traceId: 'trace-usage', finishReason: 'stop', usage };
      const host = createNimiElectronLocalAppHostForBinding({
        ...binding([]),
        localAppTextTurnStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event } }),
      });
      await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Answer.' }] });
      await expect(host.textTurnStreamNext({ streamId: 'text-turn-1' })).rejects.toThrow('runtime-service-untrusted');
    }
  });

  it.each([['caller-may-resubmit', true], ['outcome-uncertain', true], [['outcome-uncertain'], false]])('validates the interrupted model disposition %j', async (resubmitDisposition, accepted) => {
    const event = { type: 'failed', sequence: '1', traceId: 'trace-interrupted', reasonCode: 'ai-execution-interrupted', actionHint: 'review_result',
      interruption: { cause: 'runtime-restart', resubmitDisposition } };
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppTextTurnStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event } }),
    });
    await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Answer.' }] });
    const next = host.textTurnStreamNext({ streamId: 'text-turn-1' });
    if (accepted) {
      await expect(next).resolves.toEqual({ completed: false, event });
    } else {
      await expect(next).rejects.toThrow('runtime-service-untrusted');
    }
  });

  it('projects function-tool text output and stream items without treating business JSON as authority', async () => {
    const toolCall = { id: 'call-1', name: 'search', arguments: { token: 'business data' } };
    const output = { type: 'text-generate', items: [{ type: 'tool-call', toolCall }], finishReason: 'tool-calls' };
    const events = [
      { type: 'delta', sequence: '1', traceId: 'trace-tools', itemIndex: 0, text: 'Searching. ' },
      { type: 'tool-call', sequence: '2', traceId: 'trace-tools', itemIndex: 1, toolCall },
      { type: 'completed', sequence: '3', traceId: 'trace-tools', finishReason: 'tool-calls' },
    ];
    let index = 0;
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioExecute: async () => ({ status: 'ok' as const, value: { output, traceId: 'trace-tools' } }),
      localAppTextTurnStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event: events[index++] } }),
    });
    await expect(host.scenarioExecute({ spec: {} })).resolves.toEqual({ output, traceId: 'trace-tools' });
    await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Search.' }] });
    for (const event of events) {
      await expect(host.textTurnStreamNext({ streamId: 'text-turn-1' })).resolves.toEqual({ completed: false, event });
    }
    await host.textTurnStreamClose({ streamId: 'text-turn-1' });
  });

  it('preserves typed text interruption and rejects provider fields on tool calls', async () => {
    const event = { type: 'failed', sequence: '1', traceId: 'trace-interrupted', reasonCode: 'ai-execution-interrupted', actionHint: 'retry',
      interruption: { cause: 'runtime-restart', resubmitDisposition: 'caller-may-resubmit' } };
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppTextTurnStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event } }),
      localAppScenarioExecute: async () => ({ status: 'ok' as const, value: {
        output: { type: 'text-generate', items: [{ type: 'tool-call', toolCall: { id: 'c1', name: 'search', arguments: {}, providerMetadata: {} } }], finishReason: 'tool-calls' }, traceId: 'trace-invalid',
      } }),
    });
    await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Search.' }] });
    await expect(host.textTurnStreamNext({ streamId: 'text-turn-1' })).resolves.toEqual({ completed: false, event });
    await expect(host.scenarioExecute({ spec: {} })).rejects.toThrow();
  });

  it('carries bounded opaque continuity in ordered sync and stream outputs', async () => {
    const carrier = { kind: 'test.encrypted', version: 1, payload: [0, 255] };
    const event = { type: 'reasoning-continuity', sequence: '1', traceId: 'trace-continuity', itemIndex: 0, carrier };
    const output = { type: 'text-generate', items: [{ type: 'reasoning-continuity', carrier }, { type: 'text', text: 'Answer.' }], finishReason: 'stop' };
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppScenarioExecute: async () => ({ status: 'ok' as const, value: { output, traceId: 'trace-continuity' } }),
      localAppTextTurnStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event } }),
    });
    await expect(host.scenarioExecute({ spec: {} })).resolves.toEqual({ output, traceId: 'trace-continuity' });
    await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Answer.' }] });
    await expect(host.textTurnStreamNext({ streamId: 'text-turn-1' })).resolves.toEqual({ completed: false, event });
    output.items.pop();
    await expect(host.scenarioExecute({ spec: {} })).rejects.toThrow();
    carrier.payload.push(256);
    await host.textTurnStreamClose({ streamId: 'text-turn-1' });
    await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Answer.' }] });
    await expect(host.textTurnStreamNext({ streamId: 'text-turn-1' })).rejects.toThrow();
  });

  it('preserves sync and streamed native content when JSON representation expands', async () => {
    const payload = new TextEncoder().encode(JSON.stringify({
      type: 'reasoning', id: 'rs_budget', encrypted_content: 'A'.repeat(60 * 1024), summary: [],
    }));
    const carrier = { kind: 'openai_chatgpt_plan.responses.encrypted-reasoning', version: 1, payload: Array.from(payload) };
    const rawArguments = `{"values":[${Array(16 * 1024).fill('1e20').join(',')}]}`;
    const text = 'x'.repeat(100 * 1024);
    for (const args of [{ query: 'Nimi' }, JSON.parse(rawArguments)]) {
      const toolCall = { id: 'call-budget', name: 'search', arguments: args };
      const output = { type: 'text-generate', items: [{ type: 'reasoning-continuity', carrier }, { type: 'tool-call', toolCall }, { type: 'text', text }], finishReason: 'tool-calls' };
      const events = [
        { type: 'reasoning-continuity', sequence: '1', traceId: 'trace-budget', itemIndex: 0, carrier },
        { type: 'tool-call', sequence: '2', traceId: 'trace-budget', itemIndex: 1, toolCall },
        ...Array.from({ length: Math.ceil(text.length / (64 * 1024)) }, (_, index) => ({
          type: 'delta', sequence: String(index + 3), traceId: 'trace-budget', itemIndex: 2, text: text.slice(index * 64 * 1024, (index + 1) * 64 * 1024),
        })),
      ];
      let index = 0;
      const host = createNimiElectronLocalAppHostForBinding({
        ...binding([]),
        localAppScenarioExecute: async () => ({ status: 'ok' as const, value: { output, traceId: 'trace-budget' } }),
        localAppTextTurnStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event: events[index++] } }),
      });
      await expect(host.scenarioExecute({ spec: {} })).resolves.toEqual({ output, traceId: 'trace-budget' });
      await host.textTurnSubscribe({ messages: [{ role: 'user', text: 'Answer.' }] });
      for (let offset = 0; offset < events.length; offset++) {
        await expect(host.textTurnStreamNext({ streamId: 'text-turn-1' })).resolves.toEqual({ completed: false, event: events[offset] });
      }
      await host.textTurnStreamClose({ streamId: 'text-turn-1' });
    }
  });

  it('resolves only independently admitted fixed native binding package identities', () => {
    expect(resolveNimiElectronProtectedLocalBindingPackage('win32', 'x64')).toBe(
      '@nimiplatform/kit-protected-local-win32-x64',
    );
    expect(resolveNimiElectronProtectedLocalBindingPackage('darwin', 'arm64')).toBe(
      '@nimiplatform/kit-protected-local-darwin-arm64',
    );
    for (const [platform, architecture] of [['win32', 'arm64'], ['darwin', 'x64'], ['linux', 'x64']]) {
      expect(() => resolveNimiElectronProtectedLocalBindingPackage(platform, architecture)).toThrow(
        expect.objectContaining({ reasonCode: 'protected-carrier-required', retryable: false }),
      );
    }
  });
});

function statusProjection() {
  return {
    state: 'ready', reasonCode: 'action-executed', retryable: false,
    features: { modelSettings: true, localAgents: false, agentManagement: false },
    currentUser: {
      state: 'ready',
      value: { handle: 'tester', displayName: 'Tester', avatarUrl: null },
      reasonCode: 'action-executed', retryable: false,
    },
  };
}

// Native Scenario outcomes carry media bytes as standard base64; the Host
// projects them as exact byte views.
function nativeJob<T>(job: T): T {
  const record = job as Record<string, unknown>;
  if (!Array.isArray(record.artifacts)) return job;
  return { ...record, artifacts: record.artifacts.map((artifact: Record<string, unknown>) => ({
    ...artifact, bytes: Buffer.from(artifact.bytes as Uint8Array).toString('base64'),
  })) } as T;
}

function scenarioJobProjection(overrides: Record<string, unknown> = {}) {
  return {
    jobId: 'job-1', scenarioType: 'image-generate', status: 'running',
    progressPercent: 20, progressCurrentStep: 1, progressTotalSteps: 5,
    reasonCode: 'unspecified', reasonDetail: '', artifacts: [], traceId: 'trace-1',
    createdAt: null, updatedAt: null,
    ...overrides,
  };
}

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

function binding(calls: Array<{ method: string; input?: unknown }>) {
  const record = (method: string, value: unknown) => async (input?: unknown) => {
    calls.push({ method, ...(input === undefined ? {} : { input }) });
    return { status: 'ok' as const, value };
  };
  return {
    localAppSessionStatus: record('localAppSessionStatus', statusProjection()),
    localAppSessionRenew: record('localAppSessionRenew', statusProjection()),
    localAppSessionRebind: record('localAppSessionRebind', statusProjection()),
    localAppObserveSessionEnd: () => ({ wait: () => new Promise<never>(() => {}), close() {} }),
    localAppAIConfigGet: record('localAppAIConfigGet', {
      config: { owner: { owner: { oneofKind: 'app', app: { appId: 'app.example' } } }, capabilities: [] },
      revision: '0', effectiveSelections: [],
    }),
    localAppAIConfigOverwrite: record('localAppAIConfigOverwrite', {}),
    localAppAIConfigLocalOptions: record('localAppAIConfigLocalOptions', {}),
    localAppAiConfigSeedFromAccountDefault: record('localAppAiConfigSeedFromAccountDefault', { seededSlots: ['default'], missingSlots: [] }),
    localAppAiConfigDeleteSlot: record('localAppAiConfigDeleteSlot', { outcome: 'deleted', revision: '1' }),
    localAppTextTurnSubscribe: record('localAppTextTurnSubscribe', { streamId: 'text-turn-1' }),
    localAppTextTurnStreamNext: record('localAppTextTurnStreamNext', { completed: true }),
    localAppTextTurnStreamClose: record('localAppTextTurnStreamClose', { closed: true }),
    localAppScenarioExecute: record('localAppScenarioExecute', {
      output: { type: 'text-embed', vectors: [[0.1, 0.2]], spaceId: 'space-test-1' }, traceId: 'trace-1',
    }),
    localAppScenarioExecuteCancel: record('localAppScenarioExecuteCancel', { canceled: true }),
    localAppScenarioExecuteRelease: record('localAppScenarioExecuteRelease', { released: true }),
    localAppScenarioJobSubmit: record('localAppScenarioJobSubmit', { job: scenarioJobProjection() }),
    localAppScenarioJobGet: record('localAppScenarioJobGet', { job: scenarioJobProjection() }),
    localAppScenarioJobSubscribe: record('localAppScenarioJobSubscribe', { streamId: 'scenario-job-1' }),
    localAppScenarioJobStreamNext: record('localAppScenarioJobStreamNext', { completed: true }),
    localAppScenarioJobStreamClose: record('localAppScenarioJobStreamClose', { closed: true }),
    localAppScenarioJobCancel: record('localAppScenarioJobCancel', { job: scenarioJobProjection() }),
    localAppArtifactRead: record('localAppArtifactRead', { bytes: 'AQI=', mimeType: 'image/png', sizeBytes: 2 }),
    localAppArtifactUpload: record('localAppArtifactUpload', { artifactId: 'artifact-upload-1', sizeBytes: 2, mimeType: 'image/png' }),
    localAppVoiceAssetsList: record('localAppVoiceAssetsList', { assets: [], nextPageToken: '' }),
    localAppVoiceAssetsDelete: record('localAppVoiceAssetsDelete', { deleted: true }),
    localAppRealmWorldCoreList: record('localAppRealmWorldCoreList', [{ id: 'world-1', visibility: 'private', canEdit: true }]),
    localAppRealmWorldCoreCreate: record('localAppRealmWorldCoreCreate', { id: 'world-2', visibility: 'private', canEdit: true }),
    localAppRealmWorldCreationEligibilityGet: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldCoreGet: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldCoreReplace: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldCharacterList: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldCharacterGet: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldCharacterCreate: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldCharacterReplace: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldEntityList: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldEntityGet: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldEntityCreate: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldRelationshipList: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmWorldRelationshipGet: async () => ({ status: 'error' as const, reasonCode: 'not-found', retryable: false }),
    localAppRealmPersonaCharacterListOwned: record('localAppRealmPersonaCharacterListOwned', [personaProjection()]),
    localAppRealmPersonaCharacterGetOwned: record('localAppRealmPersonaCharacterGetOwned', personaProjection()),
    localAppRealmPersonaCharacterCreate: record('localAppRealmPersonaCharacterCreate', personaProjection()),
    localAppRealmPersonaCharacterReplace: record('localAppRealmPersonaCharacterReplace', personaProjection()),
    localAppRealmPersonaCharacterDelete: record('localAppRealmPersonaCharacterDelete', { personaCharacterId: 'persona-1', deleted: true }),
    localAppRealmChatList: record('localAppRealmChatList', { items: [], nextCursor: null }),
    localAppRealmRealtimeOpen: record('localAppRealmRealtimeOpen', {}),
    localAppRealmRealtimeSubscribe: record('localAppRealmRealtimeSubscribe', { streamId: 'realm-realtime-1' }),
    localAppRealmRealtimeAck: record('localAppRealmRealtimeAck', {}),
    localAppRealmRealtimeSubscriptionClose: record('localAppRealmRealtimeSubscriptionClose', {}),
    localAppRealmRealtimeChannelClose: record('localAppRealmRealtimeChannelClose', {}),
    localAppAgentIntroductionGet: record('localAppAgentIntroductionGet', {worldName:null,era:null,role:null,greeting:null,referenceImageUrl:null,voiceSampleUrl:null,voicePreviewUrl:null,voiceSampleContentHash:null,voiceSampleMimeType:null,voiceSampleDurationSeconds:null,questionTopics:[]}),
    localAppCharacterSourceList: record('localAppCharacterSourceList', { items: [], nextCursor: '' }),
    localAppCharacterSourceConnect: record('localAppCharacterSourceConnect', {}),
    localAppPersonaMediaStore: record('localAppPersonaMediaStore', {}),
    localAppPersonaMediaInspect: record('localAppPersonaMediaInspect', {}),
    localAppPersonaReadiness: record('localAppPersonaReadiness', {}),
    localAppAgentReferenceList: record('localAppAgentReferenceList', [{
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      activityAgentRef: 'agr_test', agentBinding: 'agent_binding_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', displayName: 'Agent One',
      avatarUrl: null,
    }]),
    localAppSharedAgentAIConfigGet: record('localAppSharedAgentAIConfigGet', {
      config: { owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } }, capabilities: [] },
      revision: '0', effectiveSelections: [],
    }),
    localAppSharedAgentAIConfigOverwrite: record('localAppSharedAgentAIConfigOverwrite', {
      outcome: 'committed',
      config: { owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } }, capabilities: [] },
      revision: '1', effectiveSelections: [], reasonCode: 'REASON_CODE_UNSPECIFIED',
    }),
    localAppSharedAgentAIConfigLocalOptions: record('localAppSharedAgentAIConfigLocalOptions', {
      kind: 'local-loadouts', options: [], truncated: false,
    }),
    localAppAgentManagerSnapshot: record('localAppAgentManagerSnapshot', { life: {revision:'1',current:null,recent:[],future:[],nextCheckAt:null,waitReason:''},
      lifecycleStatus: 'active', executionState: 'idle', statusText: '', currentEmotion: '',
      source: null, context: null, actionAvailability: managerActionAvailability(),
    }),
    localAppAgentLifeSpaceSnapshot: record('localAppAgentLifeSpaceSnapshot', {}),
    localAppAgentLifeSpaceUpdate: record('localAppAgentLifeSpaceUpdate', {}),
    localAppAgentAutonomySnapshot: record('localAppAgentAutonomySnapshot', {
      enabled: false, config: null, usedTokensInWindow: 0, budgetExhausted: false,
      autonomyRevision: '1',
    }),
    localAppConversationFollowUpCancel: record('localAppConversationFollowUpCancel', {}),
    localAppAgentUpdateConversationContext: record('localAppAgentUpdateConversationContext', {
      conversationAnchorId: 'anchor-1', contextRevision: '2', firstTurnSequence: '1', omitSupplementalContext: true,
      committedTurnCount: '8', suggestedFirstTurnSequence: null, busy: false, canUpdate: true,
    }),
    localAppAgentUpdateAutonomy: record('localAppAgentUpdateAutonomy', {
      enabled: true, config: null, usedTokensInWindow: 0, budgetExhausted: false,
      autonomyRevision: '2',
    }),
    localAppAgentPresentationSnapshot: record('localAppAgentPresentationSnapshot', {
      profile: null, previousProfile: null, defaultVoiceReference: '', avatarAutoplay: false, presentationRevision: '1',
    }),
    localAppAgentPresentationReadAsset: record('localAppAgentPresentationReadAsset', {
      assetRef: 'vrm_0123456789ab', role: 'avatar', contentFormat: 'vrm',
      fileName: 'avatar.vrm', mediaType: 'model/gltf-binary', content: 'AQID', sha256: 'a'.repeat(64),
    }),
    localAppAgentCommitPresentation: record('localAppAgentCommitPresentation', {
      profile: null,
      previousProfile: {
        contentFormat: 'image', motionAssetRef: '', workRevision: '1', avatarAssetRef: 'asset://previous', expressionProfileRef: '',
        idlePreset: '', interactionPolicyRef: '', defaultVoiceReference: '',
        avatarAutoplay: false, backgroundAssetRef: '', revision: '1',
      },
      defaultVoiceReference: '',
      presentationRevision: '2',
    }),
    localAppAgentMemoryInspect: record('localAppAgentMemoryInspect', {
      outcome: 'ready', enabled: true, adoptionRequired: false, items: [],
      currentCount: 0, supersededCount: 0, forgottenCount: 0, nextPageToken: null,
    }),
    localAppAgentMemoryCorrect: record('localAppAgentMemoryCorrect', {
      outcome: 'committed', affectedMemoryIds: [], projection: null,
    }),
    localAppAgentMemoryForget: record('localAppAgentMemoryForget', {
      outcome: 'forgotten', affectedMemoryIds: [], projection: null,
    }),
    localAppAgentMemorySwitch: record('localAppAgentMemorySwitch', {
      outcome: 'committed', affectedMemoryIds: [], projection: null,
    }),
    localAppAgentMemoryDelete: record('localAppAgentMemoryDelete', {
      outcome: 'deleted', affectedMemoryIds: [], projection: null,
    }),
    localAppAgentSessionUnary: async () => ({ status: 'ok' as const, value: Buffer.alloc(0) }),
    localAppAgentSessionStreamOpen: record('localAppAgentSessionStreamOpen', { streamId: 'agent-session-1' }),
    localAppAgentSessionStreamNext: async () => ({ status: 'ok' as const, value: null, completed: true }),
    localAppAgentSessionStreamClose: record('localAppAgentSessionStreamClose', { closed: true }),
    localAppStorageReadJson: record('localAppStorageReadJson', { value: { version: 1 }, sizeBytes: 13 }),
    localAppStorageWriteJson: record('localAppStorageWriteJson', { value: { version: 2 }, sizeBytes: 13 }),
    localAppStorageRemoveJson: record('localAppStorageRemoveJson', { removed: false }),
    localAppAssetStat: record('localAppAssetStat', assetProjection()),
    localAppAssetList: record('localAppAssetList', { assets: [assetProjection()], nextCursor: '' }),
    localAppAssetWriteOpen: record('localAppAssetWriteOpen', { streamId: 'asset-write-1' }),
    localAppAssetWriteChunk: record('localAppAssetWriteChunk', { accepted: true }),
    localAppAssetWriteCommit: record('localAppAssetWriteCommit', assetProjection()),
    localAppAssetWriteAbort: record('localAppAssetWriteAbort', { closed: true }),
    localAppAssetReadOpen: record('localAppAssetReadOpen', {
      streamId: 'asset-read-1', asset: assetProjection(), range: { offset: 0, length: 3, totalSize: 3 },
    }),
    localAppAssetReadNext: async () => ({ status: 'ok' as const, value: null, completed: true }),
    localAppAssetReadClose: record('localAppAssetReadClose', { closed: true }),
    localAppAssetRemove: record('localAppAssetRemove', { removed: true }),
    localAppAssetMove: record('localAppAssetMove', assetProjection()),
    localAppAssetReveal: record('localAppAssetReveal', { revealed: true }),
    localAppAssetAdopt: record('localAppAssetAdopt', assetProjection()),
    localAppAgentWorkReferenceList: record('localAppAgentWorkReferenceList', {}),
    localAppAgentWorkStart: record('localAppAgentWorkStart', {}),
    localAppAgentWorkGet: record('localAppAgentWorkGet', {}),
    localAppAgentWorkStatus: record('localAppAgentWorkStatus', {}),
    localAppAgentWorkToolCallsList: record('localAppAgentWorkToolCallsList', {}),
    localAppAgentWorkToolResultSubmit: record('localAppAgentWorkToolResultSubmit', {}),
    localAppAgentWorkCancel: record('localAppAgentWorkCancel', {}),
    localAppAgentWorkSubscribe: record('localAppAgentWorkSubscribe', {}),
    localAppIntegrationListCatalog: record('localAppIntegrationListCatalog', {}),
    localAppIntegrationListConnections: record('localAppIntegrationListConnections', {}),
    localAppIntegrationInvoke: record('localAppIntegrationInvoke', {}),
    localAppIntegrationGetCall: record('localAppIntegrationGetCall', {}),
    localAppIntegrationListCalls: record('localAppIntegrationListCalls', {}),
    localAppIntegrationCancelCall: record('localAppIntegrationCancelCall', {}),
    localAppIntegrationRegisterProvider: record('localAppIntegrationRegisterProvider', {}),
    localAppIntegrationUnregisterProvider: record('localAppIntegrationUnregisterProvider', {}),
    localAppIntegrationPollProvider: record('localAppIntegrationPollProvider', {}),
    localAppIntegrationCompleteProvider: record('localAppIntegrationCompleteProvider', {}),
    localAppIntegrationGetManagement: record('localAppIntegrationGetManagement', {}),
    localAppIntegrationPutConnection: record('localAppIntegrationPutConnection', {}),
    localAppIntegrationRemoveConnection: record('localAppIntegrationRemoveConnection', {}),
    localAppIntegrationSetPermission: record('localAppIntegrationSetPermission', {}),
    localAppIntegrationStartConnectionSetup: record('localAppIntegrationStartConnectionSetup', {}),
    localAppIntegrationGetConnectionSetup: record('localAppIntegrationGetConnectionSetup', {}),
    localAppIntegrationSubmitConnectionSetup: record('localAppIntegrationSubmitConnectionSetup', {}),
    localAppIntegrationCancelConnectionSetup: record('localAppIntegrationCancelConnectionSetup', {}),
    localAppConversationOpen: record('localAppConversationOpen', { conversationAnchorId: 'anchor-1', activeTurnId: null }),
    localAppConversationSendTurn: record('localAppConversationSendTurn', { turnId: 'turn-1' }),
    localAppConversationMessageRead: record('localAppConversationMessageRead', {}),
    localAppConversationToolCallsList: record('localAppConversationToolCallsList', { calls: [] }),
    localAppConversationToolResultSubmit: record('localAppConversationToolResultSubmit', { callId: 'call-1' }),
    localAppConversationAttachmentUpload: record('localAppConversationAttachmentUpload', {
      artifactId: 'artifact-1', expiresAt: '2026-08-23T09:00:00Z',
    }),
    localAppConversationArtifactRead: record('localAppConversationArtifactRead', {
      artifactId: 'artifact-1', bytes: 'AQID', mimeType: 'image/png', byteLength: 3,
    }),
    localAppConversationVoiceTranscribe: record('localAppConversationVoiceTranscribe', {
      text: 'transcribed intent',
    }),
    localAppConversationVoiceTranscribeCancel: record('localAppConversationVoiceTranscribeCancel', {
      canceled: true,
    }),
    localAppConversationVoiceRender: record('localAppConversationVoiceRender', {
      voice: {
        voiceId: 'voice-1', turnId: 'turn-1', messageId: 'message-1', state: 'ready',
        artifactId: 'artifact-voice-1', reasonCode: null, message: null,
      },
    }),
    localAppConversationInterruptTurn: record('localAppConversationInterruptTurn', { turnId: 'turn-1' }),
    localAppConversationSubscribe: record('localAppConversationSubscribe', { streamId: 'conversation-1' }),
    localAppConversationStreamNext: record('localAppConversationStreamNext', { completed: true }),
    localAppConversationStreamClose: record('localAppConversationStreamClose', { closed: true }),
    localAppConversationSnapshot: record('localAppConversationSnapshot', {
      conversationAnchorId: 'anchor-1', activeTurnId: null, messages: [], truncatedBefore: false,
    }),
    localAppDisplayRequest: record('localAppDisplayRequest', { state: 'pending', requestId: 'dpr_' + 'D'.repeat(32), needsLaunch: true }),
    localAppDisplayReceive: record('localAppDisplayReceive', { state: 'active', data: '+/8=', signals: null }),
    localAppEmbodimentSnapshot: record('localAppEmbodimentSnapshot', {
      sequence: '1', observedAt: { seconds: '1', nanos: 0 }, provenance: 'runtime_agent_owner',
      activity: null, emotion: null, posture: null, voiceTiming: null,
    }),
    localAppEmbodimentSubscribe: record('localAppEmbodimentSubscribe', { streamId: 'embodiment-1' }),
    localAppActivityPut: record('localAppActivityPut', { record: {}, changed: true }),
    localAppActivityList: record('localAppActivityList', { records: [], nextPageToken: null, baselineChangeSeq: '0' }),
    localAppActivitySubscribe: record('localAppActivitySubscribe', { streamId: 'activity-1' }),
    localAppActivityMarkRead: record('localAppActivityMarkRead', {}),
    localAppActivityOpen: record('localAppActivityOpen', { streamId: 'activity-open-1' }),
    localAppActivityOpenRequestsSubscribe: record('localAppActivityOpenRequestsSubscribe', { streamId: 'activity-open-requests-1' }),
    localAppActivityOpenRequestComplete: record('localAppActivityOpenRequestComplete', { accepted: true }),
    localAppAiRealtimeOpen: record('localAppAiRealtimeOpen', {}),
    localAppVisualSessionWaitForEnd: record('localAppVisualSessionWaitForEnd', {}),
    localAppArtifactStreamOpen: record('localAppArtifactStreamOpen', {}),
    localAppVisualSessionOpen: record('localAppVisualSessionOpen', {}),
    localAppVisualSessionAppend: record('localAppVisualSessionAppend', {}),
    localAppVisualSessionInterrupt: record('localAppVisualSessionInterrupt', {}),
    localAppVisualSessionClose: record('localAppVisualSessionClose', {}),
    localAppVideoSessionOpen: record('localAppVideoSessionOpen', {}),
    localAppVideoSessionSubmit: record('localAppVideoSessionSubmit', {}),
    localAppVideoSessionRead: record('localAppVideoSessionRead', {}),
    localAppVideoSessionClose: record('localAppVideoSessionClose', {}),
    localAppAiRealtimeAppendInput: record('localAppAiRealtimeAppendInput', {}),
    localAppAiRealtimeSubmitOwnerControl: record('localAppAiRealtimeSubmitOwnerControl', {}),
    localAppAiRealtimeSubscribe: record('localAppAiRealtimeSubscribe', { streamId: 'ai-realtime-1' }),
    localAppAiRealtimeInterruptOutput: record('localAppAiRealtimeInterruptOutput', {}),
    localAppAiRealtimeClose: record('localAppAiRealtimeClose', {}),
    localAppAgentRealtimeOpen: record('localAppAgentRealtimeOpen', {}),
    localAppAgentRealtimeAppendInput: record('localAppAgentRealtimeAppendInput', {}),
    localAppAgentRealtimeSubscribe: record('localAppAgentRealtimeSubscribe', { streamId: 'agent-realtime-1' }),
    localAppAgentRealtimeStatus: record('localAppAgentRealtimeStatus', {}),
    localAppAgentRealtimeInterruptOutput: record('localAppAgentRealtimeInterruptOutput', {}),
    localAppAgentRealtimeClose: record('localAppAgentRealtimeClose', {}),
    localAppRealtimeStreamNext: record('localAppRealtimeStreamNext', { completed: true }),
    localAppRealtimeStreamClose: record('localAppRealtimeStreamClose', { closed: true }),
  };
}

function personaProjection() {
  return {
    id: 'persona-1', worldId: 'world-1', schemaVersion: 'realm.persona-character-core/v1',
    contentHash: 'a'.repeat(64), contentRevision: 1, sourceHash: 'b'.repeat(64), visibility: 'private',
    origin: { kind: 'manual' },
    lorebookDeclaration: personaLorebookDeclaration(),
    profile: {
      ...personaProfileInput(),
      profileHash: 'c'.repeat(64),
      profileCoverage: {
        manifestSchemaVersion: 'realm.character-profile-coverage/v1',
        requiredSections: [], optionalSections: [], requiredRefs: [], optionalRefs: [], diagnostics: [],
        aggregateStatus: 'complete', profileCoverageHash: 'd'.repeat(64),
      },
    },
    validity: { status: 'valid', issues: [] },
    materializationReadiness: { status: 'ready', blockers: [] },
    createdAt: '2026-08-21T00:00:00.000Z', updatedAt: '2026-08-21T00:00:00.000Z',
  };
}

function personaLorebookDeclaration() {
  return {
    identity: 'Owner PersonaCharacter acceptance',
    behavior: ['Stay practical.'],
    speaking: ['Speak clearly.'],
    immutableBoundaries: ['Do not invent source facts.'],
    relationshipPostures: [],
  };
}

function personaProfileInput() {
  return {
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
}

function assetProjection() {
  return {
    relativePath: 'media/example.png', mediaType: 'image/png', sizeBytes: 3,
    sha256: `sha256:${'a'.repeat(64)}`, createdAt: '2026-08-09T00:00:00Z', updatedAt: '2026-08-09T00:00:00Z',
  };
}

describe('Electron synchronous Scenario call control', () => {
  const decideSpec = {
    type: 'text-decide',
    state: { json: '{"board":["x",null],"turn":2}' },
    questions: [
      { id: 'move', instructions: { text: 'Choose a move.' }, kind: 'choice', candidates: [{ id: 'left' }, { id: 'right', description: { text: 'Toward the center' } }] },
      { id: 'resign', instructions: { text: 'Resign?' }, kind: 'boolean' },
    ],
  };
  const decision = {
    output: { type: 'text-decide', answers: [
      { questionId: 'move', kind: 'choice', selectedCandidateId: 'right',
        probabilities: [{ candidateId: 'left', probability: 0.4 }, { candidateId: 'right', probability: 0.6 }] },
      { questionId: 'resign', kind: 'boolean', trueProbability: 0.1 },
    ] },
    traceId: 'trace-decide',
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('generates the native call identity, carries the deadline and releases the call', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    const candidate = binding(calls);
    candidate.localAppScenarioExecute = async (input?: unknown) => {
      calls.push({ method: 'localAppScenarioExecute', input });
      return { status: 'ok' as const, value: decision };
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    await expect(host.scenarioExecute({ spec: decideSpec, timeoutMs: 3_000 })).resolves.toEqual(decision);
    await settle();
    const execute = calls.find(({ method }) => method === 'localAppScenarioExecute');
    const requestId = (execute?.input as { requestId?: string } | undefined)?.requestId;
    expect(execute?.input).toEqual({ spec: decideSpec, requestId: expect.stringMatching(/^local-app-scenario-execute-/u), timeoutMs: 3_000 });
    expect(calls.filter(({ method }) => method.startsWith('localAppScenarioExecute'))).toEqual([
      execute,
      { method: 'localAppScenarioExecuteRelease', input: { requestId } },
    ]);
    await expect(host.scenarioExecute({ spec: decideSpec, requestId: 'renderer-chosen' })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(host.scenarioExecute({ spec: { ...decideSpec, state: { json: '{"board": []}' } } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(host.scenarioExecute({ spec: decideSpec, timeoutMs: 120_001 })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('cancels the pending native call on abort and never projects its late result', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    let finish: ((value: unknown) => void) | undefined;
    const candidate = binding(calls);
    candidate.localAppScenarioExecute = (input?: unknown) => {
      calls.push({ method: 'localAppScenarioExecute', input });
      return new Promise((resolve) => { finish = resolve; }) as never;
    };
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    const controller = new AbortController();
    const pending = host.scenarioExecute({ spec: decideSpec }, { signal: controller.signal });
    await settle();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ reasonCode: 'canceled', retryable: false });
    const requestId = (calls[0]?.input as { requestId: string }).requestId;
    expect(calls.map(({ method }) => method)).toEqual(['localAppScenarioExecute', 'localAppScenarioExecuteCancel']);
    expect(calls[1]).toEqual({ method: 'localAppScenarioExecuteCancel', input: { requestId } });
    finish?.({ status: 'ok', value: decision });
    await settle();
    expect(calls.at(-1)).toEqual({ method: 'localAppScenarioExecuteRelease', input: { requestId } });

    const preAborted = new AbortController();
    preAborted.abort();
    const before = calls.length;
    await expect(host.scenarioExecute({ spec: decideSpec }, { signal: preAborted.signal })).rejects.toMatchObject({ reasonCode: 'canceled' });
    expect(calls).toHaveLength(before);
  });

  it('keeps the protected session on a caller deadline and admits the input-limit reason', async () => {
    let invalidated = 0;
    const candidate = binding([]);
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { invalidated += 1; });
    for (const reasonCode of ['timeout', 'ai-input-limit-exceeded', 'ai-output-invalid']) {
      candidate.localAppScenarioExecute = async () => ({ status: 'error', reasonCode, retryable: reasonCode === 'timeout' }) as never;
      await expect(host.scenarioExecute({ spec: decideSpec, timeoutMs: 50 })).rejects.toMatchObject({ reasonCode });
    }
    expect(invalidated).toBe(0);
    candidate.localAppScenarioExecute = async () => ({ status: 'ok', value: decision }) as never;
    await expect(host.scenarioExecute({ spec: decideSpec })).resolves.toEqual(decision);
  });

  it('cancels every outstanding call with the typed reason when the protected session is invalidated', async () => {
    const calls: Array<{ method: string; input?: unknown }> = [];
    let invalidated = 0;
    const candidate = binding(calls);
    candidate.localAppScenarioExecute = (input?: unknown) => {
      calls.push({ method: 'localAppScenarioExecute', input });
      return new Promise(() => undefined) as never;
    };
    candidate.localAppStorageReadJson = async () => ({ status: 'error', reasonCode: 'account-changed', retryable: false }) as never;
    const host = createNimiElectronLocalAppHostForBinding(candidate, () => { invalidated += 1; });
    const first = host.scenarioExecute({ spec: decideSpec });
    const second = host.scenarioExecute({ spec: { type: 'text-embed', inputs: ['hello'] } });
    const firstRejected = expect(first).rejects.toMatchObject({ reasonCode: 'account-changed', retryable: false });
    const secondRejected = expect(second).rejects.toMatchObject({ reasonCode: 'account-changed', retryable: false });
    await settle();
    await expect(host.storageReadJson({ relativePath: 'config.json' })).rejects.toBeDefined();
    await Promise.all([firstRejected, secondRejected]);
    expect(invalidated).toBe(1);
    expect(calls.filter(({ method }) => method === 'localAppScenarioExecuteCancel')).toHaveLength(2);
    expect(calls.filter(({ method }) => method === 'localAppSessionRebind')).toHaveLength(0, 'unconfirmed native cancellation must block rebind');
  });

  it('rejects a native decision that does not answer the submitted questions exactly', async () => {
    const candidate = binding([]);
    const host = createNimiElectronLocalAppHostForBinding(candidate);
    const answers = decision.output.answers;
    for (const output of [
      { type: 'text-decide', answers: [answers[1], answers[0]] },
      { type: 'text-decide', answers: [answers[0]] },
      { type: 'text-decide', answers: [answers[0], { ...answers[1], trueProbability: 2 }] },
      { type: 'text-decide', answers: [answers[0], { ...answers[1], confidence: 0.5 }] },
      { type: 'text-embed', vectors: [[1]], spaceId: 'space-1' },
    ]) {
      candidate.localAppScenarioExecute = async () => ({ status: 'ok', value: { output, traceId: 'trace' } }) as never;
      await expect(host.scenarioExecute({ spec: decideSpec })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    }
    candidate.localAppScenarioExecute = async () => ({ status: 'ok', value: decision }) as never;
    await expect(host.scenarioExecute({ spec: { type: 'text-embed', inputs: ['x'] } })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });
});

describe('Electron App activity carrier', () => {
  const OPEN_REQUEST_ID = `aor_${'a'.repeat(32)}`;
  const ACTIVITY_ID = `act_${'0'.repeat(26)}`;
  const partnerConversation = {
    conversationAnchorId: 'anchor-1', messageId: 'message-1', text: '保留为草稿', showResourcePack: false,
  };

  function openBinding(events: unknown[], closed: string[]) {
    return {
      ...binding([]),
      localAppActivityOpen: async () => ({ status: 'ok' as const, value: { streamId: 'open-1' } }),
      // A Runtime open stream with no further event keeps waiting.
      localAppRealtimeStreamNext: async () => (events.length > 0
        ? { status: 'ok' as const, value: events.shift() }
        : new Promise<never>(() => undefined)),
      localAppRealtimeStreamClose: async (input: { streamId: string }) => {
        closed.push(input.streamId);
        return { status: 'ok' as const, value: { closed: true } };
      },
    };
  }

  it('asks Desktop to launch the source and reports only the Runtime confirmation', async () => {
    const launches: string[] = [];
    const closed: string[] = [];
    const host = createNimiElectronLocalAppHostForBinding(openBinding([
      { completed: false, event: { openRequestId: OPEN_REQUEST_ID } },
      { completed: false, event: { result: { outcome: 'opened', reason: 'opened' } } },
    ], closed) as never, () => undefined, async (id) => {
      launches.push(id);
      return { status: 'requested' };
    });
    await expect(host.activityOpen({ activityId: ACTIVITY_ID })).resolves.toEqual({ outcome: 'opened', reason: 'opened' });
    expect(launches).toEqual([OPEN_REQUEST_ID]);
    expect(closed).toEqual(['open-1']);
  });

  it('observes Runtime confirmation and timeout while a cold Desktop launch is pending', async () => {
    for (const result of [{ outcome: 'opened', reason: 'opened' }, { outcome: 'failed', reason: 'source-not-ready' }]) {
      const closed: string[] = [];
      const host = createNimiElectronLocalAppHostForBinding(openBinding([
        { completed: false, event: { openRequestId: OPEN_REQUEST_ID } },
        { completed: false, event: { result } },
      ], closed) as never, () => undefined, () => new Promise(() => undefined));
      await expect(host.activityOpen({ activityId: ACTIVITY_ID })).resolves.toEqual(result);
      expect(closed).toEqual(['open-1']);
    }
  });

  it('never reports opened from a failed launch and releases the Runtime request after the grace', async () => {
    vi.useFakeTimers();
    try {
      const closed: string[] = [];
      const host = createNimiElectronLocalAppHostForBinding(openBinding([
        { completed: false, event: { openRequestId: OPEN_REQUEST_ID } },
      ], closed) as never, () => undefined, async () => ({ status: 'unavailable', reason: 'host-unavailable' }));
      const opening = host.activityOpen({ activityId: ACTIVITY_ID });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(opening).resolves.toEqual({ outcome: 'unavailable', reason: 'host-unavailable' });
      expect(closed).toEqual(['open-1']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a running source confirmation even when the Desktop launch failed', async () => {
    const closed: string[] = [];
    const host = createNimiElectronLocalAppHostForBinding(openBinding([
      { completed: false, event: { openRequestId: OPEN_REQUEST_ID } },
      { completed: false, event: { result: { outcome: 'opened', reason: 'opened' } } },
    ], closed) as never, () => undefined, async () => ({ status: 'failed', reason: 'launch-failed' }));
    await expect(host.activityOpen({ activityId: ACTIVITY_ID })).resolves.toEqual({ outcome: 'opened', reason: 'opened' });
    expect(closed).toEqual(['open-1']);
  });

  it('treats an ended open stream as not ready and rejects foreign event shapes', async () => {
    const closed: string[] = [];
    const ended = createNimiElectronLocalAppHostForBinding(openBinding([{ completed: true }], closed) as never);
    await expect(ended.activityOpen({ activityId: ACTIVITY_ID })).resolves.toEqual({ outcome: 'failed', reason: 'source-not-ready' });
    const foreign = createNimiElectronLocalAppHostForBinding(openBinding([
      { completed: false, event: { openRequestId: OPEN_REQUEST_ID, sessionId: 'leak' } },
    ], closed) as never, () => undefined, async () => ({ status: 'requested' }));
    await expect(foreign.activityOpen({ activityId: ACTIVITY_ID })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
  });

  it('delivers partner and activity opens to the SDK through the standard renderer and confirms each decision', async () => {
    const activity = { activityId: ACTIVITY_ID, objectRef: 'draft:1', type: 'com.example.studio.review-requested.v1' };
    const events = [
      { deliveryId: 'aod_1', partnerConversation },
      { deliveryId: 'aod_2', ...activity },
    ];
    const complete = vi.fn(async () => ({ status: 'ok' as const, value: { accepted: true } }));
    const localAppHost = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppRealtimeStreamNext: async () => ({
        status: 'ok' as const,
        value: events.length ? { completed: false, event: events.shift() } : { completed: true },
      }),
      localAppActivityOpenRequestComplete: complete,
    });
    const ipcMain = new FakeIpcMain();
    const { event } = createInvokeEvent();
    const bridge = registerNimiElectronRuntimeBridge({
      appId: 'example.receiver', runtimeEndpoint: '127.0.0.1:46371', allowedOrigins: ['http://localhost:1430'], ipcMain,
      createGrpcClient: async () => { throw new Error('ordinary gRPC is not used'); },
      standardShellHost: { capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID, localAppHost },
    });
    vi.stubGlobal('__NIMI_ELECTRON_TEST__', {
      invoke: (command: string, payload: unknown) => invokeBridge(ipcMain, event, { command, payload }),
      listen: () => () => {},
    });
    const client = createNimiClient({ localApp: { standardShell: createNimiLocalAppStandardShellSurface() } });
    const handled: unknown[] = [];
    const registration = client.activity.onOpenRequest(async request => {
      handled.push(request);
      return request.partnerConversation ? 'opened' : 'object-unavailable';
    });
    try {
      await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
      expect(handled).toEqual([{ type: 'partner-conversation', partnerConversation }, activity]);
      expect(complete).toHaveBeenNthCalledWith(1, { deliveryId: 'aod_1', completion: 'opened' });
      expect(complete).toHaveBeenNthCalledWith(2, { deliveryId: 'aod_2', completion: 'object-unavailable' });
    } finally {
      await registration.stop();
      vi.unstubAllGlobals();
      bridge.unregister();
    }
  });

  it.each([
    ['activitySubscribe', { deliveryId: 'aod_1', partnerConversation }],
    ['activityOpenRequestsSubscribe', { changeSeq: '1', kind: 'removed', activityId: ACTIVITY_ID }],
    ['activityOpenRequestsSubscribe', { openRequestId: OPEN_REQUEST_ID }],
    ['activityOpenRequestsSubscribe', { deliveryId: 'aod_1', partnerConversation, activityId: ACTIVITY_ID }],
    ['activityOpenRequestsSubscribe', { deliveryId: 'aod_1', partnerConversation: { ...partnerConversation, content: 'unexpected' } }],
  ] as const)('rejects and closes %s on a foreign event %j', async (operation, event) => {
    const close = vi.fn(async () => ({ status: 'ok' as const, value: { closed: true } }));
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppRealtimeStreamNext: async () => ({ status: 'ok' as const, value: { completed: false, event } }),
      localAppRealtimeStreamClose: close,
    });
    const command = `nimi.shell.localApp.${operation}`;
    const payload = operation === 'activitySubscribe' ? { afterChangeSeq: '0' } : {};
    const { subscriptionId } = await dispatchElectronLocalAppCommand({ host, command, payload }) as { subscriptionId: string };
    const next = () => dispatchElectronLocalAppCommand({ host, command, payload: { action: 'next', subscriptionId } });
    await expect(next()).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    expect(close).toHaveBeenCalledExactlyOnceWith({ streamId: subscriptionId });
    await expect(next()).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('lets renderer commands reach only their own activity subscriptions, never the Host-private open stream', async () => {
    const pulled: string[] = [];
    const closedStreams: string[] = [];
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppActivitySubscribe: async () => ({ status: 'ok' as const, value: { streamId: 'changes-1' } }),
      localAppActivityOpenRequestsSubscribe: async () => ({ status: 'ok' as const, value: { streamId: 'deliveries-1' } }),
      localAppRealtimeStreamNext: async (input: { streamId: string }) => {
        pulled.push(input.streamId);
        return {
          status: 'ok' as const,
          value: { completed: false, event: { deliveryId: 'aod_1', activityId: ACTIVITY_ID, objectRef: 'draft:1', type: 'com.example.studio.review-requested.v1' } },
        };
      },
      localAppRealtimeStreamClose: async (input: { streamId: string }) => {
        closedStreams.push(input.streamId);
        return { status: 'ok' as const, value: { closed: true } };
      },
    } as never);
    const subscribe = (command: string, payload: Record<string, unknown>) => dispatchElectronLocalAppCommand({ host, command, payload });
    await expect(subscribe('nimi.shell.localApp.activitySubscribe', { action: 'next', subscriptionId: 'realtime-activity-open-1' }))
      .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(pulled).toEqual([]);
    await expect(subscribe('nimi.shell.localApp.activitySubscribe', { afterChangeSeq: '0' })).resolves.toEqual({ subscriptionId: 'changes-1' });
    await expect(subscribe('nimi.shell.localApp.activityOpenRequestsSubscribe', {})).resolves.toEqual({ subscriptionId: 'deliveries-1' });
    // A delivery stream id is not usable through the change subscription.
    await expect(subscribe('nimi.shell.localApp.activitySubscribe', { action: 'next', subscriptionId: 'deliveries-1' }))
      .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(subscribe('nimi.shell.localApp.activityOpenRequestsSubscribe', { action: 'next', subscriptionId: 'deliveries-1' }))
      .resolves.toMatchObject({ subscriptionId: 'deliveries-1', completed: false });
    // A change stream that yields a delivery-shaped event is closed as untrusted.
    await expect(subscribe('nimi.shell.localApp.activitySubscribe', { action: 'next', subscriptionId: 'changes-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
    expect(closedStreams).toEqual(['changes-1']);
    expect(pulled).toEqual(['deliveries-1', 'changes-1']);
  });

  it('converts carrier ISO instants into the native timestamp pair without reading publisher data', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const host = createNimiElectronLocalAppHostForBinding({
      ...binding([]),
      localAppActivityPut: async (input: Record<string, unknown>) => {
        calls.push(input);
        return { status: 'ok' as const, value: { record: {}, changed: true } };
      },
    } as never);
    await host.activityPut({
      key: 'k1', revision: 2, kind: 'todo', todoState: 'open', attention: true, title: 'Review',
      summary: null, objectRef: 'draft:1', type: 'com.example.studio.review-requested.v1',
      dataJson: '{"subject":"content"}', occurredAt: '2026-09-20T09:00:00.250Z', agentHandle: null,
    });
    expect(calls[0]).toEqual({
      key: 'k1', revision: 2, kind: 'todo', todoState: 'open', attention: true, title: 'Review',
      objectRef: 'draft:1', activityType: 'com.example.studio.review-requested.v1', dataJson: '{"subject":"content"}',
      occurredAtSeconds: String(Date.parse('2026-09-20T09:00:00Z') / 1000), occurredAtNanos: 250_000_000,
    });
  });
});


it('preserves App-originated routine input through both native Conversation snapshot and event validation', async () => {
  const message = { partial:false, quote:null, messageId: 'message-app', turnId: 'turn-app', role: 'app', parts: [{ kind: 'text', text: '[App: nimi.day · Routine: Morning] Plan the day.' }] };
  const candidate = { ...binding([]),
    localAppConversationSnapshot: async () => ({ status: 'ok', value: { conversationAnchorId: 'anchor-1', throughSequence: '1', state:{freeContactEnabled:false,maxFollowUpTurns:8,pendingFollowUp:null,textTurnId:null}, turns: [], messages: [message], actions: [], voices: [], truncatedBefore: false } }),
    localAppConversationStreamNext: async () => ({ status: 'ok', value: { completed: false, event: { type: 'message-committed', conversationAnchorId: 'anchor-1', sequence: '1', turnId: 'turn-app', message } } }),
  };
  const host = createNimiElectronLocalAppHostForBinding(candidate);
  await expect(host.conversationSnapshot({ agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', conversationAnchorId: 'anchor-1' })).resolves.toMatchObject({ messages: [message] });
  await expect(host.conversationStreamNext({ streamId: 'stream-1' })).resolves.toMatchObject({ event: { message } });
});

it('carries exact quote intent and validates a bounded native message read without live-state leakage', async () => {
  const quote = { sourceMessageId: 'source', format: 'nimi.quote-text.v1', startByte: 0, endByte: 3 };
  const message = { messageId: 'message', turnId: 'turn', role: 'user', partial: false,
    parts: [{ kind: 'text', text: '这句是什么意思？' }], quote: { ...quote, sourceRole: 'assistant', sourcePartial: false, text: '文' } };
  const turn = { turnId: 'turn', origin: 'user', status: 'completed', phase: null, terminalReason: 'completed', reasonCode: null,
    message: null, requestId: 'request', retryOfTurnId: null, inputTurnId: 'turn', canRegenerate: false };
  let read: Record<string, unknown> = { conversationAnchorId: 'anchor', readWatermark: '9', message, quoteText: '这句是什么意思？', quoteFormat: 'nimi.quote-text.v1',
    window: { messages: [message], turns: [turn], actions: [], voices: [], truncatedBefore: true, truncatedAfter: false } };
  const calls: unknown[] = [];
  const host = createNimiElectronLocalAppHostForBinding({ ...binding([]),
    localAppConversationSendTurn: async input => { calls.push(input); return { status: 'ok' as const, value: { turnId: 'turn' } }; },
    localAppConversationMessageRead: async input => { calls.push(input); return { status: 'ok' as const, value: read }; },
  });
  const scope = { agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', conversationAnchorId: 'anchor' };
  const input = { ...scope, requestId: 'request', parts: [{ kind: 'text', text: '这句是什么意思？' }], quote };
  await dispatchElectronLocalAppCommand({ host, command: 'nimi.shell.localApp.conversationSendTurn', payload: input });
  expect(calls[0]).toEqual(input);
  const result = await dispatchElectronLocalAppCommand({ host, command: 'nimi.shell.localApp.conversationMessageRead', payload: { ...scope, messageId: 'message' } });
  expect(result).toEqual(read);
  expect(calls[1]).toEqual({ ...scope, messageId: 'message' });
  await expect(dispatchElectronLocalAppCommand({ host, command: 'nimi.shell.localApp.conversationSendTurn', payload: { ...input, quote: { ...quote, text: 'forged' } } })).rejects.toBeDefined();
  await expect(dispatchElectronLocalAppCommand({ host, command: 'nimi.shell.localApp.conversationMessageRead', payload: { ...scope, messageId: 'message', limit: 1000 } })).rejects.toBeDefined();
  expect(calls).toHaveLength(2);
  read = { ...read, throughSequence: '10' };
  await expect(host.conversationMessageRead({ ...scope, messageId: 'message' })).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
});

it.each(['life','contact'])('preserves %s origins across snapshot and terminal events',async(origin)=>{
 const turn={turnId:'turn-1',status:'failed',phase:null,terminalReason:null,reasonCode:'AI_PROVIDER_UNAVAILABLE',message:'Reply unavailable',requestId:'request-1',retryOfTurnId:null,inputTurnId:'input-1',canRegenerate:true,origin};
 const state={freeContactEnabled:false,maxFollowUpTurns:8,pendingFollowUp:null,textTurnId:null};
 const candidate={...binding([]),localAppConversationSnapshot:async()=>({status:'ok',value:{conversationAnchorId:'anchor-1',throughSequence:'1',state,turns:[turn],messages:[],actions:[],voices:[],truncatedBefore:false}}),localAppConversationStreamNext:async()=>({status:'ok',value:{completed:false,event:{type:'turn-failed',conversationAnchorId:'anchor-1',sequence:'2',turnId:'turn-1',reasonCode:'AI_PROVIDER_UNAVAILABLE',message:'Reply unavailable'}}})};
 const host=createNimiElectronLocalAppHostForBinding(candidate);
 await expect(host.conversationSnapshot({agentHandle:'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',conversationAnchorId:'anchor-1'})).resolves.toMatchObject({turns:[turn]});
 await expect(host.conversationStreamNext({streamId:'stream-1'})).resolves.toMatchObject({event:{type:'turn-failed'}});
});

it('keeps createNimiElectronLocalAppHost lazy across Object.prototype access and supports in checks', async () => {
  const loadSpy = vi.spyOn(protectedLocalBindingLoader, 'loadNimiElectronProtectedLocalPackage').mockImplementation(() => {
    throw new Error('protected-carrier-required');
  });
  try {
    const host = createNimiElectronLocalAppHost();
    expect(String(host)).toBe('[object Object]');
    expect(host.valueOf()).toBe(host);
    expect(Object.prototype.hasOwnProperty.call(host, 'sessionStatus')).toBe(false);
    expect((host as unknown as { hasOwnProperty(prop: string): boolean }).hasOwnProperty('sessionStatus')).toBe(false);
    expect('sessionStatus' in host).toBe(true);
    expect('toString' in host).toBe(false);
    expect('constructor' in host).toBe(false);
    expect('nonExistentMethod' in host).toBe(false);
    expect(typeof host.sessionStatus).toBe('function');
    expect(await Promise.resolve(host)).toBe(host);
    expect(loadSpy).not.toHaveBeenCalled();

    expect(() => host.sessionStatus()).toThrow(expect.objectContaining({ reasonCode: 'protected-carrier-required' }));
    if ((process.platform === 'darwin' && process.arch === 'arm64') || (process.platform === 'win32' && process.arch === 'x64')) {
      expect(loadSpy).toHaveBeenCalledTimes(1);
    }
  } finally {
    loadSpy.mockRestore();
  }
});

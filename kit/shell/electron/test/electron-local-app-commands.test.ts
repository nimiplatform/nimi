import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
  NIMI_STANDARD_SHELL_COMMANDS,
} from '@nimiplatform/kit/shell/capabilities';

import {
  NimiElectronLocalAppHostError,
  registerNimiElectronRuntimeBridge,
} from '../src/main/index.js';
import { dispatchElectronLocalAppCommand, invalidateElectronLocalAppCommandResources } from '../src/main/local-app-commands.js';
import { FakeIpcMain, createInvokeEvent, invokeBridge } from './electron-shell-test-utils.js';

describe('Electron local-app standard-shell operations', () => {
  it('carries a nameless Weixin setup/put through formal Kit command admission without widening other adapters', async()=>{
    const calls: unknown[]=[];
    const host={...localAppHost(calls),integrationStartConnectionSetup:async (input: unknown)=>{calls.push(['setup',input]);return {}},integrationPutConnection:async(input: unknown)=>{calls.push(['put',input]);return {}}};
    const input={targetRef:'',adapter:'weixin',accountLabel:'',config:{weixin:{}}};
    for(const name of [undefined,'']){
      const payload={...input,...(name===undefined?{}:{displayName:name})};
      await dispatchElectronLocalAppCommand({host,command:NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationStartConnectionSetup'],payload});
      await dispatchElectronLocalAppCommand({host,command:NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationPutConnection'],payload:{...payload,secret:''}});
    }
    expect(calls).toEqual([['setup',{...input,displayName:''}],['put',{...input,displayName:'',secret:''}],['setup',{...input,displayName:''}],['put',{...input,displayName:'',secret:''}]]);
    for(const displayName of ['',undefined])await expect(dispatchElectronLocalAppCommand({host,command:NIMI_STANDARD_SHELL_COMMANDS['local-app.integrationStartConnectionSetup'],payload:{...input,adapter:'feishu',config:{feishu:{setupMode:'create'}},...(displayName===undefined?{}:{displayName})}})).rejects.toMatchObject({reasonCode:'invalid-payload'});
    expect(calls).toHaveLength(4);
  });
  it('admits speaker canonical inputs and owned frame ranges while rejecting retired audioSource', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const stringRangeItem = {
      role: 'source',
      mediaKind: 'audio',
      ref: { artifactId: 'owned-audio' },
      attributes: { audioRange: { startFrame: '57600001', endFrame: '57616001' } },
    };
    const sources = [
      { inputs: [stringRangeItem] },
      { inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://assets.example.test/speaker.wav' } }] },
      { inputs: [{ role: 'source', ref: { artifactId: 'owned-audio-default-kind' } }] },
    ];
    for (const source of sources) await dispatchElectronLocalAppCommand({ host: localAppHost(calls), command,
      payload: { spec: { type: 'audio-speaker-embed', mimeType: 'audio/wav', ...source } } });
    expect(calls).toHaveLength(3);
    // String audioRange is normalized to JSON u64 numbers for Rust without mutating caller input.
    expect(stringRangeItem.attributes.audioRange).toEqual({ startFrame: '57600001', endFrame: '57616001' });
    expect(calls[0]).toEqual(['scenarioJobSubmit', {
      spec: {
        type: 'audio-speaker-embed',
        mimeType: 'audio/wav',
        inputs: [{
          role: 'source',
          mediaKind: 'audio',
          ref: { artifactId: 'owned-audio' },
          attributes: { audioRange: { startFrame: 57600001, endFrame: 57616001 } },
        }],
      },
    }]);
    // P1-G02: omitted mediaKind is normalized to defaultMediaKind ('audio') and forwarded.
    expect(calls[2]).toEqual(['scenarioJobSubmit', {
      spec: {
        type: 'audio-speaker-embed',
        mimeType: 'audio/wav',
        inputs: [{
          role: 'source',
          mediaKind: 'audio',
          ref: { artifactId: 'owned-audio-default-kind' },
        }],
      },
    }]);
    for (const source of [
      { audioSource: { type: 'bytes', bytes: new Uint8Array([1, 2, 3]) } },
      { sourceAudio: { artifactId: 'owned-audio', range: { startFrame: 57600001, endFrame: 57616001 } } },
      { ...sources[0], sourceAudio: { artifactId: 'owned-audio' } },
      { inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'file:///C:/speaker.wav' } }] },
      { sourceAudio: { artifactId: 'owned-audio', range: { startFrame: 1, endFrame: 1 } } },
      { ...sources[0], model: 'private' },
    ]) await expect(dispatchElectronLocalAppCommand({ host: localAppHost(calls), command,
      payload: { spec: { type: 'audio-speaker-embed', mimeType: 'audio/wav', ...source } } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({ host: localAppHost(calls), command,
      payload: { spec: { type: 'audio-speaker-embed', mimeType: 'audio/wav', ...sources[0] }, timeoutMs: 0 } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({ host: localAppHost(calls), command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
      payload: { spec: { type: 'audio-speaker-embed', mimeType: 'audio/wav', ...sources[0] }, timeoutMs: 0 } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(3);
  });
  it('preserves music submission identity and admits exactly one read-only lookup selector', async () => {
    const calls: unknown[] = [];
    const host = { ...localAppHost(calls), async scenarioJobGet(input: Record<string, unknown>) { calls.push(['scenarioJobGet', input]); return { job: null, asset: null, voiceReference: null }; } };
    const submit = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const get = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobGet'];
    const spec = { type: 'music-generate', prompt: 'ballad', lyrics: 'sing', durationSeconds: 20 };
    await dispatchElectronLocalAppCommand({ host, command: submit, payload: { spec, clientSubmissionId: 'song-action' } });
    await dispatchElectronLocalAppCommand({ host, command: get, payload: { clientSubmissionId: 'song-action' } });
    expect(calls).toEqual([
      ['scenarioJobSubmit', { spec, clientSubmissionId: 'song-action' }],
      ['scenarioJobGet', { clientSubmissionId: 'song-action' }],
    ]);
    for (const payload of [{ clientSubmissionId: '' }, { clientSubmissionId: 'a/b' }, { jobId: 'job', clientSubmissionId: 'action' }, { clientSubmissionId: 'action', accountId: 'owner' }]) {
      await expect(dispatchElectronLocalAppCommand({ host, command: get, payload })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    await expect(dispatchElectronLocalAppCommand({ host, command: submit, payload: { spec: { type: 'image-generate', prompt: 'image', referenceImages: [] }, clientSubmissionId: 'image-action' } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(2);
  });
  it('carries long annotation and canonical separation through renderer command admission', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const annotation = { type: 'text-annotate', language: 'en', texts: [' annotation'.repeat(9000), '', ' 😀 '] };
    const separation = { type: 'audio-separate', mimeType: 'audio/wav', inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-audio' } }] };
    for (const spec of [annotation, separation]) {
      await dispatchElectronLocalAppCommand({ host, command, payload: { spec } });
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(['scenarioJobSubmit', { spec: annotation }]);
    for (const spec of [
      { ...annotation, texts: ['\ud800'] },
      { ...annotation, texts: ['a'.repeat(512 * 1024 + 1)] },
      { ...annotation, texts: Array(65).fill('') },
      { ...annotation, provider: 'private' },
      { type: 'audio-separate', mimeType: 'audio/wav', audioSource: { type: 'bytes', bytes: new Uint8Array([1, 2]) } },
    ]) {
      await expect(dispatchElectronLocalAppCommand({ host, command, payload: { spec } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(2);
  });
  it('carries ordered tool transcripts through both text commands without treating business JSON as authority', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    const input = {
      messages: [
        { role: 'user', text: 'Search the subject' },
        { role: 'assistant', text: '', turnItems: [
          { type: 'output', output: { type: 'tool-call', toolCall: { id: 'call-1', name: 'search', arguments: { subject: 'trees' } } } },
          { type: 'tool-result', toolResult: { toolCallId: 'call-1', toolName: 'search', result: { subject: 'trees', token: 'a business word' } } },
        ] },
      ],
      tools: [{ type: 'function', name: 'search', inputSchema: { type: 'object', properties: { subject: { type: 'string' } } } }],
      toolChoice: 'auto',
    };
    await dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'],
      payload: input, sendEvent: () => undefined,
    });
    await dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
      payload: { spec: { type: 'text-generate', ...input } },
    });
    expect(calls).toEqual([
      ['textTurnSubscribe', input],
      ['scenarioExecute', { spec: { type: 'text-generate', ...input } }],
    ]);
    for (const field of [{ provider: 'private' }, { tools: [{ type: 'provider', name: 'search' }] }]) {
      await expect(dispatchElectronLocalAppCommand({
        host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'],
        payload: { ...input, ...field }, sendEvent: () => undefined,
      })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(2);
  });

  it('forwards a single top-level deadline only for declared functions', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    const messages = [{ role: 'user', text: 'Find a source.' }];
    const tools = [{ name: 'search', inputSchema: { type: 'object' } }];
    const stream = NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'];
    const execute = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'];
    for (const command of [stream, execute]) {
      const dispatch = (input: Record<string, unknown>, timeoutMs: number) => dispatchElectronLocalAppCommand({
        host, command, sendEvent: () => undefined, payload: command === stream
          ? { ...input, timeoutMs }
          : { spec: { type: 'text-generate', ...input }, timeoutMs },
      });
      await dispatch({ messages, tools }, 300_000);
      for (const invalid of [0, 1.5, 300_001]) {
        await expect(dispatch({ messages, tools }, invalid)).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
      }
      for (const declared of [[], [{ ...tools[0], type: 'provider' }]]) {
        await expect(dispatch({ messages, tools: declared }, 120_001)).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
      }
    }
    expect(calls).toEqual([
      ['textTurnSubscribe', { messages, tools, timeoutMs: 300_000 }],
      ['scenarioExecute', { spec: { type: 'text-generate', messages, tools }, timeoutMs: 300_000 }],
    ]);
  });

  it('accepts iterator cleanup after the Job stream has naturally completed', async () => {
    let completed!: () => void;
    const ended = new Promise<void>((resolve) => { completed = resolve; });
    let closeCalls = 0;
    const host = {
      ...localAppHost([]),
      scenarioJobStreamClose: async () => {
        closeCalls++;
        throw new NimiElectronLocalAppHostError('not-found', false);
      },
    };
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubscribe'];
    const opened = await dispatchElectronLocalAppCommand({
      host, command, payload: { jobId: 'job-1' },
      sendEvent: (_name, event) => { if (event.eventType === 'completed') completed(); },
    }) as { subscriptionId: string };
    await ended;
    const cleanupCalls = closeCalls;
    await expect(dispatchElectronLocalAppCommand({
      host, command, payload: { action: 'cancel', subscriptionId: opened.subscriptionId },
    })).resolves.toEqual({ subscriptionId: opened.subscriptionId, closed: false });
    expect(closeCalls).toBe(cleanupCalls);
  });

  it('forwards the exact Agent capture-stop observation and keeps it out of the AI owner plane', async () => {
    const calls: unknown[] = [];
    const host = {
      agentRealtimeAppendInput: async (input: unknown) => { calls.push(input); return { accepted: true }; },
      aiRealtimeAppendInput: async (input: unknown) => { calls.push(input); return { accepted: true }; },
    } as never;
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentRealtimeAppendInput'];
    const payload = {
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      realtimeSessionId: 'realtime-1', generation: '1',
      input: { type: 'capture-stopped', inputTrackId: 'capture-1', utteranceId: 'utterance-1' },
    };
    await expect(dispatchElectronLocalAppCommand({ host, command, payload })).resolves.toEqual({ accepted: true });
    expect(calls).toEqual([payload]);
    await expect(dispatchElectronLocalAppCommand({
      host, command, payload: { ...payload, input: { type: 'capture-stopped', inputTrackId: 'capture-1' } },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeAppendInput'],
      payload: { realtimeSessionId: 'realtime-1', generation: '1', input: payload.input },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(1);
  });

  it('admits asset-only Background commits while rejecting an empty mutation', async () => {
    const calls: unknown[] = [];
    const host = {
      agentCommitPresentation: async (input: unknown) => {
        calls.push(input);
        return { presentationRevision: '1' };
      },
    } as never;
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentCommitPresentation'];
    const payload = {
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      expectedPresentationRevision: '0',
      intent: {},
      importedAssets: [{
        role: 'background', fileName: 'background.png', mediaType: 'image/png',
        content: new Uint8Array([1, 2, 3]), sha256: 'a'.repeat(64),
      }],
    };
    await expect(dispatchElectronLocalAppCommand({ host, command, payload }))
      .resolves.toEqual({ presentationRevision: '1' });
    expect(calls).toHaveLength(1);
    const forwarded = calls[0] as typeof payload;
    expect(forwarded).toMatchObject({
      agentHandle: payload.agentHandle,
      expectedPresentationRevision: payload.expectedPresentationRevision,
      intent: payload.intent,
    });
    expect(forwarded.importedAssets[0]).toMatchObject({
      role: 'background',
      fileName: 'background.png',
      mediaType: 'image/png',
      sha256: 'a'.repeat(64),
    });
    expect(Buffer.isBuffer(forwarded.importedAssets[0].content)).toBe(true);
    expect([...forwarded.importedAssets[0].content]).toEqual([1, 2, 3]);
    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: {
        ...payload,
        importedAssets: [{ ...payload.importedAssets[0], content: [1, 2, 3] }],
      },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: {
        ...payload,
        importedAssets: [{
          ...payload.importedAssets[0],
          content: new Uint8Array((16 * 1024 * 1024) + 1),
        }],
      },
    })).rejects.toMatchObject({
      reasonCode: 'invalid-payload',
      message: expect.stringContaining('importedAssets[0].content is invalid'),
    });
    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: { ...payload, expectedPresentationRevision: '1', importedAssets: [] },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(1);
  });

  it('admits only exact Resource Pack Apply and selection-only Clear intents', async () => {
    const calls: unknown[] = [];
    const host = {
      agentCommitPresentation: async (input: unknown) => {
        calls.push(input);
        return { presentationRevision: String(calls.length) };
      },
    } as never;
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentCommitPresentation'];
    const base = {
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      expectedPresentationRevision: '0',
    };
    const pack = {
      role: 'resource-pack',
      fileName: 'technical-a.nimipack',
      mediaType: 'application/vnd.nimi.resource-pack+zip',
      content: new Uint8Array([80, 75, 3, 4]),
      sha256: 'b'.repeat(64),
    };
    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: { ...base, intent: { selectImportedResourcePack: true }, importedAssets: [pack] },
    })).resolves.toEqual({ presentationRevision: '1' });
    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: {
        ...base,
        expectedPresentationRevision: '1',
        intent: { clearResourcePackSelection: true },
        importedAssets: [],
      },
    })).resolves.toEqual({ presentationRevision: '2' });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ intent: { selectImportedResourcePack: true } });
    expect(calls[1]).toMatchObject({ intent: { clearResourcePackSelection: true }, importedAssets: [] });

    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: { ...base, intent: { selectImportedResourcePack: true }, importedAssets: [] },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: { ...base, intent: {}, importedAssets: [pack] },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('keeps exact presentation failures through the standard-shell envelope', async () => {
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.agentCommitPresentation'];
    const payload = {
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      expectedPresentationRevision: '1',
      intent: { clearResourcePackSelection: true },
      importedAssets: [],
    };
    for (const [reasonCode, code, actionHint] of [
      ['agent-presentation-revision-conflict', 'content-conflict', 'refresh_presentation_snapshot'],
      ['agent-presentation-asset-structure-invalid', 'invalid-payload', 'repair_agent_presentation_material'],
      ['agent-presentation-asset-integrity-mismatch', 'invalid-payload', 'repair_agent_presentation_material'],
    ] as const) {
      await expect(dispatchElectronLocalAppCommand({
        command,
        payload,
        host: {
          agentCommitPresentation: async () => {
            throw new NimiElectronLocalAppHostError(reasonCode, false);
          },
        } as never,
      })).rejects.toMatchObject({ reasonCode, code, actionHint });
    }
  });

  it('carries explicit continuous mode and rejects owner-mode VAD on that request', async () => {
    const calls: unknown[] = [];
    const host = { aiRealtimeOpen: async (input: unknown) => { calls.push(input); return {}; }, aiRealtimeAppendInput: async (input: unknown) => { calls.push(input); return {}; } } as never;
    const payload = { interactionMode:'continuous', inputAudio:{codec:'pcm-s16le',sampleRateHz:24000,channelCount:1,frameDurationMs:20,maximumFrameBytes:960},audioOutputEnabled:true,turnDetection:null,initialInstruction:'' };
    await dispatchElectronLocalAppCommand({host,command:NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeOpen'],payload});
    expect(calls[0]).toEqual(payload);
    await expect(dispatchElectronLocalAppCommand({host,command:NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeOpen'],payload:{...payload,turnDetection:'manual'}})).rejects.toMatchObject({reasonCode:'invalid-payload'});
    const input = {type:'owner-context',requestId:'reply',kind:'sanitized-result',text:'App result',contextRequestId:'runtime-request'};
    await dispatchElectronLocalAppCommand({host,command:NIMI_STANDARD_SHELL_COMMANDS['local-app.aiRealtimeAppendInput'],payload:{realtimeSessionId:'session',generation:'1',input}});
    expect(calls[1]).toMatchObject({input});
  });

  it('preserves the reason and deployment setup action when the connection lacks a binding', async () => {
    const hint = 'configure_bedrock_model_invocation';
    await expect(dispatchElectronLocalAppCommand({
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigOverwrite'],
      payload: { expectedRevision: '0', capabilities: [] },
      host: {
        aiConfigOverwrite: async () => {
          throw new NimiElectronLocalAppHostError('ai-config-invalid', false, { action_hint: hint });
        },
      } as never,
    })).rejects.toMatchObject({ reasonCode: 'ai-config-invalid', actionHint: hint, source: 'runtime' });
  });

  it('keeps committed Cloud target reasons with a reselect next step', async () => {
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const payload = { spec: { type: 'music-generate', prompt: 'ballad', lyrics: 'sing', durationSeconds: 20 }, clientSubmissionId: 'song-action' };
    for (const [reasonCode, actionHint] of [
      ['ai-remote-model-catalog-stale', 'reselect_app_ai_config_target'],
      ['capability-catalog-mismatch', 'reselect_app_ai_config_target'],
      ['ai-config-invalid', 'reselect_app_ai_config_target'],
      ['ai-connector-not-found', 'reselect_app_ai_config_target'],
      ['ai-connector-disabled', 'enable_cloud_connector_or_reselect_target'],
      ['ai-connector-credential-missing', 'add_cloud_connector_credential_or_reselect_target'],
      ['ai-media-storage-not-configured', 'check_realm_connection'],
      ['ai-media-storage-auth-failed', 'sign_in_to_nimi'],
      ['ai-media-storage-unavailable', 'retry_media_relay'],
      ['ai-media-storage-option-unsupported', 'check_reference_media_format_and_size'],
      ['ai-media-storage-cleanup-unconfirmed', 'inspect_reference_media_cleanup'],
    ] as const) {
      await expect(dispatchElectronLocalAppCommand({
        command,
        payload,
        host: {
          scenarioJobSubmit: async () => {
            throw new NimiElectronLocalAppHostError(reasonCode, false);
          },
        } as never,
      })).rejects.toMatchObject({ reasonCode, actionHint, source: 'runtime' });
    }
  });

  it('keeps transient provider failures with a retry-later next step', async () => {
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const payload = { spec: { type: 'music-generate', prompt: 'ballad', lyrics: 'sing', durationSeconds: 20 }, clientSubmissionId: 'song-retry' };
    for (const reasonCode of ['ai-provider-unavailable', 'ai-provider-timeout', 'ai-provider-rate-limited'] as const) {
      await expect(dispatchElectronLocalAppCommand({
        command,
        payload,
        host: {
          scenarioJobSubmit: async () => {
            throw new NimiElectronLocalAppHostError(reasonCode, true);
          },
        } as never,
      })).rejects.toMatchObject({ reasonCode, actionHint: 'retry_later', source: 'runtime', details: { retryable: true } });
    }
  });

  it('gives each carrier reason the shared local-app action hint next step', async () => {
    const rows = JSON.parse(readFileSync(path.resolve(
      process.cwd(),
      'shell/capabilities/test/local-app-action-hint-fixtures.json',
    ), 'utf8')) as Array<{ readonly reasonCode: string; readonly actionHint: string }>;
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const payload = { spec: { type: 'music-generate', prompt: 'ballad', lyrics: 'sing', durationSeconds: 20 }, clientSubmissionId: 'song-hint' };
    for (const { reasonCode, actionHint } of [
      ...rows,
      { reasonCode: 'protected-carrier-required', actionHint: 'install_verified_electron_protected_carrier' },
    ]) {
      await expect(dispatchElectronLocalAppCommand({
        command,
        payload,
        host: {
          scenarioJobSubmit: async () => {
            throw new NimiElectronLocalAppHostError(reasonCode, false);
          },
        } as never,
      })).rejects.toMatchObject({ reasonCode, actionHint });
    }
  });

  it('reports an unavailable Manager owner without declaring the Runtime offline', async () => {
    const host = {
      agentManagerSnapshot: async () => {
        throw new NimiElectronLocalAppHostError('local-app-owner-unavailable', true);
      },
    } as never;
    await expect(dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentManagerSnapshot'],
      payload: { agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    })).rejects.toMatchObject({
      code: 'upstream-failed',
      reasonCode: 'local-app-owner-unavailable',
    });
  });

  it('projects the Runtime asset path and list bounds without narrowing Unicode paths', async () => {
    const calls: unknown[] = [];
    const host = {
      assetStat: async (input: unknown) => { calls.push(['stat', input]); return {}; },
      assetList: async (input: unknown) => { calls.push(['list', input]); return {}; },
    } as never;
    const unicodePath = '媒体/é.wav';
    const maximumPath = `${'a'.repeat(255)}/${'b'.repeat(255)}/${'c'.repeat(255)}/${'d'.repeat(254)}/e`;
    await dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['storage.assetStat'], payload: { relativePath: unicodePath },
    });
    await dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['storage.assetStat'], payload: { relativePath: maximumPath },
    });
    await dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['storage.assetList'],
      payload: { prefix: '媒体/', cursor: '', pageSize: 500 },
    });
    expect(calls).toEqual([
      ['stat', { relativePath: unicodePath }],
      ['stat', { relativePath: maximumPath }],
      ['list', { prefix: '媒体/', cursor: '', pageSize: 500 }],
    ]);
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['storage.assetStat'], payload: { relativePath: '媒体/e\u0301.wav' },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['storage.assetList'],
      payload: { prefix: '媒体/', cursor: '', pageSize: 501 },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('rejects renderer authority before invoking the protected host', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.sessionStatus'],
      payload: { payload: { sessionProof: 'forged' } },
    })).rejects.toMatchObject({ code: 'invalid-payload', reasonCode: 'invalid-payload' });
    expect(calls).toEqual([]);
  });

  it('routes a closed scenario execute payload without route selection', async () => {
    const calls: unknown[] = [];
    const command = 'nimi.shell.localApp.scenarioExecute';
    const host = localAppHost(calls);
    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: { spec: { type: 'text-embed', inputs: ['hello'] } },
    })).resolves.toEqual({ output: { type: 'text-embed', vectors: [[0.1]], spaceId: 'space-test-1' }, traceId: 'trace-1' });
    expect(calls).toEqual([['scenarioExecute', { spec: { type: 'text-embed', inputs: ['hello'] } }]]);

    await dispatchElectronLocalAppCommand({ host, command, payload: { spec: { type: 'text-embed', inputs: ['hello'], dimensions: 256 } } });
    expect(calls[1]).toEqual(['scenarioExecute', { spec: { type: 'text-embed', inputs: ['hello'], dimensions: 256 } }]);
    for (const dimensions of [0, -1, 1.5, 0x1_0000_0000]) {
      await expect(dispatchElectronLocalAppCommand({ host, command, payload: { spec: { type: 'text-embed', inputs: ['hello'], dimensions } } }))
        .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(2);

    await expect(dispatchElectronLocalAppCommand({
      host,
      command,
      payload: { spec: { type: 'text-embed', inputs: ['hello'], modelId: 'forbidden' } },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('forwards retrieval image positions and rejects mixed inputs or invalid artifact IDs', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'];
    const imageArtifactIds = ['picture-2', 'picture-1', 'picture-2'];
    const embed = { type: 'text-embed', imageArtifactIds };
    const rerank = { type: 'text-rerank', query: 'diagram', imageArtifactIds };
    for (const spec of [embed, rerank]) {
      await dispatchElectronLocalAppCommand({ host, command, payload: { spec } });
    }
    for (const spec of [{ ...embed, inputs: ['text'] }, { ...embed, imageArtifactIds: ['broken\nid'] },
      { ...rerank, documents: ['text'] }, { ...rerank, imageArtifactIds: [] }]) {
      await expect(dispatchElectronLocalAppCommand({ host, command, payload: { spec } }))
        .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toEqual([['scenarioExecute', { spec: embed }], ['scenarioExecute', { spec: rerank }]]);
  });

  it('carries explicit retrieval purpose without accepting model-specific fields', async () => {
    const calls:unknown[]=[];const host=localAppHost(calls);const command='nimi.shell.localApp.scenarioExecute';
    for(const purpose of ['retrieval-document','retrieval-query']) await dispatchElectronLocalAppCommand({host,command,payload:{spec:{type:'text-embed',inputs:['text'],purpose}}});
    expect(calls).toEqual(['retrieval-document','retrieval-query'].map(purpose=>['scenarioExecute',{spec:{type:'text-embed',inputs:['text'],purpose}}]));
    await expect(dispatchElectronLocalAppCommand({host,command,payload:{spec:{type:'text-embed',inputs:['text'],purpose:'clustering'}}})).rejects.toMatchObject({reasonCode:'invalid-payload'});
  });

  it('carries Locate jobs through the existing command and rejects inline selectors or sync execution', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = { type: 'vision-locate', imageArtifactId: 'image-1', query: 'the Refresh button', geometry: 'point' };
    await dispatchElectronLocalAppCommand({ host, command, payload: { spec } });
    expect(calls).toEqual([['scenarioJobSubmit', { spec }]]);
    for (const invalid of [{ ...spec, modelId: 'model-1' }, { ...spec, geometry: 'center' }, { ...spec, imageArtifactId: '' }]) {
      await expect(dispatchElectronLocalAppCommand({ host, command, payload: { spec: invalid } }))
        .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    await expect(dispatchElectronLocalAppCommand({ host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'], payload: { spec } }))
      .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(1);
  });

  it('carries face replacement artifact references through the existing Job command', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = { type: 'image-face-swap', referenceImageArtifactId: 'reference-1', targetImageArtifactId: 'target-1' };
    await dispatchElectronLocalAppCommand({ host, command, payload: { spec } });
    expect(calls).toEqual([['scenarioJobSubmit', { spec }]]);
    for (const invalid of [{ ...spec, provider: 'local' }, { ...spec, referenceImageArtifactId: '' }]) {
      await expect(dispatchElectronLocalAppCommand({ host, command, payload: { spec: invalid } }))
        .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    await expect(dispatchElectronLocalAppCommand({ host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'], payload: { spec } }))
      .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(1);
  });

  it('preserves optional parameter presence and applies owner clamps', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    await dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
      payload: {
        spec: {
          type: 'text-generate',
          messages: [{ role: 'user', text: 'hello' }],
          temperature: 0, topP: 0, maxTokens: 0,
        },
      },
    });
    const imageSpec = {
      type: 'image-generate', prompt: 'portrait', negativePrompt: '', n: 0,
      size: '', aspectRatio: '', quality: '', style: '', seed: 0,
      inputs: [
        { role: 'reference', mediaKind: 'image', ref: { httpsUrl: 'https://example.com/reference.png' } },
        { role: 'mask', mediaKind: 'image', ref: { httpsUrl: 'https://example.com/mask.png' } },
      ],
    };
    await dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
      payload: { spec: imageSpec },
    });
    await expect(dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
      payload: { spec: imageSpec },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.textTurnStream'],
      sendEvent: () => undefined,
      payload: {
        messages: [{ role: 'user', text: 'hello' }],
        temperature: 0, topP: 0, maxTokens: 0, topK: 0,
        presencePenalty: -2, frequencyPenalty: 2, stop: ['END'], seed: 0,
      },
    });
    await dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
      payload: { spec: {
        type: 'speech-synthesize', text: 'hello', language: '', audioFormat: '',
        sampleRateHz: 0, speed: 4, pitch: -24, volume: 4, emotion: '',
        voiceRef: null, timingMode: 'none', voiceRenderHints: null,
      } },
    });
    expect(calls[0]).toEqual(['scenarioExecute', {
      spec: {
        type: 'text-generate',
        messages: [{ role: 'user', text: 'hello' }],
        temperature: 0, topP: 0, maxTokens: 0,
      },
    }]);
    expect(calls[1]).toEqual(['scenarioJobSubmit', { spec: expect.objectContaining({ n: 0, seed: 0 }) }]);
    expect(calls[2]).toEqual(['textTurnSubscribe', {
      messages: [{ role: 'user', text: 'hello' }],
      temperature: 0, topP: 0, maxTokens: 0, topK: 0,
      presencePenalty: -2, frequencyPenalty: 2, stop: ['END'], seed: 0,
    }]);
    expect(calls[3]).toEqual(['scenarioJobSubmit', expect.objectContaining({ spec: expect.objectContaining({ pitch: -24 }) })]);

    await expect(dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
      payload: { spec: { type: 'image-generate', prompt: 'portrait' } },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });

    await expect(dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
      payload: { spec: { type: 'text-generate', messages: [{ role: 'user', text: 'hello' }], selection: { slotId: 'main' } } },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });

    await expect(dispatchElectronLocalAppCommand({
      host,
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
      payload: { spec: {
        type: 'speech-synthesize', text: 'hello', language: '', audioFormat: '',
        pitch: -24.1, emotion: '', voiceRef: null, timingMode: 'none', voiceRenderHints: null,
      } },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('preserves the canonical random or nonnegative int32 image seed carrier', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = {
      type: 'image-generate', prompt: 'portrait', negativePrompt: '',
      size: '', aspectRatio: '', quality: '', style: '',
    };
    for (const seed of [-1, 0, 2_147_483_647]) {
      await expect(dispatchElectronLocalAppCommand({
        host: localAppHost(calls), command, payload: { spec: { ...spec, seed } },
      })).resolves.toEqual({ job: null, asset: null });
    }
    expect(calls).toEqual([
      ['scenarioJobSubmit', { spec: { ...spec, seed: -1 } }],
      ['scenarioJobSubmit', { spec: { ...spec, seed: 0 } }],
      ['scenarioJobSubmit', { spec: { ...spec, seed: 2_147_483_647 } }],
    ]);
    for (const seed of [-2, 2_147_483_648, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]) {
      await expect(dispatchElectronLocalAppCommand({
        host: localAppHost(calls), command, payload: { spec: { ...spec, seed } },
      })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(3);
  });

  it('forwards speech-synthesize identity and performance inputs and rejects retired or malformed shapes', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = {
      type: 'speech-synthesize', text: 'hello', language: 'en', audioFormat: 'wav',
      emotion: '', voiceRef: null, timingMode: 'none', voiceRenderHints: null,
      inputs: [
        { role: 'identity', mediaKind: 'audio', ref: { artifactId: 'identity-art-1' } },
        { role: 'performance', mediaKind: 'audio', ref: { artifactId: 'perf-art-1' }, attributes: { transcriptText: 'Reference speech line.' } },
      ],
    };
    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command, payload: { spec },
    })).resolves.toEqual({ job: null, asset: null });
    expect(calls).toEqual([['scenarioJobSubmit', { spec }]]);
    for (const invalid of [
      { ...spec, inputs: [{ role: 'identity', mediaKind: 'audio', ref: { artifactId: '' } }] },
      { ...spec, inputs: [{ role: 'mask', mediaKind: 'audio', ref: { artifactId: 'identity-art-1' } }] },
      { ...spec, identityAudio: { artifactId: 'identity-art-1' } },
      { ...spec, performanceAudio: { artifactId: 'perf-art-1', text: 'Reference speech line.' } },
    ]) {
      await expect(dispatchElectronLocalAppCommand({
        host: localAppHost(calls), command, payload: { spec: invalid },
      })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(1);
  });

  it('forwards image markup, mask custody and animation controls via canonical MediaInputItem inputs', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const base = { type: 'image-generate', prompt: 'edit', negativePrompt: '', size: '', aspectRatio: '', quality: 'low', style: '' };
    const specs = [
      {
        ...base,
        complexity: 'high',
        outputFormat: 'webp',
        background: 'transparent',
        inputs: [
          { role: 'source', mediaKind: 'image', ref: { artifactId: 'source' } },
          { role: 'markup', mediaKind: 'image', ref: { artifactId: 'overlay' } },
        ],
      },
      {
        ...base,
        inputs: [
          { role: 'source', mediaKind: 'image', ref: { artifactId: 'source' } },
          { role: 'mask', mediaKind: 'image', ref: { artifactId: 'mask' } },
        ],
      },
      { ...base, outputFormat: 'gif', frameCount: 16, frameDurationMs: 36 },
    ];
    for (const spec of specs) await dispatchElectronLocalAppCommand({ host: localAppHost(calls), command, payload: { spec } });
    expect(calls).toEqual(specs.map(spec => ['scenarioJobSubmit', { spec }]));
    for (const spec of [
      { ...specs[0], background: 'blue' },
      { ...specs[0], maskArtifactId: 'mask' },
      { ...specs[0], markup: 'https://example.com/overlay.png' },
      { ...specs[0], markupArtifactId: 'overlay' },
      { ...specs[2], frameCount: 17 },
      { ...specs[2], frameDurationMs: 19 },
      { ...specs[2], outputFormat: 'png' },
      { ...specs[0], svg: { model: 'hidden-backend' } },
    ]) await expect(dispatchElectronLocalAppCommand({ host: localAppHost(calls), command, payload: { spec } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(3);
  });

  it('forwards one typed control map via MediaInputItem and rejects malformed or retired control fields', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = {
      type: 'image-generate',
      prompt: 'yellow cup',
      negativePrompt: '',
      size: '1024x1024',
      aspectRatio: '',
      quality: '',
      style: '',
      inputs: [{
        role: 'control',
        mediaKind: 'image',
        ref: { artifactId: 'owned-control' },
        attributes: { controlType: 'canny', strength: 0.75 },
      }],
    };
    await dispatchElectronLocalAppCommand({ host: localAppHost(calls), command, payload: { spec } });
    expect(calls).toEqual([['scenarioJobSubmit', { spec }]]);
    for (const invalid of [
      { ...spec, inputs: [{ role: 'control', mediaKind: 'image', ref: { artifactId: 'owned-control' }, attributes: { controlType: 'unknown' } }] },
      { ...spec, inputs: [{ role: 'control', mediaKind: 'image', ref: { artifactId: 'owned-control' }, attributes: { controlType: 'canny', strength: 3 } }] },
      { ...spec, inputs: [{ role: 'control', mediaKind: 'image', ref: { artifactId: 'owned-control' }, attributes: { controlType: 'canny', path: 'C:/private.png' } }] },
      { ...spec, controlImage: { imageArtifactId: 'owned-control', type: 4, strength: 0.75 } },
    ]) {
      await expect(dispatchElectronLocalAppCommand({ host: localAppHost(calls), command, payload: { spec: invalid } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(1);
  });

  it('admits one bounded artifact-owned image reference via inputs and rejects malformed or retired carriers', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = {
      type: 'image-generate', prompt: 'edit the portrait', negativePrompt: '',
      size: '', aspectRatio: '', quality: '', style: '',
      inputs: [{ role: 'reference', mediaKind: 'image', ref: { artifactId: 'artifact-image-source-1' } }],
    };

    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command, payload: { spec },
    })).resolves.toEqual({ job: null, asset: null });
    expect(calls).toEqual([['scenarioJobSubmit', { spec }]]);

    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command, payload: {
        spec: { ...spec, referenceImages: ['https://example.com/reference.png'] },
      },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command, payload: {
        spec: { ...spec, inputs: [{ role: 'reference', mediaKind: 'image', ref: { artifactId: ' artifact-image-source-1' } }] },
      },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command, payload: {
        spec: { ...spec, inputs: [{ role: 'reference', mediaKind: 'image', ref: { artifactId: 'artifact\u007fimage-source-1' } }] },
      },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(calls).toHaveLength(1);
  });

  it('admits 3 ordered MediaInputItem references + mask + n=16, speech-transcribe routePolicy local-only, and rejects retired media keys including localOnly, renderOptions and audioSource', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const imageSpec = {
      type: 'image-generate',
      prompt: 'compose three references with a mask',
      negativePrompt: '',
      n: 16,
      size: '1024x1024',
      aspectRatio: '1:1',
      quality: 'high',
      style: '',
      inputs: [
        { role: 'reference', mediaKind: 'image', ref: { artifactId: 'ref-1' } },
        { role: 'reference', mediaKind: 'image', ref: { artifactId: 'ref-2' } },
        { role: 'reference', mediaKind: 'image', ref: { httpsUrl: 'https://assets.example.test/ref-3.png' } },
        { role: 'mask', mediaKind: 'image', ref: { artifactId: 'mask-1' } },
      ],
    };
    await dispatchElectronLocalAppCommand({ host: localAppHost(calls), command, payload: { spec: imageSpec } });
    expect(calls[0]).toEqual(['scenarioJobSubmit', { spec: imageSpec }]);

    const transcribeSpec = {
      type: 'speech-transcribe',
      mimeType: 'audio/wav',
      language: 'en',
      prompt: '',
      responseFormat: '',
      inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'meeting-audio-1' } }],
    };
    await dispatchElectronLocalAppCommand({
      host: localAppHost(calls),
      command,
      payload: { spec: transcribeSpec, routePolicy: 'local-only', selection: { slotId: 'dictation' } },
    });
    expect(calls[1]).toEqual(['scenarioJobSubmit', {
      spec: transcribeSpec,
      routePolicy: 'local-only',
      selection: { slotId: 'dictation' },
    }]);

    const retiredLocalTranscribe = {
      type: 'local-speech-transcribe',
      mimeType: 'audio/wav',
      language: 'en',
      prompt: '',
      responseFormat: '',
      inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'meeting-audio-1' } }],
    };

    for (const invalid of [
      { ...imageSpec, n: 17 },
      { ...imageSpec, renderOptions: { steps: '28' } },
      { ...imageSpec, referenceImages: ['https://example.test/image.png'] },
      { ...imageSpec, referenceImageArtifactId: 'other' },
      { ...imageSpec, referenceImageArtifactIds: ['foreground', 'background'] },
      { ...imageSpec, mask: 'https://example.test/mask.png' },
      { ...imageSpec, maskArtifactId: 'mask-1' },
      { ...imageSpec, markupArtifactId: 'markup-1' },
      { ...imageSpec, controlImage: { imageArtifactId: 'c1', type: 4 } },
      { ...imageSpec, responseFormat: 'b64_json' },
      { ...transcribeSpec, localOnly: true },
      { ...transcribeSpec, localOnly: 'yes' },
      { ...transcribeSpec, audioSource: { type: 'bytes', bytes: new Uint8Array([1, 2, 3]) } },
      retiredLocalTranscribe,
      { ...retiredLocalTranscribe, localOnly: false },
    ]) {
      await expect(dispatchElectronLocalAppCommand({ host: localAppHost(calls), command, payload: { spec: invalid } }))
        .rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(2);
  });

  it('admits only the canonical video seed range', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = {
      type: 'video-generate', prompt: 'draw a moon', negativePrompt: '', mode: 't2v', inputs: [],
      options: { resolution: '720p', ratio: '16:9', seed: -1 },
    };

    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command, payload: { spec },
    })).resolves.toEqual({ job: null, asset: null });
    expect(calls).toEqual([['scenarioJobSubmit', { spec }]]);
    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command,
      payload: { spec: { ...spec, options: { ...spec.options, seed: 4_294_967_296 } } },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls), command,
      payload: { spec: { ...spec, content: [] } },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('carries 51 canonical video MediaInputItem references and automatic duration through the Electron trust boundary', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = {
      type: 'video-generate', prompt: '', negativePrompt: '', mode: 'i2v-reference',
      inputs: Array.from({ length: 51 }, (_, i) => ({ role: 'reference', mediaKind: 'image', ref: { artifactId: `owned-${i}` } })),
      options: { resolution: '480p', ratio: 'adaptive', durationSeconds: -1, generateAudio: false, watermark: false },
    };
    const host = { ...localAppHost(calls), scenarioJobSubmit: async (input: unknown) => { calls.push(input); throw new NimiElectronLocalAppHostError('upstream-failed', false); } };
    await expect(dispatchElectronLocalAppCommand({ host, command, payload: { spec } })).rejects.toMatchObject({ reasonCode: 'upstream-failed' });
    expect(calls).toEqual([{ spec }]);
    for (const invalidSpec of [
      { ...spec, inputs: Array.from({ length: 65 }, (_, i) => ({ role: 'reference', mediaKind: 'image', ref: { artifactId: `owned-${i}` } })) },
      { ...spec, options: { ...spec.options, durationSeconds: -2 } },
      { ...spec, content: [] },
    ]) {
      await expect(dispatchElectronLocalAppCommand({ host, command, payload: { spec: invalidSpec } })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(1);
  });

  it('keeps the exact Runtime voice reason through the standard-shell envelope', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerNimiElectronRuntimeBridge({
      appId: 'nimi.thirdparty.fixture',
      runtimeEndpoint: 'local-app-protected-carrier-only',
      allowedOrigins: ['http://localhost:1430'],
      ipcMain,
      createGrpcClient: () => { throw new Error('ordinary gRPC must not be constructed'); },
      standardShellHost: {
        capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
        localAppHost: {
          ...localAppHost(calls),
          scenarioJobSubmit: async () => {
            throw new NimiElectronLocalAppHostError('ai-voice-target-model-mismatch', false);
          },
        },
      },
    });

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
      payload: { payload: { spec: {
        type: 'speech-synthesize', text: 'hello', language: '', audioFormat: '', emotion: '',
        voiceRef: { type: 'voice-asset', id: 'voice-asset-1' },
        timingMode: 'none', voiceRenderHints: null,
      } } },
    })).rejects.toMatchObject({
      code: 'invalid-payload',
      reasonCode: 'ai-voice-target-model-mismatch',
      details: { retryable: false },
    });
  });

  it('forwards structured execution diagnostic through Electron IPC error envelope', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    const diagnostic = {
      layer: 'upstream_or_engine' as const,
      dialect: 'openai.images',
      field: 'inputs[2]',
      upstreamStatus: 422,
      upstreamCode: 'invalid_image_input',
      upstreamMessage: 'Unsupported reference format',
      retryable: false,
    };
    registerNimiElectronRuntimeBridge({
      appId: 'nimi.thirdparty.fixture',
      runtimeEndpoint: 'local-app-protected-carrier-only',
      allowedOrigins: ['http://localhost:1430'],
      ipcMain,
      createGrpcClient: () => { throw new Error('ordinary gRPC must not be constructed'); },
      standardShellHost: {
        capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
        localAppHost: {
          ...localAppHost(calls),
          scenarioJobSubmit: async () => {
            throw new NimiElectronLocalAppHostError('ai-media-spec-invalid', false, {}, diagnostic);
          },
        },
      },
    });

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'],
      payload: { payload: { spec: { type: 'image-generate', prompt: 'draw a tree' } } },
    })).rejects.toMatchObject({
      reasonCode: 'ai-media-spec-invalid',
      diagnostic,
      details: { retryable: false, diagnostic },
    });
  });

  it('admits only canonical voice-create sources via inputs[] and rejects legacy referenceAudio and voice identities', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const referenceAudio = {
      type: 'voice-create', creationSource: 'reference-audio',
      inputs: [{ role: 'reference', mediaKind: 'audio', ref: { artifactId: 'owned-ref-audio' } }],
      languageHints: ['en'], preferredName: 'Reference Voice', text: '',
    };
    const textDescription = {
      type: 'voice-create', creationSource: 'text-description',
      instructionText: 'A calm, warm voice.', previewText: 'Hello.',
      language: 'en', preferredName: 'Designed Voice',
    };

    for (const spec of [referenceAudio, textDescription]) {
      await expect(dispatchElectronLocalAppCommand({
        host: localAppHost(calls), command, payload: { spec },
      })).resolves.toEqual({ job: null, asset: null });
    }
    expect(calls).toEqual([
      ['scenarioJobSubmit', { spec: referenceAudio }],
      ['scenarioJobSubmit', { spec: textDescription }],
    ]);

    for (const spec of [
      { ...referenceAudio, type: 'voice-clone' },
      { ...textDescription, type: 'voice-design' },
      { ...referenceAudio, creationSource: 'text-description' },
      { type: 'voice-create', creationSource: 'reference-audio', referenceAudio: { type: 'bytes', bytes: new Uint8Array([1, 2]) }, referenceAudioMime: 'audio/wav', languageHints: ['en'], preferredName: 'Legacy', text: '' },
    ]) {
      await expect(dispatchElectronLocalAppCommand({
        host: localAppHost(calls), command, payload: { spec },
      })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    expect(calls).toHaveLength(2);
  });

  it('admits canonical inputs[] speech-transcribe and forwards normalized validatedRecord while rejecting retired audioSource', async () => {
    const calls: unknown[] = [];
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'];
    const spec = {
      type: 'speech-transcribe',
      mimeType: 'audio/wav',
      inputs: [{ role: 'source', ref: { artifactId: 'owned-recording-1' } }],
    };
    await expect(dispatchElectronLocalAppCommand({
      host: localAppHost(calls),
      command,
      payload: { spec },
    })).resolves.toEqual({ job: null, asset: null });
    expect(calls).toEqual([['scenarioJobSubmit', {
      spec: {
        type: 'speech-transcribe',
        mimeType: 'audio/wav',
        language: '',
        prompt: '',
        responseFormat: '',
        inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: 'owned-recording-1' } }],
      },
    }]]);

    for (const invalid of [
      { type: 'speech-transcribe', mimeType: 'audio/wav', language: '', prompt: '', responseFormat: '', audioSource: { type: 'bytes', bytes: new Uint8Array([1, 2, 3]) } },
      { type: 'speech-transcribe', mimeType: 'audio/wav', language: '', prompt: '', responseFormat: '', inputs: [] },
    ]) {
      await expect(dispatchElectronLocalAppCommand({
        host: localAppHost(calls), command, payload: { spec: invalid },
      })).rejects.toMatchObject({
        reasonCode: 'invalid-payload',
      });
    }
    expect(calls).toHaveLength(1);
  });

  it('routes ABC score upload and rejects MIME or authority expansion', async () => {
    const calls: unknown[] = [];
    const host = localAppHost(calls);
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.artifactUpload'];
    await expect(dispatchElectronLocalAppCommand({
      host, command, payload: { bytes: new Uint8Array([1, 2]), mimeType: 'text/vnd.abc' },
    })).resolves.toEqual({ artifactId: 'artifact-upload-1', sizeBytes: 2, mimeType: 'text/vnd.abc' });
    expect(calls).toEqual([['artifactUpload', { bytes: new Uint8Array([1, 2]), mimeType: 'text/vnd.abc' }]]);
    await expect(dispatchElectronLocalAppCommand({
      host, command, payload: { bytes: [1, 2], mimeType: 'text/vnd.abc' },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host, command, payload: { bytes: new Uint8Array([1]), mimeType: 'video/webm' },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host, command, payload: { bytes: new Uint8Array([1]), mimeType: 'text/vnd.abc', appId: 'forged' },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('admits AIC commands through the registered local-app capability set', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'],
      payload: { payload: { spec: { type: 'text-embed', inputs: ['hello'] } } },
    })).resolves.toEqual({ output: { type: 'text-embed', vectors: [[0.1]], spaceId: 'space-test-1' }, traceId: 'trace-1' });
    expect(calls).toEqual([['scenarioExecute', { spec: { type: 'text-embed', inputs: ['hello'] } }]]);
  });

  it('routes read-only App AIConfig without accepting renderer input', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigGet'],
      payload: { payload: {} },
    })).resolves.toMatchObject({ config: { capabilities: [] }, revision: '0' });
    expect(calls).toEqual([['aiConfigGet']]);
  });

  it('routes only the two exact WorldCore operations without a renderer method selector', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreList'],
      payload: { payload: { take: 20, visibility: 'private' } },
    })).resolves.toEqual([{ id: 'world-1' }]);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreCreate'],
      payload: { payload: {
        core: {},
        lorebookDeclaration: { identityBaseSetting: 'A test world.', rolePlacements: [], worldRules: [] },
        origin: { kind: 'manual' },
        visibility: 'private',
      } },
    })).resolves.toEqual({ id: 'world-2' });
    expect(calls).toEqual([
      ['realmWorldCoreList', { take: 20, visibility: 'private' }],
      ['realmWorldCoreCreate', {
        core: {},
        lorebookDeclaration: { identityBaseSetting: 'A test world.', rolePlacements: [], worldRules: [] },
        origin: { kind: 'manual' },
        visibility: 'private',
      }],
    ]);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmWorldCoreList'],
      payload: { payload: { methodId: 'WorldCoreController_listWorldCores' } },
    })).rejects.toMatchObject({ code: 'invalid-payload' });
  });

  it('routes only the five exact owner PersonaCharacter operations', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    const lorebookDeclaration = {
      identity: 'Owner PersonaCharacter acceptance',
      behavior: ['Stay practical.'],
      speaking: ['Speak clearly.'],
      immutableBoundaries: ['Do not invent source facts.'],
      relationshipPostures: [],
    };
    const create = {
      worldId: 'world-1', visibility: 'private', origin: { kind: 'manual' }, lorebookDeclaration, profile: {},
    };
    const replace = { personaCharacterId: 'persona-1', baseContentHash: 'a'.repeat(64), baseContentRevision: 0, ...create };
    const { baseContentRevision, ...hashOnly } = replace;
    const { baseContentHash, ...revisionOnly } = replace;
    for (const bad of [hashOnly, revisionOnly, { ...replace, baseContentRevision: -1 }]) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterReplace'], payload: { payload: bad },
      })).rejects.toMatchObject({ code: 'invalid-payload' });
    }
    for (const field of [{ baseContentHash }, { baseContentRevision }]) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterCreate'], payload: { payload: { ...create, ...field } },
      })).rejects.toMatchObject({ code: 'invalid-payload' });
    }
    await invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterListOwned'],
      payload: { payload: { worldId: 'world-1', visibility: 'private', afterId: 'persona-0', take: 50 } },
    });
    await invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterGetOwned'],
      payload: { payload: { personaCharacterId: 'persona-1' } },
    });
    await invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterCreate'],
      payload: { payload: create },
    });
    await invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterReplace'],
      payload: { payload: replace },
    });
    await invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterDelete'],
      payload: { payload: { personaCharacterId: 'persona-1' } },
    });
    expect(calls).toEqual([
      ['realmPersonaCharacterListOwned', { worldId: 'world-1', visibility: 'private', afterId: 'persona-0', take: 50 }],
      ['realmPersonaCharacterGetOwned', { personaCharacterId: 'persona-1' }],
      ['realmPersonaCharacterCreate', create],
      ['realmPersonaCharacterReplace', {
        personaCharacterId: 'persona-1',
        body: {
          baseContentHash: 'a'.repeat(64), baseContentRevision: 0, worldId: 'world-1', visibility: 'private',
          origin: { kind: 'manual' }, lorebookDeclaration, profile: {},
        },
      }],
      ['realmPersonaCharacterDelete', { personaCharacterId: 'persona-1' }],
    ]);
    for (const forbidden of [
      { scope: 'owned' },
      { methodId: 'WorldCoreController_listPersonaCharacters' },
      { token: 'secret' },
    ]) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterListOwned'],
        payload: { payload: forbidden },
      })).rejects.toMatchObject({ code: 'invalid-payload' });
    }
  });

  it('routes the bounded authoritative Realm Chat list operation', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmChatList'],
      payload: { payload: { cursor: 'chat-0', limit: 20 } },
    })).resolves.toEqual({ items: [], nextCursor: null });
    expect(calls).toEqual([['realmChatList', { cursor: 'chat-0', limit: 20 }]]);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmChatList'],
      payload: { payload: { limit: 51 } },
    })).rejects.toMatchObject({ code: 'invalid-payload' });
  });

  it('keeps PersonaCharacter canonical reason and standard-shell code identical', async () => {
    for (const reasonCode of [
      'capability-unavailable', 'invalid-input', 'session-invalid', 'access-denied',
      'owner-authority-missing', 'not-found', 'content-conflict', 'realm-unavailable',
      'rate-limited', 'upstream-failed', 'contract-invalid', 'request-too-large', 'response-too-large',
    ]) {
      const host = {
        realmPersonaCharacterGetOwned: async () => {
          throw new NimiElectronLocalAppHostError(reasonCode, false);
        },
      } as never;
      await expect(dispatchElectronLocalAppCommand({
        host,
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.realmPersonaCharacterGetOwned'],
        payload: { personaCharacterId: 'persona-1' },
      })).rejects.toMatchObject({ code: reasonCode, reasonCode });
    }
  });

  it('routes the exact minimal Agent reference catalog', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentReferenceList'],
      payload: {},
    })).resolves.toEqual([{
      agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      displayName: 'Agent One',
      avatarUrl: null,
    }]);
    expect(calls).toEqual([['agentReferenceList']]);
  });

  it('reaches all nine conversation operations and the transcription cancel action but preserves typed failures', async () => {
    const requests = [
      ['local-app.conversationOpen', { agentHandle: 'lash_one' }],
      ['local-app.conversationSendTurn', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', requestId: 'request-1', parts: [{ kind: 'text', text: 'hello' }] }],
      ['local-app.conversationAttachmentUpload', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', mimeType: 'image/png', bytes: new Uint8Array([1]) }],
      ['local-app.conversationArtifactRead', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', artifactId: 'artifact-1' }],
      ['local-app.conversationVoiceTranscribe', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', requestId: 'voice-request-1', mimeType: 'audio/webm', audioBytes: new Uint8Array([1]) }],
      ['local-app.conversationVoiceTranscribe', { action: 'cancel', requestId: 'voice-request-1' }],
      ['local-app.conversationVoiceRender', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1', messageId: 'message-1', requestId: 'voice-render-request-1' }],
      ['local-app.conversationInterruptTurn', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1' }],
      ['local-app.conversationSubscribe', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1' }],
      ['local-app.conversationSnapshot', { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1' }],
    ] as const;
    for (const [operation, payload] of requests) {
      const ipcMain = new FakeIpcMain();
      const calls: unknown[] = [];
      registerBridge(ipcMain, calls);
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS[operation],
        payload: { payload },
      })).rejects.toMatchObject({
        code: 'capability-unavailable',
        reasonCode: 'local-app-operation-unavailable',
      });
      expect(calls).toHaveLength(1);
    }
  });

  it('routes embodiment snapshot and pull subscription without renderer or authority sideband', async () => {
    const calls: unknown[] = [];
    const host = {
      embodimentSnapshot: async (input: unknown) => {
        calls.push(['snapshot', input]);
        return { sequence: '1', observedAt: { seconds: '1', nanos: 0 }, provenance: 'runtime_agent_owner', activity: null, emotion: null, posture: null, voiceTiming: null };
      },
      embodimentSubscribe: async (input: unknown) => {
        calls.push(['subscribe', input]);
        return { streamId: 'embodiment-1' };
      },
      realtimeStreamNext: async (input: unknown) => {
        calls.push(['next', input]);
        return { completed: false, event: { sequence: '2' } };
      },
      realtimeStreamClose: async (input: unknown) => {
        calls.push(['close', input]);
        return { closed: true };
      },
    } as never;
    const scope = { agentHandle: `agent_ref_${'A'.repeat(43)}`, conversationAnchorId: 'anchor-1' };
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSnapshot'], payload: scope,
    })).resolves.toMatchObject({ sequence: '1' });
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
      payload: { ...scope, afterSequence: '0' },
    })).resolves.toEqual({ subscriptionId: 'embodiment-1' });
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
      payload: { action: 'next', subscriptionId: 'embodiment-1' },
    })).resolves.toEqual({ subscriptionId: 'embodiment-1', completed: false, event: { sequence: '2' } });
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
      payload: { action: 'cancel', subscriptionId: 'embodiment-1' },
    })).resolves.toEqual({ subscriptionId: 'embodiment-1', closed: true });
    expect(calls).toEqual([
      ['snapshot', scope],
      ['subscribe', { ...scope, afterSequence: '0' }],
      ['next', { streamId: 'embodiment-1' }],
      ['close', { streamId: 'embodiment-1' }],
    ]);
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'],
      payload: { ...scope, afterSequence: '18446744073709551616' },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSnapshot'],
      payload: { ...scope, audioClock: 1 },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
  });

  it('routes the canonical Agent configuration operations through the protected host', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    registerBridge(ipcMain, calls);
    const requests = [
      ['local-app.sharedAgentAIConfigGet', {}],
      ['local-app.sharedAgentAIConfigOverwrite', { expectedRevision: '0', capabilities: [] }],
      ['local-app.sharedAgentAIConfigLocalOptions', { kind: 'local-loadouts', capabilityContract: 'text.generate', search: '' }],
      ['local-app.sharedAgentAIConfigLocalOptions', { kind: 'preset-voices', capabilityContract: '', search: '' }],
      ['local-app.sharedAgentAIConfigLocalOptions', { kind: 'voice-assets', capabilityContract: '', search: '' }],
      ['local-app.agentManagerSnapshot', { agentHandle: handle, conversationAnchorId: 'anchor-1' }],
      ['local-app.agentAutonomySnapshot', { agentHandle: handle }],
      ['local-app.agentUpdateAutonomy', {
        agentHandle: handle, expectedAutonomyRevision: '2', intent: { enabled: true },
      }],
      ['local-app.agentPresentationSnapshot', { agentHandle: handle }],
      ['local-app.agentPresentationReadAsset', { agentHandle: handle, assetRef: 'vrm_0123456789ab' }],
      ['local-app.agentCommitPresentation', {
        agentHandle: handle,
        expectedPresentationRevision: '0',
        intent: { defaultVoiceReference: 'preset_voice_id:serena', expectedPresetConfigRevision: '32' },
        importedAssets: [],
      }],
      ['local-app.agentMemoryInspect', { agentHandle: handle, limit: 2, pageToken: 'opaque-page-2' }],
      ['local-app.agentMemoryCorrect', { agentHandle: handle, memoryId: 'memory-1', correctedContent: 'corrected' }],
      ['local-app.agentMemoryForget', { agentHandle: handle, memoryIds: ['memory-1'], confirmed: true }],
      ['local-app.agentMemorySwitch', { agentHandle: handle, enabled: false }],
      ['local-app.agentMemoryDelete', { agentHandle: handle, confirmed: true }],
    ] as const;
    for (const [operation, payload] of requests) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS[operation],
        payload: { payload },
      })).resolves.toBeDefined();
    }
    for (const intent of [
      { expectedPresetConfigRevision: '1' },
      { defaultVoiceReference: 'voice_asset_id:other', expectedPresetConfigRevision: '32' },
      { defaultVoiceReference: 'preset_voice_id:serena', expectedPresetConfigRevision: '0' },
      { defaultVoiceReference: 'preset_voice_id:serena', presetVoiceTarget: { modelId: 'injected' } },
    ]) await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentCommitPresentation'],
      payload: { payload: { ...requests[10][1], intent } },
    })).rejects.toThrow();
    expect(calls).toEqual([
      ['sharedAgentAIConfigGet'],
      ['sharedAgentAIConfigOverwrite', { expectedRevision: '0', capabilities: [] }],
      ['sharedAgentAIConfigLocalOptions', { kind: 'local-loadouts', capabilityContract: 'text.generate', search: '' }],
      ['sharedAgentAIConfigLocalOptions', { kind: 'preset-voices', capabilityContract: '', search: '' }],
      ['sharedAgentAIConfigLocalOptions', { kind: 'voice-assets', capabilityContract: '', search: '' }],
      ['agentManagerSnapshot', { agentHandle: handle, conversationAnchorId: 'anchor-1' }],
      ['agentAutonomySnapshot', { agentHandle: handle }],
      ['agentUpdateAutonomy', {
        agentHandle: handle, expectedAutonomyRevision: '2', intent: { enabled: true },
      }],
      ['agentPresentationSnapshot', { agentHandle: handle }],
      ['agentPresentationReadAsset', { agentHandle: handle, assetRef: 'vrm_0123456789ab' }],
      ['agentCommitPresentation', requests[10][1]],
      ['agentMemoryInspect', { agentHandle: handle, limit: 2, pageToken: 'opaque-page-2' }],
      ['agentMemoryCorrect', { agentHandle: handle, memoryId: 'memory-1', correctedContent: 'corrected' }],
      ['agentMemoryForget', { agentHandle: handle, memoryIds: ['memory-1'], confirmed: true }],
      ['agentMemorySwitch', { agentHandle: handle, enabled: false }],
      ['agentMemoryDelete', { agentHandle: handle, confirmed: true }],
    ]);

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigGet'],
      payload: { payload: { agentHandle: handle } },
    })).rejects.toMatchObject({ code: 'invalid-payload' });
    expect(calls).toHaveLength(16);

    for (const payload of [
      { kind: 'preset-voices', capabilityContract: 'audio.synthesize', search: '' },
      { kind: 'preset-voices', capabilityContract: '', search: 'serena' },
      { kind: 'preset-voices', capabilityContract: '', connectorRef: 'forbidden', search: '' },
      { kind: 'voice-assets', capabilityContract: 'audio.synthesize', search: '' },
      { kind: 'voice-assets', capabilityContract: '', search: 'voice' },
    ]) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.sharedAgentAIConfigLocalOptions'],
        payload: { payload },
      })).rejects.toMatchObject({ code: 'invalid-payload' });
    }
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigLocalOptions'],
      payload: { payload: { kind: 'preset-voices', capabilityContract: '', search: '' } },
    })).resolves.toBeDefined();
    expect(calls.at(-1)).toEqual(['aiConfigLocalOptions', {
      kind: 'preset-voices', capabilityContract: '', search: '',
    }]);
    expect(calls).toHaveLength(17);
    for (const payload of [
      { kind: 'preset-voices', capabilityContract: 'audio.synthesize', search: '' },
      { kind: 'preset-voices', capabilityContract: '', search: 'serena' },
      { kind: 'preset-voices', capabilityContract: '', connectorRef: 'forbidden', search: '' },
    ]) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.aiConfigLocalOptions'],
        payload: { payload },
      })).rejects.toMatchObject({ code: 'invalid-payload' });
    }
    expect(calls).toHaveLength(17);
  });

  it('allows an explicit refresh only for cloud targets on the App and shared Agent channels', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    const query = { kind: 'cloud-targets', capabilityContract: 'text.generate', connectorRef: 'selected', search: 'new' };
    for (const operation of ['local-app.aiConfigLocalOptions', 'local-app.sharedAgentAIConfigLocalOptions'] as const) {
      const send = (payload: unknown) => invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS[operation], payload: { payload },
      });
      await send(query);
      await send({ ...query, refreshLive: true });
      await expect(send({ ...query, refreshLive: 1 })).rejects.toMatchObject({ code: 'invalid-payload' });
      await expect(send({ ...query, refreshLive: true, endpoint: 'no' })).rejects.toMatchObject({ code: 'invalid-payload' });
      await expect(send({ kind: 'cloud-connectors', capabilityContract: 'text.generate', search: '', refreshLive: true }))
        .rejects.toMatchObject({ code: 'invalid-payload' });
    }
    expect(calls).toEqual(['aiConfigLocalOptions', 'sharedAgentAIConfigLocalOptions'].flatMap((method) => [
      [method, query], [method, { ...query, refreshLive: true }],
    ]));
  });

  it('admits External AIConfig options and overwrite routes while rejecting forbidden or unknown fields', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);

    const validOptions = [
      ['local-app.aiConfigLocalOptions', 'aiConfigLocalOptions', { kind: 'external-executors', capabilityContract: 'image.generate', search: '' }],
      ['local-app.aiConfigLocalOptions', 'aiConfigLocalOptions', { kind: 'external-executors', capabilityContract: 'text.generate', search: 'ollama' }],
      ['local-app.aiConfigLocalOptions', 'aiConfigLocalOptions', { kind: 'external-targets', capabilityContract: 'image.generate', executorRef: 'exec-comfy-1', search: '' }],
      ['local-app.aiConfigLocalOptions', 'aiConfigLocalOptions', { kind: 'external-targets', capabilityContract: 'text.embed', executorRef: 'exec-ollama-1', search: 'nomic' }],
      ['local-app.sharedAgentAIConfigLocalOptions', 'sharedAgentAIConfigLocalOptions', { kind: 'external-executors', capabilityContract: 'text.generate', search: '' }],
      ['local-app.sharedAgentAIConfigLocalOptions', 'sharedAgentAIConfigLocalOptions', { kind: 'external-targets', capabilityContract: 'text.generate', executorRef: 'exec-ollama-1', search: 'qwen' }],
    ] as const;
    for (const [operation, method, payload] of validOptions) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS[operation],
        payload: { payload },
      })).resolves.toBeDefined();
      expect(calls.at(-1)).toEqual([method, payload]);
    }
    expect(calls).toHaveLength(validOptions.length);

    for (const operation of ['local-app.aiConfigLocalOptions', 'local-app.sharedAgentAIConfigLocalOptions'] as const) {
      for (const payload of [
        { kind: 'external-executors', capabilityContract: '', search: '' },
        { kind: 'external-executors', capabilityContract: 'image.generate', executorRef: 'exec-1', search: '' },
        { kind: 'external-executors', capabilityContract: 'image.generate', connectorRef: 'conn-1', search: '' },
        { kind: 'external-targets', capabilityContract: 'image.generate', search: '' },
        { kind: 'external-targets', capabilityContract: 'image.generate', executorRef: '', search: '' },
        { kind: 'external-targets', capabilityContract: 'image.generate', executorRef: ' exec-1 ', search: '' },
        { kind: 'external-targets', capabilityContract: 'image.generate', executorRef: 'exec-1', connectorRef: 'conn-1', search: '' },
        { kind: 'external-targets', capabilityContract: 'image.generate', executorRef: 'exec-1', search: '', extra: 'x' },
      ]) {
        await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
          command: NIMI_STANDARD_SHELL_COMMANDS[operation],
          payload: { payload },
        })).rejects.toMatchObject({ code: 'invalid-payload' });
      }
    }
    expect(calls).toHaveLength(validOptions.length);

    const validCapabilities = [
      {
        capabilityContract: 'image.generate',
        requiredFeatures: [],
        route: { oneofKind: 'external', external: { executorRef: 'exec-comfy-1', targetRef: 'target-sdxl' } },
      },
      {
        capabilityContract: 'text.generate',
        requiredFeatures: ['streaming'],
        route: { oneofKind: 'local', local: {} },
      },
      {
        capabilityContract: 'text.embed',
        requiredFeatures: [],
        route: {
          oneofKind: 'cloud',
          cloud: {
            connectorRef: 'conn-1',
            target: {
              provider: 'openai',
              modelId: 'text-embedding-3-large',
              wireDialect: 'openai.embeddings',
              targetSource: 'catalog',
            },
          },
        },
      },
    ];
    for (const [operation, method] of [
      ['local-app.aiConfigOverwrite', 'aiConfigOverwrite'],
      ['local-app.sharedAgentAIConfigOverwrite', 'sharedAgentAIConfigOverwrite'],
    ] as const) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS[operation],
        payload: { payload: { expectedRevision: '3', capabilities: validCapabilities } },
      })).resolves.toBeDefined();
      expect(calls.at(-1)).toEqual([method, { expectedRevision: '3', capabilities: validCapabilities }]);
    }
    const callsAfterValid = calls.length;

    const invalidCapabilityLists = [
      [{ capabilityContract: 'text.embed', requiredFeatures: [], route: { oneofKind: 'cloud', cloud: { connectorRef: 'conn-1', implementation: { implementationId: 'impl-1', driverId: 'driver-1', driverDialect: 'openai' } } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { executorRef: 'exec-1', targetRef: 'target-1', targetRevision: '1' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { executorRef: 'exec-1', targetRef: 'target-1', baseUrl: 'http://127.0.0.1:8188' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { executorRef: 'exec-1', targetRef: 'target-1', apiPromptJson: '{}' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { executorRef: 'exec-1', targetRef: 'target-1', bearerToken: 'secret' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { executorRef: 'exec-1', targetRef: 'target-1', extra: 'nope' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { executorRef: 'exec-1' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { targetRef: 'target-1' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'external', external: { executorRef: ' exec-1', targetRef: 'target-1' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], defaults: { baseUrl: 'http://127.0.0.1:8188' }, route: { oneofKind: 'external', external: { executorRef: 'exec-1', targetRef: 'target-1' } } }],
      [{ capabilityContract: 'image.generate', requiredFeatures: [], route: { oneofKind: 'unknown', external: { executorRef: 'exec-1', targetRef: 'target-1' } } }],
    ];
    for (const operation of ['local-app.aiConfigOverwrite', 'local-app.sharedAgentAIConfigOverwrite'] as const) {
      for (const capabilities of invalidCapabilityLists) {
        await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
          command: NIMI_STANDARD_SHELL_COMMANDS[operation],
          payload: { payload: { expectedRevision: '3', capabilities } },
        })).rejects.toMatchObject({ code: 'invalid-payload' });
      }
    }
    expect(calls).toHaveLength(callsAfterValid);
  });

  it('defaults and bounds opaque Memory pagination selectors before protected carriage', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    const handle = 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    registerBridge(ipcMain, calls);

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryInspect'],
      payload: { payload: { agentHandle: handle } },
    })).resolves.toBeDefined();
    expect(calls).toEqual([['agentMemoryInspect', {
      agentHandle: handle,
      limit: 100,
      pageToken: '',
    }]]);

    for (const payload of [
      { agentHandle: handle, limit: 0, pageToken: '' },
      { agentHandle: handle, limit: 101, pageToken: '' },
      { agentHandle: handle, limit: 1, pageToken: ' bad ' },
      { agentHandle: handle, limit: 1, pageToken: 'x'.repeat(1025) },
      { agentHandle: handle, limit: 1, pageToken: '', ownerUserId: 'forbidden' },
    ]) {
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentMemoryInspect'],
        payload: { payload },
      })).rejects.toMatchObject({ code: 'invalid-payload' });
    }
    expect(calls).toHaveLength(1);
  });

  it('does not register the retired shared Agent AI profile operations', async () => {
    for (const command of [
      'nimi.shell.localApp.sharedAgentAIProfilePreview',
      'nimi.shell.localApp.sharedAgentAIProfileApply',
    ]) {
      const ipcMain = new FakeIpcMain();
      const calls: unknown[] = [];
      registerBridge(ipcMain, calls);
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command,
        payload: { payload: {} },
      })).rejects.toMatchObject({ code: 'capability-unavailable' });
      expect(calls).toEqual([]);
    }
  });

  it('surfaces unclassified Runtime failures without matching the trust-failure branch', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerNimiElectronRuntimeBridge({
      appId: 'nimi.thirdparty.fixture',
      runtimeEndpoint: 'local-app-protected-carrier-only',
      allowedOrigins: ['http://localhost:1430'],
      ipcMain,
      createGrpcClient: () => { throw new Error('ordinary gRPC must not be constructed'); },
      standardShellHost: {
        capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
        localAppHost: {
          ...localAppHost(calls),
          conversationSendTurn: async () => {
            throw new NimiElectronLocalAppHostError(
              'runtime-service-error-unclassified',
              false,
              { grpc_status_code: '13' },
            );
          },
        },
      },
    });

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSendTurn'],
      payload: {
        payload: {
          agentHandle: 'lash_one',
          conversationAnchorId: 'anchor-1',
          requestId: 'request-1',
          parts: [{ kind: 'text', text: 'hello' }],
        },
      },
    })).rejects.toMatchObject({
      code: 'runtime-service-error-unclassified',
      reasonCode: 'runtime-service-error-unclassified',
      details: { reasonMetadata: { grpc_status_code: '13' } },
    });
  });

  it('cancels a bounded conversation event pump through the subscribe lifecycle command', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    let completeNext: (() => void) | undefined;
    const host = {
      ...localAppHost(calls),
      conversationSubscribe: async (input: unknown) => {
        calls.push(['conversationSubscribe', input]);
        return { streamId: 'conversation-1' };
      },
      conversationStreamNext: async (input: unknown) => {
        calls.push(['conversationStreamNext', input]);
        await new Promise<void>((resolve) => { completeNext = resolve; });
        return { completed: true };
      },
      conversationStreamClose: async (input: unknown) => {
        calls.push(['conversationStreamClose', input]);
        completeNext?.();
        return { closed: true };
      },
    };
    registerNimiElectronRuntimeBridge({
      appId: 'nimi.thirdparty.fixture',
      runtimeEndpoint: 'local-app-protected-carrier-only',
      allowedOrigins: ['http://localhost:1430'],
      ipcMain,
      createGrpcClient: () => { throw new Error('ordinary gRPC must not be constructed'); },
      standardShellHost: {
        capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
        localAppHost: host,
      },
    });
    const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSubscribe'];
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command,
      payload: { payload: { agentHandle: 'lash_one', conversationAnchorId: 'anchor-1' } },
    })).resolves.toEqual({
      subscriptionId: 'conversation-1',
      eventName: 'local-app-conversation.conversation-1',
    });
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command,
      payload: { payload: { action: 'cancel', subscriptionId: 'conversation-1' } },
    })).resolves.toEqual({ subscriptionId: 'conversation-1', closed: true });
    expect(calls).toContainEqual(['conversationStreamClose', { streamId: 'conversation-1' }]);
  });

  it('routes app-private storage through the protected host without generic filesystem fallback', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
      payload: { payload: { relativePath: 'agent-chat/state.json', value: { version: 2 } } },
    })).resolves.toEqual({ value: { version: 2 }, sizeBytes: 13 });
    expect(calls).toContainEqual(['storageWriteJson', {
      relativePath: 'agent-chat/state.json', value: { version: 2 },
    }]);

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['storage.assetReveal'],
      payload: { payload: { relativePath: 'media/music/run.wav' } },
    })).resolves.toEqual({ revealed: true });
    expect(calls).toContainEqual(['assetReveal', { relativePath: 'media/music/run.wav' }]);

    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'],
      payload: { payload: { relativePath: '../escape.json' } },
    })).rejects.toMatchObject({ code: 'invalid-payload', reasonCode: 'invalid-payload' });
  });

  it('hard-rejects legacy conversation attachment residue before the carrier', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSendTurn'],
      payload: {
        payload: {
          agentHandle: 'lash_one',
          conversationAnchorId: 'anchor-1',
          requestId: 'request-1',
          parts: [{ kind: 'text', text: 'hello' }],
          attachments: [{ artifactId: 'artifact_01J', displayName: 'photo.png' }],
        },
      },
    })).rejects.toMatchObject({ code: 'invalid-payload' });
    expect(calls).toEqual([]);
  });

  it('rejects empty conversation text before invoking the protected host', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
      command: NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSendTurn'],
      payload: {
        payload: {
          agentHandle: 'lash_one',
          conversationAnchorId: 'anchor-1',
          requestId: 'request-1',
          parts: [{ kind: 'text', text: '' }],
        },
      },
    })).rejects.toMatchObject({ code: 'invalid-payload' });
    expect(calls).toEqual([]);
  });

  it('does not register Local App artifact operations', async () => {
    for (const command of [
      'nimi.shell.localApp.artifactPut',
      'nimi.shell.localApp.artifactReadBytes',
    ]) {
      const ipcMain = new FakeIpcMain();
      const calls: unknown[] = [];
      registerBridge(ipcMain, calls);
      await expect(invokeBridge(ipcMain, createInvokeEvent().event, {
        command,
        payload: { payload: {} },
      })).rejects.toMatchObject({ code: 'capability-unavailable' });
      expect(calls).toEqual([]);
    }
  });
});

describe('Electron synchronous Scenario call control', () => {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioExecute'];
  const decideSpec = {
    type: 'text-decide',
    state: { json: '{"token":"bishop","account":{"owner":"white"}}' },
    questions: [
      { id: 'pin', instructions: { text: 'Is the bishop pinned?' }, kind: 'boolean' },
      { id: 'move', instructions: { json: '["Pick a move"]' }, kind: 'choice', candidates: [{ id: 'e4' }, { id: 'd4', description: { text: 'Queen pawn' } }] },
    ],
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const cancelableHost = (seen: Array<{ input: unknown; signal?: AbortSignal }>) => ({
    ...localAppHost([]),
    scenarioExecute: (input: unknown, options?: { signal?: AbortSignal }) => {
      seen.push({ input, signal: options?.signal });
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new NimiElectronLocalAppHostError('canceled', false)));
      });
    },
  });

  it('routes an exact text decision and cancels only the correlated call of the same sender', async () => {
    const seen: Array<{ input: unknown; signal?: AbortSignal }> = [];
    const host = cancelableHost(seen);
    const senderA = {};
    const senderB = {};
    const pending = dispatchElectronLocalAppCommand({
      host, command, sender: senderA, payload: { spec: decideSpec, callId: 'call-1', timeoutMs: 2_000 },
    });
    await settle();
    // App JSON keys are canonical text content, never renderer authority fields.
    expect(seen[0]?.input).toEqual({ spec: decideSpec, timeoutMs: 2_000 });
    await expect(dispatchElectronLocalAppCommand({
      host, command, sender: senderA, payload: { spec: decideSpec, callId: 'call-1' },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    await expect(dispatchElectronLocalAppCommand({
      host, command, sender: senderB, payload: { action: 'cancel', callId: 'call-1' },
    })).resolves.toEqual({ callId: 'call-1', canceled: false });
    expect(seen[0]?.signal?.aborted).toBe(false);
    await expect(dispatchElectronLocalAppCommand({
      host, command, sender: senderA, payload: { action: 'cancel', callId: 'call-1' },
    })).resolves.toEqual({ callId: 'call-1', canceled: true });
    expect(seen[0]?.signal?.aborted).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: 'upstream-failed', reasonCode: 'canceled' });
    await expect(dispatchElectronLocalAppCommand({
      host, command, sender: senderA, payload: { action: 'cancel', callId: 'call-1' },
    })).resolves.toEqual({ callId: 'call-1', canceled: false });
  });

  it('rejects inexact call envelopes and non-canonical decisions before the protected Host', async () => {
    const seen: Array<{ input: unknown; signal?: AbortSignal }> = [];
    const host = cancelableHost(seen);
    for (const payload of [
      { spec: decideSpec, callId: 'bad id' },
      { spec: decideSpec, callId: 'x'.repeat(129) },
      { spec: decideSpec, timeoutMs: 0 },
      { spec: decideSpec, timeoutMs: 120_001 },
      { spec: decideSpec, requestId: 'renderer-native-id' },
      { action: 'cancel', callId: 'call-1', spec: decideSpec },
      { action: 'cancel' },
      { spec: { ...decideSpec, state: { json: '{"token": "bishop"}' } } },
      { spec: { ...decideSpec, state: { json: { token: 'bishop' } } } },
      { spec: { ...decideSpec, questions: [] } },
    ]) {
      await expect(dispatchElectronLocalAppCommand({ host, command, payload })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    }
    await expect(dispatchElectronLocalAppCommand({
      host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.scenarioJobSubmit'], payload: { spec: decideSpec },
    })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(seen).toEqual([]);
  });

  it('registers the cancel handle before the Host operation gate admits the call', async () => {
    const seen: Array<{ input: unknown; signal?: AbortSignal }> = [];
    const host = cancelableHost(seen);
    let open: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const operationGate = async <T,>(operation: () => Promise<T>) => { await gate; return operation(); };
    const pending = dispatchElectronLocalAppCommand({
      host, command, operationGate, payload: { spec: { type: 'text-embed', inputs: ['hello'] }, callId: 'queued-1' },
    });
    await expect(dispatchElectronLocalAppCommand({
      host, command, payload: { action: 'cancel', callId: 'queued-1' },
    })).resolves.toEqual({ callId: 'queued-1', canceled: true });
    open?.();
    await expect(pending).rejects.toMatchObject({ reasonCode: 'canceled' });
    expect(seen).toEqual([]);
  });

  it('cancels every outstanding renderer call when session resources are invalidated', async () => {
    const seen: Array<{ input: unknown; signal?: AbortSignal }> = [];
    const host = cancelableHost(seen);
    const correlated = dispatchElectronLocalAppCommand({ host, command, sender: {}, payload: { spec: decideSpec, callId: 'call-1' } });
    const uncorrelated = dispatchElectronLocalAppCommand({ host, command, payload: { spec: { type: 'text-embed', inputs: ['hello'] } } });
    await settle();
    await invalidateElectronLocalAppCommandResources(host as never);
    await expect(correlated).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await expect(uncorrelated).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    expect(seen.map(({ signal }) => signal?.aborted)).toEqual([true, true]);
  });

  it('carries the renderer correlation through the registered IPC bridge', async () => {
    const ipcMain = new FakeIpcMain();
    const calls: unknown[] = [];
    registerBridge(ipcMain, calls);
    const { event } = createInvokeEvent();
    await expect(invokeBridge(ipcMain, event, {
      command, payload: { payload: { spec: { type: 'text-embed', inputs: ['hello'] }, callId: 'ipc-1', timeoutMs: 1_000 } },
    })).resolves.toEqual({ output: { type: 'text-embed', vectors: [[0.1]], spaceId: 'space-test-1' }, traceId: 'trace-1' });
    expect(calls).toEqual([['scenarioExecute', { spec: { type: 'text-embed', inputs: ['hello'] }, timeoutMs: 1_000 }]]);
    await expect(invokeBridge(ipcMain, event, {
      command, payload: { payload: { action: 'cancel', callId: 'ipc-1' } },
    })).resolves.toEqual({ callId: 'ipc-1', canceled: false });
  });
});

function registerBridge(ipcMain: FakeIpcMain, calls: unknown[]) {
  registerNimiElectronRuntimeBridge({
    appId: 'nimi.thirdparty.fixture',
    runtimeEndpoint: 'local-app-protected-carrier-only',
    allowedOrigins: ['http://localhost:1430'],
    ipcMain,
    createGrpcClient: () => { throw new Error('ordinary gRPC must not be constructed'); },
    standardShellHost: {
      capabilitySetRef: NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
      localAppHost: localAppHost(calls),
    },
  });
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

function localAppHost(calls: unknown[]) {
  return {
    sessionStatus: async () => ({ state: 'ready', reasonCode: 'action-executed', retryable: false }),
    aiConfigGet: async () => {
      calls.push(['aiConfigGet']);
      return {
        config: { owner: { owner: { oneofKind: 'app', app: { appId: 'app.example' } } }, capabilities: [] },
        revision: '0', effectiveSelections: [],
      };
    },
    aiConfigOverwrite: async (input: unknown) => { calls.push(['aiConfigOverwrite', input]); return {}; },
    aiConfigLocalOptions: async (input: unknown) => { calls.push(['aiConfigLocalOptions', input]); return {}; },
    aiConfigSeedFromAccountDefault: async (input: unknown) => {
      calls.push(['aiConfigSeedFromAccountDefault', input]);
      return { seededSlots: ['default'], missingSlots: [] };
    },
    aiConfigDeleteSlot: async (input: unknown) => {
      calls.push(['aiConfigDeleteSlot', input]);
      return { outcome: 'deleted', revision: '1' };
    },
    textTurnSubscribe: async (input: unknown) => {
      calls.push(['textTurnSubscribe', input]);
      return { streamId: 'text-turn-1' };
    },
    textTurnStreamNext: async () => ({ completed: true }),
    textTurnStreamClose: async () => ({ closed: true }),
    scenarioExecute: async (input: unknown) => {
      calls.push(['scenarioExecute', input]);
      return { output: { type: 'text-embed', vectors: [[0.1]], spaceId: 'space-test-1' }, traceId: 'trace-1' };
    },
    scenarioJobSubmit: async (input: unknown) => {
      calls.push(['scenarioJobSubmit', input]);
      return { job: null, asset: null };
    },
    scenarioJobGet: async () => ({ job: {} }),
    scenarioJobSubscribe: async () => ({ streamId: 'scenario-job-1' }),
    scenarioJobStreamNext: async () => ({ completed: true }),
    scenarioJobStreamClose: async () => ({ closed: true }),
    scenarioJobCancel: async () => ({ job: {} }),
    artifactRead: async () => ({ bytes: new Uint8Array([1]), mimeType: 'image/png', sizeBytes: 1 }),
    artifactUpload: async (input: unknown) => {
      calls.push(['artifactUpload', input]);
      return { artifactId: 'artifact-upload-1', sizeBytes: 2, mimeType: 'text/vnd.abc' };
    },
    voiceAssetsList: async () => ({ assets: [], nextPageToken: '' }),
    voiceAssetsDelete: async () => ({ deleted: true }),
    realmWorldCoreList: async (input: unknown) => {
      calls.push(['realmWorldCoreList', input]);
      return [{ id: 'world-1' }];
    },
    realmWorldCoreCreate: async (input: unknown) => {
      calls.push(['realmWorldCoreCreate', input]);
      return { id: 'world-2' };
    },
    realmPersonaCharacterListOwned: async (input: unknown) => {
      calls.push(['realmPersonaCharacterListOwned', input]);
      return [];
    },
    realmPersonaCharacterGetOwned: async (input: unknown) => {
      calls.push(['realmPersonaCharacterGetOwned', input]);
      return {};
    },
    realmPersonaCharacterCreate: async (input: unknown) => {
      calls.push(['realmPersonaCharacterCreate', input]);
      return {};
    },
    realmPersonaCharacterReplace: async (input: unknown) => {
      calls.push(['realmPersonaCharacterReplace', input]);
      return {};
    },
    realmPersonaCharacterDelete: async (input: unknown) => {
      calls.push(['realmPersonaCharacterDelete', input]);
      return { personaCharacterId: 'persona-1', deleted: true };
    },
    realmChatList: async (input: unknown) => {
      calls.push(['realmChatList', input]);
      return { items: [], nextCursor: null };
    },
    storageReadJson: async (input: unknown) => { calls.push(['storageReadJson', input]); return { value: { version: 1 }, sizeBytes: 13 }; },
    storageWriteJson: async (input: unknown) => { calls.push(['storageWriteJson', input]); return { value: { version: 2 }, sizeBytes: 13 }; },
    storageRemoveJson: async (input: unknown) => { calls.push(['storageRemoveJson', input]); return { removed: true }; },
    assetReveal: async (input: unknown) => { calls.push(['assetReveal', input]); return { revealed: true }; },
    agentReferenceList: async () => {
      calls.push(['agentReferenceList']);
      return [{
        agentHandle: 'agent_ref_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        displayName: 'Agent One',
        avatarUrl: null,
      }];
    },
    sharedAgentAIConfigGet: async () => {
      calls.push(['sharedAgentAIConfigGet']);
      return {
        config: { owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } }, capabilities: [] },
        revision: '0', effectiveSelections: [],
      };
    },
    sharedAgentAIConfigOverwrite: async (input: unknown) => {
      calls.push(['sharedAgentAIConfigOverwrite', input]);
      return {
        outcome: 'committed',
        config: { owner: { owner: { oneofKind: 'runtimeLocalAgentSubsystem', runtimeLocalAgentSubsystem: {} } }, capabilities: [] },
        revision: '1', effectiveSelections: [], reasonCode: 'REASON_CODE_UNSPECIFIED',
      };
    },
    sharedAgentAIConfigLocalOptions: async (input: unknown) => {
      calls.push(['sharedAgentAIConfigLocalOptions', input]);
      return { kind: 'local-loadouts', options: [], truncated: false };
    },
    agentManagerSnapshot: async (input: unknown) => {
      calls.push(['agentManagerSnapshot', input]);
      return { life: {revision:'1',current:null,recent:[],future:[],nextCheckAt:null,waitReason:''},
        lifecycleStatus: 'active', executionState: 'idle', statusText: '', currentEmotion: '',
        source: null, context: null, actionAvailability: managerActionAvailability(),
      };
    },
    agentAutonomySnapshot: async (input: unknown) => {
      calls.push(['agentAutonomySnapshot', input]);
      return { enabled: false, config: null, usedTokensInWindow: 0, budgetExhausted: false, autonomyRevision: '1' };
    },
    agentUpdateAutonomy: async (input: unknown) => {
      calls.push(['agentUpdateAutonomy', input]);
      return { enabled: true, config: null, usedTokensInWindow: 0, budgetExhausted: false, autonomyRevision: '2' };
    },
    agentPresentationSnapshot: async (input: unknown) => {
      calls.push(['agentPresentationSnapshot', input]);
      return { profile: null, previousProfile: null, defaultVoiceReference: '', avatarAutoplay: false, presentationRevision: '0' };
    },
    agentPresentationReadAsset: async (input: unknown) => {
      calls.push(['agentPresentationReadAsset', input]);
      return {
        assetRef: 'vrm_0123456789ab', role: 'avatar', contentFormat: 'vrm',
        fileName: 'avatar.vrm', mediaType: 'model/gltf-binary', content: new Uint8Array([1]), sha256: 'a'.repeat(64),
      };
    },
    agentCommitPresentation: async (input: unknown) => {
      calls.push(['agentCommitPresentation', input]);
      return { profile: null, previousProfile: null, defaultVoiceReference: '', avatarAutoplay: false, presentationRevision: '1' };
    },
    agentMemoryInspect: async (input: unknown) => {
      calls.push(['agentMemoryInspect', input]);
      return {
        outcome: 'ready', enabled: true, adoptionRequired: false, items: [],
        currentCount: 0, supersededCount: 0, forgottenCount: 0, nextPageToken: null,
      };
    },
    agentMemoryCorrect: async (input: unknown) => {
      calls.push(['agentMemoryCorrect', input]);
      return { outcome: 'committed', affectedMemoryIds: [], projection: null };
    },
    agentMemoryForget: async (input: unknown) => {
      calls.push(['agentMemoryForget', input]);
      return { outcome: 'forgotten', affectedMemoryIds: [], projection: null };
    },
    agentMemorySwitch: async (input: unknown) => {
      calls.push(['agentMemorySwitch', input]);
      return { outcome: 'committed', affectedMemoryIds: [], projection: null };
    },
    agentMemoryDelete: async (input: unknown) => {
      calls.push(['agentMemoryDelete', input]);
      return { outcome: 'deleted', affectedMemoryIds: [], projection: null };
    },
    agentWorkReferenceList: async () => ({}),
    agentWorkStart: async () => ({}),
    agentWorkGet: async () => ({}),
    agentWorkStatus: async () => ({}),
    agentWorkToolCallsList: async () => ({}),
    agentWorkToolResultSubmit: async () => ({}),
    agentWorkCancel: async () => ({}),
    agentWorkSubscribe: async () => ({}),
    integrationListCatalog: async () => ({}),
    integrationListConnections: async () => ({}),
    integrationInvoke: async () => ({}),
    integrationGetCall: async () => ({}),
    integrationListCalls: async () => ({}),
    integrationCancelCall: async () => ({}),
    integrationRegisterProvider: async () => ({}),
    integrationUnregisterProvider: async () => ({}),
    integrationPollProvider: async () => ({}),
    integrationCompleteProvider: async () => ({}),
    integrationGetManagement: async () => ({}),
    integrationPutConnection: async () => ({}),
    integrationRemoveConnection: async () => ({}),
    integrationSetPermission: async () => ({}),
    integrationStartConnectionSetup: async () => ({}),
    integrationGetConnectionSetup: async () => ({}),
    integrationSubmitConnectionSetup: async () => ({}),
    integrationCancelConnectionSetup: async () => ({}),
    conversationOpen: unavailable('conversationOpen', calls),
    conversationSendTurn: unavailable('conversationSendTurn', calls),
    conversationAttachmentUpload: unavailable('conversationAttachmentUpload', calls),
    conversationArtifactRead: unavailable('conversationArtifactRead', calls),
    conversationVoiceTranscribe: unavailable('conversationVoiceTranscribe', calls),
    conversationVoiceRender: unavailable('conversationVoiceRender', calls),
    conversationInterruptTurn: unavailable('conversationInterruptTurn', calls),
    conversationSubscribe: unavailable('conversationSubscribe', calls),
    conversationSnapshot: unavailable('conversationSnapshot', calls),
    conversationMessageRead: unavailable('conversationMessageRead', calls),
    displayRequest: unavailable('displayRequest', calls),
    displayReceive: unavailable('displayReceive', calls),
    embodimentSnapshot: unavailable('embodimentSnapshot', calls),
    embodimentSubscribe: unavailable('embodimentSubscribe', calls),
    conversationStreamNext: async () => ({ completed: true }),
    conversationStreamClose: async () => ({ closed: true }),
    renewTechnicalSession: async () => ({ state: 'ready' }),
  };
}

function unavailable(method: string, calls: unknown[]) {
  return async (input: unknown) => {
    calls.push([method, input]);
    throw new NimiElectronLocalAppHostError('local-app-operation-unavailable', false);
  };
}

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { dispatchElectronLocalAppCommand } from '../src/main/local-app-commands.js';
import { createNimiLocalAppEmbodimentClient } from '@nimiplatform/sdk/app';
import {
  LocalAppSessionState,
  ReasonCode,
  ScenarioJobStatus,
  ScenarioType,
} from '@nimiplatform/sdk/runtime/generated';
import {
  RequestLocalAppDisplayRequest, RequestLocalAppDisplayResponse,
  ReceiveLocalAppDisplayRequest, ReceiveLocalAppDisplayResponse,
} from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/agent_embodiment.js';
import { OpenLocalAppSessionResponse } from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/auth.js';
import {
  GetAgentPresentationAssetRequest,
  GetAgentPresentationAssetChunk,
  OpenLocalAppConversationResponse,
  AppendLocalAppAgentRealtimeInputRequest,
  AppendLocalAppAgentRealtimeInputResponse,
  RenderLocalAppConversationVoiceRequest,
  RenderLocalAppConversationVoiceResponse,
  LocalAppConversationVoiceState,
  ResolveDesktopAgentReferenceRequest,
  ResolveDesktopAgentReferenceResponse,
  TranscribeLocalAppConversationVoiceRequest,
  TranscribeLocalAppConversationVoiceResponse,
  UploadLocalAppConversationAttachmentRequest,
  UploadLocalAppConversationAttachmentResponse,
} from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/agent_service.js';
import { AppendRealtimeInputRequest, AppendRealtimeInputResponse } from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/ai_realtime.js';
import {
  ExecuteLocalAppScenarioRequest,
  ExecuteLocalAppScenarioResponse,
  GetLocalAppScenarioJobRequest,
  GetLocalAppScenarioJobResponse,
  SubmitLocalAppScenarioJobRequest,
  SubmitLocalAppScenarioJobResponse,
  AiVideoPixelFormat,
  OpenVideoSessionResponse,
  CloseVideoSessionResponse,
} from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/ai.js';
import {
  WriteLocalAppAssetRequest,
  WriteLocalAppAssetResponse,
} from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/app.js';
import {
  OpenRealmRealtimeChannelResponse,
  CloseRealmRealtimeChannelRequest,
  CloseRealmRealtimeChannelResponse,
} from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/realm_realtime.js';
import {
  RealtimeAdapterKind,
  RealtimeBackpressureState,
  RealtimeControlStatus,
  RealtimeLifecycle,
  RealtimeTerminalReason,
} from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/realtime_control.js';
import {
  NimiElectronDesktopControlHostError,
  type NimiElectronDesktopControlHost,
} from '../src/main/desktop-control-host.js';
import {
  createNimiElectronFormalAppLocalHost,
  createNimiElectronFormalAppLocalHostOwner,
} from '../src/main/formal-app-local-host.js';

function control() {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const unary = vi.fn(async (input: { methodId: string; requestBytes: Uint8Array }) => {
    calls.push(input.methodId);
    bodies.push(Array.from(input.requestBytes));
    if (input.methodId.endsWith('/OpenLocalAppSession')
      || input.methodId.endsWith('/RenewLocalAppSession')) {
      return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
        state: LocalAppSessionState.READY,
        reasonCode: ReasonCode.ACTION_EXECUTED,
        features: { modelSettings: true, localAgents: false, agentManagement: false },
        currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
      }));
    }
    if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
      return new Uint8Array();
    }
    if (input.methodId.endsWith('/ListRealmChats')) {
      return new Uint8Array();
    }
    throw new Error(`unexpected formal App method: ${input.methodId}`);
  });
  const host = {
    openAssetWriter: async () => ({ push: async () => {}, commit: async () => new Uint8Array(), abort: async () => {} }),
    accountProductUnary: unary,
  } as unknown as NimiElectronDesktopControlHost;
  return { bodies, calls, host };
}

function openedRealmChannel(channelId: string): Uint8Array {
  return OpenRealmRealtimeChannelResponse.toBinary(OpenRealmRealtimeChannelResponse.create({
    realtimeSessionId: 'realm-session-1',
    channelId,
    generation: '1',
    status: RealtimeControlStatus.create({
      realtimeSessionId: 'realm-session-1',
      channelId,
      subscriptionId: '',
      adapterKind: RealtimeAdapterKind.REALM,
      lifecycle: RealtimeLifecycle.READY,
      generation: '1',
      sequence: '0',
      correlationId: 'correlation-1',
      backpressure: RealtimeBackpressureState.NORMAL,
      bufferedItems: 0,
      bufferCapacity: 32,
      terminalReason: RealtimeTerminalReason.UNSPECIFIED,
      actionHint: '',
      occurredAt: { seconds: '1', nanos: 0 },
    }),
  }));
}

describe('Electron formal App local host', () => {
  it('preserves revision conflicts through the formal desktop command path', async () => {
    const unary = vi.fn(async ({ methodId }: { methodId: string }) => {
      if (methodId.endsWith('/UpdateLocalAppAgentLifeSpaceSettings')) {
        throw new NimiElectronDesktopControlHostError('AGENT_LIFE_SPACE_REVISION_CONFLICT', false);
      }
      if (methodId.endsWith('/UpdateLocalAppAgentConversationContext')) {
        throw new NimiElectronDesktopControlHostError('AGENT_CONVERSATION_CONTEXT_REVISION_CONFLICT', false);
      }
      if (methodId.endsWith('/UpdateLocalAppAgentAutonomy')) {
        throw new NimiElectronDesktopControlHostError('AGENT_AUTONOMY_REVISION_CONFLICT', false);
      }
      throw new Error(`unexpected method: ${methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      await expect(dispatchElectronLocalAppCommand({
        host: owner.host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentLifeSpaceUpdate'],
        payload: { expectedRevision: '2', intent: { kind: 'set-public-participation', enabled: true } },
      })).rejects.toMatchObject({
        code: 'content-conflict', reasonCode: 'AGENT_LIFE_SPACE_REVISION_CONFLICT', actionHint: 'refresh_life_space_snapshot',
      });
      await expect(dispatchElectronLocalAppCommand({
        host: owner.host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateConversationContext'],
        payload: {
          agentHandle: 'agent_ref_' + 'A'.repeat(43), conversationAnchorId: 'anchor-1',
          expectedContextRevision: '1', firstTurnSequence: '1', omitSupplementalContext: true,
        },
      })).rejects.toMatchObject({
        code: 'content-conflict', reasonCode: 'AGENT_CONVERSATION_CONTEXT_REVISION_CONFLICT', actionHint: 'refresh_conversation_context_snapshot',
      });
      await expect(dispatchElectronLocalAppCommand({
        host: owner.host, command: NIMI_STANDARD_SHELL_COMMANDS['local-app.agentUpdateAutonomy'],
        payload: { agentHandle: 'agent_ref_' + 'A'.repeat(43), expectedAutonomyRevision: '2', intent: { enabled: true } },
      })).rejects.toMatchObject({
        code: 'content-conflict', reasonCode: 'AGENT_AUTONOMY_REVISION_CONFLICT',
        actionHint: 'refresh_autonomy_snapshot', details: { retryable: false },
      });
      expect(unary).toHaveBeenCalledTimes(3);
    } finally {
      await owner.dispose();
    }
  });

  it('delivers a recall through the main process and the renderer SDK on the same display', async () => {
    const input = { action: 'poll', displayId: 'visible-one' } as const;
    const unary = async ({ methodId, requestBytes }: { methodId: string; requestBytes: Uint8Array }) => {
      expect(methodId).toBe('/nimi.runtime.v1.RuntimeAgentService/ReceiveLocalAppDisplay');
      expect(ReceiveLocalAppDisplayRequest.fromBinary(requestBytes)).toMatchObject(input);
      return ReceiveLocalAppDisplayResponse.toBinary(ReceiveLocalAppDisplayResponse.create({
        state: 'recall', displayId: input.displayId, agentHandle: 'agent_ref_' + 'a'.repeat(43),
        conversationAnchorId: 'anchor', displayName: 'Test', format: 'self', revision: '1',
      }));
    };
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      const renderer = createNimiLocalAppEmbodimentClient({
        receive: request => owner.host.displayReceive({ ...request }),
        request: async () => { throw new Error('unexpected launch'); },
        snapshot: async () => { throw new Error('unexpected snapshot'); },
        subscribe: async () => { throw new Error('unexpected subscription'); },
      });
      await expect(renderer.receive(input)).resolves.toMatchObject({
        state: 'active', recall: true, displayId: input.displayId, canPlay: false,
      });
    } finally { await owner.dispose(); }
  });

  it('sends confirmed desktop display commands through the formal carrier and launches only cold receivers', async () => {
    const requestId = 'dpr_' + 'a'.repeat(32);
    let cold = true;
    let failLaunch = false;
    let statusState = 'pending';
    const launches: string[] = [];
    const actions: string[] = [];
    const unary = vi.fn(async ({methodId, requestBytes}: { methodId: string; requestBytes: Uint8Array }) => {
      expect(methodId).toBe('/nimi.runtime.v1.RuntimeAgentService/RequestLocalAppDisplay');
      const decoded = RequestLocalAppDisplayRequest.fromBinary(requestBytes);
      actions.push(decoded.action);
      expect(decoded.requestId).toBe(requestId);
      const state = decoded.action === 'cancel-pending'
        ? (statusState === 'pending' ? 'cancelled' : statusState)
        : 'pending';
      return RequestLocalAppDisplayResponse.toBinary(RequestLocalAppDisplayResponse.create({
        requestId, state, needsLaunch: decoded.action === 'confirm' && cold,
        receivers: [{ appId: 'test.receiver', displayName: 'Receiver', source: 'installed', receiverRef: 'receiver', formats: ['vrm', 'vrma'], interactive: false }],
      }));
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
      activityLaunch: async id => {
        launches.push(id);
        return failLaunch ? { status:'failed', reason:'launch-failed' } : { status:'requested' };
      },
    });
    try {
      const input = { action: 'confirm', requestId, agentHandle: 'agent_ref_' + 'A'.repeat(43), receiverRef: '', conversationAnchorId: '' };
      await expect(owner.host.displayRequest(input)).resolves.toMatchObject({ state: 'pending', needsLaunch: true });
      cold = false;
      await expect(owner.host.displayRequest(input)).resolves.toMatchObject({ state: 'pending', needsLaunch: false });
      expect(launches).toEqual([requestId]);
      cold = true;
      failLaunch = true;
      statusState = 'pending';
      await expect(owner.host.displayRequest(input)).rejects.toMatchObject({
        reasonCode: 'runtime-service-unavailable', retryable: false,
      });
      expect(launches).toEqual([requestId, requestId]);
      expect(actions).toEqual(['confirm', 'confirm', 'confirm', 'cancel-pending']);
      expect(unary).toHaveBeenCalledTimes(4);
      // Counterexample (P1-05): if receiver already polled into prepare before ResolveDisplayLaunch ran,
      // atomic cancel-pending returns prepare WITHOUT cancelling the claimed handoff.
      statusState = 'prepare';
      await expect(owner.host.displayRequest(input)).resolves.toMatchObject({ state: 'prepare', needsLaunch: false });
      expect(actions).toEqual(['confirm', 'confirm', 'confirm', 'cancel-pending', 'confirm', 'cancel-pending']);
    } finally { await owner.dispose(); }
  });

  it('cancels only the pending request for an unavailable display source, without retrying the launch', async () => {
    const requestId = 'dpr_' + 'a'.repeat(32);
    const agentHandle = 'agent_ref_' + 'A'.repeat(43);
    const actions: string[] = [];
    const unary = vi.fn(async ({requestBytes}: { requestBytes: Uint8Array }) => {
      const request = RequestLocalAppDisplayRequest.fromBinary(requestBytes);
      expect(request).toMatchObject({ requestId, agentHandle });
      actions.push(request.action);
      const pending = request.action === 'confirm';
      return RequestLocalAppDisplayResponse.toBinary(RequestLocalAppDisplayResponse.create({
        requestId, state: pending ? 'pending' : 'cancelled', needsLaunch: pending,
      }));
    });
    const activityLaunch = vi.fn(async () => ({ status: 'unavailable', reason: 'source-unavailable' } as const));
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
      activityLaunch,
    });
    try {
      await expect(owner.host.displayRequest({
        action: 'confirm', requestId, agentHandle, receiverRef: '', conversationAnchorId: '',
      })).rejects.toMatchObject({ reasonCode: 'local-app-owner-unavailable', retryable: false });
      expect(actions).toEqual(['confirm', 'cancel-pending']);
      expect(activityLaunch).toHaveBeenCalledExactlyOnceWith(requestId);
    } finally { await owner.dispose(); }
  });

  it('continues observing when source-unavailable races with a receiver that already claimed prepare', async () => {
    const requestId = 'dpr_' + 'b'.repeat(32);
    const agentHandle = 'agent_ref_' + 'A'.repeat(43);
    const actions: string[] = [];
    const unary = vi.fn(async ({ requestBytes }: { requestBytes: Uint8Array }) => {
      const request = RequestLocalAppDisplayRequest.fromBinary(requestBytes);
      actions.push(request.action);
      const pending = request.action === 'confirm';
      return RequestLocalAppDisplayResponse.toBinary(RequestLocalAppDisplayResponse.create({
        requestId, state: pending ? 'pending' : 'prepare', needsLaunch: pending,
      }));
    });
    const activityLaunch = vi.fn(async () => ({ status: 'unavailable', reason: 'source-unavailable' } as const));
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
      activityLaunch,
    });
    try {
      await expect(owner.host.displayRequest({
        action: 'confirm', requestId, agentHandle, receiverRef: '', conversationAnchorId: '',
      })).resolves.toMatchObject({ requestId, state: 'prepare', needsLaunch: false });
      expect(actions).toEqual(['confirm', 'cancel-pending']);
    } finally { await owner.dispose(); }
  });

  it('bootstraps a fresh verified desktop carrier after failed old recovery without replaying business', async () => {
    const calls: string[] = [];
    let carrierAvailable = true;
    let bound = false;
    let rejectBusiness = false;
    let businessCalls = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ready = () => OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
      state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
    }));
    // Model the existing Runtime contract: a newly verified carrier permits
    // initial Open, while Rebind requires its own previous bound session.
    const unary = vi.fn(async (input: { methodId: string }) => {
      calls.push(input.methodId);
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        businessCalls++;
        if (rejectBusiness) throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
        return new Uint8Array();
      }
      if (!carrierAvailable) throw new NimiElectronDesktopControlHostError('runtime-service-unavailable', true);
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        if (!bound) throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
        return ready();
      }
      if (input.methodId.endsWith('/OpenLocalAppSession')) { bound = true; return ready(); }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { openAssetWriter: async () => ({ push: async () => {}, abort: async () => {} }), accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      await expect(owner.host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
      const oldWrite = await owner.host.assetWriteOpen({ relativePath: 'old-scope.txt' });
      await owner.host.assetWriteChunk({ streamId: oldWrite.streamId, bodyChunk: Uint8Array.from([1]) });
      carrierAvailable = false;
      rejectBusiness = true;
      await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'revoked' });
      expect(businessCalls).toBe(1);
      carrierAvailable = true;
      bound = false;
      await expect(owner.host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
      expect(calls.filter(method => method.endsWith('/RebindLocalAppSession'))).toHaveLength(2);
      expect(calls.filter(method => method.endsWith('/OpenLocalAppSession'))).toHaveLength(3);
      expect(businessCalls).toBe(1);
      await expect(owner.host.assetWriteChunk({ streamId: oldWrite.streamId, bodyChunk: Uint8Array.from([2]) }))
        .rejects.toMatchObject({ reasonCode: 'not-found' });
      rejectBusiness = false;
      await expect(owner.host.agentReferenceList()).resolves.toEqual([]);
      expect(businessCalls).toBe(2);
    } finally { await owner.dispose(); warn.mockRestore(); }
  });

  it.each([
    { name: 'actual revocation', rebind: 'LOCAL_APP_SESSION_REVOKED', open: 'LOCAL_APP_SESSION_REVOKED', expected: 'revoked', opens: 2 },
    { name: 'permission refusal at Rebind', rebind: 'LOCAL_APP_ACCESS_DENIED', open: undefined, expected: 'local-app-access-denied', opens: 0 },
    { name: 'permission refusal at Open', rebind: 'LOCAL_APP_SESSION_REVOKED', open: 'LOCAL_APP_ACCESS_DENIED', expected: 'local-app-access-denied', opens: 2 },
    { name: 'unclassified revoked text', rebind: undefined, open: undefined, expected: 'runtime-service-untrusted', opens: 0 },
  ])('keeps $name closed during technical recovery', async ({ rebind, open, expected, opens }) => {
    let openCalls = 0, businessCalls = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        businessCalls++;
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        if (rebind) throw new NimiElectronDesktopControlHostError(rebind, false);
        throw new Error('revoked text must not be interpreted as bootstrap evidence');
      }
      if (input.methodId.endsWith('/OpenLocalAppSession')) {
        openCalls++;
        if (open) throw new NimiElectronDesktopControlHostError(open, false);
        throw new Error('Open must not run after this denial');
      }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await expect(owner.host.sessionStatus()).rejects.toMatchObject({ reasonCode: expected });
      await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      expect(openCalls).toBe(opens);
      expect(businessCalls).toBe(1);
    } finally { await owner.dispose(); warn.mockRestore(); }
  });

  it('does not Open a replacement desktop scope until the old native unary settles', async () => {
    let finishOld!: (value: Uint8Array) => void;
    let businessCalls = 0, renewCalls = 0, rebindCalls = 0, openCalls = 0;
    const ready = () => OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
      state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
    }));
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        if (++businessCalls === 1) return new Promise<Uint8Array>(resolve => { finishOld = resolve; });
        return new Uint8Array();
      }
      if (input.methodId.endsWith('/RenewLocalAppSession')) {
        renewCalls++;
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        rebindCalls++;
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/OpenLocalAppSession')) { openCalls++; return ready(); }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      const oldRead = expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      await vi.waitFor(() => expect(finishOld).toBeTypeOf('function'));
      const renewal = expect(owner.host.renewTechnicalSession()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      expect(renewCalls).toBe(1);
      expect(rebindCalls).toBe(0);
      expect(openCalls).toBe(0);
      await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      finishOld(new Uint8Array());
      await oldRead;
      await renewal;
      expect(rebindCalls).toBe(1);
      expect(openCalls).toBe(1);
      expect(businessCalls).toBe(1);
      await expect(owner.host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
      expect(openCalls).toBe(2);
      await expect(owner.host.agentReferenceList()).resolves.toEqual([]);
      expect(businessCalls).toBe(2);
    } finally { finishOld?.(new Uint8Array()); await owner.dispose(); }
  });

  it('retries a denied initial Open only when a later technical status asks again', async () => {
    let permitOpen = false, openCalls = 0, businessCalls = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        businessCalls++;
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      if (input.methodId.endsWith('/OpenLocalAppSession')) {
        openCalls++;
        if (!permitOpen) throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
          state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
        }));
      }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await expect(owner.host.sessionStatus()).rejects.toMatchObject({ reasonCode: 'revoked' });
      expect(openCalls).toBe(2);
      permitOpen = true;
      await expect(owner.host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
      expect(openCalls).toBe(4);
      expect(businessCalls).toBe(1);
    } finally { await owner.dispose(); warn.mockRestore(); }
  });

  it.each(['agent', 'ai'] as const)('decodes %s microphone frame JSON before the typed SDK call', async (kind) => {
    const frame = Array.from({ length: 4_800 }, (_, i) => i % 256);
    const unary = vi.fn(async (input: { methodId: string; requestBytes: Uint8Array }) => {
      const decoded = kind === 'agent' ? AppendLocalAppAgentRealtimeInputRequest.fromBinary(input.requestBytes) : AppendRealtimeInputRequest.fromBinary(input.requestBytes);
      expect(decoded.input.oneofKind).toBe('audioFrame');
      if (decoded.input.oneofKind === 'audioFrame') expect(Array.from(decoded.input.audioFrame.frame)).toEqual(frame);
      const control = RealtimeControlStatus.create({ realtimeSessionId:'session', channelId:'channel', adapterKind:RealtimeAdapterKind.AI, lifecycle:RealtimeLifecycle.READY, generation:'1', sequence:'1', backpressure:RealtimeBackpressureState.NORMAL, bufferCapacity:128, occurredAt:{seconds:'1',nanos:0} });
      return kind === 'agent' ? AppendLocalAppAgentRealtimeInputResponse.toBinary(AppendLocalAppAgentRealtimeInputResponse.create({ack:{ok:true},control})) : AppendRealtimeInputResponse.toBinary(AppendRealtimeInputResponse.create({ack:{ok:true},control}));
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({appId:'nimi.desktop',control:{accountProductUnary:unary} as unknown as NimiElectronDesktopControlHost});
    const input = { realtimeSessionId:'session',generation:'1', ...(kind==='agent'?{agentHandle:'agent_ref_'+ 'a'.repeat(43)}:{}), input:{type:'audio-frame',inputTrackId:'input',utteranceId:'utterance',frameSequence:'1',frame} };
    try {
      const result = await (kind==='agent'?owner.host.agentRealtimeAppendInput(input):owner.host.aiRealtimeAppendInput(input));
      expect(result.ack).toMatchObject({ok:true});
      expect(unary).toHaveBeenCalledOnce();
      const invalid = {...input,input:{...input.input,frame:[256]}};
      await expect(kind==='agent'?owner.host.agentRealtimeAppendInput(invalid):owner.host.aiRealtimeAppendInput(invalid)).rejects.toMatchObject({reasonCode:'contract-invalid'});
      expect(unary).toHaveBeenCalledOnce();
    } finally { await owner.dispose(); }
  });
  it('keeps App-only Persona operations off the Desktop product channel', async () => {
    const unary = vi.fn();
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      for (const action of ['personaMediaStore', 'personaMediaInspect', 'personaMediaAccess', 'personaReadiness'] as const) {
        await expect(owner.host[action]({})).rejects.toMatchObject({ reasonCode: 'local-app-operation-unsupported' });
      }
      expect(unary).not.toHaveBeenCalled();
    } finally { await owner.dispose(); }
  });

  it('recovers account change on desktop without replaying the old business read', async () => {
    const calls: string[] = [];
    let businessCalls = 0;
    const unary = vi.fn(async (input: { methodId: string }) => {
      calls.push(input.methodId);
      if (input.methodId.endsWith('/OpenRealmRealtimeChannel')) {
        return OpenRealmRealtimeChannelResponse.toBinary(OpenRealmRealtimeChannelResponse.create({
          realtimeSessionId: 'old-account-session', channelId: 'old-account-channel', generation: '1',
          status: RealtimeControlStatus.create({
            realtimeSessionId: 'old-account-session', channelId: 'old-account-channel',
            adapterKind: RealtimeAdapterKind.REALM, lifecycle: RealtimeLifecycle.READY,
            generation: '1', sequence: '0', correlationId: 'old-account-correlation',
            backpressure: RealtimeBackpressureState.NORMAL, bufferCapacity: 32,
            occurredAt: { seconds: '1', nanos: 0 },
          }),
        }));
      }
      if (input.methodId.endsWith('/CloseRealmRealtimeChannel')) {
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        if (++businessCalls === 1) throw new NimiElectronDesktopControlHostError('LOCAL_APP_ACCOUNT_CHANGED', false);
        return new Uint8Array();
      }
      if (input.methodId.endsWith('/RebindLocalAppSession') || input.methodId.endsWith('/OpenLocalAppSession')) {
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
          state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
        }));
      }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      await owner.host.realmRealtimeOpen();
      await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'account-changed' });
      expect(calls).toEqual([
        '/nimi.runtime.v1.RuntimeRealmRealtimeService/OpenRealmRealtimeChannel',
        '/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentReferences',
        '/nimi.runtime.v1.RuntimeRealmRealtimeService/CloseRealmRealtimeChannel',
        '/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession',
      ]);
      await expect(owner.host.sessionStatus()).resolves.toMatchObject({ state: 'ready' });
      await expect(owner.host.agentReferenceList()).resolves.toEqual([]);
      expect(calls.filter(method => method.endsWith('/ListLocalAppAgentReferences'))).toHaveLength(2);
    } finally { await owner.dispose(); }
  });

  it('retries a failed rebind only through technical status, coalesces concurrent recovery and fences old results', async () => {
    let finishOld!: (value: Uint8Array) => void;
    let finishRebind!: () => void;
    const rebindWaiting = new Promise<void>(resolve => { finishRebind = resolve; });
    let reads = 0, rebinds = 0, opens = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ready = () => OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
      state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
    }));
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        reads++;
        if (reads === 1) return new Promise<Uint8Array>(resolve => { finishOld = resolve; });
        if (reads === 2) throw new NimiElectronDesktopControlHostError('LOCAL_APP_ACCOUNT_CHANGED', false);
        return new Uint8Array();
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        if (++rebinds === 1) throw new NimiElectronDesktopControlHostError('LOCAL_APP_SNAPSHOT_UNAVAILABLE', false, { secret: 'must-not-log' });
        await rebindWaiting;
        return ready();
      }
      if (input.methodId.endsWith('/OpenLocalAppSession')) { opens++; return ready(); }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      const old = expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      await vi.waitFor(() => expect(reads).toBe(1));
      const changed = expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'account-changed' });
      await vi.waitFor(() => expect(reads).toBe(2));
      expect(rebinds).toBe(0); // Actual old carrier must settle before scope replacement.
      finishOld(new Uint8Array());
      await old; await changed;
      expect(rebinds).toBe(1);
      expect(warn).toHaveBeenCalledExactlyOnceWith('[nimi-shell] formal App session rebind failed', { reasonCode: 'local-app-snapshot-unavailable' });
      await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      await expect(owner.host.renewTechnicalSession()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      expect(reads).toBe(2); expect(rebinds).toBe(1);

      const first = owner.host.sessionStatus(), second = owner.host.sessionStatus();
      await vi.waitFor(() => expect(rebinds).toBe(2));
      await expect(owner.host.conversationOpen({ agentHandle: `agent_ref_${'A'.repeat(43)}` })).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      expect(opens).toBe(0);
      finishRebind();
      await expect(first).resolves.toMatchObject({ state: 'ready' });
      await expect(second).resolves.toMatchObject({ state: 'ready' });
      expect(rebinds).toBe(2); expect(opens).toBe(2); expect(reads).toBe(2);
      await expect(owner.host.agentReferenceList()).resolves.toEqual([]);
      expect(reads).toBe(3);
    } finally {
      finishOld?.(new Uint8Array()); finishRebind();
      await owner.dispose(); warn.mockRestore();
    }
  });

  it('keeps the Desktop named reference resolver on the same pending-call and rebind barrier', async () => {
    let finish!: (response: Uint8Array) => void;
    let resolverCalls = 0;
    let rebindCalls = 0;
    const reference = { agentHandle: `agent_ref_${'a'.repeat(43)}`, agentBinding: `agent_binding_${'b'.repeat(43)}`, activityAgentRef: 'agr_selected', displayName: 'Selected' };
    const unary = vi.fn(async (input: { methodId: string; requestBytes: Uint8Array }) => {
      if (input.methodId.endsWith('/ResolveDesktopAgentReference')) {
        resolverCalls++;
        expect(ResolveDesktopAgentReferenceRequest.fromBinary(input.requestBytes)).toEqual({ localAgentRef: 'selected' });
        if (resolverCalls === 1) return new Promise<Uint8Array>(resolve => { finish = resolve; });
        return ResolveDesktopAgentReferenceResponse.toBinary({ reference });
      }
      if (input.methodId.endsWith('/RenewLocalAppSession')) throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      expect(input.methodId.endsWith('/RebindLocalAppSession')).toBe(true);
      rebindCalls++;
      return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({ state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED, features: { modelSettings: true, localAgents: false, agentManagement: false }, currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE }));
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({ appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost });
    const response = ResolveDesktopAgentReferenceResponse.toBinary({ reference });
    try {
      expect('resolveDesktopAgentReference' in owner.host).toBe(false);
      const scope = owner.createResourceScope();
      expect('resolveDesktopAgentReference' in scope.host).toBe(false);
      const oldRequest = expect(owner.resolveDesktopAgentReference({ localAgentRef: 'selected' })).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      await vi.waitFor(() => expect(resolverCalls).toBe(1));
      const failedRenewal = expect(owner.host.renewTechnicalSession()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      await expect(owner.resolveDesktopAgentReference({ localAgentRef: 'selected' })).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      expect(resolverCalls).toBe(1);
      expect(rebindCalls).toBe(0);
      finish(response);
      await oldRequest;
      await failedRenewal;
      expect(resolverCalls).toBe(1);
      expect(rebindCalls).toBe(1);
      await expect(owner.resolveDesktopAgentReference({ localAgentRef: 'selected' })).resolves.toEqual({ reference });
      expect(resolverCalls).toBe(2);
      await scope.dispose();
    } finally {
      finish?.(response);
      await owner.dispose();
    }
  });

  it('lets a cold Desktop reference query finish beyond the session renewal budget', async () => {
    const reference = { agentHandle: `agent_ref_${'a'.repeat(43)}`, agentBinding: `agent_binding_${'b'.repeat(43)}`, activityAgentRef: 'agr_selected', displayName: 'Selected' };
    const unary = vi.fn(async (input: { methodId: string; timeoutMs?: number; signal?: AbortSignal }) => {
      expect(input.methodId.endsWith('/ResolveDesktopAgentReference')).toBe(true);
      expect(input.timeoutMs).toBe(30_000);
      await new Promise<void>(resolve => setTimeout(resolve, 3_000));
      expect(input.signal?.aborted).toBe(false);
      return ResolveDesktopAgentReferenceResponse.toBinary({ reference });
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({ appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost });
    vi.useFakeTimers();
    try {
      const resolved = owner.resolveDesktopAgentReference({ localAgentRef: 'selected' });
      await vi.advanceTimersByTimeAsync(3_001);
      await expect(resolved).resolves.toEqual({ reference });
    } finally {
      vi.useRealTimers();
      await owner.dispose();
    }
  });

  it('rejects malformed named resolver requests before native dispatch', async () => {
    const unary = vi.fn(async () => new Uint8Array());
    const desktop = createNimiElectronFormalAppLocalHostOwner({ appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost });
    try {
      await expect(desktop.resolveDesktopAgentReference({ localAgentRef: ' selected ' })).rejects.toMatchObject({ reasonCode: 'invalid-input' });
      await expect(desktop.resolveDesktopAgentReference({ localAgentRef: 'selected', appId: 'nimi.desktop' } as never)).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
      expect(unary).not.toHaveBeenCalled();
    } finally {
      await desktop.dispose();
    }
  });

  it('preserves Runtime video generation errors on desktop owned resources', async () => {
    const runtime = control();
    const invoke = runtime.host.accountProductUnary;
    const unary = async (input: { methodId: string; requestBytes: Uint8Array }) => {
      if (input.methodId.endsWith('/OpenVideoSession')) {
        return OpenVideoSessionResponse.toBinary(OpenVideoSessionResponse.create({
          videoSessionId: 'video-1', generation: '1', maximumInFlightSubmissions: 2,
          format: { width: 1280, height: 720, pixelFormat: AiVideoPixelFormat.RGB8 },
        }));
      }
      if (input.methodId.endsWith('/CloseVideoSession')) {
        return CloseVideoSessionResponse.toBinary(CloseVideoSessionResponse.create({ closed: true }));
      }
      if (input.methodId.startsWith('/nimi.runtime.v1.RuntimeAiVideoSessionService/')) {
        throw new NimiElectronDesktopControlHostError('AI_VIDEO_SESSION_GENERATION_INVALID', false);
      }
      return invoke(input);
    };
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { ...runtime.host, accountProductUnary: unary },
    });
    const scope = owner.createResourceScope();
    try {
      await scope.host.videoSessionOpen({ referenceImageArtifactId: 'reference-1', width: 1280, height: 720, pixelFormat: 'rgb8' });
      await expect(scope.host.videoSessionRead({ videoSessionId: 'video-1', generation: '2' }))
        .rejects.toMatchObject({ reasonCode: 'AI_VIDEO_SESSION_GENERATION_INVALID' });
      expect(() => scope.host.videoSessionRead({ videoSessionId: 'not-owned', generation: '1' }))
        .toThrow('not-found');
    } finally {
      await scope.dispose();
      await owner.dispose();
    }
  });

  it.each([false, true])('cancels only the owning sender transcription (dispose: %s)', async (dispose) => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const signals: AbortSignal[] = [];
    const unary = vi.fn(async (input: { signal?: AbortSignal }) => {
      expect(input.signal).toBeDefined();
      const signal = input.signal!;
      signals.push(signal);
      markStarted();
      return new Promise<Uint8Array>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('transcription aborted')), { once: true });
      });
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    const scope = owner.createResourceScope();
    try {
      const pending = scope.host.conversationVoiceTranscribe({
        agentHandle: `agent_ref_${'A'.repeat(43)}`, conversationAnchorId: 'anchor-1',
        requestId: 'recording-1', mimeType: 'audio/webm', audioBytes: new Uint8Array([1, 2, 3]),
      });
      const rejected = expect(pending).rejects.toThrow();
      await started;
      await expect(owner.host.conversationVoiceTranscribe({ action: 'cancel', requestId: 'recording-1' }))
        .resolves.toEqual({ canceled: false });
      expect(signals[0]?.aborted).toBe(false);
      if (dispose) await scope.dispose();
      else await expect(scope.host.conversationVoiceTranscribe({ action: 'cancel', requestId: 'recording-1' }))
        .resolves.toEqual({ canceled: true });
      await rejected;
      expect(signals[0]?.aborted).toBe(true);
    } finally {
      await owner.dispose();
    }
  });

  it.each(['ready', 'failed'] as const)('preserves the canonical voice envelope for %s formal rendering', async (state) => {
    const handle = `agent_ref_${'A'.repeat(43)}`;
    const unary = vi.fn(async (input: { methodId: string; requestBytes: Uint8Array }) => {
      expect(input.methodId).toBe('/nimi.runtime.v1.RuntimeAgentService/RenderLocalAppConversationVoice');
      expect(RenderLocalAppConversationVoiceRequest.fromBinary(input.requestBytes)).toMatchObject({
        agentHandle: handle, conversationAnchorId: 'anchor-1', messageId: 'message-1', requestId: 'voice-1',
      });
      return RenderLocalAppConversationVoiceResponse.toBinary({ voice: {
        voiceId: 'voice-1', turnId: 'turn-1', messageId: 'message-1',
        state: state === 'ready' ? LocalAppConversationVoiceState.READY : LocalAppConversationVoiceState.FAILED,
        artifactId: state === 'ready' ? 'audio-1' : undefined,
        reasonCode: state === 'ready' ? ReasonCode.REASON_CODE_UNSPECIFIED : ReasonCode.AI_ROUTE_UNSUPPORTED,
        message: state === 'ready' ? undefined : 'Speech is not configured.',
      } });
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      await expect(owner.host.conversationVoiceRender({
        agentHandle: handle, conversationAnchorId: 'anchor-1', messageId: 'message-1', requestId: 'voice-1',
      })).resolves.toEqual({ voice: {
        voiceId: 'voice-1', turnId: 'turn-1', messageId: 'message-1', state,
        artifactId: state === 'ready' ? 'audio-1' : null,
        reasonCode: state === 'ready' ? null : 'AI_ROUTE_UNSUPPORTED',
        message: state === 'ready' ? null : 'Speech is not configured.',
      } });
    } finally { await owner.dispose(); }
  });

  it('carries desktop Conversation binary payloads as byte views to the SDK', async () => {
    const handle = `agent_ref_${'A'.repeat(43)}`;
    const unary = vi.fn(async (input: { methodId: string; requestBytes: Uint8Array }) => {
      if (input.methodId.endsWith('/TranscribeLocalAppConversationVoice')) {
        const request = TranscribeLocalAppConversationVoiceRequest.fromBinary(input.requestBytes);
        expect(request.audioBytes).toEqual(Uint8Array.from([1, 2, 3]));
        expect(request.mimeType).toBe('audio/webm;codecs=opus');
        return TranscribeLocalAppConversationVoiceResponse.toBinary({ text: 'spoken input' });
      }
      const request = UploadLocalAppConversationAttachmentRequest.fromBinary(input.requestBytes);
      expect(request.data).toEqual(Uint8Array.from([4, 5, 6]));
      expect(request.mimeType).toBe('image/png');
      return UploadLocalAppConversationAttachmentResponse.toBinary({ artifactId: 'image-1', expiresAt: '2026-09-10T00:00:00Z' });
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      await expect(owner.host.conversationVoiceTranscribe({
        agentHandle: handle, conversationAnchorId: 'anchor-1', requestId: 'recording-1',
        mimeType: 'audio/webm;codecs=opus', audioBytes: new Uint8Array([1, 2, 3]),
      })).resolves.toEqual({ text: 'spoken input' });
      await expect(owner.host.conversationAttachmentUpload({
        agentHandle: handle, conversationAnchorId: 'anchor-1', mimeType: 'image/png', bytes: new Uint8Array([4, 5, 6]),
      })).resolves.toMatchObject({ artifactId: 'image-1' });
      expect(unary).toHaveBeenCalledTimes(2);
      await expect(owner.host.conversationAttachmentUpload({
        agentHandle: handle, conversationAnchorId: 'anchor-1', mimeType: 'image/png', bytes: [4, 5, 6],
      })).rejects.toBeDefined();
      expect(unary).toHaveBeenCalledTimes(2);
    } finally {
      await owner.dispose();
    }
  });

  it('binds desktop standard commands to its protected formal profile', async () => {
    const runtime = control();
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control: runtime.host });

    const status = await host.sessionStatus();
    expect(status).toEqual({
      state: 'ready',
      reasonCode: 'action-executed',
      retryable: false,
      features: { modelSettings: true, localAgents: false, agentManagement: false },
      currentUser: {
        state: 'unavailable',
        value: null,
        reasonCode: 'current-user-display-unavailable',
        retryable: true,
      },
    });
    await expect(host.realmChatList({})).resolves.toEqual({ items: [], nextCursor: null });
    expect(runtime.calls).toEqual([
      '/nimi.runtime.v1.RuntimeAuthService/OpenLocalAppSession',
      '/nimi.runtime.v1.RuntimeRealmRealtimeService/ListRealmChats',
    ]);
    expect(runtime.bodies).toHaveLength(2);
  });

  it('reads committed presentation assets through the same desktop formal operation', async () => {
    const methodId = '/nimi.runtime.v1.RuntimeAgentService/GetAgentPresentationAsset';
    const handle = `agent_ref_${'A'.repeat(43)}`;
    const serverStream = vi.fn((input: { methodId: string; requestBytes: Uint8Array }) => {
      expect(input.methodId).toBe(methodId);
      expect(GetAgentPresentationAssetRequest.fromBinary(input.requestBytes)).toEqual({
        agentHandle: handle, assetRef: 'vrm_0123456789ab',
      });
      return {
        closed: Promise.resolve(), cancel() {},
        start(handlers: { onData(bytes: Uint8Array): void; onEnd(): void }) {
          const bytes = Uint8Array.of(1, 2, 3);
          const frames = [
            GetAgentPresentationAssetChunk.create({ payload: { oneofKind: 'metadata', metadata: {
              assetRef: 'vrm_0123456789ab', role: 1, contentFormat: 1, fileName: 'avatar.vrm', mediaType: 'model/gltf-binary',
              byteLength: String(bytes.byteLength), sha256: createHash('sha256').update(bytes).digest('hex'),
            } } }),
            GetAgentPresentationAssetChunk.create({ payload: { oneofKind: 'chunk', chunk: bytes } }),
          ];
          for (const frame of frames) handlers.onData(GetAgentPresentationAssetChunk.toBinary(frame));
          handlers.onEnd();
        },
      };
    });
    const controlHost = {
      accountProductServerStream: serverStream,
    } as unknown as NimiElectronDesktopControlHost;
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control: controlHost });

    await expect(host.agentPresentationReadAsset({
      agentHandle: handle,
      assetRef: 'vrm_0123456789ab',
    })).resolves.toMatchObject({
      assetRef: 'vrm_0123456789ab', role: 'avatar', contentFormat: 'vrm',
    });
    expect(serverStream).toHaveBeenCalledOnce();
  });


  it('preserves music action identity and read-only lookup through the desktop formal codec', async () => {
    const methods: string[] = [];
    const job = { jobId: 'music-job', scenarioType: ScenarioType.MUSIC_GENERATE, status: ScenarioJobStatus.SUBMITTED, traceId: 'trace-music' };
    const unary = vi.fn(async (input: { methodId: string; requestBytes: Uint8Array }) => {
      methods.push(input.methodId);
      if (input.methodId.endsWith('/SubmitLocalAppScenarioJob')) {
        const request = SubmitLocalAppScenarioJobRequest.fromBinary(input.requestBytes);
        expect(request.clientSubmissionId).toBe('music-action');
        expect(request.spec.oneofKind).toBe('musicGenerate');
        return SubmitLocalAppScenarioJobResponse.toBinary(SubmitLocalAppScenarioJobResponse.create({ job }));
      }
      expect(input.methodId).toBe('/nimi.runtime.v1.RuntimeAiService/GetLocalAppScenarioJob');
      expect(GetLocalAppScenarioJobRequest.fromBinary(input.requestBytes)).toEqual({ jobId: '', clientSubmissionId: 'music-action' });
      return GetLocalAppScenarioJobResponse.toBinary(GetLocalAppScenarioJobResponse.create({ job }));
    });
    const control = { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost;
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control });
    await host.scenarioJobSubmit({ spec: { type: 'music-generate', prompt: 'warm ballad', lyrics: 'sing this song' }, clientSubmissionId: 'music-action' });
    await expect(host.scenarioJobGet({ clientSubmissionId: 'music-action' })).resolves.toMatchObject({ job: { jobId: 'music-job' } });
    await expect(host.scenarioJobGet({ jobId: 'music-job', clientSubmissionId: 'music-action' })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(methods).toHaveLength(2);
    unary.mockRejectedValueOnce(new NimiElectronDesktopControlHostError('AI_MEDIA_IDEMPOTENCY_CONFLICT', false));
    await expect(host.scenarioJobSubmit({ spec: { type: 'music-generate', prompt: 'changed', lyrics: 'different song' }, clientSubmissionId: 'music-action' }))
      .rejects.toMatchObject({ reasonCode: 'ai-media-idempotency-conflict', retryable: false });
    expect(unary).toHaveBeenCalledTimes(3);
  });

  it('carries one text decision with caller controls through the desktop formal codec', async () => {
    const spec = {
      type: 'text-decide',
      state: { json: '{"z":1,"a":[true,null]}' },
      questions: [
        {
          id: 'mood',
          instructions: { text: 'Pick the mood.' },
          kind: 'choice',
          candidates: [{ id: 'calm' }, { id: 'tense', description: { json: '["b","a"]' } }],
        },
        { id: 'act', instructions: { json: '{"b":2,"a":1}' }, kind: 'boolean', trueCriterion: { text: 'Act now.' } },
      ],
    };
    const transports: Array<{ timeoutMs?: number; requestTimeoutMs: number; signal?: AbortSignal }> = [];
    let respond = true;
    const unary = vi.fn(async (input: {
      methodId: string;
      requestBytes: Uint8Array;
      timeoutMs?: number;
      signal?: AbortSignal;
    }) => {
      expect(input.methodId).toBe('/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario');
      const request = ExecuteLocalAppScenarioRequest.fromBinary(input.requestBytes);
      transports.push({ timeoutMs: input.timeoutMs, requestTimeoutMs: request.timeoutMs, signal: input.signal });
      expect(request.spec).toEqual({
        oneofKind: 'textDecide',
        textDecide: {
          inputs: [],
          state: { value: { oneofKind: 'json', json: '{"z":1,"a":[true,null]}' } },
          questions: [
            {
              id: 'mood',
              instructions: { value: { oneofKind: 'text', text: 'Pick the mood.' } },
              kind: { oneofKind: 'choice', choice: { candidates: [
                { id: 'calm' },
                { id: 'tense', description: { value: { oneofKind: 'json', json: '["b","a"]' } } },
              ] } },
            },
            {
              id: 'act',
              instructions: { value: { oneofKind: 'json', json: '{"b":2,"a":1}' } },
              kind: { oneofKind: 'boolean', boolean: { trueCriterion: { value: { oneofKind: 'text', text: 'Act now.' } } } },
            },
          ],
        },
      });
      if (!respond) {
        return new Promise<Uint8Array>(() => undefined);
      }
      return ExecuteLocalAppScenarioResponse.toBinary(ExecuteLocalAppScenarioResponse.create({
        output: { oneofKind: 'textDecide', textDecide: { answers: [
          { questionId: 'mood', result: { oneofKind: 'choice', choice: {
            selectedCandidateId: 'tense',
            probabilities: [{ candidateId: 'calm', probability: 0.25 }, { candidateId: 'tense', probability: 0.75 }],
          } } },
          { questionId: 'act', result: { oneofKind: 'boolean', boolean: { trueProbability: 0.6 } } },
        ] } },
        traceId: 'trace-decide',
      }));
    });
    const control = { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost;
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control });
    const caller = new AbortController();

    await expect(host.scenarioExecute({ spec, timeoutMs: 5_000 }, { signal: caller.signal })).resolves.toEqual({
      output: {
        type: 'text-decide',
        answers: [
          {
            questionId: 'mood',
            kind: 'choice',
            selectedCandidateId: 'tense',
            probabilities: [{ candidateId: 'calm', probability: 0.25 }, { candidateId: 'tense', probability: 0.75 }],
          },
          { questionId: 'act', kind: 'boolean', trueProbability: 0.6 },
        ],
      },
      traceId: 'trace-decide',
    });
    expect(transports[0]).toMatchObject({ requestTimeoutMs: 5_000, timeoutMs: 7_000 });
    expect(transports[0]?.signal).toBeInstanceOf(AbortSignal);

    unary.mockRejectedValueOnce(new NimiElectronDesktopControlHostError('AI_INPUT_LIMIT_EXCEEDED', false));
    await expect(host.scenarioExecute({ spec })).rejects.toMatchObject({
      reasonCode: 'ai-input-limit-exceeded',
      retryable: false,
    });

    respond = false;
    const aborted = expect(host.scenarioExecute({ spec }, { signal: caller.signal }))
      .rejects.toMatchObject({ reasonCode: 'canceled', retryable: false });
    await vi.waitFor(() => expect(transports).toHaveLength(2));
    expect(transports[1]?.signal?.aborted).toBe(false);
    caller.abort();
    await aborted;
    expect(transports[1]?.signal?.aborted).toBe(true);

    const timedOut = expect(host.scenarioExecute({ spec, timeoutMs: 20 }))
      .rejects.toMatchObject({ reasonCode: 'timeout', retryable: true });
    await vi.waitFor(() => expect(transports).toHaveLength(3));
    await timedOut;
    expect(transports[2]).toMatchObject({ requestTimeoutMs: 20, timeoutMs: 2_020 });
    // Runtime owns the request deadline; settling the caller must not turn it
    // into the explicit cancellation exercised above.
    expect(transports[2]?.signal?.aborted).toBe(false);
    await expect(host.scenarioExecute({ spec, extra: true })).rejects.toMatchObject({ reasonCode: 'invalid-payload' });
    expect(unary).toHaveBeenCalledTimes(4);
  });

  it('preserves a typed image artifact seed through the desktop formal codec', async () => {
    const methodId = '/nimi.runtime.v1.RuntimeAiService/GetLocalAppScenarioJob';
    const jobId = 'job-seeded-image';
    const unary = vi.fn(async (input: { methodId: string; requestBytes: Uint8Array }) => {
      expect(input.methodId).toBe(methodId);
      expect(GetLocalAppScenarioJobRequest.fromBinary(input.requestBytes)).toEqual({ jobId, clientSubmissionId: '' });
      return GetLocalAppScenarioJobResponse.toBinary(GetLocalAppScenarioJobResponse.create({
        job: {
          jobId,
          scenarioType: ScenarioType.IMAGE_GENERATE,
          status: ScenarioJobStatus.COMPLETED,
          progressPercent: 100,
          progressCurrentStep: 1,
          progressTotalSteps: 1,
          reasonCode: ReasonCode.ACTION_EXECUTED,
          artifacts: [{
            artifactId: 'artifact-seeded-image', mimeType: 'image/png',
            sizeBytes: '4', width: 1, height: 1, seed: 44,
          }],
          traceId: 'trace-seeded-image',
        },
      }));
    });
    const controlHost = {
      accountProductUnary: unary,
    } as unknown as NimiElectronDesktopControlHost;
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control: controlHost });

    await expect(host.scenarioJobGet({ jobId })).resolves.toMatchObject({
      job: { artifacts: [{ artifactId: 'artifact-seeded-image', seed: 44 }] },
    });
  });

  it('revalidates desktop session status instead of caching stale account state', async () => {
    let openCalls = 0;
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (!input.methodId.endsWith('/OpenLocalAppSession')) {
        throw new Error(`unexpected formal App method: ${input.methodId}`);
      }
      openCalls += 1;
      return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
        state: LocalAppSessionState.READY,
        reasonCode: ReasonCode.ACTION_EXECUTED,
        currentUser: {
          handle: openCalls === 1 ? '@first' : '@second',
          displayName: openCalls === 1 ? 'First' : 'Second',
        },
        features: { modelSettings: true, localAgents: false, agentManagement: false },
        currentUserReasonCode: ReasonCode.ACTION_EXECUTED,
      }));
    });
    const controlHost = {
      accountProductUnary: unary,
    } as unknown as NimiElectronDesktopControlHost;
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control: controlHost });

    await expect(host.sessionStatus()).resolves.toMatchObject({
      currentUser: { value: { handle: '@first' } },
    });
    await expect(host.sessionStatus()).resolves.toMatchObject({
      currentUser: { value: { handle: '@second' } },
    });
    expect(openCalls).toBe(2);
  });

  it('renews desktop technical session directly after bootstrap', async () => {
    const runtime = control();
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control: runtime.host });

    await host.sessionStatus();
    await host.renewTechnicalSession();

    expect(runtime.calls).toEqual([
      '/nimi.runtime.v1.RuntimeAuthService/OpenLocalAppSession',
      '/nimi.runtime.v1.RuntimeAuthService/RenewLocalAppSession',
    ]);
  });

  it('maintains an active desktop session without closing valid resources', async () => {
    vi.useFakeTimers();
    const runtime = control();
    const owner = createNimiElectronFormalAppLocalHostOwner({ appId: 'nimi.desktop', control: runtime.host });
    try {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1_000);
      expect(runtime.calls).toEqual([]);
      await owner.host.sessionStatus();
      const write = await owner.host.assetWriteOpen({
        relativePath: 'pending/session-renewal.bin', mediaType: 'application/octet-stream', overwrite: false,
      });

      await vi.advanceTimersByTimeAsync(5 * 60 * 1_000);
      expect(runtime.calls.filter((method) => method.endsWith('/RenewLocalAppSession'))).toHaveLength(1);
      await expect(owner.host.assetWriteChunk({ streamId: write.streamId, bodyChunk: Uint8Array.from([1]) }))
        .resolves.toBeDefined();

      await owner.host.renewTechnicalSession();
      await expect(owner.host.assetWriteChunk({ streamId: write.streamId, bodyChunk: Uint8Array.from([2]) }))
        .resolves.toBeDefined();
      await owner.dispose();
      await expect(owner.host.assetWriteChunk({ streamId: write.streamId, bodyChunk: Uint8Array.from([3]) }))
        .rejects.toBeDefined();
      await vi.advanceTimersByTimeAsync(5 * 60 * 1_000);
      expect(runtime.calls.filter((method) => method.endsWith('/RenewLocalAppSession'))).toHaveLength(2);
    } finally {
      await owner.dispose();
      vi.useRealTimers();
    }
  });

  it('fences the formal desktop session without replaying a business read', async () => {
    let referenceCalls = 0;
    const calls: string[] = [];
    const unary = vi.fn(async (input: { methodId: string }) => {
      calls.push(input.methodId);
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        referenceCalls += 1;
        if (referenceCalls === 1) {
          throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
        }
        return new Uint8Array();
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
          state: LocalAppSessionState.READY,
          reasonCode: ReasonCode.ACTION_EXECUTED,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
        }));
      }
      throw new Error(`unexpected formal App method: ${input.methodId}`);
    });
    const host = createNimiElectronFormalAppLocalHost({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });

    await expect(host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'revoked' });
    expect(calls).toEqual([
      '/nimi.runtime.v1.RuntimeAgentService/ListLocalAppAgentReferences',
      '/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession',
    ]);
    expect(referenceCalls).toBe(1);
    await expect(host.agentReferenceList()).resolves.toEqual([]);
    expect(referenceCalls).toBe(2);
  });

  it.each(['read', 'mutation'] as const)('drains the old desktop %s before rebind can change its admission scope', async kind => {
    let finish!: () => void;
    let scope = 'A';
    const admissionScopes: string[] = [];
    const calls: string[] = [];
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const unary = vi.fn(async (input: { methodId: string }) => {
      calls.push(input.methodId);
      if (input.methodId.endsWith('/RenewLocalAppSession')) {
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        scope = 'B';
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
          state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
        }));
      }
      // Model a native request accepted into a queue but not yet admitted by
      // Runtime. Its read or side effect occurs only after that queue releases.
      await waiting;
      admissionScopes.push(scope);
      return input.methodId.endsWith('/OpenLocalAppConversation')
        ? OpenLocalAppConversationResponse.toBinary({ conversationAnchorId: 'old-anchor' })
        : new Uint8Array();
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    const host = owner.host;
    try {
      const pending = kind === 'mutation'
        ? host.conversationOpen({ agentHandle: `agent_ref_${'a'.repeat(43)}` })
        : host.agentReferenceList();
      const rejected = expect(pending).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      const failedRenewal = expect(host.renewTechnicalSession()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      await expect(host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      expect(calls.filter(method => method.endsWith('/RebindLocalAppSession'))).toHaveLength(0);
      expect(admissionScopes).toEqual([]);
      expect(scope).toBe('A');
      finish();
      await rejected;
      await failedRenewal;
      expect(admissionScopes).toEqual(['A']);
      expect(scope).toBe('B');
      expect(calls.filter(method => method.endsWith('/RebindLocalAppSession'))).toHaveLength(1);
      await expect(host.agentReferenceList()).resolves.toEqual([]);
      expect(admissionScopes).toEqual(['A', 'B']);
    } finally {
      finish();
      await owner.dispose();
    }
  });

  it('waits for the desktop native unary after its SDK caller has already canceled', async () => {
    let finish!: () => void;
    let scope = 'A';
    const admissionScopes: string[] = [];
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/ExecuteLocalAppScenario')) {
        await waiting;
        admissionScopes.push(scope);
        return ExecuteLocalAppScenarioResponse.toBinary(ExecuteLocalAppScenarioResponse.create({}));
      }
      if (input.methodId.endsWith('/RenewLocalAppSession')) {
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        scope = 'B';
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
          state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
        }));
      }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      const caller = new AbortController();
      const canceled = expect(owner.host.scenarioExecute({ spec: {
        type: 'text-decide', state: { json: '{}' },
        questions: [{ id: 'act', instructions: { text: 'Act?' }, kind: 'boolean', trueCriterion: { text: 'Act now.' } }],
      } }, { signal: caller.signal })).rejects.toMatchObject({ reasonCode: 'canceled' });
      await vi.waitFor(() => expect(unary).toHaveBeenCalledTimes(1));
      caller.abort();
      await canceled;
      const failedRenewal = expect(owner.host.renewTechnicalSession()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      expect(scope).toBe('A');
      expect(unary).toHaveBeenCalledTimes(2);
      finish();
      await failedRenewal;
      expect(admissionScopes).toEqual(['A']);
      expect(scope).toBe('B');
    } finally {
      finish();
      await owner.dispose();
    }
  });

  it('does not drain an active desktop business call for normal renewal', async () => {
    let finish!: (bytes: Uint8Array) => void;
    const pending = new Promise<Uint8Array>(resolve => { finish = resolve; });
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/OpenLocalAppConversation')) return pending;
      if (input.methodId.endsWith('/RenewLocalAppSession')) return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
        state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
        features: { modelSettings: true, localAgents: false, agentManagement: false },
        currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
      }));
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      const opening = owner.host.conversationOpen({ agentHandle: `agent_ref_${'a'.repeat(43)}` });
      await expect(owner.host.renewTechnicalSession()).resolves.toMatchObject({ state: 'ready' });
      finish(OpenLocalAppConversationResponse.toBinary({ conversationAnchorId: 'same-scope' }));
      await expect(opening).resolves.toMatchObject({ conversationAnchorId: 'same-scope' });
      expect(unary).toHaveBeenCalledTimes(2);
    } finally {
      finish(OpenLocalAppConversationResponse.toBinary({ conversationAnchorId: 'same-scope' }));
      await owner.dispose();
    }
  });

  it('shutdown releases a conversation that is still waiting for registration', async () => {
    let confirm!: () => void;
    const closed = new Promise<void>(resolve => { confirm = resolve; });
    const start = vi.fn();
    const cancel = vi.fn(() => confirm());
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: {
        accountProductServerStream: () => ({ start, cancel, closed }),
      } as unknown as NimiElectronDesktopControlHost,
    });
    const opening = owner.host.conversationSubscribe({
      agentHandle: 'agent_ref_' + 'a'.repeat(43), conversationAnchorId: 'pending',
    });
    const rejected = expect(opening).rejects.toThrow();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    await owner.shutdown('process-exit');
    await rejected;
    expect(cancel).toHaveBeenCalled();
  });

  it('cancels a pending formal pull before draining and does not require native onEnd', async () => {
    const cancelStream = vi.fn();
    const startStream = vi.fn(({ onReady }: { onReady(): void }) => onReady());
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/RenewLocalAppSession')) {
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      expect(input.methodId.endsWith('/RebindLocalAppSession')).toBe(true);
      expect(cancelStream).toHaveBeenCalled();
      return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
        state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
        features: { modelSettings: true, localAgents: false, agentManagement: false },
        currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
      }));
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: {
        accountProductUnary: unary,
        accountProductServerStream: () => ({ start: startStream, cancel: cancelStream, closed: Promise.resolve() }),
      } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      const opened = await owner.host.conversationSubscribe({
        agentHandle: `agent_ref_${'a'.repeat(43)}`, conversationAnchorId: 'old-anchor',
      });
      const pending = owner.host.conversationStreamNext({ streamId: opened.streamId });
      const rejected = expect(pending).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      await vi.waitFor(() => expect(startStream).toHaveBeenCalledOnce());
      await expect(owner.host.renewTechnicalSession()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await rejected;
      expect(unary).toHaveBeenCalledTimes(2);
    } finally {
      await owner.dispose();
    }
  });

  it.each([true, false])('keeps desktop stream Open before rebind until native Close confirms (%s)', async confirmed => {
    let releaseOpen!: () => void;
    let confirmClose!: () => void;
    let rejectClose!: (error: Error) => void;
    let settleClosed!: () => void;
    let failClosed!: (error: Error) => void;
    const nativeOpen = new Promise<void>(resolve => { releaseOpen = resolve; });
    const nativeClose = new Promise<void>((resolve, reject) => { confirmClose = resolve; rejectClose = reject; });
    const closed = new Promise<void>((resolve, reject) => { settleClosed = resolve; failClosed = reject; });
    let scope = 'A';
    let opened = false;
    let canceled = false;
    let closeRequested = false;
    const admissionScopes: string[] = [];
    const closeNative = vi.fn(() => {
      if (closeRequested) return;
      closeRequested = true;
      void nativeClose.then(settleClosed, failClosed);
    });
    const startStream = vi.fn(() => {
      void nativeOpen.then(() => {
        // This models the native Open reaching Runtime only after leaving its
        // queue. A model stream must still be admitted in A, never in B.
        admissionScopes.push(scope);
        opened = true;
        if (canceled) closeNative();
      });
    });
    const cancelStream = vi.fn(() => {
      canceled = true;
      if (opened) closeNative();
    });
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/RenewLocalAppSession')) {
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      expect(input.methodId.endsWith('/RebindLocalAppSession')).toBe(true);
      scope = 'B';
      return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
        state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED,
        features: { modelSettings: true, localAgents: false, agentManagement: false },
        currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
      }));
    });
    const streamFactory = vi.fn((input: { methodId: string }) => {
      expect(input.methodId.endsWith('/StreamLocalAppTextTurn')).toBe(true);
      return { start: startStream, cancel: cancelStream, closed };
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: {
        accountProductUnary: unary,
        accountProductServerStream: streamFactory,
      } as unknown as NimiElectronDesktopControlHost,
    });
    try {
      const subscription = await owner.host.textTurnSubscribe({ messages: [{ role: 'user', text: 'queued model turn' }] });
      const next = owner.host.textTurnStreamNext({ streamId: subscription.streamId });
      const oldRejected = expect(next).rejects.toMatchObject({ reasonCode: 'session-invalid' });
      await vi.waitFor(() => expect(startStream).toHaveBeenCalledOnce());
      const failedRenewal = expect(owner.host.renewTechnicalSession()).rejects.toMatchObject({ reasonCode: 'revoked' });
      await vi.waitFor(() => expect(cancelStream).toHaveBeenCalled());
      await oldRejected;
      expect(scope).toBe('A');
      expect(unary).toHaveBeenCalledTimes(1);
      expect(admissionScopes).toEqual([]);
      releaseOpen();
      await vi.waitFor(() => expect(closeNative).toHaveBeenCalled());
      expect(scope).toBe('A');
      expect(unary).toHaveBeenCalledTimes(1);
      expect(admissionScopes).toEqual(['A']);
      if (confirmed) {
        confirmClose();
        await failedRenewal;
        expect(scope).toBe('B');
        expect(unary).toHaveBeenCalledTimes(2);
      } else {
        rejectClose(new Error('native cancellation confirmation unavailable'));
        await failedRenewal;
        await expect(owner.host.sessionStatus()).rejects.toMatchObject({ reasonCode: 'runtime-service-untrusted' });
        await expect(owner.host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
        expect(scope).toBe('A');
        expect(unary).toHaveBeenCalledTimes(1);
      }
    } finally {
      releaseOpen();
      confirmClose();
      await owner.dispose();
    }
  });

  it('rejects business requests during formal rebind instead of queuing them into the new scope', async () => {
    let entered!: () => void; let finish!: () => void; let calls = 0;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        entered(); await waiting;
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({ state: LocalAppSessionState.READY, reasonCode: ReasonCode.ACTION_EXECUTED, features: { modelSettings: true, localAgents: false, agentManagement: false }, currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE }));
      }
      if (input.methodId.endsWith('/ListLocalAppAgentReferences')) {
        if (++calls === 1) throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
        return new Uint8Array();
      }
      throw new Error(`Unexpected method ${input.methodId}`);
    });
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost });
    const pending = host.agentReferenceList();
    const rejected = expect(pending).rejects.toMatchObject({ reasonCode: 'revoked' });
    await started;
    await expect(host.agentReferenceList()).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    await expect(host.conversationOpen({ agentHandle: `agent_ref_${'A'.repeat(43)}` })).rejects.toMatchObject({ reasonCode: 'session-invalid' });
    expect(calls).toBe(1);
    finish(); await rejected;
    await expect(host.agentReferenceList()).resolves.toEqual([]);
    expect(calls).toBe(2);
  });

  it('reports desktop formal invalidation and renews without replaying a mutation', async () => {
    const calls: string[] = [];
    const unary = vi.fn(async (input: { methodId: string }) => {
      calls.push(input.methodId);
      if (input.methodId.endsWith('/OpenLocalAppConversation')) {
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
          state: LocalAppSessionState.READY,
          reasonCode: ReasonCode.ACTION_EXECUTED,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
        }));
      }
      throw new Error(`unexpected formal App method: ${input.methodId}`);
    });
    const lost = vi.fn(() => calls.push('owner-invalidated'));
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
      onSessionInvalidated: lost,
    });
    const host = owner.host;

    await expect(host.conversationOpen({ agentHandle: `agent_ref_${'a'.repeat(43)}` }))
      .rejects.toMatchObject({ reasonCode: 'revoked' });
    expect(calls).toEqual([
      '/nimi.runtime.v1.RuntimeAgentService/OpenLocalAppConversation',
      'owner-invalidated',
      '/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession',
    ]);
  });

  it('never replays an activity publication or read mark after the formal session rebinds', async () => {
    const calls: string[] = [];
    const unary = vi.fn(async (input: { methodId: string }) => {
      calls.push(input.methodId);
      if (input.methodId.endsWith('/PutAppActivity') || input.methodId.endsWith('/MarkAppActivityRead')) {
        throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
      }
      if (input.methodId.endsWith('/RebindLocalAppSession')) {
        return OpenLocalAppSessionResponse.toBinary(OpenLocalAppSessionResponse.create({
          state: LocalAppSessionState.READY,
          reasonCode: ReasonCode.ACTION_EXECUTED,
          features: { modelSettings: true, localAgents: false, agentManagement: false },
          currentUserReasonCode: ReasonCode.CURRENT_USER_DISPLAY_UNAVAILABLE,
        }));
      }
      throw new Error(`unexpected formal App method: ${input.methodId}`);
    });
    const host = createNimiElectronFormalAppLocalHost({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });

    await expect(host.activityPut({
      key: 'draft:1', revision: 1, kind: 'todo', todoState: 'open', attention: true, title: 'Review',
      summary: null, objectRef: 'draft:1', type: 'com.example.studio.review-requested.v1',
      dataJson: null, occurredAt: '2026-09-20T09:00:00.000Z', agentHandle: null,
    })).rejects.toMatchObject({ reasonCode: 'revoked' });
    await expect(host.activityMarkRead({ activityId: `act_${'0'.repeat(26)}`, displayedRevision: 1 }))
      .rejects.toMatchObject({ reasonCode: 'revoked' });
    expect(calls).toEqual([
      '/nimi.runtime.v1.RuntimeAppActivityService/PutAppActivity',
      '/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession',
      '/nimi.runtime.v1.RuntimeAppActivityService/MarkAppActivityRead',
      '/nimi.runtime.v1.RuntimeAuthService/RebindLocalAppSession',
    ]);
  });

  it('invalidates local resources idempotently before Host reuse or shutdown', async () => {
    const runtime = control();
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: runtime.host,
    });
    const opened = await owner.host.assetWriteOpen({
      relativePath: 'pending/avatar.bin', mediaType: 'application/octet-stream', overwrite: false,
    });
    await owner.host.assetWriteChunk({
      streamId: opened.streamId,
      bodyChunk: Uint8Array.from([1, 2, 3]),
    });
    await owner.invalidateResources();
    await expect(owner.host.assetWriteCommit({ streamId: opened.streamId }))
      .rejects.toMatchObject({ reasonCode: 'not-found' });
    await owner.dispose();
    await owner.dispose();
    await expect(owner.shutdown()).resolves.toBeUndefined();
  });

  it('candidate scope failure disposes only candidate resources and preserves current sender resources', async () => {
    const runtime = control();
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: runtime.host,
    });
    const current = owner.createResourceScope();
    const candidate = owner.createResourceScope();
    const currentWrite = await current.host.assetWriteOpen({
      relativePath: 'current/avatar.bin', mediaType: 'application/octet-stream', overwrite: false,
    });
    const candidateWrite = await candidate.host.assetWriteOpen({
      relativePath: 'candidate/avatar.bin', mediaType: 'application/octet-stream', overwrite: false,
    });

    await candidate.dispose();

    await expect(current.host.assetWriteChunk({
      streamId: currentWrite.streamId,
      bodyChunk: Uint8Array.from([1]),
    })).resolves.toEqual({ accepted: true });
    await expect(candidate.host.assetWriteChunk({
      streamId: candidateWrite.streamId,
      bodyChunk: Uint8Array.from([2]),
    })).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
    await current.dispose();
    await owner.dispose();
  });

  it.each(['delayed', 'rejected', 'already-closed', 'account-changed', 'revoked', 'access-denied'] as const)('settles owned channel cleanup only for a completed or revoked scope (%s)', async mode => {
    let closeCalls = 0;
    let finishClose!: (bytes: Uint8Array) => void;
    const pendingClose = new Promise<Uint8Array>(resolve => { finishClose = resolve; });
    const unary = vi.fn(async (input: { methodId: string }) => {
      if (input.methodId.endsWith('/OpenRealmRealtimeChannel')) {
        return openedRealmChannel('realm-channel-1');
      }
      if (input.methodId.endsWith('/CloseRealmRealtimeChannel')) {
        closeCalls += 1;
        if (mode === 'already-closed') throw new NimiElectronDesktopControlHostError('REALM_NOT_FOUND', false);
        if (mode === 'account-changed') throw new NimiElectronDesktopControlHostError('LOCAL_APP_ACCOUNT_CHANGED', false);
        if (mode === 'revoked') throw new NimiElectronDesktopControlHostError('LOCAL_APP_SESSION_REVOKED', false);
        if (mode === 'access-denied') throw new NimiElectronDesktopControlHostError('LOCAL_APP_ACCESS_DENIED', false);
        if (mode === 'rejected' && closeCalls === 1) throw new Error('temporary close failure');
        return pendingClose;
      }
      throw new Error(`unexpected formal App method: ${input.methodId}`);
    });
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: { accountProductUnary: unary } as unknown as NimiElectronDesktopControlHost,
    });
    const candidate = owner.createResourceScope();
    await candidate.host.realmRealtimeOpen();
    if (mode === 'already-closed' || mode === 'account-changed' || mode === 'revoked') {
      await expect(owner.shutdown()).resolves.toBeUndefined();
      expect(closeCalls).toBe(1);
      return;
    }
    if (mode === 'access-denied') {
      await expect(owner.shutdown()).rejects.toThrow('formal-app-critical-cleanup-failed');
      expect(closeCalls).toBe(1);
      return;
    }
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const first = candidate.dispose();
      await vi.advanceTimersByTimeAsync(2_001);
      await expect(first).resolves.toBeUndefined();

      const retry = candidate.dispose();
      await vi.advanceTimersByTimeAsync(2_001);
      await expect(retry).resolves.toBeUndefined();
      expect(warning).toHaveBeenCalledTimes(2);
      const critical = expect(candidate.shutdown()).rejects.toThrow('formal-app-critical-cleanup-failed');
      await vi.advanceTimersByTimeAsync(2_001);
      await critical;
      finishClose(CloseRealmRealtimeChannelResponse.toBinary(CloseRealmRealtimeChannelResponse.create({ ack: { ok: true } })));
      await vi.advanceTimersByTimeAsync(1);
      await expect(owner.shutdown()).resolves.toBeUndefined();
      expect(closeCalls).toBe(mode === 'rejected' ? 2 : 1);
    } finally {
      vi.useRealTimers();
      warning.mockRestore();
    }
  });

  it.each(['confirmed', 'native-close-failed', 'other-channel-denied'] as const)(
    'allows an offline Runtime release only on final exit with successful local cleanup (%s)', async outcome => {
      let online = false;
      let opened = 0;
      const unary = async ({ methodId, requestBytes }: { methodId: string; requestBytes: Uint8Array }) => {
        if (methodId.endsWith('/OpenRealmRealtimeChannel')) return openedRealmChannel(`channel-${++opened}`);
        if (methodId.endsWith('/CloseRealmRealtimeChannel')) {
          const { channelId } = CloseRealmRealtimeChannelRequest.fromBinary(requestBytes);
          if (!online) {
            const denied = outcome === 'other-channel-denied' && channelId === 'channel-2';
            throw new NimiElectronDesktopControlHostError(denied ? 'LOCAL_APP_ACCESS_DENIED' : 'runtime-service-unavailable', !denied);
          }
          return CloseRealmRealtimeChannelResponse.toBinary(CloseRealmRealtimeChannelResponse.create({ ack: { ok: true } }));
        }
        throw new Error(`Unexpected call: ${methodId}`);
      };
      const nativeClose = Promise.withResolvers<void>();
      const cancel = vi.fn();
      const owner = createNimiElectronFormalAppLocalHostOwner({
        appId: 'nimi.desktop',
        control: {
          accountProductUnary: unary,
          accountProductServerStream: () => ({ start() {}, cancel, closed: nativeClose.promise }),
        } as unknown as NimiElectronDesktopControlHost,
      });
      await owner.host.realmRealtimeOpen();
      if (outcome === 'other-channel-denied') await owner.createResourceScope().host.realmRealtimeOpen();
      const stream = await owner.host.textTurnSubscribe({ messages: [{ role: 'user', text: 'hello' }] });
      const next = owner.host.textTurnStreamNext({ streamId: stream.streamId });
      await expect(owner.shutdown()).rejects.toThrow('formal-app-critical-cleanup-failed');
      await next;
      expect(cancel).toHaveBeenCalled();
      if (outcome === 'native-close-failed') nativeClose.reject(new Error('native close failed'));
      else nativeClose.resolve();

      if (outcome === 'confirmed') {
        await expect(owner.shutdown('process-exit')).resolves.toBeUndefined();
        await expect(owner.host.realmRealtimeOpen()).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
        // A later step may keep Home open. Reuse still requires an acknowledged release.
        await expect(owner.shutdown()).rejects.toThrow('formal-app-critical-cleanup-failed');
        online = true;
        await expect(owner.shutdown()).resolves.toBeUndefined();
      } else {
        await expect(owner.shutdown('process-exit')).rejects.toThrow('formal-app-critical-cleanup-failed');
      }
    },
  );

  it('sender disposal fences late pull and write opens before they can enter the disposed scope', async () => {
    const runtime = control();
    const cancelStream = vi.fn();
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop',
      control: {
        ...runtime.host,
        accountProductServerStream: vi.fn(() => ({
          start({ onReady }: { onReady(): void }) { onReady(); },
          cancel: cancelStream,
          closed: Promise.resolve(),
        })),
      } as unknown as NimiElectronDesktopControlHost,
    });
    const candidate = owner.createResourceScope();

    const lateWrite = candidate.host.assetWriteOpen({
      relativePath: 'candidate/late.bin', mediaType: 'application/octet-stream', overwrite: false,
    });
    const lateConversation = candidate.host.conversationSubscribe({
      agentHandle: `agent_ref_${'a'.repeat(43)}`,
      conversationAnchorId: 'anchor-late',
    });
    const disposal = candidate.dispose();

    await expect(lateWrite).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
    await expect(lateConversation).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
    await disposal;
    await expect(candidate.host.assetWriteCommit({ streamId: 'formal-app-asset-write-1' }))
      .rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
    await owner.dispose();
  });

  it('scope invalidation generation rejects a late write while allowing a fresh post-invalidation open', async () => {
    const runtime = control();
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: runtime.host,
    });
    const candidate = owner.createResourceScope();

    const lateWrite = candidate.host.assetWriteOpen({
      relativePath: 'candidate/late.bin', mediaType: 'application/octet-stream', overwrite: false,
    });
    const invalidation = candidate.invalidateResources();

    await expect(lateWrite).rejects.toMatchObject({ reasonCode: 'runtime-service-unavailable' });
    await invalidation;
    await expect(candidate.host.assetWriteCommit({ streamId: 'formal-app-asset-write-1' }))
      .rejects.toMatchObject({ reasonCode: 'not-found' });
    await expect(candidate.host.assetWriteOpen({
      relativePath: 'candidate/fresh.bin', mediaType: 'application/octet-stream', overwrite: false,
    })).resolves.toMatchObject({ streamId: 'formal-app-asset-write-2' });
    await candidate.dispose();
    await owner.dispose();
  });

  it('promotion old-sender close preserves candidate resources and enforces scope ownership', async () => {
    const runtime = control();
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: runtime.host,
    });
    const current = owner.createResourceScope();
    const candidate = owner.createResourceScope();
    const currentWrite = await current.host.assetWriteOpen({
      relativePath: 'current/avatar.bin', mediaType: 'application/octet-stream', overwrite: false,
    });
    const candidateWrite = await candidate.host.assetWriteOpen({
      relativePath: 'candidate/avatar.bin', mediaType: 'application/octet-stream', overwrite: false,
    });
    await expect(current.host.assetWriteChunk({
      streamId: candidateWrite.streamId,
      bodyChunk: Uint8Array.from([1]),
    })).rejects.toMatchObject({ reasonCode: 'not-found' });

    await current.dispose();

    await expect(candidate.host.assetWriteChunk({
      streamId: candidateWrite.streamId,
      bodyChunk: Uint8Array.from([2]),
    })).resolves.toEqual({ accepted: true });
    await expect(candidate.host.assetWriteChunk({
      streamId: currentWrite.streamId,
      bodyChunk: Uint8Array.from([3]),
    })).rejects.toMatchObject({ reasonCode: 'not-found' });
    await candidate.dispose();
    await owner.dispose();
  });

  it('owner invalidation clears every sender scope while keeping scopes reusable for a fresh session', async () => {
    const runtime = control();
    const owner = createNimiElectronFormalAppLocalHostOwner({
      appId: 'nimi.desktop', control: runtime.host,
    });
    const current = owner.createResourceScope();
    const candidate = owner.createResourceScope();
    const currentWrite = await current.host.assetWriteOpen({
      relativePath: 'current/avatar.bin', mediaType: 'application/octet-stream', overwrite: false,
    });
    const candidateWrite = await candidate.host.assetWriteOpen({
      relativePath: 'candidate/avatar.bin', mediaType: 'application/octet-stream', overwrite: false,
    });

    await owner.invalidateResources();

    await expect(current.host.assetWriteChunk({
      streamId: currentWrite.streamId,
      bodyChunk: Uint8Array.from([1]),
    })).rejects.toMatchObject({ reasonCode: 'not-found' });
    await expect(candidate.host.assetWriteChunk({
      streamId: candidateWrite.streamId,
      bodyChunk: Uint8Array.from([2]),
    })).rejects.toMatchObject({ reasonCode: 'not-found' });
    await expect(candidate.host.assetWriteOpen({
      relativePath: 'candidate/fresh.bin', mediaType: 'application/octet-stream', overwrite: false,
    })).resolves.toMatchObject({ streamId: expect.any(String) });
    await current.dispose();
    await candidate.dispose();
    await owner.dispose();
  });

  it('keeps a committing artifact writer reachable for abort through the scoped Desktop host', async () => {
    const entered = Promise.withResolvers<void>();
    const result = Promise.withResolvers<Uint8Array>();
    const host = createNimiElectronFormalAppLocalHost({
      appId: 'nimi.desktop', control: {
        ...control().host,
        openAssetWriter: async () => ({
          push: async () => {},
          commit: () => { entered.resolve(); return result.promise; },
          abort: async () => { result.reject(new NimiElectronDesktopControlHostError('canceled', false)); },
        }),
      },
    });
    const { streamId } = await host.artifactUploadStream({ action: 'open', mimeType: 'video/mp4' });
    await host.artifactUploadStream({ action: 'chunk', streamId, bodyChunk: Uint8Array.of(1) });
    const pending = expect(host.artifactUploadStream({ action: 'commit', streamId })).rejects.toMatchObject({ reasonCode: 'canceled' });
    await entered.promise;
    await expect(host.artifactUploadStream({ action: 'abort', streamId })).resolves.toEqual({ closed: true });
    await pending;
  });

  it('streams 81 MiB through the desktop formal asset host with per-frame acknowledgement', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(89);
    const expected = createHash('sha256');
    const received = createHash('sha256');
    let size = 0;
    let acknowledge!: () => void;
    const stalled = new Promise<void>(resolve => { acknowledge = resolve; });
    const openAssetWriter = async (id: string, meta: Uint8Array) => {
      expect(id).toBe('nimi.desktop');
      expect(WriteLocalAppAssetRequest.fromBinary(meta).frame).toMatchObject({
        oneofKind: 'metadata', metadata: { relativePath: 'media/large.mp4', mediaType: 'video/mp4', overwrite: true },
      });
      return {
        async push(frame: Uint8Array) {
          const decoded = WriteLocalAppAssetRequest.fromBinary(frame).frame;
          if (decoded.oneofKind !== 'bodyChunk') throw new Error('expected a body chunk');
          if (size === 0) await stalled;
          received.update(decoded.bodyChunk);
          size += decoded.bodyChunk.byteLength;
        },
        async commit() {
          return WriteLocalAppAssetResponse.toBinary(WriteLocalAppAssetResponse.create({
            asset: { relativePath: 'media/large.mp4', mediaType: 'video/mp4', sizeBytes: String(size),
              sha256: received.digest('hex'), createdAt: { seconds: '0', nanos: 0 }, updatedAt: { seconds: '0', nanos: 0 } },
            reasonCode: ReasonCode.ACTION_EXECUTED,
          }));
        },
        async abort() {},
      };
    };
    const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop', control: { ...control().host, openAssetWriter } });
    const { streamId } = await host.assetWriteOpen({ relativePath: 'media/large.mp4', mediaType: 'video/mp4', overwrite: true });
    let accepted = false;
    const first = host.assetWriteChunk({ streamId, bodyChunk: chunk }).then(() => { accepted = true; });
    await new Promise(resolve => setImmediate(resolve));
    expect(accepted).toBe(false);
    acknowledge();
    await first;
    expected.update(chunk);
    for (let i = 1; i < 81; i++) {
      await host.assetWriteChunk({ streamId, bodyChunk: chunk });
      expected.update(chunk);
      expect(size).toBe((i + 1) * chunk.byteLength);
    }
    expect(await host.assetWriteCommit({ streamId })).toMatchObject({ sizeBytes: 81 * chunk.byteLength, sha256: expected.digest('hex') });
  });
});

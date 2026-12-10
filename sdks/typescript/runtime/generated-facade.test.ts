import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RUNTIME_METHOD_BY_ID,
  RUNTIME_WIRE_CODECS,
  getRuntimeWireCodec,
  hasRuntimeWireCodec,
  runtimeRpcAuthPosture,
  DesktopAIExecutionRoute,
  DesktopAIExecutionState,
  RemoteTunnelFrame,
  RemoteTunnelFrameKind,
  RemoteTunnelStreamKind,
  RemoteTunnelWebSocketOpcode,
} from './generated';
import { Runtime } from './index';
import { ReasonCode } from '../types';

const HOST_PRIVATE_AVATAR_METHOD_IDS = [
  '/nimi.runtime.v1.RuntimeAgentService/ResolveLocalAppAvatarHostTarget',
  '/nimi.runtime.v1.RuntimeAgentService/RevalidateLocalAppAvatarHostTarget',
] as const;

test('public Runtime generated facade excludes Host-private Avatar methods', () => {
  for (const methodId of HOST_PRIVATE_AVATAR_METHOD_IDS) {
    assert.equal(RUNTIME_METHOD_BY_ID.has(methodId), false);
    assert.equal(methodId in RUNTIME_WIRE_CODECS, false);
    assert.equal(hasRuntimeWireCodec(methodId), false);
    assert.equal(runtimeRpcAuthPosture(methodId), null);
    assert.throws(
      () => getRuntimeWireCodec(methodId),
      { code: 'SDK_RUNTIME_CODEC_MISSING' },
    );
  }
});

test('public Runtime generated facade retains an admitted public method', () => {
  const methodId = '/nimi.runtime.v1.RuntimeAuditService/GetRuntimeHealth';
  assert.equal(RUNTIME_METHOD_BY_ID.has(methodId), true);
  assert.equal(hasRuntimeWireCodec(methodId), true);
  assert.equal(getRuntimeWireCodec(methodId).methodId, methodId);
  assert.equal(runtimeRpcAuthPosture(methodId), 'protected_origin_required');
});

test('retired local audit writers have no SDK operation and protected mutations cannot be classified as anonymous reads', () => {
  for (const name of ['AppendInferenceAudit', 'AppendRuntimeAudit']) {
    const id = '/nimi.runtime.v1.RuntimeLocalService/' + name;
    assert.equal(runtimeRpcAuthPosture(id), null);
    assert.equal(hasRuntimeWireCodec(id), false);
  }
  for (const [svc, names, posture] of [
    ['RuntimeAgentService', ['TerminateAgent', 'UpdateAgentState', 'EnableAutonomy', 'DisableAutonomy', 'SetAutonomyConfig'], 'authenticated_required'],
    ['RuntimeAuditService', ['ExportAuditEvents'], 'authenticated_required'],
    ['RuntimeAiService', ['DeleteVoiceAsset'], 'protected_origin_required'],
    ['RuntimeArtifactService', ['CleanupGeneratedVoiceArtifacts'], 'authenticated_or_protected_local_app_operation'],
  ] as const) {
    for (const name of names) assert.equal(runtimeRpcAuthPosture('/nimi.runtime.v1.' + svc + '/' + name), posture);
  }
});

test('Home observation DTO exports retain exact protected operation posture', () => {
  assert.equal(typeof DesktopAIExecutionRoute.DESKTOP_AI_EXECUTION_ROUTE_CLOUD, 'number');
  assert.equal(typeof DesktopAIExecutionState.DESKTOP_AI_EXECUTION_STATE_OBSERVATION_UNKNOWN, 'number');
  for (const name of ['GetDesktopAIActivitySnapshot', 'SubscribeDesktopAIActivity', 'GetDesktopAIUsageSummary']) {
    const methodId = `/nimi.runtime.v1.RuntimeAuditService/${name}`;
    assert.equal(runtimeRpcAuthPosture(methodId), 'protected_origin_required');
    assert.equal(hasRuntimeWireCodec(methodId), true);
  }
  assert.equal(
    runtimeRpcAuthPosture('/nimi.runtime.v1.RuntimeAiService/UploadArtifact'),
    'protected_origin_required',
  );
});

test('public Runtime.generated.uploadArtifact fails closed with SDK_RUNTIME_METHOD_UNAVAILABLE', async () => {
  let clientStreamCalls = 0;
  let sourceIterated = false;
  const runtime = new Runtime({
    appId: 'app.upload.public-denied',
    transport: {
      async unary() {
        throw new Error('unexpected unary call');
      },
      async *serverStream() {
        throw new Error('unexpected serverStream call');
      },
      async clientStream() {
        clientStreamCalls += 1;
        throw new Error('uploadArtifact must not reach transport on public generated client');
      },
    },
  });

  await assert.rejects(
    runtime.generated.uploadArtifact((async function* () {
      sourceIterated = true;
      yield {
        payload: {
          oneofKind: 'chunk' as const,
          chunk: { sequence: '0', bytes: Uint8Array.from([1]) },
        },
      };
    })()),
    (error: unknown) => {
      const shaped = error as { code?: string; reasonCode?: string; actionHint?: string; source?: string };
      assert.equal(shaped.code, ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE);
      assert.equal(shaped.reasonCode, ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE);
      assert.equal(shaped.actionHint, 'use_admitted_protected_runtime_carrier');
      assert.equal(shaped.source, 'sdk');
      return true;
    },
  );
  assert.equal(clientStreamCalls, 0);
  assert.equal(sourceIterated, false);
});

test('public Runtime generated facade exports RemoteTunnelFrame binary codec', () => {
  const bytes = RemoteTunnelFrame.toBinary(
    RemoteTunnelFrame.create({
      kind: RemoteTunnelFrameKind.DATA,
      streamId: 5,
      streamKind: RemoteTunnelStreamKind.WEBSOCKET,
      wsOpcode: RemoteTunnelWebSocketOpcode.TEXT,
      wsFin: false,
      payload: new TextEncoder().encode('hello'),
    }),
  );
  const decoded = RemoteTunnelFrame.fromBinary(bytes);
  assert.equal(decoded.kind, RemoteTunnelFrameKind.DATA);
  assert.equal(decoded.streamId, 5);
  assert.equal(decoded.wsOpcode, RemoteTunnelWebSocketOpcode.TEXT);
  assert.equal(decoded.wsFin, false);
  assert.equal(new TextDecoder().decode(decoded.payload), 'hello');
});

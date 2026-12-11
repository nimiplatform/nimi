import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AiRealtimeAudioCodec, AppendVisualSessionInputResponse, CloseVisualSessionResponse, VisualSessionEndReason,
  InterruptVisualSessionResponse, OpenVisualSessionResponse,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai_realtime.js';
import { createNimiVisualSessionClient, createNimiVisualSessionRuntimeShell } from './visual-session.js';

test('a Web visual session accepts decoded protobuf grants and closes rejected grants', async () => {
  const grant = { applicationId: 'app', channelId: 'room', participantId: 'viewer',
    transport: 'artc', joinToken: 'test-grant', expiresAtUnixSeconds: '1000', renderParticipantId: '' };
  const encode = (hasGrant: boolean) => OpenVisualSessionResponse.toBinary(OpenVisualSessionResponse.create({
    visualSessionId: 'test-session', generation: '1', presentation: hasGrant ? grant : undefined,
    inputAudio: { codec: AiRealtimeAudioCodec.PCM_S16LE, sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 },
  }));
  let wireResponse = encode(true);
  const closed: string[] = [];
  const client = createNimiVisualSessionClient(createNimiVisualSessionRuntimeShell({
    openVisualSession: async () => OpenVisualSessionResponse.fromBinary(wireResponse),
    appendVisualSessionInput: async () => AppendVisualSessionInputResponse.create(),
    interruptVisualSession: async () => InterruptVisualSessionResponse.create({ generation: '2', interruptSent: true }),
    async *readVisualSessionEvents() { yield { endReason: VisualSessionEndReason.REMOTE_DISCONNECTED }; },
    closeVisualSession: async (input) => {
      closed.push(input.visualSessionId);
      return CloseVisualSessionResponse.create({ ended: true });
    },
  }));
  const result = await client.open({ portraitArtifactId: 'portrait' });
  assert.deepEqual(result.presentation, grant);
  assert.equal((await client.interrupt(result)).generation, '2');
  assert.deepEqual(result.inputAudio, { codec: 'pcm-s16le', sampleRateHz: 16000, channelCount: 1, frameDurationMs: 20, maximumFrameBytes: 640 });
  assert.deepEqual(await client.waitForEnd(result), { endReason: 'remote-disconnected' });
  assert.deepEqual(await client.close(result), { ended: true });
  wireResponse = encode(false);
  await assert.rejects(client.open({ portraitArtifactId: 'portrait' }), /presentation projection/);
  assert.deepEqual(closed, ['test-session', 'test-session']);
});

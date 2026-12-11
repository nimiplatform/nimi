import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AppendVisualSessionInputResponse, CloseVisualSessionResponse,
  InterruptVisualSessionResponse, OpenVisualSessionResponse,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai_realtime.js';
import { createNimiVisualSessionClient, createNimiVisualSessionRuntimeShell } from './visual-session.js';

test('a Web visual session accepts decoded protobuf grants and closes rejected grants', async () => {
  const grant = { applicationId: 'app', channelId: 'room', participantId: 'viewer',
    joinToken: 'test-grant', expiresAtUnixSeconds: '1000', renderParticipantId: '' };
  const encode = (hasGrant: boolean) => OpenVisualSessionResponse.toBinary(OpenVisualSessionResponse.create({
    visualSessionId: 'test-session', generation: '1', presentation: hasGrant ? grant : undefined,
  }));
  let wireResponse = encode(true);
  const closed: string[] = [];
  const client = createNimiVisualSessionClient(createNimiVisualSessionRuntimeShell({
    openVisualSession: async () => OpenVisualSessionResponse.fromBinary(wireResponse),
    appendVisualSessionInput: async () => AppendVisualSessionInputResponse.create(),
    interruptVisualSession: async () => InterruptVisualSessionResponse.create({ generation: '2', interruptSent: true }),
    closeVisualSession: async (input) => {
      closed.push(input.visualSessionId);
      return CloseVisualSessionResponse.create({ ended: true, billedSeconds: '1', creditsCost: 1 });
    },
  }));
  const result = await client.open({ portraitArtifactId: 'portrait' });
  assert.deepEqual(result.presentation, grant);
  assert.equal((await client.interrupt(result)).generation, '2');
  assert.deepEqual(await client.close(result), { ended: true, billedSeconds: '1', creditsCost: 1 });
  wireResponse = encode(false);
  await assert.rejects(client.open({ portraitArtifactId: 'portrait' }), /presentation projection/);
  assert.deepEqual(closed, ['test-session', 'test-session']);
});

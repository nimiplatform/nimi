import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AiRealtimeAudioCodec,
  AiRealtimeOutputTrackLifecycle,
  AiRealtimeSpeechState,
  AiRealtimeTurnDetectionMode,
} from '../../core-generated/runtime-protobuf/runtime/v1/ai_realtime.js';
import { ReasonCode } from '../../core-generated/runtime-protobuf/runtime/v1/common.js';
import {
  RealmAttachmentDisplayKind, RealmAttachmentTargetType, RealmChatMessageType, SubscribeRealmRealtimeEventsResponse,
} from '../../core-generated/runtime-protobuf/runtime/v1/realm_realtime.js';
import {
  RealtimeAdapterKind,
  RealtimeBackpressureState,
  RealtimeLifecycle,
  RealtimeTerminalReason,
  type RealtimeControlStatus,
} from '../../core-generated/runtime-protobuf/runtime/v1/realtime_control.js';
import {
  createNimiAgentRealtimeRuntimeClient,
  type NimiAgentRealtimeRuntime,
} from './local-app-runtime-platform-direct-agent-realtime.js';
import {
  createNimiRealmRealtimeRuntimeClient,
  type NimiRealmRealtimeRuntime,
} from './local-app-runtime-platform-direct-realm-realtime.js';
import {
  createNimiRealmChatRuntimeClient,
  type NimiRealmChatRuntime,
} from './local-app-runtime-platform-realm-chat.js';

const agentHandle = `agent_ref_${'a'.repeat(43)}` as const;
const audioFormat = {
  codec: AiRealtimeAudioCodec.PCM_S16LE,
  sampleRateHz: 16_000,
  channelCount: 1,
  frameDurationMs: 100,
  maximumFrameBytes: 3_200,
};

function control(adapterKind: RealtimeAdapterKind, subscriptionId = ''): RealtimeControlStatus {
  return {
    realtimeSessionId: 'session-1', channelId: 'channel-1', subscriptionId,
    adapterKind, lifecycle: RealtimeLifecycle.READY, generation: '1', sequence: '0',
    correlationId: 'correlation-1', backpressure: RealtimeBackpressureState.NORMAL,
    bufferedItems: 0, bufferCapacity: 32,
    terminalReason: RealtimeTerminalReason.UNSPECIFIED, actionHint: '',
    occurredAt: { seconds: '1', nanos: 0 },
  };
}

const ack = { ok: true, reasonCode: ReasonCode.ACTION_EXECUTED, actionHint: '' };

test('Desktop protected Runtime can project the canonical Agent Realtime client', async () => {
  let appendedFrame: Uint8Array | undefined;
  const runtime: NimiAgentRealtimeRuntime = {
    async openLocalAppAgentRealtime(request) {
      assert.equal(request.agentHandle, agentHandle);
      assert.equal(request.turnDetection, AiRealtimeTurnDetectionMode.SERVER_VAD);
      return {
        conversationAnchorId: 'anchor-1', realtimeSessionId: 'session-1', channelId: 'channel-1',
        generation: '1', negotiatedInputAudio: audioFormat, negotiatedOutputAudio: audioFormat,
        control: control(RealtimeAdapterKind.LOCAL_AGENT),
      };
    },
    async appendLocalAppAgentRealtimeInput(request) {
      assert.equal(request.input.oneofKind, 'audioFrame');
      if (request.input.oneofKind === 'audioFrame') appendedFrame = request.input.audioFrame.frame;
      return { ack, control: control(RealtimeAdapterKind.LOCAL_AGENT) };
    },
    async *subscribeLocalAppAgentRealtimeEvents() {
      yield {
        control: control(RealtimeAdapterKind.LOCAL_AGENT, 'subscription-1'),
        event: { oneofKind: 'speechStatus', speechStatus: {
          inputTrackId: 'input-1', utteranceId: 'utterance-1', state: AiRealtimeSpeechState.STARTED,
        } },
      };
      yield {
        control: { ...control(RealtimeAdapterKind.LOCAL_AGENT, 'subscription-1'), sequence: '1' },
        event: { oneofKind: 'outputTrack', outputTrack: {
          requestId: 'request-1', outputTrackId: 'output-1',
          lifecycle: AiRealtimeOutputTrackLifecycle.INTERRUPTED,
          reasonCode: ReasonCode.ACTION_EXECUTED,
        } },
      };
    },
    async getLocalAppAgentRealtimeStatus() {
      return { control: control(RealtimeAdapterKind.LOCAL_AGENT) };
    },
    async interruptLocalAppAgentRealtimeOutput() {
      return { ack, control: control(RealtimeAdapterKind.LOCAL_AGENT) };
    },
    async closeLocalAppAgentRealtime() {
      return { ack, control: control(RealtimeAdapterKind.LOCAL_AGENT) };
    },
  };
  const client = createNimiAgentRealtimeRuntimeClient(runtime);
  const opened = await client.open({
    agentHandle,
    inputAudio: { codec: 'pcm-s16le', sampleRateHz: 16_000, channelCount: 1, frameDurationMs: 100, maximumFrameBytes: 3_200 },
    turnDetection: 'server-vad',
  });
  assert.equal(opened.conversationAnchorId, 'anchor-1');
  await client.appendInput({
    agentHandle, realtimeSessionId: opened.realtimeSessionId, generation: opened.generation,
    input: { type: 'audio-frame', inputTrackId: 'input-1', utteranceId: 'utterance-1', frameSequence: '1', frame: Uint8Array.of(1, 2) },
  });
  assert.deepEqual(appendedFrame, Uint8Array.of(1, 2));
  const subscription = await client.subscribe({ agentHandle, realtimeSessionId: 'session-1', generation: '1' });
  const iterator = subscription[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.deepEqual(first.value?.event, {
    type: 'speech-status', inputTrackId: 'input-1', utteranceId: 'utterance-1', state: 'started',
  });
  const interrupted = await iterator.next();
  assert.deepEqual(interrupted.value?.event, {
    type: 'output-track', requestId: 'request-1', outputTrackId: 'output-1',
    lifecycle: 'interrupted', reasonCode: 'ACTION_EXECUTED',
  });
});

test('Desktop protected Runtime can project the canonical Realm Realtime client', async () => {
  let subscribedTarget = '';
  const runtime: NimiRealmRealtimeRuntime = {
    async openRealmRealtimeChannel() {
      return {
        realtimeSessionId: 'session-1', channelId: 'channel-1', generation: '1',
        status: control(RealtimeAdapterKind.REALM),
      };
    },
    async *subscribeRealmRealtimeEvents(request) {
      subscribedTarget = request.target.oneofKind ?? '';
      yield {
        realtimeSessionId: 'session-1', channelId: 'channel-1', subscriptionId: 'subscription-1',
        generation: '1', sequence: '1', correlationId: 'correlation-1',
        occurredAt: { seconds: '1', nanos: 0 },
        event: { oneofKind: 'inbox', inbox: {
          chatId: 'chat-1', highWatermarkSeq: '7', occurredAt: { seconds: '1', nanos: 0 },
        } },
      };
      yield {
        realtimeSessionId: 'session-1', channelId: 'channel-1', subscriptionId: 'subscription-1',
        generation: '1', sequence: '2', correlationId: 'correlation-2',
        occurredAt: { seconds: '2', nanos: 0 },
        event: { oneofKind: 'control', control: {
          ...control(RealtimeAdapterKind.REALM, 'subscription-1'),
          lifecycle: RealtimeLifecycle.FAILED,
          terminalReason: RealtimeTerminalReason.UNAUTHENTICATED,
        } },
      };
    },
    async ackRealmRealtimeEvents() { return { ack }; },
    async closeRealmRealtimeSubscription() { return { ack }; },
    async closeRealmRealtimeChannel() { return { ack }; },
  };
  const client = createNimiRealmRealtimeRuntimeClient(runtime);
  const opened = await client.open();
  const subscription = await client.subscribe({ channelId: opened.channelId, target: { type: 'inbox' } });
  const iterator = subscription[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(subscribedTarget, 'inbox');
  assert.deepEqual(first.value?.event, {
    type: 'inbox', chatId: 'chat-1', highWatermarkSeq: '7', occurredAt: { seconds: '1', nanos: 0 },
  });
  const terminal = await iterator.next();
  assert.equal(terminal.value?.event.type, 'control');
  if (terminal.value?.event.type === 'control') {
    assert.equal(terminal.value.event.control.terminalReason, 'unauthenticated');
    assert.equal(terminal.value.event.control.lifecycle, 'failed');
  }
  assert.equal((await client.closeChannel({ channelId: opened.channelId })).reasonCode, 'ACTION_EXECUTED');
});

test('Desktop protected Runtime projects the authoritative Realm Chat list through the canonical client', async () => {
  const runtime: NimiRealmChatRuntime = {
    async listRealmChats(request) {
      assert.equal(request.limit, 20);
      return {
        items: [{
          chatId: 'chat-1', unreadCount: 2,
          otherUser: {
            id: 'user-2', handle: 'friend', displayName: 'Friend', avatarUrl: '', avatarResourceId: '', avatarMedia: undefined, status: 'ACTIVE',
            presenceStatus: 'online', presenceText: '', presenceEmoji: '', createdAt: { seconds: '1', nanos: 0 },
          },
          createdAt: { seconds: '1', nanos: 0 }, updatedAt: { seconds: '2', nanos: 0 },
        }],
        nextCursor: '',
      };
    },
  };
  const page = await createNimiRealmChatRuntimeClient(runtime).list({ limit: 20 });
  assert.equal(page.items[0]?.chatId, 'chat-1');
  assert.equal(page.items[0]?.otherUser.handle, 'friend');
  assert.equal(page.items[0]?.lastMessage, null);
  assert.equal(page.nextCursor, null);
});

test('Realm replay keeps resource replies and unavailable messages on their own channel and chat', async () => {
  const time = { seconds: '1', nanos: 0 };
  const payload = (displayKind: RealmAttachmentDisplayKind, unavailable = false) => ({
    payload: { oneofKind: 'attachment' as const, attachment: {
      targetType: RealmAttachmentTargetType.RESOURCE, targetId: 'resource', displayKind, unavailable,
    } },
  });
  const messages = [
    RealmAttachmentDisplayKind.IMAGE, RealmAttachmentDisplayKind.VIDEO, RealmAttachmentDisplayKind.AUDIO,
    RealmAttachmentDisplayKind.TEXT, RealmAttachmentDisplayKind.UNSPECIFIED,
  ].map((displayKind, index) => ({
    id: 'm' + index, senderId: 'sender', chatId: 'chat', createdAt: time, type: RealmChatMessageType.ATTACHMENT,
    payload: payload(displayKind, displayKind === RealmAttachmentDisplayKind.UNSPECIFIED),
    replyTo: { id: 'reply', senderId: 'peer', type: RealmChatMessageType.ATTACHMENT, payload: payload(RealmAttachmentDisplayKind.AUDIO) },
  }));
  const response = SubscribeRealmRealtimeEventsResponse.create({
    realtimeSessionId: 'session', channelId: 'channel', subscriptionId: 'subscription', generation: '1',
    sequence: '1', correlationId: 'correlation', occurredAt: time,
    event: { oneofKind: 'snapshot', snapshot: { chatId: 'chat', messages, throughCursor: '0', appliedAt: time } },
  });
  const client = createNimiRealmRealtimeRuntimeClient({
    async *subscribeRealmRealtimeEvents() {
      yield SubscribeRealmRealtimeEventsResponse.fromBinary(SubscribeRealmRealtimeEventsResponse.toBinary(response));
    },
    async openRealmRealtimeChannel() { throw new Error('unexpected open'); },
    async ackRealmRealtimeEvents() { return { ack }; },
    async closeRealmRealtimeSubscription() { return { ack }; },
    async closeRealmRealtimeChannel() { return { ack }; },
  });
  async function read(channelId: string, target: Parameters<typeof client.subscribe>[0]['target']) {
    const subscription = await client.subscribe({ channelId, target });
    for await (const item of subscription) return item.event;
    throw new Error('Missing snapshot');
  }
  const target = { type: 'chat' as const, chatId: 'chat' };
  const snapshot = await read('channel', target);
  assert.equal(snapshot.type, 'snapshot');
  assert.equal(snapshot.throughCursor, '0');
  const attachments = snapshot.messages.map(message => {
    assert.equal(message.payload?.type, 'attachment');
    assert.equal(message.replyTo?.payload?.type, 'attachment');
    assert.equal(message.replyTo.payload.attachment.displayKind, 'audio');
    return message.payload.attachment;
  });
  assert.deepEqual(attachments.map(item => item.displayKind), ['image', 'video', 'audio', 'text', null]);
  assert.equal(attachments.at(-1)?.unavailable, true);
  const invalid = { reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID' };
  await assert.rejects(read('wrong-channel', target), invalid);
  await assert.rejects(read('channel', { type: 'inbox' }), invalid);
  await assert.rejects(read('channel', { type: 'chat', chatId: 'other' }), invalid);
  await assert.rejects(read('channel', { type: 'notification' } as never), invalid);
  if (response.event.oneofKind === 'snapshot') response.event.snapshot.messages[0]!.chatId = 'other';
  await assert.rejects(read('channel', target), invalid);
});

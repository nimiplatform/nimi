import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ConversationAnchorStatus,
  NIMI_RUNTIME_AGENT_RESOLVED_MESSAGE_ACTION_SCHEMA_ID,
  asyncEvents,
  buildNimiRuntimeAgentConsumeContext,
  buildNimiRuntimeAgentResolvedOutputText,
  buildNimiRuntimeAgentSnapshotRecoveryEvents,
  cloneNimiRuntimeAgentResolvedMessageActionEnvelopeWithCommittedMessage,
  collectAsyncIterable,
  consumeContext,
  createNimiRuntimeAgentConsumeClient,
  createUnexpectedRuntimeAgentConsumeRuntime,
  isNimiRuntimeAgentProjectionEvent,
  matchesNimiRuntimeAgentProjectionScope,
  nimiRuntimeAgentSnapshotCompletedTurnHasRecoverableContent,
  nimiRuntimeAgentSnapshotTurnIsCompleted,
  nimiRuntimeAgentSnapshotTurnIsFailed,
  nimiRuntimeAgentSnapshotTurnIsTerminal,
  parseNimiRuntimeAgentResolvedMessageActionEnvelopeFromPayload,
  parseNimiRuntimeAgentStructuredMessageActionEnvelope,
  parseNimiRuntimeAgentTimeline,
  projectNimiRuntimeAgentAppMessageEvent,
  readNimiRuntimeAgentStructuredMessageField,
  recoverNimiRuntimeAgentTerminalSnapshot,
  summarizeNimiRuntimeAgentProjectionEvent,
  summarizeNimiRuntimeAgentTimeline,
  type AppMessageEvent,
  type NimiRuntimeAgentConsumeEvent,
  type NimiRuntimeAgentConsumeRuntime,
  type NimiRuntimeAgentSessionTurnSnapshot,
} from './runtime-agent-consume.test-helper';

test('Runtime Agent message-action helpers parse structured envelopes and fail closed', () => {
  const envelope = parseNimiRuntimeAgentStructuredMessageActionEnvelope({
    message: {
      message_id: 'assistant-1',
      text: 'Paint the gate and speak the cue.',
    },
    status_cue: {
      source_message_id: 'assistant-1',
      mood: 'happy',
      label: 'Ready',
      intensity: 0.8,
      action_cue: 'show-and-say',
    },
    actions: [
      {
        action_id: 'image-1',
        action_index: 0,
        action_count: 2,
        modality: 'image',
        operation: 'generate',
        prompt_payload: { prompt_text: 'A bright sky gate' },
        source_message_id: 'assistant-1',
        delivery_coupling: 'after-message',
      },
      {
        action_id: 'voice-1',
        action_index: 1,
        action_count: 2,
        modality: 'voice',
        operation: 'synthesize',
        prompt_payload: { prompt_text: 'Welcome to the sky gate.' },
        source_message_id: 'assistant-1',
        delivery_coupling: 'with-message',
      },
    ],
  });

  assert.equal(envelope.schemaId, NIMI_RUNTIME_AGENT_RESOLVED_MESSAGE_ACTION_SCHEMA_ID);
  assert.equal(envelope.statusCue?.mood, 'happy');
  assert.equal(envelope.actions[0]?.promptPayload.kind, 'image-prompt');
  assert.equal(envelope.actions[1]?.promptPayload.kind, 'voice-prompt');
  assert.equal(buildNimiRuntimeAgentResolvedOutputText(envelope), 'Paint the gate and speak the cue.');

  const committed = cloneNimiRuntimeAgentResolvedMessageActionEnvelopeWithCommittedMessage({
    envelope,
    messageId: 'committed-1',
    text: 'Committed text',
  });
  assert.equal(committed.message.messageId, 'committed-1');
  assert.equal(committed.statusCue?.sourceMessageId, 'committed-1');
  assert.equal(committed.actions[0]?.sourceMessageId, 'committed-1');

  assert.throws(
    () => parseNimiRuntimeAgentResolvedMessageActionEnvelopeFromPayload({
      schemaId: NIMI_RUNTIME_AGENT_RESOLVED_MESSAGE_ACTION_SCHEMA_ID,
      message: { messageId: 'assistant-1', text: 'hello' },
      statusCue: { sourceMessageId: 'assistant-1', mood: 'joy' },
      actions: [],
    }),
    /statusCue\.mood is invalid/u,
  );
  assert.throws(
    () => parseNimiRuntimeAgentResolvedMessageActionEnvelopeFromPayload({
      schemaId: NIMI_RUNTIME_AGENT_RESOLVED_MESSAGE_ACTION_SCHEMA_ID,
      message: { messageId: 'assistant-1', text: 'hello' },
      actions: [
        {
          actionId: 'image-1',
          actionIndex: 0,
          actionCount: 2,
          modality: 'image',
          operation: 'generate',
          promptPayload: { kind: 'image-prompt', promptText: 'one' },
          sourceMessageId: 'assistant-1',
          deliveryCoupling: 'after-message',
        },
        {
          actionId: 'image-2',
          actionIndex: 1,
          actionCount: 2,
          modality: 'image',
          operation: 'generate',
          promptPayload: { kind: 'image-prompt', promptText: 'two' },
          sourceMessageId: 'assistant-1',
          deliveryCoupling: 'after-message',
        },
      ],
    }),
    /at most one image action/u,
  );
  assert.throws(
    () => parseNimiRuntimeAgentStructuredMessageActionEnvelope({
      message: { message_id: 'assistant-1', text: 'hello' },
      actions: [{
        action_id: 'voice-1',
        action_index: 1,
        action_count: 1,
        modality: 'voice',
        operation: 'synthesize',
        prompt_payload: { prompt_text: 'hello' },
        source_message_id: 'assistant-1',
        delivery_coupling: 'with-message',
      }],
    }),
    /actionIndex must equal 0/u,
  );
});

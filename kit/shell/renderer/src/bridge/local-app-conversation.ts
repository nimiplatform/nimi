import {
  copyNimiLocalAppBytes,
  exactNimiLocalAppBytes,
  isNimiLocalAppByteView,
  projectNimiLocalAppConversationEvent,
  projectNimiLocalAppConversationMessageReadResult,
  projectNimiLocalAppConversationSnapshot,
  validateNimiLocalAppConversationInputParts,
  validateNimiLocalAppConversationQuoteInput,
  type NimiLocalAppConversationFollowUpCancelInput,
  type NimiLocalAppConversationQuoteInput,
} from '@nimiplatform/kit/core/sdk-contract';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { getNimiContentRefusalPresentationEpoch } from './content-refusal.js';
import { invoke, invokeChecked } from './invoke.js';
import {
  LocalAppConversationEventSubscription,
  LocalAppPullSubscription,
  type NimiLocalAppConversationSubscription,
} from './local-app-streams.js';
import {
  MAX_IDENTIFIER_LENGTH,
  assertAllowedInputKeys,
  assertExactInput,
  assertProjectionKeys,
  decimalRevision,
  decimalUint64,
  identifiers,
  invalidInput,
  invokeLocalAppRecord,
  parseSafeProjection,
  projectionUtf8Content,
  requiredText,
  requiredUtf8Text,
} from './local-app-validation.js';
import { listenShell } from './shell-api.js';
import { assertRecord, parseRequiredString } from './types.js';
import type { JsonObject, JsonValue } from './types.js';

export type NimiLocalAppConversationScopeInput = {
  readonly agentHandle: string;
  readonly conversationAnchorId: string;
};

type ConversationSendContent =
  | { readonly parts: readonly ({ readonly kind: 'text'; readonly text: string } | { readonly kind: 'artifact-ref'; readonly artifactId: string })[]; readonly quote?: NimiLocalAppConversationQuoteInput; readonly retryOfTurnId?: never }
  | { readonly retryOfTurnId: string; readonly parts?: never; readonly quote?: never };

export type ConversationSendInput = NimiLocalAppConversationScopeInput & { readonly requestId: string } & ConversationSendContent;

export type NimiLocalAppConversationArtifactReadResult = Readonly<{
  artifactId: string;
  bytes: Uint8Array;
  mimeType: string;
  byteLength: number;
}>;

export type NimiLocalAppEmbodimentShellSurface = {
  readonly request: (input: { action: string; agentHandle: string; conversationAnchorId: string; receiverRef: string; requestId: string; quiet?: boolean }) => Promise<JsonObject>;
  readonly receive: (input: { action: string; displayId: string; material: string; offset: number; voiceId: string }) => Promise<JsonObject>;
  readonly snapshot: (input: NimiLocalAppConversationScopeInput) => Promise<JsonObject>;
  readonly subscribe: (input: NimiLocalAppConversationScopeInput & {
    readonly afterSequence: string;
  }) => Promise<NimiLocalAppConversationSubscription>;
};

export function openNimiLocalAppConversation(input: {
  readonly agentHandle: string;
}): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationOpen'];
  return invokeLocalAppRecord(command, identifiers(input, ['agentHandle'], command));
}

export function sendNimiLocalAppConversationTurn(input: ConversationSendInput): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSendTurn'];
  const regenerate = input?.retryOfTurnId !== undefined;
  assertExactInput(
    input,
    ['agentHandle', 'conversationAnchorId', 'requestId', regenerate ? 'retryOfTurnId' : 'parts', ...(!regenerate && input.quote !== undefined ? ['quote' as const] : [])],
    command,
  );
  const scope = {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    requestId: requiredText(input.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH),
  };
  if (regenerate) {
    return invokeLocalAppRecord(command, {
      ...scope,
      retryOfTurnId: requiredText(input.retryOfTurnId, 'retryOfTurnId', command, MAX_IDENTIFIER_LENGTH),
    });
  }
  let parts: readonly JsonValue[];
  try {
    parts = validateNimiLocalAppConversationInputParts(input.parts) as unknown as readonly JsonValue[];
  } catch (error) {
    throw invalidInput(command, error instanceof Error ? error.message : 'conversation parts are invalid');
  }
  return invokeLocalAppRecord(command, {
    ...scope,
    parts,
    ...(input.quote !== undefined ? { quote: { ...validateNimiLocalAppConversationQuoteInput(input.quote) } } : {}),
  });
}

export function cancelNimiLocalAppConversationFollowUp(
  input: NimiLocalAppConversationFollowUpCancelInput,
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationFollowUpCancel'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'taskId', 'expectedRevision'], command);
  return invokeLocalAppRecord(command, {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    taskId: requiredText(input.taskId, 'taskId', command, MAX_IDENTIFIER_LENGTH),
    expectedRevision: decimalRevision(input.expectedRevision, 'expectedRevision', command, false),
  });
}

// @nimi-authority: rule.nimi.runtime.conversation-message-interaction.message-read
export function readNimiLocalAppConversationMessage(
  input: NimiLocalAppConversationScopeInput & { readonly messageId: string },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationMessageRead'];
  const scope = identifiers(input, ['agentHandle', 'conversationAnchorId', 'messageId'], command);
  return invokeChecked(command, { payload: scope }, (value) => {
    const result = projectNimiLocalAppConversationMessageReadResult(value);
    if (result.conversationAnchorId !== scope.conversationAnchorId || result.message.messageId !== scope.messageId) {
      throw new Error(`${command}: message read identity is invalid`);
    }
    return result as unknown as JsonObject;
  });
}

export function uploadNimiLocalAppConversationAttachment(
  input: NimiLocalAppConversationScopeInput & {
    readonly mimeType: string;
    readonly displayName?: string;
    readonly bytes: Uint8Array;
  },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationAttachmentUpload'];
  assertExactInput(
    input,
    input.displayName === undefined
      ? ['agentHandle', 'conversationAnchorId', 'mimeType', 'bytes']
      : ['agentHandle', 'conversationAnchorId', 'mimeType', 'displayName', 'bytes'],
    command,
  );
  if (!isNimiLocalAppByteView(input.bytes) || input.bytes.byteLength === 0 || input.bytes.byteLength > 4 * 1024 * 1024
    || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(input.mimeType)) {
    throw new Error(`${command}: attachment upload is invalid`);
  }
  const displayName = input.displayName === undefined
    ? undefined
    : requiredUtf8Text(input.displayName, 'displayName', command, 255);
  return invokeChecked(command, { payload: {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    mimeType: input.mimeType,
    ...(displayName ? { displayName } : {}),
    bytes: copyNimiLocalAppBytes(input.bytes),
  } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid attachment upload`);
    assertProjectionKeys(record, ['artifactId', 'expiresAt'], command, 'conversation attachment upload');
    const expiresAt = parseRequiredString(record.expiresAt, 'expiresAt', command);
    if (!Number.isFinite(Date.parse(expiresAt))) throw new Error(`${command}: expiresAt is invalid`);
    return Object.freeze({
      artifactId: requiredText(record.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
      expiresAt,
    });
  });
}

export function readNimiLocalAppConversationArtifact(
  input: NimiLocalAppConversationScopeInput & { readonly artifactId: string },
): Promise<NimiLocalAppConversationArtifactReadResult> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationArtifactRead'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'artifactId'], command);
  return invokeChecked(command, { payload: identifiers(input, ['agentHandle', 'conversationAnchorId', 'artifactId'], command) }, (value) => {
    const record = assertRecord(value, `${command} returned invalid artifact read`);
    assertProjectionKeys(record, ['artifactId', 'bytes', 'mimeType', 'byteLength'], command, 'conversation artifact read');
    const bytes: unknown = record.bytes;
    if (!isNimiLocalAppByteView(bytes) || bytes.byteLength === 0 || bytes.byteLength > 32 * 1024 * 1024
      || typeof record.byteLength !== 'number' || !Number.isSafeInteger(record.byteLength)
      || record.byteLength !== bytes.byteLength) {
      throw new Error(`${command}: artifact read body is invalid`);
    }
    return Object.freeze({
      artifactId: requiredText(record.artifactId, 'artifactId', command, MAX_IDENTIFIER_LENGTH),
      bytes: exactNimiLocalAppBytes(bytes),
      mimeType: requiredText(record.mimeType, 'mimeType', command, 128),
      byteLength: record.byteLength,
    });
  });
}

export function transcribeNimiLocalAppConversationVoice(
  input: NimiLocalAppConversationScopeInput & {
    readonly requestId: string;
    readonly mimeType: string;
    readonly audioBytes: Uint8Array;
  },
  options?: { readonly signal?: AbortSignal },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationVoiceTranscribe'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'requestId', 'mimeType', 'audioBytes'], command);
  if (!isNimiLocalAppByteView(input.audioBytes) || input.audioBytes.byteLength === 0 || input.audioBytes.byteLength > 6 * 1024 * 1024
    || !input.mimeType.startsWith('audio/') || input.mimeType.trim() !== input.mimeType
    || /[\u0000-\u001f\u007f]/u.test(input.mimeType)) {
    throw new Error(`${command}: voice input is invalid`);
  }
  const operation = invokeChecked(command, { payload: {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    requestId: requiredText(input.requestId, 'requestId', command, MAX_IDENTIFIER_LENGTH),
    mimeType: input.mimeType,
    audioBytes: copyNimiLocalAppBytes(input.audioBytes),
  } }, (value) => {
    const record = assertRecord(value, `${command} returned invalid transcription`);
    assertProjectionKeys(record, ['text'], command, 'conversation voice transcription');
    return Object.freeze({ text: projectionUtf8Content(record.text, 'text', command, 64 * 1024) });
  });
  const signal = options?.signal;
  if (!signal) return operation;
  return abortableConversationVoiceTranscription(command, input.requestId, signal, operation);
}

export function renderNimiLocalAppConversationVoice(
  input: NimiLocalAppConversationScopeInput & {
    readonly messageId: string;
    readonly requestId: string;
  },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationVoiceRender'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'messageId', 'requestId'], command);
  return invokeChecked(command, { payload: identifiers(
    input,
    ['agentHandle', 'conversationAnchorId', 'messageId', 'requestId'],
    command,
  ) }, (value) => {
    const record = assertRecord(value, `${command} returned invalid voice render`);
    assertProjectionKeys(record, ['voice'], command, 'conversation voice render');
    return Object.freeze({ voice: parseConversationVoice(record.voice, command) });
  });
}

function abortableConversationVoiceTranscription(
  command: string,
  requestId: string,
  signal: AbortSignal,
  operation: Promise<JsonObject>,
): Promise<JsonObject> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => {
      void invoke(command, { payload: { action: 'cancel', requestId } }).catch(() => undefined);
      const error = new Error('Local-app conversation voice transcription was canceled.');
      error.name = 'AbortError';
      finish(() => reject(error));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    operation.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

export function interruptNimiLocalAppConversationTurn(
  input: NimiLocalAppConversationScopeInput & { readonly expectedTurnId?: string },
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationInterruptTurn'];
  assertAllowedInputKeys(input, ['agentHandle', 'conversationAnchorId', 'expectedTurnId'], ['agentHandle', 'conversationAnchorId'], command);
  return invokeLocalAppRecord(command, {
    ...identifiers({ agentHandle: input.agentHandle, conversationAnchorId: input.conversationAnchorId }, ['agentHandle', 'conversationAnchorId'], command),
    ...(input.expectedTurnId !== undefined ? { expectedTurnId: requiredText(input.expectedTurnId, 'expectedTurnId', command, MAX_IDENTIFIER_LENGTH) } : {}),
  });
}

export async function subscribeNimiLocalAppConversation(
  input: NimiLocalAppConversationScopeInput,
): Promise<NimiLocalAppConversationSubscription> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSubscribe'];
  const scope = identifiers(input, ['agentHandle', 'conversationAnchorId'], command);
  const opened = await invokeChecked(command, { payload: scope }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['subscriptionId', 'eventName'], command, 'conversation subscription');
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      eventName: requiredText(record.eventName, 'eventName', command, MAX_IDENTIFIER_LENGTH),
    };
  });
  const subscription = new LocalAppConversationEventSubscription(command, opened.subscriptionId, refusalEpoch, (event) => {
    parseSafeProjection(event, command);
    return projectNimiLocalAppConversationEvent(event) as unknown as JsonObject;
  });
  try {
    subscription.attach(await listenShell(opened.eventName, ({ payload }) => subscription.accept(payload)));
  } catch (error) {
    await subscription.cancel().catch(() => undefined);
    throw error;
  }
  return subscription;
}

export function getNimiLocalAppConversationSnapshot(
  input: NimiLocalAppConversationScopeInput,
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.conversationSnapshot'];
  return invokeChecked(
    command,
    { payload: identifiers(input, ['agentHandle', 'conversationAnchorId'], command) },
    (value) => {
      parseSafeProjection(value, command);
      return projectNimiLocalAppConversationSnapshot(value) as unknown as JsonObject;
    },
  );
}

export function getNimiLocalAppEmbodimentSnapshot(
  input: NimiLocalAppConversationScopeInput,
): Promise<JsonObject> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSnapshot'];
  return invokeChecked(
    command,
    { payload: identifiers(input, ['agentHandle', 'conversationAnchorId'], command) },
    (value) => parseSafeProjection(value, command),
  );
}

export function subscribeNimiLocalAppEmbodiment(
  input: NimiLocalAppConversationScopeInput & { readonly afterSequence: string },
): Promise<NimiLocalAppConversationSubscription> {
  const command = NIMI_STANDARD_SHELL_COMMANDS['local-app.embodimentSubscribe'];
  assertExactInput(input, ['agentHandle', 'conversationAnchorId', 'afterSequence'], command);
  return invokeChecked(command, { payload: {
    agentHandle: requiredText(input.agentHandle, 'agentHandle', command, MAX_IDENTIFIER_LENGTH),
    conversationAnchorId: requiredText(input.conversationAnchorId, 'conversationAnchorId', command, MAX_IDENTIFIER_LENGTH),
    afterSequence: decimalUint64(input.afterSequence, 'afterSequence', command, true),
  } }, (value) => {
    const record = assertRecord(value, `${command}: subscription open is invalid`);
    assertProjectionKeys(record, ['subscriptionId'], command, 'embodiment subscription');
    return new LocalAppPullSubscription(
      command,
      requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      'embodiment',
    );
  });
}

function parseConversationVoice(value: unknown, command: string): JsonObject {
  const voice = assertRecord(value, `${command} returned invalid conversation voice`);
  assertProjectionKeys(voice, ['voiceId', 'turnId', 'messageId', 'state', 'artifactId', 'reasonCode', 'message'], command, 'conversation voice');
  if ((voice.state !== 'ready' && voice.state !== 'failed')
    || (voice.artifactId !== null && typeof voice.artifactId !== 'string')
    || (voice.reasonCode !== null && typeof voice.reasonCode !== 'string')
    || (voice.message !== null && typeof voice.message !== 'string')) {
    throw new Error(`${command}: conversation voice is invalid`);
  }
  return Object.freeze({
    ...voice,
    voiceId: parseRequiredString(voice.voiceId, 'voiceId', command),
    turnId: parseRequiredString(voice.turnId, 'turnId', command),
    messageId: parseRequiredString(voice.messageId, 'messageId', command),
  }) as JsonObject;
}

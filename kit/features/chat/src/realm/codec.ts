import { readMediaDelivery } from '@nimiplatform/kit/features/media/headless';
import type { RealmModel } from '@nimiplatform/kit/core/sdk-contract';

type RealmGeneratedMessageViewDto = RealmModel<'MessageViewDto'>;
type RealmGeneratedMessageReplyViewDto = RealmModel<'MessageReplyViewDto'>;
export type RealmSendMessageInputDto = RealmModel<'SendMessageInputDto'>;
type RealmAttachmentEnvelope = RealmModel<'AttachmentEnvelopeDto'>;
export type RealmMessagePayload =
  | { content: string }
  | { attachment: RealmAttachmentEnvelope }
  | { userId: string; snapshot?: Record<string, unknown> }
  | { url: string; title?: string }
  | {
    interactionId: string;
    amount?: number;
    tokenSymbol?: string;
    status?: string;
  }
  | {
    requestId: string;
    status: string;
    requestMessage?: string;
  };
export type RealmMessageReplyViewDto = Omit<RealmGeneratedMessageReplyViewDto, 'payload'> & {
  readonly payload: RealmMessagePayload | null;
};
export type RealmMessageViewDto = Omit<RealmGeneratedMessageViewDto, 'payload' | 'replyTo' | 'text'> & {
  readonly payload: RealmMessagePayload | null;
  readonly replyTo?: RealmMessageReplyViewDto;
  readonly text?: string | null;
};
export type RealmMessageInputPayload = NonNullable<RealmSendMessageInputDto['payload']>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const attachmentKeys = new Set([
  'targetType', 'targetId', 'displayKind', 'delivery', 'externalUrl', 'unavailable', 'width', 'height', 'duration',
]);

function normalizeAttachmentEnvelope(input: unknown): RealmAttachmentEnvelope | null {
  const record = asRecord(input);
  if (!record || record.targetType !== 'RESOURCE' || Object.keys(record).some(key => !attachmentKeys.has(key))) {
    return null;
  }
  const targetId = normalizeString(record.targetId);
  const { displayKind, unavailable = false } = record;
  if (!targetId || typeof unavailable !== 'boolean'
    || (displayKind !== undefined && displayKind !== 'IMAGE' && displayKind !== 'VIDEO'
      && displayKind !== 'AUDIO' && displayKind !== 'TEXT')) {
    return null;
  }
  const delivery = readMediaDelivery(record.delivery);
  const externalUrl = normalizeString(record.externalUrl) || null;
  if ((record.delivery != null && (!delivery || delivery.resourceId !== targetId || externalUrl))
    || (unavailable && (delivery || externalUrl))) {
    return null;
  }
  return {
    targetType: 'RESOURCE', targetId, displayKind, delivery, externalUrl, unavailable,
    width: normalizeFiniteNumber(record.width),
    height: normalizeFiniteNumber(record.height),
    duration: normalizeFiniteNumber(record.duration),
  };
}

export function normalizeRealmMessagePayload(input: unknown): RealmMessageViewDto['payload'] {
  if (input === null || input === undefined) {
    return null;
  }
  const record = asRecord(input);
  if (!record) {
    return null;
  }

  const content = normalizeString(record.content);
  if (content) {
    return { content };
  }

  if ('attachment' in record) {
    const attachment = normalizeAttachmentEnvelope(record.attachment);
    return attachment ? { attachment } : null;
  }

  const userId = normalizeString(record.userId);
  if (userId) {
    const snapshot = asRecord(record.snapshot);
    return snapshot ? { userId, snapshot } : { userId };
  }

  const url = normalizeString(record.url);
  if (url) {
    const title = normalizeString(record.title);
    return title ? { url, title } : { url };
  }

  const interactionId = normalizeString(record.interactionId);
  if (interactionId) {
    const normalized: Extract<RealmMessagePayload, { interactionId: string }> = { interactionId };
    const amount = normalizeFiniteNumber(record.amount);
    if (amount !== undefined) {
      normalized.amount = amount;
    }
    const tokenSymbol = normalizeString(record.tokenSymbol);
    if (tokenSymbol) {
      normalized.tokenSymbol = tokenSymbol;
    }
    const status = normalizeString(record.status);
    if (status) {
      normalized.status = status;
    }
    return normalized;
  }

  const requestId = normalizeString(record.requestId);
  const status = normalizeString(record.status);
  if (requestId && status) {
    const normalized: Extract<RealmMessagePayload, { requestId: string }> = {
      requestId,
      status,
    };
    const requestMessage = normalizeString(record.requestMessage);
    if (requestMessage) {
      normalized.requestMessage = requestMessage;
    }
    return normalized;
  }

  return null;
}

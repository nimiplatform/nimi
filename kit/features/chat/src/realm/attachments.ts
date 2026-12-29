import { selectMediaImage } from '@nimiplatform/kit/features/media/headless';
import { resolveNimiRealmMediaUrl } from '@nimiplatform/kit/core/sdk-contract';
import { normalizeRealmMessagePayload, type RealmMessageInputPayload, type RealmMessagePayload, type RealmMessageViewDto } from './codec.js';
import type { RealmChatTimelineDisplayModel, RealmChatTimelineMessage } from './types.js';
import { asRecord, normalizeString } from './shared.js';

type RealmAttachmentInputPayload = Extract<RealmMessageInputPayload, { attachment: unknown }>;

function requireAttachmentTargetId(value: unknown): string {
  const targetId = normalizeString(value);
  if (!targetId) {
    throw new Error('chat-attachment-target-id-required');
  }
  return targetId;
}

export function extractRealmChatAttachmentTargetId(session: { resourceId?: unknown } | null | undefined): string {
  return requireAttachmentTargetId(session?.resourceId);
}

export function createRealmChatResourceAttachmentPayload(targetId: string): RealmAttachmentInputPayload {
  return {
    attachment: {
      targetType: 'RESOURCE',
      targetId: requireAttachmentTargetId(targetId),
    },
  };
}

export function resolveRealmMessageText(
  message: Pick<RealmMessageViewDto, 'text' | 'payload'>,
  attachmentUnavailableLabel = 'Attachment unavailable',
): string {
  const text = normalizeString(message.text);
  const { payload } = message;
  if (payload && 'attachment' in payload && payload.attachment.unavailable) {
    return text ? `${text}\n${attachmentUnavailableLabel}` : attachmentUnavailableLabel;
  }
  if (text || !payload) return text;
  if ('content' in payload) return normalizeString(payload.content);
  if ('url' in payload) return normalizeString(payload.title) || payload.url;
  if ('userId' in payload) {
    return normalizeString(payload.snapshot?.displayName) || `@${normalizeString(payload.snapshot?.handle) || payload.userId}`;
  }
  return resolveRealmChatAttachmentPreviewText(payload);
}

export function resolveRealmChatAttachmentPreviewText(payload: unknown): string {
  const attachment = resolveTimelineAttachmentRecord(payload);
  if (attachment?.unavailable === true) return 'Attachment unavailable';
  switch (attachment?.displayKind) {
    case 'IMAGE':
      return 'Image';
    case 'VIDEO':
      return 'Video';
    case 'AUDIO':
      return 'Audio';
    case 'TEXT':
      return 'Text';
    default:
      return '';
  }
}

export function resolveTimelineAttachmentRecord(payload: unknown): Record<string, unknown> | null {
  return asRecord(asRecord(payload)?.attachment);
}

// @nimi-authority: rule.nimi.platform.ui-design-system.media-delivery
export function resolveRealmChatMediaUrl(payload: unknown, realmBaseUrl: string): string {
  return resolveRealmChatPayloadMediaUrl(normalizeRealmMessagePayload(payload), realmBaseUrl);
}

export function resolveRealmChatPayloadMediaUrl(payload: RealmMessagePayload | null, realmBaseUrl: string): string {
  if (!payload || !('attachment' in payload) || payload.attachment.unavailable) return '';
  const { delivery, externalUrl } = payload.attachment;
  if (delivery) return delivery.previewUrl ?? delivery.video?.hlsUrl ?? selectMediaImage(delivery, 'chat')?.src ?? '';
  return resolveNimiRealmMediaUrl({ realmBaseUrl, mediaUrl: externalUrl ?? '' }) || '';
}

export function getRealmChatTimelineDisplayModel(
  message: RealmChatTimelineMessage,
  currentUserId: string,
  attachmentUnavailableLabel?: string,
): RealmChatTimelineDisplayModel {
  const attachment = message.payload && 'attachment' in message.payload ? message.payload.attachment : null;
  const isAvailable = message.type === 'ATTACHMENT' && !attachment?.unavailable;
  const isImageMessage = isAvailable && attachment?.displayKind === 'IMAGE';
  const isVideoMessage = isAvailable && attachment?.displayKind === 'VIDEO';
  const isMediaMessage = isImageMessage || isVideoMessage;
  return {
    isMe: message.deliveryState !== 'sent' || message.senderId === currentUserId,
    kind: isImageMessage ? 'image' : isVideoMessage ? 'video' : 'text',
    isImageMessage,
    isVideoMessage,
    isMediaMessage,
    resolvedText: resolveRealmMessageText(message, attachmentUnavailableLabel),
    localPreviewUrl: message.localPreviewUrl || null,
    isUploadingMedia: message.localUploadState === 'uploading',
    showDeliveryState: message.deliveryState !== 'sent',
    deliveryState: message.deliveryState,
    deliveryError: message.deliveryError || null,
  };
}

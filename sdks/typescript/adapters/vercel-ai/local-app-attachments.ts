import type { NimiGenerateTextRequest } from '@nimiplatform/sdk/ai';
import type { NimiLocalAppAIConsumptionClient, NimiLocalAppArtifactStreamInput } from '@nimiplatform/sdk/app';
import type { NimiMessage, NimiMessagePart } from '@nimiplatform/sdk/contracts';
import { createNimiError } from '@nimiplatform/sdk';

function invalid(message: string): never {
  throw createNimiError({ code: 'SDK_ADAPTER_INPUT_INVALID', reasonCode: 'SDK_ADAPTER_INPUT_INVALID', message, actionHint: 'provide_supported_attachment', source: 'sdk' });
}

// File bytes are uploaded explicitly through the same protected App client.
// Only transport base64 is decoded here; Runtime owns content admission.
export async function prepareLocalAppAttachments(request: NimiGenerateTextRequest, ai: NimiLocalAppAIConsumptionClient): Promise<NimiGenerateTextRequest> {
  const messages: NimiMessage[] = [];
  for (const message of request.messages) {
    const content: NimiMessagePart[] = [];
    for (const part of message.content) {
      request.signal?.throwIfAborted();
      if (part.type !== 'file') {
        content.push(part);
        continue;
      }
      if (/^http:\/\//i.test(part.data)) {
        invalid('Plaintext http:// URLs are rejected; use https:// or upload file bytes.');
      }
      if (/^https:\/\//i.test(part.data)) {
        if (part.mediaType === 'application/pdf') invalid('PDF input requires original document bytes.');
        content.push(part);
        continue;
      }
      const supportedMedia = part.mediaType.startsWith('image/')
        || part.mediaType === 'audio/wav'
        || part.mediaType === 'audio/mpeg'
        || part.mediaType === 'video/mp4'
        || part.mediaType === 'application/pdf';
      if (message.role !== 'user' || !supportedMedia) {
        invalid('Local App framework uploads require a user image, WAV, MP3, MP4 or PDF.');
      }
      let encoded = part.data;
      if (encoded.startsWith('data:')) {
        const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]*)$/.exec(encoded);
        if (!match || match[1] !== part.mediaType) invalid('File data URL does not match its declared media type.');
        encoded = match[2]!;
      }
      let binary: string;
      try { binary = atob(encoded); } catch { return invalid('File content must be a URL or base64 file data.'); }
      if (!binary.length) invalid('File content is empty.');
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < bytes.length; index++) {
        bytes[index] = binary.charCodeAt(index);
      }
      const uploaded = await ai.artifacts.uploadStream({ body: bytes, mimeType: part.mediaType as NimiLocalAppArtifactStreamInput['mimeType'], signal: request.signal });
      request.signal?.throwIfAborted();
      content.push({ type: 'artifact-ref', artifactId: uploaded.artifactId, mediaType: uploaded.mimeType, ...(part.filename ? { displayName: part.filename } : {}) });
    }
    messages.push({ ...message, content });
  }
  return { ...request, messages };
}

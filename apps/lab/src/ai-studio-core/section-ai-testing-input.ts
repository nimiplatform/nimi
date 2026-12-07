import type { StudioResultKind } from './module-registration.js';
import type { NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai';

export const STUDIO_TEXT_MEDIA_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/wav',
  'audio/mpeg',
  'video/mp4',
  'application/pdf',
] as const;

export type StudioTextMediaMime = (typeof STUDIO_TEXT_MEDIA_MIMES)[number];

const STUDIO_TEXT_MEDIA_EXTENSIONS: Readonly<Record<StudioTextMediaMime, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
  'application/pdf': 'pdf',
};

export function isSupportedStudioTextMediaMime(value: string): value is StudioTextMediaMime {
  return (STUDIO_TEXT_MEDIA_MIMES as readonly string[]).includes(value);
}

export function studioTextMediaExtension(mimeType: StudioTextMediaMime): string {
  return STUDIO_TEXT_MEDIA_EXTENSIONS[mimeType];
}

const STUDIO_TEXT_MEDIA_FEATURES = ['input.image', 'input.audio', 'input.video', 'input.pdf', 'input.document'] as const;

function textAttachmentFeatureCandidates(mediaType: string): readonly string[] | null {
  if (mediaType.startsWith('image/')) return ['input.image'];
  if (mediaType.startsWith('audio/')) return ['input.audio'];
  if (mediaType.startsWith('video/')) return ['input.video'];
  if (mediaType === 'application/pdf') return ['input.pdf', 'input.document'];
  return null;
}

export function textStudioMediaInputAvailable(snapshot: NimiAIConfigSnapshot, mediaType?: string): boolean {
  const requiredFeatures = mediaType ? textAttachmentFeatureCandidates(mediaType) : undefined;
  if (requiredFeatures === null) return false;
  const selection = snapshot.effectiveSelections.find((item) => item.capabilityContract === 'text.generate');
  if (selection?.state !== 'ready') return false;
  const resource = selection.resource;
  const profile = selection.capabilityProfile
    ?? (resource?.oneofKind === 'cloud'
      ? resource.cloud.target.capabilityProfile
      : resource?.oneofKind === 'local'
        ? resource.local.capabilityProfile
        : resource?.oneofKind === 'external'
          ? resource.external.target.capabilityProfile
          : undefined);
  const acceptedAttachmentMimes = profile?.detail?.oneofKind === 'text'
    ? profile.detail.text.acceptedAttachmentMimes
    : [];
  const profileSupports = mediaType
    ? acceptedAttachmentMimes.includes(mediaType)
    : acceptedAttachmentMimes.length > 0;
  if (resource?.oneofKind === 'cloud') {
    if (resource.cloud.target.state !== 'ready') return false;
    if (profileSupports) return true;
    const features = requiredFeatures ?? STUDIO_TEXT_MEDIA_FEATURES;
    return features.some((feature) => resource.cloud.target.supportedFeatures.includes(feature));
  }
  if (resource?.oneofKind === 'local') {
    if (resource.local.state !== 'ready') return false;
    if (profileSupports) return true;
    const features = requiredFeatures ?? STUDIO_TEXT_MEDIA_FEATURES;
    return features.some((feature) => resource.local.configuredFeatures.includes(feature) && resource.local.implementationSupportedFeatures.includes(feature));
  }
  if (resource?.oneofKind === 'external') {
    if (resource.external.target.state !== 'ready') return false;
    if (profileSupports) return true;
    const features = requiredFeatures ?? STUDIO_TEXT_MEDIA_FEATURES;
    return features.some((feature) => resource.external.target.supportedFeatures.includes(feature));
  }
  return false;
}

export function usesVerbatimStudioPrompt(capabilityId: string): boolean {
  return capabilityId === 'audio.synthesize'
    || capabilityId === 'audio.transcribe'
    || capabilityId === 'voice.create'
    || capabilityId === 'music.generate'
    || capabilityId === 'vision.locate';
}

export function hasStudioCapabilityRunInput(input: {
  requiresPrompt: boolean;
  prompt: string;
  hasAlternativeInput: boolean;
}): boolean {
  return !input.requiresPrompt || Boolean(input.prompt.trim()) || input.hasAlternativeInput;
}

export function canCancelStudioCapabilityRun(input: {
  capabilityId: string;
  resultKind: StudioResultKind;
  hasMediaInput?: boolean;
}): boolean {
  return input.capabilityId === 'chat.stream'
    || (input.capabilityId === 'text.generate' && input.hasMediaInput === true)
    || input.resultKind === 'text-exchange'
    || input.resultKind === 'artifacts'
    || input.resultKind === 'text-annotation'
    || input.resultKind === 'text-decision'
    || input.resultKind === 'transcript'
    || input.resultKind === 'vision-locate'
    || input.resultKind === 'speaker-embedding'
    || input.resultKind === 'voice-asset';
}

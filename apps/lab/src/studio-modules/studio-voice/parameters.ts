import {
  CLOUD_ONLY_STUDIO_PARAMETER,
  LOCAL_AND_CLOUD_STUDIO_PARAMETER,
  SUPPORTED_STUDIO_PARAMETER,
  defineStudioParameters,
} from '../../ai-studio-core/parameters.js';
import { audioMimeTypeFromUrl, isHttpsUrl } from './audio-url.js';

export type StudioSpeechSynthesizeParameters = {
  voiceKind?: 'preset' | 'asset';
  voicePreset?: string;
  voiceAssetId?: string;
  language?: string;
  audioFormat?: string;
  sampleRateHz?: number;
  speed?: number;
  pitch?: number;
  volume?: number;
  emotion?: string;
  timingMode?: 'unspecified' | 'none' | 'word' | 'char';
};

export type StudioAudioFile = {
  name: string;
  mimeType: string;
  sizeBytes: number;
  bytes: Uint8Array;
};

export type StudioSpeechTranscribeParameters = {
  audioFile?: StudioAudioFile;
  localOnly?: boolean;
  mimeType?: string;
  language?: string;
  timestamps?: boolean;
  diarization?: boolean;
  speakerCount?: number;
  prompt?: string;
  responseFormat?: string;
};

export type StudioVoiceCreateParameters = {
  creationSource?: 'reference-audio' | 'text-description';
  referenceAudioFile?: StudioAudioFile;
  referenceAudioUri?: string;
  languageHints?: string;
  preferredName?: string;
  previewText?: string;
  language?: string;
};

export const MAX_STUDIO_AUDIO_UPLOAD_BYTES = 32 * 1024 * 1024;
export const MAX_STUDIO_VOICE_REFERENCE_AUDIO_BYTES = 20 * 1024 * 1024;

const LOCAL_TEXT_CLOUD_CONFIGURABLE = Object.freeze({
  local: { kind: 'fixed', value: 'text' } as const,
  cloud: SUPPORTED_STUDIO_PARAMETER,
});

// Route-level availability does not promise support from every selected model.
// Runtime validates the exact voice, format, language and timing request.
export const studioSpeechSynthesizeParameters = defineStudioParameters<StudioSpeechSynthesizeParameters>({
  initial: () => ({}),
  restoreRecordedParameters: (snapshot) => {
    if (!snapshot) return null;
    const strings = new Set(['voiceKind', 'voicePreset', 'voiceAssetId', 'language', 'audioFormat', 'emotion', 'timingMode']);
    const numbers = new Set(['sampleRateHz', 'speed', 'pitch', 'volume']);
    for (const [key, value] of Object.entries(snapshot)) {
      if (strings.has(key)) { if (typeof value !== 'string') return null; }
      else if (numbers.has(key)) { if (typeof value !== 'number' || !Number.isFinite(value)) return null; }
      else return null;
    }
    if (snapshot.voiceKind !== undefined && snapshot.voiceKind !== 'preset' && snapshot.voiceKind !== 'asset') return null;
    if (snapshot.timingMode !== undefined && !['unspecified', 'none', 'word', 'char'].includes(String(snapshot.timingMode))) return null;
    return { ...snapshot } as StudioSpeechSynthesizeParameters;
  },
  routeMatrix: {
    voiceKind: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    voicePreset: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    voiceAssetId: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    language: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    audioFormat: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    sampleRateHz: CLOUD_ONLY_STUDIO_PARAMETER,
    speed: CLOUD_ONLY_STUDIO_PARAMETER,
    pitch: CLOUD_ONLY_STUDIO_PARAMETER,
    volume: CLOUD_ONLY_STUDIO_PARAMETER,
    emotion: CLOUD_ONLY_STUDIO_PARAMETER,
    timingMode: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
  },
});

export const studioSpeechTranscribeParameters = defineStudioParameters<StudioSpeechTranscribeParameters>({
  initial: () => ({}),
  restoreRecordedParameters: (snapshot, _result, recordedPrompt) => {
    // File history retains a label, not bytes. Only a saved HTTPS URL and
    // its complete scalar request can be replayed without a new selection.
    if (!snapshot || !recordedPrompt || !isHttpsUrl(recordedPrompt)) return null;
    const strings = new Set(['mimeType', 'language', 'prompt', 'responseFormat']);
    for (const [key, value] of Object.entries(snapshot)) {
      if (strings.has(key)) { if (typeof value !== 'string') return null; }
      else if (key === 'timestamps' || key === 'diarization' || key === 'localOnly') { if (typeof value !== 'boolean') return null; }
      else if (key === 'speakerCount') { if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 32) return null; }
      else return null;
    }
    if (!String(snapshot.mimeType ?? '').trim() && !audioMimeTypeFromUrl(recordedPrompt)) return null;
    return { ...snapshot } as StudioSpeechTranscribeParameters;
  },
  routeMatrix: {
    audioFile: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    localOnly: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    mimeType: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    language: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    timestamps: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    diarization: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    speakerCount: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    prompt: CLOUD_ONLY_STUDIO_PARAMETER,
    responseFormat: LOCAL_TEXT_CLOUD_CONFIGURABLE,
  },
  summarize: (parameters) => ({
    ...parameters,
    ...(parameters.audioFile ? {
      audioFile: `${parameters.audioFile.name} (${parameters.audioFile.sizeBytes} bytes)`,
    } : {}),
  }),
  hasAlternativeInput: (parameters) => Boolean(parameters.audioFile),
});

export type StudioVoiceReferenceInputSupport = {
  readonly supportsBytes: boolean;
  readonly supportsUri: boolean;
  readonly textMode: 'optional' | 'required' | 'unsupported';
  readonly mimeTypes: readonly string[];
  readonly maxBytes?: number;
};

export function voiceReferenceInput(
  selection?: import('@nimiplatform/sdk/ai').NimiAIConfigEffectiveSelection,
): StudioVoiceReferenceInputSupport | undefined {
  const resource = selection?.resource;
  const profile = selection?.capabilityProfile
    ?? (resource?.oneofKind === 'cloud'
      ? resource.cloud.target.capabilityProfile
      : resource?.oneofKind === 'local'
        ? resource.local.capabilityProfile
        : resource?.oneofKind === 'external'
          ? resource.external.target.capabilityProfile
          : undefined);
  const audioRole = profile?.inputRoles.find(
    (role) => (role.role === 'reference' || role.role === 'source') && role.mediaKind === 'audio',
  );
  if (!audioRole) return undefined;
  const supportsBytes = audioRole.carrierMode === 'artifact_only' || audioRole.carrierMode === 'artifact_or_https_url';
  const supportsUri = audioRole.carrierMode === 'https_url_only' || audioRole.carrierMode === 'artifact_or_https_url';
  const rawTextMode = profile?.detail?.oneofKind === 'speech'
    ? profile.detail.speech.referenceTextMode
    : undefined;
  const textMode = rawTextMode === 'required' || rawTextMode === 'unsupported' ? rawTextMode : 'optional';
  return {
    supportsBytes,
    supportsUri,
    textMode,
    mimeTypes: audioRole.acceptedMimeTypes,
    ...(audioRole.maxItemBytes !== undefined ? { maxBytes: audioRole.maxItemBytes } : {}),
  };
}

export const studioVoiceCreateParameters = defineStudioParameters<StudioVoiceCreateParameters>({
  initial: () => ({ creationSource: 'text-description' }),
  routeMatrix: {
    creationSource: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    referenceAudioFile: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    referenceAudioUri: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    languageHints: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    preferredName: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    previewText: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    language: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
  },
  requiredInputIssue: (parameters, selection, prompt) => {
    if (parameters.creationSource !== 'reference-audio') return undefined;
    const support = voiceReferenceInput(selection);
    if (parameters.referenceAudioUri?.trim()) {
      if (!support?.supportsUri || parameters.referenceAudioFile) return 'Studio.parameters.voiceReferenceUnsupported';
      try {
        const url = new URL(parameters.referenceAudioUri.trim());
        if (url.protocol !== 'https:' || url.username || url.password) return 'Studio.parameters.voiceReferenceUriInvalid';
      } catch { return 'Studio.parameters.voiceReferenceUriInvalid'; }
    } else if (!parameters.referenceAudioFile || !support?.supportsBytes) return 'Studio.parameters.voiceReferenceUnsupported';
    else if (support.mimeTypes.length && !support.mimeTypes.includes(parameters.referenceAudioFile.mimeType)) return 'Studio.parameters.voiceReferenceMimeUnsupported';
    if (support?.textMode === 'unsupported' && prompt?.trim()) return 'Studio.parameters.voiceReferenceClearText';
    if (support?.textMode === 'required' && !prompt?.trim()) return 'Studio.parameters.voiceReferenceNeedsText';
    return undefined;
  },
  summarize: ({ referenceAudioUri, ...parameters }) => ({
    ...parameters,
    ...(referenceAudioUri ? { referenceAudioSource: 'uri' } : {}),
    ...(parameters.referenceAudioFile ? {
      referenceAudioFile: `${parameters.referenceAudioFile.name} (${parameters.referenceAudioFile.sizeBytes} bytes)`,
    } : {}),
  }),
  hasAlternativeInput: (parameters) => parameters.creationSource === 'reference-audio' && Boolean(parameters.referenceAudioFile || parameters.referenceAudioUri?.trim()),
});

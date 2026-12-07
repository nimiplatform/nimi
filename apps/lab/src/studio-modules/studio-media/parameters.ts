import type { NimiImageControlType, NimiMediaInputItem } from '@nimiplatform/sdk/ai';
import {
  CLOUD_ONLY_STUDIO_PARAMETER,
  LOCAL_AND_CLOUD_STUDIO_PARAMETER,
  LOCAL_ONLY_STUDIO_PARAMETER,
  SUPPORTED_STUDIO_PARAMETER,
  UNSUPPORTED_STUDIO_PARAMETER,
  defineStudioParameters,
} from '../../ai-studio-core/parameters.js';
import type { StudioManagedArtifact } from '../../ai-studio-core/runtime-types.js';

const audioMimeTypes = ['audio/wav', 'audio/mpeg', 'audio/flac'] as const;
const recordedMediaStrings = new Set(['sourceRelativePath', 'sourceName', 'sourceMimeType', 'requestedPart',
  'targetKind', 'targetRelativePath', 'targetName', 'targetMimeType', 'targetPresetVoiceId', 'targetVoiceAssetId']);
const recordedMediaRanges = new Set(['startSeconds', 'endSeconds', 'sourceStartSeconds', 'sourceEndSeconds', 'targetStartSeconds', 'targetEndSeconds']);

function restoreMediaControls(snapshot: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
  const restored: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined || key === 'recoverySubmissionId') continue;
    if (recordedMediaStrings.has(key)) {
      if (typeof value !== 'string') return null;
    } else if (recordedMediaRanges.has(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    } else if (key === 'semitoneShift') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < -12 || value > 12) return null;
    } else if (key === 'includeInstrumentParts') {
      if (typeof value !== 'boolean') return null;
    } else if (key === 'requestedFormats') {
      if (!Array.isArray(value) || !value.length || value.some(item => !['abc', 'midi', 'timeline'].includes(String(item)))) return null;
    } else return null;
    restored[key] = Array.isArray(value) ? [...value] : value;
  }
  return restored;
}

function restoreAudioReference(restored: Record<string, unknown>, role: 'source' | 'target', saved?: StudioManagedArtifact): boolean {
  const path = saved?.relativePath ?? restored[`${role}RelativePath`];
  const mime = saved?.mediaType ?? restored[`${role}MimeType`];
  if (typeof path !== 'string' || !path.trim() || !audioMimeTypes.includes(mime as typeof audioMimeTypes[number])) return false;
  restored[`${role}RelativePath`] = path;
  restored[`${role}MimeType`] = mime;
  const name = saved?.displayName ?? restored[`${role}Name`];
  if (typeof name === 'string') restored[`${role}Name`] = name;
  return true;
}

function recordedRangeValid(restored: Record<string, unknown>, start: string, end: string): boolean {
  return restored[end] === undefined || Number(restored[end]) > Number(restored[start] ?? 0);
}

export type StudioImageGenerationParameters = {
  controlImageArtifactId?: string;
  controlType?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  controlStrength?: number;
  negativePrompt?: string;
  count?: number;
  size?: string;
  seed?: number;
  aspectRatio?: string;
  quality?: string;
  style?: string;
  referenceImage?: string;
  additionalReferenceImages?: string[];
  referenceImageArtifactId?: string;
  additionalReferenceImageArtifactIds?: string[];
  mask?: string;
  maskArtifactId?: string;
  complexity?: '' | 'low' | 'medium' | 'high';
  outputFormat?: '' | 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';
  markup?: string;
  markupArtifactId?: string;
  frameCount?: number;
  frameDurationMs?: number;
};

export type StudioVideoGenerationParameters = {
  mode?: 't2v' | 'i2v-first-frame' | 'i2v-first-last' | 'i2v-reference';
  firstFrameImageUrl?: string;
  firstFrameArtifactId?: string;
  lastFrameImageUrl?: string;
  lastFrameArtifactId?: string;
  referenceArtifactId?: string;
  additionalReferenceArtifactIds?: string[];
  referenceVideoUrls?: string[];
  referenceAudioUrls?: string[];
  referenceAudioArtifactIds?: string[];
  referenceVideoArtifactIds?: string[];
  negativePrompt?: string;
  resolution?: string;
  frames?: number;
  seed?: number;
  generateAudio?: boolean;
  ratio?: string;
  durationSeconds?: number;
  fps?: number;
  cameraFixed?: boolean;
  watermark?: boolean;
  draft?: boolean;
  returnLastFrame?: boolean;
  serviceTier?: string;
  executionExpiresAfterSeconds?: number;
};

export type StudioMusicGenerationParameters = {
  lyrics?: string;
  durationSeconds?: number;
  seed?: number;
  instrumental?: boolean;
  returnGeneratedScore?: boolean;
  scoreRelativePath?: string;
  scoreName?: string;
  recoverySubmissionId?: string;
  scoreConditioning?: 'melody-only' | 'melody-and-harmony';
};

export type StudioMusicTranscriptionParameters = {
  sourceRelativePath?: string;
  sourceName?: string;
  sourceMimeType?: 'audio/wav' | 'audio/mpeg' | 'audio/flac';
  requestedFormats?: ('abc' | 'midi' | 'timeline')[];
  requestedPart?: 'vocal-melody' | 'lead-sheet' | 'full-arrangement' | 'note-events';
  startSeconds?: number;
  endSeconds?: number;
  recoverySubmissionId?: string;
};

export const studioMusicTranscribeParameters = defineStudioParameters<StudioMusicTranscriptionParameters>({
  initial: () => ({}),
  restoreRecordedParameters: (snapshot, result) => {
    if (!snapshot) return null;
    const restored = restoreMediaControls(snapshot);
    const saved = result?.ok && result.kind === 'artifacts' ? result.musicTranscription?.sourceAudio : undefined;
    if (!restored || !restoreAudioReference(restored, 'source', saved)) return null;
    if (!['vocal-melody', 'lead-sheet', 'full-arrangement', 'note-events'].includes(String(restored.requestedPart))
      || !Array.isArray(restored.requestedFormats) || !restored.requestedFormats.length
      || !recordedRangeValid(restored, 'startSeconds', 'endSeconds')) return null;
    return restored as StudioMusicTranscriptionParameters;
  },
  hasAlternativeInput: (value) => Boolean(value.sourceRelativePath || value.recoverySubmissionId),
  routeMatrix: Object.fromEntries(['sourceRelativePath', 'sourceName', 'sourceMimeType', 'requestedFormats', 'requestedPart', 'startSeconds', 'endSeconds', 'recoverySubmissionId'].map(key => [key, LOCAL_ONLY_STUDIO_PARAMETER])),
});

export type StudioVoiceConvertParameters = {
  sourceRelativePath?: string;
  sourceName?: string;
  sourceMimeType?: 'audio/wav' | 'audio/mpeg' | 'audio/flac';
  sourceStartSeconds?: number;
  sourceEndSeconds?: number;
  targetKind?: 'reference-audio' | 'preset' | 'voice-asset';
  targetRelativePath?: string;
  targetName?: string;
  targetMimeType?: 'audio/wav' | 'audio/mpeg' | 'audio/flac';
  targetStartSeconds?: number;
  targetEndSeconds?: number;
  targetPresetVoiceId?: string;
  targetVoiceAssetId?: string;
  semitoneShift?: number;
  recoverySubmissionId?: string;
};

function voiceConvertTargetReady(value: StudioVoiceConvertParameters): boolean {
  if (value.targetKind === 'preset') return Boolean(value.targetPresetVoiceId?.trim());
  if (value.targetKind === 'voice-asset') return Boolean(value.targetVoiceAssetId?.trim());
  return value.targetKind === 'reference-audio' ? Boolean(value.targetRelativePath && value.targetMimeType) : false;
}

export const studioVoiceConvertParameters = defineStudioParameters<StudioVoiceConvertParameters>({
  initial: () => ({}),
  restoreRecordedParameters: (snapshot, result) => {
    if (!snapshot) return null;
    const restored = restoreMediaControls(snapshot);
    const saved = result?.ok && result.kind === 'artifacts' ? result.voiceConversion : undefined;
    if (!restored || !restoreAudioReference(restored, 'source', saved?.sourceVocal)) return null;
    if (saved?.targetVoice || restored.targetKind === 'reference-audio') {
      if (!restoreAudioReference(restored, 'target', saved?.targetVoice)) return null;
      restored.targetKind = 'reference-audio';
    } else if (restored.targetKind === 'preset') {
      if (typeof restored.targetPresetVoiceId !== 'string' || !restored.targetPresetVoiceId.trim()) return null;
    } else if (restored.targetKind === 'voice-asset') {
      if (typeof restored.targetVoiceAssetId !== 'string' || !restored.targetVoiceAssetId.trim()) return null;
    } else return null;
    if (!recordedRangeValid(restored, 'sourceStartSeconds', 'sourceEndSeconds')
      || !recordedRangeValid(restored, 'targetStartSeconds', 'targetEndSeconds')) return null;
    return restored as StudioVoiceConvertParameters;
  },
  hasAlternativeInput: (value) => Boolean(value.recoverySubmissionId
    || (value.sourceRelativePath && value.sourceMimeType && voiceConvertTargetReady(value))),
  routeMatrix: Object.fromEntries(['sourceRelativePath', 'sourceName', 'sourceMimeType', 'sourceStartSeconds', 'sourceEndSeconds',
    'targetKind', 'targetRelativePath', 'targetName', 'targetMimeType', 'targetStartSeconds', 'targetEndSeconds',
    'targetPresetVoiceId', 'targetVoiceAssetId', 'semitoneShift', 'recoverySubmissionId'].map(key => [key, LOCAL_ONLY_STUDIO_PARAMETER])),
});

export type StudioAudioSeparateParameters = {
  sourceRelativePath?: string;
  sourceName?: string;
  sourceMimeType?: 'audio/wav' | 'audio/mpeg' | 'audio/flac';
  startSeconds?: number;
  endSeconds?: number;
  includeInstrumentParts?: boolean;
  recoverySubmissionId?: string;
};

export const studioAudioSeparateParameters = defineStudioParameters<StudioAudioSeparateParameters>({
  initial: () => ({}),
  restoreRecordedParameters: (snapshot, result) => {
    const saved = result?.ok && result.kind === 'artifacts' ? result.audioSeparation : undefined;
    // A saved separation request itself records full-source versus range.
    // Without it, absent request context cannot be treated as empty controls.
    if (!snapshot && !saved?.request) return null;
    const restored = restoreMediaControls(snapshot ?? {});
    if (!restored || !restoreAudioReference(restored, 'source', saved?.sourceAudio)) return null;
    if (restored.startSeconds === undefined && restored.endSeconds === undefined && saved?.request?.kind === 'range') {
      restored.startSeconds = saved.request.startSeconds;
      if (saved.request.endSeconds !== undefined) restored.endSeconds = saved.request.endSeconds;
    }
    if (!recordedRangeValid(restored, 'startSeconds', 'endSeconds')) return null;
    return restored as StudioAudioSeparateParameters;
  },
  hasAlternativeInput: (value) => Boolean(value.sourceRelativePath || value.recoverySubmissionId),
  routeMatrix: Object.fromEntries(['sourceRelativePath', 'sourceName', 'sourceMimeType', 'startSeconds', 'endSeconds',
    'includeInstrumentParts', 'recoverySubmissionId'].map(key => [key, LOCAL_ONLY_STUDIO_PARAMETER])),
});

const LOCAL_APP_UNAVAILABLE = Object.freeze({
  local: UNSUPPORTED_STUDIO_PARAMETER,
  cloud: UNSUPPORTED_STUDIO_PARAMETER,
});

export const MAX_STUDIO_ARTIFACT_UPLOAD_BYTES = 32 * 1024 * 1024;

export const studioImageGenerateParameters = defineStudioParameters<StudioImageGenerationParameters>({
  initial: () => ({}),
  restoreRecordedParameters: (snapshot) => {
    if (!snapshot) return null;
    const strings = new Set(['negativePrompt', 'size', 'aspectRatio', 'quality', 'style', 'referenceImage', 'referenceImageArtifactId', 'mask', 'maskArtifactId', 'complexity', 'outputFormat', 'markup', 'markupArtifactId', 'controlImageArtifactId']);
    const stringArrays = new Set(['additionalReferenceImages', 'additionalReferenceImageArtifactIds']);
    const numbers = new Set(['count', 'seed', 'frameCount', 'frameDurationMs', 'controlType', 'controlStrength']);
    const restored: Record<string, unknown> = {};
    for (const [key,value] of Object.entries(snapshot)) {
      if (value === undefined) continue;
      if (stringArrays.has(key)) {
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return null;
        restored[key] = [...value];
        continue;
      }
      if (strings.has(key) ? typeof value !== 'string' : numbers.has(key) ? typeof value !== 'number' || !Number.isFinite(value) : true) return null;
      restored[key] = value;
    }
    return restored as StudioImageGenerationParameters;
  },
  routeMatrix: {
    negativePrompt: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    count: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    size: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    seed: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    aspectRatio: CLOUD_ONLY_STUDIO_PARAMETER,
    quality: CLOUD_ONLY_STUDIO_PARAMETER,
    style: CLOUD_ONLY_STUDIO_PARAMETER,
    referenceImage: CLOUD_ONLY_STUDIO_PARAMETER,
    additionalReferenceImages: CLOUD_ONLY_STUDIO_PARAMETER,
    referenceImageArtifactId: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    additionalReferenceImageArtifactIds: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    mask: CLOUD_ONLY_STUDIO_PARAMETER,
    maskArtifactId: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    complexity: CLOUD_ONLY_STUDIO_PARAMETER,
    outputFormat: CLOUD_ONLY_STUDIO_PARAMETER,
    markup: CLOUD_ONLY_STUDIO_PARAMETER,
    markupArtifactId: CLOUD_ONLY_STUDIO_PARAMETER,
    frameCount: CLOUD_ONLY_STUDIO_PARAMETER,
    frameDurationMs: CLOUD_ONLY_STUDIO_PARAMETER,
    controlImageArtifactId: LOCAL_ONLY_STUDIO_PARAMETER,
    controlType: LOCAL_ONLY_STUDIO_PARAMETER,
    controlStrength: LOCAL_ONLY_STUDIO_PARAMETER,
  },
});

const IMAGE_CONTROL_TYPE_BY_INDEX: Readonly<Record<1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, NimiImageControlType>> = Object.freeze({
  1: 'openpose',
  2: 'depth',
  3: 'scribble',
  4: 'canny',
  5: 'normal',
  6: 'segment',
  7: 'tile',
  8: 'repaint',
});

export function studioImageInputs(parameters: StudioImageGenerationParameters = {}): readonly NimiMediaInputItem[] {
  const inputs: NimiMediaInputItem[] = [];
  const referenceArtifactIds = [
    ...(parameters.referenceImageArtifactId?.trim() ? [parameters.referenceImageArtifactId.trim()] : []),
    ...(parameters.additionalReferenceImageArtifactIds ?? []).map((id) => id.trim()).filter(Boolean),
  ];
  for (const artifactId of referenceArtifactIds) {
    inputs.push({
      role: 'reference',
      mediaKind: 'image',
      ref: { artifactId },
    });
  }
  const referenceUrls = [
    ...(parameters.referenceImage?.trim() ? [parameters.referenceImage.trim()] : []),
    ...(parameters.additionalReferenceImages ?? []).map((url) => url.trim()).filter(Boolean),
  ];
  for (const httpsUrl of referenceUrls) {
    inputs.push({
      role: 'reference',
      mediaKind: 'image',
      ref: { httpsUrl },
    });
  }
  if (parameters.maskArtifactId?.trim()) {
    inputs.push({
      role: 'mask',
      mediaKind: 'image',
      ref: { artifactId: parameters.maskArtifactId.trim() },
    });
  } else if (parameters.mask?.trim()) {
    inputs.push({
      role: 'mask',
      mediaKind: 'image',
      ref: { httpsUrl: parameters.mask.trim() },
    });
  }
  if (parameters.markupArtifactId?.trim()) {
    inputs.push({
      role: 'markup',
      mediaKind: 'image',
      ref: { artifactId: parameters.markupArtifactId.trim() },
    });
  } else if (parameters.markup?.trim()) {
    inputs.push({
      role: 'markup',
      mediaKind: 'image',
      ref: { httpsUrl: parameters.markup.trim() },
    });
  }
  if (parameters.controlImageArtifactId?.trim() && parameters.controlType !== undefined) {
    const controlType = IMAGE_CONTROL_TYPE_BY_INDEX[parameters.controlType];
    if (controlType) {
      inputs.push({
        role: 'control',
        mediaKind: 'image',
        ref: { artifactId: parameters.controlImageArtifactId.trim() },
        attributes: {
          controlType,
          ...(parameters.controlStrength === undefined ? {} : { strength: parameters.controlStrength }),
        },
      });
    }
  }
  return inputs;
}

export function studioVideoInput(parameters: StudioVideoGenerationParameters = {}):
  | { ok: true; inputs: readonly NimiMediaInputItem[] }
  | { ok: false; issue: string } {
  const inputs: NimiMediaInputItem[] = [];
  if (parameters.mode === 'i2v-first-frame' || parameters.mode === 'i2v-first-last') {
    const frames = [
      { role: 'first_frame' as const, artifactId: parameters.firstFrameArtifactId, url: parameters.firstFrameImageUrl, issue: 'Studio.parameters.videoFirstFrameRequired' },
      ...(parameters.mode === 'i2v-first-last'
        ? [{ role: 'last_frame' as const, artifactId: parameters.lastFrameArtifactId, url: parameters.lastFrameImageUrl, issue: 'Studio.parameters.videoLastFrameRequired' }]
        : []),
    ];
    for (const frame of frames) {
      const artifactId = frame.artifactId?.trim();
      const url = frame.url?.trim();
      if (Boolean(artifactId) === Boolean(url)) return { ok: false, issue: frame.issue };
      inputs.push({
        role: frame.role,
        mediaKind: 'image',
        ref: artifactId ? { artifactId } : { httpsUrl: url! },
      });
    }
  } else if (parameters.mode === 'i2v-reference') {
    const imageIds = [
      ...(parameters.referenceArtifactId?.trim() ? [parameters.referenceArtifactId] : []),
      ...(parameters.additionalReferenceArtifactIds ?? []),
    ];
    inputs.push(
      ...imageIds.map((artifactId): NimiMediaInputItem => ({ role: 'reference', mediaKind: 'image', ref: { artifactId } })),
      ...(parameters.referenceVideoArtifactIds ?? []).map((artifactId): NimiMediaInputItem => ({ role: 'reference', mediaKind: 'video', ref: { artifactId } })),
      ...(parameters.referenceVideoUrls ?? []).map((httpsUrl): NimiMediaInputItem => ({ role: 'reference', mediaKind: 'video', ref: { httpsUrl } })),
      ...(parameters.referenceAudioArtifactIds ?? []).map((artifactId): NimiMediaInputItem => ({ role: 'reference', mediaKind: 'audio', ref: { artifactId } })),
      ...(parameters.referenceAudioUrls ?? []).map((httpsUrl): NimiMediaInputItem => ({ role: 'reference', mediaKind: 'audio', ref: { httpsUrl } })),
    );
    if (!inputs.length || inputs.some((item) => {
      const value = 'artifactId' in item.ref ? item.ref.artifactId : item.ref.httpsUrl;
      return typeof value !== 'string' || !value.trim();
    })) return { ok: false, issue: 'Studio.parameters.videoReferencesRequired' };
  }
  return { ok: true, inputs };
}

export const studioVideoGenerateParameters = defineStudioParameters<StudioVideoGenerationParameters>({
	initial: () => ({ mode: 't2v' }),
  hasAlternativeInput: (value) => {
    const input = studioVideoInput(value);
    return input.ok && input.inputs.length > 0;
  },
  requiredInputIssue: (value) => {
    const input = studioVideoInput(value);
    return input.ok ? undefined : input.issue;
  },
  restoreRecordedParameters: (snapshot) => {
    if (!snapshot) return null;
    const strings = new Set(['mode', 'firstFrameImageUrl', 'firstFrameArtifactId', 'lastFrameImageUrl', 'lastFrameArtifactId', 'referenceArtifactId', 'negativePrompt', 'resolution', 'ratio', 'serviceTier']);
    const numbers = new Set(['frames', 'seed', 'durationSeconds', 'fps', 'executionExpiresAfterSeconds']);
    const booleans = new Set(['generateAudio', 'cameraFixed', 'watermark', 'draft', 'returnLastFrame']);
    const restored: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(snapshot)) {
      if (value === undefined) continue;
      if (strings.has(key)) {
        if (typeof value !== 'string') return null;
      } else if (numbers.has(key)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      } else if (booleans.has(key)) {
        if (typeof value !== 'boolean') return null;
      } else if (['additionalReferenceArtifactIds', 'referenceVideoUrls', 'referenceAudioUrls', 'referenceAudioArtifactIds', 'referenceVideoArtifactIds'].includes(key)) {
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return null;
        restored[key] = [...value];
        continue;
      } else return null;
      restored[key] = value;
    }
    if (restored.mode !== undefined && !['t2v', 'i2v-first-frame', 'i2v-first-last', 'i2v-reference'].includes(String(restored.mode))) return null;
    return restored as StudioVideoGenerationParameters;
  },
  routeMatrix: {
    mode: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    referenceArtifactId: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    additionalReferenceArtifactIds: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    referenceVideoUrls: CLOUD_ONLY_STUDIO_PARAMETER,
    referenceAudioUrls: CLOUD_ONLY_STUDIO_PARAMETER,
    referenceAudioArtifactIds: CLOUD_ONLY_STUDIO_PARAMETER,
    referenceVideoArtifactIds: CLOUD_ONLY_STUDIO_PARAMETER,
    firstFrameImageUrl: CLOUD_ONLY_STUDIO_PARAMETER,
    firstFrameArtifactId: CLOUD_ONLY_STUDIO_PARAMETER,
    lastFrameImageUrl: CLOUD_ONLY_STUDIO_PARAMETER,
    lastFrameArtifactId: CLOUD_ONLY_STUDIO_PARAMETER,
    negativePrompt: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    resolution: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    frames: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    seed: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    generateAudio: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    ratio: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    durationSeconds: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    fps: { local: { kind: 'fixed', value: 24 }, cloud: SUPPORTED_STUDIO_PARAMETER },
    cameraFixed: CLOUD_ONLY_STUDIO_PARAMETER,
    watermark: CLOUD_ONLY_STUDIO_PARAMETER,
    draft: CLOUD_ONLY_STUDIO_PARAMETER,
    returnLastFrame: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    serviceTier: LOCAL_APP_UNAVAILABLE,
    executionExpiresAfterSeconds: LOCAL_APP_UNAVAILABLE,
  },
});

export const studioMusicGenerateParameters = defineStudioParameters<StudioMusicGenerationParameters>({
  initial: () => ({}),
  routeMatrix: {
    lyrics: LOCAL_AND_CLOUD_STUDIO_PARAMETER, durationSeconds: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    seed: LOCAL_AND_CLOUD_STUDIO_PARAMETER, instrumental: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    returnGeneratedScore: LOCAL_AND_CLOUD_STUDIO_PARAMETER, scoreRelativePath: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
    scoreName: LOCAL_AND_CLOUD_STUDIO_PARAMETER, scoreConditioning: LOCAL_AND_CLOUD_STUDIO_PARAMETER,
  },
});

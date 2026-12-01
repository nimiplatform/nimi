import { createNimiError } from '../../types';

export type NimiMusicGenerationInputProfile = {
  readonly lyricsMode: 'unsupported' | 'optional' | 'required';
  readonly scoreMode: 'unsupported' | 'required';
  readonly scoreFormats: readonly ('abc' | 'midi')[];
  readonly scoreConditioning: readonly ('melody-only' | 'melody-and-harmony')[];
  readonly supportsInstrumental: boolean;
  readonly supportsSeed: boolean;
  readonly supportsGeneratedScore: boolean;
  readonly supportsAudioReference: boolean;
  readonly maxDurationSeconds: number;
  readonly defaultDurationSeconds: number;
  readonly maxPromptBytes: number;
  readonly maxLyricsBytes: number;
  readonly maxScoreBytes: number;
  readonly maxAudioReferenceBytes: number;
  readonly videoReferenceMode: 'unsupported' | 'optional' | 'required';
  readonly maxVideoReferenceBytes: number;
};
export type NimiMusicTranscriptionInputProfile = {
  readonly formats: readonly ('abc' | 'midi' | 'timeline')[];
  readonly parts: readonly ('vocal-melody' | 'lead-sheet' | 'full-arrangement' | 'note-events')[];
  readonly maxDurationSeconds: number;
  readonly maxSourceBytes: number;
  readonly supportsRange: boolean;
};
export type NimiVoiceConvertInputProfile = {
  readonly sourceKinds: readonly ('singing')[];
  readonly targetKinds: readonly ('reference-audio' | 'preset' | 'voice-asset')[];
  readonly maxSourceSeconds: number;
  readonly maxTargetSeconds: number;
  readonly supportsRange: boolean;
  readonly supportsSemitoneShift: boolean;
  readonly minSemitoneShift: number;
  readonly maxSemitoneShift: number;
  readonly maxSourceBytes: number;
  readonly maxTargetBytes: number;
};
export type NimiMusicInputCapabilities = {
  readonly generation: readonly NimiMusicGenerationInputProfile[];
  readonly transcription?: readonly NimiMusicTranscriptionInputProfile[];
  readonly voiceConvert?: readonly NimiVoiceConvertInputProfile[];
};

const fail = (): never => { throw createNimiError({ reasonCode: 'SDK_LOCAL_APP_PROJECTION_INVALID', message: 'Music input capabilities are invalid.', actionHint: 'update_matching_runtime_sdk_kit', source: 'sdk' }); };
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail();
  return value as Record<string, unknown>;
};
const integer = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const denseArray = (value: unknown, max: number): unknown[] => {
  if (!Array.isArray(value) || value.length > max) return fail();
  const out: unknown[] = new Array(value.length);
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) return fail();
    out[index] = value[index];
  }
  return out;
};
const tokens = (value: unknown, allowed: readonly string[]): value is string[] => {
  if (!Array.isArray(value) || value.length > allowed.length) return false;
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) return false;
    const item = value[index];
    if (typeof item !== 'string' || !allowed.includes(item) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
};

// @nimi-authority: rule.nimi.runtime.ai-provider.music-generation
export function projectMusicInputCapabilities(value: unknown): NimiMusicInputCapabilities {
  const source = record(value);
  if (Object.keys(source).some(key => !['generation', 'transcription', 'voiceConvert'].includes(key))) fail();
  const generationInput = denseArray(source.generation, 16);
  const transcriptionInput = Object.hasOwn(source, 'transcription') ? denseArray(source.transcription, 16) : [];
  const voiceConvertInput = Object.hasOwn(source, 'voiceConvert') ? denseArray(source.voiceConvert, 16) : [];
  const generation = generationInput.map((entry) => {
    const row = record(entry);
    const keys = ['lyricsMode', 'scoreMode', 'scoreFormats', 'scoreConditioning', 'supportsInstrumental', 'supportsSeed', 'supportsGeneratedScore', 'supportsAudioReference', 'maxDurationSeconds', 'defaultDurationSeconds', 'maxPromptBytes', 'maxLyricsBytes', 'maxScoreBytes', 'maxAudioReferenceBytes', 'videoReferenceMode', 'maxVideoReferenceBytes'];
    if (Object.keys(row).length !== keys.length || Object.keys(row).some((key) => !keys.includes(key))
      || !['unsupported', 'optional', 'required'].includes(String(row.lyricsMode)) || !['unsupported', 'required'].includes(String(row.scoreMode))
      || !tokens(row.scoreFormats, ['abc', 'midi']) || !tokens(row.scoreConditioning, ['melody-only', 'melody-and-harmony'])
      || ['supportsInstrumental', 'supportsSeed', 'supportsGeneratedScore', 'supportsAudioReference'].some((key) => typeof row[key] !== 'boolean')
      || !integer(row.maxDurationSeconds, 1, 600) || !integer(row.defaultDurationSeconds, 1, Number(row.maxDurationSeconds))
      || !integer(row.maxPromptBytes, 1, 32768) || !integer(row.maxLyricsBytes, 0, 32768)
      || !integer(row.maxScoreBytes, 0, 1048576) || !integer(row.maxAudioReferenceBytes, 0, 33554432) || !['unsupported','optional','required'].includes(String(row.videoReferenceMode)) || !integer(row.maxVideoReferenceBytes,0,33554432)) fail();
    const profile = row as unknown as NimiMusicGenerationInputProfile;
    if ((profile.scoreMode === 'required') !== (profile.scoreFormats.length > 0 && profile.scoreConditioning.length > 0 && profile.maxScoreBytes > 0)
      || (profile.scoreMode === 'unsupported' && (profile.scoreFormats.length || profile.scoreConditioning.length || profile.maxScoreBytes))
      || profile.supportsAudioReference !== (profile.maxAudioReferenceBytes > 0) || (profile.videoReferenceMode === 'unsupported') !== (profile.maxVideoReferenceBytes === 0)
      || (profile.lyricsMode === 'unsupported') !== (profile.maxLyricsBytes === 0)
      || (profile.lyricsMode === 'required' && profile.supportsInstrumental)) fail();
    return Object.freeze({ ...profile, scoreFormats: Object.freeze([...profile.scoreFormats]), scoreConditioning: Object.freeze([...profile.scoreConditioning]) });
  });
  const transcription = transcriptionInput.map(entry => {
    const row = record(entry); const keys = ['formats', 'parts', 'maxDurationSeconds', 'maxSourceBytes', 'supportsRange'];
    if (Object.keys(row).length !== keys.length || Object.keys(row).some(key => !keys.includes(key))
      || !tokens(row.formats, ['abc', 'midi', 'timeline']) || !row.formats.length
      || !tokens(row.parts, ['vocal-melody', 'lead-sheet', 'full-arrangement', 'note-events']) || !row.parts.length
      || !integer(row.maxDurationSeconds, 1, 600) || !integer(row.maxSourceBytes, 1, 512 * 1024 * 1024) || typeof row.supportsRange !== 'boolean') fail();
    const profile = row as unknown as NimiMusicTranscriptionInputProfile;
    return Object.freeze({ ...profile, formats: Object.freeze([...profile.formats]), parts: Object.freeze([...profile.parts]) });
  });
  const voiceConvert = voiceConvertInput.map(entry => {
    const row = record(entry); const keys = ['sourceKinds', 'targetKinds', 'maxSourceSeconds', 'maxTargetSeconds', 'supportsRange', 'supportsSemitoneShift', 'minSemitoneShift', 'maxSemitoneShift', 'maxSourceBytes', 'maxTargetBytes'];
    if (Object.keys(row).length !== keys.length || Object.keys(row).some(key => !keys.includes(key))
      || !tokens(row.sourceKinds, ['singing']) || !row.sourceKinds.length
      || !tokens(row.targetKinds, ['reference-audio', 'preset', 'voice-asset']) || !row.targetKinds.length
      || !integer(row.maxSourceSeconds, 1, 600) || !integer(row.maxTargetSeconds, 1, 600)
      || typeof row.supportsRange !== 'boolean' || typeof row.supportsSemitoneShift !== 'boolean'
      || !integer(row.minSemitoneShift, -12, 12) || !integer(row.maxSemitoneShift, -12, 12) || (row.minSemitoneShift as number) > (row.maxSemitoneShift as number)
      || !integer(row.maxSourceBytes, 1, 512 * 1024 * 1024) || !integer(row.maxTargetBytes, 1, 512 * 1024 * 1024)) fail();
    const profile = row as unknown as NimiVoiceConvertInputProfile;
    return Object.freeze({ ...profile, sourceKinds: Object.freeze([...profile.sourceKinds]), targetKinds: Object.freeze([...profile.targetKinds]) });
  });
  if (!generation.length && !transcription.length && !voiceConvert.length) fail();
  return Object.freeze({ generation: Object.freeze(generation), ...(transcription.length ? { transcription: Object.freeze(transcription) } : {}), ...(voiceConvert.length ? { voiceConvert: Object.freeze(voiceConvert) } : {}) });
}

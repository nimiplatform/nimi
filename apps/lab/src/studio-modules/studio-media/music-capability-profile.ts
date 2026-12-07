import type {
  NimiAIConfigEffectiveSelection,
  NimiCapabilityFieldMode,
  NimiCapabilityProfile,
  NimiMusicProfileScoreConditioning,
  NimiMusicProfileTranscriptionFormat,
  NimiMusicProfileTranscriptionPart,
  NimiMusicScoreFormat,
} from '@nimiplatform/sdk/ai';

export type StudioMusicGenerationProfile = {
  readonly lyricsMode: NimiCapabilityFieldMode;
  readonly scoreMode: 'required' | 'unsupported';
  readonly scoreFormats: readonly NimiMusicScoreFormat[];
  readonly scoreConditioning: readonly NimiMusicProfileScoreConditioning[];
  readonly maxDurationSeconds: number;
  readonly defaultDurationSeconds: number;
  readonly supportsSeed: boolean;
  readonly supportsInstrumental: boolean;
  readonly supportsGeneratedScore: boolean;
  readonly maxScoreBytes: number;
};

export type StudioMusicTranscriptionProfile = {
  readonly parts: readonly NimiMusicProfileTranscriptionPart[];
  readonly formats: readonly NimiMusicProfileTranscriptionFormat[];
  readonly supportsRange: boolean;
  readonly maxSourceBytes: number;
  readonly maxDurationSeconds: number;
};

export type StudioVoiceConvertProfile = {
  readonly sourceKinds: readonly 'singing'[];
  readonly targetKinds: readonly ('reference-audio' | 'preset' | 'voice-asset')[];
  readonly supportsRange: boolean;
  readonly supportsSemitoneShift: boolean;
  readonly minSemitoneShift: number;
  readonly maxSemitoneShift: number;
  readonly maxSourceBytes: number;
  readonly maxTargetBytes?: number;
  readonly maxSourceSeconds: number;
  readonly maxTargetSeconds?: number;
};

export type StudioMusicCapabilities = {
  readonly generation: readonly StudioMusicGenerationProfile[];
  readonly transcription: readonly StudioMusicTranscriptionProfile[];
  readonly voiceConvert: readonly StudioVoiceConvertProfile[];
};

function selectionCapabilityProfile(
  selection: NimiAIConfigEffectiveSelection | undefined,
): NimiCapabilityProfile | undefined {
  if (!selection || selection.state !== 'ready') return undefined;
  const resource = selection.resource;
  return selection.capabilityProfile
    ?? (resource?.oneofKind === 'local'
      ? resource.local.capabilityProfile
      : resource?.oneofKind === 'cloud'
        ? resource.cloud.target.capabilityProfile
        : resource?.oneofKind === 'external'
          ? resource.external.target.capabilityProfile
          : undefined);
}

export function projectStudioMusicCapabilities(
  selection: NimiAIConfigEffectiveSelection | undefined,
): StudioMusicCapabilities | null {
  const profile = selectionCapabilityProfile(selection);
  if (!profile) return null;
  const music = profile.detail?.oneofKind === 'music' ? profile.detail.music : undefined;
  const scoreRole = profile.inputRoles.find((role) => role.role === 'score');
  const generation: StudioMusicGenerationProfile[] = [];
  if (
    music
    && (music.lyricsMode === 'required' || music.lyricsMode === 'optional' || music.lyricsMode === 'unsupported')
  ) {
    const maxDurationSeconds = music.maxDurationSeconds ?? 0;
    const defaultDurationSeconds = music.defaultDurationSeconds ?? 0;
    const maxScoreBytes = scoreRole?.maxItemBytes ?? music.maxScoreBytes ?? 0;
    const baseProfile = {
      lyricsMode: music.lyricsMode,
      maxDurationSeconds,
      defaultDurationSeconds,
      supportsSeed: music.supportsSeed,
      supportsInstrumental: music.supportsInstrumental,
      supportsGeneratedScore: music.supportsGeneratedScore,
      maxScoreBytes,
    };
    const scoreMode = music.scoreMode;
    const requiresScoreOnly = scoreMode === 'required' || Boolean(scoreRole && scoreRole.minItems > 0);
    const supportsScore = scoreMode === 'required' || scoreMode === 'optional';
    if (!requiresScoreOnly) {
      generation.push({
        ...baseProfile,
        scoreMode: 'unsupported',
        scoreFormats: [],
        scoreConditioning: [],
      });
    }
    if (
      supportsScore
      && music.scoreFormats.length > 0
      && music.scoreConditioning.length > 0
      && maxScoreBytes > 0
    ) {
      generation.push({
        ...baseProfile,
        scoreMode: 'required',
        scoreFormats: music.scoreFormats,
        scoreConditioning: music.scoreConditioning,
      });
    }
  }
  const transcription = projectStudioMusicTranscriptionProfiles(selection);
  const voiceConvert = projectStudioVoiceConvertProfiles(selection);
  if (generation.length === 0 && transcription.length === 0 && voiceConvert.length === 0) {
    return null;
  }
  return {
    generation,
    transcription,
    voiceConvert,
  };
}

export function projectStudioMusicTranscriptionProfiles(
  selection: NimiAIConfigEffectiveSelection | undefined,
): readonly StudioMusicTranscriptionProfile[] {
  const profile = selectionCapabilityProfile(selection);
  if (!profile) return [];
  const music = profile.detail?.oneofKind === 'music' ? profile.detail.music : undefined;
  if (!music) return [];
  const sourceRole = profile.inputRoles.find((role) => role.role === 'source' && role.mediaKind === 'audio');
  const maxSourceBytes = sourceRole?.maxItemBytes;
  const maxDurationSeconds = music.maxDurationSeconds;
  if (
    !maxSourceBytes
    || maxSourceBytes <= 0
    || !maxDurationSeconds
    || maxDurationSeconds <= 0
    || music.transcriptionParts.length === 0
    || music.transcriptionOutputFormats.length === 0
  ) {
    return [];
  }
  return [{
    parts: music.transcriptionParts,
    formats: music.transcriptionOutputFormats,
    supportsRange: music.supportsRange,
    maxSourceBytes,
    maxDurationSeconds,
  }];
}

export function projectStudioVoiceConvertProfiles(
  selection: NimiAIConfigEffectiveSelection | undefined,
): readonly StudioVoiceConvertProfile[] {
  const profile = selectionCapabilityProfile(selection);
  if (!profile) return [];
  const speech = profile.detail?.oneofKind === 'speech' ? profile.detail.speech : undefined;
  if (!speech) return [];
  const sourceRole = profile.inputRoles.find((role) => role.role === 'source' && role.mediaKind === 'audio');
  const referenceRole = profile.inputRoles.find((role) => role.role === 'reference' && role.mediaKind === 'audio');
  const maxSourceBytes = sourceRole?.maxItemBytes;
  const maxSourceSeconds = speech.maxSourceDurationSeconds;
  if (!maxSourceBytes || maxSourceBytes <= 0 || !maxSourceSeconds || maxSourceSeconds <= 0) {
    return [];
  }
  const maxTargetBytes = referenceRole?.maxItemBytes ?? speech.maxReferenceBytes;
  const maxTargetSeconds = speech.maxReferenceDurationSeconds;
  const targetKindsSet = new Set<StudioVoiceConvertProfile['targetKinds'][number]>();
  if (
    referenceRole
    && maxTargetBytes !== undefined
    && maxTargetBytes > 0
    && maxTargetSeconds !== undefined
    && maxTargetSeconds > 0
  ) {
    targetKindsSet.add('reference-audio');
  }
  for (const kind of speech.supportedVoiceRefKinds) {
    if (kind === 'preset') {
      targetKindsSet.add('preset');
    } else if (kind === 'voice_asset' || kind === 'provider_voice_ref') {
      targetKindsSet.add('voice-asset');
    }
  }
  if (targetKindsSet.size === 0) {
    return [];
  }
  const supportsSemitoneShift = speech.supportsSemitoneShift
    && speech.minSemitoneShift !== undefined
    && speech.maxSemitoneShift !== undefined
    && speech.minSemitoneShift <= speech.maxSemitoneShift;
  return [{
    sourceKinds: ['singing'],
    targetKinds: [...targetKindsSet],
    supportsRange: speech.supportsRange,
    supportsSemitoneShift,
    minSemitoneShift: supportsSemitoneShift ? speech.minSemitoneShift! : 0,
    maxSemitoneShift: supportsSemitoneShift ? speech.maxSemitoneShift! : 0,
    maxSourceBytes,
    ...(targetKindsSet.has('reference-audio')
      ? { maxTargetBytes: maxTargetBytes!, maxTargetSeconds: maxTargetSeconds! }
      : {}),
    maxSourceSeconds,
  }];
}

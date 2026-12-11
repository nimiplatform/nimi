import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CapabilityProfile,
  type CapabilityProfile as CapabilityProfileProto,
} from './core-generated/runtime-protobuf/runtime/v1/capability_configuration.js';
import {
  CapabilityFieldMode,
  MusicScoreConditioning,
  MusicScoreFormat,
  MusicTranscriptionFormat,
  MusicTranscriptionPart,
  VoiceReferenceKind,
} from './core-generated/runtime-protobuf/runtime/v1/common.js';
import {
  projectCapabilityProfile,
  projectPlainCapabilityProfile,
} from './core/ai/capability-profile.js';
import {
  FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS,
  collectNimiTextStream,
} from './core/ai/index.js';
import {
  createNimiLocalAppRuntimeScenarioJobClient,
  validateNimiLocalAppScenarioSpec,
} from './core/app/index.js';
import { createNimiAiRealtimeClient } from './core/app/local-app-runtime-platform-realtime.js';
import { validateNimiExecutionDiagnostic } from './types/index.js';

test('reviewed image backgrounds survive protobuf and protected JSON projection', () => {
  const value = CapabilityProfile.create({
    wireDialect: 'openai.images',
    detail: { oneofKind: 'image', image: { supportedBackgrounds: ['transparent', 'opaque'] } },
  });
  const decoded = CapabilityProfile.fromBinary(CapabilityProfile.toBinary(value));
  const projected = projectCapabilityProfile(decoded);
  assert.equal(projected.detail?.oneofKind, 'image');
  if (projected.detail?.oneofKind !== 'image') throw new Error('expected image');
  const detail = projected.detail.image;
  assert.deepEqual(detail.supportedBackgrounds, ['transparent', 'opaque']);
  assert.deepEqual(projectPlainCapabilityProfile(projected), projected);
  const plain = (backgrounds: unknown) => projectPlainCapabilityProfile({
    ...projected, detail: { oneofKind: 'image', image: { ...detail, supportedBackgrounds: backgrounds } },
  });
  assert.deepEqual(plain(undefined).detail?.image?.supportedBackgrounds, []);
  assert.throws(() => plain(['white']), /supportedBackgrounds/);
});

test('CapabilityProfile.detail video round-trips proto binary, proto projection, and plain JSON projection', () => {
  const protoInput: CapabilityProfileProto = {
    wireDialect: 'dashscope.video',
    inputRoles: [],
    silentIgnoreFields: ['fps'],
    detail: {
      oneofKind: 'video',
      video: {
        supportedModes: ['t2v', 'i2v'],
        supportedResolutions: ['720p', '1080p'],
        supportedAspectRatios: ['16:9', '9:16'],
        supportedDurationSeconds: [5, 10],
        supportsGenerateAudio: true,
        supportsReturnLastFrame: true,
        supportsNegativePrompt: false,
        supportsSeed: true,
        maxTotalInputBytes: String(128 * 1024 * 1024),
        supportedScales: [2, 4],
      },
    },
  };

  const wireBytes = CapabilityProfile.toBinary(protoInput);
  const decoded = CapabilityProfile.fromBinary(wireBytes);
  assert.equal(decoded.detail.oneofKind, 'video');

  const projected = projectCapabilityProfile(decoded);
  assert.ok(projected);
  assert.equal(projected.contextWindowTokens, undefined);
  assert.deepEqual(projected.detail, {
    oneofKind: 'video',
    video: {
      supportedModes: ['t2v', 'i2v'],
      supportedResolutions: ['720p', '1080p'],
      supportedAspectRatios: ['16:9', '9:16'],
      supportedDurationSeconds: [5, 10],
      supportsGenerateAudio: true,
      supportsReturnLastFrame: true,
      supportsNegativePrompt: false,
      supportsSeed: true,
      maxTotalInputBytes: 128 * 1024 * 1024,
      supportedScales: [2, 4],
    },
  });

  const plainProjected = projectPlainCapabilityProfile({
    wireDialect: 'dashscope.video',
    inputRoles: [],
    silentIgnoreFields: ['fps'],
    detail: projected.detail,
  });
  assert.deepEqual(plainProjected, projected);

  // Zero duration and zero/unsafe maxTotalInputBytes fail closed on both proto and plain paths.
  assert.throws(
    () => projectCapabilityProfile({
      ...protoInput,
      detail: {
        oneofKind: 'video',
        video: {
          ...protoInput.detail.oneofKind === 'video' ? protoInput.detail.video : {} as never,
          supportedDurationSeconds: [5, 0],
        },
      },
    }),
    /supportedDurationSeconds/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      ...plainProjected,
      detail: {
        oneofKind: 'video',
        video: {
          ...projected.detail.video,
          supportedDurationSeconds: [5, 0],
        },
      },
    }),
    /supportedDurationSeconds/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      ...plainProjected,
      detail: {
        oneofKind: 'video',
        video: {
          ...projected.detail.video,
          maxTotalInputBytes: 0,
        },
      },
    }),
    /maxTotalInputBytes/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      ...plainProjected,
      detail: {
        oneofKind: 'video',
        video: {
          ...projected.detail.video,
          maxTotalInputBytes: '9007199254740992',
        },
      },
    }),
    /maxTotalInputBytes/u,
  );
});

test('CapabilityProfile.detail embed preserves unknown outputDimension and fails closed on zero', () => {
  const protoUnknownDim: CapabilityProfileProto = {
    wireDialect: 'openai.embeddings',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'embed',
      embed: {
        supportsCustomDimensions: true,
        supportedPurposes: ['query', 'document'],
        maxBatchSize: 64,
      },
    },
  };

  const decoded = CapabilityProfile.fromBinary(CapabilityProfile.toBinary(protoUnknownDim));
  const projected = projectCapabilityProfile(decoded);
  assert.ok(projected);
  assert.equal(projected.detail?.oneofKind, 'embed');
  assert.equal(projected.detail.embed.outputDimension, undefined);
  assert.deepEqual(projected.detail, {
    oneofKind: 'embed',
    embed: {
      supportsCustomDimensions: true,
      supportedPurposes: ['query', 'document'],
      maxBatchSize: 64,
    },
  });

  const plainUnknown = projectPlainCapabilityProfile(projected);
  assert.deepEqual(plainUnknown, projected);
  assert.equal(plainUnknown.detail?.oneofKind === 'embed' ? plainUnknown.detail.embed.outputDimension : -1, undefined);

  const knownDim = projectCapabilityProfile({
    ...protoUnknownDim,
    detail: {
      oneofKind: 'embed',
      embed: {
        outputDimension: 1536,
        supportsCustomDimensions: true,
        supportedPurposes: ['query'],
        maxBatchSize: 32,
      },
    },
  });
  assert.equal(knownDim?.detail?.oneofKind === 'embed' ? knownDim.detail.embed.outputDimension : undefined, 1536);

  assert.throws(
    () => projectCapabilityProfile({
      ...protoUnknownDim,
      detail: {
        oneofKind: 'embed',
        embed: {
          outputDimension: 0,
          supportsCustomDimensions: false,
          supportedPurposes: [],
        },
      },
    }),
    /outputDimension/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      ...projected,
      detail: {
        oneofKind: 'embed',
        embed: {
          outputDimension: 0,
          supportsCustomDimensions: false,
          supportedPurposes: [],
        },
      },
    }),
    /outputDimension/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      ...projected,
      detail: {
        oneofKind: 'embed',
        embed: {
          supportsCustomDimensions: false,
          supportedPurposes: [],
          maxBatchSize: 0,
        },
      },
    }),
    /maxBatchSize/u,
  );
});

test('CapabilityProfile.detail speech round-trips proto and plain projections and validates bounds', () => {
  const protoSpeech: CapabilityProfileProto = {
    wireDialect: 'audiocpp.cli',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'speech',
      speech: {
        supportedAudioFormats: ['wav', 'mp3'],
        supportedLanguages: ['en', 'zh'],
        supportsNativeStreaming: true,
        supportsLanguageSelection: true,
        supportsTimestamps: true,
        supportsDiarization: false,
        supportsVoiceCloning: true,
        supportedVoiceRefKinds: [VoiceReferenceKind.PRESET, VoiceReferenceKind.VOICE_ASSET],
        maxReferenceBytes: String(16 * 1024 * 1024),
        maxReferenceDurationSeconds: 30,
        referenceTextMode: CapabilityFieldMode.UNSPECIFIED,
        supportsSemitoneShift: false,
        supportsRange: false,
      },
    },
  };

  const decoded = CapabilityProfile.fromBinary(CapabilityProfile.toBinary(protoSpeech));
  const projected = projectCapabilityProfile(decoded);
  assert.ok(projected);
  assert.deepEqual(projected.detail, {
    oneofKind: 'speech',
    speech: {
      supportedAudioFormats: ['wav', 'mp3'],
      supportedLanguages: ['en', 'zh'],
      supportsNativeStreaming: true,
      supportsLanguageSelection: true,
      supportsTimestamps: true,
      supportsDiarization: false,
      supportsVoiceCloning: true,
      supportedVoiceRefKinds: ['preset', 'voice_asset'],
      maxReferenceBytes: 16 * 1024 * 1024,
      maxReferenceDurationSeconds: 30,
      supportsSemitoneShift: false,
      supportsRange: false,
    },
  });

  const plainProjected = projectPlainCapabilityProfile(projected);
  assert.deepEqual(plainProjected, projected);

  assert.throws(
    () => projectPlainCapabilityProfile({
      ...projected,
      detail: {
        oneofKind: 'speech',
        speech: {
          ...(projected.detail?.oneofKind === 'speech' ? projected.detail.speech : {} as never),
          maxReferenceBytes: 0,
        },
      },
    }),
    /maxReferenceBytes/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      ...projected,
      detail: {
        oneofKind: 'speech',
        speech: {
          ...(projected.detail?.oneofKind === 'speech' ? projected.detail.speech : {} as never),
          maxReferenceDurationSeconds: 0,
        },
      },
    }),
    /maxReferenceDurationSeconds/u,
  );
});

test('CapabilityProfile.detail realtime round-trips and plain projection enforces detail invariants', () => {
  const protoRealtime: CapabilityProfileProto = {
    contextWindowTokens: '128000',
    wireDialect: 'openai.realtime_ws',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'realtime',
      realtime: {
        supportedInputCodecs: ['pcm_s16le', 'g711_ulaw'],
        supportedOutputCodecs: ['pcm_s16le'],
        supportedTurnDetections: ['server_vad', 'manual'],
        supportedInteractionModes: ['continuous', 'push_to_talk'],
        supportsAudioOutput: true,
        supportsTextInput: true,
        supportsOwnerContextInput: true,
      },
    },
  };

  const decoded = CapabilityProfile.fromBinary(CapabilityProfile.toBinary(protoRealtime));
  const projected = projectCapabilityProfile(decoded);
  assert.ok(projected);
  assert.equal(projected.contextWindowTokens, 128000);
  assert.deepEqual(projected.detail, {
    oneofKind: 'realtime',
    realtime: {
      supportedInputCodecs: ['pcm_s16le', 'g711_ulaw'],
      supportedOutputCodecs: ['pcm_s16le'],
      supportedTurnDetections: ['server_vad', 'manual'],
      supportedInteractionModes: ['continuous', 'push_to_talk'],
      supportsAudioOutput: true,
      supportsTextInput: true,
      supportsOwnerContextInput: true,
    },
  });

  const plainProjected = projectPlainCapabilityProfile(projected);
  assert.deepEqual(plainProjected, projected);

  // Reject conflicting multiple detail branches, mismatched oneofKind, and unsupported detail fields.
  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'openai.realtime_ws',
      detail: {
        oneofKind: 'realtime',
        realtime: projected.detail?.oneofKind === 'realtime' ? projected.detail.realtime : undefined,
        embed: { supportsCustomDimensions: false, supportedPurposes: [] },
      },
    }),
    /multiple branches/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'openai.realtime_ws',
      detail: {
        oneofKind: 'video',
        realtime: projected.detail?.oneofKind === 'realtime' ? projected.detail.realtime : undefined,
      },
    }),
    /does not match oneofKind/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'openai.realtime_ws',
      detail: {
        oneofKind: 'unknown_branch',
      },
    }),
    /unsupported/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'openai.realtime_ws',
      detail: {
        oneofKind: 'realtime',
        realtime: {
          ...(projected.detail?.oneofKind === 'realtime' ? projected.detail.realtime : {} as never),
          unexpectedField: true,
        },
      },
    }),
    /unsupported field/u,
  );
});

test('CapabilityProfile.detail music and speech typed enums round-trip and fail closed', () => {
  const protoSpeech: CapabilityProfileProto = {
    wireDialect: 'audiocpp.cli',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'speech',
      speech: {
        supportedAudioFormats: ['wav'],
        supportedLanguages: ['en', 'zh'],
        supportsNativeStreaming: false,
        supportsLanguageSelection: true,
        supportsTimestamps: false,
        supportsDiarization: false,
        supportsVoiceCloning: true,
        supportedVoiceRefKinds: [VoiceReferenceKind.VOICE_ASSET, VoiceReferenceKind.PRESET],
        maxReferenceBytes: String(8 * 1024 * 1024),
        maxReferenceDurationSeconds: 25,
        referenceTextMode: CapabilityFieldMode.OPTIONAL,
        minSemitoneShift: -12,
        maxSemitoneShift: 12,
        maxSourceDurationSeconds: 600,
        supportsSemitoneShift: true,
        supportsRange: true,
      },
    },
  };
  const decodedSpeech = CapabilityProfile.fromBinary(CapabilityProfile.toBinary(protoSpeech));
  const projectedSpeech = projectCapabilityProfile(decodedSpeech);
  assert.ok(projectedSpeech);
  assert.deepEqual(projectPlainCapabilityProfile(projectedSpeech), projectedSpeech);
  assert.equal(projectedSpeech.detail?.oneofKind, 'speech');
  assert.equal(projectedSpeech.detail.speech.maxReferenceDurationSeconds, 25);
  assert.equal(projectedSpeech.detail.speech.referenceTextMode, 'optional');
  assert.equal(projectedSpeech.detail.speech.minSemitoneShift, -12);
  assert.equal(projectedSpeech.detail.speech.maxSemitoneShift, 12);
  assert.equal(projectedSpeech.detail.speech.maxSourceDurationSeconds, 600);
  assert.equal(projectedSpeech.detail.speech.supportsSemitoneShift, true);
  assert.equal(projectedSpeech.detail.speech.supportsRange, true);

  assert.throws(
    () => projectPlainCapabilityProfile({
      ...projectedSpeech,
      detail: {
        oneofKind: 'speech',
        speech: {
          ...projectedSpeech.detail.speech,
          minSemitoneShift: 8,
          maxSemitoneShift: -8,
        },
      },
    }),
    /minSemitoneShift exceeds maxSemitoneShift/u,
  );

  const protoMusic: CapabilityProfileProto = {
    wireDialect: 'audiocpp.cli',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'music',
      music: {
        lyricsMode: CapabilityFieldMode.OPTIONAL,
        maxDurationSeconds: 240,
        defaultDurationSeconds: 60,
        supportsSeed: true,
        supportsInstrumental: true,
        supportsGeneratedScore: true,
        scoreMode: CapabilityFieldMode.OPTIONAL,
        scoreFormats: [MusicScoreFormat.ABC, MusicScoreFormat.MIDI],
        scoreConditioning: [MusicScoreConditioning.MELODY_ONLY, MusicScoreConditioning.MELODY_AND_HARMONY],
        maxScoreBytes: String(1024 * 1024),
        transcriptionParts: [MusicTranscriptionPart.LEAD_SHEET, MusicTranscriptionPart.NOTE_EVENTS],
        transcriptionOutputFormats: [
          MusicTranscriptionFormat.ABC,
          MusicTranscriptionFormat.MIDI,
          MusicTranscriptionFormat.TIMELINE,
        ],
        supportsRange: true,
        supportedOutputFormats: ['wav', 'mp3'],
      },
    },
  };
  const decodedMusic = CapabilityProfile.fromBinary(CapabilityProfile.toBinary(protoMusic));
  const projectedMusic = projectCapabilityProfile(decodedMusic);
  assert.ok(projectedMusic);
  assert.deepEqual(projectPlainCapabilityProfile(projectedMusic), projectedMusic);
  assert.equal(projectedMusic.detail?.oneofKind, 'music');
  assert.equal(projectedMusic.detail.music.lyricsMode, 'optional');
  assert.equal(projectedMusic.detail.music.maxDurationSeconds, 240);
  assert.equal(projectedMusic.detail.music.maxScoreBytes, 1024 * 1024);

  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'audiocpp.cli',
      detail: {
        oneofKind: 'music',
        music: {
          ...projectedMusic.detail.music,
          unexpectedKey: true,
        },
      },
    }),
    /unsupported field/u,
  );

  // Flat detail branches reject unknown keys and deleted hints.
  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'openai.responses',
      hints: { retired: 'true' },
    }),
    /unsupported field "hints"/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'openai.responses',
      detail: {
        oneofKind: 'text',
        text: {
          supportsStreaming: true,
          acceptedAttachmentMimes: [],
          unknownDetailField: 'nope',
        },
      },
    }),
    /unsupported field/u,
  );
  assert.throws(
    () => projectPlainCapabilityProfile({
      wireDialect: 'openai.images',
      detail: {
        oneofKind: 'image',
        image: {
          supportedControlTypes: [],
          supportedOutputFormats: ['png'],
          supportedSizes: ['1024x1024'],
          supportedAspectRatios: ['1:1'],
          supportsNegativePrompt: false,
          supportsSeed: true,
          supportsStrength: false,
          supportedScales: [2, 4],
          unknownDetailField: 'nope',
        },
      },
    }),
    /unsupported field/u,
  );
});

test('Phase 2 SDK contracts: canonical diagnostic validator, forbidden keys, retryable stream errors, normalized media inputs, and in-progress STT', async () => {
  assert.ok(FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS.has('remotemodelcatalogid'));
  assert.ok(FORBIDDEN_PORTABLE_APP_AI_CONFIG_KEYS.has('providermodeltarget'));

  const validDiag = validateNimiExecutionDiagnostic({
    layer: 'upstream_or_engine',
    dialect: 'openai.responses',
    field: 'messages[0]',
    upstreamStatus: 429,
    upstreamCode: 'rate_limit_exceeded',
    upstreamMessage: 'Too many requests',
    retryable: true,
  });
  assert.equal(validDiag.upstreamStatus, 429);
  assert.throws(
    () => validateNimiExecutionDiagnostic({
      ...validDiag,
      upstreamCode: 'a'.repeat(65),
    }),
    /upstreamCode/u,
  );
  assert.throws(
    () => validateNimiExecutionDiagnostic({
      ...validDiag,
      upstreamMessage: 'a'.repeat(257),
    }),
    /upstreamMessage/u,
  );

  // P1-C02: collectNimiTextStream preserves event.diagnostic.retryable.
  await assert.rejects(
    () => collectNimiTextStream((async function* () {
      yield {
        type: 'error' as const,
        code: 'AI_PROVIDER_RATE_LIMITED',
        message: 'Rate limited',
        actionHint: 'retry_later',
        diagnostic: validDiag,
      };
    })()),
    (error: unknown) => {
      assert.equal((error as { retryable?: boolean }).retryable, true);
      assert.deepEqual((error as { diagnostic?: unknown }).diagnostic, validDiag);
      return true;
    },
  );

  // P1-16: validateNimiLocalAppScenarioSpec forwards normalized MediaInputItem[] including defaultMediaKind.
  const normalizedSeparate = validateNimiLocalAppScenarioSpec({
    type: 'audio-separate',
    mimeType: 'audio/wav',
    inputs: [{ role: 'source', ref: { artifactId: 'owned-audio-1' } }],
  }, false) as { inputs: readonly { mediaKind?: string }[] };
  assert.equal(normalizedSeparate.inputs[0]?.mediaKind, 'audio');

  // D15: in-progress STT job with no transcript artifact resolves cleanly with output: undefined.
  const runtimeAdapter = createNimiLocalAppRuntimeScenarioJobClient({
    scenarioJobs: {
      async get() {
        return {
          job: {
            jobId: 'stt-running-1',
            scenarioType: 'speech-transcribe',
            status: 'running',
            progressPercent: 40,
            progressCurrentStep: 1,
            progressTotalSteps: 2,
            reasonCode: '',
            reasonDetail: '',
            artifacts: [],
            traceId: 'trace-stt-1',
            createdAt: null,
            updatedAt: null,
          },
          asset: null,
          voiceReference: null,
        };
      },
    },
  } as never);
  const inProgressArtifacts = await runtimeAdapter.getScenarioArtifacts({ jobId: 'stt-running-1' });
  assert.equal(inProgressArtifacts.jobId, 'stt-running-1');
  assert.equal(inProgressArtifacts.output, undefined);
  assert.deepEqual(inProgressArtifacts.artifacts, []);

  // Strict parsing on realtime failure events rejects malformed/extra-key diagnostic payloads.
  const realtimeClient = createNimiAiRealtimeClient({
    subscribe: async () => ({
      events: (async function* () {
        yield {
          type: 'failure',
          requestId: 'req-1',
          outputTrackId: 'trk-1',
          reasonCode: 'AI_PROVIDER_INTERNAL',
          diagnostic: {
            ...validDiag,
            unexpectedExtraField: 'must-fail-closed',
          },
        };
      })(),
      cancel: async () => {},
    }),
  } as never);
  const subscription = await realtimeClient.subscribe({
    realtimeSessionId: 'rt-1',
    generation: '1',
  });
  await assert.rejects(async () => {
    for await (const _event of subscription) {
      // consume
    }
  }, /unsupported field|projection/u);
});

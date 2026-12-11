import assert from 'node:assert/strict';
import test from 'node:test';

import {
  coerceNimiImageGenerationParams,
  coerceNimiSpeechTranscriptionParams,
  coerceNimiVideoGenerationParams,
  mimeTypeForNimiAudioUrl,
} from './index';

test('image generation parameters coerce runtime media fields and provider options', () => {
  const params = coerceNimiImageGenerationParams({
    size: '1024x768',
    seed: '42',
    count: '2',
    steps: '28',
    cfg_scale: '7.5',
    sampler: 'dpm++2m',
    scheduler: 'karras',
  });

  assert.equal(params.size, '1024x768');
  assert.equal(params.seed, '42');
  assert.equal(params.count, 2);
  assert.deepEqual(params.providerOptions, {
    steps: 28,
    cfgScale: 7.5,
    mode: 'dpmpp2m',
    scheduler: 'karras',
  });
});

test('image generation parameters reject unsupported sampler instead of dropping it', () => {
  assert.throws(
    () => coerceNimiImageGenerationParams({ sampler: 'surprise-me' }),
    /Generation parameter sampler is not supported/,
  );
});

test('video and transcription generation parameters coerce typed options', () => {
  const video = coerceNimiVideoGenerationParams({
    mode: 'i2v-reference',
    durationSeconds: '4.5',
    fps: '24',
    generateAudio: true,
  });
  assert.equal(video.mode, 'i2v-reference');
  assert.deepEqual(video.options, {
    durationSeconds: 4.5,
    fps: 24,
    generateAudio: true,
  });

  const transcription = coerceNimiSpeechTranscriptionParams({
    speakerCount: '2',
    timestamps: true,
    diarization: false,
  });
  assert.equal(transcription.speakerCount, 2);
  assert.equal(transcription.timestamps, true);
  assert.equal(transcription.diarization, false);
});

test('audio URL mime type prefers content type and falls back to file extension', () => {
  assert.equal(mimeTypeForNimiAudioUrl('https://example.test/audio.wav', 'audio/mpeg; charset=utf-8'), 'audio/mpeg');
  assert.equal(mimeTypeForNimiAudioUrl('https://example.test/audio.m4a'), 'audio/mp4');
  assert.equal(mimeTypeForNimiAudioUrl('https://example.test/audio.bin'), 'audio/wav');
});

test('every media Job parameter coercer rejects retired timeout keys including zero', () => {
  for (const coerce of [coerceNimiImageGenerationParams, coerceNimiVideoGenerationParams, coerceNimiSpeechTranscriptionParams]) {
    for (const key of ['timeoutMs', 'timeout_ms']) for (const value of [0, -1, 1000]) {
      assert.throws(() => coerce({ [key]: value }), /Job business timeout/);
    }
  }
});

test('media parameter coercers validate canonical MediaInputItem[] and media fields', () => {
  const image = coerceNimiImageGenerationParams({
    size: '1k',
    strength: 0.65,
    complexity: 'high',
    output_format: 'webp',
    background: 'transparent',
    inputs: [
      { role: 'reference', ref: { artifactId: 'art-ref-1' } },
      { role: 'mask', mediaKind: 'image', ref: { httpsUrl: 'https://example.test/mask.png' } },
    ],
  });
  assert.equal(image.size, '1k');
  assert.equal(image.strength, 0.65);
  assert.equal(image.complexity, 'high');
  assert.equal(image.outputFormat, 'webp');
  assert.equal(image.background, 'transparent');
  assert.throws(() => coerceNimiImageGenerationParams({ background: 'white' }), /background/);
  assert.equal(image.inputs?.length, 2);
  assert.equal(image.inputs?.[0]?.mediaKind, 'image');
  assert.deepEqual(image.inputs?.[0]?.ref, { artifactId: 'art-ref-1' });
  assert.throws(() => coerceNimiImageGenerationParams({ strength: 1.5 }), /strength must be between 0 and 1/);
  assert.throws(() => coerceNimiImageGenerationParams({ inputs: [{ role: 'bogus', ref: { artifactId: 'a' } }] }), /canonical MediaInputRole/);
  assert.throws(
    () => coerceNimiImageGenerationParams({
      inputs: [{ role: 'reference', ref: { httpsUrl: 'https://example.test/ref.png' } }],
    }),
    /mediaKind is required/u,
  );

  const video = coerceNimiVideoGenerationParams({
    mode: 'i2v-first-last',
    frames: '49',
    watermark: false,
    draft: true,
    return_last_frame: true,
    inputs: [
      { role: 'first_frame', ref: { artifactId: 'art-first' } },
      { role: 'last_frame', ref: { artifactId: 'art-last' } },
    ],
  });
  assert.equal(video.options.frames, 49);
  assert.equal(video.options.watermark, false);
  assert.equal(video.options.draft, true);
  assert.equal(video.options.returnLastFrame, true);
  assert.equal(video.inputs?.length, 2);
  // P1-C01: video generation must NOT silently default missing mediaKind to 'image'.
  assert.equal(video.inputs?.[0]?.mediaKind, undefined);
  assert.equal(video.inputs?.[1]?.mediaKind, undefined);
  assert.throws(
    () => coerceNimiVideoGenerationParams({
      inputs: [{ role: 'reference', ref: { httpsUrl: 'https://example.test/ref.mp4' } }],
    }),
    /mediaKind is required/u,
  );
  const explicitVideoUrl = coerceNimiVideoGenerationParams({
    inputs: [{ role: 'reference', mediaKind: 'video', ref: { httpsUrl: 'https://example.test/ref.mp4' } }],
  });
  assert.equal(explicitVideoUrl.inputs?.[0]?.mediaKind, 'video');

  const stt = coerceNimiSpeechTranscriptionParams({
    inputs: [{ role: 'source', ref: { artifactId: 'art-audio-1' } }],
  });
  assert.equal(stt.inputs?.length, 1);
  assert.equal(stt.inputs?.[0]?.mediaKind, 'audio');
  assert.throws(
    () => coerceNimiSpeechTranscriptionParams({
      inputs: [{ role: 'source', ref: { httpsUrl: 'https://example.test/audio.wav' } }],
    }),
    /mediaKind is required/u,
  );
  const explicitSttUrl = coerceNimiSpeechTranscriptionParams({
    inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://example.test/audio.wav' } }],
  });
  assert.equal(explicitSttUrl.inputs?.[0]?.mediaKind, 'audio');
});

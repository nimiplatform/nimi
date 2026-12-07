import assert from 'node:assert/strict';
import test from 'node:test';
import { localMusicTranscribeSpec, runtimeMusicTranscribeSpec, localMusicTranscription, runtimeMusicTranscription,
  validateNimiLocalAppMusicTranscribeSpec, validateNimiLocalAppMusicTranscription } from './local-app-music-transcription.js';
import { projectPlainCapabilityProfile } from '../ai/capability-profile.js';

test('music transcription preserves owned source ranges and requested symbolic output sets', () => {
  const spec = validateNimiLocalAppMusicTranscribeSpec({ type: 'music-transcribe', sourceAudio: { artifactId: 'source-1', range: { startFrame: 960000, endFrame: 10158504 } },
    requestedFormats: ['abc', 'timeline'], requestedParts: ['lead-sheet'] });
  assert.deepEqual(localMusicTranscribeSpec(runtimeMusicTranscribeSpec(spec)), spec);
  for (const change of [{ model: 'hidden-selection' }, { requestedFormats: ['abc', 'abc'] }, { sourceAudio: { artifactId: 'a', range: { startFrame: 2, endFrame: 1 } } }, { requestedParts: ['lyrics'] }]) {
    assert.throws(() => validateNimiLocalAppMusicTranscribeSpec({ ...spec, ...change }));
  }
});

test('note-events survives public request/result and profile projection without role substitution', () => {
  const spec = validateNimiLocalAppMusicTranscribeSpec({ type: 'music-transcribe', sourceAudio: { artifactId: 'source-1', range: { startFrame: 64000, endFrame: 192000 } },
    requestedFormats: ['midi', 'timeline'], requestedParts: ['note-events'] });
  assert.deepEqual(localMusicTranscribeSpec(runtimeMusicTranscribeSpec(spec)), spec);
  const artifacts = [{ artifactId: 'midi-1', mimeType: 'audio/midi', sizeBytes: 42 }, { artifactId: 'timeline-1', mimeType: 'application/vnd.nimi.music-timeline+json', sizeBytes: 500 }];
  const result = validateNimiLocalAppMusicTranscription({ scores: [{ artifactId: 'midi-1', format: 'midi', part: 'note-events' }], timelineArtifactId: 'timeline-1',
    origin: 'transcribed-estimate', sourceArtifactId: 'source-1', sourceInfo: { sampleRateHz: 32000, channels: 1, frameCount: 256000, durationMs: 8000 },
    inputRange: spec.sourceAudio.range, completeness: 'unknown' }, artifacts);
  assert.deepEqual(localMusicTranscription(runtimeMusicTranscription(result)!), result);
  const projected = projectPlainCapabilityProfile({
    wireDialect: 'local.music.transcribe',
    inputRoles: [{ role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, carrierMode: 'artifact_only', acceptedMimeTypes: ['audio/wav'], maxItemBytes: 536870912 }],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'music',
      music: {
        lyricsMode: 'unsupported',
        supportsSeed: false,
        supportsInstrumental: false,
        supportsGeneratedScore: false,
        scoreMode: 'unsupported',
        scoreFormats: [],
        scoreConditioning: [],
        transcriptionParts: ['note-events'],
        transcriptionOutputFormats: ['midi', 'timeline'],
        supportsRange: true,
        supportedOutputFormats: [],
      },
    },
  });
  assert.deepEqual(projected.detail?.oneofKind === 'music' ? projected.detail.music.transcriptionParts : [], ['note-events']);
});
test('transcribed estimates retain source facts and reject missing or unrelated artifacts', () => {
  const artifacts = [{ artifactId: 'score-1', mimeType: 'text/vnd.abc', sizeBytes: 2223 }, { artifactId: 'timeline-1', mimeType: 'application/vnd.nimi.music-timeline+json', sizeBytes: 56791 }];
  const result = validateNimiLocalAppMusicTranscription({ scores: [{ artifactId: 'score-1', format: 'abc', part: 'lead-sheet' }], timelineArtifactId: 'timeline-1',
    origin: 'transcribed-estimate', sourceArtifactId: 'source-1', sourceInfo: { sampleRateHz: 48000, channels: 2, frameCount: 9198504, durationMs: 191635 },
    inputRange: { startFrame: 0, endFrame: 9198504 }, completeness: 'unknown' }, artifacts);
  assert.deepEqual(localMusicTranscription(runtimeMusicTranscription(result)!), result);
  assert.throws(() => validateNimiLocalAppMusicTranscription(result, artifacts.slice(0, 1)));
  assert.throws(() => validateNimiLocalAppMusicTranscription({ ...result, origin: 'generated-plan' }, artifacts));
  assert.throws(() => validateNimiLocalAppMusicTranscription({ ...result, inputRange: { startFrame: 0, endFrame: 9198505 } }, artifacts));
  assert.throws(() => validateNimiLocalAppMusicTranscription({ ...result, confidence: 0.9 }, artifacts));
});
test('transcription CapabilityProfile retains canonical input roles and rejects invalid shapes', () => {
  const projected = projectPlainCapabilityProfile({
    wireDialect: 'local.music.transcribe',
    inputRoles: [{ role: 'source', mediaKind: 'audio', minItems: 1, maxItems: 1, carrierMode: 'artifact_only', acceptedMimeTypes: ['audio/wav'], maxItemBytes: 536870912 }],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'music',
      music: {
        lyricsMode: 'unsupported',
        supportsSeed: false,
        supportsInstrumental: false,
        supportsGeneratedScore: false,
        scoreMode: 'unsupported',
        scoreFormats: [],
        scoreConditioning: [],
        transcriptionParts: ['lead-sheet'],
        transcriptionOutputFormats: ['abc', 'timeline'],
        supportsRange: true,
        supportedOutputFormats: [],
      },
    },
  });
  assert.equal(projected?.inputRoles.length, 1);
  assert.equal(projected?.inputRoles[0]?.role, 'source');
  assert.equal(projected?.inputRoles[0]?.mediaKind, 'audio');
  assert.throws(() => projectPlainCapabilityProfile({
    wireDialect: 'local.music.transcribe',
    inputRoles: [{ role: 'invalid_role', mediaKind: 'audio', minItems: 1, maxItems: 1, carrierMode: 'artifact_only', acceptedMimeTypes: [] }],
    silentIgnoreFields: [],
  }));
});

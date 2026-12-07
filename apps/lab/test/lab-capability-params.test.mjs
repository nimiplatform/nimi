import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const buildDir = mkdtempSync(path.join(tmpdir(), 'nimi-lab-capability-params-'));

await build({
  entryPoints: [path.join(root, 'src/lab/lab-studio-composition.ts')],
  outfile: path.join(buildDir, 'lab-capability-params.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  sourcemap: false,
  logLevel: 'silent',
});

const { labStudioComposition } = await import(
  pathToFileURL(path.join(buildDir, 'lab-capability-params.mjs')).href
);

test.after(async () => {
  await rm(buildDir, { recursive: true, force: true });
});

test('URI-only voice clones require HTTPS and preserve the selected model transcript policy', () => {
  const parameters = labStudioComposition.getCapability('voice.create').parameters;
  const selection = {
    capabilityProfile: {
      wireDialect: 'dashscope.voice',
      inputRoles: [{
        role: 'reference',
        mediaKind: 'audio',
        minItems: 1,
        maxItems: 1,
        acceptedMimeTypes: [],
        carrierMode: 'https_url_only',
      }],
      silentIgnoreFields: [],
      detail: {
        oneofKind: 'speech',
        speech: {
          supportedAudioFormats: ['wav'],
          supportedLanguages: [],
          supportsNativeStreaming: false,
          supportsLanguageSelection: false,
          supportsTimestamps: false,
          supportsDiarization: false,
          supportsVoiceCloning: true,
          supportsLocalOnly: false,
          supportedVoiceRefKinds: ['provider_voice_ref'],
          referenceTextMode: 'unsupported',
          supportsSemitoneShift: false,
          supportsRange: false,
        },
      },
    },
    resource: { oneofKind: 'cloud', cloud: { target: {} } },
  };
  const input = { creationSource: 'reference-audio', referenceAudioUri: 'https://media.example/test.wav?token=example' };
  assert.equal(parameters.requiredInputIssue(input, selection, ''), undefined);
  assert.equal(parameters.requiredInputIssue(input, selection, 'stale description'), 'Studio.parameters.voiceReferenceClearText');
  assert.equal(parameters.requiredInputIssue({ ...input, referenceAudioUri: 'file:///tmp/sample.wav' }, selection, ''), 'Studio.parameters.voiceReferenceUriInvalid');
  assert.equal(parameters.requiredInputIssue({ creationSource: 'reference-audio', referenceAudioFile: { mimeType: 'audio/wav' } }, selection, ''), 'Studio.parameters.voiceReferenceUnsupported');
  assert.equal(JSON.stringify(parameters.summarize(input)).includes('token=example'), false);
});

function states(capabilityId, source) {
  return new Map(
    labStudioComposition.getCapability(capabilityId).parameters.presentation(source)
      .map((item) => [item.field, item]),
  );
}

function project(capabilityId, source, parameters) {
  return labStudioComposition.getCapability(capabilityId).parameters.project(source, parameters);
}

test('Local video disables Cloud-only fields and presents fps as fixed 24', () => {
  const local = states('video.generate', 'local');
  for (const field of ['cameraFixed', 'watermark', 'draft', 'serviceTier', 'executionExpiresAfterSeconds']) {
    assert.equal(local.get(field)?.state, 'disabled', field);
  }
  for (const field of ['negativePrompt', 'resolution', 'frames', 'durationSeconds', 'ratio', 'seed', 'generateAudio', 'returnLastFrame']) {
    assert.equal(local.get(field)?.state, 'enabled', field);
  }
  assert.deepEqual(local.get('fps'), { field: 'fps', state: 'fixed', fixedValue: 24 });
});

test('Local text preserves admitted fields and image exposes only artifact custody input', () => {
  for (const field of ['topK', 'presencePenalty', 'frequencyPenalty', 'stop', 'seed']) {
    assert.equal(states('text.generate', 'local').has(field), false, `text.generate.${field}`);
    assert.equal(states('chat.stream', 'local').get(field)?.state, 'enabled', `chat.stream.${field}`);
  }
  const localImage = states('image.generate', 'local');
  assert.equal(localImage.get('referenceImageArtifactId')?.state, 'enabled');
  for (const field of ['referenceImage', 'mask']) {
    assert.deepEqual(localImage.get(field), { field, state: 'disabled', unavailableBecause: 'route' });
  }
  const cloudImage = states('image.generate', 'cloud');
  for (const field of ['referenceImage', 'mask']) {
    assert.equal(cloudImage.get(field)?.state, 'enabled', `image.generate.${field}`);
  }
  assert.equal(cloudImage.get('referenceImageArtifactId')?.state, 'enabled');
  assert.deepEqual(project('image.generate', 'cloud', { referenceImageArtifactId: 'artifact-image-source-1' }), { referenceImageArtifactId: 'artifact-image-source-1' });
  assert.deepEqual(project('image.generate', 'local', {
    referenceImage: 'https://example.test/reference.png',
    referenceImageArtifactId: 'artifact-image-source-1',
    mask: 'https://example.test/mask.png',
  }), {
    referenceImageArtifactId: 'artifact-image-source-1',
  });
});

test('Local embedding accepts multiple inputs through the protected scenario', () => {
  const inputs = ['first', 'second'];
  assert.equal(states('text.embed', 'local').get('inputs')?.state, 'enabled');
  assert.deepEqual(project('text.embed', 'local', { inputs }), { inputs });
});

test('embedding dimensions stay explicit across Local and Cloud parameter projections', () => {
  for (const route of ['local', 'cloud']) {
    assert.equal(states('text.embed', route).get('dimensions')?.state, 'enabled');
    assert.deepEqual(project('text.embed', route, { inputs: ['hello'], dimensions: 256 }), { inputs: ['hello'], dimensions: 256 });
    assert.deepEqual(project('text.embed', route, {}), {});
  }
});

test('Local synthesis preserves supported carrier controls and voice assets', () => {
  const local = states('audio.synthesize', 'local');
  for (const field of ['voiceKind', 'voicePreset', 'voiceAssetId', 'language', 'audioFormat', 'timingMode']) {
    assert.equal(local.get(field)?.state, 'enabled', field);
  }
  const request = { voiceKind: 'asset', voiceAssetId: 'voice-asset-1', language: 'en', audioFormat: 'wav', timingMode: 'none' };
  assert.deepEqual(project('audio.synthesize', 'local', request), request);
});

test('Local transcription admits its supported inputs and drops unsupported options', () => {
  const local = states('audio.transcribe', 'local');
  for (const field of ['audioFile', 'mimeType', 'language', 'timestamps', 'diarization', 'speakerCount']) {
    assert.equal(local.get(field)?.state, 'enabled', `audio.transcribe.${field}`);
  }
  assert.deepEqual(local.get('responseFormat'), { field: 'responseFormat', state: 'fixed', fixedValue: 'text' });
  assert.equal(local.get('prompt')?.state, 'disabled');
  assert.deepEqual(project('audio.transcribe', 'local', {
    audioFile: { name: 'sample.wav' },
    mimeType: 'audio/wav',
    language: 'en',
    responseFormat: 'json',
    timestamps: true,
    prompt: 'speaker names',
  }), {
    audioFile: { name: 'sample.wav' },
    mimeType: 'audio/wav',
    language: 'en',
    responseFormat: 'text',
    timestamps: true,
  });
});

test('Local voice creation exposes both typed source request shapes', () => {
  const local = states('voice.create', 'local');
  for (const field of [
    'creationSource',
    'referenceAudioFile',
    'languageHints',
    'preferredName',
    'previewText',
    'language',
  ]) {
    assert.equal(local.get(field)?.state, 'enabled', `voice.create.${field}`);
  }
});

test('Local audio separation admits its source range and instrument-part request', () => {
  const fields = ['sourceRelativePath', 'sourceName', 'sourceMimeType', 'startSeconds', 'endSeconds', 'includeInstrumentParts', 'recoverySubmissionId'];
  const local = states('audio.separate', 'local');
  for (const field of fields) {
    assert.equal(local.get(field)?.state, 'enabled', `audio.separate.${field}`);
  }
  for (const field of fields) {
    assert.deepEqual(states('audio.separate', 'cloud').get(field), { field, state: 'disabled', unavailableBecause: 'route' });
  }
  const request = { sourceRelativePath: 'studio/music/imports/1/source.mp3', sourceName: 'mix.mp3', sourceMimeType: 'audio/mpeg',
    startSeconds: 1, endSeconds: 10, includeInstrumentParts: true };
  assert.deepEqual(project('audio.separate', 'local', request), request);
  assert.deepEqual(project('audio.separate', 'cloud', request), {});
  const parameters = labStudioComposition.getCapability('audio.separate').parameters;
  assert.equal(parameters.hasAlternativeInput({ sourceRelativePath: 'studio/music/imports/1/source.mp3' }), true);
  assert.equal(parameters.hasAlternativeInput({ recoverySubmissionId: 'record-1' }), true);
  assert.equal(parameters.hasAlternativeInput({}), false);
  assert.deepEqual(parameters.initial(), {});
});

test('Cloud enables its carrier fields and disables Local-only controls', () => {
  for (const capabilityId of [
    'text.generate',
    'chat.stream',
    'text.embed',
    'image.generate',
    'video.generate',
    'audio.synthesize',
    'audio.transcribe',
    'voice.create',
  ]) {
    for (const [field, item] of states(capabilityId, 'cloud')) {
      if (capabilityId === 'video.generate' && ['serviceTier', 'executionExpiresAfterSeconds'].includes(field)) {
        assert.deepEqual(item, { field, state: 'disabled', unavailableBecause: 'local-app-surface' });
      } else if (capabilityId === 'image.generate' && ['controlImageArtifactId', 'controlType', 'controlStrength'].includes(field)) {
        assert.deepEqual(item, { field, state: 'disabled', unavailableBecause: 'route' });
        assert.equal(states(capabilityId, 'local').get(field)?.state, 'enabled');
      } else {
        assert.equal(item.state, 'enabled', `${capabilityId}.${field}`);
      }
    }
  }
});

test('video frame controls are Cloud-only and reference artifacts reach both routes', () => {
  assert.equal(states('video.generate', 'cloud').get('firstFrameImageUrl')?.state, 'enabled');
  assert.equal(states('video.generate', 'local').get('firstFrameImageUrl')?.state, 'disabled');
  assert.equal(states('video.generate', 'cloud').get('referenceArtifactId')?.state, 'enabled');
  assert.equal(states('video.generate', 'local').get('referenceArtifactId')?.state, 'enabled');
  assert.equal(states('video.generate', 'cloud').get('additionalReferenceArtifactIds')?.state, 'enabled');
  assert.equal(states('video.generate', 'cloud').get('lastFrameArtifactId')?.state, 'enabled');
});

test('presentation recomputes immediately from the selected route', () => {
  assert.equal(states('image.generate', 'local').get('quality')?.state, 'disabled');
  assert.equal(states('image.generate', 'cloud').get('quality')?.state, 'enabled');
  assert.equal(states('image.generate', 'unknown').get('quality')?.state, 'enabled');
});

test('request projection drops disabled drafts and applies fixed route values', () => {
  assert.deepEqual(project('video.generate', 'local', {
    resolution: '512x288',
    fps: 30,
    cameraFixed: true,
    serviceTier: 'priority',
  }), {
    resolution: '512x288',
    fps: 24,
  });
  assert.deepEqual(project('video.generate', 'cloud', {
    fps: 30,
    cameraFixed: true,
    serviceTier: 'priority',
  }), {
    fps: 30,
    cameraFixed: true,
  });
  assert.deepEqual(project('text.generate', 'local', {
    temperature: 0,
    topK: 40,
    stop: ['END'],
  }), { temperature: 0 });
  assert.deepEqual(project('chat.stream', 'local', {
    topK: 40,
    stop: ['END'],
  }), { topK: 40, stop: ['END'] });
});

test('video history restores ordered artifact references and exact options without changing the record', () => {
  const contract = labStudioComposition.getCapability('video.generate').parameters;
  const snapshot = { mode: 'i2v-reference', referenceArtifactId: 'first', additionalReferenceArtifactIds: ['second', 'third'], referenceAudioArtifactIds: ['voice-one', 'voice-two'], referenceVideoArtifactIds: ['video-one'], resolution: '720p', durationSeconds: 3, generateAudio: false };
  const restored = contract.restoreRecordedParameters(snapshot);
  assert.deepEqual(restored, snapshot);
  restored.additionalReferenceArtifactIds.push('changed draft');
  assert.deepEqual(snapshot.additionalReferenceArtifactIds, ['second', 'third']);
  restored.referenceAudioArtifactIds.push('changed voice');
  assert.deepEqual(snapshot.referenceAudioArtifactIds, ['voice-one', 'voice-two']);
  restored.referenceVideoArtifactIds.push('changed video');
  assert.deepEqual(snapshot.referenceVideoArtifactIds, ['video-one']);
  const frames = { mode: 'i2v-first-last', firstFrameArtifactId: 'start', lastFrameArtifactId: 'end' };
  assert.deepEqual(contract.restoreRecordedParameters(frames), frames);
  assert.equal(contract.restoreRecordedParameters({ mode: 'i2v-reference', additionalReferenceArtifactIds: [123] }), null);
  assert.equal(contract.restoreRecordedParameters({ mode: 'unknown-mode' }), null);
});

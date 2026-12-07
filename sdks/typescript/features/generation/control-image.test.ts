import assert from 'node:assert/strict';
import test from 'node:test';
import { ImageControlType, MediaInputRole, MediaKind } from '../../core-generated/runtime-typed-client';
import { toRuntimeScenario } from './runtime-scenarios';

test('image generation retains the typed owned control map without turning it into a reference image', () => {
  const controlRef = { artifactId: 'owned-control' };
  const request = toRuntimeScenario({
    kind: 'image',
    prompt: 'yellow cup',
    size: '1024x1024',
    inputs: [{
      role: 'control',
      ref: controlRef,
      attributes: { controlType: 'canny', strength: 0.75 },
      mediaKind: 'image',
    }],
  });
  assert.equal(request.spec.spec.oneofKind, 'imageGenerate');
  if (request.spec.spec.oneofKind !== 'imageGenerate') throw new Error('image scenario missing');
  assert.equal(request.spec.spec.imageGenerate.inputs.length, 1);
  assert.equal(request.spec.spec.imageGenerate.inputs[0]?.role, MediaInputRole.CONTROL);
  assert.equal(request.spec.spec.imageGenerate.inputs[0]?.mediaKind, MediaKind.IMAGE);
  assert.equal(request.spec.spec.imageGenerate.inputs[0]?.attributes?.controlType, ImageControlType.CANNY);
  assert.equal(request.spec.spec.imageGenerate.inputs[0]?.attributes?.strength, 0.75);
  controlRef.artifactId = 'changed';
  assert.equal(
    request.spec.spec.imageGenerate.inputs[0]?.ref?.source.oneofKind === 'artifactId'
      ? request.spec.spec.imageGenerate.inputs[0].ref.source.artifactId
      : '',
    'owned-control',
  );
});

test('toRuntimeScenario enforces explicit mediaKind for httpsUrl across image, video, and audio while allowing omitted mediaKind for owned artifactId', () => {
  // Missing mediaKind on httpsUrl MUST fail consistently across image, video, speech-synthesize, and speech-transcribe.
  for (const scenario of [
    {
      kind: 'image' as const,
      prompt: 'portrait edit',
      inputs: [{ role: 'reference' as const, ref: { httpsUrl: 'https://example.test/ref.png' } }],
    },
    {
      kind: 'video' as const,
      mode: 'i2v-reference' as const,
      prompt: 'animate',
      inputs: [{ role: 'reference' as const, ref: { httpsUrl: 'https://example.test/ref.mp4' } }],
    },
    {
      kind: 'speech-synthesize' as const,
      text: 'hello',
      inputs: [{ role: 'reference' as const, ref: { httpsUrl: 'https://example.test/ref.wav' } }],
    },
    {
      kind: 'speech-transcribe' as const,
      mimeType: 'audio/wav',
      inputs: [{ role: 'source' as const, ref: { httpsUrl: 'https://example.test/audio.wav' } }],
    },
  ]) {
    assert.throws(
      () => toRuntimeScenario(scenario),
      (error: unknown) => {
        const shaped = error as { reasonCode?: string; message?: string };
        assert.equal(shaped.reasonCode, 'SDK_GENERATION_SCENARIO_INVALID');
        assert.match(shaped.message ?? '', /mediaKind is required/u);
        return true;
      },
    );
  }

  // Explicit mediaKind on httpsUrl succeeds consistently across image, video, and audio.
  const explicitImage = toRuntimeScenario({
    kind: 'image',
    prompt: 'portrait edit',
    inputs: [{ role: 'reference', mediaKind: 'image', ref: { httpsUrl: 'https://example.test/ref.png' } }],
  });
  assert.equal(explicitImage.spec.spec.oneofKind, 'imageGenerate');
  if (explicitImage.spec.spec.oneofKind === 'imageGenerate') {
    assert.equal(explicitImage.spec.spec.imageGenerate.inputs[0]?.mediaKind, MediaKind.IMAGE);
  }

  const explicitVideo = toRuntimeScenario({
    kind: 'video',
    mode: 'i2v-reference',
    prompt: 'animate',
    inputs: [{ role: 'reference', mediaKind: 'video', ref: { httpsUrl: 'https://example.test/ref.mp4' } }],
  });
  assert.equal(explicitVideo.spec.spec.oneofKind, 'videoGenerate');
  if (explicitVideo.spec.spec.oneofKind === 'videoGenerate') {
    assert.equal(explicitVideo.spec.spec.videoGenerate.inputs[0]?.mediaKind, MediaKind.VIDEO);
  }

  const explicitStt = toRuntimeScenario({
    kind: 'speech-transcribe',
    mimeType: 'audio/wav',
    inputs: [{ role: 'source', mediaKind: 'audio', ref: { httpsUrl: 'https://example.test/audio.wav' } }],
  });
  assert.equal(explicitStt.spec.spec.oneofKind, 'speechTranscribe');
  if (explicitStt.spec.spec.oneofKind === 'speechTranscribe') {
    assert.equal(explicitStt.spec.spec.speechTranscribe.inputs[0]?.mediaKind, MediaKind.AUDIO);
  }

  // Owned artifactId continues allowing omitted mediaKind across image, video, and audio.
  const ownedImage = toRuntimeScenario({
    kind: 'image',
    prompt: 'portrait edit',
    inputs: [{ role: 'reference', ref: { artifactId: 'owned-img-1' } }],
  });
  assert.equal(ownedImage.spec.spec.oneofKind, 'imageGenerate');
  const ownedVideo = toRuntimeScenario({
    kind: 'video',
    mode: 'i2v-reference',
    prompt: 'animate',
    inputs: [{ role: 'reference', ref: { artifactId: 'owned-vid-1' } }],
  });
  assert.equal(ownedVideo.spec.spec.oneofKind, 'videoGenerate');
  if (ownedVideo.spec.spec.oneofKind === 'videoGenerate') {
    assert.equal(ownedVideo.spec.spec.videoGenerate.inputs[0]?.mediaKind, MediaKind.UNSPECIFIED);
  }
  const ownedStt = toRuntimeScenario({
    kind: 'speech-transcribe',
    mimeType: 'audio/wav',
    inputs: [{ role: 'source', ref: { artifactId: 'owned-aud-1' } }],
  });
  assert.equal(ownedStt.spec.spec.oneofKind, 'speechTranscribe');
});

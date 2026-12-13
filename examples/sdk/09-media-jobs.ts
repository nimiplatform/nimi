/**
 * Multimodal media Jobs through the portable App Runtime client.
 *
 * Prepare models in Home (or choose cloud targets in Nimi Center) before
 * running Jobs. These functions neither download models nor hardcode
 * provider/model IDs. See the bilingual multimodal guide for supported inputs.
 */
import type { NimiPortableAppAIConfigIntent } from '@nimiplatform/sdk';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { waitWithAbort } from './05-scenario-job.ts';

// #region configure
export async function configureLocalMedia(
  client: NimiAppRuntimeClient,
  capability: 'image.upscale' | 'video.upscale' | 'image.generate' | 'audio.synthesize' | 'audio.transcribe',
  slotId = 'main',
) {
  const current = await client.aiConfig.get({ slotId });
  const intent: NimiPortableAppAIConfigIntent = {
    capabilityContract: capability,
    requiredFeatures: [],
    route: { oneofKind: 'local', local: {} },
  };
  // Show a revision conflict to the user; do not overwrite again automatically.
  return client.aiConfig.overwrite({
    slotId,
    expectedRevision: current.revision,
    capabilities: [
      ...(current.config?.capabilities ?? []).filter(item => item.capabilityContract !== capability),
      intent,
    ],
  });
}
// #endregion configure

// #region image-generate
/** Everyday text-to-image Job submission. Save `clientSubmissionId` before calling. */
export async function submitTextToImage(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  prompt: string,
  options: { readonly size?: string; readonly seed?: number; readonly slotId?: string } = {},
) {
  return client.ai.scenarioJobs.submit(
    {
      type: 'image-generate',
      prompt,
      negativePrompt: '',
      size: options.size ?? '1024x1024',
      aspectRatio: '',
      quality: '',
      style: '',
      ...(options.seed === undefined ? {} : { seed: options.seed }),
    },
    {
      clientSubmissionId,
      ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    },
  );
}
// #endregion image-generate

// #region speech
/** Text-to-speech synthesis Job returning an audio artifact (and optional word alignment). */
export async function submitSpeechSynthesize(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  text: string,
  options: {
    readonly language?: string;
    readonly audioFormat?: string;
    readonly voiceRef?: { readonly type: 'preset' | 'voice-asset'; readonly id: string } | null;
    readonly timingMode?: 'none' | 'word' | 'char';
    readonly slotId?: string;
  } = {},
) {
  return client.ai.scenarioJobs.submit(
    {
      type: 'speech-synthesize',
      text,
      language: options.language ?? 'en',
      audioFormat: options.audioFormat ?? 'wav',
      emotion: '',
      voiceRef: options.voiceRef ?? null,
      timingMode: options.timingMode ?? 'word',
      voiceRenderHints: null,
    },
    {
      clientSubmissionId,
      ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    },
  );
}

/** Upload audio bytes and submit a speech-to-text transcription Job. */
export async function submitSpeechTranscribe(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  audioBytes: Uint8Array,
  mimeType: 'audio/wav' | 'audio/mpeg' | 'audio/ogg' | 'audio/flac' | 'audio/webm',
  options: { readonly language?: string; readonly timestamps?: boolean; readonly slotId?: string } = {},
) {
  const source = await client.ai.artifacts.uploadStream({ body: audioBytes, mimeType });
  return client.ai.scenarioJobs.submit(
    {
      type: 'speech-transcribe',
      mimeType,
      language: options.language ?? 'en',
      timestamps: options.timestamps ?? true,
      prompt: '',
      responseFormat: 'json',
      inputs: [{
        role: 'source',
        mediaKind: 'audio',
        ref: { artifactId: source.artifactId },
      }],
    },
    {
      clientSubmissionId,
      ...(options.slotId ? { selection: { slotId: options.slotId } } : {}),
    },
  );
}
// #endregion speech

// #region upscale
type UpscaleInput = {
  bytes: Uint8Array;
  scale: 2 | 4;
  seed?: number;
} & (
  | { type: 'image-upscale'; mimeType: 'image/png' | 'image/jpeg' }
  | { type: 'video-upscale'; mimeType: 'video/mp4' }
);

/** Save `clientSubmissionId` in App storage before calling this function. */
export async function submitUpscale(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  input: UpscaleInput,
  slotId?: string,
) {
  const source = await client.ai.artifacts.uploadStream({ body: input.bytes, mimeType: input.mimeType });
  return client.ai.scenarioJobs.submit({
    type: input.type,
    inputs: [{
      role: 'source',
      mediaKind: input.type === 'image-upscale' ? 'image' : 'video',
      ref: { artifactId: source.artifactId },
    }],
    scale: input.scale,
    ...(input.seed === undefined ? {} : { seed: input.seed }),
  }, {
    clientSubmissionId,
    ...(slotId ? { selection: { slotId } } : {}),
  });
}
// #endregion upscale

// #region control
/** The caller supplies an already prepared 1024x1024 Canny PNG, not a raw photograph. */
export async function submitCannyImage(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  controlPng: Uint8Array,
  prompt: string,
  strength?: number,
  slotId?: string,
) {
  const control = await client.ai.artifacts.uploadStream({ body: controlPng, mimeType: 'image/png' });
  return client.ai.scenarioJobs.submit({
    type: 'image-generate',
    prompt,
    size: '1024x1024',
    negativePrompt: '',
    aspectRatio: '',
    quality: '',
    style: '',
    inputs: [{
      role: 'control',
      mediaKind: 'image',
      ref: { artifactId: control.artifactId },
      attributes: {
        controlType: 'canny',
        ...(strength === undefined ? {} : { strength }),
      },
    }],
  }, {
    clientSubmissionId,
    ...(slotId ? { selection: { slotId } } : {}),
  });
}
// #endregion control

// #region reference
/** Ordinary single-reference editing, for a compatible image.generate model. */
export async function submitReferenceImageEdit(
  client: NimiAppRuntimeClient,
  clientSubmissionId: string,
  sourcePng: Uint8Array,
  prompt: string,
  slotId?: string,
) {
  const reference = await client.ai.artifacts.uploadStream({ body: sourcePng, mimeType: 'image/png' });
  return client.ai.scenarioJobs.submit({
    type: 'image-generate',
    prompt,
    size: '1024x1024',
    negativePrompt: '',
    aspectRatio: '',
    quality: '',
    style: '',
    inputs: [{
      role: 'reference',
      mediaKind: 'image',
      ref: { artifactId: reference.artifactId },
    }],
  }, {
    clientSubmissionId,
    ...(slotId ? { selection: { slotId } } : {}),
  });
}
// #endregion reference

// #region result
/** Query the original Job. Call after submission, or after reopening the App. */
export async function retainMediaResult(
  client: NimiAppRuntimeClient,
  jobId: string,
  relativePath: string,
  observationSignal?: AbortSignal,
  pollIntervalMs = 1_000,
) {
  for (;;) {
    observationSignal?.throwIfAborted();
    const { job, observationIssue } = await client.ai.scenarioJobs.get(jobId);
    observationSignal?.throwIfAborted();
    if (observationIssue) {
      throw Object.assign(new Error(`Could not observe Job ${jobId}; query this Job again.`), {
        jobId, observationIssue,
      });
    }
    if (job.status === 'completed') {
      const artifact = job.artifacts[0];
      if (!artifact) throw new Error(`Completed media Job ${jobId} has no artifact.`);
      // Use a new App-relative path. Keep the returned path/metadata with the project.
      // Adoption avoids loading a large output into a single renderer byte buffer.
      return client.storage.assets.adoptArtifact({
        artifactId: artifact.artifactId, relativePath, overwrite: false,
      });
    }
    if (job.status === 'failed' || job.status === 'canceled' || job.status === 'timeout') {
      throw Object.assign(new Error(`Job ${jobId} ended as ${job.status}: ${job.reasonDetail}`), {
        jobId, reasonCode: job.reasonCode,
      });
    }
    // Aborting observation stops polling immediately; it does not cancel inference.
    await waitWithAbort(pollIntervalMs, observationSignal);
  }
}

/** Wire to an explicit user Cancel action, then observe the returned/queried status. */
export async function cancelMediaJob(client: NimiAppRuntimeClient, jobId: string) {
  return client.ai.scenarioJobs.cancel(jobId, 'user-requested');
}
// #endregion result

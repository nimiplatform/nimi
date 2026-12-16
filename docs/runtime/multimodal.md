<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.operation-carrier","rule.nimi.runtime.remote-access.asset-write-stream","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["runtime/internal/grpcserver/remote_transport.go","sdks/typescript/runtime/remote-data-channel.ts","examples/sdk/09-media-jobs.ts","sdks/typescript/core/app/local-app-runtime-platform-ai.ts","apps/lab/src/lab/lab-only/upscale.ts"]} -->

# Submit a media job and keep the result

For a photo editor, a reference image needs to reach the model, a generated preview needs to survive a slow connection, and the chosen result needs a permanent home in the project.

1. Upload input bytes with `client.ai.artifacts.uploadStream` and pass the returned `artifactId` (inside `inputs[]` or the job's dedicated artifact field, depending on `spec.type`). Local `file://` paths are rejected.
2. Save a unique `clientSubmissionId` before calling `client.ai.scenarioJobs.submit`. Save the returned `jobId` to [track the job or recover it](/runtime/streaming).
3. Once the job completes, use `client.storage.assets.adoptArtifact` for binary outputs the user wants to keep in [App storage](/build/storage-and-access).

## All 24 Scenario Jobs (`client.ai.scenarioJobs.submit`)

Every asynchronous Scenario Job falls into one of three input shapes: **unified `inputs[]` (`NimiMediaInputItem`)**, **dedicated top-level artifact fields**, or **text/prompt-only specs**. See [Capabilities Reference](/reference/capabilities) for the full 29-capability matrix (including the 4 synchronous `scenario.execute` types and live sessions).

| Modality | `spec.type` | Input Shape | Primary Output |
| --- | --- | --- | --- |
| **Image & Vision** | `image-generate` | `prompt` + optional `inputs[]` (`control`, `reference`, `mask`) | Image `artifacts[]` |
| | `image-upscale` | `inputs[]` (`role: 'source'`, `mediaKind: 'image'`), `scale: 2 \| 4` | Upscaled PNG `artifacts[]` |
| | `image-face-swap` | Dedicated: `referenceImageArtifactId`, `targetImageArtifactId` | Swapped image `artifacts[]` |
| | `image-normal-map` | Dedicated: `imageArtifactId`, `convention?`, `strength?` | Normal-map image `artifacts[]` |
| | `vision-hand-landmarks` | Dedicated: `imageArtifactId` | Structured hand keypoints |
| | `vision-locate` | Dedicated: `imageArtifactId`, `query`, `geometry: 'box' \| 'point'` | Structured boxes / points |
| **Video** | `video-generate` | `prompt`, `mode` (`t2v` / `i2v-*`), `inputs[]`, `options` | Video `artifacts[]` |
| | `video-upscale` | `inputs[]` (`role: 'source'`, `mediaKind: 'video'`), `scale` (local) or `targetResolution` (cloud) | Upscaled MP4 `artifacts[]` |
| | `video-transform` | `transformKind`, `inputs[]`, optional `instruction` / `text` / `voiceRef` | Transformed video `artifacts[]` |
| | `video-portrait-animate` | `inputs[]`, optional `text` / `resolution` / `timeline` | Animated portrait video `artifacts[]` |
| | `video-face-swap` | Dedicated: `referenceImageArtifactId`, `targetVideoArtifactId`, `noFacePolicy` | Swapped video `artifacts[]` + frame summary |
| **Speech & Audio** | `speech-synthesize` | `text`, `language`, `audioFormat`, `voiceRef`, `timingMode`, optional `inputs[]` | Audio `artifacts[]` + optional `speechAlignment` |
| | `speech-transcribe` | `mimeType`, `language`, `inputs[]` (`role: 'source'`, `mediaKind: 'audio'`) | Structured transcript + timestamps |
| | `voice-create` | `creationSource: 'reference-audio'` (`inputs[]`) or `'text-description'` (`instructionText`, `previewText`) | Managed voice asset ID |
| | `audio-speaker-embed` | `mimeType`, `inputs[]` | Speaker embedding vector |
| | `audio-separate` | `mimeType`, `inputs[]`, `includeInstrumentParts?` | Separated stem audio `artifacts[]` |
| | `audio-voice-convert` | Dedicated: `sourceVocal: { artifactId, range? }`, `sourceKind`, `targetVoice`, `semitoneShift?` | `voiceConversion.vocalArtifactId` |
| | `sound-effect-generate` | Text-only: `prompt`, optional `durationSeconds`, `loop`, `timingCues` | Audio `artifacts[]` |
| **Music** | `music-generate` | Dedicated: `prompt`, `lyrics`, optional `audioReference`, `videoReference`, `score` | `musicGeneration.mixArtifactId` (+ optional score) |
| | `music-transcribe` | Dedicated: `sourceAudio: { artifactId, range? }`, `requestedFormats`, `requestedParts` | `musicTranscription.scores` / `timelineArtifactId` |
| **Document** | `document-layout` | Dedicated: `imageArtifactId` | Structured page layout blocks |
| | `document-ocr` | Dedicated: `imageArtifactId`, `languages` | Structured OCR text & regions |
| **World & Text** | `world-generate` | Dedicated: `displayName`, optional `prompt`, `image?: { artifactId, projection }` | Generated 3D world assets |
| | `text-annotate` | Text-only: `language`, `texts` | `textAnnotation.documents` |

## Unified `inputs[]` media contract

The 11 media Scenario Job families listed with `inputs[]` above accept an ordered array of `NimiMediaInputItem` entries (`sdks/typescript/core/ai/capability-profile.ts`):

```ts
type NimiMediaInputItem = {
  readonly role:
    | 'source'
    | 'reference'
    | 'mask'
    | 'markup'
    | 'control'
    | 'identity'
    | 'performance'
    | 'first_frame'
    | 'last_frame'
    | 'score';
  readonly mediaKind?: 'image' | 'video' | 'audio' | 'document' | 'score';
  readonly ref:
    | { readonly artifactId: string; readonly displayName?: string }
    | { readonly httpsUrl: string; readonly displayName?: string };
  readonly attributes?: {
    readonly controlType?: 'openpose' | 'depth' | 'scribble' | 'canny' | 'normal' | 'segment' | 'tile' | 'repaint';
    readonly strength?: number;
    readonly audioRange?: { readonly startFrame: string; readonly endFrame: string };
    readonly transcriptText?: string;
    readonly worldProjection?: 'ordinary' | 'equirectangular-360';
    readonly azimuthDegrees?: number;
    readonly scoreFormat?: 'abc' | 'midi';
  };
};
```

The selected model, Loadout, or Cloud dialect determines which `role`, `mediaKind`, and `attributes` combinations are accepted. Unsupported combinations fail closed before dispatch.

## Text-to-image generation (`image-generate`)

For standard text-to-image generation, submit `type: 'image-generate'` without `inputs`. Unused optional string fields (`negativePrompt`, `aspectRatio`, `quality`, `style`) stay empty strings rather than `undefined`.

<<< ../../examples/sdk/09-media-jobs.ts#image-generate

## Control maps (`role: 'control'`) and reference editing (`role: 'reference'`)

Both ControlNet guidance and single-reference image editing run through `image-generate` using the unified `inputs[]` array—neither creates a separate capability contract.

### Prepared control map (SDXL ControlNet Union ProMax)

Pass one `inputs` entry with `role: 'control'`, `mediaKind: 'image'`, `ref: { artifactId }`, and `attributes: { controlType, strength? }`:

- **Supported `controlType` values:** `'openpose'`, `'depth'`, `'scribble'`, `'canny'`, `'normal'`, `'segment'`, `'tile'`, `'repaint'`.
- **`strength`:** optional number in `0..2` (defaults to `1`).
- **Pre-generated map required:** Runtime does not automatically run an edge, pose, or depth extractor on raw photographs. Supply a prepared control map whose dimensions match the requested output canvas.

<<< ../../examples/sdk/09-media-jobs.ts#control

### Single-reference image editing

For compatible models (such as MiniMax-H3-Image or cloud editing targets), pass one `inputs` entry with `role: 'reference'`, `mediaKind: 'image'`, and `ref: { artifactId }`. Do not combine `role: 'reference'` or `role: 'mask'` with `role: 'control'` unless the selected target explicitly declares support.

<<< ../../examples/sdk/09-media-jobs.ts#reference

## Image and video upscaling (`image-upscale`, `video-upscale`)

`image.upscale` and `video.upscale` are separate capability contracts submitted as `image-upscale` and `video-upscale` Jobs. Neither takes a prompt, and both require exactly one `inputs` entry with `role: 'source'` and the matching `mediaKind`.

- **Local upscaling (`image.upscale` and local `video.upscale`)**: Pass `scale: 2 | 4` and an optional integer `seed` (`0..2147483647`; omitting `seed` uses `42`, and `0` is a valid fixed seed). Local Loadouts (RelayVSR 2x/4x or experimental SeedVR2 3B/7B Sharp) inspect actual media streams directly rather than trusting filename extensions or MIME strings:

| Local Capability | Accepted Source Input | Local Output & Validation Limits |
| --- | --- | --- |
| **`image.upscale`** *(local only)* | One PNG or JPEG, up to 32 MiB | One PNG at exact 2x or 4x source dimensions; each output axis at most 4096 px |
| **`video.upscale`** *(local Loadout path)* | One complete MP4, up to 32 MiB; single H.264 stream at nominal 24, 25, or 30 FPS; at most 10 s and 300 frames; 0 or 1 AAC stream; strictly increasing timestamps from zero origin | One MP4 preserving frame count, order, timestamps, and source audio; each axis at most 4096 px; total decoded output RGB frames at most 512 MiB |

- **Cloud video upscaling (`video.upscale` cloud path)**: Unlike `image.upscale` (which runs on Local Loadouts only), `video.upscale` also has an independent cloud dialect path (for example, Vidu's visual job dialect) that takes **`targetResolution`** instead of `scale` / `seed`, with a single `source` video supplied as an accessible HTTPS URL. Do not apply local `scale` fields, local MP4 size/frame bounds, or local Loadout selection rules to the cloud `video.upscale` path.

<<< ../../examples/sdk/09-media-jobs.ts#upscale

## Speech synthesis and transcription (`speech-synthesize`, `speech-transcribe`)

Speech synthesis returns an audio artifact (with optional word or character timing alignment) using either a preset voice or a managed custom voice asset (`voiceRef`). Speech transcription uploads audio bytes via `uploadStream` and submits `inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId } }]`, returning structured text and optional timestamps.

<<< ../../examples/sdk/09-media-jobs.ts#speech

For custom voice cloning and text-to-voice creation, see [Voice Asset Lifecycle](/runtime/voice-asset-lifecycle).

## Dedicated-field vision and document jobs (`document-ocr`, `vision-locate`, `image-face-swap`, ...)

Jobs that operate on fixed named inputs pass top-level artifact IDs instead of `inputs[]`. Upload the image with `uploadStream`, persist `clientSubmissionId`, submit the job, and read the structured result via authoritative `get(jobId)`:

```ts
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import { createNimiClientId } from '@nimiplatform/sdk/types';

export async function runDocumentOcr(
  client: NimiAppRuntimeClient,
  pagePng: Uint8Array,
  languages: readonly string[] = ['en'],
) {
  const uploaded = await client.ai.artifacts.uploadStream({
    body: pagePng,
    mimeType: 'image/png',
  });
  const clientSubmissionId = createNimiClientId('job');
  // Persist clientSubmissionId before submit so lookupSubmission() can recover on disconnect.
  const { job } = await client.ai.scenarioJobs.submit(
    {
      type: 'document-ocr',
      imageArtifactId: uploaded.artifactId,
      languages,
    },
    { clientSubmissionId },
  );
  return job.jobId;
}
```

## Observing Jobs and retaining media artifacts

Generated outputs live in Runtime-managed transient artifact custody with verified MIME types, SHA-256 checksums, and strict per-App isolation. To keep a generated image, video, or audio file inside your App's durable project storage without loading large blobs into the renderer heap, call `client.storage.assets.adoptArtifact` once the Job reaches `completed`:

<<< ../../examples/sdk/09-media-jobs.ts#result

## Remote Web and Android media rules

When an App runs over a direct WebRTC peer (`nimi-runtime-v1`):

- **Media Input Refs:** Pass inline bytes or uploaded `artifactId` references. `httpsUrl` inside `MediaInputItem.ref` is accepted **only** for pure Cloud pass-through dialects after syntax-only validation (`https://` only, rejecting userinfo, `localhost`, single-label hosts, `.local`/`.internal`, loopback, RFC1918, link-local, ULA, and metadata addresses)—the PC Runtime never fetches client-supplied URLs or performs DNS lookups for Local or External routes.
- **Credit-Bounded Asset Uploads:** Incremental asset writes (`CLIENT_STREAM_OPEN` / `DATA` / `END`) send up to 1 MiB chunks fragmented into 16 KiB transport frames with at most 4 in-flight message credits. Disconnect or cancellation fails the upload cleanly without publishing a partial file or resuming automatically.
- **Job Recovery After Disconnect:** Reconcile already submitted durable Jobs via `get(jobId)` or `lookupSubmission(clientSubmissionId)` instead of resubmitting (see [Streaming & Async Jobs](/runtime/streaming)).

## Related documentation

- [Local Models, Loadouts & AIProfile Execution](/runtime/local-models)
- [Streaming, Scenario Jobs & Live Sessions](/runtime/streaming)
- [Voice Asset Lifecycle](/runtime/voice-asset-lifecycle)
- [Storage & App Access](/build/storage-and-access)

## Source Basis

- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/runtime/model-catalog.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/model-catalog.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`examples/sdk/09-media-jobs.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/sdk/09-media-jobs.ts)
- [`sdks/typescript/core/ai/capability-profile.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/capability-profile.ts)
- [`sdks/typescript/core/app/local-app-runtime-platform-ai.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-ai.ts)
- [`runtime/internal/nimillm/dialect_vidu_visual_jobs.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/nimillm/dialect_vidu_visual_jobs.go)

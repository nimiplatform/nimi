<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-capcat-001a","rule.nimi.platform.app-ecosystem.p-napp-005a"],"sources":["config/platform-canonical-capability-catalog.yaml"]} -->

# Choose an AI capability for a slot

Describe what the user needs to do. For a podcast editor, `audio.transcribe` turns a recording into text and `text.generate` summarizes that text. Declare each capability in its own `ai_slots[].capability_contract` field in [`nimi.app.yaml`](/reference/manifest).

Use the exact IDs in `config/platform-canonical-capability-catalog.yaml`. Runtime uses the user’s configured [local model](/runtime/local-models), [cloud provider or external executor](/runtime/connectors-and-providers). Available models, supported inputs and where data goes depend on the selected route.

## Capability IDs and execution modes

| Capability ID | Category | Typical Inputs | Expected Result | Execution Mode | Default Data Movement | Guide |
| --- | --- | --- | --- | --- | --- | --- |
| `text.generate` | Text (`chat`) | Prompt messages, system instructions, optional tools, images, reasoning settings | Streamed or completed text / tool calls | Turn (`streamTurn` / `scenario.execute`) | Local or Cloud | [First AI Call](/sdk/first-ai-call), [Tools & Structured](/sdk/tools-and-structured) |
| `text.annotate` | Text (`chat`) | Source text and annotation schema / task spec | Structured text annotations or labels | Async Job (`scenarioJobs`) | Local by selected route | [Runtime Client](/sdk/runtime-client) |
| `text.decide` | Text (`chat`) | Prompt context and bounded decision options / rubric | Structured classification or routing decision | Sync Scenario (`ai.scenario.execute` only; rejected by `scenarioJobs`) | Local or Cloud | [Tools & Structured](/sdk/tools-and-structured) |
| `text.embed` | Embeddings (`embed`) | One or more text inputs (or `imageArtifactIds` where supported) | Dense float embedding vectors | Sync Scenario (`ai.scenario.execute` only; rejected by `scenarioJobs`) | Local or Cloud | [Tools & Structured](/sdk/tools-and-structured) |
| `text.rerank` | Embeddings (`embed`) | Query string and candidate passages | Relevance-scored reranked candidate list | Sync Scenario (`ai.scenario.execute` only; rejected by `scenarioJobs`) | Local or Cloud | [Tools & Structured](/sdk/tools-and-structured) |
| `audio.synthesize` | Speech (`tts`) | Text input, optional preset or custom voice asset ID, speed/format | Synthesized audio artifact | Async Job (`scenarioJobs`) | Local or Cloud | [Voice Asset Lifecycle](/runtime/voice-asset-lifecycle) |
| `voice.create` | Speech (`tts`) | Reference audio artifact or text description of target voice | Reusable persisted custom voice asset | Async Job (`scenarioJobs`) | Local or Cloud | [Voice Asset Lifecycle](/runtime/voice-asset-lifecycle) |
| `audio.transcribe` | Speech (`stt`) | Audio artifact (`ref`) and optional language hint | Transcribed text and segment timestamps | Async Job (`scenarioJobs`) | Local or Cloud | [Multimodal](/runtime/multimodal) |
| `audio.speaker.embed` | Speech (`stt`) | Speech audio artifact | Speaker identity embedding vector | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `audio.separate` | Music & Audio (`music`) | Mixed audio artifact | Separated audio stem artifacts (vocals, accompaniment, etc.) | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `music.generate` | Music & Audio (`music`) | Prompt, optional lyrics/style/duration controls | Generated music audio artifact | Async Job (`scenarioJobs`) | Local or Cloud | [Multimodal](/runtime/multimodal) |
| `music.transcribe` | Music & Audio (`music`) | Music audio artifact | Structured musical notation / MIDI transcription | Async Job (`scenarioJobs`) | Local only | [Multimodal](/runtime/multimodal) |
| `audio.voice.convert` | Music & Audio (`music`) | Source vocal audio and target voice reference | Voice-converted audio artifact | Async Job (`scenarioJobs`) | Local only | [Multimodal](/runtime/multimodal) |
| `audio.sound_effect.generate` | Music & Audio (`music`) | Text prompt and duration parameters | Generated sound effect audio artifact | Async Job (`scenarioJobs`) | Cloud by selected route | [Multimodal](/runtime/multimodal) |
| `image.generate` | Image (`image`) | Prompt, optional `inputs[]` (`reference` / `control` artifacts), size, seed | Generated or edited image artifact(s) | Async Job (`scenarioJobs`) | Local or Cloud | [Multimodal](/runtime/multimodal) |
| `image.upscale` | Image (`image`) | Source image artifact and scale factor (`2x` / `4x`) | Super-resolved image artifact | Async Job (`scenarioJobs`) | Local by selected route | [Local Models](/runtime/local-models) |
| `image.face_swap` | Image (`image`) | Source face image and target image artifacts | Face-swapped image artifact | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `image.normal_map` | Image (`image`) | Input image artifact | Surface normal-map image artifact | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `document.layout` | Document & Vision (`image`) | Document page image artifact | Structured layout bounding boxes and region types | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `document.ocr` | Document & Vision (`image`) | Document or scene image artifact | Extracted text blocks and coordinates | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `vision.locate` | Document & Vision (`image`) | Image artifact and object/target prompt | Detected bounding boxes / spatial coordinates | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `vision.hand_landmarks` | Document & Vision (`image`) | Image artifact | Detected hand keypoint coordinates | Async Job (`scenarioJobs`) | Local by selected route | [Multimodal](/runtime/multimodal) |
| `video.generate` | Video (`video`) | Prompt, optional keyframes/reference inputs, duration/aspect ratio | Generated video artifact | Async Job (`scenarioJobs`) | Local or Cloud | [Multimodal](/runtime/multimodal) |
| `video.transform` | Video (`video`) | Source video/frames and style or transformation prompt | Transformed video artifact or frame session output | Job & Video Session | Cloud by selected route | [Multimodal](/runtime/multimodal) |
| `video.portrait.animate` | Video (`video`) | Portrait image and driving motion/audio inputs | Animated portrait video artifact or session frames | Job & Video Session | Cloud by selected route | [Multimodal](/runtime/multimodal) |
| `video.face_swap` | Video (`video`) | Source face image and target video/frames | Face-swapped video artifact or session frames | Job & Video Session | Local by selected route | [Multimodal](/runtime/multimodal) |
| `video.upscale` | Video (`video`) | Source video artifact + `scale` (`2x` / `4x`, local) or HTTPS video URL + `targetResolution` (cloud) | Super-resolved video artifact | Async Job (`scenarioJobs`) | Local or Cloud | [Multimodal](/runtime/multimodal), [Local Models](/runtime/local-models) |
| `world.generate` | World (`world`) | Scene prompt / spatial reference inputs | Generated 3D / world asset artifact | Async Job (`scenarioJobs`) | Local or Cloud | [Multimodal](/runtime/multimodal) |
| `realtime.interact` | Realtime (`realtime`) | Bidirectional live audio/text/control session events | Streaming live audio/text responses (`ai.realtime`) | Realtime Session | Local or Cloud | [Streaming & Sessions](/runtime/streaming) |

> [!NOTE] External Executor routing (`external`)
> The **Default Data Movement** column lists built-in Local Loadout and Cloud Connector routes. When a slot permits `external` (`allowed_routes`) and the user selects a registered [External Executor](/runtime/connectors-and-providers) (such as local/LAN Ollama or ComfyUI), requests go to that configured executor endpoint instead.

## Using Capabilities in `nimi.app.yaml`

Bind one or more canonical IDs to semantic `ai_slots` in `nimi.app.yaml` (and include `runtime.consume` in `app_access`):

```yaml
app_access:
  - runtime.consume
ai_slots:
  - slot_id: main
    capability_contract: text.generate
    label: Main Chat Model
    required: true
  - slot_id: illustration
    capability_contract: image.generate
    label: Scene Illustration
    allowed_routes:
      - local
      - cloud
```

When a slot is configured with `local_only: true`, Runtime rejects any non-local route even if the capability itself supports both local and cloud providers. Capabilities whose catalog data movement is `local-only` or `cloud-by-selected-route` only execute on routes that support them.

## Related Documentation

- [App Manifest Reference (`nimi.app.yaml` v2)](/reference/manifest)
- [AI Config Surface & Slots](/sdk/ai-config-surface)
- [Local Models & Loadouts](/runtime/local-models)
- [Connectors & Providers](/runtime/connectors-and-providers)

## Source Basis

- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`config/platform-canonical-capability-catalog.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-canonical-capability-catalog.yaml)
- [`app-tools/lib/canonical-capability-ids.generated.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/canonical-capability-ids.generated.mjs)

<!-- nimi-docs: {"authority":["rule.nimi.runtime.local-compute.r067","rule.nimi.runtime.ai-provider.r064","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["config/runtime-managed-image-backend-packages.yaml","runtime/catalog/local/offers.yaml","runtime/catalog/source/local"]} -->

# Prepare a local model for an App

The user has downloaded a model, but a local request still fails. Check three things in [Nimi Home](/desktop/local-ai).

1. The model file (`ModelAsset`) is present and verified.
2. `RuntimeLocalService` has a compatible engine, recipe and parameters for that file. Together these form a **Loadout**. Set a prepared Loadout as the machine default for the capability.
3. The requested App slot points to the Local route in `AIConfig`. Runtime resolves it to the machine default, so the App needs no local paths or engine startup code.

## How AIProfile, AIConfig and Loadout fit together

Nimi keeps sharing templates, per-consumer routing intent, and concrete hardware bindings strictly separated:

| Object | Scope & Owner | What It Contains | What It Never Does |
| --- | --- | --- | --- |
| **`AIProfile`** | Portable template for sharing or prefilling settings | Suggested parameters, capability intents, and model tags | Never stores API keys or machine IDs; applying one prefills editable UI fields and never silently overwrites `AIConfig` or switches machine Loadouts. |
| **`AIConfig`** | Authoritative routing intent per App slot (`slotId`) or shared across an Account's LocalAgents | Revision (optimistic CAS), capability contract, route choice (`local`, `cloud`, or `external`), required features, and per-slot defaults (such as reasoning effort) | Never stores local filesystem paths or provider secrets; Local intent carries no model ID. |
| **`Loadout`** | Machine-local execution recipe owned by `RuntimeLocalService` | Verified `ModelAsset` bindings per component slot, engine driver identity, recipe ID, and workload parameters | Never exported as a portable App config; only one Loadout per capability is marked as the active machine default. |

```text
  App Slot (AIConfig)                   Machine Runtime (RuntimeLocalService)
  +------------------------+            +--------------------------------------+
  | slotId: "main"         |            | Active Default Loadout (per cap)     |
  | capability: text.gen   +----------->|  - Driver: llama.cpp / sd.cpp / ...  |
  | route: local           |  resolves  |  - Bound ModelAssets (SHA-256)       |
  +------------------------+     to     |  - Recipe & Runtime Parameters       |
                                        +------------------+-------------------+
                                                           |
                                                           v
                                        +--------------------------------------+
                                        | Immutable ResolvedAssembly Snapshot  |
                                        | (frozen at Job / turn admission)     |
                                        +--------------------------------------+
```

## Managed local compute engines

Runtime supervises isolated local execution hosts and dependency environments under `<dataRoot>/environments` and `<dataRoot>/dependencies`. Startup may discover candidate packages, but heavy downloads or first-time environment materialization always run under explicit `RuntimeLocalService` local-environment dependency jobs with user confirmation.

| Engine / Worker | Capabilities Served | Supervision & Platform Notes |
| --- | --- | --- |
| **`llama.cpp` ExecutionHost** | `text.generate`, `text.embed`, vision-language text turns | Supervised binary (`engines.llama`, default port `1234`). Launched lazily on demand and reclaimed under memory policy. |
| **`stable-diffusion.cpp` (`sd.cpp`)** | `image.generate`, `video.generate`, `image.upscale`, `video.upscale` | Managed archive (`config/runtime-managed-image-backend-packages.yaml`) for Windows amd64 NVIDIA (CUDA 12) and macOS 26.0+ Apple Silicon (Metal). Linux amd64 has no managed image backend package today (`unsupported`). |
| **Audio & Speech Drivers (`audio.cpp` / `sherpa-worker` / Speech Engine)** | `audio.transcribe`, `audio.synthesize`, `audio.voice_clone`, audio separation, speaker embedding, voice conversion | Managed speech engine (`engines.speech`, default port `8330`), GGUF `audio.cpp` CUDA TTS drivers (such as Qwen3-TTS, VoxMel, Chatterbox), MLX Metal drivers where offered, and isolated Sherpa/ONNX acoustic workers. |
| **Vision, Document & ONNX Workers (`ort-worker` / sidecar workers)** | `document.layout`, `document.ocr`, `vision.hand_landmarks`, `image.normal_map`, `image.face_swap`, `video.face_swap`, VAD | Isolated ONNX and Python/sidecar workers (for example MediaPipe ONNX hand landmarks and Silero VAD) supervised under Runtime's managed environments. |
| **Resident NLP Worker (spaCy 3.8.x)** | `text.annotate` | Managed CPU Python environment running structurally validated spaCy 3.8.x pipelines (`en`, `de`, `es`, `fr`, `it`, `ru`, `zh`, `ja` `md` models; curated-transformer pipelines for `en`, `de`, `zh`). Never imports arbitrary Python entry points from model directories. |

## Local diffusion and video model families (`sd.cpp`)

Managed `sd.cpp` supports multi-component Loadouts where transformer weights, text encoders, and VAEs are bound to explicit component slots in Nimi Home:

| Model Family | Capability | Required Components & Usage Notes |
| --- | --- | --- |
| **SDXL + ControlNet Union ProMax** | `image.generate` | Complete SDXL base checkpoint (with encoders and VAE) plus an independent ControlNet Union ProMax checkpoint for prepared control maps (`canny`, `tile`, `depth`, `openpose`, `normal`, `scribble`, `segment`, `repaint`). |
| **Qwen Image / Qwen Image 2.1** | `image.generate` | Diffusion transformer, Qwen3-VL text encoder, and dedicated Qwen Image VAE; output width and height must be divisible by 32. |
| **MiniMax-H3-Image** | `image.generate` | Independent PDD image transformer, combined MiniMax-H3 Qwen3-VL GGUF encoder, and dedicated H3 Image VAE; supports text-to-image and single-reference editing (no mask or negative prompt). |
| **HyperFlow H3 Flash + Sol-H3-VAE** | `video.generate` | Combined FL2VA/Ref2VA safetensors transformers, H3 encoder, video VAE (original H3 video VAE or independently selectable `Sol-H3-VAE`), and audio VAE; distilled 6-step Euler schedule (`CFG 1`). |
| **Flux / Flux 3 / Ideogram4 / Z-Image** | `image.generate` | Multi-component diffusion Loadouts configured through the recipe's declared model axes in Home (`Flux 3` is currently packaged in the Windows CUDA 12 backend). |
| **Wan 2.2 / MiniMax-H3** | `video.generate`, `image.generate` | Windows amd64 NVIDIA (CUDA 12) managed backend adds `Wan 2.2`, `Flux 3`, `MiniMax-H3`, and `Qwen Image 2.1` alongside the shared cross-platform families. |
| **RelayVSR 2x / 4x** | `image.upscale`, `video.upscale` | Scale-specific transformer and VAE; the 2x and 4x VAEs are verified by declared upscale factor and are not interchangeable. |
| **SeedVR2 3B / 7B Sharp** | `image.upscale`, `video.upscale` | Selected transformer plus SeedVR2 VAE supporting 2x or 4x output (experimental). |

Component reuse across compatible families (for example reusing an installed H3 encoder or audio VAE across H3 Image and HyperFlow) is managed explicitly in Home. Runtime validates structural compatibility and declared component roles at bind time—a matching filename or SHA-256 download digest proves file integrity, not recipe compatibility.

Platform differences across managed `sd.cpp` archives (`config/runtime-managed-image-backend-packages.yaml`): macOS 26.0+ Apple Silicon Metal packages ship `Flux`, `Ideogram4`, `MiniMax-H3-Image`, `HyperFlow H3 Flash`, `Qwen Image`, `SDXL`, `RelayVSR`, `SeedVR2`, and `Z-Image` (running standard operators on Metal and falling back to CPU for INT8 ConvRot); Windows amd64 NVIDIA (CUDA 12) additionally includes `Wan 2.2`, `Flux 3`, `MiniMax-H3`, and `Qwen Image 2.1`.

## Prepare, commit, and machine default workflow

1. **Import or Download `ModelAsset`s:** Acquire weights through Nimi Home (`InstallModelFromPlan` or `ImportModelAsset` / `ImportSelectedModelFile`). Runtime verifies SHA-256 digests and records asset state (`VerificationState`: `VERIFIED` or `UNVERIFIED`).
2. **Prepare & Commit a Loadout:** Bind every required component slot (`LoadoutModelAxis`) and verify local environment dependencies (`PrepareLoadout` → `CommitLoadout`). `LoadoutValidationState` tracks whether a Loadout is `CONFIGURED`, `UNRESOLVED`, or `BLOCKED` along with exact `ReasonCode` diagnostics.
3. **Select Machine Default:** Call `SelectLoadout` in Home so every App slot routed to `local` for that capability resolves to this Loadout.
4. **Configure App Slot Intent:** From an App (or Nimi Center), save a portable `local` route intent without specifying machine paths or model IDs:

```ts
import type { NimiPortableAppAIConfigIntent } from '@nimiplatform/sdk';
import type { NimiAppRuntimeClient } from '@nimiplatform/sdk/app';

export async function routeSlotToLocal(
  client: NimiAppRuntimeClient,
  capabilityContract: string,
  slotId = 'main',
) {
  const current = await client.aiConfig.get({ slotId });
  const intent: NimiPortableAppAIConfigIntent = {
    capabilityContract,
    requiredFeatures: [],
    route: { oneofKind: 'local', local: {} },
  };
  return client.aiConfig.overwrite({
    slotId,
    expectedRevision: current.revision,
    capabilities: [
      ...(current.config?.capabilities ?? []).filter(
        (item) => item.capabilityContract !== capabilityContract,
      ),
      intent,
    ],
  });
}
```

## Snapshot invariance and integrity guarantees

- **Immutable Execution Capture:** When a turn or Scenario Job is admitted, Runtime freezes a `ResolvedAssembly` containing the active `AIConfig` intent, exact bound `ModelAsset` content identities, driver identity, and workload parameters. Editing `AIConfig` or switching the machine's default Loadout afterwards never mutates queued or in-flight work.
- **No Silent Fallback:** If required weights, recipes, or hardware acceleration dependencies are missing or corrupted, Runtime fails closed with typed `ReasonCode` values (such as `AI_LOCAL_CONFIGURATION_NOT_CONFIGURED` or `AI_LOCAL_DRIVER_UNAVAILABLE`) instead of falling back to another model or a cloud provider.
- **Load-Boundary Verification:** Runtime verifies bound model file integrity on import, managed replacement, and every engine load or restart, rejecting manual on-disk tampering.

## Related documentation

- [Cloud Connectors & External Executors](/runtime/connectors-and-providers)
- [Multimodal Capabilities & Media Custody](/runtime/multimodal)
- [AI Configuration Surface](/sdk/ai-config-surface)
- [Try Local Models in Nimi Lab](/start/use-nimi-lab)

## Source Basis

- [`.nimi/spec/runtime/local-compute.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/local-compute.authority.yaml)
- [`.nimi/spec/platform/core-protocol.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/core-protocol.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`.nimi/spec/desktop/ai-consumption.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/ai-consumption.authority.yaml)
- [`config/runtime-managed-image-backend-packages.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/runtime-managed-image-backend-packages.yaml)
- [`proto/runtime/v1/local_runtime.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/local_runtime.proto)
- [`proto/runtime/v1/capability_configuration.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/capability_configuration.proto)
- [`runtime/catalog/local/offers.yaml`](https://github.com/nimiplatform/nimi/blob/main/runtime/catalog/local/offers.yaml)
- [`runtime/catalog/source/local`](https://github.com/nimiplatform/nimi/blob/main/runtime/catalog/source/local)

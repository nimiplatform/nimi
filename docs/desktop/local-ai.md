<!-- nimi-docs: {"authority":["rule.nimi.runtime.local-compute.r067","rule.nimi.runtime.ai-provider.r064","rule.nimi.runtime.ai-provider.media-upscale-contract"],"sources":["apps/desktop/src/shell/renderer/features/runtime-config/runtime-capability-inventory.ts","config/runtime-managed-image-backend-packages.yaml"]} -->

# Choose where your AI runs

If a notes app needs a text model, open **Nimi Home → AI Capabilities**. Prepare a local model, connect a cloud account, or register an existing service. Then open **Nimi Center** in the notes app and select a compatible model for that task.

| Choose | What you’ll need | Where the request goes |
| --- | --- | --- |
| Local | Model files and a ready engine on your PC | Your PC. A failed local call won’t switch to the cloud automatically. |
| Cloud | A working connector to the provider | The selected provider receives the required context and may charge for use. |
| External | A reachable service such as Ollama or ComfyUI | The service you registered. Its location and data handling depend on your setup. |

Set an **Account Default** to fill matching empty slots in new apps. Existing choices stay in place. A slot is one task an app needs a model for, such as summarization or speech synthesis.

## Workspace areas

| Area | What You Manage |
| --- | --- |
| **AI Capabilities** | Assign machine-wide default **Loadouts** for local capabilities (`text.generate`, `image.generate`, `audio.transcribe`, `audio.synthesize`, `text.embed`, and more) and manage **Account Defaults** used to seed empty App slots. |
| **Model Library** | Download curated open-weights models, import local weight files (such as GGUF), verify file integrity checksums, and manage local storage usage. |
| **Advanced & Diagnostics → Services & Components** | Inspect Runtime-managed engines (`llama`, image, speech) and GPU acceleration readiness (Metal, CUDA, Vulkan). |
| **Cloud Services** | Add and test cloud provider API keys, OAuth/plan connectors (such as `openai_chatgpt_plan`), custom OpenAI-compatible endpoints, or local/network **External Executors** (such as **Ollama** or **ComfyUI**). Credentials are stored in OS-protected custody. |
| **Downloads / Transfers** | Monitor active model, engine, and App downloads with progress and integrity verification. |

## Configured vs. prepared vs. running

Nimi distinguishes three readiness stages so you always know why a slot can or cannot execute:

- **Configured**: A capability slot or machine default points to a local Loadout, Cloud Connector target, or External Executor. Configuration alone does not guarantee that weights or engines are ready.
- **Prepared**: Required model files are downloaded and checksum-verified, companion components (such as VAE or tokenizer files for multimodal models) are bound, and the engine and GPU driver pass readiness checks.
- **Running**: The target engine process or model worker is actively loaded in memory and serving requests.

## Setting up a local Loadout

1. **Import or download weights** in **Model Library**. Runtime checks integrity hashes automatically when downloads or imports finish.
2. **Create or select a Loadout** pairing the weights with inference parameters suited to the task (chat, coding, reasoning, image/video generation, or speech).
3. **Set the machine default** in **AI Capabilities** for that canonical capability. Updating a machine default applies to subsequent `Local` requests across Apps; individual Apps cannot overwrite machine-wide Loadouts.
4. **Consume in any App**: If you have set a compatible **Account Default** (and the slot's route policy allows it), Runtime can seed an unconfigured `ai_slots` entry automatically without asking you to pick again. Whenever no compatible Account Default applies—or when you want a specific model or route (`Local`, `Cloud`, or `External`) for that App slot—open **Nimi Center** (`@nimiplatform/app-shell`) inside the App and bind that slot directly.

Selecting `Local` for one slot routes only that capability to on-device compute—an App's other cloud slots or online Realm features keep their own independent data flows. If a `Local` request fails, Runtime never silently falls back to `Cloud`.

## Cloud Connectors, External Executors, and Account Defaults

- **Connectors**: Credentials are saved only through Desktop Home's protected Runtime surface and never exposed to Apps or the CLI. Cloud models can be selected from Runtime's curated catalog, discovered on demand from a live Connector, or specified directly.
- **External Executors**: External services like Ollama or ComfyUI stay behind Runtime so Apps work without hardcoded URLs. Check the endpoint address before sending sensitive data—a LAN or remote External Executor receives your prompt over the network rather than keeping it on your PC.
- **Account Defaults & local-only slots**: When an App opens with an empty slot, Runtime can seed it from your Account Default without overwriting choices you already saved. When an App marks a feature as local-only, Nimi Home and Nimi Center keep that slot restricted to local models on your PC.

## Integrity checks and multimodal engines

- **File integrity on load**: Runtime verifies registered checksums at import, replacement, and actual engine load or restart boundaries (such as cold start, model switch, idle reload, or crash restart) rather than re-hashing resident weights on every warm turn. Manual edits to files on disk are caught at the next load boundary with repair guidance.
- **Image, video, and upscaling models**: Start from the target capability in **AI Capabilities** to download required components and bind compatible companion assets; keep image and video super-resolution defaults separate.

Building an App? See [AI Config & Slots](/sdk/ai-config-surface), [Local Models and Loadouts](/runtime/local-models), and [Connectors & Providers](/runtime/connectors-and-providers).

## Source Basis

- [`.nimi/spec/desktop/ai-consumption.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/desktop/ai-consumption.authority.yaml)
- [`.nimi/spec/runtime/local-compute.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/local-compute.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)
- [`apps/desktop/src/shell/renderer/features/runtime-config/runtime-capability-inventory.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/desktop/src/shell/renderer/features/runtime-config/runtime-capability-inventory.ts)
- [`config/runtime-managed-image-backend-packages.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/runtime-managed-image-backend-packages.yaml)

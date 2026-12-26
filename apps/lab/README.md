# Nimi Lab

Test a model against your own input before wiring it into an App. Pick a capability in Lab, choose a model, inspect the request outcome and compare the saved results. For a local file transfer, use **App files** to check that the bytes read back match what you sent.

[User guide](NIMI_APP.md) · [中文使用说明](NIMI_APP.zh.md)

Lab (`nimi.lab`) runs from this workspace for development. There is no public Lab installer or Storefront listing. Keep the existing project layout when making changes here. Use the [new App guide](https://docs.nimi.ai/start/create-an-app) for a separate project with its own `init` and `sync` workflows.

## Development & Verification

Complete [LOCAL_DEVELOPMENT.md](../../LOCAL_DEVELOPMENT.md), start Runtime and Nimi Home, sign in, and enable Developer Mode.

### Native Desktop Entry

Launch from the repository root.

```bash
pnpm dev:lab
```

### Browser Workbench Entry

For the Web workbench, start the renderer from the repository root.

```bash
pnpm --filter @nimiplatform/lab dev:web
```

This starts `vite --mode web`. To sign in and connect to the primary PC, complete these setup steps.

1. Copy `apps/lab/.env.web.example` to `apps/lab/.env.web.local` and configure a dedicated HTTPS origin (default `https://lab.localhost:4468`) with a browser-trusted TLS certificate.
2. Serve the browser entry behind an App Tools `same-origin-cookie/v1` coordination handler matching a Registry-admitted remote source (`nimi.lab`, requesting `runtime.consume`, `agent.local`, and `agent.configure` as an ordinary `app`).
3. Enable remote access in the primary PC's Nimi Home, sign in through the official Nimi login page, and confirm the source once in Home.

### Package Scripts

Run from `apps/lab` or via `pnpm --filter @nimiplatform/lab <script>`.

```bash
pnpm typecheck       # Type-check with prepared workspace packages
pnpm test            # Run Lab unit tests
pnpm validate        # Check the Lab manifest and declared access domains
pnpm check           # Run test + validate
pnpm build           # Type-check and build both native and web renderers
pnpm build:web       # Type-check and build dist-web only
pnpm build:electron  # Build the supervised Electron host
```

## Choose Desktop or Web

Both entries use `@nimiplatform/app-shell` and `shell.setDeclaredSlots`. Disconnecting leaves the user signed in for explicit reconnection. Signing out ends the Lab session. Check the [manifest](nimi.app.yaml) for the declared App Access domains. Use structured error codes for diagnostics and keep credentials and tokens out of the renderer and logs.

| Task | Where to run it |
| --- | --- |
| Text, embedding, scenarios, jobs, model settings, private history, managed assets and companion interactions | Desktop or Web |
| App Access diagnostics, Integration and Activity panels, realtime media, World Tour or opening a host folder | Desktop |
| Browser media transfer | Use inline bytes or upload an App-owned artifact. Runtime does not fetch arbitrary URLs. Preview with revocable Blob URLs and export via browser download. |

Web needs a direct connection. A disconnect requires an explicit reconnect. Lab does not relay requests or wake a background App.

## AI Capability Coverage

Use the examples below to find a starting point. The [Lab inventory](src/lab/lab-capabilities.ts) combines [Lab experiments](src/lab/lab-only/) and [Studio modules](src/studio-modules/). `pnpm --filter @nimiplatform/lab test` runs the [canonical coverage check](test/lab-contract/ai-config.mjs). Run the experiment with the intended input and model to verify the actual output.

| Capability Entry | Contract | Focus |
| :--- | :--- | :--- |
| **Tools & Structured Output** | `text.generate` | Caller-owned tool calls with ordered `turnItems`/`ToolResult`, JSON object and fixed JSON Schema validation |
| **Multi-turn Conversation & Session Hook** | `text.generate` | Kit `simple-ai` provider and `useAppAiChatSession`, opaque continuity preservation, and model-switch context boundaries |
| **Text Annotation & Ranking** | `text.annotate`, `text.rerank` | Unicode-offset token/sentence annotations and passage relevance scoring |
| **Decision Logic** | `text.decide` | Synchronous choice and boolean probability scoring with explicit cancellation |
| **Image Generation & Control Maps** | `image.generate` | Text-to-image, reference-image edits (`referenceImageArtifactId`), and ControlNet maps (`ImageControlType`) |
| **Image & Video Upscaling** | `image.upscale`, `video.upscale` | 2x/4x upscaling for PNG/JPEG and MP4 (up to 32 MiB) retaining App-private assets and audio/frame timing |
| **Video Generation** | `video.generate` | Text, first-frame, first/last-frame, and ordered reference-image jobs |
| **Vision & Normal Maps** | `vision.hand_landmarks`, `image.normal_map` | 21-joint hand landmark detection and OpenGL/DirectX surface normal map extraction |
| **Facial motion capture** | `vision.face_track` | Track expressions and head and eye movements in a single-person MP4. Inspect frame counts, duration and the saved JSON. |
| **3D head reconstruction** | `vision.head_reconstruct` | Create a rigged GLB with basic materials from a portrait. Inspect it in a 3D viewer. |
| **Face Swap** | `image.face_swap`, `video.face_swap` | Artifact-based image/video face swap plus fixed 1280x720 RGB8 realtime frame session test |
| **Document Layout & OCR** | `document.layout`, `document.ocr` | Page layout region detection and OCR JSON outputs |
| **Audio, Voice & Sound Effects** | `audio.speaker.embed`, `audio.sound_effect.generate`, `audio.transcribe`, `audio.separate`, `voice.create`, `audio.synthesize` | Speaker embeddings (`spaceId`), sound effect generation, transcription, stem separation, and custom voices |
| **Realtime Interaction** | `realtime.interact` | Duplex 16/24 kHz mono PCM sessions in owner-controlled or continuous modes |
| **World Tour** | `world.generate` | End-to-end procedural world generation, asset adoption, `world-tour/latest.json` manifest storage, and Electron viewer launch |

## Local Media Testing & Live Conformance

- For face analysis, launch the Desktop entry and open **Image, video & files**. Configure just the chosen capability in Nimi Center with a Local selection on the host PC. The two entries run independently.
  - **Facial motion capture** → **Parameters** → choose a short H.264 MP4 (up to 256 MiB) → **Capture motion**. Try a three-second 720p clip at 30 fps with one visible face. Compare tracked frames, total frames and duration with the JSON.
  - **3D head reconstruction** → **Parameters** → choose a single-person PNG or JPEG (up to 32 MiB and 16 megapixels) → **Reconstruct head**. Check the saved GLB size and open the file in a 3D viewer.
  - Stop a running task and check its cancellation status. To test recovery, reload Lab during a separate run and recover the original job. Reopen the completed result in **History** and use **Show in folder** to inspect the saved file without resubmitting.
- Prepare local engines and model assets in **Nimi Home → AI Capabilities**, then select them in Lab's Nimi Center slots. Image and video upscaling use separate slots. ControlNet inputs and ordinary reference-image inputs are mutually exclusive.
- For Apple Silicon source development with a registry-pinned Metal INT8 archive, stop any running source Desktop/Runtime and pass `NIMI_DEV_SDCPP_METAL_ARCHIVE=/absolute/path/to/<archive>.zip pnpm dev:desktop` (Runtime verifies the archive SHA-256 against the managed package registry before extraction).
- For live engine or provider verification, run the on-demand `//go:build liveprobe` suite. Find its reports under `.nimi/local/live-conformance/`.
- The Lab-only **App files** page exercises `storage.assets.write` / `storage.assets.read` under `lab-transfer-tests/`, verifying byte-for-byte readback after commit and explicit post-disconnect verification without silent re-upload.
- Supported jobs persist a `clientSubmissionId` before submission and recover by original ID without auto-resubmitting expired actions. Completed runs persist as independent App-private documents (up to 16 MiB each).

## Further Reading

- [Run a Lab experiment](https://docs.nimi.ai/start/use-nimi-lab)
- [Multimodal contracts](https://docs.nimi.ai/runtime/multimodal)

<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.lab-web-carrier","rule.nimi.runtime.ai-provider.media-upscale-contract","rule.nimi.runtime.ai-provider.dialect-local-diffusion"],"sources":["apps/lab/README.md","apps/lab/NIMI_APP.md","apps/lab/package.json","apps/lab/src/lab/lab-ai-slots.ts","apps/lab/src/lab/lab-only/upscale.ts","apps/lab/src/studio-modules/studio-media/parameter-panel.tsx"]} -->

# Test a capability in Nimi Lab

If your editor fails to upscale an image, try the same image and model in Lab on that computer. If both fail, check the model and Runtime. If only the editor fails, inspect the app's inputs, access and result handling.

Lab (`apps/lab`) is a local workbench in the Nimi monorepo for AI calls, companion conversations, multimodal jobs and private storage. It is unavailable in installers and the Storefront. For a standalone app, you can [run the starter](/start/create-an-app) without setting up Lab. The Lab workspace does not use `nimi-app init` or `sync`.

## 1. Run Lab locally

Prepare the monorepo environment following [`LOCAL_DEVELOPMENT.md`](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md), launch **Nimi Home** with a matching Runtime, sign in, and enable **Developer Mode**.

### Native desktop workbench

From the repository root:

```bash
pnpm dev:lab
```

### Browser workbench (`dev:web`)

Lab also ships a browser renderer entry (`vite --mode web`) that connects to your primary PC Runtime over remote WebRTC:

```bash
pnpm --filter @nimiplatform/lab dev:web
```

For full remote sign-in against an admitted Registry source, copy `apps/lab/.env.web.example` to `apps/lab/.env.web.local`, provide a browser-trusted TLS certificate for the configured HTTPS origin (default `https://lab.localhost:4468`), enable remote access in Nimi Home, and confirm the Lab source once in Home.

### Useful package scripts

Run inside `apps/lab` or via `pnpm --filter @nimiplatform/lab <script>`:

```bash
pnpm typecheck       # Type-check with prepared workspace packages
pnpm test            # Run Lab unit and contract tests
pnpm validate        # Validate Lab manifest and canonical capability coverage
pnpm check           # Run test + validate
pnpm build           # Type-check and build both native and web renderers
pnpm build:electron  # Build the supervised Electron host
```

`pnpm validate` checks that every canonical capability contract has a corresponding Lab entry.

## 2. Configure AI models in Lab (`lab-ai-slots.ts` and Nimi Center)

Lab does not embed a custom settings modal. Instead, [`apps/lab/src/lab/lab-ai-slots.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-slots.ts) builds runtime `NimiDeclaredAiSlot[]` descriptors via `buildLabShellAiSlots()` and registers them on `<nimi-shell>` with `shell.setDeclaredSlots(...)`:

- Every capability contract gets its own UI slot entry (such as `text.generate`, `image.generate`, `image.upscale`, `video.upscale`) while mapping onto a shared Runtime AIConfig record (`recordSlotId: 'main'`).
- Local-only capabilities mark `localOnly: true` so Nimi Center displays only compatible local candidates.
- Calling `openLabModelSettings(capabilityContract)` delegates directly to `shell.openCenter({ section: 'models', slotId })`.

## 3. Run local image, video, and multimodal experiments

1. Open **Nimi Home → AI Capabilities**, select the capability (such as **Image generation**, **Video generation**, **Image super-resolution**, or **Video super-resolution**), download required components, and wait for preparation to complete. Downloading weights alone does not make a Loadout ready.
2. In Lab, open the matching experiment entry, open **Nimi Center** to select your **Local** (or **Cloud**) model for that capability, and confirm the active model before running. Image upscaling and video upscaling have separate slot entries.
3. Configure the experiment inputs according to the active capability limits:

| Experiment | Input & Key Limits |
| --- | --- |
| Text-to-image / Reference edit | Text-to-image takes a prompt only; single-image reference editing adds an ordinary reference image without ControlNet or mask fields. ControlNet and ordinary reference editing are mutually exclusive—reset parameters when switching modes. |
| ControlNet | Provide a preprocessed control map matching the target canvas size and select its control type; default strength is `1`. |
| Image & Video Upscaling (`2×` / `4×`) | PNG/JPEG images or H.264 MP4 videos at 24/25/30 FPS, up to 10 seconds (300 frames) and optional single AAC track. Inputs are capped at **32 MiB**; outputs are capped at **4096 px** per side. |
| Video Generation | Text prompt or supported first-frame / reference-image modes with compatible local video VAE components prepared in Home. |
| App Files Transfer Test | Exercises `storage.assets.write` / `storage.assets.read` under `lab-transfer-tests/` with byte-for-byte readback verification. |

4. Run the task and monitor live status. Use the Job's explicit **Cancel** control to stop active inference; navigating away only stops observing. Supported durable jobs persist a `clientSubmissionId` before submission so you can reopen history and recover status without auto-replaying. See [Multimodal Capabilities](/runtime/multimodal) and [Local Models](/runtime/local-models) for full parameter contracts.

## 4. Desktop vs. browser capabilities

- **Available in both Native and Browser Lab**: AI text, embeddings, rerank, decide, scenario jobs, Nimi Center slot configuration, App-private JSON history (up to 16 MiB per record), managed binary asset read/write/adoption, Agent Center, and LocalAgent conversations.
- **Native Desktop Lab only**: Native App Access diagnostics, Integration and Activity views, realtime duplex media sessions, the World Tour Electron viewer, and revealing files on the PC filesystem (Browser Lab exports via standard browser downloads).

## 5. Key code references

| Area | Source Path |
| --- | --- |
| Workspace scripts & validation | `apps/lab/package.json` |
| Runtime slot declaration & Nimi Center handoff | `apps/lab/src/lab/lab-ai-slots.ts` |
| AIConfig store & App-private persistence | `apps/lab/src/lab/lab-ai-config-store.ts` |
| Capability-driven Runtime AI dispatch | `apps/lab/src/lab/lab-runtime.ts` |
| Structured error & non-success state mapping | `apps/lab/src/lab/lab-non-success.ts` |
| Contract compliance test suites | `apps/lab/test/lab-contract/` |

## 6. Common Lab state codes

| State Code | Cause | Recommended Action |
| --- | --- | --- |
| `runtime-unavailable` | Local Runtime or remote peer connection is unavailable | Check Nimi Home status, Runtime logs, or remote WebRTC reachability. |
| `principal-unauthorized` | Session lacks authorization for the requested operation | Check sign-in and Nimi Access status in Home; verify `app_access` declarations (`runtime.consume`, `agent.local`, etc.). |
| `input-invalid` | Missing or malformed prompt or capability parameters | Check required fields, file size/format limits, and mutually exclusive parameters. |
| `sdk-method-unavailable` | Installed workspace SDK build lacks the invoked method | Rebuild workspace packages (`pnpm dev:prepare`) and restart Lab. |
| `runtime-call-failed` | Model execution or provider call returned an error | Inspect the structured `reasonCode`, `actionHint`, and Runtime terminal logs. |

## Source Basis

- [`apps/lab/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/README.md)
- [`apps/lab/NIMI_APP.md`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/NIMI_APP.md)
- [`apps/lab/package.json`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/package.json)
- [`apps/lab/src/lab/lab-ai-slots.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-slots.ts)
- [`apps/lab/src/lab/lab-ai-config-store.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-ai-config-store.ts)
- [`apps/lab/src/lab/lab-runtime.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-runtime.ts)
- [`apps/lab/src/lab/lab-non-success.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-non-success.ts)
- [`apps/lab/src/lab/lab-only/upscale.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/lab/lab-only/upscale.ts)
- [`apps/lab/src/studio-modules/studio-media/parameter-panel.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/lab/src/studio-modules/studio-media/parameter-panel.tsx)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/runtime/ai-provider.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/ai-provider.authority.yaml)

# Nimi Avatar

Avatar displays a Nimi companion as a floating Live2D or VRM character on the desktop. The conversation can stay open in Home or Zhiyu while Avatar animates the model, plays audio and synchronizes mouth movement.

[User guide](NIMI_APP.md) · [中文使用说明](NIMI_APP.zh.md)

## Choose a starting point

- For new assets, see [Live2D integration](../../docs/avatar/live2d-integration.md) or [VRM motion authoring](../../docs/avatar/vrm-motion-authoring.md).
- To debug a silent or missing character, check the [launch context](#launch-model--ownership) and the [renderer state](#carrier-validation--renderer-states).
- For changes to the renderer, see the [commands](#commands) and [module instructions](AGENTS.md). Backend configuration lives in `config/avatar-*.yaml`.

## Launch Model & Ownership

Open a companion in Home or Zhiyu and select Avatar. Desktop passes the current session's `agent_handle`, an optional `conversation_anchor_id`, the `avatar_instance_id` and the `launch_source`. Runtime and the SDK validate the session before launch. Invalid or missing context stops the launch without selecting another partner.

Avatar receives no raw tokens, `subject_user_id` or Realm base URLs. It relies on Nimi for account and session access. Realm maintains character identity and relationships, Runtime coordinates execution and conversations, and Cognition stores long-term memory. Avatar computes visible geometry, hit regions and window bounds.

If the connection breaks, Avatar stops interaction, voice and activity updates and removes the character from the stage. A rendering error leaves the companion's identity, conversations and memory intact.

## Architecture

Desktop creates an Electron `BrowserWindow` and supervises the renderer (React 19, Vite 8, Tailwind 4 and Zustand). Follow incoming activity from the public SDK and Kit through the presentation mapping into the `live2d` or `vrm` backend.

## Key Paths

```text
apps/avatar/
├── src/shell/renderer/
│   ├── app-shell/           # renderer-local state and composition
│   ├── carrier/             # backend-branch validation and carrier states
│   ├── companion-surface/   # floating companion UI controls
│   ├── degraded-surface/    # fail-closed degraded view
│   ├── embodiment-stage/    # viewport framing and stage composition
│   ├── live2d/              # Live2D backend
│   ├── sdk/                 # Runtime/SDK adapter
│   ├── semantic-projection/ # activity and event projection wiring
│   ├── voice-lipsync/       # audio playback and lipsync driving
│   └── vrm/                 # VRM backend and diagnostics
├── src-electron/            # preload sources for Desktop-supervised BrowserWindow
└── test/fixtures/vrm/       # VRM mock scenario JSON fixtures
```

## Commands

Run commands from the repository root. Choose one launch mode at a time. Replace the handle example with a current session value.

```bash
pnpm --filter @nimiplatform/avatar dev:renderer
pnpm dev:avatar
pnpm dev:avatar --cdp-port 19472
pnpm dev:avatar --agent-handle agent_ref_<current-session-handle>
pnpm --filter @nimiplatform/avatar typecheck
pnpm --filter @nimiplatform/avatar lint
pnpm --filter @nimiplatform/avatar test
pnpm --filter @nimiplatform/avatar build
pnpm --filter @nimiplatform/avatar run check:apps-avatar-isolation
pnpm smoke:avatar-live2d
```

`pnpm dev:avatar` launches the Desktop-owned Electron carrier with loopback CDP on port `9336` (`--cdp-port <port>` overrides it; `--no-cdp` disables it). Because both supervise a Desktop instance, `pnpm dev:avatar` and `pnpm dev:desktop` cannot run simultaneously.

## Developer & QA Verification

### Carrier Validation & Renderer States

`src/shell/renderer/carrier/backend-branch.ts` validates the backend kind (`live2d` or `vrm`) before initializing graphics pipelines and rejects unknown kinds or incomplete assets without placeholder fallbacks.

A Live2D package needs a valid `model3` definition and every referenced MOC3 file, texture and resource. Viewport adjustments may use configured `surfaceBounds`. A missing asset cannot be replaced by a screenshot or lower-detail mesh.

| State | What to check |
| --- | --- |
| `loading` | Check validation and loading of both the backend and character files. |
| `ready` | The backend is ready. Exercise the controls with a live App session, Runtime binding, driver and model. |
| `recovering` | The renderer is recovering from a transient fault without changing packages. |
| `unavailable` | Check file integrity and renderer errors. |

### Visual Acceptance Checklist

Use a real Desktop-supervised Avatar window to check movement, interaction and framing. A Vite preview is useful for layout work only.

1. Start matching Runtime and Nimi Home, sign in, and prepare a validated Live2D or VRM model with its capability profile.
2. Launch Avatar for the target Agent through a formal caller entry point so Desktop and Runtime revalidate launch intent and conversation anchor (`pnpm dev:avatar` alone does not pick a default Agent or prove readiness).
3. Verify the changed surface directly in the real window: visible model rendering (no blank canvas/placeholder), active session & controls, triggered activity/expression behavior on that specific model, affected window bounds/scale/click-through hit regions, and clear error/recovery handling.
4. Note that Live2D verification does not validate VRM, and `pnpm smoke:avatar-live2d` only validates imported Live2D file structure and asset references without launching a renderer or rendering pixels.

### VRM Fixtures & Diagnostics

- VRM scenario tests (`src/shell/renderer/vrm/vrm-mock-scenarios.test.tsx`) load JSON fixtures from `apps/avatar/test/fixtures/vrm/*.mock.json` covering listening, speaking, expressions, and render context recovery. Keep `scenario_id` aligned with the filename prefix before `.mock.json`.
- When debugging a VRM load or WebGL context-loss issue, inspect `getVrmDiagnosticsSnapshot()` (`src/shell/renderer/vrm/vrm-diagnostics.ts`), which returns `null` when detached or an object with the following fields.
  - `state` — Current VRM render state
  - `retryAttempted` — Whether context-loss recovery was attempted
  - `vrmLoaded` — Whether a VRM model is loaded (including while awaiting recovery)
  - `frameStats.framedWidth` / `frameStats.framedHeight` — Latest measured framing dimensions
  - `frameStats.visibleDrawableCount` — Always `null` (verify rendered output directly during visual acceptance)

## Upstream Contracts

- [Avatar embodiment surface](../../.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [Runtime participation and presentation](../../.nimi/spec/runtime/agent-participation.authority.yaml)
- [SDK client surface](../../.nimi/spec/sdks/client-core.authority.yaml)

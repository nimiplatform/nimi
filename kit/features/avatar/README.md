# Kit Feature: Avatar

Reusable agent avatar surfaces for Runtime-adjacent presentation records, voice playback cues, and surface-local interaction state.

## Public Surfaces

| Subpath | Responsibility |
| :--- | :--- |
| `@nimiplatform/kit/features/avatar` | Root feature entry |
| `@nimiplatform/kit/features/avatar/headless` | Normalized presentation and transient interaction contracts |
| `@nimiplatform/kit/features/avatar/ui` | Default avatar stage shell and Agent Center preview facade |
| `@nimiplatform/kit/features/avatar/runtime` | Avatar presentation records, playback cue envelopes, and estimator helpers (consumes typed projection data from Runtime/SDK) |
| `realm` | None |

## When To Use It

- **Shared stage shell**: Reuse a common avatar stage instead of building a chat-private or app-private agent renderer shell.
- **Contract normalization**: Normalize runtime-owned presentation profiles and app-owned interaction cues before passing them to renderer code.
- **Runtime-adjacent playback**: Bind first-party avatar presentation records and playback cues without pushing transient voice or session state into Runtime truth.

For a host-owned viewport, pass a `renderers` map to `AvatarStage`. Each callback receives an `AvatarStageRendererContext`. The default stage displays a poster or placeholder for a model. Use the Avatar App for an interactive desktop companion.

### Host Handoff Mechanics

The canonical Host handoff port handles launch, focus, and presence as native mechanics over a single opaque handle-and-anchor target, plus optional opaque references for committed-presentation, temporary-custody, and instance state.

It never determines product availability, nor does it carry truth for configuration, declaration, coverage, product availability, Runtime result/error, raw identity, renderer, backend, motion, lipsync, path, or storage.

## Before Building Locally

- **`avatar/ui`**: Check here before building a new avatar stage, idle shell, or reusable agent render container.
- **`avatar/ui` + `avatar/headless` (Agent Center previews)**: Check both before rendering Agent Center avatar previews. A configured Agent Center avatar is ready only when the Avatar renderer binds the exact committed asset, backend, and presentation revision, reports a typed backend terminal state, and returns an Avatar-controlled blob or same-origin render-surface URL.
- **`avatar/headless`**: Check here before introducing app-local presentation normalization, emotion cue mapping, or transient avatar interaction state contracts.
- **`avatar/runtime`**: Check here before rebuilding avatar presentation-record or playback-cue helpers in app code. Runtime event scheduling decisions belong in `@nimiplatform/sdk/runtime`.

## What Stays Outside

- Runtime canonical agent identity, canonical memory, and autonomy truth.
- Voice workflows, voice asset lifecycle, and standalone voice-library semantics.
- App-specific layout placement, permissions, and shell orchestration.
- Agent Center asset bytes, file adaptation, and preview rendering (Kit renders fail-closed when Avatar preview output is missing).
- Desktop-only thread/session meaning and app-local store ownership.

## Current Consumers

- `apps/avatar`: Owns the desktop window, concrete VRM and Live2D renderers, model binding and hit testing. Uses shared carrier, compatibility and audio helpers.
- `apps/zhiyu`: Companion app consuming avatar launch/presence handoff and companion emotion contracts.
- `apps/desktop`: Bundled avatar host handoff, agent preview projection, and voice playback capture/runtime helpers.

## Verification

```bash
pnpm --filter @nimiplatform/kit lint
pnpm check:nimi-kit
```

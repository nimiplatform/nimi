# Avatar stages and previews

Use `AvatarStage` to display a companion in an App. The default stage shows a poster or placeholder. For your own viewport, supply a `renderers` map. Each callback receives an `AvatarStageRendererContext`. For an interactive floating companion, launch the [Avatar desktop App](https://github.com/nimiplatform/nimi/tree/main/apps/avatar).

## Public Surfaces

| Subpath | Responsibility |
| :--- | :--- |
| `@nimiplatform/kit/features/avatar` | Root feature entry |
| `@nimiplatform/kit/features/avatar/headless` | Normalized presentation and transient interaction contracts |
| `@nimiplatform/kit/features/avatar/ui` | Default avatar stage shell and Agent Center preview facade |
| `@nimiplatform/kit/features/avatar/runtime` | Avatar presentation records, playback cue envelopes, and estimator helpers (consumes typed projection data from Runtime/SDK) |
| `@nimiplatform/kit/features/avatar/visual-presentation` | `joinAvatarPresentation` connects an authorized video element to a live session with an `artc` grant. Install the optional `aliyun-rtc-sdk` peer for this path. |

## Connect a stage to a companion

1. Normalize the presentation profile and temporary interaction cues through `avatar/headless`. Keep the App's layout, placement and store bindings in the App.
2. Use `avatar/runtime` for typed presentation records and playback cues. The SDK schedules Runtime events. Temporary playback state belongs in the renderer.
3. For Agent Center, wait for Avatar to bind the committed asset, backend and presentation revision. Require a typed backend result and an Avatar-controlled blob or same-origin preview URL. If that output is missing, show an unavailable preview.

## Hand off to Desktop

The host launches or focuses a window and checks presence using an opaque handle and conversation anchor. Optional references identify committed presentation, temporary custody and instance state. Never pass file paths, account identity or credentials through the handoff.

Launching a window alone cannot confirm model availability or successful rendering. Runtime manages identity, memory and autonomy. The host and Avatar handle asset bytes, rendering, motion and lip sync. Voice workflows and library actions remain separate.

## Current Consumers

- `apps/avatar`: Owns the desktop window, concrete VRM and Live2D renderers, model binding and hit testing. Uses shared carrier, compatibility and audio helpers.
- `apps/zhiyu`: Companion app consuming avatar launch/presence handoff and companion emotion contracts.
- `apps/desktop`: Bundled avatar host handoff, agent preview projection, and voice playback capture/runtime helpers.

## Verification

```bash
pnpm --filter @nimiplatform/kit lint
pnpm check:nimi-kit
```

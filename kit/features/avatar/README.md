# Avatar stages and desktop display

Use `AvatarStage` to display a companion in an App. The default stage shows a poster or placeholder. For your own viewport, supply a `renderers` map. Each callback receives an `AvatarStageRendererContext`. For a floating companion, use the [desktop display contract](https://docs.nimi.ai/avatar/) with an independently installed receiver.

## Public Surfaces

| Subpath | Responsibility |
| :--- | :--- |
| `@nimiplatform/kit/features/avatar` | Root feature entry |
| `@nimiplatform/kit/features/avatar/headless` | Normalized presentation and transient interaction contracts |
| `@nimiplatform/kit/features/avatar/ui` | Avatar stage with optional App-provided renderers |
| `@nimiplatform/kit/features/avatar/runtime` | Avatar presentation records, playback cue envelopes, and estimator helpers (consumes typed projection data from Runtime/SDK) |
| `@nimiplatform/kit/features/avatar/visual-presentation` | `joinAvatarPresentation` connects an authorized video element to a live session with an `artc` grant. Install the optional `aliyun-rtc-sdk` peer for this path. |

## Connect a stage to a companion

1. Normalize the presentation profile and temporary interaction cues through `avatar/headless`. Keep the App's layout, placement and store bindings in the App.
2. Use `avatar/runtime` for typed presentation records and playback cues. The SDK schedules Runtime events. Temporary playback state belongs in the renderer.
3. Only report a visible display after the selected receiver confirms the requested partner and work revision.

## Display access

When a person picks a companion inside a running display App, call
`requestDesktopDisplay(client.embodiment, { agentHandle, here: true }, confirm)`.
Runtime targets this App's current session. Show the selected partner, receiver, materials and any replacement before accepting.
This leaves the person's defaults alone. Keep receiving through the same authorized session.

Use `recallDesktopDisplay` with the current receiver to bring its window back.
When an active poll returns `recall: true`, reveal that window and report `visible`, `muted`, or `hidden` according to what actually happened. Keep the existing display, media and draft.

Use a protected App session for each receiver. The Runtime-bound display grant covers only the requested partner and selected work. Check activation and playback eligibility before using permitted automatic audio. Release the display on shutdown. A display grant alone does not permit conversation access, configuration changes or unrelated material reads.

The requesting surface can observe `visible-awaiting-release` when a window has appeared but an earlier receiver has yet to confirm that its media stopped. Explain the pause in automatic speech. A later release allows eligible future replies only. Expiry of a display lease alone never confirms a device stop. A receiver should stop its media before acknowledging `release` for the original display ID.

## Verification

```bash
pnpm --filter @nimiplatform/kit lint
pnpm check:nimi-kit
```

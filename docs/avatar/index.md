<!-- nimi-docs: {"authority":["definition.nimi.avatar.embodiment.product-boundary","rule.nimi.avatar.embodiment.r002"],"sources":["kit/features/avatar/src/host-handoff-port.ts","apps/avatar/src/shell/renderer/app-shell/composition-state.ts","apps/avatar/src/shell/renderer/semantic-projection/event-dispatch.ts"]} -->

# Show a companion on your desktop

Open **Avatar** for the active companion in Nimi Home. Its floating window shows the companion as a Live2D or VRM character. When you play a supported voice reply, Avatar uses the audio and timing from that reply to move the character’s mouth.

Avatar (`nimi.avatar`) comes with the desktop installer. It draws and animates the character on your computer. Runtime keeps the conversation and sends updates through a protected app session. Changing the appearance leaves the conversation intact.

**Making a model?** Start with [Live2D assets and parameters](/avatar/live2d-integration) or [VRM bones and motion](/avatar/vrm-motion-authoring).

## Host-Agnostic Embodiment Pipeline

```text
Runtime (LocalAgent Brain & Conversation)
  ├─ Embodiment updates (activity_requested, emotion_changed)
  └─ Final voice artifact (read via conversation.readArtifact)
                    │
                    v  [Protected App Session]
Avatar Neutral Layer (apps/avatar)
  ├─ Session & launch validation (CompositionState)
  ├─ Semantic activity / expression mapping & local smoothing
  └─ Audio playback & lipsync analysis (local weights only)
                    │
         +----------+----------+
         v                     v
   Live2D Branch          VRM 3D Branch
  (Cubism WebGL)       (Three.js / three-vrm)
```

Avatar keeps all Runtime inputs in an engine-neutral layer before dispatching to the active graphics branch:

- **Closed backend union**: Only `live2d` and `vrm` are supported (`nimi2d` is retired and fails closed). A single Avatar-owned factory validates the model manifest and instantiates the matching branch. Model packages cannot inject custom renderers or creator JavaScript handlers.
- **Shared branch contract**: Every branch exposes `kind` (`'live2d' | 'vrm'`), `nominalBounds` (logical viewport and normalized body center), semantic update handlers (activities, emotions, resets), the rendering `surface`, `metadata()`, and `shutdown()`.
- **Local final-voice playback**: Avatar reads the canonical Conversation's final voice `artifactId` through its own protected session and drives local playback and mouth-opening analysis. High-frequency mouth weights and WebGL draw details stay strictly inside Avatar's local renderer.

## Local Observation Events

Avatar's internal driver consumes Runtime embodiment signals (`runtime.agent.presentation.activity_requested`, `runtime.agent.state.emotion_changed`) and emits local observation events for rendering and interaction feedback (these are internal observations, not a cross-App command API):

| Event Name | Meaning |
| --- | --- |
| `avatar.before.activity.start` | Pre-mapping check that the active cancellation policy may block |
| `avatar.activity.start` | Emitted when the current activity mapping is applied |
| `avatar.activity.end` | Emitted when that mapping settles (may follow `start` back-to-back; does not track physical clip completion) |
| `avatar.activity.cancel` | Emitted when an activity is blocked before execution |
| `avatar.expression.change` | Emitted when the local expression mapping changes |
| `avatar.user.click` | Emitted on local pointer input within a validated hit region |
| `avatar.speak.interrupt` | Emitted when active local voice playback or lipsync is interrupted |

Local voice playback runs on Avatar's internal state bus (using local `avatar.conversation.voice.audio_chunk` payloads on the artifact read path) and does not emit `avatar.speak.start` or `avatar.speak.end`.

## Instance Launch and `CompositionState` Lifecycle

### Launch Handoff

When Desktop Home or another surface launches or focuses Avatar, it submits an `AvatarHostHandoffRequest` through the Avatar Host port carrying targeting fields: `agentHandle`, `conversationAnchorId`, `avatarInstanceId`, `launchSource`, `switchIntentRef`, `committedPresentationRef`, and `temporaryCustodyRef` (`null` where unused).

Every handoff field is treated as an untrusted targeting hint until revalidated. Because `agentHandle` is session-scoped to the caller, Avatar never reuses the handed-off handle as operational authority: it verifies its own credential-free protected App session and resolves its own session-scoped `agentHandle` from Runtime against `conversationAnchorId`. Switching an active Avatar instance to a different Agent requires user confirmation and resubmission of the one-time `switchIntentRef`.

### Readiness Diagnostics (`CompositionState`)

Avatar selects its visible view from session, driver, model, and launch prerequisites:

| `CompositionState` | Meaning | Product Interaction |
| --- | --- | --- |
| `loading` | Shell or Runtime preparation is incomplete | Unavailable |
| `ready` | Session, driver, and model prerequisites pass (interaction also requires a ready backend presentation) | Available when backend ready |
| `fixture_not_verified` | Development preview model renders visually, explicitly marked as non-product output | Unavailable |
| `degraded_reauth_required` | Protected App session needs authentication or renewal | Unavailable |
| `degraded_cloud_offline` | Required Realm transport is unavailable | Unavailable |
| `degraded_runtime_unavailable` | Runtime binding, driver, or model prerequisite is unavailable | Unavailable |
| `degraded_launch_context_invalid` | Renderer launch context failed schema validation | Unavailable |
| `error_bootstrap_fatal` | Unclassified bootstrap failure | Unavailable |

If Runtime drops while Avatar is running, the model stage and Companion surface unmount until a fresh session and binding succeed.

## Model Authoring Guides

- [Live2D Integration & Adapter Manifest](/avatar/live2d-integration) — Cubism package ingestion, compatibility tiers, adapter manifest v1, and all 11 diagnostic codes.
- [VRM Model Capabilities & Motion Authoring](/avatar/vrm-motion-authoring) — VRM capability profiles, deterministic generated-motion routes, mapping sidecars, and `.vrma` interchange.

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`kit/features/avatar/src/host-handoff-port.ts`](https://github.com/nimiplatform/nimi/blob/main/kit/features/avatar/src/host-handoff-port.ts)
- [`kit/features/avatar/src/avatar-model-manifest.ts`](https://github.com/nimiplatform/nimi/blob/main/kit/features/avatar/src/avatar-model-manifest.ts)
- [`apps/avatar/src/shell/renderer/app-shell/composition-state.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/app-shell/composition-state.ts)
- [`apps/avatar/src/shell/renderer/semantic-projection/event-dispatch.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/semantic-projection/event-dispatch.ts)
- [`apps/avatar/src/shell/renderer/sdk/SdkDriver.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/sdk/SdkDriver.ts)

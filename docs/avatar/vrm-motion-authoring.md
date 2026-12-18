<!-- nimi-docs: {"authority":["definition.nimi.runtime.agent-participation.presentation-profile-plane","rule.nimi.runtime.agent-participation.r195"],"sources":["proto/runtime/v1/agent_presentation.proto","runtime/internal/services/runtimeagent/presentation_asset_store.go"]} -->

# Pair a VRM body with a listening motion

Keep your editable project and original model. Deliver a VRM 1.0 body and a [VRM Animation](https://github.com/vrm-c/vrm-specification/blob/master/specification/VRMC_vrm_animation-1.0/README.md) file. Only share materials you are allowed to distribute. When the recipient already holds the matching body, the animation can travel separately.

## Prepare the files

Use GLB with embedded data for both files. Name the body `.vrm` and the animation `.vrma`, with media type `model/gltf-binary`. The first listening motion uses LINEAR interpolation and stores its binding under the animation’s glTF `asset.extras`.

| Field | Value |
| --- | --- |
| `bodySha256` | Lowercase SHA-256 of the exact VRM file, 64 hexadecimal characters |
| `trigger` | `listening` |
| `end` | `return` |

Animate the blink expression through its node’s X translation. Use local rotations for the spine and head, and the LookAt node for gaze. Return the affected controls to rest at the end. If the source uses STEP, preserve it in a capable tool or review a deliberate conversion before delivery.

## Check the receiver

1. Verify the body’s actual eye, spine and expression bindings. Look for smile overrides that weaken blinks and speech.
2. Play both versions on the same body. Compare the selected blink’s closed interval, the other blink, and the final gaze in world space. A smaller lean can require head or eye compensation.
3. Trigger listening in the receiving app and interrupt it. Confirm the renderer releases the temporary pose. A preview alone does not exercise this trigger.
4. Select the complete work for the partner. Changing only the motion still changes the work revision. Restoring the previous work requires its dependencies and preserves independent voice and background settings.

## Source Basis

- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`proto/runtime/v1/agent_presentation.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/agent_presentation.proto)
- [`runtime/internal/services/runtimeagent/presentation_asset_store.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/runtimeagent/presentation_asset_store.go)

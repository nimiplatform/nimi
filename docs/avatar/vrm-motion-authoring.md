<!-- nimi-docs: {"authority":["definition.nimi.avatar.embodiment.product-boundary","rule.nimi.avatar.embodiment.r002"],"sources":["apps/avatar/src/shell/renderer/vrm/vrm-capability-profile.ts","apps/avatar/src/shell/renderer/vrm/vrm-mapping-sidecar.ts","apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts"]} -->

# Map a VRM character’s movements

If a character can turn its head but cannot follow a gaze target, check the model’s bones, expression presets and joint limits first. The VRM capability profile records what the model supports. A sidecar maps those capabilities to Avatar, and the generated-motion provider produces a repeatable movement for an admitted route.

Avatar checks the profile against the model fingerprint and rejects unsupported poses. For Cubism assets, use the [Live2D guide](/avatar/live2d-integration).

## VRM Capability Profile

When Avatar loads a VRM model, `createVrmCapabilityProfile` derives a typed capability profile directly from the model's actual rig:

- **Identity**: `profile_id` (auto-derived as `vrm-avatar-capability-profile-v1`), `backend_kind` (`vrm`), and `model_fingerprint`.
- **Generated motion declarations**: `generated_motion` lists disjoint `supported` and `unsupported` routes alongside joint safety limits.
- **VRM anatomy & rigs**: Inspects the 15 tracked humanoid bones (`hips`, `spine`, `chest`, `neck`, `head`, `leftUpperArm`, `leftLowerArm`, `leftHand`, `rightUpperArm`, `rightLowerArm`, `rightHand`, `leftUpperLeg`, `leftLowerLeg`, `rightUpperLeg`, `rightLowerLeg`), expression presets, LookAt gaze targets, and joint rotation limits. (By contrast, Live2D models declare motion groups, expression IDs, and parameter IDs through the [Live2D Adapter Manifest](/avatar/live2d-integration) rather than VRM sidecars.)

Declare only what the model actually contains. A missing profile, fingerprint mismatch, or unsupported target fails closed rather than distorting geometry.

## Deterministic Generated-Motion Routes

When Runtime sends an admitted semantic activity (such as `agree`), Avatar maps it to a built-in VRM backend route:

| Route ID | Role | Required Humanoid Bones |
| --- | --- | --- |
| `idle_subtle` | Subtle resting posture and idle motion | `spine`, `head` |
| `listen_lean` | Attentive leaning posture while listening | `spine`, `head` |
| `nod_yes` | Affirmative head nod | `head`, `neck` |
| `shake_no` | Negative head shake | `head`, `neck` |
| `greet_wave` | Greeting wave gesture | `spine`, `rightUpperArm`, `rightLowerArm`, `rightHand` |

These IDs are Avatar backend routes, not public Runtime activity names. Given `(model, route, intensity, loop)`, the VRM generated-motion provider returns either a generated animation clip or a `fail_closed` result with a structured `reasonCode`. It never silently substitutes `idle_subtle` when a requested route is unsupported or unsafe.

## VRM Mapping Sidecar Schema

A mapping sidecar binds one admitted VRM route to validated model targets. The VRM sidecar parser accepts a **closed set of top-level fields**—any unknown key (including `route` or `fallback`) is rejected:

| Field | Contract |
| --- | --- |
| `sidecar_id` | Non-empty unique mapping identifier |
| `route_id` | Admitted VRM route ID from the catalog above |
| `backend_kind` | Must equal `vrm` |
| `profile_id` | Must match the runtime-derived VRM capability profile (`vrm-avatar-capability-profile-v1`) |
| `confidence` | Number in `[0, 1]`; must be `>= threshold` for admission |
| `threshold` | Number in `[0.82, 1]`; may raise, but never lower, the `0.82` confidence floor |
| `manual_confirmation` | `unconfirmed`, `confirmed`, or `rejected` |
| `source_kind` | `deterministic_manifest`, `static_name_match`, `llm_semantic_match`, or `human_review` |
| `target_fields` | Non-empty list of `{ target_kind, name, role? }` entries |

Key admission rules:

- **Admitted VRM `target_kind` values**: VRM evaluation only admits `humanoid_bone`, `expression_preset`, and `lookat` matching the loaded VRM capability profile. Although the shared sidecar schema parser accepts `motion_group` and `parameter_id` tokens, VRM evaluation rejects them with `mapping_target_unsupported_for_vrm`.
- **Forbidden procedural fields**: The parser recursively rejects `keyframes`, `rotations`, `curves`, `easing`, `duration`, `apml_tag`, and `apmlTag` anywhere in the sidecar document.
- **Manual confirmation for LLM mappings**: Any entry with `source_kind: llm_semantic_match` requires `manual_confirmation: confirmed` before admission.
- **No ranking or fallback**: `confidence` gates admission against `threshold` rather than ranking duplicate route entries; provide one unambiguous mapping per route.

### Structural Sidecar Example

```yaml
sidecar_id: demo-nod
route_id: nod_yes
backend_kind: vrm
profile_id: vrm-avatar-capability-profile-v1
confidence: 0.95
threshold: 0.9
manual_confirmation: confirmed
source_kind: human_review
target_fields:
  - target_kind: humanoid_bone
    name: neck
```

Schema parsing alone does not mark a route ready; full support evaluation also verifies `profile_id`, `backend_kind`, `route_id`, confirmation status, and target bone/expression facts on the loaded VRM model.

## `.vrma` Interchange Animations

`.vrma` files are supported for animation authoring, asset interchange, and offline inspection through `@pixiv/three-vrm-animation` (`VRMAnimationLoaderPlugin` registered on the shared GLTF loader).

In live Avatar execution, idle and companion routes come from the deterministic generated-motion provider—Avatar does not scan a model's `motions/` folder or auto-load an `idle_subtle.vrma` file to replace product idle motion.

## Verifying Model Changes

1. Match `model_fingerprint`, `backend_kind`, and `profile_id` between the model and its capability profile.
2. Verify every claimed route against the catalog and validate any sidecar against the closed schema.
3. Launch Avatar locally (see [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md) for contributor launch, smoke tests, and VRM diagnostics) and verify the live presentation and failure diagnostics.

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/vrm/vrm-capability-profile.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-capability-profile.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-mapping-sidecar.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-mapping-sidecar.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-loader.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-loader.ts)
- [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md)

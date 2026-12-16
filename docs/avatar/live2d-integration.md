<!-- nimi-docs: {"authority":["definition.nimi.avatar.embodiment.product-boundary","rule.nimi.avatar.embodiment.r002"],"sources":["apps/avatar/src/shell/renderer/live2d/live2d-compatibility.ts"]} -->

# Prepare a Live2D model for Avatar

Start with a Cubism `*.model3.json` and the model files it references. An image archive alone cannot drive a Live2D character. Use an adapter manifest to map the model’s own parameter IDs, expressions, motions and hit areas to Avatar interactions. The mapping leaves the original artwork intact.

Avatar uses the Cubism SDK for Web (`kind: 'live2d'`). Check the compatibility tier below before relying on a motion or expression in an app.

## SDK and Renderer Boundaries

| Concern | Implementation Component |
| --- | --- |
| Underlying SDK | Official Cubism SDK for Web |
| Canvas Renderer | WebGL Canvas managed inside `apps/avatar` |
| Model Entrypoint | `*.model3.json` plus declared motions, expressions, physics, poses, textures, and hit areas |
| Frame Update Cycle | Cubism `model.update()` coordinated with Avatar frame scheduling |
| Audio Lipsync Bridge | `wLipSync` driving `ParamMouthOpenY` (and optional `ParamMouthForm`) |
| Package Metadata | Verified Live2D Adapter Manifest v1 and compatibility report |

Only the Live2D branch exposes low-level parameter writes internally after strict `kind === 'live2d'` narrowing. Creator scripts cannot access Cubism internal classes or attach custom runtime JS.

## Asset Ingestion Pipeline

Avatar processes every Live2D package in four deterministic steps:

1. **Resolution**: Locate and verify local asset paths through the isolated Avatar package resolver.
2. **Resource loading**: Parse `*.model3.json` and load referenced Moc bytecode, textures, motions, expressions, physics, and pose files.
3. **Compatibility evaluation**: Validate the adapter manifest schema, license metadata, and every declared semantic target against loaded model resources.
4. **Window bounds calculation**: Compute nominal bounds and mesh extents so the transparent desktop window frames the character cleanly.

## Compatibility Tiers

| Tier | Meaning |
| --- | --- |
| `unsupported` | Validation failed—any diagnostic error forces the computed tier to `unsupported` |
| `render_only` | Model renders visually (default when no adapter manifest is supplied, or when requested) without verified companion motion mappings |
| `semantic_basic` | Baseline companion: `idle`, `neutral`, `greet`, `listening`, and `thinking` all map to verified Cubism motion groups |
| `companion_complete` | Full 20-activity companion set verified (`happy`, `sad`, `shy`, `angry`, `surprised`, `confused`, `excited`, `worried`, `embarrassed`, `neutral`, `greet`, `farewell`, `agree`, `disagree`, `listening`, `thinking`, `idle`, `celebrating`, `sleeping`, `focused`) |

Avatar grants the requested tier only when zero compatibility diagnostics are emitted.

## Adapter Manifest Authoring (`schema_version: 1`)

Embed the manifest inside the model package at:

```text
<model-package>/runtime/nimi/live2d-adapter.json
```

Alternatively, supply an external sidecar adapter; embedded and sidecar adapters are never merged.

### Key Field Reference

| Field | Required / Purpose |
| --- | --- |
| `manifest_kind` | Must equal `"nimi.avatar.live2d.adapter"` |
| `schema_version` | Must equal `1` |
| `adapter_id` | Stable unique identifier for the adapter |
| `target_model` | `{ model_id, model3, expected_runtime_digest? }` (`model3` is a relative path or `"auto"`) |
| `license` | `{ redistribution: "allowed" \| "forbidden" \| "unknown", evidence, fixture_use: "committable" \| "operator_local_only" \| "not_allowed" }` (use `"operator_local_only"` for third-party or personal models that cannot be redistributed in a public repository) |
| `compatibility.requested_tier` | `"render_only" \| "semantic_basic" \| "companion_complete"` |
| `semantics.motions` | `idle: { group }`, optional `activities` (`group`, `weak_group`, `strong_group`, `disposition`), and `missing_activity` (`"diagnostic_no_success" \| "idle_degraded_with_diagnostic"`) |
| `semantics.expressions` | Optional `map` (semantic name -> Cubism expression ID) and `disposition` |
| `semantics.poses` | Optional `map` and `disposition` (`status: "supported" \| "unsupported" \| "not_applicable"`, plus `reason` whenever `status !== "supported"`) |
| `semantics.lipsync` | Optional `mouth_open_y_parameter`, optional `paramMouthForm` (`"supported" \| "absent"`), and `disposition` |
| `semantics.physics` | `mode: "model_physics" \| "absent" \| "unsupported"` and `disposition` |
| `semantics.hit_regions` | Optional `map` (`head`, `face`, `body`, `accessory` -> string arrays), `fallback: "alpha_mask_only" \| "fail_closed"`, and `disposition` |

Mark unsupported or missing features explicitly with `status: "unsupported"` or `"not_applicable"` and a non-empty `reason`—unknown keys anywhere in the manifest fail schema validation.

### Minimum Adapter Example

```json
{
  "manifest_kind": "nimi.avatar.live2d.adapter",
  "schema_version": 1,
  "adapter_id": "ren-live2d-adapter",
  "target_model": {
    "model_id": "ren",
    "model3": "ren.model3.json"
  },
  "license": {
    "redistribution": "allowed",
    "evidence": "Model owner reviewed redistribution rights.",
    "fixture_use": "committable"
  },
  "compatibility": {
    "requested_tier": "semantic_basic"
  },
  "semantics": {
    "motions": {
      "idle": { "group": "Idle" },
      "activities": {
        "neutral": { "group": "RenNeutral" },
        "greet": { "group": "RenGreet" },
        "listening": { "group": "RenListening" },
        "thinking": { "group": "RenThinking" }
      },
      "missing_activity": "diagnostic_no_success"
    },
    "expressions": {
      "map": { "happy": "smile" },
      "disposition": { "status": "supported" }
    },
    "poses": {
      "map": {},
      "disposition": {
        "status": "not_applicable",
        "reason": "Model has no pose3 file."
      }
    },
    "lipsync": {
      "mouth_open_y_parameter": "ParamMouthOpenY",
      "disposition": { "status": "supported" }
    },
    "physics": {
      "mode": "model_physics",
      "disposition": { "status": "supported" }
    },
    "hit_regions": {
      "map": {
        "head": ["head"],
        "body": ["body"]
      },
      "fallback": "alpha_mask_only",
      "disposition": { "status": "supported" }
    }
  }
}
```

## Authoring Checklist

- [ ] Exactly one `*.model3.json` file exists at the model root.
- [ ] `target_model.model_id` matches the resolved model ID exactly.
- [ ] `FileReferences.Moc` and all referenced textures exist on disk.
- [ ] A valid `idle` motion group is configured.
- [ ] For `semantic_basic`, `neutral`, `greet`, `listening`, and `thinking` map to valid motion groups (and all 20 activities for `companion_complete`).
- [ ] Every mapped expression ID exists in `FileReferences.Expressions`.
- [ ] When lipsync is `supported`, `mouth_open_y_parameter` is declared in `model3.json` `Groups`.
- [ ] Hit region aliases match declared `HitAreas`, or `fallback` is configured appropriately.
- [ ] `committable` fixtures have `license.redistribution: "allowed"`.

## Verifying Model Changes

1. Place your manifest at `<model-package>/runtime/nimi/live2d-adapter.json` (or pass a sidecar path) and verify every checklist item above.
2. Launch Avatar locally and inspect the computed compatibility tier and any emitted diagnostic codes (see [`apps/avatar/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/README.md) for local launch and Live2D verification commands).

## Diagnostic Codes (All 11 Codes)

Any emitted diagnostic downgrades the evaluated report to `tier: 'unsupported'` so partial failures are never silently masked:

| Diagnostic Code | Trigger Condition & Fix |
| --- | --- |
| `AVATAR_LIVE2D_COMPAT_MANIFEST_MISSING` | An adapter manifest is required for the requested verification path but no manifest was found; provide `<model-package>/runtime/nimi/live2d-adapter.json` or a sidecar. |
| `AVATAR_LIVE2D_COMPAT_MANIFEST_INVALID` | Adapter JSON failed strict schema parsing (bad JSON, wrong `manifest_kind`/`schema_version`, missing required fields, unknown keys, or non-`supported` disposition lacking `reason`). |
| `AVATAR_LIVE2D_COMPAT_MODEL_ID_MISMATCH` | `target_model.model_id` does not equal the loaded model's `modelId`. |
| `AVATAR_LIVE2D_COMPAT_LICENSE_UNVERIFIED` | `license.fixture_use` is `"committable"` while `license.redistribution` is not `"allowed"`. |
| `AVATAR_LIVE2D_COMPAT_MOTION_MISSING` | `semantics.motions.idle.group` or an activity's `group` / `weak_group` / `strong_group` does not exist in the model's motion groups. |
| `AVATAR_LIVE2D_COMPAT_EXPRESSION_MISSING` | An entry in `semantics.expressions.map` points to an expression ID absent from loaded model expressions. |
| `AVATAR_LIVE2D_COMPAT_POSE_UNAVAILABLE` | Pose mappings or `poses.disposition.status: "supported"` are declared, but `pose3.json` (`posePath`) is absent. |
| `AVATAR_LIVE2D_COMPAT_LIPSYNC_PARAMETER_MISSING` | `lipsync.disposition.status` is `"supported"`, but `mouth_open_y_parameter` is missing or not declared in `model3.json` parameter `Groups`. |
| `AVATAR_LIVE2D_COMPAT_PHYSICS_UNAVAILABLE` | `physics.mode` is `"model_physics"` or `physics.disposition.status` is `"supported"`, but `physics3.json` (`physicsPath`) is absent. |
| `AVATAR_LIVE2D_COMPAT_HIT_REGION_MISSING` | `hit_regions.disposition.status` is `"supported"`, and none of the aliases for a mapped semantic region (`head`, `face`, `body`, `accessory`) match any `HitAreas` `Id` or `Name`. |
| `AVATAR_LIVE2D_COMPAT_UNSUPPORTED_SEMANTIC` | The manifest requests `semantic_basic` or `companion_complete`, but omits required `semantics.motions.activities.<id>.group` mappings for that tier. |

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/live2d/live2d-compatibility.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/live2d/live2d-compatibility.ts)

# VRMA Interchange Animations

`.vrma` files support animation authoring, asset interchange, and offline inspection. In the current Avatar product runtime, live activity and idle motions are driven by the generated-motion runtime; the app does not ship a private `.vrma` preset registry and does not scan a model's `motions` directory to automatically replace idle motions.

## Authoring and Interchange

Prepare an animation clip tailored to the target VRM humanoid skeleton and export it in a VRM Animation format supported by `@pixiv/three-vrm-animation` (`VRMAnimationLoaderPlugin`, registered on the shared GLTF loader). Verify bone mappings, facial expressions, loop boundaries, and retargeting results in your authoring or inspection tool. Follow the exporter's documentation for tool-specific settings.

Simply placing an `idle_subtle.vrma` file into a model directory will not change product idle behavior. Product route support is determined by the generated-motion catalog, model capability profiles, and safety constraints—not the mere presence of animation files.

## Current Product Motion

To test or verify product routes such as `nod_yes`, `greet_wave`, or `idle_subtle`, follow the current [Generated Motion and Sidecar](/avatar/generated-motion-provider) pipeline and verify the results in the real Avatar window.

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-loader.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-loader.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-backend.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-backend.tsx)
- [`apps/avatar/src/shell/renderer/vrm/vrm-projection-adapter.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-projection-adapter.ts)

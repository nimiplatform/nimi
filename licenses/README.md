# License layout

Nimi-authored material uses the following component defaults:

- `runtime/`, `nimi-cognition/`, `sdks/typescript/`, `proto/`, `app-tools/`, `npm-packages/`, `examples/`: Apache-2.0
- `apps/`, `kit/`, `packages/app-shell/`, `packages/home-shell-ui/`, `packages/storefront-ui/`: MIT
- `app-tools/templates/default-starter/`: MIT (overrides the `app-tools/` default)
- `PHILOSOPHY*.md`, `VISION*.md`, `assets/readme/`, `.nimi/spec/`: CC BY 4.0

Published package roots carry a local `LICENSE`; the repository root [LICENSE](../LICENSE)
records the component map and third-party exceptions. These defaults do not
replace third-party file notices, dependency licenses or model-weight terms.

The [LocateAnything loader notice](../runtime/internal/engine/assets/locateanything_loader/NOTICE.md)
distinguishes its fixed GitHub code release, Hugging Face source provenance,
retained file notices and separately acquired model weights. Runtime also
retains Spotify Basic Pitch's license and NOTICE under `runtime/licenses/basic-pitch/`
and Deezer Spleeter's MIT license under `runtime/internal/engine/assets/`. Distribution notices must reflect the
actual embedded and linked third-party material, not only the package-root license.

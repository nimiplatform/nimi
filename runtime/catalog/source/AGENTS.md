# AGENTS.md

## Scope
- Applies to `runtime/catalog/source/**`, the reviewed authoring surface for `cloud/*.yaml` (schema v4 Cloud providers) and `local/*.yaml` (pure Local download offers).

## Hard Boundaries
- Repo-wide product authority remains under `.nimi/spec/**`.
- Connector/model semantics align with `.nimi/spec/runtime/{ai-provider,model-catalog}.authority.yaml`; source YAML and generated snapshots (`runtime/catalog/cloud/*.yaml`, `runtime/catalog/local/offers.yaml`) are projections, not parallel truth.
- Prefer official provider documentation; browser, aggregate listing, and live-probe output are support inputs only and never auto-promote into source.
- Never author retired schema v3 dead fields (`inventory_mode`, `dynamic_inventory`, `selection_profiles`, `provider_extensions`, `image_request_options`, `transcription`, dead `voice_request_options` subfields) or execution-coupled `loadout_recipes` inside `source/local/*.yaml`.
- Keep `context_window_tokens` optional/omitted when unverified (never fabricate defaults), and keep `pricing`/`source_ref` optional non-blocking review metadata.
- A single specified model-row update reads and changes only that row and its cited source; do not review other rows or defaults.
- Keep stable and dated rows distinct; label preview, legacy, deployment-scoped, and user-scoped rows without flattening provider families.

## Retrieval Defaults
- For one row, read its source file, exact row, cited official provider page, and generator diagnostics only if validation fails.
- Skip unrelated providers, aggregate inventories, and generated snapshots.

## Verification Commands
- Generate projections with `pnpm generate:runtime-catalog` and `pnpm generate:runtime-provider-registry`.
- Run `pnpm check:runtime-catalog-drift` and `pnpm check:runtime-provider-endpoint-ssot`; inspect the diff to confirm only the authorized source row and its generated projection changed.
- Add authority validation only when provider semantics or canonical ownership changed.

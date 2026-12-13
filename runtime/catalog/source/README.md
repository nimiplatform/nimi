# Catalog Source

## 1. Purpose

Choose the source file by what a person will do in Nimi Home. Edit a cloud provider if they connect an account. Edit a local offer if they download model files. Regenerate the matching snapshots after editing the source.

- Cloud sources: `runtime/catalog/source/cloud/<provider>.yaml` -> generated snapshot `runtime/catalog/cloud/<provider>.yaml`
- Local sources: `runtime/catalog/source/local/*.yaml` -> generated snapshot `runtime/catalog/local/offers.yaml`

`runtime/catalog/embedded.go` independently embeds `cloud/*.yaml` (`CloudProvidersFS`) and `local/offers.yaml` (`LocalOffersFS`).

`config/runtime-provider-catalog.yaml`, `config/runtime-provider-capabilities.yaml`, and `runtime/internal/providerregistry/generated.go` are generated mirrors of source-provider runtime metadata.

## 2. Schema Version 4

- `schema_version: 4` is required across Cloud and Local sources.
- Cloud sources cover all supported Cloud providers, including first-class `openai_compatible.yaml` and `nimillm.yaml` (`models: []` permitted for open providers).
- Cloud `runtime` declares endpoint policy, `auth`, `connector_features`, `discovery`, admitted L2 `dialects`, and optional `dialect_quirks`.
- Cloud `models` carry only consumer-backed fields (`model_id`, optional `api_model_id`, `model_type`, `updated_at`, `capabilities`, `features`, `wire_dialect_overrides`, optional `context_window_tokens`, optional `embedding_dimension`, voice refs, compact 1:1 `profile`, UI-only `silent_ignore_fields`) plus optional audit-only `pricing` and `source_ref`.
- Retired fields (`inventory_mode`, `dynamic_inventory`, `selection_profiles`, `provider_extensions`, `image_request_options`, `transcription`, dead `voice_request_options` subfields, and `loadout_recipes`) are prohibited.
- Local sources (`runtime/catalog/source/local/*.yaml`) hold pure download offers (`install`, `variants`, per-file SHA-256 hashes, host `fitness`) and non-binding per-slot download recommendations (`slot_recommendations`) with zero execution contracts (`loadout_recipes` live exclusively in `runtime/internal/capabilitydriver`).

## 3. Choosing Cloud models

Select current models that cover the capabilities Nimi exposes. Keep a distinct
low-cost option when it serves a different workload. A catalog entry describes
how Nimi maps official API documentation to a supported protocol. It makes no
claim that a particular account can use the model or that a paid request has
succeeded.

Use the [curation guide](provider-browser-curator-prompt.md) and
[review format](provider-update-report-standard.md) to compare release notes,
retirement dates, exact model IDs, API limits, and current Nimi support. Check
the provider hosting the model. A gateway can impose different limits.

- Put context limits on the model. Leave unknown values absent.
- List only thinking controls the selected protocol can encode. Use
  `model_default` only when the model can be explicitly enabled without
  sending a named level or budget.
- Use `defaults.default_text_model` to position a general-purpose model first
  among the catalog’s text choices. This setting never commits a selection.
- Check affected voice workflows, embedding dimensions and dialect overrides
  when replacing a model. Keep credentials and per-account deployments out of
  the source catalog.

## 4. Workflow

1. Edit source at `runtime/catalog/source/cloud/<provider>.yaml` or `runtime/catalog/source/local/*.yaml`.
2. Regenerate snapshots: `pnpm generate:runtime-catalog`.
3. Regenerate provider registry and config mirrors: `pnpm generate:runtime-provider-registry`.
4. Verify drift and consistency:
   - `pnpm check:runtime-catalog-drift`
   - `pnpm check:runtime-provider-endpoint-ssot`
   - `pnpm check:runtime-provider-activation-alignment`
   - `pnpm check:runtime-provider-capability-token-canonicalization`
   - `pnpm check:canonical-capability-catalog`

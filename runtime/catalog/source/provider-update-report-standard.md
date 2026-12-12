# Provider Update Report Standard

## Purpose

This document defines the standard structure and review rules for provider catalog
update reports.

It is a repository-wide reusable maintenance standard for
`runtime/catalog/source/cloud/*.yaml`.

## Core Rule

A report records the evidence and the proposed changes. Product authority stays
under .nimi/spec.

Only reviewed edits to `runtime/catalog/source/cloud/*.yaml`
change the Cloud catalog inputs.

## Report Modes

Every report must declare one of:

- `provider_wide`
- `family_scoped`

If `family_scoped`, it must explicitly declare the families in scope.

## Family Taxonomy

Use explicit capability families such as:

- `text`
- `vision_language`
- `embedding`
- `image`
- `video`
- `tts`
- `realtime_tts`
- `asr`
- `realtime_asr`
- `voice_workflow`
- `world`
- `music`

If a provider requires another capability family, name it explicitly instead of
collapsing it into a generic catch-all bucket.

## Multi-Axis Classification

For complex providers, capability family alone is not enough.

Provider update reports may need up to three axes:

1. `product_family`
2. `capability_family`
3. `lineage_or_track`

Use these when a provider mixes multiple first-party brands or product lines
under one provider id.

Examples:

- `dashscope`
  - `product_family`: `qwen`, `wan`, `tongyi`, `fun_asr`
  - `capability_family`: `text`, `vision_language`, `image`, `video`, `tts`,
    `realtime_tts`, `asr`, `realtime_asr`
  - `lineage_or_track`: `max`, `plus`, `flash`, `vc`, `vd`, `realtime`

If overlapping first-party lines exist in the same capability family, the
report must not prematurely force them into a single track.

## Evidence Hierarchy

Preferred evidence order:

1. official provider docs, changelog, API reference, pricing
2. official provider product or console pages
3. credentialed live probe output, when already available
4. aggregate catalogs and third-party integrations as hints only

If evidence conflicts:

- official provider evidence wins over aggregates
- source remains unchanged until a reviewer resolves the conflict

## Inventory Reconciliation Requirements

Each report must compare and reconcile:

1. `current_source_inventory`
2. `official_current_inventory`
3. `gap_summary`
4. `curation_decision`
5. `review_actions`

The comparison must be done at the appropriate scoped axis:

- at minimum per capability family
- per `product_family + capability_family` for complex providers
- per `lineage_or_track` when needed to distinguish parallel tracks

## Curation Rules

- select current models for each capability and independent product line
- usually one to four choices cover a line. Explain additional choices by
  workload, budget or supported controls rather than release count
- identify each replacement and the reason for retiring an ID. Recheck
  linked voice workflows, embedding spaces and wire dialects
- record per-model context limits and thinking controls using the hosting
  provider’s API documentation. Leave unknown values absent in source
- distinguish documentation review, protocol tests and any live inference
  actually run. Paid inference is optional
- default_text_model only affects the order of text choices
- stable rows and dated snapshot rows must be distinguished
- realtime lines must not be silently collapsed into non-realtime lines
- preview, legacy, deployment-scoped, and user-scoped rows must be labeled
  explicitly
- overlapping first-party lines in the same capability family must be modeled
  as coexistence when official docs present them as parallel active options

## Required Output Fields

```yaml
provider: <provider_id>
report_date: YYYY-MM-DD
audit_mode: provider_wide | family_scoped
families_in_scope:
  - text
taxonomy_axes:
  product_family: []
  capability_family: []
  lineage_or_track: []
refresh_policy:
  selection_basis: current_models_by_capability_and_product_line
  authority_home: runtime/catalog/source/cloud/<provider>.yaml
evidence_urls:
  official: []
  official_product: []
  aggregate_hints: []
current_source_inventory: {}
official_current_inventory: {}
gap_summary:
  missing_in_source: []
  stale_in_source: []
  extra_legacy_in_source: []
  uncertain_items: []
curation_decision:
  keep: []
  add: []
  defer: []
  reject_or_noise: []
review_actions:
  defaults_review_required: true
  capability_review_required: false
notes: []
confidence: high|medium|low
```

## Review Expectations

Every report should answer:

- what exists in local source now
- what official current families and rows exist now
- what product families and lineages are active in scope
- what is missing from source
- what is stale but still present
- what should be added now
- what should be deferred
- what should not be admitted
- whether defaults need review

## Non-Goals

This standard does not authorize:

- automatic source mutation from browser output
- aggregate catalogs as authority
- provider-wide flattening that hides family-level drift
- forced collapse of parallel first-party product lines into one synthetic track

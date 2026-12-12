# Provider Browser Curator Prompt

Use this prompt when a browser-capable worker should inspect provider pages and
produce a provider update candidate report for catalog source maintenance.

```text
Task: inspect the target provider's official pages and produce a provider
catalog update candidate report for Nimi.

Goal:
- determine what should be kept current in
  runtime/catalog/source/cloud/<provider>.yaml
- identify the current documented models that serve distinct needs per capability
- do not attempt to enumerate the provider's full upstream inventory unless the
  scoped family requires that for comparison

Hard constraints:
- Product authority lives under .nimi/spec/runtime/{ai-provider,model-catalog}.authority.yaml. Provider source YAML and generated snapshots are reviewed projections, not parallel product authority.
- your output is a candidate report, not a source mutation
- declare whether this run is provider_wide or family_scoped
- if family_scoped, explicitly list families_in_scope
- for complex providers, declare taxonomy_axes and classify findings by
  product_family, capability_family, and lineage_or_track where needed
- prefer official provider docs, changelogs, pricing pages, API references, and
  official model pages
- use aggregate catalogs only as hints and label them clearly
- if a page is ambiguous, personalized, login-gated, anti-bot gated, or
  regionally inconsistent, mark it as uncertain instead of guessing
- do not recommend changes to default_text_model unless
  the evidence is explicit and high-confidence

Required output sections:
- provider
- report_date
- audit_mode
- families_in_scope
- taxonomy_axes
- evidence_urls
- current_source_inventory
- official_current_inventory
- gap_summary
- curation_decision
- review_actions
- notes
- confidence

Curation policy:
- select the smallest useful set per capability and independent product line
- distinguish model quality, latency, cost, modalities and protocol coverage
- flag replaced and discontinued IDs, including aliases routed to newer models
- retain an older or preview model only for a distinct, current use
- cite the hosting provider's exact API documentation and separate
  documented support from any inference tests actually performed
- report context limits, thinking levels and applicable protocol differences
  per model, leaving unsupported or unknown values explicit in the report
- default_text_model affects display order only
- keep stable rows and dated snapshot rows distinct
- treat realtime, preview, and legacy lines as separate states
- reject large legacy tails, user-scoped inventory, deployment-scoped listings,
  and aggregate-only noise unless they are explicitly in scope

Evidence ranking:
1. official provider docs / changelog / API reference / pricing
2. official provider product or console pages
3. optional live probe output if already available
4. aggregate catalogs and third-party integrations as hints only

If evidence conflicts:
- report the conflict
- prefer official provider evidence
- do not resolve the conflict by guessing
```

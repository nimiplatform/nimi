---
name: nimi-app-runtime-evolution
description: Assess third-party Nimi App fit and cost, adapt an App, or extend, repair and verify its use of shared AI capabilities.
---

# App-driven Nimi evolution

Start with the user task and the result the App must preserve. Ordinary App business edits follow the [App lifecycle guide](../../../app-tools/skills/nimi-app-lifecycle/SKILL.md). The external coding host coordinates repositories and task state.

## Follow the authorized scope

- **Feasibility, cost or a plan** — Use the shared [adaptation audit guide](../../../app-tools/skills/nimi-app-lifecycle/references/audit.md). Deliver the decision, evidence, conditional gaps and costs. Do not start adoption, product or spec changes, or release.
- **Adaptation, extension or repair** — Follow [implementation and verification](references/implementation.md). When continuing from an audit, use its [handoff](../../../app-tools/skills/nimi-app-lifecycle/references/audit.md#handoff-to-implementation) to check consequential assumptions. Keep user decisions and applicable evidence. Recommendations carry no product authority.
- **Both** — Resolve the questions needed for a sound approach, then continue the authorized work without a new approval step. A platform fix alone does not authorize completing or releasing the entire App.

Unless the user chose a narrower scope such as model-only access, assess preserving core workflows through `@nimiplatform/app-shell` and `@nimiplatform/sdk`, plus `@nimiplatform/kit` for a native Electron host or loopback OpenAI bridge. State the working scope and proceed. If platform changes are excluded, identify the specific blocked requirement. Preserve the workflow and avoid private inference.

## Identify the gap before proposing a change

Start with the actual consumer, carrier (`managed-web`, `native`, `web` or `mobile`), lifecycle stage and available package versions. Check when the feature is needed, which settings matter and what the downstream action consumes. Optional backends matter when selected. A reachable code path or an old configuration control alone does not make a feature mandatory.

Compare the public call and execution path to that result. Text alone may lack timing, a Job ID may be insufficient for a saved project and a preview may be unusable as inference input. Catalog entries and method names cannot prove support. Code can establish a gap without launching Desktop. A startup failure alone cannot establish one.

For a suspected platform gap, use the [owner guide](references/owners.md) to distinguish configuration or documentation issues, a defect, a missing public carrier, exact Driver behavior, an existing contract extension and independent task semantics. Attribute model quality and App workflow issues separately. Ask only when a remaining choice changes product meaning, ownership or the requested outcome.

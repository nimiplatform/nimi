# AGENTS.md

## Deliver the requested outcome

- Explicit user instructions take precedence. An audit delivers findings, evidence, impact and recommendations. A plan resolves key dependencies and gives actionable steps and acceptance criteria. Neither authorizes implementation. For implementation, identify the observable result, deliver it and verify it.
- Reuse confirmed scope, topology, phase and permissions. Make reversible decisions and try another supported approach if blocked. Confirm the target and authorization before release, destructive writes or switching repositories. Ask only about material unresolved choices or a change of outcome. Continue independent work, preserve unrelated changes and report adjacent defects without expanding scope.
- When resuming or handing off, keep user decisions distinct from proposals. Carry forward the affected entry point, verified results and remaining uncertainty. Recheck assumptions when the relevant inputs change or evidence conflicts.

## Find the relevant context

- This file applies repo-wide. On entering a subtree, apply every `AGENTS.md` from this Git root through the target directory, including intermediate ancestors. More specific guidance governs its subtree. Read only missing or changed instructions. Skip unrelated subtrees and guidance above this root.
- Start at the requested target or failing consumer. Follow a dependency, trace or contract only where it affects a decision. Answer conceptual lookups directly. Verify concrete paths and commands at their source, including the declaring `package.json`.
- Skip `_external/**`, `.iterate/**`, `.cache/**`, `archive/**`, generated code, lockfiles, large assets and historical evidence or plans unless directly relevant. For prompt and governance audits, inspect instruction files and their direct loaders or checks. A reference alone is no reason to open product code or specs.

## Use the right owner

- Product authority lives in `.nimi/spec/**`. Git holds retired rules. App slices, code, generated projections and local evidence cannot redefine product semantics. For semantic or ownership changes, identify the current rule and owner, reconcile competing definitions and update canonical authority within scope.
- For Nimi/Home/App meaning, public App lifecycle or cross-domain ownership questions or changes, read `rule.nimi.platform.core-protocol.p-arch-001a`, its declared outgoing context and affected owners. For public positioning or release claims needing change or verification, follow implicated `P-GOV-026` rules from `rule.nimi.platform.governance-release.p-gov-026-positioning` and `rule.nimi.platform.governance-release.p-gov-026-owner-boundary`.
- The external AI host owns task state. Nimi-coding must never manage it. Use guarded package scripts for host workflows and the managed block below for Nimi-coding. Host governance and configuration live in `.nimi/**` and `config/**`. `.local/**` has no authority.

| Task | Read when applicable |
| --- | --- |
| Third-party App feasibility, fit, cost or adaptation, App AI expansion, consumption repair or related acceptance | [App integration](.agents/skills/nimi-app-runtime-evolution/SKILL.md). Ordinary App work follows its [lifecycle guide](app-tools/skills/nimi-app-lifecycle/SKILL.md). |
| Home or App launch, interaction acceptance or renderer debugging | [Real product acceptance](.agents/skills/nimi-app-acceptance/SKILL.md) for the supported entry, renderer and permissions. |
| Canonical authority edits, reviews or authority-command failures | [Authority workflow](.agents/skills/nimi-authority-work/SKILL.md) |
| Shared UI primitives, tokens, themes or cross-App interaction contracts | Consult generated `DESIGN.md` and `kit/DESIGN.md`. Change the shared owner. |

## Implementation boundaries

- Desktop and Web must not import `runtime/internal/**`. SDK must stay outside Realm and Runtime internals. Runtime must not import `sdks/**` or `apps/**`.
- Validate unknown inputs once at the owning trust boundary and fail closed. Pass typed values inward. Do not add redundant checks, legacy shims, pseudo-success, App REST bypasses, provider/model hardcoding, file collisions or forwarding shells outside `index.ts`.
- Extract helpers for current reuse, complex boundaries or clearer concepts. Add fallback, retry, compatibility, concurrency or recovery only for an explicit contract or concrete supported failure. Preserve supported uncommon cases.
- Public site and `docs.nimi.ai` authoring belong to `nimi-creative`. This repository owns [trusted Account Web and portal composition](apps/web/AGENTS.md) and [engineering handoff inputs](scripts/release/handoff/REFRESH.md).
- Each product surface owns its copy, structure and interactions within product and Kit contracts. Compose existing primitives for the audience. Group related controls, avoid repeated explanations and preserve accessible names. Explain state, action, consequences, costs, permissions and prerequisites at the choice. Distinguish configured, prepared and running. Keep essential warnings visible without hover or color alone and preserve precision for advanced users.
- Each App's root `NIMI_APP.md` introduces user tasks, first steps, configuration, data handling, limitations and help in Home (`rule.nimi.platform.app-ecosystem.p-napp-042d`). Keep setup and acceptance records in developer docs. No `metadata.readme` or README fallback.

## Verify and finish

- Reproduce reported failures through the supported path when feasible. For authorized fixes, repair the cause and rerun that journey. Exercise new behavior directly. Review designs at the intended size, inspect implemented visuals in the product and perform changed interactions to observe the result.
- Run required module checks and cover concrete risks. Broaden for shared contracts. Include `pnpm check:nimi-design-artifacts` once for shared design projection changes only. Add missing tests for important behavior or regressions. Exercise the implementation without copying its logic or merely asserting structure. Routine copy, styling or mechanical edits need no automatic new test.
- Reuse passing evidence. Stop when required checks and identified risks are covered. Reopen only for changes, failures or unresolved risks. Avoid redundant evidence files.
- Report what worked and what failed. A supported path and concrete failure mechanism can substantiate a finding without reproduction. Treat `unknown`, unread and `not_observed` as unconfirmed. Investigate only when material. Mark relevant unrun product paths `NOT-VERIFIED` and explain the impact. A missing prerequisite blocks only dependent work.

<!-- nimicoding:managed:agents:start -->
# Nimi Coding Managed Block

- Canonical product authority lives under `.nimi/spec/**` (`*.authority.yaml` or `*.authority.md` only). Keep derived and local verification output under `.nimi/local/**`; it is never product authority.
- Invoke the pinned project-local CLI as `pnpm exec nimicoding` from the repository root (never a global `nimicoding` binary in `PATH`). Routine implementation against settled contracts needs no authority call; query on demand when editing `.nimi/spec/**` or resolving an authority, ownership, static-dependency, or explicit-link question.
- Before editing authority, running authority or code queries, or adding `@nimi-authority` markers, read `.nimi/methodology/authority-authoring.yaml` on demand for full commands, budgets, boundaries, and examples.
- After editing `.nimi/spec/**`, run `pnpm exec nimicoding authority fmt` on each changed file, then `pnpm exec nimicoding authority check .nimi/spec` on the complete canonical root. Refused, missing, or incomplete results supply no usable context; pause only decisions that depend on them.
<!-- nimicoding:managed:agents:end -->

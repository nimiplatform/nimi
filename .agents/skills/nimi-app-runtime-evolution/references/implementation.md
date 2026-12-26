# Implement and verify an App integration

Trace the real public request through admission, permitted execution mode, `slot_id` configuration capture, `LOCAL_ONLY` enforcement and dispatch to the terminal result and the App's next action. A type or projection branch alone cannot prove that the call works. Keep conditional extensions off the critical path of independent work.

## Change the affected parts

- **New contract** — Align authority and catalog, proto, Runtime admission, Driver and ExecutionHost, model and dependency preparation, affected SDK, App Shell, Kit or native carrier, and `<nimi-shell>` slots.
- **Field or behavior** — Cover input validation, immutable effective inputs, parsing, any Job/result persistence, Get/stream projection and existing consumers.
- **Lifecycle repair** — Check cancellation, resource release, session invalidation, `inert` sibling isolation on revocation and subsequent explicit work. Restoring technical-session maintenance must not replay earlier business work.

Use the affected module's generators and checks. The catalog generator also produces `app-tools/lib/canonical-capability-ids.generated.mjs` for `ai_slots` validation. Verify commands in the declaring manifest. Proto or generator changes need relevant drift checks and cross-language conformance. Scope adapter checks to the affected languages and platforms.

Use or add a regression for the failure at its owner. Examples include terminal evidence before tool execution, ordering, Unicode and whitespace, real timing and complete artifact pairs, large binary/JSON boundaries, `LOCAL_ONLY` enforcement and cancellation without late writes. Recheck older consumers where shared behavior could affect them.

## Deliver changed packages when needed

Use the project's single mainline contract packages for ordinary App work. Build changed package owners. Never patch installed files or link App production dependencies to source.

For unpublished changes, deliver complete `.tgz` archives through explicit `pnpm-workspace.yaml` overrides. These are allowed in `dev` and local `pack --target <t> --production`. They are blocked in `check --production`, `build --production`, `check/pack --storefront --production` and `web-release`. Reinstall with `pnpm install` so `node_modules` matches `pnpm-lock.yaml`. Record source/build identity, versions, lock integrity, target and native trust profile in existing delivery notes.

For `nimiplatform/*` native desktop Apps targeting `macos-aarch64`, read `macos_workflow` from [config/macos-app-build.json](../../../../config/macos-app-build.json) (see [RELEASE.md](../../../../RELEASE.md#dedicated-macos-build-workflow-for-nimiplatform-apps)) to populate or refresh `.github/nimi-app-build.json` before `pnpm exec nimi-app sync`.

## Verify the consumer outcome

Return to the original App input and downstream action through [real App acceptance](../../nimi-app-acceptance/SKILL.md). Reuse the same-package `@nimiplatform/app-shell` starter baseline for first integration or affected foundation wiring. A missing prerequisite blocks only its dependent checks.

Preserve the actual model output. Assess contract validity, the requested business result and model quality separately. Distinguish App regressions from platform defects. A single success or imperfect output cannot justify automatic model switching or speculative redesign.

Report current results, applicable earlier evidence and `NOT-VERIFIED` gaps for the exact version, target and journey. Distinguish development, local imported installation, Catalog installation and public release using their lifecycle guides. Reuse existing delivery notes for one current summary linking prior evidence. Include consumer outcome, shared improvement or reuse, protecting check, next consumer's entry point and remaining scope. Update guides only for reusable lessons. Keep product semantics in canonical authority and avoid duplicate evidence records.

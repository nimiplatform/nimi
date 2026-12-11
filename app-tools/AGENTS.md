# AGENTS.md

## Scope
- Applies to `app-tools/**`.
- `@nimiplatform/app-tools` is the public full-stack developer toolkit for third-party Nimi Apps. Its closed CLI surface is `create`, `init`, `sync`, `check`, `dev`, `test`, `build`, and `pack`; `doctor`, `update`, and local `publish` are absent without aliases.
- App Tools prepares repositories, lifecycle skills, AST & manifest v2 checks, unified Vite dev/release integration (`@nimiplatform/app-tools/vite`), deterministic `.nimiapp` & Storefront v2 packages, and managed GitHub workflow source. App Tools does not own GitHub identity or repository truth, registry review/main, Runtime installed state, Desktop process truth, or Runtime access.

## Hard Boundaries
- `nimi.app.yaml` (`schema_version: 2`) is the single declarative intent file (`carriers`, `locales.en`, `ai_slots`, `remote_access`, `surface_tone`, `access_mode`, `routing_mode`, `storage_policy`, `build`). `package.json` is the sole version source. Retired legacy scaffold files (`.nimi/app-scaffold/intent.json`, `.nimi/config/app-identity.yaml`, `.nimi/config/build-profile.yaml`, `.nimi/admission/submission.yaml`, `.nimi/contracts/scaffold-boundary.yaml`) and retired manifest fields (`platform`, `storage`, `version`, top-level `display_name`/`summary`, `required_standardized_feature_refs`, `remote_access.wake_on_demand`) must fail closed.
- Public scaffolding is standalone-only (`<10` files for `managed-web` / `web`) and uses the minimal `@nimiplatform/app-shell` starter (`<nimi-shell>`, `<nimi-status-pill>`, `<nimi-model-pill slot-id="main">`, `waitForNimiShell()`, `nimiAppVitePlugin()`). Lab feature slicing (`--features`, `sync-app-source.mjs`, `templates/app-source/**`) is retired and must not be reintroduced.
- New projects default to `@nimiplatform/sdk` + `@nimiplatform/app-shell` (plus `@nimiplatform/kit` for `native` Electron hosts). Preserve existing App dependency ranges and check the installed interfaces App Tools consumes. Do not reintroduce version windows across these libraries, historical compatibility tables, or `retainMatchingHostFiles`.
- `.tgz` gate matrix: complete local `.tgz` overrides in `pnpm-workspace.yaml` are allowed in `dev` and local `pack --target <t> --production`, and hard-blocked in `check --production`, `build --production`, `check/pack --storefront --production`, and `web-release`. `check` must unconditionally validate installed `node_modules` freshness against `pnpm-lock.yaml` for all `@nimiplatform/*` dependencies (both registry and `.tgz`).
- `templates/default-starter/**` and `templates/default-starter.manifest.json` are committed, hand-authored generic base sources free of Lab-only code, React/Tailwind bloat, or retired Kit/SDK imports.
- Unified `nimiAppVitePlugin()` serves single-track `/__nimi/shell/dev/{shell.js,shell-preload.js}` (no Service Worker `/__nimi/tunnel-sw.js`), injects `#nimi-shell-bootstrap`, and fails closed (`404`) on other `/__nimi/*` paths and unmatched `/api/*` requests. `web-local-dev.mjs` keeps the inline branded SSR authorize page (`CSP: default-src 'none'`; no 4th `connect-page` subpath on `@nimiplatform/app-shell`).
- AST checks (`lib/app-ast-checks.mjs`) must block `<nimi-model-pill slot=...>`, carrier-mismatched `@nimiplatform/app-shell/{runtime,mobile}` imports, retired Kit/SDK imports, `nimi-ui-module--lab`, undeclared `slot-id` values, and unsafe `remote_access.routes` wildcards, with zero false positives on third-party `/api/*` relative fetches.
- Do not add install-time side effects that mutate `.nimi/**`; activation belongs to explicit `nimi-app init`.
- Package one lifecycle skill and its references for pre-init use; explicit `init`/`sync` projects the fixed skill directory and an independent `AGENTS.md` managed block. Existing adoption preserves App-owned Host, product code and licenses without creating a scaffold lock. Dry-run plans only app-tools changes and never invokes owner mutations.

## Retrieval Defaults
- For manifest v2 schema, starter, Vite plugin, AST rules, or lifecycle changes, read `lib/app-manifest-v2.mjs`, `lib/app-ast-checks.mjs`, `lib/vite-plugin.mjs`, `lib/app-scaffold.mjs`, `lib/app-project-lifecycle.mjs`, `templates/default-starter/**`, and focused tests under `test/**`.
- Read platform authority only when the requested change alters canonical semantics.

## Verification Commands
- Run focused Node tests while iterating, and run `pnpm --filter @nimiplatform/app-tools run sync:versions` + `pnpm --filter @nimiplatform/app-tools run test:prepared` for generator, manifest, Vite plugin, AST, lifecycle, or packaging changes.

## App introduction
- Every App owns root `NIMI_APP.md` as the canonical English (`en`) user introduction for Home and `NIMI_APP.<lang>.md` for non-`en` locales. `NIMI_APP.en.md`, `metadata.readme`, and README fallback are strictly forbidden; `sync` must not overwrite or recreate introductions.

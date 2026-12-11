---
name: nimi-app-lifecycle
description: Audit Nimi App adaptation feasibility, capability fit and cost, or create, adapt, maintain and prepare releases with app-tools, nimi.app.yaml v2, and @nimiplatform/app-shell + @nimiplatform/sdk (+ @nimiplatform/kit for native hosts). Use for App development, not for carrying out the App's own creative or research tasks.
---

# Nimi App lifecycle

App Tools supports `managed-web`, `native` (Electron on Windows x64 and macOS arm64), `web` (Hosted Web / standalone HTTPS), and `mobile` (Android Capacitor via `@nimiplatform/app-shell/mobile`) carriers under one `nimi.app.yaml` (`schema_version: 2`) manifest. Use Node, pnpm and the App’s declared Nimi dependencies (`@nimiplatform/sdk`, `@nimiplatform/app-shell`, plus `@nimiplatform/kit` for `native` hosts or optional Kit UI/loopback OpenAI bridge). Apps own their additional toolchains. An existing Tauri primary profile needs its original tools or an explicit migration to Electron.

Start with the repository's `package.json`, `nimi.app.yaml`, actual product entry and nearest instructions. Preserve the user's current product scope and stage. Reuse sufficient existing evidence; inspect further only to resolve uncertainty affecting the task. Read only the scenario needed now:

| Task | Guide |
| --- | --- |
| Decide whether to adapt an App; assess feasibility, gaps or cost | [Audit](references/audit.md) |
| Create a new App | [Create](references/create.md) |
| Adapt an existing project | [Adapt](references/adapt.md) |
| Resolve a Nimi AI capability or carrier gap | [Platform gaps](references/platform-gaps.md) |
| Upgrade app-tools, app-shell, SDK or Kit | [Platform upgrade](references/upgrade-platform.md) |
| Bring in upstream changes | [Upstream sync](references/sync-upstream.md) |
| Declare audience, content, AI output and data facts | [Safety declaration](references/safety-declaration.md) |
| Prepare a Release or Registry submission | [Release](references/release.md) |
| Author and publish the App's storefront artwork and localized presentation | [Storefront](references/storefront.md) |
| Verify real App behavior or installation | [Acceptance](references/acceptance.md) |

An audit or planning request delivers findings and a proposal; continue implementation only when it is also authorized. For ordinary product edits, follow existing code and tests and keep logic direct. Extract helpers or add layers for current reuse, a complex boundary, or a clear concept that improves readability. New fallback, retry, compatibility, concurrency, or recovery machinery must address a concrete failure mode in a supported path or an explicit contract; supported uncommon cases remain in scope. Reinitialize or run a release journey only when affected inputs or behavior require it.

## App introduction

Every App owns root `NIMI_APP.md` as its canonical English (`en`) Home introduction, with optional peer translations in `NIMI_APP.<lang>.md` (`lang !== 'en'`). `NIMI_APP.en.md`, `metadata.readme`, and README fallback are strictly forbidden. Write for actual users: current purpose, principal tasks and first-use actions, necessary configuration, relevant data handling and limitations, and help. Preserve technical precision for developer-tool users. Keep repository setup, architecture, build/release commands and acceptance logs in `README.md` or developer documentation. Never infer completed functionality from tests or planned features. Home supports inert Markdown and absolute HTTP(S) links; images become alt text and relative links/anchors are not navigable.

`create` supplies a truthful unfinished-product introduction; the App author maintains it. `check` and `pack` reject missing, blank, invalid UTF-8, non-regular or over-96-KiB introductions, `NIMI_APP.en.md`, and `metadata.readme`. `sync` preserves the file without creating or rewriting it. Update the introduction when user behavior changes and review its content against the affected real journey; structural validation alone does not establish truthful product copy.

## Boundaries that matter

- **Single declarative intent (`nimi.app.yaml` v2)**: Declare `schema_version: 2`, `carriers`, `locales.en.{display_name, summary}`, `ai_slots`, `remote_access`, `surface_tone`, `access_mode`, `storage_policy`, and `build` (default `output_dir: dist/renderer`; `build.targets` and `build.test_command` are optional for `native`). `package.json` is the sole version source. Retired legacy `.nimi/*.yaml` files and `.nimi/app-scaffold/intent.json` are forbidden.
- **Unified shell & 3-subpath `@nimiplatform/app-shell` contract**: Mount `<nimi-shell>` (which automatically provides the zero-intrusion draggable pure-icon floating dock and Nimi Kit Control Hub for account, My PC status, and all declared `ai_slots`), and optionally mount inline `<nimi-status-pill>` or `<nimi-model-pill slot-id="<id>">` (never `slot=`) only when the App's own workspace deliberately embeds an inline trigger; consume Runtime via `waitForNimiShell()` from `@nimiplatform/app-shell`. Web and `managed-web` carriers consume host-injected `/__nimi/shell/<ver>/shell.js` (and blocking `shell-preload.js` in `pc-app-tunnel` mode, with no Service Worker) and must NEVER import `@nimiplatform/app-shell/runtime` or `@nimiplatform/app-shell/mobile`. Native Electron renderers import `@nimiplatform/app-shell/runtime`; Android Capacitor apps import `@nimiplatform/app-shell/mobile`.
- **Account Default + Machine-Local Single-Active AI Config**: Runtime seeds empty slots idempotently from Account Default (`SeedAppAIConfigFromAccountDefault`), stores machine-local single-active configuration per deterministic `slot_id` (`^[a-z][a-z0-9_-]{0,31}$`, default `"main"`), and strictly enforces `local_only: true` (`ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY`). `<nimi-shell>` owns the model picker drawer — do not build App-local model config panels or import retired Kit/SDK surfaces (`@nimiplatform/kit/auth/app*`, `AppModelConfigSurface`, `ModelConfigPanel`, `NimiAppClient`, `@nimiplatform/sdk/ai-runner`).
- **Remote access (`pc-app-tunnel`) & Host loopback OpenAI bridge**: Tier-1 remote apps follow the closed whitelist (`app_access ⊆ {runtime.consume, realm.data, app.activity}`) with atomic `paused = 0` veto; Tier-2 (`remote.tunnel`) requires explicit PC Home approval bound to `target_registration_handle` and an explicit `remote_access.routes` allowlist (blocking admin/system/mcp/internal/wildcards; `wake_on_demand` is retired because PC Home owns per-installation wake policy). Local server/Electron apps needing OpenAI-compatible HTTP use Kit's built-in loopback OpenAI bridge (no `ArtifactCache`, images default to `b64_json`, Nonce stripped from `process.env` before spawning MCP child processes) and disable upstream Multi-User Mode. Frontend `/api/*` relative fetches work with zero URL rewriting.
- **App dependencies and local archives**. New Apps start with the verified defaults in `nimiScaffoldVersions`. Existing Apps keep their declared registry ranges. Complete local `.tgz` overrides in `pnpm-workspace.yaml` are allowed in `dev` and local `pack --target <t> --production`, and hard-blocked in `check --production`, `build --production`, `check/pack --storefront --production`, and `web-release`. `check` unconditionally validates installed `node_modules` freshness against `pnpm-lock.yaml` for all `@nimiplatform/*` dependencies (both registry and `.tgz`).
- **App ownership vs platform ownership**: App-owned workflows, tool handlers, business accounts, non-AI services and product presentation stay with the App. App Tools maintains its fixed lifecycle skill, `AGENTS.md` block, managed workflows, and (for fresh scaffolds) `.nimi/app-scaffold/lock.json`. Existing adoption preserves Host, product source and license without creating a scaffold lock. GitHub owns publisher builds and Releases; Registry owns candidate validation and human admission; Runtime owns packages and App access; Desktop owns exact processes.
- **Proportional verification**: Run checks for concrete risks or applicable contracts (`nimi-app check` runs manifest v2, AST, dependency freshness, and security checks). Reuse passing results and stop when sufficiently covered. Mark unrun relevant paths `NOT-VERIFIED` and explain the impact.

The package's README and `nimi-app --help` expose this same guide before init. Explicit `init`/`sync` projects it into the App; dependency installation does not activate repository instructions.

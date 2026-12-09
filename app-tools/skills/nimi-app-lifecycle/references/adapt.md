# Existing project

Choose the actual carrier(s) first and declare them in `nimi.app.yaml` (`schema_version: 2`, `carriers: [managed-web | native | web | mobile]`). `nimi.app.yaml` is the sole declarative intent file and `package.json` is the sole version source — do NOT create `.nimi/config/build-profile.yaml`, `.nimi/config/app-identity.yaml`, `.nimi/admission/submission.yaml`, `.nimi/contracts/scaffold-boundary.yaml`, or `.nimi/app-scaffold/intent.json`.

For an existing website, keep its UI, business services, website accounts and renderer/build owners. Declare `carriers: [web]` (or multi-carrier `[managed-web, web]`), `locales.en`, `ai_slots`, `storage_policy`, `build.output_dir` (default `dist/renderer`), and `local_development.web`, then run `pnpm exec nimi-app init --adopt`. It adds tool-owned guidance and workflows without replacing the product or adding Electron.

When starting from an earlier assessment, apply [Audit handoff](audit.md#handoff-to-implementation): reuse confirmed user decisions and sufficient evidence, and check the assumptions relevant to the next consequential change. An audit recommendation does not become a platform contract or a reason to preserve a disproved design.

Before changing code, identify the upstream URL and baseline commit, license, user journeys, actual AI/auth/storage entry points, business services, helper processes and active instruction loaders. Record a short upstream/range note in the existing App README or product document; do not create another integration state file.

For a complete App adaptation, preserve the original product entry, business settings, input/output formats, recovery and editing handoffs. Match core journeys against `@nimiplatform/sdk` and `@nimiplatform/app-shell` public contracts before substantial conversion. If the task includes Nimi expansion or repair and a required gap is found, follow [Platform gaps](platform-gaps.md), then return to the original App workflow.

## Dependencies and foundation wiring

Install the single mainline contract declared in `app-tools` `nimiScaffoldVersions`: `@nimiplatform/sdk` + `@nimiplatform/app-shell` (+ `@nimiplatform/kit` for `native` Electron hosts or optional Kit UI / loopback OpenAI bridge) and exact `@nimiplatform/nimi-coding`. For local unpublished iteration, use complete `.tgz` archives via explicit `pnpm-workspace.yaml` overrides (allowed in `dev` and local `pack --target <t> --production`; hard-blocked in `check --production`, `build --production`, `check/pack --storefront --production`, and `web-release`). Always run `pnpm install` so `node_modules` stays in sync with `pnpm-lock.yaml` (`nimi-app check` verifies installed `node_modules` freshness unconditionally for all `@nimiplatform/*` deps).

- **Unified shell & Vite plugin**: Mount `<nimi-shell>` without adding a dedicated Nimi top bar to the App UI — `<nimi-shell>` automatically renders the zero-intrusion draggable pure-icon floating dock and Nimi Kit Control Hub exposing account, My PC status, and all declared `ai_slots`. Inline `<nimi-status-pill>` and `<nimi-model-pill slot-id="<id>">` (never `slot=`) remain optional for Apps that intentionally place a contextual trigger inside their own chrome. Consume Runtime via `waitForNimiShell()` from `@nimiplatform/app-shell`. Use `nimiAppVitePlugin()` from `@nimiplatform/app-tools/vite` for Vite dev shell injection (`#nimi-shell-bootstrap`, `/__nimi/shell/dev/shell.js`, and single-track blocking `shell-preload.js` in `pc-app-tunnel` mode, with no Service Worker) and fail-closed `404` on unmatched `/api/*` and other `/__nimi/*` paths.
- **Carrier import boundaries (enforced by AST `nimi-app check`)**:
  - `web` and `managed-web` carriers must NEVER import `@nimiplatform/app-shell/runtime` or `@nimiplatform/app-shell/mobile`.
  - `native` Electron renderers import `@nimiplatform/app-shell/runtime` to register custom elements locally.
  - `mobile` Android Capacitor apps import `@nimiplatform/app-shell/mobile` (`NimiAppAccessPlugin.java`).
  - Never import retired legacy Kit/SDK surfaces (`@nimiplatform/kit/auth/app*`, `@nimiplatform/kit/core/app-session`, `AppModelConfigSurface`, `ModelConfigPanel`, `AIConfigRecordControls`, `NimiAppClient`, `createNimiRuntimePlatformClient`, `createNimiVercelProvider`, `@nimiplatform/sdk/ai-runner`, `nimi-ui-module--lab`).
- **AI slots & Account Default**: Declare required slots in `nimi.app.yaml` `ai_slots` with deterministic `slot_id` values (`^[a-z][a-z0-9_-]{0,31}$`). Runtime seeds empty slots idempotently from Account Default (`SeedAppAIConfigFromAccountDefault`), stores machine-local single-active configuration per slot, and enforces `local_only: true` (`ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY`). `<nimi-shell>` owns the model drawer; do not build App-local model config panels.

## Native Electron Host & Loopback OpenAI Bridge

For `native` Electron Apps:
- Prepare the actual Electron binary with `pnpm exec install-electron --no` (add to `postinstall` without discarding existing hooks).
- Make `configureNimiElectronAppHostProfile(app)` from `@nimiplatform/kit/shell/electron/host-profile` the first call in Electron main before any session, window, or `whenReady` work, then `await import('@nimiplatform/kit/shell/electron/main')`. Do not override user data paths with fixed `app.setPath(...)` or `--user-data-dir`.
- If Host sources live outside `src-electron`, declare `local_development.electron.host_source_directory` in `nimi.app.yaml`.
- For an existing Electron custom renderer protocol, compose its privileged scheme with `NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION` in one `protocol.registerSchemesAsPrivileged` call before `app.ready`.
- **In-process loopback OpenAI bridge (built into `@nimiplatform/kit`)**: Local server/Electron apps (e.g., Node/Python backends expecting OpenAI-compatible HTTP/SSE) consume Kit's built-in loopback bridge (`/v1/chat/completions`, `/v1/embeddings`, `/v1/images/generations`, `/v1/images/edits`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/rerank`, `/v1/models`). Images default to `response_format: "b64_json"` (no Host `ArtifactCache`). Inject the 256-bit loopback Nonce into backend env, immediately capture it into memory in the backend AI client, and strip it from `process.env` before spawning any third-party MCP stdio child processes.
- **Single-user mode (`3A`) & `pc-app-tunnel` (`1A` / `2A`)**: For adapted personal local apps with upstream Multi-User Mode, disable upstream Multi-User Mode (`3A`) so there is no double login wall and zero header-sanitization exceptions. When exposing local backend routes remotely, declare `remote_access.mode: pc-app-tunnel`, add `remote.tunnel` to `app_access`, and list explicit business resource routes in `remote_access.routes` (never wildcards or `/api/system/*`, `/api/admin/*`, `/api/mcp-servers/*`, `/api/internal/*`). Frontend relative `/api/*` fetches work with zero URL rewriting via blocking `shell-preload.js` over DC2 (`1A`, zero Service Worker). `remote_access.wake_on_demand` is retired; PC Home owns per-installation wake policy.

## Adoption flow (`init --adopt`)

Use `pnpm exec nimi-app init --adopt --dry-run --json`, then apply without `--dry-run`. Existing `nimi.app.yaml` (`schema_version: 2`) is the input; if absent, supply `--input <json-path>` containing `{ "manifest": { ... } }`. Existing Host, product source, README and license remain App-owned; no scaffold lock is created. Install normalized dependencies, run `nimi-app sync` and `nimi-app check`, then execute real App tests and acceptance journeys.

## Checking boundaries without false positives

Relative `/api/*` frontend fetches (`fetch('/api/workspaces')`, `EventSource('/api/events')`, `WebSocket`) are standard App/tunnel traffic and are NEVER flagged as Nimi bypasses. `nimi-app check` enforces AST carrier/import rules, `slot-id` integrity, `remote_access.routes` safety, and explicit protected-custody/private-import checks. Python virtual environments (`pyvenv.cfg`) and framework build outputs (`.next*`, `.nuxt`, `dist*`) are excluded from source scans.

Maintain root `NIMI_APP.md` as the canonical English (`en`) user introduction and `NIMI_APP.<lang>.md` for non-`en` locales. `NIMI_APP.en.md` and `metadata.readme` are strictly forbidden.

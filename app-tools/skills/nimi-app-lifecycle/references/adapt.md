# Existing project

For an already integrated App, go directly to the affected section. Only run adoption for an existing project that needs it.

For initial adoption, choose the actual carrier(s) first and declare them in `nimi.app.yaml` (`schema_version: 2`, `carriers: [managed-web | native | web | mobile]`). `nimi.app.yaml` is the sole declarative intent file and `package.json` is the sole version source — do NOT create `.nimi/config/build-profile.yaml`, `.nimi/config/app-identity.yaml`, `.nimi/admission/submission.yaml`, `.nimi/contracts/scaffold-boundary.yaml`, or `.nimi/app-scaffold/intent.json`.

For an existing website, keep its UI, business services, website accounts and renderer/build owners. Declare `carriers: [web]` (or multi-carrier `[managed-web, web]`), `locales.en`, `ai_slots`, `storage_policy`, `build.output_dir` (default `dist/renderer`), and `local_development.web`, then follow the adoption flow below. It adds tool-owned guidance and workflows without replacing the product or adding Electron.

When starting from an earlier assessment, apply [Audit handoff](audit.md#handoff-to-implementation): reuse confirmed user decisions and sufficient evidence, and check the assumptions relevant to the next consequential change. An audit recommendation does not become a platform contract or a reason to preserve a disproved design.

Before changing code, identify the license, user journeys, actual AI/auth/storage entry points, business services, helper processes and active instruction loaders. For a fork, record the upstream URL and baseline commit or range in the existing README or product document. Do not create another integration state file. Keep upstream credits and license notices intact.

For a complete App adaptation, preserve the original product entry, business settings, input/output formats, recovery and editing handoffs. Match core journeys against `@nimiplatform/sdk` and `@nimiplatform/app-shell` public contracts before substantial conversion. If the task includes Nimi expansion or repair and a required gap is found, follow [Platform gaps](platform-gaps.md), then return to the original App workflow.

## Dependencies and foundation wiring

Keep the App’s registry ranges for `@nimiplatform/sdk`, `@nimiplatform/app-shell` and `@nimiplatform/nimi-coding`. Include `@nimiplatform/kit` for native Electron hosts or optional Kit UI and loopback support. Use the scaffold defaults for first-time dependencies. For unpublished packages, follow the [local archive rules](upgrade-platform.md#local-tarball-iteration-vs-public-release). Run `pnpm install` after dependency changes.

- **Non-intrusive mounting & UI ownership**:
  - Mount `<nimi-shell></nimi-shell>` as an **empty sibling** of your App root (e.g., sibling of `#root` / `#app`). `<nimi-shell>` renders inside Shadow DOM with no `<slot>` — never wrap the App root inside `<nimi-shell>`.
  - `<nimi-shell>` owns sign-in, PC connection status, the draggable edge handle, transient disconnect recovery (`.recovery-bar`), and Nimi Center model/partner controls. **Do not add persistent Nimi status bars, connection badges, welcome-screen Nimi cards, or optional-slot nags to App chrome.**
  - For inline model shortcuts, mount `<nimi-model-pill slot-id="<id>">` only in Settings or existing upstream model-picker locations (never invent extra model bars on clean home/shelf headers). Clicking an unconfigured or disconnected pill opens Nimi Center with contextual guidance.
- **Choosing `access_mode` & on-demand Runtime guard (`requireNimiRuntime`)**:
  - For `direct` static-frontend Apps (`remote_access.mode: direct` or omitted) whose UI is useful before connecting a Nimi PC, prefer `access_mode: guest-preview` so Hosted Web cold visits open immediately without a full-screen login wall.
  - Keep passive startup/hydration checks silent (`getNimiShell()?.scope` or `requireNimiRuntime({ silent: true })`); NEVER auto-open Nimi Center on page load.
  - On user-initiated Nimi-powered actions (AI generation, optional Runtime storage sync, model selection, local partners), call `await requireNimiRuntime({ feature, action, slotId })` (or synchronous `shell.requireRuntime(...)`) from `@nimiplatform/app-shell`. When disconnected or when `slotId` is unconfigured/blocked, `<nimi-shell>` slides out a non-locked contextual Nimi Center drawer and returns `{ ok: false, reason, reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE, prompted: true }` (check via `isNimiConnectionRequiredResult`) so the App cancels cleanly without mutating button labels or showing redundant error toasts. Check slot readiness via `isNimiSlotReady(shell.getSlotState(slotId))` / `slot.ready`.
  - Keep `access_mode: auth-required` for `pc-app-tunnel` Apps and mandatory-gate Apps whose primary UI requires a live PC connection; `<nimi-shell>` renders a branded landing Gate Card (enriched with `locales.en.summary` and optional storefront `tagline` and `highlights`).
- **App-owned unauthenticated UX, drafts & session lifecycle**:
  - Unauthenticated behavior (read-only preview, ephemeral edits, browser-local drafts, or the App's own backend account) and any draft-sync/import UX belong strictly to the App — Nimi prescribes no single draft strategy and requires no App-side sync banner.
  - Use `<nimi-shell>`'s `nimi:scope-change` event (`detail: { scope, viewKey, retained, reason }`) to wire whichever App policy you choose:
    - `reason: 'connected'` — live `scope` ready; bind live operations to `scope.signal`.
    - `reason: 'transient-disconnect'` (`retained: true`, `scope: null`) — keep mounted workspace and unsent edits intact; `<nimi-shell>` shows its own `.recovery-bar`. Do **not** wipe private working views or drafts.
    - `reason: 'manual-disconnect'` (`retained: false`, `scope: null`) — stay disconnected until user action.
    - `reason: 'signed-out' | 'revoked'` (`retained: false`, `scope: null`) — clear in-memory/working private caches bound to the signed-out Nimi account.
    - `reason: 'session-changed'` — the old view was not retained. Drop stale operation handles and wait for a fresh scope.
    - Cross-account switch — `<nimi-shell>` clears private caches and reloads the document cleanly.
- **Storage primitives (optional — AI-only Apps without Nimi Storage are first-class)**:
  - When an App stores durable account-private data in Runtime, `scope.client.storage` exposes `readJson(path)`, `writeJson(path, value)` and `removeJson(path)` directly (256 KiB/document, 16 MiB partition, no list or compare-and-swap), while `scope.client.storage.assets` provides binary/structured assets (`stat`/`list`/`write` with atomic `expectedSha256` CAS/`read`/`remove`/`move`/`adoptArtifact`).
  - Use carrier-neutral predicates from `@nimiplatform/sdk/app` (`isNimiStorageNotFoundError`, `isNimiStorageAlreadyExistsError`, `isNimiStorageConflictError`) rather than matching raw transport error strings.
- Consume Runtime via `waitForNimiShell()` / `requireNimiRuntime()` from `@nimiplatform/app-shell`. Use `nimiAppVitePlugin()` from `@nimiplatform/app-tools/vite` for Vite dev shell injection (`#nimi-shell-bootstrap`, `/__nimi/shell/dev/shell.js`, and single-track blocking `shell-preload.js` in `pc-app-tunnel` mode, with no Service Worker) and fail-closed `404` on unmatched `/api/*` and other `/__nimi/*` paths.
- **Carrier import boundaries (enforced by AST `nimi-app check`)**:
  - `web` and `managed-web` carriers must NEVER import `@nimiplatform/app-shell/runtime` or `@nimiplatform/app-shell/mobile`.
  - `native` Electron renderers import `@nimiplatform/app-shell/runtime` to register custom elements locally.
  - `mobile` Android Capacitor apps import `@nimiplatform/app-shell/mobile` (`NimiAppAccessPlugin.java`).
  - Never import retired legacy Kit/SDK surfaces (`@nimiplatform/kit/auth/app*`, `@nimiplatform/kit/core/app-session`, `AppModelConfigSurface`, `ModelConfigPanel`, `AIConfigRecordControls`, `NimiAppClient`, `createNimiRuntimePlatformClient`, `createNimiVercelProvider`, `@nimiplatform/sdk/ai-runner`, `nimi-ui-module--lab`).
- **AI slots & Account Default**: Declare required slots in `nimi.app.yaml` `ai_slots` with deterministic `slot_id` values (`^[a-z][a-z0-9_-]{0,31}$`). Runtime seeds empty slots idempotently from Account Default (`SeedAppAIConfigFromAccountDefault`), stores machine-local single-active configuration per slot, and enforces `local_only: true` (`ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY`). `<nimi-shell>` owns the Nimi Center model section; do not build App-local model config panels.

## Native Electron Host & Loopback OpenAI Bridge

For `native` Electron Apps, keep the Host under App control.

- Prepare the actual Electron binary with `pnpm exec install-electron --no` (add to `postinstall` without discarding existing hooks).
- Make `configureNimiElectronAppHostProfile(app)` from `@nimiplatform/kit/shell/electron/host-profile` the first call in Electron main before any session, window, or `whenReady` work, then `await import('@nimiplatform/kit/shell/electron/main')`. Do not override user data paths with fixed `app.setPath(...)` or `--user-data-dir`.
- If Host sources live outside `src-electron`, declare `local_development.electron.host_source_directory` in `nimi.app.yaml`.
- For an existing Electron custom renderer protocol, compose its privileged scheme with `NIMI_ELECTRON_APP_ASSET_PROTOCOL_REGISTRATION` in one `protocol.registerSchemesAsPrivileged` call before `app.ready`.

## Local backends and remote access

Local server/Electron apps (e.g., Node/Python backends expecting OpenAI-compatible HTTP/SSE) consume Kit's built-in loopback bridge (`/v1/chat/completions`, `/v1/embeddings`, `/v1/images/generations`, `/v1/images/edits`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/rerank`, `/v1/models`). Images default to `response_format: "b64_json"` (no Host `ArtifactCache`). Inject the 256-bit loopback Nonce into backend env, immediately capture it into memory in the backend AI client, and strip it from `process.env` before spawning any third-party MCP stdio child processes.

Use single-user mode for adapted personal local Apps. Disable upstream Multi-User Mode to avoid a second login wall or header-sanitization exceptions.

- For Tier-1 remote Apps, keep `app_access` within `runtime.consume`, `realm.data` and `app.activity`. Runtime will not automatically resume a source paused by the user. Respect the pause and let the user manage access in Home.
- For Tier-2 access to a local backend, declare `access_mode: auth-required` and `remote_access.mode: pc-app-tunnel`, add `remote.tunnel` to `app_access` and obtain explicit PC Home approval for the exact `target_registration_handle`. Allow only explicit business routes and methods in `remote_access.routes`. Exclude wildcards and system, admin, MCP and internal endpoints.
- Keep relative `/api/*` calls unchanged through blocking `shell-preload.js` over DC2. Use no Service Worker. PC Home owns per-installation wake policy. `remote_access.wake_on_demand` is retired. Verify the [browser journey](acceptance-web.md).

## Adoption flow (`init --adopt`)

For an initialized App, [refresh managed files](upgrade-platform.md#refresh-project-instructions) with `sync`. First-time adoption preserves the existing Host, product source, README and license and creates no scaffold lock.

If you maintain the original project, skip the fork notice. For an **independent fork**, add a short notice at the top of its README. Adapt this example with your own name, changes and support channel.

```markdown
This is an unofficial fork of [Project](UPSTREAM_URL) maintained by PUBLISHER.
It adds Nimi support for FEATURE. [Report issues with this version](FORK_SUPPORT_URL).
```

**Only for forks independently maintained by Nimi**, also link [Nimi's open source adaptation policy](https://github.com/nimiplatform/nimi/blob/main/OPEN_SOURCE_ADAPTATIONS.md) and invite upstream maintainers to contact [ecosystem@nimi.ai](mailto:ecosystem@nimi.ai) to take over maintenance or request removal. Direct routine bug reports to the fork's support channel.

1. Make App Tools available in the project. Prepare the root [Home introduction](introduction.md), real development and build scripts, and any declared test command. App scripts must not invoke their own `nimi-app build` or `nimi-app test` wrapper recursively.
2. Run `pnpm exec nimi-app init --adopt --dry-run` using the App's v2 `nimi.app.yaml`. Add `--json` for a machine-readable plan. If the manifest is absent, include `--input <json-path>` with `{ "manifest": { ... } }` in both preview and apply.
3. Review the planned files and dependency changes. The preview does not run Nimi Coding. Before applying, install `@nimiplatform/nimi-coding` locally in the App's declared range. If missing from `package.json`, add it as a dev dependency using the range shown in the preview (`ownerSteps` in JSON). A successful preview alone cannot confirm that the tool is installed.
4. Run `pnpm exec nimi-app init --adopt`, then `pnpm install` to resolve any newly declared packages. For native desktop Apps using a publisher-owned macOS build workflow (including `nimiplatform`-maintained repos), see [Release](release.md#native-desktop) to write `.github/nimi-app-build.json` before syncing. Run `pnpm exec nimi-app sync` and `pnpm exec nimi-app check`. Verify the affected tests and [actual user journeys](acceptance.md).

## Checking boundaries without false positives

Relative `/api/*` frontend requests such as `fetch('/api/workspaces')`, `EventSource('/api/events')` and WebSocket connections are normal App traffic. `nimi-app check` enforces carrier imports, declared slot IDs, route safety and private access boundaries. Python virtual environments (`pyvenv.cfg`) and framework outputs (`.next*`, `.nuxt`, `dist*`) are excluded from source scans.

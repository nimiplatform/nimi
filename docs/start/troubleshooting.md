<!-- nimi-docs: {"authority":["rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.connection-lifetime","rule.nimi.runtime.service-operations.r086"],"sources":["app-tools/scripts/dev-shell.mjs","runtime/cmd/nimi/runtime_health_commands.go","scripts/dev-app.mjs","packages/app-shell/src/core/app-session.ts"]} -->

# Troubleshooting

Start with the symptom you can observe. Check [AI-assisted triage](#ai-triage), [launch](#launch), [sign-in](#session), [model output](#model), [remote connections](#remote) or [build errors](#build).

## Hand a failure to your AI coding agent {#ai-triage}

If you are developing with an AI coding agent, use the [Diagnose & fix a failure prompt](/start/develop-with-ai#troubleshoot) and include four concrete facts:

1. **Where you ran it** (desktop `pnpm dev`, installed `.nimiapp`, local Web dev, Hosted Web, or Android).
2. **Exact steps** you took right before it failed.
3. **Expected vs. actual result** (including screenshots or terminal output).
4. **Error identifiers** if visible (`reasonCode`, `actionHint`, `traceId`, or `nimi-app check` output).

Your agent will follow the project's `nimi-app-lifecycle` guide (including `references/platform-gaps.md`) to separate app code defects, manifest/slot mismatches, local environment readiness, and genuine Nimi platform gaps.

## The app window does not open {#launch}

| Symptom | Likely Cause | Next Step |
| --- | --- | --- |
| `local-development-project-changed` on a v2 project | An older Home version or a change to the registered project | Confirm [Home 0.3.0-rc.1 or later](/start/install) (update to public Beta `0.3.0` or newer and restart Home). If already compatible, check the project path, `app_id`, and development scripts in `package.json`. |
| `pnpm dev` cannot register or launch your App | Nimi Home is closed, signed out, or **Developer Mode** is disabled | Open **Nimi Home**, sign in, and enable **Settings → Developer Mode**, then rerun `pnpm dev`. |
| `nimi serve` fails in an interactive terminal | `nimi serve` is reserved for background daemon execution | Let Nimi Home manage Runtime, or for monorepo source debugging use `pnpm dev:runtime` (see [`LOCAL_DEVELOPMENT.md`](https://github.com/nimiplatform/nimi/blob/main/LOCAL_DEVELOPMENT.md)). |
| Windows service status is unclear | Installed service stopped or unhealthy | Check `nimi status`, `nimi health --json` or `nimi doctor`. Use `nimi start` to start a stopped service. These concern the Windows service only. Verify sign-in and model readiness in Home. On macOS and Linux, Desktop supervises Runtime directly. |
| `local-development-cdp-configuration-conflict` | Nimi Home is already running this development App with different CDP flags | Stop the running App in Nimi Home, then resume the same registration with `pnpm dev -- --resume <selector>` and your target port instead of creating a duplicate registration. |

## The app cannot use its session {#session}

Always consume Runtime through `<nimi-shell>` and `waitForNimiShell()` from `@nimiplatform/app-shell`:

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

const shell = await waitForNimiShell();
const scope = shell.scope; // null until signed in and connected to Runtime
```

| Symptom | Likely Cause | Next Step |
| --- | --- | --- |
| `shell.scope` stays `null` | User is signed out, or signed in while Runtime is disconnected/recovering | Inspect `shell.snapshot.identity.status`, `shell.snapshot.runtime.status`, and `shell.snapshot.issue`. Render sign-in and Runtime connectivity as separate states; offer `shell.openCenter({ section: 'account' })`. |
| `principal-unauthorized` or rejected protected operation | Code constructed a standalone client (`createNimiClient({ appId, ... })`) directly inside an App, or `nimi.app.yaml` omits the required `app_access` domain | Use `shell.scope.client` (`NimiAppRuntimeClient`) instead of standalone gRPC clients, and verify `app_access` in `nimi.app.yaml` includes the required domain (for example, `runtime.consume` for AI calls). |
| Stale responses overwrite UI after sign-out or account switch | App kept observing old promises/streams instead of cancelling on `scope.signal` and `nimi:revoked` | Pass `AbortSignal.any([scope.signal, controller.signal])` to requests, clear drafts and cached lists on `nimi:revoked`, and reload state on `nimi:scope-change`. |

## A model is selected but the request fails {#model}

Distinguish three independent states in your UI: **configured** (slot points to a model/connector), **prepared** (local engine and weights verified on the PC), and **running** (active request succeeding).

| Symptom | Likely Cause | Next Step |
| --- | --- | --- |
| `AI_CONFIG_NOT_FOUND` or `slot.source === 'unset'` | The declared `slot_id` has no saved model binding and no compatible Account Default seed | Call `shell.openCenter({ section: 'models', slotId: 'main' })` (or click `<nimi-model-pill slot-id="main">`) so the user can pick a Local, Local Service (External Executor), or Cloud model. |
| Slot is configured, but execution fails with resource not ready | Local model weights are downloaded without a prepared Loadout, or the Cloud Connector key is missing/invalid | Open **Nimi Home → AI Capabilities** on the PC to finish preparing the Local Loadout, or verify credentials in **Nimi Home → Cloud Services**. Downloading weights alone does not mark a Loadout ready. |
| `EXTERNAL_EXECUTOR_NOT_FOUND` / `EXTERNAL_EXECUTOR_DISABLED` or External service unreachable | Configured External Executor (such as local Ollama or ComfyUI) is stopped, disabled, or unreachable | Verify the external service is running at its configured endpoint, then test and re-enable it in **Nimi Home** (see [Cloud Connectors & External Executors](/runtime/connectors-and-providers)). |
| Cloud models do not appear for a slot | `nimi.app.yaml` sets `local_only: true` or restricts `allowed_routes` on that `ai_slots` entry | Runtime enforces the manifest `local_only` floor even if runtime UI code calls `setDeclaredSlots()`. Update `nimi.app.yaml` only if cloud routing is genuinely appropriate for that feature. |
| Outbound text generation blocked (`AI_CONTENT_FILTER_BLOCKED`) | Prompt or tool arguments matched an outbound secret filter (e.g., PEM private key or GitHub PAT) on a cloud route | Display the structured `reasonCode` / `actionHint` from `extractNimiErrorFields(error)` while preserving the user's draft so they can remove sensitive text or switch to a local model. See [AI Risk Control](/runtime/ai-risk-control). |

## Web, Android or tunnel access fails {#remote}

| Observed State | Cause & Next Step |
| --- | --- |
| Signed out or expired login transaction | Restart sign-in from the App's official browser flow; verify the registered origin and callback URI match exactly. |
| No primary PC Runtime found | Bind the user's PC as primary in **Nimi Home** and confirm the binding on `https://nimi.ai/account`. |
| Stuck at `awaiting-pc-approval` | Tier-2 scopes (such as `remote.tunnel`, broader agent/integration domains, or `official_manager`) or a revised source require one-time approval in PC **Nimi Home → Connections & Access**. |
| Signed in, but WebRTC connection fails | Check that the PC is awake and bound as primary, remote access is enabled and the source is not paused in **Nimi Home → Connections & Access**, the Realm environment matches, the browser trusts your HTTPS certificate (for `--realm` / deployed Web), and a direct network path exists (see [Account & Session Auth](/runtime/account-and-session) for STUN-only direct networking). |
| `pc-app-tunnel` request returns `404` or `app-not-running` | Verify the exact path and HTTP method are declared in `nimi.app.yaml` under `remote_access.routes` (wildcards like `/api/*` and reserved prefixes like `/api/admin` are blocked). Check `shell.tunnelStatus` and enable per-installation remote wake in Home if you expect the PC App to wake on demand. |
| Connection dropped after submitting a durable Job | Never auto-replay `Submit`. Reconcile using your saved `clientSubmissionId` via `lookupSubmission` after reconnecting; see [Streaming & Async Jobs](/runtime/streaming). |
| Android `android-dev-scheme` rejected by official Realm | `android-dev-scheme` is restricted to explicit `--realm local` development. Use an OS-verified HTTPS App Link (`android-app-link`) for official Realm debug and release builds. See [Connect an Android App](/start/connect-android-app). |

## Installation, build or project checks fail {#build}

Run the built-in validation loop after pulling changes or upgrading packages:

```bash
pnpm install --frozen-lockfile
pnpm run sync
pnpm run check
pnpm run test
```

| `nimi-app check` Failure | Cause & Fix |
| --- | --- |
| `node_modules` staleness error | Installed `@nimiplatform/*` versions differ from `pnpm-lock.yaml`. Re-run `pnpm install` (do not hand-edit files under `node_modules`). |
| Retired manifest field or file rejected | `nimi.app.yaml` still uses v1 keys (`platform`, `storage`, `version`, `metadata.readme`, `required_standardized_feature_refs`) or `.nimi/config/build-profile.yaml` still exists. Migrate to `schema_version: 2` (`carriers`, inline `build`, `ai_slots`, `locales`). See [Build Apps](/build/). |
| AST error on `<nimi-model-pill>` | Used HTML `slot="main"` instead of `slot-id="main"`, or referenced a `slot-id` not declared in `nimi.app.yaml`. |
| AST error importing `@nimiplatform/app-shell/runtime` | `managed-web` and `web` apps must never import `@nimiplatform/app-shell/runtime` or `@nimiplatform/app-shell/mobile`; import only `@nimiplatform/app-shell` and mount `<nimi-shell>` via `nimiAppVitePlugin()`. |
| AST error importing retired Kit/SDK symbols | Removed imports such as `ModelConfigAIConfigSurface`, `AppModelConfigSurface`, `@nimiplatform/kit/auth/app`, or `@nimiplatform/sdk/ai-runner` are blocked in ordinary Apps. Use Nimi Center (`shell.openCenter(...)`) and `@nimiplatform/sdk/ai`. |
| `--production` check rejects local `.tgz` or `workspace:*` | Replace local tarball overrides or workspace links in `package.json` / `pnpm-workspace.yaml` with published npm registry ranges before running production checks, Storefront packing, or Hosted Web releases. |

## Source Basis

- [`app-tools/scripts/dev-shell.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/scripts/dev-shell.mjs)
- [`runtime/cmd/nimi/runtime_health_commands.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/cmd/nimi/runtime_health_commands.go)
- [`scripts/dev-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/scripts/dev-app.mjs)
- [`packages/app-shell/src/core/app-session.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/app-session.ts)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`.nimi/spec/runtime/service-operations.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/service-operations.authority.yaml)

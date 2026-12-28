# Local Development Guide

Use this checkout to change Nimi itself or run a matching development host on Apple Silicon macOS or Windows x64.

| What are you working on? | Where to start |
| --- | --- |
| An independent app | [Check Home and the toolchain](https://docs.nimi.ai/start/install), then [create a starter](https://docs.nimi.ai/start/create-an-app) or [connect your repository](https://docs.nimi.ai/build/#adopt). With a compatible Home you can skip the monorepo build. |
| A source build of Home, Runtime or a shared package | [Prepare the checkout](#2-prerequisites--initial-setup), then [check for an existing host](#3-check-reuse-before-launching-pnpm-doctordev) before starting processes. |
| An existing checkout | Find the [development command](#4-development-commands-matrix) for the component and check the Realm environment before signing in. |
| A guide or tutorial | Official `docs.nimi.ai` authoring lives in `nimi-creative`. In this checkout, verify runnable `examples/`, the [engineering basis](config/docs-engineering-basis.json) and `pnpm check:docs-source`. See [documentation checks](TESTING.md). |

**Official Realm is the default.** Actions with official accounts can read and change real cloud data. When using an isolated local Realm stack, select `--realm local` explicitly.

## 1. Repository Map

### Core Services, Libraries & Tooling

| Module | Directory | Stack | Responsibility |
| :--- | :--- | :--- | :--- |
| **Runtime** | `runtime/` | Go | Local PC AI daemon (`nimi`) and CLI for local/cloud AI execution, provider connectors, machine Loadouts, slot-addressed `AIConfig`, `LocalAgent` lifecycle, conversations and autonomous life, App-private storage, protected local sessions, and direct WebRTC remote access. |
| **Cognition** | `nimi-cognition/` | Go | In-process library embedded behind Runtime's typed bridge; sole canonical owner of `LocalAgent` long-term Memory and snapshot-bound typed Agent Source retrieval (Knowledge is inactive in V1). |
| **Proto** | `proto/` | Protocol Buffers | Canonical gRPC/Protobuf wire contracts (`proto/runtime/v1/*.proto`). |
| **TypeScript SDK** | `sdks/typescript/` | TypeScript | Sole maintained public SDK (`@nimiplatform/sdk`) and Vercel AI SDK 7 adapter (`@nimiplatform/sdk-adapter-vercel-ai`). |
| **App Shell** | `packages/app-shell/` | TypeScript | Zero-framework Shadow DOM platform shell (`@nimiplatform/app-shell`): `<nimi-shell>`, Nimi Center, status/model pills, `pc-app-tunnel` preload bridge, and Android Capacitor mobile session. |
| **Home Shell UI** | `packages/home-shell-ui/` | TypeScript + React | Private shared UI primitives for Desktop Home and Nimi Home Web. |
| **Storefront UI** | `packages/storefront-ui/` | TypeScript + React | Private shared Storefront v2 components consumed by Desktop Home and Nimi Home Web. |
| **Kit** | `kit/` | TypeScript + React + Rust | Optional React 19 UI/feature toolkit (`@nimiplatform/kit`), design system (`DESIGN.md` / `kit/DESIGN.md`), and Rust/NAPI protected-local & reverse-bidi tunnel carrier (`kit/shell/protected-local*`). |
| **App Tools** | `app-tools/` | TypeScript / Node.js | Public App authoring CLI (`nimi-app`) and Vite plugin (`@nimiplatform/app-tools`). |
| **CLI Launcher** | `npm-packages/` | Node.js | Source for the [npm launcher](npm-packages/nimi/README.md). Use the [desktop installer](https://nimi.ai/download) for the product or `pnpm runtime:cmd -- version` for the source CLI. |
| **Examples** | `examples/` | TypeScript / Shell | Runnable App, SDK, integration, and remote-client reference examples. |
| **Foundational Texts & Docs Basis** | `PHILOSOPHY*.md`, `VISION*.md`, `config/docs-engineering-basis.json` | Markdown / JSON | Original Philosophy and Vision texts plus engineering source/authority basis exported to `nimi-creative` (`docs.nimi.ai` authoring lives in `nimi-creative`). |
| **Canonical Authority** | `.nimi/spec/` | YAML or Markdown (`nimicoding`) | Canonical product semantics and cross-domain ownership rules. |

### Applications & Edge Services

| Application | Directory | Carriers / Target | Role |
| :--- | :--- | :--- | :--- |
| **Desktop Home** | `apps/desktop/` | Electron (macOS arm64, Windows x64) | Installed PC Nimi Home host, shared `managed-web` App carrier host, and local native App supervisor. |
| **Harness** | `apps/harness/` | `native` (Electron + `utilityProcess`) | Built-in PC workbench and approval console. Select **Open workbench** in Desktop Home. |
| **Nimi Lab** | `apps/lab/` | `native`, `web` | Local development workbench for testing multimodal capabilities. |
| **Account Web & Portal Edge** | `apps/web/` | Cloudflare Pages (`nimi.ai`) | Trusted Nimi Home Web (`/account`), browser auth/OAuth confirmation, edge routing (`_worker.js`), `APP_HOST` catalog bindings, and composition with `nimi-creative` public Web artifacts. |
| **Hosted Web** | `apps/hosted-web/` | Cloudflare Worker (`*.nimi.xyz`) | Immutable ZIP32 Hosted Web App delivery, HTMLRewriter shell injection, preview sandbox (`sandbox.nimi.xyz`), and storefront media (`media.nimi.ai`). |
| **Install Gateway** | `apps/install-gateway/` | Cloudflare Worker (`install.nimi.ai`) | Signed update feeds and installer distribution gateway. |

Zhiyu (织羽), Nimi Avatar and [Utopia](https://github.com/nimiplatform/nimiapp-utopia) are independent projects for companion chat, appearance and daily life. Run each project's development and test commands from its own checkout. Home can open companion conversations on its own.

---

## 2. Prerequisites & Initial Setup

Install the required toolchain:

- **Node.js**: `>= 24.24.0 < 25` (Node 24 LTS; matches `.node-version`)
- **pnpm**: `10.34.9` (matches root `packageManager`)
- **Go**: `>= 1.26.12` (matches `runtime/go.mod` and `nimi-cognition/go.mod`)
- **Git**

Optional tools (needed only when editing those areas):

- **Rust, Cargo and a native linker** are required to launch Desktop Home from source, run Harness tests or build the `kit/shell/protected-local*` crates. Use the version in [rust-toolchain.toml](rust-toolchain.toml).
- **Buf CLI**: Required when modifying `proto/` schemas (`pnpm proto:generate`, `pnpm proto:lint`).

Verify versions:

```bash
node -v
pnpm -v
go version
```

### Install Dependencies & Prepare Workspace Surfaces

```bash
pnpm install --frozen-lockfile
pnpm dev:prepare
pnpm --filter @nimiplatform/app-shell build
```

After pulling dependency changes, run `pnpm install --frozen-lockfile`. `pnpm dev:prepare` builds the watched workspace surfaces (`@nimiplatform/sdk` and `@nimiplatform/kit`) only—run `pnpm --filter @nimiplatform/app-shell build` as well whenever you need fresh build outputs for `@nimiplatform/app-shell` before starting Home, launching Apps, or running filtered checks. Run `pnpm build` to verify the default workspace app builds (`install-gateway`, `desktop`, `web`, `lab`).

### Optional `.env` Configuration

Source development targets the official Realm by default—no `.env` file is required. To override defaults, copy [.env.example](.env.example) to `.env` (never commit `.env`):

```bash
NIMI_DEV_REALM=official
```

- `NIMI_DEV_REALM`: `official` (default) or `local`. CLI `--realm` always takes precedence.
- `NIMI_DEV_REALM_DIR`: Optional path to a local Realm workspace exposing `dev:infra`, `dev:api`, and `dev:realtime` scripts (used only in `local` mode).
- Default local Realm endpoints when `--realm local` is active: API `http://127.0.0.1:3002`, Realtime `http://127.0.0.1:3003`, Web login `http://localhost:3000`.
- To test first use of **nimi**, supply the same public `VITE_NIMI_HOME_CHARACTER_SOURCE` to both Home builds. Use the JSON-encoded `sourceRef` from the approved Realm character, including its world and source hash. Without it Home keeps the question and lets you choose a different partner. [Account Web](apps/web/README.md) also requires a reviewed HTTPS consumption source.

---

## 3. Check Reuse Before Launching (`pnpm doctor:dev`)

Only one Runtime runs on a machine at a time. Run a read-only diagnostic from the repository root before starting a new source session:

```bash
pnpm doctor:dev -- --host installed --realm official
pnpm doctor:dev -- --host source --realm official
pnpm doctor:dev -- --host source --realm local
```

Compare the requested and observed host, Realm name, API origin and environment ID. Add `--json` for the full `requested`, `observed` and `reuse.state` fields. HTTP probes only check reachability. SDK and Kit freshness checks apply to source development.

The command can return a nonzero exit code before Home or Runtime starts. Read the individual checks and reuse decision before launching or stopping anything.

| `reuse.state` | Next Action |
| :--- | :--- |
| `reusable` | The active source Runtime matches your requested Realm. Continue in the existing Home window, or launch Home with the same `--realm` if only Runtime is running. To test newly edited Go code in `runtime/` or `nimi-cognition/`, coordinate a Runtime restart first. |
| `conflict` | An incompatible Runtime target is active. Coordinate with whoever started it before stopping and switching. |
| `unknown` | Inspect the reported reason. If no active Runtime is running, start your target; if one is starting or belongs to a fixed service without Realm details, check the owning terminal and Home window. |

---

## 4. Development Commands Matrix

| Command | Purpose | Notes |
| :--- | :--- | :--- |
| `pnpm dev:desktop` | Launch Desktop Home + source Runtime against official Realm | Equivalent to `pnpm dev:desktop -- --realm official` on a fresh workspace. |
| `pnpm dev:desktop -- --realm local` | Launch Desktop Home + source Runtime against local Realm | Reuses or starts local API (`3002`), Realtime (`3003`), and Web (`3000`). |
| `pnpm dev:runtime` | Run Go Runtime supervisor in the foreground | Useful for reading Go logs directly; start Home with the matching `--realm` to reuse it. |
| `pnpm dev:harness` | Launch a separate Harness development registration for renderer iteration | Requires a running, signed-in Desktop Home with Developer Mode enabled. |
| `pnpm dev:lab` | Launch Nimi Lab supervised by active Desktop Home | Requires a running, signed-in Desktop Home with Developer Mode enabled. |
| `pnpm dev:web` | Launch `apps/web` (Nimi Home Web & auth dev server) | Serves `/login` and `/account` at `http://127.0.0.1:3000`. To preview the public site as well, [compose the portal with the pinned Creative artifact](apps/web/DEPLOYMENT.md#composing--previewing-locally) before running `pnpm --filter @nimiplatform/web preview:composed`. |
| `pnpm kit:preview` | Launch `@nimiplatform/kit` component preview | Visual inspection for shared React 19 UI primitives. |
| `pnpm dev` (inside an external App repo) | Launch a third-party `managed-web` or `native` App | Requires a matching signed-in Nimi Home with **Developer Mode** enabled. |

On first launch of a source Desktop Home, pick a `dataRoot` directory and complete browser sign-in. To reopen the original Electron project with its stored data, run `pnpm exec nimi-app dev --list-registrations` in that checkout and then `pnpm exec nimi-app dev --resume <selector>`. Refresh the selector after Home restarts.

Each environment allows one active development project per App. If you intend to switch directories, check the previous project and any data you need to keep. In Home, select that development entry and confirm **Remove registration** before starting the new project. This stops the old run and leaves its project files in place. The new registration gets its own identity and access grants. A matching App ID does not transfer access to earlier saves.

Installed packages have a separate lifecycle. To switch between a verified package and a local import, uninstall the current package first. Updates from the same source can proceed in place. Uninstalling an App leaves the development registration alone.

### Web & Mobile Remote Clients

The Electron supervisor and CDP flags apply only to desktop carriers. Browser and Android clients connect directly to an account-bound primary PC Runtime over WebRTC without a local Runtime on the client device:

- For **Web** (`web`), use `pnpm exec nimi-app dev --platform web` for same-machine HTTP/WebRTC. For a Realm-backed HTTPS run, add `--realm official` or `--realm local`. Check that the selected environment admits the exact origin, redirect URI and client ID from the App manifest. Supply the matching trusted certificate and key as described in [App Tools](app-tools/README.md). Sign in and confirm the source in Home on the primary PC.
- **Hosted Web & Install Gateway**: See [apps/hosted-web/README.md](apps/hosted-web/README.md) and [apps/install-gateway/README.md](apps/install-gateway/README.md).
- **Android carrier (`mobile`)**: Uses `@nimiplatform/app-shell/mobile` (`NimiAppAccessPlugin.java`) and `nimi-app dev --platform mobile`. Do not reuse Desktop registration selectors to spoof a native session.

---

## 5. CDP Debugging Ports

The three Electron launchers below enable Chrome DevTools Protocol (CDP) on `127.0.0.1` by default.

| App | Default CDP Port |
| :--- | :---: |
| **Desktop Home** (`pnpm dev:desktop`) | `9333` |
| **Nimi Lab** (`pnpm dev:lab`) | `9335` |
| **Harness development registration** (`pnpm dev:harness`) | `9337` |

- Override port: `pnpm dev:lab --cdp-port 19468`
- Disable CDP: `pnpm dev:desktop --no-cdp`

If a fixed default port is occupied, startup fails closed rather than silently picking another port. External Electron Apps started with `nimi-app dev` print a dynamic port by default. A project can set `NIMI_APP_DEV_CDP_PORT` in its `.env`. The explicit `--cdp-port` flag takes precedence.

---

## 6. Hot Reload Behavior

| Changed Area | Live Response | Notes |
| :--- | :--- | :--- |
| **Desktop Renderer** | Vite HMR | Fast in-window updates. |
| **Desktop Main / Preload** | Manual restart | Restart `pnpm dev:desktop` to rebuild Home’s Electron host and preload. |
| **App Renderer** | Vite HMR | Updates live inside the supervised window. |
| **Native App `src-electron`** | Debounced rebuild | Safely restarts the App's Electron host process. |
| **Runtime / Cognition Go** | Manual restart | Stop and restart `pnpm dev:runtime` (or `pnpm dev:desktop`). |
| **SDK / Kit** | Auto-watch rebuild | Watched by `dev:prepare:watch` when launching Desktop from source; run `pnpm dev:prepare` for one-shot builds. |
| **App Shell (`@nimiplatform/app-shell`)** | Manual rebuild | Not built or watched by `pnpm dev:prepare` / `pnpm dev:prepare:watch`; run `pnpm --filter @nimiplatform/app-shell build` after edits and restart affected dev servers. |

---

## 7. Switching Environments, Shutdown & State Ownership

### Clean Shutdown

1. Stop supervised App terminals first with `Ctrl+C` and wait for `stopped` if you need clean stop receipts.
2. Stop `pnpm dev:desktop` with a single `Ctrl+C` so the launcher closes supervised dev Apps and tears down the Runtime/services it started.
3. If you started `pnpm dev:runtime` separately, stop it in its own terminal. Wait for the previous process to exit before launching a new target.
4. Dev service logs are written under `.nimi/local/dev-services/`.

### What Switching Realms or Hosts Affects

| State | Ownership & Switch Behavior |
| :--- | :--- |
| **Realm & Account Credentials** | Realm owns cloud identity and records. Runtime stores OS-user-scoped sign-in custody alongside the API origin and Realm environment ID. A mismatched origin clears stale credentials and prompts fresh sign-in. |
| **Source Installation Identity** | `RuntimeLocalDevelopment/official` and `RuntimeLocalDevelopment/local` each keep their own `runtime/installation.json`, `.nimi/nimi.json` (installation ID and `dataRoot`), and `runtime/local-development.db`. **Two different local Realm deployments share the `local` directory** even if you change URLs or `NIMI_DEV_REALM_ENVIRONMENT_ID`. |
| **Primary Runtime Binding** | Realm tracks an account's primary Runtime host; local attestation keys are scoped by installation ID, OS user, Realm environment ID, and account ID. Re-initializing changes which host remote Web/Android clients connect to. |
| **App Registrations, Storage & Sessions** | Registrations are scoped by host installation ID and OS user. Restarting Runtime requires a fresh session; reusing the same account and registration reconnects to App-private managed storage. |
| **Shared `dataRoot`** | Installed and source builds can sequentially share one `dataRoot` for downloaded models, engines, dependencies, and verified App packages (`core/` for installed builds, `dev/official/` or `dev/local/` for source builds). Per-environment model selection, registrations, and grants remain isolated. |

---

## 8. App Authoring Contract (`nimi.app.yaml` v2)

Nimi Apps declare their intent in a single root `nimi.app.yaml` (`schema_version: 2`), with `package.json` as the sole version source:

- **Default carrier (`managed-web`)** — A static web app runs in a Nimi-owned sandboxed Electron child process (`desktop-universal`) without third-party main-process code. Mount `<nimi-shell>` as an empty sibling of your App root. Configure `nimiAppVitePlugin()` from `@nimiplatform/app-tools/vite`. Use `waitForNimiShell()` from `@nimiplatform/app-shell` to wait for the shell.
  - When the user invokes an AI action, use `const gate = await requireNimiRuntime({ action: 'ai', slotId: 'main' })`. When `gate.ok` is true, use `gate.scope.client` and observe `gate.scope.signal` as in the [starter](app-tools/templates/default-starter/src/main.ts). Keep provider API keys and model IDs out of App code.
  - Declare semantic `ai_slots` (for example `slot_id: main` mapped to `text.generate`) and let users configure them in **Nimi Center** (`shell.openCenter({ section: 'models', slotId: 'main' })`) or an optional `<nimi-model-pill slot-id="main">`.
  - Keep canonical English user documentation in `NIMI_APP.md` (with optional `NIMI_APP.<lang>.md` translations; `NIMI_APP.en.md` is forbidden).
- **Native Electron carrier (`native`)**: Choose `--carrier native` only when the App genuinely needs its own Electron main process (`src-electron/`). Native renderers import `@nimiplatform/app-shell/runtime` and bridge through `@nimiplatform/kit`.
- **Web (`web`) & Mobile (`mobile`) carriers**: `web` targets Hosted Web (`*.nimi.xyz`) or standalone HTTPS origins (with optional `pc-app-tunnel` route allowlists); `mobile` targets Android Capacitor using `@nimiplatform/app-shell/mobile`.

Retired v1 scaffold files (`.nimi/app-scaffold/intent.json`, `.nimi/config/app-identity.yaml`, `.nimi/admission/submission.yaml`) fail closed. See [app-tools/README.md](app-tools/README.md) and [examples/](examples/) for complete v2 examples.

---

## 9. Daily Checks, Packaging & Local Acceptance

### Everyday Engineering Checks

Choose checks for your change. Run type checks on the affected package.

```bash
pnpm lint
pnpm test
pnpm --filter @nimiplatform/desktop typecheck
pnpm --filter @nimiplatform/sdk test
pnpm --filter @nimiplatform/app-shell test
pnpm proto:lint
pnpm proto:drift-check
pnpm spec:authority:check
```

See [TESTING.md](TESTING.md) for the complete component verification matrix.

### Local Installer & Package Verification

- **Complete macOS product installer** — `pnpm build:macos:release` requires signing and notarization credentials. Locally built and downloaded signed packages share an installation slot.
- **Complete Windows product installer** — `pnpm build:windows:product`. Check [build and acceptance prerequisites](scripts/release/PRODUCT-RELEASE.md) for both operating systems. For a public upgrade, follow the instructions on the relevant [product release](https://github.com/nimiplatform/nimi/releases) before changing the existing installation.
- **Independent `managed-web` App** — run these commands inside the initialized App repository for a local `.nimiapp` bundle.
  ```bash
  pnpm exec nimi-app check
  pnpm exec nimi-app build --target desktop-universal
  pnpm exec nimi-app pack --target desktop-universal --production
  ```
  For `native` Apps, use `--target macos-aarch64` or `--target windows-x86_64` on the matching OS. Before public release, ensure dependencies resolve from the public registry (no local `.tgz` overrides) and run `check --production` and `build --production`.

---

## 10. Architectural Rules & AI Assistant Navigation

- Never import `runtime/internal/**` from `apps/desktop` or `apps/web`.
- Keep `sdks/` independent from Realm and Runtime internals; never bypass Runtime with App-owned Realm REST calls or provider API keys.
- Treat `.nimi/spec/**` as canonical product authority; verify edits with `pnpm spec:authority:check`.
- Apply every `AGENTS.md` from the repository root down to the directory you edit. For quick module orientation, see [AGENTS.md](AGENTS.md), [apps/desktop/context.md](apps/desktop/context.md), [runtime/context.md](runtime/context.md), and [app-tools/README.md#working-with-an-ai-coding-assistant](app-tools/README.md#working-with-an-ai-coding-assistant).

---

## 11. Troubleshooting

### Check the Right Layer First

| Layer | Where to Inspect |
| :--- | :--- |
| **Dev processes & Runtime startup** | Foreground terminal output and `.nimi/local/dev-services/` logs. |
| **Home sign-in & Runtime connection** | Desktop Home window (`dataRoot` selected, Runtime connected, browser sign-in completed). |
| **App Access** | Target App's session status after launching from Home or `pnpm dev` (**Developer Mode** enables local launch only; it does not grant permissions). |
| **AI Execution** | Confirm a ready local Loadout or Cloud Connector in Nimi Home, assign it to the App's `ai_slots` in Nimi Center, and run a live request. |

### Common Issues

- **One native App reports `runtime-service-untrusted` before sign-in during source development.**
  If Home and other Apps work, check the App's installed Kit against the source native binding.
  Kit 0.26 checks for retired Utopia methods even in Apps that never used them.
  For the 0.27 binding, align the App's SDK, Kit and App Shell across all importers,
  install the matching dependencies, then rebuild the host, preload and renderer together.
  Run `pnpm exec nimi-app check`, then use `pnpm exec nimi-app dev --list-registrations`
  and `pnpm exec nimi-app dev --resume <selector>` to reopen the original project.
  A new registration cannot fix a binding mismatch. Keep the existing data and trust checks.
- **Runtime config or Go edits did not take effect**: Runtime runs as a persistent process; restart `pnpm dev:runtime` or `pnpm dev:desktop` to load new binaries or configuration.
- **Credential or connection errors on AI calls**: Verify Home sign-in, confirm the Connector (cloud) or Loadout/engine dependencies (local) are ready in Nimi Home, and confirm the target slot is configured in Nimi Center.
- **Using `nimi health` / `nimi doctor` via `pnpm runtime:cmd`**:
  ```bash
  pnpm runtime:cmd -- health --json
  pnpm runtime:cmd -- doctor --json
  ```
  Service-control health checks target installed fixed system services (currently Windows service builds). They do not inspect the source `dev:runtime` supervisor and fail closed on systems without a fixed service controller (including macOS).
- **Pre-release local SQLite schema drift**:
  - `unsupported canonical_registration … constraint`: Stop Runtime and preview the affected registration DB with `pnpm runtime:repair-app-source-schema --db <absolute-db-path>`.
  - If an older `memory.db` reports a missing AIConfig column, stop Runtime and keep the original data root intact. Check the failing schema against the target Runtime before any repair. The old pre-slot conversion cannot produce current per-slot records. Do not run it on the database.

<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-scaf-004","rule.nimi.platform.app-ecosystem.p-napp-042a"],"sources":["app-tools/bin/nimi-app.mjs","app-tools/lib/app-scaffold.mjs","app-tools/lib/vite-plugin.d.mts","app-tools/README.md"]} -->

# `nimi-app` CLI and Vite Plugin Reference

To [start a new App](/start/create-an-app), run the versioned `create` command below. For [an existing project](/build/#adopt), preview the changes with `pnpm exec nimi-app init --adopt --dry-run --json` before adopting it.

Use `pnpm exec nimi-app <command>` inside a project with `@nimiplatform/app-tools` installed. `nimiAppVitePlugin()` connects the Vite build and dev server to the App manifest. To publish, follow the [desktop](/ship/desktop) or [Web and mobile](/ship/web-and-mobile) guide.

## CLI commands overview

| Command | Purpose |
| --- | --- |
| `create` | Generates a minimal `@nimiplatform/app-shell` starter (`nimi.app.yaml` v2, `NIMI_APP.md`, `index.html`, `src/main.ts`, `vite.config.ts`). |
| `init` | Materializes managed workflows, `.agents/skills/nimi-app-lifecycle/SKILL.md`, the managed `AGENTS.md` block, and `.nimi/app-scaffold/lock.json` (or adopts an existing App via `--adopt`). |
| `sync` | Refreshes managed workflows and guidance and fills missing dependency declarations while preserving your App's code, `LICENSE`, `NIMI_APP.md`, Nimi registry ranges, and author fields in `nimi.app.yaml`. |
| `check` | Validates `nimi.app.yaml` v2, AST rules (carrier import boundaries, `<nimi-model-pill slot-id>`, retired Kit/SDK bans, `ai_slots`, `surface_tone`, tunnel route safety), `node_modules` lockfile freshness, and release or Storefront v2 gates. |
| `dev` | Runs Desktop-supervised Electron (`managed-web` / `native`), zero-TLS local HTTP/WebRTC Web dev (`--platform web`), Realm HTTPS Web dev (`--platform web --realm official\|local`), or mobile dev (`--platform mobile`). |
| `test` | Runs the test command from `nimi.app.yaml` `build.test_command` or `package.json` (`test:app` / `test`; optional for `native`). |
| `build` | Builds the selected target (`desktop-universal`, `windows-x86_64`, `macos-aarch64`, or `web`). |
| `pack` | Packages deterministic `.nimiapp` desktop archives (`--target` / `--aggregate`) or Storefront v2 bundles (`--storefront --rev <int>`). |

## AI lifecycle skill & Nimi Coding boundary {#ai-guidance}

- **Discovering the packaged Skill before `init`**: Running `nimi-app --help` (including via `pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app --help`) prints the exact local path to the packaged 15-file `nimi-app-lifecycle` Skill (`SKILL.md` + `references/*.md`). AI coding agents should read that guide **before** running `create` or `init --adopt`. See [AI Coding Agent Bootstrap](/agent) and [Develop a Nimi App with AI](/start/develop-with-ai).
- **What `init` and `sync` write**: Both commands materialize `.agents/skills/nimi-app-lifecycle/` and the marked App Tools guidance block inside `AGENTS.md`. Keep your own App-specific instructions outside those managed sections so future `sync` runs preserve them.
- **Role of `@nimiplatform/nimi-coding`**: `@nimiplatform/nimi-coding` is a small project-engineering dependency invoked automatically by App Tools during `init`, `sync`, and `check` (`nimicoding sync --apply` / `--check`) to keep managed guidance consistent. It is **not** a replacement for your AI coding agent (Claude Code, Codex, Cursor, Antigravity, etc.), and App developers do not need to run `nimicoding` manually.

## Command signatures and flags

### `nimi-app create`

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app create \
  [--dir <path>] [--profile standalone] \
  [--carrier managed-web|native|web[,...]] \
  [--app-id <dotted.id>] [--version <semver>] [--title <title>] \
  [--package-name <name>] [--author <person-or-team>] [--json]
```

- The default `managed-web` project runs in the Nimi desktop host without requiring React or a custom Electron main process.
- Pass `--carrier native` to generate an Electron main/preload host (`src-electron/`, `@nimiplatform/kit`, `@nimiplatform/app-shell/runtime`).
- Combine carriers with commas (e.g. `--carrier managed-web,web`). When run interactively in a TTY without flags, `create` prompts for missing fields and asks for confirmation.

### `nimi-app init` and `nimi-app sync`

```bash
nimi-app init [--adopt [--input <json-path>]] [--dry-run] [--dir <path>] [--json]
nimi-app sync [--dry-run] [--dir <path>] [--json]
```

- New Apps follow: `create` -> `pnpm install` -> `pnpm exec nimi-app init` -> `pnpm exec nimi-app sync` -> `pnpm exec nimi-app check`.
- First-time adoption of an existing App prepares `NIMI_APP.md` and scripts, previews `init --adopt --dry-run --json`, installs project-local `@nimiplatform/nimi-coding` (used internally by App Tools to manage App guidance—App developers do not need to run `nimicoding` manually), and applies `init --adopt`.

### `nimi-app check`

```bash
nimi-app check [--dir <path>] [--production] [--storefront] [--json]
```

- Always verifies `node_modules/.pnpm/lock.yaml` and installed `node_modules/@nimiplatform/*/package.json` versions against `pnpm-lock.yaml` (both registry and local `.tgz` overrides).
- **`--production`**: Hard-blocks local `.tgz` overrides in `pnpm-workspace.yaml` and checks release readiness (remind: configure GitHub `NIMI_REPOSITORY_ADMIN_TOKEN`, immutable Releases, and protected `v*` / `web-v*` / `storefront-*-v*` tag rulesets).
- **`--storefront`**: Validates `metadata.storefront` (`schema_version: 2`) and localized media assets.

### `nimi-app dev`

```bash
nimi-app dev [--dir <path>] [--platform desktop|web|mobile] \
  [--port <1024..65535>] [--realm official|local] [--shell electron] \
  [--list-registrations | --resume <selector> | --new-registration] \
  [--cdp-port <1024..65535> | --no-cdp]
```

- **Desktop (`managed-web` / `native`)**: Requires signed-in Nimi Home with Developer Mode enabled. Electron CDP defaults to an automatically selected loopback port (`--cdp-port` overrides; `NIMI_APP_DEV_CDP_PORT` in `.env` sets a stable project default; `--no-cdp` disables). Use `--list-registrations` and `--resume <selector>` to reuse an existing registration.
- **Web (`--platform web`)**: Starts zero-TLS same-machine HTTP/WebRTC dev (`web-local-dev.mjs`) on `--port` (inline SSR authorize page with strict CSP, fails closed `404` on unmatched `/api/*`). Pass `--realm official` or `--realm local` for Realm-backed HTTPS dev, supplying `NIMI_WEB_TLS_KEY` and `NIMI_WEB_TLS_CERT` via process environment variables or Vite's `loadEnv(...)` passed into `nimiAppVitePlugin({ env })` (a plain `.env.local` file is not auto-loaded; see [Connect a Web App](/start/connect-web-app#https)).
- **Mobile (`--platform mobile`)**: Executes `local_development.mobile.command` declared in `nimi.app.yaml`.

### `nimi-app test`, `build`, and `pack`

```bash
nimi-app test [--dir <path>] [--json]
nimi-app build [--dir <path>] [--target <target-id>] [--production] [--json]
nimi-app pack [--dir <path>] \
  (--target <target-id> [--production] | --aggregate | --storefront --rev <int> [--production]) \
  [--json]
```

- Valid `--target` values: `desktop-universal` (`managed-web`), `windows-x86_64` and `macos-aarch64` (`native`), and `web`.
- **Local `.tgz` override policy**: Complete `.tgz` overrides in `pnpm-workspace.yaml` are allowed in `dev` and local `pack --target <t> --production` for local import testing, and hard-blocked in `check --production`, `build --production`, `check/pack --storefront --production`, and `web-release`.
- `--aggregate` combines built target packages and cannot be paired with `--target` or `--production`.

### Testing local package archives {#local-archives}

When testing unpublished builds of Nimi packages in a standalone project, point `pnpm-workspace.yaml` to the complete set of `.tgz` archives (include matching Kit and platform-specific `protected-local` archives for `native` hosts), then re-run `pnpm install`:

```yaml
packages:
  - .
overrides:
  '@nimiplatform/app-tools': file:../nimi-packages/nimiplatform-app-tools-0.17.0.tgz
  '@nimiplatform/app-shell': file:../nimi-packages/nimiplatform-app-shell-0.26.0.tgz
  '@nimiplatform/sdk': file:../nimi-packages/nimiplatform-sdk-0.26.0.tgz
```

Restore published npm ranges before running `check --production`, `build --production`, Storefront validation, or Hosted Web release builds.

## `nimiAppVitePlugin()` reference

Import `nimiAppVitePlugin` from `@nimiplatform/app-tools/vite`:

```ts
import { defineConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig({
  base: './',
  plugins: [nimiAppVitePlugin()],
  build: { outDir: 'dist/renderer', emptyOutDir: true },
});
```

### Options (`NimiAppVitePluginOptions`)

| Option | Type | Role |
| --- | --- | --- |
| `root` | `string` | Optional project root containing `nimi.app.yaml`. |
| `env` | `Record<string, string \| undefined>` | Optional environment override map. |
| `release` | `boolean` | Enables Hosted Web release bundle emission (`nimi-web-bundle.json`, canonical `shell_bootstrap`, blocks `__nimi/**` and `_releases/**/*.html`). |
| `credentialMode` | `'same-origin-cookie'` | Configures Hosted Web same-origin credential mode. |
| `shellDistDir` | `string` | Explicit path to `@nimiplatform/app-shell` browser assets. |
| `injectShell` | `boolean` | Controls dev HTML bootstrap injection. |

### Behavior in `vite` dev server

- Injects XSS-escaped `#nimi-shell-bootstrap` JSON derived from `nimi.app.yaml` (`ai_slots`, `surface_tone`, `access_mode`, `remote_access`).
- Serves `/__nimi/shell/dev/shell.js` (and lazy `/__nimi/shell/dev/agent-center.js`) for `web` and `managed-web` carriers, plus blocking `/__nimi/shell/dev/shell-preload.js` when `remote_access.mode: pc-app-tunnel` is configured (no Service Worker).
- Fails closed with HTTP `404` on all other `/__nimi/*` routes and unmatched `/api/*` requests.
- Custom Express or Next.js servers can mount `createNimiLocalWebDevServer({ root })` from `@nimiplatform/app-tools/web/server` before their own routes.

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/lib/app-scaffold.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-scaffold.mjs)
- [`app-tools/lib/vite-plugin.d.mts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/vite-plugin.d.mts)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)

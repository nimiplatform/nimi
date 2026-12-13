<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["app-tools/lib/app-manifest-v2.mjs","app-tools/lib/app-ast-checks.mjs","app-tools/README.md","app-tools/skills/nimi-app-lifecycle/references/adapt.md"]} -->

# Add Nimi to your app

Start with one result a user can see. For example, a subtitle editor can send a recording to the user's speech model and bring the timed captions back into its own timeline. Keep your editor, accounts, storage, exports and undo history. Nimi handles the model connection.

## Connect an existing project {#adopt}

For a new project, [run the starter](/start/create-an-app). For a project already initialized with App Tools, [use sync](#sync).

### Choose one task to preserve

Run it once before making changes. Keep a sample input and the output you expect. If your editor needs timestamps, check the selected model and [capability](/reference/capabilities) can produce them. A transcript alone won't put captions in the right place.

### Prepare your repo

1. Choose the [environment](#carriers) that already fits the product. Install the [matching packages](/start/install#packages) in the app project. Use `@nimiplatform/sdk` and `@nimiplatform/app-shell`, plus `@nimiplatform/kit` for a native Electron host. Add `@nimiplatform/app-tools` and `@nimiplatform/nimi-coding` as development dependencies.
2. Set the version in `package.json`. Define your real development, build and test scripts. The manifest's build and test commands should run the app's own tools without calling the corresponding `nimi-app` wrapper recursively.
3. Write the [v2 manifest](/reference/manifest) in `nimi.app.yaml`. Include the carriers, English name and summary, minimum access, model slots, storage policy, local development settings and build commands. Add a root [`NIMI_APP.md` for users](/ship/).
4. Preview the files and dependencies App Tools will manage.

```bash
pnpm exec nimi-app init --adopt --dry-run --json
```

Review the proposed workflows and instructions. If you supplied a JSON file containing `{ "manifest": { ... } }` instead of a manifest on disk, add `--input <json-path>` to both the preview and the adoption command. Make sure the project's Nimi Coding dependency is installed before applying.

```bash
pnpm exec nimi-app init --adopt
pnpm install
pnpm exec nimi-app sync
pnpm exec nimi-app check
```

Adoption installs managed guidance in `.agents/skills/nimi-app-lifecycle/` and a marked section of `AGENTS.md`, plus applicable release workflows. It preserves your product code, host and license and creates no new scaffold lock.

### Connect the user action

Mount [App Shell](/build/app-shell) once. For a Vite frontend, register `nimiAppVitePlugin()`. Let users choose a model for your declared slot in Nimi Center. When the session is connected, get the client from `shell.scope.client` and use the [SDK](/sdk/) at the action you selected.

Repeat the original task with the same input. Check the resulting object in your editor, save it, reopen it and export it. Try canceling once. Keep the user's original work intact if the call fails.

## Choose where your app runs {#carriers}

Declare one or more values under `carriers` in `nimi.app.yaml`.

| Carrier | Shell Injection / Entry | When to Choose It | Build / Pack Target |
| --- | --- | --- | --- |
| **`managed-web`** *(Default)* | `nimiAppVitePlugin()` (dev) + Desktop host (release); import only `@nimiplatform/app-shell` | Standard desktop Apps that need no Electron main-process code or custom native binaries | `--target desktop-universal` (`.nimiapp`) |
| **`native`** | Own `src-electron/` host + `@nimiplatform/app-shell/runtime` in renderer | Desktop Apps needing OS filesystem access, background `utilityProcess`, custom Node modules, or native binaries | `--target macos-aarch64` / `windows-x86_64` (`.nimiapp`) |
| **`web`** | `nimiAppVitePlugin()` (dev) + Hosted Web `HTMLRewriter` (release); self-hosted external sites may bundle `@nimiplatform/app-shell/runtime` | Browser access to the user's primary PC Runtime, with optional `pc-app-tunnel` DC2 routes | `vite build --mode web-release` or static HTTPS deploy |
| **`mobile`** | `@nimiplatform/app-shell/mobile` (`createMobileNimiAppSession`) + Capacitor `NimiAppAccess` plugin | Existing Android 12+ Capacitor Apps connecting to the user's primary PC Runtime | App-owned Gradle / APK release |

## Build the next feature

- Let users [choose a model](/build/app-shell), [save results](/build/storage-and-access) or [call another app](/runtime/integrations). Use [Kit](/build/kit-ui) if you want ready-made React components.
- Add [browser](/start/connect-web-app) or [Android](/start/connect-android-app) access to the same UI. Test sign-in and authorization on each device.
- Find a [reference implementation](/build/reference-apps) or [prepare a release](/ship/).

## Refresh managed files {#sync}

When upgrading App Tools, changing carriers or adding a Hosted Web `public_slug`, preview the changes before applying them.

```bash
pnpm exec nimi-app sync --dry-run --json
pnpm exec nimi-app sync
pnpm install
pnpm exec nimi-app check
```

`sync` refreshes workflows and guidance and adds missing dependency declarations. It keeps existing Nimi package ranges, app code, licenses, user introductions and manifest author details.

## Upgrade a v1 project {#upgrade}

Older Nimi Apps built on `app-tools 0.14.x` / `0.16.x` and Kit `0.22.x` / `0.24.x` must migrate to `schema_version: 2` and `@nimiplatform/app-shell` before running `nimi-app check`. See the [v1-to-v2 migration reference](/reference/manifest#v1-migration) for the full list of retired fields, files, and Kit/SDK replacements.

## Source Basis

- [`app-tools/lib/app-manifest-v2.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-manifest-v2.mjs)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/skills/nimi-app-lifecycle/references/adapt.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/adapt.md)

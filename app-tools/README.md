# @nimiplatform/app-tools

Build in your own repository. App Tools creates a starter or adds the Nimi guides and GitHub workflows to an existing project. You keep your product code, accounts and release history.

- **New project** — [Get a first reply](https://docs.nimi.ai/start/create-an-app) with the built-in desktop host. You can use plain TypeScript or your own framework.
- **Existing app** — [Connect one feature](https://docs.nimi.ai/build/#adopt). Prepare the manifest and app introduction, then preview changes with `pnpm exec nimi-app init --adopt --dry-run`.
- **Ready to share** — [Package a desktop app](https://docs.nimi.ai/ship/desktop) or [publish a web build](https://docs.nimi.ai/ship/web-and-mobile). Review and public listing follow publication in your repository.

For release tooling, import `validateAppInfo` from `@nimiplatform/app-tools/app-info` to check a parsed `app-info.json`. It checks the package format, including PC work and partner chat declarations. For a hosted Web bundle, use `validateAppInfoSlots(bundleInfo)` from the same entry to verify its AI slots and derived capability references. Public review also checks release notes, artifact identity and agreement across targets.

## 1. The Application Lifecycle

Create a project, install its dependencies with `pnpm install`, and run `pnpm exec nimi-app init`. All carriers support `sync`, `check`, `dev`, `test`, `build`, and `check/pack --storefront`. Desktop carriers (`managed-web` and `native`) also use `pack --target` to build deterministic `.nimiapp` bundles.

| Command | Role |
| :--- | :--- |
| **`create`** | Scaffolds a clean `<10`-file `@nimiplatform/app-shell` starter (`nimi.app.yaml` v2, `NIMI_APP.md`, `index.html`, `src/main.ts`, `vite.config.ts` using `nimiAppVitePlugin()`). |
| **`init`** | Materializes managed workflows, lifecycle skill, `AGENTS.md` block, and `.nimi/app-scaffold/lock.json` (or adopts an existing App via `--adopt` without creating a scaffold lock). |
| **`sync`** | Refreshes managed files, guidance and workflows. Fills missing dependencies while preserving the App's Nimi registry ranges, product code, `LICENSE`, `NIMI_APP.md` and author declarations in `nimi.app.yaml`. |
| **`check`** | Validates `nimi.app.yaml` v2, AST rules (`<nimi-model-pill slot-id>`, carrier import boundaries, retired App Shell, Kit and SDK APIs, `ai_slots` cross-check, `surface_tone` consistency, `remote_access.routes` allowlist safety), installed `node_modules` freshness, and production release gates. |
| **`dev`** | Launches Desktop-supervised Electron (`managed-web` / `native`), local HTTP/WebRTC Web dev (`--platform web`), Realm HTTPS Web dev (`--platform web --realm official|local`), or mobile dev (`--platform mobile`). |
| **`test`** | Executes the test command resolved from `nimi.app.yaml` `build.test_command` or `package.json` (`build.test_command` is optional for `native`). |
| **`build`** | Builds the selected target (`desktop-universal`, `windows-x86_64`, `macos-aarch64`, or `web`; defaults to `dist/renderer`). `--production` hard-blocks local `.tgz` overrides. |
| **`pack`** | Deterministically packages desktop targets into `.nimiapp` bundles (`--target` / `--aggregate`) or packages Storefront v2 (`--storefront --rev <int>`). |

### Working with an AI coding assistant

**Before initialization**, open the [packaged lifecycle guide](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/SKILL.md) or run `pnpm exec nimi-app --help` in a project with App Tools installed to find its local path. Choose the guide for the current task. You can [assess an existing App](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/audit.md) without installing dependencies or changing its files.

**When integrating**, run `init` after installing a new starter's dependencies. For [first-time adoption of an existing App](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/adapt.md#adoption-flow-init---adopt), prepare the Home introduction and App scripts, preview `init --adopt --dry-run` and install the matching project-local `@nimiplatform/nimi-coding` before applying `init --adopt`. Add `--json` for machine-readable output.

**For an independent fork**, open your README with a link to the original project. Say the fork is unofficial, who maintains it and where to report issues with this version. App Tools leaves your README untouched. Skip this notice when adding Nimi to your own project.

Initialization places the guide at `.agents/skills/nimi-app-lifecycle/SKILL.md` and adds a marked block to `AGENTS.md`. Keep project-specific advice outside that block and the managed skill directory. Installing the package alone leaves project instructions unchanged.

**After upgrading**, preview guidance changes with `pnpm exec nimi-app sync --dry-run --json`. Apply them with `pnpm exec nimi-app sync`, reinstall if dependency declarations changed and run `pnpm exec nimi-app check`. The check detects stale instructions. It cannot establish that a user journey works.

Give the assistant a starting point, a constraint and an observable result. Adapt these examples to the task.

**Feasibility review**

> Assess whether our subtitle editor can export timed captions using local models only. Trace the export action to the saved file. Separate confirmed gaps from assumptions and estimate App and platform work independently. Do not change files.

**Authorized repair**

> Fix the Web export failure for the attached sample. Keep the existing PC approval and relative API routes. Reproduce it in the browser, add a regression test and verify that the downloaded file contains the expected timestamps. Report any steps you couldn't exercise.

---

<a id="2-quickstart-creating-a-new-app"></a>

## 2. Quickstart: Creating a Nimi App

Use Node.js 24.24 or later in the 24.x line and pnpm 10.34.9. For desktop launch, [check your Home version](https://docs.nimi.ai/start/install) first. Use the current Desktop Home release with the v2 template. In an interactive terminal, review the proposed files and confirm creation with `y`.

The command below uses the public npm release. Inspect its starter defaults with `pnpm view @nimiplatform/app-tools@latest nimiScaffoldVersions --json`. The generated `package.json` selects SDK and App Shell independently and adds Kit for native Apps. Keep the resulting `pnpm-lock.yaml`. For unpublished builds, use [matching local archives](#local-development-packages).

```bash
pnpm dlx --package=@nimiplatform/app-tools@latest nimi-app create \
  --dir my-editor-app \
  --carrier managed-web \
  --app-id com.example.editor \
  --version 0.1.0 \
  --title "Example Editor" \
  --package-name example-editor \
  --author "Your Team"

cd my-editor-app
pnpm install
pnpm run init
pnpm run sync
pnpm run check
# Open a matching Nimi Home, sign in and enable Developer Mode.
pnpm dev
```

- The default `managed-web` starter runs in a Nimi desktop window. Open Nimi Center from the edge handle, choose a text model if needed, then return to the App. Enter a question and select **Send**. A complete reply confirms the app can use that model.
- Pass `--carrier native` to include an Electron main/preload host (`src-electron/`, `scripts/`, `@nimiplatform/kit`, and `@nimiplatform/app-shell/runtime` in `src/main.ts`).
- Pass `--carrier web` or multi-carrier `--carrier managed-web,web` to target Hosted Web / standalone browser origins.

### Unified `@nimiplatform/app-shell` & `nimiAppVitePlugin()`

The starter mounts `<nimi-shell></nimi-shell>` as an empty sibling of the App root. Import `waitForNimiShell` from `@nimiplatform/app-shell` and call `const shell = await waitForNimiShell()`. The default edge handle shows connection status and opens Nimi Center. Use `requireNimiRuntime()` to check access when the user starts an action.

Use `shell.openCenter({ section: 'agents' })` for partners and `shell.openCenter({ section: 'models' })` for App model settings. App Shell loads partner management when the session has both `agent.local` and `agent.configure`. For an inline model shortcut in Settings or an existing model picker, use `<nimi-model-pill slot-id="main"></nimi-model-pill>` with a declared slot ID.

Keep persistent Nimi status bars, connection badges and optional-slot nags out of App headers, sidebars and onboarding. The App decides how to handle unauthenticated use and drafts.

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig({
  base: './',
  plugins: [nimiAppVitePlugin()],
  build: { outDir: 'dist/renderer', emptyOutDir: true },
});
```

- In `serve`, `nimiAppVitePlugin()` injects `#nimi-shell-bootstrap` (XSS-escaped JSON), `/__nimi/shell/dev/shell.js` (for `web`/`managed-web`), and single-track blocking `/__nimi/shell/dev/shell-preload.js` when `remote_access.mode: pc-app-tunnel` (no Service Worker). All other `/__nimi/*` paths and unmatched `/api/*` requests fail closed with `404`.
- `web` and `managed-web` carriers must not import `@nimiplatform/app-shell/runtime` or `@nimiplatform/app-shell/mobile`; `@nimiplatform/app-shell/runtime` is only for `native` Electron renderers, and `@nimiplatform/app-shell/mobile` is only for `mobile` Android Capacitor apps.

<a id="local-development-packages"></a>

### App dependencies and local archives

New Apps start with the verified defaults in `nimiScaffoldVersions`. Existing Apps select their own registry ranges for `@nimiplatform/sdk`, `@nimiplatform/app-shell`, `@nimiplatform/kit` (required for `native`) and `@nimiplatform/nimi-coding`. `sync` fills missing declarations. `check` verifies the installed App Shell browser assets and runs the `nimicoding` executable from the App’s local `@nimiplatform/nimi-coding` package.

- **Local Tarball Overrides (`.tgz`)**: Complete `.tgz` overrides in `pnpm-workspace.yaml` are explicitly **allowed** in `dev` and local `pack --target <t> --production`, and **hard-blocked** in `check --production`, `build --production`, `check/pack --storefront --production`, and `web-release`.
- **Installed versions**: `nimi-app check` always verifies that `node_modules/.pnpm/lock.yaml` and installed `node_modules/@nimiplatform/*/package.json` versions exactly match `pnpm-lock.yaml` for both registry and `.tgz` dependencies.
- **Migrating an old project**: `.nimi/app-scaffold/intent.json`, `.nimi/scaffold.lock.json`, `.nimi/config/app-identity.yaml`, `.nimi/config/build-profile.yaml`, `.nimi/admission/submission.yaml`, and `.nimi/contracts/scaffold-boundary.yaml` are retired and fail closed.

---

## 3. `nimi.app.yaml` (`schema_version: 2`)

`nimi.app.yaml` is the single declarative intent file, and `package.json` is the sole version source:

```yaml
schema_version: 2
app_id: com.example.editor
profile: standalone
manifest_role: submitted-input
carriers:
  - managed-web
locales:
  en:
    display_name: Example Editor
    summary: Write and refine documents with Nimi AI.
surface_tone: auto # light | dark | auto
access_mode: auth-required # auth-required (default; required for pc-app-tunnel) | guest-preview (recommended for direct frontends usable before sign-in)
app_access:
  - runtime.consume
ai_slots:
  - slot_id: main
    capability_contract: text.generate
    label: Main Model
    required: true
storage_policy:
  kind: nimi-mediated-default # or app-owned-os-storage with os_storage_disclosure
build:
  output_dir: dist/renderer
  build_command: pnpm run build
  test_command: pnpm run test:app
metadata:
  icon: assets/app-icon.png
local_development:
  electron:
    renderer_origin: http://127.0.0.1:1455
```

- Retired fields that fail closed: `platform`, `storage`, `version`, top-level `display_name`/`summary`, `required_standardized_feature_refs`, `capability_contract_refs`, `ai_config_ui`, `remote_access.wake_on_demand`, `metadata.readme`, `metadata.summary`.
- **AI Config**: Runtime seeds empty slots from Account Default (`SeedAppAIConfigFromAccountDefault`), persists machine-local single-active configuration per `slot_id` (`^[a-z][a-z0-9_-]{0,31}$`), and enforces `local_only: true` (`ROUTE_POLICY_CONSTRAINT_LOCAL_ONLY`).
- **`pc-app-tunnel`**: Declare `remote_access: { mode: pc-app-tunnel, routes: [{ path: '/api/workspaces', methods: ['GET', 'POST'] }] }` alongside `remote.tunnel` in `app_access`. Wildcard `/api/*` and privileged prefixes (`/api/admin`, `/api/system`, `/api/mcp-servers`, `/api/internal`, `/__nimi`) are hard-blocked.
- **Root `NIMI_APP.md`**: Always canonical English (`en`). Peer translations use `NIMI_APP.<lang>.md` (`lang !== 'en'`). `NIMI_APP.en.md` is strictly forbidden.

---

## 4. Desktop, Web & Mobile Development

### Desktop-Supervised Development (`managed-web` & `native`)

Sign in to Nimi Home, enable Developer Mode, and run `pnpm dev`. Reopen an existing registration with `pnpm dev -- --list-registrations` and `pnpm dev -- --resume <selector>`.

### Web Development (`web`)

Run `nimi-app dev --platform web` for same-machine HTTP/WebRTC development (`web-local-dev.mjs` serves an inline branded SSR authorize page with `CSP: default-src 'none'` and fails closed with `404` on unmatched `/api/*`).

For Realm-backed HTTPS development (`--realm official` or `--realm local`), `nimiAppVitePlugin()` reads `process.env` and optional `options.env` (`lib/vite-plugin.mjs`)—placing `NIMI_WEB_TLS_KEY` and `NIMI_WEB_TLS_CERT` **only** in `.env.local` leaves Vite on plain HTTP. Either pass both variables directly to the `nimi-app dev` process:

```bash
NIMI_WEB_TLS_KEY=./certs/dev-key.pem NIMI_WEB_TLS_CERT=./certs/dev-cert.pem \
  pnpm exec nimi-app dev --platform web --realm official
```

or load `.env.local` with Vite's `loadEnv` in `vite.config.ts` and forward `{ env }` to `nimiAppVitePlugin({ env })`, then confirm the printed Vite HTTPS origin, registered `redirect_uri` and `client_id`. Use `local_development.web` for official Realm and `local_development.web.local` for local Realm. Both use `local_development.web.command`.

An Express or Next server can mount `createNimiLocalWebDevServer({ root })` from `@nimiplatform/app-tools/web/server` before its own routes.

### Mobile Development (`mobile`)

Declare `carriers: [mobile]` and `local_development.mobile.command` in `nimi.app.yaml`, import `@nimiplatform/app-shell/mobile` (`NimiAppAccessPlugin.java`), and run `nimi-app dev --platform mobile`.

---

## 5. Packaging, Hosted Web, Storefront & Publishing on GitHub

### Desktop `.nimiapp` Packaging

Before packaging, complete the App summary and [Home introduction](https://github.com/nimiplatform/nimi/blob/main/app-tools/skills/nimi-app-lifecycle/references/introduction.md). Provide the root `LICENSE` and the square PNG referenced by `metadata.icon` (128–1024 px, at most 512 KiB). The starter declares an icon path but leaves the artwork to you. Run `pnpm exec nimi-app check --production` and use the target for your carrier.

```bash
# Managed Web (universal)
pnpm exec nimi-app build --target desktop-universal --production
pnpm exec nimi-app pack --target desktop-universal --production

# Native Electron (on matching host)
pnpm exec nimi-app build --target windows-x86_64 --production
pnpm exec nimi-app pack --target windows-x86_64 --production
```

Test local packages before release via Nimi Home → **Apps → Add App → Import local package**.

### Hosted Web Release

Set `public_slug` in `nimi.app.yaml`, run `pnpm exec nimi-app sync` to install `.github/workflows/nimi-web-release.yml`, and build with `vite build --mode web-release` (`NIMI_WEB_VERSION`, `NIMI_WEB_ARCHIVE`). App Tools emits `nimi-web-bundle.json` containing canonical `shell_bootstrap` and rejects any `__nimi/**` or `_releases/**/*.html` payload entries.

### Storefront v2

Declare `metadata.storefront.schema_version: 2` (`default_locale: en`), keep localized `display_name`/`summary` uniquely in top-level `locales.<lang>`, and run:

```bash
pnpm exec nimi-app check --storefront --production --json
pnpm exec nimi-app pack --storefront --rev 1 --production --json
```

<a id="publishing-on-github"></a>

### Publishing on GitHub

1. In **Settings → General → Releases**, enable **Release immutability**.
2. In **Settings → Rules → Rulesets**, create an active tag ruleset for `v*` (and `web-v*` / `storefront-*-v*` as applicable) with **Restrict updates** and **Restrict deletions**.
3. For desktop releases, create a fine-grained PAT scoped only to this repository with **Administration: Read-only** and save it as Actions secret `NIMI_REPOSITORY_ADMIN_TOKEN`. The managed Web and Storefront workflows use GitHub’s built-in token.
4. Push an annotated tag on the default branch for the delivery track you are releasing (each track triggers its own GitHub Actions workflow independently):
   - **Desktop `.nimiapp` (`v<version>`)**: matches `package.json` `version` (`git tag -a v0.1.0 -m "Release 0.1.0" && git push origin v0.1.0`).
   - **Hosted Web (`web-v<version>`)**: the workflow takes `NIMI_WEB_VERSION` from the tag (`git tag -a web-v0.1.0 -m "Web Release 0.1.0" && git push origin web-v0.1.0`).
   - **Storefront v2 (`storefront-<slug>-v<rev>`)**: advances independently of code versions (`git tag -a storefront-example-editor-v1 -m "Storefront rev 1" && git push origin storefront-example-editor-v1`).
5. After [Registry review and live verification](https://docs.nimi.ai/ship/), complete the [cleanup checklist](https://github.com/nimiplatform/nimi/blob/main/RELEASE.md#5-post-release-cleanup-checklist) for the channel you released.

If Hosted Web or the Storefront goes live first, keep pending desktop candidates in `dist/nimi-app` with their `.nimiapp`, `.target.json`, `.app-info.json` and any `.candidate.json` files. If you remove a verified temporary Electron staging directory, rebuild that target before packing it again.

Native desktop Apps using a publisher-owned macOS runner configure `.github/nimi-app-build.json` before tagging; see [Optional macOS build workflow](#optional-macos-build-workflow) (for `nimiplatform`-maintained repositories, read the active workflow revision from [config/macos-app-build.json](https://github.com/nimiplatform/nimi/blob/main/config/macos-app-build.json) and [RELEASE.md](https://github.com/nimiplatform/nimi/blob/main/RELEASE.md#dedicated-macos-build-workflow-for-nimiplatform-apps)).

### Optional macOS build workflow

The desktop workflow uses GitHub-hosted runners by default. No external build workflow or runner group is required. Local CLI commands use the local computer. Pull requests stay on hosted runners.

An App owner can delegate the `macos-aarch64` job to a reusable workflow in a repository under the same GitHub owner. Configure your own infrastructure first. Restrict runner access to the selected repositories and the exact reviewed workflow revision. The reusable workflow must verify the caller repository, workflow, event, ref and source SHA before assigning an isolated runner. A routing file alone grants no access. [GitHub documents the runner group controls](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/manage-access).

Add `.github/nimi-app-build.json` at the App root. Replace these example values with your own repository and the full lowercase commit SHA of the reviewed workflow.

```json
{
  "repository": "example-org/example-app",
  "macos_workflow": "example-org/builds/.github/workflows/build-macos.yml@0123456789abcdef0123456789abcdef01234567"
}
```

Run `pnpm exec nimi-app sync` and commit the configuration and managed changes together. The named repository uses the dedicated workflow on protected version-tag pushes and defaults to it on manual dispatch. Choose `macos_runner: hosted` for a hosted development build. An offline dedicated runner leaves its job queued. To return all builds to hosted runners, remove the configuration, sync and commit before tagging. A fork with a different repository name stays on hosted runners. Remove an inherited configuration before independently publishing a fork so its workflow no longer references the upstream build repository.

The reusable workflow takes no inputs or inherited secrets. It receives `contents: read`, tests the caller's exact source, runs the same target build and pack commands as the hosted job (including `--production` for release tags), and uploads one `nimi-app-macos-aarch64` artifact containing only the `.nimiapp`, `.target.json` and `.app-info.json` files. Return the upload action's immutable `artifact-id` as the workflow output `artifact_id`. The caller downloads by ID within that run. Windows, verification, attestation, aggregation and publication stay in the publisher's workflow. Preserve build environment evidence separately from the attestation job. A manual dispatch creates a development candidate only.

---

## Notes

- **Scripted Runtime CLI checks** — For the separate [Runtime CLI](https://github.com/nimiplatform/nimi/blob/main/npm-packages/nimi/README.md), use `nimi version`. Running `nimi --help` prints usage and exits with status `2`.

## License

Licensed under [Apache-2.0](https://github.com/nimiplatform/nimi/blob/main/licenses/Apache-2.0.txt).

## Receive a companion conversation on desktop

For a Native app that can resume an existing conversation, declare `accepts_partner_chat: true` alongside `agent.local`, `agent.companion` and `app.activity` in `app_access`. Users choose the default chat app in Home. In your protected App session, subscribe with `services.activity.onOpenRequest` and handle the private `partnerConversation` target. Resolve the conversation under your own access, preserve existing drafts, and confirm only when the requested view is ready. Do not post the draft to the activity feed or send it as a message. Chat selection does not select a display or PC work receiver.

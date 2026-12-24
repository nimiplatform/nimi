# Platform upgrade

New Apps start with the verified dependency defaults in `nimiScaffoldVersions`. Existing Apps select their own registry ranges for `@nimiplatform/sdk`, `@nimiplatform/app-shell`, `@nimiplatform/kit` (required for native hosts), and `@nimiplatform/nimi-coding`. App Tools requires the project-local `nimicoding` executable from `@nimiplatform/nimi-coding` 0.7.1 or later and the App Shell browser bundle.

## Refresh project instructions

If `check` reports lifecycle guidance drift, run `pnpm exec nimi-app sync --dry-run --json` from the App root. Review the full preview, including workflows and dependencies. It lists App Tools changes only. Other owners run during apply.

Keep custom guidance outside the marked App Tools block in `AGENTS.md` and outside `.agents/skills/nimi-app-lifecycle/`. Sync replaces that directory's managed contents and removes obsolete files. For guidance-only changes, apply `pnpm exec nimi-app sync`, run `pnpm exec nimi-app check` and verify a second preview shows no pending changes. Follow the routine upgrade steps below for dependency changes. Existing projects retain their adoption or scaffold status.

## Migrating to `nimi.app.yaml` v2 and `@nimiplatform/app-shell`

`nimi.app.yaml` v2 (`scaffoldVersion: 2026-12-07.app-shell-v2`, `lockVersion: 5`) is a clean zero-legacy cutover:

1. **Migrate `nimi.app.yaml` to `schema_version: 2`**:
   - Replace `platform` with multi-carrier `carriers` (e.g., `[managed-web]`, `[native]`, `[web]`, or `[managed-web, web]`).
   - Move `display_name` and `summary` into `locales.en.{display_name, summary}`; remove top-level `version` (`package.json` is the sole version source), `required_standardized_feature_refs`, `capability_contract_refs`, `ai_config_ui`, `remote_access.wake_on_demand`, and `metadata.readme` / `metadata.summary`.
   - Keep `storage_policy` (do not rename to `storage`).
   - Declare `ai_slots` (with deterministic `slot_id`, `capability_contract`, optional `local_only`, `allowed_routes`), `surface_tone` (`light | dark | auto`), `access_mode` (`auth-required | guest-preview`), optional `remote_access` (`direct | pc-app-tunnel` with explicit `routes` allowlist), and `build` (`output_dir` defaults to `dist/renderer`; `build.targets` and `build.test_command` are optional for `native`).
2. **Remove retired legacy `.nimi` files**:
   - Delete `.nimi/app-scaffold/intent.json`, `.nimi/scaffold.lock.json`, `.nimi/config/app-identity.yaml`, `.nimi/config/build-profile.yaml`, `.nimi/admission/submission.yaml`, and `.nimi/contracts/scaffold-boundary.yaml`. `nimi-app check`/`sync`/`init` fail closed if any of these remain.
3. **Migrate UI & session wiring to `@nimiplatform/app-shell`**:
   - Remove `<nimi-status-pill>` and its `NimiStatusPill*` imports and JSX declarations. Mount `<nimi-shell>` so its default edge handle shows connection status and opens Nimi Center. Keep menu entries, actionable disconnect messages and any inline `<nimi-model-pill slot-id="main">` shortcuts for declared slots.
   - Import `waitForNimiShell` from `@nimiplatform/app-shell` and get `const shell = await waitForNimiShell()`. Use `shell.openCenter({ section: 'account' })` for connection and access, and `shell.closeCenter()` to close the panel. Only hide the handle with a persistent alternate entry. Keep the App view across same-identity reconnections and discard old operation handles.
   - For partners, replace direct imports of `AppAgentCenterEntry` and `mountEmbeddedAgentCenter` with `shell.openCenter({ section: 'agents' })`. The current session needs `agent.local` to list partners and `agent.configure` as well for full management. App Shell loads the shared Kit manager on demand.
   - For App models, replace direct use of `ModelConfigAIConfigSurface` or the retired `AppModelConfigSurface`, `ModelConfigPanel` and `AIConfigRecordControls` with `shell.openCenter({ section: 'models' })`. To open a declared slot directly, use `shell.openCenter({ section: 'models', slotId: 'main' })` with your own `ai_slots` ID.
   - Remove retired Kit/SDK imports (`@nimiplatform/kit/auth/app*`, `@nimiplatform/kit/core/app-session`, `NimiAppClient`, `createNimiRuntimePlatformClient`, `createNimiVercelProvider`, `@nimiplatform/sdk/ai-runner`) and the `nimi-ui-module--lab` CSS scope.
   - Use `@nimiplatform/app-shell/runtime` ONLY in `native` Electron renderers (never in `web`/`managed-web`) and `@nimiplatform/app-shell/mobile` ONLY in `mobile` Android Capacitor apps.
   - Switch `vite.config.ts` to `nimiAppVitePlugin()` from `@nimiplatform/app-tools/vite`.
4. **Enforce `NIMI_APP.md` canonical English rule**:
   - Ensure root `NIMI_APP.md` is English (`en`), peer translations use `NIMI_APP.<lang>.md` (`lang !== 'en'`), and delete any `NIMI_APP.en.md`.

## App Shell 0.28 sessions

Apps using the new `view` and `revoked` snapshot fields need matching Shell assets in their host. Upgrade the host first for managed Web and Hosted Web. For a custom session provider, update every snapshot, including initial and signed-out states. See the [App Shell migration notes](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md#upgrading-from-027-to-028) for scope retention, revocation and rollback.

## Routine upgrades

1. Choose the dependency ranges you want to upgrade and run `pnpm install`. Keep an exact `packageManager` version on the supported pnpm major (currently 10). If you need to change majors, update it explicitly.
2. Preview changes with `pnpm exec nimi-app sync --dry-run --json` (review `dependencyChanges` and `toolchainUpdates` for Vite/Electron security floors).
3. Apply with `pnpm exec nimi-app sync`, run `pnpm install` so `pnpm-lock.yaml` AND installed `node_modules` match exactly, then run `pnpm exec nimi-app check`, `pnpm audit`, App tests/build, and real journeys.

If an existing release workflow has no App Tools ownership header, review it before upgrading. Replace a confirmed older official template with the updated managed template and preserve any App-owned workflow separately.

## Local tarball iteration vs public release

- During local development, complete `.tgz` overrides in `pnpm-workspace.yaml` are allowed in `dev` and local `pack --target <t> --production`. Always bump candidate versions on content changes rather than overwriting a `.tgz` in place, and always run `pnpm install` (`nimi-app check` unconditionally validates installed `node_modules` freshness against `pnpm-lock.yaml` for BOTH registry and `.tgz` dependencies).
- Public release commands (`check --production`, `build --production`, `check/pack --storefront --production`, and `web-release`) hard-block all local `.tgz` overrides and require published registry resolutions.

## App-owned files preserved by sync

- You own the Vite configuration, `.gitignore`, license, README, security policy and App introductions. Sync leaves their contents unchanged, including when it hands back files from an older scaffold lock. Remove parent-source aliases yourself before syncing.
- Sync preserves your manifest declarations, including `embodiment_formats`, `accepts_pc_work_handoff` and Web and mobile development settings. The scaffold manages identity, carriers and Electron development wiring.
- Keep `licenses/nimi-app-template.txt` for template-derived portions on fresh scaffolds.

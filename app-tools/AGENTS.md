# App Tools

`app-tools/**` owns the public `@nimiplatform/app-tools` CLI, App scaffolds, lifecycle guidance, validation, Vite integration, package creation and managed GitHub workflow sources. Its commands are `create`, `init`, `sync`, `check`, `dev`, `test`, `build` and `pack`. Keep `doctor`, `update` and local `publish` retired without aliases.

GitHub owns identity and repository state, Registry owns review and admission, Runtime owns installation and access, and Desktop owns running processes. Consult platform authority when canonical semantics change.

## Start at the affected surface

Paths below are relative to `app-tools/`. Follow the relevant entry and its focused tests in `test/`.

| Task | Entry and constraints |
| --- | --- |
| Lifecycle skill or downstream `AGENTS.md` | Edit [the packaged skill](skills/nimi-app-lifecycle/SKILL.md) and [its file list and managed block](lib/app-lifecycle-guidance.mjs). Keep all local skill links usable outside this repository. Check pre-init discovery in `README.md` and `bin/nimi-app.mjs`. |
| Creation or ownership of generated files | `lib/app-scaffold.mjs`, `templates/default-starter.manifest.json` and the affected hand-authored starter files. Keep the standalone `managed-web` and `web` starter under ten files with `<nimi-shell>`, `waitForNimiShell()` and `nimiAppVitePlugin()`. The Nimi Center edge handle shows connection status. Inline model pills are optional. No React/Tailwind scaffolding, Lab slices, `--features`, `sync-app-source.mjs` or `templates/app-source/**`. |
| Initialization, adoption, sync or drift | `lib/app-project-lifecycle.mjs` and `lib/app-doctor-update.mjs`. Only explicit `init` or `sync` projects the fixed lifecycle skill directory and independent managed block. No install-time mutations to `.nimi/**`. Dry runs plan App Tools changes without invoking owner mutations. Adoption preserves the App's Host, code and licenses and creates no scaffold lock. |
| Manifest v2 | `lib/app-manifest-v2.mjs`. Only `nimi.app.yaml` declares intent and only `package.json` declares version. Reject retired files and fields listed in the [migration guide](skills/nimi-app-lifecycle/references/upgrade-platform.md). |
| Source checks | `lib/app-ast-checks.mjs`. Reject carrier-mismatched App Shell imports, retired App Shell, Kit and SDK APIs, `nimi-ui-module--lab`, `slot=` on model pills, undeclared `slot-id` and unsafe route wildcards. Preserve legitimate relative App `/api/*` requests. |
| Vite or browser development | `lib/vite-plugin.mjs` and `lib/web-local-dev.mjs`. Preserve `#nimi-shell-bootstrap`, `/__nimi/shell/dev/{shell.js,shell-preload.js}`, no tunnel Service Worker, and 404 for other reserved paths and unmatched `/api/*`. Keep authorization inline with `default-src 'none'` and no fourth App Shell subpath. |

## Preserve App ownership

- Default to SDK and App Shell, plus Kit for native Electron. Preserve existing registry ranges. Check installed interfaces without introducing version windows, compatibility tables or `retainMatchingHostFiles`.
- Allow complete `.tgz` overrides in `pnpm-workspace.yaml` for development and local `pack --target <t> --production`. Block them for production check, build, storefront check/pack and `web-release`. Always check installed `@nimiplatform/*` dependencies against `pnpm-lock.yaml` for registry and archive resolutions.
- The App owns English `NIMI_APP.md` and non-English `NIMI_APP.<lang>.md`. Never recreate or overwrite them during sync. Reject `NIMI_APP.en.md` and `metadata.readme`. No README fallback.

## Verification

For generator, manifest, Vite, AST, lifecycle or packaging changes, run focused Node tests, then `pnpm --filter @nimiplatform/app-tools run sync:versions` and `pnpm --filter @nimiplatform/app-tools run test:prepared`. For guidance changes, check the projected files, preservation of surrounding instructions and a second sync with no changes.

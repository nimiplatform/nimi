# New project

Use `nimi-app create --carrier managed-web|native|web[,...]` with an App ID, title and initial version (default carrier: `managed-web`). `--features` and `--platform` on `create` are retired; declare AI slots directly in `nimi.app.yaml` (`schema_version: 2`). `nimi-app --help` lists the exact options.

`create` generates a clean `<10`-file `@nimiplatform/app-shell` starter for `managed-web` / `web` (`.gitignore`, `LICENSE`, `NIMI_APP.md`, `index.html`, `nimi.app.yaml`, `package.json`, `src/main.ts`, `tsconfig.json`, `vite.config.ts`) mounting `<nimi-shell>`, `<nimi-status-pill>`, and `<nimi-model-pill slot-id="main">`, using `waitForNimiShell()` from `@nimiplatform/app-shell` and `nimiAppVitePlugin()` from `@nimiplatform/app-tools/vite`. Selecting `--carrier native` additionally emits the Electron host under `src-electron/` and `scripts/`, imports `@nimiplatform/app-shell/runtime` in `src/main.ts`, and includes `@nimiplatform/kit`.

After creation: run `pnpm install`, then `pnpm exec nimi-app init`, then `sync` and `check`. `init` can be previewed with `--dry-run --json`. The lifecycle skill becomes project-local at `init`, alongside `.nimi/app-scaffold/lock.json` and the managed release workflow (for desktop carriers).

Build App-owned product code on top of the starter. Declare additional AI capabilities in `nimi.app.yaml` `ai_slots` (using deterministic `slot_id` values matching `^[a-z][a-z0-9_-]{0,31}$`) and mount matching `<nimi-model-pill slot-id="<id>">` elements (never `slot=`). Never import `@nimiplatform/app-shell/runtime` or `@nimiplatform/app-shell/mobile` in `web` / `managed-web` carriers — the host injects `/__nimi/shell/.../shell.js` automatically.

Maintain root `NIMI_APP.md` as the canonical English (`en`) user introduction and `NIMI_APP.<lang>.md` for non-`en` locales. `NIMI_APP.en.md`, `metadata.readme`, and README fallback are strictly forbidden; `sync` never overwrites or recreates user introductions. Keep engineering setup and acceptance records in `README.md` or developer documentation.

Desktop (`managed-web` / `native`) development uses installed Nimi Home and official Realm by default. `nimi-app dev` connects to the active Home. Web projects run same-machine HTTP/WebRTC via `nimi-app dev --platform web` (confirming the project in Home Settings → Developer) or Realm-backed HTTPS via `--realm official|local` with `local_development.web` and browser-trusted TLS certificates in `.env.local`. `nimi-app build` outputs to `dist/renderer` by default.

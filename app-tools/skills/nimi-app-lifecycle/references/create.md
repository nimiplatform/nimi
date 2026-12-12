# New project

Use `nimi-app create --carrier managed-web|native|web[,...]` with an App ID, title and initial version (default carrier: `managed-web`). `--features` and `--platform` on `create` are retired; declare AI slots directly in `nimi.app.yaml` (`schema_version: 2`). `nimi-app --help` lists the exact options.

`create` generates a clean `<10`-file `@nimiplatform/app-shell` starter for `managed-web` / `web` (`.gitignore`, `LICENSE`, `NIMI_APP.md`, `index.html`, `nimi.app.yaml`, `package.json`, `src/main.ts`, `tsconfig.json`, `vite.config.ts`) mounting `<nimi-shell>` (which provides Nimi Center with an automatic edge handle), using `waitForNimiShell()` from `@nimiplatform/app-shell` and `nimiAppVitePlugin()` from `@nimiplatform/app-tools/vite`. Selecting `--carrier native` additionally emits the Electron host under `src-electron/` and `scripts/`, imports `@nimiplatform/app-shell/runtime` in `src/main.ts`, and includes `@nimiplatform/kit`.

In the new App directory, run `pnpm install`, then `pnpm exec nimi-app init`, then `sync` and `check`. `init` can be previewed with `--dry-run --json`. The lifecycle skill becomes project-local at `init`, alongside `.nimi/app-scaffold/lock.json` and the managed release workflow (for desktop carriers).

The starter declares the `main` model slot explicitly. Declare additional capabilities in `nimi.app.yaml` under `ai_slots`, each with a deterministic `slot_id` matching `^[a-z][a-z0-9_-]{0,31}$`. Nimi Center shows eligible slots. For inline shortcuts, use `<nimi-model-pill slot-id="<id>">`, never `slot=`. The host injects `/__nimi/shell/.../shell.js` for `web` and `managed-web`. Never import `@nimiplatform/app-shell/runtime` or `@nimiplatform/app-shell/mobile` in those carriers.

Build the App's own product features on top of the starter. Replace the draft [Home introduction](introduction.md) with accurate first-use guidance as the product takes shape.

Desktop (`managed-web` / `native`) development uses installed Nimi Home and official Realm by default. `nimi-app dev` connects to the active Home. Web projects run same-machine HTTP/WebRTC via `nimi-app dev --platform web` (confirming the project in Home Settings → Developer) or Realm-backed HTTPS via `--realm official|local` with `local_development.web` and browser-trusted TLS certificates in `.env.local`. `nimi-app build` outputs to `dist/renderer` by default.

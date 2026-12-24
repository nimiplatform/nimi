# Web acceptance

Use the authorized origin and real browser UI. Keep the browser's own permission flow. Desktop registration selectors and native bridge injection have no role here.

## Same machine

Use matching Home, Runtime, App Tools, App Shell and SDK versions. Sign in to Home, enable Developer Mode and verify that `local_development.web.command` starts the renderer with `nimiAppVitePlugin()`. Run `pnpm exec nimi-app dev --platform web`, confirm the project in Home and sign in at the printed HTTP origin. The local Web server provides the inline authorization page and returns 404 for unmatched `/api/*` requests.

Exercise the requested action over the local WebRTC connection. When verifying registration or data continuity, stop the Web run in Home, observe the CLI exit and restart on the same port with the original registration and data.

## Realm and Hosted Web

For Realm development, add `--realm official` or `--realm local`. Check `origin`, `redirect_uri` and `client_id` in `local_development.web` for official Realm or `local_development.web.local` for local Realm. Both use `local_development.web.command`. Use a browser-trusted HTTPS certificate. Set `NIMI_WEB_TLS_KEY` and `NIMI_WEB_TLS_CERT` to the file paths in the process environment. If using `.env.local`, explicitly load the variables in Vite configuration and pass them to `nimiAppVitePlugin({ env })`. The plugin does not read that file itself. Confirm the printed HTTPS origin and registered callback before login and PC Home confirmation. Ordinary Vite builds read explicit source configuration. Only the Hosted `web-release` build derives the production address from `public_slug`. Verify deployment claims at the deployed origin and report each environment separately.

## Affected integrations

- Check that `<nimi-shell>` is mounted as an empty sibling and its edge handle shows connection status and opens Nimi Center. **Non-intrusive UI check**: verify that in normal guest and normal connected states, the App's own headers, sidebars and onboarding contain zero persistent Nimi status bars, connection badges or optional-slot nags (transient App notices appear only for genuine data/task interruptions if the App uses them). For `guest-preview` Apps, verify that cold visits open directly without a blocking login wall, passive startup checks never open Nimi Center, and user-initiated Nimi actions invoke `requireNimiRuntime()` to open a dismissible contextual Nimi Center drawer without redundant error toasts. If a transient disconnect happens, confirm retained workspace state is preserved and `<nimi-shell>` recovery works.
- For model controls, exercise Nimi Center and any inline model shortcuts. Verify Account Default seeding, per-slot selection and `local_only` constraints when declared.
- For `pc-app-tunnel`, verify blocking `shell-preload.js` injection without a tunnel Service Worker. Check explicit Tier-2 PC Home approval bound to `target_registration_handle`, each affected route and method in `remote_access.routes`, unchanged relative `/api/*` requests over DC2, and pause/resume through `/account/runtime`.

# Web acceptance

Use the authorized origin and real browser UI. Keep the browser's own permission flow. Desktop registration selectors and native bridge injection have no role here.

## Same machine

Use matching Home, Runtime, App Tools, App Shell and SDK versions. Sign in to Home, enable Developer Mode and verify that `local_development.web.command` starts the renderer with `nimiAppVitePlugin()`. Run `pnpm exec nimi-app dev --platform web`, confirm the project in Home and sign in at the printed HTTP origin. The local Web server provides the inline authorization page and returns 404 for unmatched `/api/*` requests.

Exercise the requested action over the local WebRTC connection. When verifying registration or data continuity, stop the Web run in Home, observe the CLI exit and restart on the same port with the original registration and data.

## Realm and Hosted Web

For Realm development, add `--realm official` or `--realm local`. Use the corresponding admitted HTTPS source and browser-trusted certificate. Complete official login and PC Home confirmation. Ordinary Vite builds read explicit source configuration. Only the Hosted `web-release` build derives the production address from `public_slug`. Verify deployment claims at the deployed origin and report each environment separately.

## Affected integrations

- Check that the default `<nimi-shell>` edge handle shows connection status and opens Nimi Center. Verify that the App header has no duplicate connection badge and that any menu shortcut still works. If the connection drops, check that affected actions explain how to recover.
- For model controls, exercise Nimi Center and any inline model shortcuts. Verify Account Default seeding, per-slot selection and `local_only` constraints when declared.
- For `pc-app-tunnel`, verify blocking `shell-preload.js` injection without a tunnel Service Worker. Check explicit Tier-2 PC Home approval bound to `target_registration_handle`, each affected route and method in `remote_access.routes`, unchanged relative `/api/*` requests over DC2, and pause/resume through `/account/runtime`.

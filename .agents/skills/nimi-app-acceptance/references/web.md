# Web App acceptance

Use the declared Web entry (`nimi-app dev --platform web` where supported). Operate the browser with DOM/CDP and reuse valid source approval. Keep the browser on the exact authorized origin. Never inject a native bridge. Desktop registration selectors, installers and native launch checks do not apply here.

- **Same machine** — Sign in to Home, enable Developer Mode, confirm the project in Home and open the printed HTTP origin. `web-local-dev.mjs` serves the inline branded SSR authorize page and returns `404` for unmatched `/api/*`.
- **Realm** — Select `--realm official` or `--realm local` for the intended environment. Check its admitted HTTPS origin, redirect URI and client ID against `local_development.web` or `local_development.web.local`, respectively. Use a trusted certificate for the printed HTTPS origin, complete browser login and confirm the source in Home on the primary PC. A manifest declaration alone does not establish approval.
- **Hosted Web** — Exercise the task on the requested deployed origin. Local startup or a successful build cannot verify that deployment.

For `remote_access.mode: pc-app-tunnel`, check blocking `shell-preload.js` injection without a `/__nimi/tunnel-sw.js` Service Worker (1A). Verify explicit Tier-2 PC Home approval bound to `target_registration_handle`, the `remote_access.routes` allowlist, unchanged relative `/api/*` requests over DC2 and remote pause/resume through `/account/runtime` (2A).

# Nimi Web

Work here on the trusted browser account surface, edge routing (`public/_worker.js`), `APP_HOST` Storefront v2 catalog bindings, and final portal composition for [nimi.ai](https://nimi.ai). Public website authoring lives in `nimi-creative` (`web/vX.Y.Z` release artifacts locked in [`config/creative-public-web.json`](../../config/creative-public-web.json)). If you want a URL for your own App, use the [Web publishing guide](https://docs.nimi.ai/ship/web-and-mobile).

| Where a visitor goes | What runs there |
| --- | --- |
| Public site (`/zh/*`, `/en/*`) and `/apps/<slug>` | Served from verified `nimi-creative` public Web release artifacts composed with live `APP_HOST` catalog bindings at the edge. |
| `/login`, `/register`, recovery and two-factor authentication | Sign in with Realm, including the browser step of Desktop sign-in. |
| `/account` | Start in Nimi Home. Ask a partner, find an App, world or character, revisit a Web App, check the primary PC or open account settings. |
| `/account/apps` and `/account/explore` | Browse the public App catalog and authorized worlds and characters. The address records the active search or detail. |
| `/account/runtime` | Manage an approved PC over a verified direct connection. |

## Nimi Home on the Web

The browser and [Desktop](../desktop/README.md) share the [Home composer, personal tasks, messages and exploration views](../../packages/home-shell-ui/README.md) and [App discovery and detail components](../../packages/storefront-ui/README.md). Keep browser URLs, account sessions, focus restoration and authorized actions here. Desktop owns local workspace selection, Runtime management and installed Apps. The browser opens available Web Apps on their own origins.

Web can reuse public catalog cards for display. A shortcut needs a current publication from the [Hosted Web Worker](../hosted-web/README.md). Opening details does not launch an App. When debugging a catalog mismatch, check that the public v2 detail includes its top-level catalog `revision`. The App's `active_revision` describes a different fact.

## Security & Authentication

- **Browser sessions** use `WebAccountAuthPage` from `@nimiplatform/kit/auth` with Realm’s `HttpOnly`, `SameSite` cookies in `browser-session` mode. Keep access and refresh tokens out of URLs and browser storage.
- **Desktop OAuth handoff**: Validates origin integrity before delegating browser login back to Desktop's loopback callback.
- **Partners and personal work** require a Registry-approved first-party `app` source on the Web origin with the exact HTTPS callback `/account`. Use `agent.local` and `agent.personal` for partners, tasks and task files, `agent.acquire` for character discovery and connection, and `app.activity` for public App messages. Set `VITE_NIMI_REALM_ENVIRONMENT_ID` and explicitly configure `VITE_NIMI_RUNTIME_HOME_CLIENT_ID` after Realm adopts the approved source. With the client ID unset, personal connections stay disabled. Supply the official nimi character’s complete Realm `sourceRef` as JSON in `VITE_NIMI_HOME_CHARACTER_SOURCE`. Realm verifies your current login and the PC confirms first access. Only the intent to reconnect survives a refresh in the same tab. Disconnecting clears it.
- **PC management** requires a Registry-approved `official_manager` HTTPS source (`VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID`, `VITE_NIMI_REALM_ENVIRONMENT_ID`). Confirm it in Home on the PC. The scoped connection session stays in memory. Actions go directly to the primary PC over WebRTC.

## Local Development

From the repository root, choose one of the following commands to run the standalone Account Web dev server (`/login`, `/register`, `/account/*`). The root path redirects to `/account`. For the public site and Worker, [build and preview the composed portal](DEPLOYMENT.md#composing--previewing-locally).

```bash
pnpm dev:web
# or
pnpm --filter @nimiplatform/web dev
```

For signed-in development, start a [local Realm](../../LOCAL_DEVELOPMENT.md#optional-env-configuration), set `NIMI_DEV_REALM=local` before starting Web and open its configured Web origin (by default `http://localhost:3000/account?lang=zh` and Realm on port `3002`). The profile uses `NIMI_DEV_REALM_URL` and `NIMI_DEV_WEB_URL`. Local accounts and PC bindings belong to that Realm.

The production Realm requires an approved Web origin. With an HTTPS `NIMI_REALM_URL`, the loopback Vite server proxies account requests under `/api` and preserves the browser's origin. The sign-in form can load even when Realm rejects email submission from that address with HTTP 403. Validated OAuth continuations still use their approved origin.

Startup checks enforce two rules:

- **Same-workspace reuse**: If this workspace's Web dev server is already running on the configured port (default `3000`) with the same mode, Web origin and Realm target, the command prints the active URL and exits cleanly without taking over process ownership.
- **Port conflicts**: If another process or checkout holds the port, startup fails explicitly instead of killing it or switching ports.

### Local HTTPS & LAN Testing (for `/account/runtime`)

To test `official_manager` WebRTC management locally over HTTPS:

1. Set `NIMI_WEB_DEV_TLS_CERT` and `NIMI_WEB_DEV_TLS_KEY` to PEM file paths (never exposed in Vite public defines) and pick a dedicated port.
2. Set `NIMI_WEB_DEV_ORIGIN` (for example `https://localhost:3443`) to match the TLS mode and listening port; requests with another `Host` receive `421`.
3. Ensure your browser (and Node via `NODE_EXTRA_CA_CERTS`, if needed) trusts the local CA—never disable TLS verification. Use a separate hostname from other ecosystem reference websites so cookies remain isolated.
4. For LAN testing, pass `--host <local-LAN-IP>` matching an exact registered origin reachable from the client device.

## Scripts & Verification

Run the checks relevant to the change from the repository root.

```bash
pnpm --filter @nimiplatform/web test              # Full suite (dev server + hosting + interaction + unit)
pnpm --filter @nimiplatform/web test:dev          # Dev server startup/reuse tests
pnpm --filter @nimiplatform/web test:hosting      # Cloudflare Pages routing/header tests
pnpm --filter @nimiplatform/web test:interaction  # Home navigation and Runtime confirmation UI tests
pnpm --filter @nimiplatform/web typecheck
pnpm --filter @nimiplatform/web lint
pnpm --filter @nimiplatform/web build
```

## Production Hosting & Releases

Follow the [installer preparation steps](DEPLOYMENT.md#refreshing-published-installer-snapshots) to refresh [the installer snapshot](../../config/published-installers.json) for Account Web. The public download page ships in the Creative Web artifact and needs its own verified update.

See [`DEPLOYMENT.md`](DEPLOYMENT.md) for Cloudflare Pages production origins, installer snapshot updates, CI deployment gates, and rollback procedures.

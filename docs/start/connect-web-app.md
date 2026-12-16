<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.scaffold-web-carrier","rule.nimi.platform.app-ecosystem.hosted-web-publication","rule.nimi.platform.remote-clients.web-registration","rule.nimi.sdks.client-core.remote-runtime-carrier","rule.nimi.runtime.remote-access.source-admission","rule.nimi.runtime.remote-access.direct-transport"],"sources":["app-tools/package.json","app-tools/bin/nimi-app.mjs","app-tools/lib/vite-plugin.mjs","app-tools/lib/web-development.mjs","app-tools/lib/web-local-dev.mjs","packages/app-shell/src/core/web.ts","sdks/typescript/runtime/remote.ts","examples/apps/pc-app-tunnel/nimi.app.yaml","examples/remote-runtime-web/README.md"]} -->

# Use your PC's AI from a browser

Run your frontend in a browser and send Nimi requests directly to the user's primary PC over peer-to-peer WebRTC without cloud relay. Local inference stays on the PC (prompts are never sent to Realm); if the user selects an external executor (such as Ollama or ComfyUI) or a cloud service, the PC dispatches the required context to that configured target.

[Try a local browser](#local) first. For sign-in from another device, [test over HTTPS](#https). For an existing site with its own accounts and backend, [compare deployment options](#hosting).

## 1. Add a browser entry

The [first app](/start/create-an-app) already includes `web`. If you started there, [skip to step 2](#local).

::: details Create a desktop and web project from scratch
[Prepare the environment](/start/install), review the CLI preview and confirm with `y`.

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app create \
  --dir my-web-app \
  --carrier managed-web,web \
  --app-id com.example.studio \
  --version 0.1.0 \
  --title "My Web App" \
  --package-name my-web-app \
  --author "Your Team"
```

```bash
cd my-web-app
pnpm install
pnpm run init
pnpm run sync
pnpm run check
```
:::

If you have an existing project, [adopt it](/build/#adopt) and keep your build and test scripts. Add `web` to `carriers` in `nimi.app.yaml` and set `local_development.web.command` to a real frontend command such as `pnpm run dev:web-renderer`. Keep `local_development.electron` if you also target the desktop. Compare your changes with the [complete dual-carrier manifest](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml).

Mount `<nimi-shell>` once in `index.html` and register `nimiAppVitePlugin()` in `vite.config.ts`. Let the plugin inject runtime scripts during development and Hosted Web inject them on release. Do not import `@nimiplatform/app-shell/runtime` yourself.

## 2. Test in a browser on the same computer {#local}

Open Home, sign in and enable **Developer Mode**. Run the following command in your project. Local development needs no TLS certificate, public domain or Registry admission.

```bash
pnpm exec nimi-app dev --platform web
```

Confirm the development project in Home, open the printed local URL and follow the authorization prompt. Choose a compatible model for `main` and send a question. Look for the complete reply in your browser. The page loads over HTTP and Nimi calls go through WebRTC. Unmatched `/api/*` requests return `404`.

With a custom Express or Next.js development server, run it under `nimi-app dev --platform web`, `await` `createNimiLocalWebDevServer({ root })` from `@nimiplatform/app-tools/web/server`, mount its `middleware` before your own routes, and listen on the exact returned `port` and `host` (binding a different port returns HTTP `403`):

```ts
import { createServer, type RequestListener } from 'node:http';
import { createNimiLocalWebDevServer } from '@nimiplatform/app-tools/web/server';

export async function startDevServer(handleRequest: RequestListener) {
  const nimi = await createNimiLocalWebDevServer({ root: process.cwd() });
  return createServer((req, res) => {
    nimi.middleware(req, res, () => handleRequest(req, res));
  }).listen(nimi.port, nimi.host);
}
```

Pass the Express app or the prepared Next.js request handler to `startDevServer` and let it open the HTTP listener.

### Test HTTPS sign-in from another device {#https}

When you want to test full Realm OAuth login and cross-device HTTPS access against an admitted Registry source:

1. Fill in your admitted `origin`, `redirect_uri`, `client_id`, `realm_environment_id`, `realm_url`, and `official_web_url` under `local_development.web` in `nimi.app.yaml` (see [Ship Web & Mobile Apps](/ship/web-and-mobile) for Registry web-source admission).
2. Supply paths for a browser-trusted certificate and its private key. The plugin reads `process.env` or an explicit `options.env`. Values in `.env.local` alone may leave Vite serving plain HTTP. Choose one of the following options.

- **Option A — Pass both variables directly to the `nimi-app dev` process**:

```bash
NIMI_WEB_TLS_KEY=./certs/dev-key.pem \
NIMI_WEB_TLS_CERT=./certs/dev-cert.pem \
pnpm exec nimi-app dev --platform web --realm official
```

- **Option B — Load `.env.local` via Vite's `loadEnv` in `vite.config.ts` and pass `{ env }` to `nimiAppVitePlugin({ env })`**:

```ts
import { defineConfig, loadEnv } from 'vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'NIMI_WEB_TLS_');
  return {
    base: './',
    plugins: [nimiAppVitePlugin({ env })],
    build: { outDir: 'dist/renderer', emptyOutDir: true },
  };
});
```

Then run `pnpm exec nimi-app dev --platform web --realm official` (or `--realm local` for a maintainer local Realm).

3. Confirm that the actual `https://...` URL printed by Vite (protocol, host, and port) matches the exact registered `origin` and `redirect_uri` in `nimi.app.yaml`, and ensure the certificate is trusted by your browser before testing Realm sign-in.

## 3. Remote approval and disconnect handling

After sign-in through Realm, a remote browser connects directly to the account's primary PC over WebRTC (`nimi-runtime-v1`, STUN-only direct networking; see [Account & Session Auth](/runtime/account-and-session)).

- **Basic access (Tier 1)** covers ordinary Apps requesting only `{runtime.consume, realm.data, app.activity}` and admits automatically after sign-in consent. **Elevated access (Tier 2)** (`remote.tunnel`, broader agent/integration scopes, or `official_manager`) pauses in the SDK/App Shell stage `'awaiting-pc-approval'` until the user confirms once in PC **Nimi Home → Connections & Access** — see [App Access Scopes](/reference/app-access) for the full Tier-1 vs. Tier-2 matrix.

### Handling disconnects

Keep user drafts visible across transient disconnects (see [Account & Session Auth](/runtime/account-and-session) for the 15-second disconnect grace window) and never auto-replay interrupted streams or jobs; persist `clientSubmissionId` before submitting durable jobs and reconcile via `lookupSubmission` after reconnecting (see [Streaming & Async Jobs](/runtime/streaming)).

## 4. Reach local PC APIs with `pc-app-tunnel` (WebRTC DC2)

If your App includes a local HTTP or WebSocket backend running on the user's PC (for example, a local workspace service or document indexer), you can expose **explicit allowlisted `/api/*` routes** to your remote Web App over the second WebRTC DataChannel (`nimi-app-tunnel-v1` / DC2) without opening router ports or exposing the PC to the public internet.

See [`examples/apps/pc-app-tunnel/`](https://github.com/nimiplatform/nimi/tree/main/examples/apps/pc-app-tunnel) for a minimal reference covering the `nimi.app.yaml` v2 `remote_access` manifest declaration, relative browser `fetch('/api/notes')` calls, and a local Node HTTP server + Vite proxy development loop (adopt a copy with `pnpm install && pnpm exec nimi-app init --adopt && pnpm install && pnpm run sync && pnpm run check && pnpm run build`):

1. Declare `remote.tunnel` in `app_access` and list every allowed route explicitly in `nimi.app.yaml`:

```yaml
app_access:
  - remote.tunnel
remote_access:
  mode: pc-app-tunnel
  routes:
    - path: /api/notes
      methods: [GET, POST]
      kind: http
    - path: /api/notes/:id
      methods: [GET, DELETE]
      kind: http
```

Wildcards (`/api/*`) and reserved prefixes (`/api/admin`, `/api/system`, `/api/mcp-servers`, `/api/internal`, `/__nimi`) are rejected by both `nimi-app check` and Runtime.

2. Call standard relative URLs (`fetch('/api/notes')`, `EventSource`, or `WebSocket`) in your frontend—never embed a PC IP address or manual tunnel framing:

```ts
const response = await fetch('/api/notes', { method: 'GET' });
```

When testing `pc-app-tunnel`, first verify your local backend and Vite proxy directly and confirm the PC-side desktop app registers and serves its local backend target in Home; then test from a supervised App window (where `shell-preload.js` intercepts allowlisted routes and returns HTTP `503` `TUNNEL_UNAVAILABLE` if no tunnel is active), and finally verify cross-device DC2 routing after Tier-2 confirmation in **Nimi Home → Connections & Access** (observing `shell.tunnelStatus` transitions such as `ready`, `app-not-running`, `waking`, `wake-failed`, and `unavailable`; per-installation remote wake is controlled in Nimi Home).

## 5. Hosted Web vs. self-hosted external websites {#hosting}

Choose the deployment model that matches your product:

| Model | Best For | How App Shell & Auth Work |
| --- | --- | --- |
| **Hosted Web (`https://<slug>.nimi.xyz`)** | Standard Nimi Apps (`nimi-app create --carrier web` or `managed-web,web`) with no custom user-account backend | Declare `public_slug`, build with `vite build --mode web-release`, and submit via Registry. Cloudflare `HTMLRewriter` injects `#nimi-shell-bootstrap` and `/__nimi/shell/<version>/*` while keeping your ZIP32 archive immutable. See [Ship Web & Mobile Apps](/ship/web-and-mobile). |
| **Self-Hosted External Website** | Existing websites with their **own user accounts and backend** adding direct browser-to-PC Nimi AI | Host on your own admitted HTTPS origin with narrow server-side identity/signaling coordination (no AI proxy or Runtime keys on your server) and bind Nimi sessions to verified website users via `accountBinding`. See [`examples/remote-runtime-web/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-web). |

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`.nimi/spec/platform/hosted-web.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/hosted-web.authority.yaml)
- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`.nimi/spec/runtime/remote-access.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/remote-access.authority.yaml)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/lib/vite-plugin.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/vite-plugin.mjs)
- [`app-tools/lib/web-development.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/web-development.mjs)
- [`app-tools/lib/web-local-dev.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/web-local-dev.mjs)
- [`packages/app-shell/src/core/web.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/web.ts)
- [`sdks/typescript/runtime/remote.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/runtime/remote.ts)
- [`examples/apps/pc-app-tunnel/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/pc-app-tunnel/nimi.app.yaml)
- [`examples/remote-runtime-web/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-web/README.md)

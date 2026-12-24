# Tunnel Notes Reference

Use `fetch('/api/notes')` in a web UI while the notes backend stays on the user's PC. Start with a local HTTP request. To exercise the same request from another device, you also need a registered PC target and an approved browser session.

## Run the local API

In a standalone copy of this directory, use Node.js `>=24.24.0 <25` and pnpm `10.34.9`. Run the following in one terminal.

```bash
pnpm run dev:api
```

Open <http://127.0.0.1:4310/api/notes>. A fresh process returns `{"notes":[]}`. The [server](server/local-api.mjs) keeps notes in memory until you stop it.

## Check the App and proxy

Use the [v2 development setup](https://docs.nimi.ai/start/install) with a signed-in Nimi Home and Developer Mode enabled. In a second terminal in the same copy, run the commands below. Adopting the example keeps its [custom Vite proxy](vite.config.ts).

```bash
pnpm install
pnpm exec nimi-app init --adopt
pnpm run sync
pnpm run check
pnpm run build
pnpm dev
```

While the renderer runs, make a separate HTTP request to <http://127.0.0.1:1452/api/notes>. A successful response here checks the path from Vite to the backend. It does not establish a WebRTC connection.

To package this example for Desktop, add the root `LICENSE` matching `package.json` and set `metadata.icon` in `nimi.app.yaml` to a square PNG in the project. Follow the [managed Web packaging steps](../../../app-tools/README.md#desktop-nimiapp-packaging) for the `desktop-universal` target.

## Exercise the tunnel

The [manifest](nimi.app.yaml) declares `remote.tunnel`, `pc-app-tunnel`, and four operations. The [UI](src/main.ts) uses relative URLs and reads `shell.tunnelStatus`.

| Path | Methods |
| --- | --- |
| `/api/notes` | `GET`, `POST` |
| `/api/notes/:id` | `GET`, `DELETE` |

For a remote test, register a matching PC Host target through the Desktop/native bridge, approve the Web source and its requested access in Home, and keep both the PC and backend online. See [Web setup and tunneling](https://docs.nimi.ai/start/connect-web-app).

Check the tunnel status, add a test note, refresh and delete it. Confirm each change on the PC backend. This exercises the secondary WebRTC data channel (`nimi-app-tunnel-v1`). In a supervised window, the preload bridge can return HTTP `503 TUNNEL_UNAVAILABLE` until the tunnel is active, even when both direct HTTP checks pass.

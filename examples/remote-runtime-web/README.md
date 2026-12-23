# Remote Writing Desk

Keep an existing website's accounts and use the visitor's PC to draft text. This example links a site account to a verified Nimi account. The [browser](src/client.ts) connects directly to the PC, while the [server](src/server.ts) handles site accounts, Nimi sign-in and connection setup. The server holds no Runtime credential and provides no AI proxy.

For a new App hosted at `<slug>.nimi.xyz`, use [App Tools and Hosted Web](https://docs.nimi.ai/ship/web-and-mobile). This example is for a self-hosted site with its own backend.

## What you need for a live request

- Node.js `>=24.24.0 <25`, pnpm `10.34.9` and matching SDK and App Shell builds. This package uses workspace dependencies. For a standalone copy, replace both `workspace:*` entries with the matching versions from the same release.
- A Registry-approved `app` source for the exact App ID, client ID, origin and HTTPS callback. The website and PC must use the same Realm environment.
- A browser-trusted certificate for this origin. Keep certificate verification enabled.
- A signed-in primary PC with remote access enabled and a network that permits direct WebRTC connections. Follow the approval prompt if Home requests confirmation. See [Connect a Web App](https://docs.nimi.ai/start/connect-web-app).

Use separate hostnames for the site and the official login page. With the default `127.0.0.1` and a login page at `localhost`, cookies stay separate. Different ports alone do not isolate cookies. For LAN use, bind to an IP the client can reach, include the required names and IP in the certificate, and register the matching source. The server rejects mismatched Host headers.

## Run the site

From a prepared Nimi checkout, build the SDK and App Shell. In this directory run `pnpm check`, `pnpm test` and `pnpm build`. Set the following environment variables before starting the server.

| Variable | Value |
| --- | --- |
| `REFERENCE_APP_ID` | Registry canonical App ID |
| `REFERENCE_CLIENT_ID` | Registry remote client ID |
| `REFERENCE_REALM_ENVIRONMENT` | Exact Realm environment identity |
| `REFERENCE_REALM_URL` | Realm API origin |
| `REFERENCE_NIMI_WEB_URL` | Official Nimi login site origin |
| `REFERENCE_TLS_KEY`, `REFERENCE_TLS_CERT` | Local PEM paths |
| `REFERENCE_DATA_DIR` | Optional website SQLite directory; defaults to `.data` |
| `REFERENCE_ORIGIN` | Optional exact HTTPS website origin; defaults to `https://127.0.0.1:4443` |
| `REFERENCE_BIND_HOST` | Optional explicit local IP address to listen on; defaults to `127.0.0.1` |

The registered callback must be `<REFERENCE_ORIGIN>/nimi/callback`. Start the server with `pnpm start`.

## Test the account and AI paths separately

1. Create a website account. Link it through the official Nimi sign-in page and connect to the primary PC. If the site login succeeds but the PC is unavailable, check source admission, remote access and network connectivity.
2. Select a model for `write` (`text.generate`) in Nimi Center and generate a draft. Verify that text appears in the browser. For `annotate` (`text.annotate`), prepare a local model on the PC and select it for this App. If a submission response is lost, use `lookupSubmission` with the original ID. Check the actual job state after requesting cancellation.
3. Disconnect, switch site accounts and unlink the association. Confirm the previous Nimi context cannot be reused. Test a network without a direct path and check that interrupted requests are not replayed.

## Adapt the reference

- The page mounts `<nimi-shell>` and a model picker for each slot. Open Nimi Center at the window edge to check the PC connection. This self-hosted client imports `@nimiplatform/app-shell/runtime` directly. Projects built with `nimi-app` for `managed-web` or `web` rely on shell injection and must omit that import.
- Deploy `agent-center.js` alongside `client.js` from the same build. Nimi Center loads it on demand when the connection allows partner management. Serving the script does not grant that access.
- Website passwords use salted scrypt. SQLite stores users and associations. Website and Nimi sessions live in server memory, so restarting requires a fresh sign-in. Nimi context tokens stay on the server. If Realm revocation fails, retry it explicitly without reopening the previous local context.
- This development server omits production features such as account recovery and deployment automation. See the [English](NIMI_APP.md) and [Chinese](NIMI_APP.zh.md) user guides for the data and connection choices.
- To test a pre-release SDK in an isolated copy, use a complete local package archive via [pnpm overrides](../../app-tools/README.md#local-development-packages), reinstall and run the checks again. Use released packages for production.

# Deploy and roll back nimi.ai

Use this runbook to publish the public site or the authenticated browser entry. For an independent App at `<slug>.nimi.xyz`, follow the [App publishing guide](../../docs/ship/web-and-mobile.md). For the Worker serving those Apps and the public directory, see [Hosted Web operations](../hosted-web/DEPLOYMENT.md).

| Change | What to check first |
| --- | --- |
| Site or account pages | [Production configuration](#public-build-configuration) and the [Pages workflow](#ci-release--rollback-workflow) |
| Desktop download choices | The signed release feed and [installer snapshot](#refreshing-published-installer-snapshots) |
| Catalog or App launch | The production `APP_HOST` binding and published catalog state |

## Cloudflare Pages & Domain Topology

The Cloudflare Pages project **`nimi`** (`nimi-6jb.pages.dev`), deployed with the configured `CLOUDFLARE_ACCOUNT_ID` Actions secret, hosts both the public portal and Nimi Home Web (`/account`). Do not create a second landing application or deploy Web archives onto Realm ECS.

| Origin | Responsibility |
| :--- | :--- |
| `https://nimi.ai` | Public portal, account, `/account/runtime` management, `/apps/<slug>` introductions, downloads, and legal pages |
| `https://www.nimi.ai`, `https://web.nimi.ai` | Canonical redirects preserving path and query onto `https://nimi.ai` (no separate login site) |
| `nimi.xyz`, `www.nimi.xyz` aliases | Canonical redirects onto `https://nimi.ai` (no separate account identity) |
| `https://realm.nimi.ai` | ECS API, Realtime, account sessions, and coordination |
| `https://admin.nimi.ai` | ECS administration site |
| `https://assets.nimi.ai` | Media Worker / R2 deployment |

### Edge Routing & Bindings

- **`APP_HOST` service binding**: Production Pages binds `APP_HOST` to the `nimi-hosted-web` Worker (`apps/hosted-web`) to serve live published catalog summaries on `/apps/<slug>`. When live catalog data is unavailable, curated introductions remain visible and the hosted Web launch action is suppressed.
- **`public/_worker.js`**: Handles canonical host/path redirects and serves Pages assets. Preserves OAuth query parameters, never proxies Realm requests, sets no cookies, and exposes no AI endpoint.
- **`_routes.json` and `_headers`**: Keep large static directories outside Functions, mark fingerprinted assets immutable, and serve account HTML as `no-store`. Preview deployments deny cross-origin requests and form submissions and are never production Registry or CORS origins.

## Refreshing Published Installer Snapshots

Download and account pages use [the published installer snapshot](../../config/published-installers.json). Updating the snapshot changes which installers visitors can download.

1. Download the complete installer set from the official `nimi/v*` product release into a local directory. Keep the [platform signing status](https://nimi.ai/code-signing) separate from verification of the signed feed.
2. From the repository root, refresh the snapshot.

```bash
pnpm --filter @nimiplatform/web run refresh:installers <installer-directory>
```

This requires 7-Zip and BSD `tar` (optional executable paths can be passed after `<installer-directory>`). The script verifies the platform-signed release feed, byte sizes, SHA-256 digests, and bundled App manifests. Missing targets omit download actions. Commit the updated projection.

## Public Build Configuration

Production builds consume non-secret configuration:

- `NIMI_REALM_URL=https://realm.nimi.ai`
- `VITE_NIMI_REALM_ENVIRONMENT_ID=production`
- `VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID=nimiplatform.runtime-manager.web`

The manager client ID requires the Registry-approved exact origin `https://nimi.ai` and callback `https://nimi.ai/account/runtime`. Realm owns host-only HttpOnly cookies, exact credentialed CORS, and official Web URL `https://nimi.ai`.

## CI Release & Rollback Workflow

`.github/workflows/deploy-web.yml` owns deployment. Cloudflare Pages remains connected to `nimiplatform/nimi` (`main`) with automatic Cloudflare Git builds disabled in both production and preview environments.

- **Automatic `main` deploys**: When a push to `main` changes Web build inputs, `ci` runs security checks first, then tests and builds once, verifies the preview deployment, and promotes that exact immutable artifact SHA. Newer input changes supersede older pending runs. Failed previews block production publication; failed production checks stay visible without silent rollback.
- **Credential isolation**: Build jobs carry no production secrets. Deployment runners download the immutable artifact from the same run, prepare Wrangler without credentials, and inject `CLOUDFLARE_PAGES_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` only during upload/verification (`--no-bundle`). Rollback runs on its own runner with only the Pages token. DNS changes remain separate.
- **Manual release**: Dispatch **Deploy official Web** with `commit_sha` set to a full SHA on `main` (set `publish=false` to build and verify a preview only).
- **Rollback**: Leave `commit_sha` empty and set `rollback_deployment_id` to a previously verified, compatible **production** deployment ID (preview IDs are rejected). After rolling back, re-verify login, `/account` deep links, and `/account/runtime`. Rollback affects Web static/worker assets only—never Realm data, Registry admission, or Runtime state.

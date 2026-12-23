# Deploy and roll back nimi.ai

Use this runbook to publish the public site or the authenticated browser entry. For an independent App at `<slug>.nimi.xyz`, follow the [App publishing guide](../../docs/ship/web-and-mobile.md). For the Worker serving those Apps and the public directory, see [Hosted Web operations](../hosted-web/DEPLOYMENT.md).

| Change | What to check first |
| --- | --- |
| Site or account pages | [Production configuration](#public-build-configuration) and the [Pages workflow](#ci-release--rollback-workflow) |
| Desktop download choices | The signed release feed and [installer snapshot](#refreshing-published-installer-snapshots) |
| Catalog or App launch | The production `APP_HOST` binding and published catalog state |

## Cloudflare Pages & Domain Topology

The Cloudflare Pages project **`nimi`** (`nimi-6jb.pages.dev`), deployed with the configured `CLOUDFLARE_ACCOUNT_ID` Actions secret, hosts the composed official portal on `https://nimi.ai`:

- **Public Web (`/{zh,en}/*`, `/window.html`, `/texts/*`, public static assets)**: Authored and verified independently by `nimi-creative`, received as an immutable SHA-256-verified static candidate bundle (`nimi-web-public-candidate/v1`) pinned in [`config/creative-public-web.json`](../../config/creative-public-web.json).
- **Nimi Account Web (`/login`, `/register`, `/account`, `/account/*`, `/account-assets/*`)**: Built in this repository via `pnpm --filter @nimiplatform/web run build:account` (`account.html`) with strict zero-Runtime dependency closure on login/callback paths.
- **Edge Routing & Storefront Bindings (`_worker.js` + `APP_HOST`)**: Single-file Cloudflare Pages worker synthesized by [`scripts/release/compose-official-web.mjs`](../../scripts/release/compose-official-web.mjs) (`--no-bundle`).

Do not create a second landing application or deploy Web archives onto Realm ECS.

| Origin | Responsibility |
| :--- | :--- |
| `https://nimi.ai` | Public portal, account, `/account/runtime` management, `/apps/<slug>` introductions, downloads, and legal pages |
| `https://www.nimi.ai`, `https://web.nimi.ai` | Canonical redirects preserving path and query onto `https://nimi.ai` (no separate login site) |
| `nimi.xyz`, `www.nimi.xyz` aliases | Canonical redirects onto `https://nimi.ai` (no separate account identity) |
| `https://realm.nimi.ai` | ECS API, Realtime, account sessions, and coordination |
| `https://admin.nimi.ai` | ECS administration site |
| `https://assets.nimi.ai` | Media Worker / R2 deployment |

### Edge Routing & Bindings

- **`APP_HOST` service binding**: Production Pages binds `APP_HOST` to the `nimi-hosted-web` Worker (`apps/hosted-web`) to serve Storefront v2 JSON (`/.well-known/nimi-apps*`), dynamic localized `/sitemap.xml` filtering, live blocked-app `410` withdrawal guards, and Open Graph metadata on `/{zh,en}/apps/<slug>/`. When live catalog data is unavailable, static reviewed pages remain readable.
- **`public/_worker.js`**: Handles canonical host/path redirects (`308` for `www.nimi.ai`, `web.nimi.ai`, `nimi.xyz`, `www.nimi.xyz`, never touching `<slug>.nimi.xyz`), dispatches `/login`, `/register`, and `/account/*` to `/account.html` (`no-store`, preserving `/account/connect` `Referrer-Policy: strict-origin` on `https://nimi.ai`), negotiates public `/zh/` and `/en/` routes, enforces `/window.html` `SAMEORIGIN` frame isolation for local demo islands while keeping `DENY` on all other routes, strips `Cookie` before reading static assets, and serves `/404.html` with HTTP `404` on unknown public routes. Never proxies Realm requests, sets no cookies, and exposes no `/api/*` or AI endpoint.
- **`_routes.json` and `_headers`**: Keep fingerprinted static directories (`/account-assets/*`, `/experience-assets/*`, `/exhibits/*`) outside Worker execution with immutable caching, and mark `*.pages.dev` previews `noindex` with `connect-src 'self'; form-action 'self'`.

## Composing & Previewing Locally

Build the standalone Account Web bundle, compose it with a verified Creative candidate bundle (never executing scripts from the Creative archive), verify auth dependency closure, and start the local edge preview server:

```bash
pnpm --filter @nimiplatform/web run build:account
node scripts/release/compose-official-web.mjs \
  --creative-archive /path/to/web-candidate.tar.gz \
  --creative-sha256 <64-hex-sha256> \
  --out apps/web/dist-integrated \
  --provenance-out .nimi/local/web-provenance.json
pnpm --filter @nimiplatform/web exec tsx scripts/check-auth-dependency-closure.ts --dist dist-integrated
node scripts/release/preview-composed-web.mjs --dist apps/web/dist-integrated --port 4514 --catalog-origin https://nimi.ai
```

## Refreshing Published Installer Snapshots

Download and account pages use [the published installer snapshot](../../config/published-installers.json). Updating the snapshot changes which installers visitors can download.

1. Download the complete installer set from the official `nimi/v*` product release into a local directory. Keep the [platform signing status](https://nimi.ai/code-signing) separate from verification of the signed feed.
2. Wait for both beta update feeds to serve the new version. From the repository root, pass the absolute path to the folder containing both installers.

```bash
pnpm --filter @nimiplatform/web run refresh:installers "$PWD/.nimi/local/product-release/ready"
```

The script accepts optional paths to 7-Zip and BSD `tar`, in that order, after the installer directory. If macOS system `tar` lists the PKG payload path twice on the same line, use Homebrew's `libarchive` build of `bsdtar` for the last argument.

3. Check both targets in the generated snapshot. The script verifies signed metadata, file sizes and SHA-256 digests and reads bundled App IDs from the packages. A missing target removes its download action.
4. Run `pnpm check:secrets`. If the new digests are flagged, compare each value with the immutable GitHub asset digest and the signed update feed. Refresh only those verified public checksum entries in `.secrets.baseline` and rerun the check. Commit the snapshot and any reviewed baseline changes together.

## Public Build Configuration

Production builds consume non-secret configuration:

- `NIMI_REALM_URL=https://realm.nimi.ai`
- `VITE_NIMI_REALM_ENVIRONMENT_ID=production`
- `VITE_NIMI_RUNTIME_MANAGER_CLIENT_ID=nimiplatform.runtime-manager.web`

The manager client ID requires the Registry-approved exact origin `https://nimi.ai` and callback `https://nimi.ai/account/runtime`. Realm owns host-only HttpOnly cookies, exact credentialed CORS, and official Web URL `https://nimi.ai`.

## CI Release & Rollback Workflow

`.github/workflows/deploy-web.yml` owns deployment. Cloudflare Pages remains connected to `nimiplatform/nimi` (`main`) with automatic Cloudflare Git builds disabled in both production and preview environments.

- During the 0.4.0 transition, **automatic deployments stop at preview**. When Web inputs change on `main`, CI runs security checks and tests, builds the site and verifies the Pages preview. The 0.3.0 Runtime omits the per-slot route policy the new manager needs for model changes. Resume automatic promotion once a compatible Home installer is available and the management flow and download claims have been verified.
- **Production lock & anti-regression guard**: Production promotion (`publish=true`) requires [`config/creative-public-web.json`](../../config/creative-public-web.json) to set `"mode": "composed"` with a pinned `https://` `creative.archiveUrl` and `creative.archiveSha256`, and `cloudflare-release.mjs --require-composed` verifies composed portal markers before and after deployment. Ordinary repository pushes cannot restore legacy Landing onto `https://nimi.ai`.
- **Credential isolation**: Build jobs carry no production secrets and never execute scripts from Creative bundles (`compose-official-web.mjs` copies only validated static files after SHA-256 verification). Deployment runners download the immutable artifact and `official-web-provenance` record from the same run, prepare Wrangler without credentials, and inject `CLOUDFLARE_PAGES_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` only during upload/verification (`--no-bundle`). Rollback runs on its own runner with only the Pages token. DNS changes remain separate.
- **Manual preview or release**: Dispatch **Deploy official Web** with `commit_sha` set to a full SHA on `main` (set `publish=false`—optionally with `creative_archive_url` and `creative_archive_sha256`—to build and verify an isolated preview without touching production).
- **Rollback**: Leave `commit_sha` empty and set `rollback_deployment_id` to a previously verified, compatible **production** deployment ID (preview IDs are rejected). After rolling back, re-verify `/zh/`, `/en/`, `/login`, `/account` deep links, and `/account/runtime`. Rollback affects Web static/worker assets only—never Realm data, Registry admission, or Runtime state.

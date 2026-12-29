# Deploy and roll back nimi.ai

Use this runbook to publish the public site or the authenticated browser entry. For an independent App at `<slug>.nimi.xyz`, follow the [App publishing guide](https://docs.nimi.ai/ship/web-and-mobile). For the Worker serving those Apps and the public directory, see [Hosted Web operations](../hosted-web/DEPLOYMENT.md).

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
| `https://www.nimi.ai`, `https://web.nimi.ai` | Single-hop `308` redirects preserving path and query onto `https://nimi.ai` (no separate login site) |
| `nimi.xyz`, `www.nimi.xyz` aliases | Canonical redirects onto `https://nimi.ai` (`www.nimi.xyz` currently traverses existing zone `301 -> 308` two-hop redirect preserving path and query; do not alter zone rules without separate authorization) |
| `https://realm.nimi.ai` | ECS API, Realtime, account sessions, and coordination |
| `https://admin.nimi.ai` | ECS administration site |
| `https://assets.nimi.ai` | Media Worker / R2 deployment |

### Edge Routing & Bindings

- **`APP_HOST` service binding**: Production Pages binds `APP_HOST` to the `nimi-hosted-web` Worker (`apps/hosted-web`) to serve Storefront v2 JSON (`/.well-known/nimi-apps*`), a live bilingual `/sitemap.xml` and reviewed product pages at `/{zh,en}/apps/<slug>/`. The Creative package must include `_storefront/zh.tpl` and `_storefront/en.tpl`. The Worker fills the templates with live details. Missing products return 404, withdrawals return 410, and a temporary catalog failure returns a retryable 503. Update the verified Creative lock to a release containing both templates before portal promotion.
- **`public/_worker.js`**: Handles canonical host/path redirects (`308` for `www.nimi.ai`, `web.nimi.ai`, `nimi.xyz`, `www.nimi.xyz`, never touching `<slug>.nimi.xyz`), dispatches `/login`, `/register`, and `/account/*` to `/account.html` (`no-store`, preserving `/account/connect` `Referrer-Policy: strict-origin` on `https://nimi.ai`), negotiates public `/zh/` and `/en/` routes, enforces `/window.html` `SAMEORIGIN` frame isolation for local demo islands while keeping `DENY` on all other routes, strips `Cookie` before reading static assets, and serves `/404.html` with HTTP `404` on unknown public routes. Never proxies Realm requests, sets no cookies, and exposes no `/api/*` or AI endpoint.
- **`_routes.json` and `_headers`**: Keep fingerprinted static directories (`/account-assets/*`, `/experience-assets/*`) outside Worker execution with immutable caching, while keeping `/exhibits/*` routed through `_worker.js` so unhashed exhibit entry scripts (`/exhibits/everyday.js`, `/exhibits/readers.js`) revalidate (`public, max-age=0, must-revalidate`) and only fingerprinted chunks receive 1-year `immutable` caching. Mark `*.pages.dev` previews `noindex` with `connect-src 'self'; form-action 'self'`.

## Composing & Previewing Locally

From the repository root, build Account Web and compose it with the release pinned in [the Creative lock](../../config/creative-public-web.json). The composer downloads the archive, verifies its digest and checks its contents without running Creative scripts. It generates `_headers` and `_routes.json` alongside the Worker. Verify auth dependency closure before starting the local edge preview.

```bash
pnpm --filter @nimiplatform/web run build:account
node scripts/release/compose-official-web.mjs \
  --out apps/web/dist-integrated \
  --provenance-out .nimi/local/web-provenance.json
pnpm --filter @nimiplatform/web exec tsx scripts/check-auth-dependency-closure.ts --dist dist-integrated
node scripts/release/preview-composed-web.mjs --dist apps/web/dist-integrated --port 4514 --catalog-origin https://nimi.ai
```

## Refreshing Published Installer Snapshots

Account Web uses [the published installer snapshot](../../config/published-installers.json) for its download actions. The public download page is part of the pinned Creative artifact. After refreshing the snapshot, share the verified release facts through `pnpm handoff:release --domains product --installers <directory>` and check both surfaces against the signed feeds before promoting a new portal.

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
- `VITE_NIMI_RUNTIME_HOME_CLIENT_ID=nimiplatform.runtime-manager.home`

Both clients belong to the existing `nimiplatform.runtime-manager` product on `https://nimi.ai`. Realm owns host-only HttpOnly cookies and exact credentialed CORS. Keep the manager's `official_manager` role and `https://nimi.ai/account/runtime` callback. Personal Home uses the `app` role, exact callback `https://nimi.ai/account`, access to `agent.local`, `agent.personal`, `agent.acquire` and `app.activity`, and no capability contract references.

Leave the repository variable `VITE_NIMI_RUNTIME_HOME_CLIENT_ID` unset until Realm has adopted the approved registration. Set it to the approved Home client ID for the first enabled Web build. The manager client remains independent.

Before enabling personal Home, deploy Realm support for first-party App authorization. Merge Registry validation and test changes first. In a separate Registry PR, a human maintainer reviews the product name and Web source, records the decision and includes the regenerated [Realm snapshot](https://github.com/nimiplatform/nimi-app-registry#remote-application-sources). Once published, check the [Home registration](https://realm.nimi.ai/api/auth/runtime-clients/nimiplatform.runtime-manager.home) and [manager registration](https://realm.nimi.ai/api/auth/runtime-clients/nimiplatform.runtime-manager.web) against those roles and callbacks. The owner still confirms personal access on the PC. A Pages preview cannot grant that access.

For first use, set the public repository variable `NIMI_HOME_CHARACTER_SOURCE` to the complete JSON `sourceRef` returned by Realm for the reviewed, public and connectable nimi character. The Web, Windows and production macOS builds pass this value to `VITE_NIMI_HOME_CHARACTER_SOURCE`. Verify the original world, character and published revision before rebuilding both clients. A missing source leaves character selection available but blocks first use of nimi.

## CI Release & Rollback Workflow

`.github/workflows/deploy-web.yml` owns portal releases (`portal/vX.Y.Z`). Cloudflare Pages (`nimi`) has automatic Cloudflare Git builds disabled in both production and preview environments.

- **Routine PRs and `main` pushes never deploy**: `.github/workflows/ci.yml` runs tests, security checks, and credential-free builds only. Neither preview nor production uploads run on ordinary `main` pushes.
- **Independent SemVer tags (`portal/vX.Y.Z`)**:
  - `nimi-creative` owns `docs/vX.Y.Z` (deployed independently to `docs.nimi.ai`) and `web/vX.Y.Z` (publishing immutable `web-vX.Y.Z.tar.gz` + `.sha256` release assets).
  - This repository owns `portal/vX.Y.Z`. **`portal/v1.0.0`** records the initial 2026-12-23 production cutover baseline and is permanently excluded from automated or manual re-deployment.
  - Account-only or Runtime Manager updates may reuse an existing verified `web/vX.Y.Z` lock in [`config/creative-public-web.json`](../../config/creative-public-web.json). A new `web/vX.Y.Z` release in `nimi-creative` never updates `nimi.ai` until `config/creative-public-web.json` is updated on `main` and a new `portal/vX.Y.Z` tag (`> 1.0.0`) is pushed. When updating Docs cross-links, verify the live `docs.nimi.ai` release first.
- **Protected `portal-production` approval & credential isolation**:
  - `build` and `security` run with zero Cloudflare secrets, never execute scripts inside Creative archives, and keep build outputs separate from verification metadata. The build uploads two immutable artifacts, the composed site and its metadata (`SHA256SUMS` and `manifest.json`). Deployment downloads both by artifact ID.
  - `deploy-production` and `rollback` are serialized (`cancel-in-progress: false`), require repository variable `PORTAL_PRODUCTION_ENABLED=true`, and run inside the protected GitHub Environment `portal-production` (with required human reviewers).
  - Before uploading (`--no-bundle`), `cloudflare-release.mjs preflight` verifies `production_branch === "main"`, `APP_HOST -> nimi-hosted-web` (production-only), optional `PORTAL_EXPECTED_PRODUCTION_UUID` concurrency lock, and idempotent/conflict rules (skipping upload if identical `portal/vX.Y.Z` + tree SHA-256 is already live; aborting on version or digest conflict).
- **Manual verification, preview, production and rollback**:
  - Dispatch **Deploy official Web** with `portal_tag=portal/vX.Y.Z` and `deploy_target=verify-only` (default; zero cloud uploads), `deploy_target=preview` (requires `PORTAL_PREVIEW_ENABLED=true`) or `deploy_target=production` (same protected approval as a tag push).
  - For emergency rollback, leave `portal_tag` empty and set `rollback_deployment_id` to a previously verified **production** deployment UUID on Pages project `nimi` (preview UUIDs are rejected). The job verifies post-rollback HTTP responses on `https://nimi.ai`, `/login`, `/account/runtime`, `/account/connect`, and `/.well-known/nimi-apps/home`. Rollback affects Pages assets/worker only—never Realm data, Registry admission, or Runtime state.

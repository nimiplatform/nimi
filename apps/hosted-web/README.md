# Nimi hosted Web apps

The platform Worker serves reviewed static releases at `https://<slug>.nimi.xyz`. The public site uses its `APP_HOST` service binding to read `GET /.well-known/nimi-apps` and `GET /.well-known/nimi-apps/<slug>`. Registry selects the production release, D1 holds the active serving pointer, and R2 keys include both the product ID and the approved archive digest.

Public storefront images are served at `https://media.nimi.ai/<app_id>/<filename>`. The Worker checks product visibility and suspension before reading the object. Clients can load originals or published WebP renditions anonymously and revalidate them with an ETag.

For an App that uses shared WebAssembly memory, include its exact App ID in the comma-separated `NIMI_ISOLATED_WEB_APPS` environment variable when generating the Worker configuration. The gateway sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` for those Apps. Their cross-origin subresources must support CORS or CORP, and popup flows must tolerate opener isolation. An empty list preserves the default headers.

## Publish the v2 storefront

Run **Publish reviewed Web apps** on `main` after provisioning the D1 schema. The storefront job reads `projections/catalog/v2/` from the approved Registry commit, verifies the independent presentation releases and technical docs, uploads their images and immutable JSON documents, and then activates the complete catalog revision atomically.

The Worker serves the v2 public storefront unconditionally on `catalog.internal`. After deployment, read `/.well-known/nimi-apps/home`, the product list and one detail through the public site. Check the revision and ETag revalidation on the home, list, and detail responses, the hosted launch links on the account page, and an anonymous image request to `media.nimi.ai`.

## Provision once

1. In the Nimi Cloudflare account create the private R2 Standard bucket `nimi-hosted-web-assets` and D1 database `nimi-hosted-web`. Disable public R2 access. Provide the actual account ID, database UUID and bucket name as `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_HOSTED_WEB_DATABASE_ID` and `CLOUDFLARE_HOSTED_WEB_BUCKET`.
2. From the Nimi repository root, generate the Wrangler config with `node apps/hosted-web/configure.mjs .nimi/local/hosted-web.wrangler.json`. Run `pnpm dlx wrangler@4.127.1 d1 execute nimi-hosted-web --remote --file apps/hosted-web/schema.sql --config .nimi/local/hosted-web.wrangler.json`.
3. Create the proxied wildcard record `AAAA * → 100::` in `nimi.xyz`. The config attaches the wildcard Route for hosted Apps and the `media.nimi.ai` Workers Custom Domain for images. Confirm both zones and the selected production Worker, then deploy with `pnpm dlx wrangler@4.127.1 deploy --config .nimi/local/hosted-web.wrangler.json`. Check anonymous GET and conditional HEAD with an admitted image in the browser and Electron.
4. On the official `nimi` Pages project bind the service `nimi-hosted-web` as `APP_HOST` in production and deploy the updated portal. Keep production data out of previews.
5. In the platform repository's main-only GitHub Environment `hosted-web-production`, set those three variables and secret `CLOUDFLARE_HOSTED_WEB_API_TOKEN` for the dedicated D1 write and R2 object writes. Use an account token. D1 uses its bearer value. R2 object uploads use the S3 endpoint with SigV4 and the credentials derived from that same token. [Cloudflare R2 authentication](https://developers.cloudflare.com/r2/api/tokens/#get-s3-api-credentials-from-an-api-token). The separate provisioning identity owns DNS, Worker deployment and resource bindings. Set repository variable `HOSTED_WEB_ENABLED=true`. The publisher workflow consumes only artifact bytes, never an App-supplied Worker or build script.
6. To notify the platform on merge, configure the Registry's main-only `hosted-web-notify` Environment with `HOSTED_WEB_DISPATCH_TOKEN` for dispatch of the platform workflow (Actions write on `nimiplatform/nimi`), and its own repository variable `HOSTED_WEB_ENABLED=true`. The platform also reconciles every 15 minutes, and supports manual dispatch.
7. Initialize a fresh D1 database with `apps/hosted-web/schema.sql` before enabling policy and asset publication.

## Publish and recover

App publishers produce a stored ZIP as `nimi-web-<version>.zip` in an immutable Release on a protected `web-v<version>` tag. The GitHub build attestation must identify that commit and `.github/workflows/nimi-web-release.yml`. Use the Registry candidate preparer, then have a Registry maintainer approve the exact descriptor. New Web sources and first releases can share that PR. Native tags and releases remain independent.

The policy job runs separately from uploads. On a successful first deployment or source change it is the publisher that checks the current source and verifies the real host. Release requests never bypass the per-product policy check. Approved static deployments keep serving from the last successfully committed Cloudflare active state even when no new Registry commit occurs or a sync workflow fails for more than 24 hours; operators inspect existing workflow failure logs, fix the cause, and manually rerun the workflow. Realm continues to enforce its own identity rules. Explicit product suspension or Web source disablement is enforced before reading cached responses, while hiding a product from the public catalog keeps its discovery-only semantics. For an exact suspended or disabled origin the existing context query and context-end paths remain available.

A bad upload leaves the prior pointer in place. A failed post-switch probe reports a CI failure. A maintainer can select a compatible previously approved version in the source record, then let the same workflow switch conditionally using the already retained R2 bytes. Do not delete retained objects needed by old open tabs or rollback. No per-tenant DNS or script provisioning is involved.

Run the focused gateway and release tests with `pnpm --filter @nimiplatform/hosted-web test`. These use local workerd, D1 and R2. Production DNS, source admission, personal account confirmation and a real primary Runtime are separate acceptance prerequisites.

## Platform shell delivery

The Worker injects `<script type="application/json" id="nimi-shell-bootstrap">`, optional blocking `/__nimi/shell/<version>/shell-preload.js` (for `pc-app-tunnel` releases), and `/__nimi/shell/<version>/shell.js` directly into the `<head>` of every served HTML document via `HTMLRewriter`, keyed by D1 `platform_shell_state` (`active_version` / `canary_version` / `canary_slugs_json`) while keeping published App ZIP32 archives immutable. The selected shell loads `agent-center.js` from its own immutable version only when the user enters partner management. Publish all three platform scripts together with the updated D1 schema. App archives cannot contain `__nimi/**` or `_releases/**/*.html`.

### Upgrade an existing two-script deployment

1. Check the target database with `PRAGMA table_info(platform_shell_state)`. For an existing table missing both Agent Center columns, apply `apps/hosted-web/migrate-platform-shell-agent-center.sql` once using the same D1 configuration as provisioning. Fresh databases created from the current `schema.sql` already include both columns. Reapplying the create script leaves existing tables unchanged.
2. The migration preserves existing pointers and leaves the new digests unset. Use the complete `dist/browser` directory of one App Shell build, including `manifest.json`, for each deployment. Use a fresh version for changed bytes. Publish a new active version with all three scripts before switching to the updated Worker. This clears the previous canary. The publisher checks the D1 columns and existing R2 digests before uploading. It refuses canary staging until the active version has all three digests.
3. Verify HTML, the shell and preload URLs, and opening partner management. On a test slug, check the updated App against a matching PC Runtime. A connection that opens without valid feature information requires checking the App and Nimi Home versions.
4. Use `shell-promote` with the expected canary version. Promotion checks all three stored objects against their staged digests. For rollback, pass the earlier build directory to `shell-rollback` to compare retained bytes against that build. The previous two-script version cannot supply the Agent Center module.

### Rollout commands
- `node apps/hosted-web/publish.mjs shell-publish <version> <browser-dist-dir> [--canary slug1,slug2]`
- `node apps/hosted-web/publish.mjs shell-promote [expected-canary-version]`
- `node apps/hosted-web/publish.mjs shell-rollback <version> [browser-dist-dir]`
- `node apps/hosted-web/publish.mjs shell-clear-canary`

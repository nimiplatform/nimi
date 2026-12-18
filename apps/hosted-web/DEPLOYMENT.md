# Operate Nimi Hosted Web

This runbook covers the Cloudflare Worker, storage and catalog serving `<slug>.nimi.xyz`. App authors publish from their own repositories through [GitHub and the Registry](../../docs/ship/web-and-mobile.md).

## Choose what to change

| Goal | Operator action |
| --- | --- |
| Prepare a new environment | [Provision the Worker, R2 and D1](#one-time-provisioning). Check the target account before running remote commands. |
| Update directory listings or artwork | [Publish the catalog](#publishing-the-storefront-v2-catalog) from an approved Registry revision. |
| Recover one broken App | [Switch the App version](#app-release-publication--recovery) to a compatible approved release. |
| Change shared scripts | [Roll out the platform shell](#platform-shell-rollout) independently of App releases. |

## One-Time Provisioning

1. In the Nimi Cloudflare account, create private R2 Standard bucket `nimi-hosted-web-assets` (disable public R2 access) and D1 database `nimi-hosted-web`. Export the account ID, database UUID, and bucket name as `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_HOSTED_WEB_DATABASE_ID`, and `CLOUDFLARE_HOSTED_WEB_BUCKET`.
2. From the repository root, generate Wrangler config and initialize D1:

```bash
node apps/hosted-web/configure.mjs .nimi/local/hosted-web.wrangler.json
pnpm dlx wrangler@4.127.1 d1 execute nimi-hosted-web --remote --file apps/hosted-web/schema.sql --config .nimi/local/hosted-web.wrangler.json
```

   Apps requiring shared WebAssembly memory (`SharedArrayBuffer` / multi-threaded WASM) opt in declaratively with `cross_origin_isolation: true` in `nimi.app.yaml` (captured in `nimi-web-bundle.json` and D1 `releases.cross_origin_isolation`; cross-origin subresources must support CORS/CORP and popups must tolerate opener isolation).

3. Create proxied wildcard record `AAAA * -> 100::` in `nimi.xyz`. Confirm the wildcard Route for hosted Apps and the `media.nimi.ai` Workers Custom Domain, then deploy:

```bash
pnpm dlx wrangler@4.127.1 deploy --config .nimi/local/hosted-web.wrangler.json
```

   Verify anonymous `GET` and conditional `HEAD` against an admitted image on `media.nimi.ai` in both browser and Electron.

4. On the official `nimi` Cloudflare Pages project (`apps/web`), bind service `nimi-hosted-web` as `APP_HOST` in production only (keep production data out of previews) and deploy the portal.
5. In the platform repository's `main`-only GitHub Environment `hosted-web-production`, configure `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_HOSTED_WEB_DATABASE_ID`, `CLOUDFLARE_HOSTED_WEB_BUCKET`, and secret `CLOUDFLARE_HOSTED_WEB_API_TOKEN` (account token used as bearer for D1 and SigV4 credentials for R2 S3 uploads—see [Cloudflare R2 S3 credentials](https://developers.cloudflare.com/r2/api/tokens/#get-s3-api-credentials-from-an-api-token)). Set repository variable `HOSTED_WEB_ENABLED=true`. Keep DNS/Worker provisioning under a separate identity.
6. In the Registry repository's `main`-only `hosted-web-notify` Environment, set `HOSTED_WEB_DISPATCH_TOKEN` (Actions write on `nimiplatform/nimi`) and repository variable `HOSTED_WEB_ENABLED=true`. The platform workflow also reconciles every 15 minutes and supports manual dispatch.

## Publishing the Storefront v2 Catalog

Run **Publish reviewed Web apps** on `main` after D1 initialization. The storefront job reads `projections/catalog/v2/` from the approved Registry commit, verifies presentation releases and technical docs, uploads media and immutable JSON documents, and activates the catalog revision atomically.

After publication, verify the public site.

- Read `/.well-known/nimi-apps/home`, product list, and one product detail through the public site.
- Verify revision and ETag revalidation across home, list, and detail endpoints.
- Verify hosted launch links on `/account` and an anonymous image fetch from `https://media.nimi.ai`.

## App Release Publication & Recovery

- Publishers build a ZIP32 archive (`nimi-web-<version>.zip`) in an immutable GitHub Release on a protected `web-v<version>` tag with GitHub build attestation pointing to that commit and `.github/workflows/nimi-web-release.yml`. Registry maintainers approve the descriptor. Native tags remain independent.
- Policy sync runs separately from artifact uploads. Each release job checks product policy without running App code.
- If a sync fails or no new Registry commit lands, active deployments continue serving from the last committed Cloudflare state. Inspect workflow failure logs, fix the root cause, and rerun manually.
- Explicit product suspension or Web source disablement takes effect before cached response reads while preserving existing context-query and context-end endpoints for suspended origins.
- Failed uploads leave the prior D1 pointer intact. A failed probe after a version switch fails CI. To roll back an App, select a previously approved compatible version in Registry and rerun the publish workflow (do not delete retained R2 objects needed by open tabs or rollbacks).

## Platform Shell Rollout

Platform shell assets (`dist/browser/{shell.js,shell-preload.js,agent-center.js,manifest.json}` from `@nimiplatform/app-shell`) are tracked in D1 `platform_shell_state` (`active_version`, `canary_version`, `canary_slugs_json`).

```bash
# Publish a new version (optionally staged to canary slugs first)
node apps/hosted-web/publish.mjs shell-publish <version> <browser-dist-dir> [--canary slug1,slug2]

# Promote verified canary to active
node apps/hosted-web/publish.mjs shell-promote [expected-canary-version]

# Roll back active shell version (pass browser-dist-dir to verify retained bytes)
node apps/hosted-web/publish.mjs shell-rollback <version> [browser-dist-dir]

# Clear active canary staging
node apps/hosted-web/publish.mjs shell-clear-canary
```

### One-Off Legacy Migration (Two-Script to Three-Script Shell)

Fresh D1 databases initialized from `schema.sql` already include the `agent-center.js` columns. For older databases created before Agent Center lazy loading:

1. Inspect `PRAGMA table_info(platform_shell_state)`. If the Agent Center columns are missing, apply `apps/hosted-web/migrate-platform-shell-agent-center.sql` once against D1.
2. Publish a fresh active version containing all three scripts (`shell.js`, `shell-preload.js`, `agent-center.js`) plus `manifest.json` before switching to the updated Worker (canary staging is rejected until the active version has all three digests).
3. Verify injected HTML, script URLs, and opening partner management on a test slug against a matching PC Runtime before promoting future canaries.

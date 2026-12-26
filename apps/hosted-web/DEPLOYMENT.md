# Operate Nimi Hosted Web

This runbook covers the Cloudflare Worker, storage and catalog serving `<slug>.nimi.xyz`. App authors publish from their own repositories through [GitHub and the Registry](https://docs.nimi.ai/ship/web-and-mobile).

## Choose what to change

| Goal | Operator action |
| --- | --- |
| Prepare a new environment | [Provision the Worker, R2 and D1](#one-time-provisioning). Check the target account before running remote commands. |
| Upgrade an existing environment | [Check D1 release activation](#upgrade-an-existing-d1-database) before a publication can use the isolation columns. Check the [Agent Center digests](#one-off-legacy-migration-two-script-to-three-script-shell) separately. |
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

## Upgrade an existing D1 database

Before the next change that can trigger a policy sync or a Web release, confirm the target account, database UUID, Worker version, migration authorization and recovery point. Record the Registry revision and active release pointers. The [publication workflow](../../.github/workflows/publish-hosted-web.yml) can run on a schedule every 15 minutes or by dispatch. A successful run can skip an unchanged revision.

### Inspect the installed schema and isolation requirements

Use the verified D1 binding for these read-only queries.

```sql
PRAGMA table_info(products);
PRAGMA table_info(releases);
SELECT sql FROM sqlite_master WHERE type='trigger' AND name='activate_release';
PRAGMA table_info(platform_shell_state);
SELECT app_id, slug, active_version, active_digest, source_revision FROM products WHERE active_version IS NOT NULL;
```

Compare the results with [schema.sql](schema.sql). Both `products.active_cross_origin_isolation` and `releases.cross_origin_isolation` must be `INTEGER NOT NULL DEFAULT 0`. Inspect the entire trigger. It must watch changes to the active flag, check conflicts with retained versions and insert the new flag alongside the existing release metadata. Rerunning the fresh schema leaves old tables and an existing trigger in place.

Retrieve the exact App IDs from the previous deployment's `NIMI_ISOLATED_WEB_APPS` setting or its archived Wrangler configuration. Check each ID against the selected version, its digest-verified `nimi-web-bundle.json` and the App owner's isolation requirements. The repository has no production list. If the inventory is unknown, resolve it before switching affected Apps. A default of 0 identifies a release without recorded isolation. It cannot reconstruct historical Worker headers. For an App that still needs isolation and lacks a recorded opt-in, arrange a new immutable Web release with `cross_origin_isolation: true` in `nimi.app.yaml`, check the bundle and obtain Registry approval. Preserve old releases and keep the retired environment override disabled.

### Select the one-time SQL

| Installed state | Action |
| --- | --- |
| Empty database | Use [one-time provisioning](#one-time-provisioning). |
| Both columns absent | Use [migrate-cross-origin-isolation.sql](migrate-cross-origin-isolation.sql) in full. |
| One column present and correct | In a reviewed copy, omit only the `ALTER TABLE` for that column. Keep both trigger statements. |
| Both columns correct, old or missing trigger | Use only the block starting at `DROP TRIGGER` through the final `END;`. |
| Both columns and trigger already match | Skip this migration. No interruption is needed for this check. |

Stop for review if a column has a different definition, a required base table or field is missing, or the trigger has unrecognized custom behavior. Repeating an `ADD COLUMN` fails. If columns were added without replacing the trigger, compare existing rows with their approved bundles. Preserve evidence of discrepancies and resolve affected releases with their owners before promotion. Replacing the trigger only changes future activations.

### Execute and verify

1. For a required import, agree on a maintenance window. Check scheduled, queued, dispatched and in-flight writes including policy, release, catalog and Shell jobs. Coordinate a pause and drain them if they could overlap. Confirm the recovery point and repeat the schema inspection just before executing.
2. Save the reviewed SQL as `.nimi/local/hosted-web-isolation.sql` and submit it in **one** file import using the verified config. [Wrangler 4.127.1's remote file path](https://github.com/cloudflare/workers-sdk/blob/wrangler%404.127.1/packages/wrangler/src/d1/execute.ts#L376-L448) warns that queries can be unavailable during import and describes restoring the original state on import failure. Separate commands or individual calls to the publisher's query API do not share that recovery boundary. Keep the trigger body intact.

```bash
pnpm dlx wrangler@4.127.1 d1 execute nimi-hosted-web --remote --file .nimi/local/hosted-web-isolation.sql --config .nimi/local/hosted-web.wrangler.json
```

3. Confirm completion and repeat the inspection. If the result is uncertain, check the import status and actual schema before considering a retry. Compare active versions and digests to the saved pointers. The following query should return no rows.

```sql
SELECT p.app_id, p.active_version, p.active_cross_origin_isolation, r.cross_origin_isolation
FROM products p LEFT JOIN releases r ON r.app_id=p.app_id AND r.version=p.active_version
WHERE p.active_version IS NOT NULL AND (
  r.app_id IS NULL OR r.digest IS NOT p.active_digest OR r.source_revision IS NOT p.source_revision
  OR r.cross_origin_isolation IS NOT p.active_cross_origin_isolation
  OR r.cross_origin_isolation NOT IN (0, 1)
);
```

4. Rehearse publication and a conflicting same-version flag change on an isolated copy. The conflict must fail and leave the original record intact. Resume any paused jobs after verification, then check the next approved isolated release records 1 in both tables. Verify the home page, a plain asset, a versioned asset and a Shell script for the required isolation headers. Check an ordinary App still serves without COOP/COEP. On failure, hold dependent writes and investigate before any separately approved recovery. Preserve all intervening writes.

## Publishing the Storefront v2 Catalog

Before upgrading, authorize and apply the additive `storefront_view_clock` table and its triggers at the end of [schema.sql](schema.sql) on the selected D1 database. Check the triggers before switching the Worker. The single sequence invalidates cached responses after policy, Web readiness or technical documentation changes, including changes before a catalog activation. The public response cache is limited to 60 seconds. Search, unknown parameters and unavailable products bypass it.

Set the public Actions variable `NIMI_REGISTRY_PUBLIC_KEY` to the Registry publisher's 32-byte Ed25519 verification key in standard Base64. Run **Publish reviewed Web apps** on `main`. A dispatch can supply the reviewed Registry `registry_sha`. Otherwise the first job selects the current Registry main commit. The policy, asset and storefront jobs use this exact checkout and fail if it becomes stale.

The policy job applies suspensions before verifying the public signed desktop index for any new desktop target. A failed verification leaves that target unpublished and marks the run as failed. If policy synchronization otherwise completed, independent Web and catalog changes proceed. The storefront keeps the previously published card of a deferred product under a temporary revision, or omits it when no card exists. A retry at the same Registry commit rechecks actual D1 pointers and activates the complete revision once the target is available. Legacy root indexes and missing required desktop pointers stop normal writes and preserve the checkpoint. The storefront job runs the Registry compiler on the selected checkout without publisher credentials, requires matching output and policy commits, verifies presentation releases and technical docs, stages changed rows, copies unchanged rows within D1 and atomically activates the catalog. Rerun against current main after correcting any incomplete publication.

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

Use **Roll out Hosted Web Shell** on `main` in the `hosted-web-production` environment. Check the current active and staged versions before each run. Supply the active version as `expected_active`, the intended version as `version` and the released npm tarball's SHA-512 integrity for operations that read the package. For `canary`, list the approved App slugs separated by commas. Use the same staged version for `promote` or `clear`. For `rollback`, specify the retained version to restore. Do not run a second publisher alongside the workflow.

Operators with the publishing environment configured can use the CLI directly.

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

Before promotion, keep a tab on the active Shell without opening partner settings. Confirm a staged version's scripts load only for approved canary slugs. After promotion, open partner settings in the old tab with an uncached `agent-center.js`. A withdrawn version must return 404 even while R2 retains the bytes. On a Shell with the recovery controls, verify that **Back to App** preserves unsaved work. Save it, reopen partner settings and choose **Reload App**. Only this explicit action should reload the page. Check that the new page loads the selected version. Repeat across rollback and canary removal. A paused source must return 403 before a cached script can be served.

### One-Off Legacy Migration (Two-Script to Three-Script Shell)

Fresh D1 databases initialized from `schema.sql` already include the `agent-center.js` columns. For older databases created before Agent Center lazy loading:

1. Inspect `PRAGMA table_info(platform_shell_state)` for `active_agent_digest` and `canary_agent_digest`. Skip the SQL if both exist. If both are missing, apply [migrate-platform-shell-agent-center.sql](migrate-platform-shell-agent-center.sql) once in an approved window. If only one is missing, use just its `ALTER TABLE`. Check the installed active and staged digests separately.
2. Publish a fresh active version containing all three scripts (`shell.js`, `shell-preload.js`, `agent-center.js`) plus `manifest.json` before switching to the updated Worker (canary staging is rejected until the active version has all three digests).
3. Verify injected HTML, script URLs, and opening partner management on a test slug against a matching PC Runtime before promoting future canaries.

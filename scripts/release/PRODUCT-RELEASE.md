# Complete Nimi Product Release Handoff

Follow this handoff for a complete `nimi/v<Desktop package version>` installer. For SDK, Runtime-only or independent app releases, choose the appropriate [release track](../../RELEASE.md).

Record the source commit, the exact signed update metadata and the result of an installation on each target separately. A build can finish before anyone has used the installed product.

## Inputs and custody

- Freeze an exact main ancestor SHA. `apps/desktop/package.json` supplies the product
  version; all source checkouts and sidecars must match both this version and SHA. Do not
  edit built or signed assets or version files on build runners.
- Platform admits the real raw Ed25519 public key in
  `config/product-update-policy.mjs` and retains its signing custody. An empty key
  causes public production builders, manifests, release staging, and product-feed deployments to be rejected.
  Existing Mac local-acceptance Apple-signed candidates may still build without
  this updater key; their helper always seals empty update trust, installation
  remains disabled, and their local realmOrigin prevents public promotion.
  The CLI consumes an existing private-key file via `--signing-key`; it never
  generates a replacement. The workflow's `NIMI_PRODUCT_UPDATE_SIGNING_KEY_PEM`
  secret is a custody reference; its name alone does not prove provisioning or
  a match to the admitted key. Platform must approve and provision that binding,
  and the workflow verifies the actual key pair before performing signing work. Never commit or paste
  private keys into chat, Git, or build artifacts.
- Mac reuses `NIMI_MACOS_SIGNING_P12_BASE64`,
  `NIMI_MACOS_SIGNING_P12_PASSWORD`, `NIMI_NOTARY_APPLE_ID`, and
  `NIMI_NOTARY_APP_PASSWORD` from the existing temporary-Keychain workflow;
  Developer ID identities must belong to Team RMZJPQQR3X. Local-acceptance Realm builds
  remain non-publishable. The final release sidecar must specify
  `realmOrigin=https://realm.nimi.ai`.
- The publisher uses the dedicated `NIMI_PRODUCT_RELEASES_TOKEN` reference. Its
  actual permissions are not assumed: publication requires release/tag write access and
  immutable-settings administration read access. Keep it scoped strictly to `nimiplatform/nimi`
  and provision it only for the publishing workflow. It is never deployed to
  Gateway. Missing custody or insufficient permissions will block publication.
  No script enables immutability or modifies secrets/repository settings.
- Gateway reuses existing Cloudflare account/API token custody and the optional
  read-only `NIMI_GITHUB_RELEASES_TOKEN`. Refresh that reader separately from
  publishing custody. Neither publishing tokens nor signing private keys are ever deployed
  to Gateway.

## Build and prepare on each actual platform

Use the same full `main` commit for both installers. Dispatch each workflow on
`main` when that platform is ready. Either installer can be built first. The
workflow revision may be newer than the product source. Review the release
notes at the frozen commit and keep both installer artifact IDs. GitHub shows
the ID in each artifact link. Confirm the artifacts remain available through
acceptance and assembly.

| Workflow | Inputs | Files to install and verify |
| --- | --- | --- |
| [Windows production candidate](../../.github/workflows/build-windows-production.yml) | `source_ref` | NSIS EXE, its `.identity.json` and `nimi-installed-windows-amd64.json` |
| [macOS production candidate](../../.github/workflows/build-macos-production.yml) | `source_ref`, `realm_target=production` | Signed and notarized PKG and `release-build-identity.json` |

These jobs stop before the update window. They do not accept release dates,
create update envelopes, publish a release or change a tag. Test each installer
on its target platform. Keep the original files for the next step.

Use locked workspace dependencies, Node 24.24.0 or newer Node 24 LTS, pnpm 10.34.9, the pinned Runtime Go version,
and required Rust/native tools. Mac builds require Apple Silicon, admitted signing identities,
and notary credentials. Windows builds require native x64, MSVC/native build tools, Sharp
x64 dependencies, and NSIS (the workflow pins Chocolatey NSIS 3.13.0). Windows
Beta installers do not carry Authenticode signatures. A development certificate
cannot authorize a product installation. Missing machine, tool, or signing prerequisites will block
execution.

The Windows builder verifies the existing signing key against the frozen public
key, signs the inventory of the actual packaged files and embeds it in NSIS.
This inventory has no update expiry. The EXE digest is computed after NSIS
finishes. The builder writes all three files to
`.nimi/local/windows-product/<version>` and refuses to overwrite a prior build.

For Windows setup acceptance, open the full installer without arguments and
approve the Windows administrator prompt. Confirm that setup waits for
**Install**, shows progress and offers **Open Nimi** only after success.
Check that **Finish** opens Home as the desktop user when selected and exits
without opening Home when cleared. A failed installation should explain
how to retry. For an update started in Home, Windows can still prompt for
authorization. The updater passes `/S`, skips the wizard and handles reopening
Home itself.

For Windows reinstall acceptance, quit Home and its Apps first. Use the Nimi
entry in **Installed apps**. If that entry is missing, run the verified full
installer for the installed version with `/Uninstall` as its only argument.
Confirm removal and wait for it to finish before running setup again. This
removes the active program version and fixed service, preserving other version
directories and all user and Runtime data. A different build with the same
version cannot overwrite an existing installation. After reinstalling, check
the installed identity and reopen Home and an existing App as the same user.

The Mac builder signs and notarizes the app, helpers and final PKG, staples the
tickets and validates the final bytes. Leave `realm_target=local-acceptance`
for local testing only. Those artifacts cannot be promoted. The Mac builder
does not need the Nimi private key.

## Prepare the update envelopes after installer acceptance

On `main`, dispatch [Nimi product release](../../.github/workflows/release-product.yml)
with `publish=false`, the frozen `source_sha`, the accepted `windows_artifact_id`
and `macos_artifact_id`, and one approved `release_admission`. Leave
`ready_artifact_id` empty. Use GitHub Actions artifact IDs, not workflow run
numbers, build names or local paths. This step starts the time-limited
update process and requires signing authorization.

The platform approves the following JSON for this step only.

```json
{
  "releaseId": "nimi/v<package version>",
  "sourceRevision": "<40 lowercase hex SHA>",
  "channel": "beta",
  "publishedAt": "<UTC timestamp>",
  "expiresAt": "<later UTC timestamp>",
  "compatibility": {
    "macos-arm64": {
      "minimumProductVersion": "<owner approved version>",
      "minimumOsVersion": "26.0",
      "dataPolicy": "owner-approved-forward"
    },
    "windows-amd64": {
      "minimumProductVersion": "<owner approved version>",
      "minimumOsVersion": "10.0.19041",
      "dataPolicy": "owner-approved-forward"
    }
  }
}
```

Replace angle-bracket values with approved real inputs. Both targets share the
same publication and expiry window; ensure the window is sufficient to cover final verification,
publication and the intended availability period. Expired input fails immediately rather than being refreshed after signing.
Note that the Windows OS floor remains subject to Platform admission and real Windows
validation; the example above is not a tested support promise.

The workflow checks the repository, producing workflow, successful attempt,
branch, target and frozen source before downloading either artifact. It uses
a Mac runner for native PKG checks. The Windows PE and signed inventory checks
run on the same runner. It issues both envelopes with the same admission,
keeps the original installer, inventory and build identity bytes, and verifies
the complete set. No installer is rebuilt. If an artifact is missing or expired,
stop and establish which replacement requires acceptance.

## Cross-machine consumption and publication

Review the seven files in the ready artifact. When checking a local copy,
extract that exact artifact into a new flat directory such as
`.nimi/local/product-release/ready` in the frozen checkout.

| File | Owner/use |
| --- | --- |
| Nimi-<version>-macos-arm64.pkg | Final signed/notarized installer |
| Nimi-<version>-windows-amd64.exe | Final unsigned NSIS installer |
| nimi-update-macos-arm64.json | Platform timed Ed25519 envelope |
| nimi-update-windows-amd64.json | Platform timed Ed25519 envelope |
| nimi-build-macos-arm64.json | Existing builder sidecar input |
| nimi-build-windows-amd64.json | Existing builder sidecar input |
| nimi-installed-windows-amd64.json | Same signed inventory embedded in EXE |

```sh
pnpm release:product:validate -- --directory .nimi/local/product-release/ready --source <SHA>
```

This validates metadata and inventory, exact source/version/channel/target definitions,
component versions, both target validity windows, and every final SHA and size. Any extra or
missing files will fail validation. Passing validation does not prove payload usability or verify full Windows product/App Host
composition; those remain explicit acceptance prerequisites.

## Publish the approved set

After owner approval of the exact seven files and
[release notes](PRODUCT-RELEASE-NOTES.md), dispatch `release-product.yml` on
`main` with `publish=true`, `source_sha` and the reviewed `ready_artifact_id`
only. Leave both installer IDs and the admission empty. This action publishes
an immutable GitHub Release. It reads the version and notes from the frozen
commit, verifies signatures, expiry and final file digests again, and uses the
existing signed times. The publishing job has no product signing key.

The script uses only nimiplatform/nimi, checks that immutable releases are enabled,
checks the existing tag source, discovers drafts through authenticated paginated
List releases (not the published-only tag lookup), and binds creation/retry,
asset upload, validation, and publishing to the same numeric release ID.
If a draft's body differs from the reviewed notes, publication stops without
replacing it. Review any edits with the owner and reconcile the draft with
the approved notes before retrying. The publisher uploads missing
assets without clobber, verifies **all remote asset SHA/size/identity**, then
rechecks both authenticated payloads' validity immediately before the draft
transition. Upload-time expiry leaves the draft unpublished; no signed times
or versions are automatically refreshed. It then
publishes and verifies `immutable=true` plus the locked tag/source. Unknown or
differing existing assets will block the process. No asset is patched after publish. GitHub's
[draft-first immutable release behavior](https://cli.github.com/manual/gh_release_create)
is used; [immutable settings read](https://docs.github.com/en/rest/repos/repos#check-if-immutable-releases-are-enabled-for-a-repository)
requires owner-approved administration read permission. A failure after final
publication is an actual published state needing owner review, not a rollback.

Before publication, GitHub may report draft-only `untagged-...` download URLs.
Those temporary URLs are not consumed or written into signed metadata. Draft
verification still binds the exact numeric release ID, source commit, names, sizes, and digests;
the publisher requires the exact final tag-and-file resource after publication.
GitHub's unescaped slash tag and the signed metadata's percent-escaped tag represent
the same URI resource. Verification compares that exact HTTPS repository path
and rejects other repositories, tags, filenames, credentials, queries, or fragments;
the signed canonical URI and all published bytes remain unchanged.

## Gateway and real acceptance

Before offering an in-place update, verify data retrieval and recovery with the
affected owners on both platforms. Hold any path with unresolved recovery.

Check that the retired unversioned product URLs return HTTP 404
with JSON error UPDATE_RELEASE_NOT_FOUND and Cache-Control no-store, including
when the old response was cached. The Runtime CLI feed is independent.

Run `pnpm --filter @nimiplatform/install-gateway test` and `pnpm --filter @nimiplatform/install-gateway build` for the exact
key-containing source. After separate deployment approval, manually dispatch
`deploy-install-gateway.yml` with that exact `main` SHA and `product_feeds=true`.
The deployment uses install.nimi.ai and the GitHub-only backend. A Runtime-only
deployment can retain `product_feeds=false` and requires separate approval for product feeds.

After immutable publication and Gateway deployment, real feeds are:

- `https://install.nimi.ai/nimi/v2/beta/macos-arm64/latest.json`
- `https://install.nimi.ai/nimi/v2/beta/windows-amd64/latest.json`

Verify their publisher payload against the actual immutable Release, source,
final assets, and key. Then perform hands-on product N→N+1 installations on both
platforms: background/manual check, full download, native trust, Home prepared
or exact failure, Later, explicit interruption consent, OS authorization and
refusal/expiry, critical cleanup and service failure, ordinary-user reopen,
actual installed cohort/Runtime READY/Home-ready, and original-owner forward
repair. Include no-development-tool machines and Windows full payload/independent
Host/App paths. Signing, builds, tests, and feeds alone do not close these gates; the release manager
owns checkpoint acceptance and overall release disposition.

## Update public entry points

After verifying both live feeds, follow the [installer snapshot procedure](../../apps/web/DEPLOYMENT.md#refreshing-published-installer-snapshots). Compare each target, minimum OS, digest and bundled App list with the release. Record the GitHub publication date in UTC in [CHANGELOG.md](../../CHANGELOG.md). Use the frozen commit to separate product changes from independent component releases and later work. Update [English](../../README.md) and [Chinese](../../README.zh-CN.md) installation and upgrade instructions together.

Run `node --test scripts/public-entrypoints.test.mjs` from the root. This checks local consistency only. Send verified facts through the [engineering handoff](handoff/REFRESH.md) and check the public downloads and Docs after their respective releases.

## Archive the release and clear temporary files

After both platforms pass acceptance, complete the [post-release cleanup checklist](../../RELEASE.md#5-post-release-cleanup-checklist).
Keep both original installer build archives, the approved ready ZIP and its
seven verified files, the release approval and the Gateway, download and
installation results. Match each extra installer download to the archived
installer by SHA-256 and record the retained path before removing a duplicate.
Include any temporary download fragments in the review.

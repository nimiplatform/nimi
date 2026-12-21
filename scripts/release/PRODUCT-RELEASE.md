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

The operator's ephemeral admission JSON is publishing input, not another
version or evidence ledger. Its exact keys are:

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
same publication and expiry window; ensure the window is sufficient to cover actual builds and
validation. Expired input fails immediately rather than being refreshed after signing.
Note that the Windows OS floor remains subject to Platform admission and real Windows
validation; the example above is not a tested support promise.

## Build and prepare on each actual platform

Use locked workspace dependencies, Node 24.24.0 or newer Node 24 LTS, pnpm 10.34.9, the pinned Runtime Go version,
and required Rust/native tools. Mac builds require Apple Silicon, admitted signing identities,
and notary credentials. Windows builds require native x64, MSVC/native build tools, Sharp
x64 dependencies, and NSIS (the workflow pins Chocolatey NSIS 3.13.0). Windows
Authenticode remains unsigned for initial Beta; a development certificate is not accepted
as formal product trust. Missing machine, tool, or signing prerequisites will block
execution.

From the clean repository root on Mac, using existing signing environment:

```sh
pnpm build:macos:release
pnpm release:product:prepare-target -- --identity <Mac output>/release-build-identity.json --asset <Mac output>/Nimi-<version>-macos-arm64.pkg --admission <admission.json> --signing-key <custody key file> --source <SHA> --output .nimi/local/product-release/macos-arm64
```

The builder signs the app and helper roles, notarizes and staples them, creates the signed PKG,
then notarizes, staples, and validates the **final PKG bytes** before computing the sidecar
hash. Target preparation rechecks the Installer Team and notarized PKG, signs the timed update
envelope, and copies those final bytes verbatim. Do not modify or repackage them.
If an Apple `stapler staple` or `stapler validate` connection-loss error occurs (`68`,
`NSURLErrorDomain -1005`), the tool retries that exact operation after 5, 15, and 30 seconds.
Because validation also contacts Apple, exhausting retries fails the build. Notary
submissions and TLS, signature, or policy rejections are not retried by this rule;
actual successful validation remains mandatory before hashing.

On Windows, use the same clean source SHA. The build keeps the installer and
both identity files together in `.nimi/local/windows-product/<version>`, outside
the renderer output. Preserve any previous candidate before rebuilding that version.

```sh
pnpm build:windows:product --identity-signing-key <custody key file>
pnpm release:product:prepare-target -- --identity .nimi/local/windows-product/<version>/Nimi-<version>-windows-amd64.exe.identity.json --asset .nimi/local/windows-product/<version>/Nimi-<version>-windows-amd64.exe --inventory .nimi/local/windows-product/<version>/nimi-installed-windows-amd64.json --admission <admission.json> --signing-key <custody key file> --source <SHA> --output .nimi/local/product-release/windows-amd64
```

The signed installed inventory is compiled from actual packaged Desktop,
Runtime, the Home manifest, updater and resources, embedded in NSIS and
exported unchanged. Only after NSIS completes do its final size, SHA, and sidecar
feed into the timed envelope. The producer authenticates the inventory and verifies
version, source, channel, and components against the sidecar and envelope.

`release:product-update:manifest` remains available for direct single-target
manifest preparation and now requires `--inventory` on Windows. Note that it does not
assemble or publish a complete release.

## Cross-machine consumption and publication

Copy each target's prepared files into one new flat directory (e.g.
`.nimi/local/product-release/ready`). Transport exact binary bytes; artifact ZIP
wrapping is transport only. The complete set is seven files:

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

The `.github/workflows/release-product.yml` workflow is manually dispatched. Setting `publish=false` builds and
prepares both targets, validates the complete set, and retains a ready artifact.
Setting `publish=true` additionally runs the actual publication entry.
The source commit, admission, and keys are verified before signing work begins.

PR and main CI compile the macOS updater on Apple Silicon when its Swift source,
compiler entry or shared build inputs change. To obtain a signed installer for
local acceptance, dispatch `build-macos-production.yml` on `dev` or `main` with
the desired source SHA and `realm_target=local-acceptance`. The installer
artifact name records the source SHA and effective Realm target.

If Windows preparation succeeded but macOS failed (for example, due to a transient
Apple ticket-stapling network error), set `prepared_windows_run_id` and
`prepared_windows_run_attempt` to that successful Windows producer run. Keep the
original `source_sha` and admission. The workflow skips Windows, produces only
macOS, downloads the exact original four Windows files, and subjects the merged
seven-file set to the unchanged complete validator before publication. Any missing,
expired, differently signed, or mismatched source/cohort assets will block publication.
This partial handoff cannot be combined with `prepared_run_id` for a complete set;
it does not change or re-sign the retained Windows target.

To verify macOS first, manually dispatch `build-macos-production.yml` with the
exact `source_ref`, `prepare_product=true`, `realm_target=production`, and original
`release_admission`. This runs the same guarded producer and emits the three
prepared macOS files without building Windows. After it succeeds and source CI
passes, dispatch `release-product.yml` with `prepared_macos_run_id` and
`prepared_macos_run_attempt` pointing to that artifact. macOS is skipped; Windows
is prepared from the same source, and the original Mac files join the unchanged
complete-set validation and publishing pipeline. Both prepared target references may be supplied
when both already exist. Target references cannot be mixed with `prepared_run_id`.

To publish a previously prepared and approved set from GitHub, set
`prepared_run_id` and `prepared_run_attempt` to the run that produced its
`nimi-product-ready-<run>-<attempt>` artifact. Keep `source_sha` and admission
equal to that original set. The existing workflow downloads that exact artifact
from this repository with read-only Actions permissions, verifies all seven
original files through the same source/key/cohort/final-byte validator, and
uses the same publisher. It does not rebuild, re-sign, or refresh signed times.
Missing artifacts, source/trust mismatches, and expired metadata will still block
publication. The workflow definition can be newer than the frozen payload source;
the artifact's signed source remains the product tag's source commit. The publisher
runs clean, admitted `main` code and reads the version from the frozen payload commit,
which must be its main-line ancestor; it never substitutes the operator's newer
package version. Dirty or unadmitted operator code will block publication.

Review [the product release notes](PRODUCT-RELEASE-NOTES.md) before freezing
the source. The workflow reads them from the exact payload commit even when
the publishing workflow is newer. For manual publication, set `SOURCE_SHA`
to the frozen commit and extract that same file outside the seven-file ready
directory. Only after owner approval of the concrete ready set and notes may
an authorized operator publish.

```sh
git show "${SOURCE_SHA}:scripts/release/PRODUCT-RELEASE-NOTES.md" > .nimi/local/product-release/notes.md
pnpm release:product:publish -- --directory .nimi/local/product-release/ready --source "${SOURCE_SHA}" --notes .nimi/local/product-release/notes.md
```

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

## Moving from the 0.3.0 Beta

The [upgrade and recovery instructions](PRODUCT-RELEASE-NOTES.md#moving-from-the-030-beta)
are part of the release body.

Before offering an in-place installation, verify retrieval and recovery with
the affected data owners on both systems. Hold that upgrade path if recovery
is unresolved. Check that the retired unversioned product URLs return HTTP 404
with JSON error UPDATE_RELEASE_NOT_FOUND and Cache-Control no-store, including
when the old response was cached. The Runtime CLI feed is independent.

## Gateway and real acceptance

Run `pnpm --filter @nimiplatform/install-gateway test` and `pnpm --filter @nimiplatform/install-gateway build` for the exact
key-containing source. After separate deployment approval, manually dispatch
`deploy-install-gateway.yml` with that exact `main` SHA and `product_feeds=true`.
The existing Cloudflare deployment source keeps endpoint install.nimi.ai and
the GitHub-only backend. (Runtime-only deploy can retain `product_feeds=false`;
that does not approve product feeds). This task does not deploy or change token
custody.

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

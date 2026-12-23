# Release Architecture & Process

Looking for an installer? Check the [download page](https://nimi.ai/download) and the matching [GitHub Release](https://github.com/nimiplatform/nimi/releases).

| What you are shipping | Use this path |
| --- | --- |
| An independent app in its own repository | [App publishing guide](https://docs.nimi.ai/ship/) and [Registry submissions](https://github.com/nimiplatform/nimi-app-registry) |
| The desktop product (Home and Runtime) | [Product release handoff](scripts/release/PRODUCT-RELEASE.md) |
| A shared npm package or Rust crate | Check the release matrix and [publish dependencies in order](#3-publication-dependency-order) |
| The website or a delivery service | [Web and edge workflows](#product-web--edge-deployment-workflows) |

After publishing and verifying each channel, complete the [cleanup checklist](#5-post-release-cleanup-checklist) in that channel's release record.

## 1. Release Tracks & Tag Namespaces

Use the tag or workflow for the artifact you intend to publish. A bare `v<SemVer>` does not release this monorepo.

1. **Installable Product (`nimi/v<version>`)**: Coordinated macOS (`arm64`) and Windows (`x86_64`) installers packaging Desktop Home, Runtime, and required system helpers. Standalone component tags (`desktop/v*`, `runtime/v*`) remain separate from full-product releases.
2. **First-Party Public Packages & Tooling**: Independent npm packages and Rust crates triggered from protected component tags.
3. **Web & Edge Services**: Controlled Cloudflare Pages and Worker deployments (`apps/web`, `apps/install-gateway`, `apps/hosted-web`) plus first-party storefront releases (`storefront-*-v<rev>`).
4. **Third-Party Ecosystem Apps**: Open-source App repositories publishing immutable GitHub Releases (`.nimiapp` bundles, Hosted Web bundles, and Storefront v2 assets) admitted through the public [Nimi App Registry](https://github.com/nimiplatform/nimi-app-registry).

---

## 2. Public Component Release Matrix

First-party package publication starts exclusively from protected Git tags on commits in `origin/main`. Manual `workflow_dispatch` runs perform dry-run validation only.

| Component | Tag Format | Workflow | Destination |
| :--- | :--- | :--- | :--- |
| `@nimiplatform/sdk` | `sdk/v<version>` | `.github/workflows/release.yml` | npm |
| `@nimiplatform/app-shell` | `app-shell/v<version>` | `.github/workflows/release-app-shell.yml` | npm |
| `@nimiplatform/kit` and `kit-protected-local-*` native packages | `kit/v<version>` | `.github/workflows/release-kit.yml` | npm |
| `@nimiplatform/sdk-adapter-vercel-ai` | `sdk-adapter-vercel-ai/v<version>` | `.github/workflows/release-sdk-adapter-vercel-ai.yml` | npm |
| `@nimiplatform/app-tools` | `app-tools/v<version>` | `.github/workflows/release-app-tools.yml` | npm |
| `nimi-shell-protected-local` | `nimi-shell-protected-local/v<version>` | `.github/workflows/release-nimi-shell-protected-local.yml` | crates.io |
| `@nimiplatform/nimi` and 6 platform binary packages (`npm-packages/nimi*`) | `runtime/v<version>` (stamped from `0.0.0-dev` on release; GoReleaser in `.goreleaser.yml`) | Prepared for future npm release (**not yet published on public npmjs.com**; see [npm-packages/nimi/README.md](npm-packages/nimi/README.md); smoke-checked via `pnpm check:npm-binary-smoke`) | Prepared for npm / GitHub Releases |

> **Scripted CLI checks**: When smoke-testing a source-built Runtime binary in scripts, use `nimi version` (or `pnpm runtime:cmd -- version`). Do not assert exit code `0` on `nimi --help` (it prints usage text and exits with status `2`; `pnpm runtime:cmd -- --help` exits `1`).

### Product, Web & Edge Deployment Workflows

| Surface | Trigger / Tag | Workflow | Target |
| :--- | :--- | :--- | :--- |
| **Product installers** | Independent manual builds from one frozen SHA | [Windows](.github/workflows/build-windows-production.yml) and [macOS](.github/workflows/build-macos-production.yml) | Installation candidates for acceptance |
| **Complete Nimi Product** (`nimi/v<version>`) | Prepare with two accepted artifact IDs and one admission, then publish the approved ready artifact separately | [Product release](.github/workflows/release-product.yml) | GitHub Releases (`macos-arm64` `.pkg`, `windows-amd64` `.exe`, signed manifests) |
| **Official Web & Nimi Home Web** (`apps/web`) | `workflow_call` / `workflow_dispatch` | `.github/workflows/deploy-web.yml` | Cloudflare Pages (`nimi.ai`) |
| **Install Gateway** (`apps/install-gateway`) | `workflow_dispatch` (exact `main` SHA) | `.github/workflows/deploy-install-gateway.yml` | Cloudflare Worker (`install.nimi.ai`) |
| **Hosted Web Delivery** (`apps/hosted-web`) | Scheduled / `workflow_dispatch` | `.github/workflows/publish-hosted-web.yml` | Cloudflare Worker / R2 / D1 (`*.nimi.xyz`, `media.nimi.ai`) |

### Provenance & Immutability

- All npm packages publish through GitHub Actions OIDC with npm provenance (no static `NPM_TOKEN` secrets).
- Release workflows validate the packed tarball before publishing. If a version already exists on npm, the job compares its SHA-1 digest with the immutable registry package rather than attempting an overwrite.
- Complete product signing, notarization, update manifest verification, and rollback procedures live in [scripts/release/PRODUCT-RELEASE.md](scripts/release/PRODUCT-RELEASE.md).

---

## 3. Publication Dependency Order

Publish first-party components strictly in dependency order so downstream packages resolve live versions from the public registry:

1. **Independent Release Roots**:
   - `@nimiplatform/sdk` (`sdk/v<version>`)
   - `nimi-shell-protected-local` (`nimi-shell-protected-local/v<version>`)
2. **First-Level Dependents** (wait for their declared `@nimiplatform/sdk` version on npm):
   - `@nimiplatform/app-shell` (`app-shell/v<version>`)
   - `@nimiplatform/kit` (`kit/v<version>`, which publishes its platform-native `kit-protected-local-*` packages before `@nimiplatform/kit`)
   - `@nimiplatform/sdk-adapter-vercel-ai` (`sdk-adapter-vercel-ai/v<version>`)
3. **Authoring & Scaffolding Tooling** (wait for all versions declared in `app-tools/package.json` `nimiScaffoldVersions` — `@nimiplatform/sdk`, `@nimiplatform/app-shell`, and `@nimiplatform/kit` — to be live on npm):
   - `@nimiplatform/app-tools` (`app-tools/v<version>`)

### Tagging Rules

- Match each tag version exactly to the component's manifest version and verify upstream dependencies are live before tagging.
- Every release tag must point to a commit already on `origin/main`.
- **Immutable tags**: Never move, delete, or reuse a component release tag. Retry transient CI failures on the unchanged tag; bump the version whenever code changes are required.

For version-specific migration notes, consult [CHANGELOG.md](CHANGELOG.md), [sdks/typescript/CHANGELOG.md](sdks/typescript/CHANGELOG.md), [kit/CHANGELOG.md](kit/CHANGELOG.md), and the corresponding GitHub Release notes. For pre-release local database repairs, see [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md#11-troubleshooting).

---

## 4. Third-Party App Release Flow

Ecosystem Apps built with `@nimiplatform/app-tools` (`nimi.app.yaml` `schema_version: 2`) follow an immutable GitHub release chain:

1. **Local Pre-flight**: Verify dependencies resolve from the public registry (no local `.tgz` overrides) and run `pnpm exec nimi-app check --production`.
2. **GitHub Repository Setup**: Enable **Release immutability**, configure protected tag rulesets (`v*`, and `web-v*` / `storefront-*-v*` as applicable), and provision the read-only `NIMI_REPOSITORY_ADMIN_TOKEN` secret as documented in [app-tools/README.md](app-tools/README.md#publishing-on-github).
3. **Automated Packaging (Three Independent Trigger Tags)**: Push an annotated tag on the default branch for the delivery track you are releasing—each track triggers its own GitHub Actions workflow independently:
   - **Desktop `.nimiapp` (`v<version>`, e.g. `v0.1.0`)**: Matches `package.json` `version` and produces immutable `.nimiapp` bundles (`desktop-universal` for `managed-web`, or `macos-aarch64` / `windows-x86_64` for `native`).
   - **Hosted Web (`web-v<version>`, e.g. `web-v0.1.0`)**: Matches `package.json` `version` and produces the Hosted Web bundle (`nimi-web-bundle.json` and immutable ZIP32 archive).
   - **Storefront v2 (`storefront-<slug>-v<rev>`, e.g. `storefront-example-editor-v1`)**: Advances independently of code releases and packages Storefront v2 metadata and media assets (`nimi-app pack --storefront --rev <int> --production`).
4. **Registry Admission**: Open an admission PR in [nimiplatform/nimi-app-registry](https://github.com/nimiplatform/nimi-app-registry) referencing the immutable GitHub Release.
5. **Verification**: Human Registry review admits the release to catalog consumers. Desktop package installation, launch, and Runtime App Access remain independent runtime checks on supported targets (currently macOS `arm64` and Windows `x86_64`).

---

## 5. Post-release cleanup checklist

Apply this checklist to local files after the channel passes acceptance. If acceptance is pending or fails, retain the files and record the reason for deferring cleanup.

- [ ] **Verify what stays.** Keep the official archives, pending candidates, their metadata and acceptance evidence. For each retained file, record its location, release or candidate identity and SHA-256. Check that the copy is readable and matches the reviewed bytes. Keep the affected files if a check fails.
- [ ] **Check who still needs the files.** Review active builds, tests, deployments and plans for other channels. Preserve work from other tasks and anything in use or needed for a later release. Leave installed software, user data and files of uncertain ownership or purpose untouched.
- [ ] **List the exact paths.** Include only temporary files created by this run. For each, identify how to rebuild it or verify its retained copy by SHA-256. For an unpacked directory, compare each file with its archived entry before treating it as a duplicate. An ignored directory alone is insufficient evidence.
- [ ] **Measure and clean.** Record free space on each affected volume. Confirm the resolved paths and deletion scope are authorized, then remove only the listed files. Leave blocked items in place and record the refusal without bypassing it.
- [ ] **Verify and report.** Recheck every retained file against its recorded SHA-256. Report any mismatch immediately and leave cleanup open. In the release record, include the verification result, removed paths, skipped items and reasons, even if nothing was removed. For each volume, record actual free space before and after cleanup and the net change (after minus before). Report the logical size of removed files separately. Hard links and concurrent writes can make these figures differ.
